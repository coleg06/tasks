import { Link } from '@tanstack/react-router';
import { Plus, Star } from 'lucide-react';
import { useState } from 'react';
import { evaluateFilterQuery, parseFilterQuery } from '../../../shared/filter-query';
import { customizationColor, PROJECT_COLORS } from '../../../shared/project-customization';
import { tenantProfile } from '../../../shared/tenant-profile';
import {
  type Label,
  type SavedFilter,
  useArchivedProjects,
  useCustomizationMutation,
  useLabels,
  useSavedFilters,
} from '../api/customization';
import { useBootstrap, useTasks } from '../api/queries';
import { mergeSearch, useTasksSearch } from '../router';
import { Modal } from '../ui/Modal';
export function CustomizationSections() {
  const search = useTasksSearch();
  const labels = useLabels();
  const archived = useArchivedProjects();
  const filters = useSavedFilters();
  const mutation = useCustomizationMutation();
  const bootstrap = useBootstrap();
  const [editor, setEditor] = useState<'label' | 'filter' | null>(null);
  const tasks = useTasks({ view: 'all' }, editor === 'filter');
  const [current, setCurrent] = useState<Label | SavedFilter | null>(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState('blue');
  const [query, setQuery] = useState('today');
  const [favorite, setFavorite] = useState(false);
  const [personal, setPersonal] = useState(true);
  let error = '';
  let count = 0;
  try {
    const ast = parseFilterQuery(query);
    count = (tasks.data ?? []).filter((t) =>
      evaluateFilterQuery(ast, t, {
        currentEmail: bootstrap.data?.user?.email,
        agentEmail: tenantProfile.agent.email,
      }),
    ).length;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const edit = (kind: 'label' | 'filter', value: Label | SavedFilter | null) => {
    mutation.reset();
    setCurrent(value);
    setName(value?.name ?? '');
    setColor(value?.color ?? 'blue');
    setQuery(value && 'query' in value ? value.query : 'today');
    setFavorite(!!(value && 'isFavorite' in value && value.isFavorite));
    setPersonal(value && 'ownerUserId' in value ? value.ownerUserId !== null : true);
    setEditor(kind);
  };
  const close = () => setEditor(null);
  return (
    <>
      <details className="tasks-projects" open>
        <summary className="tasks-projects-heading">
          <span>Labels</span>
          <button
            type="button"
            aria-label="Create label"
            onClick={(event) => {
              event.preventDefault();
              edit('label', null);
            }}
          >
            <Plus aria-hidden="true" />
          </button>
        </summary>
        {labels.data?.map((l) => (
          <div className="sidebar-saved-item" key={l.id}>
            <Link
              className={search.label === String(l.id) ? 'is-active' : ''}
              to="/"
              search={mergeSearch({
                label: String(l.id),
                filter: undefined,
                view: 'all',
                task: undefined,
              })}
            >
              <span
                aria-hidden="true"
                className="sidebar-color-dot"
                style={{ color: customizationColor(l.color) }}
              />
              {l.name}
            </Link>
            <button
              className="sidebar-item-edit"
              type="button"
              aria-label={`Edit label ${l.name}`}
              onClick={() => edit('label', l)}
            >
              Edit
            </button>
          </div>
        ))}
      </details>
      <details className="tasks-projects" open>
        <summary className="tasks-projects-heading">
          <span>Saved Filters</span>
          <button
            type="button"
            aria-label="Create saved filter"
            onClick={(event) => {
              event.preventDefault();
              edit('filter', null);
            }}
          >
            <Plus aria-hidden="true" />
          </button>
        </summary>
        {filters.data?.map((f) => (
          <div className="sidebar-saved-item" key={f.key}>
            <Link
              className={search.filter === f.key ? 'is-active' : ''}
              to="/"
              search={mergeSearch({
                filter: f.key,
                label: undefined,
                project: undefined,
                view: 'all',
                task: undefined,
              })}
            >
              {f.isFavorite ? (
                <Star aria-hidden="true" style={{ color: customizationColor(f.color) }} />
              ) : (
                <span
                  aria-hidden="true"
                  className="sidebar-color-dot"
                  style={{ color: customizationColor(f.color) }}
                />
              )}
              {f.name}
            </Link>
            <button
              className="sidebar-item-edit"
              type="button"
              aria-label={`Edit filter ${f.name}`}
              onClick={() => edit('filter', f)}
            >
              Edit
            </button>
          </div>
        ))}
      </details>
      {bootstrap.data?.permissions.includes('tasks.manage') && archived.data?.length ? (
        <details className="tasks-projects">
          <summary className="tasks-projects-heading">Archived projects</summary>
          {archived.data.map((p) => (
            <div className="sidebar-archived-item" key={p.key}>
              <span>{p.name}</span>
              <button
                className="button-quiet"
                type="button"
                disabled={mutation.isPending}
                onClick={() =>
                  mutation.mutate({
                    path: `projects/${encodeURIComponent(p.key)}/archive`,
                    method: 'POST',
                    body: { archived: false },
                  })
                }
              >
                Restore {p.name}
              </button>
            </div>
          ))}
        </details>
      ) : null}
      <Modal
        open={editor !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        title={`${current ? 'Edit' : 'New'} ${editor === 'label' ? 'label' : 'saved filter'}`}
      >
        <form
          className="stack-form"
          onSubmit={(event) => {
            event.preventDefault();
            const id = current ? ('id' in current ? String(current.id) : current.key) : null;
            mutation.mutate(
              {
                path: `${editor === 'label' ? 'labels' : 'saved-filters'}${id ? `/${encodeURIComponent(id)}` : ''}`,
                method: id ? 'PATCH' : 'POST',
                body:
                  editor === 'label'
                    ? {
                        name,
                        color,
                        ...(!id ? { personal, workspaceKey: tenantProfile.workspaceKey } : {}),
                      }
                    : { name, color, query, isFavorite: favorite },
              },
              { onSuccess: close },
            );
          }}
        >
          <label>
            Name
            <input
              required
              maxLength={editor === 'label' ? 60 : 80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Color
            <select value={color} onChange={(e) => setColor(e.target.value)}>
              {PROJECT_COLORS.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          {editor === 'filter' ? (
            <>
              <label>
                Query
                <textarea
                  required
                  maxLength={2048}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <p role="status">
                {error ||
                  `${count} matches in loaded tasks${(tasks.data?.length ?? 0) >= 500 ? ' (preview limited to 500)' : ''}`}
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={favorite}
                  onChange={(e) => setFavorite(e.target.checked)}
                />
                Favorite
              </label>
            </>
          ) : !current ? (
            <label>
              <input
                type="checkbox"
                checked={personal}
                onChange={(e) => setPersonal(e.target.checked)}
              />
              Personal label
            </label>
          ) : null}
          {mutation.error ? <p role="alert">{mutation.error.message}</p> : null}
          <button
            className="button-primary"
            disabled={mutation.isPending || (editor === 'filter' && !!error)}
            type="submit"
          >
            Save
          </button>
          {current ? (
            <button
              className="button-danger"
              type="button"
              disabled={mutation.isPending}
              onClick={() =>
                mutation.mutate(
                  {
                    path: `${editor === 'label' ? 'labels' : 'saved-filters'}/${'id' in current ? current.id : encodeURIComponent(current.key)}`,
                    method: 'DELETE',
                  },
                  { onSuccess: close },
                )
              }
            >
              Delete
            </button>
          ) : null}
        </form>
      </Modal>
    </>
  );
}
