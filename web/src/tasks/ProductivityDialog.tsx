import { useQuery } from '@tanstack/react-query';
import { BarChart3 } from 'lucide-react';
import { useState } from 'react';
import type { Productivity } from '../../../shared/productivity';
import { readProductivity } from '../api/client';
import { Modal } from '../ui/Modal';
import './account-dialogs.css';

function readGoals(account: string) {
  try {
    const value = JSON.parse(localStorage.getItem(`tasks:goals:${account}`) ?? '{}');
    return { daily: validGoal(value.daily, 3), weekly: validGoal(value.weekly, 15) };
  } catch {
    return { daily: 3, weekly: 15 };
  }
}
function validGoal(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 10000
    ? value
    : fallback;
}
export function ProductivityDialog({
  open,
  onOpenChange,
  account,
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  account: string;
}) {
  const query = useQuery<Productivity>({
    queryKey: ['productivity', account],
    queryFn: readProductivity,
    enabled: open,
  });
  const [goals, setGoals] = useState(() => readGoals(account));
  const stats = query.data;
  const maximum = Math.max(1, ...(stats?.daily.map((day) => day.count) ?? []));
  function changeGoal(key: 'daily' | 'weekly', value: number) {
    const next = { ...goals, [key]: validGoal(value, goals[key]) };
    setGoals(next);
    try {
      localStorage.setItem(`tasks:goals:${account}`, JSON.stringify(next));
    } catch {
      /* Session-only goals when storage is unavailable. */
    }
  }
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Your productivity"
      className="account-dialog"
      icon={<BarChart3 />}
      description="Completions over the last 14 days. Days and Monday-start weeks use UTC."
    >
      {query.isPending ? (
        <p role="status">Loading progress…</p>
      ) : query.isError ? (
        <p role="alert" className="account-notice">
          Progress is unavailable. Try again when connected.
        </p>
      ) : stats ? (
        <div className="productivity-content">
          <strong className="productivity-streak">
            {stats.currentStreak} day streak{' '}
            <small> · Best: {stats.longestStreak} days in this window</small>
          </strong>
          {(['daily', 'weekly'] as const).map((period) => {
            const count = period === 'daily' ? stats.completedToday : stats.completedThisWeek;
            return (
              <label key={period} className="productivity-goal">
                {period === 'daily' ? 'Daily' : 'Weekly'} goal{' '}
                <input
                  aria-label={`${period} completion goal`}
                  type="number"
                  min="1"
                  max="10000"
                  value={goals[period]}
                  onChange={(event) => changeGoal(period, Number(event.target.value))}
                />
                <span>
                  {count} / {goals[period]} completed
                </span>
                <progress aria-label={`${period} progress`} max={goals[period]} value={count} />
              </label>
            );
          })}
          <svg viewBox="0 0 280 100" role="img" aria-label="Daily completions for the last 14 days">
            <title>14-day completion history</title>
            {stats.daily.map((day, index) => (
              <rect
                key={day.date}
                x={index * 20 + 2}
                y={94 - (day.count / maximum) * 85}
                width="14"
                height={Math.max(1, (day.count / maximum) * 85)}
                rx="3"
                fill="currentColor"
              >
                <title>
                  {day.date}: {day.count} completions
                </title>
              </rect>
            ))}
          </svg>
          <h3>Top projects</h3>
          {stats.topProjects.length ? (
            <ul>
              {stats.topProjects.map((project) => (
                <li key={project.key}>
                  {project.name} <strong>{project.count}</strong>
                </li>
              ))}
            </ul>
          ) : (
            <p>Complete your first task to start your streak.</p>
          )}
        </div>
      ) : null}
    </Modal>
  );
}
