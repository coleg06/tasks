import { type FormEvent, useEffect, useState } from 'react';
import { tenantProfile } from '../../../shared/tenant-profile';
import { ApiError } from '../api/client';
import { useCustomizationMutation } from '../api/customization';
import { usePatchProject, useProjectMembers, useUpdateProjectMember } from '../api/queries';
import type { Project, ProjectDefaultView } from '../api/types';
import { PROJECT_DEFAULT_VIEWS, projectDefaultViewLabels } from '../api/types';
import { Modal } from '../ui/Modal';
import { type ProjectAppearance, ProjectCustomizationFields } from './ProjectCustomizationFields';

export function ProjectSettingsDialog({
  onOpenChange,
  open,
  project,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
  project: Project;
}) {
  const [appearance, setAppearance] = useState<ProjectAppearance>({
    color: project.color ?? null,
    icon: project.icon ?? null,
    parentProjectKey: project.parentProjectKey ?? null,
  });
  const customization = useCustomizationMutation();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [visibility, setVisibility] = useState<'workspace' | 'private'>(project.visibility);
  const [issuePrefix, setIssuePrefix] = useState(project.issuePrefix ?? '');
  const [defaultView, setDefaultView] = useState<ProjectDefaultView>(project.defaultView ?? 'list');
  const [sprintsEnabled, setSprintsEnabled] = useState(Boolean(project.sprintsEnabled));
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'viewer' | 'editor' | 'owner'>('viewer');
  const members = useProjectMembers(open ? project.key : undefined);
  const update = usePatchProject(project.key);
  const updateMember = useUpdateProjectMember(project.key);
  const prefixLocked = (project.issueCounter ?? 0) > 0;

  useEffect(() => {
    if (!open) return;
    setAppearance({
      color: project.color ?? null,
      icon: project.icon ?? null,
      parentProjectKey: project.parentProjectKey ?? null,
    });
    setName(project.name);
    setDescription(project.description);
    setVisibility(project.visibility);
    setIssuePrefix(project.issuePrefix ?? '');
    setDefaultView(project.defaultView ?? 'list');
    setSprintsEnabled(Boolean(project.sprintsEnabled));
  }, [
    open,
    project.description,
    project.name,
    project.visibility,
    project.color,
    project.icon,
    project.parentProjectKey,
    project.issuePrefix,
    project.defaultView,
    project.sprintsEnabled,
  ]);

  function saveDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanedPrefix = issuePrefix.trim().toUpperCase() || null;
    update.mutate({
      name,
      description,
      visibility,
      ...appearance,
      ...(prefixLocked ? {} : { issuePrefix: cleanedPrefix }),
      defaultView,
      sprintsEnabled,
    });
  }

  function saveMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    updateMember.mutate({ email, role }, { onSuccess: () => setEmail('') });
  }

  return (
    <Modal
      className="project-settings-modal"
      description="Change the project’s identity and access without affecting its tasks."
      onOpenChange={onOpenChange}
      open={open}
      title="Project settings"
    >
      <section className="project-settings-section">
        <h3>Details</h3>
        <button
          type="button"
          disabled={customization.isPending}
          onClick={() =>
            customization.mutate({
              path: `projects/${encodeURIComponent(project.key)}/favorite`,
              method: 'POST',
              body: { favorite: !project.isFavorite },
            })
          }
        >
          {project.isFavorite ? '★ Remove favorite' : '☆ Add favorite'}
        </button>
        <button
          type="button"
          disabled={customization.isPending}
          onClick={() =>
            customization.mutate(
              {
                path: `projects/${encodeURIComponent(project.key)}/archive`,
                method: 'POST',
                body: { archived: true },
              },
              { onSuccess: () => onOpenChange(false) },
            )
          }
        >
          Archive project
        </button>
        {customization.error ? <p role="alert">{customization.error.message}</p> : null}
        <form className="stack-form" onSubmit={saveDetails}>
          <label htmlFor="project-settings-name">
            Project name
            <input
              id="project-settings-name"
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
              required
              value={name}
            />
          </label>
          <label htmlFor="project-settings-description">
            Description
            <textarea
              id="project-settings-description"
              maxLength={500}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="What belongs in this project?"
              rows={3}
              value={description}
            />
          </label>
          <label htmlFor="project-settings-visibility">
            Project access
            <select
              id="project-settings-visibility"
              onChange={(event) => setVisibility(event.target.value as 'workspace' | 'private')}
              value={visibility}
            >
              <option value="workspace">All staff with Tasks access</option>
              <option value="private">Invited members only</option>
            </select>
          </label>
          <label htmlFor="project-settings-prefix">
            Issue key prefix
            <input
              disabled={prefixLocked}
              id="project-settings-prefix"
              maxLength={10}
              onChange={(event) => setIssuePrefix(event.target.value.toUpperCase())}
              pattern="[A-Za-z][A-Za-z0-9]{1,9}"
              placeholder="e.g. ENG, OPS, WEB"
              value={issuePrefix}
            />
            {prefixLocked ? (
              <small>Locked once issues have been numbered ({project.issueCounter} issued).</small>
            ) : null}
          </label>
          <label htmlFor="project-settings-default-view">
            Default view
            <select
              id="project-settings-default-view"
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
          <ProjectCustomizationFields
            projectKey={project.key}
            value={appearance}
            onChange={setAppearance}
          />
          <button className="button-primary" disabled={update.isPending} type="submit">
            {update.isPending ? 'Saving…' : 'Save project details'}
          </button>
          {update.isError ? (
            <p className="form-message is-error">
              {update.error instanceof ApiError
                ? update.error.message
                : 'Unable to update this project.'}
            </p>
          ) : null}
          {update.isSuccess ? <p className="form-message">Project details updated.</p> : null}
        </form>
      </section>

      <section className="project-settings-section">
        <h3>Members</h3>
        <p>Add staff or update an existing member’s project role.</p>
        <form className="stack-form" onSubmit={saveMember}>
          <label htmlFor="project-member-email">
            Staff email
            <input
              id="project-member-email"
              onChange={(event) => setEmail(event.target.value)}
              placeholder={`name@${tenantProfile.identity.hostedDomain || 'example.org'}`}
              required
              type="email"
              value={email}
            />
          </label>
          <label htmlFor="project-member-role">
            Role
            <select
              id="project-member-role"
              onChange={(event) => setRole(event.target.value as 'viewer' | 'editor' | 'owner')}
              value={role}
            >
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
              <option value="owner">Owner</option>
            </select>
          </label>
          <button className="button-primary" disabled={updateMember.isPending} type="submit">
            {updateMember.isPending ? 'Updating…' : 'Add or update member'}
          </button>
          {updateMember.isError ? (
            <p className="form-message is-error">
              {updateMember.error instanceof ApiError
                ? updateMember.error.message
                : 'Unable to update project access.'}
            </p>
          ) : null}
          {updateMember.isSuccess ? <p className="form-message">Member access updated.</p> : null}
        </form>

        {members.data?.length ? (
          <div className="member-list">
            {members.data.map((member) => (
              <div key={member.email}>
                <span>
                  <strong>{member.name}</strong>
                  <small>{member.email}</small>
                </span>
                <span className="member-role">{member.role}</span>
              </div>
            ))}
          </div>
        ) : null}
      </section>
    </Modal>
  );
}
