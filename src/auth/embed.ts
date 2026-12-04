import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { isTenantHostedEmail, tenantProfile } from '../../shared/tenant-profile';
import type { TaskAppEnv } from '../app-env';
import type { Env } from '../env';
import { usesEnvTrustedUpstream } from '../identity/auth-mode';
import { recordOperationalEvent, requestIdFor } from '../logging';
import { GatewayAssertionError, resolveGatewayUser, sha256Hex } from '../mobile/assertion';
import { publicOrigin } from '../runtime/identity-config';
import { setSessionCookie } from './cookies';
import { embedFrameAncestors } from './embed-config';
import { base64Url } from './google';
import { effectivePermissionKeys } from './permissions';
import { admitVerifiedSignIn, provisionSignedInUser } from './provision';
import { safeReturnTo, signSession, verifySession } from './session';

type EmbedGrant = {
  v: 1;
  iss: 'portal';
  aud: string;
  env: string;
  sub: string;
  email: string;
  jti: string;
  bnd: string;
  iat: number;
  exp: number;
};

function decode(value: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('invalid_grant');
  return Uint8Array.from(
    atob(
      value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (value.length % 4)) % 4),
    ),
    (char) => char.charCodeAt(0),
  );
}

export async function verifyEmbedGrant(
  token: string,
  publicKey: string,
  origin: string,
  environment: string,
  now = Math.floor(Date.now() / 1000),
): Promise<EmbedGrant> {
  if (token.length > 8192) throw new Error('invalid_grant');
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error('invalid_grant');
  const keyBytes = decode(publicKey);
  const signature = decode(parts[1]);
  if (keyBytes.length !== 32 || signature.length !== 64) throw new Error('invalid_grant');
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'Ed25519' }, false, [
    'verify',
  ]);
  if (!(await crypto.subtle.verify('Ed25519', key, signature, new TextEncoder().encode(parts[0]))))
    throw new Error('invalid_grant');
  const value = JSON.parse(
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(decode(parts[0])),
  ) as Partial<EmbedGrant> | null;
  if (
    value?.v !== 1 ||
    value.iss !== 'portal' ||
    value.aud !== origin ||
    value.env !== environment ||
    typeof value.sub !== 'string' ||
    !/^[1-9][0-9]{0,18}$/.test(value.sub) ||
    !Number.isSafeInteger(Number(value.sub)) ||
    typeof value.email !== 'string' ||
    value.email !== value.email.trim().toLowerCase() ||
    !isTenantHostedEmail(value.email) ||
    value.email === tenantProfile.agent.email.toLowerCase() ||
    typeof value.bnd !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(value.bnd) ||
    base64Url(decode(value.bnd)) !== value.bnd ||
    typeof value.jti !== 'string' ||
    value.jti.length > 256 ||
    decode(value.jti).length < 16 ||
    !Number.isSafeInteger(value.iat) ||
    !Number.isSafeInteger(value.exp) ||
    Number(value.exp) <= Number(value.iat) ||
    Number(value.exp) - Number(value.iat) > 60 ||
    Number(value.iat) > now + 30 ||
    Number(value.exp) <= now - 30
  )
    throw new Error('invalid_grant');
  return value as EmbedGrant;
}

/** Atomic single-use reservation in the existing expiring gateway replay ledger. No new schema. */
export async function reserveEmbedGrant(env: Env, claims: EmbedGrant, userId: number) {
  await env.DB.prepare('DELETE FROM mobile_gateway_requests WHERE expires_at < ?')
    .bind(Math.floor(Date.now() / 1000) - 60)
    .run();
  const result = await env.DB.prepare(`INSERT OR IGNORE INTO mobile_gateway_requests
    (request_id, user_id, portal_user_id, expires_at) VALUES (?, ?, ?, ?)`)
    .bind(`embed:${await sha256Hex(claims.jti)}`, userId, Number(claims.sub), claims.exp + 30)
    .run();
  if (result.meta.changes !== 1) throw new Error('grant_replayed');
}

export const EMBED_NONCE_COOKIE = `${tenantProfile.security.cookiePrefix}_embed_nonce`;

export async function embedBinding(nonce: string) {
  return base64Url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce))),
  );
}

