import { randomUUID } from "node:crypto";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import {
  buildWecomMarkdownMessage,
  formatMinorToMoney,
  maskWecomWebhookUrl,
  parsePerformanceMode,
  resolvePerformancePeriod,
  validatePushTime,
  validateWecomWebhookUrl,
  type PerformancePeriodMode,
  type PerformancePeriodResolved,
  type PushWecomPerformanceInput,
  type PushWecomPerformanceResult,
  type SalesPerformanceHallDetail,
  type SalesPerformanceHallRow,
  type SalesPerformanceLineItem,
  type SalesPerformanceReport,
  type SalesPerformanceStyleItem,
  type SaveWecomPerformanceSettingsInput,
  type WecomLastLog,
  type WecomPerformanceSettingsView,
} from "../../../packages/application/src/sales-performance-ports.ts";
import { runRepeatableReadSnapshot, type PgPool, type PgQuery } from "./pg-transactions.ts";
import { isoDate, toMinor } from "./finance-query-reader.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DETAIL_LINE_LIMIT = 1000;

interface PerformanceActor {
  readonly accountId: string;
  readonly role: "ADMIN" | "FINANCE" | "WAREHOUSE";
}

async function assertPerformanceActor(query: PgQuery, actor: ActorContext, adminOnly = false): Promise<PerformanceActor> {
  const rows = (await query(
    `/* sales_performance:identity */ SELECT a.id AS account_id, a.login_enabled, s.role, s.employment_status, s.hall_id, h.enabled AS hall_enabled
     FROM naijue_erp.user_account a
     JOIN naijue_erp.staff s ON s.id = a.staff_id
     LEFT JOIN naijue_erp.hall h ON h.id = s.hall_id
     WHERE a.id = $1::uuid
     LIMIT 2`,
    [actor.accountId],
  )).rows;
  if (rows.length !== 1) throw new DomainError("FORBIDDEN", "当前账号无权访问业绩报告");
  const row = rows[0]!;
  const role = String(row.role);
  const allowed = adminOnly
    ? role === "ADMIN"
    : role === "ADMIN" || role === "FINANCE" || role === "WAREHOUSE";
  if (
    row.account_id !== actor.accountId
    || row.login_enabled !== true
    || row.employment_status !== "在职"
    || !allowed
    || (row.hall_id !== null && row.hall_enabled !== true)
  ) {
    throw new DomainError("FORBIDDEN", adminOnly ? "仅管理员可修改企业微信推送设置或发送推送" : "当前账号无权查看业绩报告");
  }
  return { accountId: String(row.account_id), role: role as PerformanceActor["role"] };
}

async function runTx<T>(pool: PgPool, work: (query: PgQuery) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let began = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    began = true;
    const result = await work((sql, values) => client.query(sql, values));
    await client.query("COMMIT");
    began = false;
    return result;
  } catch (error) {
    if (began) {
      try { await client.query("ROLLBACK"); } catch { /* ignore */ }
    }
    throw error;
  } finally {
    client.release();
  }
}

export type WecomWebhookSender = (webhookUrl: string, markdownContent: string) => Promise<{ ok: boolean; errorMessage: string | null }>;

export async function defaultWecomWebhookSender(
  webhookUrl: string,
  markdownContent: string,
): Promise<{ ok: boolean; errorMessage: string | null }> {
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        msgtype: "markdown",
        markdown: { content: markdownContent },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { ok: false, errorMessage: `企业微信接口返回 HTTP ${res.status}` };
    }
    const body = (await res.json().catch(() => null)) as { errcode?: unknown; errmsg?: unknown } | null;
    if (!body || body.errcode !== 0) {
      const code = body?.errcode ?? "unknown";
      const msg = typeof body?.errmsg === "string" ? body.errmsg : "未知错误";
      return { ok: false, errorMessage: `企业微信返回错误 (${code}): ${msg}` };
    }
    return { ok: true, errorMessage: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "网络请求失败";
    return { ok: false, errorMessage: `发送失败：${msg.slice(0, 180)}` };
  }
}

