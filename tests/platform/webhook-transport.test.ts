import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: mocks.lookup }));
vi.mock('node:https', () => ({ request: mocks.request }));

import { postWebhook } from '../../src/integrations/webhooks';

describe('webhook egress transport', () => {
  it('rejects DNS rebinding to nonpublic and mixed addresses before sending', async () => {
    for (const addresses of [
      [{ address: [169, 254, 169, 254].join('.'), family: 4 }],
      [
        { address: '8.8.8.8', family: 4 },
        { address: '::1', family: 6 },
      ],
    ]) {
      mocks.lookup.mockResolvedValueOnce(addresses);
      await expect(postWebhook('https://receiver.example.org', '{}', {})).rejects.toThrow(
        'unsafe_webhook_address',
      );
    }
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it('pins the approved answer, preserves TLS hostname and rejects redirects', async () => {
    mocks.lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }]);
    let status = 204;
    mocks.request.mockImplementation((url, options, callback) => {
      expect(url).toBe('https://receiver.example.org/');
      expect(options.agent).toBe(false);
      const pinned = vi.fn();
      options.lookup('receiver.example.org', {}, pinned);
      expect(pinned).toHaveBeenCalledWith(null, '8.8.8.8', 4);
      const req = new EventEmitter() as EventEmitter & { end: () => void };
      req.end = () => {
        callback({ statusCode: status, destroy: vi.fn() });
        req.emit('close');
      };
      return req;
    });
    expect(await postWebhook('https://receiver.example.org', '{}', {})).toBe(204);
    status = 302;
    await expect(postWebhook('https://receiver.example.org', '{}', {})).rejects.toThrow(
      'redirect_rejected',
    );
  });
});
