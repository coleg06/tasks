import { resolveRuntimeFeatures } from '../../shared/runtime-features';
import type { Env } from '../env';
import type { D1TaskRow } from './d1-task-backend';

export function placementsEnabled(env: Pick<Env, 'FEATURE_MODULES'>) {
  return resolveRuntimeFeatures(env.FEATURE_MODULES).placements === true;
}
/** Kept byte-for-byte equivalent to the authorization clause used by the legacy handlers. */
export const D1_PROJECT_ACCESS = `EXISTS (
  SELECT 1 FROM workspace_members access_wm
  WHERE access_wm.workspace_id = p.workspace_id AND access_wm.user_id = ?
    AND (
      (p.project_type = 'personal' AND p.personal_owner_user_id = access_wm.user_id)
      OR (p.project_type = 'shared' AND (
        EXISTS (
          SELECT 1 FROM effective_user_permissions shared_view_up
          WHERE shared_view_up.user_id = access_wm.user_id
            AND shared_view_up.permission_key IN ('tasks.view', 'platform.admin')
        ) AND (
          p.visibility = 'workspace'
          OR access_wm.role IN ('owner', 'admin')
          OR EXISTS (
            SELECT 1 FROM effective_user_permissions access_up
            WHERE access_up.user_id = access_wm.user_id
              AND access_up.permission_key = 'tasks.manage'
          )
          OR EXISTS (
            SELECT 1 FROM project_members access_pm
            WHERE access_pm.project_id = p.id AND access_pm.user_id = access_wm.user_id
          )
        )
      ))
    )
)`;

/** Kept byte-for-byte equivalent to the edit clause used by the legacy handlers. */
export const D1_PROJECT_EDIT_ACCESS = `EXISTS (
  SELECT 1 FROM workspace_members edit_wm
  LEFT JOIN project_members edit_pm
    ON edit_pm.project_id = p.id AND edit_pm.user_id = edit_wm.user_id
  WHERE edit_wm.workspace_id = p.workspace_id AND edit_wm.user_id = ?
    AND (
      (p.project_type = 'personal' AND p.personal_owner_user_id = edit_wm.user_id)
      OR (p.project_type = 'shared' AND (
        EXISTS (
          SELECT 1 FROM effective_user_permissions shared_edit_view_up
          WHERE shared_edit_view_up.user_id = edit_wm.user_id
            AND shared_edit_view_up.permission_key IN ('tasks.view', 'platform.admin')
        ) AND (
          edit_wm.role IN ('owner', 'admin')
          OR edit_pm.role IN ('owner', 'editor')
          OR EXISTS (
            SELECT 1 FROM effective_user_permissions edit_up
            WHERE edit_up.user_id = edit_wm.user_id AND edit_up.permission_key = 'tasks.manage'
          )
        )
      ))
    )
)`;

/** One binding. Keep tasks as the driving table so placement count never affects pagination. */
export function taskProjectAccess(enabled: boolean, edit = false) {
  const check = edit ? D1_PROJECT_EDIT_ACCESS : D1_PROJECT_ACCESS;
  if (!enabled) return check;
  return `EXISTS (SELECT 1 FROM projects p WHERE (p.id=t.project_id OR p.id IN
    (SELECT x.project_id FROM active_task_placements x WHERE x.task_id=t.id))
    AND p.archived_at IS NULL AND ${check})`;
}

/** Use only with a trusted outer user column. Never let a participant or watcher create a placement grant. */
export function placedAccess(env: Env, user: 'wm.user_id' | 'u.id') {
  if (!placementsEnabled(env)) return '0';
  return `EXISTS (SELECT 1 FROM active_task_placements x JOIN projects p ON p.id=x.project_id
    WHERE x.task_id=t.id AND ${D1_PROJECT_ACCESS.replace('?', user)})`;
}

export type Placement = {
  key: string;
  name: string;
  home: boolean;
  canEdit: boolean;
  section: { key: string; name: string } | null;
  manualSortKey: string | null;
};

