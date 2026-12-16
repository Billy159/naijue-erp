import { documentListWire, ordinaryDocumentTotalsWire, requireOrdinaryDocumentProfile, salesDetailWire } from "./document-list-wire.ts";
import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { SalesQueryDependencies } from "../../../packages/application/src/sales-query-ports.ts";
import { createSalesQueryService } from "../../../packages/application/src/sales-query-service.ts";
import { invalidSalesQuery } from "../../../packages/application/src/sales-query-validation.ts";
import { observeSalesDetailMode } from "./request-diagnostics.ts";
import { exactJson, hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export type SalesQueryAuthenticationInput = HttpAuthenticationInput;
export interface SalesQueryHttpOptions {
  readonly authenticate: (input: SalesQueryAuthenticationInput) => Promise<ActorContext | null>;
  readonly listProfile?: "ordinary-v1";
  readonly ordinaryHistory?: true;
  readonly dependencies: SalesQueryDependencies;
}
const statuses: Readonly<Record<string, number>> = {
  SALES_HISTORY_UNAVAILABLE: 503, ORDINARY_DOCUMENTS_NOT_READY: 503, ORDINARY_READ_CHANGED: 409, DOCUMENT_READ_CHANGED: 409,
  INVALID_DOCUMENT_LIST_PROFILE: 400, INVALID_SALES_QUERY: 400, FORBIDDEN: 403, DOCUMENT_NOT_FOUND: 404, SALES_READ_TOO_LARGE: 413, SALES_READ_ABORTED: 408,
};
export function createSalesQueryHttpPlugin(options: SalesQueryHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Sales query HTTP requires explicit trusted authentication");
  const authenticate = options.authenticate, service = createSalesQueryService(options.dependencies);
  return async function salesQueryHttp(app) {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate, abortSignal: true, statuses,
      authFailureMessage: "Trusted sales query authentication failed",
      missingContextMessage: "Missing trusted sales query context",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Sales read rejected",
      internalErrorMessage: "The sales read could not be completed",
    });
    for (const [url, read] of [["/sales/totals/query", service.readTotals], ["/sales/query", service.readList], ["/sales/references/query", service.readReferences],
      ["/sales/detail/query", service.readDetail], ["/sales/history/query", service.readHistory]] as const) {
      if (options.listProfile === "ordinary-v1" && options.ordinaryHistory !== true && url === "/sales/history/query") continue;
      app.post(url, { bodyLimit: 65_536 }, async (request, reply) => {
        if (hasUnexpectedQuery(request.query)) invalidSalesQuery();
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        const { actor, controller } = getContext(request);
        if (options.listProfile === "ordinary-v1" && (url === "/sales/query" || url === "/sales/totals/query")) requireOrdinaryDocumentProfile(request.headers["x-naijue-document-list"]);
        const detailRoute = url === "/sales/detail/query";
        const requestedMode = detailRoute && options.listProfile === "ordinary-v1" ? request.headers["x-naijue-sales-detail"] : undefined;
        const detailMode = requestedMode === "view-v1" ? "VIEW" : requestedMode === "edit-v1" && options.dependencies.reader.readEditDetail ? "EDIT" : "FULL";
        if (detailRoute) observeSalesDetailMode(detailMode);
        const firstScreenBundle = options.listProfile === "ordinary-v1" && url === "/sales/query"
          && request.headers["x-naijue-document-first-screen"] === "bundle-v1";
        const result = detailRoute
          ? await service.readDetail(actor, request.body, controller.signal, detailMode)
          : firstScreenBundle
            ? await service.readList(actor, request.body, controller.signal, true)
            : await read(actor, request.body, controller.signal);
        return reply.type("application/json").send(exactJson(
          url === "/sales/query" ? documentListWire(result, request.headers["x-naijue-document-summary"], options.listProfile, request.headers["x-naijue-document-list"], request.headers["x-naijue-sales-return-display"], request.headers["x-naijue-sales-list-categories"], request.headers["x-naijue-document-approval-flags"], request.headers["x-naijue-document-first-screen"])
          : url === "/sales/totals/query" ? ordinaryDocumentTotalsWire(result)
          : url === "/sales/detail/query" ? salesDetailWire(result, request.headers["x-naijue-document-summary"], request.headers["x-naijue-sales-detail-pricing"], request.headers["x-naijue-sales-print-catalog"]) : result));
      });
    }
  };
}
