import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { ProductQueryDependencies } from "../../../packages/application/src/product-query-ports.ts";
import { createProductQueryService } from "../../../packages/application/src/product-query-service.ts";
import { invalidProductQuery } from "../../../packages/application/src/product-query-validation.ts";
import { hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export type ProductQueryAuthenticationInput = HttpAuthenticationInput;
export interface ProductQueryHttpOptions {
  readonly authenticate: (input: ProductQueryAuthenticationInput) => Promise<ActorContext | null>;
  readonly dependencies: ProductQueryDependencies;
}
const statuses: Readonly<Record<string, number>> = {
  INVALID_PRODUCT_QUERY: 400, FORBIDDEN: 403, PRODUCT_IMAGE_NOT_FOUND: 404,
  PRODUCT_READ_TOO_LARGE: 413, PRODUCT_READ_ABORTED: 408, PRODUCT_MEDIA_NOT_IMPLEMENTED: 501, PRODUCT_MEDIA_NOT_READY: 503,
};
export function createProductQueryHttpPlugin(options: ProductQueryHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Product query HTTP requires explicit trusted authentication");
  const authenticate = options.authenticate, service = createProductQueryService(options.dependencies);
  return async function productQueryHttp(app) {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate, abortSignal: true, statuses,
      authFailureMessage: "Trusted product query authentication failed",
      missingContextMessage: "Missing trusted product query context",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : status === 501 ? "Controlled product media storage/delivery is not implemented" : "Product read rejected",
      internalErrorMessage: "The product read could not be completed",
    });
    for (const [url, read] of [["/products/basics/query", service.readBasics], ["/products/specifications/query", service.readSpecifications],
      ["/products/images/query", service.readImages], ["/products/image/query", service.readImage]] as const) {
      app.post(url, { bodyLimit: 8192 }, async (request, reply) => {
        if (hasUnexpectedQuery(request.query)) invalidProductQuery();
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        const { actor, controller } = getContext(request);
        return reply.type("application/json").send(await read(actor, request.body, controller.signal));
      });
    }
  };
}
