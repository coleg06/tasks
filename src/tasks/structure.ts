import { generateKeyBetween } from 'fractional-indexing';
import type { Context } from 'hono';
import { z } from 'zod';
import type { TaskAppEnv } from '../app-env';
import { requireTasksSession } from '../identity/context';
import { agileConstraintError, agileSchemaAvailable } from '../persistence/agile-schema';
import { auditStatement } from '../persistence/d1-audit';
import { D1_PROJECT_ACCESS, D1_PROJECT_EDIT_ACCESS } from '../persistence/d1-task-backend';
import { placementsEnabled } from '../persistence/task-placements';
import type { SqlStatement } from '../platform/ports';
import { publishInvalidation } from '../realtime/api';
import { changePlacement } from './placements';

type AppContext = Context<TaskAppEnv>;
export async function relationships(
  c: AppContext,
  projectId: number,
  parentKey: string | null | undefined,
  sectionKey: string | null | undefined,
  taskId?: number,
) {
  let parentId: number | null = null;
  let sectionId: number | null = null;
  if (parentKey) {
    const parent = await c.env.DB.prepare(
      'SELECT id FROM tasks WHERE task_key = ? AND project_id = ? AND archived_at IS NULL',
    )
      .bind(parentKey, projectId)
      .first<{ id: number }>();
    if (!parent) return { error: 'invalid_parent' };
    parentId = parent.id;
    const chain = await c.env.DB.prepare(`WITH RECURSIVE a(id, parent_id, depth) AS (
      SELECT id, parent_task_id, 1 FROM tasks WHERE id = ?
      UNION ALL SELECT t.id, t.parent_task_id, a.depth + 1 FROM tasks t JOIN a ON t.id = a.parent_id WHERE a.depth <= 5
    ) SELECT id, depth FROM a`)
      .bind(parentId)
      .all<{ id: number; depth: number }>();
    const descendants = taskId
      ? await c.env.DB.prepare(`WITH RECURSIVE d(id, depth) AS (
      SELECT id, 0 FROM tasks WHERE id = ? UNION ALL SELECT t.id, d.depth + 1 FROM tasks t JOIN d ON t.parent_task_id = d.id WHERE d.depth <= 5
    ) SELECT MAX(depth) AS depth FROM d`)
          .bind(taskId)
          .first<{ depth: number }>()
      : null;
    if (
      chain.results.some((a) => a.id === taskId) ||
      chain.results.length + (descendants?.depth ?? 0) > 5
    )
      return { error: 'invalid_parent' };
  }
  if (sectionKey) {
    const section = await c.env.DB.prepare(
      'SELECT id FROM project_sections WHERE section_key = ? AND project_id = ? AND archived_at IS NULL',
    )
      .bind(sectionKey, projectId)
      .first<{ id: number }>();
    if (!section) return { error: 'invalid_section' };
    sectionId = section.id;
  }
  return { parentId, sectionId };
}

