import assert from "node:assert/strict";
import test from "node:test";
import {
  amount, assessCapacity, buildAnalysisList, computeAllocationRoutes, isSpecHotSize, isStoreProvenSize, momentumPct,
  resolveAnalysisDates, resolveCategoryGroup, resolveHallCity, resolveProfitThreshold, resolveRankings, sumStock,
} from "./merchandise-analysis-engine.ts";
import { emptyHallFacts, projectProduct, type ProductFacts } from "./merchandise-analysis-projection.ts";
import type { AnalysisListFilter, StockCell } from "./merchandise-analysis-contracts.ts";

const cell = (sizeId: string, stock: number, fitId = "A", colorId = "blue"): StockCell =>
  ({ transferable: true, sizeId, stock, fitId, colorId, skuId: [colorId, fitId, sizeId].join("-"), sold: 0, isHot: true, isMissing: stock === 0 });
const hall = (id: string, sold: number, cells: StockCell[], days: number | null = 30, city = "杭州") =>
  ({ hallId: id, hallName: id, city, sold, sold30d: sold, cells, daysInHall: days, daysSinceArrival: days });
const target = hall("热卖", 4, [cell("M", 0), cell("L", 0)]);
const m = cell("M", 1), l = cell("L", 1);

test("真热销码按色版内占比，跳码和孤单一件不报缺码，本店两件可自证", () => {
  assert.equal(isSpecHotSize(0, 0), false);
  assert.equal(isSpecHotSize(1, 1), false);
  assert.equal(isSpecHotSize(2, 25), true);
  assert.equal(isSpecHotSize(2, 26), false);
  assert.equal(isSpecHotSize(4, 500), true);
  assert.equal(isStoreProvenSize(false, 1), false);
  assert.equal(isStoreProvenSize(false, 2), true);
  assert.equal(isStoreProvenSize(true, 0), true);
  assert.deepEqual(computeAllocationRoutes([m], [hall("跳码", 4, [{ ...m, isHot: false, stock: 0 }])]), []);
});

test("严格按色、版、码隔离，先总仓，再跨厅，不能重复分配同一件库存", () => {
  const donor = hall("调出", 1, [cell("M", 2), cell("L", 2), cell("L", 2, "B")]);
  const routes = computeAllocationRoutes([m, cell("L", 0), cell("L", 5, "B"), cell("L", 5, "A", "red")],
    [hall("其次", 3, target.cells), donor, target]);
  assert.deepEqual(routes.map(r => [r.type, r.toName, r.lines.map(x => x.skuId)]),
    [["WH", "热卖", ["blue-A-M"]], ["CROSS", "热卖", ["blue-A-L"]], ["CROSS", "其次", ["blue-A-M"]]]);
  assert.deepEqual(computeAllocationRoutes(target.cells, [target, hall("B版", 1, [cell("M", 3, "B")])]), []);
});

test("一次覆盖件数优先于同城，同件数时同城优先于异地整撤", () => {
  const foreign = hall("外地", 0, [m, l], 30, "温州");
  assert.equal(computeAllocationRoutes(target.cells, [target, hall("本地", 0, [m]), foreign])[0]?.fromName, "外地");
  const local = hall("本地", 1, [cell("M", 2), cell("L", 2)]);
  const route = computeAllocationRoutes(target.cells, [target, foreign, local])[0]!;
  assert.equal(route.fromName, "本地");
  assert.equal(route.sameCity, true);
  assert.equal(route.note, "只抽重码，原店留齐码");
});

test("满30天零销整撤，21天起仅抽重码，近21天新补货受保护", () => {
  const old = hall("老货", 0, [cell("M", 3), l]);
  assert.match(computeAllocationRoutes(target.cells, [old, target])[0]!.note, /其余2件/);
  assert.deepEqual(computeAllocationRoutes(target.cells, [old])[0]?.lines.map(x => x.quantity), [3, 1]);
  assert.equal(computeAllocationRoutes(target.cells, [hall("期初", 0, [m], null)])[0]?.type, "RETURN");
  for (const [sold, days] of [[0, 21], [0, 29], [1, 50]] as const) {
    const routes = computeAllocationRoutes(target.cells, [target, hall("重码", sold, [m, cell("L", 2)], days)]);
    assert.deepEqual(routes.map(r => r.lines.map(s => s.sizeId)), [["L"]]);
    assert.equal(routes[0]?.isFullClear, false);
  }
  assert.deepEqual(computeAllocationRoutes(target.cells, [target, { ...old, daysSinceArrival: 20 }, hall("新店", 0, [cell("L", 2)], 20)]), []);
});

