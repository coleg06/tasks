/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

it('excludes auth and API requests, refuses HTML assets, and reconstructs an offline shell', async () => {
  type FetchEvent = {
    request: { url: string; method: string; mode: string };
    respondWith: (response: Promise<Response>) => void;
  };
  const listeners = new Map<string, (event: FetchEvent) => void>();
  const put = vi.fn();
  const fetch = vi.fn(
    async () => new Response('<html>Sign in</html>', { headers: { 'Content-Type': 'text/html' } }),
  );
  const cache = {
    put,
    match: vi.fn(),
    keys: async () => [
      { url: 'https://tasks.example/assets/index-abc.js' },
      { url: 'https://tasks.example/assets/index-abc.css' },
    ],
  };
  runInNewContext(readFileSync('web/public/sw.js', 'utf8'), {
    self: {
      location: { origin: 'https://tasks.example' },
      addEventListener: (type: string, callback: (event: FetchEvent) => void) =>
        listeners.set(type, callback),
    },
    URL,
    Response,
    fetch,
    caches: { open: async () => cache },
  });
  const handler = listeners.get('fetch');
  if (!handler) throw new Error('Missing fetch handler');
  for (const path of ['/auth/login', '/auth/logout', '/api/tasks']) {
    const respondWith = vi.fn();
    handler({
      request: { url: `https://tasks.example${path}`, method: 'GET', mode: 'navigate' },
      respondWith,
    });
    expect(respondWith).not.toHaveBeenCalled();
  }
  let response: Promise<Response> | undefined;
  handler({
    request: { url: 'https://tasks.example/assets/index-abc.js', method: 'GET', mode: 'cors' },
    respondWith: (value) => {
      response = value;
    },
  });
  await response;
  expect(put).not.toHaveBeenCalled();
  fetch.mockRejectedValueOnce(new Error('offline'));
  handler({
    request: { url: 'https://tasks.example/', method: 'GET', mode: 'navigate' },
    respondWith: (value) => {
      response = value;
    },
  });
  expect((await response)?.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
  expect((await response)?.headers.get('X-Frame-Options')).toBe('DENY');
  expect(await (await response)?.text()).toContain('/assets/index-abc.js');
  expect(put).not.toHaveBeenCalled();
});
