import { HISTORICAL_SALES_HALL_PROJECTION_SQL, decodeHistoricalSalesHallProjection } from './sales-unit-of-work.ts';
import { historicalSaleOriginProjection } from '../../../packages/application/src/sales-domain-rules.ts';
import { readSalesRetainedApprovalEvidence } from './sales-unit-of-work.ts';
import { sourceConfirmedReadIdentityOn, type CurrentIdentity } from './settings-readers.ts';
import { runRepeatableReadSnapshot, decodeSalesHeader, decodeSalesLine, decodeSalesSettlement as decodeSettlement, booleanValue, nullableString, quantityFromSql, stringValue, versionFromSql, integerValue, moneyFromSql, ownBag, checkedOrdinaryDocumentListOptions, type OrdinaryDocumentRuntime27Capability, type NativeOrdinaryDocumentListOptions, type PgClient, type PgPool, type PgQueryResult } from './pg-core.ts';
export { checkedOrdinaryDocumentListOptions, type OrdinaryDocumentRuntime27Capability, type NativeOrdinaryDocumentListOptions };
import { entityId, DomainError, requireDomain, businessDate, decimalToMinor, type SalesDocument, type EntityId, type EntityKind, type TransferLineRow } from '../../../packages/domain/src/index.ts';
import { activeSalesRead, checkedSalesReadScope, parseSalesDetailQuery, parseSalesFilterReferenceQuery, parseSalesHistoryQuery, parseSalesListQuery, type DocumentCategorySummary, type DocumentProductSummary, type SalesDetail, type SalesDetailQuery, type SalesFilterReferencePage, type SalesFilterReferenceQuery, type SalesHistoryPage, type SalesHistoryQuery, type SalesReadScope, type SalesScopedRead, type TrustedSalesSnapshotReader, type OrdinarySalesSummary, type SalesListQuery, type SalesQueryFilter, type SalesSummaryQuantities } from '../../../packages/application/src/sales-query-service.ts';
import type { RuntimeTransferHeader } from '../../../packages/application/src/transfer-service.ts';
import { activeTransferRead, checkedTransferReadScope, parseTransferDetailQuery, parseTransferHistoryQuery, parseTransferWarehouseQuery, parseTransferListQuery, type TransferCatalogSku, type TransferDetail, type TransferDetailCatalog, type TransferDetailQuery, type TransferHistoryPage, type TransferHistoryQuery, type TransferReadScope, type TransferReferenceNames, type TransferScopedRead, type TransferWarehousePage, type TransferWarehouseQuery, type TrustedTransferSnapshotReader, type TransferListQuery, type TransferQueryFilter, type TransferSummary } from '../../../packages/application/src/transfer-query-service.ts';
import { createHash } from 'node:crypto';
import type { ActorContext } from '../../../packages/application/src/sales-service.ts';
import { activeCurrentFormRead, checkedCurrentFormActor, checkedCurrentFormGrant, parseCurrentFormBarcodeQuery, parseCurrentFormProductQuery, parseCurrentFormProductSkuQuery, parseCurrentFormSkuBatchQuery, parseCurrentSalesReferenceQuery, parseCurrentTransferWarehouseQuery, type CurrentFormAuthorization, type CurrentFormBarcodeQuery, type CurrentFormBarcodeResult, type CurrentFormIdentity, type CurrentFormIntent, type CurrentFormLineContext, type CurrentFormPage, type CurrentFormProduct, type CurrentFormProductQuery, type CurrentFormProductSkuQuery, type CurrentFormReadGrant, type CurrentFormReader, type CurrentFormSavedEditProduct, type CurrentFormSavedEditSkuBatch, type CurrentFormSku, type CurrentFormSkuBatchQuery, type CurrentSalesReferenceItem, type CurrentSalesReferenceQuery, type CurrentTransferWarehouse, type CurrentTransferWarehouseQuery } from '../../../packages/application/src/current-form-ports.ts';
export type { OrdinarySalesSummary } from '../../../packages/application/src/sales-query-service.ts';

export type PgSalesQueryResult = PgQueryResult;
export type PgSalesQueryClient = PgClient;
export type PgSalesQueryPool = PgPool;
export const SALES_DETAIL_MAX_CURRENT_LINES = 2000;
export const SALES_DETAIL_MAX_SETTLEMENTS = 2000;
const id = <K extends EntityKind>(kind: K, value: unknown): EntityId<K> => entityId(kind, stringValue(value));
const nullableId = <K extends EntityKind>(kind: K, value: unknown): EntityId<K> | null => value === null ? null : id(kind, value);
const choice = <T extends string>(v: unknown, choices: readonly T[]): T => { requireDomain(typeof v === "string" && choices.includes(v as T), "INVALID_DATABASE_VALUE", "Unexpected persisted sales enum"); return v as T; };
const count = (v: unknown): bigint => { requireDomain(typeof v === "string" && /^(0|[1-9]\d*)$/.test(v), "INVALID_DATABASE_VALUE", "Exact SQL count required"); return BigInt(v); };
const stamp = (c: string): string => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const HEADER_COLUMNS = `h.id, h.number, h.business_type, to_char(h.business_date, 'YYYY-MM-DD') AS business_date, h.hall_id, h.customer_id, h.salesperson_id, h.warehouse_id, h.status, h.version, h.responsible_staff_id, responsible.name AS responsible_name, creator.name AS created_by_name, h.gross_amount::text, h.order_discount::text, h.net_due::text, ${stamp("h.updated_at")} AS updated_at, h.note, h.created_by_account_id, h.created_hall_id, ${stamp("h.created_at")} AS created_at, h.approved_by_account_id, ${stamp("h.approved_at")} AS approved_at, h.stock_basis, to_jsonb(h) ? 'created_by_staff_id' AS unified_staff_columns, to_jsonb(h)->>'created_by_staff_id' AS created_by_staff_id, to_jsonb(h)->>'approved_by_staff_id' AS approved_by_staff_id`;
const rowOf = (r: PgSalesQueryResult): Record<string, unknown> => { requireDomain(r.rows.length === 1, "INVALID_DATABASE_VALUE", "Expected one SQL aggregate row"); return r.rows[0]!; };

class Predicate {
  readonly values: unknown[] = []; readonly parts: string[] = [];
  parameter(value: unknown): string { this.values.push(value); return `$${this.values.length}`; }
  constructor(scope: SalesReadScope) {
    if (scope.kind === "all") this.parts.push("TRUE");
    else {
      const cols = { hallId: "hall_id", warehouseId: "warehouse_id", salespersonId: "salesperson_id", createdByAccountId: "created_by_account_id", createdHallId: "created_hall_id" } as const;
      this.parts.push(`(${scope.clauses.map(c => `(${Object.entries(cols).flatMap(([k, col]) => c[k as keyof typeof cols] === undefined ? [] : [`h.${col} = ${this.parameter(c[k as keyof typeof cols])}::uuid`]).join(" AND ")})`).join(" OR ")})`);
    }
  }
  target(salesId: string): void { this.parts.push(`h.id = ${this.parameter(salesId)}::uuid`); }
  where(): string { return this.parts.join(" AND "); }
  page(page: number, pageSize: number): string { return `LIMIT ${this.parameter(pageSize)} OFFSET ${this.parameter(String((page - 1) * pageSize))}::bigint`; }
}

export class PostgresSalesQueryReader implements TrustedSalesSnapshotReader {
  private readonly pool: PgSalesQueryPool;
  private readonly ordinaryDetail: NativeOrdinaryDocumentListOptions;
  constructor(pool: PgSalesQueryPool, options: NativeOrdinaryDocumentListOptions) {
    if (typeof pool?.connect !== "function") throw new TypeError("Sales query reader requires an explicit PostgreSQL pool");
    this.pool = pool; this.ordinaryDetail = checkedOrdinaryDocumentListOptions(options);
  }
  private snapshot<T>(signal: AbortSignal, work: (query: (sql: string, values?: unknown[]) => Promise<PgSalesQueryResult>, client: PgSalesQueryClient) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, { assertActive: () => activeSalesRead(signal), label: "Sales", checkAfterCommit: false }, work);
  }
  readList(): never { throw new TypeError("Use PostgresOrdinaryDocumentListReader for sales lists"); }
  async readReferences(read: SalesScopedRead<SalesFilterReferenceQuery>): Promise<SalesFilterReferencePage> {
    const parameters = parseSalesFilterReferenceQuery(read.parameters), p = new Predicate(checkedSalesReadScope(read.scope));
    const [table, column, kind] = ({ hall: ["hall", "hall_id", "hall"], salesperson: ["staff", "salesperson_id", "staff"], customer: ["customer", "customer_id", "customer"], warehouse: ["warehouse", "warehouse_id", "warehouse"] } as const)[parameters.kind];
    const search = p.parameter(parameters.search), searched = parameters.kind === "customer" ? `(strpos(r.name, ${search}) > 0 OR strpos(r.code, ${search}) > 0)` : `strpos(r.name, ${search}) > 0`;
    return this.snapshot(read.signal, async (query, client) => {
      await this.ordinaryDetail.runtime27.assertReady(client, 'ORDINARY_DOCUMENT_READ');
      const identity = await sourceConfirmedReadIdentityOn({ query }, read.actor, read.signal);
      if (identity.role === 'SALESPERSON') { requireDomain(identity.hallId !== null, 'FORBIDDEN', 'Current salesperson hall required'); p.parts.push(`h.hall_id=${p.parameter(identity.hallId)}::uuid`); }
      const activeFilter = parameters.kind === "salesperson" ? "r.employment_status = '在职'" : "r.enabled = true";
      const source = `FROM naijue_erp.${table} r WHERE ${activeFilter} AND EXISTS (SELECT 1 FROM naijue_erp.sales_header h WHERE ${p.where()} AND h.${column} = r.id) AND ${searched}`;
      const exactTotal = count(rowOf(await query(`SELECT COUNT(*)::text AS exact_total ${source}`, [...p.values])).exact_total);
      const rows = (await query(`SELECT r.id, r.name AS label ${source} ORDER BY r.name COLLATE "C", r.id ${p.page(parameters.page, parameters.pageSize)}`, p.values)).rows;
      const seen = new Set<string>(), items = rows.map(row => { const rid = id(kind, row.id), label = stringValue(row.label); requireDomain(!seen.has(rid) && label.trim().length > 0, "INVALID_DATABASE_VALUE", "Invalid sales reference"); seen.add(rid); return { id: rid, label }; });
      return { page: parameters.page, exactTotal, items };
    });
  }
  readDetail(read: SalesScopedRead<SalesDetailQuery>): Promise<SalesDetail> { return this.readDetailProjection(read, "FULL"); }
  readViewDetail(read: SalesScopedRead<SalesDetailQuery>): Promise<SalesDetail> { return this.readDetailProjection(read, "VIEW"); }
  readEditDetail(read: SalesScopedRead<SalesDetailQuery>): Promise<SalesDetail> { return this.readDetailProjection(read, "EDIT"); }
  private async readDetailProjection(read: SalesScopedRead<SalesDetailQuery>, mode: "FULL" | "VIEW" | "EDIT"): Promise<SalesDetail> {
    const includeHistoricalEvidence = mode === "FULL", parameters = parseSalesDetailQuery(read.parameters), p = new Predicate(checkedSalesReadScope(read.scope)); p.target(parameters.salesId);
    return this.snapshot(read.signal, async (query, client) => {
      await addOrdinaryDetailScopeOn(this.ordinaryDetail, 'sales', read, p, query, client, activeSalesRead, rowOf);
      const rows = (await query(`/* ${includeHistoricalEvidence ? "sales-detail:header-proof" : "sales-detail:header"} */ SELECT ${HEADER_COLUMNS}, ${includeHistoricalEvidence ? HISTORICAL_SALES_HALL_PROJECTION_SQL + ',' : ''} hall.name AS hall_name, wh.name AS warehouse_name, c.name AS customer_name, sp.name AS salesperson_name
        FROM naijue_erp.sales_header h LEFT JOIN naijue_erp.hall hall ON hall.id = h.hall_id JOIN naijue_erp.warehouse wh ON wh.id = h.warehouse_id JOIN naijue_erp.customer c ON c.id = h.customer_id
        LEFT JOIN naijue_erp.staff sp ON sp.id = h.salesperson_id LEFT JOIN naijue_erp.staff responsible ON responsible.id=h.responsible_staff_id LEFT JOIN naijue_erp.user_account creator_account ON creator_account.id=h.created_by_account_id LEFT JOIN naijue_erp.staff creator ON creator.id=CASE WHEN to_jsonb(h) ? 'created_by_staff_id' THEN (to_jsonb(h)->>'created_by_staff_id')::uuid ELSE creator_account.staff_id END WHERE ${p.where()}`, p.values)).rows;
      requireDomain(rows.length > 0, "DOCUMENT_NOT_FOUND", "Sales document is unavailable");
      const row = rowOf({ rows, rowCount: rows.length }), header = decodeSalesHeader(row);
      const lineRows = (await query(`/* sales-detail:lines */ SELECT l.id, l.sales_id, l.line_no, l.sku_id, l.quantity::text, l.reference_price::text, l.deal_price::text, l.line_amount::text, l.allocated_discount::text, l.is_gift, l.pricing_rule, l.discount_tenths, l.zero_confirmed, l.product_code_snapshot, l.product_name_snapshot, l.color_name_snapshot, l.fit_name_snapshot, l.size_name_snapshot, l.barcode_snapshot, l.is_current, p.id AS product_id, p.category_id, c.name AS category_name FROM naijue_erp.sales_line l LEFT JOIN naijue_erp.sku sku ON sku.id=l.sku_id LEFT JOIN naijue_erp.product p ON p.id=sku.product_id LEFT JOIN naijue_erp.product_category c ON c.id=p.category_id WHERE l.sales_id = $1 AND l.is_current ORDER BY l.line_no, l.id LIMIT $2`, [header.id, SALES_DETAIL_MAX_CURRENT_LINES + 1])).rows;
      requireDomain(lineRows.length <= SALES_DETAIL_MAX_CURRENT_LINES, "SALES_READ_TOO_LARGE", "Sales detail exceeds bounded response limit");
      const settlementRows = (await query(`/* sales-detail:settlements */ SELECT s.id, s.sales_id, s.line_no, s.payment_account_id, s.payment_method_id_snapshot, s.direction, s.amount::text, s.account_name_snapshot, s.method_name_snapshot, pa.name AS current_account_name, pm.name AS current_method_name FROM naijue_erp.sales_settlement s JOIN naijue_erp.payment_account pa ON pa.id = s.payment_account_id JOIN naijue_erp.payment_method pm ON pm.id = pa.payment_method_id WHERE s.sales_id = $1 ORDER BY s.line_no, s.id LIMIT $2`, [header.id, SALES_DETAIL_MAX_SETTLEMENTS + 1])).rows;
      requireDomain(settlementRows.length <= SALES_DETAIL_MAX_SETTLEMENTS, "SALES_READ_TOO_LARGE", "Sales detail exceeds bounded settlement response");
      const document: SalesDocument = { header, lines: lineRows.map(decodeSalesLine), settlements: settlementRows.map(decodeSettlement) }, stockBasis = choice(row.stock_basis, ["RUNTIME_LEDGER", "CUTOFF_HISTORY"]);
      let historicalSaleOrigin: SalesDetail['historicalSaleOrigin'];
      if (mode !== 'VIEW' && stockBasis === 'CUTOFF_HISTORY' && header.businessType === 'SALE') {
        try {
          const inactive = header.version === 1 ? [] : (await query(`/* sales-origin:inactive-lines */ SELECT l.id, l.sales_id, l.line_no, l.sku_id, l.quantity::text, l.reference_price::text, l.deal_price::text, l.line_amount::text, l.allocated_discount::text, l.is_gift, l.pricing_rule, l.discount_tenths, l.zero_confirmed, l.product_code_snapshot, l.product_name_snapshot, l.color_name_snapshot, l.fit_name_snapshot, l.size_name_snapshot, l.barcode_snapshot, l.is_current FROM naijue_erp.sales_line l WHERE l.sales_id=$1::uuid AND NOT l.is_current ORDER BY l.line_no,l.id LIMIT $2`, [header.id, SALES_DETAIL_MAX_CURRENT_LINES + 1])).rows;
          if (inactive.length <= SALES_DETAIL_MAX_CURRENT_LINES) {
            const evidence = header.version === 1 ? { events: [] } : await readSalesRetainedApprovalEvidence(query, header.id, header.version, false);
            historicalSaleOrigin = historicalSaleOriginProjection({ ...document, lines: [...document.lines, ...inactive.map(decodeSalesLine)] }, stockBasis, { ...evidence, assertCurrent() { activeSalesRead(read.signal); } });
          }
        } catch (error) { if (!(error instanceof DomainError) || !['UNKNOWN_PRICING_FACTS', 'HISTORICAL_DISCOUNT_CHANGED'].includes(error.code)) throw error; }
      }
      return { document, ...decodeHistoricalSalesHallProjection(row), ...(historicalSaleOrigin ? { historicalSaleOrigin } : {}), ...salesDetailIdentitySummary(lineRows, row.stock_basis), stockBasis,
        referenceNames: { responsibleName: nullableString(row.responsible_name), createdByName: nullableString(row.created_by_name), hallName: nullableString(row.hall_name), warehouseName: stringValue(row.warehouse_name), customerName: stringValue(row.customer_name), salespersonName: nullableString(row.salesperson_name) },
        settlementNames: settlementRows.map(s => ({ settlementId: id("settlement", s.id), paymentAccountId: id("paymentAccount", s.payment_account_id), accountNameSnapshot: nullableString(s.account_name_snapshot), methodNameSnapshot: nullableString(s.method_name_snapshot), currentAccountName: stringValue(s.current_account_name), currentMethodName: stringValue(s.current_method_name) })) };
    });
  }
  async readHistory(read: SalesScopedRead<SalesHistoryQuery>): Promise<SalesHistoryPage> {
    const parameters = parseSalesHistoryQuery(read.parameters), p = new Predicate(checkedSalesReadScope(read.scope)); p.target(parameters.salesId);
    return this.snapshot(read.signal, async (query, client) => {
      await this.ordinaryDetail.runtime27.assertReady(client, 'ORDINARY_DOCUMENT_READ');
      const identity = await sourceConfirmedReadIdentityOn({ query }, read.actor, read.signal);
      if (identity.role === 'SALESPERSON') { requireDomain(identity.hallId !== null, 'FORBIDDEN', 'Current salesperson hall required'); p.parts.push(`h.hall_id=${p.parameter(identity.hallId)}::uuid`); }
      requireDomain((await query(`SELECT h.id FROM naijue_erp.sales_header h WHERE ${p.where()}`, [...p.values])).rows.length === 1, "DOCUMENT_NOT_FOUND", "Sales document is unavailable");
      const source = `FROM naijue_erp.audit_change a JOIN naijue_erp.sales_header h ON h.id = a.object_id WHERE a.object_type = 'SALES' AND a.action IN ('SAVE','APPROVE','UNAPPROVE','VOID') AND ${p.where()}`;
      const exactTotal = count(rowOf(await query(`SELECT COUNT(*)::text AS exact_total ${source}`, [...p.values])).exact_total);
      const rows = (await query(`SELECT a.id, a.operation_id, a.actor_account_id, a.action, ${stamp("a.occurred_at")} AS occurred_at, a.old_version, a.new_version ${source} ORDER BY a.occurred_at DESC, a.id DESC ${p.page(parameters.page, parameters.pageSize)}`, p.values)).rows;
      const items = rows.map(row => ({ id: id("audit", row.id), operationId: id("operation", row.operation_id), actorAccountId: id("account", row.actor_account_id), action: choice(row.action, ["SAVE", "APPROVE", "UNAPPROVE", "VOID"]), occurredAt: stringValue(row.occurred_at), oldVersion: row.old_version === null ? null : versionFromSql(row.old_version), newVersion: versionFromSql(row.new_version) }));
      return { salesId: parameters.salesId, page: parameters.page, pageSize: parameters.pageSize, exactTotal, items };
    });
  }
}

