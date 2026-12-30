# Task HTTP API

Tasks offers several HTTP APIs over the same data. This guide describes what each one accepts and
returns in this source tree; the code in `src/tasks/api.ts`, `src/tasks/personal.ts`, `src/shared/schemas.ts` and
`src/task-service/api.ts` is the reference. There is no OpenAPI document, and nothing here is a
promise of a stable contract beyond what is stated for the task-service API.

| Surface | Path | Who calls it | Authentication |
| --- | --- | --- | --- |
| Personal API | `/api/personal/v1/tasks`, `/api/personal/v1/tasks/count` | Personal scripts and counters | A personal API key in the bearer header |
| Application API | `/api/tasks`, `/api/projects`, ... | The web UI | Session cookie (Google or local sign-in) or the proxy's identity header, plus CSRF proof for writes |
| Agent API | `/api/agent/v1/...` | Scripts and AI agents | Gateway secret header plus bearer token |
| Task-service API | `/api/task-service/v1/...` | Integrations | Same as the application API |

Bodies and responses are JSON. Errors are `{"error": "<code>"}` with an HTTP status, sometimes with
`issues` (validation details) or the current task (conflicts).

## Personal API

On a SQLite or D1 installation with migrations through 0039, sign in and choose **API keys** in the
account menu. Name a key, choose **Count only**, **Read tasks** or **Count and create**, set its lifetime
(1–365 days, default 90) and select **Create key**. Save the key immediately in your client's
secret store. Only the hash is retained. Use a separate key for each integration. Revoke it
from the same menu to end access on the next request.

Send `Authorization: Bearer YOUR_KEY` over HTTPS. Use the origin shown under **How to connect**.
Keep the key out of URLs and shared browser code. A dashboard should use its own key in a trusted
client or server, never a workspace password. The routes below require the key even with a
browser session. A key cannot edit existing tasks, administer keys, or call
the Agent API. MCP can stay disabled. The portable adapter-only profile has no personal API.

| Request | Result |
| --- | --- |
| `GET /api/personal/v1/tasks/count` | `200` with `{"count":7}` for all unfinished tasks assigned to you, including undated and future tasks |
| `GET /api/personal/v1/tasks/count?due=through_today` | `200` with `{"count":3}` for the subset scheduled for today or earlier |
| `GET /api/personal/v1/tasks` | `200` with a page of assignments. Requires **Read tasks**. |
| `GET /api/personal/v1/tasks/count/stream` | Live count events on self-hosted servers with a local realtime hub |
| `POST /api/personal/v1/tasks` | `201` with the new task's `{"key":"TASK-DA6B26E632EB"}`. Requires **Count and create**. |

Both counts exclude completed, cancelled and archived tasks, archived projects, and tasks you
cannot see. The count covers every matching task, even beyond the application's 500-row list
limit. The filter compares the scheduled date (`dueDate`) to your saved local calendar date
(UTC by default). The separate hard deadline (`deadlineDate`) does not affect this count.
The same optional `due=through_today` filter applies to the list and stream.

To display assignments, create a **Read tasks** key. Existing keys keep their permissions.
The list orders assignments by due date ascending (undated last), then high, medium, low
and unset priority, then stable record order. Use `limit` (default 50, range 1–200) and
`offset` (default 0). The total `count` covers all matches. Pass `nextOffset` as the next
offset until it is null. Refresh from offset zero when tasks change. Repeated, invalid or
unknown parameters return `400`.

```http
GET /api/personal/v1/tasks?limit=50&offset=0 HTTP/1.1
Authorization: Bearer YOUR_KEY
```

```json
{"count":1,"tasks":[{"key":"T-1","title":"Review draft","description":"","status":"not_started","priority":"high","dueDate":null,"url":"https://tasks.example.org/?task=T-1&view=open"}],"nextOffset":null}
```

For live badges, connect once from a trusted service with a **Count only** key and share
the result with your widgets. Use an HTTP client supporting bearer headers and
`text/event-stream`. The first `count` event contains the current `{"count":7}` value.
Later events replace the count when it changes. Task and project updates trigger a refresh.
A 25-second heartbeat rechecks grants and catches date changes and missed updates.
No task details or event history are sent. Reconnect with backoff after disconnects
and on `429` (four streams per key per server). If the stream is absent from
`/docs/api.json` or returns `503`, poll the count endpoint instead.

To create a task, send JSON. Only `title` is required. You may also provide `description`,
`priority` and `dueDate` as defined below. For example, a client can send this request.

```http
POST /api/personal/v1/tasks HTTP/1.1
Authorization: Bearer YOUR_KEY
Content-Type: application/json
Idempotency-Key: calendar-2027-01-15

{"title":"Check the calendar","dueDate":"2027-01-15","priority":"medium"}
```

