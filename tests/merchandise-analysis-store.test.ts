import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { analysisSkuSql } from "../adapters/postgres/src/merchandise-analysis-reader.ts";
import { PostgresDispatchReferenceStore } from "../adapters/postgres/src/dispatch-reference-store.ts";
import type { PgPool } from "../adapters/postgres/src/pg-transactions.ts";
import { resolveAnalysisDates } from "../packages/application/src/merchandise-analysis-engine.ts";
import type { AnalysisListFilter } from "../packages/application/src/merchandise-analysis-contracts.ts";

const filter: AnalysisListFilter = {
  ...resolveAnalysisDates("custom", "2026-12-11T00:00:00Z", "2024-02-29", "2024-03-01"),
  canViewProfit: true, hallId: null, seasonIds: ["冬"], role: "all", catGroup: "all",
  keyword: "", pageSize: 20, page: 1, sortCol: "",
};

function fixture(options: { data?: string; cost?: string | null; catalogPrice?: string; transferable?: boolean; unknown?: boolean; offset?: boolean;
  prices?: [number | null, number | null, number?, number?]; snapshot?: boolean; arrivals?: string } = {}) {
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
      parent_name: "西服", size_group_id: "g", season_id: "old", season_ids: ["winter"],
      retail_price: options.catalogPrice,
      ...(options.prices ? catalogPrices(sql, ...options.prices) : { cost: options.catalogPrice ?? "10.25", fallback_cost: options.cost === undefined ? "10.25" : options.cost }) }];
    if (sql.includes("sales_net_lines")) {
      if (options.data) return analysisRows(options.data);
      const sku = { product_id: "p", sku_id: "k", enabled: true, transferable: options.transferable ?? true, size_id: "s", fit_id: "a", color_id: "c" };
      return [{ ...sku, wh_qty: "1", quantities: options.unknown ? null : { h1: 0, h2: 0 }, outlets: { h1: 7 },
        hall_sales: [{ hall_id: "h1", sold: 4, retail_sold: 3, retail_cents: 24000, revenue_cents: 32000,
          before_fallback: 25000, needs_fallback: !options.snapshot, fallback_qty: options.snapshot || options.offset ? 0 : 2, outlet_sold: 8 }] }];
    }
    if (options.data && sql.includes("analysis:arrivals")) return options.arrivals ? arrivalRows(sql, options.arrivals) : [];
    if (options.data && sql.includes("analysis:trends")) return [];
    if (sql.includes("analysis:trends")) return [{ product_id: "p", hall_id: "h1", recent: "4", sold60d: "6", previous: "2", ly: "0" }];
    if (sql.includes("analysis:arrivals")) return [{ product_id: "p", hall_id: "h1", first_date: "2026-11-01", last_date: "2026-12-10" }];
    if (sql.includes("analysis:capacity")) return [{ hall_id: "h2", styles: "6", sold: "3" }];
    if (sql.includes("FROM naijue_erp.product_category")) return [{ id: "pants", category_name: "西裤" }];
    return [];
  }
  return { store: new PostgresDispatchReferenceStore(pool), transactions };
}

test("进价与吊牌价从数据库原始小数字符串按分校验后展示", async () => {
  for (const [catalogPrice, expected] of [["90071992547409.91", null], ["900719925474.09", 900719925474.09]] as const) {
    const { store } = fixture({ catalogPrice });
    const row = (await store.queryAnalysisList(filter)).items[0]!;
    assert.deepEqual([row.cost, row.retailPrice, row.tiedCapital], [expected, expected, expected]);
  }
});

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

