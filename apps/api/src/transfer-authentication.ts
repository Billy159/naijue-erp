import { entityId } from "../../../packages/domain/src/values.ts";
import { effectiveOperationalRole, tryNormalizeStaffRoles } from "../../../packages/domain/src/roles.ts";
import type { TransferActor, TransferRole } from "../../../packages/application/src/transfer-ports.ts";
import { resolveSessionPrincipal, type AuthenticationHttpOptions } from "./authentication.ts";
import type { TransferQueryAuthenticationInput } from "./transfer-query-http.ts";

export function createTransferSessionAuthenticator(options: AuthenticationHttpOptions): (input: TransferQueryAuthenticationInput) => Promise<TransferActor | null> {
  const service = options?.service;
  let origin: URL;
  try { origin = new URL(options?.trustedOrigin); } catch { throw new TypeError("Transfer sessions require an explicit trusted HTTPS origin"); }
  if (origin.protocol !== "https:" || origin.origin !== options.trustedOrigin || origin.username || origin.password
    || typeof service?.resolve !== "function" || typeof service?.login !== "function" || typeof service?.logout !== "function"
    || typeof service?.changeOwnPassword !== "function") throw new TypeError("Transfer sessions require an explicit trusted authentication service");
  const trustedOrigin = origin.origin;
  const boundService = Object.freeze({ resolve: service.resolve.bind(service) });
  return async input => {
    const principal = await resolveSessionPrincipal(boundService, trustedOrigin, input);
    if (principal === null) return null;
    const opRole = effectiveOperationalRole(principal);
    if (!opRole) throw new Error("Invalid trusted party role");
    const role: TransferRole = opRole;
    const normalizedRoles = principal.roles === undefined ? undefined : tryNormalizeStaffRoles(principal.roles);
    if (principal.roles !== undefined && !normalizedRoles) throw new Error("Invalid trusted party role");
    try {
      const accountId = entityId("account", principal.accountId);
      const hallId = principal.hallId === null ? null : entityId("hall", principal.hallId);
      if (role === "SALESPERSON" && hallId === null) return null;
      return Object.freeze({
        accountId,
        hallId,
        role,
        ...(normalizedRoles ? { roles: normalizedRoles } : {}),
      });
    } catch { throw new Error("Invalid trusted party actor identity"); }
  };
}
