import type { TaskComment, TaskPrincipal, TaskRecord } from '../../../shared/task-domain';
import { tenantProfile } from '../../../shared/tenant-profile';
import { api, request } from './client';
import type { Bootstrap } from './types';

const base = '/api/task-service/v1';
const agent: typeof tenantProfile.agent & {
  handoff?: { ownerTags: readonly string[]; resolutionPrefix: string };
} = tenantProfile.agent;
const ownerTags = new Set(agent.handoff?.ownerTags);
const prefix = agent.handoff?.resolutionPrefix ?? '';
const taskPath = (key: string) => `${base}/tasks/${encodeURIComponent(key)}`;

export function handoffUser(session?: Bootstrap) {
  if (
    !prefix.trim() ||
    !session?.user ||
    session.impersonation ||
    !session.permissions.includes('tasks.manage') ||
    !session.permissions.includes('tasks.comment')
  )
    return null;
  const email = session.user.email?.toLowerCase();
  return email && email !== agent.email.toLowerCase() ? email : null;
}

function validReference(value?: string | null): value is string {
  return !!value && value.length <= 512 && value.trim() === value;
}

async function findAgent(signal?: AbortSignal) {
  // The general assignee picker drops principal kinds and indexes by email.
  // Reject ambiguous addresses, even if the other match is human.
  const params = new URLSearchParams({ email: agent.email, limit: '2' });
  const page = await request<{
    principals: TaskPrincipal[];
    total?: number;
    nextCursor?: string | null;
  }>(`${base}/principals?${params}`, { signal: signal ?? null });
  const [target] = page.principals;
  if (
    page.principals.length !== 1 ||
    (page.total !== undefined && page.total !== 1) ||
    page.nextCursor != null ||
    target?.kind !== 'agent' ||
    target.email?.toLowerCase() !== agent.email.toLowerCase() ||
    !validReference(target.reference)
  )
    return null;
  return target.reference;
}

type Detail = {
  task: TaskRecord;
  access: { canEdit: boolean; canComment: boolean };
  comments: { comment: TaskComment }[];
};

export async function readHandoff(key: string, email: string, signal?: AbortSignal) {
  if (
    !prefix.trim() ||
    !navigator.onLine ||
    !agent.enabled ||
    tenantProfile.tasks.apiMode !== 'portable'
  )
    return null;
  const { task, access, comments } = await request<Detail>(`${taskPath(key)}?comments=true`, {
    signal: signal ?? null,
  });
  const owner = task.assignee;
  if (
    !access.canEdit ||
    !access.canComment ||
    !validReference(task.revision) ||
    task.archivedAt !== null ||
    task.completedAt !== null ||
    !['open', 'in_progress', 'blocked', 'review', 'not_started'].includes(task.status) ||
    owner?.kind !== 'human' ||
    !validReference(owner.reference) ||
    owner.email?.toLowerCase() !== email ||
    !Array.isArray(comments)
  )
    return null;

  // Keep server order for equal timestamps. A saved resolution can be resumed
  // even after a reload, including when it answered the only open question.
  const entries = comments
    .map(({ comment }) => comment)
    .filter((row) => !row.deletedAt)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const last = entries.at(-1);
  const saved =
    last?.author?.reference === owner.reference &&
    last.author.kind === 'human' &&
    last.body.startsWith(prefix) &&
    last.body.slice(prefix.length).trim()
      ? entries.pop()
      : undefined;
  const ask = entries.at(-1);
  if (
    task.status !== 'blocked' &&
    !task.tags?.some((tag) => ownerTags.has(tag)) &&
    !(
      ask?.body.includes('?') &&
      ask.author?.reference !== owner.reference &&
      ask.author?.email?.toLowerCase() !== email
    )
  )
    return null;
  const target = await findAgent(signal);
  if (!target || target === owner.reference) return null;
  const native = task.reference.native;
  const version = JSON.stringify([
    native,
    task.revision,
    task.status,
    owner.reference,
    email,
    target,
    ask?.reference,
    ask?.revision,
    ask?.createdAt,
    ask?.body,
    ask?.author?.reference,
  ]);
  return {
    key,
    native,
    email,
    target,
    version,
    revision: task.revision,
    status: task.status,
    saved,
  };
}

export type Handoff = NonNullable<Awaited<ReturnType<typeof readHandoff>>>;

// Keep retries, including a lost response or another tab, on the same receipt.
// Derive a stable key without persisting drafts or putting text in headers.
async function receipt(parts: unknown[]) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return `handoff-${Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('')}`;
}

async function verify(observed: Handoff) {
  const [current, session, support] = await Promise.all([
    readHandoff(observed.key, observed.email),
    api.bootstrap(),
    api.portableCapabilities(),
  ]);
  if (
    !navigator.onLine ||
    !current ||
    current.version !== observed.version ||
    handoffUser(session) !== observed.email ||
    support.mutations?.update !== true ||
    support.mutations.comment !== true
  )
    throw new Error('Review the latest task and permissions before trying again.');
  return current;
}

export async function submitHandoff(observed: Handoff, note: string, onPosted?: () => void) {
  const body = observed.saved?.body ?? prefix + note.trim();
  if (!observed.saved && (!note.trim() || note.length > 20_000))
    throw new Error('Enter a resolution.');
  const path = taskPath(observed.native);
  let current = await verify(observed);
  let saved = observed.saved;
  if (!saved) {
    if (current.saved) throw new Error('Review the resolution already posted.');
    // POST has no conditional revision support. Re-read before PATCH and
    // never silently adopt a different revision or intervening question.
    const response = await request<{ value: { comment: TaskComment } }>(`${path}/comments`, {
      method: 'POST',
      headers: { 'Idempotency-Key': await receipt(['comment', observed.version, body]) },
      body: JSON.stringify({ body }),
    });
    saved = response.value.comment;
    if (!saved || saved.body !== body) throw new Error('Check comments before retrying.');
    onPosted?.();
    current = await verify(observed);
  }
  if (
    !current.saved ||
    current.saved.body !== body ||
    current.saved.reference !== saved.reference ||
    current.saved.revision !== saved.revision
  )
    throw new Error('Review the latest resolution before assigning.');
  const response = await request<{ value: { task: TaskRecord } }>(path, {
    method: 'PATCH',
    headers: {
      'Idempotency-Key': await receipt([
        'assign',
        observed.version,
        saved.reference,
        saved.revision,
        body,
      ]),
      'X-Task-Revision': observed.revision,
    },
    body: JSON.stringify({ assignee: observed.target }),
  });
  const result = response.value.task;
  if (
    result.reference.native !== observed.native ||
    result.assignee?.reference !== observed.target ||
    result.status !== observed.status
  )
    throw new Error('Could not verify reassignment.');
}
