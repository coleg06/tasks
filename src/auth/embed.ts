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
  given_name?: string;
  family_name?: string;
};

/** Optional display-name claims: printable, at most 100 characters; anything else is refused. */
function validName(value: unknown) {
  return (
    value === undefined ||
    (typeof value === 'string' &&
      value.length <= 100 &&
      value === value.trim() &&
      ![...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))
  );
}

const hexColor = /^#[0-9a-fA-F]{3,8}$/;
function paletteColor(value: string, fallback: string) {
  return hexColor.test(value) ? value : fallback;
}

/**
 * Minimal, self-contained page for the embedded sign-in handoff and its errors. It follows the
 * tenant palette and the viewer's light/dark preference so the frame never flashes unstyled.
 */
export function embedDocument(options: {
  title: string;
  body: string;
  styleNonce: string;
  scriptNonce?: string;
  script?: string;
}) {
  const light = tenantProfile.branding.light;
  const dark = tenantProfile.branding.dark;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${options.title}</title><style nonce="${options.styleNonce}">
:root{color-scheme:light dark;--bg:#fbfcfd;--text:#132238;--muted:#506274;--border:#d9e3ec;--accent:${paletteColor(light.accent, '#2f5d8a')};--on-accent:${paletteColor(light.onAccent, '#ffffff')}}
@media (prefers-color-scheme:dark){:root{--bg:#0e141c;--text:#eaf1f8;--muted:#a8b8c8;--border:#2a3746;--accent:${paletteColor(dark.accent, '#7ca7cf')};--on-accent:${paletteColor(dark.onAccent, '#0b1520')}}}
*{box-sizing:border-box}html,body{height:100%;margin:0}
body{display:flex;align-items:center;justify-content:center;padding:24px;background:var(--bg);color:var(--text);font:14px/1.45 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;text-align:center}
main{display:flex;flex-direction:column;align-items:center;gap:12px;max-width:320px}
p{margin:0;color:var(--muted)}
.status{display:flex;align-items:center;gap:10px;opacity:0;animation:appear .2s ease .4s forwards}
.spinner{width:18px;height:18px;border:2px solid var(--border);border-top-color:var(--accent);border-radius:50%;animation:spin .8s linear infinite}
a.button{display:inline-block;padding:7px 14px;border-radius:8px;background:var(--accent);color:var(--on-accent);font-weight:600;text-decoration:none}
a.button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
[hidden]{display:none!important}
@keyframes spin{to{transform:rotate(360deg)}}@keyframes appear{to{opacity:1}}
@media (prefers-reduced-motion:reduce){.spinner{animation-duration:2.4s}.status{animation-delay:0s}}
</style></head><body><main>${options.body}</main>${
    options.script ? `<script nonce="${options.scriptNonce}">${options.script}</script>` : ''
  }</body></html>`;
}

/** Strict page CSP: only the nonce'd style (and script, if any) may run. */
export function embedDocumentPolicy(styleNonce: string, scriptNonce?: string) {
  return `default-src 'none'; style-src 'nonce-${styleNonce}'; ${
    scriptNonce ? `script-src 'nonce-${scriptNonce}'; ` : ''
  }form-action 'self'; base-uri 'none'`;
}

export function embedErrorPage(context: Context<TaskAppEnv>, status: 403 | 413) {
  const styleNonce = base64Url(crypto.getRandomValues(new Uint8Array(16)));
  context.header('Content-Security-Policy', embedDocumentPolicy(styleNonce));
  return context.html(
    embedDocument({
      title: 'Sign-in unavailable',
      styleNonce,
      body: '<p>Tasks couldn’t sign you in here.</p><a class="button" href="/" target="_blank" rel="noopener noreferrer">Open Tasks in a new tab</a>',
    }),
    status,
  );
}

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
    !validName(value.given_name) ||
    !validName(value.family_name) ||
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
  const styleNonce = base64Url(crypto.getRandomValues(new Uint8Array(16)));
  setCookie(context, EMBED_NONCE_COOKIE, nonce, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/auth/embed',
    maxAge: 120,
  });
  const ancestors = embedFrameAncestors(context.env.TASKS_EMBED_FRAME_ANCESTORS);
  context.header('Content-Security-Policy', embedDocumentPolicy(styleNonce, scriptNonce));
  const config = JSON.stringify({
    ancestors,
    binding: await embedBinding(nonce),
    next: safeReturnTo(context.req.query('next')),
  }).replaceAll('<', '\\u003c');
  return context.html(
    embedDocument({
      title: 'Signing in',
      styleNonce,
      scriptNonce,
      body: '<div class="status" role="status"><span class="spinner" aria-hidden="true"></span><p>Signing in…</p></div><a id="fallback" class="button" hidden href="/" target="_blank" rel="noopener noreferrer">Open Tasks in a new tab</a>',
      script: `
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
  `,
    }),
  );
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
        firstName: claims.given_name ?? '',
        lastName: claims.family_name ?? '',
        photoUrl: null,
        subject: null,
      });
      user = await resolveGatewayUser(context.env, { ...claims, request_id: requestId });
    }
    await reserveEmbedGrant(context.env, claims, user.id);
    if (claims.given_name || claims.family_name) {
      // Fill names only where none are recorded; Google sign-in remains the source of truth.
      await context.env.DB.prepare(
        `UPDATE users SET first_name = ?, last_name = ?
         WHERE id = ? AND trim(coalesce(first_name, '')) = '' AND trim(coalesce(last_name, '')) = ''`,
      )
        .bind(claims.given_name ?? '', claims.family_name ?? '', user.id)
        .run();
    }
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
    return embedErrorPage(context, 403);
  }
}
