import type { Hono } from 'hono';
import { z } from 'zod';
import { tenantProfile } from '../../shared/tenant-profile';
import { base64Url } from '../auth/google';
import type { Env } from '../env';
import { mcpAvailability, mcpConfigurationProblems } from '../mcp/config';
import { sha256Hex } from '../mobile/assertion';
import { publicOrigin } from '../runtime/identity-config';
import { auditStatement, requireTasksSession, type TaskAppEnv } from '../tasks/api';

const input = z
  .object({
    name: z.string().trim().min(1).max(100),
    scope: z.enum(['read', 'read_write', 'read_tasks']).default('read'),
    expiresInDays: z.number().int().min(1).max(365).default(90),
  })
  .strict();

/** Browser-only self service; registered behind the API's session and CSRF boundary. */
export function registerPersonalTokenRoutes(app: Hono<TaskAppEnv>, kind: 'mcp' | 'api') {
  // The caller supplies a fixed kind at registration. No request data selects a table,
  // token prefix, endpoint or audit action. Neither credential can authorize the other API.
  const mcp = kind === 'mcp';
  const path = mcp ? '/api/account/mcp-tokens' : '/api/account/api-keys';
  const table = mcp ? 'personal_mcp_tokens' : 'personal_api_keys';
  const prefix = mcp ? 'tasks_pat_' : 'tasks_api_';
  const label = mcp ? 'mcp_token' : 'api_key';
  const usable = (env: Env) =>
    !mcp ||
    (tenantProfile.agent.enabled &&
      mcpAvailability(env) === 'enabled' &&
      mcpConfigurationProblems({ ...env, TASKS_MCP_ENABLED: 'true' }).length === 0);

  app.use(`${path}*`, async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (tenantProfile.tasks.apiMode !== 'legacy') {
      return c.json({ error: 'not_found' }, 404);
    }
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    if (identity.session.act || identity.auditUserId !== identity.user.id) {
      return c.json({ error: 'impersonation_not_allowed' }, 403);
    }
    c.set('taskIdentity', identity);
    await next();
  });
  app.get(path, async (c) => {
    const owner = c.get('taskIdentity');
    if (!owner) return c.json({ error: 'unauthorized' }, 401);
    const result = await c.env.DB.prepare(
      `SELECT id, name, ${mcp ? 'scope' : "CASE WHEN read_tasks = 1 THEN 'read_tasks' ELSE scope END AS scope"}, created_at, expires_at, revoked_at
       FROM ${table} WHERE user_id = ? ORDER BY created_at DESC`,
    )
      .bind(owner.user.id)
      .all();
    return c.json({
      tokens: result.results,
      usable: usable(c.env),
      endpoint: `${publicOrigin(c.env, c.req.url)}${mcp ? '/mcp' : '/api/personal/v1/tasks'}`,
    });
  });
  app.post(path, async (c) => {
    const owner = c.get('taskIdentity');
    if (!owner) return c.json({ error: 'unauthorized' }, 401);
    if (!usable(c.env)) return c.json({ error: 'mcp_not_configured' }, 503);
    const parsed = input.safeParse(await c.req.json());
    if (!parsed.success || (mcp && parsed.data.scope === 'read_tasks'))
      return c.json({ error: `invalid_${label}` }, 400);
    const { name, scope, expiresInDays } = parsed.data;
    const id = crypto.randomUUID();
    const token = `${prefix}${base64Url(crypto.getRandomValues(new Uint8Array(32)))}`;
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = now + expiresInDays * 86400;
    const result = await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO ${table}
         (id, user_id, name, token_hash, scope${mcp ? '' : ', read_tasks'}, created_at, expires_at)
         SELECT ?, ?, ?, ?, ?${mcp ? '' : ', ?'}, ?, ? WHERE (SELECT COUNT(*) FROM ${table} WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?) < 32`,
      ).bind(
        id,
        owner.user.id,
        name,
        await sha256Hex(token),
        scope === 'read_tasks' ? 'read' : scope,
        ...(mcp ? [] : [Number(scope === 'read_tasks')]),
        now,
        expiresAt,
        owner.user.id,
        now,
      ),
      auditStatement(
        c,
        owner.auditUserId,
        'user',
        String(owner.user.id),
        `user.${label}_created`,
        { id, name, scope, expiresAt },
        undefined,
        true,
      ),
    ]);
    if (result[0]?.meta.changes !== 1) return c.json({ error: `${label}_limit` }, 409);
    return c.json({ id, token, expiresAt }, 201);
  });
  app.delete(`${path}/:tokenId`, async (c) => {
    const owner = c.get('taskIdentity');
    if (!owner) return c.json({ error: 'unauthorized' }, 401);
    const id = c.req.param('tokenId');
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE ${table} SET revoked_at = ?
         WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
      ).bind(Math.floor(Date.now() / 1000), id, owner.user.id),
      auditStatement(
        c,
        owner.auditUserId,
        'user',
        String(owner.user.id),
        `user.${label}_revoked`,
        { id },
        undefined,
        true,
      ),
    ]);
    return c.body(null, 204);
  });
}
