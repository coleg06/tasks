-- A separate opt-in for reading task contents. Previously issued keys keep their grants.
ALTER TABLE personal_api_keys ADD COLUMN read_tasks INTEGER NOT NULL DEFAULT 0
  CHECK (read_tasks = 0 OR (read_tasks = 1 AND scope = 'read'));
