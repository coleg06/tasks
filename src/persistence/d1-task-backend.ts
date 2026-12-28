import {
  ISSUE_KEY_PATTERN,
  type IssueType,
  type ProjectDefaultView,
  type SprintState,
} from '../../shared/agile';
import { needsMeExcludedLabels, needsMeExcludedStatuses } from '../../shared/filter-query';
import { localDate } from '../../shared/local-date';
import { recurrenceSchema } from '../../shared/recurrence';
import type {
  JsonObject,
  JsonValue,
  TaskComment,
  TaskDomainCapabilities,
  TaskEffort,
  TaskFieldChange,
  TaskHistoryEvent,
  TaskPrincipal,
  TaskPriority,
  TaskProjectMember,
  TaskProjectMemberRole,
  TaskRecord,
  TaskReference,
  TaskWorkflowState,
} from '../../shared/task-domain';
import { tenantProfile } from '../../shared/tenant-profile';
import { readUserTimezone } from '../account/timezone';
import type {
  AccessLookupResult,
  TaskAccessContext,
  TaskCommentView,
  TaskListQuery,
  TaskPage,
  TaskProjectAccessRole,
  TaskProjectView,
  TaskReadBackend,
  TaskReadResult,
  TaskWorkspaceBackend,
} from '../core/contracts';
import type { Env } from '../env';
import { mcpTaskViews, mcpViewPageSize, type TaskView, taskViewFilter } from '../tasks/views';
import { agileSchemaAvailable } from './agile-schema';
import { participantAccess, participantsAvailable } from './task-participants';
import {
  boardLocations,
  D1_PROJECT_ACCESS,
  D1_PROJECT_EDIT_ACCESS,
  type Placement,
  placementColumns,
  projectTask,
  taskProjectAccess,
} from './task-placements';
import { taskPlanningAvailable } from './task-planning-schema';

export { D1_PROJECT_ACCESS, D1_PROJECT_EDIT_ACCESS } from './task-placements';

export type D1TaskBackendReads = TaskReadBackend;

export type D1TaskWorkspaceBackendReads = Pick<
  TaskWorkspaceBackend,
  'listProjectAssignees' | 'listProjectMembers' | 'listProjects'
>;

export const D1_TASK_CAPABILITIES = {
  workflow: ['backlog', 'not_started', 'in_progress', 'blocked', 'done'],
  priorities: ['high', 'medium', 'low'],
  allowsUnprioritized: true,
  principalKinds: ['human', 'agent'],
  effort: true,
  taskTypes: true,
  tags: true,
  parentTasks: true,
  dependencies: false,
  sprints: false,
  projectCardinality: 'single',
  comments: true,
  history: true,
  optimisticConcurrency: true,
  durableIdempotency: true,
} as const satisfies TaskDomainCapabilities;

export type D1TaskRow = {
  home_access?: number;
  home_edit?: number;
  placements_json?: string;
  placements?: Placement[];
  parent_key?: string | null;
  parent_seq?: number | null;
  parent_title?: string | null;
  section_key?: string | null;
  section_name?: string | null;
  manual_sort_key?: string | null;
  backlog_rank?: string | null;
  issue_type?: IssueType;
  story_points?: number | null;
  issue_key?: string | null;
  sprint_json?: string | null;
  epic_json?: string | null;
  epic_total_count?: number | null;
  epic_completed_count?: number | null;
  epic_total_points?: number | null;
  epic_completed_points?: number | null;
  subtask_count?: number;
  completed_subtask_count?: number;
  labels_json?: string;
  attachment_count?: number;
  id: number;
  task_key: string;
  seq: number;
  title: string;
  description: string;
  status: string;
  priority: string | null;
  effort: string | null;
  due_date: string | null;
  due_time?: string | null;
  due_timezone?: string | null;
  duration_minutes?: number | null;
  deadline_date?: string | null;
  recurrence_json: string | null;
  recurrence_count: number;
  completed_at: string | null;
  archived_at?: string | null;
  source_system?: string | null;
  source_id?: string | null;
  source_url: string | null;
  source_created_at?: string | null;
  source_updated_at: string | null;
  source_metadata_json: string | null;
  source_content_json?: string | null;
  assignee_user_id?: number | null;
  assignee_name: string | null;
  assignee_email: string | null;
  assignee_principal_type?: 'human' | 'agent' | null;
  creator_user_id?: number;
  creator_name: string;
  creator_email: string;
  creator_photo_url: string | null;
  creator_principal_type?: 'human' | 'agent';
  project_key: string;
  project_name: string;
  project_description?: string;
  project_visibility?: 'workspace' | 'private';
  project_type?: 'shared' | 'personal';
  workspace_key: string;
  workspace_name: string;
  created_at: string;
  updated_at: string;
  version: number;
};

type D1ProjectRow = {
  color: string | null;
  icon: string | null;
  parent_project_key: string | null;
  is_favorite: number;
  project_key: string;
  name: string;
  description: string;
  visibility: 'workspace' | 'private';
  project_type: 'shared' | 'personal';
  personal_owner_user_id: number | null;
  workspace_key: string;
  workspace_name: string;
  member_role: 'owner' | 'editor' | 'viewer' | null;
  workspace_role: 'owner' | 'admin' | 'member';
  is_task_admin: number;
  can_edit_tasks: number;
  issue_prefix?: string | null;
  issue_counter?: number;
  default_view?: ProjectDefaultView;
  sprints_enabled?: number;
  active_sprint_json?: string | null;
};

export type D1CommentRow = {
  id: number;
  body: string;
  created_at: string;
  updated_at: string;
  edited_at: string | null;
  author_user_id: number;
  author_name: string;
  author_email: string;
  author_principal_type?: 'human' | 'agent';
};

type D1TaskEventRow = {
  id: number;
  action: string;
  changes_json: string;
  created_at: string;
  actor_user_id?: number;
  actor_name: string;
  actor_email: string;
  actor_principal_type?: 'human' | 'agent';
};

type D1ProjectMemberRow = {
  id: number;
  email: string;
  name: string;
  principal_type: 'human' | 'agent';
  role: TaskProjectMemberRole;
};

type D1ProjectAssigneeRow = {
  id: number;
  email: string;
  name: string;
  principal_type: 'human' | 'agent';
};

export type D1TaskApiListQuery = {
  view: TaskView;
  needsMe?: boolean;
  search: string;
  project: string;
  sort: string;
  hideAgentTasks: boolean;
  sprint?: string | undefined;
  epic?: string | undefined;
  issueType?: string | undefined;
};

type D1TaskRowQuery = TaskListQuery & {
  mcpOffset?: number;
  needsMe?: boolean;
  view?: TaskView;
  today?: string | undefined;
  sort?: string;
  hideAgentTasks?: boolean;
  sprint?: string | undefined;
  epic?: string | undefined;
  issueType?: string | undefined;
};

type D1TaskDetailRows = {
  participantOnly: boolean;
  canDeleteOwn: boolean;
  participants?: { id: number; name: string; email: string; active: number }[];
  task: D1TaskRow;
  canEdit: boolean;
  canComment: boolean;
  canManageComments: boolean;
  comments?: readonly D1CommentRow[];
  activity?: readonly D1TaskEventRow[];
};

type D1TaskDetailOptions = {
  comments?: boolean;
  history?: boolean;
  historyLimit?: number;
};

type D1TaskRowPage = {
  limit: number;
  afterSequence?: number;
  lookahead: boolean;
};

const D1_TASK_CURSOR_PREFIX = 'd1-task-cursor:v2:';

const D1_METADATA_ASSIGNEE_NAME = `CASE
  WHEN json_type(t.source_metadata_json, '$.assignees[0].name') = 'text'
    THEN NULLIF(TRIM(json_extract(t.source_metadata_json, '$.assignees[0].name')), '')
END`;

const D1_METADATA_ASSIGNEE_EMAIL = `CASE
  WHEN json_type(t.source_metadata_json, '$.assignees[0].email') = 'text'
    THEN NULLIF(TRIM(json_extract(t.source_metadata_json, '$.assignees[0].email')), '')
END`;

const D1_EFFECTIVE_ASSIGNEE_NAME = `COALESCE(
  NULLIF(TRIM(u.first_name || ' ' || u.last_name), ''),
  ${D1_METADATA_ASSIGNEE_NAME}
)`;

const D1_EFFECTIVE_ASSIGNEE_EMAIL = `COALESCE(
  u.email,
  ${D1_METADATA_ASSIGNEE_EMAIL}
)`;

const D1_NORMALIZED_ASSIGNEE_EMAIL = `NULLIF(
  TRIM(CAST(${D1_EFFECTIVE_ASSIGNEE_EMAIL} AS TEXT)),
  ''
)`;

const D1_EFFECTIVE_ASSIGNEE_PRESENT = `(
  NULLIF(TRIM(CAST(${D1_EFFECTIVE_ASSIGNEE_NAME} AS TEXT)), '') IS NOT NULL
  OR ${D1_NORMALIZED_ASSIGNEE_EMAIL} IS NOT NULL
)`;

