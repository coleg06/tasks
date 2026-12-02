import { describe, expect, it } from 'vitest';
import { accountPreferencesSchema } from '../src/shared/schemas';
import { normalizeTaskView, taskViewFilter } from '../src/tasks/views';

describe('task views', () => {
  it('matches the saved status groups', () => {
    expect(taskViewFilter('open').sql).toContain("'in_progress', 'blocked'");
    expect(taskViewFilter('backlog').sql).toContain("'backlog', 'not_started'");
    expect(taskViewFilter('completed').sql).toContain("'done'");
  });

  it('scopes My Tasks to the signed-in user', () => {
    expect(taskViewFilter('mine')).toEqual({
      sql: 't.assignee_user_id = ?',
      assignedToCurrentUser: true,
    });
  });

  it('leaves the all view with no status predicate', () => {
    expect(taskViewFilter('all')).toEqual({
      sql: '1=1',
      assignedToCurrentUser: false,
    });
    expect(taskViewFilter('all').sql).not.toContain('t.status');
  });

  it('accepts the all view as a known view name', () => {
    expect(normalizeTaskView('all')).toBe('all');
  });

  it('falls back to All Open Tasks for unknown view names', () => {
    expect(normalizeTaskView('unexpected')).toBe('open');
  });
});

it('validates zones and uses an inclusive seven-day agenda', () => {
  expect(
    accountPreferencesSchema.safeParse({
      taskCreationMode: 'quick',
      timezone: 'America/New_York',
    }).success,
  ).toBe(true);
  expect(
    accountPreferencesSchema.safeParse({ taskCreationMode: 'quick', timezone: 'Moon/Base' })
      .success,
  ).toBe(false);
  expect(taskViewFilter('upcoming', '2026-12-29').dates).toEqual(['2026-12-29', '2027-01-04']);
});

it('accepts named timezone aliases but rejects numeric offsets', () => {
  for (const timezone of ['UTC', 'GMT', 'Europe/London', 'europe/london', 'US/Eastern']) {
    expect(
      accountPreferencesSchema.safeParse({ taskCreationMode: 'quick', timezone }).success,
    ).toBe(true);
  }
  for (const timezone of ['+05:00', '-05:00', '', 'Moon/Base']) {
    expect(
      accountPreferencesSchema.safeParse({ taskCreationMode: 'quick', timezone }).success,
    ).toBe(false);
  }
});
