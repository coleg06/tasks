import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { app } from '../../src/app';
import { signSession } from '../../src/auth/session';
import type { Env } from '../../src/env';
import { SseHub } from '../../src/realtime/sse-hub';
import { D1_SLOW_MS, D1_SUITE, D1_TEST_MS } from '../support/time-budgets';
import type { AppBackend } from './app-scenario';

const origin = 'http://tasks.invalid';
const csrf = 'c'.repeat(43);

/** Same authorization/delivery contract on SQLite and Workers D1. */
const legacy = tenantProfile.tasks.apiMode === 'legacy';

export function describeRealtimeScenario(label: string, open: () => Promise<AppBackend>) {
  describe.skipIf(!legacy)(`realtime on ${label}`, D1_SUITE, () => {
    let backend: AppBackend;
    let env: Env;
    const hub = new SseHub();
    const cookies: string[] = [];
    const users: number[] = [];
    const streams: ReadableStreamDefaultReader<Uint8Array>[] = [];
    const call = (path: string, user = 0, init: RequestInit = {}) =>
      app.request(
        `${origin}${path}`,
        {
          ...init,
          headers: {
            Cookie: cookies[user] ?? '',
            Origin: origin,
            'X-CSRF-Token': csrf,
            'Content-Type': 'application/json',
            ...init.headers,
          },
        },
        env,
      );
    const frame = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
      const result = await reader.read();
      return new TextDecoder().decode(result.value);
    };
    beforeAll(async () => {
      backend = await open();
      env = {
        DB: backend.db,
        ENVIRONMENT: 'local',
        RELEASE_SHA: 'realtime-test',
        SESSION_SECRET: 'realtime-test-secret-0123456789abcdef0123456789',
        REALTIME_HUB: hub,
      } as unknown as Env;
      for (const [index, email] of ['owner@example.org', 'member@example.org'].entries()) {
        await env.DB.prepare('INSERT INTO users (email, first_name) VALUES (?, ?)')
          .bind(email, 'User')
          .run();
        const user = await env.DB.prepare('SELECT id FROM users WHERE email = ?')
          .bind(email)
          .first<{ id: number }>();
        users.push(Number(user?.id));
        for (const permission of [
          'tasks.view',
          'tasks.comment',
          ...(index === 0 ? ['tasks.manage'] : []),
        ]) {
          await env.DB.prepare(
            'INSERT OR IGNORE INTO user_permissions (user_id, permission_key) VALUES (?, ?)',
          )
            .bind(user?.id, permission)
            .run();
        }
        await env.DB.prepare(
          "INSERT INTO workspace_members (workspace_id, user_id, role) SELECT id, ?, 'member' FROM workspaces WHERE workspace_key = ?",
        )
          .bind(user?.id, tenantProfile.workspaceKey)
          .run();
        const token = await signSession(env, { id: Number(user?.id), email }, [
          'tasks.view',
          'tasks.manage',
          'tasks.comment',
        ]);
        cookies.push(
          `${tenantProfile.security.cookiePrefix}_session=${token}; ${tenantProfile.security.cookiePrefix}_csrf=${csrf}`,
        );
      }
      await env.DB.prepare(
        "DELETE FROM projects WHERE project_type = 'personal' AND personal_owner_user_id IN (?, ?)",
      )
        .bind(users[0], users[1])
        .run();
      for (const [key, visibility, type, owner] of [
        ['LIVE', 'workspace', 'shared', null],
        ['SECRET', 'private', 'shared', null],
        ['PERSONAL', 'private', 'personal', users[0]],
      ]) {
        await env.DB.prepare(
          'INSERT INTO projects (workspace_id, project_key, name, visibility, project_type, personal_owner_user_id) SELECT id, ?, ?, ?, ?, ? FROM workspaces WHERE workspace_key = ?',
        )
          .bind(key, key, visibility, type, owner, tenantProfile.workspaceKey)
          .run();
      }
    }, D1_SLOW_MS);
    afterAll(async () => {
      hub.close();
      await backend?.dispose();
    }, D1_TEST_MS);

    it('rejects unauthenticated, cross-origin, null-origin and missing-origin subscriptions', async () => {
      expect((await call('/api/realtime/events', 9)).status).toBe(401);
      for (const headers of [
        { Origin: 'https://evil.invalid' },
        { Origin: 'null' },
        { Origin: '' },
      ]) {
        expect((await call('/api/realtime/events', 0, { headers })).status).toBe(403);
      }
    });

    it('authenticates same-origin browser GETs, applies hardening and cleans up canceled streams', async () => {
      const response = await call('/api/realtime/events', 0, {
        headers: { Origin: '', 'Sec-Fetch-Site': 'same-origin' },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
      await response.body?.cancel();
      expect(hub.connectionCount).toBe(0);
    });

    it('delivers create/update/comment/delete invalidations to both users without content', async () => {
      for (const user of [0, 1]) {
        const response = await call('/api/realtime/events', user);
        expect(response.status).toBe(200);
        const reader = response.body?.getReader();
        if (!reader) throw new Error('Missing SSE stream');
        streams.push(reader);
        expect(await frame(reader)).toBe(': connected\n\n');
      }
      const created = await call('/api/tasks', 0, {
        method: 'POST',
        body: JSON.stringify({
          title: 'Confidential task title',
          projectKey: 'LIVE',
          description: '',
          status: 'not_started',
          priority: null,
          effort: null,
          assigneeEmail: null,
          dueDate: null,
          taskTypes: [],
        }),
      });
      expect(created.status).toBe(201);
      const { task } = (await created.json()) as { task: { key: string; version: number } };
      for (const reader of streams) {
        const data = await frame(reader);
        expect(data).toContain('"entityType":"task"');
        expect(data).toContain(task.key);
        expect(data).not.toContain('Confidential');
      }
      const updated = await call(`/api/tasks/${task.key}`, 0, {
        method: 'PATCH',
        body: JSON.stringify({ title: 'Updated secret title', expectedVersion: task.version }),
      });
      expect(updated.status).toBe(200);
      for (const reader of streams) expect(await frame(reader)).toContain('"entityType":"task"');
      const comment = await call(`/api/tasks/${task.key}/comments`, 0, {
        method: 'POST',
        body: JSON.stringify({ body: 'Secret comment' }),
      });
      expect(comment.status).toBe(201);
      const body = (await comment.json()) as { comment: { id: number } };
      for (const reader of streams) {
        const data = await frame(reader);
        expect(data).toContain('"entityType":"comment"');
        expect(data).not.toContain('Secret comment');
      }
      expect(
        (await call(`/api/tasks/${task.key}/comments/${body.comment.id}`, 0, { method: 'DELETE' }))
          .status,
      ).toBe(204);
      for (const reader of streams) expect(await frame(reader)).toContain('"entityType":"comment"');
    });

    it('filters private/personal identifiers and rechecks changed memberships on every delivery', async () => {
      const owner = streams[0];
      const member = streams[1];
      if (!owner || !member) throw new Error('Missing readers');
      const event = (projectKey: string) => ({
        scope: 'project' as const,
        projectKey,
        entityType: 'task' as const,
        entityKey: 'secret-key',
        updatedAt: new Date().toISOString(),
      });
      for (const key of ['SECRET', 'PERSONAL']) {
        await hub.publish(event(key));
        expect(await frame(owner)).toContain(key);
      }
      // A visible marker proves neither preceding private frame was queued for the member.
      await hub.publish(event('LIVE'));
      expect(await frame(owner)).toContain('LIVE');
      expect(await frame(member)).toContain('LIVE');
      await env.DB.prepare(
        "INSERT INTO project_members (project_id, user_id, role) SELECT id, ?, 'viewer' FROM projects WHERE project_key = 'SECRET'",
      )
        .bind(users[1])
        .run();
      await hub.publish(event('SECRET'));
      expect(await frame(owner)).toContain('SECRET');
      expect(await frame(member)).toContain('SECRET');
      await env.DB.prepare('DELETE FROM project_members WHERE user_id = ?').bind(users[1]).run();
      await hub.publish(event('SECRET'));
      expect(await frame(owner)).toContain('SECRET');
      await hub.publish(event('LIVE'));
      expect(await frame(owner)).toContain('LIVE');
      expect(await frame(member)).toContain('LIVE');
      // Even a manager can never see somebody else's personal identifiers.
      await env.DB.prepare(
        "UPDATE projects SET personal_owner_user_id = ? WHERE project_key = 'PERSONAL'",
      )
        .bind(users[1])
        .run();
      await hub.publish(event('PERSONAL'));
      expect(await frame(member)).toContain('PERSONAL');
      await hub.publish(event('LIVE'));
      expect(await frame(owner)).toContain('LIVE');
      expect(await frame(member)).toContain('LIVE');
      for (const reader of streams) await reader.cancel();
      expect(hub.connectionCount).toBe(0);
    });
  });
}