export const D1_TASK_COLUMNS = `
  (SELECT task_key FROM tasks WHERE id = t.parent_task_id) AS parent_key,
  (SELECT seq FROM tasks WHERE id = t.parent_task_id) AS parent_seq,
  (SELECT title FROM tasks WHERE id = t.parent_task_id) AS parent_title,
  (SELECT section_key FROM project_sections WHERE id = t.section_id AND archived_at IS NULL) AS section_key,
  (SELECT name FROM project_sections WHERE id = t.section_id AND archived_at IS NULL) AS section_name,
  t.manual_sort_key,
  (SELECT COUNT(*) FROM tasks WHERE parent_task_id = t.id AND archived_at IS NULL) AS subtask_count,
  (SELECT COUNT(*) FROM tasks WHERE parent_task_id = t.id AND archived_at IS NULL AND status = 'done') AS completed_subtask_count,
  (SELECT json_group_array(json_object('id',l.id,'name',l.name,'slug',l.slug,'color',l.color,'owner',l.owner_user_id)) FROM task_labels tl JOIN labels l ON l.id=tl.label_id WHERE tl.task_id=t.id AND l.workspace_id=t.workspace_id) AS labels_json,
  t.id, t.task_key, t.seq, t.title, t.description, t.status, t.priority, t.effort,
  t.due_date, t.recurrence_json, t.recurrence_count, t.completed_at, t.archived_at, t.source_system, t.source_id,
  t.source_url, t.source_created_at, t.source_updated_at, t.version,
  t.source_metadata_json, t.created_at, t.updated_at,
  t.assignee_user_id,
  p.project_key, p.name AS project_name, p.description AS project_description,
  p.visibility AS project_visibility, p.project_type,
  w.workspace_key, w.name AS workspace_name,
  ${D1_EFFECTIVE_ASSIGNEE_NAME} AS assignee_name,
  ${D1_EFFECTIVE_ASSIGNEE_EMAIL} AS assignee_email,
  u.principal_type AS assignee_principal_type,
  creator.id AS creator_user_id,
  COALESCE(NULLIF(TRIM(creator.first_name || ' ' || creator.last_name), ''), creator.email)
    AS creator_name,
  creator.email AS creator_email,
  creator.photo_url AS creator_photo_url,
  creator.principal_type AS creator_principal_type`;

/** Do not cache absence: a long-lived Worker must observe the subsequent migration. */
export async function taskAttachmentsAvailable(db: Env['DB']): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'task_attachments'")
    .first<{ ok: number }>();
  return Boolean(row?.ok);
}

/** Legacy reads do not reference columns or tables that have not been added yet. */
export function d1TaskColumns(planning: boolean, attachments = false, agile = false) {
  return `${D1_TASK_COLUMNS}${planning ? ', t.due_time, t.due_timezone, t.duration_minutes, t.deadline_date' : ''}${
    attachments
      ? ', (SELECT count(*) FROM task_attachments a WHERE a.task_id=t.id AND a.deleted_at IS NULL) AS attachment_count'
      : ''
  }${
    agile
      ? `, t.issue_type, t.story_points, t.issue_key, t.backlog_rank,
        (SELECT json_object('key', s.sprint_key, 'name', s.name, 'state', s.state, 'startDate', s.start_date, 'endDate', s.end_date)
         FROM sprints s WHERE s.id = t.sprint_id) AS sprint_json,
        (SELECT json_object('key', e.task_key, 'seq', e.seq, 'issueKey', e.issue_key, 'title', e.title)
         FROM tasks e WHERE e.id = t.epic_id AND e.archived_at IS NULL) AS epic_json,
        CASE WHEN t.issue_type = 'epic' THEN (SELECT COUNT(*) FROM tasks ec WHERE ec.epic_id = t.id AND ec.archived_at IS NULL) ELSE NULL END AS epic_total_count,
        CASE WHEN t.issue_type = 'epic' THEN (SELECT COUNT(*) FROM tasks ec WHERE ec.epic_id = t.id AND ec.archived_at IS NULL AND ec.status = 'done') ELSE NULL END AS epic_completed_count,
        CASE WHEN t.issue_type = 'epic' THEN (SELECT COALESCE(SUM(ec.story_points), 0) FROM tasks ec WHERE ec.epic_id = t.id AND ec.archived_at IS NULL) ELSE NULL END AS epic_total_points,
        CASE WHEN t.issue_type = 'epic' THEN (SELECT COALESCE(SUM(ec.story_points), 0) FROM tasks ec WHERE ec.epic_id = t.id AND ec.archived_at IS NULL AND ec.status = 'done') ELSE NULL END AS epic_completed_points`
      : ''
  }`;
}

// Only for direct references. Project directories, list filters and edit gates stay project-scoped.
export function taskAccessClause(
  userId: number,
  participants: boolean,
  project = true,
  placements = false,
) {
  if (!project)
    return participants
      ? { sql: participantAccess('?'), bindings: [userId] }
      : { sql: '0', bindings: [] };
  const access = taskProjectAccess(placements);
  return participants
    ? { sql: `(${access} OR ${participantAccess('?')})`, bindings: [userId, userId] }
    : { sql: access, bindings: [userId] };
}

export async function singleTaskAccess(db: Env['DB'], userId: number, placements = false) {
  const enabled = await participantsAvailable(db);
  return { enabled, ...taskAccessClause(userId, enabled, true, placements) };
}

