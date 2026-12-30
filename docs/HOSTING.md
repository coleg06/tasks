# Hosting Tasks

For a tenant deployment that composes its own profile on top of this source, replace
`shared/tenant-profile.ts`, `src/runtime/tenant-adapters.ts` and `wrangler.jsonc` (see the tenant profile
section of the README).

Tasks runs in three supported shapes. They share one application; they differ in where state lives
and who owns identity.

| Shape | Datastore | Object store | Scheduler | Surface | Status |
| --- | --- | --- | --- | --- | --- |
| Cloudflare Worker | D1 | R2 | Cron Triggers | Full application | Supported (baseline) |
| Self-hosted container, SQLite | SQLite file (`node:sqlite`) | Local filesystem | In-process | Full application when the tenant profile is `legacy` | Supported, single replica |
| Self-hosted container, adapter-only | None; a tenant adapter calls a remote task service | None | None | Portable API only (`/api/bootstrap`, `/api/task-service/v1/*`) | Supported (default) |
| Self-hosted container, Postgres | - | - | - | - | **Not supported** (see below) |
| S3-compatible object store | - | - | - | - | **Not implemented** (the `ObjectStore` port exists) |

## Optional project placements

Apply migration 0036 before enabling placements on the built-in D1 or SQLite backend. It adds
an empty table, an index, validation and cleanup triggers, and a view. Existing tasks keep
their home columns and need no backfill. Append `,placements` to the configured module list
on the application, scheduler and connector. With the default modules the full setting is
`FEATURE_MODULES=tasks,projects,events,workflows,placements`. Restart with a consistent setting.
Check bootstrap for `placements: true` and verify a shared task in two project lists.

Remove `placements` to suspend additional access and keep the rows. Remove it before reverting
to an older application because older module parsers reject unknown names. The previous D1
application uses the home columns and ignores the new table. Cleanup triggers still run on
home moves, project workspace or type changes, and section archive or deletion. For SQLite, keep the current binary with placements disabled
or restore a pre-upgrade backup before starting a binary that rejects the newer migration ledger.
Restoring a backup loses subsequent writes. The combined offline rollback targets 1.10.0.

## Architecture seams

`src/platform/ports.ts` defines the narrow interfaces the application depends on:

- `SqlDatabase` / `SqlStatement`: `prepare`, `bind`, `first`, `all`, `run`, `batch`. Cloudflare D1
  satisfies it structurally, so the Worker has no adapter. `batch` must be atomic.
- `ObjectStore`: `put`, `get`, `delete`. R2 satisfies it structurally.
- `ScheduledJobs`: one shared job table (`src/platform/jobs.ts`) of name + cron expression + function.
  The Worker's `scheduled()` handler and the self-hosted scheduler both run exactly that table.

`Env.DB` and `Env.EVENT_ASSETS` are typed as these ports. A portable (adapter-only) deployment wires
neither (`PortableEnv`); the legacy routes then fail closed (503 from the tenant gate, 503
`object_store_unavailable` for assets).

Implementations for self-hosting live in `src/platform/sqlite/` (driver and migration runner) and
`src/platform/fs-object-store/`. `node:sqlite` is imported only from the self-hosted server bundle,
never from `src/index.ts`; a test bundles the Worker entry point and asserts it contains no
`node:sqlite` reference.

## Cloudflare Worker

`wrangler.jsonc` is a neutral template (`name: tasks-local`, a zeroed D1 `database_id`, an R2 bucket
`tasks-assets-local`). Copy it into your deployment, replace those names and IDs, and add what it
deliberately leaves out: routes or a custom domain, and cron triggers. The Worker's `scheduled()`
handler runs every job in `src/platform/jobs.ts` whose cron expression equals the trigger that fired,
so declare `triggers.crons` with the expressions in that table (`0 13 * * *` and `*/5 * * * *` at the
time of writing).

- `npm run build` produces the Worker bundle (`dist/index.js`) and the UI (`web/dist`, served by the
  `ASSETS` binding). The API paths run the Worker first; other paths are static assets.
- Bindings: `DB` (D1), `EVENT_ASSETS` (R2), `ASSETS`. Plain variables (`ENVIRONMENT`, `RELEASE_SHA`,
  `FEATURE_MODULES`) go in `vars`; secrets (`SESSION_SECRET`, `GOOGLE_CLIENT_ID`,
  `GOOGLE_CLIENT_SECRET`, and the optional settings in the table below) with `wrangler secret put`.
- Migrations: `wrangler d1 migrations apply <database>` from the repository root, or
  `CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... node scripts/apply-d1-migrations.mjs <database>`.
  Prefer applying additive migrations before serving the new release. Follow the specific
  compatibility contract for any code-before-migration rollout.
- Static assets are served by Cloudflare without running the Worker. The build copies
  `web/public/_headers` into `web/dist` so these responses receive the same `nosniff`, framing,
  base-URI and referrer protections as application routes. Preserve this file when publishing assets.
- The Worker deployment is exercised by the contract tests under workerd; it is not covered by the
  self-hosted smoke test.

## Self-hosted SQLite mode

Requires Node 24 or newer (the image uses Node 24; `node:sqlite` is built in, no native dependency).

