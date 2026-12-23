import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Folders, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { Project, TaskDetail } from '../api/types';

function SectionPicker({
  project,
  value,
  disabled,
  select,
}: {
  project: { key: string; name: string };
  value: string;
  disabled: boolean;
  select: (value: string) => void;
}) {
  const sections = useQuery({
    queryKey: ['sections', project.key],
    queryFn: () => api.sections(project.key),
  });
  return (
    <select
      aria-label={`Section in ${project.name}`}
      value={value}
      disabled={disabled || !sections.data}
      onChange={(e) => select(e.target.value)}
    >
      <option value="">{sections.isError ? 'Sections unavailable' : 'Unsectioned'}</option>
      {sections.data?.map((section) => (
        <option key={section.key} value={section.key}>
          {section.name}
        </option>
      ))}
    </select>
  );
}

export function TaskPlacements({ task, projects }: { task: TaskDetail; projects: Project[] }) {
  const client = useQueryClient();
  const [adding, setAdding] = useState(false);
  const picker = useRef<HTMLSelectElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const wasAdding = useRef(false);
  useEffect(() => {
    if (adding) picker.current?.focus();
    else if (wasAdding.current) addButton.current?.focus();
    wasAdding.current = adding;
  }, [adding]);
  const [project, setProject] = useState('');
  const [section, setSection] = useState('');
  function closeForm() {
    setAdding(false);
    setProject('');
    setSection('');
  }
  const placements = task.placements ?? [];
  const choices = projects.filter(
    (p) =>
      p.type === 'shared' &&
      p.workspace.key === task.project.workspace.key &&
      p.canEditTasks &&
      !placements.some((x) => x.key === p.key),
  );
  const target = choices.find((p) => p.key === project);
  const change = useMutation({
    mutationFn: (input: Parameters<typeof api.changePlacement>[1]) =>
      api.changePlacement(task, input),
    onSuccess: closeForm,
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['task', task.key] }),
        client.invalidateQueries({ queryKey: ['tasks'] }),
      ]);
    },
  });
  const busy = change.isPending;
  return (
    <section className="detail-section placement-list">
      <h2>
        <Folders aria-hidden="true" />
        Projects
      </h2>
      {placements.map((p) => (
        <div className="placement-row" key={p.key}>
          <span>
            {p.name}
            {p.home && <small>Home</small>}
          </span>
          {p.canEdit ? (
            <SectionPicker
              project={p}
              disabled={busy}
              value={p.section?.key ?? ''}
              select={(key) =>
                change.mutate({ action: 'move', projectKey: p.key, sectionKey: key || null })
              }
            />
          ) : (
            <span>{p.section?.name ?? 'Unsectioned'}</span>
          )}
          {p.canEdit && !p.home && (
            <button
              className="button-quiet"
              type="button"
              disabled={busy}
              aria-label={`Remove from ${p.name}`}
              onClick={() => change.mutate({ action: 'remove', projectKey: p.key })}
            >
              <X size={16} />
            </button>
          )}
        </div>
      ))}
      {placements.some((x) => x.home && x.canEdit) &&
        choices.length > 0 &&
        (adding ? (
          <form
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeForm();
              }
            }}
            onSubmit={(e) => {
              e.preventDefault();
              if (target)
                change.mutate({
                  action: 'add',
                  projectKey: target.key,
                  sectionKey: section || null,
                });
            }}
          >
            <div className="placement-row">
              <select
                ref={picker}
                aria-label="Add to project"
                required
                value={project}
                onChange={(e) => {
                  setProject(e.target.value);
                  setSection('');
                }}
              >
                <option value="">Choose project</option>
                {choices.map((p) => (
                  <option value={p.key} key={p.key}>
                    {p.name}
                  </option>
                ))}
              </select>
              {target && (
                <SectionPicker
                  project={target}
                  value={section}
                  disabled={busy}
                  select={setSection}
                />
              )}
            </div>
            <p>Members of this project will have access to the task, comments and files.</p>
            <button type="submit" className="button-primary" disabled={busy || !target}>
              Add
            </button>
            <button type="button" className="button-quiet" disabled={busy} onClick={closeForm}>
              Cancel
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="button-quiet"
            disabled={busy}
            ref={addButton}
            onClick={() => setAdding(true)}
          >
            <Plus size={15} /> Add to project
          </button>
        ))}
      {change.isError && (
        <p role="alert">Could not update projects. Check your access and try again.</p>
      )}
    </section>
  );
}
