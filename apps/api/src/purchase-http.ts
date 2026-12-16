import type { FastifyPluginAsync } from "fastify";
import { DOCUMENT_COMMAND_MAX_REQUEST_BYTES } from "../../../packages/application/src/document-payload-budget.ts";
import type { PurchaseActor, PurchaseCommand, PurchaseDependencies } from "../../../packages/application/src/purchase-ports.ts";
import { createPurchaseService, parsePurchaseSaveProposal } from "../../../packages/application/src/purchase-service.ts";
import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { NegativeStockError } from "../../../packages/domain/src/negative-stock-error.ts";
import { entityId, version } from "../../../packages/domain/src/values.ts";
import { executeBatchApprove, parseBatchApproveRequest, trackClientDisconnect } from "./batch-approve.ts";
import { installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";
import { assertNoQuery, parseRequestKey } from "./input.ts";
import { exactJson } from "./sales-http.ts";

export interface PurchaseHttpOptions {
  readonly authenticate: (input: HttpAuthenticationInput) => Promise<PurchaseActor | null>;
  readonly dependencies: PurchaseDependencies;
}

const statuses: Readonly<Record<string, number>> = {
  RESPONSIBLE_STAFF_UNAVAILABLE: 409, PRODUCT_REFERENCE_UNAVAILABLE: 409, PRODUCT_SIZE_GROUP_MISMATCH: 409,
  PRODUCT_SPEC_CONFLICT: 409, PRODUCT_DELETED: 409, PRODUCT_NOT_FOUND: 404, PRODUCT_MAINTENANCE_TOO_LARGE: 413,
  VERSION_STORAGE_OVERFLOW: 422, PRODUCT_EVIDENCE_CAPACITY_EXCEEDED: 409, PRODUCT_EVIDENCE_CAPACITY_NOT_READY: 503,
  DOCUMENT_BARCODE_SCHEMA_NOT_READY: 503, NATIVE_CATALOGUE_FACTS_UNAVAILABLE: 409,
  INVALID_HTTP_INPUT: 400, INVALID_ID: 400, INVALID_QUANTITY: 400, QUANTITY_OVERFLOW: 422, INVALID_MONEY: 400,
  MONEY_PRECISION: 400, MONEY_OVERFLOW: 422, INVALID_VERSION: 400, INVALID_BUSINESS_DATE: 400,
  INVALID_BUSINESS_TYPE: 400, INVALID_REQUEST_KEY: 400, FORBIDDEN: 403, DOCUMENT_NOT_FOUND: 404,
  RECEIPT_NOT_FOUND: 404, VERSION_CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409, INVALID_STATE: 409,
  INVENTORY_NOT_READY: 409, MISSING_POSTING_PROVENANCE: 409, BASELINE_COVERAGE_UNKNOWN: 409,
  INSUFFICIENT_STOCK: 409, NEGATIVE_STOCK_CONFIRMATION_REQUIRED: 409,
  EMPTY_DOCUMENT: 422, INVALID_LINE: 422, INVALID_LINES: 422, INVALID_PURCHASE_QUANTITY: 422,
  INVALID_RESPONSIBLE_STAFF: 422, FOREIGN_LINE_ID: 422, SUPPLIER_UNAVAILABLE: 409, WAREHOUSE_UNAVAILABLE: 409, SKU_UNAVAILABLE: 409,
};

function checkedActor(value: PurchaseActor): PurchaseActor {
  try {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, "accountId") || !Object.hasOwn(value, "hallId") || !Object.hasOwn(value, "role")) {
      throw new Error("Invalid actor");
    }
    if (!["ADMIN", "FINANCE", "WAREHOUSE", "SALESPERSON"].includes(value.role)) throw new Error("Invalid role");
    return Object.freeze({ accountId: entityId("account", value.accountId), hallId: value.hallId === null ? null : entityId("hall", value.hallId), role: value.role });
  } catch { throw new Error("Invalid trusted authentication result"); }
}

