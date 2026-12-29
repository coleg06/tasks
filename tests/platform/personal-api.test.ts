import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addLocalDays, localDate } from '../../shared/local-date';
import { tenantProfile } from '../../shared/tenant-profile';
import { app } from '../../src/app';
import { signSession } from '../../src/auth/session';
import type { Env } from '../../src/env';
import { sha256Hex } from '../../src/mobile/assertion';
import { SqliteDatabase } from '../../src/platform/sqlite/driver';
import { readMigrations, runMigrations } from '../../src/platform/sqlite/migrate';
import { effectiveMigrationsDirectory } from '../support/migrations';
import { D1_SLOW_MS, D1_SUITE, D1_TEST_MS } from '../support/time-budgets';
import type { AppBackend } from './app-scenario';
import { openWorkerdBindings } from './workerd-harness';

const origin = 'https://tasks.invalid';
const account = '/api/account/api-keys';
const tasks = '/api/personal/v1/tasks';
const csrf = 'x'.repeat(43);
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

for (const backend of ['sqlite', 'd1']) {
  describe.skipIf(tenantProfile.tasks.apiMode !== 'legacy')(
    `personal API on ${backend}`,
    D1_SUITE,
    () => {
      let database: AppBackend;
      let env: Env;
      async function call(
        path: string,
        headers: Record<string, string>,
        body?: unknown,
        method = body ? 'POST' : 'GET',
      ) {
        const pending: Promise<unknown>[] = [];
        const result = await app.request(
          origin + path,
          {
            method,
            headers: { 'Content-Type': 'application/json', ...headers },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          },
          env,
          { waitUntil: (promise) => pending.push(promise), passThroughOnException() {}, props: {} },
        );
        await Promise.all(pending);
        return result;
      }
      async function user(name: string) {
        const email = `${name}@example.test`;
        const user = await env.DB.prepare('INSERT INTO users (email) VALUES (?) RETURNING id')
          .bind(email)
          .first<{ id: number }>();
        if (!user) throw new Error('Missing test user');
        const id = user.id;
        await env.DB.prepare(
          "INSERT INTO workspace_members (workspace_id,user_id,role) SELECT id, ?, 'member' FROM workspaces WHERE workspace_key = ?",
        )
          .bind(id, tenantProfile.workspaceKey)
          .run();
        const session = await signSession(env, { id, email }, []);
        const prefix = tenantProfile.security.cookiePrefix;
        const headers = {
          Cookie: `${prefix}_session=${session}; ${prefix}_csrf=${csrf}`,
          Origin: origin,
          'X-CSRF-Token': csrf,
        };
        const mint = async (scope = 'read_write') => {
          const response = await call(account, headers, { name: 'Daily counter', scope });
          expect(response.status).toBe(201);
          expect(response.headers.get('Cache-Control')).toContain('no-store');
          return (await response.json()) as { id: string; token: string };
        };
        return { id, headers, mint };
      }
      beforeAll(async () => {
        if (backend === 'd1') {
          database = await openWorkerdBindings();
        } else {
          const db = new SqliteDatabase(':memory:');
          runMigrations(db.raw, readMigrations(effectiveMigrationsDirectory()));
          database = { db, dispose: async () => db.close() };
        }
        env = {
          DB: database.db,
          ENVIRONMENT: 'local',
          RELEASE_SHA: 'personal-api',
          TASKS_PUBLIC_ORIGIN: origin,
          SESSION_SECRET: crypto.randomUUID(),
          TASKS_MCP_ENABLED: 'false',
        } as Env;
      }, D1_SLOW_MS);
      afterAll(async () => database?.dispose(), D1_TEST_MS);

      it('keeps key management in the browser and credentials scoped to one owner and two routes', async () => {
        const owner = await user('owner');
        const peer = await user('peer');
        expect((await call(account, {})).status).toBe(401);
        expect(
          (await call(account, { Cookie: owner.headers.Cookie }, { name: 'Denied' })).status,
        ).toBe(403);
        expect(
          (await call(account, owner.headers, { name: 'Denied', expiresInDays: 366 })).status,
        ).toBe(400);
        const key = await owner.mint('read');
        const auth = bearer(key.token);
        const hash = await sha256Hex(key.token);
        const stored = await env.DB.prepare('SELECT token_hash FROM personal_api_keys WHERE id = ?')
          .bind(key.id)
          .first<{ token_hash: string }>();
        expect(stored?.token_hash === hash).toBe(true);
        const listing = await (await call(account, owner.headers)).text();
        expect(listing.includes(hash) || listing.includes(key.token)).toBe(false);
        expect(JSON.parse(listing)).toMatchObject({
          usable: true,
          endpoint: origin + tasks,
          tokens: [{ id: key.id, scope: 'read' }],
        });
        expect(await (await call(account, peer.headers)).json()).toMatchObject({ tokens: [] });
        expect((await call(account, auth)).status).toBe(401);
        expect((await call('/api/tasks', auth)).status).toBe(401);
        expect((await call(tasks, auth, { title: 'Read only' })).status).toBe(403);
        expect((await call(`${tasks}/count`, owner.headers)).status).toBe(401);
        expect((await call(`${tasks}/count?due=tomorrow`, auth)).status).toBe(400);
        expect(
          (await call(`${tasks}/count?due=through_today&due=through_today`, auth)).status,
        ).toBe(400);
        expect((await call(`${account}/${key.id}`, peer.headers, undefined, 'DELETE')).status).toBe(
          204,
        );
        const count = await call(`${tasks}/count`, auth);
        expect(count.headers.get('Cache-Control')).toContain('no-store');
        expect(await count.json()).toEqual({ count: 0 });
        expect(
          (await call(`${account}/${key.id}`, owner.headers, undefined, 'DELETE')).status,
        ).toBe(204);
        expect((await call(`${tasks}/count`, auth)).status).toBe(401);
      });

      it('creates only in Personal, attributes changes to the owner and supports retry-safe creation', async () => {
        const owner = await user('writer');
        const other = await user('other');
        const key = await owner.mint();
        const auth = bearer(key.token);
        for (const invalid of [
          { title: '   ' },
          { title: 'Task', dueDate: '2028-02-30' },
          { title: 'Task', assigneeEmail: 'other@example.test' },
          { title: 'Task', projectKey: tenantProfile.defaultProjectKey },
        ])
          expect((await call(tasks, auth, invalid)).status).toBe(400);
        const body = { title: 'Private task', description: 'Check the calendar', priority: 'high' };
        const headers = { ...auth, 'Idempotency-Key': 'calendar-request' };
        const response = await call(tasks, headers, body);
        expect(response.status).toBe(201);
        const created = (await response.json()) as { key: string };
        expect(created).toEqual({ key: expect.any(String) });
        const replay = await call(tasks, headers, body);
        expect(replay.headers.get('X-Idempotent-Replay')).toBe('true');
        expect(await replay.json()).toEqual(created);
        expect((await call(tasks, headers, { title: 'Different' })).status).toBe(409);
        const record = await env.DB.prepare(
          `SELECT t.title, t.priority, t.status, t.assignee_user_id, t.created_by_user_id,
                p.project_type, p.personal_owner_user_id
         FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.task_key = ?`,
        )
          .bind(created.key)
          .first();
        expect(record).toEqual({
          title: body.title,
          priority: 'high',
          status: 'not_started',
          assignee_user_id: owner.id,
          created_by_user_id: owner.id,
          project_type: 'personal',
          personal_owner_user_id: owner.id,
        });
        const audit = await env.DB.prepare(
          "SELECT actor_user_id,changes_json FROM audit_events WHERE action = 'task.created' AND entity_key = ?",
        )
          .bind(created.key)
          .first<{ actor_user_id: number; changes_json: string }>();
        expect(audit?.actor_user_id).toBe(owner.id);
        expect(JSON.parse(audit?.changes_json ?? '{}').via).toEqual({
          kind: 'personal_api',
          id: key.id,
        });
        expect((await call(`/api/tasks/${created.key}`, owner.headers)).status).toBe(200);
        expect((await call(`/api/tasks/${created.key}`, other.headers)).status).toBe(404);
        expect(await (await call(`${tasks}/count`, { ...other.headers, ...auth })).json()).toEqual({
          count: 1,
        });
        expect(
          await (await call(`${tasks}/count`, bearer((await other.mint()).token))).json(),
        ).toEqual({ count: 0 });
      });

      it('counts unfinished visible assignments through the saved local day, without the 500-row list cap', async () => {
        const owner = await user('counter');
        const auth = bearer((await owner.mint()).token);
        const now = new Date();
        const timezone = now.getUTCHours() < 11 ? 'Pacific/Pago_Pago' : 'Pacific/Kiritimati';
        const today = localDate(now, timezone);
        expect(today).not.toBe(localDate(now));
        await env.DB.prepare('INSERT INTO user_preferences(user_id, timezone) VALUES (?,?)')
          .bind(owner.id, timezone)
          .run();
        for (const dueDate of [addLocalDays(today, -1), today, addLocalDays(today, 1), null]) {
          expect((await call(tasks, auth, { title: 'In calendar', dueDate })).status).toBe(201);
        }
        await env.DB.prepare(
          `INSERT INTO tasks(task_key,seq,title,sort_key,created_by_user_id,assignee_user_id,workspace_id,project_id,due_date,status,archived_at)
         SELECT 'fixture-' || i, 50000+i, 'Fixture', 'sort', ?, ?, p.workspace_id, p.id, ?,
              CASE WHEN i=1 THEN 'done' ELSE 'backlog' END, CASE WHEN i=2 THEN 'archived' ELSE NULL END
         FROM projects p CROSS JOIN (WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<503) SELECT i FROM n)
         WHERE p.personal_owner_user_id=?`,
        )
          .bind(owner.id, owner.id, today, owner.id)
          .run();
        await env.DB.prepare(
          `INSERT INTO tasks(task_key,seq,title,sort_key,created_by_user_id,assignee_user_id,workspace_id,project_id,due_date)
         SELECT 'shared-task', 60000, 'Shared', 'sort', ?, ?, p.workspace_id,p.id,?
         FROM projects p WHERE p.project_key=?`,
        )
          .bind(owner.id, owner.id, today, tenantProfile.defaultProjectKey)
          .run();
        const count = async (filter = '') => (await call(`${tasks}/count${filter}`, auth)).json();
        expect(await count()).toEqual({ count: 505 });
        expect(await count('?due=through_today')).toEqual({ count: 503 });
        await env.DB.prepare(
          "INSERT INTO user_permissions(user_id,permission_key) VALUES (?, 'tasks.view')",
        )
          .bind(owner.id)
          .run();
        expect(await count()).toEqual({ count: 506 });
        await env.DB.prepare("UPDATE projects SET archived_at='archived' WHERE project_key=?")
          .bind(tenantProfile.defaultProjectKey)
          .run();
        expect(await count()).toEqual({ count: 505 });
      });

      it('rechecks live permissions, expiry and permanent revocation on disable', async () => {
        const owner = await user('lifecycle');
        const key = await owner.mint();
        const count = () => call(`${tasks}/count`, bearer(key.token));
        await env.DB.prepare(
          "DELETE FROM user_permissions WHERE user_id=? AND permission_key='tasks.personal'",
        )
          .bind(owner.id)
          .run();
        expect((await count()).status).toBe(401);
        await env.DB.prepare(
          "INSERT INTO user_permissions(user_id,permission_key) VALUES (?, 'tasks.personal')",
        )
          .bind(owner.id)
          .run();
        expect((await count()).status).toBe(200);
        const expired = await owner.mint();
        await env.DB.prepare('UPDATE personal_api_keys SET expires_at=1 WHERE id=?')
          .bind(expired.id)
          .run();
        expect((await call(`${tasks}/count`, bearer(expired.token))).status).toBe(401);
        for (const status of ['disabled', 'active']) {
          await env.DB.prepare('UPDATE users SET status=? WHERE id=?').bind(status, owner.id).run();
          expect((await count()).status).toBe(401);
        }
      });
    },
  );
}
