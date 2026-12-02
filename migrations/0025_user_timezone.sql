-- Follows the personal MCP/native-client migrations 0023 and 0024.
ALTER TABLE user_preferences ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';
