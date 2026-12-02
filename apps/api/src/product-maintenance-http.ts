import type { FastifyPluginAsync } from "fastify";
import type { ProductQueryAuthenticationInput } from "./product-query-http.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { ProductMaintenanceDependencies } from "../../../packages/application/src/product-maintenance-ports.ts";
import { createProductMaintenanceService } from "../../../packages/application/src/product-maintenance-service.ts";
import { assertNoQuery } from "./input.ts";
import { installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType } from "./http-plugin-helpers.ts";

export interface ProductMaintenanceHttpOptions {
  readonly authenticate: (input: ProductQueryAuthenticationInput) => Promise<ActorContext | null>;
  readonly dependencies: ProductMaintenanceDependencies;
}
const badCodes = ["INVALID_PRODUCT_MEDIA_COMMAND", "INVALID_UPLOAD", "INVALID_MEDIA_TYPE", "INVALID_MEDIA_DIMENSIONS", "INVALID_PRODUCT_MAINTENANCE", "INVALID_PRODUCT_QUERY", "INVALID_PARTY_INPUT", "INVALID_ID", "INVALID_HTTP_INPUT", "INVALID_REQUEST", "INCOMPLETE_CATALOGUE_PRICE_INPUT", "INVALID_CATALOGUE_PRICE_INPUT", "MONEY_PRECISION", "MONEY_OVERFLOW", "PRODUCT_SCHEME_REQUIRED", "PRODUCT_REQUIRED_FIELDS", "PRODUCT_SYSTEM_ITEM_CODE_REQUIRED", "PRODUCT_SPEC_REQUIRED"];
const conflictCodes = ["PRODUCT_EVIDENCE_CAPACITY_EXCEEDED", "VERSION_CONFLICT", "IDEMPOTENCY_CONFLICT", "PRODUCT_DELETED", "VERSION_STORAGE_OVERFLOW", "INVALID_PRODUCT_STATE", "IMMUTABLE_PRODUCT_CODE", "IMMUTABLE_SKU_IDENTITY", "IMMUTABLE_BARCODE_IDENTITY", "PRODUCT_SPEC_CONFLICT", "PRODUCT_CODE_CONFLICT", "BARCODE_CONFLICT", "PRODUCT_BARCODE_SKU_NOT_AVAILABLE", "PRODUCT_BARCODE_MAIN_EXISTS", "PRODUCT_REFERENCE_UNAVAILABLE", "PRODUCT_SIZE_GROUP_MISMATCH", "PRODUCT_IN_USE", "NO_PRODUCT_CHANGE", "PRODUCT_SPEC_NOT_FOUND", "PRODUCT_EDIT_CONTRACT_UPGRADE_REQUIRED", "PRODUCT_SEASON_UNKNOWN_RESET", "MEDIA_SCOPE_MISMATCH", "UPLOAD_EXPIRED", "COLOR_IMAGE_CONFLICT", "PRODUCT_BARCODE_ITEM_CODE_REQUIRED", "PRODUCT_BARCODE_FIT_CODE_REQUIRED", "PRODUCT_BARCODE_COLOR_CODE_REQUIRED", "PRODUCT_BARCODE_SIZE_CODE_REQUIRED", "PRODUCT_BARCODE_HISTORICAL_MAPPING_REQUIRED", "PRODUCT_BARCODE_SOURCE_PRODUCT_REQUIRED", "PRODUCT_BARCODE_HISTORICAL_COLOR_REQUIRED", "PRODUCT_BARCODE_HISTORICAL_SIZE_REQUIRED", "PRODUCT_BARCODE_SCHEME_NOT_READY"];
const statusFor = (code: string): number | undefined =>
  badCodes.includes(code) ? 400 : code === "FORBIDDEN" ? 403 : ["PRODUCT_NOT_FOUND", "PRODUCT_IMAGE_NOT_FOUND", "RECEIPT_NOT_FOUND"].includes(code) ? 404
    : conflictCodes.includes(code) ? 409 : code === "PRODUCT_READ_ABORTED" ? 408 : ["PRODUCT_MAINTENANCE_TOO_LARGE", "MEDIA_TOO_LARGE"].includes(code) ? 413
    : ["PRODUCT_EVIDENCE_CAPACITY_NOT_READY", "PRODUCT_SPEC_GENERATION_NOT_READY", "PRODUCT_DELETE_NOT_READY", "MAINTENANCE_PREPARE_NOT_READY", "PRODUCT_SEASON_NOT_READY", "PRODUCT_MEDIA_NOT_READY"].includes(code) ? 503 : undefined;

export function createProductMaintenanceHttpPlugin(options: ProductMaintenanceHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Product maintenance requires trusted authentication");
  const authenticate = options.authenticate, service = createProductMaintenanceService(options.dependencies);
  return async app => {
    const { getActor } = installAuthenticatedPlugin(app, {
      authenticate, statuses: statusFor,
      authFailureMessage: "Product authentication failed",
      missingContextMessage: "Missing product actor",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Product maintenance rejected",
      internalErrorMessage: "Product maintenance could not be completed; recover with original request key",
    });
    app.post("/products/maintenance/images/query", { bodyLimit: 8192 }, async (request, reply) => {
      assertNoQuery(request.query);
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const controller = new AbortController(), abort = () => controller.abort(), close = () => { if (!reply.raw.writableFinished) controller.abort(); };
      request.raw.once("aborted", abort); reply.raw.once("close", close);
      try {
        if (request.raw.aborted || reply.raw.destroyed || reply.raw.socket?.destroyed) controller.abort();
        return await service.readImages(getActor(request), request.body, controller.signal);
      } finally { request.raw.off("aborted", abort); reply.raw.off("close", close); }
    });
    for (const [url, limit, fn] of [
      ["/products/commands", 1_048_576, service.execute],
      ["/products/v2/commands", 1_048_576, service.executeV2],
      ["/products/maintenance/v2/detail/query", 8192, service.detailV2],
      ["/products/maintenance/candidates/query", 8192, service.candidates],
    ] as const) {
      app.post(url, { bodyLimit: limit }, async (request, reply) => {
        assertNoQuery(request.query);
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        return fn(getActor(request), request.body);
      });
    }
    app.get<{ Params: { requestKey: string } }>("/products/receipts/:requestKey", async request => {
      assertNoQuery(request.query);
      return service.receipt(getActor(request), request.params.requestKey);
    });
  };
}
