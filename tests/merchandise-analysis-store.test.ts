import assert from "node:assert/strict";
import test from "node:test";
import { PostgresDispatchReferenceStore } from "../adapters/postgres/src/dispatch-reference-store.ts";
import type { PgPool } from "../adapters/postgres/src/pg-transactions.ts";
import { resolveAnalysisDates } from "../packages/application/src/merchandise-analysis-engine.ts";
import type { AnalysisListFilter } from "../packages/application/src/merchandise-analysis-contracts.ts";

const filter: AnalysisListFilter = {
  ...resolveAnalysisDates("custom", "2026-12-11T00:00:00Z", "2024-02-29", "2024-03-01"),
  canViewProfit: true, hallId: null, seasonIds: ["冬"], role: "best", catGroup: "all",
  keyword: "", pageSize: 20, page: 1, sortCol: "",
};

function fixture() {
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
    if (sql.includes("FROM naijue_erp.season")) return [{ id: "winter", name: "冬" }];
    if (sql.includes("analysis:catalog")) return [{ id: "p", product_code: "P", name: "西裤", category_name: "西裤",
      parent_name: "西服", size_group_id: "g", cost: "10.25", season_ids: ["winter"] }];
    if (sql.includes("sales_net_lines")) {
      const sku = { product_id: "p", sku_id: "k", enabled: true, size_id: "s", fit_id: "a", color_id: "c" };
      return [{ ...sku, hall_id: null, qty: "1" }, { ...sku, hall_id: "h1", sold: "4", retail_sold: "3",
        retail_cents: "24000", before_fallback: "25000", fallback_qty: "2", outlet_stock: "7", outlet_sold: "8" }];
    }
    if (sql.includes("analysis:trends")) return [{ product_id: "p", hall_id: "h1", recent: "4", previous: "2", ly: "0" }];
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