Tasks start as `not_started` in your private Personal project and are assigned to you.
Other fields, including assignee and project overrides, return `400`. To retry the same request
safely, supply an optional `Idempotency-Key` of 8–128 letters, digits, dots, colons, underscores
or hyphens. Within seven days the same account, method, path, key and request bytes replay
the receipt. A conflicting request or an in-progress operation returns `409`.

An invalid, expired or revoked key returns `401`. Disabling an owner permanently revokes their
keys. Only **Read tasks** can list and only **Count and create** can create (`403` otherwise). Current account permissions still apply.
The account menu uses `GET` and `POST /api/account/api-keys` and
`DELETE /api/account/api-keys/:id`. Creation takes `name`, optional `scope` (`read` by default
for counts, `read_tasks` for counts and listing or `read_write` for counts and creation) and optional `expiresInDays`. There is a limit of 32 active keys per account.
These routes require the owner's browser login, with the application CSRF checks for changes.
They are unavailable during impersonation.

## Task fields

| Field | Type | Notes |
| --- | --- | --- |
| `title` | string | 1-240 characters, required |
| `description` | string | up to 10,000 characters, required (may be empty) |
| `status` | enum | `backlog`, `not_started`, `in_progress`, `blocked`, `done` |
| `priority` | enum or null | `high`, `medium`, `low` |
| `effort` | enum or null | `small`, `medium`, `large` |
| `assigneeEmail` | string or null | must be an active workspace member |
| `dueDate` | string or null | Scheduled/do date, `YYYY-MM-DD`; legacy field name retained |
| `dueTime` | string or null | Optional wall time, `HH:mm` (00:00–23:59) |
| `dueTimezone` | string or null | Optional IANA timezone; required together with `dueTime` and a scheduled date |
| `durationMinutes` | integer or null | Optional estimate/time block length, 1–525600 minutes |
| `deadlineDate` | string or null | Independent hard deadline, `YYYY-MM-DD` |
| `issueType` | enum | `epic`, `story`, `task`, `bug`, `subtask` (default `task`, or `subtask` when `parentTaskKey` is set) |
| `storyPoints` | integer or null | Optional estimate, 0–1000 |
| `sprintKey` | string or null | Planned or active sprint key in the same project (not allowed for epics or subtasks) |
| `epicKey` | string or null | Active epic key or issue key in the same project (not allowed for epics) |
| `projectKey` | string | a project you can edit tasks in |
| `taskTypes` | string[] | up to 20 labels of up to 60 characters |

A task response (`{"task": {...}}`) adds `key` (opaque, for example `TASK-DA6B26E632EB`),
`reference` (`T-<n>`), `seq`, `creator`, `assignee`, `project`, `completedAt`, `createdAt`,
`updatedAt` and `version`. The application and agent APIs address a task by its `key`; the
task-service API also accepts the `T-<n>` reference.

## Application API

Used by the web UI. Safe methods need only the identity. A write also needs CSRF proof, because the
browser sends credentials automatically: an `Origin` header equal to the application's public origin
(`TASKS_PUBLIC_ORIGIN`), and an `X-CSRF-Token` header equal to the `tasks_csrf` cookie, which
`GET /api/bootstrap` sets. Without it the answer is 403 `csrf_rejected`. A script can do the same
with a cookie jar:

```sh
B=http://127.0.0.1:8080                      # your application origin
curl -s -c jar.txt $B/api/bootstrap >/dev/null   # identity + CSRF cookie
CSRF=$(awk '$6=="tasks_csrf"{print $7}' jar.txt)

curl -s -b jar.txt -H "X-CSRF-Token: $CSRF" -H "Origin: $B" -H 'Content-Type: application/json' \
  -X POST $B/api/tasks -d '{
    "title": "Write the docs", "projectKey": "TASKS", "description": "", "status": "not_started",
    "priority": "high", "effort": null, "assigneeEmail": null, "dueDate": "2027-01-15",
    "taskTypes": []
  }'
```

(With `TASKS_AUTH_MODE=trusted-upstream`, the cookie jar is replaced by whatever header your proxy
sets; the CSRF cookie and `Origin` rules are the same.)

