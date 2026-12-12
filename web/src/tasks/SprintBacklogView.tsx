import { useQueryClient } from '@tanstack/react-query';
import { Calendar, CheckCircle2, Edit3, Kanban, Play, Plus, Trash2, Zap } from 'lucide-react';
import { type FormEvent, useMemo, useState } from 'react';
import { api } from '../api/client';
import { useCreateTask, useDeleteSprint, usePatchProject, useSprints } from '../api/queries';
import type { Project, Sprint, TaskPatch, TaskSummary } from '../api/types';
import { statusLabels } from '../api/types';
import { Avatar, PriorityDot, StatusGlyph } from '../ui/fields';
import { Modal } from '../ui/Modal';
import { notify } from '../ui/Toast';
import { EpicBadge, IssueKeyChip, IssueTypeIcon, StoryPointsBadge } from './IssueBadges';
import { CompleteSprintDialog, SprintFormDialog, StartSprintDialog } from './SprintDialogs';

function sortBacklog(items: TaskSummary[]) {
  return [...items].sort((left, right) => {
    const a = left.backlogRank ?? '';
    const b = right.backlogRank ?? '';
    if (a && b && a !== b) return a < b ? -1 : 1;
    if (a && !b) return -1;
    if (!a && b) return 1;
    return left.seq - right.seq;
  });
}

function formatSprintDates(startDate: string | null, endDate: string | null) {
  if (!startDate && !endDate) return 'No dates set';
  if (startDate && endDate) return `${startDate} – ${endDate}`;
  return startDate ? `Starts ${startDate}` : `Ends ${endDate}`;
}

