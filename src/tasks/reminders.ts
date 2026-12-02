import type { Hono } from 'hono';
import { z } from 'zod';
import type { Env } from '../env';
import { canReceiveTaskNotification } from '../notifications/email';
import { requireTasksSession, type TaskAppEnv } from './api';

export const reminderTime = `COALESCE(r.snoozed_until, CASE WHEN r.kind = 'before_due'
 THEN strftime('%Y-%m-%dT%H:%M:%fZ', t.due_date, '-' || r.offset_minutes || ' minutes') ELSE r.remind_at END)`;
export async function reminderAccess(env: Env, userId: number, taskKey: string) {
  const active = await env.DB.prepare("SELECT id FROM users WHERE id = ? AND status = 'active'")
    .bind(userId)
    .first();
  return Boolean(active) && canReceiveTaskNotification(env, userId, taskKey);
}
const schedule = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('absolute'), remindAt: z.iso.datetime({ offset: true }) }).strict(),
  z
    .object({ kind: z.literal('before_due'), offsetMinutes: z.number().int().min(0).max(525600) })
    .strict(),
]);
const patchSchema = z.union([
  schedule,
  z.object({ snooze: z.enum(['+15m', '+1h', 'tomorrow']) }).strict(),
  z.object({ dismiss: z.literal(true) }).strict(),
]);
export function snoozeUntil(value: string, now = new Date()) {
  return new Date(
    now.getTime() + (value === '+15m' ? 15 : value === '+1h' ? 60 : 1440) * 60000,
  ).toISOString();
}
export function registerReminderRoutes(app: Hono<TaskAppEnv>) {
  app.get('/api/account/reminders/due', async (c) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    const rows =
      await c.env.DB.prepare(`SELECT r.*, t.task_key, t.title, ${reminderTime} AS effective_at
      FROM task_reminders r JOIN tasks t ON t.id = r.task_id
      WHERE r.user_id = ? AND r.status IN ('pending','snoozed','delivered')
      AND julianday(${reminderTime}) <= julianday(?) ORDER BY effective_at LIMIT 100`)
        .bind(identity.user.id, new Date().toISOString())
        .all();
    const visible = [];
    for (const row of rows.results)
      if (await reminderAccess(c.env, identity.user.id, String(row.task_key))) visible.push(row);
    return c.json({ reminders: visible });
  });
  app.use('/api/tasks/:taskKey/reminders', async (c, next) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    if (!(await reminderAccess(c.env, identity.user.id, c.req.param('taskKey') ?? '')))
      return c.json({ error: 'not_found' }, 404);
    await next();
  });
  // Wildcard middleware also covers keyed mutations.
  app.use('/api/tasks/:taskKey/reminders/*', async (c, next) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    if (!(await reminderAccess(c.env, identity.user.id, c.req.param('taskKey') ?? '')))
      return c.json({ error: 'not_found' }, 404);
    await next();
  });
  app.get('/api/tasks/:taskKey/reminders', async (c) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    const rows =
      await c.env.DB.prepare(`SELECT r.*, ${reminderTime} AS effective_at FROM task_reminders r JOIN tasks t ON t.id = r.task_id
      WHERE t.task_key = ? AND r.user_id = ? AND r.status NOT IN ('dismissed','cancelled') ORDER BY effective_at`)
        .bind(c.req.param('taskKey'), identity.user.id)
        .all();
    return c.json({ reminders: rows.results });
  });
  app.post('/api/tasks/:taskKey/reminders', async (c) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    const parsed = schedule.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_reminder' }, 400);
    const task = await c.env.DB.prepare('SELECT id, due_date FROM tasks WHERE task_key = ?')
      .bind(c.req.param('taskKey'))
      .first<{ id: number; due_date: string | null }>();
    if (!task) return c.json({ error: 'not_found' }, 404);
    const data = parsed.data;
    if (data.kind === 'before_due' && !task.due_date)
      return c.json({ error: 'due_date_required' }, 400);
    const key = crypto.randomUUID();
    await c.env.DB.prepare(
      `INSERT INTO task_reminders (reminder_key, task_id, user_id, kind, remind_at, offset_minutes) VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        key,
        task.id,
        identity.user.id,
        data.kind,
        data.kind === 'absolute' ? new Date(data.remindAt).toISOString() : null,
        data.kind === 'before_due' ? data.offsetMinutes : null,
      )
      .run();
    return c.json({ reminderKey: key }, 201);
  });
  app.patch('/api/tasks/:taskKey/reminders/:reminderKey', async (c) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    const parsed = patchSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_reminder' }, 400);
    const data = parsed.data;
    if ('kind' in data && data.kind === 'before_due') {
      const task = await c.env.DB.prepare('SELECT due_date FROM tasks WHERE task_key = ?')
        .bind(c.req.param('taskKey'))
        .first<{ due_date: string | null }>();
      if (!task?.due_date) return c.json({ error: 'due_date_required' }, 400);
    }
    const now = new Date().toISOString();
    const update =
      'dismiss' in data
        ? "status = 'dismissed'"
        : 'snooze' in data
          ? "status = 'snoozed', snoozed_until = ?, delivered_at = NULL"
          : "kind = ?, remind_at = ?, offset_minutes = ?, status = 'pending', snoozed_until = NULL, delivered_at = NULL";
    const values =
      'dismiss' in data
        ? []
        : 'snooze' in data
          ? [snoozeUntil(data.snooze)]
          : [
              data.kind,
              data.kind === 'absolute' ? new Date(data.remindAt).toISOString() : null,
              data.kind === 'before_due' ? data.offsetMinutes : null,
            ];
    const row = await c.env.DB.prepare(
      `UPDATE task_reminders SET ${update}, updated_at = ? WHERE reminder_key = ? AND user_id = ? AND task_id = (SELECT id FROM tasks WHERE task_key = ?) RETURNING reminder_key`,
    )
      .bind(...values, now, c.req.param('reminderKey'), identity.user.id, c.req.param('taskKey'))
      .first();
    return row ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404);
  });
  app.delete('/api/tasks/:taskKey/reminders/:reminderKey', async (c) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    const row = await c.env.DB.prepare(
      'DELETE FROM task_reminders WHERE reminder_key = ? AND user_id = ? AND task_id = (SELECT id FROM tasks WHERE task_key = ?) RETURNING reminder_key',
    )
      .bind(c.req.param('reminderKey'), identity.user.id, c.req.param('taskKey'))
      .first();
    return row ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404);
  });
}
