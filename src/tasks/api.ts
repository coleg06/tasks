import { generateKeyBetween } from 'fractional-indexing';
import type { Context } from 'hono';
import type { IssueType, ProjectDefaultView } from '../../shared/agile';
import {
  computeNextOccurrence,
  localCalendarDate,
  recurrenceSchema,
} from '../../shared/recurrence';
import { mergeTaskPlanning, validTaskPlanning } from '../../shared/task-planning';
import { tenantProfile } from '../../shared/tenant-profile';
import { readUserTimezone } from '../account/timezone';
import { isUniqueViolation } from '../admin/rbac';
import type { TaskAppEnv, TaskIdentity } from '../app-env';
import { requireTasksSession, taskAccessContext } from '../identity/context';
import { deliverTaskWebhooks } from '../integrations/webhooks';
import { logApplicationError } from '../logging';
import {
  mentionedUserIds,
  sendUserNotification,
  taskNotificationOutboxStatement,
  taskUrl,
  type UserNotification,
} from '../notifications/email';
import {
  agileConstraintError,
  agileListFilterRequested,
  agileProjectWriteRequested,
  agileSchemaAvailable,
  agileTaskWriteRequested,
  issueKeyAssignmentStatements,
} from '../persistence/agile-schema';
import { auditChanges, auditStatement } from '../persistence/d1-audit';
import {
  type D1CommentRow as CommentRow,
  D1TaskReadBackend,
  parseD1Json as parseJson,
  D1_PROJECT_ACCESS as projectAccess,
  D1_PROJECT_EDIT_ACCESS as projectEditAccess,
  publicD1Comment as publicComment,
  publicD1Task as publicTask,
  type D1TaskRow as TaskRow,
  taskAccessClause,
  taskAttachmentsAvailable,
  d1TaskColumns as taskColumns,
} from '../persistence/d1-task-backend';
import { participantsAvailable } from '../persistence/task-participants';
import {
  placementsEnabled,
  taskProjectAccess,
  visibleMentionUserIds,
} from '../persistence/task-placements';
import { planningWriteRequested, taskPlanningAvailable } from '../persistence/task-planning-schema';
import type { SqlStatement } from '../platform/ports';
import { publishInvalidation } from '../realtime/api';
import { isHostedEmail } from '../runtime/identity-config';
import { projectSettingsPatchSchema, taskMutationSchema, taskPatchSchema } from '../shared/schemas';
import { bulkTaskSchema } from '../shared/task-bulk-schema';
import { sortKey, taskAssignmentNotification, taskKeyForCreation } from './service';
import { relationships } from './structure';
import { mcpTaskListOffsets, normalizeTaskView } from './views';

export type { TaskAppEnv, TaskIdentity } from '../app-env';
export { requireTasksSession } from '../identity/context';
export { auditStatement } from '../persistence/d1-audit';
export { sortKey, taskAssignmentNotification, taskKeyForCreation } from './service';

type AppContext = Context<TaskAppEnv>;

function taskReadBackend(context: AppContext) {
  return new D1TaskReadBackend(context.env.DB, placementsEnabled(context.env));
}

async function accessibleTask(
  context: AppContext,
  userId: number,
  taskKey: string,
  access = taskAccessClause(userId, false, true, placementsEnabled(context.env)),
) {
  return context.env.DB.prepare(
    `SELECT t.id, t.task_key, t.title, t.assignee_user_id, t.created_by_user_id, t.version, ${taskProjectAccess(placementsEnabled(context.env))} AS project_access
     FROM tasks t
     JOIN projects p ON p.id = t.project_id
     WHERE t.task_key = ? AND t.archived_at IS NULL AND p.archived_at IS NULL
       AND ${access.sql}`,
  )
    .bind(userId, taskKey, ...access.bindings)
    .first<{
      id: number;
      task_key: string;
      project_access: number;
      title: string;
      assignee_user_id: number | null;
      created_by_user_id: number;
      version: number;
    }>();
}

async function taskAccessibleToUser(
  context: AppContext,
  taskId: number,
  userId: number,
  participants: boolean,
) {
  const clause = taskAccessClause(userId, participants, true, placementsEnabled(context.env));
  const access = await context.env.DB.prepare(
    `SELECT 1 AS allowed
     FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE t.id = ? AND t.archived_at IS NULL AND p.archived_at IS NULL
       AND ${clause.sql}
       AND EXISTS (
         SELECT 1 FROM effective_user_permissions notification_up
         WHERE notification_up.user_id = ?
           AND notification_up.permission_key IN ('tasks.view', 'tasks.personal', 'platform.admin')
       )`,
  )
    .bind(taskId, ...clause.bindings, userId)
    .first<{ allowed: number }>();
  return Boolean(access?.allowed);
}

async function accessibleNotificationUserIds(
  context: AppContext,
  taskId: number,
  userIds: Array<number | null>,
  participants: boolean,
) {
  const candidates = [...new Set(userIds.filter((userId): userId is number => Boolean(userId)))];
  const decisions = await Promise.all(
    candidates.map(async (userId) => ({
      userId,
      allowed: await taskAccessibleToUser(context, taskId, userId, participants),
    })),
  );
  return decisions.filter((decision) => decision.allowed).map((decision) => decision.userId);
}

function scheduleTaskWebhooks(context: AppContext, taskKey: string, event: string) {
  let waitUntil: ((promise: Promise<unknown>) => void) | undefined;
  try {
    const executionCtx = context.executionCtx;
    waitUntil = (promise) => executionCtx.waitUntil(promise);
  } catch {
    return;
  }
  waitUntil(deliverTaskWebhooks(context, taskKey, event).catch(() => undefined));
}

function scheduleNotifications(context: AppContext, notifications: UserNotification[]) {
  if (notifications.length === 0) return;
  context.executionCtx.waitUntil(
    Promise.all(
      notifications.map((notification) => sendUserNotification(context.env, notification)),
    )
      .then(() => undefined)
      .catch(async (error) => {
        await logApplicationError(
          'notification.delivery_failed',
          error,
          context.env,
          context.get('requestId'),
        );
      }),
  );
}

async function editableProject(
  context: AppContext,
  userId: number,
  projectKey: string,
  hasAgile = false,
) {
  return context.env.DB.prepare(
    `SELECT p.id, p.workspace_id, p.project_key, p.project_type, p.personal_owner_user_id${
      hasAgile ? ', p.issue_prefix, p.sprints_enabled' : ''
    }
     FROM projects p
     WHERE p.project_key = ? AND p.archived_at IS NULL AND ${projectEditAccess}`,
  )
    .bind(projectKey, userId)
    .first<{
      id: number;
      workspace_id: number;
      project_key: string;
      project_type: 'shared' | 'personal';
      personal_owner_user_id: number | null;
      issue_prefix?: string | null;
      sprints_enabled?: number;
    }>();
}

async function resolveAssignee(context: AppContext, workspaceId: number, email: string | null) {
  if (!email) return null;
  return context.env.DB.prepare(
    `SELECT u.id FROM users u
     JOIN workspace_members wm ON wm.user_id = u.id
     WHERE wm.workspace_id = ? AND u.email = ? COLLATE NOCASE AND u.status = 'active'`,
  )
    .bind(workspaceId, email)
    .first<{ id: number }>();
}

export async function listProjects(context: AppContext) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);
  const projects = await taskReadBackend(context).listProjectsForApi(taskAccessContext(identity));
  return context.json({
    projects,
    capabilities: { explicitKeys: true, configuredAgentMembership: true },
  });
}

