import * as Popover from '@radix-ui/react-popover';
import {
  Ban,
  CheckCircle2,
  Circle,
  CircleDashed,
  CircleDot,
  CircleSlash,
  Clock,
} from 'lucide-react';
import { useState } from 'react';
import { addLocalDays, localDate } from '../../../shared/local-date';
import type { RecurrenceRule } from '../../../shared/recurrence';
import type { Assignee, TaskPriority, TaskStatus } from '../api/types';
import { statusLabels } from '../api/types';
import { useTaskCalendar } from '../tasks/useTaskCalendar';
import { RecurrencePicker } from './RecurrencePicker';

export function StatusGlyph({ status }: { status: TaskStatus }) {
  const className = `status-glyph status-${status}`;
  if (status === 'done') return <CheckCircle2 aria-hidden="true" className={className} />;
  if (status === 'blocked') return <Ban aria-hidden="true" className={className} />;
  if (status === 'in_progress') return <CircleDot aria-hidden="true" className={className} />;
  if (status === 'review') return <Clock aria-hidden="true" className={className} />;
  if (status === 'cancelled') return <CircleSlash aria-hidden="true" className={className} />;
  if (status === 'backlog') return <CircleDashed aria-hidden="true" className={className} />;
  return <Circle aria-hidden="true" className={className} />;
}

export function StatusLabel({ status }: { status: TaskStatus }) {
  return (
    <>
      <StatusGlyph status={status} />
      {statusLabels[status]}
    </>
  );
}

export function PriorityDot({ priority }: { priority: TaskPriority | null }) {
  if (!priority) return <span className="priority-dot is-empty" />;
  return <span className={`priority-dot priority-${priority}`} />;
}

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '';
  return (first + last).toUpperCase();
}

export function Avatar({
  email,
  name,
  photoUrl,
}: {
  email?: string | null | undefined;
  name: string | null;
  photoUrl?: string | null | undefined;
}) {
  if (!name) {
    return (
      <span
        aria-label="Unassigned. No staff account is selected."
        className="avatar is-empty hover-hint hint-align-end"
        data-hint-description="No staff account is selected."
        data-hint-label="Unassigned"
        role="img"
      />
    );
  }
  return (
    <span
      aria-label={`${name}${email ? `. ${email}` : ''}`}
      className="avatar hover-hint hint-align-end"
      data-hint-description={email ?? 'Staff account'}
      data-hint-label={name}
      role="img"
    >
      {photoUrl ? <img alt="" referrerPolicy="no-referrer" src={photoUrl} /> : initials(name)}
    </span>
  );
}

