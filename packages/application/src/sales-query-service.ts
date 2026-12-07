import { DomainError, requireDomain } from "../../domain/src/index.ts";
import { businessDate, entityId, type BusinessDate, type EntityId, type EntityKind, type MinorAmount, type Version } from "../../domain/src/index.ts";
import type { DocumentStatus, SalesBusinessType, SalesDocument, SalesHeaderRow } from "../../domain/src/index.ts";
import type { HistoricalSalesHallEvidence } from "./sales-domain-rules.ts";
import type { ActorContext, SalesAction } from "./sales-service.ts";
import { checkedActor as checkedCanonicalActor } from "./shared-primitives.ts";

export type SalesQueryPageSize = 20 | 50 | 100 | 200;
export const SALES_QUERY_MAX_FILTER_IDS = 1000;
export interface SalesQueryFilter { readonly startDate: BusinessDate | null; readonly endDate: BusinessDate | null; readonly statuses: readonly DocumentStatus[]; readonly businessTypes: readonly SalesBusinessType[]; readonly hallIds: readonly EntityId<"hall">[]; readonly salespersonIds: readonly EntityId<"staff">[]; readonly customerIds: readonly EntityId<"customer">[]; readonly warehouseIds: readonly EntityId<"warehouse">[]; readonly number: string | null }
export interface SalesListQuery { readonly filter: SalesQueryFilter; readonly page: number; readonly pageSize: SalesQueryPageSize }
export type SalesFilterReferenceKind = "hall" | "salesperson" | "customer" | "warehouse";
export interface SalesFilterReferenceQuery { readonly kind: SalesFilterReferenceKind; readonly search: string; readonly page: number; readonly pageSize: 20 }
export interface SalesFilterReference { readonly id: string; readonly label: string }
export interface SalesFilterReferencePage { readonly page: number; readonly exactTotal: bigint; readonly items: readonly SalesFilterReference[] }
export interface SalesDetailQuery { readonly salesId: EntityId<"sales"> }
export interface SalesHistoryQuery extends SalesDetailQuery { readonly page: number; readonly pageSize: SalesQueryPageSize }
export type SalesReadIntent = { readonly kind: "list"; readonly parameters: SalesListQuery } | { readonly kind: "detail"; readonly parameters: SalesDetailQuery } | { readonly kind: "history"; readonly parameters: SalesHistoryQuery };
export interface SalesReadScopeClause { readonly hallId?: EntityId<"hall">; readonly warehouseId?: EntityId<"warehouse">; readonly salespersonId?: EntityId<"staff">; readonly createdByAccountId?: EntityId<"account">; readonly createdHallId?: EntityId<"hall"> }
export type SalesReadScope = { readonly kind: "all" } | { readonly kind: "restricted"; readonly clauses: readonly SalesReadScopeClause[] };
export interface SalesQueryAuthorization { authorize(actor: ActorContext, intent: SalesReadIntent, signal: AbortSignal): Promise<SalesReadScope> }
export interface SalesScopedRead<P> { readonly actor: ActorContext; readonly scope: SalesReadScope; readonly parameters: P; readonly signal: AbortSignal }
export interface SalesSummaryQuantities { readonly quantity: bigint | null; readonly incomingQuantity: bigint | null; readonly outgoingQuantity: bigint | null }
export type SalesSummary = Pick<SalesHeaderRow, "id" | "number" | "businessType" | "businessDate" | "hallId" | "salespersonId" | "customerId" | "warehouseId" | "status" | "version" | "grossAmount" | "orderDiscount" | "netDue" | "updatedAt" | "responsibleStaffId"> & SalesSummaryQuantities & { readonly historicalHallEvidence?: HistoricalSalesHallEvidence; readonly historicalHallDiffersFromCurrent?: boolean; readonly hallName: string | null; readonly warehouseName: string; readonly customerName: string; readonly salespersonName: string | null; readonly responsibleName: string | null; readonly createdByName: string | null };
export interface SalesListPage { readonly page: number; readonly pageSize: SalesQueryPageSize; readonly exactTotal: bigint; readonly items: readonly SalesSummary[] }
export type DocumentHistoryCoverage = "PUBLISHED_AUTHORIZED" | "NOT_PUBLISHED" | "AUTHORIZATION_UNAVAILABLE";
export interface DocumentProductSummary { readonly productCount: bigint | null; readonly items: readonly { readonly productId: string | null; readonly productCodeSnapshot: string | null; readonly productNameSnapshot: string | null }[]; readonly hasMore: boolean }
export interface DocumentCategorySummary { readonly categoryCount?: bigint | null; readonly basis: "CURRENT" | "UNKNOWN"; readonly metric: "QUANTITY" | "PRODUCT_COUNT"; readonly items: readonly { readonly categoryId: string | null; readonly categoryName: string | null; readonly value: bigint }[]; readonly hasMore: boolean }
export interface DocumentListIdentity { readonly categorySummary?: DocumentCategorySummary; readonly dataset: "LIVE" | "HISTORY"; readonly batchId: string | null; readonly documentId: string; readonly effectiveVersion: number; readonly productSummary: DocumentProductSummary }
export interface OrdinaryDocumentIdentity { readonly dataset: "LIVE"; readonly batchId: null; readonly documentId: string; readonly effectiveVersion: number; readonly productSummary: DocumentProductSummary; readonly categorySummary: DocumentCategorySummary }
export type OrdinarySalesSummary = SalesSummary & OrdinaryDocumentIdentity & { readonly currentPureReturn?: true; readonly currentCategoryNames?: readonly string[] };
export interface OrdinaryDocumentPage<T> { readonly profile: "ORDINARY_DOCUMENT_LIST_V1"; readonly page: number; readonly pageSize: number; readonly exactTotal: bigint; readonly readRevision: string; readonly items: readonly T[] }
export interface OrdinarySalesTotalsQuery { readonly filter: SalesQueryFilter; readonly expectedRevision: string }
export interface OrdinarySalesTotals extends SalesSummaryQuantities { readonly grossAmount: bigint; readonly orderDiscount: bigint; readonly netDue: bigint }
export interface OrdinaryDocumentTotals<T> { readonly profile: "ORDINARY_DOCUMENT_TOTALS_V1"; readonly readRevision: string; readonly exactTotal: bigint; readonly totals: T }
export type SalesUnifiedSummary = (SalesSummary & DocumentListIdentity & { readonly dataset: "LIVE"; readonly batchId: null }) | (Omit<SalesSummary, "businessDate" | "updatedAt" | "createdByName" | "quantity" | "incomingQuantity" | "outgoingQuantity" | "grossAmount" | "orderDiscount" | "netDue" | "hallName" | "warehouseName" | "customerName"> & DocumentListIdentity & { readonly dataset: "HISTORY"; readonly batchId: string; readonly businessDate: BusinessDate | null; readonly updatedAt: string | null; readonly createdLocalAt: string | null; readonly updatedLocalAt: string | null; readonly createdByName: string | null; readonly hallName: string | null; readonly warehouseName: string | null; readonly customerName: string | null; readonly quantity: bigint | null; readonly incomingQuantity: bigint | null; readonly outgoingQuantity: bigint | null; readonly grossAmount: bigint | null; readonly orderDiscount: bigint | null; readonly netDue: bigint | null });
export interface SalesUnifiedListPage { readonly page: number; readonly pageSize: SalesQueryPageSize; readonly exactTotal: bigint; readonly items: readonly SalesUnifiedSummary[]; readonly historyCoverage: DocumentHistoryCoverage; readonly totals: { readonly quantity: bigint | null; readonly incomingQuantity: bigint | null; readonly outgoingQuantity: bigint | null; readonly grossAmount: bigint | null; readonly orderDiscount: bigint | null; readonly netDue: bigint | null } }
export interface SalesSettlementNames { readonly settlementId: EntityId<"settlement">; readonly paymentAccountId: EntityId<"paymentAccount">; readonly accountNameSnapshot: string | null; readonly methodNameSnapshot: string | null; readonly currentAccountName: string; readonly currentMethodName: string }
export interface SalesHistoricalOrigin { readonly kind: "SIGNED_SALE"; readonly originalOrderDiscount: MinorAmount }
export interface SalesDetail { readonly historicalHallEvidence?: HistoricalSalesHallEvidence; readonly historicalHallDiffersFromCurrent?: boolean; readonly historicalSaleOrigin?: SalesHistoricalOrigin; readonly productSummary?: DocumentProductSummary; readonly categorySummary?: DocumentCategorySummary; readonly document: SalesDocument; readonly stockBasis: "RUNTIME_LEDGER" | "CUTOFF_HISTORY"; readonly referenceNames: Pick<SalesSummary, "hallName" | "salespersonName" | "customerName" | "warehouseName" | "responsibleName" | "createdByName">; readonly settlementNames: readonly SalesSettlementNames[] }
export interface SalesHistoryEntry { readonly id: EntityId<"audit">; readonly operationId: EntityId<"operation">; readonly actorAccountId: EntityId<"account">; readonly action: SalesAction; readonly occurredAt: string; readonly oldVersion: Version | null; readonly newVersion: Version }
export interface SalesHistoryPage { readonly salesId: EntityId<"sales">; readonly page: number; readonly pageSize: SalesQueryPageSize; readonly exactTotal: bigint; readonly items: readonly SalesHistoryEntry[] }
export interface TrustedSalesSnapshotReader {
  readTotals?(read: SalesScopedRead<OrdinarySalesTotalsQuery>): Promise<OrdinaryDocumentTotals<OrdinarySalesTotals>>;
  readReferences(read: SalesScopedRead<SalesFilterReferenceQuery>): Promise<SalesFilterReferencePage>;
  readList(read: SalesScopedRead<SalesListQuery>): Promise<SalesListPage | SalesUnifiedListPage | OrdinaryDocumentPage<OrdinarySalesSummary>>;
  readDetail(read: SalesScopedRead<SalesDetailQuery>): Promise<SalesDetail>;
  readViewDetail?(read: SalesScopedRead<SalesDetailQuery>): Promise<SalesDetail>;
  readEditDetail?(read: SalesScopedRead<SalesDetailQuery>): Promise<SalesDetail>;
  readHistory?(read: SalesScopedRead<SalesHistoryQuery>): Promise<SalesHistoryPage>;
}
export interface SalesQueryDependencies { readonly authorization: SalesQueryAuthorization; readonly reader: TrustedSalesSnapshotReader }

