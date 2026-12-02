// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { calculateProductivity } from '../../shared/productivity';
import { ProductivityDialog } from '../../web/src/tasks/ProductivityDialog';

vi.mock('../../web/src/api/client', () => ({
  readProductivity: vi.fn(async () => calculateProductivity([])),
}));
afterEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
  vi.unstubAllGlobals();
});
it('renders accessible goals, an empty chart and account-scoped preferences', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    clear: () => saved.clear(),
  });
  localStorage.setItem('tasks:goals:alice', JSON.stringify({ daily: 7, weekly: 20 }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(ProductivityDialog, { open: true, account: 'alice', onOpenChange: vi.fn() }),
      ),
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Your productivity');
  expect(
    document.querySelector('input[aria-label="daily completion goal"]')?.getAttribute('value'),
  ).toBe('7');
  expect(document.querySelectorAll('progress')).toHaveLength(2);
  expect(document.querySelectorAll('svg[role="img"] rect')).toHaveLength(14);
  expect(document.body.textContent).toContain('Complete your first task');
  await act(async () => root.unmount());
  client.clear();
});
