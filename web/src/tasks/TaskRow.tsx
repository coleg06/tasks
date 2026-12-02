import { tenantProfile } from '../../../shared/tenant-profile';
import { usePatchTask } from '../api/queries';
import type { TaskPriority, TaskStatus, TaskSummary } from '../api/types';
import { priorityLabels, statusLabels, statusOrder } from '../api/types';
import {
  Avatar,
  DuePicker,
  dueTone,
  formatDue,
  formatDueLong,
  PriorityDot,
  StatusGlyph,
} from '../ui/fields';
import { PropertyMenu } from '../ui/PropertyMenu';
import { taskStatusHelp } from '../ui/statusHelp';
import { useTaskCalendar } from './useTaskCalendar';

const statusOptions = statusOrder.map((status) => ({
  value: status,
  label: statusLabels[status],
  icon: <StatusGlyph status={status} />,
}));

const priorityOptions: { value: TaskPriority | ''; label: string; icon: React.ReactNode }[] = [
  ...(tenantProfile.tasks.allowsUnprioritized
    ? [{ value: '' as const, label: 'None', icon: <PriorityDot priority={null} /> }]
    : []),
  ...tenantProfile.tasks.priorities.map((value) => ({
    value,
    label: priorityLabels[value],
    icon: <PriorityDot priority={value} />,
  })),
];

/**
 * The single row implementation. At rest it shows information only; controls
 * appear on hover or when used. Everything here is one line, 40px tall.
 */
export function TaskRow({
  canEdit,
  hideProject = false,
  isFocused,
  isOpen,
  onOpen,
  task,
}: {
  canEdit: boolean;
  hideProject?: boolean;
  isFocused: boolean;
  isOpen: boolean;
  onOpen: (key: string) => void;
  task: TaskSummary;
}) {
  const patch = usePatchTask();
  const { now, timezone } = useTaskCalendar();
  const tone = dueTone(task.dueDate, task.status, now, timezone);
  const statusHelp = taskStatusHelp[task.status];
  const dueLabel = task.dueDate ? `Due ${formatDueLong(task.dueDate)}` : 'No due date';
  const dueDescription =
    tone === 'overdue'
      ? 'This task is overdue.'
      : tone === 'today'
        ? 'Due today.'
        : tone === 'tomorrow'
          ? 'Due tomorrow.'
          : 'Task deadline';
  const priorityLabel = task.priority ? `${priorityLabels[task.priority]} priority` : 'No priority';
  const priorityDescription = task.priority
    ? task.priority === 'critical'
      ? 'Needs immediate attention before other work.'
      : task.priority === 'high'
        ? 'Needs attention before medium and low priority work.'
        : task.priority === 'medium'
          ? 'Normal priority.'
          : 'Can follow higher-priority work.'
    : 'No priority has been set.';

  const className = [
    'task-row',
    hideProject ? 'is-project-hidden' : '',
    isOpen ? 'is-open' : '',
    isFocused ? 'is-focused' : '',
    task.status === 'done' || task.status === 'cancelled' ? 'is-done' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const dueClassName = [
    'task-row-due',
    tone === 'overdue'
      ? 'is-overdue'
      : tone === 'today'
        ? 'is-today'
        : tone === 'tomorrow'
          ? 'is-tomorrow'
          : '',
    'hover-hint',
    'hint-align-end',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={className} data-task-key={task.key}>
      <span
        className="task-row-status status-hint hover-hint"
        data-hint-description={statusHelp.description}
        data-hint-label={statusHelp.label}
        data-status-description={statusHelp.description}
        data-status-label={statusHelp.label}
      >
        {canEdit ? (
          <PropertyMenu<TaskStatus>
            ariaLabel={`Status for ${task.title}: ${statusHelp.label}. ${statusHelp.description}`}
            onSelect={(status) => patch.mutate({ key: task.key, patch: { status } })}
            options={statusOptions}
            trigger={<StatusGlyph status={task.status} />}
            value={task.status}
          />
        ) : (
          <span
            aria-label={`Status for ${task.title}: ${statusHelp.label}. ${statusHelp.description}`}
            role="img"
          >
            <StatusGlyph status={task.status} />
          </span>
        )}
      </span>

      <button className="task-row-open" onClick={() => onOpen(task.key)} type="button">
        <span className="task-row-title">{task.title}</span>
        {task.taskTypes.length ? (
          <span className="task-row-meta">{task.taskTypes.join(' · ')}</span>
        ) : null}
      </button>

      {!hideProject ? (
        <span
          className="task-row-project hover-hint hint-align-end"
          data-hint-description={`Project in ${task.project.workspace.name}`}
          data-hint-label={task.project.name}
        >
          {task.project.name}
        </span>
      ) : null}

      <span className="task-row-assignee">
        <Avatar email={task.assignee?.email} name={task.assignee?.name ?? null} />
      </span>

      <span
        className={dueClassName}
        data-hint-description={dueDescription}
        data-hint-label={dueLabel}
      >
        {canEdit ? (
          <DuePicker
            align="end"
            ariaLabel={`Due date for ${task.title}`}
            disabled={patch.isPending}
            emptyLabel="Add date"
            onSelect={(dueDate) => patch.mutate({ key: task.key, patch: { dueDate } })}
            value={task.dueDate}
          />
        ) : task.dueDate ? (
          formatDue(task.dueDate, now, timezone)
        ) : null}
      </span>

      <span
        className="task-row-priority hover-hint hint-align-end"
        data-hint-description={priorityDescription}
        data-hint-label={priorityLabel}
      >
        {canEdit ? (
          <PropertyMenu<TaskPriority | ''>
            ariaLabel={`Priority for ${task.title}: ${priorityLabel}. ${priorityDescription}`}
            onSelect={(value) =>
              patch.mutate({ key: task.key, patch: { priority: value === '' ? null : value } })
            }
            options={priorityOptions}
            trigger={<PriorityDot priority={task.priority} />}
            value={task.priority ?? ''}
          />
        ) : (
          <span aria-label={`${priorityLabel}. ${priorityDescription}`} role="img">
            <PriorityDot priority={task.priority} />
          </span>
        )}
      </span>
    </div>
  );
}
