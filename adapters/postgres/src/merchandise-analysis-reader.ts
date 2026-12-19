import { DispatchReferenceError } from "../../../packages/application/src/dispatch-reference-contracts.ts";
import {
  categoryGroups, type AnalysisListFilter, type AnalysisMeta, type AnalysisProduct, type AnalysisQuery, type Option,
} from "../../../packages/application/src/merchandise-analysis-contracts.ts";
import {
  amount, analysisContext, assessCapacity, buildAnalysisList, computeCategoryBenchmarks, decorateItemWithBenchmark,
  moneyCents, resolveCategoryGroup, resolveHallCity, safeSales, sumStock,
} from "../../../packages/application/src/merchandise-analysis-engine.ts";
import {
  colorFitKey, emptyHallFacts, projectProduct, type ProductFacts,
} from "../../../packages/application/src/merchandise-analysis-projection.ts";
import { salesNetLinesCte } from "./dispatch-sales-net.ts";
import type { PgQuery } from "./pg-transactions.ts";

type Source = { warehouseId: string | null; warehouseName: string; hallId: string | null };
type Row = Record<string, unknown>;
const maxStock = BigInt(Number.MAX_SAFE_INTEGER);
function stockQuantity(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value !== "bigint" && (typeof value !== "string" || !/^-?\d+$/.test(value))) return null;
  const qty = BigInt(value);
  return qty >= -maxStock && qty <= maxStock ? Number(qty) : null;
}
function saleInteger(value: unknown): bigint {
  if (value == null) return 0n;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^-?\d+(?:\.0+)?$/.test(value)) return BigInt(value.split(".")[0]!);
  throw new DispatchReferenceError("INVALID_SALES_VALUE", "销售数据无法精确读取", 422);
}
const group = (r: Row) => resolveCategoryGroup(String(r.category_name), String(r.parent_name ?? ""));

export async function readAnalysisMeta(q: PgQuery, src: Source, canViewProfit: boolean): Promise<AnalysisMeta> {
  const halls = await q(`SELECT id, name FROM naijue_erp.hall
    WHERE enabled AND id IS DISTINCT FROM $1::uuid ORDER BY name, id`, [src.hallId]);
  const seasons = await q(`SELECT id, name FROM naijue_erp.season
    ORDER BY array_position(ARRAY['春','夏','秋','冬'], name), display_order, id`);
  return { sourceWarehouseId: src.warehouseId, sourceWarehouseName: src.warehouseName, canViewProfit, categoryGroups,
    halls: halls.rows.map(r => ({ hallId: String(r.id), hallName: String(r.name), city: resolveHallCity(String(r.name)) })),
    seasons: seasons.rows.map(r => ({ id: String(r.id), name: String(r.name) })) };
}

function resolveSeasons(raw: readonly string[], options: readonly Option[]): string[] {
  return raw.map(value => {
    const option = options.find(s => s.id === value.toLowerCase() || s.name === value);
    if (!option) throw new DispatchReferenceError("INVALID_SEASON", "季节不在系统字典内");
    return option.id;
  });
}

