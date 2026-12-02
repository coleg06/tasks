import type { Hono } from 'hono';
import { tenantProfile } from '../../shared/tenant-profile';
import { ensureNativeSessionIds } from '../mobile/native-session-storage';
import { auditStatement, requireTasksSession, type TaskAppEnv } from '../tasks/api';

/** Owner-only browser management stays available when native sign-in is switched off. */
export function registerNativeSessionRoutes(app: Hono<TaskAppEnv>) {
  app.use('/api/account/native-sessions*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (tenantProfile.tasks.apiMode !== 'legacy') return c.json({ error: 'not_found' }, 404);
    const identity = await requireTasksSession(c);
    if (!identity) return c.json({ error: 'unauthorized' }, 401);
    if (identity.session.act || identity.auditUserId !== identity.user.id) {
      return c.json({ error: 'impersonation_not_allowed' }, 403);
    }
    c.set('taskIdentity', identity);
    await next();
  });
  app.get('/api/account/native-sessions', async (c) => {
    const owner = c.get('taskIdentity');
    if (!owner) return c.json({ error: 'unauthorized' }, 401);
    await ensureNativeSessionIds(c.env, owner.user.id);
    const result = await c.env.DB.prepare(
      'SELECT ids.id, t.created_at, t.expires_at FROM native_access_tokens t JOIN native_session_ids ids ON ids.token_hash = t.token_hash WHERE t.user_id = ? AND t.expires_at > ? ORDER BY t.created_at DESC',
    )
      .bind(owner.user.id, Math.floor(Date.now() / 1000))
      .all();
    return c.json({ sessions: result.results });
  });
  app.delete('/api/account/native-sessions/:sessionId', async (c) => {
    const owner = c.get('taskIdentity');
    if (!owner) return c.json({ error: 'unauthorized' }, 401);
    const id = c.req.param('sessionId');
    await ensureNativeSessionIds(c.env, owner.user.id);
    await c.env.DB.batch([
      c.env.DB.prepare(
        'DELETE FROM native_access_tokens WHERE token_hash IN (SELECT token_hash FROM native_session_ids WHERE id = ?) AND user_id = ?',
      ).bind(id, owner.user.id),
      auditStatement(
        c,
        owner.auditUserId,
        'user',
        String(owner.user.id),
        'user.native_session_revoked',
        { id },
        undefined,
        true,
      ),
    ]);
    return c.body(null, 204);
  });
}
