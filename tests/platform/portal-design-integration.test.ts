/// <reference types="node" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { tenantExtensions } from '../../shared/tenant-profile-support';
import { app } from '../../src/app';
import { admitGoogleSignIn } from '../../src/auth/provision';
import {
  OAUTH_COOKIE,
  SESSION_COOKIE,
  signSession,
  verifyOAuthState,
} from '../../src/auth/session';
import type { Env } from '../../src/env';
import {
  formatPortalDesignRequest,
  type PortalDesignRequest,
  portalDesignRequestSchema,
} from '../../src/integrations/portal-design';
import { taskNotificationOutboxStatement } from '../../src/notifications/email';
import { retryTaskAlertOutbox } from '../../src/notifications/portal';
import { SqliteDatabase } from '../../src/platform/sqlite/driver';
import { readMigrations, runMigrations } from '../../src/platform/sqlite/migrate';
import { effectiveMigrationsDirectory } from '../support/migrations';
import { testOrigins } from '../support/origins';

const secret = 'synthetic-design-secret-for-local-tests-only';
const path = '/api/integrations/portal/design-requests';
const id = '56f5df3b-10f1-4ecd-b7a8-2e9f79828451';
const config = tenantExtensions().integrations?.portalDesign;
const payload: PortalDesignRequest = {
  version: 1,
  environment: 'dev',
  submission_id: id,
  submitted_at: '2026-01-02T03:04:05.123Z',
  requester: { name: 'María Pérez', email: 'maria@example.org' },
  locale: 'es',
  campus: Object.keys(config?.campusLabels ?? {})[1] ?? '',
  design_assets: ['Service Slide', 'Reprint'],
  reprint_details: '  Cincuenta copias\npor favor.  ',
  design_details: '¡Bienvenidos!\nTexto original.',
  specific_elements: '',
  needed_by: '2026-01-01',
  reference_files: [{ name: 'diseño.pdf', type: 'application/pdf', size: 100 }],
};
let db: SqliteDatabase;
let env: Env;
const enabled = Boolean(config);
const origin = testOrigins.development;
function request(body: unknown = payload, headers: Record<string, string> = {}) {
  return app.request(
    `${origin}${path}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${secret}`,
        ...headers,
      },
      body: JSON.stringify(body),
    },
    env,
  );
}
async function user(email: string, principal = 'human') {
  await db
    .prepare(
      'INSERT OR IGNORE INTO users (email, first_name, last_name, principal_type) VALUES (?, ?, ?, ?)',
    )
    .bind(email, 'Test', 'User', principal)
    .run();
  const u = await db
    .prepare('SELECT id, email FROM users WHERE email = ?')
    .bind(email)
    .first<{ id: number; email: string }>();
  if (!u) throw new Error('missing fixture');
  await db
    .prepare(
      "INSERT OR IGNORE INTO user_permissions (user_id, permission_key) VALUES (?, 'tasks.view')",
    )
    .bind(u.id)
    .run();
  await db
    .prepare(
      "INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role) SELECT id, ?, 'member' FROM workspaces WHERE workspace_key = ?",
    )
    .bind(u.id, tenantProfile.workspaceKey)
    .run();
  return u;
}
async function cookie(email: string) {
  const u = await user(email);
  return `${SESSION_COOKIE}=${await signSession(env, u, [])}`;
}
async function count(table: string) {
  return (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n;
}
beforeEach(async () => {
  db = new SqliteDatabase(':memory:');
  runMigrations(db.raw, readMigrations(effectiveMigrationsDirectory()));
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
    SESSION_SECRET: secret,
    GOOGLE_CLIENT_ID: 'synthetic',
    GOOGLE_CLIENT_SECRET: 'synthetic',
    PORTAL_DESIGN_INGEST_SECRET: secret,
  } as Env;
  if (!config) return;
  const actor = await user(config.actorEmail, 'agent');
  const designer = await user(config.assigneeEmail);
  await db
    .prepare(
      "INSERT INTO projects (project_key, name, workspace_id, visibility) SELECT ?, 'Design', id, 'private' FROM workspaces WHERE workspace_key = ?",
    )
    .bind(config.projectKey, tenantProfile.workspaceKey)
    .run();
  for (const [u, role] of [
    [actor.id, 'editor'],
    [designer.id, 'owner'],
  ]) {
    await db
      .prepare(
        'INSERT INTO project_members (project_id, user_id, role) SELECT id, ?, ? FROM projects WHERE project_key = ?',
      )
      .bind(u, role, config.projectKey)
      .run();
  }
});
afterEach(() => db.close());

