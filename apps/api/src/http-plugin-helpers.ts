import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { DomainError, businessDate, entityId, minorAmount, quantity, version, type SalesDraft, type SalesLineRow, type SalesSettlementRow, type SkuSnapshot, type EntityId, type EntityKind, type TransferLineRow } from '../../../packages/domain/src/index.ts';
import { observeRequestStage } from './request-diagnostics.ts';
import type { ActorContext, SalesCommand } from '../../../packages/application/src/sales-service.ts';
import { parseNativeSalesSaveProposal } from '../../../packages/application/src/native-sales-preparation.ts';
import { parseNativeTransferSaveProposal, type TransferActor, type TransferCommand, type TransferDraft } from '../../../packages/application/src/transfer-service.ts';

export interface HttpAuthenticationInput { readonly headers: Readonly<IncomingHttpHeaders>; readonly ip: string; readonly method: string; readonly url: string }
export interface HttpRequestContext<TActor> { actor: TActor | null; readonly controller: AbortController; readonly cleanup: () => void; extraCleanup?: () => Promise<void> | void }
const REQUEST_CTX = Symbol("naijue.httpRequestContext");
type RequestWithCtx<TActor> = FastifyRequest & { [REQUEST_CTX]?: HttpRequestContext<TActor> };
export interface AuthenticatedPluginConfig<TActor> {
  readonly authenticate: (input: HttpAuthenticationInput) => Promise<TActor | null>;
  readonly mapActor?: (actor: TActor) => TActor; readonly authFailureMessage?: string; readonly missingContextMessage?: string;
  readonly pragmaNoCache?: boolean; readonly abortSignal?: boolean;
  readonly statuses: Readonly<Record<string, number>> | ((code: string) => number | undefined);
  readonly domainErrorMessage?: (code: string, status: number, error: DomainError) => string;
  readonly domainErrorExtra?: (error: DomainError) => Record<string, unknown> | undefined;
  readonly beforeDomainError?: (error: unknown, request: FastifyRequest, reply: FastifyReply) => unknown;
  readonly internalErrorMessage: string; readonly jsonTransportErrors?: boolean; readonly exactSerialize?: (value: unknown) => string;
}

export const isJsonContentType = (req: FastifyRequest): boolean => req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() === "application/json";
export const replyUnsupportedMediaType = (reply: FastifyReply) => reply.code(415).send({ error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "Use application/json" } });
export const hasUnexpectedQuery = (q: unknown): boolean => !q || typeof q !== "object" || Array.isArray(q) || Object.keys(q).length > 0;