async function catalog(q: PgQuery, meta: AnalysisMeta, productId: string | null, filter?: AnalysisListFilter) {
  const keyword = filter?.keyword ?? "";
  const seasons = keyword ? [] : resolveSeasons(filter?.seasonIds ?? [], meta.seasons);
  const products = await q(`/* analysis:catalog */
    SELECT p.id, p.product_code, p.name, p.year, sup.name AS supplier_name, p.size_group_id, p.season_ids, p.retail_price,
           COALESCE(NULLIF(pcs.avg_purchase_cost, 0), NULLIF(pcs.latest_purchase_cost, 0),
                    NULLIF(pcs.reference_cost, 0), NULLIF(p.purchase_price, 0)) AS fallback_cost,
           COALESCE(NULLIF(p.purchase_price, 0), NULLIF(pcs.avg_purchase_cost, 0), NULLIF(pcs.latest_purchase_cost, 0), NULLIF(pcs.reference_cost, 0)) AS cost, pc.name AS category_name, parent.name AS parent_name,
           (SELECT COUNT(DISTINCT s.fit_id) >= 2 FROM naijue_erp.sku s WHERE s.product_id = p.id AND s.enabled) AS dual
    FROM naijue_erp.product p
    JOIN naijue_erp.product_category pc ON pc.id = p.category_id
    LEFT JOIN naijue_erp.product_category parent ON parent.id = pc.parent_id
    LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id = p.id
    LEFT JOIN naijue_erp.supplier sup ON sup.id = p.supplier_id
    WHERE p.deleted_at IS NULL AND ($1::uuid IS NULL OR p.id = $1)
      AND ($2::text = '' OR strpos(lower(p.product_code), lower($2)) > 0 OR strpos(lower(p.name), lower($2)) > 0)
      AND (cardinality($3::uuid[]) = 0 OR p.season_ids && $3::uuid[])`,
    [productId, keyword, seasons]);
  const result = new Map<string, ProductFacts>();
  for (const r of products.rows) {
    const catGroup = group(r);
    if (!keyword && !productId && catGroup === "other") continue;
    const id = String(r.id);
    const ids = new Set(r.season_ids as string[] | null);
    const costCents = moneyCents(r.cost);
    result.set(id, { base: { productId: id, productCode: String(r.product_code), productName: String(r.name),
      categoryName: String(r.category_name), catGroup, year: r.year == null ? null : Number(r.year), supplierName: r.supplier_name ? String(r.supplier_name) : null, sizeGroupId: String(r.size_group_id), isDualFit: Boolean(r.dual),
      seasons: meta.seasons.filter(s => ids.has(s.id)), cost: amount(costCents), retailPrice: amount(moneyCents(r.retail_price)) },
      costCents, fallbackCostCents: moneyCents(r.fallback_cost),
      wh: new Map(), halls: new Map(), specs: new Map(), soldByColorFit: new Map() });
  }
  return result;
}