test("整撤须覆盖全部正库存，部分退仓区分已知残留与未知件数，跨厅后也不能宣称清空", () => {
  const old = hall("老货", 0, [cell("M", 3), cell("L", 2)]);
  const [full] = computeAllocationRoutes([m, l], [old]);
  assert.equal(full?.isFullClear, true);
  assert.match(full!.note, /整款 5 件全撤，腾出衣架/);
  const blocked = { ...l, transferable: false, stock: 2 };
  const unknown = { ...l, stock: null };
  for (const [warehouse, residual, reason] of [
    [[m, l], blocked, /其余 2 件不可调拨/],
    [[m, unknown], cell("L", 2), /其余 2 件不可调拨/],
    [[m, l], unknown, /未核准.*需另行处理/],
    [[m, l], cell("L", -3), /负余额/],
  ] as const) {
    const donor = { ...old, cells: [cell("M", 3), residual] };
    const routes = computeAllocationRoutes(warehouse, [donor]);
    assert.deepEqual(routes.map(r => [r.type, r.isFullClear, r.lines.map(x => [x.sizeId, x.quantity])]),
      [["RETURN", false, [["M", 3]]]]);
    assert.match(routes[0]!.note, /退回可调拨 3 件/);
    assert.match(routes[0]!.note, reason);
    if (residual.stock === null) assert.doesNotMatch(routes[0]!.note, /其余 \d+ 件/);
    const [cross] = computeAllocationRoutes([cell("M", 0), warehouse[1]], [donor, hall("热卖", 4, [cell("M", 0)])]);
    assert.equal(cross?.isFullClear, false);
    assert.match(cross!.note, /退回可调拨 2 件/);
    assert.doesNotMatch(cross!.note, /整款|腾.*衣架/);
  }
});

test("承载力、片区及品类，西裤优先于父级西服", () => {
  assert.equal(assessCapacity(6, 3).isCrowded, true);
  assert.equal(assessCapacity(5, 3).isCrowded, false);
  assert.equal(assessCapacity(6, 4).isCrowded, false);
  for (const [name, category] of Object.entries({ 毛皮服装: "warm", 尼克服: "warm", 毛呢夹克: "jacket", 毛呢派克: "jacket",
    PU服装: "jacket", 套西: "suit", 单西: "suit", 毛衫: "knit", 长袖T恤: "inner", 短袖衬衫: "inner",
    大版裤: "pants", 内裤: "other", 领带: "other", 辅料及其他: "other" })) assert.equal(resolveCategoryGroup(name), category);
  assert.equal(resolveCategoryGroup("西裤", "西服"), "pants");
  assert.equal(resolveCategoryGroup("其他", "保暖服装"), "warm");
  for (const [name, city] of Object.entries({ 丁桥: "杭州", 永康: "金义", 义乌: "金义", 舟山: "舟山", 余姚: "宁波", 嘉兴: "嘉兴",
    临海: "台州", 世贸: "温州", 合肥: "合肥", 六安: "六安", 宜兴: "无锡", 长兴: "湖州", 嵊州: "绍兴" })) {
    assert.equal(resolveHallCity(name + "店"), city);
  }
});

test("上海跨日、月界、闰年同比、倒序自定义及固定环比", () => {
  const now = "2024-02-29T16:00:00Z";
  for (const n of [7, 14, 30, 90] as const) assert.equal(resolveAnalysisDates(`${n}d`, now).periodDays, n);
  assert.equal(resolveAnalysisDates("this_month", now).startDate, "2024-03-01");
  const last = resolveAnalysisDates("last_month", now);
  assert.equal(last.endDate, "2024-02-29");
  assert.equal(last.lyEnd, "2023-02-28");
  assert.equal(last.periodDays, 29);
  assert.equal(resolveAnalysisDates("custom", now, "2024-03-02", "2024-02-29").periodDays, 3);
  assert.throws(() => resolveAnalysisDates("custom", now, "2025-02-29", "2025-03-01"));
  assert.deepEqual([momentumPct(0, 0), momentumPct(2, -1), momentumPct(2, 3)], [0, 100, -33]);
});

const q: AnalysisListFilter = { ...resolveAnalysisDates("30d", "2026-12-09T00:00:00Z"), hallId: null,
  canViewProfit: true, page: 1, pageSize: 20, keyword: "", role: "best", seasonIds: [], sortCol: "", catGroup: "all" };
