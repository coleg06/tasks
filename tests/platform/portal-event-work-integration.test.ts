/// <reference types="node" />
import { createHash, createHmac } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import * as profileSupport from '../../shared/tenant-profile-support';
import { app } from '../../src/app';
import type { Env } from '../../src/env';
import { canonicalEventJSON } from '../../src/integrations/portal-event-work';
import * as mail from '../../src/notifications/email';
import { retryTaskAlertOutbox, taskAlertPublisherConfigured } from '../../src/notifications/portal';
import type { SqlDatabase } from '../../src/platform/ports';
import { SqliteDatabase } from '../../src/platform/sqlite/driver';
import { readMigrations, runMigrations } from '../../src/platform/sqlite/migrate';
import { effectiveMigrationsDirectory } from '../support/migrations';
import { testOrigins } from '../support/origins';
import { D1_SLOW_MS, D1_SUITE, D1_TEST_MS } from '../support/time-budgets';
import { openWorkerdBindings, type WorkerdBindings } from './workerd-harness';

const secret = 'synthetic-event-work-gateway-secret-for-tests-only';
const bearer = 'synthetic-dedicated-event-work-bearer-for-tests-only';
const path = '/api/integrations/portal/event-work-intents';
const id = '56f5df3b-10f1-4ecd-b7a8-2e9f79828451';
const origin = testOrigins.development;
const config = {
  actorEmail: tenantProfile.agent.email,
  teams: {
    av: { projectKey: 'EVENTAV', assigneeEmail: 'event-av@example.org' },
    promotion: { projectKey: 'EVENTAV', assigneeEmail: 'event-av@example.org' },
  },
};
const facts = {
  title: 'Example event',
  purpose: 'Community gathering',
  date: '2026-12-11',
  time: '12:00',
  end_date: '2026-12-11',
  end_time: '13:00',
  timezone: 'UTC',
  campus: 'North',
  location: 'Main hall',
  audience: 'All',
  rooms: ['Hall', 'Lobby'],
  attendance: 100,
  budget_cents: 10000,
  buffer_before_minutes: 15,
  buffer_after_minutes: 15,
  needs: { promotion: false, av: true, facilities: false, registration: false },
};
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
// Independent sender canonicalization and HMAC mirror Portal contract.ts/tasks-sync.ts.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
function payload(
  revision = 1,
  previous: string | null = null,
  cancel = false,
  team = 'av',
  ministry?: string,
) {
  const fields = {
    ...facts,
    ...(ministry === undefined ? {} : { ministry }),
    needs: { ...facts.needs, [team]: !cancel },
  };
  const intent = cancel ? `cancel_${team}` : team;
  return {
    version: 1,
    environment: 'dev',
    event_id: id,
    revision,
    payload_sha256: digest(canonical({ schema_version: 1, fields })),
    idempotency_key: `evt:${id}:r${revision}:${intent}`,
    intent_key: intent,
    operation: cancel ? 'cancel' : 'upsert',
    work: {
      team,
      title: fields.title,
      facts: fields,
      answer: cancel ? null : 'Two microphones',
      previous_task_key: previous,
    },
  };
}
function signature(raw: string, timestamp: string, route = path) {
  const key = createHmac('sha256', secret).update('portal-approval-ingest-v1').digest();
  return `v1=${createHmac('sha256', key)
    .update(`portal-approval-v1\n${timestamp}\nPOST\n${route}\n${digest(raw)}`)
    .digest('hex')}`;
}