export function invalidSalesQuery(): never { throw new DomainError("INVALID_SALES_QUERY", "Invalid sales read parameters"); }
function rec(v: unknown, keys: readonly string[], opt: readonly string[] = []): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) invalidSalesQuery();
  const r = v as Record<string, unknown>;
  if (!keys.every(k => Object.hasOwn(r, k)) || Object.keys(r).some(k => !keys.includes(k) && !opt.includes(k))) invalidSalesQuery();
  return r;
}
const id = <K extends EntityKind>(kind: K, v: unknown): EntityId<K> => { try { if (typeof v !== "string") invalidSalesQuery(); return entityId(kind, v); } catch { return invalidSalesQuery(); } };
function sels<T>(v: unknown, max: number, parse: (v: unknown) => T): readonly T[] {
  if (!Array.isArray(v) || v.length > max) invalidSalesQuery();
  for (let i = 0; i < v.length; i++) if (!Object.hasOwn(v, i)) invalidSalesQuery();
  const out = Array.from(v, parse); if (new Set(out).size !== out.length) invalidSalesQuery(); return Object.freeze(out);
}
const ids = <K extends EntityKind>(kind: K, v: unknown): readonly EntityId<K>[] => sels(v, SALES_QUERY_MAX_FILTER_IDS, x => id(kind, x));
const choices = <T extends string>(v: unknown, allowed: readonly T[]): readonly T[] => sels(v, allowed.length, x => { if (typeof x !== "string" || !allowed.includes(x as T)) invalidSalesQuery(); return x as T; });
const date = (v: unknown) => { try { if (v === null) return null; if (typeof v !== "string") invalidSalesQuery(); return businessDate(v); } catch { return invalidSalesQuery(); } };
const paging = (r: Record<string, unknown>): Pick<SalesListQuery, "page" | "pageSize"> => { if (typeof r.page !== "number" || !Number.isSafeInteger(r.page) || r.page < 1 || typeof r.pageSize !== "number" || ![20, 50, 100, 200].includes(r.pageSize) || !Number.isSafeInteger(r.page * r.pageSize)) invalidSalesQuery(); return { page: r.page, pageSize: r.pageSize as SalesQueryPageSize }; };

