import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { tenantPortalOrigin, tenantProfile } from '../../shared/tenant-profile';
import { tenantExtensions } from '../../shared/tenant-profile-support';
import type { TaskAppEnv } from '../app-env';
import { constantTimeEqual } from '../auth/google';
import { SESSION_COOKIE, verifySession } from '../auth/session';
import type { Env } from '../env';
import { requireTasksSession } from '../identity/context';
import { sha256Hex } from '../mobile/assertion';
import { agileSchemaAvailable, issueKeyAssignmentStatements } from '../persistence/agile-schema';
import { D1_PROJECT_ACCESS, singleTaskAccess } from '../persistence/d1-task-backend';
import { placementsEnabled } from '../persistence/task-placements';
import { publicOrigin } from '../runtime/identity-config';
import { requesterStatements } from '../tasks/participants';
import { sortKey } from '../tasks/service';

type AppContext = Context<TaskAppEnv>;
const sourceSystem = 'portal-approval';
export const PORTAL_APPROVAL_MAX_BYTES = 16 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const statuses = ['submitted', 'changes_requested', 'approved', 'denied', 'withdrawn'] as const;
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => s.trim().length > 0);
export const portalApprovalRequestSchema = z
  .strictObject({
    version: z.literal(1),
    environment: z.enum(['dev', 'production']),
    approval_id: z.string().regex(uuid),
    form_slug: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    status: z.enum(statuses),
    submitted_at: z.iso.datetime(),
    requester_name: text(320),
    title: text(240),
    summary_lines: z.array(z.string().max(200)).max(12),
    portal_url: z.string().max(2048).url(),
    assignee_email: z.email().max(320).optional(),
    assigneeEmail: z.email().max(320).optional(),
    work_item: z
      .strictObject({
        requester_email: z.email().max(320),
        description_lines: z.array(z.string().max(500)).max(40),
      })
      .optional(),
    projectKey: z
      .string()
      .regex(/^[A-Z][A-Z0-9_-]{0,39}$/)
      .optional(),
  })
  .refine((p) => !p.assignee_email || !p.assigneeEmail);
export type PortalApprovalRequest = z.infer<typeof portalApprovalRequestSchema>;
export const portalApprovalEventSchema = z.strictObject({
  version: z.literal(1),
  event_id: z.string().regex(uuid),
  type: z.enum([
    'approval.request.submitted.v1',
    'approval.request.approved.v1',
    'approval.request.denied.v1',
    'approval.request.changes_requested.v1',
    'approval.request.resubmitted.v1',
    'approval.request.withdrawn.v1',
    'approval.request.reopened.v1',
    'approval.comment.added.v1',
  ]),
  status: z.enum(statuses),
  actor_name: text(320),
  comment: z.string().max(4000).optional(),
});

