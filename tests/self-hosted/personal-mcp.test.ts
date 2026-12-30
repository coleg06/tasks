import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { pkceChallenge } from '../../src/auth/google';
import { signSession, verifySession } from '../../src/auth/session';
import { sha256Hex } from '../../src/mobile/assertion';
import { type RunningSelfHostedServer, startSelfHostedServer } from '../../src/self-hosted/server';
import { effectiveMigrationsDirectory } from '../support/migrations';

async function freePort() {
  return new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address() as { port: number };
      probe.close(() => resolve(address.port));
    });
  });
}

describe.skipIf(tenantProfile.tasks.apiMode !== 'legacy')(
  'personal tokens on the real application port',
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'personal-mcp-'));
    let server: RunningSelfHostedServer;
    let base: string;
    let userId: number;
    let cookie: string;
    let otherCookie: string;
    const csrf = 'csrf-personal-test-01234567890123456789';
    const account = (method = 'GET', body?: unknown, suffix = '', suppliedCookie = cookie) =>
      fetch(`${base}/api/account/mcp-tokens${suffix}`, {
        method,
        headers: {
          Cookie: suppliedCookie,
          Origin: base,
          'X-CSRF-Token': csrf,
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const direct = (token: string, method = 'GET') =>
      fetch(`${base}/api/agent/v1/tasks?view=mine`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'personal-denied-write',
        },
        ...(method === 'GET' ? {} : { body: JSON.stringify({ title: 'Denied' }) }),
      });
    async function mint(scope = 'read_write') {
      const response = await account('POST', { name: 'Laptop', scope });
      expect(response.status).toBe(201);
      return (await response.json()) as { id: string; token: string };
    }
    const nativeAccount = (method = 'GET', id = '', suppliedCookie = cookie) =>
      fetch(`${base}/api/account/native-sessions${id ? `/${id}` : ''}`, {
        method,
        headers: { Cookie: suppliedCookie, Origin: base, 'X-CSRF-Token': csrf },
      });
    async function nativeCode() {
      const verifier = 'v'.repeat(48);
      const body = new URLSearchParams({
        redirect_uri: 'tasksapp://auth/callback',
        state: 's'.repeat(43),
        code_challenge: await pkceChallenge(verifier),
        csrf,
      });
      const response = await fetch(`${base}/auth/native/authorize`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          Cookie: cookie,
          Origin: base,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
      });
      expect(response.status).toBe(303);
      const code = new URL(response.headers.get('Location') ?? '').searchParams.get('code');
      return { code, verifier };
    }
    const redeemNative = ({ code, verifier }: { code: string | null; verifier: string }) =>
      fetch(`${base}/api/native/v1/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          code_verifier: verifier,
          redirect_uri: 'tasksapp://auth/callback',
        }),
      });
    beforeAll(async () => {
      base = `http://127.0.0.1:${await freePort()}`;
      server = await startSelfHostedServer({
        ENVIRONMENT: 'local',
        RELEASE_SHA: 'fixture',
        SESSION_SECRET: 'personal-test-session-secret-01234567890123456789',
        GOOGLE_CLIENT_ID: 'fixture',
        GOOGLE_CLIENT_SECRET: 'fixture',
        TASKS_SITE_HOST: '127.0.0.1',
        TASKS_SITE_PORT: new URL(base).port,
        TASKS_PUBLIC_ORIGIN: base,
        TASKS_DATASTORE: 'sqlite',
        TASKS_SQLITE_PATH: join(directory, 'tasks.db'),
        TASKS_MIGRATIONS_DIR: effectiveMigrationsDirectory(),
        TASKS_SCHEDULER: 'disabled',
        TASKS_MCP_ENABLED: 'true',
        TASKS_NATIVE_ENABLED: 'true',
        TASKS_MCP_AUTH_MODE: 'token',
      });
      const db = server.env.DB;
      await db
        .prepare("INSERT INTO users (email, first_name) VALUES ('owner@example.test', 'Owner')")
        .run();
      userId =
        (
          await db
            .prepare("SELECT id FROM users WHERE email = 'owner@example.test'")
            .first<{ id: number }>()
        )?.id ?? 0;
      for (const permission of ['tasks.view', 'tasks.manage', 'tasks.comment']) {
        await db
          .prepare('INSERT OR IGNORE INTO user_permissions (user_id, permission_key) VALUES (?, ?)')
          .bind(userId, permission)
          .run();
      }
      await db
        .prepare(
          "INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role) SELECT id, ?, 'member' FROM workspaces",
        )
        .bind(userId)
        .run();
      const session = await signSession(
        server.env,
        { id: userId, email: 'owner@example.test' },
        [],
      );
      cookie = `${tenantProfile.security.cookiePrefix}_session=${session}; ${tenantProfile.security.cookiePrefix}_csrf=${csrf}`;
    });
    afterAll(async () => {
      await server?.close();
      rmSync(directory, { recursive: true, force: true });
    });

    it('requires browser auth and CSRF; stores only hashes and lists metadata', async () => {
      expect((await account('GET', undefined, '', '')).status).toBe(401);
      expect(
        (
          await fetch(`${base}/api/account/mcp-tokens`, {
            method: 'POST',
            headers: { Cookie: cookie },
            body: '{}',
          })
        ).status,
      ).toBe(403);
      expect((await account('POST', { name: 'Wrong scope', scope: 'read_tasks' })).status).toBe(
        400,
      );
      const minted = await mint();
      const row = await server.env.DB.prepare(
        'SELECT token_hash FROM personal_mcp_tokens WHERE id = ?',
      )
        .bind(minted.id)
        .first<{ token_hash: string }>();
      expect(row?.token_hash).toBe(await sha256Hex(minted.token));
      const listed = await (await account()).text();
      expect(listed).toContain(minted.id);
      expect(listed).not.toContain(minted.token);
      expect(listed).not.toContain(row?.token_hash);
      expect((await direct(minted.token)).status).toBe(200);
      await account('DELETE', undefined, `/${minted.id}`);
      expect((await direct(minted.token)).status).toBe(401);
    });

    it('serves a real MCP client as its owner and honors read scope on direct HTTP', async () => {
      const minted = await mint();
      const client = new Client({ name: 'personal-test', version: '1' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
          authProvider: { token: async () => minted.token },
        }),
      );
      try {
        const result = await client.callTool({
          name: 'task_create',
          arguments: { title: 'Personal owner', idempotencyKey: 'personal-owner-create' },
        });
        expect(result.isError).not.toBe(true);
        const value = result.structuredContent as { task: { key: string } };
        expect(value.task.key).toBeTruthy();
        const mine = await client.callTool({ name: 'task_list', arguments: { view: 'mine' } });
        expect(JSON.stringify(mine)).toContain(value.task.key);
        const saved = await client.callTool({
          name: 'saved_filter_create',
          arguments: { name: 'Owned', query: 'assigned:me & assigned:human & !assigned:agent' },
        });
        expect(saved.isError).not.toBe(true);
        const summary = await client.callTool({
          name: 'task_summary',
          arguments: { view: 'mine', savedFilter: 'Owned', filterQuery: 'search:Personal owner' },
        });
        expect(summary.structuredContent).toMatchObject({ total: 1 });
        const row = await server.env.DB.prepare(
          'SELECT assignee_user_id FROM tasks WHERE task_key = ?',
        )
          .bind(value.task.key)
          .first<{ assignee_user_id: number }>();
        expect(row?.assignee_user_id).toBe(userId);
        await account('DELETE', undefined, `/${minted.id}`);
        await expect(client.listTools()).rejects.toThrow();
      } finally {
        await client.close();
      }
      const reader = await mint('read');
      expect((await direct(reader.token)).status).toBe(200);
      expect((await direct(reader.token, 'POST')).status).toBe(403);
    });

    it('isolates owner lists and revocation; blocks impersonation', async () => {
      const db = server.env.DB;
      await db
        .prepare("INSERT INTO users (email, first_name) VALUES ('other@example.test', 'Other')")
        .run();
      const other = await db
        .prepare("SELECT id FROM users WHERE email = 'other@example.test'")
        .first<{ id: number }>();
      if (!other) throw new Error('missing other user');
      const session = await signSession(
        server.env,
        { id: other.id, email: 'other@example.test' },
        [],
      );
      otherCookie = `${tenantProfile.security.cookiePrefix}_session=${session}; ${tenantProfile.security.cookiePrefix}_csrf=${csrf}`;
      const minted = await mint();
      expect(await (await account('GET', undefined, '', otherCookie)).text()).not.toContain(
        minted.id,
      );
      expect((await account('DELETE', undefined, `/${minted.id}`, otherCookie)).status).toBe(204);
      expect((await direct(minted.token)).status).toBe(200);
      await db
        .prepare(
          "INSERT OR IGNORE INTO user_permissions (user_id, permission_key) VALUES (?, 'platform.admin')",
        )
        .bind(other.id)
        .run();
      const privateTask = await fetch(`${base}/api/agent/v1/tasks`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${minted.token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'private-owner-create',
        },
        body: JSON.stringify({
          title: 'Owner private',
          description: '',
          status: 'backlog',
          priority: null,
          effort: null,
          dueDate: null,
          assigneeEmail: 'owner@example.test',
          projectKey: `PERSONAL-${userId}`,
          taskTypes: [],
        }),
      });
      expect(privateTask.status).toBe(201);
      const privateValue = (await privateTask.json()) as { task: { key: string } };
      const otherTokenResponse = await account('POST', { name: 'Other client' }, '', otherCookie);
      const otherToken = (await otherTokenResponse.json()) as { token: string };
      const hidden = await fetch(`${base}/api/agent/v1/tasks/${privateValue.task.key}`, {
        headers: { Authorization: `Bearer ${otherToken.token}` },
      });
      expect(hidden.status).toBe(404);
      const visible = await fetch(`${base}/api/agent/v1/tasks/${privateValue.task.key}`, {
        headers: { Authorization: `Bearer ${minted.token}` },
      });
      expect(visible.status).toBe(200);
      const event = await db
        .prepare(
          'SELECT e.actor_user_id FROM task_events e JOIN tasks t ON t.id = e.task_id WHERE t.task_key = ?',
        )
        .bind(privateValue.task.key)
        .first<{ actor_user_id: number }>();
      expect(event?.actor_user_id).toBe(userId);
      const personalAudit = await db
        .prepare(
          "SELECT changes_json FROM audit_events WHERE action = 'task.created' AND entity_key = ?",
        )
        .bind(privateValue.task.key)
        .first<{ changes_json: string }>();
      expect(JSON.parse(personalAudit?.changes_json ?? '{}').via).toEqual({
        kind: 'personal_mcp',
        id: `personal:${minted.id}`,
      });

      // Simulate an impersonation session through the same durable session issuer used by admin.
      const impersonated = await signSession(
        server.env,
        { id: userId, email: 'owner@example.test' },
        [],
        { id: other.id, email: 'other@example.test' },
        await verifySession(server.env, session),
      );
      const impersonatedCookie = `${tenantProfile.security.cookiePrefix}_session=${impersonated}; ${tenantProfile.security.cookiePrefix}_csrf=${csrf}`;
      expect([403]).toContain(
        (await account('POST', { name: 'Denied' }, '', impersonatedCookie)).status,
      );
      expect((await nativeAccount('GET', '', impersonatedCookie)).status).toBe(403);
    });

    it('uses browser consent + single-use PKCE for native tokens and canonical task APIs', async () => {
      const discovery = await fetch(`${base}/api/native/v1/discovery`);
      expect(await discovery.json()).toMatchObject({
        version: 1,
        tokenEndpoint: '/api/native/v1/token',
      });
      const verifier = 'v'.repeat(48);
      const query = new URLSearchParams({
        redirect_uri: 'tasksapp://auth/callback',
        state: 's'.repeat(43),
        code_challenge: await pkceChallenge(verifier),
      });
      const consent = await fetch(`${base}/auth/native/authorize?${query}`, {
        headers: { Cookie: cookie },
      });
      expect(consent.status).toBe(200);
      expect(await consent.text()).toContain('Connect app');
      const authorize = (csrfValue: string) =>
        fetch(`${base}/auth/native/authorize`, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            Cookie: cookie,
            Origin: base,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ ...Object.fromEntries(query), csrf: csrfValue }),
        });
      expect((await authorize('bad')).status).toBe(403);
      const authorized = await authorize(csrf);
      expect(authorized.status).toBe(303);
      const callback = new URL(authorized.headers.get('Location') ?? '');
      expect(callback.searchParams.get('state')).toBe('s'.repeat(43));
      const code = callback.searchParams.get('code');
      const redeem = (proof: string) =>
        fetch(`${base}/api/native/v1/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code,
            code_verifier: proof,
            redirect_uri: 'tasksapp://auth/callback',
          }),
        });
      expect((await redeem('w'.repeat(48))).status).toBe(400);
      const redeemed = await redeem(verifier);
      expect(redeemed.status).toBe(200);
      const native = (await redeemed.json()) as { access_token: string; expires_in: number };
      expect(native.expires_in).toBe(2592000);
      expect((await redeem(verifier)).status).toBe(400);
      const headers = {
        Authorization: `Bearer ${native.access_token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'native-create-task',
      };
      const me = await fetch(`${base}/api/native/v1/me`, { headers });
      expect(await me.json()).toMatchObject({ user: { id: userId, email: 'owner@example.test' } });
      expect((await fetch(`${base}/api/native/v1/tasks?view=mine`, { headers })).status).toBe(200);
      const created = await fetch(`${base}/api/native/v1/tasks`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: 'Native task',
          taskTypes: [],
          description: '',
          status: 'backlog',
          priority: null,
          effort: null,
          dueDate: null,
          assigneeEmail: 'owner@example.test',
          projectKey: tenantProfile.defaultProjectKey,
        }),
      });
      expect(created.status).toBe(201);
      const value = (await created.json()) as { task: { key: string; version: number } };
      const detail = await fetch(`${base}/api/native/v1/tasks/${value.task.key}`, { headers });
      expect(((await detail.json()) as { task: { title: string } }).task.title).toBe('Native task');
      const updated = await fetch(`${base}/api/native/v1/tasks/${value.task.key}`, {
        method: 'PATCH',
        headers: {
          ...headers,
          'Idempotency-Key': 'native-update-task',
          'If-Match': `"${value.task.version}"`,
        },
        body: JSON.stringify({ status: 'in_progress' }),
      });
      expect(updated.status).toBe(200);
      const comment = await fetch(`${base}/api/native/v1/tasks/${value.task.key}/comments`, {
        method: 'POST',
        headers: { ...headers, 'Idempotency-Key': 'native-comment-task' },
        body: JSON.stringify({ body: 'Native comment' }),
      });
      expect(comment.status).toBe(201);
      const nativeAudit = await server.env.DB.prepare(
        "SELECT changes_json FROM audit_events WHERE action = 'task.created' AND entity_key = ?",
      )
        .bind(value.task.key)
        .first<{ changes_json: string }>();
      expect(JSON.parse(nativeAudit?.changes_json ?? '{}').via).toMatchObject({
        kind: 'native',
        id: expect.any(String),
      });
      const commentAudit = await server.env.DB.prepare(
        "SELECT changes_json FROM audit_events WHERE action = 'comment.created' ORDER BY id DESC LIMIT 1",
      ).first<{ changes_json: string }>();
      expect(JSON.parse(commentAudit?.changes_json ?? '{}').via).toMatchObject({ kind: 'native' });

      expect((await direct(native.access_token)).status).toBe(401);
      expect(
        (await fetch(`${base}/api/native/v1/logout`, { method: 'POST', headers })).status,
      ).toBe(204);
      expect((await fetch(`${base}/api/native/v1/me`, { headers })).status).toBe(401);
    });

    it('keeps trusted proxy headers out of native APIs and supports the native off switch', async () => {
      const env = server.env;
      env.TASKS_AUTH_MODE = 'trusted-upstream';
      env.TASKS_TRUSTED_UPSTREAM_EMAIL_HEADER = 'X-Test-Email';
      env.TASKS_TRUSTED_UPSTREAM_TRUST = 'proxy-replaces-headers';
      try {
        expect(
          (
            await fetch(`${base}/api/native/v1/me`, {
              headers: { 'X-Test-Email': 'owner@example.test' },
            })
          ).status,
        ).toBe(401);
        const query = new URLSearchParams({
          redirect_uri: 'tasksapp://auth/callback',
          state: 's'.repeat(43),
          code_challenge: await pkceChallenge('v'.repeat(48)),
        });
        expect(
          (
            await fetch(`${base}/auth/native/authorize?${query}`, {
              headers: { 'X-Test-Email': 'owner@example.test' },
            })
          ).status,
        ).toBe(200);
        env.TASKS_NATIVE_ENABLED = 'false';
        expect((await fetch(`${base}/api/native/v1/discovery`)).status).toBe(404);
      } finally {
        delete env.TASKS_AUTH_MODE;
        delete env.TASKS_TRUSTED_UPSTREAM_EMAIL_HEADER;
        delete env.TASKS_TRUSTED_UPSTREAM_TRUST;
        env.TASKS_NATIVE_ENABLED = 'true';
      }
    });

    it('publishes native and personal writes to authorized realtime browsers without private leaks', async () => {
      const native = (await (await redeemNative(await nativeCode())).json()) as {
        access_token: string;
      };
      const personal = await mint();
      // Browser realtime remains cookie-authenticated; native/PAT bearers cannot subscribe.
      for (const token of [native.access_token, personal.token]) {
        expect(
          (
            await fetch(`${base}/api/realtime/events`, {
              headers: { Origin: base, Authorization: `Bearer ${token}` },
            })
          ).status,
        ).toBe(401);
      }
      const other = await server.env.DB.prepare(
        "SELECT id FROM users WHERE email = 'other@example.test'",
      ).first<{ id: number }>();
      if (!other) throw new Error('missing other user');
      await server.env.DB.prepare(
        "INSERT OR IGNORE INTO workspace_members (workspace_id,user_id,role) SELECT id,?,'member' FROM workspaces",
      )
        .bind(other.id)
        .run();
      const streams: ReadableStreamDefaultReader<Uint8Array>[] = [];
      const frame = async (reader: ReadableStreamDefaultReader<Uint8Array>) =>
        new TextDecoder().decode((await reader.read()).value);
      try {
        for (const session of [cookie, otherCookie]) {
          const response = await fetch(`${base}/api/realtime/events`, {
            headers: { Cookie: session, Origin: base },
          });
          expect(response.status).toBe(200);
          const reader = response.body?.getReader();
          if (!reader) throw new Error('missing realtime stream');
          streams.push(reader);
          expect(await frame(reader)).toContain(': connected');
        }
        const owner = streams[0];
        const peer = streams[1];
        if (!owner || !peer) throw new Error('missing realtime readers');
        const body = {
          title: 'Private native title',
          description: '',
          status: 'backlog',
          priority: null,
          effort: null,
          dueDate: null,
          assigneeEmail: 'owner@example.test',
          projectKey: `PERSONAL-${userId}`,
          taskTypes: [],
        };
        const created = await fetch(`${base}/api/native/v1/tasks`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${native.access_token}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': 'native-realtime-private',
          },
          body: JSON.stringify(body),
        });
        expect(created.status).toBe(201);
        const privateTask = (await created.json()) as { task: { key: string } };
        const ownerFrame = await frame(owner);
        expect(ownerFrame).toContain(privateTask.task.key);
        expect(ownerFrame).not.toContain('Private native title');
        expect(ownerFrame).not.toContain(native.access_token);
        const shared = await fetch(`${base}/api/agent/v1/tasks`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${personal.token}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': 'personal-realtime-shared',
          },
          body: JSON.stringify({
            ...body,
            title: 'Shared personal title',
            projectKey: tenantProfile.defaultProjectKey,
          }),
        });
        expect(shared.status).toBe(201);
        const sharedTask = (await shared.json()) as { task: { key: string } };
        for (const reader of [owner, peer]) {
          // A leaked earlier private event would be returned before this authorized event.
          const data = await frame(reader);
          expect(data).toContain(sharedTask.task.key);
          expect(data).not.toContain(privateTask.task.key);
          expect(data).not.toContain('Shared personal title');
          expect(data).not.toContain(personal.token);
        }
      } finally {
        for (const reader of streams) await reader.cancel();
        await fetch(`${base}/api/native/v1/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${native.access_token}` },
        });
        await account('DELETE', undefined, `/${personal.id}`);
      }
    });

    it('requires explicit native opt-in, including discovery and consent', async () => {
      delete server.env.TASKS_NATIVE_ENABLED;
      try {
        expect((await fetch(`${base}/api/native/v1/discovery`)).status).toBe(404);
        server.env.TASKS_NATIVE_ENABLED = ' ';
        expect((await fetch(`${base}/api/native/v1/discovery`)).status).toBe(404);
        server.env.TASKS_NATIVE_ENABLED = 'yes';
        expect((await fetch(`${base}/api/native/v1/discovery`)).status).toBe(503);
        delete server.env.TASKS_NATIVE_ENABLED;
        expect((await fetch(`${base}/auth/native/authorize`)).status).toBe(404);
        expect(
          (await redeemNative({ code: 'c'.repeat(43), verifier: 'v'.repeat(48) })).status,
        ).toBe(404);
      } finally {
        server.env.TASKS_NATIVE_ENABLED = 'true';
      }
    });

    it('rejects expired authorization codes and codes issued before the owner was disabled', async () => {
      const expired = await nativeCode();
      await server.env.DB.prepare(
        'UPDATE native_authorization_codes SET expires_at = 1 WHERE code_hash = ?',
      )
        .bind(await sha256Hex(expired.code ?? ''))
        .run();
      expect((await redeemNative(expired)).status).toBe(400);
      const disabled = await nativeCode();
      await server.env.DB.prepare("UPDATE users SET status = 'disabled' WHERE id = ?")
        .bind(userId)
        .run();
      expect((await redeemNative(disabled)).status).toBe(400);
      await server.env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ?")
        .bind(userId)
        .run();
      expect((await redeemNative(disabled)).status).toBe(400);
    });

    it('lets only the owner revoke a lost-device session through the CSRF-protected web account', async () => {
      // Disabling the owner in the previous test also revoked their browser session.
      const session = await signSession(
        server.env,
        { id: userId, email: 'owner@example.test' },
        [],
      );
      cookie = `${tenantProfile.security.cookiePrefix}_session=${session}; ${tenantProfile.security.cookiePrefix}_csrf=${csrf}`;
      const redeemed = await redeemNative(await nativeCode());
      expect(redeemed.status).toBe(200);
      const { access_token: token } = (await redeemed.json()) as { access_token: string };
      const listed = await nativeAccount();
      const raw = await listed.text();
      expect(raw).not.toContain(token);
      expect(raw).not.toContain(await sha256Hex(token));
      const { sessions } = JSON.parse(raw) as { sessions: { id: string }[] };
      expect(sessions).toHaveLength(1);
      const id = sessions[0]?.id ?? '';
      const before = await server.env.DB.prepare(
        "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'user.native_session_revoked'",
      ).first<{ n: number }>();
      expect((await nativeAccount('DELETE', id, otherCookie)).status).toBe(204);
      expect(
        (
          await server.env.DB.prepare(
            "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'user.native_session_revoked'",
          ).first<{ n: number }>()
        )?.n,
      ).toBe(before?.n);
      expect(
        (
          await fetch(`${base}/api/account/native-sessions/${id}`, {
            method: 'DELETE',
            headers: { Cookie: cookie },
          })
        ).status,
      ).toBe(403);
      const headers = { Authorization: `Bearer ${token}` };
      const projects = await fetch(`${base}/api/native/v1/task-projects`, { headers });
      expect(projects.status).toBe(200);
      server.env.TASKS_NATIVE_ENABLED = 'false';
      expect((await nativeAccount('DELETE', id)).status).toBe(204);
      server.env.TASKS_NATIVE_ENABLED = 'true';
      expect((await fetch(`${base}/api/native/v1/me`, { headers })).status).toBe(401);
      await nativeAccount('DELETE', id);
      const audits = await server.env.DB.prepare(
        "SELECT changes_json FROM audit_events WHERE action = 'user.native_session_revoked' AND entity_key = ? ORDER BY id DESC LIMIT 1",
      )
        .bind(String(userId))
        .first<{ changes_json: string }>();
      expect(JSON.parse(audits?.changes_json ?? '{}')).toMatchObject({
        id,
        via: { kind: 'browser' },
      });
      expect(
        (
          await server.env.DB.prepare(
            "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'user.native_session_revoked'",
          ).first<{ n: number }>()
        )?.n,
      ).toBe((before?.n ?? 0) + 1);
    });

    it('reports MCP usability and prevents issuance for incomplete gateway settings', async () => {
      const token = await mint();
      server.env.TASKS_MCP_AUTH_MODE = 'gateway-and-token';
      try {
        const listing = (await (await account()).json()) as { usable: boolean };
        expect(listing.usable).toBe(false);
        expect((await account('POST', { name: 'Unusable' })).status).toBe(503);
        expect((await account('DELETE', undefined, `/${token.id}`)).status).toBe(204);
      } finally {
        server.env.TASKS_MCP_AUTH_MODE = 'token';
      }
      const result = await server.env.DB.prepare(
        "SELECT changes_json FROM audit_events WHERE action = 'user.mcp_token_revoked' ORDER BY id DESC LIMIT 1",
      ).first<{ changes_json: string }>();
      expect(JSON.parse(result?.changes_json ?? '{}')).toMatchObject({
        id: token.id,
        via: { kind: 'browser' },
      });
      const count = await server.env.DB.prepare(
        "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'user.mcp_token_revoked'",
      ).first<{ n: number }>();
      await account('DELETE', undefined, `/${token.id}`);
      await account('DELETE', undefined, '/does-not-exist');
      expect(
        (
          await server.env.DB.prepare(
            "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'user.mcp_token_revoked'",
          ).first<{ n: number }>()
        )?.n,
      ).toBe(count?.n);
    });

    it('rechecks permissions, owner status and expiry', async () => {
      const minted = await mint();
      await server.env.DB.prepare(
        "DELETE FROM user_permissions WHERE user_id = ? AND permission_key IN ('tasks.view', 'tasks.personal')",
      )
        .bind(userId)
        .run();
      expect((await direct(minted.token)).status).toBe(401);
      await server.env.DB.prepare(
        "INSERT INTO user_permissions (user_id, permission_key) VALUES (?, 'tasks.view')",
      )
        .bind(userId)
        .run();
      await server.env.DB.prepare("UPDATE users SET status = 'disabled' WHERE id = ?")
        .bind(userId)
        .run();
      expect((await direct(minted.token)).status).toBe(401);
      await server.env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ?")
        .bind(userId)
        .run();
      await server.env.DB.prepare('UPDATE personal_mcp_tokens SET expires_at = 1 WHERE id = ?')
        .bind(minted.id)
        .run();
      expect((await direct(minted.token)).status).toBe(401);
    });
    it('caps active personal and native credentials without auditing failed issuance', async () => {
      const session = await signSession(
        server.env,
        { id: userId, email: 'owner@example.test' },
        [],
      );
      cookie = `${tenantProfile.security.cookiePrefix}_session=${session}; ${tenantProfile.security.cookiePrefix}_csrf=${csrf}`;
      for (let i = 0; i < 32; i++) {
        await server.env.DB.prepare(
          "INSERT INTO personal_mcp_tokens (id,user_id,name,token_hash,scope,created_at,expires_at) VALUES (?,?,'Capacity',?,'read',0,9999999999)",
        )
          .bind(`cap-${i}`, userId, `cap-${i}`)
          .run();
        await server.env.DB.prepare(
          'INSERT INTO native_access_tokens (user_id,token_hash,created_at,expires_at) VALUES (?,?,0,9999999999)',
        )
          .bind(userId, `cap-${i}`)
          .run();
      }
      const count = await server.env.DB.prepare(
        "SELECT COUNT(*) AS n FROM audit_events WHERE action IN ('user.mcp_token_created','user.native_session_created')",
      ).first<{ n: number }>();
      expect((await account('POST', { name: 'Excess' })).status).toBe(409);
      expect((await redeemNative(await nativeCode())).status).toBe(409);
      expect(
        (
          await server.env.DB.prepare(
            "SELECT COUNT(*) AS n FROM audit_events WHERE action IN ('user.mcp_token_created','user.native_session_created')",
          ).first<{ n: number }>()
        )?.n,
      ).toBe(count?.n);
    });
  },
);