function parsePurchaseCommand(input: unknown, actor: PurchaseActor): PurchaseCommand {
  requireDomain(input !== null && typeof input === "object" && !Array.isArray(input) && Object.getPrototypeOf(input) === Object.prototype,
    "INVALID_HTTP_INPUT", "命令请求体必须是 JSON 对象");
  const body = input as Record<string, unknown>;
  const requestKey = parseRequestKey(body.requestKey);
  const action = body.action;
  if (action === "SAVE") {
    const expectedVersion = body.expectedVersion === null || body.expectedVersion === undefined ? null : version(Number(body.expectedVersion));
    const proposal = parsePurchaseSaveProposal(body.proposal);
    return { actor, requestKey, action: "SAVE", expectedVersion, proposal };
  }
  requireDomain(action === "APPROVE" || action === "UNAPPROVE" || action === "VOID", "INVALID_HTTP_INPUT", "不支持的进货单动作");
  requireDomain(typeof body.purchaseId === "string", "INVALID_HTTP_INPUT", "缺少进货单编号");
  const purchaseId = entityId("purchase", body.purchaseId);
  const expectedVersion = version(Number(body.expectedVersion));
  if (action === "APPROVE") {
    const hasConfirm = Object.hasOwn(body, "confirmNegativeStock") && body.confirmNegativeStock !== undefined;
    if (hasConfirm) requireDomain(body.confirmNegativeStock === true, "INVALID_HTTP_INPUT", "负库存确认标志无效");
    return { actor, requestKey, action, purchaseId, expectedVersion, ...(hasConfirm ? { confirmNegativeStock: true as const } : {}) };
  }
  requireDomain(!Object.hasOwn(body, "confirmNegativeStock"), "INVALID_HTTP_INPUT", "仅审核动作支持负库存确认标志");
  return { actor, requestKey, action, purchaseId, expectedVersion };
}

export function createPurchaseHttpPlugin(options: PurchaseHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function" || typeof options?.dependencies?.unitOfWork?.transaction !== "function"
    || typeof options?.dependencies?.now !== "function" || typeof options?.dependencies?.newId !== "function") {
    throw new TypeError("Purchase HTTP requires explicit authentication and storage dependencies");
  }
  const service = createPurchaseService(options.dependencies);
  return async function purchaseHttp(app) {
    const { getActor } = installAuthenticatedPlugin(app, {
      authenticate: options.authenticate, mapActor: checkedActor, pragmaNoCache: false, statuses, exactSerialize: exactJson,
      authFailureMessage: "Trusted authentication failed",
      missingContextMessage: "Missing trusted actor",
      domainErrorMessage: (code, status, error) => {
        if (status === 403) return "无权操作进货单";
        if (code in statuses && typeof error.message === "string" && error.message.trim().length > 0 && /[\u4e00-\u9fff]/.test(error.message)) {
          return error.message;
        }
        return "进货单操作被拒绝";
      },
      domainErrorExtra: error => error instanceof NegativeStockError
        ? { negativeStock: { allowNegativeStock: error.allowNegativeStock, shortages: error.shortages } }
        : undefined,
      internalErrorMessage: "进货单请求处理失败",
    });
    app.post("/purchases/commands", { bodyLimit: DOCUMENT_COMMAND_MAX_REQUEST_BYTES }, async (request, reply) => {
      assertNoQuery(request.query);
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const result = await service.execute(parsePurchaseCommand(request.body, getActor(request)));
      return reply.type("application/json").send(exactJson(result));
    });
    app.post("/purchases/batch-approve", { bodyLimit: DOCUMENT_COMMAND_MAX_REQUEST_BYTES }, async (request, reply) => {
      assertNoQuery(request.query);
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const actor = getActor(request);
      requireDomain(actor.role === "ADMIN" || actor.role === "WAREHOUSE", "FORBIDDEN", "进货单仅限管理员与仓库人员审核");
      const batch = parseBatchApproveRequest(request.body);
      const disconnect = trackClientDisconnect(reply.raw);
      try {
        const result = await executeBatchApprove({
          requestKey: batch.requestKey,
          items: batch.items,
          docLabel: "进货单",
          shouldStop: disconnect.isDisconnected,
          approveOne: async (item, itemRequestKey) => {
            const res = await service.execute({
              actor,
              action: "APPROVE",
              requestKey: itemRequestKey,
              purchaseId: entityId("purchase", item.id),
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
    app.get<{ Params: { requestKey: string } }>("/purchases/receipts/:requestKey", async (request, reply) => {
      assertNoQuery(request.query);
      const actor = getActor(request);
      const requestKey = parseRequestKey(request.params.requestKey);
      return reply.type("application/json").send(exactJson(await service.receipt(actor, requestKey)));
    });
  };
}
