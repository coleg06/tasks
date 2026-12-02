ALTER TABLE tasks ADD COLUMN recurrence_json TEXT CHECK (recurrence_json IS NULL OR json_valid(recurrence_json));
ALTER TABLE tasks ADD COLUMN recurrence_count INTEGER NOT NULL DEFAULT 0;
