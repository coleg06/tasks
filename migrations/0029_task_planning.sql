-- Nullable additions preserve existing date-only records and legacy writers.
ALTER TABLE tasks ADD COLUMN due_time TEXT CHECK (due_time IS NULL OR (length(due_time) = 5 AND due_time GLOB '[0-2][0-9]:[0-5][0-9]' AND due_time < '24:00'));
ALTER TABLE tasks ADD COLUMN due_timezone TEXT;
ALTER TABLE tasks ADD COLUMN duration_minutes INTEGER CHECK (duration_minutes IS NULL OR (typeof(duration_minutes) = 'integer' AND duration_minutes BETWEEN 1 AND 525600));
ALTER TABLE tasks ADD COLUMN deadline_date TEXT;
