import dayjs from 'dayjs';
import { beijingTodayIso, formatExactMoney, resolvePerformancePeriod, type PerformancePeriodMode, type PerformancePeriodResolved, type SalesPerformanceHallRow, type SalesPerformanceLineItem, type SalesPerformanceReport, type SalesPerformanceStyleItem, type SalesPerformanceSummary, type WecomPerformanceSettingsView } from '../../../../../../packages/application/src/sales-performance-ports.ts';
import { hasStaffRole, type RoleSubject } from '../../../../../../packages/domain/src/roles.ts';
import { canAccessRoute } from '../../app/route-registry-core.ts';
import type { UiFilterChoice } from '../../ui/index.ts';
import { orderedWarehouses } from '../../ui/warehouse-order.ts';
import { findMainWarehouseId, inferWarehouseCity, inferWarehouseInitials, inferWarehouseProvince } from '../../ui/warehouse-region.ts';

export interface SalesPerformanceRouteState { readonly mode: PerformancePeriodMode; readonly date: string; }
export type SalesPerformanceSortKey = 'netSalesAmount' | 'salesAmount' | 'salesQty' | 'returnAmount' | 'returnQty' | 'netQty';
export type SalesPerformanceSortDirection = 'descending' | 'ascending';
export interface SalesPerformanceSortState { readonly key: SalesPerformanceSortKey; readonly direction: SalesPerformanceSortDirection; }
export interface CachedHallChoiceInfo { readonly label: string; readonly display: string; readonly closed: boolean; }
export const DEFAULT_SORT_STATE: SalesPerformanceSortState = Object.freeze({ key: 'netSalesAmount', direction: 'descending' });
export const PUSH_TIME_OPTIONS = ['18:00', '18:30', '19:00', '19:30', '20:00', '20:30', '21:00', '21:30', '22:00', '22:30', '23:00', '23:30'] as const;
export const MODE_LABELS: Readonly<Record<PerformancePeriodMode, string>> = Object.freeze({ DAY: '每日业绩报告', WEEK: '每周业绩报告', MONTH: '每月业绩报告' });
export const MODE_SHORT_LABELS: Readonly<Record<PerformancePeriodMode, string>> = Object.freeze({ DAY: '日报', WEEK: '周报', MONTH: '月报' });
export const canAccessSalesPerformance = (subject: RoleSubject): boolean => canAccessRoute('sales-performance', subject);
export const canManageWecomPush = (subject: RoleSubject): boolean => hasStaffRole(subject, 'ADMIN');
const isValidIso = (iso: string): boolean => { if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false; const [y, m, d] = iso.split('-').map(Number) as [number, number, number], dt = new Date(Date.UTC(y, m - 1, d)); return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d; };
export const normalizePerformanceDate = (mode: PerformancePeriodMode, rawDate: string | null | undefined, now: Date = new Date()): string => { const t = (rawDate ?? '').trim(), c = /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : /^\d{4}-\d{2}$/.test(t) ? `${t}-01` : '', safe = c && isValidIso(c) ? c : beijingTodayIso(now); return mode === 'MONTH' ? `${safe.slice(0, 7)}-01` : safe; };
export const parseSalesPerformanceRouteHash = (rawHash: string, now: Date = new Date()): SalesPerformanceRouteState => { const clean = rawHash.replace(/^#/, ''), qIdx = clean.indexOf('?'); if (qIdx === -1) return { mode: 'DAY', date: beijingTodayIso(now) }; const p = new URLSearchParams(clean.slice(qIdx + 1)), rm = (p.get('mode') ?? '').trim().toUpperCase(), mode: PerformancePeriodMode = rm === 'WEEK' ? 'WEEK' : rm === 'MONTH' ? 'MONTH' : 'DAY'; return { mode, date: normalizePerformanceDate(mode, p.get('date'), now) }; };
export const formatSalesPerformanceRouteHash = (state: SalesPerformanceRouteState): string => `#sales-performance?mode=${state.mode}&date=${encodeURIComponent(normalizePerformanceDate(state.mode, state.date))}`;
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
  const hasWx = Boolean(settings.wxpusherConfigured), hasWc = Boolean(settings.webhookConfigured);
  const channelLabel = hasWx && hasWc ? '微信 + 企微' : hasWx ? '微信推送' : hasWc ? '企微群' : '';
  let scheduleText = '未配置推送通道', scheduled = false;
  if (channelLabel) {
    const parts = [settings.dailyEnabled && '每日', settings.weeklyEnabled && '周日', settings.monthlyEnabled && '月末'].filter(Boolean) as string[];
    scheduled = parts.length > 0;
    scheduleText = scheduled ? `已启用 · ${channelLabel}（${parts.join(' / ')} ${settings.pushTime}）` : `已配置 ${channelLabel}（定时推送已关闭）`;
  }
  const last = settings.lastLog, lastLogText = last ? `上次 ${formatWecomLogTime(last.createdAt)}（${last.status === 'SENT' ? '成功' : '失败'}）` : null;
  const lastFailedReason = last?.status === 'FAILED' ? (last.errorMessage?.trim() || '发送失败，请检查推送配置或网络') : null;
  return { tone: lastFailedReason ? 'danger' : scheduled ? 'success' : 'neutral', scheduleText, lastLogText, lastFailedReason };
}
export function evaluateManualPushGuard(input: {
  readonly isAdmin: boolean; readonly settings: WecomPerformanceSettingsView | null; readonly report: SalesPerformanceReport | null;
  readonly loading: boolean; readonly error: string | null;
  readonly draftWebhook: string; readonly draftClearWebhook: boolean;
  readonly draftWxpusherDirty?: boolean | undefined; readonly draftClearWxpusher?: boolean | undefined;
  readonly wecomSaving: boolean; readonly wecomPushing: boolean;
}): { readonly allowed: boolean; readonly buttonLabel: string; readonly disabledReason?: string } {
  const defaultLabel = `立即补发当前${MODE_SHORT_LABELS[input.report?.period.mode ?? 'DAY']}`;
  if (!input.isAdmin) return { allowed: false, buttonLabel: defaultLabel, disabledReason: '仅管理员可手动补发' };
  if (input.wecomPushing) return { allowed: false, buttonLabel: '发送中…', disabledReason: '正在发送推送' };
  if (input.draftWebhook.trim() || input.draftWxpusherDirty || input.draftClearWebhook || input.draftClearWxpusher) {
    return { allowed: false, buttonLabel: '请先保存配置再补发', disabledReason: '有未保存的推送通道修改或清空操作，请先保存后再补发' };
  }
  const activeWecom = Boolean(input.settings?.webhookConfigured);
  const activeWxpusher = Boolean(input.settings?.wxpusherConfigured);
  if (!activeWecom && !activeWxpusher) {
    return { allowed: false, buttonLabel: defaultLabel, disabledReason: '尚未配置微信推送（WxPusher）或企业微信群机器人' };
  }
  if (input.wecomSaving || input.loading || !input.report || Boolean(input.error)) return { allowed: false, buttonLabel: defaultLabel, disabledReason: '等待业绩数据就绪后再补发' };
  return { allowed: true, buttonLabel: defaultLabel };
}
