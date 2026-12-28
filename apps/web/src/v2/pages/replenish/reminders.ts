import { createContext, useContext, useEffect, useState } from 'react';
import { createReplenishmentHttpClient, replenishmentChanged } from '../../../replenishment/http-client.ts';
import type { HttpQueryOptions } from '../../../transport/http-query.ts';

type Counts = { pending: number; unprinted: number };
export const ReminderContext = createContext<Counts | null>(null);
export const useReplenishmentReminders = () => useContext(ReminderContext);

export function useReminderFeed(http: HttpQueryOptions, scope: string) {
  const [snapshot, setSnapshot] = useState<{ scope: string; counts: Counts } | null>(null);
  useEffect(() => {
    if (!scope) { setSnapshot(null); return; }
    const client = createReplenishmentHttpClient(http);
    let request: AbortController | undefined;
    let timer: number | undefined;
    let lastFetch = -Infinity;
    function refresh() {
      window.clearTimeout(timer);
      request?.abort();
      lastFetch = Date.now();
      request = new AbortController();
      const { signal } = request;
      void client.reminders(signal).then(counts => {
        if (signal.aborted) return;
        setSnapshot(old => old?.scope === scope && old.counts.pending === counts.pending && old.counts.unprinted === counts.unprinted ? old : { scope, counts });
      }).catch(() => { /* 网络中断时保留上次数字，避免误报清零。 */ });
      timer = window.setTimeout(() => { if (!document.hidden) refresh(); }, 120_000);
    }
    const foreground = () => {
      if (!document.hidden && Date.now() - lastFetch >= 30_000) refresh();
    };
    foreground();
    window.addEventListener(replenishmentChanged, refresh);
    window.addEventListener('focus', foreground);
    document.addEventListener('visibilitychange', foreground);
    return () => {
      window.clearTimeout(timer);
      request?.abort();
      window.removeEventListener(replenishmentChanged, refresh);
      window.removeEventListener('focus', foreground);
      document.removeEventListener('visibilitychange', foreground);
    };
  }, [scope, http]);
  return scope && snapshot?.scope === scope ? snapshot.counts : null;
}
