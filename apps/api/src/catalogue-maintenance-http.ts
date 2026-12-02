import type { FastifyPluginAsync } from "fastify";
import type { ProductQueryAuthenticationInput } from "./product-query-http.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { CatalogueMaintenanceDependencies } from "../../../packages/application/src/catalogue-maintenance-ports.ts";
import { createCatalogueMaintenanceService } from "../../../packages/application/src/catalogue-maintenance-service.ts";
import { assertNoQuery } from "./input.ts";
import { installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType } from "./http-plugin-helpers.ts";

export interface CatalogueMaintenanceHttpOptions {
  readonly authenticate: (input: ProductQueryAuthenticationInput) => Promise<ActorContext | null>;
  readonly dependencies: CatalogueMaintenanceDependencies;
  readonly categoryOnly?: true;
}
const statusFor = (code: string): number | undefined =>
  ["INVALID_CATALOGUE_COMMAND", "INVALID_PARTY_INPUT", "INVALID_ID", "INVALID_HTTP_INPUT", "INVALID_REQUEST"].includes(code) ? 400
    : code === "FORBIDDEN" ? 403
    : ["CATALOGUE_NOT_FOUND", "RECEIPT_NOT_FOUND"].includes(code) ? 404
    : ["VERSION_CONFLICT", "IDEMPOTENCY_CONFLICT", "CATALOGUE_DELETED", "VERSION_STORAGE_OVERFLOW", "INVALID_CATALOGUE_STATE", "NO_CATALOGUE_CHANGE", "CATEGORY_CYCLE", "CATEGORY_DEPTH", "CATALOGUE_NAME_CONFLICT", "CATALOGUE_IN_USE", "CATEGORY_ORDER_CONFLICT", "CATEGORY_UNDO_CONFLICT"].includes(code) ? 409
    : code === "CATALOGUE_ORDER_NOT_READY" ? 503 : undefined;

export function createCatalogueMaintenanceHttpPlugin(options: CatalogueMaintenanceHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Catalogue writes require trusted authentication");
  if (options.categoryOnly !== undefined && options.categoryOnly !== true) throw new TypeError("Category-only registration must be explicitly true or omitted");
  const categoryOnly = options.categoryOnly === true, service = createCatalogueMaintenanceService(options.dependencies), authenticate = options.authenticate;
  return async app => {
    const { getActor } = installAuthenticatedPlugin(app, {
      authenticate, statuses: statusFor, missingContextMessage: "Missing catalogue actor",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Catalogue maintenance rejected",
      internalErrorMessage: "Catalogue maintenance could not be completed; recover with original request key",
    });
    const routes = categoryOnly ? [["/catalogue/categories", "CATEGORY"]] as const : [["/catalogue/categories", "CATEGORY"], ["/catalogue/colors", "COLOR"], ["/catalogue/fits", "FIT"]] as const;
    for (const [prefix, kind] of routes) {
      app.post(`${prefix}/commands`, { bodyLimit: kind === "CATEGORY" ? 1_048_576 : 8192 }, async (request, reply) => {
        assertNoQuery(request.query);
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        return service.execute(getActor(request), kind, request.body);
      });
      app.get<{ Params: { requestKey: string } }>(`${prefix}/receipts/:requestKey`, async request => {
        assertNoQuery(request.query);
        return service.receipt(getActor(request), kind, request.params.requestKey);
      });
    }
  };
}