| Method and path | Purpose |
| --- | --- |
| `GET /api/bootstrap` | Current user, permissions, enabled features |
| `GET /api/tasks?view=&q=&project=&sort=&hideAgent=1` | List tasks. `view` is `open` (default; in progress or blocked), `mine`, `backlog`, `completed`, `all` (every status), `inbox` (your private Personal project), `today` (unfinished due today or overdue) or `upcoming` (unfinished due today through six days ahead). Calendar views use your saved IANA timezone (UTC by default). `q` is a case-insensitive substring match on title and description (at most 120 characters). Up to 500 results; a view that holds more returns the first 500 by the sort order, the same for every view. |
| `POST /api/tasks` | Create. An optional `mutationKey` (UUID) makes the create idempotent. Returns 201 with the task. |
| `GET /api/tasks/:taskKey` | The task plus `comments`, `activity` (its history), `canEdit` and `canComment` |
| `POST /api/tasks/:taskKey/placements` | Add, move or remove a project placement when enabled. Requires a version and idempotency key. |
| `GET /api/tasks/:taskKey/participant-candidates` | Shared-project editors can look up active workspace members with `tasks.view`. Returns IDs, names and emails for at most 50 users. Optional `q` filters by a literal substring of name or email (at least two characters after trimming, otherwise 400). |
| `PUT /api/tasks/:taskKey/participants/:userId` | Home project editors can add an eligible participant. Returns 204. |
| `DELETE /api/tasks/:taskKey/participants/:userId` | Home project editors can remove a participant. Returns 204. |
| `PATCH /api/tasks/:taskKey` | Update any subset of the fields above. Send `If-Match: "<version>"` to fail with 409 `version_conflict` (and the current task) when someone else changed it first. Without the header the update applies to the version just read and still cannot overwrite a concurrent write. |
| `DELETE /api/tasks/:taskKey` | Soft-archive using the existing `archived_at` field; no permanent deletion. Requires home project edit access. Returns `{key, version}`. |
| `POST /api/tasks/:taskKey/restore` | Restore an archived task with home project edit access. Returns `{key, version}`. |
| `POST /api/tasks/bulk` | Apply one action to 1–100 task keys. Each task commits independently; returns `{updated: string[], failed: {key, error}[]}`. |
| `POST /api/tasks/:taskKey/comments` | `{"body": "..."}`, up to 5,000 characters. `@mentions` of people with access notify them. |
| `DELETE /api/tasks/:taskKey/comments/:commentId` | Author, or a task manager. 204. |
| `GET /api/projects`, `POST /api/projects`, `PATCH /api/projects/:projectKey` | List, create and edit projects (`name`, `description`, `visibility` of `workspace` or `private`). Creating and editing need the task-manager role. |
| `GET\|PUT /api/projects/:projectKey/members` | Project membership (`viewer`, `editor`, `owner`) |
| `GET /api/projects/:projectKey/assignees` | Who a task in the project can be assigned to |
| `/api/admin/...` | User administration and "view as" (task managers) |
| `/api/events/...`, `/api/event-*` | The events module, when enabled |

### Tasks in several projects

Migration 0036 adds optional placements for shared projects in the same workspace. Enable
`placements` with `tasks,projects` in `FEATURE_MODULES`. The default is off. The bootstrap feature
`placements: true` signals support. Turning it off ignores stored placements and their grants.

Lists and details include a `placements` array when enabled. Each visible entry has `key`, `name`,
`home`, `canEdit`, `section` (key and name or null) and `manualSortKey`. A project filter selects
that project's section and rank. Otherwise a task appears once, with its home if visible or a
visible placement. Hidden project names, keys, sections, issue aliases and ranks are omitted.
The task key is stable. Numbering, defaults, hierarchy and agile planning belong to the home.

Send a POST to `/api/tasks/:taskKey/placements` or `/api/agent/v1/tasks/:taskKey/placements`.
Supply `If-Match` with the quoted positive task version and `Idempotency-Key` with 8–128
letters, digits or characters from `._:-`. The body has `action` and `projectKey`.

- `add` requires edit rights on both home and destination. Each project can occur only once.
- `move` requires edit rights on that project. It changes only its section and manual order.
  Both `add` and `move` accept `sectionKey` (null clears it, omission keeps the current section)
  and optional `beforeTaskKey` or `afterTaskKey` in that section. Omit neighbors to append.
- `remove` takes no section or neighbors. A destination editor can revoke that placement.
  The home cannot be removed. Change the home with the existing task patch instead.

Success returns the new shared `version`, `manualSortKey` and the supplied `sectionKey`.
Each change writes activity and audit records. Missing versions return 428, stale versions
or changed requests under the same key return 409, and invalid sections or neighbors return 400.
Retry an identical request with its original key for seven days. Replayed agent task snapshots
reflect current permissions. The section reorder endpoint also accepts `projectKey`. Omitting it
orders the task on its home board, including neighbors placed there from other projects. In MCP use `task_get`, `project_sections_list` and
`task_placement` with `task`, `version`, `idempotencyKey` and the same body fields.

