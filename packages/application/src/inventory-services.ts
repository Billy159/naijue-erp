import { DomainError, entityId, businessDate, quantity, type EntityId, type EntityKind, type BusinessDate } from '../../domain/src/index.ts';
import type { ActorContext } from './sales-service.ts';
import { assertSignalActive, checkedActor, plainRecord } from './shared-primitives.ts';

export type InventoryPageSize = 100 | 200 | 500;
export type InventoryCandidateKind = "product" | "category" | "warehouse" | "supplier" | "fit" | "season";
export interface InventorySelection { readonly id: string; readonly label: string }
export type InventoryStockCell = { readonly state: "known"; readonly skuId: string | null; readonly quantity: string } | { readonly state: "unknown"; readonly skuId: string };
export interface InventoryStockTotal { readonly knownQuantity: string; readonly completeness: "complete" | "incomplete"; readonly unknownCells: number }
export interface InventoryQueryRow { readonly warehouse: InventorySelection; readonly cells: Readonly<Record<string, InventoryStockCell>>; readonly total: InventoryStockTotal }
export interface InventoryQueryColorFit { readonly color: InventorySelection; readonly fit: InventorySelection; readonly rows: readonly InventoryQueryRow[]; readonly sizeTotals: Readonly<Record<string, InventoryStockTotal>>; readonly total: InventoryStockTotal; readonly skus?: readonly { readonly sizeId: string; readonly skuId: string; readonly mainBarcode?: string | null }[] }
export interface InventoryQueryProduct { readonly id: string; readonly code: string; readonly name: string; readonly categoryLabel: string; readonly supplierLabel: string; readonly seasonLabel: string; readonly systemCode?: string | null; readonly retailPrice?: string | null; readonly sizeGroup: InventorySelection; readonly sizes: readonly InventorySelection[]; readonly colorFits: readonly InventoryQueryColorFit[]; readonly sizeTotals: Readonly<Record<string, InventoryStockTotal>>; readonly total: InventoryStockTotal }
export interface InventoryQueryPage { readonly page: number; readonly pageSize: InventoryPageSize; readonly exactTotalProducts: number; readonly products: readonly InventoryQueryProduct[]; readonly warehouseLabels: readonly string[]; readonly allMatchesTotal: InventoryStockTotal; readonly readReference: string }
export type InventoryPageRows = Omit<InventoryQueryPage, "allMatchesTotal"> & { readonly allMatchesTotal?: InventoryStockTotal };
export interface InventoryFilterTotal { readonly allMatchesTotal: InventoryStockTotal }
export interface InventoryOutputSummary { readonly kind: "summary"; readonly readReference: string; readonly exactTotalProducts: number; readonly warehouseLabels: readonly string[]; readonly allMatchesTotal: InventoryStockTotal }
export type InventoryOutputFrame = InventoryOutputSummary | { readonly kind: "product"; readonly product: InventoryQueryProduct } | { readonly kind: "complete"; readonly readReference: string; readonly exactTotalProducts: number; readonly emittedProducts: number; readonly allMatchesTotal: InventoryStockTotal };
export const INVENTORY_MATRIX_CHUNK_MAX_UNITS = 1_000_000, INVENTORY_PRODUCT_MAX_SIZES = 1000, INVENTORY_PRODUCT_MAX_VARIANTS = 10000, INVENTORY_TEXT_MAX_CHARS = 1000, INVENTORY_BARCODE_MAX_CHARS = 4096, INVENTORY_TOTAL_MAX_CHARS = 100, INVENTORY_SCOPE_MAX_ITEMS = 1000, INVENTORY_MAX_SELECTIONS = 100;
export const INVENTORY_OUTPUT_FRAME_MAX_BYTES = Object.freeze({ summary: 10_000_000, product: 1_000_000_000, complete: 100_000 });
export interface InventoryQueryCandidate extends InventorySelection { readonly disabled?: boolean; readonly parentLabel?: string; readonly depth?: 0 | 1; readonly code?: string; readonly name?: string; readonly parentId?: string | null }
export interface InventoryCandidatePage { readonly items: readonly InventoryQueryCandidate[]; readonly exactTotal: number; readonly page: number }
export interface InventoryQuery { readonly filter: { readonly productIds: readonly EntityId<"product">[]; readonly categoryIds: readonly EntityId<"category">[]; readonly warehouseIds: readonly EntityId<"warehouse">[]; readonly supplierIds: readonly EntityId<"supplier">[]; readonly fitIds: readonly EntityId<"fit">[]; readonly seasonIds: readonly EntityId<"season">[] }; readonly page: number; readonly pageSize: InventoryPageSize }
export interface InventoryCandidateQuery { readonly kind: InventoryCandidateKind; readonly search: string; readonly page: number; readonly pageSize: 20; readonly selectedIds: readonly string[]; readonly categoryIds: readonly EntityId<"category">[] }
export type InventoryReadIntent = { readonly kind: "inventory"; readonly parameters: InventoryQuery } | { readonly kind: "candidates"; readonly parameters: InventoryCandidateQuery };
export interface InventoryAuthorizedWarehouse { readonly id: EntityId<"warehouse">; readonly hallId: EntityId<"hall">; readonly label: string }
export interface InventoryReadScope { readonly hallIds: readonly EntityId<"hall">[]; readonly warehouses: readonly InventoryAuthorizedWarehouse[]; readonly hideSupplier?: true }
export interface InventoryQueryAuthorization { authorize(actor: ActorContext, intent: InventoryReadIntent, signal: AbortSignal): Promise<InventoryReadScope> }
export interface InventoryReadSnapshot<T> { readonly readReference: string; readonly readiness: "ready"; readonly data: T }
export interface InventoryScopedRead<P> { readonly actor: ActorContext; readonly scope: InventoryReadScope; readonly parameters: P; readonly signal: AbortSignal }
export interface TrustedInventorySnapshotReader { readInventory(read: InventoryScopedRead<InventoryQuery>): Promise<InventoryReadSnapshot<InventoryQueryPage>>; readPage?(read: InventoryScopedRead<InventoryQuery>): Promise<InventoryReadSnapshot<InventoryPageRows>>; readTotal?(read: InventoryScopedRead<InventoryQuery>): Promise<InventoryReadSnapshot<InventoryFilterTotal>>; readCandidates(read: InventoryScopedRead<InventoryCandidateQuery>): Promise<InventoryReadSnapshot<InventoryCandidatePage>>; readInventoryOutput?(read: InventoryScopedRead<InventoryQuery>): AsyncIterable<InventoryOutputFrame> }
export interface InventoryQueryDependencies { readonly authorization: InventoryQueryAuthorization; readonly reader: TrustedInventorySnapshotReader }

