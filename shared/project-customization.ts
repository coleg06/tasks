export const PROJECT_COLORS = [
  'gray',
  'red',
  'orange',
  'amber',
  'green',
  'teal',
  'blue',
  'violet',
  'pink',
] as const;
export const PROJECT_ICONS = [
  'folder',
  'briefcase',
  'home',
  'star',
  'heart',
  'code',
  'book',
  'rocket',
  'flag',
  'target',
] as const;

const COLOR_VALUES: Record<string, string> = {
  gray: '#6b7280',
  red: '#dc2626',
  orange: '#ea580c',
  amber: '#d97706',
  green: '#16a34a',
  teal: '#0d9488',
  blue: '#2563eb',
  violet: '#7c3aed',
  pink: '#db2777',
};
export function customizationColor(color: string | null | undefined): string | undefined {
  return color ? COLOR_VALUES[color] : undefined;
}
