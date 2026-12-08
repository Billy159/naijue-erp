import { DomainError, requireDomain } from "../../domain/src/errors.ts";
import { formatMinorMoney } from "../../domain/src/finance.ts";

export type PerformancePeriodMode = "DAY" | "WEEK" | "MONTH";

export interface PerformancePeriodResolved {
  readonly mode: PerformancePeriodMode;
  readonly anchorDate: string; // YYYY-MM-DD
  readonly dateFrom: string;   // YYYY-MM-DD
  readonly dateTo: string;     // YYYY-MM-DD
  readonly periodKey: string;  // DAY: YYYY-MM-DD, WEEK: YYYY-MM-DD..YYYY-MM-DD, MONTH: YYYY-MM
  readonly displayLabel: string;
}

export interface SalesPerformanceHallRow {
  readonly hallKey: string;     // hall UUID or "UNASSIGNED"
  readonly hallId: string | null;
  readonly hallName: string;
  readonly enabled: boolean;
  readonly salesAmount: string;
  readonly salesQty: number;
  readonly returnQty: number;
  readonly returnAmount: string;
  readonly netSalesAmount: string;
  readonly netQty: number;
}

export interface SalesPerformanceSummary {
  readonly salesAmount: string;
  readonly salesQty: number;
  readonly returnQty: number;
  readonly returnAmount: string;
  readonly netSalesAmount: string;
  readonly netQty: number;
  readonly hallCount: number;
  readonly zeroHallCount: number;
}

export interface SalesPerformanceReport {
  readonly period: PerformancePeriodResolved;
  readonly rows: readonly SalesPerformanceHallRow[];
  readonly summary: SalesPerformanceSummary;
}

export interface SalesPerformanceStyleItem {
  readonly styleKey: string;
  readonly productCode: string;
  readonly productName: string;
  readonly colorName: string;
  readonly sizeName: string;
  readonly salesQty: number;
  readonly returnQty: number;
  readonly netQty: number;
  readonly netAmount: string;
}

export interface SalesPerformanceLineItem {
  readonly lineId: string;
  readonly salesId: string;
  readonly documentNumber: string;
  readonly businessDate: string;
  readonly kind: "SALE" | "RETURN";
  readonly productCode: string;
  readonly productName: string;
  readonly colorName: string;
  readonly sizeName: string;
  readonly quantity: number;
  readonly dealPrice: string;
  readonly netAmount: string;
}

export interface SalesPerformanceHallDetail {
  readonly period: PerformancePeriodResolved;
  readonly hallKey: string;
  readonly hallId: string | null;
  readonly hallName: string;
  readonly enabled: boolean;
  readonly summary: {
    readonly salesAmount: string;
    readonly salesQty: number;
    readonly returnQty: number;
    readonly returnAmount: string;
    readonly netSalesAmount: string;
    readonly netQty: number;
  };
  readonly byStyle: readonly SalesPerformanceStyleItem[];
  readonly lines: readonly SalesPerformanceLineItem[];
  readonly totalLines: number;
  readonly truncated: boolean;
}

export interface WecomLastLog {
  readonly id: string;
  readonly triggerKind: "SCHEDULED" | "MANUAL" | "TEST";
  readonly periodKind: PerformancePeriodMode;
  readonly periodKey: string;
  readonly status: "SENT" | "FAILED";
  readonly errorMessage: string | null;
  readonly createdAt: string;
}

export interface WecomPerformanceSettingsView {
  readonly webhookConfigured: boolean;
  readonly webhookMasked: string | null;
  readonly dailyEnabled: boolean;
  readonly weeklyEnabled: boolean;
  readonly monthlyEnabled: boolean;
  readonly pushTime: string;
  readonly updatedAt: string;
  readonly lastLog: WecomLastLog | null;
}

