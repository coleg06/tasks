# Security

## Reporting a vulnerability

Please report suspected vulnerabilities privately, through the repository's private vulnerability
reporting (GitHub Security Advisories), not through a public issue or pull request. Include:

- the version (`PUBLIC-SOURCE.json`) and the deployment shape (Cloudflare Workers or self-hosted),
- the sign-in mode in use (`session`, `trusted-upstream` or `local`), and
- the steps to reproduce, ideally a request or a failing test.

## Security model in brief

- **Identity.** Google OAuth (authorization code with PKCE; the email must be verified and, when
  configured, in `TASKS_HOSTED_DOMAIN`) issuing a signed session cookie with a seven-day idle window
  and a fixed 30-day limit from sign-in, or an email header
  from a reverse proxy you operate (`TASKS_AUTH_MODE=trusted-upstream`). The optional self-hosted
  SQLite mode `TASKS_AUTH_MODE=local` uses the same session lifetime and stores a salted scrypt
  password hash. Local accounts have internal identifiers that do not establish email ownership.
  Registration requires explicit opt-in. It never links to an existing email account.
- **Authorization.** Permissions and project membership are read from the database on every
  request. The session cookie carries only an identity; claims in it are never used to authorize.
  Disabling a user takes effect on their next request. Impersonation ("view as") is re-authorized on
  every request and can never grant more permission than the impersonator holds. It is never renewed,
  lasts at most twelve hours, and cannot outlive the actor session. Stopping it revokes the
  impersonated cookie and restores the actor’s original session deadlines.
- **Google and trusted upstream admission.** An address unknown to the database is created at sign-in only when it
  is in `TASKS_HOSTED_DOMAIN` or is `TASKS_INITIAL_ADMIN_EMAIL`. The built-in `Agent` principal can
  never sign in as a person.
- **Browser requests.** An authenticated browser API write needs a same-origin `Origin`
  header and a double-submit CSRF token. Cross-origin (CORS) access is not granted. The session
  cookie is `HttpOnly`, `Secure` and `SameSite=Lax`.
- **Session state.** Browser cookies require a matching, unexpired, non-revoked row in SQLite/D1.
  Authorized browser activity renews at most hourly without moving the original 30-day cap. Logout
  revokes the session before clearing the session and CSRF cookies; disabling a user permanently
  revokes their existing sessions. A refresh cannot recreate a revoked row. Existing stateless
  cookies require a fresh sign-in after migration `0022_browser_sessions.sql`. Google identity
  verification is unchanged and no Google refresh token is stored. A versioned browser JWT audience
  prevents older stateless binaries from accepting new cookies without enforcing their revocations.
- **Personal API keys.** The server stores only a hash of each key. The API checks the current
  owner and permissions, expiry, revocation and scope. Every key can count active assignments.
  Only a separate **Read tasks** key exposes their contents, including descriptions.
  Only **Count and create** keys can add tasks to the owner’s Personal project.
  Revoke unused keys in the account menu.
- **Agents.** `/mcp` and `/api/agent/v1` use a bearer token and, in the default mode, a gateway secret. A credential is `read` or `read_write` and may expire; write requests
  carry idempotency keys and (for updates) an expected version.
- **Input handling.** SQL is parameterized, request bodies are size-limited before parsing, uploads
  are restricted to PNG, JPEG, WebP and PDF up to 50 MB and are always served as attachments,
  stored links must be http(s), and object-store keys are hashed so they cannot address paths.
- **Responses** carry `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `frame-ancestors 'none'` and a same-origin referrer policy.

## What it does not provide

- **No general rate limiter.** Local login and signup have per-process throttling.
  Apply client-specific limits at your proxy and plan for storage growth before opening signup.
- **No full Content-Security-Policy and no HSTS.** Set both at the proxy, which knows your origin.
- **No cancellation of requests already authorized.** Logout and account disabling reject subsequent
  session checks; work authorized before revocation may finish.
- **No encryption at rest.** The database file and uploaded assets are plain files; protect them
  with disk encryption and permissions.
- **No multi-replica or high-availability mode.** SQLite is a single writer on one host.

## Operating notes

- **Trusted-upstream mode trusts the configured header completely.** The application must be
  reachable only through the proxy (publish no port for it, as in `examples/trusted-upstream`), and
  the proxy must overwrite that header on every request. Anything that can reach the application
  port directly can act as any user. `TASKS_TRUSTED_UPSTREAM_TRUST=proxy-replaces-headers` is your
  acknowledgement of this; the application listens on `0.0.0.0` by default, so set
  `TASKS_SITE_HOST` if you need a narrower binding.
- **Set the secrets yourself.** Generate `SESSION_SECRET` (32+ random characters, for example
  `openssl rand -hex 32`) and the MCP gateway secret and client tokens; anyone who knows
  `SESSION_SECRET` can sign in as any user. The example environment files ship these empty on
  purpose. Keep secrets out of version control and out of the image.
- **Migrate before serving new session code.** Apply `0022_browser_sessions.sql`; absent storage
  fails closed. Use the same durable database for every instance and keep session reads strongly
  consistent. After restoring an older backup, rotate `SESSION_SECRET` so restored revocation state
  cannot make previously logged-out cookies usable again. See `docs/HOSTING.md` for session
  lifetime, optional expiry cleanup and migration behavior.
- **Set `TASKS_PUBLIC_ORIGIN`** behind a TLS-terminating proxy so the CSRF origin check and OAuth
  redirect URI use the public address.
- `TASKS_INITIAL_ADMIN_EMAIL` grants every permission to that address at its first sign-in. Remove
  it after the first administrator has granted roles to others if you do not want it to persist.
- A task manager can grant themselves event and approval roles; this is intended.
- Run the container as the non-root `node` user with a read-only root filesystem and a writable
  volume at `/data`, as in the README. Back up the database file and the object directory together
  (see `docs/HOSTING.md`).

## What belongs in this repository

Application source, migrations, tests and documentation only. Never commit credentials, session or
OAuth secrets, MCP tokens, `.env` files, database files or exports, object-store contents, or
production configuration. A disclosure scan runs on every published snapshot and on incoming pull
requests.
