import { generateKeyBetween } from 'fractional-indexing';
import type { Context } from 'hono';
import { SPRINT_STATES, type SprintState } from '../../shared/agile';
import { isUniqueViolation } from '../admin/rbac';
import type { TaskAppEnv } from '../app-env';
import { requireTasksSession } from '../identity/context';
import { agileConstraintError, agileSchemaAvailable } from '../persistence/agile-schema';
import { auditChanges, auditStatement } from '../persistence/d1-audit';
import { D1_PROJECT_ACCESS, D1_PROJECT_EDIT_ACCESS } from '../persistence/d1-task-backend';
import type { SqlStatement } from '../platform/ports';
import { publishInvalidation } from '../realtime/api';
import {
  sprintCompleteSchema,
  sprintCreateSchema,
  sprintPatchSchema,
  sprintStartSchema,
} from '../shared/schemas';

type AppContext = Context<TaskAppEnv>;

type SprintRow = {
  id: number;
  project_id: number;
  project_key: string;
  sprint_key: string;
  sprint_number: number;
  name: string;
  goal: string;
  state: SprintState;
  start_date: string | null;
  end_date: string | null;
  started_at: string | null;
  completed_at: string | null;
  sort_key: string;
  completed_issue_count: number | null;
  completed_points: number | null;
  rolled_over_issue_count: number | null;
  rolled_over_points: number | null;
  issue_count: number;
  done_issue_count: number;
  total_points: number;
  done_points: number;
  created_at: string;
  updated_at: string;
};

const SPRINT_SELECT = `
  SELECT s.id, s.project_id, p.project_key, s.sprint_key, s.sprint_number, s.name, s.goal, s.state,
    s.start_date, s.end_date, s.started_at, s.completed_at, s.sort_key,
    s.completed_issue_count, s.completed_points, s.rolled_over_issue_count, s.rolled_over_points,
    s.created_at, s.updated_at,
    (SELECT COUNT(*) FROM tasks t WHERE t.sprint_id = s.id AND t.parent_task_id IS NULL AND t.archived_at IS NULL) AS issue_count,
    (SELECT COUNT(*) FROM tasks t WHERE t.sprint_id = s.id AND t.parent_task_id IS NULL AND t.archived_at IS NULL AND t.status = 'done') AS done_issue_count,
    COALESCE((SELECT SUM(t.story_points) FROM tasks t WHERE t.sprint_id = s.id AND t.parent_task_id IS NULL AND t.archived_at IS NULL), 0) AS total_points,
    COALESCE((SELECT SUM(t.story_points) FROM tasks t WHERE t.sprint_id = s.id AND t.parent_task_id IS NULL AND t.archived_at IS NULL AND t.status = 'done'), 0) AS done_points
  FROM sprints s
  JOIN projects p ON p.id = s.project_id`;