// 复用调配仓储的零库存证明。普通仓逐仓核准，特卖库存独立统计。
export function analysisSkuSql(fastZeroScopeCtes: (filter: string) => string, isExplicitZeroSql: (wh: string, sku: string) => string) {
  const verifiedSum = (scope: string) => `CASE WHEN BOOL_AND(CASE WHEN ib.quantity IS NOT NULL THEN true
      ELSE ${isExplicitZeroSql("w.id", "k.id")} IS TRUE END) FILTER (WHERE ${scope})
      THEN SUM(COALESCE(ib.quantity, 0)) FILTER (WHERE ${scope}) END`;
  return `WITH ${fastZeroScopeCtes("p0.id = ANY($4::uuid[])")}, ${salesNetLinesCte("analysis")},
  classified AS (
    SELECT sn.*, w.name LIKE '%特卖%' AS outlet,
           COALESCE((sh.customer_id = h.default_customer_id OR c.name LIKE '%零售%' OR c.code LIKE 'AC-05-%')
             AND NOT (sh.stock_basis = 'CUTOFF_HISTORY' AND NOT EXISTS (
               SELECT 1 FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = sh.id
             )), false) AS retail
    FROM sales_net_lines sn
    JOIN naijue_erp.sales_header sh ON sh.id = sn.sales_id
    JOIN naijue_erp.hall h ON h.id = sn.hall_id
    JOIN naijue_erp.customer c ON c.id = sh.customer_id
    JOIN naijue_erp.warehouse w ON w.id = sh.warehouse_id
    WHERE sn.product_id = ANY($4::uuid[])
  ),
  sales AS (
    SELECT hall_id, sku_id,
           (SUM(quantity) FILTER (WHERE NOT outlet))::text AS sold,
           (SUM(quantity) FILTER (WHERE outlet))::text AS outlet_sold,
           (SUM(quantity) FILTER (WHERE NOT outlet AND retail))::text AS retail_sold,
           (SUM(net_line_amt * 100) FILTER (WHERE NOT outlet AND retail))::text AS retail_cents,
           (SUM(net_line_amt * 100) FILTER (WHERE NOT outlet))::text AS revenue_cents,
           (CASE WHEN $5 THEN SUM((net_line_amt - COALESCE(snapshot_cost,0)) * 100) FILTER (WHERE NOT outlet) END)::text AS before_fallback,
           BOOL_OR(needs_fallback) FILTER (WHERE NOT outlet) AS needs_fallback,
           (CASE WHEN $5 THEN SUM(fallback_qty) FILTER (WHERE NOT outlet) END)::text AS fallback_qty
    FROM classified GROUP BY hall_id, sku_id
  ),
  warehouses AS (
    SELECT w.id, CASE WHEN w.id = $6::uuid THEN NULL ELSE w.hall_id END AS hall_id,
           w.id IS DISTINCT FROM $6 AND w.name LIKE '%特卖%' AS outlet
    FROM naijue_erp.warehouse w
    JOIN naijue_erp.hall wh ON wh.id = w.hall_id AND wh.enabled
    WHERE w.enabled AND (w.id = $6 OR w.hall_id = ANY($3::uuid[]))
  ),
  hall_stock AS (
    SELECT w.hall_id, k.id AS sku_id,
           ${verifiedSum("NOT w.outlet")} AS qty, ${verifiedSum("w.outlet")} AS outlet_stock,
           COUNT(*) FILTER (WHERE w.outlet) > 0 AS has_outlet,
           BOOL_OR(NOT w.outlet AND COALESCE(ib.quantity, 0) < 0) AS has_neg
    FROM naijue_erp.sku k CROSS JOIN warehouses w
    LEFT JOIN naijue_erp.inventory_balance ib ON ib.warehouse_id = w.id AND ib.sku_id = k.id
    WHERE k.product_id = ANY($4::uuid[])
    GROUP BY w.hall_id, k.id
  ),
  stock AS (
    SELECT sku_id, CAST(MAX(qty) FILTER (WHERE hall_id IS NULL) AS text) AS wh_qty,
           jsonb_object_agg(hall_id, CAST(qty AS text)) FILTER (WHERE hall_id IS NOT NULL AND qty IS NOT NULL) AS quantities,
           jsonb_object_agg(hall_id, CAST(outlet_stock AS text)) FILTER (WHERE hall_id IS NOT NULL AND has_outlet) AS outlets,
           jsonb_object_agg(hall_id, 1) FILTER (WHERE hall_id IS NOT NULL AND has_neg) AS neg_halls,
           BOOL_OR(qty IS NULL OR qty <> 0 OR has_neg) AS has_stock_scope,
           BOOL_OR(has_outlet AND (outlet_stock IS NULL OR outlet_stock <> 0)) AS has_outlet_scope
    FROM hall_stock GROUP BY sku_id
  ),
  sold_by_sku AS (
    SELECT sku_id, jsonb_agg(sales) AS hall_sales FROM sales GROUP BY sku_id
  )
  SELECT st.wh_qty, st.quantities, st.outlets, st.neg_halls, d.hall_sales, k.id AS sku_id, k.product_id, k.color_id, k.fit_id, k.size_id, k.enabled,
         c.name AS color_name, f.name AS fit_name, COALESCE(st.has_stock_scope, false) AS in_stock_scope,
         (p.enabled AND k.enabled AND c.enabled AND f.enabled
          AND EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id AND m.size_id = k.size_id)) AS transferable
  FROM naijue_erp.sku k
  JOIN naijue_erp.product p ON p.id = k.product_id
  JOIN naijue_erp.color c ON c.id = k.color_id
  JOIN naijue_erp.fit f ON f.id = k.fit_id
  LEFT JOIN stock st ON st.sku_id = k.id
  LEFT JOIN sold_by_sku d ON d.sku_id = k.id
  WHERE k.product_id = ANY($4::uuid[]) AND (k.enabled OR COALESCE(st.has_stock_scope, false) OR COALESCE(st.has_outlet_scope, false) OR d.sku_id IS NOT NULL)
  ORDER BY k.product_id, c.name, k.color_id, f.name, k.fit_id, k.size_id`;
}

