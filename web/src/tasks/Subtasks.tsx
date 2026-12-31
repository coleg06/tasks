import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { tenantProfile } from '../../../shared/tenant-profile';
import { api } from '../api/client';
import { usePatchTask } from '../api/queries';
import { statusLabels, type TaskDetail } from '../api/types';

const portable = tenantProfile.tasks.apiMode === 'portable';

export function Subtasks({
  task,
  onOpen,
  allowPortableCreate = false,
}: {
  task: TaskDetail;
  onOpen: (key: string) => void;
  allowPortableCreate?: boolean;
}) {
  const [title, setTitle] = useState('');
  const mutationKey = useRef<string | null>(null);
  const client = useQueryClient();
  const patch = usePatchTask();
  const children = useQuery({
    queryKey: ['tasks', 'parent', task.key],
    queryFn: ({ signal }) => api.portableSubtasks(task.key, signal),
    enabled: portable,
    retry: false,
  });
  const subtasks = portable ? children.data : task.subtasks;
  const total = portable ? subtasks?.length : task.subtaskCount;
  const completed = portable
    ? subtasks?.filter((child) => child.status === 'done').length
    : task.completedSubtaskCount;
  const canCreate = task.canEdit && (!portable || allowPortableCreate);
  const create = useMutation({
    mutationFn: () => {
      if (portable) mutationKey.current ??= crypto.randomUUID();
      return api.createTask({
        title: title.trim(),
        projectKey: task.project.key,
        parentTaskKey: task.key,
        ...(mutationKey.current
          ? { mutationKey: mutationKey.current }
          : {
              sectionKey: task.section?.key ?? null,
              status: 'not_started' as const,
            }),
        description: '',
        priority: null,
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        taskTypes: [],
      });
    },
    onSuccess: () => {
      mutationKey.current = null;
      setTitle('');
      void client.invalidateQueries({ queryKey: ['task'] });
      void client.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
  return (
    <section className="detail-section">
      <h2>
        Sub-tasks{' '}
        {!portable || subtasks ? (
          <span>
            {completed ?? 0}/{total ?? 0}
          </span>
        ) : null}
      </h2>
      {portable && children.isError ? (
        <p role="alert">
          Could not load sub-tasks.{' '}
          <button className="button-quiet" type="button" onClick={() => void children.refetch()}>
            Retry
          </button>
        </p>
      ) : portable && children.isPending ? (
        <p>Loading sub-tasks…</p>
      ) : (
        <progress aria-label="Sub-task completion" value={completed ?? 0} max={total || 1} />
      )}
      {subtasks?.map((child) => (
        <div className="subtask-line" key={child.key}>
          {/* Portable list rows have no per-child edit decision. Open the child to edit it. */}
          {portable ? (
            <span>{statusLabels[child.status]}</span>
          ) : (
            <input
              type="checkbox"
              aria-label={`Complete ${child.title}`}
              checked={child.status === 'done'}
              disabled={!task.canEdit || patch.isPending}
              onChange={(e) =>
                patch.mutate(
                  { key: child.key, patch: { status: e.target.checked ? 'done' : 'not_started' } },
                  {
                    onSuccess: () => {
                      void client.invalidateQueries({ queryKey: ['task'] });
                    },
                  },
                )
              }
            />
          )}
          <button className="subtask-open-button" type="button" onClick={() => onOpen(child.key)}>
            {portable ? `${child.reference} · ` : ''}
            {child.title}
          </button>
        </div>
      ))}
      {canCreate ? (
        <form
          className="subtask-add-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim() && !create.isPending) create.mutate();
          }}
        >
          <input
            aria-label="New sub-task title"
            placeholder="+ Add sub-task"
            value={title}
            disabled={create.isPending}
            onChange={(e) => {
              mutationKey.current = null;
              setTitle(e.target.value);
            }}
            maxLength={240}
          />
          <button
            className="button-quiet"
            disabled={!title.trim() || create.isPending}
            type="submit"
          >
            Add sub-task
          </button>
        </form>
      ) : null}
      {create.isError || patch.isError ? (
        <p role="alert">Could not save the sub-task. Please retry.</p>
      ) : null}
    </section>
  );
}
