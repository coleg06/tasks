-- Optional self-hosted authentication only. No existing identity can be claimed by username.
CREATE TABLE local_accounts (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_scheme TEXT NOT NULL CHECK (password_scheme = 'scrypt-v1')
);
