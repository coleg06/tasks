import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { validTimeZone } from '../../shared/time-zone';
import type { TaskAppEnv } from '../app-env';
import type { Env } from '../env';
import { configuredAuthMode } from '../identity/auth-mode';
import { publicOrigin } from '../runtime/identity-config';
import { setSessionCookie } from './cookies';
import { effectivePermissionKeys } from './permissions';
import { sessionSecretIsConfigured, signSession, verifySession } from './session';

const credentials = z
  .object({
    username: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/),
    password: z
      .string()
      .max(512)
      .normalize()
      .refine((value) => {
        const length = [...value].length;
        return length >= 15 && length <= 256 && value.trim() !== '';
      }),
    timezone: z.string().refine(validTimeZone).default('UTC'),
  })
  .strict();

/** Only the Node SQLite server can install this binding. */
export type LocalAccounts = (
  action: 'login' | 'signup',
  input: z.output<typeof credentials>,
) => Promise<{ id: number; email: string } | 'throttled' | null>;

export function localSignInEnabled(env: Env) {
  return (
    configuredAuthMode(env) === 'local' &&
    typeof env.LOCAL_ACCOUNTS === 'function' &&
    sessionSecretIsConfigured(env.SESSION_SECRET)
  );
}

export function registerLocalSignIn(app: Hono<TaskAppEnv>) {
  // A Worker cannot enable registration with a string setting. Do not silently fall back to
  // another identity provider or accept cookies if a requested local backend is unavailable.
  app.use('*', async (c, next) => {
    if (configuredAuthMode(c.env) !== 'local') return next();
    const path = c.req.path;
    if (path.startsWith('/auth/') || path.startsWith('/api/')) {
      if (!localSignInEnabled(c.env)) return c.json({ error: 'local_auth_unavailable' }, 503);
      if (
        path.startsWith('/auth/') &&
        !path.startsWith('/auth/local/') &&
        path !== '/auth/logout' &&
        path !== '/auth/native/authorize'
      )
        return c.json({ error: 'not_found' }, 404);
    }
    return next();
  });

  app.post(
    '/auth/local/:action',
    bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: 'payload_too_large' }, 413) }),
    async (c) => {
      c.header('Cache-Control', 'no-store');
      const action = c.req.param('action');
      const accounts = c.env.LOCAL_ACCOUNTS;
      if (!localSignInEnabled(c.env) || !accounts || (action !== 'login' && action !== 'signup'))
        return c.json({ error: 'not_found' }, 404);
      if (action === 'signup' && c.env.TASKS_LOCAL_SIGNUP !== 'enabled')
        return c.json({ error: 'registration_closed' }, 403);
      // No session is required yet. Require an exact browser origin and a non-simple content type.
      if (c.req.header('Origin') !== publicOrigin(c.env, c.req.url))
        return c.json({ error: 'csrf_rejected' }, 403);
      if (c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
        return c.json({ error: 'json_required' }, 415);
      const parsed = credentials.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'invalid_credentials' }, 400);
      const user = await accounts(action, parsed.data);
      if (user === 'throttled') return c.json({ error: 'too_many_attempts' }, 429);
      if (!user)
        return action === 'signup'
          ? c.json({ error: 'username_taken' }, 409)
          : c.json({ error: 'invalid_credentials' }, 401);
      const permissions = await effectivePermissionKeys(c.env, user.id);
      const token = await signSession(c.env, user, permissions);
      setSessionCookie(c, token, (await verifySession(c.env, token)).exp);
      return c.json({ ok: true }, action === 'signup' ? 201 : 200);
    },
  );
}
