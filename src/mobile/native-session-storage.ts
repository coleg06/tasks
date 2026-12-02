import type { Env } from '../env';

/** Metadata-only, idempotent backfill. Supports both published 0024 table shapes. */
export async function ensureNativeSessionIds(
  env: Pick<Env, 'DB'>,
  ownerId?: number,
  tokenHash?: string,
) {
  const columns = await env.DB.prepare('PRAGMA table_info(native_access_tokens)').all<{
    name: string;
    type: string;
    notnull: number;
    pk: number;
  }>();
  const inlineIds = columns.results.some((column) => column.name === 'id');
  const expected = [
    ...(inlineIds ? [['id', 'TEXT', 1, 0]] : []),
    ['token_hash', 'TEXT', 0, 1],
    ['user_id', 'INTEGER', 1, 0],
    ['created_at', 'INTEGER', 1, 0],
    ['expires_at', 'INTEGER', 1, 0],
  ];
  if (
    JSON.stringify(
      columns.results.map((column) => [column.name, column.type, column.notnull, column.pk]),
    ) !== JSON.stringify(expected)
  )
    throw new Error(
      'Unsupported native credential schema; inspect migration history on a protected backup before upgrading.',
    );
  // Revised candidates already exposed stable IDs: preserve those exact IDs.
  // The original shape has no ID, so use random opaque metadata, never a credential hash.
  await env.DB.prepare(`INSERT INTO native_session_ids (token_hash, id)
    SELECT t.token_hash, ${inlineIds ? 't.id' : 'lower(hex(randomblob(16)))'}
    FROM native_access_tokens t LEFT JOIN native_session_ids ids ON ids.token_hash = t.token_hash
    WHERE ids.token_hash IS NULL ${ownerId === undefined ? '' : 'AND t.user_id = ?'} ${tokenHash === undefined ? '' : 'AND t.token_hash = ?'}`)
    .bind(
      ...(ownerId === undefined ? [] : [ownerId]),
      ...(tokenHash === undefined ? [] : [tokenHash]),
    )
    .run();
  return inlineIds;
}