Project roles apply through each active placement. Status, assignee, dates, comments and files
are shared. Only home editors can archive or restore, manage participants, move home, change parentage or edit
home planning fields. Each subtask needs its own grant and is listed on the parent only when
independently accessible. Placing a task never creates a participant. Removal ends the grant
immediately, including for subscribers and queued delivery. Other project rights and explicit
participant grants retain their normal scope. Comment receipts show only mentioned users
who share a visible project on that task with the author or are visible participants. Delivery
checks each recipient’s access separately. A placement replay also requires current access.
On a destination board the portable top-level filter includes placed subtasks. Looking up a
specific parent requires independent access to both tasks.

Changing a project’s workspace or type permanently removes its incoming and outgoing placements.
Archiving either project suspends its placements until restore. Deleting a destination row
cascades to its placements. Projects and tasks use soft archive through the API. Archiving a
task suspends all placements until a home editor restores it. Archiving a section leaves its
cards unsectioned, even if the section later returns. Moving home clears all placements, even
while the module is off. Recurrence advances the same task with its placements intact. Bulk
actions check each distinct task once and report failures individually.

### Task participants

After migration 0035, shared-project task details include `participants`. Active workspace members
with `tasks.view` who are added to a task can open it by direct link, read its comments and activity,
post comments and receive mentions and comment notifications according to their preferences.
Participation alone gives no access to project lists, related tasks, attachments, task edits or
comment deletion. Participant-only reads omit raw source metadata and content. Moving a task to
another project removes all participant grants and records each removal in the audit log.
Removing a participant leaves any independent project access intact.

New portal design requests and approval work items automatically add the requester when their
email matches an eligible workspace member. A skipped match is recorded only in the audit log.
Replaying a request does not restore a removed grant.

A request body of more than 1 MiB (50 MiB plus form overhead for an asset upload) is refused with 413
before it is read, and a body that is not valid JSON answers 400 `invalid_json`.

Archive and restore accept `If-Match: "<version>"` with the same 400 malformed-header and 409
stale-version behavior as PATCH. Repeating a transition that is already applied does not increment
the version or add history. Archived tasks are excluded from ordinary lists and detail reads.
Transitions write task history and audit records atomically with the change.

Bulk requests have the shape:

```json
{"taskKeys":["TASK-EXAMPLE"],"action":{"kind":"status","status":"done"},"versions":{"TASK-EXAMPLE":3}}
```

Actions are `status` (`status`), `priority` (`priority`, nullable), `dueDate` (`dueDate`, nullable),
`project` (`projectKey`), `archive`, and `restore`. Duplicate task keys are processed once.
The optional `versions` map provides per-task preconditions; otherwise the request's `If-Match`
header applies to each task. Authorization and destination-project access are checked per task.
A failed task remains unchanged; successful tasks are not rolled back when another task fails.
The web UI offers checkbox and Shift-range selection, a floating action bar, and a six-second
Undo notification after completion or archive. Undo uses version guards and reports a failure if
a later edit prevents safe reversal.

## Agent API

For scripts and agents that should not use a browser session. It is the same family of handlers the
MCP tools call, exposed at `/api/agent/v1`:

| Method and path | Purpose |
| --- | --- |
| `GET /api/agent/v1/tasks` | List (same query parameters as above) |
| `POST /api/agent/v1/tasks` | Create; requires `Idempotency-Key` |
| `GET /api/agent/v1/tasks/:taskKey` | Read |
| `PATCH /api/agent/v1/tasks/:taskKey` | Update; requires `Idempotency-Key` and `If-Match: "<version>"` (428 if missing) |
| `DELETE /api/agent/v1/tasks/:taskKey` | Archive; requires `Idempotency-Key` and `If-Match` |
| `POST /api/agent/v1/tasks/:taskKey/restore` | Restore; requires `Idempotency-Key` and `If-Match` |
| `POST /api/agent/v1/tasks/bulk` | Bulk action; requires `Idempotency-Key` and a version per task (in `versions` or `If-Match`) |
| `POST /api/agent/v1/tasks/:taskKey/comments` | Comment; requires `Idempotency-Key` |

Every request carries the gateway secret in `X-Tasks-MCP-Gateway-Token` and a credential token as
`Authorization: Bearer <token>` (or in `X-Tasks-MCP-Token`). Both are configured with
`TASKS_MCP_GATEWAY_SECRET` and `TASKS_MCP_CREDENTIALS_JSON`; without them the routes answer 503
`not_configured`. A credential with `scope: "read"` may only use `GET`; other methods answer 403
`credential_read_only`. Requests act as the built-in `Agent` user, so task visibility is whatever that
user has been given.

