import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { tenantProfile } from '../../../shared/tenant-profile';
import { api } from '../api/client';
import { type Handoff, handoffUser, readHandoff, submitHandoff } from '../api/portable-handoff';
import { keys, useBootstrap } from '../api/queries';
import { notify } from '../ui/Toast';

type Props = { taskKey: string; canEdit: boolean; canComment: boolean };

export function PortableHandoff({ taskKey, canEdit, canComment }: Props) {
  if (
    tenantProfile.tasks.apiMode !== 'portable' ||
    !tenantProfile.agent.enabled ||
    !canEdit ||
    !canComment ||
    !globalThis.crypto?.subtle
  )
    return null;
  return <SignedInHandoff key={taskKey} taskKey={taskKey} />;
}

function SignedInHandoff({ taskKey }: { taskKey: string }) {
  const bootstrap = useBootstrap();
  const email = bootstrap.isSuccess ? handoffUser(bootstrap.data) : null;
  return email ? <HandoffEditor key={email} taskKey={taskKey} email={email} /> : null;
}

function HandoffEditor({ taskKey, email }: { taskKey: string; email: string }) {
  const client = useQueryClient();
  const noteId = useId();
  const detail = useQuery({
    queryKey: keys.task(taskKey),
    queryFn: () => api.task(taskKey),
    refetchOnMount: false,
  });
  const support = useQuery({
    queryKey: ['portable-capabilities'],
    queryFn: api.portableCapabilities,
    retry: false,
    staleTime: 5 * 60 * 1000,
  });
  const enabled =
    detail.isSuccess &&
    detail.data.canEdit &&
    detail.data.canComment &&
    detail.data.assignee?.email?.toLowerCase() === email &&
    support.isSuccess &&
    support.data.mutations?.update === true &&
    support.data.mutations.comment === true;
  const snapshot = useQuery({
    queryKey: [...keys.task(taskKey), 'handoff', email],
    queryFn: ({ signal }) => readHandoff(taskKey, email, signal),
    enabled,
    retry: false,
  });
  const [draft, setDraft] = useState<{ version: string; note: string } | null>(null);
  const [posted, setPosted] = useState(false);
  const change = useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: ({ observed, note }: { observed: Handoff; note: string }) =>
      submitHandoff(observed, note, () => {
        setPosted(true);
        setDraft(null);
      }),
    onSuccess: () => {
      setDraft(null);
      notify(`Resolution posted. Assigned to ${tenantProfile.agent.name}.`);
    },
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: keys.task(taskKey) }),
        client.invalidateQueries({ queryKey: ['tasks'] }),
      ]);
    },
  });

  const current = snapshot.data;
  const busy = change.isPending || snapshot.isFetching || detail.isFetching;
  const available =
    enabled &&
    snapshot.isSuccess &&
    current &&
    current.native === detail.data?.key &&
    current.revision === detail.data.revision &&
    current.status === detail.data.status;
  if (change.isError && posted && (!available || !current?.saved)) {
    return (
      <p role="alert">
        Resolution posted. Check the latest comments and assignee before making any further changes.
      </p>
    );
  }
  if (!available || !current) {
    return change.isError ? (
      <p role="alert">
        Handoff could not be confirmed. Check the comments and assignee before retrying.
      </p>
    ) : null;
  }

  const stale = draft && draft.version !== current.version;
  const note = draft?.note ?? '';
  const name = tenantProfile.agent.name;
  const disabled = busy || change.isSuccess || (!current.saved && (!note.trim() || !!stale));
  return (
    <section className="detail-section">
      <h2>Hand back to {name}</h2>
      <form
        className="comment-form"
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          if (!disabled) change.mutate({ observed: current, note });
        }}
      >
        {current.saved ? (
          <>
            <p role="status">Resolution posted. Assigning will not post another comment.</p>
            <p className="wrap-anywhere">{current.saved.body}</p>
          </>
        ) : (
          <>
            <label htmlFor={noteId}>Resolution comment</label>
            <textarea
              id={noteId}
              rows={3}
              required
              maxLength={20000}
              disabled={busy}
              value={note}
              onChange={(event) =>
                setDraft({ version: draft?.version ?? current.version, note: event.target.value })
              }
            />
            {stale && (
              <div role="alert">
                This task changed. Review the latest details before posting.
                <button
                  type="button"
                  className="button-quiet"
                  disabled={busy}
                  onClick={() => setDraft({ version: current.version, note })}
                >
                  Use latest task
                </button>
              </div>
            )}
          </>
        )}
        {change.isError && (
          <p role="alert">
            {current.saved
              ? 'Reassignment could not be confirmed. Review the task before retrying.'
              : 'Handoff could not be confirmed. Check comments before trying again.'}
          </p>
        )}
        <span className="comment-form-hint">Task status stays unchanged.</span>
        <button type="submit" className="button-primary" disabled={disabled}>
          {change.isPending
            ? 'Handing back…'
            : current.saved
              ? `Assign to ${name}`
              : `Post comment and assign to ${name}`}
        </button>
      </form>
    </section>
  );
}
