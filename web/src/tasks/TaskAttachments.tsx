import { useQueryClient } from '@tanstack/react-query';
import { Paperclip, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { deleteAttachment, uploadAttachment } from '../api/client';
import type { TaskAttachment } from '../api/types';

export function TaskAttachments({
  taskKey,
  attachments,
  canEdit,
}: {
  taskKey: string;
  attachments: TaskAttachment[];
  canEdit: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function mutate(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
      await Promise.all([
        client.invalidateQueries({ queryKey: ['tasks'] }),
        client.invalidateQueries({ queryKey: ['task', taskKey] }),
      ]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Attachment request failed.');
    } finally {
      setBusy(false);
    }
  }
  function upload(files: FileList | null) {
    const file = files?.[0];
    if (file && canEdit) void mutate(() => uploadAttachment(taskKey, file));
  }
  return (
    <section className="detail-section task-attachments" aria-busy={busy}>
      <h2>
        <Paperclip aria-hidden="true" /> Attachments{' '}
        <span className="count">{attachments.length}</span>
      </h2>
      {attachments.map((file) => (
        <div className="attachment-row" key={file.key}>
          <a
            href={`/api/tasks/${encodeURIComponent(taskKey)}/attachments/${encodeURIComponent(file.key)}/download`}
          >
            {file.filename}
          </a>
          <small>
            {file.contentType} · {(file.sizeBytes / 1024).toFixed(1)} KB
          </small>
          {canEdit && (
            <button
              className="icon-button"
              type="button"
              disabled={busy}
              aria-label={`Delete ${file.filename}`}
              onClick={() => void mutate(() => deleteAttachment(taskKey, file.key))}
            >
              <Trash2 aria-hidden="true" size={16} />
            </button>
          )}
        </div>
      ))}
      {canEdit && (
        <section
          aria-label="Upload attachments"
          className="attachment-dropzone"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            upload(event.dataTransfer.files);
          }}
        >
          <input
            ref={input}
            type="file"
            aria-label="Choose attachment"
            hidden
            disabled={busy}
            accept=".pdf,.txt,.csv,.png,.jpg,.jpeg,.webp,.zip"
            onChange={(event) => {
              upload(event.target.files);
              event.target.value = '';
            }}
          />
          <button
            className="button-quiet"
            type="button"
            disabled={busy || attachments.length >= 25}
            onClick={() => input.current?.click()}
          >
            <Upload aria-hidden="true" size={16} /> Add file
          </button>
          <p>Drop a file here. PDF, text, CSV, images or ZIP; up to 10 MiB. Maximum 25 files.</p>
        </section>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
