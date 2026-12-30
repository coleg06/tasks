// Boots the built self-hosted server (dist/server.js) from an empty directory with SQLite and
// filesystem storage, without Docker, and proves the documented contract:
//   - migrations apply from empty and are idempotent;
//   - the UI and /readyz are served;
//   - session sign-in fails closed without its configuration, and redirects to Google with it;
//   - trusted-upstream sign-in fails closed without its configuration, and with it authenticates
//     only the configured header, bootstrapping the configured first administrator;
//   - MCP is off on a fresh install, refuses to start misconfigured, and in token mode (credential
//     made by the shipped credential command, no gateway secret) a dependency-free MCP client initializes,
//     lists tools, and reads and writes a task;
//   - native discovery requires explicit opt-in; signed-in owners can issue, use and revoke personal MCP tokens.
// Run after `npm run build`. No secrets are read; every credential below is generated here.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const root = process.cwd();
const imageConfig = process.env.TASKS_IMAGE_SMOKE_CONFIG
  ? JSON.parse(readFileSync(process.env.TASKS_IMAGE_SMOKE_CONFIG, 'utf8'))
  : null;
const imageEnv = Object.fromEntries(
  (imageConfig?.Env ?? []).map((item) => {
    const index = item.indexOf('=');
    return [item.slice(0, index), item.slice(index + 1)];
  }),
);
const launch = imageConfig
  ? [...imageConfig.Entrypoint, ...imageConfig.Cmd]
  : [process.execPath, resolve(root, 'dist/server.js')];
const migrate = resolve(root, 'dist/migrate.js');
const work = mkdtempSync(join(tmpdir(), 'tasks-smoke-'));
const failures = [];

