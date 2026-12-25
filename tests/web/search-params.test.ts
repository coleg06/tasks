import { describe, expect, it } from 'vitest';
import {
  taskProjectNavigation,
  taskViewNavigation,
  validateSearch,
} from '../../web/src/search-params';

describe('task search params', () => {
  it('defaults to the open view when none is given', () => {
    expect(validateSearch({})).toEqual({ view: 'open' });
  });

  it('rejects a view that is not one of the five', () => {
    expect(validateSearch({ view: 'archived' })).toEqual({ view: 'open' });
  });

  it('keeps the all view, which lists every status', () => {
    expect(validateSearch({ view: 'all' })).toEqual({ view: 'all' });
  });

  it('carries project, query and the open task through', () => {
    expect(validateSearch({ view: 'mine', project: 'IT', q: 'dns', task: 'TASK-1' })).toEqual({
      view: 'mine',
      project: 'IT',
      q: 'dns',
      task: 'TASK-1',
    });
  });

  it('drops blank values so they do not linger in the URL', () => {
    expect(validateSearch({ view: 'open', q: '   ', project: '' })).toEqual({ view: 'open' });
  });

  it('ignores non-string values', () => {
    expect(validateSearch({ view: 'open', task: 42, project: null })).toEqual({ view: 'open' });
  });

  it('keeps supported task sorting and drops unknown values', () => {
    expect(validateSearch({ view: 'open', sort: 'due_asc' })).toEqual({
      view: 'open',
      sort: 'due_asc',
    });
    expect(validateSearch({ view: 'open', sort: 'surprise' })).toEqual({ view: 'open' });
  });

  it('keeps only the explicit hide-Agent toggle value', () => {
    expect(validateSearch({ view: 'open', hideAgent: '1' })).toEqual({
      view: 'open',
      hideAgent: '1',
    });
    expect(validateSearch({ view: 'open', hideAgent: 'true' })).toEqual({ view: 'open' });
  });
});

it('retains project filters for view changes and leaves Inbox when navigating to a project', () => {
  const search = validateSearch({ view: 'all', project: 'OPS', q: 'release', task: 'TASK-1' });
  for (const view of ['open', 'mine', 'today', 'upcoming', 'completed'] as const) {
    expect({ ...search, ...taskViewNavigation(view) }).toMatchObject({
      project: 'OPS',
      view,
      q: 'release',
      task: undefined,
    });
  }
  expect({ ...search, ...taskViewNavigation('inbox') }).toMatchObject({
    view: 'inbox',
    project: undefined,
  });
  expect(taskProjectNavigation('OPS', 'inbox')).toMatchObject({ project: 'OPS', view: 'all' });
});

describe('layout and grouping search params', () => {
  it('omits defaults and rejects invalid and non-string values', () => {
    for (const search of [
      { layout: 'list', group: 'none' },
      { layout: 'grid', group: 'section' },
      { layout: [], group: 42 },
    ])
      expect(validateSearch(search)).toEqual({ view: 'open' });
  });
  it('preserves board and each supported grouping alongside existing filters', () => {
    for (const group of ['status', 'priority', 'due', 'project', 'assignee'])
      expect(
        validateSearch({ layout: 'board', group, project: 'P', task: 'T', sort: 'due_asc' }),
      ).toEqual({ view: 'open', layout: 'board', group, project: 'P', task: 'T', sort: 'due_asc' });
  });
});

it('retains board facets while navigating between agenda views and projects', () => {
  const search = validateSearch({
    view: 'today',
    project: 'OPS',
    layout: 'board',
    group: 'priority',
  });
  expect({ ...search, ...taskViewNavigation('upcoming') }).toMatchObject({
    view: 'upcoming',
    project: 'OPS',
    layout: 'board',
    group: 'priority',
  });
  expect({ ...search, ...taskProjectNavigation('OTHER', 'inbox') }).toMatchObject({
    view: 'all',
    project: 'OTHER',
    layout: 'board',
    group: 'priority',
  });
});

it('keeps Needs Me on reload and clears it when switching to other views', () => {
  const mine = validateSearch({ view: 'mine', needsMe: 'yes' });
  expect(mine).toEqual({ view: 'mine', needsMe: 'yes' });
  expect(validateSearch({ ...mine, view: 'backlog' })).toEqual({ view: 'backlog' });
  expect(validateSearch({ ...mine, ...taskViewNavigation('mine') })).toEqual({ view: 'mine' });
});
