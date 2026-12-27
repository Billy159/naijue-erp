import { DispatchReferenceError } from "./dispatch-reference-contracts.ts";
import {
  warehouseActionCodes, type AllocationRoute, type AnalysisContext, type AnalysisDates, type AnalysisItem,
  type AnalysisList, type AnalysisListFilter, type AnalysisQuery, type AnalysisRole, type Capacity,
  type CategoryGroup, type Hall, type HallAnalysis, type Period, type ProductTag, type RouteLine, type Spec,
  type StockCell, type WarehouseActionCode,
} from "./merchandise-analysis-contracts.ts";

const cities: readonly [RegExp, string][] = [
  [/杭州|丁桥/, "杭州"], [/义乌|金华|兰溪|永康/, "金义"], [/舟山/, "舟山"], [/宁海|余姚|宁波/, "宁波"],
  [/嘉兴/, "嘉兴"], [/台州|临海|温岭/, "台州"], [/温州|世贸/, "温州"], [/合肥/, "合肥"],
  [/六安/, "六安"], [/宜兴|江阴|无锡/, "无锡"], [/长兴|湖州/, "湖州"], [/嵊州|绍兴/, "绍兴"],
];
export function resolveHallCity(hallName: string): string {
  return cities.find(([pattern]) => pattern.test(hallName))?.[1] ?? "";
}

export function resolveCategoryGroup(categoryName: string | null, parentCategoryName: string | null = null): CategoryGroup {
  const name = [categoryName, parentCategoryName].join("/");
  if (/内着|内衣|内裤|袜子|配饰|领带|围巾|辅料及其他/.test(categoryName ?? "")) return "other";
  if (/西裤|长裤|短裤|中裤|休闲裤|牛仔裤|大版裤|松紧裤|裤装/.test(name)) return "pants";
  if (/保暖服装|羽绒|鹅绒|棉服|防寒|大衣|尼克|毛皮/.test(name)) return "warm";
  if (/夹克|风衣|派克|皮革服装|PU服装/i.test(name)) return "jacket";
  if (/西服|套西|单西/.test(name)) return "suit";
  if (/毛衫/.test(name)) return "knit";
  if (/卫衣|T恤|衬衫/i.test(name)) return "inner";
  return "other";
}

const day = 86_400_000;
const shift = (date: string, days: number) => new Date(Date.parse(date) + days * day).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / day;

function lastYear(date: string): string {
  const prev = String(Number(date.slice(0, 4)) - 1).padStart(4, "0") + date.slice(4);
  return prev.endsWith("-02-29") ? prev.slice(0, 8) + "28" : prev;
}

export function resolveAnalysisDates(period: Period, now: string, start = "", end = ""): AnalysisDates {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date(now));
  for (const value of [start, end]) {
    if (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "0002-01-01" ||
        !Number.isFinite(Date.parse(value)) || shift(value, 0) !== value)) {
      throw new DispatchReferenceError("INVALID_DATE", "日期须为有效的 YYYY-MM-DD");
    }
  }
  let endDate = today;
  let startDate = today.slice(0, 8) + "01";
  if (period === "custom") {
    if (!start || !end) throw new DispatchReferenceError("INVALID_DATE", "自定义周期须提供起止日期");
    [startDate, endDate] = start > end ? [end, start] : [start, end];
  } else if (period === "last_month") {
    endDate = shift(startDate, -1);
    startDate = endDate.slice(0, 8) + "01";
  } else if (period !== "this_month") {
    startDate = shift(today, 1 - parseInt(period, 10));
  }
  return { today, period, startDate, endDate, periodDays: daysBetween(startDate, endDate) + 1,
    lyStart: lastYear(startDate), lyEnd: lastYear(endDate) };
}

export function momentumPct(sold14d: number, prev14d: number): number {
  if (prev14d <= 0) return sold14d > 0 ? 100 : 0;
  const diff = BigInt(sold14d) - BigInt(prev14d), prev = BigInt(prev14d);
  const abs = diff < 0n ? -diff : diff;
  const pct = (abs * 200n + prev) / (2n * prev);
  return safeSales(diff < 0n ? -pct : pct);
}

