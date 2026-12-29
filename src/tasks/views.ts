import { addLocalDays, localDate } from '../../shared/local-date';
/** Internal pagination never changes the public API's fixed list limit. */
export const mcpTaskListOffsets = new WeakMap<Request, number>();
export const mcpViewPageSize = 500;

export const mcpTaskViews = ['open', 'backlog', 'completed'] as const;

export type TaskView =
  | 'open'
  | 'mine'
  | 'backlog'
  | 'completed'
  | 'all'
  | 'inbox'
  | 'today'
  | 'upcoming';

export const taskViewKeys: TaskView[] = [
  'inbox',
  'today',
  'upcoming',
  'open',
  'mine',
  'backlog',
  'completed',
  'all',
];

export function normalizeTaskView(value: string | undefined): TaskView {
  return taskViewKeys.includes(value as TaskView) ? (value as TaskView) : 'open';
}

export const activeTaskSql = "t.status NOT IN ('done', 'cancelled')";

export function taskViewFilter(view: TaskView, today = localDate()) {
  if (view === 'inbox')
    return {
      sql: `${activeTaskSql} AND p.project_type = 'personal' AND p.personal_owner_user_id = ?`,
      assignedToCurrentUser: true,
    };
  if (view === 'today')
    return {
      sql: `${activeTaskSql} AND t.due_date <= ?`,
      assignedToCurrentUser: false,
      dates: [today],
    };
  if (view === 'upcoming')
    return {
      sql: `${activeTaskSql} AND t.due_date >= ? AND t.due_date <= ?`,
      assignedToCurrentUser: false,
      dates: [today, addLocalDays(today, 6)],
    };
  if (view === 'all') return { sql: '1=1', assignedToCurrentUser: false };
  if (view === 'completed') return { sql: "t.status = 'done'", assignedToCurrentUser: false };
  if (view === 'backlog') {
    return {
      sql: "t.status IN ('backlog', 'not_started')",
      assignedToCurrentUser: false,
    };
  }
  if (view === 'mine') return { sql: 't.assignee_user_id = ?', assignedToCurrentUser: true };
  return {
    sql: "t.status IN ('in_progress', 'blocked')",
    assignedToCurrentUser: false,
  };
}
