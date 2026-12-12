import type { SqlDatabase, SqlStatement } from '../platform/ports';

const AGILE_TASK_COLUMNS = [
  'issue_type',
  'story_points',
  'sprint_id',
  'epic_id',
  'issue_key',
  'backlog_rank',
] as const;

const AGILE_PROJECT_COLUMNS = [
  'issue_prefix',
  'issue_counter',
  'default_view',
  'sprints_enabled',
] as const;

const AGILE_TABLES = ['sprints', 'task_key_aliases'] as const;

const verifiedAgileDatabases = new WeakSet<SqlDatabase>();

/** Cache presence per database handle, never absence (so a Worker observes a subsequent migration). */
export async function agileSchemaAvailable(db: SqlDatabase): Promise<boolean> {
  if (verifiedAgileDatabases.has(db)) return true;
  const taskInfo = await db.prepare('PRAGMA table_info(tasks)').all<{ name: string }>();
  if (!taskInfo.results.length) {
    throw new Error('Tasks table is missing');
  }
  const taskCols = new Set(taskInfo.results.map((column) => column.name));
  if (!AGILE_TASK_COLUMNS.every((name) => taskCols.has(name))) return false;

  const [projectInfo, tables] = await Promise.all([
    db.prepare('PRAGMA table_info(projects)').all<{ name: string }>(),
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('sprints', 'task_key_aliases')",
      )
      .all<{ name: string }>(),
  ]);
  if (!projectInfo.results.length) {
    throw new Error('Projects table is missing');
  }
  const projectCols = new Set(projectInfo.results.map((column) => column.name));
  const tableNames = new Set(tables.results.map((row) => row.name));
  const available =
    AGILE_PROJECT_COLUMNS.every((name) => projectCols.has(name)) &&
    AGILE_TABLES.every((name) => tableNames.has(name));
  if (available) verifiedAgileDatabases.add(db);
  return available;
}

export function agileTaskWriteRequested(input: object): boolean {
  return ['issueType', 'storyPoints', 'sprintKey', 'epicKey'].some(
    (key) => key in input && (input as Record<string, unknown>)[key] !== undefined,
  );
}

export function agileProjectWriteRequested(input: object): boolean {
  return ['issuePrefix', 'defaultView', 'sprintsEnabled'].some(
    (key) => key in input && (input as Record<string, unknown>)[key] !== undefined,
  );
}

export function agileListFilterRequested(query: {
  sprint?: string | undefined;
  epic?: string | undefined;
  issueType?: string | undefined;
  sort?: string | undefined;
}): boolean {
  return Boolean(query.sprint || query.epic || query.issueType || query.sort === 'backlog');
}

const AGILE_TRIGGER_ERRORS: ReadonlyArray<readonly [string, string, 400 | 403 | 409]> = [
  ['personal_project_locked', 'personal_project_locked', 403],
  ['issue_prefix_locked', 'issue_prefix_locked', 409],
  ['active_or_planned_sprints_exist', 'active_or_planned_sprints_exist', 409],
  ['sprints_unavailable', 'sprints_disabled', 409],
  ['sprint_completed', 'sprint_completed', 409],
  ['invalid_sprint_transition', 'invalid_sprint_transition', 409],
  ['epic_has_children', 'epic_has_children', 409],
  ['epic_cannot_join_sprint', 'epic_cannot_join_sprint', 400],
  ['subtask_cannot_join_sprint', 'subtask_cannot_join_sprint', 400],
  ['invalid_sprint', 'invalid_sprint', 400],
  ['invalid_epic', 'invalid_epic', 400],
  ['invalid_issue_type', 'invalid_issue_type', 400],
];

/** Maps SQLite trigger RAISE(ABORT, ...) errors from concurrent races to clean HTTP 4xx codes. */
export function agileConstraintError(
  error: unknown,
): { code: string; status: 400 | 403 | 409 } | null {
  const message = error instanceof Error ? error.message : String(error);
  for (const [needle, code, status] of AGILE_TRIGGER_ERRORS) {
    if (message.includes(needle)) return { code, status };
  }
  return null;
}

/**
 * Assigns a project-scoped `issue_key` after `INSERT INTO tasks` has completed
 * (so SQLite's `tasks_fts_ai` external-content FTS5 trigger has already run),
 * guarded against idempotent creation replays by requiring no `'created'` event yet.
 */
export function issueKeyAssignmentStatements(
  db: SqlDatabase,
  projectId: number,
  taskKey: string,
): SqlStatement[] {
  return [
    db
      .prepare(
        `UPDATE projects
         SET issue_counter = issue_counter + 1
         WHERE id = ?
           AND issue_prefix IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM tasks t
             WHERE t.task_key = ?
               AND t.project_id = projects.id
               AND t.issue_key IS NULL
               AND t.version = 1
               AND NOT EXISTS (
                 SELECT 1 FROM task_events e
                 WHERE e.task_id = t.id AND e.action = 'created'
               )
           )`,
      )
      .bind(projectId, taskKey),
    db
      .prepare(
        `UPDATE tasks
         SET issue_key = (
           SELECT p.issue_prefix || '-' || p.issue_counter
           FROM projects p
           WHERE p.id = tasks.project_id
         )
         WHERE task_key = ?
           AND project_id = ?
           AND issue_key IS NULL
           AND version = 1
           AND EXISTS (
             SELECT 1 FROM projects p
             WHERE p.id = tasks.project_id AND p.issue_prefix IS NOT NULL
           )
           AND NOT EXISTS (
             SELECT 1 FROM task_events e
             WHERE e.task_id = tasks.id AND e.action = 'created'
           )`,
      )
      .bind(taskKey, projectId),
  ];
}
