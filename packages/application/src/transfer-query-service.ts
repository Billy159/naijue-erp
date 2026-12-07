import { DomainError, requireDomain } from "../../domain/src/index.ts";
import { businessDate, entityId, type BusinessDate, type EntityId, type EntityKind, type Version } from "../../domain/src/index.ts";
import type { DocumentStatus } from "../../domain/src/index.ts";
import type { DocumentCategorySummary, DocumentHistoryCoverage, DocumentListIdentity, OrdinaryDocumentIdentity, OrdinaryDocumentPage, OrdinaryDocumentTotals } from "./sales-query-service.ts";
import type { RuntimeTransferHeader, TransferAction, TransferActor, TransferDocument, TransferRole } from "./transfer-service.ts";
import { checkedRoleActor } from "./shared-primitives.ts";

export const TRANSFER_QUERY_MAX_PAGE_SIZE = 200;
export interface TransferQueryFilter { readonly startDate: BusinessDate | null; readonly endDate: BusinessDate | null; readonly statuses: readonly DocumentStatus[]; readonly fromWarehouseIds: readonly EntityId<"warehouse">[]; readonly toWarehouseIds: readonly EntityId<"warehouse">[]; readonly number: string | null }
export interface TransferListQuery { readonly filter: TransferQueryFilter; readonly page: number; readonly pageSize: number }
export interface TransferWarehouseQuery { readonly search: string; readonly selectedIds: readonly EntityId<"warehouse">[]; readonly page: number; readonly pageSize: number }
export interface TransferWarehouseReference { readonly id: EntityId<"warehouse">; readonly name: string; readonly hallId: EntityId<"hall">; readonly hallName: string; readonly enabled: boolean; readonly hallEnabled: boolean }
export interface TransferWarehousePage { readonly page: number; readonly pageSize: number; readonly exactTotal: bigint; readonly items: readonly TransferWarehouseReference[] }
export interface TransferDetailQuery { readonly transferId: EntityId<"transfer"> }
export interface TransferHistoryQuery { readonly transferId: EntityId<"transfer">; readonly page: number; readonly pageSize: number }
export interface TransferHistoryEntry { readonly id: EntityId<"audit">; readonly operationId: EntityId<"operation">; readonly actorAccountId: EntityId<"account">; readonly action: TransferAction; readonly occurredAt: string; readonly oldVersion: Version | null; readonly newVersion: Version }
export interface TransferHistoryPage extends TransferHistoryQuery { readonly exactTotal: bigint; readonly items: readonly TransferHistoryEntry[] }
export type TransferReadIntent = { readonly kind: "list"; readonly parameters: TransferListQuery } | { readonly kind: "history"; readonly parameters: TransferHistoryQuery } | { readonly kind: "detail"; readonly parameters: TransferDetailQuery } | { readonly kind: "warehouses"; readonly parameters: TransferWarehouseQuery };
export interface TransferReadScopeClause { readonly fromHallId?: EntityId<"hall">; readonly toHallId?: EntityId<"hall">; readonly fromWarehouseId?: EntityId<"warehouse">; readonly toWarehouseId?: EntityId<"warehouse">; readonly createdByAccountId?: EntityId<"account">; readonly createdHallId?: EntityId<"hall">; readonly createdRole?: TransferRole }
export type TransferReadScope = { readonly kind: "all" } | { readonly kind: "restricted"; readonly clauses: readonly TransferReadScopeClause[] };
export interface TransferQueryAuthorization { authorize(actor: TransferActor, intent: TransferReadIntent, signal: AbortSignal): Promise<TransferReadScope> }
export interface TransferScopedRead<P> { readonly actor: TransferActor; readonly scope: TransferReadScope; readonly parameters: P; readonly signal: AbortSignal }
export interface TransferReferenceNames { readonly fromWarehouseName: string; readonly toWarehouseName: string; readonly fromHallName: string; readonly toHallName: string; readonly fromHallId?: EntityId<"hall">; readonly toHallId?: EntityId<"hall">; readonly responsibleName: string | null; readonly createdByName: string | null; readonly approvedByName: string | null }
export type TransferSummary = Pick<RuntimeTransferHeader, "id" | "number" | "businessDate" | "fromWarehouseId" | "toWarehouseId" | "status" | "version" | "createdByAccountId" | "createdAt" | "updatedAt" | "responsibleStaffId"> & TransferReferenceNames & { readonly totalQuantity: bigint };
export type OrdinaryTransferSummary = TransferSummary & OrdinaryDocumentIdentity;
export interface OrdinaryTransferTotalsQuery { readonly filter: TransferQueryFilter; readonly expectedRevision: string }
export interface OrdinaryTransferTotals { readonly totalQuantity: bigint }
export interface TransferListPage { readonly page: number; readonly pageSize: number; readonly exactTotal: bigint; readonly items: readonly TransferSummary[] }
export type TransferUnifiedSummary = (TransferSummary & DocumentListIdentity & { readonly dataset: "LIVE"; readonly batchId: null }) | (Omit<TransferSummary, "businessDate" | "createdByAccountId" | "createdAt" | "updatedAt" | "createdByName" | "fromWarehouseName" | "toWarehouseName" | "fromHallName" | "toHallName" | "totalQuantity"> & DocumentListIdentity & { readonly dataset: "HISTORY"; readonly batchId: string; readonly businessDate: BusinessDate | null; readonly createdByAccountId: null; readonly createdAt: string | null; readonly updatedAt: string | null; readonly createdLocalAt: string | null; readonly updatedLocalAt: string | null; readonly createdByName: string | null; readonly fromWarehouseName: string | null; readonly toWarehouseName: string | null; readonly fromHallName: string | null; readonly toHallName: string | null; readonly totalQuantity: bigint | null });
export interface TransferUnifiedListPage { readonly page: number; readonly pageSize: number; readonly exactTotal: bigint; readonly items: readonly TransferUnifiedSummary[]; readonly historyCoverage: DocumentHistoryCoverage; readonly totals: { readonly totalQuantity: bigint | null } }
export interface TransferCatalogSku { readonly skuId: EntityId<"sku">; readonly productId: EntityId<"product">; readonly productCode: string; readonly productName: string; readonly colorId: EntityId<"color">; readonly colorName: string; readonly fitId: EntityId<"fit">; readonly fitName: string; readonly sizeId: EntityId<"size">; readonly sizeGroupId: EntityId<"sizeGroup"> }
export interface TransferCatalogSizeGroup { readonly sizeGroupId: EntityId<"sizeGroup">; readonly code: string; readonly name: string; readonly members: readonly { readonly sizeId: EntityId<"size">; readonly code: string | null; readonly name: string; readonly displayOrder: number }[] }
export interface TransferDetailCatalog { readonly skus: readonly TransferCatalogSku[]; readonly sizeGroups: readonly TransferCatalogSizeGroup[] }
export interface TransferDetail { readonly categorySummary?: DocumentCategorySummary; readonly document: TransferDocument; readonly stockBasis: "RUNTIME_LEDGER" | "CUTOFF_HISTORY"; readonly references: TransferReferenceNames; readonly catalog: TransferDetailCatalog }
export interface TrustedTransferSnapshotReader {
  readHistory?(read: TransferScopedRead<TransferHistoryQuery>): Promise<TransferHistoryPage>;
  readTotals?(read: TransferScopedRead<OrdinaryTransferTotalsQuery>): Promise<OrdinaryDocumentTotals<OrdinaryTransferTotals>>;
  readList(read: TransferScopedRead<TransferListQuery>): Promise<TransferListPage | TransferUnifiedListPage | OrdinaryDocumentPage<OrdinaryTransferSummary>>;
  readDetail(read: TransferScopedRead<TransferDetailQuery>, currentListCategories?: true): Promise<TransferDetail>;
  readWarehouses(read: TransferScopedRead<TransferWarehouseQuery>): Promise<TransferWarehousePage>;
}
export interface TransferQueryDependencies { readonly authorization: TransferQueryAuthorization; readonly reader: TrustedTransferSnapshotReader }

