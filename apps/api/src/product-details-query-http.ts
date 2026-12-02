import type { FastifyPluginAsync } from "fastify";
import type { ProductQueryAuthenticationInput } from "./product-query-http.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { ProductDetailsQueryDependencies } from "../../../packages/application/src/product-details-query-ports.ts";
import { createProductDetailsQueryService } from "../../../packages/application/src/product-details-query-service.ts";
import { invalidProductDetailsQuery } from "../../../packages/application/src/product-details-query-validation.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import { hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType } from "./http-plugin-helpers.ts";

export interface ProductDetailsQueryHttpOptions {
  readonly authenticate: (input: ProductQueryAuthenticationInput) => Promise<ActorContext | null>;
  readonly dependencies: ProductDetailsQueryDependencies;
}
const statuses: Readonly<Record<string, number>> = {
  INVALID_PRODUCT_QUERY: 400, INVALID_PRODUCT_DETAILS_QUERY: 400, FORBIDDEN: 403, PRODUCT_READ_ABORTED: 408,
  PRODUCT_STOCK_NOT_READY: 503, INVENTORY_NOT_READY: 503, INVALID_PRODUCT_STOCK_OVERVIEW_DATA: 503,
};
export function createProductDetailsQueryHttpPlugin(options: ProductDetailsQueryHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Product details require trusted authentication");
  const authenticate = options.authenticate, service = createProductDetailsQueryService(options.dependencies);
  return async app => {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate, abortSignal: true, statuses,
      authFailureMessage: "Trusted product details authentication failed",
      missingContextMessage: "Missing trusted product details context",
      beforeDomainError: (error, request, reply) => {
        if (request.url.split("?")[0] === "/products/stock-overview/query" && error instanceof DomainError
          && ["INVENTORY_INTEGRITY_FAILED", "INVENTORY_READ_TOO_LARGE"].includes(error.code))
          return reply.code(503).send({ error: { code: "INVENTORY_NOT_READY", message: "Product stock overview is unavailable" } });
        return undefined;
      },
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Product details read rejected",
      internalErrorMessage: "The product details read could not be completed",
    });
    for (const [url, read] of [["/products/prices/query", service.readPrices], ["/products/barcodes/query", service.readBarcodes], ["/products/stock/query", service.readStock], ["/products/stock-overview/query", service.readStockOverview]] as const) {
      app.post(url, { bodyLimit: 8192 }, async (request, reply) => {
        if (hasUnexpectedQuery(request.query)) invalidProductDetailsQuery();
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        const { actor, controller } = getContext(request);
        const result = await read(actor, request.body, controller.signal);
        if (url === "/products/stock-overview/query" && result === null) return reply.code(404).send({ error: { code: "PRODUCT_NOT_FOUND", message: "Product was not found" } });
        return reply.type("application/json").send(result);
      });
    }
  };
}
