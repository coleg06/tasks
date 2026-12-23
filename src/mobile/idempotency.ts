import type { Context } from 'hono';
import { taskAccessContext } from '../identity/context';
import { D1TaskReadBackend } from '../persistence/d1-task-backend';
import {
  D1_PROJECT_EDIT_ACCESS,
  placementsEnabled,
  visibleMentionUserIds,
} from '../persistence/task-placements';
import type { TaskAppEnv } from '../tasks/api';
import { sha256Hex } from './assertion';

const keyPattern = /^[A-Za-z0-9._:-]{8,128}$/;

async function releaseReservation(
  context: Context<TaskAppEnv>,
  userId: number,
  scope: string,
  key: string,
) {
  await context.env.DB.prepare(
    `DELETE FROM mobile_idempotency_keys
     WHERE user_id = ? AND scope = ? AND idempotency_key = ?`,
  )
    .bind(userId, scope, key)
    .run();
}

export async function withMobileIdempotency(
  context: Context<TaskAppEnv>,
  operation: () => Promise<Response>,
  identity = context.get('taskIdentity'),
) {
  const userId = identity?.user.id;
  if (!userId) return context.json({ error: 'unauthorized' }, 401);
  const key = context.req.header('Idempotency-Key') ?? '';
  if (!keyPattern.test(key)) return context.json({ error: 'invalid_idempotency_key' }, 400);

  const url = new URL(context.req.url);
  const requestHash = await sha256Hex(
    [
      context.req.method.toUpperCase(),
      url.pathname,
      url.search.slice(1),
      await sha256Hex(await context.req.raw.clone().arrayBuffer()),
      context.req.header('If-Match') ?? '',
    ].join('\n'),
  );
  const scope = `${context.req.method.toUpperCase()}:${url.pathname}`;
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + 7 * 24 * 60 * 60;

  await context.env.DB.prepare('DELETE FROM mobile_idempotency_keys WHERE expires_at < ?')
    .bind(now)
    .run();
  const reservation = await context.env.DB.prepare(
    `INSERT OR IGNORE INTO mobile_idempotency_keys
       (user_id, scope, idempotency_key, request_hash, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(userId, scope, key, requestHash, expiresAt)
    .run();

  if (reservation.meta.changes !== 1) {
    const existing = await context.env.DB.prepare(
      `SELECT request_hash, status, response_status, response_body
       FROM mobile_idempotency_keys
       WHERE user_id = ? AND scope = ? AND idempotency_key = ?`,
    )
      .bind(userId, scope, key)
      .first<{
        request_hash: string;
        status: string;
        response_status: number | null;
        response_body: string | null;
      }>();
    if (!existing || existing.request_hash !== requestHash) {
      return context.json({ error: 'idempotency_key_reused' }, 409);
    }
    if (existing.status !== 'completed' || existing.response_status === null) {
      return context.json({ error: 'request_in_progress' }, 409);
    }
    // Stored task snapshots can outlive the grants that made their projects visible.
    let body = existing.response_body;
    const enabled = placementsEnabled(context.env);
    // A receipt saved while placements were on must not replay them after they are turned off.
    if (body && identity && (enabled || body.includes('"placements":'))) {
      const receipt = JSON.parse(body) as {
        task?: { key?: string; placements?: unknown };
        comment?: { mentions?: number[] };
        version?: number;
      };
      const placement = typeof receipt.version === 'number' && url.pathname.endsWith('/placements');
      const taskKey =
        receipt.task?.key ??
        (receipt.comment || placement ? context.req.param('taskKey') : undefined);
      if (taskKey && (enabled || Array.isArray(receipt.task?.placements))) {
        const current = await new D1TaskReadBackend(context.env.DB, enabled).getTaskForApi(
          taskKey,
          taskAccessContext(identity),
        );
        if (!current) return context.json({ error: 'not_found' }, 404);
        if (placement) {
          const input = await context.req.json<{ projectKey: string; action: string }>();
          const projects = current.task.placements ?? [];
          // A removal cannot require the removed row. The caller must still see the task and edit that project.
          const allowed =
            input.action === 'remove'
              ? await context.env.DB.prepare(
                  `SELECT 1 FROM projects p WHERE p.project_key=? AND p.archived_at IS NULL AND ${D1_PROJECT_EDIT_ACCESS}`,
                )
                  .bind(input.projectKey, userId)
                  .first()
              : projects.some((p) => p.key === input.projectKey && p.canEdit);
          if (!allowed || (input.action === 'add' && !projects.some((p) => p.home && p.canEdit)))
            return context.json({ error: 'not_found' }, 404);
        }
        if (receipt.task) body = JSON.stringify({ ...receipt, task: current.task });
        else if (receipt.comment?.mentions) {
          receipt.comment.mentions = await visibleMentionUserIds(
            context.env,
            taskKey,
            userId,
            receipt.comment.mentions,
          );
          body = JSON.stringify(receipt);
        }
      }
    }
    return new Response(body, {
      status: existing.response_status,
      headers: {
        'Content-Type': existing.response_status === 204 ? '' : 'application/json; charset=UTF-8',
        'X-Idempotent-Replay': 'true',
      },
    });
  }

  let response: Response;
  try {
    response = await operation();
  } catch (error) {
    // An operation that threw did not complete. Release the reservation so a retry with the same
    // key runs again instead of answering request_in_progress until the key expires.
    await releaseReservation(context, userId, scope, key);
    throw error;
  }
  const body = await response.clone().text();
  if (response.status >= 500) {
    await releaseReservation(context, userId, scope, key);
    return response;
  }
  await context.env.DB.prepare(
    `UPDATE mobile_idempotency_keys
     SET status = 'completed', response_status = ?, response_body = ?,
       updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
     WHERE user_id = ? AND scope = ? AND idempotency_key = ?`,
  )
    .bind(response.status, body, userId, scope, key)
    .run();
  return response;
}
