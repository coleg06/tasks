# Tasks

**A small-team task tracker that humans and AI agents work in together, and that you can run from a
single container.**

Tasks is a Hono API with a React UI. It tracks projects, tasks, comments and history, has an optional
module for planning events (requests, deadlines, owners, approvals, artwork versions), and exposes
the same data to AI agents through an MCP endpoint. The same code runs on Cloudflare Workers with D1
and R2, or as one Node process with a SQLite file and a directory of uploads. MIT licensed.

It is for a team of up to a few dozen people who want a tracker they host and can read end to end:
one process, one database file, no queue, no cache, no external service you did not choose.

## Built-in documentation

Open `/docs` at the same address as your Tasks installation, or select **Documentation** in the
account menu. Search for a workflow or an API path. The reference lists routes for that installation.
Open `/docs/mcp` for client setup or `/docs/agents` for examples.
Agents can read `/llms.txt` for the index, `/llms-full.txt` for all guides, or `/docs/api.json`
for the release version and supported HTTP endpoints. Site access rules still apply.

## What you get

- **Tasks and projects.** Status (`backlog`, `not_started`, `in_progress`, `blocked`, `done`),
  priority, effort, due date, task types and one assignee per task. Views for open, mine, backlog
  and completed work; search, sort and a command palette. Projects are visible to the whole
  workspace or private to their members, and everyone also gets a personal project.
- **Comments, history, audit.** Comments with `@mentions`, a per-task history of every change, and an
  audit log. Edits use optimistic concurrency: an update made against a
  stale version fails with 409 instead of overwriting someone else's change.
- **Personal API keys.** Use [the task API](docs/TASK_API.md) to list your active assignments, stream counts,
  filter for tasks scheduled for today or earlier, or add a task to your Personal project.
  Create and revoke keys from your account menu. This works with MCP turned off.
