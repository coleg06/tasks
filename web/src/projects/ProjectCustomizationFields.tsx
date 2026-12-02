import {
  Book,
  Briefcase,
  Code,
  Flag,
  Folder,
  Heart,
  Home,
  Rocket,
  Star,
  Target,
} from 'lucide-react';
import {
  customizationColor,
  PROJECT_COLORS,
  PROJECT_ICONS,
} from '../../../shared/project-customization';
import { useProjects } from '../api/queries';
import type { Project } from '../api/types';
export function ProjectIcon({ project }: { project: Project }) {
  const icons = {
    folder: Folder,
    briefcase: Briefcase,
    home: Home,
    star: Star,
    heart: Heart,
    code: Code,
    book: Book,
    rocket: Rocket,
    flag: Flag,
    target: Target,
  };
  const Icon = icons[project.icon as keyof typeof icons] ?? Folder;
  return <Icon aria-hidden="true" style={{ color: customizationColor(project.color) }} />;
}
export type ProjectAppearance = {
  color: string | null;
  icon: string | null;
  parentProjectKey: string | null;
};
export function ProjectCustomizationFields({
  value,
  onChange,
  projectKey,
}: {
  value: ProjectAppearance;
  onChange: (value: ProjectAppearance) => void;
  projectKey?: string;
}) {
  const projects = useProjects(true);
  return (
    <>
      <label>
        Color
        <select
          value={value.color ?? ''}
          onChange={(e) => onChange({ ...value, color: e.target.value || null })}
        >
          <option value="">Default</option>
          {PROJECT_COLORS.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label>
        Icon
        <select
          value={value.icon ?? ''}
          onChange={(e) => onChange({ ...value, icon: e.target.value || null })}
        >
          <option value="">Default</option>
          {PROJECT_ICONS.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label>
        Parent project
        <select
          value={value.parentProjectKey ?? ''}
          onChange={(e) => onChange({ ...value, parentProjectKey: e.target.value || null })}
        >
          <option value="">None</option>
          {projects.data
            ?.filter((p) => p.type === 'shared' && p.key !== projectKey)
            .map((p) => (
              <option key={p.key} value={p.key}>
                {p.name}
              </option>
            ))}
        </select>
      </label>
    </>
  );
}
/** Deterministic preorder; missing/inaccessible parents become roots, and malformed cycles terminate. */
export function nestedProjects(projects: Project[]): Array<{ project: Project; depth: number }> {
  const result: Array<{ project: Project; depth: number }> = [];
  const seen = new Set<string>();
  function visit(p: Project, depth: number) {
    if (seen.has(p.key)) return;
    seen.add(p.key);
    result.push({ project: p, depth });
    for (const child of projects.filter((c) => c.parentProjectKey === p.key))
      visit(child, depth + 1);
  }
  for (const p of projects.filter(
    (p) => !p.parentProjectKey || !projects.some((a) => a.key === p.parentProjectKey),
  ))
    visit(p, 0);
  for (const p of projects) visit(p, 0);
  return result;
}
