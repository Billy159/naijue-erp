import type {
  AllocationRoute, AnalysisItem, AnalysisQuery, AnalysisSpec, Hall, HallAnalysis, PriceHall,
  ProductBase, RouteSummary, Spec, StockCell, Trend, WarehouseActionCode,
} from "./merchandise-analysis-contracts.ts";
import {
  addStock, amount, canReplenish, changePct, computeAllocationRoutes, daysBetween, donorPolicy, isOffSeasonProduct, isSpecHotSize,
  isStoreProvenSize, momentumPct, moneyCents, newArrival, routeQuantity, safeSales, sumStock,
} from "./merchandise-analysis-engine.ts";

export interface HallFacts {
  readonly stock: Map<string, number>;
  readonly sold: Map<string, bigint>;
  outletStock: number | null;
  outletSold: bigint;
  retailSold: bigint;
  retailCents: bigint;
  revenueCents: bigint;
  marginCents: bigint | null;
  sold60d: number;
  liveSold60d?: number;
  sold30d: bigint;
  prevSold30d: bigint;
  rev30dCents: bigint;
  prevRev30dCents: bigint;
  lyRevCents: bigint | null;
  sold14d: bigint;
  prev14d: bigint;
  lySold: bigint | null;
  first: string | null;
  last: string | null;
  everSold?: boolean;
  hasWarehouseNeg?: boolean;
  negSkus?: Set<string>;
}
export interface ProductFacts {
  readonly base: ProductBase;
  readonly costCents?: bigint | null;
  readonly fallbackCostCents?: bigint | null;
  readonly soldByColorFit: Map<string, bigint>;
  readonly specs: Map<string, AnalysisSpec>;
  readonly wh: Map<string, number>;
  readonly halls: Map<string, HallFacts>;
}

export function emptyHallFacts(): HallFacts {
  return {
    stock: new Map(), sold: new Map(), outletStock: 0, outletSold: 0n,
    retailSold: 0n, retailCents: 0n, revenueCents: 0n, marginCents: 0n,
    sold60d: 0, sold30d: 0n, prevSold30d: 0n, rev30dCents: 0n, prevRev30dCents: 0n, lyRevCents: null,
    sold14d: 0n, prev14d: 0n, lySold: null, first: null, last: null, everSold: false,
  };
}
function sum(values: Iterable<bigint>) {
  let total = 0n;
  for (const n of values) total += n;
  return total;
}
function divideCentsRoundHalfUp(totalCents: bigint, qty: bigint): bigint {
  const sign = (totalCents < 0n) !== (qty < 0n) ? -1n : 1n;
  const absCents = totalCents < 0n ? -totalCents : totalCents;
  const absQty = qty < 0n ? -qty : qty;
  return sign * ((absCents * 2n + absQty) / (2n * absQty));
}
function trend(f: HallFacts): Trend {
  const sold = sum(f.sold.values());
  const sold14d = safeSales(f.sold14d), prev14d = safeSales(f.prev14d);
  const sold30d = safeSales(f.sold30d), prevSold30d = safeSales(f.prevSold30d);
  const lySold = f.lySold === null ? null : safeSales(f.lySold);
  const lyRevenue = f.lyRevCents === null ? null : amount(f.lyRevCents);
  return {
    sold: safeSales(sold),
    revenue: amount(f.revenueCents) ?? 0,
    sold30d,
    prevSold30d,
    soldMomPct: changePct(f.sold30d, f.prevSold30d, 5n),
    soldYoyPct: changePct(sold, f.lySold, 5n),
    revenue30d: amount(f.rev30dCents) ?? 0,
    prevRevenue30d: amount(f.prevRev30dCents) ?? 0,
    lyRevenue,
    revenueMomPct: changePct(f.rev30dCents, f.prevRev30dCents),
    revenueYoyPct: changePct(f.revenueCents, f.lyRevCents),
    sold14d, prev14d, lySold,
    momentumPct: momentumPct(sold14d, prev14d),
    outletSold: safeSales(f.outletSold),
    bulkSold: safeSales(sold - f.retailSold),
    avgPrice: safeSales(f.retailSold) > 0 ? amount(divideCentsRoundHalfUp(f.retailCents, f.retailSold)) : null,
  };
}
function aggregate(halls: Iterable<HallFacts>) {
  const total = emptyHallFacts();
  for (const h of halls) {
    for (const [id, qty] of h.sold) total.sold.set(id, (total.sold.get(id) ?? 0n) + qty);
    total.retailSold += h.retailSold;
    total.retailCents += h.retailCents;
    total.revenueCents += h.revenueCents;
    total.outletSold += h.outletSold;
    total.sold30d += h.sold30d;
    total.prevSold30d += h.prevSold30d;
    total.rev30dCents += h.rev30dCents;
    total.prevRev30dCents += h.prevRev30dCents;
    total.sold14d += h.sold14d;
    total.prev14d += h.prev14d;
    if (h.lySold !== null) total.lySold = (total.lySold ?? 0n) + h.lySold;
    if (h.lyRevCents !== null) total.lyRevCents = (total.lyRevCents ?? 0n) + h.lyRevCents;
    total.marginCents = h.marginCents === null || total.marginCents === null ? null : total.marginCents + h.marginCents;
  }
  return total;
}