test("聚合在截止日回看60天，未证明的空余额不会变成可补零库存", async () => {
  const { store, transactions } = fixture({ unknown: true });
  const p = await store.getAnalysisProduct("p", filter);
  assert.ok(p);
  assert.equal(p.halls[0]?.sold60d, 6);
  assert.equal(p.halls[0]?.cells[0]?.stock, null);
  assert.equal(p.unstockedHallCount, 0);
  assert.deepEqual(p.routes, []);
  const tx = transactions[0]!;
  const trends = tx.find(c => c.sql.includes("analysis:trends"))!;
  assert.equal(trends.values[0], filter.endDate);
  assert.match(trends.sql, /BETWEEN \$1::date - 59 AND \$1\) AS sold60d/);
  assert.match(trends.sql, /AND \(sh.business_date BETWEEN \$1::date - 59 AND \$1 OR/);
  const stock = tx.find(c => c.sql.includes("sales_net_lines"))!.sql;
  assert.match(stock, /fast_zero_scope AS MATERIALIZED/);
  assert.match(stock, /standard_inventory_key_proof.*'EXPLICIT_ZERO'/);
  assert.match(stock, /LEFT JOIN naijue_erp.inventory_balance/);
  assert.ok(!tx.some(c => c.sql.includes("analysis:capacity")));
});

test("同厅正价仓和特卖仓按带符号余额净计，负数、已证零与未核准分别保留", () => {
  // 用 SQLite 对应的聚合函数执行实际库存 CTE，零库存证明由各仓测试数据提供。
  const sql = analysisSkuSql(() => "", () => "w.proven");
  const stock = sql.slice(sql.indexOf("hall_stock AS"), sql.indexOf("sold_by_sku AS")).trim().replace(/,$/, "")
    .replaceAll("BOOL_AND(", "MIN(").replaceAll("BOOL_OR(", "MAX(").replaceAll("jsonb_object_agg", "json_group_object")
    .replace("ANY($4::uuid[])", "1").replaceAll("GREATEST(", "MAX(");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`ATTACH ':memory:' AS naijue_erp;
      CREATE TABLE naijue_erp.sku AS SELECT 1 id, 1 product_id, true enabled;
      CREATE TABLE warehouses(id, hall_id, outlet, proven);
      INSERT INTO warehouses VALUES (1,NULL,0,0),(2,'甲',0,0),(3,'甲',0,0),(4,'甲',1,0),(5,'甲',1,0),
        (6,'乙',1,0),(7,'丙',0,0),(8,'丙',0,0),(9,'丁',0,1),(10,'戊',0,0);
      CREATE TABLE naijue_erp.inventory_balance(warehouse_id, sku_id, quantity);
      INSERT INTO naijue_erp.inventory_balance VALUES (1,1,-2),(2,1,5),(3,1,-2),(4,1,5),(5,1,-2),
        (6,1,-3),(7,1,4),(10,1,-5);`);
    const row = db.prepare(`WITH ${stock} SELECT * FROM stock`).get()!;
    assert.equal(row.wh_qty, "-2");
    assert.deepEqual(JSON.parse(String(row.quantities)), { 甲: "3", 丁: "0", 戊: "-5" });
    assert.deepEqual(JSON.parse(String(row.outlets)), { 甲: "3", 乙: "-3" });
  } finally { db.close(); }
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
  assert.equal(list.items[0]?.totalMargin, 225);
  for (const offset of [true, false]) {
    const missing = await fixture({ cost: null, offset }).store.queryAnalysisList(filter);
    assert.equal(missing.items[0]?.totalMargin, null);
    assert.equal(missing.summary.totalMargin, null);
    assert.equal(missing.roleCounts.profit, 0);
  }
});

function catalogPrices(sql: string, avg: number | null, purchase: number | null, latest = 0, reference = 0) {
  const fields = sql.split("p.retail_price,")[1]!.split(", pc.name AS category_name")[0];
  const db = new DatabaseSync(":memory:");
  try {
    return db.prepare(`SELECT ${fields} FROM (SELECT ? AS avg_purchase_cost, ? AS latest_purchase_cost, ? AS reference_cost) pcs
      CROSS JOIN (SELECT ? AS purchase_price) p`).get(avg, latest, reference, purchase)!;
  } finally { db.close(); }
}

