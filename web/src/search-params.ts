import type { TaskView } from './api/types';
import { type TaskGrouping, taskGroups } from './tasks/grouping';
import { type TaskSort, taskSorts } from './tasks/sorting';

export type TasksSearch = {
  label?: string | undefined;
  filter?: string | undefined;
  viewMode?: 'calendar' | undefined;
  project?: string | undefined;
  view: TaskView;
  q?: string | undefined;
  task?: string | undefined;
  /** Comma-separated multi-selects; `due` is single-valued. */
  status?: string | undefined;
  assignee?: string | undefined;
  priority?: string | undefined;
  due?: string | undefined;
  issueType?: string | undefined;
  sprint?: string | undefined;
  epic?: string | undefined;
  sort?: TaskSort | undefined;
  layout?: 'board' | 'planning' | 'sprint' | undefined;
  group?: TaskGrouping | undefined;
  needsMe?: 'yes' | undefined;
  hideAgent?: '1' | undefined;
};

const views: TaskView[] = [
  'inbox',
  'today',
  'upcoming',
  'open',
  'mine',
  'backlog',
  'completed',
  'all',
];

function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/**
 * Search params are the application's state. Everything that changes what the
 * screen shows lives here so it survives reload, back, and a pasted link.
 */
export function validateSearch(search: Record<string, unknown>): TasksSearch {
  const view = views.includes(search.view as TaskView) ? (search.view as TaskView) : 'open';
  const project = text(search.project);
  const q = text(search.q);
  const task = text(search.task);
  const status = text(search.status);
  const assignee = text(search.assignee);
  const priority = text(search.priority);
  const due = text(search.due);
  const issueType = text(search.issueType);
  const sprint = text(search.sprint);
  const epic = text(search.epic);
  const requestedSort = text(search.sort);
  const sort = taskSorts.includes(requestedSort as TaskSort)
    ? (requestedSort as TaskSort)
    : undefined;
  const hideAgent = search.hideAgent === '1' ? '1' : undefined;
  const layout =
    search.layout === 'board' || search.layout === 'planning' || search.layout === 'sprint'
      ? search.layout
      : undefined;
  return {
    view,
    ...(layout ? { layout } : {}),
    ...(taskGroups.includes(search.group as TaskGrouping) && search.group !== 'none'
      ? { group: search.group as TaskGrouping }
      : {}),
    ...(text(search.label) ? { label: text(search.label) } : {}),
    ...(text(search.filter) ? { filter: text(search.filter) } : {}),
    ...(search.viewMode === 'calendar' ? { viewMode: 'calendar' as const } : {}),
    ...(project ? { project } : {}),
    ...(q ? { q } : {}),
    ...(task ? { task } : {}),
    ...(status ? { status } : {}),
    ...(assignee ? { assignee } : {}),
    ...(priority ? { priority } : {}),
    ...(due ? { due } : {}),
    ...(issueType ? { issueType } : {}),
    ...(sprint ? { sprint } : {}),
    ...(epic ? { epic } : {}),
    ...(sort ? { sort } : {}),
    ...(view === 'mine' && search.needsMe === 'yes' ? { needsMe: 'yes' as const } : {}),
    ...(hideAgent ? { hideAgent } : {}),
  };
}

/** Ordinary view changes retain project scope; Inbox owns its personal scope. */
export function taskViewNavigation(view: TaskView): Partial<TasksSearch> {
  return {
    view,
    task: undefined,
    needsMe: undefined,
    ...(view === 'inbox' ? { project: undefined } : {}),
  };
}

export function taskProjectNavigation(
  project: string,
  currentView: TaskView,
): Partial<TasksSearch> {
  return {
    project,
    task: undefined,
    sprint: undefined,
    epic: undefined,
    ...(currentView === 'inbox' ? { view: 'all' } : {}),
  };
}