const KINDS = ["product", "category", "warehouse", "supplier", "fit", "season"] as const;
export function rejectInventoryInput(): never { throw new DomainError("INVALID_INVENTORY_INPUT", "Invalid inventory read parameters"); }
export function rejectInventoryResponse(): never { throw new DomainError("INVALID_INVENTORY_RESPONSE", "Invalid trusted inventory response"); }
type Reject = () => never;
export function record(v: unknown, req: readonly string[], opt: readonly string[] = [], reject: Reject = rejectInventoryInput): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) reject();
  const r = v as Record<string, unknown>;
  if (!req.every(k => Object.hasOwn(r, k)) || Object.keys(r).some(k => !req.includes(k) && !opt.includes(k))) reject();
  return r;
}
export const textValue = (v: unknown, reject: Reject = rejectInventoryInput, empty = false, max = INVENTORY_TEXT_MAX_CHARS): string => { if (typeof v !== "string" || (!empty && !v.length) || v.length > max || /[\u0000-\u001f\u007f]/.test(v)) reject(); return v; };
export const numberValue = (v: unknown, min: number, reject: Reject = rejectInventoryInput): number => { if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min) reject(); return v; };
export const idValue = <K extends EntityKind>(kind: K, v: unknown, reject: Reject = rejectInventoryInput): EntityId<K> => { try { return entityId(kind, textValue(v, reject, false, 36)); } catch { return reject(); } };
const arr = (v: unknown, max: number, reject: Reject): unknown[] => { if (!Array.isArray(v) || v.length > max) reject(); return v; };
const sels = <K extends EntityKind>(kind: K, v: unknown): readonly EntityId<K>[] => { const ids = arr(v, INVENTORY_MAX_SELECTIONS, rejectInventoryInput).map(i => { const s = record(i, ["id", "label"]); textValue(s.label); return idValue(kind, s.id); }); if (new Set(ids).size !== ids.length) rejectInventoryInput(); return ids; };
const paging = (page: unknown, pageSize: unknown, allowed: readonly number[]) => { const p = numberValue(page, 1), s = numberValue(pageSize, 1); if (!allowed.includes(s) || !Number.isSafeInteger(p * s)) rejectInventoryInput(); return { page: p, pageSize: s }; };
export function parseInventoryQuery(v: unknown): InventoryQuery {
  const r = record(v, ["filter", "page", "pageSize"]), f = record(r.filter, ["products", "categories", "warehouses", "suppliers", "fits", "seasons"]), p = paging(r.page, r.pageSize, [100, 200, 500]);
  return { page: p.page, pageSize: p.pageSize as InventoryPageSize, filter: { productIds: sels("product", f.products), categoryIds: sels("category", f.categories), warehouseIds: sels("warehouse", f.warehouses), supplierIds: sels("supplier", f.suppliers), fitIds: sels("fit", f.fits), seasonIds: sels("season", f.seasons) } };
}
export const parseInventoryOutputQuery = (v: unknown): InventoryQuery => parseInventoryQuery({ filter: record(v, ["filter"]).filter, page: 1, pageSize: 100 });
export function parseInventoryCandidateQuery(v: unknown): InventoryCandidateQuery {
  const r = record(v, ["kind", "search", "page", "pageSize", "selectedIds", "categoryIds"]);
  if (!KINDS.includes(r.kind as InventoryCandidateKind)) rejectInventoryInput();
  const kind = r.kind as InventoryCandidateKind, selectedIds = arr(r.selectedIds, INVENTORY_MAX_SELECTIONS, rejectInventoryInput).map(id => idValue(kind, id)), categoryIds = arr(r.categoryIds, INVENTORY_MAX_SELECTIONS, rejectInventoryInput).map(id => idValue("category", id));
  if (new Set(selectedIds).size !== selectedIds.length || new Set(categoryIds).size !== categoryIds.length) rejectInventoryInput();
  return { kind, search: textValue(r.search, rejectInventoryInput, true, 200), page: paging(r.page, r.pageSize, [20]).page, pageSize: 20, selectedIds, categoryIds };
}
export function checkedInventoryScope(v: InventoryReadScope): InventoryReadScope {
  const rej = rejectInventoryResponse, s = record(v, ["hallIds", "warehouses"], ["hideSupplier"], rej);
  if (Object.hasOwn(s, "hideSupplier") && s.hideSupplier !== true) rej();
  const hallIds = arr(s.hallIds, INVENTORY_SCOPE_MAX_ITEMS, rej).map(id => idValue("hall", id, rej));
  const warehouses = arr(s.warehouses, INVENTORY_SCOPE_MAX_ITEMS, rej).map(i => { const r = record(i, ["id", "hallId", "label"], [], rej); return { id: idValue("warehouse", r.id, rej), hallId: idValue("hall", r.hallId, rej), label: textValue(r.label, rej) }; });
  if (new Set(hallIds).size !== hallIds.length || new Set(warehouses.map(r => r.id)).size !== warehouses.length || warehouses.some(r => !hallIds.includes(r.hallId))) rej();
  if (!hallIds.length || !warehouses.length) throw new DomainError("FORBIDDEN", "No authorized inventory scope");
  return { hallIds, warehouses, ...(s.hideSupplier === true ? { hideSupplier: true as const } : {}) };
}
export const checkedInventoryActor = (actor: ActorContext): ActorContext => checkedActor(actor, "Invalid trusted inventory actor");
const active = (signal: AbortSignal): void => assertSignalActive(signal, "INVENTORY_READ_ABORTED", "Inventory read no longer active");
const ensureReady = <T>(s: InventoryReadSnapshot<T>): InventoryReadSnapshot<T> => { if (s?.readiness !== "ready") throw new DomainError("INVENTORY_NOT_READY", "Complete inventory scope is not ready for publication"); return s; };

