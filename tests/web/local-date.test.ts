import { describe, expect, it } from 'vitest';
import { addLocalDays, localDate } from '../../shared/local-date';
import { dueTone, formatDue, isoDateOffset } from '../../web/src/ui/fields';

describe('floating local task dates', () => {
  it('keeps US evening on the previous UTC date and handles the date line', () => {
    const now = new Date('2026-12-02T01:00:00Z');
    expect(localDate(now, 'America/Los_Angeles')).toBe('2026-12-01');
    expect(localDate(now, 'Pacific/Kiritimati')).toBe('2026-12-02');
    expect(dueTone('2026-12-01', 'not_started', now, 'America/Los_Angeles')).toBe('today');
    expect(formatDue('2026-12-01', now, 'America/Los_Angeles')).toBe('Today');
  });
  it('adds calendar days across DST, month, leap day and year boundaries', () => {
    expect(isoDateOffset(1, new Date('2026-03-08T07:30:00Z'), 'America/New_York')).toBe(
      '2026-03-09',
    );
    expect(addLocalDays('2026-10-31', 7)).toBe('2026-11-07');
    expect(addLocalDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addLocalDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});
