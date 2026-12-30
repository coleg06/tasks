import { addLocalDays, localDate } from '../../../shared/local-date';
import type {
  TaskComment as PortableTaskComment,
  TaskHistoryEvent as PortableTaskHistoryEvent,
  TaskProject as PortableTaskProject,
  TaskRecord as PortableTaskRecord,
  TaskDomainCapabilities,
  TaskPrincipal,
} from '../../../shared/task-domain';
import { tenantProfile } from '../../../shared/tenant-profile';
import {
  cacheRead,
  clearCachedReads,
  clearOfflineData,
  type QueuedMutation,
  readCached,
  setOfflineAccount,
} from '../offline/queue';
import { notifyEmbedSessionExpired } from './embed';
import { browserDemo, sendRequest } from './transport';
import type {
  AccountPreferences,
  AdminData,
  AdminRolesData,
  AdminUserDetail,
  AssignedEventWorkItem,
  Assignee,
  AuditFilters,
  AuditPage,
  Bootstrap,
  BulkAction,
  DeliverableStatus,
  DirectoryFilters,
  DirectoryPage,
  EmailDeliveryPreferences,
  EventAssistDraft,
  EventAssistMessage,
  EventAssistResponse,
  EventDetail,
  EventFacts,
  EventIntake,
  EventLanguage,
  EventOptions,
  EventPlan,
  EventResponsibilityPatch,
  EventStage,
  EventSummary,
  EventTemplate,
  EventWorkItemCreate,
  EventWorkItemPatch,
  EventWorkItemStatus,
  InviteRow,
  Project,
  ProjectDefaultView,
  ProjectMember,
  Sprint,
  SprintState,
  SprintSummary,
  TaskBulkAction,
  TaskComment,
  TaskDetail,
  TaskPatch,
  TaskSummary,
  TaskView,
  WorkflowAnalytics,
} from './types';

type PortableTaskCommentView = {
  comment: PortableTaskComment;
  access: { canDelete: boolean };
};

type PortableTaskReadResult = {
  task: PortableTaskRecord;
  access: { canEdit: boolean; canComment: boolean };
  comments?: PortableTaskCommentView[];
  history?: PortableTaskHistoryEvent[];
};

