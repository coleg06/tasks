import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { app } from '../../src/app';
import { signSession } from '../../src/auth/session';
import type { Env } from '../../src/env';
import { MCP_GATEWAY_HEADER } from '../../src/mcp/auth';
import * as notifications from '../../src/notifications/email';
import { D1TaskReadBackend } from '../../src/persistence/d1-task-backend';
import type { SqlDatabase } from '../../src/platform/ports';
import { D1_SLOW_MS, D1_SUITE, D1_TEST_MS } from '../support/time-budgets';

const legacy = tenantProfile.tasks.apiMode === 'legacy';
const ORIGIN = 'http://tasks.invalid';
const CSRF = 'c'.repeat(43);
const PORTAL_SECRET = 'p'.repeat(40);

export interface AppBackend {
  db: SqlDatabase;
  dispose(): Promise<void>;
}

/**
 * Runs the real Hono application (the same `app.fetch` the Worker and the container use) on a
 * given SQL backend. Regression coverage for the callers whose `meta.changes` checks used to
 * assume a direct row count: the optimistic-concurrency PATCH and the portal-support ingest.
 */
export function describeAppScenario(label: string, open: () => Promise<AppBackend>) {
  describe.skipIf(!legacy)(`application on ${label}`, D1_SUITE, () => {
    let backend: AppBackend;
    let env: Env;
    let cookie = '';
    const headers = (extra: Record<string, string> = {}) => ({
      'Content-Type': 'application/json',
      Cookie: cookie,
      Origin: ORIGIN,
      'X-CSRF-Token': CSRF,
      ...extra,
    });
    const call = (path: string, init: RequestInit = {}) =>
      app.request(`${ORIGIN}${path}`, init, env);

    beforeAll(async () => {
      backend = await open();
      env = {
        DB: backend.db,
        ASSETS: { fetch: async () => new Response('asset') },
        ENVIRONMENT: 'local',
        RELEASE_SHA: 'scenario',
        SESSION_SECRET: 'scenario-session-secret-0123456789abcdef0123456789',
        PORTAL_SUPPORT_INGEST_SECRET: PORTAL_SECRET,
      } as unknown as Env;
      const email = tenantProfile.identity.initialAdminEmail || 'admin@example.org';
      await env.DB.prepare('INSERT INTO users (email, first_name) VALUES (?, ?)')
        .bind(email, 'Admin')
        .run();
      const user = await env.DB.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE')
        .bind(email)
        .first<{ id: number }>();
      await env.DB.prepare(
        "INSERT OR IGNORE INTO user_permissions (user_id, permission_key) VALUES (?, 'platform.admin')",
      )
        .bind(user?.id)
        .run();
      await env.DB.prepare(
        "INSERT INTO workspace_members (workspace_id, user_id, role) SELECT id, ?, 'owner' FROM workspaces",
      )
        .bind(user?.id)
        .run();
      const keys = (
        await env.DB.prepare('SELECT key FROM permissions ORDER BY key').all<{ key: string }>()
      ).results.map((row) => row.key);
      const token = await signSession(env, { id: Number(user?.id), email }, keys);
      const prefix = tenantProfile.security.cookiePrefix;
      cookie = `${prefix}_session=${token}; ${prefix}_csrf=${CSRF}`;
    }, D1_SLOW_MS);
    afterAll(async () => {
      await backend?.dispose();
    }, D1_TEST_MS);

    it('round-trips independent planning, audits edits, and supports legacy date clears', {
      timeout: D1_SLOW_MS,
    }, async () => {
      const input = {
        title: 'Planning contract',
        description: '',
        status: 'not_started',
        priority: null,
        effort: null,
        assigneeEmail: null,
        dueDate: '2027-03-14',
        dueTime: '02:30',
        dueTimezone: 'America/New_York',
        durationMinutes: 45,
        deadlineDate: '2027-03-10',
        projectKey: tenantProfile.defaultProjectKey,
        taskTypes: [],
      };
      const created = await call('/api/tasks', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(input),
      });
      expect(created.status).toBe(201);
      const { task } = (await created.json()) as { task: { key: string; version: number } };
      const update = (patch: unknown) =>
        call(`/api/tasks/${task.key}`, {
          method: 'PATCH',
          headers: headers(),
          body: JSON.stringify(patch),
        });
      const read = async () =>
        (await (await call(`/api/tasks/${task.key}`, { headers: headers() })).json()) as {
          task: Record<string, unknown>;
        };
      expect((await read()).task).toMatchObject({
        dueTime: '02:30',
        dueTimezone: 'America/New_York',
        durationMinutes: 45,
        deadlineDate: '2027-03-10',
      });
      for (const invalid of [
        { dueTimezone: 'Invalid/Zone' },
        { dueTime: '24:00' },
        { durationMinutes: 0 },
        { dueTimezone: null },
      ]) {
        expect((await update(invalid)).status).toBe(400);
      }
      expect((await update({ title: 'Legacy edit', dueDate: '2027-11-07' })).status).toBe(200);
      expect((await read()).task).toMatchObject({
        dueDate: '2027-11-07',
        dueTime: '02:30',
        deadlineDate: '2027-03-10',
      });
      expect((await update({ dueDate: null })).status).toBe(200);
      const detail = (await read()).task;
      expect(detail).toMatchObject({
        dueDate: null,
        dueTime: null,
        dueTimezone: null,
        durationMinutes: 45,
        deadlineDate: '2027-03-10',
      });
      expect(JSON.stringify(detail.activity)).toContain('dueTime');
      expect((await update({ deadlineDate: null, durationMinutes: null })).status).toBe(200);
      expect((await read()).task).toMatchObject({ deadlineDate: null, durationMinutes: null });
      expect((await update({ dueTime: '09:00', dueTimezone: 'UTC' })).status).toBe(400);
      const list = await call('/api/tasks?view=all', { headers: headers() });
      expect(JSON.stringify(await list.json())).toContain('deadlineDate');
      const badCreate = await call('/api/tasks', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ ...input, dueDate: null }),
      });
      expect(badCreate.status).toBe(400);
    });

    it('atomically advances recurring completions, rejects stale versions and supports permanent completion', async () => {
      const created = await call('/api/tasks', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          title: 'Recurring test',
          description: '',
          status: 'not_started',
          priority: null,
          effort: null,
          assigneeEmail: null,
          dueDate: '2024-01-31',
          dueTime: '02:30',
          dueTimezone: 'America/New_York',
          durationMinutes: 45,
          deadlineDate: '2024-01-15',
          projectKey: tenantProfile.defaultProjectKey,
          taskTypes: [],
          recurrence: { frequency: 'monthly', interval: 1, mode: 'scheduled' },
        }),
      });
      expect(created.status).toBe(201);
      const { task } = (await created.json()) as {
        task: { key: string; version: number; recurrence: unknown };
      };
      expect(task.recurrence).toBeTruthy();
      const complete = () =>
        call(`/api/tasks/${task.key}`, {
          method: 'PATCH',
          headers: headers({ 'If-Match': `"${task.version}"` }),
          body: JSON.stringify({ status: 'done' }),
        });
      const attempts = await Promise.all([complete(), complete()]);
      expect(attempts.map((response) => response.status).sort()).toEqual([200, 409]);
      const first = attempts.find((response) => response.status === 200);
      if (!first) throw new Error('No completion succeeded');
      const advanced = (await first.json()) as {
        task: {
          status: string;
          dueDate: string;
          recurrenceCount: number;
          completedAt: string | null;
        };
        activity?: unknown[];
      };
      expect(advanced.task).toMatchObject({
        status: 'not_started',
        dueDate: '2024-02-29',
        dueTime: '02:30',
        dueTimezone: 'America/New_York',
        durationMinutes: 45,
        deadlineDate: '2024-01-15',
        recurrenceCount: 1,
        completedAt: null,
      });
      expect((await complete()).status).toBe(409);
      const event = await env.DB.prepare(
        "SELECT changes_json FROM task_events WHERE task_id=(SELECT id FROM tasks WHERE task_key=?) AND action='recurrence_completed'",
      )
        .bind(task.key)
        .first<{ changes_json: string }>();
      expect(JSON.parse(event?.changes_json ?? '{}').occurrence.before).toBe('2024-01-31');
      const events = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM task_events WHERE task_id=(SELECT id FROM tasks WHERE task_key=?) AND action='recurrence_completed'",
      )
        .bind(task.key)
        .first<{ n: number }>();
      expect(events?.n).toBe(1);
      const second = await call(`/api/tasks/${task.key}`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({ status: 'done' }),
      });
      expect(((await second.json()) as { task: { dueDate: string } }).task.dueDate).toBe(
        '2024-03-31',
      );
      const stopped = await call(`/api/tasks/${task.key}`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({ status: 'done', stopRecurrence: true }),
      });
      expect(((await stopped.json()) as { task: unknown }).task).toMatchObject({
        status: 'done',
        recurrence: null,
      });
    });

    it('finishes the last occurrence at untilDate and leaves non-recurring completions unchanged', async () => {
      for (const recurrence of [
        null,
        { frequency: 'daily', interval: 1, mode: 'scheduled', untilDate: '2024-01-01' },
      ]) {
        const created = await call('/api/tasks', {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({
            title: 'Last occurrence',
            description: '',
            status: 'in_progress',
            priority: null,
            effort: null,
            assigneeEmail: null,
            dueDate: '2024-01-01',
            projectKey: tenantProfile.defaultProjectKey,
            taskTypes: [],
            recurrence,
          }),
        });
        expect(created.status).toBe(201);
        const { task } = (await created.json()) as { task: { key: string } };
        const response = await call(`/api/tasks/${task.key}`, {
          method: 'PATCH',
          headers: headers(),
          body: JSON.stringify({ status: 'done' }),
        });
        expect(response.status).toBe(200);
        const result = (await response.json()) as { task: { completedAt: string | null } };
        expect(result.task).toMatchObject({
          status: 'done',
          recurrence: null,
          recurrenceCount: recurrence ? 1 : 0,
          dueDate: '2024-01-01',
        });
        expect(result.task.completedAt).not.toBeNull();
      }
    });

    it('reports the release on the session bootstrap', async () => {
      const configured = { ...env, GOOGLE_CLIENT_ID: 'scenario', GOOGLE_CLIENT_SECRET: 'scenario' };
      const response = await app.request(
        `${ORIGIN}/api/bootstrap`,
        { headers: headers() },
        configured as Env,
      );
      expect(response.status).toBe(200);
      expect(((await response.json()) as { release?: string }).release).toBe('scenario');
    });

    it('searches the same ordered per-view union through one internal request and one SQL batch', async () => {
      const search = 'synthetic mcp union';
      for (const status of ['done', 'backlog', 'blocked', 'in_progress', 'not_started']) {
        const response = await call('/api/tasks', {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({
            title: `${search} ${status}`,
            description: '',
            status,
            priority: null,
            effort: null,
            assigneeEmail: null,
            dueDate: null,
            projectKey: tenantProfile.defaultProjectKey,
            taskTypes: [],
          }),
        });
        expect(response.status).toBe(201);
      }

      const token = 'synthetic-mcp-union-credential-at-least-32-characters';
      const gateway = 'synthetic-mcp-gateway-credential-at-least-32-characters';
      let agentReads = 0;
      const batchSizes: number[] = [];
      const mcpEnv = {
        ...env,
        DB: {
          prepare(query: string) {
            if (query.includes("principal_type = 'agent'")) agentReads++;
            return env.DB.prepare(query);
          },
          batch<T>(statements: Parameters<SqlDatabase['batch']>[0]) {
            batchSizes.push(statements.length);
            return env.DB.batch<T>(statements);
          },
        },
        TASKS_PUBLIC_ORIGIN: ORIGIN,
        TASKS_MCP_ENABLED: 'true',
        TASKS_MCP_GATEWAY_SECRET: gateway,
        TASKS_MCP_CREDENTIALS_JSON: JSON.stringify({
          version: 1,
          credentials: [
            {
              clientId: 'fixture-union',
              name: 'Fixture union',
              role: 'Agent',
              runtime: 'vitest',
              scope: 'read',
              token,
            },
          ],
        }),
      };
      const auth = { Authorization: `Bearer ${token}`, [MCP_GATEWAY_HEADER]: gateway };

      const direct = await Promise.all(
        ['open', 'backlog', 'completed'].map(async (view) => {
          const query = new URLSearchParams({
            view,
            q: search,
            project: tenantProfile.defaultProjectKey,
          });
          const response = await app.request(
            `${ORIGIN}/api/agent/v1/tasks?${query}`,
            { headers: auth },
            mcpEnv,
          );
          expect(response.status).toBe(200);
          return (await response.json()) as { tasks: Array<{ status: string }> };
        }),
      );
      const expected = direct.flatMap(({ tasks }) => tasks);
      expect(expected.map(({ status }) => status)).toEqual([
        'in_progress',
        'blocked',
        'backlog',
        'not_started',
        'done',
      ]);

      agentReads = 0;
      batchSizes.length = 0;
      const response = await app.request(
        `${ORIGIN}/mcp`,
        {
          method: 'POST',
          headers: {
            ...auth,
            Accept: 'application/json, text/event-stream',
            'Content-Type': 'application/json',
            Host: new URL(ORIGIN).host,
            'MCP-Protocol-Version': '2025-06-18',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'task_search',
              arguments: { query: search, project: tenantProfile.defaultProjectKey, limit: 3 },
            },
          }),
        },
        mcpEnv,
        { waitUntil() {}, passThroughOnException() {}, props: {} },
      );
      expect(response.status).toBe(200);
      const body = await response.text();
      const payload = response.headers.get('Content-Type')?.includes('text/event-stream')
        ? body
            .split('\n')
            .find((line) => line.startsWith('data: '))
            ?.slice(6)
        : body;
      expect(JSON.parse(payload ?? '{}')).toMatchObject({
        result: {
          structuredContent: {
            tasks: expected.slice(0, 3),
            count: 3,
            totalCount: 5,
            hasMore: true,
            nextOffset: 3,
          },
        },
      });
      expect(agentReads).toBe(1);
      expect(batchSizes).toEqual([3]);
    });

    it('archives, restores and bulk edits with versions, history, audit, and per-task access', {
      timeout: D1_SLOW_MS,
    }, async () => {
      const create = async (title: string) => {
        const response = await call('/api/tasks', {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({
            title,
            description: '',
            status: 'in_progress',
            priority: null,
            effort: null,
            assigneeEmail: null,
            dueDate: null,
            projectKey: tenantProfile.defaultProjectKey,
            taskTypes: [],
          }),
        });
        expect(response.status).toBe(201);
        return ((await response.json()) as { task: { key: string } }).task.key;
      };
      const key = await create('Archive and restore');
      const key2 = await create('Bulk field edits');
      const state = () =>
        env.DB.prepare(
          'SELECT archived_at, version, status, priority, due_date FROM tasks WHERE task_key = ?',
        )
          .bind(key)
          .first<{
            archived_at: string | null;
            version: number;
            status: string;
            priority: string | null;
            due_date: string | null;
          }>();
      const archive = (version: string) =>
        call(`/api/tasks/${key}`, { method: 'DELETE', headers: headers({ 'If-Match': version }) });
      expect((await archive('bad')).status).toBe(400);
      expect((await archive('"2"')).status).toBe(409);
      expect((await archive('"1"')).status).toBe(200);
      expect(await state()).toMatchObject({ archived_at: expect.any(String), version: 2 });
      expect((await call(`/api/tasks/${key}`, { headers: headers() })).status).toBe(404);
      expect((await archive('"2"')).status).toBe(200);
      expect((await state())?.version).toBe(2);
      expect(
        (
          await call(`/api/tasks/${key}/restore`, {
            method: 'POST',
            headers: headers({ 'If-Match': '"1"' }),
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await call(`/api/tasks/${key}/restore`, {
            method: 'POST',
            headers: headers({ 'If-Match': '"2"' }),
          })
        ).status,
      ).toBe(200);
      expect(await state()).toMatchObject({ archived_at: null, version: 3 });
      const history = await env.DB.prepare(
        "SELECT action FROM task_events WHERE task_id = (SELECT id FROM tasks WHERE task_key = ?) AND action IN ('archived', 'restored') ORDER BY id",
      )
        .bind(key)
        .all<{ action: string }>();
      expect(history.results.map((row) => row.action)).toEqual(['archived', 'restored']);
      const audit = await env.DB.prepare(
        "SELECT action FROM audit_events WHERE entity_key = ? AND action IN ('task.archived', 'task.restored') ORDER BY id",
      )
        .bind(key)
        .all<{ action: string }>();
      expect(audit.results.map((row) => row.action)).toEqual(['task.archived', 'task.restored']);
      const bulk = (taskKeys: string[], action: unknown, customHeaders = headers()) =>
        call('/api/tasks/bulk', {
          method: 'POST',
          headers: customHeaders,
          body: JSON.stringify({ taskKeys, action }),
        });
      expect((await bulk([], { kind: 'archive' })).status).toBe(400);
      expect((await bulk(Array(101).fill(key), { kind: 'archive' })).status).toBe(400);
      expect((await bulk([key], { kind: 'dueDate', dueDate: 'invalid' })).status).toBe(400);
      for (const action of [
        { kind: 'status', status: 'done' },
        { kind: 'priority', priority: 'high' },
        { kind: 'dueDate', dueDate: '2027-01-01' },
        { kind: 'project', projectKey: tenantProfile.defaultProjectKey },
        { kind: 'archive' },
        { kind: 'restore' },
      ]) {
        const response = await bulk([key, key2, key, 'missing-task'], action);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          updated: [key, key2],
          failed: [{ key: 'missing-task', error: 'forbidden' }],
        });
      }
      const guarded = await call('/api/tasks/bulk', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          taskKeys: [key, key2],
          action: { kind: 'priority', priority: 'low' },
          versions: {
            [key]: 1,
            [key2]: (
              await env.DB.prepare('SELECT version FROM tasks WHERE task_key = ?')
                .bind(key2)
                .first<{ version: number }>()
            )?.version,
          },
        }),
      });
      expect(await guarded.json()).toEqual({
        updated: [key2],
        failed: [{ key, error: 'version_conflict' }],
      });
      expect(await state()).toMatchObject({
        status: 'done',
        priority: 'high',
        due_date: '2027-01-01',
        archived_at: null,
      });
      await env.DB.prepare(
        "INSERT INTO users (email, first_name) VALUES ('archive-viewer@example.test', 'Viewer')",
      ).run();
      const viewer = await env.DB.prepare(
        "SELECT id FROM users WHERE email = 'archive-viewer@example.test'",
      ).first<{ id: number }>();
      await env.DB.prepare(
        "INSERT INTO user_permissions (user_id, permission_key) VALUES (?, 'tasks.view')",
      )
        .bind(viewer?.id)
        .run();
      await env.DB.prepare(
        "INSERT INTO workspace_members (workspace_id, user_id, role) SELECT id, ?, 'member' FROM workspaces",
      )
        .bind(viewer?.id)
        .run();
      const token = await signSession(
        env,
        { id: Number(viewer?.id), email: 'archive-viewer@example.test' },
        ['tasks.view'],
      );
      const prefix = tenantProfile.security.cookiePrefix;
      const viewerHeaders = {
        ...headers(),
        Cookie: `${prefix}_session=${token}; ${prefix}_csrf=${CSRF}`,
      };
      const before = await state();
      expect(
        (await call(`/api/tasks/${key}`, { method: 'DELETE', headers: viewerHeaders })).status,
      ).toBe(403);
      expect(
        (await call(`/api/tasks/${key}/restore`, { method: 'POST', headers: viewerHeaders }))
          .status,
      ).toBe(403);
      expect(await (await bulk([key, key2], { kind: 'archive' }, viewerHeaders)).json()).toEqual({
        updated: [],
        failed: [
          { key, error: 'forbidden' },
          { key: key2, error: 'forbidden' },
        ],
      });
      expect(await state()).toEqual(before);
    });

    it('commits a task PATCH instead of reporting a version conflict', async () => {
      const created = await call('/api/tasks', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          title: 'Concurrency regression',
          description: '',
          status: 'not_started',
          priority: null,
          effort: null,
          assigneeEmail: null,
          dueDate: null,
          projectKey: tenantProfile.defaultProjectKey,
          taskTypes: [],
        }),
      });
      expect(created.status).toBe(201);
      const { task } = (await created.json()) as { task: { key: string } };

      const patched = await call(`/api/tasks/${task.key}`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({ title: 'Concurrency regression (edited)' }),
      });
      expect(patched.status).toBe(200);
      const detail = (await patched.json()) as { task: { title: string; version?: number } };
      expect(detail.task.title).toBe('Concurrency regression (edited)');

      const stored = await env.DB.prepare('SELECT title, version FROM tasks WHERE task_key = ?')
        .bind(task.key)
        .first<{ title: string; version: number }>();
      expect(stored).toEqual({ title: 'Concurrency regression (edited)', version: 2 });
      const events = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM task_events WHERE action = 'updated' AND task_id = (SELECT id FROM tasks WHERE task_key = ?)",
      )
        .bind(task.key)
        .first<{ n: number }>();
      expect(events?.n).toBe(1);

      const stale = await call(`/api/tasks/${task.key}`, {
        method: 'PATCH',
        headers: headers({ 'If-Match': '"1"' }),
        body: JSON.stringify({ title: 'stale write' }),
      });
      expect(stale.status).toBe(409);
      const unchanged = await env.DB.prepare('SELECT title FROM tasks WHERE task_key = ?')
        .bind(task.key)
        .first<{ title: string }>();
      expect(unchanged?.title).toBe('Concurrency regression (edited)');

      const comment = await call(`/api/tasks/${task.key}/comments`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ body: 'a comment', mutationKey: `scenario-${task.key}` }),
      });
      expect([200, 201]).toContain(comment.status);
    });

    it('limits a participant to one conversation and revokes the grant immediately', {
      timeout: D1_SLOW_MS,
    }, async () => {
      const run = (sql: string, ...params: unknown[]) =>
        env.DB.prepare(sql)
          .bind(...params)
          .run();
      const email = 'participant@example.test';
      await run("INSERT INTO users(email,first_name) VALUES (?,'Participant')", email);
      const user = await env.DB.prepare('SELECT id,email FROM users WHERE email=?')
        .bind(email)
        .first<{ id: number; email: string }>();
      if (!user) throw new Error('Missing user');
      await run(
        "DELETE FROM user_permissions WHERE user_id=? AND permission_key='tasks.comment'",
        user.id,
      );
      await run(
        "INSERT INTO workspace_members(workspace_id,user_id,role) SELECT id,?,'member' FROM workspaces WHERE workspace_key=?",
        user.id,
        tenantProfile.workspaceKey,
      );
      await run(
        "INSERT INTO user_permissions(user_id,permission_key) VALUES (?,'tasks.view')",
        user.id,
      );
      await run(
        "INSERT INTO projects(workspace_id,project_key,name,visibility) SELECT id,'RESTRICTED','Restricted','private' FROM workspaces WHERE workspace_key=?",
        tenantProfile.workspaceKey,
      );
      const owner = tenantProfile.identity.initialAdminEmail || 'admin@example.org';
      for (const key of ['DISCUSSION', 'SIBLING'])
        await run(
          `INSERT INTO tasks(task_key,seq,title,sort_key,workspace_id,project_id,created_by_user_id,assignee_user_id)
        SELECT ?, (SELECT COALESCE(MAX(seq),0)+1 FROM tasks), ?, ?,p.workspace_id,p.id,u.id,u.id FROM projects p JOIN users u ON u.email=? WHERE p.project_key='RESTRICTED'`,
          key,
          key,
          key,
          owner,
        );
      await run(
        "UPDATE tasks SET parent_task_id=(SELECT id FROM tasks WHERE task_key='DISCUSSION'),issue_type='subtask' WHERE task_key='SIBLING'",
      );
      await run(`UPDATE tasks SET source_content_json='{"private":"import-only"}',
        source_metadata_json='{"taskTypes":["internal-only"]}' WHERE task_key='DISCUSSION'`);
      const prefix = tenantProfile.security.cookiePrefix;
      const participantCookie = `${prefix}_session=${await signSession(env, user, ['tasks.view'])}; ${prefix}_csrf=${CSRF}`;
      const pending: Promise<unknown>[] = [];
      const send = async (path: string, method = 'GET', body?: object, asOwner = false) => {
        const response = await app.request(
          ORIGIN + path,
          {
            method,
            headers: headers({ Cookie: asOwner ? cookie : participantCookie }),
            ...(body ? { body: JSON.stringify(body) } : {}),
          },
          env,
          {
            waitUntil(promise) {
              pending.push(promise);
            },
            passThroughOnException() {},
            props: {},
          },
        );
        await Promise.all(pending.splice(0));
        return response;
      };
      const path = '/api/tasks/DISCUSSION';
      const grant = `${path}/participants/${user.id}`;
      const edit = (method: string) => send(grant, method, undefined, true);
      expect((await send(path)).status).toBe(404);
      expect(
        await (await send(`${path}/participant-candidates`, 'GET', undefined, true)).text(),
      ).toContain(email);
      const candidates = (q: string) =>
        send(`${path}/participant-candidates?q=${encodeURIComponent(q)}`, 'GET', undefined, true);
      expect((await candidates(' p ')).status).toBe(400);
      expect(await (await candidates('IPANT@')).text()).toContain(email);
      expect(await (await candidates('%_')).json()).toEqual({ candidates: [] });
      await run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<51)
        INSERT INTO users(email,first_name) SELECT 'lookup'||i||'@example.test','Searchable' FROM n`);
      await run(
        `INSERT INTO workspace_members(workspace_id,user_id)
        SELECT w.id,u.id FROM workspaces w JOIN users u ON u.first_name='Searchable' WHERE w.workspace_key=?`,
        tenantProfile.workspaceKey,
      );
      await run(
        "INSERT INTO user_permissions(user_id,permission_key) SELECT id,'tasks.view' FROM users WHERE first_name='Searchable'",
      );
      const matches = (await (await candidates('ARCHAB')).json()) as { candidates: unknown[] };
      expect(matches.candidates).toHaveLength(50);
      expect((await edit('PUT')).status).toBe(204);
      expect((await edit('PUT')).status).toBe(204);
      const reader = new D1TaskReadBackend(env.DB);
      const access = {
        identity: {
          principal: { reference: `user:${user.id}`, name: 'Participant', kind: 'human', email },
          permissions: ['tasks.view'],
        },
      } as const;
      expect((await reader.resolveTaskReference('DISCUSSION', access)).outcome).toBe('resolved');
      expect((await reader.resolveProjectTaskReference('DISCUSSION', access)).outcome).toBe(
        'not-found',
      );
      expect(await (await send(path, 'GET', undefined, true)).text()).toContain('import-only');
      const detail = await (await send(path)).json();
      expect(detail).not.toHaveProperty('task.content');
      expect(JSON.stringify(detail)).not.toMatch(/import-only|internal-only/);
      expect(detail).toMatchObject({
        task: {
          canEdit: false,
          canComment: true,
          subtasks: [],
          participants: [{ email }],
          activity: [{ action: 'participant_added' }],
        },
      });
      expect(JSON.stringify(detail)).not.toContain('SIBLING');
      expect((await send('/api/tasks/SIBLING')).status).toBe(404);
      expect((await send('/api/tasks/SIBLING/comments', 'POST', { body: 'Denied' })).status).toBe(
        403,
      );
      expect(await (await send('/api/projects')).text()).not.toContain('RESTRICTED');
      expect(await (await send('/api/tasks?view=all')).text()).not.toContain('RESTRICTED');
      expect((await send(path, 'PATCH', { title: 'No' })).status).toBe(403);
      expect((await send(`${path}/attachments`, 'POST', {})).status).toBe(404);
      expect((await send(grant, 'PUT')).status).toBe(404);
      expect((await send(grant, 'DELETE')).status).toBe(404);
      expect((await send(`${path}/participant-candidates`)).status).toBe(404);
      const spy = vi.spyOn(notifications, 'sendUserNotification');
      try {
        for (const [body, asOwner] of [
          [`@${owner.split('@')[0]} first`, false],
          ['@participant second', true],
          ['third', true],
        ] as const) {
          expect((await send(`${path}/comments`, 'POST', { body }, asOwner)).status).toBe(201);
        }
        expect(spy.mock.calls.map(([, n]) => [n.kind, n.userId === user.id])).toEqual([
          ['mention', false],
          ['mention', true],
          ['comment', true],
        ]);
      } finally {
        spy.mockRestore();
      }
      expect(
        await notifications.canReceiveNotification(env, user.id, 'task', 'DISCUSSION', 'comment'),
      ).toBe(true);
      expect(
        await notifications.canReceiveNotification(env, user.id, 'task', 'DISCUSSION', 'mention'),
      ).toBe(true);
      expect(
        await notifications.canReceiveNotification(env, user.id, 'task', 'DISCUSSION', 'deadline'),
      ).toBe(false);
      const portable = '/api/task-service/v1/tasks/DISCUSSION?comments=true&history=true';
      const read = await send(portable);
      expect(read.status).toBe(200);
      const data = await read.text();
      expect(data).toContain('third');
      expect(data).not.toMatch(/SIBLING|import-only|internal-only/);
      const other = await env.DB.prepare(
        "SELECT id FROM task_comments WHERE body='third' AND author_user_id<>?",
      )
        .bind(user.id)
        .first<{ id: number }>();
      expect(other).toBeTruthy();
      await run(
        "INSERT INTO user_permissions(user_id,permission_key) VALUES (?,'tasks.comment')",
        user.id,
      );
      expect((await send(`${path}/comments/${other?.id}`, 'DELETE')).status).toBe(404);
      await run(
        "DELETE FROM user_permissions WHERE user_id=? AND permission_key='tasks.view'",
        user.id,
      );
      expect((await send(path)).ok).toBe(false);
      expect(
        await notifications.canReceiveNotification(env, user.id, 'task', 'DISCUSSION', 'comment'),
      ).toBe(false);
      await run(
        "INSERT INTO user_permissions(user_id,permission_key) VALUES (?,'tasks.view')",
        user.id,
      );
      expect((await edit('DELETE')).status).toBe(204);
      expect((await send(path)).status).toBe(404);
      expect((await send(portable)).status).toBe(404);
      expect((await send(`${path}/comments`, 'POST', { body: 'denied' })).ok).toBe(false);
      expect(
        await notifications.canReceiveNotification(env, user.id, 'task', 'DISCUSSION', 'mention'),
      ).toBe(false);
      expect(
        (
          await env.DB.prepare(
            "SELECT action FROM audit_events WHERE entity_key='DISCUSSION' ORDER BY id",
          ).all()
        ).results,
      ).toEqual([{ action: 'task.participant_added' }, { action: 'task.participant_removed' }]);
      await run(
        "INSERT INTO projects(workspace_id,project_key,name,visibility) SELECT id,'DESTINATION','Destination','private' FROM workspaces WHERE workspace_key=?",
        tenantProfile.workspaceKey,
      );
      const sibling = '/api/tasks/SIBLING';
      expect(
        (await send(`${sibling}/participants/${user.id}`, 'PUT', undefined, true)).status,
      ).toBe(204);
      expect((await send(sibling)).status).toBe(200);
      expect((await send(sibling, 'PATCH', { title: 'Still shared' }, true)).status).toBe(200);
      expect((await send(sibling)).status).toBe(200);
      expect(
        (
          await send(
            sibling,
            'PATCH',
            { projectKey: 'DESTINATION', parentTaskKey: null, issueType: 'task' },
            true,
          )
        ).status,
      ).toBe(200);
      expect((await send(sibling)).status).toBe(404);
      expect(
        await env.DB.prepare(
          "SELECT changes_json FROM audit_events WHERE entity_key='SIBLING' AND action='task.participant_removed'",
        ).first(),
      ).toEqual({
        changes_json: JSON.stringify({ userId: user.id, reason: 'project_changed' }),
      });
    });

    it.runIf(tenantProfile.capabilities.portalSupport)(
      'records a new portal support ticket once, with history and audit',
      async () => {
        const ticket = {
          ticket_id: 424242,
          subject: 'Projector will not start',
          description: 'Conference room projector',
          requester_email: 'requester@example.test',
          ticket_url: 'https://portal.example.org/support/424242',
        };
        const post = () =>
          call('/api/integrations/portal/support-tickets', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${PORTAL_SECRET}`,
            },
            body: JSON.stringify(ticket),
          });
        const first = await post();
        const firstBody = (await first.json()) as { created: boolean; task: { key: string } };
        expect(first.status).toBe(201);
        expect(firstBody.created).toBe(true);

        const count = async (sql: string) =>
          (await env.DB.prepare(sql).bind(firstBody.task.key).first<{ n: number }>())?.n;
        expect(
          await count(
            "SELECT COUNT(*) AS n FROM task_events WHERE action = 'created' AND task_id = (SELECT id FROM tasks WHERE task_key = ?)",
          ),
        ).toBe(1);
        expect(
          await count(
            "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'task.created' AND entity_key = ?",
          ),
        ).toBe(1);

        const replay = await post();
        const replayBody = (await replay.json()) as { created: boolean; task: { key: string } };
        expect(replay.status).toBe(200);
        expect(replayBody.created).toBe(false);
        expect(replayBody.task.key).toBe(firstBody.task.key);
        expect(
          await count(
            "SELECT COUNT(*) AS n FROM task_events WHERE action = 'created' AND task_id = (SELECT id FROM tasks WHERE task_key = ?)",
          ),
        ).toBe(1);
      },
    );
  });
}
