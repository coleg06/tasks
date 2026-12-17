import type { SqlDatabase } from '../platform/ports';

const migrated = new WeakSet<SqlDatabase>();

// A running instance may observe the migration after startup. Never cache absence.
export async function participantsAvailable(db: SqlDatabase) {
  if (migrated.has(db)) return true;
  const row = await db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'view' AND name = ?")
    .bind('active_task_participants')
    .first();
  if (row) migrated.add(db);
  return Boolean(row);
}

/** Single-task queries only. Requires the tasks alias t. */
export function participantAccess(user: '?' | 'wm.user_id' | 'u.id') {
  return `EXISTS (SELECT 1 FROM active_task_participants tp WHERE tp.task_id = t.id AND tp.user_id = ${user})`;
}
