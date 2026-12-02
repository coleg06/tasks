import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { isPublicPushEndpoint, registerPushRoutes } from '../../src/account/push';
import type { TaskAppEnv } from '../../src/app-env';
import type { Env } from '../../src/env';
import * as identity from '../../src/identity/context';
import * as emailNotifications from '../../src/notifications/email';
import { dispatchDueTaskReminders } from '../../src/notifications/reminders';
import { SqliteDatabase } from '../../src/platform/sqlite/driver';
import { readMigrations, runMigrations } from '../../src/platform/sqlite/migrate';
import { registerReminderRoutes } from '../../src/tasks/reminders';
import { effectiveMigrationsDirectory } from '../support/migrations';

let db: SqliteDatabase;
let env: Env;
let app: Hono<TaskAppEnv>;
let userId: number;
let otherId: number;
let currentId: number;
const now = new Date('2026-12-01T12:00:00Z');
async function call(path: string, method = 'GET', body?: unknown) {
  return app.request(
    path,
    {
      method,
      ...(body
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    },
    env,
  );
}
async function add(kind = 'absolute') {
  return call(
    '/api/tasks/TEST/reminders',
    'POST',
    kind === 'absolute' ? { kind, remindAt: '2026-12-01T10:00:00Z' } : { kind, offsetMinutes: 30 },
  );
}
beforeEach(async () => {
  db = new SqliteDatabase(':memory:');
  runMigrations(db.raw, readMigrations(effectiveMigrationsDirectory()));
  env = {
    DB: db,
    ENVIRONMENT: 'dev',
    RELEASE_SHA: 'test',
    ASSETS: {
      fetch: async () => new Response('spa'),
      connect: () => {
        throw new Error('unused');
      },
    },
    EVENT_ASSETS: { put: async () => {}, get: async () => null, delete: async () => {} },
  } as Env;
  for (const email of ['reminder@example.org', 'other@example.org']) {
    db.raw.prepare('INSERT INTO users (email) VALUES (?)').run(email);
    const id = Number(db.raw.prepare('SELECT id FROM users WHERE email = ?').get(email)?.id);
    db.raw
      .prepare("INSERT INTO user_permissions (user_id, permission_key) VALUES (?, 'tasks.view')")
      .run(id);
    db.raw
      .prepare(
        "INSERT INTO workspace_members (workspace_id, user_id, role) SELECT id, ?, 'member' FROM workspaces WHERE workspace_key = ?",
      )
      .run(id, tenantProfile.workspaceKey);
  }
  userId = Number(
    db.raw.prepare("SELECT id FROM users WHERE email = 'reminder@example.org'").get()?.id,
  );
  otherId = Number(
    db.raw.prepare("SELECT id FROM users WHERE email = 'other@example.org'").get()?.id,
  );
  db.raw
    .prepare(
      "INSERT INTO projects (project_key, name, workspace_id, visibility) SELECT 'REMINDER', 'Private', id, 'private' FROM workspaces WHERE workspace_key = ?",
    )
    .run(tenantProfile.workspaceKey);
  db.raw
    .prepare(
      "INSERT INTO project_members (project_id, user_id, role) SELECT id, ?, 'viewer' FROM projects WHERE project_key = 'REMINDER'",
    )
    .run(userId);
  db.raw
    .prepare(
      "INSERT INTO tasks (task_key, seq, title, sort_key, created_by_user_id, project_id, due_date) SELECT 'TEST', 99001, 'Private title', 'a0', ?, id, '2026-12-01' FROM projects WHERE project_key = 'REMINDER'",
    )
    .run(userId);
  currentId = userId;
  vi.spyOn(identity, 'requireTasksSession').mockImplementation(
    async () =>
      ({ user: { id: currentId } }) as Awaited<ReturnType<typeof identity.requireTasksSession>>,
  );
  app = new Hono<TaskAppEnv>();
  registerReminderRoutes(app);
  registerPushRoutes(app);
});
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});
describe('personal reminders and subscription routes with real SQLite / D1 SQL port', () => {
  it('creates, lists, snoozes, dismisses and deletes only owned reminders', async () => {
    const response = await add();
    expect(response.status).toBe(201);
    const { reminderKey } = (await response.json()) as { reminderKey: string };
    const path = `/api/tasks/TEST/reminders/${reminderKey}`;
    expect((await call('/api/tasks/TEST/reminders')).status).toBe(200);
    expect((await call(path, 'PATCH', { snooze: '+15m' })).status).toBe(200);
    expect(db.raw.prepare('SELECT status FROM task_reminders').get()?.status).toBe('snoozed');
    expect((await call(path, 'PATCH', { dismiss: true })).status).toBe(200);
    expect((await call('/api/tasks/TEST/reminders')).status).toBe(200);
    currentId = otherId;
    expect((await call(path, 'DELETE')).status).toBe(404);
    db.raw
      .prepare(
        "INSERT INTO project_members (project_id, user_id, role) SELECT id, ?, 'viewer' FROM projects WHERE project_key = 'REMINDER'",
      )
      .run(otherId);
    expect((await call(path, 'PATCH', { dismiss: true })).status).toBe(404);
    expect(await (await call('/api/tasks/TEST/reminders')).json()).toEqual({ reminders: [] });
    currentId = userId;
    expect((await call(path, 'DELETE')).status).toBe(200);
  });
  it('hides due reminders and cancels dispatch after live project access is revoked', async () => {
    await add();
    expect(
      ((await (await call('/api/account/reminders/due')).json()) as { reminders: unknown[] })
        .reminders,
    ).toHaveLength(1);
    db.raw.prepare('DELETE FROM project_members WHERE user_id = ?').run(userId);
    expect(await (await call('/api/account/reminders/due')).json()).toEqual({ reminders: [] });
    expect(await dispatchDueTaskReminders(env, now)).toEqual({
      delivered: 0,
      cancelled: 1,
      failed: 0,
    });
    expect((await add()).status).toBe(404);
  });
  it('uses the existing email pipeline and records failures without replaying private data', async () => {
    const send = vi
      .spyOn(emailNotifications, 'sendUserNotification')
      .mockRejectedValue(new Error('gateway unavailable'));
    await add();
    expect(await dispatchDueTaskReminders(env, now)).toEqual({
      delivered: 1,
      cancelled: 0,
      failed: 1,
    });
    expect(send).toHaveBeenCalledWith(
      env,
      expect.objectContaining({
        userId,
        kind: 'deadline',
        entityType: 'task',
        entityKey: 'TEST',
        message: 'Private title',
      }),
    );
    await dispatchDueTaskReminders(env, now);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('claims once across concurrent dispatchers and leaves delivered reminders visible until dismissed', async () => {
    await add();
    const results = await Promise.all([
      dispatchDueTaskReminders(env, now),
      dispatchDueTaskReminders(env, now),
    ]);
    expect(results.reduce((sum, result) => sum + result.delivered, 0)).toBe(1);
    expect(db.raw.prepare('SELECT status, delivered_at FROM task_reminders').get()).toEqual({
      status: 'delivered',
      delivered_at: now.toISOString(),
    });
    expect(
      ((await (await call('/api/account/reminders/due')).json()) as { reminders: unknown[] })
        .reminders,
    ).toHaveLength(1);
  });
  it('resolves before-due reminders against current due dates and rejects invalid schedules', async () => {
    expect((await add('before_due')).status).toBe(201);
    db.raw.exec("UPDATE tasks SET due_date = '2027-01-01' WHERE task_key = 'TEST'");
    expect((await dispatchDueTaskReminders(env, now)).delivered).toBe(0);
    db.raw.exec("UPDATE tasks SET due_date = NULL WHERE task_key = 'TEST'");
    expect((await add('before_due')).status).toBe(400);
    expect(
      (await call('/api/tasks/TEST/reminders', 'POST', { kind: 'absolute', remindAt: 'bad' }))
        .status,
    ).toBe(400);
    expect(
      (await call('/api/tasks/TEST/reminders', 'POST', { kind: 'before_due', offsetMinutes: -1 }))
        .status,
    ).toBe(400);
  });
  it('rejects inactive users at dispatch and cascades reminder deletion', async () => {
    await add();
    db.raw.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(userId);
    expect((await dispatchDueTaskReminders(env, now)).cancelled).toBe(1);
    db.raw.exec("DELETE FROM tasks WHERE task_key = 'TEST'");
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM task_reminders').get()?.n).toBe(0);
  });
  it('registers idempotently, conceals secrets, scopes revocation and permits re-registration', async () => {
    const input = { channel: 'apns', endpoint: 'a'.repeat(64), deviceLabel: 'Phone' };
    expect((await call('/api/account/push-subscriptions', 'POST', input)).status).toBe(201);
    await call('/api/account/push-subscriptions', 'POST', input);
    const listing = (await (await call('/api/account/push-subscriptions')).json()) as {
      subscriptions: { subscription_key: string }[];
    };
    expect(listing.subscriptions).toHaveLength(1);
    expect(JSON.stringify(listing)).not.toContain(input.endpoint);
    const subscriptionKey = listing.subscriptions[0]?.subscription_key;
    currentId = otherId;
    expect(
      (await call('/api/account/push-subscriptions', 'DELETE', { subscriptionKey })).status,
    ).toBe(404);
    currentId = userId;
    expect(
      (await call('/api/account/push-subscriptions', 'DELETE', { subscriptionKey })).status,
    ).toBe(200);
    expect((await call('/api/account/push-subscriptions', 'POST', input)).status).toBe(201);
  });
  it.each([
    'http://push.example.org/a',
    'https://127.0.0.1/a',
    'https://2130706433/a',
    'https://[::1]/a',
    'https://[::ffff:127.0.0.1]/a',
    `https://${[10, 1, 2, 3].join('.')}/a`,
    `https://${[169, 254, 169, 254].join('.')}/a`,
    `https://${[192, 168, 1, 1].join('.')}/a`,
    'https://push.local/a',
    'https://localhost./a',
    'https://user:pass@push.example.org/a',
    'https://127.0.0.1.nip.io/a',
  ])('rejects unsafe endpoint %s', async (endpoint) => {
    expect(isPublicPushEndpoint(endpoint)).toBe(false);
    expect(
      (
        await call('/api/account/push-subscriptions', 'POST', {
          channel: 'web_push',
          endpoint,
          keys: { p256dh: 'a'.repeat(87), auth: 'a'.repeat(22) },
        })
      ).status,
    ).toBe(400);
  });
  it('accepts a public HTTPS push registration', async () => {
    expect(
      (
        await call('/api/account/push-subscriptions', 'POST', {
          channel: 'web_push',
          endpoint: 'https://push.example.org/token',
          keys: { p256dh: 'a'.repeat(87), auth: 'a'.repeat(22) },
        })
      ).status,
    ).toBe(201);
  });
});
