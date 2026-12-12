import { Paperclip, Repeat2 } from 'lucide-react';
import { useState } from 'react';
import { customizationColor } from '../../../shared/project-customization';
import { formatRecurrenceSummary } from '../../../shared/recurrence';
import { tenantProfile } from '../../../shared/tenant-profile';
import { usePatchTask, useTask } from '../api/queries';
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
import {
  EpicBadge,
  IssueKeyChip,
  IssueTypeIcon,
  SprintBadge,
  StoryPointsBadge,
} from './IssueBadges';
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
  selected = false,
  onSelect,
  hideProject = false,
  isFocused,
  isOpen,
  onOpen,
  task,
}: {
  canEdit: boolean;
  selected?: boolean;
  onSelect?: (shift: boolean) => void;
  hideProject?: boolean;
  isFocused: boolean;
  isOpen: boolean;
  onOpen: (key: string) => void;
  task: TaskSummary;
}) {
  const patch = usePatchTask();
  const { now, timezone } = useTaskCalendar();
  const [expanded, setExpanded] = useState(false);
  const tone = dueTone(task.dueDate, task.status, now, timezone);
  const statusHelp = taskStatusHelp[task.status];
  const dueLabel = task.dueDate ? `Scheduled ${formatDueLong(task.dueDate)}` : 'No scheduled date';
  const scheduledTime = task.dueTime ? `${task.dueTime} (${task.dueTimezone})` : '';
  const dueDescription = [
    scheduledTime,
    task.deadlineDate
      ? `Deadline: ${task.deadlineDate} (planning only; no reminder)`
      : 'No separate deadline',
    'Date labels and task views follow the scheduled date.',
  ]
    .filter(Boolean)
    .join('. ');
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
    selected ? 'is-selected' : '',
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
    <>
      <div className={className} data-task-key={task.key}>
        {canEdit && onSelect ? (
          <input
            className="task-row-select"
            type="checkbox"
            aria-label={`Select ${task.title}`}
            checked={selected}
            onChange={() => {}}
            onClick={(event) => onSelect(event.shiftKey)}
          />
        ) : null}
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

        <div className="task-row-heading">
          <button className="task-row-open" onClick={() => onOpen(task.key)} type="button">
            {task.issueType && task.issueType !== 'task' ? (
              <IssueTypeIcon type={task.issueType} size={13} />
            ) : null}
            {task.issueKey ? <IssueKeyChip task={task} /> : null}
            <span className="task-row-title">{task.title}</span>
            <StoryPointsBadge points={task.storyPoints} />
            <EpicBadge epic={task.epic} />
            <SprintBadge sprint={task.sprint} />
            {(task.attachmentCount ?? 0) > 0 && (
              <span title={`${task.attachmentCount} attachments`}>
                <Paperclip aria-hidden="true" size={13} /> {task.attachmentCount}
              </span>
            )}
            {task.labels?.map((label) => (
              <span
                className="label-chip"
                style={{ color: customizationColor(label.color) }}
                key={label.id}
              >
                {label.name}
              </span>
            ))}
            {task.taskTypes.length ? (
              <span className="task-row-meta">{task.taskTypes.join(' · ')}</span>
            ) : null}
          </button>

          {(task.subtaskCount ?? 0) > 0 ? (
            <button
              className="subtask-pill"
              type="button"
              aria-label={`Sub-tasks for ${task.title}`}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? '▾' : '▸'} {task.completedSubtaskCount ?? 0}/{task.subtaskCount}
            </button>
          ) : null}
        </div>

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
              ariaLabel={`Scheduled date for ${task.title}`}
              disabled={patch.isPending}
              emptyLabel="Add date"
              onSelect={(dueDate) => patch.mutate({ key: task.key, patch: { dueDate } })}
              recurrence={task.recurrence ?? null}
              onRecurrenceChange={(recurrence) =>
                patch.mutate({ key: task.key, patch: { recurrence } })
              }
              value={task.dueDate}
            />
          ) : task.dueDate ? (
            formatDue(task.dueDate, now, timezone)
          ) : null}
          {task.dueTime ? (
            <span className="task-row-time" title={scheduledTime}>
              {task.dueTime}
            </span>
          ) : null}
          {task.recurrence ? (
            <span
              role="img"
              title={formatRecurrenceSummary(task.recurrence)}
              aria-label={formatRecurrenceSummary(task.recurrence)}
            >
              <Repeat2 aria-hidden="true" size={14} />
            </span>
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
      {expanded ? <ExpandedSubtasks taskKey={task.key} canEdit={canEdit} onOpen={onOpen} /> : null}
    </>
  );
}

function ExpandedSubtasks({
  taskKey,
  canEdit,
  onOpen,
}: {
  taskKey: string;
  canEdit: boolean;
  onOpen: (key: string) => void;
}) {
  const children = useTask(taskKey);
  return (
    <div className="nested-tasks">
      {children.isLoading ? (
        <span>Loading sub-tasks…</span>
      ) : children.isError ? (
        <span role="alert">Could not load sub-tasks.</span>
      ) : (
        children.data?.subtasks?.map((child) => (
          <TaskRow
            key={child.key}
            task={child}
            canEdit={canEdit}
            hideProject
            isFocused={false}
            isOpen={false}
            onOpen={onOpen}
          />
        ))
      )}
    </div>
  );
}