export async function createProject(context: AppContext) {
  const identity = await requireTasksSession(context, 'tasks.manage');
  if (!identity) return context.json({ error: 'forbidden' }, 403);
  const input = await context.req.json<{
    name?: unknown;
    description?: unknown;
    visibility?: unknown;
    key?: unknown;
    color?: unknown;
    icon?: unknown;
    parentProjectKey?: unknown;
    favorite?: unknown;
    issuePrefix?: unknown;
    defaultView?: unknown;
    sprintsEnabled?: unknown;
  }>();
  const hasAgile = await agileSchemaAvailable(context.env.DB);
  if (!hasAgile && agileProjectWriteRequested(input)) {
    return context.json(
      {
        error: 'agile_migration_required',
        message: 'Project agile settings are unavailable until the database upgrade completes.',
      },
      503,
    );
  }
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 80) : '';
  const description =
    typeof input.description === 'string' ? input.description.trim().slice(0, 500) : '';
  const visibility = input.visibility === 'private' ? 'private' : 'workspace';
  if (input.favorite !== undefined && typeof input.favorite !== 'boolean')
    return context.json({ error: 'invalid_project_settings' }, 400);
  const customization = projectSettingsPatchSchema.safeParse({
    color: input.color,
    icon: input.icon,
    parentProjectKey: input.parentProjectKey,
    issuePrefix: input.issuePrefix,
    defaultView: input.defaultView,
    sprintsEnabled: input.sprintsEnabled,
    name,
  });
  if (!customization.success) return context.json({ error: 'invalid_project_settings' }, 400);
  if (!name) return context.json({ error: 'name_required' }, 400);
  if (
    input.key !== undefined &&
    (typeof input.key !== 'string' || !/^[A-Z][A-Z0-9_-]{1,39}$/.test(input.key))
  )
    return context.json({ error: 'invalid_project_key' }, 400);
  const workspace = await context.env.DB.prepare(
    `SELECT w.id FROM workspaces w
     JOIN workspace_members wm ON wm.workspace_id = w.id
     WHERE w.workspace_key = ? AND wm.user_id = ?`,
  )
    .bind(tenantProfile.workspaceKey, identity.user.id)
    .first<{ id: number }>();
  if (!workspace) return context.json({ error: 'forbidden' }, 403);
  const parent = await resolveProjectParent(
    context,
    identity.user.id,
    customization.data.parentProjectKey,
    workspace.id,
  );
  if (parent === false) return context.json({ error: 'invalid_parent_project' }, 400);
  if (hasAgile && customization.data.issuePrefix) {
    const prefixTaken = await context.env.DB.prepare(
      'SELECT 1 AS taken FROM projects WHERE issue_prefix = ?',
    )
      .bind(customization.data.issuePrefix)
      .first<{ taken: number }>();
    if (prefixTaken) return context.json({ error: 'issue_prefix_exists' }, 409);
  }
  const prefix =
    name
      .normalize('NFKD')
      .replace(/[^a-zA-Z0-9 ]/g, '')
      .trim()
      .split(/\s+/)
      .map((part) => part[0])
      .join('')
      .slice(0, 4)
      .toUpperCase() || 'PRJ';
  const projectKey =
    typeof input.key === 'string'
      ? input.key
      : `${prefix}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
  const issuePrefix = customization.data.issuePrefix ?? null;
  const defaultView: ProjectDefaultView = customization.data.defaultView ?? 'list';
  const sprintsEnabled = customization.data.sprintsEnabled ?? false;
  try {
    await context.env.DB.batch([
      context.env.DB.prepare(
        `INSERT INTO projects (
        workspace_id, project_key, name, description, visibility, created_by_user_id, color, icon, parent_project_id${
          hasAgile ? ', issue_prefix, default_view, sprints_enabled' : ''
        }
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?${hasAgile ? ', ?, ?, ?' : ''})`,
      ).bind(
        workspace.id,
        projectKey,
        name,
        description,
        visibility,
        identity.user.id,
        customization.data.color ?? null,
        customization.data.icon ?? null,
        parent?.id ?? null,
        ...(hasAgile ? [issuePrefix, defaultView, sprintsEnabled ? 1 : 0] : []),
      ),
      context.env.DB.prepare(
        `INSERT INTO project_members (project_id, user_id, role)
       SELECT id, ?, 'owner' FROM projects WHERE project_key = ?`,
      ).bind(identity.user.id, projectKey),
      context.env.DB.prepare(
        'INSERT INTO user_project_favorites(user_id,project_id) SELECT ?,id FROM projects WHERE project_key=? AND ?=1',
      ).bind(identity.user.id, projectKey, input.favorite ? 1 : 0),
      auditStatement(context, identity.auditUserId, 'project', projectKey, 'project.created', {
        name,
        visibility,
        ...(hasAgile ? { issuePrefix, defaultView, sprintsEnabled } : {}),
      }),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('issue_prefix')) {
        return context.json({ error: 'issue_prefix_exists' }, 409);
      }
      return context.json({ error: 'project_key_exists' }, 409);
    }
    const mapped = agileConstraintError(error);
    if (mapped) return context.json({ error: mapped.code }, mapped.status);
    throw error;
  }
  await publishInvalidation(context, 'project', projectKey);
  return context.json(
    {
      project: {
        key: projectKey,
        name,
        description,
        visibility,
        ...(hasAgile ? { issuePrefix, defaultView, sprintsEnabled } : {}),
      },
    },
    201,
  );
}

export async function updateProject(context: AppContext) {
  const identity = await requireTasksSession(context, 'tasks.manage');
  if (!identity) return context.json({ error: 'forbidden' }, 403);
  const parsed = projectSettingsPatchSchema.safeParse(await context.req.json());
  if (!parsed.success) {
    return context.json({ error: 'invalid_project_settings', issues: parsed.error.issues }, 400);
  }
  const hasAgile = await agileSchemaAvailable(context.env.DB);
  if (!hasAgile && agileProjectWriteRequested(parsed.data)) {
    return context.json(
      {
        error: 'agile_migration_required',
        message: 'Project agile settings are unavailable until the database upgrade completes.',
      },
      503,
    );
  }
  const projectKey = context.req.param('projectKey') ?? '';
  const project = await context.env.DB.prepare(
    `SELECT p.id, p.workspace_id, p.color, p.icon, p.parent_project_id, p.name, p.description, p.visibility, p.project_type${
      hasAgile ? ', p.issue_prefix, p.issue_counter, p.default_view, p.sprints_enabled' : ''
    }
     FROM projects p
     JOIN workspace_members wm ON wm.workspace_id = p.workspace_id
     LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = wm.user_id
     WHERE p.project_key = ? AND p.archived_at IS NULL AND wm.user_id = ?
       AND (
         wm.role IN ('owner','admin')
         OR pm.role = 'owner'
         OR EXISTS(
           SELECT 1 FROM effective_user_permissions admin_up
           WHERE admin_up.user_id = wm.user_id AND admin_up.permission_key = 'tasks.manage'
         )
       )`,
  )
    .bind(projectKey, identity.user.id)
    .first<{
      id: number;
      workspace_id: number;
      color: string | null;
      icon: string | null;
      parent_project_id: number | null;
      name: string;
      description: string;
      visibility: 'workspace' | 'private';
      project_type: 'shared' | 'personal';
      issue_prefix?: string | null;
      issue_counter?: number;
      default_view?: ProjectDefaultView;
      sprints_enabled?: number;
    }>();
  if (!project) return context.json({ error: 'forbidden' }, 403);
  if (project.project_type === 'personal') {
    return context.json({ error: 'personal_project_locked' }, 403);
  }

  const parent = await resolveProjectParent(
    context,
    identity.user.id,
    parsed.data.parentProjectKey,
    project.workspace_id,
    project.id,
  );
  if (parent === false) return context.json({ error: 'invalid_parent_project' }, 400);

  const currentIssuePrefix = project.issue_prefix ?? null;
  const nextIssuePrefix =
    parsed.data.issuePrefix === undefined ? currentIssuePrefix : parsed.data.issuePrefix;
  const nextDefaultView = parsed.data.defaultView ?? project.default_view ?? 'list';
  const nextSprintsEnabled =
    parsed.data.sprintsEnabled === undefined
      ? Boolean(project.sprints_enabled)
      : parsed.data.sprintsEnabled;

  if (hasAgile) {
    if (nextIssuePrefix !== currentIssuePrefix && Number(project.issue_counter ?? 0) > 0) {
      return context.json({ error: 'issue_prefix_locked' }, 409);
    }
    if (nextIssuePrefix && nextIssuePrefix !== currentIssuePrefix) {
      const taken = await context.env.DB.prepare(
        'SELECT 1 AS taken FROM projects WHERE issue_prefix = ? AND id != ?',
      )
        .bind(nextIssuePrefix, project.id)
        .first<{ taken: number }>();
      if (taken) return context.json({ error: 'issue_prefix_exists' }, 409);
    }
    if (!nextSprintsEnabled && project.sprints_enabled) {
      const openSprint = await context.env.DB.prepare(
        "SELECT 1 AS open FROM sprints WHERE project_id = ? AND state IN ('planned', 'active') LIMIT 1",
      )
        .bind(project.id)
        .first<{ open: number }>();
      if (openSprint) return context.json({ error: 'active_or_planned_sprints_exist' }, 409);
    }
  }

  const next = {
    color: parsed.data.color === undefined ? project.color : parsed.data.color,
    icon: parsed.data.icon === undefined ? project.icon : parsed.data.icon,
    parent_project_id:
      parsed.data.parentProjectKey === undefined ? project.parent_project_id : (parent?.id ?? null),
    name: parsed.data.name ?? project.name,
    description: parsed.data.description ?? project.description,
    visibility: parsed.data.visibility ?? project.visibility,
    ...(hasAgile
      ? {
          issue_prefix: nextIssuePrefix,
          default_view: nextDefaultView,
          sprints_enabled: nextSprintsEnabled ? 1 : 0,
        }
      : {}),
  };
  const changes = Object.fromEntries(
    Object.entries(next).filter(([key, value]) => value !== project[key as keyof typeof project]),
  );
  const hasKeylessTasks =
    hasAgile && nextIssuePrefix !== null
      ? Boolean(
          await context.env.DB.prepare(
            'SELECT 1 AS pending FROM tasks WHERE project_id = ? AND issue_key IS NULL LIMIT 1',
          )
            .bind(project.id)
            .first<{ pending: number }>(),
        )
      : false;
  if (Object.keys(changes).length === 0 && !hasKeylessTasks) {
    return context.json({
      project: {
        key: projectKey,
        ...next,
        ...(hasAgile
          ? {
              issuePrefix: nextIssuePrefix,
              defaultView: nextDefaultView,
              sprintsEnabled: nextSprintsEnabled,
            }
          : {}),
      },
    });
  }

  const shouldBackfillKeys = hasAgile && nextIssuePrefix !== null && hasKeylessTasks;
  const statements: SqlStatement[] = [
    context.env.DB.prepare(
      `UPDATE projects SET name = ?, description = ?, visibility = ?, color=?, icon=?, parent_project_id=?${
        hasAgile ? ', issue_prefix = ?, default_view = ?, sprints_enabled = ?' : ''
      },
       updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`,
    ).bind(
      next.name,
      next.description,
      next.visibility,
      next.color,
      next.icon,
      next.parent_project_id,
      ...(hasAgile ? [nextIssuePrefix, nextDefaultView, nextSprintsEnabled ? 1 : 0] : []),
      project.id,
    ),
  ];
  if (shouldBackfillKeys && nextIssuePrefix) {
    statements.push(
      context.env.DB.prepare(
        `UPDATE projects
         SET issue_counter = issue_counter + (
           SELECT COUNT(*) FROM tasks WHERE project_id = ? AND issue_key IS NULL
         )
         WHERE id = ?`,
      ).bind(project.id, project.id),
      context.env.DB.prepare(
        `WITH ranked AS (
           SELECT id,
             ROW_NUMBER() OVER (ORDER BY seq ASC, id ASC) AS rn,
             COUNT(*) OVER () AS total
           FROM tasks
           WHERE project_id = ? AND issue_key IS NULL
         )
         UPDATE tasks
         SET issue_key = ? || '-' || (
           (SELECT issue_counter FROM projects WHERE id = ?)
           - (SELECT total FROM ranked WHERE ranked.id = tasks.id)
           + (SELECT rn FROM ranked WHERE ranked.id = tasks.id)
         )
         WHERE id IN (SELECT id FROM ranked)`,
      ).bind(project.id, nextIssuePrefix, project.id),
    );
  }
  statements.push(
    auditStatement(
      context,
      identity.auditUserId,
      'project',
      projectKey,
      'project.updated',
      changes,
    ),
  );
  try {
    await context.env.DB.batch(statements);
  } catch (error) {
    if (isUniqueViolation(error)) {
      return context.json({ error: 'issue_prefix_exists' }, 409);
    }
    const mapped = agileConstraintError(error);
    if (mapped) return context.json({ error: mapped.code }, mapped.status);
    throw error;
  }
  await publishInvalidation(context, 'project', projectKey);
  return context.json({
    project: {
      key: projectKey,
      ...next,
      ...(hasAgile
        ? {
            issuePrefix: nextIssuePrefix,
            defaultView: nextDefaultView,
            sprintsEnabled: nextSprintsEnabled,
          }
        : {}),
    },
  });
}

export async function listProjectMembers(context: AppContext) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);
  const members = await taskReadBackend(context).listProjectMembersForApi(
    context.req.param('projectKey') ?? '',
    taskAccessContext(identity),
  );
  return members ? context.json({ members }) : context.json({ error: 'not_found' }, 404);
}

export async function upsertProjectMember(context: AppContext) {
  const identity = await requireTasksSession(context, 'tasks.manage');
  if (!identity) return context.json({ error: 'forbidden' }, 403);
  const input = await context.req.json<{ email?: unknown; role?: unknown }>();
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  const role = input.role === 'editor' || input.role === 'owner' ? input.role : 'viewer';
  // Only the already provisioned tenant agent may be outside the hosted human domain.
  // This path never creates an agent or accepts an arbitrary external principal.
  const existingAgent =
    tenantProfile.agent.enabled && email === tenantProfile.agent.email.toLowerCase()
      ? await context.env.DB.prepare(
          "SELECT id FROM users WHERE email = ? COLLATE NOCASE AND principal_type = 'agent' AND status = 'active'",
        )
          .bind(email)
          .first<{ id: number }>()
      : null;
  if (!existingAgent && !isHostedEmail(context.env, email)) {
    return context.json({ error: 'hosted_email_required' }, 400);
  }
  const project = await context.env.DB.prepare(
    `SELECT p.id, p.workspace_id, p.project_type FROM projects p
     JOIN workspace_members wm ON wm.workspace_id = p.workspace_id
     LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = wm.user_id
     WHERE p.project_key = ? AND wm.user_id = ?
       AND (
         wm.role IN ('owner','admin')
         OR pm.role = 'owner'
         OR EXISTS(
           SELECT 1 FROM effective_user_permissions admin_up
           WHERE admin_up.user_id = wm.user_id AND admin_up.permission_key = 'tasks.manage'
         )
       )`,
  )
    .bind(context.req.param('projectKey'), identity.user.id)
    .first<{ id: number; workspace_id: number; project_type: 'shared' | 'personal' }>();
  if (!project) return context.json({ error: 'forbidden' }, 403);
  if (project.project_type === 'personal') {
    return context.json({ error: 'personal_project_locked' }, 403);
  }
  const firstName = email.split('@')[0] ?? email;
  if (!existingAgent)
    await context.env.DB.prepare(
      `INSERT INTO users (email, first_name) VALUES (?, ?)
     ON CONFLICT(email) DO UPDATE SET updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`,
    )
      .bind(email, firstName)
      .run();
  const user = await context.env.DB.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE')
    .bind(email)
    .first<{ id: number }>();
  if (!user) return context.json({ error: 'user_creation_failed' }, 500);
  await context.env.DB.batch([
    // A person who holds a role gets these from their roles alone: a direct grant here would let a
    // Viewer comment and would outlive the role.
    context.env.DB.prepare(
      `INSERT OR IGNORE INTO user_permissions (user_id, permission_key)
       SELECT ?, 'tasks.view' WHERE NOT EXISTS (SELECT 1 FROM user_roles WHERE user_id = ?)`,
    ).bind(user.id, user.id),
    context.env.DB.prepare(
      `INSERT OR IGNORE INTO user_permissions (user_id, permission_key)
       SELECT ?, 'tasks.comment' WHERE NOT EXISTS (SELECT 1 FROM user_roles WHERE user_id = ?)`,
    ).bind(user.id, user.id),
    context.env.DB.prepare(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'member')
       ON CONFLICT(workspace_id, user_id) DO NOTHING`,
    ).bind(project.workspace_id, user.id),
    context.env.DB.prepare(
      `INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)
       ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role`,
    ).bind(project.id, user.id, role),
    auditStatement(
      context,
      identity.auditUserId,
      'membership',
      `${context.req.param('projectKey')}:${email}`,
      'project.member_updated',
      {
        email,
        role,
      },
    ),
  ]);
  await publishInvalidation(context, 'project', context.req.param('projectKey') ?? '');
  return context.json({ member: { email, role } });
}