const halls = [target, hall("未铺", 0, [])].map(({ hallId, hallName, city }) => ({ hallId, hallName, city }));
function product(): ProductFacts {
  const facts = emptyHallFacts();
  facts.sold.set(m.skuId, 15n);
  facts.sold30d = 15;
  facts.stock.set(m.skuId, 0);
  facts.stock.set(l.skuId, 0);
  const empty = emptyHallFacts();
  for (const id of facts.stock.keys()) empty.stock.set(id, 0);
  facts.marginCents = 7500n;
  facts.retailCents = 35000n;
  facts.retailSold = 10n;
  return { base: { productId: "1", productCode: "A", productName: "大衣", categoryName: "大衣", catGroup: "warm",
    seasons: [], sizeGroupId: "g", isDualFit: false, cost: 25, retailPrice: 99 },
    soldByColorFit: new Map([["blue/A", 15n]]),
    specs: new Map([[m.skuId, m], [l.skuId, l]]), halls: new Map([["热卖", facts], ["未铺", empty]]), wh: new Map([[m.skuId, 0], [l.skuId, 20]]) };
}

test("14天销17件、存136件恰好周转112天，只有再多一件才压货", () => {
  const { item } = projectProduct(product(), halls, q, "总仓");
  const overstock = (totalStock: number) => resolveRankings({ ...item, sold: 17, totalStock }, 14).overstock;
  assert.deepEqual([135, 136, 137].map(overstock), [false, false, true]);
});

test("10件实售1000.55元、每件成本20元，全盘与本厅均价及单件毛利按半分进位", () => {
  const p = product(), h = p.halls.get("热卖")!;
  h.sold.set(m.skuId, 10n);
  h.retailCents = 100055n;
  h.marginCents = h.retailCents - 2000n * h.retailSold;
  const facts = { ...p, base: { ...p.base, cost: 20 } };
  for (const hallId of [null, "热卖"]) {
    const { item, stocked } = projectProduct(facts, halls, { ...q, hallId }, "总仓");
    assert.deepEqual([item.avgPrice, stocked[0]?.avgPrice, item.unitMargin, item.totalMargin], [100.06, 100.06, 80.06, 800.55]);
    if (hallId) assert.equal(item.hallAvgPrice, 100.06);
  }
  h.marginCents = -80055n;
  h.retailCents = 100054n;
  const { item } = projectProduct(facts, halls, q, "总仓");
  assert.deepEqual([item.avgPrice, item.unitMargin], [100.05, -80.06]);
});

test("滞销码库存不掩盖热码断货，单厅未铺与均价、毛利独立", () => {
  const { item, stocked } = projectProduct(product(), halls, q, "总仓");
  assert.equal(item.whHotStock, 0);
  assert.equal(item.whStock, 20);
  assert.equal(item.brokenHallCount, 1);
  assert.deepEqual(stocked[0]?.cells.map(c => c.isMissing), [true, false]);
  assert.equal(item.avgPrice, 35);
  assert.equal(item.bulkSold, 5);
  assert.equal(item.unitMargin, 5);
  assert.equal(item.tiedCapital, 500);
  assert.deepEqual(resolveRankings(item, 30), { best: true, profit: true, shortage: true, overstock: false });
  const unstocked = projectProduct(product(), halls, { ...q, hallId: "未铺" }, "总仓").item;
  assert.equal(unstocked.tiedCapital, 0);
  assert.equal(unstocked.isUnstockedHot, true);
  assert.deepEqual(resolveRankings(unstocked, 30), { best: false, profit: false, shortage: true, overstock: false });
  const old = product();
  old.halls.get("未铺")!.first = "2026-11-18";
  old.halls.get("未铺")!.stock.set(m.skuId, 3);
  assert.equal(resolveRankings(projectProduct(old, halls, { ...q, hallId: "未铺" }, "总仓").item, 30).overstock, true);
});

test("榜单品类计数和汇总先于分页，搜索跨过榜单和品类", () => {
  const { item } = projectProduct(product(), halls, q, "总仓");
  const items = Array.from({ length: 21 }, (_, i) => ({ ...item, productId: String(i), sold: i + 1 }));
  items.push({ ...item, sold: 0, productId: "空" });
  const other = { ...item, catGroup: "other" as const, sold: 0 };
  const list = buildAnalysisList([...items, other], { ...q, page: 2 }, halls);
  assert.equal(list.catGroupCounts.warm, 21);
  assert.equal(list.total, 21);
  assert.equal(list.items[0]?.sold, 1);
  assert.equal(list.summary.totalSold, 231);
  assert.equal(list.summary.totalMargin, 1575);
  assert.equal(buildAnalysisList([other], { ...q, keyword: "A", catGroup: "warm" }, halls).total, 1);
});

