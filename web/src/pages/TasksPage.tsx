import { useQuery } from '@tanstack/react-query';
import {
  CalendarDays,
  Columns3,
  Command,
  EyeOff,
  Keyboard,
  List,
  ListTodo,
  Plus,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { evaluateFilterQuery, needsMeQuery, parseFilterQuery } from '../../../shared/filter-query';
import { addLocalDays } from '../../../shared/local-date';
import { defaultRuntimeFeatures } from '../../../shared/runtime-features';
import { tenantProfile } from '../../../shared/tenant-profile';
import { api } from '../api/client';
import { useSavedFilters } from '../api/customization';
import {
  useAssignedEventWorkItems,
  useAssignees,
  useBootstrap,
  usePatchTask,
  useProjects,
  useRescheduleTasks,
  useSprints,
  useTasks,
} from '../api/queries';
import type { TaskPatch, TaskStatus, TaskSummary } from '../api/types';
import { statusOrder, viewLabels } from '../api/types';
import { AssignedEventWork } from '../events/AssignedEventWork';
import { useHotkeys } from '../hooks/useHotkeys';
import { ProjectSettingsDialog } from '../projects/ProjectSettingsDialog';
import { useTasksSearch, useUpdateSearch } from '../router';
import { ActiveSprintBoard } from '../tasks/ActiveSprintBoard';
import { BulkActionBar } from '../tasks/BulkActionBar';
import { CommandPalette } from '../tasks/CommandPalette';
import { Composer } from '../tasks/Composer';
import { activeFilterCount, filterTasks } from '../tasks/filters';
import { type TaskGrouping, taskGroups, taskViewGroups } from '../tasks/grouping';
import { PortableSprintFilter } from '../tasks/PortableSprintFilter';
import { ProjectTaskSections } from '../tasks/ProjectTaskSections';
import { ownOverdueTasks } from '../tasks/reschedule';
import { SprintBacklogView } from '../tasks/SprintBacklogView';
import { sortCalendarTasks, sortTasks } from '../tasks/sorting';
import { TaskBoard } from '../tasks/TaskBoard';
import { TaskCalendar } from '../tasks/TaskCalendar';
import { TaskCreateSheet } from '../tasks/TaskCreateSheet';
import { TaskDetail } from '../tasks/TaskDetail';
import { AddFilterMenu, TaskFilterChips } from '../tasks/TaskFilterBar';
import { TaskListCapNotice, taskListMayBeCapped } from '../tasks/TaskListCapNotice';
import { TaskRow } from '../tasks/TaskRow';
import { TaskSortMenu } from '../tasks/TaskSortMenu';
import { useTaskCalendar } from '../tasks/useTaskCalendar';
import { Modal } from '../ui/Modal';
import { Toast } from '../ui/Toast';

const skeletonRows = Array.from({ length: 8 }, (_, index) => `skeleton-${index}`);

const shortcutRows = [
  { keys: ['⌘K'], description: 'Open command palette & search' },
  { keys: ['c'], description: 'Create a new task' },
  { keys: ['/'], description: 'Focus list search' },
  { keys: ['j', 'k'], description: 'Move focus down or up the list' },
  { keys: ['Enter'], description: 'Open focused task' },
  { keys: ['1–5'], description: 'Change status of focused or open task' },
  { keys: ['Esc'], description: 'Close open sheet or composer' },
  { keys: ['?'], description: 'Show keyboard shortcuts' },
];

export function TasksPage() {
  const search = useTasksSearch();
  const savedFilters = useSavedFilters();
  const updateSearch = useUpdateSearch();
  const bootstrap = useBootstrap();
  const permissions = bootstrap.data?.permissions ?? [];
  const features = bootstrap.data?.features ?? defaultRuntimeFeatures;
  const canManage = permissions.includes('tasks.manage');
  const canManageEvents = features.events && permissions.includes('events.manage');
  const canViewTasks = permissions.some((permission) =>
    ['tasks.view', 'tasks.personal'].includes(permission),
  );
  const canViewEvents = features.events && permissions.includes('events.view');
  const effectiveView = canViewTasks ? search.view : 'mine';
  const needsMe = canViewTasks && effectiveView === 'mine' && search.needsMe === 'yes';
  const hideAgentTasks =
    tenantProfile.agent.enabled &&
    tenantProfile.capabilities.hideAgentTasks &&
    search.hideAgent === '1';
  const projects = useProjects(canViewTasks);
  const patch = usePatchTask();
  const { today, now, timezone } = useTaskCalendar(true);
  const reschedule = useRescheduleTasks();
  const rescheduling = reschedule.isPending;
  const [rescheduleResult, setRescheduleResult] = useState('');

  const [calendarDueDate, setCalendarDueDate] = useState<string>();
  const [draftQuery, setDraftQuery] = useState(search.q ?? '');
  const [quickComposerOpen, setQuickComposerOpen] = useState(false);
  const [creationDefaults, setCreationDefaults] = useState<TaskPatch>();
  const [guidedCreateOpen, setGuidedCreateOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [listOverrideProject, setListOverrideProject] = useState<string>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectionAnchor, setSelectionAnchor] = useState<string>();
  const [focusIndex, setFocusIndex] = useState(0);

  // Keep the search field aligned when URL navigation (back/forward or clear) updates `q`.
  useEffect(() => {
    setDraftQuery(search.q ?? '');
  }, [search.q]);

  // Debounce the search box into the URL so history stays usable.
  // biome-ignore lint/correctness/useExhaustiveDependencies: must fire on the typed value only; including search.q or updateSearch would re-arm the timer from the navigation it just caused.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if ((search.q ?? '') !== draftQuery) updateSearch({ q: draftQuery || undefined });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [draftQuery]);

  const activeProject = (projects.data ?? []).find((project) => project.key === search.project);
  const supportsAgileViews =
    tenantProfile.tasks.apiMode === 'legacy' &&
    Boolean(activeProject && activeProject.type !== 'personal');
  const calendar = search.viewMode === 'calendar';
  const effectiveLayout: 'list' | 'board' | 'planning' | 'sprint' = (() => {
    if (calendar) return 'list';
    const requested = search.layout;
    if (needsMe && requested !== 'board') return 'list';
    if (requested) {
      if (!supportsAgileViews && (requested === 'planning' || requested === 'sprint')) {
        return 'list';
      }
      return requested;
    }
    if (listOverrideProject && listOverrideProject === activeProject?.key) {
      return 'list';
    }
    if (supportsAgileViews && activeProject?.defaultView) {
      return activeProject.defaultView;
    }
    return 'list';
  })();
  const isAgileWorkspaceView = effectiveLayout === 'planning' || effectiveLayout === 'sprint';

  const sectionView = Boolean(
    features.placements &&
      search.project &&
      !search.group &&
      !isAgileWorkspaceView &&
      tenantProfile.tasks.apiMode === 'legacy',
  );
  const sectionBoard = sectionView && effectiveLayout === 'board';
  const sections = useQuery({
    queryKey: ['sections', search.project],
    queryFn: () => api.sections(search.project ?? ''),
    enabled: sectionBoard,
  });
  const selectedSort = search.sort ?? (sectionView ? 'manual' : undefined);
  const queryFilters = useMemo(
    () => ({
      view: isAgileWorkspaceView ? ('all' as const) : effectiveView,
      ...(search.project ? { project: search.project } : {}),
      ...(search.q ? { q: search.q } : {}),
      ...(effectiveLayout === 'sprint'
        ? { sprint: 'active', sort: search.sort ?? ('backlog' as const) }
        : effectiveLayout === 'planning'
          ? { sprint: 'planning', sort: search.sort ?? ('backlog' as const) }
          : selectedSort
            ? { sort: selectedSort }
            : {}),
      ...(needsMe ? { needsMe: true } : {}),
      ...(hideAgentTasks ? { hideAgent: true } : {}),
    }),
    [
      effectiveLayout,
      effectiveView,
      hideAgentTasks,
      needsMe,
      isAgileWorkspaceView,
      search.project,
      search.q,
      search.sort,
      selectedSort,
    ],
  );

  const tasks = useTasks(queryFilters, canViewTasks, rescheduling);
  const visibleTags = useMemo(
    () =>
      tenantProfile.tasks.apiMode === 'portable'
        ? [...new Set((tasks.data ?? []).flatMap((task) => task.tags ?? []))].sort()
        : undefined,
    [tasks.data],
  );
  const projectSprints = useSprints(
    activeProject?.key,
    supportsAgileViews && Boolean(activeProject?.sprintsEnabled),
  );
  const projectEpicsQuery = useTasks(
    {
      view: 'all',
      ...(activeProject ? { project: activeProject.key } : {}),
      issueType: 'epic',
    },
    canViewTasks && supportsAgileViews && Boolean(activeProject),
  );
  const projectEpics = useMemo(() => projectEpicsQuery.data ?? [], [projectEpicsQuery.data]);
  const assignedEventWork = useAssignedEventWorkItems(
    { ...(search.q ? { q: search.q } : {}) },
    canViewEvents && effectiveView === 'mine' && !needsMe,
  );
  const currentEmail = bootstrap.data?.user?.email;
  const canConfigureProject =
    features.projects &&
    activeProject &&
    activeProject.type !== 'personal' &&
    canManage &&
    ['owner', 'admin'].includes(activeProject.role);
  const editableProjects = (projects.data ?? []).filter(
    (project) => canManage || ['owner', 'admin', 'editor'].includes(project.role),
  );
  const composerProject =
    effectiveView === 'inbox'
      ? editableProjects.find((project) => project.type === 'personal')?.key
      : (editableProjects.find((project) => project.key === activeProject?.key)?.key ??
        editableProjects[0]?.key);
  const taskCreationMode = bootstrap.data?.user?.task_creation_mode ?? 'guided';

  function openTaskCreation() {
    setCalendarDueDate(undefined);
    if (!composerProject) return;
    setCreationDefaults(undefined);
    if (taskCreationMode === 'quick') setQuickComposerOpen(true);
    else setGuidedCreateOpen(true);
  }

  // Loaded for the filter bar as well as the composer, so the assignee filter
  // has real names to offer.
  const assignees = useAssignees(composerProject);

  const filters = useMemo(
    () => ({
      ...(search.label ? { label: search.label } : {}),
      ...(search.status ? { status: search.status } : {}),
      ...(search.assignee ? { assignee: search.assignee } : {}),
      ...(search.priority ? { priority: search.priority } : {}),
      ...(search.due ? { due: search.due } : {}),
      ...(search.issueType ? { issueType: search.issueType } : {}),
      ...(search.sprint ? { sprint: search.sprint } : {}),
      ...(search.epic ? { epic: search.epic } : {}),
    }),
    [
      search.assignee,
      search.due,
      search.epic,
      search.issueType,
      search.priority,
      search.sprint,
      search.status,
      search.label,
    ],
  );

  const filteredRows = useMemo(() => {
    const context = { currentEmail, agentEmail: tenantProfile.agent.email };
    const candidates = filterTasks(tasks.data ?? [], filters, currentEmail, hideAgentTasks, today);
    const base = needsMe
      ? candidates.filter((task) => evaluateFilterQuery(needsMeQuery, task, context))
      : candidates;
    if (!search.filter) return base;
    const saved = savedFilters.data?.find((f) => f.key === search.filter);
    if (!saved) return [];
    try {
      const ast = parseFilterQuery(saved.query);
      return base.filter((t) => evaluateFilterQuery(ast, t, context));
    } catch {
      return [];
    }
  }, [
    currentEmail,
    filters,
    hideAgentTasks,
    needsMe,
    tasks.data,
    today,
    search.filter,
    savedFilters.data,
  ]);
  const rows = useMemo(
    () =>
      (effectiveView === 'today' || effectiveView === 'upcoming') &&
      (!selectedSort || selectedSort === 'smart')
        ? sortCalendarTasks(filteredRows)
        : sortTasks(filteredRows, selectedSort ?? 'smart'),
    [effectiveView, filteredRows, selectedSort],
  );

  const groups = sectionBoard
    ? [{ key: '', name: 'Unsectioned' }, ...(sections.data ?? [])].map((section) => ({
        key: section.key,
        label: section.name,
        patch: { sectionKey: section.key || null, projectKey: search.project as string },
        tasks: rows.filter((task) => !task.parent && (task.section?.key ?? '') === section.key),
      }))
    : taskViewGroups(
        rows,
        effectiveView,
        search.group,
        effectiveLayout === 'board' ? 'board' : 'list',
        {
          projects: projects.data ?? [],
          assignees: assignees.data ?? [],
          today,
        },
      );
  const canEditTask = (task: TaskSummary) =>
    canManage ||
    Boolean(!sectionView && task.placements?.some((p) => p.canEdit)) ||
    editableProjects.some((project) => project.key === task.project.key);
  const canUseGroup = (group: (typeof groups)[number]) =>
    !group.patch.projectKey ||
    editableProjects.some((project) => project.key === group.patch.projectKey);

  useEffect(() => {
    setFocusIndex((current) => Math.min(current, Math.max(rows.length - 1, 0)));
  }, [rows.length]);

  const overdue = ownOverdueTasks(rows, currentEmail, today).filter(canEditTask);
  async function rescheduleOverdue(days: number) {
    setRescheduleResult('');
    const result = await reschedule.mutateAsync({
      tasks: overdue,
      dueDate: addLocalDays(today, days),
    });
    setRescheduleResult(
      `${result.succeeded} rescheduled. ${result.errors.map((error) => `${error.key}: ${error.message}`).join('; ')}`,
    );
  }
  const visibleSelection = rows.filter((task) => selected.has(task.key));
  function selectTask(key: string, shift: boolean) {
    const start = rows.findIndex((task) => task.key === selectionAnchor);
    const end = rows.findIndex((task) => task.key === key);
    const range =
      shift && start >= 0
        ? rows.slice(Math.min(start, end), Math.max(start, end) + 1)
        : rows.filter((task) => task.key === key);
    setSelected((current) => {
      const next = new Set(current);
      const selecting = !current.has(key);
      for (const task of range) {
        if (!canEditTask(task)) continue;
        if (selecting) {
          if (next.size < 100) next.add(task.key);
        } else next.delete(task.key);
      }
      return next;
    });
    setSelectionAnchor(key);
  }
  useEffect(() => {
    const visible = new Set(rows.map((task) => task.key));
    setSelected((current) => {
      const next = new Set([...current].filter((key) => visible.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [rows]);
  const focused = rows[focusIndex];

  useHotkeys([
    { key: 'mod+k', run: () => setPaletteOpen(true), whileTyping: true },
    { key: 'j', run: () => setFocusIndex((i) => Math.min(i + 1, rows.length - 1)) },
    { key: 'k', run: () => setFocusIndex((i) => Math.max(i - 1, 0)) },
    { key: 'Enter', run: () => focused && updateSearch({ task: focused.key }) },
    {
      key: 'Escape',
      whileTyping: true,
      run: () => {
        setSelected(new Set());
        if (search.task) updateSearch({ task: undefined });
        else setQuickComposerOpen(false);
      },
    },
    { key: 'c', run: openTaskCreation },
    { key: '/', run: () => document.getElementById('task-search')?.focus() },
    { key: '?', run: () => setShortcutsOpen((current) => !current) },
    ...statusOrder.map((status, position) => ({
      key: String(position + 1),
      run: () => {
        const target = search.task ? rows.find((row) => row.key === search.task) : focused;
        if (target) patch.mutate({ key: target.key, patch: { status: status as TaskStatus } });
      },
    })),
  ]);

  const heading = !canViewTasks
    ? 'My Tasks'
    : needsMe
      ? 'Needs Me'
      : activeProject
        ? `${activeProject.name} · ${viewLabels[search.view]}`
        : viewLabels[search.view];
  const eventRows = needsMe ? [] : (assignedEventWork.data ?? []);
  const total = (tasks.data?.length ?? 0) + eventRows.length;
  const hasFilters =
    needsMe ||
    activeFilterCount(filters) > 0 ||
    Boolean(search.q) ||
    Boolean(search.filter) ||
    hideAgentTasks;

  function clearAllFilters(tag?: string) {
    setDraftQuery('');
    updateSearch({
      q: undefined,
      needsMe: undefined,
      label: tag,
      ...(tag
        ? { view: 'all' as const, project: undefined, task: undefined, layout: undefined }
        : {}),
      filter: undefined,
      status: undefined,
      assignee: undefined,
      priority: undefined,
      due: undefined,
      issueType: undefined,
      sprint: undefined,
      epic: undefined,
      hideAgent: undefined,
    });
  }

  return (
    <>
      {/* Keep page identity and page actions in the header. Search and filters
          live with the list they affect in the toolbar immediately below. */}
      <header className="tasks-topbar">
        <div className="tasks-heading">
          <strong className="tasks-page-title">{heading}</strong>
          {activeProject?.issuePrefix ? (
            <span className="project-prefix-badge">{activeProject.issuePrefix}</span>
          ) : null}
          <span className="tasks-count">
            {tasks.isLoading ? '…' : rows.length === total ? total : `${rows.length} of ${total}`}
          </span>
        </div>

        <div className="tasks-topbar-actions">
          {canViewTasks ? (
            <>
              <button
                aria-label="Open command palette"
                className="button-quiet tasks-palette-trigger"
                onClick={() => setPaletteOpen(true)}
                title="Jump to task, view, or project (⌘K)"
                type="button"
              >
                <Command aria-hidden="true" />
                <span>Jump</span>
                <kbd>⌘K</kbd>
              </button>
              <button
                aria-label="Keyboard shortcuts"
                className="icon-button tasks-shortcuts-trigger"
                onClick={() => setShortcutsOpen(true)}
                title="Keyboard shortcuts (?)"
                type="button"
              >
                <Keyboard aria-hidden="true" />
              </button>
            </>
          ) : null}

          {canConfigureProject ? (
            <button className="button-quiet" onClick={() => setSettingsOpen(true)} type="button">
              <Settings aria-hidden="true" /> Project settings
            </button>
          ) : null}

          {composerProject ? (
            <button className="button-primary" onClick={openTaskCreation} type="button">
              <Plus aria-hidden="true" /> New task
            </button>
          ) : null}
        </div>
      </header>

      {supportsAgileViews && activeProject ? (
        <nav aria-label="Project workspace views" className="project-workspace-tabs">
          {(
            [
              ['list', 'List'],
              ['board', 'Board'],
              ['planning', 'Backlog & Sprints'],
              ['sprint', 'Active Sprint'],
            ] as const
          ).map(([tabKey, tabLabel]) => (
            <button
              aria-pressed={!calendar && effectiveLayout === tabKey}
              className={`project-workspace-tab${!calendar && effectiveLayout === tabKey ? ' is-active' : ''}`}
              key={tabKey}
              onClick={() => {
                if (tabKey === 'list') {
                  setListOverrideProject(activeProject.key);
                  updateSearch({ layout: undefined, viewMode: undefined });
                } else {
                  setListOverrideProject(undefined);
                  updateSearch({
                    layout: tabKey,
                    viewMode: undefined,
                    ...(tabKey === 'board' ? {} : { needsMe: undefined }),
                  });
                }
              }}
              type="button"
            >
              {tabLabel}
              {tabKey === 'sprint' && activeProject.activeSprint ? (
                <span className="tab-sprint-dot" title={activeProject.activeSprint.name} />
              ) : null}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={calendar}
            className={`project-workspace-tab${calendar ? ' is-active' : ''}`}
            onClick={() => updateSearch({ layout: undefined, viewMode: 'calendar' })}
          >
            <CalendarDays size={15} aria-hidden="true" /> Calendar
          </button>
        </nav>
      ) : null}

      <div className="tasks-list-toolbar">
        <div className="tasks-query-group">
          <label className="tasks-search">
            <Search aria-hidden="true" />
            <span className="sr-only">Search tasks and event projects</span>
            <input
              id="task-search"
              onChange={(event) => setDraftQuery(event.target.value)}
              placeholder={canViewEvents ? 'Search tasks and events…' : 'Search tasks…'}
              type="search"
              value={draftQuery}
            />
            {draftQuery ? (
              <button
                aria-label="Clear search"
                className="tasks-search-clear"
                onClick={() => {
                  setDraftQuery('');
                  updateSearch({ q: undefined });
                }}
                type="button"
              >
                <X aria-hidden="true" />
              </button>
            ) : null}
          </label>

          {canViewTasks ? (
            <>
              <AddFilterMenu
                tags={visibleTags}
                assignees={assignees.data ?? []}
                epics={projectEpics}
                filters={filters}
                onChange={(patchFilters) => updateSearch(patchFilters)}
                sprints={projectSprints.data?.sprints}
              />
              {!supportsAgileViews ? (
                <fieldset className="task-view-options" aria-label="View options">
                  {(
                    [
                      ['list', 'List', List],
                      ['board', 'Board', Columns3],
                      ['calendar', 'Calendar', CalendarDays],
                    ] as const
                  ).map(([layout, label, Icon]) => (
                    <button
                      type="button"
                      key={layout}
                      aria-pressed={
                        layout === 'calendar' ? calendar : !calendar && effectiveLayout === layout
                      }
                      onClick={() =>
                        updateSearch({
                          layout: layout === 'board' ? 'board' : undefined,
                          viewMode: layout === 'calendar' ? 'calendar' : undefined,
                        })
                      }
                    >
                      <Icon aria-hidden="true" />
                      {label}
                    </button>
                  ))}
                </fieldset>
              ) : null}
              {!calendar && !isAgileWorkspaceView ? (
                <label className="task-group-control">
                  Group by{' '}
                  <select
                    aria-label="Group by"
                    value={search.group ?? 'none'}
                    onChange={(event) =>
                      updateSearch({
                        group:
                          event.target.value === 'none'
                            ? undefined
                            : (event.target.value as TaskGrouping),
                      })
                    }
                  >
                    {taskGroups.map((group) => (
                      <option key={group} value={group}>
                        {group === 'none' &&
                        !supportsAgileViews &&
                        (effectiveView === 'today' || effectiveView === 'upcoming')
                          ? 'Agenda (default)'
                          : group === 'none' && features.placements && search.project
                            ? 'Sections (default)'
                            : group === 'none' && effectiveLayout === 'board'
                              ? 'Status (default)'
                              : group === 'due'
                                ? 'Due date'
                                : group[0]?.toUpperCase() + group.slice(1)}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <TaskSortMenu
                onChange={(sort) =>
                  updateSearch({ sort: sort === 'smart' && !sectionView ? undefined : sort })
                }
                value={selectedSort ?? 'smart'}
              />
            </>
          ) : null}
        </div>

        {canViewTasks && effectiveView === 'mine' && !isAgileWorkspaceView && (
          <button
            type="button"
            aria-pressed={needsMe}
            className={`button-quiet tasks-agent-toggle${needsMe ? ' is-active' : ''}`}
            title="My active tasks without context, parking lot or hold labels"
            onClick={() => updateSearch({ needsMe: needsMe ? undefined : 'yes' })}
          >
            Needs Me
          </button>
        )}

        {canViewTasks &&
        tenantProfile.agent.enabled &&
        tenantProfile.capabilities.hideAgentTasks ? (
          <button
            aria-label="Hide Agent tasks"
            title="Hide Agent tasks"
            aria-pressed={hideAgentTasks}
            className={`button-quiet tasks-agent-toggle${hideAgentTasks ? ' is-active' : ''}`}
            onClick={() => updateSearch({ hideAgent: search.hideAgent === '1' ? undefined : '1' })}
            type="button"
          >
            <EyeOff aria-hidden="true" />
            <span>Hide Agent tasks</span>
          </button>
        ) : null}

        {canViewTasks && tenantProfile.tasks.apiMode === 'portable' && (
          <PortableSprintFilter
            selected={search.sprint}
            onChange={(sprint) => updateSearch({ sprint })}
          />
        )}

        {canViewTasks ? (
          <TaskFilterChips
            tags={visibleTags}
            assignees={assignees.data ?? []}
            epics={projectEpics}
            filters={filters}
            onChange={(patchFilters) => updateSearch(patchFilters)}
            onClear={() =>
              updateSearch({
                label: undefined,
                filter: undefined,
                status: undefined,
                assignee: undefined,
                priority: undefined,
                due: undefined,
                issueType: undefined,
                sprint: undefined,
                epic: undefined,
              })
            }
            sprints={projectSprints.data?.sprints}
          />
        ) : null}
      </div>

      {patch.isError && <p role="alert">Could not update task. Please try again.</p>}
      <section className="tasks-list">
        {effectiveView === 'today' && overdue.length > 0 ? (
          <fieldset
            className="tasks-list-toolbar"
            aria-label="Reschedule your visible editable overdue tasks"
          >
            <span>Reschedule my overdue tasks ({overdue.length})</span>
            {(
              [
                ['Today', 0],
                ['Tomorrow', 1],
                ['Next week', 7],
              ] as const
            ).map(([label, days]) => (
              <button
                className="button-quiet"
                type="button"
                key={label}
                disabled={rescheduling}
                onClick={() => void rescheduleOverdue(days)}
              >
                {label}
              </button>
            ))}
          </fieldset>
        ) : null}
        {rescheduleResult ? <p role="status">{rescheduleResult}</p> : null}
        {taskListMayBeCapped(tasks.data?.length ?? 0) ? (
          <TaskListCapNotice
            projects={projects.data ?? []}
            project={search.project}
            onProjectChange={(project) => updateSearch({ project })}
            onSearch={() => document.getElementById('task-search')?.focus()}
          />
        ) : null}
        {effectiveView === 'inbox' ? (
          <p>Capture privately here. Open a task and change its Project to triage it.</p>
        ) : null}
        {quickComposerOpen && composerProject ? (
          <Composer
            assignees={assignees.data ?? []}
            onClose={() => setQuickComposerOpen(false)}
            onCreated={(key) => {
              // Hand straight off to the detail sheet so the rest of the task
              // can be filled in without a second trip.
              setQuickComposerOpen(false);
              updateSearch({ task: key });
            }}
            projectKey={composerProject}
          />
        ) : null}

        <AssignedEventWork
          canEditDates={canManageEvents}
          items={eventRows}
          loading={assignedEventWork.isLoading}
        />

        {tasks.isError ? (
          <div className="tasks-empty" role="alert">
            <ListTodo aria-hidden="true" />
            <strong>Unable to load tasks</strong>
            <span>The task service rejected or could not complete this filter.</span>
            <button className="button-quiet" onClick={() => void tasks.refetch()} type="button">
              Try again
            </button>
          </div>
        ) : search.viewMode === 'calendar' ? (
          <TaskCalendar
            tasks={rows}
            canEdit={canEditTask}
            onOpen={(key) => updateSearch({ task: key })}
            onReschedule={(key, dueDate) => patch.mutate({ key, patch: { dueDate } })}
            onCreate={(date) => {
              if (composerProject) {
                setCreationDefaults(undefined);
                setCalendarDueDate(date);
                setGuidedCreateOpen(true);
              }
            }}
          />
        ) : tasks.isLoading ? (
          skeletonRows.map((id) => <div className="task-row is-skeleton" key={id} />)
        ) : effectiveLayout === 'planning' && supportsAgileViews && activeProject ? (
          <SprintBacklogView
            allTasks={tasks.data ?? []}
            canConfigureProject={Boolean(canConfigureProject)}
            canEdit={canManage || editableProjects.some((p) => p.key === activeProject.key)}
            epics={projectEpics}
            onAddIssue={(defaults) => {
              setCalendarDueDate(undefined);
              setCreationDefaults(defaults);
              setGuidedCreateOpen(true);
            }}
            onOpenBoard={() => updateSearch({ layout: 'sprint' })}
            onOpenTask={(key) => updateSearch({ task: key })}
            onSelectEpic={(epicKey) => updateSearch({ epic: epicKey })}
            project={activeProject}
            selectedEpic={search.epic}
            tasks={rows}
            today={today}
          />
        ) : effectiveLayout === 'sprint' && supportsAgileViews && activeProject ? (
          <ActiveSprintBoard
            assignees={assignees.data ?? []}
            calendar={{ now, timezone }}
            canEdit={canEditTask}
            onAddIssue={(defaults) => {
              setCalendarDueDate(undefined);
              setCreationDefaults(defaults);
              setGuidedCreateOpen(true);
            }}
            onOpenPlanning={() => updateSearch({ layout: 'planning' })}
            onOpenTask={(key) => updateSearch({ task: key })}
            project={activeProject}
            projects={projects.data ?? []}
            tasks={rows}
            today={today}
          />
        ) : sectionBoard && sections.isError ? (
          <p role="alert">Could not load project sections.</p>
        ) : sectionBoard && sections.isPending ? (
          <p>Loading sections…</p>
        ) : effectiveLayout === 'board' ? (
          <TaskBoard
            sectionProject={sectionBoard ? search.project : undefined}
            manual={selectedSort === 'manual'}
            calendar={{ now, timezone }}
            groups={groups}
            canEdit={canEditTask}
            canMoveTo={(group) =>
              !(features.placements && !sectionBoard && group.patch.projectKey) &&
              canUseGroup(group)
            }
            canCreate={(group) => Boolean(composerProject) && canUseGroup(group)}
            hideProject={Boolean(search.project)}
            onOpen={(key) => updateSearch({ task: key })}
            onAdd={(defaults) => {
              setCalendarDueDate(undefined);
              setCreationDefaults(defaults);
              setGuidedCreateOpen(true);
            }}
          />
        ) : search.project && !search.group ? (
          <ProjectTaskSections
            key={search.project}
            sort={selectedSort ?? 'smart'}
            project={search.project}
            tasks={rows}
            canEdit={canManage || editableProjects.some((p) => p.key === search.project)}
            onOpen={(key) => updateSearch({ task: key })}
            openKey={search.task}
          />
        ) : rows.length === 0 && eventRows.length === 0 && !assignedEventWork.isLoading ? (
          <div className="tasks-empty">
            <ListTodo aria-hidden="true" />
            <strong>
              {total === 0 && !hasFilters ? 'No tasks here' : 'No tasks match these filters'}
            </strong>
            <span>
              {total === 0 && !hasFilters
                ? canViewTasks
                  ? composerProject
                    ? effectiveView === 'open' && tenantProfile.tasks.apiMode === 'legacy'
                      ? 'New tasks start in Backlog. In-progress and blocked tasks appear here.'
                      : 'Create a task or press C to get started.'
                    : 'Tasks will appear here when they match this view.'
                  : 'Assigned event-project tasks will appear here.'
                : 'Try clearing a filter or broadening your search.'}
            </span>
            <div className="tasks-empty-actions">
              {hasFilters ? (
                <button className="button-quiet" onClick={() => clearAllFilters()} type="button">
                  Clear filters
                </button>
              ) : null}
              {total === 0 &&
              !hasFilters &&
              effectiveView === 'open' &&
              tenantProfile.tasks.apiMode === 'legacy' ? (
                <button
                  className="button-quiet"
                  type="button"
                  onClick={() => updateSearch({ view: 'backlog' })}
                >
                  Open Backlog
                </button>
              ) : null}
              {composerProject ? (
                <button className="button-primary" onClick={openTaskCreation} type="button">
                  <Plus aria-hidden="true" /> New task
                </button>
              ) : null}
            </div>
          </div>
        ) : rows.length ? (
          <section aria-label="Task projects" className="task-group">
            {eventRows.length ? (
              <header className="task-group-heading">
                <strong>Task projects</strong>
                <span>{rows.length} tasks</span>
              </header>
            ) : null}
            {groups.map((group) => {
              const content = group.tasks.map((task) => (
                <TaskRow
                  canEdit={canEditTask(task)}
                  hideProject={Boolean(search.project)}
                  isFocused={rows[focusIndex]?.key === task.key}
                  isOpen={search.task === task.key}
                  key={task.key}
                  selected={selected.has(task.key)}
                  onSelect={(shift) => selectTask(task.key, shift)}
                  onOpen={(key) => updateSearch({ task: key })}
                  task={task}
                />
              ));
              return (search.group && search.group !== 'none') ||
                effectiveView === 'today' ||
                effectiveView === 'upcoming' ? (
                <details className="task-list-group" key={group.key} open>
                  <summary>
                    {group.label} <span>{group.tasks.length}</span>
                  </summary>
                  {content}
                </details>
              ) : (
                content
              );
            })}
          </section>
        ) : null}
      </section>

      <Toast />
      <BulkActionBar
        epics={projectEpics}
        tasks={visibleSelection}
        projects={editableProjects}
        sprints={projectSprints.data?.sprints}
        onClear={() => setSelected(new Set())}
        onUpdated={(keys) =>
          setSelected((current) => new Set([...current].filter((key) => !keys.includes(key))))
        }
      />
      {canViewTasks && search.task ? (
        <TaskDetail
          onTag={clearAllFilters}
          onOpen={(key) => updateSearch({ task: key })}
          onClose={() => updateSearch({ task: undefined })}
          taskKey={search.task}
        />
      ) : null}

      {composerProject ? (
        <TaskCreateSheet
          initialDueDate={calendarDueDate}
          initialProjectKey={creationDefaults?.projectKey ?? composerProject}
          initialValues={creationDefaults}
          onCreated={(key) => {
            setGuidedCreateOpen(false);
            updateSearch({ task: key });
          }}
          onOpenChange={setGuidedCreateOpen}
          open={guidedCreateOpen}
          projects={editableProjects}
        />
      ) : null}

      {canViewTasks ? (
        <CommandPalette
          onNewTask={composerProject ? openTaskCreation : undefined}
          onOpenChange={setPaletteOpen}
          open={paletteOpen}
        />
      ) : null}
      <Modal
        className="shortcuts-modal"
        description="Navigate, filter, and triage tasks without leaving the keyboard."
        onOpenChange={setShortcutsOpen}
        open={shortcutsOpen}
        title="Keyboard shortcuts"
      >
        <dl className="shortcuts-list">
          {shortcutRows.map((row) => (
            <div className="shortcut-row" key={row.description}>
              <dt>{row.description}</dt>
              <dd>
                {row.keys.map((keyLabel) => (
                  <kbd key={keyLabel}>{keyLabel}</kbd>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </Modal>
      {features.projects && activeProject ? (
        <ProjectSettingsDialog
          onOpenChange={setSettingsOpen}
          open={settingsOpen}
          project={activeProject}
        />
      ) : null}
    </>
  );
}
