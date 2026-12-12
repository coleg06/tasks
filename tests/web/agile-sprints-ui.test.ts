// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, Sprint, TaskSummary } from '../../web/src/api/types';
import { validateSearch } from '../../web/src/search-params';
import { ActiveSprintBoard } from '../../web/src/tasks/ActiveSprintBoard';
import { filterTasks } from '../../web/src/tasks/filters';
import { SprintBacklogView } from '../../web/src/tasks/SprintBacklogView';

function sampleProject(overrides: Partial<Project> = {}): Project {
  return {
    key: 'ENG',
    name: 'Engineering',
    description: 'Core engineering',
    visibility: 'workspace',
    type: 'shared',
    workspace: { key: 'default', name: 'Team' },
    role: 'owner',
    canCreateTask: true,
    canEditTasks: true,
    issuePrefix: 'ENG',
    issueCounter: 3,
    defaultView: 'planning',
    sprintsEnabled: true,
    ...overrides,
  };
}

function sampleSprint(overrides: Partial<Sprint> = {}): Sprint {
  return {
    key: 'sprint-1',
    projectKey: 'ENG',
    number: 1,
    name: 'ENG Sprint 1',
    goal: 'Ship sprint planning',
    state: 'active',
    startDate: '2026-12-11',
    endDate: '2026-12-25',
    startedAt: '2026-12-11T10:00:00Z',
    completedAt: null,
    sortKey: 'a0',
    issueCount: 2,
    completedIssueCount: 1,
    totalPoints: 8,
    completedPoints: 5,
    createdAt: '2026-12-10T10:00:00Z',
    updatedAt: '2026-12-11T10:00:00Z',
    ...overrides,
  };
}

function sampleTask(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    key: 'TASK-1',
    reference: 'T-1',
    issueKey: 'ENG-1',
    issueType: 'story',
    storyPoints: 5,
    seq: 1,
    title: 'Implement sprint board',
    description: '',
    status: 'in_progress',
    priority: 'high',
    effort: null,
    dueDate: null,
    completedAt: null,
    assignee: { name: 'Alex Admin', email: 'admin@example.org' },
    creator: { name: 'Alex Admin', email: 'admin@example.org', photoUrl: null },
    taskTypes: [],
    attachments: [],
    project: { key: 'ENG', name: 'Engineering', workspace: { key: 'default', name: 'Team' } },
    sprint: {
      key: 'sprint-1',
      name: 'ENG Sprint 1',
      state: 'active',
      startDate: '2026-12-11',
      endDate: '2026-12-25',
    },
    epic: null,
    createdAt: '2026-12-10T10:00:00Z',
    updatedAt: '2026-12-11T10:00:00Z',
    version: 1,
    ...overrides,
  };
}

async function settle(until: () => boolean) {
  for (let pass = 0; pass < 40; pass += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    if (until()) return;
  }
  throw new Error(`Timed out settling DOM: ${document.body.textContent?.slice(0, 400)}`);
}

