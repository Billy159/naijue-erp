import { DomainError, requireDomain } from "../../domain/src/errors.ts";
import { formatMinorMoney } from "../../domain/src/finance.ts";

export type PerformancePeriodMode = "DAY" | "WEEK" | "MONTH";
export interface PerformancePeriodResolved { readonly mode: PerformancePeriodMode; readonly anchorDate: string; readonly dateFrom: string; readonly dateTo: string; readonly periodKey: string; readonly displayLabel: string; }
export interface SalesPerformanceHallRow { readonly hallKey: string; readonly hallId: string | null; readonly hallName: string; readonly enabled: boolean; readonly salesAmount: string; readonly salesQty: string; readonly returnQty: string; readonly returnAmount: string; readonly netSalesAmount: string; readonly netQty: string; }
export interface SalesPerformanceSummary { readonly salesAmount: string; readonly salesQty: string; readonly returnQty: string; readonly returnAmount: string; readonly netSalesAmount: string; readonly netQty: string; readonly hallCount: number; readonly zeroHallCount: number; }
export interface SalesPerformanceReport { readonly period: PerformancePeriodResolved; readonly rows: readonly SalesPerformanceHallRow[]; readonly summary: SalesPerformanceSummary; }
export interface SalesPerformanceStyleItem { readonly styleKey: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly sizeName: string; readonly salesQty: string; readonly returnQty: string; readonly netQty: string; readonly netAmount: string; }
export interface SalesPerformanceLineItem { readonly lineId: string; readonly salesId: string; readonly documentNumber: string; readonly businessDate: string; readonly kind: "SALE" | "RETURN"; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly sizeName: string; readonly quantity: string; readonly dealPrice: string; readonly netAmount: string; }
export interface SalesPerformanceHallDetail { readonly period: PerformancePeriodResolved; readonly hallKey: string; readonly hallId: string | null; readonly hallName: string; readonly enabled: boolean; readonly summary: { readonly salesAmount: string; readonly salesQty: string; readonly returnQty: string; readonly returnAmount: string; readonly netSalesAmount: string; readonly netQty: string }; readonly byStyle: readonly SalesPerformanceStyleItem[]; readonly lines: readonly SalesPerformanceLineItem[]; readonly totalLines: number; readonly truncated: boolean; }
export interface WecomLastLog { readonly id: string; readonly triggerKind: "SCHEDULED" | "MANUAL" | "TEST"; readonly periodKind: PerformancePeriodMode; readonly periodKey: string; readonly status: "SENT" | "FAILED"; readonly errorMessage: string | null; readonly createdAt: string; }
export interface WecomPerformanceSettingsView { readonly webhookConfigured: boolean; readonly webhookMasked: string | null; readonly dailyEnabled: boolean; readonly weeklyEnabled: boolean; readonly monthlyEnabled: boolean; readonly pushTime: string; readonly updatedAt: string; readonly lastLog: WecomLastLog | null; }
export interface SaveWecomPerformanceSettingsInput { readonly webhookUrl?: string | null | undefined; readonly clearWebhook?: boolean | undefined; readonly dailyEnabled: boolean; readonly weeklyEnabled: boolean; readonly monthlyEnabled: boolean; readonly pushTime: string; }
export interface PushWecomPerformanceInput { readonly mode: PerformancePeriodMode; readonly date?: string | null | undefined; readonly triggerKind?: "MANUAL" | "TEST" | undefined; }
export interface PushWecomPerformanceResult { readonly ok: boolean; readonly period: PerformancePeriodResolved; readonly status: "SENT" | "FAILED"; readonly errorMessage: string | null; readonly sentAt: string; }
export interface SalesPerformanceStorePort {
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
export function validatePushTime(raw: unknown): string { const s = typeof raw === "string" ? raw.trim() : ""; requireDomain(PUSH_TIME_RE.test(s), "INVALID_PERFORMANCE_INPUT", "推送时间格式应为 HH:mm（如 22:00）"); return s; }
export const parsePushTimeMinutes = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number) as [number, number]; return h * 60 + m; };
export function findDueScheduledPeriods(now: Date, pushTime: string, flags: { readonly dailyEnabled: boolean; readonly weeklyEnabled: boolean; readonly monthlyEnabled: boolean }, windowMinutes = 120): readonly PerformancePeriodResolved[] {
  const [hh, mm] = pushTime.split(":").map(Number) as [number, number], due: PerformancePeriodResolved[] = [], nowMs = now.getTime(), windowMs = windowMinutes * 60_000, bjNow = new Date(nowMs + 8 * 3600 * 1000);
  for (const dayOffset of [-1, 0]) {
    const c = new Date(Date.UTC(bjNow.getUTCFullYear(), bjNow.getUTCMonth(), bjNow.getUTCDate() + dayOffset)), y = c.getUTCFullYear(), m = c.getUTCMonth(), d = c.getUTCDate();
    const elapsedMs = nowMs - (Date.UTC(y, m, d, hh, mm, 0, 0) - 8 * 3600 * 1000);
    if (elapsedMs < 0 || elapsedMs > windowMs) continue;
    const dateIso = `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (flags.dailyEnabled) due.push(resolvePerformancePeriod("DAY", dateIso, now));
    if (flags.weeklyEnabled && c.getUTCDay() === 0) due.push(resolvePerformancePeriod("WEEK", dateIso, now));
    if (flags.monthlyEnabled && d === new Date(Date.UTC(y, m + 1, 0)).getUTCDate()) due.push(resolvePerformancePeriod("MONTH", dateIso, now));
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
