import { Info, Search } from 'lucide-react';
import { tenantProfile } from '../../../shared/tenant-profile';

/** The legacy `/api/tasks` route returns at most this many rows and has no cursor. */
export const LEGACY_TASK_LIST_CAP = 500;

/**
 * Whether a loaded list may be missing rows because of the legacy route's cap.
 *
 * The portable client follows every cursor page, so its lists are complete at
 * any size and never need the notice.
 */
export function taskListMayBeCapped(
  loadedCount: number,
  apiMode: string = tenantProfile.tasks.apiMode,
): boolean {
  return apiMode !== 'portable' && loadedCount >= LEGACY_TASK_LIST_CAP;
}

type ProjectOption = { key: string; name: string };

export function TaskListCapNotice({
  projects,
  project,
  onProjectChange,
  onSearch,
}: {
  projects: readonly ProjectOption[];
  project: string | undefined;
  onProjectChange: (project: string | undefined) => void;
  onSearch: () => void;
}) {
  return (
    <div className="tasks-cap-notice" role="status">
      <Info aria-hidden="true" className="tasks-cap-notice-icon" />
      <p>
        <strong>Showing the first {LEGACY_TASK_LIST_CAP} tasks.</strong>{' '}
        <span>Search or pick a project to see the rest.</span>
      </p>
      <div className="tasks-cap-notice-actions">
        {projects.length > 1 ? (
          <select
            aria-label="Limit the list to one project"
            value={project ?? ''}
            onChange={(event) => onProjectChange(event.target.value || undefined)}
          >
            <option value="">All projects</option>
            {projects.map((option) => (
              <option key={option.key} value={option.key}>
                {option.name}
              </option>
            ))}
          </select>
        ) : null}
        <button className="button-quiet" type="button" onClick={onSearch}>
          <Search aria-hidden="true" />
          Search
        </button>
      </div>
    </div>
  );
}
