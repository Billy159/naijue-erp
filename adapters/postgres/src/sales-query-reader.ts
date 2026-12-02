import {HISTORICAL_SALES_HALL_PROJECTION_SQL,decodeHistoricalSalesHallProjection,decodeLegacySalesHallProjection} from './sales-historical-hall-projection.ts';
import { historicalSaleOriginProjection } from '../../../packages/application/src/sales-retained-approval.ts';
import { readSalesRetainedApprovalEvidence } from './sales-retained-approval-reader.ts';
import type { PublishedDocumentAnchorProfile } from './published-document-inventory-anchor-reader.ts';
import { addOrdinaryDetailScopeOn, checkedOrdinaryDocumentListOptions, type OrdinaryDocumentListOptions, type NativeOrdinaryDocumentListOptions } from './ordinary-document-list-reader.ts';
import { authorizedEffectiveDocumentIdentity, assertEffectiveDocumentPage, nullableEffectiveDocumentQuantity as normalNullableQuantity, nullableEffectiveDocumentMoney as normalNullableMoney } from '../../../packages/application/src/authorized-effective-documents.ts';
import { sourceConfirmedReadIdentityOn } from "./source-confirmed-read-authorization.ts";
import { checkedNativeRuntime26Capability, type NativeRuntime26Capability } from "../../../packages/application/src/native-import-schema-contract.ts";
import type { DocumentCategorySummary, DocumentProductSummary, DocumentHistoryCoverage, SalesUnifiedListPage, SalesUnifiedSummary } from "../../../packages/application/src/sales-query-ports.ts";
import type { TransferListQuery, TransferScopedRead } from "../../../packages/application/src/transfer-query-ports.ts";
import type { Pool } from "pg";
import type { SalesDocument, SalesHeaderRow, SalesLineRow, SalesSettlementRow } from "../../../packages/domain/src/documents.ts";
import type { EntityId, EntityKind } from "../../../packages/domain/src/values.ts";
import { businessDate, decimalToMinor, entityId } from "../../../packages/domain/src/values.ts";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import type { SalesDetail, SalesDetailQuery, SalesFilterReferencePage, SalesFilterReferenceQuery, SalesHistoryPage, SalesHistoryQuery, SalesListPage, SalesListQuery, SalesReadScope, SalesScopedRead, SalesSettlementStatistics, SalesSummary, SalesSummaryQuantities, TrustedSalesSnapshotReader } from "../../../packages/application/src/sales-query-ports.ts";
import { activeSalesRead, checkedSalesReadScope, parseSalesDetailQuery, parseSalesHistoryQuery, parseSalesListQuery } from "../../../packages/application/src/sales-query-validation.ts";
import { parseSalesFilterReferenceQuery } from "../../../packages/application/src/sales-reference-query-validation.ts";
import { booleanValue, integerValue, moneyFromSql, nullableString, quantityFromSql, stringValue, versionFromSql } from "./codec.ts";

export interface PgSalesQueryResult { readonly rows: Record<string, unknown>[]; readonly rowCount: number | null }
export interface PgSalesQueryClient {
  query(text: string, values?: unknown[]): Promise<PgSalesQueryResult>;
  release(error?: Error | boolean): void;
}
export interface PgSalesQueryPool { connect(): Promise<PgSalesQueryClient> }
type PgPoolCompatibility = Pool extends PgSalesQueryPool ? true : never;
const pgPoolCompatibility: PgPoolCompatibility = true;
void pgPoolCompatibility;
/** Technical response bound, not a business maximum; oversized native detail fails, never truncates. */
export const SALES_DETAIL_MAX_CURRENT_LINES = 2000;
export const SALES_DETAIL_MAX_SETTLEMENTS = 2000;
const id = <K extends EntityKind>(kind: K, value: unknown): EntityId<K> => entityId(kind, stringValue(value));
const nullableId = <K extends EntityKind>(kind: K, value: unknown): EntityId<K> | null => value === null ? null : id(kind, value);
function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  requireDomain(typeof value === "string" && choices.includes(value as T), "INVALID_DATABASE_VALUE", "Unexpected persisted sales enum"); return value as T;
}
function count(value: unknown): bigint {
  requireDomain(typeof value === "string" && /^(0|[1-9]\d*)$/.test(value), "INVALID_DATABASE_VALUE", "An exact nonnegative SQL count is required"); return BigInt(value);
}
function summaryQuantities(row: Record<string, unknown>): SalesSummaryQuantities {
  if (row.quantity === null || row.incoming_quantity === null || row.outgoing_quantity === null) {
    requireDomain(row.quantity === null && row.incoming_quantity === null && row.outgoing_quantity === null, "INVALID_DATABASE_VALUE", "Unknown gift classification must preserve all non-gift quantity unknowns");
    return { quantity: null, incomingQuantity: null, outgoingQuantity: null };
  }
  requireDomain(typeof row.quantity === "string" && /^(0|[1-9]\d*|-[1-9]\d*)$/.test(row.quantity), "INVALID_DATABASE_VALUE", "An exact signed SQL quantity sum is required");
  const quantity = BigInt(row.quantity); const incomingQuantity = count(row.incoming_quantity); const outgoingQuantity = count(row.outgoing_quantity);
  requireDomain(quantity === outgoingQuantity - incomingQuantity, "INVALID_DATABASE_VALUE", "Sales quantity totals disagree");
  return { quantity, incomingQuantity, outgoingQuantity };
}
/** Aggregates may exceed one decimal(18,2) row. Preserve arbitrary-precision numeric sums, without row caps. */
function aggregateMoney(value: unknown) { return decimalToMinor(stringValue(value), { scale: 2 }); }
const stamp = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const SUMMARY_COLUMNS = `h.id, h.number, h.business_type, to_char(h.business_date, 'YYYY-MM-DD') AS business_date,
  h.hall_id, h.customer_id, h.salesperson_id, h.warehouse_id, h.status, h.version,
  h.responsible_staff_id, responsible.name AS responsible_name, creator.name AS created_by_name, h.gross_amount::text, h.order_discount::text, h.net_due::text, ${stamp("h.updated_at")} AS updated_at`;
const HEADER_COLUMNS = `${SUMMARY_COLUMNS}, h.note, h.created_by_account_id, h.created_hall_id,
  ${stamp("h.created_at")} AS created_at,
  h.approved_by_account_id, ${stamp("h.approved_at")} AS approved_at, h.stock_basis,
  to_jsonb(h) ? 'created_by_staff_id' AS unified_staff_columns,
  to_jsonb(h)->>'created_by_staff_id' AS created_by_staff_id, to_jsonb(h)->>'approved_by_staff_id' AS approved_by_staff_id`;