export function invalidTransferQuery(): never { throw new DomainError("INVALID_TRANSFER_QUERY", "Invalid transfer read parameters"); }
function rec(v: unknown, keys: readonly string[], opt: readonly string[] = []): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) invalidTransferQuery();
  const r = v as Record<string, unknown>;
  if (!keys.every(k => Object.hasOwn(r, k)) || Object.keys(r).some(k => !keys.includes(k) && !opt.includes(k))) invalidTransferQuery();
  return r;
}
const id = <K extends EntityKind>(kind: K, v: unknown): EntityId<K> => { try { if (typeof v !== "string") invalidTransferQuery(); return entityId(kind, v); } catch { return invalidTransferQuery(); } };
const ids = <K extends EntityKind>(kind: K, v: unknown): readonly EntityId<K>[] => { if (!Array.isArray(v) || v.length > 1000) invalidTransferQuery(); const out = Array.from(v, x => id(kind, x)); if (new Set(out).size !== out.length) invalidTransferQuery(); return Object.freeze(out); };
const paging = (r: Record<string, unknown>): { readonly page: number; readonly pageSize: number } => { if (typeof r.page !== "number" || !Number.isSafeInteger(r.page) || r.page < 1 || typeof r.pageSize !== "number" || !Number.isSafeInteger(r.pageSize) || r.pageSize < 1 || r.pageSize > TRANSFER_QUERY_MAX_PAGE_SIZE || !Number.isSafeInteger(r.page * r.pageSize)) invalidTransferQuery(); return { page: r.page, pageSize: r.pageSize }; };
const date = (v: unknown) => { try { if (v === null) return null; if (typeof v !== "string") invalidTransferQuery(); return businessDate(v); } catch { return invalidTransferQuery(); } };

