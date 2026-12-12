import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import type { TaskReadBackend } from '../../src/core/contracts';
import {
  createStandaloneMcpHandler,
  loadTasksMcpComposition,
  type TasksMcpComposition,
} from '../../src/mcp/standalone';
import { registerTasksMcpTools, type TasksMcpIdentity } from '../../src/mcp/tools';

const identity: TasksMcpIdentity = {
  clientId: 'fixture-client',
  name: 'Fixture Agent',
  runtime: 'opencode',
  scope: 'read_write',
};
const profile = {
  organizationName: 'Fixture tenant',
  defaultProjectKey: 'FIXTURE',
  agent: { name: 'Fixture Agent', email: 'agent@example.test' },
};
const access = {
  identity: {
    principal: { reference: 'fixture-agent', kind: 'agent' as const, ...profile.agent },
    permissions: [],
  },
};

function fixture() {
  const callApi = vi.fn(async (_path: string, _init?: RequestInit) =>
    Response.json({ tasks: [], verified: true }),
  );
  const backend = {
    resolveTaskReference: vi.fn(async () => ({
      outcome: 'resolved',
      reference: { native: 'opaque-1', display: 'T-1', aliases: [] },
    })),
  } as unknown as TaskReadBackend;
  const authenticate = vi.fn(async () => identity as TasksMcpIdentity | null);
  const ready = vi.fn(async () => true);
  const composition: TasksMcpComposition = {
    tenant: 'fixture-tenant',
    serverName: 'fixture-tasks',
    instructions: 'Fixture tenant tasks only.',
    authenticate,
    ready,
    registerTools(server, client) {
      registerTasksMcpTools(server, { client, profile, backend, access, callApi });
    },
  };
  const handler = createStandaloneMcpHandler(composition, {
    publicOrigin: 'https://mcp.example.test',
    release: 'fixture-release',
  });
  return { handler, authenticate, ready, callApi, backend, composition };
}

