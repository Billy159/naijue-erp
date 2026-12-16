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
  queryWecomPreview(actor: { readonly accountId: string; readonly hallId: string | null }, input: { readonly mode?: unknown; readonly date?: unknown }, signal?: AbortSignal): Promise<WecomPushPreviewView>;
  getWecomWebhookUrlForCardSigning(): Promise<string | null>;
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

export interface WecomHighReturnAlert { readonly hallName: string; readonly returnAmount: string; readonly returnQty: string; readonly returnRatePct: string | null; readonly shareOfTotalReturnPct: string | null; }
export interface WecomZeroStreakAlert { readonly hallName: string; readonly lastSaleDate: string; readonly zeroDays: number; }
export interface WecomDraftAlertHall { readonly hallName: string; readonly count: number; }
export interface WecomPushInsights { readonly mainSalesQty: string; readonly mainReturnQty: string; readonly mainNetQty: string; readonly socksSalesQty: string; readonly socksReturnQty: string; readonly socksNetQty: string; readonly socksNetAmount: string; readonly mainUnitAvgPrice: string | null; readonly socksOnlyHalls: readonly string[]; readonly previousNetSalesAmount: string | null; readonly periodDeltaPct: string | null; readonly mtdNetSalesAmount: string | null; readonly highReturnAlerts: readonly WecomHighReturnAlert[]; readonly zeroStreakAlerts: readonly WecomZeroStreakAlert[]; readonly draftTotalCount: number; readonly draftHalls: readonly WecomDraftAlertHall[]; }
export interface WecomCardBannerBar { readonly name: string; readonly netMinor: string; readonly netFormatted: string; readonly sharePct: number; readonly highReturn: boolean; }
export interface WecomCardBannerData { readonly mode: PerformancePeriodMode; readonly displayLabel: string; readonly netSalesAmount: string; readonly returnAmount: string; readonly returnRatePct: string | null; readonly activeHallCount: number; readonly totalHallCount: number; readonly mtdCompact: string | null; readonly deltaPct: string | null; readonly bars: readonly WecomCardBannerBar[]; }
export interface WecomTemplateCardMessage { readonly msgtype: 'template_card'; readonly template_card: { readonly card_type: 'news_notice' | 'text_notice'; readonly source: { readonly icon_url?: string; readonly desc: string; readonly desc_color: 2 | 3 }; readonly main_title: { readonly title: string; readonly desc: string }; readonly card_image?: { readonly url: string; readonly aspect_ratio: number }; readonly emphasis_content?: { readonly title: string; readonly desc: string }; readonly sub_title_text?: string; readonly vertical_content_list?: readonly { readonly title: string; readonly desc: string }[]; readonly horizontal_content_list: readonly { readonly keyname: string; readonly value: string }[]; readonly jump_list: readonly { readonly type: 1; readonly title: string; readonly url: string }[]; readonly card_action: { readonly type: 1; readonly url: string }; }; }
export type WecomWebhookMessage = WecomTemplateCardMessage | { readonly msgtype: 'markdown'; readonly markdown: { readonly content: string } };
export interface WecomPushPreviewView { readonly period: PerformancePeriodResolved; readonly cutoffNote: string; readonly insights: WecomPushInsights; readonly banner: WecomCardBannerData; readonly card: WecomTemplateCardMessage; readonly hasPublicImageOrigin: boolean; }
export function wecomMoneyMinor(value: string): bigint { const neg = value.startsWith('-'), [w = '0', f = ''] = value.replace(/^[+-]/, '').split('.'), m = BigInt(w) * 100n + BigInt((f + '00').slice(0, 2)); return neg ? -m : m; }
export function wecomPercent(numerator: bigint, denominator: bigint, signed = false): string | null { if (denominator <= 0n) return null; const abs = numerator < 0n ? -numerator : numerator, t = (abs * 1000n + denominator / 2n) / denominator; return `${numerator < 0n ? '-' : signed ? '+' : ''}${t / 10n}.${t % 10n}%`; }
export const isWecomActiveHall = (r: SalesPerformanceHallRow): boolean => [r.salesQty, r.returnQty, r.salesAmount, r.returnAmount].some(v => wecomMoneyMinor(v) !== 0n);
export function publicWecomOrigin(raw?: string | null): string | null { try { const u = new URL(raw ?? ''), h = u.hostname.toLowerCase(); return u.protocol === 'https:' && !u.username && !u.password && !u.port && h.includes('.') && !/[:\[\]]/.test(h) && !/^\d+(\.\d+){3}$/.test(h) && !/(^|\.)(localhost|local|internal|test|invalid|example)$/.test(h) ? u.origin : null; } catch { return null; } }
const clipCard = (value: string, limit: number): string => Array.from(value).length <= limit ? value : Array.from(value).slice(0, limit - 1).join('') + '…';
export function buildWecomBannerData(report: SalesPerformanceReport, insights: WecomPushInsights): WecomCardBannerData {
  const active = report.rows.filter(isWecomActiveHall), top6 = [...active].sort((a, b) => { const d = wecomMoneyMinor(b.netSalesAmount) - wecomMoneyMinor(a.netSalesAmount); return d > 0n ? 1 : d < 0n ? -1 : a.hallName.localeCompare(b.hallName, 'zh-CN'); }).slice(0, 6);
  const maxBar = top6.reduce((m, r) => { const v = wecomMoneyMinor(r.netSalesAmount); return v > m ? v : m; }, 0n), mtd = insights.mtdNetSalesAmount === null ? null : wecomMoneyMinor(insights.mtdNetSalesAmount);
  const compact = (v: bigint) => { const a = v < 0n ? -v : v; return a >= 1_000_000n ? `${v < 0n ? '-' : ''}${(a + 50_000n) / 100_000n / 10n}.${(a + 50_000n) / 100_000n % 10n}万` : formatExactMoney(formatMinorToMoney(v)); };
  return { mode: report.period.mode, displayLabel: report.period.displayLabel, netSalesAmount: report.summary.netSalesAmount, returnAmount: report.summary.returnAmount, returnRatePct: wecomPercent(wecomMoneyMinor(report.summary.returnAmount), wecomMoneyMinor(report.summary.salesAmount)), activeHallCount: active.length, totalHallCount: report.summary.hallCount, mtdCompact: mtd === null ? null : compact(mtd), deltaPct: insights.periodDeltaPct, bars: top6.map(r => { const minor = wecomMoneyMinor(r.netSalesAmount), rawPct = maxBar > 0n && minor > 0n ? Number((minor * 10000n / maxBar) > 10000n ? 10000n : minor * 10000n / maxBar) / 100 : 0; return { name: clipCard(r.hallName, 40), netMinor: minor.toString(), netFormatted: formatExactMoney(r.netSalesAmount), sharePct: minor > 0n ? Math.max(4, rawPct) : 0, highReturn: insights.highReturnAlerts.some(a => a.hallName === r.hallName) }; }) };
}
export interface WecomCardOptions { readonly appOrigin?: string | null; readonly cutoffNote: string; readonly cardImageUrl?: string; readonly brandIconUrl?: string; }
function wecomCardContent(report: SalesPerformanceReport, i: WecomPushInsights, o: WecomCardOptions) {
  const origin = (o.appOrigin ?? '').replace(/\/+$/, ''), url = `${origin}/v2/#sales-performance?mode=${report.period.mode.toLowerCase()}&date=${encodeURIComponent(report.period.anchorDate)}`, alert = i.highReturnAlerts.length > 0 || i.zeroStreakAlerts.length > 0 || i.draftTotalCount > 0;
  const brief = <T>(items: readonly T[], fmt: (v: T) => string) => items.slice(0, 2).map(fmt).join('、') + (items.length > 2 ? `等${items.length}厅` : '');
  const alerts = [i.highReturnAlerts.length ? `退货：${brief(i.highReturnAlerts, a => `${clipCard(a.hallName, 8)} ${formatMoneyText(a.returnAmount)}`)}` : '', i.zeroStreakAlerts.length ? `连挂：${brief(i.zeroStreakAlerts, a => `${clipCard(a.hallName, 8)} ${a.zeroDays}天`)}` : '', i.draftTotalCount ? `待审${i.draftTotalCount}单：${brief(i.draftHalls, a => `${clipCard(a.hallName, 8)} ${a.count}单`)}` : ''].filter(Boolean).join('；');
  const active = report.rows.filter(isWecomActiveHall), zero = report.rows.filter(r => !isWecomActiveHall(r)), socks = BigInt(i.socksSalesQty) !== 0n || BigInt(i.socksReturnQty) !== 0n ? ` · 袜子 ${i.socksNetQty} 双` : '';
  return {
    source: { ...(o.brandIconUrl ? { icon_url: o.brandIconUrl } : {}), desc: alert ? '杰威亚 · 含异常预警' : '杰威亚 · 经营战报', desc_color: alert ? 2 as const : 3 as const },
    main_title: { title: clipCard(`${report.period.displayLabel} 营业厅业绩${{ DAY: '日报', WEEK: '周报', MONTH: '月报' }[report.period.mode]}`, 36), desc: clipCard(`仅统计已审核 · 主装 ${i.mainNetQty} 件${i.mainUnitAvgPrice === null ? '' : ` · 均价 ¥${i.mainUnitAvgPrice}`}${socks}`, 128) },
    vertical_content_list: [{ title: alert ? '重点预警（退货 / 连挂 / 待审）' : '经营状态正常', desc: alert ? clipCard(alerts, 256) : '本期无大额退货、无连挂≥3天门店、无待审草稿。' }],
    horizontal_content_list: [
      { keyname: '净销对比', value: clipCard(`销 ${formatMoneyText(report.summary.salesAmount)}｜退 ${formatMoneyText(report.summary.returnAmount)}${i.periodDeltaPct ? `｜较上期 ${i.periodDeltaPct}` : ''}`, 128) },
      { keyname: '其余有单', value: clipCard((active.length > 6 ? `第7~${active.length}名共 ${active.length - 6} 厅` : active.length ? '已全部在上方占比图列出' : '本期暂无开单门店') + (i.socksOnlyHalls.length ? `（仅售袜子：${i.socksOnlyHalls.slice(0, 3).map(n => clipCard(n, 10)).join('、')}${i.socksOnlyHalls.length > 3 ? '等' : ''}）` : ''), 128) },
      { keyname: '本期挂零', value: clipCard(`${zero.length} 厅${zero.length ? `（${zero.slice(0, 3).map(r => clipCard(r.hallName, 10)).join('、')}${zero.length > 3 ? '等' : ''}）` : ''}`, 128) },
      { keyname: '统计截至', value: clipCard(o.cutoffNote, 128) },
    ],
    jump_list: [{ type: 1 as const, title: clipCard(`查看全部 ${report.summary.hallCount} 厅业绩明细`, 36), url }, ...(i.draftTotalCount ? [{ type: 1 as const, title: clipCard(`核对未审核销货单 (${i.draftTotalCount}单)`, 36), url: `${origin}/v2/#sales` }] : [])],
    card_action: { type: 1 as const, url },
  };
}
export const buildWecomNewsNoticeCard = (report: SalesPerformanceReport, insights: WecomPushInsights, options: WecomCardOptions & { readonly cardImageUrl: string }): WecomTemplateCardMessage => ({ msgtype: 'template_card', template_card: { card_type: 'news_notice', ...wecomCardContent(report, insights, options), card_image: { url: options.cardImageUrl, aspect_ratio: 1.39 } } });
export const buildWecomTextNoticeCard = (report: SalesPerformanceReport, insights: WecomPushInsights, options: WecomCardOptions): WecomTemplateCardMessage => { const { vertical_content_list, ...common } = wecomCardContent(report, insights, options); return { msgtype: 'template_card', template_card: { card_type: 'text_notice', ...common, emphasis_content: { title: clipCard(formatMoneyText(report.summary.netSalesAmount), 32), desc: '全公司净销售额' }, sub_title_text: `${vertical_content_list[0]!.title}\n${vertical_content_list[0]!.desc}` } }; };
