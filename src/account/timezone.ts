import type { SqlDatabase } from '../platform/ports';

/** Only the additive 0025 missing-column error permits a rollout fallback. */
export function isMissingTimezoneColumn(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current = error;
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    if (
      /no such column: (?:user_preferences\.)?timezone\b/i.test(current.message) ||
      /table user_preferences has no column named timezone\b/i.test(current.message)
    )
      return true;
    current = current.cause;
  }
  return false;
}

export async function readUserTimezone(db: SqlDatabase, userId: number) {
  try {
    const preference = await db
      .prepare('SELECT timezone FROM user_preferences WHERE user_id = ?')
      .bind(userId)
      .first<{ timezone: string }>();
    return { timezone: preference?.timezone ?? 'UTC', available: true };
  } catch (error) {
    if (!isMissingTimezoneColumn(error)) throw error;
    return { timezone: 'UTC', available: false };
  }
}
