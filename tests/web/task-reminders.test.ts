// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { PushSubscriptions } from '../../web/src/tasks/PushSubscriptions';
import { DueReminders, TaskReminders, tomorrowAtNine } from '../../web/src/tasks/TaskReminders';

const roots: ReturnType<typeof createRoot>[] = [];
afterEach(() => {
  act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
async function settle() {
  for (let i = 0; i < 8; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}
async function mount(component: ReturnType<typeof createElement>) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(createElement(QueryClientProvider, { client }, component)));
  await settle();
}
async function click(label: string) {
  const button = [...document.querySelectorAll('button')].find(
    (element) => element.textContent === label,
  );
  expect(button).toBeTruthy();
  await act(async () => button?.click());
  await settle();
}
it('creates presets and snoozes and deletes reminders using the scoped API', async () => {
  const writes: { path: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method)
        writes.push({
          path,
          method: init.method,
          body: init.body ? JSON.parse(String(init.body)) : null,
        });
      return Response.json({
        reminders: [
          { reminder_key: 'mine', effective_at: '2026-12-01T10:00:00Z', status: 'pending' },
        ],
      });
    }),
  );
  await mount(createElement(TaskReminders, { taskKey: 'TEST', dueDate: '2026-12-02' }));
  await click('In 1 hour');
  await click('Tomorrow 9:00 AM');
  await click('30 min before due');
  await click('Snooze +15m');
  await click('Delete reminder');
  expect(writes.map((write) => write.method)).toEqual(['POST', 'POST', 'POST', 'PATCH', 'DELETE']);
  expect(writes[2]?.body).toEqual({ kind: 'before_due', offsetMinutes: 30 });
  expect(writes[3]).toEqual({
    path: '/api/tasks/TEST/reminders/mine',
    method: 'PATCH',
    body: { snooze: '+15m' },
  });
});
it('provides due reminder links and dismiss and snooze actions', async () => {
  const writes: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_path: string, init?: RequestInit) => {
      if (init?.body) writes.push(JSON.parse(String(init.body)));
      return Response.json({
        reminders: [{ reminder_key: 'mine', task_key: 'TASK/1', title: 'My task' }],
      });
    }),
  );
  await mount(createElement(DueReminders));
  expect(document.querySelector('a')?.getAttribute('href')).toBe('/?task=TASK%2F1');
  await click('Snooze 15m');
  await click('Dismiss');
  expect(writes).toEqual([{ snooze: '+15m' }, { dismiss: true }]);
});
it('shows and revokes push registrations without exposing endpoint tokens', async () => {
  const writes: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_path: string, init?: RequestInit) => {
      if (init?.body) writes.push(JSON.parse(String(init.body)));
      return Response.json({
        subscriptions: [{ subscription_key: 'device', device_label: 'Phone', channel: 'apns' }],
      });
    }),
  );
  await mount(createElement(PushSubscriptions));
  expect(document.body.textContent).toContain('Direct push delivery is not enabled');
  await click('Revoke device');
  expect(writes).toEqual([{ subscriptionKey: 'device' }]);
});
it('uses tomorrow at 9 in the browser local timezone', () => {
  const input = new Date(2026, 11, 31, 23, 0);
  const output = new Date(tomorrowAtNine(input));
  expect([output.getFullYear(), output.getMonth(), output.getDate(), output.getHours()]).toEqual([
    2027, 0, 1, 9,
  ]);
});