export function SprintBacklogView({
  project,
  tasks,
  allTasks,
  epics: providedEpics,
  canEdit,
  canConfigureProject,
  today,
  selectedEpic,
  onSelectEpic,
  onOpenTask,
  onOpenBoard,
  onAddIssue,
}: {
  project: Project;
  tasks: TaskSummary[];
  /** Unfiltered project tasks so client fallback progress stays accurate under filters. */
  allTasks?: TaskSummary[] | undefined;
  /** Server-fetched project epics with all-time epicProgress totals. */
  epics?: TaskSummary[] | undefined;
  canEdit: boolean;
  canConfigureProject: boolean;
  today: string;
  selectedEpic: string | undefined;
  onSelectEpic: (epicKey: string | undefined) => void;
  onOpenTask: (taskKey: string) => void;
  onOpenBoard: () => void;
  onAddIssue: (defaults: TaskPatch) => void;
}) {
  const client = useQueryClient();
  const sprintsQuery = useSprints(project.key, true);
  const patchProject = usePatchProject(project.key);
  const deleteSprint = useDeleteSprint(project.key);
  const createTask = useCreateTask();

  const [createSprintOpen, setCreateSprintOpen] = useState(false);
  const [editingSprint, setEditingSprint] = useState<Sprint | undefined>();
  const [startingSprint, setStartingSprint] = useState<Sprint | undefined>();
  const [completingSprint, setCompletingSprint] = useState<Sprint | undefined>();
  const [deletingSprint, setDeletingSprint] = useState<Sprint | undefined>();
  const [draggedKey, setDraggedKey] = useState<string | null>(null);
  const [moveError, setMoveError] = useState('');
  const [inlineTitles, setInlineTitles] = useState<Record<string, string>>({});

  const sprints = sprintsQuery.data?.sprints ?? [];
  const sprintsEnabled = sprintsQuery.data?.sprintsEnabled ?? Boolean(project.sprintsEnabled);
  const activeSprint = sprints.find((sprint) => sprint.state === 'active');
  const plannedSprints = sprints.filter((sprint) => sprint.state === 'planned');
  const completedSprints = sprints.filter((sprint) => sprint.state === 'completed');
  const assignableSprints = useMemo(
    () => [activeSprint, ...plannedSprints].filter((sprint): sprint is Sprint => Boolean(sprint)),
    [activeSprint, plannedSprints],
  );

  const epicSource = allTasks ?? tasks;
  const epics = useMemo(
    () => providedEpics ?? epicSource.filter((task) => task.issueType === 'epic'),
    [providedEpics, epicSource],
  );

  const backlogCapableTasks = useMemo(
    () =>
      tasks
        .filter((task) => !task.parent && task.issueType !== 'epic')
        .filter((task) => !selectedEpic || task.epic?.key === selectedEpic),
    [tasks, selectedEpic],
  );

  const tasksBySprint = useMemo(() => {
    const map = new Map<string | null, TaskSummary[]>();
    map.set(null, []);
    for (const sprint of assignableSprints) map.set(sprint.key, []);
    for (const task of backlogCapableTasks) {
      const sprintKey = task.sprint?.key ?? null;
      if (sprintKey && !map.has(sprintKey)) {
        // Completed sprint tasks stay out of active planning containers.
        continue;
      }
      const list = map.get(sprintKey) ?? [];
      list.push(task);
      map.set(sprintKey, list);
    }
    for (const [key, list] of map.entries()) {
      map.set(key, sortBacklog(list));
    }
    return map;
  }, [assignableSprints, backlogCapableTasks]);

  const epicMetrics = useMemo(() => {
    const metrics = new Map<
      string,
      { total: number; done: number; points: number; donePoints: number }
    >();
    const fallbackKeys = new Set<string>();
    for (const epic of epics) {
      if (epic.epicProgress) {
        metrics.set(epic.key, {
          total: epic.epicProgress.total,
          done: epic.epicProgress.completed,
          points: epic.epicProgress.totalPoints,
          donePoints: epic.epicProgress.completedPoints,
        });
      } else {
        metrics.set(epic.key, { total: 0, done: 0, points: 0, donePoints: 0 });
        fallbackKeys.add(epic.key);
      }
    }
    if (fallbackKeys.size > 0) {
      for (const task of epicSource) {
        if (!task.epic?.key || !fallbackKeys.has(task.epic.key)) continue;
        const entry = metrics.get(task.epic.key);
        if (!entry) continue;
        entry.total += 1;
        const pts = task.storyPoints ?? 0;
        entry.points += pts;
        if (task.status === 'done') {
          entry.done += 1;
          entry.donePoints += pts;
        }
      }
    }
    return metrics;
  }, [epics, epicSource]);

  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['tasks'] }),
      client.invalidateQueries({ queryKey: ['sprints', project.key] }),
      client.invalidateQueries({ queryKey: ['projects'] }),
    ]);
  }

  async function moveTaskToSprint(
    task: TaskSummary,
    targetSprintKey: string | null,
    beforeTaskKey?: string,
  ) {
    if (!canEdit) return;
    if (task.key === beforeTaskKey) return;
    const previousSprintKey = task.sprint?.key ?? null;
    if (previousSprintKey === targetSprintKey && !beforeTaskKey) return;
    setMoveError('');
    try {
      const updated = await api.reorderTask(
        task.key,
        {
          rankScope: 'backlog',
          sprintKey: targetSprintKey,
          ...(beforeTaskKey ? { beforeTaskKey } : {}),
        },
        task.version,
      );
      await refresh();
      if (previousSprintKey !== targetSprintKey) {
        const destinationName = targetSprintKey
          ? (assignableSprints.find((s) => s.key === targetSprintKey)?.name ?? 'sprint')
          : 'Product backlog';
        notify(`Moved ${task.issueKey ?? task.reference} to ${destinationName}`, async () => {
          await api.reorderTask(
            task.key,
            { rankScope: 'backlog', sprintKey: previousSprintKey },
            updated.version,
          );
          await refresh();
        });
      }
    } catch {
      setMoveError('Could not move issue. Please refresh and try again.');
    }
  }

  function submitInlineIssue(
    event: FormEvent<HTMLFormElement>,
    containerKey: string,
    sprintKey: string | null,
  ) {
    event.preventDefault();
    const title = (inlineTitles[containerKey] ?? '').trim();
    if (!title || createTask.isPending) return;
    createTask.mutate(
      {
        title,
        projectKey: project.key,
        issueType: 'task',
        sprintKey,
        ...(selectedEpic ? { epicKey: selectedEpic } : {}),
      },
      {
        onSuccess: () => {
          setInlineTitles((current) => ({ ...current, [containerKey]: '' }));
        },
      },
    );
  }

  function renderIssueRow(task: TaskSummary, containerSprintKey: string | null) {
    return (
      <article
        aria-label={task.title}
        className={`backlog-issue-row${task.status === 'done' ? ' is-done' : ''}`}
        data-task-key={task.key}
        draggable={canEdit}
        key={task.key}
        onDragEnd={() => setDraggedKey(null)}
        onDragOver={(event) => {
          if (canEdit) event.preventDefault();
        }}
        onDragStart={(event) => {
          setDraggedKey(task.key);
          event.dataTransfer.setData('text/plain', task.key);
          event.dataTransfer.effectAllowed = 'move';
        }}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const key = event.dataTransfer.getData('text/plain') || draggedKey;
          const moving = backlogCapableTasks.find((item) => item.key === key);
          setDraggedKey(null);
          if (moving) void moveTaskToSprint(moving, containerSprintKey, task.key);
        }}
      >
        <div className="backlog-issue-main">
          <IssueTypeIcon type={task.issueType} />
          <IssueKeyChip task={task} />
          <button
            className="backlog-issue-title"
            onClick={() => onOpenTask(task.key)}
            type="button"
          >
            {task.title}
          </button>
          <EpicBadge epic={task.epic} />
        </div>
        <div className="backlog-issue-meta">
          <span className="backlog-status-pill" title={statusLabels[task.status]}>
            <StatusGlyph status={task.status} />
            <span>{statusLabels[task.status]}</span>
          </span>
          <PriorityDot priority={task.priority} />
          <StoryPointsBadge points={task.storyPoints} />
          <Avatar email={task.assignee?.email} name={task.assignee?.name ?? null} />
          {canEdit && sprintsEnabled ? (
            <select
              aria-label={`Sprint for ${task.title}`}
              className="backlog-sprint-select"
              onChange={(event) => {
                const value = event.target.value;
                void moveTaskToSprint(task, value === '' ? null : value);
              }}
              value={task.sprint?.key ?? ''}
            >
              <option value="">Backlog</option>
              {assignableSprints.map((sprint) => (
                <option key={sprint.key} value={sprint.key}>
                  {sprint.name}
                </option>
              ))}
            </select>
          ) : null}
        </div>
      </article>
    );
  }

  function renderSprintContainer(sprint: Sprint) {
    const items = tasksBySprint.get(sprint.key) ?? [];
    const pct =
      sprint.totalPoints > 0
        ? Math.round((sprint.completedPoints / sprint.totalPoints) * 100)
        : sprint.issueCount > 0
          ? Math.round((sprint.completedIssueCount / sprint.issueCount) * 100)
          : 0;
    return (
      <section
        aria-label={sprint.name}
        className={`sprint-container is-${sprint.state}`}
        key={sprint.key}
        onDragOver={(event) => {
          if (canEdit) event.preventDefault();
        }}
        onDrop={(event) => {
          event.preventDefault();
          const key = event.dataTransfer.getData('text/plain') || draggedKey;
          const moving = backlogCapableTasks.find((item) => item.key === key);
          setDraggedKey(null);
          if (moving) void moveTaskToSprint(moving, sprint.key);
        }}
      >
        <header className="sprint-container-header">
          <div className="sprint-container-title">
            <span className={`sprint-state-badge is-${sprint.state}`}>
              {sprint.state === 'active' ? 'Active' : 'Planned'}
            </span>
            <strong>{sprint.name}</strong>
            <span className="sprint-dates">
              <Calendar aria-hidden="true" size={13} />
              {formatSprintDates(sprint.startDate, sprint.endDate)}
            </span>
            <span className="sprint-metrics">
              {sprint.completedIssueCount}/{sprint.issueCount} done · {sprint.completedPoints}/
              {sprint.totalPoints} pts ({pct}%)
            </span>
          </div>
          <div className="sprint-container-actions">
            {sprint.state === 'active' ? (
              <>
                <button className="button-quiet" onClick={onOpenBoard} type="button">
                  <Kanban aria-hidden="true" size={14} /> Open board
                </button>
                {canEdit ? (
                  <button
                    className="button-primary"
                    onClick={() => setCompletingSprint(sprint)}
                    type="button"
                  >
                    <CheckCircle2 aria-hidden="true" size={14} /> Complete sprint
                  </button>
                ) : null}
              </>
            ) : canEdit ? (
              <>
                <button
                  className="button-primary"
                  disabled={Boolean(activeSprint)}
                  onClick={() => setStartingSprint(sprint)}
                  title={
                    activeSprint
                      ? `Complete ${activeSprint.name} before starting another sprint`
                      : 'Start this sprint'
                  }
                  type="button"
                >
                  <Play aria-hidden="true" size={14} /> Start sprint
                </button>
                <button
                  aria-label={`Delete ${sprint.name}`}
                  className="icon-button"
                  disabled={deleteSprint.isPending}
                  onClick={() => setDeletingSprint(sprint)}
                  title="Delete planned sprint"
                  type="button"
                >
                  <Trash2 aria-hidden="true" size={14} />
                </button>
              </>
            ) : null}
            {canEdit ? (
              <button
                aria-label={`Edit ${sprint.name}`}
                className="icon-button"
                onClick={() => setEditingSprint(sprint)}
                title="Edit sprint"
                type="button"
              >
                <Edit3 aria-hidden="true" size={14} />
              </button>
            ) : null}
          </div>
        </header>
        {sprint.goal ? <p className="sprint-goal-text">{sprint.goal}</p> : null}
        <div className="sprint-progress-bar" aria-hidden="true">
          <div className="sprint-progress-fill" style={{ width: `${pct}%` }} />
        </div>

        <div className="sprint-issue-list">
          {items.length ? (
            items.map((task) => renderIssueRow(task, sprint.key))
          ) : (
            <p className="sprint-empty-drop">
              Drag issues here from the backlog or add one below to plan this sprint.
            </p>
          )}
        </div>

        {canEdit ? (
          <form
            className="sprint-inline-add"
            onSubmit={(event) => submitInlineIssue(event, sprint.key, sprint.key)}
          >
            <input
              aria-label={`Add issue to ${sprint.name}`}
              maxLength={240}
              onChange={(event) =>
                setInlineTitles((current) => ({ ...current, [sprint.key]: event.target.value }))
              }
              placeholder={`+ Add issue to ${sprint.name}…`}
              value={inlineTitles[sprint.key] ?? ''}
            />
            <button
              className="button-quiet"
              disabled={createTask.isPending || !(inlineTitles[sprint.key] ?? '').trim()}
              type="submit"
            >
              Add
            </button>
          </form>
        ) : null}
      </section>
    );
  }

  const backlogItems = tasksBySprint.get(null) ?? [];
  const backlogPoints = backlogItems.reduce((sum, task) => sum + (task.storyPoints ?? 0), 0);

  return (
    <div className="sprint-backlog-view">
      {moveError ? <p role="alert">{moveError}</p> : null}
      {sprintsQuery.isError ? <p role="alert">Unable to load sprints for this project.</p> : null}

      <section aria-label="Project epics" className="epics-strip">
        <header className="epics-strip-header">
          <strong>
            <Zap aria-hidden="true" size={15} /> Epics ({epics.length})
          </strong>
          <div className="epics-strip-actions">
            {selectedEpic ? (
              <button
                className="button-quiet"
                onClick={() => onSelectEpic(undefined)}
                type="button"
              >
                Show all epics
              </button>
            ) : null}
            {canEdit ? (
              <button
                className="button-quiet"
                onClick={() => onAddIssue({ projectKey: project.key, issueType: 'epic' })}
                type="button"
              >
                <Plus aria-hidden="true" size={14} /> New epic
              </button>
            ) : null}
          </div>
        </header>
        {epics.length ? (
          <div className="epics-cards">
            {epics.map((epic) => {
              const stats = epicMetrics.get(epic.key) ?? {
                total: 0,
                done: 0,
                points: 0,
                donePoints: 0,
              };
              const pct = stats.total > 0 ? Math.round((stats.done / stats.total) * 100) : 0;
              const isSelected = selectedEpic === epic.key;
              return (
                <div className={`epic-card${isSelected ? ' is-selected' : ''}`} key={epic.key}>
                  <button
                    className="epic-card-filter"
                    onClick={() => onSelectEpic(isSelected ? undefined : epic.key)}
                    type="button"
                  >
                    <IssueKeyChip task={epic} />
                    <strong>{epic.title}</strong>
                    <span className="epic-card-stats">
                      {stats.done}/{stats.total} done
                      {stats.points > 0 ? ` · ${stats.donePoints}/${stats.points} pts` : ''}
                    </span>
                    <div className="sprint-progress-bar" aria-hidden="true">
                      <div className="sprint-progress-fill" style={{ width: `${pct}%` }} />
                    </div>
                  </button>
                  <button
                    aria-label={`Open epic ${epic.title}`}
                    className="button-quiet epic-card-open"
                    onClick={() => onOpenTask(epic.key)}
                    type="button"
                  >
                    Details
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="sprint-empty-drop">
            No epics yet. Group larger initiatives into epics to track progress across sprints.
          </p>
        )}
      </section>

      {!sprintsEnabled ? (
        <section className="sprints-enable-banner">
          <div>
            <strong>Sprints are turned off for {project.name}</strong>
            <p>
              Enable sprints to plan iterations, run an active sprint board, and roll over
              unfinished work automatically.
            </p>
          </div>
          {canConfigureProject ? (
            <button
              className="button-primary"
              disabled={patchProject.isPending}
              onClick={() => patchProject.mutate({ sprintsEnabled: true })}
              type="button"
            >
              {patchProject.isPending ? 'Enabling…' : 'Enable sprints'}
            </button>
          ) : null}
        </section>
      ) : (
        <div className="sprints-stack">
          <div className="sprints-stack-toolbar">
            <h3>Sprints</h3>
            {canEdit ? (
              <button
                className="button-secondary"
                onClick={() => setCreateSprintOpen(true)}
                type="button"
              >
                <Plus aria-hidden="true" size={14} /> Create sprint
              </button>
            ) : null}
          </div>
          {activeSprint ? renderSprintContainer(activeSprint) : null}
          {plannedSprints.map(renderSprintContainer)}
          {!activeSprint && plannedSprints.length === 0 ? (
            <p className="sprint-empty-drop">
              No active or planned sprints. Create a sprint to pull work from the backlog.
            </p>
          ) : null}
        </div>
      )}

      <section
        aria-label="Product backlog"
        className="sprint-container is-backlog"
        onDragOver={(event) => {
          if (canEdit) event.preventDefault();
        }}
        onDrop={(event) => {
          event.preventDefault();
          const key = event.dataTransfer.getData('text/plain') || draggedKey;
          const moving = backlogCapableTasks.find((item) => item.key === key);
          setDraggedKey(null);
          if (moving) void moveTaskToSprint(moving, null);
        }}
      >
        <header className="sprint-container-header">
          <div className="sprint-container-title">
            <strong>Product Backlog</strong>
            <span className="sprint-metrics">
              {backlogItems.length} {backlogItems.length === 1 ? 'issue' : 'issues'} ·{' '}
              {backlogPoints} pts
            </span>
          </div>
          {canEdit ? (
            <button
              className="button-quiet"
              onClick={() =>
                onAddIssue({
                  projectKey: project.key,
                  sprintKey: null,
                  ...(selectedEpic ? { epicKey: selectedEpic } : {}),
                })
              }
              type="button"
            >
              <Plus aria-hidden="true" size={14} /> New backlog issue
            </button>
          ) : null}
        </header>
        <div className="sprint-issue-list">
          {backlogItems.length ? (
            backlogItems.map((task) => renderIssueRow(task, null))
          ) : (
            <p className="sprint-empty-drop">Product backlog is clear.</p>
          )}
        </div>
        {canEdit ? (
          <form
            className="sprint-inline-add"
            onSubmit={(event) => submitInlineIssue(event, '__backlog__', null)}
          >
            <input
              aria-label="Add issue to product backlog"
              maxLength={240}
              onChange={(event) =>
                setInlineTitles((current) => ({ ...current, __backlog__: event.target.value }))
              }
              placeholder="+ Add issue to product backlog…"
              value={inlineTitles.__backlog__ ?? ''}
            />
            <button
              className="button-quiet"
              disabled={createTask.isPending || !(inlineTitles.__backlog__ ?? '').trim()}
              type="submit"
            >
              Add
            </button>
          </form>
        ) : null}
      </section>

      {completedSprints.length > 0 ? (
        <details className="completed-sprints-history">
          <summary>Completed sprints ({completedSprints.length})</summary>
          <div className="completed-sprints-list">
            {completedSprints.map((sprint) => (
              <article className="completed-sprint-row" key={sprint.key}>
                <div>
                  <strong>{sprint.name}</strong>
                  <span className="sprint-dates">
                    {formatSprintDates(sprint.startDate, sprint.endDate)}
                  </span>
                  {sprint.goal ? <p className="sprint-goal-text">{sprint.goal}</p> : null}
                </div>
                <div className="completed-sprint-velocity">
                  <span>
                    Done:{' '}
                    <strong>
                      {sprint.snapshot?.completedIssueCount ?? sprint.completedIssueCount}
                    </strong>{' '}
                    ({sprint.snapshot?.completedPoints ?? sprint.completedPoints} pts)
                  </span>
                  <span>
                    Rolled over: <strong>{sprint.snapshot?.rolledOverIssueCount ?? 0}</strong> (
                    {sprint.snapshot?.rolledOverPoints ?? 0} pts)
                  </span>
                </div>
              </article>
            ))}
          </div>
        </details>
      ) : null}

      <SprintFormDialog
        onOpenChange={setCreateSprintOpen}
        open={createSprintOpen}
        projectKey={project.key}
      />
      {editingSprint ? (
        <SprintFormDialog
          onOpenChange={(open) => !open && setEditingSprint(undefined)}
          open
          projectKey={project.key}
          sprint={editingSprint}
        />
      ) : null}
      {startingSprint ? (
        <StartSprintDialog
          onOpenChange={(open) => !open && setStartingSprint(undefined)}
          open
          projectKey={project.key}
          sprint={startingSprint}
          today={today}
        />
      ) : null}
      {completingSprint ? (
        <CompleteSprintDialog
          onOpenChange={(open) => !open && setCompletingSprint(undefined)}
          open
          plannedSprints={plannedSprints}
          projectKey={project.key}
          sprint={completingSprint}
        />
      ) : null}
      {deletingSprint ? (
        <Modal
          description={
            deletingSprint.issueCount > 0
              ? `Deleting "${deletingSprint.name}" will return ${deletingSprint.issueCount} ${deletingSprint.issueCount === 1 ? 'issue' : 'issues'} to the product backlog. The sprint name, goal, and dates cannot be recovered.`
              : `Delete planned sprint "${deletingSprint.name}"? This cannot be undone.`
          }
          onOpenChange={(open) => !open && setDeletingSprint(undefined)}
          open
          title="Delete planned sprint?"
        >
          <div className="modal-actions">
            <button
              className="button-quiet"
              onClick={() => setDeletingSprint(undefined)}
              type="button"
            >
              Cancel
            </button>
            <button
              className="button-danger"
              disabled={deleteSprint.isPending}
              onClick={() =>
                deleteSprint.mutate(deletingSprint.key, {
                  onSuccess: () => setDeletingSprint(undefined),
                })
              }
              type="button"
            >
              {deleteSprint.isPending ? 'Deleting…' : 'Delete sprint'}
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
