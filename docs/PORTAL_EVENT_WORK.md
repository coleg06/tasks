# Staged Portal event work receiver

`POST /api/integrations/portal/event-work-intents` accepts approved staged work
from a trusted Portal service. It makes no external calls. It is disabled (404)
unless `integrations.portalEventWork` is present in the tenant profile and
`ENVIRONMENT=dev`. Production release is deliberately unavailable in phase 1.
Apply migration `0033_portal_event_work_intents.sql` before enabling the route.
Central CI builds and tests only; tenant rollout belongs to the deployment repo.

Configure a service actor and explicit routing for each supported team:

```ts
portalEventWork: {
  actorEmail: 'agent@example.org',
  teams: {
    av: { projectKey: 'EVENTAV', assigneeEmail: 'av@example.org' },
  },
}
```

There is no default project, identity, or cross-team fallback. The configured
agent and assignee must be active, have `tasks.view`, workspace membership and
editor/owner membership in the configured private shared project. The project
and workspace must be active and belong to this tenant. Routing a previously
linked event/team to another project fails with 409; it never moves existing work.

## Authentication and integrity

The current sender authenticates with the existing integration HMAC, **without
an Authorization header**. `TASKS_GATEWAY_ASSERTION_SECRET` must be configured
with at least 32 characters or the receiver returns 503. A browser session or
bearer alone cannot authorize a request. Cookies and upgrades are rejected.

Required headers:

- `Content-Type: application/json`
- `Idempotency-Key: evt:<event_id>:r<revision>:<intent_key>`
- `X-Tasks-Integration-Request`: exactly the same idempotency key (not a UUID)
- `X-Tasks-Integration-Timestamp`: decimal Unix seconds, within 60 seconds
- `X-Tasks-Integration-Signature: v1=<lowercase hex HMAC-SHA256>`

Derive the signing key as the **raw bytes** of
`HMAC-SHA256(TASKS_GATEWAY_ASSERTION_SECRET, "portal-approval-ingest-v1")`.
Sign this exact UTF-8 input with that key, with newline separators and no final
newline:

```text
portal-approval-v1
<timestamp>
POST
/api/integrations/portal/event-work-intents
<lowercase SHA-256 of the actual raw request bytes>
```

Deployments may additionally configure `PORTAL_EVENT_WORK_INGEST_SECRET` (at
least 32 characters). When set, an exact `Authorization: Bearer <secret>` is
required **in addition to** the HMAC. The current sender does not send this header;
coordinate a sender change before enabling this additional requirement. Secrets
belong in the deployment runtime's native secret store, never the tenant profile.

## Request

The sender serializes recursively sorted-key canonical JSON; array order is
preserved. Requests are limited to 16 KiB of actual streamed bytes.

```json
{
  "version": 1,
  "environment": "dev",
  "event_id": "00000000-0000-4000-8000-000000000001",
  "revision": 2,
  "payload_sha256": "<64 lowercase hex characters>",
  "idempotency_key": "evt:00000000-0000-4000-8000-000000000001:r2:av",
  "intent_key": "av",
  "operation": "upsert",
  "work": {
    "team": "av",
    "title": "Example event",
    "facts": "<complete approved event facts object>",
    "answer": "Two microphones",
    "previous_task_key": null
  }
}
```

`facts` is an object, not the explanatory string above. Its required fields are:
`title`, `purpose`, `date`, `time`, `end_date`, `end_time`, `timezone`, `campus`,
`location`, `rooms`, `audience`, `attendance`, `budget_cents`,
`buffer_before_minutes`, `buffer_after_minutes`, and `needs`. Text is nonempty;
text limits are 240 characters (4000 for purpose, 120 per room). Dates are real
`YYYY-MM-DD` dates, times are 24-hour `HH:MM`, the end must follow the start,
and timezone must be an IANA timezone. Rooms are unique and limited to 50.
Attendance is an integer from 0 to 1,000,000, budget cents from 0 to
1,000,000,000, and each buffer from 0 to 1440. `needs` has exactly four boolean
keys: `promotion`, `av`, `facilities`, `registration`.