export function createInventoryQueryService(deps: InventoryQueryDependencies) {
  if (typeof deps?.authorization?.authorize !== "function" || typeof deps?.reader?.readInventory !== "function" || typeof deps?.reader?.readCandidates !== "function") throw new TypeError("Inventory queries require explicit trusted authorization and snapshot reader providers");
  const authorize = deps.authorization.authorize.bind(deps.authorization), readInventory = deps.reader.readInventory.bind(deps.reader);
  const readPage = deps.reader.readPage?.bind(deps.reader) ?? readInventory, readTotal = deps.reader.readTotal?.bind(deps.reader);
  const readCandidates = deps.reader.readCandidates.bind(deps.reader), readOutput = deps.reader.readInventoryOutput?.bind(deps.reader);
  async function scopeFor(actor: ActorContext, intent: InventoryReadIntent, signal: AbortSignal): Promise<InventoryReadScope> {
    active(signal); const scope = checkedInventoryScope(await authorize(actor, intent, signal)); active(signal);
    if (scope.hideSupplier && (intent.kind === "inventory" ? intent.parameters.filter.supplierIds.length !== 0 : intent.parameters.kind === "supplier")) throw new DomainError("FORBIDDEN", "Supplier filters are not available to the current role");
    return scope;
  }
  async function inventoryRead(actor: ActorContext, parameters: InventoryQuery, signal: AbortSignal) {
    const trustedActor = checkedInventoryActor(actor); let scope = await scopeFor(trustedActor, { kind: "inventory", parameters }, signal);
    if (parameters.filter.warehouseIds.some(id => !scope.warehouses.some(w => w.id === id))) throw new DomainError("FORBIDDEN", "Requested warehouse is outside authorized scope");
    if (parameters.filter.warehouseIds.length) scope = { ...scope, warehouses: scope.warehouses.filter(w => parameters.filter.warehouseIds.includes(w.id)) };
    return { actor: trustedActor, scope, parameters, signal };
  }
  const maskPage = <T extends { readonly data: { readonly products: readonly { readonly supplierLabel: string }[] } }>(scope: InventoryReadScope, r: T): T =>
    scope.hideSupplier ? { ...r, data: { ...r.data, products: r.data.products.map(p => ({ ...p, supplierLabel: "" })) } } : r;
  const validPage = <D extends { readonly exactTotalProducts: number; readonly products: readonly { readonly supplierLabel: string }[] }>(scope: InventoryReadScope, r: InventoryReadSnapshot<D>): InventoryReadSnapshot<D> => {
    const ready = ensureReady(r), d = ready.data as Record<string, unknown>;
    if (!d || typeof d !== "object" || !Number.isSafeInteger(d.exactTotalProducts) || (d.exactTotalProducts as number) < 0 || !Array.isArray(d.products) || Object.keys(d).some(k => !["page", "pageSize", "exactTotalProducts", "products", "warehouseLabels", "allMatchesTotal", "readReference"].includes(k))) throw new DomainError("INVENTORY_INTEGRITY_FAILED", "Inventory snapshot data is invalid");
    return maskPage(scope, ready);
  };
  return {
    async readPage(actor: ActorContext, input: unknown, signal: AbortSignal) { const req = await inventoryRead(actor, parseInventoryQuery(input), signal); const r = await readPage(req); active(signal); return validPage(req.scope, r); },
    async readTotal(actor: ActorContext, input: unknown, signal: AbortSignal) { const req = await inventoryRead(actor, parseInventoryOutputQuery(input), signal); if (!readTotal) throw new DomainError("INVENTORY_NOT_READY", "Independent inventory summary is unavailable"); const r = await readTotal(req); active(signal); return ensureReady(r); },
    async *readOutput(actor: ActorContext, input: unknown, signal: AbortSignal) { const req = await inventoryRead(actor, parseInventoryOutputQuery(input), signal); if (!readOutput) throw new DomainError("INVENTORY_NOT_READY", "Complete inventory output provider is unavailable"); for await (const f of readOutput(req)) { active(signal); yield req.scope.hideSupplier && f.kind === "product" ? { ...f, product: { ...f.product, supplierLabel: "" } } : f; active(signal); } },
    async readInventory(actor: ActorContext, input: unknown, signal: AbortSignal) { const req = await inventoryRead(actor, parseInventoryQuery(input), signal); const r = await readInventory(req); active(signal); return validPage(req.scope, r); },
    async readCandidates(actor: ActorContext, input: unknown, signal: AbortSignal) {
      const trustedActor = checkedInventoryActor(actor), parameters: InventoryCandidateQuery = parseInventoryCandidateQuery(input);
      const scope = await scopeFor(trustedActor, { kind: "candidates", parameters }, signal);
      if (parameters.kind === "warehouse" && parameters.selectedIds.some(id => !scope.warehouses.some(w => w.id === id))) throw new DomainError("FORBIDDEN", "Selected warehouse is outside authorized scope");
      const r = await readCandidates({ actor: trustedActor, scope, parameters, signal }); active(signal); return ensureReady(r);
    },
  };
}
export const INVENTORY_LEDGER_MAX_PAGE_SIZE = 200;
export const INVENTORY_LEDGER_BUSINESS_TYPES = ["BASELINE", "TRANSFER_IN", "TRANSFER_OUT", "SALE", "RETURN", "EXCHANGE", "UNAPPROVE", "UNKNOWN"] as const;
export type InventoryLedgerBusinessType = typeof INVENTORY_LEDGER_BUSINESS_TYPES[number];
export type InventoryLedgerBalanceTransition = { readonly state: "UNKNOWN"; readonly before: null; readonly after: null; readonly reason: "NO_RECORDED_BALANCE_TRANSITION" } | { readonly state: "KNOWN"; readonly before: string; readonly after: string; readonly reason: "RECORDED_BALANCE_TRANSITION" };
export interface InventoryLedgerBalanceContext { readonly eventKind: "APPROVE" | "UNAPPROVE" | "CUTOFF_BASELINE" | "HISTORY_REVISION"; readonly sourceKind: "SALES" | "TRANSFER" | "CUTOFF_BASELINE" | "HISTORY_REVISION"; readonly quantityDelta: string }
export interface InventoryLedgerCursor { readonly postedAt: string; readonly entryId: EntityId<"ledger"> }
export interface InventoryLedgerFilter { readonly dateFrom: string | null; readonly dateTo: string | null; readonly businessType: InventoryLedgerBusinessType | null; readonly source: string }
export interface InventoryLedgerQuery { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku">; readonly pageSize: number; readonly after: InventoryLedgerCursor | null; readonly page?: number; readonly filter?: InventoryLedgerFilter }
export interface InventoryLedgerSku { readonly id: EntityId<"sku">; readonly code: string; readonly product: { readonly id: EntityId<"product">; readonly code: string; readonly name: string }; readonly color: InventorySelection; readonly fit: InventorySelection & { readonly code: string }; readonly sizeGroup: InventorySelection; readonly size: InventorySelection & { readonly code: string | null } }
export type InventoryLedgerSource = { readonly kind: "SALES"; readonly salesId: EntityId<"sales"> | null; readonly salesLineId: EntityId<"salesLine"> | null; readonly endpoint: "SALES_WAREHOUSE" } | { readonly kind: "TRANSFER"; readonly transferId: EntityId<"transfer"> | null; readonly transferLineId: EntityId<"transferLine"> | null; readonly endpoint: "FROM" | "TO" } | { readonly kind: "HISTORY_REVISION"; readonly documentKind: "SALES"; readonly revisionId: EntityId<"operation"> | null; readonly salesId: EntityId<"sales"> | null; readonly salesLineId: EntityId<"salesLine"> | null; readonly endpoint: "SALES_WAREHOUSE" } | { readonly kind: "HISTORY_REVISION"; readonly documentKind: "TRANSFER"; readonly revisionId: EntityId<"operation"> | null; readonly transferId: EntityId<"transfer"> | null; readonly transferLineId: EntityId<"transferLine"> | null; readonly endpoint: "FROM" | "TO" } | { readonly kind: "CUTOFF_BASELINE"; readonly importBatchId: string; readonly endpoint: "IMPORT_BASELINE" };
export interface InventoryLedgerEntry {
  readonly id: EntityId<"ledger">; readonly operationId: EntityId<"operation">; readonly eventKind: "APPROVE" | "UNAPPROVE" | "CUTOFF_BASELINE" | "HISTORY_REVISION";
  readonly quantityDelta: string; readonly source: InventoryLedgerSource; readonly sourceDocumentVersion: number | null; readonly reversesEntryId: EntityId<"ledger"> | null; readonly baselineAnchorOperationId?: EntityId<"operation">; readonly businessDate: BusinessDate; readonly postedAt: string;
  readonly display?: { readonly date: string; readonly businessType: InventoryLedgerBusinessType; readonly sourceNumber: string | null; readonly operator: { readonly accountId: string | null; readonly name: string | null; readonly labelBasis: "CURRENT_REFERENCE" }; readonly balanceTransition: InventoryLedgerBalanceTransition; readonly navigation: "NOT_CHECKED" };
}
export interface InventoryLedgerPage { readonly pageSize: number; readonly labelBasis: "CURRENT_REFERENCE"; readonly warehouse: InventorySelection & { readonly hallId: EntityId<"hall"> }; readonly sku: InventoryLedgerSku; readonly entries: readonly InventoryLedgerEntry[]; readonly nextCursor: InventoryLedgerCursor | null; readonly page?: number; readonly filteredTotal?: string }
export interface InventoryLedgerSnapshot { readonly readReference: string; readonly readiness: "ready"; readonly data: InventoryLedgerPage }
export interface InventoryLedgerScopedRead { readonly actor: ActorContext; readonly scope: InventoryReadScope; readonly parameters: InventoryLedgerQuery; readonly signal: AbortSignal }
export interface TrustedInventoryLedgerSnapshotReader { readLedger(read: InventoryLedgerScopedRead): Promise<InventoryLedgerSnapshot> }
export interface InventoryLedgerQueryDependencies { readonly authorization: InventoryQueryAuthorization; readonly reader: TrustedInventoryLedgerSnapshotReader }

type LedgerReject = () => never;
export function invalidInventoryLedgerQuery(): never { throw new DomainError("INVALID_INVENTORY_LEDGER_QUERY", "Invalid inventory ledger read parameters"); }
const invalidTrans: LedgerReject = () => { throw new DomainError("INVALID_INVENTORY_LEDGER_RESPONSE", "Invalid recorded inventory balance transition"); };
const unknownTrans = (): InventoryLedgerBalanceTransition => Object.freeze({ state: "UNKNOWN", before: null, after: null, reason: "NO_RECORDED_BALANCE_TRANSITION" });
const parseDelta = (ctx: InventoryLedgerBalanceContext, rej: LedgerReject): bigint => { try { const v = quantity(ctx.quantityDelta); if (v === 0n) rej(); return v; } catch { return rej(); } };
export function checkedInventoryLedgerBalanceTransition(value: unknown, context: InventoryLedgerBalanceContext, reject: LedgerReject = invalidTrans): InventoryLedgerBalanceTransition {
  const change = parseDelta(context, reject), row = plainRecord(value, ["state", "before", "after", "reason"], reject);
  if (row.state === "UNKNOWN") { if (row.before !== null || row.after !== null || row.reason !== "NO_RECORDED_BALANCE_TRANSITION") reject(); return unknownTrans(); }
  if (row.state !== "KNOWN" || row.reason !== "RECORDED_BALANCE_TRANSITION" || typeof row.before !== "string" || typeof row.after !== "string" || (context.eventKind !== "APPROVE" && context.eventKind !== "UNAPPROVE") || (context.sourceKind !== "SALES" && context.sourceKind !== "TRANSFER")) reject();
  try { if (quantity(row.before) + change !== quantity(row.after)) reject(); } catch { return reject(); }
  return Object.freeze({ state: "KNOWN", before: row.before, after: row.after, reason: "RECORDED_BALANCE_TRANSITION" });
}
export function decodeInventoryLedgerBalancePair(before: unknown, after: unknown, context: InventoryLedgerBalanceContext, reject: Reject = invalidTrans): InventoryLedgerBalanceTransition {
  if (before === null && after === null) { parseDelta(context, reject); return unknownTrans(); }
  return checkedInventoryLedgerBalanceTransition({ state: "KNOWN", before, after, reason: "RECORDED_BALANCE_TRANSITION" }, context, reject);
}
const text = (v: unknown, rej: Reject, nullable = false): string => { if (typeof v !== "string" || v.length > 1000 || (!nullable && !v.trim().length) || /[\u0000-\u001f\u007f]/.test(v)) rej(); return v; };
const id = <K extends EntityKind>(kind: K, v: unknown, rej: Reject): EntityId<K> => { try { if (typeof v !== "string") rej(); return entityId(kind, v); } catch { return rej(); } };
export function checkedInventoryLedgerTimestamp(v: unknown, rej: Reject = invalidInventoryLedgerQuery): string {
  if (typeof v !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(v)) rej();
  const parsed = new Date(v); if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 23) !== v.slice(0, 23)) rej(); return v;
}
const cursor = (v: unknown, rej: Reject): InventoryLedgerCursor | null => v === null ? null : (() => { const r = plainRecord(v, ["postedAt", "entryId"], rej); return { postedAt: checkedInventoryLedgerTimestamp(r.postedAt, rej), entryId: id("ledger", r.entryId, rej) }; })();
export function parseInventoryLedgerQuery(v: unknown): InventoryLedgerQuery {
  const numbered = v !== null && typeof v === "object" && (Object.hasOwn(v, "page") || Object.hasOwn(v, "filter")), rej = invalidInventoryLedgerQuery;
  const r = plainRecord(v, ["warehouseId", "skuId", "pageSize", "after", ...(numbered ? ["page", "filter"] : [])], rej), pageSize = r.pageSize;
  if (typeof pageSize !== "number" || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > INVENTORY_LEDGER_MAX_PAGE_SIZE) rej();
  const base = { warehouseId: id("warehouse", r.warehouseId, rej), skuId: id("sku", r.skuId, rej), pageSize: pageSize as number, after: cursor(r.after, rej) };
  if (!numbered) return base;
  const f = plainRecord(r.filter, ["dateFrom", "dateTo", "businessType", "source"], rej);
  const date = (x: unknown): string | null => x === null ? null : (() => { if (typeof x !== "string") return rej(); try { return businessDate(x); } catch { return rej(); } })();
  const dateFrom = date(f.dateFrom), dateTo = date(f.dateTo);
  if (r.pageSize !== 20 || r.after !== null || !Number.isSafeInteger(r.page) || (r.page as number) < 1 || (dateFrom !== null && dateTo !== null && dateFrom > dateTo) || (f.businessType !== null && !INVENTORY_LEDGER_BUSINESS_TYPES.includes(f.businessType as never))) rej();
  return { ...base, page: r.page as number, filter: { dateFrom, dateTo, businessType: f.businessType as InventoryLedgerBusinessType | null, source: text(f.source, rej, true).trim() } };
}
export const activeInventoryLedgerRead = (signal: AbortSignal): void => { if (signal.aborted) throw new DomainError("INVENTORY_READ_ABORTED", "Inventory ledger read no longer active"); };