for (const backend of ['sqlite', 'd1'] as const)
  describe(`Portal event work (${backend})`, D1_SUITE, () => {
    let db: SqlDatabase,
      sqlite: SqliteDatabase | undefined,
      worker: WorkerdBindings | undefined,
      env: Env;
    const original = profileSupport.tenantExtensions();
    const extension = () => ({
      ...original,
      integrations: { ...original.integrations, portalEventWork: config },
    });
    async function count(table: string) {
      return await db.prepare(`SELECT count(*) AS n FROM ${table}`).first<number>('n');
    }
    async function send(
      body = payload(),
      headers: Record<string, string> = {},
      raw = canonical(body),
      signedRoute = path,
    ) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const pending: Promise<unknown>[] = [];
      const response = await app.request(
        `${origin}${path}`,
        {
          method: 'POST',
          body: raw,
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': body.idempotency_key,
            'X-Tasks-Integration-Request': body.idempotency_key,
            'X-Tasks-Integration-Timestamp': timestamp,
            'X-Tasks-Integration-Signature': signature(raw, timestamp, signedRoute),
            ...headers,
          },
        },
        env,
        { waitUntil: (promise) => pending.push(promise), passThroughOnException() {}, props: {} },
      );
      await Promise.all(pending);
      return response;
    }
    async function member(email: string, principal: string, portalId: number | null) {
      await db
        .prepare('INSERT OR IGNORE INTO users (email,principal_type,portal_db_id) VALUES (?,?,?)')
        .bind(email, principal, portalId)
        .run();
      const uid = await db
        .prepare('SELECT id FROM users WHERE email=?')
        .bind(email)
        .first<number>('id');
      await db
        .prepare(
          "INSERT OR IGNORE INTO user_permissions (user_id,permission_key) VALUES (?,'tasks.view')",
        )
        .bind(uid)
        .run();
      await db
        .prepare(
          "INSERT OR IGNORE INTO workspace_members (workspace_id,user_id,role) SELECT id,?,'member' FROM workspaces WHERE workspace_key=?",
        )
        .bind(uid, tenantProfile.workspaceKey)
        .run();
      await db
        .prepare(
          "INSERT OR IGNORE INTO project_members (project_id,user_id,role) SELECT id,?,'editor' FROM projects WHERE project_key=?",
        )
        .bind(uid, 'EVENTAV')
        .run();
      return uid;
    }
    async function routeMinistry() {
      const addresses = [
        'coordinator',
        'inactive',
        'outsider',
        'restricted',
        'notasks',
        'noevents',
        'optout',
        'emailonly',
      ];
      const emails = addresses.map((name) => `${name}@example.org`);
      await db.batch([
        ...emails.map((email, i) =>
          db
            .prepare(
              'INSERT OR IGNORE INTO users (email,principal_type,portal_db_id) VALUES (?,?,?)',
            )
            .bind(email, 'human', email === 'emailonly@example.org' ? null : 1200 + i),
        ),
        ...emails.map((email) =>
          db
            .prepare(
              "INSERT OR IGNORE INTO user_permissions (user_id,permission_key) SELECT id,'tasks.view' FROM users WHERE email=?",
            )
            .bind(email),
        ),
        ...emails.map((email) =>
          db
            .prepare(
              "INSERT OR IGNORE INTO workspace_members (workspace_id,user_id,role) SELECT w.id,u.id,'member' FROM workspaces w JOIN users u ON u.email=? WHERE w.workspace_key=?",
            )
            .bind(email, tenantProfile.workspaceKey),
        ),
        ...emails.map((email) =>
          db
            .prepare(
              "INSERT OR IGNORE INTO project_members (project_id,user_id,role) SELECT p.id,u.id,'editor' FROM projects p JOIN users u ON u.email=? WHERE p.project_key='EVENTAV'",
            )
            .bind(email),
        ),
        ...emails
          .filter((email) => email !== 'noevents@example.org')
          .map((email) =>
            db
              .prepare(
                "INSERT OR IGNORE INTO user_permissions (user_id,permission_key) SELECT id,'events.view' FROM users WHERE email=?",
              )
              .bind(email),
          ),
        ...emails.map((email) =>
          db
            .prepare(
              'INSERT OR REPLACE INTO user_notification_preferences (user_id,assignment_push) SELECT id,? FROM users WHERE email=?',
            )
            .bind(email === 'optout@example.org' ? 0 : 1, email),
        ),
        db.prepare("UPDATE users SET status='disabled' WHERE email='inactive@example.org'"),
        db.prepare(
          "DELETE FROM workspace_members WHERE user_id=(SELECT id FROM users WHERE email='outsider@example.org')",
        ),
        db.prepare(
          "DELETE FROM project_members WHERE user_id IN (SELECT id FROM users WHERE email IN ('restricted@example.org','notasks@example.org'))",
        ),
        db.prepare(
          "DELETE FROM user_permissions WHERE permission_key='tasks.view' AND user_id=(SELECT id FROM users WHERE email='notasks@example.org')",
        ),
        db
          .prepare(
            "INSERT OR IGNORE INTO user_permissions (user_id,permission_key) SELECT id,'events.view' FROM users WHERE email IN (?,?)",
          )
          .bind(config.teams.promotion.assigneeEmail, config.actorEmail),
      ]);
      const vocabulary = {
        ...profileSupport.DEFAULT_EVENT_VOCABULARY,
        intakeNotifyEmailsByMinistry: {
          cafe: [
            ...emails,
            ' Coordinator@example.org ',
            config.teams.promotion.assigneeEmail,
            config.actorEmail,
          ],
        },
      };
      const resolve = profileSupport.intakeNotifyEmailsForMinistry;
      vi.spyOn(profileSupport, 'intakeNotifyEmailsForMinistry').mockImplementation((ministry) =>
        resolve(ministry, vocabulary),
      );
    }
    beforeAll(async () => {
      if (backend === 'd1') {
        worker = await openWorkerdBindings();
        db = worker.db;
      } else {
        sqlite = new SqliteDatabase(':memory:');
        runMigrations(sqlite.raw, readMigrations(effectiveMigrationsDirectory()));
        db = sqlite;
      }
    }, D1_SLOW_MS);
    beforeEach(async () => {
      vi.spyOn(profileSupport, 'tenantExtensions').mockImplementation(extension);
      await db.prepare('DROP TRIGGER IF EXISTS event_test_failure').run();
      for (const table of [
        'portal_event_work_receipts',
        'portal_event_work_links',
        'notification_outbox',
        'notification_deliveries',
        'tasks',
      ])
        await db.prepare(`DELETE FROM ${table}`).run();
      await db
        .prepare(
          "INSERT OR IGNORE INTO projects (project_key,name,workspace_id,visibility) SELECT 'EVENTAV','Event AV',id,'private' FROM workspaces WHERE workspace_key=?",
        )
        .bind(tenantProfile.workspaceKey)
        .run();
      await member(config.actorEmail, 'agent', null);
      const assignee = await member(config.teams.av.assigneeEmail, 'human', 991);
      await db
        .prepare(
          'INSERT OR REPLACE INTO user_notification_preferences (user_id,assignment_in_app,assignment_push) VALUES (?,1,0)',
        )
        .bind(assignee)
        .run();
      env = {
        DB: db,
        EVENT_ASSETS: { put: async () => {}, get: async () => null, delete: async () => {} },
        ASSETS: {
          fetch: async () => new Response('spa'),
          connect: () => {
            throw new Error('unused');
          },
        },
        ENVIRONMENT: 'dev',
        RELEASE_SHA: 'test',
        TASKS_GATEWAY_ASSERTION_SECRET: secret,
        TASKS_PUBLIC_ORIGIN: origin,
      } as Env;
    }, D1_TEST_MS);
    afterEach(() => vi.restoreAllMocks());
    afterAll(async () => {
      sqlite?.close();
      await worker?.dispose();
    }, D1_TEST_MS);

    it('matches canonical sorted-key JSON, including Unicode and arrays', () => {
      const value = { z: ['é', { b: 2, a: true }], a: null };
      expect(canonicalEventJSON(value)).toBe(canonical(value));
    });
    it('accepts the exact Portal HMAC-only contract and saves an outbox receipt atomically', async () => {
      const res = await send();
      expect(res.status).toBe(201);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(await res.json()).toEqual({
        ok: true,
        task: { key: `EVT-${id}-av`, url: `${origin}/tasks/EVT-${id}-av` },
        notification_receipt: expect.stringMatching(/^notification_outbox:\d+$/),
      });
      for (const table of [
        'tasks',
        'portal_event_work_links',
        'portal_event_work_receipts',
        'notification_outbox',
        'task_events',
      ])
        expect(await count(table)).toBe(1);
    });
    it('binds optional ministry to the approved facts hash and validates its bounds', async () => {
      for (const value of [' ', 'x'.repeat(121), 'Youth\nMinistry', 'Youth\tMinistry']) {
        expect((await send(payload(1, null, false, 'promotion', value))).status).toBe(400);
      }
      const changed = payload(1, null, false, 'promotion', 'Education');
      changed.work.facts.ministry = 'Outreach';
      expect((await send(changed)).status).toBe(422);
      expect(await count('tasks')).toBe(0);
    });

    it(
      'grants per-task participant access and reserves authorized promotion alerts once without emailing in dev',
      async () => {
        await routeMinistry();
        const email = vi.spyOn(mail, 'sendUserNotification');
        const body = payload(1, null, false, 'promotion', ' Café ');
        const first = await send(body);
        expect(first.status).toBe(201);
        const result = (await first.json()) as {
          task: { key: string };
          notification_receipt: string;
        };
        const rows = await db
          .prepare(
            'SELECT o.id,u.email,o.push_requested FROM notification_outbox o JOIN users u ON u.id=o.user_id ORDER BY o.id',
          )
          .all();
        expect(rows.results).toEqual([
          {
            id: expect.any(Number),
            email: config.teams.promotion.assigneeEmail,
            push_requested: 0,
          },
          { id: expect.any(Number), email: 'coordinator@example.org', push_requested: 1 },
          { id: expect.any(Number), email: 'restricted@example.org', push_requested: 1 },
        ]);
        const participants = await db
          .prepare(
            'SELECT u.email FROM active_task_participants tp JOIN tasks t ON t.id=tp.task_id JOIN users u ON u.id=tp.user_id WHERE t.task_key=? ORDER BY u.email',
          )
          .bind(result.task.key)
          .all<{ email: string }>();
        expect(participants.results.map((r) => r.email)).toEqual([
          'coordinator@example.org',
          'emailonly@example.org',
          'optout@example.org',
          'restricted@example.org',
        ]);
        // Non-member ministry recipient stays out of private project membership.
        expect(
          await db
            .prepare(
              "SELECT 1 FROM project_members pm JOIN users u ON u.id=pm.user_id WHERE u.email='restricted@example.org'",
            )
            .first(),
        ).toBeNull();
        expect(result.notification_receipt).toBe(`notification_outbox:${rows.results[0]?.id}`);
        expect(await (await send(body)).json()).toEqual(result);
        expect((await send(payload(1, null, false, 'av', 'Café'))).status).toBe(201);
        // Participant access is per-task only: restricted cannot access the sibling private AV task.
        const restricted = await db
          .prepare("SELECT id FROM users WHERE email='restricted@example.org'")
          .first<{ id: number }>();
        expect(
          await mail.canReceiveNotification(
            env,
            restricted?.id ?? 0,
            'task',
            result.task.key,
            'assignment',
            true,
          ),
        ).toBe(true);
        expect(
          await mail.canReceiveNotification(
            env,
            restricted?.id ?? 0,
            'task',
            `EVT-${id}-av`,
            'comment',
          ),
        ).toBe(false);
        // Manual participant removal is preserved across subsequent approved revisions.
        await db
          .prepare(
            'DELETE FROM task_participants WHERE user_id=? AND task_id=(SELECT id FROM tasks WHERE task_key=?)',
          )
          .bind(restricted?.id ?? 0, result.task.key)
          .run();
        await db
          .prepare(
            "INSERT INTO task_events (task_id,actor_user_id,action,changes_json) SELECT id,(SELECT id FROM users WHERE email=?),'participant_removed',json_object('userId',?) FROM tasks WHERE task_key=?",
          )
          .bind(config.actorEmail, restricted?.id ?? 0, result.task.key)
          .run();
        expect((await send(payload(2, result.task.key, false, 'promotion', 'Café'))).status).toBe(
          200,
        );
        const participantsAfterRemoval = await db
          .prepare(
            'SELECT u.email FROM active_task_participants tp JOIN tasks t ON t.id=tp.task_id JOIN users u ON u.id=tp.user_id WHERE t.task_key=? ORDER BY u.email',
          )
          .bind(result.task.key)
          .all<{ email: string }>();
        expect(participantsAfterRemoval.results.map((r) => r.email)).toEqual([
          'coordinator@example.org',
          'emailonly@example.org',
          'optout@example.org',
        ]);
        expect((await send(payload(3, result.task.key, true, 'promotion', 'Café'))).status).toBe(
          200,
        );
        expect((await send(payload(4, result.task.key, false, 'promotion', 'Other'))).status).toBe(
          200,
        );
        expect(await count('notification_outbox')).toBe(8);
        expect(email).not.toHaveBeenCalled();
        expect(await count('notification_deliveries')).toBe(0);
      },
      D1_TEST_MS,
    );

    it(
      'only schedules eligible emails after commit and leaves preference and quota enforcement to the mail service',
      async () => {
        await routeMinistry();
        const body = payload(1, null, false, 'promotion', 'Café');
        // Simulate future email enablement without changing the receiver or sending mail.
        const deliver = mail.sendUserNotification;
        vi.spyOn(mail, 'notificationsConfigured').mockReturnValue(true);
        const email = vi
          .spyOn(mail, 'sendUserNotification')
          .mockResolvedValue({ status: 'skipped' });
        await db
          .prepare(
            "CREATE TRIGGER event_test_failure BEFORE INSERT ON portal_event_work_receipts BEGIN SELECT RAISE(ABORT,'synthetic_failure'); END",
          )
          .run();
        try {
          expect((await send(body)).status).toBe(503);
          expect(await count('notification_outbox')).toBe(0);
          expect(await count('task_participants')).toBe(0);
          expect(email).not.toHaveBeenCalled();
        } finally {
          await db.prepare('DROP TRIGGER event_test_failure').run();
        }
        await Promise.all([send(body), send(body)]);
        const allowed = await db
          .prepare(
            "SELECT id FROM users WHERE email IN ('coordinator@example.org','restricted@example.org','optout@example.org','emailonly@example.org')",
          )
          .all<{ id: number }>();
        const calls = email.mock.calls.map(([, n]) => n);
        expect(calls.map((n) => n.userId).sort()).toEqual(allowed.results.map((r) => r.id).sort());
        for (const n of calls)
          expect(n).toMatchObject({
            entityType: 'task',
            entityKey: `EVT-${id}-promotion`,
            kind: 'assignment',
            allowMinistryParticipant: true,
            dedupeKey: `portal-event-ministry:${body.idempotency_key}:${n.userId}`,
          });
        if (tenantProfile.capabilities.emailNotifications) {
          const gateway = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}));
          const mailEnv: Env = {
            ...env,
            ENVIRONMENT: 'production',
            EMAIL_API_ENDPOINT: tenantProfile.integrations.emailGateway.productionOrigin,
            EMAIL_API_CLIENT_ID: tenantProfile.integrations.emailGateway.clientId,
            EMAIL_FROM: tenantProfile.integrations.emailGateway.fromEmail,
            EMAIL_API_SECRET: secret,
          };
          await db
            .prepare(
              "INSERT INTO email_delivery_preferences (user_id,hard_limit) SELECT id,0 FROM users WHERE email='coordinator@example.org'",
            )
            .run();
          await db
            .prepare(
              "UPDATE user_notification_preferences SET assignment_email=0 WHERE user_id=(SELECT id FROM users WHERE email='optout@example.org')",
            )
            .run();
          const statuses = await Promise.all(calls.map((n) => deliver(mailEnv, n)));
          expect(statuses.map((entry) => entry.status).sort()).toEqual([
            'accepted',
            'accepted',
            'skipped',
            'suppressed',
          ]);
          expect(gateway).toHaveBeenCalledTimes(2);
          const sentBodies = gateway.mock.calls.map(([, init]) => String(init?.body ?? ''));
          expect(sentBodies.some((b) => b.includes('emailonly@example.org'))).toBe(true);
          expect(sentBodies.some((b) => b.includes('restricted@example.org'))).toBe(true);
        }
      },
      D1_TEST_MS,
    );

    it.runIf(
      tenantProfile.capabilities.portalAlerts && original.integrations?.portalAlerts?.endpoint,
    )(
      'rechecks participant membership and events.view before delivering a ministry alert',
      async () => {
        await routeMinistry();
        env.TASK_ALERT_PUBLISHER_SECRET = secret;
        expect(taskAlertPublisherConfigured(env)).toBe(true);
        expect((await send(payload(1, null, false, 'promotion', 'Café'))).status).toBe(201);
        // Revoking participant access dead-letters the non-member recipient; revoking events.view dead-letters the member too.
        await db
          .prepare(
            "DELETE FROM task_participants WHERE user_id=(SELECT id FROM users WHERE email='restricted@example.org')",
          )
          .run();
        await db.prepare("DELETE FROM user_permissions WHERE permission_key='events.view'").run();
        const gateway = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}));
        expect(await retryTaskAlertOutbox(env)).toEqual({ attempted: 1 });
        expect(gateway).toHaveBeenCalledTimes(1);
        const ministryOutbox = await db
          .prepare(
            "SELECT status FROM notification_outbox WHERE dedupe_key LIKE 'portal-event-ministry:%'",
          )
          .all<{ status: string }>();
        expect(ministryOutbox.results).toEqual([
          { status: 'dead_letter' },
          { status: 'dead_letter' },
        ]);
      },
      D1_TEST_MS,
    );

    it('returns the exact saved status/body on replay after the task, routing and origin change', async () => {
      const first = await send(),
        raw = await first.text();
      await db.prepare("UPDATE tasks SET title='Human edited',version=version+1").run();
      env.TASKS_PUBLIC_ORIGIN = 'https://changed.example.org';
      vi.mocked(profileSupport.tenantExtensions).mockReturnValue({
        ...original,
        integrations: { ...original.integrations, portalEventWork: { ...config, teams: {} } },
      });
      const second = await send();
      expect(second.status).toBe(first.status);
      expect(await second.text()).toBe(raw);
      expect(await count('tasks')).toBe(1);
      expect(await count('notification_outbox')).toBe(1);
      expect(await count('task_events')).toBe(1);
    });
    it('deduplicates concurrent deliveries with an identical stored response', async () => {
      const responses = await Promise.all([send(), send(), send()]);
      expect(responses.map((r) => r.status)).toEqual([201, 201, 201]);
      expect(new Set(await Promise.all(responses.map((r) => r.text()))).size).toBe(1);
      for (const table of [
        'tasks',
        'notification_outbox',
        'portal_event_work_receipts',
        'task_events',
      ])
        expect(await count(table)).toBe(1);
    });
    it('rejects conflicting facts hashes and changed answers under an existing key', async () => {
      expect((await send()).status).toBe(201);
      const changedHash = payload();
      changedHash.payload_sha256 = '0'.repeat(64);
      expect((await send(changedHash)).status).toBe(409);
      const changedAnswer = payload();
      changedAnswer.work.answer = 'Different answer';
      expect((await send(changedAnswer)).status).toBe(409);
      expect(await count('notification_outbox')).toBe(1);
    });
    it('rejects a facts SHA-256 mismatch before writing anything', async () => {
      const p = payload();
      p.work.facts.purpose = 'Changed approved facts';
      expect((await send(p)).status).toBe(422);
      for (const table of [
        'tasks',
        'portal_event_work_links',
        'portal_event_work_receipts',
        'notification_outbox',
      ])
        expect(await count(table)).toBe(0);
    });
    it('updates, cancels and re-adds the same stable event/team task', async () => {
      const first = (await (await send()).json()) as { task: { key: string } };
      const key = first.task.key;
      expect((await send(payload(2, key))).status).toBe(200);
      expect((await send(payload(3, key, true))).status).toBe(200);
      expect(
        await db.prepare('SELECT status FROM tasks WHERE task_key=?').bind(key).first('status'),
      ).toBe('done');
      expect((await send(payload(4, key))).status).toBe(200);
      expect(
        await db.prepare('SELECT status FROM tasks WHERE task_key=?').bind(key).first('status'),
      ).toBe('not_started');
      expect(await count('tasks')).toBe(1);
      expect(await count('notification_outbox')).toBe(4);
      const oldReplay = await send();
      expect(oldReplay.status).toBe(201);
      expect(await count('notification_outbox')).toBe(4);
    });
    it('rejects out-of-order releases and previous task references outside stable identity', async () => {
      const first = (await (await send(payload(3))).json()) as { task: { key: string } };
      expect((await send(payload(2, first.task.key))).status).toBe(409);
      expect((await send(payload(4, 'SOME-OTHER-TASK'))).status).toBe(409);
      expect((await send(payload(4, null, true))).status).toBe(400);
      expect(await count('tasks')).toBe(1);
      expect(await count('notification_outbox')).toBe(1);
    });
    it.each(['notification_outbox', 'portal_event_work_receipts'])(
      'rolls back task, link, audit and outbox on %s failure',
      async (table) => {
        const before = await count('audit_events');
        await db
          .prepare(
            `CREATE TRIGGER event_test_failure BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'synthetic_failure'); END`,
          )
          .run();
        try {
          expect((await send()).status).toBe(503);
        } finally {
          await db.prepare('DROP TRIGGER event_test_failure').run();
        }
        for (const name of [
          'tasks',
          'portal_event_work_links',
          'portal_event_work_receipts',
          'notification_outbox',
          'task_events',
        ])
          expect(await count(name)).toBe(0);
        expect(await count('audit_events')).toBe(before);
        expect((await send()).status).toBe(201);
      },
    );
    it('rolls back updates when receipt creation fails', async () => {
      const first = (await (await send()).json()) as { task: { key: string } };
      await db
        .prepare(
          "CREATE TRIGGER event_test_failure BEFORE INSERT ON portal_event_work_receipts BEGIN SELECT RAISE(ABORT,'synthetic_failure'); END",
        )
        .run();
      try {
        expect((await send(payload(2, first.task.key, true))).status).toBe(503);
      } finally {
        await db.prepare('DROP TRIGGER event_test_failure').run();
      }
      expect(await db.prepare('SELECT version FROM tasks').first('version')).toBe(1);
      expect(
        await db.prepare('SELECT revision FROM portal_event_work_links').first('revision'),
      ).toBe(1);
      expect(await count('notification_outbox')).toBe(1);
      expect(await count('portal_event_work_receipts')).toBe(1);
    });
    it('recovers the stored response when commit succeeds but the adapter reports an ambiguous error', async () => {
      env.DB = {
        prepare: db.prepare.bind(db),
        batch: async (statements) => {
          await db.batch(statements);
          throw new Error('synthetic_lost_commit_ack');
        },
      };
      expect((await send()).status).toBe(201);
      expect(await count('tasks')).toBe(1);
      expect(await count('notification_outbox')).toBe(1);
      expect(await count('portal_event_work_receipts')).toBe(1);
    });
    it('rolls back all writes if a linked task no longer matches its source identity', async () => {
      const first = (await (await send()).json()) as { task: { key: string } };
      await db.prepare("UPDATE tasks SET source_system='other-source'").run();
      expect((await send(payload(2, first.task.key))).status).toBe(503);
      expect(
        await db.prepare('SELECT revision FROM portal_event_work_links').first('revision'),
      ).toBe(1);
      expect(await db.prepare('SELECT version FROM tasks').first('version')).toBe(1);
      expect(await count('notification_outbox')).toBe(1);
      expect(await count('portal_event_work_receipts')).toBe(1);
    });
    it('saves a response without notification_receipt when the recipient has not opted in', async () => {
      await db
        .prepare('UPDATE user_notification_preferences SET assignment_in_app=0,assignment_push=0')
        .run();
      const res = await send();
      expect(res.status).toBe(201);
      expect(await res.json()).not.toHaveProperty('notification_receipt');
      expect(await count('notification_outbox')).toBe(0);
      expect(await count('portal_event_work_receipts')).toBe(1);
    });
    it('fails closed without configuration or outside dev', async () => {
      env.TASKS_GATEWAY_ASSERTION_SECRET = undefined;
      expect((await send()).status).toBe(503);
      env.TASKS_GATEWAY_ASSERTION_SECRET = secret;
      env.ENVIRONMENT = 'production';
      expect((await send()).status).toBe(404);
      env.ENVIRONMENT = 'dev';
      vi.mocked(profileSupport.tenantExtensions).mockReturnValue(original);
      expect((await send()).status).toBe(404);
      expect(await count('tasks')).toBe(0);
    });
    it.each<Record<string, string>>([
      { 'X-Tasks-Integration-Signature': '' },
      { 'X-Tasks-Integration-Signature': `v1=${'0'.repeat(64)}` },
      { 'X-Tasks-Integration-Timestamp': '1' },
      { 'X-Tasks-Integration-Request': 'another-key' },
      { Cookie: 'session=synthetic' },
      { Upgrade: 'websocket' },
    ])('rejects invalid auth headers %j', async (headers) => {
      expect((await send(payload(), headers)).status).toBe(401);
      expect(await count('tasks')).toBe(0);
    });
    it('binds the signature to the path and body', async () => {
      expect(
        (
          await send(
            payload(),
            {},
            canonical(payload()),
            '/api/integrations/portal/approval-requests',
          )
        ).status,
      ).toBe(401);
      expect(
        (
          await send(
            payload(),
            {
              'X-Tasks-Integration-Signature': signature(
                canonical(payload()),
                String(Math.floor(Date.now() / 1000)),
              ),
            },
            canonical({ ...payload(), revision: 2 }),
          )
        ).status,
      ).toBe(401);
    });
    it('enforces an additional dedicated bearer when configured; bearer alone never authorizes', async () => {
      env.PORTAL_EVENT_WORK_INGEST_SECRET = bearer;
      expect((await send()).status).toBe(401);
      expect((await send(payload(), { Authorization: 'Bearer wrong' })).status).toBe(401);
      expect(
        (
          await send(payload(), {
            Authorization: `Bearer ${bearer}`,
            'X-Tasks-Integration-Signature': '',
          })
        ).status,
      ).toBe(401);
      expect((await send(payload(), { Authorization: `Bearer ${bearer}` })).status).toBe(201);
    });
    it('rejects missing routing and unauthorized project membership', async () => {
      await db
        .prepare('DELETE FROM project_members WHERE user_id=(SELECT id FROM users WHERE email=?)')
        .bind(config.teams.av.assigneeEmail)
        .run();
      expect((await send()).status).toBe(503);
      expect(await count('tasks')).toBe(0);
    });
    it('bounds actual request bytes and rejects malformed JSON and invalid envelope fields', async () => {
      expect((await send(payload(), {}, 'x'.repeat(16385))).status).toBe(400);
      expect((await send(payload(), {}, '{')).status).toBe(400);
      expect((await send(payload(), {}, canonical({ ...payload(), approved: true }))).status).toBe(
        400,
      );
      expect(
        (
          await send(payload(), {
            'Idempotency-Key': 'wrong',
            'X-Tasks-Integration-Request': 'wrong',
          })
        ).status,
      ).toBe(400);
    });
  });
