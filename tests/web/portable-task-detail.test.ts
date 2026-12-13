// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { tagFilter } from '../../web/src/tasks/filters';
import { TaskDetail } from '../../web/src/tasks/TaskDetail';

vi.mock('../../shared/tenant-profile', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../shared/tenant-profile')>();
  return {
    ...original,
    tenantProfile: {
      ...original.tenantProfile,
      tasks: {
        ...original.tenantProfile.tasks,
        apiMode: 'portable',
        workflow: ['open', 'in_progress', 'review', 'done'],
        allowsUnprioritized: false,
        effort: [],
        taskTypes: false,
      },
    },
  };
});

const reference = (id: number) => ({ native: `key:${id}`, display: `T-${id}`, aliases: [] });
const project = { key: 'OPS', name: 'Operations', reference: 'project:operations' };
const date = '2026-01-01T01:00:00Z';
const task = {
  reference: reference(8),
  revision: 'observed-token',
  title: 'Test the service',
  status: 'open',
  priority: 'high',
  createdAt: date,
  updatedAt: date,
  projects: [project],
  tags: [project.reference, 'region:east,west & north'],
  parent: reference(7),
  dependencies: [
    { kind: 'blocks', direction: 'outbound', task: reference(2) },
    { kind: 'blocks', direction: 'inbound', task: reference(3) },
    { kind: 'related', direction: 'inbound', task: reference(4) },
    { kind: 'subtask', direction: 'outbound', task: reference(5) },
  ],
  sprints: [{ reference: 's:1', key: 's1', name: 'First', status: 'active' }],
};
const history = [
  {
    reference: 'event:1',
    action: 'status',
    actor: { name: 'Alex' },
    occurredAt: date,
    changes: [{ field: 'status', previous: 'in_progress', current: 'review' }],
  },
  {
    reference: null,
    action: 'tags',
    actor: null,
    occurredAt: date,
    changes: [
      { field: 'tags', current: ['release'] },
      { field: 'tags', previous: ['release'], current: null },
    ],
  },
];

let root: Root;
let client: QueryClient;
const input = () => document.querySelector<HTMLInputElement>('[aria-label="New sub-task title"]');
const findButton = (label: string) =>
  [...document.querySelectorAll('button')].find((button) => button.textContent === label);

async function settle(until: () => boolean) {
  for (let i = 0; i < 100; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    if (until()) return;
  }
  throw new Error('Timed out waiting for task details');
}

async function render({
  manage = true,
  edit = true,
  create = true,
  parents = true,
  failFirst = false,
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const onOpen = vi.fn();
  const onTag = vi.fn();
  let detailReads = 0;
  const writes: RequestInit[] = [];
  const legacy: string[] = [];
  const children = [
    {
      ...task,
      reference: reference(9),
      title: 'Existing child',
      status: 'done',
      parent: task.reference,
    },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(input, 'https://example.test');
      if (pathname === '/api/bootstrap')
        return Response.json({
          permissions: ['tasks.view', 'tasks.comment', ...(manage ? ['tasks.manage'] : [])],
        });
      if (!pathname.startsWith('/api/task-service/v1/')) legacy.push(pathname);
      if (pathname.endsWith('/capabilities'))
        return Response.json({
          capabilities: { parentTasks: parents, sprints: true },
          mutations: { create, update: true, comment: true },
        });
      if (pathname.endsWith('/projects')) return Response.json({ projects: [project] });
      if (pathname.endsWith('/principals')) return Response.json({ principals: [] });
      if (pathname.endsWith('/sprints')) return Response.json({ sprints: [] });
      if (pathname.endsWith('/tasks/key%3A8')) {
        detailReads++;
        return Response.json({
          task,
          access: { canEdit: edit, canComment: false },
          history: searchParams.get('history') === 'true' ? history : [],
        });
      }
      if (pathname.endsWith('/tasks') && init?.method === 'POST') {
        writes.push(init);
        if (failFirst && writes.length === 1) return Response.json({}, { status: 503 });
        const child = {
          ...task,
          reference: reference(10),
          parent: task.reference,
          title: 'New child',
        };
        children.push(child);
        return Response.json({ value: { task: child } }, { status: 201 });
      }
      if (pathname.endsWith('/tasks') && searchParams.get('parent') === task.reference.native) {
        return Response.json({ tasks: children, nextCursor: null });
      }
      return Response.json({ error: 'not_found' }, { status: 404 });
    }),
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(document.createElement('div'));
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(TaskDetail, {
          taskKey: task.reference.native,
          onClose: vi.fn(),
          onOpen,
          onTag,
        }),
      ),
    ),
  );
  await settle(() =>
    parents ? !!findButton('T-9 · Existing child') : !!document.querySelector('.task-activity'),
  );
  return { writes, legacy, onOpen, onTag, detailReads: () => detailReads };
}

