import type { TaskSummary } from '../api/types';

export function ownOverdueTasks(tasks: TaskSummary[], email: string | undefined, today: string) {
  if (!email) return [];
  return tasks.filter(
    (task) =>
      task.assignee?.email?.toLowerCase() === email.toLowerCase() &&
      task.dueDate &&
      task.dueDate < today &&
      !['done', 'cancelled'].includes(task.status),
  );
}

export async function rescheduleTasks(
  tasks: TaskSummary[],
  dueDate: string,
  update: (task: TaskSummary, dueDate: string) => Promise<unknown>,
) {
  const errors: { key: string; message: string }[] = [];
  for (const task of tasks) {
    try {
      await update(task, dueDate);
    } catch (error) {
      errors.push({
        key: task.key,
        message: error instanceof Error ? error.message : 'Update failed',
      });
    }
  }
  return { succeeded: tasks.length - errors.length, errors };
}
