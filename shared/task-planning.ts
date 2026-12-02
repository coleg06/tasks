import { z } from 'zod';
import { validTimeZone } from './time-zone';

/** Calendar wall time, deliberately not an instant or a UTC offset. */
export const taskPlanningShape = {
  dueTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .optional(),
  dueTimezone: z
    .string()
    .min(1)
    .max(100)
    .refine(validTimeZone, 'Use an IANA timezone.')
    .nullable()
    .optional(),
  durationMinutes: z.number().int().min(1).max(525600).nullable().optional(),
  deadlineDate: z.iso.date().nullable().optional(),
};

export type TaskPlanning = {
  dueDate: string | null;
  dueTime: string | null;
  dueTimezone: string | null;
  durationMinutes: number | null;
  deadlineDate: string | null;
};

/** Omission preserves values. Legacy clearing a date also clears its time and zone. */
export function mergeTaskPlanning(
  current: TaskPlanning,
  patch: Partial<TaskPlanning>,
): TaskPlanning {
  const next = { ...current, ...patch };
  if (next.dueDate === null || patch.dueTime === null) {
    if (patch.dueTime === undefined) next.dueTime = null;
    if (patch.dueTimezone === undefined) next.dueTimezone = null;
  }
  return next;
}

export function validTaskPlanning(value: TaskPlanning): boolean {
  return (
    (!value.dueTime && !value.dueTimezone) ||
    Boolean(value.dueDate && value.dueTime && value.dueTimezone)
  );
}
