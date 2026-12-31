import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { Archive, Check, History, Link2, MessageSquare, Trash2, X } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { formatRecurrenceSummary, recurrenceSchema } from '../../../shared/recurrence';
import { tenantProfile } from '../../../shared/tenant-profile';
import { api } from '../api/client';
import {
  useArchiveTask,
  useAssignees,
  useBootstrap,
  useCreateComment,
  useCreateTask,
  useDeleteComment,
  usePatchTask,
  useProjects,
  useSprints,
  useTask,
  useTasks,
} from '../api/queries';
import { browserDemo } from '../api/transport';
import type { IssueType, TaskActivity, TaskEffort, TaskPriority, TaskStatus } from '../api/types';
import {
  effortLabels,
  issueTypeLabels,
  priorityLabels,
  STORY_POINTS_PRESETS,
  statusLabels,
  statusOrder,
} from '../api/types';
import { AssigneePicker, Avatar, DuePicker, PriorityDot, StatusGlyph } from '../ui/fields';
import { Markdown } from '../ui/Markdown';
import { MentionTextarea } from '../ui/MentionTextarea';
import { PropertyMenu } from '../ui/PropertyMenu';
import { InlineText } from './InlineText';
import { IssueKeyChip, IssueTypeIcon, StoryPointsBadge } from './IssueBadges';
import { LabelPicker } from './LabelPicker';
import { PortableHandoff } from './PortableHandoff';
import { PortableSprints } from './PortableSprints';
import { PortableTaskRelations } from './PortableTaskRelations';
import { Subtasks } from './Subtasks';
import { TaskAttachments } from './TaskAttachments';
import { TaskParticipants } from './TaskParticipants';
import { TaskPlacements } from './TaskPlacements';
import { TaskPlanningEditor } from './TaskPlanningEditor';
import { TaskReminders } from './TaskReminders';

const portable = tenantProfile.tasks.apiMode === 'portable';
const statusOptions = statusOrder.map((status) => ({
  value: status,
  label: statusLabels[status],
  icon: <StatusGlyph status={status} />,
}));

const priorityOptions: { value: TaskPriority | ''; label: string }[] = [
  ...(tenantProfile.tasks.allowsUnprioritized ? [{ value: '' as const, label: 'None' }] : []),
  ...tenantProfile.tasks.priorities.map((value) => ({ value, label: priorityLabels[value] })),
];

const effortOptions: { value: TaskEffort | ''; label: string }[] = [
  { value: '', label: 'None' },
  ...tenantProfile.tasks.effort.map((value) => ({ value, label: effortLabels[value] })),
];

function timestamp(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value));
}

const activityFieldLabels: Record<string, string> = {
  assignee: 'Assignee',
  assigned_to: 'Assignee',
  due_date: 'Scheduled date',
  projects: 'Projects',
  parent: 'Parent',
  parent_task_id: 'Parent',
  dependencies: 'Dependencies',
  tags: 'Tags',
  sprints: 'Sprints',
  assigneeEmail: 'Assignee',
  description: 'Description',
  dueDate: 'Scheduled date',
  dueTime: 'Scheduled time',
  dueTimezone: 'Time zone',
  durationMinutes: 'Duration (minutes)',
  deadlineDate: 'Deadline',
  recurrence: 'Repeat',
  recurrenceCount: 'Completed occurrences',
  occurrence: 'Occurrence',
  effort: 'Effort',
  priority: 'Priority',
  projectKey: 'Project',
  status: 'Status',
  issueType: 'Issue type',
  storyPoints: 'Story points',
  sprintKey: 'Sprint',
  epicKey: 'Epic',
  taskTypes: 'Categories',
  title: 'Title',
};

