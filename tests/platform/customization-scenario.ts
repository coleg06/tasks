import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { app } from '../../src/app';
import { signSession } from '../../src/auth/session';
import type { Env } from '../../src/env';
import { D1_SLOW_MS, D1_SUITE, D1_TEST_MS } from '../support/time-budgets';
import type { AppBackend } from './app-scenario';

// biome-ignore lint/suspicious/noExplicitAny: response fixtures are checked field by field
type Json = Record<string, any>;
export function describeCustomization(label: string, open: () => Promise<AppBackend>) {
  describe(`customization on ${label}`, D1_SUITE, () => {
    let backend: AppBackend;
    let env: Env;
    const cookies: string[] = [];
    const ids: number[] = [];
    const run = (sql: string, ...args: unknown[]) =>
      env.DB.prepare(sql)
        .bind(...args)
        .run();
    const call = async (
      user: number,
      path: string,
      method = 'GET',
      body?: unknown,
      headers: Record<string, string> = {},
    ) => {
      const response = await app.request(
        `http://tasks.invalid/api/${path}`,
        {
          method,
          headers: {
            ...headers,
            Cookie: cookies[user] ?? '',
            Origin: 'http://tasks.invalid',
            'X-CSRF-Token': 'c'.repeat(43),
            'Content-Type': 'application/json',
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        env,
      );
      return {
        status: response.status,
        body: response.status === 204 ? {} : ((await response.json()) as Json),
      };
    };
    beforeAll(async () => {
      backend = await open();
      env = {
        DB: backend.db,
        ASSETS: { fetch: async () => new Response('asset') },
        ENVIRONMENT: 'local',
        SESSION_SECRET: 'customization-session-secret-0123456789abcdef0123456789',
      } as unknown as Env;
      for (let n = 0; n < 2; n++) {
        const email = `custom-${n}@example.org`;
        const row = await env.DB.prepare(
          'INSERT INTO users(email,first_name) VALUES(?,?) RETURNING id',
        )
          .bind(email, 'Example')
          .first<{ id: number }>();
        const id = Number(row?.id);
        ids.push(id);
        await run(
          "INSERT INTO workspace_members(workspace_id,user_id,role) SELECT id,?,'owner' FROM workspaces",
          id,
        );
        for (const permission of ['tasks.view', 'tasks.manage'])
          await run(
            'INSERT OR IGNORE INTO user_permissions(user_id,permission_key) VALUES(?,?)',
            id,
            permission,
          );
        const token = await signSession(env, { id, email }, ['tasks.view', 'tasks.manage']);
        cookies.push(
          `${tenantProfile.security.cookiePrefix}_session=${token}; ${tenantProfile.security.cookiePrefix}_csrf=${'c'.repeat(43)}`,
        );
      }
    }, D1_SLOW_MS);
    afterAll(async () => backend?.dispose(), D1_TEST_MS);
    it('isolates personal labels, allows workspace labels, and checks attachments', async () => {
      for (const personal of [true, false])
        expect(
          (
            await call(0, 'labels', 'POST', {
              name: personal ? 'Private' : 'Shared',
              workspaceKey: tenantProfile.workspaceKey,
              personal,
              color: 'blue',
            })
          ).status,
        ).toBe(201);
      const owner = (await call(0, 'labels')).body.labels as Json[];
      const other = (await call(1, 'labels')).body.labels as Json[];
      const privateLabel = owner.find((l) => l.name === 'Private');
      const sharedLabel = owner.find((l) => l.name === 'Shared');
      expect(privateLabel).toBeDefined();
      expect(other.map((l) => l.name)).toContain('Shared');
      expect(other.map((l) => l.name)).not.toContain('Private');
      expect(
        (await call(1, `labels/${privateLabel?.id}`, 'PATCH', { name: 'Stolen' })).status,
      ).toBe(404);
      expect((await call(1, `labels/${privateLabel?.id}`, 'DELETE')).status).toBe(404);
      const created = await call(0, 'tasks', 'POST', {
        title: 'Labeled task',
        description: '',
        status: 'not_started',
        priority: null,
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        taskTypes: [],
        projectKey: tenantProfile.defaultProjectKey,
        labelIds: [privateLabel?.id, sharedLabel?.id],
      });
      expect(created.status).toBe(201);
      const key = created.body.task.key;
      expect((await call(0, `tasks/${key}`)).body.task.labels).toHaveLength(2);
      const visible = (await call(1, `tasks/${key}`)).body.task;
      expect(visible.labels.map((l: Json) => l.name)).toEqual(['Shared']);
      expect(
        (
          await call(1, `tasks/${key}`, 'PATCH', {
            version: visible.version,
            labelIds: [privateLabel?.id],
          })
        ).status,
      ).toBe(400);
      expect(
        (await call(1, `tasks/${key}`, 'PATCH', { version: visible.version, labelIds: [] })).status,
      ).toBe(200);
      expect((await call(0, `tasks/${key}`)).body.task.labels.map((l: Json) => l.name)).toEqual([
        'Private',
      ]);
      expect((await call(0, `labels/${privateLabel?.id}`, 'DELETE')).status).toBe(204);
      expect((await call(0, `tasks/${key}`)).body.task.labels).toEqual([]);
    });
    it('rejects labels from another workspace and keeps creation retries stable', async () => {
      await run("INSERT INTO workspaces(workspace_key,name) VALUES('OTHER','Other workspace')");
      await run(
        "INSERT INTO labels(workspace_id,slug,name) SELECT id,'foreign','Foreign' FROM workspaces WHERE workspace_key='OTHER'",
      );
      const foreign = await env.DB.prepare("SELECT id FROM labels WHERE slug='foreign'").first<{
        id: number;
      }>();
      const body = {
        title: 'Retry labels',
        description: '',
        status: 'not_started',
        priority: null,
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        taskTypes: [],
        projectKey: tenantProfile.defaultProjectKey,
        mutationKey: crypto.randomUUID(),
      };
      expect((await call(0, 'tasks', 'POST', { ...body, labelIds: [foreign?.id] })).status).toBe(
        400,
      );
      expect(
        (await call(0, 'labels', 'POST', { name: 'Cannot create', workspaceKey: 'OTHER' })).status,
      ).toBe(403);
      expect((await call(0, 'labels')).body.labels.map((l: Json) => l.name)).not.toContain(
        'Foreign',
      );
      const shared = (await call(0, 'labels')).body.labels.find((l: Json) => l.name === 'Shared');
      const first = await call(0, 'tasks', 'POST', { ...body, labelIds: [] });
      expect(first.status).toBe(201);
      const retry = await call(0, 'tasks', 'POST', { ...body, labelIds: [shared.id] });
      expect(retry.status).toBe(200);
      expect(retry.body.task.key).toBe(first.body.task.key);
      expect(retry.body.task.labels).toEqual([]);
    });
    it('scopes all saved filter CRUD to its owner and validates syntax', async () => {
      const created = await call(0, 'saved-filters', 'POST', {
        name: 'Today',
        query: 'today & !p4',
      });
      expect(created.status).toBe(201);
      const path = `saved-filters/${created.body.key}`;
      expect((await call(1, 'saved-filters')).body.filters).toEqual([]);
      expect((await call(1, path, 'PATCH', { name: 'Stolen' })).status).toBe(404);
      expect((await call(1, path, 'DELETE')).status).toBe(404);
      expect((await call(0, path, 'PATCH', { query: 'today &' })).status).toBe(400);
      expect(
        (await call(0, path, 'PATCH', { name: 'Tomorrow', query: 'tomorrow', isFavorite: true }))
          .status,
      ).toBe(200);
      expect((await call(0, 'saved-filters')).body.filters[0].query).toBe('tomorrow');
      expect((await call(0, path, 'DELETE')).status).toBe(204);
    });
    it('rejects project cycles in SQL and supports favorite and archive lifecycle', async () => {
      for (const key of ['CUSTOM-A', 'CUSTOM-B'])
        await run(
          'INSERT INTO projects(workspace_id,project_key,name,created_by_user_id) SELECT id,?,?,? FROM workspaces WHERE workspace_key=?',
          key,
          key,
          ids[0],
          tenantProfile.workspaceKey,
        );
      await run(
        "UPDATE projects SET parent_project_id=(SELECT id FROM projects WHERE project_key='CUSTOM-A') WHERE project_key='CUSTOM-B'",
      );
      await expect(
        run(
          "UPDATE projects SET parent_project_id=(SELECT id FROM projects WHERE project_key='CUSTOM-B') WHERE project_key='CUSTOM-A'",
        ),
      ).rejects.toThrow(/project_parent_cycle/);
      expect((await call(0, 'projects/CUSTOM-A/favorite', 'POST', { favorite: true })).status).toBe(
        200,
      );
      expect(
        (await call(0, 'projects')).body.projects.find((p: Json) => p.key === 'CUSTOM-A')
          .isFavorite,
      ).toBe(true);
      expect(
        (await call(1, 'projects')).body.projects.find((p: Json) => p.key === 'CUSTOM-A')
          .isFavorite,
      ).toBe(false);
      if (tenantProfile.tasks.projectAdministration) {
        const cycle = await call(0, 'projects/CUSTOM-A', 'PATCH', { parentProjectKey: 'CUSTOM-B' });
        expect(cycle.status).toBe(400);
        expect(
          (await call(0, 'projects/CUSTOM-B', 'PATCH', { color: 'violet', icon: 'rocket' })).status,
        ).toBe(200);
        expect(
          (await call(0, 'projects/CUSTOM-B/archive', 'POST', { archived: true })).status,
        ).toBe(200);
        expect(
          (await call(0, 'projects/archived')).body.projects.map((p: Json) => p.key),
        ).toContain('CUSTOM-B');
        expect(
          (await call(0, 'projects/CUSTOM-B/archive', 'POST', { archived: false })).status,
        ).toBe(200);
      }
    });
    it(
      'places a task atomically with one list result and one audit event per operation',
      async () => {
        env.FEATURE_MODULES = 'tasks,projects,placements';
        try {
          const created = await call(0, 'tasks', 'POST', {
            title: 'Shared record',
            projectKey: tenantProfile.defaultProjectKey,
            description: '',
            status: 'not_started',
            priority: null,
            effort: null,
            assigneeEmail: null,
            dueDate: null,
            taskTypes: [],
          });
          const key = created.body.task.key;
          expect(
            (
              await call(0, 'projects', 'POST', {
                key: 'SECOND',
                name: 'Second',
                visibility: 'private',
              })
            ).status,
          ).toBe(201);
          const change = (action: string, version: number) =>
            call(
              0,
              `tasks/${key}/placements`,
              'POST',
              { action, projectKey: 'SECOND' },
              { 'If-Match': `"${version}"`, 'Idempotency-Key': `placement-${action}` },
            );
          expect((await change('add', 1)).status).toBe(200);
          expect((await change('add', 1)).status).toBe(200);
          expect((await call(0, 'tasks?view=all&q=Shared%20record')).body.tasks).toHaveLength(1);
          expect((await call(0, 'tasks?view=all&project=SECOND')).body.tasks).toHaveLength(1);
          expect((await change('move', 2)).status).toBe(200);
          expect((await change('remove', 3)).status).toBe(200);
          expect((await call(0, 'tasks?view=all&project=SECOND')).body.tasks).toHaveLength(0);
          expect(
            (
              await env.DB.prepare(
                "SELECT id FROM audit_events WHERE entity_key=? AND action LIKE 'task.placement_%'",
              )
                .bind(key)
                .all()
            ).results,
          ).toHaveLength(3);
        } finally {
          delete env.FEATURE_MODULES;
        }
      },
      D1_SLOW_MS,
    );
  });
}
