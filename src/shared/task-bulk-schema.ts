import { z } from 'zod';
import { ISSUE_TYPES } from '../../shared/agile';

// Shared by the HTTP handlers and standalone MCP without loading a deployment profile.
export const bulkTaskSchema = z.object({
  taskKeys: z.array(z.string().trim().min(1).max(80)).min(1).max(100),
  versions: z
    .record(z.string().min(1).max(80), z.number().int().positive().safe())
    .refine((value) => Object.keys(value).length <= 100)
    .optional(),
  action: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('status'),
      status: z.enum(['backlog', 'not_started', 'in_progress', 'blocked', 'done']),
    }),
    z.object({
      kind: z.literal('priority'),
      priority: z.enum(['high', 'medium', 'low']).nullable(),
    }),
    z.object({ kind: z.literal('dueDate'), dueDate: z.iso.date().nullable() }),
    z.object({ kind: z.literal('project'), projectKey: z.string().min(1).max(40) }),
    z.object({ kind: z.literal('sprint'), sprintKey: z.string().trim().min(1).max(80).nullable() }),
    z.object({ kind: z.literal('epic'), epicKey: z.string().trim().min(1).max(80).nullable() }),
    z.object({ kind: z.literal('issueType'), issueType: z.enum(ISSUE_TYPES) }),
    z.object({ kind: z.literal('archive') }),
    z.object({ kind: z.literal('restore') }),
  ]),
});
