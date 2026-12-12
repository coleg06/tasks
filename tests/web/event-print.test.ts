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

  it('renders a Print button on EventDetailPage that triggers window.print()', async () => {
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
      originalRequest: { title: 'Fall Youth Retreat', ministry: 'Student Ministry' },
      progress: 100,
      blockerCount: 0,
      canEdit: true,
      canApprove: false,
      ownerName: 'Jordan Leader',
      ownerEmail: 'admin@example.org',
      source: null,
      facts: {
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
      responsibilities: [],
      workItems: [],
      deliverables: [],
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

    await act(async () => {
      printButton?.click();
    });

    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it('includes @media print rules that remove shell clipping and hide navigation chrome', () => {
    const tokensCss = readFileSync(resolve(process.cwd(), 'web/src/styles/tokens.css'), 'utf8');
    const printBlockStart = tokensCss.indexOf('@media print {');
    expect(printBlockStart).toBeGreaterThan(-1);
    const printCss = tokensCss.slice(printBlockStart);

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