describe('Agile search params, filtering, and sprint/backlog UI', () => {
  let container: HTMLElement;
  let root: Root | undefined;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('preserves planning and sprint layout search params alongside agile filters while omitting default list', () => {
    expect(validateSearch({ layout: 'list', sprint: 'active', issueType: 'bug' })).toEqual({
      view: 'open',
      sprint: 'active',
      issueType: 'bug',
    });
    expect(validateSearch({ layout: 'planning', epic: 'TASK-EPIC' })).toMatchObject({
      layout: 'planning',
      epic: 'TASK-EPIC',
    });
    expect(validateSearch({ layout: 'sprint' })).toMatchObject({ layout: 'sprint' });
  });

  it('filters tasks by issueType, sprint, and epic', () => {
    const tasks = [
      sampleTask({
        key: 'TASK-BUG',
        issueType: 'bug',
        epic: { key: 'TASK-EP', reference: 'T-9', issueKey: 'ENG-9', title: 'Reliability' },
      }),
      sampleTask({
        key: 'TASK-BACKLOG',
        issueType: 'task',
        sprint: null,
        epic: null,
      }),
    ];
    expect(filterTasks(tasks, { issueType: 'bug' }, undefined).map((t) => t.key)).toEqual([
      'TASK-BUG',
    ]);
    expect(filterTasks(tasks, { sprint: 'none' }, undefined).map((t) => t.key)).toEqual([
      'TASK-BACKLOG',
    ]);
    expect(filterTasks(tasks, { sprint: 'active' }, undefined).map((t) => t.key)).toEqual([
      'TASK-BUG',
    ]);
    expect(filterTasks(tasks, { epic: 'TASK-EP' }, undefined).map((t) => t.key)).toEqual([
      'TASK-BUG',
    ]);
  });

  it('renders SprintBacklogView with epics, active/planned sprints, backlog, and completed history', async () => {
    const active = sampleSprint();
    const planned = sampleSprint({
      key: 'sprint-2',
      number: 2,
      name: 'ENG Sprint 2',
      state: 'planned',
      goal: 'Follow-up work',
      startDate: null,
      endDate: null,
      issueCount: 0,
      completedIssueCount: 0,
      totalPoints: 0,
      completedPoints: 0,
    });
    const completed = sampleSprint({
      key: 'sprint-0',
      number: 0,
      name: 'ENG Sprint 0',
      state: 'completed',
      snapshot: {
        completedIssueCount: 4,
        completedPoints: 13,
        rolledOverIssueCount: 1,
        rolledOverPoints: 3,
      },
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/sprints')) {
        return Response.json({
          projectKey: 'ENG',
          sprintsEnabled: true,
          sprints: [active, planned, completed],
        });
      }
      return Response.json({ backlogRank: 'a0', sprintKey: 'sprint-2', version: 2 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tasks = [
      sampleTask({
        key: 'TASK-EPIC',
        issueKey: 'ENG-1',
        issueType: 'epic',
        title: 'Q4 Platform Epic',
        sprint: null,
        storyPoints: null,
      }),
      sampleTask({
        key: 'TASK-ACTIVE',
        issueKey: 'ENG-2',
        title: 'Active sprint story',
        epic: { key: 'TASK-EPIC', reference: 'T-1', issueKey: 'ENG-1', title: 'Q4 Platform Epic' },
      }),
      sampleTask({
        key: 'TASK-BACKLOG',
        issueKey: 'ENG-3',
        title: 'Backlog bug fix',
        issueType: 'bug',
        storyPoints: 3,
        sprint: null,
      }),
    ];

    root = createRoot(container);
    act(() => {
      root?.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(SprintBacklogView, {
            project: sampleProject(),
            tasks,
            canEdit: true,
            canConfigureProject: true,
            today: '2026-12-11',
            selectedEpic: undefined,
            onSelectEpic: vi.fn(),
            onOpenTask: vi.fn(),
            onOpenBoard: vi.fn(),
            onAddIssue: vi.fn(),
          }),
        ),
      );
    });

    await settle(() => container.textContent?.includes('ENG Sprint 1') ?? false);
    expect(container.textContent).toContain('Q4 Platform Epic');
    expect(container.textContent).toContain('Active sprint story');
    expect(container.textContent).toContain('Backlog bug fix');
    expect(container.textContent).toContain('ENG Sprint 2');
    expect(container.textContent).toContain('Completed sprints (1)');

    // Move backlog issue into ENG Sprint 2 via accessible select.
    const select = container.querySelector(
      'select[aria-label="Sprint for Backlog bug fix"]',
    ) as HTMLSelectElement | null;
    expect(select).not.toBeNull();
    await act(async () => {
      if (select) {
        select.value = 'sprint-2';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/tasks/TASK-BACKLOG/reorder',
      expect.objectContaining({ method: 'POST' }),
    );

    // Deleting a planned sprint requires confirmation modal first (no instant DELETE).
    const deleteBtn = container.querySelector(
      'button[aria-label="Delete ENG Sprint 2"]',
    ) as HTMLButtonElement | null;
    expect(deleteBtn).not.toBeNull();
    await act(async () => {
      deleteBtn?.click();
    });
    expect(document.body.textContent).toContain('Delete planned sprint?');
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/projects/ENG/sprints/sprint-2',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('renders ActiveSprintBoard with progress banner, issue metadata, and column story point totals', async () => {
    const active = sampleSprint();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          projectKey: 'ENG',
          sprintsEnabled: true,
          sprints: [active],
        }),
      ),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tasks = [
      sampleTask({
        key: 'TASK-A',
        issueKey: 'ENG-10',
        title: 'Build API',
        status: 'in_progress',
        storyPoints: 5,
      }),
      sampleTask({
        key: 'TASK-B',
        issueKey: 'ENG-11',
        title: 'Ship tests',
        status: 'done',
        storyPoints: 3,
      }),
    ];

    root = createRoot(container);
    act(() => {
      root?.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(ActiveSprintBoard, {
            project: sampleProject(),
            tasks,
            projects: [sampleProject()],
            assignees: [],
            calendar: { now: new Date('2026-12-11T12:00:00Z'), timezone: 'UTC' },
            today: '2026-12-11',
            canEdit: () => true,
            onOpenTask: vi.fn(),
            onOpenPlanning: vi.fn(),
            onAddIssue: vi.fn(),
          }),
        ),
      );
    });

    await settle(() => container.textContent?.includes('ENG Sprint 1') ?? false);
    expect(container.textContent).toContain('Ship sprint planning');
    expect(container.textContent).toContain('14d remaining');
    expect(container.textContent).toContain('ENG-10');
    expect(container.textContent).toContain('5 pts');
    expect(container.textContent).toContain('Complete sprint');
  });
});
