import { bindBrowserSend, guardBusinessFetch } from '../../transport/json-client.ts';
import { AuthClientError, type AuthenticationPrincipal } from '../../authentication/contracts.ts';
import { createAuthHttpClient } from '../../authentication/http-client.ts';
import { AuthenticationController, readContextAuthenticationLifecycle } from '../../authentication/model.ts';
import { suspendCatalog, resumeCatalog, bindCatalog, invalidateCatalogReferences, clearCatalogBootstrapMemory, ensureCatalogBootstrap, getCatalogBootstrapSnapshot } from '../../catalog/bootstrap-client.ts';
import { bindListSwrOwner, clearAllDocumentListSwrSnapshots } from '../../documents/list-swr-cache.ts';
import { ReadContext } from '../../loading/read-scope.ts';
import type { HttpQueryOptions } from '../../transport/http-query.ts';

type PrefetchedSessionBox = Promise<{ readonly ok: true; readonly r: Response } | { readonly ok: false; readonly e: unknown }>;
interface PrefetchedRouteEntry { readonly url: string; readonly body: string; readonly promise: PrefetchedSessionBox; accountId?: string; sessionRevision?: string }
interface PrefetchedCatalogEntry { readonly stamp: string | null; readonly promise: PrefetchedSessionBox; accountId?: string; sessionRevision?: string }
const NON_MUTATING_POST_RE = /\/(?:query|by-id|list|meta|sku-matrix|resolve|search|workspace|product-stock|candidates)(?:\?|$)/;
const CATALOG_MUTATION_RE = /\/(?:products\/v2\/commands|products\/media\/uploads|catalogue\/|organization\/|dictionary)/;
const principalSignature = (p: AuthenticationPrincipal | null | undefined): string | null =>
  p ? JSON.stringify([p.accountId, p.staffId, p.role, [...(p.roles ?? [p.role])].sort(), p.hallId, p.authVersion, p.mustChangePassword === true]) : null;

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
  let activePrincipalSig: string | null = null;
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
          if (x.ok) {
            if (x.r.status === 401 || x.r.status === 403) clearAllDocumentListSwrSnapshots();
            return x.r;
          }
          throw x.e;
        });
      }
    }
    const isMutation = method !== 'GET' && method !== 'HEAD' && !NON_MUTATING_POST_RE.test(input);
    if (isMutation) clearAllDocumentListSwrSnapshots();
    const requestGeneration = generation;
    const pending = options.fetch(input, init).then(response => {
      if (response.status === 401 || response.status === 403) clearAllDocumentListSwrSnapshots();
      if (response.ok && method === 'POST' && /\/auth\/(login|logout|password)$/.test(input)) {
        try { localStorage.setItem('nj.session.change', crypto.randomUUID()); } catch { /* visibility also verifies */ }
      }
      if (response.status === 401 && !/\/auth\/(login|password)$/.test(input) && activeAccountId && generation === requestGeneration) auth.expire();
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
  const probe = createAuthHttpClient(options);
  let pendingIdentityVerification: { run?: Promise<void>; resume: () => void } | null = null;
  const pending = (): Promise<void> | null => {
    const ticket = pendingIdentityVerification;
    if (!ticket) return null;
    return ticket.run ??= (async () => {
      const current = auth.getSnapshot().principal;
      let next;
      try { next = await probe.session(new AbortController().signal); }
      catch (error) {
        if (error instanceof AuthClientError && error.kind === 'forbidden') clearAllDocumentListSwrSnapshots();
        if (!(error instanceof AuthClientError && (error.kind === 'unauthenticated' || error.kind === 'credentials'))) throw error;
        next = null;
      }
      if (ticket !== pendingIdentityVerification) return;
      pendingIdentityVerification = null;
      if (!next || !current || principalSignature(current) !== principalSignature(next)) {
        auth.expire();
        if (next) void auth.resolveSession();
        throw new Error('登录账号或权限已变更，请重新核对。');
      }
      resumeCatalog(http);
      ticket.resume();
    })().finally(() => { delete ticket.run; });
  };
  const scoped = (send: HttpQueryOptions['fetch'], owner: number) =>
    guardBusinessFetch(send, baseOrigin + options.basePath, () => owner === generation && activeAccountId !== null, pending);
  let http = Object.freeze({ ...options, fetch: scoped(wrappedFetch, generation) });
  const reads = new ReadContext();
  const baseLifecycle = readContextAuthenticationLifecycle(reads);
  const setForbidden = (next: boolean) => {
    if (forbidden === next) return;
    forbidden = next;
    publish();
  };
  const auth = new AuthenticationController({
    client: createAuthHttpClient({ ...options, fetch: (url, init) => http.fetch(url, init) }),
    onIdentityChange(change) {
      cancelCatalogDefer();
      const prevAccountId = activeAccountId;
      const prevPrincipalSig = activePrincipalSig;
      const nextAccountId = change.principal?.accountId ?? null;
      const nextPrincipalSig = principalSignature(change.principal);
      const mustChangePassword = change.principal?.mustChangePassword === true;
      activeAccountId = nextAccountId;
      activePrincipalSig = nextPrincipalSig;
      if (change.reason === 'identity' && nextAccountId && !mustChangePassword && initialResolvePending) {
        initialResolvePending = false;
        const g = globalThis as { __njRoutePrefetch?: PrefetchedRouteEntry; __njCatalogPrefetch?: PrefetchedCatalogEntry };
        if (g.__njRoutePrefetch) { g.__njRoutePrefetch.accountId = nextAccountId; g.__njRoutePrefetch.sessionRevision = change.sessionRevision; }
        if (g.__njCatalogPrefetch) { g.__njCatalogPrefetch.accountId = nextAccountId; g.__njCatalogPrefetch.sessionRevision = change.sessionRevision; }
      } else if (change.reason !== 'initial' && !(change.reason === 'verification' && initialResolvePending)) {
        initialResolvePending = false;
        clearBootstrapPrefetches();
      }
      const initialProbe = change.reason === 'initial' || (change.reason === 'verification' && initialResolvePending);
      if (nextPrincipalSig) bindListSwrOwner(nextPrincipalSig);
      if (!nextAccountId || (prevPrincipalSig && prevPrincipalSig !== nextPrincipalSig)) {
        if (!initialProbe) clearAllDocumentListSwrSnapshots();
        clearCatalogBootstrapMemory(prevAccountId ?? nextAccountId);
      }
      baseLifecycle(change);
      generation++;
      pendingIdentityVerification = null;
      http = Object.freeze({ ...options, fetch: scoped(wrappedFetch, generation) });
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
    if (auth.getSnapshot().phase === 'anonymous') {
      clearAllDocumentListSwrSnapshots();
      clearCatalogBootstrapMemory('anonymous');
    }
  });
  return Object.freeze({
    get http() { return http; },
    browserSend: () => scoped(wrappedFetch, generation),
    verifyIdentity(resume: () => void) {
      if (!activeAccountId) return;
      pendingIdentityVerification = { resume };
      suspendCatalog();
      void pending()?.catch(() => { /* keep the gate closed until the next request */ });
    },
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
  const unbind = bindBrowserSend(session.browserSend);
  const resume = () => target.dispatchEvent(new Event('nj-page-resume'));
  let stopWaiting: (() => void) | undefined;
  const changed = () => {
    if (session.auth.getSnapshot().principal) session.verifyIdentity(resume);
    else if (!session.auth.busy) void session.auth.resolveSession();
    else stopWaiting ??= session.auth.subscribe(() => {
      if (session.auth.busy) return;
      stopWaiting?.(); stopWaiting = undefined; changed();
    });
  };
  const storage = (e: StorageEvent) => { if (e.key === 'nj.session.change') changed(); };
  const verify = () => { if (!page.hidden) changed(); };
  target.addEventListener('storage', storage); target.addEventListener('nj-session-changed', changed);
  page.addEventListener('visibilitychange', verify);
  return () => {
    stopWaiting?.(); unbind(); target.removeEventListener('storage', storage); target.removeEventListener('nj-session-changed', changed);
    page.removeEventListener('visibilitychange', verify);
  };
}
