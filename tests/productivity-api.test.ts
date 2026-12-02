/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { getProductivity } from '../src/account/productivity';
import type { Env } from '../src/env';
import { createComment, type TaskAppEnv, type TaskIdentity } from '../src/tasks/api';
import { effectiveMigrationsDirectory } from './support/migrations';

const migrationsDirectory = effectiveMigrationsDirectory();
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

function migratedDatabase() {
  const database = new DatabaseSync(':memory:');
  for (const migration of readdirSync(migrationsDirectory)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    database.exec(readFileSync(join(migrationsDirectory, migration), 'utf8'));
  }
  return database;
}

function d1Adapter(database: DatabaseSync, extraTaskUpdateChanges = 0) {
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

  function prepare(sql: string): Prepared {
    const statement = database.prepare(sql);
    let values: unknown[] = [];
    const execute = (): Result => {
      if (/^\s*(?:SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(sql)) {
        return {
          success: true,
          meta: { changes: 0 },
          results: statement.all(...sqlValues(values)) as Record<string, unknown>[],
        };
      }
      const result = statement.run(...sqlValues(values));
      return {
        success: true,
        // Real D1 counts trigger and FTS writes in meta.changes.
        meta: {
          changes:
            Number(result.changes) +
            (/^\s*UPDATE\s+tasks\b/i.test(sql) ? extraTaskUpdateChanges : 0),
        },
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
        return {
          results: statement.all(...sqlValues(values)) as Record<string, unknown>[],
        };
      },
      async run() {
        return execute();
      },
      execute,
    };
    return prepared;
  }

  return {
    prepare,
    async batch(statements: Prepared[]) {
      database.exec('BEGIN');
      try {
        const results = statements.map((statement) => statement.execute());
        database.exec('COMMIT');
        return results;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

describe('personal productivity endpoint isolation', () => {
  it('counts assigned and actor-completed tasks, excludes other users and inaccessible projects', async () => {
    const db = migratedDatabase();
    try {
      db.exec(`INSERT INTO users(id,email,status) VALUES (100,'alice@example.test','active'),(101,'bob@example.test','active');
        INSERT OR IGNORE INTO user_permissions(user_id,permission_key) VALUES (100,'tasks.view'),(101,'tasks.view'),(100,'tasks.comment');
        INSERT INTO workspaces(id,workspace_key,name) VALUES (100,'stats','Stats');
        INSERT INTO workspace_members(workspace_id,user_id,role) VALUES (100,100,'member'),(100,101,'member');
        INSERT INTO projects(id,workspace_id,project_key,name,visibility,project_type) VALUES (100,100,'SHARED','Shared','workspace','shared'),(101,100,'SECRET','Secret','private','shared');`);
      const timestamp = new Date().toISOString();
      for (let id = 1; id <= 4; id++) {
        db.prepare(
          `INSERT INTO tasks(task_key,seq,title,status,sort_key,created_by_user_id,assignee_user_id,completed_at,workspace_id,project_id) VALUES (?,?,?,'done','a',101,?,?,100,?)`,
        ).run(
          `stats-${id}`,
          id,
          'Done',
          id === 1 || id === 4 ? 100 : 101,
          timestamp,
          id === 4 ? 101 : 100,
        );
      }
      const task = db.prepare("SELECT id FROM tasks WHERE task_key = 'stats-2'").get() as {
        id: number;
      };
      db.prepare(
        `INSERT INTO task_events(task_id,actor_user_id,action,changes_json,created_at) VALUES (?,100,'updated','{"status":{"before":"in_progress","after":"done"}}',?)`,
      ).run(task.id, timestamp);
      const api = new Hono<TaskAppEnv>();
      let signedIn = true;
      api.use('*', async (c, next) => {
        if (signedIn)
          c.set('taskIdentity', {
            user: { id: 100, email: 'alice@example.test', status: 'active' },
            session: {
              sub: '100',
              email: 'alice@example.test',
              perms: ['tasks.view'],
              exp: Math.floor(Date.now() / 1000) + 60,
            },
            auditUserId: 100,
          } satisfies TaskIdentity);
        await next();
      });
      api.get('/api/account/productivity', getProductivity);
      api.post('/api/tasks/:taskKey/comments', createComment);
      const env = { DB: d1Adapter(db), ENVIRONMENT: 'test' } as unknown as Env;
      const response = await api.request('/api/account/productivity', {}, env);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        completedToday: 2,
        topProjects: [{ key: 'SHARED', count: 2 }],
      });
      db.exec("UPDATE tasks SET created_by_user_id = 100 WHERE task_key = 'stats-1'");
      const commentRequest = () =>
        api.request(
          '/api/tasks/stats-1/comments',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ body: 'Offline comment', mutationKey: 'stable-comment-key' }),
          },
          env,
        );
      const first = await commentRequest();
      expect(first.status).toBe(201);
      const second = await commentRequest();
      expect(second.status).toBe(200);
      expect(((await second.json()) as { comment: { id: number } }).comment.id).toBe(
        ((await first.json()) as { comment: { id: number } }).comment.id,
      );
      expect(db.prepare('SELECT COUNT(*) AS count FROM task_comments').get()?.count).toBe(1);
      signedIn = false;
      expect((await api.request('/api/account/productivity', {}, env)).status).toBe(403);
    } finally {
      db.close();
    }
  });
});
