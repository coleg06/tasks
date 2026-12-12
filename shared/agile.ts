export const ISSUE_TYPES = ['epic', 'story', 'task', 'bug', 'subtask'] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];

export const SPRINT_STATES = ['planned', 'active', 'completed'] as const;
export type SprintState = (typeof SPRINT_STATES)[number];

export const PROJECT_DEFAULT_VIEWS = ['list', 'board', 'planning', 'sprint'] as const;
export type ProjectDefaultView = (typeof PROJECT_DEFAULT_VIEWS)[number];

export const ISSUE_PREFIX_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/;
export const ISSUE_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9]{1,9}-[1-9][0-9]*$/;
export const STORY_POINTS_MIN = 0;
export const STORY_POINTS_MAX = 1000;
export const STORY_POINTS_PRESETS = [0, 1, 2, 3, 5, 8, 13, 21] as const;

export const issueTypeLabels: Record<IssueType, string> = {
  epic: 'Epic',
  story: 'Story',
  task: 'Task',
  bug: 'Bug',
  subtask: 'Subtask',
};

export const sprintStateLabels: Record<SprintState, string> = {
  planned: 'Planned',
  active: 'Active',
  completed: 'Completed',
};

export const projectDefaultViewLabels: Record<ProjectDefaultView, string> = {
  list: 'List',
  board: 'Board',
  planning: 'Backlog & Sprints',
  sprint: 'Active Sprint',
};

export function normalizeIssuePrefix(value: string): string {
  return value.trim().toUpperCase();
}