function hallFacts(p: ProductFacts, id: string) {
  const h = p.halls.get(id) ?? emptyHallFacts();
  p.halls.set(id, h);
  return h;
}
function spec(r: Row) {
  return { transferable: r.transferable === true, skuId: String(r.sku_id), colorId: String(r.color_id), fitId: String(r.fit_id), sizeId: String(r.size_id) };
}

async function loadFacts(q: PgQuery, meta: AnalysisMeta, query: AnalysisQuery, products: Map<string, ProductFacts>, skuSql: string,
  labels?: { productId?: string; colors: Map<string, string>; fits: Map<string, string> }) {
  if (!products.size) return;
  const halls = meta.halls.map(h => h.hallId);
  const ids = [...products.keys()];
  const rows = await q(skuSql, [query.startDate, query.endDate, halls, ids, query.canViewProfit, meta.sourceWarehouseId]);
  const outletValues = new Map<ReturnType<typeof emptyHallFacts>, (number | null)[]>();
  for (const r of rows.rows) {
    const pid = String(r.product_id);
    const p = products.get(pid)!;
    const id = String(r.sku_id);
    const s = spec(r);
    if (r.enabled || r.in_stock_scope) {
      p.specs.set(id, s);
      if (labels && (!labels.productId || labels.productId === pid)) {
        labels.colors.set(s.colorId, String(r.color_name));
        labels.fits.set(s.fitId, String(r.fit_name));
      }
    }
    const whQty = stockQuantity(r.wh_qty);
    if (whQty !== null) p.wh.set(id, whQty);
    // 仅核准的键入表，缺键一直保留为未知。按 SKU 返回，避免每个厅重复传输整行规格。
    for (const [hall, raw] of Object.entries(r.quantities ?? {})) {
      const qty = stockQuantity(raw);
      if (qty !== null) hallFacts(p, hall).stock.set(id, qty);
    }
    for (const [hall, raw] of Object.entries(r.outlets ?? {})) {
      const h = hallFacts(p, hall);
      const list = outletValues.get(h) ?? [];
      list.push(stockQuantity(raw));
      outletValues.set(h, list);
    }
    for (const hall of Object.keys((r.neg_halls as Record<string, unknown> | null) ?? {})) {
      const h = hallFacts(p, hall);
      h.hasWarehouseNeg = true;
      (h.negSkus ??= new Set()).add(id);
    }
    for (const sale of (r.hall_sales as Row[] | null) ?? []) {
      const h = hallFacts(p, String(sale.hall_id));
      if (sale.sold != null) {
        const sold = saleInteger(sale.sold);
        h.sold.set(id, sold);
        // 同色同版的历史销量包含已停用且无余额的规格，与库存矩阵独立。
        const key = colorFitKey(s);
        p.soldByColorFit.set(key, (p.soldByColorFit.get(key) ?? 0n) + sold);
      }
      h.outletSold += saleInteger(sale.outlet_sold);
      h.retailSold += saleInteger(sale.retail_sold);
      h.retailCents += saleInteger(sale.retail_cents);
      h.revenueCents += saleInteger(sale.revenue_cents);
      const fallback = saleInteger(sale.fallback_qty);
      if (!query.canViewProfit || (sale.needs_fallback && p.fallbackCostCents == null)) h.marginCents = null;
      else if (h.marginCents !== null) h.marginCents += saleInteger(sale.before_fallback) - fallback * (p.fallbackCostCents ?? 0n);
    }
  }
  for (const [h, list] of outletValues) h.outletStock = sumStock(list);

  const trends = await q(`/* analysis:trends */
    WITH trend_orders AS (
      SELECT sh.id AS sales_id, sh.hall_id, sh.business_date, GREATEST(0, COALESCE(sh.order_discount, 0) - SUM(COALESCE(sl.allocated_discount, 0))) AS unalloc_discount,
             SUM(CASE WHEN sl.allocated_discount IS NULL AND sl.line_amount > 0 THEN sl.line_amount ELSE 0 END) AS unalloc_pos_sum,
             SUM(CASE WHEN sl.allocated_discount IS NULL THEN ABS(sl.line_amount) ELSE 0 END) AS unalloc_abs_sum, COUNT(*) FILTER (WHERE sl.allocated_discount IS NULL) AS unalloc_line_count
      FROM naijue_erp.sales_header sh JOIN naijue_erp.sales_line sl ON sl.sales_id = sh.id AND sl.is_current = true JOIN naijue_erp.warehouse w ON w.id = sh.warehouse_id AND w.name NOT LIKE '%特卖%'
      WHERE sh.status = 'APPROVED' AND sh.hall_id = ANY($4::uuid[]) AND (sh.business_date BETWEEN $1::date - 59 AND $1 OR sh.business_date BETWEEN $2::date AND $3::date OR sh.business_date BETWEEN $6::date - 59 AND $6)
        AND EXISTS (SELECT 1 FROM naijue_erp.sales_line hit JOIN naijue_erp.sku k ON k.id = hit.sku_id WHERE hit.sales_id = sh.id AND hit.is_current AND k.product_id = ANY($5::uuid[]))
      GROUP BY sh.id, sh.hall_id, sh.business_date, sh.order_discount
    ), trend_raw AS (
      SELECT ot.sales_id, ot.hall_id, ot.business_date, s.product_id, SUM(CASE WHEN COALESCE(sl.is_gift, false) THEN 0 ELSE sl.quantity END)::numeric AS quantity,
             COUNT(*) FILTER (WHERE NOT COALESCE(sl.is_gift, false)) > 0 AS has_non_gift,
             SUM(sl.line_amount - COALESCE(sl.allocated_discount, 0)) AS base_net_amt, ot.unalloc_discount,
             CASE WHEN ot.unalloc_discount > 0 AND ot.unalloc_pos_sum > 0 THEN SUM(CASE WHEN sl.allocated_discount IS NULL AND sl.line_amount > 0 THEN sl.line_amount ELSE 0 END)
                  WHEN ot.unalloc_discount > 0 AND ot.unalloc_abs_sum > 0 THEN SUM(CASE WHEN sl.allocated_discount IS NULL THEN ABS(sl.line_amount) ELSE 0 END)
                  WHEN ot.unalloc_discount > 0 AND ot.unalloc_line_count > 0 THEN (COUNT(*) FILTER (WHERE sl.allocated_discount IS NULL))::numeric ELSE 0::numeric END AS alloc_weight,
             CASE WHEN ot.unalloc_discount > 0 AND ot.unalloc_pos_sum > 0 THEN ot.unalloc_pos_sum WHEN ot.unalloc_discount > 0 AND ot.unalloc_abs_sum > 0 THEN ot.unalloc_abs_sum
                  WHEN ot.unalloc_discount > 0 AND ot.unalloc_line_count > 0 THEN ot.unalloc_line_count::numeric ELSE 0::numeric END AS alloc_total
      FROM trend_orders ot JOIN naijue_erp.sales_line sl ON sl.sales_id = ot.sales_id AND sl.is_current = true JOIN naijue_erp.sku s ON s.id = sl.sku_id
      GROUP BY ot.sales_id, ot.hall_id, ot.business_date, ot.unalloc_discount, ot.unalloc_pos_sum, ot.unalloc_abs_sum, ot.unalloc_line_count, s.product_id
    ), trend_net AS (
      SELECT hall_id, business_date, product_id, quantity, has_non_gift, base_net_amt - CASE WHEN unalloc_discount > 0 AND alloc_total > 0
             THEN div(SUM(alloc_weight) OVER (PARTITION BY sales_id ORDER BY product_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) * unalloc_discount * 200 + alloc_total, 2 * alloc_total) * 0.01::numeric
                - div((SUM(alloc_weight) OVER (PARTITION BY sales_id ORDER BY product_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) - alloc_weight) * unalloc_discount * 200 + alloc_total, 2 * alloc_total) * 0.01::numeric ELSE 0 END AS net_amt
      FROM trend_raw
    )
    SELECT product_id, hall_id,
      SUM(quantity) FILTER (WHERE business_date BETWEEN $1::date - 59 AND $1) AS sold60d, SUM(quantity) FILTER (WHERE business_date BETWEEN $6::date - 59 AND $6) AS live_sold60d,
      SUM(quantity) FILTER (WHERE business_date BETWEEN $1::date - 29 AND $1) AS sold30d, SUM(quantity) FILTER (WHERE business_date BETWEEN $1::date - 59 AND $1::date - 30) AS prev_sold30d,
      (SUM(net_amt * 100) FILTER (WHERE business_date BETWEEN $1::date - 29 AND $1))::text AS rev30d_cents, (SUM(net_amt * 100) FILTER (WHERE business_date BETWEEN $1::date - 59 AND $1::date - 30))::text AS prev_rev30d_cents,
      SUM(quantity) FILTER (WHERE business_date BETWEEN $1::date - 13 AND $1) AS recent, SUM(quantity) FILTER (WHERE business_date BETWEEN $1::date - 27 AND $1::date - 14) AS previous,
      SUM(quantity) FILTER (WHERE has_non_gift AND business_date BETWEEN $2::date AND $3::date) AS ly, (SUM(net_amt * 100) FILTER (WHERE has_non_gift AND business_date BETWEEN $2::date AND $3::date))::text AS ly_rev_cents
    FROM trend_net WHERE product_id = ANY($5::uuid[]) GROUP BY product_id, hall_id`, [query.endDate, query.lyStart, query.lyEnd, halls, ids, query.today]);
  for (const r of trends.rows) {
    const h = hallFacts(products.get(String(r.product_id))!, String(r.hall_id));
    h.sold60d = safeSales(saleInteger(r.sold60d));
    if (r.live_sold60d !== undefined) h.liveSold60d = safeSales(saleInteger(r.live_sold60d));
    h.sold30d = saleInteger(r.sold30d); h.prevSold30d = saleInteger(r.prev_sold30d);
    h.rev30dCents = saleInteger(r.rev30d_cents); h.prevRev30dCents = saleInteger(r.prev_rev30d_cents);
    h.sold14d = saleInteger(r.recent); h.prev14d = saleInteger(r.previous);
    h.lySold = r.ly == null ? null : saleInteger(r.ly); h.lyRevCents = r.ly == null ? null : saleInteger(r.ly_rev_cents);
  }
  const arrivals = await q(`/* analysis:arrivals */
    WITH arrivals AS (
      SELECT s.product_id, tw.hall_id, th.business_date, false AS is_sale
      FROM naijue_erp.transfer_header th
      JOIN naijue_erp.transfer_line tl ON tl.transfer_id = th.id AND tl.is_current AND tl.quantity > 0
      JOIN naijue_erp.sku s ON s.id = tl.sku_id
      JOIN naijue_erp.warehouse tw ON tw.id = th.to_warehouse_id AND tw.name NOT LIKE '%特卖%'
      JOIN naijue_erp.warehouse fw ON fw.id = th.from_warehouse_id AND fw.hall_id <> tw.hall_id
      WHERE th.status = 'APPROVED' AND tw.hall_id = ANY($1::uuid[]) AND s.product_id = ANY($2::uuid[])
      UNION ALL
      SELECT s.product_id, w.hall_id, ph.business_date, false AS is_sale
      FROM naijue_erp.purchase_header ph
      JOIN naijue_erp.purchase_line pl ON pl.purchase_id = ph.id AND pl.is_current AND pl.quantity > 0
      JOIN naijue_erp.sku s ON s.id = pl.sku_id
      JOIN naijue_erp.warehouse w ON w.id = ph.warehouse_id AND w.name NOT LIKE '%特卖%'
      WHERE ph.status = 'APPROVED' AND w.hall_id = ANY($1::uuid[]) AND s.product_id = ANY($2::uuid[])
      UNION ALL
      SELECT s.product_id, sh.hall_id, NULL::date AS business_date, true AS is_sale
      FROM naijue_erp.sales_header sh
      JOIN naijue_erp.sales_line sl ON sl.sales_id = sh.id AND sl.is_current
      JOIN naijue_erp.sku s ON s.id = sl.sku_id
      JOIN naijue_erp.warehouse w ON w.id = sh.warehouse_id AND w.name NOT LIKE '%特卖%'
      WHERE sh.status = 'APPROVED' AND sh.hall_id = ANY($1::uuid[]) AND s.product_id = ANY($2::uuid[])
    )
    SELECT product_id, hall_id, MIN(business_date)::text AS first_date, MAX(business_date)::text AS last_date,
           BOOL_OR(is_sale) AS ever_sold
    FROM arrivals GROUP BY product_id, hall_id`, [halls, ids]);
  for (const r of arrivals.rows) {
    const h = hallFacts(products.get(String(r.product_id))!, String(r.hall_id));
    h.first = r.first_date == null ? null : String(r.first_date);
    h.last = r.last_date == null ? null : String(r.last_date);
    h.everSold = Boolean(r.ever_sold);
  }
}

