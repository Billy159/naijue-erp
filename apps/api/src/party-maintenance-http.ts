import type { FastifyPluginAsync } from "fastify";
import type { PartyActor, PartyDependencies, PartyKind } from "../../../packages/application/src/party-maintenance-ports.ts";
import { createPartyMaintenanceService } from "../../../packages/application/src/party-maintenance-service.ts";
import { checkedPartyActor, parsePartyCommand, parsePartySearch } from "../../../packages/application/src/party-maintenance-validation.ts";
import { assertNoQuery } from "./input.ts";
import { installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";
import { partyPricingWire } from "./party-read-http.ts";

export type PartyAuthenticationInput = HttpAuthenticationInput;
export interface PartyHttpOptions {
  readonly authenticate: (input: PartyAuthenticationInput) => Promise<PartyActor | null>;
  readonly dependencies: PartyDependencies;
  readonly includeReadRoutes?: boolean;
}
const statuses: Readonly<Record<string, number>> = {
  INVALID_PARTY_INPUT: 400, INVALID_ID: 400, INVALID_VERSION: 400, INVALID_HTTP_INPUT: 400,
  FORBIDDEN: 403, PARTY_NOT_FOUND: 404, RECEIPT_NOT_FOUND: 404, VERSION_CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409,
  PARTY_CODE_CONFLICT: 409, PARTY_CODE_EXHAUSTED: 409, CUSTOMER_DEFAULT_IN_USE: 409, INVALID_PARTY_STATE: 409, NO_PARTY_CHANGE: 409, VERSION_STORAGE_OVERFLOW: 409, PARTY_READ_TOO_LARGE: 422,
};
export function createPartyMaintenanceHttpPlugin(options: PartyHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Party HTTP requires explicit trusted authentication");
  if (options.includeReadRoutes !== undefined && typeof options.includeReadRoutes !== "boolean") throw new TypeError("Party read route availability must be an explicit boolean");
  const includeReadRoutes = options.includeReadRoutes ?? true, service = createPartyMaintenanceService(options.dependencies);
  return async function partyMaintenanceHttp(app) {
    const { getActor } = installAuthenticatedPlugin(app, {
      authenticate: options.authenticate, mapActor: checkedPartyActor, statuses,
      authFailureMessage: "Party authentication provider failed",
      missingContextMessage: "Missing trusted party actor",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Party request rejected",
      internalErrorMessage: "The request could not be completed",
    });
    for (const [path, kind] of [["customers", "CUSTOMER"], ["suppliers", "SUPPLIER"]] as const satisfies readonly (readonly [string, PartyKind])[]) {
      app.post(`/${path}/commands`, { bodyLimit: 8192 }, async (request, reply) => {
        assertNoQuery(request.query);
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        return service.execute(parsePartyCommand(request.body, getActor(request), kind));
      });
      if (includeReadRoutes) {
        app.get(`/${path}`, async request => partyPricingWire(await service.search(getActor(request), kind, parsePartySearch(request.query, false, true)), kind, request.headers["x-naijue-party-pricing"]));
        app.get(`/${path}/candidates`, async request => {
          const { enabled: _enabled, ...query } = parsePartySearch(request.query, true, true);
          return service.search(getActor(request), kind, query, true);
        });
        app.get<{ Params: { id: string } }>(`/${path}/:id`, async request => { assertNoQuery(request.query); return partyPricingWire(await service.detail(getActor(request), kind, request.params.id), kind, request.headers["x-naijue-party-pricing"]); });
      }
      app.get<{ Params: { requestKey: string } }>(`/${path}/receipts/:requestKey`, async request => { assertNoQuery(request.query); return service.receipt(getActor(request), kind, request.params.requestKey); });
    }
  };
}
