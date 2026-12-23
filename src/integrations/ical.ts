import type { Hono } from 'hono';
import { generateCalendar } from '../../shared/ical';
import type { TaskAppEnv } from '../app-env';
import { requireTasksSession } from '../identity/context';
import { placementsEnabled, taskProjectAccess } from '../persistence/task-placements';

import { publicOrigin } from '../runtime/identity-config';
export async function hashSecret(value: string) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
    (x) => x.toString(16).padStart(2, '0'),
  ).join('');
}
export function registerCalendarRoutes(app: Hono<TaskAppEnv>) {
  app.get('/api/calendar/:token', async (c) => {
    const token = c.req.param('token');
    if (!/^[a-f0-9]{64}\.ics$/.test(token)) return c.notFound();
    const feed = await c.env.DB.prepare(
      `SELECT f.* FROM calendar_feeds f JOIN users u ON u.id=f.user_id WHERE f.token_hash=? AND f.revoked_at IS NULL AND u.status='active'`,
    )
      .bind(await hashSecret(token.slice(0, -4)))
      .first<{ id: number; user_id: number; scope: string; include_completed: number }>();
    if (!feed) return c.notFound();
    const { results } = await c.env.DB.prepare(
      `SELECT t.task_key AS key,t.title,t.due_date AS dueDate,t.status,t.priority FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.archived_at IS NULL AND p.archived_at IS NULL AND ${taskProjectAccess(placementsEnabled(c.env))} AND (? = 'all_accessible' OR t.assignee_user_id=?) AND (?=1 OR t.status!='done')`,
    )
      .bind(feed.user_id, feed.scope, feed.user_id, feed.include_completed)
      .all<{
        key: string;
        title: string;
        dueDate: string | null;
        status: string;
        priority: string | null;
      }>();
    await c.env.DB.prepare('UPDATE calendar_feeds SET last_accessed_at=? WHERE id=?')
      .bind(new Date().toISOString(), feed.id)
      .run();
    return c.body(generateCalendar(results, new URL(publicOrigin(c.env, c.req.url)).host), 200, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Cache-Control': 'private, no-store',
    });
  });
  app.on(['GET', 'POST', 'DELETE'], '/api/account/calendar-feeds', async (c) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    const userId = identity.user.id;
    c.header('Cache-Control', 'no-store');
    if (c.req.method === 'GET')
      return c.json({
        feeds: (
          await c.env.DB.prepare(
            'SELECT feed_key,scope,include_completed,revoked_at,last_accessed_at,created_at FROM calendar_feeds WHERE user_id=?',
          )
            .bind(userId)
            .all()
        ).results,
      });
    const body = await c.req.json();
    if (c.req.method === 'DELETE') {
      if (typeof body.key !== 'string') return c.json({ error: 'invalid_key' }, 400);
      await c.env.DB.prepare(
        'UPDATE calendar_feeds SET revoked_at=? WHERE feed_key=? AND user_id=?',
      )
        .bind(new Date().toISOString(), body.key, userId)
        .run();
      return c.json({ ok: true });
    }
    const scope = body.scope ?? 'mine';
    if (
      !['mine', 'all_accessible'].includes(scope) ||
      (body.includeCompleted !== undefined && typeof body.includeCompleted !== 'boolean')
    )
      return c.json({ error: 'invalid_feed' }, 400);
    const token = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
    const key = crypto.randomUUID();
    await c.env.DB.prepare(
      'INSERT INTO calendar_feeds (feed_key,user_id,token_hash,scope,include_completed) VALUES (?,?,?,?,?)',
    )
      .bind(key, userId, await hashSecret(token), scope, body.includeCompleted ? 1 : 0)
      .run();
    const url = new URL(`/api/calendar/${token}.ics`, publicOrigin(c.env, c.req.url));
    url.protocol = 'webcal:';
    return c.json({ key, url: url.href }, 201);
  });
}
