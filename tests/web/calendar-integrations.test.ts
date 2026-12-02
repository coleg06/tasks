// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskSummary } from '../../web/src/api/types';
import { validateSearch } from '../../web/src/search-params';
import { IntegrationsDialog } from '../../web/src/tasks/IntegrationsDialog';
import { calendarDays, TaskCalendar } from '../../web/src/tasks/TaskCalendar';

const request = vi.hoisted(() => vi.fn());
vi.mock('../../web/src/api/client', () => ({ request }));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
});
describe('calendar and integrations UI', () => {
  it('preserves calendar mode independently of board layout, including year boundaries', () => {
    expect(validateSearch({ viewMode: 'calendar', layout: 'board' }).viewMode).toBe('calendar');
    expect(calendarDays('2026-12-29')).toEqual([
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
      '2027-01-04',
    ]);
  });
  it('creates tasks for the selected date and reschedules dropped tasks', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const onCreate = vi.fn(),
      onReschedule = vi.fn(),
      onOpen = vi.fn();
    const task = {
      key: 'T',
      title: 'Overdue task',
      dueDate: '2000-01-01',
      status: 'not_started',
    } as TaskSummary;
    await act(async () =>
      root.render(
        createElement(TaskCalendar, {
          tasks: [task],
          onCreate,
          onReschedule,
          onOpen,
          canEdit: () => true,
        }),
      ),
    );
    expect(host.querySelector('[aria-label="Overdue tasks"]')?.textContent).toContain(
      'Overdue task',
    );
    const day = host.querySelector('.calendar-day') as HTMLElement;
    await act(async () => day.querySelector('button')?.click());
    expect(onCreate).toHaveBeenCalledWith(day.getAttribute('aria-label'));
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { getData: () => 'T' } });
    await act(async () => day.dispatchEvent(drop));
    expect(onReschedule).toHaveBeenCalledWith('T', day.getAttribute('aria-label'));
    await act(async () => root.unmount());
  });
  it('generates and displays a one-time URL and offers revocation and webhook controls', async () => {
    request.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') return { url: 'webcal://example.org/token.ics' };
      if (path.endsWith('calendar-feeds'))
        return { feeds: [{ feed_key: 'f', scope: 'mine', revoked_at: null }] };
      return {
        webhooks: [{ webhook_key: 'h', name: 'Receiver', url: 'https://example.org', enabled: 1 }],
      };
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(createElement(IntegrationsDialog, { open: true, onOpenChange: vi.fn() })),
    );
    const button = (label: string) =>
      [...document.querySelectorAll('button')].find((b) => b.textContent === label);
    await act(async () => button('Generate webcal URL')?.click());
    expect(
      (document.querySelector('[aria-label="New integration secret"]') as HTMLInputElement).value,
    ).toBe('webcal://example.org/token.ics');
    await act(async () => button('Revoke')?.click());
    expect(request).toHaveBeenCalledWith(
      '/api/account/calendar-feeds',
      expect.objectContaining({ method: 'DELETE', body: JSON.stringify({ key: 'f' }) }),
    );
    await act(async () => button('Disable')?.click());
    expect(request).toHaveBeenCalledWith(
      '/api/account/webhooks',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ key: 'h', enabled: false }),
      }),
    );
    await act(async () => root.unmount());
  });
});
