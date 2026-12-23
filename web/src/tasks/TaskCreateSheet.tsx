import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, useEffect, useMemo, useState } from 'react';
import type { RecurrenceRule } from '../../../shared/recurrence';
import type { TaskPlanning } from '../../../shared/task-planning';
import { tenantProfile } from '../../../shared/tenant-profile';
import { useAssignees, useCreateTask, useSprints, useTasks } from '../api/queries';
import type {
  IssueType,
  Project,
  TaskEffort,
  TaskPatch,
  TaskPriority,
  TaskStatus,
} from '../api/types';
import {
  effortLabels,
  issueTypeLabels,
  priorityLabels,
  STORY_POINTS_PRESETS,
  statusLabels,
  statusOrder,
} from '../api/types';
import { isoDateOffset } from '../ui/fields';
import { PlanningFields } from '../ui/PlanningFields';
import { RecurrencePicker } from '../ui/RecurrencePicker';
import { LabelPicker } from './LabelPicker';
import { useTaskCalendar } from './useTaskCalendar';

export function TaskCreateSheet({
  initialDueDate,
  initialProjectKey,
  initialValues,
  onCreated,
  onOpenChange,
  open,
  projects,
}: {
  initialDueDate?: string | undefined;
  initialProjectKey: string;
  initialValues?: TaskPatch | undefined;
  onCreated: (key: string) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  projects: Project[];
}) {
  const availableInitialProject = useMemo(
    () =>
      projects.find((project) => project.key === initialProjectKey)?.key ?? projects[0]?.key ?? '',
    [initialProjectKey, projects],
  );
  const [labelIds, setLabelIds] = useState<number[]>([]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const { now, timezone } = useTaskCalendar();
  const [projectKey, setProjectKey] = useState(availableInitialProject);
  const [status, setStatus] = useState<TaskStatus>(statusOrder[0] ?? 'not_started');
  const [priority, setPriority] = useState<TaskPriority | ''>(
    tenantProfile.tasks.allowsUnprioritized ? '' : (tenantProfile.tasks.priorities[0] ?? ''),
  );
  const [effort, setEffort] = useState<TaskEffort | ''>('');
  const [issueType, setIssueType] = useState<IssueType>('task');
  const [storyPoints, setStoryPoints] = useState<string>('');
  const [sprintKey, setSprintKey] = useState<string>('');
  const [epicKey, setEpicKey] = useState<string>('');
  const [assigneeEmail, setAssigneeEmail] = useState('');
  const [recurrence, setRecurrence] = useState<RecurrenceRule | null>(null);
  const [dueDate, setDueDate] = useState(initialDueDate ?? '');
  const [planning, setPlanning] = useState<TaskPlanning>({
    dueDate: initialDueDate ?? null,
    dueTime: null,
    dueTimezone: null,
    durationMinutes: null,
    deadlineDate: null,
  });
  const [mutationKey, setMutationKey] = useState(() => crypto.randomUUID());
  const assignees = useAssignees(projectKey || undefined);
  const selectedProject = projects.find((project) => project.key === projectKey);
  const isLegacyShared =
    tenantProfile.tasks.apiMode === 'legacy' && selectedProject?.type !== 'personal';
  const sprintsQuery = useSprints(
    projectKey || undefined,
    open && isLegacyShared && Boolean(selectedProject?.sprintsEnabled),
    ['active', 'planned'],
  );
  const projectEpics = useTasks(
    { view: 'all', project: projectKey || undefined, issueType: 'epic' },
    open && isLegacyShared,
  );
  const createTask = useCreateTask();

  function resetForm() {
    setLabelIds([]);
    setTitle('');
    setDescription('');
    setProjectKey(availableInitialProject);
    setStatus(statusOrder[0] ?? 'not_started');
    setPriority(
      tenantProfile.tasks.allowsUnprioritized ? '' : (tenantProfile.tasks.priorities[0] ?? ''),
    );
    setEffort('');
    setIssueType('task');
    setStoryPoints('');
    setSprintKey('');
    setEpicKey('');
    setAssigneeEmail('');
    setDueDate('');
    setPlanning({
      dueDate: null,
      dueTime: null,
      dueTimezone: null,
      durationMinutes: null,
      deadlineDate: null,
    });
    setRecurrence(null);
    setMutationKey(crypto.randomUUID());
  }

  useEffect(() => {
    if (open && availableInitialProject) {
      const resolvedDueDate = initialValues?.dueDate ?? initialDueDate ?? '';
      setProjectKey(initialValues?.projectKey ?? availableInitialProject);
      setStatus(initialValues?.status ?? statusOrder[0] ?? 'not_started');
      setPriority(
        initialValues?.priority ??
          (tenantProfile.tasks.allowsUnprioritized
            ? ''
            : (tenantProfile.tasks.priorities[0] ?? '')),
      );
      setIssueType(initialValues?.issueType ?? 'task');
      setStoryPoints(
        initialValues?.storyPoints === undefined || initialValues?.storyPoints === null
          ? ''
          : String(initialValues.storyPoints),
      );
      setSprintKey(initialValues?.sprintKey ?? '');
      setEpicKey(initialValues?.epicKey ?? '');
      setAssigneeEmail(initialValues?.assigneeEmail ?? '');
      setDueDate(resolvedDueDate);
      setPlanning((current) => ({
        ...current,
        dueDate: resolvedDueDate || null,
      }));
    }
  }, [availableInitialProject, initialDueDate, initialValues, open]);

  function changeProject(nextProjectKey: string) {
    setLabelIds([]);
    setProjectKey(nextProjectKey);
    setAssigneeEmail('');
    setSprintKey('');
    setEpicKey('');
  }

  function submitTask() {
    if (!title.trim() || !projectKey || createTask.isPending) return;
    const parsedPoints = storyPoints.trim() === '' ? null : Number(storyPoints);
    const agileFields: TaskPatch =
      tenantProfile.tasks.apiMode === 'legacy'
        ? {
            ...(issueType !== 'task' ? { issueType } : {}),
            ...(parsedPoints !== null && Number.isInteger(parsedPoints)
              ? { storyPoints: parsedPoints }
              : {}),
            ...(issueType !== 'epic' && sprintKey ? { sprintKey } : {}),
            ...(issueType !== 'epic' && epicKey ? { epicKey } : {}),
          }
        : {};
    createTask.mutate(
      {
        title: title.trim(),
        mutationKey,
        description: description.trim(),
        projectKey,
        ...(projectKey === initialProjectKey && initialValues?.sectionKey
          ? { sectionKey: initialValues.sectionKey }
          : {}),
        status,
        priority: priority || null,
        effort: effort || null,
        assigneeEmail: assigneeEmail || null,
        ...agileFields,
        ...(tenantProfile.tasks.apiMode === 'legacy' &&
        Object.entries(planning).some(([key, value]) => key !== 'dueDate' && value !== null)
          ? {
              ...planning,
              dueTime: dueDate ? planning.dueTime : null,
              dueTimezone: dueDate ? planning.dueTimezone : null,
            }
          : {}),
        dueDate: dueDate || null,
        recurrence,
        taskTypes: [],
        labelIds,
      },
      {
        onSuccess: (task) => {
          resetForm();
          if (task) onCreated(task.key);
        },
      },
    );
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submitTask();
  }

  function onFormKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      submitTask();
    }
  }

  function changeOpen(nextOpen: boolean) {
    if (!nextOpen && !createTask.isPending) resetForm();
    onOpenChange(nextOpen);
  }

  return (
    <Dialog.Root onOpenChange={changeOpen} open={open}>
      <Dialog.Portal>
        <Dialog.Overlay className="detail-overlay" />
        <Dialog.Content className="task-create-sheet">
          <div className="detail-topbar task-create-topbar">
            <Dialog.Title className="task-create-heading">New task</Dialog.Title>
            <Dialog.Close aria-label="Close" className="icon-button" type="button">
              <X />
            </Dialog.Close>
          </div>

          <form className="task-create-form" onKeyDown={onFormKeyDown} onSubmit={submit}>
            <p className="task-create-intro">
              Capture the owner, timing, and importance now so the task is ready to work.
            </p>

            <label className="task-create-title">
              <span>Task name</span>
              <input
                // biome-ignore lint/a11y/noAutofocus: opening the creation sheet is an explicit request to enter a task.
                autoFocus
                maxLength={240}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="What needs to be done?"
                required
                value={title}
              />
            </label>

            <label>
              <span>Description</span>
              <textarea
                maxLength={10_000}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="Add context, links, or what done looks like…"
                rows={5}
                value={description}
              />
            </label>

            <div className="task-create-grid">
              <label>
                <span>Project</span>
                <select
                  onChange={(event) => changeProject(event.target.value)}
                  required
                  value={projectKey}
                >
                  {projects.map((project) => (
                    <option key={project.key} value={project.key}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span>Assignee</span>
                <select
                  onChange={(event) => setAssigneeEmail(event.target.value)}
                  value={assigneeEmail}
                >
                  <option value="">Unassigned</option>
                  {(assignees.data ?? []).map((assignee) => (
                    <option key={assignee.email} value={assignee.email}>
                      {assignee.name}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span>Status</span>
                <select
                  onChange={(event) => setStatus(event.target.value as TaskStatus)}
                  value={status}
                >
                  {statusOrder.map((value) => (
                    <option key={value} value={value}>
                      {statusLabels[value]}
                    </option>
                  ))}
                </select>
              </label>

              <div className="task-create-field">
                <label>
                  <span>Scheduled date</span>
                  <input
                    onChange={(event) => setDueDate(event.target.value)}
                    type="date"
                    value={dueDate}
                  />
                </label>
                <div className="date-presets">
                  {(
                    [
                      ['Today', 0],
                      ['Tomorrow', 1],
                      ['Next week', 7],
                    ] as const
                  ).map(([presetLabel, offset]) => {
                    const presetDate = isoDateOffset(offset, now, timezone);
                    return (
                      <button
                        className={dueDate === presetDate ? 'date-preset is-active' : 'date-preset'}
                        key={presetLabel}
                        onClick={() => setDueDate(presetDate)}
                        type="button"
                      >
                        {presetLabel}
                      </button>
                    );
                  })}
                  {dueDate ? (
                    <button
                      className="date-preset is-clear"
                      onClick={() => setDueDate('')}
                      type="button"
                    >
                      Clear
                    </button>
                  ) : null}
                </div>
              </div>

              <RecurrencePicker value={recurrence} onChange={setRecurrence} />
              <LabelPicker
                value={labelIds}
                onChange={setLabelIds}
                workspaceKey={projects.find((p) => p.key === projectKey)?.workspace.key}
              />
              <label>
                <span>Priority</span>
                <select
                  onChange={(event) => setPriority(event.target.value as TaskPriority | '')}
                  value={priority}
                >
                  {tenantProfile.tasks.allowsUnprioritized ? <option value="">None</option> : null}
                  {tenantProfile.tasks.priorities.map((value) => (
                    <option key={value} value={value}>
                      {priorityLabels[value]}
                    </option>
                  ))}
                </select>
              </label>

              {tenantProfile.tasks.effort.length ? (
                <label>
                  <span>Effort</span>
                  <select
                    onChange={(event) => setEffort(event.target.value as TaskEffort | '')}
                    value={effort}
                  >
                    <option value="">None</option>
                    {tenantProfile.tasks.effort.map((value) => (
                      <option key={value} value={value}>
                        {effortLabels[value]}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              {tenantProfile.tasks.apiMode === 'legacy' ? (
                <>
                  <label>
                    <span>Issue type</span>
                    <select
                      onChange={(event) => {
                        const nextType = event.target.value as IssueType;
                        setIssueType(nextType);
                        if (nextType === 'epic') {
                          setSprintKey('');
                          setEpicKey('');
                        }
                      }}
                      value={issueType}
                    >
                      {(['task', 'story', 'bug', 'epic'] as const).map((type) => (
                        <option key={type} value={type}>
                          {issueTypeLabels[type]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="task-create-field">
                    <label>
                      <span>Story points</span>
                      <input
                        max={1000}
                        min={0}
                        onChange={(event) => setStoryPoints(event.target.value)}
                        placeholder="Unestimated"
                        step={1}
                        type="number"
                        value={storyPoints}
                      />
                    </label>
                    <div className="date-presets">
                      {STORY_POINTS_PRESETS.map((pts) => (
                        <button
                          className={
                            storyPoints === String(pts) ? 'date-preset is-active' : 'date-preset'
                          }
                          key={pts}
                          onClick={() => setStoryPoints(String(pts))}
                          type="button"
                        >
                          {pts}
                        </button>
                      ))}
                    </div>
                  </div>

                  {isLegacyShared &&
                  issueType !== 'epic' &&
                  (sprintsQuery.data?.sprints.length ?? 0) > 0 ? (
                    <label>
                      <span>Sprint</span>
                      <select
                        onChange={(event) => setSprintKey(event.target.value)}
                        value={sprintKey}
                      >
                        <option value="">Product backlog</option>
                        {(sprintsQuery.data?.sprints ?? []).map((sprint) => (
                          <option key={sprint.key} value={sprint.key}>
                            {sprint.name} ({sprint.state})
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}

                  {isLegacyShared &&
                  issueType !== 'epic' &&
                  (projectEpics.data?.length ?? 0) > 0 ? (
                    <label>
                      <span>Epic</span>
                      <select onChange={(event) => setEpicKey(event.target.value)} value={epicKey}>
                        <option value="">No epic</option>
                        {(projectEpics.data ?? []).map((epic) => (
                          <option key={epic.key} value={epic.key}>
                            {epic.issueKey ?? epic.reference} · {epic.title}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                </>
              ) : null}
            </div>

            {tenantProfile.tasks.apiMode === 'legacy' ? (
              <PlanningFields
                defaultTimezone={timezone}
                value={{ ...planning, dueDate: dueDate || null }}
                onChange={setPlanning}
              />
            ) : null}

            {createTask.error ? (
              <p className="form-error" role="alert">
                {createTask.error.message}
              </p>
            ) : null}

            <div className="task-create-actions">
              <Dialog.Close className="button-quiet" type="button">
                Cancel
              </Dialog.Close>
              <button
                className="button-primary"
                disabled={createTask.isPending || !title.trim() || !projectKey}
                type="submit"
              >
                {createTask.isPending ? 'Creating…' : 'Create task'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
