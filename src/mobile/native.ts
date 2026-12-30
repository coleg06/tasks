import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie } from 'hono/cookie';
import { html } from 'hono/html';
import { z } from 'zod';
import { tenantProfile } from '../../shared/tenant-profile';
import type { TaskAppEnv } from '../app-env';
import { CSRF_COOKIE, issueCsrfCookie } from '../auth/cookies';
import { base64Url, constantTimeEqual, pkceChallenge } from '../auth/google';
import { localSignInEnabled } from '../auth/local';
import { effectivePermissionKeys } from '../auth/permissions';
import { usesEnvTrustedUpstream } from '../identity/auth-mode';
import { trustedUpstreamIdentity } from '../identity/trusted-upstream';
import { publicOrigin } from '../runtime/identity-config';
import {
  auditStatement,
  createComment,
  createTask,
  deleteComment,
  getTask,
  listProjectAssignees,
  listProjects,
  listTasks,
  requireTasksSession,
  updateTask,
} from '../tasks/api';
import { sha256Hex } from './assertion';
import { withMobileIdempotency } from './idempotency';
import { ensureNativeSessionIds } from './native-session-storage';

const callbackURI = 'tasksapp://auth/callback';
const parameters = z.object({
  redirect_uri: z.literal(callbackURI),
  state: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
const exchange = z
  .object({
    redirect_uri: z.literal(callbackURI),
    code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  })
  .strict();
const lifetime = 30 * 86400;
const random = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));

