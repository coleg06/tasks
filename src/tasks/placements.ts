import { generateKeyBetween } from 'fractional-indexing';
import type { Context } from 'hono';
import { z } from 'zod';
import type { TaskAppEnv, TaskIdentity } from '../app-env';
import { requireTasksSession } from '../identity/context';
import { withMobileIdempotency } from '../mobile/idempotency';
import { auditStatement } from '../persistence/d1-audit';
import {
  boardLocations,
  D1_PROJECT_EDIT_ACCESS,
  placementsEnabled,
} from '../persistence/task-placements';
import { publishInvalidation } from '../realtime/api';

const key = z.string().trim().min(1).max(80);
const schema = z.strictObject({
  action: z.enum(['add', 'move', 'remove']),
  projectKey: key.max(40),
  sectionKey: key.nullable().optional(),
  beforeTaskKey: key.nullable().optional(),
  afterTaskKey: key.nullable().optional(),
});

type AppContext = Context<TaskAppEnv>;
export async function managePlacement(c: AppContext) {
  if (!placementsEnabled(c.env)) return c.notFound();
  const identity = await requireTasksSession(c);
  if (!identity) return c.json({ error: 'unauthorized' }, 401);
  return withMobileIdempotency(
    c,
    async () => {
      const parsed = schema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'invalid_placement' }, 400);
      const match = c.req.header('If-Match');
      if (!match) return c.json({ error: 'if_match_required' }, 428);
      if (!/^"[1-9]\d*"$/.test(match) || !Number.isSafeInteger(Number(match.slice(1, -1))))
        return c.json({ error: 'invalid_if_match' }, 400);
      return changePlacement(c, identity, parsed.data, Number(match.slice(1, -1)));
    },
    identity,
  );
}

