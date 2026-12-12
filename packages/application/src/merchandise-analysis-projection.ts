import type {
  AllocationRoute, AnalysisItem, AnalysisQuery, AnalysisSpec, Hall, HallAnalysis, PriceHall,
  ProductBase, RouteSummary, Spec, StockCell, Trend,
} from "./merchandise-analysis-contracts.ts";
import {
  addStock, canReplenish, computeAllocationRoutes, daysBetween, donorPolicy, isSpecHotSize, isStoreProvenSize,
  momentumPct, newArrival, routeQuantity, sumStock,
} from "./merchandise-analysis-engine.ts";

export interface HallFacts {
  readonly stock: Map<string, number>;
  readonly sold: Map<string, number>;
  outletStock: number | null;
  outletSold: number;
  retailSold: number;
  retailCents: number;
  marginCents: number | null;
  sold30d: number;
  sold14d: number;
  prev14d: number;
  lySold: number | null;
  first: string | null;
  last: string | null;
}
export interface ProductFacts {
  readonly base: ProductBase;
  readonly fallbackCost?: number | null;
  readonly specs: Map<string, AnalysisSpec>;
  readonly wh: Map<string, number>;
  readonly halls: Map<string, HallFacts>;
}

export function emptyHallFacts(): HallFacts {
  return { stock: new Map(), sold: new Map(), outletStock: 0, outletSold: 0,
    retailSold: 0, retailCents: 0, marginCents: 0, sold30d: 0, sold14d: 0, prev14d: 0, lySold: null, first: null, last: null };
}
function sum(values: Iterable<number>) {
  let total = 0;
  for (const n of values) total += n;
  return total;
}
function trend(f: HallFacts): Trend {
  const sold = sum(f.sold.values());
  return { sold, sold14d: f.sold14d, prev14d: f.prev14d, lySold: f.lySold,
    momentumPct: momentumPct(f.sold14d, f.prev14d), outletSold: f.outletSold, bulkSold: sold - f.retailSold,
    avgPrice: f.retailSold > 0 ? f.retailCents / 100 / f.retailSold : null };
}
function aggregate(halls: Iterable<HallFacts>) {
  const total = emptyHallFacts();
  for (const h of halls) {
    for (const [id, qty] of h.sold) total.sold.set(id, (total.sold.get(id) ?? 0) + qty);
    total.retailSold += h.retailSold;
    total.retailCents += h.retailCents;
    total.outletSold += h.outletSold;
    total.sold14d += h.sold14d;
    total.prev14d += h.prev14d;
    if (h.lySold !== null) total.lySold = (total.lySold ?? 0) + h.lySold;
    total.marginCents = h.marginCents === null || total.marginCents === null ? null : total.marginCents + h.marginCents;
  }
  return total;
}

function buildMatrix(facts: ProductFacts, all: HallFacts): StockCell[] {
  const totals = new Map<string, number>();
  const key = (s: Spec) => s.colorId + "/" + s.fitId;
  for (const s of facts.specs.values()) {
    totals.set(key(s), (totals.get(key(s)) ?? 0) + (all.sold.get(s.skuId) ?? 0));
  }
  return [...facts.specs.values()].map(s => {
    const sold = all.sold.get(s.skuId) ?? 0;
    const stock = facts.wh.get(s.skuId) ?? null;
    const isHot = s.transferable && isSpecHotSize(sold, totals.get(key(s)) ?? 0);
    return { ...s, sold, stock, isHot, isMissing: stock === 0 && isHot };
  });
}

function hallAnalysis(h: Hall, f: HallFacts, matrix: readonly StockCell[], today: string): HallAnalysis {
  const sales = trend(f);
  const cells = matrix.map(c => {
    const stock = f.stock.get(c.skuId) ?? null;
    const sold = f.sold.get(c.skuId) ?? 0;
    return { ...c, sold, stock, isMissing: c.transferable && stock === 0 && isStoreProvenSize(c.isHot, sold) };
  });
  const stock = cells.length ? sumStock(cells.map(c => c.stock)) : null;
  const row = { ...h, ...sales, cells, sold30d: f.sold30d, stockComplete: stock !== null, stock, outletStock: f.outletStock,
    firstArrivalDate: f.first, lastArrivalDate: f.last,
    daysInHall: f.first ? daysBetween(f.first, today) : null,
    daysSinceArrival: f.last ? daysBetween(f.last, today) : null };
  return { ...row, isBroken: canReplenish(row) && cells.some(c => c.isMissing) };
}

function summarize(route?: AllocationRoute): RouteSummary | null {
  if (!route) return null;
  const { lines, ...summary } = route;
  return { ...summary, quantity: routeQuantity(lines) };
}
function priceHall(h?: HallAnalysis): PriceHall | null {
  return h && h.avgPrice !== null ? { hallId: h.hallId, hallName: h.hallName, city: h.city, avgPrice: h.avgPrice } : null;
}

