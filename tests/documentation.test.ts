import { describe, expect, it } from 'vitest';
import { tenantProfile } from '../shared/tenant-profile';
import { TASKS_RELEASE_VERSION } from '../shared/version';
import { app } from '../src/app';
import type { Env } from '../src/env';
import type { Reference } from '../src/guide-api';
import { tenantRuntimeAdapters } from '../src/runtime/tenant-adapters';
import { testOrigins } from './support/origins';

const env = {
  ENVIRONMENT: 'dev',
  ASSETS: { fetch: async () => new Response('asset') },
} as unknown as Env;
describe('documentation for users and agents', () => {
  const get = (path: string) =>
    app.request(testOrigins.development + path, {}, { ...env, TASKS_MCP_ENABLED: 'false' });
  it('serves HTML and matching machine-readable guides without an account or application data', async () => {
    const home = await get('/docs');
    expect(home.status).toBe(200);
    expect(home.headers.get('content-type')).toContain('text/html');
    expect(home.headers.get('content-security-policy')).toContain("default-src 'none'");
    const html = await home.text();
    expect(html).toContain('<h1>Tasks documentation</h1>');
    expect(html).toContain('Getting started');
    expect(html).toContain('/docs/api.json');
    expect(html).not.toContain('<script');
    expect((await get('/docs/')).status).toBe(200);
    const index = await (await get('/llms.txt')).text();
    const full = await (await get('/llms-full.txt')).text();
    expect(index).toContain(TASKS_RELEASE_VERSION);
    const paths = Array.from(
      index.matchAll(/\((\/docs\/[a-z]+\.md)\)/g),
      (match) => match[1] ?? '',
    );
    expect(paths.length).toBeGreaterThanOrEqual(10);
    expect(await (await get('/docs.md')).text()).toBe(index);
    for (const path of paths) {
      const doc = await get(path);
      expect(doc.headers.get('content-type')).toContain('text/markdown');
      const markdown = await doc.text();
      expect(full).toContain(markdown);
      const page = await (await get(path.slice(0, -3))).text();
      expect(page).toContain(markdown.split('\n')[0]?.slice(2));
      expect(page).toContain(`href="${path}"`);
    }
    expect(full).toContain('/api/personal/v1/tasks/count?due=through_today');
    expect(full).toContain('is unavailable on this site');
    expect((await get('/docs/unknown.md')).status).toBe(404);
  });

  it('matches request examples and treats search input as text', async () => {
    const result = await (await get('/docs?q=through_today')).text();
    expect(result).toContain('Personal API →');
    expect(result).not.toContain('Getting started →');
    const empty = await (await get('/docs?q=%22%3E%3Cscript%3E')).text();
    expect(empty).not.toContain('<script>');
    expect(empty).toContain('No guides matched');
  });
});

describe('site API reference', () => {
  const request = (path: string, enabled = false) =>
    app.request(
      testOrigins.development + path,
      {},
      {
        ...env,
        TASKS_MCP_ENABLED: String(enabled),
        TASKS_MCP_AUTH_MODE: 'token',
      },
    );
  const personal = tenantProfile.tasks.apiMode === 'legacy';
  it('lists only the supported integration paths without running a backend or exposing account routes', async () => {
    const response = await request('/docs/api.json');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    const catalog = (await response.json()) as Reference;
    expect(catalog.schemaVersion).toBe(1);
    expect(catalog.version).toBe(TASKS_RELEASE_VERSION);
    expect(catalog.capabilities).toBe('/api/task-service/v1/capabilities');
    const routes = catalog.interfaces.flatMap((entry) =>
      entry.endpoints.map((route) => `${route.method} ${route.path}`),
    );
    expect(new Set(routes).size).toBe(routes.length);
    expect(routes).toContain('GET /api/task-service/v1/capabilities');
    expect(routes).toContain('GET /api/task-service/v1/tasks');
    expect(routes.includes('GET /api/task-service/v1/projects')).toBe(
      Boolean(tenantRuntimeAdapters.createTaskDirectoryBackend),
    );
    expect(routes.includes('PATCH /api/task-service/v1/tasks/:reference')).toBe(
      Boolean(tenantRuntimeAdapters.createTaskBackend),
    );
    expect(routes.includes('GET /api/personal/v1/tasks/count')).toBe(personal);
    expect(routes.includes('GET /api/personal/v1/tasks')).toBe(personal);
    expect(routes).not.toContain('GET /api/personal/v1/tasks/count/stream');
    expect(routes.includes('POST /api/personal/v1/tasks')).toBe(personal);
    expect(routes.join(' ')).not.toMatch(/agent|mcp|account|auth|admin|session|\*|ALL/);
    const reference = await (await request('/docs/reference.md')).text();
    for (const route of routes) expect(reference).toContain(route);
    const results = await (
      await request('/docs?q=GET+%2Fapi%2Ftask-service%2Fv1%2Fcapabilities')
    ).text();
    expect(results).toContain('API reference →');
  });

  it('includes the MCP transport and agent routes only when the instance makes them available', async () => {
    const enabled = personal && tenantProfile.agent.enabled;
    const catalog = (await (await request('/docs/api.json', true)).json()) as Reference;
    const mcp = catalog.interfaces.find((item) => item.guide === '/docs/mcp');
    expect(mcp?.enabled).toBe(enabled);
    if (enabled) {
      expect(mcp?.endpoints).toContainEqual({ method: 'POST', path: '/mcp' });
      expect(mcp?.endpoints).toContainEqual({ method: 'GET', path: '/api/agent/v1/tasks' });
    } else expect(mcp?.endpoints).toEqual([]);
    const guide = await (await request('/docs/mcp.md', true)).text();
    expect(guide.includes('is unavailable on this site')).toBe(!enabled);
    const reference = await (await request('/docs/reference', true)).text();
    expect(reference.includes('/api/agent/v1/tasks')).toBe(enabled);
  });
});
