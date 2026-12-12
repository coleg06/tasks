import { Calendar, CheckCircle2, Edit3, Layers, Play } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSprints } from '../api/queries';
import type { Assignee, Project, Sprint, TaskPatch, TaskSummary } from '../api/types';
import { groupTasks } from './grouping';
import { CompleteSprintDialog, SprintFormDialog, StartSprintDialog } from './SprintDialogs';
import { TaskBoard } from './TaskBoard';

function daysRemaining(endDate: string | null, today: string): string | null {
  if (!endDate) return null;
  const end = new Date(`${endDate}T12:00:00Z`).getTime();
  const current = new Date(`${today}T12:00:00Z`).getTime();
  const diff = Math.round((end - current) / (24 * 60 * 60 * 1000));
  if (diff < 0) return `${Math.abs(diff)}d overdue`;
  if (diff === 0) return 'Ends today';
  return `${diff}d remaining`;
}

export function ActiveSprintBoard({
  project,
  tasks,
  projects,
  assignees,
  calendar,
  today,
  canEdit,
  onOpenTask,
  onOpenPlanning,
  onAddIssue,
}: {
  project: Project;
  tasks: TaskSummary[];
  projects: Project[];
  assignees: Assignee[];
  calendar: { now: Date; timezone: string };
  today: string;
  canEdit: (task: TaskSummary) => boolean;
  onOpenTask: (key: string) => void;
  onOpenPlanning: () => void;
  onAddIssue: (patch: TaskPatch) => void;
}) {
  const sprintsQuery = useSprints(project.key, true);
  const [editing, setEditing] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [startingSprint, setStartingSprint] = useState<Sprint | undefined>();

  const sprints = sprintsQuery.data?.sprints ?? [];
  const activeSprint = sprints.find((sprint) => sprint.state === 'active');
  const plannedSprints = sprints.filter((sprint) => sprint.state === 'planned');

  const sprintTasks = useMemo(
    () =>
      activeSprint
        ? tasks.filter(
            (task) =>
              task.sprint?.key === activeSprint.key && !task.parent && task.issueType !== 'epic',
          )
        : [],
    [activeSprint, tasks],
  );

  const groups = useMemo(
    () => groupTasks(sprintTasks, 'status', { projects, assignees, today }),
    [sprintTasks, projects, assignees, today],
  );

  if (sprintsQuery.isLoading) {
    return <div className="detail-loading">Loading active sprint…</div>;
  }

  if (sprintsQuery.isError) {
    return (
      <div className="tasks-empty" role="alert">
        <strong>Unable to load sprints</strong>
        <span>Retry or switch to the project list view.</span>
      </div>
    );
  }

  if (!activeSprint) {
    const nextPlanned = plannedSprints[0];
    return (
      <div className="tasks-empty sprint-empty-state">
        <Layers aria-hidden="true" />
        <strong>No active sprint in {project.name}</strong>
        <span>
          {nextPlanned
            ? `Start ${nextPlanned.name} (${nextPlanned.issueCount} issues) or open Backlog & Sprints to plan work.`
            : 'Plan a sprint in Backlog & Sprints and start it to track work on the sprint board.'}
        </span>
        <div className="tasks-empty-actions">
          {nextPlanned && project.canEditTasks ? (
            <button
              className="button-primary"
              onClick={() => setStartingSprint(nextPlanned)}
              type="button"
            >
              <Play aria-hidden="true" size={14} /> Start {nextPlanned.name}
            </button>
          ) : null}
          <button className="button-quiet" onClick={onOpenPlanning} type="button">
            Open Backlog & Sprints
          </button>
        </div>
        {startingSprint ? (
          <StartSprintDialog
            onOpenChange={(open) => !open && setStartingSprint(undefined)}
            open
            projectKey={project.key}
            sprint={startingSprint}
            today={today}
          />
        ) : null}
      </div>
    );
  }

  const pct =
    activeSprint.totalPoints > 0
      ? Math.round((activeSprint.completedPoints / activeSprint.totalPoints) * 100)
      : activeSprint.issueCount > 0
        ? Math.round((activeSprint.completedIssueCount / activeSprint.issueCount) * 100)
        : 0;
  const remaining = daysRemaining(activeSprint.endDate, today);

  return (
    <div className="active-sprint-view">
      <header className="active-sprint-banner">
        <div className="active-sprint-info">
          <div className="active-sprint-title-row">
            <span className="sprint-state-badge is-active">Active Sprint</span>
            <h2>{activeSprint.name}</h2>
            <span className="sprint-dates">
              <Calendar aria-hidden="true" size={13} />
              {activeSprint.startDate} – {activeSprint.endDate}
              {remaining ? ` · ${remaining}` : ''}
            </span>
          </div>
          {activeSprint.goal ? <p className="sprint-goal-text">{activeSprint.goal}</p> : null}
          <div className="active-sprint-progress-row">
            <span>
              {activeSprint.completedIssueCount}/{activeSprint.issueCount} issues done ·{' '}
              {activeSprint.completedPoints}/{activeSprint.totalPoints} pts ({pct}%)
            </span>
            <div className="sprint-progress-bar" aria-hidden="true">
              <div className="sprint-progress-fill" style={{ width: `${pct}%` }} />
            </div>
          </div>
        </div>
        {project.canEditTasks ? (
          <div className="active-sprint-actions">
            <button className="button-quiet" onClick={() => setEditing(true)} type="button">
              <Edit3 aria-hidden="true" size={14} /> Edit sprint
            </button>
            <button className="button-primary" onClick={() => setCompleting(true)} type="button">
              <CheckCircle2 aria-hidden="true" size={14} /> Complete sprint
            </button>
          </div>
        ) : null}
      </header>

      <TaskBoard
        calendar={calendar}
        canCreate={() => project.canEditTasks}
        canEdit={canEdit}
        canMoveTo={() => project.canEditTasks}
        groups={groups}
        hideProject
        onAdd={(defaults) =>
          onAddIssue({ ...defaults, projectKey: project.key, sprintKey: activeSprint.key })
        }
        onOpen={onOpenTask}
      />

      <SprintFormDialog
        onOpenChange={setEditing}
        open={editing}
        projectKey={project.key}
        sprint={activeSprint}
      />
      <CompleteSprintDialog
        onOpenChange={setCompleting}
        open={completing}
        plannedSprints={plannedSprints}
        projectKey={project.key}
        sprint={activeSprint}
      />
    </div>
  );
}