describe('design payload and formatter', () => {
  it('preserves Spanish, overdue dates, file names, and full overflow text', () => {
    const formatted = formatPortalDesignRequest(payload);
    expect(formatted.title).toBe(
      `Design request: María Pérez — ${config?.campusLabels?.[payload.campus] ?? 'No campus'} — due 2026-01-01`,
    );
    expect(formatted.description).toContain(payload.reprint_details);
    expect(formatted.description).toContain('Spanish (es)');
    expect(formatted.description).toContain('diseño.pdf');
    const large = {
      ...payload,
      design_details: 'á'.repeat(20_000),
      specific_elements: 'z'.repeat(20_000),
      reprint_details: 'r'.repeat(20_000),
    };
    const result = formatPortalDesignRequest(large);
    expect(result.description.length).toBeLessThanOrEqual(10_000);
    expect(result.sourceContent.plainText).toContain(large.design_details);
    expect(result.sourceContent.plainText).toContain(large.specific_elements);
    expect(result.sourceContent.plainText).toContain(large.reprint_details);
    expect(
      formatPortalDesignRequest({
        ...payload,
        requester: { ...payload.requester, name: 'x'.repeat(320) },
      }).title.length,
    ).toBeLessThanOrEqual(240);
  });
  it('accepts legacy payloads and shows unspecified language immediately after assets', () => {
    expect(portalDesignRequestSchema.parse(payload)).toEqual(payload);
    const formatted = formatPortalDesignRequest(payload);
    expect(formatted.description).toContain(
      `Design assets: ${payload.design_assets.join(', ')}\n\nDesign language: Not specified\n\nDesign details:`,
    );
    expect(formatPortalDesignRequest({ ...payload, design_language: '' })).toEqual(formatted);
  });
  it.each([
    ['', 'Not specified'],
    ['en', 'English'],
    ['es', 'Spanish'],
    ['bilingual', 'Bilingual (English & Spanish)'],
  ] as const)(
    'accepts and formats design language %s independently of request locale',
    (value, label) => {
      const parsed = portalDesignRequestSchema.parse({ ...payload, design_language: value });
      expect(formatPortalDesignRequest(parsed).description).toContain(`Design language: ${label}`);
      expect(formatPortalDesignRequest(parsed).description).toContain(
        'Request language: Spanish (es)',
      );
      if (value !== 'bilingual') {
        expect(formatPortalDesignRequest(parsed).title).toBe(
          formatPortalDesignRequest(payload).title,
        );
      }
    },
  );
  it.each([undefined, '', 'en', 'es', 'bilingual'] as const)(
    'preserves the complete title suffix and 240-character cap for language %s',
    (design_language) => {
      const ending = ` — ${config?.campusLabels?.[payload.campus] ?? 'No campus'}${design_language === 'bilingual' ? ' — Bilingual' : ''} — due 2026-01-01`;
      const request = { ...payload, design_language };
      expect(formatPortalDesignRequest(request).title).toBe(`Design request: María Pérez${ending}`);
      const title = formatPortalDesignRequest({
        ...request,
        requester: { ...payload.requester, name: 'x'.repeat(320) },
      }).title;
      expect(title).toHaveLength(240);
      expect(title.endsWith(ending)).toBe(true);
    },
  );
  it('rejects malformed dates, uppercase UUIDs, unknown fields, duplicate assets and unsafe file metadata', () => {
    for (const patch of [
      { version: 2 },
      { design_language: 'fr' },
      { design_language: null },
      { needed_by: '2026-02-30' },
      { submitted_at: '2026-01-01T01:00:00+01:00' },
      { submission_id: id.toUpperCase() },
      { unknown: true },
      { requester: { ...payload.requester, actor: 'x' } },
      { design_assets: ['Service Slide', 'Service Slide'] },
      { design_assets: ['Unknown'] },
      { reference_files: [{ name: 'a', type: 'text/html', size: 10 }] },
      { reference_files: [{ ...payload.reference_files[0], url: 'https://example.org' }] },
      { reference_files: [{ name: '../a.pdf', type: 'application/pdf', size: -1 }] },
    ])
      expect(
        portalDesignRequestSchema.safeParse({ ...payload, ...patch }).success,
        JSON.stringify(patch),
      ).toBe(false);
  });
});

