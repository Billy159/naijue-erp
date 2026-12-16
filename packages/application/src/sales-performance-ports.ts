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
export interface WecomPerformanceSettingsView {
  readonly webhookConfigured: boolean; readonly webhookMasked: string | null;
  readonly wxpusherConfigured?: boolean | undefined; readonly wxpusherAppTokenConfigured?: boolean | undefined; readonly wxpusherAppTokenMasked?: string | null | undefined;
  readonly wxpusherTopicIds?: readonly number[] | undefined; readonly wxpusherUids?: readonly string[] | undefined;
  readonly dailyEnabled: boolean; readonly weeklyEnabled: boolean; readonly monthlyEnabled: boolean; readonly pushTime: string; readonly updatedAt: string; readonly lastLog: WecomLastLog | null;
}
export interface SaveWecomPerformanceSettingsInput {
  readonly webhookUrl?: string | null | undefined; readonly clearWebhook?: boolean | undefined;
  readonly wxpusherAppToken?: string | null | undefined; readonly clearWxpusher?: boolean | undefined;
  readonly wxpusherTopicIds?: readonly (number | string)[] | string | null | undefined;
  readonly wxpusherUids?: readonly string[] | string | null | undefined;
  readonly dailyEnabled: boolean; readonly weeklyEnabled: boolean; readonly monthlyEnabled: boolean; readonly pushTime: string;
}
export interface WxpusherPushTarget { readonly appToken: string; readonly topicIds: readonly number[]; readonly uids: readonly string[]; }
export interface WxpusherMessagePayload { readonly summary: string; readonly content: string; readonly contentType: 1 | 2 | 3; readonly url?: string | undefined; }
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
const WXPUSHER_TOKEN_RE = /^AT_[A-Za-z0-9_-]{8,128}$/, WXPUSHER_UID_RE = /^UID_[A-Za-z0-9_-]{8,128}$/;
export function validateWxpusherAppToken(raw: string): string {
  const trimmed = raw.trim();
  requireDomain(WXPUSHER_TOKEN_RE.test(trimmed), "INVALID_PERFORMANCE_INPUT", "WxPusher AppToken 格式无效，应以 AT_ 开头");
  return trimmed;
}
export function maskWxpusherAppToken(token: string | null | undefined): string | null {
  if (!token) return null; const t = token.trim();
  if (!t) return null;
  return t.length <= 8 ? "AT_****" : `AT_****${t.slice(-4)}`;
}
export function parseWxpusherTopicIds(raw: unknown): readonly number[] {
  if (raw === null || raw === undefined || raw === "") return [];
  const items = Array.isArray(raw) ? raw.map(v => String(v ?? "").trim()) : typeof raw === "string" ? raw.split(/[\s,，;；]+/).map(s => s.trim()) : null;
  requireDomain(items !== null, "INVALID_PERFORMANCE_INPUT", "WxPusher 主题 ID 格式无效");
  const seen = new Set<number>(), out: number[] = [];
  for (const item of items) {
    if (!item) continue;
    requireDomain(/^\d{1,12}$/.test(item), "INVALID_PERFORMANCE_INPUT", `无效的主题 ID：${item}（应为正整数）`);
    const num = Number(item);
    requireDomain(Number.isSafeInteger(num) && num > 0, "INVALID_PERFORMANCE_INPUT", `无效的主题 ID：${item}`);
    if (!seen.has(num)) { seen.add(num); out.push(num); }
  }
  requireDomain(out.length <= 5, "INVALID_PERFORMANCE_INPUT", "WxPusher 主题 ID 最多填写 5 个");
  return out;
}
export function parseWxpusherUids(raw: unknown): readonly string[] {
  if (raw === null || raw === undefined || raw === "") return [];
  const items = Array.isArray(raw) ? raw.map(v => String(v ?? "").trim()) : typeof raw === "string" ? raw.split(/[\s,，;；]+/).map(s => s.trim()) : null;
  requireDomain(items !== null, "INVALID_PERFORMANCE_INPUT", "WxPusher 接收人 UID 格式无效");
  const seen = new Set<string>(), out: string[] = [];
  for (const item of items) {
    if (!item) continue;
    requireDomain(WXPUSHER_UID_RE.test(item), "INVALID_PERFORMANCE_INPUT", `无效的接收人 UID：${item}（应以 UID_ 开头）`);
    if (!seen.has(item)) { seen.add(item); out.push(item); }
  }
  requireDomain(out.length <= 50, "INVALID_PERFORMANCE_INPUT", "WxPusher 接收人 UID 最多填写 50 个");
  return out;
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
const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const isZeroRow = (r: SalesPerformanceHallRow) => r.salesQty === "0" && r.returnQty === "0" && r.salesAmount === "0.00" && r.returnAmount === "0.00";
export function buildWxpusherPerformancePayload(report: SalesPerformanceReport, options?: { readonly appOrigin?: string | null | undefined; readonly cutoffNote?: string | null | undefined }): WxpusherMessagePayload {
  const titleMap: Record<PerformancePeriodMode, string> = { DAY: "每日业绩报告", WEEK: "每周业绩报告", MONTH: "每月业绩报告" };
  const shortMap: Record<PerformancePeriodMode, string> = { DAY: "每日业绩", WEEK: "每周业绩", MONTH: "每月业绩" };
  const activeCount = Math.max(0, report.summary.hallCount - report.summary.zeroHallCount);
  const rawSummary = `【${shortMap[report.period.mode]}】${report.period.displayLabel} 净销 ${formatMoneyText(report.summary.netSalesAmount)}（${report.summary.netQty}件，${activeCount}/${report.summary.hallCount}厅）`;
  const summary = rawSummary.length > 98 ? `${rawSummary.slice(0, 97)}…` : rawSummary;
  const appUrl = options?.appOrigin ? `${options.appOrigin.replace(/\/+$/, "")}/v2/#sales-performance?mode=${report.period.mode.toLowerCase()}&date=${encodeURIComponent(report.period.anchorDate)}` : undefined;
  const activeRows = report.rows.filter(r => !isZeroRow(r)), zeroRows = report.rows.filter(isZeroRow);
  const netNeg = report.summary.netSalesAmount.trim().startsWith("-"), retPos = report.summary.returnAmount.trim() !== "0.00" && !report.summary.returnAmount.trim().startsWith("-");
  const activeHtml = activeRows.length > 0
    ? activeRows.map((r, idx) => {
      const closed = !r.enabled && r.hallId !== null ? `<span style="color:#86909c;font-size:12px;">（已撤柜）</span>` : "";
      const rowNetNeg = r.netSalesAmount.trim().startsWith("-"), rowRetPos = r.returnAmount.trim() !== "0.00" && !r.returnAmount.trim().startsWith("-");
      return `<div style="padding:10px 0;border-bottom:1px solid #f2f3f5;"><div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;"><div style="font-size:14px;font-weight:600;color:#1d2129;">${idx + 1}. ${escHtml(r.hallName)}${closed}</div><div style="font-size:15px;font-weight:700;color:${rowNetNeg ? "#f53f3f" : "#1d2129"};white-space:nowrap;">${escHtml(formatMoneyText(r.netSalesAmount))}</div></div><div style="margin-top:4px;font-size:12px;color:#4e5969;display:flex;justify-content:space-between;gap:8px;"><span>销 ${escHtml(formatMoneyText(r.salesAmount))}（${escHtml(r.salesQty)}件）｜<span style="color:${rowRetPos ? "#f53f3f" : "#86909c"};">退 ${escHtml(formatMoneyText(r.returnAmount))}（${escHtml(r.returnQty)}件）</span></span><span style="color:#1d2129;font-weight:500;">净 ${escHtml(r.netQty)} 件</span></div></div>`;
    }).join("")
    : `<div style="padding:14px 0;color:#86909c;font-size:13px;text-align:center;">本期暂无开单营业厅</div>`;
  const zeroHtml = zeroRows.length > 0
    ? `<div style="margin-top:12px;padding:10px 12px;background:#f7f8fa;border-radius:6px;font-size:12px;color:#86909c;line-height:1.6;"><div style="font-weight:600;color:#4e5969;margin-bottom:4px;">本期无业绩门店（${zeroRows.length} 厅）</div><div>${zeroRows.map(r => escHtml(`${r.hallName}${!r.enabled && r.hallId !== null ? "（已撤柜）" : ""}`)).join("、")}</div></div>`
    : "";
  const footHtml = `<div style="margin-top:14px;padding-top:10px;border-top:1px solid #e5e6eb;font-size:12px;color:#86909c;line-height:1.6;">${options?.cutoffNote ? `<div>${escHtml(options.cutoffNote)}</div>` : ""}${appUrl ? `<div style="margin-top:6px;"><a href="${escHtml(appUrl)}" style="color:#165dff;text-decoration:none;font-weight:500;">点此打开系统查看各营业厅商品明细 ›</a></div>` : ""}</div>`;
  const content = `<div style="font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;color:#1d2129;max-width:560px;margin:0 auto;padding:4px 2px;"><div style="font-size:17px;font-weight:700;margin-bottom:10px;">【${titleMap[report.period.mode]}】${escHtml(report.period.displayLabel)}</div><div style="background:#f7f8fa;border:1px solid #e5e6eb;border-radius:8px;padding:12px 14px;margin-bottom:12px;"><div style="font-size:12px;color:#4e5969;">全公司净销售额</div><div style="font-size:24px;font-weight:700;margin:2px 0 6px;color:${netNeg ? "#f53f3f" : "#1d2129"};">${escHtml(formatMoneyText(report.summary.netSalesAmount))} <span style="font-size:13px;font-weight:500;color:#4e5969;">（净 ${escHtml(report.summary.netQty)} 件）</span></div><div style="font-size:12px;color:#4e5969;line-height:1.6;">销售额：<strong>${escHtml(formatMoneyText(report.summary.salesAmount))}</strong>（售 ${escHtml(report.summary.salesQty)} 件）<br/>退货额：<strong style="color:${retPos ? "#f53f3f" : "#86909c"};">${escHtml(formatMoneyText(report.summary.returnAmount))}</strong>（退 ${escHtml(report.summary.returnQty)} 件）<br/>开单门店：<strong>${activeCount} / ${report.summary.hallCount} 厅</strong></div></div><div style="font-size:13px;font-weight:600;color:#4e5969;margin-bottom:2px;">有业绩门店明细（${activeRows.length} 厅）</div>${activeHtml}${zeroHtml}${footHtml}</div>`;
  return { summary, content, contentType: 2, ...(appUrl ? { url: appUrl } : {}) };
}
export const formatMinorToMoney = (minor: bigint): string => formatMinorMoney(minor);
