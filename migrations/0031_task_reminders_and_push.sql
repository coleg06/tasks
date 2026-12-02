CREATE TABLE task_reminders (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 reminder_key TEXT NOT NULL UNIQUE,
 task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK (kind IN ('absolute','before_due')),
 remind_at TEXT,
 offset_minutes INTEGER,
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','snoozed','delivered','dismissed','cancelled')),
 snoozed_until TEXT,
 delivered_at TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 CHECK ((kind = 'absolute' AND remind_at IS NOT NULL AND offset_minutes IS NULL) OR
        (kind = 'before_due' AND offset_minutes BETWEEN 0 AND 525600))
);
CREATE INDEX idx_task_reminders_due ON task_reminders(status, remind_at);
CREATE INDEX idx_task_reminders_user_task ON task_reminders(user_id, task_id, status);
CREATE TABLE push_subscriptions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 subscription_key TEXT NOT NULL UNIQUE,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 channel TEXT NOT NULL CHECK (channel IN ('web_push','apns')),
 endpoint TEXT NOT NULL,
 keys_json TEXT,
 device_label TEXT NOT NULL DEFAULT '',
 revoked_at TEXT,
 last_delivered_at TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX idx_push_subscriptions_active ON push_subscriptions(user_id, endpoint) WHERE revoked_at IS NULL;
