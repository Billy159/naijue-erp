import { createAuthHttpClient } from '../../authentication/http-client.ts';
import { AuthenticationController, readContextAuthenticationLifecycle } from '../../authentication/model.ts';
import { ReadContext } from '../../loading/read-scope.ts';
import type { HttpQueryOptions } from '../../transport/http-query.ts';

export function createV2Session(options: HttpQueryOptions) {
  const http = Object.freeze({ ...options });
  const reads = new ReadContext();
  const baseLifecycle = readContextAuthenticationLifecycle(reads);
  let forbidden = false;
  let generation = 0;
  const listeners = new Set<() => void>();
  const publish = () => {
    for (const listener of [...listeners]) {
      try { listener(); } catch { /* ignore */ }
    }
  };
  const setForbidden = (next: boolean) => {
    if (forbidden === next) return;
    forbidden = next;
    publish();
  };
  const auth = new AuthenticationController({
    client: createAuthHttpClient(http),
    onIdentityChange(identity) {
      generation++;
      setForbidden(false);
      baseLifecycle(identity);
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
    getAccessState(): { readonly forbidden: boolean; readonly generation: number } {
      return { forbidden, generation };
    },
    async recoverForbidden(): Promise<void> {
      setForbidden(false);
      await auth.resolveSession();
      generation++;
      publish();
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