export function salesDetailIdentitySummary(rows: readonly Record<string, unknown>[], stockBasis: unknown): Pick<SalesDetail, 'productSummary' | 'categorySummary'> {
  if (stockBasis === 'CUTOFF_HISTORY') return { productSummary: { productCount: null, items: [], hasMore: false }, categorySummary: { basis: 'UNKNOWN', metric: 'QUANTITY', categoryCount: null, items: [], hasMore: false } };
  requireDomain(stockBasis === 'RUNTIME_LEDGER' && rows.length <= SALES_DETAIL_MAX_CURRENT_LINES, 'INVALID_DATABASE_VALUE', 'Bounded current detail projection required');
  const products = new Map<string, DocumentProductSummary['items'][number]>(), categories = new Map<string | null, DocumentCategorySummary['items'][number]>();
  for (const row of rows) {
    const productId = id('product', row.product_id), categoryId = nullableId('category', row.category_id), categoryName = nullableString(row.category_name);
    requireDomain((categoryId === null) === (categoryName === null), 'INVALID_DATABASE_VALUE', 'Current category identity required');
    if (!products.has(productId)) products.set(productId, { productId, productCodeSnapshot: nullableString(row.product_code_snapshot), productNameSnapshot: nullableString(row.product_name_snapshot) });
    if (row.is_gift === null || booleanValue(row.is_gift)) continue;
    const value = quantityFromSql(row.quantity), previous = categories.get(categoryId);
    categories.set(categoryId, { categoryId, categoryName, value: (previous?.value ?? 0n) + value });
  }
  const items = [...categories.values()].filter(i => i.value !== 0n);
  return { productSummary: { productCount: BigInt(products.size), items: [...products.values()].slice(0, 3), hasMore: products.size > 3 }, categorySummary: rows.some(r => r.is_gift === null) ? { basis: 'UNKNOWN', metric: 'QUANTITY', categoryCount: null, items: [], hasMore: false } : { basis: 'CURRENT', metric: 'QUANTITY', categoryCount: BigInt(items.length), items, hasMore: false } };
}
export type PgTransferQueryResult = PgQueryResult;
export type PgTransferQueryClient = PgClient;
export type PgTransferQueryPool = PgPool;
export const TRANSFER_DETAIL_MAX_CURRENT_LINES = 2000;
export const TRANSFER_DETAIL_MAX_CATALOG_SKUS = 20_000;
export const TRANSFER_DETAIL_MAX_SIZE_MEMBERS = 20_000;
const one = (r: PgTransferQueryResult): Record<string, unknown> => { requireDomain(r.rows.length === 1, "INVALID_DATABASE_VALUE", "Expected exactly one SQL row"); return r.rows[0]!; };
const TRANSFER_HEADER_COLUMNS = `h.id, h.number, to_char(h.business_date, 'YYYY-MM-DD') AS business_date, h.responsible_staff_id, h.from_warehouse_id, h.to_warehouse_id, h.status, h.version, h.created_by_account_id, ${stamp("h.created_at")} AS created_at, ${stamp("h.updated_at")} AS updated_at, h.note, h.created_hall_id, h.created_role, h.approved_by_account_id, ${stamp("h.approved_at")} AS approved_at, h.stock_basis, to_jsonb(h) ? 'created_by_staff_id' AS unified_staff_columns, to_jsonb(h)->>'created_by_staff_id' AS created_by_staff_id, to_jsonb(h)->>'approved_by_staff_id' AS approved_by_staff_id`;
const REFERENCES = `fw.name AS from_warehouse_name, tw.name AS to_warehouse_name, fh.name AS from_hall_name, th.name AS to_hall_name, responsible.name AS responsible_name, creator.name AS created_by_name, approver.name AS approved_by_name`;
const RELATIONS = `FROM naijue_erp.transfer_header h JOIN naijue_erp.warehouse fw ON fw.id = h.from_warehouse_id JOIN naijue_erp.warehouse tw ON tw.id = h.to_warehouse_id JOIN naijue_erp.hall fh ON fh.id = fw.hall_id JOIN naijue_erp.hall th ON th.id = tw.hall_id LEFT JOIN naijue_erp.user_account ca ON ca.id = h.created_by_account_id LEFT JOIN naijue_erp.staff creator ON creator.id = CASE WHEN to_jsonb(h) ? 'created_by_staff_id' THEN (to_jsonb(h)->>'created_by_staff_id')::uuid ELSE ca.staff_id END LEFT JOIN naijue_erp.staff responsible ON responsible.id=h.responsible_staff_id LEFT JOIN naijue_erp.user_account aa ON aa.id = h.approved_by_account_id LEFT JOIN naijue_erp.staff approver ON approver.id = CASE WHEN to_jsonb(h) ? 'approved_by_staff_id' THEN (to_jsonb(h)->>'approved_by_staff_id')::uuid ELSE aa.staff_id END`;

const decodeReferences = (r: Record<string, unknown>): TransferReferenceNames => ({ responsibleName: nullableString(r.responsible_name), fromWarehouseName: stringValue(r.from_warehouse_name), toWarehouseName: stringValue(r.to_warehouse_name), fromHallName: stringValue(r.from_hall_name), toHallName: stringValue(r.to_hall_name), createdByName: nullableString(r.created_by_name), approvedByName: nullableString(r.approved_by_name) });
function decodeHeader(row: Record<string, unknown>): RuntimeTransferHeader {
  const fromWarehouseId = id("warehouse", row.from_warehouse_id), toWarehouseId = id("warehouse", row.to_warehouse_id);
  requireDomain(fromWarehouseId !== toWarehouseId, "INVALID_DATABASE_VALUE", "Persisted transfer warehouses must differ");
  return { id: id("transfer", row.id), number: stringValue(row.number), businessDate: businessDate(stringValue(row.business_date)), fromWarehouseId, toWarehouseId, status: choice(row.status, ["DRAFT", "APPROVED", "VOID"]), version: versionFromSql(row.version), note: nullableString(row.note), responsibleStaffId: nullableId("staff", row.responsible_staff_id), createdByAccountId: nullableId("account", row.created_by_account_id), createdHallId: nullableId("hall", row.created_hall_id), createdRole: row.created_role === null ? null : choice(row.created_role, ["ADMIN", "WAREHOUSE", "SALESPERSON"] as const), createdAt: nullableString(row.created_at), updatedAt: nullableString(row.updated_at), approvedByAccountId: nullableId("account", row.approved_by_account_id), approvedAt: nullableString(row.approved_at), ...(row.unified_staff_columns === true ? { createdByStaffId: nullableId("staff", row.created_by_staff_id), approvedByStaffId: nullableId("staff", row.approved_by_staff_id) } : {}) };
}
function decodeLine(row: Record<string, unknown>): TransferLineRow {
  const quantity = quantityFromSql(row.quantity), lineNo = integerValue(row.line_no), isCurrent = booleanValue(row.is_current);
  requireDomain(quantity > 0n && lineNo > 0 && isCurrent, "INVALID_DATABASE_VALUE", "Expected positive current actual transfer line");
  return { id: id("transferLine", row.id), transferId: id("transfer", row.transfer_id), lineNo, skuId: id("sku", row.sku_id), quantity, isCurrent, snapshot: { productCode: nullableString(row.product_code_snapshot), productName: nullableString(row.product_name_snapshot), colorName: nullableString(row.color_name_snapshot), fitName: nullableString(row.fit_name_snapshot), sizeName: nullableString(row.size_name_snapshot), barcode: nullableString(row.barcode_snapshot) } };
}

class TransferPredicate {
  readonly values: unknown[] = []; readonly parts: string[] = [];
  parameter(value: unknown): string { this.values.push(value); return `$${this.values.length}`; }
  constructor(scope: TransferReadScope) {
    if (scope.kind === "all") this.parts.push("TRUE");
    else {
      const cols = { fromHallId: "fw.hall_id", toHallId: "tw.hall_id", fromWarehouseId: "h.from_warehouse_id", toWarehouseId: "h.to_warehouse_id", createdByAccountId: "h.created_by_account_id", createdHallId: "h.created_hall_id", createdRole: "h.created_role" } as const;
      this.parts.push(`(${scope.clauses.map(c => `(${Object.entries(cols).flatMap(([k, col]) => c[k as keyof typeof cols] === undefined ? [] : [`${col} = ${this.parameter(c[k as keyof typeof cols])}${k === "createdRole" ? "" : "::uuid"}`]).join(" AND ")})`).join(" OR ")})`);
    }
  }
  target(transferId: string): void { this.parts.push(`h.id = ${this.parameter(transferId)}::uuid`); }
  where(): string { return this.parts.join(" AND "); }
  page(page: number, pageSize: number): string { return `LIMIT ${this.parameter(pageSize)} OFFSET ${this.parameter(String((page - 1) * pageSize))}::bigint`; }
}