// Select permissions and filtered project metadata in the same snapshot as the task.
export const placementColumns = `, ${D1_PROJECT_ACCESS} AS home_access, ${D1_PROJECT_EDIT_ACCESS} AS home_edit,
  (SELECT json_group_array(json_object('key',p.project_key,'name',p.name,'canEdit',${D1_PROJECT_EDIT_ACCESS},
      'manualSortKey',x.manual_sort_key,'section',CASE WHEN s.id IS NOT NULL THEN json_object('key',s.section_key,'name',s.name) END))
   FROM active_task_placements x JOIN projects p ON p.id=x.project_id
   LEFT JOIN project_sections s ON s.id=x.section_id AND s.archived_at IS NULL
   WHERE x.task_id=t.id AND ${D1_PROJECT_ACCESS}) AS placements_json`;

export function projectTask(row: D1TaskRow, project?: string) {
  if (row.placements_json === undefined) return row;
  const placements: Placement[] = JSON.parse(row.placements_json);
  for (const x of placements) {
    x.home = false;
    x.canEdit = Boolean(x.canEdit);
  }
  if (row.home_access)
    placements.unshift({
      key: row.project_key,
      name: row.project_name,
      home: true,
      canEdit: Boolean(row.home_edit),
      section: row.section_key ? { key: row.section_key, name: row.section_name ?? '' } : null,
      manualSortKey: row.manual_sort_key ?? null,
    });
  row.placements = placements;
  const current = placements.find((x) => x.key === project) ?? placements[0];
  if (!current?.home) {
    Object.assign(row, {
      project_key: current?.key ?? '',
      project_name: current?.name ?? 'Private project',
      project_description: null,
      project_visibility: undefined,
      section_key: current?.section?.key ?? null,
      section_name: current?.section?.name ?? null,
      manual_sort_key: current?.manualSortKey ?? null,
      parent_key: null,
      parent_seq: null,
      parent_title: null,
    });
  }
  if (!row.home_access) {
    Object.assign(row, {
      issue_key: null,
      sprint_json: null,
      epic_json: null,
      backlog_rank: null,
      epic_total_count: null,
      epic_completed_count: null,
      epic_total_points: null,
      epic_completed_points: null,
      subtask_count: 0,
      completed_subtask_count: 0,
      source_system: null,
      source_metadata_json: null,
      source_content_json: null,
    });
  }
  return row;
}

// Summary queries that display one project label select a single accessible project.
export function visibleProjectId(env: Env, user: 't.assignee_user_id' | '?') {
  if (!placementsEnabled(env)) return 't.project_id';
  return `(SELECT p.id FROM projects p WHERE (p.id=t.project_id OR p.id IN
    (SELECT x.project_id FROM active_task_placements x WHERE x.task_id=t.id))
    AND p.archived_at IS NULL AND ${D1_PROJECT_ACCESS.replace('?', user)}
    ORDER BY p.id LIMIT 1)`;
}

/** Notification eligibility is broader than the directory the author can see. */
export async function visibleMentionUserIds(
  env: Env,
  taskKey: string,
  viewer: number,
  candidates: number[],
) {
  if (!candidates.length || !placementsEnabled(env)) return candidates;
  const visible = await env.DB.prepare(`SELECT candidate.value AS id FROM json_each(?) candidate
   JOIN tasks t ON t.task_key=? WHERE EXISTS(
    SELECT 1 FROM projects p WHERE (p.id=t.project_id OR p.id IN
      (SELECT project_id FROM active_task_placements WHERE task_id=t.id))
    AND p.archived_at IS NULL AND ${D1_PROJECT_ACCESS}
    AND ${D1_PROJECT_ACCESS.replace('?', 'candidate.value')})
    OR EXISTS(SELECT 1 FROM active_task_participants a WHERE a.task_id=t.id AND a.user_id=candidate.value)`)
    .bind(JSON.stringify(candidates), taskKey, viewer)
    .all<{ id: number }>();
  return visible.results.map((row) => row.id);
}

/** One indexed branch per location type. Both parameters identify the same project. */
export function boardLocations(by: 'key' | 'id') {
  const project = by === 'key' ? '(SELECT id FROM projects WHERE project_key=?)' : '?';
  return `(SELECT h.id AS task_id,h.project_id,1 AS home,h.section_id,h.parent_task_id,h.manual_sort_key
    FROM tasks h WHERE h.project_id=${project}
    UNION ALL
    SELECT x.task_id,x.project_id,0,x.section_id,NULL,x.manual_sort_key
    FROM active_task_placements x WHERE x.project_id=${project}) loc
    CROSS JOIN tasks t ON t.id=loc.task_id`;
}
