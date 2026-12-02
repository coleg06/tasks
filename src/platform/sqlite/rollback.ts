import { closeSync, openSync, rmSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { type MigrationFile, pendingMigrations } from './migrate';

const featureMigrations = [
  '0021_email_delivery_preferences.sql',
  '0022_browser_sessions.sql',
  '0023_personal_mcp_tokens.sql',
  '0024_native_clients.sql',
  '0024_native_session_ids.sql',
  '0025_user_timezone.sql',
  '0026_recurring_tasks.sql',
  '0027_subtasks_and_sections.sql',
  '0028_labels_saved_filters_projects.sql',
  '0029_task_planning.sql',
  '0030_task_attachments.sql',
  '0031_task_reminders_and_push.sql',
  '0032_calendar_feeds_and_webhooks.sql',
];

/** Offline rollback only. The complete pre-rollback database is retained in a required backup. */
export function rollbackTo110(
  db: DatabaseSync,
  migrations: readonly MigrationFile[],
  backupPath: string,
) {
  if (!backupPath) throw new Error('A new backup file path is required for rollback');
  if (pendingMigrations(db, migrations).length)
    throw new Error('Apply all migrations before rollback');
  const added = migrations.filter((m) => m.name >= '0021_').map((m) => m.name);
  if (JSON.stringify(added) !== JSON.stringify(featureMigrations)) {
    throw new Error('Rollback supports only the bundled migration set through 0032');
  }
  // VACUUM INTO creates a consistent, complete snapshot and refuses an existing nonempty file.
  // Do this before any destructive statement; all writers/schedulers must already be stopped.
  closeSync(openSync(backupPath, 'wx', 0o600));
  try {
    db.prepare('VACUUM INTO ?').run(backupPath);
  } catch (error) {
    rmSync(backupPath);
    throw error;
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`DROP TRIGGER user_webhooks_limit;
      DROP TABLE user_webhooks;
      DROP TABLE calendar_feeds;
      DROP TABLE task_reminders;
      DROP TABLE push_subscriptions;
      DROP TABLE task_attachments;
      ALTER TABLE tasks DROP COLUMN deadline_date;
      ALTER TABLE tasks DROP COLUMN duration_minutes;
      ALTER TABLE tasks DROP COLUMN due_timezone;
      ALTER TABLE tasks DROP COLUMN due_time;`);
    db.exec(`DROP TRIGGER projects_parent_guard;
      DROP TRIGGER projects_parent_insert_guard;
      DROP TABLE task_labels;
      DROP TABLE labels;
      DROP TABLE saved_filters;
      DROP TABLE user_project_favorites;
      DROP INDEX projects_parent;
      ALTER TABLE projects DROP COLUMN parent_project_id;
      ALTER TABLE projects DROP COLUMN icon;
      ALTER TABLE projects DROP COLUMN color;
      DROP TRIGGER tasks_section_insert;
      DROP TRIGGER tasks_section_update;
      DROP TRIGGER tasks_parent_insert;
      DROP TRIGGER tasks_parent_update;
      DROP TRIGGER tasks_project_hierarchy;
      DROP TRIGGER sections_archive_tasks;
      DROP INDEX idx_tasks_parent_order;
      DROP INDEX idx_tasks_section_order;
      ALTER TABLE tasks DROP COLUMN parent_task_id;
      ALTER TABLE tasks DROP COLUMN section_id;
      ALTER TABLE tasks DROP COLUMN manual_sort_key;
      DROP TABLE project_sections;
      ALTER TABLE tasks DROP COLUMN recurrence_json;
      ALTER TABLE tasks DROP COLUMN recurrence_count;
      ALTER TABLE user_preferences DROP COLUMN timezone;
      DROP TRIGGER revoke_native_clients_on_disable;
      DROP TRIGGER revoke_personal_mcp_tokens_on_disable;
      DROP TABLE native_session_ids;
      DROP TABLE native_access_tokens;
      DROP TABLE native_authorization_codes;
      DROP TABLE personal_mcp_tokens;
      DROP TRIGGER revoke_browser_sessions_on_disable;
      DROP TABLE browser_sessions;
      DROP TABLE email_digest_items;
      DROP TABLE email_digest_buckets;
      DROP TABLE email_send_attempts;
      DROP TABLE email_delivery_preferences;
      DROP TABLE email_delivery_settings;
      DROP TABLE email_dispatch_runs;
      DROP INDEX idx_notification_deliveries_created;`);
    for (const name of featureMigrations) {
      db.prepare('DELETE FROM schema_migrations WHERE name = ?').run(name);
    }
    if (db.prepare('PRAGMA foreign_key_check').all().length) {
      throw new Error('Foreign key violations after rollback');
    }
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
  return { rolledBack: featureMigrations, backupPath };
}

/** Remove only Slice G; retain all earlier migrations, including independently shipped slices. */
export function rollbackSliceG(
  db: DatabaseSync,
  migrations: readonly MigrationFile[],
  backupPath: string,
) {
  const name = '0028_labels_saved_filters_projects.sql';
  if (!backupPath) throw new Error('A new backup file path is required for rollback');
  if (pendingMigrations(db, migrations).length)
    throw new Error('Apply all migrations before rollback');
  if (migrations.at(-1)?.name !== name) throw new Error('Slice G must be the last migration');
  closeSync(openSync(backupPath, 'wx', 0o600));
  try {
    db.prepare('VACUUM INTO ?').run(backupPath);
  } catch (error) {
    rmSync(backupPath);
    throw error;
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`DROP TRIGGER projects_parent_guard;
      DROP TRIGGER projects_parent_insert_guard;
      DROP TABLE task_labels; DROP TABLE labels; DROP TABLE saved_filters; DROP TABLE user_project_favorites;
      DROP INDEX projects_parent;
      ALTER TABLE projects DROP COLUMN parent_project_id;
      ALTER TABLE projects DROP COLUMN icon;
      ALTER TABLE projects DROP COLUMN color;`);
    db.prepare('DELETE FROM schema_migrations WHERE name=?').run(name);
    if (db.prepare('PRAGMA foreign_key_check').all().length)
      throw new Error('Foreign key violations after rollback');
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
  return { rolledBack: [name], backupPath };
}