function publicSprint(row: SprintRow) {
  return {
    key: row.sprint_key,
    projectKey: row.project_key,
    number: row.sprint_number,
    name: row.name,
    goal: row.goal,
    state: row.state,
    startDate: row.start_date,
    endDate: row.end_date,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    sortKey: row.sort_key,
    issueCount: Number(row.issue_count ?? 0),
    completedIssueCount: Number(row.done_issue_count ?? 0),
    totalPoints: Number(row.total_points ?? 0),
    completedPoints: Number(row.done_points ?? 0),
    ...(row.state === 'completed'
      ? {
          snapshot: {
            completedIssueCount: Number(row.completed_issue_count ?? 0),
            completedPoints: Number(row.completed_points ?? 0),
            rolledOverIssueCount: Number(row.rolled_over_issue_count ?? 0),
            rolledOverPoints: Number(row.rolled_over_points ?? 0),
          },
        }
      : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function loadProjectForSprints(
  context: AppContext,
  userId: number,
  projectKey: string,
  edit: boolean,
) {
  return context.env.DB.prepare(
    `SELECT p.id, p.project_key, p.project_type, p.issue_prefix, p.sprints_enabled
     FROM projects p
     WHERE p.project_key = ? AND p.archived_at IS NULL AND ${edit ? D1_PROJECT_EDIT_ACCESS : D1_PROJECT_ACCESS}`,
  )
    .bind(projectKey, userId)
    .first<{
      id: number;
      project_key: string;
      project_type: 'shared' | 'personal';
      issue_prefix: string | null;
      sprints_enabled: number;
    }>();
}

async function loadSprintRow(context: AppContext, projectId: number, sprintKey: string) {
  return context.env.DB.prepare(`${SPRINT_SELECT} WHERE s.project_id = ? AND s.sprint_key = ?`)
    .bind(projectId, sprintKey)
    .first<SprintRow>();
}

function nowIso() {
  return new Date().toISOString().replace('.000Z', 'Z');
}

function agileUnavailable(context: AppContext) {
  return context.json(
    {
      error: 'agile_migration_required',
      message: 'Sprints are unavailable until the database upgrade completes.',
    },
    503,
  );
}

export async function listSprints(context: AppContext) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);
  if (!(await agileSchemaAvailable(context.env.DB))) return agileUnavailable(context);
  const projectKey = context.req.param('projectKey') ?? '';
  const project = await loadProjectForSprints(context, identity.user.id, projectKey, false);
  if (!project) return context.json({ error: 'not_found' }, 404);

  const stateParam = context.req.query('state');
  let states: SprintState[] | null = null;
  if (stateParam) {
    const requested = stateParam
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    if (
      requested.length === 0 ||
      requested.some((value) => !SPRINT_STATES.includes(value as SprintState))
    ) {
      return context.json({ error: 'invalid_sprint_state' }, 400);
    }
    states = [...new Set(requested)] as SprintState[];
  }

  const clauses = ['s.project_id = ?'];
  const values: unknown[] = [project.id];
  if (states) {
    clauses.push(`s.state IN (${states.map(() => '?').join(', ')})`);
    values.push(...states);
  }

  const rows = (
    await context.env.DB.prepare(
      `${SPRINT_SELECT}
       WHERE ${clauses.join(' AND ')}
       ORDER BY
         CASE s.state WHEN 'active' THEN 0 WHEN 'planned' THEN 1 ELSE 2 END,
         CASE WHEN s.state = 'completed' THEN s.completed_at END DESC,
         s.sort_key ASC,
         s.id ASC`,
    )
      .bind(...values)
      .all<SprintRow>()
  ).results;

  return context.json({
    projectKey: project.project_key,
    sprintsEnabled: Boolean(project.sprints_enabled),
    sprints: rows.map(publicSprint),
  });
}

async function readJsonBody(
  context: AppContext,
  allowEmpty = false,
): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const raw = await context.req.text();
  if (!raw.trim()) return allowEmpty ? { ok: true, value: {} } : { ok: false };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

function sprintQueryError(context: AppContext, error: unknown) {
  const mapped = agileConstraintError(error);
  if (mapped) return context.json({ error: mapped.code }, mapped.status);
  return null;
}

export async function createSprint(context: AppContext) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);
  if (!(await agileSchemaAvailable(context.env.DB))) return agileUnavailable(context);
  const projectKey = context.req.param('projectKey') ?? '';
  const project = await loadProjectForSprints(context, identity.user.id, projectKey, true);
  if (!project) return context.json({ error: 'forbidden' }, 403);
  if (project.project_type === 'personal') {
    return context.json({ error: 'personal_project_locked' }, 403);
  }
  if (!project.sprints_enabled) {
    return context.json({ error: 'sprints_disabled' }, 409);
  }
  const body = await readJsonBody(context, false);
  if (!body.ok) return context.json({ error: 'invalid_json' }, 400);
  const parsed = sprintCreateSchema.safeParse(body.value);
  if (!parsed.success) {
    return context.json({ error: 'invalid_sprint', issues: parsed.error.issues }, 400);
  }

  const last = await context.env.DB.prepare(
    `SELECT COALESCE(MAX(sprint_number), 0) AS max_number,
       (SELECT sort_key FROM sprints WHERE project_id = ? AND state = 'planned' ORDER BY sort_key DESC, id DESC LIMIT 1) AS last_sort
     FROM sprints WHERE project_id = ?`,
  )
    .bind(project.id, project.id)
    .first<{ max_number: number; last_sort: string | null }>();
  const nextNumber = Number(last?.max_number ?? 0) + 1;
  const sortKey = generateKeyBetween(last?.last_sort ?? null, null);
  const sprintKey = crypto.randomUUID();
  const labelPrefix = project.issue_prefix ?? project.project_key;
  const name = parsed.data.name || `${labelPrefix} Sprint ${nextNumber}`;
  const goal = parsed.data.goal ?? '';
  const startDate = parsed.data.startDate ?? null;
  const endDate = parsed.data.endDate ?? null;
  const timestamp = nowIso();

  try {
    await context.env.DB.batch([
      context.env.DB.prepare(
        `INSERT INTO sprints (
          project_id, sprint_key, sprint_number, name, goal, state,
          start_date, end_date, sort_key, created_by_user_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'planned', ?, ?, ?, ?, ?, ?)`,
      ).bind(
        project.id,
        sprintKey,
        nextNumber,
        name,
        goal,
        startDate,
        endDate,
        sortKey,
        identity.user.id,
        timestamp,
        timestamp,
      ),
      auditStatement(context, identity.auditUserId, 'project', projectKey, 'sprint.created', {
        sprintKey,
        name,
        goal,
        startDate,
        endDate,
      }),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) return context.json({ error: 'sprint_conflict' }, 409);
    const mapped = sprintQueryError(context, error);
    if (mapped) return mapped;
    throw error;
  }

  const created = await loadSprintRow(context, project.id, sprintKey);
  if (!created) return context.json({ error: 'sprint_creation_failed' }, 500);
  await publishInvalidation(context, 'project', projectKey);
  return context.json({ sprint: publicSprint(created) }, 201);
}

