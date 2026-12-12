import { DispatchReferenceError } from "../../../packages/application/src/dispatch-reference-contracts.ts";
import {
  categoryGroups, type AnalysisListFilter, type AnalysisMeta, type AnalysisProduct, type AnalysisQuery, type Option,
} from "../../../packages/application/src/merchandise-analysis-contracts.ts";
import {
  analysisContext, assessCapacity, buildAnalysisList, resolveCategoryGroup, resolveHallCity,
} from "../../../packages/application/src/merchandise-analysis-engine.ts";
import {
  emptyHallFacts, projectProduct, type ProductFacts,
} from "../../../packages/application/src/merchandise-analysis-projection.ts";
import { salesNetLinesCte } from "./dispatch-sales-net.ts";
import type { PgQuery } from "./pg-transactions.ts";

type Source = { warehouseId: string | null; warehouseName: string; hallId: string | null };
type Row = Record<string, unknown>;
const nullable = (n: unknown) => n == null ? null : Number(n);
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
    SELECT p.id, p.product_code, p.name, p.size_group_id, p.season_id, p.season_ids, p.retail_price,
           COALESCE(p.purchase_price, pcs.avg_purchase_cost) AS cost, pc.name AS category_name, parent.name AS parent_name,
           (SELECT COUNT(DISTINCT s.fit_id) >= 2 FROM naijue_erp.sku s WHERE s.product_id = p.id AND s.enabled) AS dual
    FROM naijue_erp.product p
    JOIN naijue_erp.product_category pc ON pc.id = p.category_id
    LEFT JOIN naijue_erp.product_category parent ON parent.id = pc.parent_id
    LEFT JOIN naijue_erp.product_cost_state pcs ON pcs.product_id = p.id
    WHERE p.deleted_at IS NULL AND ($1::uuid IS NULL OR p.id = $1)
      AND ($2::text = '' OR strpos(lower(p.product_code), lower($2)) > 0 OR strpos(lower(p.name), lower($2)) > 0)
      AND (cardinality($3::uuid[]) = 0 OR p.season_ids && $3::uuid[] OR p.season_id = ANY($3::uuid[]))`,
    [productId, keyword, seasons]);
  const result = new Map<string, ProductFacts>();
  for (const r of products.rows) {
    const catGroup = group(r);
    if (!keyword && !productId && catGroup === "other") continue;
    const id = String(r.id);
    const ids = new Set([r.season_id, ...((r.season_ids as string[] | null) ?? [])]);
    result.set(id, { base: { productId: id, productCode: String(r.product_code), productName: String(r.name),
      categoryName: String(r.category_name), catGroup, sizeGroupId: String(r.size_group_id), isDualFit: Boolean(r.dual),
      seasons: meta.seasons.filter(s => ids.has(s.id)), cost: nullable(r.cost), retailPrice: nullable(r.retail_price) },
      wh: new Map(), halls: new Map(), specs: new Map() });
  }
  return result;
}

// 库存只读正余额，按仓、SKU 截断。销售不限制仓库启用状态，以免漏掉历史特卖。
const skuSql = `WITH ${salesNetLinesCte("analysis")},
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
    WHERE NOT sn.is_gift AND sn.product_id = ANY($4::uuid[])
  ),
  sales AS (
    SELECT hall_id, sku_id,
           SUM(quantity) FILTER (WHERE NOT outlet) AS sold,
           SUM(quantity) FILTER (WHERE outlet) AS outlet_sold,
           SUM(quantity) FILTER (WHERE NOT outlet AND retail) AS retail_sold,
           SUM(net_line_amt * 100) FILTER (WHERE NOT outlet AND retail) AS retail_cents,
           CASE WHEN $5 THEN SUM((net_line_amt - COALESCE(snapshot_cost,0)) * 100) FILTER (WHERE NOT outlet) END AS before_fallback,
           CASE WHEN $5 THEN SUM(fallback_qty) FILTER (WHERE NOT outlet) END AS fallback_qty
    FROM classified GROUP BY hall_id, sku_id
  ),
  stock AS (
    SELECT CASE WHEN w.id = $6::uuid THEN NULL ELSE w.hall_id END AS hall_id, ib.sku_id,
           SUM(GREATEST(0, ib.quantity)) FILTER (WHERE w.id = $6 OR w.name NOT LIKE '%特卖%') AS qty,
           SUM(GREATEST(0, ib.quantity)) FILTER (WHERE w.id IS DISTINCT FROM $6 AND w.name LIKE '%特卖%') AS outlet_stock
    FROM naijue_erp.inventory_balance ib
    JOIN naijue_erp.warehouse w ON w.id = ib.warehouse_id AND w.enabled
    JOIN naijue_erp.sku s ON s.id = ib.sku_id AND s.enabled
    WHERE (w.id = $6 OR w.hall_id = ANY($3::uuid[])) AND s.product_id = ANY($4::uuid[]) AND ib.quantity > 0
    GROUP BY 1, ib.sku_id
  )
  SELECT f.*, k.product_id, k.color_id, k.fit_id, k.size_id, k.enabled
  FROM (SELECT * FROM stock FULL JOIN sales USING (hall_id, sku_id)) f
  JOIN naijue_erp.sku k ON k.id = f.sku_id
  ORDER BY k.product_id, k.color_id, k.fit_id, k.size_id`;

function hallFacts(p: ProductFacts, id: string) {
  const h = p.halls.get(id) ?? emptyHallFacts();
  p.halls.set(id, h);
  return h;
}
function spec(r: Row) {
  return { skuId: String(r.sku_id), colorId: String(r.color_id), fitId: String(r.fit_id), sizeId: String(r.size_id) };
}

async function loadFacts(q: PgQuery, meta: AnalysisMeta, query: AnalysisQuery, products: Map<string, ProductFacts>) {
  if (!products.size) return;
  const halls = meta.halls.map(h => h.hallId);
  const ids = [...products.keys()];
  const rows = await q(skuSql, [query.startDate, query.endDate, halls, ids, query.canViewProfit, meta.sourceWarehouseId]);
  for (const r of rows.rows) {
    const p = products.get(String(r.product_id))!;
    const id = String(r.sku_id);
    if (r.enabled) p.specs.set(id, spec(r));
    if (r.hall_id === null) {
      p.wh.set(id, Number(r.qty));
      continue;
    }
    const h = hallFacts(p, String(r.hall_id));
    h.stock.set(id, Number(r.qty ?? 0));
    h.sold.set(id, Number(r.sold ?? 0));
    h.outletStock += Number(r.outlet_stock ?? 0);
    h.outletSold += Number(r.outlet_sold ?? 0);
    h.retailSold += Number(r.retail_sold ?? 0);
    h.retailCents += Number(r.retail_cents ?? 0);
    const fallback = Number(r.fallback_qty ?? 0);
    if (!query.canViewProfit || (fallback !== 0 && p.base.cost === null)) h.marginCents = null;
    else if (h.marginCents !== null) h.marginCents += Number(r.before_fallback ?? 0) - fallback * Math.round((p.base.cost ?? 0) * 100);
  }

  const trends = await q(`/* analysis:trends */
    SELECT s.product_id, sh.hall_id,
      SUM(sl.quantity) FILTER (WHERE sh.business_date BETWEEN $1::date - 13 AND $1) AS recent,
      SUM(sl.quantity) FILTER (WHERE sh.business_date BETWEEN $1::date - 27 AND $1::date - 14) AS previous,
      SUM(sl.quantity) FILTER (WHERE sh.business_date BETWEEN $2::date AND $3::date) AS ly
    FROM naijue_erp.sales_header sh
    JOIN naijue_erp.sales_line sl ON sl.sales_id = sh.id AND sl.is_current AND NOT COALESCE(sl.is_gift, false)
    JOIN naijue_erp.sku s ON s.id = sl.sku_id
    JOIN naijue_erp.warehouse w ON w.id = sh.warehouse_id AND w.name NOT LIKE '%特卖%'
    WHERE sh.status = 'APPROVED' AND sh.hall_id = ANY($4::uuid[]) AND s.product_id = ANY($5::uuid[])
      AND (sh.business_date BETWEEN $1::date - 27 AND $1 OR sh.business_date BETWEEN $2 AND $3)
    GROUP BY s.product_id, sh.hall_id`, [query.endDate, query.lyStart, query.lyEnd, halls, ids]);
  for (const r of trends.rows) {
    const h = hallFacts(products.get(String(r.product_id))!, String(r.hall_id));
    h.sold14d = Number(r.recent ?? 0);
    h.prev14d = Number(r.previous ?? 0);
    h.lySold = nullable(r.ly);
  }
  const arrivals = await q(`/* analysis:arrivals */
    SELECT s.product_id, tw.hall_id, MIN(th.business_date)::text AS first_date, MAX(th.business_date)::text AS last_date
    FROM naijue_erp.transfer_header th
    JOIN naijue_erp.transfer_line tl ON tl.transfer_id = th.id AND tl.is_current AND tl.quantity > 0
    JOIN naijue_erp.sku s ON s.id = tl.sku_id
    JOIN naijue_erp.warehouse tw ON tw.id = th.to_warehouse_id AND tw.name NOT LIKE '%特卖%'
    JOIN naijue_erp.warehouse fw ON fw.id = th.from_warehouse_id AND fw.hall_id <> tw.hall_id
    WHERE th.status = 'APPROVED' AND tw.hall_id = ANY($1::uuid[]) AND s.product_id = ANY($2::uuid[])
    GROUP BY s.product_id, tw.hall_id`, [halls, ids]);
  for (const r of arrivals.rows) {
    const h = hallFacts(products.get(String(r.product_id))!, String(r.hall_id));
    h.first = String(r.first_date);
    h.last = String(r.last_date);
  }
}

async function readCapacity(q: PgQuery, product: ProductFacts, halls: string[], today: string) {
  const categories = await q(`SELECT pc.id, pc.name AS category_name, parent.name AS parent_name
    FROM naijue_erp.product_category pc LEFT JOIN naijue_erp.product_category parent ON parent.id = pc.parent_id`);
  const ids = categories.rows.filter(r => group(r) === product.base.catGroup).map(r => r.id);
  const rows = await q(`/* analysis:capacity */
    WITH peers AS (
      SELECT s.id, s.product_id, s.enabled FROM naijue_erp.sku s
      JOIN naijue_erp.product p ON p.id = s.product_id AND p.deleted_at IS NULL
      WHERE p.category_id = ANY($1::uuid[])
    ), shelf AS (
      SELECT w.hall_id, COUNT(DISTINCT k.product_id) AS styles
      FROM naijue_erp.inventory_balance ib
      JOIN peers k ON k.id = ib.sku_id AND k.enabled
      JOIN naijue_erp.warehouse w ON w.id = ib.warehouse_id AND w.enabled AND w.name NOT LIKE '%特卖%'
      WHERE ib.quantity > 0 AND w.hall_id = ANY($2::uuid[]) GROUP BY w.hall_id
    ), sales AS (
      SELECT sh.hall_id, SUM(sl.quantity) AS sold
      FROM naijue_erp.sales_header sh
      JOIN naijue_erp.sales_line sl ON sl.sales_id = sh.id AND sl.is_current AND NOT COALESCE(sl.is_gift, false)
      JOIN peers k ON k.id = sl.sku_id
      JOIN naijue_erp.warehouse w ON w.id = sh.warehouse_id AND w.name NOT LIKE '%特卖%'
      WHERE sh.hall_id = ANY($2::uuid[]) AND sh.status = 'APPROVED' AND sh.business_date BETWEEN $3::date - 29 AND $3
      GROUP BY sh.hall_id
    )
    SELECT * FROM shelf FULL JOIN sales USING (hall_id)`, [ids, halls, today]);
  return new Map(rows.rows.map(r => [String(r.hall_id), assessCapacity(Number(r.styles ?? 0), Number(r.sold ?? 0))]));
}

export async function readAnalysisList(q: PgQuery, src: Source, filter: AnalysisListFilter) {
  const meta = await readAnalysisMeta(q, src, filter.canViewProfit);
  analysisContext(filter, meta.halls);
  const products = await catalog(q, meta, null, filter);
  await loadFacts(q, meta, filter, products);
  const items = [...products.values()].map(p => projectProduct(p, meta.halls, filter, src.warehouseName, false).item);
  return buildAnalysisList(items, filter, meta.halls);
}

export async function readAnalysisProduct(
  q: PgQuery, src: Source, productId: string, query: AnalysisQuery,
): Promise<AnalysisProduct | null> {
  const meta = await readAnalysisMeta(q, src, query.canViewProfit);
  const context = analysisContext(query, meta.halls);
  const products = await catalog(q, meta, productId);
  const product = products.get(productId);
  if (!product) return null;
  const sizes = await q(`SELECT m.size_id, sz.name, m.display_order FROM naijue_erp.size_group_member m
    JOIN naijue_erp.size sz ON sz.id = m.size_id WHERE m.size_group_id = $1::uuid
    ORDER BY m.display_order, m.size_id`, [product.base.sizeGroupId]);
  const skus = await q(`SELECT s.id AS sku_id, s.color_id, c.name AS color_name, s.fit_id, f.name AS fit_name, s.size_id
    FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id
    LEFT JOIN naijue_erp.size_group_member m ON m.size_group_id = $2::uuid AND m.size_id = s.size_id
    WHERE s.product_id = $1::uuid AND s.enabled ORDER BY c.name, c.id, f.name, f.id, m.display_order, s.size_id`,
    [productId, product.base.sizeGroupId]);
  const colors = new Map<string, string>(), fits = new Map<string, string>();
  for (const r of skus.rows) {
    const s = spec(r);
    product.specs.set(s.skuId, s);
    colors.set(s.colorId, String(r.color_name));
    fits.set(s.fitId, String(r.fit_name));
  }
  await loadFacts(q, meta, query, products);
  const { item, routes, matrix, stocked, unstocked } = projectProduct(product, meta.halls, query, src.warehouseName);
  const capacity = unstocked.length
    ? await readCapacity(q, product, unstocked.map(h => h.hallId), query.today) : null;
  const options = (values: Map<string, string>) => [...values].map(([id, name]) => ({ id, name }));
  return { ...context, ...item, sourceWarehouseId: src.warehouseId, sourceWarehouseName: src.warehouseName,
    colors: options(colors), fits: options(fits),
    sizeColumns: sizes.rows.map(r => ({ sizeId: String(r.size_id), sizeName: String(r.name), displayOrder: Number(r.display_order) })),
    matrix, routes, halls: stocked,
    unstockedHalls: unstocked.map(h => ({ ...h, ...(capacity?.get(h.hallId) ?? assessCapacity(0, 0)) })) };
}
