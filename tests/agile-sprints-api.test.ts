/// <reference types="node" />

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { McpServer } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { evaluateFilterQuery, parseFilterQuery } from '../shared/filter-query';
import { tenantProfile } from '../shared/tenant-profile';
import { app } from '../src/app';
import { signSession } from '../src/auth/session';
import type { Env } from '../src/env';
import { registerTasksMcpTools } from '../src/mcp/tools';
import { D1TaskReadBackend } from '../src/persistence/d1-task-backend';
import { effectiveMigrationsDirectory } from './support/migrations';
import { testOrigins } from './support/origins';

type SqlValue = null | number | bigint | string;

function sqlValues(values: unknown[]): SqlValue[] {
  return values.map((value) => {
    if (
      value === null ||
      typeof value === 'number' ||
      typeof value === 'bigint' ||
      typeof value === 'string'
    ) {
      return value;
    }
    throw new TypeError(`Unsupported SQLite test value: ${typeof value}`);
  });
}

function d1Adapter(database: DatabaseSync): Env['DB'] {
  type Result = {
    success: true;
    meta: { changes: number };
    results: Record<string, unknown>[];
  };
  type Prepared = {
    sql: string;
    values: unknown[];
    bind: (...values: unknown[]) => Prepared;
    first: () => Promise<Record<string, unknown> | null>;
    all: () => Promise<{ results: Record<string, unknown>[] }>;
    run: () => Promise<Result>;
    execute: () => Result;
  };
  const prepare = (sql: string): Prepared => {
    const statement = database.prepare(sql);
    let values: unknown[] = [];
    const execute = (): Result => {
      const trimmed = sql.trimStart();
      if (/^(?:SELECT|PRAGMA|EXPLAIN)\b/i.test(trimmed)) {
        return {
          success: true,
          meta: { changes: 0 },
          results: statement.all(...sqlValues(values)) as Record<string, unknown>[],
        };
      }
      const res = statement.run(...sqlValues(values));
      return {
        success: true,
        meta: { changes: Number(res.changes) },
        results: [],
      };
    };
    const prepared: Prepared = {
      sql,
      values,
      bind(...nextValues: unknown[]) {
        values = nextValues;
        prepared.values = nextValues;
        return prepared;
      },
      async first() {
        return (statement.get(...sqlValues(values)) as Record<string, unknown> | undefined) ?? null;
      },
      async all() {
        return { results: statement.all(...sqlValues(values)) as Record<string, unknown>[] };
      },
      async run() {
        return execute();
      },
      execute,
    };
    return prepared;
  };
  return {
    prepare,
    async batch(statements: Prepared[]) {
      database.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map((statement) => statement.execute());
        database.exec('COMMIT');
        return results;
      } catch (error) {
        if (database.isTransaction) database.exec('ROLLBACK');
        throw error;
      }
    },
  } as unknown as Env['DB'];
}

const migrationsDirectory = effectiveMigrationsDirectory();
const SESSION_SECRET = 'test-session-secret-that-is-at-least-32-characters-long';
const CSRF_TOKEN = 'test-csrf-proof-that-is-at-least-32-characters-long';
const MCP_GATEWAY_SECRET = 'test-mcp-gateway-secret-that-is-at-least-32-chars';
const MCP_WRITE_TOKEN = 'test-mcp-write-token-value-1234567890-abcdef';
const MCP_READ_TOKEN = 'test-mcp-read-token-value-1234567890-abcdef';

async function createFixture(options: { maxMigration?: string } = {}) {
  const rawDb = new DatabaseSync(':memory:');
  rawDb.exec('PRAGMA foreign_keys = ON');
  for (const migration of readdirSync(migrationsDirectory)
    .filter((name) => name.endsWith('.sql'))
    .filter((name) => !options.maxMigration || name <= options.maxMigration)
    .sort()) {
    rawDb.exec(readFileSync(join(migrationsDirectory, migration), 'utf8'));
  }

  rawDb
    .prepare(
      `INSERT INTO users (email, first_name, last_name, status, principal_type)
       VALUES ('admin@example.org', 'Alex', 'Admin', 'active', 'human')`,
    )
    .run();
  const admin = rawDb
    .prepare("SELECT id, email FROM users WHERE email = 'admin@example.org'")
    .get() as { id: number; email: string };
  const workspace = rawDb
    .prepare('SELECT id FROM workspaces WHERE workspace_key = ?')
    .get(tenantProfile.workspaceKey) as { id: number };
  rawDb
    .prepare(
      `INSERT OR REPLACE INTO workspace_members (workspace_id, user_id, role)
       VALUES (?, ?, 'owner')`,
    )
    .run(workspace.id, admin.id);
  for (const perm of ['tasks.view', 'tasks.manage', 'tasks.comment', 'tasks.personal']) {
    rawDb
      .prepare('INSERT OR IGNORE INTO user_permissions (user_id, permission_key) VALUES (?, ?)')
      .run(admin.id, perm);
  }
  const agent = rawDb
    .prepare("SELECT id, email FROM users WHERE principal_type = 'agent' LIMIT 1")
    .get() as { id: number; email: string } | undefined;
  if (agent) {
    rawDb
      .prepare(
        `INSERT OR REPLACE INTO workspace_members (workspace_id, user_id, role)
         VALUES (?, ?, 'admin')`,
      )
      .run(workspace.id, agent.id);
    for (const perm of ['tasks.view', 'tasks.manage', 'tasks.comment']) {
      rawDb
        .prepare('INSERT OR IGNORE INTO user_permissions (user_id, permission_key) VALUES (?, ?)')
        .run(agent.id, perm);
    }
  }

  const env = {
    ASSETS: { fetch: async () => new Response('asset') },
    DB: d1Adapter(rawDb),
    ENVIRONMENT: 'local',
    RELEASE_SHA: 'test',
    SESSION_SECRET,
    TASKS_PUBLIC_ORIGIN: testOrigins.development,
    TASKS_MCP_ENABLED: 'true',
    TASKS_MCP_GATEWAY_SECRET: MCP_GATEWAY_SECRET,
    TASKS_MCP_CREDENTIALS_JSON: JSON.stringify({
      version: 1,
      credentials: [
        {
          clientId: 'agent-write',
          name: 'Test Agent',
          role: 'Agent',
          runtime: 'vitest',
          scope: 'read_write',
          token: MCP_WRITE_TOKEN,
        },
        {
          clientId: 'agent-read',
          name: 'Test Reader',
          role: 'Agent',
          runtime: 'vitest',
          scope: 'read',
          token: MCP_READ_TOKEN,
        },
      ],
    }),
  } as unknown as Env;

  const sessionToken = await signSession(env, admin, [
    'tasks.view',
    'tasks.manage',
    'tasks.comment',
    'tasks.personal',
  ]);
  const cookieHeader = `${tenantProfile.security.cookiePrefix}_session=${sessionToken}; ${tenantProfile.security.cookiePrefix}_csrf=${CSRF_TOKEN}`;

  async function browser(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set('Cookie', cookieHeader);
    const method = (init.method ?? 'GET').toUpperCase();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      headers.set('Origin', testOrigins.development);
      headers.set('X-CSRF-Token', CSRF_TOKEN);
      if (init.body && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
    }
    return app.request(`${testOrigins.development}${path}`, { ...init, headers }, env);
  }

  async function agentApi(
    path: string,
    init: RequestInit = {},
    scope: 'read_write' | 'read' = 'read_write',
  ) {
    const headers = new Headers(init.headers);
    headers.set(tenantProfile.mcp.gatewayHeader, MCP_GATEWAY_SECRET);
    headers.set('Authorization', `Bearer ${scope === 'read' ? MCP_READ_TOKEN : MCP_WRITE_TOKEN}`);
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return app.request(`${testOrigins.development}${path}`, { ...init, headers }, env);
  }

  return { rawDb, env, admin, workspace, browser, agentApi };
}

