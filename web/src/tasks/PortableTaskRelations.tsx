import type { TaskDependency } from '../../../shared/task-domain';
import type { TaskDetail } from '../api/types';
import { tagFilter } from './filters';

function dependencyLabel({ kind, direction }: TaskDependency) {
  // Outbound points from the dependent task to its prerequisite.
  if (kind === 'blocks') return direction === 'outbound' ? 'Blocked by' : 'Blocks';
  const label = kind === 'related' ? 'Related' : 'Sub-task';
  return `${label} (${direction})`;
}

export function PortableTaskRelations({
  task,
  onOpen,
  onTag,
}: {
  task: TaskDetail;
  onTag: ((filter: string) => void) | undefined;
  onOpen: ((key: string) => void) | undefined;
}) {
  function taskLink(key: string, text: string) {
    return onOpen ? (
      <button type="button" className="button-quiet" onClick={() => onOpen(key)}>
        {text}
      </button>
    ) : (
      text
    );
  }

  return (
    <>
      {task.tags?.length ? (
        <div>
          <dt>Tags</dt>
          <dd className="flex flex-wrap gap-1">
            {task.tags.map((tag) => (
              <a
                className="label-chip"
                key={tag}
                onClick={(event) => {
                  if (
                    !onTag ||
                    event.button !== 0 ||
                    event.ctrlKey ||
                    event.metaKey ||
                    event.shiftKey ||
                    event.altKey
                  )
                    return;
                  event.preventDefault();
                  onTag(tagFilter(tag));
                }}
                href={`?${new URLSearchParams({ view: 'all', label: tagFilter(tag) })}`}
              >
                {tag}
              </a>
            ))}
          </dd>
        </div>
      ) : null}
      {task.parent ? (
        <div>
          <dt>Parent</dt>
          <dd>{taskLink(task.parent.key, task.parent.reference)}</dd>
        </div>
      ) : null}
      {task.dependencies?.length ? (
        <div>
          <dt>Dependencies</dt>
          <dd>
            {task.dependencies.map((dependency) => (
              <div
                key={`${dependency.kind}:${dependency.direction}:${dependency.task.native}`}
                className="subtask-line"
              >
                {dependencyLabel(dependency)}
                {taskLink(dependency.task.native, dependency.task.display)}
              </div>
            ))}
          </dd>
        </div>
      ) : null}
    </>
  );
}