- **AI agents as first-class users.** A built-in `Agent` principal can be assigned work and leave
  comments. Agents reach Tasks through the [MCP endpoint](#use-it-from-an-ai-agent-mcp) or a small
  HTTP API. A personal MCP token gives a client read-only or read/write access within your existing
  permissions.
- **Events module (optional).** An event request becomes a plan: deadlines worked back from the
  event date, accountable owners per area (communications, facilities, registration, ...), versioned
  copy and artwork, human approvals, and a readiness gate before an event is marked ready. An
  analytics page reports how long each step takes. Turn the module off with `FEATURE_MODULES`.
- **People and roles.** Built-in Administrator, Manager, Member and Viewer roles plus custom roles
  built from plain-language permissions. A searchable directory with bulk invite, role assignment
  and disable, an audit log view, and viewing the application as another user. Nobody can grant more
  than they hold, and the last administrator can't be removed.
- **Your identity provider.** Sign in with Google, or put the app behind a reverse proxy that
  authenticates users (oauth2-proxy, Authentik, ...) and hands it the email in a header.
  Self-hosted SQLite also supports local usernames and passwords with optional signup.

## Build the browser demo

With Node 24 or newer, run `npm ci` and `npm run build:demo` from this public release.
Serve `dist` on localhost or over HTTPS and open `/demo/`. The navigation also links to
`/`, `/docs`, `/docs/mcp` and `/install` on the host site. Supply those pages separately.

The demo runs the task interface, API handlers and a temporary SQLite database in the tab.
It starts with fictional data. Select **Try MCP** to run four read-only tools on the shared
projects as the sample Agent. Your Personal project stays private to the sample user.
Reloading or choosing **Reset demo** discards edits. Use sample data only.

This build has no network API, remote MCP endpoint, real sign-in, uploads or scheduled work.
It works with `connect-src 'none'` and requires `'wasm-unsafe-eval'` in `script-src` for SQLite.
See the [browser entry](web/demo/main.jsx) and [local transport](web/demo/transport.mjs).

## Try it in five minutes

Download or clone this repository and open a terminal in its root directory. With Node 24 or newer
and npm, you can run the server against a local SQLite file. The trial automatically signs you in
as an administrator and **binds only to the loopback interface**.

```sh
npm ci
npm run build
node examples/local/try-it.mjs you@example.org
```

Open <http://127.0.0.1:8080> for the app or <http://127.0.0.1:8080/docs> for its guides.
The trial proxy on port 8080 supplies your identity to the server on port 8081 without checking
who made the request. Anyone who can reach the proxy has administrator access. Never expose it
beyond your machine. Press Ctrl+C to stop. Your data stays in `./.tasks-local` between runs.

## Run it for real

### With Docker (Google sign-in)

```sh
docker build -t tasks .
cp examples/google-sign-in/tasks.env.example tasks.env     # then edit tasks.env
docker run -d --name tasks -p 8080:8080 \
  --read-only --tmpfs /tmp -v tasks-data:/data \
  --env-file tasks.env tasks
```

In `tasks.env`, set your Google OAuth client (type "Web application", with
`<TASKS_PUBLIC_ORIGIN>/auth/callback` as an authorized redirect URI), `SESSION_SECRET` (the example
leaves it empty on purpose; use `openssl rand -hex 32`), `TASKS_PUBLIC_ORIGIN`, and
`TASKS_INITIAL_ADMIN_EMAIL`. Migrations apply to an empty database at startup. `GET /readyz` reports
`{"ok":true,...}` once the database is migrated and sign-in is configured; `GET /healthz` reports the
process. With `ENVIRONMENT=production` the container refuses to start, naming only the missing
variables, unless sign-in is fully configured.

To run migrations separately, for example before an upgrade, use the same environment:

```sh
docker run --rm -v tasks-data:/data --env-file tasks.env tasks node dist/migrate.js
docker run --rm -v tasks-data:/data --env-file tasks.env tasks node dist/migrate.js --status
```

Compose files for Google and trusted upstream sign-in are in [`examples/`](examples/). The trusted-upstream example
runs oauth2-proxy in front of the app, and only the proxy publishes a port.

### With local signup

Use the SQLite container behind HTTPS with `TASKS_PUBLIC_ORIGIN` set to the external HTTPS origin,
a random `SESSION_SECRET` of at least 32 characters and `TASKS_AUTH_MODE=local`. Set
`TASKS_LOCAL_SIGNUP=enabled` to let visitors create their own accounts. No Google client is needed.
A signup creates a private Personal project. The first user receives the same access as every
other signup. Set `TASKS_LOCAL_SIGNUP=disabled` to close registration and keep sign-in available.
Read [the hosting guide](docs/HOSTING.md#sign-in) before opening registration.

### Hosting options

| Shape | State | Notes |
| --- | --- | --- |
| Self-hosted container | SQLite file + filesystem directory | The recommended way to start. One process per database file; back up both together. |
| Cloudflare Worker | D1 + R2, Cron Triggers | The same code: `npm run build:worker` bundles it and `wrangler.jsonc` is the neutral template to deploy with. |
| Postgres, S3-compatible storage, multiple replicas | | **Not built.** The SQL and object-store ports exist; the adapters and a dialect port do not. |

Details, every variable, backups and limits: [`docs/HOSTING.md`](docs/HOSTING.md).

## How it fits together

```mermaid
flowchart LR
  Browser["Browser<br/>React UI"] -->|HTTPS| Edge["Reverse proxy<br/>(optional)"]
  Edge --> App
  Agent["AI agent<br/>MCP client"] -->|"/mcp"| App
  subgraph App["Tasks application (one Hono app)"]
    direction TB
    API["/api: tasks, projects,<br/>events, admin"]
    MCP["/mcp, /api/agent/v1"]
    Static["Static web UI"]
    Jobs["Scheduled jobs"]
  end
  App --> SQL[("SqlDatabase port")]
  App --> Obj[("ObjectStore port")]
  SQL -.-> D1["Cloudflare D1"]
  SQL -.-> SQLite["SQLite file"]
  Obj -.-> R2["Cloudflare R2"]
  Obj -.-> FS["Filesystem directory"]
```

The application depends only on two narrow ports (`src/platform/ports.ts`): a SQL database and an
object store. D1 and R2 satisfy them directly; the self-hosted build supplies a `node:sqlite` driver
and a filesystem store. One suite of contract tests runs against both implementations.
`src/` is the API and runtime, `web/` the React UI, `shared/` code used by both, `migrations/` the
schema.

## Use it from an AI agent (MCP)

MCP is off on a fresh installation. To use personal tokens on a SQLite or D1 installation,
apply the migrations and set `TASKS_MCP_ENABLED=true` and `TASKS_MCP_AUTH_MODE=token` in the
server configuration. Restart or redeploy the app. A credential registry is optional in this mode.
Serve `/mcp` over HTTPS on your Tasks site. A reverse proxy must preserve the original `Host`
header and forward MCP requests without redirecting them to browser sign-in.

1. Sign in and open **MCP tokens** from the account menu. Name the client, start with **Read only**,
   choose an expiry and create the token. Save it in the client's credential store. It appears once.
2. Choose Streamable HTTP in the client. Use the address shown in the dialog, ending in `/mcp`,
   and send `Authorization: Bearer <token>`. Personal API keys are separate credentials.
3. Ask the client to call `task_list` with `{"view":"mine"}`. A personal token acts as you.
   Revoke it from **MCP tokens** when you disconnect the client.

During initialization, `serverInfo.websiteUrl` points to the app's `/docs/mcp` setup guide.
Use `tools/list` to discover the tools and input schemas on the connected server. For example,
use `task_search` to find work, `task_summary` for counts, and `task_get` for details and the
current version. Follow `nextOffset` while `hasMore` is true for lists and searches.

Read/write clients can use `task_create`, `task_update`, `task_comment`, `task_archive`,
`task_restore` and `task_bulk` within their permissions. Use the current version for updates,
archives and restores. Where a tool requires `idempotencyKey`, generate one per change and
reuse it only for an identical retry. The tool catalog also covers projects, sections, labels,
saved filters and sprints. `task_placement` requires a backend with multi-project support.

The default `gateway-and-token` mode requires a private gateway to supply a second credential.
See the [hosting guide](docs/HOSTING.md#mcp-server) for that mode, shared Agent credentials,
token rotation and client configuration. Setting `TASKS_MCP_ENABLED=false` disables both `/mcp`
and `/api/agent/v1`.

## Configuration

The settings you will touch first. Everything else, with defaults, is in
[`docs/HOSTING.md`](docs/HOSTING.md).

| Variable | Meaning |
| --- | --- |
| `ENVIRONMENT`, `RELEASE_SHA` | Required. `local`, `dev` or `production`; any non-empty build identifier. |
| `TASKS_DATASTORE=sqlite`, `TASKS_SQLITE_PATH` | Use SQLite at that path. Without them only the adapter-only portable runtime starts. |
| `TASKS_OBJECT_STORE=filesystem`, `TASKS_OBJECT_STORE_PATH` | Store event assets under that directory. Without them asset routes answer 503. |
| `TASKS_AUTH_MODE` | `session` (default, Google), `trusted-upstream` (identity from a proxy header) or `local` (self-hosted SQLite). |
| `TASKS_LOCAL_SIGNUP` | `enabled` opens registration in local mode. Closed by default. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SESSION_SECRET` | Required in `session` mode. Use a `SESSION_SECRET` of 32+ random characters. |
| `TASKS_TRUSTED_UPSTREAM_EMAIL_HEADER`, `TASKS_TRUSTED_UPSTREAM_TRUST=proxy-replaces-headers` | Required in `trusted-upstream` mode; the second is your acknowledgement that only the proxy can reach the app. |
| `TASKS_PUBLIC_ORIGIN` | Browser-facing origin. Set it behind a TLS-terminating proxy so redirect URIs and the CSRF origin check match. |
| `TASKS_HOSTED_DOMAIN` | Only addresses in this domain can sign in; anyone in it is created at first sign-in. No default. |
| `TASKS_INITIAL_ADMIN_EMAIL` | Created at first sign-in with every permission. No default. |
| `FEATURE_MODULES` | Defaults to `tasks,projects,events,workflows`. Include `placements` with `tasks,projects` after migration 0036 to share tasks across projects. |
| `TASKS_SITE_HOST`, `TASKS_SITE_PORT` | Listen address; default `0.0.0.0:8080`. |
| `TASKS_SCHEDULER` | `enabled` (default) or `disabled`; runs deadline notifications and log retention in-process. |

**Google and trusted upstream admission.** With no `TASKS_HOSTED_DOMAIN`, only the initial administrator and users an
administrator created can sign in. Anyone else is denied and nothing is written for them.

## Security model

- **Identity.** Google and local logins use a revocable session with a seven-day idle window
  and a 30-day absolute limit. Trusted upstream uses a proxy-supplied email header.
  The database determines permissions on every request. A disabled user loses access on their next request.
- **Authenticated browser API writes** need a same-origin `Origin` header and a double-submit CSRF token. The
  session cookie is `HttpOnly`, `Secure` and `SameSite=Lax`; the CSRF cookie is `Secure` and
  `SameSite=Strict`. No cross-origin (CORS) access is granted.
- **Agents** authenticate with a bearer token, plus a gateway secret unless token mode is chosen,
  and cannot mutate with a read-only credential, over MCP or HTTP.
- **Input.** All SQL is parameterized; request bodies are size-limited before they are parsed;
  uploads are limited to PNG, JPEG, WebP and PDF up to 50 MB and always downloaded as attachments;
  stored links must be http(s).
- **Responses** carry `nosniff`, `X-Frame-Options: DENY` and a strict referrer policy. A full
  Content-Security-Policy and HSTS belong in your reverse proxy.
- **Operating limits.** Run one process per SQLite database. Local signup and login are
  throttled in memory. Apply per-client limits at your proxy. In trusted-upstream mode the app trusts the header completely, so it must be reachable
  only through the proxy.

Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).

## Develop

Node 24 or newer.

```sh
npm ci
npm run check               # format, lint, typecheck
npm test                    # unit, integration and contract tests (includes real workerd D1/R2)
npm run build               # Worker bundle, self-hosted server, MCP runtime, web UI
npm run smoke:self-hosted   # boots the built server from empty and checks all three sign-in modes
npm run dev                 # Vite dev server for the UI
```

Tests run twice, once with the neutral default profile and once with every optional capability
enabled. The task HTTP API is described in [`docs/TASK_API.md`](docs/TASK_API.md).

## Tenant profile

The build compiles one tenant profile, `shared/tenant-profile.ts`. The default is neutral: no hosted
domain, no administrator, no origins and no external integrations. A deployment can keep its own
copy of `shared/tenant-profile.ts`, `src/runtime/tenant-adapters.ts` and `wrangler.jsonc` and build
this source with them. The profile controls:

| Field | Purpose |
| --- | --- |
| `identity.hostedDomain`, `identity.initialAdminEmail` | Compile a sign-in domain and first administrator into the build. A compiled domain cannot be loosened at runtime. |
| `origins`, `links.portal` | Browser origins (CSRF, links in email) and the portal link. |
| `capabilities.*` | Optional modules (portal, mobile API, support intake, alerts, email, events, analytics). Runtime modules require support from the selected backend. |
| `integrations.*` | Endpoints, header prefixes and hosts for email, mobile, portal and event-assist integrations. Enabling a capability without its settings makes the readiness check fail. |
| `events` | Event vocabulary: presets, destinations, rooms, equipment, default time zone, and labels. |

## Project

This repository is published from a maintained source tree as a reviewed snapshot per release
(`PUBLIC-SOURCE.json` records the version, `PUBLIC-FILES.sha256` the file digests). Pull requests are
welcome and are imported, reviewed and released by the maintainers; see
[CONTRIBUTING.md](CONTRIBUTING.md). Licensed under the MIT terms in [LICENSE](LICENSE).
