import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { evaluateFilterQuery, parseFilterQuery } from '../../shared/filter-query';
import { PROJECT_COLORS, PROJECT_ICONS } from '../../shared/project-customization';
import { recurrenceSchema } from '../../shared/recurrence';
import { taskPlanningShape } from '../../shared/task-planning';
import type { TaskAccessContext, TaskReadBackend } from '../core/contracts';
import { bulkTaskSchema } from '../shared/task-bulk-schema';
import { mcpTaskViews } from '../tasks/views';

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
  listAcrossTaskViews?(path: string): Promise<Response>;
};

export type TasksMcpToolDependencies = {
  readonly client: TasksMcpIdentity;
  readonly profile: TasksMcpProfile;
  readonly backend: TaskReadBackend;
  readonly access: TaskAccessContext;
  /** Canonical, authorization-aware API; owns audit, mutation verification and durable replay. */
  readonly callApi: TasksMcpApiCaller;
};

type TaskSummary = {
  key: string;
  reference: string;
  title: string;
  description: string;
  status: string;
  priority: string | null;
  effort: string | null;
  dueDate: string | null;
  assignee: { name: string; email: string | null } | null;
  project: { key: string; name: string };
  version: number;
  labels?: { name: string }[];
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

function taskListPath(view: string, project?: string, search?: string) {
  const query = new URLSearchParams({ view });
  if (project) query.set('project', project);
  if (search) query.set('q', search);
  return `/api/agent/v1/tasks?${query}`;
}

async function listAcrossTaskViews(callApi: TasksMcpApiCaller, project?: string, search?: string) {
  if (callApi.listAcrossTaskViews) {
    const batch = await apiValue<TaskListResponse>(
      callApi.listAcrossTaskViews,
      taskListPath('all', project, search),
    );
    return batch.tasks;
  }
  // Standalone compositions can still target a service with only single-view reads.
  const batches = await Promise.all(
    mcpTaskViews.map((view) =>
      apiValue<TaskListResponse>(callApi, taskListPath(view, project, search)),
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

export function registerTasksMcpTools(server: McpServer, dependencies: TasksMcpToolDependencies) {
  const {
    callApi,
    client,
    profile: tenantProfile,
    backend: taskBackend,
    access: taskAccessContext,
  } = dependencies;
  const MCP_AGENT_EMAIL = tenantProfile.agent.email;
  const tenantTasks = `${tenantProfile.organizationName} tasks`;

  server.registerTool(
    'task_list',
    {
      title: `List ${tenantTasks}`,
      description: `List ${tenantTasks}. Use view=mine for tasks assigned to ${tenantProfile.agent.name}.`,
      inputSchema: z.object({
        filterQuery: z.string().max(2048).optional(),
        view: z.enum(['open', 'mine', 'backlog', 'completed', 'all']).default('open'),
        project: z.string().trim().min(1).max(40).optional(),
        assignee: z.string().trim().max(320).optional(),
        status: z.enum(['backlog', 'not_started', 'in_progress', 'blocked', 'done']).optional(),
        limit: z.number().int().min(1).max(100).default(50),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ view, project, assignee, status, limit, filterQuery }) => {
      const listed =
        view === 'all'
          ? await listAcrossTaskViews(callApi, project)
          : (await apiValue<TaskListResponse>(callApi, taskListPath(view, project))).tasks;
      const ast = filterQuery ? parseFilterQuery(filterQuery) : null;
      const unique = new Map(listed.map((task) => [task.key, task]));
      const normalizedAssignee = assignee?.toLowerCase();
      const tasks = [...unique.values()]
        .filter((task) => !ast || evaluateFilterQuery(ast, task, { currentEmail: MCP_AGENT_EMAIL }))
        .filter((task) => !status || task.status === status)
        .filter((task) => {
          if (!normalizedAssignee) return true;
          if (normalizedAssignee === 'unassigned') return task.assignee === null;
          if (
            normalizedAssignee === 'agent' ||
            normalizedAssignee === tenantProfile.agent.name.toLowerCase()
          ) {
            return task.assignee?.email === MCP_AGENT_EMAIL;
          }
          return (
            task.assignee?.email?.toLowerCase() === normalizedAssignee ||
            task.assignee?.name.toLowerCase() === normalizedAssignee
          );
        })
        .slice(0, limit);
      return toolResult({ tasks, count: tasks.length });
    },
  );

  server.registerTool(
    'task_search',
    {
      title: `Search ${tenantTasks}`,
      description: `Search open, backlog, and completed ${tenantProfile.organizationName} task titles and descriptions.`,
      inputSchema: z.object({
        query: z.string().trim().min(1).max(120),
        project: z.string().trim().min(1).max(40).optional(),
        limit: z.number().int().min(1).max(100).default(50),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ query: searchQuery, project, limit }) => {
      const listed = await listAcrossTaskViews(callApi, project, searchQuery);
      const tasks = [...new Map(listed.map((task) => [task.key, task])).values()].slice(0, limit);
      return toolResult({ tasks, count: tasks.length });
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
  server.registerTool(
    'task_reorder',
    {
      title: 'Reorder a task',
      description: 'Move a task within its sibling group or to a project section.',
      inputSchema: z.object({
        task: taskReferenceSchema,
        beforeTaskKey: z.string().nullable().optional(),
        afterTaskKey: z.string().nullable().optional(),
        sectionKey: z.string().nullable().optional(),
      }),
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    async ({ task, ...input }) => {
      ensureWriteAccess(client);
      const key = await resolveTaskKey(taskBackend, taskAccessContext, task);
      return apiJson(callApi, `/api/agent/v1/tasks/${encodeURIComponent(key)}/reorder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
      description: 'Customize a shared project, favorite it, or archive/unarchive it.',
      inputSchema: z.object({
        key: z.string().min(1).max(40),
        color: z.enum(PROJECT_COLORS).nullable().optional(),
        icon: z.enum(PROJECT_ICONS).nullable().optional(),
        parentProjectKey: z.string().max(40).nullable().optional(),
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
}