export function parseTransferListQuery(v: unknown): TransferListQuery {
  const r = rec(v, ["filter", "page", "pageSize"]), f = rec(r.filter, ["startDate", "endDate", "statuses", "fromWarehouseIds", "toWarehouseIds", "number"]);
  const startDate = date(f.startDate), endDate = date(f.endDate);
  if ((startDate !== null && endDate !== null && startDate > endDate) || !Array.isArray(f.statuses) || f.statuses.length > 3 || new Set(f.statuses).size !== f.statuses.length || !Array.from(f.statuses).every(x => typeof x === "string" && ["DRAFT", "APPROVED", "VOID"].includes(x)) || (f.number !== null && (typeof f.number !== "string" || !f.number.length || f.number.length > 200 || f.number.trim() !== f.number || /[\u0000-\u001f\u007f]/.test(f.number)))) invalidTransferQuery();
  return Object.freeze({ ...paging(r), filter: Object.freeze({ startDate, endDate, statuses: Object.freeze([...f.statuses]) as TransferListQuery["filter"]["statuses"], fromWarehouseIds: ids("warehouse", f.fromWarehouseIds), toWarehouseIds: ids("warehouse", f.toWarehouseIds), number: f.number as string | null }) });
}
export function parseOrdinaryTransferTotalsQuery(value: unknown): OrdinaryTransferTotalsQuery {
  const r = rec(value, ["filter", "expectedRevision"]);
  if (typeof r.expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(r.expectedRevision)) invalidTransferQuery();
  return Object.freeze({ filter: parseTransferListQuery({ filter: r.filter, page: 1, pageSize: 20 }).filter, expectedRevision: r.expectedRevision });
}
export const parseTransferDetailQuery = (v: unknown): TransferDetailQuery => Object.freeze({ transferId: id("transfer", rec(v, ["transferId"]).transferId) });
export const parseTransferHistoryQuery = (v: unknown): TransferHistoryQuery => { const r = rec(v, ["transferId", "page", "pageSize"]); return Object.freeze({ transferId: id("transfer", r.transferId), ...paging(r) }); };
export function parseTransferWarehouseQuery(v: unknown): TransferWarehouseQuery {
  const r = rec(v, ["search", "selectedIds", "page", "pageSize"]);
  if (typeof r.search !== "string" || r.search.length > 200 || r.search.trim() !== r.search || /[\u0000-\u001f\u007f]/.test(r.search)) invalidTransferQuery();
  const selectedIds = ids("warehouse", r.selectedIds); if (selectedIds.length > 0 && r.search !== "") invalidTransferQuery();
  return Object.freeze({ search: r.search, selectedIds, ...paging(r) });
}
export function checkedTransferReadScope(v: TransferReadScope): TransferReadScope {
  try {
    if (v?.kind === "all") { rec(v, ["kind"]); return Object.freeze({ kind: "all" }); }
    const r = rec(v, ["kind", "clauses"]); if (r.kind !== "restricted" || !Array.isArray(r.clauses) || r.clauses.length > 1000) throw new Error("Invalid scope");
    const clauses = Array.from(r.clauses, item => {
      const c = rec(item, [], ["fromHallId", "toHallId", "fromWarehouseId", "toWarehouseId", "createdByAccountId", "createdHallId", "createdRole"]); if (!Object.keys(c).length) throw new Error("Empty scope clause");
      const out: Record<string, string> = {};
      for (const [k, kind] of [["fromHallId", "hall"], ["toHallId", "hall"], ["fromWarehouseId", "warehouse"], ["toWarehouseId", "warehouse"], ["createdByAccountId", "account"], ["createdHallId", "hall"]] as const) if (Object.hasOwn(c, k)) out[k] = id(kind, c[k]);
      if (Object.hasOwn(c, "createdRole")) { if (typeof c.createdRole !== "string" || !["ADMIN", "WAREHOUSE", "SALESPERSON"].includes(c.createdRole)) throw new Error("Invalid creation role"); out.createdRole = c.createdRole; }
      return Object.freeze(out) as TransferReadScopeClause;
    });
    if (!clauses.length) throw new DomainError("FORBIDDEN", "No authorized transfer scope");
    return Object.freeze({ kind: "restricted", clauses: Object.freeze(clauses) });
  } catch (e) { if (e instanceof DomainError && e.code === "FORBIDDEN") throw e; throw new Error("Invalid trusted transfer read scope"); }
}
export const activeTransferRead = (signal: AbortSignal): void => { if (signal.aborted) throw new DomainError("TRANSFER_READ_ABORTED", "Transfer read is no longer active"); };