function decodeSummary(row: Record<string, unknown>, quantities: SalesSummaryQuantities): SalesSummary {
  return { id: id("sales", row.id), number: stringValue(row.number), businessType: choice(row.business_type, ["SALE", "RETURN", "EXCHANGE"]),
    businessDate: businessDate(stringValue(row.business_date)), hallId: nullableId("hall", row.hall_id), customerId: id("customer", row.customer_id),
    salespersonId: nullableId("staff", row.salesperson_id), warehouseId: id("warehouse", row.warehouse_id),
    status: choice(row.status, ["DRAFT", "APPROVED", "VOID"]), version: versionFromSql(row.version),
    grossAmount: moneyFromSql(row.gross_amount), orderDiscount: moneyFromSql(row.order_discount), netDue: moneyFromSql(row.net_due), updatedAt: nullableString(row.updated_at), ...quantities, responsibleStaffId: nullableId("staff", row.responsible_staff_id), responsibleName: nullableString(row.responsible_name), createdByName: nullableString(row.created_by_name),
    hallName: nullableString(row.hall_name), warehouseName: stringValue(row.warehouse_name), customerName: stringValue(row.customer_name), salespersonName: nullableString(row.salesperson_name) };
}
function decodeHeader(row: Record<string, unknown>): SalesHeaderRow {
  return { id: id("sales", row.id), number: stringValue(row.number), businessType: choice(row.business_type, ["SALE", "RETURN", "EXCHANGE"]),
    businessDate: businessDate(stringValue(row.business_date)), hallId: nullableId("hall", row.hall_id), customerId: id("customer", row.customer_id),
    salespersonId: nullableId("staff", row.salesperson_id), warehouseId: id("warehouse", row.warehouse_id), status: choice(row.status, ["DRAFT", "APPROVED", "VOID"]),
    version: versionFromSql(row.version), grossAmount: moneyFromSql(row.gross_amount), orderDiscount: moneyFromSql(row.order_discount), netDue: moneyFromSql(row.net_due),
    note: nullableString(row.note), responsibleStaffId: nullableId("staff", row.responsible_staff_id), createdByAccountId: nullableId("account", row.created_by_account_id), createdHallId: nullableId("hall", row.created_hall_id),
    createdAt: nullableString(row.created_at), updatedAt: nullableString(row.updated_at), approvedByAccountId: nullableId("account", row.approved_by_account_id), approvedAt: nullableString(row.approved_at),
    ...(row.unified_staff_columns === true ? { createdByStaffId: nullableId("staff", row.created_by_staff_id), approvedByStaffId: nullableId("staff", row.approved_by_staff_id) } : {}) };
}
function decodeLine(row: Record<string, unknown>): SalesLineRow {
  return { id: id("salesLine", row.id), salesId: id("sales", row.sales_id), lineNo: integerValue(row.line_no), skuId: id("sku", row.sku_id),
    quantity: quantityFromSql(row.quantity), referencePrice: row.reference_price === null ? null : moneyFromSql(row.reference_price), dealPrice: moneyFromSql(row.deal_price),
    pricingRule: row.pricing_rule === null ? null : choice(row.pricing_rule, ["UNIT_PRICE", "DISCOUNT"] as const), discountTenths: row.discount_tenths === null ? null : integerValue(row.discount_tenths),
    zeroConfirmed: row.zero_confirmed === null ? null : booleanValue(row.zero_confirmed), lineAmount: moneyFromSql(row.line_amount),
    allocatedDiscount: row.allocated_discount === null ? null : moneyFromSql(row.allocated_discount), isGift: row.is_gift === null ? null : booleanValue(row.is_gift), isCurrent: booleanValue(row.is_current),
    snapshot: { productCode: nullableString(row.product_code_snapshot), productName: nullableString(row.product_name_snapshot), colorName: nullableString(row.color_name_snapshot),
      fitName: nullableString(row.fit_name_snapshot), sizeName: nullableString(row.size_name_snapshot), barcode: nullableString(row.barcode_snapshot) } };
}
function decodeSettlement(row: Record<string, unknown>): SalesSettlementRow {
  return { id: id("settlement", row.id), salesId: id("sales", row.sales_id), lineNo: integerValue(row.line_no), paymentAccountId: id("paymentAccount", row.payment_account_id), paymentMethodId: nullableId("paymentMethod", row.payment_method_id_snapshot),
    direction: choice(row.direction, ["RECEIVE", "REFUND"]), amount: moneyFromSql(row.amount) };
}
/** Only internal static column names enter SQL; every scope/filter value is a driver parameter. */
class Predicate {
  readonly values: unknown[] = [];
  readonly parts: string[] = [];
  parameter(value: unknown): string { this.values.push(value); return `$${this.values.length}`; }
  constructor(scope: SalesReadScope) {
    if (scope.kind === "all") this.parts.push("TRUE");
    else {
      const columns = { hallId: "hall_id", warehouseId: "warehouse_id", salespersonId: "salesperson_id", createdByAccountId: "created_by_account_id", createdHallId: "created_hall_id" } as const;
      this.parts.push(`(${scope.clauses.map(clause => `(${Object.entries(columns).flatMap(([key, column]) => {
        const value = clause[key as keyof typeof columns]; return value === undefined ? [] : [`h.${column} = ${this.parameter(value)}::uuid`];
      }).join(" AND ")})`).join(" OR ")})`);
    }
  }
  filter(query: SalesListQuery): void {
    const f = query.filter;
    for (const [value, expression] of [[f.startDate, "h.business_date >="], [f.endDate, "h.business_date <="]] as const) {
      if (value !== null) this.parts.push(`${expression} ${this.parameter(value)}`);
    }
    // 0001_runtime_sales.sql stores enums as text CHECKs and reference IDs as
    // uuid. One array parameter per dimension keeps work bounded, not N queries.
    for (const [values, column, type] of [[f.statuses, "status", "text"], [f.businessTypes, "business_type", "text"],
      [f.hallIds, "hall_id", "uuid"], [f.salespersonIds, "salesperson_id", "uuid"], [f.customerIds, "customer_id", "uuid"], [f.warehouseIds, "warehouse_id", "uuid"]] as const) {
      if (values.length) this.parts.push(`h.${column} = ANY(${this.parameter(values)}::${type}[])`);
    }
    // Case-insensitive literal inclusion, not LIKE: %, _ and backslashes remain
    // ordinary characters. PostgreSQL lower follows its database locale, not a
    // promise of exact Unicode equivalence to browser toLocaleLowerCase.
    if (f.number !== null) this.parts.push(`strpos(lower(h.number), lower(${this.parameter(f.number)})) > 0`);
  }
  target(salesId: string): void { this.parts.push(`h.id = ${this.parameter(salesId)}::uuid`); }
  where(): string { return this.parts.join(" AND "); }
  page(page: number, pageSize: number): string { return `LIMIT ${this.parameter(pageSize)} OFFSET ${this.parameter(String((page - 1) * pageSize))}::bigint`; }
}
type ReadQuery = (sql: string, values?: unknown[]) => Promise<PgSalesQueryResult>;
function rowOf(result: PgSalesQueryResult): Record<string, unknown> {
  requireDomain(result.rows.length === 1, "INVALID_DATABASE_VALUE", "Expected one SQL aggregate row"); return result.rows[0]!;
}
/** Injected pg protocol reader. It constructs no Pool, starts no listener and never runs a migration.
 * Each public invocation gets one read-only REPEATABLE READ client/snapshot, with fixed query counts.
 * The constructor does not connect. Scripted protocol tests do not prove PostgreSQL SQL execution. */
