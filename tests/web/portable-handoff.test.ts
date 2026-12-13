// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { handoffUser, readHandoff, submitHandoff } from '../../web/src/api/portable-handoff';
import type { Bootstrap } from '../../web/src/api/types';
import { PortableHandoff } from '../../web/src/tasks/PortableHandoff';

vi.mock('../../shared/tenant-profile', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../shared/tenant-profile')>();
  return {
    ...original,
    tenantProfile: {
      ...original.tenantProfile,
      tasks: { ...original.tenantProfile.tasks, apiMode: 'portable' },
      agent: {
        enabled: true,
        email: 'assistant@example.test',
        name: 'Assistant',
        handoff: { ownerTags: ['awaiting:owner'], resolutionPrefix: '[Resolution] ' },
      },
    },
  };
});

const owner = { kind: 'human', reference: 'owner-id', email: 'alex@example.test', name: 'Alex' };
const agent = {
  kind: 'agent',
  reference: 'bot-id',
  email: 'ASSISTANT@example.test',
  name: 'Assistant',
};
const key = 'task:one';
const rootPath = '/api/task-service/v1';
const path = `${rootPath}/tasks/task%3Aone`;
const access = { canEdit: true, canComment: true };
const question = {
  author: agent,
  reference: 'ask',
  revision: 'q',
  body: 'Approved?',
  createdAt: '2026-01-01T00:00:00Z',
};
const note = 'Approved';
const read = () => readHandoff(key, owner.email);
async function observe() {
  const observed = await read();
  if (!observed) throw new Error('Expected an eligible handoff');
  return observed;
}

