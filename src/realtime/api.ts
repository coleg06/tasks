import type { Context } from 'hono';
import { tenantProfile } from '../../shared/tenant-profile';
import type { TaskAppEnv } from '../app-env';
import type { Env } from '../env';
import { requireTasksSession } from '../identity/context';
import { D1_PROJECT_ACCESS } from '../persistence/d1-task-backend';
import { placementsEnabled } from '../persistence/task-placements';
import type { RealtimeInvalidation } from '../platform/ports';
import { publicOrigin } from '../runtime/identity-config';

type AppContext = Context<TaskAppEnv>;

export function workspaceHub(env: Env) {
  return env.WORKSPACE_HUB?.get(env.WORKSPACE_HUB.idFromName(tenantProfile.workspaceKey));
}

export async function realtimeEvents(context: AppContext) {
  const identity = await requireTasksSession(context);
  if (!identity) return context.json({ error: 'unauthorized' }, 401);
  const origin = context.req.header('Origin');
  // Same-origin EventSource GETs may omit Origin; Fetch Metadata is browser-controlled.
  if (
    origin
      ? origin !== publicOrigin(context.env, context.req.url)
      : context.req.header('Sec-Fetch-Site') !== 'same-origin'
  ) {
    return context.json({ error: 'origin_not_allowed' }, 403);
  }
  const hub = context.env.REALTIME_HUB;
  if (!hub) {
    const durable = workspaceHub(context.env);
    return durable
      ? durable.fetch(context.req.raw)
      : context.json({ error: 'realtime_unavailable' }, 503);
  }
  return hub.subscribe(context.req.raw, async (event) => {
    const current = await requireTasksSession(context);
    if (!current || current.user.id !== identity.user.id) return false;
    const active = await context.env.DB.prepare(
      "SELECT id FROM users WHERE id = ? AND status = 'active'",
    )
      .bind(current.user.id)
      .first();
    if (!active) return false;
    if (event?.scope === 'user' && event.userId !== current.user.id) return false;
    // Every event must name a project; never turn a missing key into a workspace broadcast.
    if (!event) return true;
    if (!event.projectKey) return false;
    return Boolean(
      await context.env.DB.prepare(
        `SELECT p.id FROM projects p JOIN workspaces w ON w.id = p.workspace_id
       WHERE w.workspace_key = ? AND p.project_key = ? AND p.archived_at IS NULL
       AND ${D1_PROJECT_ACCESS}`,
      )
        .bind(tenantProfile.workspaceKey, event.projectKey, current.user.id)
        .first(),
    );
  });
}

/** Called after the write commits. A best-effort hint must never turn a saved edit into an error. */
export async function publishInvalidation(
  context: AppContext,
  entityType: RealtimeInvalidation['entityType'],
  entityKey: string,
  projectKey?: string,
) {
  try {
    const hub = context.env.REALTIME_HUB ?? workspaceHub(context.env);
    if (!hub) return;
    if (!projectKey && entityType !== 'project') {
      projectKey = (
        await context.env.DB.prepare(
          'SELECT p.project_key FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.task_key = ?',
        )
          .bind(entityKey)
          .first<{ project_key: string }>()
      )?.project_key;
    }
    projectKey = entityType === 'project' ? entityKey : projectKey;
    if (!projectKey) return;
    if (placementsEnabled(context.env) && entityType !== 'project') {
      const placed = await context.env.DB.prepare(
        `SELECT p.project_key FROM active_task_placements x JOIN projects p ON p.id=x.project_id JOIN tasks t ON t.id=x.task_id WHERE t.task_key=? AND p.archived_at IS NULL`,
      )
        .bind(entityKey)
        .all<{ project_key: string }>();
      for (const row of placed.results)
        await hub.publish({
          scope: 'project',
          projectKey: row.project_key,
          entityType,
          entityKey,
          updatedAt: new Date().toISOString(),
        });
    }
    await hub.publish({
      scope: 'project',
      projectKey,
      entityType,
      entityKey,
      updatedAt: new Date().toISOString(),
    });
  } catch {
    console.warn('Realtime invalidation failed');
  }
}
