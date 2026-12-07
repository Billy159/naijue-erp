import type { SalesDocument, SalesDraft, SalesLineRow, SalesSettlementRow, SalesHeaderRow } from '../../domain/src/index.ts';
import { requireDomain, DomainError } from '../../domain/src/index.ts';
import { entityId, minorAmount, multiplyMoney, version, type EntityId, type MinorAmount } from '../../domain/src/index.ts';
import type { ActorContext, SalesAction, SalesAuthorization, SalesCurrentIdentity, SalesAuditValues, SalesBusinessRules, SalesTransaction, OperationReceiptRow, SalesAuditRow } from './sales-service.ts';
import type { SkuRow } from '../../domain/src/index.ts';
import { allocateSalesDiscount, discountUnitPrice } from '../../domain/src/index.ts';
import { canonicalRequestValue } from './shared-primitives.ts';

export interface HistoricalSalesHallEvidenceV1 { readonly format_version: "HISTORICAL_SALES_HALL_EVIDENCE_V1"; readonly basis: "ORIGINAL" | "MIGRATION_DERIVED" | "PENDING_REVIEW"; readonly original_hall_id: string | null; readonly selected_hall_id: string | null; readonly warehouse_id: string; readonly warehouse_hall_id_at_capture: string | null; readonly warehouse_version: number | null; readonly captured_at: string | null; readonly has_difference: boolean; readonly review_required: boolean }
export interface HistoricalHallSourceCapture { readonly capture_evidence_sha256: string; readonly source_namespace: string; readonly warehouse_source_key: string; readonly runtime_warehouse_id: string; readonly source_native_version: number | null; readonly effective_version: number; readonly runtime_hall_ids: readonly string[]; readonly captured_at: string; readonly transaction_snapshot: string; readonly relation_basis: string }
export interface HistoricalHallEvidenceReference { readonly evidence_sha256: string; readonly record_key: string }
export interface HistoricalHallMigrationDecision { readonly basis: "USER_APPROVED_NEW_WAREHOUSE_HALL"; readonly decision_ref: string; readonly evidence_sha256: string; readonly source_refs: readonly { readonly file_sha256: string; readonly sheet: string | null; readonly row: number }[] }
export type HistoricalSalesHallEvidenceV2 = { readonly format_version: "HISTORICAL_SALES_HALL_EVIDENCE_V2"; readonly basis: "MIGRATION_DERIVED"; readonly original_hall_id: null; readonly selected_hall_id: string; readonly warehouse_id: string; readonly has_difference: boolean; readonly review_required: boolean; readonly target_snapshot: { readonly warehouse_id: string; readonly hall_id: string; readonly version: number; readonly captured_at: string } } & ({ readonly source_capture: HistoricalHallSourceCapture; readonly identity_bridge: HistoricalHallEvidenceReference; readonly resolution: HistoricalHallEvidenceReference | null; readonly migration_decision?: never } | { readonly source_capture: null; readonly identity_bridge: null; readonly resolution: null; readonly migration_decision: HistoricalHallMigrationDecision });
export type HistoricalSalesHallEvidence = HistoricalSalesHallEvidenceV1 | HistoricalSalesHallEvidenceV2;

const V1_KEYS = ["format_version", "basis", "original_hall_id", "selected_hall_id", "warehouse_id", "warehouse_hall_id_at_capture", "warehouse_version", "captured_at", "has_difference", "review_required"];
const uuid = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const closed = (v: unknown, fields: readonly string[]): v is Record<string, any> => v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype && Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v, k));
const fail = (ok: unknown, code: string): void => { if (!ok) throw Error(code); };
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(v);
const digest = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const ver = (v: unknown, min: number) => Number.isSafeInteger(v) && Number(v) >= min && Number(v) <= 2147483647;
const ref = (v: unknown) => closed(v, ["evidence_sha256", "record_key"]) && digest(v.evidence_sha256) && text(v.record_key);
const freeze = <T>(v: T): T => { if (v && typeof v === "object") { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };
function capturedInstant(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.exec(v);
  if (!m || !Number.isFinite(Date.parse(v))) return false;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number), leap = y! % 4 === 0 && (y! % 100 !== 0 || y! % 400 === 0);
  return y! > 0 && mo! >= 1 && mo! <= 12 && d! >= 1 && d! <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo! - 1]! && h! < 24 && mi! < 60 && s! < 60;
}
function parseV1(value: unknown): HistoricalSalesHallEvidenceV1 {
  fail(closed(value, V1_KEYS), "HISTORICAL_HALL_EVIDENCE_SHAPE"); const v = value as Record<string, any>;
  fail(v.format_version === "HISTORICAL_SALES_HALL_EVIDENCE_V1" && ["ORIGINAL", "MIGRATION_DERIVED", "PENDING_REVIEW"].includes(v.basis) && uuid(v.warehouse_id) && [v.original_hall_id, v.selected_hall_id, v.warehouse_hall_id_at_capture].every(x => x === null || uuid(x)) && typeof v.has_difference === "boolean" && typeof v.review_required === "boolean", "HISTORICAL_HALL_EVIDENCE_SHAPE");
  const cap = v.warehouse_version !== null || v.captured_at !== null;
  fail(cap ? Number.isSafeInteger(v.warehouse_version) && v.warehouse_version > 0 && v.warehouse_version <= 2147483647 && capturedInstant(v.captured_at) : v.warehouse_hall_id_at_capture === null, "HISTORICAL_HALL_CAPTURE_REQUIRED");
  if (v.basis === "ORIGINAL") fail(v.original_hall_id !== null && v.selected_hall_id === v.original_hall_id && v.has_difference === (v.warehouse_hall_id_at_capture !== null && v.original_hall_id !== v.warehouse_hall_id_at_capture) && v.review_required === (v.has_difference || v.warehouse_hall_id_at_capture === null), "HISTORICAL_HALL_ORIGINAL_CONFLICT");
  else if (v.basis === "MIGRATION_DERIVED") fail(v.original_hall_id === null && v.warehouse_hall_id_at_capture !== null && v.selected_hall_id === v.warehouse_hall_id_at_capture && !v.has_difference && !v.review_required && cap, "HISTORICAL_HALL_DERIVATION_INVALID");
  else fail(v.original_hall_id === null && v.selected_hall_id === null && v.warehouse_hall_id_at_capture === null && !v.has_difference && v.review_required, "HISTORICAL_HALL_PENDING_INVALID");
  return Object.freeze({ ...v }) as HistoricalSalesHallEvidenceV1;
}
export function parseHistoricalSalesHallEvidence(value: unknown): HistoricalSalesHallEvidence {
  if (value && typeof value === "object" && Object.hasOwn(value, "format_version") && (value as { format_version?: unknown }).format_version === "HISTORICAL_SALES_HALL_EVIDENCE_V1") return parseV1(value);
  const hasDecision = value !== null && typeof value === "object" && Object.hasOwn(value, "migration_decision");
  fail(closed(value, ["format_version", "basis", "original_hall_id", "selected_hall_id", "warehouse_id", "target_snapshot", "source_capture", "identity_bridge", "resolution", "has_difference", "review_required", ...(hasDecision ? ["migration_decision"] : [])]), "HISTORICAL_HALL_EVIDENCE_SHAPE");
  const v = value as Record<string, any>, t = v.target_snapshot;
  fail(v.format_version === "HISTORICAL_SALES_HALL_EVIDENCE_V2" && v.basis === "MIGRATION_DERIVED" && v.original_hall_id === null && uuid(v.selected_hall_id) && uuid(v.warehouse_id) && typeof v.has_difference === "boolean" && typeof v.review_required === "boolean", "HISTORICAL_HALL_EVIDENCE_SHAPE");
  fail(closed(t, ["warehouse_id", "hall_id", "version", "captured_at"]) && t.warehouse_id === v.warehouse_id && t.hall_id === v.selected_hall_id && ver(t.version, 1) && capturedInstant(t.captured_at), "HISTORICAL_HALL_TARGET_SNAPSHOT_INVALID");
  if (hasDecision) {
    const d = v.migration_decision;
    fail(v.source_capture === null && v.identity_bridge === null && v.resolution === null && v.has_difference === false && v.review_required === false && closed(d, ["basis", "decision_ref", "evidence_sha256", "source_refs"]) && d.basis === "USER_APPROVED_NEW_WAREHOUSE_HALL" && text(d.decision_ref) && digest(d.evidence_sha256) && Array.isArray(d.source_refs) && d.source_refs.length > 0 && d.source_refs.length <= 100 && d.source_refs.every((r: unknown) => closed(r, ["file_sha256", "sheet", "row"]) && r.file_sha256 === d.evidence_sha256 && (r.sheet === null || text(r.sheet)) && ver(r.row, 1)) && new Set(d.source_refs.map((r: { file_sha256: string; sheet: string | null; row: number }) => JSON.stringify([r.file_sha256, r.sheet, r.row]))).size === d.source_refs.length, "HISTORICAL_HALL_MIGRATION_DECISION_INVALID");
    return freeze(structuredClone(v)) as HistoricalSalesHallEvidenceV2;
  }
  const c = v.source_capture;
  fail(closed(c, ["capture_evidence_sha256", "source_namespace", "warehouse_source_key", "runtime_warehouse_id", "source_native_version", "effective_version", "runtime_hall_ids", "captured_at", "transaction_snapshot", "relation_basis"]) && digest(c.capture_evidence_sha256) && text(c.source_namespace) && text(c.warehouse_source_key) && uuid(c.runtime_warehouse_id) && (c.source_native_version === null || ver(c.source_native_version, 0)) && ver(c.effective_version, 0) && Array.isArray(c.runtime_hall_ids) && c.runtime_hall_ids.length >= 1 && c.runtime_hall_ids.length <= 100 && c.runtime_hall_ids.every(uuid) && new Set(c.runtime_hall_ids).size === c.runtime_hall_ids.length && capturedInstant(c.captured_at) && text(c.transaction_snapshot) && text(c.relation_basis), "HISTORICAL_HALL_SOURCE_CAPTURE_SHAPE");
  fail(ref(v.identity_bridge) && (v.resolution === null || ref(v.resolution)), "HISTORICAL_HALL_EVIDENCE_REFERENCE_INVALID");
  const diff = c.runtime_hall_ids.length > 1;
  fail(v.has_difference === diff && v.review_required === (diff && v.resolution === null) && (!diff ? v.resolution === null : true), "HISTORICAL_HALL_RESOLUTION_REQUIRED");
  return freeze(structuredClone(v)) as HistoricalSalesHallEvidenceV2;
}
function validId(kind: "account" | "staff" | "hall", value: unknown): boolean {
  try { return typeof value === "string" && entityId(kind, value) === value; } catch { return false; }
}
export function assertSalesActionAllowed(actor: ActorContext, action: SalesAction,
  document: SalesDocument | SalesDraft, identity: SalesCurrentIdentity | undefined, mode: "COMMAND" | "RECEIPT" = "COMMAND"): void {
  requireDomain(identity && validId("account", actor.accountId) && identity.accountId === actor.accountId
    && validId("staff", identity.staffId) && identity.loginEnabled === true && identity.employmentStatus === "在职"
    && ["ADMIN", "WAREHOUSE", "SALESPERSON"].includes(identity.role)
    && identity.hallId === actor.hallId
    && (identity.hallId === null ? identity.hallEnabled === null : validId("hall", identity.hallId) && identity.hallEnabled === true),
  "FORBIDDEN", "Current account is not authorized for sales actions");
  requireDomain(["SAVE", "APPROVE", "UNAPPROVE", "VOID"].includes(action), "FORBIDDEN", "Unsupported sales action");
  if (identity.role !== "SALESPERSON") return;
  requireDomain(identity.hallId !== null && document.header.hallId === identity.hallId,
    "FORBIDDEN", "Salesperson actions require their current hall");
  requireDomain(action !== "UNAPPROVE", "FORBIDDEN", "Salespeople cannot unapprove sales");
  if (mode === "RECEIPT") return;
  if ("status" in document.header) {
    requireDomain(document.header.createdByAccountId === actor.accountId,
      "FORBIDDEN", "Salespeople can only operate on stored documents created by their own account");
  } else {
    requireDomain(action === "SAVE", "FORBIDDEN", "Salespeople can approve or void only a stored document created by their own account");
  }
}

