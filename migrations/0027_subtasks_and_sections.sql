CREATE TABLE project_sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  section_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  sort_key TEXT NOT NULL,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_project_sections_order ON project_sections(project_id, archived_at, sort_key);
ALTER TABLE tasks ADD COLUMN parent_task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE;
ALTER TABLE tasks ADD COLUMN section_id INTEGER REFERENCES project_sections(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN manual_sort_key TEXT;
CREATE INDEX idx_tasks_parent_order ON tasks(parent_task_id, archived_at, sort_key);
CREATE INDEX idx_tasks_section_order ON tasks(section_id, archived_at, manual_sort_key);

-- Invariants also apply to concurrent writers and imports.
CREATE TRIGGER tasks_parent_insert BEFORE INSERT ON tasks
WHEN NEW.parent_task_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'invalid_parent') WHERE NOT EXISTS (
    SELECT 1 FROM tasks WHERE id = NEW.parent_task_id AND project_id = NEW.project_id AND archived_at IS NULL
  );
  SELECT RAISE(ABORT, 'invalid_parent') WHERE EXISTS (
    WITH RECURSIVE ancestors(id, parent_id, depth) AS (
      SELECT id, parent_task_id, 1 FROM tasks WHERE id = NEW.parent_task_id
      UNION ALL SELECT t.id, t.parent_task_id, a.depth + 1 FROM tasks t
      JOIN ancestors a ON t.id = a.parent_id WHERE a.depth <= 5
    ) SELECT 1 FROM ancestors WHERE id = NEW.id OR depth > 5
  );
END;
CREATE TRIGGER tasks_parent_update BEFORE UPDATE OF parent_task_id, project_id ON tasks
WHEN NEW.parent_task_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'invalid_parent') WHERE NOT EXISTS (
    SELECT 1 FROM tasks WHERE id = NEW.parent_task_id AND project_id = NEW.project_id AND archived_at IS NULL
  );
  SELECT RAISE(ABORT, 'invalid_parent') WHERE EXISTS (
    WITH RECURSIVE ancestors(id, parent_id, depth) AS (
      SELECT id, parent_task_id, 1 FROM tasks WHERE id = NEW.parent_task_id
      UNION ALL SELECT t.id, t.parent_task_id, a.depth + 1 FROM tasks t
      JOIN ancestors a ON t.id = a.parent_id WHERE a.depth <= 5
    ) SELECT 1 FROM ancestors WHERE id = NEW.id OR depth > 5
  );
END;
CREATE TRIGGER tasks_project_hierarchy BEFORE UPDATE OF project_id ON tasks
WHEN NEW.project_id != OLD.project_id
BEGIN
  SELECT RAISE(ABORT, 'invalid_parent') WHERE EXISTS (
    SELECT 1 FROM tasks WHERE parent_task_id = OLD.id AND project_id != NEW.project_id
  );
END;
CREATE TRIGGER sections_archive_tasks AFTER UPDATE OF archived_at ON project_sections
WHEN NEW.archived_at IS NOT NULL
BEGIN
  UPDATE tasks SET section_id = NULL, version = version + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE section_id = NEW.id;
END;

CREATE TRIGGER tasks_section_insert BEFORE INSERT ON tasks
WHEN NEW.section_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'invalid_section') WHERE NOT EXISTS (
    SELECT 1 FROM project_sections WHERE id = NEW.section_id AND project_id = NEW.project_id AND archived_at IS NULL
  );
END;
CREATE TRIGGER tasks_section_update BEFORE UPDATE OF section_id, project_id ON tasks
WHEN NEW.section_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'invalid_section') WHERE NOT EXISTS (
    SELECT 1 FROM project_sections WHERE id = NEW.section_id AND project_id = NEW.project_id AND archived_at IS NULL
  );
END;
