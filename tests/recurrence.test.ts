import { describe, expect, it } from 'vitest';
import {
  computeNextOccurrence,
  formatRecurrenceSummary,
  localCalendarDate,
  parseRecurrencePhrase,
  type RecurrenceRule,
  recurrenceSchema,
} from '../shared/recurrence';

const rule = (patch: Partial<RecurrenceRule> = {}): RecurrenceRule => ({
  frequency: 'monthly',
  interval: 1,
  mode: 'scheduled',
  ...patch,
});
describe('recurrence calendar', () => {
  it.each([
    ['2023-01-31', '2023-02-28'],
    ['2024-01-31', '2024-02-29'],
    ['2024-02-29', '2024-03-31'],
    ['2024-12-31', '2025-01-31'],
    ['2024-03-31', '2024-04-30'],
  ])('clamps the 31st from %s to %s', (from, to) =>
    expect(computeNextOccurrence(rule({ dayOfMonth: 31 }), from, from)).toBe(to),
  );
  it('handles leap-day yearly rules', () => {
    expect(
      computeNextOccurrence(
        rule({ frequency: 'yearly', dayOfMonth: 29 }),
        '2024-02-29',
        '2024-02-29',
      ),
    ).toBe('2025-02-28');
    expect(
      computeNextOccurrence(
        rule({ frequency: 'yearly', dayOfMonth: 29, interval: 4 }),
        '2024-02-29',
        '2024-02-29',
      ),
    ).toBe('2028-02-29');
  });
  it.each([
    [1, 2, '2024-02-06'],
    [2, 2, '2024-02-13'],
    [3, 2, '2024-02-20'],
    [4, 2, '2024-02-27'],
    [-1, 5, '2024-02-23'],
  ] as const)('finds nth %s weekday %s', (nth, weekday, next) =>
    expect(
      computeNextOccurrence(rule({ nthWeekday: { nth, weekday } }), '2024-01-31', '2024-01-31'),
    ).toBe(next),
  );
  it.each([
    ['2024-01-02T01:30:00Z', '2024-01-01', '2024-01-02'],
    ['2024-03-10T04:30:00Z', '2024-03-09', '2024-03-10'],
    ['2024-03-11T03:30:00Z', '2024-03-10', '2024-03-11'],
    ['2024-11-03T05:30:00Z', '2024-11-03', '2024-11-04'],
    ['2024-11-03T06:30:00Z', '2024-11-03', '2024-11-04'],
  ])('anchors completion to the Eastern calendar across DST at %s', (instant, local, next) => {
    const now = new Date(instant);
    expect(localCalendarDate(now, 'America/New_York')).toBe(local);
    expect(
      computeNextOccurrence(
        rule({ frequency: 'daily', mode: 'after_completion' }),
        '2024-01-01',
        now,
        'America/New_York',
      ),
    ).toBe(next);
  });
  it('falls back to UTC for missing or invalid timezone preferences', () => {
    const now = new Date('2024-01-02T01:30:00Z');
    expect(localCalendarDate(now)).toBe('2024-01-02');
    expect(localCalendarDate(now, 'invalid')).toBe('2024-01-02');
  });
  it('distinguishes completion and scheduled anchors', () => {
    expect(
      computeNextOccurrence(rule({ frequency: 'daily', interval: 3 }), '2024-01-01', '2024-01-10'),
    ).toBe('2024-01-04');
    expect(
      computeNextOccurrence(
        rule({ frequency: 'daily', interval: 3, mode: 'after_completion' }),
        '2024-01-01',
        '2024-01-10',
      ),
    ).toBe('2024-01-13');
  });
  it('advances selected weekdays before jumping interval weeks', () => {
    const r = rule({ frequency: 'weekly', interval: 2, weekdays: [2, 4] });
    expect(computeNextOccurrence(r, '2024-01-02', '2024-01-02')).toBe('2024-01-04');
    expect(computeNextOccurrence(r, '2024-01-04', '2024-01-04')).toBe('2024-01-16');
  });
  it('includes the end date and terminates afterward', () => {
    const r = rule({ frequency: 'daily', untilDate: '2024-02-02' });
    expect(computeNextOccurrence(r, '2024-02-01', '2024-02-01')).toBe('2024-02-02');
    expect(computeNextOccurrence(r, '2024-02-02', '2024-02-02')).toBeNull();
  });
  it('uses completion date when no due date exists', () =>
    expect(computeNextOccurrence(rule({ frequency: 'daily' }), null, '2024-01-01')).toBe(
      '2024-01-02',
    ));
  it.each([
    'every day',
    'every weekday',
    'every 3 days',
    'every monday',
    'every! 2 weeks',
    'every month',
    'every year',
  ])('parses %s', (phrase) => expect(parseRecurrencePhrase(phrase)).not.toBeNull());
  it.each(['daily', 'every 0 days', 'every 366 days', 'every nonsense', 'every day extra'])(
    'rejects %s',
    (phrase) => expect(parseRecurrencePhrase(phrase)).toBeNull(),
  );
  it('parses ordinal weekday phrases', () => {
    expect(parseRecurrencePhrase('every 2nd Tue')).toEqual(
      rule({ nthWeekday: { nth: 2, weekday: 2 } }),
    );
    expect(parseRecurrencePhrase('every! last Friday')).toEqual(
      rule({ mode: 'after_completion', nthWeekday: { nth: -1, weekday: 5 } }),
    );
  });
  it('summarizes rules', () => {
    expect(formatRecurrenceSummary(parseRecurrencePhrase('every day') as RecurrenceRule)).toBe(
      'Every day',
    );
    expect(formatRecurrenceSummary(parseRecurrencePhrase('every weekday') as RecurrenceRule)).toBe(
      'Every weekday',
    );
    expect(
      formatRecurrenceSummary(rule({ frequency: 'weekly', interval: 2, weekdays: [2, 4] })),
    ).toBe('Every 2 weeks on Tue, Thu');
    expect(formatRecurrenceSummary(rule({ nthWeekday: { nth: 2, weekday: 2 } }))).toBe(
      'Every 2nd Tuesday',
    );
    expect(
      formatRecurrenceSummary(rule({ frequency: 'daily', interval: 3, mode: 'after_completion' })),
    ).toBe('Every 3 days after completion');
  });
  it('validates selectors, dates and defaults', () => {
    expect(recurrenceSchema.parse({ frequency: 'daily', mode: 'scheduled' }).interval).toBe(1);
    for (const patch of [
      { weekdays: [7] },
      { dayOfMonth: 32 },
      { untilDate: '2023-02-29' },
      { interval: 0 },
      { dayOfMonth: 1, nthWeekday: { nth: 1, weekday: 1 } },
    ])
      expect(recurrenceSchema.safeParse(rule(patch as Partial<RecurrenceRule>)).success).toBe(
        false,
      );
  });
});
