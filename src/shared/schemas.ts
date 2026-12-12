import { z } from 'zod';
import {
  ISSUE_PREFIX_PATTERN,
  ISSUE_TYPES,
  PROJECT_DEFAULT_VIEWS,
  STORY_POINTS_MAX,
  STORY_POINTS_MIN,
} from '../../shared/agile';
import { validTimeZone } from '../../shared/local-date';
import { PROJECT_COLORS, PROJECT_ICONS } from '../../shared/project-customization';
import { recurrenceSchema } from '../../shared/recurrence';
import { taskPlanningShape } from '../../shared/task-planning';
import { tenantProfile } from '../../shared/tenant-profile';

export const healthSchema = z.object({
  environment: z.enum(['local', 'dev', 'production']),
  ok: z.literal(true),
  release: z.string().min(1).max(64),
  service: z.literal(tenantProfile.serviceName),
});

export type Health = z.infer<typeof healthSchema>;

export const taskStatusSchema = z.enum([
  'backlog',
  'not_started',
  'in_progress',
  'blocked',
  'done',
]);
export const taskPrioritySchema = z.enum(['high', 'medium', 'low']).nullable();
export const taskEffortSchema = z.enum(['small', 'medium', 'large']).nullable();
export const taskIssueTypeSchema = z.enum(ISSUE_TYPES);
export const taskStoryPointsSchema = z
  .number()
  .int()
  .min(STORY_POINTS_MIN)
  .max(STORY_POINTS_MAX)
  .nullable();
export const projectDefaultViewSchema = z.enum(PROJECT_DEFAULT_VIEWS);
export const projectIssuePrefixSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .refine((value) => ISSUE_PREFIX_PATTERN.test(value), {
    message: 'Use 2 to 10 uppercase letters or digits starting with a letter.',
  });
export const taskCreationModeSchema = z.enum(['guided', 'quick']);

export const taskAlertChannelSchema = z.object({
  email: z.boolean(),
  inApp: z.boolean(),
  push: z.boolean(),
});

export const taskAlertPreferencesSchema = z.object({
  assignments: taskAlertChannelSchema,
  comments: taskAlertChannelSchema,
  mentions: taskAlertChannelSchema,
  deadlines: taskAlertChannelSchema,
});

const taskAlertChannelPatchSchema = taskAlertChannelSchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one channel is required.',
  });

export const taskAlertPreferencesPatchSchema = z
  .object({
    assignments: taskAlertChannelPatchSchema.optional(),
    comments: taskAlertChannelPatchSchema.optional(),
    mentions: taskAlertChannelPatchSchema.optional(),
    deadlines: taskAlertChannelPatchSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one event preference is required.',
  });

export type TaskAlertPreferences = z.infer<typeof taskAlertPreferencesSchema>;

export const emailFrequencySchema = z.enum(['immediate', 'hourly', 'daily', 'weekly', 'off']);
export const emailDeliveryPreferencesSchema = z.object({
  hardLimit: z.number().int().min(0).max(1000),
  period: z.enum(['hour', 'day', 'week']),
  assignments: emailFrequencySchema,
  comments: emailFrequencySchema,
  mentions: emailFrequencySchema,
  deadlines: emailFrequencySchema,
});
export type { EmailDeliveryPreferences, EmailFrequency } from '../../shared/email-delivery';
export const emailDeliverySettingsSchema = z.object({
  perMinute: z.number().int().min(0).max(1000),
});

export const accountPreferencesSchema = z.object({
  timezone: z.string().max(100).refine(validTimeZone, 'Use an IANA timezone').optional(),
  taskCreationMode: taskCreationModeSchema,
  notificationEmails: z
    .object({
      assignments: z.boolean(),
      comments: z.boolean(),
      mentions: z.boolean(),
      deadlines: z.boolean(),
    })
    .optional(),
  notificationAlerts: taskAlertPreferencesSchema.optional(),
  emailDelivery: emailDeliveryPreferencesSchema.optional(),
});

export const taskMutationSchema = z.object({
  ...taskPlanningShape,
  parentTaskKey: z.string().min(1).max(80).nullable().optional(),
  sectionKey: z.string().min(1).max(80).nullable().optional(),
  issueType: taskIssueTypeSchema.optional(),
  storyPoints: taskStoryPointsSchema.optional(),
  sprintKey: z.string().trim().min(1).max(80).nullable().optional(),
  epicKey: z.string().trim().min(1).max(80).nullable().optional(),
  labelIds: z.array(z.number().int().positive()).max(50).optional(),
  labels: z.array(z.string().min(1).max(60)).max(50).optional(),
  mutationKey: z.uuid().optional(),
  recurrence: recurrenceSchema.nullable().optional(),
  title: z.string().trim().min(1).max(240),
  description: z.string().max(10_000),
  status: taskStatusSchema,
  priority: taskPrioritySchema,
  effort: taskEffortSchema,
  assigneeEmail: z.string().email().max(320).nullable(),
  dueDate: z.iso.date().nullable(),
  projectKey: z.string().min(1).max(40),
  taskTypes: z.array(z.string().trim().min(1).max(60)).max(20),
});

