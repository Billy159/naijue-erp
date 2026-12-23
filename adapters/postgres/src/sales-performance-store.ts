import { createHash, randomUUID } from "node:crypto";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { hasAnyStaffRole, hasStaffRole } from "../../../packages/domain/src/roles.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import {
  beijingTodayIso, buildWecomPosterData, buildWecomSummaryCard, isWecomActiveHall, publicWecomOrigin, shiftMonthClamped, wecomPercent,
  type WecomHqSummary, type WecomPosterData, type WecomPosterStoreRow, type WecomPosterZeroHall, type WecomPushInsights, type WecomPushPreviewView, type WecomWebhookMessage, formatExactMoney, formatMinorToMoney, maskWecomWebhookUrl, parsePerformanceMode, resolvePerformancePeriod, validatePushDayMode, validatePushTime, validateWecomWebhookUrl,
  type PerformancePeriodMode, type PerformancePeriodResolved, type PushWecomPerformanceInput, type PushWecomPerformanceResult, type SalesPerformanceHallDetail,
  type SalesPerformanceHallRow, type SalesPerformanceLineItem, type SalesPerformanceReport, type SalesPerformanceStorePort, type SalesPerformanceStyleItem,
  type SaveWecomPerformanceSettingsInput, type WecomLastLog, type WecomPerformanceSettingsView, type WecomPushDayMode,
} from "../../../packages/application/src/sales-performance-ports.ts";
import { loadActiveAccountIdentitySnapshot } from "./account-identity.ts";
import { runReadCommittedTransaction, runRepeatableReadSnapshot, type PgPool, type PgQuery } from "./pg-transactions.ts";
import { isoDate, toMinor } from "./finance-query-reader.ts";
import type { MvccDomainCache } from "./mvcc-domain-cache.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, DETAIL_LINE_LIMIT = 1000;
interface PerformanceActor { readonly accountId: string; readonly role: "ADMIN" | "FINANCE" | "WAREHOUSE"; }

