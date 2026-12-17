import type { Context } from 'hono';
import type { TaskAppEnv } from '../app-env';
import { requireTasksSession } from '../identity/context';
import { auditStatement } from '../persistence/d1-audit';
import { D1_PROJECT_EDIT_ACCESS } from '../persistence/d1-task-backend';
import { participantsAvailable } from '../persistence/task-participants';
import { publishInvalidation } from '../realtime/api';

type AppContext = Context<TaskAppEnv>;

export async function manageParticipants(c: AppContext) {
  const identity = await requireTasksSession(c);
  if (!identity) return c.json({ error: 'forbidden' }, 403);
  const db = c.env.DB;
  const key = c.req.param('taskKey') ?? '';
  const editableTask = `SELECT t.id, p.workspace_id FROM tasks t JOIN projects p ON p.id=t.project_id
    WHERE t.task_key=? AND t.archived_at IS NULL AND p.archived_at IS NULL
      AND p.project_type='shared' AND ${D1_PROJECT_EDIT_ACCESS}`;
  const task = await db
    .prepare(editableTask)
    .bind(key, identity.user.id)
    .first<{ id: number; workspace_id: number }>();
  if (!task || !(await participantsAvailable(db))) return c.json({ error: 'not_found' }, 404);
  if (c.req.method === 'GET') {
    // Shared-project editors may look up active workspace users with tasks.view for sharing.
    const q = c.req.query('q')?.trim();
    if (q !== undefined && q.length < 2) return c.json({ error: 'invalid_query' }, 400);
    const candidates = await db
      .prepare(`SELECT user_id AS id,name,email FROM task_participant_candidates
      WHERE workspace_id=? AND (instr(lower(name),lower(?)) OR instr(lower(email),lower(?)))
      ORDER BY name,email LIMIT 50`)
      .bind(task.workspace_id, q ?? '', q ?? '')
      .all();
    return c.json({ candidates: candidates.results });
  }
  const userId = Number(c.req.param('userId'));
  if (!Number.isSafeInteger(userId) || userId < 1) return c.json({ error: 'invalid_user' }, 400);
  const add = c.req.method === 'PUT';
  const action = add ? 'participant_added' : 'participant_removed';
  const changes = { userId };
  // A task may move or the editor may lose access between lookup and commit.
  const stillEditable = `EXISTS (SELECT 1 FROM (${editableTask}) WHERE id=? AND workspace_id=?)`;
  const guard = [key, identity.user.id, task.id, task.workspace_id];
  const [result] = await db.batch([
    add
      ? db
          .prepare(`INSERT OR IGNORE INTO task_participants(task_id,user_id,added_by_user_id)
      SELECT ?,user_id,? FROM task_participant_candidates WHERE workspace_id=? AND user_id=? AND ${stillEditable}`)
          .bind(task.id, identity.user.id, task.workspace_id, userId, ...guard)
      : db
          .prepare(
            `DELETE FROM task_participants WHERE task_id=? AND user_id=? AND ${stillEditable}`,
          )
          .bind(task.id, userId, ...guard),
    db
      .prepare(`INSERT INTO task_events(task_id,actor_user_id,action,changes_json)
      SELECT ?,?,?,json_object('userId',id,'participant',email) FROM users WHERE id=? AND changes()=1`)
      .bind(task.id, identity.user.id, action, userId),
    auditStatement(
      c,
      identity.auditUserId,
      'task',
      key,
      `task.${action}`,
      changes,
      undefined,
      true,
    ),
  ]);
  if (result?.meta.changes) await publishInvalidation(c, 'task', key);
  else if (
    add &&
    !(await db
      .prepare('SELECT 1 FROM active_task_participants WHERE task_id=? AND user_id=?')
      .bind(task.id, userId)
      .first())
  )
    return c.json({ error: 'invalid_participant' }, 400);
  return c.body(null, 204);
}

// Append to the creation batch only. A receipt replay must never restore a removed grant.
export async function requesterStatements(
  c: AppContext,
  key: string,
  actor: number,
  email: string,
) {
  const db = c.env.DB;
  if (!(await participantsAvailable(db))) return [];
  return [
    db
      .prepare(`INSERT INTO task_participants(task_id,user_id,added_by_user_id)
      SELECT t.id,c.user_id,? FROM tasks t JOIN projects p ON p.id=t.project_id
      JOIN task_participant_candidates c ON c.workspace_id=p.workspace_id
      WHERE t.task_key=? AND p.project_type='shared' AND c.email=? COLLATE NOCASE`)
      .bind(actor, key, email),
    db
      .prepare(`INSERT INTO task_events(task_id,actor_user_id,action,changes_json)
      SELECT t.id,?,'participant_added',json_object('userId',tp.user_id,'participant',tp.email)
      FROM tasks t JOIN active_task_participants tp ON tp.task_id=t.id WHERE t.task_key=?`)
      .bind(actor, key),
    db
      .prepare(`INSERT INTO audit_events(actor_user_id,entity_type,entity_key,action,changes_json,request_id)
      SELECT ?,'task',t.task_key,
        CASE WHEN tp.user_id IS NULL THEN 'task.participant_skipped' ELSE 'task.participant_added' END,
        CASE WHEN tp.user_id IS NULL THEN json_object('reason','no_eligible_workspace_user')
             ELSE json_object('userId',tp.user_id,'source',t.source_system) END,?
      FROM tasks t LEFT JOIN task_participants tp ON tp.task_id=t.id WHERE t.task_key=?`)
      .bind(actor, c.get('requestId') ?? crypto.randomUUID(), key),
  ];
}