export function createSalesActionAuthorization(): SalesAuthorization {
  return Object.freeze<SalesAuthorization>({ async assertAllowed(actor, action, document, tx, mode = "COMMAND") {
    requireDomain(tx && typeof tx.getCurrentSalesIdentity === "function", "FORBIDDEN", "Sales action policy requires the command transaction");
    const identity = await tx.getCurrentSalesIdentity(actor.accountId);
    assertSalesActionAllowed(actor, action, document, identity, mode);
  } });
}
const headerFields = ["createdByStaffId", "approvedByStaffId", "responsibleStaffId", "number", "businessType", "businessDate", "hallId", "salespersonId", "customerId", "warehouseId", "status", "grossAmount", "orderDiscount", "netDue", "note", "updatedAt", "approvedByAccountId", "approvedAt"] as const;
const lineFields = ["id", "salesId", "lineNo", "skuId", "quantity", "referencePrice", "dealPrice", "pricingRule", "discountTenths", "zeroConfirmed", "lineAmount", "allocatedDiscount", "isGift", "isCurrent"] as const;
const snapFields = ["productCode", "productName", "colorName", "fitName", "sizeName", "barcode"] as const;
const settleFields = ["id", "salesId", "lineNo", "paymentAccountId", "paymentMethodId", "direction", "amount"] as const;

export const sameSalesLine = (l: SalesLineRow, r: SalesLineRow): boolean => lineFields.every(f => l[f] === r[f]) && snapFields.every(f => l.snapshot[f] === r.snapshot[f]);
export const sameSalesSettlementFacts = (l: SalesSettlementRow, r: SalesSettlementRow): boolean => settleFields.every(f => f === "lineNo" || l[f] === r[f]);
export const sameSalesSettlement = (l: SalesSettlementRow, r: SalesSettlementRow): boolean => settleFields.every(f => l[f] === r[f]);