test("未知仓码不报断货、不触发跨厅，未知厅码不报缺码也不计未铺", () => {
  const p = product();
  p.wh.delete(m.skuId);
  const slow = p.halls.get("未铺")!;
  slow.stock.set(m.skuId, 3);
  slow.sold30d = 1;
  const result = projectProduct(p, halls, q, "总仓");
  assert.equal(result.matrix[0]?.stock, null);
  assert.equal(result.matrix[0]?.isMissing, false);
  assert.equal(resolveRankings(result.item, 30).shortage, false);
  assert.equal(result.item.needCrossHallCount, 0);
  assert.deepEqual(result.routes, []);
  p.wh.set(m.skuId, 2);
  for (const h of p.halls.values()) h.stock.delete(m.skuId);
  for (const detail of [true, false]) {
    const r = projectProduct(p, halls, { ...q, hallId: "未铺" }, "总仓", detail);
    assert.deepEqual(r.routes, []);
    assert.equal(r.item.brokenHallCount, 0);
    assert.equal(r.item.unstockedHallCount, 0);
    assert.equal(r.item.isUnstockedHot, false);
    assert.equal(r.item.hallSold, 0);
    assert.equal(r.item.hallStock, null);
    assert.equal(buildAnalysisList([r.item], { ...q, hallId: "未铺", keyword: "A" }, halls).summary.totalStoreStock, null);
    assert.deepEqual(r.unstocked, []);
    assert.equal(r.stocked[0]?.cells[0]?.stock, null);
  }
});

test("7天零销但近30天已售4件，不整撤、不抽重码、不入单厅压货榜", () => {
  const p = product(), slow = p.halls.get("未铺")!;
  Object.assign(slow, { sold30d: 4, sold14d: 4n, first: "2026-10-01" });
  slow.stock.set(m.skuId, 12);
  const week = { ...q, ...resolveAnalysisDates("7d", q.today), hallId: "未铺" };
  const r = projectProduct(p, halls, week, "总仓");
  assert.equal(r.item.hallSold, 0);
  assert.deepEqual(r.routes, []);
  assert.equal(resolveRankings(r.item, 7).overstock, false);
  slow.sold30d = 1;
  const surplus = projectProduct(p, halls, week, "总仓").routes;
  assert.deepEqual(surplus.map(r => [r.type, r.isFullClear]), [["CROSS", false]]);
});

test("90天售5件但近30天滞销的厅不同时接收总仓或跨厅补货，也不提示缺码待补", () => {
  const p = product(), slow = p.halls.get("未铺")!, hot = p.halls.get("热卖")!;
  const period = { ...q, ...resolveAnalysisDates("90d", q.today), hallId: "未铺" };
  slow.sold.set(m.skuId, 5n);
  slow.stock.set(l.skuId, 3);
  slow.first = "2026-09-01";
  hot.stock.set(m.skuId, 2);
  hot.sold30d = 1;
  for (const qty of [5, 0]) {
    p.wh.set(m.skuId, qty);
    for (const sold30d of [0, 1, 2]) {
      slow.sold30d = sold30d;
      const { routes, item } = projectProduct(p, halls, period, "总仓");
      assert.deepEqual(routes.map(r => r.type), sold30d === 0 ? ["RETURN"] : sold30d === 1 ? [] : [qty ? "WH" : "CROSS"]);
      assert.equal(item.isHallBroken, sold30d === 2);
      assert.equal(item.brokenHallCount, sold30d === 2 ? 1 : 0);
      if (sold30d < 2) assert.doesNotMatch(item.suggestion!, /待补|补货|优先补/);
    }
  }
  assert.deepEqual(computeAllocationRoutes([m], [{ ...target, sold30d: 0, daysSinceArrival: 10 }]), []);
});

test("无热销规格且总仓有货不进缺货榜，只有明确售罄才报缺货", () => {
  const p = product();
  p.halls.get("热卖")!.sold.set(m.skuId, 1n);
  p.halls.get("热卖")!.sold14d = 3n;
  const shortage = () => resolveRankings(projectProduct(p, halls, q, "总仓").item, 30).shortage;
  assert.equal(shortage(), false);
  p.wh.set(l.skuId, 0);
  assert.equal(shortage(), true);
  p.wh.delete(l.skuId);
  assert.equal(shortage(), false);
});

test("不可调拨规格即便热销也不报缺，禁止总仓、跨厅及退仓路线", () => {
  const p = product();
  p.specs.set(m.skuId, { ...m, transferable: false });
  p.halls.get("未铺")!.stock.set(m.skuId, 5);
  for (const qty of [0, 2]) {
    p.wh.set(m.skuId, qty);
    const r = projectProduct(p, halls, q, "总仓");
    assert.deepEqual(r.routes, []);
    assert.equal(r.item.brokenHallCount, 0);
    assert.equal(r.matrix[0]?.isMissing, false);
    assert.equal(resolveRankings(r.item, 30).shortage, false);
  }
});

