// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cacheRead,
  clearOfflineData,
  enqueueMutation,
  pendingMutations,
  readCached,
  replayMutations,
  setOfflineAccount,
} from '../../web/src/offline/queue';

beforeEach(async () => {
  await clearOfflineData();
  setOfflineAccount('alice');
});
const create = () =>
  enqueueMutation({
    kind: 'createTask',
    path: '/api/tasks',
    method: 'POST',
    body: { title: 'Test', projectKey: 'A' },
  });
describe('offline mutation queue', () => {
  it('persists stable mutation keys and replays FIFO exactly once', async () => {
    const first = await create();
    const second = await create();
    const send = vi.fn(async (_item: unknown) => {});
    const invalidate = vi.fn();
    expect(first.body.mutationKey).toBe(first.id);
    await Promise.all([replayMutations(send, invalidate), replayMutations(send, invalidate)]);
    expect(send.mock.calls.map((args) => args[0])).toEqual([first, second]);
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(await pendingMutations()).toEqual([]);
  });
  it('retains a failed head and its idempotency key for retry', async () => {
    const first = await create();
    await create();
    const send = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    await expect(replayMutations(send, () => {})).rejects.toThrow('offline');
    expect(await pendingMutations()).toHaveLength(2);
    await replayMutations(send, () => {});
    expect(send.mock.calls[0]?.[0]).toEqual(first);
    expect(send.mock.calls[1]?.[0]).toEqual(first);
  });
  it('isolates account reads and pending writes and clears them on signout', async () => {
    await create();
    await cacheRead('/api/tasks', ['private']);
    setOfflineAccount('bob');
    expect(await pendingMutations()).toEqual([]);
    expect(await readCached('/api/tasks')).toBeUndefined();
    await clearOfflineData();
    setOfflineAccount('alice');
    expect(await readCached('/api/tasks')).toBeUndefined();
    expect(await pendingMutations()).toEqual([]);
  });
  it('serializes concurrent appends and preserves provided mutation keys', async () => {
    await Promise.all(Array.from({ length: 10 }, create));
    expect(await pendingMutations()).toHaveLength(10);
    const item = await enqueueMutation({
      kind: 'createComment',
      method: 'POST',
      path: '/api/tasks/T/comments',
      body: { body: 'Hi', mutationKey: 'stable' },
    });
    expect(item.body.mutationKey).toBe('stable');
  });
});