test("零均价和零进价均为占位，只有有来源的快照才允许真实零成本", async () => {
  for (const [avg, price, cost, margin] of [
    [null, 0, null, null], [0, 0, null, null], [0, null, null, null],
    [0, 12, 12, 226], [13, 0, 13, 224], [13, 12, 12, 224],
  ] as const) {
    const list = await fixture({ prices: [avg, price] }).store.queryAnalysisList(filter);
    const row = list.items[0]!;
    assert.deepEqual([row.cost, row.tiedCapital, row.totalMargin, list.summary.totalMargin], [cost, cost, margin, margin]);
    assert.equal(list.roleCounts.profit, margin === null ? 0 : 1);
  }
  const list = await fixture({ prices: [0, 0], snapshot: true }).store.queryAnalysisList(filter);
  assert.equal(list.items[0]?.totalMargin, 250);
});

// 运行完整的规格查询。用固定参数和 SQLite 等价聚合替代 PG 方言，逐仓提供零证明。
function analysisRows(data: string) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`ATTACH ':memory:' AS naijue_erp;
      CREATE TABLE naijue_erp.product AS SELECT 'p' id, 1 size_group_id, true enabled;
      CREATE TABLE naijue_erp.color AS SELECT 1 id, '蓝' name, true enabled;
      CREATE TABLE naijue_erp.fit AS SELECT 1 id, 'A' name, true enabled;
      CREATE TABLE naijue_erp.size_group_member(size_group_id, size_id);
      INSERT INTO naijue_erp.size_group_member VALUES (1,'M'),(1,'L');
      CREATE TABLE naijue_erp.sku(id, product_id, enabled, color_id, fit_id, size_id);
      INSERT INTO naijue_erp.sku VALUES ('m','p',1,1,1,'M');
      CREATE TABLE naijue_erp.warehouse(id, hall_id, name, enabled, proven);
      INSERT INTO naijue_erp.warehouse VALUES ('wh','source','总仓',1,1),('a','h1','甲',1,1),('b','h2','乙',1,1);
      CREATE TABLE naijue_erp.inventory_balance(warehouse_id, sku_id, quantity INTEGER);
      CREATE TABLE naijue_erp.hall(id, default_customer_id, enabled);
      INSERT INTO naijue_erp.hall VALUES ('source',1,1),('h1',1,1),('h2',1,1);
      CREATE TABLE naijue_erp.customer AS SELECT 1 id, '零售' name, 'AC' code;
      CREATE TABLE naijue_erp.sales_settlement(sales_id);
      CREATE TABLE naijue_erp.sales_header(id, hall_id, customer_id, warehouse_id, stock_basis, order_discount, status, business_date);
      CREATE TABLE naijue_erp.sales_line(id, sales_id, sku_id, is_current, is_gift, quantity, line_amount, allocated_discount);
      CREATE TABLE naijue_erp.sales_line_cost_snapshot(sales_line_id, unit_cost, cost_source);
      ${data}`);
    const fields = ["hall_id", "sold", "outlet_sold", "retail_sold", "retail_cents", "before_fallback", "needs_fallback", "fallback_qty"];
    const sql = analysisSkuSql(() => "scope AS (SELECT 1)", () => "(SELECT proven FROM naijue_erp.warehouse WHERE id = w.id)")
      .replaceAll("= ANY($4::uuid[])", "= 'p'").replaceAll("= ANY($3::uuid[])", "IN ('h1','h2')")
      .replaceAll("$6::uuid", "'wh'").replaceAll("$6", "'wh'").replaceAll("$5::boolean", "true").replaceAll("$5", "true")
      .replace("$1::date", "'2024-02-29'").replace("$2::date", "'2024-03-01'").replaceAll("::numeric", "")
      .replaceAll("BOOL_AND(", "MIN(").replaceAll("BOOL_OR(", "MAX(").replaceAll("GREATEST(", "MAX(")
      .replace(/^ +(.+)::text AS (\w+)/gm, " CAST($1 AS text) AS $2")
      .replaceAll("jsonb_object_agg", "json_group_object")
      .replace("jsonb_agg(sales)", `json_group_array(json_object(${fields.map(k => `'${k}', ${k}`).join(",")}))`);
    db.function("div", (a, b) => Math.trunc(Number(a) / Number(b)));
    const statement = db.prepare(sql);
    statement.setReadBigInts(true);
    return statement.all().map(r => ({
      ...r, sku_id: r.sku_id, wh_qty: r.wh_qty == null ? null : String(r.wh_qty), enabled: !!r.enabled, transferable: !!r.transferable,
      quantities: JSON.parse(String(r.quantities)), outlets: JSON.parse(String(r.outlets)),
      neg_halls: JSON.parse(String(r.neg_halls)), hall_sales: JSON.parse(String(r.hall_sales)),
    }));
  } finally { db.close(); }
}