afterEach(() => {
  act(() => root?.unmount());
  client?.clear();
  vi.unstubAllGlobals();
});

it('links exact tags, parent, both dependency directions and children, and shows per-field history', async () => {
  const { onOpen, legacy, onTag, detailReads } = await render();
  expect(client.getQueryData(['task', task.reference.native])).toMatchObject({
    revision: task.revision,
    sprint: { key: 's1', state: 'active' },
    sprints: [{ key: 's1', state: 'active' }],
    dependencies: task.dependencies,
    tags: ['region:east,west & north'],
  });
  const link = document.querySelector<HTMLAnchorElement>('a.label-chip');
  expect(link?.textContent).toBe('region:east,west & north');
  expect(new URL(link?.href ?? '').searchParams.get('label')).toBe(
    tagFilter('region:east,west & north'),
  );
  await settle(() => document.body.textContent?.includes('First (s1)') === true);
  expect(detailReads()).toBe(1);
  act(() => link?.click());
  expect(onTag).toHaveBeenCalledWith(tagFilter('region:east,west & north'));
  expect(document.body.textContent).toContain('Blocked byT-2');
  expect(document.body.textContent).toContain('BlocksT-3');
  expect(document.body.textContent).toContain('Related (inbound)');
  expect(document.body.textContent).toContain('Sub-task (outbound)');
  for (const label of ['T-7', 'T-2', 'T-3', 'T-4', 'T-5', 'T-9 · Existing child']) {
    act(() => findButton(label)?.click());
  }
  expect(onOpen.mock.calls).toEqual([7, 2, 3, 4, 5, 9].map((id) => [reference(id).native]));
  const changes = [...document.querySelectorAll('.task-activity li')].map(
    (item) => item.textContent,
  );
  expect(changes).toEqual(['StatusIn progress→In review', 'Tags—→release', 'Tagsrelease→None']);
  expect(document.querySelector('[aria-label="Complete Existing child"]')).toBeNull();
  expect(document.querySelector('[aria-label="Add a comment"]')).toBeNull();
  expect(legacy).toEqual([]);
});

it('creates an open child with an idempotent retry, then refreshes the parent list', async () => {
  const { writes, legacy } = await render({ failFirst: true });
  const field = input();
  if (!field) throw new Error('Missing new sub-task title');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      field,
      ' New child ',
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => findButton('Add sub-task')?.click());
  await settle(() => !!document.querySelector('[role=alert]'));
  expect(field.value).toBe(' New child ');
  act(() => findButton('Add sub-task')?.click());
  await settle(() => !!findButton('T-10 · New child'));
  expect(writes).toHaveLength(2);
  const keys = writes.map((write) => new Headers(write.headers).get('Idempotency-Key'));
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
  expect(JSON.parse(String(writes[1]?.body))).toEqual({
    title: 'New child',
    description: '',
    status: 'open',
    priority: 'medium',
    assignee: null,
    dueDate: null,
    projects: ['project:operations'],
    parent: 'key:8',
  });
  expect(field.value).toBe('');
  expect(document.body.textContent).toContain('1/2');
  expect(legacy).toEqual([]);
});

it.each([{ manage: false }, { edit: false }, { create: false }, { parents: false }])(
  'withholds creation without all required permissions and capabilities (%j)',
  async (options) => {
    const { writes } = await render(options);
    expect(input()).toBeNull();
    expect(writes).toHaveLength(0);
    if ('parents' in options) expect(document.body.textContent).not.toContain('Sub-tasks');
  },
);
