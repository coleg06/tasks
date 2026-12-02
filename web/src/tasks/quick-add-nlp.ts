import type { Assignee, Project, TaskEffort, TaskPriority } from '../api/types';

export type QuickAddToken = {
  id: string;
  start: number;
  end: number;
  text: string;
  kind: 'project' | 'dueDate' | 'priority' | 'assigneeEmail' | 'effort';
  value: string;
};
export type QuickAddOptions = {
  now?: Date;
  projects?: Project[];
  projectKey?: string;
  assignees?: Assignee[];
  assigneesByProject?: Record<string, Assignee[]>;
  priorities?: readonly TaskPriority[];
  dismissed?: readonly string[];
};
const normalize = (value: string) => value.toLowerCase().replace(/[\s_-]/g, '');
function score(query: string, labels: string[]) {
  const needle = normalize(query);
  return Math.max(
    ...labels.map((label) => {
      const value = normalize(label);
      if (!needle) return 1;
      if (value === needle) return 4;
      if (value.startsWith(needle)) return 3;
      if (value.includes(needle)) return 2;
      let index = 0;
      for (const letter of value) if (letter === needle[index]) index++;
      return index === needle.length ? 1 : 0;
    }),
  );
}
export function fuzzyMatches<T>(items: T[], query: string, labels: (item: T) => string[]): T[] {
  return items
    .map((item) => ({ item, score: score(query, labels(item)) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}
function uniqueMatch<T>(items: T[], query: string, labels: (item: T) => string[]) {
  const matches = fuzzyMatches(items, query, labels);
  const first = matches[0];
  const second = matches[1];
  return first && (!second || score(query, labels(first)) > score(query, labels(second)))
    ? first
    : undefined;
}
const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const iso = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** Calendar arithmetic uses local dates, including across DST and year boundaries. */
export function resolveQuickAddDate(text: string, now = new Date()): string | null {
  const value = text.toLowerCase().replace(/^>/, '').trim();
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const add = (days: number) => {
    date.setDate(date.getDate() + days);
    return iso(date);
  };
  if (/^(today|tod)$/.test(value)) return iso(date);
  if (/^(tomorrow|tom)$/.test(value)) return add(1);
  if (/^next ?week$/.test(value)) return add(7);
  if (/^(end of week|eow)$/.test(value)) return add((7 - date.getDay()) % 7);
  if (/^(end of month|eom)$/.test(value)) {
    date.setMonth(date.getMonth() + 1, 0);
    return iso(date);
  }
  const relative = /^in (\d+) (days?|weeks?)$/.exec(value);
  if (relative) {
    const days = Number(relative[1]) * (relative[2]?.startsWith('week') ? 7 : 1);
    return days <= 365000 ? add(days) : null;
  }
  const weekday =
    /^(next )?(sun(day)?|mon(day)?|tue(sday)?|wed(nesday)?|thu(rsday)?|fri(day)?|sat(urday)?)$/.exec(
      value,
    );
  if (weekday)
    return add((weekdays.indexOf(weekday[2]?.slice(0, 3) ?? '') - date.getDay() + 7) % 7 || 7);
  let year = date.getFullYear();
  let month: number;
  let day: number;
  const absolute = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (absolute) {
    year = Number(absolute[1]);
    month = Number(absolute[2]) - 1;
    day = Number(absolute[3]);
  } else {
    const named = /^([a-z]{3}) (\d{1,2})$/.exec(value);
    const reversed = /^(\d{1,2}) ([a-z]{3})$/.exec(value);
    if (!named && !reversed) return null;
    month = months.indexOf((named?.[1] ?? reversed?.[2]) as string);
    day = Number(named?.[2] ?? reversed?.[1]);
  }
  if (month < 0 || month > 11 || day < 1 || day > 31 || year < 100) return null;
  let candidate = new Date(year, month, day);
  if (candidate.getMonth() !== month || candidate.getDate() !== day) return null;
  if (!absolute && candidate < date) candidate = new Date(year + 1, month, day);
  return candidate.getMonth() === month && candidate.getDate() === day ? iso(candidate) : null;
}
const datePattern =
  /(?:^|\s)>?(?:next\s+(?:week|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)|in\s+\d+\s+(?:days?|weeks?)|end of (?:week|month)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+\d{1,2}|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\d{4}-\d{2}-\d{2}|today|tomorrow|tod|tom|nextweek|eow|eom|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)(?=\s|$)/gi;

export function parseQuickAddInput(raw: string, options: QuickAddOptions = {}) {
  const tokens: QuickAddToken[] = [];
  const quoted = [...raw.matchAll(/"[^"\n]*"|'[^'\n]*'/g)].map((match) => [
    match.index,
    match.index + match[0].length,
  ]);
  // Recurrence has no persistence API yet. Preserve its date words literally too.
  const recurrence = [
    ...raw.matchAll(
      /\bevery!?\s+(?:(?:other|\d+(?:st|nd|rd|th)?)\s+)?(?:day|week|month|year|weekday|weekend|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)(?:s)?\b/gi,
    ),
  ].map((match) => [match.index, match.index + match[0].length]);
  const add = (start: number, text: string, kind: QuickAddToken['kind'], value: string) => {
    const end = start + text.length;
    const id = `${start}:${end}:${text}`;
    if (
      options.dismissed?.includes(id) ||
      [...quoted, ...recurrence].some(([a, b]) => start >= (a ?? 0) && start < (b ?? 0))
    )
      return;
    tokens.push({ id, start, end, text, kind, value });
  };
  const projects = (options.projects ?? []).filter(
    (project) => project.canCreateTask && project.canEditTasks,
  );
  const words = [...raw.matchAll(/\S+/g)];
  for (const match of words) {
    if (!match[0].startsWith('#') || match[0].length < 2) continue;
    const project = uniqueMatch(projects, match[0].slice(1), (item) => [item.key, item.name]);
    if (project) add(match.index, match[0], 'project', project.key);
  }
  const projectKey =
    tokens.filter((token) => token.kind === 'project').at(-1)?.value ?? options.projectKey ?? null;
  const assignees = options.assigneesByProject?.[projectKey ?? ''] ?? options.assignees ?? [];
  const priorities: Record<string, TaskPriority> = {
    p1: 'high',
    high: 'high',
    p2: 'medium',
    medium: 'medium',
    med: 'medium',
    p3: 'low',
    low: 'low',
    critical: 'critical',
  };
  for (const match of words) {
    const word = match[0];
    const lower = word.toLowerCase();
    const priority = priorities[lower.replace(/^!/, '')];
    if (
      (lower.startsWith('!') || /^p[123]$/.test(lower)) &&
      priority &&
      (options.priorities ?? ['high', 'medium', 'low']).includes(priority)
    )
      add(match.index, word, 'priority', priority);
    if (/^[@+].+/.test(word)) {
      const assignee = uniqueMatch(assignees, word.slice(1), (item) => [item.name, item.email]);
      if (assignee) add(match.index, word, 'assigneeEmail', assignee.email);
    }
    const effort = /^~(small|med|medium|large)$/.exec(lower);
    if (effort)
      add(match.index, word, 'effort', effort[1] === 'med' ? 'medium' : (effort[1] as string));
  }
  for (const match of raw.matchAll(datePattern)) {
    const text = match[0].trim();
    // A deadline is distinct from the scheduled date supported by today's API.
    const start = match.index + match[0].length - text.length;
    if (/\bdeadline(?:\s+(?:on|is))?\s*[:=]?\s*$/i.test(raw.slice(0, start))) continue;
    const date = resolveQuickAddDate(text.replace(/\s+/g, ' '), options.now);
    if (date) add(match.index + match[0].length - text.length, text, 'dueDate', date);
  }
  tokens.sort((a, b) => a.start - b.start);
  let title = '';
  let cursor = 0;
  for (const token of tokens) {
    title += raw.slice(cursor, token.start);
    cursor = token.end;
  }
  title += raw.slice(cursor);
  const last = (kind: QuickAddToken['kind']) =>
    tokens.filter((token) => token.kind === kind).at(-1)?.value ?? null;
  return {
    title: title.replace(/\s+/g, ' ').trim(),
    tokens,
    projectKey,
    dueDate: last('dueDate'),
    priority: last('priority') as TaskPriority | null,
    assigneeEmail: last('assigneeEmail'),
    effort: last('effort') as TaskEffort | null,
  };
}
