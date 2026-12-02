import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { usePatchTask } from '../api/queries';
import type { TaskDetail } from '../api/types';

export function Subtasks({ task, onOpen }: { task: TaskDetail; onOpen: (key: string) => void }) {
  const [title, setTitle] = useState('');
  const client = useQueryClient();
  const patch = usePatchTask();
  const create = useMutation({
    mutationFn: () =>
      api.createTask({
        title: title.trim(),
        projectKey: task.project.key,
        parentTaskKey: task.key,
        sectionKey: task.section?.key ?? null,
        status: 'not_started',
        description: '',
        priority: null,
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        taskTypes: [],
      }),
    onSuccess: () => {
      setTitle('');
      void client.invalidateQueries({ queryKey: ['task'] });
      void client.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
  return (
    <section className="detail-section">
      <h2>
        Sub-tasks{' '}
        <span>
          {task.completedSubtaskCount ?? 0}/{task.subtaskCount ?? 0}
        </span>
      </h2>
      <progress
        aria-label="Sub-task completion"
        value={task.completedSubtaskCount ?? 0}
        max={task.subtaskCount || 1}
      />
      {task.subtasks?.map((child) => (
        <div className="subtask-line" key={child.key}>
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
          <button type="button" onClick={() => onOpen(child.key)}>
            {child.title}
          </button>
        </div>
      ))}
      {task.canEdit ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) create.mutate();
          }}
        >
          <input
            aria-label="New sub-task title"
            placeholder="+ Add sub-task"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={240}
          />
          <button disabled={!title.trim() || create.isPending} type="submit">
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
