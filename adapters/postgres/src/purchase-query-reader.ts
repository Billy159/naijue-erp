import type {
  PurchaseDetail, PurchaseDetailQuery, PurchaseHistoryPage, PurchaseHistoryQuery, PurchaseListPage, PurchaseListQuery,
  PurchaseProductDefaultsQuery, PurchaseProductDefaultsResult, PurchaseQueryContext, PurchaseQueryFilter,
  PurchaseResponsibleStaffPage, PurchaseResponsibleStaffQuery, PurchaseSummary,
  PurchaseTotals, PurchaseTotalsQuery, TrustedPurchaseQueryReader,
} from "../../../packages/application/src/purchase-ports.ts";
import { activePurchaseRead } from "../../../packages/application/src/purchase-service.ts";
import type { DocumentCategorySummary } from "../../../packages/application/src/sales-query-ports.ts";
import type { TransferCatalogSizeGroup, TransferCatalogSku, TransferWarehousePage, TransferWarehouseQuery } from "../../../packages/application/src/transfer-query-ports.ts";
import type { PurchaseHeaderRow, PurchaseLineRow } from "../../../packages/domain/src/documents.ts";
import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { sizeGroupRankSql } from "../../../packages/domain/src/size-group-order.ts";
import { businessDate, decimalToMinor, entityId } from "../../../packages/domain/src/values.ts";
import type { EntityId, EntityKind } from "../../../packages/domain/src/values.ts";
import { booleanValue, integerValue, moneyFromSql, nullableString, quantityFromSql, stringValue, versionFromSql } from "./codec.ts";
import type { OrdinaryDocumentRuntime27Capability } from "./ordinary-document-list-reader.ts";
import { runRepeatableReadSnapshot, type PgClient, type PgPool, type PgQueryResult } from "./pg-transactions.ts";
import { sourceConfirmedReadIdentityOn } from "./source-confirmed-read-authorization.ts";

const id = <K extends EntityKind>(kind: K, value: unknown): EntityId<K> => entityId(kind, stringValue(value));
const nullableId = <K extends EntityKind>(kind: K, value: unknown): EntityId<K> | null => value === null ? null : id(kind, value);
const stamp = (col: string): string => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  requireDomain(typeof value === "string" && choices.includes(value as T), "INVALID_DATABASE_VALUE", "Unexpected enum value");
  return value as T;
}
function bigintVal(value: unknown): bigint {
  requireDomain(typeof value === "string" && /^-?(?:0|[1-9]\d*)$/.test(value), "INVALID_DATABASE_VALUE", "Expected integer count");
  return BigInt(value);
}

const RELATIONS = `FROM naijue_erp.purchase_header h
  JOIN naijue_erp.supplier sp ON sp.id = h.supplier_id
  JOIN naijue_erp.warehouse w ON w.id = h.warehouse_id
  JOIN naijue_erp.hall wh ON wh.id = w.hall_id
  LEFT JOIN naijue_erp.staff responsible ON responsible.id = h.responsible_staff_id
  LEFT JOIN naijue_erp.staff creator ON creator.id = h.created_by_staff_id
  LEFT JOIN naijue_erp.staff approver ON approver.id = h.approved_by_staff_id`;

