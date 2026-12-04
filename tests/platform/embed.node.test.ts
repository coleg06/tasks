/// <reference types="node" />
import { runInNewContext } from 'node:vm';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { app as tasksApp } from '../../src/app';
import type { TaskAppEnv } from '../../src/app-env';
import {
  EMBED_NONCE_COOKIE,
  embedBinding,
  embedSignIn,
  embedStart,
  reserveEmbedGrant,
  verifyEmbedGrant,
} from '../../src/auth/embed';
import { embedFrameAncestors } from '../../src/auth/embed-config';
import { base64Url } from '../../src/auth/google';
import { SESSION_COOKIE, safeReturnTo, signSession, verifySession } from '../../src/auth/session';
import type { Env } from '../../src/env';
import { securityHeaders } from '../../src/http-hardening';
import { SqliteDatabase } from '../../src/platform/sqlite/driver';
import { readMigrations, runMigrations } from '../../src/platform/sqlite/migrate';
import { effectiveMigrationsDirectory } from '../support/migrations';

const origin = 'https://tasks.example.org';
const ancestor = 'https://portal.example.org';
const now = Math.floor(Date.now() / 1000);
const keys = (await crypto.subtle.generateKey('Ed25519', true, [
  'sign',
  'verify',
])) as CryptoKeyPair;
const publicKey = base64Url(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)));
const nonce = base64Url(new Uint8Array(32).fill(7));
const claims = {
  bnd: await embedBinding(nonce),
  v: 1,
  iss: 'portal',
  aud: origin,
  env: 'dev',
  sub: '42',
  email: 'staff@example.org',
  jti: base64Url(crypto.getRandomValues(new Uint8Array(16))),
  iat: now,
  exp: now + 60,
};
async function grant(overrides = {}) {
  const payload = base64Url(new TextEncoder().encode(JSON.stringify({ ...claims, ...overrides })));
  return `${payload}.${base64Url(new Uint8Array(await crypto.subtle.sign('Ed25519', keys.privateKey, new TextEncoder().encode(payload))))}`;
}
const databases: SqliteDatabase[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
function environment() {
  const db = new SqliteDatabase(':memory:');
  databases.push(db);
  runMigrations(db.raw, readMigrations(effectiveMigrationsDirectory()));
  db.raw.exec(
    "INSERT INTO users (id,email,first_name,last_name,status) VALUES (42,'staff@example.org','Test','Staff','active')",
  );
  return {
    DB: db,
    ENVIRONMENT: 'dev',
    TASKS_EMBED_GRANT_PUBLIC_KEY: publicKey,
    TASKS_EMBED_FRAME_ANCESTORS: ancestor,
    TASKS_PUBLIC_ORIGIN: origin,
    SESSION_SECRET: 'synthetic-embed-test-session-secret-at-least-32',
  } as unknown as Env;
}
function handler() {
  const app = new Hono<TaskAppEnv>();
  app.use('*', securityHeaders);
  app.get('/auth/embed/start', embedStart);
  app.post('/auth/embed', embedSignIn);
  return app;
}

function post(token: string, next = '/', cookie = nonce) {
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: `${SESSION_COOKIE}=existing-other-user; ${EMBED_NONCE_COOKIE}=${cookie}`,
    },
    body: new URLSearchParams({ grant: token, next }).toString(),
  };
}