export interface SaveWecomPerformanceSettingsInput {
  readonly webhookUrl?: string | null | undefined;
  readonly clearWebhook?: boolean | undefined;
  readonly dailyEnabled: boolean;
  readonly weeklyEnabled: boolean;
  readonly monthlyEnabled: boolean;
  readonly pushTime: string;
}

export interface PushWecomPerformanceInput {
  readonly mode: PerformancePeriodMode;
  readonly date?: string | null | undefined;
  readonly triggerKind?: "MANUAL" | "TEST" | undefined;
}

export interface PushWecomPerformanceResult {
  readonly ok: boolean;
  readonly period: PerformancePeriodResolved;
  readonly status: "SENT" | "FAILED";
  readonly errorMessage: string | null;
  readonly sentAt: string;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PUSH_TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const WECOM_WEBHOOK_PREFIX = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=";

export function beijingTodayIso(now: Date = new Date()): string {
  const bj = new Date(now.getTime() + 8 * 3600 * 1000);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, "0");
  const d = String(bj.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function beijingClock(now: Date = new Date()): {
  readonly dateIso: string;
  readonly hhmm: string;
  readonly minutesSinceMidnight: number;
  readonly dayOfWeek: number; // 0 = Sun, 1 = Mon .. 6 = Sat
  readonly isLastDayOfMonth: boolean;
} {
  const bj = new Date(now.getTime() + 8 * 3600 * 1000);
  const y = bj.getUTCFullYear();
  const m = bj.getUTCMonth();
  const d = bj.getUTCDate();
  const hh = bj.getUTCHours();
  const mm = bj.getUTCMinutes();
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return {
    dateIso: `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
    hhmm: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`,
    minutesSinceMidnight: hh * 60 + mm,
    dayOfWeek: bj.getUTCDay(),
    isLastDayOfMonth: d === lastDay,
  };
}

function parseIsoUtcDate(iso: string): Date {
  requireDomain(ISO_DATE_RE.test(iso), "INVALID_PERFORMANCE_INPUT", "日期格式应为 YYYY-MM-DD");
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  requireDomain(
    dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d,
    "INVALID_PERFORMANCE_INPUT",
    `无效日期：${iso}`,
  );
  return dt;
}

function formatUtcDate(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function parsePerformanceMode(raw: unknown): PerformancePeriodMode {
  if (raw === "DAY" || raw === "day") return "DAY";
  if (raw === "WEEK" || raw === "week") return "WEEK";
  if (raw === "MONTH" || raw === "month") return "MONTH";
  throw new DomainError("INVALID_PERFORMANCE_INPUT", "报告周期必须为 DAY、WEEK 或 MONTH");
}

export function resolvePerformancePeriod(
  mode: PerformancePeriodMode,
  rawDate?: string | null,
  now: Date = new Date(),
): PerformancePeriodResolved {
  const trimmed = typeof rawDate === "string" ? rawDate.trim() : "";
  const normalized = trimmed
    ? (mode === "MONTH" && /^\d{4}-\d{2}$/.test(trimmed) ? `${trimmed}-01` : trimmed)
    : beijingTodayIso(now);
  const dt = parseIsoUtcDate(normalized);

  if (mode === "DAY") {
    const iso = formatUtcDate(dt);
    return {
      mode,
      anchorDate: iso,
      dateFrom: iso,
      dateTo: iso,
      periodKey: iso,
      displayLabel: iso,
    };
  }

  if (mode === "WEEK") {
    // Monday to Sunday
    const dow = dt.getUTCDay(); // 0=Sun, 1=Mon..6=Sat
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    const mon = new Date(dt.getTime() + diffToMon * 86_400_000);
    const sun = new Date(mon.getTime() + 6 * 86_400_000);
    const dateFrom = formatUtcDate(mon);
    const dateTo = formatUtcDate(sun);
    return {
      mode,
      anchorDate: dateFrom,
      dateFrom,
      dateTo,
      periodKey: `${dateFrom}..${dateTo}`,
      displayLabel: `${dateFrom} ~ ${dateTo}`,
    };
  }

  const y = dt.getUTCFullYear();
  const m = dt.getUTCMonth();
  const first = new Date(Date.UTC(y, m, 1));
  const last = new Date(Date.UTC(y, m + 1, 0));
  const dateFrom = formatUtcDate(first);
  const dateTo = formatUtcDate(last);
  const ym = `${y}-${String(m + 1).padStart(2, "0")}`;
  return {
    mode,
    anchorDate: dateFrom,
    dateFrom,
    dateTo,
    periodKey: ym,
    displayLabel: `${y}年${String(m + 1).padStart(2, "0")}月`,
  };
}

export function validateWecomWebhookUrl(raw: string): string {
  const trimmed = raw.trim();
  requireDomain(
    trimmed.startsWith(WECOM_WEBHOOK_PREFIX) && trimmed.length > WECOM_WEBHOOK_PREFIX.length + 6 && trimmed.length <= 512,
    "INVALID_PERFORMANCE_INPUT",
    "企业微信群机器人地址必须以 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key= 开头",
  );
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new DomainError("INVALID_PERFORMANCE_INPUT", "企业微信群机器人地址格式无效");
  }
  const key = parsed.searchParams.get("key") ?? "";
  requireDomain(
    parsed.origin === "https://qyapi.weixin.qq.com"
      && parsed.pathname === "/cgi-bin/webhook/send"
      && /^[A-Za-z0-9_-]{8,128}$/.test(key),
    "INVALID_PERFORMANCE_INPUT",
    "企业微信群机器人 key 参数格式无效",
  );
  return `${WECOM_WEBHOOK_PREFIX}${key}`;
}

export function maskWecomWebhookUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const idx = url.indexOf("key=");
  if (idx === -1) return "已配置（已脱敏）";
  const key = url.slice(idx + 4);
  if (key.length <= 6) return `${WECOM_WEBHOOK_PREFIX}****`;
  return `${WECOM_WEBHOOK_PREFIX}****${key.slice(-4)}`;
}

export function validatePushTime(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  requireDomain(PUSH_TIME_RE.test(s), "INVALID_PERFORMANCE_INPUT", "推送时间格式应为 HH:mm（如 22:00）");
  return s;
}

export function parsePushTimeMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
}