export async function updateSprint(context: AppContext) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);
  if (!(await agileSchemaAvailable(context.env.DB))) return agileUnavailable(context);
  const projectKey = context.req.param('projectKey') ?? '';
  const sprintKey = context.req.param('sprintKey') ?? '';
  const project = await loadProjectForSprints(context, identity.user.id, projectKey, true);
  if (!project) return context.json({ error: 'forbidden' }, 403);
  const current = await loadSprintRow(context, project.id, sprintKey);
  if (!current) return context.json({ error: 'not_found' }, 404);
  if (current.state === 'completed') {
    return context.json({ error: 'sprint_completed' }, 409);
  }

  const body = await readJsonBody(context, false);
  if (!body.ok) return context.json({ error: 'invalid_json' }, 400);
  const parsed = sprintPatchSchema.safeParse(body.value);
  if (!parsed.success) {
    return context.json({ error: 'invalid_sprint', issues: parsed.error.issues }, 400);
  }
  const input = parsed.data;

  const nextStart = input.startDate === undefined ? current.start_date : input.startDate;
  const nextEnd = input.endDate === undefined ? current.end_date : input.endDate;
  if (nextStart && nextEnd && nextStart > nextEnd) {
    return context.json({ error: 'invalid_sprint_dates' }, 400);
  }
  if (current.state === 'active' && (!nextStart || !nextEnd)) {
    return context.json({ error: 'sprint_dates_required' }, 400);
  }

  const reordering = input.beforeSprintKey !== undefined || input.afterSprintKey !== undefined;
  let nextSort = current.sort_key;
  if (reordering) {
    if (current.state !== 'planned') {
      return context.json({ error: 'sprint_not_planned' }, 409);
    }
    const planned = (
      await context.env.DB.prepare(
        `SELECT sprint_key AS key, sort_key AS sortKey
         FROM sprints WHERE project_id = ? AND state = 'planned' AND sprint_key != ?
         ORDER BY sort_key, id`,
      )
        .bind(project.id, sprintKey)
        .all<{ key: string; sortKey: string }>()
    ).results;
    const before = input.beforeSprintKey
      ? planned.findIndex((row) => row.key === input.beforeSprintKey)
      : -1;
    const after = input.afterSprintKey
      ? planned.findIndex((row) => row.key === input.afterSprintKey)
      : -1;
    if (
      (input.beforeSprintKey && before < 0) ||
      (input.afterSprintKey && after < 0) ||
      (before >= 0 && after >= before)
    ) {
      return context.json({ error: 'invalid_order' }, 400);
    }
    const lower =
      after >= 0
        ? planned[after]?.sortKey
        : before >= 0
          ? planned[before - 1]?.sortKey
          : planned.at(-1)?.sortKey;
    const upper =
      before >= 0 ? planned[before]?.sortKey : after >= 0 ? planned[after + 1]?.sortKey : null;
    try {
      nextSort = generateKeyBetween(lower ?? null, upper ?? null);
    } catch {
      return context.json({ error: 'rank_conflict' }, 409);
    }
  }

  const next = {
    name: input.name ?? current.name,
    goal: input.goal ?? current.goal,
    startDate: nextStart,
    endDate: nextEnd,
    sortKey: nextSort,
  };
  const timestamp = nowIso();
  let results: Awaited<ReturnType<typeof context.env.DB.batch>>;
  try {
    results = await context.env.DB.batch([
      context.env.DB.prepare(
        `UPDATE sprints
         SET name = ?, goal = ?, start_date = ?, end_date = ?, sort_key = ?, updated_at = ?
         WHERE id = ? AND state != 'completed'`,
      ).bind(
        next.name,
        next.goal,
        next.startDate,
        next.endDate,
        next.sortKey,
        timestamp,
        current.id,
      ),
      context.env.DB.prepare('SELECT changes() AS updated'),
      auditStatement(
        context,
        identity.auditUserId,
        'project',
        projectKey,
        'sprint.updated',
        { sprintKey, ...input },
        undefined,
        true,
      ),
    ]);
  } catch (error) {
    const mapped = sprintQueryError(context, error);
    if (mapped) return mapped;
    throw error;
  }
  const updated = Number((results[1]?.results?.[0] as { updated?: number } | undefined)?.updated);
  if (updated !== 1) return context.json({ error: 'sprint_completed' }, 409);
  const refreshed = await loadSprintRow(context, project.id, sprintKey);
  await publishInvalidation(context, 'project', projectKey);
  return refreshed
    ? context.json({ sprint: publicSprint(refreshed) })
    : context.json({ error: 'not_found' }, 404);
}

