import { type KeyboardEvent, useRef, useState } from 'react';
import { tenantProfile } from '../../../shared/tenant-profile';
import { useAssignees, useCreateTask, useProjects } from '../api/queries';
import type { TaskEffort, TaskPriority, TaskStatus } from '../api/types';
import { effortLabels, priorityLabels, statusLabels } from '../api/types';
import { AssigneePicker, DuePicker } from '../ui/fields';
import { Modal } from '../ui/Modal';
import { fuzzyMatches, parseQuickAddInput, type QuickAddToken } from './quick-add-nlp';

export function QuickAddDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (key: string) => void;
}) {
  const projectsQuery = useProjects(true);
  const projects = (projectsQuery.data ?? []).filter(
    (project) => project.canCreateTask && project.canEditTasks,
  );
  const [raw, setRaw] = useState('');
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [project, setProject] = useState('');
  const [description, setDescription] = useState('');
  const defaultPriority = tenantProfile.tasks.allowsUnprioritized
    ? null
    : (tenantProfile.tasks.priorities[0] ?? null);
  const [priority, setPriority] = useState<TaskPriority | null>(defaultPriority);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [assigneeEmail, setAssigneeEmail] = useState<string | null>(null);
  const [effort, setEffort] = useState<TaskEffort | null>(null);
  const [status, setStatus] = useState<TaskStatus>(
    tenantProfile.tasks.workflow[0] ?? 'not_started',
  );
  const [another, setAnother] = useState(false);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [hiddenAutocomplete, setHiddenAutocomplete] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const mutationKey = useRef(crypto.randomUUID());
  const create = useCreateTask();
  const baseProject = projects.find((item) => item.key === project)?.key ?? projects[0]?.key ?? '';
  const routing = parseQuickAddInput(raw, { projects, projectKey: baseProject, dismissed });
  const projectKey = routing.projectKey ?? baseProject;
  const assigneesQuery = useAssignees(projectKey || undefined);
  const assignees = assigneesQuery.data ?? [];
  const parsed = parseQuickAddInput(raw, {
    projects,
    projectKey: baseProject,
    assignees,
    dismissed,
    priorities: tenantProfile.tasks.priorities,
  });
  const selectedAssignee =
    assignees.find((item) => item.email === (parsed.assigneeEmail ?? assigneeEmail)) ?? null;
  const effectivePriority = parsed.priority ?? priority;
  const effectiveDue = parsed.dueDate ?? dueDate;
  const effectiveEffort = parsed.effort ?? effort;
  const fragment = /(?:^|\s)([#@+])([^\s]*)$/.exec(raw.slice(0, caret));
  const suggestions =
    !hiddenAutocomplete && fragment
      ? (fragment[1] === '#'
          ? fuzzyMatches(projects, fragment[2] ?? '', (item) => [item.key, item.name]).map(
              (item) => ({ value: `#${item.key}`, label: item.name }),
            )
          : fuzzyMatches(assignees, fragment[2] ?? '', (item) => [item.name, item.email]).map(
              (item) => ({ value: `@${item.email}`, label: item.name }),
            )
        ).slice(0, 8)
      : [];

  function changeRaw(next: string) {
    // Keep escaped tokens literal as text is inserted before or after them.
    let prefix = 0;
    while (prefix < raw.length && prefix < next.length && raw[prefix] === next[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < raw.length - prefix &&
      suffix < next.length - prefix &&
      raw[raw.length - 1 - suffix] === next[next.length - 1 - suffix]
    )
      suffix++;
    setDismissed(
      dismissed.flatMap((id) => {
        const [startText, endText, ...text] = id.split(':');
        const start = Number(startText);
        const end = Number(endText);
        const offset =
          start >= raw.length - suffix ? next.length - raw.length : end <= prefix ? 0 : null;
        return offset === null ? [] : [`${start + offset}:${end + offset}:${text.join(':')}`];
      }),
    );
    setRaw(next);
    setActive(0);
    setHiddenAutocomplete(false);
  }
  function choose(index: number) {
    const suggestion = suggestions[Math.min(index, suggestions.length - 1)];
    if (!suggestion || !fragment) return;
    const start = caret - (fragment[2]?.length ?? 0) - 1;
    const next = `${raw.slice(0, start)}${suggestion.value} ${raw.slice(caret)}`;
    changeRaw(next);
    setHiddenAutocomplete(true);
    const position = start + suggestion.value.length + 1;
    setCaret(position);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(position, position);
    });
  }
  function override(kind: QuickAddToken['kind']) {
    setDismissed((previous) => [
      ...previous,
      ...parsed.tokens.filter((token) => token.kind === kind).map((token) => token.id),
    ]);
  }
  function submit(keepOpen = another) {
    if (!parsed.title || !projectKey || pending.current || assigneesQuery.isLoading) return;
    pending.current = true;
    create.mutate(
      {
        title: parsed.title,
        projectKey,
        description,
        status,
        priority: effectivePriority,
        dueDate: effectiveDue,
        assigneeEmail: selectedAssignee?.email ?? null,
        effort: effectiveEffort,
        mutationKey: mutationKey.current,
      },
      {
        onSuccess: (task) => {
          if (task) onCreated(task.key);
          if (!keepOpen) {
            onClose();
            return;
          }
          setProject(projectKey);
          setRaw('');
          setDismissed([]);
          setDescription('');
          setPriority(defaultPriority);
          setDueDate(null);
          setAssigneeEmail(null);
          setEffort(null);
          setStatus(tenantProfile.tasks.workflow[0] ?? 'not_started');
          setCaret(0);
          setHiddenAutocomplete(false);
          mutationKey.current = crypto.randomUUID();
          requestAnimationFrame(() => input.current?.focus());
        },
        onSettled: () => {
          pending.current = false;
        },
      },
    );
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (suggestions.length && ['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') setHiddenAutocomplete(true);
      else if (event.key === 'Enter') choose(active);
      else
        setActive(
          (previous) =>
            (previous + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) %
            suggestions.length,
        );
    } else if (event.key === 'Enter') {
      event.preventDefault();
      submit(event.shiftKey || another);
    }
  }
  return (
    <Modal
      onEscapeKeyDown={(event) => {
        if (suggestions.length) {
          event.preventDefault();
          setHiddenAutocomplete(true);
        }
      }}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        input.current?.focus();
      }}
      open
      onOpenChange={(open) => {
        if (!open && !pending.current) onClose();
      }}
      title="Quick add task"
      description="Capture a task. Try #project, tomorrow, p1, @name or ~small. Click a parsed chip to keep its text literally."
    >
      <form
        className="stack-form quick-add"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <label htmlFor="quick-add-title">Task title</label>
        <input
          id="quick-add-title"
          ref={input}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={suggestions.length > 0}
          aria-controls={suggestions.length ? 'quick-add-suggestions' : undefined}
          aria-activedescendant={
            suggestions.length
              ? `quick-add-option-${Math.min(active, suggestions.length - 1)}`
              : undefined
          }
          value={raw}
          disabled={create.isPending}
          onChange={(event) => {
            changeRaw(event.target.value);
            setCaret(event.target.selectionStart ?? event.target.value.length);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? raw.length)}
          onKeyDown={onKeyDown}
          placeholder="What needs doing?"
        />
        {suggestions.length ? (
          <div
            id="quick-add-suggestions"
            role="listbox"
            aria-label="Suggestions"
            className="quick-add-suggestions"
          >
            {suggestions.map((item, index) => (
              <div
                key={item.value}
                id={`quick-add-option-${index}`}
                role="option"
                tabIndex={-1}
                aria-selected={index === Math.min(active, suggestions.length - 1)}
              >
                <button type="button" tabIndex={-1} onClick={() => choose(index)}>
                  {item.label}
                </button>
              </div>
            ))}
          </div>
        ) : null}
        <div className="quick-add-chips">
          {parsed.tokens.map((token) => (
            <button
              type="button"
              className="chip"
              key={token.id}
              aria-label={`Keep ${token.text} as title text`}
              onClick={() => setDismissed((previous) => [...previous, token.id])}
            >
              {token.kind === 'project'
                ? projects.find((item) => item.key === token.value)?.name
                : token.kind === 'assigneeEmail'
                  ? assignees.find((item) => item.email === token.value)?.name
                  : token.value}{' '}
              ×
            </button>
          ))}
        </div>
        {parsed.tokens.length ? (
          <p className="quick-add-preview">Title: {parsed.title || 'Enter a task title'}</p>
        ) : null}
        <fieldset disabled={create.isPending} className="quick-add-properties">
          <legend className="sr-only">Task properties</legend>
          <label>
            Project
            <select
              aria-label="Project"
              value={projectKey}
              onChange={(event) => {
                override('project');
                override('assigneeEmail');
                setProject(event.target.value);
                setAssigneeEmail(null);
              }}
            >
              <option value="" disabled>
                Select project
              </option>
              {projects.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <DuePicker
            value={effectiveDue}
            onSelect={(value) => {
              override('dueDate');
              setDueDate(value);
            }}
          />
          <label>
            Priority
            <select
              aria-label="Priority"
              value={effectivePriority ?? ''}
              onChange={(event) => {
                override('priority');
                setPriority((event.target.value as TaskPriority) || null);
              }}
            >
              {tenantProfile.tasks.allowsUnprioritized ? (
                <option value="">No priority</option>
              ) : null}
              {tenantProfile.tasks.priorities.map((item) => (
                <option key={item} value={item}>
                  {priorityLabels[item]}
                </option>
              ))}
            </select>
          </label>
          <AssigneePicker
            assignees={assignees}
            value={selectedAssignee}
            disabled={assigneesQuery.isLoading || assigneesQuery.isError}
            onSelect={(value) => {
              override('assigneeEmail');
              setAssigneeEmail(value?.email ?? null);
            }}
          />
          <label>
            Status
            <select
              value={status}
              onChange={(event) => setStatus(event.target.value as TaskStatus)}
            >
              {tenantProfile.tasks.workflow.map((item) => (
                <option key={item} value={item}>
                  {statusLabels[item]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Effort
            <select
              value={effectiveEffort ?? ''}
              onChange={(event) => {
                override('effort');
                setEffort((event.target.value as TaskEffort) || null);
              }}
            >
              <option value="">No effort</option>
              {Object.entries(effortLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
        <details>
          <summary>Description</summary>
          <label className="sr-only" htmlFor="quick-add-description">
            Description
          </label>
          <textarea
            id="quick-add-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            disabled={create.isPending}
          />
        </details>
        <label>
          <input
            type="checkbox"
            checked={another}
            onChange={(event) => setAnother(event.target.checked)}
          />{' '}
          Add another
        </label>
        {projectsQuery.isError ? (
          <p role="alert">
            Unable to load projects.{' '}
            <button
              className="button-quiet"
              type="button"
              onClick={() => void projectsQuery.refetch()}
            >
              Try again
            </button>
          </p>
        ) : null}
        {assigneesQuery.isError ? (
          <p role="alert">
            Unable to load assignees.{' '}
            <button
              className="button-quiet"
              type="button"
              onClick={() => void assigneesQuery.refetch()}
            >
              Try again
            </button>
          </p>
        ) : null}
        {!projectsQuery.isLoading && !projectsQuery.isError && !projects.length ? (
          <p>No editable projects available.</p>
        ) : null}
        {create.isError ? (
          <p role="alert">Unable to add task. Your draft is saved here; please retry.</p>
        ) : null}
        <button
          type="submit"
          className="button-primary"
          disabled={!parsed.title || !projectKey || create.isPending || assigneesQuery.isLoading}
        >
          {create.isPending ? 'Adding…' : 'Add task'}
        </button>
        <small>Enter to add · Shift+Enter to add another</small>
      </form>
    </Modal>
  );
}
