import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  ISSUE_PREFIX_PATTERN,
  ISSUE_TYPES,
  PROJECT_DEFAULT_VIEWS,
  SPRINT_STATES,
  STORY_POINTS_MAX,
  STORY_POINTS_MIN,
} from '../../shared/agile';
import {
  evaluateFilterQuery,
  FilterQueryError,
  matchesLabel,
  parseFilterQuery,
} from '../../shared/filter-query';
import { PROJECT_COLORS, PROJECT_ICONS } from '../../shared/project-customization';
import { recurrenceSchema } from '../../shared/recurrence';
import { TASK_PRIORITIES, TASK_WORKFLOW_STATES } from '../../shared/task-domain';
import { taskPlanningShape } from '../../shared/task-planning';
import type { TaskAccessContext, TaskReadBackend } from '../core/contracts';
import { bulkTaskSchema } from '../shared/task-bulk-schema';
import { mcpTaskViews, mcpViewPageSize } from '../tasks/views';

/** Deployment-owned display and default-assignee values; no active tenant is imported. */
export type TasksMcpProfile = {
  readonly organizationName: string;
  readonly defaultProjectKey: string;
  readonly agent: { readonly name: string; readonly email: string };
};

export type TasksMcpIdentity = {
  readonly clientId: string;
  readonly name: string;
  readonly runtime: string;
  readonly scope: 'read' | 'read_write';
  readonly expiresAt?: number | undefined;
};

export type TasksMcpApiCaller = ((path: string, init?: RequestInit) => Promise<Response>) & {
  listTaskPage?(path: string, offset: number): Promise<Response>;
  listAcrossTaskViews?(path: string): Promise<Response>;
};

export type TasksMcpToolDependencies = {
  readonly client: TasksMcpIdentity;
  readonly profile: TasksMcpProfile;
  /** Personal credentials override the default assignee, but not the configured agent. */
  readonly agentEmail?: string;
  readonly backend: TaskReadBackend;
  readonly access: TaskAccessContext;
  /** Canonical, authorization-aware API; owns audit, mutation verification and durable replay. */
  readonly callApi: TasksMcpApiCaller;
};

type TaskSummary = {
  key: string;
  reference: string;
  issueKey?: string | null;
  issueType?: string;
  storyPoints?: number | null;
  sprint?: { key: string; name: string; state: string } | null;
  epic?: { key: string; reference: string; issueKey: string | null; title: string } | null;
  title: string;
  description: string;
  status: string;
  priority: (typeof TASK_PRIORITIES)[number] | null;
  effort: string | null;
  dueDate: string | null;
  assignee: { name: string; email: string | null } | null;
  project: { key: string; name: string };
  version: number;
  updatedAt: string;
  labels?: { name: string; slug?: string }[];
  tags?: string[];
};

type TaskListResponse = { tasks: TaskSummary[] };

const taskReferenceSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .describe('Task reference such as T-123 or the opaque TASK-... key.');

const idempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,128}$/)
  .describe('Stable unique key for safely retrying this mutation.');

function toolResult(value: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    structuredContent: value as Record<string, unknown>,
  };
}

function toolError(status: number, value: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ status, ...(value as Record<string, unknown>) }),
      },
    ],
    isError: true,
  };
}

async function apiJson(callApi: TasksMcpApiCaller, path: string, init?: RequestInit) {
  const response = await callApi(path, init);
  const value =
    response.status === 204
      ? { ok: true }
      : ((await response.json().catch(() => ({ error: 'invalid_response' }))) as unknown);
  return response.ok ? toolResult(value) : toolError(response.status, value);
}

async function apiValue<T>(callApi: TasksMcpApiCaller, path: string, init?: RequestInit) {
  const response = await callApi(path, init);
  const value = (await response.json().catch(() => ({ error: 'invalid_response' }))) as T;
  if (!response.ok) throw new Error(JSON.stringify({ status: response.status, ...value }));
  return value;
}

function taskListPath(
  view: string,
  project?: string,
  search?: string,
  filters?: {
    sprint?: string | undefined;
    epic?: string | undefined;
    issueType?: string | undefined;
  },
) {
  const query = new URLSearchParams({ view });
  if (project) query.set('project', project);
  if (search) query.set('q', search);
  if (filters?.sprint) query.set('sprint', filters.sprint);
  if (filters?.epic) query.set('epic', filters.epic);
  if (filters?.issueType) query.set('issueType', filters.issueType);
  return `/api/agent/v1/tasks?${query}`;
}

