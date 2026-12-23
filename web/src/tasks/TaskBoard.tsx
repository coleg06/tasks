import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { api } from '../api/client';
import { usePatchTask } from '../api/queries';
import type { TaskPatch, TaskSummary } from '../api/types';
import { Avatar, dueTone, formatDue, PriorityDot } from '../ui/fields';
import type { TaskGroup } from './grouping';
import {
  EpicBadge,
  IssueKeyChip,
  IssueTypeIcon,
  SprintBadge,
  StoryPointsBadge,
} from './IssueBadges';

export function TaskBoard({
  groups,
  sectionProject,
  manual,
  calendar,
  canEdit,
  canCreate,
  canMoveTo,
  hideProject,
  onOpen,
  onAdd,
}: {
  groups: TaskGroup[];
  sectionProject?: string | undefined;
  manual?: boolean;
  calendar?: { now: Date; timezone: string };
  canEdit: (task: TaskSummary) => boolean;
  canCreate: (group: TaskGroup) => boolean;
  canMoveTo: (group: TaskGroup) => boolean;
  hideProject: boolean;
  onOpen: (key: string) => void;
  onAdd: (patch: TaskPatch) => void;
}) {
  const mutation = usePatchTask();
  const client = useQueryClient();
  const placement = useMutation({
    mutationFn: ({
      task,
      group,
      before,
    }: {
      task: TaskSummary;
      group: TaskGroup;
      before: string | undefined;
    }) =>
      api.changePlacement(task, {
        action: 'move',
        projectKey: sectionProject ?? '',
        sectionKey: group.key || null,
        ...(before ? { beforeTaskKey: before } : {}),
      }),
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['tasks'] }),
        client.invalidateQueries({ queryKey: ['task'] }),
      ]);
    },
  });
  const busy = mutation.isPending || placement.isPending;
  function move(task: TaskSummary, group: TaskGroup, before?: string) {
    if (sectionProject) {
      if (!busy && canEdit(task) && canMoveTo(group) && task.key !== before)
        placement.mutate({ task, group, before });
      return;
    }
    if (
      !canEdit(task) ||
      !canMoveTo(group) ||
      mutation.isPending ||
      group.tasks.some((row) => row.key === task.key)
    )
      return;
    const optimistic: Partial<TaskSummary> = { ...group.optimistic };
    if ('assigneeEmail' in group.patch)
      optimistic.assignee = group.patch.assigneeEmail
        ? { email: group.patch.assigneeEmail, name: group.label }
        : null;
    if (group.patch.projectKey && !optimistic.project) {
      const destination = groups.find((row) => row.key === group.patch.projectKey);
      optimistic.project = {
        ...task.project,
        key: group.patch.projectKey,
        name: destination?.label ?? group.label,
      };
    }
    mutation.mutate({ key: task.key, patch: group.patch, optimistic });
  }
  return (
    <>
      {mutation.isError || placement.isError ? (
        <p role="alert">Could not move task. Please try again.</p>
      ) : null}
      <section className="task-board" aria-label="Task board">
        {groups.map((group) => (
          <section
            className="board-column"
            key={group.key}
            aria-label={group.label}
            onDragOver={(event) => {
              if (canMoveTo(group) && !busy) event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              const key = event.dataTransfer.getData('text/plain');
              const task = groups.flatMap((row) => row.tasks).find((row) => row.key === key);
              if (task) move(task, group);
            }}
          >
            <header>
              <strong>{group.label}</strong>
              <span>
                {group.tasks.length}
                {(() => {
                  const pts = group.tasks.reduce((sum, item) => sum + (item.storyPoints ?? 0), 0);
                  return pts > 0 ? ` · ${pts} pts` : '';
                })()}
              </span>
            </header>
            <div className="board-cards">
              {group.tasks.map((task, index) => (
                <article
                  className="board-card"
                  key={task.key}
                  data-task-key={task.key}
                  draggable={canEdit(task) && !busy}
                  onDrop={(event) => {
                    if (!sectionProject || !manual) return;
                    event.stopPropagation();
                    event.preventDefault();
                    const key = event.dataTransfer.getData('text/plain');
                    const moving = groups.flatMap((g) => g.tasks).find((t) => t.key === key);
                    if (moving) move(moving, group, task.key);
                  }}
                  onDragStart={(event) => {
                    if (!canEdit(task) || busy) {
                      event.preventDefault();
                      return;
                    }
                    event.dataTransfer.setData('text/plain', task.key);
                    event.dataTransfer.effectAllowed = 'move';
                  }}
                >
                  <div className="board-card-top">
                    <IssueTypeIcon type={task.issueType} size={13} />
                    <IssueKeyChip task={task} />
                    <StoryPointsBadge points={task.storyPoints} />
                    {sectionProject && task.placements && task.placements.length > 1 ? (
                      <small>{task.placements.length} projects</small>
                    ) : null}
                    {sectionProject && manual && canEdit(task) && group.tasks.length > 1 && (
                      <span className="board-order">
                        <button
                          type="button"
                          className="button-quiet"
                          aria-label={`Move ${task.title} up`}
                          disabled={busy || index === 0}
                          onClick={() => move(task, group, group.tasks[index - 1]?.key)}
                        >
                          <ChevronUp size={15} />
                        </button>
                        <button
                          type="button"
                          className="button-quiet"
                          aria-label={`Move ${task.title} down`}
                          disabled={busy || index === group.tasks.length - 1}
                          onClick={() => move(task, group, group.tasks[index + 2]?.key)}
                        >
                          <ChevronDown size={15} />
                        </button>
                      </span>
                    )}
                  </div>
                  <button
                    className="board-card-title"
                    type="button"
                    onClick={() => onOpen(task.key)}
                  >
                    {task.title}
                  </button>
                  {task.epic || task.sprint ? (
                    <div className="board-card-badges">
                      <EpicBadge epic={task.epic} />
                      <SprintBadge sprint={task.sprint} />
                    </div>
                  ) : null}
                  <div className="board-card-meta">
                    <PriorityDot priority={task.priority} />
                    {task.dueDate ? (
                      <span
                        className={`board-due is-${dueTone(task.dueDate, task.status, calendar?.now, calendar?.timezone)}`}
                      >
                        {formatDue(task.dueDate, calendar?.now, calendar?.timezone)}
                      </span>
                    ) : null}
                    <Avatar email={task.assignee?.email} name={task.assignee?.name ?? null} />
                  </div>
                  {!hideProject ? <small>{task.project.name}</small> : null}
                  {canEdit(task) ? (
                    <div className="board-card-actions">
                      <button
                        type="button"
                        className="button-quiet"
                        disabled={busy || task.status === 'done'}
                        onClick={() =>
                          mutation.mutate({ key: task.key, patch: { status: 'done' } })
                        }
                      >
                        Complete
                      </button>
                      <select
                        aria-label={`Move ${task.title} to`}
                        value={group.key}
                        disabled={busy}
                        onChange={(event) => {
                          const destination = groups.find((row) => row.key === event.target.value);
                          if (destination) move(task, destination);
                        }}
                      >
                        {groups.map((destination) => (
                          <option
                            key={destination.key}
                            value={destination.key}
                            disabled={!canMoveTo(destination)}
                          >
                            {destination.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
            {canCreate(group) ? (
              <button
                type="button"
                className="button-quiet board-add"
                onClick={() => onAdd(group.patch)}
              >
                + Add task
              </button>
            ) : null}
          </section>
        ))}
      </section>
    </>
  );
}
