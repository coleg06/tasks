import type { Hono } from 'hono';
import { z } from 'zod';
import { requireTasksSession, type TaskAppEnv } from '../tasks/api';

/** Subscription storage never fetches endpoints. IP literals and local DNS namespaces are refused. */
export function isPublicPushEndpoint(value: string) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      (!url.port || url.port === '443') &&
      host.includes('.') &&
      !host.includes(':') &&
      !/^[\d.]+$/.test(host) &&
      !/(^|\.)(localhost|local|internal|lan|home|test|invalid|onion)$/.test(host) &&
      !/(^|\.)(nip\.io|sslip\.io|localtest\.me)$/.test(host)
    );
  } catch {
    return false;
  }
}
const subscriptionSchema = z.discriminatedUnion('channel', [
  z
    .object({
      channel: z.literal('web_push'),
      endpoint: z.string().max(4096).refine(isPublicPushEndpoint),
      keys: z
        .object({
          p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
          auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
        })
        .strict(),
      deviceLabel: z.string().max(100).default(''),
    })
    .strict(),
  z
    .object({
      channel: z.literal('apns'),
      endpoint: z.string().regex(/^[a-fA-F0-9]{64}$/),
      deviceLabel: z.string().max(100).default(''),
    })
    .strict(),
]);
export function registerPushRoutes(app: Hono<TaskAppEnv>) {
  app.get('/api/account/push-subscriptions', async (c) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    const rows = await c.env.DB.prepare(
      `SELECT subscription_key, channel, device_label, created_at, last_delivered_at FROM push_subscriptions WHERE user_id = ? AND revoked_at IS NULL ORDER BY id`,
    )
      .bind(identity.user.id)
      .all();
    return c.json({ subscriptions: rows.results, deliveryEnabled: false });
  });
  app.post('/api/account/push-subscriptions', async (c) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    const parsed = subscriptionSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_push_subscription' }, 400);
    const data = parsed.data;
    const row =
      await c.env.DB.prepare(`INSERT INTO push_subscriptions (subscription_key, user_id, channel, endpoint, keys_json, device_label)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, endpoint) WHERE revoked_at IS NULL DO UPDATE SET channel = excluded.channel, keys_json = excluded.keys_json, device_label = excluded.device_label, updated_at = excluded.updated_at RETURNING subscription_key`)
        .bind(
          crypto.randomUUID(),
          identity.user.id,
          data.channel,
          data.endpoint,
          'keys' in data ? JSON.stringify(data.keys) : null,
          data.deviceLabel,
        )
        .first();
    return c.json({ subscription: row }, 201);
  });
  app.delete('/api/account/push-subscriptions', async (c) => {
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    const parsed = z
      .object({ subscriptionKey: z.string().min(1).max(100) })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_subscription_key' }, 400);
    const row = await c.env.DB.prepare(
      `UPDATE push_subscriptions SET revoked_at = ?, updated_at = ? WHERE subscription_key = ? AND user_id = ? AND revoked_at IS NULL RETURNING subscription_key`,
    )
      .bind(
        new Date().toISOString(),
        new Date().toISOString(),
        parsed.data.subscriptionKey,
        identity.user.id,
      )
      .first();
    return row ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404);
  });
}
