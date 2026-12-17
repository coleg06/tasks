import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Users, X } from 'lucide-react';
import { useState } from 'react';
import { request } from '../api/client';
import { keys } from '../api/queries';
import type { Assignee, TaskDetail } from '../api/types';
import { Avatar } from '../ui/fields';

export function TaskParticipants({ task }: { task: TaskDetail }) {
  const client = useQueryClient();
  const path = `/api/tasks/${encodeURIComponent(task.key)}`;
  const [choosing, setChoosing] = useState(false);
  const [selected, setSelected] = useState('');
  const [search, setSearch] = useState('');
  const query = search.trim();
  const people = task.participants ?? [];
  const candidates = useQuery({
    queryKey: ['participant-candidates', task.key, query],
    enabled: task.canEdit && choosing && query.length >= 2,
    queryFn: ({ signal }) =>
      request<{ candidates: (Assignee & { id: number })[] }>(
        `${path}/participant-candidates?q=${encodeURIComponent(query)}`,
        { signal },
      ),
  });
  const change = useMutation({
    mutationFn: ({ id, method }: { id: number; method: 'PUT' | 'DELETE' }) =>
      request<void>(`${path}/participants/${id}`, { method }),
    onSuccess: async () => {
      setSelected('');
      setSearch('');
      setChoosing(false);
      await client.invalidateQueries({ queryKey: keys.task(task.key) });
    },
  });
  if (!task.canEdit && !people.length) return null;
  return (
    <section className="detail-section">
      <h2>
        <Users aria-hidden="true" />
        Participants <span className="count">{people.length}</span>
      </h2>
      {people.map((person) => (
        <div className="task-participant" key={person.id}>
          <Avatar email={person.email} name={person.name} />
          <span>
            {person.name} {person.name !== person.email && <small>{person.email}</small>}{' '}
            {!person.active && '(inactive)'}
          </span>
          {task.canEdit && (
            <button
              type="button"
              className="icon-button"
              aria-label={`Remove ${person.email} from participants`}
              disabled={change.isPending}
              onClick={() => change.mutate({ id: person.id, method: 'DELETE' })}
            >
              <X />
            </button>
          )}
        </div>
      ))}
      {task.canEdit &&
        (choosing ? (
          <>
            <p className="detail-empty">
              Participants can read this task and its history, comment and receive comment
              notifications.
            </p>
            <input
              className="participant-search"
              type="search"
              aria-label="Search workspace members by name or email"
              placeholder="Search name or email (2+ characters)"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setSelected('');
              }}
              disabled={change.isPending}
            />
            <form
              className="task-participant"
              onSubmit={(event) => {
                event.preventDefault();
                if (selected) change.mutate({ id: Number(selected), method: 'PUT' });
              }}
            >
              <select
                aria-label="Participant"
                value={selected}
                onChange={(event) => setSelected(event.target.value)}
                disabled={!candidates.isSuccess || change.isPending}
              >
                <option value="">
                  {query.length >= 2 && candidates.isPending
                    ? 'Loading…'
                    : 'Choose a workspace member'}
                </option>
                {candidates.data?.candidates
                  .filter((c) => !people.some((person) => person.id === c.id))
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.email})
                    </option>
                  ))}
              </select>
              <button
                className="button-primary"
                type="submit"
                disabled={!selected || change.isPending}
              >
                Add
              </button>
              <button
                className="button-secondary"
                type="button"
                onClick={() => {
                  setChoosing(false);
                  setSearch('');
                  setSelected('');
                }}
              >
                Cancel
              </button>
            </form>
            {candidates.data?.candidates.length === 0 && <p>No matching workspace members.</p>}
            {candidates.isError && <p role="alert">Could not load workspace members.</p>}
          </>
        ) : (
          <button type="button" className="button-secondary" onClick={() => setChoosing(true)}>
            Add participant
          </button>
        ))}
      {change.isError && <p role="alert">Could not update participants. Refresh and try again.</p>}
    </section>
  );
}
