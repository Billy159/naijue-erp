import type { FastifyPluginAsync } from "fastify";
import type { PurchaseActor, TrustedPurchaseQueryReader } from "../../../packages/application/src/purchase-ports.ts";
import { createPurchaseQueryService, invalidPurchaseQuery } from "../../../packages/application/src/purchase-service.ts";
import { hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";
import { exactJson } from "./sales-http.ts";

export interface PurchaseQueryHttpOptions {
  readonly authenticate: (input: HttpAuthenticationInput) => Promise<PurchaseActor | null>;
  readonly reader: TrustedPurchaseQueryReader;
}

const statuses: Readonly<Record<string, number>> = {
  INVALID_PURCHASE_QUERY: 400, INVALID_TRANSFER_QUERY: 400, INVALID_ID: 400, INVALID_BUSINESS_DATE: 400,
  FORBIDDEN: 403, DOCUMENT_NOT_FOUND: 404, PURCHASE_READ_TOO_LARGE: 413, PURCHASE_READ_ABORTED: 408,
};

export function createPurchaseQueryHttpPlugin(options: PurchaseQueryHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function" || !options?.reader) {
    throw new TypeError("Purchase query HTTP requires explicit authentication and reader");
  }
  const service = createPurchaseQueryService(options.reader);
  return async function purchaseQueryHttp(app) {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate: options.authenticate, abortSignal: true, statuses,
      authFailureMessage: "Trusted purchase query authentication failed",
      missingContextMessage: "Missing trusted purchase query context",
      domainErrorMessage: (_code, status) => status === 403 ? "无权查看进货单" : "进货单查询参数无效",
      internalErrorMessage: "进货单查询失败",
    });
    const routes = [
      ["/purchases/query", service.readList],
      ["/purchases/totals/query", service.readTotals],
      ["/purchases/detail/query", service.readDetail],
      ["/purchases/history/query", service.readHistory],
      ["/purchases/warehouses/query", service.readWarehouses],
      ["/purchases/product-defaults/query", service.readProductDefaults],
      ["/purchases/responsible-staff/query", service.readResponsibleStaff],
    ] as const;
    for (const [url, handler] of routes) {
      app.post(url, { bodyLimit: 65_536 }, async (request, reply) => {
        if (hasUnexpectedQuery(request.query)) invalidPurchaseQuery();
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        const { actor, controller } = getContext(request);
        const result = await handler(actor, request.body, controller.signal);
        return reply.type("application/json").send(exactJson(result));
      });
    }
  };
}
