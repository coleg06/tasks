-- Tenant-neutral additive schema for Jira-like projects, sprints, backlogs,
-- epics, issue types, story points, and project-scoped issue keys.

ALTER TABLE projects ADD COLUMN issue_prefix TEXT CHECK (
  issue_prefix IS NULL OR (
    length(issue_prefix) BETWEEN 2 AND 10
    AND issue_prefix GLOB '[A-Z]*'
    AND NOT issue_prefix GLOB '*[^A-Z0-9]*'
  )
);
ALTER TABLE projects ADD COLUMN issue_counter INTEGER NOT NULL DEFAULT 0 CHECK (
  typeof(issue_counter) = 'integer' AND issue_counter >= 0
);
ALTER TABLE projects ADD COLUMN default_view TEXT NOT NULL DEFAULT 'list' CHECK (
  default_view IN ('list', 'board', 'planning', 'sprint')
);
ALTER TABLE projects ADD COLUMN sprints_enabled INTEGER NOT NULL DEFAULT 0 CHECK (
  sprints_enabled IN (0, 1)
);

CREATE UNIQUE INDEX uq_projects_issue_prefix ON projects(issue_prefix)
  WHERE issue_prefix IS NOT NULL;

CREATE TABLE sprints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sprint_key TEXT NOT NULL UNIQUE,
  sprint_number INTEGER NOT NULL CHECK (typeof(sprint_number) = 'integer' AND sprint_number >= 1),
  name TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'planned' CHECK (state IN ('planned', 'active', 'completed')),
  start_date TEXT CHECK (
    start_date IS NULL OR (
      length(start_date) = 10 AND start_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
    )
  ),
  end_date TEXT CHECK (
    end_date IS NULL OR (
      length(end_date) = 10 AND end_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
    )
  ),
  started_at TEXT,
  completed_at TEXT,
  sort_key TEXT NOT NULL,
  completion_request TEXT,
  completed_issue_count INTEGER CHECK (
    completed_issue_count IS NULL OR (typeof(completed_issue_count) = 'integer' AND completed_issue_count >= 0)
  ),
  completed_points INTEGER CHECK (
    completed_points IS NULL OR (typeof(completed_points) = 'integer' AND completed_points >= 0)
  ),
  rolled_over_issue_count INTEGER CHECK (
    rolled_over_issue_count IS NULL OR (typeof(rolled_over_issue_count) = 'integer' AND rolled_over_issue_count >= 0)
  ),
  rolled_over_points INTEGER CHECK (
    rolled_over_points IS NULL OR (typeof(rolled_over_points) = 'integer' AND rolled_over_points >= 0)
  ),
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  CHECK (length(trim(name)) BETWEEN 1 AND 120),
  CHECK (length(goal) <= 2000),
  CHECK (start_date IS NULL OR end_date IS NULL OR start_date <= end_date),
  CHECK (state != 'active' OR (started_at IS NOT NULL AND start_date IS NOT NULL AND end_date IS NOT NULL)),
  CHECK (state != 'completed' OR completed_at IS NOT NULL)
);

CREATE INDEX idx_sprints_project_state ON sprints(project_id, state, sort_key, id);
CREATE UNIQUE INDEX uq_sprints_project_number ON sprints(project_id, sprint_number);
CREATE UNIQUE INDEX uq_sprints_one_active_per_project ON sprints(project_id) WHERE state = 'active';

