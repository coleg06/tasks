import type { Context } from 'hono';
import { type Completion, calculateProductivity } from '../../shared/productivity';
import { D1_PROJECT_ACCESS as projectAccess } from '../persistence/d1-task-backend';
import { placementsEnabled, visibleProjectId } from '../persistence/task-placements';
import { requireTasksSession, type TaskAppEnv } from '../tasks/api';

export async function getProductivity(context: Context<TaskAppEnv>) {
  const identity =
    (await requireTasksSession(context)) ?? (await requireTasksSession(context, 'tasks.personal'));
  if (!identity) return context.json({ error: 'forbidden' }, 403);
  const now = new Date();
  const since = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 13),
  ).toISOString();
  const rows =
    await context.env.DB.prepare(`SELECT t.task_key AS taskKey, t.completed_at AS completedAt,
    p.project_key AS projectKey, p.name AS projectName
    FROM tasks t JOIN projects p ON p.id = ${visibleProjectId(context.env, '?')}
    WHERE t.completed_at >= ? AND t.status = 'done' AND t.archived_at IS NULL AND p.archived_at IS NULL
      AND ${projectAccess}
      AND (t.assignee_user_id = ? OR EXISTS (
        SELECT 1 FROM task_events e WHERE e.task_id = t.id AND e.actor_user_id = ?
          AND json_extract(e.changes_json, '$.status.after') = 'done'
          AND datetime(e.created_at) >= datetime(t.completed_at)
      ))`)
      .bind(
        ...(placementsEnabled(context.env) ? [identity.user.id] : []),
        `${since.slice(0, 19)}Z`,
        identity.user.id,
        identity.user.id,
        identity.user.id,
      )
      .all<Completion>();
  context.header('Cache-Control', 'private, no-store');
  return context.json(calculateProductivity(rows.results ?? [], now));
}
