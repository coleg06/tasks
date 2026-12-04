import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { TaskAppEnv } from './app-env';
import { embedFrameAncestors } from './auth/embed-config';

/** Largest JSON (or other non-upload) request body any `/api` route accepts. */
export const API_BODY_LIMIT_BYTES = 1024 * 1024;

/** Slack above the asset size limit for multipart framing and the other form fields. */
const UPLOAD_ENVELOPE_BYTES = 1024 * 1024;

const UPLOAD_PATH = /^\/api\/events\/[^/]+\/deliverables\/[^/]+\/assets\/upload$/;

/**
 * Bounds the bytes read for a request before any handler parses it. Handlers validate sizes only
 * after the whole body is buffered, so without this an authenticated caller could make the process
 * hold an arbitrarily large body in memory. The upload route gets the asset limit plus envelope.
 */
export function apiBodyLimit(maximumUploadBytes: number): MiddlewareHandler {
  const json = bodyLimit({
    maxSize: API_BODY_LIMIT_BYTES,
    onError: (context) => context.json({ error: 'payload_too_large' }, 413),
  });
  const upload = bodyLimit({
    maxSize: maximumUploadBytes + UPLOAD_ENVELOPE_BYTES,
    onError: (context) => context.json({ error: 'payload_too_large' }, 413),
  });
  return (context, next) => (UPLOAD_PATH.test(context.req.path) ? upload : json)(context, next);
}

/** Frame only HTML documents on explicitly configured origins; API responses always deny it.
 * Static asset hosting must run the Worker first so cached SPA shells receive these headers too.
 */
export const securityHeaders: MiddlewareHandler<TaskAppEnv> = async (context, next) => {
  await next();
  context.header('X-Content-Type-Options', 'nosniff');
  const html = context.res.headers.get('Content-Type')?.split(';')[0]?.trim() === 'text/html';
  const ancestors =
    html && !context.req.path.startsWith('/api/')
      ? embedFrameAncestors(context.env.TASKS_EMBED_FRAME_ANCESTORS)
      : [];
  context.header('X-Frame-Options', ancestors.length ? undefined : 'DENY');
  context.header(
    'Content-Security-Policy',
    `${context.res.headers.get('Content-Security-Policy') ? `${context.res.headers.get('Content-Security-Policy')}; ` : "base-uri 'self'; "}frame-ancestors ${ancestors.length ? ancestors.join(' ') : "'none'"}`,
  );
  if (!context.res.headers.has('Referrer-Policy')) context.header('Referrer-Policy', 'same-origin');
};