export function analysisCapacitySql(
  zeroScopeSql: (productFilter?: string) => string,
  explicitZeroSql: (warehouseExpr: string, skuExpr: string) => string,
): string {
  const scope = zeroScopeSql("p0.category_id = ANY($1::uuid[])");
  return `/* analysis:capacity */
    WITH ${scope ? `${scope}, ` : ""}peers AS (
      SELECT s.id, s.product_id FROM naijue_erp.sku s
      JOIN naijue_erp.product p ON p.id = s.product_id AND p.deleted_at IS NULL
      WHERE p.category_id = ANY($1::uuid[])
    ), active_wh AS (
      SELECT id, hall_id FROM naijue_erp.warehouse
      WHERE enabled AND name NOT LIKE '%特卖%' AND hall_id = ANY($2::uuid[])
    ), sku_net AS (
      SELECT w.hall_id, k.product_id, k.id AS sku_id,
             BOOL_AND(ib.quantity IS NOT NULL OR ${explicitZeroSql("w.id", "k.id")}) AS complete,
             SUM(COALESCE(ib.quantity, 0)) AS qty
      FROM peers k CROSS JOIN active_wh w
      LEFT JOIN naijue_erp.inventory_balance ib ON ib.warehouse_id = w.id AND ib.sku_id = k.id
      GROUP BY w.hall_id, k.product_id, k.id
    ), prod_shelf AS (
      SELECT hall_id, product_id,
             BOOL_OR(complete AND qty > 0) AS confirmed,
             BOOL_OR(NOT complete) AS has_unknown
      FROM sku_net GROUP BY hall_id, product_id
    ), shelf AS (
      SELECT hall_id,
             COUNT(*) FILTER (WHERE confirmed) AS styles,
             COUNT(*) FILTER (WHERE NOT confirmed AND has_unknown) AS uncertain_styles
      FROM prod_shelf GROUP BY hall_id
    ), sales AS (
      SELECT sh.hall_id, SUM(sl.quantity) AS sold
      FROM naijue_erp.sales_header sh
      JOIN naijue_erp.sales_line sl ON sl.sales_id = sh.id AND sl.is_current AND NOT COALESCE(sl.is_gift, false)
      JOIN peers k ON k.id = sl.sku_id
      JOIN naijue_erp.warehouse w ON w.id = sh.warehouse_id AND w.name NOT LIKE '%特卖%'
      WHERE sh.hall_id = ANY($2::uuid[]) AND sh.status = 'APPROVED' AND sh.business_date BETWEEN $3::date - 29 AND $3
      GROUP BY sh.hall_id
    )
    SELECT * FROM shelf FULL JOIN sales USING (hall_id)`;
}

