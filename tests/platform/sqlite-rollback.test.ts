import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { readMigrations, runMigrations } from '../../src/platform/sqlite/migrate';
import { rollbackSliceG, rollbackTo110 } from '../../src/platform/sqlite/rollback';
import {
  pendingMigrations as previousPending,
  runMigrations as previousRun,
} from '../fixtures/v1.10.0/sqlite-migrate';
import { effectiveMigrationsDirectory } from '../support/migrations';

describe('SQLite rollback to the actual v1.10.0 migration checker', () => {
  it('keeps both existing key types free of task content access when upgrading from 0038', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const migrations = readMigrations(effectiveMigrationsDirectory());
      runMigrations(
        db,
        migrations.filter((m) => m.name < '0039_'),
      );
      db.exec("INSERT INTO users (email) VALUES ('dashboard@example.org')");
      for (const scope of ['read', 'read_write']) {
        db.prepare(`INSERT INTO personal_api_keys(id,user_id,name,token_hash,scope,created_at,expires_at)
        SELECT ?,id,'Existing',?,?,1,2 FROM users WHERE email='dashboard@example.org'`).run(
          scope,
          scope,
          scope,
        );
      }
      runMigrations(db, migrations);
      expect(
        db.prepare('SELECT scope,read_tasks FROM personal_api_keys ORDER BY scope').all(),
      ).toEqual([
        { scope: 'read', read_tasks: 0 },
        { scope: 'read_write', read_tasks: 0 },
      ]);
    } finally {
      db.close();
    }
  });
  it('pins the unmodified checker from v1.10.0 commit 8c84b1d', () => {
    expect(
      createHash('sha256')
        .update(readFileSync('tests/fixtures/v1.10.0/sqlite-migrate.ts'))
        .digest('hex'),
    ).toBe('ce441a21e5314331338d2637d8706a15e0104f399b4454273430a85a60a4ecb6');
  });
  // Multiple full migrations and fsync-backed backups exercise correctness, not a
  // five-second performance contract; shared CI storage can exceed that default.
  it('backs up feature data, restores old startup checks and data, and can upgrade again', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tasks-rollback-'));
    const db = new DatabaseSync(join(dir, 'tasks.db'));
    db.exec('PRAGMA foreign_keys = ON');
    const migrations = readMigrations(effectiveMigrationsDirectory());
    const previous = migrations.filter((m) => m.name < '0021_');
    try {
      previousRun(db, previous);
      db.exec("INSERT INTO users (email) VALUES ('rollback@example.org')");
      db.exec(`INSERT INTO tasks (task_key, seq, title, created_by_user_id, sort_key, due_date, workspace_id, project_id)
        SELECT 'legacy-date', 9998, 'Legacy date', u.id, 'a', '2027-03-14', p.workspace_id, p.id
        FROM users u CROSS JOIN projects p WHERE u.email='rollback@example.org' LIMIT 1`);
      runMigrations(db, migrations);
      expect(
        db
          .prepare(
            "SELECT due_date, due_time, due_timezone, duration_minutes, deadline_date FROM tasks WHERE task_key='legacy-date'",
          )
          .get(),
      ).toEqual({
        due_date: '2027-03-14',
        due_time: null,
        due_timezone: null,
        duration_minutes: null,
        deadline_date: null,
      });
      db.exec(
        "INSERT INTO email_delivery_preferences (user_id, hard_limit) SELECT id, 7 FROM users WHERE email='rollback@example.org'",
      );
      db.exec(`INSERT INTO browser_sessions (id, user_id, authenticated_at, expires_at, absolute_expires_at)
        SELECT 'parent', id, unixepoch(), unixepoch()+3600, unixepoch()+7200 FROM users WHERE email='rollback@example.org';
        INSERT INTO browser_sessions (id, user_id, authenticated_at, expires_at, absolute_expires_at, actor_session_id)
        SELECT 'child', id, unixepoch(), unixepoch()+3600, unixepoch()+7200, 'parent' FROM users WHERE email='rollback@example.org';
        INSERT INTO email_send_attempts (dedupe_key, user_id) SELECT 'retained-in-backup', id FROM users WHERE email='rollback@example.org';`);
      db.exec(`INSERT INTO tasks (task_key, seq, title, created_by_user_id, sort_key, due_date, due_time, due_timezone, duration_minutes, deadline_date, workspace_id, project_id)
        SELECT 'planning-rollback', 9999, 'Planning backup', u.id, 'a', '2027-03-14', '02:30', 'America/New_York', 45, '2027-03-10', p.workspace_id, p.id
        FROM users u CROSS JOIN projects p WHERE u.email='rollback@example.org' LIMIT 1`);
      db.exec(
        "INSERT INTO user_preferences(user_id, task_creation_mode, timezone) SELECT id, 'quick', 'Pacific/Auckland' FROM users WHERE email='rollback@example.org'",
      );
      db.exec(`INSERT INTO tasks (task_key, seq, title, description, sort_key, created_by_user_id, workspace_id, project_id, recurrence_json, recurrence_count)
        SELECT 'recurring-rollback', 100, 'Retained task', '', 'retained', u.id, p.workspace_id, p.id,
          '{"frequency":"daily","interval":1,"mode":"scheduled"}', 3
        FROM users u CROSS JOIN projects p WHERE u.email='rollback@example.org' ORDER BY p.id LIMIT 1`);
      db.exec(`INSERT INTO project_sections(project_id,section_key,name,sort_key)
        SELECT id,'rollback-section','Retained in backup','a0' FROM projects WHERE id=(SELECT project_id FROM tasks WHERE task_key='planning-rollback');
        INSERT INTO tasks(task_key,seq,title,sort_key,created_by_user_id,workspace_id,project_id,section_id,manual_sort_key)
        SELECT 'rollback-task',999999,'Retained task','a0',u.id,p.workspace_id,p.id,s.id,'a0'
        FROM users u JOIN projects p JOIN project_sections s ON s.project_id=p.id
        WHERE u.email='rollback@example.org' LIMIT 1;`);
      db.exec(`UPDATE tasks SET parent_task_id=(SELECT id FROM tasks WHERE task_key='rollback-task'),
        section_id=(SELECT id FROM project_sections WHERE section_key='rollback-section'),manual_sort_key='a1',
        recurrence_json='{"frequency":"daily","interval":1,"mode":"scheduled"}',recurrence_count=2 WHERE task_key='planning-rollback';
        INSERT INTO labels(workspace_id,slug,name,color) SELECT workspace_id,'combined','Combined','#123456' FROM tasks WHERE task_key='planning-rollback';
        INSERT INTO task_labels SELECT t.id,l.id FROM tasks t JOIN labels l ON l.workspace_id=t.workspace_id WHERE t.task_key='planning-rollback';
        INSERT INTO saved_filters(user_id,filter_key,name,query) SELECT id,'combined','Combined','@combined & today' FROM users WHERE email='rollback@example.org';
        UPDATE projects SET color='#123456',icon='calendar' WHERE id=(SELECT project_id FROM tasks WHERE task_key='planning-rollback');
        INSERT INTO user_project_favorites SELECT u.id,t.project_id FROM users u JOIN tasks t WHERE u.email='rollback@example.org' AND t.task_key='planning-rollback';
        INSERT INTO task_attachments (attachment_key,task_id,uploaded_by_user_id,original_filename,content_type,size_bytes,checksum_sha256,storage_key)
        SELECT 'backup-file',t.id,t.created_by_user_id,'test.txt','text/plain',1,'checksum','storage' FROM tasks t WHERE task_key='planning-rollback';
        INSERT INTO calendar_feeds (feed_key,user_id,token_hash) SELECT 'feed',id,'hash' FROM users WHERE email='rollback@example.org';
        INSERT INTO user_webhooks (webhook_key,user_id,name,url,secret_hash,events_json) SELECT 'hook',id,'Hook','https://example.org','hash','["task.created"]' FROM users WHERE email='rollback@example.org';`);
      const originalUser = db
        .prepare("SELECT * FROM users WHERE email='rollback@example.org'")
        .get();
      expect(() => previousPending(db, previous)).toThrow('missing from the image');
      db.exec(
        `INSERT INTO push_subscriptions (subscription_key, user_id, channel, endpoint) SELECT 'rollback-device', id, 'apns', 'token' FROM users WHERE email='rollback@example.org';
        INSERT INTO task_reminders (reminder_key, task_id, user_id, kind, remind_at) SELECT 'rollback-reminder', t.id, u.id, 'absolute', '2027-03-14T12:00:00Z' FROM tasks t JOIN users u WHERE t.task_key='planning-rollback' AND u.email='rollback@example.org';`,
      );
      const backupPath = join(dir, 'backup.db');
      db.exec(`INSERT INTO portal_event_work_links VALUES ('dev','rollback-event','av','planning-rollback',1,'upsert');
        INSERT INTO portal_event_work_receipts(environment,idempotency_key,payload_sha256,body_sha256,response_status,response_body)
        VALUES ('dev','rollback-intent','${'a'.repeat(64)}','${'b'.repeat(64)}',201,'{"ok":true}');`);
      db.exec(`UPDATE projects SET issue_prefix='RLB', issue_counter=1, default_view='planning', sprints_enabled=1
          WHERE id=(SELECT id FROM projects WHERE project_type='shared' ORDER BY id LIMIT 1);
        INSERT INTO sprints(project_id,sprint_key,sprint_number,name,goal,state,start_date,end_date,started_at,sort_key)
        SELECT id,'rollback-sprint',1,'RLB Sprint 1','Rollback goal','active','2027-03-01','2027-03-15','2027-03-01T00:00:00Z','a0'
        FROM projects WHERE project_type='shared' ORDER BY id LIMIT 1;
        INSERT INTO tasks(task_key,seq,title,sort_key,created_by_user_id,workspace_id,project_id,issue_type,story_points,sprint_id,issue_key)
        SELECT 'agile-rollback',999998,'Agile backup task','a0',u.id,p.workspace_id,p.id,'story',8,s.id,'RLB-1'
        FROM users u JOIN projects p JOIN sprints s ON s.project_id=p.id
        WHERE u.email='rollback@example.org' AND s.sprint_key='rollback-sprint' LIMIT 1;
        INSERT INTO task_key_aliases(alias,task_id) SELECT 'OLD-99', id FROM tasks WHERE task_key='agile-rollback';`);
      db.exec(`INSERT INTO task_participants(task_id,user_id,added_by_user_id)
        SELECT id,created_by_user_id,created_by_user_id FROM tasks WHERE task_key='agile-rollback'`);
      db.exec(`INSERT INTO projects(workspace_id,project_key,name,created_by_user_id)
        SELECT workspace_id,'SECONDARY','Secondary',created_by_user_id FROM tasks WHERE task_key='agile-rollback';
        INSERT INTO task_placements(task_id,project_id)
        SELECT t.id,p.id FROM tasks t,projects p WHERE t.task_key='agile-rollback' AND p.project_key='SECONDARY';`);
      expect(rollbackTo110(db, migrations, backupPath).rolledBack).toHaveLength(
        migrations.filter((m) => m.name >= '0021_').length,
      );
      expect(() => db.prepare('SELECT * FROM personal_api_keys')).toThrow();
      expect(() => db.prepare('SELECT * FROM local_accounts')).toThrow();
      expect(() => db.prepare('SELECT * FROM task_placements')).toThrow();
      expect(() => db.prepare('SELECT * FROM task_participants')).toThrow();
      expect(() => db.prepare('SELECT * FROM sprints')).toThrow();
      expect(() => db.prepare('SELECT * FROM task_key_aliases')).toThrow();
      expect(() => db.prepare('SELECT * FROM task_attachments')).toThrow();
      expect(() => db.prepare('SELECT * FROM task_reminders')).toThrow();
      expect(() => db.prepare('SELECT * FROM push_subscriptions')).toThrow();
      expect(() => db.prepare('SELECT * FROM calendar_feeds')).toThrow();
      expect(() => db.prepare('SELECT * FROM user_webhooks')).toThrow();
      expect(() => db.prepare('SELECT * FROM portal_event_work_links')).toThrow();
      expect(() => db.prepare('SELECT * FROM portal_event_work_receipts')).toThrow();
      expect(statSync(backupPath).mode & 0o777).toBe(0o600);
      expect(
        db
          .prepare('PRAGMA table_info(tasks)')
          .all()
          .map((r) => r.name),
      ).not.toContain('recurrence_json');
      expect(
        db.prepare("SELECT title FROM tasks WHERE task_key='recurring-rollback'").get(),
      ).toEqual({ title: 'Retained task' });
      expect(
        db
          .prepare('PRAGMA table_info(tasks)')
          .all()
          .map((r) => r.name),
      ).not.toContain('recurrence_count');
      expect(previousPending(db, previous)).toEqual([]);
      expect(previousRun(db, previous).applied).toEqual([]);
      expect(db.prepare("SELECT * FROM users WHERE email='rollback@example.org'").get()).toEqual(
        originalUser,
      );
      expect(
        db.prepare("SELECT due_date FROM tasks WHERE task_key='planning-rollback'").get(),
      ).toEqual({ due_date: '2027-03-14' });
      expect(db.prepare("SELECT title FROM tasks WHERE task_key='rollback-task'").get()).toEqual({
        title: 'Retained task',
      });
      expect(
        db
          .prepare('PRAGMA table_info(tasks)')
          .all()
          .some((column) => column.name === 'due_time'),
      ).toBe(false);
      // Exercise legacy writes after rollback, including the previously trigger-bearing table.
      db.exec("UPDATE users SET status='disabled' WHERE email='rollback@example.org'");
      db.exec("UPDATE users SET status='active' WHERE email='rollback@example.org'");
      const snapshot = new DatabaseSync(backupPath);
      expect(snapshot.prepare('SELECT * FROM active_task_placements').all()).toHaveLength(1);
      try {
        expect(
          snapshot
            .prepare("SELECT name, state FROM sprints WHERE sprint_key='rollback-sprint'")
            .get(),
        ).toEqual({ name: 'RLB Sprint 1', state: 'active' });
        expect(
          snapshot
            .prepare(
              "SELECT issue_type, story_points, issue_key FROM tasks WHERE task_key='agile-rollback'",
            )
            .get(),
        ).toEqual({ issue_type: 'story', story_points: 8, issue_key: 'RLB-1' });
        expect(
          snapshot.prepare("SELECT alias FROM task_key_aliases WHERE alias='OLD-99'").get(),
        ).toEqual({
          alias: 'OLD-99',
        });
        expect(
          snapshot.prepare('SELECT task_key,revision FROM portal_event_work_links').get(),
        ).toEqual({ task_key: 'planning-rollback', revision: 1 });
        expect(
          snapshot
            .prepare('SELECT response_status,response_body FROM portal_event_work_receipts')
            .get(),
        ).toEqual({ response_status: 201, response_body: '{"ok":true}' });
        expect(snapshot.prepare('SELECT timezone FROM user_preferences').get()).toEqual({
          timezone: 'Pacific/Auckland',
        });
        expect(
          snapshot
            .prepare(
              "SELECT due_time, due_timezone, duration_minutes, deadline_date FROM tasks WHERE task_key='planning-rollback'",
            )
            .get(),
        ).toEqual({
          due_time: '02:30',
          due_timezone: 'America/New_York',
          duration_minutes: 45,
          deadline_date: '2027-03-10',
        });
        expect(
          snapshot
            .prepare(
              "SELECT recurrence_count, recurrence_json FROM tasks WHERE task_key='recurring-rollback'",
            )
            .get(),
        ).toEqual({
          recurrence_count: 3,
          recurrence_json: '{"frequency":"daily","interval":1,"mode":"scheduled"}',
        });
        expect(
          snapshot
            .prepare("SELECT manual_sort_key FROM tasks WHERE task_key='rollback-task'")
            .get(),
        ).toEqual({ manual_sort_key: 'a0' });
        expect(snapshot.prepare('SELECT COUNT(*) AS n FROM project_sections').get()).toEqual({
          n: 1,
        });
        expect(
          snapshot
            .prepare(
              "SELECT manual_sort_key, recurrence_count FROM tasks WHERE task_key='planning-rollback'",
            )
            .get(),
        ).toEqual({ manual_sort_key: 'a1', recurrence_count: 2 });
        expect(snapshot.prepare('SELECT COUNT(*) AS n FROM task_participants').get()).toEqual({
          n: 1,
        });
        expect(snapshot.prepare('SELECT COUNT(*) AS n FROM task_labels').get()).toEqual({ n: 1 });
        expect(snapshot.prepare('SELECT query FROM saved_filters').get()).toEqual({
          query: '@combined & today',
        });
        expect(snapshot.prepare('SELECT COUNT(*) AS n FROM user_project_favorites').get()).toEqual({
          n: 1,
        });
        expect(
          snapshot
            .prepare(
              "SELECT color,icon FROM projects WHERE id=(SELECT project_id FROM tasks WHERE task_key='planning-rollback')",
            )
            .get(),
        ).toEqual({ color: '#123456', icon: 'calendar' });
        expect(snapshot.prepare('SELECT attachment_key FROM task_attachments').get()).toEqual({
          attachment_key: 'backup-file',
        });
        expect(snapshot.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get()).toEqual({
          n: 1,
        });
        expect(snapshot.prepare('SELECT reminder_key FROM task_reminders').get()).toEqual({
          reminder_key: 'rollback-reminder',
        });
        expect(snapshot.prepare('SELECT COUNT(*) AS n FROM calendar_feeds').get()).toEqual({
          n: 1,
        });
        expect(snapshot.prepare('SELECT COUNT(*) AS n FROM user_webhooks').get()).toEqual({
          n: 1,
        });
        expect(snapshot.prepare('SELECT COUNT(*) AS n FROM browser_sessions').get()).toEqual({
          n: 2,
        });
        expect(snapshot.prepare('SELECT COUNT(*) AS n FROM email_send_attempts').get()).toEqual({
          n: 1,
        });
        expect(snapshot.prepare('SELECT hard_limit FROM email_delivery_preferences').get()).toEqual(
          { hard_limit: 7 },
        );
        expect(snapshot.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get()).toEqual({
          n: migrations.length,
        });
      } finally {
        snapshot.close();
      }
      expect(runMigrations(db, migrations).applied).toEqual(
        migrations.filter((m) => m.name >= '0021_').map((m) => m.name),
      );
      expect(db.prepare('SELECT * FROM active_task_placements').all()).toEqual([]);
      expect(db.prepare('SELECT * FROM active_task_participants').all()).toEqual([]);
      expect(db.prepare('SELECT timezone, task_creation_mode FROM user_preferences').get()).toEqual(
        { timezone: 'UTC', task_creation_mode: 'quick' },
      );
      expect(
        db
          .prepare(
            "SELECT due_time, due_timezone, duration_minutes, deadline_date, recurrence_json, recurrence_count FROM tasks WHERE task_key='planning-rollback'",
          )
          .get(),
      ).toEqual({
        due_time: null,
        due_timezone: null,
        duration_minutes: null,
        deadline_date: null,
        recurrence_json: null,
        recurrence_count: 0,
      });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      // A failed mandatory backup leaves the fully migrated database untouched.
      expect(() => rollbackTo110(db, migrations, backupPath)).toThrow();
      expect(() => previousPending(db, previous)).toThrow('missing from the image');
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
  it('accepts only the reviewed supplementary native migration and drops child rows before tokens', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tasks-native-rollback-'));
    const db = new DatabaseSync(join(dir, 'tasks.db'));
    const migration = (name: string, sql: string) => ({
      name,
      sql,
      checksum: createHash('sha256').update(sql).digest('hex'),
    });
    const migrations = readMigrations(effectiveMigrationsDirectory());
    try {
      runMigrations(db, migrations);
      db.exec(
        "INSERT INTO users(email) VALUES ('native-rollback@example.org'); INSERT INTO native_access_tokens(token_hash,user_id,created_at,expires_at) SELECT 'synthetic-hash',id,1,9999999999 FROM users WHERE email='native-rollback@example.org'; INSERT INTO native_session_ids VALUES ('synthetic-hash', 'synthetic-id');",
      );
      expect(rollbackTo110(db, migrations, join(dir, 'backup.db')).rolledBack).toEqual(
        migrations.filter((entry) => entry.name >= '0021_').map((entry) => entry.name),
      );
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      runMigrations(db, migrations);
      const unknown = [
        ...migrations,
        migration('0026_unreviewed.sql', 'CREATE TABLE unreviewed(id INTEGER);'),
      ];
      runMigrations(db, unknown);
      expect(() => rollbackTo110(db, unknown, join(dir, 'refused.db'))).toThrow(
        'bundled migration set',
      );
      expect(
        db.prepare("SELECT name FROM sqlite_master WHERE name='native_session_ids'").get(),
      ).toBeDefined();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('Slice G offline rollback', () => {
  it('backs up customization, preserves earlier data/history and upgrades again', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tasks-slice-g-rollback-'));
    const db = new DatabaseSync(join(dir, 'tasks.db'));
    const full = readMigrations(effectiveMigrationsDirectory());
    const migrations = full.filter((m) => m.name < '0029_');
    try {
      db.exec('PRAGMA foreign_keys=ON');
      runMigrations(db, migrations);
      db.exec("INSERT INTO users(email) VALUES('slice-g@example.org')");
      const user = db.prepare("SELECT id FROM users WHERE email='slice-g@example.org'").get();
      const before = db.prepare('SELECT project_key,name FROM projects ORDER BY id').all();
      db.exec(
        "INSERT INTO saved_filters(user_id,filter_key,name,query) SELECT id,'filter','Today','today' FROM users WHERE email='slice-g@example.org'",
      );
      const backup = join(dir, 'backup.db');
      expect(rollbackSliceG(db, migrations, backup).rolledBack).toEqual([
        '0028_labels_saved_filters_projects.sql',
      ]);
      expect(statSync(backup).mode & 0o777).toBe(0o600);
      expect(db.prepare('SELECT project_key,name FROM projects ORDER BY id').all()).toEqual(before);
      expect(db.prepare("SELECT id FROM users WHERE email='slice-g@example.org'").get()).toEqual(
        user,
      );
      expect(
        previousPending(
          db,
          migrations.filter((m) => m.name < '0028_'),
        ),
      ).toEqual([]);
      const snapshot = new DatabaseSync(backup);
      try {
        expect(snapshot.prepare('SELECT query FROM saved_filters').get()).toEqual({
          query: 'today',
        });
      } finally {
        snapshot.close();
      }
      expect(runMigrations(db, migrations).applied).toEqual([
        '0028_labels_saved_filters_projects.sql',
      ]);
      expect(() => rollbackSliceG(db, migrations, backup)).toThrow();
      runMigrations(db, full);
      expect(() => rollbackSliceG(db, full, join(dir, 'refused.db'))).toThrow(
        'Slice G must be the last migration',
      );
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);
});
