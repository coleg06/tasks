import type { Context } from 'hono';
import { z } from 'zod';
import { parseFilterQuery } from '../../shared/filter-query';
import { PROJECT_COLORS } from '../../shared/project-customization';
import type { TaskAppEnv } from '../app-env';
import { requireTasksSession } from '../identity/context';
import { auditStatement } from '../persistence/d1-audit';
import { D1_PROJECT_ACCESS } from '../persistence/d1-task-backend';
import { placementsEnabled } from '../persistence/task-placements';
import { publishInvalidation } from '../realtime/api';

type C = Context<TaskAppEnv>;
const color = z.enum(PROJECT_COLORS).nullable().optional();
const labelSchema = z.object({
  name: z.string().trim().min(1).max(60),
  slug: z
    .string()
    .regex(/^[a-z0-9_-]{1,60}$/)
    .optional(),
  color,
  workspaceKey: z.string().max(40),
  personal: z.boolean().default(false),
});
const filterSchema = z.object({
  name: z.string().trim().min(1).max(80),
  query: z.string().min(1).max(2048),
  color,
  isFavorite: z.boolean().optional(),
  sortOrder: z.number().int().min(-100000).max(100000).optional(),
});
export async function labelsApi(c: C) {
  const i = await requireTasksSession(c);
  if (!i) return c.json({ error: 'unauthorized' }, 401);
  const user = i.user.id;
  const id = Number(c.req.param('labelId'));
  if (c.req.method === 'GET') {
    const rows = await c.env.DB.prepare(
      `SELECT l.id,l.slug,l.name,l.color,l.owner_user_id AS ownerUserId,w.workspace_key AS workspaceKey FROM labels l JOIN workspaces w ON w.id=l.workspace_id JOIN workspace_members wm ON wm.workspace_id=l.workspace_id WHERE wm.user_id=? AND (l.owner_user_id IS NULL OR l.owner_user_id=?) ORDER BY l.name,l.id`,
    )
      .bind(user, user)
      .all();
    return c.json({ labels: rows.results });
  }
  if (c.req.method === 'POST') {
    const p = labelSchema.safeParse(await c.req.json());
    if (!p.success) return c.json({ error: 'invalid_label', issues: p.error.issues }, 400);
    const d = p.data;
    const w = await c.env.DB.prepare(
      'SELECT workspace_id AS id FROM workspace_members JOIN workspaces w ON w.id=workspace_id WHERE user_id=? AND w.workspace_key=?',
    )
      .bind(user, d.workspaceKey)
      .first<{ id: number }>();
    if (!w) return c.json({ error: 'forbidden' }, 403);
    if (!d.personal && !(await requireTasksSession(c, 'tasks.manage')))
      return c.json({ error: 'forbidden' }, 403);
    const slug =
      d.slug ??
      d.name
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-|-$/g, '');
    if (!slug) return c.json({ error: 'invalid_label_slug' }, 400);
    try {
      await c.env.DB.batch([
        c.env.DB.prepare(
          'INSERT INTO labels(workspace_id,owner_user_id,slug,name,color) VALUES(?,?,?,?,?)',
        ).bind(w.id, d.personal ? user : null, slug, d.name, d.color ?? null),
        auditStatement(c, i.auditUserId, 'system', slug, 'label.created', { personal: d.personal }),
      ]);
    } catch (e) {
      if (String(e).includes('UNIQUE')) return c.json({ error: 'label_exists' }, 409);
      throw e;
    }
    return c.json({ ok: true }, 201);
  }
  const row = await c.env.DB.prepare(
    `SELECT l.owner_user_id FROM labels l JOIN workspace_members wm ON wm.workspace_id=l.workspace_id WHERE l.id=? AND wm.user_id=? AND (l.owner_user_id IS NULL OR l.owner_user_id=?)`,
  )
    .bind(id, user, user)
    .first<{ owner_user_id: number | null }>();
  if (!row) return c.json({ error: 'not_found' }, 404);
  if (row.owner_user_id === null && !(await requireTasksSession(c, 'tasks.manage')))
    return c.json({ error: 'forbidden' }, 403);
  if (c.req.method === 'DELETE') {
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM labels WHERE id=?').bind(id),
      auditStatement(c, i.auditUserId, 'system', String(id), 'label.deleted', {}),
    ]);
    return c.body(null, 204);
  }
  const p = labelSchema
    .pick({ name: true, slug: true, color: true })
    .partial()
    .safeParse(await c.req.json());
  if (!p.success) return c.json({ error: 'invalid_label' }, 400);
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE labels SET name=COALESCE(?,name),slug=COALESCE(?,slug),color=CASE WHEN ? THEN ? ELSE color END,updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?`,
      ).bind(
        p.data.name ?? null,
        p.data.slug ?? null,
        p.data.color !== undefined ? 1 : 0,
        p.data.color ?? null,
        id,
      ),
      auditStatement(c, i.auditUserId, 'system', String(id), 'label.updated', p.data),
    ]);
  } catch (e) {
    if (String(e).includes('UNIQUE')) return c.json({ error: 'label_exists' }, 409);
    throw e;
  }
  return c.json({ ok: true });
}
export async function savedFiltersApi(c: C) {
  const i = await requireTasksSession(c);
  if (!i) return c.json({ error: 'unauthorized' }, 401);
  const user = i.user.id;
  const key = c.req.param('filterKey') ?? crypto.randomUUID();
  if (c.req.method === 'GET') {
    const r = await c.env.DB.prepare(
      'SELECT filter_key AS key,name,query,color,is_favorite AS isFavorite,sort_order AS sortOrder FROM saved_filters WHERE user_id=? ORDER BY sort_order,name',
    )
      .bind(user)
      .all();
    return c.json({ filters: r.results });
  }
  if (
    c.req.method !== 'POST' &&
    !(await c.env.DB.prepare('SELECT 1 FROM saved_filters WHERE filter_key=? AND user_id=?')
      .bind(key, user)
      .first())
  )
    return c.json({ error: 'not_found' }, 404);
  if (c.req.method === 'DELETE') {
    await c.env.DB.prepare('DELETE FROM saved_filters WHERE filter_key=? AND user_id=?')
      .bind(key, user)
      .run();
    return c.body(null, 204);
  }
  const p = (c.req.method === 'POST' ? filterSchema : filterSchema.partial()).safeParse(
    await c.req.json(),
  );
  if (!p.success) return c.json({ error: 'invalid_saved_filter', issues: p.error.issues }, 400);
  const d = p.data;
  if (d.query !== undefined) {
    try {
      parseFilterQuery(d.query);
    } catch (e) {
      return c.json({ error: 'invalid_filter_query', message: String(e) }, 400);
    }
  }
  if (c.req.method === 'POST') {
    await c.env.DB.prepare(
      'INSERT INTO saved_filters(user_id,filter_key,name,query,color,is_favorite,sort_order) VALUES(?,?,?,?,?,?,?)',
    )
      .bind(user, key, d.name, d.query, d.color ?? null, d.isFavorite ? 1 : 0, d.sortOrder ?? 0)
      .run();
    return c.json({ key }, 201);
  }
  await c.env.DB.prepare(
    `UPDATE saved_filters SET name=COALESCE(?,name),query=COALESCE(?,query),color=CASE WHEN ? THEN ? ELSE color END,is_favorite=COALESCE(?,is_favorite),sort_order=COALESCE(?,sort_order),updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE filter_key=? AND user_id=?`,
  )
    .bind(
      d.name ?? null,
      d.query ?? null,
      d.color !== undefined ? 1 : 0,
      d.color ?? null,
      d.isFavorite === undefined ? null : d.isFavorite ? 1 : 0,
      d.sortOrder ?? null,
      key,
      user,
    )
    .run();
  return c.json({ key });
}
export async function projectFavorite(c: C) {
  const i = await requireTasksSession(c);
  if (!i) return c.json({ error: 'unauthorized' }, 401);
  const p = await c.env.DB.prepare(
    `SELECT p.id FROM projects p WHERE p.project_key=? AND ${D1_PROJECT_ACCESS}`,
  )
    .bind(c.req.param('projectKey'), i.user.id)
    .first<{ id: number }>();
  if (!p) return c.json({ error: 'not_found' }, 404);
  const input = z.object({ favorite: z.boolean() }).safeParse(await c.req.json().catch(() => ({})));
  if (!input.success) return c.json({ error: 'favorite_required' }, 400);
  await c.env.DB.prepare(
    input.data.favorite
      ? 'INSERT OR IGNORE INTO user_project_favorites(user_id,project_id) VALUES(?,?)'
      : 'DELETE FROM user_project_favorites WHERE user_id=? AND project_id=?',
  )
    .bind(i.user.id, p.id)
    .run();
  return c.json({ isFavorite: input.data.favorite });
}
export async function projectArchive(c: C) {
  const i = await requireTasksSession(c, 'tasks.manage');
  if (!i) return c.json({ error: 'forbidden' }, 403);
  const input = z.object({ archived: z.boolean() }).safeParse(await c.req.json());
  if (!input.success) return c.json({ error: 'invalid_archive' }, 400);
  const p = await c.env.DB.prepare(
    `SELECT p.id FROM projects p WHERE p.project_key=? AND p.project_type='shared' AND ${D1_PROJECT_ACCESS}`,
  )
    .bind(c.req.param('projectKey'), i.user.id)
    .first<{ id: number }>();
  if (!p) return c.json({ error: 'not_found' }, 404);
  // Read the linked boards on the active side of the transition.
  const linked = placementsEnabled(c.env)
    ? [
        c.env.DB.prepare(`WITH affected AS (
    SELECT id FROM tasks WHERE project_id=?
    UNION SELECT task_id FROM active_task_placements WHERE project_id=?
  ) SELECT p.project_key FROM projects p WHERE p.id IN (
    SELECT project_id FROM tasks WHERE id IN (SELECT id FROM affected)
    UNION SELECT project_id FROM active_task_placements WHERE task_id IN (SELECT id FROM affected)
  ) AND p.id<>?`).bind(p.id, p.id, p.id),
      ]
    : [];
  const results = await c.env.DB.batch<{ project_key: string }>([
    ...(input.data.archived ? linked : []),
    c.env.DB.prepare(
      `UPDATE projects SET archived_at=CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%SZ','now') ELSE NULL END,updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?`,
    ).bind(input.data.archived ? 1 : 0, p.id),
    auditStatement(
      c,
      i.auditUserId,
      'project',
      c.req.param('projectKey') ?? '',
      'project.archived',
      input.data,
    ),
    ...(input.data.archived ? [] : linked),
  ]);
  if (linked.length) {
    for (const row of results[input.data.archived ? 0 : 2]?.results ?? [])
      await publishInvalidation(c, 'project', row.project_key);
    await publishInvalidation(c, 'project', c.req.param('projectKey') ?? '');
  }
  return c.json({ ok: true });
}

export async function archivedProjects(c: C) {
  const i = await requireTasksSession(c);
  if (!i) return c.json({ error: 'unauthorized' }, 401);
  const rows = await c.env.DB.prepare(
    `SELECT p.project_key AS key,p.name FROM projects p WHERE p.archived_at IS NOT NULL AND p.project_type='shared' AND ${D1_PROJECT_ACCESS} ORDER BY p.name`,
  )
    .bind(i.user.id)
    .all();
  return c.json({ projects: rows.results });
}
