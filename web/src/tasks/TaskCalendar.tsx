import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import type { TaskSummary } from '../api/types';
import { PriorityDot, StatusGlyph } from '../ui/fields';
import './calendar.css';
export function calendarDate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
export function calendarDays(start: string) {
  return Array.from({ length: 7 }, (_, i) => {
    const day = new Date(`${start}T12:00:00`);
    day.setDate(day.getDate() + i);
    return calendarDate(day);
  });
}
export function TaskCalendar({
  tasks,
  onOpen,
  onReschedule,
  onCreate,
  canEdit,
}: {
  tasks: TaskSummary[];
  onOpen: (key: string) => void;
  onReschedule: (key: string, date: string) => void;
  onCreate: (date: string) => void;
  canEdit: (task: TaskSummary) => boolean;
}) {
  const today = calendarDate(new Date());
  const [start, setStart] = useState(today);
  const days = calendarDays(start);
  const overdue = tasks.filter((t) => t.dueDate && t.dueDate < today && t.status !== 'done');
  function moveWeeks(weeks: number) {
    const date = new Date(`${start}T12:00:00`);
    date.setDate(date.getDate() + weeks * 7);
    setStart(calendarDate(date));
  }
  function card(task: TaskSummary) {
    return (
      <button
        className="calendar-card"
        type="button"
        key={task.key}
        draggable={canEdit(task)}
        onDragStart={(e) => e.dataTransfer.setData('application/x-tasks-key', task.key)}
        onClick={() => onOpen(task.key)}
      >
        <StatusGlyph status={task.status} />
        <span>{task.title}</span>
        {task.priority ? <PriorityDot priority={task.priority} /> : null}
      </button>
    );
  }
  return (
    <section aria-label="Task calendar" className="task-calendar">
      <div className="calendar-toolbar">
        <button
          className="button-quiet"
          type="button"
          aria-label="Previous week"
          title="Previous week"
          onClick={() => moveWeeks(-1)}
        >
          <ChevronLeft aria-hidden="true" />
        </button>
        <input
          aria-label="Week starting"
          type="date"
          value={start}
          onChange={(e) => e.target.value && setStart(e.target.value)}
        />
        <button className="button-quiet" type="button" onClick={() => setStart(today)}>
          Today
        </button>
        <button
          className="button-quiet"
          type="button"
          aria-label="Next week"
          title="Next week"
          onClick={() => moveWeeks(1)}
        >
          <ChevronRight aria-hidden="true" />
        </button>
      </div>
      {overdue.length > 0 && (
        <section aria-label="Overdue tasks" className="calendar-overdue">
          <strong>Overdue ({overdue.length})</strong>
          <div className="calendar-overdue-grid">{overdue.map(card)}</div>
        </section>
      )}
      <div className="calendar-week">
        {days.map((day) => (
          <section
            className="calendar-day"
            aria-current={day === today ? 'date' : undefined}
            key={day}
            aria-label={day}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const key = e.dataTransfer.getData('application/x-tasks-key');
              const task = tasks.find((t) => t.key === key);
              if (task && canEdit(task)) onReschedule(key, day);
            }}
          >
            <header>
              <time dateTime={day}>
                {new Date(`${day}T12:00:00`).toLocaleDateString(undefined, {
                  weekday: 'short',
                  month: 'short',
                  day: 'numeric',
                })}
              </time>
              <button
                type="button"
                className="icon-button"
                aria-label={`Create task due ${day}`}
                onClick={() => onCreate(day)}
              >
                <Plus aria-hidden="true" />
              </button>
            </header>
            {tasks.filter((t) => t.dueDate === day).map(card)}
          </section>
        ))}
      </div>
    </section>
  );
}
