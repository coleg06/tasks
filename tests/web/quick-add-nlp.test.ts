import { describe, expect, it } from 'vitest';
import type { Project } from '../../web/src/api/types';
import {
  fuzzyMatches,
  parseQuickAddInput,
  resolveQuickAddDate,
} from '../../web/src/tasks/quick-add-nlp';

const now = new Date(2026, 11, 30, 23, 30);
const project = (key: string, name: string, editable = true): Project => ({
  key,
  name,
  canCreateTask: editable,
  canEditTasks: editable,
  role: 'editor',
  type: 'shared',
  description: '',
  visibility: 'workspace',
  workspace: { key: 'work', name: 'Work' },
});
const projects = [
  project('ops', 'Operations'),
  project('it', 'Information Technology'),
  project('private', 'Private', false),
];
const alex = { email: 'alex@example.org', name: 'Alex Smith' };
const pat = { email: 'pat@example.org', name: 'Pat Brown' };

describe('rich quick add dates', () => {
  it.each([
    ['today', '2026-12-30'],
    ['tod', '2026-12-30'],
    ['tom', '2026-12-31'],
    ['tomorrow', '2026-12-31'],
    ['next week', '2027-01-06'],
    ['nextweek', '2027-01-06'],
    ['in 2 days', '2027-01-01'],
    ['in 2 weeks', '2027-01-13'],
    ['next mon', '2027-01-04'],
    ['mon', '2027-01-04'],
    ['monday', '2027-01-04'],
    ['next sun', '2027-01-03'],
    ['tue', '2027-01-05'],
    ['wed', '2027-01-06'],
    ['thu', '2026-12-31'],
    ['fri', '2027-01-01'],
    ['sat', '2027-01-02'],
    ['jan 15', '2027-01-15'],
    ['dec 3', '2027-12-03'],
    ['15 dec', '2027-12-15'],
    ['2026-01-02', '2026-01-02'],
    ['end of week', '2027-01-03'],
    ['eow', '2027-01-03'],
    ['end of month', '2026-12-31'],
    ['eom', '2026-12-31'],
  ])('resolves %s using calendar arithmetic', (phrase, date) => {
    expect(resolveQuickAddDate(phrase, now)).toBe(date);
    for (const prefix of ['', '>'])
      expect(parseQuickAddInput(`Ship ${prefix}${phrase}`, { now })).toMatchObject({
        title: 'Ship',
        dueDate: date,
      });
  });
  it.each([
    '2026-02-29',
    '2026-04-31',
    '2026-13-01',
    '2026-00-00',
    'jan 32',
    '31 apr',
    'in 999999999 days',
  ])('leaves invalid %s literal', (phrase) => {
    expect(parseQuickAddInput(`Ship >${phrase}`, { now }).title).toBe(`Ship >${phrase}`);
  });
  it('handles leap day, month-end and DST without adding fixed milliseconds', () => {
    expect(resolveQuickAddDate('eom', new Date(2028, 1, 1))).toBe('2028-02-29');
    expect(resolveQuickAddDate('in 1 day', new Date(2026, 2, 7, 23))).toBe('2026-03-08');
    expect(resolveQuickAddDate('tomorrow', new Date(2026, 11, 31))).toBe('2027-01-01');
    expect(resolveQuickAddDate('2028-02-29', now)).toBe('2028-02-29');
  });
  it('does not consume substrings or quoted literal dates', () => {
    expect(parseQuickAddInput('Plan someday and tomorrowland "next week"', { now }).tokens).toEqual(
      [],
    );
  });
});

