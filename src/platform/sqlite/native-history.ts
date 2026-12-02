import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { MigrationFile } from './migrate';

export const NATIVE_MIGRATION_NAME = '0024_native_clients.sql';
export const ORIGINAL_NATIVE_CHECKSUM =
  '4f90f6b167a65d80867c7111559cb213e9fd2ce1419224592aa25bfd2a89c51a';
export const REVISED_NATIVE_CHECKSUM =
  '5ba2587d9191cd8aac9696adf3df557d6cf39ec01986f7ca2446314cb0a97adc';
/** Exact immutable bytes published in candidate 9b5c847; never applied to a fresh database. */
export const REVISED_NATIVE_SQL = `CREATE TABLE native_authorization_codes (
  code_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE native_access_tokens (
  id TEXT NOT NULL UNIQUE,
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX native_access_tokens_owner ON native_access_tokens(user_id);
CREATE TRIGGER revoke_native_clients_on_disable
AFTER UPDATE OF status ON users WHEN NEW.status <> 'active'
BEGIN
  DELETE FROM native_access_tokens WHERE user_id = NEW.id;
  DELETE FROM native_authorization_codes WHERE user_id = NEW.id;
END;
`;

/** Select real historical source, then run the normal strict checksum validator unchanged. */
export function historicalNativeSources(
  db: DatabaseSync,
  migrations: readonly MigrationFile[],
  applied: Map<string, string>,
) {
  if (applied.get(NATIVE_MIGRATION_NAME) !== REVISED_NATIVE_CHECKSUM) return migrations;
  const canonical = migrations.find((migration) => migration.name === NATIVE_MIGRATION_NAME);
  if (canonical?.checksum !== ORIGINAL_NATIVE_CHECKSUM) return migrations;
  if (createHash('sha256').update(REVISED_NATIVE_SQL).digest('hex') !== REVISED_NATIVE_CHECKSUM) {
    throw new Error('Archived native migration source integrity failure');
  }
  const columns = db.prepare('PRAGMA table_info(native_access_tokens)').all() as {
    name: string;
    type: string;
    notnull: number;
    pk: number;
    dflt_value: string | null;
  }[];
  const expected = [
    ['id', 'TEXT', 1, 0],
    ['token_hash', 'TEXT', 0, 1],
    ['user_id', 'INTEGER', 1, 0],
    ['created_at', 'INTEGER', 1, 0],
    ['expires_at', 'INTEGER', 1, 0],
  ];
  const actual = columns.map((column) => [column.name, column.type, column.notnull, column.pk]);
  const indexes = db.prepare('PRAGMA index_list(native_access_tokens)').all() as {
    name: string;
    unique: number;
  }[];
  const uniqueId = indexes.some(
    (index) =>
      index.unique === 1 &&
      (
        db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(index.name) as {
          name: string;
        }[]
      )
        .map((column) => column.name)
        .join(',') === 'id',
  );
  const foreignKeys = db.prepare('PRAGMA foreign_key_list(native_access_tokens)').all() as {
    from: string;
    table: string;
    to: string;
    on_delete: string;
  }[];
  const ownerKey =
    foreignKeys.length === 1 &&
    foreignKeys[0]?.from === 'user_id' &&
    foreignKeys[0]?.table === 'users' &&
    foreignKeys[0]?.to === 'id' &&
    foreignKeys[0]?.on_delete === 'CASCADE';
  if (
    JSON.stringify(actual) !== JSON.stringify(expected) ||
    !uniqueId ||
    !ownerKey ||
    columns.some((column) => column.dflt_value !== null)
  ) {
    throw new Error(
      'Known native draft checksum has unexpected schema; stop and inspect a protected backup. No history was rewritten.',
    );
  }
  return migrations.map((migration) =>
    migration.name === NATIVE_MIGRATION_NAME
      ? { ...migration, sql: REVISED_NATIVE_SQL, checksum: REVISED_NATIVE_CHECKSUM }
      : migration,
  );
}
