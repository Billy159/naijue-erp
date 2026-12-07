import type { FastifyPluginAsync } from 'fastify';
import { SalesSettlementMismatchError, entityId, DomainError } from '../../../packages/domain/src/index.ts';
import { DOCUMENT_COMMAND_MAX_REQUEST_BYTES } from '../../../packages/application/src/shared-primitives.ts';
import { createSalesService, type ActorContext, type SalesDependencies } from '../../../packages/application/src/sales-service.ts';
import { assertNoQuery, parseRequestKey, parseSalesCommand } from './http-plugin-helpers.ts';
import { installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, hasUnexpectedQuery, type HttpAuthenticationInput } from './http-plugin-helpers.ts';
import { createTransferService, type TransferActor, type TransferDependencies } from '../../../packages/application/src/transfer-service.ts';
import { parseTransferCommand } from './http-plugin-helpers.ts';
import { createSalesQueryService, invalidSalesQuery, type SalesQueryDependencies } from '../../../packages/application/src/sales-query-service.ts';
import { createTransferQueryService, invalidTransferQuery, type TransferQueryDependencies } from '../../../packages/application/src/transfer-query-service.ts';
import { CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS, activeCurrentFormRead, checkedCurrentFormActor, parseCurrentFormBarcodeQuery, parseCurrentFormProductQuery, parseCurrentFormProductSkuQuery, parseCurrentFormSkuBatchQuery, parseCurrentSalesReferenceQuery, parseCurrentTransferWarehouseQuery, type CurrentFormPage, type CurrentFormReader, type CurrentFormSavedEditProductTupleV2, type CurrentFormSavedEditSkuBatch, type CurrentFormSavedEditSkuBatchWireV2, type CurrentFormSavedEditSkuTupleV2, type CurrentFormSku } from '../../../packages/application/src/current-form-ports.ts';
import { documentListWire, ordinaryDocumentTotalsWire, requireOrdinaryDocumentProfile, salesDetailWire, transferDetailWire } from './http-plugin-helpers.ts';
import { observeSalesDetailMode } from './request-diagnostics.ts';

