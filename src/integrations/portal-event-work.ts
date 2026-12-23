import type { Context } from 'hono';
import { z } from 'zod';
import { tenantProfile } from '../../shared/tenant-profile';
import {
  intakeNotifyEmailsForMinistry,
  tenantExtensions,
} from '../../shared/tenant-profile-support';
import type { TaskAppEnv } from '../app-env';
import { constantTimeEqual } from '../auth/google';
import type { Env } from '../env';
import { logApplicationError } from '../logging';
import { sha256Hex } from '../mobile/assertion';
import { notificationsConfigured, sendUserNotification, taskUrl } from '../notifications/email';
import { ministryAlertAccess, ministryAlertPrefix, taskAlertAccess } from '../notifications/portal';
import { agileSchemaAvailable, issueKeyAssignmentStatements } from '../persistence/agile-schema';
import { participantAccess, participantsAvailable } from '../persistence/task-participants';
import { publicOrigin } from '../runtime/identity-config';
import { sortKey } from '../tasks/service';
import { portalApprovalSignature } from './portal-approval';

const teams = ['promotion', 'av', 'facilities', 'registration'] as const;
const sourceSystem = 'portal-event-work';
const maxBytes = 16 * 1024;
type AppContext = Context<TaskAppEnv>;
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => s.trim().length > 0);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
  });
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const factsSchema = z
  .strictObject({
    title: text(240),
    purpose: text(4000),
    ministry: text(120)
      .refine((s) => !/[\r\n\t]/.test(s))
      .optional(),
    date,
    time,
    end_date: date,
    end_time: time,
    timezone: text(240).refine((s) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: s });
        return true;
      } catch {
        return false;
      }
    }),
    campus: text(240),
    location: text(240),
    audience: text(240),
    rooms: z
      .array(text(120))
      .max(50)
      .refine((v) => new Set(v).size === v.length),
    attendance: z.number().int().min(0).max(1_000_000),
    budget_cents: z.number().int().min(0).max(1_000_000_000),
    buffer_before_minutes: z.number().int().min(0).max(1440),
    buffer_after_minutes: z.number().int().min(0).max(1440),
    needs: z.strictObject({
      promotion: z.boolean(),
      av: z.boolean(),
      facilities: z.boolean(),
      registration: z.boolean(),
    }),
  })
  .refine((f) => `${f.date}T${f.time}` < `${f.end_date}T${f.end_time}`);
export const portalEventWorkSchema = z
  .strictObject({
    version: z.literal(1),
    environment: z.literal('dev'),
    event_id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    payload_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    idempotency_key: text(128),
    intent_key: text(32),
    operation: z.enum(['upsert', 'cancel']),
    work: z.strictObject({
      team: z.enum(teams),
      title: text(240),
      facts: factsSchema,
      answer: text(4000).nullable(),
      previous_task_key: text(128).nullable(),
    }),
  })
  .refine(
    (p) =>
      p.work.title === p.work.facts.title &&
      p.intent_key === (p.operation === 'cancel' ? `cancel_${p.work.team}` : p.work.team) &&
      p.idempotency_key === `evt:${p.event_id}:r${p.revision}:${p.intent_key}` &&
      (p.operation === 'upsert'
        ? p.work.facts.needs[p.work.team] && p.work.answer !== null
        : !p.work.facts.needs[p.work.team] &&
          p.work.answer === null &&
          p.work.previous_task_key !== null),
  );
type Payload = z.infer<typeof portalEventWorkSchema>;