`Idempotency-Key` is 8-128 characters of letters, digits, `.`, `_`, `:` and `-`. The key is bound to
the request (method, path, query, body and `If-Match`): repeating the identical request within seven
days returns the stored response with `X-Idempotent-Replay: true`; reusing the key for a different
request returns 409 `idempotency_key_reused`; repeating it while the first is still running returns
409 `request_in_progress`. A request that fails with a server error or an unexpected exception
releases its key so a retry runs again.

```sh
curl -s $B/api/agent/v1/tasks -H "X-Tasks-MCP-Gateway-Token: $GATEWAY" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: create-docs-task-1' -X POST -d '{"title": "Write the docs",
  "projectKey": "TASKS", "description": "", "status": "not_started", "priority": null,
  "effort": null, "assigneeEmail": null, "dueDate": null, "taskTypes": []}'
```

## Task-service API

`/api/task-service/v1` is a read-oriented, versioned boundary for integrations that should not depend
on the application's own shapes. In this source tree the default composition serves reads only:

- `GET /capabilities` describes the workflow states, priorities and optional features.
- `GET /tasks?search=&status=&priority=&assignee=&project=&cursor=&limit=` returns normalized tasks
  (`limit` 1-200, default 100) and an opaque `nextCursor`.
- `GET /tasks/:reference?comments=true&history=true` resolves a native key, a `T-<n>` reference or a
  number.

`GET /capabilities` reports `mutations: {create: false, update: false, comment: false}`, and the write
routes answer 405 `mutation_unsupported`, because the default composition provides no portable write
backend. `GET /principals`, `GET /projects` and `GET /sprints` answer 405 `directory_unsupported`. A deployment that
replaces `src/runtime/tenant-adapters.ts` can supply those backends. Revisions, references and
cursors are opaque: return them unchanged. Additive response fields are allowed within `v1`.