| Variable | Meaning |
| --- | --- |
| `ENVIRONMENT`, `RELEASE_SHA` | Required, as for every self-hosted run. |
| `TASKS_DATASTORE` | Unset: adapter-only mode, nothing below is read. `sqlite`: enable SQLite mode. Any other value fails startup. |
| `TASKS_SQLITE_PATH` | Required with `sqlite`. Database file path (the directory is created; WAL files appear beside it). |
| `TASKS_OBJECT_STORE` / `TASKS_OBJECT_STORE_PATH` | Optional pair. `filesystem` stores event assets under the path. The root is resolved once with `realpath` at startup (a symlinked volume mount is fine); any symlink in a component beneath it is rejected for reads, writes and deletes. Without it, asset routes return 503. |
| `TASKS_MIGRATE_ON_START` | `true` (default) applies pending migrations at startup. `false` makes startup fail while migrations are pending. |
| `TASKS_MIGRATIONS_DIR` | Migrations directory, default `./migrations` (bundled in the image). |
| `TASKS_SCHEDULER` | `enabled` (default) or `disabled`. |
| `TASKS_SITE_HOST`, `TASKS_SITE_PORT` | Listen address, default `0.0.0.0:8080`. |
| `SESSION_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Required by the default Google session sign-in (see [Sign-in](#sign-in)). With `ENVIRONMENT=production` startup exits non-zero, before binding a port or opening any file, if any is missing or blank (the error names only the variables). In other environments the server starts but `/readyz` stays 503. Portable and adapter-only modes are unchanged. |
| `TASKS_AUTH_MODE`, `TASKS_TRUSTED_UPSTREAM_*` | Select Google, proxy-header or local sign-in (see [Sign-in](#sign-in)). |
| `TASKS_LOCAL_SIGNUP` | `enabled` allows anyone to register a local username and password in local mode. Omit or set to `disabled` to allow only existing accounts to sign in. |
| `TASKS_PUBLIC_ORIGIN` | Browser-facing origin (`https://tasks.example.org`). Used for the OAuth redirect URI, the CSRF origin check and links in email. Default: the origin of each request, which is wrong behind a TLS-terminating proxy. |
| `TASKS_HOSTED_DOMAIN` | Restrict sign-in and invitations to one email domain. No default. |
| `TASKS_INITIAL_ADMIN_EMAIL` | The first administrator: granted every permission at first sign-in. No default. |
| `TASKS_MCP_ENABLED`, `TASKS_MCP_AUTH_MODE`, `TASKS_MCP_CREDENTIALS_JSON`, `TASKS_MCP_GATEWAY_SECRET` | The hosted MCP server (see [MCP server](#mcp-server)). Off unless enabled. Supply the credentials and gateway secret through your secret mechanism, never in the image. |

Invalid or partial configuration (for example `TASKS_SQLITE_PATH` without `TASKS_DATASTORE`, an object
store path without `TASKS_OBJECT_STORE`, or an unknown store) fails at startup before a port is bound.

### Migrations

`migrations/*.sql` are applied in name order. Each runs in its own transaction and is recorded in
`schema_migrations` with a SHA-256; re-running is a no-op, a changed already-applied file or a
database ahead of the image is an error, and a failing migration rolls back alone. A database that
contains a `d1_migrations` table (a Cloudflare D1 export) is refused rather than replayed: **importing a
D1 export is not supported in this version.** A migration's
`PRAGMA foreign_keys` line is applied outside the transaction (SQLite ignores it inside one), and
`PRAGMA foreign_key_check` must pass before commit. To run them without starting the server:

```sh
TASKS_DATASTORE=sqlite TASKS_SQLITE_PATH=/data/tasks.db node dist/migrate.js          # apply
TASKS_DATASTORE=sqlite TASKS_SQLITE_PATH=/data/tasks.db node dist/migrate.js --status # list pending
```

The shipped migrations seed the single tenant described by the build's tenant profile
(`migrations/0017_tenant_configuration.sql`; the default profile is neutral, with no administrator
and no domain). A deployment with a different profile edits that seed before its first migration, as
for D1. For Google or proxy sign-in, use `TASKS_INITIAL_ADMIN_EMAIL` to name the first administrator. Local signup never grants administrator access.

### Sign-in

Choose one mode with `TASKS_AUTH_MODE` (default `session`).

| Mode | Settings | Behavior |
| --- | --- | --- |
| `session` (default) | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SESSION_SECRET` | Google OAuth with PKCE; signed session cookie. Register `<TASKS_PUBLIC_ORIGIN>/auth/callback` as the redirect URI. `TASKS_HOSTED_DOMAIN`, when set, is sent to Google as `hd` and enforced on the verified email. |
| `trusted-upstream` | `TASKS_TRUSTED_UPSTREAM_EMAIL_HEADER` (required), `TASKS_TRUSTED_UPSTREAM_TRUST=proxy-replaces-headers` (required acknowledgement), `TASKS_TRUSTED_UPSTREAM_NAME_HEADER` (optional) | Identity is the email in that request header, set by a reverse proxy that authenticates users (oauth2-proxy, Authentik forward auth). The user is created on first sight, joins the workspace, and receives the same grants as a Google sign-in. Session cookies and `/auth/login` are disabled. Browser writes still need the CSRF cookie and header. |
| `local` (self-hosted SQLite only) | `SESSION_SECRET`, HTTPS `TASKS_PUBLIC_ORIGIN`, optional `TASKS_LOCAL_SIGNUP=enabled` | Username and password with the same signed browser sessions as Google sign-in. [Set up local accounts](#local-accounts). |

With Google or a trusted proxy, a person unknown to the database is created at sign-in only when `TASKS_HOSTED_DOMAIN` is set and the address is in it, or the address is `TASKS_INITIAL_ADMIN_EMAIL`; otherwise they are denied (Google: redirected with `auth=failed`; trusted-upstream: 403 `access_denied`) and nothing is written. Users an administrator created in advance can always sign in. This holds in both modes.

Fail-closed rules: an unknown `TASKS_AUTH_MODE`, or a trusted-upstream mode missing its header name or
acknowledgement, stops startup under `ENVIRONMENT=production` (naming only the variables) and makes every
`/api` and `/auth` request answer 503 `trusted_upstream_not_configured` elsewhere. A request without the
header, with an address outside `TASKS_HOSTED_DOMAIN`, or for a disabled user has no identity (401).
**The application must be reachable only through the proxy, and the proxy must overwrite the header on every
request**; anything that can reach the port directly can impersonate any user. The server listens on
`0.0.0.0` by default: publish no port for it (as `examples/trusted-upstream` does) or bind it with
`TASKS_SITE_HOST`. Impersonation (administrator
"view as") is a session-cookie feature and is unavailable in this mode. Sign-out belongs to the proxy.

Working configurations: `examples/google-sign-in` and `examples/trusted-upstream` (Compose files and
environment templates). For a throwaway local trial with no identity provider, `examples/local/try-it.mjs`
starts the built server in trusted-upstream mode behind a loopback-only proxy that signs you in as an
administrator; it is not for any shared or networked machine.

Generate `SESSION_SECRET` yourself (`openssl rand -hex 32`; all runtimes require at least 32 characters after trimming padding to sign or verify sessions and OAuth state); the example files ship it empty so that a
production start fails until you do. Use a random, private value; a published secret lets anyone
forge session signatures.

### Local accounts

Use a dedicated SQLite database with the default legacy profile, the neutral migrations through
`0037_local_accounts.sql` or later, and a single Node server. Configure `SESSION_SECRET` through
your secret store. Set these non-secret variables and serve the site over HTTPS.

```text
TASKS_AUTH_MODE=local
TASKS_PUBLIC_ORIGIN=https://tasks.example.org
TASKS_LOCAL_SIGNUP=enabled
FEATURE_MODULES=tasks,projects
```

Open the site and choose **Create an account**. Usernames are case-insensitive, start with an ASCII
letter or digit and contain 3–32 letters, digits, dots, hyphens or underscores. Passwords accept
15–256 Unicode characters after NFC normalization. The browser supplies its timezone on signup
and the server defaults to UTC. A new user gets a private Personal project and the
`tasks.personal` and `tasks.comment` permissions. There is no special first user. Each account
has its own randomly generated internal address under `local.invalid`. Registration accepts no
email address, does not link to existing users and never applies `TASKS_INITIAL_ADMIN_EMAIL`.
Local mode rejects a configured hosted domain and disables Google and embedded sign-in.

Setting `TASKS_LOCAL_SIGNUP=disabled` and restarting closes registration. Existing users keep
their accounts. There is no email recovery or password reset flow. Use a password manager,
protect the SQLite file and include it in your backups. Changing authentication mode invalidates
browser sessions across providers and does not transfer accounts.

The server stores a salted scrypt verifier per user. The login and registration routes require a
same-origin JSON POST. Across the single process, each five-minute window allows up to eight
attempts per username, 20 signup attempts and 120 attempts overall, with at most two simultaneous
password checks. Excess attempts return 429. These limits reset on restart. Apply additional
per-client limits at the reverse proxy before opening registration to the internet.

### Browser session lifetime and logout

Google or local sign-in creates a signed browser session backed by `browser_sessions` in the configured
SQLite or D1 database. Its idle window is seven days. Successful authorized browser API activity
renews the window at most once an hour, up to a fixed **30 days from the original sign-in**.
The original authentication time is retained through every renewal. This hourly renewal interval
means the remaining idle window can be up to one hour shorter than seven days. At the absolute
limit, or after the idle window expires, the person must sign in again. Google identity
verification is unchanged; the app does not request or store Google refresh tokens.

The browser cookie is first-party, `HttpOnly`, `Secure`, `SameSite=Lax`, scoped to `/`, and has
`Max-Age` and `Expires` matching the signed JWT deadline. The readable double-submit CSRF cookie
is `Secure`, `SameSite=Strict`, and renewed to the same remaining lifetime. Its value is retained
across renewals so concurrent requests and other tabs keep working. Serve the app over HTTPS;
browser privacy settings, private browsing and explicit cookie deletion can still require earlier
sign-in. Session renewal does not rely on third-party cookies or browser local storage.

Every browser request checks durable session expiry/revocation, the current active user and current
permissions. Sign-out revokes the session server-side before clearing both cookies. Copied cookies
and late refresh responses remain revoked across processes and Worker instances. Disabling a user
permanently revokes their existing sessions, including sessions acting on their behalf; re-enabling
an account requires a new sign-in. A request already authorized before logout/disable may finish.
Impersonation is re-authorized on every request, never renewed, and expires within twelve hours and
no later than the actor's session. Stopping impersonation revokes the impersonated cookie and restores
the actor's existing session with its original idle deadline, authentication time and absolute cap.
Signing out while impersonating revokes that actor session and its impersonation family. A signed
expired cookie may revoke its own family at logout; it can never renew, authenticate or restore an
actor. Storage failures prevent logout from reporting success.

Apply additive migration `0022_browser_sessions.sql` before serving this code. No existing migration
or user record is rewritten. Existing twelve-hour stateless cookies require one fresh sign-in;
there is no automatic conversion of legacy cookies into longer sessions. Durable browser JWTs use
a versioned audience, so older stateless binaries reject them instead of bypassing revocation after
a rollback. Rolling back also requires a fresh sign-in. Missing session storage
fails closed, so a code-before-migration rollout temporarily prevents browser sign-in/access.
Trusted-upstream and portable tenant authentication keep their existing behavior and do not use
browser session renewal. There are no new environment variables or secrets.

Session state must be shared by every process/Worker serving the same installation. Do not route
session checks to eventually consistent read replicas. Keep the database in backups; restoring an
older database backup can restore older revocation state, so rotate `SESSION_SECRET` after such a
restore to invalidate previously issued cookies. Rotation also forces all current browsers to sign
in again. Expired rows may be pruned with
`DELETE FROM browser_sessions WHERE absolute_expires_at <= unixepoch()`; this is optional operator
maintenance, not a scheduled job. Active rows and their revocation tombstones must not be recreated
from cookies. The application never does so.

### MCP server

Every Tasks server can host a Model Context Protocol endpoint at `/mcp` (stateless Streamable HTTP) so
agents can list, search, read, create, update and comment on tasks. It is **off on a fresh install**.

| Setting | Meaning |
| --- | --- |
| `TASKS_MCP_ENABLED` | `true`: on. `false`: off, and `/mcp` answers 404 exactly like a route that does not exist, even if credentials are present. Unset or blank: on only when `TASKS_MCP_CREDENTIALS_JSON` is set (existing deployments that already have credentials keep working; a new install stays off). Any other value is a configuration error and fails closed; it is never read as on. |
| `TASKS_MCP_CREDENTIALS_JSON` | The credential registry (below). A secret. |
| `TASKS_MCP_AUTH_MODE` | `gateway-and-token` (default) or `token`. |
| `TASKS_MCP_GATEWAY_SECRET` | At least 32 characters. Required by `gateway-and-token` only. |
| `TASKS_MCP_RATE_OBSERVE` | `true`: log a `mcp.rate_observed` warning the first time, in a one-minute window, that one MCP client passes `TASKS_MCP_RATE_OBSERVE_CLIENT_REQUESTS` requests (default 600) or the server passes `TASKS_MCP_RATE_OBSERVE_FAILED_AUTH` rejected client credentials (default 30). Observation only: no request is ever refused. Counters are in memory per process, so they undercount across replicas. Off unless set. |

With `TASKS_MCP_ENABLED=true`, a missing or invalid setting keeps `/mcp` answering 503
`{"error":"not_configured"}`. Under `ENVIRONMENT=production` startup exits non-zero and names the
variables (never their values); elsewhere the server starts and `/readyz` answers 503 naming them. The
agent API that the MCP tools call (`/api/agent/v1/*`) follows the same switch.

**Authentication modes.** `token` is the simplest and is meant for a server you reach directly or
through an ordinary TLS reverse proxy: the client sends its credential as
`Authorization: Bearer <token>` (or in the `X-Tasks-MCP-Token` header) and nothing else is needed. You must
choose it explicitly; nothing falls back to it. `gateway-and-token` is for a deployment whose `/mcp`
sits behind a private gateway: the gateway injects a second secret in a header and the application
requires both it and the client token, so a leaked client token is useless from the public hostname.
Removing the gateway secret never relaxes `gateway-and-token`; it stops answering until the secret is
restored. Legacy registry tokens are compared in constant time. A credential may be `read` (list, search,
get) or `read_write`, and an optional `expiresAt` ends it.

**Personal tokens and end-user setup.** With the SQLite/D1 application, apply migration 0023,
set `TASKS_MCP_ENABLED=true` and explicitly set `TASKS_MCP_AUTH_MODE=token`. A registry is optional
in this mode: users can create their own tokens without an operator creating Agent credentials.
`/mcp` is served on the same port and public origin as the website; forward that path through your
TLS proxy to the application, without redirecting MCP clients to an interactive login page.
During MCP initialization the app returns the site's `/docs/mcp` setup guide as
`serverInfo.websiteUrl`. The standalone composition runtime uses an optional deployment-supplied
link and does not use these account routes.

1. Sign in to your instance in a browser. Open the account menu and choose **MCP tokens**.
2. Enter a name (for example, “Laptop”), choose read-only or read-and-write, and an expiry of
   1–365 days (default 90). Create the token and save it in your client's secret storage. It appears
   only once; closing the dialog clears it. The server stores only its SHA-256 hash.
3. In a client that supports Streamable HTTP and custom headers, use the endpoint displayed in the
   dialog (`<your-instance-origin>/mcp`) and the header `Authorization: Bearer <your-token>`.
   No separate MCP port is needed. Clients that support only interactive OAuth cannot use these
   tokens without header configuration; this endpoint does not provide an OAuth authorization server.
4. Test by asking the client to list your tasks with `view=mine`. Personal tokens act as you:
   personal projects, assignments and audit attribution use your identity, and project membership
   and current permissions apply. Read-and-write scope never grants additional Tasks permissions.
5. Revoke a lost or unused token in the same dialog. Revocation, expiry and disabling the owner
   reject subsequent requests, including requests from already connected clients. Disabling an owner
   permanently revokes their tokens, even if the account is later re-enabled. To rotate, create
   a new token, update the client, then revoke the old one. Tokens from one instance do not sign in
   to another. Impersonating administrators cannot manage personal tokens.

Account endpoints are `GET/POST /api/account/mcp-tokens` and
`DELETE /api/account/mcp-tokens/:tokenId`; they require a signed-in owner and browser CSRF protection
for mutations. Listing never reveals a token or its hash. It also returns `usable`, which is false
when MCP is disabled or configuration is incomplete. Issuance fails closed in that state; existing
tokens can still be listed and revoked. The dialog labels expired tokens as **Expired**. In `gateway-and-token` mode personal tokens still require the private gateway proof;
use the operator's gateway endpoint, and never distribute the gateway secret to end users.

**Create a legacy Agent credential.** The command below generates a 256-bit token, prints it once, and prints the
registry entry. It reads no secrets and writes nothing unless you give `--output`
(a one-entry registry file, mode 0600, never overwritten). In the container image, run
`node dist/mcp-create-credential.js` with the same options.

```sh
npm run mcp:create-credential -- --name "My laptop" --scope read_write
# optional: --runtime <label> --client-id <id> --expires-in-days <n> --output <path>
```

The registry is `{"version":1,"credentials":[ <entry>, ... ]}` with up to 32 entries; each entry has
`clientId`, `name`, `role` (`Agent`), `runtime`, `scope`, `token` (32 characters or more) and an optional
`expiresAt` (epoch seconds). The token is stored as written, so the registry is a secret: supply it
as the value of `TASKS_MCP_CREDENTIALS_JSON`, never commit it, and rotate by adding a new entry,
moving clients, and removing the old one.

**Turn it on (token mode).**

```sh
TASKS_MCP_ENABLED=true
TASKS_MCP_AUTH_MODE=token
TASKS_MCP_CREDENTIALS_JSON='{"version":1,"credentials":[ ...entry from the command... ]}'
```

The endpoint is `<TASKS_PUBLIC_ORIGIN>/mcp`. It accepts only the host of `TASKS_PUBLIC_ORIGIN`
(DNS-rebinding protection), so a reverse proxy must forward the original `Host` header. Serve it over
HTTPS: in token mode the bearer token is the only credential. Check it:

```sh
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://tasks.example.org/mcp   # 401 without a token
```

**Client configuration.** Claude Code (`.mcp.json`, with the token in the environment):

```json
{
  "mcpServers": {
    "tasks": {
      "type": "http",
      "url": "https://tasks.example.org/mcp",
      "headers": { "Authorization": "Bearer ${TASKS_MCP_TOKEN}" }
    }
  }
}
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.tasks]
url = "https://tasks.example.org/mcp"
bearer_token_env_var = "TASKS_MCP_TOKEN"
```

Check `tools/list` for each tool's input schema. For tools that require `idempotencyKey`, use
a unique key for each change and reuse it only for an identical retry. Registry credentials act
as the non-login `Agent` principal. Personal tokens act as their owner.

### Scheduler

The in-process scheduler evaluates the job table once per UTC minute. A job still running when its
next tick arrives is skipped, never run concurrently with itself. Failures are recorded through
`logApplicationError` like Worker cron failures. Ticks missed while the process is down are not
replayed (Cloudflare cron behaves the same). Run exactly one process per database.

### Container

```sh
docker run --read-only --tmpfs /tmp -p 8080:8080 -v tasks-data:/data \
  -e ENVIRONMENT=production -e RELEASE_SHA=... \
  -e TASKS_DATASTORE=sqlite -e TASKS_SQLITE_PATH=/data/tasks.db \
  -e TASKS_OBJECT_STORE=filesystem -e TASKS_OBJECT_STORE_PATH=/data/objects \
  <image>
```

The image runs as the non-root `node` user, bundles `migrations/` and `dist/migrate.js`, and needs
write access only to `/data` (declared as a volume). The root filesystem can be read-only.

### Backup and restore

State is the SQLite file plus the object directory. For a consistent online backup of the database use
SQLite's backup API (for example `sqlite3 /data/tasks.db ".backup '/backup/tasks.db'"`) or
`VACUUM INTO`, not a plain copy of the `-wal` file set; the object directory can be copied with
`rsync`/snapshots (objects are written atomically and never modified in place). Restore by stopping
the container, replacing both, and starting it (pending migrations then apply). Test a restore
before relying on it.

## Roles and user administration

Migration `0020_roles.sql` adds roles: named sets of the existing permission keys. A person's effective
permissions are the union of their direct grants (`user_permissions`) and the permissions of every role
they hold; a role containing `platform.admin` confers every permission, like the direct grant (a direct
`platform.admin` grant also expands to every permission on read, whatever copy rows exist). Four built-in
roles are seeded and assigned to nobody: `admin` (every permission), `manager` (`tasks.view`,
`tasks.comment`, `tasks.personal`, `tasks.manage`), `member` (`tasks.view`, `tasks.comment`,
`tasks.personal`) and `viewer` (`tasks.view`, read-only). Custom roles are created, edited and deleted by
platform administrators; nobody can hand out access they do not hold, whether through a role or through
the access switches when editing or inviting a person (task managers may additionally grant event
permissions), task managers cannot modify platform administrators, and the last active platform
administrator cannot be disabled, demoted or removed. Every change is written to the audit log; task
managers do not see audit events about personal-project tasks and comments.

Roles are real, not decorative. Every ordinary person holds the baseline permissions `tasks.view`,
`tasks.comment`, `tasks.personal`, `events.view` and `events.create` as direct grants (the creation
trigger and first sign-in add them). **Assigning a role to a person (one at a time, in bulk, or when
inviting) removes their direct grants of exactly those five permissions in the same atomic batch, and the
audit entry lists what was removed.** From then on their roles alone decide the baseline: a Viewer can
read but not comment, and removing Member takes access away on the person's next request. Sign-in
provisioning and administrator edits never add the baseline to a person who holds any role. Management
permissions (`tasks.manage`, `events.manage`, `events.approve`, `platform.admin`) are never touched by
role assignment. People with no role behave exactly as before: the migration does not rewrite any
existing row, and assignment is the only way a person moves to role-based access. An administrator may
remove a person's last role (the console says so first); they keep only the direct grants they still have,
and because they then hold no role, a later sign-in may add the baseline back for them like for any
other person without a role.

Administration (people directory with search, filters and paging, bulk invite and bulk actions, roles,
audit log) is served under `/api/admin/*` and the `/admin` page of the legacy API; it does not exist in
portable mode and answers 404 when the profile disables user administration. Code that checks
permissions in SQL must read `effective_user_permissions`, not `user_permissions`.

## D1 compatibility of the SQLite driver

The driver is held to D1's observable behaviour by the shared contract in `tests/platform/`, which runs
the same assertions on workerd D1 and on `node:sqlite`:

- `meta.changes` is the connection `total_changes()` delta for the statement, exactly as D1 reports
  it, so writes to tables with triggers or FTS indexes include trigger and shadow-table writes (the
  contract pins the exact numbers on both backends). To match D1 the driver measures inside a
  transaction that commits after the metadata is read, so FTS5's commit-time flush is not counted.
  **Do not compare `meta.changes` to 1 on a table with triggers**: use `changes > 0` (or `=== 0` for
  "nothing matched"), or `SELECT changes()` in the same batch for the direct row count. A test lists
  the tables behind the remaining `=== 1` checks and fails if a trigger ever fires on them.
- `batch` is one atomic transaction; statements that control transactions (BEGIN, COMMIT, END,
  ROLLBACK, SAVEPOINT, RELEASE, found after stripping comments) are rejected before anything runs, as is
  more than one statement per query (a small scanner that skips strings, quoted identifiers and comments finds statement ends, the main verb behind `WITH`, and the `BEGIN ... END` body of `CREATE TRIGGER`; only trailing whitespace and comments may follow a statement). Read-only statements (`SELECT`, `WITH ... SELECT`, `EXPLAIN`, informational `PRAGMA`s) never take the write lock; anything the scanner is unsure about is treated as a write.
- Values: BLOBs return as number arrays, `bigint` and `undefined` binds are rejected with
  `D1_TYPE_ERROR` (workerd D1 rejects every bigint, in range or not), integers beyond 2^53 return as
  lossy numbers, `first(column)` returns the column or `D1_COLUMN_NOTFOUND`.
- `exec()` is not part of the port; reads and writes share one connection serialized by the event
  loop; there is no read replica or session API.

## Limits

- **One writer, one replica.** SQLite in WAL mode allows many readers but a single writer, on one
  host and one filesystem. Do not run two containers against the same file, and do not put the file on
  a network filesystem. There is no high-availability story; restore from backup.
- Event assets are read into memory on download; the filesystem store is meant for small files.
  Uploads are limited to PNG, JPEG, WebP and PDF up to 50 MB, and every `/api` request body to 1 MiB
  (50 MiB plus form overhead for an upload), checked before the body is parsed.
- Apply request limits at your reverse proxy or in front of the Worker. The built-in local sign-in limits cover only login and registration.
- Browser sessions require durable SQLite/D1 state and database availability; see
  [Browser session lifetime and logout](#browser-session-lifetime-and-logout).
- See [Sign-in](#sign-in) for Google, trusted proxy and local accounts. Other providers need
  a tenant adapter (`src/runtime/tenant-adapters.ts`).
- Postgres: not supported.

### What Postgres would take

The 23 source files that use `env.DB` issue about 250 SQLite-dialect statements. A Postgres port needs
a `SqlDatabase` implementation plus dialect work that a driver cannot hide: `strftime(...)` defaults
and comparisons, `INSERT OR IGNORE` / `INSERT OR REPLACE` (to `ON CONFLICT`), `AUTOINCREMENT` and
`last_row_id` (to identity columns and `RETURNING`), `?` placeholders (to `$n`), `COLLATE NOCASE`
(`citext` or `lower()` indexes), `json_extract`/`json_valid`, `changes()` in-batch idioms, and the
FTS5 virtual table with its triggers (to `tsvector` + GIN). It also needs a second, separately
maintained migration history and the same conformance suite run against it. That is a project of its
own, not a switch.

## Verification

`tests/platform/` holds one SQL contract and one object-store contract, each run against the real
Cloudflare bindings (workerd via wrangler's platform proxy; migrations applied with
`wrangler d1 migrations apply --local`) and against the self-hosted implementations. They cover
migrations from empty, CRUD, atomic batch rollback, `meta.changes`/`last_row_id`, FTS search,
`INSERT OR IGNORE`, foreign keys and `strftime`. `tests/self-hosted/sqlite-server.test.ts` boots the real
server with a temporary SQLite file and filesystem directory, checks `/readyz` and does an
authenticated API round trip and an MCP call. There is no skip path for workerd: if it cannot run,
the suite fails.


### Optional design-request ingestion

Legacy SQL deployments may add `integrations.portalDesign` in their source-controlled profile
extension, with `projectKey`, `assigneeEmail`, `actorEmail`, and `environment` (`dev`, `production`,
or `deployment` to use the Worker's `ENVIRONMENT`). The feature is off when absent. The optional `campusLabels` map supplies the exact nonempty campus keys and English display labels
accepted by that deployment (empty campus is always valid). Set the dedicated
`PORTAL_DESIGN_INGEST_SECRET` binding to at least 32 characters through the deployment's secret
mechanism. Missing profile/secret returns 503; an invalid Bearer credential returns 401.

`POST /api/integrations/portal/design-requests` accepts strict JSON v1, up to 128 KiB, with lane,
submission UUID/time, requester name/email, locale, campus, canonical asset selections, free-text
answers, a calendar due date and up to three PDF/PNG/JPEG file metadata entries. It creates a task
only when the configured private shared project and active actor/assignee memberships are ready.
The optional top-level `design_language` field accepts `''`, `en`, `es`, or `bilingual`; omission
and `''` mean not specified. Other values are rejected. Payload version remains `1`.
Descriptions show Design language immediately after Design assets, using English, Spanish,
Bilingual (English & Spanish), or Not specified. Bilingual titles include ` — Bilingual` between
the campus and due date; titles remain capped at 240 characters. Requester `locale` and `campus`
are independent of the design language.
Text answers are limited to 20,000 characters each; descriptions over 10,000 retain full text in
Imported details. Files remain in the originating email; no file download broker is provided.

The unique source UUID and immutable canonical payload hash provide replay safety: 201 on create,
200 on an identical replay, 409 on a changed payload, 400 on invalid input and 503 on unavailable
dependencies. Task, created event and audit commit atomically. Replays preserve human edits.
`GET /api/integrations/portal/design-requests/health` uses the same Bearer credential and returns
`{"ok":true}` only when the configured dependencies are ready, without creating anything.

The response `task.url` uses `/r/portal-design-request/{submission_uuid}`. Route `/r/*` through the
Worker before SPA assets. That stable URL uses the existing session sign-in/return path, redirects
authorized viewers to the normal task detail, and gives authorized project members a no-store
pending page until creation. Inaccessible or malformed requests share a generic not-found page.


### Optional facility-request ingestion

Legacy SQL deployments may opt in with `integrations.portalFacility`: `actorEmail`, `environment`
(`dev`, `production`, or `deployment`), optional `campusLabels`, `projectKey` and `assigneeEmail`.
`PORTAL_FACILITY_PROJECT_KEY` and `PORTAL_FACILITY_ASSIGNEE_EMAIL` override the profile routing when
set. There is no fallback to the design project. Use the existing `PORTAL_DESIGN_INGEST_SECRET`
binding (at least 32 characters); no additional secret is needed. Missing profile/secret/routing
returns 503, invalid Bearer credentials return 401. Authenticated routing errors identify the
configuration fields; dependency errors explain the required access.

`POST /api/integrations/portal/facility-requests` mirrors design ingestion's strict JSON v1 envelope
(`version`, `environment`, `submission_id`, `submitted_at`, `requester: {name,email}`, `locale`,
`campus`, `reference_files`). Answers are `request_type`, `urgency`, `location`, `description`,
`needed_by` (calendar date, empty or omitted), and `event_name` (empty when absent). Request type and
urgency must match the canonical English facility form selections, including for Spanish requests.
Location is nonblank and at most 160 characters, description is nonblank and at most 20,000,
and event name is at most 320. Up to three PDF/PNG/JPEG metadata entries may total 3 MiB.
The whole request is bounded at 128 KiB, including when Content-Length is absent or inaccurate.

Tasks use `Facility request: <request_type> - <location>`, all answers and requester details in the
description, the optional deadline, and high priority when urgency starts with `Urgent` (otherwise
medium). Full overflow text remains in Imported details. Files stay in the originating email.
The configured active agent and assignee require workspace membership, editor/owner project
membership and `tasks.view`; the destination must be an active private shared project in the
profile workspace and matching deployment lane. Missing dependencies fail closed with 503.

`GET /api/integrations/portal/facility-requests/health` uses the same bearer secret and returns
`{"ok":true}` only when ready, without writing. Separate facility source UUID receipts preserve
design's atomic create/audit behavior, 201 create, 200 identical replay, 409 changed payload,
400 malformed input, and preservation of human edits. `task.url` is the stable session-protected
`/r/portal-facility-request/{submission_uuid}` with the same private redirect/pending behavior.

`GET /api/projects` advertises `capabilities.explicitKeys` and
`capabilities.configuredAgentMembership` so provisioners can fail before writes against older bases.
For declarative provisioning, authorized task managers may supply `key` to `POST /api/projects`:
2–40 characters, starting with an uppercase letter, then uppercase letters, digits, underscores or
hyphens. Existing keys return 409 without changes; omitted keys retain generated names. The
membership API also accepts the already-active configured tenant Agent principal outside the
human hosted domain. It never creates external agent identities. Both operations retain their
normal authorization and audit requirements.

### Native app API and sign-in

SQL instances expose a native client contract independently of the legacy gateway mobile API and
MCP. Operators must explicitly set `TASKS_NATIVE_ENABLED=true` to enable it. Unset, blank or
`false` disables discovery, authorization and all native API routes (404), so upgrading an existing
instance does not add a new sign-in surface. Any other value fails closed (503). Portable adapter-only
instances do not advertise this contract. Apply migration 0024 and `0024_native_session_ids.sql` before enabling the new image.
The supplementary migration preserves both published native-table histories. SQLite automatically
validates and selects the exact archived revised 0024 source only for its known checksum and schema;
the original file remains unchanged, unknown histories fail closed, and no ledger checksum is
rewritten. Existing bearer values remain valid. Session-ID metadata is backfilled idempotently on
first native authentication/account-management access, preserving previously issued IDs where present.
D1 tracks both complete filenames independently; no checksum reconciliation is needed there.

Use HTTPS in production. A proxy must pass `/api/native/v1/*` directly to the application without
interactive redirects, browser identity headers, or gateway assertions. Keep browser authentication
on `/auth/native/*`. A trusted-upstream deployment uses its existing proxy sign-in on that path;
a session deployment uses its own Google OAuth configuration. On a local SQLite deployment,
the system browser shows the usual username and password form, including registration if enabled.
Signing in returns to **Connect Tasks app** for consent. No prior desktop sign-in is required.
No OAuth client secret or gateway secret is installed in a native client.

The protocol is version 1:

- `GET /api/native/v1/discovery` is public only after native access is enabled. It returns
  `{"version":1,"authorizationEndpoint":"/auth/native/authorize","tokenEndpoint":"/api/native/v1/token","apiBase":"/api/native/v1","callbackURI":"tasksapp://auth/callback","codeChallengeMethod":"S256"}`.
- Generate a cryptographically random PKCE verifier (43–128 unreserved characters) and a random
  base64url state (32–128 characters). Open `/auth/native/authorize` in the system authentication
  browser with `code_challenge` (base64url SHA-256 of the verifier), `state`, and
  `redirect_uri=tasksapp://auth/callback`. This callback is fixed; arbitrary redirects are rejected.
  The user signs into this instance, sees the account and requested access, and presses **Connect app**.
  Impersonating users cannot authorize. Consent is a same-origin, CSRF-protected POST.
- The browser returns `tasksapp://auth/callback?code=<code>&state=<state>`. Check the state before
  exchanging. POST JSON `{code,code_verifier,redirect_uri:"tasksapp://auth/callback"}` to
  `/api/native/v1/token`. The code expires after 60 seconds and only a successful S256 exchange
  consumes it atomically. Replay, wrong verifier, wrong callback and disabled users are rejected.
- The response is `{access_token,token_type:"Bearer",expires_in:2592000}`. Store the token in secure
  OS storage separately for each instance origin. The database stores hashes only. Send
  `Authorization: Bearer <access_token>` with every API request. Native tokens cannot authenticate
  to MCP. There is no refresh token; repeat system-browser sign-in after 30 days or a 401.
- `GET /api/native/v1/me` returns `{user:{id,email},permissions:[...]}` using current permissions.
  `POST /api/native/v1/logout` revokes this token and returns 204; clear local secure storage too.
  Other native sessions and browser sessions remain independent. Disabling a user permanently revokes their tokens immediately. Membership and permission changes apply on every task operation.

**Lost device or unused app:** sign in to this instance in a browser, open the account menu and
choose **App sessions**. Identify the sign-in by its creation and expiry time, then **Revoke** it.
This invalidates the bearer on the next request without signing out your browser. You can manage
existing sessions even when the native feature is off. `GET /api/account/native-sessions` lists only
your unexpired sessions and `DELETE /api/account/native-sessions/:sessionId` revokes one; these
browser routes require owner authentication, CSRF protection for mutations, and no impersonation.
Only nonsecret session IDs and timestamps are returned, never tokens or hashes.

Each user may hold at most 32 active native sessions and 32 active personal MCP tokens. Expired or
revoked credentials do not count. Issuance at capacity returns 409 (`native_session_limit` or
`mcp_token_limit`); revoke an existing credential and start sign-in or issuance again. Caps are checked
atomically at insertion. Credential issuance needs normal task access (`tasks.view` or
`tasks.personal`), rather than an additional administrator permission: credentials grant no new
permissions, native/agent routes expose only task operations, and canonical project and permission
checks remain authoritative on every operation.

Audit changes include a secret-free `via` object: `browser`, `native` plus session ID,
`personal_mcp` plus client ID, `legacy_agent` plus client ID, or `mobile_gateway`. Task audit actors
remain the effective user. Repeated or non-owner revocation attempts do not create revoke audit
entries. Credential values and hashes are never audit metadata.

Canonical task handlers serve the following routes. JSON shapes, task field names, project access,
optimistic versions and validation errors match the browser's legacy task API; list responses are
`{tasks:[...]}`; detail is `{task:{...fields,canEdit,canComment,comments,activity}}`. Create, patch and comment POST require an `Idempotency-Key` (8–128 characters,
letters, digits, `.`, `_`, `:`, `-`); reuse it only for retries of the same request. Patch also requires
`If-Match` with the quoted current integer task version (for example, `If-Match: "3"`). Forbidden
operations fail with 401/403, a missing or hidden task with 404, and version conflicts with 409.

| Native route | Operation |
|---|---|
| `GET /api/native/v1/tasks?view=mine` | List own assignments; also `open`, `backlog`, `completed`, `all`, with optional `project` and `q` filters |
| `POST /api/native/v1/tasks` | Create (`title`, `projectKey`, `description`, `assigneeEmail`, `priority`, `effort`, `dueDate`, `status`, `taskTypes` required; nullable fields accept `null`) |
| `GET /api/native/v1/tasks/:taskKey` | Detail, comments, history and edit/comment capability flags |
| `PATCH /api/native/v1/tasks/:taskKey` | Update allowed task fields with `If-Match` |
| `POST /api/native/v1/tasks/:taskKey/comments` | Add `{body:"..."}` |
| `DELETE /api/native/v1/tasks/:taskKey/comments/:commentId` | Delete own comment, subject to permission checks |
| `GET /api/native/v1/task-projects` | Accessible projects |
| `GET /api/native/v1/task-projects/:projectKey/assignees` | Eligible assignees |

A custom-domain client should pin all discovered endpoints to the configured HTTPS origin, reject
API redirects, validate the callback state, and clear pending verifiers after success or cancellation.
Older instances that return 404 for discovery can still be opened in a browser.

## Live workspace refresh

The web shell subscribes to `/api/realtime/events` using same-origin server-sent events.
The endpoint requires a Tasks session and validates Origin (or same-origin Fetch Metadata).
Task, project, and comment writes publish invalidation hints containing identifiers and a timestamp;
titles, descriptions, and comment bodies are never streamed. Access is checked again for every
hint, including personal ownership and private project access. Reconnects refetch authoritative
HTTP data because the stream has no replay history.

Workers use the `WORKSPACE_HUB` Durable Object binding, with one `WorkspaceHub` per workspace.
The Wrangler configuration includes the class registration required for a new binding; no D1 or
SQLite schema migration is needed. Self-hosted Node uses an in-process hub, so live fan-out spans
connections to one server process. Multiple Node replicas need a shared broker before live updates
can span replicas. Slow consumers are disconnected and the browser reconnects automatically.

## Task planning migration window

Migration `0029_task_planning.sql` adds nullable time, timezone, duration and deadline columns.
The prior application remains compatible with the added columns. The new task API also supports
ordinary list/detail reads and legacy create/PATCH requests before this migration. It checks the
actual task columns per operation, without caching absence, so a running Worker observes the
subsequent migration. Pre-migration responses omit planning fields and the detail editor stays
hidden. Explicit planning writes return HTTP 503 `planning_migration_required` until the upgrade
completes; database failures still surface as errors. Apply the migration before enabling planning
clients. This compatibility applies to 0029, not to every prior authentication or feature migration.
