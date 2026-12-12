import { type FormEvent, useState } from 'react';
import { tenantProfile } from '../../../shared/tenant-profile';
import { useCreateProject } from '../api/queries';
import {
  PROJECT_DEFAULT_VIEWS,
  type ProjectDefaultView,
  projectDefaultViewLabels,
} from '../api/types';
import { useUpdateSearch } from '../router';
import { Modal } from '../ui/Modal';
import { type ProjectAppearance, ProjectCustomizationFields } from './ProjectCustomizationFields';

export function CreateProjectDialog({
  onOpenChange,
  open,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const [appearance, setAppearance] = useState<ProjectAppearance>({
    color: null,
    icon: null,
    parentProjectKey: null,
  });
  const [name, setName] = useState('');
  const [issuePrefix, setIssuePrefix] = useState('');
  const [defaultView, setDefaultView] = useState<ProjectDefaultView>('list');
  const [sprintsEnabled, setSprintsEnabled] = useState(false);
  const [favorite, setFavorite] = useState(false);
  const [visibility, setVisibility] = useState<'workspace' | 'private'>('workspace');
  const createProject = useCreateProject();
  const updateSearch = useUpdateSearch();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanedPrefix = issuePrefix.trim().toUpperCase();
    createProject.mutate(
      {
        name,
        visibility,
        favorite,
        ...appearance,
        ...(cleanedPrefix ? { issuePrefix: cleanedPrefix } : {}),
        ...(defaultView !== 'list' ? { defaultView } : {}),
        ...(sprintsEnabled ? { sprintsEnabled: true } : {}),
      },
      {
        onSuccess: (project) => {
          setName('');
          setIssuePrefix('');
          setDefaultView('list');
          setSprintsEnabled(false);
          setFavorite(false);
          setAppearance({ color: null, icon: null, parentProjectKey: null });
          onOpenChange(false);
          updateSearch({ project: project.key, layout: undefined, task: undefined });
        },
      },
    );
  }

  return (
    <Modal onOpenChange={onOpenChange} open={open} title="New project">
      <form className="stack-form" onSubmit={submit}>
        <label htmlFor="project-name">
          Name
          <input
            // biome-ignore lint/a11y/noAutofocus: the user deliberately opened this surface, so focusing its field is expected rather than a jump.
            autoFocus
            id="project-name"
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            required
            value={name}
          />
        </label>
        <label htmlFor="project-visibility">
          Access
          <select
            id="project-visibility"
            onChange={(event) => setVisibility(event.target.value as 'workspace' | 'private')}
            value={visibility}
          >
            <option value="workspace">
              Everyone in {tenantProfile.organizationName} {tenantProfile.productName}
            </option>
            <option value="private">Invited members only</option>
          </select>
        </label>
        <label htmlFor="project-issue-prefix">
          Issue key prefix (optional)
          <input
            id="project-issue-prefix"
            maxLength={10}
            onChange={(event) => setIssuePrefix(event.target.value.toUpperCase())}
            pattern="[A-Za-z][A-Za-z0-9]{1,9}"
            placeholder="e.g. ENG, OPS, WEB"
            title="2 to 10 letters or digits starting with a letter"
            value={issuePrefix}
          />
        </label>
        <label htmlFor="project-default-view">
          Default view
          <select
            id="project-default-view"
            onChange={(event) => setDefaultView(event.target.value as ProjectDefaultView)}
            value={defaultView}
          >
            {PROJECT_DEFAULT_VIEWS.map((view) => (
              <option key={view} value={view}>
                {projectDefaultViewLabels[view]}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input
            checked={sprintsEnabled}
            onChange={(event) => setSprintsEnabled(event.target.checked)}
            type="checkbox"
          />
          Enable sprints & backlog planning
        </label>
        <label>
          <input
            type="checkbox"
            checked={favorite}
            onChange={(e) => setFavorite(e.target.checked)}
          />
          Favorite
        </label>
        <ProjectCustomizationFields value={appearance} onChange={setAppearance} />
        <button className="button-primary" disabled={createProject.isPending} type="submit">
          {createProject.isPending ? 'Creating…' : 'Create project'}
        </button>
        {createProject.isError ? (
          <p className="form-message is-error">Unable to create project.</p>
        ) : null}
      </form>
    </Modal>
  );
}
