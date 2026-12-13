import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../shared/tenant-profile', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../shared/tenant-profile')>();
  return {
    ...original,
    tenantProfile: {
      ...original.tenantProfile,
      tasks: {
        ...original.tenantProfile.tasks,
        apiMode: 'portable',
        workflow: ['backlog', 'open', 'done'],
      },
    },
  };
});

import { api } from '../../web/src/api/client';
import { viewLabels } from '../../web/src/api/types';

afterEach(() => vi.unstubAllGlobals());

describe('portable agenda compatibility', () => {
  it('labels open as all unfinished work and uses the observed revision even if the cache advances', async () => {
    const record = {
      reference: { native: 'PORTABLE-1', display: 'T-1' },
      revision: 'observed-revision',
      title: 'Portable task',
      status: 'backlog',
      priority: null,
      dueDate: '2026-11-30',
      completedAt: null,
      createdAt: '2026-11-01',
      updatedAt: '2026-11-01',
      projects: [{ reference: 'project:OPS', key: 'OPS', name: 'Operations', kind: 'shared' }],
    };
    let writtenRevision: string | null = null;
    let statuses: string | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          writtenRevision = new Headers(init.headers).get('X-Task-Revision');
          return Response.json({ error: 'version_conflict' }, { status: 409 });
        }
        statuses = new URL(String(input), 'http://tasks.invalid').searchParams.get('status');
        return Response.json({ tasks: [record], nextCursor: null });
      }),
    );
    expect(viewLabels.open).toBe('All Open Tasks');
    const observed = (await api.tasks({ view: 'open' }))[0];
    expect(String(statuses).split(',')).toContain('backlog');
    expect(observed).toBeDefined();
    record.revision = 'newer-revision';
    await api.tasks({ view: 'open' });
    await expect(
      api.patchTask('PORTABLE-1', { dueDate: '2026-12-01' }, observed),
    ).rejects.toMatchObject({ status: 409 });
    expect(writtenRevision).toBe('observed-revision');
  });
});