export function projectProduct(facts: ProductFacts, halls: readonly Hall[], q: AnalysisQuery, sourceName: string, detail = true) {
  const all = aggregate(facts.halls.values());
  const global = trend(all);
  const matrix = buildMatrix(facts, all);
  const stocked: HallAnalysis[] = [];
  const unstocked: HallAnalysis[] = [];
  const canTransfer = matrix.some(c => c.transferable);
  let selected: HallAnalysis | undefined, unstockedHallCount = 0;
  let storeStock: number | null = 0;
  for (const h of halls) {
    const f = facts.halls.get(h.hallId);
    // 列表未铺计数不必为每个空厅展开全款矩阵。
    const hasBalance = f && [...f.stock.values()].some(qty => qty !== 0);
    if (!detail && h.hallId !== q.hallId && !f?.sold.size && !hasBalance) {
      if (!matrix.length || !f || !matrix.every(c => f.stock.has(c.skuId))) storeStock = null;
      else if (canTransfer) unstockedHallCount++;
      continue;
    }
    const row = hallAnalysis(h, f ?? emptyHallFacts(), matrix, q.today);
    storeStock = addStock(storeStock, row.stock);
    if (h.hallId === q.hallId) selected = row;
    if (hasBalance || row.sold !== 0) stocked.push(row);
    else if (canTransfer && row.stockComplete) {
      unstocked.push(row);
      unstockedHallCount++;
    }
  }
  const routes = computeAllocationRoutes(matrix, stocked, sourceName);
  const cross = routes.filter(r => r.type === "CROSS");
  const whCovered = new Map(routes.filter(r => r.type === "WH").map(r => [r.toHallId, r.lines.length]));
  const broken = stocked.filter(h => h.isBroken);
  const byStock = new Map(stocked.map(h => [h.hallId, h.stock ?? -Infinity]));
  const worst = cross.toSorted((a, b) => byStock.get(b.fromHallId!)! - byStock.get(a.fromHallId!)!)[0];
  const overstockRoute = worst ?? routes.find(r => r.type === "RETURN");
  const holding = stocked.filter(h => h.cells.some(c => c.transferable && (c.stock ?? 0) > 0));
  const protectedOnly = holding.length > 0 && holding.every(newArrival);
  const priced = stocked.filter(h => h.avgPrice !== null).sort((a, b) => b.avgPrice! - a.avgPrice!);
  const whStock = matrix.length ? sumStock(matrix.map(c => c.stock)) : null;
  const totalStock = addStock(whStock, storeStock);
  const hot = matrix.filter(c => c.isHot);
  const positive = (c: StockCell) => c.stock === null ? null : c.transferable ? Math.max(0, c.stock) : 0;
  const whPositiveStock = whStock === null ? null : sumStock(matrix.map(positive));
  const whHotStock = sumStock(hot.map(positive));
  const scoped = selected ? facts.halls.get(selected.hallId) ?? emptyHallFacts() : all;
  const totalMargin = q.canViewProfit && scoped.marginCents !== null ? scoped.marginCents / 100 : null;
  const hallStock = selected?.stockComplete ? selected.stock : null;
  const capitalStock = q.hallId ? hallStock : totalStock;
  const units = selected?.sold ?? global.sold;
  const isUnstockedHot = global.sold >= 15 && !!selected && unstocked.includes(selected);
  const related = selected && routes.find(r => r.fromHallId === selected.hallId || r.toHallId === selected.hallId);
  const suggestion = !selected ? null : related ? `${related.fromName} → ${related.toName}，${related.note}`
    : isUnstockedHot ? "全盘畅销，建议评估铺货" : selected.isBroken ? "缺码待补" :
      (selected.stock ?? 0) > 0 && newArrival(selected) ? "新到保护期，暂不抽调" : "暂无调配建议";
  const item: AnalysisItem = {
    ...facts.base, ...global, whStock, whPositiveStock, storeStock, totalStock, whHotStock, canTransfer,
    hasAnyHotSpec: hot.length > 0, needReorder: global.momentumPct >= 0 && (global.lySold === null || global.lySold >= 30),
    totalMargin, unitMargin: units > 0 && totalMargin !== null ? totalMargin / units : null,
    tiedCapital: facts.base.cost === null || capitalStock === null ? null : Math.round(facts.base.cost * 100) * capitalStock / 100,
    brokenHallCount: broken.length,
    needCrossHallCount: broken.filter(h => h.cells.filter(c => c.isMissing && facts.wh.has(c.skuId)).length > (whCovered.get(h.hallId) ?? 0)).length,
    sellingHallCount: stocked.filter(h => h.sold > 0).length,
    stockedHallCount: stocked.length, totalHallCount: halls.length, unstockedHallCount,
    highestPriceHall: priceHall(priced[0]), lowestPriceHall: priceHall(priced.at(-1)),
    preferredCross: summarize(cross[0]), overstockRoute: summarize(overstockRoute),
    overstockAction: worst ? "transfer" : overstockRoute ? "return" : protectedOnly ? "protected" : "observe",
    isHallOverstock: !!selected && hallStock !== null && hallStock >= 3 && (selected.daysInHall ?? 0) >= 21 && donorPolicy(selected) !== "protected",
    hallSold: selected?.sold ?? null, hallStock, hallDays: selected?.daysInHall ?? null,
    hallAvgPrice: selected?.avgPrice ?? null, hallSold14d: selected?.sold14d ?? null,
    hallPrev14d: selected?.prev14d ?? null, hallMomentumPct: selected?.momentumPct ?? null, hallLySold: selected?.lySold ?? null,
    hallBulkSold: selected?.bulkSold ?? null, hallOutletSold: selected?.outletSold ?? null, hallOutletStock: selected?.outletStock ?? null,
    isHallBroken: selected?.isBroken ?? false, isUnstockedHot, suggestion,
  };
  return { item, routes, matrix, stocked, unstocked };
}
