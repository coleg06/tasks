import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { useState } from 'react';
import { request } from '../api/client';

type Reminder = {
  reminder_key: string;
  task_key?: string;
  title?: string;
  effective_at: string | null;
  status: string;
};
function taskPath(key: string) {
  return `/api/tasks/${encodeURIComponent(key)}/reminders`;
}
export function tomorrowAtNine(now = new Date()) {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  return tomorrow.toISOString();
}
export function TaskReminders({ taskKey, dueDate }: { taskKey: string; dueDate: string | null }) {
  const cache = useQueryClient();
  const [custom, setCustom] = useState('');
  const query = useQuery({
    queryKey: ['reminders', taskKey],
    queryFn: () => request<{ reminders: Reminder[] }>(taskPath(taskKey)),
  });
  const change = useMutation({
    mutationFn: ({
      method = 'POST',
      key,
      data,
    }: {
      method?: string;
      key?: string;
      data?: unknown;
    }) =>
      request(`${taskPath(taskKey)}${key ? `/${encodeURIComponent(key)}` : ''}`, {
        method,
        ...(data ? { body: JSON.stringify(data) } : {}),
      }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['reminders'] });
    },
  });
  const absolute = (remindAt: string) => change.mutate({ data: { kind: 'absolute', remindAt } });
  return (
    <section className="detail-section">
      <h2>Reminders</h2>
      <p>Personal reminders. Date-only task deadlines use midnight UTC for “before due”.</p>
      <div className="reminder-actions">
        <button
          className="button-quiet"
          type="button"
          disabled={change.isPending}
          onClick={() => absolute(new Date(Date.now() + 3600000).toISOString())}
        >
          In 1 hour
        </button>
        <button
          className="button-quiet"
          type="button"
          disabled={change.isPending}
          onClick={() => absolute(tomorrowAtNine())}
        >
          Tomorrow 9:00 AM
        </button>
        <button
          className="button-quiet"
          type="button"
          disabled={!dueDate || change.isPending}
          onClick={() => change.mutate({ data: { kind: 'before_due', offsetMinutes: 30 } })}
        >
          30 min before due
        </button>
      </div>
      <form
        className="reminder-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (custom) absolute(new Date(custom).toISOString());
        }}
      >
        <label>
          Custom date &amp; time{' '}
          <input
            required
            type="datetime-local"
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
          />
        </label>
        <button className="button-primary" type="submit" disabled={!custom || change.isPending}>
          Add reminder
        </button>
      </form>
      {query.isError || change.isError ? (
        <p role="alert">Could not update reminders. Try again.</p>
      ) : null}
      {(query.data?.reminders ?? []).map((reminder) => (
        <div className="reminder-row" key={reminder.reminder_key}>
          <span>
            {reminder.effective_at
              ? new Date(reminder.effective_at).toLocaleString()
              : 'Waiting for due date'}{' '}
            · {reminder.status}
          </span>
          {(['+15m', '+1h', 'tomorrow'] as const).map((snooze) => (
            <button
              className="button-quiet"
              key={snooze}
              type="button"
              disabled={change.isPending}
              onClick={() =>
                change.mutate({ method: 'PATCH', key: reminder.reminder_key, data: { snooze } })
              }
            >
              Snooze {snooze}
            </button>
          ))}
          <button
            className="button-danger"
            type="button"
            disabled={change.isPending}
            onClick={() => change.mutate({ method: 'DELETE', key: reminder.reminder_key })}
          >
            Delete reminder
          </button>
        </div>
      ))}
    </section>
  );
}
export function DueReminders() {
  const cache = useQueryClient();
  const query = useQuery({
    queryKey: ['reminders', 'due'],
    queryFn: () => request<{ reminders: Reminder[] }>('/api/account/reminders/due'),
    refetchInterval: 60000,
  });
  const change = useMutation({
    mutationFn: ({ reminder, dismiss }: { reminder: Reminder; dismiss: boolean }) =>
      request(`${taskPath(reminder.task_key ?? '')}/${encodeURIComponent(reminder.reminder_key)}`, {
        method: 'PATCH',
        body: JSON.stringify(dismiss ? { dismiss: true } : { snooze: '+15m' }),
      }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['reminders'] });
    },
  });
  if (!query.data?.reminders?.length && !query.isError && !change.isError) return null;
  return (
    <details className="due-reminders">
      <summary>
        <Bell aria-hidden="true" /> Due reminders ({query.data?.reminders?.length ?? 0})
      </summary>
      {query.isError || change.isError ? (
        <p role="alert">Could not load or update reminders.</p>
      ) : null}
      {(query.data?.reminders ?? []).map((reminder) => (
        <div key={reminder.reminder_key}>
          <span>{reminder.title}</span>
          <a href={`/?task=${encodeURIComponent(reminder.task_key ?? '')}`}>Open Task</a>
          <button
            className="button-quiet"
            type="button"
            disabled={change.isPending}
            onClick={() => change.mutate({ reminder, dismiss: false })}
          >
            Snooze 15m
          </button>
          <button
            className="button-quiet"
            type="button"
            disabled={change.isPending}
            onClick={() => change.mutate({ reminder, dismiss: true })}
          >
            Dismiss
          </button>
        </div>
      ))}
    </details>
  );
}