test("停用有余额的 SKU 计入全盘与单厅占压，不参与调拨且阻止整撤；停用零余额不进矩阵", async () => {
  const { store } = fixture({ data: `
    INSERT INTO naijue_erp.sku VALUES ('l','p',0,1,1,'L'),('x','p',0,1,1,'XL');
    INSERT INTO naijue_erp.inventory_balance VALUES ('wh','l',4),('a','m',3),('a','l',2),('b','l',-1),('b','x',0);` });
  const p = await store.getAnalysisProduct("p", filter);
  assert.ok(p);
  assert.deepEqual(p.matrix.map(c => [c.skuId, c.stock, c.transferable]), [["l", 4, false], ["m", 0, true]]);
  const all = await store.queryAnalysisList({ ...filter, keyword: "P" });
  for (const item of [p, all.items[0]!]) {
    assert.deepEqual([item.whStock, item.storeStock, item.totalStock, item.tiedCapital], [4, 4, 8, 82]);
    assert.equal(item.unstockedHallCount, 0);
  }
  const local = await store.getAnalysisProduct("p", { ...filter, hallId: "h1" });
  assert.deepEqual([local?.hallStock, local?.tiedCapital], [5, 51.25]);
  assert.deepEqual(p.routes.map(r => [r.type, r.isFullClear, r.lines.map(l => [l.skuId, l.quantity])]),
    [["RETURN", false, [["m", 3]]]]);
});

test("卖一赠一与纯赠品分组均扣实际出库成本，赠品无快照回退、退赠冲回，销量只计正品", async () => {
  const data = `
    INSERT INTO naijue_erp.sku VALUES ('l','p',0,1,1,'L');
    INSERT INTO naijue_erp.sales_header VALUES (1,'h1',1,'a','CURRENT',0,'APPROVED','2024-03-01'),
      (2,'h1',1,'a','CURRENT',0,'DRAFT','2024-03-01');
    INSERT INTO naijue_erp.sales_line VALUES (1,1,'m',1,0,1,100,0),(2,1,'m',1,1,1,0,0),
      (3,1,'l',1,1,2,0,0),(4,1,'l',1,1,-1,0,0),(5,1,'m',0,1,50,0,0),(6,2,'m',1,1,20,0,0);
    INSERT INTO naijue_erp.sales_line_cost_snapshot VALUES (1,30,'PURCHASE_AVG'),(2,20,'PURCHASE_AVG'),
      (3,0,'MISSING'),(4,7,'PURCHASE_AVG');`;
  const { store } = fixture({ data, cost: "12.50" });
  const p = await store.getAnalysisProduct("p", filter);
  assert.ok(p);
  assert.deepEqual([p.sold, p.avgPrice, p.totalMargin, p.unitMargin], [1, 100, 32, 32]);
  assert.deepEqual(p.matrix.map(c => c.skuId), ["m"]);
  assert.equal((await store.queryAnalysisList(filter)).summary.totalMargin, 32);
  assert.equal((await fixture({ data, cost: null }).store.getAnalysisProduct("p", filter))?.totalMargin, null);
  for (const [latest, margin] of [[12, 33], [0, 35]] as const) {
    const fallback = fixture({ data, prices: [null, 10, latest, 11] });
    assert.equal((await fallback.store.getAnalysisProduct("p", filter))?.totalMargin, margin);
  }
});

