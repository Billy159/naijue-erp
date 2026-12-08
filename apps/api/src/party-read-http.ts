import type { FastifyPluginAsync } from "fastify";
import type { PartyActor, PartyKind, PartyReadDependencies } from "../../../packages/application/src/party-read-service.ts";
import { createPartyReadService } from "../../../packages/application/src/party-read-service.ts";
import { checkedPartyActor, parsePartySearch } from "../../../packages/application/src/party-maintenance-validation.ts";
import type { PartyAuthenticationInput } from "./party-maintenance-http.ts";
import { assertNoQuery } from "./input.ts";
import { installAuthenticatedPlugin } from "./http-plugin-helpers.ts";

export interface PartyReadHttpOptions {
  readonly authenticate: (input: PartyAuthenticationInput) => Promise<PartyActor | null>;
  readonly dependencies: PartyReadDependencies;
  readonly kinds?: readonly PartyKind[];
}
const statuses: Readonly<Record<string, number>> = {
  INVALID_PARTY_INPUT: 400, INVALID_ID: 400, INVALID_HTTP_INPUT: 400, FORBIDDEN: 403,
  PARTY_NOT_FOUND: 404, PARTY_READ_TOO_LARGE: 422, PARTY_READ_ABORTED: 408,
};
export function partyPricingWire(value: unknown, kind: PartyKind, version: unknown): unknown {
  if (kind !== "CUSTOMER" || version === "customer-pricing-v1" || !value || typeof value !== "object" || Array.isArray(value)) return value;
  const stripRecord = (item: unknown): unknown => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const { priceTier: _pt, creditLimit: _cl, ...legacy } = item as Record<string, unknown>;
    return legacy;
  };
  const row = value as Record<string, unknown>;
  if ("items" in row && Array.isArray(row.items)) return { ...row, items: row.items.map(stripRecord) };
  return stripRecord(row);
}

export function createPartyReadHttpPlugin(options: PartyReadHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw TypeError("Explicit party read authentication required");
  if (options.kinds !== undefined && (!Array.isArray(options.kinds) || options.kinds.length === 0 || new Set(options.kinds).size !== options.kinds.length || options.kinds.some(k => k !== "CUSTOMER" && k !== "SUPPLIER"))) throw TypeError("Explicit native party read families required");
  const authenticate = options.authenticate, service = createPartyReadService(options.dependencies);
  return async function partyReadHttp(app) {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate, mapActor: checkedPartyActor, abortSignal: true, statuses, jsonTransportErrors: false,
      authFailureMessage: "Party read authentication failed",
      missingContextMessage: "Missing trusted party read context",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Party read rejected",
      internalErrorMessage: "The party read could not be completed",
    });
    for (const [path, kind] of [["customers", "CUSTOMER"], ["suppliers", "SUPPLIER"]] as const) {
      if (options.kinds !== undefined && !options.kinds.includes(kind)) continue;
      app.get(`/${path}`, async request => {
        const { actor, controller } = getContext(request);
        return partyPricingWire(await service.search(actor, kind, parsePartySearch(request.query, false, true), false, controller.signal), kind, request.headers["x-naijue-party-pricing"]);
      });
      app.get(`/${path}/candidates`, async request => {
        const { actor, controller } = getContext(request), { enabled: _enabled, ...query } = parsePartySearch(request.query, true, true);
        return service.search(actor, kind, query, true, controller.signal);
      });
      app.get<{ Params: { id: string } }>(`/${path}/:id`, async request => {
        assertNoQuery(request.query);
        const { actor, controller } = getContext(request);
        return partyPricingWire(await service.detail(actor, kind, request.params.id, controller.signal), kind, request.headers["x-naijue-party-pricing"]);
      });
    }
  };
}
