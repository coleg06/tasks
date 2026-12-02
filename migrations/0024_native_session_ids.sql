-- Supplementary metadata keeps both published native token table shapes valid.
-- The runtime backfills missing IDs from the inline ID where present, otherwise
-- generates random IDs. Credential hashes, owners and expiry are never rewritten.
CREATE TABLE native_session_ids (
  token_hash TEXT PRIMARY KEY REFERENCES native_access_tokens(token_hash) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE
);
