# SQLite rollback to 1.10.0

A plain older image cannot start on the migrated SQLite database: its migration checker
rejects unknown applied names. Use the **current migration bundle** for this offline down-migration.
It supports exactly migrations through 0039 including `0024_native_session_ids.sql`, validates their checksums, and requires a new backup
file. It refuses unknown later migrations, pending migrations and an existing backup path.

1. Stop all application replicas, schedulers and other writers using this SQLite file. Keep traffic
   stopped until rollback and the old release's schema check succeed. Preserve the exact prior
   image/source and current migrations; do not copy migrations between private and exported builds.
2. Using the current bundle, the existing deployment-owned datastore/path/migration environment
   and a new absolute backup path on a protected persistent volume, run:

   ```sh
   node dist/migrate.js --rollback-to=1.10.0 --backup=/data/tasks-before-rollback.db
   ```

   The command first creates a complete consistent SQLite backup (mode 0600), then transactionally
   removes the 0038 personal API keys (including the 0039 task listing grant) and revocation trigger, the 0037 local account credentials, the 0036 placement triggers, view and table, the 0035 participant views and table, the 0034 agile sprint/epic/issue-key triggers, indexes, `task_key_aliases`, `sprints`, and added task/project columns, the 0033 `portal_event_work_links` and `portal_event_work_receipts` tables and their triggers, the 0032 `calendar_feeds` and `user_webhooks` tables (and webhook-limit trigger), the 0031 `task_reminders` and `push_subscriptions` tables, the 0030 `task_attachments` table, the four 0029 planning columns, the 0028 customization tables/project columns, the 0027 task-structure triggers/indexes/columns and `project_sections` table, the 0026 recurrence columns, the 0025 timezone column, the 0021–0024 feature tables, session and credential revocation triggers, added delivery index,
   and their corresponding migration-history entries. Original users, tasks, comments, delivery records, legacy
   category flags and all other pre-existing tables/history remain. All sprint, epic, issue-key alias, calendar feed, webhook, reminder, push subscription, attachment metadata, section/sub-task/ordering, recurrence, session, MCP/native credential, email policy,
   quota and digest data survives **in the backup**, but is removed from the active database.
   Failure inside the down-migration rolls back its transaction. A backup failure changes no schema.
3. With the actual 1.10.0 bundle and its own migrations directory, run
   `node dist/migrate.js --status`; it must report `{"pending":[]}`. Start the prior image only
   after the authentication and email conditions below are met, then verify health/readiness and
   ordinary access through the deployment's normal process.

The automated regression imports the byte-for-byte SQLite migration checker from release
v1.10.0 (source commit 8c84b1d), proves it rejects the migrated database, then proves both its
startup checks (`pendingMigrations` and `runMigrations`) pass after the down-migration. It verifies
original user data/writes, retained feature data in the backup, and a subsequent forward upgrade.
This is a schema-check test, not a claim of a production rollback or live identity-provider test.

## Authentication and email conditions

Rollback removes personal API keys and local password credentials from the active database.
Local sign-in is unavailable on 1.10.0. Before resuming traffic, ensure that the older identity
provider cannot grant access to a local user's data through an unverified address. Keep a
local-only installation offline unless you have a verified account migration plan.

Native credential compatibility accepts only the exact original/revised 0024 historical source and
validated revised schema; history is never rewritten. The supplementary mapping is dropped before
the native token table, and both are retained in the mandatory backup.

Old code rejects new session cookies, so users must sign in again. Still-unexpired pre-upgrade
stateless cookies can become valid again if the unchanged signing secret is restored with old
code. Wait until all legacy cookies have expired (12 hours after the last old issuer stopped),
or obtain explicit approval for a coordinated invalidation plan covering every consumer before
earlier rollback. A backup restore can resurrect revoked sessions; do not restore it into a
serving deployment without separately resolving session invalidation.

Old code ignores new limits/frequencies and a zero personal cap. Before resuming traffic, either
explicitly accept that policy change or disable automatic email at the deployment's existing
gateway/configuration boundary and verify it is disabled. Do not infer that a personal cap or new
table constrains an older binary. No tenant configuration or credentials are changed by this tool.

Keep the backup offline for retention/recovery; do not replay notifications from it. A later normal
forward upgrade reapplies 0021–0039 with fresh defaults and empty calendar feeds/webhooks/reminders/push subscriptions/attachments/sections/sessions/credentials/quotas/digests and timezone reset to UTC, while
legacy category opt-outs remain. Do not replay historical events. This resets new email settings
and quota history; recovery of those settings requires a separately reviewed reconciliation.

This command is SQLite-only. It refuses D1-export databases through the normal migration guard.
It is not a D1 down-migration or proof of prior-Worker compatibility; D1 recovery must retain the
additive schema and use a separately verified Worker rollback or forward fix.

Migration 0027 rollback removes parent/section associations and manual order from the active
database while preserving tasks. Sections, sub-task links, and recurrence fields survive in the
mandatory backup.