async function listTaskViews(
  callApi: TasksMcpApiCaller,
  view: string,
  project?: string,
  search?: string,
  filters?: {
    sprint?: string | undefined;
    epic?: string | undefined;
    issueType?: string | undefined;
  },
) {
  const path = taskListPath(view, project, search, filters);
  if (callApi.listTaskPage) {
    // Preserve per-view order when one view spans multiple internal pages.
    const views: TaskSummary[][] = [];
    for (let offset = 0; ; offset += mcpViewPageSize) {
      const response = await callApi.listTaskPage(path, offset);
      if (!response.ok) throw new Error(`Task list failed (${response.status}).`);
      const { batches } = (await response.json()) as { batches: TaskSummary[][] };
      batches.forEach((batch, index) => {
        views[index] ??= [];
        views[index].push(...batch);
      });
      if (batches.every((batch) => batch.length < mcpViewPageSize)) return views.flat();
    }
  }
  if (view !== 'all') return (await apiValue<TaskListResponse>(callApi, path)).tasks;
  if (callApi.listAcrossTaskViews) {
    const batch = await apiValue<TaskListResponse>(callApi.listAcrossTaskViews, path);
    return batch.tasks;
  }
  // Standalone compositions can still target a service with only single-view reads.
  const batches = await Promise.all(
    mcpTaskViews.map((view) =>
      apiValue<TaskListResponse>(callApi, taskListPath(view, project, search, filters)),
    ),
  );
  return batches.flatMap((batch) => batch.tasks);
}

async function resolveTaskKey(
  backend: TaskReadBackend,
  context: TaskAccessContext,
  reference: string,
) {
  const trimmed = reference.trim();
  const resolution = await backend.resolveTaskReference(trimmed, context);
  return resolution.outcome === 'resolved' ? resolution.reference.native : trimmed;
}

function ensureWriteAccess(client: TasksMcpIdentity) {
  if (client.scope !== 'read_write') throw new Error('This credential is read-only.');
}

function assigneeEmail(value: string | null | undefined, tenantProfile: TasksMcpProfile) {
  const MCP_AGENT_EMAIL = tenantProfile.agent.email;
  if (value === null || value?.toLowerCase() === 'unassigned') return null;
  if (
    !value ||
    value.toLowerCase() === 'agent' ||
    value.toLowerCase() === tenantProfile.agent.name.toLowerCase()
  ) {
    return MCP_AGENT_EMAIL;
  }
  return value.toLowerCase();
}

const labelList = z.array(z.string().trim().min(1).max(120)).max(50);
const taskFilters = z.object({
  view: z.enum(['open', 'mine', 'backlog', 'completed', 'all']).default('open'),
  project: z.string().trim().min(1).max(40).optional(),
  sprint: z.string().trim().min(1).max(80).optional(),
  epic: z.string().trim().min(1).max(80).optional(),
  issueType: z.enum(ISSUE_TYPES).optional(),
  assignee: z.string().trim().max(320).optional(),
  status: z.enum(TASK_WORKFLOW_STATES).optional(),
  excludeStatuses: z
    .array(z.enum(TASK_WORKFLOW_STATES))
    .max(TASK_WORKFLOW_STATES.length)
    .optional(),
  labels: labelList.optional().describe('Match all label slugs, names or tags.'),
  excludeLabels: labelList
    .optional()
    .describe('Exclude tasks matching any of these labels or tags.'),
  savedFilter: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe('Saved filter key or exact name.'),
  filterQuery: z.string().max(2048).optional(),
});
const pageFields = {
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(100).default(50),
};
const listInput = taskFilters.extend({
  ...pageFields,
  sort: z
    .enum(['default', 'updated_desc', 'updated_asc', 'priority', 'due_date'])
    .default('default'),
});

function taskPage(matches: TaskSummary[], offset: number, limit: number) {
  const tasks = matches.slice(offset, offset + limit);
  const end = offset + tasks.length;
  const hasMore = end < matches.length;
  return toolResult({
    tasks,
    count: tasks.length,
    totalCount: matches.length,
    hasMore,
    nextOffset: hasMore ? end : null,
  });
}

