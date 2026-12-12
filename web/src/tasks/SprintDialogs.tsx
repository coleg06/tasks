import { type FormEvent, useEffect, useState } from 'react';
import { addLocalDays } from '../../../shared/local-date';
import { ApiError } from '../api/client';
import {
  useCompleteSprint,
  useCreateSprint,
  useStartSprint,
  useUpdateSprint,
} from '../api/queries';
import type { Sprint } from '../api/types';
import { Modal } from '../ui/Modal';

export function SprintFormDialog({
  open,
  onOpenChange,
  projectKey,
  sprint,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectKey: string;
  sprint?: Sprint | undefined;
}) {
  const createSprint = useCreateSprint(projectKey);
  const updateSprint = useUpdateSprint(projectKey);
  const [name, setName] = useState(sprint?.name ?? '');
  const [goal, setGoal] = useState(sprint?.goal ?? '');
  const [startDate, setStartDate] = useState(sprint?.startDate ?? '');
  const [endDate, setEndDate] = useState(sprint?.endDate ?? '');

  useEffect(() => {
    if (!open) return;
    setName(sprint?.name ?? '');
    setGoal(sprint?.goal ?? '');
    setStartDate(sprint?.startDate ?? '');
    setEndDate(sprint?.endDate ?? '');
  }, [open, sprint]);

  const mutation = sprint ? updateSprint : createSprint;
  const isActive = sprint?.state === 'active';

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sprint) {
      updateSprint.mutate(
        {
          sprintKey: sprint.key,
          ...(name.trim() ? { name: name.trim() } : {}),
          goal: goal.trim(),
          startDate: startDate || null,
          endDate: endDate || null,
        },
        { onSuccess: () => onOpenChange(false) },
      );
    } else {
      createSprint.mutate(
        {
          ...(name.trim() ? { name: name.trim() } : {}),
          goal: goal.trim(),
          startDate: startDate || null,
          endDate: endDate || null,
        },
        { onSuccess: () => onOpenChange(false) },
      );
    }
  }

  return (
    <Modal
      onOpenChange={onOpenChange}
      open={open}
      title={sprint ? `Edit ${sprint.name}` : 'Create sprint'}
      description="Set the sprint name, goal, and optional target dates."
    >
      <form className="stack-form" onSubmit={submit}>
        <label htmlFor="sprint-name">
          Sprint name
          <input
            id="sprint-name"
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            placeholder="Leave blank for automatic numbering"
            required={Boolean(sprint)}
            value={name}
          />
        </label>
        <label htmlFor="sprint-goal">
          Sprint goal
          <textarea
            id="sprint-goal"
            maxLength={2000}
            onChange={(event) => setGoal(event.target.value)}
            placeholder="What outcome defines a successful sprint?"
            rows={3}
            value={goal}
          />
        </label>
        <div className="sprint-date-row">
          <label htmlFor="sprint-start-date">
            Start date
            <input
              id="sprint-start-date"
              onChange={(event) => setStartDate(event.target.value)}
              required={isActive}
              type="date"
              value={startDate}
            />
          </label>
          <label htmlFor="sprint-end-date">
            End date
            <input
              id="sprint-end-date"
              min={startDate || undefined}
              onChange={(event) => setEndDate(event.target.value)}
              required={isActive}
              type="date"
              value={endDate}
            />
          </label>
        </div>
        <button className="button-primary" disabled={mutation.isPending} type="submit">
          {mutation.isPending ? 'Saving…' : sprint ? 'Save sprint' : 'Create sprint'}
        </button>
        {mutation.isError ? (
          <p className="form-message is-error" role="alert">
            {mutation.error instanceof ApiError ? mutation.error.message : 'Unable to save sprint.'}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

export function StartSprintDialog({
  open,
  onOpenChange,
  projectKey,
  sprint,
  today,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectKey: string;
  sprint: Sprint;
  today: string;
}) {
  const startSprint = useStartSprint(projectKey);
  const [name, setName] = useState(sprint.name);
  const [goal, setGoal] = useState(sprint.goal);
  const [startDate, setStartDate] = useState(sprint.startDate ?? today);
  const [endDate, setEndDate] = useState(sprint.endDate ?? addLocalDays(today, 14));

  useEffect(() => {
    if (!open) return;
    setName(sprint.name);
    setGoal(sprint.goal);
    setStartDate(sprint.startDate ?? today);
    setEndDate(sprint.endDate ?? addLocalDays(today, 14));
  }, [open, sprint, today]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    startSprint.mutate(
      {
        sprintKey: sprint.key,
        name: name.trim() || sprint.name,
        goal: goal.trim(),
        startDate,
        endDate,
      },
      { onSuccess: () => onOpenChange(false) },
    );
  }

  return (
    <Modal
      onOpenChange={onOpenChange}
      open={open}
      title={`Start ${sprint.name}`}
      description={`${sprint.issueCount} ${sprint.issueCount === 1 ? 'issue' : 'issues'} (${sprint.totalPoints} pts) will become active on the sprint board.`}
    >
      <form className="stack-form" onSubmit={submit}>
        <label htmlFor="start-sprint-name">
          Sprint name
          <input
            id="start-sprint-name"
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            required
            value={name}
          />
        </label>
        <div className="sprint-date-row">
          <label htmlFor="start-sprint-start">
            Start date
            <input
              id="start-sprint-start"
              onChange={(event) => setStartDate(event.target.value)}
              required
              type="date"
              value={startDate}
            />
          </label>
          <label htmlFor="start-sprint-end">
            End date
            <input
              id="start-sprint-end"
              min={startDate || undefined}
              onChange={(event) => setEndDate(event.target.value)}
              required
              type="date"
              value={endDate}
            />
          </label>
        </div>
        <label htmlFor="start-sprint-goal">
          Sprint goal
          <textarea
            id="start-sprint-goal"
            maxLength={2000}
            onChange={(event) => setGoal(event.target.value)}
            placeholder="Goal for this iteration"
            rows={3}
            value={goal}
          />
        </label>
        <button className="button-primary" disabled={startSprint.isPending} type="submit">
          {startSprint.isPending ? 'Starting…' : 'Start sprint'}
        </button>
        {startSprint.isError ? (
          <p className="form-message is-error" role="alert">
            {startSprint.error instanceof ApiError
              ? startSprint.error.message
              : 'Unable to start sprint.'}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

export function CompleteSprintDialog({
  open,
  onOpenChange,
  projectKey,
  sprint,
  plannedSprints,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectKey: string;
  sprint: Sprint;
  plannedSprints: Sprint[];
}) {
  const completeSprint = useCompleteSprint(projectKey);
  const [rolloverTarget, setRolloverTarget] = useState<'backlog' | 'sprint'>('backlog');
  const [targetSprintKey, setTargetSprintKey] = useState(plannedSprints[0]?.key ?? '');

  const unfinishedCount = Math.max(0, sprint.issueCount - sprint.completedIssueCount);
  const unfinishedPoints = Math.max(0, sprint.totalPoints - sprint.completedPoints);

  useEffect(() => {
    if (!open) return;
    setRolloverTarget('backlog');
    setTargetSprintKey(plannedSprints[0]?.key ?? '');
  }, [open, plannedSprints]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    completeSprint.mutate(
      {
        sprintKey: sprint.key,
        rolloverTarget,
        ...(rolloverTarget === 'sprint' && targetSprintKey ? { targetSprintKey } : {}),
      },
      { onSuccess: () => onOpenChange(false) },
    );
  }

  return (
    <Modal
      onOpenChange={onOpenChange}
      open={open}
      title={`Complete ${sprint.name}`}
      description="Completed issues stay in this sprint's history. Choose where unfinished issues should move."
    >
      <div className="sprint-complete-summary">
        <div>
          <strong>{sprint.completedIssueCount}</strong>
          <span>Completed issues ({sprint.completedPoints} pts)</span>
        </div>
        <div>
          <strong>{unfinishedCount}</strong>
          <span>Unfinished issues ({unfinishedPoints} pts)</span>
        </div>
      </div>

      <form className="stack-form" onSubmit={submit}>
        {unfinishedCount > 0 ? (
          <label htmlFor="sprint-rollover-target">
            Move unfinished issues to
            <select
              id="sprint-rollover-target"
              onChange={(event) => {
                const value = event.target.value;
                if (value === 'backlog') {
                  setRolloverTarget('backlog');
                } else {
                  setRolloverTarget('sprint');
                  setTargetSprintKey(value);
                }
              }}
              value={rolloverTarget === 'backlog' ? 'backlog' : targetSprintKey}
            >
              <option value="backlog">Product backlog</option>
              {plannedSprints.map((candidate) => (
                <option key={candidate.key} value={candidate.key}>
                  {candidate.name} (Planned)
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="form-message">All issues in this sprint are done.</p>
        )}
        <button className="button-primary" disabled={completeSprint.isPending} type="submit">
          {completeSprint.isPending ? 'Completing…' : 'Complete sprint'}
        </button>
        {completeSprint.isError ? (
          <p className="form-message is-error" role="alert">
            {completeSprint.error instanceof ApiError
              ? completeSprint.error.message
              : 'Unable to complete sprint.'}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
