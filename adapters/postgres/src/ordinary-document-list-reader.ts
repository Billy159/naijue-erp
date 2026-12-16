import { createHash } from 'node:crypto';
import { effectiveOperationalRole, isSalespersonOnly } from '../../../packages/domain/src/roles.ts';
import { runRepeatableReadSnapshot, type PgClient, type PgPool, type PgQueryResult } from './pg-transactions.ts';
import type { ActorContext } from '../../../packages/application/src/ports.ts';
import type { OrdinarySalesSummary } from '../../../packages/application/src/ordinary-document-query.ts';
import type { DocumentCategorySummary, DocumentProductSummary, SalesListQuery, SalesQueryFilter, SalesReadScope, SalesScopedRead, SalesSummaryQuantities } from '../../../packages/application/src/sales-query-ports.ts';
import type { TransferListQuery, TransferQueryFilter, TransferReadScope, TransferScopedRead, TransferSummary } from '../../../packages/application/src/transfer-query-ports.ts';
import { checkedSalesReadScope, parseSalesListQuery } from '../../../packages/application/src/sales-query-validation.ts';
import { checkedTransferReadScope, parseTransferListQuery } from '../../../packages/application/src/transfer-query-validation.ts';
import { DomainError, requireDomain } from '../../../packages/domain/src/errors.ts';
import { businessDate, decimalToMinor, entityId } from '../../../packages/domain/src/values.ts';
import { entityIdFromSql as id, enumFromSql as choice, moneyFromSql, nullableEntityIdFromSql as nullableId, nullableString, sqlUtcTimestamp, stringValue, versionFromSql } from './codec.ts';
import { sourceConfirmedReadIdentityOn, type CurrentIdentity } from './source-confirmed-read-authorization.ts';