export interface SalesPerformanceStoreOptions {
  readonly appOrigin?: string | null | undefined;
  readonly sender?: WecomWebhookSender | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface WecomRawConfig {
  readonly webhookUrl: string | null;
  readonly dailyEnabled: boolean;
  readonly weeklyEnabled: boolean;
  readonly monthlyEnabled: boolean;
  readonly pushTime: string;
  readonly updatedAt: string;
}

export class PostgresSalesPerformanceStore {
  readonly #pool: PgPool;
  readonly #appOrigin: string | null;
  readonly #sender: WecomWebhookSender;
  readonly #now: () => Date;

  constructor(pool: PgPool, options?: SalesPerformanceStoreOptions) {
    this.#pool = pool;
    this.#appOrigin = options?.appOrigin ?? null;
    this.#sender = options?.sender ?? defaultWecomWebhookSender;
    this.#now = options?.now ?? (() => new Date());
  }

  #snapshot<T>(signal: AbortSignal | undefined, work: (query: PgQuery) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(
      this.#pool,
      {
        assertActive: () => {
          if (signal?.aborted) throw new DomainError("PERFORMANCE_READ_ABORTED", "业绩查询已取消");
        },
      },
      work,
    );
  }

  async queryReport(
    actor: ActorContext,
    input: { readonly mode?: unknown; readonly date?: unknown },
    signal: AbortSignal,
  ): Promise<SalesPerformanceReport> {
    const mode = parsePerformanceMode(input.mode ?? "DAY");
    const period = resolvePerformancePeriod(mode, typeof input.date === "string" ? input.date : null, this.#now());
    return this.#snapshot(signal, async query => {
      await assertPerformanceActor(query, actor, false);
      return this.#computeReport(query, period, signal);
    });
  }

  async queryReportSystem(period: PerformancePeriodResolved): Promise<SalesPerformanceReport> {
    return this.#snapshot(undefined, query => this.#computeReport(query, period));
  }

  async #computeReport(
    query: PgQuery,
    period: PerformancePeriodResolved,
    signal?: AbortSignal,
  ): Promise<SalesPerformanceReport> {
    if (signal?.aborted) throw new DomainError("PERFORMANCE_READ_ABORTED", "业绩查询已取消");
    const hallsRes = await query(
      `SELECT id, name, enabled
       FROM naijue_erp.hall
       ORDER BY enabled DESC, name COLLATE "C"`,
    );

    const linesRes = await query(
      `WITH per_doc AS (
         SELECT h.id,
                h.hall_id,
                h.business_type,
                h.net_due,
                COALESCE(SUM(CASE WHEN sl.quantity > 0 OR (sl.quantity = 0 AND (sl.line_amount - COALESCE(sl.allocated_discount, 0)) >= 0) THEN sl.quantity ELSE 0 END), 0)::bigint AS doc_sales_qty,
                COALESCE(SUM(CASE WHEN sl.quantity > 0 OR (sl.quantity = 0 AND (sl.line_amount - COALESCE(sl.allocated_discount, 0)) >= 0) THEN (sl.line_amount - COALESCE(sl.allocated_discount, 0)) ELSE 0 END), 0) AS doc_sales_amt,
                COALESCE(SUM(CASE WHEN sl.quantity < 0 OR (sl.quantity = 0 AND (sl.line_amount - COALESCE(sl.allocated_discount, 0)) < 0) THEN ABS(sl.quantity) ELSE 0 END), 0)::bigint AS doc_return_qty,
                COALESCE(SUM(CASE WHEN sl.quantity < 0 OR (sl.quantity = 0 AND (sl.line_amount - COALESCE(sl.allocated_discount, 0)) < 0) THEN ABS(sl.line_amount - COALESCE(sl.allocated_discount, 0)) ELSE 0 END), 0) AS doc_return_amt
         FROM naijue_erp.sales_header h
         LEFT JOIN naijue_erp.sales_line sl ON sl.sales_id = h.id AND sl.is_current = true
         WHERE h.status = 'APPROVED'
           AND h.business_date >= $1::date
           AND h.business_date <= $2::date
         GROUP BY h.id, h.hall_id, h.business_type, h.net_due
       ),
       adjusted AS (
         SELECT hall_id,
                doc_sales_qty,
                doc_return_qty,
                CASE
                  WHEN business_type = 'RETURN' OR (doc_sales_amt = 0 AND (net_due - (doc_sales_amt - doc_return_amt)) < 0)
                    THEN doc_sales_amt
                  ELSE doc_sales_amt + (net_due - (doc_sales_amt - doc_return_amt))
                END AS adj_sales_amt,
                CASE
                  WHEN business_type = 'RETURN' OR (doc_sales_amt = 0 AND (net_due - (doc_sales_amt - doc_return_amt)) < 0)
                    THEN doc_return_amt - (net_due - (doc_sales_amt - doc_return_amt))
                  ELSE doc_return_amt
                END AS adj_return_amt
         FROM per_doc
       )
       SELECT hall_id,
              COALESCE(SUM(doc_sales_qty), 0)::bigint AS sales_qty,
              COALESCE(SUM(adj_sales_amt), 0)::text AS sales_amount,
              COALESCE(SUM(doc_return_qty), 0)::bigint AS return_qty,
              COALESCE(SUM(adj_return_amt), 0)::text AS return_amount
       FROM adjusted
       GROUP BY hall_id`,
      [period.dateFrom, period.dateTo],
    );

    const lineMap = new Map<string, {
      salesQty: number;
      salesMinor: bigint;
      returnQty: number;
      returnMinor: bigint;
    }>();
    for (const r of linesRes.rows) {
      const key = r.hall_id ? String(r.hall_id) : "UNASSIGNED";
      lineMap.set(key, {
        salesQty: Number(r.sales_qty ?? 0),
        salesMinor: toMinor(r.sales_amount),
        returnQty: Number(r.return_qty ?? 0),
        returnMinor: toMinor(r.return_amount),
      });
    }

    const rows: SalesPerformanceHallRow[] = [];
    const seenKeys = new Set<string>();

    const buildRow = (hallKey: string, hallId: string | null, hallName: string, enabled: boolean): SalesPerformanceHallRow | null => {
      const stats = lineMap.get(hallKey);
      const hasActivity = Boolean(stats && (stats.salesQty !== 0 || stats.returnQty !== 0 || stats.salesMinor !== 0n || stats.returnMinor !== 0n));
      if (!enabled && !hasActivity) return null;

      const salesMinor = stats?.salesMinor ?? 0n;
      const returnMinor = stats?.returnMinor ?? 0n;
      const salesQty = stats?.salesQty ?? 0;
      const returnQty = stats?.returnQty ?? 0;
      const netMinor = salesMinor - returnMinor;
      const netQty = salesQty - returnQty;

      return {
        hallKey,
        hallId,
        hallName,
        enabled,
        salesAmount: formatMinorToMoney(salesMinor),
        salesQty,
        returnQty,
        returnAmount: formatMinorToMoney(returnMinor),
        netSalesAmount: formatMinorToMoney(netMinor),
        netQty,
      };
    };

    for (const h of hallsRes.rows) {
      const id = String(h.id);
      seenKeys.add(id);
      const row = buildRow(id, id, String(h.name), Boolean(h.enabled));
      if (row) rows.push(row);
    }

    if (lineMap.has("UNASSIGNED")) {
      const row = buildRow("UNASSIGNED", null, "未指定营业厅", false);
      if (row) rows.push(row);
    }

    for (const key of lineMap.keys()) {
      if (key === "UNASSIGNED" || seenKeys.has(key)) continue;
      const row = buildRow(key, key, "历史营业厅", false);
      if (row) rows.push(row);
    }

    // Sort active halls first by netSalesAmount DESC (tie-break salesAmount DESC, then hallName), zero-activity halls after.
    rows.sort((a, b) => {
      const aActive = a.salesQty !== 0 || a.returnQty !== 0 || toMinor(a.salesAmount) !== 0n || toMinor(a.returnAmount) !== 0n;
      const bActive = b.salesQty !== 0 || b.returnQty !== 0 || toMinor(b.salesAmount) !== 0n || toMinor(b.returnAmount) !== 0n;
      if (aActive !== bActive) return aActive ? -1 : 1;
      const netDiff = toMinor(b.netSalesAmount) - toMinor(a.netSalesAmount);
      if (netDiff !== 0n) return netDiff > 0n ? 1 : -1;
      const salesDiff = toMinor(b.salesAmount) - toMinor(a.salesAmount);
      if (salesDiff !== 0n) return salesDiff > 0n ? 1 : -1;
      return a.hallName.localeCompare(b.hallName, "zh-CN");
    });

    let totalSalesMinor = 0n;
    let totalReturnMinor = 0n;
    let totalSalesQty = 0;
    let totalReturnQty = 0;
    let zeroHallCount = 0;
    for (const r of rows) {
      const sMinor = toMinor(r.salesAmount);
      const retMinor = toMinor(r.returnAmount);
      totalSalesMinor += sMinor;
      totalReturnMinor += retMinor;
      totalSalesQty += r.salesQty;
      totalReturnQty += r.returnQty;
      if (r.salesQty === 0 && r.returnQty === 0 && sMinor === 0n && retMinor === 0n) {
        zeroHallCount++;
      }
    }

    return {
      period,
      rows,
      summary: {
        salesAmount: formatMinorToMoney(totalSalesMinor),
        salesQty: totalSalesQty,
        returnQty: totalReturnQty,
        returnAmount: formatMinorToMoney(totalReturnMinor),
        netSalesAmount: formatMinorToMoney(totalSalesMinor - totalReturnMinor),
        netQty: totalSalesQty - totalReturnQty,
        hallCount: rows.length,
        zeroHallCount,
      },
    };
  }

  async queryHallDetail(
    actor: ActorContext,
    input: { readonly mode?: unknown; readonly date?: unknown; readonly hallKey?: unknown },
    signal: AbortSignal,
  ): Promise<SalesPerformanceHallDetail> {
    const mode = parsePerformanceMode(input.mode ?? "DAY");
    const period = resolvePerformancePeriod(mode, typeof input.date === "string" ? input.date : null, this.#now());
    const hallKey = typeof input.hallKey === "string" ? input.hallKey.trim() : "";
    requireDomain(
      hallKey === "UNASSIGNED" || UUID_RE.test(hallKey),
      "INVALID_PERFORMANCE_INPUT",
      "营业厅标识无效",
    );

    return this.#snapshot(signal, async query => {
      await assertPerformanceActor(query, actor, false);

      let hallName = "未指定营业厅";
      let enabled = false;
      const hallId = hallKey === "UNASSIGNED" ? null : hallKey;
      if (hallId) {
        const hallRes = await query(`SELECT name, enabled FROM naijue_erp.hall WHERE id = $1::uuid LIMIT 1`, [hallId]);
        if (hallRes.rows.length > 0) {
          hallName = String(hallRes.rows[0]!.name);
          enabled = Boolean(hallRes.rows[0]!.enabled);
        } else {
          hallName = "历史营业厅";
        }
      }

      const hallPredicate = hallId ? `h.hall_id = $3::uuid` : `h.hall_id IS NULL`;
      const params = hallId ? [period.dateFrom, period.dateTo, hallId] : [period.dateFrom, period.dateTo];

      const styleRes = await query(
        `SELECT COALESCE(NULLIF(sl.product_code_snapshot, ''), p.code, '') AS product_code,
                COALESCE(NULLIF(sl.product_name_snapshot, ''), p.name, '未命名商品') AS product_name,
                COALESCE(NULLIF(sl.color_name_snapshot, ''), '') AS color_name,
                COALESCE(NULLIF(sl.size_name_snapshot, ''), '') AS size_name,
                COALESCE(SUM(CASE WHEN sl.quantity > 0 THEN sl.quantity ELSE 0 END), 0)::bigint AS sales_qty,
                COALESCE(SUM(CASE WHEN sl.quantity < 0 THEN ABS(sl.quantity) ELSE 0 END), 0)::bigint AS return_qty,
                COALESCE(SUM(sl.quantity), 0)::bigint AS net_qty,
                COALESCE(SUM(sl.line_amount - COALESCE(sl.allocated_discount, 0)), 0)::text AS net_amount
         FROM naijue_erp.sales_line sl
         JOIN naijue_erp.sales_header h ON h.id = sl.sales_id
         LEFT JOIN naijue_erp.sku sk ON sk.id = sl.sku_id
         LEFT JOIN naijue_erp.product p ON p.id = sk.product_id
         WHERE h.status = 'APPROVED'
           AND sl.is_current = true
           AND h.business_date >= $1::date
           AND h.business_date <= $2::date
           AND ${hallPredicate}
         GROUP BY 1, 2, 3, 4
         ORDER BY SUM(sl.line_amount - COALESCE(sl.allocated_discount, 0)) DESC, 1, 3, 4`,
        params,
      );

      const countRes = await query(
        `SELECT COUNT(*)::int AS total_lines
         FROM naijue_erp.sales_line sl
         JOIN naijue_erp.sales_header h ON h.id = sl.sales_id
         WHERE h.status = 'APPROVED'
           AND sl.is_current = true
           AND h.business_date >= $1::date
           AND h.business_date <= $2::date
           AND ${hallPredicate}`,
        params,
      );
      const totalLines = Number(countRes.rows[0]?.total_lines ?? 0);

      const linesRes = await query(
        `SELECT sl.id AS line_id,
                h.id AS sales_id,
                h.number AS document_number,
                h.business_date,
                COALESCE(NULLIF(sl.product_code_snapshot, ''), p.code, '') AS product_code,
                COALESCE(NULLIF(sl.product_name_snapshot, ''), p.name, '未命名商品') AS product_name,
                COALESCE(NULLIF(sl.color_name_snapshot, ''), '') AS color_name,
                COALESCE(NULLIF(sl.size_name_snapshot, ''), '') AS size_name,
                sl.quantity::bigint AS quantity,
                sl.deal_price::numeric(18,2)::text AS deal_price,
                (sl.line_amount - COALESCE(sl.allocated_discount, 0))::numeric(18,2)::text AS net_amount
         FROM naijue_erp.sales_line sl
         JOIN naijue_erp.sales_header h ON h.id = sl.sales_id
         LEFT JOIN naijue_erp.sku sk ON sk.id = sl.sku_id
         LEFT JOIN naijue_erp.product p ON p.id = sk.product_id
         WHERE h.status = 'APPROVED'
           AND sl.is_current = true
           AND h.business_date >= $1::date
           AND h.business_date <= $2::date
           AND ${hallPredicate}
         ORDER BY h.business_date DESC, h.number DESC, sl.line_no ASC
         LIMIT ${DETAIL_LINE_LIMIT}`,
        params,
      );

      // Compute exact summary for this hall via the same report logic
      const report = await this.#computeReport(query, period, signal);
      const hallRow = report.rows.find(r => r.hallKey === hallKey);

      const byStyle: SalesPerformanceStyleItem[] = styleRes.rows.map((r, idx) => ({
        styleKey: `${r.product_code}|${r.product_name}|${r.color_name}|${r.size_name}|${idx}`,
        productCode: String(r.product_code),
        productName: String(r.product_name),
        colorName: String(r.color_name),
        sizeName: String(r.size_name),
        salesQty: Number(r.sales_qty ?? 0),
        returnQty: Number(r.return_qty ?? 0),
        netQty: Number(r.net_qty ?? 0),
        netAmount: formatMinorToMoney(toMinor(r.net_amount)),
      }));

      const lines: SalesPerformanceLineItem[] = linesRes.rows.map(r => {
        const qty = Number(r.quantity ?? 0);
        const netMinor = toMinor(r.net_amount);
        const kind: "SALE" | "RETURN" = (qty < 0 || (qty === 0 && netMinor < 0n)) ? "RETURN" : "SALE";
        return {
          lineId: String(r.line_id),
          salesId: String(r.sales_id),
          documentNumber: String(r.document_number),
          businessDate: isoDate(r.business_date),
          kind,
          productCode: String(r.product_code),
          productName: String(r.product_name),
          colorName: String(r.color_name),
          sizeName: String(r.size_name),
          quantity: qty,
          dealPrice: formatMinorToMoney(toMinor(r.deal_price)),
          netAmount: formatMinorToMoney(netMinor),
        };
      });

      return {
        period,
        hallKey,
        hallId,
        hallName,
        enabled,
        summary: {
          salesAmount: hallRow?.salesAmount ?? "0.00",
          salesQty: hallRow?.salesQty ?? 0,
          returnQty: hallRow?.returnQty ?? 0,
          returnAmount: hallRow?.returnAmount ?? "0.00",
          netSalesAmount: hallRow?.netSalesAmount ?? "0.00",
          netQty: hallRow?.netQty ?? 0,
        },
        byStyle,
        lines,
        totalLines,
        truncated: totalLines > DETAIL_LINE_LIMIT,
      };
    });
  }

  async #readRawWecomConfig(query: PgQuery): Promise<WecomRawConfig> {
    const res = await query(
      `SELECT webhook_url, daily_enabled, weekly_enabled, monthly_enabled, push_time, updated_at
       FROM naijue_erp.sales_performance_wecom_config
       WHERE id = 'default'
       LIMIT 1`,
    );
    if (res.rows.length === 0) {
      return {
        webhookUrl: null,
        dailyEnabled: false,
        weeklyEnabled: false,
        monthlyEnabled: false,
        pushTime: "22:00",
        updatedAt: this.#now().toISOString(),
      };
    }
    const r = res.rows[0]!;
    return {
      webhookUrl: r.webhook_url ? String(r.webhook_url) : null,
      dailyEnabled: Boolean(r.daily_enabled),
      weeklyEnabled: Boolean(r.weekly_enabled),
      monthlyEnabled: Boolean(r.monthly_enabled),
      pushTime: String(r.push_time ?? "22:00"),
      updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
    };
  }

  async #readLastWecomLog(query: PgQuery): Promise<WecomLastLog | null> {
    const res = await query(
      `SELECT id, trigger_kind, period_kind, period_key, status, error_message, created_at
       FROM naijue_erp.sales_performance_wecom_log
       WHERE status IN ('SENT', 'FAILED')
       ORDER BY created_at DESC
       LIMIT 1`,
    );
    if (res.rows.length === 0) return null;
    const r = res.rows[0]!;
    return {
      id: String(r.id),
      triggerKind: String(r.trigger_kind) as WecomLastLog["triggerKind"],
      periodKind: String(r.period_kind) as PerformancePeriodMode,
      periodKey: String(r.period_key),
      status: String(r.status) as WecomLastLog["status"],
      errorMessage: r.error_message ? String(r.error_message) : null,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    };
  }

  async getWecomSettings(actor: ActorContext, signal: AbortSignal): Promise<WecomPerformanceSettingsView> {
    return this.#snapshot(signal, async query => {
      if (signal.aborted) throw new DomainError("PERFORMANCE_READ_ABORTED", "设置查询已取消");
      await assertPerformanceActor(query, actor, false);
      const raw = await this.#readRawWecomConfig(query);
      const lastLog = await this.#readLastWecomLog(query);
      return {
        webhookConfigured: Boolean(raw.webhookUrl),
        webhookMasked: maskWecomWebhookUrl(raw.webhookUrl),
        dailyEnabled: raw.dailyEnabled,
        weeklyEnabled: raw.weeklyEnabled,
        monthlyEnabled: raw.monthlyEnabled,
        pushTime: raw.pushTime,
        updatedAt: raw.updatedAt,
        lastLog,
      };
    });
  }

  async saveWecomSettings(actor: ActorContext, rawInput: unknown): Promise<WecomPerformanceSettingsView> {
    requireDomain(rawInput !== null && typeof rawInput === "object", "INVALID_PERFORMANCE_INPUT", "配置参数不能为空");
    const input = rawInput as Partial<SaveWecomPerformanceSettingsInput>;
    const pushTime = validatePushTime(input.pushTime ?? "22:00");
    const dailyEnabled = Boolean(input.dailyEnabled);
    const weeklyEnabled = Boolean(input.weeklyEnabled);
    const monthlyEnabled = Boolean(input.monthlyEnabled);
    const clearWebhook = input.clearWebhook === true;
    const nextWebhookRaw = typeof input.webhookUrl === "string" ? input.webhookUrl.trim() : "";
    const validatedWebhook = !clearWebhook && nextWebhookRaw ? validateWecomWebhookUrl(nextWebhookRaw) : null;

    return runTx(this.#pool, async query => {
      const verified = await assertPerformanceActor(query, actor, true);
      const current = await this.#readRawWecomConfig(query);
      const finalWebhook = clearWebhook ? null : (validatedWebhook ?? current.webhookUrl);
      if ((dailyEnabled || weeklyEnabled || monthlyEnabled) && !finalWebhook) {
        throw new DomainError("INVALID_PERFORMANCE_INPUT", "开启自动推送前，请先配置企业微信群机器人地址");
      }

      await query(
        `INSERT INTO naijue_erp.sales_performance_wecom_config
          (id, webhook_url, daily_enabled, weekly_enabled, monthly_enabled, push_time, updated_by_account_id, updated_at)
         VALUES ('default', $1, $2, $3, $4, $5, $6::uuid, now())
         ON CONFLICT (id) DO UPDATE SET
           webhook_url = EXCLUDED.webhook_url,
           daily_enabled = EXCLUDED.daily_enabled,
           weekly_enabled = EXCLUDED.weekly_enabled,
           monthly_enabled = EXCLUDED.monthly_enabled,
           push_time = EXCLUDED.push_time,
           updated_by_account_id = EXCLUDED.updated_by_account_id,
           updated_at = now()`,
        [finalWebhook, dailyEnabled, weeklyEnabled, monthlyEnabled, pushTime, verified.accountId],
      );

      const updated = await this.#readRawWecomConfig(query);
      const lastLog = await this.#readLastWecomLog(query);
      return {
        webhookConfigured: Boolean(updated.webhookUrl),
        webhookMasked: maskWecomWebhookUrl(updated.webhookUrl),
        dailyEnabled: updated.dailyEnabled,
        weeklyEnabled: updated.weeklyEnabled,
        monthlyEnabled: updated.monthlyEnabled,
        pushTime: updated.pushTime,
        updatedAt: updated.updatedAt,
        lastLog,
      };
    });
  }

  async pushManual(actor: ActorContext, rawInput: unknown): Promise<PushWecomPerformanceResult> {
    requireDomain(rawInput !== null && typeof rawInput === "object", "INVALID_PERFORMANCE_INPUT", "推送参数不能为空");
    const input = rawInput as Partial<PushWecomPerformanceInput>;
    const mode = parsePerformanceMode(input.mode ?? "DAY");
    const period = resolvePerformancePeriod(mode, typeof input.date === "string" ? input.date : null, this.#now());
    const triggerKind = input.triggerKind === "TEST" ? "TEST" : "MANUAL";

    const { webhookUrl, report, accountId } = await this.#snapshot(undefined, async query => {
      const verified = await assertPerformanceActor(query, actor, true);
      const cfg = await this.#readRawWecomConfig(query);
      requireDomain(Boolean(cfg.webhookUrl), "INVALID_PERFORMANCE_INPUT", "尚未配置企业微信群机器人地址");
      const rep = await this.#computeReport(query, period);
      return { webhookUrl: cfg.webhookUrl!, report: rep, accountId: verified.accountId };
    });

    const now = this.#now();
    const bj = new Date(now.getTime() + 8 * 3600 * 1000);
    const hhmm = `${String(bj.getUTCHours()).padStart(2, "0")}:${String(bj.getUTCMinutes()).padStart(2, "0")}`;
    const cutoffNote = triggerKind === "TEST"
      ? `测试推送 · 截至 ${hhmm} 已审核数据`
      : `手动补发 · 截至 ${hhmm} 已审核数据`;
    const markdown = buildWecomMarkdownMessage(report, { appOrigin: this.#appOrigin, cutoffNote });
    const sendRes = await this.#sender(webhookUrl, markdown);
    const status = sendRes.ok ? "SENT" : "FAILED";

    await runTx(this.#pool, async query => {
      await query(
        `INSERT INTO naijue_erp.sales_performance_wecom_log
          (id, trigger_kind, period_kind, period_key, status, error_message, triggered_by_account_id, created_at)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::uuid, now())`,
        [randomUUID(), triggerKind, period.mode, period.periodKey, status, sendRes.errorMessage, accountId],
      );
    });

    return {
      ok: sendRes.ok,
      period,
      status,
      errorMessage: sendRes.errorMessage,
      sentAt: now.toISOString(),
    };
  }

  async getRawConfigForScheduler(): Promise<WecomRawConfig> {
    return this.#snapshot(undefined, query => this.#readRawWecomConfig(query));
  }

  async runScheduledPushIfDue(period: PerformancePeriodResolved, webhookUrl: string, pushTime: string): Promise<boolean> {
    // Strictly at-most-once atomic slot claim via partial unique index (status IN ('SENDING', 'SENT')).
    // Never auto-reap SENDING rows to avoid duplicate WeCom messages if a process crashes after WeCom accepts.
    const claimId = await runTx(this.#pool, async query => {
      const inserted = await query(
        `INSERT INTO naijue_erp.sales_performance_wecom_log
          (id, trigger_kind, period_kind, period_key, status, error_message, triggered_by_account_id, created_at)
         VALUES ($1::uuid, 'SCHEDULED', $2, $3, 'SENDING', NULL, NULL, now())
         ON CONFLICT (period_kind, period_key) WHERE trigger_kind = 'SCHEDULED' DO NOTHING
         RETURNING id`,
        [randomUUID(), period.mode, period.periodKey],
      );
      return inserted.rows.length === 1 ? String(inserted.rows[0]!.id) : null;
    });
    if (!claimId) return false;

    try {
      const report = await this.queryReportSystem(period);
      const markdown = buildWecomMarkdownMessage(report, {
        appOrigin: this.#appOrigin,
        cutoffNote: `定时推送 · 截至 ${pushTime} 已审核数据`,
      });
      const sendRes = await this.#sender(webhookUrl, markdown);
      const finalStatus = sendRes.ok ? "SENT" : "FAILED";
      await runTx(this.#pool, async query => {
        await query(
          `UPDATE naijue_erp.sales_performance_wecom_log
           SET status = $2, error_message = $3
           WHERE id = $1::uuid`,
          [claimId, finalStatus, sendRes.errorMessage],
        );
      });
      return sendRes.ok;
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 180) : "定时推送执行异常";
      await runTx(this.#pool, async query => {
        await query(
          `UPDATE naijue_erp.sales_performance_wecom_log
           SET status = 'FAILED', error_message = $2
           WHERE id = $1::uuid`,
          [claimId, msg],
        );
      }).catch(() => {});
      return false;
    }
  }
}