test("总仓、静默厅或有货厅缺少核准时，列表与详情按各自统计范围传递未知", () => {
  for (const detail of [true, false]) {
    const p = product(), known = projectProduct(p, halls, q, "总仓", detail).item;
    const read = (hallId: string | null = null) => projectProduct(p, halls, { ...q, hallId }, "总仓", detail).item;
    const check = (wh: number | null, stores: number | null) => {
      const row = read();
      assert.deepEqual([row.whStock, row.storeStock, row.totalStock, row.tiedCapital], [wh, stores, null, null]);
      assert.equal(resolveRankings({ ...row, sold: 1 }, 30).overstock, false);
      const s = buildAnalysisList([row, known], q, halls).summary;
      assert.deepEqual([s.totalWhStock, s.totalStoreStock, s.totalTiedCapital, s.totalOverstockQty],
        [wh === null ? null : 40, stores, null, null]);
    };
    p.wh.delete(m.skuId);
    check(null, 0);
    p.wh.set(m.skuId, 0);
    const slow = p.halls.get("未铺")!;
    slow.stock.delete(l.skuId);
    check(20, null);
    assert.equal(read("热卖").tiedCapital, 0);
    slow.stock.set(m.skuId, 12);
    slow.first = "2026-10-01";
    check(20, null);
    const local = read("未铺");
    assert.deepEqual([local.hallStock, local.tiedCapital], [null, null]);
    const summary = buildAnalysisList([local], { ...q, hallId: "未铺", keyword: "A" }, halls).summary;
    assert.deepEqual([summary.totalStoreStock, summary.totalTiedCapital, summary.totalOverstockQty], [null, null, null]);
    p.halls.delete("未铺");
    check(20, null);
  }
});

test("负余额和跨码相抵均保留，负数不作货源，也不把有货规格归入未铺", () => {
  const p = product(), slow = p.halls.get("未铺")!;
  p.wh.set(m.skuId, -2);
  slow.stock.set(l.skuId, -5);
  for (const detail of [false, true]) {
    slow.stock.set(m.skuId, 0);
    const negative = projectProduct(p, halls, q, "总仓", detail);
    const { whStock, storeStock, totalStock, tiedCapital, unstockedHallCount } = negative.item;
    assert.deepEqual([whStock, storeStock, totalStock, tiedCapital, unstockedHallCount], [18, -5, 13, 325, 0]);
    assert.deepEqual(negative.routes, []);
    slow.stock.set(m.skuId, 5);
    const offset = projectProduct(p, halls, q, "总仓", detail);
    assert.equal(offset.item.storeStock, 0);
    assert.equal(offset.item.unstockedHallCount, 0);
    assert.deepEqual(offset.routes.map(r => [r.type, r.lines.map(l => [l.sizeId, l.quantity])]), [["CROSS", [["M", 1]]]]);
  }
});

test("全盘零销压货按实际到货保护期和可执行路线处理", () => {
  const p = product(), slow = p.halls.get("未铺")!;
  p.halls.set("热卖", { ...emptyHallFacts(), stock: new Map(slow.stock) });
  Object.assign(slow, { first: "2026-09-01", last: "2026-12-08" });
  slow.stock.set(m.skuId, 12);
  const run = () => projectProduct(p, halls, q, "总仓", false);
  assert.equal(resolveRankings(run().item, 30).overstock, true);
  assert.equal(run().item.overstockAction, "protected");
  assert.deepEqual(run().routes, []);
  assert.equal(resolveRankings(projectProduct(p, halls, { ...q, hallId: "未铺" }, "总仓").item, 30).overstock, false);
  slow.last = "2026-11-18";
  assert.equal(run().item.overstockAction, "return");
  p.halls.set("热卖", product().halls.get("热卖")!);
  assert.equal(run().item.overstockAction, "transfer");
});

test("成本未知的款不进利润榜，汇总只累加已知款毛利", () => {
  const p = product(), known = projectProduct(p, halls, q, "总仓").item;
  p.halls.get("热卖")!.marginCents = null;
  const unknown = projectProduct(p, halls, q, "总仓").item;
  assert.equal(unknown.totalMargin, null);
  assert.equal(buildAnalysisList([known, unknown], q, halls).summary.totalMargin, 75);
  assert.equal(buildAnalysisList([unknown], q, halls).summary.totalMargin, null);
  assert.equal(buildAnalysisList([known, unknown], { ...q, role: "profit" }, halls).total, 1);
});

