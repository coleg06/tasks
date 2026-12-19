/// <reference types="node" />

import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as profile from '../../shared/tenant-profile';
import { tenantProfile } from '../../shared/tenant-profile';
import * as profileSupport from '../../shared/tenant-profile-support';
import { app } from '../../src/app';
import {
  OAUTH_COOKIE,
  SESSION_COOKIE,
  signSession,
  verifyOAuthState,
} from '../../src/auth/session';
import type { Env } from '../../src/env';
import {
  derivePortalApprovalKey,
  portalApprovalSignature,
  portalApprovalSigningInput,
} from '../../src/integrations/portal-approval';
import { SqliteDatabase } from '../../src/platform/sqlite/driver';
import { readMigrations, runMigrations } from '../../src/platform/sqlite/migrate';
import { effectiveMigrationsDirectory } from '../support/migrations';
import { testOrigins } from '../support/origins';

const secret = 'synthetic-gateway-secret-for-local-tests-only';
const path = '/api/integrations/portal/approval-requests';
const id = '56f5df3b-10f1-4ecd-b7a8-2e9f79828451';
const eventId = '00000000-0000-4000-8000-000000000002';
const portalOrigin = 'https://dev.portal.example.org';
const originalExtensions = profileSupport.tenantExtensions();
const config = {
  projectKey: 'APPROVALS',
  assigneeEmail: 'approver@example.org',
  actorEmail: tenantProfile.agent.email,
  environment: 'deployment' as const,
  devOnly: true,
};
const payload = {
  version: 1,
  environment: 'dev',
  approval_id: id,
  form_slug: 'time-off',
  status: 'submitted',
  submitted_at: '2026-01-02T03:04:05.123Z',
  requester_name: 'María Pérez',
  title: 'Time off: María Pérez',
  summary_lines: ['Dates: January 5–6', 'Hours: 16'],
  portal_url: `${portalOrigin}/v2/forms/approvals.php?id=${id}`,
};
const event = {
  version: 1,
  event_id: eventId,
  type: 'approval.request.approved.v1',
  status: 'approved',
  actor_name: 'Test Approver',
  comment: '¡Aprobado!',
};
let db: SqliteDatabase;
let env: Env;
const origin = testOrigins.development;