export type SalesAuthenticationInput = HttpAuthenticationInput;
export interface SalesHttpOptions { readonly authenticate: (input: SalesAuthenticationInput) => Promise<ActorContext | null>; readonly dependencies: SalesDependencies }
const statuses: Readonly<Record<string, number>> = { RESPONSIBLE_STAFF_UNAVAILABLE: 409, PRODUCT_REFERENCE_UNAVAILABLE: 409, PRODUCT_SIZE_GROUP_MISMATCH: 409, PRODUCT_SPEC_CONFLICT: 409, PRODUCT_DELETED: 409, PRODUCT_NOT_FOUND: 404, PRODUCT_MAINTENANCE_TOO_LARGE: 413, VERSION_STORAGE_OVERFLOW: 422, PRODUCT_EVIDENCE_CAPACITY_EXCEEDED: 409, PRODUCT_EVIDENCE_CAPACITY_NOT_READY: 503, DOCUMENT_BARCODE_SCHEMA_NOT_READY: 503, SALES_PAYLOAD_TOO_LARGE: 413, NATIVE_CATALOGUE_FACTS_UNAVAILABLE: 409, SALES_REFERENCE_UNAVAILABLE: 409, SALES_PRICE_QUOTE_REQUIRED: 409, SALES_DISPLAYED_PRICE_CHANGED: 409, SALES_SNAPSHOT_MISMATCH: 409, BARCODE_UNAVAILABLE: 409, NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE: 409, INVALID_HTTP_INPUT: 400, INVALID_ID: 400, INVALID_QUANTITY: 400, QUANTITY_OVERFLOW: 422, INVALID_MONEY: 400, MONEY_OVERFLOW: 422, MONEY_PRECISION: 422, MONEY_STORAGE_OVERFLOW: 422, INVALID_VERSION: 400, INVALID_BUSINESS_DATE: 400, FORBIDDEN: 403, DESTINATION_SCOPE_FORBIDDEN: 403, DOCUMENT_NOT_FOUND: 404, RECEIPT_NOT_FOUND: 404, VERSION_CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409, INVALID_STATE: 409, UNKNOWN_SETTLEMENT_FACTS: 409, HISTORICAL_SETTLEMENT_FACTS_MISSING: 409, HISTORICAL_HALL_PROVENANCE_REQUIRED: 409, HISTORICAL_SALE_TYPE_CHANGED: 409, HISTORICAL_DISCOUNT_CHANGED: 409, SETTLEMENT_METHOD_MISMATCH: 409, IMMUTABLE_SETTLEMENT_METHOD: 409, HISTORICAL_POSTING_NOT_IMPLEMENTED: 409, INVENTORY_NOT_READY: 409, MISSING_POSTING_PROVENANCE: 409, UNKNOWN_SNAPSHOT_FACTS: 409, BASELINE_COVERAGE_UNKNOWN: 409, INVALID_NUMBER: 422, INVALID_BUSINESS_TYPE: 422, INVALID_DISCOUNT: 422, INVALID_LINES: 422, INVALID_LINE: 422, INVALID_PRICE: 422, SETTLEMENT_LIMIT: 422, INVALID_SETTLEMENT: 422, SETTLEMENT_MISMATCH: 422, INVALID_STOCK_EFFECT: 422, UNKNOWN_PRICING_FACTS: 409, PRODUCT_PRICING_UNAVAILABLE: 409, SKU_UNAVAILABLE: 409, INVALID_SALES_QUANTITY: 422, INVALID_LINE_DISCOUNT: 422, INVALID_ORDER_DISCOUNT: 422, DISCOUNT_PRICE_MISMATCH: 422, INVALID_GIFT_PRICE: 422, ZERO_PRICE_NOT_CONFIRMED: 422, BELOW_MINIMUM_PRICE: 422, LINE_AMOUNT_MISMATCH: 422, INVALID_ALLOCATION_ORDER: 422, INDEPENDENT_RETURN_DISCOUNT: 422, MIXED_SALES_ORDER_DISCOUNT: 422, DISCOUNT_ALLOCATION_MISMATCH: 422, DOCUMENT_AMOUNT_MISMATCH: 422 };
export function exactJson(value: unknown): string { const s = JSON.stringify(value, (_k, v: unknown) => typeof v === "bigint" ? v.toString() : v); if (typeof s !== "string") throw new TypeError("Response must be JSON serializable"); return s; }
const checkedActor = (v: ActorContext): ActorContext => { try { if (!v || typeof v !== "object" || !Object.hasOwn(v, "hallId")) throw new Error(); return Object.freeze({ accountId: entityId("account", v.accountId), hallId: v.hallId === null ? null : entityId("hall", v.hallId) }); } catch { throw new Error("Invalid trusted authentication result"); } };