export function parseSalesListQuery(v: unknown): SalesListQuery {
  const r = rec(v, ["filter", "page", "pageSize"]), f = rec(r.filter, ["startDate", "endDate", "statuses", "businessTypes", "hallIds", "salespersonIds", "customerIds", "warehouseIds", "number"]);
  const startDate = date(f.startDate), endDate = date(f.endDate);
  if ((startDate !== null && endDate !== null && startDate > endDate) || (f.number !== null && (typeof f.number !== "string" || !f.number.length || f.number.length > 200 || f.number.trim() !== f.number || /[\u0000-\u001f\u007f]/.test(f.number)))) invalidSalesQuery();
  return Object.freeze({ ...paging(r), filter: Object.freeze({ startDate, endDate, statuses: choices(f.statuses, ["DRAFT", "APPROVED", "VOID"] as const), businessTypes: choices(f.businessTypes, ["SALE", "RETURN", "EXCHANGE"] as const), hallIds: ids("hall", f.hallIds), salespersonIds: ids("staff", f.salespersonIds), customerIds: ids("customer", f.customerIds), warehouseIds: ids("warehouse", f.warehouseIds), number: f.number as string | null }) });
}
export function parseOrdinarySalesTotalsQuery(value: unknown): OrdinarySalesTotalsQuery {
  const r = rec(value, ["filter", "expectedRevision"]);
  if (typeof r.expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(r.expectedRevision)) invalidSalesQuery();
  return Object.freeze({ filter: parseSalesListQuery({ filter: r.filter, page: 1, pageSize: 20 }).filter, expectedRevision: r.expectedRevision });
}
export const parseSalesDetailQuery = (v: unknown): SalesDetailQuery => Object.freeze({ salesId: id("sales", rec(v, ["salesId"]).salesId) });
export const parseSalesHistoryQuery = (v: unknown): SalesHistoryQuery => { const r = rec(v, ["salesId", "page", "pageSize"]); return Object.freeze({ salesId: id("sales", r.salesId), ...paging(r) }); };
export function checkedSalesReadScope(v: SalesReadScope): SalesReadScope {
  try {
    if (v?.kind === "all") { rec(v, ["kind"]); return Object.freeze({ kind: "all" }); }
    const r = rec(v, ["kind", "clauses"]); if (r.kind !== "restricted" || !Array.isArray(r.clauses) || r.clauses.length > 1000) throw new Error("Invalid scope");
    const clauses = r.clauses.map(item => {
      const c = rec(item, [], ["hallId", "warehouseId", "salespersonId", "createdByAccountId", "createdHallId"]); if (!Object.keys(c).length) throw new Error("Empty scope clause");
      const out: Record<string, string> = {};
      for (const [k, kind] of [["hallId", "hall"], ["warehouseId", "warehouse"], ["salespersonId", "staff"], ["createdByAccountId", "account"], ["createdHallId", "hall"]] as const) if (Object.hasOwn(c, k)) out[k] = id(kind, c[k]);
      return Object.freeze(out) as SalesReadScopeClause;
    });
    if (!clauses.length) throw new DomainError("FORBIDDEN", "No authorized sales scope");
    return Object.freeze({ kind: "restricted", clauses: Object.freeze(clauses) });
  } catch (e) { if (e instanceof DomainError && e.code === "FORBIDDEN") throw e; throw new Error("Invalid trusted sales read scope"); }
}
export const activeSalesRead = (signal: AbortSignal): void => { if (signal.aborted) throw new DomainError("SALES_READ_ABORTED", "Sales read is no longer active"); };
export function parseSalesFilterReferenceQuery(v: unknown): SalesFilterReferenceQuery {
  const r = rec(v, ["kind", "search", "page", "pageSize"]);
  if (!["hall", "salesperson", "customer", "warehouse"].includes(r.kind as string) || typeof r.search !== "string" || r.search.length > 200 || r.search.trim() !== r.search || /[\u0000-\u001f\u007f]/.test(r.search) || typeof r.page !== "number" || !Number.isSafeInteger(r.page) || r.page < 1 || r.pageSize !== 20 || !Number.isSafeInteger(r.page * 20)) invalidSalesQuery();
  return Object.freeze({ kind: r.kind as SalesFilterReferenceKind, search: r.search, page: r.page, pageSize: 20 });
}