export async function listProjectAssignees(context: AppContext) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);
  const assignees = await taskReadBackend(context).listProjectAssigneesForApi(
    context.req.param('projectKey') ?? '',
    taskAccessContext(identity),
  );
  return assignees ? context.json({ assignees }) : context.json({ error: 'not_found' }, 404);
}

async function resolveSprintId(
  context: AppContext,
  projectId: number,
  sprintKey: string | null | undefined,
): Promise<{ id: number; key: string } | null | false> {
  if (!sprintKey) return null;
  const sprint = await context.env.DB.prepare(
    `SELECT id, sprint_key FROM sprints
     WHERE project_id = ? AND sprint_key = ? AND state IN ('planned', 'active')`,
  )
    .bind(projectId, sprintKey)
    .first<{ id: number; sprint_key: string }>();
  return sprint ? { id: sprint.id, key: sprint.sprint_key } : false;
}

async function resolveEpicId(
  context: AppContext,
  projectId: number,
  epicKey: string | null | undefined,
  selfTaskId?: number,
): Promise<{ id: number; key: string } | null | false> {
  if (!epicKey) return null;
  const epic = await context.env.DB.prepare(
    `SELECT id, task_key FROM tasks
     WHERE project_id = ? AND issue_type = 'epic' AND archived_at IS NULL
       AND (task_key = ? OR issue_key = ? COLLATE NOCASE)
     LIMIT 1`,
  )
    .bind(projectId, epicKey, epicKey)
    .first<{ id: number; task_key: string }>();
  if (!epic || (selfTaskId !== undefined && epic.id === selfTaskId)) return false;
  return { id: epic.id, key: epic.task_key };
}

export async function listTasks(context: AppContext) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);

  const view = normalizeTaskView(context.req.query('view'));
  const query = (context.req.query('q') ?? '').trim().slice(0, 120);
  const project = (context.req.query('project') ?? '').trim().slice(0, 40);
  const requestedSort = (context.req.query('sort') ?? '').trim();
  const hideAgentTasks = context.req.query('hideAgent') === '1';
  const sprint = (context.req.query('sprint') ?? '').trim().slice(0, 80) || undefined;
  const epic = (context.req.query('epic') ?? '').trim().slice(0, 80) || undefined;
  const issueType = (context.req.query('issueType') ?? '').trim().slice(0, 80) || undefined;
  if (
    agileListFilterRequested({ sprint, epic, issueType, sort: requestedSort }) &&
    !(await agileSchemaAvailable(context.env.DB))
  ) {
    return context.json(
      {
        error: 'agile_migration_required',
        message: 'Sprint and issue filters are unavailable until the database upgrade completes.',
      },
      503,
    );
  }
  const filters = {
    view,
    search: query,
    project,
    sort: requestedSort,
    hideAgentTasks,
    needsMe: view === 'mine' && context.req.query('needsMe') === '1',
    ...(sprint ? { sprint } : {}),
    ...(epic ? { epic } : {}),
    ...(issueType ? { issueType } : {}),
  };
  const backend = taskReadBackend(context);
  const access = taskAccessContext(identity);
  const offset = mcpTaskListOffsets.get(context.req.raw);
  if (offset !== undefined) {
    return context.json({ batches: await backend.listMcpTaskViews(filters, access, offset) });
  }
  const tasks = await backend.listTasksForApi(filters, access);
  return context.get('mobileAdapter') ? context.json({ tasks }) : context.json({ tasks, view });
}

async function loadTaskDetail(context: AppContext, identity: TaskIdentity, taskKey: string) {
  return taskReadBackend(context).getTaskForApi(taskKey, taskAccessContext(identity));
}

export async function getTask(context: AppContext) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);
  const detail = await loadTaskDetail(context, identity, context.req.param('taskKey') ?? '');
  return detail ? context.json(detail) : context.json({ error: 'not_found' }, 404);
}

export async function createTask(context: AppContext) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);
  return createTaskFromInput(context, identity, await context.req.json());
}

