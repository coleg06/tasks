import type { RealtimeHub, RealtimeInvalidation } from '../platform/ports';

/** Ephemeral fan-out. Reconnects refresh authoritative HTTP data; no event history is stored. */
export class SseHub implements RealtimeHub {
  private readonly clients = new Set<{
    send(event?: RealtimeInvalidation): Promise<void>;
    close(): void;
    countKey: string | undefined;
  }>();

  get connectionCount() {
    return this.clients.size;
  }

  subscribe(request: Request, authorize: (event?: RealtimeInvalidation) => Promise<boolean>) {
    return this.connect(request, async (event) => {
      if (!(await authorize(event))) return event ? undefined : null;
      return event ? `event: invalidation\ndata: ${JSON.stringify(event)}\n\n` : ': keepalive\n\n';
    });
  }

  subscribeCount(request: Request, keyId: string, read: () => Promise<number | null>) {
    if ([...this.clients].filter((client) => client.countKey === keyId).length >= 4) {
      return Response.json({ error: 'stream_limit' }, { status: 429 });
    }
    let last: number | undefined;
    return this.connect(
      request,
      async (event) => {
        if (event?.entityType === 'comment') return;
        const count = await read();
        if (count === null) return null;
        // Do not expose invalidation timing or identifiers to count-only clients.
        if (count === last) return event ? undefined : ': keepalive\n\n';
        last = count;
        return `event: count\ndata: ${JSON.stringify({ count })}\n\n`;
      },
      keyId,
    );
  }

  private connect(
    request: Request,
    frame: (event?: RealtimeInvalidation) => Promise<string | null | undefined>,
    countKey?: string,
  ) {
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
          const deliver = async (event?: RealtimeInvalidation) => {
            if (closed) return;
            try {
              const data = await frame(event);
              if (closed || data === undefined) return;
              // Bound slow readers. Reconnection refreshes authoritative data.
              if (data === null || (controller.desiredSize ?? 0) <= 0) return close();
              controller.enqueue(encoder.encode(data));
            } catch {
              close();
            }
          };
          // Serialize refreshes so a slow initial count cannot overwrite a newer one.
          let pending = Promise.resolve();
          const client = {
            close,
            countKey,
            send(event?: RealtimeInvalidation) {
              pending = pending.then(() => deliver(event));
              return pending;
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
          else if (countKey) void client.send();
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