function activityValue(field: string, value: unknown) {
  if (value === undefined) return '—';
  if (value === null || value === '') {
    if (field === 'assigneeEmail') return 'Unassigned';
    if (field === 'dueDate') return 'No due date';
    return 'None';
  }
  if (field === 'status' && typeof value === 'string' && Object.hasOwn(statusLabels, value)) {
    return statusLabels[value as TaskStatus];
  }
  if (field === 'priority' && typeof value === 'string' && Object.hasOwn(priorityLabels, value)) {
    return priorityLabels[value as TaskPriority];
  }
  if (field === 'effort' && typeof value === 'string' && Object.hasOwn(effortLabels, value)) {
    return effortLabels[value as TaskEffort];
  }
  if (field === 'issueType' && typeof value === 'string' && Object.hasOwn(issueTypeLabels, value)) {
    return issueTypeLabels[value as IssueType];
  }
  if (field === 'storyPoints' && typeof value === 'number') {
    return `${value} pts`;
  }
  if (field === 'recurrence') {
    const parsed = recurrenceSchema.safeParse(value);
    if (parsed.success) return formatRecurrenceSummary(parsed.data);
  }
  if (field === 'occurrence' && value && typeof value === 'object') {
    const occurrence = value as { completedOn?: string; nextDueDate?: string | null };
    return `Completed ${occurrence.completedOn}; ${occurrence.nextDueDate ? `next due ${occurrence.nextDueDate}` : 'series ended'}`;
  }
  if (Array.isArray(value) && value.every((item) => typeof item !== 'object'))
    return value.length ? value.join(', ') : 'None';
  const display = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (display.length <= 100) return display;
  const summary = `${display.slice(0, 97)}…`;
  return portable ? (
    <details className="wrap-anywhere">
      <summary>{summary}</summary>
      {display}
    </details>
  ) : (
    summary
  );
}

function activityChanges(event: TaskActivity) {
  if (Array.isArray(event.changes)) {
    return event.changes.map(({ field, previous, current }, index) => ({
      key: `${field}:${index}`,
      field: Object.hasOwn(activityFieldLabels, field) ? activityFieldLabels[field] : field,
      before: activityValue(field, previous),
      after: activityValue(field, current),
    }));
  }
  if (!portable && !['updated', 'recurrence_completed'].includes(event.action)) return [];
  return Object.entries(event.changes).flatMap(([field, rawChange]) => {
    if (!rawChange || typeof rawChange !== 'object') return [];
    const change = rawChange as { before?: unknown; after?: unknown };
    return [
      {
        key: field,
        field: Object.hasOwn(activityFieldLabels, field) ? activityFieldLabels[field] : field,
        before: activityValue(field, change.before),
        after: activityValue(field, change.after),
      },
    ];
  });
}

function activityAction(event: TaskActivity) {
  const { action, changes } = event;
  const participant = 'participant' in changes ? String(changes.participant) : 'a participant';
  if (action === 'participant_added') return `added ${participant} as a participant`;
  if (action === 'participant_removed') return `removed ${participant} from participants`;
  if (action === 'participant_skipped')
    return 'could not add the requester because no eligible workspace account matched';
  if (action === 'recurrence_completed') return 'completed an occurrence';
  if (action === 'sprint_rolled_over') return 'rolled over this issue from a completed sprint';
  if (action === 'placement_added') return 'added this task to a project';
  if (action === 'placement_moved') return 'moved this task on a project board';
  if (action === 'placement_removed') return 'removed this task from a project';
  if (action === 'archived') return 'archived this task';
  if (action === 'restored') return 'restored this task';
  if (action === 'created') return 'created this task';
  if (action === 'commented') return 'commented';
  if (action === 'comment_deleted') return 'deleted a comment';
  return 'updated this task';
}

type TaskDetailProps = {
  onClose: () => void;
  taskKey: string;
  onOpen?: (key: string) => void;
  onTag?: (filter: string) => void;
};

export function TaskDetail(props: TaskDetailProps) {
  // A linked task may already be cached. Never carry a draft into another task.
  return <TaskDetailSheet key={props.taskKey} {...props} />;
}