export class PostgresSalesQueryReader implements TrustedSalesSnapshotReader {
  private readonly pool: PgSalesQueryPool;
  private readonly normalLists: NativeDocumentListOptions | undefined;
  private readonly ordinaryDetail: OrdinaryDocumentListOptions | NativeOrdinaryDocumentListOptions | undefined;
  private readonly anchorProfile: PublishedDocumentAnchorProfile;
  constructor(pool: PgSalesQueryPool, options?: NativeDocumentListOptions | OrdinaryDocumentListOptions | NativeOrdinaryDocumentListOptions,
    anchorProfile: PublishedDocumentAnchorProfile = 'EXACT27') {
    this.anchorProfile = anchorProfile;
    const ordinary = options?.profile === 'source-confirmed-ordinary-documents-v1' || options?.profile === 'source-confirmed-unified-native-v1';
    const normalLists = ordinary ? undefined : options as NativeDocumentListOptions | undefined;
    if (ordinary && options) this.ordinaryDetail = checkedOrdinaryDocumentListOptions(options as OrdinaryDocumentListOptions | NativeOrdinaryDocumentListOptions);
    if (!(import.meta as ImportMeta & { exact35?: boolean }).exact35 && normalLists !== undefined) {
      const runtime26 = checkedNativeRuntime26Capability(normalLists.runtime26);
      if (normalLists.profile !== "source-confirmed-normal-document-lists-v1" || runtime26 === undefined) throw new TypeError("Explicit original runtime and normal-list historical policy required");
      this.normalLists = { profile: normalLists.profile, runtime26 };
    }
    if (typeof pool?.connect !== "function") throw new TypeError("Sales query reader requires an explicit PostgreSQL pool");
    this.pool = pool;
  }
  private async snapshot<T>(signal: AbortSignal, work: (query: ReadQuery, client: PgSalesQueryClient) => Promise<T>): Promise<T> {
    activeSalesRead(signal);
    const client = await this.pool.connect(); let began = false; let committing = false; let discard: Error | undefined;
    const query: ReadQuery = (sql, values = []) => { activeSalesRead(signal); return client.query(sql, values); };
    try {
      activeSalesRead(signal); await query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); began = true;
      const result = await work(query, client); activeSalesRead(signal);
      committing = true; await query("COMMIT"); return result;
    } catch (error) {
      if (!began || committing) discard = error instanceof Error ? error : new Error("Sales snapshot failed");
      if (began) {
        try { await client.query("ROLLBACK"); }
        catch (rollbackError) {
          discard = rollbackError instanceof Error ? rollbackError : new Error("Sales snapshot rollback failed");
          throw new AggregateError([error, rollbackError], "Sales read and rollback failed; client discarded");
        }
      }
      throw error;
    } finally { client.release(discard); }
  }
  async readReferences(read: SalesScopedRead<SalesFilterReferenceQuery>): Promise<SalesFilterReferencePage> {
    requireDomain(this.ordinaryDetail === undefined || this.ordinaryDetail.profile === 'source-confirmed-unified-native-v1', 'ORDINARY_DOCUMENTS_NOT_READY', 'Explicit ordinary provider required for this operation');
    const parameters = parseSalesFilterReferenceQuery(read.parameters); const p = new Predicate(checkedSalesReadScope(read.scope));
    // Closed internal table/column map. EXISTS yields one row per native master PK, irrespective of
    // document count, and retains old disabled references without exposing unused catalog records.
    const references = { hall: ["hall", "hall_id", "hall"], salesperson: ["staff", "salesperson_id", "staff"],
      customer: ["customer", "customer_id", "customer"], warehouse: ["warehouse", "warehouse_id", "warehouse"] } as const;
    const [table, column, kind] = references[parameters.kind];
    const search = p.parameter(parameters.search);
    const searched = parameters.kind === "customer" ? `(strpos(r.name, ${search}) > 0 OR strpos(r.code, ${search}) > 0)` : `strpos(r.name, ${search}) > 0`;
    return this.snapshot(read.signal, async (query,client) => {
      if (this.ordinaryDetail?.profile === 'source-confirmed-unified-native-v1') {
        await this.ordinaryDetail.runtime27.assertReady(client, 'ORDINARY_DOCUMENT_READ');
        const identity = await sourceConfirmedReadIdentityOn({query}, read.actor, read.signal);
        if (identity.role === 'SALESPERSON') { requireDomain(identity.hallId !== null, 'FORBIDDEN', 'Current salesperson hall required'); p.parts.push(`h.hall_id=${p.parameter(identity.hallId)}::uuid`); }
      }
      let candidates=`EXISTS (SELECT 1 FROM naijue_erp.sales_header h WHERE ${p.where()} AND h.${column} = r.id)`;
      if (this.normalLists !== undefined) {
        await normalDocumentReferenceScopeOn(client,this.normalLists,'sales',read,{scope:p.where(),values:p.values});
      }
      const source = `FROM naijue_erp.${table} r WHERE ${candidates} AND ${searched}`;
      const exactTotal = count(rowOf(await query(`SELECT COUNT(*)::text AS exact_total ${source}`, [...p.values])).exact_total);
      const paging = p.page(parameters.page, parameters.pageSize);
      const rows = (await query(`SELECT r.id, r.name AS label ${source} ORDER BY r.name COLLATE "C", r.id ${paging}`, p.values)).rows;
      const remaining = exactTotal - BigInt(parameters.page - 1) * BigInt(parameters.pageSize);
      const expected = remaining < 0n ? 0n : remaining < BigInt(parameters.pageSize) ? remaining : BigInt(parameters.pageSize);
      requireDomain(BigInt(rows.length) === expected, "INVALID_DATABASE_VALUE", "Sales reference page does not match exact scope");
      const seen = new Set<string>();
      const items = rows.map(row => {
        const referenceId = id(kind, row.id); const label = stringValue(row.label);
        requireDomain(!seen.has(referenceId) && label.trim().length > 0, "INVALID_DATABASE_VALUE", "Invalid sales reference identity or label");
        seen.add(referenceId); return { id: referenceId, label };
      });
      return { page: parameters.page, exactTotal, items };
    });
  }
  async readList(read: SalesScopedRead<SalesListQuery>): Promise<SalesListPage | SalesUnifiedListPage> {
    if ((import.meta as ImportMeta & { exact35?: boolean }).exact35) throw new TypeError('Exact35 lists require the ordinary document reader');
    requireDomain(this.ordinaryDetail === undefined, 'ORDINARY_DOCUMENTS_NOT_READY', 'Explicit ordinary provider required for this operation');
    const parameters = parseSalesListQuery(read.parameters); const p = new Predicate(checkedSalesReadScope(read.scope));
    if (!(import.meta as ImportMeta & { exact35?: boolean }).exact35 && this.normalLists !== undefined) return this.snapshot(read.signal, async (_query, client) => {
      const result = await normalDocumentListOn(client, this.normalLists!, "sales", { ...read, parameters }, {
        from: `naijue_erp.sales_header h LEFT JOIN naijue_erp.hall hall ON hall.id=h.hall_id JOIN naijue_erp.warehouse wh ON wh.id=h.warehouse_id
          JOIN naijue_erp.customer c ON c.id=h.customer_id LEFT JOIN naijue_erp.staff sp ON sp.id=h.salesperson_id
          LEFT JOIN naijue_erp.staff responsible ON responsible.id=h.responsible_staff_id LEFT JOIN naijue_erp.user_account creator_account ON creator_account.id=h.created_by_account_id
          LEFT JOIN naijue_erp.staff creator ON creator.id=CASE WHEN to_jsonb(h) ? 'created_by_staff_id' THEN (to_jsonb(h)->>'created_by_staff_id')::uuid ELSE creator_account.staff_id END`,
        columns: `${SUMMARY_COLUMNS},hall.name AS hall_name,wh.name AS warehouse_name,c.name AS customer_name,sp.name AS salesperson_name`, scope: p.where(), values: p.values });
      const items: SalesUnifiedSummary[] = result.rows.map(row => {
        const identity = authorizedEffectiveDocumentIdentity(row.dataset, row.batch_id, row.id, row.version);
        const productSummary = documentProductSummary(row), documentId = id("sales", identity.documentId), effectiveVersion = versionFromSql(identity.effectiveVersion);
        if (identity.dataset === "LIVE") {
          return { ...decodeSummary(row, summaryQuantities(row)), dataset: "LIVE", batchId: null, documentId, effectiveVersion, productSummary, categorySummary: documentCategorySummary(row, "QUANTITY") }; }
        const quantity = normalNullableQuantity(row.quantity), incomingQuantity = normalNullableQuantity(row.incoming_quantity), outgoingQuantity = normalNullableQuantity(row.outgoing_quantity);
        requireDomain(quantity === null && incomingQuantity === null && outgoingQuantity === null || quantity !== null && incomingQuantity !== null && outgoingQuantity !== null && quantity === outgoingQuantity - incomingQuantity, "INVALID_DATABASE_VALUE", "Historical signed quantity totals disagree");
        return { ...decodeLegacySalesHallProjection(row),dataset: "HISTORY", batchId: id("operation", identity.batchId), id: documentId, documentId, version: effectiveVersion, effectiveVersion, productSummary, categorySummary: documentCategorySummary(row, "QUANTITY"),
          number: stringValue(row.number), businessType: choice(row.business_type, ["SALE", "RETURN", "EXCHANGE"]), businessDate: row.business_date === null ? null : businessDate(stringValue(row.business_date)),
          status: choice(row.status, ["DRAFT", "APPROVED", "VOID"]), hallId: nullableId("hall", row.hall_id), warehouseId: id("warehouse", row.warehouse_id), customerId: id("customer", row.customer_id),
          salespersonId: nullableId("staff", row.salesperson_id), responsibleStaffId: nullableId("staff", row.responsible_staff_id), responsibleName: nullableString(row.responsible_name), createdByName: nullableString(row.created_by_name),
          hallName: nullableString(row.hall_name), warehouseName: nullableString(row.warehouse_name), customerName: nullableString(row.customer_name), salespersonName: nullableString(row.salesperson_name),
          updatedAt: nullableString(row.updated_at), createdLocalAt: nullableString(row.created_local_at), updatedLocalAt: nullableString(row.updated_local_at),
          quantity, incomingQuantity, outgoingQuantity, grossAmount: normalNullableMoney(row.gross_amount), orderDiscount: normalNullableMoney(row.order_discount), netDue: normalNullableMoney(row.net_due) };
      });
      const t = result.totals;
      return { ...parametersPage(parameters), exactTotal: result.exactTotal, historyCoverage: result.historyCoverage, items,
        totals: { quantity: normalNullableQuantity(t.quantity), incomingQuantity: normalNullableQuantity(t.incoming_quantity), outgoingQuantity: normalNullableQuantity(t.outgoing_quantity),
          grossAmount: normalNullableMoney(t.gross_amount), orderDiscount: normalNullableMoney(t.order_discount), netDue: normalNullableMoney(t.net_due) } };
    });
    p.filter(parameters);
    return this.snapshot(read.signal, async query => {
      const exactTotal = count(rowOf(await query(`SELECT COUNT(*)::text AS exact_total FROM naijue_erp.sales_header h WHERE ${p.where()}`, [...p.values])).exact_total);
      const paging = p.page(parameters.page, parameters.pageSize);
      const rows = (await query(`SELECT ${SUMMARY_COLUMNS}, hall.name AS hall_name, wh.name AS warehouse_name, c.name AS customer_name, sp.name AS salesperson_name
        FROM naijue_erp.sales_header h LEFT JOIN naijue_erp.hall hall ON hall.id = h.hall_id
        JOIN naijue_erp.warehouse wh ON wh.id = h.warehouse_id JOIN naijue_erp.customer c ON c.id = h.customer_id
        LEFT JOIN naijue_erp.staff sp ON sp.id = h.salesperson_id LEFT JOIN naijue_erp.staff responsible ON responsible.id=h.responsible_staff_id LEFT JOIN naijue_erp.user_account creator_account ON creator_account.id=h.created_by_account_id LEFT JOIN naijue_erp.staff creator ON creator.id=CASE WHEN to_jsonb(h) ? 'created_by_staff_id' THEN (to_jsonb(h)->>'created_by_staff_id')::uuid ELSE creator_account.staff_id END WHERE ${p.where()}
        ORDER BY h.created_at DESC, h.number COLLATE "C" ASC, h.id ASC ${paging}`, p.values)).rows;
      requireDomain(rows.length <= parameters.pageSize && BigInt(rows.length) <= exactTotal, "INVALID_DATABASE_VALUE", "Sales page exceeds exact scope");
      // Only authorized, already-paged native IDs enter this one bounded batch.
      // LEFT JOIN returns an explicit zero aggregate for gift-only/empty documents;
      // missing or malformed aggregate rows fail closed, never become guessed zero.
      // Cast before negation so the minimum bigint quantity cannot overflow.
      const pageIds = rows.map(row => id("sales", row.id)); const pageIdSet = new Set(pageIds);
      requireDomain(pageIdSet.size === pageIds.length, "INVALID_DATABASE_VALUE", "Duplicate sales page identity");
      const aggregateRows = pageIds.length === 0 ? [] : (await query(`SELECT page.id AS sales_id,
        CASE WHEN count(l.id) FILTER (WHERE l.is_gift IS NULL)>0 THEN NULL ELSE COALESCE(SUM(CASE WHEN l.is_gift IS FALSE THEN l.quantity::numeric ELSE 0 END), 0) END::text AS quantity,
        CASE WHEN count(l.id) FILTER (WHERE l.is_gift IS NULL)>0 THEN NULL ELSE COALESCE(SUM(CASE WHEN l.is_gift IS FALSE AND l.quantity < 0 THEN -(l.quantity::numeric) ELSE 0 END), 0) END::text AS incoming_quantity,
        CASE WHEN count(l.id) FILTER (WHERE l.is_gift IS NULL)>0 THEN NULL ELSE COALESCE(SUM(CASE WHEN l.is_gift IS FALSE AND l.quantity > 0 THEN l.quantity::numeric ELSE 0 END), 0) END::text AS outgoing_quantity
        FROM unnest($1::uuid[]) AS page(id) LEFT JOIN naijue_erp.sales_line l
          ON l.sales_id = page.id AND l.is_current GROUP BY page.id`, [pageIds])).rows;
      requireDomain(aggregateRows.length === pageIds.length, "INVALID_DATABASE_VALUE", "Sales quantity batch does not match page");
      const quantities = new Map<string, SalesSummaryQuantities>();
      for (const row of aggregateRows) {
        const salesId = id("sales", row.sales_id);
        requireDomain(pageIdSet.has(salesId) && !quantities.has(salesId), "INVALID_DATABASE_VALUE", "Sales quantity batch contains an unexpected identity");
        quantities.set(salesId, summaryQuantities(row));
      }
      return { ...parametersPage(parameters), exactTotal, items: rows.map((row, index) => decodeSummary(row, quantities.get(pageIds[index]!)!)) };
    });
  }
  readDetail(read: SalesScopedRead<SalesDetailQuery>): Promise<SalesDetail> {
    return this.readDetailProjection(read, "FULL");
  }
  readViewDetail(read: SalesScopedRead<SalesDetailQuery>): Promise<SalesDetail> {
    return this.readDetailProjection(read, "VIEW");
  }
  readEditDetail(read: SalesScopedRead<SalesDetailQuery>): Promise<SalesDetail> {
    return this.readDetailProjection(read, "EDIT");
  }
  private async readDetailProjection(read: SalesScopedRead<SalesDetailQuery>, mode: "FULL" | "VIEW" | "EDIT"): Promise<SalesDetail> {
    // Hall migration provenance serves archival output, not the ordinary edit form.
    const includeHistoricalEvidence = mode === "FULL" && this.ordinaryDetail !== undefined;
    const parameters = parseSalesDetailQuery(read.parameters); const p = new Predicate(checkedSalesReadScope(read.scope)); p.target(parameters.salesId);
    return this.snapshot(read.signal, async (query, client) => {
      await addOrdinaryDetailScopeOn(this.ordinaryDetail, 'sales', read, p, query, client, activeSalesRead, rowOf);
      const rows = (await query(`/* ${includeHistoricalEvidence?"sales-detail:header-proof":"sales-detail:header"} */ SELECT ${HEADER_COLUMNS}, ${includeHistoricalEvidence?HISTORICAL_SALES_HALL_PROJECTION_SQL+',':''} hall.name AS hall_name, wh.name AS warehouse_name, c.name AS customer_name, sp.name AS salesperson_name
        FROM naijue_erp.sales_header h LEFT JOIN naijue_erp.hall hall ON hall.id = h.hall_id
        JOIN naijue_erp.warehouse wh ON wh.id = h.warehouse_id JOIN naijue_erp.customer c ON c.id = h.customer_id
        LEFT JOIN naijue_erp.staff sp ON sp.id = h.salesperson_id LEFT JOIN naijue_erp.staff responsible ON responsible.id=h.responsible_staff_id LEFT JOIN naijue_erp.user_account creator_account ON creator_account.id=h.created_by_account_id LEFT JOIN naijue_erp.staff creator ON creator.id=CASE WHEN to_jsonb(h) ? 'created_by_staff_id' THEN (to_jsonb(h)->>'created_by_staff_id')::uuid ELSE creator_account.staff_id END WHERE ${p.where()}`, p.values)).rows;
      requireDomain(rows.length > 0, "DOCUMENT_NOT_FOUND", "Sales document is unavailable");
      const row = rowOf({ rows, rowCount: rows.length }); const header = decodeHeader(row);
      const lineRows = (await query(`/* sales-detail:lines */ SELECT l.id, l.sales_id, l.line_no, l.sku_id, l.quantity::text, l.reference_price::text, l.deal_price::text, l.line_amount::text,
        l.allocated_discount::text, l.is_gift, l.pricing_rule, l.discount_tenths, l.zero_confirmed, l.product_code_snapshot, l.product_name_snapshot,
        l.color_name_snapshot, l.fit_name_snapshot, l.size_name_snapshot, l.barcode_snapshot, l.is_current,
        p.id AS product_id, p.category_id, c.name AS category_name FROM naijue_erp.sales_line l
        LEFT JOIN naijue_erp.sku sku ON sku.id=l.sku_id LEFT JOIN naijue_erp.product p ON p.id=sku.product_id
        LEFT JOIN naijue_erp.product_category c ON c.id=p.category_id
        WHERE l.sales_id = $1 AND l.is_current ORDER BY l.line_no, l.id LIMIT $2`, [header.id, SALES_DETAIL_MAX_CURRENT_LINES + 1])).rows;
      requireDomain(lineRows.length <= SALES_DETAIL_MAX_CURRENT_LINES, "SALES_READ_TOO_LARGE", "Sales detail exceeds the bounded response limit");
      const settlementRows = (await query(`/* sales-detail:settlements */ SELECT s.id, s.sales_id, s.line_no, s.payment_account_id, s.payment_method_id_snapshot, s.direction, s.amount::text,
        s.account_name_snapshot, s.method_name_snapshot, pa.name AS current_account_name, pm.name AS current_method_name
        FROM naijue_erp.sales_settlement s JOIN naijue_erp.payment_account pa ON pa.id = s.payment_account_id
        JOIN naijue_erp.payment_method pm ON pm.id = pa.payment_method_id
        WHERE s.sales_id = $1 ORDER BY s.line_no, s.id LIMIT ${this.ordinaryDetail ? '$2' : '4'}`, this.ordinaryDetail ? [header.id, SALES_DETAIL_MAX_SETTLEMENTS + 1] : [header.id])).rows;
      requireDomain(settlementRows.length <= (this.ordinaryDetail ? SALES_DETAIL_MAX_SETTLEMENTS : 3), this.ordinaryDetail ? "SALES_READ_TOO_LARGE" : "INVALID_DATABASE_VALUE", "Sales detail exceeds bounded settlement response");
      const document: SalesDocument = { header, lines: lineRows.map(decodeLine), settlements: settlementRows.map(decodeSettlement) };
      const stockBasis=choice(row.stock_basis, ["RUNTIME_LEDGER", "CUTOFF_HISTORY"]);
      let historicalSaleOrigin:SalesDetail['historicalSaleOrigin'];
      if(mode!=='VIEW'&&stockBasis==='CUTOFF_HISTORY'&&header.businessType==='SALE'){
        // Only after the scoped header was authorized. Inactive rows are needed
        // to verify removal history, but never enter the editable detail DTO.
        try {
          const inactive=header.version===1?[]:(await query(`/* sales-origin:inactive-lines */ SELECT l.id, l.sales_id, l.line_no, l.sku_id, l.quantity::text,
            l.reference_price::text, l.deal_price::text, l.line_amount::text, l.allocated_discount::text, l.is_gift, l.pricing_rule,
            l.discount_tenths, l.zero_confirmed, l.product_code_snapshot, l.product_name_snapshot, l.color_name_snapshot,
            l.fit_name_snapshot, l.size_name_snapshot, l.barcode_snapshot, l.is_current FROM naijue_erp.sales_line l
            WHERE l.sales_id=$1::uuid AND NOT l.is_current ORDER BY l.line_no,l.id LIMIT $2`,[header.id,SALES_DETAIL_MAX_CURRENT_LINES+1])).rows;
          if(inactive.length<=SALES_DETAIL_MAX_CURRENT_LINES){
            const evidence=header.version===1?{events:[]}:await readSalesRetainedApprovalEvidence(query,header.id,header.version,this.ordinaryDetail!==undefined,false,this.anchorProfile);
            historicalSaleOrigin=historicalSaleOriginProjection({...document,lines:[...document.lines,...inactive.map(decodeLine)]},stockBasis,{...evidence,assertCurrent(){activeSalesRead(read.signal);}});
          }
        } catch(error) {
          // Incomplete origin is not an editable exemption; viewing the actual
          // document is still useful. SQL/permission/codec failures are not hidden.
          if(!(error instanceof DomainError)||!['UNKNOWN_PRICING_FACTS','HISTORICAL_DISCOUNT_CHANGED'].includes(error.code))throw error;
        }
      }
      return { document, ...decodeHistoricalSalesHallProjection(row), ...(historicalSaleOrigin?{historicalSaleOrigin}:{}), ...salesDetailIdentitySummary(lineRows, row.stock_basis), stockBasis,
        referenceNames: { responsibleName: nullableString(row.responsible_name), createdByName: nullableString(row.created_by_name), hallName: nullableString(row.hall_name), warehouseName: stringValue(row.warehouse_name),
          customerName: stringValue(row.customer_name), salespersonName: nullableString(row.salesperson_name) },
        settlementNames: settlementRows.map(settlement => ({ settlementId: id("settlement", settlement.id), paymentAccountId: id("paymentAccount", settlement.payment_account_id),
          accountNameSnapshot: nullableString(settlement.account_name_snapshot), methodNameSnapshot: nullableString(settlement.method_name_snapshot),
          currentAccountName: stringValue(settlement.current_account_name), currentMethodName: stringValue(settlement.current_method_name) })) };
    });
  }
  async readHistory(read: SalesScopedRead<SalesHistoryQuery>): Promise<SalesHistoryPage> {
    requireDomain(this.ordinaryDetail === undefined || this.ordinaryDetail.profile === 'source-confirmed-unified-native-v1', 'ORDINARY_DOCUMENTS_NOT_READY', 'Explicit ordinary provider required for this operation');
    const parameters = parseSalesHistoryQuery(read.parameters); const p = new Predicate(checkedSalesReadScope(read.scope)); p.target(parameters.salesId);
    return this.snapshot(read.signal, async (query, client) => {
      if (this.ordinaryDetail?.profile === 'source-confirmed-unified-native-v1') {
        await this.ordinaryDetail.runtime27.assertReady(client, 'ORDINARY_DOCUMENT_READ');
        const identity = await sourceConfirmedReadIdentityOn({query}, read.actor, read.signal);
        if (identity.role === 'SALESPERSON') { requireDomain(identity.hallId !== null, 'FORBIDDEN', 'Current salesperson hall required'); p.parts.push(`h.hall_id=${p.parameter(identity.hallId)}::uuid`); }
      }
      requireDomain((await query(`SELECT h.id FROM naijue_erp.sales_header h WHERE ${p.where()}`, [...p.values])).rows.length === 1, "DOCUMENT_NOT_FOUND", "Sales document is unavailable");
      const businessActions = this.ordinaryDetail?.profile === 'source-confirmed-unified-native-v1' ? " AND a.action IN ('SAVE','APPROVE','UNAPPROVE','VOID')" : '';
      const source = `FROM naijue_erp.audit_change a JOIN naijue_erp.sales_header h ON h.id = a.object_id WHERE a.object_type = 'SALES'${businessActions} AND ${p.where()}`;
      const exactTotal = count(rowOf(await query(`SELECT COUNT(*)::text AS exact_total ${source}`, [...p.values])).exact_total);
      const paging = p.page(parameters.page, parameters.pageSize);
      const rows = (await query(`SELECT a.id, a.operation_id, a.actor_account_id, a.action, ${stamp("a.occurred_at")} AS occurred_at,
        a.old_version, a.new_version ${source} ORDER BY a.occurred_at DESC, a.id DESC ${paging}`, p.values)).rows;
      const remaining = exactTotal - (BigInt(parameters.page) - 1n) * BigInt(parameters.pageSize);
      const expected = remaining < 0n ? 0n : remaining > BigInt(parameters.pageSize) ? BigInt(parameters.pageSize) : remaining;
      requireDomain(BigInt(rows.length) === expected, "INVALID_DATABASE_VALUE", "Sales history differs from exact authorized page");
      const items = rows.map(row => ({ id: id("audit", row.id), operationId: id("operation", row.operation_id),
        actorAccountId: id("account", row.actor_account_id), action: choice(row.action, ["SAVE", "APPROVE", "UNAPPROVE", "VOID"]),
        occurredAt: stringValue(row.occurred_at), oldVersion: row.old_version === null ? null : versionFromSql(row.old_version), newVersion: versionFromSql(row.new_version) }));
      requireDomain(new Set(items.map(item => item.id)).size === items.length, "INVALID_DATABASE_VALUE", "Duplicate sales audit identity");
      return { salesId: parameters.salesId, ...parametersPage(parameters), exactTotal, items };
    });
  }
  /** Existing LIVE APPROVED account statistics; historical settlements are not
   * part of this endpoint or the unified document totals. */
  async readSettlementStatistics(read: SalesScopedRead<SalesListQuery>): Promise<SalesSettlementStatistics> {
    requireDomain(this.ordinaryDetail === undefined, 'ORDINARY_DOCUMENTS_NOT_READY', 'Explicit ordinary provider required for this operation');
    const parameters = parseSalesListQuery(read.parameters); const p = new Predicate(checkedSalesReadScope(read.scope)); p.filter(parameters); p.parts.push("h.status = 'APPROVED'");
    const approved = `SELECT h.id FROM naijue_erp.sales_header h WHERE ${p.where()}`;
    return this.snapshot(read.signal, async query => {
      const paging = p.page(parameters.page, parameters.pageSize);
      // Full totals and the bounded page reuse the same exact account rollup.
      // Count authorized headers independently: approved no-payment documents count too.
      const row = rowOf(await query(`WITH authorized AS (${approved}), per_account AS MATERIALIZED (
        SELECT s.payment_account_id,
          SUM(CASE WHEN s.direction = 'RECEIVE' THEN s.amount ELSE 0 END) AS received,
          SUM(CASE WHEN s.direction = 'REFUND' THEN s.amount ELSE 0 END) AS refunded
        FROM naijue_erp.sales_settlement s JOIN authorized a ON a.id = s.sales_id
        GROUP BY s.payment_account_id
      ), account_page AS (
        SELECT payment_account_id, received, refunded FROM per_account ORDER BY payment_account_id ${paging}
      )
      SELECT (SELECT COUNT(*)::text FROM authorized) AS exact_approved_documents,
        COUNT(*)::text AS exact_total_accounts, COALESCE(SUM(received), 0)::text AS received,
        COALESCE(SUM(refunded), 0)::text AS refunded,
        COALESCE((SELECT json_agg(json_build_object('payment_account_id', payment_account_id,
          'received', received::text, 'refunded', refunded::text) ORDER BY payment_account_id)
          FROM account_page), '[]'::json) AS accounts
      FROM per_account`, p.values));
      const exactTotalAccounts = count(row.exact_total_accounts);
      const remaining = exactTotalAccounts - (BigInt(parameters.page) - 1n) * BigInt(parameters.pageSize);
      const expected = remaining <= 0n ? 0n : remaining > BigInt(parameters.pageSize) ? BigInt(parameters.pageSize) : remaining;
      requireDomain(Array.isArray(row.accounts) && BigInt(row.accounts.length) === expected, "INVALID_DATABASE_VALUE", "Settlement page differs from exact scope");
      const accounts = row.accounts.map((entry: unknown) => {
        requireDomain(entry !== null && typeof entry === "object" && !Array.isArray(entry), "INVALID_DATABASE_VALUE", "Invalid settlement account projection");
        const { payment_account_id, received, refunded } = entry as Record<string, unknown>;
        return { paymentAccountId: id("paymentAccount", payment_account_id), received: aggregateMoney(received), refunded: aggregateMoney(refunded) };
      });
      requireDomain(new Set(accounts.map(account => account.paymentAccountId)).size === accounts.length, "INVALID_DATABASE_VALUE", "Duplicate settlement account");
      return { ...parametersPage(parameters), exactTotalAccounts, exactApprovedDocuments: count(row.exact_approved_documents), received: aggregateMoney(row.received), refunded: aggregateMoney(row.refunded),
        accounts };
    });
  }
}
function parametersPage(parameters: { readonly page: number; readonly pageSize: SalesListQuery["pageSize"] }) { return { page: parameters.page, pageSize: parameters.pageSize }; }

