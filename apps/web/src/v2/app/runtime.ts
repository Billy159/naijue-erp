import { createAuthHttpClient } from '../../authentication/http-client.ts';
import { AuthenticationController, readContextAuthenticationLifecycle } from '../../authentication/model.ts';
import { suspendCatalog, resumeCatalog, bindCatalog, invalidateCatalogReferences, clearCatalogBootstrapMemory, ensureCatalogBootstrap, getCatalogBootstrapSnapshot } from '../../catalog/bootstrap-client.ts';
import { clearAllDocumentListSwrSnapshots } from '../../documents/list-swr-cache.ts';
import { ReadContext } from '../../loading/read-scope.ts';
import type { HttpQueryOptions } from '../../transport/http-query.ts';

type PrefetchedSessionBox = Promise<{ readonly ok: true; readonly r: Response } | { readonly ok: false; readonly e: unknown }>;
interface PrefetchedRouteEntry { readonly url: string; readonly body: string; readonly promise: PrefetchedSessionBox; accountId?: string; sessionRevision?: string }
interface PrefetchedCatalogEntry { readonly stamp: string | null; readonly promise: PrefetchedSessionBox; accountId?: string; sessionRevision?: string }
const NON_MUTATING_POST_RE = /\/(?:query|by-id|list|meta|sku-matrix|resolve|search|workspace|product-stock|candidates)(?:\?|$)/;
const CATALOG_MUTATION_RE = /\/(?:products\/v2\/commands|products\/media\/uploads|catalogue\/|organization\/|dictionary)/;

function clearBootstrapPrefetches(): void {
  const g = globalThis as { __njSessionPrefetch?: unknown; __njCatalogPrefetch?: unknown; __njRoutePrefetch?: PrefetchedRouteEntry };
  delete g.__njSessionPrefetch;
  delete g.__njCatalogPrefetch;
  delete g.__njRoutePrefetch;
}