describe('embed grants', () => {
  it('verifies a signed grant and bounded clock skew', async () => {
    const token = await grant();
    await expect(verifyEmbedGrant(token, publicKey, origin, 'dev', now)).resolves.toEqual(claims);
    await expect(verifyEmbedGrant(token, publicKey, origin, 'dev', now + 89)).resolves.toEqual(
      claims,
    );
    await expect(verifyEmbedGrant(token, publicKey, origin, 'dev', now + 90)).rejects.toThrow();
  });
  it.each([
    { aud: 'https://other.example.org' },
    { env: 'production' },
    { iss: 'other' },
    { iat: now - 120, exp: now - 60 },
    { exp: now + 61 },
    { iat: now + 31, exp: now + 60 },
    { jti: 'short' },
    { email: 'STAFF@example.org' },
    { given_name: 7 },
    { given_name: ' Padded' },
    { family_name: 'Line\nbreak' },
    { family_name: 'x'.repeat(101) },
  ])('rejects invalid claims %j', async (changes) => {
    await expect(
      verifyEmbedGrant(await grant(changes), publicKey, origin, 'dev', now),
    ).rejects.toThrow();
  });
  it('rejects a bad signature', async () => {
    const token = await grant();
    await expect(
      verifyEmbedGrant(
        `${token.split('.')[0]}.${base64Url(new Uint8Array(64))}`,
        publicKey,
        origin,
        'dev',
        now,
      ),
    ).rejects.toThrow();
  });
  it('atomically rejects replayed jti in D1-compatible storage', async () => {
    const env = environment();
    const parsed = await verifyEmbedGrant(await grant(), publicKey, origin, 'dev', now);
    await reserveEmbedGrant(env, parsed, 42);
    await expect(reserveEmbedGrant(env, parsed, 42)).rejects.toThrow('grant_replayed');
  });
  it('links the existing user, creates a normal durable session, audits and redirects once', async () => {
    const env = environment();
    const app = handler();
    const token = await grant();
    const response = await app.request(`${origin}/auth/embed`, post(token, '/my-work'), env);
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/my-work');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    const cookie = response.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${SESSION_COOKIE}=`));
    expect(cookie).toBeTruthy();
    await expect(
      verifySession(env, cookie?.split(';')[0]?.slice(SESSION_COOKIE.length + 1) ?? ''),
    ).resolves.toMatchObject({ sub: '42' });
    expect(
      await env.DB.prepare('SELECT portal_db_id FROM users WHERE id = 42').first(),
    ).toMatchObject({ portal_db_id: 42 });
    const replay = await app.request(`${origin}/auth/embed`, post(token), env);
    expect(replay.status).toBe(403);
    expect(replay.headers.get('Content-Security-Policy')).toContain(ancestor);
    expect(await replay.text()).toContain('Open Tasks in a new tab');
    expect(replay.headers.get('Set-Cookie')).toContain(`${EMBED_NONCE_COOKIE}=;`);
    expect(replay.headers.get('Set-Cookie')).not.toContain(`${SESSION_COOKIE}=`);
  });
  it('refuses disabled users without creating a session', async () => {
    const env = environment();
    await env.DB.prepare('UPDATE users SET status = ? WHERE id = 42').bind('disabled').run();
    const response = await handler().request(`${origin}/auth/embed`, post(await grant()), env);
    expect(response.status).toBe(403);
    expect(response.headers.get('Set-Cookie')).not.toContain(`${SESSION_COOKIE}=`);
  });
  it.each(['', base64Url(new Uint8Array(32).fill(8))])(
    'refuses absent or mismatched browser cookie %j without replacing a session',
    async (cookie) => {
      const response = await handler().request(
        `${origin}/auth/embed`,
        post(await grant(), '/', cookie),
        environment(),
      );
      expect(response.status).toBe(403);
      expect(response.headers.get('Set-Cookie')).toContain(`${EMBED_NONCE_COOKIE}=;`);
      expect(response.headers.get('Set-Cookie')).not.toContain(`${SESSION_COOKIE}=`);
    },
  );
  it.each([
    { aud: 'wrong' },
    { env: 'wrong' },
    { iss: 'wrong' },
    { exp: now - 100 },
    { bnd: 'bad' },
  ])('clears nonce on rejected claims %j', async (overrides) => {
    const response = await handler().request(
      `${origin}/auth/embed`,
      post(await grant(overrides)),
      environment(),
    );
    expect(response.status).toBe(403);
    expect(response.headers.get('Set-Cookie')).toContain(`${EMBED_NONCE_COOKIE}=;`);
    expect(response.headers.get('Set-Cookie')).not.toContain(`${SESSION_COOKIE}=`);
  });
  it('admits new hosted-domain staff through Google admission policy and links them', async () => {
    const env = environment();
    await env.DB.prepare('DELETE FROM users WHERE id = 42').run();
    env.TASKS_HOSTED_DOMAIN = 'example.org';
    const response = await handler().request(`${origin}/auth/embed`, post(await grant()), env);
    expect(response.status).toBe(303);
    expect(
      await env.DB.prepare('SELECT portal_db_id, google_subject FROM users WHERE email = ?')
        .bind(claims.email)
        .first(),
    ).toMatchObject({ portal_db_id: 42, google_subject: null });
  });
  it('admits new staff with the Portal display names', async () => {
    const env = environment();
    await env.DB.prepare('DELETE FROM users WHERE id = 42').run();
    env.TASKS_HOSTED_DOMAIN = 'example.org';
    const token = await grant({ given_name: 'Ana', family_name: 'Ruiz' });
    const response = await handler().request(`${origin}/auth/embed`, post(token), env);
    expect(response.status).toBe(303);
    expect(
      await env.DB.prepare('SELECT first_name, last_name FROM users WHERE email = ?')
        .bind(claims.email)
        .first(),
    ).toEqual({ first_name: 'Ana', last_name: 'Ruiz' });
  });
  it('fills names only for users who have none recorded', async () => {
    const named = environment();
    const token = await grant({ given_name: 'Portal', family_name: 'Name' });
    expect((await handler().request(`${origin}/auth/embed`, post(token), named)).status).toBe(303);
    expect(
      await named.DB.prepare('SELECT first_name, last_name FROM users WHERE id = 42').first(),
    ).toEqual({ first_name: 'Test', last_name: 'Staff' });
    const blank = environment();
    await blank.DB.prepare("UPDATE users SET first_name = '', last_name = '' WHERE id = 42").run();
    expect((await handler().request(`${origin}/auth/embed`, post(token), blank)).status).toBe(303);
    expect(
      await blank.DB.prepare('SELECT first_name, last_name FROM users WHERE id = 42').first(),
    ).toEqual({ first_name: 'Portal', last_name: 'Name' });
  });
  it('renders refusals as a styled, script-free page', async () => {
    const response = await handler().request(
      `${origin}/auth/embed`,
      post(await grant(), '/', base64Url(new Uint8Array(32).fill(9))),
      environment(),
    );
    expect(response.status).toBe(403);
    const policy = response.headers.get('Content-Security-Policy') ?? '';
    expect(policy).toMatch(/style-src 'nonce-[A-Za-z0-9_-]+'/);
    expect(policy).not.toContain('script-src');
    expect(policy).toContain(`frame-ancestors ${ancestor}`);
    const html = await response.text();
    expect(html).toContain('name="color-scheme" content="light dark"');
    expect(html).toContain('prefers-color-scheme:dark');
    expect(html).not.toContain('<script');
    expect(html).toContain('Open Tasks in a new tab');
  });
  it('refuses new staff when Google admission does not allow creation', async () => {
    const env = environment();
    await env.DB.prepare('DELETE FROM users WHERE id = 42').run();
    const response = await handler().request(`${origin}/auth/embed`, post(await grant()), env);
    expect(response.status).toBe(403);
  });
  it('preserves an existing different-user session on login-CSRF refusal', async () => {
    const env = environment();
    await env.DB.prepare(
      "INSERT INTO users (id,email,first_name,last_name,status) VALUES (43,'other@example.org','Other','Staff','active')",
    ).run();
    const existing = await signSession(env, { id: 43, email: 'other@example.org' }, []);
    const init = post(await grant(), '/', base64Url(new Uint8Array(32).fill(9)));
    init.headers.Cookie = `${SESSION_COOKIE}=${existing}; ${EMBED_NONCE_COOKIE}=${base64Url(new Uint8Array(32).fill(9))}`;
    const response = await handler().request(`${origin}/auth/embed`, init, env);
    expect(response.status).toBe(403);
    expect(response.headers.get('Set-Cookie')).not.toContain(`${SESSION_COOKIE}=`);
    expect(await verifySession(env, existing)).toMatchObject({ sub: '43' });
  });
  it('refuses identity collisions', async () => {
    const env = environment();
    await env.DB.prepare('UPDATE users SET portal_db_id = 99 WHERE id = 42').run();
    const response = await handler().request(`${origin}/auth/embed`, post(await grant()), env);
    expect(response.status).toBe(403);
    expect(response.headers.get('Set-Cookie')).not.toContain(`${SESSION_COOKIE}=`);
  });
  it('starts with an HttpOnly nonce, strict CSP and configured-only postMessage', async () => {
    const response = await handler().request(
      `${origin}/auth/embed/start?next=/my-work`,
      {},
      environment(),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Set-Cookie')).toMatch(/HttpOnly/);
    expect(response.headers.get('Set-Cookie')).toContain('Path=/auth/embed');
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    const styleNonce = response.headers
      .get('Content-Security-Policy')
      ?.match(/style-src 'nonce-([A-Za-z0-9_-]+)'/)?.[1];
    expect(styleNonce).toBeTruthy();
    const html = await response.text();
    expect(html).toContain(`<style nonce="${styleNonce}">`);
    expect(html).toContain('role="status"');
    expect(html).toContain(ancestor);
    expect(html).toContain('event.source !== window.parent');
    expect(html).toContain('config.ancestors.includes(event.origin)');
    expect(html).not.toContain(nonce);
    expect(html).not.toContain("postMessage('*'");
  });
  it('sends only the hash to configured parents and accepts grants only from that parent', async () => {
    const response = await handler().request(
      `${origin}/auth/embed/start?next=/my-work`,
      {},
      environment(),
    );
    const cookieNonce = response.headers.get('Set-Cookie')?.split(';')[0]?.split('=')[1] ?? '';
    const html = await response.text();
    expect(html).not.toContain(cookieNonce);
    const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1];
    expect(script).toBeTruthy();
    const parent = { postMessage: (_data: unknown, _origin: string) => {} };
    const messages: Array<{ data: unknown; target: string }> = [];
    parent.postMessage = (data, target) => {
      messages.push({ data, target });
    };
    let listener: (event: { source: unknown; origin: string; data: unknown }) => void = () => {};
    let submissions = 0;
    const form = {
      method: '',
      action: '',
      append: () => {},
      submit: () => {
        submissions++;
      },
    };
    runInNewContext(script ?? '', {
      window: {
        parent,
        addEventListener: (_type: string, callback: typeof listener) => {
          listener = callback;
        },
      },
      document: {
        createElement: (tag: string) => (tag === 'form' ? form : {}),
        body: { append: () => {} },
      },
      setTimeout: () => {},
    });
    expect(messages).toEqual([
      {
        data: {
          type: 'tasks-embed:challenge',
          binding: await embedBinding(cookieNonce),
          next: '/my-work',
        },
        target: ancestor,
      },
    ]);
    const data = { type: 'tasks-embed:grant', grant: 'synthetic-grant' };
    listener({ source: {}, origin: ancestor, data });
    listener({ source: parent, origin: 'https://evil.example', data });
    expect(submissions).toBe(0);
    listener({ source: parent, origin: ancestor, data });
    listener({ source: parent, origin: ancestor, data });
    expect(submissions).toBe(1);
    expect(form).toMatchObject({ method: 'POST', action: '/auth/embed' });
  });
  it('clears nonce even on oversized or disabled redemption through the real app', async () => {
    const env = environment();
    const oversized = await tasksApp.request(`${origin}/auth/embed`, post('x'.repeat(17000)), env);
    expect(oversized.status).toBe(413);
    expect(oversized.headers.get('Set-Cookie')).toContain(`${EMBED_NONCE_COOKIE}=;`);
    delete env.TASKS_EMBED_GRANT_PUBLIC_KEY;
    const disabled = await tasksApp.request(`${origin}/auth/embed`, post('x'), env);
    expect(disabled.status).toBe(404);
    expect(disabled.headers.get('Set-Cookie')).toContain(`${EMBED_NONCE_COOKIE}=;`);
  });
  it('is 404 with no public key', async () => {
    const env = environment();
    delete env.TASKS_EMBED_GRANT_PUBLIC_KEY;
    expect((await handler().request(`${origin}/auth/embed/start`, {}, env)).status).toBe(404);
  });
  it.each([
    '//evil.example',
    '/\\evil.example',
    'https://evil.example',
    '/\t/evil.example',
    'javascript:alert(1)',
  ])('refuses unsafe next %j', (path) => {
    expect(safeReturnTo(path)).toBe('/');
  });
});

