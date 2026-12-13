// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PortableSprintFilter } from '../../web/src/tasks/PortableSprintFilter';
import { PortableSprints } from '../../web/src/tasks/PortableSprints';

vi.mock('../../shared/tenant-profile', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../shared/tenant-profile')>();
  const profile = original.tenantProfile;
  return {
    ...original,
    tenantProfile: { ...profile, tasks: { ...profile.tasks, apiMode: 'portable' } },
  };
});

const base = '/api/task-service/v1';
const active = {
  reference: 'native:1',
  key: 'A',
  name: 'Alpha',
  status: 'active',
  archived: false,
  goal: null,
  startDate: null,
  endDate: null,
};
const archived = { ...active, reference: 'native:2', key: 'B', name: 'Beta', archived: true };
const open = { ...active, reference: 'native:3', key: 'C', name: 'Gamma', goal: 'Improve search' };
const retired = { ...active, reference: 'native:4', key: 'D', name: 'Delta', status: 'closed' };
const unknown = { ...active, reference: 'native:5', key: 'E', name: 'Other' };
const initial = [
  { reference: active.reference, role: 'stretch' },
  { reference: archived.reference, role: 'carryover' },
  { reference: retired.reference, role: 'committed' },
  { reference: unknown.reference },
];
type Membership = { reference: string; role?: string };
let root: Root;
let client: QueryClient;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  client = new QueryClient();
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function settle() {
  // Both the mutation and its refetches notify observers asynchronously.
  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(client.isFetching() + client.isMutating()).toBe(0);
  });
}

async function mount(
  options: {
    catalog?: 'unsupported' | 'cycle' | 'locked';
    rows?: Membership[] | null;
    canEdit?: boolean;
    taskAllowsEdit?: boolean;
    updates?: boolean;
    write?: 'conflict' | 'incomplete';
  } = {},
) {
  const writes: { body: unknown; headers: Headers }[] = [];
  const paths: string[] = [];
  let rows = options.rows === undefined ? initial : options.rows;
  let revision = 'observed';
  const detail = () => ({
    task: {
      reference: { native: 'key/2', display: 'T-2' },
      revision,
      sprints: rows?.map((row) => ({
        key: row.reference,
        name: row.reference,
        ...[active, archived, open, retired, unknown].find(
          (entry) => row.reference === entry.reference,
        ),
        ...row,
      })),
    },
    access: { canEdit: options.taskAllowsEdit ?? true },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      paths.push(path);
      if (path === `${base}/capabilities`) {
        return Response.json({
          capabilities: { sprints: true },
          mutations: { update: options.updates ?? true },
        });
      }
      if (path === `${base}/sprints?limit=200`) {
        if (options.catalog === 'unsupported')
          return Response.json({ error: 'directory_unsupported' }, { status: 405 });
        return Response.json({
          sprints: [
            active,
            { ...archived, blocksMembershipReplacement: options.catalog === 'locked' },
            retired,
          ],
          nextCursor: 'token:+/',
        });
      }
      if (path === `${base}/sprints?limit=200&cursor=token%3A%2B%2F`) {
        return Response.json({
          sprints: [open],
          nextCursor: options.catalog === 'cycle' ? 'token:+/' : null,
          total: 4,
        });
      }
      if (path.split('?')[0] !== `${base}/tasks/key%2F2`) throw new Error('Unexpected path');
      if (init?.method !== 'PATCH') return Response.json(detail());
      const body = JSON.parse(String(init.body));
      writes.push({ body, headers: new Headers(init.headers) });
      revision = `revision-${writes.length}`;
      if (options.write === 'conflict') {
        rows = [{ reference: open.reference, role: 'carryover' }];
        return Response.json({ error: 'revision_conflict', current: detail() }, { status: 409 });
      }
      rows = options.write === 'incomplete' ? [] : body.sprints;
      return Response.json({ outcome: 'updated', value: detail() });
    }),
  );
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(PortableSprints, { taskKey: 'key/2', canEdit: options.canEdit ?? true }),
      ),
    );
  });
  await settle();
  return { writes, paths };
}

async function choose(label: string, value: string) {
  const select = document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
  if (!select) throw new Error(`Missing ${label}`);
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
}