async function readCatalog(query: (sql: string, values?: unknown[]) => Promise<PgTransferQueryResult>, lines: readonly TransferLineRow[], stockBasis: TransferDetail["stockBasis"], currentListCategories?: true): Promise<{ catalog: TransferDetailCatalog; categorySummary: DocumentCategorySummary }> {
  const unknownCategories: DocumentCategorySummary = { basis: 'UNKNOWN', metric: 'PRODUCT_COUNT', items: [], hasMore: false, categoryCount: null };
  const currentCategories = stockBasis !== 'CUTOFF_HISTORY' || currentListCategories === true;
  if (!lines.length) return { catalog: { skus: [], sizeGroups: [] }, categorySummary: !currentCategories ? unknownCategories : { basis: 'CURRENT', metric: 'PRODUCT_COUNT', items: [], hasMore: false, categoryCount: 0n } };
  const actualSkuIds = [...new Set(lines.map(l => l.skuId))];
  const rows = (await query(`SELECT s.id AS sku_id, s.product_id, p.product_code, p.name AS product_name, s.color_id, c.name AS color_name, s.fit_id, f.name AS fit_name, s.size_id, p.size_group_id${currentCategories ? ',pc.id AS category_id,pc.name AS category_name' : ''} FROM naijue_erp.sku s JOIN (SELECT DISTINCT product_id, color_id, fit_id FROM naijue_erp.sku WHERE id = ANY($1::uuid[])) present ON present.product_id = s.product_id AND present.color_id = s.color_id AND present.fit_id = s.fit_id JOIN naijue_erp.product p ON p.id = s.product_id${currentCategories ? ' LEFT JOIN naijue_erp.product_category pc ON pc.id=p.category_id' : ''} JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id ORDER BY s.product_id, s.color_id, s.fit_id, s.size_id, s.id LIMIT $2`, [actualSkuIds, TRANSFER_DETAIL_MAX_CATALOG_SKUS + 1])).rows;
  requireDomain(rows.length <= TRANSFER_DETAIL_MAX_CATALOG_SKUS, "TRANSFER_READ_TOO_LARGE", "Transfer native SKU availability exceeds bounded response limit");
  const skus: TransferCatalogSku[] = rows.map(r => ({ skuId: id("sku", r.sku_id), productId: id("product", r.product_id), productCode: stringValue(r.product_code), productName: stringValue(r.product_name), colorId: id("color", r.color_id), colorName: stringValue(r.color_name), fitId: id("fit", r.fit_id), fitName: stringValue(r.fit_name), sizeId: id("size", r.size_id), sizeGroupId: id("sizeGroup", r.size_group_id) }));
  const bySku = new Map(skus.map(s => [s.skuId, s]));
  const groupIds = [...new Set(skus.map(s => s.sizeGroupId))];
  const members = (await query(`SELECT g.id AS size_group_id, g.code AS group_code, g.name AS group_name, m.size_id, z.code AS size_code, z.name AS size_name, m.display_order FROM naijue_erp.size_group g JOIN naijue_erp.size_group_member m ON m.size_group_id = g.id JOIN naijue_erp.size z ON z.id = m.size_id WHERE g.id = ANY($1::uuid[]) ORDER BY g.id, m.display_order, z.id LIMIT $2`, [groupIds, TRANSFER_DETAIL_MAX_SIZE_MEMBERS + 1])).rows;
  requireDomain(members.length <= TRANSFER_DETAIL_MAX_SIZE_MEMBERS, "TRANSFER_READ_TOO_LARGE", "Transfer full size groups exceed bounded response limit");
  const groups = new Map<EntityId<"sizeGroup">, TransferDetailCatalog["sizeGroups"][number] & { members: { sizeId: EntityId<"size">; code: string | null; name: string; displayOrder: number }[] }>();
  const membership = new Set<string>();
  for (const r of members) {
    const gid = id("sizeGroup", r.size_group_id), sid = id("size", r.size_id);
    let g = groups.get(gid); if (!g) groups.set(gid, g = { sizeGroupId: gid, code: stringValue(r.group_code), name: stringValue(r.group_name), members: [] });
    g.members.push({ sizeId: sid, code: nullableString(r.size_code), name: stringValue(r.size_name), displayOrder: integerValue(r.display_order) });
    membership.add(`${gid}:${sid}`);
  }
  requireDomain(groups.size === groupIds.length && skus.every(s => membership.has(`${s.sizeGroupId}:${s.sizeId}`)), "INVALID_DATABASE_VALUE", "Native SKU size must belong to product size group");
  if (!currentCategories) return { catalog: { skus, sizeGroups: [...groups.values()] }, categorySummary: unknownCategories };
  const categoryBySku = new Map(rows.map(r => [id('sku', r.sku_id), { categoryId: nullableId('category', r.category_id), categoryName: nullableString(r.category_name) }]));
  const seenProducts = new Set<string>(), categoryGroups = new Map<string | null, { categoryId: string | null; categoryName: string | null; value: bigint }>();
  for (const l of lines) {
    if (l.quantity <= 0n) continue; const sku = bySku.get(l.skuId)!; if (seenProducts.has(sku.productId)) continue; seenProducts.add(sku.productId);
    const c = categoryBySku.get(l.skuId)!, existing = categoryGroups.get(c.categoryId);
    categoryGroups.set(c.categoryId, { ...c, value: (existing?.value ?? 0n) + 1n });
  }
  return { catalog: { skus, sizeGroups: [...groups.values()] }, categorySummary: { basis: 'CURRENT', metric: 'PRODUCT_COUNT', items: [...categoryGroups.values()], hasMore: false, categoryCount: BigInt(categoryGroups.size) } };
}

export class PostgresTransferQueryReader implements TrustedTransferSnapshotReader {
  private readonly pool: PgTransferQueryPool; private readonly ordinaryDetail: NativeOrdinaryDocumentListOptions;
  constructor(pool: PgTransferQueryPool, options: NativeOrdinaryDocumentListOptions) {
    if (typeof pool?.connect !== "function") throw new TypeError("Transfer query reader requires an explicit PostgreSQL pool");
    this.pool = pool; this.ordinaryDetail = checkedOrdinaryDocumentListOptions(options);
  }
  private snapshot<T>(signal: AbortSignal, work: (query: (sql: string, values?: unknown[]) => Promise<PgTransferQueryResult>, client: PgTransferQueryClient) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, { assertActive: () => activeTransferRead(signal), label: "Transfer", checkAfterCommit: false }, work);
  }
  readList(): never { throw new TypeError("Use PostgresOrdinaryDocumentListReader for transfer lists"); }
  async readWarehouses(read: TransferScopedRead<TransferWarehouseQuery>): Promise<TransferWarehousePage> {
    const parameters = parseTransferWarehouseQuery(read.parameters), scope = checkedTransferReadScope(read.scope), p = new TransferPredicate(scope);
    const restrictions = [scope.kind === "all" ? "TRUE" : `EXISTS (SELECT 1 ${RELATIONS} WHERE (${p.where()}) AND (h.from_warehouse_id = w.id OR h.to_warehouse_id = w.id))`, "w.enabled = true"];
    if (parameters.search) { const s = p.parameter(parameters.search); restrictions.push(`(strpos(w.name, ${s}) > 0 OR strpos(wh.name, ${s}) > 0)`); }
    if (parameters.selectedIds.length) restrictions.push(`w.id = ANY(${p.parameter([...parameters.selectedIds])}::uuid[])`);
    return this.snapshot(read.signal, async (query, client) => {
      await this.ordinaryDetail.runtime27.assertReady(client, 'ORDINARY_DOCUMENT_READ');
      const identity = await sourceConfirmedReadIdentityOn({ query }, read.actor, read.signal);
      if (identity.role === 'SALESPERSON') {
        requireDomain(identity.hallId !== null, 'FORBIDDEN', 'Current salesperson hall required');
        const hall = `${p.parameter(identity.hallId)}::uuid`;
        restrictions[0] = `(${restrictions[0]}) AND EXISTS (SELECT 1 ${RELATIONS} WHERE (h.from_warehouse_id=w.id OR h.to_warehouse_id=w.id) AND (fw.hall_id=${hall} OR tw.hall_id=${hall} OR (h.created_hall_id=${hall} AND h.created_role='SALESPERSON')))`;
      }
      const relation = `FROM naijue_erp.warehouse w JOIN naijue_erp.hall wh ON wh.id = w.hall_id WHERE ${restrictions.join(" AND ")}`;
      const exactTotal = count(one(await query(`SELECT COUNT(*)::text AS exact_total ${relation}`, [...p.values])).exact_total);
      const rows = (await query(`SELECT w.id, w.name, w.hall_id, wh.name AS hall_name, w.enabled, wh.enabled AS hall_enabled ${relation} ORDER BY w.name, w.id ${p.page(parameters.page, parameters.pageSize)}`, p.values)).rows;
      return { page: parameters.page, pageSize: parameters.pageSize, exactTotal, items: rows.map(r => { const enabled = booleanValue(r.enabled); requireDomain(enabled, "INVALID_DATABASE_VALUE", "Disabled warehouse reference returned"); return { id: id("warehouse", r.id), name: stringValue(r.name), hallId: id("hall", r.hall_id), hallName: stringValue(r.hall_name), enabled, hallEnabled: booleanValue(r.hall_enabled) }; }) };
    });
  }
  async readHistory(read: TransferScopedRead<TransferHistoryQuery>): Promise<TransferHistoryPage> {
    const parameters = parseTransferHistoryQuery(read.parameters), p = new TransferPredicate(checkedTransferReadScope(read.scope)); p.target(parameters.transferId);
    return this.snapshot(read.signal, async (query, client) => {
      await addOrdinaryDetailScopeOn(this.ordinaryDetail, 'transfers', read, p, query, client, activeTransferRead, one);
      const target = await query(`SELECT h.id ${RELATIONS} WHERE ${p.where()}`, [...p.values]);
      requireDomain(target.rows.length > 0 && id("transfer", one(target).id) === parameters.transferId, "DOCUMENT_NOT_FOUND", "Transfer document is unavailable");
      const source = `${RELATIONS} JOIN naijue_erp.audit_change a ON a.object_id = h.id AND a.object_type = 'TRANSFER' AND a.action IN ('SAVE','APPROVE','UNAPPROVE','VOID') WHERE ${p.where()}`;
      const exactTotal = count(one(await query(`SELECT COUNT(*)::text AS exact_total ${source}`, [...p.values])).exact_total);
      const rows = (await query(`SELECT a.id, a.operation_id, a.actor_account_id, a.action, ${stamp("a.occurred_at")} AS occurred_at, a.old_version, a.new_version ${source} ORDER BY a.occurred_at DESC, a.id DESC ${p.page(parameters.page, parameters.pageSize)}`, p.values)).rows;
      return { ...parameters, exactTotal, items: rows.map(r => ({ id: id("audit", r.id), operationId: id("operation", r.operation_id), actorAccountId: id("account", r.actor_account_id), action: choice(r.action, ["SAVE", "APPROVE", "UNAPPROVE", "VOID"]), occurredAt: stringValue(r.occurred_at), oldVersion: r.old_version === null ? null : versionFromSql(r.old_version), newVersion: versionFromSql(r.new_version) })) };
    });
  }
  async readDetail(read: TransferScopedRead<TransferDetailQuery>, currentListCategories?: true): Promise<TransferDetail> {
    const parameters = parseTransferDetailQuery(read.parameters), p = new TransferPredicate(checkedTransferReadScope(read.scope)); p.target(parameters.transferId);
    return this.snapshot(read.signal, async (query, client) => {
      await addOrdinaryDetailScopeOn(this.ordinaryDetail, 'transfers', read, p, query, client, activeTransferRead, one);
      const result = await query(`SELECT ${TRANSFER_HEADER_COLUMNS}, ${REFERENCES}, fw.hall_id AS from_hall_id, tw.hall_id AS to_hall_id ${RELATIONS} WHERE ${p.where()}`, p.values);
      requireDomain(result.rows.length > 0, "DOCUMENT_NOT_FOUND", "Transfer document is unavailable");
      const row = one(result), header = decodeHeader(row); requireDomain(header.id === parameters.transferId, "INVALID_DATABASE_VALUE", "Unexpected transfer target");
      const rows = (await query(`SELECT id, transfer_id, line_no, sku_id, quantity::text, product_code_snapshot, product_name_snapshot, color_name_snapshot, fit_name_snapshot, size_name_snapshot, barcode_snapshot, is_current FROM naijue_erp.transfer_line WHERE transfer_id = $1 AND is_current ORDER BY line_no, id LIMIT $2`, [header.id, TRANSFER_DETAIL_MAX_CURRENT_LINES + 1])).rows;
      requireDomain(rows.length <= TRANSFER_DETAIL_MAX_CURRENT_LINES, "TRANSFER_READ_TOO_LARGE", "Transfer detail exceeds bounded response limit");
      const lines = rows.map(decodeLine), stockBasis = choice(row.stock_basis, ["RUNTIME_LEDGER", "CUTOFF_HISTORY"]);
      const { catalog, categorySummary } = await readCatalog(query, lines, stockBasis, currentListCategories);
      const references: TransferReferenceNames = { ...decodeReferences(row), ...(row.from_hall_id !== undefined ? { fromHallId: id("hall", row.from_hall_id) } : {}), ...(row.to_hall_id !== undefined ? { toHallId: id("hall", row.to_hall_id) } : {}) };
      return { document: { header, lines }, stockBasis, references, catalog, categorySummary };
    });
  }
}
export type PgOrdinaryDocumentResult = PgQueryResult;
export type PgOrdinaryDocumentClient = PgClient;
export type PgOrdinaryDocumentPool = PgPool;
export interface OrdinaryDocumentIdentity { readonly dataset: 'LIVE'; readonly batchId: null; readonly documentId: string; readonly effectiveVersion: number; readonly productSummary: DocumentProductSummary; readonly categorySummary: DocumentCategorySummary }
export type OrdinaryTransferSummary = TransferSummary & OrdinaryDocumentIdentity;
export interface OrdinaryDocumentPage<T> { readonly profile: 'ORDINARY_DOCUMENT_LIST_V1'; readonly page: number; readonly pageSize: number; readonly exactTotal: bigint; readonly readRevision: string; readonly items: readonly T[] }
export interface OrdinarySalesTotalsQuery { readonly filter: SalesQueryFilter; readonly expectedRevision: string }
export interface OrdinarySalesTotals extends SalesSummaryQuantities { readonly grossAmount: bigint; readonly orderDiscount: bigint; readonly netDue: bigint }
export interface OrdinaryTransferTotalsQuery { readonly filter: TransferQueryFilter; readonly expectedRevision: string }
export interface OrdinaryTransferTotals { readonly totalQuantity: bigint }
export interface OrdinaryDocumentTotals<T> { readonly profile: 'ORDINARY_DOCUMENT_TOTALS_V1'; readonly readRevision: string; readonly exactTotal: bigint; readonly totals: T }

