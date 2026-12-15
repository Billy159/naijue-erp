import type { FastifyPluginAsync } from "fastify";
import type { TransferActor } from "../../../packages/application/src/transfer-ports.ts";
import type { StocktakeCommand, StocktakeListQuery, StocktakeStorePort } from "../../../packages/application/src/stocktake-ports.ts";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { businessDate, entityId } from "../../../packages/domain/src/values.ts";
import { assertNoQuery } from "./input.ts";
import { exactJson } from "./sales-http.ts";
import { installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export interface StocktakeHttpOptions {
  readonly authenticate: (input: HttpAuthenticationInput) => Promise<TransferActor | null>;
  readonly store: StocktakeStorePort;
  readonly enableCommands?: boolean;
}
const statuses: Readonly<Record<string, number>> = {
  FORBIDDEN: 403, NOT_FOUND: 404, INVALID_HTTP_INPUT: 400, INVALID_ID: 400, INVALID_QUANTITY: 400, QUANTITY_OVERFLOW: 422,
  INVALID_BUSINESS_DATE: 400, INVALID_REQUEST_KEY: 400, INVALID_BARCODE: 400, INVALID_QUERY: 400, INVALID_WAREHOUSE: 409,
  DUPLICATE_SKU: 422, EMPTY_DOCUMENT: 422, INVALID_STATE: 409, VERSION_CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409,
  INVENTORY_NOT_READY: 409, INVENTORY_INTEGRITY_FAILED: 500,
};
function checkedActor(value: TransferActor): TransferActor {
  if (!value || typeof value !== "object" || !["ADMIN", "FINANCE", "WAREHOUSE", "SALESPERSON"].includes(value.role)) throw new Error("Invalid trusted authentication result");
  return Object.freeze({ accountId: entityId("account", value.accountId), hallId: value.hallId === null ? null : entityId("hall", value.hallId), role: value.role });
}
function assertStocktakeActor(actor: TransferActor): void {
  if (actor.role !== "ADMIN" && actor.role !== "WAREHOUSE") throw new DomainError("FORBIDDEN", "仅管理员和仓库人员可操作盘点单");
}
function asObject(value: unknown): Record<string, unknown> {
  requireDomain(value !== null && typeof value === "object" && !Array.isArray(value), "INVALID_HTTP_INPUT", "Expected JSON object body");
  return value as Record<string, unknown>;
}
function optString(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  requireDomain(typeof value === "string" && !value.includes("\u0000"), "INVALID_HTTP_INPUT", "Expected valid string");
  return value.trim() || null;
}
function textField(value: unknown): string {
  if (value === undefined || value === null) return "";
  requireDomain(typeof value === "string" && !value.includes("\u0000"), "INVALID_HTTP_INPUT", "文本包含非法控制字符");
  return value;
}
function checkedDate(raw: string): ReturnType<typeof businessDate> {
  const d = businessDate(raw);
  requireDomain(!d.startsWith("0000-"), "INVALID_BUSINESS_DATE", "日期年份无效");
  return d;
}
function optPage(value: unknown, fallback: number, max: number): number {
  if (value === undefined || value === null) return fallback;
  requireDomain(typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= max, "INVALID_QUERY", "分页参数必须为有效正整数");
  return value;
}
export function createStocktakeHttpPlugin(options: StocktakeHttpOptions): FastifyPluginAsync {
  const { authenticate, store } = options;
  return async function stocktakeHttp(app) {
    const { getActor } = installAuthenticatedPlugin(app, {
      authenticate, mapActor: checkedActor, pragmaNoCache: true, statuses, exactSerialize: exactJson,
      authFailureMessage: "Trusted authentication failed", missingContextMessage: "Missing trusted actor",
      domainErrorMessage: (_code, status, err) => /[\u4e00-\u9fff]/.test(err.message) ? err.message : (status === 403 ? "仅管理员和仓库人员可操作盘点单" : "盘点单填写内容有误，请检查后重试"),
      internalErrorMessage: "盘点请求未能完成",
    });
    app.post("/stocktakes/references/query", async (request, reply) => {
      assertNoQuery(request.query); const actor = getActor(request); assertStocktakeActor(actor);
      return reply.send(await store.readReferences(actor));
    });
    app.post("/stocktakes/products/query", async (request, reply) => {
      assertNoQuery(request.query); if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const actor = getActor(request); assertStocktakeActor(actor); const body = asObject(request.body);
      requireDomain(typeof body.warehouseId === "string", "INVALID_ID", "Expected warehouseId");
      return reply.send(await store.readProducts(actor, { warehouseId: body.warehouseId, search: textField(body.search), page: optPage(body.page, 1, 1_000_000), pageSize: optPage(body.pageSize, 20, 50) }));
    });
    app.post("/stocktakes/book-stock/query", async (request, reply) => {
      assertNoQuery(request.query); if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const actor = getActor(request); assertStocktakeActor(actor); const body = asObject(request.body);
      requireDomain(typeof body.warehouseId === "string" && Array.isArray(body.skuIds), "INVALID_HTTP_INPUT", "Expected warehouseId and skuIds");
      const skuIds = (body.skuIds as unknown[]).map(id => { requireDomain(typeof id === "string", "INVALID_ID", "Expected string skuId"); return id; });
      return reply.send({ items: await store.readBookStock(actor, body.warehouseId, skuIds) });
    });
    app.post("/stocktakes/barcode/query", async (request, reply) => {
      assertNoQuery(request.query); if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const actor = getActor(request); assertStocktakeActor(actor); const body = asObject(request.body);
      requireDomain(typeof body.warehouseId === "string" && typeof body.barcode === "string" && !body.barcode.includes("\u0000"), "INVALID_BARCODE", "Expected warehouseId and barcode");
      return reply.send(await store.scanBarcode(actor, body.warehouseId, body.barcode));
    });
    app.post("/stocktakes/query", async (request, reply) => {
      assertNoQuery(request.query); if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const actor = getActor(request); assertStocktakeActor(actor); const body = asObject(request.body);
      const rawStatus = optString(body.status);
      requireDomain(rawStatus === null || rawStatus === "DRAFT" || rawStatus === "APPROVED" || rawStatus === "VOID", "INVALID_HTTP_INPUT", "Invalid status filter");
      const rawWh = optString(body.warehouseId), rawFrom = optString(body.dateFrom), rawTo = optString(body.dateTo);
      const query: StocktakeListQuery = {
        search: textField(body.search), status: rawStatus,
        warehouseId: rawWh === null ? null : entityId("warehouse", rawWh),
        dateFrom: rawFrom === null ? null : checkedDate(rawFrom),
        dateTo: rawTo === null ? null : checkedDate(rawTo),
        page: optPage(body.page, 1, 1_000_000), pageSize: optPage(body.pageSize, 50, 200),
      };
      return reply.send(await store.readList(actor, query));
    });
    app.post("/stocktakes/detail/query", async (request, reply) => {
      assertNoQuery(request.query); if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const actor = getActor(request); assertStocktakeActor(actor); const body = asObject(request.body);
      requireDomain(typeof body.stocktakeId === "string", "INVALID_ID", "Expected stocktakeId");
      return reply.send(await store.readDetail(actor, body.stocktakeId));
    });
    if (options.enableCommands !== false) app.post("/stocktakes/commands", { bodyLimit: 2_097_152 }, async (request, reply) => {
      assertNoQuery(request.query); if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const actor = getActor(request); assertStocktakeActor(actor); const body = asObject(request.body);
      requireDomain(typeof body.requestKey === "string" && !body.requestKey.includes("\u0000"), "INVALID_REQUEST_KEY", "Expected requestKey");
      const action = body.action;
      if (action === "SAVE") {
        const draft = asObject(body.draft);
        requireDomain(Array.isArray(draft.lines), "INVALID_HTTP_INPUT", "Expected stocktake lines array");
        requireDomain(body.expectedVersion === undefined || body.expectedVersion === null || (typeof body.expectedVersion === "number" && Number.isSafeInteger(body.expectedVersion)), "INVALID_HTTP_INPUT", "Expected integer expectedVersion or null");
        const stocktakeId = optString(draft.stocktakeId), expectedVersion = typeof body.expectedVersion === "number" ? body.expectedVersion : null;
        requireDomain(stocktakeId !== null || expectedVersion === null, "VERSION_CONFLICT", "新建盘点单时 expectedVersion 必须为空");
        requireDomain(typeof draft.warehouseId === "string" && typeof draft.businessDate === "string", "INVALID_HTTP_INPUT", "Expected string warehouseId and businessDate");
        const cmd: StocktakeCommand = {
          requestKey: body.requestKey, action: "SAVE", expectedVersion,
          draft: {
            stocktakeId, warehouseId: draft.warehouseId, businessDate: checkedDate(draft.businessDate),
            responsibleStaffId: optString(draft.responsibleStaffId), notes: textField(draft.notes),
            lines: (draft.lines as unknown[]).map(item => {
              const row = asObject(item);
              requireDomain(typeof row.skuId === "string", "INVALID_ID", "Expected string skuId on each stocktake line");
              requireDomain(typeof row.bookQuantity === "string", "INVALID_HTTP_INPUT", "Expected string bookQuantity on each stocktake line");
              requireDomain(typeof row.bookStocktakeSeq === "number" && Number.isSafeInteger(row.bookStocktakeSeq) && row.bookStocktakeSeq >= 0, "INVALID_HTTP_INPUT", "Expected non-negative integer bookStocktakeSeq on each stocktake line");
              requireDomain(typeof row.countedQuantity === "string", "INVALID_QUANTITY", "Expected string countedQuantity on each stocktake line");
              return { skuId: row.skuId, bookQuantity: row.bookQuantity.trim(), bookStocktakeSeq: row.bookStocktakeSeq, countedQuantity: row.countedQuantity.trim(), notes: textField(row.notes) };
            }),
          },
        };
        return reply.send(await store.executeCommand(actor, cmd));
      }
      requireDomain(action === "APPROVE" || action === "UNAPPROVE" || action === "VOID", "INVALID_HTTP_INPUT", "Unsupported stocktake action");
      requireDomain(typeof body.stocktakeId === "string" && typeof body.expectedVersion === "number" && Number.isSafeInteger(body.expectedVersion), "INVALID_HTTP_INPUT", "Expected stocktakeId and integer expectedVersion");
      return reply.send(await store.executeCommand(actor, { requestKey: body.requestKey, action, stocktakeId: body.stocktakeId, expectedVersion: body.expectedVersion }));
    });
  };
}