## Errors worth handling

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_task`, `invalid_json`, `invalid_assignee` | Validation failed (see `issues`) |
| 401 | `unauthorized` | No identity |
| 403 | `forbidden`, `csrf_rejected`, `credential_read_only` | Not allowed |
| 404 | `not_found` | Missing, or not visible to you |
| 409 | `version_conflict`, `idempotency_key_reused`, `request_in_progress` | Retry with fresh state or a new key |
| 413 | `payload_too_large` | Body over the limit |
| 400 | `invalid_idempotency_key` | Agent API write without a valid `Idempotency-Key` |
| 428 | `if_match_required`, `idempotency_key_required` | Required header missing (`PATCH` without `If-Match` on the agent API; task-service writes without a key) |

## Planning dates and wall times

The application and agent task APIs (including MCP create/update) accept the four optional
planning fields above. Omitted fields retain their values on PATCH and default to null on create.
A legacy client can continue sending only `dueDate`. Setting `dueDate: null` clears the scheduled
time and timezone unless explicitly supplied; setting `dueTime: null` also clears its timezone.
Supplying a time without a date and zone, or a zone without a time, returns HTTP 400
`invalid_planning`. Invalid field formats return `invalid_task`. Edits use the existing version,
idempotency and audit behavior. After migration, list/detail responses include planning values. Before the planning migration,
these optional response fields are omitted; legacy reads and date-only writes remain available.
Explicit planning writes return HTTP 503 `planning_migration_required` until the database upgrade
completes. Genuine database errors are not treated as an unmigrated schema.

A date-only schedule and deadline are floating calendar dates, with no midnight UTC conversion.
Time plus zone describes a wall time in that task's zone, independent of viewer/account settings.
There is no stored `dueAt` instant. Spring DST gaps and autumn folds are retained as entered;
this API does not choose an instant, offset or disambiguation rule. Duration is an integer length,
not an automatically computed finish timestamp. Date-only rescheduling preserves time and zone.
A deadline can precede or follow the scheduled date; neither field rewrites the other.

Recurring completion advances the scheduled date atomically with its occurrence count and audit
event under the existing version guard. It preserves wall time, timezone, duration and deadline.
After-completion recurrence uses the task timezone when a scheduled time is present, otherwise
the account timezone (UTC fallback). Clearing the scheduled time or date in the same PATCH
clears the timezone before choosing that calendar; advancing the date does not restore cleared time.
DST gaps and folds remain wall-time labels on the next occurrence.

Planning can be edited in the task creation and detail forms on the built-in task backend.
Portable task records can carry these optional fields for reading, but the task-service mutation
API and portable web adapters do not support writing them; the web adapter rejects such writes.
Existing date-based views, sorting and deadline notification jobs continue to use `dueDate`;
the independent deadline and time are planning information, not new reminders or timed alarms.

Within existing status/priority groups (or a scheduled-date sort), date-only tasks appear
before timed tasks on the same date. Ordering then compares wall times (`HH:mm`), timezone names and stable task sequence for timed ties. This
is calendar-label ordering, not cross-zone instant ordering. Portable task-service cursor pages
retain their sequence order. Task rows display the scheduled time; the time tooltip shows its zone.
### Daily planning

The web Inbox captures into your private Personal project. Open a task and change Project to
triage it using the existing authorized task update. Today groups overdue and due-today work;
its reschedule controls update the visible editable overdue tasks assigned to you to Today, Tomorrow or seven
calendar days ahead. Updates use each row's observed version and one query refresh after the batch. Individual
audited requests retain per-task conflict/error messages; partial failures are reported and
can be retried after refresh. The list cap is shown when reached. Upcoming groups seven local
calendar dates starting today. Active means in progress or blocked in legacy mode; new work is in Backlog. Portable mode
uses All Open Tasks for all unfinished statuses. Ordinary view navigation retains the project filter.

**Needs Me** opens My Tasks with `view=mine&needsMe=yes` in the web UI. It shows tasks assigned
to your email except `backlog`, `done`, `cancelled` and tasks marked `agent-context`, `parking-lot`
or `waiting-hold`. Turn it off in My Tasks to search the full view. The legacy request uses
`GET /api/tasks?view=mine&needsMe=1` to exclude parked work before the 500-task cap. Portable
mode follows the task service's cursor pages and checks tags. My Work summary counts and items
also exclude backlog, done and cancelled tasks where that endpoint is enabled.

Account preferences accept an optional `timezone` IANA identifier alongside `taskCreationMode`.
Omitting timezone preserves its saved value. Date-only due dates remain floating calendar dates,
so changing timezone changes the meaning of Today without converting stored due dates.

During the pre-0025 rollout window, existing preferences still save and calendar views use UTC.
A request to save a non-UTC timezone returns `503 timezone_migration_pending` until the column
is available; retry after migration. Only the specific missing timezone column permits fallback;
other database failures remain errors. Numeric timezone offsets are rejected; named IANA zones
and runtime-supported named aliases are accepted. Calendar SQL orders by date, then scheduled wall time/zone when present, then stable task sequence
and key before applying the cap, so earliest overdue work is included first. The cap notice provides
project narrowing and search actions; it does not claim to show all matches.

Today and Upcoming use calendar buckets by default in both List and Board layouts. Explicit
Group by choices remain available and override the default buckets. Due-date facets and board
date labels use the user's preferred local calendar, matching the agenda. Board creation keeps
column defaults; Inbox capture still targets the private Personal project.

The planning detail editor captures the task version/revision when the first field is edited.
Refetches update untouched displayed fields but never silently rebase that draft. Save sends the
captured concurrency precondition. A 409 retains the draft and displays the latest saved planning
values after refresh. The user can discard the draft or explicitly prepare a retry against the
reviewed version; preparing a retry does not write. A further concurrent edit can conflict again.
Other inline task controls retain their existing behavior.
## Labels, saved filters and project customization

The session API exposes `GET/POST /api/labels` and `PATCH/DELETE /api/labels/:labelId`.
Create with `name`, `workspaceKey`, optional `slug`, `color`, and `personal` (default false).
Workspace labels require task management permission to modify. Personal labels are visible and
modifiable only by their owner within a workspace they belong to. Task create/patch accepts
`labelIds` or label slugs in `labels`; a supplied list replaces only caller-visible attachments.
Unknown, inaccessible or cross-workspace labels are rejected. Deletion removes attachments.

`GET/POST /api/saved-filters` and `PATCH/DELETE /api/saved-filters/:filterKey` are user-scoped.
Fields are `name`, `query`, optional `color`, `isFavorite`, and `sortOrder`. Queries support `&`, `|`,
`!`, parentheses, `p1`–`p4`, `today`, `tomorrow`, `overdue`, `no date`, `next 7 days`, `@label`,
`#project`, `status:value`, `assigned:me` (caller), `assigned:none` (no email), `assigned:agent`
(configured agent email), `assigned:human` (any other nonempty email), and `assigned:email`
(exact email). Email matching ignores case. Quote names containing operators. AND binds before OR.
Invalid syntax returns a character offset. Queries are bounded to 2048 characters and nesting depth 32.
Web matching and previews use the loaded task set (up to 500 tasks on the legacy route). Date
predicates default to UTC calendar dates.

Shared project create/patch accepts `color`, `icon`, and nullable `parentProjectKey`. Parents must
be accessible, unarchived shared projects in the same workspace; cycles are rejected. Favorite state
is per user via `POST /api/projects/:projectKey/favorite` with `{ "favorite": true }` (or false).
Managers archive or restore via `POST /api/projects/:projectKey/archive` with `{ "archived": true }`
(or false); `GET /api/projects/archived` lists accessible archived shared projects. Personal projects
cannot be customized or archived. Task data is retained when a project is archived.