function service() {
  const state = {
    task: {
      reference: { native: key, display: 'Task One' },
      revision: 'opaque:observed',
      status: 'blocked',
      assignee: owner,
      completedAt: null,
      archivedAt: null as string | null,
      tags: [] as string[],
    },
    session: { user: owner, permissions: ['tasks.manage', 'tasks.comment'] },
    support: { mutations: { update: true, comment: true } },
    directory: { principals: [agent], total: 1, nextCursor: null as string | null },
    comments: [{ comment: question }],
    writes: [] as {
      path: string;
      method: string;
      headers: Headers;
      body: Record<string, string>;
    }[],
    failComment: false,
    failPatch: false,
    loseCommentResponse: false,
    afterPost: () => {},
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const { pathname, searchParams } = new URL(url, 'https://example.test');
    if (pathname === '/api/bootstrap') return Response.json(state.session);
    if (pathname === `${rootPath}/capabilities`) return Response.json(state.support);
    if (pathname === `${rootPath}/principals`) {
      expect(searchParams.get('email')).toBe('assistant@example.test');
      return Response.json(state.directory);
    }
    if (pathname === path && !init.method)
      return Response.json({
        task: state.task,
        access,
        comments: state.comments.map((row) => ({ ...row, access: { canDelete: false } })),
      });
    const body = JSON.parse(String(init.body));
    state.writes.push({
      path: pathname,
      method: String(init.method),
      headers: new Headers(init.headers),
      body,
    });
    if (pathname === `${path}/comments` && init.method === 'POST') {
      if (state.failComment) return Response.json({}, { status: 503 });
      const comment = {
        author: owner,
        reference: 'resolution',
        revision: 'v1',
        body: body.body,
        createdAt: '2026-01-02T00:00:00Z',
      };
      state.comments.push({ comment });
      state.afterPost();
      if (state.loseCommentResponse) throw new TypeError('Disconnected');
      return Response.json({ outcome: 'created', value: { comment } }, { status: 201 });
    }
    if (pathname === path && init.method === 'PATCH') {
      if (state.failPatch) return Response.json({ error: 'revision_conflict' }, { status: 409 });
      state.task.assignee = agent;
      return Response.json({ outcome: 'updated', value: { task: state.task } });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  return state;
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(() => vi.unstubAllGlobals());

it('requires the signed-in account, both grants and a non-impersonated session', () => {
  const { session } = service();
  const signedIn = session as unknown as Bootstrap;
  expect(handoffUser(signedIn)).toBe(owner.email);
  expect(handoffUser({ ...signedIn, user: null })).toBeNull();
  expect(handoffUser({ ...signedIn, permissions: ['tasks.manage'] })).toBeNull();
  expect(handoffUser({ ...signedIn, permissions: ['tasks.comment'] })).toBeNull();
  expect(
    handoffUser({
      ...signedIn,
      impersonation: { actor: owner as unknown as NonNullable<Bootstrap['user']> },
    }),
  ).toBeNull();
});

it('requires the human assignee and a live blocked, owner-tagged or unanswered task', async () => {
  const state = service();
  state.task.status = 'open';
  await observe();
  state.comments.unshift({
    comment: { ...question, body: 'No action', createdAt: '2026-01-03T00:00:00Z' },
  });
  expect(await read()).toBeNull();
  state.comments = [{ comment: { ...question, author: owner } }];
  expect(await read()).toBeNull();
  state.task.tags = ['awaiting:owner'];
  await observe();
  state.task.status = 'done';
  expect(await read()).toBeNull();
  state.task.status = 'blocked';
  state.task.archivedAt = '2026-01-03';
  expect(await read()).toBeNull();
  state.task.archivedAt = null;
  expect(await readHandoff(key, 'other@example.test')).toBeNull();
  state.task.assignee = { ...owner, kind: 'agent' };
  expect(await read()).toBeNull();
});

it('fails closed on ambiguous, incomplete, wrong-kind or inexact agent matches', async () => {
  const state = service();
  for (const directory of [
    { principals: [] },
    { principals: [agent, { ...agent, reference: 'other' }] },
    { principals: [{ ...agent, kind: 'human' }] },
    { principals: [{ ...agent, email: 'other@example.test' }] },
    { total: 2 },
    { nextCursor: 'more' },
  ]) {
    state.directory = { principals: [agent], total: 1, nextCursor: null, ...directory };
    expect(await read()).toBeNull();
  }
  expect(state.writes).toEqual([]);
});

it('rejects blank notes, stale drafts, a changed question or agent and revoked permissions before POST', async () => {
  const state = service();
  const observed = await observe();
  await expect(submitHandoff(observed, '  ')).rejects.toThrow();
  for (const alter of [
    () => {
      state.task.revision = 'changed';
    },
    () => {
      state.comments = [{ comment: { ...question, body: 'Different?' } }];
    },
    () => {
      state.directory.principals = [{ ...agent, reference: 'other' }];
    },
    () => {
      state.session.user = { ...owner, email: 'other@example.test' };
    },
    () => {
      state.session.permissions = ['tasks.comment'];
    },
    () => {
      state.support.mutations.comment = false;
    },
  ]) {
    const original = structuredClone({
      task: state.task,
      comments: state.comments,
      directory: state.directory,
      session: state.session,
    });
    alter();
    await expect(submitHandoff(observed, note)).rejects.toThrow();
    Object.assign(state, original);
  }
  expect(state.writes).toEqual([]);
});

it('never patches after a failed comment, reuses its receipt, and writes only the assignee at the observed revision', async () => {
  const state = service();
  state.failComment = true;
  await expect(submitHandoff(await observe(), note)).rejects.toThrow();
  expect(state.writes.map((write) => write.method)).toEqual(['POST']);
  state.failComment = false;
  await submitHandoff(await observe(), note);
  expect(state.writes.map((write) => write.method)).toEqual(['POST', 'POST', 'PATCH']);
  const receipts = state.writes.map((write) => write.headers.get('Idempotency-Key'));
  expect(receipts.every(Boolean)).toBe(true);
  expect(receipts[0]).toBe(receipts[1]);
  expect(receipts[2]).not.toBe(receipts[1]);
  expect(state.writes[1]?.body).toEqual({ body: '[Resolution] Approved' });
  expect(state.writes[2]?.headers.get('X-Task-Revision')).toBe('opaque:observed');
  expect(state.writes[2]?.body).toEqual({ assignee: agent.reference });
});

it('stops on a concurrent edit after posting and recovers with a reviewed revision', async () => {
  const state = service();
  state.afterPost = () => {
    state.task.revision = 'new-revision';
  };
  await expect(submitHandoff(await observe(), note)).rejects.toThrow();
  expect(state.writes.map((write) => write.method)).toEqual(['POST']);
  await submitHandoff(await observe(), '');
  expect(state.writes.map((write) => write.method)).toEqual(['POST', 'PATCH']);
  expect(state.writes[1]?.headers.get('X-Task-Revision')).toBe('new-revision');
});

it('will not assign if another reply intervenes or the saved comment cannot be verified', async () => {
  for (const intervening of [true, false]) {
    const state = service();
    state.afterPost = () => {
      if (intervening) {
        state.comments.push({
          comment: { ...question, reference: 'later', createdAt: '2026-01-03T00:00:00Z' },
        });
      } else {
        state.comments.pop();
      }
    };
    const onPosted = vi.fn();
    await expect(submitHandoff(await observe(), note, onPosted)).rejects.toThrow();
    expect(onPosted).toHaveBeenCalledOnce();
    expect(state.writes.map((write) => write.method)).toEqual(['POST']);
  }
});

it('can resume a question-only task after a lost comment response without posting again', async () => {
  const state = service();
  state.task.status = 'review';
  state.loseCommentResponse = true;
  await expect(submitHandoff(await observe(), note)).rejects.toThrow();
  await submitHandoff(await observe(), '');
  expect(state.writes.map((write) => write.method)).toEqual(['POST', 'PATCH']);
});

async function settle(condition: () => boolean) {
  for (let i = 0; i < 80; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    if (condition()) return;
  }
  throw new Error(`Timed out: ${document.body.textContent}`);
}

it('offers only an explicit reassignment after partial failure and retains the assignment receipt', async () => {
  const state = service();
  state.failPatch = true;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const submit = () => container.querySelector<HTMLButtonElement>('button[type=submit]');
  try {
    act(() =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(PortableHandoff, { taskKey: key, ...access }),
        ),
      ),
    );
    await settle(() => !!submit());
    const textarea = container.querySelector('textarea');
    expect(textarea?.labels?.[0]?.textContent).toBe('Resolution comment');
    expect(submit()?.disabled).toBe(true);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        textarea,
        note,
      );
      textarea?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(submit()?.textContent).toBe('Post comment and assign to Assistant');
    act(() => submit()?.click());
    await settle(() => submit()?.textContent === 'Assign to Assistant');
    expect(container.querySelector('[role=alert]')?.textContent).toContain('Reassignment');
    expect(container.querySelector('textarea')).toBeNull();
    state.failPatch = false;
    act(() => submit()?.click());
    await settle(() => !submit());
    expect(state.writes.map((write) => write.method)).toEqual(['POST', 'PATCH', 'PATCH']);
    expect(state.writes[1]?.headers.get('Idempotency-Key')).toBe(
      state.writes[2]?.headers.get('Idempotency-Key'),
    );
  } finally {
    act(() => root.unmount());
    container.remove();
    client.clear();
  }
});