export function salesChangeEvidence(prev: SalesDocument | undefined, next: SalesDocument): { readonly before: SalesAuditValues | null; readonly after: SalesAuditValues } {
  const changedHeaders = headerFields.filter(f => prev === undefined || prev.header[f] !== next.header[f]);
  const oldLines = new Map(prev?.lines.map(l => [l.id, l]) ?? []), changedLines = new Set(next.lines.filter(l => { const o = oldLines.get(l.id); return o === undefined || !sameSalesLine(o, l); }).map(l => l.id));
  const oldS = new Map(prev?.settlements.map(r => [r.id, r]) ?? []), nextS = new Map(next.settlements.map(r => [r.id, r]));
  const changedS = new Set(next.settlements.filter(r => { const o = oldS.get(r.id); return o === undefined || !sameSalesSettlement(o, r); }).map(r => r.id));
  for (const r of prev?.settlements ?? []) if (!nextS.has(r.id)) changedS.add(r.id);
  const values = (doc: SalesDocument): SalesAuditValues => ({
    header: { version: doc.header.version, ...Object.fromEntries(changedHeaders.map(f => [f, doc.header[f]])) },
    lines: doc.lines.filter(l => changedLines.has(l.id)).map(({ salesId: _, snapshot: s, ...rest }) => ({ ...rest, snapshot: { productCode: s.productCode, productName: s.productName, colorName: s.colorName, fitName: s.fitName, sizeName: s.sizeName, barcode: s.barcode } })),
    settlements: doc.settlements.filter(r => changedS.has(r.id)).map(({ id, salesId, lineNo, paymentAccountId, paymentMethodId, direction, amount }) => ({ id, salesId, lineNo, paymentAccountId, paymentMethodId, direction, amount })),
  });
  return { before: prev ? values(prev) : null, after: values(next) };
}
export interface ProductSalesPricingFacts { readonly id: EntityId<"product">; readonly enabled: boolean; readonly referencePrice: MinorAmount | null; readonly minimumPrice: MinorAmount | null }
export interface SalesRuleFactResolver { sku(skuId: EntityId<"sku">): Pick<SkuRow, "id" | "productId" | "enabled"> | undefined; productPricing(productId: EntityId<"product">): ProductSalesPricingFacts | undefined; assertDocumentReferences(document: SalesDraft | SalesDocument): void }
export const sameSalesLinePricingFacts = (left: SalesLineRow, right: SalesLineRow): boolean => sameSalesLine(left, { ...right, lineNo: left.lineNo });
export function allocateCurrentSalesDiscount(lines: readonly Pick<SalesLineRow, "quantity" | "lineAmount">[], discount: MinorAmount): readonly MinorAmount[] {
  if (lines.some(l => l.quantity < 0n)) {
    requireDomain(lines.some(l => l.quantity > 0n), "INVALID_SALES_QUANTITY", "A new SALE needs a positive row; negative-only documents use the existing return/exchange types");
    requireDomain(discount === 0n, "MIXED_SALES_ORDER_DISCOUNT", "New mixed sales cannot use a whole-document discount");
    return lines.map(() => minorAmount("0"));
  }
  return allocateSalesDiscount(lines.map(l => l.lineAmount), discount);
}
const validPrice = (v: unknown): v is MinorAmount | null => v === null || (typeof v === "bigint" && v >= 0n);
function checkPricing(line: SalesLineRow, product: ProductSalesPricingFacts, preservedAlloc = false): void {
  requireDomain((line.pricingRule === "UNIT_PRICE" || line.pricingRule === "DISCOUNT") && typeof line.isGift === "boolean" && (line.allocatedDiscount !== null || preservedAlloc) && typeof line.zeroConfirmed === "boolean", "UNKNOWN_PRICING_FACTS", "Pricing, gift, discount allocation and zero confirmation must be explicit");
  requireDomain(line.dealPrice >= 0n && validPrice(line.referencePrice), "INVALID_PRICE", "Deal and reference prices must be nonnegative exact minor units");
  if (line.pricingRule === "UNIT_PRICE") requireDomain(line.discountTenths === null, "INVALID_LINE_DISCOUNT", "A direct unit price cannot carry an entered discount");
  else {
    requireDomain(typeof line.discountTenths === "number" && Number.isInteger(line.discountTenths) && line.discountTenths >= 0 && line.discountTenths <= 100, "INVALID_LINE_DISCOUNT", "Discount mode requires explicit integer tenths from 0 through 100");
    if (!line.isGift) requireDomain(line.referencePrice !== null && discountUnitPrice(line.referencePrice, line.discountTenths) === line.dealPrice, "DISCOUNT_PRICE_MISMATCH", "Deal price must equal half-up reference-snapshot discount before quantity multiplication");
  }
  requireDomain(!line.isGift || line.dealPrice === 0n, "INVALID_GIFT_PRICE", "Gift unit price must be zero");
  if (!line.isGift) {
    requireDomain(line.dealPrice !== 0n || line.zeroConfirmed === true, "ZERO_PRICE_NOT_CONFIRMED", "An ordinary zero-price line needs explicit confirmation");
    requireDomain(product.minimumPrice === null || line.dealPrice >= product.minimumPrice, "BELOW_MINIMUM_PRICE", "Zero confirmation does not bypass the product minimum price");
  }
}
function checkRetainedPricing(line: SalesLineRow, product: ProductSalesPricingFacts): void {
  requireDomain(line.dealPrice >= 0n && validPrice(line.referencePrice), "INVALID_PRICE", "Retained monetary facts must remain exact and nonnegative");
  if (line.pricingRule === "UNIT_PRICE") requireDomain(line.discountTenths === null, "INVALID_LINE_DISCOUNT", "Direct unit price cannot carry an entered discount");
  if (line.discountTenths !== null) requireDomain(Number.isInteger(line.discountTenths) && line.discountTenths >= 0 && line.discountTenths <= 100, "INVALID_LINE_DISCOUNT", "Known retained discount must be valid integer tenths");
  if (line.pricingRule === "DISCOUNT" && line.isGift === false && line.discountTenths !== null && line.referencePrice !== null) requireDomain(discountUnitPrice(line.referencePrice, line.discountTenths) === line.dealPrice, "DISCOUNT_PRICE_MISMATCH", "Known retained discount facts must agree");
  requireDomain(line.isGift !== true || line.dealPrice === 0n, "INVALID_GIFT_PRICE", "Known gift unit price must be zero");
  if (line.isGift === false && line.zeroConfirmed === false) requireDomain(line.dealPrice !== 0n, "ZERO_PRICE_NOT_CONFIRMED", "Known ordinary zero-price intent still needs confirmation");
  if (line.isGift !== true) requireDomain(product.minimumPrice === null || line.dealPrice >= product.minimumPrice, "BELOW_MINIMUM_PRICE", "Retained approval does not invent a gift exception to the current minimum");
}
export function preservesUnknownSalesEconomics(prev: SalesDocument | undefined, draft: SalesDraft): boolean {
  if (!prev || prev.header.businessType !== draft.header.businessType || prev.header.grossAmount !== draft.header.grossAmount || prev.header.orderDiscount !== draft.header.orderDiscount || prev.header.netDue !== draft.header.netDue) return false;
  const old = prev.lines.filter(l => l.isCurrent), cur = draft.lines.filter(l => l.isCurrent);
  if (!old.some(l => l.pricingRule === null || l.zeroConfirmed === null || l.isGift === null || l.allocatedDiscount === null) || old.length !== cur.length) return false;
  const fields = ["id", "lineNo", "skuId", "quantity", "referencePrice", "dealPrice", "pricingRule", "discountTenths", "zeroConfirmed", "lineAmount", "allocatedDiscount", "isGift"] as const;
  const byId = new Map(old.map(l => [l.id, l]));
  return cur.every(l => { const r = byId.get(l.id); return r !== undefined && fields.every(f => r[f] === l[f]); });
}
export function preservesHistoricalSignedSale(prev: SalesDocument | undefined, draft: SalesDraft, stockBasis?: "RUNTIME_LEDGER" | "CUTOFF_HISTORY"): boolean {
  if (stockBasis !== "CUTOFF_HISTORY" || !prev || prev.header.businessType !== "SALE" || !prev.lines.some(l => l.isCurrent && l.quantity < 0n)) return false;
  if (!(["id", "number", "businessType", "businessDate", "hallId", "customerId", "salespersonId", "warehouseId", "grossAmount", "orderDiscount", "netDue"] as const).every(k => prev.header[k] === draft.header[k])) return false;
  const old = prev.lines.filter(l => l.isCurrent), rows = draft.lines.filter(l => l.isCurrent);
  const lf = ["id", "salesId", "lineNo", "skuId", "quantity", "referencePrice", "dealPrice", "pricingRule", "discountTenths", "zeroConfirmed", "lineAmount", "allocatedDiscount", "isGift"] as const;
  const sf = ["id", "salesId", "lineNo", "paymentAccountId", "paymentMethodId", "direction", "amount"] as const;
  return old.length === rows.length && rows.every((l, i) => lf.every(k => l[k] === old[i]![k])) && prev.settlements.length === draft.settlements.length && draft.settlements.every((s, i) => sf.every(k => s[k] === prev.settlements[i]![k]));
}
export function createCandidateSalesBusinessRules(facts: SalesRuleFactResolver): SalesBusinessRules {
  requireDomain(facts && typeof facts.sku === "function" && typeof facts.productPricing === "function" && typeof facts.assertDocumentReferences === "function", "MISSING_SALES_FACT_PROVIDER", "Explicit trusted catalogue/reference providers are required");
  function assertEconomics(doc: SalesDraft | SalesDocument, retained = false, historicalSigned = false, prev?: SalesDocument, draftIncomplete = false): void {
    const lines = doc.lines.filter(l => l.isCurrent); facts.assertDocumentReferences({ ...doc, lines });
    requireDomain(lines.length > 0, "INVALID_LINES", "At least one actual sales line is required");
    const products = new Map<EntityId<"product">, ProductSalesPricingFacts>();
    for (const [i, line] of lines.entries()) {
      requireDomain(i === 0 || lines[i - 1]!.lineNo < line.lineNo, "INVALID_ALLOCATION_ORDER", "Current row array must preserve ascending persisted lineNo order");
      requireDomain(line.quantity !== 0n && (doc.header.businessType !== "SALE" || line.quantity > 0n || lines.some(r => r.quantity > 0n) || historicalSigned), "INVALID_SALES_QUANTITY", "SALE needs a positive row; mixed and independent return/exchange rows are nonzero signed quantities");
      const sku = facts.sku(line.skuId); const unchangedApprovedSku = retained && prev?.lines.some(o => o.isCurrent && o.skuId === line.skuId) === true;
      requireDomain(sku && sku.id === line.skuId && (sku.enabled === true || unchangedApprovedSku) && typeof sku.productId === "string", "SKU_UNAVAILABLE", "An existing enabled SKU and product association are required");
      let product = products.get(sku.productId);
      if (!product) { product = facts.productPricing(sku.productId); requireDomain(product && product.id === sku.productId && (product.enabled === true || unchangedApprovedSku) && validPrice(product.referencePrice) && validPrice(product.minimumPrice), "PRODUCT_PRICING_UNAVAILABLE", "Trusted product price facts are unavailable or incomplete; missing is not zero"); products.set(sku.productId, product); }
      const unchanged = prev?.lines.some(o => o.isCurrent && sameSalesLinePricingFacts(o, line));
      if (retained || unchanged || (draftIncomplete && (line.pricingRule === null || line.isGift === null || line.zeroConfirmed === null))) checkRetainedPricing(line, product);
      else checkPricing(line, product, historicalSigned && prev?.lines.some(o => o.id === line.id && o.allocatedDiscount === line.allocatedDiscount));
      requireDomain(line.lineAmount === multiplyMoney(line.dealPrice, line.quantity), "LINE_AMOUNT_MISMATCH", "Line amount is signed gross quantity times discounted unit price");
    }
    const gross = minorAmount(lines.reduce((sum, l) => sum + l.lineAmount, 0n).toString()), discount = doc.header.orderDiscount;
    requireDomain(["SALE", "RETURN", "EXCHANGE"].includes(doc.header.businessType), "INVALID_BUSINESS_TYPE", "Unsupported sales business type");
    requireDomain(doc.header.businessType === "SALE" || discount === 0n, "INDEPENDENT_RETURN_DISCOUNT", "Independent return/exchange documents cannot use a whole-document discount");
    const shares = doc.header.businessType === "SALE" && !historicalSigned ? allocateCurrentSalesDiscount(lines, discount) : lines.map(() => minorAmount("0"));
    if (historicalSigned) requireDomain(lines.every(l => { const o = prev?.lines.find(x => x.id === l.id); return prev ? (o ? l.allocatedDiscount === o.allocatedDiscount : l.allocatedDiscount === 0n) : l.allocatedDiscount === null || l.allocatedDiscount >= 0n; }), "DISCOUNT_ALLOCATION_MISMATCH", "Historical allocation facts remain unchanged; never redistribute the retained whole discount");
    else requireDomain(lines.every((l, i) => ((retained || prev?.lines.some(o => o.isCurrent && sameSalesLinePricingFacts(o, l))) && l.allocatedDiscount === null) || l.allocatedDiscount === shares[i]), "DISCOUNT_ALLOCATION_MISMATCH", "Allocated discounts must match stable largest-remainder calculation");
    requireDomain(doc.header.grossAmount === gross && doc.header.netDue === gross - discount, "DOCUMENT_AMOUNT_MISMATCH", "Header gross/net must exactly match signed line economics");
  }
  return {
    assertDraftChange(prev, draft, tx, stockBasis) {
      if (prev && isHistoricalSignedSale(prev, stockBasis, tx)) {
        requireDomain(draft.header.businessType === "SALE", "HISTORICAL_SALE_TYPE_CHANGED", "Historical original SALE type must remain unchanged");
        if (preservesHistoricalSignedSale(prev, draft, stockBasis)) { facts.assertDocumentReferences(draft); return; }
        requireDomain(draft.header.orderDiscount === prev.header.orderDiscount, "HISTORICAL_DISCOUNT_CHANGED", "Preserve the original historical whole discount exactly; never invent a new discount");
        assertEconomics(draft, false, true, prev, true);
      } else if (preservesUnknownSalesEconomics(prev, draft)) facts.assertDocumentReferences(draft);
      else assertEconomics(draft, false, false, prev, true);
    },
    assertReferencesAndEconomics(doc, tx, retained, stockBasis) {
      const priorApproved = retained ? retainedSalesApprovalSnapshot(retained, doc, tx) : undefined;
      const historicalSigned = isHistoricalSignedSale(doc, stockBasis, tx);
      assertEconomics(doc, retained !== undefined || historicalSigned, historicalSigned, priorApproved);
    },
  };
}
export const SALES_NATIVE_FACT_MAX_LINES = 2000;
export const SALES_NATIVE_FACT_QUERY_BATCH_SIZE = 200;
export type NativeSalesReferenceMode = "RETAIN_HISTORICAL_UNKNOWN_HALL_SAVE";
export interface NativeSalesReferenceFacts {
  readonly salesId: EntityId<"sales">;
  readonly hall: { readonly id: EntityId<"hall">; readonly enabled: boolean } | null;
  readonly warehouse: { readonly id: EntityId<"warehouse">; readonly hallId: EntityId<"hall">; readonly enabled: boolean };
  readonly customer: { readonly id: EntityId<"customer">; readonly enabled: boolean };
  readonly salesperson: { readonly id: EntityId<"staff">; readonly employmentStatus: string } | null;
  readonly paymentAccounts: readonly { readonly id: EntityId<"paymentAccount">; readonly enabled: boolean; readonly methodId: EntityId<"paymentMethod">; readonly methodEnabled: boolean }[];
  readonly skus: readonly { readonly id: EntityId<"sku">; readonly productId: EntityId<"product">; readonly enabled: boolean; readonly snapshot: Omit<SalesLineRow["snapshot"], "barcode"> }[];
  readonly products: readonly ProductSalesPricingFacts[];
  readonly barcodes: readonly { readonly raw: string; readonly skuId: EntityId<"sku">; readonly enabled: boolean }[];
  readonly retainedLines: readonly Pick<SalesLineRow, "id" | "skuId" | "snapshot">[];
}
const fields = ["productCode", "productName", "colorName", "fitName", "sizeName", "barcode"] as const;
function resolver(doc: SalesDraft | SalesDocument, facts: NativeSalesReferenceFacts, prev?: SalesDocument, owner?: SalesTransaction, retainedHallProof?: () => void, retainedReceiveAmount = false, priorApproved?: SalesDocument): SalesRuleFactResolver {
  const skus = new Map(facts.skus.map(r => [r.id, r])), products = new Map(facts.products.map(r => [r.id, r])), accounts = new Map(facts.paymentAccounts.map(r => [r.id, r])), retained = new Map(facts.retainedLines.map(r => [r.id, r]));
  requireDomain(skus.size === facts.skus.length && products.size === facts.products.length && accounts.size === facts.paymentAccounts.length && retained.size === facts.retainedLines.length, "INVALID_NATIVE_SALES_FACTS", "Repeated native fact identities are not accepted");
  return {
    sku: id => skus.get(id), productPricing: id => products.get(id),
    assertDocumentReferences(proposed) {
      const h = proposed.header, retainedHall = retainedHallProof !== undefined && prev !== undefined && h.hallId === prev.header.hallId && h.warehouseId === prev.header.warehouseId;
      if (retainedHall) retainedHallProof!();
      const unchangedApprovedCustomer = priorApproved !== undefined && h.customerId === priorApproved.header.customerId;
      const unchangedApprovedSalesperson = priorApproved !== undefined && h.salespersonId === priorApproved.header.salespersonId;
      requireDomain(h.id === doc.header.id && h.id === facts.salesId && (h.hallId === null ? retainedHall && facts.hall === null : h.hallId === facts.hall?.id && facts.hall.enabled === true) && h.warehouseId === facts.warehouse.id && facts.warehouse.enabled === true && (retainedHall || facts.warehouse.hallId === h.hallId) && h.customerId === facts.customer.id && (facts.customer.enabled === true || unchangedApprovedCustomer), "SALES_REFERENCE_UNAVAILABLE", "Native sales hall, same-hall warehouse and customer must remain enabled");
      requireDomain(h.salespersonId === null ? facts.salesperson === null : facts.salesperson?.id === h.salespersonId && (facts.salesperson.employmentStatus === "在职" || unchangedApprovedSalesperson), "SALES_REFERENCE_UNAVAILABLE", "Optional native staff must remain in employment; no invented role or staff-hall restriction");
      for (const s of proposed.settlements) {
        const acc = accounts.get(s.paymentAccountId), unchangedApprovedAcc = priorApproved !== undefined && priorApproved.settlements.some(o => o.paymentAccountId === s.paymentAccountId);
        requireDomain(acc !== undefined && ((acc.enabled === true && acc.methodEnabled === true) || unchangedApprovedAcc), "SALES_REFERENCE_UNAVAILABLE", "Settlement account and its actual method must remain enabled");
        const untouched = s.paymentMethodId === null && (prev?.settlements.some(o => o.id === s.id && sameSalesSettlementFacts(o, s)) || hasUnchangedHistoricalSettlement(doc, s.id, owner));
        const unchangedApprovedS = priorApproved !== undefined && priorApproved.settlements.some(o => o.id === s.id && sameSalesSettlementFacts(o, s));
        requireDomain(untouched || unchangedApprovedS || retainedReceiveAmount || (s.paymentMethodId !== null && s.paymentMethodId === acc.methodId), "SETTLEMENT_METHOD_MISMATCH", "Selected payment-method identity must match the locked account actual method");
      }
      for (const line of proposed.lines.filter(r => r.isCurrent)) {
        const cur = skus.get(line.skuId), unchangedApprovedSku = priorApproved !== undefined && priorApproved.lines.some(o => o.isCurrent && o.skuId === line.skuId);
        requireDomain(cur !== undefined && (cur.enabled === true || unchangedApprovedSku), "SKU_UNAVAILABLE", "Current formal SKU facts are unavailable");
        const old = retained.get(line.id); if (old?.skuId === line.skuId && fields.every(k => old.snapshot[k] === line.snapshot[k])) continue;
        requireDomain(fields.filter(k => k !== "barcode").every(k => line.snapshot[k] === cur.snapshot[k as keyof typeof cur.snapshot]), "SALES_SNAPSHOT_MISMATCH", "New or replaced snapshot labels must match the selected native SKU");
        requireDomain(line.snapshot.barcode === null || facts.barcodes.some(b => b.raw === line.snapshot.barcode && b.skuId === line.skuId && b.enabled), "BARCODE_UNAVAILABLE", "An observed raw barcode must have its current enabled canonical SKU binding");
      }
    },
  };
}
const loadFacts = (tx: SalesTransaction | undefined, doc: SalesDraft | SalesDocument, mode?: NativeSalesReferenceMode): Promise<NativeSalesReferenceFacts> => {
  requireDomain(tx && typeof tx.getCurrentSalesReferenceFacts === "function", "NATIVE_CATALOGUE_FACTS_UNAVAILABLE", "Native sales rules require complete trusted facts from the original command transaction");
  return tx.getCurrentSalesReferenceFacts(doc, mode);
};
async function historicalHallProof(prev: SalesDocument | undefined, proposed: SalesDraft | SalesDocument, cur: NativeSalesReferenceFacts | undefined, tx: SalesTransaction | undefined, stockBasis: "CUTOFF_HISTORY" | "RUNTIME_LEDGER" | undefined): Promise<(() => void) | undefined> {
  const h = proposed.header;
  if ((h.hallId !== null && h.hallId === cur?.warehouse.hallId) || stockBasis !== "CUTOFF_HISTORY" || !prev || h.hallId !== prev.header.hallId || h.warehouseId !== prev.header.warehouseId) return undefined;
  requireDomain(tx?.getRetainedSalesApprovalHistory, "HISTORICAL_HALL_PROVENANCE_REQUIRED", "Exceptional historical hall requires the original transaction migration evidence");
  const history = await tx.getRetainedSalesApprovalHistory(prev.header.id, prev.header.version, true); history.assertCurrent();
  requireDomain(history.migrationOrigin && history.migrationOrigin.header.id === prev.header.id && history.migrationOrigin.header.hallId === h.hallId && history.migrationOrigin.header.warehouseId === h.warehouseId, "HISTORICAL_HALL_PROVENANCE_REQUIRED", "Unknown or cross-hall sales references must match the sealed source document");
  return () => history.assertCurrent();
}
export function createNativeTransactionSalesBusinessRules(): SalesBusinessRules {
  return Object.freeze<SalesBusinessRules>({
    async assertDraftChange(prev, draft, tx, stockBasis) {
      if (draft.header.hallId === null) {
        const h = draft.header, old = prev?.header;
        requireDomain(stockBasis === "CUTOFF_HISTORY" && prev && old?.status === "DRAFT" && (["id", "number", "businessType", "hallId", "warehouseId", "customerId", "salespersonId", "grossAmount", "orderDiscount", "netDue"] as const).every(f => h[f] === old[f]) && (h.responsibleStaffId === undefined || h.responsibleStaffId === old.responsibleStaffId), "SALES_REFERENCE_UNAVAILABLE", "An unknown historical sales hall permits only an unchanged reference set and metadata edits");
        const oldLines = new Map(prev.lines.filter(l => l.isCurrent).map(l => [l.id, l])), oldSettle = new Map(prev.settlements.map(r => [r.id, r]));
        requireDomain(draft.lines.length === oldLines.size && draft.lines.every(l => { const p = oldLines.get(l.id); return p !== undefined && sameSalesLine(p, l) && oldLines.delete(l.id); }) && draft.settlements.length === oldSettle.size && draft.settlements.every(r => { const p = oldSettle.get(r.id); return p !== undefined && sameSalesSettlement(p, r) && oldSettle.delete(r.id); }), "SALES_REFERENCE_UNAVAILABLE", "Unknown historical hall requires exact retained lines and settlements");
        const hallProof = await historicalHallProof(prev, draft, undefined, tx, stockBasis); requireDomain(hallProof, "HISTORICAL_HALL_PROVENANCE_REQUIRED", "A retained unknown hall needs an exact sealed migration origin");
        await createCandidateSalesBusinessRules(resolver(draft, await loadFacts(tx, draft, "RETAIN_HISTORICAL_UNKNOWN_HALL_SAVE"), prev, tx, hallProof)).assertDraftChange(prev, draft, tx, stockBasis);
        return;
      }
      const current = await loadFacts(tx, draft);
      requireDomain(draft.header.salespersonId !== null || (prev !== undefined && prev.header.salespersonId === draft.header.salespersonId), "SALES_REFERENCE_UNAVAILABLE", "Select an actual in-employment salesperson for a new sales SAVE");
      const hallProof = await historicalHallProof(prev, draft, current, tx, stockBasis), sole = draft.settlements[0];
      const curMethod = current.paymentAccounts.find(a => a.id === sole?.paymentAccountId)?.methodId;
      const retainedReceiveAmount = stockBasis === "CUTOFF_HISTORY" && prev !== undefined && tx !== undefined && sole !== undefined && curMethod !== undefined && curMethod !== sole.paymentMethodId && await provesHistoricalReceiveAmountSave(prev, draft, tx);
      await createCandidateSalesBusinessRules(resolver(draft, current, prev, tx, hallProof, retainedReceiveAmount)).assertDraftChange(prev, draft, tx, stockBasis);
    },
    async assertReferencesAndEconomics(doc, tx, retained, stockBasis) {
      const priorApproved = retained ? retainedSalesApprovalSnapshot(retained, doc, tx) : undefined;
      const current = await loadFacts(tx, doc), prev = stockBasis === "CUTOFF_HISTORY" ? doc : priorApproved;
      const hallProof = await historicalHallProof(prev, doc, current, tx, stockBasis);
      const retainedReceiveAmount = stockBasis === "CUTOFF_HISTORY" && priorApproved !== undefined && isHistoricalReceiveAmountCorrection(priorApproved, doc);
      await createCandidateSalesBusinessRules(resolver(doc, current, prev, tx, hallProof, retainedReceiveAmount, priorApproved)).assertReferencesAndEconomics(doc, tx, retained, stockBasis);
    },
  });
}
export interface SalesRetainedApprovalEvent {
  readonly audit: Omit<SalesAuditRow, "before" | "after"> & { readonly oldVersion: number; readonly newVersion: number; readonly before: unknown; readonly after: unknown };
  readonly receipt: OperationReceiptRow | null;
}
export const SALES_RETAINED_APPROVAL_MAX_HISTORY = 2000;
export interface SalesRetainedApprovalHistory { readonly events: readonly SalesRetainedApprovalEvent[]; readonly migrationOrigin?: SalesDocument; assertCurrent(): void }
declare const retainedApproval: unique symbol;
export interface RetainedSalesApproval { readonly [retainedApproval]: true }
const RETAINED_APPROVAL_META = Symbol("naijue.retainedSalesApproval");
interface RetainedApprovalEvidence { readonly documentEncoding: string; readonly approved: SalesDocument; readonly owner: object; readonly assertCurrent: () => void }
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const own = (row: object, k: string): boolean => Object.prototype.hasOwnProperty.call(row, k);
function instant(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/.exec(v);
  if (!m) return undefined; const s = Date.parse(m[1]! + m[3]!);
  return Number.isFinite(s) ? `${s}:${(m[2] ?? "").padEnd(9, "0")}` : undefined;
}
const eqField = (k: string, l: unknown, r: unknown): boolean => (k === "updatedAt" || k === "approvedAt") && l !== null && r !== null ? instant(l) !== undefined && instant(l) === instant(r) : l === r;
const saveKeys = new Set(["version", "note", "updatedAt", "responsibleStaffId", "createdByStaffId"]), unapproveKeys = new Set(["version", "status", "updatedAt", "approvedByAccountId", "approvedByStaffId", "approvedAt"]);
const emptyLinesHeader = (v: unknown): Record<string, unknown> | undefined => record(v) && Object.keys(v).length === 3 && own(v, "header") && own(v, "lines") && own(v, "settlements") && record(v.header) && Array.isArray(v.lines) && v.lines.length === 0 && Array.isArray(v.settlements) && v.settlements.length === 0 ? v.header : undefined;
function validHeader(k: string, v: unknown): boolean {
  if (k === "version") return typeof v === "number" && Number.isSafeInteger(v) && v > 0;
  if (k === "status") return v === "APPROVED" || v === "DRAFT";
  if (k === "note") return v === null || typeof v === "string";
  if (k === "updatedAt" || k === "approvedAt") return v === null || instant(v) !== undefined;
  if (k === "responsibleStaffId" || k === "approvedByStaffId" || k === "createdByStaffId" || k === "approvedByAccountId") {
    if (v === null) return true; if (typeof v !== "string") return false;
    try { entityId(k === "approvedByAccountId" ? "account" : "staff", v); return true; } catch { return false; }
  }
  return false;
}
function rewindHeader(header: SalesHeaderRow, before: Record<string, unknown>, after: Record<string, unknown>): SalesHeaderRow {
  let old = header;
  for (const k of Object.keys(after)) {
    if (!own(before, k)) { if (k === "createdByStaffId") { const { createdByStaffId: _, ...rest } = old; old = rest; } if (k === "approvedByStaffId") { const { approvedByStaffId: _, ...rest } = old; old = rest; } continue; }
    const v = before[k];
    if (k === "version") { requireDomain(typeof v === "number", "INVALID_RETAINED_APPROVAL", "Invalid old version"); old = { ...old, version: version(v) }; }
    else if (k === "status") { requireDomain(v === "APPROVED" || v === "DRAFT", "INVALID_RETAINED_APPROVAL", "Invalid old status"); old = { ...old, status: v }; }
    else if (k === "note" || k === "updatedAt" || k === "approvedAt") { requireDomain(v === null || typeof v === "string", "INVALID_RETAINED_APPROVAL", "Invalid old text"); old = { ...old, [k]: v }; }
    else if (k === "responsibleStaffId" || k === "createdByStaffId" || k === "approvedByStaffId") { requireDomain(v === null || typeof v === "string", "INVALID_RETAINED_APPROVAL", "Invalid old staff"); old = { ...old, [k]: v === null ? null : entityId("staff", v) }; }
    else if (k === "approvedByAccountId") { requireDomain(v === null || typeof v === "string", "INVALID_RETAINED_APPROVAL", "Invalid old actor"); old = { ...old, approvedByAccountId: v === null ? null : entityId("account", v) }; }
  }
  return old;
}
export const needsRetainedSalesApproval = (doc: SalesDocument): boolean => doc.lines.some(l => l.isCurrent && (l.pricingRule === null || l.zeroConfirmed === null || l.isGift === null || l.allocatedDiscount === null)) || doc.settlements.some(r => r.paymentMethodId === null);

