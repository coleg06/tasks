import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Env } from '../../src/env';
import { dispatchDueTaskReminders } from '../../src/notifications/reminders';
import { D1_SLOW_MS, D1_TEST_MS } from '../support/time-budgets';
import { openWorkerdBindings, type WorkerdBindings } from './workerd-harness';

let bindings: WorkerdBindings;
beforeAll(async () => {
  bindings = await openWorkerdBindings();
}, D1_SLOW_MS);
afterAll(async () => {
  await bindings?.dispose();
}, D1_TEST_MS);
it('applies 0031 and atomically claims and cancels inaccessible reminders in real D1', {
  timeout: D1_TEST_MS,
}, async () => {
  const db = bindings.db;
  const user = await db
    .prepare("INSERT INTO users (email) VALUES ('d1-reminder@example.org') RETURNING id")
    .first<{ id: number }>();
  const project = await db
    .prepare('SELECT id, workspace_id FROM projects LIMIT 1')
    .first<{ id: number; workspace_id: number }>();
  if (!user || !project) throw new Error('Missing fixture');
  const task = await db
    .prepare(`INSERT INTO tasks (task_key, seq, title, sort_key, created_by_user_id, project_id, workspace_id)
    VALUES ('D1-REMINDER', (SELECT COALESCE(MAX(seq),0)+1 FROM tasks), 'Never sent', 'a0', ?, ?, ?) RETURNING id`)
    .bind(user.id, project.id, project.workspace_id)
    .first<{ id: number }>();
  if (!task) throw new Error('Missing task');
  await db
    .prepare(
      `INSERT INTO task_reminders (reminder_key, task_id, user_id, kind, remind_at) VALUES ('d1-reminder', ?, ?, 'absolute', '2026-01-01T00:00:00Z')`,
    )
    .bind(task.id, user.id)
    .run();
  const env = { DB: db, ENVIRONMENT: 'dev' } as Env;
  const outcomes = await Promise.all([
    dispatchDueTaskReminders(env, new Date('2026-12-01T12:00:00Z')),
    dispatchDueTaskReminders(env, new Date('2026-12-01T12:00:00Z')),
  ]);
  expect(outcomes.reduce((sum, outcome) => sum + outcome.cancelled, 0)).toBe(1);
  expect(
    await db
      .prepare("SELECT status FROM task_reminders WHERE reminder_key = 'd1-reminder'")
      .first(),
  ).toEqual({ status: 'cancelled' });
});
