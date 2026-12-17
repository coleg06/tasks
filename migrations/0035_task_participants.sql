CREATE TABLE task_participants (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (task_id, user_id)
);

CREATE VIEW task_participant_candidates AS
SELECT wm.workspace_id, u.id AS user_id, u.email,
       COALESCE(NULLIF(TRIM(u.first_name || ' ' || u.last_name), ''), u.email) AS name
FROM workspace_members wm JOIN users u ON u.id = wm.user_id
JOIN workspaces w ON w.id = wm.workspace_id
WHERE u.status = 'active' AND w.archived_at IS NULL
  AND EXISTS (SELECT 1 FROM effective_user_permissions up
              WHERE up.user_id = u.id AND up.permission_key = 'tasks.view');

-- Recheck eligibility against the task's current workspace on every use.
CREATE VIEW active_task_participants AS
SELECT tp.task_id, tp.user_id, c.name, c.email
FROM task_participants tp JOIN tasks t ON t.id = tp.task_id
JOIN projects p ON p.id = t.project_id
JOIN task_participant_candidates c ON c.workspace_id = p.workspace_id AND c.user_id = tp.user_id
WHERE p.project_type = 'shared' AND p.archived_at IS NULL AND t.archived_at IS NULL;

-- A grant belongs to the original project context, even for moves within one workspace.
CREATE TRIGGER tasks_revoke_participants_on_move
AFTER UPDATE OF project_id ON tasks
WHEN OLD.project_id <> NEW.project_id
BEGIN
  INSERT INTO audit_events(entity_type,entity_key,action,changes_json)
  SELECT 'task',NEW.task_key,'task.participant_removed',
         json_object('userId',user_id,'reason','project_changed')
  FROM task_participants WHERE task_id=NEW.id;
  DELETE FROM task_participants WHERE task_id=NEW.id;
END;
