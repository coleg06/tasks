import { tenantProfile } from '../shared/tenant-profile';
import type { Endpoint } from './guide-api';

export type Guide = {
  slug: string;
  group: 'Using Tasks' | 'API and agents';
  title: string;
  intro: string;
  sections: { heading: string; text: string; example?: string; endpoints?: Endpoint[] }[];
};

// Plain text is shared by the HTML pages, search and the agent-readable editions.
const portable = tenantProfile.tasks.apiMode === 'portable';
export const guides: Guide[] = [
  {
    slug: 'start',
    group: 'Using Tasks',
    title: 'Getting started',
    intro: 'Create a task, find it again and decide what needs your attention today.',
    sections: [
      {
        heading: 'Sign in to your workspace',
        text: 'Use the sign-in option on your Tasks site. If you see Create an account, you can register with a username and password. Choose at least 15 characters for your password and save it somewhere safe. Local accounts have no email password reset.',
      },
      {
        heading: 'Sign in on iPhone',
        text: 'Add your workspace web address in the Tasks app and choose Sign in. On sites with local sign-in, use your existing username and password or create an account if registration is open. Check the account shown and choose Connect app. No desktop sign-in is needed. If native access is unavailable, ask the site administrator to enable it or open the workspace in the in-app browser.',
      },
      {
        heading: 'Install on Mac',
        text: 'Open your workspace in a browser on your Mac. Choose Install on Mac in the account menu to open Tasks from your Dock in its own window. In Safari on macOS Sonoma or later, you can also use File → Add to Dock.',
      },
      {
        heading: 'Make your first task',
        text: portable
          ? 'Choose New task or press C in the task list. Enter a short title, choose a project you can edit and assign the task to yourself. Set the due date to today, then save.'
          : 'Choose New task or press C in the task list. Enter a short title such as “Review the draft”. Choose Personal to keep it private, set the due date to today and save. Personal tasks are assigned to you automatically.',
      },
      {
        heading: 'Find it and finish it',
        text: 'Open Today in the sidebar. Select the task to see its details, change the due date or add a comment. Mark the task complete when you finish. You can find finished work again in Completed.',
      },
      {
        heading: 'Open account settings',
        text: 'Select your name at the bottom of the sidebar to open the account menu. The available actions depend on your permissions and the features enabled on this site. Documentation opens this guide in a separate tab.',
      },
    ],
  },
  {
    slug: 'views',
    group: 'Using Tasks',
    title: 'Views and search',
    intro: 'Choose a view to narrow the list, then search within it or switch projects.',
    sections: [
      {
        heading: 'Plan the next seven days',
        text: 'Today shows work due today or earlier. Upcoming covers today and the next six days. A task due today can appear in both. Tasks without dates stay out of these two views.',
      },
      {
        heading: 'Focus on your assignments',
        text: 'My Tasks shows work assigned to you. Needs Me narrows active assignments further and hides tasks labeled agent-context, parking-lot or waiting-hold. Clear the search and project filters if an expected task is missing.',
      },
      {
        heading: 'Recover a missing task',
        text: portable
          ? 'Start with All tasks and clear filters. All Open Tasks limits results to unfinished work. Check Completed for a task you finished.'
          : 'Inbox holds unfinished tasks in your Personal project. Backlog includes tasks that have not started. Active shows in-progress and blocked work. Switch to All tasks and clear filters to search across statuses.',
      },
      {
        heading: 'Move around with the keyboard',
        text: 'With focus outside a text field, press / to search the list. Use J and K to move between tasks and Enter to open one. Escape closes the sheet. Press ? to see the available shortcuts.',
      },
    ],
  },
  {
    slug: 'projects',
    group: 'Using Tasks',
    title: 'Projects and teamwork',
    intro: 'Give teammates enough context to pick up work while keeping private notes separate.',
    sections: [
      {
        heading: 'Choose who can see the work',
        text: portable
          ? 'Select a project from the sidebar to see its tasks. Check the intended audience before adding details to a shared project. Your workspace controls project membership and editing rights.'
          : 'Keep private work in Personal. Choose a shared project when teammates need access. Assignment tells someone who is responsible, while project access controls who can see the work. Check project membership before sharing sensitive details.',
      },
      {
        heading: 'Hand off a task',
        text: 'Open the task, set an assignee and a due date, and describe what a finished result looks like. Use comments for progress and decisions. If you cannot edit a field, ask the project owner about your access.',
      },
      {
        heading: 'Keep the list useful',
        text: 'Use a short, action-oriented title. Put background in the description. When a task is blocked, record what you need and who can unblock it. Update its status when work resumes.',
      },
    ],
  },
  {
    slug: 'integrations',
    group: 'Using Tasks',
    title: 'Calendar and webhooks',
    intro: 'Display tasks in a calendar or send task events to a service you manage.',
    sections: [
      {
        heading: 'Use the built-in calendar',
        text: 'Choose Calendar next to List and Board to see a week of tasks by due date. Use the date picker to change the first day. This view works without a calendar subscription.',
      },
      {
        heading: 'Subscribe to a calendar',
        text: 'Open Calendar & Webhooks from the account menu. Choose Assigned to me or All accessible. Decide whether to include completed tasks, then select Generate webcal URL. Copy the private link immediately and use your calendar app’s subscription option.',
      },
      {
        heading: 'Stop a subscription',
        text: 'Choose Revoke for that feed and remove the subscription in your calendar app. Keep the URL private because anyone with the link may be able to read the feed.',
      },
      {
        heading: 'Add a webhook',
        text: 'Under Outbound webhooks, enter a name and a public HTTPS destination. Choose Add webhook and save its signing secret immediately. Use the secret to verify deliveries. You can configure up to five destinations. Check the latest delivery status before enabling a new workflow.',
      },
    ],
  },
  {
    slug: 'concepts',
    group: 'Using Tasks',
    title: 'How Tasks works',
    intro: 'Each Tasks site has its own sign-in, projects, permissions and enabled connections.',
    sections: [
      {
        heading: 'From a view to a task',
        text: 'A view selects a set of tasks. A project narrows where you are looking. Search and filters narrow it further. List, Board and Calendar display the same work in different ways. Calendar needs a due date to place a task on a day.',
      },
      {
        heading: 'Status and priority',
        text: `Status tracks progress. The task workflow on this site uses ${tenantProfile.tasks.workflow.join(', ')}. Priority is a separate field. The available priorities are ${tenantProfile.tasks.priorities.join(', ')}. Integrations should check current capabilities before writing either field.`,
      },
      {
        heading: 'Identity and permissions',
        text: 'The site checks who you are and which tasks you can access. An integration runs within the permissions granted to its identity. A read-only connection further limits what it can do. Signing in to one installation does not grant access to another.',
      },
      {
        heading: 'Changes and revisions',
        text: 'Read the current task before an edit. A revision lets the service detect competing changes. An idempotency key lets it recognize a repeated request. When another person edits the same task, review their changes before trying again.',
      },
    ],
  },
  {
    slug: 'service',
    group: 'API and agents',
    title: 'Task service API',
    intro:
      'Use the versioned task service for workspace integrations. Read capabilities first, then choose the operations your account can use.',
    sections: [
      {
        heading: 'Check access and capabilities',
        text: 'Use your deployment’s approved workspace sign-in or identity integration. Reading requires tasks.view. Personal API keys and MCP tokens belong to their own endpoints. Check apiVersion, capabilities and mutations in the response. The create, update and comment flags describe backend support. Your account still needs permission for each action.',
        example: 'GET /api/task-service/v1/capabilities',
      },
      {
        heading: 'List your assignments',
        text: 'Use assignee=me to select your own tasks. Set limit from 1 to 200 (default 100). Read the tasks array and follow nextCursor when present. Send it unchanged as the URL-encoded cursor parameter with the same filters. The total field is optional.',
        example: 'GET /api/task-service/v1/tasks?assignee=me&limit=25',
      },
      {
        heading: 'Filter a list',
        text: 'Use search for up to 256 characters of text. status, priority and tag take comma-separated values. Use priority=none for unprioritized work, assignee=unassigned for tasks without an owner and parent=none for top-level tasks. project accepts a project reference. includeArchived accepts true or false. Check capabilities for the supported vocabulary.',
        example: 'GET /api/task-service/v1/tasks?search=review&parent=none&limit=20',
      },
      {
        heading: 'Read one task',
        text: 'Replace :reference with a percent-encoded task reference. Ask for comments and history when available. Keep references, revisions and cursors exactly as returned. Use the task’s current revision before editing.',
        example: 'GET /api/task-service/v1/tasks/:reference?comments=true&history=true',
      },
      {
        heading: 'Look up people and projects',
        text: 'Where the directory is enabled, use /principals, /projects and /sprints under /api/task-service/v1. Follow nextCursor as you would for a task list. HTTP 405 directory_unsupported means that directory is unavailable here.',
      },
      {
        heading: 'Create or edit a task',
        text: 'If mutations.create is true, POST /api/task-service/v1/tasks with title, description, status and priority. Use supported status and priority values. If mutations.update is true, PATCH the task path with the changed fields and X-Task-Revision. Both require tasks.manage and an Idempotency-Key of 1–128 characters. Use a fresh key for each change, and the same key and body for an identical retry. Browser writes also require the normal same-origin CSRF protection.',
        example:
          'PATCH /api/task-service/v1/tasks/:reference\nContent-Type: application/json\nIdempotency-Key: review-title-01\nX-Task-Revision: CURRENT_REVISION\n\n{"title":"Review the revised draft"}',
      },
      {
        heading: 'Add a comment',
        text: 'Check mutations.comment and tasks.comment. Send a nonempty body up to 32,000 characters. A new comment returns 201. A replay returns 200.',
        example:
          'POST /api/task-service/v1/tasks/:reference/comments\nContent-Type: application/json\nIdempotency-Key: review-note-01\n\n{"body":"The revised draft is ready."}',
      },
      {
        heading: 'Handle errors',
        text: 'For 400, check field names and supported values. For 401 or 403, check the identity and permission. A 404 may mean the task is outside your access. A 405 means this operation is unavailable. On 409 revision_conflict, read the task again before reconciling changes. On 428, supply the missing idempotency key or revision.',
      },
    ],
  },
  {
    slug: 'api',
    group: 'API and agents',
    title: 'Personal API',
    intro: 'Show a task list or live count on a dashboard, or add a private task from a shortcut.',
    sections: [
      {
        heading: 'Create a key',
        text: 'Open your account menu and choose API keys. Give each integration its own key. Choose Count only for a badge, Read tasks for a dashboard with titles and descriptions, or Count and create for quick capture. Set an expiry of 1 to 365 days and choose Create key. Save it immediately in the app’s credential store. Keep it out of URLs and shared browser code. Never give a widget your workspace password.',
      },
      {
        heading: 'Count your tasks',
        text: 'Send the Authorization header on every request. Replace the placeholder in your client with the saved key. The response contains a count of your visible unfinished assignments, including those without due dates. Archived, completed and cancelled work is excluded.',
        example:
          'GET /api/personal/v1/tasks/count\nAuthorization: Bearer YOUR_KEY\n\n200 OK\n{"count":7}',
      },
      {
        heading: 'Count due and overdue tasks',
        text: 'Add due=through_today to include only assignments with a due date on or before today in your saved time zone. The Today view can also show work assigned to other people. No other query parameters are accepted.',
        example:
          'GET /api/personal/v1/tasks/count?due=through_today\nAuthorization: Bearer YOUR_KEY\n\n200 OK\n{"count":3}',
      },
      {
        heading: 'List your assignments',
        text: 'Create a new Read tasks key. Other keys cannot read task contents. The list uses the same visibility and optional due=through_today filter as the count. It sorts by due date, undated last, then by priority. The total count includes all matches. Choose a limit from 1 to 200 (default 50). For each next page, send offset equal to nextOffset until it is null. A Read tasks key cannot change tasks.',
        example:
          'GET /api/personal/v1/tasks?limit=50&offset=0\nAuthorization: Bearer YOUR_KEY\n\n200 OK\n{"count":1,"tasks":[{"key":"T-1","title":"Review the draft","description":"","status":"not_started","priority":"high","dueDate":null,"url":"https://tasks.example.org/?task=T-1&view=open"}],"nextOffset":null}',
      },
      {
        heading: 'Stream a live count',
        text: 'If the API reference lists the stream, use a Count only key in a client that supports authorization headers and server-sent events. A single connection can feed several widgets. Each count event replaces the previous count. The stream sends no task details. Reconnect with backoff after disconnects. Fall back to polling the count if streaming is unavailable. The same optional due filter works here.',
        example:
          'GET /api/personal/v1/tasks/count/stream\nAuthorization: Bearer YOUR_KEY\nAccept: text/event-stream\n\nevent: count\ndata: {"count":7}',
      },
      {
        heading: 'Create a private task',
        text: 'Use a Count and create key. Send a title of 1–240 characters. Optional fields are description, priority and dueDate (YYYY-MM-DD). The task goes to your Personal project and is assigned to you. A successful request returns HTTP 201 and the task key.',
        example:
          'POST /api/personal/v1/tasks\nAuthorization: Bearer YOUR_KEY\nContent-Type: application/json\nIdempotency-Key: example-review-01\n\n{"title":"Review the draft","dueDate":"2027-01-15"}',
      },
      {
        heading: 'Retry safely',
        text: 'Use a unique Idempotency-Key for each new task. The optional key accepts 8–128 letters, digits, dots, underscores, colons or hyphens. For a retry, reuse the key with the identical request body. A replay returns the original result. A changed request using the same key can return 409.',
      },
      {
        heading: 'Resolve an error',
        text: 'For 400, check the filter, JSON fields and date. For 401, check the site, key and expiry. For 403, check the key’s access and your project permissions. If a key is exposed, revoke it in API keys and create a replacement.',
      },
    ],
  },
  {
    slug: 'mcp',
    group: 'API and agents',
    title: 'MCP setup',
    intro: 'Connect an AI client to Tasks with a personal Model Context Protocol (MCP) token.',
    sections: [
      {
        heading: 'Choose access for the client',
        text: 'Open your account menu and choose MCP tokens. Name the client, keep Read only for search and summaries, or choose Read and write for edits. Set an expiry of 1 to 365 days and choose Create token. Save it in the client’s credential store. The full token is shown once.',
      },
      {
        heading: 'Set the server address',
        text: 'Choose Streamable HTTP in your client. Use the complete HTTPS address shown under How to connect, ending in /mcp. Set the Authorization header with the MCP token issued by this site. A personal API key is a separate credential.',
        example: 'POST /mcp\nAuthorization: Bearer YOUR_TOKEN',
      },
      {
        heading: 'Use the agent HTTP API',
        text: 'Where enabled, /api/agent/v1 uses the MCP identity and may require a configured gateway. Use a read-only connection for lists and searches. To edit a task, first read its current version. PATCH requires read and write access, an Idempotency-Key and the quoted version in If-Match. The task service uses a different revision header.',
        example: 'GET /api/agent/v1/tasks?view=mine\nAuthorization: Bearer YOUR_TOKEN',
      },
      {
        heading: 'Check the connection',
        text: 'Ask the client to list its available tools and summarize your tasks. The token acts with your current permissions, including access to personal tasks. Only connect a client you trust. If issuance is unavailable, ask the site administrator about enabling MCP.',
      },
      {
        heading: 'Disconnect a client',
        text: 'Choose Revoke next to its name. The next request will be denied. Existing tokens can still be revoked when MCP is disabled. Remove the saved credential from the client too.',
      },
    ],
  },
  {
    slug: 'agents',
    group: 'API and agents',
    title: 'Agent workflows',
    intro:
      'Pick the smallest interface that can do the job and verify the result before reporting success.',
    sections: [
      {
        heading: 'Discover this site',
        text: 'Read /docs/api.json for the release version, supported interfaces, credential types and endpoint paths. For workspace integrations, read /api/task-service/v1/capabilities with an authorized identity. Prefer a read-only operation until you have confirmed the account, project and requested change.',
        example: 'GET /docs/api.json',
      },
      {
        heading: 'Choose an interface',
        text: 'Use the task service API for workspace queries and supported edits. For a task counter or quick capture, use the personal API where available. The tool examples below need an enabled MCP connection. Check which tools the connected server exposes. Keep credentials in the client and out of prompts, task text and logs.',
      },
      {
        heading: 'Find the right task with MCP',
        text: 'Use task_search with a short query or task_list with filters. Follow nextOffset while hasMore is true. Use task_summary for grouped counts. Read task_get before modifying a task to confirm the project, owner, current version and comments.',
        example: 'task_search\n{"query":"Review the draft"}',
      },
      {
        heading: 'Make one change at a time with MCP',
        text: 'Check for an existing task before task_create. Use the current version for task_update and a fresh idempotencyKey for each mutation. Reuse that key only for an identical retry. On a version conflict, read the task again and reconcile the intervening edits. Verify the saved result with task_get.',
      },
      {
        heading: 'Read this guide as text',
        text: 'Fetch /llms.txt for the page index or /llms-full.txt for every guide in one request. Each article is also available as Markdown by adding .md to its page path. All API paths are relative to this Tasks site.',
      },
    ],
  },
];
