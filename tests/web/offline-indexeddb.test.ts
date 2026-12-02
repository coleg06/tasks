// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
});
it('commits reads and queue writes to IndexedDB across module reloads', async () => {
  const data = new Map<string, unknown>();
  const open = vi.fn(() => {
    const request = {} as { result: unknown; onsuccess: () => void };
    request.result = {
      transaction: () => {
        const transaction = {
          oncomplete: () => {},
          objectStore: () => ({
            get: (key: string) => ({ result: structuredClone(data.get(key)) }),
            put: (value: unknown, key: string) => {
              data.set(key, structuredClone(value));
              return {};
            },
            delete: (key: string) => {
              data.delete(key);
              return {};
            },
            clear: () => {
              data.clear();
              return {};
            },
          }),
        };
        setTimeout(() => transaction.oncomplete(), 0);
        return transaction;
      },
    };
    setTimeout(() => request.onsuccess(), 0);
    return request;
  });
  vi.stubGlobal('indexedDB', { open });
  vi.resetModules();
  const first = await import('../../web/src/offline/queue');
  first.setOfflineAccount('alice');
  const item = await first.enqueueMutation({
    kind: 'createTask',
    path: '/api/tasks',
    method: 'POST',
    body: { title: 'Persistent', projectKey: 'A' },
  });
  await first.cacheRead('/api/tasks', ['saved']);
  vi.resetModules();
  const second = await import('../../web/src/offline/queue');
  second.setOfflineAccount('alice');
  expect(await second.pendingMutations()).toEqual([item]);
  expect(await second.readCached('/api/tasks')).toEqual(['saved']);
  expect(item.body).toMatchObject({
    description: '',
    status: 'not_started',
    taskTypes: [],
    mutationKey: item.id,
  });
  expect(open).toHaveBeenCalledTimes(2);
  await second.clearOfflineData();
});
