import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { app } from '../../src/app';
import { signSession } from '../../src/auth/session';
import type { Env } from '../../src/env';
import { MCP_GATEWAY_HEADER } from '../../src/mcp/auth';
import type { SqlDatabase } from '../../src/platform/ports';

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
  describe.skipIf(!legacy)(`application on ${label}`, () => {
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
    }, 120_000);
    afterAll(async () => {
      await backend?.dispose();
    });

    it('round-trips independent planning, audits edits, and supports legacy date clears', async () => {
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
    }, 30_000);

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
    }, 30_000);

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
    }, 30_000);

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
        result: { structuredContent: { tasks: expected.slice(0, 3), count: 3 } },
      });
      expect(agentReads).toBe(1);
      expect(batchSizes).toEqual([3]);
    }, 30_000);

    it('archives, restores and bulk edits with versions, history, audit, and per-task access', async () => {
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
    }, 30_000);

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
