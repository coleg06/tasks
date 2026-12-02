import type { TaskSummary } from '../api/types';

export const taskSorts = [
  'smart',
  'manual',
  'due_asc',
  'due_desc',
  'created_desc',
  'created_asc',
  'owner_asc',
  'owner_desc',
  'updated_desc',
  'title_asc',
  'title_desc',
] as const;

export type TaskSort = (typeof taskSorts)[number];

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function compareNullable(left: string | null, right: string | null, direction: 'asc' | 'desc') {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  const compared = collator.compare(left, right);
  return direction === 'asc' ? compared : -compared;
}

function owner(task: TaskSummary) {
  const value = task.assignee?.name.trim() || task.assignee?.email?.trim();
  return value || null;
}

function tieBreak(left: TaskSummary, right: TaskSummary) {
  const title = collator.compare(left.title, right.title);
  return title || right.seq - left.seq;
}

/** Sort a copy so React Query's cached API response is never mutated. */
export function sortTasks(tasks: TaskSummary[], sort: TaskSort): TaskSummary[] {
  if (sort === 'smart') return [...tasks];

  return [...tasks].sort((left, right) => {
    let compared = 0;
    if (sort === 'manual') {
      const a = left.manualSortKey ?? null;
      const b = right.manualSortKey ?? null;
      compared = a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1;
    }
    if (sort === 'due_asc' || sort === 'due_desc') {
      const date = compareNullable(
        left.dueDate,
        right.dueDate,
        sort === 'due_asc' ? 'asc' : 'desc',
      );
      if (date) return date;
      const leftTime = left.dueTime ?? '';
      const rightTime = right.dueTime ?? '';
      if (leftTime !== rightTime) return leftTime < rightTime ? -1 : 1;
      const leftZone = left.dueTimezone ?? '';
      const rightZone = right.dueTimezone ?? '';
      if (leftZone !== rightZone) return leftZone < rightZone ? -1 : 1;
      return (
        (!leftTime && compareNullable(left.createdAt, right.createdAt, 'desc')) ||
        right.seq - left.seq
      );
    }
    if (sort === 'created_desc')
      compared = compareNullable(left.createdAt, right.createdAt, 'desc');
    if (sort === 'created_asc') compared = compareNullable(left.createdAt, right.createdAt, 'asc');
    if (sort === 'owner_asc') compared = compareNullable(owner(left), owner(right), 'asc');
    if (sort === 'owner_desc') compared = compareNullable(owner(left), owner(right), 'desc');
    if (sort === 'updated_desc')
      compared = compareNullable(left.updatedAt, right.updatedAt, 'desc');
    if (sort === 'title_asc') compared = collator.compare(left.title, right.title);
    if (sort === 'title_desc') compared = collator.compare(right.title, left.title);
    return compared || (sort === 'manual' ? 0 : tieBreak(left, right));
  });
}

/** Agenda defaults ignore status/priority while preserving stable all-day ordering. */
export function sortCalendarTasks(tasks: TaskSummary[]): TaskSummary[] {
  return [...tasks].sort((left, right) => {
    if (left.dueDate !== right.dueDate) {
      if (!left.dueDate) return 1;
      if (!right.dueDate) return -1;
      return left.dueDate < right.dueDate ? -1 : 1;
    }
    const leftTime = left.dueTime ?? '';
    const rightTime = right.dueTime ?? '';
    if (leftTime !== rightTime) return leftTime < rightTime ? -1 : 1;
    const leftZone = left.dueTimezone ?? '';
    const rightZone = right.dueTimezone ?? '';
    if (leftZone !== rightZone) return leftZone < rightZone ? -1 : 1;
    const sequence = leftTime ? right.seq - left.seq : left.seq - right.seq;
    if (sequence) return sequence;
    return left.key === right.key ? 0 : left.key < right.key ? -1 : 1;
  });
}
