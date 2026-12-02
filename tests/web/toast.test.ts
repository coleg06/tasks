// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { notify, Toast } from '../../web/src/ui/Toast';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it('offers a single immediate undo and expires notifications after six seconds', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const undo = vi.fn(async () => {});
  act(() => {
    root.render(createElement(Toast));
    notify('Task archived', undo);
  });
  expect(host.textContent).toContain('Task archived');
  await act(async () => host.querySelector('button')?.click());
  expect(undo).toHaveBeenCalledOnce();
  expect(host.textContent).toBe('');
  act(() => notify('Task completed', undo));
  act(() => vi.advanceTimersByTime(5999));
  expect(host.textContent).toContain('Undo');
  act(() => vi.advanceTimersByTime(1));
  expect(host.textContent).toBe('');
  act(() => root.unmount());
  host.remove();
});