describe('Jira-like projects, sprints, backlogs, epics, and issue workflows', () => {
  it('supports project prefixes with atomic backfill, locking, and global uniqueness', async () => {
    const { browser } = await createFixture();

    // Create a project without a prefix first, add two tasks, then enable prefix -> backfills keys.
    const createProject = await browser('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        key: 'ENG',
        name: 'Engineering',
        visibility: 'workspace',
        defaultView: 'planning',
        sprintsEnabled: true,
      }),
    });
    expect(createProject.status).toBe(201);

    const t1 = await browser('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: 'First issue',
        description: '',
        status: 'not_started',
        priority: 'high',
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        projectKey: 'ENG',
        taskTypes: [],
        issueType: 'story',
        storyPoints: 5,
      }),
    });
    expect(t1.status).toBe(201);
    const first = (await t1.json()) as {
      task: { key: string; issueKey: string | null; issueType: string; storyPoints: number };
    };
    expect(first.task.issueKey).toBeNull();
    expect(first.task.issueType).toBe('story');
    expect(first.task.storyPoints).toBe(5);

    const t2 = await browser('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Second issue',
        description: '',
        status: 'not_started',
        priority: null,
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        projectKey: 'ENG',
        taskTypes: [],
        issueType: 'bug',
        storyPoints: 3,
      }),
    });
    expect(t2.status).toBe(201);

    // Enabling prefix backfills ENG-1 and ENG-2 in seq order.
    const setPrefix = await browser('/api/projects/ENG', {
      method: 'PATCH',
      body: JSON.stringify({ issuePrefix: 'eng' }),
    });
    expect(setPrefix.status).toBe(200);

    const listed = (await (await browser('/api/tasks?view=all&project=ENG')).json()) as {
      tasks: Array<{ title: string; issueKey: string | null }>;
    };
    expect(listed.tasks.map((t) => [t.title, t.issueKey])).toEqual(
      expect.arrayContaining([
        ['First issue', 'ENG-1'],
        ['Second issue', 'ENG-2'],
      ]),
    );

    // Changing prefix after keys were issued is locked (409).
    const lockCheck = await browser('/api/projects/ENG', {
      method: 'PATCH',
      body: JSON.stringify({ issuePrefix: 'ENG2' }),
    });
    expect(lockCheck.status).toBe(409);
    expect((await lockCheck.json()) as { error: string }).toEqual({ error: 'issue_prefix_locked' });

    // Creating a second project with the same prefix fails globally (409).
    const dupPrefix = await browser('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        key: 'ENGDUP',
        name: 'Duplicate Prefix',
        visibility: 'workspace',
        issuePrefix: 'ENG',
      }),
    });
    expect(dupPrefix.status).toBe(409);
    expect((await dupPrefix.json()) as { error: string }).toEqual({ error: 'issue_prefix_exists' });

    // Creating a new task allocates ENG-3 atomically, and replay does not skip ENG-4.
    const mutationKey = '00000000-0000-4000-8000-000000000042';
    const createPayload = JSON.stringify({
      mutationKey,
      title: 'Third issue',
      description: '',
      status: 'not_started',
      priority: null,
      effort: null,
      assigneeEmail: null,
      dueDate: null,
      projectKey: 'ENG',
      taskTypes: [],
    });
    const t3a = await browser('/api/tasks', { method: 'POST', body: createPayload });
    expect(t3a.status).toBe(201);
    expect(((await t3a.json()) as { task: { issueKey: string } }).task.issueKey).toBe('ENG-3');

    const t3b = await browser('/api/tasks', { method: 'POST', body: createPayload });
    expect(t3b.status).toBe(200);
    expect(((await t3b.json()) as { task: { issueKey: string } }).task.issueKey).toBe('ENG-3');

    // Next distinct creation allocates ENG-4 (proving replay did not burn a counter) and FTS stays intact.
    const t4 = await browser('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Fourth searchable issue',
        description: 'uniqueftsneedle',
        status: 'not_started',
        priority: null,
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        projectKey: 'ENG',
        taskTypes: [],
      }),
    });
    expect(t4.status).toBe(201);
    expect(((await t4.json()) as { task: { issueKey: string } }).task.issueKey).toBe('ENG-4');

    const ftsHit = (await (await browser('/api/tasks?view=all&q=uniqueftsneedle')).json()) as {
      tasks: Array<{ issueKey: string | null }>;
    };
    expect(ftsHit.tasks.map((t) => t.issueKey)).toEqual(['ENG-4']);
  });

  it('handles full sprint lifecycle, atomic rollover, velocity snapshots, and restore cleanup', async () => {
    const { browser, rawDb } = await createFixture();

    await browser('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        key: 'PLAT',
        name: 'Platform',
        visibility: 'workspace',
        issuePrefix: 'PLT',
        sprintsEnabled: false,
      }),
    });

    // Sprints must be enabled before creating a sprint.
    const blockedCreate = await browser('/api/projects/PLAT/sprints', {
      method: 'POST',
      body: JSON.stringify({ name: 'Sprint 1' }),
    });
    expect(blockedCreate.status).toBe(409);
    expect((await blockedCreate.json()) as { error: string }).toEqual({
      error: 'sprints_disabled',
    });

    // Enable sprints.
    const enableRes = await browser('/api/projects/PLAT', {
      method: 'PATCH',
      body: JSON.stringify({ sprintsEnabled: true }),
    });
    expect(enableRes.status).toBe(200);

    // Create two planned sprints (one auto-named, one named).
    const s1Res = await browser('/api/projects/PLAT/sprints', {
      method: 'POST',
      body: JSON.stringify({ goal: 'Ship auth v2' }),
    });
    expect(s1Res.status).toBe(201);
    const s1 = ((await s1Res.json()) as { sprint: { key: string; name: string } }).sprint;
    expect(s1.name).toBe('PLT Sprint 1');

    const s2Res = await browser('/api/projects/PLAT/sprints', {
      method: 'POST',
      body: JSON.stringify({
        name: 'PLT Sprint 2',
        startDate: '2026-12-26',
        endDate: '2027-01-08',
      }),
    });
    expect(s2Res.status).toBe(201);
    const s2 = ((await s2Res.json()) as { sprint: { key: string } }).sprint;

    // Cannot disable sprints while planned sprints exist.
    const disableBlocked = await browser('/api/projects/PLAT', {
      method: 'PATCH',
      body: JSON.stringify({ sprintsEnabled: false }),
    });
    expect(disableBlocked.status).toBe(409);

    // Starting sprint without dates fails with 400 sprint_dates_required.
    const startNoDates = await browser(`/api/projects/PLAT/sprints/${s1.key}/start`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(startNoDates.status).toBe(400);

    // Start sprint 1 with dates.
    const start1 = await browser(`/api/projects/PLAT/sprints/${s1.key}/start`, {
      method: 'POST',
      body: JSON.stringify({ startDate: '2026-12-11', endDate: '2026-12-25' }),
    });
    expect(start1.status).toBe(200);

    // Cannot start a second active sprint in the same project.
    const start2 = await browser(`/api/projects/PLAT/sprints/${s2.key}/start`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(start2.status).toBe(409);
    expect((await start2.json()) as { error: string }).toMatchObject({
      error: 'active_sprint_exists',
    });

    // Create an epic, two sprint stories (one done, one in_progress), and one archived sprint task.
    const epicRes = await browser('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Identity Modernization',
        description: '',
        status: 'in_progress',
        priority: 'high',
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        projectKey: 'PLAT',
        taskTypes: [],
        issueType: 'epic',
      }),
    });
    expect(epicRes.status).toBe(201);
    const epic = ((await epicRes.json()) as { task: { key: string; issueKey: string } }).task;

    // Epics cannot join sprints.
    const epicSprintFail = await browser(`/api/tasks/${epic.key}`, {
      method: 'PATCH',
      body: JSON.stringify({ sprintKey: s1.key }),
    });
    expect(epicSprintFail.status).toBe(400);
    expect((await epicSprintFail.json()) as { error: string }).toEqual({
      error: 'epic_cannot_join_sprint',
    });

    const doneTaskRes = await browser('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Completed story',
        description: '',
        status: 'done',
        priority: 'medium',
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        projectKey: 'PLAT',
        taskTypes: [],
        issueType: 'story',
        storyPoints: 8,
        sprintKey: s1.key,
        epicKey: epic.issueKey,
      }),
    });
    expect(doneTaskRes.status).toBe(201);
    const doneTask = ((await doneTaskRes.json()) as { task: { key: string } }).task;

    const wipTaskRes = await browser('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Carryover story',
        description: '',
        status: 'in_progress',
        priority: 'high',
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        projectKey: 'PLAT',
        taskTypes: [],
        issueType: 'story',
        storyPoints: 5,
        sprintKey: s1.key,
        epicKey: epic.key,
      }),
    });
    expect(wipTaskRes.status).toBe(201);
    const wipTask = ((await wipTaskRes.json()) as { task: { key: string; version: number } }).task;

    // Subtask auto-gets issueType=subtask and cannot join a sprint.
    const subRes = await browser('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Subtask of carryover',
        description: '',
        status: 'not_started',
        priority: null,
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        projectKey: 'PLAT',
        taskTypes: [],
        parentTaskKey: wipTask.key,
      }),
    });
    expect(subRes.status).toBe(201);
    const subtask = ((await subRes.json()) as { task: { key: string; issueType: string } }).task;
    expect(subtask.issueType).toBe('subtask');

    const subSprintFail = await browser(`/api/tasks/${subtask.key}`, {
      method: 'PATCH',
      body: JSON.stringify({ sprintKey: s1.key }),
    });
    expect(subSprintFail.status).toBe(400);
    expect((await subSprintFail.json()) as { error: string }).toEqual({
      error: 'subtask_cannot_join_sprint',
    });

    // Archive a task while it is in active sprint 1, to verify restore clears completed sprint later.
    const archivedInSprintRes = await browser('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Archived during sprint',
        description: '',
        status: 'not_started',
        priority: null,
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        projectKey: 'PLAT',
        taskTypes: [],
        sprintKey: s1.key,
      }),
    });
    const archivedInSprint = (
      (await archivedInSprintRes.json()) as { task: { key: string; version: number } }
    ).task;
    expect((await browser(`/api/tasks/${archivedInSprint.key}`, { method: 'DELETE' })).status).toBe(
      200,
    );

    // Check epic detail progress.
    const epicDetail = (
      (await (await browser(`/api/tasks/${epic.key}`)).json()) as {
        task: {
          epicProgress: {
            total: number;
            completed: number;
            totalPoints: number;
            completedPoints: number;
          };
          epicIssues: Array<{ key: string }>;
        };
      }
    ).task;
    expect(epicDetail.epicProgress).toEqual({
      total: 2,
      completed: 1,
      totalPoints: 13,
      completedPoints: 8,
    });
    expect(epicDetail.epicIssues).toHaveLength(2);

    // Backlog ranking uses backlog_rank independently of manual_sort_key.
    const rankRes = await browser(`/api/tasks/${wipTask.key}/reorder`, {
      method: 'POST',
      headers: { 'If-Match': `"${wipTask.version}"` },
      body: JSON.stringify({
        rankScope: 'backlog',
        sprintKey: s1.key,
        beforeTaskKey: doneTask.key,
      }),
    });
    expect(rankRes.status).toBe(200);
    const ranked = (await rankRes.json()) as { backlogRank: string; sprintKey: string };
    expect(ranked.sprintKey).toBe(s1.key);
    expect(ranked.backlogRank).toBeTruthy();

    // Complete sprint 1 rolling unfinished work into planned sprint 2!
    const complete1 = await browser(`/api/projects/PLAT/sprints/${s1.key}/complete`, {
      method: 'POST',
      body: JSON.stringify({ rolloverTarget: 'sprint', targetSprintKey: s2.key }),
    });
    expect(complete1.status).toBe(200);
    const completedPayload = (await complete1.json()) as {
      sprint: {
        state: string;
        snapshot: {
          completedIssueCount: number;
          completedPoints: number;
          rolledOverIssueCount: number;
          rolledOverPoints: number;
        };
      };
      rolledOverTaskKeys: string[];
      completedCount: number;
      rolledOverCount: number;
    };
    expect(completedPayload.sprint.state).toBe('completed');
    expect(completedPayload.sprint.snapshot).toEqual({
      completedIssueCount: 1,
      completedPoints: 8,
      rolledOverIssueCount: 1,
      rolledOverPoints: 5,
    });
    expect(completedPayload.rolledOverTaskKeys).toEqual([wipTask.key]);

    // Second completion fails cleanly with 409 sprint_not_active.
    const doubleComplete = await browser(`/api/projects/PLAT/sprints/${s1.key}/complete`, {
      method: 'POST',
      body: JSON.stringify({ rolloverTarget: 'backlog' }),
    });
    expect(doubleComplete.status).toBe(409);

    // Completed sprint cannot be edited.
    const editCompleted = await browser(`/api/projects/PLAT/sprints/${s1.key}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Renamed closed sprint' }),
    });
    expect(editCompleted.status).toBe(409);

    // Carryover task is now in sprint 2 with a sprint_rolled_over event; done task stayed in sprint 1.
    const wipAfter = (
      (await (await browser(`/api/tasks/${wipTask.key}`)).json()) as {
        task: { sprint: { key: string } | null; activity: Array<{ action: string }> };
      }
    ).task;
    expect(wipAfter.sprint?.key).toBe(s2.key);
    expect(wipAfter.activity.some((entry) => entry.action === 'sprint_rolled_over')).toBe(true);

    // Restoring the task archived during sprint 1 clears its completed sprint_id!
    const restoreRes = await browser(`/api/tasks/${archivedInSprint.key}/restore`, {
      method: 'POST',
    });
    expect(restoreRes.status).toBe(200);
    const restoredTask = (
      (await (await browser(`/api/tasks/${archivedInSprint.key}`)).json()) as {
        task: { sprint: { key: string } | null };
      }
    ).task;
    expect(restoredTask.sprint).toBeNull();

    // Deleting planned sprint 2 moves carryover task back to product backlog cleanly.
    const delS2 = await browser(`/api/projects/PLAT/sprints/${s2.key}`, { method: 'DELETE' });
    expect(delS2.status).toBe(200);
    const wipBacklog = (
      (await (await browser(`/api/tasks/${wipTask.key}`)).json()) as {
        task: { sprint: { key: string } | null };
      }
    ).task;
    expect(wipBacklog.sprint).toBeNull();

    // Direct SQL trigger checks: cannot move completed sprint back to active.
    expect(() =>
      rawDb.prepare("UPDATE sprints SET state = 'active' WHERE sprint_key = ?").run(s1.key),
    ).toThrow(/sprint_completed/);
  });

  it('preserves task_key_aliases on project moves, blocks epic moves with children, and supports agent API + bulk', async () => {
    const { browser, agentApi } = await createFixture();

    await browser('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        key: 'ALPHA',
        name: 'Alpha',
        visibility: 'workspace',
        issuePrefix: 'ALP',
        sprintsEnabled: true,
      }),
    });
    await browser('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        key: 'BETA',
        name: 'Beta',
        visibility: 'workspace',
        issuePrefix: 'BET',
        sprintsEnabled: true,
      }),
    });

    const epic = (
      (await (
        await browser('/api/tasks', {
          method: 'POST',
          body: JSON.stringify({
            title: 'Alpha Epic',
            description: '',
            status: 'not_started',
            priority: null,
            effort: null,
            assigneeEmail: null,
            dueDate: null,
            projectKey: 'ALPHA',
            taskTypes: [],
            issueType: 'epic',
          }),
        })
      ).json()) as { task: { key: string; issueKey: string } }
    ).task;

    const story = (
      (await (
        await browser('/api/tasks', {
          method: 'POST',
          body: JSON.stringify({
            title: 'Movable story',
            description: '',
            status: 'not_started',
            priority: 'medium',
            effort: null,
            assigneeEmail: null,
            dueDate: null,
            projectKey: 'ALPHA',
            taskTypes: [],
            issueType: 'story',
            epicKey: epic.key,
          }),
        })
      ).json()) as { task: { key: string; issueKey: string; version: number } }
    ).task;
    expect(story.issueKey).toBe('ALP-2');

    // Cannot move epic or downgrade its type while child exists (409 epic_has_children).
    const moveEpicFail = await browser(`/api/tasks/${epic.key}`, {
      method: 'PATCH',
      body: JSON.stringify({ projectKey: 'BETA' }),
    });
    expect(moveEpicFail.status).toBe(409);
    expect((await moveEpicFail.json()) as { error: string }).toEqual({
      error: 'epic_has_children',
    });

    const changeEpicTypeFail = await browser(`/api/tasks/${epic.key}`, {
      method: 'PATCH',
      body: JSON.stringify({ issueType: 'task' }),
    });
    expect(changeEpicTypeFail.status).toBe(409);

    // Move story to BETA -> clears old epic, archives ALP-2 in task_key_aliases, assigns BET-1.
    const movedRes = await browser(`/api/tasks/${story.key}`, {
      method: 'PATCH',
      body: JSON.stringify({ projectKey: 'BETA' }),
    });
    expect(movedRes.status).toBe(200);
    const moved = (
      (await movedRes.json()) as {
        task: { issueKey: string; epic: unknown; aliases: string[] };
      }
    ).task;
    expect(moved.issueKey).toBe('BET-1');
    expect(moved.epic).toBeNull();
    expect(moved.aliases).toContain('ALP-2');

    // Old alias ALP-2 still resolves in search AND in task-service reference lookup!
    const aliasSearch = (
      (await (await browser('/api/tasks?view=all&q=alp-2')).json()) as {
        tasks: Array<{ key: string }>;
      }
    ).tasks;
    expect(aliasSearch.map((t) => t.key)).toEqual([story.key]);

    // Agent API sprint endpoints enforce read-only scope and idempotency.
    const readOnlyCreate = await agentApi(
      '/api/agent/v1/projects/BETA/sprints',
      {
        method: 'POST',
        headers: { 'Idempotency-Key': 'agent-sprint-ro-1' },
        body: JSON.stringify({ name: 'Blocked' }),
      },
      'read',
    );
    expect(readOnlyCreate.status).toBe(403);

    const agentSprintRes = await agentApi('/api/agent/v1/projects/BETA/sprints', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'agent-sprint-create-1' },
      body: JSON.stringify({ name: 'Beta Sprint 1' }),
    });
    expect(agentSprintRes.status).toBe(201);
    const betaSprint = ((await agentSprintRes.json()) as { sprint: { key: string } }).sprint;

    // Replaying with the exact same Idempotency-Key replays instead of duplicating.
    const replayRes = await agentApi('/api/agent/v1/projects/BETA/sprints', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'agent-sprint-create-1' },
      body: JSON.stringify({ name: 'Beta Sprint 1' }),
    });
    expect(replayRes.status).toBe(201);
    expect(replayRes.headers.get('X-Idempotent-Replay')).toBe('true');

    // Bulk move story into Beta Sprint 1.
    const bulkRes = await browser('/api/tasks/bulk', {
      method: 'POST',
      body: JSON.stringify({
        taskKeys: [story.key],
        action: { kind: 'sprint', sprintKey: betaSprint.key },
      }),
    });
    expect(bulkRes.status).toBe(200);
    expect((await bulkRes.json()) as { updated: string[]; failed: unknown[] }).toEqual({
      updated: [story.key],
      failed: [],
    });
  });

  it('degrades safely on a pre-0034 database (additive rollout window)', async () => {
    const { browser } = await createFixture({
      maxMigration: '0033_portal_event_work_intents.sql',
    });

    // Legacy reads & writes still work cleanly before 0034 is applied.
    const projectsRes = await browser('/api/projects');
    expect(projectsRes.status).toBe(200);
    const listRes = await browser('/api/tasks?view=all');
    expect(listRes.status).toBe(200);

    const createLegacy = await browser('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Pre-0034 legacy task',
        description: '',
        status: 'not_started',
        priority: null,
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        projectKey: tenantProfile.defaultProjectKey,
        taskTypes: [],
      }),
    });
    expect(createLegacy.status).toBe(201);

    // Explicit sprint routes, agile writes, and agile list filters return 503 agile_migration_required.
    const sprints503 = await browser(`/api/projects/${tenantProfile.defaultProjectKey}/sprints`);
    expect(sprints503.status).toBe(503);
    expect((await sprints503.json()) as { error: string }).toMatchObject({
      error: 'agile_migration_required',
    });

    const agileCreate503 = await browser('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Agile write before 0034',
        description: '',
        status: 'not_started',
        priority: null,
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        projectKey: tenantProfile.defaultProjectKey,
        taskTypes: [],
        storyPoints: 5,
      }),
    });
    expect(agileCreate503.status).toBe(503);

    const agileFilter503 = await browser('/api/tasks?view=all&sprint=active');
    expect(agileFilter503.status).toBe(503);
  });

  it('evaluates Jira filter-query predicates (type, sprint, epic, points)', () => {
    const tasks = [
      {
        title: 'Fix OAuth',
        priority: 'high',
        status: 'in_progress',
        dueDate: null,
        issueType: 'bug',
        storyPoints: 5,
        sprint: { key: 'sp-1', name: 'Sprint 1', state: 'active' },
        epic: { key: 'ep-1', issueKey: 'ENG-1', title: 'Auth' },
      },
      {
        title: 'Docs cleanup',
        priority: 'low',
        status: 'backlog',
        dueDate: null,
        issueType: 'task',
        storyPoints: null,
        sprint: null,
        epic: null,
      },
    ];

    const bugInActive = parseFilterQuery('type:bug & sprint:active & points:>=5 & epic:eng-1');
    expect(tasks.filter((task) => evaluateFilterQuery(bugInActive, task))).toHaveLength(1);

    const unestimatedBacklog = parseFilterQuery('sprint:none & points:none & epic:none');
    expect(
      tasks.filter((task) => evaluateFilterQuery(unestimatedBacklog, task)).map((t) => t.title),
    ).toEqual(['Docs cleanup']);
  });

  it('registers and executes MCP sprint and agile task tools end-to-end', async () => {
    const { browser, agentApi, env, admin } = await createFixture();
    await browser('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        key: 'MCP',
        name: 'MCP Agile',
        visibility: 'workspace',
        issuePrefix: 'MCP',
        sprintsEnabled: true,
      }),
    });

    type ToolHandler = (
      args: Record<string, unknown>,
    ) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
    const tools = new Map<string, ToolHandler>();
    const fakeServer = {
      registerTool(name: string, _config: unknown, handler: ToolHandler) {
        tools.set(name, handler);
      },
    } as unknown as McpServer;

    registerTasksMcpTools(fakeServer, {
      client: {
        clientId: 'agent-write',
        name: 'Test Agent',
        runtime: 'vitest',
        scope: 'read_write',
      },
      profile: {
        organizationName: tenantProfile.organizationName,
        defaultProjectKey: tenantProfile.defaultProjectKey,
        agent: tenantProfile.agent,
      },
      backend: new D1TaskReadBackend(env.DB),
      access: {
        identity: {
          principal: {
            reference: String(admin.id),
            kind: 'human',
            name: 'Alex Admin',
            email: admin.email,
          },
          permissions: ['tasks.view', 'tasks.manage', 'tasks.comment'],
        },
      },
      callApi: (path, init) => agentApi(path, init, 'read_write'),
    });

    const invoke = async (name: string, args: Record<string, unknown>) => {
      const handler = tools.get(name);
      expect(handler, `expected MCP tool ${name}`).toBeDefined();
      const res = await handler?.(args);
      expect(res?.isError).not.toBe(true);
      return JSON.parse(res?.content[0]?.text ?? '{}') as Record<string, unknown>;
    };

    const created = (await invoke('sprint_create', {
      project: 'MCP',
      name: 'MCP Sprint 1',
      goal: 'Ship MCP sprint tools',
      idempotencyKey: 'mcp-sprint-create-1',
    })) as { sprint: { key: string; state: string } };
    expect(created.sprint.state).toBe('planned');

    const started = (await invoke('sprint_start', {
      project: 'MCP',
      sprintKey: created.sprint.key,
      startDate: '2026-12-11',
      endDate: '2026-12-25',
      idempotencyKey: 'mcp-sprint-start-1',
    })) as { sprint: { state: string } };
    expect(started.sprint.state).toBe('active');

    const listed = (await invoke('sprint_list', {
      project: 'MCP',
      state: ['active'],
    })) as { sprints: Array<{ key: string }> };
    expect(listed.sprints.map((s) => s.key)).toEqual([created.sprint.key]);

    const completed = (await invoke('sprint_complete', {
      project: 'MCP',
      sprintKey: created.sprint.key,
      rolloverTarget: 'backlog',
      idempotencyKey: 'mcp-sprint-complete-1',
    })) as { sprint: { state: string } };
    expect(completed.sprint.state).toBe('completed');

    const planned2 = (await invoke('sprint_create', {
      project: 'MCP',
      name: 'MCP Sprint 2',
      idempotencyKey: 'mcp-sprint-create-2',
    })) as { sprint: { key: string } };

    const deleted = (await invoke('sprint_delete', {
      project: 'MCP',
      sprintKey: planned2.sprint.key,
      idempotencyKey: 'mcp-sprint-delete-2',
    })) as { ok: boolean; deletedSprintKey: string };
    expect(deleted).toEqual({ ok: true, deletedSprintKey: planned2.sprint.key });
  });

  it('covers review hardening: backlog rank safety, legacy subtask healing, concurrent completion, prefixless move, and M1/M2/M10', async () => {
    const { browser, agentApi, rawDb } = await createFixture();

    // I2: POST /api/agent/v1/projects is not exposed to agent credentials.
    const agentCreateProject = await agentApi('/api/agent/v1/projects', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'agent-proj-blocked-1' },
      body: JSON.stringify({ key: 'NOPE', name: 'Blocked', visibility: 'workspace' }),
    });
    expect(agentCreateProject.status).toBe(404);

    await browser('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        key: 'HARD',
        name: 'Hardening',
        visibility: 'workspace',
        issuePrefix: 'HRD',
        sprintsEnabled: true,
      }),
    });
    await browser('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        key: 'NOPFX',
        name: 'No Prefix Project',
        visibility: 'workspace',
      }),
    });

    // B1: Newly created tasks get initial backlog_rank; reordering does NOT rewrite sibling ranks or versions.
    const makeTask = async (title: string, extra: Record<string, unknown> = {}) => {
      const res = await browser('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          title,
          description: '',
          status: 'not_started',
          priority: null,
          effort: null,
          assigneeEmail: null,
          dueDate: null,
          projectKey: 'HARD',
          taskTypes: [],
          ...extra,
        }),
      });
      expect(res.status).toBe(201);
      return (
        (await res.json()) as {
          task: {
            key: string;
            seq: number;
            issueKey: string;
            backlogRank: string;
            version: number;
          };
        }
      ).task;
    };

    const a = await makeTask('Backlog A');
    const b = await makeTask('Backlog B');
    const c = await makeTask('Backlog C');
    expect(a.backlogRank).toBeTruthy();
    expect(b.backlogRank).toBeTruthy();
    expect(c.backlogRank).toBeTruthy();

    // Move C before B: A and B keep their exact backlog_rank and version.
    const moveC = await browser(`/api/tasks/${c.key}/reorder`, {
      method: 'POST',
      headers: { 'If-Match': `"${c.version}"` },
      body: JSON.stringify({ rankScope: 'backlog', beforeTaskKey: b.key }),
    });
    expect(moveC.status).toBe(200);
    const siblingAfter = rawDb
      .prepare('SELECT task_key, backlog_rank, version FROM tasks WHERE task_key IN (?, ?)')
      .all(a.key, b.key) as Array<{ task_key: string; backlog_rank: string; version: number }>;
    expect(siblingAfter).toEqual(
      expect.arrayContaining([
        { task_key: a.key, backlog_rank: a.backlogRank, version: 1 },
        { task_key: b.key, backlog_rank: b.backlogRank, version: 1 },
      ]),
    );

    // Dropping between tied neighbor ranks breaks the tie cleanly with strictly ascending ranks (200, never stuck 409).
    rawDb.prepare('UPDATE tasks SET backlog_rank = ? WHERE task_key = ?').run(a.backlogRank, b.key);
    const orderedPair = rawDb
      .prepare(
        'SELECT task_key FROM tasks WHERE task_key IN (?, ?) ORDER BY backlog_rank, sort_key, seq',
      )
      .all(a.key, b.key) as Array<{ task_key: string }>;
    const tieBreak = await browser(`/api/tasks/${c.key}/reorder`, {
      method: 'POST',
      body: JSON.stringify({ rankScope: 'backlog', beforeTaskKey: orderedPair[1]?.task_key }),
    });
    expect(tieBreak.status).toBe(200);
    const ranksAfterTieBreak = rawDb
      .prepare(
        'SELECT task_key, backlog_rank FROM tasks WHERE task_key IN (?, ?, ?) ORDER BY backlog_rank',
      )
      .all(a.key, b.key, c.key) as Array<{ task_key: string; backlog_rank: string }>;
    expect(ranksAfterTieBreak.map((r) => r.task_key)).toEqual([
      orderedPair[0]?.task_key,
      c.key,
      orderedPair[1]?.task_key,
    ]);
    expect(new Set(ranksAfterTieBreak.map((r) => r.backlog_rank)).size).toBe(3);

    // B2: Child row inserted by older code as issue_type='task' with parent_task_id can be PATCHed and heals to 'subtask'.
    rawDb
      .prepare(
        `INSERT INTO tasks (task_key, seq, title, description, status, sort_key, created_by_user_id, workspace_id, project_id, parent_task_id, issue_type)
         SELECT 'TASK-LEGACY-SUB', (SELECT COALESCE(MAX(seq), 0) + 1 FROM tasks), 'Legacy child', '', 'not_started', 'a', t.created_by_user_id, t.workspace_id, t.project_id, t.id, 'task'
         FROM tasks t WHERE t.task_key = ?`,
      )
      .run(a.key);
    const patchLegacySub = await browser('/api/tasks/TASK-LEGACY-SUB', {
      method: 'PATCH',
      body: JSON.stringify({ title: 'Legacy child edited' }),
    });
    expect(patchLegacySub.status).toBe(200);
    expect(((await patchLegacySub.json()) as { task: { issueType: string } }).task.issueType).toBe(
      'subtask',
    );

    // Reverse B2: Un-nesting a backfilled subtask via legacy SQL succeeds and heals to 'task' on next PATCH.
    rawDb
      .prepare("UPDATE tasks SET parent_task_id = NULL WHERE task_key = 'TASK-LEGACY-SUB'")
      .run();
    const patchUnnested = await browser('/api/tasks/TASK-LEGACY-SUB', {
      method: 'PATCH',
      body: JSON.stringify({ status: 'in_progress' }),
    });
    expect(patchUnnested.status).toBe(200);
    expect(((await patchUnnested.json()) as { task: { issueType: string } }).task.issueType).toBe(
      'task',
    );

    // M2: T-<seq> search resolves the task by sequence number cleanly.
    const seqSearch = (
      (await (await browser(`/api/tasks?view=all&project=HARD&q=T-${a.seq}`)).json()) as {
        tasks: Array<{ key: string }>;
      }
    ).tasks;
    expect(seqSearch.map((t) => t.key)).toContain(a.key);

    // I5: Moving a task from prefixed project (HARD) to prefixless project (NOPFX) clears issueKey & archives alias.
    const moveToPrefixless = await browser(`/api/tasks/${a.key}`, {
      method: 'PATCH',
      body: JSON.stringify({ projectKey: 'NOPFX' }),
    });
    expect(moveToPrefixless.status).toBe(200);
    const movedPrefixless = (
      (await moveToPrefixless.json()) as {
        task: { issueKey: string | null; aliases: string[] };
      }
    ).task;
    expect(movedPrefixless.issueKey).toBeNull();
    expect(movedPrefixless.aliases).toContain(a.issueKey);
    const oldAliasHit = (
      (await (await browser(`/api/tasks?view=all&q=${a.issueKey.toLowerCase()}`)).json()) as {
        tasks: Array<{ key: string }>;
      }
    ).tasks;
    expect(oldAliasHit.map((t) => t.key)).toEqual([a.key]);

    // M1: Malformed JSON returns 400 invalid_json on sprint create/start/complete.
    const badJsonCreate = await browser('/api/projects/HARD/sprints', {
      method: 'POST',
      body: '{not-json',
    });
    expect(badJsonCreate.status).toBe(400);
    expect((await badJsonCreate.json()) as { error: string }).toEqual({ error: 'invalid_json' });

    // Create & start sprint, add a done unscheduled task to verify sprint=planning excludes it (I1/M5).
    const spRes = await browser('/api/projects/HARD/sprints', {
      method: 'POST',
      body: JSON.stringify({ name: 'HRD Sprint 1' }),
    });
    const sp = ((await spRes.json()) as { sprint: { key: string } }).sprint;
    expect(
      (
        await browser(`/api/projects/HARD/sprints/${sp.key}/start`, {
          method: 'POST',
          body: JSON.stringify({ startDate: '2026-12-11', endDate: '2026-12-25' }),
        })
      ).status,
    ).toBe(200);

    const epic = await makeTask('Hardening Epic', { issueType: 'epic' });
    const doneInSprint = await makeTask('Done in sprint', {
      status: 'done',
      storyPoints: 5,
      sprintKey: sp.key,
      epicKey: epic.key,
    });
    const doneUnscheduled = await makeTask('Old done backlog', { status: 'done' });
    const sprintItem = await makeTask('Sprint item', {
      sprintKey: sp.key,
      storyPoints: 3,
      epicKey: epic.key,
    });
    const sprintItem2 = await makeTask('Sprint item 2', { sprintKey: sp.key });
    const planningList = (
      (await (
        await browser('/api/tasks?view=all&project=HARD&sprint=planning&sort=backlog')
      ).json()) as { tasks: Array<{ key: string }> }
    ).tasks.map((t) => t.key);
    expect(planningList).toContain(sprintItem.key);
    expect(planningList).toContain(doneInSprint.key);
    expect(planningList).not.toContain(doneUnscheduled.key);

    // Concurrent completeSprint calls: exactly one 200 and one 409, single rollover audit event.
    const [r1, r2] = await Promise.all([
      browser(`/api/projects/HARD/sprints/${sp.key}/complete`, {
        method: 'POST',
        body: JSON.stringify({ rolloverTarget: 'backlog' }),
      }),
      browser(`/api/projects/HARD/sprints/${sp.key}/complete`, {
        method: 'POST',
        body: JSON.stringify({ rolloverTarget: 'backlog' }),
      }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const completionAudits = rawDb
      .prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'sprint.completed'")
      .get() as { n: number };
    expect(completionAudits.n).toBe(1);

    // Dragging between rolled-over tasks and existing backlog tasks works cleanly (no 409 rank tie!).
    const dragRolled = await browser(`/api/tasks/${sprintItem2.key}/reorder`, {
      method: 'POST',
      body: JSON.stringify({ rankScope: 'backlog', beforeTaskKey: sprintItem.key }),
    });
    expect(dragRolled.status).toBe(200);

    // Server-computed epicProgress includes completed-sprint done issues even when queried via issueType=epic!
    const epicsList = (
      (await (await browser('/api/tasks?view=all&project=HARD&issueType=epic')).json()) as {
        tasks: Array<{
          key: string;
          epicProgress?: {
            total: number;
            completed: number;
            totalPoints: number;
            completedPoints: number;
          };
        }>;
      }
    ).tasks;
    expect(epicsList.find((item) => item.key === epic.key)?.epicProgress).toEqual({
      total: 2,
      completed: 1,
      totalPoints: 8,
      completedPoints: 5,
    });

    // I4: Saving Project Settings with no setting changes still backfills keyless tasks left by older code.
    rawDb
      .prepare(
        `INSERT INTO tasks (task_key, seq, title, description, status, sort_key, created_by_user_id, workspace_id, project_id, issue_key)
         SELECT 'TASK-KEYLESS-ROLLBACK', (SELECT COALESCE(MAX(seq), 0) + 1 FROM tasks), 'Keyless rollback task', '', 'not_started', 'a', t.created_by_user_id, t.workspace_id, t.project_id, NULL
         FROM tasks t WHERE t.task_key = ?`,
      )
      .run(b.key);
    const backfillRes = await browser('/api/projects/HARD', {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Hardening' }),
    });
    expect(backfillRes.status).toBe(200);
    const backfilledRow = rawDb
      .prepare("SELECT issue_key FROM tasks WHERE task_key = 'TASK-KEYLESS-ROLLBACK'")
      .get() as { issue_key: string | null };
    expect(backfilledRow.issue_key).toMatch(/^HRD-\d+$/);

    // M10: Setting created_by_user_id = NULL on a completed sprint (FK ON DELETE SET NULL) is allowed.
    expect(() =>
      rawDb
        .prepare('UPDATE sprints SET created_by_user_id = NULL WHERE sprint_key = ?')
        .run(sp.key),
    ).not.toThrow();
  });
});
