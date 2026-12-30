import { describe, expect, it, vi } from 'vitest';
import { SseHub } from '../src/realtime/sse-hub';

const event = {
  scope: 'project' as const,
  projectKey: 'LIVE',
  entityType: 'task' as const,
  entityKey: 'task-key',
  updatedAt: '2026-12-01T00:00:00Z',
};

describe('SSE lifecycle and payload boundaries', () => {
  it('cleans up aborted connections and stream cancellation', async () => {
    const hub = new SseHub();
    const abort = new AbortController();
    const response = hub.subscribe(
      new Request('http://tasks.invalid', { signal: abort.signal }),
      async () => true,
    );
    expect(hub.connectionCount).toBe(1);
    abort.abort();
    expect(hub.connectionCount).toBe(0);
    await response.body?.cancel();
  });
  it('strips accidental payload fields and fails closed on authorization errors', async () => {
    const hub = new SseHub();
    const response = hub.subscribe(new Request('http://tasks.invalid'), async () => true);
    const denied = hub.subscribe(new Request('http://tasks.invalid'), async () => {
      throw new Error('db unavailable');
    });
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Missing stream');
    await reader.read();
    await hub.publish({ ...event, title: 'must never cross the wire' } as typeof event);
    const frame = new TextDecoder().decode((await reader.read()).value);
    expect(frame).toContain('task-key');
    expect(frame).not.toContain('title');
    expect(hub.connectionCount).toBe(1);
    await denied.body?.cancel();
    await reader.cancel();
    expect(hub.connectionCount).toBe(0);
  });
  it('limits count streams per key and releases capacity after cancellation', async () => {
    const hub = new SseHub();
    const subscribe = (key = 'one') =>
      hub.subscribeCount(new Request('https://tasks.invalid'), key, async () => 0);
    try {
      const streams = Array.from({ length: 4 }, () => subscribe());
      expect(hub.connectionCount).toBe(4);
      expect(subscribe().status).toBe(429);
      expect(subscribe('two').status).toBe(200);
      await streams[0]?.body?.cancel();
      expect(subscribe().status).toBe(200);
    } finally {
      hub.close();
    }
    expect(hub.connectionCount).toBe(0);
  });
  it('bounds slow consumers and closes revoked sessions on keepalive', async () => {
    vi.useFakeTimers();
    try {
      const hub = new SseHub();
      const response = hub.subscribe(new Request('http://tasks.invalid'), async () => true);
      for (let i = 0; i < 35; i++) await hub.publish(event);
      expect(hub.connectionCount).toBe(0);
      await response.body?.cancel();
      const revoked = hub.subscribe(new Request('http://tasks.invalid'), async () => false);
      await vi.advanceTimersByTimeAsync(25_000);
      expect(hub.connectionCount).toBe(0);
      await revoked.body?.cancel();
    } finally {
      vi.useRealTimers();
    }
  });
});
