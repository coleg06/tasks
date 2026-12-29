import { localDate } from '../../shared/local-date';
import { TASKS_RELEASE_VERSION } from '../../shared/version';
import { app } from '../../src/app';
import { CSRF_COOKIE } from '../../src/auth/cookies';
import { databasePort } from './database.mjs';
import { seed, visitor } from './seed.mjs';

export const browserDemo = true;
const origin = 'https://demo.invalid';
let env;
const proof = crypto.randomUUID();
// One ephemeral, read-only identity for this tab's in-memory MCP server.
const demoClient = {
  clientId: 'browser-demo',
  name: 'Browser demo',
  role: 'Agent',
  runtime: 'browser',
  scope: 'read',
  token: crypto.randomUUID(),
};

export function startWorkspace(db, migrations) {
  db.exec('PRAGMA foreign_keys=ON');
  db.exec(migrations);
  seed(db, localDate());
  env = {
    DB: databasePort(db),
    ENVIRONMENT: 'local',
    FEATURE_MODULES: 'tasks,projects',
    RELEASE_SHA: TASKS_RELEASE_VERSION,
    TASKS_AUTH_MODE: 'trusted-upstream',
    TASKS_TRUSTED_UPSTREAM_EMAIL_HEADER: 'X-Demo-User',
    TASKS_TRUSTED_UPSTREAM_TRUST: 'proxy-replaces-headers',
    TASKS_PUBLIC_ORIGIN: origin,
    TASKS_MCP_ENABLED: 'true',
    TASKS_MCP_AUTH_MODE: 'token',
    TASKS_MCP_CREDENTIALS_JSON: JSON.stringify({ version: 1, credentials: [demoClient] }),
    ASSETS: { fetch: () => Response.json({ error: 'not_found' }, { status: 404 }) },
  };
}

// This is an in-process call, never a network request. Only the demo entry imports the app.
// A browser Request filters Cookie and Origin. The in-memory proxy supplies them to Hono only.
export async function sendRequest(path, init = {}) {
  const url = new URL(path, origin);
  if (url.origin !== origin || !url.pathname.startsWith('/api/'))
    throw new Error('Demo route unavailable');
  const request = new Request(url, init);
  const headers = new Headers(request.headers);
  // Supply the exact byte count so the body limiter can validate JSON in place.
  // Reconstructing a stream as a browser Request would discard the local proxy headers.
  if (typeof init.body === 'string') {
    headers.set('Content-Length', String(new TextEncoder().encode(init.body).byteLength));
  }
  headers.set('X-Demo-User', visitor);
  headers.set('Origin', origin);
  headers.set('Cookie', `${CSRF_COOKIE}=${proof}`);
  headers.set('X-CSRF-Token', proof);
  Object.defineProperty(request, 'headers', { value: headers });
  return app.fetch(request, env, { waitUntil: (work) => void work.catch(() => {}) });
}

// Exercise the real tool handlers and sample database through a local JSON-RPC request.
// No remote listener exists and we never include the internal request headers in the result.
export async function callTool(name, args) {
  if (!['task_summary', 'task_list', 'task_search', 'task_get'].includes(name))
    throw new Error('Unknown example');
  const request = new Request(new URL('/mcp', origin), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18',
      Authorization: `Bearer ${demoClient.token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const response = await app.fetch(request, env, {
    waitUntil: (work) => void work.catch(() => {}),
  });
  const body = await response.text();
  const data = response.headers.get('content-type')?.includes('text/event-stream')
    ? body
        .split('\n')
        .find((line) => line.startsWith('data: '))
        ?.slice(6)
    : body;
  const reply = JSON.parse(data);
  if (!response.ok || reply.error || !reply.result) throw new Error('Tool call failed');
  return reply.result.structuredContent ?? reply.result.content[0].text;
}