async function readCapacity(q: PgQuery, product: ProductFacts, halls: string[], today: string, capacitySql: string) {
  const categories = await q(`SELECT pc.id, pc.name AS category_name, parent.name AS parent_name
    FROM naijue_erp.product_category pc LEFT JOIN naijue_erp.product_category parent ON parent.id = pc.parent_id`);
  const ids = categories.rows.filter(r => group(r) === product.base.catGroup).map(r => r.id);
  const rows = await q(capacitySql, [ids, halls, today]);
  return new Map(rows.rows.map(r => [String(r.hall_id), assessCapacity(Number(r.styles ?? 0), safeSales(saleInteger(r.sold)), Number(r.uncertain_styles ?? 0))]));
}

export async function readAnalysisList(q: PgQuery, src: Source, filter: AnalysisListFilter, skuSql: string) {
  const meta = await readAnalysisMeta(q, src, filter.canViewProfit);
  analysisContext(filter, meta.halls);
  const products = await catalog(q, meta, null, filter);
  await loadFacts(q, meta, filter, products, skuSql);
  const allowReturn = src.warehouseId !== null;
  const items = [...products.values()].map(p => projectProduct(p, meta.halls, filter, src.warehouseName, false, allowReturn).listEntry);
  return buildAnalysisList(items, filter, meta.halls);
}

