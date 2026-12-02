import { createAuthHttpClient } from '../../../authentication/http-client.ts';
import { AuthenticationController, readContextAuthenticationLifecycle } from '../../../authentication/model.ts';
import { ReadContext } from '../../../loading/read-scope.ts';
import type { HttpQueryOptions } from '../../../transport/http-query.ts';

export function createReplicaSession(options: HttpQueryOptions) {
  const http = Object.freeze({ ...options });
  const reads = new ReadContext();
  const auth = new AuthenticationController({
    client: createAuthHttpClient(http),
    onIdentityChange: readContextAuthenticationLifecycle(reads),
  });
  return Object.freeze({
    http, reads, auth,
    onAccessFailure(error: { readonly kind: string }): void {
      if (error.kind === 'unauthenticated') auth.expire();
      else if (error.kind === 'forbidden') reads.clear();
    },
    dispose(): void { auth.dispose(); reads.clear(); },
  });
}

export type ReplicaSession = ReturnType<typeof createReplicaSession>;