/** Same recursive sorted-key JSON used by the Portal approval contract. */
export function canonicalEventJSON(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalEventJSON).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map(
        (k) => `${JSON.stringify(k)}:${canonicalEventJSON((value as Record<string, unknown>)[k])}`,
      )
      .join(',')}}`;
  return JSON.stringify(value);
}
const hash = (s: string) => sha256Hex(new TextEncoder().encode(s));
const settings = () => tenantExtensions().integrations?.portalEventWork;

async function authenticatedBody(c: AppContext) {
  if (!settings() || c.env.ENVIRONMENT !== 'dev') return c.json({ error: 'not_found' }, 404);
  if (
    (c.env.TASKS_GATEWAY_ASSERTION_SECRET?.length ?? 0) < 32 ||
    (c.env.PORTAL_EVENT_WORK_INGEST_SECRET !== undefined &&
      c.env.PORTAL_EVENT_WORK_INGEST_SECRET.length < 32)
  )
    return c.json({ error: 'integration_not_configured' }, 503);
  // The current Portal sender uses HMAC only. Deployments can require an additional dedicated bearer.
  if (
    c.env.PORTAL_EVENT_WORK_INGEST_SECRET !== undefined &&
    !constantTimeEqual(
      c.req.header('Authorization') ?? '',
      `Bearer ${c.env.PORTAL_EVENT_WORK_INGEST_SECRET}`,
    )
  )
    return c.json({ error: 'unauthorized' }, 401);
  const timestamp = c.req.header('X-Tasks-Integration-Timestamp') ?? '';
  const key = c.req.header('Idempotency-Key') ?? '';
  const signature = c.req.header('X-Tasks-Integration-Signature') ?? '';
  if (
    !/^[0-9]{1,12}$/.test(timestamp) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 60 ||
    !key ||
    key.length > 128 ||
    c.req.header('X-Tasks-Integration-Request') !== key ||
    !/^v1=[a-f0-9]{64}$/.test(signature)
  )
    return c.json({ error: 'unauthorized' }, 401);
  if (c.req.header('Cookie') || c.req.header('Upgrade'))
    return c.json({ error: 'unauthorized' }, 401);
  if (c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    return c.json({ error: 'invalid_content_type' }, 400);
  let bytes: Uint8Array;
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = c.req.raw.body?.getReader();
    if (reader)
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          return c.json({ error: 'payload_too_large' }, 400);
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
    return c.json({ error: 'invalid_json' }, 400);
  }
  const expected = await portalApprovalSignature(
    c.env.TASKS_GATEWAY_ASSERTION_SECRET ?? '',
    timestamp,
    c.req.method,
    c.req.path,
    bytes,
  );
  if (!constantTimeEqual(signature, expected)) return c.json({ error: 'unauthorized' }, 401);
  try {
    return {
      key,
      body: JSON.parse(
        new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes),
      ) as unknown,
    };
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
}

type Dependencies = {
  project_id: number;
  workspace_id: number;
  actor_user_id: number;
  assignee_user_id: number;
};
async function dependencies(env: Env, team: Payload['work']['team']) {
  const config = settings(),
    route = config?.teams[team];
  if (!route || !config) return null;
  return env.DB.prepare(`SELECT p.id AS project_id, p.workspace_id, actor.id AS actor_user_id, assignee.id AS assignee_user_id
    FROM projects p JOIN workspaces w ON w.id=p.workspace_id
    JOIN users actor ON actor.email=? COLLATE NOCASE AND actor.status='active' AND actor.principal_type='agent'
    JOIN users assignee ON assignee.email=? COLLATE NOCASE AND assignee.status='active'
    JOIN workspace_members aw ON aw.workspace_id=w.id AND aw.user_id=actor.id
    JOIN workspace_members sw ON sw.workspace_id=w.id AND sw.user_id=assignee.id
    JOIN project_members ap ON ap.project_id=p.id AND ap.user_id=actor.id
    JOIN project_members sp ON sp.project_id=p.id AND sp.user_id=assignee.id
    WHERE p.project_key=? AND w.workspace_key=? AND w.archived_at IS NULL AND p.archived_at IS NULL
      AND p.visibility='private' AND p.project_type='shared' AND ap.role IN ('owner','editor') AND sp.role IN ('owner','editor')
      AND EXISTS (SELECT 1 FROM effective_user_permissions WHERE user_id=actor.id AND permission_key='tasks.view')
      AND EXISTS (SELECT 1 FROM effective_user_permissions WHERE user_id=assignee.id AND permission_key='tasks.view')`)
    .bind(config.actorEmail, route.assigneeEmail, route.projectKey, tenantProfile.workspaceKey)
    .first<Dependencies>();
}
type Receipt = {
  payload_sha256: string;
  body_sha256: string;
  response_status: 200 | 201;
  response_body: string;
};
const receipt = (env: Env, key: string) =>
  env.DB.prepare(
    'SELECT payload_sha256,body_sha256,response_status,response_body FROM portal_event_work_receipts WHERE environment=? AND idempotency_key=?',
  )
    .bind('dev', key)
    .first<Receipt>();
function replay(c: AppContext, row: Receipt, p: Payload, bodyHash: string) {
  if (row.payload_sha256 !== p.payload_sha256 || row.body_sha256 !== bodyHash)
    return c.json({ error: 'idempotency_conflict' }, 409);
  return c.body(row.response_body, row.response_status, { 'Content-Type': 'application/json' });
}
type Link = {
  task_key: string;
  revision: number;
  operation: string;
  project_id: number;
  workspace_id: number;
};
const link = (env: Env, p: Payload) =>
  env.DB.prepare(`SELECT l.*,t.project_id,t.workspace_id FROM portal_event_work_links l
  JOIN tasks t ON t.task_key=l.task_key WHERE l.environment=? AND l.event_id=? AND l.team=?`)
    .bind(p.environment, p.event_id, p.work.team)
    .first<Link>();

// Eligible ministry recipients receive per-task participant access on promotion upserts
// instead of requiring private project membership. Manual removals are never restored.
const ministryParticipantCandidates = `FROM tasks t
  JOIN projects p ON p.id=t.project_id
  JOIN task_participant_candidates c ON c.workspace_id=p.workspace_id
  WHERE t.task_key=? AND p.project_type='shared' AND p.archived_at IS NULL AND t.archived_at IS NULL
    AND (t.assignee_user_id IS NULL OR c.user_id <> t.assignee_user_id) AND c.user_id <> ?
    AND LOWER(c.email) IN (SELECT value FROM json_each(?))
    AND EXISTS (SELECT 1 FROM effective_user_permissions up WHERE up.user_id=c.user_id AND up.permission_key='events.view')
    AND NOT EXISTS (SELECT 1 FROM task_participants existing WHERE existing.task_id=t.id AND existing.user_id=c.user_id)
    AND NOT EXISTS (
      SELECT 1 FROM task_events removed
      WHERE removed.task_id=t.id AND removed.action='participant_removed'
        AND json_extract(removed.changes_json,'$.userId')=c.user_id
    )`;

// The receiver creates a private task, not an events row. Require both kinds of access.
// Use one bound JSON array so routing cannot exceed the database parameter limit.
const ministryRecipients = (env: Env, participants: boolean) => `FROM tasks t
  JOIN projects p ON p.id=t.project_id
  JOIN workspace_members wm ON wm.workspace_id=p.workspace_id
  JOIN users u ON u.id=wm.user_id
  LEFT JOIN project_members pm ON pm.project_id=p.id AND pm.user_id=u.id
  LEFT JOIN user_notification_preferences np ON np.user_id=u.id
  WHERE t.task_key=? AND u.status='active'
    AND (t.assignee_user_id IS NULL OR u.id <> t.assignee_user_id) AND u.id <> ?
    AND LOWER(u.email) IN (SELECT value FROM json_each(?))
    AND ${ministryAlertAccess}
    AND ${taskAlertAccess(env, participants ? participantAccess('u.id') : '')}`;

async function sendMinistryEmails(
  env: Env,
  key: string,
  actor: number,
  emails: string,
  dedupe: string,
  title: string,
) {
  const hasParticipants = await participantsAvailable(env.DB);
  const recipients = await env.DB.prepare(`SELECT u.id ${ministryRecipients(env, hasParticipants)}`)
    .bind(key, actor, emails)
    .all<{ id: number }>();
  await Promise.all(
    recipients.results.map(({ id }) =>
      sendUserNotification(env, {
        userId: id,
        actorUserId: actor,
        kind: 'assignment',
        entityType: 'task',
        entityKey: key,
        dedupeKey: `${dedupe}:${id}`,
        subject: `Event promotion requested: ${title}`,
        heading: 'An approved event needs promotion',
        message: `Review the promotion work for ${title}.`,
        url: taskUrl(env, key),
        allowMinistryParticipant: true,
        // No taskVersion: the transaction already reserved any Portal alerts.
      }),
    ),
  );
}

export async function ingestPortalEventWorkIntent(c: AppContext) {
  c.header('Cache-Control', 'no-store');
  const auth = await authenticatedBody(c);
  if (auth instanceof Response) return auth;
  const parsed = portalEventWorkSchema.safeParse(auth.body);
  if (!parsed.success || parsed.data.idempotency_key !== auth.key)
    return c.json({ error: 'invalid_event_work_intent' }, 400);
  const p = parsed.data,
    bodyHash = await hash(canonicalEventJSON(p));
  try {
    const saved = await receipt(c.env, auth.key);
    if (saved) return replay(c, saved, p, bodyHash);
    // payload_sha256 binds approved normalized facts, not the self-referential envelope.
    const facts = { ...p.work.facts, rooms: [...p.work.facts.rooms].sort() };
    if ((await hash(canonicalEventJSON({ schema_version: 1, fields: facts }))) !== p.payload_sha256)
      return c.json({ error: 'payload_sha256_mismatch' }, 422);
    const config = await dependencies(c.env, p.work.team);
    if (!config) return c.json({ error: 'integration_dependency_unavailable' }, 503);
    const previous = await link(c.env, p);
    if (
      previous &&
      (previous.revision >= p.revision ||
        previous.project_id !== config.project_id ||
        previous.workspace_id !== config.workspace_id)
    ) {
      // A matching delivery may have committed between our receipt and link reads.
      const concurrent = await receipt(c.env, auth.key);
      if (concurrent) return replay(c, concurrent, p, bodyHash);
      return c.json({ error: 'event_work_conflict' }, 409);
    }
    if (
      (p.work.previous_task_key !== null && p.work.previous_task_key !== previous?.task_key) ||
      (p.operation === 'cancel' && !previous)
    )
      return c.json({ error: 'previous_task_conflict' }, 409);
    const key = previous?.task_key ?? `EVT-${p.event_id}-${p.work.team}`;
    const now = new Date().toISOString();
    const description = `${p.work.team} work for ${p.work.title}\n\n${p.work.answer ?? 'Work cancelled by a revised approved event.'}\n\n${facts.date} ${facts.time} – ${facts.end_date} ${facts.end_time} (${facts.timezone})\n${facts.campus}: ${facts.location}`;
    const metadata = JSON.stringify({ portalEventWork: p });
    const changes = JSON.stringify({
      source: sourceSystem,
      eventId: p.event_id,
      revision: p.revision,
      team: p.work.team,
      operation: p.operation,
    });
    const dedupe = `portal-event-work:${p.idempotency_key}`;
    // A single approval can fan out to four teams. Notify only on promotion upserts.
    const ministryEmails =
      p.operation === 'upsert' && p.work.team === 'promotion' && facts.ministry
        ? intakeNotifyEmailsForMinistry(facts.ministry)
        : [];
    const ministryDedupe = `${ministryAlertPrefix}${p.idempotency_key}`;
    const responseStatus = previous ? 200 : 201;
    const db = c.env.DB;
    const taskWrite = previous
      ? db
          .prepare(`UPDATE tasks SET title=?,description=?,assignee_user_id=?,
          status=CASE WHEN ?='cancel' THEN 'done' WHEN ?='cancel' THEN 'not_started' ELSE status END,
          completed_at=CASE WHEN ?='cancel' THEN ? WHEN ?='cancel' THEN NULL ELSE completed_at END,
          sort_key=(CASE WHEN ?='cancel' THEN '04' WHEN ?='cancel' THEN '02' ELSE substr(sort_key,1,2) END) || substr(sort_key,3),
          source_metadata_json=?,source_updated_at=?,version=version+1,updated_at=?
          WHERE task_key=? AND source_system=? AND workspace_id=? AND project_id=?`)
          .bind(
            p.work.title,
            description,
            config.assignee_user_id,
            p.operation,
            previous.operation,
            p.operation,
            now,
            previous.operation,
            p.operation,
            previous.operation,
            metadata,
            now,
            now,
            key,
            sourceSystem,
            config.workspace_id,
            config.project_id,
          )
      : db
          .prepare(`INSERT INTO tasks (task_key,seq,title,description,status,assignee_user_id,created_by_user_id,sort_key,
          source_system,source_id,source_metadata_json,workspace_id,project_id,created_at,updated_at)
          VALUES (?,(SELECT COALESCE(MAX(seq),0)+1 FROM tasks),?,?,'not_started',?,?,?,?,?,?,?,?,?,?)`)
          .bind(
            key,
            p.work.title,
            description,
            config.assignee_user_id,
            config.actor_user_id,
            sortKey('not_started', null, null, key),
            sourceSystem,
            `${p.environment}:${p.event_id}:${p.work.team}`,
            metadata,
            config.workspace_id,
            config.project_id,
            now,
            now,
          );
    const hasAgile = !previous ? await agileSchemaAvailable(db) : false;
    const hasParticipants = ministryEmails.length ? await participantsAvailable(db) : false;
    const ministryEmailsJson = ministryEmails.length ? JSON.stringify(ministryEmails) : '';
    // All writes, including the original wire response, commit in ONE SQL-port transaction.
    // The unique receipt and monotonic link guard roll back losing concurrent deliveries.
    await db.batch([
      taskWrite,
      ...(!previous && hasAgile ? issueKeyAssignmentStatements(db, config.project_id, key) : []),
      db
        .prepare(`INSERT INTO portal_event_work_links (environment,event_id,team,task_key,revision,operation) VALUES (?,?,?,?,?,?)
        ON CONFLICT(environment,event_id,team) DO UPDATE SET revision=excluded.revision,operation=excluded.operation`)
        .bind(p.environment, p.event_id, p.work.team, key, p.revision, p.operation),
      db
        .prepare(
          `INSERT INTO task_events (task_id,actor_user_id,action,changes_json) SELECT id,?,?,? FROM tasks WHERE task_key=?`,
        )
        .bind(config.actor_user_id, previous ? 'updated' : 'created', changes, key),
      db
        .prepare(
          `INSERT INTO audit_events (actor_user_id,entity_type,entity_key,action,changes_json,request_id) VALUES (?,'task',?,?,?,?)`,
        )
        .bind(
          config.actor_user_id,
          key,
          previous ? 'task.updated' : 'task.created',
          changes,
          p.idempotency_key,
        ),
      ...(ministryEmails.length && hasParticipants
        ? [
            db
              .prepare(`INSERT INTO task_events (task_id,actor_user_id,action,changes_json)
          SELECT t.id,?,'participant_added',json_object('userId',c.user_id,'participant',c.email)
          ${ministryParticipantCandidates}`)
              .bind(config.actor_user_id, key, config.actor_user_id, ministryEmailsJson),
            db
              .prepare(`INSERT INTO audit_events (actor_user_id,entity_type,entity_key,action,changes_json,request_id)
          SELECT ?,'task',t.task_key,'task.participant_added',json_object('userId',c.user_id,'source',?),?
          ${ministryParticipantCandidates}`)
              .bind(
                config.actor_user_id,
                sourceSystem,
                p.idempotency_key,
                key,
                config.actor_user_id,
                ministryEmailsJson,
              ),
            db
              .prepare(`INSERT OR IGNORE INTO task_participants (task_id,user_id,added_by_user_id)
          SELECT t.id,c.user_id,?
          ${ministryParticipantCandidates}`)
              .bind(config.actor_user_id, key, config.actor_user_id, ministryEmailsJson),
          ]
        : []),
      // Only recipients with Portal identity and opted-in delivery preferences need this outbox.
      db
        .prepare(`INSERT INTO notification_outbox (dedupe_key,user_id,actor_user_id,kind,entity_type,entity_key,task_version,in_app_requested,push_requested)
        SELECT ?,u.id,?,'assignment','task',t.task_key,t.version,np.assignment_in_app,np.assignment_push
        FROM tasks t JOIN users u ON u.id=t.assignee_user_id JOIN user_notification_preferences np ON np.user_id=u.id
        WHERE t.task_key=? AND u.portal_db_id IS NOT NULL AND (np.assignment_in_app=1 OR np.assignment_push=1)`)
        .bind(dedupe, config.actor_user_id, key),
      ...(ministryEmails.length
        ? [
            db
              .prepare(`INSERT INTO notification_outbox (dedupe_key,user_id,actor_user_id,kind,entity_type,entity_key,task_version,in_app_requested,push_requested)
          SELECT ?,u.id,?,'assignment','task',t.task_key,t.version,np.assignment_in_app,np.assignment_push
          ${ministryRecipients(c.env, hasParticipants)}
          AND u.portal_db_id IS NOT NULL AND (np.assignment_in_app=1 OR np.assignment_push=1)`)
              .bind(
                ministryDedupe,
                config.actor_user_id,
                key,
                config.actor_user_id,
                ministryEmailsJson,
              ),
          ]
        : []),
      db
        .prepare(`INSERT INTO portal_event_work_receipts (environment,idempotency_key,payload_sha256,body_sha256,response_status,response_body)
        VALUES (?,?,?,?,?, (SELECT json_patch(json_object('ok',json('true'),'task',json_object('key',t.task_key,'url',?)),
          CASE WHEN o.id IS NULL THEN '{}' ELSE json_object('notification_receipt','notification_outbox:' || o.id) END)
        FROM tasks t LEFT JOIN notification_outbox o ON o.dedupe_key=? AND o.user_id=t.assignee_user_id
        WHERE t.task_key=? AND t.source_system=? AND t.workspace_id=? AND t.project_id=?))`)
        .bind(
          p.environment,
          p.idempotency_key,
          p.payload_sha256,
          bodyHash,
          responseStatus,
          `${publicOrigin(c.env, c.req.url)}/tasks/${encodeURIComponent(key)}`,
          dedupe,
          key,
          sourceSystem,
          config.workspace_id,
          config.project_id,
        ),
    ]);
    // Automatic email remains disabled in dev. Only the committing request can schedule it.
    if (ministryEmails.length && notificationsConfigured(c.env)) {
      c.executionCtx.waitUntil(
        sendMinistryEmails(
          c.env,
          key,
          config.actor_user_id,
          JSON.stringify(ministryEmails),
          ministryDedupe,
          facts.title,
        ).catch((error) =>
          logApplicationError('notification.delivery_failed', error, c.env, c.get('requestId')),
        ),
      );
    }
    const committed = await receipt(c.env, auth.key);
    if (committed) return replay(c, committed, p, bodyHash);
  } catch {
    // Includes ambiguous commits and unique-key races: only a durable exact receipt is success.
    try {
      const competing = await receipt(c.env, auth.key);
      if (competing) return replay(c, competing, p, bodyHash);
      const current = await link(c.env, p);
      if (current && current.revision >= p.revision)
        return c.json({ error: 'event_work_conflict' }, 409);
    } catch {
      /* Schema/dependency failures remain retryable; never log private payloads. */
    }
  }
  return c.json({ error: 'event_work_delivery_failed' }, 503);
}