export function createV2Session(options: HttpQueryOptions) {
  const baseOrigin = options.origin.replace(/\/+$/, '');
  const sessionUrl = `${baseOrigin}${options.basePath}/auth/session`;
  let forbidden = false;
  let generation = 0;
  let mutationEpoch = 0;
  let activeAccountId: string | null = null;
  let initialResolvePending = true;
  let catalogDeferTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelCatalogDefer = () => { if (catalogDeferTimer !== null) { clearTimeout(catalogDeferTimer); catalogDeferTimer = null; } };
  const listeners = new Set<() => void>();
  const publish = () => {
    for (const listener of [...listeners]) {
      try { listener(); } catch { /* ignore */ }
    }
  };
  const wrappedFetch: HttpQueryOptions['fetch'] = (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'GET' && input === sessionUrl) {
      const g = globalThis as { __njSessionPrefetch?: PrefetchedSessionBox };
      const box = g.__njSessionPrefetch;
      if (box) {
        delete g.__njSessionPrefetch;
        return box.then(x => {
          if (x.ok) return x.r;
          throw x.e;
        });
      }
    }
    const isMutation = method !== 'GET' && method !== 'HEAD' && !NON_MUTATING_POST_RE.test(input);
    const requestGeneration = generation;
    const pending = options.fetch(input, init).then(response => {
      if (response.ok && method === 'POST' && /\/auth\/(login|logout|password)$/.test(input)) {
        try { localStorage.setItem('nj.session.change', crypto.randomUUID()); } catch { /* visibility also verifies */ }
      }
      if (response.status === 401 && activeAccountId && generation === requestGeneration) auth.expire();
      return response;
    });
    if (!isMutation) return pending;
    const shouldRefreshCatalog = CATALOG_MUTATION_RE.test(input);
    initialResolvePending = false;
    clearBootstrapPrefetches();
    return pending.finally(() => {
      if (generation !== requestGeneration) return;
      invalidateCatalogReferences(http);
      mutationEpoch++;
      clearAllDocumentListSwrSnapshots();
      if (activeAccountId && shouldRefreshCatalog) void ensureCatalogBootstrap(http, activeAccountId, true);
      publish();
    });
  };
  const http = Object.freeze({ ...options, fetch: wrappedFetch });
  const reads = new ReadContext();
  const baseLifecycle = readContextAuthenticationLifecycle(reads);
  const setForbidden = (next: boolean) => {
    if (forbidden === next) return;
    forbidden = next;
    publish();
  };
  const auth = new AuthenticationController({
    client: createAuthHttpClient(http),
    onIdentityChange(change) {
      cancelCatalogDefer();
      const prevAccountId = activeAccountId;
      const nextAccountId = change.principal?.accountId ?? null;
      const mustChangePassword = change.principal?.mustChangePassword === true;
      activeAccountId = nextAccountId;
      if (change.reason === 'identity' && nextAccountId && !mustChangePassword && initialResolvePending) {
        initialResolvePending = false;
        const g = globalThis as { __njRoutePrefetch?: PrefetchedRouteEntry; __njCatalogPrefetch?: PrefetchedCatalogEntry };
        if (g.__njRoutePrefetch) { g.__njRoutePrefetch.accountId = nextAccountId; g.__njRoutePrefetch.sessionRevision = change.sessionRevision; }
        if (g.__njCatalogPrefetch) { g.__njCatalogPrefetch.accountId = nextAccountId; g.__njCatalogPrefetch.sessionRevision = change.sessionRevision; }
      } else if (change.reason !== 'initial' && !(change.reason === 'verification' && initialResolvePending)) {
        initialResolvePending = false;
        clearBootstrapPrefetches();
      }
      if (!nextAccountId || (prevAccountId && prevAccountId !== nextAccountId)) {
        clearAllDocumentListSwrSnapshots();
        clearCatalogBootstrapMemory(prevAccountId);
      }
      baseLifecycle(change);
      generation++;
      forbidden = false;
      if (nextAccountId && !mustChangePassword && change.principal) {
        bindCatalog(http, change.principal);
        const hasWarmOrPrefetch = Boolean(getCatalogBootstrapSnapshot(nextAccountId) || (globalThis as { __njCatalogPrefetch?: PrefetchedCatalogEntry }).__njCatalogPrefetch);
        if (hasWarmOrPrefetch) {
          void ensureCatalogBootstrap(http, nextAccountId, false, change.sessionRevision);
        } else {
          catalogDeferTimer = setTimeout(() => {
            catalogDeferTimer = null;
            if (activeAccountId === nextAccountId) void ensureCatalogBootstrap(http, nextAccountId, false, change.sessionRevision);
          }, 800);
          (catalogDeferTimer as { unref?: () => void }).unref?.();
        }
      }
      publish();
    },
  });
  const stopAnonymous = auth.subscribe(() => {
    if (auth.getSnapshot().phase === 'anonymous') clearCatalogBootstrapMemory('anonymous');
  });
  return Object.freeze({
    http,
    reads,
    auth,
    subscribeAccess(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getAccessState(): { readonly forbidden: boolean; readonly generation: number; readonly mutationEpoch: number } {
      return { forbidden, generation, mutationEpoch };
    },
    async recoverForbidden(): Promise<void> {
      if (auth.busy) return;
      await auth.resolveSession();
    },
    onAccessFailure(error: { readonly kind: string }): void {
      cancelCatalogDefer();
      initialResolvePending = false;
      clearBootstrapPrefetches();
      clearAllDocumentListSwrSnapshots();
      clearCatalogBootstrapMemory(activeAccountId);
      if (error.kind === 'unauthenticated') {
        setForbidden(false);
        auth.expire();
      } else if (error.kind === 'forbidden') {
        reads.clear();
        setForbidden(true);
      }
    },
    dispose(): void {
      cancelCatalogDefer();
      initialResolvePending = false;
      clearBootstrapPrefetches();
      listeners.clear();
      stopAnonymous();
      auth.dispose();
      reads.clear();
    },
  });
}

export type V2Session = ReturnType<typeof createV2Session>;

export function watchSession(session: V2Session, target = window, page = document) {
  const { auth, http } = session;
  let seq = 0;
  const changed = () => {
    seq++; clearCatalogBootstrapMemory(auth.getSnapshot().principal?.accountId);
    if (!auth.busy) void auth.resolveSession();
    else {
      const ticket = seq;
      const stop = auth.subscribe(() => { if (!auth.busy) { stop(); if (seq === ticket) void auth.resolveSession(); } });
    }
  };
  const storage = (e: StorageEvent) => { if (e.key === 'nj.session.change') changed(); };
  const verify = async () => {
    const ticket = ++seq, current = auth.getSnapshot().principal;
    if (!current) return;
    suspendCatalog();
    if (page.hidden) return;
    const next = await createAuthHttpClient(http).session(new AbortController().signal).catch(() => null);
    if (ticket !== seq || current !== auth.getSnapshot().principal) return;
    if (!next || JSON.stringify(next) !== JSON.stringify(current)) return changed();
    resumeCatalog(http);
    target.dispatchEvent(new Event('nj-page-resume'));
  };
  target.addEventListener('storage', storage); target.addEventListener('nj-session-changed', changed);
  page.addEventListener('visibilitychange', verify);
  return () => {
    seq++; target.removeEventListener('storage', storage); target.removeEventListener('nj-session-changed', changed);
    page.removeEventListener('visibilitychange', verify);
  };
}
