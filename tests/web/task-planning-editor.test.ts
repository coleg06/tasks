// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskDetail } from '../../web/src/api/types';
import { TaskPlanningEditor } from '../../web/src/tasks/TaskPlanningEditor';
import { TaskRow } from '../../web/src/tasks/TaskRow';

const mutate = vi.hoisted(() => vi.fn());
vi.mock('../../web/src/api/queries', () => ({
  useBootstrap: () => ({ data: { user: { timezone: 'Pacific/Auckland' } } }),
  usePatchTask: () => ({ mutate, isPending: false, isError: false, isSuccess: false }),
}));
const initial: TaskDetail = {
  key: 'TASK-1',
  reference: 'T-1',
  seq: 1,
  title: 'Plan',
  description: '',
  status: 'not_started',
  priority: null,
  effort: null,
  dueDate: '2027-03-14',
  dueTime: '09:00',
  dueTimezone: 'America/New_York',
  durationMinutes: 30,
  deadlineDate: '2027-03-15',
  version: 1,
  canEdit: true,
  assignee: null,
  taskTypes: [],
  completedAt: null,
  creator: { name: 'Example', email: 'example@example.org', photoUrl: null },
  attachments: [],
  createdAt: '2027-01-01T00:00:00Z',
  updatedAt: '2027-01-01T00:00:00Z',
  comments: [],
  activity: [],
  canComment: false,
  project: { key: 'test', name: 'Example project', workspace: { key: 'example', name: 'Example' } },
};

describe('planning editor and row', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    mutate.mockClear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });
  const render = async (task: TaskDetail) => {
    await act(async () => {
      root.render(createElement(TaskPlanningEditor, { task }));
    });
  };
  async function change(type: string, value: string) {
    const input = container.querySelector(`input[type="${type}"]`) as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  async function save() {
    await act(async () => {
      container
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  }

  it('retains unsaved fields across unrelated versions and sends only edited fields', async () => {
    await render(initial);
    await change('number', '45');
    await render({
      ...initial,
      title: 'Renamed elsewhere',
      version: 2,
      dueDate: '2027-03-20',
      deadlineDate: '2027-03-25',
    });
    expect((container.querySelector('input[type="number"]') as HTMLInputElement).value).toBe('45');
    expect((container.querySelector('input[type="date"]') as HTMLInputElement).value).toBe(
      '2027-03-25',
    );
    expect(container.textContent).toContain('Unsaved planning changes.');
    await save();
    expect(mutate).toHaveBeenCalledWith(
      { key: initial.key, patch: { durationMinutes: 45 }, expected: { version: 1 } },
      expect.any(Object),
    );
    expect(container.textContent).toContain('does not change those views or send reminders');
  });

  it('pins the initial revision through same-field refetches instead of adopting the latest version', async () => {
    await render({ ...initial, revision: 'r1' });
    await change('number', '45');
    await render({ ...initial, version: 2, revision: 'r2', durationMinutes: 60 });
    await save();
    expect(mutate).toHaveBeenCalledWith(
      {
        key: initial.key,
        patch: { durationMinutes: 45 },
        expected: { version: 1, revision: 'r1' },
      },
      expect.any(Object),
    );
    expect((container.querySelector('input[type="number"]') as HTMLInputElement).value).toBe('45');
  });

  it('preserves unsaved time after a remote date clear and allows clearing it', async () => {
    await render(initial);
    await change('time', '10:30');
    await render({ ...initial, dueDate: null, dueTime: null, dueTimezone: null, version: 2 });
    expect((container.querySelector('input[type="time"]') as HTMLInputElement).value).toBe('10:30');
    expect((container.querySelector('button') as HTMLButtonElement).disabled).toBe(true);
    expect((container.querySelector('input[type="time"]') as HTMLInputElement).disabled).toBe(
      false,
    );
    await change('time', '');
    await change('number', '60');
    await save();
    expect(mutate).toHaveBeenCalledWith(
      { key: initial.key, patch: { durationMinutes: 60 }, expected: { version: 2 } },
      expect.any(Object),
    );
  });

  it('defaults new times to the account timezone without sending a stale date', async () => {
    await render({ ...initial, dueTime: null, dueTimezone: null });
    await change('time', '10:30');
    await save();
    expect(mutate).toHaveBeenCalledWith(
      {
        key: initial.key,
        patch: { dueTime: '10:30', dueTimezone: 'Pacific/Auckland' },
        expected: { version: 1 },
      },
      expect.any(Object),
    );
  });

  it('shows scheduled time and describes the distinct planning deadline', async () => {
    await act(async () => {
      root.render(
        createElement(TaskRow, {
          task: initial,
          canEdit: false,
          isFocused: false,
          isOpen: false,
          onOpen: vi.fn(),
        }),
      );
    });
    expect(container.querySelector('.task-row-time')?.textContent).toBe('09:00');
    expect(container.querySelector('.task-row-time')?.getAttribute('title')).toBe(
      '09:00 (America/New_York)',
    );
    expect(container.querySelector('.task-row-due')?.getAttribute('data-hint-label')).toContain(
      'Scheduled',
    );
    expect(
      container.querySelector('.task-row-due')?.getAttribute('data-hint-description'),
    ).toContain('Deadline: 2027-03-15');
    expect(
      container.querySelector('.task-row-due')?.getAttribute('data-hint-description'),
    ).not.toContain('Task deadline');
  });
});
