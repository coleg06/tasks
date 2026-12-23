// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../web/src/api/client';
import type { TaskPatch, TaskSummary } from '../../web/src/api/types';
import { groupTasks } from '../../web/src/tasks/grouping';
import { TaskBoard } from '../../web/src/tasks/TaskBoard';

const state = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false, isError: false }));
vi.mock('../../web/src/api/queries', () => ({ usePatchTask: () => state }));
const task = {
  key: 'one',
  title: 'A task',
  status: 'not_started',
  priority: 'high',
  dueDate: '2026-11-04',
  assignee: { name: 'Alex', email: 'alex@example.test' },
  project: { key: 'P', name: 'Project', workspace: { key: 'W', name: 'Workspace' } },
} as TaskSummary;
describe('TaskBoard', () => {
  let root: Root;
  let container: HTMLDivElement;
  const onAdd = vi.fn();
  const onOpen = vi.fn();
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    root = createRoot(container);
    state.mutate.mockReset();
    state.isPending = false;
    state.isError = false;
    onAdd.mockReset();
    onOpen.mockReset();
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  function render(canEdit = true, canMove = true, patch?: TaskPatch) {
    const groups = groupTasks([task], 'status');
    if (patch) groups.push({ key: 'destination', label: 'Destination', tasks: [], patch });
    act(() =>
      root.render(
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(TaskBoard, {
            groups,
            canEdit: () => canEdit,
            canCreate: () => canEdit,
            canMoveTo: () => canMove,
            hideProject: false,
            onAdd,
            onOpen,
          }),
        ),
      ),
    );
  }
  function dragDrop(destination = 'Done') {
    const data = new Map<string, string>();
    const dataTransfer = {
      getData: (type: string) => data.get(type) ?? '',
      setData: (type: string, value: string) => data.set(type, value),
    };
    const card = container.querySelector('.board-card');
    const column = container.querySelector(`[aria-label="${destination}"]`);
    if (!card || !column) throw new Error('Missing card or column');
    for (const [target, type] of [
      [card, 'dragstart'],
      [column, 'dragover'],
      [column, 'drop'],
    ] as const) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
      act(() => target.dispatchEvent(event));
    }
  }
  it('renders profile columns, metadata, open, complete and prefilled add actions', () => {
    render();
    expect(container.textContent).toContain('A task');
    expect(container.textContent).toContain('Project');
    expect(container.querySelector('.board-card')?.getAttribute('draggable')).toBe('true');
    act(() => container.querySelector<HTMLButtonElement>('.board-card-title')?.click());
    expect(onOpen).toHaveBeenCalledWith('one');
    act(() => container.querySelector<HTMLButtonElement>('.board-card-actions button')?.click());
    expect(state.mutate).toHaveBeenCalledWith({ key: 'one', patch: { status: 'done' } });
    act(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="Done"] .board-add')?.click(),
    );
    expect(onAdd).toHaveBeenCalledWith({ status: 'done' });
  });
  it('moves a project card through the placement API without changing its home', async () => {
    const change = vi.spyOn(api, 'changePlacement').mockResolvedValue({ version: 2 });
    try {
      const groups = [
        { key: '', label: 'Unsectioned', tasks: [task], patch: {} },
        { key: 'next', label: 'Next', tasks: [], patch: { sectionKey: 'next' } },
      ];
      act(() =>
        root.render(
          createElement(
            QueryClientProvider,
            { client: new QueryClient() },
            createElement(TaskBoard, {
              groups,
              canEdit: () => true,
              canCreate: () => true,
              canMoveTo: () => true,
              hideProject: true,
              sectionProject: 'BOARD',
              manual: true,
              onAdd,
              onOpen,
            }),
          ),
        ),
      );
      dragDrop('Next');
      await act(async () => {
        await Promise.resolve();
      });
      expect(change).toHaveBeenCalledWith(task, {
        action: 'move',
        projectKey: 'BOARD',
        sectionKey: 'next',
      });
      expect(state.mutate).not.toHaveBeenCalled();
    } finally {
      change.mockRestore();
    }
  });
  it('patches a dropped task and offers the same move by select', () => {
    render();
    dragDrop();
    expect(state.mutate).toHaveBeenCalledWith({
      key: 'one',
      patch: { status: 'done' },
      optimistic: {},
    });
    state.mutate.mockClear();
    const select = container.querySelector('select');
    if (!select) throw new Error('No move select');
    act(() => {
      select.value = 'done';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(state.mutate).toHaveBeenCalledOnce();
  });
  it('guards source and destination permissions, same-column moves, pending mutations and foreign drops', () => {
    render(false);
    dragDrop();
    expect(state.mutate).not.toHaveBeenCalled();
    expect(container.querySelector('.board-card-actions, .board-add')).toBeNull();
    render(true, false);
    dragDrop();
    expect(state.mutate).not.toHaveBeenCalled();
    render();
    dragDrop('Not started');
    expect(state.mutate).not.toHaveBeenCalled();
    state.isPending = true;
    render();
    dragDrop();
    expect(state.mutate).not.toHaveBeenCalled();
  });
  it.each([
    { priority: 'low' },
    { dueDate: null },
    { projectKey: 'Q' },
    { assigneeEmail: 'new@example.test' },
  ] satisfies TaskPatch[])('supports facet move %o with optimistic display data', (patch) => {
    render(true, true, patch);
    dragDrop('Destination');
    expect(state.mutate).toHaveBeenCalledWith(expect.objectContaining({ key: 'one', patch }));
    if (patch.assigneeEmail)
      expect(state.mutate.mock.calls[0]?.[0].optimistic.assignee.email).toBe(patch.assigneeEmail);
    if (patch.projectKey)
      expect(state.mutate.mock.calls[0]?.[0].optimistic.project.key).toBe(patch.projectKey);
  });
  it('formats board dates using the preferred calendar rather than UTC rollover', () => {
    act(() =>
      root.render(
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(TaskBoard, {
            groups: groupTasks([task], 'status'),
            canEdit: () => true,
            canCreate: () => true,
            canMoveTo: () => true,
            hideProject: false,
            onOpen,
            onAdd,
            calendar: { now: new Date('2026-11-05T01:00:00Z'), timezone: 'America/Los_Angeles' },
          }),
        ),
      ),
    );
    expect(container.querySelector('.board-due.is-today')?.textContent).toBe('Today');
  });
  it('surfaces failed updates', () => {
    state.isError = true;
    render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not move');
  });
});
