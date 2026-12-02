import { useMutation, useQueryClient } from '@tanstack/react-query';
import { tenantProfile } from '../../../shared/tenant-profile';
import { api } from '../api/client';
import type { Project, TaskBulkAction, TaskSummary } from '../api/types';
import { priorityLabels } from '../api/types';
import { DuePicker } from '../ui/fields';
import { notify } from '../ui/Toast';

export function BulkActionBar({
  tasks,
  projects,
  onClear,
  onUpdated,
}: {
  tasks: TaskSummary[];
  projects: Project[];
  onClear: () => void;
  onUpdated: (keys: string[]) => void;
}) {
  const client = useQueryClient();
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ['tasks'] });
    await client.invalidateQueries({ queryKey: ['task'] });
  };
  const mutation = useMutation({
    mutationFn: (action: TaskBulkAction) =>
      api.bulkTasks(
        tasks.map((task) => task.key),
        action,
        Object.fromEntries(tasks.map((task) => [task.key, task.version])),
      ),
    onSuccess: (result, action) => {
      const previous = tasks.filter((task) => result.updated.includes(task.key));
      onUpdated(result.updated);
      void refresh();
      if (
        result.updated.length &&
        (action.kind === 'archive' || (action.kind === 'status' && action.status === 'done'))
      ) {
        notify(
          `${result.updated.length} tasks ${action.kind === 'archive' ? 'archived' : 'completed'}`,
          async () => {
            if (action.kind === 'archive') {
              const restored = await api.bulkTasks(
                result.updated,
                { kind: 'restore' },
                Object.fromEntries(previous.map((task) => [task.key, task.version + 1])),
              );
              if (restored.failed.length) throw new Error('Restore failed');
            } else {
              await Promise.all(
                previous
                  .filter((task) => task.status !== 'done')
                  .map((task) =>
                    api.patchTask(task.key, { status: task.status }, task.version + 1),
                  ),
              );
            }
            await refresh();
          },
        );
      }
      if (result.failed.length)
        notify(`${result.failed.length} tasks could not be updated. They remain selected.`);
    },
  });
  if (!tasks.length) return null;
  return (
    <section className="bulk-action-bar" aria-label="Bulk task actions">
      <strong>{tasks.length} selected</strong>
      <fieldset disabled={mutation.isPending}>
        <legend className="sr-only">Actions for selected tasks</legend>
        <button type="button" onClick={() => mutation.mutate({ kind: 'status', status: 'done' })}>
          Complete
        </button>
        <DuePicker
          ariaLabel="Set due date for selected tasks"
          emptyLabel="Set due date"
          value={null}
          onSelect={(dueDate) => mutation.mutate({ kind: 'dueDate', dueDate })}
        />
        <select
          aria-label="Set priority for selected tasks"
          value=""
          onChange={(event) => {
            if (event.target.value)
              mutation.mutate({
                kind: 'priority',
                priority:
                  event.target.value === 'none'
                    ? null
                    : (event.target.value as TaskSummary['priority']),
              });
          }}
        >
          <option value="" disabled>
            Set priority
          </option>
          {tenantProfile.tasks.allowsUnprioritized ? <option value="none">None</option> : null}
          {tenantProfile.tasks.priorities.map((priority) => (
            <option key={priority} value={priority}>
              {priorityLabels[priority]}
            </option>
          ))}
        </select>
        <select
          aria-label="Move selected tasks to project"
          value=""
          onChange={(event) => mutation.mutate({ kind: 'project', projectKey: event.target.value })}
        >
          <option value="" disabled>
            Move project
          </option>
          {projects.map((project) => (
            <option key={project.key} value={project.key}>
              {project.name}
            </option>
          ))}
        </select>
        <button type="button" onClick={() => mutation.mutate({ kind: 'archive' })}>
          Archive
        </button>
      </fieldset>
      <button type="button" onClick={onClear}>
        Clear selection
      </button>
      {mutation.isError ? <span role="alert">Could not update tasks. Try again.</span> : null}
    </section>
  );
}
