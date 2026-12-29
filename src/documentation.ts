import type { Hono } from 'hono';
import { html } from 'hono/html';
import { tenantProfile } from '../shared/tenant-profile';
import { TASKS_RELEASE_VERSION } from '../shared/version';
import type { TaskAppEnv } from './app-env';
import { apiReference, type Reference } from './guide-api';
import { type Guide, guides } from './guides';

const version = `Tasks ${TASKS_RELEASE_VERSION}`;
const path = (guide: Guide) => `/docs/${guide.slug}`;
const anchor = (heading: string) => heading.toLowerCase().replace(/[^a-z0-9]+/g, '-');

function notice(guide: Guide, reference: Reference) {
  if (guide.slug === 'integrations' && tenantProfile.tasks.apiMode === 'portable')
    return 'Calendar subscriptions and outbound webhooks are unavailable on this site. You can still use the built-in calendar.';
  const connection = reference.interfaces.find((item) => item.guide === path(guide));
  if (connection && !connection.enabled)
    return `${connection.title} is unavailable on this site. The steps below apply to installations that support it.`;
  return '';
}

function referenceGuide(reference: Reference): Guide {
  return {
    slug: 'reference',
    group: 'API and agents',
    title: 'API reference',
    intro: reference.instructions,
    sections: reference.interfaces.map((item) => ({
      heading: item.title,
      text: item.enabled ? `${item.description} ${item.auth}` : 'Unavailable on this site.',
      endpoints: item.endpoints,
    })),
  };
}

function markdown(guide: Guide, reference: Reference) {
  const availability = notice(guide, reference);
  return `${[
    `# ${guide.title}`,
    `${version} · ${path(guide)}`,
    guide.intro,
    ...(availability ? [`> ${availability}`] : []),
    ...guide.sections.flatMap((section) => [
      `## ${section.heading}`,
      section.text,
      ...(section.example ? [`\`\`\`\n${section.example}\n\`\`\``] : []),
      ...(section.endpoints?.length
        ? [section.endpoints.map((route) => `- \`${route.method} ${route.path}\``).join('\n')]
        : []),
    ]),
  ].join('\n\n')}\n`;
}

function overview(reference: Reference) {
  return html`
    <div class="meta"><span>Overview</span><a href="/llms.txt">Agent index ↗</a></div>
    <h1>Tasks documentation</h1>
    <p class="intro">Plan your work, connect an app or build an agent for this Tasks site.</p>
    <div class="cards">
      <a href="/docs/start">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 6 2 2 4-4M3 15l2 2 4-4M13 6h8M13 15h8"/></svg>
        <strong>Getting started <span>→</span></strong>Create your first task and find it again.
      </a>
      <a href="/docs/reference">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16"/></svg>
        <strong>API reference <span>→</span></strong>Look up routes and authentication.
      </a>
      <a href="/docs/agents">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="7" width="18" height="14" rx="4"/><path d="M12 7V3H9M8 13v2m8-2v2"/></svg>
        <strong>Agent workflows <span>→</span></strong>Find, update and verify tasks safely.
      </a>
    </div>
    <section id="interfaces">
      <h2>Available connections</h2>
      <p>Your account controls which tasks you can access through each connection.</p>
      <div class="connections">
        ${reference.interfaces.map(
          (item) => html`
          <a href="${item.guide}"><div><strong>${item.title}</strong><p>${item.description}</p></div>
            <span class="badge ${item.enabled ? 'enabled' : ''}">${item.enabled ? 'Supported' : 'Unavailable'}</span>
          </a>`,
        )}
      </div>
    </section>
    <section id="reading">
      <h2>Docs for agents</h2>
      <p>Start with the <a href="/llms.txt">guide index</a> or fetch <a href="/llms-full.txt">all guides as text</a>. The <a href="/docs/api.json">JSON endpoint list</a> comes from the routes in this release. Each guide also has a Markdown link.</p>
    </section>`;
}

function article(guide: Guide, reference: Reference, pages: Guide[]) {
  const availability = notice(guide, reference);
  const next = pages[pages.indexOf(guide) + 1];
  return html`
    <div class="meta"><span>${guide.group}</span><a href="${path(guide)}.md">View Markdown ↗</a></div>
    <h1>${guide.title}</h1>
    <p class="intro">${guide.intro}</p>
    ${availability ? html`<aside>${availability}</aside>` : ''}
    ${guide.slug === 'reference' ? html`<a class="json" href="/docs/api.json">View endpoints as JSON ↗</a>` : ''}
    ${guide.sections.map(
      (section) => html`
      <section id="${anchor(section.heading)}">
        <h2><a href="#${anchor(section.heading)}">${section.heading}</a></h2>
        <p>${section.text}</p>
        ${section.example ? html`<pre><code>${section.example}</code></pre>` : ''}
        ${
          section.endpoints?.length
            ? html`
          <ul class="routes">
          ${section.endpoints.map((route) => html`<li><b class="${route.method}">${route.method}</b><code>${route.path}</code></li>`)}
          </ul>`
            : ''
        }
        ${section.endpoints ? html`<a class="related" href="${reference.interfaces.find((item) => item.title === section.heading)?.guide}">Read the guide →</a>` : ''}
      </section>
    `,
    )}
    <footer><a href="/llms.txt">Agent index</a> · <a href="/llms-full.txt">Full text</a>
    ${next ? html`<a class="next" href="${path(next)}">${next.title} →</a>` : ''}</footer>`;
}

function search(query: string, pages: Guide[]) {
  const words = query.toLowerCase().split(/\s+/);
  const results = pages.filter((guide) => {
    const text = [
      guide.title,
      guide.intro,
      ...guide.sections.flatMap((s) => [
        s.heading,
        s.text,
        s.example,
        ...(s.endpoints?.map((endpoint) => `${endpoint.method} ${endpoint.path}`) ?? []),
      ]),
    ]
      .join(' ')
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return html`<div class="meta">Search results</div><h1>${query}</h1>
    ${
      results.length
        ? results.map(
            (guide) =>
              html`<section><h2><a href="${path(guide)}">${guide.title} →</a></h2><p>${guide.intro}</p></section>`,
          )
        : html`<p>No guides matched. Try “due date”, “API” or “MCP”.</p>`
    }
    <footer><a href="/docs">Browse all guides</a></footer>`;
}

function navigation(pages: Guide[], current: string) {
  function link(url: string, title: string) {
    return url === current
      ? html`<a aria-current="page" href="${url}">${title}</a>`
      : html`<a href="${url}">${title}</a>`;
  }
  return html`<nav aria-label="Documentation">
    <div>${link('/docs', 'Overview')}</div>
    ${['Using Tasks', 'API and agents'].map(
      (group) => html`<div><h2>${group}</h2>
      ${pages.filter((guide) => guide.group === group).map((guide) => link(path(guide), guide.title))}
    </div>`,
    )}
    <div><h2>Machine-readable</h2><a href="/llms.txt">Guide index ↗</a><a href="/llms-full.txt">All guides as text ↗</a><a href="/docs/api.json">Endpoints JSON ↗</a></div>
  </nav>`;
}

function page(guide: Guide | undefined, query: string, reference: Reference, pages: Guide[]) {
  const nav = navigation(pages, query ? '' : guide ? path(guide) : '/docs');
  const sections = guide
    ? guide.sections.map((section) => ({ id: anchor(section.heading), title: section.heading }))
    : [
        { id: 'interfaces', title: 'Available connections' },
        { id: 'reading', title: 'Docs for agents' },
      ];
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>${query ? 'Search' : (guide?.title ?? 'Overview')} · Tasks documentation</title>
        <link rel="icon" href="/task-icon.svg">
        <link rel="stylesheet" href="/guides.css">
        <link rel="alternate" type="text/markdown" href="${guide ? `${path(guide)}.md` : '/docs.md'}">
        <link rel="alternate" type="application/json" href="/docs/api.json">
      </head>
      <body>
        <a href="#content" class="skip">Skip to content</a>
        <header><div>
          <a class="brand" href="/docs"><img src="/task-icon.svg" alt="" width="30" height="30">Tasks <span>Docs</span><small class="release">v${TASKS_RELEASE_VERSION}</small></a>
          <form action="/docs" role="search">
            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
            <input type="search" name="q" aria-label="Search guides" placeholder="Search guides and API routes…" maxlength="100" value="${query}">
          </form>
          <a class="back" href="/">Open Tasks ↗</a>
        </div></header>
        <div class="layout">
          <div class="sidebar">${nav}</div>
          <details><summary>Browse guides</summary>${nav}</details>
          <main id="content">
            ${query ? search(query, pages) : guide ? article(guide, reference, pages) : overview(reference)}
          </main>
          ${
            query
              ? ''
              : html`<nav class="outline" aria-label="On this page"><h2>On this page</h2>
            ${sections.map((section) => html`<a href="#${section.id}">${section.title}</a>`)}
          </nav>`
          }
        </div>
      </body>
    </html>`;
}

