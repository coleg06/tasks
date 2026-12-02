// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useRealtimeSync } from '../../web/src/api/useRealtimeSync';

const sources: Source[] = [];
class Source extends EventTarget {
  onopen = () => {};
  onerror = () => {};
  close = vi.fn();
  constructor(readonly url: string) {
    super();
    sources.push(this);
  }
}
function Listener({ userId }: { userId: number | undefined }) {
  useRealtimeSync(userId);
  return null;
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sources.length = 0;
});
it('debounces bursts, refreshes on reconnect, retries, and closes on logout', () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('EventSource', Source);
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const root = createRoot(document.createElement('div'));
  const render = (userId: number | undefined) =>
    act(() =>
      root.render(
        createElement(QueryClientProvider, { client }, createElement(Listener, { userId })),
      ),
    );
  try {
    render(1);
    const source = sources[0];
    if (!source) throw new Error('Missing source');
    expect(source.url).toBe('/api/realtime/events');
    source.onopen();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['task'] });
    invalidate.mockClear();
    for (let i = 0; i < 20; i++)
      source.dispatchEvent(
        new MessageEvent('invalidation', {
          data: JSON.stringify({ entityType: 'comment', entityKey: 'TASK-1' }),
        }),
      );
    expect(invalidate).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(100));
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['task', 'TASK-1'] });
    source.onerror();
    expect(source.close).toHaveBeenCalledOnce();
    act(() => vi.advanceTimersByTime(1000));
    expect(sources.length).toBe(2);
    render(undefined);
    expect(sources[1]?.close).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    client.clear();
  }
});
it('mounts without EventSource in jsdom', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('EventSource', undefined);
  const root = createRoot(document.createElement('div'));
  const client = new QueryClient();
  act(() =>
    root.render(
      createElement(QueryClientProvider, { client }, createElement(Listener, { userId: 1 })),
    ),
  );
  act(() => root.unmount());
  client.clear();
});
