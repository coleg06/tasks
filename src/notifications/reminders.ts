import type { Env } from '../env';
import { reminderAccess, reminderTime } from '../tasks/reminders';
import { sendUserNotification, taskUrl } from './email';

/** At-most-once claims prevent overlapping schedulers from sending the same occurrence twice.
 * The in-app reminder remains visible until dismissed, even when email is disabled or fails.
 * A process crash after claim does not replay email; snoozing explicitly creates a new occurrence.
 */
export async function dispatchDueTaskReminders(env: Env, now = new Date()) {
  const ready = await env.DB.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'task_reminders'",
  ).first<{ ok: number }>();
  if (!ready?.ok) return { delivered: 0, cancelled: 0, failed: 0 };
  const timestamp = now.toISOString();
  const candidates =
    await env.DB.prepare(`SELECT r.id FROM task_reminders r JOIN tasks t ON t.id = r.task_id
    WHERE r.status IN ('pending','snoozed') AND julianday(${reminderTime}) <= julianday(?)
    ORDER BY ${reminderTime} LIMIT 100`)
      .bind(timestamp)
      .all<{ id: number }>();
  let delivered = 0;
  let cancelled = 0;
  let failed = 0;
  for (const candidate of candidates.results) {
    // Repeat the due predicate within the atomic claim so concurrent edits/snoozes win.
    const row =
      await env.DB.prepare(`UPDATE task_reminders SET status = 'delivered', delivered_at = ?, updated_at = ?
      WHERE id = ? AND status IN ('pending','snoozed') AND id IN (
        SELECT r.id FROM task_reminders r JOIN tasks t ON t.id = r.task_id WHERE julianday(${reminderTime}) <= julianday(?)
      ) RETURNING reminder_key, task_id, user_id, delivered_at`)
        .bind(timestamp, timestamp, candidate.id, timestamp)
        .first<{ reminder_key: string; task_id: number; user_id: number; delivered_at: string }>();
    if (!row) continue;
    const task = await env.DB.prepare('SELECT task_key, title FROM tasks WHERE id = ?')
      .bind(row.task_id)
      .first<{ task_key: string; title: string }>();
    if (!task || !(await reminderAccess(env, row.user_id, task.task_key))) {
      await env.DB.prepare(
        "UPDATE task_reminders SET status = 'cancelled' WHERE id = ? AND status = 'delivered' AND delivered_at = ?",
      )
        .bind(candidate.id, timestamp)
        .run();
      cancelled++;
      continue;
    }
    try {
      await sendUserNotification(env, {
        userId: row.user_id,
        kind: 'deadline',
        entityType: 'task',
        entityKey: task.task_key,
        dedupeKey: `reminder:${row.reminder_key}:${timestamp}`,
        subject: 'Task reminder',
        heading: 'Your task reminder',
        message: task.title,
        url: taskUrl(env, task.task_key),
      });
    } catch {
      // Do not log task titles, endpoints or recipient identities in scheduled error output.
      failed++;
    }
    delivered++;
  }
  return { delivered, cancelled, failed };
}