export function createSalesHttpPlugin(options: SalesHttpOptions): FastifyPluginAsync {
  const deps = options?.dependencies;
  if (typeof options?.authenticate !== "function" || typeof deps?.unitOfWork?.transaction !== "function" || typeof deps?.authorization?.assertAllowed !== "function" || typeof deps?.rules?.assertDraftChange !== "function" || typeof deps?.rules?.assertReferencesAndEconomics !== "function" || typeof deps?.now !== "function" || typeof deps?.newId !== "function") throw new TypeError("Sales HTTP requires explicit trusted authentication, authorization, business rules, and storage providers");
  const service = createSalesService(deps);
  return async function salesHttp(app) {
    const { getActor } = installAuthenticatedPlugin(app, { authenticate: options.authenticate, mapActor: checkedActor, pragmaNoCache: false, statuses, exactSerialize: exactJson, authFailureMessage: "Trusted authentication failed", missingContextMessage: "Missing trusted actor", domainErrorMessage: (_c, s) => s === 403 ? "Access denied" : "Sales request rejected", domainErrorExtra: e => e instanceof SalesSettlementMismatchError ? { settlement: { netDue: e.netDue.toString(), settled: e.settled.toString(), difference: e.difference.toString() } } : undefined, internalErrorMessage: "The request could not be completed" });
    app.post("/sales/commands", { bodyLimit: DOCUMENT_COMMAND_MAX_REQUEST_BYTES }, async (req, rep) => { assertNoQuery(req.query); if (!isJsonContentType(req)) return replyUnsupportedMediaType(rep); return rep.type("application/json").send(exactJson(await service.execute(parseSalesCommand(req.body, getActor(req))))); });
    app.get<{ Params: { requestKey: string } }>("/sales/receipts/:requestKey", async (req, rep) => { assertNoQuery(req.query); return rep.type("application/json").send(exactJson(await service.receipt(getActor(req), parseRequestKey(req.params.requestKey)))); });
  };
}
export type TransferAuthenticationInput = HttpAuthenticationInput;
export interface TransferHttpOptions { readonly authenticate: (input: TransferAuthenticationInput) => Promise<TransferActor | null>; readonly dependencies: TransferDependencies }
const transferStatuses: Readonly<Record<string, number>> = { ...statuses, TRANSFER_PAYLOAD_TOO_LARGE: 413, SAME_WAREHOUSE: 422, EMPTY_DOCUMENT: 422, INVALID_TRANSFER_LINE: 422, FOREIGN_LINE_ID: 422, WAREHOUSE_UNAVAILABLE: 409, TRANSFER_SNAPSHOT_MISMATCH: 409 };
function checkedTransferActor(v: TransferActor): TransferActor {
  try {
    if (!v || typeof v !== "object" || !["accountId", "hallId", "role"].every(k => Object.hasOwn(v, k)) || !["ADMIN", "WAREHOUSE", "SALESPERSON"].includes(v.role)) throw new Error();
    return Object.freeze({ accountId: entityId("account", v.accountId), hallId: v.hallId === null ? null : entityId("hall", v.hallId), role: v.role });
  } catch { throw new Error("Invalid trusted authentication result"); }
}
export function createTransferHttpPlugin(options: TransferHttpOptions): FastifyPluginAsync {
  const deps = options?.dependencies;
  if (typeof options?.authenticate !== "function" || typeof deps?.unitOfWork?.transaction !== "function" || typeof deps?.authorization?.assertAllowed !== "function" || typeof deps?.references?.assertValid !== "function" || typeof deps?.now !== "function" || typeof deps?.newId !== "function") throw new TypeError("Transfer HTTP requires explicit trusted authentication, authorization, reference validation, and storage providers");
  const service = createTransferService(deps);
  return async function transferHttp(app) {
    const { getActor } = installAuthenticatedPlugin(app, { authenticate: options.authenticate, mapActor: checkedTransferActor, pragmaNoCache: false, statuses: transferStatuses, exactSerialize: exactJson, authFailureMessage: "Trusted authentication failed", missingContextMessage: "Missing trusted actor", domainErrorMessage: (c, s) => s === 403 ? "Access denied" : c === "TRANSFER_PAYLOAD_TOO_LARGE" ? "Prepared transfer exceeds the supported payload size" : "Transfer request rejected", internalErrorMessage: "The request could not be completed" });
    app.post("/transfers/commands", { bodyLimit: DOCUMENT_COMMAND_MAX_REQUEST_BYTES }, async (req, rep) => { assertNoQuery(req.query); if (!isJsonContentType(req)) return replyUnsupportedMediaType(rep); return rep.type("application/json").send(exactJson(await service.execute(parseTransferCommand(req.body, getActor(req))))); });
    app.get<{ Params: { requestKey: string } }>("/transfers/receipts/:requestKey", async (req, rep) => { assertNoQuery(req.query); return rep.type("application/json").send(exactJson(await service.receipt(getActor(req), parseRequestKey(req.params.requestKey)))); });
  };
}
export type SalesQueryAuthenticationInput = HttpAuthenticationInput;
export type TransferQueryAuthenticationInput = HttpAuthenticationInput;
export type CurrentFormAuthenticationInput = HttpAuthenticationInput;
export interface SalesQueryHttpOptions { readonly authenticate: (input: HttpAuthenticationInput) => Promise<ActorContext | null>; readonly listProfile?: "ordinary-v1"; readonly ordinaryHistory?: true; readonly dependencies: SalesQueryDependencies }
export interface TransferQueryHttpOptions { readonly authenticate: (input: HttpAuthenticationInput) => Promise<TransferActor | null>; readonly listProfile?: "ordinary-v1"; readonly ordinaryHistory?: true; readonly dependencies: TransferQueryDependencies }
export interface CurrentFormHttpOptions { readonly routeScope?: "BARCODE_ONLY"; readonly authenticate: (input: HttpAuthenticationInput) => Promise<ActorContext | null>; readonly reader: CurrentFormReader }

