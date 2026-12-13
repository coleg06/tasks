/** Portable directory entries use native references, independent of their display keys. */
export type TaskSprint = {
  readonly reference: string;
  readonly key: string;
  readonly name: string;
  readonly goal: string | null;
  readonly status: string;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly archived: boolean;
  /** The backend rejects replacement of any membership set containing this entry. */
  readonly blocksMembershipReplacement?: boolean;
};

export const SPRINT_MEMBERSHIP_ROLES = ['committed', 'carryover', 'stretch'] as const;
export const MAX_SPRINT_MEMBERSHIPS = 32;