test("多特卖仓逐仓逐码核准，缺一项即全厅待核，已证零和无特卖仓不受影响", async () => {
  for (const proven of [0, 1]) {
    const { store } = fixture({ data: `
      INSERT INTO naijue_erp.sku VALUES ('l','p',1,1,1,'L');
      INSERT INTO naijue_erp.warehouse VALUES ('o1','h1','特卖甲',1,1),('o2','h1','特卖乙',1,${proven});
      INSERT INTO naijue_erp.inventory_balance VALUES ('a','m',1),('o1','l',5),('o1','m',2),('o2','m',-1);` });
    const local = { ...filter, hallId: "h1" };
    const p = await store.getAnalysisProduct("p", local);
    const item = (await store.queryAnalysisList({ ...local, keyword: "P" })).items[0]!;
    const expected = proven ? 6 : null;
    assert.deepEqual([p?.halls[0]?.outletStock, p?.hallOutletStock, item.hallOutletStock], [expected, expected, expected]);
    assert.equal(p?.unstockedHalls[0]?.outletStock, 0);
    assert.equal(p?.storeStock, 1);
  }
});

test("库存文本无损传输，超出安全整数时禁用对应路线和整撤，安全边界仍可精确退仓", async () => {
  for (const qty of ["9007199254740995", "-9007199254740995", "9007199254740991", "-9007199254740991"]) {
    const data = `
      INSERT INTO naijue_erp.sku VALUES ('l','p',1,1,1,'L');
      INSERT INTO naijue_erp.warehouse VALUES ('o','h1','特卖',1,1);
      INSERT INTO naijue_erp.inventory_balance VALUES ('a','m',${qty}),('o','m',${qty}),('wh','l',${qty}),('a','l',2);`;
    const { store } = fixture({ data });
    const p = await store.getAnalysisProduct("p", { ...filter, hallId: "h1" });
    assert.ok(p);
    const expected = qty.endsWith("991") ? Number(qty) : null;
    assert.equal(p.halls[0]?.cells.find(c => c.skuId === "m")?.stock, expected);
    assert.equal(p.hallOutletStock, expected);
    assert.equal(p.matrix.find(c => c.skuId === "l")?.stock, expected);
    if (expected === null) {
      assert.deepEqual([p.whStock, p.hallStock, p.tiedCapital], [null, null, null]);
      assert.deepEqual(p.routes, []);
    }
    const rows = analysisRows(data);
    const m = rows.find(r => r.sku_id === "m")!;
    assert.deepEqual([m.quantities.h1, m.outlets.h1], [qty, qty]);
  }
  const safe = fixture({ data: "INSERT INTO naijue_erp.inventory_balance VALUES ('a','m',9007199254740991);" });
  assert.equal((await safe.store.getAnalysisProduct("p", filter))?.routes[0]?.lines[0]?.quantity, Number.MAX_SAFE_INTEGER);
});

test("停用负余额不抵消正库存，也不将未结清的门店标为整撤", async () => {
  const { store } = fixture({ data: `
    INSERT INTO naijue_erp.sku VALUES ('l','p',0,1,1,'L');
    INSERT INTO naijue_erp.inventory_balance VALUES ('a','m',3),('a','l',-3);` });
  const p = await store.getAnalysisProduct("p", { ...filter, hallId: "h1" });
  assert.equal(p?.hallStock, 0);
  assert.equal(p?.routes[0]?.isFullClear, false);
  assert.match(p!.routes[0]!.note, /负余额/);
  assert.deepEqual(p?.routes[0]?.lines.map(l => [l.skuId, l.quantity]), [["m", 3]]);
});