ALTER TABLE tasks ADD COLUMN issue_type TEXT NOT NULL DEFAULT 'task' CHECK (
  issue_type IN ('epic', 'story', 'task', 'bug', 'subtask')
);
ALTER TABLE tasks ADD COLUMN story_points INTEGER CHECK (
  story_points IS NULL OR (typeof(story_points) = 'integer' AND story_points BETWEEN 0 AND 1000)
);
ALTER TABLE tasks ADD COLUMN sprint_id INTEGER REFERENCES sprints(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN epic_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN issue_key TEXT;
ALTER TABLE tasks ADD COLUMN backlog_rank TEXT;

-- Preserve the parent/subtask invariant for existing sub-tasks before creating triggers.
UPDATE tasks SET issue_type = 'subtask' WHERE parent_task_id IS NOT NULL;

CREATE TABLE task_key_aliases (
  alias TEXT PRIMARY KEY COLLATE NOCASE,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_task_key_aliases_task ON task_key_aliases(task_id);

CREATE UNIQUE INDEX uq_tasks_issue_key ON tasks(issue_key) WHERE issue_key IS NOT NULL;
CREATE INDEX idx_tasks_sprint_rank ON tasks(sprint_id, archived_at, backlog_rank, sort_key);
CREATE INDEX idx_tasks_project_backlog ON tasks(project_id, sprint_id, archived_at, backlog_rank);
CREATE INDEX idx_tasks_epic ON tasks(epic_id, archived_at);
CREATE INDEX idx_tasks_issue_type ON tasks(project_id, issue_type, archived_at);

CREATE TRIGGER projects_personal_agile_guard_insert BEFORE INSERT ON projects
WHEN NEW.project_type = 'personal' AND (NEW.issue_prefix IS NOT NULL OR NEW.sprints_enabled != 0)
BEGIN
  SELECT RAISE(ABORT, 'personal_project_locked');
END;

CREATE TRIGGER projects_personal_agile_guard_update BEFORE UPDATE OF issue_prefix, sprints_enabled, project_type ON projects
WHEN NEW.project_type = 'personal' AND (NEW.issue_prefix IS NOT NULL OR NEW.sprints_enabled != 0)
BEGIN
  SELECT RAISE(ABORT, 'personal_project_locked');
END;

CREATE TRIGGER projects_issue_prefix_lock BEFORE UPDATE OF issue_prefix ON projects
WHEN OLD.issue_counter > 0 AND NEW.issue_prefix IS NOT OLD.issue_prefix
BEGIN
  SELECT RAISE(ABORT, 'issue_prefix_locked');
END;

CREATE TRIGGER projects_disable_sprints_guard BEFORE UPDATE OF sprints_enabled ON projects
WHEN NEW.sprints_enabled = 0 AND OLD.sprints_enabled = 1
BEGIN
  SELECT RAISE(ABORT, 'active_or_planned_sprints_exist') WHERE EXISTS (
    SELECT 1 FROM sprints WHERE project_id = OLD.id AND state IN ('planned', 'active')
  );
END;

CREATE TRIGGER sprints_shared_project_insert BEFORE INSERT ON sprints
BEGIN
  SELECT RAISE(ABORT, 'sprints_unavailable') WHERE NOT EXISTS (
    SELECT 1 FROM projects
    WHERE id = NEW.project_id
      AND project_type = 'shared'
      AND archived_at IS NULL
      AND sprints_enabled = 1
  );
END;

CREATE TRIGGER sprints_state_machine_update
BEFORE UPDATE OF project_id, sprint_key, sprint_number, name, goal, state, start_date, end_date,
  started_at, completed_at, sort_key, completion_request, completed_issue_count, completed_points,
  rolled_over_issue_count, rolled_over_points ON sprints
BEGIN
  SELECT RAISE(ABORT, 'sprint_completed') WHERE OLD.state = 'completed';
  SELECT RAISE(ABORT, 'invalid_sprint_transition') WHERE
    (OLD.state = 'planned' AND NEW.state NOT IN ('planned', 'active'))
    OR (OLD.state = 'active' AND NEW.state NOT IN ('active', 'completed'));
END;

CREATE TRIGGER tasks_agile_insert BEFORE INSERT ON tasks
BEGIN
  SELECT RAISE(ABORT, 'invalid_issue_type') WHERE
    (NEW.parent_task_id IS NOT NULL AND NEW.issue_type NOT IN ('task', 'subtask'))
    OR (NEW.parent_task_id IS NULL AND NEW.issue_type = 'subtask');
  SELECT RAISE(ABORT, 'epic_cannot_join_sprint') WHERE
    NEW.issue_type = 'epic' AND NEW.sprint_id IS NOT NULL;
  SELECT RAISE(ABORT, 'subtask_cannot_join_sprint') WHERE
    NEW.parent_task_id IS NOT NULL AND NEW.sprint_id IS NOT NULL;
  SELECT RAISE(ABORT, 'invalid_epic') WHERE
    NEW.issue_type = 'epic' AND (NEW.epic_id IS NOT NULL OR NEW.parent_task_id IS NOT NULL);
  SELECT RAISE(ABORT, 'invalid_sprint') WHERE
    NEW.sprint_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM sprints
      WHERE id = NEW.sprint_id
        AND project_id = NEW.project_id
        AND state IN ('planned', 'active')
    );
  SELECT RAISE(ABORT, 'invalid_epic') WHERE
    NEW.epic_id IS NOT NULL AND (
      NEW.epic_id = NEW.id OR NOT EXISTS (
        SELECT 1 FROM tasks
        WHERE id = NEW.epic_id
          AND issue_type = 'epic'
          AND project_id = NEW.project_id
          AND archived_at IS NULL
      )
    );
END;

CREATE TRIGGER tasks_agile_update BEFORE UPDATE OF parent_task_id, issue_type, sprint_id, epic_id, project_id ON tasks
BEGIN
  SELECT RAISE(ABORT, 'invalid_issue_type') WHERE
    (NEW.parent_task_id IS NOT NULL AND NEW.issue_type NOT IN ('task', 'subtask'))
    OR (NEW.parent_task_id IS NOT NULL AND OLD.issue_type = 'subtask' AND NEW.issue_type != 'subtask')
    OR (NEW.parent_task_id IS NULL AND NEW.issue_type = 'subtask' AND (OLD.parent_task_id IS NULL OR NEW.issue_type != OLD.issue_type));
  SELECT RAISE(ABORT, 'epic_cannot_join_sprint') WHERE
    NEW.issue_type = 'epic' AND NEW.sprint_id IS NOT NULL;
  SELECT RAISE(ABORT, 'subtask_cannot_join_sprint') WHERE
    NEW.parent_task_id IS NOT NULL AND NEW.sprint_id IS NOT NULL;
  SELECT RAISE(ABORT, 'invalid_epic') WHERE
    NEW.issue_type = 'epic' AND (NEW.epic_id IS NOT NULL OR NEW.parent_task_id IS NOT NULL);
  SELECT RAISE(ABORT, 'invalid_sprint') WHERE
    NEW.sprint_id IS NOT NULL
    AND (NEW.sprint_id IS NOT OLD.sprint_id OR NEW.project_id IS NOT OLD.project_id)
    AND NOT EXISTS (
      SELECT 1 FROM sprints
      WHERE id = NEW.sprint_id
        AND project_id = NEW.project_id
        AND state IN ('planned', 'active')
    );
  SELECT RAISE(ABORT, 'invalid_epic') WHERE
    NEW.epic_id IS NOT NULL
    AND (NEW.epic_id IS NOT OLD.epic_id OR NEW.project_id IS NOT OLD.project_id)
    AND (
      NEW.epic_id = NEW.id OR NOT EXISTS (
        SELECT 1 FROM tasks
        WHERE id = NEW.epic_id
          AND issue_type = 'epic'
          AND project_id = NEW.project_id
          AND archived_at IS NULL
      )
    );
  SELECT RAISE(ABORT, 'epic_has_children') WHERE
    OLD.issue_type = 'epic'
    AND (NEW.issue_type != 'epic' OR NEW.project_id != OLD.project_id)
    AND EXISTS (SELECT 1 FROM tasks WHERE epic_id = OLD.id);
END;
