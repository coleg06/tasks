import type { Context, Hono, MiddlewareHandler } from 'hono';
import { localCalendarDate } from '../../shared/recurrence';
import { readUserTimezone } from '../account/timezone';
import type { TaskAppEnv } from '../app-env';
import { sha256Hex } from '../mobile/assertion';
import { withMobileIdempotency } from '../mobile/idempotency';
import { placementsEnabled, taskProjectAccess } from '../persistence/task-placements';
import { publicOrigin } from '../runtime/identity-config';
import { taskMutationSchema } from '../shared/schemas';
import { createTaskFromInput, requireTasksSession } from './api';
import { activeTaskSql } from './views';

const input = taskMutationSchema
  .pick({ title: true, description: true, priority: true, dueDate: true })
  .partial({ description: true, priority: true, dueDate: true })
  .strict();

type AppContext = Context<TaskAppEnv>;

async function keyOwner(c: AppContext) {
  const token = /^Bearer (tasks_api_[A-Za-z0-9_-]{43})$/i.exec(
    c.req.header('Authorization') ?? '',
  )?.[1];
  if (!token) return null;
  return c.env.DB.prepare(
    `SELECT u.id, u.email, u.status, k.id AS key_id, k.scope, k.read_tasks, k.expires_at
     FROM personal_api_keys k JOIN users u ON u.id = k.user_id
     WHERE k.token_hash = ? AND k.revoked_at IS NULL AND k.expires_at > ?
       AND u.status = 'active' AND u.principal_type = 'human'`,
  )
    .bind(await sha256Hex(token), Math.floor(Date.now() / 1000))
    .first<{
      id: number;
      email: string;
      status: string;
      key_id: string;
      scope: 'read' | 'read_write';
      read_tasks: number;
      expires_at: number;
    }>();
}

function personalKey(access: 'count' | 'list' | 'create'): MiddlewareHandler<TaskAppEnv> {
  return async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    const owner = await keyOwner(c);
    if (!owner) return c.json({ error: 'unauthorized' }, 401);
    if (access === 'list' && owner.read_tasks !== 1) {
      return c.json({ error: 'task_read_access_required' }, 403);
    }
    if (access === 'create' && owner.scope !== 'read_write') {
      return c.json({ error: 'credential_read_only' }, 403);
    }
    // The normal task permission check below resolves current grants from the database.
    c.set('taskIdentity', {
      session: { sub: String(owner.id), email: owner.email, exp: owner.expires_at, perms: [] },
      user: { id: owner.id, email: owner.email, status: owner.status },
      auditUserId: owner.id,
    });
    c.set('credentialOrigin', { kind: 'personal_api', id: owner.key_id });
    await next();
  };
}

function filters(c: AppContext, list = false) {
  const query = new URL(c.req.url).searchParams;
  const allowed = list ? ['due', 'limit', 'offset'] : ['due'];
  for (const key of query.keys()) {
    if (!allowed.includes(key) || query.getAll(key).length !== 1) return null;
  }
  if (query.has('due') && query.get('due') !== 'through_today') return null;
  const limit = query.get('limit') ?? '50';
  const offset = query.get('offset') ?? '0';
  if (
    !/^[1-9][0-9]{0,2}$/.test(limit) ||
    Number(limit) > 200 ||
    !/^(0|[1-9][0-9]*)$/.test(offset) ||
    !Number.isSafeInteger(Number(offset))
  )
    return null;
  return { due: query.has('due'), limit: Number(limit), offset: Number(offset) };
}

// Keep total, page and live count on the same visibility and local-date rules.
async function assignments(c: AppContext, userId: number, due: boolean) {
  const today = due
    ? localCalendarDate(new Date(), (await readUserTimezone(c.env.DB, userId)).timezone)
    : null;
  const from = `FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE t.assignee_user_id = ? AND t.archived_at IS NULL AND p.archived_at IS NULL
         AND ${activeTaskSql} ${today ? 'AND t.due_date <= ?' : ''}
         AND ${taskProjectAccess(placementsEnabled(c.env))}`;
  const values = [userId, ...(today ? [today] : []), userId];
  const count = c.env.DB.prepare(`SELECT COUNT(*) AS count ${from}`).bind(...values);
  return { from, values, count };
}

