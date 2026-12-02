import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { updateAccountPreferences } from '../../src/account/api';
import { isMissingTimezoneColumn, readUserTimezone } from '../../src/account/timezone';
import type { TaskAppEnv } from '../../src/app-env';
import type { Env } from '../../src/env';
import { SqliteDatabase } from '../../src/platform/sqlite/driver';
import { readMigrations, runMigrations } from '../../src/platform/sqlite/migrate';
import { effectiveMigrationsDirectory } from '../support/migrations';

describe('0025 rollout compatibility', () => {
  it('saves old preferences, rejects unavailable zones and detects the later migration without cached state', async () => {
    const db = new SqliteDatabase(':memory:');
    const migrations = readMigrations(effectiveMigrationsDirectory());
    runMigrations(
      db.raw,
      migrations.filter((migration) => migration.name < '0025_'),
    );
    db.raw.exec("INSERT INTO users (email) VALUES ('rollout@example.org')");
    const user = db.raw.prepare("SELECT id FROM users WHERE email='rollout@example.org'").get() as {
      id: number;
    };
    db.raw
      .prepare("INSERT INTO user_permissions (user_id,permission_key) VALUES (?,'tasks.view')")
      .run(user.id);
    const app = new Hono<TaskAppEnv>();
    app.use('*', async (context, next) => {
      context.set('taskIdentity', {
        user: { ...user, email: 'rollout@example.org', status: 'active' },
        auditUserId: user.id,
        session: {
          sub: String(user.id),
          email: 'rollout@example.org',
          perms: ['tasks.view'],
          exp: 9999999999,
        },
      });
      await next();
    });
    app.patch('/preferences', updateAccountPreferences);
    const save = (body: unknown) =>
      app.request(
        'http://tasks.invalid/preferences',
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        { DB: db } as unknown as Env,
      );
    try {
      expect(await readUserTimezone(db, user.id)).toEqual({ available: false, timezone: 'UTC' });
      expect((await save({ taskCreationMode: 'quick' })).status).toBe(200);
      expect((await save({ taskCreationMode: 'guided', timezone: 'UTC' })).status).toBe(200);
      const pending = await save({ taskCreationMode: 'quick', timezone: 'Europe/London' });
      expect(pending.status).toBe(503);
      expect(await pending.json()).toMatchObject({ error: 'timezone_migration_pending' });
      expect(db.raw.prepare('SELECT task_creation_mode FROM user_preferences').get()).toEqual({
        task_creation_mode: 'guided',
      });
      runMigrations(db.raw, migrations);
      expect((await save({ taskCreationMode: 'quick', timezone: 'Europe/London' })).status).toBe(
        200,
      );
      expect(await readUserTimezone(db, user.id)).toEqual({
        available: true,
        timezone: 'Europe/London',
      });
      db.raw.exec('DROP TABLE user_preferences');
      await expect(readUserTimezone(db, user.id)).rejects.toThrow('no such table');
    } finally {
      db.close();
    }
  });

  it('does not classify unrelated SQL or I/O failures as a missing timezone column', () => {
    for (const message of [
      'database is locked',
      'disk I/O error',
      'no such table: user_preferences',
      'no such column: task_creation_mode',
    ]) {
      expect(isMissingTimezoneColumn(new Error(message))).toBe(false);
    }
    expect(
      isMissingTimezoneColumn(
        new Error('D1_ERROR', { cause: new Error('no such column: timezone: SQLITE_ERROR') }),
      ),
    ).toBe(true);
  });
});
