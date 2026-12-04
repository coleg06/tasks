/** Reject the whole allowlist on any non-canonical HTTPS origin. */
export function embedFrameAncestors(value: string | undefined): string[] {
  const trimmed = value?.replace(/^ +| +$/g, '');
  if (!trimmed) return [];
  const origins = trimmed.split(/ +/);
  try {
    if (
      origins.some((origin) => {
        const url = new URL(origin);
        return url.protocol !== 'https:' || url.origin !== origin || origin.includes('*');
      })
    )
      return [];
    return [...new Set(origins)];
  } catch {
    return [];
  }
}
