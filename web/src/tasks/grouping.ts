import { addLocalDays } from '../../../shared/local-date';
import { tenantProfile } from '../../../shared/tenant-profile';
import type { Assignee, Project, TaskPatch, TaskSummary, TaskView } from '../api/types';
import { priorityLabels, statusLabels } from '../api/types';

export const taskGroups = ['none', 'status', 'priority', 'due', 'project', 'assignee'] as const;
export type TaskGrouping = (typeof taskGroups)[number];
export type TaskGroup = {
  key: string;
  label: string;
  tasks: TaskSummary[];
  patch: TaskPatch;
  optimistic?: Partial<TaskSummary>;
};

/** Local calendar arithmetic avoids UTC midnight and daylight-saving boundary shifts. */
export function calendarDate(now: Date, offset = 0) {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function groupTasks(
  tasks: TaskSummary[],
  grouping: TaskGrouping,
  {
    projects = [],
    assignees = [],
    now = new Date(),
    today = calendarDate(now),
  }: { projects?: Project[]; assignees?: Assignee[]; now?: Date; today?: string } = {},
): TaskGroup[] {
  const groups = new Map<string, TaskGroup>();
  const add = (key: string, label: string, patch: TaskPatch) => {
    if (!groups.has(key)) groups.set(key, { key, label, patch, tasks: [] });
  };
  const tomorrow = addLocalDays(today, 1);
  // Week ends Sunday. On weekends Tomorrow still takes precedence over This Week.
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  const weekEnd = addLocalDays(today, (7 - weekday) % 7);
  const later = addLocalDays(today, Math.max(2, ((7 - weekday) % 7) + 1));
  if (grouping === 'status')
    for (const status of tenantProfile.tasks.workflow)
      add(status, statusLabels[status], { status });
  if (grouping === 'priority') {
    for (const priority of tenantProfile.tasks.priorities)
      add(priority, priorityLabels[priority], { priority });
    if (tenantProfile.tasks.allowsUnprioritized) add('', 'No priority', { priority: null });
  }
  if (grouping === 'due') {
    add('overdue', 'Overdue', { dueDate: addLocalDays(today, -1) });
    add('today', 'Today', { dueDate: today });
    add('tomorrow', 'Tomorrow', { dueDate: tomorrow });
    // Only offer a This Week destination when it has a day after tomorrow.
    if (weekEnd > tomorrow) add('week', 'This Week', { dueDate: weekEnd });
    add('later', 'Later', { dueDate: later });
    add('', 'No Date', { dueDate: null });
  }
  if (grouping === 'project')
    for (const project of projects) add(project.key, project.name, { projectKey: project.key });
  if (grouping === 'assignee') {
    add('', 'Unassigned', { assigneeEmail: null });
    for (const assignee of assignees)
      add(assignee.email, assignee.name, { assigneeEmail: assignee.email });
  }
  if (grouping === 'none') add('all', 'Tasks', {});
  for (const task of tasks) {
    let key = 'all';
    if (grouping === 'status') {
      key = task.status;
      add(key, statusLabels[task.status], { status: task.status });
    }
    if (grouping === 'priority') {
      key = task.priority ?? '';
      add(key, task.priority ? priorityLabels[task.priority] : 'No priority', {
        priority: task.priority,
      });
    }
    if (grouping === 'project') {
      key = task.project.key;
      add(key, task.project.name, { projectKey: key });
    }
    if (grouping === 'assignee') {
      key = task.assignee?.email ?? '';
      add(key, task.assignee?.name ?? 'Unassigned', { assigneeEmail: key || null });
    }
    if (grouping === 'due')
      key = !task.dueDate
        ? ''
        : task.dueDate < today
          ? 'overdue'
          : task.dueDate === today
            ? 'today'
            : task.dueDate === tomorrow
              ? 'tomorrow'
              : task.dueDate <= weekEnd
                ? 'week'
                : 'later';
    groups.get(key)?.tasks.push(task);
  }
  if (grouping === 'project')
    for (const group of groups.values()) {
      const project = projects.find((project) => project.key === group.key);
      if (project)
        group.optimistic = {
          project: { key: project.key, name: project.name, workspace: project.workspace },
        };
    }
  return [...groups.values()];
}

/** Daily views default to calendar buckets; explicit facets work in either layout. */
export function taskViewGroups(
  tasks: TaskSummary[],
  view: TaskView,
  grouping: TaskGrouping | undefined,
  layout: 'list' | 'board' | undefined,
  options: Parameters<typeof groupTasks>[2] = {},
): TaskGroup[] {
  if (grouping && grouping !== 'none') return groupTasks(tasks, grouping, options);
  const today = options.today ?? calendarDate(options.now ?? new Date());
  if (view === 'today')
    return [
      {
        key: 'overdue',
        label: 'Overdue',
        patch: { dueDate: addLocalDays(today, -1) },
        tasks: tasks.filter((task) => task.dueDate && task.dueDate < today),
      },
      {
        key: 'today',
        label: 'Due today',
        patch: { dueDate: today },
        tasks: tasks.filter((task) => task.dueDate === today),
      },
    ];
  if (view === 'upcoming')
    return Array.from({ length: 7 }, (_, index) => {
      const date = addLocalDays(today, index);
      return {
        key: date,
        label: date,
        patch: { dueDate: date },
        tasks: tasks.filter((task) => task.dueDate === date),
      };
    });
  return groupTasks(tasks, layout === 'board' ? 'status' : 'none', options);
}
