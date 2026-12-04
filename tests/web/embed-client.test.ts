// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

const clear = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../web/src/offline/queue', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  clearOfflineData: clear,
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  clear.mockClear();
});
it('clears offline data and rejects a framed 401 while embed config never resolves', async () => {
  const dispatchEvent = vi.fn();
  vi.stubGlobal('window', { top: {}, parent: { postMessage: vi.fn() }, dispatchEvent });
  const fetchMock = vi.fn(async (path: string) => {
    if (path === '/api/embed-config') return new Promise<Response>(() => {});
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  });
  vi.stubGlobal('fetch', fetchMock);
  const { request } = await import('../../web/src/api/client');
  await expect(request('/api/me')).rejects.toMatchObject({ status: 401 });
  expect(clear).toHaveBeenCalledOnce();
  expect(dispatchEvent).toHaveBeenCalledOnce();
  expect(clear.mock.invocationCallOrder[0]).toBeLessThan(
    dispatchEvent.mock.invocationCallOrder[0] ?? 0,
  );
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/embed-config',
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
});
