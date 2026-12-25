import { TASK_WORKFLOW_STATES } from './task-domain';

/** Pure, bounded filter language. Dates are calendar dates in the caller's chosen timezone. */
export type FilterNode =
  | { type: 'and' | 'or'; left: FilterNode; right: FilterNode }
  | { type: 'not'; child: FilterNode }
  | { type: 'predicate'; field: string; value: string };
export class FilterQueryError extends Error {
  constructor(
    message: string,
    public readonly offset: number,
  ) {
    super(`${message} at character ${offset}.`);
    this.name = 'FilterQueryError';
  }
}
export function parseFilterQuery(query: string): FilterNode {
  if (query.length > 2048) throw new FilterQueryError('Keep the query under 2049 characters', 2048);
  let pos = 0;
  const ws = () => {
    while (/\s/.test(query[pos] ?? '') && pos < query.length) pos++;
  };
  const fail = (message: string): never => {
    throw new FilterQueryError(message, pos);
  };
  function primary(depth: number): FilterNode {
    if (depth > 32) return fail('Too many nested expressions');
    ws();
    if (query[pos] === '!') {
      pos++;
      return { type: 'not', child: primary(depth + 1) };
    }
    if (query[pos] === '(') {
      pos++;
      const child = or(depth + 1);
      ws();
      if (query[pos] !== ')') return fail('Expected a closing parenthesis');
      pos++;
      return child;
    }
    const start = pos;
    let raw = '';
    let quote = false;
    while (pos < query.length) {
      const ch = query[pos] ?? '';
      if (ch === '"') {
        quote = !quote;
        pos++;
        continue;
      }
      if (!quote && /[&|!()]/.test(ch)) break;
      raw += ch;
      pos++;
    }
    if (quote) return fail('Close the quoted text');
    raw = raw.trim();
    if (!raw) {
      pos = start;
      return fail('Expected a filter, such as today or @label');
    }
    const low = raw.toLowerCase();
    if (/^p[1-4]$/.test(low))
      return {
        type: 'predicate',
        field: 'priority',
        value:
          ({ p1: 'high', p2: 'medium', p3: 'low', p4: 'none' } as Record<string, string>)[low] ??
          'none',
      };
    if (['today', 'tomorrow', 'overdue', 'no date', 'next 7 days'].includes(low))
      return { type: 'predicate', field: 'date', value: low };
    if (raw[0] === '@' || raw[0] === '#') {
      if (raw.length === 1) return fail('Enter a name after the prefix');
      return {
        type: 'predicate',
        field: raw[0] === '@' ? 'label' : 'project',
        value: raw.slice(1).toLowerCase(),
      };
    }
    const colon = raw.indexOf(':');
    if (colon >= 0) {
      const field = raw.slice(0, colon).toLowerCase();
      const value = raw
        .slice(colon + 1)
        .trim()
        .toLowerCase();
      if (
        !['priority', 'status', 'assigned', 'search', 'type', 'sprint', 'epic', 'points'].includes(
          field,
        )
      )
        return fail(`Unknown filter “${field.slice(0, 48)}”`);
      if (!value) return fail(`Enter a value for ${field}`);
      if (field === 'priority' && !['high', 'medium', 'low', 'critical', 'none'].includes(value))
        return fail('Use priority high, medium, low, critical or none');
      if (field === 'status' && !TASK_WORKFLOW_STATES.some((status) => status === value))
        return fail('Unknown task status');
      if (field === 'type' && !['epic', 'story', 'task', 'bug', 'subtask'].includes(value))
        return fail('Use type epic, story, task, bug or subtask');
      if (field === 'points' && value !== 'none' && !/^(?:[<>]=?)?(?:0|[1-9]\d{0,3})$/.test(value))
        return fail('Use points:none or a number such as points:5 or points:>3');
      if (
        field === 'assigned' &&
        !['me', 'none', 'agent', 'human'].includes(value) &&
        !/^\S+@\S+\.\S+$/.test(value)
      )
        return fail('Use assigned:me, assigned:none, assigned:agent, assigned:human or an email');
      return { type: 'predicate', field, value };
    }
    return { type: 'predicate', field: 'search', value: low };
  }
  function and(depth: number): FilterNode {
    let left = primary(depth);
    ws();
    while (query[pos] === '&') {
      pos++;
      left = { type: 'and', left, right: primary(depth + 1) };
      ws();
    }
    return left;
  }
  function or(depth: number): FilterNode {
    let left = and(depth);
    ws();
    while (query[pos] === '|') {
      pos++;
      left = { type: 'or', left, right: and(depth + 1) };
      ws();
    }
    return left;
  }
  const result = or(0);
  ws();
  if (pos !== query.length) return fail('Unexpected character');
  return result;
}
export type FilterTask = {
  title: string;
  description?: string;
  priority: string | null;
  status: string;
  dueDate: string | null;
  issueType?: string;
  issueKey?: string | null;
  reference?: string;
  storyPoints?: number | null;
  sprint?: { key: string; name: string; state?: string } | null;
  sprints?: readonly { key: string; name: string; state?: string; status?: string }[];
  epic?: { key: string; reference?: string; issueKey?: string | null; title?: string } | null;
  assignee?: { email: string | null } | null;
  labels?: readonly { name: string; slug?: string }[];
  tags?: readonly string[];
  labelSlugs?: readonly string[];
  project?: { key: string; name: string };
  projects?: readonly { key: string; name: string }[];
  placements?: readonly { key: string; name: string }[];
};
export function matchesLabel(task: FilterTask, value: string) {
  const label = value.toLowerCase();
  return (
    (task.labels ?? []).some(
      (entry) => entry.slug?.toLowerCase() === label || entry.name.toLowerCase() === label,
    ) ||
    (task.labelSlugs ?? []).some((slug) => slug.toLowerCase() === label) ||
    (task.tags ?? []).some((tag) => tag.toLowerCase() === label)
  );
}

