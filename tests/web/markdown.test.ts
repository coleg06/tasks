// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Markdown, safeMarkdownUrl, toggleChecklist } from '../../web/src/ui/Markdown';

describe('safe Markdown', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  function render(source: string, onChecklistChange?: (value: string) => void, disabled = false) {
    act(() => root.render(createElement(Markdown, { source, onChecklistChange, disabled })));
  }
  it('renders headings, paragraphs, emphasis, code, ordered and bullet lists, and readable mentions', () => {
    render(
      '# One\n## Two\n### Three\n\n**bold** *italic* ~~gone~~ `code` @alex@example.test\n\n- bullet\n1. numbered\n\n```js\n<script>example</script>\n```',
    );
    for (const selector of [
      'h1',
      'h2',
      'h3',
      'strong',
      'em',
      'del',
      'code',
      'ul li',
      'ol li',
      'pre code',
    ])
      expect(container.querySelector(selector)).not.toBeNull();
    expect(container.textContent).toContain('@alex@example.test');
    expect(container.querySelector('pre')?.textContent).toBe('<script>example</script>');
  });
  it('keeps raw HTML as text and rejects script, data, relative and obfuscated protocols', () => {
    render(
      '<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n[bad](javascript:alert) [data](data:text/html,evil) [relative](//evil.test)',
    );
    expect(container.querySelector('script, img, a')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script>');
    for (const value of [
      'javascript:alert(1)',
      'data:text/html,x',
      '//example.test',
      '/path',
      'java\nscript:alert',
      'https:\u0000//example.test',
      'javascript&#58;alert',
      ' https://example.test',
    ])
      expect(safeMarkdownUrl(value)).toBeUndefined();
  });
  it('allows only explicit web and mail links and opens them safely', () => {
    render('[web](https://example.test/path) [mail](mailto:alex@example.test) http://example.test');
    const links = [...container.querySelectorAll('a')];
    expect(links).toHaveLength(3);
    for (const link of links) {
      expect(link.target).toBe('_blank');
      expect(link.rel).toBe('noopener noreferrer');
    }
  });
  it('toggles only the clicked source checklist, keeping fenced code and CRLF intact', () => {
    const source = '```\r\n- [ ] code\r\n```\r\n- [ ] First\r\n- [X] Second';
    const change = vi.fn();
    render(source, change);
    const boxes = container.querySelectorAll<HTMLInputElement>('input');
    expect(boxes).toHaveLength(2);
    expect(boxes[1]?.checked).toBe(true);
    act(() => boxes[0]?.click());
    expect(change).toHaveBeenCalledWith(source.replace('- [ ] First', '- [x] First'));
    expect(toggleChecklist(source, 4)).toBe(source.replace('- [X] Second', '- [ ] Second'));
  });
  it('updates ordered checklists and bullet markers with extra whitespace', () => {
    const source = '1. [ ] Ordered\n+   [X] Bullet';
    const change = vi.fn();
    render(source, change);
    const boxes = container.querySelectorAll<HTMLInputElement>('input');
    expect(boxes).toHaveLength(2);
    act(() => boxes[0]?.click());
    expect(change).toHaveBeenLastCalledWith(source.replace('1. [ ]', '1. [x]'));
    act(() => boxes[1]?.click());
    expect(change).toHaveBeenLastCalledWith(source.replace('+   [X]', '+   [ ]'));
  });
  it('disables checklists without edit permission and while saving', () => {
    render('- [ ] Read only');
    expect(container.querySelector('input')?.disabled).toBe(true);
    const change = vi.fn();
    render('- [ ] Saving', change, true);
    act(() => container.querySelector('input')?.click());
    expect(change).not.toHaveBeenCalled();
  });
});
