# Changelog

## 1.23.1

- Refine the web workspace, in-browser demo, and documentation styling with unified neutral-slate surfaces, consistent spacing and radii, dark-mode semantic accents, and a tenant-neutral brand mark across the sidebar, mobile bar, and sign-in screens.
- Add a collapsible desktop sidebar rail, distinct selective-color view icons, connected nested project tree lines, active states and hover edit controls for labels and saved filters, and styled buttons across reminders, subtasks, attachments, sections, and bulk actions.
- Improve task view ergonomics with recessed pill view switchers, calmer Kanban cards at rest, flattened sprint backlog rows, 7-day calendar week navigation with status and priority indicators, a collapsible task-detail planning disclosure, and clearer analytics metric hierarchy.
- Update the transitive `ws` override to `8.23.4`.

## 1.23.0

- Use a new **Read tasks** API key to list your unfinished assignments with due dates, descriptions and links. Apply migration 0039. Existing keys retain their permissions.
- Subscribe to live assignment counts on self-hosted servers. A count-only key works without disclosing the names or contents of tasks.
- Sign in to the iPhone app with a local account when the operator enables native access. Review and approve the connection before returning to the app.
- Choose **Install on Mac** from your account menu to launch the Tasks web app in its own window.

## 1.22.0

- Build a standalone browser demo from the public source. The task interface and API run in the tab with fictional projects and a temporary SQLite database. Try four read-only MCP tools against the shared projects.
- MCP clients can discover the installation’s setup guide through `serverInfo.websiteUrl`. The integrated server links to `/docs/mcp`. Standalone deployments can supply their own HTTPS documentation link.
- Update setup instructions for personal MCP tokens and describe how to discover the tools available on each server.

## 1.21.1

- Add searchable guides at `/docs` for using Tasks and connecting agents. The API reference and `/docs/api.json` reflect the routes on each site. Read individual guides as Markdown or use `/llms.txt` and `/llms-full.txt`.
- Group List, Board and Calendar together, make task controls fit small screens and hide empty sidebar sections.
- Refresh API keys, MCP tokens, calendar subscriptions, webhooks and app sessions. Keep revocation available when MCP is off and hide the unusable form.
- Align MCP tokens, App sessions and Calendar & Webhooks with the other account menu actions and add their missing icons.

## 1.21.0

- Self-hosted SQLite installations can opt into username and password sign-in and open registration. A new account starts with a private Personal project and no shared project or administrator access.
- Create, expire and revoke personal API keys from the account menu. Read-only keys count active assignments, optionally through today in your time zone. Read-and-write keys can also add tasks to your Personal project.
- Apply migrations 0037 and 0038 before enabling the new features. Existing sign-in modes remain the defaults for their deployments.

## 1.20.1

- Ensure assigning roles or granting access to an active user who has not signed in yet also adds their tenant workspace membership so workspace-scoped notifications, pickers, and per-task participants recognize them immediately.
- Show each role's permission area badges (Tasks, Events, Platform, or All access) and a direct Manage roles link in the Admin → People drawer.

## 1.20.0

- Page through MCP task lists and search results with offsets and total counts. Sort lists by update time, priority or due date.
- Filter MCP lists and summaries by label, saved filter or inline query. Use `task_summary` for counts by status, priority, assignee, project and label.
- Use `assigned:agent` and `assigned:human` in filter queries to distinguish the configured agent from other assignees.
- The My Work summary now excludes backlog tasks. The Needs Me quick filter also hides tasks labeled `agent-context`, `parking-lot` or `waiting-hold` and keeps the current project, search and filters.

## 1.19.0

- Add the optional `placements` module for shared tasks on multiple projects within one workspace. Each project has its own section and manual order. Members share the task, comments, files and completion state.
- Manage visible projects in task details, the HTTP API and the `task_placement` MCP tool. Apply migration 0036 before opting in.

## 1.18.0

- Grant configured ministry recipients per-task participant access on staged Portal promotion work upserts (preserving manual removals across revisions) and route deduplicated promotion alerts and email notifications without requiring private project membership.
- Polish Event detail printing to include the event owner, multi-day date range, saved overview, original request, and workflow details from any active tab, with a standalone fallback link when embedded printing is blocked.

## 1.17.0

- Portal approvals can create a work item after approval. It starts at `not_started`, includes the submitted details and adds an eligible requester as a participant. Later approval events appear as comments and leave task progress unchanged.
- Requests without `work_item` continue to mirror approval status.

## 1.16.0

- Share one task in a shared project with eligible workspace members. Participants can open the task, read its history, comment, exchange mentions and follow comments without gaining project access.
- Manage participants from task details and record changes in task activity.
- Automatically add eligible requesters only on new design requests, without sending an invitation. Moving a task to another project revokes its participant grants.