function TaskDetailSheet({ onClose, taskKey, onOpen, onTag }: TaskDetailProps) {
  const bootstrap = useBootstrap();
  const task = useTask(taskKey);
  const capabilities = useQuery({
    queryKey: ['portable-capabilities'],
    queryFn: api.portableCapabilities,
    enabled: portable,
    staleTime: 5 * 60 * 1000,
  });
  const projects = useProjects(true);
  const patch = usePatchTask();
  const archive = useArchiveTask();
  const detail = task.isError ? undefined : task.data;
  const assignees = useAssignees(detail?.participantOnly ? undefined : detail?.project.key);
  const mentions = new Map((assignees.data ?? []).map((person) => [person.email, person]));
  if (detail?.assignee?.email)
    mentions.set(detail.assignee.email, {
      name: detail.assignee.name,
      email: detail.assignee.email,
    });
  for (const person of detail?.participants ?? [])
    if (person.active) mentions.set(person.email, person);
  const currentProject = (projects.data ?? []).find((p) => p.key === detail?.project.key);
  const home = detail?.placements?.find((p) => p.home);
  const homeVisible = !detail?.placements || Boolean(home);
  const canEditHome = detail?.placements ? Boolean(home?.canEdit) : Boolean(detail?.canEdit);
  const isLegacyAgile =
    homeVisible && tenantProfile.tasks.apiMode === 'legacy' && detail?.issueType !== undefined;
  const sprintsQuery = useSprints(
    detail?.project.key,
    isLegacyAgile && Boolean(currentProject?.sprintsEnabled),
    ['active', 'planned'],
  );
  const projectEpics = useTasks(
    { view: 'all', project: detail?.project.key, issueType: 'epic' },
    !detail?.participantOnly &&
      isLegacyAgile &&
      detail?.issueType !== 'epic' &&
      currentProject?.type !== 'personal',
  );
  const createEpicIssue = useCreateTask();
  const [newEpicIssueTitle, setNewEpicIssueTitle] = useState('');
  const createComment = useCreateComment(taskKey);
  const deleteComment = useDeleteComment(taskKey);
  const [commentBody, setCommentBody] = useState('');
  const [editingDescription, setEditingDescription] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  const permissions = bootstrap.data?.permissions ?? [];
  const canManage = permissions.includes('tasks.manage');
  const canEdit = Boolean(
    detail?.canEdit &&
      (!portable ||
        (canManage && capabilities.isSuccess && capabilities.data.mutations?.update === true)),
  );
  const editableProjects = (projects.data ?? []).filter(
    (project) =>
      permissions.includes('tasks.manage') || ['owner', 'admin', 'editor'].includes(project.role),
  );

  function apply(
    next: Parameters<typeof patch.mutate>[0]['patch'],
    optimistic?: Parameters<typeof patch.mutate>[0]['optimistic'],
  ) {
    patch.mutate({
      key: taskKey,
      patch: next,
      ...(optimistic ? { optimistic } : {}),
      ...(portable && detail
        ? {
            expected: {
              version: detail.version,
              ...(detail.revision ? { revision: detail.revision } : {}),
            },
          }
        : {}),
    });
  }

  function postComment() {
    if (!commentBody.trim() || createComment.isPending) return;
    createComment.mutate(commentBody, { onSuccess: () => setCommentBody('') });
  }

  function submitComment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    postComment();
  }

  function onCommentKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      postComment();
    }
  }

  async function copyTaskLink() {
    try {
      await navigator.clipboard?.writeText(window.location.href);
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts; fail quietly.
    }
  }

  return (
    <Dialog.Root onOpenChange={(open) => !open && onClose()} open>
      <Dialog.Portal>
        <Dialog.Overlay className="detail-overlay" />
        <Dialog.Content
          aria-describedby={undefined}
          className="detail-sheet"
          onEscapeKeyDown={(event) => {
            // Radix handles Escape during capture, before the textarea can dismiss suggestions.
            if (
              event.target instanceof HTMLElement &&
              (event.target.dataset.mentionOpen === 'true' ||
                event.target.closest('.placement-list form'))
            ) {
              event.preventDefault();
            }
          }}
        >
          <div className="detail-topbar">
            <span className="detail-key">
              {detail?.issueType ? <IssueTypeIcon type={detail.issueType} size={14} /> : null}
              {detail?.issueKey ?? detail?.reference ?? ''}
              {detail?.issueKey ? (
                <span className="detail-key-secondary">({detail.reference})</span>
              ) : null}
            </span>
            <span className="detail-saved" aria-live="polite">
              {patch.isPending
                ? 'Saving…'
                : patch.isError
                  ? 'Could not save. Try again.'
                  : copied
                    ? 'Link copied'
                    : patch.isSuccess
                      ? 'Saved'
                      : ''}
            </span>
            {!browserDemo && (
              <button
                aria-label="Copy task link"
                className="icon-button"
                onClick={() => void copyTaskLink()}
                title="Copy link to task"
                type="button"
              >
                <Link2 aria-hidden="true" />
              </button>
            )}
            {canEditHome && !portable ? (
              <button
                className="icon-button"
                type="button"
                aria-label="Archive task"
                title="Archive task"
                disabled={archive.isPending}
                onClick={() =>
                  detail &&
                  archive.mutate({ key: taskKey, version: detail.version }, { onSuccess: onClose })
                }
              >
                <Archive aria-hidden="true" />
              </button>
            ) : null}
            {archive.isError ? <span role="alert">Could not archive. Try again.</span> : null}
            {canEdit && statusOrder.includes('done') ? (
              <button
                className="button-primary"
                disabled={patch.isPending || detail?.status === 'done'}
                onClick={() => apply({ status: 'done' })}
                type="button"
              >
                <Check aria-hidden="true" />
                {detail?.status === 'done' ? 'Completed' : 'Complete'}
              </button>
            ) : null}
            {canEdit && detail?.recurrence && detail.status !== 'done' ? (
              <button
                className="button-secondary"
                disabled={patch.isPending}
                onClick={() => apply({ status: 'done', stopRecurrence: true })}
                type="button"
              >
                Complete permanently
              </button>
            ) : null}
            <Dialog.Close aria-label="Close" className="icon-button" type="button">
              <X />
            </Dialog.Close>
          </div>

          {!detail ? (
            <div className="detail-loading">
              <Dialog.Title>{task.isError ? 'Task unavailable' : 'Loading…'}</Dialog.Title>
              {task.isError ? (
                <p role="alert">
                  This task could not be opened. It may be unavailable or you may not have access.
                </p>
              ) : null}
            </div>
          ) : (
            <div className="detail-body">
              <Dialog.Title asChild>
                <InlineText
                  ariaLabel="Task title"
                  className="detail-title"
                  onCommit={(title) => apply({ title })}
                  readOnly={!canEdit}
                  value={detail.title}
                />
              </Dialog.Title>

              {detail.placements?.length && currentProject?.type !== 'personal' ? (
                <TaskPlacements task={detail} projects={editableProjects} />
              ) : null}

              <dl className="detail-properties">
                <div>
                  <dt>Status</dt>
                  <dd>
                    <PropertyMenu<TaskStatus>
                      ariaLabel="Status"
                      disabled={!canEdit}
                      onSelect={(status) => apply({ status })}
                      options={statusOptions}
                      trigger={
                        <>
                          <StatusGlyph status={detail.status} />
                          {statusLabels[detail.status]}
                        </>
                      }
                      value={detail.status}
                    />
                  </dd>
                </div>

                <div>
                  <dt>Assignee</dt>
                  <dd>
                    <AssigneePicker
                      assignees={assignees.data ?? []}
                      disabled={!canEdit}
                      onSelect={(assignee) =>
                        apply(
                          { assigneeEmail: assignee?.email ?? null },
                          {
                            assignee: assignee
                              ? { name: assignee.name, email: assignee.email }
                              : null,
                          },
                        )
                      }
                      value={detail.assignee}
                    />
                  </dd>
                </div>

                <div>
                  <dt>Priority</dt>
                  <dd>
                    <PropertyMenu
                      ariaLabel="Priority"
                      disabled={!canEdit}
                      onSelect={(value) => apply({ priority: value === '' ? null : value })}
                      options={priorityOptions}
                      trigger={
                        <>
                          <PriorityDot priority={detail.priority} />
                          {detail.priority ? priorityLabels[detail.priority] : 'None'}
                        </>
                      }
                      value={detail.priority ?? ''}
                    />
                  </dd>
                </div>

                <div>
                  <dt>Scheduled date</dt>
                  <dd>
                    <DuePicker
                      recurrence={detail.recurrence ?? null}
                      {...(portable
                        ? {}
                        : { onRecurrenceChange: (recurrence) => apply({ recurrence }) })}
                      disabled={!canEdit}
                      onSelect={(dueDate) => apply({ dueDate })}
                      value={detail.dueDate}
                    />
                  </dd>
                </div>

                {detail.dueTime !== undefined && tenantProfile.tasks.apiMode === 'legacy' ? (
                  <div>
                    <dt>Time &amp; deadline</dt>
                    <dd>
                      <details
                        className="detail-planning-disclosure"
                        open={Boolean(
                          detail.dueTime || detail.deadlineDate || detail.durationMinutes,
                        )}
                      >
                        <summary>
                          {detail.dueTime || detail.deadlineDate || detail.durationMinutes
                            ? [
                                detail.dueTime,
                                detail.durationMinutes ? `${detail.durationMinutes}m` : null,
                                detail.deadlineDate ? `Deadline ${detail.deadlineDate}` : null,
                              ]
                                .filter(Boolean)
                                .join(' · ')
                            : 'Add time, duration, or deadline'}
                        </summary>
                        <TaskPlanningEditor key={detail.key} task={detail} />
                      </details>
                    </dd>
                  </div>
                ) : null}
                {tenantProfile.tasks.effort.length ? (
                  <div>
                    <dt>Effort</dt>
                    <dd>
                      <PropertyMenu
                        ariaLabel="Effort"
                        disabled={!canEdit}
                        onSelect={(value) => apply({ effort: value === '' ? null : value })}
                        options={effortOptions}
                        trigger={detail.effort ? effortLabels[detail.effort] : 'None'}
                        value={detail.effort ?? ''}
                      />
                    </dd>
                  </div>
                ) : null}

                {homeVisible && (
                  <div>
                    <dt>{detail.placements ? 'Home project' : 'Project'}</dt>
                    <dd>
                      <PropertyMenu
                        ariaLabel="Project"
                        disabled={!canEditHome || !canEdit || editableProjects.length === 0}
                        onSelect={(projectKey) => apply({ projectKey })}
                        options={editableProjects.map((project) => ({
                          value: project.key,
                          label: project.name,
                        }))}
                        trigger={detail.project.name}
                        value={detail.project.key}
                      />
                      {detail.placements && canEditHome && (
                        <small>Changing home removes other projects and task participants.</small>
                      )}
                    </dd>
                  </div>
                )}

                <div>
                  <dt>Created by</dt>
                  <dd>
                    <span className="property-value is-readonly">
                      <Avatar
                        email={detail.creator.email}
                        name={detail.creator.name}
                        photoUrl={detail.creator.photoUrl}
                      />
                      {detail.creator.name}
                    </span>
                  </dd>
                </div>

                <div>
                  <dt>Created</dt>
                  <dd>
                    <time className="property-value is-readonly" dateTime={detail.createdAt}>
                      {timestamp(detail.createdAt)}
                    </time>
                  </dd>
                </div>

                {portable ? (
                  <PortableTaskRelations task={detail} onOpen={onOpen} onTag={onTag} />
                ) : (
                  <div>
                    <dt>Labels</dt>
                    <dd>
                      <LabelPicker
                        workspaceKey={detail.project.workspace.key}
                        disabled={!canEdit}
                        value={(detail.labels ?? []).map((l) => l.id)}
                        onChange={(labelIds) => apply({ labelIds })}
                      />
                    </dd>
                  </div>
                )}
                {isLegacyAgile ? (
                  <>
                    <div>
                      <dt>Issue type</dt>
                      <dd>
                        {detail.parent ? (
                          <span className="property-value is-readonly">
                            <IssueTypeIcon type="subtask" size={14} /> Subtask
                          </span>
                        ) : (
                          <PropertyMenu<IssueType>
                            ariaLabel="Issue type"
                            disabled={!canEditHome}
                            onSelect={(issueType) =>
                              apply(
                                issueType === 'epic'
                                  ? { issueType, sprintKey: null, epicKey: null }
                                  : { issueType },
                              )
                            }
                            options={(['task', 'story', 'bug', 'epic'] as const).map((type) => ({
                              value: type,
                              label: issueTypeLabels[type],
                              icon: <IssueTypeIcon type={type} size={13} />,
                            }))}
                            trigger={
                              <>
                                <IssueTypeIcon type={detail.issueType ?? 'task'} size={13} />
                                {issueTypeLabels[detail.issueType ?? 'task']}
                              </>
                            }
                            value={detail.issueType ?? 'task'}
                          />
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Story points</dt>
                      <dd>
                        <PropertyMenu<string>
                          ariaLabel="Story points"
                          disabled={!canEditHome}
                          onSelect={(value) =>
                            apply({ storyPoints: value === '' ? null : Number(value) })
                          }
                          options={[
                            { value: '', label: 'Unestimated' },
                            ...STORY_POINTS_PRESETS.map((pts) => ({
                              value: String(pts),
                              label: `${pts} ${pts === 1 ? 'pt' : 'pts'}`,
                            })),
                          ]}
                          trigger={
                            detail.storyPoints !== null && detail.storyPoints !== undefined
                              ? `${detail.storyPoints} pts`
                              : 'Unestimated'
                          }
                          value={
                            detail.storyPoints !== null && detail.storyPoints !== undefined
                              ? String(detail.storyPoints)
                              : ''
                          }
                        />
                      </dd>
                    </div>
                    {detail.issueType !== 'epic' &&
                    !detail.parent &&
                    (Boolean(currentProject?.sprintsEnabled) || Boolean(detail.sprint)) ? (
                      <div>
                        <dt>Sprint</dt>
                        <dd>
                          <PropertyMenu<string>
                            ariaLabel="Sprint"
                            disabled={!canEditHome || detail.sprint?.state === 'completed'}
                            onSelect={(value) => apply({ sprintKey: value === '' ? null : value })}
                            options={[
                              { value: '', label: 'Product backlog' },
                              ...(sprintsQuery.data?.sprints ?? [])
                                .filter((sprint) => sprint.state !== 'completed')
                                .map((sprint) => ({
                                  value: sprint.key,
                                  label: `${sprint.name} (${sprint.state})`,
                                })),
                              ...(detail.sprint &&
                              !(sprintsQuery.data?.sprints ?? []).some(
                                (s) => s.state !== 'completed' && s.key === detail.sprint?.key,
                              )
                                ? [
                                    {
                                      value: detail.sprint.key,
                                      label: `${detail.sprint.name} (${detail.sprint.state})`,
                                    },
                                  ]
                                : []),
                            ]}
                            trigger={detail.sprint ? detail.sprint.name : 'Product backlog'}
                            value={detail.sprint?.key ?? ''}
                          />
                        </dd>
                      </div>
                    ) : null}
                    {!detail.participantOnly &&
                    detail.issueType !== 'epic' &&
                    currentProject?.type !== 'personal' ? (
                      <div>
                        <dt>Epic</dt>
                        <dd>
                          <PropertyMenu<string>
                            ariaLabel="Epic"
                            disabled={!canEditHome}
                            onSelect={(value) => apply({ epicKey: value === '' ? null : value })}
                            options={[
                              { value: '', label: 'No epic' },
                              ...(projectEpics.data ?? []).map((epic) => ({
                                value: epic.key,
                                label: `${epic.issueKey ?? epic.reference} · ${epic.title}`,
                              })),
                            ]}
                            trigger={detail.epic ? detail.epic.title : 'No epic'}
                            value={detail.epic?.key ?? ''}
                          />
                        </dd>
                      </div>
                    ) : null}
                  </>
                ) : null}
                {detail.taskTypes.length ? (
                  <div>
                    <dt>Categories</dt>
                    <dd>
                      <span className="property-value is-readonly">
                        {detail.taskTypes.join(', ')}
                      </span>
                    </dd>
                  </div>
                ) : null}
              </dl>
              {!browserDemo && !portable && !detail.participantOnly ? (
                <TaskReminders taskKey={taskKey} dueDate={detail.dueDate} />
              ) : null}
              <section className="detail-section">
                <div className="detail-section-header">
                  <h2>Description</h2>
                  {canEdit ? (
                    <button
                      type="button"
                      className="button-quiet"
                      onClick={() => setEditingDescription((value) => !value)}
                    >
                      {editingDescription ? 'Preview' : 'Edit'}
                    </button>
                  ) : null}
                </div>
                {editingDescription && canEdit ? (
                  <InlineText
                    ariaLabel="Description"
                    className="detail-description"
                    multiline
                    onCommit={(description) => apply({ description })}
                    placeholder="Add context, links, acceptance criteria…"
                    value={detail.description}
                  />
                ) : (
                  <section aria-label="Description preview">
                    <Markdown
                      source={
                        detail.description ||
                        (canEdit ? 'Add context, links, acceptance criteria…' : '—')
                      }
                      disabled={patch.isPending}
                      onChecklistChange={
                        canEdit ? (description) => apply({ description }) : undefined
                      }
                    />
                  </section>
                )}
              </section>

              {!detail.participantOnly && isLegacyAgile && detail.issueType === 'epic' ? (
                <section className="detail-section epic-issues-section">
                  <h2>
                    Issues in this epic
                    <span className="count">
                      {detail.epicProgress?.completed ?? 0}/{detail.epicProgress?.total ?? 0}
                    </span>
                  </h2>
                  {detail.epicProgress && detail.epicProgress.total > 0 ? (
                    <div className="epic-progress-summary">
                      <span>
                        {detail.epicProgress.completed}/{detail.epicProgress.total} done ·{' '}
                        {detail.epicProgress.completedPoints}/{detail.epicProgress.totalPoints} pts
                      </span>
                      <div className="sprint-progress-bar" aria-hidden="true">
                        <div
                          className="sprint-progress-fill"
                          style={{
                            width: `${Math.round((detail.epicProgress.completed / detail.epicProgress.total) * 100)}%`,
                          }}
                        />
                      </div>
                    </div>
                  ) : null}
                  {(detail.epicIssues ?? []).length > 0 ? (
                    <ul className="epic-issues-list">
                      {(detail.epicIssues ?? []).map((child) => (
                        <li key={child.key}>
                          <button
                            className="epic-child-button"
                            onClick={() => onOpen?.(child.key)}
                            type="button"
                          >
                            <IssueTypeIcon type={child.issueType} size={13} />
                            <IssueKeyChip task={child} />
                            <span className="epic-child-title">{child.title}</span>
                            <StoryPointsBadge points={child.storyPoints} />
                            <StatusGlyph status={child.status} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="detail-empty">No issues linked to this epic yet.</p>
                  )}
                  {canEditHome ? (
                    <form
                      className="sprint-inline-add"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const title = newEpicIssueTitle.trim();
                        if (!title || createEpicIssue.isPending) return;
                        createEpicIssue.mutate(
                          {
                            title,
                            projectKey: detail.project.key,
                            issueType: 'story',
                            epicKey: detail.key,
                          },
                          { onSuccess: () => setNewEpicIssueTitle('') },
                        );
                      }}
                    >
                      <input
                        aria-label="Add issue to this epic"
                        maxLength={240}
                        onChange={(event) => setNewEpicIssueTitle(event.target.value)}
                        placeholder="+ Add story or task to this epic…"
                        value={newEpicIssueTitle}
                      />
                      <button
                        className="button-quiet"
                        disabled={createEpicIssue.isPending || !newEpicIssueTitle.trim()}
                        type="submit"
                      >
                        Add
                      </button>
                    </form>
                  ) : null}
                </section>
              ) : null}

              {portable && (
                <PortableHandoff
                  taskKey={taskKey}
                  canEdit={canEdit}
                  canComment={
                    detail.canComment &&
                    permissions.includes('tasks.comment') &&
                    capabilities.isSuccess &&
                    capabilities.data.mutations?.comment === true
                  }
                />
              )}
              {portable && capabilities.data?.capabilities?.sprints === true && (
                <PortableSprints taskKey={taskKey} canEdit={canEdit} />
              )}
              {portable && capabilities.isError ? (
                <p role="alert">
                  Could not load task capabilities. Sub-tasks and editing are unavailable.
                </p>
              ) : (!portable &&
                  !detail.participantOnly &&
                  (homeVisible || Boolean(detail.subtasks?.length))) ||
                capabilities.data?.capabilities?.parentTasks === true ? (
                <Subtasks
                  task={canEditHome ? detail : { ...detail, canEdit: false }}
                  onOpen={onOpen ?? (() => {})}
                  allowPortableCreate={canManage && capabilities.data?.mutations?.create === true}
                />
              ) : null}
              {!browserDemo && !portable && !detail.participantOnly ? (
                <TaskAttachments
                  taskKey={taskKey}
                  attachments={detail.attachments}
                  canEdit={detail.canEdit}
                />
              ) : null}

              {detail.content?.plainText || detail.content?.plain_text ? (
                <section className="detail-section">
                  <h2>Imported details</h2>
                  <pre className="detail-source">
                    {detail.content.plainText ?? detail.content.plain_text}
                  </pre>
                </section>
              ) : null}

              {detail.participants && (
                <TaskParticipants task={canEditHome ? detail : { ...detail, canEdit: false }} />
              )}
              <section className="detail-section">
                <h2>
                  <MessageSquare aria-hidden="true" /> Comments
                  <span className="count">{detail.comments.length}</span>
                </h2>

                {detail.comments.map((comment) => (
                  <article className="comment" key={comment.id}>
                    <header>
                      <strong>{comment.author.name}</strong>
                      <time dateTime={comment.createdAt}>{timestamp(comment.createdAt)}</time>
                      {!portable && (comment.canDelete || canManage) ? (
                        <button
                          aria-label="Delete comment"
                          className="icon-button"
                          onClick={() => deleteComment.mutate(comment.id)}
                          type="button"
                        >
                          <Trash2 />
                        </button>
                      ) : null}
                    </header>
                    <Markdown source={comment.body} />
                  </article>
                ))}

                {detail.comments.length === 0 ? (
                  <p className="detail-empty">No comments yet.</p>
                ) : null}

                {detail.canComment &&
                (!portable ||
                  (permissions.includes('tasks.comment') &&
                    capabilities.isSuccess &&
                    capabilities.data.mutations?.comment === true)) ? (
                  <form
                    className="comment-form"
                    onKeyDown={onCommentKeyDown}
                    onSubmit={submitComment}
                  >
                    <MentionTextarea
                      onChange={setCommentBody}
                      people={[...mentions.values()]}
                      value={commentBody}
                    />
                    <div className="comment-form-footer">
                      <span className="comment-form-hint">⌘/Ctrl + Enter to post</span>
                      <button
                        className="button-primary"
                        disabled={createComment.isPending || !commentBody.trim()}
                        type="submit"
                      >
                        {createComment.isPending ? 'Posting…' : 'Comment'}
                      </button>
                    </div>
                  </form>
                ) : null}
              </section>

              <section className="detail-section">
                <h2>
                  <History aria-hidden="true" /> Activity
                  <span className="count">{detail.activity.length}</span>
                </h2>

                {detail.activity.map((event) => {
                  const changes = activityChanges(event);
                  return (
                    <article className="task-activity" key={`${typeof event.id}:${event.id}`}>
                      <Avatar email={event.actor.email} name={event.actor.name} />
                      <div>
                        <p>
                          <strong>{event.actor.name}</strong> {activityAction(event)}
                        </p>
                        <time dateTime={event.createdAt}>{timestamp(event.createdAt)}</time>
                        {changes.length ? (
                          <ul>
                            {changes.map((change) => (
                              <li key={change.key}>
                                <strong>{change.field}</strong>
                                <div className="wrap-anywhere">{change.before}</div>
                                <span aria-hidden="true">→</span>
                                <div className="wrap-anywhere">{change.after}</div>
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    </article>
                  );
                })}

                {detail.activity.length === 0 ? (
                  <p className="detail-empty">No activity recorded yet.</p>
                ) : null}
              </section>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
