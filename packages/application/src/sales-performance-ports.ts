import { DomainError, requireDomain } from "../../domain/src/errors.ts";
import { formatMinorMoney } from "../../domain/src/finance.ts";

export type PerformancePeriodMode = "DAY" | "WEEK" | "MONTH";
export interface PerformancePeriodResolved { readonly mode: PerformancePeriodMode; readonly anchorDate: string; readonly dateFrom: string; readonly dateTo: string; readonly periodKey: string; readonly displayLabel: string; }
export interface SalesPerformanceHallRow { readonly hallKey: string; readonly hallId: string | null; readonly hallName: string; readonly enabled: boolean; readonly salesAmount: string; readonly salesQty: string; readonly returnQty: string; readonly returnAmount: string; readonly netSalesAmount: string; readonly netQty: string; }
export interface SalesPerformanceSummary { readonly salesAmount: string; readonly salesQty: string; readonly returnQty: string; readonly returnAmount: string; readonly netSalesAmount: string; readonly netQty: string; readonly hallCount: number; readonly zeroHallCount: number; }
export interface SalesPerformanceReport { readonly period: PerformancePeriodResolved; readonly rows: readonly SalesPerformanceHallRow[]; readonly summary: SalesPerformanceSummary; readonly cutoffNote?: string; readonly insights?: WecomPushInsights; readonly poster?: WecomPosterData; }
export interface SalesPerformanceStyleItem { readonly styleKey: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly sizeName: string; readonly salesQty: string; readonly returnQty: string; readonly netQty: string; readonly netAmount: string; }
export interface SalesPerformanceLineItem { readonly lineId: string; readonly salesId: string; readonly documentNumber: string; readonly businessDate: string; readonly kind: "SALE" | "RETURN"; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly sizeName: string; readonly quantity: string; readonly dealPrice: string; readonly netAmount: string; }
export interface SalesPerformanceHallDetail { readonly period: PerformancePeriodResolved; readonly hallKey: string; readonly hallId: string | null; readonly hallName: string; readonly enabled: boolean; readonly summary: { readonly salesAmount: string; readonly salesQty: string; readonly returnQty: string; readonly returnAmount: string; readonly netSalesAmount: string; readonly netQty: string }; readonly byStyle: readonly SalesPerformanceStyleItem[]; readonly lines: readonly SalesPerformanceLineItem[]; readonly totalLines: number; readonly truncated: boolean; }
export interface WecomLastLog { readonly id: string; readonly triggerKind: "SCHEDULED" | "MANUAL" | "TEST"; readonly periodKind: PerformancePeriodMode; readonly periodKey: string; readonly status: "SENT" | "FAILED"; readonly errorMessage: string | null; readonly createdAt: string; }
export type WecomPushDayMode = "SAME_DAY" | "PREVIOUS_DAY";
export interface WecomPerformanceSettingsView { readonly webhookConfigured: boolean; readonly webhookMasked: string | null; readonly dailyEnabled: boolean; readonly weeklyEnabled: boolean; readonly monthlyEnabled: boolean; readonly pushTime: string; readonly pushDayMode: WecomPushDayMode; readonly updatedAt: string; readonly lastLog: WecomLastLog | null; }
export interface SaveWecomPerformanceSettingsInput { readonly webhookUrl?: string | null | undefined; readonly clearWebhook?: boolean | undefined; readonly dailyEnabled: boolean; readonly weeklyEnabled: boolean; readonly monthlyEnabled: boolean; readonly pushTime: string; readonly pushDayMode?: WecomPushDayMode | undefined; }
export interface PushWecomPerformanceInput { readonly mode: PerformancePeriodMode; readonly date?: string | null | undefined; readonly triggerKind?: "MANUAL" | "TEST" | undefined; }
export interface PushWecomPerformanceResult { readonly ok: boolean; readonly period: PerformancePeriodResolved; readonly status: "SENT" | "FAILED"; readonly errorMessage: string | null; readonly sentAt: string; }
export interface SalesPerformanceStorePort {
  queryWecomPreview(actor: { readonly accountId: string; readonly hallId: string | null }, input: { readonly mode?: unknown; readonly date?: unknown }, signal?: AbortSignal): Promise<WecomPushPreviewView>;
  queryReport(actor: { readonly accountId: string; readonly hallId: string | null }, input: { readonly mode?: unknown; readonly date?: unknown }, signal?: AbortSignal): Promise<SalesPerformanceReport>;
  queryHallDetail(actor: { readonly accountId: string; readonly hallId: string | null }, input: { readonly mode?: unknown; readonly date?: unknown; readonly hallKey?: unknown }, signal?: AbortSignal): Promise<SalesPerformanceHallDetail>;
  getWecomSettings(actor: { readonly accountId: string; readonly hallId: string | null }, signal?: AbortSignal): Promise<WecomPerformanceSettingsView>;
  saveWecomSettings(actor: { readonly accountId: string; readonly hallId: string | null }, input: unknown): Promise<WecomPerformanceSettingsView>;
  pushManual(actor: { readonly accountId: string; readonly hallId: string | null }, input: unknown): Promise<PushWecomPerformanceResult>;
}
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/, PUSH_TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/, WECOM_WEBHOOK_PREFIX = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=";
const formatUtcDate = (dt: Date) => `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
export const beijingTodayIso = (now: Date = new Date()) => formatUtcDate(new Date(now.getTime() + 8 * 3600 * 1000));
export function beijingClock(now: Date = new Date()) {
  const bj = new Date(now.getTime() + 8 * 3600 * 1000), y = bj.getUTCFullYear(), m = bj.getUTCMonth(), d = bj.getUTCDate(), hh = bj.getUTCHours(), mm = bj.getUTCMinutes();
  return { dateIso: `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`, hhmm: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`, minutesSinceMidnight: hh * 60 + mm, dayOfWeek: bj.getUTCDay(), isLastDayOfMonth: d === new Date(Date.UTC(y, m + 1, 0)).getUTCDate() };
}
function parseIsoUtcDate(iso: string): Date {
  requireDomain(ISO_DATE_RE.test(iso), "INVALID_PERFORMANCE_INPUT", "日期格式应为 YYYY-MM-DD");
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number], dt = new Date(Date.UTC(y, m - 1, d));
  requireDomain(dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d, "INVALID_PERFORMANCE_INPUT", `无效日期：${iso}`);
  return dt;
}
export function parsePerformanceMode(raw: unknown): PerformancePeriodMode {
  if (raw === "DAY" || raw === "day") return "DAY"; if (raw === "WEEK" || raw === "week") return "WEEK"; if (raw === "MONTH" || raw === "month") return "MONTH";
  throw new DomainError("INVALID_PERFORMANCE_INPUT", "报告周期必须为 DAY、WEEK 或 MONTH");
}
export function resolvePerformancePeriod(mode: PerformancePeriodMode, rawDate?: string | null, now: Date = new Date()): PerformancePeriodResolved {
  const trimmed = typeof rawDate === "string" ? rawDate.trim() : "";
  const dt = parseIsoUtcDate(trimmed ? (mode === "MONTH" && /^\d{4}-\d{2}$/.test(trimmed) ? `${trimmed}-01` : trimmed) : beijingTodayIso(now));
  if (mode === "DAY") { const iso = formatUtcDate(dt); return { mode, anchorDate: iso, dateFrom: iso, dateTo: iso, periodKey: iso, displayLabel: iso }; }
  if (mode === "WEEK") {
    const dow = dt.getUTCDay(), mon = new Date(dt.getTime() + (dow === 0 ? -6 : 1 - dow) * 86_400_000), dateFrom = formatUtcDate(mon), dateTo = formatUtcDate(new Date(mon.getTime() + 6 * 86_400_000));
    return { mode, anchorDate: dateFrom, dateFrom, dateTo, periodKey: `${dateFrom}..${dateTo}`, displayLabel: `${dateFrom} ~ ${dateTo}` };
  }
  const y = dt.getUTCFullYear(), m = dt.getUTCMonth(), dateFrom = formatUtcDate(new Date(Date.UTC(y, m, 1))), dateTo = formatUtcDate(new Date(Date.UTC(y, m + 1, 0))), mm = String(m + 1).padStart(2, "0");
  return { mode, anchorDate: dateFrom, dateFrom, dateTo, periodKey: `${y}-${mm}`, displayLabel: `${y}年${mm}月` };
}
export function validateWecomWebhookUrl(raw: string): string {
  const trimmed = raw.trim();
  requireDomain(trimmed.startsWith(WECOM_WEBHOOK_PREFIX) && trimmed.length > WECOM_WEBHOOK_PREFIX.length + 6 && trimmed.length <= 512, "INVALID_PERFORMANCE_INPUT", "企业微信群机器人地址必须以 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key= 开头");
  let parsed: URL; try { parsed = new URL(trimmed); } catch { throw new DomainError("INVALID_PERFORMANCE_INPUT", "企业微信群机器人地址格式无效"); }
  const key = parsed.searchParams.get("key") ?? "";
  requireDomain(parsed.origin === "https://qyapi.weixin.qq.com" && parsed.pathname === "/cgi-bin/webhook/send" && /^[A-Za-z0-9_-]{8,128}$/.test(key), "INVALID_PERFORMANCE_INPUT", "企业微信群机器人 key 参数格式无效");
  return `${WECOM_WEBHOOK_PREFIX}${key}`;
}
export function maskWecomWebhookUrl(url: string | null | undefined): string | null {
  if (!url) return null; const idx = url.indexOf("key="); if (idx === -1) return "已配置（已脱敏）";
  const key = url.slice(idx + 4); return key.length <= 6 ? `${WECOM_WEBHOOK_PREFIX}****` : `${WECOM_WEBHOOK_PREFIX}****${key.slice(-4)}`;
}
export function validatePushTime(raw: unknown): string { const s = typeof raw === "string" ? raw.trim() : ""; requireDomain(PUSH_TIME_RE.test(s), "INVALID_PERFORMANCE_INPUT", "推送时间格式应为 HH:mm（如 12:00）"); return s; }
export function validatePushDayMode(raw: unknown): WecomPushDayMode {
  if (raw === undefined || raw === null || raw === "") return "SAME_DAY";
  if (raw === "SAME_DAY" || raw === "PREVIOUS_DAY") return raw;
  throw new DomainError("INVALID_PERFORMANCE_INPUT", "推送数据口径必须为当天数据或昨天数据");
}
export const parsePushTimeMinutes = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number) as [number, number]; return h * 60 + m; };
export function findDueScheduledPeriods(now: Date, pushTime: string, flags: { readonly dailyEnabled: boolean; readonly weeklyEnabled: boolean; readonly monthlyEnabled: boolean; readonly pushDayMode?: WecomPushDayMode | undefined }, windowMinutes = 120): readonly PerformancePeriodResolved[] {
  const [hh, mm] = pushTime.split(":").map(Number) as [number, number], due: PerformancePeriodResolved[] = [], nowMs = now.getTime(), windowMs = windowMinutes * 60_000, bjNow = new Date(nowMs + 8 * 3600 * 1000);
  const previousDay = flags.pushDayMode === "PREVIOUS_DAY";
  for (const dayOffset of [-1, 0]) {
    const c = new Date(Date.UTC(bjNow.getUTCFullYear(), bjNow.getUTCMonth(), bjNow.getUTCDate() + dayOffset)), y = c.getUTCFullYear(), m = c.getUTCMonth(), d = c.getUTCDate();
    const elapsedMs = nowMs - (Date.UTC(y, m, d, hh, mm, 0, 0) - 8 * 3600 * 1000);
    if (elapsedMs < 0 || elapsedMs > windowMs) continue;
    const anchorIso = formatUtcDate(previousDay ? new Date(Date.UTC(y, m, d - 1)) : c);
    const monthlyDue = previousDay ? d === 1 : d === new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    if (flags.dailyEnabled) due.push(resolvePerformancePeriod("DAY", anchorIso, now));
    if (flags.weeklyEnabled && c.getUTCDay() === (previousDay ? 1 : 0)) due.push(resolvePerformancePeriod("WEEK", anchorIso, now));
    if (flags.monthlyEnabled && monthlyDue) due.push(resolvePerformancePeriod("MONTH", anchorIso, now));
  }
  return due;
}
export function formatExactMoney(value: string): string {
  const s = value.trim(); if (!s) return "0.00";
  const neg = s.startsWith("-"), [intPart = "0", fracPart = ""] = (neg || s.startsWith("+") ? s.slice(1) : s).split(".");
  return `${neg ? "-" : ""}${(intPart.replace(/^0+(?=\d)/, "") || "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${(fracPart + "00").slice(0, 2)}`;
}
const formatMoneyText = (v: string) => { const f = formatExactMoney(v); return f.startsWith("-") ? `-¥${f.slice(1)}` : `¥${f}`; };
export function buildWecomMarkdownMessage(report: SalesPerformanceReport, options?: { readonly appOrigin?: string | null | undefined; readonly cutoffNote?: string | null | undefined }): string {
  const titleMap: Record<PerformancePeriodMode, string> = { DAY: "每日业绩报告", WEEK: "每周业绩报告", MONTH: "每月业绩报告" };
  const header = `**【${titleMap[report.period.mode]}】${report.period.displayLabel}**`;
  const totalBlock = `> **全公司合计**：净销 **${formatMoneyText(report.summary.netSalesAmount)}**（${report.summary.netQty}件）\n> 销 ${formatMoneyText(report.summary.salesAmount)}（${report.summary.salesQty}件）｜退 ${formatMoneyText(report.summary.returnAmount)}（${report.summary.returnQty}件）`;
  const footerLines = [options?.cutoffNote ? `<font color="comment">${options.cutoffNote}</font>` : "", options?.appOrigin ? `[点此打开系统查看各营业厅商品明细](${options.appOrigin.replace(/\/+$/, "")}/v2/#sales-performance?mode=${report.period.mode.toLowerCase()}&date=${encodeURIComponent(report.period.anchorDate)})` : ""].filter(Boolean);
  const footer = footerLines.length ? `\n\n${footerLines.join("\n")}` : "", hallLines: string[] = []; let omitted = 0;
  for (const row of report.rows) {
    const entry = `- **${row.hallName}${!row.enabled && row.hallId !== null ? "（已撤柜）" : ""}**：净 **${formatMoneyText(row.netSalesAmount)}**（${row.netQty}件）\n  销 ${formatMoneyText(row.salesAmount)}（${row.salesQty}件）｜退 ${formatMoneyText(row.returnAmount)}（${row.returnQty}件）`;
    if (Buffer.byteLength(`${header}\n${totalBlock}\n\n${[...hallLines, entry].join("\n")}${footer}`, "utf8") > 3900) { omitted++; continue; }
    hallLines.push(entry);
  }
  if (omitted > 0) hallLines.push(`> 其余 ${omitted} 个营业厅因长度限制省略，请点下方链接查看完整报表。`);
  return `${header}\n${totalBlock}\n\n${hallLines.join("\n")}${footer}`;
}
export const formatMinorToMoney = (minor: bigint): string => formatMinorMoney(minor);

