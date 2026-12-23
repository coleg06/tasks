-- Existing home, section and rank columns remain authoritative. No backfill.
CREATE TABLE task_placements (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  section_id INTEGER REFERENCES project_sections(id) ON DELETE SET NULL,
  manual_sort_key TEXT,
  PRIMARY KEY (task_id, project_id)
);
CREATE INDEX task_placements_board ON task_placements(project_id,section_id,manual_sort_key);

CREATE TRIGGER task_placements_insert BEFORE INSERT ON task_placements
BEGIN
  SELECT RAISE(ABORT,'invalid_placement') WHERE NOT EXISTS (
    SELECT 1 FROM tasks t JOIN projects h ON h.id=t.project_id
    JOIN projects p ON p.workspace_id=h.workspace_id AND p.id<>h.id
    JOIN workspaces w ON w.id=h.workspace_id AND w.archived_at IS NULL
    WHERE t.id=NEW.task_id AND p.id=NEW.project_id AND t.archived_at IS NULL
      AND h.project_type='shared' AND p.project_type='shared'
      AND h.archived_at IS NULL AND p.archived_at IS NULL
  );
  SELECT RAISE(ABORT,'invalid_section') WHERE NEW.section_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM project_sections WHERE id=NEW.section_id AND project_id=NEW.project_id AND archived_at IS NULL
  );
END;
CREATE TRIGGER task_placements_update BEFORE UPDATE ON task_placements
BEGIN
  SELECT RAISE(ABORT,'invalid_placement') WHERE NEW.task_id<>OLD.task_id OR NEW.project_id<>OLD.project_id;
  SELECT RAISE(ABORT,'invalid_section') WHERE NEW.section_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM project_sections WHERE id=NEW.section_id AND project_id=NEW.project_id AND archived_at IS NULL
  );
END;

-- Moving home revokes all grants, including when an older client moves the task.
CREATE TRIGGER tasks_revoke_placements_on_move AFTER UPDATE OF project_id ON tasks
WHEN OLD.project_id<>NEW.project_id
BEGIN
  INSERT INTO audit_events(entity_type,entity_key,action,changes_json)
    SELECT 'task',NEW.task_key,'task.placement_removed',json_object('reason','project_changed','projectId',project_id)
    FROM task_placements WHERE task_id=NEW.id;
  DELETE FROM task_placements WHERE task_id=NEW.id;
END;
-- A boundary change permanently removes grants on either side, even while disabled.
CREATE TRIGGER projects_revoke_placements AFTER UPDATE OF workspace_id,project_type ON projects
WHEN OLD.workspace_id<>NEW.workspace_id OR OLD.project_type<>NEW.project_type
BEGIN
  INSERT INTO audit_events(entity_type,entity_key,action,changes_json)
    SELECT 'task',t.task_key,'task.placement_removed',
      json_object('reason','project_boundary_changed','projectId',x.project_id)
    FROM task_placements x JOIN tasks t ON t.id=x.task_id
    WHERE x.project_id=NEW.id OR t.project_id=NEW.id;
  UPDATE tasks SET version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now')
    WHERE id IN (SELECT task_id FROM task_placements WHERE project_id=NEW.id)
       OR (project_id=NEW.id AND EXISTS(SELECT 1 FROM task_placements WHERE task_id=tasks.id));
  DELETE FROM task_placements WHERE project_id=NEW.id OR task_id IN
    (SELECT id FROM tasks WHERE project_id=NEW.id);
END;

CREATE TRIGGER sections_delete_placements BEFORE DELETE ON project_sections
BEGIN
  UPDATE tasks SET version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now')
    WHERE id IN (SELECT task_id FROM task_placements WHERE project_id=OLD.project_id AND section_id=OLD.id);
  UPDATE task_placements SET section_id=NULL,manual_sort_key=NULL
    WHERE project_id=OLD.project_id AND section_id=OLD.id;
END;
CREATE TRIGGER sections_archive_placements AFTER UPDATE OF archived_at ON project_sections
WHEN NEW.archived_at IS NOT NULL
BEGIN
  UPDATE tasks SET version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now')
    WHERE id IN (SELECT task_id FROM task_placements WHERE project_id=NEW.project_id AND section_id=NEW.id);
  UPDATE task_placements SET section_id=NULL,manual_sort_key=NULL WHERE project_id=NEW.project_id AND section_id=NEW.id;
END;

CREATE VIEW active_task_placements AS
  SELECT x.* FROM task_placements x JOIN tasks t ON t.id=x.task_id
  JOIN projects h ON h.id=t.project_id JOIN projects p ON p.id=x.project_id
  JOIN workspaces w ON w.id=h.workspace_id
  WHERE h.workspace_id=p.workspace_id AND h.id<>p.id AND w.archived_at IS NULL
    AND h.project_type='shared' AND p.project_type='shared'
    AND h.archived_at IS NULL AND p.archived_at IS NULL AND t.archived_at IS NULL;