describe('quick add tokens', () => {
  it('routes before resolving assignees regardless of token order', () => {
    const parsed = parseQuickAddInput('Ship +pat #oper p1 ~med', {
      projects,
      projectKey: 'it',
      assigneesByProject: { ops: [pat], it: [alex] },
    });
    expect(parsed).toMatchObject({
      title: 'Ship',
      projectKey: 'ops',
      assigneeEmail: pat.email,
      priority: 'high',
      effort: 'medium',
    });
    expect(parsed.tokens.map((token) => token.text)).toEqual(['+pat', '#oper', 'p1', '~med']);
  });
  it('matches keys, names, email and fuzzy subsequences', () => {
    expect(parseQuickAddInput('Ship #it', { projects }).projectKey).toBe('it');
    expect(parseQuickAddInput('Ship #oprt', { projects }).projectKey).toBe('ops');
    expect(parseQuickAddInput('Ship @asm', { assignees: [alex] }).assigneeEmail).toBe(alex.email);
    expect(parseQuickAddInput('Ship @alex@example.org', { assignees: [alex] }).assigneeEmail).toBe(
      alex.email,
    );
    expect(fuzzyMatches(projects, 'it', (item) => [item.key, item.name])[0]?.key).toBe('it');
  });
  it('keeps unknown, ambiguous and inaccessible tokens literal', () => {
    const parsed = parseQuickAddInput('Ship #private #nobody @a !urgent >someday', {
      projects,
      assignees: [alex, { email: 'ann@example.org', name: 'Ann' }],
    });
    expect(parsed.tokens).toEqual([]);
    expect(parsed.title).toBe('Ship #private #nobody @a !urgent >someday');
  });
  it.each([
    ['p1', 'high'],
    ['!p1', 'high'],
    ['!high', 'high'],
    ['p2', 'medium'],
    ['!p2', 'medium'],
    ['!medium', 'medium'],
    ['!med', 'medium'],
    ['p3', 'low'],
    ['!p3', 'low'],
    ['!low', 'low'],
  ])('recognizes %s', (token, priority) => {
    expect(parseQuickAddInput(`Ship ${token}`).priority).toBe(priority);
  });
  it('gates critical and other priorities on the tenant configuration', () => {
    expect(parseQuickAddInput('Ship !critical').title).toBe('Ship !critical');
    expect(parseQuickAddInput('Ship !critical', { priorities: ['critical'] }).priority).toBe(
      'critical',
    );
    expect(parseQuickAddInput('Ship p1', { priorities: ['low'] }).title).toBe('Ship p1');
  });
  it.each([
    ['~small', 'small'],
    ['~med', 'medium'],
    ['~large', 'large'],
  ])('recognizes effort %s', (token, effort) => {
    expect(parseQuickAddInput(`Ship ${token}`).effort).toBe(effort);
  });
  it('returns exact spans and supports dismissing any token into literal text', () => {
    const raw = 'Ship #ops tomorrow !p1 @alex ~small';
    const options = { projects, assignees: [alex], now };
    const parsed = parseQuickAddInput(raw, options);
    expect(parsed.tokens).toHaveLength(5);
    for (const token of parsed.tokens) {
      expect(raw.slice(token.start, token.end)).toBe(token.text);
      const escaped = parseQuickAddInput(raw, { ...options, dismissed: [token.id] });
      expect(escaped.title).toBe(`Ship ${token.text}`);
      expect(escaped.tokens).toHaveLength(4);
    }
    expect(
      parseQuickAddInput(raw, { ...options, dismissed: parsed.tokens.map((token) => token.id) })
        .title,
    ).toBe(raw);
  });
  it.each([
    'every monday',
    'every! 2 weeks',
    'every other fri',
    'every 2nd tue',
    '/Section @unknownlabel every monday',
  ])('preserves unsupported syntax: %s', (text) => {
    expect(parseQuickAddInput(`Ship ${text}`, { now, projects }).title).toBe(`Ship ${text}`);
  });
  it.each([
    'at 3pm',
    '14:30',
    'for 45m',
    'duration:30m',
    'deadline:2027-01-05',
    'deadline tomorrow',
    'deadline: next monday',
    '/Section',
    '@unknownlabel',
  ])('leaves future scheduling and organization syntax literal: %s', (text) => {
    expect(parseQuickAddInput(`Ship ${text}`, { now, projects }).title).toBe(`Ship ${text}`);
  });
  it('uses the last token for each property while preserving all spans', () => {
    expect(parseQuickAddInput('Ship today tomorrow p1 p3', { now })).toMatchObject({
      title: 'Ship',
      priority: 'low',
      dueDate: '2026-12-31',
    });
  });
});
