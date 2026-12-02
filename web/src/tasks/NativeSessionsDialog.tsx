import { useEffect, useState } from 'react';
import { type NativeSession, nativeSessions } from '../api/client';
import { Modal } from '../ui/Modal';

export function NativeSessionsDialog({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const [sessions, setSessions] = useState<NativeSession[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void nativeSessions.list().then(
      (data) => {
        if (active) setSessions(data.sessions);
      },
      () => {
        if (active) setError('Could not load app sessions.');
      },
    );
    return () => {
      active = false;
    };
  }, []);
  async function revoke(id: string) {
    setBusy(true);
    setError('');
    try {
      await nativeSessions.revoke(id);
      setSessions((current) => current.filter((session) => session.id !== id));
    } catch {
      setError('Could not revoke this session. Please try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      title="App sessions"
      description="Revoke access for a lost device or an app you no longer use."
      onOpenChange={onOpenChange}
    >
      <p>
        Each sign-in creates a separate session. Use its sign-in time to identify it. Revocation
        applies to the next request and leaves your browser signed in.
      </p>
      {error ? <p role="alert">{error}</p> : null}
      {sessions.length === 0 && !error ? <p>No active app sessions.</p> : null}
      <ul>
        {sessions.map((session) => (
          <li key={session.id}>
            Signed in {new Date(session.created_at * 1000).toLocaleString()} — expires{' '}
            {new Date(session.expires_at * 1000).toLocaleString()}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                void revoke(session.id);
              }}
            >
              Revoke
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