function sortTasks(tasks: TaskSummary[], sort: z.infer<typeof listInput>['sort']) {
  if (sort === 'default') return tasks;
  const priorityRank = (task: TaskSummary) => {
    const rank = task.priority === null ? -1 : TASK_PRIORITIES.indexOf(task.priority);
    return rank < 0 ? TASK_PRIORITIES.length : rank;
  };
  return tasks.sort((a, b) => {
    if (sort === 'priority') return priorityRank(a) - priorityRank(b);
    if (sort === 'due_date')
      return a.dueDate && b.dueDate
        ? a.dueDate.localeCompare(b.dueDate)
        : Number(!a.dueDate) - Number(!b.dueDate);
    return (
      (sort === 'updated_desc' ? -1 : 1) *
      ((Date.parse(a.updatedAt) || 0) - (Date.parse(b.updatedAt) || 0))
    );
  });
}

const savedFiltersResponse = z.object({
  filters: z.array(z.object({ key: z.string(), name: z.string(), query: z.string() })),
});

async function savedQuery(callApi: TasksMcpApiCaller, key: string) {
  const response = await callApi('/api/agent/v1/saved-filters').catch(() => null);
  const parsed = response?.ok
    ? savedFiltersResponse.safeParse(await response.json().catch(() => null))
    : null;
  if (!parsed?.success) {
    return toolError(response && !response.ok ? response.status : 503, {
      error: 'saved_filters_unavailable',
      message: 'Cannot read saved filters for this credential.',
    });
  }
  const filters = parsed.data.filters;
  const byKey = filters.find((filter) => filter.key === key);
  if (byKey) return byKey.query;
  const named = filters.filter((filter) => filter.name === key);
  if (named.length > 1)
    return toolError(400, {
      error: 'ambiguous_saved_filter',
      message: 'Use the saved filter key instead of the duplicate name.',
    });
  return (
    named[0]?.query ??
    toolError(404, {
      error: 'saved_filter_not_found',
      message: 'No accessible filter has that key or exact name.',
    })
  );
}

async function matchingTasks(
  input: z.infer<typeof taskFilters>,
  dependencies: TasksMcpToolDependencies,
) {
  const { callApi, profile, access } = dependencies;
  const {
    view,
    project,
    status,
    assignee,
    filterQuery,
    savedFilter,
    excludeStatuses,
    labels,
    excludeLabels,
  } = input;
  const queries: ReturnType<typeof parseFilterQuery>[] = [];
  try {
    if (filterQuery) queries.push(parseFilterQuery(filterQuery));
    if (savedFilter) {
      const query = await savedQuery(callApi, savedFilter);
      if (typeof query !== 'string') return query;
      queries.push(parseFilterQuery(query));
    }
  } catch (error) {
    if (error instanceof FilterQueryError)
      return toolError(400, { error: 'invalid_filter_query', message: error.message });
    throw error;
  }
  const listed = await listTaskViews(callApi, view, project, undefined, input);
  const context = {
    currentEmail: access.identity.principal.email ?? profile.agent.email,
    agentEmail: dependencies.agentEmail ?? profile.agent.email,
    today: new Date().toISOString().slice(0, 10),
  };
  const owner = assignee?.toLowerCase();
  return [...new Map(listed.map((task) => [task.key, task])).values()].filter((task) => {
    if (status && task.status !== status) return false;
    if (excludeStatuses?.some((excluded) => task.status === excluded)) return false;
    if (labels && !labels.every((label) => matchesLabel(task, label))) return false;
    if (excludeLabels?.some((label) => matchesLabel(task, label))) return false;
    if (!queries.every((ast) => evaluateFilterQuery(ast, task, context))) return false;
    if (!owner) return true;
    if (owner === 'unassigned') return task.assignee === null;
    if (owner === 'agent' || owner === profile.agent.name.toLowerCase())
      return task.assignee?.email?.toLowerCase() === profile.agent.email.toLowerCase();
    return (
      task.assignee?.email?.toLowerCase() === owner || task.assignee?.name.toLowerCase() === owner
    );
  });
}

function summarizeTasks(tasks: TaskSummary[]) {
  function counts(keys: (task: TaskSummary) => string[]) {
    const totals = new Map<string, number>();
    for (const task of tasks) {
      for (const key of new Set(keys(task))) totals.set(key, (totals.get(key) ?? 0) + 1);
    }
    return Object.fromEntries(
      [...totals].sort(([a, left], [b, right]) => right - left || a.localeCompare(b)).slice(0, 50),
    );
  }
  return toolResult({
    total: tasks.length,
    byStatus: counts((task) => [task.status]),
    byPriority: counts((task) => [task.priority ?? 'none']),
    byAssignee: counts((task) => [
      task.assignee?.email?.toLowerCase() ?? task.assignee?.name ?? 'unassigned',
    ]),
    byProject: counts((task) => [task.project.key]),
    byLabel: counts((task) => [
      ...(task.labels ?? []).map((label) => (label.slug ?? label.name).toLowerCase()),
      ...(task.tags ?? []).map((tag) => tag.toLowerCase()),
    ]),
  });
}