export async function changePlacement(
  c: AppContext,
  identity: TaskIdentity,
  input: z.infer<typeof schema>,
  expectedVersion?: number,
) {
  const db = c.env.DB;
  const taskKey = c.req.param('taskKey') ?? '';
  const { projectKey, action, beforeTaskKey, afterTaskKey } = input;
  const add = action === 'add';
  const remove = action === 'remove';
  if (
    remove &&
    (input.sectionKey !== undefined || beforeTaskKey !== undefined || afterTaskKey !== undefined)
  )
    return c.json({ error: 'invalid_placement' }, 400);
  // Recheck both project grants, location and revision inside the write batch.
  const authorized = `SELECT t.id,t.version,p.id AS project_id,p.id=h.id AS home,
    CASE WHEN p.id=h.id THEN t.section_id ELSE x.section_id END AS section_id,
    CASE WHEN p.id=h.id THEN t.parent_task_id END AS parent_id
    FROM tasks t JOIN projects h ON t.project_id=h.id JOIN projects p ON h.workspace_id=p.workspace_id
    JOIN workspaces w ON w.id=p.workspace_id
    LEFT JOIN task_placements x ON x.project_id=p.id AND x.task_id=t.id
    WHERE t.task_key=? AND p.project_key=? AND t.archived_at IS NULL AND h.archived_at IS NULL
    AND p.archived_at IS NULL AND w.archived_at IS NULL AND ${D1_PROJECT_EDIT_ACCESS}
    AND ${
      add
        ? `p.id<>h.id AND p.project_type='shared' AND h.project_type='shared' AND x.task_id IS NULL
       AND EXISTS(SELECT 1 FROM projects p WHERE p.id=h.id AND ${D1_PROJECT_EDIT_ACCESS})`
        : remove
          ? 'x.task_id IS NOT NULL'
          : '(x.task_id IS NOT NULL OR p.id=h.id)'
    }`;
  const args = [taskKey, projectKey, identity.user.id, ...(add ? [identity.user.id] : [])];
  const task = await db
    .prepare(authorized)
    .bind(...args)
    .first<{
      id: number;
      version: number;
      project_id: number;
      home: number;
      section_id: number | null;
      parent_id: number | null;
    }>();
  if (!task) return c.json({ error: 'not_found' }, 404);
  if (expectedVersion !== undefined && task.version !== expectedVersion)
    return c.json({ error: 'version_conflict' }, 409);
  const projectId = task.project_id;
  let sectionId = input.sectionKey === undefined ? task.section_id : null;
  if (input.sectionKey) {
    const section = await db
      .prepare(
        'SELECT id FROM project_sections WHERE project_id=? AND section_key=? AND archived_at IS NULL',
      )
      .bind(projectId, input.sectionKey)
      .first<{ id: number }>();
    if (!section) return c.json({ error: 'invalid_section' }, 400);
    sectionId = section.id;
  }
  const ranks: { id: number; home: number; rank: string; previous: string | null }[] = [];
  let rank: string | null = null;
  if (!remove) {
    const rows = (
      await db
        .prepare(`SELECT t.id,t.task_key,loc.home,loc.manual_sort_key AS rank
        FROM ${boardLocations('id')}
        WHERE t.id<>? AND t.archived_at IS NULL AND loc.section_id IS ? AND loc.parent_task_id IS ?
        ORDER BY rank IS NULL,rank,t.sort_key,t.id`)
        .bind(projectId, projectId, task.id, sectionId, task.parent_id)
        .all<{ id: number; task_key: string; home: number; rank: string | null }>()
    ).results;
    const before = rows.findIndex((x) => x.task_key === beforeTaskKey);
    const after = rows.findIndex((x) => x.task_key === afterTaskKey);
    if (
      (beforeTaskKey && before < 0) ||
      (afterTaskKey && after < 0) ||
      (before >= 0 && after >= before)
    )
      return c.json({ error: 'invalid_order' }, 400);
    const index = before >= 0 ? before : after >= 0 ? after + 1 : rows.length;
    try {
      let lower: string | null = null;
      for (const row of rows.slice(0, index)) {
        if (row.rank === null) {
          row.rank = generateKeyBetween(lower, null);
          ranks.push({ id: row.id, home: row.home, rank: row.rank, previous: null });
        }
        lower = row.rank;
      }
      // Preserve the first distinct successor when concurrent drops produced equal ranks.
      let end = index;
      while (lower !== null && rows[end]?.rank === lower) end++;
      const upper = rows[end]?.rank ?? null;
      rank = generateKeyBetween(lower, upper);
      let step = rank;
      for (const row of rows.slice(index, end)) {
        step = generateKeyBetween(step, upper);
        ranks.push({ id: row.id, home: row.home, rank: step, previous: row.rank });
      }
    } catch {
      return c.json({ error: 'rank_conflict' }, 409);
    }
  }
  const guard = `id=? AND version=? AND EXISTS(SELECT 1 FROM (${authorized}) WHERE id=? AND project_id=?) AND
    (? IS NULL OR EXISTS(SELECT 1 FROM project_sections WHERE id=? AND project_id=? AND archived_at IS NULL))`;
  const guardArgs = [
    task.id,
    task.version,
    ...args,
    task.id,
    projectId,
    sectionId,
    sectionId,
    projectId,
  ];
  const statements = [];
  // Batch rank initialization in two bounded statements regardless of board length.
  for (const home of [0, 1]) {
    const updates = ranks.filter((x) => x.home === home);
    if (!updates.length) continue;
    const table = home ? 'tasks' : 'task_placements';
    const id = home ? 'id' : 'task_id';
    statements.push(
      db
        .prepare(`WITH ranks AS (SELECT json_extract(value,'$.id') AS k,json_extract(value,'$.rank') AS v,json_extract(value,'$.previous') AS prior FROM json_each(?))
      UPDATE ${table} SET manual_sort_key=(SELECT v FROM ranks WHERE k=${table}.${id})
      WHERE project_id=? AND ${id} IN (SELECT k FROM ranks) AND manual_sort_key IS (SELECT prior FROM ranks WHERE k=${table}.${id}) AND EXISTS(SELECT 1 FROM tasks WHERE ${guard})`)
        .bind(JSON.stringify(updates), projectId, ...guardArgs),
    );
  }
  const index = statements.length;
  statements.push(
    db
      .prepare(`UPDATE tasks SET version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now')
    ${task.home ? ',section_id=?,manual_sort_key=?' : ''} WHERE ${guard}`)
      .bind(...(task.home ? [sectionId, rank] : []), ...guardArgs),
  );
  if (!task.home)
    statements.push(
      add
        ? db
            .prepare(
              'INSERT INTO task_placements(task_id,project_id,section_id,manual_sort_key) SELECT ?,?,?,? WHERE changes()=1',
            )
            .bind(task.id, projectId, sectionId, rank)
        : remove
          ? db
              .prepare(
                'DELETE FROM task_placements WHERE task_id=? AND project_id=? AND changes()=1',
              )
              .bind(task.id, projectId)
          : db
              .prepare(
                'UPDATE task_placements SET section_id=?,manual_sort_key=? WHERE task_id=? AND project_id=? AND changes()=1',
              )
              .bind(sectionId, rank, task.id, projectId),
    );
  const event = add ? 'placement_added' : remove ? 'placement_removed' : 'placement_moved';
  statements.push(
    db
      .prepare(
        "INSERT INTO task_events(task_id,actor_user_id,action,changes_json) SELECT ?,?,?,'{}' WHERE changes()=1",
      )
      .bind(task.id, identity.user.id, event),
    auditStatement(
      c,
      identity.auditUserId,
      'task',
      taskKey,
      `task.${event}`,
      { ...input, rank },
      undefined,
      true,
    ),
  );
  const results = await db.batch(statements);
  if (!results[index]?.meta.changes) return c.json({ error: 'version_conflict' }, 409);
  await publishInvalidation(c, 'task', taskKey);
  if (remove) await publishInvalidation(c, 'project', projectKey);
  return c.json({ version: task.version + 1, manualSortKey: rank, sectionKey: input.sectionKey });
}