export function createInventoryLedgerQueryService(dependencies: InventoryLedgerQueryDependencies) {
  if (typeof dependencies?.authorization?.authorize !== "function" || typeof dependencies?.reader?.readLedger !== "function") throw new TypeError("Inventory ledger queries require explicit trusted inventory authorization and snapshot reader providers");
  const authorize = dependencies.authorization.authorize.bind(dependencies.authorization), readLedger = dependencies.reader.readLedger.bind(dependencies.reader);
  return { async readLedger(actor: ActorContext, input: unknown, signal: AbortSignal) {
    const trustedActor = checkedInventoryActor(actor), parameters = parseInventoryLedgerQuery(input); activeInventoryLedgerRead(signal);
    const inventory: InventoryQuery = { page: 1, pageSize: 100, filter: { productIds: [], categoryIds: [], warehouseIds: [parameters.warehouseId], supplierIds: [], fitIds: [], seasonIds: [] } };
    const supplied = checkedInventoryScope(await authorize(trustedActor, { kind: "inventory", parameters: inventory }, signal)); activeInventoryLedgerRead(signal);
    const warehouse = supplied.warehouses.find(item => item.id === parameters.warehouseId);
    if (!warehouse) throw new DomainError("FORBIDDEN", "Requested warehouse is outside authorized inventory scope");
    const scope = checkedInventoryScope({ hallIds: [warehouse.hallId], warehouses: [warehouse], ...(supplied.hideSupplier === true ? { hideSupplier: true as const } : {}) });
    const result = await readLedger({ actor: trustedActor, scope, parameters, signal }); activeInventoryLedgerRead(signal);
    const bad = () => { throw new DomainError("INVENTORY_INTEGRITY_FAILED", "Inventory ledger snapshot data is invalid"); };
    const d = result?.data; if (!d || typeof d.sku?.size?.label !== "string" || !d.sku.size.label.trim() || !Array.isArray(d.entries)) bad();
    const srcKeys: Record<string, readonly string[]> = { SALES: ["kind", "salesId", "salesLineId", "endpoint"], TRANSFER: ["kind", "transferId", "transferLineId", "endpoint"], CUTOFF_BASELINE: ["kind", "importBatchId", "endpoint"], HISTORY_REVISION: ["kind", "documentKind", "revisionId", "salesId", "salesLineId", "transferId", "transferLineId", "endpoint"] };
    for (const e of d.entries) {
      const allowed = srcKeys[e?.source?.kind]; if (!allowed || Object.keys(e.source).some(k => !allowed.includes(k))) bad();
      const masked = (e.source.kind === "SALES" && e.source.salesId === null) || (e.source.kind === "TRANSFER" && e.source.transferId === null) || (e.source.kind === "HISTORY_REVISION" && e.source.revisionId === null);
      if (masked && (!scope.hideSupplier || (e.display && e.display.sourceNumber !== null))) bad();
    }
    return result;
  } };
}