/** Shared mutation path for the application and narrow, authenticated task clients. */
export async function createTaskFromInput(
  context: AppContext,
  identity: TaskIdentity,
  body: unknown,
  response: 'task' | 'receipt' = 'task',
) {
  const parsed = taskMutationSchema.safeParse(body);
  if (!parsed.success)
    return context.json({ error: 'invalid_task', issues: parsed.error.issues }, 400);
  const [hasPlanning, hasAgile] = await Promise.all([
    taskPlanningAvailable(context.env.DB),
    agileSchemaAvailable(context.env.DB),
  ]);
  if (!hasPlanning && planningWriteRequested(parsed.data)) {
    return context.json(
      {
        error: 'planning_migration_required',
        message: 'Planning is unavailable until the database upgrade completes.',
      },
      503,
    );
  }
  if (!hasAgile && agileTaskWriteRequested(parsed.data)) {
    return context.json(
      {
        error: 'agile_migration_required',
        message: 'Agile issue fields are unavailable until the database upgrade completes.',
      },
      503,
    );
  }
  const resolvedIssueType: IssueType =
    parsed.data.issueType ?? (parsed.data.parentTaskKey ? 'subtask' : 'task');
  if (
    (parsed.data.parentTaskKey && resolvedIssueType !== 'subtask') ||
    (!parsed.data.parentTaskKey && resolvedIssueType === 'subtask')
  ) {
    return context.json({ error: 'invalid_issue_type' }, 400);
  }
  if (resolvedIssueType === 'epic' && parsed.data.sprintKey) {
    return context.json({ error: 'epic_cannot_join_sprint' }, 400);
  }
  if (resolvedIssueType === 'epic' && parsed.data.epicKey) {
    return context.json({ error: 'invalid_epic' }, 400);
  }
  if (parsed.data.parentTaskKey && parsed.data.sprintKey) {
    return context.json({ error: 'subtask_cannot_join_sprint' }, 400);
  }
  const input = {
    ...parsed.data,
    issueType: resolvedIssueType,
    storyPoints: parsed.data.storyPoints ?? null,
    sprintKey: parsed.data.sprintKey ?? null,
    epicKey: parsed.data.epicKey ?? null,
    dueTime: parsed.data.dueTime ?? null,
    dueTimezone: parsed.data.dueTimezone ?? null,
    durationMinutes: parsed.data.durationMinutes ?? null,
    deadlineDate: parsed.data.deadlineDate ?? null,
  };
  if (!validTaskPlanning(input)) return context.json({ error: 'invalid_planning' }, 400);
  const project = await editableProject(context, identity.user.id, input.projectKey, hasAgile);
  if (!project) return context.json({ error: 'forbidden' }, 403);
  const relation = await relationships(context, project.id, input.parentTaskKey, input.sectionKey);
  if (relation.error) return context.json({ error: relation.error }, 400);
  const resolvedSprint = hasAgile
    ? await resolveSprintId(context, project.id, input.sprintKey)
    : null;
  if (resolvedSprint === false) return context.json({ error: 'invalid_sprint' }, 400);
  const resolvedEpic = hasAgile ? await resolveEpicId(context, project.id, input.epicKey) : null;
  if (resolvedEpic === false) return context.json({ error: 'invalid_epic' }, 400);
  const requestedAssignee = await resolveAssignee(
    context,
    project.workspace_id,
    input.assigneeEmail,
  );
  if (input.assigneeEmail && !requestedAssignee) {
    return context.json({ error: 'invalid_assignee' }, 400);
  }
  if (
    project.project_type === 'personal' &&
    requestedAssignee &&
    requestedAssignee.id !== project.personal_owner_user_id
  ) {
    return context.json({ error: 'personal_project_assignee' }, 400);
  }
  const assignee =
    project.project_type === 'personal'
      ? { id: project.personal_owner_user_id ?? identity.user.id }
      : requestedAssignee;
  const labelIds = await resolveLabelIds(context, identity.user.id, project.workspace_id, input);
  if (labelIds === false) return context.json({ error: 'invalid_labels' }, 400);
  const taskKey = await taskKeyForCreation(identity.user.id, input.mutationKey);
  const timestamp = new Date().toISOString().replace('.000Z', 'Z');
  const metadata = { taskTypes: [...new Set(input.taskTypes)], attachments: [] };
  const { mutationKey: _mutationKey, ...auditedInput } = input;
  const changes = {
    ...auditedInput,
    assigneeEmail:
      project.project_type === 'personal'
        ? identity.user.email
        : (input.assigneeEmail?.toLowerCase() ?? null),
  };
  const requestId =
    context.get('requestId') ??
    context.req.header('cf-ray') ??
    context.req.header('x-request-id') ??
    crypto.randomUUID();
  const assignmentNotification = taskAssignmentNotification({
    actorUserId: identity.user.id,
    assignee,
    dueDate: input.dueDate,
    env: context.env,
    nextVersion: 1,
    previousAssigneeUserId: null,
    taskKey,
    title: input.title,
  });
  let initialBacklogRank: string | null = null;
  if (hasAgile) {
    const lastRankRow = await context.env.DB.prepare(
      `SELECT backlog_rank FROM tasks
       WHERE project_id = ? AND sprint_id IS ? AND parent_task_id IS ? AND archived_at IS NULL
         AND backlog_rank IS NOT NULL
       ORDER BY backlog_rank DESC LIMIT 1`,
    )
      .bind(project.id, resolvedSprint?.id ?? null, relation.parentId)
      .first<{ backlog_rank: string }>();
    try {
      initialBacklogRank = generateKeyBetween(lastRankRow?.backlog_rank ?? null, null);
    } catch {
      initialBacklogRank = null;
    }
  }
  const statements: SqlStatement[] = [
    context.env.DB.prepare(
      `${input.mutationKey ? 'INSERT OR IGNORE' : 'INSERT'} INTO tasks (
        task_key, seq, title, description, status, priority, effort, assignee_user_id,
        created_by_user_id, recurrence_json, due_date, ${hasPlanning ? 'due_time, due_timezone, duration_minutes, deadline_date,' : ''} ${hasAgile ? 'issue_type, story_points, sprint_id, epic_id, backlog_rank,' : ''} sort_key, completed_at, source_metadata_json,
        workspace_id, project_id, created_at, updated_at, parent_task_id, section_id
       ) VALUES (
        ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM tasks), ?, ?, ?, ?, ?, ?, ?, ?, ?, ${hasPlanning ? '?, ?, ?, ?,' : ''} ${hasAgile ? '?, ?, ?, ?, ?,' : ''} ?, ?, ?, ?, ?, ?, ?, ?, ?
       )`,
    ).bind(
      taskKey,
      input.title,
      input.description,
      input.status,
      input.priority,
      input.effort,
      assignee?.id ?? null,
      identity.user.id,
      input.recurrence ? JSON.stringify(input.recurrence) : null,
      input.dueDate,
      ...(hasPlanning
        ? [input.dueTime, input.dueTimezone, input.durationMinutes, input.deadlineDate]
        : []),
      ...(hasAgile
        ? [
            input.issueType,
            input.storyPoints,
            resolvedSprint?.id ?? null,
            resolvedEpic?.id ?? null,
            initialBacklogRank,
          ]
        : []),
      sortKey(input.status, input.priority, input.dueDate, taskKey),
      input.status === 'done' ? timestamp : null,
      JSON.stringify(metadata),
      project.workspace_id,
      project.id,
      timestamp,
      timestamp,
      relation.parentId,
      relation.sectionId,
    ),
    context.env.DB.prepare('SELECT changes() AS task_inserted'),
    ...(hasAgile ? issueKeyAssignmentStatements(context.env.DB, project.id, taskKey) : []),
    ...(labelIds ?? []).map((labelId) =>
      context.env.DB.prepare(
        `INSERT OR IGNORE INTO task_labels(task_id,label_id) SELECT id,? FROM tasks WHERE task_key=? AND version=1 AND NOT EXISTS(SELECT 1 FROM task_events WHERE task_id=tasks.id AND action='created')`,
      ).bind(labelId, taskKey),
    ),
    context.env.DB.prepare(
      `INSERT INTO task_events (task_id, actor_user_id, action, changes_json)
       SELECT t.id, ?, 'created', ? FROM tasks t
       WHERE t.task_key = ?
         AND NOT EXISTS (
           SELECT 1 FROM task_events existing
           WHERE existing.task_id = t.id AND existing.action = 'created'
         )`,
    ).bind(identity.user.id, JSON.stringify(changes), taskKey),
  ];
  const eventInsertionIndex = statements.length;
  statements.push(
    context.env.DB.prepare('SELECT changes() AS event_inserted'),
    auditStatement(
      context,
      identity.auditUserId,
      'task',
      taskKey,
      'task.created',
      changes,
      requestId,
      true,
    ),
  );
  if (assignmentNotification) {
    const outbox = taskNotificationOutboxStatement(context.env, assignmentNotification, requestId);
    if (outbox) statements.push(outbox);
  }
  const hasAttachments = await taskAttachmentsAvailable(context.env.DB);
  const createdTaskResultIndex = statements.length;
  statements.push(
    context.env.DB.prepare(
      `SELECT ${taskColumns(hasPlanning, hasAttachments, hasAgile)}
       FROM tasks t
       JOIN projects p ON p.id = t.project_id
       JOIN workspaces w ON w.id = p.workspace_id
       LEFT JOIN users u ON u.id = t.assignee_user_id
       JOIN users creator ON creator.id = t.created_by_user_id
       WHERE t.task_key = ? AND t.archived_at IS NULL AND p.archived_at IS NULL`,
    ).bind(taskKey),
  );
  let results: Awaited<ReturnType<typeof context.env.DB.batch>>;
  try {
    results = await context.env.DB.batch(statements);
  } catch (error) {
    const mapped = agileConstraintError(error);
    if (mapped) return context.json({ error: mapped.code }, mapped.status);
    throw error;
  }
  // D1 meta.changes includes work performed by the FTS triggers, so it is not a
  // reliable one-row insert signal. SQLite changes() excludes trigger effects and
  // is captured immediately after INSERT OR IGNORE inside the same batch.
  const insertion = results[1]?.results?.[0] as { task_inserted?: number } | undefined;
  const eventInsertion = results[eventInsertionIndex]?.results?.[0] as
    | { event_inserted?: number }
    | undefined;
  const newlyCreated = Number(insertion?.task_inserted ?? 0) === 1;
  const creationEventCreated = Number(eventInsertion?.event_inserted ?? 0) === 1;
  const createdTask = results[createdTaskResultIndex]?.results?.[0] as TaskRow | undefined;
  if (
    (!newlyCreated && !input.mutationKey) ||
    (newlyCreated && !creationEventCreated) ||
    !createdTask
  ) {
    await logApplicationError(
      'task.creation_response_failed',
      new Error('Created task row unavailable.'),
      context.env,
      requestId,
      {
        taskKey,
        userId: identity.user.id,
        inserted: newlyCreated,
        insertMetaChanges: results[0]?.meta.changes ?? 0,
        eventInserted: creationEventCreated,
        eventMetaChanges: results[2]?.meta.changes ?? 0,
      },
    );
    return context.json({ error: 'task_creation_failed' }, 500);
  }

  if (newlyCreated && assignmentNotification)
    scheduleNotifications(context, [assignmentNotification]);
  if (newlyCreated) {
    await publishInvalidation(context, 'task', taskKey, input.projectKey);
    scheduleTaskWebhooks(context, taskKey, 'task.created');
  }
  if (response === 'receipt') return context.json({ key: taskKey }, newlyCreated ? 201 : 200);
  if (placementsEnabled(context.env)) {
    const detail = await loadTaskDetail(context, identity, taskKey);
    return detail
      ? context.json(detail, newlyCreated ? 201 : 200)
      : context.json({ error: 'not_found' }, 404);
  }
  return context.json(
    { task: publicTask(createdTask, false, identity.user.id) },
    newlyCreated ? 201 : 200,
  );
}

