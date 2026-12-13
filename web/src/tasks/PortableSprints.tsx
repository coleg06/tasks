import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  MAX_SPRINT_MEMBERSHIPS,
  SPRINT_MEMBERSHIP_ROLES,
  type TaskSprint,
} from '../../../shared/task-sprints';
import { tenantProfile } from '../../../shared/tenant-profile';
import { ApiError, api } from '../api/client';
import {
  changeSprintMembership,
  editableSprint,
  type SprintRole,
  type SprintSnapshot,
  sprintMemberships,
  usePortableSprintCatalog,
} from '../api/portable-sprints';

import { keys } from '../api/queries';

type Props = { taskKey: string; canEdit: boolean };

export function PortableSprints(props: Props) {
  if (tenantProfile.tasks.apiMode !== 'portable') return null;
  return <SprintEditor key={props.taskKey} {...props} />;
}

function RolePicker({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: SprintRole | undefined;
  disabled: boolean;
  onChange: (role: SprintRole) => void;
}) {
  return (
    <select
      aria-label={label}
      disabled={disabled}
      value={value ?? ''}
      onChange={(event) => onChange(event.target.value as SprintRole)}
    >
      {!value && (
        <option value="" disabled>
          Choose role
        </option>
      )}
      {SPRINT_MEMBERSHIP_ROLES.map((role) => (
        <option key={role} value={role}>
          {role[0]?.toUpperCase()}
          {role.slice(1)}
        </option>
      ))}
    </select>
  );
}

function SprintEditor({ taskKey, canEdit }: Props) {
  const client = useQueryClient();
  const catalog = usePortableSprintCatalog();
  const memberships = useQuery({
    queryKey: keys.task(taskKey),
    queryFn: () => api.task(taskKey),
    refetchOnMount: false,
    select: sprintMemberships,
    retry: false,
  });
  const support = useQuery({
    queryKey: ['portable-capabilities'],
    queryFn: api.portableCapabilities,
    select: (result) => result.capabilities.sprints === true && result.mutations.update === true,
    enabled: canEdit,
    retry: false,
    staleTime: 5 * 60 * 1000,
  });
  const [selection, setSelection] = useState('');
  const [newRole, setNewRole] = useState<SprintRole>('committed');
  const change = useMutation({
    retry: false,
    mutationFn: ({
      observed,
      target,
      role,
    }: {
      observed: SprintSnapshot;
      target: TaskSprint;
      role: SprintRole | null;
    }) => changeSprintMembership(taskKey, observed, target, role, directory),
    onSuccess: () => setSelection(''),
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['task', taskKey] }),
        client.invalidateQueries({ queryKey: ['tasks'] }),
        client.invalidateQueries({ queryKey: ['sprints'] }),
      ]);
    },
  });

  const observed = memberships.data?.task;
  const rows = observed?.sprints ?? [];
  const directory = new Map(catalog.data?.map((sprint) => [sprint.reference, sprint]));
  const available = (catalog.data ?? []).filter(
    (sprint) => editableSprint(sprint) && !rows.some((row) => row.reference === sprint.reference),
  );
  const selected = available.find((sprint) => sprint.reference === selection);
  // Never omit an existing historical row to make a replacement acceptable.
  const locked = rows.some((row) => directory.get(row.reference)?.blocksMembershipReplacement);
  const writable =
    !locked &&
    canEdit &&
    memberships.data?.access.canEdit &&
    observed &&
    memberships.isSuccess &&
    catalog.isSuccess &&
    support.isSuccess &&
    support.data &&
    rows.length <= MAX_SPRINT_MEMBERSHIPS;
  const busy = change.isPending || memberships.isFetching || catalog.isFetching;
  function update(target: TaskSprint, role: SprintRole | null) {
    if (observed && writable && !busy) change.mutate({ observed, target, role });
  }

  return (
    <section className="detail-section stack-form" aria-busy={busy}>
      <h2>Sprints</h2>
      {memberships.isPending && <p>Loading sprint memberships…</p>}
      {memberships.isError && <p role="alert">Sprint memberships are unavailable.</p>}
      {memberships.isSuccess && !rows.length && <p>No sprint memberships.</p>}
      {rows.map((row) => {
        const entry = directory.get(row.reference);
        const status = entry?.archived ? 'Archived' : (entry?.status ?? row.status ?? row.state);
        return (
          <div key={row.reference} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 wrap-anywhere">
              {row.name} ({row.key}){status && ` · ${status}`}
            </span>
            {writable && entry && editableSprint(entry, row) ? (
              <>
                <RolePicker
                  label={`Role in ${row.name}`}
                  value={row.role}
                  disabled={busy}
                  onChange={(role) => update(entry, role)}
                />
                <button
                  type="button"
                  className="button-quiet"
                  disabled={busy}
                  aria-label={`Remove from ${row.name}`}
                  onClick={() => update(entry, null)}
                >
                  Remove
                </button>
              </>
            ) : (
              <span>{row.role && `${row.role} · `}Read only</span>
            )}
          </div>
        );
      })}
      {writable && rows.length < MAX_SPRINT_MEMBERSHIPS && available.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Sprint to add"
            className="min-w-0 max-w-full flex-1"
            disabled={busy}
            value={selected?.reference ?? ''}
            onChange={(event) => setSelection(event.target.value)}
          >
            <option value="">Choose sprint</option>
            {available.map((entry) => (
              <option key={entry.reference} value={entry.reference}>
                {entry.name} ({entry.key}) · {entry.status}
              </option>
            ))}
          </select>
          <RolePicker
            label="New sprint role"
            value={newRole}
            disabled={busy}
            onChange={setNewRole}
          />
          <button
            type="button"
            className="button-primary"
            disabled={busy || !selected}
            onClick={() => selected && update(selected, newRole)}
          >
            Add
          </button>
        </div>
      )}
      {selected && writable && (
        <p>{[selected.startDate, selected.endDate, selected.goal].filter(Boolean).join(' · ')}</p>
      )}
      {canEdit &&
        memberships.isSuccess &&
        (catalog.isError || support.isError || support.data === false) && (
          <p role="status">Sprint editing is unavailable.</p>
        )}
      {canEdit && locked && (
        <p role="status">An existing sprint requires this task’s memberships to stay read only.</p>
      )}
      {canEdit && rows.length >= MAX_SPRINT_MEMBERSHIPS && (
        <p>Membership limit reached. No additional sprints can be added.</p>
      )}
      {change.isPending && <p role="status">Saving sprint memberships…</p>}
      {change.isError && (
        <p role="alert">
          {change.error instanceof ApiError && change.error.status === 409
            ? 'This task changed. Review the latest memberships before trying again.'
            : 'Could not confirm the sprint update. Check the memberships before retrying.'}
        </p>
      )}
    </section>
  );
}