/** Exact26 normal lists reuse the original reader lease, source identity and D3
 * publication/effective fragments. This function does not acquire a connection. */
export interface NativeDocumentListOptions { readonly profile: "source-confirmed-normal-document-lists-v1"; readonly runtime26: NativeRuntime26Capability }
export interface NormalDocumentListResult {
  readonly rows: readonly Record<string, unknown>[]; readonly totals: Record<string, unknown>;
  readonly exactTotal: bigint; readonly historyCoverage: DocumentHistoryCoverage;
}
export async function normalDocumentReferenceScopeOn(_client: PgSalesQueryClient, _options: NativeDocumentListOptions,
  _kind: 'sales' | 'transfers', _read: { readonly actor: SalesScopedRead<SalesListQuery>['actor']; readonly signal: AbortSignal },
  _native: { readonly scope: string; readonly values: readonly unknown[] }): Promise<never> {
  throw new TypeError("Historical runtime26 document queries are retired");
}
export async function assertNormalReferenceHistoryOn(_scoped: never): Promise<void> {
  throw new TypeError("Historical runtime26 document queries are retired");
}
export async function normalDocumentListOn(_client: PgSalesQueryClient, _options: NativeDocumentListOptions,
  _kind: 'sales' | 'transfers', _read: SalesScopedRead<SalesListQuery> | TransferScopedRead<TransferListQuery>,
  _native: { readonly from: string; readonly columns: string; readonly scope: string; readonly values: readonly unknown[] }): Promise<NormalDocumentListResult> {
  throw new TypeError("Historical runtime26 document queries are retired");
}
export function documentProductSummary(row: Record<string, unknown>): DocumentProductSummary {
  const productCount = row.product_count === null ? null : count(row.product_count);
  requireDomain(Array.isArray(row.product_items) && row.product_items.length <= 3 && typeof row.product_has_more === 'boolean', 'INVALID_DATABASE_VALUE', 'Bounded snapshot product preview required');
  const items = row.product_items.map((item: unknown) => {
    requireDomain(item !== null && typeof item === 'object' && !Array.isArray(item), 'INVALID_DATABASE_VALUE', 'Product snapshot preview required');
    const value = item as Record<string, unknown>;
    return { productId: value.productId === null ? null : id('product', value.productId), productCodeSnapshot: nullableString(value.productCodeSnapshot), productNameSnapshot: nullableString(value.productNameSnapshot) };
  });
  requireDomain(productCount === null || (productCount >= BigInt(items.length) && row.product_has_more === (productCount > 3n)), 'INVALID_DATABASE_VALUE', 'Product preview count mismatch');
  return { productCount, items, hasMore: row.product_has_more };
}
export { normalNullableQuantity, normalNullableMoney };