export async function updateTask(context: AppContext) {
  return updateTaskFields(context, context.req.param('taskKey') ?? '', await context.req.json());
}

async function updateTaskFields(
  context: AppContext,
  taskKey: string,
  input: unknown,
  ifMatch = context.req.header('If-Match'),
) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);
  const [hasPlanning, hasAgile] = await Promise.all([
    taskPlanningAvailable(context.env.DB),
    agileSchemaAvailable(context.env.DB),
  ]);
  const current = await context.env.DB.prepare(
    `SELECT t.id, t.title, t.description, t.status, t.priority, t.effort, t.due_date, t.recurrence_json, t.recurrence_count, ${hasPlanning ? 't.due_time, t.due_timezone, t.duration_minutes, t.deadline_date,' : ''} ${hasAgile ? 't.issue_type, t.story_points, t.issue_key, t.sprint_id, t.epic_id, (SELECT sprint_key FROM sprints WHERE id = t.sprint_id) AS sprint_key, (SELECT task_key FROM tasks WHERE id = t.epic_id AND archived_at IS NULL) AS epic_key,' : ''} t.version,
       t.assignee_user_id, au.email AS assignee_email, t.source_metadata_json,
       (SELECT task_key FROM tasks WHERE id = t.parent_task_id) AS parent_key,
       (SELECT section_key FROM project_sections WHERE id = t.section_id) AS section_key,
       p.project_key, p.workspace_id,p.id AS project_id,p.project_type,p.personal_owner_user_id,
       ${projectEditAccess} AS home_edit
     FROM tasks t
     JOIN projects p ON p.id = t.project_id
     LEFT JOIN users au ON au.id = t.assignee_user_id
     WHERE t.task_key = ? AND t.archived_at IS NULL AND p.archived_at IS NULL AND ${taskProjectAccess(placementsEnabled(context.env), true)}`,
  )
    .bind(identity.user.id, taskKey, identity.user.id)
    .first<{
      id: number;
      title: string;
      description: string;
      status: string;
      priority: string | null;
      effort: string | null;
      due_date: string | null;
      due_time: string | null;
      due_timezone: string | null;
      duration_minutes: number | null;
      deadline_date: string | null;
      issue_type?: IssueType;
      story_points?: number | null;
      issue_key?: string | null;
      sprint_id?: number | null;
      epic_id?: number | null;
      sprint_key?: string | null;
      epic_key?: string | null;
      recurrence_json: string | null;
      recurrence_count: number;
      assignee_user_id: number | null;
      assignee_email: string | null;
      source_metadata_json: string | null;
      home_edit: number;
      project_id: number;
      project_type: 'shared' | 'personal';
      personal_owner_user_id: number | null;
      parent_key: string | null;
      section_key: string | null;
      project_key: string;
      workspace_id: number;
      version: number;
    }>();
  if (!current) return context.json({ error: 'forbidden' }, 403);
  if (context.get('mobileAdapter') && !ifMatch) {
    return context.json({ error: 'if_match_required' }, 428);
  }
  let expectedVersion = current.version;
  if (ifMatch) {
    const match = /^"([1-9][0-9]*)"$/.exec(ifMatch);
    if (!match?.[1]) return context.json({ error: 'invalid_if_match' }, 400);
    expectedVersion = Number(match[1]);
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion !== current.version) {
      const detail = await loadTaskDetail(context, identity, taskKey);
      return context.json({ error: 'version_conflict', ...(detail ?? {}) }, 409);
    }
  }
  const parsed = taskPatchSchema.safeParse(input);
  if (!parsed.success)
    return context.json({ error: 'invalid_task', issues: parsed.error.issues }, 400);
  const patch = parsed.data;
  if (!hasPlanning && planningWriteRequested(patch)) {
    return context.json(
      {
        error: 'planning_migration_required',
        message: 'Planning is unavailable until the database upgrade completes.',
      },
      503,
    );
  }
  if (!hasAgile && agileTaskWriteRequested(patch)) {
    return context.json(
      {
        error: 'agile_migration_required',
        message: 'Agile issue fields are unavailable until the database upgrade completes.',
      },
      503,
    );
  }
  const projectKey = patch.projectKey ?? current.project_key;
  const projectChanged = projectKey !== current.project_key;
  const requiresHomeEdit = [
    'projectKey',
    'sectionKey',
    'parentTaskKey',
    'sprintKey',
    'epicKey',
    'issueType',
    'storyPoints',
  ].some((field) => field in patch);
  if (requiresHomeEdit && !current.home_edit) return context.json({ error: 'forbidden' }, 403);
  const project =
    projectChanged || !placementsEnabled(context.env)
      ? await editableProject(context, identity.user.id, projectKey, hasAgile)
      : {
          id: current.project_id,
          workspace_id: current.workspace_id,
          project_type: current.project_type,
          personal_owner_user_id: current.personal_owner_user_id,
          issue_prefix: null,
        };
  if (!project) return context.json({ error: 'invalid_project' }, 400);
  const parentTaskKey =
    patch.parentTaskKey === undefined ? current.parent_key : patch.parentTaskKey;
  const sectionKey =
    patch.sectionKey === undefined
      ? projectChanged && placementsEnabled(context.env)
        ? null
        : current.section_key
      : patch.sectionKey;
  const relation = await relationships(context, project.id, parentTaskKey, sectionKey, current.id);
  if (relation.error) return context.json({ error: relation.error }, 400);
  if (projectChanged) {
    const child = await context.env.DB.prepare(
      'SELECT id FROM tasks WHERE parent_task_id = ? LIMIT 1',
    )
      .bind(current.id)
      .first();
    if (child) return context.json({ error: 'invalid_parent' }, 400);
  }
  const currentIssueType: IssueType = current.issue_type ?? 'task';
  const nextIssueType: IssueType =
    patch.issueType !== undefined
      ? patch.issueType
      : parentTaskKey
        ? 'subtask'
        : currentIssueType === 'subtask'
          ? 'task'
          : currentIssueType;
  const currentSprintKey = current.sprint_key ?? null;
  const currentEpicKey = current.epic_key ?? null;
  const requestedSprintKey =
    patch.sprintKey !== undefined ? patch.sprintKey : projectChanged ? null : currentSprintKey;
  const requestedEpicKey =
    patch.epicKey !== undefined ? patch.epicKey : projectChanged ? null : currentEpicKey;
  let nextSprintId: number | null = current.sprint_id ?? null;
  let nextSprintKey: string | null = currentSprintKey;
  let nextEpicId: number | null = current.epic_id ?? null;
  let nextEpicKey: string | null = currentEpicKey;

  if (hasAgile) {
    if (
      (parentTaskKey && nextIssueType !== 'subtask') ||
      (!parentTaskKey && nextIssueType === 'subtask')
    ) {
      return context.json({ error: 'invalid_issue_type' }, 400);
    }
    if (currentIssueType === 'epic' && (nextIssueType !== 'epic' || projectChanged)) {
      const epicChild = await context.env.DB.prepare(
        'SELECT id FROM tasks WHERE epic_id = ? LIMIT 1',
      )
        .bind(current.id)
        .first();
      if (epicChild) return context.json({ error: 'epic_has_children' }, 409);
    }
    if (nextIssueType === 'epic' && requestedSprintKey) {
      return context.json({ error: 'epic_cannot_join_sprint' }, 400);
    }
    if (nextIssueType === 'epic' && requestedEpicKey) {
      return context.json({ error: 'invalid_epic' }, 400);
    }
    if (parentTaskKey && requestedSprintKey) {
      return context.json({ error: 'subtask_cannot_join_sprint' }, 400);
    }
    const sprintUpdating =
      projectChanged || patch.sprintKey !== undefined || requestedSprintKey !== currentSprintKey;
    if (sprintUpdating) {
      if (!requestedSprintKey) {
        nextSprintId = null;
        nextSprintKey = null;
      } else {
        const resolvedSprint = await resolveSprintId(context, project.id, requestedSprintKey);
        if (resolvedSprint === false) return context.json({ error: 'invalid_sprint' }, 400);
        nextSprintId = resolvedSprint?.id ?? null;
        nextSprintKey = resolvedSprint?.key ?? null;
      }
    }
    const epicUpdating =
      projectChanged || patch.epicKey !== undefined || requestedEpicKey !== currentEpicKey;
    if (epicUpdating) {
      if (!requestedEpicKey) {
        nextEpicId = null;
        nextEpicKey = null;
      } else {
        const resolvedEpic = await resolveEpicId(context, project.id, requestedEpicKey, current.id);
        if (resolvedEpic === false) return context.json({ error: 'invalid_epic' }, 400);
        nextEpicId = resolvedEpic?.id ?? null;
        nextEpicKey = resolvedEpic?.key ?? null;
      }
    }
  }
  const nextStoryPoints =
    patch.storyPoints === undefined ? (current.story_points ?? null) : patch.storyPoints;
  const assigneeEmail =
    project.project_type === 'personal'
      ? identity.user.email
      : patch.assigneeEmail === undefined
        ? current.assignee_email
        : patch.assigneeEmail;
  const assignee = await resolveAssignee(context, project.workspace_id, assigneeEmail);
  if (assigneeEmail && !assignee) return context.json({ error: 'invalid_assignee' }, 400);
  if (project.project_type === 'personal' && assignee?.id !== project.personal_owner_user_id) {
    return context.json({ error: 'personal_project_assignee' }, 400);
  }
  const labelIds = await resolveLabelIds(context, identity.user.id, project.workspace_id, patch);
  if (labelIds === false) return context.json({ error: 'invalid_labels' }, 400);
  const metadata = parseJson(current.source_metadata_json);
  if (patch.taskTypes) metadata.taskTypes = [...new Set(patch.taskTypes)];
  const currentPlanning = {
    dueDate: current.due_date,
    dueTime: current.due_time ?? null,
    dueTimezone: current.due_timezone ?? null,
    durationMinutes: current.duration_minutes ?? null,
    deadlineDate: current.deadline_date ?? null,
  };
  const planningPatch = Object.fromEntries(
    Object.entries(patch).filter(([key]) => key in currentPlanning),
  );
  const storedRule = current.recurrence_json
    ? recurrenceSchema.parse(JSON.parse(current.recurrence_json))
    : null;
  let recurrence = patch.recurrence === undefined ? storedRule : patch.recurrence;
  // Persist the calendar anchor so February clamping does not drift subsequent months.
  const occurrenceDueDate = patch.dueDate === undefined ? current.due_date : patch.dueDate;
  if (
    recurrence &&
    recurrence.mode === 'scheduled' &&
    !recurrence.dayOfMonth &&
    !recurrence.nthWeekday &&
    occurrenceDueDate &&
    ['monthly', 'yearly'].includes(recurrence.frequency)
  ) {
    recurrence = { ...recurrence, dayOfMonth: Number(occurrenceDueDate.slice(8, 10)) };
  }
  const occurrencePlanning = mergeTaskPlanning(currentPlanning, planningPatch);
  if (!validTaskPlanning(occurrencePlanning))
    return context.json({ error: 'invalid_planning' }, 400);
  const completing = patch.status === 'done' && current.status !== 'done' && Boolean(recurrence);
  const completionTimeZone = completing
    ? occurrencePlanning.dueTime && occurrencePlanning.dueTimezone
      ? occurrencePlanning.dueTimezone
      : (await readUserTimezone(context.env.DB, identity.user.id)).timezone
    : 'UTC';
  const completedOn = localCalendarDate(new Date(), completionTimeZone);
  const nextOccurrence =
    completing && recurrence && !patch.stopRecurrence
      ? computeNextOccurrence(recurrence, occurrenceDueDate, completedOn)
      : null;
  const advancing = nextOccurrence !== null;
  if (patch.stopRecurrence || (completing && !advancing)) recurrence = null;
  const planning = mergeTaskPlanning(occurrencePlanning, {
    dueDate: nextOccurrence ?? occurrenceDueDate,
  });
  const next = {
    ...planning,
    recurrence,
    recurrenceCount: current.recurrence_count + (completing ? 1 : 0),
    parentTaskKey,
    sectionKey,
    title: patch.title ?? current.title,
    description: patch.description ?? current.description,
    status: advancing ? 'not_started' : (patch.status ?? current.status),
    priority: patch.priority === undefined ? current.priority : patch.priority,
    effort: patch.effort === undefined ? current.effort : patch.effort,
    dueDate: nextOccurrence ?? occurrenceDueDate,
    assigneeEmail: assigneeEmail?.toLowerCase() ?? null,
    projectKey,
    ...(hasAgile
      ? {
          issueType: nextIssueType,
          storyPoints: nextStoryPoints,
          sprintKey: nextSprintKey,
          epicKey: nextEpicKey,
        }
      : {}),
    taskTypes: Array.isArray(metadata.taskTypes) ? metadata.taskTypes : [],
  };
  const before = {
    recurrence: storedRule,
    recurrenceCount: current.recurrence_count,
    parentTaskKey: current.parent_key,
    sectionKey: current.section_key,
    title: current.title,
    description: current.description,
    status: current.status,
    priority: current.priority,
    effort: current.effort,
    ...currentPlanning,
    assigneeEmail: current.assignee_email,
    projectKey: current.project_key,
    ...(hasAgile
      ? {
          issueType: currentIssueType,
          storyPoints: current.story_points ?? null,
          sprintKey: currentSprintKey,
          epicKey: currentEpicKey,
        }
      : {}),
    taskTypes: Array.isArray(parseJson(current.source_metadata_json).taskTypes)
      ? parseJson(current.source_metadata_json).taskTypes
      : [],
  };
  const changes: Record<string, { before: unknown; after: unknown }> = Object.fromEntries(
    Object.entries(next)
      .filter(
        ([key, value]) =>
          JSON.stringify(value) !== JSON.stringify(before[key as keyof typeof before]),
      )
      .map(([key, value]) => [key, { before: before[key as keyof typeof before], after: value }]),
  );
  if (labelIds !== undefined) changes.labels = { before: null, after: labelIds };
  if (Object.keys(changes).length === 0) {
    const detail = await loadTaskDetail(context, identity, taskKey);
    return detail ? context.json(detail) : context.json({ error: 'not_found' }, 404);
  }
  if (completing)
    changes.occurrence = {
      before: occurrenceDueDate,
      after: { completedOn, nextDueDate: nextOccurrence },
    };
  const timestamp = new Date().toISOString().replace('.000Z', 'Z');
  const requestId =
    context.get('requestId') ??
    context.req.header('cf-ray') ??
    context.req.header('x-request-id') ??
    crypto.randomUUID();
  const assignmentNotification = taskAssignmentNotification({
    actorUserId: identity.user.id,
    assignee,
    dueDate: next.dueDate,
    env: context.env,
    nextVersion: current.version + 1,
    previousAssigneeUserId: current.assignee_user_id,
    taskKey,
    title: next.title,
  });
  const moveKeySql =
    hasAgile && projectChanged
      ? project.issue_prefix
        ? ", issue_key = (SELECT issue_prefix || '-' || issue_counter FROM projects WHERE id = ?)"
        : ', issue_key = NULL'
      : '';
  const containerChanged =
    hasAgile && (projectChanged || nextSprintId !== (current.sprint_id ?? null));
  let reassignedBacklogRank: string | null = null;
  if (containerChanged) {
    const lastRankRow = await context.env.DB.prepare(
      `SELECT backlog_rank FROM tasks
       WHERE project_id = ? AND sprint_id IS ? AND parent_task_id IS ? AND archived_at IS NULL
         AND backlog_rank IS NOT NULL AND id != ?
       ORDER BY backlog_rank DESC LIMIT 1`,
    )
      .bind(project.id, nextSprintId, relation.parentId, current.id)
      .first<{ backlog_rank: string }>();
    try {
      reassignedBacklogRank = generateKeyBetween(lastRankRow?.backlog_rank ?? null, null);
    } catch {
      reassignedBacklogRank = null;
    }
  }
  const backlogRankSql = containerChanged ? ', backlog_rank = ?' : '';
  const previousPlacements =
    projectChanged && placementsEnabled(context.env)
      ? (
          await context.env.DB.prepare(
            'SELECT p.project_key FROM active_task_placements x JOIN projects p ON p.id=x.project_id WHERE x.task_id=?',
          )
            .bind(current.id)
            .all<{ project_key: string }>()
        ).results
      : [];
  // Each pre-write and the update must agree on both the original revision and live grants.
  const check = requiresHomeEdit
    ? projectEditAccess
    : taskProjectAccess(placementsEnabled(context.env), true);
  const writeGuard = `id=? AND version=? AND EXISTS(
    SELECT 1 FROM tasks t JOIN projects p ON p.id=t.project_id
    WHERE t.id=tasks.id AND t.archived_at IS NULL AND p.archived_at IS NULL AND ${check})
    ${projectChanged ? `AND EXISTS(SELECT 1 FROM projects p WHERE p.id=? AND p.archived_at IS NULL AND ${projectEditAccess})` : ''}`;
  const writeArgs = [
    current.id,
    expectedVersion,
    identity.user.id,
    ...(projectChanged ? [project.id, identity.user.id] : []),
  ];
  const statements: SqlStatement[] = [
    context.env.DB.prepare(
      `UPDATE tasks SET
        title = ?, description = ?, status = ?, priority = ?, effort = ?,
        recurrence_json = ?, recurrence_count = ?, assignee_user_id = ?, due_date = ?, ${hasPlanning ? 'due_time = ?, due_timezone = ?, duration_minutes = ?, deadline_date = ?,' : ''} ${hasAgile ? 'issue_type = ?, story_points = ?, sprint_id = ?, epic_id = ?,' : ''} sort_key = ?,
        completed_at = CASE WHEN ? = 'done' THEN COALESCE(completed_at, ?) ELSE NULL END,
        source_metadata_json = ?, workspace_id = ?, project_id = ?, parent_task_id = ?, section_id = ?${projectChanged && placementsEnabled(context.env) ? ', manual_sort_key=NULL' : ''}${moveKeySql}${backlogRankSql},
        version = version + 1, updated_at = ?
       WHERE ${writeGuard}`,
    ).bind(
      next.title,
      next.description,
      next.status,
      next.priority,
      next.effort,
      next.recurrence ? JSON.stringify(next.recurrence) : null,
      next.recurrenceCount,
      assignee?.id ?? null,
      next.dueDate,
      ...(hasPlanning
        ? [next.dueTime, next.dueTimezone, next.durationMinutes, next.deadlineDate]
        : []),
      ...(hasAgile ? [nextIssueType, nextStoryPoints, nextSprintId, nextEpicId] : []),
      sortKey(next.status, next.priority, next.dueDate, taskKey),
      next.status,
      timestamp,
      JSON.stringify(metadata),
      project.workspace_id,
      project.id,
      relation.parentId,
      relation.sectionId,
      ...(hasAgile && projectChanged && project.issue_prefix ? [project.id] : []),
      ...(containerChanged ? [reassignedBacklogRank] : []),
      timestamp,
      ...writeArgs,
    ),
    context.env.DB.prepare(
      `INSERT INTO task_events (task_id, actor_user_id, action, changes_json)
       SELECT ?, ?, ?, ? WHERE changes() = 1`,
    ).bind(
      current.id,
      identity.user.id,
      completing ? 'recurrence_completed' : 'updated',
      JSON.stringify(changes),
    ),
    auditStatement(
      context,
      identity.auditUserId,
      'task',
      taskKey,
      'task.updated',
      changes,
      requestId,
      true,
    ),
  ];
  if (assignmentNotification) {
    const outbox = taskNotificationOutboxStatement(context.env, assignmentNotification, requestId);
    if (outbox) statements.push(outbox);
  }
  // Guard attachment and project-move key writes with the original revision inside the same
  // transaction. Running them before the task UPDATE avoids side effects on a rejected revision.
  const preStatements: SqlStatement[] = [];
  if (hasAgile && projectChanged) {
    if (current.issue_key) {
      preStatements.push(
        context.env.DB.prepare(
          `INSERT OR IGNORE INTO task_key_aliases (alias, task_id) SELECT ?, id FROM tasks WHERE ${writeGuard}`,
        ).bind(current.issue_key, ...writeArgs),
      );
    }
    if (project.issue_prefix) {
      preStatements.push(
        context.env.DB.prepare(
          `UPDATE projects SET issue_counter = issue_counter + 1 WHERE id = ? AND EXISTS (SELECT 1 FROM tasks WHERE ${writeGuard})`,
        ).bind(project.id, ...writeArgs),
      );
    }
  }
  if (labelIds !== undefined) {
    preStatements.push(
      context.env.DB.prepare(
        `DELETE FROM task_labels WHERE task_id=? AND label_id IN (SELECT id FROM labels WHERE owner_user_id IS NULL OR owner_user_id=?) AND EXISTS(SELECT 1 FROM tasks WHERE ${writeGuard})`,
      ).bind(current.id, identity.user.id, ...writeArgs),
    );
    for (const id of labelIds)
      preStatements.push(
        context.env.DB.prepare(
          `INSERT OR IGNORE INTO task_labels(task_id,label_id) SELECT id,? FROM tasks WHERE ${writeGuard}`,
        ).bind(id, ...writeArgs),
      );
  }
  statements.unshift(...preStatements);
  let results: Awaited<ReturnType<typeof context.env.DB.batch>>;
  try {
    results = await context.env.DB.batch(statements);
  } catch (error) {
    const mapped = agileConstraintError(error);
    if (mapped) return context.json({ error: mapped.code }, mapped.status);
    throw error;
  }
  // D1 reports total_changes(), which includes FTS trigger writes, so a committed update is
  // changes > 0 (not exactly 1); zero means the version guard matched no row.
  if (!results[preStatements.length]?.meta.changes) {
    const detail = await loadTaskDetail(context, identity, taskKey);
    return context.json({ error: 'version_conflict', ...(detail ?? {}) }, 409);
  }
  if (projectChanged) await publishInvalidation(context, 'project', current.project_key);
  for (const row of previousPlacements)
    await publishInvalidation(context, 'project', row.project_key);
  await publishInvalidation(context, 'task', taskKey, projectKey);
  scheduleTaskWebhooks(context, taskKey, 'task.updated');
  if (assignmentNotification) scheduleNotifications(context, [assignmentNotification]);
  const detail = await loadTaskDetail(context, identity, taskKey);
  return detail ? context.json(detail) : context.json({ error: 'not_found' }, 404);
}