class PurchasePredicate {
  readonly values: unknown[] = [];
  readonly parts: string[] = ["TRUE"];
  param(value: unknown): string { this.values.push(value); return `$${this.values.length}`; }
  filter(f: PurchaseQueryFilter): void {
    if (f.startDate !== null) this.parts.push(`h.business_date >= ${this.param(f.startDate)}::date`);
    if (f.endDate !== null) this.parts.push(`h.business_date <= ${this.param(f.endDate)}::date`);
    if (f.businessTypes.length) this.parts.push(`h.business_type = ANY(${this.param([...f.businessTypes])}::text[])`);
    if (f.statuses.length) this.parts.push(`h.status = ANY(${this.param([...f.statuses])}::text[])`);
    if (f.supplierIds.length) this.parts.push(`h.supplier_id = ANY(${this.param([...f.supplierIds])}::uuid[])`);
    if (f.warehouseIds.length) this.parts.push(`h.warehouse_id = ANY(${this.param([...f.warehouseIds])}::uuid[])`);
    if (f.productIds?.length) this.parts.push(`EXISTS (SELECT 1 FROM naijue_erp.purchase_line pl JOIN naijue_erp.sku s ON s.id = pl.sku_id WHERE pl.purchase_id = h.id AND pl.is_current AND s.product_id = ANY(${this.param([...f.productIds])}::uuid[]))`);
    if (f.responsibleStaffId !== null) this.parts.push(`h.responsible_staff_id = ${this.param(f.responsibleStaffId)}::uuid`);
    if (f.keyword !== null) {
      const kw = this.param(f.keyword);
      this.parts.push(`(strpos(lower(h.number), lower(${kw}::text)) > 0
        OR strpos(lower(sp.name), lower(${kw}::text)) > 0
        OR strpos(lower(coalesce(h.note, '')), lower(${kw}::text)) > 0
        OR EXISTS (SELECT 1 FROM naijue_erp.purchase_line pl WHERE pl.purchase_id = h.id AND pl.is_current
          AND (strpos(lower(coalesce(pl.product_code_snapshot, '')), lower(${kw}::text)) > 0
            OR strpos(lower(coalesce(pl.product_name_snapshot, '')), lower(${kw}::text)) > 0
            OR strpos(lower(coalesce(pl.barcode_snapshot, '')), lower(${kw}::text)) > 0)))`);
    }
  }
  where(): string { return this.parts.join(" AND "); }
}

type Query = (sql: string, values?: unknown[]) => Promise<PgQueryResult>;

async function readPurchaseCatalog(query: Query, lines: readonly PurchaseLineRow[]) {
  const emptyCategories: DocumentCategorySummary = { basis: "CURRENT", metric: "PRODUCT_COUNT", items: [], hasMore: false, categoryCount: 0n };
  if (!lines.length) return { catalog: { skus: [] as TransferCatalogSku[], sizeGroups: [] as TransferCatalogSizeGroup[] }, categorySummary: emptyCategories };
  const actualSkuIds = [...new Set(lines.map(l => l.skuId))];
  const rows = (await query(`SELECT s.id AS sku_id, s.product_id, p.product_code, p.name AS product_name,
    s.color_id, c.name AS color_name, s.fit_id, f.name AS fit_name, s.size_id, p.size_group_id,
    pc.id AS category_id, pc.name AS category_name
    FROM naijue_erp.sku s
    JOIN naijue_erp.product p ON p.id = s.product_id
    JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id
    LEFT JOIN naijue_erp.product_category pc ON pc.id = p.category_id
    WHERE s.id = ANY($1::uuid[])
    ORDER BY s.product_id, s.color_id, s.fit_id, s.size_id, s.id`, [actualSkuIds])).rows;
  const skus: TransferCatalogSku[] = rows.map(r => ({
    skuId: id("sku", r.sku_id), productId: id("product", r.product_id), productCode: stringValue(r.product_code),
    productName: stringValue(r.product_name), colorId: id("color", r.color_id), colorName: stringValue(r.color_name),
    fitId: id("fit", r.fit_id), fitName: stringValue(r.fit_name), sizeId: id("size", r.size_id), sizeGroupId: id("sizeGroup", r.size_group_id),
  }));
  const bySku = new Map(skus.map(s => [s.skuId, s] as const));
  const categoryBySku = new Map(rows.map(r => [id("sku", r.sku_id), { categoryId: nullableId("category", r.category_id), categoryName: nullableString(r.category_name) }] as const));
  const seenProducts = new Set<string>();
  const categoryGroups = new Map<string | null, { categoryId: string | null; categoryName: string | null; value: bigint }>();
  for (const line of lines) {
    if (line.quantity === 0n) continue;
    const sku = bySku.get(line.skuId);
    if (!sku || seenProducts.has(sku.productId)) continue;
    seenProducts.add(sku.productId);
    const cat = categoryBySku.get(line.skuId) ?? { categoryId: null, categoryName: null };
    requireDomain((cat.categoryId === null) === (cat.categoryName === null), "INVALID_DATABASE_VALUE", "Current category identity mismatch");
    const existing = categoryGroups.get(cat.categoryId);
    requireDomain(!existing || existing.categoryName === cat.categoryName, "INVALID_DATABASE_VALUE", "Current category label mismatch");
    categoryGroups.set(cat.categoryId, { ...cat, value: (existing?.value ?? 0n) + 1n });
  }
  const categorySummary: DocumentCategorySummary = {
    basis: "CURRENT", metric: "PRODUCT_COUNT", items: [...categoryGroups.values()], hasMore: false, categoryCount: BigInt(categoryGroups.size),
  };
  const groupIds = [...new Set(skus.map(s => s.sizeGroupId))];
  const members = (await query(`SELECT g.id AS size_group_id, g.code AS group_code, g.name AS group_name,
    m.size_id, z.code AS size_code, z.name AS size_name, m.display_order
    FROM naijue_erp.size_group g JOIN naijue_erp.size_group_member m ON m.size_group_id = g.id
    JOIN naijue_erp.size z ON z.id = m.size_id WHERE g.id = ANY($1::uuid[])
    ORDER BY ${sizeGroupRankSql("g")}, g.code COLLATE "C", g.id, m.display_order, z.id LIMIT 20001`, [groupIds])).rows;
  const groups = new Map<EntityId<"sizeGroup">, { sizeGroupId: EntityId<"sizeGroup">; code: string; name: string; members: { sizeId: EntityId<"size">; code: string | null; name: string; displayOrder: number }[] }>();
  for (const r of members) {
    const gid = id("sizeGroup", r.size_group_id);
    let g = groups.get(gid);
    if (!g) { g = { sizeGroupId: gid, code: stringValue(r.group_code), name: stringValue(r.group_name), members: [] }; groups.set(gid, g); }
    g.members.push({ sizeId: id("size", r.size_id), code: nullableString(r.size_code), name: stringValue(r.size_name), displayOrder: integerValue(r.display_order) });
  }
  return { catalog: { skus, sizeGroups: [...groups.values()] }, categorySummary };
}

