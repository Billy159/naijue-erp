import { NegativeStockError } from "../../../packages/domain/src/negative-stock-error.ts";
import { DOCUMENT_PREPARE_MAX_REQUEST_BYTES, DOCUMENT_COMMAND_MAX_REQUEST_BYTES, DOCUMENT_PREPARE_MAX_LINES, DOCUMENT_PREPARE_MAX_NOTE_LENGTH, documentPreparedDraftFitsSaveBudget } from "../../../packages/application/src/document-payload-budget.ts";
import { parseNativeTransferExistingProposal } from "../../../packages/application/src/native-transfer-preparation.ts";
import type { NativeTransferCreateProposal, NativeTransferExistingProposal, NativeTransferExistingPrepared } from "../../../packages/application/src/native-transfer-preparation.ts";
import type { TransferDraft, TransferActor, TransferDependencies } from "../../../packages/application/src/transfer-ports.ts";
import type { FastifyPluginAsync } from "fastify";
import { createTransferService } from "../../../packages/application/src/transfer-service.ts";
import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { entityId, version } from "../../../packages/domain/src/values.ts";
import { executeBatchApprove, parseBatchApproveRequest, trackClientDisconnect } from "./batch-approve.ts";
import { assertNoQuery, parseRequestKey } from "./input.ts";
import { exactJson } from "./sales-http.ts";
import { parseTransferCommand } from "./transfer-input.ts";
import { installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export type TransferAuthenticationInput = HttpAuthenticationInput;
export interface TransferHttpOptions {
  readonly authenticate: (input: TransferAuthenticationInput) => Promise<TransferActor | null>;
  readonly dependencies: TransferDependencies;
  readonly preparation?: { prepareCreate(actor: TransferActor, proposal: NativeTransferCreateProposal): Promise<TransferDraft> };
  readonly existingPreparation?: { prepareExisting(actor: TransferActor, proposal: NativeTransferExistingProposal): Promise<NativeTransferExistingPrepared> };
}
const statuses: Readonly<Record<string, number>> = {
  RESPONSIBLE_STAFF_UNAVAILABLE: 409, PRODUCT_REFERENCE_UNAVAILABLE: 409, PRODUCT_SIZE_GROUP_MISMATCH: 409, PRODUCT_SPEC_CONFLICT: 409,
  PRODUCT_DELETED: 409, PRODUCT_NOT_FOUND: 404, PRODUCT_MAINTENANCE_TOO_LARGE: 413, VERSION_STORAGE_OVERFLOW: 422,
  PRODUCT_EVIDENCE_CAPACITY_EXCEEDED: 409, PRODUCT_EVIDENCE_CAPACITY_NOT_READY: 503, DOCUMENT_BARCODE_SCHEMA_NOT_READY: 503,
  NATIVE_CATALOGUE_FACTS_UNAVAILABLE: 409, TRANSFER_PAYLOAD_TOO_LARGE: 413, INVALID_HTTP_INPUT: 400, INVALID_ID: 400, INVALID_QUANTITY: 400, QUANTITY_OVERFLOW: 422,
  INVALID_VERSION: 400, INVALID_BUSINESS_DATE: 400, FORBIDDEN: 403, DESTINATION_SCOPE_FORBIDDEN: 403, DOCUMENT_NOT_FOUND: 404, RECEIPT_NOT_FOUND: 404,
  VERSION_CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409, INVALID_STATE: 409, INSUFFICIENT_STOCK: 409, NEGATIVE_STOCK_CONFIRMATION_REQUIRED: 409, HISTORICAL_POSTING_NOT_IMPLEMENTED: 409, INVENTORY_NOT_READY: 409, MISSING_POSTING_PROVENANCE: 409,
  UNKNOWN_SNAPSHOT_FACTS: 409, BASELINE_COVERAGE_UNKNOWN: 409, INVALID_NUMBER: 422, SAME_WAREHOUSE: 422, EMPTY_DOCUMENT: 422, INVALID_TRANSFER_LINE: 422,
  INVALID_LINES: 422, INVALID_LINE: 422, FOREIGN_LINE_ID: 422, INVALID_STOCK_EFFECT: 422, WAREHOUSE_UNAVAILABLE: 409, SKU_UNAVAILABLE: 409,
  NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE: 409, TRANSFER_SNAPSHOT_MISMATCH: 409,
};
function checkedActor(value: TransferActor): TransferActor {
  try {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, "accountId") || !Object.hasOwn(value, "hallId") || !Object.hasOwn(value, "role")) throw new Error("Invalid actor");
    const { accountId, hallId, role } = value;
    if (!["ADMIN", "FINANCE", "WAREHOUSE", "SALESPERSON"].includes(role)) throw new Error("Invalid actor");
    return Object.freeze({ accountId: entityId("account", accountId), hallId: hallId === null ? null : entityId("hall", hallId), role });
  } catch { throw new Error("Invalid trusted authentication result"); }
}
export function createTransferHttpPlugin(options: TransferHttpOptions): FastifyPluginAsync {
  const dependencies = options?.dependencies;
  if (typeof options?.authenticate !== "function" || typeof dependencies?.unitOfWork?.transaction !== "function"
    || typeof dependencies?.authorization?.assertAllowed !== "function" || typeof dependencies?.references?.assertValid !== "function"
    || typeof dependencies?.now !== "function" || typeof dependencies?.newId !== "function") {
    throw new TypeError("Transfer HTTP requires explicit trusted authentication, authorization, reference validation, and storage providers");
  }
  const service = createTransferService(dependencies);
  if (options.preparation !== undefined && typeof options.preparation?.prepareCreate !== "function") throw new TypeError("Transfer preparation requires an explicit trusted provider");
  const prepare = options.preparation?.prepareCreate.bind(options.preparation);
  if (options.existingPreparation !== undefined && typeof options.existingPreparation?.prepareExisting !== "function") throw new TypeError("Existing transfer preparation requires an explicit trusted provider");
  const prepareExisting = options.existingPreparation?.prepareExisting.bind(options.existingPreparation);
  return async function transferHttp(app) {
    const { getActor } = installAuthenticatedPlugin(app, {
      authenticate: options.authenticate, mapActor: checkedActor, pragmaNoCache: false, statuses, exactSerialize: exactJson,
      authFailureMessage: "Trusted authentication failed",
      missingContextMessage: "Missing trusted actor",
      domainErrorMessage: (code, status) => status === 403 ? "Access denied" : code === "TRANSFER_PAYLOAD_TOO_LARGE" ? "Prepared transfer exceeds the supported payload size" : "Transfer request rejected",
      domainErrorExtra: error => error instanceof NegativeStockError
        ? { negativeStock: { allowNegativeStock: error.allowNegativeStock, shortages: error.shortages } }
        : undefined,
      internalErrorMessage: "The request could not be completed",
    });
    if (prepare) app.post("/transfers/prepare-create", { bodyLimit: DOCUMENT_PREPARE_MAX_REQUEST_BYTES }, async (request, reply) => {
      assertNoQuery(request.query);
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const actor = getActor(request);
      const object = (value: unknown, keys: readonly string[]): Record<string, unknown> => {
        requireDomain(value !== null && typeof value === "object" && !Array.isArray(value)
          && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).length === keys.length
          && keys.every(key => Object.hasOwn(value, key)), "INVALID_HTTP_INPUT", "Exact preparation input required");
        return value as Record<string, unknown>;
      };
      const hasResponsible = request.body !== null && typeof request.body === "object" && Object.hasOwn(request.body, "responsibleStaffId");
      const body = object(request.body, ["businessDate", "note", "fromWarehouseId", "toWarehouseId", "lines", ...(hasResponsible ? ["responsibleStaffId"] : [])]);
      let responsibility: Pick<NativeTransferCreateProposal, "responsibleStaffId"> = {};
      if (hasResponsible) {
        requireDomain(body.responsibleStaffId === null || typeof body.responsibleStaffId === "string", "INVALID_HTTP_INPUT", "Actual responsible staff identity or explicit null required");
        responsibility = { responsibleStaffId: body.responsibleStaffId === null ? null : entityId("staff", body.responsibleStaffId) };
      }
      requireDomain(typeof body.businessDate === "string" && (body.note === null || typeof body.note === "string")
        && typeof body.fromWarehouseId === "string" && typeof body.toWarehouseId === "string" && Array.isArray(body.lines)
        && body.lines.length > 0 && body.lines.length <= DOCUMENT_PREPARE_MAX_LINES
        && (body.note === null || body.note.length <= DOCUMENT_PREPARE_MAX_NOTE_LENGTH), "INVALID_HTTP_INPUT", "Bounded preparation input required");
      const lines = body.lines.map(value => {
        const line = object(value, ["skuId", "quantity"]);
        requireDomain(typeof line.skuId === "string" && typeof line.quantity === "string", "INVALID_HTTP_INPUT", "Exact line input required");
        return { skuId: line.skuId, quantity: line.quantity };
      });
      const draft = await prepare(actor, { businessDate: body.businessDate, note: body.note, fromWarehouseId: body.fromWarehouseId, toWarehouseId: body.toWarehouseId, lines, ...responsibility });
      requireDomain(documentPreparedDraftFitsSaveBudget(draft), "TRANSFER_PAYLOAD_TOO_LARGE", "Prepared transfer exceeds the bounded SAVE payload budget");
      return reply.type("application/json").send(exactJson(draft));
    });
    if (prepareExisting) app.post("/transfers/prepare-existing", { bodyLimit: DOCUMENT_PREPARE_MAX_REQUEST_BYTES }, async (request, reply) => {
      assertNoQuery(request.query);
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const proposal = parseNativeTransferExistingProposal(request.body), prepared = await prepareExisting(getActor(request), proposal);
      requireDomain(prepared.expectedVersion === proposal.expectedVersion && prepared.draft.header.id === proposal.transferId, "VERSION_CONFLICT", "Prepared transfer target/version differs from the original proposal");
      requireDomain(documentPreparedDraftFitsSaveBudget(prepared.draft), "TRANSFER_PAYLOAD_TOO_LARGE", "Prepared existing transfer exceeds SAVE budget");
      return reply.type("application/json").send(exactJson({ expectedVersion: prepared.expectedVersion, draft: prepared.draft }));
    });
    app.post("/transfers/commands", { bodyLimit: DOCUMENT_COMMAND_MAX_REQUEST_BYTES }, async (request, reply) => {
      assertNoQuery(request.query);
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      return reply.type("application/json").send(exactJson(await service.execute(parseTransferCommand(request.body, getActor(request)))));
    });
    app.post("/transfers/batch-approve", { bodyLimit: DOCUMENT_COMMAND_MAX_REQUEST_BYTES }, async (request, reply) => {
      assertNoQuery(request.query);
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const actor = getActor(request);
      requireDomain(actor.role === "ADMIN" || actor.role === "WAREHOUSE", "FORBIDDEN", "调拨单批量审核仅限管理员与仓库人员操作");
      const batch = parseBatchApproveRequest(request.body);
      const disconnect = trackClientDisconnect(reply.raw);
      try {
        const result = await executeBatchApprove({
          requestKey: batch.requestKey,
          items: batch.items,
          docLabel: "调拨单",
          shouldStop: disconnect.isDisconnected,
          approveOne: async (item, itemRequestKey) => {
            const res = await service.execute({
              actor,
              action: "APPROVE",
              requestKey: itemRequestKey,
              transferId: entityId("transfer", item.id),
              expectedVersion: version(item.expectedVersion),
            }, { shouldAbort: disconnect.isDisconnected });
            return { version: res.version, operationId: res.operationId };
          },
        });
        return reply.type("application/json").send(exactJson(result));
      } finally {
        disconnect.cleanup();
      }
    });
    app.get<{ Params: { requestKey: string } }>("/transfers/receipts/:requestKey", async (request, reply) => {
      assertNoQuery(request.query);
      const actor = getActor(request), requestKey = parseRequestKey(request.params.requestKey);
      return reply.type("application/json").send(exactJson(await service.receipt(actor, requestKey)));
    });
  };
}