export interface WecomHighReturnAlert { readonly hallKey?: string; readonly hallName: string; readonly isHq: boolean; readonly returnAmount: string; readonly returnQty: string; readonly returnRatePct: string | null; readonly shareOfTotalReturnPct: string | null; }
export interface WecomZeroStreakAlert { readonly hallKey?: string; readonly hallName: string; readonly lastSaleDate: string; readonly zeroDays: number; }
export interface WecomHqSummary { readonly hallName: string; readonly halls?: readonly { readonly hallKey: string; readonly hallName: string }[]; readonly salesAmount: string; readonly returnAmount: string; readonly netSalesAmount: string; readonly netQty: string; }
export interface WecomPosterStoreRow { readonly hallKey?: string; readonly hallName: string; readonly netSalesAmount: string; readonly netFormatted: string; readonly netQty: string; readonly returnAmount: string; readonly highReturn: boolean; readonly sharePct: number; readonly mtdRank: number | null; readonly mtdRankDelta: number | null; readonly mtdIsNew: boolean; readonly momPct: string | null; readonly yoyPct: string | null; }
export interface WecomPosterZeroHall { readonly hallKey?: string; readonly hallName: string; readonly zeroDays: number | null; }
export interface WecomPushInsights { readonly mainSalesQty: string; readonly mainReturnQty: string; readonly mainNetQty: string; readonly socksSalesQty: string; readonly socksReturnQty: string; readonly socksNetQty: string; readonly socksNetAmount: string; readonly mainUnitAvgPrice: string | null; readonly socksOnlyHalls: readonly string[]; readonly previousNetSalesAmount: string | null; readonly periodDeltaPct: string | null; readonly mtdNetSalesAmount: string | null; readonly mtdMomPct: string | null; readonly mtdYoyPct: string | null; readonly retailNetSalesAmount: string; readonly retailActiveCount: number; readonly retailTotalCount: number; readonly hqSummary: WecomHqSummary | null; readonly highReturnAlerts: readonly WecomHighReturnAlert[]; readonly zeroStreakAlerts: readonly WecomZeroStreakAlert[]; readonly retailActiveRows: readonly WecomPosterStoreRow[]; readonly retailZeroHalls: readonly WecomPosterZeroHall[]; }
export interface WecomPosterData { readonly mode: PerformancePeriodMode; readonly displayLabel: string; readonly dateBadge: string; readonly cutoffLabel: string; readonly netSalesAmount: string; readonly salesAmount: string; readonly salesQty: string; readonly returnAmount: string; readonly returnQty: string; readonly returnRatePct: string | null; readonly periodDeltaLabel: string; readonly periodDeltaPct: string | null; readonly retailNetSalesAmount: string; readonly hqSummary: WecomHqSummary | null; readonly mainNetQty: string; readonly mainUnitAvgPrice: string | null; readonly socksNetQty: string; readonly retailActiveCount: number; readonly retailTotalCount: number; readonly mtdCompact: string | null; readonly mtdMomPct: string | null; readonly mtdYoyPct: string | null; readonly highReturnAlerts: readonly WecomHighReturnAlert[]; readonly zeroStreakAlerts: readonly WecomZeroStreakAlert[]; readonly stores: readonly WecomPosterStoreRow[]; readonly zeroHalls: readonly WecomPosterZeroHall[]; }
export interface WecomTemplateCardMessage { readonly msgtype: 'template_card'; readonly template_card: { readonly card_type: 'news_notice' | 'text_notice'; readonly source: { readonly icon_url?: string; readonly desc: string; readonly desc_color: 2 | 3 }; readonly main_title: { readonly title: string; readonly desc: string }; readonly card_image?: { readonly url: string; readonly aspect_ratio: number }; readonly emphasis_content?: { readonly title: string; readonly desc: string }; readonly sub_title_text?: string; readonly vertical_content_list?: readonly { readonly title: string; readonly desc: string }[]; readonly horizontal_content_list: readonly { readonly keyname: string; readonly value: string }[]; readonly jump_list: readonly { readonly type: 1; readonly title: string; readonly url: string }[]; readonly card_action: { readonly type: 1; readonly url: string }; }; }
export interface WecomImageMessage { readonly msgtype: 'image'; readonly image: { readonly base64: string; readonly md5: string }; }
export type WecomWebhookMessage = WecomTemplateCardMessage | WecomImageMessage | { readonly msgtype: 'markdown'; readonly markdown: { readonly content: string } };
export interface WecomPushPreviewView { readonly period: PerformancePeriodResolved; readonly cutoffNote: string; readonly insights: WecomPushInsights; readonly poster: WecomPosterData; readonly card: WecomTemplateCardMessage; }
export function wecomMoneyMinor(value: string): bigint { const neg = value.startsWith('-'), [w = '0', f = ''] = value.replace(/^[+-]/, '').split('.'), m = BigInt(w) * 100n + BigInt((f + '00').slice(0, 2)); return neg ? -m : m; }
export function wecomPercent(numerator: bigint, denominator: bigint, signed = false, decimals = 1): string | null { if (denominator <= 0n) return null; const abs = numerator < 0n ? -numerator : numerator; if (decimals === 0) { const whole = (abs * 100n + denominator / 2n) / denominator; return `${numerator < 0n ? '-' : signed ? '+' : ''}${whole}%`; } const t = (abs * 1000n + denominator / 2n) / denominator; return `${numerator < 0n ? '-' : signed ? '+' : ''}${t / 10n}.${t % 10n}%`; }
export function shiftMonthClamped(iso: string, monthOffset: number): string { const [y, m, d] = iso.split('-').map(Number) as [number, number, number], srcLast = new Date(Date.UTC(y, m, 0)).getUTCDate(), tFirst = new Date(Date.UTC(y, m - 1 + monthOffset, 1)), ty = tFirst.getUTCFullYear(), tm = tFirst.getUTCMonth(), dstLast = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate(); return `${ty}-${String(tm + 1).padStart(2, '0')}-${String(d === srcLast ? dstLast : Math.min(d, dstLast)).padStart(2, '0')}`; }
export const isWecomActiveHall = (r: SalesPerformanceHallRow): boolean => [r.salesQty, r.returnQty, r.salesAmount, r.returnAmount].some(v => wecomMoneyMinor(v) !== 0n);
export function publicWecomOrigin(raw?: string | null): string | null { try { const u = new URL(raw ?? ''), h = u.hostname.toLowerCase(); return u.protocol === 'https:' && !u.username && !u.password && !u.port && h.includes('.') && !/[:\[\]]/.test(h) && !/^\d+(\.\d+){3}$/.test(h) && !/(^|\.)(localhost|local|internal|test|invalid|example)$/.test(h) ? u.origin : null; } catch { return null; } }
const clipCard = (value: string, limit: number): string => Array.from(value).length <= limit ? value : Array.from(value).slice(0, limit - 1).join('') + '…';
const compactYuan = (v: bigint): string => { const a = v < 0n ? -v : v; return a >= 1_000_000n ? `${v < 0n ? '-' : ''}${(a + 50_000n) / 100_000n / 10n}.${(a + 50_000n) / 100_000n % 10n}万` : formatExactMoney(formatMinorToMoney(v)).replace(/\.00$/, ''); };
const shortMoney = (v: string): string => formatMoneyText(v).replace(/\.00$/, '');
const formatDateBadge = (p: PerformancePeriodResolved): string => { if (p.mode !== 'DAY') return p.displayLabel; const [y, m, d] = p.dateFrom.split('-').map(Number) as [number, number, number], wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()]; return `${m}月${d}日 ${wd}`; };
export function buildWecomPosterData(report: SalesPerformanceReport, insights: WecomPushInsights, cutoffLabel: string): WecomPosterData {
  const mtd = insights.mtdNetSalesAmount === null ? null : wecomMoneyMinor(insights.mtdNetSalesAmount);
  const deltaLabel = report.period.mode === 'DAY' ? '比前日' : report.period.mode === 'WEEK' ? '比上周' : '比上月';
  return { mode: report.period.mode, displayLabel: report.period.displayLabel, dateBadge: formatDateBadge(report.period), cutoffLabel, netSalesAmount: report.summary.netSalesAmount, salesAmount: report.summary.salesAmount, salesQty: report.summary.salesQty, returnAmount: report.summary.returnAmount, returnQty: report.summary.returnQty, returnRatePct: wecomPercent(wecomMoneyMinor(report.summary.returnAmount), wecomMoneyMinor(report.summary.salesAmount)), periodDeltaLabel: deltaLabel, periodDeltaPct: insights.periodDeltaPct, retailNetSalesAmount: insights.retailNetSalesAmount, hqSummary: insights.hqSummary, mainNetQty: insights.mainNetQty, mainUnitAvgPrice: insights.mainUnitAvgPrice, socksNetQty: insights.socksNetQty, retailActiveCount: insights.retailActiveCount, retailTotalCount: insights.retailTotalCount, mtdCompact: mtd === null ? null : compactYuan(mtd), mtdMomPct: insights.mtdMomPct, mtdYoyPct: insights.mtdYoyPct, highReturnAlerts: insights.highReturnAlerts, zeroStreakAlerts: insights.zeroStreakAlerts, stores: insights.retailActiveRows, zeroHalls: insights.retailZeroHalls };
}
export interface WecomCardOptions { readonly appOrigin?: string | null; readonly cutoffNote: string; readonly brandIconUrl?: string; }
export function buildWecomSummaryCard(report: SalesPerformanceReport, i: WecomPushInsights, o: WecomCardOptions): WecomTemplateCardMessage {
  const origin = (o.appOrigin ?? '').replace(/\/+$/, ''), url = `${origin}/v2/#sales-performance?mode=${report.period.mode.toLowerCase()}&date=${encodeURIComponent(report.period.anchorDate)}`, hasAlerts = i.highReturnAlerts.length > 0 || i.zeroStreakAlerts.length > 0, shortLabel = { DAY: '日报', WEEK: '周报', MONTH: '月报' }[report.period.mode], deltaLabel = report.period.mode === 'DAY' ? '比前日' : report.period.mode === 'WEEK' ? '比上周' : '比上月', retRate = wecomPercent(wecomMoneyMinor(report.summary.returnAmount), wecomMoneyMinor(report.summary.salesAmount)), mtd = i.mtdNetSalesAmount === null ? null : compactYuan(wecomMoneyMinor(i.mtdNetSalesAmount)), socks = BigInt(i.socksSalesQty) !== 0n || BigInt(i.socksReturnQty) !== 0n ? ` · 袜子 ${i.socksNetQty} 双` : '', hqPart = i.hqSummary ? ` + 总仓 ${shortMoney(i.hqSummary.netSalesAmount)}` : '';
  const kv: { keyname: string; value: string }[] = [{ keyname: '净销对比', value: clipCard(`销 ${shortMoney(report.summary.salesAmount)}｜退 ${shortMoney(report.summary.returnAmount)}${retRate ? ` (${retRate})` : ''}`, 128) }, { keyname: '门店开单', value: `${i.retailActiveCount} / ${i.retailTotalCount} 厅开单 · ${Math.max(0, i.retailTotalCount - i.retailActiveCount)} 厅挂零` }];
  if (mtd) { const cmp = [i.mtdMomPct ? `上月${i.mtdMomPct}` : '', i.mtdYoyPct ? `去年${i.mtdYoyPct}` : ''].filter(Boolean).join('｜'); kv.push({ keyname: '本月累计', value: clipCard(`${mtd.startsWith('-') ? `-¥${mtd.slice(1)}` : `¥${mtd}`}${cmp ? `（${cmp}）` : ''}`, 128) }); }
  if (i.zeroStreakAlerts.length) kv.push({ keyname: '连挂≥3天', value: clipCard(i.zeroStreakAlerts.slice(0, 2).map(a => `${clipCard(a.hallName, 8)}(${a.zeroDays}天)`).join('、') + (i.zeroStreakAlerts.length > 2 ? `等${i.zeroStreakAlerts.length}厅` : ''), 128) });
  if (i.highReturnAlerts.length) kv.push({ keyname: '大额退货', value: clipCard(i.highReturnAlerts.slice(0, 2).map(a => `${clipCard(a.hallName, 8)}${a.isHq ? '(总仓)' : ''} 退${shortMoney(a.returnAmount)}`).join('、'), 128) });
  return { msgtype: 'template_card', template_card: { card_type: 'text_notice', source: { ...(o.brandIconUrl ? { icon_url: o.brandIconUrl } : {}), desc: hasAlerts ? '杰威亚 · 含异常预警' : '杰威亚 · 经营战报', desc_color: hasAlerts ? 2 : 3 }, main_title: { title: clipCard(`${report.period.displayLabel} 营业厅业绩${shortLabel}`, 36), desc: clipCard(`门店 ${shortMoney(i.retailNetSalesAmount)}${hqPart} · 主装 ${i.mainNetQty} 件${i.mainUnitAvgPrice ? ` · 均价 ¥${i.mainUnitAvgPrice}` : ''}${socks}`, 128) }, emphasis_content: { title: clipCard(formatMoneyText(report.summary.netSalesAmount), 32), desc: clipCard(`全公司净销${i.periodDeltaPct ? ` · ${deltaLabel} ${i.periodDeltaPct}` : ''}`, 32) }, horizontal_content_list: kv.slice(0, 6), jump_list: [{ type: 1, title: clipCard('打开系统查全部门店明细与导出', 36), url }], card_action: { type: 1, url } } };
}
