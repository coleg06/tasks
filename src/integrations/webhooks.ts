import type { Context, Hono } from 'hono';
import type { TaskAppEnv } from '../app-env';
import { requireTasksSession } from '../identity/context';
import { placementsEnabled, taskProjectAccess } from '../persistence/task-placements';

import { hashSecret } from './ical';

/** Accept public IPv4 only; IPv6 literals and DNS answers fail closed, including mapped IPv4. */
export function isPublicAddress(address: string) {
  const parts = address.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255))
    return false;
  const [a = 0, b = 0] = parts.map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || b === 2)) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0)
  );
}
export function validateWebhookUrl(value: string) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    (url.port && url.port !== '443') ||
    host === 'localhost' ||
    /\.(localhost|local|internal|invalid)$/.test(host) ||
    host.includes(':') ||
    !host.includes('.') ||
    (/^[\d.]+$/.test(host) && !isPublicAddress(host))
  )
    throw new Error('invalid_webhook_url');
  return url;
}
export async function signWebhook(secret: string, body: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return `sha256=${Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))), (x) => x.toString(16).padStart(2, '0')).join('')}`;
}
async function encryptionKey(secret: string) {
  return crypto.subtle.importKey(
    'raw',
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)),
    'AES-GCM',
    false,
    ['encrypt', 'decrypt'],
  );
}
async function encrypt(secret: string, master: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      await encryptionKey(master),
      new TextEncoder().encode(secret),
    ),
  );
  return JSON.stringify({ iv: Array.from(iv), bytes: Array.from(bytes) });
}
async function decrypt(value: string, master: string) {
  const data = JSON.parse(value);
  return new TextDecoder().decode(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(data.iv) },
      await encryptionKey(master),
      new Uint8Array(data.bytes),
    ),
  );
}
/** DNS is resolved once and the validated answer is pinned to the TLS connection.
 * Never use ordinary fetch here: a second DNS lookup would allow rebinding.
 * No redirects; unsupported runtimes fail closed before sending a payload.
 */