export function parseD1Json(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function publicD1Comment(row: D1CommentRow, currentUserId: number | null) {
  return {
    id: row.id,
    body: row.body,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    editedAt: row.edited_at,
    canDelete: row.author_user_id === currentUserId,
    author: { name: row.author_name || row.author_email, email: row.author_email },
  };
}

type ParsedSprint = {
  key: string;
  name: string;
  state: SprintState;
  startDate: string | null;
  endDate: string | null;
};

type ParsedEpic = {
  key: string;
  reference: string;
  issueKey: string | null;
  title: string;
};

function parseSprintJson(value: string | null | undefined): ParsedSprint | null {
  if (!value) return null;
  const parsed = parseD1Json(value);
  if (typeof parsed.key !== 'string' || typeof parsed.name !== 'string') return null;
  const state = parsed.state as SprintState;
  if (!['planned', 'active', 'completed'].includes(state)) return null;
  return {
    key: parsed.key,
    name: parsed.name,
    state,
    startDate: typeof parsed.startDate === 'string' ? parsed.startDate : null,
    endDate: typeof parsed.endDate === 'string' ? parsed.endDate : null,
  };
}

function parseEpicJson(value: string | null | undefined): ParsedEpic | null {
  if (!value) return null;
  const parsed = parseD1Json(value);
  if (typeof parsed.key !== 'string' || typeof parsed.seq !== 'number') return null;
  return {
    key: parsed.key,
    reference: `T-${parsed.seq}`,
    issueKey: typeof parsed.issueKey === 'string' ? parsed.issueKey : null,
    title: typeof parsed.title === 'string' ? parsed.title : '',
  };
}

export function publicD1Task(row: D1TaskRow, includeContent = false, userId?: number) {
  const metadata = parseD1Json(row.source_metadata_json);
  const content = includeContent ? parseD1Json(row.source_content_json) : undefined;
  const assigneeEmail =
    typeof row.assignee_email === 'string' ? row.assignee_email.trim() || null : null;
  const assigneeName =
    (typeof row.assignee_name === 'string' && row.assignee_name.trim()) || assigneeEmail;
  const sprint = row.sprint_json === undefined ? undefined : parseSprintJson(row.sprint_json);
  const epic = row.epic_json === undefined ? undefined : parseEpicJson(row.epic_json);
  return {
    parent: row.parent_key
      ? { key: row.parent_key, reference: `T-${row.parent_seq}`, title: row.parent_title ?? '' }
      : null,
    section: row.section_key ? { key: row.section_key, name: row.section_name ?? '' } : null,
    subtaskCount: row.subtask_count ?? 0,
    completedSubtaskCount: row.completed_subtask_count ?? 0,
    manualSortKey: row.manual_sort_key ?? null,
    ...(row.placements ? { placements: row.placements } : {}),
    ...(row.issue_type === undefined
      ? {}
      : {
          issueType: row.issue_type,
          storyPoints: row.story_points ?? null,
          issueKey: row.issue_key ?? null,
          backlogRank: row.backlog_rank ?? null,
          sprint: sprint ?? null,
          epic: epic ?? null,
          ...(row.issue_type === 'epic' &&
          row.epic_total_count !== undefined &&
          row.epic_total_count !== null
            ? {
                epicProgress: {
                  total: Number(row.epic_total_count),
                  completed: Number(row.epic_completed_count ?? 0),
                  totalPoints: Number(row.epic_total_points ?? 0),
                  completedPoints: Number(row.epic_completed_points ?? 0),
                },
              }
            : {}),
        }),
    labels: visibleLabels(row, userId),
    key: row.task_key,
    reference: `T-${row.seq}`,
    seq: row.seq,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    effort: row.effort,
    dueDate: row.due_date,
    ...(row.due_time === undefined
      ? {}
      : {
          dueTime: row.due_time,
          dueTimezone: row.due_timezone ?? null,
          durationMinutes: row.duration_minutes ?? null,
          deadlineDate: row.deadline_date ?? null,
        }),
    recurrence: row.recurrence_json
      ? recurrenceSchema.parse(JSON.parse(row.recurrence_json))
      : null,
    recurrenceCount: row.recurrence_count ?? 0,
    completedAt: row.completed_at,
    assignee: assigneeName ? { name: assigneeName, email: assigneeEmail } : null,
    creator: {
      name: row.creator_name || row.creator_email,
      email: row.creator_email,
      photoUrl: row.creator_photo_url,
    },
    taskTypes: Array.isArray(metadata.taskTypes) ? metadata.taskTypes : [],
    attachments: [],
    attachmentCount: row.attachment_count ?? 0,
    project: {
      key: row.project_key,
      name: row.project_name,
      workspace: { key: row.workspace_key, name: row.workspace_name },
    },
    content,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
  };
}

function taskReference(
  row: Pick<D1TaskRow, 'seq' | 'task_key' | 'issue_key'>,
  extraAliases: readonly string[] = [],
): TaskReference {
  const aliases = [
    String(row.seq),
    ...(row.issue_key ? [row.issue_key] : []),
    ...extraAliases.filter((alias) => alias !== row.issue_key && alias !== String(row.seq)),
  ];
  return { native: row.task_key, display: `T-${row.seq}`, aliases };
}

function principal(input: {
  id?: number | null | undefined;
  email: string | null;
  name: string | null;
  kind?: 'human' | 'agent' | null | undefined;
}): TaskPrincipal | null {
  if (!input.id && !input.email && !input.name) return null;
  const email = input.email?.trim() || null;
  const kind =
    input.kind === 'agent' || email?.toLowerCase() === tenantProfile.agent.email.toLowerCase()
      ? 'agent'
      : 'human';
  return {
    reference: input.id ? `user:${input.id}` : `email:${email ?? input.name ?? 'unknown'}`,
    kind,
    name: input.name || email || `User ${input.id}`,
    email,
  };
}

function taskRecord(row: D1TaskRow, userId?: number): TaskRecord {
  const labels = visibleLabels(row, userId);
  const metadata = parseD1Json(row.source_metadata_json) as JsonObject;
  const taskTypes = Array.isArray(metadata.taskTypes)
    ? metadata.taskTypes.filter((value): value is string => typeof value === 'string')
    : [];
  const source = row.source_system
    ? {
        system: row.source_system,
        ...(row.source_id ? { reference: row.source_id } : {}),
        ...(row.source_updated_at ? { revision: row.source_updated_at } : {}),
        ...(row.source_url ? { url: row.source_url } : {}),
        metadata,
      }
    : undefined;
  const sprint = row.sprint_json === undefined ? null : parseSprintJson(row.sprint_json);
  const epic = row.epic_json === undefined ? null : parseEpicJson(row.epic_json);
  return {
    parent: row.parent_key
      ? {
          native: row.parent_key,
          display: `T-${row.parent_seq}`,
          aliases: [String(row.parent_seq)],
        }
      : null,
    tags: labels.map((label) => label.name),
    labelSlugs: labels.map((label) => label.slug),
    reference: taskReference(row),
    revision: String(row.version),
    title: row.title,
    description: row.description,
    status: row.status as TaskWorkflowState,
    priority: row.priority as TaskPriority | null,
    assignee: principal({
      id: row.assignee_user_id,
      email: row.assignee_email,
      name: row.assignee_name,
      kind: row.assignee_principal_type,
    }),
    createdBy: principal({
      id: row.creator_user_id,
      email: row.creator_email,
      name: row.creator_name,
      kind: row.creator_principal_type,
    }),
    dueDate: row.due_date,
    ...(row.due_time === undefined
      ? {}
      : {
          dueTime: row.due_time,
          dueTimezone: row.due_timezone ?? null,
          durationMinutes: row.duration_minutes ?? null,
          deadlineDate: row.deadline_date ?? null,
        }),
    completedAt: row.completed_at,
    archivedAt: row.archived_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    effort: row.effort as TaskEffort | null,
    ...(row.issue_type === undefined
      ? {}
      : {
          issueType: row.issue_type,
          storyPoints: row.story_points ?? null,
          issueKey: row.issue_key ?? null,
          ...(epic
            ? {
                epic: {
                  native: epic.key,
                  display: epic.reference,
                  aliases: epic.issueKey ? [epic.issueKey] : [],
                },
              }
            : { epic: null }),
          ...(sprint
            ? {
                sprints: [
                  {
                    reference: sprint.key,
                    key: sprint.key,
                    name: sprint.name,
                    ...(sprint.state === 'active'
                      ? { status: 'active' as const }
                      : sprint.state === 'completed'
                        ? { status: 'closed' as const }
                        : {}),
                    state: sprint.state,
                    startDate: sprint.startDate,
                    endDate: sprint.endDate,
                  },
                ],
              }
            : {}),
        }),
    taskTypes,
    projects: row.placements
      ? row.placements.map((x) => ({
          reference: x.key,
          key: x.key,
          name: x.name,
          description: null,
          workspace: {
            reference: row.workspace_key,
            key: row.workspace_key,
            name: row.workspace_name,
          },
        }))
      : [
          {
            reference: row.project_key,
            key: row.project_key,
            name: row.project_name,
            description: row.project_description ?? null,
            workspace: {
              reference: row.workspace_key,
              key: row.workspace_key,
              name: row.workspace_name,
            },
            ...(row.project_visibility ? { visibility: row.project_visibility } : {}),
            ...(row.project_type ? { kind: row.project_type } : {}),
          },
        ],
    ...(source ? { source } : {}),
    metadata,
  };
}

function projectRole(row: D1ProjectRow): TaskProjectAccessRole {
  if (row.project_type === 'personal') return 'owner';
  if (row.is_task_admin) return 'admin';
  if (row.workspace_role === 'owner' || row.workspace_role === 'admin') {
    return row.workspace_role;
  }
  return row.member_role ?? row.workspace_role;
}

function projectView(row: D1ProjectRow): TaskProjectView {
  return {
    project: {
      reference: row.project_key,
      key: row.project_key,
      name: row.name,
      description: row.description,
      visibility: row.visibility,
      kind: row.project_type,
      ...(row.default_view === undefined
        ? {}
        : {
            issuePrefix: row.issue_prefix ?? null,
            defaultView: row.default_view,
            sprintsEnabled: Boolean(row.sprints_enabled),
          }),
      workspace: {
        reference: row.workspace_key,
        key: row.workspace_key,
        name: row.workspace_name,
      },
    },
    access: {
      role: projectRole(row),
      canCreateTask: Boolean(row.can_edit_tasks),
      canEditTasks: Boolean(row.can_edit_tasks),
    },
  };
}

function publicProject(row: D1ProjectRow) {
  const activeSprint =
    row.active_sprint_json === undefined ? undefined : parseSprintJson(row.active_sprint_json);
  return {
    color: row.color,
    icon: row.icon,
    parentProjectKey: row.parent_project_key,
    isFavorite: Boolean(row.is_favorite),
    ...(row.default_view === undefined
      ? {}
      : {
          issuePrefix: row.issue_prefix ?? null,
          issueCounter: row.issue_counter ?? 0,
          defaultView: row.default_view,
          sprintsEnabled: Boolean(row.sprints_enabled),
          activeSprint: activeSprint ?? null,
        }),

    key: row.project_key,
    name: row.name,
    description: row.description,
    visibility: row.visibility,
    type: row.project_type,
    workspace: { key: row.workspace_key, name: row.workspace_name },
    role: projectRole(row),
    canCreateTask: Boolean(row.can_edit_tasks),
    canEditTasks: Boolean(row.can_edit_tasks),
  };
}

function historyChanges(value: string): readonly TaskFieldChange[] {
  return Object.entries(parseD1Json(value)).map(([field, change]) => {
    if (change && typeof change === 'object' && !Array.isArray(change)) {
      const sides = change as Record<string, unknown>;
      if ('before' in sides || 'after' in sides) {
        return {
          field,
          ...('before' in sides ? { previous: sides.before as JsonValue } : {}),
          ...('after' in sides ? { current: sides.after as JsonValue } : {}),
        };
      }
    }
    return { field, current: change as JsonValue };
  });
}

function commentView(
  row: D1CommentRow,
  currentUserId: number | null,
  canManageComments: boolean,
): TaskCommentView {
  const comment: TaskComment = {
    reference: `comment:${row.id}`,
    revision: row.updated_at,
    body: row.body,
    author: principal({
      id: row.author_user_id,
      email: row.author_email,
      name: row.author_name,
      kind: row.author_principal_type,
    }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    editedAt: row.edited_at,
    deletedAt: null,
  };
  return {
    comment,
    access: { canDelete: row.author_user_id === currentUserId || canManageComments },
  };
}

// Relationship changes and importer-specific audit data can identify other tasks.
const participantFields = new Set([
  'title',
  'description',
  'status',
  'priority',
  'effort',
  'assigneeEmail',
  'dueDate',
  'dueTime',
  'dueTimezone',
  'deadlineDate',
  'durationMinutes',
  'completedAt',
  'participant',
  'commentId',
  'reason',
]);

function participantEvent(row: D1TaskEventRow) {
  const changes = Object.entries(parseD1Json(row.changes_json)).filter(([field]) =>
    participantFields.has(field),
  );
  return { ...row, changes_json: JSON.stringify(Object.fromEntries(changes)) };
}

function historyEvent(row: D1TaskEventRow): TaskHistoryEvent {
  return {
    reference: `task-event:${row.id}`,
    revision: null,
    action: row.action,
    actor: principal({
      id: row.actor_user_id,
      email: row.actor_email,
      name: row.actor_name,
      kind: row.actor_principal_type,
    }),
    changes: historyChanges(row.changes_json),
    occurredAt: row.created_at,
  };
}

function numericUserReference(reference: string) {
  const match = /^user:([1-9][0-9]*)$/.exec(reference);
  if (!match?.[1]) return null;
  const userId = Number(match[1]);
  return Number.isSafeInteger(userId) ? userId : null;
}

function emailPrincipalReference(reference: string) {
  if (!reference.startsWith('email:')) return null;
  const value = reference.slice('email:'.length).trim();
  return value || null;
}

function encodeTaskCursor(afterSequence: number) {
  const encoded = btoa(String(afterSequence))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
  return `${D1_TASK_CURSOR_PREFIX}${encoded}`;
}

function decodeTaskCursor(cursor: string | undefined): number | null | undefined {
  if (cursor === undefined) return undefined;
  if (!cursor.startsWith(D1_TASK_CURSOR_PREFIX)) return null;
  const encoded = cursor
    .slice(D1_TASK_CURSOR_PREFIX.length)
    .replaceAll('-', '+')
    .replaceAll('_', '/');
  const padding = '='.repeat((4 - (encoded.length % 4)) % 4);
  try {
    const decoded = atob(`${encoded}${padding}`);
    if (!/^[1-9][0-9]*$/.test(decoded)) return null;
    const value = Number(decoded);
    return Number.isSafeInteger(value) ? value : null;
  } catch {
    return null;
  }
}

function projectKey(reference: string) {
  return reference.startsWith('project:') ? reference.slice('project:'.length) : reference;
}

/**
 * Default D1 read slice. Mutation methods are intentionally absent until their
 * transactions, audit records, and notification outbox semantics move together.
 */
export class D1TaskReadBackend implements D1TaskBackendReads, D1TaskWorkspaceBackendReads {
  readonly capabilities: TaskDomainCapabilities;
  constructor(
    private readonly db: Env['DB'],
    private readonly placements = false,
  ) {
    this.capabilities = placements
      ? { ...D1_TASK_CAPABILITIES, projectCardinality: 'multiple' }
      : D1_TASK_CAPABILITIES;
  }

  resolveTaskReference(reference: string, context: TaskAccessContext) {
    return this.resolveReference(reference, context, true);
  }

  resolveProjectTaskReference(reference: string, context: TaskAccessContext) {
    return this.resolveReference(reference, context, false);
  }

  private async resolveReference(
    reference: string,
    context: TaskAccessContext,
    allowParticipants: boolean,
  ) {
    const userId = await this.userId(context);
    if (!userId) return { outcome: 'not-found' as const };
    const access = allowParticipants
      ? await singleTaskAccess(this.db, userId, this.placements)
      : taskAccessClause(userId, false, true, this.placements);
    const trimmed = reference.trim();
    const agile = await agileSchemaAvailable(this.db);
    const keyColumns =
      agile && this.placements
        ? `t.id,t.task_key,t.seq,${D1_PROJECT_ACCESS} AS home_access,t.issue_key`
        : agile
          ? 't.id, t.task_key, t.seq, t.issue_key'
          : 't.id, t.task_key, t.seq';
    let row = await this.db
      .prepare(
        `SELECT ${keyColumns} FROM tasks t
         JOIN projects p ON p.id = t.project_id
         WHERE t.task_key = ? AND t.archived_at IS NULL AND p.archived_at IS NULL
           AND ${access.sql}
         LIMIT 1`,
      )
      .bind(...(agile && this.placements ? [userId] : []), trimmed, ...access.bindings)
      .first<Pick<D1TaskRow, 'id' | 'seq' | 'task_key' | 'issue_key' | 'home_access'>>();
    if (!row && agile && ISSUE_KEY_PATTERN.test(trimmed)) {
      const upperKey = trimmed.toUpperCase();
      row = await this.db
        .prepare(
          `SELECT ${keyColumns} FROM tasks t
           JOIN projects p ON p.id = t.project_id
           WHERE (
             t.issue_key = ?
             OR EXISTS (
               SELECT 1 FROM task_key_aliases a
               WHERE a.task_id = t.id AND a.alias = ? COLLATE NOCASE
             )
           )
             AND t.archived_at IS NULL AND p.archived_at IS NULL
             AND ${this.placements ? D1_PROJECT_ACCESS : access.sql}
           LIMIT 1`,
        )
        .bind(
          ...(this.placements ? [userId] : []),
          upperKey,
          upperKey,
          ...(this.placements ? [userId] : access.bindings),
        )
        .first<Pick<D1TaskRow, 'id' | 'seq' | 'task_key' | 'issue_key' | 'home_access'>>();
    }
    const sequence = /^(?:T-)?([1-9][0-9]*)$/i.exec(trimmed)?.[1];
    if (!row && sequence) {
      row = await this.db
        .prepare(
          `SELECT ${keyColumns} FROM tasks t
           JOIN projects p ON p.id = t.project_id
           WHERE t.seq = ? AND t.archived_at IS NULL AND p.archived_at IS NULL
             AND ${access.sql}
           LIMIT 1`,
        )
        .bind(...(agile && this.placements ? [userId] : []), Number(sequence), ...access.bindings)
        .first<Pick<D1TaskRow, 'id' | 'seq' | 'task_key' | 'issue_key' | 'home_access'>>();
    }
    if (!row) return { outcome: 'not-found' as const };
    if (row.home_access === 0) row.issue_key = null;
    const aliases =
      agile && row.home_access !== 0
        ? (
            await this.db
              .prepare('SELECT alias FROM task_key_aliases WHERE task_id = ? ORDER BY created_at')
              .bind(row.id)
              .all<{ alias: string }>()
          ).results.map((entry) => entry.alias)
        : [];
    return { outcome: 'resolved' as const, reference: taskReference(row, aliases) };
  }

  async listTasks(query: TaskListQuery, context: TaskAccessContext): Promise<TaskPage> {
    const userId = await this.userId(context);
    if (!userId) return { tasks: [] };
    const afterSequence = decodeTaskCursor(query.cursor);
    if (afterSequence === null) return { tasks: [], nextCursor: null };
    const limit = Math.max(1, Math.min(Math.trunc(query.limit ?? 500), 500));
    const rows = await this.taskRows(query, userId, {
      limit,
      ...(afterSequence === undefined ? {} : { afterSequence }),
      lookahead: true,
    });
    const hasMore = rows.length > limit;
    const visibleRows = rows.slice(0, limit);
    const lastVisibleSequence = visibleRows.at(-1)?.seq;
    return {
      tasks: visibleRows.map((row) => taskRecord(row, userId)),
      nextCursor:
        hasMore && lastVisibleSequence !== undefined ? encodeTaskCursor(lastVisibleSequence) : null,
    };
  }

  /** Keep the original ordered union, with a bounded page for each view in one batch. */
  async listMcpTaskViews(query: D1TaskApiListQuery, context: TaskAccessContext, offset: number) {
    const userId = await this.userId(context);
    if (!userId) return [];
    const [planning, attachments, agile] = await Promise.all([
      taskPlanningAvailable(this.db),
      taskAttachmentsAvailable(this.db),
      agileSchemaAvailable(this.db),
    ]);
    const views = query.view === 'all' ? mcpTaskViews : [query.view];
    const statements = views.flatMap((view) => {
      const statement = this.taskRowsStatement(
        { ...query, view, limit: mcpViewPageSize, mcpOffset: offset },
        userId,
        undefined,
        planning,
        attachments,
        agile,
      );
      return statement ? [statement] : [];
    });
    if (!statements.length) return [];
    const batches = await this.db.batch<D1TaskRow>(statements);
    const project = projectKey(query.project);
    return batches.map(({ results }) =>
      results.map((row) => publicD1Task(projectTask(row, project), false, userId)),
    );
  }

  async listTasksForApi(query: D1TaskApiListQuery, context: TaskAccessContext) {
    const userId = await this.userId(context);
    if (!userId) return [];
    let today: string | undefined;
    if (query.view === 'today' || query.view === 'upcoming') {
      const preference = await readUserTimezone(this.db, userId);
      today = localDate(new Date(), preference.timezone);
    }
    const rows = await this.taskRows({ ...query, today, view: query.view, limit: 500 }, userId);
    return rows.map((row) => publicD1Task(row, false, userId));
  }

  async getTask(
    reference: string,
    options: { comments?: boolean; history?: boolean },
    context: TaskAccessContext,
  ): Promise<TaskReadResult | null> {
    const userId = await this.userId(context);
    if (!userId) return null;
    const detail = await this.taskDetail(reference, userId, options);
    if (!detail) return null;
    return {
      task: taskRecord(detail.task, userId),
      access: { canEdit: detail.canEdit, canComment: detail.canComment },
      ...(detail.comments
        ? {
            comments: detail.comments.map((row) =>
              commentView(row, detail.canDeleteOwn ? userId : null, detail.canManageComments),
            ),
          }
        : {}),
      ...(detail.activity ? { history: detail.activity.map(historyEvent) } : {}),
    };
  }

  async getTaskForApi(reference: string, context: TaskAccessContext) {
    const userId = await this.userId(context);
    if (!userId) return null;
    const detail = await this.taskDetail(reference, userId, {
      comments: true,
      history: true,
      historyLimit: 100,
    });
    if (!detail) return null;
    const [attachmentsAvailable, agile] = await Promise.all([
      taskAttachmentsAvailable(this.db),
      agileSchemaAvailable(this.db),
    ]);
    const epicIssues =
      !detail.participantOnly &&
      detail.task.home_access !== 0 &&
      agile &&
      detail.task.issue_type === 'epic'
        ? (
            await this.db
              .prepare(`SELECT ${d1TaskColumns(false, attachmentsAvailable, agile)}
            FROM tasks t JOIN projects p ON p.id = t.project_id
            JOIN workspaces w ON w.id = p.workspace_id
            LEFT JOIN users u ON u.id = t.assignee_user_id
            JOIN users creator ON creator.id = t.created_by_user_id
            WHERE t.epic_id = ? AND t.archived_at IS NULL
            ORDER BY t.backlog_rank IS NULL, t.backlog_rank, t.sort_key, t.seq`)
              .bind(detail.task.id)
              .all<D1TaskRow>()
          ).results
        : null;
    const epicProgress =
      !detail.participantOnly &&
      detail.task.home_access !== 0 &&
      agile &&
      detail.task.issue_type === 'epic'
        ? await this.db
            .prepare(
              `SELECT
                 COUNT(*) AS total,
                 SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS completed,
                 COALESCE(SUM(story_points), 0) AS totalPoints,
                 COALESCE(SUM(CASE WHEN status = 'done' THEN story_points ELSE 0 END), 0) AS completedPoints
               FROM tasks
               WHERE epic_id = ? AND archived_at IS NULL`,
            )
            .bind(detail.task.id)
            .first<{
              total: number;
              completed: number | null;
              totalPoints: number | null;
              completedPoints: number | null;
            }>()
        : null;
    const aliases =
      agile && detail.task.home_access !== 0
        ? (
            await this.db
              .prepare('SELECT alias FROM task_key_aliases WHERE task_id = ? ORDER BY created_at')
              .bind(detail.task.id)
              .all<{ alias: string }>()
          ).results.map((entry) => entry.alias)
        : undefined;
    const subtasks = detail.participantOnly
      ? []
      : (
          await this.db
            .prepare(`SELECT ${d1TaskColumns(false, attachmentsAvailable, agile)}${this.placements ? placementColumns : ''}
          FROM tasks t JOIN projects p ON p.id = t.project_id
          JOIN workspaces w ON w.id = p.workspace_id
          LEFT JOIN users u ON u.id = t.assignee_user_id
          JOIN users creator ON creator.id = t.created_by_user_id
          WHERE t.parent_task_id = ? AND t.archived_at IS NULL
          ${this.placements ? `AND ${taskProjectAccess(true)}` : ''}
          ORDER BY t.manual_sort_key IS NULL, t.manual_sort_key, t.sort_key`)
            .bind(
              ...(this.placements ? [userId, userId, userId, userId] : []),
              detail.task.id,
              ...(this.placements ? [userId] : []),
            )
            .all<D1TaskRow>()
        ).results.map((row) => publicD1Task(projectTask(row), false, userId));
    return {
      task: {
        ...publicD1Task(detail.task, !detail.participantOnly, userId),
        ...(aliases ? { aliases } : {}),
        ...(epicIssues
          ? {
              epicIssues: epicIssues.map((row) => publicD1Task(row, false, userId)),
              epicProgress: {
                total: Number(epicProgress?.total ?? 0),
                completed: Number(epicProgress?.completed ?? 0),
                totalPoints: Number(epicProgress?.totalPoints ?? 0),
                completedPoints: Number(epicProgress?.completedPoints ?? 0),
              },
            }
          : {}),
        subtasks,
        ...(detail.task.home_access === 0
          ? {
              subtaskCount: subtasks.length,
              completedSubtaskCount: subtasks.filter((task) => task.status === 'done').length,
            }
          : {}),
        attachments:
          !detail.participantOnly && attachmentsAvailable
            ? (
                await this.db
                  .prepare(`SELECT attachment_key AS key, original_filename AS filename,
          content_type AS contentType, size_bytes AS sizeBytes, checksum_sha256 AS checksumSha256,
          created_at AS createdAt FROM task_attachments WHERE task_id=? AND deleted_at IS NULL ORDER BY id`)
                  .bind(detail.task.id)
                  .all()
              ).results
            : [],
        ...(detail.participants
          ? { participants: detail.participants, participantOnly: detail.participantOnly }
          : {}),
        canEdit: detail.canEdit,
        canComment: detail.canComment,
        comments: (detail.comments ?? []).map((row) =>
          publicD1Comment(row, detail.canDeleteOwn ? userId : null),
        ),
        activity: (detail.activity ?? []).map((row) => ({
          id: row.id,
          action: row.action,
          changes: parseD1Json(row.changes_json),
          createdAt: row.created_at,
          actor: { name: row.actor_name || row.actor_email, email: row.actor_email },
        })),
      },
    };
  }

  async listProjects(context: TaskAccessContext): Promise<readonly TaskProjectView[]> {
    const userId = await this.userId(context);
    if (!userId) return [];
    return (await this.projectRows(userId)).map(projectView);
  }

  async listProjectsForApi(context: TaskAccessContext) {
    const userId = await this.userId(context);
    if (!userId) return [];
    return (await this.projectRows(userId)).map(publicProject);
  }

  async listProjectMembers(
    reference: string,
    context: TaskAccessContext,
  ): Promise<AccessLookupResult<readonly TaskProjectMember[]>> {
    const result = await this.projectMemberRows(projectKey(reference), context);
    if (!result) return { outcome: 'not-found' };
    return {
      outcome: 'found',
      value: result.map((row) => ({
        principal: principal({
          id: row.id,
          email: row.email,
          name: row.name,
          kind: row.principal_type,
        }) as TaskPrincipal,
        role: row.role,
      })),
    };
  }

  async listProjectMembersForApi(reference: string, context: TaskAccessContext) {
    const result = await this.projectMemberRows(projectKey(reference), context);
    return result?.map(({ email, name, role }) => ({ email, name, role })) ?? null;
  }

  async listProjectAssignees(
    reference: string,
    context: TaskAccessContext,
  ): Promise<AccessLookupResult<readonly TaskPrincipal[]>> {
    const result = await this.projectAssigneeRows(projectKey(reference), context);
    if (!result) return { outcome: 'not-found' };
    return {
      outcome: 'found',
      value: result.map(
        (row) =>
          principal({
            id: row.id,
            email: row.email,
            name: row.name,
            kind: row.principal_type,
          }) as TaskPrincipal,
      ),
    };
  }

  async listProjectAssigneesForApi(reference: string, context: TaskAccessContext) {
    const result = await this.projectAssigneeRows(projectKey(reference), context);
    return result?.map(({ email, name }) => ({ email, name })) ?? null;
  }

  private async userId(context: TaskAccessContext) {
    const nativeId = numericUserReference(context.identity.principal.reference);
    if (nativeId) return nativeId;
    const email = context.identity.principal.email?.trim();
    if (!email) return null;
    const user = await this.db
      .prepare(
        `SELECT id FROM users
         WHERE email = ? COLLATE NOCASE AND status = 'active'`,
      )
      .bind(email)
      .first<{ id: number }>();
    return user?.id ?? null;
  }

  private async taskRows(query: D1TaskRowQuery, userId: number, page?: D1TaskRowPage) {
    const [planning, attachments, agile] = await Promise.all([
      taskPlanningAvailable(this.db),
      taskAttachmentsAvailable(this.db),
      agileSchemaAvailable(this.db),
    ]);
    const statement = this.taskRowsStatement(query, userId, page, planning, attachments, agile);
    return statement
      ? (await statement.all<D1TaskRow>()).results.map((row) =>
          projectTask(row, query.project ? projectKey(query.project) : undefined),
        )
      : [];
  }

  private taskRowsStatement(
    query: D1TaskRowQuery,
    userId: number,
    page: D1TaskRowPage | undefined,
    planning: boolean,
    attachments: boolean,
    agile = false,
  ) {
    const scoped = this.placements && Boolean(query.project);
    const clauses = [
      scoped ? D1_PROJECT_ACCESS.replace(/\bp\./g, 'board.') : taskProjectAccess(this.placements),
    ];
    const values: unknown[] = [userId];
    if (!query.includeArchived) {
      clauses.unshift('t.archived_at IS NULL', 'p.archived_at IS NULL');
    }

    if (query.project) {
      const boardKey = projectKey(query.project);
      if (scoped) values.unshift(boardKey, boardKey);
      else {
        clauses.push('p.project_key = ?');
        values.push(boardKey);
      }
    }
    if (tenantProfile.capabilities.hideAgentTasks && query.hideAgentTasks) {
      clauses.push(
        `(${D1_NORMALIZED_ASSIGNEE_EMAIL} IS NULL
          OR ${D1_NORMALIZED_ASSIGNEE_EMAIL} COLLATE NOCASE <> ?)`,
      );
      values.push(tenantProfile.agent.email);
    }
    // Apply the same exclusions as the browser before the legacy list cap.
    if (query.view === 'mine' && query.needsMe) {
      const labels = needsMeExcludedLabels.map(() => '?').join(',');
      clauses.push(`t.status NOT IN (${needsMeExcludedStatuses.map(() => '?').join(',')})
        AND NOT EXISTS (SELECT 1 FROM task_labels tl JOIN labels l ON l.id = tl.label_id
          WHERE tl.task_id = t.id AND l.workspace_id = t.workspace_id
            AND (l.owner_user_id IS NULL OR l.owner_user_id = ?)
            AND (l.slug COLLATE NOCASE IN (${labels}) OR l.name COLLATE NOCASE IN (${labels})))`);
      values.push(
        ...needsMeExcludedStatuses,
        userId,
        ...needsMeExcludedLabels,
        ...needsMeExcludedLabels,
      );
    }
    if (query.view) {
      const viewFilter = taskViewFilter(query.view, query.today);
      clauses.push(viewFilter.sql);
      if (viewFilter.assignedToCurrentUser) values.push(userId);
      if (viewFilter.dates) values.push(...viewFilter.dates);
    } else if (query.statuses) {
      if (query.statuses.length === 0) return null;
      clauses.push(`t.status IN (${query.statuses.map(() => '?').join(', ')})`);
      values.push(...query.statuses);
    }
    if (query.priorities) {
      if (query.priorities.length === 0) return null;
      const priorities = query.priorities.filter((value): value is TaskPriority => value !== null);
      const includesNull = query.priorities.includes(null);
      const filters: string[] = [];
      if (priorities.length > 0) {
        filters.push(`t.priority IN (${priorities.map(() => '?').join(', ')})`);
        values.push(...priorities);
      }
      if (includesNull) filters.push('t.priority IS NULL');
      clauses.push(`(${filters.join(' OR ')})`);
    }
    if (query.assignee === null) {
      clauses.push(`NOT ${D1_EFFECTIVE_ASSIGNEE_PRESENT}`);
    } else if (query.assignee !== undefined) {
      const assigneeUserId = numericUserReference(query.assignee);
      if (assigneeUserId) {
        clauses.push('t.assignee_user_id = ?');
        values.push(assigneeUserId);
      } else {
        const assigneeEmail = emailPrincipalReference(query.assignee);
        if (!assigneeEmail) return null;
        clauses.push(
          `(${D1_NORMALIZED_ASSIGNEE_EMAIL} = ? COLLATE NOCASE
            OR (
              ${D1_NORMALIZED_ASSIGNEE_EMAIL} IS NULL
              AND NULLIF(TRIM(CAST(${D1_EFFECTIVE_ASSIGNEE_NAME} AS TEXT)), '') = ? COLLATE NOCASE
            ))`,
        );
        values.push(assigneeEmail, assigneeEmail);
      }
    }
    if (query.excludeAssigneeKinds?.length) {
      const excludeAgent = query.excludeAssigneeKinds.includes('agent');
      const excludeHuman = query.excludeAssigneeKinds.includes('human');
      if (excludeAgent && excludeHuman) {
        clauses.push(`NOT ${D1_EFFECTIVE_ASSIGNEE_PRESENT}`);
      } else if (excludeAgent || excludeHuman) {
        const isAgent = `(COALESCE(u.principal_type = 'agent', 0)
          OR LOWER(COALESCE(${D1_NORMALIZED_ASSIGNEE_EMAIL}, '')) = LOWER(?))`;
        clauses.push(
          `(
            NOT ${D1_EFFECTIVE_ASSIGNEE_PRESENT}
            OR ${excludeAgent ? `NOT ${isAgent}` : isAgent}
          )`,
        );
        values.push(tenantProfile.agent.email);
      }
    }
    if (this.placements && (query.sprint || query.epic || query.sort === 'backlog')) {
      clauses.push(scoped ? 'board.id=t.project_id' : D1_PROJECT_ACCESS);
      if (!scoped) values.push(userId);
    }
    if (query.parent === null) {
      if (scoped) clauses.push('loc.parent_task_id IS NULL');
      else if (this.placements) {
        clauses.push(`(t.parent_task_id IS NULL OR NOT ${D1_PROJECT_ACCESS})`);
        values.push(userId);
      } else clauses.push('t.parent_task_id IS NULL');
    } else if (query.parent !== undefined) {
      if (this.placements) {
        clauses.push(`t.parent_task_id IN (SELECT t.id FROM tasks t JOIN projects p ON p.id=t.project_id
       WHERE t.task_key=? AND t.archived_at IS NULL AND p.archived_at IS NULL AND ${taskProjectAccess(true)})`);
        values.push(query.parent, userId);
      } else {
        clauses.push('t.parent_task_id = (SELECT id FROM tasks WHERE task_key = ?)');
        values.push(query.parent);
      }
    }
    if (query.tags?.length) {
      for (const tag of query.tags) {
        clauses.push(
          `EXISTS(SELECT 1 FROM task_labels tl JOIN labels l ON l.id=tl.label_id WHERE tl.task_id=t.id AND (l.owner_user_id IS NULL OR l.owner_user_id=?) AND (l.name=? COLLATE NOCASE OR l.slug=? COLLATE NOCASE))`,
        );
        values.push(userId, tag, tag);
      }
    }
    if (query.dueBefore) {
      clauses.push('t.due_date <= ?');
      values.push(query.dueBefore);
    }
    if (agile && query.sprint) {
      const sprintFilter = query.sprint.trim();
      if (sprintFilter === 'none' || sprintFilter === 'backlog') {
        clauses.push('t.sprint_id IS NULL');
      } else if (sprintFilter === 'active') {
        clauses.push(
          "EXISTS (SELECT 1 FROM sprints sp WHERE sp.id = t.sprint_id AND sp.state = 'active')",
        );
      } else if (sprintFilter === 'planning') {
        clauses.push(
          "t.parent_task_id IS NULL AND (t.issue_type = 'epic' OR EXISTS (SELECT 1 FROM sprints sp WHERE sp.id = t.sprint_id AND sp.state IN ('planned', 'active')) OR (t.sprint_id IS NULL AND t.status != 'done'))",
        );
      } else {
        clauses.push(
          'EXISTS (SELECT 1 FROM sprints sp WHERE sp.id = t.sprint_id AND sp.sprint_key = ?)',
        );
        values.push(sprintFilter);
      }
    }
    if (agile && query.epic) {
      const epicFilter = query.epic.trim();
      if (epicFilter === 'none') {
        clauses.push('t.epic_id IS NULL');
      } else {
        clauses.push(
          'EXISTS (SELECT 1 FROM tasks ep WHERE ep.id = t.epic_id AND ep.archived_at IS NULL AND (ep.task_key = ? OR ep.issue_key = ?))',
        );
        values.push(epicFilter, epicFilter.toUpperCase());
      }
    }
    if (agile && query.issueType) {
      const types = query.issueType
        .split(',')
        .map((value) => value.trim().toLowerCase())
        .filter((value) => ['epic', 'story', 'task', 'bug', 'subtask'].includes(value));
      if (types.length > 0) {
        clauses.push(`t.issue_type IN (${types.map(() => '?').join(', ')})`);
        values.push(...types);
      }
    }
    if (query.search) {
      const issueAccess = this.placements
        ? `EXISTS(SELECT 1 FROM projects p WHERE p.id=t.project_id AND ${D1_PROJECT_ACCESS}) AND `
        : '';
      const trimmedSearch = query.search.trim();
      const seqMatch = /^T-([1-9][0-9]*)$/i.exec(trimmedSearch);
      const escaped = trimmedSearch
        .replaceAll('\\', '\\\\')
        .replaceAll('%', '\\%')
        .replaceAll('_', '\\_');
      if (agile && seqMatch?.[1]) {
        const upperKey = trimmedSearch.toUpperCase();
        clauses.push(
          `(t.seq = ? OR (${issueAccess}(t.issue_key = ? OR EXISTS (SELECT 1 FROM task_key_aliases a WHERE a.task_id = t.id AND a.alias = ? COLLATE NOCASE))) OR t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\')`,
        );
        values.push(
          Number(seqMatch[1]),
          ...(this.placements ? [userId] : []),
          upperKey,
          upperKey,
          `%${escaped}%`,
          `%${escaped}%`,
        );
      } else if (agile && ISSUE_KEY_PATTERN.test(trimmedSearch)) {
        const upperKey = trimmedSearch.toUpperCase();
        clauses.push(
          `((${issueAccess}(t.issue_key = ? OR EXISTS (SELECT 1 FROM task_key_aliases a WHERE a.task_id = t.id AND a.alias = ? COLLATE NOCASE))) OR t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\')`,
        );
        values.push(
          ...(this.placements ? [userId] : []),
          upperKey,
          upperKey,
          `%${escaped}%`,
          `%${escaped}%`,
        );
      } else {
        clauses.push("(t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\')");
        const rawEscaped = query.search
          .replaceAll('\\', '\\\\')
          .replaceAll('%', '\\%')
          .replaceAll('_', '\\_');
        values.push(`%${rawEscaped}%`, `%${rawEscaped}%`);
      }
    }
    if (page?.afterSequence !== undefined) {
      clauses.push('t.seq < ?');
      values.push(page.afterSequence);
    }

    const timeOrder = planning
      ? `CASE WHEN t.due_time IS NULL THEN 0 ELSE 1 END, t.due_time ASC, COALESCE(t.due_timezone, ''), CASE WHEN t.due_time IS NOT NULL THEN t.seq END DESC,`
      : '';
    const orderBy: Record<string, string> = {
      manual: scoped
        ? 'loc.manual_sort_key IS NULL, loc.manual_sort_key, t.sort_key,t.id'
        : 't.manual_sort_key IS NULL, t.manual_sort_key, t.sort_key',
      ...(agile
        ? { backlog: 't.backlog_rank IS NULL, t.backlog_rank, t.sort_key, t.seq ASC' }
        : {}),
      due_asc: `CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END, t.due_date ASC, ${timeOrder} t.created_at DESC, t.seq DESC`,
      due_desc: `CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END, t.due_date DESC, ${timeOrder} t.created_at DESC, t.seq DESC`,
      created_desc: 't.created_at DESC, t.seq DESC',
      created_asc: 't.created_at ASC, t.seq ASC',
      owner_asc:
        'CASE WHEN assignee_name IS NULL THEN 1 ELSE 0 END, assignee_name COLLATE NOCASE ASC, t.title COLLATE NOCASE ASC',
      owner_desc:
        'CASE WHEN assignee_name IS NULL THEN 1 ELSE 0 END, assignee_name COLLATE NOCASE DESC, t.title COLLATE NOCASE ASC',
      updated_desc: 't.updated_at DESC, t.seq DESC',
      title_asc: 't.title COLLATE NOCASE ASC, t.seq DESC',
      title_desc: 't.title COLLATE NOCASE DESC, t.seq DESC',
    };
    const selectedOrder = query.sort ? orderBy[query.sort] : undefined;
    const defaultOrder = `CASE t.status WHEN 'backlog' THEN 0 WHEN 'not_started' THEN 1
           WHEN 'in_progress' THEN 2 WHEN 'blocked' THEN 3 ELSE 4 END,
         CASE t.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END,
         CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END, t.due_date, ${timeOrder} t.updated_at DESC`;
    const limit = page?.limit ?? Math.max(1, Math.min(Math.trunc(query.limit ?? 500), 500));
    const queryLimit = page?.lookahead ? limit + 1 : limit;
    const calendar = query.view === 'today' || query.view === 'upcoming';
    const rowOrder = page
      ? 't.seq DESC'
      : scoped && (!query.sort || query.sort === 'manual')
        ? orderBy.manual
        : calendar
          ? `t.due_date ASC, ${timeOrder} t.seq ASC, t.task_key ASC`
          : (selectedOrder ?? defaultOrder);
    if (query.mcpOffset !== undefined) values.push(query.mcpOffset);
    return this.db
      .prepare(
        `SELECT ${d1TaskColumns(planning, attachments, agile)}${this.placements ? placementColumns : ''}
           FROM ${scoped ? `${boardLocations('key')} JOIN projects board ON board.id=loc.project_id` : 'tasks t'}
           JOIN projects p ON p.id=t.project_id
           JOIN workspaces w ON w.id = p.workspace_id
           LEFT JOIN users u ON u.id = t.assignee_user_id
           JOIN users creator ON creator.id = t.created_by_user_id
           WHERE ${clauses.join(' AND ')}
           ORDER BY ${rowOrder}${query.mcpOffset === undefined ? '' : ', t.id'}
           LIMIT ${queryLimit}${query.mcpOffset === undefined ? '' : ' OFFSET ?'}`,
      )
      .bind(...(this.placements ? [userId, userId, userId, userId] : []), ...values);
  }

  private async taskDetail(
    reference: string,
    userId: number,
    options: D1TaskDetailOptions,
  ): Promise<D1TaskDetailRows | null> {
    const [planning, attachments, agile] = await Promise.all([
      taskPlanningAvailable(this.db),
      taskAttachmentsAvailable(this.db),
      agileSchemaAvailable(this.db),
    ]);
    const access = await singleTaskAccess(this.db, userId, this.placements);
    const task = await this.db
      .prepare(
        `SELECT ${d1TaskColumns(planning, attachments, agile)}, t.source_content_json, ${taskProjectAccess(this.placements)} AS project_access${this.placements ? placementColumns : ''}
         FROM tasks t
         JOIN projects p ON p.id = t.project_id
         JOIN workspaces w ON w.id = p.workspace_id
         LEFT JOIN users u ON u.id = t.assignee_user_id
         JOIN users creator ON creator.id = t.created_by_user_id
         WHERE t.task_key = ? AND t.archived_at IS NULL AND p.archived_at IS NULL
           AND ${access.sql}`,
      )
      .bind(
        userId,
        ...(this.placements ? [userId, userId, userId, userId] : []),
        reference,
        ...access.bindings,
      )
      .first<D1TaskRow & { project_access: number }>();
    if (!task) return null;
    projectTask(task);
    const participantOnly = task.project_access === 0;
    // Neither representation may expose related tasks, attachment metadata or raw importer data.
    if (participantOnly) {
      Object.assign(task, {
        parent_key: null,
        parent_seq: null,
        parent_title: null,
        epic_json: null,
        epic_total_count: null,
        epic_completed_count: null,
        epic_total_points: null,
        epic_completed_points: null,
        subtask_count: 0,
        completed_subtask_count: 0,
        attachment_count: 0,
        project_description: null,
        source_metadata_json: null,
        source_content_json: null,
        source_system: null,
      });
    }
    const editAccess = task.placements
      ? task.placements.some((x) => x.canEdit)
      : await this.db
          .prepare(
            `SELECT p.id, p.workspace_id, p.project_key, p.project_type, p.personal_owner_user_id
         FROM projects p
         WHERE p.project_key = ? AND p.archived_at IS NULL AND ${D1_PROJECT_EDIT_ACCESS}`,
          )
          .bind(task.project_key, userId)
          .first<{ id: number }>();
    const participants =
      access.enabled && task.project_type === 'shared'
        ? (
            await this.db
              .prepare(`SELECT tp.user_id AS id, u.email,
            COALESCE(NULLIF(TRIM(u.first_name || ' ' || u.last_name), ''), u.email) AS name,
            active.user_id IS NOT NULL AS active
          FROM task_participants tp JOIN users u ON u.id=tp.user_id
          LEFT JOIN active_task_participants active ON active.task_id=tp.task_id AND active.user_id=tp.user_id
          WHERE tp.task_id=? AND (active.user_id IS NOT NULL OR ?=1) ORDER BY name,u.email`)
              .bind(task.id, (task.home_edit ?? editAccess) ? 1 : 0)
              .all<{ id: number; name: string; email: string; active: number }>()
          ).results
        : undefined;
    const commentAccess = await this.db
      .prepare(
        `SELECT 1 AS allowed FROM effective_user_permissions
         WHERE user_id = ? AND permission_key = 'tasks.comment'`,
      )
      .bind(userId)
      .first<{ allowed: number }>();
    const commentManageAccess = options.comments
      ? await this.db
          .prepare(
            `SELECT 1 AS allowed FROM effective_user_permissions
             WHERE user_id = ? AND permission_key = 'tasks.manage'`,
          )
          .bind(userId)
          .first<{ allowed: number }>()
      : null;
    const comments = options.comments
      ? (
          await this.db
            .prepare(
              `SELECT c.id, c.body, c.created_at, c.updated_at, c.edited_at, c.author_user_id,
                 COALESCE(NULLIF(TRIM(u.first_name || ' ' || u.last_name), ''), u.email)
                   AS author_name,
                 u.email AS author_email, u.principal_type AS author_principal_type
               FROM task_comments c JOIN users u ON u.id = c.author_user_id
               WHERE c.task_id = ? AND c.deleted_at IS NULL ORDER BY c.id`,
            )
            .bind(task.id)
            .all<D1CommentRow>()
        ).results
      : undefined;
    const activity = options.history
      ? (
          await this.db
            .prepare(
              `SELECT event.id, event.action, event.changes_json, event.created_at,
                 event.actor_user_id,
                 COALESCE(NULLIF(TRIM(actor.first_name || ' ' || actor.last_name), ''), actor.email)
                   AS actor_name,
                 actor.email AS actor_email, actor.principal_type AS actor_principal_type
               FROM task_events event JOIN users actor ON actor.id = event.actor_user_id
               WHERE event.task_id = ? ORDER BY event.id DESC${
                 options.historyLimit ? ` LIMIT ${options.historyLimit}` : ''
}`,
            )
            .bind(task.id)
            .all<D1TaskEventRow>()
        ).results
      : undefined;
    return {
      task,
      participantOnly,
      canDeleteOwn: !participantOnly && Boolean(commentAccess?.allowed),
      ...(participants ? { participants } : {}),
      canEdit: Boolean(editAccess),
      canComment: Boolean(
        commentAccess?.allowed || participants?.some((p) => p.active && p.id === userId),
      ),
      canManageComments: Boolean(commentManageAccess?.allowed),
      ...(comments ? { comments } : {}),
      ...(activity
        ? {
            activity:
              participantOnly || task.home_access === 0
                ? activity.map(participantEvent)
                : this.placements
                  ? activity.map((event) => {
                      const fields = parseD1Json(event.changes_json);
                      for (const field of [
                        'projectKey',
                        'sectionKey',
                        'sprintKey',
                        'epicKey',
                        'parentTaskKey',
                      ])
                        delete fields[field];
                      return { ...event, changes_json: JSON.stringify(fields) };
                    })
                  : activity,
          }
        : {}),
    };
  }

  private async projectRows(userId: number) {
    const agile = await agileSchemaAvailable(this.db);
    return (
      await this.db
        .prepare(
          `SELECT p.color,p.icon,(SELECT parent.project_key FROM projects parent WHERE parent.id=p.parent_project_id ${this.placements ? `AND parent.archived_at IS NULL AND ${D1_PROJECT_ACCESS.replace(/\bp\./g, 'parent.').replace('?', 'wm.user_id')}` : ''}) AS parent_project_key, EXISTS(SELECT 1 FROM user_project_favorites f WHERE f.project_id=p.id AND f.user_id=wm.user_id) AS is_favorite, p.project_key, p.name, p.description, p.visibility, p.project_type,
             p.personal_owner_user_id,
             ${
               agile
                 ? `p.issue_prefix, p.issue_counter, p.default_view, p.sprints_enabled,
             (SELECT json_object('key', s.sprint_key, 'name', s.name, 'state', s.state, 'startDate', s.start_date, 'endDate', s.end_date)
              FROM sprints s WHERE s.project_id = p.id AND s.state = 'active' LIMIT 1) AS active_sprint_json,`
                 : ''
}
             w.workspace_key, w.name AS workspace_name,
             wm.role AS workspace_role, pm.role AS member_role,
             EXISTS(
               SELECT 1 FROM effective_user_permissions admin_up
               WHERE admin_up.user_id = wm.user_id AND admin_up.permission_key = 'tasks.manage'
             ) AS is_task_admin,
             CASE WHEN
               (p.project_type = 'personal' AND p.personal_owner_user_id = wm.user_id)
               OR (p.project_type = 'shared' AND (
                 EXISTS(
                   SELECT 1 FROM effective_user_permissions shared_edit_view_up
                   WHERE shared_edit_view_up.user_id = wm.user_id
                     AND shared_edit_view_up.permission_key IN ('tasks.view', 'platform.admin')
                 ) AND (
                   wm.role IN ('owner','admin')
                   OR pm.role IN ('owner','editor')
                   OR EXISTS(
                     SELECT 1 FROM effective_user_permissions edit_up
                     WHERE edit_up.user_id = wm.user_id AND edit_up.permission_key = 'tasks.manage'
                   )
                 )
               ))
             THEN 1 ELSE 0 END AS can_edit_tasks
           FROM projects p
           JOIN workspaces w ON w.id = p.workspace_id
           JOIN workspace_members wm ON wm.workspace_id = p.workspace_id AND wm.user_id = ?
           LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = wm.user_id
           WHERE p.archived_at IS NULL AND w.archived_at IS NULL
             AND (
               (p.project_type = 'personal' AND p.personal_owner_user_id = wm.user_id)
               OR (p.project_type = 'shared' AND (
                 EXISTS(
                   SELECT 1 FROM effective_user_permissions shared_view_up
                   WHERE shared_view_up.user_id = wm.user_id
                     AND shared_view_up.permission_key IN ('tasks.view', 'platform.admin')
                 ) AND (
                   p.visibility = 'workspace'
                   OR wm.role IN ('owner','admin')
                   OR pm.user_id IS NOT NULL
                   OR EXISTS(
                     SELECT 1 FROM effective_user_permissions access_up
                     WHERE access_up.user_id = wm.user_id AND access_up.permission_key = 'tasks.manage'
                   )
                 )
               ))
             )
           ORDER BY CASE WHEN p.project_type = 'personal' THEN 0 ELSE 1 END, w.name, p.name`,
        )
        .bind(userId)
        .all<D1ProjectRow>()
    ).results;
  }

  private async projectMemberRows(projectReference: string, context: TaskAccessContext) {
    const userId = await this.userId(context);
    if (!userId) return null;
    const project = await this.db
      .prepare(`SELECT p.id FROM projects p WHERE p.project_key = ? AND ${D1_PROJECT_ACCESS}`)
      .bind(projectReference, userId)
      .first<{ id: number }>();
    if (!project) return null;
    return (
      await this.db
        .prepare(
          `SELECT u.id, u.email,
             COALESCE(NULLIF(TRIM(u.first_name || ' ' || u.last_name), ''), u.email) AS name,
             u.principal_type, pm.role
           FROM project_members pm JOIN users u ON u.id = pm.user_id
           WHERE pm.project_id = ? ORDER BY name, u.email`,
        )
        .bind(project.id)
        .all<D1ProjectMemberRow>()
    ).results;
  }

  private async projectAssigneeRows(projectReference: string, context: TaskAccessContext) {
    const userId = await this.userId(context);
    if (!userId) return null;
    const project = await this.db
      .prepare(
        `SELECT p.id, p.workspace_id, p.visibility, p.project_type, p.personal_owner_user_id
         FROM projects p WHERE p.project_key = ? AND ${D1_PROJECT_ACCESS}`,
      )
      .bind(projectReference, userId)
      .first<{
        id: number;
        workspace_id: number;
        visibility: string;
        project_type: 'shared' | 'personal';
        personal_owner_user_id: number | null;
      }>();
    if (!project) return null;
    return (
      await this.db
        .prepare(
          `SELECT u.id, u.email,
             COALESCE(NULLIF(TRIM(u.first_name || ' ' || u.last_name), ''), u.email) AS name,
             u.principal_type
           FROM users u
           JOIN workspace_members wm ON wm.user_id = u.id AND wm.workspace_id = ?
           LEFT JOIN project_members pm ON pm.user_id = u.id AND pm.project_id = ?
           WHERE u.status = 'active'
             AND (
               (? = 'personal' AND u.id = ?)
               OR (? = 'shared' AND (
                 ? = 'workspace' OR wm.role IN ('owner','admin') OR pm.user_id IS NOT NULL
               ))
             )
           ORDER BY name, u.email`,
        )
        .bind(
          project.workspace_id,
          project.id,
          project.project_type,
          project.personal_owner_user_id,
          project.project_type,
          project.visibility,
        )
        .all<D1ProjectAssigneeRow>()
    ).results;
  }
}

function visibleLabels(
  row: D1TaskRow,
  user?: number,
): Array<{ id: number; name: string; slug: string; color: string | null }> {
  const labels = JSON.parse(row.labels_json ?? '[]') as Array<{
    id: number;
    name: string;
    slug: string;
    color: string | null;
    owner: number | null;
  }>;
  return labels
    .filter((l) => l.owner === null || l.owner === user)
    .map(({ id, name, slug, color }) => ({ id, name, slug, color }));
}
