// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Project, Sprint, TaskDetail } from '../../web/src/api/types';
import { TasksPage } from '../../web/src/pages/TasksPage';
import { BulkActionBar } from '../../web/src/tasks/BulkActionBar';
import { ProjectTaskSections } from '../../web/src/tasks/ProjectTaskSections';
import { Subtasks } from '../../web/src/tasks/Subtasks';
import { TaskPlacements } from '../../web/src/tasks/TaskPlacements';
import { TaskRow } from '../../web/src/tasks/TaskRow';

const state = vi.hoisted(() => ({
  pageTasks: [] as TaskDetail[],
  viewMode: 'list',
  view: 'all',
  needsMe: false,
  updateSearch: vi.fn(),
  create: vi.fn(),
  save: vi.fn(),
  reorder: vi.fn(),
  patch: vi.fn(),
}));
vi.mock('../../web/src/api/client', () => ({
  api: {
    sections: async () => [{ key: 'section', name: 'Planning', sortKey: 'a0' }],
    createTask: (input: unknown) => state.create(input),
    saveSection: (...input: unknown[]) => state.save(...input),
    reorderTask: (...input: unknown[]) => state.reorder(...input),
  },
}));
vi.mock('../../web/src/router', () => ({
  useTasksSearch: () => ({
    view: state.view,
    viewMode: state.viewMode,
    needsMe: state.needsMe ? 'yes' : undefined,
  }),
  useUpdateSearch: () => state.updateSearch,
}));
vi.mock('../../web/src/api/customization', () => ({
  useLabels: () => ({ data: [] }),
  useSavedFilters: () => ({ data: [] }),
}));
vi.mock('../../web/src/api/queries', () => ({
  useProjects: () => ({ data: [] }),
  useSprints: () => ({}),
  useTasks: () => ({ data: state.pageTasks }),
  useAssignedEventWorkItems: () => ({ data: [] }),
  useAssignees: () => ({ data: [] }),
  useRescheduleTasks: () => ({}),
  useBootstrap: () => ({
    data: {
      permissions: ['tasks.view'],
      features: { placements: true, projects: true },
      user: { timezone: 'UTC', email: 'owner@example.test' },
    },
  }),
  usePatchTask: () => ({ mutate: state.patch }),
  useTask: () => ({
    data: {
      subtasks: [
        {
          key: 'child',
          title: 'Child task',
          status: 'done',
          project: { key: 'ONE' },
          assignee: null,
          taskTypes: [],
        },
      ],
    },
  }),
}));
const task = {
  key: 'parent',
  title: 'Parent task',
  reference: 'T-1',
  seq: 1,
  status: 'not_started',
  project: { key: 'ONE', name: 'One' },
  assignee: null,
  taskTypes: [],
  subtaskCount: 1,
  completedSubtaskCount: 1,
  subtasks: [{ key: 'child', title: 'Child task', status: 'done' }],
  canEdit: true,
} as unknown as TaskDetail;
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  state.viewMode = 'list';
  state.view = 'all';
  state.needsMe = false;
  state.create.mockResolvedValue({});
  state.save.mockResolvedValue({});
  state.reorder.mockResolvedValue({});
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
async function render(element: ReactElement) {
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
        element,
      ),
    ),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}
