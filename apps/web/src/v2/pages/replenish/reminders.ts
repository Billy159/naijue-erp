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
    function refresh() {
      window.clearTimeout(timer);
      request?.abort();
      if (document.hidden) return;
      request = new AbortController();
      const { signal } = request;
      void client.reminders(signal).then(counts => {
        if (signal.aborted) return;
        setSnapshot(old => old?.scope === scope && old.counts.pending === counts.pending && old.counts.unprinted === counts.unprinted ? old : { scope, counts });
      }).catch(() => { /* 网络中断时保留上次数字，避免误报清零。 */ });
      timer = window.setTimeout(refresh, 30_000);
    }
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 150);
    };
    refresh();
    window.addEventListener(replenishmentChanged, schedule);
    window.addEventListener('focus', schedule);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      request?.abort();
      window.removeEventListener(replenishmentChanged, schedule);
      window.removeEventListener('focus', schedule);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [scope, http]);
  return scope && snapshot?.scope === scope ? snapshot.counts : null;
}
