import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { QuerySnapshot } from '../../loading/latest-query.ts';
import type { ReadScope } from '../../loading/read-scope.ts';
import {
  listSignature, readDocumentListSwrSnapshot, subscribeSwr, swrRevision, writeDocumentListSwrSnapshot, type ListKind,
} from '../../documents/list-swr-cache.ts';

export function useListSeed<T>(kind: ListKind, scope: ReadScope, parameters: unknown, enabled: boolean) {
  const revision = useSyncExternalStore(subscribeSwr, swrRevision, swrRevision);
  const { accountId, sessionRevision } = scope.identity;
  const signature = listSignature(scope.identity, parameters);
  return useMemo(() => enabled && scope.active
    ? readDocumentListSwrSnapshot<T>(kind, accountId, sessionRevision, signature) : null,
  [kind, scope, accountId, sessionRevision, signature, enabled, revision]);
}

// Capture the invalidation revision before sending, never when the response arrives.
export function beginListRefresh(kind: ListKind, scope: ReadScope, parameters: unknown) {
  const started = swrRevision();
  const signature = listSignature(scope.identity, parameters);
  const { accountId, sessionRevision } = scope.identity;
  return (data: unknown) => {
    if (scope.active) writeDocumentListSwrSnapshot(kind, accountId, sessionRevision, data, signature, started);
  };
}

export function usePagedList<T>(kind: ListKind, scope: ReadScope, initial: unknown) {
  const [parameters, setParameters] = useState<unknown>(initial);
  const [live, setLive] = useState<T | null>(null);
  const seed = useListSeed<T>(kind, scope, parameters, parameters !== null);
  const begin = useCallback((next: object) => {
    setParameters(next);
    const save = beginListRefresh(kind, scope, next);
    return (data: T | null) => {
      setParameters(null);
      if (data) { save(data); setLive(data); }
    };
  }, [kind, scope]);
  return [seed ?? live, begin, seed !== null] as const;
}

export function useSettingsList<P, T>(kind: ListKind, scope: ReadScope, tab: string, query: QuerySnapshot<P, T>, parameters: Readonly<P>, blocked: boolean) {
  const request = query.request;
  const save = useMemo(() => request && beginListRefresh(kind, scope, [tab, request.parameters]), [kind, scope, tab, request]);
  const success = query.phase === 'success' ? query.success : null;
  useEffect(() => {
    if (!blocked && success && success.sequence === request?.sequence) save?.(success.data);
  }, [blocked, save, request, success]);
  const pending = query.phase === 'idle' || query.phase === 'loading';
  const seed = useListSeed<T>(kind, scope, [tab, parameters], pending && !blocked);
  if (blocked) return undefined;
  if (pending && JSON.stringify(query.success?.parameters) !== JSON.stringify(parameters)) return seed ?? undefined;
  return query.success?.data ?? seed ?? undefined;
}