// Independent Node implementation acts as the sender; do not use the verifier to sign its tests.
function signature(raw: string, timestamp: string, route: string, method = 'POST') {
  const key = createHmac('sha256', secret).update('portal-approval-ingest-v1').digest();
  const input = `portal-approval-v1\n${timestamp}\n${method}\n${route}\n${createHash('sha256').update(raw).digest('hex')}`;
  return `v1=${createHmac('sha256', key).update(input).digest('hex')}`;
}
function rawRequest(raw: string, route = path, headers: Record<string, string> = {}) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  return app.request(
    `${origin}${route}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Tasks-Integration-Timestamp': timestamp,
        'X-Tasks-Integration-Request': crypto.randomUUID(),
        'X-Tasks-Integration-Signature': signature(raw, timestamp, route),
        ...headers,
      },
      body: raw,
    },
    env,
  );
}
function request(body: unknown = payload, headers: Record<string, string> = {}) {
  return rawRequest(JSON.stringify(body), path, headers);
}
function sendEvent(body: unknown = event, approvalId = id, headers: Record<string, string> = {}) {
  return rawRequest(JSON.stringify(body), `${path}/${approvalId}/events`, headers);
}
function health(headers: Record<string, string> = {}) {
  const route = `${path}/health`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  return app.request(
    `${origin}${route}`,
    {
      method: 'GET',
      headers: {
        'X-Tasks-Integration-Timestamp': timestamp,
        'X-Tasks-Integration-Request': crypto.randomUUID(),
        'X-Tasks-Integration-Signature': signature('', timestamp, route, 'GET'),
        ...headers,
      },
    },
    env,
  );
}
async function member(email: string, role = 'editor', projectKey = config.projectKey) {
  const u = await user(email);
  await db
    .prepare(
      'INSERT INTO project_members (project_id, user_id, role) SELECT id, ?, ? FROM projects WHERE project_key = ?',
    )
    .bind(u.id, role, projectKey)
    .run();
  return u;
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
  vi.spyOn(profileSupport, 'tenantExtensions').mockReturnValue({
    ...originalExtensions,
    integrations: { ...originalExtensions.integrations, portalApproval: config },
  });
  vi.spyOn(profile, 'tenantPortalOrigin').mockReturnValue(portalOrigin);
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
    TASKS_GATEWAY_ASSERTION_SECRET: secret,
  } as Env;
  const actor = await user(config.actorEmail, 'agent');
  const designer = await user(config.assigneeEmail);
  await db
    .prepare(
      "INSERT INTO projects (project_key, name, workspace_id, visibility) SELECT ?, 'Approvals', id, 'private' FROM workspaces WHERE workspace_key = ?",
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
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe('approval HMAC contract', () => {
  it('matches every byte of the shared sender/verifier vector', async () => {
    const vector = JSON.parse(
      readFileSync(
        new URL('../fixtures/portal-approval-tasks-hmac-vector.json', import.meta.url),
        'utf8',
      ),
    );
    expect(vector.derivationContext).toBe('portal-approval-ingest-v1');
    expect(Buffer.from(await derivePortalApprovalKey(vector.secret)).toString('hex')).toBe(
      vector.derivedKeyHex,
    );
    const bytes = new TextEncoder().encode(vector.body);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(vector.bodySha256);
    expect(
      await portalApprovalSigningInput(vector.timestamp, vector.method, vector.path, bytes),
    ).toBe(vector.signingInput);
    expect(
      await portalApprovalSignature(
        vector.secret,
        vector.timestamp,
        vector.method,
        vector.path,
        bytes,
      ),
    ).toBe(vector.signature);
    env.TASKS_GATEWAY_ASSERTION_SECRET = vector.secret;
    vi.spyOn(Date, 'now').mockReturnValue(Number(vector.timestamp) * 1000);
    // The frozen vector intentionally has a minimal, schema-invalid body: 400 proves auth passed.
    const response = await rawRequest(vector.body, vector.path, {
      'X-Tasks-Integration-Timestamp': vector.timestamp,
      'X-Tasks-Integration-Signature': vector.signature,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_approval_request' });
  });
  it('rejects expired/future timestamps, malformed request IDs, and bad or cross-domain signatures', async () => {
    for (const skew of [-61, 61]) {
      const timestamp = String(Math.floor(Date.now() / 1000) + skew);
      const raw = JSON.stringify(payload);
      expect(
        (
          await request(payload, {
            'X-Tasks-Integration-Timestamp': timestamp,
            'X-Tasks-Integration-Signature': signature(raw, timestamp, path),
          })
        ).status,
      ).toBe(401);
    }
    for (const headers of [
      { 'X-Tasks-Integration-Request': 'bad' },
      { 'X-Tasks-Integration-Timestamp': '1e9' },
      { 'X-Tasks-Integration-Signature': `v1=${'0'.repeat(64)}` },
      { 'X-Tasks-Integration-Signature': `v1=${'A'.repeat(64)}` },
      { 'X-Tasks-Integration-Signature': '' },
    ] as Record<string, string>[])
      expect((await request(payload, headers)).status).toBe(401);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const raw = JSON.stringify(payload);
    for (const [route, method] of [
      [`${path}/other`, 'POST'],
      [path, 'GET'],
    ])
      expect(
        (
          await request(payload, {
            'X-Tasks-Integration-Signature': signature(raw, timestamp, route, method),
          })
        ).status,
      ).toBe(401);
    const wrongKey = createHmac('sha256', secret)
      .update(
        `portal-approval-v1\n${timestamp}\nPOST\n${path}\n${createHash('sha256').update(raw).digest('hex')}`,
      )
      .digest('hex');
    expect(
      (await request(payload, { 'X-Tasks-Integration-Signature': `v1=${wrongKey}` })).status,
    ).toBe(401);
    expect(await count('tasks')).toBe(0);
  });
  it('authenticates raw UTF-8 bytes and accepts both skew boundaries', async () => {
    const fixed = Math.floor(Date.now() / 1000);
    vi.spyOn(Date, 'now').mockReturnValue(fixed * 1000);
    for (const skew of [-60, 60]) {
      const timestamp = String(fixed + skew);
      const raw = JSON.stringify(payload, null, 2);
      expect(
        (
          await rawRequest(raw, path, {
            'X-Tasks-Integration-Timestamp': timestamp,
            'X-Tasks-Integration-Signature': signature(raw, timestamp, path),
          })
        ).status,
      ).toBe(skew < 0 ? 201 : 200);
    }
    const raw = JSON.stringify(payload);
    expect(
      (
        await rawRequest(`${raw} `, path, {
          'X-Tasks-Integration-Signature': signature(raw, String(fixed), path),
        })
      ).status,
    ).toBe(401);
  });
});

describe('approval integration availability and validation', () => {
  it('is absent without opt-in, and absent in production when devOnly', async () => {
    vi.mocked(profileSupport.tenantExtensions).mockReturnValue({
      ...originalExtensions,
      integrations: { ...originalExtensions.integrations, portalApproval: undefined },
    });
    for (const response of [
      await health(),
      await request(),
      await sendEvent(),
      await app.request(`${origin}/r/portal-approval-request/${id}`, {}, env),
    ])
      expect(response.status).toBe(404);
    vi.mocked(profileSupport.tenantExtensions).mockReturnValue({
      ...originalExtensions,
      integrations: { ...originalExtensions.integrations, portalApproval: config },
    });
    env.ENVIRONMENT = 'production';
    for (const response of [
      await health(),
      await request(),
      await sendEvent(),
      await app.request(`${origin}/r/portal-approval-request/${id}`, {}, env),
    ])
      expect(response.status).toBe(404);
    vi.mocked(profileSupport.tenantExtensions).mockReturnValue({
      ...originalExtensions,
      integrations: {
        ...originalExtensions.integrations,
        portalApproval: { ...config, devOnly: false },
      },
    });
    expect((await health()).status).toBe(200);
    expect((await request({ ...payload, environment: 'production' })).status).toBe(201);
  });
  it('checks secret, auth, identity, membership, and private shared project readiness', async () => {
    expect((await app.request(`${origin}${path}/health`, {}, env)).status).toBe(401);
    expect((await health({ 'X-Tasks-Integration-Signature': `v1=${'0'.repeat(64)}` })).status).toBe(
      401,
    );
    expect((await health()).status).toBe(200);
    delete env.TASKS_GATEWAY_ASSERTION_SECRET;
    expect((await health()).status).toBe(503);
    expect((await request()).status).toBe(503);
    env.TASKS_GATEWAY_ASSERTION_SECRET = secret;
    for (const sql of [
      "UPDATE users SET status='disabled' WHERE email = ?",
      'DELETE FROM workspace_members WHERE user_id = (SELECT id FROM users WHERE email = ?)',
      'DELETE FROM project_members WHERE user_id = (SELECT id FROM users WHERE email = ?)',
      'DELETE FROM user_permissions WHERE user_id = (SELECT id FROM users WHERE email = ?)',
    ]) {
      db.raw.exec('SAVEPOINT readiness');
      await db.prepare(sql).bind(config.assigneeEmail).run();
      expect((await health()).status).toBe(503);
      expect((await request()).status).toBe(503);
      db.raw.exec('ROLLBACK TO readiness; RELEASE readiness');
    }
    await db
      .prepare("UPDATE projects SET visibility='workspace' WHERE project_key=?")
      .bind(config.projectKey)
      .run();
    expect((await health()).status).toBe(503);
  });
  it('strictly validates create/event schemas, tenant URL and byte limit independent of Content-Length', async () => {
    for (const patch of [
      { version: 2 },
      { unknown: true },
      { environment: 'production' },
      { approval_id: 'bad' },
      { status: 'unknown' },
      { submitted_at: 'not-date' },
      { title: 'x'.repeat(241) },
      { title: ' ' },
      { summary_lines: Array(13).fill('line') },
      { summary_lines: ['x'.repeat(201)] },
      { portal_url: payload.portal_url.replace(portalOrigin, 'https://evil.example.org') },
      { portal_url: `${payload.portal_url}&extra=true` },
      { portal_url: `${portalOrigin}/v2/forms/approvals.php?id=${eventId}` },
      { assignee_email: 'invalid' },
      { assignee_email: config.assigneeEmail, assigneeEmail: config.assigneeEmail },
    ])
      expect((await request({ ...payload, ...patch })).status, JSON.stringify(patch)).toBe(400);
    expect((await request(payload, { 'Content-Type': 'text/plain' })).status).toBe(400);
    expect((await rawRequest('{')).status).toBe(400);
    for (const headers of [{}, { 'Content-Length': '1' }, { 'Content-Length': '100000' }] as Record<
      string,
      string
    >[]) {
      const response = await request({ ...payload, title: '😀'.repeat(5000) }, headers);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'payload_too_large' });
    }
    for (const patch of [
      { version: 2 },
      { unknown: 1 },
      { type: 'approval.tasks.linked.v1' },
      { status: 'bad' },
      { actor_name: '' },
      { comment: 'x'.repeat(4001) },
      { event_id: 'bad' },
    ])
      expect((await sendEvent({ ...event, ...patch })).status).toBe(400);
    expect((await sendEvent(event, 'bad')).status).toBe(400);
    expect(await count('tasks')).toBe(0);
  });
});

describe('approval task creation and routing', () => {
  it('creates once under concurrent replay, records attribution, retains human edits and rejects changed payloads', async () => {
    const responses = await Promise.all([request(), request()]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
    const data = (await responses[0].json()) as {
      task: { key: string; reference: string; url: string };
    };
    expect(data.task).toEqual({
      key: `APPROVAL-${id}`,
      reference: 'T-1',
      url: `${origin}/r/portal-approval-request/${id}`,
    });
    const row = await db
      .prepare(
        'SELECT t.*, a.email AS assignee, c.email AS creator FROM tasks t JOIN users a ON a.id=t.assignee_user_id JOIN users c ON c.id=t.created_by_user_id',
      )
      .first();
    expect(row).toMatchObject({
      source_system: 'portal-approval',
      source_id: id,
      status: 'not_started',
      title: payload.title,
      assignee: config.assigneeEmail,
      creator: config.actorEmail,
    });
    expect(String(row?.description)).toContain('María Pérez');
    expect(String(row?.description)).toContain(payload.portal_url);
    expect(await count('tasks')).toBe(1);
    expect(await count('task_events')).toBe(1);
    expect(await count('audit_events')).toBe(1);
    await db.prepare("UPDATE tasks SET title='Human edit', status='done'").run();
    expect((await request(Object.fromEntries(Object.entries(payload).reverse()))).status).toBe(200);
    expect((await request({ ...payload, title: 'changed' })).status).toBe(409);
    expect((await db.prepare('SELECT title FROM tasks').first())?.title).toBe('Human edit');
  });
  it('assigns a requested active project editor; safely falls back for outsiders, viewers and disabled users', async () => {
    const remapped = await member('manager@example.org');
    for (const [patch, expected] of [
      [{ assignee_email: remapped.email.toUpperCase() }, remapped.email],
      [{ assigneeEmail: remapped.email }, remapped.email],
      [{ assignee_email: 'missing@example.org' }, config.assigneeEmail],
    ] as const) {
      const approvalId = crypto.randomUUID();
      expect(
        (
          await request({
            ...payload,
            ...patch,
            approval_id: approvalId,
            portal_url: `${portalOrigin}/v2/forms/approvals.php?id=${approvalId}`,
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await db
            .prepare(
              'SELECT u.email FROM tasks t JOIN users u ON u.id=t.assignee_user_id WHERE t.source_id=?',
            )
            .bind(approvalId)
            .first()
        )?.email,
      ).toBe(expected);
    }
    for (const sql of [
      "UPDATE users SET status='disabled' WHERE email=?",
      'DELETE FROM project_members WHERE user_id=(SELECT id FROM users WHERE email=?)',
      "UPDATE project_members SET role='viewer' WHERE user_id=(SELECT id FROM users WHERE email=?)",
    ]) {
      await db.prepare(sql).bind(remapped.email).run();
      const approvalId = crypto.randomUUID();
      expect(
        (
          await request({
            ...payload,
            approval_id: approvalId,
            portal_url: `${portalOrigin}/v2/forms/approvals.php?id=${approvalId}`,
            assignee_email: remapped.email,
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await db
            .prepare(
              'SELECT u.email FROM tasks t JOIN users u ON u.id=t.assignee_user_id WHERE t.source_id=?',
            )
            .bind(approvalId)
            .first()
        )?.email,
      ).toBe(config.assigneeEmail);
      await db.prepare("UPDATE users SET status='active' WHERE email=?").bind(remapped.email).run();
      await db.prepare('DELETE FROM project_members WHERE user_id=?').bind(remapped.id).run();
      await member(remapped.email);
    }
  });
  it('accepts project overrides only through the tenant allowlist and normal membership checks', async () => {
    await db
      .prepare(
        "INSERT INTO projects (project_key,name,workspace_id,visibility) SELECT 'OTHER','Other',id,'private' FROM workspaces WHERE workspace_key=?",
      )
      .bind(tenantProfile.workspaceKey)
      .run();
    await member(config.actorEmail, 'editor', 'OTHER');
    await member(config.assigneeEmail, 'owner', 'OTHER');
    expect((await request({ ...payload, projectKey: 'OTHER' })).status).toBe(400);
    vi.mocked(profileSupport.tenantExtensions).mockReturnValue({
      ...originalExtensions,
      integrations: {
        ...originalExtensions.integrations,
        portalApproval: { ...config, allowedProjectKeys: ['OTHER'] },
      },
    });
    expect((await request({ ...payload, projectKey: 'OTHER' })).status).toBe(201);
    expect(
      (
        await db
          .prepare('SELECT p.project_key FROM tasks t JOIN projects p ON p.id=t.project_id')
          .first()
      )?.project_key,
    ).toBe('OTHER');
  });
  it('rolls back create effects on audit failure and permits retry', async () => {
    db.raw.exec(
      "CREATE TRIGGER fail_approval_audit BEFORE INSERT ON audit_events WHEN NEW.action='task.created' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END",
    );
    expect((await request()).status).toBe(503);
    expect(await count('tasks')).toBe(0);
    expect(await count('task_events')).toBe(0);
    db.raw.exec('DROP TRIGGER fail_approval_audit');
    expect((await request()).status).toBe(201);
  });
});

describe('approval event mirroring', () => {
  it('mirrors status, comment, completion time and version atomically with durable replay and payload conflict', async () => {
    expect((await sendEvent()).status).toBe(404);
    expect((await request()).status).toBe(201);
    const responses = await Promise.all([sendEvent(), sendEvent()]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect(
      (await Promise.all(responses.map((r) => r.json())))
        .map((r) => (r as { replayed: boolean }).replayed)
        .sort(),
    ).toEqual([false, true]);
    expect(await count('task_comments')).toBe(1);
    expect(
      await db.prepare('SELECT status, version, completed_at FROM tasks').first(),
    ).toMatchObject({ status: 'done', version: 2, completed_at: expect.any(String) });
    expect(await db.prepare('SELECT body, mutation_key FROM task_comments').first()).toEqual({
      body: 'Approved by Test Approver in Portal: ¡Aprobado!',
      mutation_key: `portal-approval:${eventId}`,
    });
    expect((await sendEvent({ ...event, comment: 'changed' })).status).toBe(409);
    for (const [status, expected] of [
      ['changes_requested', 'in_progress'],
      ['submitted', 'not_started'],
      ['denied', 'done'],
      ['withdrawn', 'done'],
    ]) {
      expect(
        (await sendEvent({ ...event, event_id: crypto.randomUUID(), status, comment: '' })).status,
      ).toBe(200);
      const row = await db.prepare('SELECT status, completed_at FROM tasks').first();
      expect(row?.status).toBe(expected);
      expect(row?.completed_at).toEqual(expected === 'done' ? expect.any(String) : null);
    }
    expect(await count('task_comments')).toBe(1);
    expect((await sendEvent()).status).toBe(200);
    expect((await db.prepare('SELECT status FROM tasks').first())?.status).toBe('done');
    expect(await count('mobile_idempotency_keys')).toBe(5);
  });
  it('does not apply a valid signature for a different event path, or reuse an event ID across approvals', async () => {
    expect((await request()).status).toBe(201);
    const second = crypto.randomUUID();
    expect(
      (
        await request({
          ...payload,
          approval_id: second,
          portal_url: `${portalOrigin}/v2/forms/approvals.php?id=${second}`,
        })
      ).status,
    ).toBe(201);
    const raw = JSON.stringify(event),
      timestamp = String(Math.floor(Date.now() / 1000));
    expect(
      (
        await sendEvent(event, second, {
          'X-Tasks-Integration-Signature': signature(raw, timestamp, `${path}/${id}/events`),
        })
      ).status,
    ).toBe(401);
    expect((await sendEvent()).status).toBe(200);
    expect((await sendEvent(event, second)).status).toBe(409);
    expect(
      (await db.prepare('SELECT status FROM tasks WHERE source_id=?').bind(second).first())?.status,
    ).toBe('not_started');
  });
  it('mirrors events to allowed projects even when the default assignee is not a member', async () => {
    await db
      .prepare(
        "INSERT INTO projects (project_key,name,workspace_id,visibility) SELECT 'OTHER','Other',id,'private' FROM workspaces WHERE workspace_key=?",
      )
      .bind(tenantProfile.workspaceKey)
      .run();
    const alt = await user('alt.approver@example.org');
    await member(config.actorEmail, 'editor', 'OTHER');
    await member(alt.email, 'owner', 'OTHER');
    vi.mocked(profileSupport.tenantExtensions).mockReturnValue({
      ...originalExtensions,
      integrations: {
        ...originalExtensions.integrations,
        portalApproval: { ...config, allowedProjectKeys: ['OTHER'] },
      },
    });
    expect(
      (await request({ ...payload, projectKey: 'OTHER', assignee_email: alt.email })).status,
    ).toBe(201);
    // Retry create after a status-only change should be idempotent (200, not 409).
    expect(
      (
        await request({
          ...payload,
          projectKey: 'OTHER',
          assignee_email: alt.email,
          status: 'approved',
        })
      ).status,
    ).toBe(200);
    // Mirror event without default assignee in OTHER project.
    expect((await sendEvent()).status).toBe(200);
    expect(
      (await db.prepare('SELECT status FROM tasks WHERE source_id=?').bind(id).first())?.status,
    ).toBe('done');
  });
  it('rolls back status, receipt and comment on audit failure and retries cleanly', async () => {
    expect((await request()).status).toBe(201);
    db.raw.exec(
      "CREATE TRIGGER fail_approval_event_audit BEFORE INSERT ON audit_events WHEN NEW.action='comment.created' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END",
    );
    expect((await sendEvent()).status).toBe(503);
    expect(await count('task_comments')).toBe(0);
    expect(await count('mobile_idempotency_keys')).toBe(0);
    expect(await db.prepare('SELECT status, version FROM tasks').first()).toEqual({
      status: 'not_started',
      version: 1,
    });
    db.raw.exec('DROP TRIGGER fail_approval_event_audit');
    expect((await sendEvent()).status).toBe(200);
    expect(await count('task_comments')).toBe(1);
  });
});

describe('approval redirect access control', () => {
  it('preserves sign-in returnTo, shows pending only to project members and hides linked tasks from outsiders', async () => {
    const url = `${origin}/r/portal-approval-request/${id}`;
    const anonymous = await app.request(url, {}, env);
    expect(anonymous.status).toBe(302);
    expect(anonymous.headers.get('Location')).toBe(
      `/auth/login?returnTo=${encodeURIComponent(`/r/portal-approval-request/${id}`)}`,
    );
    const login = await app.request(`${origin}${anonymous.headers.get('Location')}`, {}, env);
    const oauthCookie = login.headers
      .get('set-cookie')
      ?.match(new RegExp(`${OAUTH_COOKIE}=([^;]+)`))?.[1];
    expect((await verifyOAuthState(env, oauthCookie ?? '')).returnTo).toBe(
      `/r/portal-approval-request/${id}`,
    );
    const memberCookie = await cookie(config.assigneeEmail),
      outsiderCookie = await cookie('outsider@example.org');
    expect((await app.request(url, { headers: { Cookie: memberCookie } }, env)).status).toBe(200);
    expect((await app.request(url, { headers: { Cookie: outsiderCookie } }, env)).status).toBe(404);
    expect((await request()).status).toBe(201);
    const found = await app.request(url, { headers: { Cookie: memberCookie } }, env);
    expect(found.status).toBe(302);
    expect(found.headers.get('Location')).toBe(`/tasks/APPROVAL-${id}`);
    expect(found.headers.get('Cache-Control')).toBe('no-store');
    const denied = await app.request(url, { headers: { Cookie: outsiderCookie } }, env);
    const malformed = await app.request(
      `${origin}/r/portal-approval-request/not-a-uuid`,
      { headers: { Cookie: memberCookie } },
      env,
    );
    expect(denied.status).toBe(404);
    expect(await denied.text()).toBe(await malformed.text());
    await db.prepare("UPDATE tasks SET archived_at='2026-01-01'").run();
    expect((await app.request(url, { headers: { Cookie: memberCookie } }, env)).status).toBe(404);
  });
});

describe('approval work items', () => {
  const work_item = {
    requester_email: 'requester@example.org',
    description_lines: ['Room: Hall', 'Seats: 40'],
  };
  const work = { ...payload, form_slug: 'setup', status: 'approved', work_item };

  it('creates unstarted work and grants only task access once, even on replay after removal', async () => {
    const requester = await user(work_item.requester_email);
    expect((await request(work)).status).toBe(201);
    expect(await db.prepare('SELECT status, completed_at, description FROM tasks').first()).toEqual(
      {
        status: 'not_started',
        completed_at: null,
        description: expect.stringContaining(
          [
            ...payload.summary_lines,
            ...work_item.description_lines,
            `Portal: ${payload.portal_url}`,
          ].join('\n\n'),
        ),
      },
    );
    expect(await db.prepare('SELECT user_id FROM task_participants').first()).toEqual({
      user_id: requester.id,
    });
    expect(
      await db
        .prepare(
          'SELECT 1 FROM project_members pm JOIN tasks t ON t.project_id=pm.project_id WHERE pm.user_id=?',
        )
        .bind(requester.id)
        .first(),
    ).toBeNull();
    const open = async () =>
      app.request(
        `${origin}/r/portal-approval-request/${id}`,
        {
          headers: { Cookie: await cookie(requester.email) },
        },
        env,
      );
    expect((await open()).headers.get('Location')).toBe(`/tasks/APPROVAL-${id}`);
    await db.prepare('DELETE FROM task_participants').run();
    expect((await request(work)).status).toBe(200);
    expect((await open()).status).toBe(404);
    expect(await count('tasks')).toBe(1);
    expect(await count('task_participants')).toBe(0);
    expect(await count("audit_events WHERE action='task.participant_added'")).toBe(1);
    expect(
      (await request({ ...work, work_item: { ...work_item, description_lines: [] } })).status,
    ).toBe(409);
  });

  it('records an ineligible requester only in the audit log', async () => {
    const requester = await user(work_item.requester_email);
    await db.prepare("UPDATE users SET status='disabled' WHERE id=?").bind(requester.id).run();
    expect((await request(work)).status).toBe(201);
    expect(await count('task_participants')).toBe(0);
    expect(await count('task_events')).toBe(1);
    expect(await count("audit_events WHERE action='task.participant_skipped'")).toBe(1);
    expect(JSON.stringify(await db.prepare('SELECT * FROM tasks').first())).not.toContain(
      requester.email,
    );
  });

  it('requires approval and a strictly bounded work item', async () => {
    for (const status of ['submitted', 'changes_requested', 'denied', 'withdrawn']) {
      const response = await request({ ...work, status });
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ error: 'work_item_requires_approved' });
    }
    for (const patch of [
      { requester_email: 'invalid' },
      { description_lines: Array(41).fill('x') },
      { description_lines: ['x'.repeat(501)] },
      { unknown: true },
    ]) {
      expect((await request({ ...work, work_item: { ...work_item, ...patch } })).status).toBe(400);
    }
    expect(await count('tasks')).toBe(0);
    const lines = ['x'.repeat(500), ...Array(39).fill('x')];
    expect(
      (await request({ ...work, work_item: { ...work_item, description_lines: lines } })).status,
    ).toBe(201);
  });

  it('checks project allowlisting and assignment on the selected project', async () => {
    const routed = { ...work, projectKey: 'OTHER', assignee_email: 'editor@example.org' };
    const response = await request(routed);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'project_not_allowed' });
    vi.mocked(profileSupport.tenantExtensions).mockReturnValue({
      ...originalExtensions,
      integrations: {
        ...originalExtensions.integrations,
        portalApproval: { ...config, allowedProjectKeys: ['OTHER'] },
      },
    });
    await db
      .prepare(
        "INSERT INTO projects (project_key,name,workspace_id,visibility) SELECT 'OTHER','Other',id,'private' FROM workspaces WHERE workspace_key=?",
      )
      .bind(tenantProfile.workspaceKey)
      .run();
    await member(config.actorEmail, 'editor', 'OTHER');
    expect((await request(routed)).status).toBe(503);
    const editor = await member(routed.assignee_email, 'editor', 'OTHER');
    expect((await request(routed)).status).toBe(201);
    expect(await db.prepare('SELECT assignee_user_id FROM tasks').first()).toEqual({
      assignee_user_id: editor.id,
    });
  });

  it('mirrors status events and comments once without touching human progress', async () => {
    expect((await request(work)).status).toBe(201);
    await db.prepare("UPDATE tasks SET status='in_progress'").run();
    const task = () => db.prepare('SELECT * FROM tasks').first();
    const before = await task();
    for (const [type, status, comment, expected] of [
      [
        'approval.request.denied.v1',
        'denied',
        'Changed plans',
        'Denied by Test Approver in Portal: Changed plans',
      ],
      [
        'approval.request.withdrawn.v1',
        'withdrawn',
        undefined,
        'Withdrawn by Test Approver in Portal',
      ],
      ['approval.request.reopened.v1', 'submitted', '', 'Reopened by Test Approver in Portal'],
      [
        'approval.comment.added.v1',
        'approved',
        'Thanks',
        'Commented by Test Approver in Portal: Thanks',
      ],
    ] as const) {
      const update = { ...event, event_id: crypto.randomUUID(), type, status, comment };
      expect(await (await sendEvent(update)).json()).toEqual({ ok: true, replayed: false });
      expect(await (await sendEvent(update)).json()).toEqual({ ok: true, replayed: true });
      expect(await task()).toEqual(before);
      expect(
        await db
          .prepare('SELECT body FROM task_comments WHERE mutation_key=?')
          .bind(`portal-approval:${update.event_id}`)
          .first(),
      ).toEqual({ body: expected });
      expect(
        await db
          .prepare(
            "SELECT changes_json FROM audit_events WHERE action='comment.created' AND json_extract(changes_json,'$.eventId')=?",
          )
          .bind(update.event_id)
          .first(),
      ).toMatchObject({ changes_json: expect.stringContaining(type) });
    }
    expect(await count('task_comments')).toBe(4);
    expect(await count("audit_events WHERE action='comment.created'")).toBe(4);
    expect(await count("task_events WHERE action='updated'")).toBe(0);
  });
});
