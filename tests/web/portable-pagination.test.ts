import { afterEach, expect, it, vi } from 'vitest';
import { evaluateFilterQuery, needsMeQuery } from '../../shared/filter-query';
import { tenantProfile } from '../../shared/tenant-profile';
import { api } from '../../web/src/api/client';

vi.mock('../../shared/tenant-profile', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../shared/tenant-profile')>();
  return {
    ...original,
    tenantProfile: {
      ...original.tenantProfile,
      tasks: { ...original.tenantProfile.tasks, apiMode: 'portable' },
    },
  };
});

afterEach(() => vi.unstubAllGlobals());

const project = (id: number) => ({
  key: `P${id}`,
  name: `Project ${id}`,
  reference: `project:${id}`,
});
const reference = (id: number) => ({ native: `key:${id}`, display: `T-${id}`, aliases: [] });

it('follows opaque cursors past 200 projects and 2,000 tasks without dropping filters', async () => {
  const pages = { projects: 0, tasks: 0 };
  const cursor = (page: number) => `page +/=&?${page}`;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const { pathname, searchParams } = new URL(input, 'https://example.test');
      const resource = pathname.endsWith('/projects') ? 'projects' : 'tasks';
      const page = pages[resource]++;
      expect(pathname).toBe(`/api/task-service/v1/${resource}`);
      expect(searchParams.get('limit')).toBe('200');
      expect(searchParams.get('cursor')).toBe(page ? cursor(page) : null);
      if (resource === 'tasks') {
        expect(searchParams.get('project')).toBe('project:205');
        expect(searchParams.get('search')).toBe('deploy & test');
        expect(searchParams.get('excludeAssigneeKind')).toBe('agent');
        expect(searchParams.get('status')?.split(',')).toContain('in_progress');
      }
      const total = resource === 'projects' ? 205 : 2005;
      const start = page * 200;
      const rows = Array.from({ length: Math.min(200, total - start) }, (_, i) => {
        const id = start + i + 1;
        return resource === 'projects'
          ? project(id)
          : {
              reference: reference(id),
              revision: 'v1',
              tags: ['release'],
              projects: [project(205)],
              parent: reference(1),
              status: 'in_progress',
            };
      });
      return Response.json({
        [resource]: rows,
        total,
        nextCursor: start + 200 < total ? cursor(page + 1) : null,
      });
    }),
  );
  const projects = await api.projects();
  expect(projects).toHaveLength(205);
  expect(projects.at(-1)?.key).toBe('P205');
  const tasks = await api.tasks({
    project: 'P205',
    view: 'open',
    q: 'deploy & test',
    hideAgent: true,
  });
  expect(tasks.map((task) => task.key)).toEqual(
    Array.from({ length: 2005 }, (_, i) => `key:${i + 1}`),
  );
  expect(tasks.at(-1)).toMatchObject({
    tags: ['release'],
    parent: { key: 'key:1', reference: 'T-1' },
  });
  expect(pages).toEqual({ projects: 2, tasks: 11 });
});

it.each(['', '  ', ' cursor ', 12, false, 'a'.repeat(1025)])(
  'rejects a malformed cursor (%#)',
  async (nextCursor) => {
    const fetch = vi.fn(async () => Response.json({ tasks: [], nextCursor }));
    vi.stubGlobal('fetch', fetch);
    await expect(api.tasks({ view: 'all' })).rejects.toMatchObject({ code: 'invalid_cursor' });
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it('fails visibly on a cursor cycle instead of returning partial directory data', async () => {
  const tokens = ['first', 'second', 'first', null];
  const fetch = vi.fn(async () =>
    Response.json({ projects: [project(tokens.length)], nextCursor: tokens.shift() }),
  );
  vi.stubGlobal('fetch', fetch);
  await expect(api.projects()).rejects.toMatchObject({ code: 'invalid_cursor' });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('rejects a prematurely ended project directory when more projects were promised', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ projects: [project(1)], total: 2 })),
  );
  await expect(api.projects()).rejects.toMatchObject({ code: 'invalid_cursor' });
});

it('continues through an empty filtered page and retains the parent on subsequent reads', async () => {
  const parent = reference(7);
  const fetch = vi.fn(async (input: string) => {
    const params = new URL(input, 'https://example.test').searchParams;
    expect(params.get('parent')).toBe(parent.native);
    expect(params.has('status')).toBe(false);
    return Response.json(
      params.has('cursor')
        ? { tasks: [{ reference: reference(8), parent, status: 'done' }] }
        : { tasks: [], nextCursor: 'more' },
    );
  });
  vi.stubGlobal('fetch', fetch);
  expect(await api.portableSubtasks(parent.native)).toMatchObject([
    { key: 'key:8', status: 'done' },
  ]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('does not misrepresent unrelated tasks as children', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ tasks: [{ reference: reference(2), parent: null }] })),
  );
  await expect(api.portableSubtasks('key:1')).rejects.toMatchObject({ code: 'invalid_parent' });
});

it('creates children without a synthetic project when the parent has no memberships', async () => {
  const task = { reference: reference(100), projects: [], revision: 'v1' };
  const read = { task, access: { canEdit: true, canComment: false } };
  const fetch = vi.fn(async (_input: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json(read);
    expect(JSON.parse(String(init.body))).toMatchObject({ projects: [], parent: 'key:100' });
    return Response.json({ value: read });
  });
  vi.stubGlobal('fetch', fetch);
  const parent = await api.task('key:100');
  await api.createTask({
    title: 'Follow up',
    projectKey: parent.project.key,
    parentTaskKey: parent.key,
  });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('keeps Needs Me scoped to the caller through portable cursor pages and matches tags', async () => {
  const currentEmail = 'owner@example.test';
  const fetch = vi.fn(async (input: string) => {
    const params = new URL(input, 'https://example.test').searchParams;
    expect(params.get('assignee')).toBe('me');
    expect(params.get('status')?.split(',')).not.toContain('backlog');
    const first = !params.has('cursor');
    return Response.json({
      tasks: [
        {
          reference: reference(first ? 1 : 2),
          revision: 'v1',
          status: 'in_progress',
          tags: first ? ['Waiting Hold'] : ['action'],
          labelSlugs: first ? ['waiting-hold'] : ['action'],
          assignee: { email: currentEmail, name: 'Owner' },
        },
      ],
      nextCursor: first ? 'next' : null,
    });
  });
  vi.stubGlobal('fetch', fetch);
  const rows = await api.tasks({ view: 'mine', needsMe: true });
  expect(
    rows
      .filter((row) =>
        evaluateFilterQuery(needsMeQuery, row, {
          currentEmail,
          agentEmail: tenantProfile.agent.email,
        }),
      )
      .map((row) => row.key),
  ).toEqual(['key:2']);
  expect(fetch).toHaveBeenCalledTimes(2);
});
