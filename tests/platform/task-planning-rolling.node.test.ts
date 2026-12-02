import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addLocalDays, localDate } from '../../shared/local-date';
import { tenantProfile } from '../../shared/tenant-profile';
import { app } from '../../src/app';
import { signSession } from '../../src/auth/session';
import type { Env } from '../../src/env';
import { taskPlanningAvailable } from '../../src/persistence/task-planning-schema';
import { SqliteDatabase } from '../../src/platform/sqlite/driver';
import { readMigrations, runMigrations } from '../../src/platform/sqlite/migrate';
import { effectiveMigrationsDirectory } from '../support/migrations';

const ORIGIN = 'http://tasks.invalid';
const CSRF = 'c'.repeat(43);
const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dispose of cleanup.splice(0)) dispose();
});
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'tasks-planning-rolling-'));
  const db = new SqliteDatabase(join(dir, 'tasks.db'));
  cleanup.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const migrations = readMigrations(effectiveMigrationsDirectory());
  runMigrations(
    db.raw,
    migrations.filter((m) => m.name < '0029_'),
  );
  const email = tenantProfile.identity.initialAdminEmail || 'admin@example.org';
  const user = db.raw
    .prepare("INSERT INTO users(email, first_name) VALUES (?, 'Admin') RETURNING id")
    .get(email) as { id: number };
  db.raw
    .prepare("INSERT INTO user_permissions(user_id, permission_key) VALUES (?, 'platform.admin')")
    .run(user.id);
  db.raw
    .prepare(
      "INSERT INTO workspace_members(workspace_id, user_id, role) SELECT id, ?, 'owner' FROM workspaces",
    )
    .run(user.id);
  const env = {
    DB: db,
    ASSETS: { fetch: async () => new Response('asset') },
    ENVIRONMENT: 'local',
    SESSION_SECRET: 'rolling-session-secret-0123456789abcdef0123456789',
  } as unknown as Env;
  const keys = db.raw
    .prepare('SELECT key FROM permissions')
    .all()
    .map((row) => String(row.key));
  const token = await signSession(env, { id: user.id, email }, keys);
  const prefix = tenantProfile.security.cookiePrefix;
  const headers = {
    Cookie: `${prefix}_session=${token}; ${prefix}_csrf=${CSRF}`,
    Origin: ORIGIN,
    'X-CSRF-Token': CSRF,
    'Content-Type': 'application/json',
  };
  const call = (path: string, method = 'GET', body?: object) =>
    app.request(
      `${ORIGIN}${path}`,
      { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) },
      env,
    );
  const create = {
    title: 'Legacy writer',
    description: '',
    status: 'not_started',
    priority: null,
    effort: null,
    assigneeEmail: null,
    dueDate: '2027-03-14',
    projectKey: tenantProfile.defaultProjectKey,
    taskTypes: [],
  };
  return { db, migrations, call, create, user };
}

