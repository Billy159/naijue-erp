import { NegativeStockError } from "../../../packages/domain/src/negative-stock-error.ts";
import { SalesCreditLimitExceededError, SalesSettlementMismatchError } from "../../../packages/domain/src/sales-settlement-error.ts";
import { DOCUMENT_PREPARE_MAX_REQUEST_BYTES, DOCUMENT_COMMAND_MAX_REQUEST_BYTES, documentPreparedDraftFitsSaveBudget } from "../../../packages/application/src/document-payload-budget.ts";
import type { NativeSalesCreateProposal, NativeSalesExistingProposal, NativeSalesExistingPrepared } from "../../../packages/application/src/native-sales-preparation.ts";
import type { SalesDraft } from "../../../packages/domain/src/documents.ts";
import { parseSalesCreateProposal, parseSalesExistingProposal } from "./sales-preparation-input.ts";
import type { FastifyPluginAsync } from "fastify";
import type { ActorContext, SalesDependencies } from "../../../packages/application/src/ports.ts";
import { createSalesService } from "../../../packages/application/src/sales-service.ts";
import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { hasAnyStaffRole } from "../../../packages/domain/src/roles.ts";
import { entityId, version } from "../../../packages/domain/src/values.ts";
import { executeBatchApprove, parseBatchApproveRequest, trackClientDisconnect } from "./batch-approve.ts";
import { assertNoQuery, parseRequestKey, parseSalesCommand } from "./input.ts";
import { installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export type SalesAuthenticationInput = HttpAuthenticationInput;
export interface SalesHttpOptions {
  readonly authenticate: (input: SalesAuthenticationInput) => Promise<ActorContext | null>;
  readonly authenticateBatchApprove?: (input: SalesAuthenticationInput) => Promise<{ readonly accountId: string; readonly hallId: string | null; readonly role: "ADMIN" | "FINANCE" | "WAREHOUSE" | "SALESPERSON"; readonly roles?: readonly string[] } | null>;
  readonly dependencies: SalesDependencies;
  readonly preparation?: { prepareCreate(actor: ActorContext, proposal: NativeSalesCreateProposal): Promise<SalesDraft> };
  readonly existingPreparation?: { prepareExisting(actor: ActorContext, proposal: NativeSalesExistingProposal): Promise<NativeSalesExistingPrepared> };
}
const statuses: Readonly<Record<string, number>> = {
  RESPONSIBLE_STAFF_UNAVAILABLE: 409, PRODUCT_REFERENCE_UNAVAILABLE: 409, PRODUCT_SIZE_GROUP_MISMATCH: 409, PRODUCT_SPEC_CONFLICT: 409,
  PRODUCT_DELETED: 409, PRODUCT_NOT_FOUND: 404, PRODUCT_MAINTENANCE_TOO_LARGE: 413, VERSION_STORAGE_OVERFLOW: 422,
  PRODUCT_EVIDENCE_CAPACITY_EXCEEDED: 409, PRODUCT_EVIDENCE_CAPACITY_NOT_READY: 503, DOCUMENT_BARCODE_SCHEMA_NOT_READY: 503,
  SALES_PAYLOAD_TOO_LARGE: 413, NATIVE_CATALOGUE_FACTS_UNAVAILABLE: 409, SALES_REFERENCE_UNAVAILABLE: 409,
  SALES_PRICE_QUOTE_REQUIRED: 409, SALES_DISPLAYED_PRICE_CHANGED: 409, SALES_SNAPSHOT_MISMATCH: 409, BARCODE_UNAVAILABLE: 409, NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE: 409,
  INVALID_HTTP_INPUT: 400, INVALID_ID: 400, INVALID_QUANTITY: 400, QUANTITY_OVERFLOW: 422,
  INVALID_MONEY: 400, MONEY_OVERFLOW: 422, MONEY_PRECISION: 422, MONEY_STORAGE_OVERFLOW: 422, INVALID_VERSION: 400, INVALID_BUSINESS_DATE: 400,
  FORBIDDEN: 403, DESTINATION_SCOPE_FORBIDDEN: 403, DOCUMENT_NOT_FOUND: 404, RECEIPT_NOT_FOUND: 404,
  VERSION_CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409, INVALID_STATE: 409,
  INSUFFICIENT_STOCK: 409, NEGATIVE_STOCK_CONFIRMATION_REQUIRED: 409,
  UNKNOWN_SETTLEMENT_FACTS: 409, HISTORICAL_SETTLEMENT_FACTS_MISSING: 409, HISTORICAL_HALL_PROVENANCE_REQUIRED: 409, HISTORICAL_SALE_TYPE_CHANGED: 409, HISTORICAL_DISCOUNT_CHANGED: 409,
  SETTLEMENT_METHOD_MISMATCH: 409, IMMUTABLE_SETTLEMENT_METHOD: 409,
  HISTORICAL_POSTING_NOT_IMPLEMENTED: 409, INVENTORY_NOT_READY: 409, MISSING_POSTING_PROVENANCE: 409, UNKNOWN_SNAPSHOT_FACTS: 409, BASELINE_COVERAGE_UNKNOWN: 409,
  INVALID_NUMBER: 422, INVALID_BUSINESS_TYPE: 422, INVALID_DISCOUNT: 422, INVALID_LINES: 422, INVALID_LINE: 422, INVALID_PRICE: 422, SETTLEMENT_LIMIT: 422, INVALID_SETTLEMENT: 422,
  SETTLEMENT_MISMATCH: 422, CREDIT_LIMIT_EXCEEDED: 422, INVALID_STOCK_EFFECT: 422, UNKNOWN_PRICING_FACTS: 409, PRODUCT_PRICING_UNAVAILABLE: 409, SKU_UNAVAILABLE: 409, INVALID_SALES_QUANTITY: 422,
  INVALID_LINE_DISCOUNT: 422, INVALID_ORDER_DISCOUNT: 422, DISCOUNT_PRICE_MISMATCH: 422, INVALID_GIFT_PRICE: 422, ZERO_PRICE_NOT_CONFIRMED: 422, BELOW_MINIMUM_PRICE: 422,
  LINE_AMOUNT_MISMATCH: 422, INVALID_ALLOCATION_ORDER: 422, INDEPENDENT_RETURN_DISCOUNT: 422, MIXED_SALES_ORDER_DISCOUNT: 422, DISCOUNT_ALLOCATION_MISMATCH: 422, DOCUMENT_AMOUNT_MISMATCH: 422,
};
export function exactJson(value: unknown): string {
  const encoded = JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? item.toString() : item);
  if (typeof encoded !== "string") throw new TypeError("Response must be JSON serializable");
  return encoded;
}
function checkedActor(value: ActorContext): ActorContext {
  try {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, "hallId")) throw new Error("Invalid actor");
    return Object.freeze({ accountId: entityId("account", value.accountId), hallId: value.hallId === null ? null : entityId("hall", value.hallId) });
  } catch { throw new Error("Invalid trusted authentication result"); }
}
export function createSalesHttpPlugin(options: SalesHttpOptions): FastifyPluginAsync {
  const dependencies = options?.dependencies;
  if (typeof options?.authenticate !== "function" || typeof dependencies?.unitOfWork?.transaction !== "function"
    || typeof dependencies?.authorization?.assertAllowed !== "function" || typeof dependencies?.rules?.assertDraftChange !== "function"
    || typeof dependencies?.rules?.assertReferencesAndEconomics !== "function"
    || typeof dependencies?.now !== "function" || typeof dependencies?.newId !== "function") {
    throw new TypeError("Sales HTTP requires explicit trusted authentication, authorization, business rules, and storage providers");
  }
  const service = createSalesService(dependencies);
  if (options.preparation !== undefined && typeof options.preparation?.prepareCreate !== "function") throw new TypeError("Sales preparation requires an explicit trusted provider");
  const prepare = options.preparation?.prepareCreate.bind(options.preparation);
  if (options.existingPreparation !== undefined && typeof options.existingPreparation?.prepareExisting !== "function") throw new TypeError("Existing sales preparation requires an explicit trusted provider");
  const prepareExisting = options.existingPreparation?.prepareExisting.bind(options.existingPreparation);
  return async function salesHttp(app) {
    const { getActor } = installAuthenticatedPlugin(app, {
      authenticate: options.authenticate, mapActor: checkedActor, pragmaNoCache: false, statuses, exactSerialize: exactJson,
      authFailureMessage: "Trusted authentication failed",
      missingContextMessage: "Missing trusted actor",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Sales request rejected",
      domainErrorExtra: error => error instanceof SalesSettlementMismatchError
        ? { settlement: { netDue: error.netDue.toString(), settled: error.settled.toString(), difference: error.difference.toString() } }
        : error instanceof SalesCreditLimitExceededError
          ? { creditLimit: { creditLimit: error.creditLimit.toString() } }
          : error instanceof NegativeStockError
            ? { negativeStock: { allowNegativeStock: error.allowNegativeStock, shortages: error.shortages } }
            : undefined,
      internalErrorMessage: "The request could not be completed",
    });
    if (prepare) app.post("/sales/prepare-create", { bodyLimit: DOCUMENT_PREPARE_MAX_REQUEST_BYTES }, async (request, reply) => {
      assertNoQuery(request.query);
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const draft = await prepare(getActor(request), parseSalesCreateProposal(request.body));
      requireDomain(documentPreparedDraftFitsSaveBudget(draft), "SALES_PAYLOAD_TOO_LARGE", "Prepared sales exceeds SAVE budget");
      return reply.type("application/json").send(exactJson(draft));
    });
    if (prepareExisting) app.post("/sales/prepare-existing", { bodyLimit: DOCUMENT_PREPARE_MAX_REQUEST_BYTES }, async (request, reply) => {
      assertNoQuery(request.query);
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const proposal = parseSalesExistingProposal(request.body), prepared = await prepareExisting(getActor(request), proposal);
      requireDomain(prepared.expectedVersion === proposal.expectedVersion && prepared.draft.header.id === proposal.salesId, "VERSION_CONFLICT", "Prepared target/version differs from the original existing proposal");
      requireDomain(documentPreparedDraftFitsSaveBudget(prepared.draft), "SALES_PAYLOAD_TOO_LARGE", "Prepared existing sales exceeds SAVE budget");
      return reply.type("application/json").send(exactJson({ expectedVersion: prepared.expectedVersion, draft: prepared.draft }));
    });
    app.post("/sales/commands", { bodyLimit: DOCUMENT_COMMAND_MAX_REQUEST_BYTES }, async (request, reply) => {
      assertNoQuery(request.query);
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      return reply.type("application/json").send(exactJson(await service.execute(parseSalesCommand(request.body, getActor(request)))));
    });
    app.post("/sales/batch-approve", { bodyLimit: DOCUMENT_COMMAND_MAX_REQUEST_BYTES }, async (request, reply) => {
      assertNoQuery(request.query);
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const actor = getActor(request);
      const disconnect = trackClientDisconnect(reply.raw);
      try {
        const assertBatchRole = async () => {
          requireDomain(typeof options.authenticateBatchApprove === "function", "FORBIDDEN", "销货单批量审核仅限管理员、仓库人员与财务人员操作");
          // Perform a fresh unlocked session lookup after body upload so a logout during upload is immediately enforced.
          const roleActor = await options.authenticateBatchApprove({ headers: request.headers, ip: request.ip, method: request.method, url: request.url });
          requireDomain(
            roleActor !== null && roleActor.accountId === actor.accountId && hasAnyStaffRole(roleActor, "ADMIN", "WAREHOUSE", "FINANCE"),
            "FORBIDDEN",
            "销货单批量审核仅限管理员、仓库人员与财务人员操作",
          );
        };
        await assertBatchRole();
        const batch = parseBatchApproveRequest(request.body);
        const result = await executeBatchApprove({
          requestKey: batch.requestKey,
          items: batch.items,
          docLabel: "销货单",
          shouldStop: disconnect.isDisconnected,
          approveOne: async (item, itemRequestKey) => {
            const res = await service.execute({
              actor,
              action: "APPROVE",
              requestKey: itemRequestKey,
              salesId: entityId("sales", item.id),
              expectedVersion: version(item.expectedVersion),
              batchApprove: true,
            }, { shouldAbort: disconnect.isDisconnected });
            return { version: res.version, operationId: res.operationId };
          },
        });
        return reply.type("application/json").send(exactJson(result));
      } finally {
        disconnect.cleanup();
      }
    });
    app.get<{ Params: { requestKey: string } }>("/sales/receipts/:requestKey", async (request, reply) => {
      assertNoQuery(request.query);
      const actor = getActor(request), requestKey = parseRequestKey(request.params.requestKey);
      return reply.type("application/json").send(exactJson(await service.receipt(actor, requestKey)));
    });
  };
}