const sectionInput = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  beforeSectionKey: z.string().nullable().optional(),
  afterSectionKey: z.string().nullable().optional(),
  archived: z.boolean().optional(),
});
export async function projectSections(c: AppContext) {
  const identity = await requireTasksSession(c);
  if (!identity) return c.json({ error: 'unauthorized' }, 401);
  const projectKey = c.req.param('projectKey') ?? '';
  const read = c.req.method === 'GET';
  const project = await c.env.DB.prepare(
    `SELECT p.id FROM projects p WHERE p.project_key = ? AND p.archived_at IS NULL AND ${read ? D1_PROJECT_ACCESS : D1_PROJECT_EDIT_ACCESS}`,
  )
    .bind(projectKey, identity.user.id)
    .first<{ id: number }>();
  if (!project) return c.json({ error: 'not_found' }, 404);
  const rows = (
    await c.env.DB.prepare(
      'SELECT id, section_key AS key, name, sort_key AS sortKey FROM project_sections WHERE project_id = ? AND archived_at IS NULL ORDER BY sort_key, id',
    )
      .bind(project.id)
      .all<{ id: number; key: string; name: string; sortKey: string }>()
  ).results;
  if (read) return c.json({ sections: rows.map(({ id: _id, ...row }) => row) });
  const key = c.req.param('sectionKey');
  const current = rows.find((row) => row.key === key);
  if (key && !current) return c.json({ error: 'not_found' }, 404);
  const parsed = sectionInput.safeParse(
    c.req.method === 'DELETE' ? { archived: true } : await c.req.json().catch(() => null),
  );
  if (!parsed.success || (!key && !parsed.data.name))
    return c.json({ error: 'invalid_section' }, 400);
  const input = parsed.data;
  const beforeIndex = input.beforeSectionKey
    ? rows.findIndex((row) => row.key === input.beforeSectionKey && row.key !== key)
    : -1;
  const afterIndex = input.afterSectionKey
    ? rows.findIndex((row) => row.key === input.afterSectionKey && row.key !== key)
    : -1;
  if (
    (input.beforeSectionKey && beforeIndex < 0) ||
    (input.afterSectionKey && afterIndex < 0) ||
    (beforeIndex >= 0 && afterIndex >= beforeIndex)
  )
    return c.json({ error: 'invalid_order' }, 400);
  const siblings = rows.filter((row) => row.key !== key);
  const before = input.beforeSectionKey
    ? siblings.findIndex((row) => row.key === input.beforeSectionKey)
    : -1;
  const after = input.afterSectionKey
    ? siblings.findIndex((row) => row.key === input.afterSectionKey)
    : -1;
  const lower =
    after >= 0
      ? siblings[after]?.sortKey
      : before >= 0
        ? siblings[before - 1]?.sortKey
        : siblings.at(-1)?.sortKey;
  const upper =
    before >= 0 ? siblings[before]?.sortKey : after >= 0 ? siblings[after + 1]?.sortKey : null;
  const reordered = input.beforeSectionKey !== undefined || input.afterSectionKey !== undefined;
  const sort =
    reordered || !current ? generateKeyBetween(lower ?? null, upper ?? null) : current.sortKey;
  const sectionKey = key ?? crypto.randomUUID();
  const statement = current
    ? c.env.DB.prepare(
        "UPDATE project_sections SET name = ?, sort_key = ?, archived_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?",
      ).bind(
        input.name ?? current.name,
        sort,
        input.archived ? new Date().toISOString() : null,
        current.id,
      )
    : c.env.DB.prepare(
        'INSERT INTO project_sections(project_id,section_key,name,sort_key) VALUES(?,?,?,?)',
      ).bind(project.id, sectionKey, input.name, sort);
  await c.env.DB.batch([
    statement,
    auditStatement(c, identity.auditUserId, 'project', projectKey, 'project.section.updated', {
      sectionKey,
      ...input,
    }),
  ]);
  return c.json(
    { section: { key: sectionKey, name: input.name ?? current?.name, sortKey: sort } },
    current ? 200 : 201,
  );
}