function arrivalRows(sql: string, data: string) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`ATTACH ':memory:' AS naijue_erp;
      CREATE TABLE naijue_erp.sku AS SELECT 'm' id, 'p' product_id;
      CREATE TABLE naijue_erp.warehouse(id, hall_id, name);
      INSERT INTO naijue_erp.warehouse VALUES ('a','h1','甲'),('o','h1','特卖仓'),('b','h2','乙');
      CREATE TABLE naijue_erp.transfer_header(id, from_warehouse_id, to_warehouse_id, status, business_date);
      CREATE TABLE naijue_erp.transfer_line(transfer_id, sku_id, is_current, quantity);
      CREATE TABLE naijue_erp.purchase_header(id, warehouse_id, status, business_date);
      CREATE TABLE naijue_erp.purchase_line(purchase_id, sku_id, is_current, quantity);
      CREATE TABLE naijue_erp.sales_header(id, hall_id, warehouse_id, status, business_date);
      CREATE TABLE naijue_erp.sales_line(sales_id, sku_id, is_current);
      ${data}`);
    return db.prepare(sql.replaceAll("::text", "").replaceAll("::date", "").replaceAll("BOOL_OR(", "MAX(")
      .replaceAll("= ANY($1::uuid[])", "IN ('h1','h2')").replaceAll("= ANY($2::uuid[])", "= 'p'")).all();
  } finally { db.close(); }
}

test("直进正价仓触发新到保护，首次和最近到厅合并跨厅调拨，排除同厅、特卖和非有效进货", async () => {
  const { store } = fixture({ data: "INSERT INTO naijue_erp.inventory_balance VALUES ('a','m',4),('b','m',3);",
    arrivals: `
      INSERT INTO naijue_erp.transfer_header VALUES (1,'b','a','APPROVED','2026-10-01'),(2,'o','a','APPROVED','2026-12-11');
      INSERT INTO naijue_erp.transfer_line VALUES (1,'m',1,1),(2,'m',1,1);
      INSERT INTO naijue_erp.purchase_header VALUES (1,'a','APPROVED','2026-12-06'),(2,'b','APPROVED','2026-12-10'),
        (3,'o','APPROVED','2026-12-09'),(4,'a','DRAFT','2026-12-08'),(5,'a','APPROVED','2026-12-07');
      INSERT INTO naijue_erp.purchase_line VALUES (1,'m',1,4),(2,'m',1,3),(3,'m',1,2),(4,'m',1,3),(5,'m',0,1),(5,'m',1,-1);` });
  const p = await store.getAnalysisProduct("p", { ...filter, hallId: "h2" });
  assert.deepEqual(p?.halls.map(h => [h.firstArrivalDate, h.lastArrivalDate]),
    [["2026-10-01", "2026-12-06"], ["2026-12-10", "2026-12-10"]]);
  assert.deepEqual(p?.routes, []);
  assert.equal(p?.overstockAction, "protected");
  assert.match(p!.suggestion!, /新到保护期/);
});

test("停用零余额规格参与同色同版净销量分母，2/25 热销、2/26 不热销，不新增库存格", async () => {
  for (const [returned, hot] of [[-2, true], [-1, false]] as const) {
    const { store } = fixture({ data: `
      INSERT INTO naijue_erp.sku VALUES ('l','p',0,1,1,'L'),('x','p',0,1,2,'XL');
      INSERT INTO naijue_erp.fit VALUES (2,'B',true);
      INSERT INTO naijue_erp.sales_header VALUES (1,'h1',1,'a','CURRENT',0,'APPROVED','2024-03-01'),
        (2,'h2',1,'b','CURRENT',0,'APPROVED','2024-03-01');
      INSERT INTO naijue_erp.sales_line VALUES (1,1,'m',1,0,2,200,0),(2,2,'l',1,0,25,2500,0),
        (3,1,'l',1,0,${returned},0,0),(4,2,'x',1,0,40,4000,0);` });
    const p = await store.getAnalysisProduct("p", { ...filter, hallId: "h1" });
    assert.deepEqual(p?.matrix.map(c => [c.skuId, c.sold, c.isHot]), [["m", 2, hot]]);
    assert.equal(p?.sold, 67 + returned);
    assert.equal((await store.queryAnalysisList(filter)).items[0]?.hasAnyHotSpec, hot);
  }
});

