import { useMemo, useState } from 'react';
import {
  type TaskPlanning,
  taskPlanningShape,
  validTaskPlanning,
} from '../../../shared/task-planning';
import { ApiError } from '../api/client';
import { usePatchTask } from '../api/queries';
import type { TaskDetail } from '../api/types';
import { PlanningFields } from '../ui/PlanningFields';
import { useTaskCalendar } from './useTaskCalendar';

type PlanningDraft = Partial<Omit<TaskPlanning, 'dueDate'>>;
const fields = ['dueTime', 'dueTimezone', 'durationMinutes', 'deadlineDate'] as const;
const labels = {
  dueTime: 'Scheduled time',
  dueTimezone: 'Time zone',
  durationMinutes: 'Duration (minutes)',
  deadlineDate: 'Deadline',
};
type Expected = { version: number; revision?: string };
function observed(task: TaskDetail): Expected {
  return {
    version: task.version,
    ...(task.revision === undefined ? {} : { revision: task.revision }),
  };
}

export function TaskPlanningEditor({ task }: { task: TaskDetail }) {
  const patch = usePatchTask();
  const { timezone } = useTaskCalendar();
  const [draft, setDraft] = useState<PlanningDraft>({});
  const [expected, setExpected] = useState<Expected | null>(null);
  const saved = useMemo(
    () => ({
      dueDate: task.dueDate,
      dueTime: task.dueTime ?? null,
      dueTimezone: task.dueTimezone ?? null,
      durationMinutes: task.durationMinutes ?? null,
      deadlineDate: task.deadlineDate ?? null,
    }),
    [task],
  );
  // Only edited fields override fresh server data. Never snapshot the scheduled date.
  const value = { ...saved, ...draft };
  const conflict = patch.isError && patch.error instanceof ApiError && patch.error.status === 409;
  const newer =
    expected && (task.version !== expected.version || task.revision !== expected.revision);
  const valid =
    validTaskPlanning(value) &&
    Object.entries(taskPlanningShape).every(
      ([key, schema]) => schema.safeParse(value[key as keyof typeof taskPlanningShape]).success,
    );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && expected && Object.keys(draft).length && !conflict) {
          patch.mutate(
            { key: task.key, patch: draft, expected },
            {
              onSuccess: () => {
                setDraft({});
                setExpected(null);
              },
            },
          );
        }
      }}
    >
      <PlanningFields
        defaultTimezone={timezone}
        value={value}
        onChange={(next) => {
          const changes = Object.fromEntries(
            fields.filter((key) => next[key] !== value[key]).map((key) => [key, next[key]]),
          );
          const nextDraft: PlanningDraft = { ...draft, ...changes };
          for (const field of fields)
            if (nextDraft[field] === saved[field]) delete nextDraft[field];
          setDraft(nextDraft);
          setExpected((previous) =>
            Object.keys(nextDraft).length ? (previous ?? observed(task)) : null,
          );
        }}
        disabled={!task.canEdit || patch.isPending}
      />
      {task.canEdit ? (
        <button
          className="button-primary"
          type="submit"
          disabled={
            !valid || patch.isPending || !Object.keys(draft).length || !expected || conflict
          }
        >
          Save planning
        </button>
      ) : null}
      {conflict ? (
        <div role="alert">
          <p>
            This task changed while you were editing. Your edits are retained. Review the latest
            saved values before trying again.
          </p>
          {newer ? (
            <ul aria-label="Latest saved planning">
              {fields
                .filter((field) => field in draft)
                .map((field) => (
                  <li key={field}>
                    {labels[field]}: {saved[field] ?? 'None'}
                  </li>
                ))}
            </ul>
          ) : (
            <p>Waiting for the latest task to refresh.</p>
          )}
          <button
            className="button-quiet"
            type="button"
            onClick={() => {
              setDraft({});
              setExpected(null);
              patch.reset();
            }}
          >
            Discard edits and use latest planning
          </button>
          <button
            className="button-quiet"
            type="button"
            disabled={!newer}
            onClick={() => {
              setExpected(observed(task));
              patch.reset();
            }}
          >
            Keep edits against latest version
          </button>
        </div>
      ) : null}
      <p role="status">
        {!valid
          ? 'Choose a scheduled date for the time, or clear it, and check the time zone and duration.'
          : patch.isError
            ? `${patch.error?.message ?? 'Could not save planning.'} Your edits are retained.`
            : patch.isPending
              ? 'Saving planning…'
              : Object.keys(draft).length
                ? 'Unsaved planning changes.'
                : patch.isSuccess
                  ? 'Planning saved.'
                  : ''}
      </p>
    </form>
  );
}
