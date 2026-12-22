// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { router } from '../../web/src/router';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(container: HTMLElement): Root {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRoot(container);
  act(() => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(RouterProvider, { router }),
      ),
    );
  });
  return root;
}

async function settle(predicate: () => boolean, attempts = 60) {
  for (let index = 0; index < attempts; index += 1) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
    });
  }
}

describe('event detail print support', () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount());
      root = undefined;
    }
    container?.remove();
    container = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('prints the saved overview from every tab, preserving disclosure state and handling blocked print', async () => {
    const printSpy = vi.fn();
    vi.stubGlobal('print', printSpy);
    Object.defineProperty(window, 'print', { value: printSpy, configurable: true, writable: true });

    const eventDetail = {
      id: 1,
      key: 'EVT-PRINT-1',
      reference: 'E-12',
      title: 'Fall Youth Retreat',
      purpose: 'Weekend student retreat',
      ministry: 'Student Ministry',
      startAt: '2026-10-16T18:00:00',
      endAt: '2026-10-18T12:00:00',
      timezone: 'UTC',
      location: 'Main Camp',
      stage: 'planning',
      readiness: 'ready',
      version: 1,
      factsVersion: 1,
      workflowMode: 'responsibilities',
      originalRequestKind: 'submitted_intake',
      originalRequest: { title: 'Original submitted title', notes: 'Initial instructions' },
      progress: 100,
      blockerCount: 0,
      canEdit: true,
      canApprove: false,
      owner: { name: 'Casey Owner', email: 'owner@example.org' },
      source: null,
      facts: {
        title: 'Saved title',
        ministry: 'Education',
        channels: ['social'],
        operations: [],
        purpose: 'Weekend student retreat',
        audience: 'Middle and high school students',
        communicationBrief: 'Promote across student channels.',
        campuses: ['Main'],
        languages: ['en'],
        requestApprovalConfirmed: true,
        promotionStartDate: '2026-09-11',
        registration: {
          required: true,
          url: 'https://example.org/register',
          cost: 50,
          accountCode: '4100',
          formFields: ['Medical release'],
          additionalQuestions: 'T-shirt size?',
          scholarshipAvailable: false,
          scholarshipDetails: '',
        },
        priorEvent: { heldBefore: false, sameAsPrevious: false, previousName: '' },
        creativeBrief: {
          designDirection: 'Bold fall palette',
          productionDetails: '',
          quantity: null,
          otherDeliverables: '',
        },
        resourceRequests: {
          rooms: ['Student Café'],
          transportation: [],
          technology: ['Live sound'],
          building: [],
          notes: '',
        },
      },
      channels: [{ channel: 'social', campus: 'Main', language: 'en' }],
      responsibilities: [
        {
          responsibility_key: 'R1',
          area: 'communications',
          status: 'ready',
          owner_name: 'Casey Owner',
          notes: 'Saved plan',
          canManage: true,
        },
      ],
      workItems: [
        {
          work_item_key: 'W1',
          phase: 'promotion',
          title: 'Prepare artwork',
          status: 'in_progress',
          canManage: true,
          owner_name: 'Design lead',
        },
      ],
      deliverables: [
        {
          deliverable_key: 'D1',
          title: 'Long'.repeat(100),
          language: 'en',
          asset_type: 'social_copy',
          status: 'approved',
        },
      ],
      copyVariants: [],
      assetVersions: [],
      comments: [],
      activity: [],
      factHistory: [],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/bootstrap')) {
        return Response.json({
          authConfigured: true,
          permissions: ['events.view', 'events.create', 'tasks.view'],
          user: {
            id: 1,
            email: 'admin@example.org',
            first_name: 'Jordan',
            last_name: 'Leader',
            photo_url: null,
          },
        });
      }
      if (url === '/api/events/EVT-PRINT-1') {
        return Response.json({ event: eventDetail });
      }
      if (url.startsWith('/api/event-options')) {
        return Response.json({ ministries: ['Student Ministry'], staff: [] });
      }
      if (url.startsWith('/api/projects')) {
        return Response.json({ projects: [] });
      }
      return Response.json({});
    });
    vi.stubGlobal('fetch', fetchMock);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = mount(container);

    await act(async () => {
      await router.navigate({
        to: '/events/$eventKey',
        params: { eventKey: 'EVT-PRINT-1' },
        search: { view: 'open' },
      });
    });

    await settle(() => container?.querySelector('.event-print-button') !== null);

    const printButton = container.querySelector<HTMLButtonElement>('.event-print-button');
    expect(printButton).not.toBeNull();
    expect(printButton?.textContent).toContain('Print');
    expect(container.querySelector('.event-print-stage')?.textContent).toContain('Planning');

    expect(container.querySelector('.event-detail-meta')?.textContent).toContain('Oct 18, 2026');
    const disclosure = container.querySelector<HTMLDetailsElement>(
      'details.event-original-request',
    );
    expect(disclosure?.open).toBe(false);
    const overview = container.querySelector<HTMLElement>('.event-detail-content > div');
    const snapshot = overview?.querySelector('.event-original-request.event-print-only');
    expect(snapshot?.textContent).toContain('Initial instructions');
    expect(overview?.querySelector('.event-facts-grid')?.textContent).toContain('OwnerCasey Owner');
    expect(
      overview?.querySelector('.event-responsibility-row .event-print-only')?.textContent,
    ).toContain('Saved plan');
    expect(overview?.querySelector('.event-phase-columns .event-print-only')?.textContent).toBe(
      'Design lead',
    );
    expect(overview?.querySelector('.events-table .event-print-only')?.textContent).toBe(
      'Approved',
    );

    const tabs = container.querySelectorAll<HTMLButtonElement>('.event-detail-tabs button');
    expect(tabs).toHaveLength(4);
    for (const [index, tab] of tabs.entries()) {
      await act(async () => tab.click());
      await act(async () => printButton?.click());
      expect(tab.classList.contains('is-active')).toBe(true);
      expect(overview?.isConnected).toBe(true);
      expect(overview?.classList.contains('event-print-only')).toBe(index !== 0);
      expect(disclosure?.open).toBe(false);
    }
    expect(printSpy).toHaveBeenCalledTimes(4);
    await act(async () => tabs[0]?.click());
    if (disclosure) disclosure.open = true;
    const edit = container.querySelector<HTMLButtonElement>('.event-facts-card button');
    await act(async () => edit?.click());
    await act(async () => printButton?.click());
    expect(disclosure?.open).toBe(true);
    expect(container.querySelector('.event-facts-editor')).not.toBeNull();
    expect(
      container.querySelector('.event-facts-card .event-print-only .event-facts-grid')?.textContent,
    ).toContain('Casey Owner');

    printSpy.mockImplementationOnce(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    await act(async () => printButton?.click());
    expect(container.querySelector('[role="alert"] a')?.getAttribute('href')).toContain(
      '/events/EVT-PRINT-1',
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Printing is unavailable',
    );
    await act(async () => printButton?.click());
    expect(container.querySelector('.event-detail-page > [role="alert"]')).toBeNull();
  });

  it('includes @media print rules that remove shell clipping and hide navigation chrome', () => {
    const tokensCss = readFileSync(resolve(process.cwd(), 'web/src/styles/tokens.css'), 'utf8');
    const printBlockStart = tokensCss.indexOf('@media print {');
    expect(printBlockStart).toBeGreaterThan(-1);
    const printCss = tokensCss.slice(printBlockStart, tokensCss.indexOf('\n}', printBlockStart));
    expect(printCss).toMatch(/\.event-detail-page \.event-print-only\s*\{\s*display: block/);
    expect(printCss).toMatch(/\.event-detail-page \.events-table\s*\{\s*table-layout: fixed/);
    expect(printCss).toContain('overflow-wrap: anywhere');
    expect(printCss).toContain('color-scheme: light');
    for (const selector of [
      'details.event-original-request',
      '.event-copy-workspace',
      '.event-assets-workspace',
      '.event-activity-layout',
      '.event-facts-editor',
    ]) {
      const rule = printCss.split('}').find((block) => block.includes(selector));
      expect(rule).toContain('display: none');
    }

    expect(printCss).toContain('.tasks-shell');
    expect(printCss).toContain('.event-detail-page');
    expect(printCss).toContain('overflow: visible;');
    expect(printCss).toContain('.tasks-sidebar');
    expect(printCss).toContain('.event-detail-tabs');
    expect(printCss).toContain('.event-print-button');
    expect(printCss).toContain('.event-stage-control');
    expect(printCss).toContain('.event-print-stage');
  });
});