test("缺货按可调正库存判定，热码有货不被负码抵消，任一码待核时暂不入榜", () => {
  const p = product();
  const read = () => projectProduct(p, halls, q, "总仓").item;
  p.wh.set(m.skuId, 10);
  p.wh.set(l.skuId, -10);
  assert.equal(read().whStock, 0);
  assert.equal(resolveRankings(read(), 30).shortage, false);
  assert.equal(read().whPositiveStock, 10);
  p.halls.get("热卖")!.sold.set(l.skuId, 4n);
  assert.equal(resolveRankings(read(), 30).shortage, false);
  p.halls.get("热卖")!.sold.delete(l.skuId);
  p.wh.set(m.skuId, 5);
  assert.equal(resolveRankings(read(), 30).shortage, true);
  p.wh.delete(l.skuId);
  assert.equal(resolveRankings(read(), 30).shortage, false);
  assert.equal(read().whPositiveStock, null);
  p.halls.get("热卖")!.sold.clear();
  p.halls.get("热卖")!.sold14d = 2n;
  p.specs.set(l.skuId, { ...l, transferable: false });
  p.wh.set(l.skuId, 20);
  p.wh.set(m.skuId, -1);
  assert.equal(read().whPositiveStock, 0);
  assert.equal(resolveRankings(read(), 30).shortage, true);
});

test("调拨引擎拒绝不安全的总仓和门店数量，其他安全库存仍可部分退仓", () => {
  const unsafe = cell("M", Number.MAX_SAFE_INTEGER + 1);
  assert.deepEqual(computeAllocationRoutes([unsafe], [target]), []);
  const routes = computeAllocationRoutes([m, l], [hall("老店", 0, [unsafe, l])]);
  assert.deepEqual(routes.map(r => [r.isFullClear, r.lines.map(c => c.sizeId)]), [[false, ["L"]]]);
});

test("单码安全、合计超界的退仓逐行精确，路线摘要和备注不多报一件", () => {
  const p = product();
  p.wh.set(m.skuId, 1);
  const slow = p.halls.get("未铺")!;
  slow.stock.set(m.skuId, Number.MAX_SAFE_INTEGER);
  slow.stock.set(l.skuId, 4);
  const { item, routes } = projectProduct(p, halls, { ...q, hallId: "未铺" }, "总仓");
  const back = routes.find(r => r.type === "RETURN")!;
  assert.deepEqual(back.lines.map(l => l.quantity), [Number.MAX_SAFE_INTEGER, 4]);
  assert.match(back.note, /9007199254740995 件/);
  assert.equal(item.overstockRoute?.quantity, "9007199254740995");
  assert.deepEqual([item.hallStock, item.storeStock, item.totalStock, item.tiedCapital], [null, null, null, null]);
});

test("跨款销量先精确抵消再校验，最终合计不安全则拒绝整份榜单", () => {
  const { item } = projectProduct(product(), halls, q, "总仓");
  const rows = [Number.MAX_SAFE_INTEGER, 2, -Number.MAX_SAFE_INTEGER].map((sold, i) => ({ ...item, productId: String(i), sold }));
  const search = { ...q, keyword: "A" };
  assert.equal(buildAnalysisList(rows, search, halls).summary.totalSold, 2);
  assert.throws(() => buildAnalysisList(rows.slice(0, 2), search, halls), { code: "UNSAFE_SALES_QUANTITY" });
});

test("安全整数分值也须满足元金额展示上限，均价、毛利、占压成本与汇总不能丢分", () => {
  for (const sign of [1n, -1n]) {
    const cents = sign * 9007199254740991n;
    assert.equal(amount(cents), null);
    assert.equal(amount(sign * 90071992547409n), Number(sign) * 900719925474.09);
    assert.equal(amount(sign * 90071992547410n), null);
    const p = product(), h = p.halls.get("热卖")!;
    h.sold.set(m.skuId, 1n);
    h.retailSold = 1n;
    h.retailCents = h.marginCents = cents;
    p.wh.set(l.skuId, Number(cents));
    const { item, listEntry } = projectProduct({ ...p, costCents: 1n }, halls, q, "总仓");
    assert.deepEqual([item.avgPrice, item.unitMargin, item.totalMargin, item.tiedCapital], [null, null, null, null]);
    const summary = buildAnalysisList([listEntry], q, halls).summary;
    assert.deepEqual([summary.totalMargin, summary.totalTiedCapital], [null, null]);
    h.marginCents = sign * 45035996273705n;
    const row = projectProduct(p, halls, q, "总仓").listEntry;
    assert.equal(row.item.totalMargin, Number(sign) * 450359962737.05);
    assert.equal(buildAnalysisList([row, row], q, halls).summary.totalMargin, null);
    assert.equal(buildAnalysisList([listEntry, row], q, halls).summary.totalMargin, null);
  }
});

