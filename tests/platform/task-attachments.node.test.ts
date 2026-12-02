import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { app } from '../../src/app';
import { signSession } from '../../src/auth/session';
import type { Env } from '../../src/env';
import { FilesystemObjectStore } from '../../src/platform/fs-object-store';
import { SqliteDatabase } from '../../src/platform/sqlite/driver';
import { readMigrations, runMigrations } from '../../src/platform/sqlite/migrate';
import { attachmentFilename, MAX_ATTACHMENT_BYTES } from '../../src/tasks/attachments';
import { effectiveMigrationsDirectory } from '../support/migrations';

it('sanitizes filenames without exposing paths or header syntax', () => {
  expect(attachmentFilename('../../evil\r\n".txt')).toBe('evil___ .txt'.replace(' ', ''));
  expect(attachmentFilename('..')).toBe('attachment');
});
describe.skipIf(tenantProfile.tasks.apiMode !== 'legacy')(
  'task attachments on SQLite and filesystem object storage',
  () => {
    let directory: string;
    let db: SqliteDatabase;
    let env: Env;
    let cookies: string[];
    const origin = 'http://tasks.invalid';
    const csrf = 'c'.repeat(43);
    let key: string;
    const headers = (user = 0) => ({ Cookie: cookies[user], Origin: origin, 'X-CSRF-Token': csrf });
    const call = (path: string, init: RequestInit = {}) => app.request(origin + path, init, env);
    const path = '/api/tasks/attachment-task/attachments';
    const upload = (type = 'text/plain', data = 'hello', user = 0) =>
      call(path, {
        method: 'POST',
        headers: { ...headers(user), 'Content-Type': type, 'X-Filename': '../../hello.txt' },
        body: data,
      });
    beforeAll(async () => {
      directory = mkdtempSync(join(tmpdir(), 'task-attachments-'));
      db = new SqliteDatabase(join(directory, 'test.db'));
      runMigrations(db.raw, readMigrations(effectiveMigrationsDirectory()));
      env = {
        DB: db,
        EVENT_ASSETS: new FilesystemObjectStore(join(directory, 'store')),
        ENVIRONMENT: 'local',
        RELEASE_SHA: 'test',
        SESSION_SECRET: 'scenario-session-secret-0123456789abcdef0123456789',
      } as unknown as Env;
      await (env.EVENT_ASSETS as FilesystemObjectStore).initialize();
      cookies = [];
      for (const [index, email] of [
        'editor@example.org',
        'viewer@example.org',
        'outsider@example.org',
      ].entries()) {
        await db.prepare('INSERT INTO users (email) VALUES (?)').bind(email).run();
        const user = await db
          .prepare('SELECT id FROM users WHERE email=?')
          .bind(email)
          .first<{ id: number }>();
        if (!user) throw new Error('Missing test user');
        await db
          .prepare("INSERT INTO user_permissions (user_id,permission_key) VALUES (?,'tasks.view')")
          .bind(user.id)
          .run();
        if (index === 0) {
          await db
            .prepare(
              "INSERT INTO workspaces (workspace_key,name) VALUES ('attach-w','Attachments')",
            )
            .run();
          await db
            .prepare(
              "INSERT INTO projects (workspace_id,project_key,name,visibility) SELECT id,'attach-p','Attachments','private' FROM workspaces WHERE workspace_key='attach-w'",
            )
            .run();
          await db
            .prepare(
              "INSERT INTO tasks (task_key,seq,sort_key,title,created_by_user_id,project_id) SELECT 'attachment-task',900001,'a','Attachments',?,id FROM projects WHERE project_key='attach-p'",
            )
            .bind(user.id)
            .run();
        }
        if (index < 2) {
          await db
            .prepare(
              "INSERT INTO workspace_members (workspace_id,user_id,role) SELECT id,?,'member' FROM workspaces WHERE workspace_key='attach-w'",
            )
            .bind(user.id)
            .run();
          await db
            .prepare(
              "INSERT INTO project_members (project_id,user_id,role) SELECT id,?,? FROM projects WHERE project_key='attach-p'",
            )
            .bind(user.id, index === 0 ? 'editor' : 'viewer')
            .run();
        }
        const token = await signSession(env, { id: user.id, email }, ['tasks.view']);
        cookies.push(
          `${tenantProfile.security.cookiePrefix}_session=${token}; ${tenantProfile.security.cookiePrefix}_csrf=${csrf}`,
        );
      }
    });
    afterAll(() => {
      db?.close();
      if (directory) rmSync(directory, { recursive: true, force: true });
    });
    it('uploads, hashes, lists and downloads safely', async () => {
      const response = await upload();
      expect(response.status).toBe(201);
      const payload = (await response.json()) as {
        attachment: { key: string; checksumSha256: string };
      };
      key = payload.attachment.key;
      expect(payload.attachment.checksumSha256).toBe(
        '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
      );
      const detail = await call('/api/tasks/attachment-task', { headers: headers() });
      const task = (
        (await detail.json()) as { task: { attachments: unknown[]; attachmentCount: number } }
      ).task;
      expect(task.attachments).toHaveLength(1);
      expect(task.attachmentCount).toBe(1);
      const download = await call(`${path}/${key}/download`, { headers: headers(1) });
      expect(download.status).toBe(200);
      expect(await download.text()).toBe('hello');
      expect(download.headers.get('Content-Disposition')).toBe('attachment; filename="hello.txt"');
      expect(download.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(download.headers.get('Cache-Control')).toBe('private, no-store');
    });
    it('accepts multipart and scopes attachment keys to their task', async () => {
      const body = new FormData();
      body.set('file', new File(['multipart'], 'note.txt', { type: 'text/plain' }));
      const response = await call(path, { method: 'POST', headers: headers(), body });
      expect(response.status).toBe(201);
      const { attachment } = (await response.json()) as { attachment: { key: string } };
      await db
        .prepare(
          "INSERT INTO tasks (task_key,seq,sort_key,title,created_by_user_id,project_id) SELECT 'other-task',900002,'b','Other',created_by_user_id,project_id FROM tasks WHERE task_key='attachment-task'",
        )
        .run();
      expect(
        (
          await call(`/api/tasks/other-task/attachments/${attachment.key}/download`, {
            headers: headers(),
          })
        ).status,
      ).toBe(404);
      expect(
        (await call(`${path}/${attachment.key}`, { method: 'DELETE', headers: headers() })).status,
      ).toBe(204);
    });
    it('rejects active MIME, oversized uploads, CSRF, viewers and outsiders', async () => {
      for (const type of ['image/svg+xml', 'text/html', 'application/javascript'])
        expect((await upload(type)).status).toBe(415);
      expect((await upload('text/plain', 'x'.repeat(MAX_ATTACHMENT_BYTES + 1))).status).toBe(413);
      expect((await upload('text/plain', 'hello', 1)).status).toBe(404);
      expect((await call(`${path}/${key}/download`, { headers: headers(2) })).status).toBe(404);
      expect(
        (await call(path, { method: 'POST', headers: { Cookie: cookies[0] }, body: 'hello' }))
          .status,
      ).toBe(403);
      expect((await call(`${path}/${key}`, { method: 'DELETE', headers: headers(1) })).status).toBe(
        404,
      );
    });
    it('fails closed without a store', async () => {
      const store = env.EVENT_ASSETS;
      env.EVENT_ASSETS = undefined as unknown as Env['EVENT_ASSETS'];
      expect((await upload()).status).toBe(503);
      env.EVENT_ASSETS = store;
    });
    it('enforces the limit even with concurrent uploads and cleans failed objects', async () => {
      const responses = await Promise.all(Array.from({ length: 26 }, () => upload()));
      expect(responses.filter((r) => r.status === 201)).toHaveLength(24);
      expect(responses.filter((r) => r.status === 409)).toHaveLength(2);
      expect(
        (
          await db
            .prepare(
              "SELECT count(*) n FROM task_events WHERE action='attachment_uploaded' AND json_extract(changes_json,'$.attachmentKey') NOT IN (SELECT attachment_key FROM task_attachments WHERE deleted_at IS NOT NULL)",
            )
            .first<{ n: number }>()
        )?.n,
      ).toBe(25);
    });
    it('soft deletes metadata, removes blobs and emits audited events', async () => {
      const row = await db
        .prepare('SELECT storage_key FROM task_attachments WHERE attachment_key=?')
        .bind(key)
        .first<{ storage_key: string }>();
      expect((await call(`${path}/${key}`, { method: 'DELETE', headers: headers() })).status).toBe(
        204,
      );
      expect(await env.EVENT_ASSETS.get(row?.storage_key ?? '')).toBeNull();
      expect((await call(`${path}/${key}/download`, { headers: headers() })).status).toBe(404);
      expect(
        (
          await db
            .prepare(
              "SELECT count(*) n FROM audit_events WHERE action='attachment_deleted' AND json_extract(changes_json,'$.attachmentKey')=?",
            )
            .bind(key)
            .first<{ n: number }>()
        )?.n,
      ).toBe(1);
    });
  },
);
