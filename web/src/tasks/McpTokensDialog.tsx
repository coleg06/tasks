import { useEffect, useState } from 'react';
import { ApiError, type PersonalMcpToken, personalMcpTokens } from '../api/client';
import { Modal } from '../ui/Modal';

export function McpTokensDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [tokens, setTokens] = useState<PersonalMcpToken[]>([]);
  const [usable, setUsable] = useState(false);
  const [endpoint, setEndpoint] = useState('');
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'read_write'>('read');
  const [days, setDays] = useState(90);
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) {
      setSecret('');
      return;
    }
    let active = true;
    setError('');
    void personalMcpTokens.list().then(
      (data) => {
        if (active) {
          setTokens(data.tokens);
          setUsable(data.usable);
          setEndpoint(data.endpoint);
        }
      },
      () => {
        if (active)
          setError('Personal MCP tokens are unavailable. Ask your administrator to enable MCP.');
      },
    );
    return () => {
      active = false;
    };
  }, [open]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
      const data = await personalMcpTokens.list();
      setTokens(data.tokens);
      setUsable(data.usable);
      setEndpoint(data.endpoint);
    } catch (error) {
      setError(
        error instanceof ApiError ? error.message : 'Could not update tokens. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="MCP tokens"
      description="Connect an AI client using your own Tasks permissions."
      open={open}
      onOpenChange={onOpenChange}
    >
      <p>
        Use Streamable HTTP at <code>{endpoint}</code> with an{' '}
        <code>Authorization: Bearer YOUR_TOKEN</code> header. Keep tokens private. Each instance has
        its own tokens.
      </p>
      <p>
        Tokens act as you, including your personal tasks. Read and write access still requires your
        current Tasks permissions. Revocation takes effect on the next request.
      </p>
      {!usable ? (
        <p>
          MCP is disabled or not configured correctly. You can revoke existing tokens; ask your
          administrator to enable issuance.
        </p>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {secret ? (
        <div>
          <p>Copy this token now. It is shown only once.</p>
          <textarea aria-label="New MCP token" readOnly value={secret} />
          <button type="button" onClick={() => setSecret('')}>
            Hide token
          </button>
        </div>
      ) : null}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            const result = await personalMcpTokens.create(name, scope, days);
            setSecret(result.token);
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
            onChange={(event) => setScope(event.target.value as 'read' | 'read_write')}
          >
            <option value="read">Read only</option>
            <option value="read_write">Read and write</option>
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
        <button type="submit" disabled={busy || !usable}>
          Create token
        </button>
      </form>
      <ul>
        {tokens.map((token) => (
          <li key={token.id}>
            {token.name} — {token.scope === 'read' ? 'Read only' : 'Read and write'} —{' '}
            {token.revoked_at
              ? 'Revoked'
              : token.expires_at <= Date.now() / 1000
                ? 'Expired'
                : `Expires ${new Date(token.expires_at * 1000).toLocaleDateString()}`}
            {!token.revoked_at ? (
              <button
                disabled={busy}
                type="button"
                onClick={() => {
                  void run(() => personalMcpTokens.revoke(token.id));
                }}
              >
                Revoke
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </Modal>
  );
}