test("超大销量和回退件数经 JSON 文本传输，正负抵消后只剩一件并只扣一件成本", async () => {
  const data = `
    INSERT INTO naijue_erp.sku VALUES ('l','p',0,1,1,'L'),('x','p',0,1,1,'XL');
    INSERT INTO naijue_erp.warehouse VALUES ('o','h1','特卖',1,1);
    INSERT INTO naijue_erp.sales_header VALUES (1,'h1',1,'a','CURRENT',0,'APPROVED','2024-03-01'),
      (2,'h1',1,'o','CURRENT',0,'APPROVED','2024-03-01');
    INSERT INTO naijue_erp.sales_line VALUES (1,1,'l',1,0,9007199254740993,100,0),(2,1,'x',1,0,-9007199254740992,0,0),
      (3,2,'l',1,0,9007199254740993,0,0),(4,2,'x',1,0,-9007199254740992,0,0);`;
  const { store } = fixture({ data });
  const p = await store.getAnalysisProduct("p", filter);
  assert.deepEqual([p?.sold, p?.bulkSold, p?.outletSold, p?.avgPrice, p?.totalMargin], [1, 0, 1, 100, 89.75]);
  const list = await store.queryAnalysisList(filter);
  assert.deepEqual([list.summary.totalSold, list.summary.totalMargin], [1, 89.75]);
  const sale = analysisRows(data).find(r => r.sku_id === "l")!.hall_sales[0];
  for (const key of ["sold", "retail_sold", "outlet_sold", "fallback_qty"]) assert.equal(sale[key], "9007199254740993");
});

test("可见规格或整款销量超出安全范围时拒绝返回失真结果并回滚", async () => {
  for (const [m, l] of [["9007199254740993", "-9007199254740992"], ["9007199254740991", "1"], ["-9007199254740991", "-1"]]) {
    const { store, transactions } = fixture({ data: `
      INSERT INTO naijue_erp.sku VALUES ('l','p',1,1,1,'L');
      INSERT INTO naijue_erp.sales_header VALUES (1,'h1',1,'a','CURRENT',0,'APPROVED','2024-03-01');
      INSERT INTO naijue_erp.sales_line VALUES (1,1,'m',1,0,${m},0,0),(2,1,'l',1,0,${l},0,0);` });
    await assert.rejects(store.getAnalysisProduct("p", filter), { code: "UNSAFE_SALES_QUANTITY", status: 422 });
    await assert.rejects(store.queryAnalysisList(filter), { code: "UNSAFE_SALES_QUANTITY" });
    assert.deepEqual(transactions.map(tx => tx.at(-1)?.sql), ["ROLLBACK", "ROLLBACK"]);
  }
});

test("库存仍安全但分值溢出时，单厅和全盘详情、榜单与汇总都不展示错误占压成本", async () => {
  for (const qty of ["9007199254740991", "-9007199254740991"]) {
    const { store } = fixture({ data: `INSERT INTO naijue_erp.inventory_balance VALUES ('a','m',${qty});` });
    for (const hallId of [null, "h1"]) {
      const query = { ...filter, keyword: "P", hallId };
      const p = await store.getAnalysisProduct("p", query);
      const list = await store.queryAnalysisList(query);
      assert.equal(p?.totalStock, Number(qty));
      assert.deepEqual([p?.tiedCapital, list.items[0]?.tiedCapital, list.summary.totalTiedCapital], [null, null, null]);
      assert.doesNotThrow(() => JSON.stringify([list, p]));
    }
  }
});