export async function startSprint(context: AppContext) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);
  if (!(await agileSchemaAvailable(context.env.DB))) return agileUnavailable(context);
  const projectKey = context.req.param('projectKey') ?? '';
  const sprintKey = context.req.param('sprintKey') ?? '';
  const project = await loadProjectForSprints(context, identity.user.id, projectKey, true);
  if (!project) return context.json({ error: 'forbidden' }, 403);
  const current = await loadSprintRow(context, project.id, sprintKey);
  if (!current) return context.json({ error: 'not_found' }, 404);
  if (current.state !== 'planned') {
    return context.json({ error: 'sprint_not_planned' }, 409);
  }

  const body = await readJsonBody(context, true);
  if (!body.ok) return context.json({ error: 'invalid_json' }, 400);
  const parsed = sprintStartSchema.safeParse(body.value);
  if (!parsed.success) {
    return context.json({ error: 'invalid_sprint', issues: parsed.error.issues }, 400);
  }

  const startDate = parsed.data.startDate ?? current.start_date;
  const endDate = parsed.data.endDate ?? current.end_date;
  if (!startDate || !endDate) {
    return context.json({ error: 'sprint_dates_required' }, 400);
  }
  if (startDate > endDate) {
    return context.json({ error: 'invalid_sprint_dates' }, 400);
  }

  const existingActive = await context.env.DB.prepare(
    "SELECT sprint_key FROM sprints WHERE project_id = ? AND state = 'active' LIMIT 1",
  )
    .bind(project.id)
    .first<{ sprint_key: string }>();
  if (existingActive) {
    return context.json(
      { error: 'active_sprint_exists', activeSprintKey: existingActive.sprint_key },
      409,
    );
  }

  const name = parsed.data.name ?? current.name;
  const goal = parsed.data.goal ?? current.goal;
  const timestamp = nowIso();
  try {
    const results = await context.env.DB.batch([
      context.env.DB.prepare(
        `UPDATE sprints
         SET state = 'active', name = ?, goal = ?, start_date = ?, end_date = ?,
             started_at = ?, updated_at = ?
         WHERE id = ? AND state = 'planned'`,
      ).bind(name, goal, startDate, endDate, timestamp, timestamp, current.id),
      context.env.DB.prepare('SELECT changes() AS started'),
      auditStatement(
        context,
        identity.auditUserId,
        'project',
        projectKey,
        'sprint.started',
        { sprintKey, name, goal, startDate, endDate },
        undefined,
        true,
      ),
    ]);
    const started = Number((results[1]?.results?.[0] as { started?: number } | undefined)?.started);
    if (started !== 1) return context.json({ error: 'sprint_not_planned' }, 409);
  } catch (error) {
    if (isUniqueViolation(error)) {
      return context.json({ error: 'active_sprint_exists' }, 409);
    }
    const mapped = sprintQueryError(context, error);
    if (mapped) return mapped;
    throw error;
  }

  const refreshed = await loadSprintRow(context, project.id, sprintKey);
  await publishInvalidation(context, 'project', projectKey);
  return refreshed
    ? context.json({ sprint: publicSprint(refreshed) })
    : context.json({ error: 'not_found' }, 404);
}