function issueRetainedApproval(doc: SalesDocument, approved: SalesDocument, owner: object, history: SalesRetainedApprovalHistory): RetainedSalesApproval {
  return Object.freeze(Object.defineProperty({}, RETAINED_APPROVAL_META, { value: { documentEncoding: canonicalRequestValue(doc), approved, owner, assertCurrent: history.assertCurrent.bind(history) } as RetainedApprovalEvidence })) as RetainedSalesApproval;
}
export function retainedSalesApprovalSnapshot(proof: RetainedSalesApproval, doc: SalesDocument, owner: object | undefined): SalesDocument {
  const ev = proof && typeof proof === "object" ? (proof as unknown as { [RETAINED_APPROVAL_META]?: RetainedApprovalEvidence })[RETAINED_APPROVAL_META] : undefined;
  requireDomain(ev && ev.owner === owner && ev.documentEncoding === canonicalRequestValue(doc), "INVALID_RETAINED_APPROVAL", "Retained approval proof must bind this exact locked document");
  ev.assertCurrent(); return structuredClone(ev.approved);
}
export function certifyRetainedSalesApproval(doc: SalesDocument, history: SalesRetainedApprovalHistory, owner: object): RetainedSalesApproval | undefined {
  history.assertCurrent(); if (history.events.length > SALES_RETAINED_APPROVAL_MAX_HISTORY) return undefined;
  const all = structuredClone(history.events), start = all.findLastIndex(e => e.audit.action === "UNAPPROVE"), events = start < 0 ? all : all.slice(start);
  if (doc.header.status !== "DRAFT" || doc.header.approvedByAccountId !== null || doc.header.approvedAt !== null || (doc.header.approvedByStaffId !== undefined && doc.header.approvedByStaffId !== null) || !events.length) return undefined;
  const current: Record<string, unknown> = { ...doc.header }, ops = new Set<string>(), audits = new Set<string>(), keys = new Set<string>();
  let expected = doc.header.version, restored = doc.header;
  for (let i = events.length - 1; i >= 0; i--) {
    const { audit: a, receipt: r } = events[i]!, first = i === 0, action = first ? "UNAPPROVE" : "SAVE", before = emptyLinesHeader(a.before), after = emptyLinesHeader(a.after), allowed = first ? unapproveKeys : saveKeys;
    if (!r || a.action !== action || r.action !== action || a.salesId !== doc.header.id || r.targetSalesId !== doc.header.id || a.operationId !== r.id || a.actorAccountId !== r.actorAccountId || instant(a.occurredAt) === undefined || instant(a.occurredAt) !== instant(r.completedAt) || instant(current.updatedAt) !== instant(a.occurredAt) || r.status !== "COMMITTED" || !r.requestKey || !/^[0-9a-f]{64}$/.test(r.requestHash) || r.result.operationId !== r.id || r.result.salesId !== doc.header.id || r.result.status !== "DRAFT" || r.result.version !== expected || !Array.isArray(r.result.ledgerEntryIds) || (!first && r.result.ledgerEntryIds.length !== 0) || a.newVersion !== expected || a.oldVersion !== expected - 1 || a.oldVersion < 1 || !before || !after || before.version !== a.oldVersion || after.version !== a.newVersion || ops.has(a.operationId) || audits.has(a.id) || keys.has(JSON.stringify([r.actorAccountId, r.requestKey]))) return undefined;
    ops.add(a.operationId); audits.add(a.id); keys.add(JSON.stringify([r.actorAccountId, r.requestKey]));
    const bk = Object.keys(before), ak = Object.keys(after);
    if ([...bk, ...ak].some(k => !allowed.has(k)) || bk.some(k => !validHeader(k, before[k])) || ak.some(k => !validHeader(k, after[k])) || (!first && (own(before, "createdByStaffId") || (own(after, "createdByStaffId") && after.createdByStaffId !== null))) || ak.some(k => !eqField(k, after[k], current[k])) || bk.some(k => !own(after, k)) || ak.some(k => !own(before, k) && !(((first && k === "approvedByStaffId") || (!first && k === "createdByStaffId")) && after[k] === null)) || (own(after, "updatedAt") && instant(after.updatedAt) !== instant(a.occurredAt)) || (first && (before.status !== "APPROVED" || after.status !== "DRAFT"))) return undefined;
    restored = rewindHeader(restored, before, after);
    for (const k of ak) { if (own(before, k)) current[k] = before[k]; else delete current[k]; }
    expected = version(a.oldVersion);
  }
  return current.status === "APPROVED" ? issueRetainedApproval(doc, { ...structuredClone(doc), header: structuredClone(restored) }, owner, history) : undefined;
}

