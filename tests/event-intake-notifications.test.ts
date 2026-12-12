/// <reference types="node" />

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tenantProfile } from '../shared/tenant-profile';
import type { Env } from '../src/env';
import { eventIntakeSchema } from '../src/events/schemas';
import type { UserNotification } from '../src/notifications/email';
import type { TaskAppEnv, TaskIdentity } from '../src/tasks/api';
import { effectiveMigrationsDirectory } from './support/migrations';
import { testOrigins } from './support/origins';

const mockIntakeNotifyEmails = vi.fn<(ministry: string) => string[]>(() => []);
const mockSendUserNotification = vi.fn<
  (env: Env, notification: UserNotification) => Promise<{ status: 'skipped' }>
>(async () => ({ status: 'skipped' }));

vi.mock('../shared/tenant-profile-support', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/tenant-profile-support')>();
  return {
    ...actual,
    intakeNotifyEmailsForMinistry: (ministry: string, vocabulary?: unknown) =>
      vocabulary
        ? actual.intakeNotifyEmailsForMinistry(
            ministry,
            vocabulary as Parameters<typeof actual.intakeNotifyEmailsForMinistry>[1],
          )
        : mockIntakeNotifyEmails(ministry),
  };
});

vi.mock('../src/notifications/email', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/notifications/email')>();
  return {
    ...actual,
    sendUserNotification: (env: Env, notification: UserNotification) =>
      mockSendUserNotification(env, notification),
  };
});

const { createEvent } = await import('../src/events/api');

const legacyEvents = describe.runIf(
  tenantProfile.tasks.apiMode === 'legacy' && tenantProfile.capabilities.events,
);

const migrationsDirectory = effectiveMigrationsDirectory();
type SqlValue = null | number | bigint | string;

function sqlValues(values: unknown[]): SqlValue[] {
  return values.map((value) => {
    if (
      value === null ||
      typeof value === 'number' ||
      typeof value === 'bigint' ||
      typeof value === 'string'
    ) {
      return value;
    }
    throw new TypeError(`Unsupported SQLite test value: ${typeof value}`);
  });
}

function migratedDatabase() {
  const database = new DatabaseSync(':memory:');
  for (const migration of readdirSync(migrationsDirectory)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    database.exec(readFileSync(join(migrationsDirectory, migration), 'utf8'));
  }
  return database;
}