export async function completeSprint(context: AppContext) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);
  if (!(await agileSchemaAvailable(context.env.DB))) return agileUnavailable(context);
  const projectKey = context.req.param('projectKey') ?? '';
  const sprintKey = context.req.param('sprintKey') ?? '';
  const project = await loadProjectForSprints(context, identity.user.id, projectKey, true);
  if (!project) return context.json({ error: 'forbidden' }, 403);
  const current = await loadSprintRow(context, project.id, sprintKey);
  if (!current) return context.json({ error: 'not_found' }, 404);
  if (current.state !== 'active') {
    return context.json({ error: 'sprint_not_active' }, 409);
  }

  const body = await readJsonBody(context, true);
  if (!body.ok) return context.json({ error: 'invalid_json' }, 400);
  const parsed = sprintCompleteSchema.safeParse(body.value);
  if (!parsed.success) {
    return context.json({ error: 'invalid_sprint_completion', issues: parsed.error.issues }, 400);
  }

  let targetSprint: { id: number; sprint_key: string } | null = null;
  if (parsed.data.rolloverTarget === 'sprint') {
    targetSprint = await context.env.DB.prepare(
      `SELECT id, sprint_key FROM sprints
       WHERE project_id = ? AND sprint_key = ? AND state = 'planned'`,
    )
      .bind(project.id, parsed.data.targetSprintKey)
      .first<{ id: number; sprint_key: string }>();
    if (!targetSprint) {
      return context.json({ error: 'invalid_target_sprint' }, 400);
    }
  }

  const completionRequest = crypto.randomUUID();
  const timestamp = nowIso();
  const targetSprintId = targetSprint?.id ?? null;
  const targetSprintKey = targetSprint?.sprint_key ?? null;
  const requestId =
    context.get('requestId') ??
    context.req.header('cf-ray') ??
    context.req.header('x-request-id') ??
    crypto.randomUUID();

  // Every post-transition statement is conditioned on `completion_request`, so a
  // concurrent completion cannot double-rollover or write duplicate events.
  const statements: SqlStatement[] = [
    context.env.DB.prepare(
      `UPDATE sprints
       SET state = 'completed',
           completed_at = ?,
           completion_request = ?,
           completed_issue_count = (
             SELECT COUNT(*) FROM tasks
             WHERE sprint_id = sprints.id AND parent_task_id IS NULL AND archived_at IS NULL AND status = 'done'
           ),
           completed_points = COALESCE((
             SELECT SUM(story_points) FROM tasks
             WHERE sprint_id = sprints.id AND parent_task_id IS NULL AND archived_at IS NULL AND status = 'done'
           ), 0),
           rolled_over_issue_count = (
             SELECT COUNT(*) FROM tasks
             WHERE sprint_id = sprints.id AND parent_task_id IS NULL AND archived_at IS NULL AND status != 'done'
           ),
           rolled_over_points = COALESCE((
             SELECT SUM(story_points) FROM tasks
             WHERE sprint_id = sprints.id AND parent_task_id IS NULL AND archived_at IS NULL AND status != 'done'
           ), 0),
           updated_at = ?
       WHERE id = ? AND state = 'active'
         AND (? IS NULL OR EXISTS (
           SELECT 1 FROM sprints target
           WHERE target.id = ? AND target.project_id = sprints.project_id AND target.state = 'planned'
         ))`,
    ).bind(timestamp, completionRequest, timestamp, current.id, targetSprintId, targetSprintId),
    context.env.DB.prepare('SELECT changes() AS completed'),
    context.env.DB.prepare(
      `SELECT t.task_key
       FROM tasks t
       WHERE t.sprint_id = ? AND t.parent_task_id IS NULL AND t.archived_at IS NULL AND t.status != 'done'
         AND EXISTS (SELECT 1 FROM sprints s WHERE s.id = ? AND s.completion_request = ?)
       ORDER BY t.backlog_rank IS NULL, t.backlog_rank, t.seq`,
    ).bind(current.id, current.id, completionRequest),
    context.env.DB.prepare(
      `INSERT INTO task_events (task_id, actor_user_id, action, changes_json)
       SELECT t.id, ?, 'sprint_rolled_over',
         json_object('sprintKey', json_object('before', ?, 'after', ?))
       FROM tasks t
       WHERE t.sprint_id = ? AND t.parent_task_id IS NULL AND t.archived_at IS NULL AND t.status != 'done'
         AND EXISTS (SELECT 1 FROM sprints s WHERE s.id = ? AND s.completion_request = ?)`,
    ).bind(identity.user.id, sprintKey, targetSprintKey, current.id, current.id, completionRequest),
    context.env.DB.prepare(
      `UPDATE tasks
       SET sprint_id = ?, backlog_rank = NULL, version = version + 1, updated_at = ?
       WHERE sprint_id = ? AND parent_task_id IS NULL AND archived_at IS NULL AND status != 'done'
         AND EXISTS (SELECT 1 FROM sprints s WHERE s.id = ? AND s.completion_request = ?)`,
    ).bind(targetSprintId, timestamp, current.id, current.id, completionRequest),
    context.env.DB.prepare(
      `INSERT INTO audit_events (
         actor_user_id, entity_type, entity_key, action, changes_json, request_id
       ) SELECT ?, 'project', ?, 'sprint.completed', ?, ?
       WHERE EXISTS (SELECT 1 FROM sprints s WHERE s.id = ? AND s.completion_request = ?)`,
    ).bind(
      identity.auditUserId,
      projectKey,
      JSON.stringify(
        auditChanges(context, {
          sprintKey,
          rolloverTarget: parsed.data.rolloverTarget,
          targetSprintKey,
        }),
      ),
      requestId,
      current.id,
      completionRequest,
    ),
  ];

  let results: Awaited<ReturnType<typeof context.env.DB.batch>>;
  try {
    results = await context.env.DB.batch(statements);
  } catch (error) {
    const mapped = sprintQueryError(context, error);
    if (mapped) return mapped;
    throw error;
  }
  const completed = Number(
    (results[1]?.results?.[0] as { completed?: number } | undefined)?.completed,
  );
  if (completed !== 1) return context.json({ error: 'sprint_not_active' }, 409);

  const rolledOverTaskKeys = ((results[2]?.results ?? []) as Array<{ task_key: string }>).map(
    (row) => row.task_key,
  );
  const refreshed = await loadSprintRow(context, project.id, sprintKey);
  await publishInvalidation(context, 'project', projectKey);

  return refreshed
    ? context.json({
        sprint: publicSprint(refreshed),
        rolledOverTaskKeys,
        completedCount: Number(refreshed.completed_issue_count ?? 0),
        rolledOverCount: Number(refreshed.rolled_over_issue_count ?? 0),
      })
    : context.json({ error: 'not_found' }, 404);
}

