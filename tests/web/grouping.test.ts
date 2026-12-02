import { describe, expect, it } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import type { TaskSummary } from '../../web/src/api/types';
import { calendarDate, groupTasks, taskViewGroups } from '../../web/src/tasks/grouping';

const task = (patch: Partial<TaskSummary> = {}): TaskSummary =>
  ({
    key: 'one',
    title: 'Example',
    status: 'not_started',
    priority: null,
    dueDate: null,
    assignee: null,
    project: { key: 'P', name: 'Project', workspace: { key: 'W', name: 'Workspace' } },
    ...patch,
  }) as TaskSummary;
const now = new Date(2026, 10, 4, 12); // Wednesday, local time

describe('client task grouping', () => {
  it('retains configured empty workflow columns in profile order and input order within columns', () => {
    const tasks = [task(), task({ key: 'two' })];
    const groups = groupTasks(tasks, 'status');
    expect(groups.map((group) => group.key)).toEqual(tenantProfile.tasks.workflow);
    expect(groups.find((group) => group.key === 'not_started')?.tasks).toEqual(tasks);
    expect(groups.find((group) => group.key === 'done')?.patch).toEqual({ status: 'done' });
  });
  it('groups every priority and preserves legacy null values', () => {
    const groups = groupTasks([task(), task({ priority: 'high', key: 'two' })], 'priority');
    expect(groups.find((group) => group.key === 'high')?.tasks).toHaveLength(1);
    expect(groups.find((group) => group.key === '')?.patch).toEqual({ priority: null });
    expect(groupTasks([task()], 'none')[0]?.tasks).toHaveLength(1);
  });
  it('buckets dates by local calendar and supplies a destination inside each bucket', () => {
    const dates = ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-08', '2026-11-09', null];
    const groups = groupTasks(
      dates.map((dueDate, index) => task({ key: String(index), dueDate })),
      'due',
      { now },
    );
    expect(groups.map((group) => [group.label, group.tasks.length])).toEqual([
      ['Overdue', 1],
      ['Today', 1],
      ['Tomorrow', 1],
      ['This Week', 1],
      ['Later', 1],
      ['No Date', 1],
    ]);
    for (const group of groups) {
      const regrouped = groupTasks([task({ dueDate: group.patch.dueDate ?? null })], 'due', {
        now,
      });
      expect(regrouped.find((row) => row.tasks.length)?.key).toBe(group.key);
    }
  });
  it('keeps tomorrow distinct across week/year boundaries and handles DST calendar days', () => {
    const sunday = new Date(2027, 0, 3, 23);
    const groups = groupTasks([task({ dueDate: '2027-01-04' })], 'due', { now: sunday });
    expect(groups.find((group) => group.tasks.length)?.key).toBe('tomorrow');
    expect(calendarDate(new Date(2026, 11, 31), 1)).toBe('2027-01-01');
    expect(calendarDate(new Date(2026, 2, 8), 1)).toBe('2026-03-09');
  });
  it('groups projects and assignees including unknown loaded identities', () => {
    const rows = [
      task(),
      task({ key: 'two', assignee: { name: 'Alex', email: 'alex@example.test' } }),
    ];
    expect(groupTasks(rows, 'project')[0]).toMatchObject({
      label: 'Project',
      patch: { projectKey: 'P' },
      tasks: rows,
    });
    const groups = groupTasks(rows, 'assignee');
    expect(groups[0]?.patch).toEqual({ assigneeEmail: null });
    expect(groups[1]?.patch).toEqual({ assigneeEmail: 'alex@example.test' });
  });
});

describe('daily agenda with board and list grouping', () => {
  const today = '2026-11-04';
  const rows = [
    task({ key: 'overdue', dueDate: '2026-11-03' }),
    task({ key: 'today', dueDate: today }),
    task({ key: 'tomorrow', dueDate: '2026-11-05' }),
  ];
  it.each(['list', 'board'] as const)(
    'keeps Today calendar buckets and explicit facets in %s layout',
    (layout) => {
      const groups = taskViewGroups(rows.slice(0, 2), 'today', undefined, layout, { today });
      expect(groups.map((group) => [group.label, group.tasks.map((row) => row.key)])).toEqual([
        ['Overdue', ['overdue']],
        ['Due today', ['today']],
      ]);
      expect(groups[1]?.patch).toEqual({ dueDate: today });
      expect(taskViewGroups(rows, 'today', 'status', layout, { today })).toEqual(
        groupTasks(rows, 'status', { today }),
      );
    },
  );
  it('keeps seven rolling days including empty columns and date defaults for board capture', () => {
    const groups = taskViewGroups(rows.slice(1), 'upcoming', undefined, 'board', { today });
    expect(groups).toHaveLength(7);
    expect(groups[0]).toMatchObject({ key: today, patch: { dueDate: today } });
    expect(groups[1]?.tasks.map((task) => task.key)).toEqual(['tomorrow']);
    expect(groups[6]).toMatchObject({
      key: '2026-11-10',
      tasks: [],
      patch: { dueDate: '2026-11-10' },
    });
    expect(taskViewGroups(rows, 'inbox', undefined, 'board', { today })).toEqual(
      groupTasks(rows, 'status', { today }),
    );
  });
  it('uses the preferred local day for due facets even when the browser is on the next day', () => {
    const groups = taskViewGroups(rows, 'today', 'due', 'board', {
      now: new Date('2026-11-05T01:00:00Z'),
      today,
    });
    expect(groups.find((group) => group.key === 'today')?.tasks.map((task) => task.key)).toEqual([
      'today',
    ]);
    expect(groups.find((group) => group.key === 'tomorrow')?.patch).toEqual({
      dueDate: '2026-11-05',
    });
  });
});
