import { z } from 'zod';
import { localDate, validTimeZone } from './local-date';
export const recurrenceSchema = z
  .object({
    frequency: z.enum(['daily', 'weekly', 'monthly', 'yearly']),
    interval: z.number().int().min(1).max(365).default(1),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
    dayOfMonth: z.number().int().min(1).max(31).optional(),
    nthWeekday: z
      .object({
        nth: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(-1)]),
        weekday: z.number().int().min(0).max(6),
      })
      .optional(),
    mode: z.enum(['scheduled', 'after_completion']),
    untilDate: z.iso.date().nullable().optional(),
  })
  .superRefine((r, c) => {
    if (r.weekdays && r.frequency !== 'weekly')
      c.addIssue({ code: 'custom', message: 'Weekdays require weekly frequency' });
    if ((r.dayOfMonth || r.nthWeekday) && !['monthly', 'yearly'].includes(r.frequency))
      c.addIssue({
        code: 'custom',
        message: 'Month selectors require monthly or yearly frequency',
      });
    if (r.dayOfMonth && r.nthWeekday)
      c.addIssue({ code: 'custom', message: 'Choose one month selector' });
  });
export type RecurrenceRule = z.infer<typeof recurrenceSchema>;
const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** Calendar date in an IANA zone; absent or invalid preferences fall back to UTC. */
export function localCalendarDate(now: Date, timeZone = 'UTC'): string {
  return localDate(now, validTimeZone(timeZone) ? timeZone : 'UTC');
}
function date(s: string) {
  return new Date(`${z.iso.date().parse(s)}T00:00:00Z`);
}
function inMonth(y: number, m: number, anchor: number, r: RecurrenceRule) {
  const end = new Date(Date.UTC(y, m + 1, 0));
  if (r.nthWeekday) {
    const { nth, weekday } = r.nthWeekday;
    const first = new Date(Date.UTC(y, m, 1));
    return new Date(
      Date.UTC(
        y,
        m,
        nth === -1
          ? end.getUTCDate() - ((end.getUTCDay() - weekday + 7) % 7)
          : 1 + ((weekday - first.getUTCDay() + 7) % 7) + (nth - 1) * 7,
      ),
    );
  }
  return new Date(Date.UTC(y, m, Math.min(r.dayOfMonth ?? anchor, end.getUTCDate())));
}
/** Scheduled rules advance one occurrence even if overdue; all calendar arithmetic uses UTC. */
export function computeNextOccurrence(
  input: RecurrenceRule,
  currentDueDate: string | null,
  completedOnDate: string | Date,
  timeZone = 'UTC',
): string | null {
  const r = recurrenceSchema.parse(input);
  const completedDate =
    completedOnDate instanceof Date
      ? localCalendarDate(completedOnDate, timeZone)
      : completedOnDate;
  const base = date(
    r.mode === 'after_completion' ? completedDate : (currentDueDate ?? completedDate),
  );
  let next = new Date(base);
  if (r.frequency === 'daily') next.setUTCDate(next.getUTCDate() + r.interval);
  if (r.frequency === 'weekly') {
    const days = [...new Set(r.weekdays ?? [base.getUTCDay()])].sort();
    const later = days.find((d) => d > base.getUTCDay());
    next.setUTCDate(
      next.getUTCDate() +
        (later !== undefined
          ? later - base.getUTCDay()
          : 7 * r.interval - base.getUTCDay() + (days[0] ?? 0)),
    );
  }
  if (r.frequency === 'monthly')
    next = inMonth(base.getUTCFullYear(), base.getUTCMonth() + r.interval, base.getUTCDate(), r);
  if (r.frequency === 'yearly')
    next = inMonth(base.getUTCFullYear() + r.interval, base.getUTCMonth(), base.getUTCDate(), r);
  const result = next.toISOString().slice(0, 10);
  return r.untilDate && result > r.untilDate ? null : result;
}
export function formatRecurrenceSummary(r: RecurrenceRule): string {
  const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[r.frequency];
  let text = `Every ${r.interval === 1 ? unit : `${r.interval} ${unit}s`}`;
  if (r.weekdays) {
    const days = [...new Set(r.weekdays)].sort();
    text =
      r.interval === 1 && days.join() === '1,2,3,4,5'
        ? 'Every weekday'
        : `${text} on ${days.map((d) => names[d]?.slice(0, 3)).join(', ')}`;
  }
  if (r.nthWeekday) {
    const ordinal = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', '-1': 'last' }[r.nthWeekday.nth];
    text =
      r.frequency === 'monthly' && r.interval === 1
        ? `Every ${ordinal} ${names[r.nthWeekday.weekday]}`
        : `${text} on the ${ordinal} ${names[r.nthWeekday.weekday]}`;
  } else if (r.dayOfMonth) text += ` on day ${r.dayOfMonth}`;
  return text + (r.mode === 'after_completion' ? ' after completion' : '');
}
export function parseRecurrencePhrase(text: string): RecurrenceRule | null {
  const ordinal =
    /^every(!)?\s+(1st|2nd|3rd|4th|last)\s+(sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?)$/i.exec(
      text.trim(),
    );
  if (ordinal) {
    return {
      frequency: 'monthly',
      interval: 1,
      mode: ordinal[1] ? 'after_completion' : 'scheduled',
      nthWeekday: {
        nth: ordinal[2]?.toLowerCase() === 'last' ? -1 : (Number(ordinal[2]?.[0]) as 1 | 2 | 3 | 4),
        weekday: names.findIndex((name) =>
          name.toLowerCase().startsWith(ordinal[3]?.toLowerCase() ?? ''),
        ),
      },
    };
  }

  const m =
    /^every(!)?\s+(?:(\d+)\s+)?(day|days|weekday|weekdays|week|weeks|month|months|year|years|sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/i.exec(
      text.trim(),
    );
  if (!m) return null;
  const word = m[3]?.toLowerCase() ?? '';
  const weekday = names.findIndex((d) => d.toLowerCase() === word);
  const frequency =
    weekday >= 0 || word.startsWith('week')
      ? 'weekly'
      : word.startsWith('month')
        ? 'monthly'
        : word.startsWith('year')
          ? 'yearly'
          : 'daily';
  const result = recurrenceSchema.safeParse({
    frequency,
    interval: Number(m[2] ?? 1),
    mode: m[1] ? 'after_completion' : 'scheduled',
    ...(weekday >= 0
      ? { weekdays: [weekday] }
      : word.startsWith('weekday')
        ? { weekdays: [1, 2, 3, 4, 5] }
        : {}),
  });
  return result.success ? result.data : null;
}
