import { useSyncExternalStore } from 'react';

type Notice = { id: number; message: string; undo?: () => Promise<unknown>; pending?: boolean };
let notices: Notice[] = [];
let sequence = 0;
const listeners = new Set<() => void>();
function emit() {
  for (const listener of listeners) listener();
}
function dismiss(id: number) {
  notices = notices.filter((notice) => notice.id !== id);
  emit();
}
export function notify(message: string, undo?: () => Promise<unknown>) {
  const id = ++sequence;
  notices = [...notices, { id, message, ...(undo ? { undo } : {}) }];
  emit();
  setTimeout(() => dismiss(id), 6000);
}
async function undoNotice(notice: Notice) {
  notices = notices.map((item) => (item.id === notice.id ? { ...item, pending: true } : item));
  emit();
  try {
    await notice.undo?.();
    dismiss(notice.id);
  } catch {
    dismiss(notice.id);
    notify('Could not undo. Refresh and try again.');
  }
}
export function Toast() {
  const items = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => notices,
  );
  return (
    <div className="toast-stack" aria-live="polite" aria-relevant="additions text">
      {items.map((notice) => (
        <div className="undo-toast" key={notice.id} role="status">
          <span>{notice.message}</span>
          {notice.undo ? (
            <button type="button" disabled={notice.pending} onClick={() => void undoNotice(notice)}>
              Undo
            </button>
          ) : null}
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => dismiss(notice.id)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
