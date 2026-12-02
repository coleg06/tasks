import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteDatabase } from '../../src/platform/sqlite/driver';
import { readMigrations, runMigrations } from '../../src/platform/sqlite/migrate';
import { effectiveMigrationsDirectory } from '../support/migrations';
import { describeCustomization } from './customization-scenario';

describeCustomization('node:sqlite', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'tasks-custom-'));
  const db = new SqliteDatabase(join(directory, 'app.db'));
  runMigrations(db.raw, readMigrations(effectiveMigrationsDirectory()));
  return {
    db,
    dispose: async () => {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
});
