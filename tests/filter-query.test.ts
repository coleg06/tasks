import { describe, expect, it } from 'vitest';
import {
  evaluateFilterQuery,
  FilterQueryError,
  type FilterTask,
  parseFilterQuery,
} from '../shared/filter-query';

const task: FilterTask = {
  title: 'Release',
  description: 'Ship safely',
  priority: 'high',
  status: 'in_progress',
  dueDate: '2026-12-01',
  assignee: { email: 'me@example.org' },
  labels: [{ name: 'Needs Review' }],
  project: { key: 'OPS', name: 'Operations' },
};
const matches = (query: string, value = task) =>
  evaluateFilterQuery(parseFilterQuery(query), value, {
    today: '2026-12-01',
    currentEmail: 'me@example.org',
    agentEmail: 'agent@example.org',
  });
describe('safe filter query language', () => {
  it('honors precedence, negation, groups and quoted labels', () => {
    expect(matches('p1 | p2 & !today')).toBe(true);
    expect(matches('(p1 | p2) & !today')).toBe(false);
    expect(matches('@"Needs Review" & #ops & assigned:me & status:in_progress')).toBe(true);
    expect(matches('search:release & !assigned:none')).toBe(true);
  });
  it('evaluates priorities, dates and assignment without executing input', () => {
    for (const [p, priority] of [
      ['p1', 'high'],
      ['p2', 'medium'],
      ['p3', 'low'],
      ['p4', null],
    ] as const)
      expect(matches(p, { ...task, priority })).toBe(true);
    expect(matches('tomorrow', { ...task, dueDate: '2026-12-02' })).toBe(true);
    expect(matches('overdue', { ...task, dueDate: '2026-11-30' })).toBe(true);
    expect(matches('overdue', { ...task, dueDate: '2026-11-30', status: 'done' })).toBe(false);
    expect(matches('no date', { ...task, dueDate: null })).toBe(true);
    expect(matches('next 7 days', { ...task, dueDate: '2026-12-08' })).toBe(true);
    expect(matches('next 7 days', { ...task, dueDate: '2026-12-09' })).toBe(false);
    expect(matches('assigned:none', { ...task, assignee: null })).toBe(true);
    expect(matches('assigned:ME@example.org')).toBe(true);
    expect(matches('globalThis.process.exit')).toBe(false);
  });
  it('distinguishes the agent from the caller, humans and missing addresses', () => {
    const agent = { ...task, assignee: { email: 'AGENT@example.org' } };
    expect(matches('assigned:agent & !assigned:human & !assigned:me', agent)).toBe(true);
    expect(matches('assigned:human & assigned:me & !assigned:agent')).toBe(true);
    expect(matches('assigned:human | assigned:agent', { ...task, assignee: { email: null } })).toBe(
      false,
    );
    expect(evaluateFilterQuery(parseFilterQuery('assigned:agent'), agent)).toBe(false);
    expect(evaluateFilterQuery(parseFilterQuery('assigned:human'), task)).toBe(true);
    expect(() => parseFilterQuery('assigned:unknown')).toThrow(/assigned:agent, assigned:human/);
    expect(() => parseFilterQuery(`${'x'.repeat(2000)}:y`)).toThrow(/^.{1,110}$/);
  });
  it('negates label names, slugs and portable tags case-insensitively', () => {
    const row = { ...task, labels: [{ name: 'Long name', slug: 'context' }], tags: ['Hold'] };
    for (const query of ['!@"Long Name"', '!@CONTEXT', '!@hold'])
      expect(matches(query, row)).toBe(false);
    expect(matches('!@other & !@missing', row)).toBe(true);
  });
  it.each([
    '',
    'today &',
    '(today',
    'today)',
    '@',
    'status:bad',
    'assigned:bad',
    'oops:value',
    '@"broken',
    `${'!'.repeat(34)}today`,
    'x'.repeat(2049),
  ])('reports a bounded parse error for %s', (query) => {
    expect(() => parseFilterQuery(query)).toThrow(FilterQueryError);
    expect(() => parseFilterQuery(query)).toThrow(/character/);
  });
});