describe.runIf(!enabled)('design integration default off', () => {
  it('returns 503 without a profile, even with a secret', async () => {
    expect((await request()).status).toBe(503);
    expect(
      (
        await app.request(
          `${origin}${path}/health`,
          { headers: { Authorization: `Bearer ${secret}` } },
          env,
        )
      ).status,
    ).toBe(503);
    expect(await count('tasks')).toBe(0);
  });
});

describe.runIf(enabled)('design integration with real SQLite transactions', () => {
  it('checks configuration, constant-time bearer credentials, content type, lane and byte limits', async () => {
    const health = (headers = { Authorization: `Bearer ${secret}` }) =>
      app.request(`${origin}${path}/health`, { headers }, env);
    expect((await health()).status).toBe(200);
    delete env.PORTAL_DESIGN_INGEST_SECRET;
    expect((await health()).status).toBe(503);
    env.PORTAL_DESIGN_INGEST_SECRET = secret;
    expect((await health({ Authorization: `Bearer ${'x'.repeat(secret.length)}` })).status).toBe(
      401,
    );
    expect((await request(payload, { 'Content-Type': 'text/plain' })).status).toBe(400);
    expect((await request({ ...payload, environment: 'production' })).status).toBe(400);
    expect((await request({ ...payload, design_details: '😀'.repeat(40_000) })).status).toBe(400);
    const huge = {
      ...payload,
      design_details: '😀'.repeat(20_000),
      specific_elements: '😀'.repeat(20_000),
    };
    for (const headers of [{}, { 'Content-Length': '1' }, { 'Content-Length': '200000' }] as Record<
      string,
      string
    >[]) {
      const response = await request(huge, headers);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'payload_too_large' });
    }
    expect(await count('tasks')).toBe(0);
  });
  it('fails readiness for disabled/missing identities, memberships or a public project', async () => {
    const health = () =>
      app.request(
        `${origin}${path}/health`,
        { headers: { Authorization: `Bearer ${secret}` } },
        env,
      );
    for (const sql of [
      "UPDATE users SET status='disabled' WHERE email = ?",
      'DELETE FROM workspace_members WHERE user_id = (SELECT id FROM users WHERE email = ?)',
      'DELETE FROM project_members WHERE user_id = (SELECT id FROM users WHERE email = ?)',
    ]) {
      db.raw.exec('SAVEPOINT readiness');
      await db.prepare(sql).bind(config?.assigneeEmail).run();
      expect((await health()).status).toBe(503);
      expect((await request()).status).toBe(503);
      db.raw.exec('ROLLBACK TO readiness; RELEASE readiness');
    }
    await db
      .prepare("UPDATE projects SET visibility='workspace' WHERE project_key = ?")
      .bind(config?.projectKey)
      .run();
    expect((await health()).status).toBe(503);
  });
  it('adds a matching requester once and never restores removed access on replay', async () => {
    const requester = await user(payload.requester.email.toUpperCase());
    const headers = { Cookie: await cookie(requester.email) };
    const url = `${origin}/r/portal-design-request/${id}`;
    expect((await app.request(url, { headers }, env)).status).toBe(404);
    expect((await request()).status).toBe(201);
    expect((await request()).status).toBe(200);
    expect((await app.request(url, { headers }, env)).status).toBe(302);
    expect(await count('task_participants')).toBe(1);
    expect(await db.prepare('SELECT user_id FROM task_participants').first()).toMatchObject({
      user_id: requester.id,
    });
    expect(await count('task_events')).toBe(2);
    expect(await count('notification_outbox')).toBe(0);
    expect(await count('notification_deliveries')).toBe(0);
    db.raw.exec('DELETE FROM task_participants');
    expect((await request()).status).toBe(200);
    expect(await count('task_participants')).toBe(0);
    expect((await app.request(url, { headers }, env)).status).toBe(404);
  });
  it.runIf(tenantProfile.capabilities.portalAlerts)(
    'checks participant grants when queuing and retrying comment alerts',
    async () => {
      const requester = await user(payload.requester.email);
      await db.prepare('UPDATE users SET portal_db_id=42 WHERE id=?').bind(requester.id).run();
      await db
        .prepare(
          'INSERT INTO user_notification_preferences(user_id,comment_in_app,mention_in_app) VALUES (?,1,1)',
        )
        .bind(requester.id)
        .run();
      expect((await request()).status).toBe(201);
      const audit = await db
        .prepare("SELECT request_id,entity_key FROM audit_events WHERE action='task.created'")
        .first<{ request_id: string; entity_key: string }>();
      if (!audit) throw new Error('Missing creation audit');
      env.TASK_ALERT_PUBLISHER_SECRET = 'p'.repeat(40);
      const gateway = vi.fn(async () => new Response('{}', { status: 202 }));
      vi.stubGlobal('fetch', gateway);
      try {
        for (const kind of ['comment', 'mention'] as const) {
          const statement = taskNotificationOutboxStatement(
            env,
            {
              userId: requester.id,
              kind,
              entityType: 'task',
              entityKey: audit.entity_key,
              taskVersion: 1,
              dedupeKey: kind,
              heading: 'Update',
              message: 'Update',
              subject: 'Update',
              url: origin,
            },
            audit.request_id,
            true,
          );
          expect((await statement?.run())?.meta.changes).toBe(1);
          if (kind === 'mention') db.raw.exec('DELETE FROM task_participants');
          expect(await retryTaskAlertOutbox(env)).toEqual({
            attempted: kind === 'comment' ? 1 : 0,
          });
        }
        expect(gateway).toHaveBeenCalledTimes(1);
        expect(
          (await db.prepare('SELECT status FROM notification_outbox ORDER BY id').all()).results,
        ).toEqual([{ status: 'delivered' }, { status: 'dead_letter' }]);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
  it.each([
    "UPDATE users SET status='disabled' WHERE id=?",
    'DELETE FROM workspace_members WHERE user_id=?',
    'DELETE FROM user_permissions WHERE user_id=?',
  ])('skips an ineligible requester after %s', async (sql) => {
    const requester = await user(payload.requester.email);
    await db.prepare(sql).bind(requester.id).run();
    expect((await request()).status).toBe(201);
    expect(await count('task_participants')).toBe(0);
    expect(await count('tasks')).toBe(1);
  });
  it('creates once atomically, replays reordered JSON, retains human edits, and conflicts on changed payload', async () => {
    const responses = await Promise.all([request(), request()]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
    const data = (await responses[0].json()) as {
      task: { key: string; reference: string; url: string };
    };
    expect(data.task.url).toBe(`${origin}/r/portal-design-request/${id}`);
    expect(data.task.reference).toMatch(/^T-\d+$/);
    const row = await db
      .prepare('SELECT * FROM tasks WHERE task_key = ?')
      .bind(data.task.key)
      .first<Record<string, unknown>>();
    expect(row).toMatchObject({
      status: 'not_started',
      priority: 'medium',
      due_date: payload.needed_by,
      source_system: 'portal-design-request',
      source_id: id,
    });
    expect(row?.sort_key).toContain(payload.needed_by);
    expect(await count('tasks')).toBe(1);
    expect(await count('task_events')).toBe(1);
    expect(await count('task_participants')).toBe(0);
    expect(
      await db
        .prepare("SELECT changes_json FROM audit_events WHERE action='task.participant_skipped'")
        .first(),
    ).toMatchObject({ changes_json: JSON.stringify({ reason: 'no_eligible_workspace_user' }) });
    expect(
      (
        await db
          .prepare("SELECT COUNT(*) n FROM audit_events WHERE action='task.created'")
          .first<{ n: number }>()
      )?.n,
    ).toBe(1);
    await db
      .prepare("UPDATE tasks SET title='Human edit', status='done' WHERE task_key = ?")
      .bind(data.task.key)
      .run();
    const reordered = {
      ...payload,
      requester: { email: payload.requester.email, name: payload.requester.name },
    };
    expect((await request(reordered)).status).toBe(200);
    expect((await request({ ...payload, design_details: 'changed' })).status).toBe(409);
    expect((await db.prepare('SELECT title FROM tasks').first())?.title).toBe('Human edit');
  });
  it('rolls back task and event if the audit write fails, then retries cleanly', async () => {
    db.raw.exec(
      "CREATE TRIGGER fail_design_audit BEFORE INSERT ON audit_events WHEN NEW.action = 'task.created' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END",
    );
    expect((await request()).status).toBe(503);
    expect(await count('tasks')).toBe(0);
    expect(await count('task_events')).toBe(0);
    db.raw.exec('DROP TRIGGER fail_design_audit');
    expect((await request()).status).toBe(201);
  });
  it('attaches a later Google sign-in to the pre-created designer without changing its identity', async () => {
    const before = await db
      .prepare('SELECT id, google_subject FROM users WHERE email = ?')
      .bind(config?.assigneeEmail)
      .first<{ id: number; google_subject: string | null }>();
    expect(before?.google_subject).toBeNull();
    const after = await admitGoogleSignIn(env, {
      email: config?.assigneeEmail ?? '',
      firstName: 'Design',
      lastName: 'User',
      photoUrl: null,
      subject: 'synthetic-google-subject',
    });
    expect(after.id).toBe(before?.id);
  });
  it('redirects through sign-in with returnTo; private denial and malformed ID share a generic page', async () => {
    const url = `${origin}/r/portal-design-request/${id}`;
    const anonymous = await app.request(url, {}, env);
    expect(anonymous.status).toBe(302);
    expect(anonymous.headers.get('Location')).toBe(
      `/auth/login?returnTo=${encodeURIComponent(`/r/portal-design-request/${id}`)}`,
    );
    const login = await app.request(`${origin}${anonymous.headers.get('Location')}`, {}, env);
    const oauthCookie = login.headers
      .get('set-cookie')
      ?.match(new RegExp(`${OAUTH_COOKIE}=([^;]+)`))?.[1];
    expect(oauthCookie).toBeTruthy();
    expect((await verifyOAuthState(env, oauthCookie ?? '')).returnTo).toBe(
      `/r/portal-design-request/${id}`,
    );
    const memberCookie = await cookie(config?.assigneeEmail ?? 'designer@example.org');
    const pending = await app.request(url, { headers: { Cookie: memberCookie } }, env);
    expect(pending.status).toBe(200);
    expect(pending.headers.get('Cache-Control')).toBe('no-store');
    expect(await pending.text()).toContain('still being added');
    const outsiderCookie = await cookie('outsider@example.org');
    const denied = await app.request(url, { headers: { Cookie: outsiderCookie } }, env);
    const malformed = await app.request(
      `${origin}/r/portal-design-request/not-a-uuid`,
      { headers: { Cookie: memberCookie } },
      env,
    );
    expect(denied.status).toBe(404);
    expect(await denied.text()).toBe(await malformed.text());
    expect((await request()).status).toBe(201);
    const found = await app.request(url, { headers: { Cookie: memberCookie } }, env);
    expect(found.status).toBe(302);
    expect(found.headers.get('Location')).toBe(`/tasks/DESIGN-${id}`);
    expect((await app.request(url, { headers: { Cookie: outsiderCookie } }, env)).status).toBe(404);
  });
});
