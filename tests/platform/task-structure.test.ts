import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskAppEnv } from '../../src/app-env';
import { SqliteDatabase } from '../../src/platform/sqlite/driver';
import { readMigrations, runMigrations } from '../../src/platform/sqlite/migrate';
import { createTask, updateTask } from '../../src/tasks/api';
import { projectSections, reorderTask } from '../../src/tasks/structure';
import { effectiveMigrationsDirectory } from '../support/migrations';

type Payload = {
  task: {
    key: string;
    parent: { key: string } | null;
    subtaskCount: number;
    completedSubtaskCount: number;
  };
  section: { key: string };
  sections: { key: string }[];
};
const identity = vi.hoisted(() => ({
  user: { id: 0, email: 'structure@example.org' },
  auditUserId: 0,
}));
vi.mock('../../src/identity/context', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireTasksSession: async () => identity,
}));

describe('task structure API on the Node SQLite / D1 SQL port', () => {
  let db: SqliteDatabase;
  const app = new Hono<TaskAppEnv>();
  app.get('/projects/:projectKey/sections', projectSections);
  app.post('/projects/:projectKey/sections', projectSections);
  app.patch('/projects/:projectKey/sections/:sectionKey', projectSections);
  app.delete('/projects/:projectKey/sections/:sectionKey', projectSections);
  app.post('/tasks', createTask);
  app.patch('/tasks/:taskKey', updateTask);
  app.post('/tasks/:taskKey/reorder', reorderTask);
  function request(path: string, method = 'GET', data?: object) {
    return app.request(
      path,
      {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(data
          ? {
              body: JSON.stringify(
                path === '/tasks' && method === 'POST'
                  ? {
                      status: 'not_started',
                      priority: null,
                      effort: null,
                      assigneeEmail: null,
                      dueDate: null,
                      taskTypes: [],
                      ...data,
                    }
                  : data,
              ),
            }
          : {}),
      },
      { DB: db } as unknown as TaskAppEnv['Bindings'],
    );
  }
  beforeEach(() => {
    db = new SqliteDatabase(':memory:');
    runMigrations(db.raw, readMigrations(effectiveMigrationsDirectory()));
    db.raw.exec(`INSERT INTO users(email) VALUES ('structure@example.org');`);
    identity.user.id = Number(
      db.raw.prepare("SELECT id FROM users WHERE email='structure@example.org'").get()?.id,
    );
    identity.auditUserId = identity.user.id;
    db.raw
      .prepare(
        "INSERT INTO workspace_members(workspace_id,user_id,role) SELECT id,?,'owner' FROM workspaces LIMIT 1",
      )
      .run(identity.user.id);
    db.raw
      .prepare(
        "INSERT OR IGNORE INTO user_permissions(user_id,permission_key) VALUES (?,'tasks.view')",
      )
      .run(identity.user.id);
    for (const key of ['ONE', 'TWO'])
      db.raw
        .prepare(
          'INSERT INTO projects(workspace_id,project_key,name,created_by_user_id) SELECT id,?,?,? FROM workspaces LIMIT 1',
        )
        .run(key, key, identity.user.id);
  });
  afterEach(() => db.close());
  async function task(title: string, extra: object = {}) {
    const response = await request('/tasks', 'POST', {
      title,
      description: '',
      projectKey: 'ONE',
      status: 'not_started',
      priority: null,
      effort: null,
      assigneeEmail: null,
      dueDate: null,
      taskTypes: [],
      ...extra,
    });
    expect(response.status, await response.clone().text()).toBe(201);
    return (await response.json<Payload>()).task;
  }
  it('creates and updates parents, rejects cycles and cross-project parents, and counts completed children', async () => {
    const parent = await task('Parent');
    const child = await task('Child', { parentTaskKey: parent.key, status: 'done' });
    expect(child.parent?.key).toBe(parent.key);
    expect(
      (await request(`/tasks/${parent.key}`, 'PATCH', { parentTaskKey: child.key })).status,
    ).toBe(400);
    expect(
      (
        await request('/tasks', 'POST', {
          title: 'Bad',
          description: '',
          projectKey: 'TWO',
          parentTaskKey: parent.key,
        })
      ).status,
    ).toBe(400);
    const refreshed = await request(`/tasks/${parent.key}`, 'PATCH', { title: 'Renamed' });
    expect((await refreshed.json<Payload>()).task).toMatchObject({
      subtaskCount: 1,
      completedSubtaskCount: 1,
    });
    expect((await request(`/tasks/${child.key}`, 'PATCH', { parentTaskKey: null })).status).toBe(
      200,
    );
    expect(() =>
      db.raw.prepare('UPDATE tasks SET parent_task_id=id WHERE task_key=?').run(parent.key),
    ).toThrow('invalid_parent');
  });
  it('creates, renames, reorders and archives sections while retaining tasks', async () => {
    const section = (
      await (await request('/projects/ONE/sections', 'POST', { name: 'First' })).json<Payload>()
    ).section;
    const second = (
      await (
        await request('/projects/ONE/sections', 'POST', {
          name: 'Second',
          beforeSectionKey: section.key,
        })
      ).json<Payload>()
    ).section;
    expect(
      (await (await request('/projects/ONE/sections')).json<Payload>()).sections.map(
        (s: { key: string }) => s.key,
      ),
    ).toEqual([second.key, section.key]);
    expect(
      (await request(`/projects/ONE/sections/${section.key}`, 'PATCH', { name: 'Renamed' })).status,
    ).toBe(200);
    const entry = await task('Section task', { sectionKey: section.key });
    expect(
      (
        await request('/tasks', 'POST', {
          title: 'Bad',
          description: '',
          projectKey: 'TWO',
          sectionKey: section.key,
        })
      ).status,
    ).toBe(400);
    expect((await request(`/projects/ONE/sections/${section.key}`, 'DELETE')).status).toBe(200);
    expect(
      db.raw.prepare('SELECT section_id FROM tasks WHERE task_key=?').get(entry.key)?.section_id,
    ).toBeNull();
    identity.user.id = -1;
    expect((await request('/projects/ONE/sections')).status).toBe(404);
  });
  it('initializes legacy ordering, moves across sections, and rejects foreign neighbors', async () => {
    const a = await task('A');
    const b = await task('B');
    const c = await task('C');
    expect(
      (await request(`/tasks/${c.key}/reorder`, 'POST', { beforeTaskKey: a.key })).status,
    ).toBe(200);
    const order = db.raw
      .prepare('SELECT task_key FROM tasks ORDER BY manual_sort_key')
      .all()
      .map((r) => r.task_key);
    expect(order.indexOf(c.key)).toBeLessThan(order.indexOf(a.key));
    expect(new Set(order)).toEqual(new Set([a.key, b.key, c.key]));
    expect(
      (await request(`/tasks/${c.key}/reorder`, 'POST', { beforeTaskKey: 'missing' })).status,
    ).toBe(400);
    const section = (
      await (
        await request('/projects/ONE/sections', 'POST', { name: 'Destination' })
      ).json<Payload>()
    ).section;
    expect(
      (await request(`/tasks/${c.key}/reorder`, 'POST', { sectionKey: section.key })).status,
    ).toBe(200);
    expect(
      (await request(`/tasks/${a.key}/reorder`, 'POST', { beforeTaskKey: c.key })).status,
    ).toBe(400);
  });
});
