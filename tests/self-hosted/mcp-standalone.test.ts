import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { TASKS_RELEASE_VERSION } from '../../shared/version';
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

function fixture(websiteUrl?: string) {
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
    ...(websiteUrl === undefined ? {} : { websiteUrl }),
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
  it.each([undefined, 'https://docs.example.test/getting-started/mcp'])(
    'advertises only the configured website on initialization (%s)',
    async (websiteUrl) => {
      const { handler, callApi } = fixture(websiteUrl);
      const reply = await rpc(
        await handler(
          request('initialize', {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'fixture-client', version: '1.0.0' },
          }),
        ),
      );
      expect(reply.result.serverInfo).toEqual({
        name: 'fixture-tasks',
        version: TASKS_RELEASE_VERSION,
        ...(websiteUrl ? { websiteUrl } : {}),
      });
      expect(callApi).not.toHaveBeenCalled();
    },
  );

  it.each([
    '',
    '/docs/mcp',
    'https:docs.example.test',
    'https://docs.example.test/first guide',
    'http://docs.example.test',
    'https://user@docs.example.test/',
    'https://*.example.test/',
    'https://0.0.0.0/',
    'https://[::]/',
    'https://docs.example.test/?private',
    'https://docs.example.test/#private',
  ])('rejects an invalid website at startup without reflecting it (%s)', (websiteUrl) => {
    expect(() => fixture(websiteUrl)).toThrow(
      /^Composition websiteUrl must be an HTTPS URL without credentials, query or fragment$/,
    );
  });

  it('serves the injected tool catalog to legacy Streamable HTTP clients', async () => {
    const { handler } = fixture();
    const result = await rpc(await handler(request()));
    expect(result.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      'task_list',
      'task_search',
      'task_summary',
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
    expect(result.result.tools).toContainEqual(
      expect.objectContaining({
        name: 'task_summary',
        annotations: expect.objectContaining({ readOnlyHint: true, idempotentHint: true }),
      }),
    );
    expect(JSON.stringify(result)).toContain('Fixture tenant');
    // The injected tenant, not the compiled default profile, names the tools.
    expect(JSON.stringify(result)).not.toContain(`${tenantProfile.organizationName} tasks`);
  });

  function readFixture() {
    const { handler, authenticate, callApi } = fixture();
    authenticate.mockResolvedValue({ ...identity, scope: 'read' });
    const base = {
      title: 'Sensitive title',
      description: 'Sensitive description',
      status: 'in_progress',
      priority: 'low',
      dueDate: null,
      updatedAt: '2026-01-02',
      assignee: profile.agent,
      project: { key: 'P' },
      labels: [{ slug: 'action', name: 'Take Action' }],
      tags: ['Urgent'],
    };
    const rows = [
      { ...base, key: 'a' },
      {
        ...base,
        key: 'b',
        tags: ['hold'],
        priority: 'high',
        dueDate: '2026-03-01',
        updatedAt: '2026-01-03',
      },
      {
        ...base,
        key: 'c',
        tags: ['urgent', 'action'],
        status: 'blocked',
        priority: null,
        dueDate: '2026-02-01',
        updatedAt: '2026-01-01',
        assignee: null,
      },
      {
        ...base,
        key: 'd',
        status: 'done',
        project: { key: 'Q' },
        labels: [],
        assignee: { name: 'Owner', email: 'owner@example.test' },
      },
    ];
    callApi.mockImplementation(async (path) => {
      if (path.endsWith('/saved-filters'))
        return Response.json({
          filters: [
            { key: 'first', name: 'Active', query: 'assigned:agent | status:blocked' },
            { key: 'second', name: 'Other', query: 'assigned:human' },
          ],
        });
      const view = new URLSearchParams(path.split('?')[1]).get('view');
      return Response.json({
        tasks:
          view === 'completed'
            ? rows.slice(3)
            : view === 'backlog'
              ? rows.slice(0, 1)
              : rows.slice(0, 3),
      });
    });
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      (await rpc(await handler(request('tools/call', { name, arguments: args })))).result;
    return { call, callApi, rows };
  }

  it('slices unique list and search results after filtering, including the last and empty pages', async () => {
    const { call, rows, callApi } = readFixture();
    for (const [name, args] of [
      ['task_list', { view: 'all' }],
      ['task_search', { query: 'a & b', project: 'P' }],
    ] as const) {
      expect((await call(name, { ...args, limit: 2 })).structuredContent).toEqual({
        tasks: rows.slice(0, 2),
        count: 2,
        totalCount: 4,
        hasMore: true,
        nextOffset: 2,
      });
      expect((await call(name, { ...args, offset: 2 })).structuredContent).toEqual({
        tasks: rows.slice(2),
        count: 2,
        totalCount: 4,
        hasMore: false,
        nextOffset: null,
      });
      expect((await call(name, { ...args, offset: 10 })).structuredContent).toEqual({
        tasks: [],
        count: 0,
        totalCount: 4,
        hasMore: false,
        nextOffset: null,
      });
      expect((await call(name, { ...args, offset: -1 })).isError).toBe(true);
    }
    expect(callApi).toHaveBeenCalledWith(
      '/api/agent/v1/tasks?view=open&project=P&q=a+%26+b',
      undefined,
    );
  });

  it('continues full internal pages without interleaving the next view or losing filtered totals', async () => {
    const { call, callApi, rows } = readFixture();
    const listTaskPage = vi.fn(async (_path: string, offset: number) =>
      Response.json({
        batches:
          offset === 0
            ? [
                Array.from({ length: 500 }, (_, i) => ({ ...rows[0], key: String(i) })),
                [rows[2]],
                [rows[3]],
              ]
            : [[rows[1]], [], []],
      }),
    );
    Object.assign(callApi, { listTaskPage });
    const page = await call('task_list', { view: 'all', offset: 500, limit: 2 });
    expect(page.structuredContent).toEqual({
      tasks: rows.slice(1, 3),
      count: 2,
      totalCount: 503,
      hasMore: true,
      nextOffset: 502,
    });
    expect(listTaskPage.mock.calls.map(([, offset]) => offset)).toEqual([0, 500]);
    const summary = await call('task_summary', { view: 'all', labels: ['hold'] });
    expect(summary.structuredContent.total).toBe(1);
  });

  it('keeps default order, orders priority highest first, and puts undated tasks last', async () => {
    const { call } = readFixture();
    for (const [sort, keys] of Object.entries({
      default: 'abc',
      priority: 'bac',
      due_date: 'cba',
      updated_asc: 'cab',
      updated_desc: 'bac',
    })) {
      const result = await call('task_list', { sort });
      expect(result.structuredContent.tasks.map((row: { key: string }) => row.key).join('')).toBe(
        keys,
      );
    }
  });

  it('intersects saved and inline queries, labels, exclusions and statuses before counting', async () => {
    const { call, rows, callApi } = readFixture();
    for (const savedFilter of ['first', 'Active']) {
      const filters = {
        view: 'all',
        savedFilter,
        labels: ['TAKE ACTION', 'urgent'],
        excludeLabels: ['HOLD'],
        excludeStatuses: ['blocked', 'cancelled'],
        filterQuery: 'assigned:me | assigned:none',
        sprint: 'active',
        epic: 'none',
        issueType: 'task',
      };
      expect((await call('task_list', filters)).structuredContent).toMatchObject({
        tasks: [rows[0]],
        totalCount: 1,
      });
      expect((await call('task_summary', filters)).structuredContent).toEqual({
        total: 1,
        byStatus: { in_progress: 1 },
        byPriority: { low: 1 },
        byAssignee: { [profile.agent.email]: 1 },
        byProject: { P: 1 },
        byLabel: { action: 1, urgent: 1 },
      });
    }
    expect(callApi).toHaveBeenCalledWith(
      '/api/agent/v1/tasks?view=open&sprint=active&epic=none&issueType=task',
      undefined,
    );
    expect(
      (await call('task_list', { labels: ['action'], excludeLabels: ['hold'] })).structuredContent
        .totalCount,
    ).toBe(2);
    expect(
      (await call('task_list', { excludeLabels: ['action'] })).structuredContent.totalCount,
    ).toBe(0);
    expect(
      (await call('task_summary', { view: 'all', savedFilter: 'Other' })).structuredContent
        .byProject,
    ).toEqual({ Q: 1 });
    expect(
      (await call('task_summary', { status: 'blocked', assignee: 'unassigned' })).structuredContent
        .total,
    ).toBe(1);
  });

  it('returns only aggregate counts with unique labels per task and bounded top groups', async () => {
    const { call, callApi, rows } = readFixture();
    const result = await call('task_summary', { view: 'all' });
    expect(result.structuredContent).toEqual({
      total: 4,
      byStatus: { in_progress: 2, blocked: 1, done: 1 },
      byPriority: { low: 2, high: 1, none: 1 },
      byAssignee: { [profile.agent.email]: 2, unassigned: 1, 'owner@example.test': 1 },
      byProject: { P: 3, Q: 1 },
      byLabel: { action: 3, urgent: 3, hold: 1 },
    });
    expect(JSON.stringify(result)).not.toContain('Sensitive');
    callApi.mockResolvedValue(
      Response.json({
        tasks: Array.from({ length: 70 }, (_, i) => ({
          ...rows[0],
          key: String(i),
          tags: [String(i)],
          assignee: { name: String(i), email: null },
        })),
      }),
    );
    const summary = (await call('task_summary')).structuredContent;
    expect(summary.total).toBe(70);
    expect(Object.keys(summary.byAssignee)).toHaveLength(50);
    expect(Object.keys(summary.byLabel)).toHaveLength(50);
    expect(summary.byLabel.action).toBe(70);
  });

  it('fails closed for invalid or inaccessible filters and rejects over-budget inputs', async () => {
    const { call, callApi } = readFixture();
    expect((await call('task_list', { savedFilter: 'active' })).content[0].text).toContain(
      'saved_filter_not_found',
    );
    callApi.mockResolvedValueOnce(Response.json({}, { status: 404 }));
    expect((await call('task_summary', { savedFilter: 'first' })).content[0].text).toContain(
      'saved_filters_unavailable',
    );
    callApi.mockResolvedValueOnce(
      Response.json({
        filters: [
          { key: 'a', name: 'Same', query: 'p1' },
          { key: 'b', name: 'Same', query: 'p2' },
        ],
      }),
    );
    expect((await call('task_list', { savedFilter: 'Same' })).content[0].text).toContain(
      'ambiguous_saved_filter',
    );
    expect((await call('task_list', { filterQuery: 'assigned:bad' })).content[0].text).toContain(
      'invalid_filter_query',
    );
    for (const args of [
      { excludeStatuses: ['bad'] },
      { labels: Array(51).fill('a') },
      { excludeLabels: Array(300).fill('a') },
    ]) {
      expect((await call('task_summary', args)).isError).toBe(true);
    }
    expect(callApi).toHaveBeenCalledTimes(3);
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