The MCP agent API provides the same resources under `/api/agent/v1/`, enforcing credential read/write
scope and normal task permissions. MCP exposes label and saved-filter CRUD, `project_list`,
`project_update`, and `task_list.filterQuery`. Saved filters and favorites belong to the authenticated
principal; shared agent credentials share that principal's saved filters and favorites.

### MCP list, search and summary

All three tools are read-only. `task_list` and `task_search` accept a nonnegative integer `offset`
(default 0) and `limit` (1–100, default 50). They return `tasks`, page `count`, unique matching
`totalCount` before slicing, `hasMore` and `nextOffset`. Keep the other parameters fixed and pass
`nextOffset` as `offset` until it is null. Concurrent edits can move tasks between pages.

- `task_search` requires `query` and optionally takes `project`. It searches open, backlog and
  completed tasks, deduplicating by task key.
- `task_list` accepts `view` (`open` by default, `mine`, `backlog`, `completed` or `all`), `project`,
  `sprint`, `epic`, `issueType`, `assignee`, `status`, `excludeStatuses`, `labels`, `excludeLabels`,
  `savedFilter` and `filterQuery`. Sort with `default` (existing order), `updated_desc`,
  `updated_asc`, `priority` (highest first) or `due_date` (earliest first, undated last).
- `task_summary` accepts the list filters without `sort`, `offset` or `limit`. It returns only `total`
  and count maps `byStatus`, `byPriority`, `byAssignee`, `byProject` and `byLabel`. Each map keeps
  up to 50 groups in descending count order with ties by key. Missing priority counts as `none`.
  Assignees use lowercase email, then name, then `unassigned`. Projects use the displayed key.
  Each distinct lowercase label slug (or name if no slug) or tag counts once per task.

Filters combine with AND. `labels` requires every entry and `excludeLabels` rejects any match,
using case-insensitive slugs, names or tags (up to 50 entries per array). `excludeStatuses`
rejects any listed workflow status. `savedFilter` resolves a caller-visible key first, then
an exact name, through `GET /api/agent/v1/saved-filters`. Unavailable, missing, ambiguous or
invalid saved filters return a tool error. Any inline `filterQuery` also has to match.

For example, a caller can request counts for their active assignments with `task_summary`:

```json
{
  "view": "mine",
  "excludeStatuses": ["backlog", "done", "cancelled"],
  "excludeLabels": ["agent-context", "parking-lot", "waiting-hold"]
}
```

When enabled, the mobile API exposes the same archive, restore and bulk handlers below
`/api/mobile/v1/tasks`, with mobile authentication, idempotency and version preconditions.
MCP exposes `task_archive`, `task_restore` (canonical task key and version), and `task_bulk`
(the bulk request shape plus `idempotencyKey`). All require a write credential.

## Projects, sprints, backlogs and issue workflows

Shared projects support optional agile settings on `POST /api/projects`, `PATCH /api/projects/:projectKey`, and `PATCH /api/agent/v1/projects/:projectKey`:

- `issuePrefix`: 2–10 uppercase letters or digits starting with a letter, globally unique across projects. Setting a prefix on an existing project with zero issued keys backfills `issueKey` (`<PREFIX>-<n>`) for existing tasks in sequence order. Once `issueCounter > 0`, the prefix is locked (`409 issue_prefix_locked`). Moving a task to another project records its previous `issueKey` in `task_key_aliases` and assigns a new key if the destination project has a prefix.
- `defaultView`: `list`, `board`, `planning`, or `sprint`.
- `sprintsEnabled`: boolean. Personal projects cannot set `issuePrefix` or enable sprints. Disabling sprints while planned or active sprints exist returns `409 active_or_planned_sprints_exist`.

Sprint routes are exposed under `/api/projects/:projectKey/sprints` (session + CSRF) and `/api/agent/v1/projects/:projectKey/sprints` (agent auth + `Idempotency-Key` on writes; mobile API does not expose sprint routes):

- `GET .../sprints?state=planned,active,completed`: lists sprints with live top-level issue/point counts and completed velocity snapshots.
- `POST .../sprints`: creates a planned sprint when `sprintsEnabled` is true (`409 sprints_disabled` otherwise).
- `PATCH .../sprints/:sprintKey`: updates `name`, `goal`, `startDate`, `endDate`, or planned order (`beforeSprintKey`/`afterSprintKey`). Completed sprints return `409 sprint_completed`.
- `POST .../sprints/:sprintKey/start`: transitions `planned` to `active`. Requires both `startDate` and `endDate` (`startDate <= endDate`). At most one active sprint per project (`409 active_sprint_exists`).
- `POST .../sprints/:sprintKey/complete`: transitions `active` to `completed` atomically, records the completed/rolled-over velocity snapshot, and moves unfinished top-level issues (`status != 'done'`) to either `backlog` (`rolloverTarget: "backlog"`) or a planned sprint in the same project (`rolloverTarget: "sprint"`, `targetSprintKey`).
- `DELETE .../sprints/:sprintKey`: deletes a planned sprint and moves its issues back to the product backlog.

