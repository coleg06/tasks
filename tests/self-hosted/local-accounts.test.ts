/// <reference types="node" />

import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { app } from '../../src/app';
import { CSRF_COOKIE } from '../../src/auth/cookies';
import { pkceChallenge } from '../../src/auth/google';
import { SESSION_COOKIE } from '../../src/auth/session';
import { missingIdentityVariables } from '../../src/self-hosted/platform';
import {
  createAssetFetcher,
  type RunningSelfHostedServer,
  startSelfHostedServer,
} from '../../src/self-hosted/server';
import { effectiveMigrationsDirectory } from '../support/migrations';
import { APP_TEST_MS } from '../support/time-budgets';

const origin = 'https://tasks.example.org';
const config = {
  ENVIRONMENT: 'production',
  RELEASE_SHA: 'test',
  TASKS_AUTH_MODE: 'local',
  TASKS_PUBLIC_ORIGIN: origin,
  SESSION_SECRET: crypto.randomUUID(),
};
const password = crypto.randomUUID();

async function freePort() {
  return new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

describe.runIf(tenantProfile.key === 'default' && tenantProfile.tasks.apiMode === 'legacy')(
  'opt-in local accounts on the self-hosted server',
  { timeout: APP_TEST_MS },
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'tasks-local-signin-'));
    const settings = {
      ...config,
      TASKS_SITE_HOST: '127.0.0.1',
      TASKS_DATASTORE: 'sqlite',
      TASKS_SQLITE_PATH: join(directory, 'tasks.db'),
      TASKS_MIGRATIONS_DIR: effectiveMigrationsDirectory(),
      TASKS_SCHEDULER: 'disabled',
      TASKS_INITIAL_ADMIN_EMAIL: 'owner@example.org',
      FEATURE_MODULES: 'tasks,projects',
    };
    let running: RunningSelfHostedServer;
    let base: string;
    const headers = { 'Content-Type': 'application/json', Origin: origin };
    const post = (action: string, username: string, overrides = {}, extraHeaders = {}) =>
      fetch(`${base}/auth/local/${action}`, {
        method: 'POST',
        headers: { ...headers, ...extraHeaders },
        body: JSON.stringify({ username, password, ...overrides }),
      });
    const cookie = (response: Response) =>
      response.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; ');
    const bootstrap = (Cookie = '') => fetch(`${base}/api/bootstrap`, { headers: { Cookie } });

    beforeAll(async () => {
      const port = await freePort();
      base = `http://127.0.0.1:${port}`;
      running = await startSelfHostedServer(
        {
          ...settings,
          TASKS_SITE_PORT: String(port),
          TASKS_LOCAL_SIGNUP: 'enabled',
          TASKS_NATIVE_ENABLED: 'true',
        },
        createAssetFetcher('web'),
      );
    }, APP_TEST_MS);

    afterAll(async () => {
      await running?.close();
      rmSync(directory, { recursive: true, force: true });
    }, APP_TEST_MS);

    it('requires opt-in, SQLite, HTTPS origin and a session signing key', async () => {
      expect(missingIdentityVariables(config)).toEqual([]);
      expect(
        missingIdentityVariables({
          ...config,
          SESSION_SECRET: '',
          TASKS_PUBLIC_ORIGIN: 'http://tasks.example.org',
          TASKS_LOCAL_SIGNUP: 'yes',
        }),
      ).toEqual(['TASKS_LOCAL_SIGNUP', 'SESSION_SECRET', 'TASKS_PUBLIC_ORIGIN']);
      await expect(startSelfHostedServer(config)).rejects.toThrow('SQLite');
      await expect(
        startSelfHostedServer({ ...settings, TASKS_HOSTED_DOMAIN: 'example.org' }),
      ).rejects.toThrow('hosted domain');
      expect((await fetch(`${base}/readyz`)).status).toBe(200);
      expect((await fetch(`${base}/auth/login`)).status).toBe(404);
      expect((await fetch(`${base}/auth/callback`)).status).toBe(404);
      const { LOCAL_ACCOUNTS: _removed, ...worker } = running.env;
      const input = {
        method: 'POST',
        headers,
        body: JSON.stringify({ username: 'closed', password }),
      };
      for (const [env, status] of [
        [worker, 503],
        [{ ...running.env, TASKS_AUTH_MODE: 'session' }, 404],
        [{ ...running.env, TASKS_LOCAL_SIGNUP: '' }, 403],
      ] as const) {
        const denied = await app.request(`${origin}/auth/local/signup`, input, env);
        expect(denied.status).toBe(status);
        expect(denied.headers.has('Set-Cookie')).toBe(false);
      }
    });

    it('rejects cross-site forms, oversized bodies, and attempts to choose an identity or grant', async () => {
      for (const action of ['signup', 'login']) {
        expect(
          (await post(action, 'valid', {}, { Origin: 'https://other.example.org' })).status,
        ).toBe(403);
        expect((await post(action, 'valid', {}, { 'Content-Type': 'text/plain' })).status).toBe(
          415,
        );
        expect((await post(action, 'valid', { password: 'x'.repeat(5000) })).status).toBe(413);
        expect((await post(action, 'valid', { password: 'short' })).status).toBe(400);
        expect((await post(action, 'owner@example.org')).status).toBe(400);
        expect(
          (
            await post(action, 'valid', {
              email: 'owner@example.org',
              permissions: ['platform.admin'],
            })
          ).status,
        ).toBe(400);
      }
    });

    it('issues a durable session for the personal owner and revokes it at logout', async () => {
      expect(await (await bootstrap()).json()).toEqual({ error: 'local_signin_or_signup' });
      const signedIn = await post('signup', 'Owner', { timezone: 'America/Chicago' });
      expect(signedIn.status).toBe(201);
      expect(signedIn.headers.get('Cache-Control')).toBe('no-store');
      expect(await signedIn.json()).toEqual({ ok: true });
      const Cookie = cookie(signedIn);
      expect(Cookie.includes(`${SESSION_COOKIE}=`)).toBe(true);
      expect(Cookie.includes(`${CSRF_COOKIE}=`)).toBe(true);
      const user = (await (await bootstrap(Cookie)).json()) as { user: { email: string } };
      expect(user).toMatchObject({
        authMode: 'local',
        permissions: ['tasks.comment', 'tasks.personal'],
        user: { first_name: 'Owner', timezone: 'America/Chicago' },
      });
      expect(user.user.email.endsWith('@local.invalid')).toBe(true);
      const projects = await fetch(`${base}/api/projects`, { headers: { Cookie } });
      expect(await projects.json()).toMatchObject({ projects: [{ name: 'Personal' }] });
      const before = await running.env.DB.prepare('SELECT count(*) AS n FROM users').first('n');
      expect((await post('signup', 'OWNER')).status).toBe(409);
      expect(await running.env.DB.prepare('SELECT count(*) AS n FROM users').first('n')).toBe(
        before,
      );
      const google = {
        ...running.env,
        TASKS_AUTH_MODE: 'session',
        GOOGLE_CLIENT_ID: 'test',
        GOOGLE_CLIENT_SECRET: 'test',
      };
      expect(
        (await app.request(`${origin}/api/bootstrap`, { headers: { Cookie } }, google)).status,
      ).toBe(401);
      const logout = await fetch(`${base}/auth/logout`, {
        method: 'POST',
        redirect: 'manual',
        headers: { Cookie, Origin: origin },
      });
      expect(logout.status).toBe(302);
      expect((await bootstrap(Cookie)).status).toBe(401);
      expect((await post('login', 'owner')).status).toBe(200);
    });

    it('resumes native authorization after local sign-in and requires consent before PKCE exchange', async () => {
      const verifier = 'v'.repeat(48);
      const parameters = {
        redirect_uri: 'tasksapp://auth/callback',
        state: 's'.repeat(43),
        code_challenge: await pkceChallenge(verifier),
      };
      const path = '/auth/native/authorize';
      const authorize = `${path}?${new URLSearchParams(parameters)}`;
      const disabled = { ...running.env, TASKS_NATIVE_ENABLED: 'false' };
      for (const route of ['/api/native/v1/discovery', authorize]) {
        expect((await app.request(origin + route, {}, disabled)).status).toBe(404);
      }
      expect((await fetch(base + path)).status).toBe(400);
      const discovery = await fetch(`${base}/api/native/v1/discovery`);
      expect(await discovery.json()).toMatchObject({ authorizationEndpoint: path, version: 1 });
      const signIn = await fetch(base + authorize, { redirect: 'manual' });
      expect(signIn.status).toBe(200);
      expect(signIn.headers.get('Cache-Control')).toBe('no-store');
      expect(await signIn.text()).toContain('id="root"');
      expect((await post('signup', 'Mobile')).status).toBe(201);
      const Cookie = cookie(await post('login', 'Mobile'));
      const consent = await fetch(base + authorize, { headers: { Cookie } });
      const html = await consent.text();
      expect(html).toContain('as Mobile?');
      expect(html).toContain('Connect app');
      const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
      if (!csrf) throw new Error('Missing consent proof');
      const connect = (proof: string) =>
        fetch(base + path, {
          method: 'POST',
          redirect: 'manual',
          headers: { Cookie, Origin: origin },
          body: new URLSearchParams({ ...parameters, csrf: proof }),
        });
      expect((await connect('')).status).toBe(403);
      const result = await connect(csrf);
      expect(result.status).toBe(303);
      const callback = new URL(result.headers.get('Location') ?? '');
      expect(callback.searchParams.get('state')).toBe(parameters.state);
      const grant = await fetch(`${base}/api/native/v1/token`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          redirect_uri: parameters.redirect_uri,
          code: callback.searchParams.get('code'),
          code_verifier: verifier,
        }),
      });
      expect(grant.status).toBe(200);
      const token = (await grant.json()) as { access_token: string };
      const native = { headers: { Authorization: `Bearer ${token.access_token}` } };
      const api = `${base}/api/native/v1`;
      const me = await fetch(`${api}/me`, native);
      const profile = (await me.json()) as { user: { email: string } };
      expect(profile).toMatchObject({ permissions: ['tasks.comment', 'tasks.personal'] });
      const response = await fetch(`${api}/task-projects`, native);
      const { projects } = (await response.json()) as { projects: { key: string }[] };
      expect(projects).toMatchObject([{ name: 'Personal', type: 'personal', canCreateTask: true }]);

      // The iOS client sends an explicit null assignee when creating a personal task.
      const created = await fetch(`${api}/tasks`, {
        method: 'POST',
        headers: {
          ...native.headers,
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          projectKey: projects[0]?.key,
          title: 'From my phone',
          description: '',
          status: 'not_started',
          assigneeEmail: null,
          priority: null,
          dueDate: null,
          effort: null,
          taskTypes: [],
        }),
      });
      expect(created.status).toBe(201);
      const { task } = (await created.json()) as { task: { key: string } };
      const mine = await fetch(`${api}/tasks?view=mine`, native);
      expect(await mine.json()).toMatchObject({
        tasks: [
          {
            key: task.key,
            title: 'From my phone',
            assignee: { email: profile.user.email },
            project: { key: projects[0]?.key },
            reference: expect.any(String),
            version: 1,
          },
        ],
      });
    });

    it('keeps public signups isolated across the website, directory and personal API', async () => {
      async function signup(name: string) {
        const response = await post('signup', name);
        expect(response.status).toBe(201);
        const Cookie = cookie(response);
        const csrf = Cookie.split('; ')
          .find((item) => item.startsWith(`${CSRF_COOKIE}=`))
          ?.split('=')[1];
        if (!csrf) throw new Error('Missing CSRF cookie');
        return (path: string, body?: unknown) =>
          fetch(base + path, {
            headers: { ...headers, Cookie, 'X-CSRF-Token': csrf },
            ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
          });
      }
      const first = await signup('First');
      const second = await signup('Second');
      const projects = (await (await first('/api/projects')).json()) as {
        projects: { key: string }[];
      };
      expect(projects.projects).toMatchObject([{ type: 'personal', canCreateTask: true }]);
      const personal = projects.projects[0]?.key;
      const project = `/api/projects/${personal}`;
      expect(await (await first(`${project}/assignees`)).json()).toMatchObject({
        assignees: [{ name: 'First' }],
      });
      for (const path of ['members', 'assignees'])
        expect((await second(`${project}/${path}`)).status).toBe(404);
      expect([401, 403, 404]).toContain((await first('/api/admin/directory')).status);

      const key = await first('/api/account/api-keys', { name: 'Phone', scope: 'read_write' });
      expect(key.status).toBe(201);
      const { token } = (await key.json()) as { token: string };
      const api = `${base}/api/personal/v1/tasks`;
      const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const created = await fetch(api, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ title: 'Private errand', dueDate: '2020-01-01' }),
      });
      expect(created.status).toBe(201);
      const { key: taskKey } = (await created.json()) as { key: string };
      expect(
        await (await fetch(`${api}/count?due=through_today`, { headers: auth })).json(),
      ).toEqual({ count: 1 });
      expect(await (await first('/api/tasks?view=inbox')).json()).toMatchObject({
        tasks: [{ key: taskKey, title: 'Private errand', project: { key: personal } }],
      });
      expect(await (await second('/api/tasks?view=all')).json()).toMatchObject({ tasks: [] });
      expect((await second(`/api/tasks/${taskKey}`)).status).toBe(404);
      expect(await (await second('/api/account/api-keys')).json()).toMatchObject({ tokens: [] });
      for (const projectKey of [tenantProfile.defaultProjectKey, personal]) {
        const result = await second('/api/tasks', {
          title: 'Outside my project',
          description: '',
          projectKey,
          status: 'not_started',
          priority: null,
          effort: null,
          dueDate: null,
          taskTypes: [],
          assigneeEmail: null,
        });
        expect(result.status).toBe(403);
      }
    });

    it('survives restart, closes signup independently and treats disabled users as invalid', async () => {
      const username = 'Returning';
      expect((await post('signup', username)).status).toBe(201);
      const port = await freePort();
      await running.close();
      running = await startSelfHostedServer({ ...settings, TASKS_SITE_PORT: String(port) });
      base = `http://127.0.0.1:${port}`;
      expect(await (await bootstrap()).json()).toEqual({ error: 'local_signin' });
      expect((await post('signup', 'another')).status).toBe(403);
      const session = await post('login', username);
      expect(session.status).toBe(200);
      const Cookie = cookie(session);
      expect((await bootstrap(Cookie)).status).toBe(200);
      const wrong = await post('login', username, { password: crypto.randomUUID() });
      const missing = await post('login', 'nobody');
      await running.env.DB.prepare("UPDATE users SET status = 'disabled' WHERE first_name = ?")
        .bind(username)
        .run();
      const disabled = await post('login', username);
      for (const result of [wrong, missing, disabled]) {
        expect(result.status).toBe(401);
        expect(await result.json()).toEqual({ error: 'invalid_credentials' });
        expect(result.headers.has('Set-Cookie')).toBe(false);
      }
      expect((await bootstrap(Cookie)).status).toBe(401);
    });

    it('bounds failed attempts per username regardless of capitalization', async () => {
      for (let count = 0; count < 8; count++)
        expect((await post('login', 'limited')).status).toBe(401);
      expect((await post('login', 'LIMITED')).status).toBe(429);
    });
  },
);
