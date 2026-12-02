import type { Hono } from 'hono';
import { z } from 'zod';
import { tenantProfile } from '../../shared/tenant-profile';
import { base64Url } from '../auth/google';
import { mcpAvailability, mcpConfigurationProblems } from '../mcp/config';
import { sha256Hex } from '../mobile/assertion';
import { publicOrigin } from '../runtime/identity-config';
import { auditStatement, requireTasksSession, type TaskAppEnv } from '../tasks/api';

const input = z
  .object({
    name: z.string().trim().min(1).max(100),
    scope: z.enum(['read', 'read_write']).default('read'),
    expiresInDays: z.number().int().min(1).max(365).default(90),
  })
  .strict();

/** Browser-only self service; registered behind the API's session and CSRF boundary. */
export function registerMcpTokenRoutes(app: Hono<TaskAppEnv>) {
  app.use('/api/account/mcp-tokens*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (tenantProfile.tasks.apiMode !== 'legacy') {
      return c.json({ error: 'mcp_disabled' }, 404);
    }
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    if (identity.session.act || identity.auditUserId !== identity.user.id) {
      return c.json({ error: 'impersonation_not_allowed' }, 403);
    }
    c.set('taskIdentity', identity);
    await next();
  });
  app.get('/api/account/mcp-tokens', async (c) => {
    const owner = c.get('taskIdentity');
    if (!owner) return c.json({ error: 'unauthorized' }, 401);
    const result = await c.env.DB.prepare(
      `SELECT id, name, scope, created_at, expires_at, revoked_at
       FROM personal_mcp_tokens WHERE user_id = ? ORDER BY created_at DESC`,
    )
      .bind(owner.user.id)
      .all();
    const usable =
      tenantProfile.agent.enabled &&
      mcpAvailability(c.env) === 'enabled' &&
      mcpConfigurationProblems({ ...c.env, TASKS_MCP_ENABLED: 'true' }).length === 0;
    return c.json({
      tokens: result.results,
      usable,
      endpoint: `${publicOrigin(c.env, c.req.url)}/mcp`,
    });
  });
  app.post('/api/account/mcp-tokens', async (c) => {
    const owner = c.get('taskIdentity');
    if (!owner) return c.json({ error: 'unauthorized' }, 401);
    if (
      !tenantProfile.agent.enabled ||
      mcpAvailability(c.env) !== 'enabled' ||
      mcpConfigurationProblems({ ...c.env, TASKS_MCP_ENABLED: 'true' }).length > 0
    )
      return c.json({ error: 'mcp_not_configured' }, 503);
    const parsed = input.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: 'invalid_mcp_token' }, 400);
    const { name, scope, expiresInDays } = parsed.data;
    const id = crypto.randomUUID();
    const token = `tasks_pat_${base64Url(crypto.getRandomValues(new Uint8Array(32)))}`;
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = now + expiresInDays * 86400;
    const result = await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO personal_mcp_tokens
         (id, user_id, name, token_hash, scope, created_at, expires_at)
         SELECT ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM personal_mcp_tokens WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?) < 32`,
      ).bind(
        id,
        owner.user.id,
        name,
        await sha256Hex(token),
        scope,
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
        'user.mcp_token_created',
        { id, name, scope, expiresAt },
        undefined,
        true,
      ),
    ]);
    if (result[0]?.meta.changes !== 1) return c.json({ error: 'mcp_token_limit' }, 409);
    return c.json({ id, token, expiresAt }, 201);
  });
  app.delete('/api/account/mcp-tokens/:tokenId', async (c) => {
    const owner = c.get('taskIdentity');
    if (!owner) return c.json({ error: 'unauthorized' }, 401);
    const id = c.req.param('tokenId');
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE personal_mcp_tokens SET revoked_at = ?
         WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
      ).bind(Math.floor(Date.now() / 1000), id, owner.user.id),
      auditStatement(
        c,
        owner.auditUserId,
        'user',
        String(owner.user.id),
        'user.mcp_token_revoked',
        { id },
        undefined,
        true,
      ),
    ]);
    return c.body(null, 204);
  });
}
