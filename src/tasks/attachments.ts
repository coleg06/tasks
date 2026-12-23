import type { Context } from 'hono';
import type { TaskAppEnv } from '../app-env';
import { requireTasksSession } from '../identity/context';
import { auditStatement } from '../persistence/d1-audit';
import { taskAttachmentsAvailable } from '../persistence/d1-task-backend';
import { placementsEnabled, taskProjectAccess } from '../persistence/task-placements';

type AppContext = Context<TaskAppEnv>;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_TYPES = [
  'application/pdf',
  'text/plain',
  'text/csv',
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/zip',
];
export function attachmentFilename(value: string) {
  return (
    value
      .split(/[/\\]/)
      .pop()
      ?.replace(/[^a-zA-Z0-9._ ()-]/g, '_')
      .replace(/^\.+/, '')
      .trim()
      .slice(0, 180) || 'attachment'
  );
}
async function taskAccess(context: AppContext, edit: boolean) {
  const identity = await requireTasksSession(context);
  if (!identity) return null;
  const task =
    await context.env.DB.prepare(`SELECT t.id FROM tasks t JOIN projects p ON p.id=t.project_id
    WHERE t.task_key=? AND t.archived_at IS NULL AND p.archived_at IS NULL
    AND ${taskProjectAccess(placementsEnabled(context.env), edit)}`)
      .bind(context.req.param('taskKey'), identity.user.id)
      .first<{ id: number }>();
  return task ? { taskId: task.id, userId: identity.user.id } : null;
}
function event(context: AppContext, taskId: number, userId: number, action: string, key: string) {
  return context.env.DB.prepare(`INSERT INTO task_events (task_id,actor_user_id,action,changes_json)
    SELECT ?,?,?,? WHERE changes()=1`).bind(
    taskId,
    userId,
    action,
    JSON.stringify({ attachmentKey: key }),
  );
}
export async function uploadTaskAttachment(context: AppContext) {
  const access = await taskAccess(context, true);
  if (!access) return context.json({ error: 'not_found' }, 404);
  if (!(await taskAttachmentsAvailable(context.env.DB))) {
    return context.json(
      {
        error: 'attachments_migration_required',
        message: 'Attachments are unavailable until the database upgrade completes.',
      },
      503,
    );
  }
  const store = context.env.EVENT_ASSETS;
  if (!store) return context.json({ error: 'storage_not_configured' }, 503);
  // Bound the stream itself: Content-Length is optional and cannot be trusted.
  const reader = context.req.raw.body?.getReader();
  if (!reader) return context.json({ error: 'attachment_required' }, 400);
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_ATTACHMENT_BYTES + 65536) {
      await reader.cancel();
      return context.json({ error: 'attachment_too_large' }, 413);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  let bytes: ArrayBuffer;
  let name = context.req.header('X-Filename') || 'attachment';
  let type = (context.req.header('Content-Type') || '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (type === 'multipart/form-data') {
    try {
      const form = await new Response(body, {
        headers: { 'Content-Type': context.req.header('Content-Type') ?? '' },
      }).formData();
      const file = form.get('file');
      if (!file || typeof file === 'string')
        return context.json({ error: 'attachment_required' }, 400);
      bytes = await file.arrayBuffer();
      name = file.name;
      type = file.type.toLowerCase();
    } catch {
      return context.json({ error: 'invalid_attachment' }, 400);
    }
  } else {
    bytes = body.buffer;
  }
  if (!bytes.byteLength || bytes.byteLength > MAX_ATTACHMENT_BYTES)
    return context.json({ error: 'attachment_too_large' }, 413);
  if (!ATTACHMENT_TYPES.includes(type))
    return context.json({ error: 'unsafe_attachment_type' }, 415);
  const key = crypto.randomUUID();
  const storageKey = `task-attachments/${key}`;
  const filename = attachmentFilename(name);
  const checksum = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  await store.put(storageKey, bytes, { httpMetadata: { contentType: type } });
  let inserted = false;
  try {
    const results = await context.env.DB.batch([
      context.env.DB.prepare(`INSERT INTO task_attachments
        (attachment_key,task_id,uploaded_by_user_id,original_filename,content_type,size_bytes,checksum_sha256,storage_key)
        SELECT ?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM task_attachments WHERE task_id=? AND deleted_at IS NULL)<25
        AND EXISTS (SELECT 1 FROM tasks t JOIN projects p ON p.id=t.project_id
          WHERE t.id=? AND t.archived_at IS NULL AND p.archived_at IS NULL AND ${taskProjectAccess(placementsEnabled(context.env), true)})`).bind(
        key,
        access.taskId,
        access.userId,
        filename,
        type,
        bytes.byteLength,
        checksum,
        storageKey,
        access.taskId,
        access.taskId,
        access.userId,
      ),
      event(context, access.taskId, access.userId, 'attachment_uploaded', key),
      auditStatement(
        context,
        access.userId,
        'task',
        context.req.param('taskKey') ?? '',
        'attachment_uploaded',
        { attachmentKey: key },
        undefined,
        true,
      ),
    ]);
    inserted = results[0]?.meta.changes === 1;
  } finally {
    if (!inserted) await store.delete(storageKey).catch(() => undefined);
  }
  if (!inserted) return context.json({ error: 'attachment_limit' }, 409);
  return context.json(
    {
      attachment: {
        key,
        filename,
        contentType: type,
        sizeBytes: bytes.byteLength,
        checksumSha256: checksum,
      },
    },
    201,
  );
}
async function findAttachment(context: AppContext, taskId: number) {
  return context.env.DB.prepare(
    `SELECT * FROM task_attachments WHERE task_id=? AND attachment_key=? AND deleted_at IS NULL`,
  )
    .bind(taskId, context.req.param('attachmentKey'))
    .first<{
      attachment_key: string;
      original_filename: string;
      content_type: string;
      storage_key: string;
    }>();
}
export async function downloadTaskAttachment(context: AppContext) {
  const access = await taskAccess(context, false);
  if (!access) return context.json({ error: 'not_found' }, 404);
  if (!(await taskAttachmentsAvailable(context.env.DB))) {
    return context.json(
      {
        error: 'attachments_migration_required',
        message: 'Attachments are unavailable until the database upgrade completes.',
      },
      503,
    );
  }
  if (!context.env.EVENT_ASSETS) return context.json({ error: 'storage_not_configured' }, 503);
  const row = await findAttachment(context, access.taskId);
  if (!row) return context.json({ error: 'not_found' }, 404);
  const object = await context.env.EVENT_ASSETS.get(row.storage_key);
  if (!object) return context.json({ error: 'not_found' }, 404);
  return new Response(object.body, {
    headers: {
      'Content-Type': ATTACHMENT_TYPES.includes(row.content_type)
        ? row.content_type
        : 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${attachmentFilename(row.original_filename)}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "sandbox; default-src 'none'",
    },
  });
}
export async function deleteTaskAttachment(context: AppContext) {
  const access = await taskAccess(context, true);
  if (!access) return context.json({ error: 'not_found' }, 404);
  if (!(await taskAttachmentsAvailable(context.env.DB))) {
    return context.json(
      {
        error: 'attachments_migration_required',
        message: 'Attachments are unavailable until the database upgrade completes.',
      },
      503,
    );
  }
  if (!context.env.EVENT_ASSETS) return context.json({ error: 'storage_not_configured' }, 503);
  const row = await findAttachment(context, access.taskId);
  if (!row) return context.json({ error: 'not_found' }, 404);
  const deleted = await context.env.DB.batch([
    context.env.DB.prepare(
      `UPDATE task_attachments SET deleted_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE attachment_key=? AND deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM tasks t JOIN projects p ON p.id=t.project_id
        WHERE t.id=task_attachments.task_id AND t.archived_at IS NULL AND p.archived_at IS NULL AND ${taskProjectAccess(placementsEnabled(context.env), true)})`,
    ).bind(row.attachment_key, access.userId),
    event(context, access.taskId, access.userId, 'attachment_deleted', row.attachment_key),
    auditStatement(
      context,
      access.userId,
      'task',
      context.req.param('taskKey') ?? '',
      'attachment_deleted',
      { attachmentKey: row.attachment_key },
      undefined,
      true,
    ),
  ]);
  if (!deleted[0]?.meta.changes) return context.json({ error: 'not_found' }, 404);
  await context.env.EVENT_ASSETS.delete(row.storage_key).catch(() => undefined);
  return context.body(null, 204);
}