export type PgOrdinaryDocumentResult = PgQueryResult;
export type PgOrdinaryDocumentClient = PgClient;
export type PgOrdinaryDocumentPool = PgPool;
export interface OrdinaryDocumentRuntime27Capability {
  readonly profile: 'EXACT27'; readonly contract: 'UNIFIED_ORDINARY_RUNTIME27_V1';
  readonly assertReady: (client: object, purpose: 'ORDINARY_DOCUMENT_READ') => Promise<void>;
}
export interface OrdinaryDocumentListOptions {
  readonly profile: 'source-confirmed-ordinary-documents-v1';
  readonly runtime27: OrdinaryDocumentRuntime27Capability;
  readonly databaseGeneration: string; readonly schemaDigest: string;
}
export interface NativeOrdinaryDocumentListOptions {
  readonly profile: 'source-confirmed-unified-native-v1';
  readonly runtime27: OrdinaryDocumentRuntime27Capability;
}
export interface OrdinaryDocumentIdentity {
  readonly dataset: 'LIVE'; readonly batchId: null; readonly documentId: string; readonly effectiveVersion: number;
  readonly productSummary: DocumentProductSummary; readonly categorySummary: DocumentCategorySummary;
}
export type { OrdinarySalesSummary } from '../../../packages/application/src/ordinary-document-query.ts';
export type OrdinaryTransferSummary = TransferSummary & OrdinaryDocumentIdentity;
export interface OrdinaryDocumentPage<T, TTotals = unknown> {
  readonly profile: 'ORDINARY_DOCUMENT_LIST_V1'; readonly page: number; readonly pageSize: number;
  readonly exactTotal: bigint; readonly readRevision: string; readonly items: readonly T[];
  readonly draftCount?: bigint; readonly totals?: TTotals;
}
export interface OrdinarySalesTotalsQuery { readonly filter: SalesQueryFilter; readonly expectedRevision: string }
export interface OrdinarySalesTotals extends SalesSummaryQuantities {
  readonly grossAmount: bigint; readonly orderDiscount: bigint; readonly netDue: bigint;
}
export interface OrdinaryTransferTotalsQuery { readonly filter: TransferQueryFilter; readonly expectedRevision: string }
export interface OrdinaryTransferTotals { readonly totalQuantity: bigint }
export interface OrdinaryDocumentTotals<T> {
  readonly profile: 'ORDINARY_DOCUMENT_TOTALS_V1'; readonly readRevision: string; readonly exactTotal: bigint; readonly totals: T;
}
type Kind = 'sales' | 'transfers';
type Scope = SalesReadScope | TransferReadScope;
type Parameters = SalesListQuery | TransferListQuery;
type Query = (sql: string, values?: unknown[]) => Promise<PgOrdinaryDocumentResult>;
type RevisionContext = { readonly queryIdentity: readonly unknown[]; readonly scopeIdentity: readonly unknown[]; readonly identity: CurrentIdentity; readonly scope: Scope; readonly native: boolean; readonly snapshot: string };
type PageRows = { readonly exactTotal: bigint; readonly rows: readonly Record<string, unknown>[] };
const revisionPattern = /^[a-f0-9]{64}$/;
const pageRevisionVersion = '02';
const pageNumberWidth = 14; // A safe JSON integer can occupy up to fourteen hexadecimal digits.
const pageSizeWidth = 2; // Both document lists cap the page size at 200.
const pageNumberEnd = pageRevisionVersion.length + pageNumberWidth;
const pageSizeEnd = pageNumberEnd + pageSizeWidth;
const cacheSuffixWidth = 14;
const salesFrom = 'naijue_erp.sales_header h';
const transferFrom = 'naijue_erp.transfer_header h JOIN naijue_erp.warehouse fw ON fw.id=h.from_warehouse_id JOIN naijue_erp.warehouse tw ON tw.id=h.to_warehouse_id';
/** A statement-local plan expression; distinct statements still verify their snapshot. */
export const STATEMENT_PUBLICATION_READY_SQL = '(SELECT naijue_erp.standard_business_ready())';
/** Explicit predicate complements verified runtime-role RLS; it is never an authorization grant. */
export const ORDINARY_DOCUMENT_PUBLICATION_SQL = `${STATEMENT_PUBLICATION_READY_SQL} AND (h.import_batch_id IS NULL OR EXISTS(SELECT 1 FROM naijue_erp.import_batch b WHERE b.id=h.import_batch_id AND b.status='IMPORTED'))`;
function fail(message: string): never { throw new DomainError('INVALID_DATABASE_VALUE', message); }
function one(result: PgOrdinaryDocumentResult): Record<string, unknown> { if (result.rows.length !== 1) fail('One ordinary aggregate row required'); return result.rows[0]!; }
/** Detail readers authorize the parent on the same snapshot before loading child data. */
export async function addOrdinaryDetailScopeOn(
  options: OrdinaryDocumentListOptions | NativeOrdinaryDocumentListOptions | undefined,
  kind: Kind, read: { readonly actor: ActorContext; readonly signal: AbortSignal },
  predicate: { readonly parts: string[]; parameter(value: unknown): string },
  query: Query, client: object, assertActive: (signal: AbortSignal) => void,
  publicationRow: (result: PgOrdinaryDocumentResult) => Record<string, unknown>,
): Promise<CurrentIdentity | undefined> {
  if (!options) return undefined;
  await options.runtime27.assertReady(client, 'ORDINARY_DOCUMENT_READ'); assertActive(read.signal);
  const identity = await sourceConfirmedReadIdentityOn({ query }, read.actor, read.signal);
  const ready = publicationRow(await query('/* ordinary-detail:ready */ SELECT naijue_erp.standard_business_ready() AS business_ready'));
  requireDomain(typeof ready.business_ready === 'boolean', 'INVALID_DATABASE_VALUE', 'Explicit ordinary publication state required');
  requireDomain(ready.business_ready, 'ORDINARY_DOCUMENTS_NOT_READY', 'Ordinary documents are not published');
  predicate.parts.push(options.profile === 'source-confirmed-unified-native-v1' ? STATEMENT_PUBLICATION_READY_SQL : ORDINARY_DOCUMENT_PUBLICATION_SQL);
  const opRole = effectiveOperationalRole(identity);
  if (kind !== 'sales') requireDomain(opRole === 'ADMIN' || opRole === 'WAREHOUSE' || opRole === 'SALESPERSON', 'FORBIDDEN', 'Current account cannot read transfers');
  if (kind === 'sales' ? isSalespersonOnly(identity) : opRole === 'SALESPERSON') {
    requireDomain(identity.hallId !== null, 'FORBIDDEN', 'Current salesperson hall required');
    const hall = `${predicate.parameter(identity.hallId)}::uuid`;
    predicate.parts.push(kind === 'sales' ? `(h.hall_id=${hall} OR h.created_by_account_id=${predicate.parameter(identity.accountId)}::uuid)`
      : `(fw.hall_id=${hall} OR tw.hall_id=${hall} OR (h.created_hall_id=${hall} AND h.created_role='SALESPERSON'))`);
  }
  return identity;
}
function exact(value: unknown, unsigned = false): bigint {
  if (typeof value !== 'string' || !(unsigned ? /^(0|[1-9]\d*)$/ : /^(0|[1-9]\d*|-[1-9]\d*)$/).test(value)) fail('Exact ordinary decimal integer required');
  return BigInt(value);
}
function nullableExact(value: unknown, unsigned = false): bigint | null { return value === null ? null : exact(value, unsigned); }
function quantities(row: Record<string, unknown>): SalesSummaryQuantities {
  const quantity = nullableExact(row.quantity), incomingQuantity = nullableExact(row.incoming_quantity, true), outgoingQuantity = nullableExact(row.outgoing_quantity, true);
  requireDomain(quantity === null ? incomingQuantity === null && outgoingQuantity === null : incomingQuantity !== null && outgoingQuantity !== null && quantity === outgoingQuantity - incomingQuantity,
    'INVALID_DATABASE_VALUE', 'Unknown gift classification and signed quantities must remain consistent');
  return { quantity, incomingQuantity, outgoingQuantity };
}
function products(row: Record<string, unknown>): DocumentProductSummary {
  const productCount = nullableExact(row.product_count, true);
  requireDomain(Array.isArray(row.product_items) && row.product_items.length <= 3 && typeof row.product_has_more === 'boolean', 'INVALID_DATABASE_VALUE', 'Bounded product preview required');
  const seen = new Set<string>();
  const items = row.product_items.map((item: unknown) => {
    requireDomain(item !== null && typeof item === 'object' && !Array.isArray(item), 'INVALID_DATABASE_VALUE', 'Product preview item required');
    const value = item as Record<string, unknown>, productId = nullableId('product', value.productId);
    requireDomain(productId === null || !seen.has(productId), 'INVALID_DATABASE_VALUE', 'Duplicate product preview identity'); if (productId !== null) seen.add(productId);
    return { productId, productCodeSnapshot: nullableString(value.productCodeSnapshot), productNameSnapshot: nullableString(value.productNameSnapshot) };
  });
  requireDomain(productCount === null || BigInt(items.length) === (productCount > 3n ? 3n : productCount) && row.product_has_more === (productCount > 3n), 'INVALID_DATABASE_VALUE', 'Product preview count mismatch');
  return { productCount, items, hasMore: row.product_has_more };
}
function categories(row: Record<string, unknown>, kind: Kind, unknownQuantity: boolean): DocumentCategorySummary {
  const metric = kind === 'sales' ? 'QUANTITY' : 'PRODUCT_COUNT';
  const stockBasis = choice(row.stock_basis, ['RUNTIME_LEDGER', 'CUTOFF_HISTORY']);
  // Imported documents are ordinary rows, but current catalog labels are not historical evidence.
  if (kind === 'sales' && (stockBasis === 'CUTOFF_HISTORY' || unknownQuantity)) return { basis: 'UNKNOWN', metric, items: [], hasMore: false, categoryCount: null };
  requireDomain(Array.isArray(row.category_items) && row.category_items.length <= 3 && typeof row.category_has_more === 'boolean', 'INVALID_DATABASE_VALUE', 'Bounded category preview required');
  const categoryCount = exact(row.category_count, true), seen = new Set<string | null>();
  const items = row.category_items.map((item: unknown) => {
    requireDomain(item !== null && typeof item === 'object' && !Array.isArray(item), 'INVALID_DATABASE_VALUE', 'Category preview item required');
    const value = item as Record<string, unknown>, categoryId = nullableId('category', value.categoryId), categoryName = nullableString(value.categoryName), amount = exact(value.value, kind !== 'sales');
    requireDomain((categoryId === null) === (categoryName === null) && !seen.has(categoryId) && amount !== 0n, 'INVALID_DATABASE_VALUE', 'Category preview identity/value mismatch'); seen.add(categoryId);
    return { categoryId, categoryName, value: amount };
  });
  requireDomain(BigInt(items.length) === (categoryCount > 3n ? 3n : categoryCount) && row.category_has_more === (categoryCount > 3n), 'INVALID_DATABASE_VALUE', 'Category preview count mismatch');
  return { basis: 'CURRENT', metric, items, hasMore: row.category_has_more, categoryCount };
}
function salesCurrentCategoryNames(value: unknown): readonly string[] {
  requireDomain(Array.isArray(value) && value.length <= 3 && value.every(name => typeof name === 'string' && name.trim().length > 0)
    && new Set(value).size === value.length, 'INVALID_DATABASE_VALUE', 'Bounded current category labels required');
  return value as string[];
}
const DRAFT_APPROVAL_FLAG_SET = new Set(['BELOW_MINIMUM_PRICE', 'GIFT_OR_ZERO', 'INSUFFICIENT_STOCK']);
function draftApprovalFlags(value: unknown): readonly ('BELOW_MINIMUM_PRICE' | 'GIFT_OR_ZERO' | 'INSUFFICIENT_STOCK')[] | undefined {
  if (value === undefined || value === null) return undefined;
  requireDomain(
    Array.isArray(value)
    && value.length <= 3
    && value.every(flag => typeof flag === 'string' && DRAFT_APPROVAL_FLAG_SET.has(flag))
    && new Set(value).size === value.length,
    'INVALID_DATABASE_VALUE',
    'Bounded draft approval flags required',
  );
  return value.length > 0 ? (value as ('BELOW_MINIMUM_PRICE' | 'GIFT_OR_ZERO' | 'INSUFFICIENT_STOCK')[]) : undefined;
}
function salesSummary(row: Record<string, unknown>): OrdinarySalesSummary {
  const documentId = id('sales', row.id), version = versionFromSql(row.version), q = quantities(row);
  const currentPureReturn = row.stock_basis === 'RUNTIME_LEDGER' && row.business_type === 'RETURN' && row.pure_return_lines === true;
  const approvalFlags = row.status === 'DRAFT' ? draftApprovalFlags(row.draft_approval_flags) : undefined;
  // The list presents the stored document hall and warehouse. Historical
  // source proof belongs to detail, not to this page's availability.
  return { id: documentId, number: stringValue(row.number), businessType: choice(row.business_type, ['SALE', 'RETURN', 'EXCHANGE']), businessDate: businessDate(stringValue(row.business_date)),
    hallId: nullableId('hall', row.hall_id), customerId: id('customer', row.customer_id), salespersonId: nullableId('staff', row.salesperson_id), warehouseId: id('warehouse', row.warehouse_id),
    status: choice(row.status, ['DRAFT', 'APPROVED', 'VOID']), version, grossAmount: moneyFromSql(row.gross_amount), orderDiscount: moneyFromSql(row.order_discount), netDue: moneyFromSql(row.net_due),
    updatedAt: nullableString(row.updated_at), responsibleStaffId: nullableId('staff', row.responsible_staff_id), responsibleName: nullableString(row.responsible_name), createdByName: nullableString(row.created_by_name),
    hallName: nullableString(row.hall_name), warehouseName: stringValue(row.warehouse_name), customerName: stringValue(row.customer_name), salespersonName: nullableString(row.salesperson_name), ...q, ...(currentPureReturn ? {currentPureReturn:true as const} : {}),
    dataset: 'LIVE', batchId: null, documentId, effectiveVersion: version, productSummary: products(row), categorySummary: categories(row, 'sales', q.quantity === null),
    ...(row.current_category_names === undefined ? {} : { currentCategoryNames: salesCurrentCategoryNames(row.current_category_names) }),
    ...(approvalFlags === undefined ? {} : { draftApprovalFlags: approvalFlags }) };
}
function transferSummary(row: Record<string, unknown>): OrdinaryTransferSummary {
  const documentId = id('transfer', row.id), version = versionFromSql(row.version);
  const approvalFlags = row.status === 'DRAFT' ? draftApprovalFlags(row.draft_approval_flags) : undefined;
  return { id: documentId, number: stringValue(row.number), businessDate: businessDate(stringValue(row.business_date)), fromWarehouseId: id('warehouse', row.from_warehouse_id), toWarehouseId: id('warehouse', row.to_warehouse_id),
    status: choice(row.status, ['DRAFT', 'APPROVED', 'VOID']), version, createdByAccountId: nullableId('account', row.created_by_account_id), createdAt: nullableString(row.created_at), updatedAt: nullableString(row.updated_at),
    responsibleStaffId: nullableId('staff', row.responsible_staff_id), responsibleName: nullableString(row.responsible_name), createdByName: nullableString(row.created_by_name), approvedByName: nullableString(row.approved_by_name),
    fromWarehouseName: stringValue(row.from_warehouse_name), toWarehouseName: stringValue(row.to_warehouse_name), fromHallName: stringValue(row.from_hall_name), toHallName: stringValue(row.to_hall_name), totalQuantity: exact(row.quantity, true),
    dataset: 'LIVE', batchId: null, documentId, effectiveVersion: version, productSummary: products(row), categorySummary: categories(row, 'transfers', false),
    ...(approvalFlags === undefined ? {} : { draftApprovalFlags: approvalFlags }) };
}
function canonical(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonical(item)]));
  return value;
}
function unordered(values: readonly unknown[]): unknown[] { return values.map(canonical).sort((a, b) => { const x = JSON.stringify(a), y = JSON.stringify(b); return x < y ? -1 : x > y ? 1 : 0; }); }
function revisionScope(scope: Scope): unknown { return scope.kind === 'all' ? scope : { kind: scope.kind, clauses: unordered(scope.clauses) }; }
function revisionFilter(filter: Parameters['filter']): unknown { return Object.fromEntries(Object.entries(filter).map(([key, value]) => [key, Array.isArray(value) ? unordered(value) : value])); }
function pageRevision(context: RevisionContext, parameters: Parameters, page: PageRows): string {
  const position = pageRevisionVersion
    + parameters.page.toString(16).padStart(pageNumberWidth, '0')
    + parameters.pageSize.toString(16).padStart(pageSizeWidth, '0');
  const stableRows = page.rows.map(({ draft_approval_flags: _flags, ...rest }) => rest);
  const content = JSON.stringify(canonical([context.queryIdentity, page.exactTotal, stableRows]));
  const proof = createHash('sha256').update(content).digest('hex').slice(0, 64 - position.length - cacheSuffixWidth);
  // Snapshot changes keep the client's cached totals fresh when it rereads an unchanged page.
  const cache = createHash('sha256').update(context.snapshot).digest('hex').slice(0, cacheSuffixWidth);
  return position + proof + cache;
}
function actorCopy(actor: ActorContext): ActorContext {
  requireDomain(actor !== null && typeof actor === 'object' && Object.hasOwn(actor, 'hallId'), 'FORBIDDEN', 'Explicit current actor required');
  const base = { accountId: entityId('account', actor.accountId), hallId: actor.hallId === null ? null : entityId('hall', actor.hallId) };
  return Object.freeze('role' in actor ? { ...base, role: choice(actor.role, ['ADMIN', 'FINANCE', 'WAREHOUSE', 'SALESPERSON']) } : base);
}
function ownBag(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
}
export function checkedOrdinaryDocumentListOptions(options: OrdinaryDocumentListOptions | NativeOrdinaryDocumentListOptions): OrdinaryDocumentListOptions | NativeOrdinaryDocumentListOptions {
  if (ownBag(options, ['profile', 'runtime27']) && options.profile === 'source-confirmed-unified-native-v1') {
    const r = options.runtime27;
    if (!ownBag(r, ['profile', 'contract', 'assertReady']) || r.profile !== 'EXACT27' || r.contract !== 'UNIFIED_ORDINARY_RUNTIME27_V1' || typeof r.assertReady !== 'function') throw new TypeError('Actual native runtime27 read capability required');
    const verify = r.assertReady;
    return Object.freeze({profile:'source-confirmed-unified-native-v1', runtime27:Object.freeze({profile:'EXACT27',contract:'UNIFIED_ORDINARY_RUNTIME27_V1',async assertReady(c:object,p:'ORDINARY_DOCUMENT_READ'){const value:unknown=await verify(c,p);if(value!==undefined)throw new TypeError('Runtime27 proof must throw on failure');}})});
  }
  if (!ownBag(options, ['profile', 'runtime27', 'databaseGeneration', 'schemaDigest']) || options.profile !== 'source-confirmed-ordinary-documents-v1'
    || !ownBag(options.runtime27, ['profile', 'contract', 'assertReady']) || options.runtime27.profile !== 'EXACT27' || options.runtime27.contract !== 'UNIFIED_ORDINARY_RUNTIME27_V1' || typeof options.runtime27.assertReady !== 'function'
    || typeof options.databaseGeneration !== 'string' || !options.databaseGeneration.trim() || options.databaseGeneration.length > 512 || typeof options.schemaDigest !== 'string' || !revisionPattern.test(options.schemaDigest)) throw new TypeError('Explicit independently verified27 ordinary read capability and database generation required');
  const proof = options.runtime27.assertReady;
  return Object.freeze({ profile: 'source-confirmed-ordinary-documents-v1', databaseGeneration: options.databaseGeneration, schemaDigest: options.schemaDigest,
    runtime27: Object.freeze({ profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1', async assertReady(client: object, purpose: 'ORDINARY_DOCUMENT_READ') { const result: unknown = await proof(client, purpose); if (result !== undefined) throw new TypeError('Runtime27 proof must complete without a boolean substitute'); } }) });
}
class Predicate {
  readonly values: unknown[] = []; readonly parts: string[];
  bind(value: unknown): string { this.values.push(value); return `$${this.values.length}`; }
  constructor(kind: Kind, scope: Scope, identity: CurrentIdentity, parameters: Parameters, native: boolean) {
    this.parts = [native ? STATEMENT_PUBLICATION_READY_SQL : ORDINARY_DOCUMENT_PUBLICATION_SQL];
    const columns: Readonly<Record<string, string>> = kind === 'sales' ? { hallId: 'h.hall_id', warehouseId: 'h.warehouse_id', salespersonId: 'h.salesperson_id', createdByAccountId: 'h.created_by_account_id', createdHallId: 'h.created_hall_id' }
      : { fromHallId: 'fw.hall_id', toHallId: 'tw.hall_id', fromWarehouseId: 'h.from_warehouse_id', toWarehouseId: 'h.to_warehouse_id', createdByAccountId: 'h.created_by_account_id', createdHallId: 'h.created_hall_id', createdRole: 'h.created_role' };
    if (scope.kind === 'restricted') this.parts.push(`(${scope.clauses.map(clause => `(${Object.entries(clause).map(([key, value]) => `${columns[key]}=${this.bind(value)}::${key === 'createdRole' ? 'text' : 'uuid'}`).join(' AND ')})`).join(' OR ')})`);
    const opRole = effectiveOperationalRole(identity);
    if (kind !== 'sales') requireDomain(opRole === 'ADMIN' || opRole === 'WAREHOUSE' || opRole === 'SALESPERSON', 'FORBIDDEN', 'Current account cannot read transfers');
    if (kind === 'sales' ? isSalespersonOnly(identity) : opRole === 'SALESPERSON') {
      requireDomain(identity.hallId !== null, 'FORBIDDEN', 'Current salesperson hall required'); const hall = `${this.bind(identity.hallId)}::uuid`;
      this.parts.push(kind === 'sales' ? `(h.hall_id=${hall} OR h.created_by_account_id=${this.bind(identity.accountId)}::uuid)` : `(fw.hall_id=${hall} OR tw.hall_id=${hall} OR (h.created_hall_id=${hall} AND h.created_role='SALESPERSON'))`);
    }
    const filter = parameters.filter;
    this.parts.push("h.status <> 'VOID'");
    for (const [date, operator] of [[filter.startDate, '>='], [filter.endDate, '<=']] as const) if (date !== null) this.parts.push(`h.business_date${operator}${this.bind(date)}::date`);
    const dimensions: readonly (readonly [readonly unknown[], string, string])[] = kind === 'sales'
      ? (() => { const f = filter as SalesQueryFilter; return [[f.statuses, 'status', 'text'], [f.businessTypes, 'business_type', 'text'], [f.hallIds, 'hall_id', 'uuid'], [f.salespersonIds, 'salesperson_id', 'uuid'], [f.customerIds, 'customer_id', 'uuid'], [f.warehouseIds, 'warehouse_id', 'uuid']] as const; })()
      : (() => { const f = filter as TransferQueryFilter; return [[f.statuses, 'status', 'text'], [f.fromWarehouseIds, 'from_warehouse_id', 'uuid'], [f.toWarehouseIds, 'to_warehouse_id', 'uuid']] as const; })();
    for (const [values, column, cast] of dimensions) if (values.length) this.parts.push(`h.${column}=ANY(${this.bind([...values])}::${cast}[])`);
    if (filter.productIds?.length) this.parts.push(`EXISTS (SELECT 1 FROM naijue_erp.${kind === 'sales' ? 'sales_line' : 'transfer_line'} l JOIN naijue_erp.sku s ON s.id=l.sku_id WHERE l.${kind === 'sales' ? 'sales_id' : 'transfer_id'}=h.id AND l.is_current AND s.product_id=ANY(${this.bind([...filter.productIds])}::uuid[]))`);
    if (filter.number !== null) this.parts.push(`strpos(lower(h.number),lower(${this.bind(filter.number)}::text))>0`);
  }
  where(): string { return this.parts.map(part => `(${part})`).join(' AND '); }
}
function quantityMetrics(source: string, sales: boolean): string {
  return `SELECT document_id,
    sum(quantity) AS quantity,
    sum(CASE WHEN quantity<0 THEN -quantity ELSE 0 END) AS incoming_quantity,
    sum(CASE WHEN quantity>0 THEN quantity ELSE 0 END) AS outgoing_quantity${sales ? ',bool_and(quantity<0) AS pure_return_lines' : ''}
    FROM ${source} GROUP BY document_id`;
}
function pageSql(kind: Kind, p: Predicate, parameters: Parameters, includeOrderKey = false): string {
  const lineTable = kind === 'sales' ? 'sales_line' : 'transfer_line', owner = kind === 'sales' ? 'sales_id' : 'transfer_id';
  const quantity = ['quantity', 'incoming_quantity', 'outgoing_quantity'].map(column => `CASE WHEN q.document_id IS NULL THEN '0' ELSE q.${column}::text END AS ${column}`).join(',');
  const headerColumns = kind === 'sales'
    ? `h.id,h.stock_basis,h.number,h.business_type,to_char(h.business_date,'YYYY-MM-DD') AS business_date,h.hall_id,h.customer_id,h.salesperson_id,h.warehouse_id,h.status,h.version,
       h.responsible_staff_id,responsible.name AS responsible_name,creator.name AS created_by_name,h.gross_amount::text,h.order_discount::text,h.net_due::text,${sqlUtcTimestamp('h.updated_at')} AS updated_at,
       hall.name AS hall_name,wh.name AS warehouse_name,c.name AS customer_name,sp.name AS salesperson_name`
    : `h.id,h.stock_basis,h.number,to_char(h.business_date,'YYYY-MM-DD') AS business_date,h.from_warehouse_id,h.to_warehouse_id,h.status,h.version,h.created_by_account_id,${sqlUtcTimestamp('h.created_at')} AS created_at,${sqlUtcTimestamp('h.updated_at')} AS updated_at,
       h.responsible_staff_id,responsible.name AS responsible_name,creator.name AS created_by_name,approver.name AS approved_by_name,fw.name AS from_warehouse_name,tw.name AS to_warehouse_name,fh.name AS from_hall_name,th.name AS to_hall_name`;
  const headerJoins = kind === 'sales'
    ? 'LEFT JOIN naijue_erp.hall hall ON hall.id=h.hall_id JOIN naijue_erp.warehouse wh ON wh.id=h.warehouse_id JOIN naijue_erp.customer c ON c.id=h.customer_id LEFT JOIN naijue_erp.staff sp ON sp.id=h.salesperson_id'
    : 'JOIN naijue_erp.warehouse fw ON fw.id=h.from_warehouse_id JOIN naijue_erp.warehouse tw ON tw.id=h.to_warehouse_id JOIN naijue_erp.hall fh ON fh.id=fw.hall_id JOIN naijue_erp.hall th ON th.id=tw.hall_id LEFT JOIN naijue_erp.staff approver ON approver.id=h.approved_by_staff_id';
  const from = kind === 'sales' ? salesFrom : transferFrom;
  const headerTable = kind === 'sales' ? 'sales_header' : 'transfer_header';
  const limit = `$${p.values.length + 1}`, offset = `$${p.values.length + 2}`;
  const authorizedPage = `FROM ${from} WHERE ${p.where()} ORDER BY h.created_at DESC NULLS LAST,h.id ASC LIMIT ${limit} OFFSET ${offset}::bigint`;
  // Keep the first-page top-N plan; later pages sort keys rather than wide headers.
  const pageHeaders = parameters.page === 1
    ? `page_headers AS MATERIALIZED (SELECT h.* ${authorizedPage})`
    : `page_keys AS MATERIALIZED (SELECT h.id,h.created_at ${authorizedPage}),
       page_headers AS MATERIALIZED (SELECT h.* FROM page_keys k JOIN naijue_erp.${headerTable} h ON h.id=k.id)`;
  return `/* ordinary-document:page:${kind} */ WITH ${pageHeaders},
    page_lines AS MATERIALIZED (SELECT p.id AS document_id,p.status AS doc_status,p.stock_basis,l.id AS line_id,l.line_no,l.sku_id,l.quantity::numeric AS quantity,${kind === 'sales' ? 'p.warehouse_id AS out_warehouse_id,l.is_gift,l.deal_price,l.line_amount,l.allocated_discount,cp.minimum_price' : 'p.from_warehouse_id AS out_warehouse_id,false AS is_gift'},
      s.product_id,l.product_code_snapshot,l.product_name_snapshot,cc.id AS category_id,cc.name AS category_name
      FROM page_headers p JOIN naijue_erp.${lineTable} l ON l.${owner}=p.id AND l.is_current
      LEFT JOIN naijue_erp.sku s ON s.id=l.sku_id LEFT JOIN naijue_erp.product cp ON cp.id=s.product_id LEFT JOIN naijue_erp.product_category cc ON cc.id=cp.category_id),
    draft_stock_shortage AS (SELECT d.document_id FROM (SELECT document_id,out_warehouse_id,sku_id,sum(quantity) AS net_out FROM page_lines WHERE doc_status='DRAFT' AND stock_basis='RUNTIME_LEDGER' GROUP BY document_id,out_warehouse_id,sku_id HAVING sum(quantity)>0) d LEFT JOIN naijue_erp.inventory_balance ib ON ib.warehouse_id=d.out_warehouse_id AND ib.sku_id=d.sku_id WHERE coalesce(ib.quantity,0)<d.net_out GROUP BY d.document_id),
    draft_approval_flags AS (SELECT p.id AS document_id,array_remove(ARRAY[${kind === 'sales'
      ? `CASE WHEN EXISTS (SELECT 1 FROM page_lines pl WHERE pl.document_id=p.id AND (pl.is_gift IS TRUE OR pl.deal_price<=0 OR (pl.quantity>0 AND (pl.line_amount - coalesce(pl.allocated_discount,0))<=0))) THEN 'GIFT_OR_ZERO' END,
         CASE WHEN EXISTS (SELECT 1 FROM page_lines pl WHERE pl.document_id=p.id AND pl.is_gift IS NOT TRUE AND pl.quantity>0 AND pl.minimum_price IS NOT NULL AND (pl.deal_price<pl.minimum_price OR (pl.line_amount - coalesce(pl.allocated_discount,0)) < (pl.minimum_price * pl.quantity))) THEN 'BELOW_MINIMUM_PRICE' END,
         CASE WHEN EXISTS (SELECT 1 FROM draft_stock_shortage ds WHERE ds.document_id=p.id) THEN 'INSUFFICIENT_STOCK' END`
      : `CASE WHEN EXISTS (SELECT 1 FROM draft_stock_shortage ds WHERE ds.document_id=p.id) THEN 'INSUFFICIENT_STOCK' END`}],NULL) AS flags FROM page_headers p WHERE p.status='DRAFT' AND p.stock_basis='RUNTIME_LEDGER'),
    page_metrics AS (${quantityMetrics('page_lines',kind==='sales')}),
    category_groups AS (SELECT document_id,category_id,category_name,min(line_no) AS first_line,
      ${kind === 'sales' ? 'sum(quantity)' : 'CASE WHEN bool_or(product_id IS NULL) THEN NULL ELSE count(DISTINCT product_id) END'} AS value
      FROM page_lines WHERE ${kind === 'sales' ? "stock_basis='RUNTIME_LEDGER' AND is_gift IS FALSE" : 'quantity>0'} GROUP BY document_id,category_id,category_name
      HAVING ${kind === 'sales' ? 'sum(quantity)<>0' : 'bool_or(product_id IS NULL) OR count(DISTINCT product_id)>0'}),
    category_ranked AS (SELECT *,row_number() OVER(PARTITION BY document_id ORDER BY first_line,category_id) AS category_row FROM category_groups),
    category_summaries AS (SELECT document_id,jsonb_agg(jsonb_build_object('categoryId',category_id,'categoryName',category_name,'value',value::text) ORDER BY category_row) FILTER(WHERE category_row<=3) AS category_items,
      count(*)::text AS category_count,count(*)>3 AS category_has_more FROM category_ranked GROUP BY document_id),
    ${kind === 'sales' ? `current_category_names AS (
      SELECT document_id,array_agg(category_name ORDER BY category_row) FILTER(WHERE category_row<=3) AS names
      FROM (SELECT document_id,category_name,row_number() OVER(PARTITION BY document_id ORDER BY min(line_no),category_name COLLATE "C") AS category_row
      FROM page_lines WHERE category_name IS NOT NULL AND btrim(category_name)<>'' GROUP BY document_id,category_name) ranked
      GROUP BY document_id),
    ` : ''}products AS (SELECT *,row_number() OVER(PARTITION BY document_id,coalesce(product_id::text,'line:'||line_id::text) ORDER BY line_no,line_id) AS identity_row FROM page_lines),
    previews AS (SELECT *,row_number() OVER(PARTITION BY document_id ORDER BY line_no,line_id) AS preview_row FROM products WHERE identity_row=1),
    product_summaries AS (SELECT document_id,CASE WHEN count(*) FILTER(WHERE product_id IS NULL)>0 THEN NULL ELSE count(*) END::text AS product_count,
      jsonb_agg(jsonb_build_object('productId',product_id,'productCodeSnapshot',product_code_snapshot,'productNameSnapshot',product_name_snapshot) ORDER BY preview_row) FILTER(WHERE preview_row<=3) AS product_items,
      count(*)>3 AS product_has_more FROM previews GROUP BY document_id)
    SELECT ${headerColumns}${includeOrderKey ? ',h.created_at AS list_order_created_at' : ''},${quantity},${kind==='sales'?'q.pure_return_lines,':''}CASE WHEN ps.document_id IS NULL THEN '0' ELSE ps.product_count END AS product_count,
      coalesce(ps.product_items,'[]'::jsonb) AS product_items,coalesce(ps.product_has_more,false) AS product_has_more,
      coalesce(cs.category_items,'[]'::jsonb) AS category_items,coalesce(cs.category_count,'0') AS category_count,coalesce(cs.category_has_more,false) AS category_has_more${kind === 'sales' ? ',coalesce(cn.names,ARRAY[]::text[]) AS current_category_names' : ''},coalesce(daf.flags,ARRAY[]::text[]) AS draft_approval_flags
    FROM page_headers h ${headerJoins} LEFT JOIN naijue_erp.staff responsible ON responsible.id=h.responsible_staff_id LEFT JOIN naijue_erp.staff creator ON creator.id=h.created_by_staff_id
      LEFT JOIN page_metrics q ON q.document_id=h.id LEFT JOIN product_summaries ps ON ps.document_id=h.id LEFT JOIN category_summaries cs ON cs.document_id=h.id${kind === 'sales' ? ' LEFT JOIN current_category_names cn ON cn.document_id=h.id' : ''} LEFT JOIN draft_approval_flags daf ON daf.document_id=h.id
    ORDER BY h.created_at DESC NULLS LAST,h.id ASC`;
}
function countSql(kind: Kind, p: Predicate): string {
  return `SELECT count(*)::text AS exact_total FROM ${kind === 'sales' ? salesFrom : transferFrom} WHERE ${p.where()}`;
}
function firstPageAndCountSql(kind: Kind, p: Predicate, parameters: Parameters): string {
  // Both branches keep the same authorized predicate and plans. Do not
  // window-count the wide rows or hydrate summaries outside the page.
  // LEFT JOIN preserves the exact count even when the page is empty.
  return `/* ordinary-document:initial-page:${kind} */
    WITH exact_count AS (${countSql(kind, p)}),
    first_page AS (${pageSql(kind, p, parameters, true)})
    SELECT first_page.*,exact_count.exact_total FROM exact_count LEFT JOIN first_page ON TRUE
    ORDER BY first_page.list_order_created_at DESC NULLS LAST,first_page.id ASC`;
}
// Keep authority in the original matched-header predicates. Certification is
// read in the same RR snapshot, never cached between calls or identities.
async function maintainedTotalsAvailable(query: Query, kind: Kind): Promise<boolean> {
  const prefix = kind === 'sales' ? 'sales' : 'transfer';
  const projection = prefix + '_maintained_totals_v1';
  const source = kind === 'sales' ? 'sales_line' : 'transfer_line';
  const installed = one(await query(`/* ordinary-document:maintained-installed */
    SELECT coalesce(pg_catalog.has_table_privilege(pg_catalog.to_regclass('naijue_erp.document_maintained_totals_state_v1'),'SELECT')
      AND pg_catalog.has_table_privilege(pg_catalog.to_regclass('naijue_erp.${projection}'),'SELECT'),false) installed`));
  if (installed.installed !== true) return false;
  const salesRefreshGiftCheck = kind === 'sales'
    ? `\n      AND coalesce(pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure('naijue_erp.refresh_sales_maintained_totals_v1(uuid[])')) NOT LIKE '%is_gift IS FALSE%', false)`
    : '';
  return one(await query(`/* ordinary-document:maintained-certified */
    SELECT EXISTS(SELECT 1 FROM naijue_erp.document_maintained_totals_state_v1 WHERE singleton)
      AND (SELECT count(*) FROM pg_catalog.pg_trigger t
        JOIN (VALUES ('insert'),('update'),('delete'),('truncate')) AS expected(event)
          ON t.tgname='${prefix}_maintained_totals_'||expected.event||'_v1'
        WHERE t.tgrelid='naijue_erp.${source}'::regclass
          AND t.tgfoid=pg_catalog.to_regprocedure('naijue_erp.${prefix}_maintained_totals_'||expected.event||'_v1()')
          AND t.tgenabled IN ('O','A'))=4${salesRefreshGiftCheck} certified`)).certified === true;
}
function effectiveTotalsStatusSql(statuses: readonly string[]): string {
  const hasDraft = statuses.includes('DRAFT');
  const hasApproved = statuses.includes('APPROVED');
  if (statuses.length === 0 || (hasDraft && hasApproved)) return "h.status IN ('DRAFT','APPROVED')";
  if (hasDraft) return "h.status='DRAFT'";
  if (hasApproved) return "h.status='APPROVED'";
  return 'FALSE';
}
function salesTotalsSql(p: Predicate, maintained: boolean, statuses: readonly string[] = []): string {
  const money = ',' + ['gross_amount', 'order_discount', 'net_due'].map(column => `coalesce(sum(h.${column}::numeric),0)::text AS ${column}`).join(',');
  // Aggregate the authorized headers and current sales lines separately (including gifts and DRAFT, excluding VOID).
  const metrics = maintained
    ? `coalesce(bool_or(EXISTS(SELECT 1 FROM naijue_erp.sales_line sl WHERE sl.sales_id=h.id AND sl.is_current)) FILTER(WHERE l.document_id IS NULL),false) AS missing_maintained,
       coalesce(sum(l.quantity),0) AS quantity,coalesce(sum(l.incoming_quantity),0) AS incoming_quantity,
       coalesce(sum(l.outgoing_quantity),0) AS outgoing_quantity`
    : `false AS missing_maintained,
       coalesce(sum(l.quantity::numeric),0) AS quantity,
       coalesce(sum(-(l.quantity::numeric)) FILTER(WHERE l.quantity<0),0) AS incoming_quantity,
       coalesce(sum(l.quantity::numeric) FILTER(WHERE l.quantity>0),0) AS outgoing_quantity`;
  const values = ['quantity','incoming_quantity','outgoing_quantity'].map(column => `q.${column}::text AS ${column}`).join(',');
  const eff = effectiveTotalsStatusSql(statuses);
  return `/* ordinary-document:totals:sales */ WITH matched AS MATERIALIZED (SELECT h.id,h.status,h.gross_amount,h.order_discount,h.net_due FROM ${salesFrom} WHERE ${p.where()}),
    effective AS (SELECT h.id,h.gross_amount,h.order_discount,h.net_due FROM matched h WHERE ${eff}),
    header_totals AS (SELECT (SELECT count(*)::text FROM matched) AS exact_total${money} FROM effective h),
    line_totals AS (SELECT ${metrics} FROM effective h ${maintained ? 'LEFT JOIN naijue_erp.sales_maintained_totals_v1 l ON l.document_id=h.id' : 'JOIN naijue_erp.sales_line l ON l.sales_id=h.id AND l.is_current'})
    SELECT t.*,q.missing_maintained,${values} FROM header_totals t CROSS JOIN line_totals q`;
}
function transferTotalsSql(p: Predicate, maintained = false, statuses: readonly string[] = []): string {
  const eff = effectiveTotalsStatusSql(statuses);
  const missingExpr = maintained
    ? `coalesce(bool_or(EXISTS(SELECT 1 FROM naijue_erp.transfer_line tl WHERE tl.transfer_id=h.id AND tl.is_current)) FILTER(WHERE l.document_id IS NULL),false) AS missing_maintained`
    : `false AS missing_maintained`;
  return `/* ordinary-document:totals:transfers */ WITH matched AS MATERIALIZED (SELECT h.id,h.status FROM ${transferFrom} WHERE ${p.where()}),
    effective AS (SELECT h.id FROM matched h WHERE ${eff}),
    header_totals AS (SELECT count(*)::text AS exact_total FROM matched),
    line_totals AS (SELECT ${missingExpr},coalesce(sum(${maintained ? 'l.total_quantity' : 'l.quantity::numeric'}),0)::text AS total_quantity FROM effective h ${maintained ? 'LEFT JOIN naijue_erp.transfer_maintained_totals_v1 l ON l.document_id=h.id' : 'JOIN naijue_erp.transfer_line l ON l.transfer_id=h.id AND l.is_current'})
    SELECT t.exact_total,q.missing_maintained,q.total_quantity FROM header_totals t CROSS JOIN line_totals q`;
}
/** New ordinary-only adapter. No Pool ownership, listener, schema issuer, mutation, persistent cache,
 * receipt scan, source reconciliation or cross-request transaction. Scripted tests are not PG engine proof. */
export class PostgresOrdinaryDocumentListReader {
  readonly #pool: PgOrdinaryDocumentPool; readonly #options: OrdinaryDocumentListOptions | NativeOrdinaryDocumentListOptions;
  readonly #mvccCache: import('./mvcc-domain-cache.ts').MvccDomainCache | undefined;
  constructor(pool: PgOrdinaryDocumentPool, options: OrdinaryDocumentListOptions | NativeOrdinaryDocumentListOptions, mvccCache?: import('./mvcc-domain-cache.ts').MvccDomainCache) {
    this.#options = checkedOrdinaryDocumentListOptions(options); if (typeof pool?.connect !== 'function') throw new TypeError('Explicit ordinary PostgreSQL pool required'); this.#pool = pool; this.#mvccCache = mvccCache;
  }
  #snapshot<T>(kind: Kind, actor: ActorContext, scope: Scope, parameters: Parameters, signal: AbortSignal, work: (query: Query, p: Predicate, context: RevisionContext) => Promise<T>): Promise<T> {
    const active = () => { if (signal.aborted) throw new DomainError(kind === 'sales' ? 'SALES_READ_ABORTED' : 'TRANSFER_READ_ABORTED', 'Ordinary document read aborted'); };
    return runRepeatableReadSnapshot(this.#pool, {
      assertActive: active,
      label: 'Ordinary',
      checkAfterQuery: true,
      checkAfterBegin: true,
      beforeWork: client => this.#options.runtime27.assertReady(client, 'ORDINARY_DOCUMENT_READ'),
    }, async query => {
      const identity = await sourceConfirmedReadIdentityOn({ query }, actor, signal); active();
      const native = this.#options.profile === 'source-confirmed-unified-native-v1';
      const revision = one(await query(`/* ordinary-document:revision */ SELECT pg_current_snapshot()::text AS read_snapshot,${sqlUtcTimestamp('pg_postmaster_start_time()')} AS database_started_at,naijue_erp.standard_business_ready() AS business_ready${native ? ", concat_ws(':', coalesce(inet_server_addr()::text, 'local'), inet_server_port()::text, (SELECT oid::text FROM pg_database WHERE datname=current_database()), current_database()) AS database_identity" : ''}`));
      requireDomain(typeof revision.business_ready === 'boolean', 'INVALID_DATABASE_VALUE', 'Explicit ordinary publication readiness required');
      requireDomain(revision.business_ready, 'ORDINARY_DOCUMENTS_NOT_READY', 'Ordinary business documents are not published');
      const snapshot = stringValue(revision.read_snapshot), started = stringValue(revision.database_started_at);
      requireDomain(/^\d+:\d+:(?:\d+(?:,\d+)*)?$/.test(snapshot) && started.length > 0, 'INVALID_DATABASE_VALUE', 'Explicit ordinary MVCC snapshot metadata required');
      const target = native ? stringValue(revision.database_identity) : `${this.#options.databaseGeneration}:${this.#options.schemaDigest}`;
      requireDomain(target.length > 0, 'INVALID_DATABASE_VALUE', 'Actual database identity required');
      const scopeIdentity = ['ORDINARY_DOCUMENT_LIST_V1', target, started, actor.accountId, identity, revisionScope(scope), kind];
      const queryIdentity = [...scopeIdentity, revisionFilter(parameters.filter)];
      return work(query, new Predicate(kind, scope, identity, parameters, native), { queryIdentity, scopeIdentity, identity, scope, native, snapshot });
    });
  }
  async #readPageRows(query: Query, p: Predicate, kind: Kind, parameters: Parameters, combineInitialRead = false): Promise<PageRows> {
    const offset = (BigInt(parameters.page) - 1n) * BigInt(parameters.pageSize);
    let exactTotal: bigint, rows: Record<string, unknown>[];
    if (parameters.page === 1 && parameters.pageSize === 20 && this.#options.profile === 'source-confirmed-unified-native-v1' && combineInitialRead) {
      const combined = (await query(firstPageAndCountSql(kind, p, parameters), [...p.values, parameters.pageSize, offset.toString()])).rows;
      exactTotal = exact(combined[0]?.exact_total, true);
      // Strip transport-only fields before the existing row validation and
      // revision hash; old and new requests share the same revision contract.
      rows = [];
      for (const { exact_total, list_order_created_at: _, ...row } of combined) {
        requireDomain(exact(exact_total, true) === exactTotal, 'INVALID_DATABASE_VALUE', 'Inconsistent exact count in ordinary initial page');
        if (row.id === null) {
          requireDomain(combined.length === 1 && exactTotal === 0n, 'INVALID_DATABASE_VALUE', 'Unexpected empty row in ordinary initial page');
        } else rows.push(row);
      }
    } else {
      exactTotal = exact(one(await query(`/* ordinary-document:count:${kind} */ ${countSql(kind, p)}`, [...p.values])).exact_total, true);
      rows = (await query(pageSql(kind, p, parameters), [...p.values, parameters.pageSize, offset.toString()])).rows;
    }
    const remaining = exactTotal - offset;
    const expected = remaining < 0n ? 0n : remaining > BigInt(parameters.pageSize) ? BigInt(parameters.pageSize) : remaining;
    requireDomain(BigInt(rows.length) === expected, 'INVALID_DATABASE_VALUE', 'Ordinary page does not match exact authorized header count');
    const seen = new Set<string>();
    for (const row of rows) {
      const key = id(kind === 'sales' ? 'sales' : 'transfer', row.id);
      requireDomain(!seen.has(key), 'INVALID_DATABASE_VALUE', 'Duplicate ordinary page identity');
      seen.add(key);
    }
    return { exactTotal, rows };
  }
  async #computeTotalsRow(kind: Kind, query: Query, p: Predicate, parameters: Parameters, context: RevisionContext): Promise<Record<string, unknown>> {
    const dom = kind === 'sales' ? (['CATALOG', 'SALES'] as const) : (['CATALOG', 'TRANSFERS'] as const);
    const runTotals = async () => {
      const maintained = this.#options.profile === 'source-confirmed-unified-native-v1' && (
        this.#mvccCache
          ? await this.#mvccCache.memoizeEphemeral(`ord:maint:${kind}`, () => maintainedTotalsAvailable(query, kind), 30_000)
          : await maintainedTotalsAvailable(query, kind)
      );
      const buildSql = (useMaintained: boolean) => kind === 'sales'
        ? salesTotalsSql(p, useMaintained, parameters.filter.statuses)
        : transferTotalsSql(p, useMaintained, parameters.filter.statuses);
      const first = one(await query(buildSql(maintained), p.values));
      if (maintained && first.missing_maintained === true) {
        return one(await query(buildSql(false), p.values));
      }
      return first;
    };
    return this.#mvccCache
      ? this.#mvccCache.getOrCompute(query, dom, `ord:tot:${kind}`, JSON.stringify([context.queryIdentity, parameters.filter.statuses]), runTotals)
      : runTotals();
  }
  #decodeSalesTotals(row: Record<string, unknown>): OrdinarySalesTotals {
    const q = quantities(row), grossAmount = decimalToMinor(stringValue(row.gross_amount), { scale: 2 }), orderDiscount = decimalToMinor(stringValue(row.order_discount), { scale: 2 }), netDue = decimalToMinor(stringValue(row.net_due), { scale: 2 });
    requireDomain(grossAmount - orderDiscount === netDue, 'INVALID_DATABASE_VALUE', 'Ordinary money totals disagree');
    return { ...q, grossAmount, orderDiscount, netDue };
  }
  async #readGlobalDraftCount(kind: Kind, query: Query, context: RevisionContext): Promise<bigint> {
    const dom = kind === 'sales' ? (['SALES'] as const) : (['TRANSFERS'] as const);
    const draftParams: Parameters = kind === 'sales'
      ? { page: 1, pageSize: 20, filter: { startDate: null, endDate: null, statuses: ['DRAFT'], businessTypes: [], hallIds: [], salespersonIds: [], customerIds: [], warehouseIds: [], number: null } }
      : { page: 1, pageSize: 20, filter: { startDate: null, endDate: null, statuses: ['DRAFT'], fromWarehouseIds: [], toWarehouseIds: [], number: null } };
    const dp = new Predicate(kind, context.scope, context.identity, draftParams, context.native);
    const run = async () => exact(one(await query(`/* ordinary-document:draft-count:${kind} */ ${countSql(kind, dp)}`, [...dp.values])).exact_total, true);
    return this.#mvccCache ? this.#mvccCache.getOrCompute(query, dom, `ord:draft:${kind}`, JSON.stringify(context.scopeIdentity), run) : run();
  }
  async #page<T, TTotals>(kind: Kind, actor: ActorContext, scope: Scope, parameters: Parameters, signal: AbortSignal, decode: (row: Record<string, unknown>) => T, decodeTotals?: (row: Record<string, unknown>) => TTotals, zeroTotals?: TTotals): Promise<OrdinaryDocumentPage<T, TTotals>> {
    return this.#snapshot(kind, actor, scope, parameters, signal, async (query, p, context) => {
      const mayIncludeDraft = parameters.filter.statuses.length === 0 || parameters.filter.statuses.includes('DRAFT');
      const dom = kind === 'sales'
        ? (mayIncludeDraft ? (['CATALOG', 'SALES', 'INVENTORY'] as const) : (['CATALOG', 'SALES'] as const))
        : (mayIncludeDraft ? (['CATALOG', 'TRANSFERS', 'INVENTORY'] as const) : (['CATALOG', 'TRANSFERS'] as const));
      const cached = this.#mvccCache
        ? await this.#mvccCache.getOrCompute(query, dom, `ord:page:${kind}`, JSON.stringify([context.queryIdentity, parameters.page, parameters.pageSize]), async () => {
          const page = await this.#readPageRows(query, p, kind, parameters, true);
          return { page, items: page.rows.map(decode) };
        })
        : await (async () => { const page = await this.#readPageRows(query, p, kind, parameters, true); return { page, items: page.rows.map(decode) }; })();
      const readRevision = pageRevision(context, parameters, cached.page);
      if (!decodeTotals || !context.native) {
        return { profile: 'ORDINARY_DOCUMENT_LIST_V1', page: parameters.page, pageSize: parameters.pageSize, exactTotal: cached.page.exactTotal, readRevision, items: cached.items };
      }
      const isUnfilteredDraftOnly = parameters.filter.statuses.length === 1 && parameters.filter.statuses[0] === 'DRAFT'
        && parameters.filter.startDate === null && parameters.filter.endDate === null && parameters.filter.number === null
        && !(parameters.filter.productIds?.length)
        && (kind === 'sales'
          ? (() => { const f = parameters.filter as SalesQueryFilter; return !f.businessTypes.length && !f.hallIds.length && !f.salespersonIds.length && !f.customerIds.length && !f.warehouseIds.length; })()
          : (() => { const f = parameters.filter as TransferQueryFilter; return !f.fromWarehouseIds.length && !f.toWarehouseIds.length; })());
      const draftCount = isUnfilteredDraftOnly ? cached.page.exactTotal : await this.#readGlobalDraftCount(kind, query, context);
      let totals: TTotals | undefined;
      if (cached.page.exactTotal === 0n && zeroTotals !== undefined) {
        totals = zeroTotals;
      } else {
        const totRow = await this.#computeTotalsRow(kind, query, p, parameters, context);
        requireDomain(exact(totRow.exact_total, true) === cached.page.exactTotal, 'INVALID_DATABASE_VALUE', 'Ordinary totals do not match the authorized count');
        totals = decodeTotals(totRow);
      }
      return {
        profile: 'ORDINARY_DOCUMENT_LIST_V1', page: parameters.page, pageSize: parameters.pageSize,
        exactTotal: cached.page.exactTotal, readRevision, items: cached.items,
        draftCount, ...(totals !== undefined ? { totals } : {}),
      };
    });
  }
  async #readTotalsRow(kind: Kind, query: Query, p: Predicate, parameters: Parameters, context: RevisionContext, expectedRevision: string): Promise<Record<string, unknown>> {
    requireDomain(expectedRevision.startsWith(pageRevisionVersion), 'DOCUMENT_READ_CHANGED', 'Refresh the page before reading totals');
    const dom = kind === 'sales' ? (['CATALOG', 'SALES'] as const) : (['CATALOG', 'TRANSFERS'] as const);
    const pageKey = JSON.stringify([context.queryIdentity, parameters.page, parameters.pageSize]);
    const page = this.#mvccCache
      ? (await this.#mvccCache.getOrCompute(query, dom, `ord:prow:${kind}`, pageKey, () => this.#readPageRows(query, p, kind, parameters)))
      : await this.#readPageRows(query, p, kind, parameters);
    const current = pageRevision(context, parameters, page);
    requireDomain(current.slice(0, -cacheSuffixWidth) === expectedRevision.slice(0, -cacheSuffixWidth),
      'DOCUMENT_READ_CHANGED', 'Ordinary page changed; refresh the page before reading totals');
    const row = await this.#computeTotalsRow(kind, query, p, parameters, context);
    requireDomain(exact(row.exact_total, true) === page.exactTotal, 'INVALID_DATABASE_VALUE', 'Ordinary totals do not match the authorized count');
    return row;
  }
  async readSalesList(read: SalesScopedRead<SalesListQuery>, firstScreenBundle?: true): Promise<OrdinaryDocumentPage<OrdinarySalesSummary, OrdinarySalesTotals>> {
    const parameters = parseSalesListQuery(read.parameters), scope = checkedSalesReadScope(read.scope), actor = actorCopy(read.actor);
    return this.#page(
      'sales', actor, scope, parameters, read.signal, salesSummary,
      firstScreenBundle ? row => this.#decodeSalesTotals(row) : undefined,
      firstScreenBundle ? { quantity: 0n, incomingQuantity: 0n, outgoingQuantity: 0n, grossAmount: 0n, orderDiscount: 0n, netDue: 0n } : undefined,
    );
  }
  async readTransferList(read: TransferScopedRead<TransferListQuery>, firstScreenBundle?: true): Promise<OrdinaryDocumentPage<OrdinaryTransferSummary, OrdinaryTransferTotals>> {
    const parameters = parseTransferListQuery(read.parameters), scope = checkedTransferReadScope(read.scope), actor = actorCopy(read.actor);
    return this.#page(
      'transfers', actor, scope, parameters, read.signal, transferSummary,
      firstScreenBundle ? row => ({ totalQuantity: exact(row.total_quantity, true) }) : undefined,
      firstScreenBundle ? { totalQuantity: 0n } : undefined,
    );
  }
  async readSalesTotals(read: SalesScopedRead<OrdinarySalesTotalsQuery>): Promise<OrdinaryDocumentTotals<OrdinarySalesTotals>> {
    const parameters = this.#totalsParameters('sales', read.parameters), scope = checkedSalesReadScope(read.scope), actor = actorCopy(read.actor), expectedRevision = read.parameters.expectedRevision;
    return this.#snapshot('sales', actor, scope, parameters, read.signal, async (query, p, context) => {
      const row = await this.#readTotalsRow('sales', query, p, parameters, context, expectedRevision);
      return { profile: 'ORDINARY_DOCUMENT_TOTALS_V1', readRevision: expectedRevision, exactTotal: exact(row.exact_total, true), totals: this.#decodeSalesTotals(row) };
    });
  }
  async readTransferTotals(read: TransferScopedRead<OrdinaryTransferTotalsQuery>): Promise<OrdinaryDocumentTotals<OrdinaryTransferTotals>> {
    const parameters = this.#totalsParameters('transfers', read.parameters), scope = checkedTransferReadScope(read.scope), actor = actorCopy(read.actor), expectedRevision = read.parameters.expectedRevision;
    return this.#snapshot('transfers', actor, scope, parameters, read.signal, async (query, p, context) => {
      const row = await this.#readTotalsRow('transfers', query, p, parameters, context, expectedRevision);
      return { profile: 'ORDINARY_DOCUMENT_TOTALS_V1', readRevision: expectedRevision, exactTotal: exact(row.exact_total, true), totals: { totalQuantity: exact(row.total_quantity, true) } };
    });
  }
  #totalsParameters(kind: 'sales', input: unknown): SalesListQuery;
  #totalsParameters(kind: 'transfers', input: unknown): TransferListQuery;
  #totalsParameters(kind: Kind, input: unknown): Parameters {
    requireDomain(ownBag(input, ['filter', 'expectedRevision']) && typeof input.expectedRevision === 'string' && revisionPattern.test(input.expectedRevision),
      kind === 'sales' ? 'INVALID_SALES_QUERY' : 'INVALID_TRANSFER_QUERY', 'Exact ordinary totals filter and opaque revision required');
    const position = input.expectedRevision.startsWith(pageRevisionVersion)
      ? {
        page: Number.parseInt(input.expectedRevision.slice(pageRevisionVersion.length, pageNumberEnd), 16),
        pageSize: Number.parseInt(input.expectedRevision.slice(pageNumberEnd, pageSizeEnd), 16),
      }
      : { page: 1, pageSize: 20 };
    const query = { filter: input.filter, ...position };
    return kind === 'sales' ? parseSalesListQuery(query) : parseTransferListQuery(query);
  }
}
