// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TaskDetail } from '../../web/src/api/types';
import { ProjectTaskSections } from '../../web/src/tasks/ProjectTaskSections';
import { Subtasks } from '../../web/src/tasks/Subtasks';
import { TaskRow } from '../../web/src/tasks/TaskRow';

const state = vi.hoisted(() => ({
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
vi.mock('../../web/src/api/queries', () => ({
  useBootstrap: () => ({ data: { user: { timezone: 'UTC' } } }),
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
