import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { PostgresDispatchReferenceStore } from "../adapters/postgres/src/dispatch-reference-store.ts";
import type { PgPool } from "../adapters/postgres/src/pg-transactions.ts";
import { resolveAnalysisDates } from "../packages/application/src/merchandise-analysis-engine.ts";
import type { AnalysisListFilter } from "../packages/application/src/merchandise-analysis-contracts.ts";

const filter: AnalysisListFilter = {
  ...resolveAnalysisDates("custom", "2026-12-11T00:00:00Z", "2024-02-29", "2024-03-01"),
  canViewProfit: true, hallId: null, seasonIds: ["冬"], role: "best", catGroup: "all",
  keyword: "", pageSize: 20, page: 1, sortCol: "",
};

function fixture(options: { cost?: string | null; transferable?: boolean; unknown?: boolean; offset?: boolean } = {}) {
  const transactions: { sql: string; values: unknown[] }[][] = [];
  const pool: PgPool = {
    async connect() {
      const calls: typeof transactions[number] = [];
      transactions.push(calls);
      return {
        async query(sql, values = []) {
          calls.push({ sql, values });
          const rows = response(sql);
          return { rows, rowCount: rows.length };
        },
        release() {},
      };
    },
  };
  function response(sql: string): Record<string, unknown>[] {
    if (sql.includes("to_regclass")) return [{ exists: true }];
    if (sql.includes("FROM naijue_erp.replenishment_config")) return [{ id: "wh", name: "总仓", hall_id: "source", enabled: true }];
    if (sql.includes("FROM naijue_erp.hall")) return [{ id: "h1", name: "丁桥" }, { id: "h2", name: "余姚" }];
    if (sql.includes("FROM naijue_erp.season")) return [{ id: "winter", name: "冬" }, { id: "old", name: "秋" }];
    if (sql.includes("analysis:catalog")) return [{ id: "p", product_code: "P", name: "西裤", category_name: "西裤",
      parent_name: "西服", size_group_id: "g", cost: "10.25", fallback_cost: options.cost === undefined ? "10.25" : options.cost, season_id: "old", season_ids: ["winter"] }];
    if (sql.includes("sales_net_lines")) {
      const sku = { product_id: "p", sku_id: "k", enabled: true, transferable: options.transferable ?? true, size_id: "s", fit_id: "a", color_id: "c" };
      return [{ ...sku, wh_qty: "1", quantities: options.unknown ? null : { h1: 0, h2: 0 }, outlets: { h1: 7 },
        hall_sales: [{ hall_id: "h1", sold: 4, retail_sold: 3, retail_cents: 24000,
          before_fallback: 25000, needs_fallback: true, fallback_qty: options.offset ? 0 : 2, outlet_sold: 8 }] }];
    }
    if (sql.includes("analysis:trends")) return [{ product_id: "p", hall_id: "h1", recent: "4", sold30d: "6", previous: "2", ly: "0" }];
    if (sql.includes("analysis:arrivals")) return [{ product_id: "p", hall_id: "h1", first_date: "2026-11-01", last_date: "2026-12-10" }];
    if (sql.includes("analysis:capacity")) return [{ hall_id: "h2", styles: "6", sold: "3" }];
    if (sql.includes("FROM naijue_erp.product_category")) return [{ id: "pants", category_name: "西裤" }];
    return [];
  }
  return { store: new PostgresDispatchReferenceStore(pool), transactions };
}

