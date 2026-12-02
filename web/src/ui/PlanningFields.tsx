import type { TaskPlanning } from '../../../shared/task-planning';

export function PlanningFields({
  value,
  onChange,
  disabled = false,
  defaultTimezone,
}: {
  value: TaskPlanning;
  onChange: (value: TaskPlanning) => void;
  disabled?: boolean;
  defaultTimezone?: string;
}) {
  return (
    <fieldset disabled={disabled} className="task-create-grid">
      <legend>Planning</legend>
      <label>
        <span>Scheduled time</span>
        <input
          type="time"
          disabled={!value.dueDate && !value.dueTime}
          value={value.dueTime ?? ''}
          onChange={(event) =>
            onChange({
              ...value,
              dueTime: event.target.value || null,
              dueTimezone: event.target.value
                ? (value.dueTimezone ??
                  defaultTimezone ??
                  Intl.DateTimeFormat().resolvedOptions().timeZone)
                : null,
            })
          }
        />
      </label>
      <label>
        <span>Time zone (IANA)</span>
        <input
          placeholder="America/New_York"
          maxLength={100}
          disabled={!value.dueTime}
          required={Boolean(value.dueTime)}
          value={value.dueTimezone ?? ''}
          onChange={(event) => onChange({ ...value, dueTimezone: event.target.value || null })}
        />
      </label>
      <label>
        <span>Duration (minutes)</span>
        <input
          type="number"
          min={1}
          max={525600}
          step={1}
          value={value.durationMinutes ?? ''}
          onChange={(event) =>
            onChange({
              ...value,
              durationMinutes: event.target.value ? Number(event.target.value) : null,
            })
          }
        />
      </label>
      <label>
        <span>Deadline</span>
        <input
          type="date"
          value={value.deadlineDate ?? ''}
          onChange={(event) => onChange({ ...value, deadlineDate: event.target.value || null })}
        />
      </label>
      <p>
        Scheduled date is when to work. Today, upcoming and past-schedule labels follow that date.
        Deadline is a separate planning date; it does not change those views or send reminders.
        Times stay in the selected zone, including daylight saving changes.
      </p>
    </fieldset>
  );
}
