// Only explicitly public, same-origin assets. API and auth never enter CacheStorage.
const cacheName = 'tasks-static-v1';
function cacheable(response, path) {
  const type = response.headers.get('content-type') || '';
  const expected = path.endsWith('.js')
    ? /(?:java|ecma)script/i
    : path.endsWith('.css')
      ? /text\/css/i
      : path.endsWith('.svg')
        ? /image\/svg\+xml/i
        : /application\/(?:manifest\+)?json/i;
  return (
    response.ok &&
    !response.redirected &&
    expected.test(type) &&
    !/no-store|private/i.test(response.headers.get('cache-control') || '')
  );
}
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith('tasks-static-') && key !== cacheName) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/auth') ||
    url.pathname.startsWith('/api')
  )
    return;
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(async () => {
        const cache = await caches.open(cacheName);
        const urls = (await cache.keys()).map((request) => new URL(request.url).pathname);
        const script = urls.find((path) => /^\/assets\/index-[a-zA-Z0-9_-]+\.js$/.test(path));
        if (!script)
          return new Response('Connect once to make Tasks available offline.', { status: 503 });
        const styles = urls
          .filter((path) => /^\/assets\/[a-zA-Z0-9_-]+\.css$/.test(path))
          .map((path) => `<link rel="stylesheet" href="${path}">`)
          .join('');
        // Reconstruct only the public app shell; authenticated HTML is never cached.
        return new Response(
          `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tasks</title>${styles}</head><body><div id="root"></div><script type="module" src="${script}"></script></body></html>`,
          {
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
              'Content-Security-Policy': "frame-ancestors 'none'",
              'X-Frame-Options': 'DENY',
            },
          },
        );
      }),
    );
    return;
  }
  if (
    !(
      url.pathname.startsWith('/assets/') ||
      ['/manifest.webmanifest', '/task-icon.svg'].includes(url.pathname)
    )
  )
    return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName);
      try {
        const response = await fetch(event.request);
        if (response.type === 'basic' && cacheable(response, url.pathname))
          await cache.put(event.request, response.clone());
        return response;
      } catch (error) {
        const saved = await cache.match(event.request);
        if (saved) return saved;
        throw error;
      }
    })(),
  );
});
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'CACHE_ASSETS' || !Array.isArray(event.data.paths)) return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      for (const path of event.data.paths) {
        if (typeof path !== 'string' || !/^\/assets\/[a-zA-Z0-9_-]+\.(js|css)$/.test(path))
          continue;
        try {
          const response = await fetch(path, { credentials: 'omit' });
          if (cacheable(response, path)) await cache.put(path, response);
        } catch {
          /* Online reload will try again. */
        }
      }
    })(),
  );
});
