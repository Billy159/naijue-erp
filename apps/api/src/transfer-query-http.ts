import { documentListWire, ordinaryDocumentTotalsWire, requireOrdinaryDocumentProfile, transferDetailWire } from "./document-list-wire.ts";
import type { FastifyPluginAsync } from "fastify";
import type { TransferActor } from "../../../packages/application/src/transfer-ports.ts";
import type { TransferQueryDependencies } from "../../../packages/application/src/transfer-query-ports.ts";
import { createTransferQueryService } from "../../../packages/application/src/transfer-query-service.ts";
import { invalidTransferQuery } from "../../../packages/application/src/transfer-query-validation.ts";
import { exactJson, hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export type TransferQueryAuthenticationInput = HttpAuthenticationInput;
export interface TransferQueryHttpOptions {
  readonly authenticate: (input: TransferQueryAuthenticationInput) => Promise<TransferActor | null>;
  readonly listProfile?: "ordinary-v1";
  readonly ordinaryHistory?: true;
  readonly dependencies: TransferQueryDependencies;
}
const statuses: Readonly<Record<string, number>> = {
  ORDINARY_DOCUMENTS_NOT_READY: 503, ORDINARY_READ_CHANGED: 409, DOCUMENT_READ_CHANGED: 409, INVALID_DOCUMENT_LIST_PROFILE: 400,
  TRANSFER_HISTORY_UNAVAILABLE: 503, INVALID_TRANSFER_QUERY: 400, FORBIDDEN: 403, DOCUMENT_NOT_FOUND: 404, TRANSFER_READ_TOO_LARGE: 413, TRANSFER_READ_ABORTED: 408,
};
export function createTransferQueryHttpPlugin(options: TransferQueryHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Transfer query HTTP requires explicit trusted authentication");
  const authenticate = options.authenticate, service = createTransferQueryService(options.dependencies);
  return async function transferQueryHttp(app) {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate, abortSignal: true, statuses,
      authFailureMessage: "Trusted transfer query authentication failed",
      missingContextMessage: "Missing trusted transfer query context",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Transfer read rejected",
      internalErrorMessage: "The transfer read could not be completed",
    });
    for (const [url, read] of [["/transfers/totals/query", service.readTotals], ["/transfers/history/query", service.readHistory], ["/transfers/query", service.readList],
      ["/transfers/detail/query", service.readDetail], ["/transfers/warehouses/query", service.readWarehouses]] as const) {
      if (options.listProfile === "ordinary-v1" && options.ordinaryHistory !== true && url === "/transfers/history/query") continue;
      app.post(url, { bodyLimit: 65_536 }, async (request, reply) => {
        if (hasUnexpectedQuery(request.query)) invalidTransferQuery();
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        const { actor, controller } = getContext(request);
        if (options.listProfile === "ordinary-v1" && (url === "/transfers/query" || url === "/transfers/totals/query")) requireOrdinaryDocumentProfile(request.headers["x-naijue-document-list"]);
        const listCategoryDetail = options.listProfile === "ordinary-v1" && url === "/transfers/detail/query"
          && request.headers["x-naijue-document-list"] === "ordinary-v1" && request.headers["x-naijue-document-summary"] === "category-v2";
        const firstScreenBundle = options.listProfile === "ordinary-v1" && url === "/transfers/query"
          && request.headers["x-naijue-document-first-screen"] === "bundle-v1";
        const result = listCategoryDetail
          ? await service.readDetail(actor, request.body, controller.signal, true)
          : firstScreenBundle
            ? await service.readList(actor, request.body, controller.signal, true)
            : await read(actor, request.body, controller.signal);
        return reply.type("application/json").send(exactJson(
          url === "/transfers/query" ? documentListWire(result, request.headers["x-naijue-document-summary"], options.listProfile, request.headers["x-naijue-document-list"], undefined, undefined, request.headers["x-naijue-document-approval-flags"], request.headers["x-naijue-document-first-screen"])
          : url === "/transfers/totals/query" ? ordinaryDocumentTotalsWire(result)
          : url === "/transfers/detail/query" ? transferDetailWire(result, request.headers["x-naijue-document-summary"]) : result));
      });
    }
  };
}
