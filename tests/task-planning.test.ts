import { describe, expect, it } from 'vitest';
import { mergeTaskPlanning, taskPlanningShape, validTaskPlanning } from '../shared/task-planning';
import { taskMutationSchema, taskPatchSchema } from '../src/shared/schemas';

const current = {
  dueDate: '2027-03-14',
  dueTime: '02:30',
  dueTimezone: 'America/New_York',
  durationMinutes: 45,
  deadlineDate: '2027-03-10',
};

describe('task planning wall time contract', () => {
  it('keeps DST gaps and folds as wall times, without choosing an instant', () => {
    for (const [date, time] of [
      ['2027-03-14', '02:30'],
      ['2027-11-07', '01:30'],
    ] as const) {
      const next = mergeTaskPlanning(current, { dueDate: date, dueTime: time });
      expect(validTaskPlanning(next)).toBe(true);
      expect(next.dueTime).toBe(time);
      expect(next.dueDate).toBe(date);
      expect(next.dueTimezone).toBe('America/New_York');
    }
  });
  it('preserves planning on unrelated patches and date rescheduling', () => {
    expect(mergeTaskPlanning(current, {})).toEqual(current);
    expect(mergeTaskPlanning(current, { dueDate: '2027-03-15' })).toEqual({
      ...current,
      dueDate: '2027-03-15',
    });
  });
  it('clears time and zone when a legacy client removes the date, retaining duration and deadline', () => {
    expect(mergeTaskPlanning(current, { dueDate: null })).toEqual({
      ...current,
      dueDate: null,
      dueTime: null,
      dueTimezone: null,
    });
    expect(mergeTaskPlanning(current, { dueTime: null })).toEqual({
      ...current,
      dueTime: null,
      dueTimezone: null,
    });
    expect(validTaskPlanning(mergeTaskPlanning(current, { dueTimezone: null }))).toBe(false);
    expect(validTaskPlanning(mergeTaskPlanning(current, { dueDate: null, dueTime: '09:00' }))).toBe(
      false,
    );
  });
  it('accepts independent deadlines and estimates without a scheduled date', () => {
    expect(validTaskPlanning({ ...current, dueDate: null, dueTime: null, dueTimezone: null })).toBe(
      true,
    );
    expect(taskPlanningShape.deadlineDate.safeParse('2027-02-29').success).toBe(false);
    expect(taskPlanningShape.deadlineDate.safeParse('2028-02-29').success).toBe(true);
  });
  it('validates zones, times and integer durations', () => {
    for (const zone of ['UTC', 'GMT', 'europe/london', 'Pacific/Kiritimati', 'Europe/London'])
      expect(taskPlanningShape.dueTimezone.safeParse(zone).success).toBe(true);
    for (const zone of ['', 'Mars/Olympus', '+05:00', '-05:00'])
      expect(taskPlanningShape.dueTimezone.safeParse(zone).success).toBe(false);
    for (const time of ['24:00', '12:60', '9:00', '09:00:01', '09:00Z'])
      expect(taskPlanningShape.dueTime.safeParse(time).success).toBe(false);
    for (const duration of [0, -1, 1.5, 525601, '45'])
      expect(taskPlanningShape.durationMinutes.safeParse(duration).success).toBe(false);
    expect(taskPlanningShape.durationMinutes.safeParse(525600).success).toBe(true);
  });
  it('preserves omission for old create and partial patch clients', () => {
    const input = {
      title: 'Legacy',
      description: '',
      status: 'not_started',
      priority: null,
      effort: null,
      assigneeEmail: null,
      dueDate: null,
      projectKey: 'inbox',
      taskTypes: [],
    };
    expect(taskMutationSchema.parse(input)).toEqual(input);
    expect(taskPatchSchema.parse({ dueDate: null })).toEqual({ dueDate: null });
    expect(taskPatchSchema.parse({ durationMinutes: null })).toEqual({ durationMinutes: null });
  });
});
