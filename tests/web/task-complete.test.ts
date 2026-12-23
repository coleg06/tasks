// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskDetail } from '../../web/src/tasks/TaskDetail';

vi.mock('../../web/src/api/customization', () => ({ useLabels: () => ({ data: [] }) }));

const state = vi.hoisted(() => ({
  placed: false,
  canEdit: true,
  description: '- [ ] Ship **feature**',
  status: 'in_progress',
  pending: false,
  error: false,
  mutate: vi.fn(),
  onClose: vi.fn(),
}));
vi.mock('../../web/src/api/queries', () => ({
  useArchiveTask: () => ({}),
  useBootstrap: () => ({ data: { permissions: ['tasks.comment'] } }),
  useTask: () => ({
    data: {
      key: 'TASK-1',
      reference: 'T-1',
      title: 'Example',
      description: state.description,
      creator: { name: 'Example', email: 'user@example.test', photoUrl: null },
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      status: state.status,
      canEdit: state.canEdit,
      ...(state.placed
        ? { placements: [{ key: 'EX', name: 'Board', home: false, canEdit: true }] }
        : {}),
      canComment: true,
      participantOnly: !state.canEdit,
      participants: [{ id: 2, name: 'Requester', email: 'requester@example.test', active: 1 }],

      priority: null,
      effort: null,
      assignee: null,
      dueDate: null,
      taskTypes: [],
      attachments: [],
      comments: [],
      activity: [],
      project: { key: 'EX', name: 'Example', workspace: { key: 'EX', name: 'Example' } },
    },
  }),
  useProjects: () => ({ data: [] }),
  useSprints: () => ({ data: undefined }),
  useTasks: () => ({ data: [] }),
  useCreateTask: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useAssignees: () => ({ data: [{ name: 'Alice', email: 'alice@example.test' }] }),
  usePatchTask: () => ({ mutate: state.mutate, isPending: state.pending, isError: state.error }),
  useCreateComment: () => ({}),
  useDeleteComment: () => ({}),
}));

describe('task header Complete action', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Object.assign(state, {
      placed: false,
      canEdit: true,
      status: 'in_progress',
      pending: false,
      error: false,
    });
    state.mutate.mockReset();
    state.onClose.mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });
  function render() {
    act(() =>
      root.render(
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(TaskDetail, { taskKey: 'TASK-1', onClose: state.onClose }),
        ),
      ),
    );
    return document.querySelector<HTMLButtonElement>('.detail-topbar .button-primary');
  }
  it('allows completion but hides archive for a placement editor', () => {
    state.placed = true;
    expect(render()?.textContent).toBe('Complete');
    expect(document.querySelector('[aria-label="Archive task"]')).toBeNull();
  });
  it('appears immediately before Close and sets the existing done status', () => {
    const button = render();
    if (!button) throw new Error('Complete button missing');
    expect(button.textContent).toBe('Complete');
    expect(button.nextElementSibling?.getAttribute('aria-label')).toBe('Close');
    act(() => button.click());
    expect(state.mutate).toHaveBeenCalledExactlyOnceWith({
      key: 'TASK-1',
      patch: { status: 'done' },
    });
  });
  it('dismisses mention suggestions before allowing Escape to close the task dialog', () => {
    render();
    const input = document.querySelector<HTMLTextAreaElement>('[aria-label="Add a comment"]');
    if (!input) throw new Error('Comment input missing');
    act(() => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        input,
        '@',
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.querySelector('[role=listbox]')?.textContent).toContain('Requester');
    expect(
      document.querySelector('[aria-label="Remove requester@example.test from participants"]'),
    ).not.toBeNull();
    act(() =>
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      ),
    );
    expect(state.onClose).not.toHaveBeenCalled();
    expect(document.querySelector('[role=listbox]')).toBeNull();
    act(() =>
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      ),
    );
    expect(state.onClose).toHaveBeenCalledOnce();
  });
  it('renders description Markdown and saves a clicked checklist without opening the editor', () => {
    render();
    expect(document.querySelector('.markdown strong')?.textContent).toBe('feature');
    const checkbox = document.querySelector<HTMLInputElement>('.markdown input');
    if (!checkbox) throw new Error('Checklist missing');
    act(() => checkbox.click());
    expect(state.mutate).toHaveBeenCalledWith({
      key: 'TASK-1',
      patch: { description: '- [x] Ship **feature**' },
    });
    expect(document.querySelector('textarea[aria-label="Description"]')).toBeNull();
  });
  it('keeps description checklists disabled for readers and pending saves', () => {
    state.canEdit = false;
    render();
    expect(document.querySelector<HTMLInputElement>('.markdown input')?.disabled).toBe(true);
    state.canEdit = true;
    state.pending = true;
    render();
    expect(document.querySelector<HTMLInputElement>('.markdown input')?.disabled).toBe(true);
  });
  it('shows the conversation without participant management or attachments to a participant', () => {
    state.canEdit = false;
    render();
    expect(document.querySelector('.task-participant')?.textContent).toContain('Requester');
    expect(document.querySelector('[aria-label="Add a comment"]')).not.toBeNull();
    expect(document.querySelector('.detail-body')?.textContent).not.toMatch(
      /Add participant|Attachments/,
    );
    expect(
      document.querySelector('[aria-label="Remove requester@example.test from participants"]'),
    ).toBeNull();
  });
  it('queries workspace participants only after two trimmed search characters', () => {
    const fetch = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetch);
    render();
    const add = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === 'Add participant',
    );
    if (!add) throw new Error('Add participant missing');
    act(() => add.click());
    const input = document.querySelector<HTMLInputElement>('.participant-search');
    if (!input) throw new Error('Participant search missing');
    const type = (text: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          input,
          text,
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    type(' a ');
    expect(fetch).not.toHaveBeenCalledWith(
      expect.stringContaining('participant-candidates'),
      expect.anything(),
    );
    type(' a+ ');
    expect(fetch).toHaveBeenCalledWith(
      '/api/tasks/TASK-1/participant-candidates?q=a%2B',
      expect.anything(),
    );
  });
  it('respects edit permissions', () => {
    state.canEdit = false;
    expect(render()).toBeNull();
  });
  it('prevents duplicate updates while saving and for completed tasks', () => {
    state.pending = true;
    expect(render()?.disabled).toBe(true);
    state.pending = false;
    state.status = 'done';
    expect(render()?.disabled).toBe(true);
    expect(render()?.textContent).toBe('Completed');
  });
  it('shows failed saves and permits retry', () => {
    state.error = true;
    expect(render()?.disabled).toBe(false);
    expect(document.querySelector('.detail-saved')?.textContent).toContain('Could not save');
  });
});