export function changePct(curr: bigint, prev: bigint | null, minBase = 0n): number | null {
  if (prev === null || prev <= 0n) return null;
  if (minBase > 0n && curr < minBase && prev < minBase) return null;
  const diff = curr - prev;
  const abs = diff < 0n ? -diff : diff;
  const pct = (abs * 200n + prev) / (2n * prev);
  return safeSales(diff < 0n ? -pct : pct);
}

const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
export function safeSales(value: bigint): number {
  if (value < -maxSafe || value > maxSafe)
    throw new DispatchReferenceError("UNSAFE_SALES_QUANTITY", "销量超出安全整数范围", 422);
  return Number(value);
}
export function moneyCents(value: unknown): bigint | null {
  const parts = /^(-?\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  return parts ? BigInt(parts[1]! + (parts[2] ?? "").padEnd(2, "0")) : null;
}
function formatYuanFromCents(cents: bigint): string {
  const digits = (cents < 0n ? -cents : cents).toString().padStart(3, "0");
  return (cents < 0n ? "-" : "") + digits.slice(0, -2) + "." + digits.slice(-2);
}
export function amount(cents: bigint | null): number | null {
  if (cents === null || cents < -90_071_992_547_409n || cents > 90_071_992_547_409n) return null;
  const yuan = Number(cents) / 100;
  return formatYuanFromCents(cents) === yuan.toFixed(2) ? yuan : null;
}
export function isSpecHotSize(soldQty: number, specTotalSold: number | bigint): boolean {
  return soldQty >= 2 && (soldQty >= 4 || (specTotalSold > 0 && BigInt(soldQty) * 100n >= 8n * BigInt(specTotalSold)));
}
export function isStoreProvenSize(isGlobalHot: boolean, storeSoldQtyAtSize: number): boolean {
  return isGlobalHot || storeSoldQtyAtSize >= 2;
}
export function assessCapacity(onShelfCount: number, sold30d: number, uncertainStyles = 0): Capacity {
  const isCrowded = onShelfCount >= 6 && sold30d <= 3;
  const pending = !isCrowded && sold30d <= 3 && onShelfCount + uncertainStyles >= 6;
  return { onShelfCount, sold30d, isCrowded, suggestion: isCrowded ? "先退旧款再铺" : pending ? "库存待核，暂缓建议" : "可直接铺货" };
}

type AllocationHall = Pick<HallAnalysis, "hallId" | "hallName" | "city" | "cells" | "sold" | "sold60d" | "daysInHall" | "daysSinceArrival"> & {
  readonly hasWarehouseNeg?: boolean;
  readonly liveSold60d?: number;
};
const specKey = (s: Spec) => [s.colorId, s.fitId, s.sizeId].join("/");
export function addStock(a: number | null, b: number | null): number | null {
  return a !== null && b !== null && Number.isSafeInteger(a + b) ? a + b : null;
}
export function sumStock(values: Iterable<number | null>): number | null {
  let total = 0n;
  for (const qty of values) {
    if (qty === null || !Number.isSafeInteger(qty)) return null;
    total += BigInt(qty);
  }
  return total >= BigInt(Number.MIN_SAFE_INTEGER) && total <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(total) : null;
}
export function routeQuantity(lines: readonly RouteLine[]): number | string {
  const total = lines.reduce((n, l) => n + BigInt(l.quantity), 0n);
  return total > BigInt(Number.MAX_SAFE_INTEGER) ? total.toString() : Number(total);
}
function line({ skuId, colorId, fitId, sizeId }: Spec, quantity: number): RouteLine {
  return { skuId, colorId, fitId, sizeId, quantity };
}

// 30天新到保护期：调出资格与滞销标记共用同一保护期规则。
const NEW_ARRIVAL_PROTECTION_DAYS = 30;
const RETURN_WAREHOUSE_DAYS = 90;
const OVERSTOCK_TURNOVER_DAYS = 120n;

export function newArrival(h: Pick<AllocationHall, "daysInHall" | "daysSinceArrival">) {
  return (h.daysInHall ?? RETURN_WAREHOUSE_DAYS) < NEW_ARRIVAL_PROTECTION_DAYS || (h.daysSinceArrival ?? RETURN_WAREHOUSE_DAYS) < NEW_ARRIVAL_PROTECTION_DAYS;
}
export function donorPolicy(h: Pick<AllocationHall, "daysInHall" | "daysSinceArrival" | "sold60d" | "liveSold60d">) {
  const days = h.daysInHall ?? RETURN_WAREHOUSE_DAYS;
  const recentSold = Math.max(h.sold60d, h.liveSold60d ?? h.sold60d);
  if (newArrival(h) || recentSold > 1) return "protected";
  return days >= RETURN_WAREHOUSE_DAYS && recentSold === 0 ? "full" : "surplus";
}

export function canReplenish(h: Pick<AllocationHall, "sold" | "sold60d" | "liveSold60d" | "daysInHall" | "daysSinceArrival">) {
  return h.sold >= 3 && Math.max(h.sold60d, h.liveSold60d ?? h.sold60d) > 0 && donorPolicy(h) === "protected";
}

// 每个真缺码先补一件。所有目标厅共享本次可用量，优先照顾销量高的营业厅。
export function computeAllocationRoutes(
  warehouse: readonly StockCell[], halls: readonly AllocationHall[], sourceName = "总仓", allowReturn = true,
): AllocationRoute[] {
  const wh = new Map<string, number>();
  for (const c of warehouse) if (c.transferable && c.stock !== null && Number.isSafeInteger(c.stock)) wh.set(specKey(c), Math.max(0, c.stock));
  const donors = halls.flatMap(h => {
    const policy = donorPolicy(h);
    if (policy === "protected") return [];
    const full = policy === "full";
    const available = new Map<string, RouteLine>();
    let blocked = 0n, unknown = false, negativeResidual = Boolean(h.hasWarehouseNeg);
    for (const cell of h.cells) {
      if (cell.stock === null || !Number.isSafeInteger(cell.stock)) { unknown = true; continue; }
      if (cell.stock < 0) negativeResidual = true;
      if (cell.stock <= 0) continue;
      if (!cell.transferable || !wh.has(specKey(cell))) { blocked += BigInt(cell.stock); continue; }
      const qty = Math.max(0, cell.stock - (full ? 0 : 1));
      if (qty > 0) available.set(specKey(cell), line(cell, qty));
    }
    const remaining = [blocked ? `其余 ${blocked} 件不可调拨` : "", unknown ? "另有规格库存未核准" : "",
      negativeResidual ? "有规格存在负余额" : ""].filter(Boolean).join("，");
    const canClearAll = full && !remaining;
    return available.size ? [{ h, full, canClearAll, remaining, available, lastRoute: -1 }] : [];
  });
  const routes: AllocationRoute[] = [];
  for (const target of halls.filter(canReplenish).sort((a, b) => b.sold - a.sold)) {
    const pending = new Set<string>();
    const lines: RouteLine[] = [];
    for (const c of target.cells) {
      if (!c.transferable || c.stock !== 0 || !c.isMissing) continue;
      const key = specKey(c);
      const qty = wh.get(key);
      if (qty === undefined) continue;
      if (qty > 0) {
        lines.push(line(c, 1));
        wh.set(key, qty - 1);
      } else pending.add(key);
    }
    if (lines.length) routes.push({ type: "WH", fromHallId: null, fromName: sourceName, toHallId: target.hallId,
      toName: target.hallName, lines, isFullClear: false, sameCity: false, note: "总仓优先补缺码" });

    while (pending.size) {
      let best: { donor: typeof donors[number]; cover: string[]; score: number; sameCity: boolean } | undefined;
      for (const donor of donors) {
        const cover = [...pending].filter(k => donor.available.has(k));
        if (donor.h.hallId === target.hallId || !cover.length) continue;
        const sameCity = !!target.city && donor.h.city === target.city;
        const score = cover.length + (sameCity ? 0.6 : 0) + (donor.canClearAll ? 0.15 : 0);
        if (!best || score > best.score) best = { donor, cover, score, sameCity };
      }
      if (!best) break;
      const { donor, cover, sameCity } = best;
      const picked = cover.map(k => {
        pending.delete(k);
        const item = donor.available.get(k)!;
        if (item.quantity === 1) donor.available.delete(k);
        else donor.available.set(k, line(item, item.quantity - 1));
        return line(item, 1);
      });
      donor.lastRoute = routes.length;
      routes.push({ type: "CROSS", fromHallId: donor.h.hallId, fromName: donor.h.hallName,
        toHallId: target.hallId, toName: target.hallName, lines: picked, sameCity, isFullClear: donor.canClearAll,
        note: !donor.full ? "过30天保护期滞销，抽调补缺码" : donor.canClearAll ? "60天0销，可整款调出"
          : `仅调出可调拨规格（${donor.remaining}，需另行处理）` });
    }
  }
  for (const { h, full, canClearAll, remaining, available, lastRoute } of donors) {
    if (!allowReturn || !full || !available.size) continue;
    const lines = [...available.values()];
    const left = routeQuantity(lines);
    const partial = `退回可调拨 ${left} 件（${remaining}，需另行处理）`;
    if (lastRoute < 0) {
      routes.push({ type: "RETURN", fromHallId: h.hallId, fromName: h.hallName, toHallId: null, toName: sourceName,
        lines, sameCity: false, isFullClear: canClearAll, note: canClearAll ? `60天0销，整款 ${left} 件全撤，腾出衣架` : partial });
    } else {
      routes[lastRoute] = { ...routes[lastRoute]!, note: canClearAll ? `该厅60天0销，其余${left}件建议一并退仓腾衣架` : partial };
    }
  }
  return routes;
}

export function analysisContext(q: AnalysisQuery, halls: readonly Hall[]): AnalysisContext {
  const { period, startDate, endDate, hallId, canViewProfit } = q;
  const hall = halls.find(h => h.hallId === hallId);
  if (hallId && !hall) throw new DispatchReferenceError("INVALID_HALL", "所选营业厅不存在或已停用", 404);
  return { mode: hall ? "STORE" : "ALL", hallName: hall?.hallName ?? null, hallId, period, startDate, endDate, canViewProfit };
}

interface CategoryBenchmark { readonly bestSoldThreshold: number; readonly catAvgMarginRate: number | null; readonly profitUnitThreshold: number | null }
const categoryBestFloor: Record<CategoryGroup, number> = { warm: 5, pants: 5, knit: 5, inner: 4, jacket: 4, suit: 4, other: 4 };
function isNewArrivalProduct(year: number | null | undefined, today: string): boolean {
  const currYear = Number(today.slice(0, 4));
  return year != null && Number.isFinite(currYear) && year >= currYear;
}
export function isOffSeasonProduct(seasons: readonly { readonly name: string }[], today: string): boolean {
  if (!seasons.length) return false;
  const month = Number(today.slice(5, 7));
  const names = seasons.map(s => s.name);
  if (month === 11 || month === 12 || month === 1 || month === 2) return names.every(n => n === "夏");
  if (month >= 5 && month <= 8) return names.every(n => n === "冬");
  return false;
}
export function computeCategoryBenchmarks(items: readonly (AnalysisItem | AnalysisListEntry)[], isSearching = false, canViewProfit = true, isStoreMode = false): Map<CategoryGroup, CategoryBenchmark> {
  const byCat = new Map<CategoryGroup, { solds: number[]; marginRates: number[]; unitMargins: number[] }>();
  for (const row of items) {
    const item = "item" in row ? row.item : row;
    if (!isSearching && item.catGroup === "other") continue;
    let bucket = byCat.get(item.catGroup);
    if (!bucket) { bucket = { solds: [], marginRates: [], unitMargins: [] }; byCat.set(item.catGroup, bucket); }
    const scopedSold = item.hallSold ?? item.sold;
    if (scopedSold > 0 && (isStoreMode || item.retailHallCount >= 2)) bucket.solds.push(scopedSold);
    if (canViewProfit && scopedSold > 0 && item.marginRate !== null) {
      bucket.marginRates.push(item.marginRate);
      if (scopedSold >= (isStoreMode ? 1 : 3) && (item.unitMargin ?? 0) > 0 && (item.totalMargin ?? 0) > 0 && item.marginRate >= 55) bucket.unitMargins.push(item.unitMargin!);
    }
  }
  const result = new Map<CategoryGroup, CategoryBenchmark>();
  for (const [cat, b] of byCat) {
    b.solds.sort((a, c) => c - a);
    const floor = isStoreMode ? 3 : categoryBestFloor[cat];
    const bestSoldThreshold = Math.max(floor, b.solds.length ? b.solds[Math.floor((b.solds.length - 1) * 0.2)]! : floor);
    let catAvgMarginRate: number | null = null, profitUnitThreshold: number | null = null;
    if (canViewProfit && b.marginRates.length > 0) {
      catAvgMarginRate = Math.round((b.marginRates.reduce((s, v) => s + v, 0) / b.marginRates.length) * 10) / 10;
      if (b.unitMargins.length > 0) { b.unitMargins.sort((a, c) => c - a); profitUnitThreshold = b.unitMargins[Math.floor((b.unitMargins.length - 1) * 0.25)]!; }
    }
    result.set(cat, { bestSoldThreshold, catAvgMarginRate, profitUnitThreshold });
  }
  return result;
}
export function resolveProfitThreshold(items: readonly (AnalysisItem | AnalysisListEntry)[], isSearching = false): number | null {
  const units: number[] = [];
  for (const row of items) {
    const item = "item" in row ? row.item : row;
    if ((isSearching || item.catGroup !== "other") && (item.hallSold ?? item.sold) > 0 && item.totalMargin !== null && item.unitMargin !== null && (item.marginRate ?? 0) >= 55) units.push(item.unitMargin);
  }
  if (!units.length) return null;
  units.sort((a, b) => b - a);
  return units[Math.floor((units.length - 1) * 0.25)]!;
}
export function resolveRankings(item: AnalysisItem, periodDays: number, benchmarkOrThreshold: CategoryBenchmark | number | null = null, canViewProfit = true, today = "", skipOffSeason = false): Record<AnalysisRole, boolean> {
  const { sold, sold30d, sold14d, totalStock, whPositiveStock, whHotStock, hasAnyHotSpec, hallSold } = item;
  const isStore = hallSold !== null, scopedSold = hallSold ?? sold;
  const bench: CategoryBenchmark | null = typeof benchmarkOrThreshold === "object" ? benchmarkOrThreshold : null;
  const bestThreshold = bench ? bench.bestSoldThreshold : (isStore ? 3 : categoryBestFloor[item.catGroup]);
  const best = isStore ? scopedSold >= bestThreshold : scopedSold >= bestThreshold && item.retailHallCount >= 2;
  const profitUnitThreshold = bench ? bench.profitUnitThreshold : (typeof benchmarkOrThreshold === "number" ? benchmarkOrThreshold : null);
  const offSeason = !skipOffSeason && today ? isOffSeasonProduct(item.seasons, today) : false;
  const momPct = isStore ? item.hallSoldMomPct : item.soldMomPct;
  const overstock = offSeason ? false : isStore ? item.isHallOverstock
    : !best && !item.protectedOnly && totalStock !== null && totalStock >= 10
      && (sold <= 3 || (BigInt(totalStock) * BigInt(periodDays) > BigInt(sold) * OVERSTOCK_TURNOVER_DAYS && (momPct === null || momPct <= 0)));
  const profit = overstock ? false : canViewProfit && scopedSold >= (isStore ? 1 : 3) && (item.totalMargin ?? 0) > 0 && (item.unitMargin ?? 0) > 0
    && item.marginRate !== null && item.marginRate >= 55 && (profitUnitThreshold === null || item.unitMargin! >= profitUnitThreshold);
  const shortage = overstock ? false : (isStore ? item.isHallBroken || item.isUnstockedHot
    : item.canTransfer && item.whStock !== null && whPositiveStock !== null && (sold >= 5 || sold30d >= 3 || sold14d >= 2)
      && (whPositiveStock === 0 || (hasAnyHotSpec && whHotStock !== null && whHotStock <= 5) || item.brokenHallCount >= 2));
  return { best, profit, shortage, overstock };
}
export function decorateItemWithBenchmark(item: AnalysisItem, periodDays: number, bench: CategoryBenchmark | null, canViewProfit: boolean, today = "", skipOffSeason = false): { item: AnalysisItem; ranks: Record<AnalysisRole, boolean>; isNew: boolean } {
  const ranks = resolveRankings(item, periodDays, bench, canViewProfit, today, skipOffSeason);
  const isNew = today ? isNewArrivalProduct(item.year, today) : false;
  const tags: ProductTag[] = [], reasons: Partial<Record<ProductTag, string>> = {}, isStore = item.hallSold !== null;
  if (isNew) { tags.push("new_arrival"); reasons.new_arrival = `${item.year} 年新款货品`; }
  if (ranks.best) { tags.push("best"); reasons.best = isStore ? `本店销量 ${item.hallSold} 件，居同品类前 20%` : `同品类销量前 20%，${item.retailHallCount} 厅有零售动销`; }
  if (ranks.profit && canViewProfit) { tags.push("profit"); reasons.profit = `单件毛利 ¥${Math.round(item.unitMargin ?? 0)}（同品类前 25%），毛利率 ${item.marginRate!.toFixed(1)}%`; }
  if (ranks.shortage) {
    tags.push("shortage");
    reasons.shortage = isStore ? (item.isUnstockedHot ? "全盘热销，本店尚未铺货" : "本店热销尺码缺码")
      : (item.whPositiveStock === 0 ? "总仓无可用现货" : item.brokenHallCount >= 2 ? `${item.brokenHallCount} 厅热销码缺码` : "总仓热销尺码现货紧缺");
  }
  if (ranks.overstock) { tags.push("overstock"); reasons.overstock = isStore ? "过 30 天保护期且近 60 天动销停滞" : "过 30 天保护期、非畅销且周转超 120 天或动销停滞"; }
  const actionCounts = ranks.overstock && item.actionCounts.reorder ? { ...item.actionCounts, reorder: 0 } : item.actionCounts;
  const needReorder = ranks.overstock ? false : item.needReorder;
  return { ranks, isNew, item: { ...item, actionCounts, needReorder, catAvgMarginRate: canViewProfit ? (bench?.catAvgMarginRate ?? null) : null, productTags: tags, tagReasons: reasons } };
}

const desc = (a: number | null, b: number | null) =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : b - a;

function compareItems(a: AnalysisItem, b: AnalysisItem, q: AnalysisListFilter): number {
  const isStore = Boolean(q.hallId);
  switch (q.sortCol) {
    case "sold": return desc(isStore ? a.hallSold : a.sold, isStore ? b.hallSold : b.sold);
    case "gmv": return desc(isStore ? a.hallRevenue : a.revenue, isStore ? b.hallRevenue : b.revenue);
    case "mom": return desc(isStore ? a.hallRevenueMomPct : a.revenueMomPct, isStore ? b.hallRevenueMomPct : b.revenueMomPct);
    case "yoy": return desc(isStore ? a.hallRevenueYoyPct : a.revenueYoyPct, isStore ? b.hallRevenueYoyPct : b.revenueYoyPct);
    case "14d": return desc(a.hallSold14d ?? a.sold14d, b.hallSold14d ?? b.sold14d);
    case "ly": return isStore ? desc(a.hallLySold, b.hallLySold) : desc(a.lySold, b.lySold);
    case "wh": return desc(a.whStock, b.whStock);
    case "store": return isStore ? desc(a.hallStock, b.hallStock) : desc(a.storeStock, b.storeStock);
    case "stock": return desc(isStore ? a.hallStock : a.totalStock, isStore ? b.hallStock : b.totalStock);
    case "margin": if (q.canViewProfit) return desc(a.totalMargin, b.totalMargin) || desc(a.unitMargin, b.unitMargin); break;
    case "rate": if (q.canViewProfit) return desc(a.marginRate, b.marginRate) || desc(a.unitMargin, b.unitMargin); break;
    case "capital": if (q.canViewProfit) return desc(a.tiedCapital, b.tiedCapital) || desc(a.totalStock, b.totalStock); break;
  }
  const activeRole = q.tags?.length === 1 ? q.tags[0]! : q.role;
  switch (activeRole) {
    case "profit": return desc(a.marginRate, b.marginRate) || desc(a.unitMargin, b.unitMargin);
    case "shortage": return (isStore ? Number(b.isHallBroken) - Number(a.isHallBroken) : (a.whHotStock ?? 0) - (b.whHotStock ?? 0)) || b.sold - a.sold;
    case "overstock": return desc(a.tiedCapital, b.tiedCapital) || desc(a.totalStock, b.totalStock);
    case "best":
    case "all":
    default: return desc(isStore ? a.hallSold : a.sold, isStore ? b.hallSold : b.sold);
  }
}

interface AnalysisListEntry {
  readonly item: AnalysisItem;
  readonly revenueCents: bigint;
  readonly capitalCents: bigint | null;
  readonly marginCents: bigint | null;
}

// 输入已按季节或模糊关键词查出。统计先于分页。
export function buildAnalysisList(
  items: readonly (AnalysisItem | AnalysisListEntry)[], q: AnalysisListFilter, halls: readonly Hall[],
): AnalysisList {
  return indexAnalysisList(items, q)(q, halls);
}

// Build ranks over the entire season cohort before filtering. Category counts
// depend on tags and actions, while role and action totals always use the cohort.
export function indexAnalysisList(items: readonly (AnalysisItem | AnalysisListEntry)[], q: AnalysisListFilter) {
  const { canViewProfit } = q;
  const isSearching = !!q.keyword;
  const isStoreMode = Boolean(q.hallId);
  const benchmarks = computeCategoryBenchmarks(items, isSearching, canViewProfit, isStoreMode);
  const roleCounts = { new_arrival: 0, best: 0, profit: canViewProfit ? 0 : null, shortage: 0, overstock: 0 };
  const actionCounts: Record<WarehouseActionCode, number> = { reorder: 0, missing: 0, slow: 0, price: 0 };
  type Ranked = AnalysisListEntry & { overstock: boolean };
  const all: Ranked[] = [];
  const groups = new Map<string, Ranked[]>();
  function add(key: string, row: Ranked) {
    const list = groups.get(key);
    if (list) list.push(row); else groups.set(key, [row]);
  }
  for (const row of items) {
    const rawItem = "item" in row ? row.item : row;
    const baseItem = canViewProfit
      ? rawItem
      : { ...rawItem, cost: null, totalMargin: null, unitMargin: null, marginRate: null, catAvgMarginRate: null, tiedCapital: null };
    const revenueCents = "item" in row ? row.revenueCents : (moneyCents(isStoreMode ? rawItem.hallRevenue : rawItem.revenue) ?? 0n);
    const marginCents = !canViewProfit ? null : ("item" in row ? row.marginCents : moneyCents(rawItem.totalMargin));
    const capitalCents = !canViewProfit ? null : ("item" in row ? row.capitalCents : moneyCents(rawItem.tiedCapital));
    if (!isSearching && baseItem.catGroup === "other") continue;

    const bench = benchmarks.get(baseItem.catGroup) ?? null;
    const skipOffSeason = (q.seasonIds?.length ?? 0) > 0;
    const { item, ranks, isNew } = decorateItemWithBenchmark(baseItem, q.periodDays, bench, canViewProfit, q.today, skipOffSeason);

    if (isNew) roleCounts.new_arrival++;
    if (ranks.best) roleCounts.best++;
    if (ranks.profit && roleCounts.profit !== null) roleCounts.profit++;
    if (ranks.shortage) roleCounts.shortage++;
    if (ranks.overstock) roleCounts.overstock++;
    for (const code of warehouseActionCodes) {
      if ((item.actionCounts[code] ?? 0) > 0) actionCounts[code]++;
    }

    const ranked = { item, revenueCents, marginCents, capitalCents, overstock: ranks.overstock };
    all.push(ranked);
    add(item.catGroup, ranked);
    if (isNew) add("tag:new_arrival", ranked);
    for (const [tag, match] of Object.entries(ranks)) if (match && tag !== "new_arrival") add("tag:" + tag, ranked);
    for (const code of warehouseActionCodes) if ((item.actionCounts[code] ?? 0) > 0) add("action:" + code, ranked);
  }
  const counts = { all: all.length, warm: 0, jacket: 0, suit: 0, knit: 0, inner: 0, pants: 0, other: 0 };
  for (const row of all) counts[row.item.catGroup]++;
  return (filter: AnalysisListFilter, halls: readonly Hall[]): AnalysisList => {
    if (filter.canViewProfit !== canViewProfit) throw new DispatchReferenceError("FORBIDDEN", "分析权限已变更", 403);
    return select(filter, halls);
  };
  function select(q: AnalysisListFilter, halls: readonly Hall[]): AnalysisList {
    const { page, pageSize, canViewProfit } = q;
    const reqTags: readonly ProductTag[] = q.tags && q.tags.length > 0
      ? q.tags
      : (q.role !== "all" ? [q.role] : []);
    if (!canViewProfit && (q.role === "profit" || reqTags.includes("profit"))) {
      throw new DispatchReferenceError("FORBIDDEN", "无权查看利润款", 403);
    }
    const reqActions = q.actions ?? [];
    const catGroupCounts = { all: 0, warm: 0, jacket: 0, suit: 0, knit: 0, inner: 0, pants: 0, other: 0 };
    const selected: AnalysisItem[] = [];
    const whStocks: (number | null)[] = [], storeStocks: (number | null)[] = [], overstockQtys: (number | null)[] = [];
    let totalSold = 0n;
    let totalRevCents = 0n;
    let margin: bigint | null = null;
    let capital: bigint | null = null;
    let capitalPoisoned = !canViewProfit;

    const keys = isSearching ? [] : [...reqTags.map(t => "tag:" + t), ...reqActions.map(a => "action:" + a)];
    const category = isSearching ? "all" : q.catGroup;
    let candidates: Ranked[];
    if (!keys.length) {
      Object.assign(catGroupCounts, counts);
      candidates = category === "all" ? all : groups.get(category) ?? [];
    } else {
      const lists = keys.map(k => groups.get(k) ?? []).sort((a,b) => a.length - b.length);
      const rest = lists.slice(1).map(list => new Set(list));
      candidates = lists[0]!.filter(row => rest.every(set => set.has(row)));
      for (const row of candidates) { catGroupCounts.all++; catGroupCounts[row.item.catGroup]++; }
    }
    for (const { item, revenueCents, marginCents, capitalCents, overstock } of candidates) {
      if (category !== "all" && category !== item.catGroup) continue;
      selected.push(item);
      totalSold += BigInt(item.hallSold ?? item.sold);
      totalRevCents += revenueCents;
      whStocks.push(item.whStock);
      storeStocks.push(q.hallId ? item.hallStock : item.storeStock);
      const stock = q.hallId ? item.hallStock : item.totalStock;
      if (stock === null || overstock) overstockQtys.push(stock);
      if (canViewProfit && marginCents !== null) margin = (margin ?? 0n) + marginCents;
      if (!capitalPoisoned) {
        if (stock === null || (capitalCents !== null && item.tiedCapital === null)) {
          capitalPoisoned = true;
        } else if (capitalCents !== null && item.tiedCapital !== null) {
          capital = (capital ?? 0n) + capitalCents;
        }
      }
    }
    const totalWhStock = sumStock(whStocks), totalStoreStock = sumStock(storeStocks), totalOverstockQty = sumStock(overstockQtys);
    selected.sort((a, b) => compareItems(a, b, q) || a.productCode.localeCompare(b.productCode) || a.productId.localeCompare(b.productId));
    return { ...analysisContext(q, halls), isSearching, roleCounts: { ...roleCounts }, actionCounts: { ...actionCounts }, catGroupCounts, total: selected.length, page, pageSize,
      summary: { totalSold: safeSales(totalSold), totalRevenue: amount(totalRevCents) ?? 0, totalWhStock, totalStoreStock, totalOverstockQty,
        totalMargin: amount(margin), totalTiedCapital: capitalPoisoned ? null : (selected.length === 0 ? 0 : amount(capital)) },
      items: selected.slice((page - 1) * pageSize, page * pageSize) };
  }
}
