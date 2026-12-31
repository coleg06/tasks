import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Link, useMatchRoute } from '@tanstack/react-router';
import {
  ArrowLeft,
  BarChart3,
  BookOpen,
  CalendarDays,
  CalendarRange,
  CheckCircle2,
  ChevronsUpDown,
  CircleDot,
  Download,
  Folder,
  Inbox,
  KeyRound,
  Layers,
  List,
  type ListTodo,
  LockKeyhole,
  LogOut,
  Megaphone,
  MonitorSmartphone,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Plus,
  Settings,
  SlidersHorizontal,
  Star,
  Sun,
  UserRound,
  UserRoundCheck,
  X,
} from 'lucide-react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { releaseLabel } from '../../../shared/release-label';
import { defaultRuntimeFeatures } from '../../../shared/runtime-features';
import { tenantProfile } from '../../../shared/tenant-profile';
import { TASKS_RELEASE_VERSION } from '../../../shared/version';
import { useSavedFilters } from '../api/customization';
import { useBootstrap, useProjects } from '../api/queries';
import { browserDemo } from '../api/transport';
import type { TaskView } from '../api/types';
import { viewLabels } from '../api/types';
import { clearOfflineData } from '../offline/queue';
import { CreateProjectDialog } from '../projects/CreateProjectDialog';
import { nestedProjects, ProjectIcon } from '../projects/ProjectCustomizationFields';
import { mergeSearch, useTasksSearch } from '../router';
import { taskProjectNavigation, taskViewNavigation } from '../search-params';
import { IntegrationsDialog } from '../tasks/IntegrationsDialog';
import { NativeSessionsDialog } from '../tasks/NativeSessionsDialog';
import { PersonalTokensDialog } from '../tasks/PersonalTokensDialog';
import { ProductivityDialog } from '../tasks/ProductivityDialog';
import { TaskPreferencesDialog } from '../tasks/TaskPreferencesDialog';
import { DueReminders } from '../tasks/TaskReminders';
import { Avatar } from '../ui/fields';
import { BrandMark } from './BrandMark';
import { CustomizationSections } from './CustomizationSections';

const viewIcons: Record<TaskView, typeof ListTodo> = {
  inbox: Inbox,
  today: Sun,
  upcoming: CalendarRange,
  open: CircleDot,
  mine: UserRound,
  backlog: Layers,
  completed: CheckCircle2,
  all: List,
};

function readCollapsedPreference(): boolean {
  try {
    return (
      typeof localStorage !== 'undefined' && localStorage.getItem('tasks:sidebar:collapsed') === '1'
    );
  } catch {
    return false;
  }
}

