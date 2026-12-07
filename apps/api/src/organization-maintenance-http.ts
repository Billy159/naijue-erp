import type { FastifyPluginAsync } from "fastify";
import type { ProductQueryAuthenticationInput } from "./product-query-http.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { OrganizationMaintenanceKind, OrganizationReadUnitOfWork, OrganizationWriteDependencies } from "../../../packages/application/src/organization-maintenance-ports.ts";
import { createOrganizationMaintenanceReadService, createOrganizationMaintenanceService } from "../../../packages/application/src/organization-maintenance-service.ts";
import { assertNoQuery } from "./input.ts";
import { installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType } from "./http-plugin-helpers.ts";

export interface OrganizationMaintenanceReadHttpOptions {
  readonly authenticate: (input: ProductQueryAuthenticationInput) => Promise<ActorContext | null>;
  readonly unitOfWork: OrganizationReadUnitOfWork;
  readonly kinds?: readonly OrganizationMaintenanceKind[];
}
export interface OrganizationMaintenanceHttpOptions {
  readonly authenticate: (input: ProductQueryAuthenticationInput) => Promise<ActorContext | null>;
  readonly dependencies: OrganizationWriteDependencies;
}
const writeStatusFor = (code: string): number | undefined =>
  ["INVALID_ORGANIZATION_COMMAND", "INVALID_PARTY_INPUT", "INVALID_ID", "INVALID_HTTP_INPUT", "INVALID_REQUEST"].includes(code) ? 400
    : code === "FORBIDDEN" ? 403
    : ["ORGANIZATION_NOT_FOUND", "RECEIPT_NOT_FOUND"].includes(code) ? 404
    : ["VERSION_CONFLICT", "IDEMPOTENCY_CONFLICT", "INVALID_ORGANIZATION_STATE", "NO_ORGANIZATION_CHANGE", "VERSION_STORAGE_OVERFLOW", "ORGANIZATION_REFERENCE_UNAVAILABLE", "WAREHOUSE_DEFAULT_IN_USE", "LAST_AVAILABLE_ADMIN", "CANNOT_DISABLE_CURRENT_HALL"].includes(code) ? 409
    : code === "MAINTENANCE_PREPARE_NOT_READY" ? 503 : undefined;

export function createOrganizationMaintenanceHttpPlugin(options: OrganizationMaintenanceHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Organization writes require trusted authentication");
  const service = createOrganizationMaintenanceService(options.dependencies), authenticate = options.authenticate;
  return async app => {
    const { getActor } = installAuthenticatedPlugin(app, {
      authenticate, statuses: writeStatusFor, missingContextMessage: "Missing organization actor",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Hall/warehouse maintenance rejected",
      internalErrorMessage: "Hall/warehouse maintenance could not be completed; recover with original request key",
    });
    for (const [path, kind] of [["/organization/halls", "HALL"], ["/organization/warehouses", "WAREHOUSE"]] as const) {
      app.post(`${path}/commands`, { bodyLimit: 8192 }, async (request, reply) => {
        assertNoQuery(request.query);
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        return service.execute(getActor(request), kind, request.body);
      });
      app.get<{ Params: { requestKey: string } }>(`${path}/receipts/:requestKey`, async request => {
        assertNoQuery(request.query);
        return service.receipt(getActor(request), kind, request.params.requestKey);
      });
    }
  };
}
const readStatuses: Readonly<Record<string, number>> = {
  INVALID_ORGANIZATION_QUERY: 400, INVALID_HTTP_INPUT: 400, INVALID_ID: 400, FORBIDDEN: 403, STAFF_LOGIN_FILTER_NOT_READY: 503,
};
export function createOrganizationMaintenanceReadHttpPlugin(options: OrganizationMaintenanceReadHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Settings reads require current authentication");
  const authenticate = options.authenticate, service = createOrganizationMaintenanceReadService(options.unitOfWork);
  const families: readonly (readonly [string, OrganizationMaintenanceKind])[] = [
    ["/organization/halls", "HALL"], ["/organization/warehouses", "WAREHOUSE"], ["/staff", "STAFF"],
    ["/accounts", "ACCOUNT"], ["/payment/methods", "PAYMENT_METHOD"], ["/payment/accounts", "PAYMENT_ACCOUNT"],
  ];
  if (options.kinds !== undefined && (!Array.isArray(options.kinds) || options.kinds.length === 0 || new Set(options.kinds).size !== options.kinds.length || options.kinds.some(k => !families.some(([, kind]) => kind === k)))) throw TypeError("Explicit native organization read families required");
  const selected = families.filter(([, kind]) => options.kinds === undefined || options.kinds.includes(kind));
  return async app => {
    const { getActor } = installAuthenticatedPlugin(app, {
      authenticate, statuses: readStatuses,
      authFailureMessage: "Trusted settings authentication failed",
      missingContextMessage: "Missing current settings actor",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Settings read rejected",
      internalErrorMessage: "Settings could not be read",
    });
    for (const [path, kind] of selected) for (const operation of ["list", "detail"] as const) {
      app.post(`${path}/${operation === "detail" ? "detail/" : ""}query`, { bodyLimit: 8192 }, async (request, reply) => {
        assertNoQuery(request.query);
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        const actor = getActor(request);
        return operation === "list" ? service.list(actor, kind, request.body) : service.detail(actor, kind, request.body);
      });
    }
  };
}
