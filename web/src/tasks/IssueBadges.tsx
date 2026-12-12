import { Bookmark, Bug, CheckSquare, GitBranch, Zap } from 'lucide-react';
import type { EpicSummary, IssueType, SprintSummary, TaskSummary } from '../api/types';
import { issueTypeLabels, sprintStateLabels } from '../api/types';

export function IssueTypeIcon({
  type = 'task',
  size = 14,
}: {
  type?: IssueType | undefined;
  size?: number;
}) {
  const label = issueTypeLabels[type];
  const className = `issue-type-icon is-${type}`;
  if (type === 'epic') {
    return (
      <span className={className} title={label}>
        <Zap aria-hidden="true" size={size} />
      </span>
    );
  }
  if (type === 'story') {
    return (
      <span className={className} title={label}>
        <Bookmark aria-hidden="true" size={size} />
      </span>
    );
  }
  if (type === 'bug') {
    return (
      <span className={className} title={label}>
        <Bug aria-hidden="true" size={size} />
      </span>
    );
  }
  if (type === 'subtask') {
    return (
      <span className={className} title={label}>
        <GitBranch aria-hidden="true" size={size} />
      </span>
    );
  }
  return (
    <span className={className} title={label}>
      <CheckSquare aria-hidden="true" size={size} />
    </span>
  );
}

export function issueDisplayKey(task: Pick<TaskSummary, 'issueKey' | 'reference'>): string {
  return task.issueKey ?? task.reference;
}

export function IssueKeyChip({ task }: { task: Pick<TaskSummary, 'issueKey' | 'reference'> }) {
  return <span className="issue-key-chip">{issueDisplayKey(task)}</span>;
}

export function StoryPointsBadge({ points }: { points: number | null | undefined }) {
  if (points === null || points === undefined) return null;
  return (
    <span className="story-points-badge" title={`${points} story points`}>
      {points} {points === 1 ? 'pt' : 'pts'}
    </span>
  );
}

export function EpicBadge({ epic }: { epic: EpicSummary | null | undefined }) {
  if (!epic) return null;
  return (
    <span className="epic-pill" title={`Epic: ${epic.title}`}>
      <Zap aria-hidden="true" size={11} />
      <span>{epic.title}</span>
    </span>
  );
}

export function SprintBadge({ sprint }: { sprint: SprintSummary | null | undefined }) {
  if (!sprint) return null;
  return (
    <span
      className={`sprint-pill is-${sprint.state}`}
      title={`${sprint.name} (${sprintStateLabels[sprint.state]})`}
    >
      {sprint.name}
    </span>
  );
}