it('uses all pages and native references, preserving every unrelated role and archived entry', async () => {
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const { writes, paths } = await mount();
  expect(document.body.textContent).toContain('Archived');
  expect(document.querySelectorAll('button[aria-label^="Remove"]')).toHaveLength(1);
  expect(document.querySelectorAll('select[aria-label="Sprint to add"] option')).toHaveLength(2);
  await choose('Sprint to add', open.reference);
  expect(document.body.textContent).toContain('Improve search');
  await choose('New sprint role', 'carryover');
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button.button-primary')?.click(),
  );
  await settle();
  const added = { reference: open.reference, role: 'carryover' };
  expect(writes[0]?.body).toEqual({ sprints: [...initial, added] });
  expect(writes[0]?.headers.get('X-Task-Revision')).toBe('observed');
  expect(writes[0]?.headers.get('Idempotency-Key')).toBeTruthy();
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['task', 'key/2'] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['tasks'] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['sprints'] });
  await choose('Role in Alpha', 'committed');
  expect(writes[1]?.body).toEqual({
    sprints: [{ reference: active.reference, role: 'committed' }, ...initial.slice(1), added],
  });
  expect(writes[1]?.headers.get('X-Task-Revision')).toBe('revision-1');
  expect(writes[1]?.headers.get('Idempotency-Key')).not.toBe(
    writes[0]?.headers.get('Idempotency-Key'),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Remove from Alpha"]')?.click(),
  );
  await settle();
  expect(writes[2]?.body).toEqual({ sprints: [...initial.slice(1), added] });
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(paths.every((path) => path.startsWith(base))).toBe(true);
});

it('refetches on conflict without replaying a stale replacement', async () => {
  const { writes } = await mount({ write: 'conflict' });
  await choose('Role in Alpha', 'carryover');
  expect(writes).toHaveLength(1);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('task changed');
  expect(document.querySelector('select[aria-label="Role in Gamma"]')).toBeTruthy();
  expect(document.querySelector('select[aria-label="Role in Alpha"]')).toBeNull();
});

it('reports unexpected membership loss even after a successful HTTP response', async () => {
  await mount({ write: 'incomplete' });
  await choose('Role in Alpha', 'carryover');
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('Could not confirm');
});

it.each([
  { catalog: 'unsupported' as const },
  { catalog: 'cycle' as const },
  { updates: false },
  { canEdit: false },
  { taskAllowsEdit: false },
])('keeps memberships visible without editing for %o', async (options) => {
  const { writes } = await mount(options);
  expect(document.body.textContent).toContain('Beta');
  expect(document.body.textContent).toContain('carryover');
  expect(document.querySelector('select,button')).toBeNull();
  expect(writes).toHaveLength(0);
});

it.each([
  { rows: null },
  { rows: [...initial, ...initial] },
  { rows: [{ reference: active.reference, role: 'unexpected' }] },
])('never treats unloaded or ambiguous memberships as empty', async (options) => {
  await mount(options);
  expect(document.body.textContent).toContain('memberships are unavailable');
  expect(document.querySelector('select,button')).toBeNull();
});

it('allows a first membership when the backend explicitly returns an empty list', async () => {
  await mount({ rows: [] });
  expect(document.querySelector('select[aria-label="Sprint to add"]')).toBeTruthy();
  expect(document.body.textContent).toContain('No sprint memberships');
});

it('counts historical memberships toward the PATCH limit without truncating them', async () => {
  const history = Array.from({ length: 31 }, (_, index) => ({
    reference: `past:${index}`,
    role: 'carryover',
  }));
  const { writes } = await mount({ rows: [...history, { reference: active.reference }] });
  expect(document.querySelector('select[aria-label="Sprint to add"]')).toBeNull();
  await choose('Role in Alpha', 'stretch');
  expect(writes[0]?.body).toEqual({
    sprints: [...history, { reference: active.reference, role: 'stretch' }],
  });
});

it('groups empty and historical sprints and distinguishes reserved keys from no membership', async () => {
  const special = { ...open, key: 'none', startDate: '2026-05-01', endDate: '2026-05-08' };
  const onChange = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ sprints: [special, archived, retired] })),
  );
  await act(async () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(PortableSprintFilter, { selected: 'sprint:none', onChange }),
      ),
    ),
  );
  await settle();
  const select = document.querySelector('select');
  if (!select) throw new Error('missing sprint selector');
  expect(select.selectedOptions[0]?.textContent).toBe('Gamma (none)');
  expect([...select.querySelectorAll('optgroup')].map((group) => group.label)).toEqual([
    'Active',
    'Closed',
    'Archived',
  ]);
  expect(document.body.textContent).toContain('2026-05-01 – 2026-05-08 · Improve search');
  for (const value of ['none', 'sprint:B', '']) {
    act(() => {
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  expect(onChange.mock.calls).toEqual([['none'], ['sprint:B'], [undefined]]);
});

it('keeps all memberships visible and read only if a historical row blocks replacement', async () => {
  await mount({ catalog: 'locked' });
  expect(document.body.textContent).toContain('Beta (B)');
  expect(document.body.textContent).toContain('memberships to stay read only');
  expect(document.querySelector('select,button')).toBeNull();
});
