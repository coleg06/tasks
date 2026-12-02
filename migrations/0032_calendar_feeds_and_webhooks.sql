CREATE TABLE calendar_feeds (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 feed_key TEXT NOT NULL UNIQUE,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 token_hash TEXT NOT NULL UNIQUE,
 scope TEXT NOT NULL DEFAULT 'mine' CHECK (scope IN ('mine','all_accessible')),
 include_completed INTEGER NOT NULL DEFAULT 0 CHECK (include_completed IN (0,1)),
 revoked_at TEXT,
 last_accessed_at TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_calendar_feeds_user ON calendar_feeds(user_id);
CREATE TABLE user_webhooks (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 webhook_key TEXT NOT NULL UNIQUE,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 name TEXT NOT NULL,
 url TEXT NOT NULL,
 secret_hash TEXT NOT NULL,
 signing_secret_encrypted TEXT,
 events_json TEXT NOT NULL CHECK (json_valid(events_json)),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
 last_status_code INTEGER,
 last_error TEXT,
 last_delivered_at TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_user_webhooks_user ON user_webhooks(user_id);
CREATE TRIGGER user_webhooks_limit BEFORE INSERT ON user_webhooks
WHEN (SELECT count(*) FROM user_webhooks WHERE user_id = NEW.user_id) >= 5
BEGIN SELECT RAISE(ABORT, 'webhook_limit'); END;
