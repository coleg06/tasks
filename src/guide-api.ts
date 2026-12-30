import type { Hono } from 'hono';
import { tenantProfile } from '../shared/tenant-profile';
import { TASKS_RELEASE_VERSION } from '../shared/version';
import type { TaskAppEnv } from './app-env';
import type { Env } from './env';
import { mcpAvailability, mcpConfigurationProblems } from './mcp/config';
import { tenantRuntimeAdapters } from './runtime/tenant-adapters';

export type Endpoint = { method: string; path: string };

// Read the registered integration routes after application initialization. No adapter calls,
// request headers, account records or handler objects belong in the public reference.
export function apiReference(app: Hono<TaskAppEnv>, env: Env) {
  const personal = tenantProfile.tasks.apiMode === 'legacy';
  const mcp =
    personal &&
    tenantProfile.agent.enabled &&
    mcpAvailability(env) === 'enabled' &&
    mcpConfigurationProblems(env).length === 0;
  const writer = Boolean(tenantRuntimeAdapters.createTaskBackend);
  const directory = Boolean(tenantRuntimeAdapters.createTaskDirectoryBackend);
  const service = '/api/task-service/v1';

  function endpoints(prefix: string) {
    const unique = new Map<string, Endpoint>();
    for (const { method, path } of app.routes) {
      if (!path.startsWith(`${prefix}/`) || path.includes('*') || method === 'ALL') continue;
      if (path.endsWith('/count/stream') && !env.REALTIME_HUB?.subscribeCount) continue;
      if (prefix === service) {
        if (method !== 'GET' && !writer) continue;
        if (
          !directory &&
          ['/projects', '/principals', '/sprints'].includes(path.slice(prefix.length))
        )
          continue;
      }
      unique.set(`${method} ${path}`, { method, path });
    }
    return [...unique.values()];
  }

  return {
    schemaVersion: 1,
    version: TASKS_RELEASE_VERSION,
    instructions:
      'Send requests to this site. Replace parameters like :reference with URL-encoded values. Check task service capabilities before writing. Your permissions and enabled modules still apply.',
    capabilities: `${service}/capabilities`,
    interfaces: [
      {
        id: 'task-service',
        title: 'Task service API',
        guide: '/docs/service',
        enabled: true,
        auth: 'Sign in with a workspace identity that has task access.',
        description: 'Find tasks and check which changes your workspace supports.',
        endpoints: endpoints(service),
      },
      {
        id: 'personal',
        title: 'Personal API',
        guide: '/docs/api',
        enabled: personal,
        auth: 'Send your personal API key as a bearer token in the Authorization header.',
        description: 'Count or list your unfinished assignments and create private tasks.',
        endpoints: personal ? endpoints('/api/personal/v1') : [],
      },
      {
        id: 'mcp',
        title: 'MCP and agent API',
        guide: '/docs/mcp',
        enabled: mcp,
        auth: 'Use an MCP token and any gateway authentication required by this site.',
        description: 'Connect an AI client or use the agent HTTP routes.',
        endpoints: mcp ? [{ method: 'POST', path: '/mcp' }, ...endpoints('/api/agent/v1')] : [],
      },
    ],
  };
}

export type Reference = ReturnType<typeof apiReference>;