test("占压成本按分精确相乘，单款正负溢出及多款合计溢出均返回未知", () => {
  function priced(stock: number, cost: number) {
    const p = product();
    p.wh.set(l.skuId, stock);
    return projectProduct({ ...p, base: { ...p.base, cost } }, halls, q, "总仓").listEntry;
  }
  const summary = (...rows: ReturnType<typeof priced>[]) => buildAnalysisList(rows, q, halls).summary.totalTiedCapital;
  assert.equal(priced(3, 0.29).item.tiedCapital, 0.87);
  for (const sign of [-1, 1]) {
    const large = priced(sign * 45035996273704, 0.02);
    const cent = priced(sign, 0.01);
    assert.equal(large.item.tiedCapital, sign * 900719925474.08);
    assert.equal(summary(large, cent), sign * 900719925474.09);
    assert.equal(summary(large, cent, cent), null);
    assert.equal(summary(large, cent, cent, priced(-sign * 45035996273704, 0.02)), sign * 0.02);
    assert.equal(priced(sign * 4503599627370495, 0.02).item.tiedCapital, null);
    const overflow = priced(sign * 4503599627370496, 0.02);
    assert.equal(overflow.item.tiedCapital, null);
    assert.equal(summary(overflow, cent), null);
  }
});

test("sumStock 与榜单跨款汇总均按 BigInt 精确带符号累加，不因中途越界丢失最终合法余额", () => {
  assert.equal(momentumPct(63, 40), 58);
  assert.equal(momentumPct(17, 40), -58);
  assert.throws(() => momentumPct(9007199254740988, 3), { code: "UNSAFE_SALES_QUANTITY" });
  assert.equal(sumStock([Number.MAX_SAFE_INTEGER, 2, -Number.MAX_SAFE_INTEGER]), 2);
  assert.equal(sumStock([Number.MAX_SAFE_INTEGER, 2, null]), null);
  assert.equal(sumStock([Number.MAX_SAFE_INTEGER, 2]), null);
  const make = (id: string, wh: number) => {
    const p = product();
    p.wh.set(l.skuId, wh);
    return projectProduct({ ...p, base: { ...p.base, productId: id, productCode: id } }, halls, q, "总仓", false).listEntry;
  };
  const s = buildAnalysisList([make("a", Number.MAX_SAFE_INTEGER), make("b", 2), make("c", -Number.MAX_SAFE_INTEGER)], q, halls).summary;
  assert.equal(s.totalWhStock, 2);
});

test("零售与团购退货相抵导致净销量为0且库存为0时，仍参与最高/最低均价营业厅计算", () => {
  const p = product();
  const h1 = p.halls.get("热卖")!;
  const h2 = p.halls.get("未铺")!;
  h1.sold.set(m.skuId, 4n);
  h1.retailSold = 4n;
  h1.retailCents = 40000n;
  h2.sold.set(m.skuId, 0n);
  h2.retailSold = 1n;
  h2.retailCents = 20000n;
  const { item, unstocked } = projectProduct(p, halls, q, "总仓", true);
  assert.equal(item.avgPrice, 120);
  assert.equal(item.highestPriceHall?.hallId, "未铺");
  assert.equal(item.highestPriceHall?.avgPrice, 200);
  assert.equal(item.lowestPriceHall?.hallId, "热卖");
  assert.equal(item.lowestPriceHall?.avgPrice, 100);
  assert.ok(!unstocked.some(h => h.hallId === "未铺"));
  assert.equal(assessCapacity(5, 0, 1).suggestion, "库存待核，暂缓建议");
  assert.deepEqual(computeAllocationRoutes([m], [hall("停滞", 0, [cell("M", 3)], 35)], "总仓", false), []);
  const p2 = product();
  p2.halls.get("未铺")!.everSold = true;
  assert.equal(projectProduct(p2, halls, q, "总仓", false).item.unstockedHallCount, 0);
  assert.equal(projectProduct(p2, halls, q, "总仓", true).unstocked.length, 0);
  const p3 = product();
  p3.halls.get("未铺")!.stock.set(m.skuId, 12);
  assert.equal(projectProduct(p3, halls, { ...q, hallId: "未铺" }, "总仓", false).item.isHallOverstock, true);
});