type Kind = 'sales' | 'transfers';
type Scope = SalesReadScope | TransferReadScope;
type Parameters = SalesListQuery | TransferListQuery;
type Query = (sql: string, values?: unknown[]) => Promise<PgOrdinaryDocumentResult>;
type RevisionContext = { readonly queryIdentity: readonly unknown[]; readonly snapshot: string };
type PageRows = { readonly exactTotal: bigint; readonly rows: readonly Record<string, unknown>[] };
const revisionPattern = /^[a-f0-9]{64}$/, pageRevisionVersion = '02', pageNumberEnd = 16, pageSizeEnd = 18, cacheSuffixWidth = 14;
const salesFrom = 'naijue_erp.sales_header h';
const transferFrom = 'naijue_erp.transfer_header h JOIN naijue_erp.warehouse fw ON fw.id=h.from_warehouse_id JOIN naijue_erp.warehouse tw ON tw.id=h.to_warehouse_id';
export const STATEMENT_PUBLICATION_READY_SQL = '(SELECT naijue_erp.standard_business_ready())';
function fail(message: string): never { throw new DomainError('INVALID_DATABASE_VALUE', message); }
const ordOne = (r: PgOrdinaryDocumentResult): Record<string, unknown> => { if (r.rows.length !== 1) fail('One ordinary aggregate row required'); return r.rows[0]!; };
const exact = (v: unknown, unsigned = false): bigint => { if (typeof v !== 'string' || !(unsigned ? /^(0|[1-9]\d*)$/ : /^(0|[1-9]\d*|-[1-9]\d*)$/).test(v)) fail('Exact ordinary decimal integer required'); return BigInt(v); };
const nullableExact = (v: unknown, unsigned = false): bigint | null => v === null ? null : exact(v, unsigned);

export async function addOrdinaryDetailScopeOn(options: NativeOrdinaryDocumentListOptions, kind: Kind, read: { readonly actor: ActorContext; readonly signal: AbortSignal }, predicate: { readonly parts: string[]; parameter(value: unknown): string }, query: Query, client: object, assertActive: (signal: AbortSignal) => void, publicationRow: (r: PgOrdinaryDocumentResult) => Record<string, unknown>): Promise<void> {
  await options.runtime27.assertReady(client, 'ORDINARY_DOCUMENT_READ'); assertActive(read.signal);
  const identity = await sourceConfirmedReadIdentityOn({ query }, read.actor, read.signal);
  const ready = publicationRow(await query('/* ordinary-detail:ready */ SELECT naijue_erp.standard_business_ready() AS business_ready'));
  requireDomain(ready.business_ready === true, 'ORDINARY_DOCUMENTS_NOT_READY', 'Ordinary documents are not published');
  predicate.parts.push(STATEMENT_PUBLICATION_READY_SQL);
  if (identity.role === 'SALESPERSON') {
    requireDomain(identity.hallId !== null, 'FORBIDDEN', 'Current salesperson hall required');
    const hall = `${predicate.parameter(identity.hallId)}::uuid`;
    predicate.parts.push(kind === 'sales' ? `h.hall_id=${hall}` : `(fw.hall_id=${hall} OR tw.hall_id=${hall} OR (h.created_hall_id=${hall} AND h.created_role='SALESPERSON'))`);
  }
}

function quantities(row: Record<string, unknown>): SalesSummaryQuantities {
  const quantity = nullableExact(row.quantity), incomingQuantity = nullableExact(row.incoming_quantity, true), outgoingQuantity = nullableExact(row.outgoing_quantity, true);
  requireDomain(quantity === null ? incomingQuantity === null && outgoingQuantity === null : incomingQuantity !== null && outgoingQuantity !== null && quantity === outgoingQuantity - incomingQuantity, 'INVALID_DATABASE_VALUE', 'Signed quantities inconsistent');
  return { quantity, incomingQuantity, outgoingQuantity };
}
function products(row: Record<string, unknown>): DocumentProductSummary {
  const productCount = nullableExact(row.product_count, true);
  requireDomain(Array.isArray(row.product_items) && row.product_items.length <= 3 && typeof row.product_has_more === 'boolean', 'INVALID_DATABASE_VALUE', 'Bounded product preview required');
  const seen = new Set<string>();
  const items = row.product_items.map((item: unknown) => {
    const v = item as Record<string, unknown>, productId = nullableId('product', v.productId);
    requireDomain(productId === null || !seen.has(productId), 'INVALID_DATABASE_VALUE', 'Duplicate product preview'); if (productId !== null) seen.add(productId);
    return { productId, productCodeSnapshot: nullableString(v.productCodeSnapshot), productNameSnapshot: nullableString(v.productNameSnapshot) };
  });
  return { productCount, items, hasMore: row.product_has_more };
}
function categories(row: Record<string, unknown>, kind: Kind, unknownQuantity: boolean): DocumentCategorySummary {
  const metric = kind === 'sales' ? 'QUANTITY' : 'PRODUCT_COUNT';
  if (kind === 'sales' && (choice(row.stock_basis, ['RUNTIME_LEDGER', 'CUTOFF_HISTORY']) === 'CUTOFF_HISTORY' || unknownQuantity)) return { basis: 'UNKNOWN', metric, items: [], hasMore: false, categoryCount: null };
  requireDomain(Array.isArray(row.category_items) && row.category_items.length <= 3 && typeof row.category_has_more === 'boolean', 'INVALID_DATABASE_VALUE', 'Bounded category preview required');
  const categoryCount = exact(row.category_count, true), seen = new Set<string | null>();
  const items = row.category_items.map((item: unknown) => {
    const v = item as Record<string, unknown>, categoryId = nullableId('category', v.categoryId), categoryName = nullableString(v.categoryName), amount = exact(v.value, kind !== 'sales');
    requireDomain((categoryId === null) === (categoryName === null) && !seen.has(categoryId) && amount !== 0n, 'INVALID_DATABASE_VALUE', 'Category preview mismatch'); seen.add(categoryId);
    return { categoryId, categoryName, value: amount };
  });
  return { basis: 'CURRENT', metric, items, hasMore: row.category_has_more, categoryCount };
}
function salesSummary(row: Record<string, unknown>): OrdinarySalesSummary {
  const documentId = id('sales', row.id), version = versionFromSql(row.version), q = quantities(row);
  return { id: documentId, number: stringValue(row.number), businessType: choice(row.business_type, ['SALE', 'RETURN', 'EXCHANGE']), businessDate: businessDate(stringValue(row.business_date)),
    hallId: nullableId('hall', row.hall_id), customerId: id('customer', row.customer_id), salespersonId: nullableId('staff', row.salesperson_id), warehouseId: id('warehouse', row.warehouse_id),
    status: choice(row.status, ['DRAFT', 'APPROVED', 'VOID']), version, grossAmount: moneyFromSql(row.gross_amount), orderDiscount: moneyFromSql(row.order_discount), netDue: moneyFromSql(row.net_due),
    updatedAt: nullableString(row.updated_at), responsibleStaffId: nullableId('staff', row.responsible_staff_id), responsibleName: nullableString(row.responsible_name), createdByName: nullableString(row.created_by_name),
    hallName: nullableString(row.hall_name), warehouseName: stringValue(row.warehouse_name), customerName: stringValue(row.customer_name), salespersonName: nullableString(row.salesperson_name), ...q,
    ...(row.stock_basis === 'RUNTIME_LEDGER' && row.business_type === 'RETURN' && row.pure_return_lines === true ? { currentPureReturn: true as const } : {}),
    dataset: 'LIVE', batchId: null, documentId, effectiveVersion: version, productSummary: products(row), categorySummary: categories(row, 'sales', q.quantity === null),
    ...(Array.isArray(row.current_category_names) ? { currentCategoryNames: row.current_category_names as string[] } : {}) };
}
function transferSummary(row: Record<string, unknown>): OrdinaryTransferSummary {
  const documentId = id('transfer', row.id), version = versionFromSql(row.version);
  return { id: documentId, number: stringValue(row.number), businessDate: businessDate(stringValue(row.business_date)), fromWarehouseId: id('warehouse', row.from_warehouse_id), toWarehouseId: id('warehouse', row.to_warehouse_id),
    status: choice(row.status, ['DRAFT', 'APPROVED', 'VOID']), version, createdByAccountId: nullableId('account', row.created_by_account_id), createdAt: nullableString(row.created_at), updatedAt: nullableString(row.updated_at),
    responsibleStaffId: nullableId('staff', row.responsible_staff_id), responsibleName: nullableString(row.responsible_name), createdByName: nullableString(row.created_by_name), approvedByName: nullableString(row.approved_by_name),
    fromWarehouseName: stringValue(row.from_warehouse_name), toWarehouseName: stringValue(row.to_warehouse_name), fromHallName: stringValue(row.from_hall_name), toHallName: stringValue(row.to_hall_name), totalQuantity: exact(row.quantity, true),
    dataset: 'LIVE', batchId: null, documentId, effectiveVersion: version, productSummary: products(row), categorySummary: categories(row, 'transfers', false) };
}
const canonical = (v: unknown): unknown => typeof v === 'bigint' ? v.toString() : Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, i]) => [k, canonical(i)])) : v;
const unordered = (vs: readonly unknown[]): unknown[] => vs.map(canonical).sort((a, b) => { const x = JSON.stringify(a), y = JSON.stringify(b); return x < y ? -1 : x > y ? 1 : 0; });
function pageRevision(context: RevisionContext, parameters: Parameters, page: PageRows): string {
  const position = pageRevisionVersion + parameters.page.toString(16).padStart(14, '0') + parameters.pageSize.toString(16).padStart(2, '0');
  const proof = createHash('sha256').update(JSON.stringify(canonical([context.queryIdentity, page.exactTotal, page.rows]))).digest('hex').slice(0, 64 - position.length - cacheSuffixWidth);
  return position + proof + createHash('sha256').update(context.snapshot).digest('hex').slice(0, cacheSuffixWidth);
}
function actorCopy(actor: ActorContext): ActorContext {
  requireDomain(actor !== null && typeof actor === 'object' && Object.hasOwn(actor, 'hallId'), 'FORBIDDEN', 'Explicit current actor required');
  const base = { accountId: entityId('account', actor.accountId), hallId: actor.hallId === null ? null : entityId('hall', actor.hallId) };
  return Object.freeze('role' in actor ? { ...base, role: choice(actor.role, ['ADMIN', 'WAREHOUSE', 'SALESPERSON']) } : base);
}

class OrdPredicate {
  readonly values: unknown[] = []; readonly parts: string[];
  bind(value: unknown): string { this.values.push(value); return `$${this.values.length}`; }
  constructor(kind: Kind, scope: Scope, identity: CurrentIdentity, parameters: Parameters) {
    this.parts = [STATEMENT_PUBLICATION_READY_SQL];
    const cols: Readonly<Record<string, string>> = kind === 'sales' ? { hallId: 'h.hall_id', warehouseId: 'h.warehouse_id', salespersonId: 'h.salesperson_id', createdByAccountId: 'h.created_by_account_id', createdHallId: 'h.created_hall_id' }
      : { fromHallId: 'fw.hall_id', toHallId: 'tw.hall_id', fromWarehouseId: 'h.from_warehouse_id', toWarehouseId: 'h.to_warehouse_id', createdByAccountId: 'h.created_by_account_id', createdHallId: 'h.created_hall_id', createdRole: 'h.created_role' };
    if (scope.kind === 'restricted') this.parts.push(`(${scope.clauses.map(c => `(${Object.entries(c).map(([k, v]) => `${cols[k]}=${this.bind(v)}::${k === 'createdRole' ? 'text' : 'uuid'}`).join(' AND ')})`).join(' OR ')})`);
    if (identity.role === 'SALESPERSON') {
      requireDomain(identity.hallId !== null, 'FORBIDDEN', 'Current salesperson hall required'); const hall = `${this.bind(identity.hallId)}::uuid`;
      this.parts.push(kind === 'sales' ? `h.hall_id=${hall}` : `(fw.hall_id=${hall} OR tw.hall_id=${hall} OR (h.created_hall_id=${hall} AND h.created_role='SALESPERSON'))`);
    }
    const filter = parameters.filter;
    if (filter.startDate !== null) this.parts.push(`h.business_date>=${this.bind(filter.startDate)}::date`);
    if (filter.endDate !== null) this.parts.push(`h.business_date<=${this.bind(filter.endDate)}::date`);
    const dims: readonly (readonly [readonly unknown[], string, string])[] = kind === 'sales'
      ? (() => { const f = filter as SalesQueryFilter; return [[f.statuses, 'status', 'text'], [f.businessTypes, 'business_type', 'text'], [f.hallIds, 'hall_id', 'uuid'], [f.salespersonIds, 'salesperson_id', 'uuid'], [f.customerIds, 'customer_id', 'uuid'], [f.warehouseIds, 'warehouse_id', 'uuid']] as const; })()
      : (() => { const f = filter as TransferQueryFilter; return [[f.statuses, 'status', 'text'], [f.fromWarehouseIds, 'from_warehouse_id', 'uuid'], [f.toWarehouseIds, 'to_warehouse_id', 'uuid']] as const; })();
    for (const [vals, col, cast] of dims) if (vals.length) this.parts.push(`h.${col}=ANY(${this.bind([...vals])}::${cast}[])`);
    if (filter.number !== null) this.parts.push(`strpos(lower(h.number),lower(${this.bind(filter.number)}::text))>0`);
  }
  where(): string { return this.parts.map(p => `(${p})`).join(' AND '); }
}

