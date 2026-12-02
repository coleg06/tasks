import type { SqlDatabase } from '../platform/ports';

/** Do not cache absence: a long-lived Worker must observe the subsequent migration. */
export async function taskPlanningAvailable(db: SqlDatabase): Promise<boolean> {
  const { results } = await db.prepare('PRAGMA table_info(tasks)').all<{ name: string }>();
  if (!results.length) throw new Error('Tasks table is missing');
  const columns = new Set(results.map((column) => column.name));
  return ['due_time', 'due_timezone', 'duration_minutes', 'deadline_date'].every((name) =>
    columns.has(name),
  );
}

export function planningWriteRequested(input: object): boolean {
  return ['dueTime', 'dueTimezone', 'durationMinutes', 'deadlineDate'].some((key) => key in input);
}