test("利润款按当前范围单件毛利前25%动态取线，全盘需满3件、单店满1件，支持单件毛利/毛利额/毛利率切换排序", () => {
  const mk = (code: string, sold: number, unitMargin: number, revenueYuan: number, hallId: string | null = null) => {
    const p = product();
    const h = p.halls.get("热卖")!;
    h.sold.set(m.skuId, BigInt(sold));
    h.marginCents = BigInt(Math.round(unitMargin * sold * 100));
    h.revenueCents = BigInt(Math.round(revenueYuan * 100));
    return projectProduct({ ...p, base: { ...p.base, productId: code, productCode: code } }, halls, { ...q, hallId }, "总仓", false).listEntry;
  };
  // 冬季高单价池（9款）：单件毛利 800, 750, 700, 600..50，前25%线为 index=Math.floor(8*0.25)=2 即 700
  const winter = [
    mk("W1", 2, 800, 2000),   // 销量不足3件，全盘不进利润榜
    mk("W2", 4, 700, 4000),   // 700 >= 700 且销量4，单件毛利700，毛利额2800，毛利率70%
    mk("W3", 10, 750, 9000),  // 750 >= 700 且销量10，单件毛利750，毛利额7500，毛利率83.3%
    mk("W4", 20, 600, 15000), // 低于动态门槛700
    mk("W5", 5, 500, 3000),
    mk("W6", 5, 400, 2500),
    mk("W7", 5, 300, 2000),
    mk("W8", 5, 100, 1000),
    mk("W9", 5, 50, 500),
  ];
  assert.equal(resolveProfitThreshold(winter), 700);
  const wDefault = buildAnalysisList(winter, { ...q, role: "profit" }, halls);
  assert.deepEqual(wDefault.items.map(i => i.productCode), ["W3", "W2"]);
  assert.equal(wDefault.roleCounts.profit, 2);
  assert.equal(wDefault.items[0]?.marginRate, 83.3);
  const wByMargin = buildAnalysisList(winter, { ...q, role: "profit", sortCol: "margin" }, halls);
  assert.deepEqual(wByMargin.items.map(i => i.productCode), ["W3", "W2"]);
  // 构造单件毛利与毛利额/毛利率排序不同的三款验证切换
  const tri = [
    mk("P1", 3, 900, 3600),   // unit 900, total 2700, rate 75.0%
    mk("P2", 10, 600, 6500),  // unit 600, total 6000, rate 92.3%
    mk("P3", 4, 700, 3200),   // unit 700, total 2800, rate 87.5%
    mk("P4", 4, 100, 500),
    mk("P5", 4, 100, 500),
    mk("P6", 4, 100, 500),
    mk("P7", 4, 100, 500),
    mk("P8", 4, 100, 500),
    mk("P9", 4, 100, 500),
  ];
  assert.equal(resolveProfitThreshold(tri), 600);
  assert.deepEqual(buildAnalysisList(tri, { ...q, role: "profit", sortCol: "" }, halls).items.map(i => i.productCode), ["P1", "P3", "P2"]);
  assert.deepEqual(buildAnalysisList(tri, { ...q, role: "profit", sortCol: "margin" }, halls).items.map(i => i.productCode), ["P2", "P3", "P1"]);
  assert.deepEqual(buildAnalysisList(tri, { ...q, role: "profit", sortCol: "rate" }, halls).items.map(i => i.productCode), ["P2", "P3", "P1"]);
  // 夏季低单价池：单件毛利 320..80，动态门槛自动降到 280，仍能精准挑出夏装高毛利主力款
  const summer = [
    mk("S1", 5, 320, 2000),
    mk("S2", 6, 280, 2000),
    mk("S3", 8, 220, 2000),
    mk("S4", 8, 180, 1800),
    mk("S5", 8, 150, 1500),
    mk("S6", 8, 120, 1200),
    mk("S7", 8, 100, 1000),
    mk("S8", 8, 80, 900),
  ];
  assert.equal(resolveProfitThreshold(summer), 280);
  assert.deepEqual(buildAnalysisList(summer, { ...q, role: "profit" }, halls).items.map(i => i.productCode), ["S1", "S2"]);
  // 单店模式动销门槛放宽至 >= 1 件；亏损款永不入利润榜
  const storePool = [mk("ST1", 1, 500, 700, "热卖"), mk("ST2", 2, -50, 200, "热卖")];
  assert.deepEqual(buildAnalysisList(storePool, { ...q, hallId: "热卖", role: "profit" }, halls).items.map(i => i.productCode), ["ST1"]);
  const lossOnly = [mk("L1", 5, -20, 500)];
  assert.equal(buildAnalysisList(lossOnly, { ...q, role: "profit" }, halls).items.length, 0);
  // 无利润权限时 marginRate 为 null，且按毛利/毛利率排序不生效
  const noProfit = projectProduct(product(), halls, { ...q, canViewProfit: false }, "总仓", false).item;
  assert.equal(noProfit.marginRate, null);
});

test("历史已售罄零库存或未达补货资格的营业厅，尺码格不标缺也不计入好卖缺码", () => {
  const p = product();
  const cold = emptyHallFacts();
  cold.stock.set(m.skuId, 0);
  cold.stock.set(l.skuId, 0);
  cold.everSold = true;
  p.halls.set("未铺", cold);
  const { stocked } = projectProduct(p, halls, q, "总仓", true);
  const hotHall = stocked.find(h => h.hallId === "热卖")!;
  const coldHall = stocked.find(h => h.hallId === "未铺")!;
  assert.equal(hotHall.isBroken, true);
  assert.deepEqual(hotHall.cells.map(c => c.isMissing), [true, false]);
  assert.equal(coldHall.isBroken, false);
  assert.deepEqual(coldHall.cells.map(c => c.isMissing), [false, false]);
});