export function sendTransportError(error: unknown, reply: FastifyReply, internalMessage: string, includeJsonErrors = true) {
  if (includeJsonErrors) {
    const code = (error as { code?: string })?.code;
    if (code === "FST_ERR_CTP_BODY_TOO_LARGE") { observeRequestStage("VALIDATION", { code: "BODY_TOO_LARGE" }); return reply.code(413).send({ error: { code: "BODY_TOO_LARGE", message: "Request body is too large" } }); }
    if (code === "FST_ERR_CTP_INVALID_JSON_BODY" || code === "FST_ERR_CTP_EMPTY_JSON_BODY") { observeRequestStage("VALIDATION", { code: "INVALID_JSON" }); return reply.code(400).send({ error: { code: "INVALID_JSON", message: "A valid JSON body is required" } }); }
    if (code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") { observeRequestStage("VALIDATION", { code: "UNSUPPORTED_MEDIA_TYPE" }); return replyUnsupportedMediaType(reply); }
  }
  observeRequestStage("HANDLER", { code: "INTERNAL_ERROR" });
  return reply.code(500).send({ error: { code: "INTERNAL_ERROR", message: internalMessage } });
}

export function installAuthenticatedPlugin<TActor>(app: FastifyInstance, config: AuthenticatedPluginConfig<TActor>) {
  const { authenticate, mapActor, authFailureMessage, missingContextMessage = "Missing trusted request context", pragmaNoCache = true, abortSignal = false, statuses, domainErrorMessage, domainErrorExtra, beforeDomainError, internalErrorMessage, jsonTransportErrors = true, exactSerialize } = config;
  const send = (reply: FastifyReply, status: number, payload: unknown) => exactSerialize ? reply.code(status).type("application/json").send(exactSerialize(payload)) : reply.code(status).send(payload);
  app.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", "no-store"); if (pragmaNoCache) reply.header("Pragma", "no-cache");
    const controller = new AbortController(); let cleanup = () => {};
    if (abortSignal) {
      const aborted = () => controller.abort(), closed = () => { if (!reply.raw.writableFinished) controller.abort(); };
      request.raw.once("aborted", aborted); reply.raw.once("close", closed);
      cleanup = () => { request.raw.off("aborted", aborted); reply.raw.off("close", closed); };
    }
    const ctx: HttpRequestContext<TActor> = { actor: null, controller, cleanup };
    (request as RequestWithCtx<TActor>)[REQUEST_CTX] = ctx;
    const input = { headers: Object.freeze({ ...request.headers }), ip: request.ip, method: request.method, url: request.url };
    let actor: TActor | null;
    if (authFailureMessage) { try { actor = await authenticate(input); } catch { throw new Error(authFailureMessage); } }
    else actor = await authenticate(input);
    if (actor === null) { observeRequestStage("AUTHENTICATION", { code: "UNAUTHENTICATED" }); return send(reply, 401, { error: { code: "UNAUTHENTICATED", message: "Authentication required" } }); }
    ctx.actor = mapActor ? mapActor(actor) : actor;
  });
  app.addHook("onResponse", async request => {
    const req = request as RequestWithCtx<TActor>, ctx = req[REQUEST_CTX];
    try { await ctx?.extraCleanup?.(); } finally { ctx?.cleanup(); delete req[REQUEST_CTX]; }
  });
  app.setErrorHandler((error, request, reply) => {
    if (beforeDomainError) { const h = beforeDomainError(error, request, reply); if (h !== undefined) return h; }
    if (error instanceof DomainError) {
      const status = typeof statuses === "function" ? statuses(error.code) : (Object.hasOwn(statuses, error.code) ? statuses[error.code] : undefined);
      if (status !== undefined) {
        observeRequestStage("HANDLER", { code: error.code });
        const message = domainErrorMessage ? domainErrorMessage(error.code, status, error) : (status === 403 ? "Access denied" : "Request rejected");
        return send(reply, status, { error: { code: error.code, message, ...(domainErrorExtra?.(error) ?? {}) } });
      }
    }
    return sendTransportError(error, reply, internalErrorMessage, jsonTransportErrors);
  });
  const getContext = (request: FastifyRequest): HttpRequestContext<TActor> & { readonly actor: TActor } => {
    const ctx = (request as RequestWithCtx<TActor>)[REQUEST_CTX]; if (!ctx?.actor) throw new Error(missingContextMessage);
    return ctx as HttpRequestContext<TActor> & { readonly actor: TActor };
  };
  return { getContext, getActor: (request: FastifyRequest): TActor => getContext(request).actor };
}
function invalid(): never { throw new DomainError("INVALID_HTTP_INPUT", "Request does not match the sales HTTP contract"); }
function obj(v: unknown, keys: readonly string[]): Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) invalid();
  const r = v as Record<string, unknown>; if (Object.keys(r).length !== keys.length || !keys.every(k => Object.hasOwn(r, k))) invalid(); return r;
}
const str = (v: unknown): string => { if (typeof v !== "string") invalid(); return v; };
const nstr = (v: unknown): string | null => v === null ? null : str(v);
const int = (v: unknown): number => { if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1) invalid(); return v; };
const tenths = (v: unknown): number | null => v === null ? null : (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 100 ? invalid() : v);
const bool = (v: unknown): boolean => { if (typeof v !== "boolean") invalid(); return v; };
const id = <K extends EntityKind>(kind: K, v: unknown): EntityId<K> => entityId(kind, str(v));
const arr = (v: unknown): unknown[] => { if (!Array.isArray(v)) invalid(); return v; };
const choice = <const T extends string>(v: unknown, vals: readonly T[]): T => { if (typeof v !== "string" || !vals.includes(v as T)) invalid(); return v as T; };
export const parseRequestKey = (v: unknown): string => { const k = str(v); if (!/^[A-Za-z0-9._:-]{1,200}$/.test(k)) invalid(); return k; };
const snap = (v: unknown, ret: boolean): SkuSnapshot => { const r = obj(v, ["productCode", "productName", "colorName", "fitName", "sizeName", "barcode"]), l = ret ? nstr : str; return { productCode: l(r.productCode), productName: l(r.productName), colorName: l(r.colorName), fitName: l(r.fitName), sizeName: l(r.sizeName), barcode: nstr(r.barcode) }; };
const line = (v: unknown, ret: boolean): SalesLineRow => {
  const r = obj(v, ["id", "salesId", "lineNo", "skuId", "quantity", "referencePrice", "dealPrice", "pricingRule", "discountTenths", "zeroConfirmed", "lineAmount", "allocatedDiscount", "isGift", "snapshot", "isCurrent"]);
  if (r.isCurrent !== true) invalid();
  return { id: id("salesLine", r.id), salesId: id("sales", r.salesId), lineNo: int(r.lineNo), skuId: id("sku", r.skuId), quantity: quantity(str(r.quantity)), referencePrice: r.referencePrice === null ? null : minorAmount(str(r.referencePrice)), dealPrice: minorAmount(str(r.dealPrice)), pricingRule: ret && r.pricingRule === null ? null : choice(r.pricingRule, ["UNIT_PRICE", "DISCOUNT"]), discountTenths: tenths(r.discountTenths), zeroConfirmed: ret && r.zeroConfirmed === null ? null : bool(r.zeroConfirmed), lineAmount: minorAmount(str(r.lineAmount)), allocatedDiscount: ret && r.allocatedDiscount === null ? null : minorAmount(str(r.allocatedDiscount)), isGift: ret && r.isGift === null ? null : bool(r.isGift), snapshot: snap(r.snapshot, ret), isCurrent: true };
};
const settlement = (v: unknown, ret: boolean): SalesSettlementRow => {
  const r = obj(v, ["id", "salesId", "lineNo", "paymentAccountId", "paymentMethodId", "direction", "amount"]);
  return { id: id("settlement", r.id), salesId: id("sales", r.salesId), lineNo: int(r.lineNo), paymentAccountId: id("paymentAccount", r.paymentAccountId), paymentMethodId: ret && r.paymentMethodId === null ? null : id("paymentMethod", r.paymentMethodId), direction: choice(r.direction, ["RECEIVE", "REFUND"]), amount: minorAmount(str(r.amount)) };
};
const draft = (v: unknown, ret: boolean): SalesDraft => {
  const r = obj(v, ["header", "lines", "settlements"]), h = obj(r.header, ["id", "number", "businessType", "businessDate", "hallId", "customerId", "salespersonId", "warehouseId", "grossAmount", "orderDiscount", "netDue", "note"]);
  return { header: { id: id("sales", h.id), number: str(h.number), businessType: choice(h.businessType, ["SALE", "RETURN", "EXCHANGE"]), businessDate: businessDate(str(h.businessDate)), hallId: h.hallId === null ? null : id("hall", h.hallId), customerId: id("customer", h.customerId), salespersonId: h.salespersonId === null ? null : id("staff", h.salespersonId), warehouseId: id("warehouse", h.warehouseId), grossAmount: minorAmount(str(h.grossAmount)), orderDiscount: minorAmount(str(h.orderDiscount)), netDue: minorAmount(str(h.netDue)), note: nstr(h.note) }, lines: arr(r.lines).map(x => line(x, ret)), settlements: arr(r.settlements).map(x => settlement(x, ret)) };
};
export function parseSalesCommand(body: unknown, actor: ActorContext): SalesCommand {
  if (body === null || typeof body !== "object" || Array.isArray(body)) invalid();
  const action = choice((body as Record<string, unknown>).action, ["SAVE", "APPROVE", "UNAPPROVE", "VOID"]);
  if (action === "SAVE" && Object.hasOwn(body, "proposal")) {
    const r = obj(body, ["action", "requestKey", "expectedVersion", "proposal"]), proposal = parseNativeSalesSaveProposal(r.proposal), expectedVersion = r.expectedVersion === null ? null : version(int(r.expectedVersion));
    if ((proposal.salesId === null) !== (expectedVersion === null)) invalid();
    return { actor, action, requestKey: parseRequestKey(r.requestKey), expectedVersion, proposal };
  }
  const r = obj(body, ["action", "requestKey", "expectedVersion", action === "SAVE" ? "draft" : "salesId"]), requestKey = parseRequestKey(r.requestKey);
  if (action === "SAVE") { const expectedVersion = r.expectedVersion === null ? null : version(int(r.expectedVersion)); return { actor, action, requestKey, expectedVersion, draft: draft(r.draft, expectedVersion !== null) }; }
  return { actor, action, requestKey, expectedVersion: version(int(r.expectedVersion)), salesId: id("sales", r.salesId) };
}
export const assertNoQuery = (q: unknown): void => { if (q === null || typeof q !== "object" || Array.isArray(q) || Object.keys(q).length !== 0) invalid(); };
const transferLine = (value: unknown, retainUnknown: boolean): TransferLineRow => {
  const r = obj(value, ["id", "transferId", "lineNo", "skuId", "quantity", "snapshot", "isCurrent"]); if (r.isCurrent !== true) invalid();
  return { id: id("transferLine", r.id), transferId: id("transfer", r.transferId), lineNo: int(r.lineNo), skuId: id("sku", r.skuId), quantity: quantity(str(r.quantity)), snapshot: snap(r.snapshot, retainUnknown), isCurrent: true };
};
const transferDraft = (value: unknown, retainUnknown: boolean): TransferDraft => {
  const row = obj(value, ["header", "lines"]), hasResp = row.header && typeof row.header === "object" && Object.hasOwn(row.header, "responsibleStaffId");
  const h = obj(row.header, ["id", "number", "businessDate", "fromWarehouseId", "toWarehouseId", "note", ...(hasResp ? ["responsibleStaffId"] : [])]);
  return { header: { id: id("transfer", h.id), number: str(h.number), businessDate: businessDate(str(h.businessDate)), fromWarehouseId: id("warehouse", h.fromWarehouseId), toWarehouseId: id("warehouse", h.toWarehouseId), note: nstr(h.note), ...(hasResp ? { responsibleStaffId: h.responsibleStaffId === null ? null : id("staff", h.responsibleStaffId) } : {}) }, lines: arr(row.lines).map(v => transferLine(v, retainUnknown)) };
};
export function parseTransferCommand(body: unknown, actor: TransferActor): TransferCommand {
  if (body === null || typeof body !== "object" || Array.isArray(body)) invalid();
  const action = choice((body as Record<string, unknown>).action, ["SAVE", "APPROVE", "UNAPPROVE", "VOID"]);
  if (action === "SAVE" && Object.hasOwn(body, "proposal")) {
    const r = obj(body, ["action", "requestKey", "expectedVersion", "proposal"]), proposal = parseNativeTransferSaveProposal(r.proposal), expectedVersion = r.expectedVersion === null ? null : version(int(r.expectedVersion));
    if ((proposal.transferId === null) !== (expectedVersion === null)) invalid();
    return { actor, action, requestKey: parseRequestKey(r.requestKey), expectedVersion, proposal };
  }
  const r = obj(body, ["action", "requestKey", "expectedVersion", action === "SAVE" ? "draft" : "transferId"]), requestKey = parseRequestKey(r.requestKey);
  if (action === "SAVE") { const expectedVersion = r.expectedVersion === null ? null : version(int(r.expectedVersion)); return { actor, action, requestKey, expectedVersion, draft: transferDraft(r.draft, expectedVersion !== null) }; }
  return { actor, action, requestKey, expectedVersion: version(int(r.expectedVersion)), transferId: id("transfer", r.transferId) };
}
const revision = (v: unknown): boolean => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export const requireOrdinaryDocumentProfile = (v: unknown): void => { if (v !== 'ordinary-v1') throw new DomainError('INVALID_DOCUMENT_LIST_PROFILE', 'Explicit ordinary list profile required'); };
function categoryListWire(value: unknown, ver: unknown): unknown {
  if (ver === 'category-v2' || !value || typeof value !== 'object' || !('items' in value) || !Array.isArray(value.items)) return value;
  return { ...value, items: value.items.map((item: unknown) => { if (!item || typeof item !== 'object' || !('categorySummary' in item)) return item; const { categorySummary, ...legacy } = item; if (ver === 'category-v1' && categorySummary && typeof categorySummary === 'object') { const { categoryCount: _, ...v1 } = categorySummary as Record<string, unknown>; return { ...legacy, categorySummary: v1 }; } return legacy; }) };
}
export function documentListWire(value: unknown, ver: unknown, profile?: 'ordinary-v1', negotiation?: unknown, salesReturnDisplay?: unknown, salesCurrentCategories?: unknown): unknown {
  if (profile === 'ordinary-v1' || (value && typeof value === 'object' && 'profile' in value && value.profile === 'ORDINARY_DOCUMENT_LIST_V1')) {
    requireOrdinaryDocumentProfile(negotiation);
    const row = value && typeof value === 'object' ? value as Record<string, unknown> : null;
    if (!row || row.profile !== 'ORDINARY_DOCUMENT_LIST_V1' || !revision(row.readRevision) || !Array.isArray(row.items) || row.items.some(i => !i || typeof i !== 'object' || i.dataset !== 'LIVE' || i.batchId !== null)) throw new Error('Invalid ordinary page');
    const projected = row.items.map(({ currentPureReturn, currentCategoryNames, ...item }) => ({ ...item, ...(salesReturnDisplay === 'pure-return-v1' && currentPureReturn !== undefined ? { currentPureReturn } : {}), ...(salesCurrentCategories === 'current-v1' && currentCategoryNames !== undefined ? { currentCategoryNames } : {}) }));
    return categoryListWire({ profile: 'ORDINARY_DOCUMENT_LIST_V1', page: row.page, pageSize: row.pageSize, exactTotal: row.exactTotal, readRevision: row.readRevision, items: projected }, ver);
  }
  return categoryListWire(value, ver);
}
export const transferDetailWire = (v: unknown, ver: unknown): unknown => { if (ver === 'category-v2' || !v || typeof v !== 'object' || !('categorySummary' in v)) return v; const { categorySummary: _, ...legacy } = v; return legacy; };
export const salesDetailWire = (v: unknown, ver: unknown): unknown => { if (ver === 'category-v2' || !v || typeof v !== 'object') return v; const { productSummary: _, categorySummary: __, ...legacy } = v as Record<string, unknown>; return legacy; };
export function ordinaryDocumentTotalsWire(value: unknown): unknown {
  const row = value && typeof value === 'object' ? value as Record<string, unknown> : null;
  if (!row || row.profile !== 'ORDINARY_DOCUMENT_TOTALS_V1' || !revision(row.readRevision)) throw new Error('Invalid ordinary totals');
  return { profile: 'ORDINARY_DOCUMENT_TOTALS_V1', readRevision: row.readRevision, exactTotal: row.exactTotal, totals: row.totals };
}
