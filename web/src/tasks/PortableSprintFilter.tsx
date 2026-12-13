import { useMemo } from 'react';
import type { TaskSprint } from '../../../shared/task-sprints';
import { ApiError } from '../api/client';
import { usePortableSprintCatalog } from '../api/portable-sprints';
import { sprintFilter } from './filters';

type Props = {
  selected: string | undefined;
  onChange: (value: string | undefined) => void;
};

export function PortableSprintFilter({ selected, onChange }: Props) {
  const catalog = usePortableSprintCatalog();
  const groups = useMemo(() => {
    const result = new Map<string, TaskSprint[]>([
      ['Active', []],
      ['Planned', []],
      ['Closed', []],
      ['Archived', []],
      ['Other', []],
    ]);
    for (const sprint of catalog.data ?? []) {
      const group = sprint.archived
        ? 'Archived'
        : sprint.status === 'active'
          ? 'Active'
          : sprint.status === 'planned'
            ? 'Planned'
            : ['closed', 'completed'].includes(sprint.status)
              ? 'Closed'
              : 'Other';
      result.get(group)?.push(sprint);
    }
    for (const entries of result.values()) {
      entries.sort(
        (a, b) =>
          (b.startDate ?? '').localeCompare(a.startDate ?? '') || a.name.localeCompare(b.name),
      );
    }
    return result;
  }, [catalog.data]);

  if (
    !selected &&
    (catalog.isPending || (catalog.error instanceof ApiError && catalog.error.status === 405))
  )
    return null;
  if (!selected && catalog.isSuccess && !catalog.data.length) return null;
  const current = catalog.data?.find((entry) => sprintFilter(entry.key) === selected);
  return (
    <div className="task-view-options">
      <label>
        Sprint
        <select
          value={selected ?? ''}
          onChange={(event) => onChange(event.target.value || undefined)}
        >
          <option value="">All sprints</option>
          <option value="none">No sprint</option>
          {selected && selected !== 'none' && !current && (
            <option value={selected}>
              {selected === 'active' ? 'Active sprint' : 'Unknown sprint'}
            </option>
          )}
          {[...groups].map(
            ([label, entries]) =>
              entries.length > 0 && (
                <optgroup key={label} label={label}>
                  {entries.map((entry) => (
                    <option key={entry.reference} value={sprintFilter(entry.key)}>
                      {entry.name} ({entry.key})
                    </option>
                  ))}
                </optgroup>
              ),
          )}
        </select>
      </label>
      {current && (
        <small className="portable-sprint-summary">
          {[
            current.archived ? 'Archived' : current.status,
            [current.startDate, current.endDate].filter(Boolean).join(' – '),
            current.goal,
          ]
            .filter(Boolean)
            .join(' · ')}
        </small>
      )}
      {catalog.isError && (
        <button type="button" className="button-quiet" onClick={() => void catalog.refetch()}>
          Retry sprint list
        </button>
      )}
    </div>
  );
}
