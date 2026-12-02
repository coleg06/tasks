import { localDate } from '../../../shared/local-date';
import type { TaskPriority } from '../api/types';

const priorityTokens: Record<string, TaskPriority> = {
  critical: 'critical',
  p1: 'high',
  high: 'high',
  p2: 'medium',
  medium: 'medium',
  med: 'medium',
  p3: 'low',
  low: 'low',
};

const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const shortWeekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function isoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

function resolveDate(token: string, timezone: string): string | null {
  const value = token.toLowerCase();
  const today = new Date(`${localDate(new Date(), timezone)}T12:00:00Z`);
  if (value === 'today' || value === 'tod') return isoDate(today);
  if (value === 'tomorrow' || value === 'tom') {
    today.setUTCDate(today.getUTCDate() + 1);
    return isoDate(today);
  }
  if (value === 'nextweek') {
    today.setUTCDate(today.getUTCDate() + 7);
    return isoDate(today);
  }
  const weekday = weekdays.includes(value) ? weekdays.indexOf(value) : shortWeekdays.indexOf(value);
  if (weekday >= 0) {
    const delta = (weekday - today.getUTCDay() + 7) % 7 || 7;
    today.setUTCDate(today.getUTCDate() + delta);
    return isoDate(today);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return null;
}

/**
 * Parses inline tokens out of the title as it is typed:
 *   !high      priority
 *   >friday    due date
 *   @name      assignee, matched against the project's members
 */
export function parseComposerInput(
  raw: string,
  assignees: { email: string; name: string }[],
  timezone = 'UTC',
): {
  title: string;
  priority: TaskPriority | null;
  dueDate: string | null;
  assigneeEmail: string | null;
} {
  let priority: TaskPriority | null = null;
  let dueDate: string | null = null;
  let assigneeEmail: string | null = null;

  const words = raw.split(/\s+/);
  const kept: string[] = [];

  for (const word of words) {
    if (word.startsWith('!') && priorityTokens[word.slice(1).toLowerCase()]) {
      priority = priorityTokens[word.slice(1).toLowerCase()] as TaskPriority;
      continue;
    }
    if (word.startsWith('>')) {
      const parsed = resolveDate(word.slice(1), timezone);
      if (parsed) {
        dueDate = parsed;
        continue;
      }
    }
    if (word.startsWith('@') && word.length > 1) {
      const needle = word.slice(1).toLowerCase();
      const match = assignees.find(
        (assignee) =>
          assignee.name.toLowerCase().replace(/\s+/g, '').startsWith(needle) ||
          assignee.email.toLowerCase().startsWith(needle),
      );
      if (match) {
        assigneeEmail = match.email;
        continue;
      }
    }
    kept.push(word);
  }

  return { title: kept.join(' ').trim(), priority, dueDate, assigneeEmail };
}
