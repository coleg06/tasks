import { describe, expect, it } from 'vitest';
import { type Completion, calculateProductivity } from '../shared/productivity';

const now = new Date('2026-12-01T18:00:00Z');
const completion = (date: string, key = date): Completion => ({
  taskKey: key,
  completedAt: `${date}T12:00:00Z`,
  projectKey: 'A',
  projectName: 'Alpha',
});
describe('productivity UTC calendars', () => {
  it('returns an empty 14-day history', () => {
    const result = calculateProductivity([], now);
    expect(result.daily).toHaveLength(14);
    expect(result.daily[0]?.date).toBe('2026-11-18');
    expect(result).toMatchObject({
      completedToday: 0,
      completedThisWeek: 0,
      currentStreak: 0,
      longestStreak: 0,
      topProjects: [],
    });
  });
  it('counts unique tasks and Monday-start weeks', () => {
    const result = calculateProductivity(
      [
        completion('2026-11-29'),
        completion('2026-11-30'),
        completion('2026-12-01'),
        completion('2026-12-01'),
      ],
      now,
    );
    expect(result).toMatchObject({
      completedToday: 1,
      completedThisWeek: 2,
      currentStreak: 3,
      longestStreak: 3,
    });
    expect(result.topProjects).toEqual([{ key: 'A', name: 'Alpha', count: 3 }]);
  });
  it('allows today to remain unfinished, breaks at gaps and limits the window', () => {
    const result = calculateProductivity(
      [
        '2026-11-17',
        '2026-11-18',
        '2026-11-19',
        '2026-11-20',
        '2026-11-29',
        '2026-11-30',
        '2026-12-02',
      ].map((date) => completion(date)),
      now,
    );
    expect(result.currentStreak).toBe(2);
    expect(result.longestStreak).toBe(3);
    expect(calculateProductivity([completion('2026-11-29')], now).currentStreak).toBe(0);
  });
  it('ignores invalid and future dates and counts UTC midnight correctly', () => {
    expect(
      calculateProductivity(
        [
          { ...completion('2026-12-01'), completedAt: 'invalid' },
          { ...completion('2026-12-01'), taskKey: 'midnight', completedAt: '2026-12-01T00:00:00Z' },
          completion('2026-12-02'),
        ],
        now,
      ).completedToday,
    ).toBe(1);
  });
});
