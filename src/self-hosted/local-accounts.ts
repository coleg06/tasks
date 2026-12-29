import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { tenantProfile } from '../../shared/tenant-profile';
import { base64Url } from '../auth/google';
import type { LocalAccounts } from '../auth/local';
import type { SqlDatabase } from '../platform/ports';

// scrypt-v1. Limit both the cost of a single request and the number of hashes in progress.
function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(
      password,
      Buffer.from(salt, 'base64url'),
      32,
      { N: 2 ** 15, r: 8, p: 3, maxmem: 48 * 1024 * 1024 },
      (error, value) => (error ? reject(error) : resolve(value)),
    );
  });
}

type Account = {
  id: number;
  email: string;
  status: string;
  password_salt: string;
  password_hash: string;
};

async function register(db: SqlDatabase, username: string, password: string, timezone: string) {
  const salt = base64Url(randomBytes(16));
  const hash = await derive(password, salt);
  // An opaque internal address keeps offline data and identity references unique. Never use an
  // email supplied at registration or attach a password to an existing (possibly privileged) user.
  const email = `${randomUUID()}@local.invalid`;
  // The insert trigger creates only a personal project, with tasks.personal and tasks.comment.
  // The workspace row is required for owner access. Never call the email admission/role path.
  const [inserted] = await db.batch<{ id: number }>([
    db
      .prepare(
        `INSERT INTO users (email, first_name, last_seen_at)
       SELECT ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ','now')
       WHERE NOT EXISTS (SELECT 1 FROM local_accounts WHERE username = ?)
       RETURNING id`,
      )
      .bind(email, username, username),
    db
      .prepare(
        `INSERT INTO local_accounts (user_id, username, password_salt, password_hash, password_scheme)
       SELECT id, ?, ?, ?, 'scrypt-v1' FROM users WHERE email = ?`,
      )
      .bind(username, salt, base64Url(hash), email),
    db
      .prepare(
        `INSERT INTO workspace_members (workspace_id, user_id, role)
       SELECT w.id, u.id, 'member' FROM workspaces w JOIN users u ON u.email = ?
       WHERE w.workspace_key = ?`,
      )
      .bind(email, tenantProfile.workspaceKey),
    db
      .prepare(
        'INSERT INTO user_preferences (user_id, timezone) SELECT id, ? FROM users WHERE email = ?',
      )
      .bind(timezone, email),
  ]);
  const user = inserted?.results[0];
  return user ? { id: user.id, email } : null;
}

async function login(db: SqlDatabase, username: string, password: string) {
  const user = await db
    .prepare(
      `SELECT u.id, u.email, u.status, a.password_salt, a.password_hash
     FROM local_accounts a JOIN users u ON u.id = a.user_id
     WHERE a.username = ? AND a.password_scheme = 'scrypt-v1' AND u.principal_type = 'human'`,
    )
    .bind(username)
    .first<Account>();
  // Missing, disabled and wrong-password logins do the same expensive work.
  const actual = await derive(password, user?.password_salt ?? base64Url(randomBytes(16)));
  const expected = user ? Buffer.from(user.password_hash, 'base64url') : Buffer.alloc(32);
  if (!timingSafeEqual(actual, expected) || user?.status !== 'active') return null;
  await db
    .prepare("UPDATE users SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?")
    .bind(user.id)
    .run();
  return { id: user.id, email: user.email };
}

/** Single SQLite process. Account throttling is independent of client-supplied forwarding headers.
 * The global window bounds both the memory used for recent attempts and total signup volume. */
export function createLocalAccounts(db: SqlDatabase): LocalAccounts {
  let inFlight = 0;
  let recent: Array<{ username: string; time: number; signup: boolean }> = [];
  return async (action, { username, password, timezone }) => {
    const key = username.toLowerCase();
    const now = Date.now();
    const signup = action === 'signup';
    recent = recent.filter((entry) => now - entry.time < 300_000);
    if (
      inFlight >= 2 ||
      recent.length >= 120 ||
      (signup && recent.filter((entry) => entry.signup).length >= 20) ||
      recent.filter((entry) => entry.username === key).length >= 8
    )
      return 'throttled';
    recent.push({ username: key, time: now, signup });
    inFlight++;
    try {
      return signup
        ? await register(db, username, password, timezone)
        : await login(db, username, password);
    } finally {
      inFlight--;
    }
  };
}