function request(method = 'tools/list', params = {}, headers = {}) {
  return new Request('https://mcp.example.test/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18',
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
}

async function rpc(response: Response) {
  const text = await response.text();
  if (response.headers.get('Content-Type')?.includes('text/event-stream')) {
    const data = text.split('\n').find((line) => line.startsWith('data: '));
    return JSON.parse(data?.slice(6) ?? '{}');
  }
  return JSON.parse(text);
}

describe('standalone MCP composition', () => {
  it('serves the injected tool catalog to legacy Streamable HTTP clients', async () => {
    const { handler } = fixture();
    const result = await rpc(await handler(request()));
    expect(result.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      'task_list',
      'task_search',
      'project_sections_list',
      'project_section_save',
      'task_reorder',
      'task_get',
      'task_create',
      'task_update',
      'task_archive',
      'task_restore',
      'task_bulk',
      'task_comment',
      'label_list',
      'label_create',
      'label_update',
      'label_delete',
      'saved_filter_list',
      'saved_filter_create',
      'saved_filter_update',
      'saved_filter_delete',
      'project_list',
      'project_update',
      'sprint_list',
      'sprint_create',
      'sprint_update',
      'sprint_start',
      'sprint_complete',
      'sprint_delete',
    ]);
    expect(JSON.stringify(result)).toContain('Fixture tenant');
    // The injected tenant, not the compiled default profile, names the tools.
    expect(JSON.stringify(result)).not.toContain(`${tenantProfile.organizationName} tasks`);
  });

  it('routes labels, saved filters and project customization through the authorized API', async () => {
    const { handler, callApi } = fixture();
    await rpc(
      await handler(
        request('tools/call', {
          name: 'label_create',
          arguments: { name: 'Review', workspaceKey: 'FIXTURE', personal: true },
        }),
      ),
    );
    expect(callApi).toHaveBeenLastCalledWith(
      '/api/agent/v1/labels',
      expect.objectContaining({ method: 'POST' }),
    );
    await rpc(
      await handler(
        request('tools/call', {
          name: 'saved_filter_update',
          arguments: { key: 'filter-1', patch: { query: 'p1 & today' } },
        }),
      ),
    );
    expect(callApi).toHaveBeenLastCalledWith(
      '/api/agent/v1/saved-filters/filter-1',
      expect.objectContaining({ method: 'PATCH' }),
    );
    await rpc(
      await handler(
        request('tools/call', {
          name: 'project_update',
          arguments: { key: 'FIXTURE', favorite: true },
        }),
      ),
    );
    expect(callApi).toHaveBeenLastCalledWith(
      '/api/agent/v1/projects/FIXTURE/favorite',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ favorite: true }) }),
    );
  });

  it('uses only the injected reference backend and effective access context', async () => {
    const { handler, backend, callApi } = fixture();
    await rpc(
      await handler(request('tools/call', { name: 'task_get', arguments: { task: 'T-1' } })),
    );
    expect(backend.resolveTaskReference).toHaveBeenCalledWith('T-1', access);
    expect(callApi).toHaveBeenCalledWith('/api/agent/v1/tasks/opaque-1', undefined);
  });

  it('preserves attribution, idempotency headers, defaults and revision preconditions', async () => {
    const { handler, callApi } = fixture();
    await rpc(
      await handler(
        request('tools/call', {
          name: 'task_create',
          arguments: {
            title: 'Fixture',
            recurrence: { frequency: 'daily', mode: 'scheduled' },
            dueDate: '2027-03-14',
            dueTime: '02:30',
            dueTimezone: 'America/New_York',
            durationMinutes: 45,
            deadlineDate: '2027-03-10',
            idempotencyKey: 'fixture-create-1',
          },
        }),
      ),
    );
    expect(callApi).toHaveBeenCalledWith(
      '/api/agent/v1/tasks',
      expect.objectContaining({
        headers: expect.objectContaining({ 'Idempotency-Key': 'fixture-create-1' }),
      }),
    );
    expect(JSON.parse(callApi.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      recurrence: { frequency: 'daily', interval: 1, mode: 'scheduled' },
      dueDate: '2027-03-14',
      dueTime: '02:30',
      dueTimezone: 'America/New_York',
      durationMinutes: 45,
      deadlineDate: '2027-03-10',
      assigneeEmail: 'agent@example.test',
      projectKey: 'FIXTURE',
    });
    await rpc(
      await handler(
        request('tools/call', {
          name: 'task_update',
          arguments: {
            task: 'T-1',
            version: 7,
            status: 'done',
            stopRecurrence: true,
            dueTime: null,
            deadlineDate: null,
            title: 'Changed',
            idempotencyKey: 'fixture-update-1',
          },
        }),
      ),
    );
    expect(callApi.mock.calls[1]?.[1]?.headers).toMatchObject({
      'If-Match': '"7"',
      'Idempotency-Key': 'fixture-update-1',
    });
    expect(JSON.parse(callApi.mock.calls[1]?.[1]?.body as string)).toMatchObject({
      status: 'done',
      stopRecurrence: true,
      dueTime: null,
      deadlineDate: null,
    });
    await rpc(
      await handler(
        request('tools/call', {
          name: 'task_comment',
          arguments: { task: 'T-1', body: 'Verified', idempotencyKey: 'fixture-comment-1' },
        }),
      ),
    );
    expect(JSON.parse(callApi.mock.calls[2]?.[1]?.body as string)).toEqual({
      body: '[Fixture Agent via opencode] Verified',
    });
  });

  it('wires archive, restore and bulk with idempotency and revision guards', async () => {
    const { handler, callApi, authenticate } = fixture();
    for (const kind of ['archive', 'restore', 'bulk']) {
      const args =
        kind === 'bulk'
          ? { taskKeys: ['opaque-1'], action: { kind: 'archive' }, versions: { 'opaque-1': 7 } }
          : { task: 'opaque-1', version: 7 };
      const result = await rpc(
        await handler(
          request('tools/call', {
            name: `task_${kind}`,
            arguments: { ...args, idempotencyKey: `fixture-${kind}-1` },
          }),
        ),
      );
      expect(result.result.isError).not.toBe(true);
    }
    expect(callApi.mock.calls[0]).toEqual([
      '/api/agent/v1/tasks/opaque-1',
      expect.objectContaining({
        method: 'DELETE',
        headers: { 'If-Match': '"7"', 'Idempotency-Key': 'fixture-archive-1' },
      }),
    ]);
    expect(callApi.mock.calls[1]?.[0]).toBe('/api/agent/v1/tasks/opaque-1/restore');
    expect(callApi.mock.calls[2]?.[0]).toBe('/api/agent/v1/tasks/bulk');
    expect(JSON.parse(callApi.mock.calls[2]?.[1]?.body as string)).toMatchObject({
      versions: { 'opaque-1': 7 },
    });
    callApi.mockClear();
    authenticate.mockResolvedValue({ ...identity, scope: 'read' });
    for (const kind of ['archive', 'restore', 'bulk']) {
      const args =
        kind === 'bulk'
          ? { taskKeys: ['opaque-1'], action: { kind: 'archive' } }
          : { task: 'opaque-1', version: 7 };
      const result = await rpc(
        await handler(
          request('tools/call', {
            name: `task_${kind}`,
            arguments: { ...args, idempotencyKey: 'fixture-denied-1' },
          }),
        ),
      );
      expect(result.result.isError).toBe(true);
    }
    expect(callApi).not.toHaveBeenCalled();
  });

  it('rejects writes from read-only identities without invoking the canonical API', async () => {
    const { handler, authenticate, callApi } = fixture();
    authenticate.mockResolvedValue({ ...identity, scope: 'read' });
    const result = await rpc(
      await handler(
        request('tools/call', {
          name: 'task_create',
          arguments: { title: 'Denied', idempotencyKey: 'fixture-denied-1' },
        }),
      ),
    );
    expect(result.result.isError).toBe(true);
    expect(callApi).not.toHaveBeenCalled();
  });

  it('rejects host/origin attacks before authentication and revalidates every request', async () => {
    const { handler, authenticate } = fixture();
    expect((await handler(request('tools/list', {}, { Host: 'attacker.test' }))).status).toBe(403);
    expect(
      (await handler(request('tools/list', {}, { Origin: 'https://mcp.example.test' }))).status,
    ).toBe(403);
    expect(authenticate).not.toHaveBeenCalled();
    await handler(request());
    authenticate.mockResolvedValue({ ...identity, expiresAt: 1 });
    expect((await handler(request())).status).toBe(401);
    authenticate.mockResolvedValue(null);
    expect((await handler(request())).status).toBe(401);
    expect(authenticate).toHaveBeenCalledTimes(3);
  });

  it('bounds bodies, fails closed on dependency failures and redacts their detail', async () => {
    const { handler, ready } = fixture();
    expect(
      (
        await handler(
          new Request('https://mcp.example.test/mcp', { method: 'POST', body: 'x'.repeat(65_537) }),
        )
      ).status,
    ).toBe(413);
    ready.mockRejectedValue(new Error('sensitive-upstream-detail'));
    const result = await handler(request());
    expect(result.status).toBe(503);
    expect(await result.text()).not.toContain('sensitive-upstream-detail');
    expect((await handler(new Request('http://localhost/live'))).status).toBe(200);
    expect((await handler(new Request('http://localhost/ready'))).status).toBe(503);
    expect((await handler(new Request('https://mcp.example.test/api/tasks'))).status).toBe(404);
  });

  it('requires explicit deployment configuration and sanitizes composition-load failures', async () => {
    await expect(loadTasksMcpComposition({})).rejects.toThrow('absolute module path');
    const root = await mkdtemp(join(tmpdir(), 'tasks-mcp-fixture-'));
    const modulePath = join(root, 'composition.mjs');
    await writeFile(modulePath, 'throw new Error("sensitive-module-detail");');
    await expect(
      loadTasksMcpComposition({ TASKS_MCP_COMPOSITION_MODULE: modulePath }),
    ).rejects.toThrow('Tasks MCP composition could not be loaded');
    const { composition } = fixture();
    expect(() =>
      createStandaloneMcpHandler(composition, {
        publicOrigin: 'https://user:password@example.test',
        release: 'x',
      }),
    ).toThrow('explicit HTTP(S) origin');
    expect(() =>
      createStandaloneMcpHandler(composition, {
        publicOrigin: 'https://mcp.example.test',
        release: '',
      }),
    ).toThrow('RELEASE_SHA');
  });
});
