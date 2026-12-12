PRAGMA foreign_keys = ON;

-- Stable team identity survives revised approvals and cancel/re-add cycles.
CREATE TABLE portal_event_work_links (
  environment TEXT NOT NULL CHECK (environment = 'dev'),
  event_id TEXT NOT NULL,
  team TEXT NOT NULL CHECK (team IN ('promotion','av','facilities','registration')),
  task_key TEXT NOT NULL UNIQUE REFERENCES tasks(task_key) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision > 0),
  operation TEXT NOT NULL CHECK (operation IN ('upsert','cancel')),
  PRIMARY KEY (environment, event_id, team)
);

CREATE TABLE portal_event_work_receipts (
  environment TEXT NOT NULL CHECK (environment = 'dev'),
  idempotency_key TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
  body_sha256 TEXT NOT NULL CHECK (length(body_sha256) = 64),
  response_status INTEGER NOT NULL CHECK (response_status IN (200,201)),
  response_body TEXT NOT NULL CHECK (json_valid(response_body)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (environment, idempotency_key)
);

CREATE TRIGGER portal_event_work_revision_guard
BEFORE UPDATE ON portal_event_work_links
WHEN NEW.revision <= OLD.revision OR NEW.task_key != OLD.task_key
  OR NEW.environment != OLD.environment OR NEW.event_id != OLD.event_id OR NEW.team != OLD.team
BEGIN
  SELECT RAISE(ABORT, 'portal_event_work_revision_conflict');
END;

CREATE TRIGGER portal_event_work_receipt_immutable
BEFORE UPDATE ON portal_event_work_receipts
BEGIN
  SELECT RAISE(ABORT, 'portal_event_work_receipt_immutable');
END;