describe.skipIf(tenantProfile.tasks.apiMode !== 'legacy')(
  'planning rolling upgrade on real SQLite',
  () => {
    it('preserves legacy reads/writes before 0029 and observes migration without recreating the app', async () => {
      const { db, migrations, call, create } = await setup();
      expect(await taskPlanningAvailable(db)).toBe(false);
      const created = await call('/api/tasks', 'POST', create);
      expect(created.status).toBe(201);
      const { task } = (await created.json()) as { task: { key: string } };
      const detail = async () =>
        (await (await call(`/api/tasks/${task.key}`)).json()) as { task: Record<string, unknown> };
      expect((await detail()).task).toMatchObject({ title: create.title, dueDate: create.dueDate });
      expect((await detail()).task).not.toHaveProperty('dueTime');
      expect((await call('/api/tasks?view=all')).status).toBe(200);
      expect((await call('/api/task-service/v1/tasks?limit=25')).status).toBe(200);
      expect((await call(`/api/task-service/v1/tasks/${task.key}`)).status).toBe(200);
      expect(
        (await call(`/api/tasks/${task.key}`, 'PATCH', { title: 'Legacy edit', dueDate: null }))
          .status,
      ).toBe(200);
      for (const patch of [
        { deadlineDate: '2027-03-15' },
        { dueTime: null },
        { durationMinutes: 30 },
      ]) {
        const response = await call(`/api/tasks/${task.key}`, 'PATCH', patch);
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ error: 'planning_migration_required' });
      }
      expect((await call('/api/tasks', 'POST', { ...create, durationMinutes: 45 })).status).toBe(
        503,
      );
      expect((await detail()).task).toMatchObject({
        title: 'Legacy edit',
        dueDate: null,
        version: 2,
      });
      runMigrations(db.raw, migrations);
      expect(await taskPlanningAvailable(db)).toBe(true);
      expect(
        (
          await call(`/api/tasks/${task.key}`, 'PATCH', {
            dueDate: '2027-03-14',
            dueTime: '02:30',
            dueTimezone: 'America/New_York',
            deadlineDate: '2027-03-12',
          })
        ).status,
      ).toBe(200);
      expect((await detail()).task).toMatchObject({
        dueTime: '02:30',
        dueTimezone: 'America/New_York',
        deadlineDate: '2027-03-12',
      });
      // An older Worker can still clear only due_date after the additive migration.
      db.raw.prepare('UPDATE tasks SET due_date = NULL WHERE task_key = ?').run(task.key);
      expect(
        (await call(`/api/tasks/${task.key}`, 'PATCH', { title: 'Legacy SQL clear repaired' }))
          .status,
      ).toBe(200);
      expect((await detail()).task).toMatchObject({
        dueTime: null,
        dueTimezone: null,
        deadlineDate: '2027-03-12',
      });
    });

    it('orders same-day schedules by wall time with stable ties and keeps date-only work first', async () => {
      const { db, migrations, call, create } = await setup();
      runMigrations(db.raw, migrations);
      for (const [title, dueTime, dueTimezone] of [
        ['ten', '10:00', 'UTC'],
        ['nine', '09:00', 'UTC'],
        ['untimed', null, null],
        ['nine later id', '09:00', 'UTC'],
      ] as const) {
        expect(
          (await call('/api/tasks', 'POST', { ...create, title, dueTime, dueTimezone })).status,
        ).toBe(201);
      }
      db.raw.exec("UPDATE tasks SET updated_at = '2030-01-01T00:00:00Z' WHERE title='nine'");
      for (const sort of ['due_asc', 'due_desc', '']) {
        const response = await call(`/api/tasks?view=all&sort=${sort}`);
        const { tasks } = (await response.json()) as { tasks: { title: string }[] };
        expect(tasks.map((t) => t.title)).toEqual(['untimed', 'nine later id', 'nine', 'ten']);
      }
    });

    it('orders calendar views by date before priority and by wall time within the day', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { db, migrations, call, create } = await setup();
      runMigrations(db.raw, migrations);
      const today = localDate(new Date());
      for (const [title, dueTime, priority] of [
        ['ten high', '10:00', 'high'],
        ['nine', '09:00', null],
        ['all day first', null, null],
        ['nine later', '09:00', null],
        ['all day second', null, null],
      ] as const) {
        expect(
          (
            await call('/api/tasks', 'POST', {
              ...create,
              title,
              dueDate: today,
              dueTime,
              dueTimezone: dueTime ? 'UTC' : null,
              priority,
            })
          ).status,
        ).toBe(201);
      }
      expect(
        (
          await call('/api/tasks', 'POST', {
            ...create,
            title: 'older blocked',
            dueDate: addLocalDays(today, -1),
            status: 'blocked',
            priority: 'low',
          })
        ).status,
      ).toBe(201);
      for (const view of ['today', 'upcoming']) {
        const response = await call(`/api/tasks?view=${view}&sort=title_desc`);
        expect(response.status).toBe(200);
        const { tasks } = (await response.json()) as { tasks: { title: string }[] };
        expect(tasks.map((task) => task.title)).toEqual([
          ...(view === 'today' ? ['older blocked'] : []),
          'all day first',
          'all day second',
          'nine later',
          'nine',
          'ten high',
        ]);
      }
    });

    it('advances date-only recurrence before 0029 without requiring planning fields', async () => {
      const { db, call, create } = await setup();
      const created = await call('/api/tasks', 'POST', {
        ...create,
        dueDate: '2027-03-13',
        recurrence: { frequency: 'daily', interval: 1, mode: 'scheduled' },
      });
      expect(created.status).toBe(201);
      const { task } = (await created.json()) as { task: { key: string } };
      const response = await call(`/api/tasks/${task.key}`, 'PATCH', { status: 'done' });
      expect(response.status).toBe(200);
      const detail = (await response.json()) as { task: Record<string, unknown> };
      expect(detail.task).toMatchObject({
        dueDate: '2027-03-14',
        status: 'not_started',
        recurrenceCount: 1,
      });
      expect(detail.task).not.toHaveProperty('dueTime');
      expect(await taskPlanningAvailable(db)).toBe(false);
    });

    it.each([
      ['2027-03-14T04:30:00Z', '2027-03-13', '02:30', '2027-03-14'],
      ['2027-03-14T07:30:00Z', '2027-03-14', '02:30', '2027-03-15'],
      ['2027-11-07T03:30:00Z', '2027-11-06', '01:30', '2027-11-07'],
      ['2027-11-07T06:30:00Z', '2027-11-07', '01:30', '2027-11-08'],
    ])(
      'uses pinned task calendar at %s, preserving wall time, duration and independent deadline',
      async (instant, dueDate, dueTime, nextDate) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(instant));
        const { db, migrations, call, create, user } = await setup();
        runMigrations(db.raw, migrations);
        db.raw
          .prepare('INSERT INTO user_preferences(user_id, timezone) VALUES (?, ?)')
          .run(user.id, 'Asia/Tokyo');
        for (const mode of ['scheduled', 'after_completion']) {
          const created = await call('/api/tasks', 'POST', {
            ...create,
            dueDate,
            dueTime,
            dueTimezone: 'America/New_York',
            durationMinutes: 45,
            deadlineDate: '2027-01-01',
            recurrence: { frequency: 'daily', interval: 1, mode },
          });
          expect(created.status).toBe(201);
          const { task } = (await created.json()) as { task: { key: string } };
          const response = await call(`/api/tasks/${task.key}`, 'PATCH', { status: 'done' });
          expect(response.status).toBe(200);
          const detail = (await response.json()) as { task: Record<string, unknown> };
          expect(detail.task).toMatchObject({
            dueDate: nextDate,
            dueTime,
            dueTimezone: 'America/New_York',
            durationMinutes: 45,
            deadlineDate: '2027-01-01',
            status: 'not_started',
            recurrenceCount: 1,
          });
          const event = db.raw
            .prepare(
              "SELECT changes_json FROM task_events WHERE task_id=(SELECT id FROM tasks WHERE task_key=?) AND action='recurrence_completed'",
            )
            .get(task.key) as { changes_json: string };
          expect(JSON.parse(event.changes_json).occurrence.after).toEqual({
            completedOn: dueDate,
            nextDueDate: nextDate,
          });
        }
      },
    );

    it('uses the account calendar for date-only completion and after explicitly clearing time', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2027-03-14T04:30:00Z'));
      const { db, migrations, call, create, user } = await setup();
      runMigrations(db.raw, migrations);
      db.raw
        .prepare('INSERT INTO user_preferences(user_id, timezone) VALUES (?, ?)')
        .run(user.id, 'Asia/Tokyo');
      for (const clear of ['date-only', 'time', 'date']) {
        const dueTime = clear === 'date-only' ? null : '02:30';
        const created = await call('/api/tasks', 'POST', {
          ...create,
          dueTime,
          dueTimezone: dueTime ? 'America/New_York' : null,
          durationMinutes: 30,
          deadlineDate: '2027-01-01',
          recurrence: { frequency: 'daily', interval: 1, mode: 'after_completion' },
        });
        expect(created.status).toBe(201);
        const { task } = (await created.json()) as { task: { key: string } };
        const response = await call(`/api/tasks/${task.key}`, 'PATCH', {
          status: 'done',
          ...(clear === 'time' ? { dueTime: null } : clear === 'date' ? { dueDate: null } : {}),
        });
        expect(response.status).toBe(200);
        expect(((await response.json()) as { task: unknown }).task).toMatchObject({
          dueDate: '2027-03-15',
          dueTime: null,
          dueTimezone: null,
          durationMinutes: 30,
          deadlineDate: '2027-01-01',
          recurrenceCount: 1,
        });
      }
    });

    it('keeps hierarchy, sections, labels and manual order across recurrence and planning edits before/after 0029', async () => {
      const { db, migrations, call, create } = await setup();
      const project = db.raw
        .prepare('SELECT id,workspace_id FROM projects WHERE project_key=?')
        .get(create.projectKey) as { id: number; workspace_id: number };
      db.raw
        .prepare(
          "INSERT INTO project_sections(project_id,section_key,name,sort_key) VALUES (?,'combined','Combined','a0')",
        )
        .run(project.id);
      db.raw
        .prepare("INSERT INTO labels(workspace_id,slug,name) VALUES (?,'combined','Combined')")
        .run(project.workspace_id);
      const label = db.raw.prepare("SELECT id FROM labels WHERE slug='combined'").get() as {
        id: number;
      };
      const parentResponse = await call('/api/tasks', 'POST', { ...create, title: 'Parent' });
      expect(parentResponse.status).toBe(201);
      const parent = ((await parentResponse.json()) as { task: { key: string } }).task;
      for (const planning of [false, true]) {
        if (planning) runMigrations(db.raw, migrations);
        const response = await call('/api/tasks', 'POST', {
          ...create,
          title: 'Combined child',
          parentTaskKey: parent.key,
          sectionKey: 'combined',
          labelIds: [label.id],
          recurrence: { frequency: 'daily', interval: 1, mode: 'scheduled' },
          ...(planning
            ? {
                dueTime: '02:30',
                dueTimezone: 'America/New_York',
                durationMinutes: 45,
                deadlineDate: '2027-01-01',
              }
            : {}),
        });
        expect(response.status).toBe(201);
        const { task } = (await response.json()) as { task: { key: string } };
        db.raw.prepare('UPDATE tasks SET manual_sort_key=? WHERE task_key=?').run('a1', task.key);
        const completed = await call(`/api/tasks/${task.key}`, 'PATCH', { status: 'done' });
        expect(completed.status).toBe(200);
        expect(((await completed.json()) as { task: unknown }).task).toMatchObject({
          dueDate: '2027-03-15',
          parent: { key: parent.key },
          section: { key: 'combined' },
          manualSortKey: 'a1',
          labels: [{ id: label.id }],
          recurrenceCount: 1,
          ...(planning
            ? {
                dueTime: '02:30',
                dueTimezone: 'America/New_York',
                durationMinutes: 45,
                deadlineDate: '2027-01-01',
              }
            : {}),
        });
        const edited = await call(`/api/tasks/${task.key}`, 'PATCH', {
          labelIds: [],
          ...(planning ? { durationMinutes: 60 } : { title: 'Edited child' }),
        });
        expect(edited.status).toBe(200);
        expect(((await edited.json()) as { task: unknown }).task).toMatchObject({
          labels: [],
          parent: { key: parent.key },
          section: { key: 'combined' },
          manualSortKey: 'a1',
          ...(planning ? { durationMinutes: 60 } : {}),
        });
        const event = db.raw
          .prepare(
            "SELECT changes_json FROM task_events WHERE task_id=(SELECT id FROM tasks WHERE task_key=?) AND action='updated' ORDER BY id DESC LIMIT 1",
          )
          .get(task.key) as { changes_json: string };
        expect(JSON.parse(event.changes_json)).toHaveProperty('labels');
        if (planning)
          expect(JSON.parse(event.changes_json).durationMinutes).toEqual({ before: 45, after: 60 });
      }
    });

    it('does not turn real schema/query failures into empty reads or migration readiness errors', async () => {
      const { db, call, create } = await setup();
      db.raw.exec('ALTER TABLE tasks RENAME COLUMN due_date TO broken_due_date');
      expect((await call('/api/tasks?view=all')).status).toBe(500);
      expect((await call('/api/tasks', 'POST', create)).status).toBe(500);
      db.raw.exec('ALTER TABLE tasks RENAME TO broken_tasks');
      await expect(taskPlanningAvailable(db)).rejects.toThrow('Tasks table is missing');
    });
  },
);
