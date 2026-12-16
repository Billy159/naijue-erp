import { DispatchReferenceError } from "./dispatch-reference-contracts.ts";
import type {
  AllocationRoute, AnalysisContext, AnalysisDates, AnalysisItem, AnalysisList, AnalysisListFilter,
  AnalysisQuery, AnalysisRole, Capacity, CategoryGroup, Hall, HallAnalysis, Period, RouteLine, Spec, StockCell,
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

// 调出资格与抽屉的滞销标记使用同一保护期和留码规则。
export function newArrival(h: Pick<AllocationHall, "daysInHall" | "daysSinceArrival">) {
  return (h.daysInHall ?? 60) < 21 || (h.daysSinceArrival ?? 60) < 21;
}
export function donorPolicy(h: Pick<AllocationHall, "daysInHall" | "daysSinceArrival" | "sold60d" | "liveSold60d">) {
  const days = h.daysInHall ?? 60;
  const recentSold = Math.max(h.sold60d, h.liveSold60d ?? h.sold60d);
  if (newArrival(h) || recentSold > 1) return "protected";
  return days >= 60 && recentSold === 0 ? "full" : "surplus";
}

export function canReplenish(h: Pick<AllocationHall, "sold" | "sold60d" | "liveSold60d" | "daysInHall" | "daysSinceArrival">) {
  return h.sold >= 3 && Math.max(h.sold60d, h.liveSold60d ?? h.sold60d) > 0 && donorPolicy(h) === "protected";
}

// 每个真缺码先补一件。所有目标厅共享本次可用量，优先照顾销量高的店。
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
        note: !donor.full ? "只抽重码，原店留齐码" : donor.canClearAll ? "60天0销，可整款调出"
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
      routes[lastRoute] = { ...routes[lastRoute]!, note: canClearAll ? `该店60天0销，其余${left}件建议一并退仓腾衣架` : partial };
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

export function resolveProfitThreshold(items: readonly (AnalysisItem | AnalysisListEntry)[], isSearching = false): number | null {
  const margins: number[] = [];
  for (const row of items) {
    const item = "item" in row ? row.item : row;
    if ((isSearching || item.catGroup !== "other") && (item.hallSold ?? item.sold) > 0 && item.totalMargin !== null && item.unitMargin !== null) {
      margins.push(item.unitMargin);
    }
  }
  if (!margins.length) return null;
  margins.sort((a, b) => b - a);
  return margins[Math.floor((margins.length - 1) * 0.25)]!;
}

export function resolveRankings(item: AnalysisItem, periodDays: number, profitThreshold: number | null = null): Record<AnalysisRole, boolean> {
  const { sold, sold14d, totalStock, whPositiveStock, whHotStock, hasAnyHotSpec, hallSold } = item;
  const scopedSold = hallSold ?? sold;
  const best = scopedSold > 0;
  return {
    best,
    profit: best && scopedSold >= (hallSold !== null ? 1 : 3) && (item.totalMargin ?? 0) > 0 && (item.unitMargin ?? 0) > 0
      && (profitThreshold === null || item.unitMargin! >= profitThreshold),
    shortage: hallSold !== null ? item.isHallBroken || item.isUnstockedHot :
      item.canTransfer && item.whStock !== null && whPositiveStock !== null && (sold >= 5 || sold14d >= 2) &&
      (whPositiveStock === 0 || (hasAnyHotSpec && whHotStock !== null && whHotStock <= 5)),
    overstock: hallSold !== null ? item.isHallOverstock :
      totalStock !== null && totalStock >= 10 && (sold <= 3 || BigInt(totalStock) * BigInt(periodDays) > BigInt(sold) * 112n),
  };
}

const desc = (a: number | null, b: number | null) =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : b - a;

function compareItems(a: AnalysisItem, b: AnalysisItem, q: AnalysisListFilter): number {
  switch (q.sortCol) {
    case "14d": return desc(a.hallSold14d ?? a.sold14d, b.hallSold14d ?? b.sold14d);
    case "ly": return q.hallId ? desc(a.hallLySold, b.hallLySold) : desc(a.lySold, b.lySold);
    case "wh": return desc(a.whStock, b.whStock);
    case "store": return q.hallId ? desc(a.hallStock, b.hallStock) : desc(a.storeStock, b.storeStock);
    case "margin": if (q.canViewProfit && q.role === "profit") return desc(a.totalMargin, b.totalMargin) || desc(a.unitMargin, b.unitMargin); break;
    case "rate": if (q.canViewProfit && q.role === "profit") return desc(a.marginRate, b.marginRate) || desc(a.unitMargin, b.unitMargin); break;
  }
  switch (q.role) {
    case "best": return desc(a.hallSold ?? a.sold, b.hallSold ?? b.sold);
    case "profit": return desc(a.unitMargin, b.unitMargin) || desc(a.totalMargin, b.totalMargin);
    case "shortage": return (q.hallId ? Number(b.isHallBroken) - Number(a.isHallBroken) : (a.whHotStock ?? 0) - (b.whHotStock ?? 0)) || b.sold - a.sold;
    case "overstock": return desc(a.tiedCapital, b.tiedCapital);
  }
}

export interface AnalysisListEntry {
  readonly item: AnalysisItem;
  readonly capitalCents: bigint | null;
  readonly marginCents: bigint | null;
}
// 输入已按季节或模糊关键词查出。统计先于分页，品类数量只取当前榜单。
export function buildAnalysisList(
  items: readonly (AnalysisItem | AnalysisListEntry)[], q: AnalysisListFilter, halls: readonly Hall[],
): AnalysisList {
  const { page, pageSize, canViewProfit } = q;
  if (!canViewProfit && q.role === "profit") throw new DispatchReferenceError("FORBIDDEN", "无权查看利润款", 403);
  const isSearching = !!q.keyword;
  const profitThreshold = canViewProfit ? resolveProfitThreshold(items, isSearching) : null;
  const roleCounts = { best: 0, profit: canViewProfit ? 0 : null, shortage: 0, overstock: 0 };
  const catGroupCounts = { all: 0, warm: 0, jacket: 0, suit: 0, knit: 0, inner: 0, pants: 0, other: 0 };
  const selected: AnalysisItem[] = [];
  const whStocks: (number | null)[] = [], storeStocks: (number | null)[] = [], overstockQtys: (number | null)[] = [];
  let totalSold = 0n;
  let margin: bigint | null = null;
  let capital: bigint | null = null;
  let capitalPoisoned = !canViewProfit;
  for (const row of items) {
    const rawItem = "item" in row ? row.item : row;
    const item = canViewProfit
      ? rawItem
      : { ...rawItem, cost: null, totalMargin: null, unitMargin: null, marginRate: null, tiedCapital: null };
    const marginCents = !canViewProfit ? null : ("item" in row ? row.marginCents : moneyCents(rawItem.totalMargin));
    const capitalCents = !canViewProfit ? null : ("item" in row ? row.capitalCents : moneyCents(rawItem.tiedCapital));
    if (!isSearching && item.catGroup === "other") continue;
    const ranks = resolveRankings(item, q.periodDays, profitThreshold);
    if (ranks.best) roleCounts.best++;
    if (ranks.profit && roleCounts.profit !== null) roleCounts.profit++;
    if (ranks.shortage) roleCounts.shortage++;
    if (ranks.overstock) roleCounts.overstock++;
    if (!isSearching && !ranks[q.role]) continue;
    catGroupCounts.all++;
    catGroupCounts[item.catGroup]++;
    if (!isSearching && q.catGroup !== "all" && q.catGroup !== item.catGroup) continue;
    selected.push(item);
    totalSold += BigInt(item.hallSold ?? item.sold);
    whStocks.push(item.whStock);
    storeStocks.push(q.hallId ? item.hallStock : item.storeStock);
    const stock = q.hallId ? item.hallStock : item.totalStock;
    if (stock === null || ranks.overstock) overstockQtys.push(stock);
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
  return { ...analysisContext(q, halls), isSearching, roleCounts, catGroupCounts, total: selected.length, page, pageSize,
    summary: { totalSold: safeSales(totalSold), totalWhStock, totalStoreStock, totalOverstockQty,
      totalMargin: amount(margin), totalTiedCapital: capitalPoisoned ? null : (selected.length === 0 ? 0 : amount(capital)) },
    items: selected.slice((page - 1) * pageSize, page * pageSize) };
}