describe('frame headers for every document', () => {
  it.each([
    undefined,
    '',
    '*.example.org',
    'http://portal.example.org',
    `${ancestor}/`,
    `${ancestor} https://evil.example/path`,
    `${ancestor}\nhttps://evil.example`,
    `\n${ancestor}`,
    `${ancestor}\t`,
  ])('treats invalid/unset lists as unset: %j', (value) => {
    expect(embedFrameAncestors(value)).toEqual([]);
  });
  it.each([undefined, ancestor, `${ancestor}/`])(
    'covers SPA routes, cached HTML, auth HTML and API responses for %j',
    async (value) => {
      const app = new Hono<TaskAppEnv>();
      app.use('*', securityHeaders);
      app.get('/api/test', (c) => c.json({ ok: true }));
      app.get('*', (c) =>
        c.html('<html>cached SPA</html>', 200, { 'Cache-Control': 'public, max-age=60' }),
      );
      for (const path of ['/', '/login', '/events/new', '/auth/embed', '/api/test']) {
        const response = await app.request(path, {}, { TASKS_EMBED_FRAME_ANCESTORS: value } as Env);
        const allowed = value === ancestor && path !== '/api/test';
        expect(response.headers.get('Content-Security-Policy')).toContain(
          allowed ? ancestor : "frame-ancestors 'none'",
        );
        expect(response.headers.get('X-Frame-Options')).toBe(allowed ? null : 'DENY');
      }
    },
  );
});

it('protects HTML returned by the real app static-asset fallback on every client route', async () => {
  for (const configured of ['', ancestor]) {
    const env = {
      ENVIRONMENT: 'dev',
      TASKS_EMBED_FRAME_ANCESTORS: configured,
      ASSETS: {
        fetch: async () =>
          new Response('<html>cached asset</html>', {
            headers: { 'Content-Type': 'text/html', 'Cache-Control': 'public, max-age=60' },
          }),
      },
    } as unknown as Env;
    for (const path of ['/', '/login', '/events/new', '/deep/client/route']) {
      const response = await tasksApp.request(`${origin}${path}`, {}, env);
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('public, max-age=60');
      expect(response.headers.get('Content-Security-Policy')).toContain(
        configured || "frame-ancestors 'none'",
      );
      expect(response.headers.get('X-Frame-Options')).toBe(configured ? null : 'DENY');
    }
  }
});