async function readCount(c: AppContext, userId: number, due: boolean) {
  const { count } = await assignments(c, userId, due);
  return (await count.first<{ count: number }>())?.count ?? 0;
}

export function registerPersonalTaskRoutes(app: Hono<TaskAppEnv>) {
  app.get('/api/personal/v1/tasks/count', personalKey('count'), async (c) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    const filter = filters(c);
    if (!filter) return c.json({ error: 'invalid_filter' }, 400);
    return c.json({ count: await readCount(c, identity.user.id, filter.due) });
  });

  app.get('/api/personal/v1/tasks/count/stream', personalKey('count'), async (c) => {
    const identity = await requireTasksSession(c);
    const keyId = c.get('credentialOrigin')?.id;
    if (!identity || !keyId) return c.json({ error: 'unauthorized' }, 401);
    const filter = filters(c);
    if (!filter) return c.json({ error: 'invalid_filter' }, 400);
    const hub = c.env.REALTIME_HUB;
    if (!hub?.subscribeCount) return c.json({ error: 'realtime_unavailable' }, 503);
    return hub.subscribeCount(c.req.raw, keyId, async () => {
      const current = await keyOwner(c);
      if (
        current?.id !== identity.user.id ||
        current.key_id !== keyId ||
        !(await requireTasksSession(c))
      )
        return null;
      return readCount(c, current.id, filter.due);
    });
  });

  app.get('/api/personal/v1/tasks', personalKey('list'), async (c) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    const filter = filters(c, true);
    if (!filter) return c.json({ error: 'invalid_filter' }, 400);
    const { from, values, count } = await assignments(c, identity.user.id, filter.due);
    const page = c.env.DB.prepare(
      `SELECT t.task_key AS key, t.title, t.description, t.status, t.priority, t.due_date AS dueDate
       ${from}
       ORDER BY t.due_date IS NULL, t.due_date,
         CASE t.priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
         t.id LIMIT ? OFFSET ?`,
    ).bind(...values, filter.limit, filter.offset);
    const [total, rows] = await c.env.DB.batch<Record<string, unknown>>([count, page]);
    const origin = publicOrigin(c.env, c.req.url);
    if (!total?.results[0] || !rows) throw new Error('Missing task page');
    const tasks = rows.results.map((row) => ({
      ...row,
      url: `${origin}/?task=${encodeURIComponent(String(row.key))}&view=open`,
    }));
    const size = Number(total.results[0].count);
    const next = filter.offset + tasks.length;
    return c.json({ count: size, tasks, nextOffset: next < size ? next : null });
  });

  app.post('/api/personal/v1/tasks', personalKey('create'), async (c) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    if (new URL(c.req.url).search) return c.json({ error: 'invalid_filter' }, 400);
    const create = async () => {
      const parsed = input.safeParse(await c.req.json());
      if (!parsed.success)
        return c.json({ error: 'invalid_task', issues: parsed.error.issues }, 400);
      const project = await c.env.DB.prepare(
        `SELECT project_key FROM projects
         WHERE project_type = 'personal' AND personal_owner_user_id = ? AND archived_at IS NULL`,
      )
        .bind(identity.user.id)
        .first<{ project_key: string }>();
      if (!project) return c.json({ error: 'personal_project_unavailable' }, 403);
      return createTaskFromInput(
        c,
        identity,
        {
          description: '',
          priority: null,
          dueDate: null,
          ...parsed.data,
          projectKey: project.project_key,
          assigneeEmail: null, // The canonical Personal project path assigns its owner.
          taskTypes: [],
          status: 'not_started',
          effort: null,
        },
        'receipt',
      );
    };
    return c.req.header('Idempotency-Key') === undefined
      ? create()
      : withMobileIdempotency(c, create, identity);
  });
}
