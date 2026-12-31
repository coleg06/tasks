import { useMutation, useQueryClient } from '@tanstack/react-query';
import { tenantProfile } from '../../../shared/tenant-profile';
import { api } from '../api/client';
import type { IssueType, Project, Sprint, TaskBulkAction, TaskSummary } from '../api/types';
import { issueTypeLabels, priorityLabels } from '../api/types';
import { DuePicker } from '../ui/fields';
import { notify } from '../ui/Toast';

export function BulkActionBar({
  tasks,
  projects,
  sprints = [],
  epics = [],
  onClear,
  onUpdated,
}: {
  tasks: TaskSummary[];
  projects: Project[];
  sprints?: Sprint[] | undefined;
  epics?: TaskSummary[] | undefined;
  onClear: () => void;
  onUpdated: (keys: string[]) => void;
}) {
  const client = useQueryClient();
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ['tasks'] });
    await client.invalidateQueries({ queryKey: ['task'] });
    await client.invalidateQueries({ queryKey: ['sprints'] });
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
  const canEditHomes = tasks.every(
    (task) => !task.placements || task.placements.some((p) => p.home && p.canEdit),
  );
  return (
    <section className="bulk-action-bar" aria-label="Bulk task actions">
      <strong>{tasks.length} selected</strong>
      <fieldset disabled={mutation.isPending}>
        <legend className="sr-only">Actions for selected tasks</legend>
        <button
          className="button-primary"
          type="button"
          onClick={() => mutation.mutate({ kind: 'status', status: 'done' })}
        >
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
          disabled={!canEditHomes}
          onChange={(event) => {
            if (
              tasks.some((task) =>
                task.placements?.some((p) => p.home && p.key !== event.target.value),
              ) &&
              !window.confirm(
                'Changing home removes other projects and task participants. Move selected tasks?',
              )
            )
              return;
            mutation.mutate({ kind: 'project', projectKey: event.target.value });
          }}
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
        {tenantProfile.tasks.apiMode === 'legacy' ? (
          <>
            <select
              aria-label="Set issue type for selected tasks"
              value=""
              disabled={!canEditHomes}
              onChange={(event) => {
                if (event.target.value)
                  mutation.mutate({
                    kind: 'issueType',
                    issueType: event.target.value as IssueType,
                  });
              }}
            >
              <option value="" disabled>
                Set type
              </option>
              {(['task', 'story', 'bug', 'epic'] as const).map((type) => (
                <option key={type} value={type}>
                  {issueTypeLabels[type]}
                </option>
              ))}
            </select>
            {sprints.filter((s) => s.state !== 'completed').length > 0 ? (
              <select
                aria-label="Move selected tasks to sprint"
                value=""
                disabled={!canEditHomes}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value)
                    mutation.mutate({
                      kind: 'sprint',
                      sprintKey: value === '__backlog__' ? null : value,
                    });
                }}
              >
                <option value="" disabled>
                  Move sprint
                </option>
                <option value="__backlog__">Product backlog</option>
                {sprints
                  .filter((s) => s.state !== 'completed')
                  .map((sprint) => (
                    <option key={sprint.key} value={sprint.key}>
                      {sprint.name}
                    </option>
                  ))}
              </select>
            ) : null}
            {epics.length > 0 ? (
              <select
                aria-label="Assign selected tasks to epic"
                value=""
                disabled={!canEditHomes}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value)
                    mutation.mutate({
                      kind: 'epic',
                      epicKey: value === '__none__' ? null : value,
                    });
                }}
              >
                <option value="" disabled>
                  Set epic
                </option>
                <option value="__none__">No epic</option>
                {epics.map((epic) => (
                  <option key={epic.key} value={epic.key}>
                    {epic.issueKey ?? epic.reference} · {epic.title}
                  </option>
                ))}
              </select>
            ) : null}
          </>
        ) : null}
        <button
          className="button-danger"
          type="button"
          disabled={!canEditHomes}
          onClick={() => mutation.mutate({ kind: 'archive' })}
        >
          Archive
        </button>
      </fieldset>
      <button className="button-quiet" type="button" onClick={onClear}>
        Clear selection
      </button>
      {mutation.isError ? <span role="alert">Could not update tasks. Try again.</span> : null}
    </section>
  );
}
