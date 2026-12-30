import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Info,
  KeyRound,
  Plug,
  Plus,
  ShieldCheck,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { ApiError, type PersonalToken, personalTokens } from '../api/client';
import { Modal } from '../ui/Modal';
import './account-dialogs.css';

export function PersonalTokensDialog({
  kind,
  onOpenChange,
}: {
  kind: 'api' | 'mcp';
  onOpenChange: (open: boolean) => void;
}) {
  const api = kind === 'api';
  const client = personalTokens[kind];
  const noun = api ? 'key' : 'token';
  const access = api
    ? { read: 'Count only', read_tasks: 'Read tasks', read_write: 'Count and create' }
    : { read: 'Read only', read_write: 'Read and write' };
  const [data, setData] = useState<Awaited<ReturnType<typeof client.list>>>();
  const [name, setName] = useState('');
  const [scope, setScope] = useState<PersonalToken['scope']>('read');
  const [days, setDays] = useState('90');
  const [secret, setSecret] = useState<{ id: string; token: string }>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry a failed load on demand.
  useEffect(() => {
    setError('');
    let active = true;
    void client.list().then(
      (result) => {
        if (active) setData(result);
      },
      () => {
        if (active) setError(`Could not load ${noun}s. Please try again.`);
      },
    );
    return () => {
      active = false;
    };
  }, [client, noun, reload]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
      setData(await client.list());
    } catch (error) {
      setError(
        error instanceof ApiError ? error.message : `Could not update ${noun}s. Please try again.`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      className="account-dialog personal-tokens"
      icon={api ? <KeyRound /> : <Plug />}
      title={api ? 'API keys' : 'MCP tokens'}
      description={
        api
          ? 'Let an app count or list your assignments, or add tasks to your Personal project.'
          : 'Connect an AI client with your Tasks permissions, including access to personal tasks.'
      }
      open
      onOpenChange={onOpenChange}
    >
      {!data && !error ? <p role="status">Loading {noun}s…</p> : null}
      {error ? (
        <div className="account-notice is-error" role="alert">
          {error}
          {!data ? (
            <button className="button-quiet" type="button" onClick={() => setReload((n) => n + 1)}>
              Try again
            </button>
          ) : null}
        </div>
      ) : null}
      {data && !data.usable ? (
        <div className="account-notice" role="status">
          <Info size={18} aria-hidden="true" />
          <div>
            <strong>MCP is unavailable on this site</strong>
            <p>
              Ask your administrator to enable MCP before connecting an AI client.
              {data.tokens.some((token) => !token.revoked_at)
                ? ' You can still revoke existing tokens below.'
                : null}
            </p>
          </div>
        </div>
      ) : null}
      {secret ? (
        <div className="stack-form account-secret">
          <label>
            <strong>Copy this {noun} now. It is shown only once.</strong>
            <textarea
              aria-label={api ? 'New API key' : 'New MCP token'}
              readOnly
              spellCheck={false}
              value={secret.token}
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
          <div className="account-actions">
            <button
              className="button-quiet"
              type="button"
              onClick={() => {
                setSecret(undefined);
                setError('');
              }}
            >
              Hide {noun}
            </button>
            <button
              className="button-primary"
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(secret.token);
                  setCopied(true);
                  setError('');
                } catch {
                  setError(`Select and copy the ${noun} manually.`);
                }
              }}
            >
              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copied ? 'Copied' : `Copy ${noun}`}
            </button>
          </div>
        </div>
      ) : data?.usable ? (
        <form
          className="stack-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || !name.trim()) return;
            void run(async () => {
              setSecret(await client.create(name.trim(), scope, Number(days)));
              setCopied(false);
              setName('');
              setScope('read');
              setDays('90');
            });
          }}
        >
          <label>
            Name
            <input
              required
              maxLength={100}
              autoComplete="off"
              placeholder={api ? 'e.g. Desktop widget' : 'e.g. Desktop assistant'}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className="account-fields">
            <label>
              Access
              <select
                value={scope}
                onChange={(event) => setScope(event.target.value as PersonalToken['scope'])}
              >
                <option value="read">{access.read}</option>
                {api ? <option value="read_tasks">{access.read_tasks}</option> : null}
                <option value="read_write">{access.read_write}</option>
              </select>
            </label>
            <label>
              Expires in days
              <input
                type="number"
                min={1}
                max={365}
                required
                value={days}
                onChange={(event) => setDays(event.target.value)}
              />
            </label>
          </div>
          {api && scope === 'read_tasks' ? (
            <p role="status">
              This key can count and read your unfinished assignments, including titles and
              descriptions from shared projects. It cannot make changes.
            </p>
          ) : null}
          <div className="account-actions">
            <span className="account-hint">
              <ShieldCheck size={16} aria-hidden="true" />
              Shown only once
            </span>
            <button className="button-primary" type="submit" disabled={busy || !name.trim()}>
              <Plus aria-hidden="true" />
              Create {noun}
            </button>
          </div>
        </form>
      ) : null}
      {data?.tokens.length ? (
        <section className="account-section">
          <h3>Your {noun}s</h3>
          <ul className="account-list">
            {data.tokens.map((token) => (
              <li key={token.id}>
                <span>
                  <strong>{token.name}</strong>
                  <small>
                    {access[token.scope]} ·{' '}
                    {token.revoked_at
                      ? 'Revoked'
                      : token.expires_at <= Date.now() / 1000
                        ? 'Expired'
                        : `Expires ${new Date(token.expires_at * 1000).toLocaleDateString()}`}
                  </small>
                </span>
                {!token.revoked_at ? (
                  <button
                    className="button-quiet"
                    disabled={busy}
                    type="button"
                    onClick={() => {
                      void run(async () => {
                        await client.revoke(token.id);
                        if (secret?.id === token.id) setSecret(undefined);
                      });
                    }}
                  >
                    Revoke
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {data?.usable ? (
        <details className="account-section account-setup">
          <summary>
            How to connect <ChevronDown size={16} aria-hidden="true" />
          </summary>
          {api ? (
            <>
              <p>
                Count your unfinished assignments due today or earlier. Remove the filter to include
                future and undated tasks.
              </p>
              <code>GET {data.endpoint}/count?due=through_today</code>
              <p>With Read tasks, list your unfinished assignments in due date order.</p>
              <code>GET {data.endpoint}?limit=50</code>
              <p>With create access, send a JSON body to add a task.</p>
              <code>POST {data.endpoint}</code>
              <code>{'{"title":"Check the calendar","dueDate":"2027-01-15"}'}</code>
            </>
          ) : (
            <>
              <p>Choose Streamable HTTP in your client and enter this server URL.</p>
              <code>{data.endpoint}</code>
            </>
          )}
          <p>Send this header with each request.</p>
          <code>Authorization: Bearer {api ? 'YOUR_KEY' : 'YOUR_TOKEN'}</code>
          <p>Keep {noun}s private. Revocation takes effect on the next request.</p>
        </details>
      ) : null}
      <a
        className="account-guide"
        href={api ? '/docs/api' : '/docs/mcp'}
        target="_blank"
        rel="noopener noreferrer"
      >
        <BookOpen size={16} aria-hidden="true" />
        {api ? 'Personal API guide' : 'MCP setup guide'}
        <ArrowUpRight size={14} aria-hidden="true" />
      </a>
    </Modal>
  );
}
