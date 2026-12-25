import type { PartyActor } from "../../../packages/application/src/party-maintenance-ports.ts";
import { checkedPartyActor } from "../../../packages/application/src/party-maintenance-validation.ts";
import type { StaffRole } from "../../../packages/domain/src/roles.ts";
import { resolveSessionPrincipal, type AuthenticationHttpOptions } from "./authentication.ts";
import type { HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export function createPartySessionAuthenticator(options: AuthenticationHttpOptions): (input: HttpAuthenticationInput) => Promise<PartyActor | null> {
  let origin: URL;
  try { origin = new URL(options?.trustedOrigin); } catch { throw new TypeError("Party sessions require an explicit trusted HTTPS origin"); }
  if (origin.protocol !== "https:" || origin.origin !== options.trustedOrigin || origin.username || origin.password || typeof options?.service?.resolve !== "function") {
    throw new TypeError("Party sessions require an explicit trusted authentication service and HTTPS origin");
  }
  const trustedOrigin = origin.origin;
  const boundService = Object.freeze({ resolve: options.service.resolve.bind(options.service) });
  return async input => {
    const principal = await resolveSessionPrincipal(boundService, trustedOrigin, input);
    return principal
      ? checkedPartyActor({
          accountId: principal.accountId,
          hallId: principal.hallId,
          role: principal.role as PartyActor["role"],
          ...(principal.roles !== undefined ? { roles: principal.roles as readonly StaffRole[] } : {}),
        })
      : null;
  };
}
