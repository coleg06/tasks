import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { app } from '../../src/app';
import { signSession } from '../../src/auth/session';
import type { Env } from '../../src/env';
import { sha256Hex } from '../../src/mobile/assertion';
import { ensureNativeSessionIds } from '../../src/mobile/native-session-storage';
import { SqliteDatabase } from '../../src/platform/sqlite/driver';
import {
  pendingMigrations,
  readMigrations,
  runMigrations,
} from '../../src/platform/sqlite/migrate';
import {
  NATIVE_MIGRATION_NAME,
  ORIGINAL_NATIVE_CHECKSUM,
  REVISED_NATIVE_CHECKSUM,
  REVISED_NATIVE_SQL,
} from '../../src/platform/sqlite/native-history';
import { rollbackTo110 } from '../../src/platform/sqlite/rollback';
import { effectiveMigrationsDirectory } from '../support/migrations';

const mappingName = '0024_native_session_ids.sql';
const full = () => readMigrations(effectiveMigrationsDirectory());
function historical(revised: boolean) {
  return full()
    .filter((migration) => migration.name <= NATIVE_MIGRATION_NAME)
    .map((migration) =>
      revised && migration.name === NATIVE_MIGRATION_NAME
        ? { ...migration, sql: REVISED_NATIVE_SQL, checksum: REVISED_NATIVE_CHECKSUM }
        : migration,
    );
}