export async function deleteSprint(context: AppContext) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);
  if (!(await agileSchemaAvailable(context.env.DB))) return agileUnavailable(context);
  const projectKey = context.req.param('projectKey') ?? '';
  const sprintKey = context.req.param('sprintKey') ?? '';
  const project = await loadProjectForSprints(context, identity.user.id, projectKey, true);
  if (!project) return context.json({ error: 'forbidden' }, 403);
  const current = await loadSprintRow(context, project.id, sprintKey);
  if (!current) return context.json({ error: 'not_found' }, 404);
  if (current.state !== 'planned') {
    return context.json({ error: 'sprint_not_planned' }, 409);
  }

  const timestamp = nowIso();
  const results = await context.env.DB.batch([
    context.env.DB.prepare(
      `INSERT INTO task_events (task_id, actor_user_id, action, changes_json)
       SELECT t.id, ?, 'updated', json_object('sprintKey', json_object('before', ?, 'after', NULL))
       FROM tasks t
       WHERE t.sprint_id = ? AND t.archived_at IS NULL
         AND EXISTS (SELECT 1 FROM sprints s WHERE s.id = ? AND s.state = 'planned')`,
    ).bind(identity.user.id, sprintKey, current.id, current.id),
    context.env.DB.prepare(
      `UPDATE tasks
       SET sprint_id = NULL, backlog_rank = NULL, version = version + 1, updated_at = ?
       WHERE sprint_id = ?
         AND EXISTS (SELECT 1 FROM sprints s WHERE s.id = ? AND s.state = 'planned')`,
    ).bind(timestamp, current.id, current.id),
    context.env.DB.prepare("DELETE FROM sprints WHERE id = ? AND state = 'planned'").bind(
      current.id,
    ),
    context.env.DB.prepare('SELECT changes() AS deleted'),
    auditStatement(
      context,
      identity.auditUserId,
      'project',
      projectKey,
      'sprint.deleted',
      { sprintKey, name: current.name },
      undefined,
      true,
    ),
  ]);

  const deleted = Number((results[3]?.results?.[0] as { deleted?: number } | undefined)?.deleted);
  if (deleted !== 1) return context.json({ error: 'sprint_not_planned' }, 409);
  await publishInvalidation(context, 'project', projectKey);
  return context.json({ ok: true, deletedSprintKey: sprintKey });
}