/** Assignee needs type-ahead, which a menu of radio items cannot give. */
export function AssigneePicker({
  assignees,
  disabled = false,
  onSelect,
  value,
}: {
  assignees: Assignee[];
  disabled?: boolean;
  onSelect: (assignee: Assignee | null) => void;
  value: { name: string; email: string | null } | null;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');

  const label = value?.name ?? 'Unassigned';
  if (disabled) {
    return (
      <span className="property-value is-readonly">
        <Avatar email={value?.email} name={value?.name ?? null} />
        {label}
      </span>
    );
  }

  const needle = filter.trim().toLowerCase();
  const matches = needle
    ? assignees.filter(
        (assignee) =>
          assignee.name.toLowerCase().includes(needle) ||
          assignee.email.toLowerCase().includes(needle),
      )
    : assignees;

  function choose(assignee: Assignee | null) {
    onSelect(assignee);
    setOpen(false);
    setFilter('');
  }

  return (
    <Popover.Root
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setFilter('');
      }}
      open={open}
    >
      <Popover.Trigger aria-label="Assignee" className="property-value" type="button">
        <Avatar email={value?.email} name={value?.name ?? null} />
        {label}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" className="menu menu-filterable" sideOffset={4}>
          <input
            // biome-ignore lint/a11y/noAutofocus: the user deliberately opened this surface, so focusing its field is expected rather than a jump.
            autoFocus
            className="menu-filter"
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Find someone"
            value={filter}
          />
          <div className="menu-scroll">
            <button className="menu-item" onClick={() => choose(null)} type="button">
              <span className="menu-item-icon">
                <Avatar name={null} />
              </span>
              <span className="menu-item-label">Unassigned</span>
            </button>
            {matches.map((assignee) => (
              <button
                className="menu-item"
                key={assignee.email}
                onClick={() => choose(assignee)}
                type="button"
              >
                <span className="menu-item-icon">
                  <Avatar email={assignee.email} name={assignee.name} />
                </span>
                <span className="menu-item-label">{assignee.name}</span>
              </button>
            ))}
            {matches.length === 0 ? <p className="menu-empty">No one matches.</p> : null}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function isoDateOffset(offsetDays: number, now: Date = new Date(), timezone = 'UTC') {
  return addLocalDays(localDate(now, timezone), offsetDays);
}

function formatShortDate(value: string, now: Date = new Date()) {
  const date = new Date(`${value}T12:00:00`);
  const options: Intl.DateTimeFormatOptions =
    date.getFullYear() === now.getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' };
  return new Intl.DateTimeFormat(undefined, options).format(date);
}

export function DuePicker({
  recurrence,
  onRecurrenceChange,
  align = 'start',
  ariaLabel = 'Due date',
  disabled = false,
  emptyLabel = 'No due date',
  onSelect,
  value,
}: {
  recurrence?: RecurrenceRule | null;
  onRecurrenceChange?: (rule: RecurrenceRule | null) => void;
  align?: 'start' | 'center' | 'end';
  ariaLabel?: string;
  disabled?: boolean;
  emptyLabel?: string;
  onSelect: (value: string | null) => void;
  value: string | null;
}) {
  const [open, setOpen] = useState(false);
  const { timezone, now } = useTaskCalendar();
  const label = value ? formatDue(value, now, timezone) : emptyLabel;

  if (disabled) return <span className="property-value is-readonly">{label}</span>;

  function choose(next: string | null) {
    onSelect(next);
    setOpen(false);
  }

  const todayIso = isoDateOffset(0, now, timezone);
  const tomorrowIso = isoDateOffset(1, now, timezone);
  const nextWeekIso = isoDateOffset(7, now, timezone);

  return (
    <Popover.Root onOpenChange={setOpen} open={open}>
      <Popover.Trigger aria-label={ariaLabel} className="property-value" type="button">
        {label}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align={align} className="menu" sideOffset={4}>
          <button className="menu-item" onClick={() => choose(todayIso)} type="button">
            <span className="menu-item-label">Today</span>
            <span className="menu-item-hint">{formatShortDate(todayIso)}</span>
          </button>
          <button className="menu-item" onClick={() => choose(tomorrowIso)} type="button">
            <span className="menu-item-label">Tomorrow</span>
            <span className="menu-item-hint">{formatShortDate(tomorrowIso)}</span>
          </button>
          <button className="menu-item" onClick={() => choose(nextWeekIso)} type="button">
            <span className="menu-item-label">Next week</span>
            <span className="menu-item-hint">{formatShortDate(nextWeekIso)}</span>
          </button>
          {onRecurrenceChange ? (
            <RecurrencePicker value={recurrence ?? null} onChange={onRecurrenceChange} />
          ) : null}
          <label className="menu-date">
            <span>Pick a date</span>
            <input
              onChange={(event) => choose(event.target.value || null)}
              type="date"
              value={value ?? ''}
            />
          </label>
          {value ? (
            <button className="menu-item is-danger" onClick={() => choose(null)} type="button">
              <span className="menu-item-label">Clear due date</span>
            </button>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function formatDue(value: string, now: Date = new Date(), timezone = 'UTC') {
  if (value === isoDateOffset(0, now, timezone)) return 'Today';
  if (value === isoDateOffset(1, now, timezone)) return 'Tomorrow';
  if (value === isoDateOffset(-1, now, timezone)) return 'Yesterday';
  return formatShortDate(value, now);
}

export function formatDueLong(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(`${value}T12:00:00`));
}

export type DueTone = 'overdue' | 'today' | 'tomorrow' | 'upcoming' | null;

export function dueTone(
  dueDate: string | null,
  status: TaskStatus,
  now: Date = new Date(),
  timezone = 'UTC',
): DueTone {
  if (!dueDate || status === 'done' || status === 'cancelled') return null;
  const today = isoDateOffset(0, now, timezone);
  if (dueDate < today) return 'overdue';
  if (dueDate === today) return 'today';
  if (dueDate === isoDateOffset(1, now, timezone)) return 'tomorrow';
  return 'upcoming';
}

export function isOverdue(dueDate: string | null, status: TaskStatus) {
  return dueTone(dueDate, status) === 'overdue';
}
