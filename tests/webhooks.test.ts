import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isPublicAddress, signWebhook, validateWebhookUrl } from '../src/integrations/webhooks';

describe('SSRF prevention', () => {
  it.each([
    'http://example.org',
    'ftp://example.org',
    'https://localhost',
    'https://foo.local',
    'https://foo.internal',
    'https://foo.invalid',
    'https://localhost.',
    'https://127.0.0.1',
    'https://127.1',
    'https://2130706433',
    'https://0x7f000001',
    `https://${[10, 0, 0, 1].join('.')}`,
    `https://${[172, 16, 0, 1].join('.')}`,
    `https://${[172, 31, 255, 255].join('.')}`,
    `https://${[192, 168, 0, 1].join('.')}`,
    `https://${[169, 254, 169, 254].join('.')}`,
    `https://${[169, 254, 1, 1].join('.')}`,
    'https://0.0.0.0',
    'https://[::1]',
    'https://[fe80::1]',
    `https://[${['fc00', '', '1'].join(':')}]`,
    'https://[::ffff:127.0.0.1]',
    `https://${[100, 64, 0, 1].join('.')}`,
    'https://224.0.0.1',
    'https://user:pass@example.org',
    'https://example.org:8443',
  ])('rejects %s', (url) => expect(() => validateWebhookUrl(url)).toThrow());
  it('allows public HTTPS destinations and rejects nonpublic DNS answers', () => {
    expect(validateWebhookUrl('https://hooks.example.org/task').hostname).toBe('hooks.example.org');
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(isPublicAddress('::ffff:8.8.8.8')).toBe(false);
    expect(isPublicAddress([192, 168, 1, 1].join('.'))).toBe(false);
  });
  it('signs exact payload bytes with HMAC-SHA256', async () => {
    const body = '{"task":"é"}';
    expect(await signWebhook('secret', body)).toBe(
      `sha256=${createHmac('sha256', 'secret').update(body).digest('hex')}`,
    );
    expect(await signWebhook('secret', `${body} `)).not.toBe(await signWebhook('secret', body));
  });
});