test("三条分析读各持有一个只读快照，累计分、历史零销量与日期参数不丢失", async () => {
  const { store, transactions } = fixture();
  assert.equal((await store.getAnalysisMeta(false)).halls[0]?.city, "杭州");
  const list = await store.queryAnalysisList(filter);
  const product = await store.getAnalysisProduct("p", filter);
  assert.equal(transactions.length, 3);
  for (const tx of transactions) {
    assert.equal(tx[0]?.sql, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    assert.equal(tx.at(-1)?.sql, "COMMIT");
  }
  const calls = transactions[1]!;
  assert.deepEqual(calls.find(c => c.sql.includes("analysis:catalog"))?.values[2], ["winter"]);
  assert.deepEqual(calls.find(c => c.sql.includes("analysis:trends"))?.values.slice(0, 3), ["2024-03-01", "2023-02-28", "2023-03-01"]);
  assert.deepEqual(calls.find(c => c.sql.includes("sales_net_lines"))?.values,
    ["2024-02-29", "2024-03-01", ["h1", "h2"], ["p"], true, "wh"]);
  assert.ok(product);
  assert.equal(product.halls[0]?.daysInHall, 40);
  assert.equal(product.halls[0]?.daysSinceArrival, 1);
  assert.equal(product.halls[0]?.outletStock, 7);
  assert.equal(product.unstockedHalls[0]?.isCrowded, true);
  assert.equal(product.routes[0]?.type, "WH");
  for (const row of [product, list.items[0]!]) {
    assert.equal(row.avgPrice, 80);
    assert.equal(row.bulkSold, 1);
    assert.equal(row.outletSold, 8);
    assert.equal(row.totalMargin, 229.5);
    assert.equal(row.momentumPct, 100);
    assert.equal(row.lySold, 0);
    assert.equal(row.needReorder, false);
    assert.equal(row.unstockedHallCount, 1);
  }
});

test("无利润权限的端口不返回毛利，搜款跳过季节过滤，非法季节在查销量前回滚", async () => {
  const { store, transactions } = fixture();
  const list = await store.queryAnalysisList({ ...filter, canViewProfit: false, keyword: "P", seasonIds: ["春"] });
  assert.equal(list.items[0]?.totalMargin, null);
  assert.equal(list.summary.totalMargin, null);
  assert.equal(list.roleCounts.profit, null);
  assert.deepEqual(transactions[0]?.find(c => c.sql.includes("analysis:catalog"))?.values, [null, "P", []]);
  await assert.rejects(store.queryAnalysisList({ ...filter, seasonIds: ["unknown"] }), { code: "INVALID_SEASON" });
  assert.equal(transactions[1]?.at(-1)?.sql, "ROLLBACK");
  assert.ok(!transactions[1]?.some(c => c.sql.includes("sales_net_lines")));
});

test("聚合在截止日回看30天，未证明的空余额不会变成可补零库存", async () => {
  const { store, transactions } = fixture({ unknown: true });
  const p = await store.getAnalysisProduct("p", filter);
  assert.ok(p);
  assert.equal(p.halls[0]?.sold30d, 6);
  assert.equal(p.halls[0]?.cells[0]?.stock, null);
  assert.equal(p.unstockedHallCount, 0);
  assert.deepEqual(p.routes, []);
  const tx = transactions[0]!;
  const trends = tx.find(c => c.sql.includes("analysis:trends"))!;
  assert.equal(trends.values[0], filter.endDate);
  assert.match(trends.sql, /BETWEEN \$1::date - 29 AND \$1\) AS sold30d/);
  assert.match(trends.sql, /AND \(sh.business_date BETWEEN \$1::date - 29 AND \$1 OR/);
  const stock = tx.find(c => c.sql.includes("sales_net_lines"))!.sql;
  assert.match(stock, /fast_zero_scope AS MATERIALIZED/);
  assert.match(stock, /standard_inventory_key_proof.*'EXPLICIT_ZERO'/);
  assert.match(stock, /LEFT JOIN naijue_erp.inventory_balance/);
  assert.ok(!tx.some(c => c.sql.includes("analysis:capacity")));
});

test("历史秋季改为冬季后，筛选与展示都只采用当前 season_ids", async () => {
  const { store, transactions } = fixture();
  const item = (await store.queryAnalysisList(filter)).items[0]!;
  assert.deepEqual(item.seasons, [{ id: "winter", name: "冬" }]);
  const catalog = transactions[0]!.find(c => c.sql.includes("analysis:catalog"))!;
  assert.match(catalog.sql, /p\.season_ids && \$3::uuid\[\]/);
  assert.doesNotMatch(catalog.sql, /p\.season_id\b/);
});

test("停用商品、SKU、颜色、版型和已移出尺码组的规格不可调拨", async () => {
  const { store, transactions } = fixture({ transferable: false });
  const p = await store.getAnalysisProduct("p", filter);
  assert.equal(p?.matrix[0]?.transferable, false);
  assert.equal(p?.brokenHallCount, 0);
  assert.equal(p?.unstockedHallCount, 0);
  assert.deepEqual(p?.routes, []);
  const sql = transactions[0]!.find(c => c.sql.includes("sales_net_lines"))!.sql;
  assert.match(sql, /p\.enabled AND k\.enabled AND c\.enabled AND f\.enabled\s+AND EXISTS \(SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id AND m.size_id = k.size_id\)/);
});

test("快照 MISSING 的零占位回退均价，真实零成本保留，正负抵消也不能掩盖未知成本", async () => {
  const { store, transactions } = fixture({ cost: "12.50" });
  const list = await store.queryAnalysisList(filter);
  const tx = transactions[0]!;
  const sql = tx.find(c => c.sql.includes("sales_net_lines"))!.sql;
  // 在内存执行实际的逐行快照关联与分组，隔离 PostgreSQL 类型转换和整单分摊。
  const raw = sql.slice(sql.indexOf("sales_prod_raw AS"), sql.indexOf("sales_net_lines AS")).trim().replace(/,$/, "")
    .replace("BOOL_AND(", "MIN(").replaceAll("::numeric", "").replace("$5::boolean", "true");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`ATTACH ':memory:' AS naijue_erp;
      CREATE TABLE sales_order_totals AS SELECT 1 sales_id, 1 hall_id, 0 unalloc_discount, 0 unalloc_pos_sum, 0 unalloc_abs_sum, 0 unalloc_line_count;
      CREATE TABLE naijue_erp.sku AS SELECT 1 id, 1 product_id;
      CREATE TABLE naijue_erp.sales_line AS SELECT 1 id, 1 sales_id, 1 sku_id, true is_current, false is_gift, 2 quantity, 250 line_amount, 0 allocated_discount;
      CREATE TABLE naijue_erp.sales_line_cost_snapshot AS SELECT 1 sales_line_id, 0 unit_cost, 'MISSING' cost_source;`);
    const read = () => db.prepare(`WITH ${raw} SELECT * FROM sales_prod_raw`).get()!;
    assert.equal(read().fallback_qty, 2);
    assert.equal(read().needs_fallback, 1);
    db.exec("UPDATE naijue_erp.sales_line_cost_snapshot SET cost_source='PURCHASE_AVG'");
    assert.equal(read().fallback_qty, 0);
    db.exec("UPDATE naijue_erp.sales_line_cost_snapshot SET cost_source='MISSING', unit_cost=99");
    assert.equal(Number(read().snapshot_cost), 0);
  } finally { db.close(); }
  assert.match(tx.find(c => c.sql.includes("analysis:catalog"))!.sql, /COALESCE\(pcs.avg_purchase_cost, p.purchase_price\) AS fallback_cost/);
  assert.equal(list.items[0]?.totalMargin, 225);
  for (const offset of [true, false]) {
    const missing = await fixture({ cost: null, offset }).store.queryAnalysisList(filter);
    assert.equal(missing.items[0]?.totalMargin, null);
    assert.equal(missing.summary.totalMargin, null);
    assert.equal(missing.roleCounts.profit, 0);
  }
});
