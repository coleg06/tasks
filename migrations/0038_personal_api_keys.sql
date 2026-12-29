CREATE TABLE personal_api_keys (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL CHECK (scope IN ('read', 'read_write')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX personal_api_keys_owner ON personal_api_keys(user_id, created_at);
CREATE TRIGGER revoke_personal_api_keys_on_disable
AFTER UPDATE OF status ON users WHEN NEW.status <> 'active'
BEGIN
  UPDATE personal_api_keys SET revoked_at = COALESCE(revoked_at, unixepoch()) WHERE user_id = NEW.id;
END;