export class PostgresPurchaseQueryReader implements TrustedPurchaseQueryReader {
  private readonly pool: PgPool;
  private readonly runtime27: OrdinaryDocumentRuntime27Capability | undefined;
  private readonly mvccCache: import("./mvcc-domain-cache.ts").MvccDomainCache | undefined;
  constructor(pool: PgPool, runtime27?: OrdinaryDocumentRuntime27Capability, mvccCache?: import("./mvcc-domain-cache.ts").MvccDomainCache) {
    this.pool = pool; this.runtime27 = runtime27; this.mvccCache = mvccCache;
  }
  private cached<T>(query: Query, bucket: string, key: string, fn: () => Promise<T>): Promise<T> {
    return this.mvccCache ? this.mvccCache.getOrCompute(query, ["CATALOG", "PURCHASES"], bucket, key, fn) : fn();
  }
  private snapshot<T>(read: { readonly actor: PurchaseQueryContext<unknown>["actor"]; readonly signal: AbortSignal }, work: (query: Query, client: PgClient) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, {
      assertActive: () => activePurchaseRead(read.signal),
      label: "Purchase", checkAfterCommit: false,
    }, async (query, client) => {
      if (this.runtime27) {
        await this.runtime27.assertReady(client, "ORDINARY_DOCUMENT_READ");
        const identity = await sourceConfirmedReadIdentityOn({ query }, read.actor, read.signal);
        requireDomain(identity.role === "ADMIN" || identity.role === "WAREHOUSE", "FORBIDDEN", "进货单仅限管理员与仓库人员查看");
      }
      return work(query, client);
    });
  }
  async readList(read: PurchaseQueryContext<PurchaseListQuery>): Promise<PurchaseListPage> {
    const p = new PurchasePredicate(); p.filter(read.parameters.filter);
    return this.snapshot(read, query => this.cached(query, "pur:list", JSON.stringify(read.parameters), async () => {
      const exactTotal = bigintVal((await query(`SELECT COUNT(*)::text AS exact_total ${RELATIONS} WHERE ${p.where()}`, [...p.values])).rows[0]!.exact_total);
      const limit = p.param(read.parameters.pageSize);
      const offset = p.param(String((read.parameters.page - 1) * read.parameters.pageSize));
      const rows = (await query(`SELECT h.id, h.number, h.business_type, to_char(h.business_date, 'YYYY-MM-DD') AS business_date,
        h.supplier_id, sp.code AS supplier_code, sp.name AS supplier_name,
        h.warehouse_id, w.name AS warehouse_name, h.status, h.version, h.total_amount::text, h.note,
        h.responsible_staff_id, responsible.name AS responsible_name,
        h.created_by_account_id, creator.name AS created_by_name, approver.name AS approved_by_name,
        ${stamp("h.created_at")} AS created_at, ${stamp("h.updated_at")} AS updated_at
        ${RELATIONS} WHERE ${p.where()}
        ORDER BY h.created_at DESC NULLS LAST, h.number COLLATE "C" ASC, h.id ASC LIMIT ${limit} OFFSET ${offset}::bigint`, p.values)).rows;
      const pageIds = rows.map(r => id("purchase", r.id));
      const emptyCategories: DocumentCategorySummary = { basis: "CURRENT", metric: "PRODUCT_COUNT", items: [], hasMore: false, categoryCount: 0n };
      const aggMap = new Map<string, { inQty: bigint; retQty: bigint; netQty: bigint; summary: string | null; categorySummary: DocumentCategorySummary }>();
      if (pageIds.length > 0) {
        const aggs = (await query(`WITH page_lines AS MATERIALIZED (
            SELECT l.purchase_id, l.line_no, l.sku_id, l.quantity::numeric AS quantity,
              l.product_code_snapshot, l.product_name_snapshot,
              s.product_id, cc.id AS category_id, cc.name AS category_name
            FROM unnest($1::uuid[]) AS page(id)
            JOIN naijue_erp.purchase_line l ON l.purchase_id = page.id AND l.is_current
            LEFT JOIN naijue_erp.sku s ON s.id = l.sku_id
            LEFT JOIN naijue_erp.product cp ON cp.id = s.product_id
            LEFT JOIN naijue_erp.product_category cc ON cc.id = cp.category_id
          ),
          qty_agg AS (
            SELECT page.id AS purchase_id,
              COALESCE(SUM(CASE WHEN l.quantity > 0 THEN l.quantity ELSE 0 END), 0)::text AS in_qty,
              COALESCE(SUM(CASE WHEN l.quantity < 0 THEN -l.quantity ELSE 0 END), 0)::text AS ret_qty,
              COALESCE(SUM(l.quantity), 0)::text AS net_qty
            FROM unnest($1::uuid[]) AS page(id)
            LEFT JOIN page_lines l ON l.purchase_id = page.id
            GROUP BY page.id
          ),
          cat_groups AS (
            SELECT purchase_id, category_id, category_name, MIN(line_no) AS first_line,
              COUNT(DISTINCT COALESCE(product_id::text, 'sku:' || sku_id::text))::bigint AS value
            FROM page_lines
            WHERE quantity <> 0
            GROUP BY purchase_id, category_id, category_name
          ),
          cat_agg AS (
            SELECT purchase_id,
              jsonb_agg(jsonb_build_object('categoryId', category_id, 'categoryName', category_name, 'value', value::text) ORDER BY first_line, category_id) AS category_items
            FROM cat_groups
            GROUP BY purchase_id
          )
          SELECT q.purchase_id, q.in_qty, q.ret_qty, q.net_qty,
            COALESCE(ca.category_items, '[]'::jsonb) AS category_items,
            (SELECT string_agg(prod, '、' ORDER BY first_no) FROM (
              SELECT coalesce(l2.product_code_snapshot, '') || CASE WHEN l2.product_name_snapshot IS NOT NULL THEN ' ' || l2.product_name_snapshot ELSE '' END AS prod,
                MIN(l2.line_no) AS first_no
              FROM page_lines l2 WHERE l2.purchase_id = q.purchase_id
              GROUP BY l2.product_code_snapshot, l2.product_name_snapshot ORDER BY MIN(l2.line_no) LIMIT 3
            ) sub) AS product_summary,
            (SELECT COUNT(DISTINCT coalesce(l3.product_code_snapshot, l3.sku_id::text))::int FROM page_lines l3 WHERE l3.purchase_id = q.purchase_id) AS product_count
          FROM qty_agg q
          LEFT JOIN cat_agg ca ON ca.purchase_id = q.purchase_id`, [pageIds])).rows;
        for (const a of aggs) {
          const base = nullableString(a.product_summary);
          const cnt = Number(a.product_count ?? 0);
          const summary = base ? (cnt > 3 ? `${base} 等${cnt}款` : base) : null;
          requireDomain(Array.isArray(a.category_items), "INVALID_DATABASE_VALUE", "Purchase category summary array required");
          const seenCat = new Set<string | null>();
          const catItems = a.category_items.map((item: unknown) => {
            requireDomain(item !== null && typeof item === "object" && !Array.isArray(item), "INVALID_DATABASE_VALUE", "Purchase category item required");
            const entry = item as Record<string, unknown>;
            const categoryId = nullableId("category", entry.categoryId);
            const categoryName = nullableString(entry.categoryName);
            const value = bigintVal(entry.value);
            requireDomain((categoryId === null) === (categoryName === null) && !seenCat.has(categoryId) && value > 0n, "INVALID_DATABASE_VALUE", "Purchase category item invalid");
            seenCat.add(categoryId);
            return { categoryId, categoryName, value };
          });
          const categorySummary: DocumentCategorySummary = {
            basis: "CURRENT", metric: "PRODUCT_COUNT", items: catItems, hasMore: false, categoryCount: BigInt(catItems.length),
          };
          aggMap.set(stringValue(a.purchase_id), { inQty: bigintVal(a.in_qty), retQty: bigintVal(a.ret_qty), netQty: bigintVal(a.net_qty), summary, categorySummary });
        }
      }
      const items: PurchaseSummary[] = rows.map(r => {
        const pid = id("purchase", r.id);
        const agg = aggMap.get(pid) ?? { inQty: 0n, retQty: 0n, netQty: 0n, summary: null, categorySummary: emptyCategories };
        return {
          id: pid, number: stringValue(r.number), businessType: choice(r.business_type, ["PURCHASE", "RETURN"] as const),
          businessDate: businessDate(stringValue(r.business_date)),
          supplierId: id("supplier", r.supplier_id), supplierCode: stringValue(r.supplier_code), supplierName: stringValue(r.supplier_name),
          warehouseId: id("warehouse", r.warehouse_id), warehouseName: stringValue(r.warehouse_name),
          status: choice(r.status, ["DRAFT", "APPROVED", "VOID"] as const), version: versionFromSql(r.version),
          totalAmount: moneyFromSql(r.total_amount), incomingQuantity: agg.inQty, returnQuantity: agg.retQty, netQuantity: agg.netQty,
          productSummary: agg.summary, categorySummary: agg.categorySummary, note: nullableString(r.note),
          responsibleStaffId: nullableId("staff", r.responsible_staff_id), responsibleName: nullableString(r.responsible_name),
          createdByAccountId: nullableId("account", r.created_by_account_id), createdByName: nullableString(r.created_by_name),
          approvedByName: nullableString(r.approved_by_name), createdAt: nullableString(r.created_at), updatedAt: nullableString(r.updated_at),
        };
      });
      return { page: read.parameters.page, pageSize: read.parameters.pageSize, exactTotal, items };
    }));
  }
  async readTotals(read: PurchaseQueryContext<PurchaseTotalsQuery>): Promise<PurchaseTotals> {
    const f = read.parameters.filter;
    const p = new PurchasePredicate(); p.filter(f);
    const hasDraft = f.statuses.includes("DRAFT"), hasApproved = f.statuses.includes("APPROVED");
    const effCond = hasDraft && hasApproved ? "status IN ('DRAFT', 'APPROVED')" : hasDraft ? "status = 'DRAFT'" : "status = 'APPROVED'";
    return this.snapshot(read, query => this.cached(query, "pur:totals", JSON.stringify(f), async () => {
      const row = (await query(`WITH matched AS (SELECT h.id, h.status, h.total_amount ${RELATIONS} WHERE ${p.where()}),
        effective AS (SELECT id, total_amount FROM matched WHERE ${effCond})
        SELECT (SELECT COUNT(*)::text FROM matched) AS doc_count,
          COALESCE((SELECT SUM(e.total_amount::numeric) FROM effective e), 0)::text AS total_amount,
          COALESCE(SUM(CASE WHEN l.quantity > 0 THEN l.quantity::numeric ELSE 0 END), 0)::text AS in_qty,
          COALESCE(SUM(CASE WHEN l.quantity < 0 THEN -(l.quantity::numeric) ELSE 0 END), 0)::text AS ret_qty,
          COALESCE(SUM(l.quantity::numeric), 0)::text AS net_qty
        FROM effective e LEFT JOIN naijue_erp.purchase_line l ON l.purchase_id = e.id AND l.is_current`, p.values)).rows[0]!;
      return {
        documentCount: bigintVal(row.doc_count), incomingQuantity: bigintVal(row.in_qty),
        returnQuantity: bigintVal(row.ret_qty), netQuantity: bigintVal(row.net_qty),
        totalAmount: decimalToMinor(stringValue(row.total_amount), { scale: 2 }),
      };
    }));
  }
  async readDetail(read: PurchaseQueryContext<PurchaseDetailQuery>): Promise<PurchaseDetail> {
    return this.snapshot(read, async query => {
      const res = await query(`SELECT h.id, h.number, h.business_type, to_char(h.business_date, 'YYYY-MM-DD') AS business_date,
        h.supplier_id, sp.code AS supplier_code, sp.name AS supplier_name,
        h.warehouse_id, w.name AS warehouse_name, wh.name AS hall_name,
        h.status, h.version, h.total_amount::text, h.note, h.responsible_staff_id,
        responsible.name AS responsible_name, h.created_by_account_id, h.created_by_staff_id, h.created_hall_id,
        creator.name AS created_by_name, h.approved_by_account_id, h.approved_by_staff_id, approver.name AS approved_by_name,
        ${stamp("h.created_at")} AS created_at, ${stamp("h.updated_at")} AS updated_at, ${stamp("h.approved_at")} AS approved_at, h.stock_basis
        ${RELATIONS} WHERE h.id = $1::uuid`, [read.parameters.purchaseId]);
      requireDomain(res.rows.length === 1, "DOCUMENT_NOT_FOUND", "进货单不存在");
      const r = res.rows[0]!;
      const header: PurchaseHeaderRow = {
        id: id("purchase", r.id), number: stringValue(r.number), businessType: choice(r.business_type, ["PURCHASE", "RETURN"] as const),
        businessDate: businessDate(stringValue(r.business_date)), supplierId: id("supplier", r.supplier_id), warehouseId: id("warehouse", r.warehouse_id),
        status: choice(r.status, ["DRAFT", "APPROVED", "VOID"] as const), version: versionFromSql(r.version),
        totalAmount: moneyFromSql(r.total_amount), responsibleStaffId: nullableId("staff", r.responsible_staff_id),
        note: nullableString(r.note), createdByAccountId: nullableId("account", r.created_by_account_id),
        createdByStaffId: nullableId("staff", r.created_by_staff_id), approvedByStaffId: nullableId("staff", r.approved_by_staff_id),
        createdHallId: nullableId("hall", r.created_hall_id), createdAt: nullableString(r.created_at), updatedAt: nullableString(r.updated_at),
        approvedByAccountId: nullableId("account", r.approved_by_account_id), approvedAt: nullableString(r.approved_at),
      };
      const lineRows = (await query(`SELECT id, purchase_id, line_no, sku_id, quantity::text, unit_price::text, line_amount::text,
        product_code_snapshot, product_name_snapshot, color_name_snapshot, fit_name_snapshot, size_name_snapshot, barcode_snapshot, is_current
        FROM naijue_erp.purchase_line WHERE purchase_id = $1::uuid AND is_current ORDER BY line_no, id LIMIT 2001`, [header.id])).rows;
      requireDomain(lineRows.length <= 2000, "PURCHASE_READ_TOO_LARGE", "进货单明细数量超出上限");
      const lines: PurchaseLineRow[] = lineRows.map(lr => ({
        id: id("purchaseLine", lr.id), purchaseId: id("purchase", lr.purchase_id), lineNo: integerValue(lr.line_no),
        skuId: id("sku", lr.sku_id), quantity: quantityFromSql(lr.quantity), unitPrice: moneyFromSql(lr.unit_price),
        lineAmount: moneyFromSql(lr.line_amount), isCurrent: booleanValue(lr.is_current),
        snapshot: {
          productCode: nullableString(lr.product_code_snapshot), productName: nullableString(lr.product_name_snapshot),
          colorName: nullableString(lr.color_name_snapshot), fitName: nullableString(lr.fit_name_snapshot),
          sizeName: nullableString(lr.size_name_snapshot), barcode: nullableString(lr.barcode_snapshot),
        },
      }));
      const { catalog, categorySummary } = await readPurchaseCatalog(query, lines);
      return {
        document: { header, lines },
        stockBasis: choice(r.stock_basis, ["RUNTIME_LEDGER", "CUTOFF_HISTORY"] as const),
        references: {
          supplierCode: stringValue(r.supplier_code), supplierName: stringValue(r.supplier_name),
          warehouseName: stringValue(r.warehouse_name), hallName: stringValue(r.hall_name),
          responsibleName: nullableString(r.responsible_name), createdByName: nullableString(r.created_by_name),
          approvedByName: nullableString(r.approved_by_name),
        },
        catalog,
        categorySummary,
      };
    });
  }
  async readHistory(read: PurchaseQueryContext<PurchaseHistoryQuery>): Promise<PurchaseHistoryPage> {
    return this.snapshot(read, async query => {
      const exists = await query("SELECT id FROM naijue_erp.purchase_header WHERE id = $1::uuid", [read.parameters.purchaseId]);
      requireDomain(exists.rows.length === 1, "DOCUMENT_NOT_FOUND", "进货单不存在");
      const exactTotal = bigintVal((await query(`SELECT COUNT(*)::text AS exact_total FROM naijue_erp.audit_change
        WHERE object_type = 'PURCHASE' AND object_id = $1::uuid AND action IN ('SAVE','APPROVE','UNAPPROVE','VOID')`, [read.parameters.purchaseId])).rows[0]!.exact_total);
      const offset = String((read.parameters.page - 1) * read.parameters.pageSize);
      const rows = (await query(`SELECT a.id, a.operation_id, a.actor_account_id, s.name AS actor_name, a.action,
        ${stamp("a.occurred_at")} AS occurred_at, a.old_version, a.new_version
        FROM naijue_erp.audit_change a
        LEFT JOIN naijue_erp.user_account ua ON ua.id = a.actor_account_id
        LEFT JOIN naijue_erp.staff s ON s.id = ua.staff_id
        WHERE a.object_type = 'PURCHASE' AND a.object_id = $1::uuid AND a.action IN ('SAVE','APPROVE','UNAPPROVE','VOID')
        ORDER BY a.occurred_at DESC, a.id DESC LIMIT $2 OFFSET $3::bigint`, [read.parameters.purchaseId, read.parameters.pageSize, offset])).rows;
      return {
        ...read.parameters, exactTotal,
        items: rows.map(r => ({
          id: id("audit", r.id), operationId: id("operation", r.operation_id),
          actorAccountId: id("account", r.actor_account_id), actorName: nullableString(r.actor_name),
          action: choice(r.action, ["SAVE", "APPROVE", "UNAPPROVE", "VOID"] as const),
          occurredAt: stringValue(r.occurred_at),
          oldVersion: r.old_version === null ? null : versionFromSql(r.old_version),
          newVersion: versionFromSql(r.new_version),
        })),
      };
    });
  }
  async readWarehouses(read: PurchaseQueryContext<TransferWarehouseQuery>): Promise<TransferWarehousePage> {
    const params = read.parameters;
    return this.snapshot(read, query => this.cached(query, "pur:wh", JSON.stringify(params), async () => {
      const values: unknown[] = [];
      const clauses = ["w.enabled = true", "wh.enabled = true"];
      if (params.search) {
        values.push(params.search);
        const s = `$${values.length}`;
        clauses.push(`(strpos(w.name, ${s}) > 0 OR strpos(wh.name, ${s}) > 0)`);
      }
      if (params.selectedIds.length) {
        values.push([...params.selectedIds]);
        clauses.push(`w.id = ANY($${values.length}::uuid[])`);
      }
      const from = `FROM naijue_erp.warehouse w JOIN naijue_erp.hall wh ON wh.id = w.hall_id WHERE ${clauses.join(" AND ")}`;
      const exactTotal = bigintVal((await query(`SELECT COUNT(*)::text AS exact_total ${from}`, values)).rows[0]!.exact_total);
      const limitIdx = values.push(params.pageSize);
      const offsetIdx = values.push(String((params.page - 1) * params.pageSize));
      const rows = (await query(`SELECT w.id, w.name, w.hall_id, wh.name AS hall_name, w.enabled, wh.enabled AS hall_enabled ${from}
        ORDER BY CASE WHEN w.name = '多立方总仓' THEN 0 WHEN w.name = '杭州多立方总仓' THEN 1 WHEN strpos(w.name, '多立方总仓') > 0 THEN 2 WHEN strpos(w.name, '总仓') > 0 THEN 3 ELSE 4 END, w.name, w.id LIMIT $${limitIdx} OFFSET $${offsetIdx}::bigint`, values)).rows;
      return {
        page: params.page, pageSize: params.pageSize, exactTotal,
        items: rows.map(r => ({
          id: id("warehouse", r.id), name: stringValue(r.name), hallId: id("hall", r.hall_id),
          hallName: stringValue(r.hall_name), enabled: booleanValue(r.enabled), hallEnabled: booleanValue(r.hall_enabled),
        })),
      };
    }));
  }
  async readProductDefaults(read: PurchaseQueryContext<PurchaseProductDefaultsQuery>): Promise<PurchaseProductDefaultsResult> {
    return this.snapshot(read, async query => {
      const rows = (await query(`SELECT p.id AS product_id, p.purchase_price::text AS purchase_price,
        p.supplier_id, sp.name AS supplier_name, sp.enabled AS supplier_enabled
        FROM naijue_erp.product p
        LEFT JOIN naijue_erp.supplier sp ON sp.id = p.supplier_id
        WHERE p.id = ANY($1::uuid[]) AND p.deleted_at IS NULL`, [[...read.parameters.productIds]])).rows;
      return {
        items: rows.map(r => ({
          productId: id("product", r.product_id),
          purchasePrice: nullableString(r.purchase_price),
          supplierId: nullableId("supplier", r.supplier_id),
          supplierName: nullableString(r.supplier_name),
          supplierEnabled: r.supplier_enabled === null ? null : booleanValue(r.supplier_enabled),
        })),
      };
    });
  }
  async readResponsibleStaff(read: PurchaseQueryContext<PurchaseResponsibleStaffQuery>): Promise<PurchaseResponsibleStaffPage> {
    const params = read.parameters;
    return this.snapshot(read, async query => {
      const values: unknown[] = [];
      const clauses = ["s.employment_status = '在职'", "s.roles && ARRAY['ADMIN', 'WAREHOUSE']::text[]"];
      if (params.search) {
        values.push(params.search);
        clauses.push(`strpos(lower(s.name), lower($${values.length}::text)) > 0`);
      }
      const from = `FROM naijue_erp.staff s WHERE ${clauses.join(" AND ")}`;
      const exactTotal = bigintVal((await query(`SELECT COUNT(*)::text AS exact_total ${from}`, values)).rows[0]!.exact_total);
      const actorIdx = values.push(read.actor.accountId);
      const limitIdx = values.push(params.pageSize);
      const offsetIdx = values.push(String((params.page - 1) * params.pageSize));
      const rows = (await query(`SELECT s.id, s.name ${from}
        ORDER BY CASE WHEN EXISTS (SELECT 1 FROM naijue_erp.user_account ua WHERE ua.id = $${actorIdx}::uuid AND ua.staff_id = s.id) THEN 0 ELSE 1 END,
          CASE WHEN 'ADMIN' = ANY(s.roles) THEN 0 ELSE 1 END,
          s.name ASC, s.id ASC
        LIMIT $${limitIdx} OFFSET $${offsetIdx}::bigint`, values)).rows;
      return {
        page: params.page,
        pageSize: params.pageSize,
        exactTotal,
        items: rows.map(r => ({ id: id("staff", r.id), name: stringValue(r.name) })),
      };
    });
  }
}
