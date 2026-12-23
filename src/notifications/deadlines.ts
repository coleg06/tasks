import type { Env } from '../env';
import { D1_PROJECT_ACCESS, placementsEnabled } from '../persistence/task-placements';
import { aggregateDigest, emailFrequencyFor, mapEmailBatch } from './delivery';
import {
  eventUrl,
  myTasksUrl,
  type NotificationDetail,
  notificationAccessStatement,
  prepareScheduledEmail,
  taskUrl,
} from './email';

function isoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

function addDays(value: Date, days: number) {
  const next = new Date(value);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function deadlineLabel(days: number) {
  if (days === 0) return 'Due today';
  return days === 1 ? 'Due tomorrow' : `Due in ${days} days`;
}

export type DeadlineDigestItem = NotificationDetail & {
  userId: number;
  days: number;
  entityType?: 'task' | 'event_work_item';
  entityKey?: string;
};

export function groupDeadlineItems(items: DeadlineDigestItem[]) {
  const grouped = new Map<number, DeadlineDigestItem[]>();
  for (const item of items) {
    const userItems = grouped.get(item.userId) ?? [];
    userItems.push(item);
    grouped.set(item.userId, userItems);
  }
  for (const userItems of grouped.values()) {
    userItems.sort(
      (left, right) => left.days - right.days || left.title.localeCompare(right.title),
    );
  }
  return grouped;
}

function digestSummary(items: DeadlineDigestItem[]) {
  const counts = new Map<number, number>();
  for (const item of items) counts.set(item.days, (counts.get(item.days) ?? 0) + 1);
  return [
    counts.get(0) ? `${counts.get(0)} due today` : '',
    counts.get(1) ? `${counts.get(1)} due tomorrow` : '',
    counts.get(3) ? `${counts.get(3)} due in 3 days` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

export async function sendDeadlineNotifications(env: Env, now = new Date()) {
  // Development contains copied staff and task data. Never turn that dataset into real email.
  if (env.ENVIRONMENT !== 'production') {
    return { attempted: 0, matchedItems: 0, skipped: 'non_production' as const };
  }

  const runDate = isoDate(now);
  const dispatch = await env.DB.prepare(`INSERT OR IGNORE INTO email_dispatch_runs (dispatch_key)
    VALUES (?) RETURNING started_at`)
    .bind(`deadlines:${runDate}`)
    .first<{ started_at: number }>();
  if (!dispatch) return { attempted: 0, matchedItems: 0 };
  const today = new Date(`${runDate}T12:00:00Z`);
  const offsets = [0, 1, 3] as const;
  type TaskCandidate = {
    task_key: string;
    title: string;
    assignee_user_id: number;
    project_name: string;
  };
  type WorkItemCandidate = {
    work_item_key: string;
    title: string;
    owner_user_id: number;
    event_key: string;
    event_title: string;
  };
  const lookups = offsets.flatMap((days) => {
    const dueDate = isoDate(addDays(today, days));
    return [
      env.DB.prepare(
        `SELECT t.task_key, t.title, t.assignee_user_id, ${placementsEnabled(env) ? `CASE WHEN ${D1_PROJECT_ACCESS.replace('?', 'u.id')} THEN p.name ELSE 'Shared task' END` : 'p.name'} AS project_name
         FROM tasks t JOIN users u ON u.id = t.assignee_user_id
         JOIN projects p ON p.id = t.project_id
         WHERE t.due_date = ? AND t.status NOT IN ('done') AND t.archived_at IS NULL
           AND p.archived_at IS NULL AND u.status = 'active'`,
      ).bind(dueDate),
      env.DB.prepare(
        `SELECT wi.work_item_key, wi.title, wi.owner_user_id, e.event_key, e.title AS event_title
         FROM event_work_items wi JOIN events e ON e.id = wi.event_id
         JOIN users u ON u.id = wi.owner_user_id
         WHERE substr(wi.due_at, 1, 10) = ? AND wi.status NOT IN ('done','not_needed')
           AND e.archived_at IS NULL AND u.status = 'active'`,
      ).bind(dueDate),
    ].map((statement) => ({ days, statement }));
  });
  const candidates = await env.DB.batch<TaskCandidate | WorkItemCandidate>(
    lookups.map(({ statement }) => statement),
  );
  const items = lookups.flatMap(({ days }, index) => {
    const label = deadlineLabel(days);
    return (candidates[index]?.results ?? []).map((row) =>
      'task_key' in row
        ? {
            userId: row.assignee_user_id,
            entityType: 'task' as const,
            entityKey: row.task_key,
            days,
            label,
            title: row.title,
            context: row.project_name,
            url: taskUrl(env, row.task_key),
          }
        : {
            userId: row.owner_user_id,
            entityType: 'event_work_item' as const,
            entityKey: row.work_item_key,
            days,
            label,
            title: row.title,
            context: row.event_title,
            url: eventUrl(env, row.event_key),
          },
    );
  });

  const authorized: DeadlineDigestItem[] = [];
  // Keep the existing access predicates and candidate order, which governs the recipient cap.
  const accessBatchSize = 50;
  const identifiable = items.filter((item) => item.entityKey);
  for (let start = 0; start < identifiable.length; start += accessBatchSize) {
    const batch = identifiable.slice(start, start + accessBatchSize);
    const access = await env.DB.batch<{ allowed: number }>(
      batch.map((item) =>
        notificationAccessStatement(env, item.userId, item.entityType, item.entityKey),
      ),
    );
    authorized.push(...batch.filter((_, index) => Boolean(access[index]?.results[0]?.allowed)));
  }
  const digests = groupDeadlineItems(authorized);
  const sends = await mapEmailBatch([...digests].slice(0, 50), async ([userId, userItems]) => {
    const frequency = await emailFrequencyFor(env, userId, 'deadline');
    if (frequency === 'off') return undefined;
    if (frequency !== 'immediate') {
      for (const item of userItems.slice(0, 25)) {
        if (!item.entityType || !item.entityKey) continue;
        await aggregateDigest(
          env,
          {
            userId,
            kind: 'deadline',
            entityType: item.entityType,
            entityKey: item.entityKey,
            dedupeKey: `deadline:${userId}:${runDate}:${item.entityKey}`,
            subject: '',
            heading: '',
            message: '',
            url: item.url,
          },
          frequency,
        );
      }
      return undefined;
    }
    const visibleItems = userItems.slice(0, 25);
    const omitted = userItems.length - visibleItems.length;
    const summary = digestSummary(userItems);
    const message = omitted
      ? `${summary}. The first 25 items are shown below; ${omitted} more are waiting in My Tasks.`
      : `${summary}.`;
    return prepareScheduledEmail(
      env,
      {
        userId,
        kind: 'deadline',
        entityType: 'deadline_digest',
        entityKey: runDate,
        dedupeKey: `deadline-digest:${userId}:${runDate}`,
        subject: `Tasks deadline digest: ${userItems.length} upcoming ${userItems.length === 1 ? 'item' : 'items'}`,
        heading: 'Your upcoming Tasks deadlines',
        message,
        details: visibleItems,
        url: myTasksUrl(env),
      },
      'daily',
      dispatch.started_at,
    );
  });
  const admitted = sends.filter((send) => send !== undefined);
  await mapEmailBatch(admitted, (send) => send());
  return { attempted: admitted.length, matchedItems: items.length };
}
