import { describe, expect, it } from 'vitest';
import { escapeCalendarText, foldCalendarLine, generateCalendar } from '../shared/ical';
import { redactIntegrationPath } from '../src/logging';

const task = { key: 'ABC', title: 'Test', dueDate: '2026-12-01', status: 'done', priority: 'high' };
describe('RFC 5545 calendar', () => {
  it('redacts bearer URLs from application logs', () => {
    expect(redactIntegrationPath('/api/calendar/secret.ics')).toBe('/api/calendar/[redacted].ics');
  });
  it('escapes all text delimiters and normalizes newlines', () =>
    expect(escapeCalendarText('a\\b,c;d\r\ne\rf\ng')).toBe('a\\\\b\\,c\\;d\\ne\\nf\\ng'));
  it('folds UTF-8 at 75 octets without splitting code points', () => {
    const line = `SUMMARY:${'😀éx'.repeat(60)}`;
    const folded = foldCalendarLine(line);
    for (const part of folded.split('\r\n'))
      expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, '')).toBe(line);
  });
  it('uses CRLF, stable UIDs, all-day dates, UTC stamp and valid component status', () => {
    const text = generateCalendar([task], 'tasks.example.org', new Date('2026-12-01T12:00:00Z'));
    expect(text).toContain('UID:task-ABC@tasks.example.org\r\n');
    expect(text).toContain('DTSTART;VALUE=DATE:20261201\r\n');
    expect(text).toContain('DTSTAMP:20261201T120000Z');
    expect(text).toContain('PRIORITY:1');
    expect(text.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    const todo = generateCalendar(
      [task, { ...task, key: 'undated', dueDate: null }],
      'host',
      new Date(),
      'VTODO',
    );
    expect(todo).toContain('BEGIN:VTODO');
    expect(todo).toContain('DUE;VALUE=DATE:20261201');
    expect(todo).toContain('STATUS:COMPLETED');
    expect(todo).toContain('task-undated@host');
    expect(generateCalendar([{ ...task, dueDate: null }], 'host')).not.toContain('BEGIN:VEVENT');
  });
});
