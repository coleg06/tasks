export type Completion = {
  taskKey: string;
  completedAt: string;
  projectKey: string;
  projectName: string;
};

/** UTC calendar days, Monday-start weeks. A streak can continue from yesterday. */
export function calculateProductivity(completions: Completion[], now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const midnight = Date.parse(`${today}T00:00:00Z`);
  const day = 86_400_000;
  const start = midnight - 13 * day;
  const week = midnight - ((now.getUTCDay() + 6) % 7) * day;
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  const projects = new Map<string, { key: string; name: string; count: number }>();
  for (const item of completions) {
    const time = Date.parse(item.completedAt);
    if (!Number.isFinite(time) || time < start || time > now.getTime() || seen.has(item.taskKey))
      continue;
    seen.add(item.taskKey);
    const date = new Date(time).toISOString().slice(0, 10);
    counts.set(date, (counts.get(date) ?? 0) + 1);
    const project = projects.get(item.projectKey) ?? {
      key: item.projectKey,
      name: item.projectName,
      count: 0,
    };
    project.count++;
    projects.set(item.projectKey, project);
  }
  const daily = Array.from({ length: 14 }, (_, index) => {
    const date = new Date(start + index * day).toISOString().slice(0, 10);
    return { date, count: counts.get(date) ?? 0 };
  });
  let run = 0;
  let longestStreak = 0;
  for (const entry of daily) {
    run = entry.count ? run + 1 : 0;
    longestStreak = Math.max(longestStreak, run);
  }
  let currentStreak = 0;
  for (let index = daily[13]?.count ? 13 : 12; index >= 0 && daily[index]?.count; index--)
    currentStreak++;
  return {
    completedToday: counts.get(today) ?? 0,
    completedThisWeek: daily
      .filter((entry) => Date.parse(`${entry.date}T00:00:00Z`) >= week)
      .reduce((sum, entry) => sum + entry.count, 0),
    daily,
    currentStreak,
    longestStreak,
    topProjects: [...projects.values()]
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
      .slice(0, 5),
    timeZone: 'UTC' as const,
  };
}
export type Productivity = ReturnType<typeof calculateProductivity>;
