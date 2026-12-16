const SWR_PREFIX = 'nj.erp.doclist.swr.v1:';
const MAX_AGE_MS = 10 * 60 * 1000;
interface StoredSwrEntry<T> { readonly savedAt: number; readonly accountId: string; readonly sessionRevision: string; readonly data: T }
const storageKey = (kind: 'transfers' | 'sales', accountId: string, sessionRevision: string): string =>
  `${SWR_PREFIX}${kind}:${accountId}:${sessionRevision}`;

export function readDocumentListSwrSnapshot<T>(kind: 'transfers' | 'sales', accountId: string | null | undefined, sessionRevision = ''): T | null {
  if (!accountId || typeof sessionStorage === 'undefined') return null;
  try {
    const key = storageKey(kind, accountId, sessionRevision);
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSwrEntry<T>;
    if (!parsed || parsed.accountId !== accountId || parsed.sessionRevision !== sessionRevision || typeof parsed.savedAt !== 'number' || Date.now() - parsed.savedAt > MAX_AGE_MS || !parsed.data) {
      sessionStorage.removeItem(key);
      return null;
    }
    return parsed.data;
  } catch { return null; }
}

export function writeDocumentListSwrSnapshot<T>(kind: 'transfers' | 'sales', accountId: string | null | undefined, sessionRevision: string, data: T): void {
  if (!accountId || typeof sessionStorage === 'undefined') return;
  try {
    const payload: StoredSwrEntry<T> = { savedAt: Date.now(), accountId, sessionRevision, data };
    sessionStorage.setItem(storageKey(kind, accountId, sessionRevision), JSON.stringify(payload));
  } catch { /* ignore quota */ }
}

export function clearAllDocumentListSwrSnapshots(): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k?.startsWith(SWR_PREFIX)) toRemove.push(k);
    }
    for (const k of toRemove) sessionStorage.removeItem(k);
  } catch { /* ignore */ }
}
