import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { app } from '../../src/app';
import type { Env } from '../../src/env';
import { sha256Hex } from '../../src/mobile/assertion';
import { ensureNativeSessionIds } from '../../src/mobile/native-session-storage';
import { readMigrations } from '../../src/platform/sqlite/migrate';
import {
  NATIVE_MIGRATION_NAME,
  REVISED_NATIVE_SQL,
} from '../../src/platform/sqlite/native-history';
import { effectiveMigrationsDirectory } from '../support/migrations';
import { D1_SLOW_MS } from '../support/time-budgets';
import { openWorkerdBindings, type WorkerdBindings } from './workerd-harness';

const idsName = '0024_native_session_ids.sql';
describe.skipIf(tenantProfile.tasks.apiMode !== 'legacy')(
  'native histories through real local Wrangler/D1',
  () => {
    it.each(['fresh', 'original', 'revised'] as const)(
      '%s: tracks both 0024 names deterministically and preserves issued credentials',
      async (history) => {
        const directory = mkdtempSync(join(tmpdir(), 'tasks-native-d1-history-'));
        let bindings: WorkerdBindings | undefined;
        const all = readMigrations(effectiveMigrationsDirectory());
        try {
          for (const migration of all.filter(
            (migration) => history === 'fresh' || migration.name <= NATIVE_MIGRATION_NAME,
          )) {
            writeFileSync(
              join(directory, migration.name),
              history === 'revised' && migration.name === NATIVE_MIGRATION_NAME
                ? REVISED_NATIVE_SQL
                : migration.sql,
            );
          }
          bindings = await openWorkerdBindings(directory);
          const user = await bindings.db
            .prepare("INSERT INTO users (email) VALUES ('history-d1@example.test') RETURNING id")
            .first<{ id: number }>();
          if (!user) throw new Error('missing user');
          const token = `tasks_native_${'y'.repeat(43)}`;
          const hash = await sha256Hex(token);
          const revised = history === 'revised';
          await bindings.db
            .prepare(
              `INSERT INTO native_access_tokens (${revised ? 'id, ' : ''}token_hash,user_id,created_at,expires_at) VALUES (${revised ? '?, ' : ''}?,?,1,9999999999)`,
            )
            .bind(...(revised ? ['kept-d1-session-id'] : []), hash, user.id)
            .run();
          if (history !== 'fresh') {
            const mapping = all.find((migration) => migration.name === idsName);
            if (!mapping) throw new Error('missing supplementary migration');
            // Restore canonical file too: D1 name-only history must not replay revised 0024.
            writeFileSync(
              join(directory, NATIVE_MIGRATION_NAME),
              all.find((migration) => migration.name === NATIVE_MIGRATION_NAME)?.sql ?? '',
            );
            writeFileSync(join(directory, idsName), mapping.sql);
            await bindings.applyMigrations();
          }
          const env = {
            DB: bindings.db,
            ENVIRONMENT: 'local',
            RELEASE_SHA: 'history-d1',
            TASKS_NATIVE_ENABLED: 'true',
          } as Env;
          const nativeMe = () =>
            app.request(
              'https://tasks.invalid/api/native/v1/me',
              { headers: { Authorization: `Bearer ${token}` } },
              env,
            );
          expect((await nativeMe()).status).toBe(200);
          await ensureNativeSessionIds(env);
          const mapped = await bindings.db
            .prepare('SELECT id FROM native_session_ids WHERE token_hash=?')
            .bind(hash)
            .first<{ id: string }>();
          expect(mapped?.id).toBeTruthy();
          if (revised) expect(mapped?.id).toBe('kept-d1-session-id');
          const applied = await bindings.db
            .prepare("SELECT id,name FROM d1_migrations WHERE name LIKE '0024_%' ORDER BY id")
            .all<{ id: number; name: string }>();
          expect(applied.results.map((row) => row.name)).toEqual([NATIVE_MIGRATION_NAME, idsName]);
          expect(
            (
              await bindings.db
                .prepare('SELECT COUNT(*) AS n FROM native_access_tokens WHERE token_hash=?')
                .bind(hash)
                .first<{ n: number }>()
            )?.n,
          ).toBe(1);
          // A second actual Wrangler apply must see both distinct names as already applied.
          await bindings.applyMigrations();
          env.DB = bindings.db;
          expect((await nativeMe()).status).toBe(200);
          const logout = await app.request(
            'https://tasks.invalid/api/native/v1/logout',
            { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
            env,
          );
          expect(logout.status).toBe(204);
          expect((await nativeMe()).status).toBe(401);
          expect(
            (
              await bindings.db
                .prepare('SELECT COUNT(*) AS n FROM native_session_ids WHERE token_hash=?')
                .bind(hash)
                .first<{ n: number }>()
            )?.n,
          ).toBe(0);
        } finally {
          await bindings?.dispose();
          rmSync(directory, { recursive: true, force: true });
        }
      },
      D1_SLOW_MS,
    );
  },
);
