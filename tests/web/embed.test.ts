// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});
describe('framed session expiry', () => {
  it('posts only to configured HTTPS origins and signals the fallback UI once', async () => {
    const postMessage = vi.fn();
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { top: {}, parent: { postMessage }, dispatchEvent });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              ancestors: ['https://portal.example.org', '*', 'https://evil.example/path'],
            }),
          ),
      ),
    );
    const embed = await import('../../web/src/api/embed');
    await embed.notifyEmbedSessionExpired();
    await embed.notifyEmbedSessionExpired();
    expect(embed.embedSessionExpired()).toBe(true);
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      { type: 'tasks-embed:session-expired' },
      'https://portal.example.org',
    );
  });
  it('does not message or replace normal top-level sign-in', async () => {
    const embed = await import('../../web/src/api/embed');
    await embed.notifyEmbedSessionExpired();
    expect(embed.isFramed()).toBe(false);
    expect(embed.embedSessionExpired()).toBe(false);
  });
});
