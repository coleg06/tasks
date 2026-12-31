import { BookOpen, LogIn, Menu } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { tenantProfile } from '../../../shared/tenant-profile';
import { ApiError } from '../api/client';
import { embedSessionExpired, isFramed, notifyEmbedSessionExpired } from '../api/embed';
import { useBootstrap, useStopAdminImpersonation } from '../api/queries';
import { browserDemo } from '../api/transport';
import { useRealtimeSync } from '../api/useRealtimeSync';
import { useOfflineSync } from '../offline/useOfflineSync';
import { QuickAddDialog } from '../tasks/QuickAddDialog';
import { BrandMark } from './BrandMark';
import { useDesktopInstall } from './DesktopInstall';
import { LocalSignIn } from './LocalSignIn';
import { Sidebar } from './Sidebar';

export function AppShell({ children }: { children: ReactNode }) {
  const bootstrap = useBootstrap();
  const desktop = useDesktopInstall();
  const [embedExpired, setEmbedExpired] = useState(embedSessionExpired);
  useEffect(() => {
    const ended = () => setEmbedExpired(true);
    window.addEventListener('tasks-embed:session-expired', ended);
    if (embedSessionExpired()) ended();
    return () => window.removeEventListener('tasks-embed:session-expired', ended);
  }, []);
  useEffect(() => {
    if (isFramed() && !bootstrap.isLoading && !bootstrap.data?.user) {
      void notifyEmbedSessionExpired();
    }
  }, [bootstrap.isLoading, bootstrap.data?.user]);
  const offline = useOfflineSync(
    bootstrap.data?.impersonation ? '' : (bootstrap.data?.user?.email ?? ''),
  );
  const stopImpersonation = useStopAdminImpersonation();
  useRealtimeSync(browserDemo ? undefined : bootstrap.data?.user?.id);
  const signedIn = Boolean(bootstrap.data?.user);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const canAdd =
    signedIn &&
    Boolean(
      bootstrap.data?.permissions.some((permission) =>
        ['tasks.view', 'tasks.personal', 'tasks.manage'].includes(permission),
      ),
    );
  useEffect(() => {
    if (!canAdd) return;
    function openQuickAdd(event: KeyboardEvent) {
      const target = event.target;
      if (
        event.key.toLowerCase() !== 'q' ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        event.repeat ||
        event.isComposing ||
        event.defaultPrevented
      )
        return;
      if (
        target instanceof Element &&
        target.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"]',
        )
      )
        return;
      event.preventDefault();
      setQuickAddOpen(true);
    }
    document.addEventListener('keydown', openQuickAdd);
    return () => document.removeEventListener('keydown', openQuickAdd);
  }, [canAdd]);
  useEffect(() => {
    if (!confirmation) return;
    const timer = setTimeout(() => setConfirmation(''), 3500);
    return () => clearTimeout(timer);
  }, [confirmation]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setMobileNavOpen(false);
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);

  if (isFramed() && (embedExpired || (!bootstrap.isLoading && !signedIn))) {
    return (
      <div className="tasks-signin">
        <div>
          <p>Session ended — reloading…</p>
          <a href="/" target="_blank" rel="noopener noreferrer">
            Open in new tab
          </a>
          <a className="account-guide" href="/docs" target="_blank" rel="noopener noreferrer">
            <BookOpen size={16} aria-hidden="true" /> Tasks documentation
          </a>
        </div>
      </div>
    );
  }

  if (bootstrap.isLoading) {
    return <div className="tasks-shell" aria-busy="true" />;
  }

  if (!signedIn) {
    if (bootstrap.error instanceof ApiError) {
      const { code } = bootstrap.error;
      if (code === 'local_signin' || code === 'local_signin_or_signup')
        return <LocalSignIn allowSignup={code === 'local_signin_or_signup'} />;
      if (code === 'local_auth_unavailable')
        return (
          <div className="tasks-signin" role="alert">
            Sign-in is temporarily unavailable.
          </div>
        );
    }
    return (
      <div className="tasks-signin">
        <div>
          <BrandMark size="lg" />
          <span>{tenantProfile.organizationName}</span>
          <strong>{tenantProfile.productName}</strong>
          <p>Sign in with your {tenantProfile.identity.providerLabel} account to continue.</p>
          <a
            className="tasks-login"
            href={`/auth/login?returnTo=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`}
          >
            <LogIn aria-hidden="true" />
            Continue with {tenantProfile.identity.providerLabel}
          </a>
          <a className="account-guide" href="/docs" target="_blank" rel="noopener noreferrer">
            <BookOpen size={16} aria-hidden="true" /> Tasks documentation
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="tasks-shell">
      {mobileNavOpen ? (
        <button
          aria-label="Close navigation"
          className="mobile-nav-backdrop"
          onClick={() => setMobileNavOpen(false)}
          type="button"
        />
      ) : null}
      {desktop.dialog}
      <Sidebar
        onInstall={desktop.onInstall}
        onQuickAdd={
          canAdd
            ? () => {
                setMobileNavOpen(false);
                setQuickAddOpen(true);
              }
            : undefined
        }
        mobileOpen={mobileNavOpen}
        onMobileClose={() => setMobileNavOpen(false)}
      />
      {canAdd && quickAddOpen ? (
        <QuickAddDialog
          onClose={() => setQuickAddOpen(false)}
          onCreated={(key) => setConfirmation(`Task ${key} added`)}
        />
      ) : null}
      {confirmation ? (
        <div className="quick-add-confirmation" role="status">
          {confirmation}
        </div>
      ) : null}
      <main className="tasks-main">
        <div className="mobile-shell-bar">
          <button
            aria-expanded={mobileNavOpen}
            aria-label="Open navigation"
            className="icon-button mobile-nav-trigger"
            onClick={() => setMobileNavOpen(true)}
            type="button"
          >
            <Menu aria-hidden="true" />
          </button>
          <span className="mobile-shell-brand">
            <BrandMark size="sm" />
            <strong>{tenantProfile.productName}</strong>
          </span>
        </div>
        {bootstrap.data?.impersonation ? (
          <div className="impersonation-banner" role="status">
            <span>
              Viewing {tenantProfile.productName} as <strong>{bootstrap.data.user?.email}</strong>
            </span>
            <button
              disabled={stopImpersonation.isPending}
              onClick={() => stopImpersonation.mutate()}
              type="button"
            >
              Return to {bootstrap.data.impersonation.actor.email}
            </button>
          </div>
        ) : null}
        {!offline.online || offline.pending ? (
          <div className="offline-banner" role="status">
            {!offline.online
              ? 'Offline · Saved pages are available'
              : offline.syncing
                ? 'Syncing changes…'
                : 'Changes waiting to sync'}
            {offline.pending ? ` · ${offline.pending} pending` : ''}
            {offline.failed ? (
              <button
                className="button-quiet"
                type="button"
                onClick={() => window.dispatchEvent(new Event('offline-retry'))}
              >
                Retry sync
              </button>
            ) : null}
          </div>
        ) : null}
        {children}
      </main>
    </div>
  );
}