## Slice G (0028) rollback

Use this command only when both the SQLite database and the migration bundle end at 0028.
Stop all writers, run the CLI from the matching 0028 image, and choose a new protected backup path.

```sh
node dist/migrate.js --rollback-slice-g --backup=/data/tasks-before-slice-g.db
```

This SQLite-only operation validates all applied checksums, refuses pending or later migrations,
creates a complete mode-0600 backup, then transactionally removes only migration 0028, its triggers,
label attachments, labels, saved filters, favorites and the three added project columns. All prior
migration history (including 0023–0027 when present), project archive state and task data remain.
The prior image must use the exact prior migration bundle and pass its status check before serving.
Customization survives in the backup only; a forward upgrade creates empty customization tables.
For D1 use a separately verified compatible Worker or forward fix; this command does not down-migrate D1.

## Planning (0029), attachments (0030), reminders/push (0031), and calendar/webhooks (0032) in combined rollback

The full rollback recognizes the canonical 0021–0039 feature ledger (including the exact
0024 session-ID supplement). It removes the 0038 personal API keys (including the 0039 task listing grant) and revocation trigger, the 0037 local account credentials, the 0036 placement triggers, view and table, the 0035 participant views and table, then the 0034 agile triggers, indexes, `task_key_aliases`, added task columns, `sprints`, and added project columns, then the 0033 event links and receipts, then `user_webhooks` (and its `user_webhooks_limit` trigger)
and `calendar_feeds`, then `task_reminders` and `push_subscriptions`, `task_attachments`,
0029 planning columns, 0028 customization, 0027 hierarchy/sections/manual ordering, recurrence,
timezone, and credentials/sessions/email. Stored attachment blobs are retained in object storage
and must be managed separately. The native session mapping is dropped before native access tokens.
Historical native checksums remain validated with the preserved source-selection logic; no ledger
rewrite occurs. The mandatory backup retains calendar feeds, webhooks, reminders, push
subscriptions, attachment metadata, planning values, labels, sections, recurrence and native
credentials. Tasks retain their legacy scheduled date after rollback; re-upgrade restores nullable
planning and recurrence defaults and empty customization/attachment/reminder/push/integration
tables. Restoring or reapplying migrations does not recover revoked feed URLs unless the backup is
restored. Unknown later migrations are rejected. For a database at 0039, the supported SQLite
down-migration in this bundle targets 1.10.0.

Webhook signing secrets are AES-GCM encrypted with a key derived from `SESSION_SECRET`; rotating
that secret requires recreating webhooks. Delivery uses Node HTTPS with pinned public IPv4 DNS
answers, a five-second deadline, and no redirect following. IPv6 destinations and runtimes without
this transport fail closed. No retry queue is provided; delivery status is visible in account
settings.

## Staged event work (0033) in combined rollback

Stop upstream event release before rolling back. The required backup retains all event/team links and immutable receipts; the offline rollback removes those tables from the active database while preserving tasks and the preexisting notification outbox. A later forward upgrade creates empty link/receipt tables. Keep release disabled until links and receipts have been reconciled through a separately reviewed recovery; do not redeliver historical intents into an empty receipt ledger. Normal application rollback should retain this additive schema.

## Agile projects, sprints and issue metadata (0034) in combined rollback

The offline rollback removes the 0034 triggers, indexes, `task_key_aliases`, `sprints`, and added task/project columns (`issue_type`, `story_points`, `sprint_id`, `epic_id`, `issue_key`, `backlog_rank`, `issue_prefix`, `issue_counter`, `default_view`, `sprints_enabled`) while keeping all tasks and projects intact. Sprint schedules, completion snapshots, issue keys, aliases, story points, and epic links survive in the mandatory backup. A subsequent forward upgrade reapplies 0034 with default `issue_type` (`subtask` when `parent_task_id` is set, otherwise `task`), `default_view = 'list'`, `sprints_enabled = 0`, and empty sprint and alias tables.

If an application-only rollback retains the 0034 schema, any child tasks created or un-nested by older code automatically normalize their `issue_type` on their next edit under the upgraded release, and any tasks created without an `issue_key` in a prefixed project can be backfilled by saving Project Settings (or calling `PATCH /api/projects/:key`). Older code that moves a task with an existing sprint or epic across projects will be rejected by the database invariant triggers until the sprint/epic is cleared or the upgraded release handles the move.

## Task participants (0035) in combined rollback

The offline rollback drops the `tasks_revoke_participants_on_move` trigger, `active_task_participants`, `task_participant_candidates` and
`task_participants`. The backup retains participant grants. A subsequent upgrade starts with
an empty participant table. Existing task comments and activity remain.

## Project placements (0036) in combined rollback

The backup retains the placement rows. The combined rollback removes the active view,
validation and cleanup triggers and placement table. Reapplying 0036 creates empty placements.
To keep the rows while suspending access, remove `placements` from `FEATURE_MODULES` and
continue running this release. See [Hosting](HOSTING.md) for previous-release compatibility.