/** Errors carry the server's machine-readable code so callers can map messages. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

const messages: Record<string, string> = {
  agile_migration_required:
    'Sprints and agile issue fields are unavailable until the database upgrade completes.',
  issue_prefix_exists: 'Another project already uses that issue key prefix.',
  issue_prefix_locked: 'The issue key prefix cannot be changed after issues have been numbered.',
  sprints_disabled: 'Enable sprints in Project settings before creating sprints.',
  active_or_planned_sprints_exist:
    'Complete or remove active and planned sprints before disabling sprints.',
  active_sprint_exists: 'Complete the current active sprint before starting another.',
  sprint_dates_required: 'Choose both a start date and an end date for the sprint.',
  invalid_sprint_dates: 'The sprint end date must be on or after the start date.',
  sprint_completed: 'Completed sprints cannot be modified.',
  sprint_not_planned: 'Only planned sprints can be started or deleted.',
  sprint_not_active: 'Only an active sprint can be completed.',
  invalid_target_sprint: 'Choose a planned sprint in the same project for unfinished work.',
  invalid_sprint: 'Choose an active or planned sprint belonging to this project.',
  invalid_epic: 'Choose an active epic belonging to this project.',
  epic_has_children: 'Unlink issues from this epic before changing its type or project.',
  epic_cannot_join_sprint: 'Epics span sprints and cannot be assigned directly to a sprint.',
  subtask_cannot_join_sprint: 'Subtasks inherit their parent task sprint.',
  invalid_issue_type: 'Subtasks must have a parent task; other issue types cannot have a parent.',
  sprint_conflict: 'That sprint conflicted with another update. Refresh and try again.',
  rank_conflict: 'Backlog order changed concurrently. Refresh and try again.',
  invalid_json: 'The request payload was not valid JSON.',
  planning_migration_required:
    'Planning is unavailable until the database upgrade completes. Your task has not been changed.',
  invalid_planning: 'A scheduled time needs a scheduled date and a named time zone.',
  api_key_limit: 'You have 32 active API keys. Revoke one before creating another.',
  mcp_token_limit: 'You have 32 active MCP tokens. Revoke one before creating another.',
  mcp_not_configured:
    'MCP is disabled or not configured correctly. Ask your administrator to enable issuance.',
  forbidden: 'You cannot edit this project.',
  unsafe_attachment_type: 'Choose a PDF, text, CSV, PNG, JPEG, WebP or ZIP file.',
  attachment_too_large: 'Choose a nonempty file of 10 MiB or less.',
  attachment_limit: 'This task already has 25 attachments.',
  storage_not_configured: 'File storage is not configured.',
  invalid_assignee: 'That assignee cannot access this project.',
  personal_project_assignee: 'Personal tasks can only be assigned to you.',
  personal_project_locked: 'Personal projects cannot be shared or changed.',
  invalid_project: 'That project is unavailable.',
  invalid_project_settings: 'Review the project settings and try again.',
  invalid_task: 'Some of those values were rejected.',
  invalid_account_preferences: 'Review your task and notification preferences.',
  timezone_migration_pending:
    'Timezone settings are unavailable during this update. Retry after migration 0025 is applied.',
  invalid_email_preferences: 'Review your email limits and delivery choices.',
  invalid_email_settings: 'Choose an email limit from zero through 1,000.',
  personal_limit_exceeds_platform:
    'The platform email limit changed. Reopen Preferences and choose a lower personal limit.',
  email_disabled: 'Email notifications are disabled for this service.',
  hosted_email_required: tenantProfile.identity.hostedDomain
    ? `Use a valid @${tenantProfile.identity.hostedDomain} email address.`
    : 'Use a valid email address.',
  invalid_event: 'Review the highlighted event details and try again.',
  invalid_work_item: 'Review the event task details and try again.',
  responsibility_required: 'Choose a responsibility for this task.',
  responsibility_reason_required: 'Add a reason for a blocked or unneeded responsibility.',
  invalid_responsibility: 'Choose a responsibility belonging to this event.',
  responsibility_exists: 'This event already has that responsibility area.',
  responsibility_not_active: 'Reopen this responsibility before creating tasks.',
  event_not_ready:
    'Resolve the responsibility and deliverable blockers before marking the event ready.',
  invalid_event_assist: 'Add a short event description or answer before continuing.',
  event_assist_too_large: 'That event conversation is too long. Start a fresh guided draft.',
  invalid_owner: 'Choose an active staff account in this workspace.',
  email_in_use: 'That email already belongs to another user.',
  signed_in_email_locked: `A ${tenantProfile.identity.providerLabel}-linked email cannot be changed here.`,
  user_exists: 'That staff member already has an account.',
  inactive_user: 'Only active users can be impersonated.',
  unauthorized: 'Your session expired. Reload to sign in again.',
  asset_required: 'Choose an image or PDF to upload.',
  asset_empty: 'That file is empty.',
  asset_too_large: 'Event files must be 50 MB or smaller.',
  asset_invalid_type: 'Upload a PNG, JPEG, WebP, or PDF file.',
  asset_not_approved: 'Approve this exact revision before marking it final.',
  asset_missing: 'The stored file could not be found.',
  platform_admin_required: 'Only a platform administrator can do that.',
  role_exceeds_permissions: 'You can only give out access that you hold yourself.',
  builtin_role_locked: 'Built-in roles cannot be changed or deleted.',
  role_in_use: 'People still have this role. Choose a replacement role first.',
  invalid_replacement: 'Choose a different role to replace it.',
  role_exists: 'A role with that key already exists.',
  invalid_label: 'Give the role a name of up to 80 characters.',
  invalid_permissions: 'Choose at least one permission.',
  unknown_permission: 'One of those permissions does not exist.',
  unknown_role: 'One of those roles no longer exists. Refresh and try again.',
  last_platform_admin_required: 'At least one active platform administrator must remain.',
  cannot_remove_own_admin_access: 'You cannot remove your own administration access.',
  cannot_remove_own_platform_admin_access: 'You cannot remove your own administrator access.',
  agent_principal_protected: 'The automation account cannot be changed here.',
  granted_by_role: 'That access comes from a role. Change the person’s roles instead.',
  invalid_entries: 'Fix the highlighted rows and try again.',
};

const csrfCookie = `${tenantProfile.security.cookiePrefix}_csrf`;

let placementReads = false;
const grantDependent =
  /^\/api\/(?:tasks|task-service|account\/(?:productivity|reminders)|my-work\/summary)(?:[/?]|$)/;

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  const method = (init?.method ?? 'GET').toUpperCase();
  if (
    !browserDemo &&
    !['GET', 'HEAD', 'OPTIONS'].includes(method) &&
    typeof document !== 'undefined'
  ) {
    const csrf = document.cookie
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${csrfCookie}=`))
      ?.slice(csrfCookie.length + 1);
    if (csrf) headers.set('X-CSRF-Token', decodeURIComponent(csrf));
  }
  if (
    init?.body !== undefined &&
    !(init.body instanceof FormData) &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }
  const safeRead =
    method === 'GET' &&
    path.startsWith('/api/') &&
    !path.startsWith('/api/admin') &&
    !path.startsWith('/api/account/api-keys') &&
    !path.startsWith('/api/account/mcp-tokens') &&
    !path.split('?')[0]?.endsWith('/participant-candidates');
  if (
    !browserDemo &&
    safeRead &&
    !(placementReads && grantDependent.test(path)) &&
    !navigator.onLine
  ) {
    const cached = await readCached<T>(path);
    if (cached !== undefined) return cached;
  }
  const response = await sendRequest(path, { ...init, headers });

  if (response.status === 204) return undefined as T;

  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;

  if (!browserDemo && response.status === 401) {
    await clearOfflineData();
    void notifyEmbedSessionExpired();
  }
  if (!response.ok) {
    const code = typeof payload.error === 'string' ? payload.error : 'request_failed';
    const firstIssue = Array.isArray(payload.issues) ? payload.issues[0] : null;
    const issueMessage =
      firstIssue && typeof firstIssue === 'object' && 'message' in firstIssue
        ? String(firstIssue.message)
        : null;
    const issuePath =
      firstIssue &&
      typeof firstIssue === 'object' &&
      'path' in firstIssue &&
      Array.isArray(firstIssue.path)
        ? firstIssue.path.map(String).join('.')
        : '';
    const issueLabels: Record<string, string> = {
      startDate: 'Event date',
      startTime: 'Start time',
      endTime: 'End time',
      ownerEmail: 'Event owner',
      channels: 'Communication outcomes',
      languages: 'Languages',
      'registration.url': 'Registration URL',
      'registration.openDate': 'Registration open date',
      'registration.closeDate': 'Registration close date',
      'registration.cost': 'Cost',
      'registration.capacity': 'Capacity',
    };
    const detailedIssue = issueMessage
      ? issuePath
        ? `${issueLabels[issuePath] ?? issuePath}: ${issueMessage}`
        : issueMessage
      : null;
    throw new ApiError(
      response.status,
      code,
      detailedIssue ?? messages[code] ?? 'That request could not be completed.',
    );
  }

  if (!browserDemo && path === '/api/bootstrap') {
    const user = payload.user as { email?: string } | null;
    if (user?.email && !payload.impersonation) setOfflineAccount(user.email);
    else await clearOfflineData();
    placementReads = (payload.features as Bootstrap['features'] | undefined)?.placements === true;
    // Offline storage can be unavailable. That must not stop the app from loading.
    if (placementReads) await clearCachedReads().catch(() => {});
  }
  // Placement grants can disappear without a session change. Keep their projections out of offline storage.
  const detail = payload.task as TaskDetail | undefined;
  const placed =
    detail?.placements ||
    (Array.isArray(payload.tasks) && payload.tasks.some((task) => task?.placements));
  if (
    !browserDemo &&
    safeRead &&
    response.ok &&
    !detail?.participantOnly &&
    !placed &&
    !(placementReads && grantDependent.test(path))
  )
    await cacheRead(path, payload).catch(() => {});
  return payload as T;
}

function taskQuery(filters: {
  project?: string | undefined;
  view: TaskView;
  q?: string | undefined;
  sort?: string | undefined;
  hideAgent?: boolean | undefined;
  needsMe?: boolean | undefined;
  sprint?: string | undefined;
  epic?: string | undefined;
  issueType?: string | undefined;
}) {
  const parameters = new URLSearchParams({ view: filters.view });
  if (filters.project) parameters.set('project', filters.project);
  if (filters.q?.trim()) parameters.set('q', filters.q.trim());
  if (filters.sort) parameters.set('sort', filters.sort);
  if (filters.hideAgent) parameters.set('hideAgent', '1');
  if (filters.needsMe) parameters.set('needsMe', '1');
  if (filters.sprint) parameters.set('sprint', filters.sprint);
  if (filters.epic) parameters.set('epic', filters.epic);
  if (filters.issueType) parameters.set('issueType', filters.issueType);
  return parameters.toString();
}

const portableProjectReferences = new Map<string, string>();
const portablePrincipalReferences = new Map<string, string>();
const portableTaskRevisions = new Map<string, string>();
const portableTaskProjectReferences = new Map<string, string[]>();

function portableProject(project?: PortableTaskProject): Project {
  const key = project?.key ?? tenantProfile.defaultProjectKey;
  const reference = project?.reference ?? key;
  if (project || !portableProjectReferences.has(key)) portableProjectReferences.set(key, reference);
  return {
    key,
    name: project?.name ?? tenantProfile.defaultProjectName,
    description: project?.description ?? tenantProfile.defaultProjectDescription,
    visibility: project?.visibility ?? 'workspace',
    type: project?.kind ?? 'shared',
    workspace: {
      key: project?.workspace?.key ?? tenantProfile.workspaceKey,
      name: project?.workspace?.name ?? tenantProfile.organizationName,
    },
    role: 'editor',
    canCreateTask: true,
    canEditTasks: true,
  };
}

function portableTaskSummary(task: PortableTaskRecord): TaskSummary {
  const nativeSequence = Number(task.reference.native);
  portableTaskRevisions.set(task.reference.native, task.revision);
  const attachments = task.metadata?.attachments;
  const projects = (task.projects ?? []).map(portableProject);
  portableTaskProjectReferences.set(
    task.reference.native,
    (task.projects ?? []).map((project) => project.reference),
  );
  const mappedSprints: SprintSummary[] = (task.sprints ?? []).map((sprint) => ({
    key: sprint.key,
    name: sprint.name,
    state: (sprint.state ??
      (sprint.status === 'active'
        ? 'active'
        : sprint.status === 'closed'
          ? 'completed'
          : 'planned')) as SprintState,
    startDate: sprint.startDate ?? null,
    endDate: sprint.endDate ?? null,
  }));
  const primarySprint =
    mappedSprints.find((sprint) => sprint.state === 'active') ?? mappedSprints[0] ?? null;
  return {
    key: task.reference.native,
    reference: task.reference.display,
    ...(task.labelSlugs === undefined ? {} : { labelSlugs: task.labelSlugs }),
    ...(task.tags === undefined
      ? {}
      : {
          tags: task.tags.filter(
            (tag) => !task.projects?.some((project) => project.reference === tag),
          ),
        }),
    ...(task.dependencies === undefined ? {} : { dependencies: task.dependencies }),
    ...(task.parent === undefined
      ? {}
      : {
          parent: task.parent
            ? {
                key: task.parent.native,
                reference: task.parent.display,
                title: task.parent.display,
              }
            : null,
        }),
    seq: Number.isSafeInteger(nativeSequence) ? nativeSequence : 0,
    ...(task.issueType === undefined ? {} : { issueType: task.issueType }),
    ...(task.storyPoints === undefined ? {} : { storyPoints: task.storyPoints }),
    ...(task.issueKey === undefined ? {} : { issueKey: task.issueKey }),
    ...(mappedSprints.length ? { sprint: primarySprint, sprints: mappedSprints } : {}),
    ...(task.epic === undefined
      ? {}
      : {
          epic: task.epic
            ? {
                key: task.epic.native,
                reference: task.epic.display,
                issueKey: task.epic.aliases[0] ?? null,
                title: task.epic.display,
              }
            : null,
        }),
    title: task.title,
    description: task.description ?? '',
    status: task.status,
    priority: task.priority,
    effort: task.effort ?? null,
    dueDate: task.dueDate,
    ...(task.dueTime === undefined ? {} : { dueTime: task.dueTime }),
    ...(task.dueTimezone === undefined ? {} : { dueTimezone: task.dueTimezone }),
    ...(task.durationMinutes === undefined ? {} : { durationMinutes: task.durationMinutes }),
    ...(task.deadlineDate === undefined ? {} : { deadlineDate: task.deadlineDate }),
    completedAt: task.completedAt,
    assignee: task.assignee
      ? { name: task.assignee.name, email: task.assignee.email ?? null }
      : null,
    creator: {
      name: task.createdBy?.name ?? tenantProfile.organizationName,
      email: task.createdBy?.email ?? '',
      photoUrl: null,
    },
    taskTypes: [...(task.taskTypes ?? [])],
    attachments: Array.isArray(attachments) ? [...attachments] : [],
    project: projects[0] ?? portableProject(),
    projects,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    version: Number.isSafeInteger(Number(task.revision)) ? Number(task.revision) : 1,
    revision: task.revision,
  };
}

function portableComment(view: PortableTaskCommentView): TaskComment {
  const numericReference = Number(view.comment.reference);
  return {
    id: Number.isSafeInteger(numericReference) ? numericReference : 0,
    body: view.comment.body,
    createdAt: view.comment.createdAt,
    editedAt: view.comment.editedAt ?? null,
    canDelete: view.access.canDelete,
    author: {
      name: view.comment.author?.name ?? 'Unknown',
      email: view.comment.author?.email ?? '',
    },
  };
}

function portableTaskDetail(result: PortableTaskReadResult): TaskDetail {
  return {
    ...portableTaskSummary(result.task),
    ...(result.task.sprints === undefined ? {} : { portableMemberships: result.task.sprints }),
    aliases: [...(result.task.reference.aliases ?? [])],
    comments: (result.comments ?? []).map(portableComment),
    activity: (result.history ?? []).map((event, index) => ({
      id: event.reference ?? index,
      action: event.action,
      // Preserve the existing keyed activity format unless a field changes
      // more than once in one event. Those transitions must retain order.
      changes:
        new Set(event.changes.map((change) => change.field)).size === event.changes.length
          ? Object.fromEntries(
              event.changes.map(({ field, previous, current }) => [
                field,
                { before: previous, after: current },
              ]),
            )
          : event.changes,
      createdAt: event.occurredAt,
      actor: { name: event.actor?.name ?? 'Unknown', email: event.actor?.email ?? '' },
    })),
    canEdit: result.access.canEdit,
    canComment: result.access.canComment,
  };
}

type PortableCollections = {
  projects: PortableTaskProject;
  tasks: PortableTaskRecord;
  principals: TaskPrincipal;
};

async function portablePages<K extends keyof PortableCollections>(
  resource: K,
  parameters = new URLSearchParams(),
  signal?: AbortSignal,
): Promise<PortableCollections[K][]> {
  const rows: PortableCollections[K][] = [];
  const seen = new Set<string>();
  parameters.set('limit', '200');
  for (;;) {
    const page = await request<
      Record<K, PortableCollections[K][]> & { nextCursor?: string | null; total?: number }
    >(`/api/task-service/v1/${resource}?${parameters}`, signal ? { signal } : {});
    if (!Array.isArray(page[resource])) {
      throw new ApiError(502, 'invalid_page', `Could not load ${resource}. Try again.`);
    }
    rows.push(...page[resource]);
    const cursor = page.nextCursor;
    if (cursor === null || cursor === undefined) {
      // Adapters may omit invalid task rows while retaining the source count.
      // Directory totals, when present, cover the returned records.
      if (resource !== 'tasks' && page.total !== undefined && rows.length < page.total) {
        throw new ApiError(502, 'invalid_cursor', `Could not load all ${resource}. Try again.`);
      }
      return rows;
    }
    // The service trims cursors and accepts up to 1024 characters. Never send
    // a changed token or quietly return an incomplete list on a cursor cycle.
    if (
      typeof cursor !== 'string' ||
      !cursor ||
      cursor.trim() !== cursor ||
      cursor.length > 1024 ||
      seen.has(cursor)
    ) {
      throw new ApiError(502, 'invalid_cursor', `Could not load all ${resource}. Try again.`);
    }
    seen.add(cursor);
    parameters.set('cursor', cursor);
  }
}

async function portableProjects(): Promise<Project[]> {
  const projects = (await portablePages('projects')).map(portableProject);
  return projects.length ? projects : [portableProject()];
}

async function portableAssignees(): Promise<Assignee[]> {
  const principals = await portablePages(
    'principals',
    new URLSearchParams({ kind: tenantProfile.agent.enabled ? 'human,agent' : 'human' }),
  );
  return principals.flatMap((principal) => {
    if (!principal.email) return [];
    portablePrincipalReferences.set(principal.email.toLowerCase(), principal.reference);
    return [{ email: principal.email, name: principal.name }];
  });
}

async function portableTasks(filters: {
  timezone?: string | undefined;
  project?: string | undefined;
  view: TaskView;
  q?: string | undefined;
  hideAgent?: boolean | undefined;
  needsMe?: boolean | undefined;
}): Promise<TaskSummary[]> {
  if (filters.project && !portableProjectReferences.has(filters.project)) await portableProjects();
  const parameters = new URLSearchParams({ limit: '200' });
  if (filters.q?.trim()) parameters.set('search', filters.q.trim());
  if (filters.project) {
    parameters.set('project', portableProjectReferences.get(filters.project) ?? filters.project);
  }
  if (filters.view === 'inbox') {
    const inbox = (await portableProjects()).find((project) => project.type === 'personal');
    if (!inbox || (filters.project && filters.project !== inbox.key)) return [];
    parameters.set('project', portableProjectReferences.get(inbox.key) ?? inbox.key);
  }
  if (filters.view === 'mine') parameters.set('assignee', 'me');
  if (filters.hideAgent) parameters.set('excludeAssigneeKind', 'agent');
  const completed = new Set(['done', 'cancelled']);
  if (filters.view === 'mine' && filters.needsMe) completed.add('backlog');
  // The all view asks for every status, so it sends no status filter at all.
  const statuses =
    filters.view === 'all'
      ? []
      : filters.view === 'completed'
        ? tenantProfile.tasks.workflow.filter((status) => completed.has(status))
        : filters.view === 'backlog'
          ? tenantProfile.tasks.workflow.filter((status) =>
              ['backlog', 'not_started', 'open'].includes(status),
            )
          : tenantProfile.tasks.workflow.filter((status) => !completed.has(status));
  if (statuses.length) parameters.set('status', statuses.join(','));

  const tasks = (await portablePages('tasks', parameters)).map(portableTaskSummary);
  const today = localDate(new Date(), filters.timezone ?? 'UTC');
  if (filters.view === 'today')
    return tasks.filter((task) => task.dueDate && task.dueDate <= today);
  if (filters.view === 'upcoming')
    return tasks.filter(
      (task) => task.dueDate && task.dueDate >= today && task.dueDate <= addLocalDays(today, 6),
    );
  return tasks;
}

async function portableTask(key: string): Promise<TaskDetail> {
  const payload = await request<PortableTaskReadResult & { apiVersion: string }>(
    `/api/task-service/v1/tasks/${encodeURIComponent(key)}?comments=true&history=true`,
  );
  return portableTaskDetail(payload);
}

async function portableCreateTask(
  input: TaskPatch & { title: string; projectKey: string; mutationKey?: string },
) {
  if (
    ['dueTime', 'dueTimezone', 'durationMinutes', 'deadlineDate'].some((field) => field in input)
  ) {
    throw new Error('This task adapter does not support planning changes.');
  }
  // A projectless parent's display fallback is not a backend project.
  const projectless =
    input.parentTaskKey && portableTaskProjectReferences.get(input.parentTaskKey)?.length === 0;
  if (!projectless && !portableProjectReferences.has(input.projectKey)) await portableProjects();
  if (input.assigneeEmail && !portablePrincipalReferences.has(input.assigneeEmail.toLowerCase())) {
    await portableAssignees();
  }
  const fallbackPriority =
    tenantProfile.tasks.priorities.find((priority) => priority === 'medium') ??
    tenantProfile.tasks.priorities[0];
  const payload = await request<{
    value: PortableTaskReadResult;
  }>('/api/task-service/v1/tasks', {
    method: 'POST',
    headers: { 'Idempotency-Key': input.mutationKey ?? crypto.randomUUID() },
    body: JSON.stringify({
      title: input.title,
      description: input.description ?? '',
      status: input.status ?? tenantProfile.tasks.workflow[0],
      priority:
        input.priority ?? (tenantProfile.tasks.allowsUnprioritized ? null : fallbackPriority),
      assignee:
        input.assigneeEmail === null
          ? null
          : input.assigneeEmail
            ? portablePrincipalReferences.get(input.assigneeEmail.toLowerCase())
            : undefined,
      dueDate: input.dueDate ?? null,
      ...(input.parentTaskKey === undefined ? {} : { parent: input.parentTaskKey }),
      projects: projectless
        ? []
        : [portableProjectReferences.get(input.projectKey) ?? input.projectKey],
      ...(tenantProfile.tasks.effort.length ? { effort: input.effort ?? null } : {}),
      ...(tenantProfile.tasks.taskTypes ? { taskTypes: input.taskTypes ?? [] } : {}),
    }),
  });
  return portableTaskSummary(payload.value.task);
}

async function portablePatchTask(
  key: string,
  patch: TaskPatch,
  expected?: { version: number; revision?: string },
) {
  if (
    ['dueTime', 'dueTimezone', 'durationMinutes', 'deadlineDate'].some((field) => field in patch)
  ) {
    throw new Error('This task adapter does not support planning changes.');
  }
  if (!portableTaskRevisions.has(key)) await portableTask(key);
  if (patch.projectKey && !portableProjectReferences.has(patch.projectKey))
    await portableProjects();
  if (patch.assigneeEmail && !portablePrincipalReferences.has(patch.assigneeEmail.toLowerCase())) {
    await portableAssignees();
  }
  const mutation: Record<string, unknown> = {
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.description === undefined ? {} : { description: patch.description }),
    ...(patch.status === undefined ? {} : { status: patch.status }),
    ...(patch.priority === undefined ? {} : { priority: patch.priority }),
    ...(patch.dueDate === undefined ? {} : { dueDate: patch.dueDate }),
    ...(patch.assigneeEmail === undefined
      ? {}
      : {
          assignee:
            patch.assigneeEmail === null
              ? null
              : portablePrincipalReferences.get(patch.assigneeEmail.toLowerCase()),
        }),
    ...(patch.projectKey === undefined
      ? {}
      : {
          projects: [
            portableProjectReferences.get(patch.projectKey) ?? patch.projectKey,
            ...(portableTaskProjectReferences.get(key)?.slice(1) ?? []),
          ],
        }),
    ...(tenantProfile.tasks.effort.length && patch.effort !== undefined
      ? { effort: patch.effort }
      : {}),
    ...(tenantProfile.tasks.taskTypes && patch.taskTypes !== undefined
      ? { taskTypes: patch.taskTypes }
      : {}),
  };
  if (Object.keys(mutation).length === 0) return portableTask(key);
  const revision = expected ? expected.revision : portableTaskRevisions.get(key);
  if (!revision) throw new ApiError(428, 'revision_required', 'Reload this task and try again.');
  const payload = await request<{ value: PortableTaskReadResult }>(
    `/api/task-service/v1/tasks/${encodeURIComponent(key)}`,
    {
      method: 'PATCH',
      headers: { 'Idempotency-Key': crypto.randomUUID(), 'X-Task-Revision': revision },
      body: JSON.stringify(mutation),
    },
  );
  return portableTaskSummary(payload.value.task);
}

async function portableCreateComment(taskKey: string, body: string) {
  const payload = await request<{ value: PortableTaskCommentView }>(
    `/api/task-service/v1/tasks/${encodeURIComponent(taskKey)}/comments`,
    {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ body }),
    },
  );
  return portableComment(payload.value);
}

const usesPortableTasks = tenantProfile.tasks.apiMode === 'portable';

export const api = {
  portableCapabilities: () =>
    request<{
      capabilities: TaskDomainCapabilities;
      mutations: { create: boolean; update: boolean; comment: boolean };
    }>('/api/task-service/v1/capabilities'),

  portableSubtasks: async (parent: string, signal?: AbortSignal) => {
    // The portable filter reserves "none" to select top-level tasks.
    if (parent === 'none' || !parent || parent.trim() !== parent) {
      throw new ApiError(400, 'invalid_parent', 'Cannot list sub-tasks for this reference.');
    }
    const records = await portablePages('tasks', new URLSearchParams({ parent }), signal);
    if (records.some((record) => record.parent?.native !== parent)) {
      throw new ApiError(502, 'invalid_parent', 'The service returned unrelated tasks.');
    }
    return records.map(portableTaskSummary);
  },

  sections: (project: string) =>
    request<{ sections: import('./types').ProjectSection[] }>(
      `/api/projects/${encodeURIComponent(project)}/sections`,
    ).then((r) => r.sections),
  saveSection: (
    project: string,
    key: string | null,
    input: { name?: string; archived?: boolean },
  ) =>
    request(
      `/api/projects/${encodeURIComponent(project)}/sections${key ? `/${encodeURIComponent(key)}` : ''}`,
      { method: key ? 'PATCH' : 'POST', body: JSON.stringify(input) },
    ),
  changePlacement: (
    task: { key: string; version: number },
    input: {
      action: 'add' | 'move' | 'remove';
      projectKey: string;
      sectionKey?: string | null;
      beforeTaskKey?: string;
    },
  ) =>
    request<{ version: number }>(`/api/tasks/${encodeURIComponent(task.key)}/placements`, {
      method: 'POST',
      headers: { 'If-Match': `"${task.version}"`, 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify(input),
    }),
  reorderTask: (
    key: string,
    input: {
      beforeTaskKey?: string | null;
      afterTaskKey?: string | null;
      sectionKey?: string | null;
      sprintKey?: string | null;
      rankScope?: 'section' | 'backlog';
    },
    expectedVersion?: number,
  ) =>
    request<{
      manualSortKey?: string;
      backlogRank?: string;
      sprintKey?: string | null;
      version?: number;
    }>(`/api/tasks/${encodeURIComponent(key)}/reorder`, {
      method: 'POST',
      ...(expectedVersion ? { headers: { 'If-Match': `"${expectedVersion}"` } } : {}),
      body: JSON.stringify(input),
    }),

  sprints: (projectKey: string, states?: SprintState[]) => {
    const query = states?.length ? `?state=${encodeURIComponent(states.join(','))}` : '';
    return request<{ projectKey: string; sprintsEnabled: boolean; sprints: Sprint[] }>(
      `/api/projects/${encodeURIComponent(projectKey)}/sprints${query}`,
    );
  },

  createSprint: (
    projectKey: string,
    input: {
      name?: string;
      goal?: string;
      startDate?: string | null;
      endDate?: string | null;
    },
  ) =>
    request<{ sprint: Sprint }>(`/api/projects/${encodeURIComponent(projectKey)}/sprints`, {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((payload) => payload.sprint),

  updateSprint: (
    projectKey: string,
    sprintKey: string,
    input: {
      name?: string;
      goal?: string;
      startDate?: string | null;
      endDate?: string | null;
      beforeSprintKey?: string | null;
      afterSprintKey?: string | null;
    },
  ) =>
    request<{ sprint: Sprint }>(
      `/api/projects/${encodeURIComponent(projectKey)}/sprints/${encodeURIComponent(sprintKey)}`,
      { method: 'PATCH', body: JSON.stringify(input) },
    ).then((payload) => payload.sprint),

  startSprint: (
    projectKey: string,
    sprintKey: string,
    input: { name?: string; goal?: string; startDate?: string; endDate?: string },
  ) =>
    request<{ sprint: Sprint }>(
      `/api/projects/${encodeURIComponent(projectKey)}/sprints/${encodeURIComponent(sprintKey)}/start`,
      { method: 'POST', body: JSON.stringify(input) },
    ).then((payload) => payload.sprint),

  completeSprint: (
    projectKey: string,
    sprintKey: string,
    input: { rolloverTarget: 'backlog' | 'sprint'; targetSprintKey?: string | null },
  ) =>
    request<{
      sprint: Sprint;
      rolledOverTaskKeys: string[];
      completedCount: number;
      rolledOverCount: number;
    }>(
      `/api/projects/${encodeURIComponent(projectKey)}/sprints/${encodeURIComponent(sprintKey)}/complete`,
      { method: 'POST', body: JSON.stringify(input) },
    ),

  deleteSprint: (projectKey: string, sprintKey: string) =>
    request<{ ok: boolean; deletedSprintKey: string }>(
      `/api/projects/${encodeURIComponent(projectKey)}/sprints/${encodeURIComponent(sprintKey)}`,
      { method: 'DELETE' },
    ),

  bootstrap: () => request<Bootstrap>('/api/bootstrap'),

  reportClientError: (input: {
    event: 'ui.render_error' | 'ui.unhandled_error' | 'ui.unhandled_rejection';
    message: string;
    route: string;
    componentStack?: string;
  }) =>
    request<void>('/api/telemetry/client-error', {
      method: 'POST',
      body: JSON.stringify(input),
    }).catch(() => undefined),

  emailPreferences: () =>
    request<{ preferences: EmailDeliveryPreferences; settings: { perMinute: number } }>(
      '/api/account/email-preferences',
    ),
  emailSettings: () => request<{ settings: { perMinute: number } }>('/api/admin/email-settings'),
  updateEmailSettings: (perMinute: number) =>
    request<{ settings: { perMinute: number } }>('/api/admin/email-settings', {
      method: 'PATCH',
      body: JSON.stringify({ perMinute }),
    }),
  updateAccountPreferences: (preferences: AccountPreferences) =>
    request<{ preferences: AccountPreferences }>('/api/account/preferences', {
      method: 'PATCH',
      body: JSON.stringify(preferences),
    }).then((payload) => payload.preferences),

  workflowAnalytics: (days = 90) =>
    request<WorkflowAnalytics>(`/api/analytics/workflows?days=${days}`),

  projects: () =>
    usesPortableTasks
      ? portableProjects()
      : request<{ projects: Project[] }>('/api/projects').then((payload) => payload.projects),

  tasks: (filters: {
    timezone?: string | undefined;
    project?: string | undefined;
    view: TaskView;
    q?: string | undefined;
    sort?: string | undefined;
    hideAgent?: boolean | undefined;
    needsMe?: boolean | undefined;
    sprint?: string | undefined;
    epic?: string | undefined;
    issueType?: string | undefined;
  }) =>
    usesPortableTasks
      ? portableTasks(filters)
      : request<{ tasks: TaskSummary[] }>(`/api/tasks?${taskQuery(filters)}`).then(
          (payload) => payload.tasks,
        ),

  task: (key: string) =>
    usesPortableTasks
      ? portableTask(key)
      : request<{ task: TaskDetail }>(`/api/tasks/${encodeURIComponent(key)}`).then(
          (payload) => payload.task,
        ),

  createTask: (input: TaskPatch & { title: string; projectKey: string; mutationKey?: string }) =>
    usesPortableTasks
      ? portableCreateTask(input)
      : request<{ task: TaskSummary }>('/api/tasks', {
          method: 'POST',
          body: JSON.stringify({
            description: '',
            status: 'not_started',
            priority: null,
            effort: null,
            assigneeEmail: null,
            dueDate: null,
            taskTypes: [],
            ...input,
          }),
        }).then((payload) => payload.task),

  archiveTask: (key: string, version?: number) =>
    request<{ key: string; version: number }>(`/api/tasks/${encodeURIComponent(key)}`, {
      method: 'DELETE',
      ...(version ? { headers: { 'If-Match': `"${version}"` } } : {}),
    }),
  restoreTask: (key: string, version?: number) =>
    request(`/api/tasks/${encodeURIComponent(key)}/restore`, {
      method: 'POST',
      ...(version ? { headers: { 'If-Match': `"${version}"` } } : {}),
    }),
  bulkTasks: (taskKeys: string[], action: TaskBulkAction, versions?: Record<string, number>) =>
    request<{ updated: string[]; failed: Array<{ key: string; error: string }> }>(
      '/api/tasks/bulk',
      { method: 'POST', body: JSON.stringify({ taskKeys, action, versions }) },
    ),

  patchTask: (
    key: string,
    patch: TaskPatch,
    expected?: { version: number; revision?: string } | number,
  ) => {
    const target = typeof expected === 'number' ? { version: expected } : expected;
    return usesPortableTasks
      ? portablePatchTask(key, patch, target)
      : request<{ task: TaskSummary }>(`/api/tasks/${encodeURIComponent(key)}`, {
          method: 'PATCH',
          ...(target ? { headers: { 'If-Match': `"${target.version}"` } } : {}),
          body: JSON.stringify(patch),
        }).then((payload) => payload.task);
  },

  assignees: (projectKey: string) =>
    usesPortableTasks
      ? portableAssignees()
      : request<{ assignees: Assignee[] }>(
          `/api/projects/${encodeURIComponent(projectKey)}/assignees`,
        ).then((payload) => payload.assignees),

  members: (projectKey: string) =>
    request<{ members: ProjectMember[] }>(
      `/api/projects/${encodeURIComponent(projectKey)}/members`,
    ).then((payload) => payload.members),

  createProject: (input: {
    favorite?: boolean;
    name: string;
    visibility: 'workspace' | 'private';
    color?: string | null;
    icon?: string | null;
    parentProjectKey?: string | null;
    issuePrefix?: string | null;
    defaultView?: ProjectDefaultView;
    sprintsEnabled?: boolean;
  }) =>
    request<{ project: Project }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((payload) => payload.project),

  patchProject: (
    projectKey: string,
    input: {
      name?: string;
      description?: string;
      visibility?: 'workspace' | 'private';
      color?: string | null;
      icon?: string | null;
      parentProjectKey?: string | null;
      issuePrefix?: string | null;
      defaultView?: ProjectDefaultView;
      sprintsEnabled?: boolean;
    },
  ) =>
    request<{ project: Project }>(`/api/projects/${encodeURIComponent(projectKey)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }).then((payload) => payload.project),

  updateProjectMember: (projectKey: string, input: { email: string; role: string }) =>
    request<{ member: ProjectMember }>(`/api/projects/${encodeURIComponent(projectKey)}/members`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),

  createComment: (taskKey: string, body: string) =>
    usesPortableTasks
      ? portableCreateComment(taskKey, body)
      : request<{ comment: TaskComment }>(`/api/tasks/${encodeURIComponent(taskKey)}/comments`, {
          method: 'POST',
          body: JSON.stringify({ body }),
        }).then((payload) => payload.comment),

  deleteComment: (taskKey: string, commentId: number) =>
    usesPortableTasks
      ? Promise.reject(
          new ApiError(405, 'mutation_unsupported', 'Comment deletion is unavailable.'),
        )
      : request<void>(`/api/tasks/${encodeURIComponent(taskKey)}/comments/${commentId}`, {
          method: 'DELETE',
        }),

  admin: () => request<AdminData>('/api/admin?users=omit'),

  inviteAdminUser: (input: {
    email: string;
    firstName: string;
    lastName: string;
    hasTaskAccess: boolean;
    isManager: boolean;
    isEventManager: boolean;
    canApproveEvents: boolean;
    isPlatformAdmin: boolean;
    roles?: string[];
  }) =>
    request<{ user: unknown; signInPath: string }>('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateAdminUser: (
    userId: number,
    input: {
      status: string;
      hasTaskAccess?: boolean;
      isManager: boolean;
      isEventManager: boolean;
      canApproveEvents: boolean;
      isPlatformAdmin?: boolean;
      email?: string;
      firstName?: string;
      lastName?: string;
    },
  ) =>
    request<{ user: unknown }>(`/api/admin/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  adminRoles: () => request<AdminRolesData>('/api/admin/roles'),

  createAdminRole: (input: { label: string; description: string; permissions: string[] }) =>
    request<{ role: unknown }>('/api/admin/roles', { method: 'POST', body: JSON.stringify(input) }),

  updateAdminRole: (
    key: string,
    input: { label?: string; description?: string; permissions?: string[] },
  ) =>
    request<{ role: unknown }>(`/api/admin/roles/${encodeURIComponent(key)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  deleteAdminRole: (key: string, replacement?: string) =>
    request<{ ok: true; reassignedUsers: number }>(
      `/api/admin/roles/${encodeURIComponent(key)}${
        replacement ? `?replacement=${encodeURIComponent(replacement)}` : ''
      }`,
      { method: 'DELETE' },
    ),

  adminDirectory: (filters: DirectoryFilters, limit = 50) => {
    const parameters = new URLSearchParams({ limit: String(limit) });
    if (filters.q.trim()) parameters.set('q', filters.q.trim());
    if (filters.status) parameters.set('status', filters.status);
    if (filters.role) parameters.set('role', filters.role);
    if (filters.cursor) parameters.set('cursor', filters.cursor);
    return request<DirectoryPage>(`/api/admin/directory?${parameters.toString()}`);
  },

  adminUserDetail: (userId: number) => request<AdminUserDetail>(`/api/admin/users/${userId}`),

  setAdminUserRoles: (userId: number, roles: string[]) =>
    request<{ ok: true; changed: number }>(`/api/admin/users/${userId}/roles`, {
      method: 'PUT',
      body: JSON.stringify({ roles }),
    }),

  updateAdminUserProfile: (
    userId: number,
    input: { email?: string; firstName?: string; lastName?: string },
  ) =>
    request<{ ok: true }>(`/api/admin/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  bulkAdminUsers: (input: { action: BulkAction; userIds: number[]; roles?: string[] }) =>
    request<{ ok: true; changed: number; unchanged: number; withoutRoles: number[] }>(
      '/api/admin/users/bulk',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    ),

  bulkInviteAdminUsers: (input: {
    entries: Array<{ email: string; firstName?: string; lastName?: string }>;
    roles: string[];
    dryRun: boolean;
  }) =>
    request<{
      rows?: InviteRow[];
      valid?: number;
      created?: number;
      signInPath?: string;
    }>('/api/admin/users/bulk-invite', { method: 'POST', body: JSON.stringify(input) }),

  adminAudit: (filters: AuditFilters, limit = 50) => {
    const parameters = new URLSearchParams({ limit: String(limit) });
    for (const key of ['actor', 'target', 'action', 'from', 'to', 'cursor'] as const) {
      if (filters[key].trim()) parameters.set(key, filters[key].trim());
    }
    return request<AuditPage>(`/api/admin/audit?${parameters.toString()}`);
  },

  impersonateAdminUser: (userId: number) =>
    request<{ ok: true }>(`/api/admin/users/${userId}/impersonate`, { method: 'POST' }),

  stopAdminImpersonation: () =>
    request<{ ok: true }>('/api/admin/impersonation/stop', { method: 'POST' }),

  eventTemplates: () =>
    request<{ templates: EventTemplate[] }>('/api/event-templates').then(
      (payload) => payload.templates,
    ),

  eventOptions: () => request<EventOptions>('/api/event-options'),

  assistEventIntake: (input: { draft: EventAssistDraft; messages: EventAssistMessage[] }) =>
    request<EventAssistResponse>('/api/events/intake-assist', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  assignedEventWorkItems: (input?: { q?: string; include?: 'open' | 'completed' }) => {
    const parameters = new URLSearchParams();
    if (input?.q) parameters.set('q', input.q);
    if (input?.include === 'completed') parameters.set('include', 'completed');
    const suffix = parameters.size ? `?${parameters}` : '';
    return request<{ workItems: AssignedEventWorkItem[] }>(`/api/event-work-items${suffix}`).then(
      (payload) => payload.workItems,
    );
  },

  eventPlanPreview: (input: EventIntake) =>
    request<{ plan: EventPlan; template: { key: string; name: string; version: number } }>(
      '/api/events/plan-preview',
      { method: 'POST', body: JSON.stringify(input) },
    ),

  events: (filters?: { q?: string; stage?: string }) => {
    const parameters = new URLSearchParams();
    if (filters?.q) parameters.set('q', filters.q);
    if (filters?.stage) parameters.set('stage', filters.stage);
    const suffix = parameters.size ? `?${parameters}` : '';
    return request<{ events: EventSummary[] }>(`/api/events${suffix}`).then(
      (payload) => payload.events,
    );
  },

  event: (key: string) =>
    request<{ event: EventDetail }>(`/api/events/${encodeURIComponent(key)}`).then(
      (payload) => payload.event,
    ),

  createEvent: (input: EventIntake) =>
    request<{ event: { key: string; reference: string }; plan: EventPlan }>('/api/events', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  patchEventFacts: (
    eventKey: string,
    input: Partial<EventFacts> & { changeReason: string; expectedVersion: number },
  ) =>
    request<{ event: EventDetail }>(`/api/events/${encodeURIComponent(eventKey)}/facts`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }).then((payload) => payload.event),

  patchEventStage: (
    eventKey: string,
    input: { stage: EventStage; expectedVersion: number; reason: string },
  ) =>
    request<{ event: EventDetail }>(`/api/events/${encodeURIComponent(eventKey)}/stage`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }).then((payload) => payload.event),

  patchDeliverable: (eventKey: string, deliverableKey: string, status: DeliverableStatus) =>
    request<{ deliverable: { key: string; status: DeliverableStatus } }>(
      `/api/events/${encodeURIComponent(eventKey)}/deliverables/${encodeURIComponent(deliverableKey)}`,
      { method: 'PATCH', body: JSON.stringify({ status }) },
    ),

  patchEventWorkItem: (eventKey: string, workItemKey: string, input: EventWorkItemPatch) =>
    request<{ workItem: { key: string; status: EventWorkItemStatus } }>(
      `/api/events/${encodeURIComponent(eventKey)}/work-items/${encodeURIComponent(workItemKey)}`,
      { method: 'PATCH', body: JSON.stringify(input) },
    ),

  createEventResponsibility: (eventKey: string, area: string) =>
    request(`/api/events/${encodeURIComponent(eventKey)}/responsibilities`, {
      method: 'POST',
      body: JSON.stringify({ area }),
    }),
  patchEventResponsibility: (eventKey: string, key: string, input: EventResponsibilityPatch) =>
    request(
      `/api/events/${encodeURIComponent(eventKey)}/responsibilities/${encodeURIComponent(key)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      },
    ),
  convertEventWorkflow: (eventKey: string) =>
    request(`/api/events/${encodeURIComponent(eventKey)}/responsibility-workflow`, {
      method: 'POST',
    }),
  createEventWorkItem: (eventKey: string, input: EventWorkItemCreate) =>
    request<{ workItem: { key: string; status: EventWorkItemStatus } }>(
      `/api/events/${encodeURIComponent(eventKey)}/work-items`,
      { method: 'POST', body: JSON.stringify(input) },
    ),

  createCopyVersion: (
    eventKey: string,
    input: {
      purpose: string;
      language: EventLanguage;
      body: string;
      authorType?: 'human' | 'ai_draft';
      sourceCopyVersionId?: number | null;
    },
  ) =>
    request<{ copyVersion: { id: number; variantId: number; version: number } }>(
      `/api/events/${encodeURIComponent(eventKey)}/copy-versions`,
      { method: 'POST', body: JSON.stringify(input) },
    ),

  createAssetVersion: (
    eventKey: string,
    deliverableKey: string,
    input: {
      url: string;
      label: string;
      storageProvider: string | null;
      providerFileId: string | null;
    },
  ) =>
    request<{ assetVersion: { deliverableKey: string; version: number } }>(
      `/api/events/${encodeURIComponent(eventKey)}/deliverables/${encodeURIComponent(deliverableKey)}/assets`,
      { method: 'POST', body: JSON.stringify(input) },
    ),

  uploadAssetVersion: (eventKey: string, deliverableKey: string, file: File, label: string) => {
    const body = new FormData();
    body.set('file', file);
    body.set('label', label);
    return request<{
      assetVersion: { id: number; deliverableKey: string; version: number; url: string };
    }>(
      `/api/events/${encodeURIComponent(eventKey)}/deliverables/${encodeURIComponent(deliverableKey)}/assets/upload`,
      { method: 'POST', body },
    ).then((payload) => payload.assetVersion);
  },

  finalizeAssetVersion: (eventKey: string, assetId: number) =>
    request<{
      asset: {
        id: number;
        version: number;
        isFinal: true;
        driveDeliveryStatus: string;
        driveWebViewLink: string | null;
      };
    }>(`/api/events/${encodeURIComponent(eventKey)}/assets/${assetId}/finalize`, {
      method: 'POST',
    }).then((payload) => payload.asset),

  createEventApproval: (
    eventKey: string,
    input: {
      subjectType: 'copy' | 'asset' | 'deliverable' | 'event';
      subjectId: number;
      subjectVersion: number;
      scope:
        | 'english_copy'
        | 'translation'
        | 'design'
        | 'publication'
        | 'event_facts'
        | 'event_ready';
      decision: 'approved' | 'changes_requested';
      comment: string;
    },
  ) =>
    request<{ approval: { decision: string } }>(
      `/api/events/${encodeURIComponent(eventKey)}/approvals`,
      { method: 'POST', body: JSON.stringify(input) },
    ),

  createEventComment: (eventKey: string, body: string) =>
    request<{ comment: { id: number; body: string } }>(
      `/api/events/${encodeURIComponent(eventKey)}/comments`,
      { method: 'POST', body: JSON.stringify({ body }) },
    ),
};

export type PersonalToken = {
  id: string;
  name: string;
  scope: 'read' | 'read_write' | 'read_tasks';
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
};
function personalTokenClient(path: string) {
  return {
    list: () => request<{ tokens: PersonalToken[]; endpoint: string; usable: boolean }>(path),
    create: (name: string, scope: PersonalToken['scope'], expiresInDays: number) =>
      request<{ id: string; token: string }>(path, {
        method: 'POST',
        body: JSON.stringify({ name, scope, expiresInDays }),
      }),
    revoke: (id: string) =>
      request<void>(`${path}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  };
}

export const personalTokens = {
  api: personalTokenClient('/api/account/api-keys'),
  mcp: personalTokenClient('/api/account/mcp-tokens'),
};

export type NativeSession = { id: string; created_at: number; expires_at: number };
export const nativeSessions = {
  list: () => request<{ sessions: NativeSession[] }>('/api/account/native-sessions'),
  revoke: (id: string) =>
    request<void>(`/api/account/native-sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

export function replayOfflineMutation(mutation: QueuedMutation) {
  return request(mutation.path, { method: mutation.method, body: JSON.stringify(mutation.body) });
}
export function readProductivity() {
  return request<import('../../../shared/productivity').Productivity>('/api/account/productivity');
}
export function uploadAttachment(taskKey: string, file: File) {
  const body = new FormData();
  body.set('file', file);
  return request(`/api/tasks/${encodeURIComponent(taskKey)}/attachments`, { method: 'POST', body });
}
export function deleteAttachment(taskKey: string, key: string) {
  return request(
    `/api/tasks/${encodeURIComponent(taskKey)}/attachments/${encodeURIComponent(key)}`,
    { method: 'DELETE' },
  );
}
