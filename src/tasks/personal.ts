import type { Hono, MiddlewareHandler } from 'hono';
import { localCalendarDate } from '../../shared/recurrence';
import { readUserTimezone } from '../account/timezone';
import type { TaskAppEnv } from '../app-env';
import { sha256Hex } from '../mobile/assertion';
import { withMobileIdempotency } from '../mobile/idempotency';
import { placementsEnabled, taskProjectAccess } from '../persistence/task-placements';
import { taskMutationSchema } from '../shared/schemas';
import { createTaskFromInput, requireTasksSession } from './api';
import { activeTaskSql } from './views';

const input = taskMutationSchema
  .pick({ title: true, description: true, priority: true, dueDate: true })
  .partial({ description: true, priority: true, dueDate: true })
  .strict();

const personalKey: MiddlewareHandler<TaskAppEnv> = async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  const token = /^Bearer (tasks_api_[A-Za-z0-9_-]{43})$/i.exec(
    c.req.header('Authorization') ?? '',
  )?.[1];
  if (!token) return c.json({ error: 'unauthorized' }, 401);
  const owner = await c.env.DB.prepare(
    `SELECT u.id, u.email, u.status, k.id AS key_id, k.scope, k.expires_at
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
      expires_at: number;
    }>();
  if (!owner) return c.json({ error: 'unauthorized' }, 401);
  if (c.req.method === 'POST' && owner.scope !== 'read_write') {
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

/** Only these two routes accept personal API keys. No list or general mutation access. */
export function registerPersonalTaskRoutes(app: Hono<TaskAppEnv>) {
  app.get('/api/personal/v1/tasks/count', personalKey, async (c) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    const query = new URL(c.req.url).searchParams;
    if (query.size && (query.size !== 1 || query.get('due') !== 'through_today')) {
      return c.json({ error: 'invalid_filter' }, 400);
    }
    const userId = identity.user.id;
    const today = query.has('due')
      ? localCalendarDate(new Date(), (await readUserTimezone(c.env.DB, userId)).timezone)
      : null;
    // The same project grants as the Mine view, without its list limit or duplicate placements.
    const result = await c.env.DB.prepare(
      `SELECT COUNT(*) AS count FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE t.assignee_user_id = ? AND t.archived_at IS NULL AND p.archived_at IS NULL
         AND ${activeTaskSql} ${today ? 'AND t.due_date <= ?' : ''}
         AND ${taskProjectAccess(placementsEnabled(c.env))}`,
    )
      .bind(userId, ...(today ? [today] : []), userId)
      .first<{ count: number }>();
    return c.json({ count: result?.count ?? 0 });
  });

  app.post('/api/personal/v1/tasks', personalKey, async (c) => {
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