function rewindSalesHistory(doc: SalesDocument, history: SalesRetainedApprovalHistory): { header: Record<string, unknown>; lines: Map<string, Record<string, unknown>>; settlements: Map<string, Record<string, unknown>> } {
  history.assertCurrent();
  const json = (v: unknown): any => JSON.parse(JSON.stringify(v, (_k, x) => typeof x === "bigint" ? x.toString() : x));
  const fail: () => never = () => { throw new DomainError("UNKNOWN_PRICING_FACTS", "Historical sparse audit does not match locked current facts"); };
  const state = json(doc), header: Record<string, unknown> = state.header;
  const lines = new Map<string, Record<string, unknown>>(state.lines.map((l: any) => { const { salesId: _, ...row } = l; return [l.id, row]; }));
  const settlements = new Map<string, Record<string, unknown>>(state.settlements.map((r: any) => [r.id, r]));
  const eq = (a: unknown, b: unknown) => canonicalRequestValue(a) === canonicalRequestValue(b);
  let expected: number = doc.header.version;
  const ops = new Set<string>(), audits = new Set<string>(), keys = new Set<string>();
  if (history.events.length > SALES_RETAINED_APPROVAL_MAX_HISTORY) fail();
  for (let i = history.events.length - 1; i >= 0; i--) {
    const { audit: a, receipt: r } = history.events[i]!;
    if (!r || !["SAVE", "APPROVE", "UNAPPROVE"].includes(a.action) || a.newVersion !== expected || a.oldVersion !== expected - 1 || a.oldVersion < 1 || a.salesId !== doc.header.id || r.targetSalesId !== doc.header.id || r.id !== a.operationId || r.actorAccountId !== a.actorAccountId || r.action !== a.action || r.status !== "COMMITTED" || !r.requestKey || !/^[0-9a-f]{64}$/.test(r.requestHash) || r.result.operationId !== r.id || r.result.salesId !== doc.header.id || r.result.version !== expected || r.result.status !== header.status || !Array.isArray(r.result.ledgerEntryIds) || (a.action === "SAVE" && r.result.ledgerEntryIds.length !== 0) || instant(a.occurredAt) === undefined || instant(a.occurredAt) !== instant(r.completedAt) || instant(header.updatedAt) !== instant(a.occurredAt) || ops.has(a.operationId) || audits.has(a.id) || keys.has(JSON.stringify([r.actorAccountId, r.requestKey])) || !record(a.before) || !record(a.after) || !record(a.before.header) || !record(a.after.header) || !Array.isArray(a.before.lines) || !Array.isArray(a.after.lines) || !Array.isArray(a.before.settlements) || !Array.isArray(a.after.settlements) || a.before.header.version !== a.oldVersion || a.after.header.version !== a.newVersion) fail();
    ops.add(a.operationId); audits.add(a.id); keys.add(JSON.stringify([r.actorAccountId, r.requestKey]));
    const before = a.before as { header: Record<string, unknown>; lines: unknown[]; settlements: unknown[] }, after = a.after as typeof before;
    for (const k of Object.keys(after.header)) if (!own(header, k) || !eqField(k, after.header[k], header[k])) fail();
    for (const k of Object.keys(before.header)) if (!own(after.header, k)) fail();
    for (const k of Object.keys(after.header)) { if (own(before.header, k)) header[k] = before.header[k]; else delete header[k]; }
    const rev = (bRows: unknown[], aRows: unknown[], map: Map<string, Record<string, unknown>>, canRemove: boolean) => {
      const idx = (rows: unknown[]) => { const out = new Map<string, Record<string, unknown>>(); for (const row of rows) { if (!record(row) || typeof row.id !== "string" || out.has(row.id)) fail(); out.set(row.id, row); } return out; };
      const b = idx(bRows), n = idx(aRows);
      for (const [id, row] of n) if (!map.has(id) || !eq(row, map.get(id))) fail();
      for (const [id, row] of b) if ((!n.has(id) && (!canRemove || map.has(id))) || (n.has(id) && Object.keys(row).sort().join("|") !== Object.keys(n.get(id)!).sort().join("|"))) fail();
      for (const id of n.keys()) map.delete(id); for (const [id, row] of b) map.set(id, row);
    };
    rev(before.lines, after.lines, lines, false); rev(before.settlements, after.settlements, settlements, true);
    if ((a.action !== "SAVE" && (before.lines.length || after.lines.length || before.settlements.length || after.settlements.length)) || (a.action === "UNAPPROVE" && (before.header.status !== "APPROVED" || after.header.status !== "DRAFT")) || (a.action === "APPROVE" && (before.header.status !== "DRAFT" || after.header.status !== "APPROVED"))) fail();
    expected = a.oldVersion;
  }
  if (history.migrationOrigin) {
    const orig = json(history.migrationOrigin), hk = Object.keys(header).sort();
    if (expected !== orig.header.version || orig.header.id !== doc.header.id || !eq(hk, Object.keys(orig.header).sort())) fail();
    for (const k of hk) { const a = header[k], b = orig.header[k]; if (["createdAt", "updatedAt", "approvedAt"].includes(k) && a !== null && b !== null) { if (instant(a) === undefined || instant(a) !== instant(b)) fail(); } else if (!eq(a, b)) fail(); }
    const origLines = orig.lines.map((l: any) => { const { salesId: _, ...row } = l; return row; });
    const rowsEq = (act: Map<string, Record<string, unknown>>, exp: Record<string, unknown>[]) => { if (act.size !== exp.length || new Set(exp.map(r => r.id)).size !== exp.length) fail(); for (const r of exp) if (typeof r.id !== "string" || !eq(act.get(r.id), r)) fail(); };
    rowsEq(lines, origLines); rowsEq(settlements, orig.settlements);
  } else if (expected !== 1) fail();
  history.assertCurrent(); return { header, lines, settlements };
}