export async function createComment(context: AppContext) {
  const commenter = await requireTasksSession(context, 'tasks.comment');
  const identity = commenter ?? (await requireTasksSession(context));
  if (!identity) return context.json({ error: 'forbidden' }, 403);
  const participants = await participantsAvailable(context.env.DB);
  const access = taskAccessClause(
    identity.user.id,
    participants,
    Boolean(commenter),
    placementsEnabled(context.env),
  );
  const task = await accessibleTask(
    context,
    identity.user.id,
    context.req.param('taskKey') ?? '',
    access,
  );
  if (!task)
    return commenter
      ? context.json({ error: 'not_found' }, 404)
      : context.json({ error: 'forbidden' }, 403);
  const input = await context.req.json<{ body?: unknown; mutationKey?: unknown }>();
  const body = typeof input.body === 'string' ? input.body.trim() : '';
  if (!body || body.length > 5000) return context.json({ error: 'invalid_comment' }, 400);
  const deletableAuthor = commenter && task.project_access ? identity.user.id : null;
  const mentionCandidates = await mentionedUserIds(context.env, body);
  const mentions = await accessibleNotificationUserIds(
    context,
    task.id,
    mentionCandidates,
    participants,
  );
  if (
    input.mutationKey !== undefined &&
    (typeof input.mutationKey !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(input.mutationKey))
  )
    return context.json({ error: 'invalid_comment' }, 400);
  const mutationKey = input.mutationKey
    ? await taskKeyForCreation(identity.user.id, `comment-${task.id}-${input.mutationKey}`)
    : crypto.randomUUID();
  const existing = input.mutationKey
    ? await context.env.DB.prepare(`SELECT c.id, c.body, c.created_at, c.updated_at, c.edited_at, c.author_user_id,
    COALESCE(NULLIF(TRIM(u.first_name || ' ' || u.last_name), ''), u.email) AS author_name, u.email AS author_email
    FROM task_comments c JOIN users u ON u.id = c.author_user_id WHERE c.mutation_key = ? AND c.task_id = ? AND c.author_user_id = ?`)
        .bind(mutationKey, task.id, identity.user.id)
        .first<CommentRow>()
    : null;
  if (existing)
    return existing.body === body
      ? context.json({ comment: publicComment(existing, deletableAuthor) })
      : context.json({ error: 'conflict' }, 409);
  const requestId =
    context.get('requestId') ??
    context.req.header('cf-ray') ??
    context.req.header('x-request-id') ??
    crypto.randomUUID();
  const notifications: UserNotification[] = mentions.map((userId) => ({
    userId,
    actorUserId: identity.user.id,
    kind: 'mention',
    entityType: 'task',
    entityKey: task.task_key,
    dedupeKey: `mention:task-comment:${mutationKey}:${userId}`,
    subject: `You were mentioned: ${task.title}`,
    heading: 'You were mentioned in a task comment',
    message: body,
    url: taskUrl(context.env, task.task_key),
    taskVersion: task.version,
  }));
  const mentioned = new Set(mentions);
  const followers = await accessibleNotificationUserIds(
    context,
    task.id,
    [task.assignee_user_id, task.created_by_user_id],
    participants,
  );
  if (participants) {
    const rows = await context.env.DB.prepare(
      'SELECT user_id FROM active_task_participants WHERE task_id=?',
    )
      .bind(task.id)
      .all<{ user_id: number }>();
    followers.push(...rows.results.map((row) => row.user_id));
  }
  for (const userId of new Set(followers)) {
    if (!userId || userId === identity.user.id || mentioned.has(userId)) continue;
    notifications.push({
      userId,
      actorUserId: identity.user.id,
      kind: 'comment',
      entityType: 'task',
      entityKey: task.task_key,
      dedupeKey: `comment:task:${mutationKey}:${userId}`,
      subject: `New comment: ${task.title}`,
      heading: 'A task you follow has a new comment',
      message: body,
      url: taskUrl(context.env, task.task_key),
      taskVersion: task.version,
    });
  }
  const statements: SqlStatement[] = [
    context.env.DB.prepare(
      `INSERT INTO task_comments (task_id, author_user_id, body, mutation_key)
       SELECT t.id,?,?,? FROM tasks t JOIN projects p ON p.id=t.project_id
       WHERE t.id=? AND t.archived_at IS NULL AND p.archived_at IS NULL AND ${access.sql}`,
    ).bind(identity.user.id, body, mutationKey, task.id, ...access.bindings),
    context.env.DB.prepare(
      `INSERT INTO task_events (task_id, actor_user_id, action, changes_json)
       SELECT ?, ?, 'commented', json_object('commentId', id)
       FROM task_comments WHERE mutation_key = ?`,
    ).bind(task.id, identity.user.id, mutationKey),
  ];
  for (const userId of mentions) {
    statements.push(
      context.env.DB.prepare(
        `INSERT OR IGNORE INTO comment_mentions (subject_type, comment_id, mentioned_user_id)
         SELECT 'task', id, ? FROM task_comments WHERE mutation_key = ?`,
      ).bind(userId, mutationKey),
    );
  }
  statements.push(
    context.env.DB.prepare(
      `INSERT INTO audit_events (
         actor_user_id, entity_type, entity_key, action, changes_json, request_id
       ) SELECT ?, 'comment', CAST(id AS TEXT), 'comment.created', ?, ?
       FROM task_comments WHERE mutation_key = ?`,
    ).bind(
      identity.auditUserId,
      JSON.stringify(auditChanges(context, { taskKey: task.task_key })),
      requestId,
      mutationKey,
    ),
  );
  for (const notification of notifications) {
    const outbox = taskNotificationOutboxStatement(
      context.env,
      notification,
      requestId,
      participants,
    );
    if (outbox) statements.push(outbox);
  }
  let results: Awaited<ReturnType<typeof context.env.DB.batch>>;
  try {
    results = await context.env.DB.batch(statements);
  } catch (error) {
    const mapped = agileConstraintError(error);
    if (mapped) return context.json({ error: mapped.code }, mapped.status);
    throw error;
  }
  if (results[0]?.meta.changes === 0) return context.json({ error: 'not_found' }, 404);
  if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
    return context.json({ error: 'comment_creation_failed' }, 500);
  }
  const createdComment = await context.env.DB.prepare(
    `SELECT c.id, c.body, c.created_at, c.updated_at, c.edited_at, c.author_user_id,
       COALESCE(NULLIF(TRIM(u.first_name || ' ' || u.last_name), ''), u.email) AS author_name,
       u.email AS author_email
     FROM task_comments c JOIN users u ON u.id = c.author_user_id
     WHERE c.mutation_key = ?`,
  )
    .bind(mutationKey)
    .first<CommentRow>();
  if (createdComment) {
    await publishInvalidation(context, 'comment', task.task_key);
    scheduleNotifications(context, notifications);
  }
  const visibleMentions = await visibleMentionUserIds(
    context.env,
    task.task_key,
    identity.user.id,
    mentions,
  );
  return createdComment
    ? context.json(
        {
          comment: { ...publicComment(createdComment, deletableAuthor), mentions: visibleMentions },
        },
        201,
      )
    : context.json({ error: 'comment_creation_failed' }, 500);
}