function pageSql(kind: Kind, p: OrdPredicate, parameters: Parameters, includeOrderKey = false): string {
  const sales = kind === 'sales', lineTable = sales ? 'sales_line' : 'transfer_line', owner = sales ? 'sales_id' : 'transfer_id';
  const qtyCols = ['quantity', 'incoming_quantity', 'outgoing_quantity'].map(c => `CASE WHEN q.document_id IS NULL THEN '0' ELSE q.${c}::text END AS ${c}`).join(',');
  const headerCols = sales
    ? `h.id,h.stock_basis,h.number,h.business_type,to_char(h.business_date,'YYYY-MM-DD') AS business_date,h.hall_id,h.customer_id,h.salesperson_id,h.warehouse_id,h.status,h.version,h.responsible_staff_id,responsible.name AS responsible_name,creator.name AS created_by_name,h.gross_amount::text,h.order_discount::text,h.net_due::text,${stamp('h.updated_at')} AS updated_at,hall.name AS hall_name,wh.name AS warehouse_name,c.name AS customer_name,sp.name AS salesperson_name`
    : `h.id,h.stock_basis,h.number,to_char(h.business_date,'YYYY-MM-DD') AS business_date,h.from_warehouse_id,h.to_warehouse_id,h.status,h.version,h.created_by_account_id,${stamp('h.created_at')} AS created_at,${stamp('h.updated_at')} AS updated_at,h.responsible_staff_id,responsible.name AS responsible_name,creator.name AS created_by_name,approver.name AS approved_by_name,fw.name AS from_warehouse_name,tw.name AS to_warehouse_name,fh.name AS from_hall_name,th.name AS to_hall_name`;
  const headerJoins = sales ? 'LEFT JOIN naijue_erp.hall hall ON hall.id=h.hall_id JOIN naijue_erp.warehouse wh ON wh.id=h.warehouse_id JOIN naijue_erp.customer c ON c.id=h.customer_id LEFT JOIN naijue_erp.staff sp ON sp.id=h.salesperson_id'
    : 'JOIN naijue_erp.warehouse fw ON fw.id=h.from_warehouse_id JOIN naijue_erp.warehouse tw ON tw.id=h.to_warehouse_id JOIN naijue_erp.hall fh ON fh.id=fw.hall_id JOIN naijue_erp.hall th ON th.id=tw.hall_id LEFT JOIN naijue_erp.staff approver ON approver.id=h.approved_by_staff_id';
  const authPage = `FROM ${sales ? salesFrom : transferFrom} WHERE ${p.where()} ORDER BY h.created_at DESC NULLS LAST,h.id ASC LIMIT $${p.values.length + 1} OFFSET $${p.values.length + 2}::bigint`;
  const pageHeaders = parameters.page === 1 ? `page_headers AS MATERIALIZED (SELECT h.* ${authPage})` : `page_keys AS MATERIALIZED (SELECT h.id,h.created_at ${authPage}), page_headers AS MATERIALIZED (SELECT h.* FROM page_keys k JOIN naijue_erp.${sales ? 'sales_header' : 'transfer_header'} h ON h.id=k.id)`;
  return `/* ordinary-document:page:${kind} */ WITH ${pageHeaders}, page_lines AS MATERIALIZED (SELECT p.id AS document_id,p.stock_basis,l.id AS line_id,l.line_no,l.quantity::numeric AS quantity,${sales ? 'l.is_gift' : 'false'} AS is_gift,s.product_id,l.product_code_snapshot,l.product_name_snapshot,cc.id AS category_id,cc.name AS category_name FROM page_headers p JOIN naijue_erp.${lineTable} l ON l.${owner}=p.id AND l.is_current LEFT JOIN naijue_erp.sku s ON s.id=l.sku_id LEFT JOIN naijue_erp.product cp ON cp.id=s.product_id LEFT JOIN naijue_erp.product_category cc ON cc.id=cp.category_id), page_metrics AS (SELECT document_id, CASE WHEN count(*) FILTER(WHERE is_gift IS NULL)>0 THEN NULL ELSE sum(CASE WHEN is_gift IS FALSE THEN quantity ELSE 0 END) END AS quantity, CASE WHEN count(*) FILTER(WHERE is_gift IS NULL)>0 THEN NULL ELSE sum(CASE WHEN is_gift IS FALSE AND quantity<0 THEN -quantity ELSE 0 END) END AS incoming_quantity, CASE WHEN count(*) FILTER(WHERE is_gift IS NULL)>0 THEN NULL ELSE sum(CASE WHEN is_gift IS FALSE AND quantity>0 THEN quantity ELSE 0 END) END AS outgoing_quantity${sales ? ',bool_and(quantity<0) AS pure_return_lines' : ''} FROM page_lines GROUP BY document_id), category_groups AS (SELECT document_id,category_id,category_name,min(line_no) AS first_line,${sales ? 'sum(quantity)' : 'CASE WHEN bool_or(product_id IS NULL) THEN NULL ELSE count(DISTINCT product_id) END'} AS value FROM page_lines WHERE ${sales ? "stock_basis='RUNTIME_LEDGER' AND is_gift IS FALSE" : 'quantity>0'} GROUP BY document_id,category_id,category_name HAVING ${sales ? 'sum(quantity)<>0' : 'bool_or(product_id IS NULL) OR count(DISTINCT product_id)>0'}), category_ranked AS (SELECT *,row_number() OVER(PARTITION BY document_id ORDER BY first_line,category_id) AS category_row FROM category_groups), category_summaries AS (SELECT document_id,jsonb_agg(jsonb_build_object('categoryId',category_id,'categoryName',category_name,'value',value::text) ORDER BY category_row) FILTER(WHERE category_row<=3) AS category_items,count(*)::text AS category_count,count(*)>3 AS category_has_more FROM category_ranked GROUP BY document_id), ${sales ? `current_category_names AS (SELECT document_id,array_agg(category_name ORDER BY category_row) FILTER(WHERE category_row<=3) AS names FROM (SELECT document_id,category_name,row_number() OVER(PARTITION BY document_id ORDER BY min(line_no),category_name COLLATE "C") AS category_row FROM page_lines WHERE category_name IS NOT NULL AND btrim(category_name)<>'' GROUP BY document_id,category_name) ranked GROUP BY document_id),` : ''} products AS (SELECT *,row_number() OVER(PARTITION BY document_id,coalesce(product_id::text,'line:'||line_id::text) ORDER BY line_no,line_id) AS identity_row FROM page_lines), previews AS (SELECT *,row_number() OVER(PARTITION BY document_id ORDER BY line_no,line_id) AS preview_row FROM products WHERE identity_row=1), product_summaries AS (SELECT document_id,CASE WHEN count(*) FILTER(WHERE product_id IS NULL)>0 THEN NULL ELSE count(*) END::text AS product_count,jsonb_agg(jsonb_build_object('productId',product_id,'productCodeSnapshot',product_code_snapshot,'productNameSnapshot',product_name_snapshot) ORDER BY preview_row) FILTER(WHERE preview_row<=3) AS product_items,count(*)>3 AS product_has_more FROM previews GROUP BY document_id) SELECT ${headerCols}${includeOrderKey ? ',h.created_at AS list_order_created_at' : ''},${qtyCols},${sales ? 'q.pure_return_lines,' : ''}CASE WHEN ps.document_id IS NULL THEN '0' ELSE ps.product_count END AS product_count,coalesce(ps.product_items,'[]'::jsonb) AS product_items,coalesce(ps.product_has_more,false) AS product_has_more,coalesce(cs.category_items,'[]'::jsonb) AS category_items,coalesce(cs.category_count,'0') AS category_count,coalesce(cs.category_has_more,false) AS category_has_more${sales ? ',coalesce(cn.names,ARRAY[]::text[]) AS current_category_names' : ''} FROM page_headers h ${headerJoins} LEFT JOIN naijue_erp.staff responsible ON responsible.id=h.responsible_staff_id LEFT JOIN naijue_erp.staff creator ON creator.id=h.created_by_staff_id LEFT JOIN page_metrics q ON q.document_id=h.id LEFT JOIN product_summaries ps ON ps.document_id=h.id LEFT JOIN category_summaries cs ON cs.document_id=h.id${sales ? ' LEFT JOIN current_category_names cn ON cn.document_id=h.id' : ''} ORDER BY h.created_at DESC NULLS LAST,h.id ASC`;
}
const countSql = (kind: Kind, p: OrdPredicate) => `SELECT count(*)::text AS exact_total FROM ${kind === 'sales' ? salesFrom : transferFrom} WHERE ${p.where()}`;

async function maintainedTotalsAvailable(query: Query, kind: Kind): Promise<boolean> {
  const prefix = kind === 'sales' ? 'sales' : 'transfer', projection = `${prefix}_maintained_totals_v1`, source = kind === 'sales' ? 'sales_line' : 'transfer_line';
  const installed = ordOne(await query(`/* ordinary-document:maintained-installed */ SELECT coalesce(pg_catalog.has_table_privilege(pg_catalog.to_regclass('naijue_erp.document_maintained_totals_state_v1'),'SELECT') AND pg_catalog.has_table_privilege(pg_catalog.to_regclass('naijue_erp.${projection}'),'SELECT'),false) installed`));
  if (installed.installed !== true) return false;
  return ordOne(await query(`/* ordinary-document:maintained-certified */ SELECT EXISTS(SELECT 1 FROM naijue_erp.document_maintained_totals_state_v1 WHERE singleton) AND (SELECT count(*) FROM pg_catalog.pg_trigger t JOIN (VALUES ('insert'),('update'),('delete'),('truncate')) AS expected(event) ON t.tgname='${prefix}_maintained_totals_'||expected.event||'_v1' WHERE t.tgrelid='naijue_erp.${source}'::regclass AND t.tgfoid=pg_catalog.to_regprocedure('naijue_erp.${prefix}_maintained_totals_'||expected.event||'_v1()') AND t.tgenabled IN ('O','A'))=4 certified`)).certified === true;
}

