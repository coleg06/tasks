import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskAppEnv } from '../../src/app-env';
import type { Env } from '../../src/env';
import { hashSecret, registerCalendarRoutes } from '../../src/integrations/ical';
import { deliverTaskWebhooks, registerWebhookRoutes } from '../../src/integrations/webhooks';
import { SqliteDatabase } from '../../src/platform/sqlite/driver';
import { readMigrations, runMigrations } from '../../src/platform/sqlite/migrate';
import { effectiveMigrationsDirectory } from '../support/migrations';

vi.mock('../../src/identity/context', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireTasksSession: vi.fn(async () => ({ user: { id: 999 } })),
}));
describe('calendar feed bearer authorization', () => {
  let db: SqliteDatabase, app: Hono<TaskAppEnv>, env: Env;
  beforeEach(() => {
    db = new SqliteDatabase(':memory:');
    runMigrations(db.raw, readMigrations(effectiveMigrationsDirectory()));
    db.raw.exec(`INSERT INTO users (id,email) VALUES (999,'feed@example.org');
  INSERT INTO workspaces (id,workspace_key,name) VALUES (999,'feed','Feed');
  INSERT INTO workspace_members (workspace_id,user_id) VALUES (999,999);
  INSERT INTO user_permissions (user_id,permission_key) VALUES (999,'tasks.view');
  INSERT INTO projects (id,workspace_id,project_key,name,visibility) VALUES (999,999,'FEED','Feed','private');
  INSERT INTO project_members (project_id,user_id,role) VALUES (999,999,'viewer');
  INSERT INTO tasks (task_key,seq,title,sort_key,created_by_user_id,assignee_user_id,project_id,workspace_id,due_date) VALUES ('FEED-TASK',999,'Visible title','a',999,999,999,999,'2026-12-01');`);
    app = new Hono<TaskAppEnv>();
    registerCalendarRoutes(app);
    registerWebhookRoutes(app);
    env = {
      DB: db,
      TASKS_PUBLIC_ORIGIN: 'https://tasks.example.org',
      SESSION_SECRET: 'test-only-master-key',
    } as unknown as Env;
  });
  afterEach(() => db.close());
  async function create() {
    const res = await app.request(
      '/api/account/calendar-feeds',
      {
        method: 'POST',
        body: JSON.stringify({ scope: 'all_accessible' }),
        headers: { 'Content-Type': 'application/json' },
      },
      env,
    );
    expect(res.status).toBe(201);
    return (await res.json()) as { key: string; url: string };
  }
  it('returns the URL only once, stores its hash, and immediately revokes', async () => {
    const feed = await create(),
      url = new URL(feed.url);
    const token = url.pathname.split('/').pop()?.slice(0, -4) ?? '';
    expect(db.raw.prepare('SELECT token_hash FROM calendar_feeds').get()?.token_hash).toBe(
      await hashSecret(token),
    );
    const list = await app.request('/api/account/calendar-feeds', {}, env);
    expect(await list.text()).not.toContain(token);
    const response = await app.request(url.pathname, {}, env);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.text()).toContain('Visible title');
    await app.request(
      '/api/account/calendar-feeds',
      { method: 'DELETE', body: JSON.stringify({ key: feed.key }) },
      env,
    );
    expect((await app.request(url.pathname, {}, env)).status).toBe(404);
  });
  it('keeps webhook secrets out of listings, limits creation, and skips inaccessible tasks', async () => {
    for (let i = 0; i < 5; i++) {
      const response = await app.request(
        '/api/account/webhooks',
        { method: 'POST', body: JSON.stringify({ name: 'Receiver', url: 'https://example.org' }) },
        env,
      );
      expect(response.status).toBe(201);
      const { secret } = (await response.json()) as { secret: string };
      const listing = await (await app.request('/api/account/webhooks', {}, env)).text();
      expect(listing).not.toContain(secret);
      expect(listing).not.toContain('secret_hash');
    }
    expect(
      (
        await app.request(
          '/api/account/webhooks',
          {
            method: 'POST',
            body: JSON.stringify({ name: 'Receiver', url: 'https://example.org' }),
          },
          env,
        )
      ).status,
    ).toBe(409);
    db.raw.exec('DELETE FROM project_members WHERE user_id=999');
    const context = { env } as Parameters<typeof deliverTaskWebhooks>[0];
    await deliverTaskWebhooks(context, 'FEED-TASK', 'task.created');
    expect(
      db.raw
        .prepare('SELECT count(*) AS n FROM user_webhooks WHERE last_delivered_at IS NOT NULL')
        .get()?.n,
    ).toBe(0);
  });
  it('rechecks current membership and user status on every request', async () => {
    const path = new URL((await create()).url).pathname;
    db.raw.exec('DELETE FROM project_members WHERE user_id=999');
    expect(await (await app.request(path, {}, env)).text()).not.toContain('Visible title');
    db.raw.exec("UPDATE users SET status='disabled' WHERE id=999");
    expect((await app.request(path, {}, env)).status).toBe(404);
  });
});
