CREATE TABLE labels (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 owner_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
 slug TEXT NOT NULL COLLATE NOCASE,
 name TEXT NOT NULL,
 color TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE UNIQUE INDEX labels_workspace_scope ON labels(workspace_id, slug) WHERE owner_user_id IS NULL;
CREATE UNIQUE INDEX labels_personal_scope ON labels(workspace_id, owner_user_id, slug) WHERE owner_user_id IS NOT NULL;
CREATE TABLE task_labels (
 task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
 PRIMARY KEY(task_id, label_id)
);
CREATE INDEX task_labels_label ON task_labels(label_id,task_id);
CREATE TABLE saved_filters (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 filter_key TEXT NOT NULL UNIQUE,
 name TEXT NOT NULL,
 query TEXT NOT NULL,
 color TEXT,
 is_favorite INTEGER NOT NULL DEFAULT 0 CHECK(is_favorite IN (0,1)),
 sort_order INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX saved_filters_user ON saved_filters(user_id,sort_order);
CREATE TABLE user_project_favorites (
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 PRIMARY KEY(user_id, project_id)
);
ALTER TABLE projects ADD COLUMN color TEXT;
ALTER TABLE projects ADD COLUMN icon TEXT;
ALTER TABLE projects ADD COLUMN parent_project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL;
CREATE INDEX projects_parent ON projects(parent_project_id);
-- Enforce hierarchy invariants inside the write transaction, including concurrent changes.
CREATE TRIGGER projects_parent_guard BEFORE UPDATE OF parent_project_id ON projects
WHEN NEW.parent_project_id IS NOT NULL
BEGIN
 SELECT CASE WHEN NEW.project_type = 'personal' OR NOT EXISTS (
 SELECT 1 FROM projects p WHERE p.id = NEW.parent_project_id AND p.project_type = 'shared'
 AND p.workspace_id = NEW.workspace_id AND p.archived_at IS NULL
 ) THEN RAISE(ABORT, 'invalid_parent_project') END;
 SELECT CASE WHEN EXISTS (
 WITH RECURSIVE ancestors(id) AS (
 SELECT NEW.parent_project_id UNION SELECT p.parent_project_id FROM projects p JOIN ancestors a ON p.id=a.id WHERE p.parent_project_id IS NOT NULL
 ) SELECT 1 FROM ancestors WHERE id=NEW.id
 ) THEN RAISE(ABORT, 'project_parent_cycle') END;
END;

CREATE TRIGGER projects_parent_insert_guard BEFORE INSERT ON projects
WHEN NEW.parent_project_id IS NOT NULL
BEGIN
 SELECT CASE WHEN NEW.project_type = 'personal' OR NOT EXISTS (
 SELECT 1 FROM projects p WHERE p.id = NEW.parent_project_id AND p.project_type = 'shared'
 AND p.workspace_id = NEW.workspace_id AND p.archived_at IS NULL
 ) THEN RAISE(ABORT, 'invalid_parent_project') END;
END;
