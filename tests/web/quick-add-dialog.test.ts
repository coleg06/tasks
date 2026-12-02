// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '../../web/src/shell/AppShell';

vi.mock('../../web/src/shell/Sidebar', () => ({
  Sidebar: ({ onQuickAdd }: { onQuickAdd?: () => void }) =>
    createElement(
      'button',
      { type: 'button', disabled: !onQuickAdd, onClick: onQuickAdd },
      'Quick add',
    ),
}));

let root: Root;
let container: HTMLDivElement;
let requests: Record<string, unknown>[];
let failCreate: boolean;
let client: QueryClient;
const projects = ['ops', 'it'].map((key) => ({
  key,
  name: key === 'ops' ? 'Operations' : 'Information Technology',
  canCreateTask: true,
  canEditTasks: true,
}));
async function settle(until: () => boolean) {
  for (let index = 0; index < 100; index++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    if (until()) return;
  }
  throw new Error(`Did not settle: ${document.body.textContent}`);
}
function key(value: string, target: EventTarget = document, extras: KeyboardEventInit = {}) {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...extras }),
    );
  });
}
function title() {
  return document.querySelector<HTMLInputElement>('#quick-add-title') as HTMLInputElement;
}
function type(value: string) {
  act(() => {
    const input = title();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.setSelectionRange(value.length, value.length);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function click(text: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent === text,
  );
  if (!button) throw new Error(`No button ${text}`);
  act(() => button.click());
}
beforeEach(async () => {
  requests = [];
  failCreate = false;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    setTimeout(() => callback(0), 0),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/bootstrap')
        return Response.json({ user: { email: 'alex@example.org' }, permissions: ['tasks.view'] });
      if (url === '/api/projects') return Response.json({ projects });
      if (url.includes('/assignees'))
        return Response.json({
          assignees: url.includes('ops')
            ? [{ email: 'alex@example.org', name: 'Alex' }]
            : [{ email: 'pat@example.org', name: 'Pat' }],
        });
      if (url === '/api/tasks' && init?.method === 'POST') {
        requests.push(JSON.parse(String(init.body)));
        if (failCreate) return Response.json({ error: 'request_failed' }, { status: 500 });
        return Response.json({ task: { key: `T-${requests.length}` } });
      }
      return Response.json({});
    }),
  );
  container = document.createElement('div');
  document.body.append(container);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  root = createRoot(container);
  act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(AppShell, null, createElement('div', null, 'Events')),
      ),
    ),
  );
  await settle(() => container.querySelector<HTMLButtonElement>('button')?.disabled === false);
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
});

async function open() {
  key('q');
  await settle(
    () =>
      Boolean(title()) &&
      document
        .querySelector('select[aria-label="Project"]')
        ?.textContent?.includes('Operations') === true,
  );
}
describe('global quick add', () => {
  it('opens with q and sidebar button, ignoring typing, modifiers and other dialogs', async () => {
    const input = document.createElement('input');
    container.append(input);
    key('q', input);
    key('q', document, { ctrlKey: true });
    expect(title()).toBeNull();
    click('Quick add');
    await settle(() => Boolean(title()));
    key('Escape', title());
    await settle(() => !title());
    await open();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });
  it('focuses the title, ignores editable targets and composition, and refuses empty capture', async () => {
    for (const tag of ['input', 'textarea', 'select', 'div']) {
      const node = document.createElement(tag);
      if (tag === 'div') node.setAttribute('contenteditable', 'true');
      container.append(node);
      key('q', node);
      node.remove();
    }
    for (const extras of [
      { metaKey: true },
      { altKey: true },
      { shiftKey: true },
      { repeat: true },
      { isComposing: true },
    ])
      key('q', document, extras);
    expect(title()).toBeNull();
    await open();
    await settle(() => document.activeElement === title());
    key('Enter', title());
    expect(requests).toHaveLength(0);
    type('Ship');
    key('Enter', title(), { isComposing: true });
    expect(requests).toHaveLength(0);
  });
  it('lets property controls override parsed values while preserving literal text', async () => {
    await open();
    type('Ship #ops p1 ~small');
    const select = (selector: string, value: string) =>
      act(() => {
        const node = document.querySelector<HTMLSelectElement>(selector) as HTMLSelectElement;
        node.value = value;
        node.dispatchEvent(new Event('change', { bubbles: true }));
      });
    select('select[aria-label="Project"]', 'it');
    select('select[aria-label="Priority"]', 'low');
    select('.quick-add-properties label:last-child select', 'large');
    await settle(
      () => !(document.querySelector('button[type="submit"]') as HTMLButtonElement).disabled,
    );
    key('Enter', title());
    await settle(() => !title());
    expect(requests[0]).toMatchObject({
      title: 'Ship #ops p1 ~small',
      projectKey: 'it',
      priority: 'low',
      effort: 'large',
    });
  });
  it('selects project and assignee suggestions with arrows and Enter; Escape dismisses suggestions first', async () => {
    await open();
    type('Ship #');
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    key('ArrowDown', title());
    key('Enter', title());
    await settle(() => title().value.includes('#it'));
    type('Ship #it @');
    await settle(
      () => document.querySelector('[role="listbox"]')?.textContent?.includes('Pat') === true,
    );
    key('Escape', title());
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(title()).not.toBeNull();
    type('Ship #it @p');
    key('Enter', title());
    await settle(() => title().value.includes('@pat@example.org'));
    key('Enter', title());
    await settle(() => !title());
    expect(requests[0]).toMatchObject({
      title: 'Ship',
      projectKey: 'it',
      assigneeEmail: 'pat@example.org',
    });
    expect(document.querySelector('[role="status"]')?.textContent).toContain('added');
  });
  it('Shift+Enter resets the draft, keeps the project and stays open', async () => {
    await open();
    type('First #it p1 tomorrow ~small');
    await settle(
      () => !(document.querySelector('button[type="submit"]') as HTMLButtonElement).disabled,
    );
    key('Enter', title(), { shiftKey: true });
    await settle(() => requests.length === 1 && title()?.value === '');
    expect(
      (document.querySelector('select[aria-label="Project"]') as HTMLSelectElement).value,
    ).toBe('it');
    type('Second');
    key('Enter', title());
    await settle(() => !title());
    expect(requests[0]).toMatchObject({
      title: 'First',
      priority: 'high',
      effort: 'small',
      projectKey: 'it',
    });
    expect(requests[1]).toMatchObject({
      title: 'Second',
      priority: null,
      dueDate: null,
      effort: null,
      projectKey: 'it',
    });
  });
  it('keeps dismissed text literal across edits and retains the draft on failure', async () => {
    await open();
    type('Ship tomorrow p1');
    const chip = document.querySelector<HTMLButtonElement>(
      '[aria-label="Keep tomorrow as title text"]',
    );
    act(() => chip?.click());
    type('Please Ship tomorrow p1');
    expect(document.querySelector('[aria-label="Keep tomorrow as title text"]')).toBeNull();
    failCreate = true;
    key('Enter', title());
    await settle(() => Boolean(document.querySelector('[role="alert"]')));
    expect(title().value).toBe('Please Ship tomorrow p1');
    expect(requests[0]).toMatchObject({
      title: 'Please Ship tomorrow',
      dueDate: null,
      priority: 'high',
    });
    failCreate = false;
    key('Enter', title());
    await settle(() => !title());
  });
});