function d1Adapter(database: DatabaseSync) {
  type Result = {
    success: true;
    meta: { changes: number };
    results: Record<string, unknown>[];
  };
  type Prepared = {
    sql: string;
    values: unknown[];
    bind: (...values: unknown[]) => Prepared;
    first: () => Promise<Record<string, unknown> | null>;
    all: () => Promise<{ results: Record<string, unknown>[] }>;
    run: () => Promise<Result>;
    execute: () => Result;
  };

  function prepare(sql: string): Prepared {
    const statement = database.prepare(sql);
    let values: unknown[] = [];
    const execute = (): Result => {
      if (/^\s*(?:SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(sql)) {
        return {
          success: true,
          meta: { changes: 0 },
          results: statement.all(...sqlValues(values)) as Record<string, unknown>[],
        };
      }
      const result = statement.run(...sqlValues(values));
      return {
        success: true,
        meta: { changes: Number(result.changes) },
        results: [],
      };
    };
    const prepared: Prepared = {
      sql,
      values,
      bind(...nextValues: unknown[]) {
        values = nextValues;
        prepared.values = nextValues;
        return prepared;
      },
      async first() {
        return (statement.get(...sqlValues(values)) as Record<string, unknown> | undefined) ?? null;
      },
      async all() {
        return {
          results: statement.all(...sqlValues(values)) as Record<string, unknown>[],
        };
      },
      async run() {
        return execute();
      },
      execute,
    };
    return prepared;
  }

  return {
    prepare,
    async batch(statements: Prepared[]) {
      database.exec('BEGIN');
      try {
        const results = statements.map((statement) => statement.execute());
        database.exec('COMMIT');
        return results;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  mockIntakeNotifyEmails.mockReset();
  mockIntakeNotifyEmails.mockImplementation(() => []);
  mockSendUserNotification.mockClear();
});

function fixture() {
  const db = migratedDatabase();
  databases.push(db);
  const users = [
    {
      email: 'requester@example.test',
      first: 'Jordan',
      last: 'Leader',
      status: 'active',
      member: true,
    },
    {
      email: 'coordinator@example.test',
      first: 'Casey',
      last: 'Promo',
      status: 'active',
      member: true,
    },
    {
      email: 'inactive@example.test',
      first: 'Pat',
      last: 'Inactive',
      status: 'disabled',
      member: true,
    },
    {
      email: 'external@example.test',
      first: 'Sam',
      last: 'External',
      status: 'active',
      member: false,
    },
  ] as const;
  for (const entry of users) {
    db.prepare('INSERT INTO users (email, first_name, last_name, status) VALUES (?, ?, ?, ?)').run(
      entry.email,
      entry.first,
      entry.last,
      entry.status,
    );
    if (entry.member) {
      db.prepare(
        `INSERT INTO workspace_members (workspace_id, user_id, role)
         SELECT id, (SELECT id FROM users WHERE email = ?), 'member'
         FROM workspaces WHERE workspace_key = '${tenantProfile.workspaceKey}'`,
      ).run(entry.email);
    }
    for (const permission of ['tasks.view', 'events.view', 'events.create']) {
      db.prepare(
        `INSERT INTO user_permissions (user_id, permission_key)
         SELECT id, ? FROM users WHERE email = ?`,
      ).run(permission, entry.email);
    }
  }
  const env = {
    DB: d1Adapter(db),
    ENVIRONMENT: 'test',
    ASSETS: { fetch: async () => new Response('asset') },
  } as unknown as Env;
  const app = new Hono<TaskAppEnv>();
  app.use('*', async (context, next) => {
    const email = context.req.header('x-test-email') ?? 'requester@example.test';
    const user = db.prepare('SELECT id, email, status FROM users WHERE email = ?').get(email) as {
      id: number;
      email: string;
      status: string;
    };
    context.set('taskIdentity', {
      user,
      auditUserId: user.id,
      session: {
        sub: String(user.id),
        email: user.email,
        perms: [],
        exp: Math.floor(Date.now() / 1000) + 1000,
      },
    } satisfies TaskIdentity);
    await next();
  });
  app.post('/api/events', createEvent);

  async function submitEvent(overrides: Record<string, unknown> = {}) {
    const pending: Promise<unknown>[] = [];
    const response = await app.request(
      `${testOrigins.development}/api/events`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          eventIntakeSchema.parse({
            templateKey: 'standard',
            title: 'Fall Youth Retreat',
            purpose: 'Weekend student gathering',
            ministry: 'Student Ministry',
            ownerEmail: null,
            audience: 'Middle and high school students',
            startDate: '2026-10-16',
            startTime: '18:00',
            endDate: '2026-10-18',
            endTime: '12:00',
            timezone: 'UTC',
            location: 'Main Camp',
            campuses: ['Main'],
            languages: ['en'],
            channels: ['social'],
            operations: [],
            registration: {
              required: false,
              url: null,
              openDate: null,
              closeDate: null,
              capacity: null,
              cost: null,
              accountCode: '',
              formFields: [],
              additionalQuestions: '',
              scholarshipAvailable: false,
              scholarshipDetails: '',
            },
            recurrence: { kind: 'none', interval: 1, untilDate: null, notes: '' },
            notes: '',
            requestApprovalConfirmed: true,
            ...overrides,
          }),
        ),
      },
      env,
      {
        waitUntil: (promise: Promise<unknown>) => {
          pending.push(promise);
        },
        passThroughOnException() {},
        props: {},
      },
    );
    await Promise.all(pending);
    return { status: response.status, body: (await response.json()) as { event: { key: string } } };
  }

  return { db, submitEvent };
}

legacyEvents('ministry intake notifications', () => {
  it('notifies configured active workspace recipients when a matching ministry event is submitted', async () => {
    const { db, submitEvent } = fixture();
    const coordinator = db
      .prepare('SELECT id FROM users WHERE email = ?')
      .get('coordinator@example.test') as { id: number };
    const requester = db
      .prepare('SELECT id FROM users WHERE email = ?')
      .get('requester@example.test') as { id: number };

    mockIntakeNotifyEmails.mockImplementation((ministry) =>
      ministry.toLowerCase() === 'student ministry'
        ? ['coordinator@example.test', 'inactive@example.test', 'external@example.test']
        : [],
    );

    const result = await submitEvent();
    expect(result.status).toBe(201);

    const notifications = mockSendUserNotification.mock.calls.map(
      ([, notification]) => notification,
    );
    const intakeNotification = notifications.find((entry) => entry.userId === coordinator.id);
    expect(intakeNotification).toMatchObject({
      userId: coordinator.id,
      actorUserId: requester.id,
      kind: 'assignment',
      entityType: 'event',
      entityKey: result.body.event.key,
      dedupeKey: `intake:event:${result.body.event.key}:${coordinator.id}`,
      subject: 'New Student Ministry event request: Fall Youth Retreat',
      heading: 'A new Student Ministry event request was submitted',
    });
    expect(intakeNotification?.message).toContain('Jordan Leader submitted Fall Youth Retreat');
    expect(intakeNotification?.url).toContain(`/events/${result.body.event.key}`);
    expect(
      notifications.filter((entry) => entry.dedupeKey.startsWith('intake:event:')),
    ).toHaveLength(1);
  });

  it('does not double-notify when the ministry recipient is already the assigned event owner', async () => {
    const { db, submitEvent } = fixture();
    const coordinator = db
      .prepare('SELECT id FROM users WHERE email = ?')
      .get('coordinator@example.test') as { id: number };

    mockIntakeNotifyEmails.mockImplementation(() => ['coordinator@example.test']);

    const result = await submitEvent({ ownerEmail: 'coordinator@example.test' });
    expect(result.status).toBe(201);

    const notifications = mockSendUserNotification.mock.calls.map(
      ([, notification]) => notification,
    );
    const forCoordinator = notifications.filter((entry) => entry.userId === coordinator.id);
    expect(forCoordinator).toHaveLength(1);
    expect(forCoordinator[0]?.dedupeKey).toBe(
      `assignment:event:${result.body.event.key}:${coordinator.id}`,
    );
  });

  it('skips intake notifications when no recipients are configured for the selected ministry', async () => {
    const { submitEvent } = fixture();
    mockIntakeNotifyEmails.mockImplementation((ministry) =>
      ministry.toLowerCase() === 'student ministry' ? ['coordinator@example.test'] : [],
    );

    const result = await submitEvent({ ministry: 'General' });
    expect(result.status).toBe(201);

    const notifications = mockSendUserNotification.mock.calls.map(
      ([, notification]) => notification,
    );
    expect(notifications.some((entry) => entry.dedupeKey.startsWith('intake:event:'))).toBe(false);
  });
});