async function assertPerformanceActor(query: PgQuery, actor: ActorContext, adminOnly = false, lockIdentity = false): Promise<PerformanceActor> {
  const forbiddenMessage = adminOnly ? "仅管理员可修改企业微信推送设置或发送推送" : "当前账号无权查看业绩报告";
  const loaded = await loadActiveAccountIdentitySnapshot(query, actor.accountId, {
    tag: "sales_performance:identity",
    requireStaffId: false,
    lockAccountStaff: lockIdentity,
    forbiddenMessage,
  });
  const subject = { role: loaded.primaryRole, roles: loaded.roles };
  const allowed = adminOnly ? hasStaffRole(subject, "ADMIN") : hasAnyStaffRole(subject, "ADMIN", "FINANCE", "WAREHOUSE");
  if (!allowed) throw new DomainError("FORBIDDEN", forbiddenMessage);
  return { accountId: loaded.accountId, role: loaded.primaryRole as PerformanceActor["role"] };
}
export type WecomWebhookPayload = string | WecomWebhookMessage | readonly WecomWebhookMessage[];
export type WecomWebhookSender = (webhookUrl: string, payload: WecomWebhookPayload) => Promise<{ ok: boolean; errorMessage: string | null }>;
async function sendOneWecomMessage(webhookUrl: string, msg: WecomWebhookMessage): Promise<{ ok: boolean; errorMessage: string | null }> {
  try {
    const res = await fetch(webhookUrl, { method: "POST", headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(msg), signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return { ok: false, errorMessage: `企业微信接口返回 HTTP ${res.status}` };
    const body = (await res.json().catch(() => null)) as { errcode?: unknown; errmsg?: unknown } | null;
    return body && body.errcode === 0 ? { ok: true, errorMessage: null } : { ok: false, errorMessage: `企业微信返回错误 (${body?.errcode ?? "unknown"}): ${typeof body?.errmsg === "string" ? body.errmsg : "未知错误"}` };
  } catch (err) { return { ok: false, errorMessage: `发送失败：${(err instanceof Error ? err.message : "网络请求失败").slice(0, 180)}` }; }
}
export async function defaultWecomWebhookSender(webhookUrl: string, payload: WecomWebhookPayload): Promise<{ ok: boolean; errorMessage: string | null }> {
  const list: readonly WecomWebhookMessage[] = typeof payload === "string" ? [{ msgtype: "markdown", markdown: { content: payload } }] : Array.isArray(payload) ? payload : [payload as WecomWebhookMessage];
  for (const msg of list) { const res = await sendOneWecomMessage(webhookUrl, msg); if (!res.ok) return res; }
  return { ok: true, errorMessage: null };
}
export interface SalesPerformanceStoreOptions { readonly posterRenderer?: ((data: WecomPosterData) => Promise<Buffer>) | undefined; readonly appOrigin?: string | null | undefined; readonly sender?: WecomWebhookSender | undefined; readonly now?: (() => Date) | undefined; readonly mvccCache?: MvccDomainCache | undefined; }
export interface WecomRawConfig { readonly webhookUrl: string | null; readonly dailyEnabled: boolean; readonly weeklyEnabled: boolean; readonly monthlyEnabled: boolean; readonly pushTime: string; readonly pushDayMode: WecomPushDayMode; readonly updatedAt: string; }

export class PostgresSalesPerformanceStore implements SalesPerformanceStorePort {
  readonly #posterRenderer: SalesPerformanceStoreOptions["posterRenderer"];
  readonly #pool: PgPool; readonly #appOrigin: string | null; readonly #sender: WecomWebhookSender; readonly #now: () => Date; readonly #mvccCache: MvccDomainCache | undefined;
  readonly #pendingLogFinalizations = new Map<string, { readonly status: "SENT" | "FAILED"; readonly errorMessage: string | null }>();
  #staleSendingCleaned = false; #sendingWritesInFlight = 0; #sendingEpoch = 0;
  constructor(pool: PgPool, options?: SalesPerformanceStoreOptions) { this.#posterRenderer = options?.posterRenderer; this.#pool = pool; this.#appOrigin = options?.appOrigin ?? null; this.#sender = options?.sender ?? defaultWecomWebhookSender; this.#now = options?.now ?? (() => new Date()); this.#mvccCache = options?.mvccCache; }
  async #flushPendingLogFinalizations(): Promise<void> {
    for (const [id, entry] of this.#pendingLogFinalizations.entries()) {
      try {
        const updated = await runReadCommittedTransaction(this.#pool, async query => {
          const res = await query(`UPDATE naijue_erp.sales_performance_wecom_log SET status = $2, error_message = $3 WHERE id = $1::uuid`, [id, entry.status, entry.errorMessage]);
          return (res.rowCount ?? 0) > 0;
        });
        if (!updated) return;
        this.#pendingLogFinalizations.delete(id);
      } catch { return; }
    }
    if (this.#staleSendingCleaned || this.#sendingWritesInFlight > 0) return;
    const epochBefore = this.#sendingEpoch;
    const hasRemainingSending = await runReadCommittedTransaction(this.#pool, async query => {
      const readyRes = await query(`SELECT naijue_erp.standard_business_ready() AS ready`);
      if (readyRes.rows[0]?.ready !== true) return true;
      const check = await query(`SELECT EXISTS (SELECT 1 FROM naijue_erp.sales_performance_wecom_log WHERE status = 'SENDING') AS has_sending`);
      if (!check.rows[0]?.has_sending) return false;
      await query(`UPDATE naijue_erp.sales_performance_wecom_log SET status = 'FAILED', error_message = '服务在推送期间异常重启，为防重复发送已停止自动重发，请核对企微群后按需手动补发' WHERE status = 'SENDING' AND created_at < now() - interval '2 minutes'`);
      const remain = await query(`SELECT EXISTS (SELECT 1 FROM naijue_erp.sales_performance_wecom_log WHERE status = 'SENDING') AS has_sending`);
      return Boolean(remain.rows[0]?.has_sending);
    }).catch(() => true);
    if (!hasRemainingSending && this.#sendingWritesInFlight === 0 && this.#sendingEpoch === epochBefore) {
      this.#staleSendingCleaned = true;
    }
  }
  async #finalizeWecomLog(id: string, status: "SENT" | "FAILED", errorMessage: string | null): Promise<void> {
    const delays = [0, 150, 400];
    for (const delay of delays) {
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
      try {
        const updated = await runReadCommittedTransaction(this.#pool, async query => {
          const res = await query(`UPDATE naijue_erp.sales_performance_wecom_log SET status = $2, error_message = $3 WHERE id = $1::uuid`, [id, status, errorMessage]);
          return (res.rowCount ?? 0) > 0;
        });
        if (updated) {
          this.#pendingLogFinalizations.delete(id);
          return;
        }
      } catch { /* retry */ }
    }
    this.#pendingLogFinalizations.set(id, { status, errorMessage });
  }
  #snapshot<T>(signal: AbortSignal | undefined, work: (query: PgQuery) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.#pool, { assertActive: () => { if (signal?.aborted) throw new DomainError("PERFORMANCE_READ_ABORTED", "业绩查询已取消"); } }, work);
  }
  #beijingHhmm(date: Date): string {
    const bj = new Date(date.getTime() + 8 * 3600 * 1000);
    return `${String(bj.getUTCHours()).padStart(2, "0")}:${String(bj.getUTCMinutes()).padStart(2, "0")}`;
  }
  async #assertBusinessReadyAndSnapshotAt(query: PgQuery): Promise<Date> {
    const res = await query(`/* sales_performance:ready */ SELECT naijue_erp.standard_business_ready() AS ready, transaction_timestamp() AS snapshot_at`);
    if (res.rows[0]?.ready !== true) throw new DomainError("PERFORMANCE_UNAVAILABLE", "业务数据尚未就绪，暂不可查询业绩报告");
    const raw = res.rows[0]?.snapshot_at;
    if (raw instanceof Date && Number.isFinite(raw.getTime())) return raw;
    if (typeof raw === "string") { const parsed = new Date(raw); if (Number.isFinite(parsed.getTime())) return parsed; }
    return this.#now();
  }
  async queryReport(actor: ActorContext, input: { readonly mode?: unknown; readonly date?: unknown }, signal?: AbortSignal): Promise<SalesPerformanceReport> {
    const period = resolvePerformancePeriod(parsePerformanceMode(input.mode ?? "DAY"), typeof input.date === "string" ? input.date : null, this.#now());
    return this.#snapshot(signal, async query => {
      const snapshotAt = await this.#assertBusinessReadyAndSnapshotAt(query);
      await assertPerformanceActor(query, actor, false);
      const { report } = await this.#computeReportWithSnapshot(query, period, signal, true);
      const insights = await this.#computeWecomPushInsights(query, period, report, snapshotAt);
      const cutoffNote = `截至 ${this.#beijingHhmm(snapshotAt)}`;
      return { ...report, cutoffNote, insights, poster: buildWecomPosterData(report, insights, cutoffNote) };
    });
  }
  async queryReportSystem(period: PerformancePeriodResolved): Promise<SalesPerformanceReport> { return (await this.#queryReportSystemWithSnapshot(period)).report; }
  async #queryReportSystemWithSnapshot(period: PerformancePeriodResolved): Promise<{ readonly report: SalesPerformanceReport; readonly snapshotAt: Date }> { return this.#snapshot(undefined, query => this.#computeReportWithSnapshot(query, period)); }
  async #computeReportWithSnapshot(query: PgQuery, period: PerformancePeriodResolved, signal?: AbortSignal, readyChecked = false): Promise<{ readonly report: SalesPerformanceReport; readonly snapshotAt: Date }> {
    if (signal?.aborted) throw new DomainError("PERFORMANCE_READ_ABORTED", "业绩查询已取消");
    const snapshotAt = readyChecked ? this.#now() : await this.#assertBusinessReadyAndSnapshotAt(query);
    const computeReport = async (usePerfSummary: boolean): Promise<SalesPerformanceReport> => {
      const hallsRes = await query(`SELECT id, name, enabled FROM naijue_erp.hall ORDER BY enabled DESC, name COLLATE "C"`);
      const linesRes = usePerfSummary
        ? await query(`SELECT hall_id, COALESCE(SUM(sales_qty), 0)::text AS sales_qty, COALESCE(SUM(sales_amount), 0)::text AS sales_amount, COALESCE(SUM(return_qty), 0)::text AS return_qty, COALESCE(SUM(return_amount), 0)::text AS return_amount FROM naijue_erp.hall_daily_performance_summary WHERE business_date >= $1::date AND business_date <= $2::date GROUP BY hall_id`, [period.dateFrom, period.dateTo])
        : await query(`WITH line_rows AS (SELECT h.id, h.hall_id, h.business_type, h.net_due, sl.quantity, sl.is_gift, (sl.line_amount - COALESCE(sl.allocated_discount, 0)) AS line_net FROM naijue_erp.sales_header h LEFT JOIN naijue_erp.sales_line sl ON sl.sales_id = h.id AND sl.is_current = true WHERE h.status = 'APPROVED' AND h.business_date >= $1::date AND h.business_date <= $2::date), per_doc AS (SELECT id, hall_id, business_type, net_due, COALESCE(SUM(CASE WHEN is_gift IS NOT TRUE AND quantity > 0 THEN quantity::numeric ELSE 0 END), 0) AS doc_sales_qty, COALESCE(SUM(CASE WHEN quantity > 0 OR (quantity = 0 AND line_net >= 0) THEN line_net ELSE 0 END), 0) AS doc_sales_amt, COALESCE(SUM(CASE WHEN is_gift IS NOT TRUE AND quantity < 0 THEN ABS(quantity::numeric) ELSE 0 END), 0) AS doc_return_qty, COALESCE(SUM(CASE WHEN quantity < 0 OR (quantity = 0 AND line_net < 0) THEN -line_net ELSE 0 END), 0) AS doc_return_amt FROM line_rows GROUP BY id, hall_id, business_type, net_due), adjusted AS (SELECT hall_id, doc_sales_qty, doc_return_qty, CASE WHEN business_type = 'RETURN' THEN doc_sales_amt ELSE doc_sales_amt + (net_due - (doc_sales_amt - doc_return_amt)) END AS adj_sales_amt, CASE WHEN business_type = 'RETURN' THEN doc_return_amt - (net_due - (doc_sales_amt - doc_return_amt)) ELSE doc_return_amt END AS adj_return_amt FROM per_doc) SELECT hall_id, COALESCE(SUM(doc_sales_qty), 0)::text AS sales_qty, COALESCE(SUM(adj_sales_amt), 0)::text AS sales_amount, COALESCE(SUM(doc_return_qty), 0)::text AS return_qty, COALESCE(SUM(adj_return_amt), 0)::text AS return_amount FROM adjusted GROUP BY hall_id`, [period.dateFrom, period.dateTo]);
    const lineMap = new Map<string, { salesQty: bigint; salesMinor: bigint; returnQty: bigint; returnMinor: bigint }>();
    const toBigInt = (v: unknown): bigint => { const s = String(v ?? "0").trim(); return s ? BigInt(s) : 0n; };
    for (const r of linesRes.rows) lineMap.set(r.hall_id ? String(r.hall_id) : "UNASSIGNED", { salesQty: toBigInt(r.sales_qty), salesMinor: toMinor(r.sales_amount), returnQty: toBigInt(r.return_qty), returnMinor: toMinor(r.return_amount) });
    const rows: SalesPerformanceHallRow[] = [], seenKeys = new Set<string>();
    const buildRow = (hallKey: string, hallId: string | null, hallName: string, enabled: boolean): SalesPerformanceHallRow | null => {
      const stats = lineMap.get(hallKey), hasActivity = Boolean(stats && (stats.salesQty !== 0n || stats.returnQty !== 0n || stats.salesMinor !== 0n || stats.returnMinor !== 0n));
      if (!enabled && !hasActivity) return null;
      const salesMinor = stats?.salesMinor ?? 0n, returnMinor = stats?.returnMinor ?? 0n, salesQty = stats?.salesQty ?? 0n, returnQty = stats?.returnQty ?? 0n;
      return { hallKey, hallId, hallName, enabled, salesAmount: formatMinorToMoney(salesMinor), salesQty: salesQty.toString(), returnQty: returnQty.toString(), returnAmount: formatMinorToMoney(returnMinor), netSalesAmount: formatMinorToMoney(salesMinor - returnMinor), netQty: (salesQty - returnQty).toString() };
    };
    for (const h of hallsRes.rows) { const id = String(h.id); seenKeys.add(id); const row = buildRow(id, id, String(h.name), Boolean(h.enabled)); if (row) rows.push(row); }
    if (lineMap.has("UNASSIGNED")) { const row = buildRow("UNASSIGNED", null, "未指定营业厅", false); if (row) rows.push(row); }
    for (const key of lineMap.keys()) { if (key !== "UNASSIGNED" && !seenKeys.has(key)) { const row = buildRow(key, key, "历史营业厅", false); if (row) rows.push(row); } }
    rows.sort((a, b) => {
      const aAct = BigInt(a.salesQty) !== 0n || BigInt(a.returnQty) !== 0n || toMinor(a.salesAmount) !== 0n || toMinor(a.returnAmount) !== 0n, bAct = BigInt(b.salesQty) !== 0n || BigInt(b.returnQty) !== 0n || toMinor(b.salesAmount) !== 0n || toMinor(b.returnAmount) !== 0n;
      if (aAct !== bAct) return aAct ? -1 : 1;
      const netDiff = toMinor(b.netSalesAmount) - toMinor(a.netSalesAmount); if (netDiff !== 0n) return netDiff > 0n ? 1 : -1;
      const salesDiff = toMinor(b.salesAmount) - toMinor(a.salesAmount); return salesDiff !== 0n ? (salesDiff > 0n ? 1 : -1) : a.hallName.localeCompare(b.hallName, "zh-CN");
    });
    let totalSalesMinor = 0n, totalReturnMinor = 0n, totalSalesQty = 0n, totalReturnQty = 0n, zeroHallCount = 0;
    for (const r of rows) { const sM = toMinor(r.salesAmount), rM = toMinor(r.returnAmount), sQ = BigInt(r.salesQty), rQ = BigInt(r.returnQty); totalSalesMinor += sM; totalReturnMinor += rM; totalSalesQty += sQ; totalReturnQty += rQ; if (sQ === 0n && rQ === 0n && sM === 0n && rM === 0n) zeroHallCount++; }
    return { period, rows, summary: { salesAmount: formatMinorToMoney(totalSalesMinor), salesQty: totalSalesQty.toString(), returnQty: totalReturnQty.toString(), returnAmount: formatMinorToMoney(totalReturnMinor), netSalesAmount: formatMinorToMoney(totalSalesMinor - totalReturnMinor), netQty: (totalSalesQty - totalReturnQty).toString(), hallCount: rows.length, zeroHallCount } };
    };
    const report = this.#mvccCache
      ? await this.#mvccCache.getOrCompute(query, ["CATALOG", "SALES"], "perf:report", `${period.mode}:${period.dateFrom}:${period.dateTo}`, p => computeReport(Boolean(p?.hasPerfSummary)))
      : await computeReport(false);
    return { report, snapshotAt };
  }
  async #computeWecomPushInsights(query: PgQuery, period: PerformancePeriodResolved, report: SalesPerformanceReport, snapshotAt: Date): Promise<WecomPushInsights> {
    const usePerfSummary = (await query(`/* sales_performance:wecom_summary_check */ SELECT to_regclass('naijue_erp.hall_daily_performance_summary') IS NOT NULL AS ready`)).rows[0]?.ready === true;
    const todayIso = beijingTodayIso(snapshotAt), effectiveAsOf = period.dateTo <= todayIso ? period.dateTo : todayIso;
    const hallMetaRows = (await query(`/* sales_performance:wecom_halls */ SELECT h.id::text AS id, h.name, h.enabled, COALESCE(w.name LIKE '%总仓%' OR h.name LIKE '%总仓%' OR h.name LIKE '%多立方%', false) AS is_hq FROM naijue_erp.hall h LEFT JOIN naijue_erp.warehouse w ON w.id = h.default_sales_warehouse_id`)).rows;
    const hqIds = new Set<string>(), enabledRetailIds = new Set<string>();
    for (const h of hallMetaRows) { const id = String(h.id), isHq = h.is_hq === true; if (isHq) hqIds.add(id); else if (h.enabled === true) enabledRetailIds.add(id); }
    const isHqRow = (r: SalesPerformanceHallRow) => (r.hallId !== null && hqIds.has(r.hallId)) || r.hallName.includes('总仓') || r.hallName.includes('多立方');
    const split = await query(`/* sales_performance:wecom_split */ SELECT h.hall_id, COALESCE(ha.name, '未指定营业厅') AS hall_name, COALESCE(pc.name = '袜子' OR p.name LIKE '%袜%' OR sl.product_name_snapshot LIKE '%袜%', false) AS socks, SUM(CASE WHEN sl.quantity > 0 THEN sl.quantity::numeric ELSE 0 END)::text AS sales_qty, SUM(CASE WHEN sl.quantity < 0 THEN -sl.quantity::numeric ELSE 0 END)::text AS return_qty, SUM(sl.line_amount - COALESCE(sl.allocated_discount, 0))::text AS net_amount FROM naijue_erp.sales_header h JOIN naijue_erp.sales_line sl ON sl.sales_id = h.id LEFT JOIN naijue_erp.hall ha ON ha.id = h.hall_id LEFT JOIN naijue_erp.sku sk ON sk.id = sl.sku_id LEFT JOIN naijue_erp.product p ON p.id = sk.product_id LEFT JOIN naijue_erp.product_category pc ON pc.id = p.category_id WHERE h.status = 'APPROVED' AND sl.is_current = true AND sl.is_gift IS NOT TRUE AND h.business_date BETWEEN $1::date AND $2::date GROUP BY h.hall_id, ha.name, COALESCE(pc.name = '袜子' OR p.name LIKE '%袜%' OR sl.product_name_snapshot LIKE '%袜%', false)`, [period.dateFrom, period.dateTo]);
    let mainSales = 0n, mainReturns = 0n, socksSales = 0n, socksReturns = 0n, socksMinor = 0n;
    const sockHalls = new Map<string, { name: string; main: bigint; socks: bigint }>();
    for (const r of split.rows) { const sales = BigInt(String(r.sales_qty ?? 0)), returns = BigInt(String(r.return_qty ?? 0)), key = String(r.hall_id ?? 'UNASSIGNED'), h = sockHalls.get(key) ?? { name: String(r.hall_name), main: 0n, socks: 0n }; if (r.socks === true) { socksSales += sales; socksReturns += returns; socksMinor += toMinor(r.net_amount); h.socks += sales + returns; } else { mainSales += sales; mainReturns += returns; h.main += sales + returns; } sockHalls.set(key, h); }
    const netMapFor = async (from: string, to: string): Promise<Map<string, bigint>> => { const out = new Map<string, bigint>(); for (const r of (await query(usePerfSummary ? `/* sales_performance:wecom_net_map */ SELECT COALESCE(hall_id::text, 'UNASSIGNED') AS k, COALESCE(SUM(sales_amount - return_amount), 0)::text AS net FROM naijue_erp.hall_daily_performance_summary WHERE business_date BETWEEN $1::date AND $2::date GROUP BY hall_id` : `/* sales_performance:wecom_net_map */ SELECT COALESCE(hall_id::text, 'UNASSIGNED') AS k, COALESCE(SUM(net_due), 0)::text AS net FROM naijue_erp.sales_header WHERE status = 'APPROVED' AND business_date BETWEEN $1::date AND $2::date GROUP BY hall_id`, [from, to])).rows) out.set(String(r.k), toMinor(r.net ?? '0')); return out; };
    const sumMap = (m: Map<string, bigint>) => { let s = 0n; for (const v of m.values()) s += v; return s; }, prevDt = new Date(`${period.dateFrom}T00:00:00Z`); prevDt.setUTCDate(prevDt.getUTCDate() - 1);
    const prevPeriod = resolvePerformancePeriod(period.mode, prevDt.toISOString().slice(0, 10)), prevPeriodNet = sumMap(await netMapFor(prevPeriod.dateFrom, prevPeriod.dateTo));
    const curMtdFrom = `${effectiveAsOf.slice(0, 7)}-01`, prevMtdTo = shiftMonthClamped(effectiveAsOf, -1), prevMtdFrom = `${prevMtdTo.slice(0, 7)}-01`, yoyMtdTo = shiftMonthClamped(effectiveAsOf, -12), yoyMtdFrom = `${yoyMtdTo.slice(0, 7)}-01`;
    const curMtdMap = await netMapFor(curMtdFrom, effectiveAsOf), prevMtdMap = await netMapFor(prevMtdFrom, prevMtdTo), yoyMtdMap = await netMapFor(yoyMtdFrom, yoyMtdTo);
    const curMtdTotal = sumMap(curMtdMap), prevMtdTotal = sumMap(prevMtdMap), yoyMtdTotal = sumMap(yoyMtdMap);
    const rankRetail = (m: Map<string, bigint>) => { const rnk = new Map<string, number>(); [...m.entries()].filter(([k, v]) => v > 0n && !hqIds.has(k) && (enabledRetailIds.size === 0 || enabledRetailIds.has(k))).sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : a[0].localeCompare(b[0]))).forEach(([k], idx) => rnk.set(k, idx + 1)); return rnk; };
    const curRank = rankRetail(curMtdMap), prevRank = rankRetail(prevMtdMap);
    const lastSaleRows = (await query(`/* sales_performance:wecom_streak */ WITH positive_days AS (${usePerfSummary ? `SELECT hall_id, business_date FROM naijue_erp.hall_daily_performance_summary WHERE (sales_qty > 0 OR sales_amount > 0) AND business_date <= $1::date` : `SELECT h.hall_id, h.business_date FROM naijue_erp.sales_header h LEFT JOIN naijue_erp.sales_line sl ON sl.sales_id = h.id AND sl.is_current = true WHERE h.status = 'APPROVED' AND h.business_date <= $1::date GROUP BY h.id HAVING COALESCE(SUM(CASE WHEN sl.is_gift IS NOT TRUE AND sl.quantity > 0 THEN sl.quantity::numeric ELSE 0 END), 0) > 0 OR (CASE WHEN h.business_type = 'RETURN' THEN COALESCE(SUM(CASE WHEN sl.quantity > 0 OR (sl.quantity = 0 AND sl.line_amount - COALESCE(sl.allocated_discount, 0) >= 0) THEN sl.line_amount - COALESCE(sl.allocated_discount, 0) ELSE 0 END), 0) ELSE h.net_due + COALESCE(SUM(CASE WHEN sl.quantity < 0 OR (sl.quantity = 0 AND sl.line_amount - COALESCE(sl.allocated_discount, 0) < 0) THEN -(sl.line_amount - COALESCE(sl.allocated_discount, 0)) ELSE 0 END), 0) END) > 0`}) SELECT ha.id::text AS id, ha.name AS hall_name, MAX(p.business_date)::text AS last_sale_date, ($1::date - MAX(p.business_date))::int AS zero_days FROM naijue_erp.hall ha LEFT JOIN positive_days p ON p.hall_id = ha.id WHERE ha.enabled = true GROUP BY ha.id, ha.name`, [effectiveAsOf])).rows;
    const zeroDaysById = new Map<string, { lastSaleDate: string | null; zeroDays: number | null }>();
    for (const r of lastSaleRows) zeroDaysById.set(String(r.id), { lastSaleDate: r.last_sale_date ? isoDate(r.last_sale_date) : null, zeroDays: r.zero_days === null || r.zero_days === undefined ? null : Number(r.zero_days) });
    const totalReturns = toMinor(report.summary.returnAmount), totalNet = toMinor(report.summary.netSalesAmount);
    const highReturnAlerts = report.rows.filter(r => { const ret = toMinor(r.returnAmount), sales = toMinor(r.salesAmount); return ret >= 200_000n || (sales > 0n && ret >= 50_000n && ret * 100n >= sales * 30n); }).sort((a, b) => { const d = toMinor(b.returnAmount) - toMinor(a.returnAmount); return d > 0n ? 1 : d < 0n ? -1 : a.hallName.localeCompare(b.hallName); }).map(r => ({ hallKey: r.hallKey, hallName: r.hallName, isHq: isHqRow(r), returnAmount: r.returnAmount, returnQty: r.returnQty, returnRatePct: wecomPercent(toMinor(r.returnAmount), toMinor(r.salesAmount)), shareOfTotalReturnPct: wecomPercent(toMinor(r.returnAmount), totalReturns) }));
    const retailAll = report.rows.filter(r => r.enabled && !isHqRow(r)), hqRows = report.rows.filter(r => isHqRow(r) && isWecomActiveHall(r));
    let hqSummary: WecomHqSummary | null = null;
    if (hqRows.length > 0) { let hs = 0n, hr = 0n, hn = 0n, hq = 0n; for (const r of hqRows) { hs += toMinor(r.salesAmount); hr += toMinor(r.returnAmount); hn += toMinor(r.netSalesAmount); hq += BigInt(r.netQty); } hqSummary = { hallName: hqRows.map(r => r.hallName).join(' / '), halls: hqRows.map(r => ({ hallKey: r.hallKey, hallName: r.hallName })), salesAmount: formatMinorToMoney(hs), returnAmount: formatMinorToMoney(hr), netSalesAmount: formatMinorToMoney(hn), netQty: String(hq) }; }
    const retailActiveSrc = retailAll.filter(isWecomActiveHall).sort((a, b) => { const d = toMinor(b.netSalesAmount) - toMinor(a.netSalesAmount); return d > 0n ? 1 : d < 0n ? -1 : a.hallName.localeCompare(b.hallName, 'zh-CN'); }), maxRetailNet = retailActiveSrc.reduce((m, r) => { const v = toMinor(r.netSalesAmount); return v > m ? v : m; }, 0n);
    const retailActiveRows: WecomPosterStoreRow[] = retailActiveSrc.map(r => { const k = r.hallId ?? r.hallKey, netM = toMinor(r.netSalesAmount), curM = curMtdMap.get(k) ?? 0n, prevM = prevMtdMap.get(k) ?? 0n, yoyM = yoyMtdMap.get(k) ?? 0n, cr = curRank.get(k) ?? null, pr = prevRank.get(k) ?? null, rawPct = maxRetailNet > 0n && netM > 0n ? Number((netM * 10000n / maxRetailNet) > 10000n ? 10000n : netM * 10000n / maxRetailNet) / 100 : 0; return { hallKey: r.hallKey, hallName: r.hallName, netSalesAmount: r.netSalesAmount, netFormatted: formatExactMoney(r.netSalesAmount), netQty: r.netQty, returnAmount: r.returnAmount, highReturn: highReturnAlerts.some(a => a.hallKey === r.hallKey), sharePct: netM > 0n ? Math.max(5, rawPct) : 0, mtdRank: cr, mtdRankDelta: cr !== null && pr !== null ? pr - cr : null, mtdIsNew: cr !== null && pr === null, momPct: prevM > 0n ? wecomPercent(curM - prevM, prevM, true, 0) : null, yoyPct: yoyM > 0n ? wecomPercent(curM - yoyM, yoyM, true, 0) : null }; });
    const retailZeroHalls: WecomPosterZeroHall[] = retailAll.filter(r => !isWecomActiveHall(r)).map(r => ({ hallKey: r.hallKey, hallName: r.hallName, zeroDays: r.hallId ? (zeroDaysById.get(r.hallId)?.zeroDays ?? null) : null })).sort((a, b) => (b.zeroDays ?? -1) - (a.zeroDays ?? -1) || a.hallName.localeCompare(b.hallName, 'zh-CN'));
    const zeroStreakAlerts = lastSaleRows.filter(r => !hqIds.has(String(r.id)) && r.last_sale_date && Number(r.zero_days) >= 3).map(r => ({ hallKey: String(r.id), hallName: String(r.hall_name), lastSaleDate: isoDate(r.last_sale_date), zeroDays: Number(r.zero_days) })).sort((a, b) => b.zeroDays - a.zeroDays || a.hallName.localeCompare(b.hallName, 'zh-CN'));
    const retailNetMinor = totalNet - (hqSummary ? toMinor(hqSummary.netSalesAmount) : 0n), mainNet = mainSales - mainReturns, mainMinor = totalNet - socksMinor;
    return { mainSalesQty: String(mainSales), mainReturnQty: String(mainReturns), mainNetQty: String(mainNet), socksSalesQty: String(socksSales), socksReturnQty: String(socksReturns), socksNetQty: String(socksSales - socksReturns), socksNetAmount: formatMinorToMoney(socksMinor), mainUnitAvgPrice: mainNet > 0n && mainMinor >= 0n ? String((mainMinor + mainNet * 50n) / (mainNet * 100n)) : null, socksOnlyHalls: [...sockHalls.values()].filter(h => h.socks > 0n && h.main === 0n).map(h => h.name), previousNetSalesAmount: formatMinorToMoney(prevPeriodNet), periodDeltaPct: wecomPercent(totalNet - prevPeriodNet, prevPeriodNet, true), mtdNetSalesAmount: period.mode === 'MONTH' ? null : formatMinorToMoney(curMtdTotal), mtdMomPct: prevMtdTotal > 0n ? wecomPercent(curMtdTotal - prevMtdTotal, prevMtdTotal, true, 0) : null, mtdYoyPct: yoyMtdTotal > 0n ? wecomPercent(curMtdTotal - yoyMtdTotal, yoyMtdTotal, true, 0) : null, retailNetSalesAmount: formatMinorToMoney(retailNetMinor), retailActiveCount: retailActiveRows.length, retailTotalCount: retailAll.length, hqSummary, highReturnAlerts, zeroStreakAlerts, retailActiveRows, retailZeroHalls };
  }
  #buildSummaryCard(report: SalesPerformanceReport, insights: WecomPushInsights, cutoffNote: string) {
    const origin = publicWecomOrigin(this.#appOrigin);
    return buildWecomSummaryCard(report, insights, { appOrigin: origin ?? this.#appOrigin, cutoffNote, ...(origin ? { brandIconUrl: `${origin}/api/sales/performance/wecom/brand-icon.png` } : {}) });
  }
  async #buildPushMessages(report: SalesPerformanceReport, insights: WecomPushInsights, cutoffNote: string): Promise<readonly WecomWebhookMessage[]> {
    if (!this.#posterRenderer) return [this.#buildSummaryCard(report, insights, cutoffNote)];
    const posterBuf = await this.#posterRenderer(buildWecomPosterData(report, insights, cutoffNote));
    return [{ msgtype: 'image', image: { base64: posterBuf.toString('base64'), md5: createHash('md5').update(posterBuf).digest('hex') } }];
  }
  async queryWecomPreview(actor: ActorContext, input: { readonly mode?: unknown; readonly date?: unknown }, signal?: AbortSignal): Promise<WecomPushPreviewView> {
    const period = resolvePerformancePeriod(parsePerformanceMode(input.mode ?? 'DAY'), typeof input.date === 'string' ? input.date : null, this.#now());
    return this.#snapshot(signal, async query => {
      await assertPerformanceActor(query, actor, true);
      const { report, snapshotAt } = await this.#computeReportWithSnapshot(query, period, signal);
      const insights = await this.#computeWecomPushInsights(query, period, report, snapshotAt);
      const cutoffNote = `截至 ${this.#beijingHhmm(snapshotAt)}`;
      return { period, cutoffNote, insights, poster: buildWecomPosterData(report, insights, cutoffNote), card: this.#buildSummaryCard(report, insights, cutoffNote) };
    });
  }
  async queryHallDetail(actor: ActorContext, input: { readonly mode?: unknown; readonly date?: unknown; readonly hallKey?: unknown }, signal?: AbortSignal): Promise<SalesPerformanceHallDetail> {
    const period = resolvePerformancePeriod(parsePerformanceMode(input.mode ?? "DAY"), typeof input.date === "string" ? input.date : null, this.#now());
    const rawHallKey = typeof input.hallKey === "string" ? input.hallKey.trim() : "";
    requireDomain(rawHallKey === "UNASSIGNED" || UUID_RE.test(rawHallKey), "INVALID_PERFORMANCE_INPUT", "营业厅标识无效");
    const hallKey = rawHallKey === "UNASSIGNED" ? "UNASSIGNED" : rawHallKey.toLowerCase();
    return this.#snapshot(signal, async query => {
      await this.#assertBusinessReadyAndSnapshotAt(query);
      await assertPerformanceActor(query, actor, false);
      const computeDetail = async (usePerfSummary: boolean): Promise<SalesPerformanceHallDetail> => {
      let hallName = "未指定营业厅", enabled = false; const hallId = hallKey === "UNASSIGNED" ? null : hallKey;
      if (hallId) { const hallRes = await query(`SELECT name, enabled FROM naijue_erp.hall WHERE id = $1::uuid LIMIT 1`, [hallId]); if (hallRes.rows.length > 0) { hallName = String(hallRes.rows[0]!.name); enabled = Boolean(hallRes.rows[0]!.enabled); } else hallName = "历史营业厅"; }
      const hallPredicate = hallId ? `h.hall_id = $3::uuid` : `h.hall_id IS NULL`, params = hallId ? [period.dateFrom, period.dateTo, hallId] : [period.dateFrom, period.dateTo];
      const giftLinePredicate = `(sl.is_gift IS NOT TRUE OR (sl.line_amount - COALESCE(sl.allocated_discount, 0)) <> 0)`;
      const styleRes = await query(`SELECT COALESCE(MAX(NULLIF(p.product_code, '')), MAX(NULLIF(sl.product_code_snapshot, '')), '') AS product_code, COALESCE(MAX(NULLIF(p.name, '')), MAX(NULLIF(sl.product_name_snapshot, '')), '未命名商品') AS product_name, COALESCE(MAX(NULLIF(c.name, '')), MAX(NULLIF(sl.color_name_snapshot, '')), '') AS color_name, COALESCE(NULLIF(CONCAT_WS(' / ', COALESCE(MAX(NULLIF(ft.name, '')), MAX(NULLIF(sl.fit_name_snapshot, ''))), COALESCE(MAX(NULLIF(sz.name, '')), MAX(NULLIF(sl.size_name_snapshot, '')))), ''), '') AS size_name, COALESCE(SUM(CASE WHEN sl.is_gift IS NOT TRUE AND sl.quantity > 0 THEN sl.quantity::numeric ELSE 0 END), 0)::text AS sales_qty, COALESCE(SUM(CASE WHEN sl.is_gift IS NOT TRUE AND sl.quantity < 0 THEN ABS(sl.quantity::numeric) ELSE 0 END), 0)::text AS return_qty, COALESCE(SUM(CASE WHEN sl.is_gift IS NOT TRUE THEN sl.quantity::numeric ELSE 0 END), 0)::text AS net_qty, COALESCE(SUM(sl.line_amount - COALESCE(sl.allocated_discount, 0)), 0)::text AS net_amount FROM naijue_erp.sales_line sl JOIN naijue_erp.sales_header h ON h.id = sl.sales_id LEFT JOIN naijue_erp.sku sk ON sk.id = sl.sku_id LEFT JOIN naijue_erp.product p ON p.id = sk.product_id LEFT JOIN naijue_erp.color c ON c.id = sk.color_id LEFT JOIN naijue_erp.fit ft ON ft.id = sk.fit_id LEFT JOIN naijue_erp.size sz ON sz.id = sk.size_id WHERE h.status = 'APPROVED' AND sl.is_current = true AND ${giftLinePredicate} AND h.business_date >= $1::date AND h.business_date <= $2::date AND ${hallPredicate} GROUP BY sl.sku_id ORDER BY SUM(sl.line_amount - COALESCE(sl.allocated_discount, 0)) DESC, 1, 3, 4`, params);
      const totalLines = Number((await query(`SELECT COUNT(*)::int AS total_lines FROM naijue_erp.sales_line sl JOIN naijue_erp.sales_header h ON h.id = sl.sales_id WHERE h.status = 'APPROVED' AND sl.is_current = true AND ${giftLinePredicate} AND h.business_date >= $1::date AND h.business_date <= $2::date AND ${hallPredicate}`, params)).rows[0]?.total_lines ?? 0);
      const linesRes = await query(`SELECT sl.id AS line_id, h.id AS sales_id, h.number AS document_number, h.business_date, COALESCE(NULLIF(sl.product_code_snapshot, ''), p.product_code, '') AS product_code, COALESCE(NULLIF(sl.product_name_snapshot, ''), p.name, '未命名商品') AS product_name, COALESCE(NULLIF(sl.color_name_snapshot, ''), c.name, '') AS color_name, COALESCE(NULLIF(CONCAT_WS(' / ', COALESCE(NULLIF(sl.fit_name_snapshot, ''), ft.name), COALESCE(NULLIF(sl.size_name_snapshot, ''), sz.name)), ''), '') AS size_name, (CASE WHEN sl.is_gift IS NOT TRUE THEN sl.quantity ELSE 0 END)::text AS quantity, (CASE WHEN sl.quantity < 0 OR (sl.quantity = 0 AND (sl.line_amount - COALESCE(sl.allocated_discount, 0)) < 0) THEN 'RETURN' ELSE 'SALE' END) AS line_kind, sl.deal_price::text AS deal_price, (sl.line_amount - COALESCE(sl.allocated_discount, 0))::text AS net_amount FROM naijue_erp.sales_line sl JOIN naijue_erp.sales_header h ON h.id = sl.sales_id LEFT JOIN naijue_erp.sku sk ON sk.id = sl.sku_id LEFT JOIN naijue_erp.product p ON p.id = sk.product_id LEFT JOIN naijue_erp.color c ON c.id = sk.color_id LEFT JOIN naijue_erp.fit ft ON ft.id = sk.fit_id LEFT JOIN naijue_erp.size sz ON sz.id = sk.size_id WHERE h.status = 'APPROVED' AND sl.is_current = true AND ${giftLinePredicate} AND h.business_date >= $1::date AND h.business_date <= $2::date AND ${hallPredicate} ORDER BY h.business_date DESC, h.number DESC, sl.line_no ASC LIMIT ${DETAIL_LINE_LIMIT}`, params);
      const hallSummaryRes = usePerfSummary
        ? await query(`SELECT COALESCE(SUM(sales_qty), 0)::text AS sales_qty, COALESCE(SUM(sales_amount), 0)::text AS sales_amount, COALESCE(SUM(return_qty), 0)::text AS return_qty, COALESCE(SUM(return_amount), 0)::text AS return_amount FROM naijue_erp.hall_daily_performance_summary WHERE hall_key = $3 AND business_date >= $1::date AND business_date <= $2::date`, [period.dateFrom, period.dateTo, hallKey])
        : await query(`WITH line_rows AS (SELECT h.id, h.business_type, h.net_due, sl.quantity, sl.is_gift, (sl.line_amount - COALESCE(sl.allocated_discount, 0)) AS line_net FROM naijue_erp.sales_header h LEFT JOIN naijue_erp.sales_line sl ON sl.sales_id = h.id AND sl.is_current = true WHERE h.status = 'APPROVED' AND h.business_date >= $1::date AND h.business_date <= $2::date AND ${hallPredicate}), per_doc AS (SELECT id, business_type, net_due, COALESCE(SUM(CASE WHEN is_gift IS NOT TRUE AND quantity > 0 THEN quantity::numeric ELSE 0 END), 0) AS doc_sales_qty, COALESCE(SUM(CASE WHEN quantity > 0 OR (quantity = 0 AND line_net >= 0) THEN line_net ELSE 0 END), 0) AS doc_sales_amt, COALESCE(SUM(CASE WHEN is_gift IS NOT TRUE AND quantity < 0 THEN ABS(quantity::numeric) ELSE 0 END), 0) AS doc_return_qty, COALESCE(SUM(CASE WHEN quantity < 0 OR (quantity = 0 AND line_net < 0) THEN -line_net ELSE 0 END), 0) AS doc_return_amt FROM line_rows GROUP BY id, business_type, net_due), adjusted AS (SELECT doc_sales_qty, doc_return_qty, CASE WHEN business_type = 'RETURN' THEN doc_sales_amt ELSE doc_sales_amt + (net_due - (doc_sales_amt - doc_return_amt)) END AS adj_sales_amt, CASE WHEN business_type = 'RETURN' THEN doc_return_amt - (net_due - (doc_sales_amt - doc_return_amt)) ELSE doc_return_amt END AS adj_return_amt FROM per_doc) SELECT COALESCE(SUM(doc_sales_qty), 0)::text AS sales_qty, COALESCE(SUM(adj_sales_amt), 0)::text AS sales_amount, COALESCE(SUM(doc_return_qty), 0)::text AS return_qty, COALESCE(SUM(adj_return_amt), 0)::text AS return_amount FROM adjusted`, params);
      const toQtyBig = (v: unknown): bigint => { const s = String(v ?? "0").trim(); return s ? BigInt(s) : 0n; }, sumRow = hallSummaryRes.rows[0], hallSalesQty = toQtyBig(sumRow?.sales_qty), hallReturnQty = toQtyBig(sumRow?.return_qty), hallSalesMinor = toMinor(sumRow?.sales_amount ?? "0"), hallReturnMinor = toMinor(sumRow?.return_amount ?? "0");
      const hallRow = { salesAmount: formatMinorToMoney(hallSalesMinor), salesQty: hallSalesQty.toString(), returnQty: hallReturnQty.toString(), returnAmount: formatMinorToMoney(hallReturnMinor), netSalesAmount: formatMinorToMoney(hallSalesMinor - hallReturnMinor), netQty: (hallSalesQty - hallReturnQty).toString() };
      const toQtyStr = (v: unknown): string => { const s = String(v ?? "0").trim(); return s ? BigInt(s).toString() : "0"; };
      const byStyle: SalesPerformanceStyleItem[] = styleRes.rows.map((r, idx) => ({ styleKey: `${r.product_code}|${r.product_name}|${r.color_name}|${r.size_name}|${idx}`, productCode: String(r.product_code), productName: String(r.product_name), colorName: String(r.color_name), sizeName: String(r.size_name), salesQty: toQtyStr(r.sales_qty), returnQty: toQtyStr(r.return_qty), netQty: toQtyStr(r.net_qty), netAmount: formatMinorToMoney(toMinor(r.net_amount)) }));
      const styleSumMinor = byStyle.reduce((acc, item) => acc + toMinor(item.netAmount), 0n), unallocatedMinor = toMinor(hallRow?.netSalesAmount ?? "0.00") - styleSumMinor;
      if (unallocatedMinor !== 0n) byStyle.push({ styleKey: "UNALLOCATED_HEADER_DISCOUNT", productCode: "", productName: "历史整单未分摊折让", colorName: "", sizeName: "", salesQty: "0", returnQty: "0", netQty: "0", netAmount: formatMinorToMoney(unallocatedMinor) });
      const lines: SalesPerformanceLineItem[] = linesRes.rows.map(r => { const qtyBig = BigInt(String(r.quantity ?? "0").trim() || "0"), netMinor = toMinor(r.net_amount); return { lineId: String(r.line_id), salesId: String(r.sales_id), documentNumber: String(r.document_number), businessDate: isoDate(r.business_date), kind: r.line_kind === "RETURN" ? "RETURN" : "SALE", productCode: String(r.product_code), productName: String(r.product_name), colorName: String(r.color_name), sizeName: String(r.size_name), quantity: qtyBig.toString(), dealPrice: formatMinorToMoney(toMinor(r.deal_price)), netAmount: formatMinorToMoney(netMinor) }; });
      if (totalLines <= DETAIL_LINE_LIMIT) {
        const lineSalesMinor = lines.filter(l => l.kind === "SALE").reduce((a, l) => a + toMinor(l.netAmount), 0n), lineReturnMinor = lines.filter(l => l.kind === "RETURN").reduce((a, l) => a + (-toMinor(l.netAmount)), 0n);
        const salesDiff = toMinor(hallRow?.salesAmount ?? "0.00") - lineSalesMinor, returnDiff = toMinor(hallRow?.returnAmount ?? "0.00") - lineReturnMinor;
        if (salesDiff !== 0n) lines.push({ lineId: "UNALLOCATED_SALES_DISCOUNT", salesId: "", documentNumber: "销售整单折让", businessDate: period.dateTo, kind: "SALE", productCode: "", productName: "历史销售整单未分摊折让", colorName: "", sizeName: "", quantity: "0", dealPrice: "0.00", netAmount: formatMinorToMoney(salesDiff) });
        if (returnDiff !== 0n) lines.push({ lineId: "UNALLOCATED_RETURN_DISCOUNT", salesId: "", documentNumber: "退货整单折让", businessDate: period.dateTo, kind: "RETURN", productCode: "", productName: "历史退货整单未分摊折让", colorName: "", sizeName: "", quantity: "0", dealPrice: "0.00", netAmount: formatMinorToMoney(-returnDiff) });
      }
      return { period, hallKey, hallId, hallName, enabled, summary: { salesAmount: hallRow?.salesAmount ?? "0.00", salesQty: hallRow?.salesQty ?? "0", returnQty: hallRow?.returnQty ?? "0", returnAmount: hallRow?.returnAmount ?? "0.00", netSalesAmount: hallRow?.netSalesAmount ?? "0.00", netQty: hallRow?.netQty ?? "0" }, byStyle, lines, totalLines, truncated: totalLines > DETAIL_LINE_LIMIT };
      };
      return this.#mvccCache ? this.#mvccCache.getOrCompute(query, ["CATALOG", "SALES"], "perf:detail", `${period.mode}:${period.dateFrom}:${period.dateTo}:${hallKey}`, p => computeDetail(Boolean(p?.hasPerfSummary))) : computeDetail(false);
    });
  }
  async #readRawWecomConfig(query: PgQuery, forUpdate = false): Promise<WecomRawConfig> {
    const res = await query(`SELECT webhook_url, daily_enabled, weekly_enabled, monthly_enabled, push_time, push_day_mode, updated_at FROM naijue_erp.sales_performance_wecom_config WHERE id = 'default'${forUpdate ? " FOR UPDATE" : " LIMIT 1"}`);
    if (res.rows.length === 0) return { webhookUrl: null, dailyEnabled: false, weeklyEnabled: false, monthlyEnabled: false, pushTime: "22:00", pushDayMode: "SAME_DAY", updatedAt: this.#now().toISOString() };
    const r = res.rows[0]!; return { webhookUrl: r.webhook_url ? String(r.webhook_url) : null, dailyEnabled: Boolean(r.daily_enabled), weeklyEnabled: Boolean(r.weekly_enabled), monthlyEnabled: Boolean(r.monthly_enabled), pushTime: String(r.push_time ?? "22:00"), pushDayMode: r.push_day_mode === "PREVIOUS_DAY" ? "PREVIOUS_DAY" : "SAME_DAY", updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at) };
  }
  async #readLastWecomLog(query: PgQuery): Promise<WecomLastLog | null> {
    const res = await query(`SELECT id, trigger_kind, period_kind, period_key, status, error_message, created_at FROM naijue_erp.sales_performance_wecom_log WHERE status IN ('SENT', 'FAILED') ORDER BY created_at DESC LIMIT 1`);
    if (res.rows.length === 0) return null; const r = res.rows[0]!;
    return { id: String(r.id), triggerKind: String(r.trigger_kind) as WecomLastLog["triggerKind"], periodKind: String(r.period_kind) as PerformancePeriodMode, periodKey: String(r.period_key), status: String(r.status) as WecomLastLog["status"], errorMessage: r.error_message ? String(r.error_message) : null, createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at) };
  }
  #toSettingsView(raw: WecomRawConfig, lastLog: WecomLastLog | null): WecomPerformanceSettingsView { return { webhookConfigured: Boolean(raw.webhookUrl), webhookMasked: maskWecomWebhookUrl(raw.webhookUrl), dailyEnabled: raw.dailyEnabled, weeklyEnabled: raw.weeklyEnabled, monthlyEnabled: raw.monthlyEnabled, pushTime: raw.pushTime, pushDayMode: raw.pushDayMode, updatedAt: raw.updatedAt, lastLog }; }
  async getWecomSettings(actor: ActorContext, signal?: AbortSignal): Promise<WecomPerformanceSettingsView> {
    await this.#flushPendingLogFinalizations();
    return this.#snapshot(signal, async query => { if (signal?.aborted) throw new DomainError("PERFORMANCE_READ_ABORTED", "设置查询已取消"); await assertPerformanceActor(query, actor, true); return this.#toSettingsView(await this.#readRawWecomConfig(query), await this.#readLastWecomLog(query)); });
  }
  async saveWecomSettings(actor: ActorContext, rawInput: unknown): Promise<WecomPerformanceSettingsView> {
    requireDomain(rawInput !== null && typeof rawInput === "object", "INVALID_PERFORMANCE_INPUT", "配置参数不能为空");
    const input = rawInput as Partial<SaveWecomPerformanceSettingsInput>, pushTime = validatePushTime(input.pushTime ?? "22:00"), dailyEnabled = Boolean(input.dailyEnabled), weeklyEnabled = Boolean(input.weeklyEnabled), monthlyEnabled = Boolean(input.monthlyEnabled), clearWebhook = input.clearWebhook === true;
    const nextWebhookRaw = typeof input.webhookUrl === "string" ? input.webhookUrl.trim() : "", validatedWebhook = !clearWebhook && nextWebhookRaw ? validateWecomWebhookUrl(nextWebhookRaw) : null;
    return runReadCommittedTransaction(this.#pool, async query => {
      await query(`INSERT INTO naijue_erp.sales_performance_wecom_config (id) VALUES ('default') ON CONFLICT (id) DO NOTHING`);
      const current = await this.#readRawWecomConfig(query, true), verified = await assertPerformanceActor(query, actor, true, true), finalWebhook = clearWebhook ? null : (validatedWebhook ?? current.webhookUrl);
      const pushDayMode = input.pushDayMode === undefined ? current.pushDayMode : validatePushDayMode(input.pushDayMode);
      if ((dailyEnabled || weeklyEnabled || monthlyEnabled) && !finalWebhook) throw new DomainError("INVALID_PERFORMANCE_INPUT", "开启自动推送前，请先配置企业微信群机器人地址");
      await query(`INSERT INTO naijue_erp.sales_performance_wecom_config (id, webhook_url, daily_enabled, weekly_enabled, monthly_enabled, push_time, push_day_mode, updated_by_account_id, updated_at) VALUES ('default', $1, $2, $3, $4, $5, $6, $7::uuid, now()) ON CONFLICT (id) DO UPDATE SET webhook_url = EXCLUDED.webhook_url, daily_enabled = EXCLUDED.daily_enabled, weekly_enabled = EXCLUDED.weekly_enabled, monthly_enabled = EXCLUDED.monthly_enabled, push_time = EXCLUDED.push_time, push_day_mode = EXCLUDED.push_day_mode, updated_by_account_id = EXCLUDED.updated_by_account_id, updated_at = now()`, [finalWebhook, dailyEnabled, weeklyEnabled, monthlyEnabled, pushTime, pushDayMode, verified.accountId]);
      return this.#toSettingsView(await this.#readRawWecomConfig(query), await this.#readLastWecomLog(query));
    });
  }
  async pushManual(actor: ActorContext, rawInput: unknown): Promise<PushWecomPerformanceResult> {
    requireDomain(rawInput !== null && typeof rawInput === "object", "INVALID_PERFORMANCE_INPUT", "推送参数不能为空");
    await this.#flushPendingLogFinalizations();
    const input = rawInput as Partial<PushWecomPerformanceInput>, period = resolvePerformancePeriod(parsePerformanceMode(input.mode ?? "DAY"), typeof input.date === "string" ? input.date : null, this.#now()), triggerKind = input.triggerKind === "TEST" ? "TEST" : "MANUAL";
    const { report, snapshotAt, insights } = await this.#snapshot(undefined, async query => { const snapAt = await this.#assertBusinessReadyAndSnapshotAt(query); await assertPerformanceActor(query, actor, true); const cfg = await this.#readRawWecomConfig(query); requireDomain(Boolean(cfg.webhookUrl), "INVALID_PERFORMANCE_INPUT", "尚未配置企业微信群机器人地址"); const computed = await this.#computeReportWithSnapshot(query, period, undefined, true); return { report: computed.report, snapshotAt: snapAt, insights: await this.#computeWecomPushInsights(query, period, computed.report, snapAt) }; });
    this.#sendingEpoch += 1;
    this.#sendingWritesInFlight += 1;
    this.#staleSendingCleaned = false;
    let logId: string;
    let webhookUrl: string;
    try {
      ({ logId, webhookUrl } = await runReadCommittedTransaction(this.#pool, async query => {
        const cfg = await this.#readRawWecomConfig(query, true);
        const verified = await assertPerformanceActor(query, actor, true, true);
        requireDomain(Boolean(cfg.webhookUrl), "INVALID_PERFORMANCE_INPUT", "企业微信群机器人地址已清空，请重新配置后再推送");
        const id = randomUUID();
        await query(`INSERT INTO naijue_erp.sales_performance_wecom_log (id, trigger_kind, period_kind, period_key, status, error_message, triggered_by_account_id, created_at) VALUES ($1::uuid, $2, $3, $4, 'SENDING', NULL, $5::uuid, now())`, [id, triggerKind, period.mode, period.periodKey, verified.accountId]);
        return { logId: id, webhookUrl: cfg.webhookUrl! };
      }));
    } finally {
      this.#sendingEpoch += 1;
      this.#staleSendingCleaned = false;
      this.#sendingWritesInFlight -= 1;
    }
    const hhmm = this.#beijingHhmm(snapshotAt);
    try {
      const sendRes = await this.#sender(webhookUrl, await this.#buildPushMessages(report, insights, `截至 ${hhmm}`)), status = sendRes.ok ? "SENT" : "FAILED";
      const sentAt = this.#now().toISOString();
      await this.#finalizeWecomLog(logId, status, sendRes.errorMessage);
      return { ok: sendRes.ok, period, status, errorMessage: sendRes.errorMessage, sentAt };
    } catch (err) {
      await this.#finalizeWecomLog(logId, "FAILED", err instanceof Error ? err.message.slice(0, 180) : "手动推送执行异常");
      throw err;
    }
  }
  async getRawConfigForScheduler(): Promise<WecomRawConfig> { await this.#flushPendingLogFinalizations(); return this.#snapshot(undefined, query => this.#readRawWecomConfig(query)); }
  async runScheduledPushIfDue(period: PerformancePeriodResolved, _webhookUrl: string, expectedPushTime: string, expectedPushDayMode: WecomPushDayMode): Promise<boolean> {
    const readyAndUnclaimed = await this.#snapshot(undefined, async query => {
      const readyRes = await query(`SELECT naijue_erp.standard_business_ready() AS ready`);
      if (readyRes.rows[0]?.ready !== true) return false;
      const claimedRes = await query(`SELECT 1 FROM naijue_erp.sales_performance_wecom_log WHERE trigger_kind = 'SCHEDULED' AND period_kind = $1 AND period_key = $2 LIMIT 1`, [period.mode, period.periodKey]);
      return claimedRes.rows.length === 0;
    });
    if (!readyAndUnclaimed) return false;
    let computed: { readonly report: SalesPerformanceReport; readonly snapshotAt: Date; readonly insights: WecomPushInsights };
    try { computed = await this.#snapshot(undefined, async query => { const result = await this.#computeReportWithSnapshot(query, period); return { ...result, insights: await this.#computeWecomPushInsights(query, period, result.report, result.snapshotAt) }; }); }
    catch (err) { if (err instanceof DomainError && err.code === "PERFORMANCE_UNAVAILABLE") return false; throw err; }
    const actualHhmm = this.#beijingHhmm(computed.snapshotAt);
    this.#sendingEpoch += 1;
    this.#sendingWritesInFlight += 1;
    this.#staleSendingCleaned = false;
    let claim: { readonly id: string; readonly webhookUrl: string } | null;
    try {
      claim = await runReadCommittedTransaction(this.#pool, async query => {
        const cfg = await this.#readRawWecomConfig(query, true);
        const stillEnabled = period.mode === "DAY" ? cfg.dailyEnabled : period.mode === "WEEK" ? cfg.weeklyEnabled : cfg.monthlyEnabled;
        if (!cfg.webhookUrl || !stillEnabled || cfg.pushTime !== expectedPushTime || cfg.pushDayMode !== expectedPushDayMode) return null;
        const ins = await query(`INSERT INTO naijue_erp.sales_performance_wecom_log (id, trigger_kind, period_kind, period_key, status, error_message, triggered_by_account_id, created_at) VALUES ($1::uuid, 'SCHEDULED', $2, $3, 'SENDING', NULL, NULL, now()) ON CONFLICT (period_kind, period_key) WHERE trigger_kind = 'SCHEDULED' DO NOTHING RETURNING id`, [randomUUID(), period.mode, period.periodKey]);
        return ins.rows.length === 1 ? { id: String(ins.rows[0]!.id), webhookUrl: cfg.webhookUrl } : null;
      });
    } finally {
      this.#sendingEpoch += 1;
      this.#staleSendingCleaned = false;
      this.#sendingWritesInFlight -= 1;
    }
    if (!claim) return false;
    try {
      const sendRes = await this.#sender(claim.webhookUrl, await this.#buildPushMessages(computed.report, computed.insights, `截至 ${actualHhmm}`));
      await this.#finalizeWecomLog(claim.id, sendRes.ok ? "SENT" : "FAILED", sendRes.errorMessage);
      return sendRes.ok;
    } catch (err) {
      await this.#finalizeWecomLog(claim.id, "FAILED", err instanceof Error ? err.message.slice(0, 180) : "定时推送执行异常");
      return false;
    }
  }
}
