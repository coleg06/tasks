import { Fragment, type ReactNode } from 'react';

/** Only absolute web and mail links are actionable; HTML is always React text. */
export function safeMarkdownUrl(value: string): string | undefined {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: reject URL control characters before parsing.
  if (!/^(https?:|mailto:)/i.test(value) || /[\s\u0000-\u001f\u007f]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? value : undefined;
  } catch {
    return undefined;
  }
}

function inline(text: string, depth = 0): ReactNode {
  if (depth > 12) return text;
  const pattern =
    /(`[^`\n]+`|\[[^\]\n]+\]\([^\s)]*\)|https?:\/\/[^\s<>]+|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*)/g;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const token = match[0];
    nodes.push(text.slice(cursor, match.index));
    let node: ReactNode = token;
    if (token.startsWith('`')) node = <code>{token.slice(1, -1)}</code>;
    else if (token.startsWith('**'))
      node = <strong>{inline(token.slice(2, -2), depth + 1)}</strong>;
    else if (token.startsWith('~~')) node = <del>{inline(token.slice(2, -2), depth + 1)}</del>;
    else if (token.startsWith('*')) node = <em>{inline(token.slice(1, -1), depth + 1)}</em>;
    else {
      const link = /^\[([^\]]+)\]\((.*)\)$/.exec(token);
      const label = link?.[1] ?? token;
      const href = safeMarkdownUrl(link?.[2] ?? token);
      node = href ? (
        <a href={href} rel="noopener noreferrer" target="_blank">
          {label}
        </a>
      ) : (
        label
      );
    }
    nodes.push(<Fragment key={match.index}>{node}</Fragment>);
    cursor = match.index + token.length;
  }
  nodes.push(text.slice(cursor));
  return nodes;
}

/** Edits exactly one source line, retaining whitespace, line endings, and other markers. */
export function toggleChecklist(source: string, lineIndex: number) {
  const lines = source.split('\n');
  lines[lineIndex] = (lines[lineIndex] ?? '').replace(
    /^(\s*(?:[-*+]|\d+\.)\s+\[)([ xX])(\])/,
    (_, before, checked, after) => `${before}${checked === ' ' ? 'x' : ' '}${after}`,
  );
  return lines.join('\n');
}

export function Markdown({
  source,
  onChecklistChange,
  disabled = false,
}: {
  source: string;
  onChecklistChange?: ((source: string) => void) | undefined;
  disabled?: boolean;
}) {
  const lines = source.split('\n');
  const blocks: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const start = index;
    const line = (lines[index] ?? '').replace(/\r$/, '');
    if (!line.trim()) {
      index++;
      continue;
    }
    if (/^\s*```/.test(line)) {
      const code: string[] = [];
      index++;
      while (index < lines.length && !/^\s*```/.test(lines[index] ?? ''))
        code.push((lines[index++] ?? '').replace(/\r$/, ''));
      index++;
      blocks.push(
        <pre key={start}>
          <code>{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      const Tag = `h${heading[1]?.length}` as 'h1' | 'h2' | 'h3';
      blocks.push(<Tag key={start}>{inline(heading[2] ?? '')}</Tag>);
      index++;
      continue;
    }
    const list = /^\s*([-*+]|\d+\.)\s+(.*)$/.exec(line);
    if (list) {
      const ordered = /\d/.test(list[1] ?? '');
      const items: ReactNode[] = [];
      while (index < lines.length) {
        const item = /^\s*([-*+]|\d+\.)\s+(.*)\r?$/.exec(lines[index] ?? '');
        if (!item || /\d/.test(item[1] ?? '') !== ordered) break;
        const lineIndex = index++;
        const body = item[2] ?? '';
        const checklist = /^\[([ xX])\]\s+(.*)$/.exec(body);
        items.push(
          <li key={lineIndex}>
            {checklist ? (
              <label className="markdown-checklist">
                <input
                  type="checkbox"
                  checked={checklist[1] !== ' '}
                  disabled={disabled || !onChecklistChange}
                  onChange={() => onChecklistChange?.(toggleChecklist(source, lineIndex))}
                />{' '}
                <span>{inline(checklist[2] ?? '')}</span>
              </label>
            ) : (
              inline(body)
            )}
          </li>,
        );
      }
      const Tag = ordered ? 'ol' : 'ul';
      blocks.push(<Tag key={start}>{items}</Tag>);
      continue;
    }
    const paragraph: string[] = [line];
    index++;
    while (
      index < lines.length &&
      lines[index]?.trim() &&
      !/^\s*(```|#{1,3}\s|[-*+]\s|\d+\.\s)/.test(lines[index] ?? '')
    )
      paragraph.push((lines[index++] ?? '').replace(/\r$/, ''));
    blocks.push(<p key={start}>{inline(paragraph.join('\n'))}</p>);
  }
  return <div className="markdown">{blocks}</div>;
}