export async function readAnalysisProduct(
  q: PgQuery, src: Source, productId: string, query: AnalysisQuery, skuSql: string, capacitySql: string,
): Promise<AnalysisProduct | null> {
  const meta = await readAnalysisMeta(q, src, query.canViewProfit);
  const context = analysisContext(query, meta.halls);
  const allCatalog = await catalog(q, meta, null);
  const product = allCatalog.get(productId) ?? (await catalog(q, meta, productId)).get(productId);
  if (!product) return null;
  const peers = new Map<string, ProductFacts>([[productId, product]]);
  for (const [pid, pf] of allCatalog) if (pf.base.catGroup === product.base.catGroup) peers.set(pid, pf);
  const sizes = await q(`SELECT m.size_id, sz.name, m.display_order FROM naijue_erp.size_group_member m
    JOIN naijue_erp.size sz ON sz.id = m.size_id WHERE m.size_group_id = $1::uuid
    ORDER BY m.display_order, m.size_id`, [product.base.sizeGroupId]);
  const colors = new Map<string, string>(), fits = new Map<string, string>();
  await loadFacts(q, meta, query, peers, skuSql, { productId, colors, fits });
  const allowReturn = src.warehouseId !== null;
  const peerEntries = [...peers.values()].map(pf => projectProduct(pf, meta.halls, query, src.warehouseName, false, allowReturn).listEntry);
  const bench = computeCategoryBenchmarks(peerEntries, product.base.catGroup === "other", query.canViewProfit, Boolean(query.hallId)).get(product.base.catGroup) ?? null;
  const { item: rawItem, routes, matrix, stocked, unstocked } = projectProduct(product, meta.halls, query, src.warehouseName, true, allowReturn);
  const { item } = decorateItemWithBenchmark(rawItem, query.periodDays, bench, query.canViewProfit, query.today);
  const capacity = unstocked.length
    ? await readCapacity(q, product, unstocked.map(h => h.hallId), query.today, capacitySql) : null;
  const options = (values: Map<string, string>) => [...values].map(([id, name]) => ({ id, name }));
  return { ...context, ...item, sourceWarehouseId: src.warehouseId, sourceWarehouseName: src.warehouseName,
    colors: options(colors), fits: options(fits),
    sizeColumns: sizes.rows.map(r => ({ sizeId: String(r.size_id), sizeName: String(r.name), displayOrder: Number(r.display_order) })),
    matrix, routes, halls: stocked,
    unstockedHalls: unstocked.map(h => ({ ...h, ...(capacity?.get(h.hallId) ?? assessCapacity(0, 0)) })) };
}