const reorderInput = z.object({
  projectKey: z.string().trim().min(1).max(40).optional(),
  beforeTaskKey: z.string().nullable().optional(),
  afterTaskKey: z.string().nullable().optional(),
  sectionKey: z.string().nullable().optional(),
  sprintKey: z.string().trim().min(1).max(80).nullable().optional(),
  rankScope: z.enum(['section', 'backlog']).optional(),
});
export async function reorderTask(c: AppContext) {
  const identity = await requireTasksSession(c);
  if (!identity) return c.json({ error: 'unauthorized' }, 401);
  const key = c.req.param('taskKey') ?? '';
  const parsed = reorderInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_order' }, 400);
  const input = parsed.data;
  const isBacklogScope = input.sprintKey !== undefined || input.rankScope === 'backlog';
  if (input.projectKey && (!placementsEnabled(c.env) || isBacklogScope))
    return c.json({ error: 'invalid_order' }, 400);
  if (input.projectKey) {
    const match = c.req.header('If-Match');
    if (match && !/^"[1-9]\d*"$/.test(match)) return c.json({ error: 'invalid_if_match' }, 400);
    return changePlacement(
      c,
      identity,
      { ...input, action: 'move', projectKey: input.projectKey },
      match ? Number(match.slice(1, -1)) : undefined,
    );
  }
  const hasAgile = await agileSchemaAvailable(c.env.DB);
  if (isBacklogScope && !hasAgile) {
    return c.json(
      {
        error: 'agile_migration_required',
        message: 'Backlog and sprint ranking are unavailable until the database upgrade completes.',
      },
      503,
    );
  }
  const task = await c.env.DB.prepare(
    `SELECT t.id, p.project_key, t.project_id, t.section_id, t.parent_task_id, t.version${
      hasAgile
        ? ', t.issue_type, t.sprint_id, (SELECT sprint_key FROM sprints WHERE id = t.sprint_id) AS sprint_key'
        : ''
    }
     FROM tasks t JOIN projects p ON p.id=t.project_id
     WHERE t.task_key=? AND t.archived_at IS NULL AND p.archived_at IS NULL AND ${D1_PROJECT_EDIT_ACCESS}`,
  )
    .bind(key, identity.user.id)
    .first<{
      id: number;
      project_key: string;
      project_id: number;
      section_id: number | null;
      parent_task_id: number | null;
      version: number;
      issue_type?: string;
      sprint_id?: number | null;
      sprint_key?: string | null;
    }>();
  if (!task) return c.json({ error: 'not_found' }, 404);

  const ifMatch = c.req.header('If-Match');
  let expectedVersion = task.version;
  if (ifMatch) {
    const match = /^"([1-9][0-9]*)"$/.exec(ifMatch);
    if (!match?.[1]) return c.json({ error: 'invalid_if_match' }, 400);
    expectedVersion = Number(match[1]);
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion !== task.version) {
      return c.json({ error: 'version_conflict' }, 409);
    }
  }

  if (isBacklogScope) {
    let targetSprintId: number | null = task.sprint_id ?? null;
    let targetSprintKey: string | null = task.sprint_key ?? null;
    if (input.sprintKey !== undefined) {
      if (input.sprintKey === null) {
        targetSprintId = null;
        targetSprintKey = null;
      } else {
        if (task.issue_type === 'epic') return c.json({ error: 'epic_cannot_join_sprint' }, 400);
        if (task.parent_task_id !== null)
          return c.json({ error: 'subtask_cannot_join_sprint' }, 400);
        const sprint = await c.env.DB.prepare(
          `SELECT id, sprint_key FROM sprints
           WHERE project_id = ? AND sprint_key = ? AND state IN ('planned', 'active')`,
        )
          .bind(task.project_id, input.sprintKey)
          .first<{ id: number; sprint_key: string }>();
        if (!sprint) return c.json({ error: 'invalid_sprint' }, 400);
        targetSprintId = sprint.id;
        targetSprintKey = sprint.sprint_key;
      }
    }
    const maxRankRow = await c.env.DB.prepare(
      `SELECT backlog_rank FROM tasks
       WHERE project_id = ? AND sprint_id IS ? AND parent_task_id IS ? AND archived_at IS NULL
         AND backlog_rank IS NOT NULL
       ORDER BY backlog_rank DESC LIMIT 1`,
    )
      .bind(task.project_id, targetSprintId, task.parent_task_id)
      .first<{ backlog_rank: string }>();
    const statements: SqlStatement[] = [];
    let rank: string;
    try {
      if (!input.beforeTaskKey && !input.afterTaskKey) {
        rank = generateKeyBetween(maxRankRow?.backlog_rank ?? null, null);
      } else {
        const rows = (
          await c.env.DB.prepare(
            `SELECT id, task_key, backlog_rank FROM tasks
             WHERE project_id = ? AND sprint_id IS ? AND parent_task_id IS ? AND archived_at IS NULL AND id != ?
             ORDER BY backlog_rank IS NULL, backlog_rank, sort_key, seq
             LIMIT 500`,
          )
            .bind(task.project_id, targetSprintId, task.parent_task_id, task.id)
            .all<{ id: number; task_key: string; backlog_rank: string | null }>()
        ).results;
        const before = input.beforeTaskKey
          ? rows.findIndex((row) => row.task_key === input.beforeTaskKey)
          : -1;
        const after = input.afterTaskKey
          ? rows.findIndex((row) => row.task_key === input.afterTaskKey)
          : -1;
        if (
          (input.beforeTaskKey && before < 0) ||
          (input.afterTaskKey && after < 0) ||
          (before >= 0 && after >= before)
        ) {
          return c.json({ error: 'invalid_order' }, 400);
        }
        // Only assign ranks to unranked (pre-0034 / rolled-over) neighbors up to the drop slot,
        // strictly after the container's global max rank, guarded by `backlog_rank IS NULL`
        // so concurrent reorders on already-ranked rows are never overwritten.
        const maxNeededIndex = Math.max(
          before >= 0 ? before : -1,
          after >= 0 ? Math.min(after + 1, rows.length - 1) : -1,
        );
        let cursor: string | null = maxRankRow?.backlog_rank ?? null;
        for (let i = 0; i <= maxNeededIndex; i += 1) {
          const row = rows[i];
          if (!row || row.backlog_rank !== null) continue;
          cursor = generateKeyBetween(cursor, null);
          row.backlog_rank = cursor;
          statements.push(
            c.env.DB.prepare(
              'UPDATE tasks SET backlog_rank = ? WHERE id = ? AND backlog_rank IS NULL',
            ).bind(cursor, row.id),
          );
        }
        const upperIndex = before >= 0 ? before : after >= 0 ? after + 1 : -1;
        const lower =
          after >= 0
            ? rows[after]?.backlog_rank
            : before >= 0
              ? rows[before - 1]?.backlog_rank
              : (maxRankRow?.backlog_rank ?? null);
        const upper = upperIndex >= 0 ? (rows[upperIndex]?.backlog_rank ?? null) : null;
        if (lower && upper && lower >= upper && upperIndex >= 0) {
          // Break any concurrent tie by stepping ONLY the tied neighbor run cleanly between
          // `lower` and the first strictly greater rank, guarded by optimistic rank match.
          let ceilingIndex = upperIndex;
          while (ceilingIndex < rows.length) {
            const candidate = rows[ceilingIndex]?.backlog_rank;
            if (candidate && candidate > lower) break;
            ceilingIndex += 1;
          }
          const ceiling = rows[ceilingIndex]?.backlog_rank ?? null;
          rank = generateKeyBetween(lower, ceiling);
          let step = rank;
          for (let i = upperIndex; i < ceilingIndex; i += 1) {
            const tied = rows[i];
            if (!tied || tied.backlog_rank === null) continue;
            const prevRank = tied.backlog_rank;
            step = generateKeyBetween(step, ceiling);
            statements.push(
              c.env.DB.prepare(
                'UPDATE tasks SET backlog_rank = ? WHERE id = ? AND backlog_rank = ?',
              ).bind(step, tied.id, prevRank),
            );
          }
        } else {
          rank = generateKeyBetween(lower ?? null, upper ?? null);
        }
      }
    } catch {
      return c.json({ error: 'rank_conflict' }, 409);
    }
    const updateIndex = statements.length;
    statements.push(
      c.env.DB.prepare(
        `UPDATE tasks
         SET backlog_rank = ?, sprint_id = ?,
             issue_type = CASE WHEN issue_type = 'subtask' AND parent_task_id IS NULL THEN 'task' ELSE issue_type END,
             version = version + 1,
             updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
         WHERE id = ? AND version = ?`,
      ).bind(rank, targetSprintId, task.id, expectedVersion),
    );
    const sprintChanged = (task.sprint_id ?? null) !== targetSprintId;
    if (sprintChanged) {
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO task_events (task_id, actor_user_id, action, changes_json)
           SELECT ?, ?, 'updated', json_object('sprintKey', json_object('before', ?, 'after', ?))
           WHERE changes() = 1`,
        ).bind(task.id, identity.user.id, task.sprint_key ?? null, targetSprintKey),
      );
    }
    statements.push(
      auditStatement(
        c,
        identity.auditUserId,
        'task',
        key,
        'task.reordered',
        input,
        undefined,
        true,
      ),
    );
    let results: Awaited<ReturnType<typeof c.env.DB.batch>>;
    try {
      results = await c.env.DB.batch(statements);
    } catch (error) {
      const mapped = agileConstraintError(error);
      if (mapped) return c.json({ error: mapped.code }, mapped.status);
      throw error;
    }
    if (!results[updateIndex]?.meta.changes) return c.json({ error: 'version_conflict' }, 409);
    await publishInvalidation(c, 'task', key);
    return c.json({
      backlogRank: rank,
      sprintKey: targetSprintKey,
      version: expectedVersion + 1,
    });
  }

  if (placementsEnabled(c.env)) {
    return changePlacement(
      c,
      identity,
      { ...input, action: 'move', projectKey: task.project_key },
      expectedVersion,
    );
  }
  const relation = await relationships(c, task.project_id, null, input.sectionKey);
  if (relation.error) return c.json({ error: relation.error }, 400);
  const sectionId = input.sectionKey === undefined ? task.section_id : relation.sectionId;
  const rows = (
    await c.env.DB.prepare(
      `SELECT id,task_key,manual_sort_key FROM tasks WHERE project_id=? AND section_id IS ? AND parent_task_id IS ? AND archived_at IS NULL AND id != ? ORDER BY manual_sort_key IS NULL, manual_sort_key, sort_key, id`,
    )
      .bind(task.project_id, sectionId, task.parent_task_id, task.id)
      .all<{ id: number; task_key: string; manual_sort_key: string | null }>()
  ).results;
  const before = input.beforeTaskKey
    ? rows.findIndex((row) => row.task_key === input.beforeTaskKey)
    : -1;
  const after = input.afterTaskKey
    ? rows.findIndex((row) => row.task_key === input.afterTaskKey)
    : -1;
  if (
    (input.beforeTaskKey && before < 0) ||
    (input.afterTaskKey && after < 0) ||
    (before >= 0 && after >= before)
  )
    return c.json({ error: 'invalid_order' }, 400);
  const statements: SqlStatement[] = [];
  let previous: string | null = null;
  // Initialize the whole sibling group atomically, preserving its visible order.
  if (rows.some((row) => row.manual_sort_key === null)) {
    for (const row of rows) {
      row.manual_sort_key = generateKeyBetween(previous, null);
      previous = row.manual_sort_key;
      statements.push(
        c.env.DB.prepare('UPDATE tasks SET manual_sort_key=? WHERE id=?').bind(previous, row.id),
      );
    }
  }
  const lower =
    after >= 0
      ? rows[after]?.manual_sort_key
      : before >= 0
        ? rows[before - 1]?.manual_sort_key
        : rows.at(-1)?.manual_sort_key;
  const upper =
    before >= 0
      ? rows[before]?.manual_sort_key
      : after >= 0
        ? rows[after + 1]?.manual_sort_key
        : null;
  const sort = generateKeyBetween(lower ?? null, upper ?? null);
  const updateIndex = statements.length;
  statements.push(
    c.env.DB.prepare(
      "UPDATE tasks SET manual_sort_key=?,section_id=?,version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=? AND version=?",
    ).bind(sort, sectionId, task.id, expectedVersion),
  );
  statements.push(
    auditStatement(c, identity.auditUserId, 'task', key, 'task.reordered', input, undefined, true),
  );
  const results = await c.env.DB.batch(statements);
  if (!results[updateIndex]?.meta.changes) return c.json({ error: 'version_conflict' }, 409);
  await publishInvalidation(c, 'task', key);
  return c.json({ manualSortKey: sort, sectionKey: input.sectionKey });
}