export function findDueScheduledPeriods(
  now: Date,
  pushTime: string,
  flags: { readonly dailyEnabled: boolean; readonly weeklyEnabled: boolean; readonly monthlyEnabled: boolean },
  windowMinutes = 120,
): readonly PerformancePeriodResolved[] {
  const [hh, mm] = pushTime.split(":").map(Number) as [number, number];
  const due: PerformancePeriodResolved[] = [];
  const nowMs = now.getTime();
  const windowMs = windowMinutes * 60_000;

  // Check both today and yesterday in Beijing time (UTC+8) so cross-midnight catch-up (e.g. 23:30 -> 00:10) works.
  const bjNow = new Date(nowMs + 8 * 3600 * 1000);
  for (const dayOffset of [-1, 0]) {
    const candidateBj = new Date(Date.UTC(bjNow.getUTCFullYear(), bjNow.getUTCMonth(), bjNow.getUTCDate() + dayOffset));
    const y = candidateBj.getUTCFullYear();
    const m = candidateBj.getUTCMonth();
    const d = candidateBj.getUTCDate();
    const scheduledUtcMs = Date.UTC(y, m, d, hh, mm, 0, 0) - 8 * 3600 * 1000;
    const elapsedMs = nowMs - scheduledUtcMs;
    if (elapsedMs < 0 || elapsedMs > windowMs) continue;

    const dateIso = `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const dow = candidateBj.getUTCDay();
    const isLastDayOfMonth = d === new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

    if (flags.dailyEnabled) {
      due.push(resolvePerformancePeriod("DAY", dateIso, now));
    }
    if (flags.weeklyEnabled && dow === 0) {
      due.push(resolvePerformancePeriod("WEEK", dateIso, now));
    }
    if (flags.monthlyEnabled && isLastDayOfMonth) {
      due.push(resolvePerformancePeriod("MONTH", dateIso, now));
    }
  }
  return due;
}

export function formatExactMoney(value: string): string {
  const s = value.trim();
  if (!s) return "0.00";
  const neg = s.startsWith("-");
  const abs = neg || s.startsWith("+") ? s.slice(1) : s;
  const [intPart = "0", fracPart = ""] = abs.split(".");
  const normalizedInt = intPart.replace(/^0+(?=\d)/, "") || "0";
  const grouped = normalizedInt.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac2 = (fracPart + "00").slice(0, 2);
  return `${neg ? "-" : ""}${grouped}.${frac2}`;
}

function formatMoneyText(value: string): string {
  const formatted = formatExactMoney(value);
  return formatted.startsWith("-") ? `-¥${formatted.slice(1)}` : `¥${formatted}`;
}

export function buildWecomMarkdownMessage(
  report: SalesPerformanceReport,
  options?: { readonly appOrigin?: string | null | undefined; readonly cutoffNote?: string | null | undefined },
): string {
  const titleMap: Record<PerformancePeriodMode, string> = {
    DAY: "每日业绩报告",
    WEEK: "每周业绩报告",
    MONTH: "每月业绩报告",
  };
  const modeParam = report.period.mode.toLowerCase();
  const header = `**【${titleMap[report.period.mode]}】${report.period.displayLabel}**`;
  const totalBlock = [
    `> **全公司合计**：净销 **${formatMoneyText(report.summary.netSalesAmount)}**（${report.summary.netQty}件）`,
    `> 销 ${formatMoneyText(report.summary.salesAmount)}（${report.summary.salesQty}件）｜退 ${formatMoneyText(report.summary.returnAmount)}（${report.summary.returnQty}件）`,
  ].join("\n");

  const footerLines: string[] = [];
  if (options?.cutoffNote) {
    footerLines.push(`<font color="comment">${options.cutoffNote}</font>`);
  }
  if (options?.appOrigin) {
    const cleanOrigin = options.appOrigin.replace(/\/+$/, "");
    const link = `${cleanOrigin}/#sales-performance?mode=${modeParam}&date=${encodeURIComponent(report.period.anchorDate)}`;
    footerLines.push(`[点此打开系统查看各营业厅商品明细](${link})`);
  }
  const footer = footerLines.length ? `\n\n${footerLines.join("\n")}` : "";

  // Respect WeCom 4096 UTF-8 byte limit for markdown content
  const MAX_BYTES = 3900;
  const hallLines: string[] = [];
  let omitted = 0;
  for (const row of report.rows) {
    const tag = !row.enabled && row.hallId !== null ? "（已撤柜）" : "";
    const entry = `- **${row.hallName}${tag}**：净 **${formatMoneyText(row.netSalesAmount)}**（${row.netQty}件）\n  销 ${formatMoneyText(row.salesAmount)}（${row.salesQty}件）｜退 ${formatMoneyText(row.returnAmount)}（${row.returnQty}件）`;
    const candidate = `${header}\n${totalBlock}\n\n${[...hallLines, entry].join("\n")}${footer}`;
    if (Buffer.byteLength(candidate, "utf8") > MAX_BYTES) {
      omitted++;
      continue;
    }
    hallLines.push(entry);
  }
  if (omitted > 0) {
    hallLines.push(`> 其余 ${omitted} 个营业厅因长度限制省略，请点下方链接查看完整报表。`);
  }
  return `${header}\n${totalBlock}\n\n${hallLines.join("\n")}${footer}`;
}

export function formatMinorToMoney(minor: bigint): string {
  return formatMinorMoney(minor);
}
