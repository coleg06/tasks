// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskSummary } from '../../web/src/api/types';
import { BrandMark } from '../../web/src/shell/BrandMark';
import { TaskCalendar } from '../../web/src/tasks/TaskCalendar';
import { TaskRow } from '../../web/src/tasks/TaskRow';
import { dueTone, formatDue, isoDateOffset } from '../../web/src/ui/fields';

const patchState = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
}));

vi.mock('../../web/src/api/queries', () => ({
  usePatchTask: () => patchState,
  useBootstrap: () => ({ data: { user: { timezone: 'UTC' } } }),
}));

function sampleTask(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    key: 'TASK-9',
    reference: 'T-9',
    seq: 9,
    title: 'Prepare release checklist',
    description: '',
    status: 'in_progress',
    priority: 'medium',
    effort: null,
    dueDate: isoDateOffset(0),
    completedAt: null,
    assignee: { name: 'Alex Admin', email: 'admin@example.org' },
    creator: { name: 'Alex Admin', email: 'admin@example.org', photoUrl: null },
    taskTypes: [],
    attachments: [],
    project: {
      key: 'OPS',
      name: 'Operations',
      workspace: { key: 'EX', name: 'Example Organization' },
    },
    createdAt: '2026-08-16T00:00:00Z',
    updatedAt: '2026-08-17T00:00:00Z',
    version: 1,
    ...overrides,
  };
}

describe('due date formatting and tones', () => {
  const anchor = new Date('2026-09-15T12:00:00Z');

  it('formats Today, Tomorrow, and Yesterday relatively', () => {
    expect(formatDue('2026-09-15', anchor)).toBe('Today');
    expect(formatDue('2026-09-16', anchor)).toBe('Tomorrow');
    expect(formatDue('2026-09-14', anchor)).toBe('Yesterday');
    expect(formatDue('2026-09-20', anchor)).toContain('20');
  });

  it('classifies due tones and clears them for completed tasks', () => {
    expect(dueTone('2026-09-14', 'in_progress', anchor)).toBe('overdue');
    expect(dueTone('2026-09-15', 'in_progress', anchor)).toBe('today');
    expect(dueTone('2026-09-16', 'in_progress', anchor)).toBe('tomorrow');
    expect(dueTone('2026-09-22', 'in_progress', anchor)).toBe('upcoming');
    expect(dueTone('2026-09-14', 'done', anchor)).toBeNull();
    expect(dueTone('2026-09-14', 'cancelled', anchor)).toBeNull();
  });
});

describe('TaskRow inline controls and layout', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    patchState.mutate.mockReset();
    patchState.isPending = false;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('renders an interactive priority picker for editable tasks and highlights today due tone', () => {
    act(() => {
      root.render(
        createElement(TaskRow, {
          canEdit: true,
          isFocused: false,
          isOpen: false,
          onOpen: vi.fn(),
          task: sampleTask({ dueDate: isoDateOffset(0) }),
        }),
      );
    });

    const priorityTrigger = container.querySelector<HTMLButtonElement>(
      '.task-row-priority button.property-value',
    );
    expect(priorityTrigger).not.toBeNull();
    expect(priorityTrigger?.getAttribute('aria-label')).toContain('Medium priority');
    expect(container.querySelector('.task-row-due.is-today')).not.toBeNull();
    expect(container.querySelector('.task-row-project')?.textContent).toBe('Operations');
  });

  it('renders named colored label chips', () => {
    act(() =>
      root.render(
        createElement(TaskRow, {
          canEdit: false,
          isFocused: false,
          isOpen: false,
          onOpen: vi.fn(),
          task: sampleTask({ labels: [{ id: 1, name: 'Urgent', color: 'red' }] }),
        }),
      ),
    );
    expect(container.querySelector('.label-chip')?.textContent).toBe('Urgent');
    expect((container.querySelector('.label-chip') as HTMLElement).style.color).toBe(
      'rgb(220, 38, 38)',
    );
  });

  it('omits the redundant project column when already scoped to a single project', () => {
    act(() => {
      root.render(
        createElement(TaskRow, {
          canEdit: false,
          hideProject: true,
          isFocused: false,
          isOpen: false,
          onOpen: vi.fn(),
          task: sampleTask(),
        }),
      );
    });

    expect(container.querySelector('.task-row.is-project-hidden')).not.toBeNull();
    expect(container.querySelector('.task-row-project')).toBeNull();
    expect(container.querySelector('.task-row-priority button.property-value')).toBeNull();
  });
});

it('selects a task with an accessible checkbox and preserves Shift-click', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const onSelect = vi.fn();
  act(() =>
    root.render(
      createElement(TaskRow, {
        task: sampleTask(),
        canEdit: true,
        isFocused: false,
        isOpen: false,
        onOpen: vi.fn(),
        selected: true,
        onSelect,
      }),
    ),
  );
  const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
  expect(checkbox?.checked).toBe(true);
  expect(checkbox?.getAttribute('aria-label')).toContain('Select Prepare release checklist');
  act(() => checkbox?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })));
  expect(onSelect).toHaveBeenCalledWith(true);
  act(() => root.unmount());
});

it('renders the tenant-neutral BrandMark SVG in compact and large sizes', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  act(() => root.render(createElement(BrandMark, { size: 'lg' })));
  const svg = host.querySelector('svg.brand-mark.is-lg');
  expect(svg).not.toBeNull();
  expect(svg?.getAttribute('width')).toBe('40');
  expect(svg?.getAttribute('aria-hidden')).toBe('true');
  act(() => root.unmount());
});

it('steps the 7-day task calendar by one week on previous/next controls', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  act(() =>
    root.render(
      createElement(TaskCalendar, {
        tasks: [],
        canEdit: () => true,
        onOpen: vi.fn(),
        onReschedule: vi.fn(),
        onCreate: vi.fn(),
      }),
    ),
  );
  const input = host.querySelector<HTMLInputElement>('input[type="date"]');
  const initialStart = input?.value ?? '';
  const nextWeek = host.querySelector<HTMLButtonElement>('button[aria-label="Next week"]');
  const prevWeek = host.querySelector<HTMLButtonElement>('button[aria-label="Previous week"]');
  expect(nextWeek).not.toBeNull();
  expect(prevWeek).not.toBeNull();
  act(() => nextWeek?.click());
  const afterNext = input?.value ?? '';
  const deltaDays = Math.round(
    (new Date(`${afterNext}T12:00:00Z`).getTime() -
      new Date(`${initialStart}T12:00:00Z`).getTime()) /
      86_400_000,
  );
  expect(deltaDays).toBe(7);
  act(() => prevWeek?.click());
  expect(input?.value).toBe(initialStart);
  act(() => root.unmount());
});