export async function deleteComment(context: AppContext) {
  const identity = await requireTasksSession(context, 'tasks.comment');
  if (!identity) return context.json({ error: 'forbidden' }, 403);
  const task = await accessibleTask(context, identity.user.id, context.req.param('taskKey') ?? '');
  if (!task) return context.json({ error: 'not_found' }, 404);
  const results = await context.env.DB.batch([
    context.env.DB.prepare(
      `UPDATE task_comments
       SET deleted_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
           updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
       WHERE id = ? AND task_id = ? AND deleted_at IS NULL
         AND (author_user_id = ? OR EXISTS (SELECT 1 FROM effective_user_permissions WHERE user_id=? AND permission_key='tasks.manage'))
         AND EXISTS(SELECT 1 FROM tasks t JOIN projects p ON p.id=t.project_id
          WHERE t.id=task_comments.task_id AND t.archived_at IS NULL AND p.archived_at IS NULL
          AND ${taskProjectAccess(placementsEnabled(context.env))})
         AND EXISTS(SELECT 1 FROM effective_user_permissions WHERE user_id=? AND permission_key='tasks.comment')`,
    ).bind(
      Number(context.req.param('commentId')),
      task.id,
      identity.user.id,
      identity.user.id,
      identity.user.id,
      identity.user.id,
    ),
    context.env.DB.prepare(
      `INSERT INTO task_events (task_id, actor_user_id, action, changes_json)
       SELECT ?, ?, 'comment_deleted', json_object('commentId', ?) WHERE changes() = 1`,
    ).bind(task.id, identity.user.id, Number(context.req.param('commentId'))),
    auditStatement(
      context,
      identity.auditUserId,
      'comment',
      context.req.param('commentId') ?? '',
      'comment.deleted',
      { taskKey: task.task_key },
      undefined,
      true,
    ),
  ]);
  if (results[0]?.meta.changes) await publishInvalidation(context, 'comment', task.task_key);
  return results[0]?.meta.changes
    ? context.body(null, 204)
    : context.json({ error: 'not_found' }, 404);
}