export class PostgresOrdinaryDocumentListReader {
  readonly #pool: PgOrdinaryDocumentPool; readonly #options: NativeOrdinaryDocumentListOptions;
  constructor(pool: PgOrdinaryDocumentPool, options: NativeOrdinaryDocumentListOptions) {
    this.#options = checkedOrdinaryDocumentListOptions(options); if (typeof pool?.connect !== 'function') throw new TypeError('Explicit ordinary PostgreSQL pool required'); this.#pool = pool;
  }
  #snapshot<T>(kind: Kind, actor: ActorContext, scope: Scope, parameters: Parameters, signal: AbortSignal, work: (query: Query, p: OrdPredicate, context: RevisionContext) => Promise<T>): Promise<T> {
    const active = () => { if (signal.aborted) throw new DomainError(kind === 'sales' ? 'SALES_READ_ABORTED' : 'TRANSFER_READ_ABORTED', 'Ordinary document read aborted'); };
    return runRepeatableReadSnapshot(this.#pool, { assertActive: active, label: 'Ordinary', checkAfterQuery: true, checkAfterBegin: true, beforeWork: client => this.#options.runtime27.assertReady(client, 'ORDINARY_DOCUMENT_READ') }, async query => {
      const identity = await sourceConfirmedReadIdentityOn({ query }, actor, signal); active();
      const revision = ordOne(await query(`/* ordinary-document:revision */ SELECT pg_current_snapshot()::text AS read_snapshot,${stamp('pg_postmaster_start_time()')} AS database_started_at,naijue_erp.standard_business_ready() AS business_ready,concat_ws(':',coalesce(inet_server_addr()::text,'local'),inet_server_port()::text,(SELECT oid::text FROM pg_database WHERE datname=current_database()),current_database()) AS database_identity`));
      requireDomain(revision.business_ready === true, 'ORDINARY_DOCUMENTS_NOT_READY', 'Ordinary business documents are not published');
      const snapshot = stringValue(revision.read_snapshot), started = stringValue(revision.database_started_at), target = stringValue(revision.database_identity);
      requireDomain(/^\d+:\d+:(?:\d+(?:,\d+)*)?$/.test(snapshot) && started.length > 0 && target.length > 0, 'INVALID_DATABASE_VALUE', 'Explicit ordinary MVCC snapshot metadata required');
      const queryIdentity = ['ORDINARY_DOCUMENT_LIST_V1', target, started, actor.accountId, identity, scope.kind === 'all' ? scope : { kind: scope.kind, clauses: unordered(scope.clauses) }, kind, Object.fromEntries(Object.entries(parameters.filter).map(([k, v]) => [k, Array.isArray(v) ? unordered(v) : v]))];
      return work(query, new OrdPredicate(kind, scope, identity, parameters), { queryIdentity, snapshot });
    });
  }
  async #readPageRows(query: Query, p: OrdPredicate, kind: Kind, parameters: Parameters, combineInitialRead = false): Promise<PageRows> {
    const offset = (BigInt(parameters.page) - 1n) * BigInt(parameters.pageSize);
    let exactTotal: bigint, rows: Record<string, unknown>[];
    if (parameters.page === 1 && parameters.pageSize === 20 && combineInitialRead) {
      const combined = (await query(`/* ordinary-document:initial-page:${kind} */ WITH exact_count AS (${countSql(kind, p)}), first_page AS (${pageSql(kind, p, parameters, true)}) SELECT first_page.*,exact_count.exact_total FROM exact_count LEFT JOIN first_page ON TRUE ORDER BY first_page.list_order_created_at DESC NULLS LAST,first_page.id ASC`, [...p.values, parameters.pageSize, offset.toString()])).rows;
      exactTotal = exact(combined[0]?.exact_total, true); rows = [];
      for (const { exact_total, list_order_created_at: _, ...row } of combined) {
        requireDomain(exact(exact_total, true) === exactTotal, 'INVALID_DATABASE_VALUE', 'Inconsistent exact count');
        if (row.id !== null) rows.push(row);
      }
    } else {
      exactTotal = exact(ordOne(await query(`/* ordinary-document:count:${kind} */ ${countSql(kind, p)}`, [...p.values])).exact_total, true);
      rows = (await query(pageSql(kind, p, parameters), [...p.values, parameters.pageSize, offset.toString()])).rows;
    }
    const remaining = exactTotal - offset, expected = remaining < 0n ? 0n : remaining > BigInt(parameters.pageSize) ? BigInt(parameters.pageSize) : remaining;
    requireDomain(BigInt(rows.length) === expected, 'INVALID_DATABASE_VALUE', 'Ordinary page does not match exact authorized header count');
    return { exactTotal, rows };
  }
  async #readTotalsRow(kind: Kind, query: Query, p: OrdPredicate, parameters: Parameters, context: RevisionContext, expectedRevision: string): Promise<Record<string, unknown>> {
    requireDomain(expectedRevision.startsWith(pageRevisionVersion), 'DOCUMENT_READ_CHANGED', 'Refresh the page before reading totals');
    const page = await this.#readPageRows(query, p, kind, parameters);
    requireDomain(pageRevision(context, parameters, page).slice(0, -cacheSuffixWidth) === expectedRevision.slice(0, -cacheSuffixWidth), 'DOCUMENT_READ_CHANGED', 'Ordinary page changed; refresh before reading totals');
    const maintained = await maintainedTotalsAvailable(query, kind);
    const sql = kind === 'sales'
      ? (() => {
        const metrics = maintained ? `coalesce(bool_or(l.unknown_count>0),false) AS unknown_gift,coalesce(sum(l.quantity),0) AS quantity,coalesce(sum(l.incoming_quantity),0) AS incoming_quantity,coalesce(sum(l.outgoing_quantity),0) AS outgoing_quantity`
          : `coalesce(bool_or(l.is_gift IS NULL),false) AS unknown_gift,coalesce(sum(l.quantity::numeric) FILTER(WHERE l.is_gift IS FALSE),0) AS quantity,coalesce(sum(-(l.quantity::numeric)) FILTER(WHERE l.is_gift IS FALSE AND l.quantity<0),0) AS incoming_quantity,coalesce(sum(l.quantity::numeric) FILTER(WHERE l.is_gift IS FALSE AND l.quantity>0),0) AS outgoing_quantity`;
        return `/* ordinary-document:totals:sales */ WITH matched AS MATERIALIZED (SELECT h.id,h.gross_amount,h.order_discount,h.net_due FROM ${salesFrom} WHERE ${p.where()}), header_totals AS (SELECT count(*)::text AS exact_total,coalesce(sum(h.gross_amount::numeric),0)::text AS gross_amount,coalesce(sum(h.order_discount::numeric),0)::text AS order_discount,coalesce(sum(h.net_due::numeric),0)::text AS net_due FROM matched h), line_totals AS (SELECT ${metrics} FROM matched h ${maintained ? 'LEFT JOIN naijue_erp.sales_maintained_totals_v1 l ON l.document_id=h.id' : 'JOIN naijue_erp.sales_line l ON l.sales_id=h.id AND l.is_current'}) SELECT t.*,CASE WHEN q.unknown_gift THEN NULL ELSE q.quantity::text END AS quantity,CASE WHEN q.unknown_gift THEN NULL ELSE q.incoming_quantity::text END AS incoming_quantity,CASE WHEN q.unknown_gift THEN NULL ELSE q.outgoing_quantity::text END AS outgoing_quantity FROM header_totals t CROSS JOIN line_totals q`;
      })()
      : `/* ordinary-document:totals:transfers */ WITH matched AS MATERIALIZED (SELECT h.id FROM ${transferFrom} WHERE ${p.where()}), header_totals AS (SELECT count(*)::text AS exact_total FROM matched h), line_totals AS (SELECT coalesce(sum(${maintained ? 'l.total_quantity' : 'l.quantity::numeric'}),0)::text AS total_quantity FROM matched h ${maintained ? 'LEFT JOIN naijue_erp.transfer_maintained_totals_v1 l ON l.document_id=h.id' : 'JOIN naijue_erp.transfer_line l ON l.transfer_id=h.id AND l.is_current'}) SELECT t.exact_total,q.total_quantity FROM header_totals t CROSS JOIN line_totals q`;
    const row = ordOne(await query(sql, p.values));
    requireDomain(exact(row.exact_total, true) === page.exactTotal, 'INVALID_DATABASE_VALUE', 'Ordinary totals do not match authorized count');
    return row;
  }
  async readSalesList(read: SalesScopedRead<SalesListQuery>): Promise<OrdinaryDocumentPage<OrdinarySalesSummary>> {
    const parameters = parseSalesListQuery(read.parameters);
    return this.#snapshot('sales', actorCopy(read.actor), checkedSalesReadScope(read.scope), parameters, read.signal, async (query, p, context) => {
      const page = await this.#readPageRows(query, p, 'sales', parameters, true);
      return { profile: 'ORDINARY_DOCUMENT_LIST_V1', page: parameters.page, pageSize: parameters.pageSize, exactTotal: page.exactTotal, readRevision: pageRevision(context, parameters, page), items: page.rows.map(salesSummary) };
    });
  }
  async readTransferList(read: TransferScopedRead<TransferListQuery>): Promise<OrdinaryDocumentPage<OrdinaryTransferSummary>> {
    const parameters = parseTransferListQuery(read.parameters);
    return this.#snapshot('transfers', actorCopy(read.actor), checkedTransferReadScope(read.scope), parameters, read.signal, async (query, p, context) => {
      const page = await this.#readPageRows(query, p, 'transfers', parameters, true);
      return { profile: 'ORDINARY_DOCUMENT_LIST_V1', page: parameters.page, pageSize: parameters.pageSize, exactTotal: page.exactTotal, readRevision: pageRevision(context, parameters, page), items: page.rows.map(transferSummary) };
    });
  }
  async readSalesTotals(read: SalesScopedRead<OrdinarySalesTotalsQuery>): Promise<OrdinaryDocumentTotals<OrdinarySalesTotals>> {
    const parameters = this.#totalsParameters('sales', read.parameters), expectedRevision = read.parameters.expectedRevision;
    return this.#snapshot('sales', actorCopy(read.actor), checkedSalesReadScope(read.scope), parameters, read.signal, async (query, p, context) => {
      const row = await this.#readTotalsRow('sales', query, p, parameters, context, expectedRevision);
      const q = quantities(row), grossAmount = decimalToMinor(stringValue(row.gross_amount), { scale: 2 }), orderDiscount = decimalToMinor(stringValue(row.order_discount), { scale: 2 }), netDue = decimalToMinor(stringValue(row.net_due), { scale: 2 });
      requireDomain(grossAmount - orderDiscount === netDue, 'INVALID_DATABASE_VALUE', 'Ordinary money totals disagree');
      return { profile: 'ORDINARY_DOCUMENT_TOTALS_V1', readRevision: expectedRevision, exactTotal: exact(row.exact_total, true), totals: { ...q, grossAmount, orderDiscount, netDue } };
    });
  }
  async readTransferTotals(read: TransferScopedRead<OrdinaryTransferTotalsQuery>): Promise<OrdinaryDocumentTotals<OrdinaryTransferTotals>> {
    const parameters = this.#totalsParameters('transfers', read.parameters), expectedRevision = read.parameters.expectedRevision;
    return this.#snapshot('transfers', actorCopy(read.actor), checkedTransferReadScope(read.scope), parameters, read.signal, async (query, p, context) => {
      const row = await this.#readTotalsRow('transfers', query, p, parameters, context, expectedRevision);
      return { profile: 'ORDINARY_DOCUMENT_TOTALS_V1', readRevision: expectedRevision, exactTotal: exact(row.exact_total, true), totals: { totalQuantity: exact(row.total_quantity, true) } };
    });
  }
  #totalsParameters(kind: 'sales', input: unknown): SalesListQuery;
  #totalsParameters(kind: 'transfers', input: unknown): TransferListQuery;
  #totalsParameters(kind: Kind, input: unknown): Parameters {
    requireDomain(ownBag(input, ['filter', 'expectedRevision']) && typeof input.expectedRevision === 'string' && revisionPattern.test(input.expectedRevision), kind === 'sales' ? 'INVALID_SALES_QUERY' : 'INVALID_TRANSFER_QUERY', 'Exact ordinary totals filter and revision required');
    const pos = input.expectedRevision.startsWith(pageRevisionVersion) ? { page: Number.parseInt(input.expectedRevision.slice(pageRevisionVersion.length, pageNumberEnd), 16), pageSize: Number.parseInt(input.expectedRevision.slice(pageNumberEnd, pageSizeEnd), 16) } : { page: 1, pageSize: 20 };
    return kind === 'sales' ? parseSalesListQuery({ filter: input.filter, ...pos }) : parseTransferListQuery({ filter: input.filter, ...pos });
  }
}
type CfQuery = (sql: string, values?: unknown[]) => Promise<PgQueryResult>;
const RECENT_ACCOUNT_SQL = `/* current-form:recent-account */ WITH candidate_documents AS MATERIALIZED (SELECT h.id, h.version, h.warehouse_id, h.business_date, h.updated_at FROM naijue_erp.sales_header h WHERE h.hall_id = $1::uuid AND h.status = 'APPROVED' AND h.stock_basis = 'RUNTIME_LEDGER' AND EXISTS (SELECT 1 FROM naijue_erp.sales_settlement ss JOIN naijue_erp.payment_account a ON a.id = ss.payment_account_id JOIN naijue_erp.payment_method m ON m.id = a.payment_method_id WHERE ss.sales_id = h.id AND a.enabled AND m.enabled AND a.payment_method_id = $2::uuid AND ss.payment_method_id_snapshot = a.payment_method_id) ORDER BY h.business_date DESC NULLS LAST, h.updated_at DESC, h.id DESC LIMIT $3), bounded_documents AS MATERIALIZED (SELECT * FROM candidate_documents ORDER BY business_date DESC NULLS LAST, updated_at DESC, id DESC LIMIT $4), current_lines AS MATERIALIZED (SELECT l.id, l.sales_id, l.sku_id, l.quantity FROM naijue_erp.sales_line l JOIN bounded_documents d ON d.id = l.sales_id WHERE l.is_current ORDER BY l.sales_id, l.line_no, l.id LIMIT $5), active_effects AS MATERIALIZED (SELECT e.id, owner.sales_id, e.source_sales_line_id, e.sku_id, e.warehouse_id, e.business_date, e.source_document_version, e.quantity_delta, e.endpoint FROM naijue_erp.inventory_ledger e JOIN naijue_erp.sales_line owner ON owner.id = e.source_sales_line_id JOIN bounded_documents d ON d.id = owner.sales_id WHERE e.event_kind = 'APPROVE' AND e.reverses_entry_id IS NULL AND NOT EXISTS (SELECT 1 FROM naijue_erp.inventory_ledger reversal WHERE reversal.reverses_entry_id = e.id) ORDER BY owner.sales_id, e.id LIMIT $5), line_counts AS (SELECT sales_id, count(*) AS line_count FROM current_lines GROUP BY sales_id), effect_counts AS (SELECT e.sales_id, count(*) AS effect_count, count(DISTINCT l.id) AS distinct_line_count, count(*) FILTER (WHERE l.id IS NOT NULL AND l.quantity <> 0 AND e.sku_id = l.sku_id AND e.warehouse_id = d.warehouse_id AND e.business_date = d.business_date AND e.source_document_version = d.version AND e.quantity_delta::numeric = -l.quantity::numeric AND e.endpoint = 'SALES_WAREHOUSE') AS matching_count FROM active_effects e JOIN bounded_documents d ON d.id = e.sales_id LEFT JOIN current_lines l ON l.id = e.source_sales_line_id AND l.sales_id = e.sales_id GROUP BY e.sales_id), valid_documents AS (SELECT d.* FROM bounded_documents d JOIN line_counts l ON l.sales_id = d.id JOIN effect_counts e ON e.sales_id = d.id WHERE l.line_count > 0 AND l.line_count <= $6 AND e.effect_count = l.line_count AND e.distinct_line_count = l.line_count AND e.matching_count = l.line_count) SELECT (SELECT ss.payment_account_id FROM valid_documents d JOIN naijue_erp.sales_settlement ss ON ss.sales_id = d.id JOIN naijue_erp.payment_account a ON a.id = ss.payment_account_id JOIN naijue_erp.payment_method m ON m.id = a.payment_method_id WHERE a.enabled AND m.enabled AND a.payment_method_id = $2::uuid AND ss.payment_method_id_snapshot = a.payment_method_id ORDER BY d.business_date DESC NULLS LAST, d.updated_at DESC, d.id DESC, ss.line_no ASC LIMIT 1) AS recent_account_id, (SELECT count(*) > $4 FROM candidate_documents) AS candidate_overflow, ((SELECT count(*) > $7 FROM current_lines) OR (SELECT count(*) > $7 FROM active_effects) OR EXISTS (SELECT 1 FROM line_counts WHERE line_count > $6)) AS proof_overflow`;
async function readCurrentRecentAccfCount(query: CfQuery, hallId: EntityId<"hall">, paymentMethodId: EntityId<"paymentMethod">): Promise<EntityId<"paymentAccount"> | null> {
  const rows = (await query(RECENT_ACCOUNT_SQL, [hallId, paymentMethodId, 51, 50, 100001, 2000, 100000])).rows;
  requireDomain(rows.length === 1, "CURRENT_ACCOUNT_RECOMMENDATION_UNAVAILABLE", "Current recommendation proof did not return one bounded result");
  const row = rows[0]!, recent = row.recent_account_id === null ? null : id("paymentAccount", row.recent_account_id);
  requireDomain(!booleanValue(row.proof_overflow) && !(booleanValue(row.candidate_overflow) && recent === null), "CURRENT_ACCOUNT_RECOMMENDATION_UNAVAILABLE", "The bounded runtime recommendation proof is incomplete, not an empty recommendation");
  return recent;
}
function denied(): never { throw new DomainError("FORBIDDEN", "Current form is not available to this account"); }
const text = (value: unknown): string => { requireDomain(typeof value === "string" && value.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(value), "INVALID_DATABASE_VALUE", "Expected full native reference text"); return value; };
const nullableText = (v: unknown): string | null => v === null ? null : text(v);
const price = (v: unknown): string | null => { requireDomain(v === null || (typeof v === "string" && /^(?:0|[1-9]\d{0,15})\.\d{2}$/.test(v)), "INVALID_DATABASE_VALUE", "Expected nullable decimal(18,2) price"); return v; };
const product = (row: Record<string, unknown>): CurrentFormProduct => { requireDomain(row.enabled === true, "INVALID_DATABASE_VALUE", "Ineligible current product"); return { id: id("product", row.id), code: text(row.product_code), name: text(row.name), retailPrice: price(row.retail_price), minimumPriceAvailability: "UNAVAILABLE", sizeGroupId: id("sizeGroup", row.size_group_id), category: { id: id("category", row.category_id), label: nullableText(row.category_name) } }; };
const cfCount = (rows: readonly Record<string, unknown>[]): bigint => { requireDomain(rows.length === 1 && typeof rows[0]!.total === "string" && /^(?:0|[1-9]\d*)$/.test(rows[0]!.total), "INVALID_DATABASE_VALUE", "Expected exact native count"); return BigInt(rows[0]!.total); };
const hallPredicate = (col: string, grant: CurrentFormReadGrant, values: unknown[]): string => grant.kind === "all" ? "TRUE" : (values.push([...grant.hallIds]), `${col} = ANY($${values.length}::uuid[])`);
const SKU_JOINS = `FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id = s.product_id JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id JOIN naijue_erp.size sz ON sz.id = s.size_id JOIN naijue_erp.size_group_member m ON m.size_group_id = p.size_group_id AND m.size_id = s.size_id`;
const PRODUCT_RETAINED27 = `p.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM naijue_erp.product_category pc_retained WHERE pc_retained.id=p.category_id AND pc_retained.deleted_at IS NOT NULL)`;
const SKU_ELIGIBLE = `s.enabled AND p.enabled AND c.enabled AND f.enabled AND ${PRODUCT_RETAINED27} AND c.deleted_at IS NULL AND f.deleted_at IS NULL`;
const SKU_COLUMNS = `s.id, s.sku_code, s.product_id, p.product_code, p.name AS product_name, s.color_id, c.name AS color_name, s.fit_id, f.name AS fit_name, s.size_id, sz.name AS size_name, p.size_group_id, m.size_id AS member_size_id, s.enabled AS sku_enabled, p.enabled AS product_enabled, c.enabled AS color_enabled, f.enabled AS fit_enabled`;
const SKU_ORDER = `p.product_code COLLATE "C", p.id, c.code COLLATE "C", c.id, f.code COLLATE "C", f.id, m.display_order, s.size_id, s.id`;
function sku(row: Record<string, unknown>): CurrentFormSku {
  const sizeId = id("size", row.size_id);
  requireDomain(row.sku_enabled === true && row.product_enabled === true && row.color_enabled === true && row.fit_enabled === true && row.member_size_id === sizeId, "INVALID_DATABASE_VALUE", "Ineligible native SKU");
  return { id: id("sku", row.id), skuCode: text(row.sku_code), productId: id("product", row.product_id), productCode: text(row.product_code), productName: text(row.product_name), colorId: id("color", row.color_id), colorName: text(row.color_name), fitId: id("fit", row.fit_id), fitName: text(row.fit_name), sizeId, sizeName: text(row.size_name), sizeGroupId: id("sizeGroup", row.size_group_id), barcodeAvailability: "UNAVAILABLE" };
}

