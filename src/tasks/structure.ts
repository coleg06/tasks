import { generateKeyBetween } from 'fractional-indexing';
import type { Context } from 'hono';
import { z } from 'zod';
import type { TaskAppEnv } from '../app-env';
import { requireTasksSession } from '../identity/context';
import { auditStatement } from '../persistence/d1-audit';
import { D1_PROJECT_ACCESS, D1_PROJECT_EDIT_ACCESS } from '../persistence/d1-task-backend';
import type { SqlStatement } from '../platform/ports';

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
  beforeTaskKey: z.string().nullable().optional(),
  afterTaskKey: z.string().nullable().optional(),
  sectionKey: z.string().nullable().optional(),
});
export async function reorderTask(c: AppContext) {
  const identity = await requireTasksSession(c);
  if (!identity) return c.json({ error: 'unauthorized' }, 401);
  const key = c.req.param('taskKey') ?? '';
  const task = await c.env.DB.prepare(
    `SELECT t.id,t.project_id,t.section_id,t.parent_task_id FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.task_key=? AND t.archived_at IS NULL AND p.archived_at IS NULL AND ${D1_PROJECT_EDIT_ACCESS}`,
  )
    .bind(key, identity.user.id)
    .first<{
      id: number;
      project_id: number;
      section_id: number | null;
      parent_task_id: number | null;
    }>();
  if (!task) return c.json({ error: 'not_found' }, 404);
  const parsed = reorderInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_order' }, 400);
  const input = parsed.data;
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
  statements.push(
    c.env.DB.prepare(
      "UPDATE tasks SET manual_sort_key=?,section_id=?,version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?",
    ).bind(sort, sectionId, task.id),
  );
  statements.push(auditStatement(c, identity.auditUserId, 'task', key, 'task.reordered', input));
  await c.env.DB.batch(statements);
  return c.json({ manualSortKey: sort, sectionKey: input.sectionKey });
}