export async function embedStart(context: Context<TaskAppEnv>) {
  context.header('Cache-Control', 'no-store');
  context.header('Referrer-Policy', 'no-referrer');
  if (!context.env.TASKS_EMBED_GRANT_PUBLIC_KEY) return context.json({ error: 'not_found' }, 404);
  const nonce = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const scriptNonce = base64Url(crypto.getRandomValues(new Uint8Array(16)));
  setCookie(context, EMBED_NONCE_COOKIE, nonce, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/auth/embed',
    maxAge: 120,
  });
  const ancestors = embedFrameAncestors(context.env.TASKS_EMBED_FRAME_ANCESTORS);
  context.header(
    'Content-Security-Policy',
    `default-src 'none'; script-src 'nonce-${scriptNonce}'; form-action 'self'; base-uri 'none'`,
  );
  const config = JSON.stringify({
    ancestors,
    binding: await embedBinding(nonce),
    next: safeReturnTo(context.req.query('next')),
  }).replaceAll('<', '\\u003c');
  return context.html(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Signing in</title><body><p>Signing in…</p><a id="fallback" hidden href="/" target="_blank" rel="noopener noreferrer">Open Tasks in a new tab</a><script nonce="${scriptNonce}">
  const config = ${config};
  let submitted = false;
  window.addEventListener('message', (event) => {
    if (submitted || event.source !== window.parent || !config.ancestors.includes(event.origin) || !event.data || event.data.type !== 'tasks-embed:grant' || typeof event.data.grant !== 'string' || event.data.grant.length > 8192) return;
    submitted = true;
    const form = document.createElement('form'); form.method = 'POST'; form.action = '/auth/embed';
    for (const [name, value] of Object.entries({ grant: event.data.grant, next: config.next })) {
      const input = document.createElement('input'); input.type = 'hidden'; input.name = name; input.value = value; form.append(input);
    }
    document.body.append(form); form.submit();
  });
  for (const origin of config.ancestors) window.parent.postMessage({type: 'tasks-embed:challenge', binding: config.binding, next: config.next}, origin);
  setTimeout(() => { document.getElementById('fallback').hidden = false; }, 15000);
  </script></body></html>`);
}

export function clearEmbedNonce(context: Context<TaskAppEnv>) {
  deleteCookie(context, EMBED_NONCE_COOKIE, {
    path: '/auth/embed',
    secure: true,
    httpOnly: true,
    sameSite: 'Lax',
  });
}

export async function embedSignIn(context: Context<TaskAppEnv>) {
  context.header('Cache-Control', 'no-store');
  context.header('Referrer-Policy', 'no-referrer');
  const nonce = getCookie(context, EMBED_NONCE_COOKIE);
  clearEmbedNonce(context);
  if (!context.env.TASKS_EMBED_GRANT_PUBLIC_KEY) return context.json({ error: 'not_found' }, 404);
  const requestId = requestIdFor(context);
  try {
    if (usesEnvTrustedUpstream(context.env)) throw new Error('session_signin_disabled');
    if (context.req.header('Content-Type')?.split(';')[0] !== 'application/x-www-form-urlencoded')
      throw new Error('invalid_form');
    const body = await context.req.parseBody();
    if (typeof body.grant !== 'string' || !nonce || !/^[A-Za-z0-9_-]{43}$/.test(nonce))
      throw new Error('missing_nonce');
    const claims = await verifyEmbedGrant(
      body.grant,
      context.env.TASKS_EMBED_GRANT_PUBLIC_KEY,
      publicOrigin(context.env, context.req.url),
      context.env.ENVIRONMENT,
    );
    if (claims.bnd !== (await embedBinding(nonce))) throw new Error('binding_mismatch');
    let user: Awaited<ReturnType<typeof resolveGatewayUser>>;
    try {
      user = await resolveGatewayUser(context.env, { ...claims, request_id: requestId });
    } catch (error) {
      if (!(error instanceof GatewayAssertionError) || error.code !== 'tasks_user_not_found')
        throw error;
      // Only a genuinely new identity is eligible; disabled and colliding rows must stay refused.
      const existing = await context.env.DB.prepare(
        'SELECT id FROM users WHERE lower(trim(email)) = ?',
      )
        .bind(claims.email)
        .first();
      if (existing) throw error;
      await admitVerifiedSignIn(context.env, {
        email: claims.email,
        firstName: '',
        lastName: '',
        photoUrl: null,
        subject: null,
      });
      user = await resolveGatewayUser(context.env, { ...claims, request_id: requestId });
    }
    await reserveEmbedGrant(context.env, claims, user.id);
    await provisionSignedInUser(context.env, user);
    const permissions = await effectivePermissionKeys(context.env, user.id);
    const token = await signSession(context.env, user, permissions);
    await context.env.DB.prepare(`INSERT INTO audit_events
      (actor_user_id, entity_type, entity_key, action, changes_json, request_id)
      VALUES (?, 'user', ?, 'auth.embed_signed_in', '{}', ?)`)
      .bind(user.id, String(user.id), requestId)
      .run();
    setSessionCookie(context, token, (await verifySession(context.env, token)).exp);
    return context.redirect(
      safeReturnTo(typeof body.next === 'string' ? body.next : undefined),
      303,
    );
  } catch {
    await recordOperationalEvent(context.env, {
      event: 'auth.embed_refused',
      source: 'auth',
      requestId,
      path: '/auth/embed',
      statusCode: 403,
      message: 'Embed sign-in refused.',
    });
    return context.html(
      '<!doctype html><html lang="en"><meta charset="utf-8"><title>Sign-in unavailable</title><body><p>Tasks sign-in could not be completed.</p><a href="/" target="_blank" rel="noopener noreferrer">Open Tasks in a new tab</a></body></html>',
      403,
    );
  }
}
