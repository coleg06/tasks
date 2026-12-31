import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import type { TaskSummary } from '../api/types';
import type { TaskSort } from './sorting';
import { TaskRow } from './TaskRow';

export function ProjectTaskSections({
  project,
  tasks,
  canEdit,
  onOpen,
  openKey,
  sort,
}: {
  project: string;
  tasks: TaskSummary[];
  canEdit: boolean;
  onOpen: (key: string) => void;
  openKey: string | undefined;
  sort: TaskSort;
}) {
  const client = useQueryClient();
  const sections = useQuery({
    queryKey: ['sections', project],
    queryFn: () => api.sections(project),
  });
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [dragged, setDragged] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<TaskSummary[] | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['sections', project] });
    void client.invalidateQueries({ queryKey: ['tasks'] });
    void client.invalidateQueries({ queryKey: ['task'] });
  };
  const save = useMutation({
    mutationFn: ({
      key,
      name,
      archived,
    }: {
      key: string | null;
      name?: string;
      archived?: boolean;
    }) =>
      api.saveSection(project, key, {
        ...(name === undefined ? {} : { name }),
        ...(archived === undefined ? {} : { archived }),
      }),
    onSuccess: () => {
      setName('');
      refresh();
    },
  });
  const add = useMutation({
    mutationFn: ({ sectionKey, title }: { sectionKey: string | null; title: string }) =>
      api.createTask({
        title,
        projectKey: project,
        sectionKey,
        status: 'not_started',
        description: '',
        priority: null,
        effort: null,
        assigneeEmail: null,
        dueDate: null,
        taskTypes: [],
      }),
    onSuccess: () => {
      setTitles({});
      refresh();
    },
  });
  async function drop(sectionKey: string | null, beforeTaskKey?: string, movingKey = dragged) {
    if (sort !== 'manual' || !movingKey || movingKey === beforeTaskKey) return;
    const key = movingKey;
    setDragged(null);
    setError('');
    const current = optimistic ?? tasks;
    const moving = current.find((t) => t.key === key);
    if (!moving) return;
    const next = current.filter((t) => t.key !== key);
    const index = beforeTaskKey ? next.findIndex((t) => t.key === beforeTaskKey) : next.length;
    next.splice(index < 0 ? next.length : index, 0, {
      ...moving,
      section: sectionKey
        ? { key: sectionKey, name: sections.data?.find((s) => s.key === sectionKey)?.name ?? '' }
        : null,
    });
    setOptimistic(next);
    try {
      const position = { sectionKey, ...(beforeTaskKey ? { beforeTaskKey } : {}) };
      if (moving.placements)
        await api.changePlacement(moving, { action: 'move', projectKey: project, ...position });
      else await api.reorderTask(key, position);
    } catch {
      setError('Could not reorder the task. Please retry.');
    } finally {
      setOptimistic(null);
      refresh();
    }
  }
  const visible = optimistic ?? tasks;
  return (
    <div>
      {sections.isError ? <p role="alert">Could not load sections.</p> : null}
      {[{ key: null, name: 'Unsectioned' }, ...(sections.data ?? [])].map((section) => (
        <details open key={section.key ?? 'unsectioned'} className="project-section">
          <summary>{section.name}</summary>
          {canEdit && section.key ? (
            <details className="project-section-manage">
              <summary aria-label={`Manage ${section.name}`}>Manage section</summary>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  save.mutate({ key: section.key, name: String(data.get('name')) });
                }}
              >
                <input
                  name="name"
                  aria-label="Section name"
                  defaultValue={section.name}
                  required
                  maxLength={120}
                />
                <button className="button-quiet" type="submit">
                  Rename
                </button>
                <button
                  className="button-danger"
                  type="button"
                  onClick={() => save.mutate({ key: section.key, archived: true })}
                >
                  Archive section
                </button>
              </form>
            </details>
          ) : null}
          <fieldset
            className="section-drop"
            aria-label={`${section.name} tasks`}
            onDragOver={(e) => {
              if (canEdit) e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (canEdit) void drop(section.key);
            }}
          >
            {visible
              .filter((t) => !t.parent && (t.section?.key ?? null) === section.key)
              .map((task, index, siblings) => (
                <fieldset
                  key={task.key}
                  aria-label={task.title}
                  draggable={canEdit && sort === 'manual'}
                  onDragStart={(e) => {
                    setDragged(task.key);
                    e.dataTransfer.setData('text/plain', task.key);
                  }}
                  onDragEnd={() => setDragged(null)}
                  onDragOver={(e) => {
                    if (canEdit) e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    if (canEdit) void drop(section.key, task.key);
                  }}
                >
                  {canEdit && sort === 'manual' ? (
                    <div className="task-order-actions">
                      <button
                        className="icon-button"
                        type="button"
                        aria-label={`Move ${task.title} up`}
                        disabled={index === 0}
                        onClick={() => void drop(section.key, siblings[index - 1]?.key, task.key)}
                      >
                        ↑
                      </button>
                      <button
                        className="icon-button"
                        type="button"
                        aria-label={`Move ${task.title} down`}
                        disabled={index === siblings.length - 1}
                        onClick={() => void drop(section.key, siblings[index + 2]?.key, task.key)}
                      >
                        ↓
                      </button>
                    </div>
                  ) : null}
                  <TaskRow
                    task={task}
                    canEdit={canEdit}
                    hideProject
                    isFocused={false}
                    isOpen={openKey === task.key}
                    onOpen={onOpen}
                  />
                </fieldset>
              ))}
            {canEdit ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const title = titles[section.key ?? '']?.trim();
                  if (title) add.mutate({ sectionKey: section.key, title });
                }}
              >
                <input
                  aria-label={`New task in ${section.name}`}
                  placeholder="+ Add task"
                  value={titles[section.key ?? ''] ?? ''}
                  onChange={(e) => setTitles({ ...titles, [section.key ?? '']: e.target.value })}
                  maxLength={240}
                />
                <button
                  className="button-quiet"
                  type="submit"
                  disabled={add.isPending || !titles[section.key ?? '']?.trim()}
                >
                  Add task
                </button>
              </form>
            ) : null}
          </fieldset>
        </details>
      ))}
      {canEdit ? (
        <form
          className="project-section-add-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) save.mutate({ key: null, name: name.trim() });
          }}
        >
          <input
            aria-label="New section name"
            placeholder="+ Add section"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
          />
          <button className="button-quiet" type="submit" disabled={save.isPending || !name.trim()}>
            Add section
          </button>
        </form>
      ) : null}
      {error || save.isError || add.isError ? (
        <p role="alert">{error || 'Could not save. Please retry.'}</p>
      ) : null}
    </div>
  );
}
