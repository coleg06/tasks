import { useEffect, useState } from 'react';
import { request } from '../api/client';
import { Modal } from '../ui/Modal';
import './calendar.css';

type Feed = { feed_key: string; scope: string; revoked_at: string | null };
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
  const [feeds, setFeeds] = useState<Feed[]>([]),
    [hooks, setHooks] = useState<Hook[]>([]);
  const [secret, setSecret] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [scope, setScope] = useState('mine'),
    [completed, setCompleted] = useState(false);
  const [name, setName] = useState(''),
    [url, setUrl] = useState('');
  async function load() {
    const [f, h] = await Promise.all([
      request<{ feeds: Feed[] }>('/api/account/calendar-feeds'),
      request<{ webhooks: Hook[] }>('/api/account/webhooks'),
    ]);
    setFeeds(f.feeds);
    setHooks(h.webhooks);
  }
  // Opening the dialog refreshes account integrations; secrets are cleared on close.
  // biome-ignore lint/correctness/useExhaustiveDependencies: load depends only on stable setters.
  useEffect(() => {
    if (open) void load().catch(() => setError('Could not load integrations.'));
    else {
      setSecret('');
      setError('');
    }
  }, [open]);
  async function mutate(path: string, method: string, body: unknown) {
    setBusy(true);
    setError('');
    try {
      const result = await request<{ url?: string; secret?: string }>(`/api/account/${path}`, {
        method,
        body: JSON.stringify(body),
      });
      if (result.url || result.secret) setSecret(result.url ?? result.secret ?? '');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Calendar & Webhooks"
      open={open}
      onOpenChange={onOpenChange}
      description="Subscribe to tasks or send signed task events to your service."
    >
      {error && <p role="alert">{error}</p>}
      {secret && (
        <div>
          <p>Copy this now. It is shown only once.</p>
          <input aria-label="New integration secret" readOnly value={secret} />
          <button
            type="button"
            onClick={() =>
              void navigator.clipboard
                .writeText(secret)
                .catch(() => setError('Select and copy the value manually.'))
            }
          >
            Copy
          </button>
        </div>
      )}
      <h3>Calendar feeds</h3>
      <div className="integrations-form">
        <label>
          Tasks{' '}
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="mine">Assigned to me</option>
            <option value="all_accessible">All accessible</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={completed}
            onChange={(e) => setCompleted(e.target.checked)}
          />{' '}
          Include completed
        </label>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void mutate('calendar-feeds', 'POST', { scope, includeCompleted: completed })
          }
        >
          Generate webcal URL
        </button>
      </div>
      {feeds.map((f) => (
        <div className="integration-row" key={f.feed_key}>
          {f.scope} · {f.revoked_at ? 'Revoked' : 'Active'}{' '}
          {!f.revoked_at && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void mutate('calendar-feeds', 'DELETE', { key: f.feed_key })}
            >
              Revoke
            </button>
          )}
        </div>
      ))}
      <h3>Outbound webhooks</h3>
      <p>
        HTTPS public destinations only. Up to five. Save the signing secret to verify deliveries.
      </p>
      <form
        className="integrations-form"
        onSubmit={(e) => {
          e.preventDefault();
          void mutate('webhooks', 'POST', { name, url });
        }}
      >
        <label>
          Name{' '}
          <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          HTTPS URL{' '}
          <input required type="url" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <button disabled={busy || hooks.length >= 5} type="submit">
          Add webhook
        </button>
      </form>
      {hooks.map((h) => (
        <div className="integration-row" key={h.webhook_key}>
          <strong>{h.name}</strong>
          <p>{h.url}</p>
          <span>{h.last_error ?? h.last_status_code ?? 'No deliveries'}</span>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void mutate('webhooks', 'PATCH', { key: h.webhook_key, enabled: !h.enabled })
            }
          >
            {h.enabled ? 'Disable' : 'Enable'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void mutate('webhooks', 'DELETE', { key: h.webhook_key })}
          >
            Delete
          </button>
        </div>
      ))}
    </Modal>
  );
}
