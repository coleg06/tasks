import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { replayOfflineMutation } from '../api/client';
import { browserDemo } from '../api/transport';
import { pendingMutations, replayMutations, setOfflineAccount } from './queue';

export function useOfflineSync(account: string) {
  const client = useQueryClient();
  const [online, setOnline] = useState(browserDemo || navigator.onLine);
  const [pending, setPending] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (browserDemo) return;
    if (account) setOfflineAccount(account);
    else if (navigator.onLine) setOfflineAccount('');
    let active = true;
    let running = false;
    const update = async () => {
      if (active) setPending((await pendingMutations()).length);
    };
    const sync = async () => {
      if (!active || running) return;
      setOnline(navigator.onLine);
      await update();
      if (!navigator.onLine || !account || !(await pendingMutations()).length) return;
      running = true;
      setSyncing(true);
      setFailed(false);
      try {
        await replayMutations(replayOfflineMutation, () => {
          void client.invalidateQueries();
        });
      } catch {
        if (active) setFailed(true);
      } finally {
        running = false;
        if (active) {
          setSyncing(false);
          await update();
        }
      }
    };
    const connectivity = () => {
      void sync();
    };
    const change = () => {
      if (navigator.onLine && !running) void sync();
      else void update();
    };
    window.addEventListener('online', connectivity);
    window.addEventListener('offline', connectivity);
    window.addEventListener('offline-queue', change);
    window.addEventListener('offline-retry', connectivity);
    void sync();
    return () => {
      active = false;
      window.removeEventListener('online', connectivity);
      window.removeEventListener('offline', connectivity);
      window.removeEventListener('offline-queue', change);
      window.removeEventListener('offline-retry', connectivity);
    };
  }, [account, client]);
  return { online, pending, syncing, failed };
}
