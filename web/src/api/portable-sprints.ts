import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import type { TaskSprintMembership } from '../../../shared/task-domain';
import {
  MAX_SPRINT_MEMBERSHIPS,
  SPRINT_MEMBERSHIP_ROLES,
  type TaskSprint,
} from '../../../shared/task-sprints';
import { tenantProfile } from '../../../shared/tenant-profile';
import { ApiError, request } from './client';
import type { TaskDetail } from './types';

const base = '/api/task-service/v1';
const opaque = (limit: number) =>
  z
    .string()
    .min(1)
    .max(limit)
    .refine((value) => value === value.trim());
const reference = opaque(512);
const sprint = z.object({
  reference,
  key: z.string(),
  name: z.string(),
  status: z.string(),
  goal: z.string().nullable(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  archived: z.boolean(),
  blocksMembershipReplacement: z.boolean().default(false),
});
const page = z.object({
  sprints: z.array(sprint),
  nextCursor: opaque(1024).nullish(),
  total: z.number().int().nonnegative().optional(),
});

function uniqueReferences(rows: readonly { reference: string }[]) {
  return new Set(rows.map((row) => row.reference)).size === rows.length;
}

export async function listPortableSprints(signal: AbortSignal): Promise<TaskSprint[]> {
  const params = new URLSearchParams({ limit: '200' });
  const sprints: TaskSprint[] = [];
  const seen = new Set<string>();
  for (;;) {
    const result = page.parse(await request(`${base}/sprints?${params}`, { signal }));
    sprints.push(...result.sprints);
    const cursor = result.nextCursor;
    if (!cursor) {
      if (
        !uniqueReferences(sprints) ||
        (result.total !== undefined && result.total !== sprints.length)
      ) {
        throw new Error('Incomplete sprint directory');
      }
      return sprints;
    }
    if (seen.has(cursor)) throw new Error('Repeated sprint cursor');
    seen.add(cursor);
    params.set('cursor', cursor);
  }
}

export function usePortableSprintCatalog(enabled = true) {
  return useQuery({
    queryKey: ['sprints', 'portable-catalog'],
    queryFn: ({ signal }) => listPortableSprints(signal),
    enabled: enabled && tenantProfile.tasks.apiMode === 'portable',
    retry: false,
  });
}

// Omission means unloaded or unsupported. Only a complete array, including an
// explicit empty array, can serve as the basis of a replacement PATCH.
const membership = z.object({
  reference,
  key: z.string(),
  name: z.string(),
  role: z.enum(SPRINT_MEMBERSHIP_ROLES).optional(),
  status: z.enum(['active', 'closed']).optional(),
  state: z.enum(['active', 'planned', 'completed']).optional(),
});
const snapshot = z.object({
  task: z.object({
    revision: reference,
    sprints: z.array(membership).refine(uniqueReferences),
  }),
  access: z.object({ canEdit: z.boolean() }),
});
export type SprintSnapshot = z.infer<typeof snapshot>['task'];
export type SprintRole = NonNullable<TaskSprintMembership['role']>;

function taskPath(taskKey: string) {
  return `${base}/tasks/${encodeURIComponent(taskKey)}`;
}

export function sprintMemberships(detail: TaskDetail) {
  return snapshot.parse({
    task: { revision: detail.revision, sprints: detail.portableMemberships },
    access: { canEdit: detail.canEdit },
  });
}

export function editableSprint(sprint: TaskSprint, row?: SprintSnapshot['sprints'][number]) {
  return (
    !sprint.archived &&
    ['active', 'planned'].includes(sprint.status) &&
    row?.status !== 'closed' &&
    row?.state !== 'completed'
  );
}

export async function changeSprintMembership(
  taskKey: string,
  observed: SprintSnapshot,
  target: TaskSprint,
  role: SprintRole | null,
  directory: ReadonlyMap<string, TaskSprint>,
) {
  const current = observed.sprints.find((row) => row.reference === target.reference);
  if (
    observed.sprints.some((row) => directory.get(row.reference)?.blocksMembershipReplacement) ||
    !editableSprint(target, current) ||
    (!current && role === null) ||
    observed.sprints.length > MAX_SPRINT_MEMBERSHIPS
  ) {
    throw new Error('Sprint membership cannot be changed');
  }

  const sprints = observed.sprints.flatMap((row) => {
    if (row.reference === target.reference) return role ? [{ reference: row.reference, role }] : [];
    return [{ reference: row.reference, role: row.role }];
  });
  if (!current && role) sprints.push({ reference: target.reference, role });
  if (sprints.length > MAX_SPRINT_MEMBERSHIPS) throw new Error('Too many sprint memberships');

  const result = await request<{ value: unknown }>(taskPath(taskKey), {
    method: 'PATCH',
    headers: { 'Idempotency-Key': crypto.randomUUID(), 'X-Task-Revision': observed.revision },
    body: JSON.stringify({ sprints }),
  });
  const saved = snapshot.safeParse(result.value);
  if (
    !saved.success ||
    saved.data.task.sprints.length !== sprints.length ||
    !sprints.every((expected) =>
      saved.data.task.sprints.some(
        (row) => row.reference === expected.reference && row.role === expected.role,
      ),
    )
  ) {
    throw new ApiError(
      502,
      'sprint_verification_failed',
      'Could not verify the saved sprint memberships.',
    );
  }
}
