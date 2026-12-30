// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { validateSearch } from '../../web/src/search-params';
import { useDesktopInstall } from '../../web/src/shell/DesktopInstall';

function Menu() {
  const { onInstall, dialog } = useDesktopInstall();
  return createElement(
    Fragment,
    null,
    onInstall && createElement('button', { type: 'button', onClick: onInstall }, 'Install on Mac'),
    dialog,
  );
}

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh)', maxTouchPoints: 0 });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('launches standalone with workspace-relative shortcuts to real task views', () => {
  const manifest = JSON.parse(readFileSync('web/public/manifest.webmanifest', 'utf8'));
  expect(manifest).toMatchObject({ id: '/', start_url: '/', scope: '/', display: 'standalone' });
  for (const size of [192, 512]) {
    expect(manifest.icons).toContainEqual({
      src: `/task-icon-${size}.png`,
      sizes: `${size}x${size}`,
      type: 'image/png',
    });
  }
  expect(
    manifest.shortcuts.map(({ url }: { url: string }) => {
      const link = new URL(url, location.origin);
      expect(link.origin).toBe(location.origin);
      return validateSearch(Object.fromEntries(link.searchParams)).view;
    }),
  ).toEqual(['inbox', 'today', 'mine']);
});

it('uses the browser offer once, falls back on dismissal and hides installation after success', async () => {
  await act(async () => root.render(createElement(Menu)));
  const prompt = vi.fn(async () => ({ outcome: 'dismissed' }));
  const offer = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt });
  await act(async () => {
    window.dispatchEvent(offer);
    document.querySelector('button')?.click();
  });
  expect(offer.defaultPrevented).toBe(true);
  expect(prompt).not.toHaveBeenCalled();
  await act(async () => document.querySelector<HTMLButtonElement>('.button-primary')?.click());
  expect(prompt).toHaveBeenCalledOnce();
  expect(document.querySelector('.button-primary')).toBeNull();
  expect(document.body.textContent).toContain('Install page as app');
  await act(async () => {
    window.dispatchEvent(new Event('appinstalled'));
  });
  expect(document.body.textContent).toBe('');
});

it.each(['standalone', 'iPadOS', 'insecure'])('hides the action when %s', async (mode) => {
  if (mode === 'standalone') vi.stubGlobal('matchMedia', () => ({ matches: true }));
  if (mode === 'iPadOS') vi.stubGlobal('navigator', { userAgent: 'Macintosh', maxTouchPoints: 5 });
  if (mode === 'insecure') vi.stubGlobal('isSecureContext', false);
  await act(async () => root.render(createElement(Menu)));
  expect(document.querySelector('button')).toBeNull();
});
