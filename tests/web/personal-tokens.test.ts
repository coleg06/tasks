// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { PersonalTokensDialog } from '../../web/src/tasks/PersonalTokensDialog';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(['api', 'mcp'] as const)(
  'creates, hides and revokes a personal %s credential',
  async (kind) => {
    const api = kind === 'api';
    const path = api ? '/api/account/api-keys' : '/api/account/mcp-tokens';
    const endpoint = api ? '/api/personal/v1/tasks' : '/mcp';
    const issued = crypto.randomUUID();
    const csrf = 'c'.repeat(43);
    vi.spyOn(document, 'cookie', 'get').mockReturnValue(
      `${tenantProfile.security.cookiePrefix}_csrf=${csrf}`,
    );
    let created = false;
    let revoked = false;
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        expect(url).toBe(path);
        expect(JSON.parse(String(init.body))).toEqual({
          name: 'Calendar',
          scope: 'read_write',
          expiresInDays: 90,
        });
        expect(new Headers(init.headers).get('X-CSRF-Token')).toBe(csrf);
        created = true;
        return Response.json({ id: 'first', token: issued }, { status: 201 });
      }
      if (init?.method === 'DELETE') {
        expect(url).toBe(`${path}/first`);
        expect(new Headers(init.headers).get('X-CSRF-Token')).toBe(csrf);
        revoked = true;
        return new Response(null, { status: 204 });
      }
      expect(url).toBe(path);
      return Response.json({
        usable: true,
        endpoint,
        tokens: created
          ? [
              {
                id: 'first',
                name: 'Calendar',
                scope: 'read_write',
                expires_at: 9999999999,
                revoked_at: revoked ? 1 : null,
              },
            ]
          : [],
      });
    });
    vi.stubGlobal('fetch', fetch);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const button = (label: string) =>
      [...document.querySelectorAll('button')].find((b) => b.textContent === label);
    const field = () => document.querySelector<HTMLTextAreaElement>('textarea');
    try {
      await act(async () =>
        root.render(createElement(PersonalTokensDialog, { kind, onOpenChange: vi.fn() })),
      );
      expect(document.body.textContent).toContain(
        api ? '/count?due=through_today' : 'Streamable HTTP',
      );
      const name = document.querySelector('input');
      const access = document.querySelector('select');
      if (!name || !access) throw new Error('Missing token form');
      expect(access.value).toBe('read');
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          name,
          'Calendar',
        );
        name.dispatchEvent(new Event('input', { bubbles: true }));
        access.value = 'read_write';
        access.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const noun = api ? 'key' : 'token';
      await act(async () => button(`Create ${noun}`)?.click());
      expect(field()?.value === issued).toBe(true);
      await act(async () => button(`Hide ${noun}`)?.click());
      expect(field()).toBeNull();
      expect(document.body.textContent).toContain('Calendar');
      await act(async () => button('Revoke')?.click());
      expect(document.body.textContent).toContain('Revoked');
      expect(button('Revoke')).toBeUndefined();
    } finally {
      await act(async () => root.unmount());
    }
  },
);
