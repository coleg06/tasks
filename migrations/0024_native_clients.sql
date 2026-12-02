CREATE TABLE native_authorization_codes (
  code_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE native_access_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX native_access_tokens_owner ON native_access_tokens(user_id);
CREATE TRIGGER revoke_native_clients_on_disable
AFTER UPDATE OF status ON users WHEN NEW.status <> 'active'
BEGIN
  DELETE FROM native_access_tokens WHERE user_id = NEW.id;
  DELETE FROM native_authorization_codes WHERE user_id = NEW.id;
END;