export const needsMeExcludedStatuses = ['backlog', 'done', 'cancelled'] as const;
export const needsMeExcludedLabels = ['agent-context', 'parking-lot', 'waiting-hold'] as const;
export const needsMeQuery = parseFilterQuery(
  [
    'assigned:me',
    ...needsMeExcludedStatuses.map((status) => `!status:${status}`),
    ...needsMeExcludedLabels.map((label) => `!@${label}`),
  ].join(' & '),
);

export function evaluateFilterQuery(
  node: FilterNode,
  task: FilterTask,
  context: {
    agentEmail?: string | undefined;
    currentEmail?: string | undefined;
    today?: string | undefined;
  } = {},
): boolean {
  const today = context.today ?? new Date().toISOString().slice(0, 10);
  const day = (n: number) => {
    const date = new Date(`${today}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + n);
    return date.toISOString().slice(0, 10);
  };
  function match(n: FilterNode): boolean {
    if (n.type === 'and') return match(n.left) && match(n.right);
    if (n.type === 'or') return match(n.left) || match(n.right);
    if (n.type === 'not') return !match(n.child);
    if (n.type !== 'predicate') return false;
    const { field, value } = n;
    if (field === 'priority') return (task.priority ?? 'none') === value;
    if (field === 'status') return task.status === value;
    if (field === 'type') return (task.issueType ?? 'task').toLowerCase() === value;
    if (field === 'points') {
      if (value === 'none') return task.storyPoints === null || task.storyPoints === undefined;
      if (task.storyPoints === null || task.storyPoints === undefined) return false;
      if (value.startsWith('>=')) return task.storyPoints >= Number(value.slice(2));
      if (value.startsWith('<=')) return task.storyPoints <= Number(value.slice(2));
      if (value.startsWith('>')) return task.storyPoints > Number(value.slice(1));
      if (value.startsWith('<')) return task.storyPoints < Number(value.slice(1));
      return task.storyPoints === Number(value);
    }
    if (field === 'sprint') {
      const sprints = [
        ...(task.sprint ? [task.sprint] : []),
        ...(task.sprints ?? []).filter((entry) => entry.key !== task.sprint?.key),
      ];
      if (value === 'none') return sprints.length === 0;
      if (value === 'active')
        return sprints.some(
          (s) => s.state === 'active' || ('status' in s && s.status === 'active'),
        );
      if (value === 'planned') return sprints.some((s) => s.state === 'planned');
      return sprints.some((s) => s.key.toLowerCase() === value || s.name.toLowerCase() === value);
    }
    if (field === 'epic') {
      if (value === 'none') return !task.epic;
      if (!task.epic) return false;
      return (
        task.epic.key.toLowerCase() === value ||
        task.epic.reference?.toLowerCase() === value ||
        task.epic.issueKey?.toLowerCase() === value ||
        task.epic.title?.toLowerCase() === value
      );
    }
    if (field === 'search')
      return `${task.title} ${task.description ?? ''} ${task.issueKey ?? ''} ${task.reference ?? ''}`
        .toLowerCase()
        .includes(value);
    if (field === 'label') return matchesLabel(task, value);
    if (field === 'project')
      return [
        ...(task.projects ?? []),
        ...(task.placements ?? []),
        ...(task.project ? [task.project] : []),
      ].some((p) => p.key.toLowerCase() === value || p.name.toLowerCase() === value);
    if (field === 'assigned') {
      const email = task.assignee?.email?.toLowerCase();
      if (value === 'agent') return !!email && email === context.agentEmail?.toLowerCase();
      if (value === 'human') return !!email && email !== context.agentEmail?.toLowerCase();
      return value === 'none'
        ? !email
        : value === 'me'
          ? !!context.currentEmail && email === context.currentEmail.toLowerCase()
          : email === value;
    }
    if (field === 'date') {
      if (value === 'no date') return !task.dueDate;
      if (!task.dueDate) return false;
      const due = task.dueDate.slice(0, 10);
      if (value === 'today') return due === today;
      if (value === 'tomorrow') return due === day(1);
      if (value === 'overdue') return !['done', 'cancelled'].includes(task.status) && due < today;
      return due >= today && due <= day(7);
    }
    return false;
  }
  return match(node);
}