describe('native migration histories on real SQLite ledgers', () => {
  it('pins both historical sources and sorts the additive name after 0024 and before 0025', () => {
    expect(full().find((migration) => migration.name === NATIVE_MIGRATION_NAME)?.checksum).toBe(
      ORIGINAL_NATIVE_CHECKSUM,
    );
    expect(createHash('sha256').update(REVISED_NATIVE_SQL).digest('hex')).toBe(
      REVISED_NATIVE_CHECKSUM,
    );
    const names = [mappingName, NATIVE_MIGRATION_NAME, '0025_next.sql'].sort();
    expect(names).toEqual([NATIVE_MIGRATION_NAME, mappingName, '0025_next.sql']);
  });

  it.each(['fresh', 'original', 'revised'] as const)(
    '%s: preserves credentials and IDs, revokes, backs up rollback and reupgrades',
    async (history) => {
      const directory = mkdtempSync(join(tmpdir(), 'tasks-native-history-'));
      const db = new SqliteDatabase(join(directory, 'tasks.db'));
      const revised = history === 'revised';
      try {
        runMigrations(db.raw, history === 'fresh' ? full() : historical(revised));
        const env = {
          DB: db,
          ENVIRONMENT: 'local',
          RELEASE_SHA: 'history',
          TASKS_NATIVE_ENABLED: 'true',
          SESSION_SECRET: 'migration-history-test-secret-012345678901234567890',
          GOOGLE_CLIENT_ID: 'fixture',
          GOOGLE_CLIENT_SECRET: 'fixture',
        } as unknown as Env;
        await db.prepare("INSERT INTO users (email) VALUES ('history@example.test')").run();
        const user = await db
          .prepare("SELECT id FROM users WHERE email='history@example.test'")
          .first<{ id: number }>();
        if (!user) throw new Error('missing user');
        const token = `tasks_native_${'x'.repeat(43)}`;
        const hash = await sha256Hex(token);
        const secondHash = await sha256Hex(`tasks_native_${'z'.repeat(43)}`);
        const expires = Math.floor(Date.now() / 1000) + 3600;
        async function insert(hashValue: string, id: string) {
          await db
            .prepare(
              `INSERT INTO native_access_tokens (${revised ? 'id, ' : ''}token_hash,user_id,created_at,expires_at) VALUES (${revised ? '?, ' : ''}?,?,1,?)`,
            )
            .bind(...(revised ? [id] : []), hashValue, user?.id, expires)
            .run();
        }
        await insert(hash, 'existing-session-id');
        await insert(secondHash, 'second-session-id');
        const checksum = revised ? REVISED_NATIVE_CHECKSUM : ORIGINAL_NATIVE_CHECKSUM;
        expect(
          db.raw
            .prepare('SELECT checksum FROM schema_migrations WHERE name=?')
            .get(NATIVE_MIGRATION_NAME),
        ).toEqual({ checksum });
        db.raw
          .prepare("INSERT INTO user_preferences(user_id,task_creation_mode) VALUES (?,'quick')")
          .run(user.id);
        if (history !== 'fresh')
          expect(runMigrations(db.raw, full()).applied).toEqual(
            full()
              .filter((migration) => migration.name > NATIVE_MIGRATION_NAME)
              .map((migration) => migration.name),
          );
        expect(
          db.raw.prepare('SELECT timezone FROM user_preferences WHERE user_id=?').get(user.id),
        ).toEqual({ timezone: 'UTC' });
        db.raw
          .prepare("UPDATE user_preferences SET timezone='Pacific/Auckland' WHERE user_id=?")
          .run(user.id);
        expect(pendingMigrations(db.raw, full())).toEqual([]);
        expect(
          db.raw
            .prepare('SELECT checksum FROM schema_migrations WHERE name=?')
            .get(NATIVE_MIGRATION_NAME),
        ).toEqual({ checksum });
        const me = () =>
          app.request(
            'https://tasks.invalid/api/native/v1/me',
            { headers: { Authorization: `Bearer ${token}` } },
            env,
          );
        expect((await me()).status).toBe(200);
        await ensureNativeSessionIds(env);
        const id = (
          await db
            .prepare('SELECT id FROM native_session_ids WHERE token_hash=?')
            .bind(hash)
            .first<{ id: string }>()
        )?.id;
        expect(id).toBeTruthy();
        if (revised) expect(id).toBe('existing-session-id');
        expect(
          db.raw
            .prepare(
              'SELECT user_id,created_at,expires_at FROM native_access_tokens WHERE token_hash=?',
            )
            .get(hash),
        ).toEqual({ user_id: user.id, created_at: 1, expires_at: expires });
        const session = await signSession(env, { id: user.id, email: 'history@example.test' }, []);
        const csrf = 'c'.repeat(43);
        const revoked = await app.request(
          `https://tasks.invalid/api/account/native-sessions/${id}`,
          {
            method: 'DELETE',
            headers: {
              Origin: 'https://tasks.invalid',
              Cookie: `${tenantProfile.security.cookiePrefix}_session=${session}; ${tenantProfile.security.cookiePrefix}_csrf=${csrf}`,
              'X-CSRF-Token': csrf,
            },
          },
          env,
        );
        expect(revoked.status).toBe(204);
        expect((await me()).status).toBe(401);
        expect(
          db.raw
            .prepare('SELECT COUNT(*) AS n FROM native_session_ids WHERE token_hash=?')
            .get(hash),
        ).toEqual({ n: 0 });
        const preserved = db.raw
          .prepare('SELECT id FROM native_session_ids WHERE token_hash=?')
          .get(secondHash);
        const backup = join(directory, 'backup.db');
        expect(rollbackTo110(db.raw, full(), backup).rolledBack).toContain(mappingName);
        const snapshot = new DatabaseSync(backup, { readOnly: true });
        try {
          expect(
            snapshot.prepare('SELECT timezone FROM user_preferences WHERE user_id=?').get(user.id),
          ).toEqual({ timezone: 'Pacific/Auckland' });
          expect(
            snapshot
              .prepare('SELECT id FROM native_session_ids WHERE token_hash=?')
              .get(secondHash),
          ).toEqual(preserved);
          expect(
            snapshot
              .prepare('SELECT checksum FROM schema_migrations WHERE name=?')
              .get(NATIVE_MIGRATION_NAME),
          ).toEqual({ checksum });
        } finally {
          snapshot.close();
        }
        runMigrations(db.raw, full());
        expect(
          db.raw
            .prepare('SELECT timezone,task_creation_mode FROM user_preferences WHERE user_id=?')
            .get(user.id),
        ).toEqual({ timezone: 'UTC', task_creation_mode: 'quick' });
        expect(pendingMigrations(db.raw, full())).toEqual([]);
        expect(db.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      } finally {
        db.close();
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );

  it('rejects unknown checksums and a revised checksum with unexpected schema without rewriting history', () => {
    const db = new DatabaseSync(':memory:');
    try {
      runMigrations(db, historical(true));
      db.exec('ALTER TABLE native_access_tokens ADD COLUMN unexpected TEXT');
      expect(() => pendingMigrations(db, full())).toThrow('unexpected schema');
      expect(
        db
          .prepare('SELECT checksum FROM schema_migrations WHERE name=?')
          .get(NATIVE_MIGRATION_NAME),
      ).toEqual({ checksum: REVISED_NATIVE_CHECKSUM });
      db.prepare('UPDATE schema_migrations SET checksum=? WHERE name=?').run(
        '0'.repeat(64),
        NATIVE_MIGRATION_NAME,
      );
      expect(() => runMigrations(db, full())).toThrow('checksum mismatch');
      expect(
        db
          .prepare('SELECT checksum FROM schema_migrations WHERE name=?')
          .get(NATIVE_MIGRATION_NAME),
      ).toEqual({ checksum: '0'.repeat(64) });
    } finally {
      db.close();
    }
  });
});
