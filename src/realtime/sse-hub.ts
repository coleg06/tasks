import type { RealtimeHub, RealtimeInvalidation } from '../platform/ports';

/** Ephemeral fan-out. Reconnects refresh authoritative HTTP data; no event history is stored. */
export class SseHub implements RealtimeHub {
  private readonly clients = new Set<{
    send(event?: RealtimeInvalidation): Promise<void>;
    close(): void;
  }>();

  get connectionCount() {
    return this.clients.size;
  }

  subscribe(request: Request, authorize: (event?: RealtimeInvalidation) => Promise<boolean>) {
    const encoder = new TextEncoder();
    let cleanup = () => {};
    const stream = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          let closed = false;
          const abort = () => close();
          const close = (closeStream = true) => {
            if (closed) return;
            closed = true;
            clearInterval(timer);
            request.signal.removeEventListener('abort', abort);
            this.clients.delete(client);
            if (closeStream) controller.close();
          };
          const client = {
            close,
            send: async (event?: RealtimeInvalidation) => {
              try {
                if (!(await authorize(event))) {
                  if (!event) close();
                  return;
                }
                if (closed) return;
                // Bound slow readers; a reconnect will refresh their query cache.
                if ((controller.desiredSize ?? 0) <= 0) return close();
                controller.enqueue(
                  encoder.encode(
                    event
                      ? `event: invalidation\ndata: ${JSON.stringify(event)}\n\n`
                      : ': keepalive\n\n',
                  ),
                );
              } catch {
                close();
              }
            },
          };
          const timer = setInterval(() => {
            void client.send();
          }, 25_000);
          cleanup = () => close(false);
          this.clients.add(client);
          request.signal.addEventListener('abort', abort, { once: true });
          controller.enqueue(encoder.encode(': connected\n\n'));
          if (request.signal.aborted) close();
        },
        cancel: () => cleanup(),
      },
      { highWaterMark: 32 },
    );
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      },
    });
  }

  async publish(event: RealtimeInvalidation) {
    // Explicit allowlist protects the wire even if an internal caller passes a richer object.
    const envelope: RealtimeInvalidation = {
      scope: event.scope,
      entityType: event.entityType,
      updatedAt: event.updatedAt,
      ...(event.projectKey ? { projectKey: event.projectKey } : {}),
      ...(event.userId !== undefined ? { userId: event.userId } : {}),
      ...(event.entityKey ? { entityKey: event.entityKey } : {}),
    };
    await Promise.all([...this.clients].map((client) => client.send(envelope)));
  }

  close() {
    for (const client of this.clients) client.close();
  }
}
