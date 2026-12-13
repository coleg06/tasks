import { addLocalDays, localDate } from '../../../shared/local-date';
import { tenantProfile } from '../../../shared/tenant-profile';
import type { TaskPriority, TaskStatus, TaskSummary } from '../api/types';

export const AGENT_TASK_EMAIL = tenantProfile.agent.email.toLowerCase();

export type TaskFilterState = {
  label?: string | undefined;
  status?: string | undefined;
  assignee?: string | undefined;
  priority?: string | undefined;
  due?: string | undefined;
  issueType?: string | undefined;
  sprint?: string | undefined;
  epic?: string | undefined;
};

export const dueFilters = ['overdue', 'today', 'week', 'none'] as const;
export type DueFilter = (typeof dueFilters)[number];

/** Comma-separated multi-select, e.g. `status=in_progress,blocked`. */
export function parseList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function toggleValue(current: string | undefined, value: string): string | undefined {
  const values = parseList(current);
  const next = values.includes(value)
    ? values.filter((entry) => entry !== value)
    : [...values, value];
  return next.length ? next.join(',') : undefined;
}

// A tag can contain commas and a sprint key can literally be "active" or
// "none". Keep these values distinct from list delimiters and built-in filters.
export const tagFilter = (tag: string) => `tag:${encodeURIComponent(tag)}`;
export const sprintFilter = (key: string) => `sprint:${encodeURIComponent(key)}`;

function matchesDue(task: TaskSummary, filter: string, today: string): boolean {
  if (filter === 'none') return task.dueDate === null;
  if (!task.dueDate) return false;
  if (filter === 'overdue')
    return task.status !== 'done' && task.status !== 'cancelled' && task.dueDate < today;
  if (filter === 'today') return task.dueDate === today;
  if (filter === 'week') return task.dueDate >= today && task.dueDate <= addLocalDays(today, 7);
  return true;
}

/** Apply filters to every loaded row in the current view. */
export function filterTasks(
  tasks: TaskSummary[],
  filters: TaskFilterState,
  currentEmail: string | undefined,
  hideAgentTasks = false,
  today = localDate(),
): TaskSummary[] {
  const statuses = parseList(filters.status) as TaskStatus[];
  const priorities = parseList(filters.priority) as TaskPriority[];
  const assignees = parseList(filters.assignee);
  const issueTypes = parseList(filters.issueType);

  return tasks.filter((task) => {
    if (
      filters.label &&
      !parseList(filters.label).some((id) =>
        id.startsWith('tag:')
          ? task.tags?.some((tag) => tagFilter(tag) === id)
          : task.labels?.some((l) => String(l.id) === id),
      )
    )
      return false;
    if (hideAgentTasks && task.assignee?.email?.toLowerCase() === AGENT_TASK_EMAIL) return false;
    if (statuses.length && !statuses.includes(task.status)) return false;
    if (priorities.length && !(task.priority && priorities.includes(task.priority))) return false;
    if (issueTypes.length && !issueTypes.includes(task.issueType ?? 'task')) return false;
    if (filters.sprint) {
      const memberships = task.sprints?.length ? task.sprints : task.sprint ? [task.sprint] : [];
      const selected = filters.sprint;
      if (selected === 'none') {
        if (memberships.length) return false;
      } else if (selected === 'active') {
        if (!memberships.some((sprint) => sprint.state === 'active')) return false;
      } else if (
        !memberships.some(
          (sprint) =>
            (tenantProfile.tasks.apiMode === 'portable' ? sprintFilter(sprint.key) : sprint.key) ===
            selected,
        )
      ) {
        return false;
      }
    }
    if (filters.epic) {
      if (filters.epic === 'none') {
        if (task.epic) return false;
      } else if (task.epic?.key !== filters.epic) {
        return false;
      }
    }

    if (assignees.length) {
      const email = task.assignee?.email?.toLowerCase() ?? null;
      const matched = assignees.some((entry) => {
        if (entry === 'none') return email === null;
        if (entry === 'me') return Boolean(currentEmail) && email === currentEmail?.toLowerCase();
        return email === entry.toLowerCase();
      });
      if (!matched) return false;
    }

    if (filters.due && !matchesDue(task, filters.due, today)) return false;
    return true;
  });
}

export function activeFilterCount(filters: TaskFilterState): number {
  return (
    parseList(filters.label).length +
    parseList(filters.status).length +
    parseList(filters.priority).length +
    parseList(filters.assignee).length +
    parseList(filters.issueType).length +
    (filters.sprint ? 1 : 0) +
    (filters.epic ? 1 : 0) +
    (filters.due ? 1 : 0)
  );
}
