// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tenantProfile } from '../../shared/tenant-profile';
import { customizationRequest } from '../../web/src/api/customization';
import type { Project } from '../../web/src/api/types';
import { nestedProjects } from '../../web/src/projects/ProjectCustomizationFields';
import { LabelPicker } from '../../web/src/tasks/LabelPicker';

vi.mock('../../web/src/api/customization', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../web/src/api/customization')>();
  return {
    ...original,
    useLabels: () => ({
      data: [
        { id: 1, name: 'Shared', workspaceKey: 'ONE', color: 'blue' },
        { id: 2, name: 'Other workspace', workspaceKey: 'TWO', color: 'red' },
      ],
    }),
  };
});
describe('labels and project customization web behavior', () => {
  let root: Root;
  let container: HTMLElement;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });
  it('shows labels for the selected workspace and submits checked ids', () => {
    const change = vi.fn();
    act(() =>
      root.render(createElement(LabelPicker, { value: [], onChange: change, workspaceKey: 'ONE' })),
    );
    expect(container.textContent).toContain('Shared');
    expect(container.textContent).not.toContain('Other workspace');
    act(() => (container.querySelector('input') as HTMLInputElement).click());
    expect(change).toHaveBeenCalledWith([1]);
  });
  it('sends CSRF on customization writes and accepts empty delete responses', async () => {
    // biome-ignore lint/suspicious/noDocumentCookie: jsdom fixture exercises the existing browser cookie contract.
    document.cookie = `${tenantProfile.security.cookiePrefix}_csrf=test-token`;
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 204 }),
    );
    vi.stubGlobal('fetch', fetch);
    await customizationRequest('labels/1', 'DELETE');
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('X-CSRF-Token')).toBe('test-token');
  });
  it('orders subprojects beneath parents and terminates malformed cycles', () => {
    const projects = [
      { key: 'CHILD', parentProjectKey: 'ROOT' },
      { key: 'ROOT' },
      { key: 'ORPHAN', parentProjectKey: 'MISSING' },
      { key: 'CYCLE-A', parentProjectKey: 'CYCLE-B' },
      { key: 'CYCLE-B', parentProjectKey: 'CYCLE-A' },
    ] as Project[];
    expect(nestedProjects(projects).map((x) => [x.project.key, x.depth])).toEqual([
      ['ROOT', 0],
      ['CHILD', 1],
      ['ORPHAN', 0],
      ['CYCLE-A', 0],
      ['CYCLE-B', 1],
    ]);
  });
});