export const colorFitKey = (s: Spec) => s.colorId + "/" + s.fitId;
function buildMatrix(facts: ProductFacts, all: HallFacts): StockCell[] {
  return [...facts.specs.values()].map(s => {
    const sold = safeSales(all.sold.get(s.skuId) ?? 0n);
    const stock = facts.wh.get(s.skuId) ?? null;
    const isHot = s.transferable && isSpecHotSize(sold, facts.soldByColorFit.get(colorFitKey(s)) ?? 0n);
    return { ...s, sold, stock, isHot, isMissing: stock === 0 && isHot };
  });
}

function hallAnalysis(
  h: Hall, f: HallFacts, matrix: readonly StockCell[], today: string, globalAvgPrice: number | null, offSeason: boolean,
): HallAnalysis & { readonly liveSold60d?: number } {
  const sales = trend(f);
  const daysInHall = f.first ? Math.max(0, daysBetween(f.first, today)) : null;
  const daysSinceArrival = f.last ? Math.max(0, daysBetween(f.last, today)) : null;
  const eligible = canReplenish({ sold: sales.sold, sold60d: f.sold60d, ...(f.liveSold60d !== undefined ? { liveSold60d: f.liveSold60d } : {}), daysInHall, daysSinceArrival });
  const cfStats = new Map<string, { hot: number; hotIn: number }>();
  const rawCells = matrix.map(c => {
    const stock = f.stock.get(c.skuId) ?? null, sold = safeSales(f.sold.get(c.skuId) ?? 0n), proven = isStoreProvenSize(c.isHot, sold);
    const k = colorFitKey(c), st = cfStats.get(k) ?? { hot: 0, hotIn: 0 };
    if (c.transferable && proven) { st.hot++; if ((stock ?? 0) > 0) st.hotIn++; }
    cfStats.set(k, st);
    return { c, stock, sold, proven, k };
  });
  const cells = rawCells.map(({ c, stock, sold, proven, k }) => {
    const st = cfStats.get(k)!, offset = f.negSkus?.has(c.skuId) ?? false;
    return { ...c, sold, stock, isMissing: eligible && c.transferable && stock === 0 && !offset && proven && (st.hot < 2 || st.hotIn > 0) };
  });
  const stock = cells.length ? sumStock(cells.map(c => c.stock)) : null;
  const isBroken = eligible && cells.some(c => c.isMissing);
  const policy = donorPolicy({ sold60d: f.sold60d, ...(f.liveSold60d !== undefined ? { liveSold60d: f.liveSold60d } : {}), daysInHall, daysSinceArrival });
  const actions: WarehouseActionCode[] = [];
  if (isBroken) actions.push("missing");
  if (!offSeason && policy === "full" && (stock ?? 0) >= 3) actions.push("return");
  else if (!offSeason && policy === "surplus" && (stock ?? 0) >= 5) actions.push("slow");
  if (sales.avgPrice !== null && globalAvgPrice !== null && globalAvgPrice > 0 &&
      globalAvgPrice - sales.avgPrice >= 100 && (globalAvgPrice - sales.avgPrice) / globalAvgPrice >= 0.20) {
    actions.push("price");
  }
  return {
    ...h, ...sales, cells, sold60d: f.sold60d, ...(f.liveSold60d !== undefined ? { liveSold60d: f.liveSold60d } : {}),
    stockComplete: stock !== null, stock, outletStock: f.outletStock,
    firstArrivalDate: f.first, lastArrivalDate: f.last, daysInHall, daysSinceArrival,
    ...(f.hasWarehouseNeg ? { hasWarehouseNeg: true } : {}), isBroken, actions,
  };
}