## 1.15.2

- Show the task list cap notice only for the legacy task route, whose list stops at 500 rows. Portable lists load every page and no longer claim tasks were omitted.
- Restyle the cap notice as a compact status row with project and search narrowing.

## 1.15.1

- Carry forward the portable task workflows from 1.15.0 after its source release was interrupted.
- Give the multi-request D1 search test the same timeout as related integration scenarios.

## 1.15.0

- Follow all portable task and directory pages and show tags, task relationships and field history.
- Add an optional sprint directory, sprint filters and permission-aware membership editing for portable tasks.
- Support creating child tasks and posting a resolution before returning assigned work to a configured agent.

## 1.14.2

- Fix native app sign-in rejecting the "Connect app" consent with `csrf_rejected`: the consent page now uses `Referrer-Policy: same-origin`, so browsers send its real `Origin` instead of `null` on the form POST. Native API responses keep `no-referrer`.

## 1.14.1

- Add a Print button and dedicated `@media print` stylesheet to the Event workspace detail view so submitted event requests print cleanly in standalone and embedded views.
- Add optional tenant-configurable `events.intakeNotifyEmailsByMinistry` routing so active workspace members with event access can be notified when a new event request is submitted for a matching ministry.
- Add opt-in staged portal event work intake (`/api/integrations/portal/event-work`) for atomic work-intent delivery.

## 1.13.8

- Contain hidden checkbox and file inputs inside `.switch` and `.event-file-picker` labels and clip shell overflow so toggling event registration controls never shifts the viewport off-screen.
- Pin the Python MCP runtime's Debian Trixie glibc packages (`libc6`, `libc-bin`) to `2.41-12+deb13u6` (`DSA-6693-1` / `CVE-2026-136270`).

## 1.13.7

- Add opt-in Portal approval request ingestion (`/api/integrations/portal/approval-requests`) and idempotent status/comment event mirroring authenticated with a domain-separated HMAC derived from `TASKS_GATEWAY_ASSERTION_SECRET`.

## 1.13.6

- Style the embedded sign-in handoff and refusal pages with the tenant palette, following light and dark mode, so an embedding portal never shows an unstyled page.
- Accept optional, bounded display-name claims in embed grants: new staff admitted through an embedding portal get their names, and names fill in only where none are recorded.

## 1.13.3

- Count external MCP requests once across internal API dispatch so rate-observation data is accurate. Direct agent API requests continue to authenticate and count.

## 1.13.2

- Patch the shared WebSocket dependency and Alpine BusyBox runtime packages.
- Add opt-in native client discovery and PKCE sessions, with owner-managed session revocation.
- Add self-service personal MCP tokens with owner permissions, revocation, and credential audit context.
- Preserve supported native credential migration histories with additive session identifiers.
- Add Inbox, Today, and Upcoming views with date-only planning and user-local date handling.
- Add real-time workspace updates, board views, client grouping, and safe Markdown task content.
- Add global Quick Add with keyboard capture, natural date/priority/effort parsing, and project/assignee completion.
- Improve task-list ergonomics, mobile navigation, and responsive task capture.
- Produce a neutral self-hosted runtime with exact-digest image scans and non-root OCI smoke evidence.

## 1.13.1

- Patch cross-spawn command argument handling in shared build dependencies.
- Continuously scan central container image outputs and retain vulnerability evidence.

## 1.13.0

- Standardize the tenant build base on Terraform 1.17.2 and remove the OpenTofu binary.
- Reject legacy CLI selection; dual-engine rehearsals use immutable 1.12.1 tooling.

## 1.12.1

- Ship Terraform 1.17.2 alongside OpenTofu 1.12.1 for a staged provider-address migration.
- Add reusable local-state rehearsal and guarded state migration tooling.

## 1.12.0

- Add an "All tasks" view below Completed that lists tasks of every status with the same
  access rules, ordering and 500-result cap as the other views.
- Replace the People filters' native dropdowns with the application's standard dropdown
  menus, matching every other filter and keeping the same status and role semantics. Each
  menu button's accessible name includes its current value.

## 1.11.0

- Bound preferences dialog height and scrolling in desktop and mobile browsers.
- Add per-category email frequencies, personal limits and an atomic deployment email cap.
  Expired immediate or scheduled attempts are terminal; no email backlog or retries.
- Persist browser sessions with seven-day idle and 30-day absolute expiry and revocation.
  Existing Google/session-cookie users must sign in again after upgrade.
- Update vulnerable JavaScript and Python dependencies and enforce shared session key validation.
- Provide a tested SQLite down-migration to the 1.10.0 schema; see docs/SQLITE_ROLLBACK.md.

## 1.10.0

- Add optional design-request ingestion and stable task links.
