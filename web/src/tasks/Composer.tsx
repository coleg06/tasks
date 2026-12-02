import {
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useCreateTask } from '../api/queries';
import { parseComposerInput } from './composer-input';
import { useTaskCalendar } from './useTaskCalendar';

export function Composer({
  assignees,
  onClose,
  onCreated,
  projectKey,
}: {
  assignees: { email: string; name: string }[];
  onClose: () => void;
  onCreated: (key: string) => void;
  projectKey: string;
}) {
  const [value, setValue] = useState('');
  const [mutationKey, setMutationKey] = useState(() => crypto.randomUUID());
  const input = useRef<HTMLInputElement>(null);
  const createTask = useCreateTask();

  useEffect(() => {
    input.current?.focus();
  }, []);

  const { timezone } = useTaskCalendar();
  const parsed = parseComposerInput(value, assignees, timezone);

  function submit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (!parsed.title || createTask.isPending) return;
    createTask.mutate(
      {
        title: parsed.title,
        mutationKey,
        projectKey,
        priority: parsed.priority,
        dueDate: parsed.dueDate,
        assigneeEmail: parsed.assigneeEmail,
      },
      {
        onSuccess: (task) => {
          setValue('');
          setMutationKey(crypto.randomUUID());
          if (task) onCreated(task.key);
        },
      },
    );
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  }

  function onBlur(event: FocusEvent<HTMLFormElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    if (!value.trim() && !createTask.isPending) onClose();
  }

  const chips = [
    parsed.priority ? `!${parsed.priority}` : null,
    parsed.dueDate,
    parsed.assigneeEmail,
  ].filter(Boolean) as string[];

  return (
    <form className="task-composer" onBlur={onBlur} onSubmit={submit}>
      <input
        aria-label="New task title"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Task name — try !p1, >fri, @name"
        ref={input}
        value={value}
      />
      {chips.length ? (
        <span className="task-composer-chips">
          {chips.map((chip) => (
            <span className="chip" key={chip}>
              {chip}
            </span>
          ))}
        </span>
      ) : null}
      <div className="task-composer-actions">
        <button className="button-quiet" onClick={onClose} type="button">
          Cancel
        </button>
        <button
          className="button-primary"
          disabled={!parsed.title || createTask.isPending}
          type="submit"
        >
          {createTask.isPending ? 'Adding…' : 'Add'}
        </button>
      </div>
    </form>
  );
}
