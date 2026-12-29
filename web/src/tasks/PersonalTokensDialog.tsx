import { useEffect, useState } from 'react';
import { ApiError, type PersonalToken, personalTokens } from '../api/client';
import { Modal } from '../ui/Modal';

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
    ? { read: 'Count only', read_write: 'Count and create' }
    : { read: 'Read only', read_write: 'Read and write' };
  const [data, setData] = useState<Awaited<ReturnType<typeof client.list>>>();
  const [name, setName] = useState('');
  const [scope, setScope] = useState<PersonalToken['scope']>('read');
  const [days, setDays] = useState(90);
  const [secret, setSecret] = useState<{ id: string; token: string }>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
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
  }, [client, noun]);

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
      className="personal-tokens"
      title={api ? 'API keys' : 'MCP tokens'}
      description={
        api
          ? 'Let an app count your unfinished tasks or add tasks to your private Personal project.'
          : 'Connect an AI client using your own Tasks permissions, including your personal tasks.'
      }
      open
      onOpenChange={onOpenChange}
    >
      <div className="stack-form">
        {data ? (
          <details className="form-message">
            <summary>How to connect</summary>
            <p>Use this HTTP header with every request.</p>
            <code>Authorization: Bearer {api ? 'YOUR_KEY' : 'YOUR_TOKEN'}</code>
            {api ? (
              <>
                <p>
                  Count tasks assigned to you. Omit the filter to include future and undated tasks.
                </p>
                <code>GET {data.endpoint}/count?due=through_today</code>
                <p>To add a task, send JSON with a key that can create tasks.</p>
                <code>POST {data.endpoint}</code>
                <code>{'{"title":"Check the calendar","dueDate":"2027-01-15"}'}</code>
              </>
            ) : (
              <>
                <p>Use Streamable HTTP at this endpoint.</p>
                <code>{data.endpoint}</code>
              </>
            )}
            <p>Keep {noun}s private. Revocation takes effect on the next request.</p>
          </details>
        ) : null}
        {data && !data.usable ? (
          <p className="form-message">MCP is unavailable. You can still revoke existing tokens.</p>
        ) : null}
        {error ? (
          <p className="form-message is-error" role="alert">
            {error}
          </p>
        ) : null}
        {secret ? (
          <>
            <label>
              Copy this {noun} now. It is shown only once.
              <textarea
                aria-label={api ? 'New API key' : 'New MCP token'}
                readOnly
                value={secret.token}
                onFocus={(event) => event.currentTarget.select()}
              />
            </label>
            <button
              className="button-primary"
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(secret.token);
                  setCopied(true);
                } catch {
                  setError(`Select and copy the ${noun} manually.`);
                }
              }}
            >
              {copied ? 'Copied' : `Copy ${noun}`}
            </button>
            <button className="button-quiet" type="button" onClick={() => setSecret(undefined)}>
              Hide {noun}
            </button>
          </>
        ) : (
          <form
            className="stack-form"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                setSecret(await client.create(name, scope, days));
                setCopied(false);
                setName('');
              });
            }}
          >
            <label>
              Name
              <input
                required
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label>
              Access
              <select
                value={scope}
                onChange={(event) => setScope(event.target.value as PersonalToken['scope'])}
              >
                <option value="read">{access.read}</option>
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
                onChange={(event) => setDays(Number(event.target.value))}
              />
            </label>
            <button
              className="button-primary"
              type="submit"
              disabled={busy || !data?.usable || !name.trim()}
            >
              Create {noun}
            </button>
          </form>
        )}
      </div>
      {data?.tokens.length ? (
        <div className="member-list">
          {data.tokens.map((token) => (
            <div key={token.id}>
              <span>
                {token.name}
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
            </div>
          ))}
        </div>
      ) : null}
    </Modal>
  );
}