export function documentCategorySummary(row: Record<string, unknown>, metric: DocumentCategorySummary['metric']): DocumentCategorySummary {
  if(row.dataset==='HISTORY'||metric==='QUANTITY'&&row.quantity===null)return {basis:'UNKNOWN',metric,items:[],hasMore:false,categoryCount:null};
  requireDomain(Array.isArray(row.category_items)&&row.category_items.length<=3&&typeof row.category_has_more==='boolean','INVALID_DATABASE_VALUE','Bounded current category projection required');
  const seen=new Set<string|null>();
  const items=row.category_items.map((entry:unknown)=>{
    requireDomain(entry!==null&&typeof entry==='object'&&!Array.isArray(entry),'INVALID_DATABASE_VALUE','Category projection required');
    const v=entry as Record<string,unknown>,categoryId=nullableId('category',v.categoryId),categoryName=nullableString(v.categoryName),value=normalNullableQuantity(v.value);
    requireDomain(value!==null,'INVALID_DATABASE_VALUE','Current category value required');
    requireDomain((categoryId===null)===(categoryName===null)&&!seen.has(categoryId)&&value!==0n&&(metric==='QUANTITY'||value>0n),'INVALID_DATABASE_VALUE','Invalid category projection');seen.add(categoryId);
    return {categoryId,categoryName,value};
  });
  const categoryCount=count(row.category_count);
  requireDomain(categoryCount>=BigInt(items.length)&&row.category_has_more===(categoryCount>BigInt(items.length)),'INVALID_DATABASE_VALUE','Category count mismatch');
  return {basis:'CURRENT',metric,items,hasMore:row.category_has_more,categoryCount};
}