export async function postWebhook(value: string, body: string, headers: Record<string, string>) {
  const url = validateWebhookUrl(value);
  const [{ lookup }, { request }] = await Promise.all([
    import('node:dns/promises'),
    import('node:https'),
  ]);
  let dnsTimer: ReturnType<typeof setTimeout> | undefined;
  const addresses = await Promise.race([
    lookup(url.hostname, { all: true }),
    new Promise<never>((_, reject) => {
      dnsTimer = setTimeout(() => reject(new Error('dns_timeout')), 2000);
    }),
  ]).finally(() => clearTimeout(dnsTimer));
  if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address)))
    throw new Error('unsafe_webhook_address');
  const address = addresses[0];
  if (!address) throw new Error('unsafe_webhook_address');
  return new Promise<number>((resolve, reject) => {
    const req = request(
      url.href,
      {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          'Content-Length': String(new TextEncoder().encode(body).length),
        },
        agent: false,
        family: 4,
        lookup: (_hostname, _options, callback) => callback(null, address.address, 4),
      },
      (res) => {
        res.destroy();
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) reject(new Error('redirect_rejected'));
        else resolve(status);
      },
    );
    const timer = setTimeout(() => req.destroy(new Error('webhook_timeout')), 5000);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
    req.end(body);
  });
}
const events = ['task.created', 'task.updated'];
export function registerWebhookRoutes(app: Hono<TaskAppEnv>) {
  app.on(['GET', 'POST', 'PATCH', 'DELETE'], '/api/account/webhooks', async (c) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    c.header('Cache-Control', 'no-store');
    const userId = identity.user.id;
    if (c.req.method === 'GET')
      return c.json({
        webhooks: (
          await c.env.DB.prepare(
            'SELECT webhook_key,name,url,events_json,enabled,last_status_code,last_error,last_delivered_at FROM user_webhooks WHERE user_id=?',
          )
            .bind(userId)
            .all()
        ).results,
      });
    const body = await c.req.json();
    if (c.req.method === 'DELETE') {
      if (typeof body.key !== 'string') return c.json({ error: 'invalid_key' }, 400);
      await c.env.DB.prepare('DELETE FROM user_webhooks WHERE webhook_key=? AND user_id=?')
        .bind(body.key, userId)
        .run();
      return c.json({ ok: true });
    }
    const current =
      c.req.method === 'PATCH'
        ? await c.env.DB.prepare('SELECT * FROM user_webhooks WHERE webhook_key=? AND user_id=?')
            .bind(typeof body.key === 'string' ? body.key : '', userId)
            .first<{ name: string; url: string; events_json: string; enabled: number }>()
        : null;
    if (c.req.method === 'PATCH' && !current) return c.notFound();
    const name = body.name ?? current?.name;
    const url = body.url ?? current?.url;
    const selected = body.events ?? (current ? JSON.parse(current.events_json) : events);
    const enabled = body.enabled ?? Boolean(current?.enabled ?? true);
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 100 ||
      typeof url !== 'string' ||
      url.length > 2048 ||
      typeof enabled !== 'boolean' ||
      !Array.isArray(selected) ||
      !selected.length ||
      selected.some((e) => !events.includes(e))
    )
      return c.json({ error: 'invalid_webhook' }, 400);
    try {
      validateWebhookUrl(url);
    } catch {
      return c.json({ error: 'invalid_webhook_url' }, 400);
    }
    if (current) {
      await c.env.DB.prepare(
        'UPDATE user_webhooks SET name=?,url=?,events_json=?,enabled=?,updated_at=? WHERE webhook_key=? AND user_id=?',
      )
        .bind(
          name,
          url,
          JSON.stringify(selected),
          enabled ? 1 : 0,
          new Date().toISOString(),
          body.key,
          userId,
        )
        .run();
      return c.json({ ok: true });
    }
    if (!c.env.SESSION_SECRET) return c.json({ error: 'webhook_signing_unconfigured' }, 503);
    const count = await c.env.DB.prepare('SELECT count(*) AS n FROM user_webhooks WHERE user_id=?')
      .bind(userId)
      .first<{ n: number }>();
    if ((count?.n ?? 0) >= 5) return c.json({ error: 'webhook_limit' }, 409);
    const key = crypto.randomUUID(),
      secret = crypto.randomUUID() + crypto.randomUUID();
    try {
      await c.env.DB.prepare(
        'INSERT INTO user_webhooks (webhook_key,user_id,name,url,secret_hash,signing_secret_encrypted,events_json,enabled) VALUES (?,?,?,?,?,?,?,?)',
      )
        .bind(
          key,
          userId,
          name,
          url,
          await hashSecret(secret),
          await encrypt(secret, c.env.SESSION_SECRET),
          JSON.stringify(selected),
          enabled ? 1 : 0,
        )
        .run();
    } catch (error) {
      if (String(error).includes('webhook_limit')) return c.json({ error: 'webhook_limit' }, 409);
      throw error;
    }
    return c.json({ key, secret }, 201);
  });
}
export async function deliverTaskWebhooks(c: Context<TaskAppEnv>, taskKey: string, event: string) {
  if (!c.env.SESSION_SECRET) return;
  const ready = await c.env.DB.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'user_webhooks'",
  ).first<{ ok: number }>();
  if (!ready?.ok) return;
  const hooks = await c.env.DB.prepare(
    `SELECT h.id,h.url,h.signing_secret_encrypted FROM user_webhooks h JOIN users owner ON owner.id=h.user_id WHERE h.enabled=1 AND owner.status='active' AND EXISTS (SELECT 1 FROM json_each(h.events_json) WHERE value=?)`,
  )
    .bind(event)
    .all<{ id: number; url: string; signing_secret_encrypted: string }>();
  for (const hook of hooks.results) {
    // Recheck live membership immediately before delivery; do not send actor-visible details.
    const task = await c.env.DB.prepare(
      `SELECT t.task_key,t.title,t.status,t.due_date,t.version FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.task_key=? AND t.archived_at IS NULL AND p.archived_at IS NULL AND ${taskProjectAccess(placementsEnabled(c.env))}`,
    )
      .bind(
        taskKey,
        (
          await c.env.DB.prepare('SELECT user_id FROM user_webhooks WHERE id=? AND enabled=1')
            .bind(hook.id)
            .first<{ user_id: number }>()
        )?.user_id ?? -1,
      )
      .first();
    if (!task) continue;
    let status: number | null = null,
      error: string | null = null;
    try {
      const body = JSON.stringify({ event, task });
      status = await postWebhook(hook.url, body, {
        'X-Tasks-Event': event,
        'X-Tasks-Delivery': crypto.randomUUID(),
        'X-Tasks-Signature': await signWebhook(
          await decrypt(hook.signing_secret_encrypted, c.env.SESSION_SECRET),
          body,
        ),
      });
      if (status < 200 || status >= 300) error = 'http_error';
    } catch {
      error = 'delivery_failed';
    }
    await c.env.DB.prepare(
      'UPDATE user_webhooks SET last_status_code=?,last_error=?,last_delivered_at=? WHERE id=?',
    )
      .bind(status, error, new Date().toISOString(), hook.id)
      .run();
  }
}
