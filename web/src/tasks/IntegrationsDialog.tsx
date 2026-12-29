import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CalendarDays,
  CalendarPlus,
  Copy,
  Info,
  Plus,
  Webhook,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { tenantProfile } from '../../../shared/tenant-profile';
import { request } from '../api/client';
import { Modal } from '../ui/Modal';
import './account-dialogs.css';

type Feed = {
  feed_key: string;
  scope: string;
  include_completed: number;
  revoked_at: string | null;
};
type Hook = {
  webhook_key: string;
  name: string;
  url: string;
  enabled: number;
  last_error: string | null;
  last_status_code: number | null;
};
export function IntegrationsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const available = tenantProfile.tasks.apiMode === 'legacy';
  const [loaded, setLoaded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [feeds, setFeeds] = useState<Feed[]>([]),
    [hooks, setHooks] = useState<Hook[]>([]);
  const [secret, setSecret] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [scope, setScope] = useState('mine'),
    [completed, setCompleted] = useState(false);
  const [name, setName] = useState(''),
    [url, setUrl] = useState('');
  const refresh = useCallback(async () => {
    setError('');
    try {
      const [calendar, outbound] = await Promise.all([
        request<{ feeds: Feed[] }>('/api/account/calendar-feeds'),
        request<{ webhooks: Hook[] }>('/api/account/webhooks'),
      ]);
      setFeeds(calendar.feeds);
      setHooks(outbound.webhooks);
      setLoaded(true);
    } catch {
      setLoaded(false);
      setError('Could not load integrations. Check your connection and try again.');
    }
  }, []);
  // Opening the dialog refreshes account integrations; secrets are cleared on close.
  useEffect(() => {
    if (open && available) void refresh();
    else {
      setLoaded(false);
      setSecret('');
      setError('');
    }
  }, [open, available, refresh]);
  async function mutate(path: string, method: string, body: unknown) {
    setBusy(true);
    setCopied(false);
    setError('');
    try {
      const result = await request<{ url?: string; secret?: string }>(`/api/account/${path}`, {
        method,
        body: JSON.stringify(body),
      });
      if (result.url || result.secret) setSecret(result.url ?? result.secret ?? '');
      else setSecret('');
      if (path === 'webhooks' && method === 'POST') {
        setName('');
        setUrl('');
      }
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      className="account-dialog"
      title="Calendar & Webhooks"
      icon={<CalendarDays />}
      open={open}
      onOpenChange={onOpenChange}
      description={
        available
          ? 'Subscribe to your tasks or send signed updates to a service.'
          : 'View tasks by due date in the built-in calendar.'
      }
    >
      {!available ? (
        <>
          <div className="account-notice" role="status">
            <Info size={18} aria-hidden="true" />
            <p>Calendar subscriptions and outbound webhooks are unavailable on this site.</p>
          </div>
          <a href="/?view=all&viewMode=calendar" className="button-primary account-calendar-link">
            Open task calendar <ArrowRight aria-hidden="true" />
          </a>
        </>
      ) : !loaded && !error ? (
        <p role="status">Loading integrations…</p>
      ) : null}
      {error && (
        <div className="account-notice is-error" role="alert">
          {error}
          {!loaded ? (
            <button className="button-quiet" type="button" onClick={() => void refresh()}>
              Try again
            </button>
          ) : null}
        </div>
      )}
      {secret && (
        <div className="stack-form account-secret">
          <label>
            Copy this now. It is shown only once.
            <textarea
              aria-label="New integration secret"
              readOnly
              value={secret}
              spellCheck={false}
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
          <div className="account-actions">
            <button className="button-quiet" type="button" onClick={() => setSecret('')}>
              Hide
            </button>
            <button
              className="button-primary"
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(secret);
                  setCopied(true);
                } catch {
                  setError('Select and copy the value manually.');
                }
              }}
            >
              <Copy aria-hidden="true" />
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      )}
      {loaded && available ? (
        <>
          <section className="account-section">
            <h3>
              <CalendarPlus size={17} aria-hidden="true" />
              Calendar feeds
            </h3>
            <p>Copy a private link into your calendar app to subscribe.</p>
            <div className="stack-form">
              <label>
                Tasks
                <select value={scope} onChange={(e) => setScope(e.target.value)}>
                  <option value="mine">Assigned to me</option>
                  <option value="all_accessible">All accessible</option>
                </select>
              </label>
              <div className="account-actions">
                <label className="account-checkbox account-hint">
                  <input
                    type="checkbox"
                    checked={completed}
                    onChange={(e) => setCompleted(e.target.checked)}
                  />
                  Include completed
                </label>
                <button
                  className="button-primary"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void mutate('calendar-feeds', 'POST', { scope, includeCompleted: completed })
                  }
                >
                  Generate webcal URL
                </button>
              </div>
            </div>
            <ul className="account-list">
              {feeds.map((feed) => (
                <li key={feed.feed_key}>
                  <span>
                    {feed.scope === 'mine' ? 'Assigned to me' : 'All accessible'}
                    <small>
                      {feed.revoked_at ? 'Revoked' : 'Active'} ·{' '}
                      {feed.include_completed ? 'Includes completed' : 'Unfinished only'}
                    </small>
                  </span>
                  {!feed.revoked_at && (
                    <button
                      className="button-quiet"
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void mutate('calendar-feeds', 'DELETE', { key: feed.feed_key })
                      }
                    >
                      Revoke
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
          <section className="account-section">
            <h3>
              <Webhook size={17} aria-hidden="true" />
              Outbound webhooks
            </h3>
            <p>
              Add up to five public HTTPS destinations. Save each signing secret to verify
              deliveries.
            </p>
            <form
              className="stack-form"
              onSubmit={(e) => {
                e.preventDefault();
                void mutate('webhooks', 'POST', { name, url });
              }}
            >
              <label>
                Name
                <input
                  required
                  maxLength={100}
                  value={name}
                  placeholder="e.g. Project dashboard"
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label>
                HTTPS URL
                <input
                  required
                  type="url"
                  pattern="https://.+"
                  title="Enter a public HTTPS address"
                  maxLength={2048}
                  value={url}
                  placeholder="https://"
                  onChange={(e) => setUrl(e.target.value)}
                />
              </label>
              <div className="account-actions">
                <button
                  className="button-primary"
                  disabled={busy || hooks.length >= 5 || !name.trim() || !url.trim()}
                  type="submit"
                >
                  <Plus aria-hidden="true" />
                  Add webhook
                </button>
              </div>
            </form>
            <ul className="account-list">
              {hooks.map((hook) => (
                <li key={hook.webhook_key}>
                  <span>
                    <strong>{hook.name}</strong>
                    <small>{hook.url}</small>
                    <small>
                      {hook.enabled ? 'Active' : 'Paused'} ·{' '}
                      {hook.last_error ??
                        (hook.last_status_code ? `HTTP ${hook.last_status_code}` : 'No deliveries')}
                    </small>
                  </span>
                  <div className="account-actions">
                    <button
                      className="button-quiet"
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void mutate('webhooks', 'PATCH', {
                          key: hook.webhook_key,
                          enabled: !hook.enabled,
                        })
                      }
                    >
                      {hook.enabled ? 'Disable' : 'Enable'}
                    </button>
                    <button
                      className="button-quiet"
                      type="button"
                      disabled={busy}
                      onClick={() => void mutate('webhooks', 'DELETE', { key: hook.webhook_key })}
                    >
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}
      <a
        className="account-guide"
        href="/docs/integrations"
        target="_blank"
        rel="noopener noreferrer"
      >
        <BookOpen size={16} aria-hidden="true" />
        Integration guide
        <ArrowUpRight size={14} aria-hidden="true" />
      </a>
    </Modal>
  );
}