export function isHistoricalReceiveAmountCorrection(prev: SalesDocument, next: SalesDraft, allowAlreadyCorrected = false): boolean {
  const orig = prev.settlements[0], row = next.settlements[0];
  if (prev.header.businessType !== "SALE" || prev.settlements.length !== 1 || next.settlements.length !== 1 || !orig || !row || orig.direction !== "RECEIVE" || orig.paymentMethodId === null || (!allowAlreadyCorrected && orig.amount === prev.header.netDue) || row.amount < 0n || row.amount !== prev.header.netDue || !sameSalesSettlement(orig, { ...row, amount: orig.amount })) return false;
  if (!(["id", "number", "businessType", "businessDate", "hallId", "customerId", "salespersonId", "warehouseId", "grossAmount", "orderDiscount", "netDue"] as const).every(k => prev.header[k] === next.header[k])) return false;
  const l1 = prev.lines.filter(l => l.isCurrent), l2 = next.lines.filter(l => l.isCurrent);
  return l1.length === l2.length && l1.every((l, i) => sameSalesLine(l, l2[i]!));
}
function checkedReceiveCorrectionOrigin(locked: SalesDocument, draft: SalesDraft, history: SalesRetainedApprovalHistory): SalesDocument | undefined {
  const orig = history.migrationOrigin;
  if (!orig || orig.header.status !== "APPROVED" || orig.header.version !== 1 || locked.header.status !== "DRAFT" || locked.header.version < 2 || !isHistoricalReceiveAmountCorrection(orig, draft) || history.events.length !== locked.header.version - 1 || history.events[0]?.audit.action !== "UNAPPROVE") return undefined;
  for (let i = 1; i < history.events.length; i++) {
    const ev = history.events[i]!, after = ev.audit.after;
    if (!record(after) || !record(after.header) || !Array.isArray(after.lines) || after.lines.length !== 0 || !Array.isArray(after.settlements)) return undefined;
    if (ev.audit.action === "APPROVE" || ev.audit.action === "UNAPPROVE") { if (after.settlements.length !== 0 || Object.keys(after.header).some(k => !unapproveKeys.has(k))) return undefined; continue; }
    if (ev.audit.action !== "SAVE" || Object.keys(after.header).some(k => !saveKeys.has(k)) || after.settlements.length > 1) return undefined;
    if (after.settlements.length === 1 && (!record(after.settlements[0]) || after.settlements[0].id !== orig.settlements[0]?.id)) return undefined;
  }
  rewindSalesHistory(locked, history); return orig;
}
export async function provesHistoricalReceiveAmountSave(locked: SalesDocument, draft: SalesDraft, tx: SalesTransaction): Promise<boolean> {
  if (locked.header.version < 2 || !isHistoricalReceiveAmountCorrection(locked, draft, locked.header.version >= 3) || !tx.getRetainedSalesApprovalHistory) return false;
  const history = await tx.getRetainedSalesApprovalHistory(locked.header.id, locked.header.version, true);
  if (history.events.length >= SALES_RETAINED_APPROVAL_MAX_HISTORY) return false;
  return checkedReceiveCorrectionOrigin(locked, draft, history) !== undefined;
}
export async function certifyHistoricalReceiveAmountApproval(doc: SalesDocument, history: SalesRetainedApprovalHistory, tx: SalesTransaction): Promise<RetainedSalesApproval | undefined> {
  const row = doc.settlements[0];
  if (doc.header.version < 3 || doc.header.businessType !== "SALE" || doc.settlements.length !== 1 || !row || row.direction !== "RECEIVE" || row.paymentMethodId === null || row.amount !== doc.header.netDue || history.events.length < 2 || history.events[0]?.audit.action !== "UNAPPROVE" || !tx.getRetainedSalesApprovalHistory) return undefined;
  if (!history.events.slice(1).some(ev => ev.audit.action === "SAVE" && record(ev.audit.after) && Array.isArray(ev.audit.after.settlements) && ev.audit.after.settlements.length === 1 && Array.isArray(ev.audit.after.lines) && ev.audit.after.lines.length === 0)) return undefined;
  const sealed = await tx.getRetainedSalesApprovalHistory(doc.header.id, doc.header.version, true), orig = checkedReceiveCorrectionOrigin(doc, doc, sealed);
  return orig && issueRetainedApproval(doc, structuredClone(orig), tx, sealed);
}

