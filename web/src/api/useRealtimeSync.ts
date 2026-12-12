import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

/** Both runtimes use SSE. Refetch on reconnect because invalidations have no replay log. */
export function useRealtimeSync(userId: number | undefined) {
  const client = useQueryClient();
  useEffect(() => {
    if (!userId || typeof EventSource === 'undefined') return;
    let source: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let stopped = false;
    const tasks = new Set<string>();
    let projects = false;
    const refresh = () => {
      void client.invalidateQueries({ queryKey: ['tasks'] });
      if (projects) {
        void client.invalidateQueries({ queryKey: ['projects'] });
        void client.invalidateQueries({ queryKey: ['sprints'] });
        void client.invalidateQueries({ queryKey: ['task'] });
        void client.invalidateQueries({ queryKey: ['members'] });
        void client.invalidateQueries({ queryKey: ['assignees'] });
      }
      for (const key of tasks) void client.invalidateQueries({ queryKey: ['task', key] });
      tasks.clear();
      projects = false;
    };
    const disconnect = () => {
      clearTimeout(retry);
      source?.close();
      source = undefined;
    };
    const connect = () => {
      if (stopped || document.visibilityState === 'hidden') return;
      source = new EventSource('/api/realtime/events');
      source.onopen = () => {
        failures = 0;
        for (const key of ['tasks', 'task', 'projects', 'sprints', 'members', 'assignees'])
          void client.invalidateQueries({ queryKey: [key] });
      };
      source.addEventListener('invalidation', (message) => {
        try {
          const event = JSON.parse((message as MessageEvent).data);
          if (!['task', 'comment', 'project'].includes(event.entityType)) return;
          if (event.entityType === 'project') projects = true;
          else if (typeof event.entityKey === 'string') tasks.add(event.entityKey);
          if (!debounce)
            debounce = setTimeout(() => {
              debounce = undefined;
              refresh();
            }, 100);
        } catch {
          /* Ignore malformed frames. */
        }
      });
      source.onerror = () => {
        disconnect();
        retry = setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(failures++, 5)));
      };
    };
    const visibility = () => {
      disconnect();
      connect();
    };
    document.addEventListener('visibilitychange', visibility);
    connect();
    return () => {
      stopped = true;
      disconnect();
      clearTimeout(debounce);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [client, userId]);
}
