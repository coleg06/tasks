export function isFramed() {
  return typeof window !== 'undefined' && window.top !== window;
}

let expired = false;
export function embedSessionExpired() {
  return expired;
}

export async function notifyEmbedSessionExpired() {
  if (!isFramed() || expired) return;
  expired = true;
  window.dispatchEvent(new Event('tasks-embed:session-expired'));
  try {
    // Public config remains available after the browser session expires. Never trust referrer alone.
    const response = await fetch('/api/embed-config', {
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return;
    const config = (await response.json()) as { ancestors?: unknown };
    if (!Array.isArray(config.ancestors)) return;
    for (const origin of config.ancestors) {
      if (typeof origin !== 'string') continue;
      const url = new URL(origin);
      if (url.protocol === 'https:' && url.origin === origin) {
        window.parent.postMessage({ type: 'tasks-embed:session-expired' }, origin);
      }
    }
  } catch {
    /* Keep the new-tab fallback visible if config is unavailable. */
  }
}