const historicalOrigins = new WeakMap<object, { owner: object; assertCurrent: () => void; encoding: string; signed: boolean; unchangedSettlements: ReadonlySet<string> }>();
export function isHistoricalSignedSale(doc: SalesDocument | undefined, stockBasis?: "CUTOFF_HISTORY" | "RUNTIME_LEDGER", owner?: object): boolean {
  if (!doc || stockBasis !== "CUTOFF_HISTORY" || doc.header.businessType !== "SALE") return false;
  const proof = historicalOrigins.get(doc);
  if (proof && proof.owner === owner) { proof.assertCurrent(); requireDomain(proof.encoding === canonicalRequestValue(doc), "UNKNOWN_PRICING_FACTS", "Historical origin must bind the exact locked document"); return proof.signed; }
  return doc.lines.some(l => l.isCurrent && l.quantity < 0n);
}
export async function loadHistoricalSaleOrigin(doc: SalesDocument, stockBasis: "CUTOFF_HISTORY" | "RUNTIME_LEDGER" | undefined, tx: SalesTransaction, action?: "SAVE" | "APPROVE"): Promise<void> {
  if (stockBasis !== "CUTOFF_HISTORY" || doc.header.businessType !== "SALE") return;
  requireDomain(tx.getRetainedSalesApprovalHistory, "UNKNOWN_PRICING_FACTS", "Historical original discount requires bound audit history");
  const history = await tx.getRetainedSalesApprovalHistory(doc.header.id, doc.header.version), orig = rewindSalesHistory(doc, history);
  if (action === "SAVE") requireDomain(history.events.length < SALES_RETAINED_APPROVAL_MAX_HISTORY, "UNKNOWN_PRICING_FACTS", "Historical sales draft reached maximum retained audit history; approve without further edits");
  const signed = orig.header.businessType === "SALE" && [...orig.lines.values()].some(l => l.isCurrent === true && typeof l.quantity === "string" && /^-?[0-9]+$/.test(l.quantity) && BigInt(l.quantity) < 0n);
  if (signed) requireDomain(orig.header.orderDiscount === doc.header.orderDiscount.toString(), "HISTORICAL_DISCOUNT_CHANGED", "Original historical discount must remain exact");
  historicalOrigins.set(doc, { owner: tx, assertCurrent: () => history.assertCurrent(), encoding: canonicalRequestValue(doc), signed, unchangedSettlements: new Set(doc.settlements.filter(r => { const old = orig.settlements.get(r.id); return old !== undefined && canonicalRequestValue({ ...old, lineNo: r.lineNo }) === canonicalRequestValue(JSON.parse(JSON.stringify(r, (_k, v) => typeof v === "bigint" ? v.toString() : v))); }).map(r => r.id)) });
}
export function hasUnchangedHistoricalSettlement(doc: object, settlementId: string, owner: object | undefined): boolean {
  const proof = historicalOrigins.get(doc); if (!proof || proof.owner !== owner) return false;
  proof.assertCurrent(); requireDomain(proof.encoding === canonicalRequestValue(doc), "UNKNOWN_SETTLEMENT_FACTS", "Historical settlement provenance must bind exact locked document");
  return proof.unchangedSettlements.has(settlementId);
}
export function assertHistoricalUnknownRowsUnchanged(doc: SalesDocument, history: SalesRetainedApprovalHistory): void {
  history.assertCurrent();
  const unknown = doc.lines.filter(l => l.isCurrent && (l.pricingRule === null || l.zeroConfirmed === null || l.isGift === null)); if (!unknown.length) return;
  rewindSalesHistory(doc, history);
  const changed = new Set<string>(), economic = ["skuId", "quantity", "referencePrice", "dealPrice", "pricingRule", "discountTenths", "zeroConfirmed", "lineAmount", "isGift"];
  for (const ev of history.events) {
    if (ev.audit.action !== "SAVE") continue;
    const before = ev.audit.before as { lines: Record<string, unknown>[] }, after = ev.audit.after as typeof before;
    for (const row of after.lines) { const old = before.lines.find(l => l.id === row.id); if (!old || economic.some(k => !own(old, k) || !own(row, k) || old[k] !== row[k])) changed.add(row.id as string); }
  }
  for (const line of unknown) requireDomain(!changed.has(line.id), "UNKNOWN_PRICING_FACTS", `Line ${line.id}: missing ${(["pricingRule", "zeroConfirmed", "isGift"] as const).filter(k => line[k] === null).join(", ")} after economic edit; save draft and supply actual facts before approval`);
  history.assertCurrent();
}
export function historicalSaleOriginProjection(doc: SalesDocument, stockBasis: "CUTOFF_HISTORY" | "RUNTIME_LEDGER", history: SalesRetainedApprovalHistory): import('./sales-query-service.ts').SalesHistoricalOrigin | undefined {
  if (stockBasis !== "CUTOFF_HISTORY" || doc.header.businessType !== "SALE") return undefined;
  const orig = rewindSalesHistory(doc, history);
  if (!(orig.header.businessType === "SALE" && [...orig.lines.values()].some(l => l.isCurrent === true && typeof l.quantity === "string" && /^-?[0-9]+$/.test(l.quantity) && BigInt(l.quantity) < 0n))) return undefined;
  requireDomain(orig.header.orderDiscount === doc.header.orderDiscount.toString(), "HISTORICAL_DISCOUNT_CHANGED", "Historical original discount must remain exact");
  return { kind: "SIGNED_SALE", originalOrderDiscount: doc.header.orderDiscount };
}