function index(pages: Guide[], reference: Reference) {
  return [
    `# ${version} documentation`,
    '> Paths are relative to this Tasks site. Use the same sign-in as the site. Features depend on this installation and your permissions.',
    '',
    '## Interfaces on this site',
    ...reference.interfaces.map(
      (item) => `- ${item.title} — ${item.enabled ? item.auth : 'unavailable'}`,
    ),
    '- [Endpoint catalog](/docs/api.json)',
    '',
    '## Guides',
    ...pages.map((guide) => `- [${guide.title}](${path(guide)}.md) — ${guide.intro}`),
    '- [Complete guide](/llms-full.txt)',
    '',
  ].join('\n');
}

// Public product text only. Authentication for task data stays on the API.
export function registerDocumentation(app: Hono<TaskAppEnv>) {
  app.on(
    'GET',
    ['/docs', '/docs/', '/docs.md', '/docs/:slug', '/llms.txt', '/llms-full.txt'],
    (c) => {
      c.header('Cache-Control', 'no-cache');
      const reference = apiReference(app, c.env);
      const pages = [referenceGuide(reference), ...guides];
      const slug = c.req.param('slug');
      if (slug === 'api.json') return c.json(reference);
      if (c.req.path === '/llms.txt') return c.text(index(pages, reference));
      if (c.req.path === '/llms-full.txt')
        return c.text(pages.map((guide) => markdown(guide, reference)).join('\n'));
      const guide = pages.find((item) => item.slug === slug?.replace(/\.md$/, ''));
      if (slug && !guide) return c.text('Guide not found. Browse /docs for available guides.', 404);
      if (c.req.path === '/docs.md' || slug?.endsWith('.md')) {
        return c.body(guide ? markdown(guide, reference) : index(pages, reference), 200, {
          'Content-Type': 'text/markdown; charset=UTF-8',
        });
      }
      const query = c.req.query('q')?.trim().slice(0, 100) ?? '';
      c.header(
        'Content-Security-Policy',
        "default-src 'none'; img-src 'self'; style-src 'self'; form-action 'self'; base-uri 'none'",
      );
      return c.html(page(guide, query, reference, pages));
    },
  );
}