export class PostgresCurrentFormReader implements CurrentFormReader {
  private readonly pool: PgPool; private readonly authorize: CurrentFormAuthorization["authorize"];
  private readonly recommendationTimeoutMillis: number; private readonly runtime27Ordinary: OrdinaryDocumentRuntime27Capability | undefined;
  constructor(pool: PgPool, authorization: CurrentFormAuthorization, options?: { readonly recommendationTimeoutMillis?: number; readonly runtime27Ordinary?: OrdinaryDocumentRuntime27Capability }) {
    if (typeof pool?.connect !== "function" || typeof authorization?.authorize !== "function") throw new TypeError("Current forms require pool and authorization");
    const timeout = options?.recommendationTimeoutMillis ?? 250;
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 1000) throw new TypeError("Recommendation timeout must be 1..1000ms");
    this.runtime27Ordinary = options?.runtime27Ordinary ? checkedOrdinaryDocumentListOptions({ profile: "source-confirmed-unified-native-v1", runtime27: options.runtime27Ordinary }).runtime27 : undefined;
    this.pool = pool; this.authorize = authorization.authorize.bind(authorization); this.recommendationTimeoutMillis = timeout;
  }
  private async identity(query: CfQuery, actor: ActorContext): Promise<CurrentFormIdentity> {
    const rows = (await query(`/* current-form:identity */ SELECT a.id AS account_id, a.staff_id, a.login_enabled, s.role, s.employment_status, s.hall_id, h.id AS native_hall_id, h.enabled AS hall_enabled FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id = a.staff_id LEFT JOIN naijue_erp.hall h ON h.id = s.hall_id WHERE a.id = $1::uuid LIMIT 2`, [actor.accountId])).rows;
    if (rows.length !== 1) denied(); const row = rows[0]!;
    if (row.account_id !== actor.accountId || row.login_enabled !== true || row.employment_status !== "在职" || (row.role !== "ADMIN" && row.role !== "WAREHOUSE" && row.role !== "SALESPERSON")) denied();
    const hallId = row.hall_id === null ? null : id("hall", row.hall_id);
    if (hallId !== actor.hallId || (row.role === "SALESPERSON" && hallId === null) || (hallId === null && (row.native_hall_id !== null || row.hall_enabled !== null)) || (hallId !== null && (row.native_hall_id !== hallId || row.hall_enabled !== true))) denied();
    return { accountId: id("account", row.account_id), staffId: id("staff", row.staff_id), role: row.role as CurrentFormIdentity["role"], hallId };
  }
  private snapshot<T>(actor: ActorContext, intent: CurrentFormIntent, signal: AbortSignal, work: (query: CfQuery, identity: CurrentFormIdentity, grant: CurrentFormReadGrant) => Promise<T>): Promise<T> {
    const trusted = checkedCurrentFormActor(actor);
    const needsOrdinary = intent.kind === "products" || intent.kind === "saved-edit-sku-batch" || intent.kind === "product-skus" || intent.kind === "sku-batch" || intent.kind === "barcode";
    return runRepeatableReadSnapshot(this.pool, { assertActive: () => activeCurrentFormRead(signal), label: "Current form", checkAfterQuery: true, checkAfterBegin: true, ...(needsOrdinary && this.runtime27Ordinary ? { beforeWork: client => this.runtime27Ordinary!.assertReady(client, "ORDINARY_DOCUMENT_READ") } : {}) }, async query => {
      const identity = await this.identity(query, trusted), grant = checkedCurrentFormGrant(await this.authorize({ actor: trusted, identity }, intent, signal));
      activeCurrentFormRead(signal); return work(query, identity, grant);
    });
  }
  private async salesHall(query: CfQuery, identity: CurrentFormIdentity, grant: CurrentFormReadGrant, hallId: EntityId<"hall">): Promise<void> {
    if ((identity.role === "SALESPERSON" && identity.hallId !== hallId) || (grant.kind === "halls" && !grant.hallIds.includes(hallId))) denied();
    const rows = (await query("/* current-form:sales-hall */ SELECT id, enabled FROM naijue_erp.hall WHERE id = $1::uuid LIMIT 2", [hallId])).rows;
    if (rows.length !== 1 || rows[0]!.id !== hallId || rows[0]!.enabled !== true) denied();
  }
  private async formContext(query: CfQuery, identity: CurrentFormIdentity, grant: CurrentFormReadGrant, context: CurrentFormLineContext): Promise<void> {
    if (context.kind === "SALES") await this.salesHall(query, identity, grant, context.hallId);
    else if (context.kind === "SALES_DRAFT" && (identity.role === "SALESPERSON" || grant.kind === "halls")) { const hid = identity.hallId; if (hid === null) denied(); await this.salesHall(query, identity, grant, hid); }
  }
  private async page<T extends { readonly id: string }>(query: CfQuery, parameters: { readonly page: number; readonly pageSize: 20 }, from: string, where: string, columns: string, order: string, values: unknown[], decode: (row: Record<string, unknown>) => T, orderValues: unknown[] = []): Promise<CurrentFormPage<T>> {
    const total = cfCount((await query(`/* current-form:count */ SELECT count(*)::text AS total ${from} WHERE ${where}`, values)).rows);
    const pageValues = [...values, ...orderValues, 20, (parameters.page - 1) * 20];
    const rows = (await query(`/* current-form:page */ SELECT ${columns} ${from} WHERE ${where} ORDER BY ${order} LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`, pageValues)).rows;
    return this.decodedPage(parameters, total, rows, decode);
  }
  private decodedPage<T extends { readonly id: string }>(parameters: { readonly page: number; readonly pageSize: 20 }, total: bigint, rows: readonly Record<string, unknown>[], decode: (row: Record<string, unknown>) => T): CurrentFormPage<T> {
    const remaining = total > BigInt((parameters.page - 1) * 20) ? total - BigInt((parameters.page - 1) * 20) : 0n;
    requireDomain(rows.length === Number(remaining > 20n ? 20n : remaining), "INVALID_DATABASE_VALUE", "Current form page/count mismatch");
    const items = rows.map(decode); requireDomain(new Set(items.map(r => r.id)).size === items.length, "INVALID_DATABASE_VALUE", "Repeated native candidate identity");
    return { page: parameters.page, pageSize: 20, exactTotal: total, items };
  }
  private async paymentAccounts(query: CfQuery, parameters: Extract<CurrentSalesReferenceQuery, { kind: "paymentAccount" }>, signal: AbortSignal, from: string, where: string, columns: string, values: unknown[], decode: (row: Record<string, unknown>) => CurrentSalesReferenceItem): Promise<CurrentFormPage<CurrentSalesReferenceItem>> {
    const total = cfCount((await query(`/* current-form:count */ SELECT count(*)::text AS total ${from} WHERE ${where}`, values)).rows);
    const offset = (parameters.page - 1) * 20; let rows: Record<string, unknown>[], recommendationAvailability: "AVAILABLE" | "UNAVAILABLE";
    await query("SAVEPOINT current_account_recommendation");
    try {
      const settings = (await query("/* current-form:recommendation-timeout */ SELECT current_setting('statement_timeout') AS statement_timeout")).rows;
      const original = settings[0]?.statement_timeout, match = typeof original === "string" ? /^(0|[1-9]\d*)(us|ms|s|min|h|d)?$/.exec(original) : null;
      requireDomain(match, "CURRENT_ACCOUNT_RECOMMENDATION_UNAVAILABLE", "Original timeout unavailable");
      const units: Record<string, bigint> = { us: 1n, ms: 1000n, s: 1000000n, min: 60000000n, h: 3600000000n, d: 86400000000n };
      const origMicros = BigInt(match[1]!) * units[match[2] ?? "ms"]!;
      await query("SELECT set_config('statement_timeout', $1::text, true)", [origMicros > 0n && origMicros < BigInt(this.recommendationTimeoutMillis) * 1000n ? original : `${this.recommendationTimeoutMillis}ms`]);
      const recent = await readCurrentRecentAccfCount(query, parameters.hallId, parameters.paymentMethodId);
      rows = (await query(`/* current-form:page */ SELECT ${columns}, (EXISTS (SELECT 1 FROM naijue_erp.payment_account_hall ph WHERE ph.payment_account_id = r.id AND ph.hall_id = $3::uuid) OR r.id = $4::uuid) IS TRUE AS is_recommended ${from} WHERE ${where} ORDER BY is_recommended DESC, r.id LIMIT $5 OFFSET $6`, [...values, parameters.hallId, recent, 20, offset])).rows;
      for (const row of rows) booleanValue(row.is_recommended);
      await query("SELECT set_config('statement_timeout', $1::text, true)", [original]);
      await query("RELEASE SAVEPOINT current_account_recommendation"); recommendationAvailability = "AVAILABLE";
    } catch (error) {
      if (signal.aborted) throw error;
      await query("ROLLBACK TO SAVEPOINT current_account_recommendation"); await query("RELEASE SAVEPOINT current_account_recommendation");
      rows = (await query(`/* current-form:eligible-account-fallback */ SELECT ${columns} ${from} WHERE ${where} ORDER BY r.id LIMIT $3 OFFSET $4`, [...values, 20, offset])).rows;
      recommendationAvailability = "UNAVAILABLE";
    }
    return { ...this.decodedPage(parameters, total, rows, row => { const item = decode(row); return recommendationAvailability === "AVAILABLE" ? { ...item, isRecommended: booleanValue(row.is_recommended) } : item; }), recommendationAvailability };
  }
  readSalesReferences(actor: ActorContext, input: CurrentSalesReferenceQuery, signal: AbortSignal, mode?: "AUTHENTICATED_SELF"): Promise<CurrentFormPage<CurrentSalesReferenceItem>> {
    const parameters = parseCurrentSalesReferenceQuery(input), self = mode === "AUTHENTICATED_SELF";
    requireDomain(!self || (parameters.kind === "salesperson" && parameters.hallId === null && parameters.search === "" && parameters.page === 1), "INVALID_CURRENT_FORM_QUERY", "Invalid self salesperson query");
    return this.snapshot(actor, { kind: "sales-references", parameters }, signal, async (query, identity, grant) => {
      if (parameters.hallId !== null) await this.salesHall(query, identity, grant, parameters.hallId);
      const values: unknown[] = [parameters.search], match = (c: string) => `strpos(lower(${c}), lower($1::text)) > 0`;
      let from: string, where: string, columns: string, order = `r.name COLLATE "C", r.id`; const orderValues: unknown[] = [];
      switch (parameters.kind) {
        case "hall": {
          from = "FROM naijue_erp.hall r"; const scope = hallPredicate("r.id", grant, values);
          const native = identity.role === "SALESPERSON" ? (values.push(identity.hallId), `r.id = $${values.length}::uuid`) : "TRUE";
          where = `r.enabled AND ${scope} AND ${native} AND ${match("r.name")}`;
          columns = `r.id, r.name, NULL::text AS code, r.id AS hall_id, r.name AS hall_name, NULL::uuid AS payment_method_id, NULL::text AS payment_method_name`; break;
        }
        case "customer":
          values.push(parameters.hallId); from = "FROM naijue_erp.customer r JOIN naijue_erp.hall selected_hall ON selected_hall.id=$2::uuid AND selected_hall.enabled"; order = `is_recommended DESC, ${order}`;
          where = `r.enabled AND (${match("r.name")} OR ${match("r.code")})`;
          columns = `r.id, r.name, r.code, NULL::uuid AS hall_id, NULL::text AS hall_name, NULL::uuid AS payment_method_id, NULL::text AS payment_method_name, COALESCE(r.id=selected_hall.default_customer_id,FALSE) AS is_recommended`; break;
        case "salesperson":
          from = "FROM naijue_erp.staff r LEFT JOIN naijue_erp.hall h ON h.id = r.hall_id"; where = `r.employment_status = '在职' AND ${match("r.name")}`;
          orderValues.push(identity.staffId); order = `(r.id = $${values.length + 1}::uuid) DESC, ${order}`;
          columns = `r.id, r.name, NULL::text AS code, r.hall_id, h.name AS hall_name, NULL::uuid AS payment_method_id, NULL::text AS payment_method_name`; break;
        case "warehouse":
          from = "FROM naijue_erp.warehouse r JOIN naijue_erp.hall h ON h.id = r.hall_id"; values.push(parameters.hallId); order = `is_recommended DESC, ${order}`;
          where = `r.enabled AND h.enabled AND r.hall_id = $${values.length}::uuid AND ${match("r.name")}`;
          columns = `r.id, r.name, NULL::text AS code, r.hall_id, h.name AS hall_name, NULL::uuid AS payment_method_id, NULL::text AS payment_method_name, COALESCE(r.id=h.default_sales_warehouse_id,FALSE) AS is_recommended`; break;
        case "paymentMethod":
          from = "FROM naijue_erp.payment_method r"; where = `r.enabled AND EXISTS (SELECT 1 FROM naijue_erp.payment_account a WHERE a.payment_method_id = r.id AND a.enabled) AND ${match("r.name")}`; order = "r.id";
          columns = `r.id, r.name, r.enabled AS method_enabled, NULL::text AS code, NULL::uuid AS hall_id, NULL::text AS hall_name, NULL::uuid AS payment_method_id, NULL::text AS payment_method_name`; break;
        case "paymentAccount":
          from = "FROM naijue_erp.payment_account r JOIN naijue_erp.payment_method pm ON pm.id = r.payment_method_id"; values.push(parameters.paymentMethodId); order = "r.id";
          where = `r.enabled AND pm.enabled AND r.payment_method_id = $${values.length}::uuid AND (${match("r.name")} OR ${match("pm.name")})`;
          columns = `r.id, r.name, NULL::text AS code, NULL::uuid AS hall_id, NULL::text AS hall_name, pm.id AS payment_method_id, pm.name AS payment_method_name`; break;
      }
      const decode = (row: Record<string, unknown>): CurrentSalesReferenceItem => {
        const kind = ({ hall: "hall", customer: "customer", salesperson: "staff", warehouse: "warehouse", paymentMethod: "paymentMethod", paymentAccount: "paymentAccount" } as const)[parameters.kind];
        const hallId = row.hall_id === null ? null : id("hall", row.hall_id), hallName = nullableText(row.hall_name), nativeId = id(kind, row.id);
        const paymentMethodId = row.payment_method_id === null ? null : id("paymentMethod", row.payment_method_id), paymentMethodName = nullableText(row.payment_method_name);
        return { id: nativeId, name: text(row.name), code: nullableText(row.code), hallId, hallName, paymentMethodId, paymentMethodName, ...((parameters.kind === "customer" || parameters.kind === "warehouse") ? { isRecommended: booleanValue(row.is_recommended) } : {}) };
      };
      if (self) {
        const rows = (await query(`/* current-form:self-salesperson */ SELECT ${columns} ${from} WHERE r.id = $1::uuid AND r.employment_status = '在职' LIMIT 2`, [identity.staffId])).rows;
        requireDomain(rows.length <= 1 && (rows.length === 0 || rows[0]!.id === identity.staffId), "INVALID_DATABASE_VALUE", "Invalid self salesperson row");
        return this.decodedPage(parameters, BigInt(rows.length), rows, decode);
      }
      if (parameters.kind === "paymentAccount") return this.paymentAccounts(query, parameters, signal, from, where, columns, values, decode);
      const result = await this.page(query, parameters, from, where, columns, order, values, decode, orderValues);
      return (parameters.kind === "customer" || parameters.kind === "warehouse") ? { ...result, recommendationAvailability: "AVAILABLE" as const } : result;
    });
  }
  readTransferWarehouses(actor: ActorContext, input: CurrentTransferWarehouseQuery, signal: AbortSignal): Promise<CurrentFormPage<CurrentTransferWarehouse>> {
    const parameters = parseCurrentTransferWarehouseQuery(input);
    return this.snapshot(actor, { kind: "transfer-warehouses", parameters }, signal, async (query, _identity, grant) => {
      const values: unknown[] = [parameters.search], scope = hallPredicate("w.hall_id", grant, values);
      const nonzero = "EXISTS (SELECT 1 FROM naijue_erp.inventory_balance b WHERE b.warehouse_id = w.id AND b.quantity <> 0)";
      return this.page(query, parameters, "FROM naijue_erp.warehouse w JOIN naijue_erp.hall h ON h.id = w.hall_id",
        `${scope} AND w.enabled AND (strpos(lower(w.name), lower($1::text)) > 0 OR strpos(lower(h.name), lower($1::text)) > 0)`,
        `w.id, w.name, w.hall_id, h.name AS hall_name, w.enabled, h.enabled AS hall_enabled, ${nonzero} AS has_nonzero_inventory`, `w.name COLLATE "C", w.id`, values, row => {
          const enabled = booleanValue(row.enabled); requireDomain(enabled, "INVALID_DATABASE_VALUE", "Ineligible native transfer warehouse");
          return { id: id("warehouse", row.id), name: text(row.name), hallId: id("hall", row.hall_id), hallName: text(row.hall_name), enabled, hallEnabled: booleanValue(row.hall_enabled), hasNonzeroInventory: booleanValue(row.has_nonzero_inventory) };
        });
    });
  }
  readProducts(actor: ActorContext, input: CurrentFormProductQuery, signal: AbortSignal): Promise<CurrentFormPage<CurrentFormProduct>> {
    const parameters = parseCurrentFormProductQuery(input);
    return this.snapshot(actor, { kind: "products", parameters }, signal, async (query, identity, grant) => {
      await this.formContext(query, identity, grant, parameters.context);
      const codes = parameters.search.length < 6 ? "" : ` OR strpos(lower(p.system_item_code), lower($1::text)) > 0 OR EXISTS (
        SELECT 1 FROM naijue_erp.sku s JOIN naijue_erp.color sc ON sc.id=s.color_id JOIN naijue_erp.fit sf ON sf.id=s.fit_id JOIN naijue_erp.size sz ON sz.id=s.size_id JOIN naijue_erp.size_group_member sm ON sm.size_group_id=p.size_group_id AND sm.size_id=s.size_id
        WHERE s.product_id=p.id AND s.enabled AND sc.enabled AND sf.enabled AND sc.deleted_at IS NULL AND sf.deleted_at IS NULL
          AND (strpos(lower(s.sku_code), lower($1::text)) > 0 OR EXISTS (SELECT 1 FROM naijue_erp.sku_barcode b WHERE b.sku_id=s.id AND b.enabled AND b.barcode_kind IN ('MAIN','CONFIRMED_OLD') AND strpos(lower(b.barcode), lower($1::text)) > 0)))`;
      return this.page(query, parameters, "FROM naijue_erp.product p LEFT JOIN naijue_erp.product_category pc ON pc.id=p.category_id", `p.enabled AND ${PRODUCT_RETAINED27} AND (strpos(lower(p.product_code), lower($1::text)) > 0 OR strpos(lower(p.name), lower($1::text)) > 0${codes})`,
        "p.id, p.product_code, p.name, p.retail_price::text, p.enabled, p.size_group_id, p.category_id, pc.name AS category_name", `p.product_code COLLATE "C", p.id`, [parameters.search], product);
    });
  }
  readProductSkus(actor: ActorContext, input: CurrentFormProductSkuQuery, signal: AbortSignal, includeStandardFit = false): Promise<CurrentFormPage<CurrentFormSku>> {
    const parameters = parseCurrentFormProductSkuQuery(input);
    return this.snapshot(actor, { kind: "product-skus", parameters }, signal, async (query, identity, grant) => {
      await this.formContext(query, identity, grant, parameters.context);
      return this.page(query, parameters, SKU_JOINS, `${SKU_ELIGIBLE} AND s.product_id = $1::uuid`, includeStandardFit ? SKU_COLUMNS + ", (f.code = '5') IS TRUE AS standard_fit" : SKU_COLUMNS, SKU_ORDER, [parameters.productId], row => {
        const result = sku(row); requireDomain(result.productId === parameters.productId, "INVALID_DATABASE_VALUE", "SKU does not match target product");
        return includeStandardFit ? { ...result, standardFit: row.standard_fit === true } : result;
      });
    });
  }
  readSkuBatch(actor: ActorContext, input: CurrentFormSkuBatchQuery, signal: AbortSignal): Promise<readonly CurrentFormSku[]> {
    const parameters = parseCurrentFormSkuBatchQuery(input);
    return this.snapshot(actor, { kind: "sku-batch", parameters }, signal, async (query, identity, grant) => { await this.formContext(query, identity, grant, parameters.context); return this.skuBatchFacts(query, parameters); });
  }
  private async skuBatchFacts(query: CfQuery, parameters: CurrentFormSkuBatchQuery): Promise<readonly CurrentFormSku[]> {
    const rows = (await query(`/* current-form:sku-batch */ SELECT ${SKU_COLUMNS} ${SKU_JOINS} WHERE ${SKU_ELIGIBLE} AND s.id = ANY($1::uuid[]) ORDER BY s.id LIMIT $2`, [[...parameters.skuIds].sort(), parameters.skuIds.length + 1])).rows;
    requireDomain(rows.length === parameters.skuIds.length, "SKU_UNAVAILABLE", "Requested current SKU facts are unavailable");
    const byId = new Map(rows.map(sku).map(r => [r.id, r]));
    return parameters.skuIds.map(sid => byId.get(sid)!);
  }
  readSavedEditSkuBatch(actor: ActorContext, input: CurrentFormSkuBatchQuery, signal: AbortSignal): Promise<CurrentFormSavedEditSkuBatch> {
    const parameters = parseCurrentFormSkuBatchQuery(input);
    return this.snapshot(actor, { kind: "saved-edit-sku-batch", parameters }, signal, async (query, identity, grant) => {
      await this.formContext(query, identity, grant, parameters.context);
      const skus = await this.skuBatchFacts(query, parameters), productIds = [...new Set(skus.map(r => r.productId))];
      const rows = (await query(`/* current-form:saved-edit-products */ SELECT p.id, p.product_code, p.name, p.retail_price::text, p.enabled, p.size_group_id, p.category_id, pc.name AS category_name FROM naijue_erp.product p LEFT JOIN naijue_erp.product_category pc ON pc.id=p.category_id WHERE p.id = ANY($1::uuid[]) AND p.enabled AND ${PRODUCT_RETAINED27} ORDER BY p.id LIMIT $2`, [[...productIds].sort(), productIds.length + 1])).rows;
      const admitted = new Map(rows.map(product).map(item => [item.id, item]));
      const products: CurrentFormSavedEditProduct[] = productIds.map(productId => { const item = admitted.get(productId); return item ? { productId, state: "ELIGIBLE", sizeGroupId: item.sizeGroupId! } : { productId, state: "UNAVAILABLE" }; });
      return { version: 1, skus, products };
    });
  }
  readBarcode(actor: ActorContext, input: CurrentFormBarcodeQuery, signal: AbortSignal): Promise<CurrentFormBarcodeResult> {
    const parameters = parseCurrentFormBarcodeQuery(input);
    return this.snapshot(actor, { kind: "barcode", parameters }, signal, async (query, identity, grant) => {
      const context = parameters.context;
      if (context.kind === "SALES_DRAFT") await this.formContext(query, identity, grant, context);
      if (context.kind === "SALES" || context.kind === "TRANSFER") {
        if (context.kind === "SALES") await this.salesHall(query, identity, grant, context.hallId);
        const warehouseIds = context.kind === "SALES" ? [context.warehouseId] : [context.fromWarehouseId, context.toWarehouseId];
        const warehouses = (await query(`/* current-form:barcode-warehouses */ SELECT w.id,w.hall_id,w.enabled,h.id native_hall_id,EXISTS(SELECT 1 FROM naijue_erp.inventory_balance b WHERE b.warehouse_id=w.id AND b.quantity<>0) has_nonzero_inventory FROM naijue_erp.warehouse w JOIN naijue_erp.hall h ON h.id=w.hall_id WHERE w.id=ANY($1::uuid[]) ORDER BY w.id LIMIT 3`, [warehouseIds])).rows;
        if (warehouses.length !== warehouseIds.length) denied();
        for (const w of warehouses) {
          const wid = id("warehouse", w.id), hid = id("hall", w.hall_id), enabled = booleanValue(w.enabled), nonzero = booleanValue(w.has_nonzero_inventory);
          if ((grant.kind === "halls" && !grant.hallIds.includes(hid)) || (context.kind === "SALES" ? hid !== context.hallId || !enabled : wid === context.fromWarehouseId ? !enabled && !nonzero : !enabled)) denied();
        }
      }
      const rows = (await query(`/* current-form:barcode */ SELECT b.id binding_id,b.barcode,b.barcode_kind,b.enabled binding_enabled,${SKU_COLUMNS}, (p.deleted_at IS NULL AND c.deleted_at IS NULL AND f.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM naijue_erp.product_category pc WHERE pc.id=p.category_id AND pc.deleted_at IS NOT NULL)) references_retained ${SKU_JOINS.replace("JOIN naijue_erp.size_group_member", "LEFT JOIN naijue_erp.size_group_member")} JOIN naijue_erp.sku_barcode b ON b.sku_id=s.id WHERE b.barcode COLLATE "C"=$1::text COLLATE "C" LIMIT 2`, [parameters.barcode])).rows;
      requireDomain(rows.length <= 1, "INVALID_DATABASE_VALUE", "Exact native barcode resolves multiple identities");
      const empty = (state: "NOT_FOUND" | "UNAVAILABLE"): CurrentFormBarcodeResult => ({ state, barcode: parameters.barcode, binding: null, sku: null });
      if (rows.length === 0) return empty("NOT_FOUND"); const row = rows[0]!;
      requireDomain(row.barcode === parameters.barcode && (row.barcode_kind === "MAIN" || row.barcode_kind === "CONFIRMED_OLD"), "INVALID_DATABASE_VALUE", "Exact retained barcode identity changed");
      if (!booleanValue(row.binding_enabled) || !booleanValue(row.sku_enabled) || !booleanValue(row.product_enabled) || !booleanValue(row.color_enabled) || !booleanValue(row.fit_enabled) || !booleanValue(row.references_retained) || row.member_size_id !== row.size_id) return empty("UNAVAILABLE");
      return { state: "FOUND", barcode: parameters.barcode, binding: { id: id("barcode", row.binding_id), kind: row.barcode_kind }, sku: sku(row) };
    });
  }
}