function check(condition, message) {
  if (!condition) failures.push(message);
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${message}`);
}

function baseEnv(extra = {}) {
  const path = process.env.PATH ?? '';
  return {
    ...imageEnv,
    PATH: imageEnv.PATH ?? path,
    ENVIRONMENT: 'production',
    RELEASE_SHA: 'smoke',
    TASKS_DATASTORE: 'sqlite',
    TASKS_SQLITE_PATH: imageConfig ? '/data/tasks.db' : join(work, 'tasks.db'),
    TASKS_OBJECT_STORE: 'filesystem',
    TASKS_OBJECT_STORE_PATH: imageConfig ? '/data/objects' : join(work, 'objects'),
    TASKS_MIGRATIONS_DIR: resolve(root, 'migrations'),
    TASKS_SITE_HOST: '127.0.0.1',
    TASKS_SCHEDULER: 'disabled',
    ...extra,
  };
}

async function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

function exitsNonZeroQuickly(env) {
  const result = spawnSync(launch[0], launch.slice(1), { env, encoding: 'utf8', timeout: 15_000 });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

async function start(extra) {
  const port = await freePort();
  const child = spawn(launch[0], launch.slice(1), {
    env: baseEnv({ TASKS_SITE_PORT: String(port), ...extra }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  const base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`server exited early: ${output.slice(0, 500)}`);
    try {
      const response = await fetch(`${base}/healthz`);
      if (response.ok) return { child, base };
    } catch {
      // not listening yet
    }
    await sleep(100);
  }
  child.kill();
  throw new Error(`server did not start: ${output.slice(0, 500)}`);
}

async function stop({ child }) {
  child.kill('SIGTERM');
  for (let attempt = 0; attempt < 50 && child.exitCode === null; attempt += 1) await sleep(100);
  if (child.exitCode === null) child.kill('SIGKILL');
}

function mcpClient(base, token) {
  let sessionId;
  let rpcId = 0;
  async function rpc(method, params = {}, notification = false) {
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        'MCP-Protocol-Version': '2025-06-18',
        ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        ...(!notification ? { id: ++rpcId } : {}),
        method,
        params,
      }),
    });
    sessionId = response.headers.get('mcp-session-id') ?? sessionId;
    if (!response.ok) throw Error(`MCP ${method} failed: ${response.status}`);
    if (notification) {
      await response.body?.cancel();
      return;
    }
    const text = await response.text();
    const payload =
      text
        .split('\n')
        .find((line) => line.startsWith('data:'))
        ?.slice(5)
        .trim() ?? text;
    const message = JSON.parse(payload);
    if (message.error || message.id !== rpcId)
      throw Error(`MCP ${method} returned an invalid response`);
    return message.result;
  }

  return rpc;
}

// Check the deployed bundle through its HTTP port, using a freshly registered account.
async function checkLocalAccount() {
  const origin = 'https://tasks.example.org';
  const local = await start({
    TASKS_AUTH_MODE: 'local',
    TASKS_LOCAL_SIGNUP: 'enabled',
    TASKS_PUBLIC_ORIGIN: origin,
    FEATURE_MODULES: 'tasks,projects',
    SESSION_SECRET: randomBytes(32).toString('hex'),
  });
  try {
    const headers = { Origin: origin, 'Content-Type': 'application/json' };
    const signup = await fetch(`${local.base}/auth/local/signup`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        username: 'local-smoke',
        password: randomBytes(24).toString('hex'),
        timezone: 'UTC',
      }),
    });
    if (signup.status !== 201) throw Error(`Local signup failed: ${signup.status}`);
    const cookies = signup.headers.getSetCookie().map((value) => value.split(';')[0]);
    const csrf = cookies.find((value) => value.includes('_csrf='))?.split('=')[1];
    if (!csrf) throw Error('Missing CSRF cookie after signup');
    const browser = { ...headers, Cookie: cookies.join('; '), 'X-CSRF-Token': csrf };
    const keys = `${local.base}/api/account/api-keys`;
    const issued = await fetch(keys, {
      method: 'POST',
      headers: browser,
      body: JSON.stringify({ name: 'Smoke', scope: 'read_write', expiresInDays: 1 }),
    });
    if (issued.status !== 201) throw Error(`API key issuance failed: ${issued.status}`);
    const { token, id } = await issued.json();
    const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const tasks = `${local.base}/api/personal/v1/tasks`;
    const created = await fetch(tasks, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ title: 'Personal smoke', dueDate: '2020-01-01' }),
    });
    check(created.status === 201, 'a local signup can add a personal task using an API key');
    const count = await fetch(`${tasks}/count?due=through_today`, { headers: auth });
    check(
      count.ok && (await count.json()).count === 1,
      'the personal count includes the overdue task',
    );
    check(
      (await fetch(tasks, { headers: auth })).status === 403,
      'a create key cannot list task details',
    );
    const dashboard = await fetch(keys, {
      method: 'POST',
      headers: browser,
      body: JSON.stringify({ name: 'Dashboard', scope: 'read_tasks', expiresInDays: 1 }),
    });
    if (dashboard.status !== 201) throw Error('Dashboard key issuance failed');
    const read = await dashboard.json();
    const reader = { Authorization: `Bearer ${read.token}` };
    const page = await fetch(`${tasks}?due=through_today&limit=1`, { headers: reader });
    const list = await page.json();
    check(
      page.ok &&
        list.count === 1 &&
        list.tasks[0]?.title === 'Personal smoke' &&
        list.tasks[0].url.startsWith(`${origin}/?task=`) &&
        list.nextOffset === null,
      'a dashboard key lists the assignment with a link to this installation',
    );
    const stream = await fetch(`${tasks}/count/stream`, {
      headers: reader,
      signal: AbortSignal.timeout(10000),
    });
    const events = stream.body.getReader();
    try {
      let data = '';
      while (stream.ok && !data.includes('data:') && data.length < 1024) {
        const frame = await events.read();
        if (frame.done) break;
        data += new TextDecoder().decode(frame.value);
      }
      check(
        stream.ok && data.includes('event: count\ndata: {"count":1}'),
        'live counts work over HTTP',
      );
    } finally {
      await events.cancel();
    }
    await fetch(`${keys}/${read.id}`, { method: 'DELETE', headers: browser });
    const revoked = await fetch(`${keys}/${id}`, { method: 'DELETE', headers: browser });
    check(
      revoked.status === 204 && (await fetch(`${tasks}/count`, { headers: auth })).status === 401,
      'revoking the API key immediately stops polling',
    );
  } finally {
    await stop(local);
  }
}

try {
  // 1. Fail closed: production without any sign-in configuration refuses to start.
  const refusalPort = String(await freePort());
  const noSession = exitsNonZeroQuickly(baseEnv({ TASKS_SITE_PORT: refusalPort }));
  check(noSession.status !== 0, 'session mode without configuration refuses to start');
  check(
    /SESSION_SECRET|GOOGLE_CLIENT_ID/.test(noSession.output) &&
      !/GOOGLE_CLIENT_SECRET=|SESSION_SECRET=/.test(noSession.output),
    'the refusal names the missing variables and prints no values',
  );
  const noTrust = exitsNonZeroQuickly(
    baseEnv({ TASKS_SITE_PORT: refusalPort, TASKS_AUTH_MODE: 'trusted-upstream' }),
  );
  check(noTrust.status !== 0, 'trusted-upstream mode without configuration refuses to start');
  check(
    /TASKS_TRUSTED_UPSTREAM_EMAIL_HEADER/.test(noTrust.output) &&
      /TASKS_TRUSTED_UPSTREAM_TRUST/.test(noTrust.output),
    'the refusal names the missing trusted-upstream settings',
  );
  const badMode = exitsNonZeroQuickly(
    baseEnv({ TASKS_SITE_PORT: refusalPort, TASKS_AUTH_MODE: 'password' }),
  );
  check(badMode.status !== 0, 'an unknown TASKS_AUTH_MODE refuses to start');

  // 2. Migrate from empty with the standalone command, twice.
  const migrateEnv = baseEnv();
  const first = spawnSync(process.execPath, [migrate], { env: migrateEnv, encoding: 'utf8' });
  check(first.status === 0, 'migrations apply from an empty directory');
  const second = spawnSync(process.execPath, [migrate, '--status'], {
    env: migrateEnv,
    encoding: 'utf8',
  });
  check(second.status === 0, 'a second migrate run reports nothing pending');

  // 3. Session mode: UI, readiness and the Google redirect.
  const sessionEnv = {
    SESSION_SECRET: randomBytes(32).toString('hex'),
    GOOGLE_CLIENT_ID: 'smoke-client.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: randomBytes(16).toString('hex'),
    TASKS_HOSTED_DOMAIN: 'example.org',
    TASKS_INITIAL_ADMIN_EMAIL: 'admin@example.org',
    TASKS_PUBLIC_ORIGIN: 'https://tasks.example.org',
  };
  const session = await start(sessionEnv);
  try {
    const ready = await fetch(`${session.base}/readyz`);
    const readyBody = await ready.json();
    check(ready.status === 200 && readyBody.ok === true, '/readyz is ready after migration');
    const index = await fetch(session.base);
    const html = await index.text();
    check(index.status === 200 && html.includes('id="root"'), 'the web UI is served at /');
    const login = await fetch(`${session.base}/auth/login`, { redirect: 'manual' });
    const location = login.headers.get('location') ?? '';
    check(
      login.status === 302 && location.startsWith('https://accounts.google.com/'),
      'sign-in redirects to Google',
    );
    check(
      new URL(location).searchParams.get('hd') === 'example.org',
      'the hosted domain restriction is sent to Google',
    );
    check(
      new URL(location).searchParams.get('redirect_uri') ===
        'https://tasks.example.org/auth/callback',
      'the redirect URI uses TASKS_PUBLIC_ORIGIN',
    );
    const bootstrap = await fetch(`${session.base}/api/bootstrap`);
    check(bootstrap.status === 401, 'the API is closed without a session');
    const nativeOff = await fetch(`${session.base}/api/native/v1/discovery`);
    check(nativeOff.status === 404, 'native API discovery is off until explicitly enabled');
    const mcpOff = await fetch(`${session.base}/mcp`, { method: 'POST', body: '{}' });
    check(mcpOff.status === 404, 'a fresh install has MCP off: /mcp answers 404');
    const agentOff = await fetch(`${session.base}/api/agent/v1/tasks`);
    check(agentOff.status === 404, 'a fresh install has MCP off: the agent API answers 404');
  } finally {
    await stop(session);
  }

  // 3b. Without a hosted domain only the first administrator and pre-created users are admitted.
  const closed = await start({
    TASKS_AUTH_MODE: 'trusted-upstream',
    TASKS_TRUSTED_UPSTREAM_EMAIL_HEADER: 'X-Forwarded-Email',
    TASKS_TRUSTED_UPSTREAM_TRUST: 'proxy-replaces-headers',
    TASKS_INITIAL_ADMIN_EMAIL: 'admin@example.org',
  });
  try {
    const denied = await fetch(`${closed.base}/api/bootstrap`, {
      headers: { 'X-Forwarded-Email': 'stranger@example.org' },
    });
    check(denied.status === 403, 'default: an unknown address is denied when no domain is set');
    const first = await fetch(`${closed.base}/api/bootstrap`, {
      headers: { 'X-Forwarded-Email': 'admin@example.org' },
    });
    check(first.status === 200, 'default: the first administrator is still admitted');
  } finally {
    await stop(closed);
  }

  // 4. Trusted-upstream mode: only the configured header authenticates.
  const trusted = await start({
    TASKS_AUTH_MODE: 'trusted-upstream',
    TASKS_TRUSTED_UPSTREAM_EMAIL_HEADER: 'X-Forwarded-Email',
    TASKS_TRUSTED_UPSTREAM_NAME_HEADER: 'X-Forwarded-User',
    TASKS_TRUSTED_UPSTREAM_TRUST: 'proxy-replaces-headers',
    TASKS_HOSTED_DOMAIN: 'example.org',
    TASKS_INITIAL_ADMIN_EMAIL: 'admin@example.org',
  });
  try {
    const anonymous = await fetch(`${trusted.base}/api/bootstrap`);
    check(
      anonymous.status === 401,
      'trusted-upstream: a request without the header is unauthenticated',
    );
    const wrongHeader = await fetch(`${trusted.base}/api/bootstrap`, {
      headers: { 'X-Authentik-Email': 'admin@example.org' },
    });
    check(
      wrongHeader.status === 401,
      'trusted-upstream: a header that is not configured is ignored',
    );
    const foreign = await fetch(`${trusted.base}/api/bootstrap`, {
      headers: { 'X-Forwarded-Email': 'admin@elsewhere.test' },
    });
    check(
      foreign.status === 401,
      'trusted-upstream: an email outside the hosted domain is rejected',
    );
    const stranger = await fetch(`${trusted.base}/api/bootstrap`, {
      headers: { 'X-Forwarded-Email': 'someone@example.org' },
    });
    const strangerBody = await stranger.json();
    check(
      stranger.status === 200 && !strangerBody.permissions?.includes('tasks.manage'),
      'trusted-upstream: another user in the domain gets a personal workspace and no administration',
    );
    const admin = await fetch(`${trusted.base}/api/bootstrap`, {
      headers: { 'X-Forwarded-Email': 'admin@example.org', 'X-Forwarded-User': 'Ada Admin' },
    });
    const adminBody = await admin.json();
    check(
      admin.status === 200 &&
        adminBody.user?.email === 'admin@example.org' &&
        adminBody.permissions?.includes('tasks.manage'),
      'trusted-upstream: the configured first administrator is bootstrapped with full access',
    );
    const login = await fetch(`${trusted.base}/auth/login`, { redirect: 'manual' });
    check(login.status === 404, 'trusted-upstream: Google sign-in is disabled');
    const cookie = await fetch(`${trusted.base}/api/bootstrap`, {
      headers: { Cookie: 'tasks_session=forged' },
    });
    check(cookie.status === 401, 'trusted-upstream: session cookies are never consulted');
  } finally {
    await stop(trusted);
  }

  // 5. MCP: fail closed when misconfigured, then token mode with a real client.
  const mcpMissing = exitsNonZeroQuickly(
    baseEnv({ TASKS_SITE_PORT: refusalPort, ...sessionEnv, TASKS_MCP_ENABLED: 'true' }),
  );
  check(
    mcpMissing.status !== 0 &&
      /TASKS_MCP_CREDENTIALS_JSON/.test(mcpMissing.output) &&
      /TASKS_MCP_GATEWAY_SECRET/.test(mcpMissing.output),
    'MCP enabled without its settings refuses to start and names them',
  );
  const mcpInvalid = exitsNonZeroQuickly(
    baseEnv({ TASKS_SITE_PORT: refusalPort, ...sessionEnv, TASKS_MCP_ENABLED: 'yes' }),
  );
  check(
    mcpInvalid.status !== 0 && /TASKS_MCP_ENABLED/.test(mcpInvalid.output),
    'an invalid TASKS_MCP_ENABLED refuses to start',
  );

  const credentialFile = join(work, 'mcp-credentials.json');
  const credential = spawnSync(
    process.execPath,
    [
      resolve(root, 'dist/mcp-create-credential.js'),
      '--name',
      'Smoke Client',
      '--scope',
      'read_write',
      '--output',
      credentialFile,
    ],
    { encoding: 'utf8', env: baseEnv() },
  );
  check(credential.status === 0, 'the credential command creates a registry document');
  const registry = readFileSync(credentialFile, 'utf8');
  const token = JSON.parse(registry).credentials[0].token;
  // MCP only accepts the Host of TASKS_PUBLIC_ORIGIN (DNS-rebinding protection); this loopback
  // run leaves the origin unset so the request's own host is the public one.
  const { TASKS_PUBLIC_ORIGIN: _origin, ...loopbackEnv } = sessionEnv;
  const mcp = await start({
    ...loopbackEnv,
    TASKS_MCP_ENABLED: 'true',
    TASKS_MCP_AUTH_MODE: 'token',
    TASKS_MCP_CREDENTIALS_JSON: registry,
  });
  try {
    const anonymous = await fetch(`${mcp.base}/mcp`, { method: 'POST', body: '{}' });
    check(anonymous.status === 401, 'token mode: a call without the token is rejected');
    const rpc = mcpClient(mcp.base, token);
    const initialized = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'smoke', version: '1.0.0' },
    });
    check(Boolean(initialized.serverInfo), 'token mode: MCP initializes');
    await rpc('notifications/initialized', {}, true);
    const tools = (await rpc('tools/list')).tools.map((tool) => tool.name);
    check(
      tools.includes('task_create') && tools.includes('task_get'),
      'token mode: MCP lists tools',
    );
    const created = await rpc('tools/call', {
      name: 'task_create',
      arguments: { title: 'Smoke task', idempotencyKey: 'smoke-create-0001' },
    });
    const key = created.structuredContent?.task?.key;
    const fetched = await rpc('tools/call', { name: 'task_get', arguments: { task: key } });
    check(
      Boolean(key) && fetched.structuredContent?.task?.title === 'Smoke task',
      'token mode: a task written through MCP is read back through MCP',
    );
  } finally {
    await stop(mcp);
  }

  // 6. Explicit native opt-in + browser self-service personal MCP, no inline registry.
  const personal = await start({
    TASKS_AUTH_MODE: 'trusted-upstream',
    TASKS_TRUSTED_UPSTREAM_EMAIL_HEADER: 'X-Forwarded-Email',
    TASKS_TRUSTED_UPSTREAM_TRUST: 'proxy-replaces-headers',
    TASKS_INITIAL_ADMIN_EMAIL: 'admin@example.org',
    TASKS_NATIVE_ENABLED: 'true',
    TASKS_MCP_ENABLED: 'true',
    TASKS_MCP_AUTH_MODE: 'token',
  });
  try {
    const discoveryResponse = await fetch(`${personal.base}/api/native/v1/discovery`);
    const discovery = await discoveryResponse.json();
    check(
      discoveryResponse.status === 200 &&
        discovery.version === 1 &&
        discovery.authorizationEndpoint === '/auth/native/authorize' &&
        discovery.tokenEndpoint === '/api/native/v1/token' &&
        discovery.apiBase === '/api/native/v1' &&
        discovery.callbackURI === 'tasksapp://auth/callback' &&
        discovery.codeChallengeMethod === 'S256',
      'opt-in native discovery advertises the shipped PKCE contract',
    );
    check(
      (await fetch(`${personal.base}/api/native/v1/me`)).status === 401,
      'opt-in native API still requires its own bearer',
    );
    check(
      (await fetch(`${personal.base}/api/account/mcp-tokens`)).status === 401,
      'personal MCP self-service rejects anonymous callers',
    );
    const browserHeaders = { 'X-Forwarded-Email': 'admin@example.org' };
    const bootstrap = await fetch(`${personal.base}/api/bootstrap`, { headers: browserHeaders });
    check(bootstrap.status === 200, 'synthetic browser identity signs in for token self-service');
    const csrfCookie = bootstrap.headers
      .getSetCookie()
      .find((value) => /^[^=]+_csrf=/.test(value))
      ?.split(';')[0];
    if (!csrfCookie) throw Error('self-service bootstrap did not issue a CSRF cookie');
    const csrf = csrfCookie.slice(csrfCookie.indexOf('=') + 1);
    const account = (method = 'GET', body, suffix = '') =>
      fetch(`${personal.base}/api/account/mcp-tokens${suffix}`, {
        method,
        headers: {
          ...browserHeaders,
          Cookie: csrfCookie,
          Origin: personal.base,
          'X-CSRF-Token': csrf,
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const rejected = await fetch(`${personal.base}/api/account/mcp-tokens`, {
      method: 'POST',
      headers: { ...browserHeaders, 'Content-Type': 'application/json' },
      body: '{}',
    });
    check(rejected.status === 403, 'personal MCP issuance rejects missing browser CSRF proof');
    const available = await account();
    check(
      available.status === 200 && (await available.json()).usable === true,
      'personal MCP is usable in explicit token mode without a deployment credential registry',
    );
    const issuedResponse = await account('POST', {
      name: 'Synthetic personal client',
      scope: 'read_write',
      expiresInDays: 1,
    });
    if (issuedResponse.status !== 201)
      throw Error(`self-service token issuance failed: ${issuedResponse.status}`);
    const issued = await issuedResponse.json();
    check(
      typeof issued.id === 'string' && /^tasks_pat_[A-Za-z0-9_-]{43}$/.test(issued.token),
      'the signed-in owner issues a personal MCP credential',
    );
    const rpc = mcpClient(personal.base, issued.token);
    await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'personal-smoke', version: '1.0.0' },
    });
    await rpc('notifications/initialized', {}, true);
    const tools = (await rpc('tools/list')).tools.map((tool) => tool.name);
    check(
      tools.includes('task_create') && tools.includes('task_get'),
      'self-served personal MCP token initializes and lists tools',
    );
    const created = await rpc('tools/call', {
      name: 'task_create',
      arguments: { title: 'Personal smoke task', idempotencyKey: 'personal-smoke-create-0001' },
    });
    const key = created.structuredContent?.task?.key;
    const fetched = await rpc('tools/call', { name: 'task_get', arguments: { task: key } });
    check(
      Boolean(key) && fetched.structuredContent?.task?.title === 'Personal smoke task',
      'self-served personal MCP writes and reads a task as its owner',
    );
    const listing = await (await account()).text();
    check(
      listing.includes(issued.id) && !listing.includes(issued.token),
      'personal MCP token listing returns metadata without repeating the bearer',
    );
    check(
      (await account('DELETE', undefined, `/${issued.id}`)).status === 204,
      'the owner revokes the self-served personal MCP token',
    );
    const revoked = await fetch(`${personal.base}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${issued.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    check(revoked.status === 401, 'the revoked personal MCP token immediately loses access');
  } finally {
    await stop(personal);
  }
  await checkLocalAccount();
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`${failures.length} smoke check(s) failed.`);
  process.exit(1);
}
console.log('Self-hosted smoke test passed.');
