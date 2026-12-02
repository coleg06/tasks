import { useEffect, useState } from 'react';
import { localDate } from '../../../shared/local-date';
import { useBootstrap } from '../api/queries';

export function useTaskCalendar(ticking = false) {
  const timezone = useBootstrap().data?.user?.timezone ?? 'UTC';
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  const current = ticking ? now : new Date();
  return { timezone, now: current, today: localDate(current, timezone) };
}