/** Same bounded current-line snapshot, not a second catalogue read. Never names as identity. */
export function salesDetailIdentitySummary(rows:readonly Record<string,unknown>[],stockBasis:unknown):Pick<SalesDetail,'productSummary'|'categorySummary'>{
 if(stockBasis==='CUTOFF_HISTORY')return {productSummary:{productCount:null,items:[],hasMore:false},categorySummary:{basis:'UNKNOWN',metric:'QUANTITY',categoryCount:null,items:[],hasMore:false}};
 requireDomain(stockBasis==='RUNTIME_LEDGER'&&rows.length<=SALES_DETAIL_MAX_CURRENT_LINES,'INVALID_DATABASE_VALUE','Bounded current detail projection required');
 const products=new Map<string,DocumentProductSummary['items'][number]>(),categories=new Map<string|null,DocumentCategorySummary['items'][number]>();
 for(const row of rows){const productId=id('product',row.product_id),categoryId=nullableId('category',row.category_id),categoryName=nullableString(row.category_name);
  requireDomain((categoryId===null)===(categoryName===null),'INVALID_DATABASE_VALUE','Current category identity required');
  if(!products.has(productId))products.set(productId,{productId,productCodeSnapshot:nullableString(row.product_code_snapshot),productNameSnapshot:nullableString(row.product_name_snapshot)});
  if(row.is_gift===null||booleanValue(row.is_gift))continue;const value=quantityFromSql(row.quantity),previous=categories.get(categoryId);
  requireDomain(!previous||previous.categoryName===categoryName,'INVALID_DATABASE_VALUE','Category identity must be consistent');
  categories.set(categoryId,{categoryId,categoryName,value:(previous?.value??0n)+value});
 }
 const items=[...categories.values()].filter(item=>item.value!==0n);
 return {productSummary:{productCount:BigInt(products.size),items:[...products.values()].slice(0,3),hasMore:products.size>3},categorySummary:rows.some(row=>row.is_gift===null)?{basis:'UNKNOWN',metric:'QUANTITY',categoryCount:null,items:[],hasMore:false}:{basis:'CURRENT',metric:'QUANTITY',categoryCount:BigInt(items.length),items,hasMore:false}};
}