export const taskPatchSchema = taskMutationSchema
  .omit({ mutationKey: true })
  .partial()
  .extend({ stopRecurrence: z.boolean().optional() })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one property is required.',
  });

export const projectSettingsPatchSchema = z
  .object({
    color: z.enum(PROJECT_COLORS).nullable().optional(),
    icon: z.enum(PROJECT_ICONS).nullable().optional(),
    parentProjectKey: z.string().min(1).max(40).nullable().optional(),
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(500).optional(),
    visibility: z.enum(['workspace', 'private']).optional(),
    issuePrefix: projectIssuePrefixSchema.nullable().optional(),
    defaultView: projectDefaultViewSchema.optional(),
    sprintsEnabled: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one project setting is required.',
  });

export const sprintCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    goal: z.string().trim().max(2000).default(''),
    startDate: z.iso.date().nullable().optional(),
    endDate: z.iso.date().nullable().optional(),
  })
  .refine((value) => !value.startDate || !value.endDate || value.startDate <= value.endDate, {
    message: 'Sprint end date must be on or after the start date.',
    path: ['endDate'],
  });

export const sprintPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    goal: z.string().trim().max(2000).optional(),
    startDate: z.iso.date().nullable().optional(),
    endDate: z.iso.date().nullable().optional(),
    beforeSprintKey: z.string().trim().min(1).max(80).nullable().optional(),
    afterSprintKey: z.string().trim().min(1).max(80).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one sprint field is required.',
  })
  .refine((value) => !value.startDate || !value.endDate || value.startDate <= value.endDate, {
    message: 'Sprint end date must be on or after the start date.',
    path: ['endDate'],
  });

export const sprintStartSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    goal: z.string().trim().max(2000).optional(),
    startDate: z.iso.date().optional(),
    endDate: z.iso.date().optional(),
  })
  .refine((value) => !value.startDate || !value.endDate || value.startDate <= value.endDate, {
    message: 'Sprint end date must be on or after the start date.',
    path: ['endDate'],
  });

export const sprintCompleteSchema = z
  .object({
    rolloverTarget: z.enum(['backlog', 'sprint']).default('backlog'),
    targetSprintKey: z.string().trim().min(1).max(80).nullable().optional(),
  })
  .refine((value) => value.rolloverTarget !== 'sprint' || Boolean(value.targetSprintKey), {
    message: 'Choose a planned sprint for unfinished work.',
    path: ['targetSprintKey'],
  });

export const taskSummarySchema = z.object({
  ...taskPlanningShape,
  parent: z.object({ key: z.string(), reference: z.string(), title: z.string() }).nullable(),
  section: z.object({ key: z.string(), name: z.string() }).nullable(),
  subtaskCount: z.number(),
  completedSubtaskCount: z.number(),
  manualSortKey: z.string().nullable(),
  backlogRank: z.string().nullable().optional(),
  issueKey: z.string().nullable().optional(),
  issueType: taskIssueTypeSchema.optional(),
  storyPoints: taskStoryPointsSchema.optional(),
  sprint: z
    .object({
      key: z.string(),
      name: z.string(),
      state: z.enum(['planned', 'active', 'completed']),
      startDate: z.string().nullable(),
      endDate: z.string().nullable(),
    })
    .nullable()
    .optional(),
  epic: z
    .object({
      key: z.string(),
      reference: z.string(),
      issueKey: z.string().nullable(),
      title: z.string(),
    })
    .nullable()
    .optional(),
  labels: z
    .array(z.object({ id: z.number(), name: z.string(), color: z.string().nullable() }))
    .default([]),
  key: z.string(),
  title: z.string(),
  description: z.string(),
  status: taskStatusSchema,
  priority: taskPrioritySchema,
  effort: taskEffortSchema,
  dueDate: z.string().nullable(),
  recurrence: recurrenceSchema.nullable().optional(),
  recurrenceCount: z.number().int().nonnegative().optional(),
  completedAt: z.string().nullable(),
  assignee: z.object({ name: z.string(), email: z.string().nullable() }).nullable(),
  taskTypes: z.array(z.string()),
  attachments: z.array(z.unknown()),
  attachmentCount: z.number().int().nonnegative().default(0),
  project: z.object({
    key: z.string(),
    name: z.string(),
    workspace: z.object({ key: z.string(), name: z.string() }),
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number().int().positive(),
});

export type TaskSummary = z.infer<typeof taskSummarySchema>;
