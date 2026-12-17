import { describe, expect, it, vi } from 'vitest';
import type { ResolvedIdentity, TaskDirectoryBackend, TaskSprint } from '../src/core/contracts';
import { createTaskServiceApi } from '../src/task-service/api';

const viewer = {
  principal: { reference: 'user:7', name: 'Viewer', kind: 'human', email: null },
  permissions: ['tasks.view'],
} satisfies ResolvedIdentity;
const archived = {
  reference: 'opaque:91',
  key: 'OLD',
  name: 'Past sprint',
  goal: 'Test a release',
  status: 'closed',
  startDate: '2026-06-01',
  endDate: '2026-06-07',
  archived: true,
} satisfies TaskSprint;

const directory: TaskDirectoryBackend = {
  listTaskPrincipals: vi.fn(),
  listTaskProjects: vi.fn(),
};
const dependencies = {
  createTaskReadBackend: vi.fn(),
  resolveIdentity: async () => viewer,
};

describe('portable sprint directory', () => {
  it('requires tasks.view before accessing the directory', async () => {
    const createTaskDirectoryBackend = vi.fn(() => directory);
    const resolveIdentity = vi.fn(async () => null);
    const api = createTaskServiceApi({
      ...dependencies,
      resolveIdentity,
      createTaskDirectoryBackend,
    });
    expect((await api.request('/sprints')).status).toBe(401);
    expect(resolveIdentity).toHaveBeenCalledWith(expect.anything(), 'tasks.view');
    expect(createTaskDirectoryBackend).not.toHaveBeenCalled();
  });

  it('keeps implementations without a sprint directory compatible', async () => {
    for (const extra of [{}, { createTaskDirectoryBackend: () => directory }]) {
      const api = createTaskServiceApi({ ...dependencies, ...extra });
      const response = await api.request('/sprints');
      expect(response.status).toBe(405);
      expect(await response.json()).toEqual({ error: 'directory_unsupported' });
    }
  });

  it('validates bounds, forwards identity and opaque cursor, and returns archived entries', async () => {
    const listTaskSprints = vi
      .fn<NonNullable<TaskDirectoryBackend['listTaskSprints']>>()
      .mockResolvedValueOnce({ values: [archived], nextCursor: 'cursor:next', total: 2 })
      .mockResolvedValueOnce({ values: [] });
    const api = createTaskServiceApi({
      ...dependencies,
      createTaskDirectoryBackend: () => ({ ...directory, listTaskSprints }),
    });
    for (const query of [
      'limit=201',
      'limit=0',
      'limit=1.5',
      'cursor=%20',
      `cursor=${'x'.repeat(1025)}`,
    ]) {
      expect((await api.request(`/sprints?${query}`)).status).toBe(400);
    }
    expect(listTaskSprints).not.toHaveBeenCalled();
    const response = await api.request('/sprints?limit=200&cursor=opaque%3A%2B%2F');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(listTaskSprints).toHaveBeenCalledWith(
      { limit: 200, cursor: 'opaque:+/' },
      { identity: viewer },
    );
    expect(await response.json()).toEqual({
      apiVersion: 'task-service/v1',
      sprints: [archived],
      nextCursor: 'cursor:next',
      total: 2,
    });
    expect(await (await api.request('/sprints')).json()).toEqual({
      apiVersion: 'task-service/v1',
      sprints: [],
      nextCursor: null,
    });
    expect(listTaskSprints).toHaveBeenLastCalledWith({ limit: 100 }, { identity: viewer });
  });
});

it('forwards the complete sprint replacement with its observed revision and reports conflicts', async () => {
  const manager = { ...viewer, permissions: ['tasks.view', 'tasks.manage'] };
  const resolveIdentity = vi.fn(async () => manager);
  const reference = { native: 'task:7', display: 'T-7', aliases: [] };
  const current = { task: { reference, revision: 'newer', sprints: [] } };
  const updateTask = vi.fn(async () => ({ outcome: 'conflict', current }));
  const capabilities = { sprints: true, durableIdempotency: true, optimisticConcurrency: true };
  const api = createTaskServiceApi({
    ...dependencies,
    resolveIdentity,
    createTaskBackend: vi.fn().mockReturnValue({
      capabilities,
      resolveProjectTaskReference: async () => ({ outcome: 'resolved', reference }),
      updateTask,
    }),
  });
  const sprints = [
    { reference: archived.reference, role: 'carryover' },
    { reference: 'opaque:92', role: 'stretch' },
    { reference: 'opaque:93' },
  ];
  const patch = (values: unknown[], key: string) =>
    api.request('/tasks/T-7', {
      method: 'PATCH',
      headers: { 'X-Task-Revision': 'observed', 'Idempotency-Key': key },
      body: JSON.stringify({ sprints: values }),
    });
  const response = await patch(sprints, 'edit-sprints');
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'revision_conflict', current });
  expect(resolveIdentity).toHaveBeenCalledWith(expect.anything(), 'tasks.manage');
  expect(updateTask).toHaveBeenCalledWith(
    reference.native,
    { sprints: sprints.map((row) => ({ ...row, key: row.reference, name: row.reference })) },
    expect.objectContaining({
      identity: manager,
      expectedRevision: 'observed',
      idempotencyKey: 'edit-sprints',
    }),
  );
  expect((await patch(Array(33).fill(sprints[0]), 'oversized')).status).toBe(400);
  capabilities.sprints = false;
  const unavailable = await patch(sprints, 'unsupported');
  expect(unavailable.status).toBe(400);
  expect(await unavailable.json()).toEqual({ error: 'unsupported_feature', feature: 'sprints' });
  expect(updateTask).toHaveBeenCalledTimes(1);
});