/** Native clients use their own durable bearer, never browser cookies or a deployment secret. */
export function registerNativeClientRoutes(app: Hono<TaskAppEnv>) {
  for (const path of ['/api/native/v1/*', '/auth/native/*']) {
    app.use(path, async (c, next) => {
      c.header('Cache-Control', 'no-store');
      // A no-referrer page makes browsers send `Origin: null` on its consent form POST,
      // which the same-origin check below rejects; same-origin still leaks nothing cross-site.
      c.header('Referrer-Policy', path.startsWith('/auth/') ? 'same-origin' : 'no-referrer');
      const enabled = (c.env.TASKS_NATIVE_ENABLED ?? '').trim();
      if (tenantProfile.tasks.apiMode !== 'legacy' || enabled === '' || enabled === 'false') {
        return c.json({ error: 'not_found' }, 404);
      }
      if (enabled !== 'true') {
        return c.json({ error: 'not_configured' }, 503);
      }
      await next();
    });
  }
  app.get('/api/native/v1/discovery', (c) =>
    c.json({
      version: 1,
      authorizationEndpoint: '/auth/native/authorize',
      tokenEndpoint: '/api/native/v1/token',
      apiBase: '/api/native/v1',
      callbackURI,
      codeChallengeMethod: 'S256',
    }),
  );
  app.use('/auth/native/*', bodyLimit({ maxSize: 4096 }));
  app.use('/auth/native/*', trustedUpstreamIdentity);
  app.get('/auth/native/authorize', async (c) => {
    const parsed = parameters.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: 'invalid_authorization_request' }, 400);
    const identity = await requireTasksSession(c);
    if (!identity) {
      if (usesEnvTrustedUpstream(c.env)) return c.json({ error: 'unauthorized' }, 401);
      if (localSignInEnabled(c.env)) {
        // LocalSignIn reloads this exact URL on success. Keep the validated PKCE parameters
        // in the browser and require a separate, authenticated consent before issuing a code.
        const shell = await c.env.ASSETS.fetch(new URL('/', c.req.url));
        if (!shell.ok) return c.json({ error: 'local_auth_unavailable' }, 503);
        return c.html(await shell.text());
      }
      return c.redirect(
        `/auth/login?${new URLSearchParams({ returnTo: c.req.path + new URL(c.req.url).search })}`,
      );
    }
    if (identity.session.act || identity.auditUserId !== identity.user.id)
      return c.json({ error: 'impersonation_not_allowed' }, 403);
    const account = localSignInEnabled(c.env)
      ? await c.env.DB.prepare('SELECT username FROM local_accounts WHERE user_id = ?')
          .bind(identity.user.id)
          .first<string>('username')
      : identity.user.email;
    if (!account) return c.json({ error: 'unauthorized' }, 401);
    const csrf = issueCsrfCookie(c);
    return c.html(
      html`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect Tasks app</title><main><h1>Connect Tasks app</h1><p>Allow the native Tasks app to access this instance as ${account}? It can read and change tasks only as your current permissions allow, for up to 30 days.</p><form method="post" action="/auth/native/authorize"><input type="hidden" name="csrf" value="${csrf}"><input type="hidden" name="redirect_uri" value="${callbackURI}"><input type="hidden" name="state" value="${parsed.data.state}"><input type="hidden" name="code_challenge" value="${parsed.data.code_challenge}"><button type="submit">Connect app</button></form><a href="/">Cancel</a></main></html>`,
    );
  });
  app.post('/auth/native/authorize', async (c) => {
    const body = await c.req.parseBody();
    const csrf = getCookie(c, CSRF_COOKIE) ?? '';
    if (
      c.req.header('Origin') !== publicOrigin(c.env, c.req.url) ||
      csrf.length < 32 ||
      typeof body.csrf !== 'string' ||
      !constantTimeEqual(csrf, body.csrf)
    ) {
      return c.json({ error: 'csrf_rejected' }, 403);
    }
    const parsed = parameters.safeParse(body);
    if (!parsed.success) return c.json({ error: 'invalid_authorization_request' }, 400);
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    if (identity.session.act || identity.auditUserId !== identity.user.id)
      return c.json({ error: 'impersonation_not_allowed' }, 403);
    const code = random();
    const now = Math.floor(Date.now() / 1000);
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM native_authorization_codes WHERE expires_at <= ?').bind(now),
      c.env.DB.prepare('DELETE FROM native_access_tokens WHERE expires_at <= ?').bind(now),
      c.env.DB.prepare(
        'INSERT INTO native_authorization_codes (code_hash, user_id, challenge, expires_at) VALUES (?, ?, ?, ?)',
      ).bind(await sha256Hex(code), identity.user.id, parsed.data.code_challenge, now + 60),
      auditStatement(
        c,
        identity.auditUserId,
        'user',
        String(identity.user.id),
        'user.native_client_authorized',
        {},
      ),
    ]);
    return c.redirect(
      `${callbackURI}?${new URLSearchParams({ code, state: parsed.data.state })}`,
      303,
    );
  });
  app.post('/api/native/v1/token', async (c) => {
    const parsed = exchange.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: 'invalid_grant' }, 400);
    const now = Math.floor(Date.now() / 1000);
    // Atomic consume binds the code to PKCE. No request can replay a successful exchange.
    const code = await c.env.DB.prepare(
      `DELETE FROM native_authorization_codes WHERE code_hash = ? AND challenge = ? AND expires_at > ?
       AND user_id IN (SELECT id FROM users WHERE status = 'active' AND principal_type = 'human') RETURNING user_id`,
    )
      .bind(await sha256Hex(parsed.data.code), await pkceChallenge(parsed.data.code_verifier), now)
      .first<{ user_id: number }>();
    if (!code) return c.json({ error: 'invalid_grant' }, 400);
    const inlineIds = await ensureNativeSessionIds(c.env, code.user_id);
    const token = `tasks_native_${random()}`;
    const id = crypto.randomUUID();
    c.set('credentialOrigin', { kind: 'native', id });
    const inserted = await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO native_access_tokens (${inlineIds ? 'id, ' : ''}token_hash, user_id, created_at, expires_at)
       SELECT ${inlineIds ? '?, ' : ''}?, ?, ?, ? WHERE (SELECT COUNT(*) FROM native_access_tokens WHERE user_id = ? AND expires_at > ?) < 32`,
      ).bind(
        ...(inlineIds ? [id] : []),
        await sha256Hex(token),
        code.user_id,
        now,
        now + lifetime,
        code.user_id,
        now,
      ),
      c.env.DB.prepare(
        'INSERT INTO native_session_ids (token_hash, id) SELECT token_hash, ? FROM native_access_tokens WHERE token_hash = ?',
      ).bind(id, await sha256Hex(token)),
      auditStatement(
        c,
        code.user_id,
        'user',
        String(code.user_id),
        'user.native_session_created',
        { id, expiresAt: now + lifetime },
        undefined,
        true,
      ),
    ]);
    if (inserted[0]?.meta.changes !== 1) return c.json({ error: 'native_session_limit' }, 409);
    return c.json({ access_token: token, token_type: 'Bearer', expires_in: lifetime });
  });
  app.use('/api/native/v1/*', async (c, next) => {
    const token = /^Bearer (tasks_native_[A-Za-z0-9_-]{43})$/.exec(
      c.req.header('Authorization') ?? '',
    )?.[1];
    if (!token) return c.json({ error: 'unauthorized' }, 401);
    const suppliedHash = await sha256Hex(token);
    await ensureNativeSessionIds(c.env, undefined, suppliedHash);
    const user = await c.env.DB.prepare(
      `SELECT u.id, u.email, u.status, ids.id AS credential_id, t.expires_at FROM native_access_tokens t JOIN users u ON u.id = t.user_id JOIN native_session_ids ids ON ids.token_hash = t.token_hash
       WHERE t.token_hash = ? AND t.expires_at > ? AND u.status = 'active' AND u.principal_type = 'human'`,
    )
      .bind(suppliedHash, Math.floor(Date.now() / 1000))
      .first<{
        id: number;
        email: string;
        status: string;
        expires_at: number;
        credential_id: string;
      }>();
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    const permissions = await effectivePermissionKeys(c.env, user.id);
    c.set('taskIdentity', {
      session: {
        sub: String(user.id),
        email: user.email,
        perms: permissions,
        exp: user.expires_at,
      },
      user,
      auditUserId: user.id,
    });
    c.set('mobileAdapter', true);
    c.set('credentialOrigin', { kind: 'native', id: user.credential_id });
    await next();
  });
  app.get('/api/native/v1/me', (c) => {
    const identity = c.get('taskIdentity');
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    return c.json({
      user: { id: identity.user.id, email: identity.user.email },
      permissions: identity.session.perms,
    });
  });
  app.post('/api/native/v1/logout', async (c) => {
    const token = (c.req.header('Authorization') ?? '').slice(7);
    const identity = c.get('taskIdentity');
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM native_access_tokens WHERE token_hash = ?').bind(
        await sha256Hex(token),
      ),
      auditStatement(
        c,
        identity.user.id,
        'user',
        String(identity.user.id),
        'user.native_session_revoked',
        { id: c.get('credentialOrigin')?.id },
        undefined,
        true,
      ),
    ]);
    return c.body(null, 204);
  });
  app.get('/api/native/v1/tasks', listTasks);
  app.post('/api/native/v1/tasks', (c) => withMobileIdempotency(c, () => createTask(c)));
  app.get('/api/native/v1/tasks/:taskKey', getTask);
  app.patch('/api/native/v1/tasks/:taskKey', (c) => withMobileIdempotency(c, () => updateTask(c)));
  app.post('/api/native/v1/tasks/:taskKey/comments', (c) =>
    withMobileIdempotency(c, () => createComment(c)),
  );
  app.delete('/api/native/v1/tasks/:taskKey/comments/:commentId', deleteComment);
  app.get('/api/native/v1/task-projects', listProjects);
  app.get('/api/native/v1/task-projects/:projectKey/assignees', listProjectAssignees);
  app.all('/api/native/v1/*', (c) => c.json({ error: 'not_found' }, 404));
}