function fill(label: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);
  if (!input) throw new Error(`Missing ${label}`);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return input;
}
it('expands and collapses children with a completed/total badge', async () => {
  await render(
    createElement(TaskRow, {
      task,
      canEdit: true,
      hideProject: true,
      isFocused: false,
      isOpen: false,
      onOpen: vi.fn(),
    }),
  );
  const badge = container.querySelector<HTMLButtonElement>('.subtask-pill');
  expect(badge?.textContent).toContain('1/1');
  act(() => badge?.click());
  expect(container.textContent).toContain('Child task');
  expect(badge?.getAttribute('aria-expanded')).toBe('true');
  act(() => badge?.click());
  expect(container.textContent).not.toContain('Child task');
});
it('adds and completes children and hides mutations for viewers', async () => {
  await render(createElement(Subtasks, { task, onOpen: vi.fn() }));
  const input = fill('New sub-task title', 'Next child');
  await act(async () =>
    input.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(state.create).toHaveBeenCalledWith(
    expect.objectContaining({ title: 'Next child', parentTaskKey: 'parent', projectKey: 'ONE' }),
  );
  act(() => container.querySelector<HTMLInputElement>('[type=checkbox]')?.click());
  expect(state.patch).toHaveBeenCalledWith(
    { key: 'child', patch: { status: 'not_started' } },
    expect.any(Object),
  );
  await render(createElement(Subtasks, { task: { ...task, canEdit: false }, onOpen: vi.fn() }));
  expect(container.querySelector('[aria-label="New sub-task title"]')).toBeNull();
  expect(container.querySelector<HTMLInputElement>('[type=checkbox]')?.disabled).toBe(true);
});
it('adds sections and tasks inline and allows native collapse', async () => {
  await render(
    createElement(ProjectTaskSections, {
      project: 'ONE',
      tasks: [task],
      canEdit: true,
      sort: 'manual',
      openKey: undefined,
      onOpen: vi.fn(),
    }),
  );
  const input = fill('New section name', 'Delivery');
  await act(async () =>
    input.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(state.save).toHaveBeenCalledWith('ONE', null, { name: 'Delivery' });
  const title = fill('New task in Planning', 'Section task');
  await act(async () =>
    title.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(state.create).toHaveBeenCalledWith(
    expect.objectContaining({ title: 'Section task', sectionKey: 'section' }),
  );
  expect(container.querySelectorAll('.project-section')).toHaveLength(2);
  expect(container.querySelector('[draggable=true]')).not.toBeNull();
});
it('hides section mutations and drag handles for viewers', async () => {
  await render(
    createElement(ProjectTaskSections, {
      project: 'ONE',
      tasks: [task],
      canEdit: false,
      sort: 'manual',
      openKey: undefined,
      onOpen: vi.fn(),
    }),
  );
  expect(container.querySelector('form')).toBeNull();
  expect(container.querySelector('[draggable=true]')).toBeNull();
});

it('supports keyboard ordering and reports a failed move', async () => {
  const second = { ...task, key: 'second', title: 'Second task' };
  state.reorder.mockRejectedValueOnce(new Error('offline'));
  await render(
    createElement(ProjectTaskSections, {
      project: 'ONE',
      tasks: [task, second],
      canEdit: true,
      sort: 'manual',
      openKey: undefined,
      onOpen: vi.fn(),
    }),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Move Second task up"]')?.click(),
  );
  expect(state.reorder).toHaveBeenCalledWith('second', {
    sectionKey: null,
    beforeTaskKey: 'parent',
  });
  expect(container.querySelector('[role=alert]')?.textContent).toContain('Could not reorder');
});

const sharedTask = {
  ...task,
  project: { ...task.project, workspace: { key: 'workspace', name: 'Workspace' } },
  placements: [
    { key: 'ONE', name: 'One', home: true, canEdit: true, section: null, manualSortKey: null },
  ],
};
const projects = [
  { key: 'TWO', name: 'Two', type: 'shared', workspace: { key: 'workspace' }, canEditTasks: true },
] as Project[];
it('resets the add form on cancel and dismisses it with Escape', async () => {
  await render(createElement(TaskPlacements, { task: sharedTask, projects }));
  const open = () => {
    act(() => container.querySelector<HTMLButtonElement>('.placement-list > button')?.click());
    return container.querySelector('form select') as HTMLSelectElement;
  };
  const select = open();
  expect(select).toBe(document.activeElement);
  act(() => {
    select.value = 'TWO';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  act(() => container.querySelector<HTMLButtonElement>('form button[type="button"]')?.click());
  const fresh = open();
  expect.soft(fresh.value).toBe('');
  act(() =>
    fresh.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    ),
  );
  expect(container.querySelector('form')).toBeNull();
});
it('warns before a bulk home change removes grants', async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  await render(
    createElement(BulkActionBar, {
      tasks: [sharedTask],
      projects,
      onClear: vi.fn(),
      onUpdated: vi.fn(),
    }),
  );
  const move = container.querySelector(
    '[aria-label="Move selected tasks to project"]',
  ) as HTMLSelectElement;
  act(() => {
    move.value = 'TWO';
    move.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/projects.*participants/i));
});

it('blocks bulk changes that need edit rights in the home project', async () => {
  await render(
    createElement(BulkActionBar, {
      tasks: [
        { ...sharedTask, placements: sharedTask.placements.map((p) => ({ ...p, canEdit: false })) },
      ],
      projects,
      sprints: [{ key: 'S1', name: 'Sprint 1', state: 'planned' }] as Sprint[],
      epics: [sharedTask],
      onClear: vi.fn(),
      onUpdated: vi.fn(),
    }),
  );
  const disabled = (label: string) =>
    container.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)?.disabled;
  for (const label of [
    'Move selected tasks to project',
    'Set issue type for selected tasks',
    'Move selected tasks to sprint',
    'Assign selected tasks to epic',
  ])
    expect.soft(disabled(label), label).toBe(true);
  expect(disabled('Set priority for selected tasks')).toBe(false);
});

it('uses placement edit rights in selection and calendar', async () => {
  state.pageTasks = [
    {
      ...sharedTask,
      dueDate: '2001-01-01',
      placements: sharedTask.placements.map((p) => ({ ...p, home: false })),
    },
  ];
  await render(createElement(TasksPage));
  const checkbox = container.querySelector<HTMLInputElement>('[aria-label="Select Parent task"]');
  expect(checkbox).toBeTruthy();
  act(() => checkbox?.click());
  expect.soft(checkbox?.checked).toBe(true);
  state.viewMode = 'calendar';
  await render(createElement(TasksPage));
  expect(container.querySelector<HTMLButtonElement>('.calendar-card')?.draggable).toBe(true);
});

it('toggles Needs Me for the current user, with legacy labels and portable tags', async () => {
  state.view = 'mine';
  const mine = { ...sharedTask, assignee: { name: 'Owner', email: 'OWNER@example.test' } };
  state.pageTasks = [
    mine,
    { ...mine, key: 'blocked', title: 'Actionable', status: 'blocked' },
    { ...mine, key: 'parked', title: 'Parked', status: 'backlog' },
    { ...mine, key: 'closed', title: 'Closed', status: 'done' },
    { ...mine, key: 'cancelled', title: 'Cancelled item', status: 'cancelled' },
    { ...mine, key: 'tag', title: 'Portable hold', tags: ['Waiting-Hold'] },
    {
      ...mine,
      key: 'label',
      title: 'Labeled context',
      labels: [{ id: 1, slug: 'agent-context', name: 'Context', color: null }],
    },
    {
      ...mine,
      key: 'name',
      title: 'Parking label',
      labels: [{ id: 2, name: 'parking-lot', color: null }],
    },
    { ...mine, key: 'other', title: 'Another owner', assignee: null },
  ];
  const toggle = () =>
    [...container.querySelectorAll('button')].find((button) => button.textContent === 'Needs Me');
  await render(createElement(TasksPage));
  expect(container.textContent).toContain('Parked');
  act(() => toggle()?.click());
  expect(state.updateSearch).toHaveBeenCalledWith({ needsMe: 'yes' });
  state.needsMe = true;
  await render(createElement(TasksPage));
  expect(toggle()?.getAttribute('aria-pressed')).toBe('true');
  expect(container.textContent).toContain('Parent task');
  expect(container.textContent).toContain('Actionable');
  for (const hidden of state.pageTasks.slice(2))
    expect(container.textContent).not.toContain(hidden.title);
  act(() => toggle()?.click());
  expect(state.updateSearch).toHaveBeenLastCalledWith({ needsMe: undefined });
});
