import { MonitorSmartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { type NativeSession, nativeSessions } from '../api/client';
import { Modal } from '../ui/Modal';
import './account-dialogs.css';

export function NativeSessionsDialog({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const [sessions, setSessions] = useState<NativeSession[]>();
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
      setSessions((current) => current?.filter((session) => session.id !== id));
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
      icon={<MonitorSmartphone />}
      className="account-dialog"
      description="Revoke access for a lost device or an unused app. Your browser stays signed in."
      onOpenChange={onOpenChange}
    >
      {error ? (
        <p className="account-notice is-error" role="alert">
          {error}
        </p>
      ) : null}
      {!error && !sessions?.length ? (
        <p className="account-notice" role="status">
          {sessions ? 'No active app sessions.' : 'Loading app sessions…'}
        </p>
      ) : null}
      <ul className="account-list">
        {sessions?.map((session) => (
          <li key={session.id}>
            <span>
              Signed in {new Date(session.created_at * 1000).toLocaleString()}
              <small>Expires {new Date(session.expires_at * 1000).toLocaleString()}</small>
            </span>
            <button
              className="button-quiet"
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