const docStatuses: Readonly<Record<string, number>> = {
  SALES_HISTORY_UNAVAILABLE: 503, TRANSFER_HISTORY_UNAVAILABLE: 503, ORDINARY_DOCUMENTS_NOT_READY: 503,
  ORDINARY_READ_CHANGED: 409, DOCUMENT_READ_CHANGED: 409, INVALID_DOCUMENT_LIST_PROFILE: 400,
  INVALID_SALES_QUERY: 400, INVALID_TRANSFER_QUERY: 400, FORBIDDEN: 403, DOCUMENT_NOT_FOUND: 404,
  SALES_READ_TOO_LARGE: 413, TRANSFER_READ_TOO_LARGE: 413, SALES_READ_ABORTED: 408, TRANSFER_READ_ABORTED: 408,
};
export function createSalesQueryHttpPlugin(options: SalesQueryHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Sales query HTTP requires explicit trusted authentication");
  const service = createSalesQueryService(options.dependencies);
  return async app => {
    const { getContext } = installAuthenticatedPlugin(app, { authenticate: options.authenticate, abortSignal: true, statuses: docStatuses, authFailureMessage: "Trusted sales query authentication failed", missingContextMessage: "Missing trusted sales query context", domainErrorMessage: (_c, s) => s === 403 ? "Access denied" : "Sales read rejected", internalErrorMessage: "The sales read could not be completed" });
    for (const [url, read] of [["/sales/totals/query", service.readTotals], ["/sales/query", service.readList], ["/sales/references/query", service.readReferences], ["/sales/detail/query", service.readDetail], ["/sales/history/query", service.readHistory]] as const) {
      if (options.listProfile === "ordinary-v1" && options.ordinaryHistory !== true && url === "/sales/history/query") continue;
      app.post(url, { bodyLimit: 65_536 }, async (req, rep) => {
        if (hasUnexpectedQuery(req.query)) invalidSalesQuery();
        if (!isJsonContentType(req)) return replyUnsupportedMediaType(rep);
        const { actor, controller } = getContext(req);
        if (options.listProfile === "ordinary-v1" && (url === "/sales/query" || url === "/sales/totals/query")) requireOrdinaryDocumentProfile(req.headers["x-naijue-document-list"]);
        const detail = url === "/sales/detail/query", reqMode = detail && options.listProfile === "ordinary-v1" ? req.headers["x-naijue-sales-detail"] : undefined;
        const mode = reqMode === "view-v1" ? "VIEW" : reqMode === "edit-v1" && options.dependencies.reader.readEditDetail ? "EDIT" : "FULL";
        if (detail) observeSalesDetailMode(mode);
        const res = detail ? await service.readDetail(actor, req.body, controller.signal, mode) : await read(actor, req.body, controller.signal);
        return rep.type("application/json").send(exactJson(url === "/sales/query" ? documentListWire(res, req.headers["x-naijue-document-summary"], options.listProfile, req.headers["x-naijue-document-list"], req.headers["x-naijue-sales-return-display"], req.headers["x-naijue-sales-list-categories"]) : url === "/sales/totals/query" ? ordinaryDocumentTotalsWire(res) : detail ? salesDetailWire(res, req.headers["x-naijue-document-summary"]) : res));
      });
    }
  };
}
export function createTransferQueryHttpPlugin(options: TransferQueryHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Transfer query HTTP requires explicit trusted authentication");
  const service = createTransferQueryService(options.dependencies);
  return async app => {
    const { getContext } = installAuthenticatedPlugin(app, { authenticate: options.authenticate, abortSignal: true, statuses: docStatuses, authFailureMessage: "Trusted transfer query authentication failed", missingContextMessage: "Missing trusted transfer query context", domainErrorMessage: (_c, s) => s === 403 ? "Access denied" : "Transfer read rejected", internalErrorMessage: "The transfer read could not be completed" });
    for (const [url, read] of [["/transfers/totals/query", service.readTotals], ["/transfers/history/query", service.readHistory], ["/transfers/query", service.readList], ["/transfers/detail/query", service.readDetail], ["/transfers/warehouses/query", service.readWarehouses]] as const) {
      if (options.listProfile === "ordinary-v1" && options.ordinaryHistory !== true && url === "/transfers/history/query") continue;
      app.post(url, { bodyLimit: 65_536 }, async (req, rep) => {
        if (hasUnexpectedQuery(req.query)) invalidTransferQuery();
        if (!isJsonContentType(req)) return replyUnsupportedMediaType(rep);
        const { actor, controller } = getContext(req);
        if (options.listProfile === "ordinary-v1" && (url === "/transfers/query" || url === "/transfers/totals/query")) requireOrdinaryDocumentProfile(req.headers["x-naijue-document-list"]);
        const catDetail = options.listProfile === "ordinary-v1" && url === "/transfers/detail/query" && req.headers["x-naijue-document-list"] === "ordinary-v1" && req.headers["x-naijue-document-summary"] === "category-v2";
        const res = catDetail ? await service.readDetail(actor, req.body, controller.signal, true) : await read(actor, req.body, controller.signal);
        return rep.type("application/json").send(exactJson(url === "/transfers/query" ? documentListWire(res, req.headers["x-naijue-document-summary"], options.listProfile, req.headers["x-naijue-document-list"]) : url === "/transfers/totals/query" ? ordinaryDocumentTotalsWire(res) : url === "/transfers/detail/query" ? transferDetailWire(res, req.headers["x-naijue-document-summary"]) : res));
      });
    }
  };
}
export function currentCustomerRecommendationWire(v: unknown, kind: unknown, version: unknown): unknown {
  if ((kind !== "customer" && kind !== "warehouse") || version === (kind === "customer" ? "customer-v1" : "warehouse-v1") || !v || typeof v !== "object" || Array.isArray(v)) return v;
  const { recommendationAvailability: _a, items, ...legacy } = v as Record<string, unknown>;
  return { ...legacy, items: Array.isArray(items) ? items.map(i => { if (!i || typeof i !== "object" || Array.isArray(i)) return i; const { isRecommended: _r, ...rest } = i; return rest; }) : items };
}
export function encodeCurrentFormSavedEditSkuBatchWireV2(value: CurrentFormSavedEditSkuBatch): CurrentFormSavedEditSkuBatchWireV2 {
  const keys = (inp: unknown, exp: readonly string[]) => { if (!inp || typeof inp !== "object" || Array.isArray(inp) || Object.keys(inp).length !== exp.length || exp.some(k => !Object.hasOwn(inp, k))) throw new TypeError("Invalid saved-edit domain response"); };
  keys(value, ["version", "skus", "products"]); if (value.version !== 1 || !Array.isArray(value.skus) || !Array.isArray(value.products)) throw new TypeError("Invalid saved-edit domain revision");
  const skus = value.skus.map((r): CurrentFormSavedEditSkuTupleV2 => { keys(r, CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS); return Object.freeze(CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS.map(k => r[k])) as unknown as CurrentFormSavedEditSkuTupleV2; });
  const products = value.products.map((r): CurrentFormSavedEditProductTupleV2 => { if (r.state === "ELIGIBLE") { keys(r, ["productId", "state", "sizeGroupId"]); return Object.freeze([r.productId, r.state, r.sizeGroupId] as const); } keys(r, ["productId", "state"]); if (r.state !== "UNAVAILABLE") throw new TypeError("Invalid saved-edit product state"); return Object.freeze([r.productId, r.state] as const); });
  return Object.freeze({ version: 2, skus: Object.freeze(skus), products: Object.freeze(products) });
}
const cfStatuses: Readonly<Record<string, number>> = { INVALID_CURRENT_FORM_QUERY: 400, FORBIDDEN: 403, SKU_UNAVAILABLE: 409, CURRENT_FORM_READ_ABORTED: 408, CURRENT_FORM_READ_UNAVAILABLE: 503 };
export function createCurrentFormHttpPlugin(options: CurrentFormHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Current form HTTP requires explicit trusted authentication");
  if ("routeScope" in options && (!Object.hasOwn(options, "routeScope") || options.routeScope !== "BARCODE_ONLY")) throw new TypeError("Explicit barcode-only route selector required");
  const barcodeOnly = options.routeScope === "BARCODE_ONLY", reader = options.reader;
  if (!reader || [reader.readSalesReferences, reader.readTransferWarehouses, reader.readProducts, reader.readProductSkus, reader.readSkuBatch].some(m => typeof m !== "function")) throw new TypeError("Current form HTTP requires an explicit trusted reader");
  const sales = reader.readSalesReferences.bind(reader), warehouses = reader.readTransferWarehouses.bind(reader), products = reader.readProducts.bind(reader), skus = reader.readProductSkus.bind(reader), batch = reader.readSkuBatch.bind(reader), barcode = reader.readBarcode?.bind(reader), savedEditBatch = reader.readSavedEditSkuBatch?.bind(reader);
  const routes: readonly (readonly [string, (a: ActorContext, b: unknown, s: AbortSignal) => Promise<unknown>])[] = [
    ["/current-form/sales-references/query", (a, b, s) => sales(a, parseCurrentSalesReferenceQuery(b), s)],
    ["/current-form/transfer-warehouses/query", (a, b, s) => warehouses(a, parseCurrentTransferWarehouseQuery(b), s)],
    ["/current-form/products/query", (a, b, s) => products(a, parseCurrentFormProductQuery(b), s)],
    ["/current-form/product-skus/query", (a, b, s) => skus(a, parseCurrentFormProductSkuQuery(b), s)],
    ["/current-form/sku-batch/query", (a, b, s) => batch(a, parseCurrentFormSkuBatchQuery(b), s)],
    ["/current-form/saved-edit-sku-batch-v2/query", async (a, b, s) => { const q = parseCurrentFormSkuBatchQuery(b); if (!savedEditBatch) throw new DomainError("CURRENT_FORM_READ_UNAVAILABLE", "Explicit saved-edit metadata reader unavailable"); return encodeCurrentFormSavedEditSkuBatchWireV2(await savedEditBatch(a, q, s)); }],
    ["/current-form/barcode/query", (a, b, s) => { const q = parseCurrentFormBarcodeQuery(b); if (barcodeOnly && (q.context.kind === "SALES_DRAFT" || q.context.kind === "TRANSFER_DRAFT")) throw new DomainError("INVALID_CURRENT_FORM_QUERY", "This host requires complete warehouse scope"); if (!barcode) throw new DomainError("CURRENT_FORM_READ_UNAVAILABLE", "Explicit current barcode reader unavailable"); return barcode(a, q, s); }],
  ];
  return async app => {
    const { getContext } = installAuthenticatedPlugin(app, { authenticate: options.authenticate, mapActor: checkedCurrentFormActor, abortSignal: true, statuses: cfStatuses, authFailureMessage: "Trusted current form authentication failed", missingContextMessage: "Missing trusted current form context", domainErrorMessage: (_c, s) => s === 403 ? "Access denied" : "Current form read rejected", internalErrorMessage: "The current form read could not be completed" });
    for (const [url, read] of routes) {
      if (barcodeOnly && url !== "/current-form/barcode/query") continue;
      app.post(url, { bodyLimit: 65_536 }, async (req, rep) => {
        if (hasUnexpectedQuery(req.query)) throw new DomainError("INVALID_CURRENT_FORM_QUERY", "Unexpected query parameters");
        if (!isJsonContentType(req)) return replyUnsupportedMediaType(rep);
        const { actor, controller } = getContext(req); activeCurrentFormRead(controller.signal);
        if (url === "/current-form/product-skus/query" && req.headers["x-naijue-current-form-sku-fit"] === "canonical-v1") {
          const page: CurrentFormPage<CurrentFormSku> = await skus(actor, parseCurrentFormProductSkuQuery(req.body), controller.signal, true); activeCurrentFormRead(controller.signal);
          if (page.items.every(r => typeof r.standardFit === "boolean" && /^[0-9a-f-]{36}$/.test(r.id))) rep.header("x-naijue-standard-fit-skus", page.items.filter(r => r.standardFit === true).map(r => r.id).join(",") || "-");
          return rep.type("application/json").send(exactJson({ ...page, items: page.items.map(({ standardFit: _, ...r }) => r) }));
        }
        const self = url === "/current-form/sales-references/query" && req.headers["x-naijue-current-form-salesperson"] === "self-v1";
        const res = self ? await sales(actor, parseCurrentSalesReferenceQuery(req.body), controller.signal, "AUTHENTICATED_SELF") : await read(actor, req.body, controller.signal);
        activeCurrentFormRead(controller.signal);
        return rep.type("application/json").send(exactJson(url === "/current-form/sales-references/query" ? currentCustomerRecommendationWire(res, (req.body as { kind?: unknown })?.kind, req.headers["x-naijue-current-form-recommendation"]) : res));
      });
    }
  };
}