async function resolveProjectParent(
  c: AppContext,
  user: number,
  key: string | null | undefined,
  workspace: number,
  self?: number,
): Promise<{ id: number } | null | false> {
  if (!key) return null;
  const p = await c.env.DB.prepare(
    `SELECT p.id FROM projects p WHERE p.project_key=? AND p.workspace_id=? AND p.project_type='shared' AND p.archived_at IS NULL AND ${projectAccess}`,
  )
    .bind(key, workspace, user)
    .first<{ id: number }>();
  if (!p) return false;
  if (self) {
    const cycle = await c.env.DB.prepare(
      `WITH RECURSIVE a(id) AS (SELECT ? UNION SELECT p.parent_project_id FROM projects p JOIN a ON p.id=a.id WHERE p.parent_project_id IS NOT NULL) SELECT 1 FROM a WHERE id=?`,
    )
      .bind(p.id, self)
      .first();
    if (cycle) return false;
  }
  return p;
}
async function resolveLabelIds(
  c: AppContext,
  user: number,
  workspace: number,
  input: { labelIds?: number[] | undefined; labels?: string[] | undefined },
): Promise<number[] | undefined | false> {
  if (input.labelIds === undefined && input.labels === undefined) return undefined;
  const rows = await c.env.DB.prepare(
    'SELECT id,slug,name FROM labels WHERE workspace_id=? AND (owner_user_id IS NULL OR owner_user_id=?)',
  )
    .bind(workspace, user)
    .all<{ id: number; slug: string; name: string }>();
  const ids = new Set(input.labelIds ?? []);
  for (const name of input.labels ?? []) {
    const matches = rows.results.filter((l) => l.slug.toLowerCase() === name.toLowerCase());
    if (matches.length !== 1 || !matches[0]) return false;
    ids.add(matches[0].id);
  }
  if ([...ids].some((id) => !rows.results.some((l) => l.id === id))) return false;
  return [...ids];
}

/** Each transition and its history/audit commit in one version-guarded transaction. */
async function setTaskArchived(
  context: AppContext,
  taskKey: string,
  archived: boolean,
  ifMatch = context.req.header('If-Match'),
) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);
  const hasAgile = await agileSchemaAvailable(context.env.DB);
  const current = await context.env.DB.prepare(
    `SELECT t.id, t.version, t.archived_at${
      hasAgile
        ? ", (SELECT sprint_key FROM sprints WHERE id = t.sprint_id AND state = 'completed') AS completed_sprint_key"
        : ''
    } FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE t.task_key = ? AND p.archived_at IS NULL AND ${projectEditAccess}`,
  )
    .bind(taskKey, identity.user.id)
    .first<{
      id: number;
      version: number;
      archived_at: string | null;
      completed_sprint_key?: string | null;
    }>();
  if (!current) return context.json({ error: 'forbidden' }, 403);
  if (context.get('mobileAdapter') && !ifMatch)
    return context.json({ error: 'if_match_required' }, 428);
  if (ifMatch) {
    const match = /^"([1-9][0-9]*)"$/.exec(ifMatch);
    if (!match) return context.json({ error: 'invalid_if_match' }, 400);
    if (!Number.isSafeInteger(Number(match[1])) || Number(match[1]) !== current.version)
      return context.json({ error: 'version_conflict' }, 409);
  }
  if (Boolean(current.archived_at) === archived)
    return context.json({ key: taskKey, version: current.version });
  const action = archived ? 'archived' : 'restored';
  const clearCompletedSprint = !archived && hasAgile && Boolean(current.completed_sprint_key);
  const changes: Record<string, { before: unknown; after: unknown }> = {
    archived: { before: Boolean(current.archived_at), after: archived },
    ...(clearCompletedSprint
      ? { sprintKey: { before: current.completed_sprint_key ?? null, after: null } }
      : {}),
  };
  // Capture active destinations in the same transaction, before the archive hides them.
  const boards =
    archived && placementsEnabled(context.env)
      ? [
          context.env.DB.prepare(
            'SELECT p.project_key FROM active_task_placements x JOIN projects p ON p.id=x.project_id WHERE x.task_id=?',
          ).bind(current.id),
        ]
      : [];
  const results = await context.env.DB.batch<{ project_key: string }>([
    ...boards,
    context.env.DB.prepare(
      `UPDATE tasks SET archived_at = ${archived ? "strftime('%Y-%m-%dT%H:%M:%SZ','now')" : 'NULL'},${
        clearCompletedSprint ? ' sprint_id = NULL,' : ''
      }
       version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
       WHERE id = ? AND version = ? AND EXISTS(
         SELECT 1 FROM projects p WHERE p.id=tasks.project_id AND p.archived_at IS NULL AND ${projectEditAccess})`,
    ).bind(current.id, current.version, identity.user.id),
    context.env.DB.prepare(
      `INSERT INTO task_events (task_id, actor_user_id, action, changes_json)
       SELECT ?, ?, ?, ? WHERE changes() = 1`,
    ).bind(current.id, identity.user.id, action, JSON.stringify(changes)),
    auditStatement(
      context,
      identity.auditUserId,
      'task',
      taskKey,
      `task.${action}`,
      changes,
      undefined,
      true,
    ),
  ]);
  if (!results[boards.length]?.meta.changes)
    return context.json({ error: 'version_conflict' }, 409);
  if (boards.length)
    for (const row of results[0]?.results ?? [])
      await publishInvalidation(context, 'project', row.project_key);
  await publishInvalidation(context, 'task', taskKey);
  return context.json({ key: taskKey, version: current.version + 1 });
}

export async function archiveTask(context: AppContext) {
  return setTaskArchived(context, context.req.param('taskKey') ?? '', true);
}

export async function restoreTask(context: AppContext) {
  return setTaskArchived(context, context.req.param('taskKey') ?? '', false);
}

/** Partial success is intentional: each authorized task commits independently and safely. */
export async function bulkTasks(context: AppContext) {
  if (!(await requireTasksSession(context))) return context.json({ error: 'unauthorized' }, 401);
  const parsed = bulkTaskSchema.safeParse(await context.req.json());
  if (!parsed.success)
    return context.json({ error: 'invalid_bulk', issues: parsed.error.issues }, 400);
  const updated: string[] = [];
  const failed: Array<{ key: string; error: string }> = [];
  const { kind, ...patch } = parsed.data.action;
  for (const key of new Set(parsed.data.taskKeys)) {
    const version = parsed.data.versions?.[key];
    const ifMatch = version === undefined ? context.req.header('If-Match') : `"${version}"`;
    const response =
      kind === 'archive' || kind === 'restore'
        ? await setTaskArchived(context, key, kind === 'archive', ifMatch)
        : await updateTaskFields(context, key, patch, ifMatch);
    if (response.ok) updated.push(key);
    else {
      const body = (await response.json()) as { error: string };
      failed.push({ key, error: body.error });
    }
  }
  return context.json({ updated, failed });
}
