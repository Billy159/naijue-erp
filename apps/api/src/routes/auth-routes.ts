import type { FastifyInstance } from "fastify";
import { PostgresAuthenticationStore } from "../../../../adapters/postgres/src/auth-store.ts";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import { createAuthenticationService } from "../../../../packages/authentication/src/service.ts";
import { createNodeScryptPasswords, isNodeScryptPasswordHash, NODE_SCRYPT_DUMMY_HASH } from "../../../../packages/authentication/src/passwords.ts";
import { createNodeMigratedLegacyPasswords, isNodeMigratedPasswordHash } from "../../../../packages/authentication/src/legacy-passwords.ts";
import { createAuthenticationPasswordWork } from "../../../../packages/authentication/src/password-work-gate.ts";
import type { CapacityAdmission } from "../capacity-admission.ts";
import type { PostgresReadApiOptions } from "./types.ts";
import { createAuthenticationHttpPlugin, createSalesSessionAuthenticator, type AuthenticationHttpOptions } from "../authentication.ts";
import { createTransferSessionAuthenticator } from "../transfer-authentication.ts";
import { createPartySessionAuthenticator } from "../party-authentication.ts";

export interface RegisteredAuthRoutes {
  readonly authentication: AuthenticationHttpOptions;
  readonly authenticate: ReturnType<typeof createSalesSessionAuthenticator>;
  readonly authenticateTransfer: ReturnType<typeof createTransferSessionAuthenticator>;
  readonly authenticateParty: ReturnType<typeof createPartySessionAuthenticator>;
  readonly clearSessionCache: () => void;
}

export function registerAuthRoutes(
  app: FastifyInstance,
  pool: PgPool,
  auth: PostgresReadApiOptions["authentication"],
  capacity: CapacityAdmission,
  sessionCacheTtlMs = 0,
): RegisteredAuthRoutes {
  const work = auth.work!;
  const migrated = auth.credentialCompatibility === "legacy-pbkdf2-v1";
  const store = new PostgresAuthenticationStore(pool, sessionCacheTtlMs);
  const service = createAuthenticationService({
    store,
    now: auth.now,
    policy: auth.policy,
    sessionAdmission: { acquire: signal => capacity.acquire("session", signal) },
    passwords: createAuthenticationPasswordWork(
      migrated ? createNodeMigratedLegacyPasswords() : createNodeScryptPasswords(),
      work.passwordGate,
      { supports: migrated ? isNodeMigratedPasswordHash : isNodeScryptPasswordHash, dummyHash: NODE_SCRYPT_DUMMY_HASH },
    ),
  });
  const authentication: AuthenticationHttpOptions = Object.freeze({
    service,
    trustedOrigin: auth.trustedOrigin,
    loginAdmission: work.loginAdmission,
  });
  app.register(createAuthenticationHttpPlugin(authentication));
  return Object.freeze({
    authentication,
    authenticate: createSalesSessionAuthenticator(authentication),
    authenticateTransfer: createTransferSessionAuthenticator(authentication),
    authenticateParty: createPartySessionAuthenticator(authentication),
    clearSessionCache: () => store.clearSessionCache(),
  });
}
