import dayjs from 'dayjs';
import { beijingTodayIso, formatExactMoney, resolvePerformancePeriod, type PerformancePeriodMode, type PerformancePeriodResolved, type SalesPerformanceHallRow, type SalesPerformanceLineItem, type SalesPerformanceReport, type SalesPerformanceStyleItem, type SalesPerformanceSummary, type WecomHighReturnAlert, type WecomPerformanceSettingsView, type WecomPosterData, type WecomPosterStoreRow, type WecomPosterZeroHall, type WecomZeroStreakAlert } from '../../../../../../packages/application/src/sales-performance-ports.ts';
import { hasStaffRole, type RoleSubject } from '../../../../../../packages/domain/src/roles.ts';
import { canAccessRoute } from '../../app/route-registry-core.ts';
import {
  formatSalesPerformanceRouteHash,
  normalizePerformanceDate,
  parseSalesPerformanceRouteHash,
  type SalesPerformanceRouteState,
} from '../../app/route-specs.ts';
import type { UiFilterChoice } from '../../ui/index.ts';
import { orderedWarehouses } from '../../ui/warehouse-order.ts';
import { findMainWarehouseId, inferWarehouseCity, inferWarehouseInitials, inferWarehouseProvince } from '../../ui/warehouse-region.ts';

export {
  formatSalesPerformanceRouteHash,
  normalizePerformanceDate,
  parseSalesPerformanceRouteHash,
  type SalesPerformanceRouteState,
};
export type SalesPerformanceSortKey = 'netSalesAmount' | 'salesAmount' | 'salesQty' | 'returnAmount' | 'returnQty' | 'netQty';
export type SalesPerformanceSortDirection = 'descending' | 'ascending';
export interface SalesPerformanceSortState { readonly key: SalesPerformanceSortKey; readonly direction: SalesPerformanceSortDirection; }
export interface CachedHallChoiceInfo { readonly label: string; readonly display: string; readonly closed: boolean; }
export const DEFAULT_SORT_STATE: SalesPerformanceSortState = Object.freeze({ key: 'netSalesAmount', direction: 'descending' });
export const PUSH_TIME_OPTIONS = ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '13:00', '13:30', '14:00', '15:00', '18:00', '19:00', '20:00', '21:00', '22:00', '22:30', '23:00', '23:30'] as const;
export const MODE_LABELS: Readonly<Record<PerformancePeriodMode, string>> = Object.freeze({ DAY: '每日业绩报告', WEEK: '每周业绩报告', MONTH: '每月业绩报告' });
export const MODE_SHORT_LABELS: Readonly<Record<PerformancePeriodMode, string>> = Object.freeze({ DAY: '日报', WEEK: '周报', MONTH: '月报' });
export const canAccessSalesPerformance = (subject: RoleSubject): boolean => canAccessRoute('sales-performance', subject);
export const canManageWecomPush = (subject: RoleSubject): boolean => hasStaffRole(subject, 'ADMIN');
export const resolvePeriodBounds = (mode: PerformancePeriodMode, anchorDate: string, now: Date = new Date()): PerformancePeriodResolved => resolvePerformancePeriod(mode, normalizePerformanceDate(mode, anchorDate, now), now);
const addUtcDays = (iso: string, delta: number): string => { const [y, m, d] = iso.split('-').map(Number) as [number, number, number], dt = new Date(Date.UTC(y, m - 1, d + delta)); return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`; };
const addUtcMonthsFirstDay = (iso: string, delta: number): string => { const [y, m] = iso.split('-').map(Number) as [number, number], dt = new Date(Date.UTC(y, m - 1 + delta, 1)); return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-01`; };
export const shiftPeriodAnchor = (mode: PerformancePeriodMode, anchorDate: string, delta: -1 | 1, now: Date = new Date()): string => { const r = resolvePeriodBounds(mode, anchorDate, now); return mode === 'DAY' ? addUtcDays(r.anchorDate, delta) : mode === 'WEEK' ? addUtcDays(r.dateFrom, delta * 7) : addUtcMonthsFirstDay(r.dateFrom, delta); };
export const getQuickPeriodAnchor = (mode: PerformancePeriodMode, preset: 'CURRENT' | 'PREVIOUS' | 'BEFORE_PREVIOUS', now: Date = new Date()): string => { const cur = resolvePeriodBounds(mode, beijingTodayIso(now), now).anchorDate; if (preset === 'CURRENT') return cur; const prev = shiftPeriodAnchor(mode, cur, -1, now); return preset === 'PREVIOUS' ? prev : shiftPeriodAnchor(mode, prev, -1, now); };
export const isSamePeriod = (mode: PerformancePeriodMode, a: string, b: string, now: Date = new Date()): boolean => resolvePeriodBounds(mode, a, now).periodKey === resolvePeriodBounds(mode, b, now).periodKey;
export function resolveModeSwitchAnchor(prevMode: PerformancePeriodMode, nextMode: PerformancePeriodMode, currentAnchor: string, rememberedDayAnchor: string, now: Date = new Date()): string {
  const safeCurrent = normalizePerformanceDate(prevMode, currentAnchor, now);
  if (nextMode === 'MONTH') return normalizePerformanceDate('MONTH', safeCurrent, now);
  const safeRemembered = normalizePerformanceDate('DAY', rememberedDayAnchor, now);
  if (prevMode === 'MONTH' && safeRemembered.slice(0, 7) === safeCurrent.slice(0, 7)) return safeRemembered;
  if (prevMode === 'WEEK' && isSamePeriod('WEEK', safeCurrent, safeRemembered, now)) return safeRemembered;
  return normalizePerformanceDate(nextMode, safeCurrent, now);
}
export const formatPeriodTriggerLabel = (mode: PerformancePeriodMode, anchorDate: string, now: Date = new Date()): string => { const p = resolvePeriodBounds(mode, anchorDate, now); return mode === 'DAY' ? p.dateFrom : mode === 'MONTH' ? p.displayLabel : p.dateFrom.slice(0, 4) === p.dateTo.slice(0, 4) ? `${p.dateFrom} ~ ${p.dateTo.slice(5)}` : `${p.dateFrom} ~ ${p.dateTo}`; };
export const parseMinorCents = (value: string): bigint => { const s = value.trim(); if (!s) return 0n; const neg = s.startsWith('-'), [intPart = '0', fracPart = ''] = (neg || s.startsWith('+') ? s.slice(1) : s).split('.'); const cents = BigInt(intPart.replace(/,/g, '') || '0') * 100n + BigInt((fracPart + '00').slice(0, 2)); return neg ? -cents : cents; };
export const formatMinorCents = (cents: bigint): string => { const neg = cents < 0n, abs = neg ? -cents : cents; return `${neg ? '-' : ''}${(abs / 100n).toString()}.${String(abs % 100n).padStart(2, '0')}`; };
export const formatMoneyDisplay = (value: string): string => { const f = formatExactMoney(value); return f.startsWith('-') ? `-¥${f.slice(1)}` : `¥${f}`; };
export const formatPlainMoney = (value: string): string => formatExactMoney(value);
export const formatHallLabel = (row: Pick<SalesPerformanceHallRow, 'hallName' | 'enabled' | 'hallId'>): string => row.hallName + (!row.enabled && row.hallId !== null ? '（已撤柜）' : '');
export function buildHallChoicesWithCache(rows: readonly SalesPerformanceHallRow[], selectedHallKeys: readonly string[], cache: ReadonlyMap<string, CachedHallChoiceInfo>, currentHallId?: string | null): readonly UiFilterChoice[] {
  const rowByKey = new Map(rows.map(r => [r.hallKey, r]));
  const warehouseInputs = rows.map(r => { const province = inferWarehouseProvince(r.hallName), city = inferWarehouseCity(r.hallName); return { id: r.hallKey, name: r.hallName, ...(province ? { province } : {}), city, initials: inferWarehouseInitials(r.hallName, city) }; });
  const mainWarehouseId = findMainWarehouseId(warehouseInputs), employeeHallKey = currentHallId ? rows.find(r => r.hallId === currentHallId)?.hallKey : undefined;
  const ordered = orderedWarehouses({ warehouses: warehouseInputs, ...(mainWarehouseId ? { mainWarehouseId } : {}), ...(employeeHallKey ? { employeeWarehouseId: employeeHallKey } : {}) });
  const seen = new Set<string>(), out: UiFilterChoice[] = [];
  for (const w of ordered) {
    const r = rowByKey.get(w.id); if (!r) continue;
    const closed = !r.enabled && r.hallId !== null, metaParts = [w.city, closed ? '已撤柜' : ''].filter(Boolean);
    seen.add(r.hallKey);
    out.push({ value: r.hallKey, label: r.hallName, display: formatHallLabel(r), ...(metaParts.length > 0 ? { meta: metaParts.join(' · ') } : {}), ...(employeeHallKey && r.hallKey === employeeHallKey ? { badge: '本厅' } : {}), search: [r.hallName, w.province, w.city, w.initials, closed ? '已撤柜' : ''].filter(Boolean).join(' ') });
  }
  for (const key of selectedHallKeys) {
    const cached = !seen.has(key) ? cache.get(key) : undefined; if (!cached) continue;
    seen.add(key);
    const city = inferWarehouseCity(cached.label), metaParts = [city, cached.closed ? '已撤柜 · 本期无数据' : '本期无数据'].filter(Boolean);
    out.push({ value: key, label: cached.label, display: cached.display, meta: metaParts.join(' · '), search: `${cached.label} ${cached.display} ${city}`.trim() });
  }
  return out;
}
export const isZeroHallRow = (row: Pick<SalesPerformanceHallRow, 'salesQty' | 'returnQty' | 'salesAmount' | 'returnAmount'>): boolean => BigInt(row.salesQty) === 0n && BigInt(row.returnQty) === 0n && parseMinorCents(row.salesAmount) === 0n && parseMinorCents(row.returnAmount) === 0n;
export function summarizePerformanceRows(rows: readonly SalesPerformanceHallRow[]): SalesPerformanceSummary {
  let sC = 0n, sQ = 0n, rQ = 0n, rC = 0n, nC = 0n, nQ = 0n, z = 0;
  for (const r of rows) { const s = parseMinorCents(r.salesAmount), ret = parseMinorCents(r.returnAmount), net = parseMinorCents(r.netSalesAmount), sq = BigInt(r.salesQty), rq = BigInt(r.returnQty), nq = BigInt(r.netQty); sC += s; sQ += sq; rQ += rq; rC += ret; nC += net; nQ += nq; if (sq === 0n && rq === 0n && s === 0n && ret === 0n) z++; }
  return { salesAmount: formatMinorCents(sC), salesQty: sQ.toString(), returnQty: rQ.toString(), returnAmount: formatMinorCents(rC), netSalesAmount: formatMinorCents(nC), netQty: nQ.toString(), hallCount: rows.length, zeroHallCount: z };
}
export const filterRowsBySelectedHalls = (rows: readonly SalesPerformanceHallRow[], keys: readonly string[]): readonly SalesPerformanceHallRow[] => { if (keys.length === 0) return rows; const set = new Set(keys); return rows.length > 0 && rows.every(r => set.has(r.hallKey)) ? rows : rows.filter(r => set.has(r.hallKey)); };
const readSortMetric = (r: SalesPerformanceHallRow, k: SalesPerformanceSortKey): bigint => k === 'netSalesAmount' ? parseMinorCents(r.netSalesAmount) : k === 'salesAmount' ? parseMinorCents(r.salesAmount) : k === 'returnAmount' ? parseMinorCents(r.returnAmount) : k === 'salesQty' ? BigInt(r.salesQty) : k === 'returnQty' ? BigInt(r.returnQty) : BigInt(r.netQty);
export function sortPerformanceRows(rows: readonly SalesPerformanceHallRow[], sort: SalesPerformanceSortState = DEFAULT_SORT_STATE): readonly SalesPerformanceHallRow[] {
  const dir = sort.direction === 'descending' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const aZ = isZeroHallRow(a), bZ = isZeroHallRow(b); if (aZ !== bZ) return aZ ? 1 : -1; if (aZ && bZ) return a.hallName.localeCompare(b.hallName, 'zh-CN');
    const diff = readSortMetric(a, sort.key) - readSortMetric(b, sort.key); if (diff !== 0n) return diff > 0n ? dir : -dir;
    const netTie = parseMinorCents(b.netSalesAmount) - parseMinorCents(a.netSalesAmount); if (netTie !== 0n) return netTie > 0n ? 1 : -1;
    const salesTie = parseMinorCents(b.salesAmount) - parseMinorCents(a.salesAmount); return salesTie !== 0n ? (salesTie > 0n ? 1 : -1) : a.hallName.localeCompare(b.hallName, 'zh-CN');
  });
}
export interface MainTableProjection { readonly exportRows: readonly SalesPerformanceHallRow[]; readonly activeRows: readonly SalesPerformanceHallRow[]; readonly zeroRows: readonly SalesPerformanceHallRow[]; readonly visibleZeroRows: readonly SalesPerformanceHallRow[]; readonly hiddenZeroCount: number; readonly summary: SalesPerformanceSummary; readonly isHallSubset: boolean; readonly canHideZero: boolean; }
export function buildMainTableProjection(allRows: readonly SalesPerformanceHallRow[], selectedHallKeys: readonly string[], hideZeroHalls: boolean, sort: SalesPerformanceSortState = DEFAULT_SORT_STATE): MainTableProjection {
  const scoped = filterRowsBySelectedHalls(allRows, selectedHallKeys), isHallSubset = selectedHallKeys.length > 0 && scoped.length < allRows.length, exportRows = sortPerformanceRows(scoped, sort), activeRows: SalesPerformanceHallRow[] = [], zeroRows: SalesPerformanceHallRow[] = [];
  for (const row of exportRows) { if (isZeroHallRow(row)) zeroRows.push(row); else activeRows.push(row); }
  const canHideZero = activeRows.length > 0 && zeroRows.length > 0, effectiveHide = hideZeroHalls && canHideZero;
  return { exportRows, activeRows, zeroRows, visibleZeroRows: effectiveHide ? [] : zeroRows, hiddenZeroCount: effectiveHide ? zeroRows.length : 0, summary: summarizePerformanceRows(scoped), isHallSubset, canHideZero };
}
export const filterDetailStyles = (byStyle: readonly SalesPerformanceStyleItem[], search: string): readonly SalesPerformanceStyleItem[] => { const q = search.trim().toLowerCase(); return q ? byStyle.filter(it => it.productCode.toLowerCase().includes(q) || it.productName.toLowerCase().includes(q) || it.colorName.toLowerCase().includes(q) || it.sizeName.toLowerCase().includes(q)) : byStyle; };
export const filterDetailLines = (lines: readonly SalesPerformanceLineItem[], kind: 'all' | 'SALE' | 'RETURN', search: string): readonly SalesPerformanceLineItem[] => { const q = search.trim().toLowerCase(); return lines.filter(it => (kind === 'all' || it.kind === kind) && (!q || it.productCode.toLowerCase().includes(q) || it.productName.toLowerCase().includes(q) || it.colorName.toLowerCase().includes(q) || it.sizeName.toLowerCase().includes(q) || it.documentNumber.toLowerCase().includes(q))); };
export const buildV2SalesViewHash = (salesId: string | null | undefined): string | null => { const id = (salesId ?? '').trim(); return id ? `#sales/view/${encodeURIComponent(id)}` : null; };
export const formatWecomLogTime = (iso: string): string => { const d = dayjs(iso); return d.isValid() ? d.format('MM-DD HH:mm') : iso.slice(0, 16); };
export interface WecomStatusSummary { readonly tone: 'success' | 'neutral' | 'danger'; readonly scheduleText: string; readonly lastLogText: string | null; readonly lastFailedReason: string | null; }
export function describeWecomStatus(settings: WecomPerformanceSettingsView | null): WecomStatusSummary {
  if (!settings) return { tone: 'neutral', scheduleText: '读取中…', lastLogText: null, lastFailedReason: null };
  let scheduleText = '未配置群机器人', scheduled = false;
  if (settings.webhookConfigured) {
    const previousDay = settings.pushDayMode === 'PREVIOUS_DAY';
    const parts = [
      settings.dailyEnabled && '每日',
      settings.weeklyEnabled && (previousDay ? '周一' : '周日'),
      settings.monthlyEnabled && (previousDay ? '每月1日' : '月末'),
    ].filter(Boolean);
    scheduled = parts.length > 0;
    scheduleText = scheduled ? `已启用（${parts.join(' / ')} ${settings.pushTime} 发${previousDay ? '昨日' : '当天'}）` : '已配置机器人（定时推送已关闭）';
  }
  const last = settings.lastLog, lastLogText = last ? `上次 ${formatWecomLogTime(last.createdAt)}（${last.status === 'SENT' ? '成功' : '失败'}）` : null;
  const lastFailedReason = last?.status === 'FAILED' ? (last.errorMessage?.trim() || '发送失败，请检查群机器人地址或网络') : null;
  return { tone: lastFailedReason ? 'danger' : scheduled ? 'success' : 'neutral', scheduleText, lastLogText, lastFailedReason };
}
export type SalesPerformanceViewMode = 'board' | 'table';
export interface PosterStoreItem extends WecomPosterStoreRow { readonly closed?: boolean; }
export interface PosterHqItem { readonly hallKey: string; readonly hallName: string; readonly salesAmount: string; readonly returnAmount: string; readonly netSalesAmount: string; readonly netQty: string; }
export interface ProjectedPosterView { readonly mode: PerformancePeriodMode; readonly dateBadge: string; readonly isHallSubset: boolean; readonly netSalesAmount: string; readonly salesAmount: string; readonly salesQty: string; readonly returnAmount: string; readonly returnQty: string; readonly returnRatePct: string | null; readonly periodDeltaLabel: string; readonly periodDeltaPct: string | null; readonly breakdownText: string; readonly retailActiveCount: number; readonly retailTotalCount: number; readonly mtdCompact: string | null; readonly mtdMomPct: string | null; readonly mtdYoyPct: string | null; readonly highReturnAlerts: readonly WecomHighReturnAlert[]; readonly zeroStreakAlerts: readonly WecomZeroStreakAlert[]; readonly stores: readonly PosterStoreItem[]; readonly zeroHalls: readonly WecomPosterZeroHall[]; readonly hqHalls: readonly PosterHqItem[]; readonly hiddenZeroCount: number; readonly canHideZero: boolean; }
export interface HallDrawerMonthlyMetrics { readonly mtdRank: number | null; readonly mtdRankDelta: number | null; readonly mtdIsNew: boolean; readonly momPct: string | null; readonly yoyPct: string | null; readonly zeroDays: number | null; readonly isHq?: boolean; }
const formatDateBadgeFallback = (p: PerformancePeriodResolved): string => { if (p.mode !== 'DAY') return p.displayLabel; const [y, m, d] = p.dateFrom.split('-').map(Number) as [number, number, number]; return `${m}月${d}日 ${['周日', '周一', '周二', '周三', '周四', '周五', '周六'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}`; };
const formatPctMinor = (num: bigint, den: bigint): string | null => { if (den <= 0n) return null; const abs = num < 0n ? -num : num, t = (abs * 1000n + den / 2n) / den; return `${num < 0n ? '-' : ''}${t / 10n}.${t % 10n}%`; };
const recomputeSharePcts = (items: readonly PosterStoreItem[]): readonly PosterStoreItem[] => { const maxNet = items.reduce((m, s) => { const v = parseMinorCents(s.netSalesAmount); return v > m ? v : m; }, 0n); return items.map(s => { const netM = parseMinorCents(s.netSalesAmount), raw = maxNet > 0n && netM > 0n ? Number((netM * 10000n / maxNet) > 10000n ? 10000n : netM * 10000n / maxNet) / 100 : 0; return { ...s, sharePct: netM > 0n ? Math.max(5, raw) : 0 }; }); };
export function renderHallChips(input: { readonly mtdRank: number | null; readonly mtdRankDelta: number | null; readonly mtdIsNew: boolean; readonly momPct: string | null; readonly yoyPct: string | null; readonly zeroDays?: number | null; readonly showMonthly?: boolean }): readonly { readonly text: string; readonly cls: string }[] {
  const out: { text: string; cls: string }[] = [];
  if (input.mtdRank !== null) out.push(input.mtdIsNew ? { text: `本月第${input.mtdRank} · 新进榜`, cls: 'c-blue' } : input.mtdRankDelta && input.mtdRankDelta > 0 ? { text: `本月第${input.mtdRank} · 升${input.mtdRankDelta}位`, cls: 'c-up' } : input.mtdRankDelta && input.mtdRankDelta < 0 ? { text: `本月第${input.mtdRank} · 降${-input.mtdRankDelta}位`, cls: 'c-down' } : { text: `本月第${input.mtdRank} · 持平`, cls: '' });
  if (input.showMonthly !== false) { out.push({ text: `比上月 ${input.momPct ?? '暂无'}`, cls: input.momPct ? (input.momPct.startsWith('-') ? 'c-down' : 'c-up') : '' }); out.push({ text: `比去年 ${input.yoyPct ?? '暂无'}`, cls: input.yoyPct ? (input.yoyPct.startsWith('-') ? 'c-down' : 'c-up') : '' }); }
  if (input.zeroDays !== undefined && input.zeroDays !== null) out.push({ text: input.zeroDays >= 3 ? `连挂 ${input.zeroDays} 天` : `挂零 ${input.zeroDays} 天`, cls: input.zeroDays >= 3 ? 'c-down' : '' });
  return out;
}
export function projectPosterView(report: SalesPerformanceReport | null, selectedHallKeys: readonly string[], hideZeroHalls: boolean): ProjectedPosterView | null {
  if (!report) return null;
  const p = report.poster, scoped = filterRowsBySelectedHalls(report.rows, selectedHallKeys), isHallSubset = selectedHallKeys.length > 0 && scoped.length < report.rows.length;
  const hqKeySet = new Set<string>(p?.hqSummary?.halls?.map(h => h.hallKey) ?? []), isHqRow = (r: SalesPerformanceHallRow) => hqKeySet.has(r.hallKey) || r.hallName.includes('总仓') || r.hallName.includes('多立方');
  const rawMeta = new Map<string, PosterStoreItem>(), zeroMeta = new Map<string, WecomPosterZeroHall>();
  if (p) { for (const s of p.stores) if (s.hallKey) rawMeta.set(s.hallKey, s); for (const z of p.zeroHalls) if (z.hallKey) zeroMeta.set(z.hallKey, z); }
  if (p && !isHallSubset) {
    const hqHalls: PosterHqItem[] = report.rows.filter(r => isHqRow(r) && !isZeroHallRow(r)).map(r => ({ hallKey: r.hallKey, hallName: r.hallName, salesAmount: r.salesAmount, returnAmount: r.returnAmount, netSalesAmount: r.netSalesAmount, netQty: r.netQty }));
    const covered = new Set<string>(p.stores.map(s => s.hallKey).filter((k): k is string => Boolean(k)));
    const extraActive: PosterStoreItem[] = report.rows.filter(r => !isHqRow(r) && !isZeroHallRow(r) && !covered.has(r.hallKey) && !p.stores.some(s => s.hallName === r.hallName)).map(r => ({ hallKey: r.hallKey, hallName: r.hallName, closed: !r.enabled && r.hallId !== null, netSalesAmount: r.netSalesAmount, netFormatted: formatExactMoney(r.netSalesAmount), netQty: r.netQty, returnAmount: r.returnAmount, highReturn: p.highReturnAlerts.some(a => a.hallKey === r.hallKey || a.hallName === r.hallName), sharePct: 0, mtdRank: null, mtdRankDelta: null, mtdIsNew: false, momPct: null, yoyPct: null }));
    const stores = recomputeSharePcts([...p.stores, ...extraActive].sort((a, b) => { const d = parseMinorCents(b.netSalesAmount) - parseMinorCents(a.netSalesAmount); return d > 0n ? 1 : d < 0n ? -1 : a.hallName.localeCompare(b.hallName, 'zh-CN'); }));
    const canHideZero = (stores.length > 0 || hqHalls.length > 0) && p.zeroHalls.length > 0, effectiveHide = hideZeroHalls && canHideZero;
    const hqTxt = p.hqSummary ? `门店 ${formatMoneyDisplay(p.retailNetSalesAmount)} + 总仓 ${formatMoneyDisplay(p.hqSummary.netSalesAmount)} · ` : '', socksTxt = BigInt(p.socksNetQty) !== 0n ? ` + 袜子 ${p.socksNetQty} 双` : '';
    return { mode: p.mode, dateBadge: p.dateBadge, isHallSubset: false, netSalesAmount: p.netSalesAmount, salesAmount: p.salesAmount, salesQty: p.salesQty, returnAmount: p.returnAmount, returnQty: p.returnQty, returnRatePct: p.returnRatePct, periodDeltaLabel: p.periodDeltaLabel, periodDeltaPct: p.periodDeltaPct, breakdownText: `${hqTxt}主装 ${p.mainNetQty} 件${p.mainUnitAvgPrice ? `（均价 ¥${p.mainUnitAvgPrice}）` : ''}${socksTxt}`, retailActiveCount: p.retailActiveCount, retailTotalCount: p.retailTotalCount, mtdCompact: p.mtdCompact, mtdMomPct: p.mtdMomPct, mtdYoyPct: p.mtdYoyPct, highReturnAlerts: p.highReturnAlerts, zeroStreakAlerts: p.zeroStreakAlerts, stores, zeroHalls: effectiveHide ? [] : p.zeroHalls, hqHalls, hiddenZeroCount: effectiveHide ? p.zeroHalls.length : 0, canHideZero };
  }
  const summary = summarizePerformanceRows(scoped), selKeys = new Set(scoped.map(r => r.hallKey)), selNames = new Set(scoped.map(r => r.hallName));
  const hqHalls: PosterHqItem[] = scoped.filter(r => isHqRow(r) && (!isZeroHallRow(r) || isHallSubset)).map(r => ({ hallKey: r.hallKey, hallName: r.hallName, salesAmount: r.salesAmount, returnAmount: r.returnAmount, netSalesAmount: r.netSalesAmount, netQty: r.netQty }));
  const retailRows = scoped.filter(r => !isHqRow(r)), stores = recomputeSharePcts(sortPerformanceRows(retailRows.filter(r => !isZeroHallRow(r))).map(r => { const m = rawMeta.get(r.hallKey), closed = !r.enabled && r.hallId !== null; return m ? { ...m, closed } : { hallKey: r.hallKey, hallName: r.hallName, closed, netSalesAmount: r.netSalesAmount, netFormatted: formatExactMoney(r.netSalesAmount), netQty: r.netQty, returnAmount: r.returnAmount, highReturn: Boolean(p?.highReturnAlerts.some(a => a.hallKey === r.hallKey)), sharePct: 0, mtdRank: null, mtdRankDelta: null, mtdIsNew: false, momPct: null, yoyPct: null }; }));
  const zeroHalls: WecomPosterZeroHall[] = retailRows.filter(r => isZeroHallRow(r)).map(r => zeroMeta.get(r.hallKey) ?? { hallKey: r.hallKey, hallName: r.hallName, zeroDays: null }).sort((a, b) => (b.zeroDays ?? -1) - (a.zeroDays ?? -1) || a.hallName.localeCompare(b.hallName, 'zh-CN'));
  const canHideZero = (stores.length > 0 || hqHalls.length > 0) && zeroHalls.length > 0, effectiveHide = hideZeroHalls && canHideZero, totalRetM = parseMinorCents(summary.returnAmount), totalSalesM = parseMinorCents(summary.salesAmount);
  const hqNetM = hqHalls.reduce((acc, h) => acc + parseMinorCents(h.netSalesAmount), 0n), retailNetM = parseMinorCents(summary.netSalesAmount) - hqNetM;
  const breakdownText = isHallSubset ? (hqHalls.length > 0 && retailRows.length > 0 ? `门店 ${formatMoneyDisplay(formatMinorCents(retailNetM))} + 总仓 ${formatMoneyDisplay(formatMinorCents(hqNetM))} · 所选共 ${scoped.length} 厅 · 净 ${summary.netQty} 件` : `所选共 ${scoped.length} 厅 · 净 ${summary.netQty} 件`) : `${hqHalls.length > 0 ? `门店 ${formatMoneyDisplay(formatMinorCents(retailNetM))} + 总仓 ${formatMoneyDisplay(formatMinorCents(hqNetM))} · ` : ''}净 ${summary.netQty} 件`;
  return { mode: report.period.mode, dateBadge: p?.dateBadge ?? formatDateBadgeFallback(report.period), isHallSubset, netSalesAmount: summary.netSalesAmount, salesAmount: summary.salesAmount, salesQty: summary.salesQty, returnAmount: summary.returnAmount, returnQty: summary.returnQty, returnRatePct: formatPctMinor(totalRetM, totalSalesM), periodDeltaLabel: report.period.mode === 'DAY' ? '比前日' : report.period.mode === 'WEEK' ? '比上周' : '比上月', periodDeltaPct: null, breakdownText, retailActiveCount: stores.length, retailTotalCount: retailRows.length, mtdCompact: null, mtdMomPct: null, mtdYoyPct: null, highReturnAlerts: (p?.highReturnAlerts ?? []).filter(a => a.hallKey ? selKeys.has(a.hallKey) : selNames.has(a.hallName)).map(a => ({ ...a, shareOfTotalReturnPct: formatPctMinor(parseMinorCents(a.returnAmount), totalRetM) })), zeroStreakAlerts: (p?.zeroStreakAlerts ?? []).filter(a => a.hallKey ? selKeys.has(a.hallKey) : selNames.has(a.hallName)), stores, zeroHalls: effectiveHide ? [] : zeroHalls, hqHalls, hiddenZeroCount: effectiveHide ? zeroHalls.length : 0, canHideZero };
}
export function findPosterHallMetrics(report: SalesPerformanceReport | null, hallKey: string | null): HallDrawerMonthlyMetrics | null {
  if (!report?.poster || !hallKey) return null;
  const p = report.poster;
  if (p.hqSummary?.halls?.some(h => h.hallKey === hallKey)) return { mtdRank: null, mtdRankDelta: null, mtdIsNew: false, momPct: null, yoyPct: null, zeroDays: null, isHq: true };
  const s = p.stores.find(r => r.hallKey === hallKey);
  if (s) return { mtdRank: s.mtdRank, mtdRankDelta: s.mtdRankDelta, mtdIsNew: s.mtdIsNew, momPct: s.momPct, yoyPct: s.yoyPct, zeroDays: null };
  const z = p.zeroHalls.find(r => r.hallKey === hallKey);
  return z ? { mtdRank: null, mtdRankDelta: null, mtdIsNew: false, momPct: null, yoyPct: null, zeroDays: z.zeroDays } : null;
}
export const evaluateManualPushGuard = (input: { readonly isAdmin: boolean; readonly settings: WecomPerformanceSettingsView | null; readonly report: SalesPerformanceReport | null; readonly loading: boolean; readonly error: string | null; readonly draftWebhook: string; readonly draftClearWebhook: boolean; readonly wecomSaving: boolean; readonly wecomPushing: boolean; }): { readonly allowed: boolean; readonly buttonLabel: string; readonly disabledReason?: string } => {
  const defaultLabel = `立即补发当前${MODE_SHORT_LABELS[input.report?.period.mode ?? 'DAY']}`;
  if (!input.isAdmin) return { allowed: false, buttonLabel: defaultLabel, disabledReason: '仅管理员可手动补发' };
  if (input.wecomPushing) return { allowed: false, buttonLabel: '发送中…', disabledReason: '正在发送推送' };
  if (input.draftWebhook.trim()) return { allowed: false, buttonLabel: '请先保存地址再补发', disabledReason: '请先保存新的群机器人地址后再补发' };
  if (input.draftClearWebhook) return { allowed: false, buttonLabel: defaultLabel, disabledReason: '当前已标记清空群机器人地址' };
  if (!input.settings?.webhookConfigured) return { allowed: false, buttonLabel: defaultLabel, disabledReason: '尚未配置企业微信群机器人地址' };
  if (input.wecomSaving || input.loading || !input.report || Boolean(input.error)) return { allowed: false, buttonLabel: defaultLabel, disabledReason: '等待业绩数据就绪后再补发' };
  return { allowed: true, buttonLabel: defaultLabel };
}