`GET /api/tasks` and `GET /api/agent/v1/tasks` also accept optional `sprint` (sprint key, `active`, or `none`/`backlog`), `epic` (epic key/issue key, or `none`), `issueType` (comma-separated), and `sort=backlog`. `POST /api/tasks/:taskKey/reorder` accepts `sprintKey` and `rankScope: "backlog"` (with optional `If-Match`) to rank issues independently of section ordering. `POST /api/tasks/bulk` supports `sprint`, `epic`, and `issueType` actions. Filter queries support `type:`, `sprint:`, `epic:`, and `points:` predicates. MCP exposes `sprint_list`, `sprint_create`, `sprint_update`, `sprint_start`, `sprint_complete`, and `sprint_delete` alongside agile fields on `task_list`, `task_create`, `task_update`, `task_reorder`, `task_bulk`, and `project_update`. Before migration 0034 is applied, legacy reads and writes continue normally while explicit sprint/agile writes or filters return `503 agile_migration_required`.

## Personal reminders and device registrations

Authenticated task readers can manage their own reminders through
`GET/POST /api/tasks/:taskKey/reminders` and
`PATCH/DELETE /api/tasks/:taskKey/reminders/:reminderKey`. These routes use the existing
session and CSRF boundary and recheck live task access. POST accepts either
`{"kind":"absolute","remindAt":"2026-12-01T15:00:00Z"}` or
`{"kind":"before_due","offsetMinutes":30}`. PATCH accepts either schedule, a
`{"snooze":"+15m"}` (`+1h` or `tomorrow`, meaning 24 hours), or `{"dismiss":true}`.
Before-due reminders follow the task's current due date; date-only deadlines mean midnight UTC.
A removed due date pauses a before-due reminder until a date is supplied again.

`GET /api/account/reminders/due` returns up to 100 due reminders owned by the current user,
including delivered reminders until dismissed. Revoked access and inactive users are filtered.
The shared minute scheduler claims each occurrence atomically before attempting email through
the existing deadline notification preferences, quotas and delivery pipeline. Delivery status
means available in the reminder inbox, even if email is disabled, skipped or fails. Claims use
at-most-once email semantics: a process crash after claim is not replayed. Snoozing creates a new
occurrence. The browser polls the due feed once per minute.

`GET/POST/DELETE /api/account/push-subscriptions` lists, registers or revokes the current user's
devices. POST accepts `channel`, `endpoint`, optional `deviceLabel`, and for `web_push` the
`keys` object containing base64url `p256dh` and `auth`. Web endpoints require HTTPS on the
standard port, a public DNS hostname, and no credentials or fragment. IP literals and local
host namespaces are refused. APNs endpoints are 64-character hexadecimal device tokens.
DELETE accepts `{"subscriptionKey":"..."}`. Listing omits endpoint tokens and keys.
Registration updates an existing active user/endpoint pair; a revoked endpoint may be registered
again. This slice stores registrations only: direct Web Push/APNs delivery and provisioning a
browser service worker or application server key are not enabled. The preferences control can
register an existing browser push subscription or revoke a stored device. No endpoint is fetched;
a future delivery implementation must also enforce DNS/address and redirect restrictions at send time.

## Optional portal approval integration

When the tenant enables `portalApproval`, a signed `POST /api/integrations/portal/approval-requests`
can include a `work_item` object. Both fields are required inside it.

| Field | Accepted value |
| --- | --- |
| `requester_email` | Email address of up to 320 characters, used to match a task participant |
| `description_lines` | Up to 40 strings of up to 500 characters each, placed after the summary and before the portal link |

The entire JSON body must fit within 16 KiB. The request must have `status: "approved"` or the
service returns 422 `work_item_requires_approved`. The task starts at `not_started`. The default
project and the tenant's `allowedProjectKeys` are the only permitted destinations. The service
requires an active editor or owner as assignee in the selected private shared project.

For work items, signed requests to `POST /api/integrations/portal/approval-requests/:approvalId/events`
record status changes as comments even when the sender supplies no note. They leave task progress
unchanged. Replaying the same event ID and payload does not add another comment. Omitting
`work_item` on creation keeps the original status mirroring behavior.
