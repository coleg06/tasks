import { DurableObject } from 'cloudflare:workers';
import { app } from '../app';
import type { Env } from '../env';
import type { RealtimeInvalidation } from '../platform/ports';
import { SseHub } from './sse-hub';

/** One coordination object per workspace; SSE has the same protocol as the Node adapter. */
export class WorkspaceHub extends DurableObject<Env> {
  private readonly hub = new SseHub();

  fetch(request: Request): Promise<Response> | Response {
    if (request.method !== 'GET' || new URL(request.url).pathname !== '/api/realtime/events') {
      return new Response('Not found', { status: 404 });
    }
    // Run the original request through the same middleware/session verification again inside
    // the object. No caller-supplied user header or public publish endpoint is trusted.
    return app.fetch(request, { ...this.env, REALTIME_HUB: this.hub });
  }

  publish(event: RealtimeInvalidation) {
    return this.hub.publish(event);
  }
}