Senders may include `work.facts.ministry` as nonblank text of up to 120 characters.
Include it in the approved facts hash exactly as sent. Omitting it preserves the
previous hash and disables ministry routing for that intent.

`payload_sha256` is SHA-256 of canonical
`{"schema_version":1,"fields":<facts with sorted rooms>}`. It is **not** a hash
of the envelope, work answers, or raw request. The receiver recomputes it. The
HMAC separately binds every raw request byte, and the immutable receipt stores
another SHA-256 of the entire canonical envelope to detect changed answers,
operations or previous task references even when the approved facts hash matches.

Supported teams are `promotion`, `av`, `facilities`, and `registration`.
`work.title` must match the approved facts title. For upsert, `intent_key` is the
team, that team's need must be true, and answer must be nonempty (max 4000).
For cancel, `intent_key` is `cancel_<team>`, that need must be false, answer must
be null, and `previous_task_key` must name the existing linked task. Unknown
fields are rejected. Revision is a positive safe integer; event ID is a lowercase
UUID. Keys must match the envelope and headers exactly.

## Atomic receipt and reconciliation

First upsert creates one stable task for `(environment,event_id,team)` and
returns 201. Later approved revisions update that task and return 200. A supplied
`previous_task_key` must match the existing link; missing links or references to
another task fail with 409. Cancel marks the task done with a completion timestamp;
a later upsert reopens cancelled work. Ordinary updates preserve the task's status.
Old unaccepted revisions fail with 409. An accepted old key still replays its
original response even after newer revisions or human edits.

The SQL-port batch is one database transaction containing the task write, stable
link/revision update, task history, audit event, applicable notification outbox
entry, and immutable receipt with the exact original HTTP status and JSON body.
No task or outbox write survives a failed receipt insertion. Unique receipt keys
and a database revision guard handle concurrent deliveries. There is no expiring
idempotency window.

An exact replay returns the stored status and body without consulting current
routing, origin, task state, or notification preferences. Changed canonical
content under that key returns 409 and writes nothing. The HMAC is reverified on
every attempt, so retries need a fresh timestamp/signature but keep the same body
and idempotency key.

Success (at most 16 KiB):

```json
{"ok":true,"task":{"key":"EVT-<event_id>-av","url":"https://tasks-dev.example.org/tasks/EVT-<event_id>-av"},"notification_receipt":"notification_outbox:123"}
```

The optional notification receipt is present when the assignee has a Portal
identity and has opted into assignment in-app or push notifications. It names
a durable row in the existing notification outbox; acceptance does not claim
that a notification has been delivered. The receipt only describes the assignee.
URLs use the deployment's `TASKS_PUBLIC_ORIGIN` or
normal public-origin resolution. Configure that origin to match the sender's
allowed Tasks origin before enabling release.

### Ministry notifications

A promotion upsert can also notify recipients configured in
`events.intakeNotifyEmailsByMinistry`. The ministry lookup ignores surrounding
whitespace, case and diacritics. Other teams and cancellations do not trigger
this notification. For each approved revision the same transaction grants
eligible recipients per-task participant access on the promotion task (without
granting private project membership) and queues at most one alert per eligible
recipient, excluding the agent and team assignee. Manual participant removal is
preserved across later revisions. Recipients must be active workspace members
with `tasks.view` and `events.view`. The publisher rechecks access before
delivery. Portal alerts require a Portal identity and assignment in-app or push
opt-in.

The receiver creates a task, so links target the task. The standard email path
checks assignment preferences, deduplication and quotas. Automatic email is
production-only and this receiver remains dev-only. No email is sent in this
phase.

## Errors

All responses are no-store. Errors return `{ "error": "<code>" }`:

| Status | Meaning |
| --- | --- |
| 400 | Invalid JSON/content type/envelope/header-body keys, or request exceeds limit |
| 401 | Missing/invalid/expired HMAC, mismatched request headers, cookie/upgrade, or configured bearer missing/invalid |
| 404 | Integration absent or deployment outside dev |
| 409 | Idempotency content conflict, stale revision, previous task mismatch, or routing moved |
| 422 | Approved facts SHA-256 mismatch |
| 503 | Credentials, database/schema, routing permissions, or transaction unavailable; retry the same intent |
