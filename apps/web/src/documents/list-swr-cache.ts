import type { ReadIdentity } from '../loading/read-scope.ts';

const SWR_PREFIX = 'nj.erp.doclist.swr.v1:';
const OWNER = SWR_PREFIX + 'owner';
const MAX_AGE_MS = 10 * 60 * 1000;
const MAX_ENTRY_CHARS = 512 * 1024;
export type ListKind = 'transfers' | 'sales' | 'purchase' | 'replenish' | 'dispatch' | 'stores' | 'parties' | 'staff' | 'payments' | 'finance-categories';
const listeners = new Set<() => void>();
let revision = 0;
let currentOwner = '';
export const swrRevision = () => revision;
export function subscribeSwr(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function listSignature(identity: ReadIdentity, parameters: unknown) {
  return JSON.stringify([identity.permissionRevision, parameters]);
}

const storageKey = (kind: ListKind, accountId: string, sessionRevision: string, signature: string) =>
  SWR_PREFIX + JSON.stringify([kind, accountId, sessionRevision, signature]);

export function readDocumentListSwrSnapshot<T>(kind: ListKind, accountId: string | null | undefined, sessionRevision = '', signature = ''): T | null {
  if (kind === 'staff' || !accountId || !sessionRevision) return null;
  try {
    const key = storageKey(kind, accountId, sessionRevision, signature);
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.accountId !== accountId || parsed.sessionRevision !== sessionRevision || typeof parsed.savedAt !== 'number' || Date.now() - parsed.savedAt > MAX_AGE_MS || !parsed.data) {
      sessionStorage.removeItem(key);
      return null;
    }
    return parsed.data as T;
  } catch { return null; }
}

export function writeDocumentListSwrSnapshot<T>(kind: ListKind, accountId: string | null | undefined, sessionRevision: string, data: T, signature = '', started = revision): void {
  if (kind === 'staff' || !accountId || !sessionRevision || started !== revision) return;
  try {
    const key = storageKey(kind, accountId, sessionRevision, signature);
    const raw = JSON.stringify({ savedAt: Date.now(), accountId, sessionRevision, data });
    sessionStorage.removeItem(key);
    if (currentOwner) sessionStorage.setItem(OWNER, currentOwner);
    if (key.length + raw.length <= MAX_ENTRY_CHARS) sessionStorage.setItem(key, raw);
  } catch { /* quota or storage disabled */ }
}

export function clearAllDocumentListSwrSnapshots(): void {
  revision++;
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(SWR_PREFIX)) sessionStorage.removeItem(key);
    }
  } catch { /* storage disabled */ }
  for (const listener of listeners) listener();
}

// Session revisions restart on a browser reload. Verify the resolved principal first.
export function bindListSwrOwner(owner: string): void {
  try {
    if (sessionStorage.getItem(OWNER) !== owner) clearAllDocumentListSwrSnapshots();
    else {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const key = sessionStorage.key(i);
        if (key?.startsWith(SWR_PREFIX + '["staff",')) sessionStorage.removeItem(key);
      }
    }
    currentOwner = owner;
  } catch { /* storage disabled */ }
}