function summarize(route?: AllocationRoute): RouteSummary | null {
  if (!route) return null;
  const { lines, ...summary } = route;
  return { ...summary, quantity: routeQuantity(lines) };
}
function priceHall(h?: HallAnalysis): PriceHall | null {
  return h && h.avgPrice !== null ? { hallId: h.hallId, hallName: h.hallName, city: h.city, avgPrice: h.avgPrice } : null;
}

export function projectProduct(
  facts: ProductFacts, halls: readonly Hall[], q: AnalysisQuery, sourceName: string, detail = true, allowReturn = true,
) {
  const all = aggregate(facts.halls.values());
  const global = trend(all);
  const matrix = buildMatrix(facts, all);
  const stocked: HallAnalysis[] = [];
  const unstocked: HallAnalysis[] = [];
  const pricedHalls: HallAnalysis[] = [];
  const storeStocks: (number | null)[] = [];
  const canTransfer = matrix.some(c => c.transferable);
  let selected: HallAnalysis | undefined, unstockedHallCount = 0, retailHallCount = 0;
  const offSeason = isOffSeasonProduct(facts.base.seasons, q.today);
  for (const h of halls) {
    const f = facts.halls.get(h.hallId);
    if (f && f.retailSold > 0n) retailHallCount++;
    const hasBalance = Boolean(f && (f.hasWarehouseNeg || [...f.stock.values()].some(qty => qty !== 0)));
    const hadHistory = Boolean(f && (f.everSold || f.sold.size > 0 || f.retailSold > 0n || f.sold60d !== 0 || f.sold30d !== 0n || f.prevSold30d !== 0n || f.sold14d !== 0n || f.prev14d !== 0n || f.lySold !== null || f.first !== null));
    if (!detail && h.hallId !== q.hallId && !hadHistory && !hasBalance) {
      if (!matrix.length || !f || !matrix.every(c => f.stock.has(c.skuId))) storeStocks.push(null);
      else if (canTransfer) unstockedHallCount++;
      continue;
    }
    const row = hallAnalysis(h, f ?? emptyHallFacts(), matrix, q.today, global.avgPrice, offSeason);
    storeStocks.push(row.stock);
    if (row.avgPrice !== null) pricedHalls.push(row);
    if (h.hallId === q.hallId) selected = row;
    if (hasBalance || row.sold !== 0 || hadHistory) stocked.push(row);
    else if (canTransfer && row.stockComplete) {
      unstocked.push(row);
      unstockedHallCount++;
    }
  }
  const storeStock = sumStock(storeStocks);
  const routes = computeAllocationRoutes(matrix, stocked, sourceName, allowReturn);
  const cross = routes.filter(r => r.type === "CROSS");
  const whCovered = new Map(routes.filter(r => r.type === "WH").map(r => [r.toHallId, r.lines.length]));
  const broken = stocked.filter(h => h.isBroken);
  const byStock = new Map(stocked.map(h => [h.hallId, h.stock ?? -Infinity]));
  const worst = cross.toSorted((a, b) => byStock.get(b.fromHallId!)! - byStock.get(a.fromHallId!)!)[0];
  const overstockRoute = worst ?? routes.find(r => r.type === "RETURN");
  const holding = stocked.filter(h => h.cells.some(c => c.transferable && (c.stock ?? 0) > 0));
  const protectedOnly = holding.length > 0 && holding.every(newArrival);
  const priced = pricedHalls.sort((a, b) => b.avgPrice! - a.avgPrice!);
  const whStock = matrix.length ? sumStock(matrix.map(c => c.stock)) : null;
  const totalStock = addStock(whStock, storeStock);
  const hot = matrix.filter(c => c.isHot);
  const positive = (c: StockCell) => c.stock === null ? null : c.transferable ? Math.max(0, c.stock) : 0;
  const whPositiveStock = whStock === null ? null : sumStock(matrix.map(positive));
  const whHotStock = sumStock(hot.map(positive));
  const scoped = selected ? facts.halls.get(selected.hallId) ?? emptyHallFacts() : all;
  const scopedRevenueCents = scoped.revenueCents;
  const marginCents = q.canViewProfit ? scoped.marginCents : null;
  const revenueCentsForMargin = q.canViewProfit ? scoped.revenueCents : null;
  const rawRate = marginCents !== null && revenueCentsForMargin !== null && revenueCentsForMargin > 0n
    ? divideCentsRoundHalfUp(marginCents * 1000n, revenueCentsForMargin) : null;
  const marginRate = rawRate !== null && rawRate >= -BigInt(Number.MAX_SAFE_INTEGER) && rawRate <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(rawRate) / 10 : null;
  const totalMargin = amount(marginCents);
  const hallStock = selected?.stockComplete ? selected.stock : null;
  const capitalStock = q.hallId ? hallStock : totalStock;
  const costCents = !q.canViewProfit ? null : (facts.costCents === undefined ? moneyCents(facts.base.cost) : facts.costCents);
  const capitalCents = !q.canViewProfit || capitalStock === null || costCents === null ? null : BigInt(capitalStock) * costCents;
  const units = selected?.sold ?? global.sold;
  const isUnstockedHot = global.sold >= 15 && !!selected && unstocked.includes(selected);
  const related = selected && routes.find(r => r.fromHallId === selected.hallId || r.toHallId === selected.hallId);
  const suggestion = !selected ? null : related ? `${related.fromName} → ${related.toName}，${related.note}`
    : isUnstockedHot ? "全盘畅销，建议评估铺货" : selected.isBroken ? "缺码待补" :
      (selected.stock ?? 0) > 0 && newArrival(selected) ? "新到保护期，暂不抽调" : "暂无调配建议";

  const needReorder = global.momentumPct >= 0 && (global.lySold === null || global.lySold >= 30);
  const actionCounts: Partial<Record<WarehouseActionCode, number>> = {};
  if (!selected && canTransfer && whStock !== null && whPositiveStock !== null &&
      (global.sold >= 5 || global.sold30d >= 3) &&
      (whPositiveStock === 0 || (hot.length > 0 && whHotStock !== null && whHotStock <= 5)) && needReorder) {
    actionCounts.reorder = 1;
  }
  const actionScope = selected ? [selected] : stocked;
  for (const h of actionScope) {
    for (const a of h.actions) actionCounts[a] = (actionCounts[a] ?? 0) + 1;
  }

  const item: AnalysisItem = {
    ...facts.base, cost: q.canViewProfit ? facts.base.cost : null, ...global,
    whStock, whPositiveStock, storeStock, totalStock, whHotStock, canTransfer,
    hasAnyHotSpec: hot.length > 0, needReorder,
    totalMargin, unitMargin: units > 0 && marginCents !== null ? amount(divideCentsRoundHalfUp(marginCents, BigInt(units))) : null,
    marginRate, catAvgMarginRate: null, tiedCapital: amount(capitalCents),
    brokenHallCount: broken.length,
    needCrossHallCount: broken.filter(h => h.cells.filter(c => c.isMissing && facts.wh.has(c.skuId)).length > (whCovered.get(h.hallId) ?? 0)).length,
    sellingHallCount: stocked.filter(h => h.sold > 0).length,
    retailHallCount,
    stockedHallCount: stocked.length, totalHallCount: halls.length, unstockedHallCount,
    protectedOnly,
    highestPriceHall: priceHall(priced[0]), lowestPriceHall: priceHall(priced.at(-1)),
    preferredCross: summarize(cross[0]), overstockRoute: summarize(overstockRoute),
    overstockAction: worst ? "transfer" : overstockRoute ? "return" : protectedOnly ? "protected" : "observe",
    productTags: [], tagReasons: {}, actionCounts,
    isHallOverstock: !!selected && hallStock !== null && hallStock >= 3 && donorPolicy(selected) !== "protected",
    hallSold: selected?.sold ?? null, hallRevenue: selected?.revenue ?? null,
    hallStock, hallDays: selected?.daysInHall ?? null,
    hallAvgPrice: selected?.avgPrice ?? null, hallSold14d: selected?.sold14d ?? null,
    hallPrev14d: selected?.prev14d ?? null, hallMomentumPct: selected?.momentumPct ?? null, hallLySold: selected?.lySold ?? null,
    hallSold30d: selected?.sold30d ?? null, hallPrevSold30d: selected?.prevSold30d ?? null,
    hallSoldMomPct: selected?.soldMomPct ?? null, hallSoldYoyPct: selected?.soldYoyPct ?? null,
    hallRevenue30d: selected?.revenue30d ?? null, hallPrevRevenue30d: selected?.prevRevenue30d ?? null,
    hallLyRevenue: selected?.lyRevenue ?? null, hallRevenueMomPct: selected?.revenueMomPct ?? null, hallRevenueYoyPct: selected?.revenueYoyPct ?? null,
    hallBulkSold: selected?.bulkSold ?? null, hallOutletSold: selected?.outletSold ?? null, hallOutletStock: selected?.outletStock ?? null,
    isHallBroken: selected?.isBroken ?? false, isUnstockedHot, suggestion,
  };
  return { item, routes, matrix, stocked, unstocked, listEntry: { item, revenueCents: scopedRevenueCents, capitalCents, marginCents } };
}
