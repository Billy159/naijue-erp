import { createAuthHttpClient } from '../../authentication/http-client.ts';
import { AuthenticationController, readContextAuthenticationLifecycle } from '../../authentication/model.ts';
import { ReadContext } from '../../loading/read-scope.ts';
import type { HttpQueryOptions } from '../../transport/http-query.ts';

type PrefetchedSessionBox = Promise<{ readonly ok: true; readonly r: Response } | { readonly ok: false; readonly e: unknown }>;
const NON_MUTATING_POST_RE = /\/(?:query|by-id|list|meta|sku-matrix|replenishment-hints|resolve|search|workspace|product-stock)(?:\?|$)/;

export function createV2Session(options: HttpQueryOptions) {
  const sessionUrl = `${options.origin.replace(/\/+$/, '')}${options.basePath}/auth/session`;
  let forbidden = false;
  let generation = 0;
  let mutationEpoch = 0;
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
    const pending = options.fetch(input, init);
    if (!isMutation) return pending;
    return pending.finally(() => {
      mutationEpoch++;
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
    onIdentityChange(identity) {
      baseLifecycle(identity);
      generation++;
      forbidden = false;
      publish();
    },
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
      if (error.kind === 'unauthenticated') {
        setForbidden(false);
        auth.expire();
      } else if (error.kind === 'forbidden') {
        reads.clear();
        setForbidden(true);
      }
    },
    dispose(): void {
      listeners.clear();
      auth.dispose();
      reads.clear();
    },
  });
}

export type V2Session = ReturnType<typeof createV2Session>;
