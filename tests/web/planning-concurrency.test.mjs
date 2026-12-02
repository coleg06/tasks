// @vitest-environment jsdom
import { Buffer } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { app } from '../../src/app';
import { signSession } from '../../src/auth/session';
import { SqliteDatabase } from '../../src/platform/sqlite/driver';
import { readMigrations, runMigrations } from '../../src/platform/sqlite/migrate';
import { keys, useTask } from '../../web/src/api/queries';
import { TaskPlanningEditor } from '../../web/src/tasks/TaskPlanningEditor';
import { effectiveMigrationsDirectory } from '../support/migrations';

function Connected({ taskKey }) {
  const task = useTask(taskKey);
  return task.data ? createElement(TaskPlanningEditor, { task: task.data }) : null;
}
async function settle(until) {
  for (let i = 0; i < 80; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    if (until()) return;
  }
  throw new Error('Planning state did not settle');
}
describe.skipIf(tenantProfile.tasks.apiMode !== 'legacy')(
  'planning editor concurrency through the real hook, HTTP API and SQLite',
  () => {
    let db;
    let dir;
    let env;
    let headers;
    let root;
    let container;
    let client;
    let taskKey;
    let patches;
    const origin = 'https://tasks.invalid';
    const csrf = 'c'.repeat(43);
    const server = (path, method = 'GET', body) =>
      app.request(
        `${origin}${path}`,
        {
          method,
          headers,
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
        env,
      );
    const currentDuration = () =>
      Number(
        db.raw.prepare('SELECT duration_minutes FROM tasks WHERE task_key=?').get(taskKey)
          ?.duration_minutes,
      );
    const input = () => container.querySelector('input[type="number"]');
    async function change(value) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          input(),
          value,
        );
        input().dispatchEvent(new Event('input', { bubbles: true }));
        input().dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    async function click(label) {
      const button = [...container.querySelectorAll('button')].find((b) => b.textContent === label);
      if (!button) throw new Error(`Missing button: ${label}`);
      await act(async () => button.click());
    }
    beforeEach(async () => {
      vi.stubGlobal('crypto', webcrypto);
      vi.stubGlobal('Uint8Array', Object.getPrototypeOf(Buffer.prototype).constructor);
      dir = mkdtempSync(join(tmpdir(), 'planning-concurrency-'));
      db = new SqliteDatabase(join(dir, 'tasks.db'));
      runMigrations(db.raw, readMigrations(effectiveMigrationsDirectory()));
      const email = tenantProfile.identity.initialAdminEmail || 'admin@example.org';
      const user = db.raw.prepare('INSERT INTO users(email) VALUES (?) RETURNING id').get(email);
      db.raw.prepare("INSERT INTO user_permissions VALUES (?, 'platform.admin')").run(user.id);
      db.raw
        .prepare(
          "INSERT INTO workspace_members(workspace_id,user_id,role) SELECT id,?,'owner' FROM workspaces",
        )
        .run(user.id);
      env = {
        DB: db,
        ENVIRONMENT: 'local',
        SESSION_SECRET: 'planning-concurrency-session-secret-0123456789abcdef',
        GOOGLE_CLIENT_ID: 'fixture',
        GOOGLE_CLIENT_SECRET: 'fixture',
        ASSETS: { fetch: async () => new Response('asset') },
      };
      const permissions = db.raw
        .prepare('SELECT key FROM permissions')
        .all()
        .map((r) => String(r.key));
      const token = await signSession(env, { id: user.id, email }, permissions);
      const prefix = tenantProfile.security.cookiePrefix;
      headers = {
        Cookie: `${prefix}_session=${token}; ${prefix}_csrf=${csrf}`,
        Origin: origin,
        'X-CSRF-Token': csrf,
        'Content-Type': 'application/json',
      };
      const created = await server('/api/tasks', 'POST', {
        title: 'Concurrent planning',
        description: '',
        status: 'not_started',
        priority: null,
        effort: null,
        assigneeEmail: null,
        projectKey: tenantProfile.defaultProjectKey,
        dueDate: '2027-03-14',
        durationMinutes: 30,
        taskTypes: [],
      });
      expect(created.status).toBe(201);
      taskKey = (await created.json()).task.key;
      patches = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (path, init) => {
          const requestHeaders = new Headers(init?.headers);
          for (const [name, value] of Object.entries(headers)) requestHeaders.set(name, value);
          const response = await app.request(
            new URL(String(path), origin).href,
            { ...init, headers: requestHeaders },
            env,
          );
          if (init?.method === 'PATCH')
            patches.push({
              match: requestHeaders.get('If-Match'),
              body: JSON.parse(String(init.body)),
              status: response.status,
            });
          return response;
        }),
      );
      client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      });
      container = document.createElement('div');
      document.body.append(container);
      root = createRoot(container);
      await act(async () =>
        root.render(
          createElement(QueryClientProvider, { client }, createElement(Connected, { taskKey })),
        ),
      );
      await settle(() => Boolean(input()));
      expect(input().value).toBe('30');
    });
    afterEach(async () => {
      await act(async () => root?.unmount());
      client?.clear();
      container?.remove();
      db?.close();
      if (dir) rmSync(dir, { recursive: true, force: true });
      vi.unstubAllGlobals();
    });
    it.each([false, true])(
      'retains a stale same-field draft and requires explicit recovery (refetch while typing: %s)',
      async (refetch) => {
        await change('45');
        expect(
          (await server(`/api/tasks/${taskKey}`, 'PATCH', { durationMinutes: 60 })).status,
        ).toBe(200);
        if (refetch)
          await act(async () => {
            await client.refetchQueries({ queryKey: keys.task(taskKey) });
          });
        expect(input().value).toBe('45');
        await click('Save planning');
        await settle(
          () =>
            Boolean(container.querySelector('[role="alert"]')) &&
            container
              .querySelector('[aria-label="Latest saved planning"]')
              ?.textContent?.includes('60') === true,
        );
        expect(patches).toEqual([{ match: '"1"', body: { durationMinutes: 45 }, status: 409 }]);
        expect(currentDuration()).toBe(60);
        expect(input().value).toBe('45');
        expect(container.textContent).toContain('Your edits are retained');
        await click('Keep edits against latest version');
        expect(patches).toHaveLength(1);
        await click('Save planning');
        await settle(
          () => patches.length === 2 && container.textContent?.includes('Planning saved.') === true,
        );
        expect(patches[1]).toEqual({ match: '"2"', body: { durationMinutes: 45 }, status: 200 });
        expect(currentDuration()).toBe(45);
        expect(input().value).toBe('45');
        expect(container.querySelector('button[type="submit"]').disabled).toBe(true);
      },
    );
    it('can discard a conflict without overwriting the other writer', async () => {
      await change('45');
      expect((await server(`/api/tasks/${taskKey}`, 'PATCH', { durationMinutes: 60 })).status).toBe(
        200,
      );
      await click('Save planning');
      await settle(
        () =>
          Boolean(container.querySelector('[role="alert"]')) &&
          container
            .querySelector('[aria-label="Latest saved planning"]')
            ?.textContent?.includes('60') === true,
      );
      await click('Discard edits and use latest planning');
      expect(input().value).toBe('60');
      expect(currentDuration()).toBe(60);
      expect(patches).toHaveLength(1);
      expect(container.querySelector('[role="alert"]')).toBeNull();
    });
  },
);