function settings() {
  return tenantExtensions().integrations?.portalApproval;
}
function enabled(env: Env) {
  const config = settings();
  return Boolean(config && (!config.devOnly || env.ENVIRONMENT === 'dev'));
}
function unavailable(context: AppContext) {
  if (!enabled(context.env)) return context.json({ error: 'not_found' }, 404);
  if ((context.env.TASKS_GATEWAY_ASSERTION_SECRET?.length ?? 0) < 32)
    return context.json({ error: 'integration_not_configured' }, 503);
  return null;
}
async function hmac(key: Uint8Array, value: string) {
  const imported = await crypto.subtle.importKey(
    'raw',
    Uint8Array.from(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(
    await crypto.subtle.sign('HMAC', imported, new TextEncoder().encode(value)),
  );
}
/** Raw derivation bytes, never the hex representation, are the signing key. */
export function derivePortalApprovalKey(secret: string) {
  return hmac(new TextEncoder().encode(secret), 'portal-approval-ingest-v1');
}
export async function portalApprovalSigningInput(
  timestamp: string,
  method: string,
  path: string,
  body: Uint8Array,
) {
  return `portal-approval-v1\n${timestamp}\n${method}\n${path}\n${await sha256Hex(body)}`;
}
export async function portalApprovalSignature(
  secret: string,
  timestamp: string,
  method: string,
  path: string,
  body: Uint8Array,
) {
  const signature = await hmac(
    await derivePortalApprovalKey(secret),
    await portalApprovalSigningInput(timestamp, method, path, body),
  );
  return `v1=${Array.from(signature, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
async function verifyRequestAuth(context: AppContext, bytes: Uint8Array) {
  const denied = unavailable(context);
  if (denied) return denied;
  const timestamp = context.req.header('X-Tasks-Integration-Timestamp') ?? '';
  const requestId = context.req.header('X-Tasks-Integration-Request') ?? '';
  const signature = context.req.header('X-Tasks-Integration-Signature') ?? '';
  if (
    !/^[0-9]{1,12}$/.test(timestamp) ||
    !uuid.test(requestId) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 60 ||
    !/^v1=[a-f0-9]{64}$/.test(signature)
  )
    return context.json({ error: 'unauthorized' }, 401);
  const expected = await portalApprovalSignature(
    context.env.TASKS_GATEWAY_ASSERTION_SECRET ?? '',
    timestamp,
    context.req.method,
    context.req.path,
    bytes,
  );
  if (!constantTimeEqual(signature, expected)) return context.json({ error: 'unauthorized' }, 401);
  return { requestId };
}
async function readAuthenticatedBody(context: AppContext) {
  const denied = unavailable(context);
  if (denied) return denied;
  const timestamp = context.req.header('X-Tasks-Integration-Timestamp') ?? '';
  const requestId = context.req.header('X-Tasks-Integration-Request') ?? '';
  const signature = context.req.header('X-Tasks-Integration-Signature') ?? '';
  if (
    !/^[0-9]{1,12}$/.test(timestamp) ||
    !uuid.test(requestId) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 60 ||
    !/^v1=[a-f0-9]{64}$/.test(signature)
  )
    return context.json({ error: 'unauthorized' }, 401);
  if (
    context.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
  )
    return context.json({ error: 'invalid_content_type' }, 400);
  let bytes: Uint8Array;
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = context.req.raw.body?.getReader();
    if (reader)
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > PORTAL_APPROVAL_MAX_BYTES) {
          await reader.cancel();
          return context.json({ error: 'payload_too_large' }, 400);
        }
        chunks.push(value);
      }
    bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } catch {
    return context.json({ error: 'invalid_json' }, 400);
  }
  const verified = await verifyRequestAuth(context, bytes);
  if (verified instanceof Response) return verified;
  try {
    return {
      body: JSON.parse(
        new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes),
      ) as unknown,
      requestId: verified.requestId,
    };
  } catch {
    return context.json({ error: 'invalid_json' }, 400);
  }
}

type Dependencies = {
  project_id: number;
  workspace_id: number;
  actor_user_id: number;
  assignee_user_id: number;
};
async function dependencies(
  env: Env,
  projectKey = settings()?.projectKey,
  assigneeEmail = settings()?.assigneeEmail,
) {
  const config = settings();
  if (
    !config ||
    !enabled(env) ||
    !['dev', 'production'].includes(env.ENVIRONMENT ?? '') ||
    !projectKey ||
    ![config.projectKey, ...(config.allowedProjectKeys ?? [])].includes(projectKey) ||
    !assigneeEmail
  )
    return null;
  return env.DB.prepare(`SELECT p.id AS project_id, p.workspace_id,
    actor.id AS actor_user_id, assignee.id AS assignee_user_id
    FROM projects p JOIN workspaces w ON w.id = p.workspace_id
    JOIN users actor ON actor.email = ? COLLATE NOCASE AND actor.status = 'active' AND actor.principal_type = 'agent'
    JOIN users assignee ON assignee.email = ? COLLATE NOCASE AND assignee.status = 'active'
    JOIN workspace_members aw ON aw.workspace_id = w.id AND aw.user_id = actor.id
    JOIN workspace_members sw ON sw.workspace_id = w.id AND sw.user_id = assignee.id
    JOIN project_members ap ON ap.project_id = p.id AND ap.user_id = actor.id
    JOIN project_members sp ON sp.project_id = p.id AND sp.user_id = assignee.id
    WHERE p.project_key = ? AND w.workspace_key = ? AND w.archived_at IS NULL
      AND p.archived_at IS NULL AND p.visibility = 'private' AND p.project_type = 'shared'
      AND sp.role IN ('owner', 'editor') AND ap.role IN ('owner', 'editor')
      AND EXISTS (SELECT 1 FROM effective_user_permissions up WHERE up.user_id = assignee.id AND up.permission_key = 'tasks.view')
      AND EXISTS (SELECT 1 FROM effective_user_permissions up WHERE up.user_id = actor.id AND up.permission_key = 'tasks.view')`)
    .bind(config.actorEmail, assigneeEmail, projectKey, tenantProfile.workspaceKey)
    .first<Dependencies>();
}
async function actorDependency(env: Env, projectKey: string) {
  const config = settings();
  if (
    !config ||
    !enabled(env) ||
    !['dev', 'production'].includes(env.ENVIRONMENT ?? '') ||
    !projectKey ||
    ![config.projectKey, ...(config.allowedProjectKeys ?? [])].includes(projectKey)
  )
    return null;
  return env.DB.prepare(`SELECT p.id AS project_id, p.workspace_id, actor.id AS actor_user_id
    FROM projects p JOIN workspaces w ON w.id = p.workspace_id
    JOIN users actor ON actor.email = ? COLLATE NOCASE AND actor.status = 'active' AND actor.principal_type = 'agent'
    JOIN workspace_members aw ON aw.workspace_id = w.id AND aw.user_id = actor.id
    JOIN project_members ap ON ap.project_id = p.id AND ap.user_id = actor.id
    WHERE p.project_key = ? AND w.workspace_key = ? AND w.archived_at IS NULL
      AND p.archived_at IS NULL AND p.visibility = 'private' AND p.project_type = 'shared'
      AND ap.role IN ('owner', 'editor')
      AND EXISTS (SELECT 1 FROM effective_user_permissions up WHERE up.user_id = actor.id AND up.permission_key = 'tasks.view')`)
    .bind(config.actorEmail, projectKey, tenantProfile.workspaceKey)
    .first<{ project_id: number; workspace_id: number; actor_user_id: number }>();
}
function nativeStatus(status: (typeof statuses)[number]) {
  return status === 'submitted'
    ? 'not_started'
    : status === 'changes_requested'
      ? 'in_progress'
      : 'done';
}
function validPortalUrl(payload: PortalApprovalRequest, env: Env) {
  const origin = tenantPortalOrigin(env.ENVIRONMENT);
  if (!origin) return false;
  // Exact URL prevents foreign origins, credentials, fragments, alternate paths or extra query data.
  return (
    payload.portal_url === `${origin}/v2/forms/approvals.php?id=${payload.approval_id}` &&
    origin.startsWith('https://')
  );
}
type Receipt = { task_key: string; seq: number; source_id: string; payload_hash: string | null };
function receipt(context: AppContext, id: string) {
  return context.env.DB.prepare(`SELECT task_key, seq, source_id,
    json_extract(source_metadata_json, '$.portalApprovalRequest.payloadHash') AS payload_hash
    FROM tasks WHERE source_system = ? AND source_id = ?`)
    .bind(sourceSystem, id)
    .first<Receipt>();
}
function result(context: AppContext, row: Receipt, hash: string, created: boolean) {
  if (row.payload_hash !== hash) return context.json({ error: 'submission_payload_conflict' }, 409);
  return context.json(
    {
      ok: true,
      created,
      task: {
        key: row.task_key,
        reference: `T-${row.seq}`,
        url: `${publicOrigin(context.env, context.req.url)}/r/portal-approval-request/${row.source_id}`,
      },
    },
    created ? 201 : 200,
  );
}
export async function portalApprovalHealth(context: AppContext) {
  const verified = await verifyRequestAuth(context, new Uint8Array(0));
  if (verified instanceof Response) return verified;
  try {
    if (await dependencies(context.env)) return context.json({ ok: true });
  } catch {
    /* Retryable dependency failure. */
  }
  return context.json({ error: 'integration_dependency_unavailable' }, 503);
}
export async function ingestPortalApprovalRequest(context: AppContext) {
  const auth = await readAuthenticatedBody(context);
  if (auth instanceof Response) return auth;
  const parsed = portalApprovalRequestSchema.safeParse(auth.body);
  if (
    !parsed.success ||
    parsed.data.environment !== context.env.ENVIRONMENT ||
    !validPortalUrl(parsed.data, context.env)
  )
    return context.json({ error: 'invalid_approval_request' }, 400);
  const payload = parsed.data;
  if (payload.work_item && payload.status !== 'approved')
    return context.json({ error: 'work_item_requires_approved' }, 422);
  const projectKey = payload.projectKey ?? settings()?.projectKey;
  if (![settings()?.projectKey, ...(settings()?.allowedProjectKeys ?? [])].includes(projectKey))
    return context.json({ error: 'project_not_allowed' }, 400);
  const { status: _ignoredStatus, ...stablePayload } = payload;
  const hash = await sha256Hex(JSON.stringify(stablePayload));
  try {
    const existing = await receipt(context, payload.approval_id);
    if (existing) return result(context, existing, hash, false);
    const assignee = payload.assignee_email ?? payload.assigneeEmail;
    const config =
      (assignee ? await dependencies(context.env, projectKey, assignee) : null) ??
      (await dependencies(context.env, projectKey));
    if (!config) return context.json({ error: 'integration_dependency_unavailable' }, 503);
    const key = `APPROVAL-${payload.approval_id}`;
    const timestamp = new Date().toISOString();
    const status = payload.work_item ? 'not_started' : nativeStatus(payload.status);
    // Keep the mode across deliveries without copying requester emails into task metadata.
    const metadata = payload.work_item ? { ...payload, work_item: true } : payload;
    const changes = JSON.stringify({
      source: sourceSystem,
      approvalId: payload.approval_id,
      projectKey,
    });
    const hasAgile = await agileSchemaAvailable(context.env.DB);
    try {
      await context.env.DB.batch([
        context.env.DB.prepare(`INSERT INTO tasks (
          task_key, seq, title, description, status, priority, assignee_user_id, created_by_user_id,
          sort_key, source_system, source_id, source_url, source_created_at, source_updated_at,
          source_metadata_json, source_content_json, workspace_id, project_id, created_at, updated_at, completed_at
        ) VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM tasks), ?, ?, ?, 'medium', ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?)`).bind(
          key,
          payload.title,
          [
            `Requester: ${payload.requester_name}`,
            `Form: ${payload.form_slug}`,
            `Submitted at: ${payload.submitted_at}`,
            ...payload.summary_lines,
            ...(payload.work_item?.description_lines ?? []),
            `Portal: ${payload.portal_url}`,
          ].join('\n\n'),
          status,
          config.assignee_user_id,
          config.actor_user_id,
          sortKey(status, 'medium', null, key),
          sourceSystem,
          payload.approval_id,
          payload.portal_url,
          payload.submitted_at,
          payload.submitted_at,
          JSON.stringify({ portalApprovalRequest: { ...metadata, payloadHash: hash } }),
          config.workspace_id,
          config.project_id,
          timestamp,
          timestamp,
          status === 'done' ? timestamp : null,
        ),
        ...(hasAgile ? issueKeyAssignmentStatements(context.env.DB, config.project_id, key) : []),
        context.env.DB.prepare(`INSERT INTO task_events (task_id, actor_user_id, action, changes_json)
          SELECT id, ?, 'created', ? FROM tasks WHERE task_key = ?`).bind(
          config.actor_user_id,
          changes,
          key,
        ),
        context.env.DB.prepare(`INSERT INTO audit_events (actor_user_id, entity_type, entity_key, action, changes_json, request_id)
          VALUES (?, 'task', ?, 'task.created', ?, ?)`).bind(
          config.actor_user_id,
          key,
          changes,
          auth.requestId,
        ),
        ...(payload.work_item
          ? await requesterStatements(
              context,
              key,
              config.actor_user_id,
              payload.work_item.requester_email,
            )
          : []),
      ]);
    } catch {
      const competing = await receipt(context, payload.approval_id);
      if (competing) return result(context, competing, hash, false);
      return context.json({ error: 'task_creation_failed' }, 503);
    }
    const created = await receipt(context, payload.approval_id);
    if (created) return result(context, created, hash, true);
  } catch {
    /* No payloads or credentials in error logs. */
  }
  return context.json({ error: 'task_creation_failed' }, 503);
}

export async function mirrorPortalApprovalEvent(context: AppContext) {
  const auth = await readAuthenticatedBody(context);
  if (auth instanceof Response) return auth;
  const approvalId = context.req.param('approvalId') ?? '';
  const parsed = portalApprovalEventSchema.safeParse(auth.body);
  if (!uuid.test(approvalId) || !parsed.success)
    return context.json({ error: 'invalid_approval_event' }, 400);
  const payload = parsed.data;
  const mutationKey = `portal-approval:${payload.event_id}`;
  const hash = await sha256Hex(JSON.stringify({ approvalId, ...payload }));
  try {
    const task =
      await context.env.DB.prepare(`SELECT t.id, t.task_key, t.priority, t.due_date, p.project_key,
      json_extract(t.source_metadata_json, '$.portalApprovalRequest.work_item') AS work_item
      FROM tasks t
      JOIN projects p ON p.id = t.project_id WHERE t.source_system = ? AND t.source_id = ? AND t.archived_at IS NULL`)
        .bind(sourceSystem, approvalId)
        .first<{
          id: number;
          task_key: string;
          priority: string | null;
          due_date: string | null;
          project_key: string;
          work_item: number | null;
        }>();
    if (!task) return context.json({ error: 'not_found' }, 404);
    const config = await actorDependency(context.env, task.project_key);
    if (!config) return context.json({ error: 'integration_dependency_unavailable' }, 503);
    // Reuse mutation-idempotency storage with a permanent receipt. It is committed in the same
    // batch as every effect, so a crash or concurrent retry cannot duplicate or lose a comment.
    const replay = async () => {
      const existing =
        await context.env.DB.prepare(`SELECT request_hash FROM mobile_idempotency_keys
        WHERE scope = 'portal-approval' AND idempotency_key = ?`)
          .bind(mutationKey)
          .first<{ request_hash: string }>();
      if (!existing) return null;
      return existing.request_hash === hash
        ? context.json({ ok: true, replayed: true })
        : context.json({ error: 'event_payload_conflict' }, 409);
    };
    const existing = await replay();
    if (existing) return existing;
    const timestamp = new Date().toISOString();
    const statements = [
      context.env.DB.prepare(`INSERT INTO mobile_idempotency_keys
        (user_id, scope, idempotency_key, request_hash, status, response_status, response_body, expires_at)
        VALUES (?, 'portal-approval', ?, ?, 'completed', 200, '{"ok":true}', 253402300799)`).bind(
        config.actor_user_id,
        mutationKey,
        hash,
      ),
    ];
    if (!task.work_item) {
      const status = nativeStatus(payload.status);
      const changes = JSON.stringify({
        source: sourceSystem,
        eventId: payload.event_id,
        type: payload.type,
        status,
        actorName: payload.actor_name,
      });
      statements.push(
        context.env.DB.prepare(`UPDATE tasks SET status = ?, completed_at = CASE WHEN ? = 'done' THEN COALESCE(completed_at, ?) ELSE NULL END,
        sort_key = ?, version = version + 1, updated_at = ? WHERE id = ?`).bind(
          status,
          status,
          timestamp,
          sortKey(status, task.priority, task.due_date, task.task_key),
          timestamp,
          task.id,
        ),
        context.env.DB.prepare(
          `INSERT INTO task_events (task_id, actor_user_id, action, changes_json) VALUES (?, ?, 'updated', ?)`,
        ).bind(task.id, config.actor_user_id, changes),
        context.env.DB.prepare(`INSERT INTO audit_events (actor_user_id, entity_type, entity_key, action, changes_json, request_id)
        VALUES (?, 'task', ?, 'task.updated', ?, ?)`).bind(
          config.actor_user_id,
          task.task_key,
          changes,
          auth.requestId,
        ),
      );
    }
    if (payload.comment || (task.work_item && payload.type !== 'approval.comment.added.v1')) {
      const label =
        payload.type === 'approval.comment.added.v1'
          ? 'Commented'
          : (payload.type.split('.')[2] ?? 'updated').replaceAll('_', ' ');
      const body = `${label.charAt(0).toUpperCase()}${label.slice(1)} by ${payload.actor_name} in Portal${payload.comment ? `: ${payload.comment}` : ''}`;
      statements.push(
        context.env.DB.prepare(
          `INSERT INTO task_comments (task_id, author_user_id, body, mutation_key) VALUES (?, ?, ?, ?)`,
        ).bind(task.id, config.actor_user_id, body, mutationKey),
        context.env.DB.prepare(`INSERT INTO task_events (task_id, actor_user_id, action, changes_json)
          SELECT ?, ?, 'commented', json_object('commentId', id) FROM task_comments WHERE mutation_key = ?`).bind(
          task.id,
          config.actor_user_id,
          mutationKey,
        ),
        context.env.DB.prepare(`INSERT INTO audit_events (actor_user_id, entity_type, entity_key, action, changes_json, request_id)
          SELECT ?, 'comment', CAST(id AS TEXT), 'comment.created', ?, ? FROM task_comments WHERE mutation_key = ?`).bind(
          config.actor_user_id,
          JSON.stringify({
            taskKey: task.task_key,
            source: sourceSystem,
            eventId: payload.event_id,
            ...(task.work_item ? { type: payload.type, approvalStatus: payload.status } : {}),
          }),
          auth.requestId,
          mutationKey,
        ),
      );
    }
    try {
      await context.env.DB.batch(statements);
    } catch {
      return (await replay()) ?? context.json({ error: 'event_mirror_failed' }, 503);
    }
    return context.json({ ok: true, replayed: false });
  } catch {
    return context.json({ error: 'event_mirror_failed' }, 503);
  }
}

export async function redirectPortalApprovalRequest(context: AppContext) {
  context.header('Cache-Control', 'no-store');
  const notFound = () =>
    context.html(
      '<!doctype html><html lang="en"><title>Not found</title><body><p>Not found.</p></body></html>',
      404,
    );
  if (!enabled(context.env)) return notFound();
  const id = context.req.param('approvalId') ?? '';
  if (!uuid.test(id)) return notFound();
  const identity = await requireTasksSession(context);
  if (!identity) {
    // A valid but unauthorized session is a denial; an absent/expired one enters the normal
    // sign-in flow, which preserves this path in its signed OAuth returnTo state.
    try {
      await verifySession(context.env, getCookie(context, SESSION_COOKIE) ?? '');
      return notFound();
    } catch {
      return context.redirect(`/auth/login?returnTo=${encodeURIComponent(context.req.path)}`, 302);
    }
  }
  const task = await context.env.DB.prepare(
    `SELECT task_key FROM tasks WHERE source_system = ? AND source_id = ?`,
  )
    .bind(sourceSystem, id)
    .first<{ task_key: string }>();
  if (task) {
    const access = await singleTaskAccess(
      context.env.DB,
      identity.user.id,
      placementsEnabled(context.env),
    );
    const accessible =
      await context.env.DB.prepare(`SELECT t.task_key FROM tasks t JOIN projects p ON p.id = t.project_id
      WHERE t.task_key = ? AND t.archived_at IS NULL AND p.archived_at IS NULL AND ${access.sql}`)
        .bind(task.task_key, ...access.bindings)
        .first<{ task_key: string }>();
    if (!accessible) return notFound();
    return context.redirect(`/tasks/${encodeURIComponent(accessible.task_key)}`, 302);
  }
  const project = await context.env.DB.prepare(`SELECT p.id FROM projects p
    WHERE p.project_key = ? AND p.archived_at IS NULL AND ${D1_PROJECT_ACCESS}`)
    .bind(settings()?.projectKey, identity.user.id)
    .first<{ id: number }>();
  if (!project) return notFound();
  return context.html(
    '<!doctype html><html lang="en"><title>Approval request</title><body><p>This approval request is still being added to Tasks. Refresh in a minute.</p></body></html>',
  );
}