export function createSalesQueryService(deps: SalesQueryDependencies) {
  if (typeof deps?.authorization?.authorize !== "function" || typeof deps?.reader?.readList !== "function" || typeof deps?.reader?.readDetail !== "function" || typeof deps?.reader?.readReferences !== "function") throw new TypeError("Sales queries require explicit trusted authorization and snapshot reader providers");
  const authorize = deps.authorization.authorize.bind(deps.authorization), { reader } = deps;
  async function read<P, R>(actor: ActorContext, parameters: P, intent: SalesReadIntent, signal: AbortSignal, work: (read: SalesScopedRead<P>) => Promise<R>): Promise<R> {
    const trustedActor = checkedCanonicalActor(actor, "Invalid trusted sales actor"); activeSalesRead(signal);
    const scope = checkedSalesReadScope(await authorize(trustedActor, Object.freeze(intent), signal)); activeSalesRead(signal);
    const result = await work(Object.freeze({ actor: trustedActor, scope, parameters, signal })); activeSalesRead(signal); return result;
  }
  return Object.freeze({
    readTotals(actor: ActorContext, input: unknown, signal: AbortSignal) {
      const p = parseOrdinarySalesTotalsQuery(input);
      return read(actor, p, { kind: "list", parameters: parseSalesListQuery({ filter: p.filter, page: 1, pageSize: 20 }) }, signal, s => { requireDomain(typeof reader.readTotals === "function", "ORDINARY_DOCUMENTS_NOT_READY", "Ordinary totals reader required"); return reader.readTotals(s); });
    },
    readReferences(actor: ActorContext, input: unknown, signal: AbortSignal) {
      const p = parseSalesFilterReferenceQuery(input);
      return read(actor, p, { kind: "list", parameters: parseSalesListQuery({ page: 1, pageSize: 20, filter: { startDate: null, endDate: null, statuses: [], businessTypes: [], hallIds: [], salespersonIds: [], customerIds: [], warehouseIds: [], number: null } }) }, signal, reader.readReferences.bind(reader));
    },
    readList: (actor: ActorContext, input: unknown, signal: AbortSignal) => { const p = parseSalesListQuery(input); return read(actor, p, { kind: "list", parameters: p }, signal, reader.readList.bind(reader)); },
    readDetail: (actor: ActorContext, input: unknown, signal: AbortSignal, mode: "FULL" | "VIEW" | "EDIT" = "FULL") => { const p = parseSalesDetailQuery(input); return read(actor, p, { kind: "detail", parameters: p }, signal, ((mode === "VIEW" ? reader.readViewDetail : mode === "EDIT" ? reader.readEditDetail : undefined) ?? reader.readDetail).bind(reader)); },
    readHistory: (actor: ActorContext, input: unknown, signal: AbortSignal) => { const p = parseSalesHistoryQuery(input); return read(actor, p, { kind: "history", parameters: p }, signal, s => { requireDomain(typeof reader.readHistory === "function", "SALES_HISTORY_UNAVAILABLE", "Explicit operation history reader required"); return reader.readHistory(s); }); },
  });
}
