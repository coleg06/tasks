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
  '0033_portal_event_work_intents.sql',
  '0034_jira_projects_sprints_issues.sql',
  '0035_task_participants.sql',
  '0036_task_placements.sql',
  '0037_local_accounts.sql',
  '0038_personal_api_keys.sql',
  '0039_personal_task_listing.sql',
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
    throw new Error('Rollback supports only the bundled migration set through 0039');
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
    db.exec(`DROP TRIGGER revoke_personal_api_keys_on_disable;
      DROP TABLE personal_api_keys;
      DROP TABLE local_accounts;
      DROP VIEW active_task_placements;
      DROP TRIGGER tasks_revoke_placements_on_move;
      DROP TRIGGER projects_revoke_placements;
      DROP TRIGGER sections_delete_placements;
      DROP TRIGGER sections_archive_placements;
      DROP TABLE task_placements;
      DROP TRIGGER tasks_revoke_participants_on_move;
      DROP VIEW active_task_participants;
      DROP VIEW task_participant_candidates;
      DROP TABLE task_participants;
      DROP TRIGGER tasks_agile_update;
      DROP TRIGGER tasks_agile_insert;
      DROP TRIGGER sprints_state_machine_update;
      DROP TRIGGER sprints_shared_project_insert;
      DROP TRIGGER projects_disable_sprints_guard;
      DROP TRIGGER projects_issue_prefix_lock;
      DROP TRIGGER projects_personal_agile_guard_update;
      DROP TRIGGER projects_personal_agile_guard_insert;
      DROP INDEX idx_tasks_issue_type;
      DROP INDEX idx_tasks_epic;
      DROP INDEX idx_tasks_project_backlog;
      DROP INDEX idx_tasks_sprint_rank;
      DROP INDEX uq_tasks_issue_key;
      DROP TABLE task_key_aliases;
      ALTER TABLE tasks DROP COLUMN backlog_rank;
      ALTER TABLE tasks DROP COLUMN issue_key;
      ALTER TABLE tasks DROP COLUMN epic_id;
      ALTER TABLE tasks DROP COLUMN sprint_id;
      ALTER TABLE tasks DROP COLUMN story_points;
      ALTER TABLE tasks DROP COLUMN issue_type;
      DROP TABLE sprints;
      DROP INDEX uq_projects_issue_prefix;
      ALTER TABLE projects DROP COLUMN sprints_enabled;
      ALTER TABLE projects DROP COLUMN default_view;
      ALTER TABLE projects DROP COLUMN issue_counter;
      ALTER TABLE projects DROP COLUMN issue_prefix;`);
    db.exec(`DROP TABLE portal_event_work_receipts;
      DROP TABLE portal_event_work_links;
      DROP TRIGGER user_webhooks_limit;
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