const checkedActor = (actor: TransferActor): TransferActor => checkedRoleActor(actor, "Invalid trusted transfer actor");
export const createSourceConfirmedTransferQueryAuthorization = (): TransferQueryAuthorization => ({
  async authorize(actor, _intent, signal) {
    const t = checkedActor(actor); activeTransferRead(signal);
    if (t.role !== "SALESPERSON") return { kind: "all" };
    requireDomain(t.hallId !== null, "FORBIDDEN", "Salesperson requires an authoritative current hall");
    return { kind: "restricted", clauses: [{ fromHallId: t.hallId }, { toHallId: t.hallId }, { createdHallId: t.hallId, createdRole: "SALESPERSON" }] };
  },
});
export function createTransferQueryService(deps: TransferQueryDependencies) {
  if (typeof deps?.authorization?.authorize !== "function" || typeof deps?.reader?.readList !== "function" || typeof deps?.reader?.readDetail !== "function" || typeof deps?.reader?.readWarehouses !== "function") throw new TypeError("Transfer queries require explicit trusted authorization and snapshot reader providers");
  const authorize = deps.authorization.authorize.bind(deps.authorization), { reader } = deps, history = reader.readHistory?.bind(reader);
  async function read<P, R>(actor: TransferActor, parameters: P, intent: TransferReadIntent, signal: AbortSignal, work: (read: TransferScopedRead<P>) => Promise<R>): Promise<R> {
    const trustedActor = checkedActor(actor); activeTransferRead(signal);
    const scope = checkedTransferReadScope(await authorize(trustedActor, Object.freeze(intent), signal)); activeTransferRead(signal);
    const result = await work(Object.freeze({ actor: trustedActor, scope, parameters, signal })); activeTransferRead(signal); return result;
  }
  return Object.freeze({
    readTotals: (actor: TransferActor, input: unknown, signal: AbortSignal) => { const p = parseOrdinaryTransferTotalsQuery(input); return read(actor, p, { kind: "list", parameters: parseTransferListQuery({ filter: p.filter, page: 1, pageSize: 20 }) }, signal, s => { requireDomain(typeof reader.readTotals === "function", "ORDINARY_DOCUMENTS_NOT_READY", "Ordinary totals reader required"); return reader.readTotals(s); }); },
    readList: (actor: TransferActor, input: unknown, signal: AbortSignal) => { const p = parseTransferListQuery(input); return read(actor, p, { kind: "list", parameters: p }, signal, reader.readList.bind(reader)); },
    readWarehouses: (actor: TransferActor, input: unknown, signal: AbortSignal) => { const p = parseTransferWarehouseQuery(input); return read(actor, p, { kind: "warehouses", parameters: p }, signal, reader.readWarehouses.bind(reader)); },
    readHistory: (actor: TransferActor, input: unknown, signal: AbortSignal) => { const p = parseTransferHistoryQuery(input); return read(actor, p, { kind: "history", parameters: p }, signal, s => { requireDomain(history !== undefined, "TRANSFER_HISTORY_UNAVAILABLE", "Explicit operation history reader required"); return history(s); }); },
    readDetail: (actor: TransferActor, input: unknown, signal: AbortSignal, currentListCategories?: true) => { const p = parseTransferDetailQuery(input); return read(actor, p, { kind: "detail", parameters: p }, signal, s => currentListCategories ? reader.readDetail(s, true) : reader.readDetail(s)); },
  });
}