export function Sidebar({
  mobileOpen = false,
  onInstall,
  onQuickAdd,
  onMobileClose,
}: {
  mobileOpen?: boolean;
  onInstall?: (() => void) | undefined;
  onQuickAdd?: (() => void) | undefined;
  onMobileClose?: (() => void) | undefined;
} = {}) {
  const bootstrap = useBootstrap();
  const search = useTasksSearch();
  const matchRoute = useMatchRoute();
  const [createOpen, setCreateOpen] = useState(false);
  const [nativeOpen, setNativeOpen] = useState(false);
  const [tokenDialog, setTokenDialog] = useState<'api' | 'mcp' | null>(null);
  const [productivityOpen, setProductivityOpen] = useState(false);
  const [integrationsOpen, setIntegrationsOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [sidebarScrolling, setSidebarScrolling] = useState(false);
  const [collapsed, setCollapsed] = useState(readCollapsedPreference);
  const signOutForm = useRef<HTMLFormElement>(null);
  const sidebarScrollIdleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const user = bootstrap.data?.user;
  const features = bootstrap.data?.features ?? defaultRuntimeFeatures;
  const displayName =
    `${user?.first_name ?? ''} ${user?.last_name ?? ''}`.trim() || (user?.email ?? null);

  const version = releaseLabel(
    tenantProfile.productName,
    TASKS_RELEASE_VERSION,
    bootstrap.data?.release,
  );

  const canManage = bootstrap.data?.permissions.includes('tasks.manage') ?? false;
  const canViewTasks =
    bootstrap.data?.permissions.some((permission) =>
      ['tasks.view', 'tasks.personal'].includes(permission),
    ) ?? false;
  const canViewEvents =
    features.events && (bootstrap.data?.permissions.includes('events.view') ?? false);
  const canManageTokens =
    canViewTasks && tenantProfile.tasks.apiMode === 'legacy' && !bootstrap.data?.impersonation;
  const canAdminister = canManage && tenantProfile.tasks.userAdministration;
  const hasPreferences = tenantProfile.tasks.accountPreferences && (canViewTasks || canViewEvents);
  const canViewAnalytics =
    features.workflowAnalytics &&
    (bootstrap.data?.permissions.some((permission) =>
      ['events.manage', 'tasks.manage'].includes(permission),
    ) ??
      false);
  const onTasks = Boolean(matchRoute({ to: '/' }));
  const onEvents = Boolean(matchRoute({ to: '/events', fuzzy: true }));
  const showTaskWorkspace = canViewTasks && (canManage || !onEvents);
  const projects = useProjects(showTaskWorkspace && features.projects);

  useEffect(
    () => () => {
      if (sidebarScrollIdleTimer.current) clearTimeout(sidebarScrollIdleTimer.current);
    },
    [],
  );

  const markSidebarScrolling = () => {
    setSidebarScrolling(true);
    if (sidebarScrollIdleTimer.current) clearTimeout(sidebarScrollIdleTimer.current);
    sidebarScrollIdleTimer.current = setTimeout(() => {
      setSidebarScrolling(false);
      sidebarScrollIdleTimer.current = null;
    }, 700);
  };

  const closeMobile = () => onMobileClose?.();
  const toggleCollapsed = () => {
    setCollapsed((current) => {
      const next = !current;
      try {
        localStorage.setItem('tasks:sidebar:collapsed', next ? '1' : '0');
      } catch {
        /* Ignore storage errors in restricted environments. */
      }
      return next;
    });
  };

  const savedFilters = useSavedFilters();
  const favoriteProjects = projects.data?.filter((project) => project.isFavorite) ?? [];
  const favoriteFilters = savedFilters.data?.filter((filter) => filter.isFavorite) ?? [];
  const isCollapsed = collapsed && !mobileOpen;
  return (
    <aside
      className={`tasks-sidebar${mobileOpen ? ' is-mobile-open' : ''}${isCollapsed ? ' is-collapsed' : ''}`}
    >
      <div
        className={`tasks-sidebar-top${sidebarScrolling ? ' is-scrolling' : ''}`}
        onScroll={markSidebarScrolling}
      >
        <div className="tasks-brand-row">
          <div
            className="tasks-brand"
            title={`${tenantProfile.organizationName} ${tenantProfile.productName}`}
          >
            <BrandMark size="sm" />
            <div className="tasks-brand-text">
              <span>{tenantProfile.organizationName}</span>
              <strong>{tenantProfile.productName}</strong>
            </div>
          </div>
          <button
            aria-expanded={!isCollapsed}
            aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="icon-button sidebar-collapse-button"
            onClick={toggleCollapsed}
            title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            type="button"
          >
            {isCollapsed ? (
              <PanelLeftOpen aria-hidden="true" />
            ) : (
              <PanelLeftClose aria-hidden="true" />
            )}
          </button>
          {onMobileClose ? (
            <button
              aria-label="Close navigation"
              className="icon-button mobile-nav-close"
              onClick={closeMobile}
              type="button"
            >
              <X aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {onQuickAdd ? (
          <button
            className="button-primary sidebar-quick-add"
            onClick={onQuickAdd}
            title="Quick add (q)"
            type="button"
          >
            <Plus aria-hidden="true" />
            <span>Quick add</span>
            <kbd>q</kbd>
          </button>
        ) : null}
        {showTaskWorkspace && (favoriteProjects.length > 0 || favoriteFilters.length > 0) ? (
          <details className="tasks-projects" open>
            <summary className="tasks-projects-heading">Favorites</summary>
            {favoriteProjects.map((p) => (
              <Link
                className={onTasks && search.project === p.key ? 'is-active' : ''}
                key={p.key}
                onClick={closeMobile}
                to="/"
                search={mergeSearch({ project: p.key, filter: undefined, task: undefined })}
              >
                <ProjectIcon project={p} />
                {p.name}
              </Link>
            ))}
            {favoriteFilters.map((f) => (
              <Link
                className={onTasks && search.filter === f.key ? 'is-active' : ''}
                key={f.key}
                onClick={closeMobile}
                to="/"
                search={mergeSearch({
                  view: 'all',
                  project: undefined,
                  filter: f.key,
                  label: undefined,
                  task: undefined,
                })}
              >
                <Star aria-hidden="true" />
                {f.name}
              </Link>
            ))}
          </details>
        ) : null}
        {showTaskWorkspace ? (
          <nav className="tasks-nav" aria-label="Task views">
            {!browserDemo && tenantProfile.tasks.apiMode === 'legacy' ? <DueReminders /> : null}
            {canViewTasks && (
              <Link
                className={onTasks && search.needsMe ? 'is-active' : ''}
                data-view="needs-me"
                onClick={closeMobile}
                search={mergeSearch({ ...taskViewNavigation('mine'), needsMe: 'yes' })}
                title="My active tasks without context, parking lot or hold labels"
                to="/"
              >
                <UserRoundCheck aria-hidden="true" />
                <span className="sidebar-nav-label">Needs Me</span>
              </Link>
            )}
            {(Object.keys(viewLabels) as TaskView[]).map((view) => {
              const Icon = viewIcons[view];
              return (
                <Link
                  activeOptions={{ exact: true, includeSearch: false }}
                  className={onTasks && !search.needsMe && search.view === view ? 'is-active' : ''}
                  data-view={view}
                  key={view}
                  title={
                    view === 'open'
                      ? tenantProfile.tasks.apiMode === 'portable'
                        ? 'All unfinished tasks'
                        : 'In progress and blocked; new tasks are in Backlog'
                      : isCollapsed
                        ? viewLabels[view]
                        : undefined
                  }
                  onClick={closeMobile}
                  search={mergeSearch({
                    ...taskViewNavigation(view),
                    filter: undefined,
                    label: undefined,
                  })}
                  to="/"
                >
                  <Icon aria-hidden="true" />
                  <span className="sidebar-nav-label">{viewLabels[view]}</span>
                </Link>
              );
            })}
          </nav>
        ) : null}

        {canViewEvents ? (
          <section className="tasks-projects tasks-workspaces">
            <div className="tasks-projects-heading">
              <span>Workspaces</span>
            </div>
            {!canViewTasks ? (
              <Link
                activeOptions={{ exact: true }}
                onClick={closeMobile}
                search={{ view: 'mine' }}
                to="/"
              >
                <UserRound aria-hidden="true" /> My Tasks
              </Link>
            ) : null}
            <Link
              activeOptions={{ exact: false }}
              onClick={closeMobile}
              search={{ view: 'open' }}
              to="/events"
            >
              <Megaphone aria-hidden="true" /> Events & promotion
            </Link>
            {canViewAnalytics ? (
              <Link
                activeOptions={{ exact: true }}
                onClick={closeMobile}
                search={{ view: 'open' }}
                to="/analytics"
              >
                <BarChart3 aria-hidden="true" /> Workflow analytics
              </Link>
            ) : null}
          </section>
        ) : null}

        {showTaskWorkspace && features.projects ? (
          <section className="tasks-projects">
            <div className="tasks-projects-heading">
              <span>Projects</span>
              {canManage && tenantProfile.tasks.projectAdministration ? (
                <button
                  aria-label="Create project"
                  onClick={() => {
                    closeMobile();
                    setCreateOpen(true);
                  }}
                  type="button"
                >
                  <Plus />
                </button>
              ) : null}
            </div>

            <Link
              className={onTasks && !search.project ? 'is-active' : ''}
              onClick={closeMobile}
              search={mergeSearch({ project: undefined, task: undefined })}
              to="/"
            >
              <Folder aria-hidden="true" /> All projects
            </Link>

            {nestedProjects(projects.data ?? []).map(({ project, depth }) => (
              <Link
                className={[
                  onTasks && search.project === project.key ? 'is-active' : '',
                  depth > 0 ? 'is-nested' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                style={
                  depth > 0
                    ? ({
                        paddingLeft: `${8 + depth * 14}px`,
                        '--tree-depth': depth,
                      } as CSSProperties)
                    : undefined
                }
                key={project.key}
                onClick={closeMobile}
                search={mergeSearch({
                  ...taskProjectNavigation(project.key, search.view),
                  filter: undefined,
                  label: undefined,
                })}
                title={
                  project.type === 'personal'
                    ? 'Private to you'
                    : `${project.workspace.name} · ${project.visibility}`
                }
                to="/"
              >
                {project.type === 'personal' ? (
                  <LockKeyhole aria-hidden="true" />
                ) : (
                  <ProjectIcon project={project} />
                )}{' '}
                {project.name}
              </Link>
            ))}
          </section>
        ) : null}
        {showTaskWorkspace ? <CustomizationSections /> : null}
      </div>

      {/* One control rather than three stacked blocks. Everything about the
          person, rather than the work, lives behind the account row, and it
          shares the navigation's inset so the avatar lines up with the icons
          above it. */}
      <div className="tasks-account">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger className="account-trigger" disabled={browserDemo}>
            <Avatar email={user?.email} name={displayName} photoUrl={user?.photo_url} />
            <span className="account-identity">
              <strong>{displayName}</strong>
              <small>
                {browserDemo
                  ? 'Demo account'
                  : bootstrap.data?.authMode === 'local'
                    ? 'Local account'
                    : user?.email}
              </small>
            </span>
            {!browserDemo && <ChevronsUpDown aria-hidden="true" />}
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="start"
              className="menu account-menu"
              side="top"
              sideOffset={6}
            >
              {canAdminister ? (
                <DropdownMenu.Item asChild className="menu-item">
                  <Link search={mergeSearch({})} to="/admin">
                    <span className="menu-item-icon">
                      <Settings aria-hidden="true" />
                    </span>
                    <span className="menu-item-label">Administration</span>
                  </Link>
                </DropdownMenu.Item>
              ) : null}
              {canManageTokens ? (
                <DropdownMenu.Item className="menu-item" onSelect={() => setTokenDialog('api')}>
                  <span className="menu-item-icon">
                    <KeyRound aria-hidden="true" />
                  </span>
                  <span className="menu-item-label">API keys</span>
                </DropdownMenu.Item>
              ) : null}
              {canManageTokens && tenantProfile.agent.enabled ? (
                <DropdownMenu.Item className="menu-item" onSelect={() => setTokenDialog('mcp')}>
                  <span className="menu-item-icon">
                    <Plug aria-hidden="true" />
                  </span>
                  <span className="menu-item-label">MCP tokens</span>
                </DropdownMenu.Item>
              ) : null}
              {canManageTokens ? (
                <DropdownMenu.Item className="menu-item" onSelect={() => setNativeOpen(true)}>
                  <span className="menu-item-icon">
                    <MonitorSmartphone aria-hidden="true" />
                  </span>
                  <span className="menu-item-label">App sessions</span>
                </DropdownMenu.Item>
              ) : null}
              {canViewTasks ? (
                <DropdownMenu.Item className="menu-item" onSelect={() => setProductivityOpen(true)}>
                  <span className="menu-item-icon">
                    <BarChart3 aria-hidden="true" />
                  </span>
                  <span className="menu-item-label">Your productivity</span>
                </DropdownMenu.Item>
              ) : null}
              {canViewTasks ? (
                <DropdownMenu.Item className="menu-item" onSelect={() => setIntegrationsOpen(true)}>
                  <span className="menu-item-icon">
                    <CalendarDays aria-hidden="true" />
                  </span>
                  <span className="menu-item-label">Calendar &amp; Webhooks</span>
                </DropdownMenu.Item>
              ) : null}
              {hasPreferences ? (
                <DropdownMenu.Item className="menu-item" onSelect={() => setPreferencesOpen(true)}>
                  <span className="menu-item-icon">
                    <SlidersHorizontal aria-hidden="true" />
                  </span>
                  <span className="menu-item-label">Task preferences</span>
                </DropdownMenu.Item>
              ) : null}
              {tenantProfile.capabilities.portal ? (
                <DropdownMenu.Item asChild className="menu-item">
                  <a href={tenantProfile.links.portal}>
                    <span className="menu-item-icon">
                      <ArrowLeft aria-hidden="true" />
                    </span>
                    <span className="menu-item-label">Back to Portal</span>
                  </a>
                </DropdownMenu.Item>
              ) : null}
              <DropdownMenu.Separator className="menu-separator" />
              {onInstall ? (
                <DropdownMenu.Item className="menu-item" onSelect={onInstall}>
                  <span className="menu-item-icon">
                    <Download aria-hidden="true" />
                  </span>
                  <span className="menu-item-label">Install on Mac</span>
                </DropdownMenu.Item>
              ) : null}
              <DropdownMenu.Item asChild className="menu-item">
                <a href="/docs" target="_blank" rel="noopener noreferrer">
                  <span className="menu-item-icon">
                    <BookOpen aria-hidden="true" />
                  </span>
                  <span className="menu-item-label">Documentation</span>
                </a>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="menu-item"
                onSelect={() => {
                  void clearOfflineData().finally(() => signOutForm.current?.submit());
                }}
              >
                <span className="menu-item-icon">
                  <LogOut aria-hidden="true" />
                </span>
                <span className="menu-item-label">Sign out</span>
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="menu-separator" />
              <DropdownMenu.Label className="account-version" title={version.title}>
                {version.text}
              </DropdownMenu.Label>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        {/* Sign-out stays a browser navigation so the active identity provider
            owns session invalidation rather than the UI imitating it. */}
        <form
          action={tenantProfile.identity.logoutPath}
          className="sr-only"
          method={tenantProfile.identity.logoutMethod}
          ref={signOutForm}
        >
          <button tabIndex={-1} type="submit">
            Sign out
          </button>
        </form>
      </div>

      {features.projects && tenantProfile.tasks.projectAdministration ? (
        <CreateProjectDialog onOpenChange={setCreateOpen} open={createOpen} />
      ) : null}
      {nativeOpen ? <NativeSessionsDialog onOpenChange={setNativeOpen} /> : null}
      {canManageTokens && tokenDialog ? (
        <PersonalTokensDialog
          key={`${user?.email}:${tokenDialog}`}
          kind={tokenDialog}
          onOpenChange={() => setTokenDialog(null)}
        />
      ) : null}
      <ProductivityDialog
        key={user?.email}
        account={user?.email ?? ''}
        open={productivityOpen}
        onOpenChange={setProductivityOpen}
      />
      {integrationsOpen ? <IntegrationsDialog open onOpenChange={setIntegrationsOpen} /> : null}
      <TaskPreferencesDialog
        onOpenChange={setPreferencesOpen}
        open={preferencesOpen}
        showTaskCreation={canViewTasks}
      />
    </aside>
  );
}