export function registerTasksMcpTools(server: McpServer, dependencies: TasksMcpToolDependencies) {
  const {
    callApi,
    client,
    profile: tenantProfile,
    backend: taskBackend,
    access: taskAccessContext,
  } = dependencies;
  const tenantTasks = `${tenantProfile.organizationName} tasks`;
  const readAnnotations = { readOnlyHint: true, idempotentHint: true };

  server.registerTool(
    'task_list',
    {
      title: `List ${tenantTasks}`,
      description: `List ${tenantTasks}. Use view=mine for tasks assigned to ${tenantProfile.agent.name}. Continue with nextOffset while hasMore is true.`,
      inputSchema: listInput,
      annotations: readAnnotations,
    },
    async (input) => {
      const matches = await matchingTasks(input, dependencies);
      return Array.isArray(matches)
        ? taskPage(sortTasks(matches, input.sort), input.offset, input.limit)
        : matches;
    },
  );

  server.registerTool(
    'task_search',
    {
      title: `Search ${tenantTasks}`,
      description: `Search open, backlog, and completed ${tenantProfile.organizationName} task titles and descriptions. Continue with nextOffset while hasMore is true.`,
      inputSchema: z.object({
        query: z.string().trim().min(1).max(120),
        project: z.string().trim().min(1).max(40).optional(),
        ...pageFields,
      }),
      annotations: readAnnotations,
    },
    async ({ query: searchQuery, project, limit, offset }) => {
      const listed = await listTaskViews(callApi, 'all', project, searchQuery);
      return taskPage([...new Map(listed.map((task) => [task.key, task])).values()], offset, limit);
    },
  );

  server.registerTool(
    'task_summary',
    {
      title: `Summarize ${tenantTasks}`,
      description:
        'Count matching tasks by status, priority, assignee, project and label without task bodies. Up to 50 groups per field.',
      inputSchema: taskFilters,
      annotations: readAnnotations,
    },
    async (input) => {
      const matches = await matchingTasks(input, dependencies);
      return Array.isArray(matches) ? summarizeTasks(matches) : matches;
    },
  );

  server.registerTool(
    'project_sections_list',
    {
      title: 'List project sections',
      description: 'List active sections in manual order.',
      inputSchema: z.object({ project: z.string().min(1).max(40) }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ project }) =>
      apiJson(callApi, `/api/agent/v1/projects/${encodeURIComponent(project)}/sections`),
  );

  server.registerTool(
    'project_section_save',
    {
      title: 'Create or update a project section',
      description: 'Create, rename, archive, or manually reorder a section.',
      inputSchema: z.object({
        project: z.string().min(1).max(40),
        sectionKey: z.string().optional(),
        name: z.string().trim().min(1).max(120).optional(),
        archived: z.boolean().optional(),
        beforeSectionKey: z.string().nullable().optional(),
        afterSectionKey: z.string().nullable().optional(),
      }),
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    async ({ project, sectionKey, ...input }) => {
      ensureWriteAccess(client);
      return apiJson(
        callApi,
        `/api/agent/v1/projects/${encodeURIComponent(project)}/sections${sectionKey ? `/${encodeURIComponent(sectionKey)}` : ''}`,
        {
          method: sectionKey ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        },
      );
    },
  );
  if (taskBackend.capabilities?.projectCardinality === 'multiple')
    server.registerTool(
      'task_placement',
      {
        title: 'Change task placement',
        description:
          'Add a shared task to a project, move it within a section or between sections, or remove an additional placement. Read visible placements and version with task_get.',
        inputSchema: z.strictObject({
          task: taskReferenceSchema,
          action: z.enum(['add', 'move', 'remove']),
          projectKey: z.string().trim().min(1).max(40),
          sectionKey: z.string().trim().min(1).max(80).nullable().optional(),
          beforeTaskKey: z.string().trim().min(1).max(80).optional(),
          afterTaskKey: z.string().trim().min(1).max(80).optional(),
          version: z.number().int().positive().safe(),
          idempotencyKey: idempotencyKeySchema,
        }),
        annotations: { destructiveHint: true, idempotentHint: true },
      },
      async ({ task, version, idempotencyKey, ...body }) => {
        ensureWriteAccess(client);
        const key = await resolveTaskKey(taskBackend, taskAccessContext, task);
        return apiJson(callApi, `/api/agent/v1/tasks/${encodeURIComponent(key)}/placements`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'If-Match': `"${version}"`,
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify(body),
        });
      },
    );
  server.registerTool(
    'task_reorder',
    {
      title: 'Reorder a task',
      description:
        'Move a task within its sibling group, project section, or sprint/backlog ranking.',
      inputSchema: z.object({
        task: taskReferenceSchema,
        beforeTaskKey: z.string().nullable().optional(),
        afterTaskKey: z.string().nullable().optional(),
        sectionKey: z.string().nullable().optional(),
        sprintKey: z.string().trim().min(1).max(80).nullable().optional(),
        rankScope: z.enum(['section', 'backlog']).optional(),
        version: z.number().int().positive().optional(),
      }),
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    async ({ task, version, ...input }) => {
      ensureWriteAccess(client);
      const key = await resolveTaskKey(taskBackend, taskAccessContext, task);
      return apiJson(callApi, `/api/agent/v1/tasks/${encodeURIComponent(key)}/reorder`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(version === undefined ? {} : { 'If-Match': `"${version}"` }),
        },
        body: JSON.stringify(input),
      });
    },
  );

  server.registerTool(
    'task_get',
    {
      title: `Get a ${tenantProfile.organizationName} task`,
      description: `Get one ${tenantProfile.organizationName} task, including comments and current version.`,
      inputSchema: z.object({ task: taskReferenceSchema }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ task }) => {
      const key = await resolveTaskKey(taskBackend, taskAccessContext, task);
      return apiJson(callApi, `/api/agent/v1/tasks/${encodeURIComponent(key)}`);
    },
  );

  server.registerTool(
    'task_create',
    {
      title: `Create a ${tenantProfile.organizationName} task`,
      description: `Create a ${tenantProfile.organizationName} task. New agent-created tasks are assigned to ${tenantProfile.agent.name} unless another assignee or unassigned is specified.`,
      inputSchema: z.object({
        parentTaskKey: z.string().nullable().optional(),
        sectionKey: z.string().nullable().optional(),
        issueType: z.enum(ISSUE_TYPES).optional(),
        storyPoints: z
          .number()
          .int()
          .min(STORY_POINTS_MIN)
          .max(STORY_POINTS_MAX)
          .nullable()
          .optional(),
        sprintKey: z.string().trim().min(1).max(80).nullable().optional(),
        epicKey: z.string().trim().min(1).max(80).nullable().optional(),
        title: z.string().trim().min(1).max(240),
        description: z.string().max(10_000).default(''),
        status: z
          .enum(['backlog', 'not_started', 'in_progress', 'blocked', 'done'])
          .default('not_started'),
        priority: z.enum(['high', 'medium', 'low']).nullable().default(null),
        effort: z.enum(['small', 'medium', 'large']).nullable().default(null),
        assignee: z.string().trim().max(320).nullable().default(tenantProfile.agent.name),
        ...taskPlanningShape,
        dueDate: z.iso.date().nullable().default(null),
        recurrence: recurrenceSchema.nullable().optional(),
        project: z.string().trim().min(1).max(40).default(tenantProfile.defaultProjectKey),
        taskTypes: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
        labelIds: z.array(z.number().int().positive()).max(50).optional(),
        labels: z.array(z.string().min(1).max(60)).max(50).optional(),
        idempotencyKey: idempotencyKeySchema,
      }),
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ assignee, idempotencyKey, project, ...input }) => {
      ensureWriteAccess(client);
      return apiJson(callApi, '/api/agent/v1/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
          ...input,
          projectKey: project,
          assigneeEmail: assigneeEmail(assignee, tenantProfile),
        }),
      });
    },
  );

  server.registerTool(
    'task_update',
    {
      title: `Update a ${tenantProfile.organizationName} task`,
      description: `Update fields on a ${tenantProfile.organizationName} task using optimistic concurrency.`,
      inputSchema: z
        .object({
          task: taskReferenceSchema,
          parentTaskKey: z.string().nullable().optional(),
          sectionKey: z.string().nullable().optional(),
          issueType: z.enum(ISSUE_TYPES).optional(),
          storyPoints: z
            .number()
            .int()
            .min(STORY_POINTS_MIN)
            .max(STORY_POINTS_MAX)
            .nullable()
            .optional(),
          sprintKey: z.string().trim().min(1).max(80).nullable().optional(),
          epicKey: z.string().trim().min(1).max(80).nullable().optional(),
          version: z.number().int().positive(),
          title: z.string().trim().min(1).max(240).optional(),
          description: z.string().max(10_000).optional(),
          status: z.enum(['backlog', 'not_started', 'in_progress', 'blocked', 'done']).optional(),
          priority: z.enum(['high', 'medium', 'low']).nullable().optional(),
          effort: z.enum(['small', 'medium', 'large']).nullable().optional(),
          assignee: z.string().trim().max(320).nullable().optional(),
          ...taskPlanningShape,
          dueDate: z.iso.date().nullable().optional(),
          recurrence: recurrenceSchema.nullable().optional(),
          stopRecurrence: z.boolean().optional(),
          project: z.string().trim().min(1).max(40).optional(),
          taskTypes: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
          labelIds: z.array(z.number().int().positive()).max(50).optional(),
          labels: z.array(z.string().min(1).max(60)).max(50).optional(),
          idempotencyKey: idempotencyKeySchema,
        })
        .refine(
          ({ task: _task, version: _version, idempotencyKey: _key, ...patch }) =>
            Object.keys(patch).length > 0,
          { message: 'At least one task field is required.' },
        ),
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ task, version, assignee, project, idempotencyKey, ...patch }) => {
      ensureWriteAccess(client);
      const key = await resolveTaskKey(taskBackend, taskAccessContext, task);
      return apiJson(callApi, `/api/agent/v1/tasks/${encodeURIComponent(key)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
          'If-Match': `"${version}"`,
        },
        body: JSON.stringify({
          ...patch,
          ...(assignee !== undefined
            ? { assigneeEmail: assigneeEmail(assignee, tenantProfile) }
            : {}),
          ...(project !== undefined ? { projectKey: project } : {}),
        }),
      });
    },
  );

  for (const kind of ['archive', 'restore'] as const) {
    server.registerTool(
      `task_${kind}`,
      {
        title: kind === 'archive' ? 'Archive a task' : 'Restore an archived task',
        description: 'Soft-archive or restore a task using its canonical task key.',
        inputSchema: z.object({
          task: z.string().trim().min(1).max(80),
          version: z.number().int().positive().safe(),
          idempotencyKey: idempotencyKeySchema,
        }),
        annotations: { destructiveHint: kind === 'archive', idempotentHint: true },
      },
      async ({ task, version, idempotencyKey }) => {
        ensureWriteAccess(client);
        return apiJson(
          callApi,
          `/api/agent/v1/tasks/${encodeURIComponent(task)}${kind === 'restore' ? '/restore' : ''}`,
          {
            method: kind === 'archive' ? 'DELETE' : 'POST',
            headers: {
              'Idempotency-Key': idempotencyKey,
              ...(version === undefined ? {} : { 'If-Match': `"${version}"` }),
            },
          },
        );
      },
    );
  }

  server.registerTool(
    'task_bulk',
    {
      title: 'Bulk edit tasks',
      description:
        'Apply one action to up to 100 canonical task keys. Returns updated keys and per-task failures. Supply versions to detect concurrent edits.',
      inputSchema: bulkTaskSchema.extend({ idempotencyKey: idempotencyKeySchema }),
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    async ({ idempotencyKey, ...input }) => {
      ensureWriteAccess(client);
      return apiJson(callApi, '/api/agent/v1/tasks/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(input),
      });
    },
  );

  server.registerTool(
    'task_comment',
    {
      title: `Comment on a ${tenantProfile.organizationName} task`,
      description: `Add an attributable progress, decision, blocker, or verification comment to ${tenantTasks}.`,
      inputSchema: z.object({
        task: taskReferenceSchema,
        body: z.string().trim().min(1).max(5000),
        idempotencyKey: idempotencyKeySchema,
      }),
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ task, body, idempotencyKey }) => {
      ensureWriteAccess(client);
      const key = await resolveTaskKey(taskBackend, taskAccessContext, task);
      return apiJson(callApi, `/api/agent/v1/tasks/${encodeURIComponent(key)}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ body: `[${client.name} via ${client.runtime}] ${body}` }),
      });
    },
  );
  const labelInput = z.object({
    name: z.string().trim().min(1).max(60),
    slug: z
      .string()
      .regex(/^[a-z0-9_-]{1,60}$/)
      .optional(),
    color: z.enum(PROJECT_COLORS).nullable().optional(),
    workspaceKey: z.string().min(1).max(40),
    personal: z.boolean().default(false),
  });
  const filterInput = z.object({
    name: z.string().trim().min(1).max(80),
    query: z.string().min(1).max(2048),
    color: z.enum(PROJECT_COLORS).nullable().optional(),
    isFavorite: z.boolean().optional(),
    sortOrder: z.number().int().optional(),
  });
  for (const resource of ['labels', 'saved-filters'] as const) {
    const prefix = resource === 'labels' ? 'label' : 'saved_filter';
    const input = resource === 'labels' ? labelInput : filterInput;
    server.registerTool(
      `${prefix}_list`,
      {
        description: `List accessible ${resource}.`,
        inputSchema: z.object({}),
        annotations: { readOnlyHint: true },
      },
      async () => apiJson(callApi, `/api/agent/v1/${resource}`),
    );
    server.registerTool(
      `${prefix}_create`,
      {
        description: `Create ${resource}.`,
        inputSchema: input,
        annotations: { destructiveHint: false },
      },
      async (body: z.infer<typeof input>) => {
        ensureWriteAccess(client);
        return apiJson(callApi, `/api/agent/v1/${resource}`, {
          method: 'POST',
          body: JSON.stringify(body),
        });
      },
    );
    server.registerTool(
      `${prefix}_update`,
      {
        description: `Update ${resource} by id (label) or key (saved filter).`,
        inputSchema: z.object({ key: z.string().min(1), patch: input.partial() }),
        annotations: { destructiveHint: false },
      },
      async ({ key, patch }) => {
        ensureWriteAccess(client);
        return apiJson(callApi, `/api/agent/v1/${resource}/${encodeURIComponent(key)}`, {
          method: 'PATCH',
          body: JSON.stringify(patch),
        });
      },
    );
    server.registerTool(
      `${prefix}_delete`,
      {
        description: `Delete ${resource} by id or key.`,
        inputSchema: z.object({ key: z.string().min(1) }),
        annotations: { destructiveHint: true },
      },
      async ({ key }) => {
        ensureWriteAccess(client);
        return apiJson(callApi, `/api/agent/v1/${resource}/${encodeURIComponent(key)}`, {
          method: 'DELETE',
        });
      },
    );
  }
  server.registerTool(
    'project_list',
    {
      description: 'List accessible projects.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => apiJson(callApi, '/api/agent/v1/projects'),
  );
  server.registerTool(
    'project_update',
    {
      description:
        'Customize a shared project, configure agile settings (issuePrefix, defaultView, sprintsEnabled), favorite it, or archive/unarchive it.',
      inputSchema: z.object({
        key: z.string().min(1).max(40),
        color: z.enum(PROJECT_COLORS).nullable().optional(),
        icon: z.enum(PROJECT_ICONS).nullable().optional(),
        parentProjectKey: z.string().max(40).nullable().optional(),
        issuePrefix: z
          .string()
          .trim()
          .transform((value) => value.toUpperCase())
          .refine((value) => ISSUE_PREFIX_PATTERN.test(value))
          .nullable()
          .optional(),
        defaultView: z.enum(PROJECT_DEFAULT_VIEWS).optional(),
        sprintsEnabled: z.boolean().optional(),
        favorite: z.boolean().optional(),
        archived: z.boolean().optional(),
      }),
      annotations: { destructiveHint: false },
    },
    async ({ key, favorite, archived, ...patch }) => {
      ensureWriteAccess(client);
      const path = `/api/agent/v1/projects/${encodeURIComponent(key)}`;
      for (const [suffix, body] of [
        ['', patch],
        ['/favorite', favorite === undefined ? {} : { favorite }],
        ['/archive', archived === undefined ? {} : { archived }],
      ] as const) {
        if (!Object.keys(body).length) continue;
        const result = await apiJson(callApi, `${path}${suffix}`, {
          method: suffix ? 'POST' : 'PATCH',
          body: JSON.stringify(body),
        });
        if ('isError' in result) return result;
      }
      return toolResult({ ok: true });
    },
  );

  server.registerTool(
    'sprint_list',
    {
      title: 'List project sprints',
      description:
        'List sprints for a project with live issue/point metrics and completed velocity snapshots.',
      inputSchema: z.object({
        project: z.string().trim().min(1).max(40),
        state: z.array(z.enum(SPRINT_STATES)).max(3).optional(),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ project, state }) => {
      const query = state?.length ? `?state=${encodeURIComponent(state.join(','))}` : '';
      return apiJson(
        callApi,
        `/api/agent/v1/projects/${encodeURIComponent(project)}/sprints${query}`,
      );
    },
  );

  server.registerTool(
    'sprint_create',
    {
      title: 'Create a sprint',
      description: 'Create a planned sprint in a shared project with sprints enabled.',
      inputSchema: z.object({
        project: z.string().trim().min(1).max(40),
        name: z.string().trim().min(1).max(120).optional(),
        goal: z.string().trim().max(2000).optional(),
        startDate: z.iso.date().nullable().optional(),
        endDate: z.iso.date().nullable().optional(),
        idempotencyKey: idempotencyKeySchema,
      }),
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ project, idempotencyKey, ...body }) => {
      ensureWriteAccess(client);
      return apiJson(callApi, `/api/agent/v1/projects/${encodeURIComponent(project)}/sprints`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(body),
      });
    },
  );

  server.registerTool(
    'sprint_update',
    {
      title: 'Update a sprint',
      description: 'Update a planned or active sprint name, goal, dates, or planned order.',
      inputSchema: z.object({
        project: z.string().trim().min(1).max(40),
        sprintKey: z.string().trim().min(1).max(80),
        name: z.string().trim().min(1).max(120).optional(),
        goal: z.string().trim().max(2000).optional(),
        startDate: z.iso.date().nullable().optional(),
        endDate: z.iso.date().nullable().optional(),
        beforeSprintKey: z.string().trim().min(1).max(80).nullable().optional(),
        afterSprintKey: z.string().trim().min(1).max(80).nullable().optional(),
        idempotencyKey: idempotencyKeySchema,
      }),
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ project, sprintKey, idempotencyKey, ...body }) => {
      ensureWriteAccess(client);
      return apiJson(
        callApi,
        `/api/agent/v1/projects/${encodeURIComponent(project)}/sprints/${encodeURIComponent(sprintKey)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify(body),
        },
      );
    },
  );

  server.registerTool(
    'sprint_start',
    {
      title: 'Start a planned sprint',
      description:
        'Transition a planned sprint to active. Requires startDate and endDate; at most one active sprint per project.',
      inputSchema: z.object({
        project: z.string().trim().min(1).max(40),
        sprintKey: z.string().trim().min(1).max(80),
        name: z.string().trim().min(1).max(120).optional(),
        goal: z.string().trim().max(2000).optional(),
        startDate: z.iso.date().optional(),
        endDate: z.iso.date().optional(),
        idempotencyKey: idempotencyKeySchema,
      }),
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ project, sprintKey, idempotencyKey, ...body }) => {
      ensureWriteAccess(client);
      return apiJson(
        callApi,
        `/api/agent/v1/projects/${encodeURIComponent(project)}/sprints/${encodeURIComponent(sprintKey)}/start`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify(body),
        },
      );
    },
  );

  server.registerTool(
    'sprint_complete',
    {
      title: 'Complete an active sprint',
      description:
        'Complete an active sprint and roll unfinished issues into either the backlog or a planned sprint.',
      inputSchema: z.object({
        project: z.string().trim().min(1).max(40),
        sprintKey: z.string().trim().min(1).max(80),
        rolloverTarget: z.enum(['backlog', 'sprint']).default('backlog'),
        targetSprintKey: z.string().trim().min(1).max(80).nullable().optional(),
        idempotencyKey: idempotencyKeySchema,
      }),
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ project, sprintKey, idempotencyKey, ...body }) => {
      ensureWriteAccess(client);
      return apiJson(
        callApi,
        `/api/agent/v1/projects/${encodeURIComponent(project)}/sprints/${encodeURIComponent(sprintKey)}/complete`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify(body),
        },
      );
    },
  );

  server.registerTool(
    'sprint_delete',
    {
      title: 'Delete a planned sprint',
      description: 'Delete a planned sprint and move its assigned issues back to the backlog.',
      inputSchema: z.object({
        project: z.string().trim().min(1).max(40),
        sprintKey: z.string().trim().min(1).max(80),
        idempotencyKey: idempotencyKeySchema,
      }),
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    async ({ project, sprintKey, idempotencyKey }) => {
      ensureWriteAccess(client);
      return apiJson(
        callApi,
        `/api/agent/v1/projects/${encodeURIComponent(project)}/sprints/${encodeURIComponent(sprintKey)}`,
        {
          method: 'DELETE',
          headers: { 'Idempotency-Key': idempotencyKey },
        },
      );
    },
  );
}
