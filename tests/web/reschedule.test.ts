// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { useRescheduleTasks } from '../../web/src/api/queries';
import type { TaskSummary } from '../../web/src/api/types';
import { ownOverdueTasks, rescheduleTasks } from '../../web/src/tasks/reschedule';

function row(
  key: string,
  email: string | null,
  status = 'not_started',
  dueDate = '2026-11-30',
): TaskSummary {
  return {
    key,
    version: 7,
    status,
    dueDate,
    assignee: email ? { email, name: email } : null,
  } as TaskSummary;
}

describe('scoped overdue rescheduling', () => {
  it('excludes teammates, agents, unassigned, completed and not-overdue work', () => {
    const tasks = [
      row('mine', 'ME@example.org'),
      row('team', 'team@example.org'),
      row('agent', 'agent@example.org'),
      row('none', null),
      row('done', 'me@example.org', 'done'),
      row('cancelled', 'me@example.org', 'cancelled'),
      row('today', 'me@example.org', 'blocked', '2026-12-01'),
    ];
    expect(ownOverdueTasks(tasks, 'me@example.org', '2026-12-01').map((task) => task.key)).toEqual([
      'mine',
    ]);
    expect(ownOverdueTasks(tasks, undefined, '2026-12-01')).toEqual([]);
  });

  it('retains per-task failures and continues with the remaining work', async () => {
    const update = vi.fn(async (task: TaskSummary) => {
      if (task.key === 'stale') throw new Error('Version conflict; refresh first.');
    });
    const result = await rescheduleTasks(
      [row('first', null), row('stale', null), row('last', null)],
      '2026-12-01',
      update,
    );
    expect(result).toEqual({
      succeeded: 2,
      errors: [{ key: 'stale', message: 'Version conflict; refresh first.' }],
    });
    expect(update).toHaveBeenCalledTimes(3);
  });

  it.runIf(tenantProfile.tasks.apiMode === 'legacy')(
    'sends observed versions and invalidates only once after partial failure',
    async () => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      const requests: { key: string; version: string | null }[] = [];
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const key = String(input).split('/').at(-1) ?? '';
        requests.push({ key, version: new Headers(init?.headers).get('If-Match') });
        if (key === 'stale') return Response.json({ error: 'version_conflict' }, { status: 409 });
        return Response.json({ task: row(key, 'me@example.org') });
      });
      vi.stubGlobal('fetch', fetchMock);
      const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
      const invalidate = vi.spyOn(client, 'invalidateQueries');
      const container = document.createElement('div');
      const root = createRoot(container);
      let mutation: ReturnType<typeof useRescheduleTasks> | undefined;
      function Harness() {
        mutation = useRescheduleTasks();
        return null;
      }
      try {
        await act(async () => {
          root.render(createElement(QueryClientProvider, { client }, createElement(Harness)));
        });
        let result: Awaited<ReturnType<typeof rescheduleTasks>> | undefined;
        await act(async () => {
          result = await mutation?.mutateAsync({
            tasks: [
              row('one', 'me@example.org'),
              row('stale', 'me@example.org'),
              row('three', 'me@example.org'),
            ],
            dueDate: '2026-12-01',
          });
        });
        expect(requests).toEqual([
          { key: 'one', version: '"7"' },
          { key: 'stale', version: '"7"' },
          { key: 'three', version: '"7"' },
        ]);
        expect(result?.succeeded).toBe(2);
        expect(result?.errors[0]?.key).toBe('stale');
        expect(result?.errors[0]?.message).toBeTruthy();
        expect(invalidate).toHaveBeenCalledTimes(1);
      } finally {
        await act(async () => root.unmount());
        client.clear();
        vi.unstubAllGlobals();
      }
    },
  );
});
