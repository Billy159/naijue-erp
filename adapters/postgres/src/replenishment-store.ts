import { createHash, randomUUID } from "node:crypto";
import { runRepeatableReadSnapshot, type PgPool, type PgQuery } from "./pg-transactions.ts";
import { ReplenishmentError, type InternalReplenishmentConfig, type ReplenishmentCategoryTag, type ReplenishmentCreateInput, type ReplenishmentLineDto, type ReplenishmentListFilter, type ReplenishmentListPageDto, type ReplenishmentOrderDetailDto, type ReplenishmentOrderSummaryDto, type ReplenishmentPrinterStatus, type ReplenishmentProductStockColorDto, type ReplenishmentProductStockDto, type ReplenishmentStoreOption, type ReplenishmentStorePort, type ReplenishmentTrackingItem, type ReplenishmentTrackingStep } from "../../../packages/application/src/replenishment-contracts.ts";
export { ReplenishmentError, type InternalReplenishmentConfig };

const toIso = (v: unknown): string => (v instanceof Date ? v : new Date(String(v))).toISOString();
const toMs = (v: unknown): number => (v instanceof Date ? v.getTime() : new Date(String(v)).getTime());
const beijingDate = (iso: string) => new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString().slice(0, 10);
const inWindow = (iso: string, s: string, e: string) => { const cur = new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString().slice(11, 16); return s <= e ? cur >= s && cur <= e : cur >= s || cur <= e; };
const parseTrackings = (raw: unknown): ReplenishmentTrackingItem[] => !Array.isArray(raw) ? [] : raw.flatMap(x => x && typeof x === "object" && String((x as { no?: unknown }).no ?? "").trim() ? [{ no: String((x as { no?: unknown }).no).trim(), carrier: String((x as { carrier?: unknown }).carrier ?? "快递包裹").trim() }] : []);
const printerState = (raw: string, hb: string | null, nowMs: number): ReplenishmentPrinterStatus => !hb || nowMs - new Date(hb).getTime() > 90_000 ? "OFFLINE" : raw === "ERROR" ? "ERROR" : raw === "ONLINE" ? "ONLINE" : "OFFLINE";
const sumCats = (lines: readonly { readonly categoryName: string | null; readonly quantity: number }[]): ReplenishmentCategoryTag[] => { const m = new Map<string, number>(); for (const l of lines) { const k = (l.categoryName ?? "").trim() || "未分类"; m.set(k, (m.get(k) ?? 0) + l.quantity); } return [...m.entries()].map(([categoryName, quantity]) => ({ categoryName, quantity })); };

export class PostgresReplenishmentStore implements ReplenishmentStorePort {
  private readonly pool: PgPool; private readonly now: () => string; private readonly activeTransferCreates = new Set<string>();
  private readonly mvccCache: import("./mvcc-domain-cache.ts").MvccDomainCache | undefined;
  constructor(pool: PgPool, now: () => string, mvccCache?: import("./mvcc-domain-cache.ts").MvccDomainCache) { this.pool = pool; this.now = now; this.mvccCache = mvccCache; }
  private cachedRead<T>(bucket: string, key: string, fn: (q: (sql: string, params?: readonly unknown[]) => Promise<{ readonly rows: readonly Record<string, unknown>[] }>) => Promise<T>): Promise<T> {
    if (!this.mvccCache) return fn((s, p) => this.query(s, p));
    return runRepeatableReadSnapshot(this.pool, { assertActive: () => {}, label: "Replenishment" }, (query: PgQuery) =>
      this.mvccCache!.getOrCompute(query, ["CATALOG", "INVENTORY", "REPLENISH"], bucket, key, () => fn((s, p) => query(s, p ? [...p] : undefined))));
  }
  private async query(sql: string, params?: readonly unknown[]): Promise<{ readonly rows: readonly Record<string, unknown>[] }> {
    const client = await this.pool.connect();
    try { return { rows: (await client.query(sql, params ? [...params] : undefined)).rows as readonly Record<string, unknown>[] }; }
    finally { client.release(); }
  }
  async getConfig(): Promise<InternalReplenishmentConfig> {
    const res = await this.query(`SELECT c.public_token,c.print_token,w.id AS active_source_warehouse_id,w.name AS source_warehouse_name,c.print_window_start,c.print_window_end,c.buffer_minutes,c.sf_sender_phone_last4,c.logistics_api_url,c.logistics_api_key,c.printer_name,c.printer_status,c.printer_error_message,c.printer_heartbeat_at FROM naijue_erp.replenishment_config c LEFT JOIN naijue_erp.warehouse w ON w.id=c.source_warehouse_id AND w.enabled=true WHERE c.id=1`);
    const row = res.rows[0]; if (!row) throw new ReplenishmentError("CONFIG_NOT_READY", "补货表配置尚未初始化", 503);
    let sourceWarehouseId = (row.active_source_warehouse_id as string | null) ?? null, sourceWarehouseName = (row.source_warehouse_name as string | null) ?? "";
    if (!sourceWarehouseId) { const wh = await this.query(`SELECT id,name FROM naijue_erp.warehouse WHERE enabled=true AND name LIKE '%多立方%' ORDER BY name ASC LIMIT 1`); if (wh.rows[0]) { sourceWarehouseId = String(wh.rows[0].id); sourceWarehouseName = String(wh.rows[0].name); } }
    const hb = row.printer_heartbeat_at ? toIso(row.printer_heartbeat_at) : null;
    const st = printerState(String(row.printer_status ?? "OFFLINE"), hb, new Date(this.now()).getTime());
    const publicToken = String(row.public_token);
    return { publicToken, printToken: String(row.print_token), publicPath: `/m/replenish/${publicToken}`, printWindowStart: String(row.print_window_start ?? "08:30"), printWindowEnd: String(row.print_window_end ?? "20:30"), bufferMinutes: Number(row.buffer_minutes ?? 10), sfSenderPhoneLast4: String(row.sf_sender_phone_last4 ?? "1881"), sourceWarehouseId, sourceWarehouseName: sourceWarehouseName || "多立方总仓", logisticsApiUrl: (row.logistics_api_url as string | null) ?? null, logisticsApiKey: (row.logistics_api_key as string | null) ?? null, printerName: (row.printer_name as string | null) ?? null, printerStatus: st, printerErrorMessage: st === "ERROR" ? ((row.printer_error_message as string | null) ?? null) : null, printerHeartbeatAt: hb };
  }
  async updateConfig(patch: { readonly printWindowStart?: string; readonly printWindowEnd?: string; readonly bufferMinutes?: number; readonly sfSenderPhoneLast4?: string; readonly logisticsApiUrl?: string | null; readonly logisticsApiKey?: string | null }): Promise<InternalReplenishmentConfig> {
    const cur = await this.getConfig(), s = patch.printWindowStart ?? cur.printWindowStart, e = patch.printWindowEnd ?? cur.printWindowEnd, b = patch.bufferMinutes ?? cur.bufferMinutes, sf4 = (patch.sfSenderPhoneLast4 ?? cur.sfSenderPhoneLast4).trim();
    if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(s) || !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(e)) throw new ReplenishmentError("INVALID_INPUT", "自动打印时段格式须为 HH:MM（00:00-23:59）");
    if (!Number.isInteger(b) || b < 0 || b > 120) throw new ReplenishmentError("INVALID_INPUT", "可撤回时间须为 0 至 120 分钟的整数");
    if (sf4.length > 0 && !/^\d{4}$/.test(sf4)) throw new ReplenishmentError("INVALID_INPUT", "顺丰寄件手机号后 4 位须为 4 位数字");
    await this.query(`UPDATE naijue_erp.replenishment_config SET print_window_start=$1,print_window_end=$2,buffer_minutes=$3,sf_sender_phone_last4=$4,logistics_api_url=$5,logistics_api_key=$6,updated_at=$7 WHERE id=1`, [s, e, b, sf4, patch.logisticsApiUrl !== undefined ? (patch.logisticsApiUrl?.trim() || null) : cur.logisticsApiUrl, patch.logisticsApiKey !== undefined ? (patch.logisticsApiKey?.trim() || null) : cur.logisticsApiKey, this.now()]);
    return this.getConfig();
  }
  async listStores(): Promise<readonly ReplenishmentStoreOption[]> {
    return this.cachedRead("rep:stores", "all", async runQ => {
      const res = await runQ(`SELECT h.id AS hall_id,h.name AS hall_name,COALESCE((SELECT dw.id FROM naijue_erp.warehouse dw WHERE dw.id=h.default_sales_warehouse_id AND dw.hall_id=h.id AND dw.enabled=true),(SELECT w.id FROM naijue_erp.warehouse w WHERE w.hall_id=h.id AND w.enabled=true ORDER BY (w.name LIKE '%特卖%') ASC,w.name ASC LIMIT 1)) AS default_warehouse_id,COALESCE((SELECT array_agg(DISTINCT btrim(s.name) ORDER BY btrim(s.name) ASC) FROM naijue_erp.staff s WHERE s.hall_id=h.id AND s.employment_status='在职' AND btrim(s.name)<>''),ARRAY[]::text[]) AS staff_names FROM naijue_erp.hall h WHERE h.enabled=true ORDER BY h.name ASC`);
      return res.rows.map(r => ({ hallId: String(r.hall_id), hallName: String(r.hall_name), defaultWarehouseId: r.default_warehouse_id ? String(r.default_warehouse_id) : null, staffNames: Array.isArray(r.staff_names) ? r.staff_names.map(String).filter(Boolean) : [] }));
    });
  }
  async searchProductStock(queryText: string, limit = 12): Promise<readonly ReplenishmentProductStockDto[]> {
    const q = queryText.trim(); if (!q) return [];
    const safeLimit = Math.min(20, Math.max(1, limit));
    return this.cachedRead("rep:stock", `${q}:${safeLimit}`, async runQ => {
    const prodRes = await runQ(
      `WITH barcode_hits AS (
         SELECT DISTINCT s.product_id
         FROM naijue_erp.sku_barcode sb
         JOIN naijue_erp.sku s ON s.id=sb.sku_id AND s.enabled=true
         JOIN naijue_erp.product p ON p.id=s.product_id AND p.enabled=true AND p.deleted_at IS NULL
         JOIN naijue_erp.color col ON col.id=s.color_id AND col.enabled=true AND col.deleted_at IS NULL
         LEFT JOIN naijue_erp.fit fit ON fit.id=s.fit_id
         JOIN naijue_erp.size_group_member sgm ON sgm.size_group_id=p.size_group_id AND sgm.size_id=s.size_id
         WHERE sb.barcode=$2 AND sb.enabled=true
           AND (s.fit_id IS NULL OR (fit.enabled=true AND fit.deleted_at IS NULL))
       ),
       candidates AS (
         SELECT p.id,p.product_code,p.name,p.category_id,0 AS match_rank
         FROM barcode_hits bh
         JOIN naijue_erp.product p ON p.id=bh.product_id
         UNION ALL
         SELECT p.id,p.product_code,p.name,p.category_id,
           CASE WHEN upper(p.product_code)=upper($2) THEN 1 WHEN upper(p.product_code) LIKE upper($2)||'%' THEN 2 ELSE 3 END AS match_rank
         FROM naijue_erp.product p
         WHERE p.enabled=true AND p.deleted_at IS NULL AND (p.product_code ILIKE $1 OR p.name ILIKE $1)
       ),
       ranked AS (
         SELECT id,product_code,name,category_id,MIN(match_rank) AS match_rank
         FROM candidates
         GROUP BY id,product_code,name,category_id
       )
       SELECT r.id,r.product_code,r.name,c.name AS category_name
       FROM ranked r
       LEFT JOIN naijue_erp.product_category c ON c.id=r.category_id
       WHERE r.category_id IS NULL OR c.deleted_at IS NULL
       ORDER BY r.match_rank ASC,r.product_code ASC
       LIMIT $3`,
      [`%${q}%`, q, safeLimit],
    );
    if (!prodRes.rows.length) return [];
    const prodIds = prodRes.rows.map(r => String(r.id));
    const skuRes = await runQ(
      `WITH src_wh AS MATERIALIZED (
         SELECT COALESCE(
           (SELECT w.id FROM naijue_erp.replenishment_config c JOIN naijue_erp.warehouse w ON w.id=c.source_warehouse_id AND w.enabled=true WHERE c.id=1),
           (SELECT w.id FROM naijue_erp.warehouse w WHERE w.enabled=true AND w.name LIKE '%多立方%' ORDER BY w.name ASC LIMIT 1)
         ) AS id
       ),
       fast_zero_scope AS MATERIALIZED (
         SELECT naijue_erp.baseline_zero_scope_batch_id() AS batch_id
         FROM src_wh
         WHERE src_wh.id IS NOT NULL AND naijue_erp.standard_business_ready() AND naijue_erp.baseline_zero_scope_batch_id() IS NOT NULL
       ),
       fast_wh_admitted AS MATERIALIZED (
         SELECT 1 AS ok
         FROM fast_zero_scope
         JOIN src_wh ON true
         JOIN naijue_erp.warehouse_zero_admission wza ON wza.warehouse_id=src_wh.id AND wza.admitted
         LIMIT 1
       ),
       fast_admitted_skus AS MATERIALIZED (
         SELECT sza.sku_id AS id
         FROM fast_zero_scope
         JOIN naijue_erp.sku_zero_admission sza ON sza.product_id=ANY($1::uuid[]) AND sza.admitted
       ),
       fast_explicit_key_records AS MATERIALIZED (
         SELECT substring(scope_key FROM 14)::uuid AS target_id
         FROM fast_zero_scope
         JOIN naijue_erp.merchandise_state_touch ON pg_catalog.starts_with(scope_key,'EXPLICIT_KEY:')
       )
       SELECT s.id AS sku_id,s.product_id,col.name AS color_name,fit.name AS fit_name,sz.name AS size_name,COALESCE(sgm.display_order,999) AS display_order,
         CASE
           WHEN ib.quantity IS NOT NULL THEN ib.quantity
           WHEN sw.id IS NULL THEN NULL
           WHEN EXISTS(SELECT 1 FROM fast_wh_admitted)
             AND EXISTS(SELECT 1 FROM fast_admitted_skus fas WHERE fas.id=s.id)
             AND NOT EXISTS(SELECT 1 FROM fast_explicit_key_records fek WHERE fek.target_id=naijue_erp.standard_inventory_key_id(sw.id,s.id))
             THEN 0
           WHEN EXISTS(SELECT 1 FROM fast_zero_scope)
             AND NOT EXISTS(SELECT 1 FROM fast_explicit_key_records)
             THEN NULL
           WHEN naijue_erp.standard_inventory_key_proof(sw.id,s.id)->>'state'='EXPLICIT_ZERO' THEN 0
           ELSE NULL
         END AS stock
       FROM naijue_erp.sku s
       CROSS JOIN src_wh sw
       JOIN naijue_erp.product p ON p.id=s.product_id
       JOIN naijue_erp.color col ON col.id=s.color_id
       LEFT JOIN naijue_erp.fit fit ON fit.id=s.fit_id
       JOIN naijue_erp.size sz ON sz.id=s.size_id
       JOIN naijue_erp.size_group_member sgm ON sgm.size_group_id=p.size_group_id AND sgm.size_id=s.size_id
       LEFT JOIN naijue_erp.inventory_balance ib ON ib.sku_id=s.id AND ib.warehouse_id=sw.id
       WHERE s.product_id=ANY($1::uuid[]) AND s.enabled=true AND col.enabled=true AND col.deleted_at IS NULL
         AND (s.fit_id IS NULL OR (fit.enabled=true AND fit.deleted_at IS NULL))
       ORDER BY col.name ASC,fit.name ASC NULLS FIRST,display_order ASC,sz.name ASC`,
      [prodIds],
    );
    const byP = new Map<string, Map<string, { colorName: string; fitName: string | null; sizes: { skuId: string; sizeName: string; displayOrder: number; stock: string | null }[] }>>();
    for (const r of skuRes.rows) {
      const pid = String(r.product_id), cn = String(r.color_name), fn = r.fit_name ? String(r.fit_name) : null, ck = `${cn}|${fn ?? ""}`;
      if (!byP.has(pid)) byP.set(pid, new Map());
      const cm = byP.get(pid)!; if (!cm.has(ck)) cm.set(ck, { colorName: cn, fitName: fn, sizes: [] });
      cm.get(ck)!.sizes.push({ skuId: String(r.sku_id), sizeName: String(r.size_name), displayOrder: Number(r.display_order), stock: r.stock === null || r.stock === undefined ? null : String(r.stock) });
    }
    return prodRes.rows.map(p => {
      const pid = String(p.id), colors: ReplenishmentProductStockColorDto[] = [...(byP.get(pid)?.values() ?? [])];
      const allSizes = colors.flatMap(c => c.sizes);
      const totalStock = !allSizes.length || allSizes.some(sz => sz.stock === null) ? null : allSizes.reduce((s, sz) => s + BigInt(sz.stock!), 0n).toString();
      return { productId: pid, productCode: String(p.product_code), productName: String(p.name), categoryName: p.category_name ? String(p.category_name) : null, totalStock, colors };
    });
    });
  }
  async createOrder(input: ReplenishmentCreateInput, actorAccountId: string | null): Promise<ReplenishmentOrderDetailDto> {
    const note = input.note.trim(), authorName = input.authorName.trim() || "未填写", reqKey = input.clientRequestKey?.trim().slice(0, 80) || null;
    if (!input.items.length && !note) throw new ReplenishmentError("EMPTY_ORDER", "请至少选择一件补货商品，或在备注栏写明需求");
    if (input.items.length > 200) throw new ReplenishmentError("TOO_MANY_ITEMS", "单张补货单最多包含 200 条明细");
    const rawBizDate = input.businessDate?.trim() || "";
    const qtyBySku = new Map<string, number>(), expBySku = new Map<string, { productId?: string; colorName?: string; fitName?: string | null; sizeName?: string }>();
    for (const it of input.items) { const sid = String(it.skuId ?? "").trim().toLowerCase(), q = Math.trunc(it.quantity), next = (qtyBySku.get(sid) ?? 0) + q; if (!sid || !Number.isFinite(q) || q <= 0 || next > 9999) throw new ReplenishmentError("INVALID_QUANTITY", "单规格补货总数须为 1 至 9999 的正整数"); qtyBySku.set(sid, next); if (it.expectedProductId !== undefined || it.expectedColorName !== undefined || it.expectedFitName !== undefined || it.expectedSizeName !== undefined) { const prev = expBySku.get(sid); if (prev && (prev.productId !== it.expectedProductId || prev.colorName !== it.expectedColorName || prev.fitName !== it.expectedFitName || prev.sizeName !== it.expectedSizeName)) throw new ReplenishmentError("SPEC_CHANGED", "商品规格已变更，请删除对应行并重新选择后再提交", 409); expBySku.set(sid, { ...(it.expectedProductId !== undefined ? { productId: it.expectedProductId } : {}), ...(it.expectedColorName !== undefined ? { colorName: it.expectedColorName } : {}), ...(it.expectedFitName !== undefined ? { fitName: it.expectedFitName } : {}), ...(it.expectedSizeName !== undefined ? { sizeName: it.expectedSizeName } : {}) }); } }
    const requestHash = createHash("sha256").update(JSON.stringify({
      hallId: input.hallId.trim().toLowerCase(),
      authorName,
      note,
      businessDate: rawBizDate,
      items: [...qtyBySku.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    })).digest("hex");
    const ZERO_UUID = "00000000-0000-0000-0000-000000000000";
    const lookupIdempotent = async () => {
      if (!reqKey) return null;
      const ex = (await this.query(
        `SELECT id,hall_id,source,status,deleted_at,request_hash,created_by_account_id FROM naijue_erp.replenishment_order WHERE hall_id=$1::uuid AND source=$2 AND COALESCE(created_by_account_id,$3::uuid)=COALESCE($4::uuid,$3::uuid) AND client_request_key=$5 LIMIT 1`,
        [input.hallId.trim(), input.source, ZERO_UUID, actorAccountId, reqKey],
      )).rows[0];
      if (!ex) return null;
      if (ex.deleted_at != null) {
        throw new ReplenishmentError("ORDER_DELETED", "该补货单已被仓库删除，请重新提交新单", 409);
      }
      if (String(ex.status) === "WITHDRAWN") {
        throw new ReplenishmentError("ORDER_WITHDRAWN", "该补货单已被撤回，请重新提交新单", 409);
      }
      if (ex.request_hash && String(ex.request_hash) !== requestHash) {
        throw new ReplenishmentError("REQUEST_KEY_CONFLICT", "本次提交编号已被其他补货内容使用，请刷新后重新提交", 409);
      }
      const detail = await this.getOrderDetail(String(ex.id), String(ex.hall_id), true);
      if (!detail) return null;
      if (detail.status === "WITHDRAWN") {
        const cur = (await this.query(`SELECT deleted_at FROM naijue_erp.replenishment_order WHERE id=$1`, [String(ex.id)])).rows[0];
        if (cur?.deleted_at != null) {
          throw new ReplenishmentError("ORDER_DELETED", "该补货单已被仓库删除，请重新提交新单", 409);
        }
        throw new ReplenishmentError("ORDER_WITHDRAWN", "该补货单已被撤回，请重新提交新单", 409);
      }
      return detail;
    };
    const existing = await lookupIdempotent();
    if (existing) return existing;
    const cfg = await this.getConfig(), nowIso = this.now();
    if (rawBizDate) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rawBizDate);
      const y = m ? Number(m[1]) : 0, mo = m ? Number(m[2]) : 0, d = m ? Number(m[3]) : 0;
      const dt = m ? new Date(Date.UTC(y, mo - 1, d)) : null;
      if (!m || y === 0 || !dt || dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d) {
        throw new ReplenishmentError("INVALID_DATE", "单据日期格式无效，须为 YYYY-MM-DD", 400);
      }
    }
    const bizDate = rawBizDate || beijingDate(nowIso), readyAt = new Date(new Date(nowIso).getTime() + cfg.bufferMinutes * 60_000).toISOString();
    const client = await this.pool.connect();
    let created: ReplenishmentOrderDetailDto | null = null, dupKey = false;
    try {
      await client.query("BEGIN");
      const hallRes = await client.query(`SELECT h.id,h.name,COALESCE((SELECT dw.id FROM naijue_erp.warehouse dw WHERE dw.id=h.default_sales_warehouse_id AND dw.hall_id=h.id AND dw.enabled=true),(SELECT w.id FROM naijue_erp.warehouse w WHERE w.hall_id=h.id AND w.enabled=true ORDER BY (w.name LIKE '%特卖%') ASC,w.name ASC LIMIT 1)) AS target_warehouse_id FROM naijue_erp.hall h WHERE h.id=$1 AND h.enabled=true`, [input.hallId]);
      if (!hallRes.rows[0]) throw new ReplenishmentError("INVALID_STORE", "所选营业厅不存在或已停用");
      const storeName = String(hallRes.rows[0].name), targetWarehouseId = hallRes.rows[0].target_warehouse_id ? String(hallRes.rows[0].target_warehouse_id) : null;
      const skuIds = [...qtyBySku.keys()], skuMap = new Map<string, Record<string, unknown>>();
      if (skuIds.length) {
        const sr = await client.query(`SELECT s.id AS sku_id,s.product_id,s.fit_id,p.product_code,p.name AS product_name,cat.name AS category_name,col.name AS color_name,sz.name AS size_name,CASE WHEN ib.quantity IS NOT NULL THEN ib.quantity WHEN $2::uuid IS NOT NULL AND naijue_erp.standard_inventory_key_proof($2::uuid,s.id)->>'state'='EXPLICIT_ZERO' THEN 0 ELSE NULL END AS source_stock FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id=s.product_id LEFT JOIN naijue_erp.product_category cat ON cat.id=p.category_id JOIN naijue_erp.color col ON col.id=s.color_id JOIN naijue_erp.size sz ON sz.id=s.size_id LEFT JOIN naijue_erp.inventory_balance ib ON ib.sku_id=s.id AND ib.warehouse_id=$2 WHERE s.id=ANY($1::uuid[]) AND s.enabled=true AND p.enabled=true AND p.deleted_at IS NULL AND (p.category_id IS NULL OR cat.deleted_at IS NULL) AND col.enabled=true AND col.deleted_at IS NULL AND EXISTS(SELECT 1 FROM naijue_erp.size_group_member sgm WHERE sgm.size_group_id=p.size_group_id AND sgm.size_id=s.size_id) ORDER BY s.id ASC FOR SHARE OF s, p, col, sz`, [skuIds, cfg.sourceWarehouseId]);
        const fitIds = [...new Set(sr.rows.map(r => r.fit_id).filter(Boolean).map(String))].sort(), fitNames = new Map<string, string>();
        if (fitIds.length) for (const fr of (await client.query(`SELECT id,name FROM naijue_erp.fit WHERE id=ANY($1::uuid[]) AND enabled=true AND deleted_at IS NULL ORDER BY id ASC FOR SHARE`, [fitIds])).rows) fitNames.set(String(fr.id), String(fr.name));
        for (const r of sr.rows) {
          if (r.fit_id && !fitNames.has(String(r.fit_id))) continue;
          skuMap.set(String(r.sku_id).toLowerCase(), { ...(r as Record<string, unknown>), fit_name: r.fit_id ? (fitNames.get(String(r.fit_id)) ?? null) : null });
        }
        if (skuMap.size !== skuIds.length) throw new ReplenishmentError("INVALID_SKU", "包含无效或已停用的商品规格");
        for (const [sid, exp] of expBySku.entries()) { const m = skuMap.get(sid)!, curFit = m.fit_name ? String(m.fit_name) : null; if ((exp.productId !== undefined && String(m.product_id).toLowerCase() !== exp.productId.toLowerCase()) || (exp.colorName !== undefined && String(m.color_name) !== exp.colorName) || (exp.fitName !== undefined && curFit !== exp.fitName) || (exp.sizeName !== undefined && String(m.size_name) !== exp.sizeName)) throw new ReplenishmentError("SPEC_CHANGED", "商品规格已变更，请删除对应行并重新选择后再提交", 409); }
      }
      const orderId = randomUUID(), number = String((await client.query(`SELECT naijue_erp.next_monthly_document_number('REPLENISHMENT', $1::date) AS number`, [bizDate])).rows[0]!.number);
      await client.query(`INSERT INTO naijue_erp.replenishment_order (id,number,business_date,hall_id,store_name_snapshot,author_name,created_by_account_id,source,status,client_request_key,request_hash,note,print_ready_at,print_status,print_count,trackings,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'PENDING',$9,$10,$11,$12,'PENDING',0,'[]'::jsonb,$13,$13)`, [orderId, number, bizDate, input.hallId, storeName, authorName, actorAccountId, input.source, reqKey, requestHash, note || null, readyAt, nowIso]);
      let lineNo = 1; const lines: ReplenishmentLineDto[] = [];
      for (const [skuId, qty] of qtyBySku.entries()) {
        const m = skuMap.get(skuId)!, lid = randomUUID(), ln = lineNo++, catName = m.category_name ? String(m.category_name) : null, fitName = m.fit_name ? String(m.fit_name) : null;
        await client.query(`INSERT INTO naijue_erp.replenishment_line (id,order_id,line_no,sku_id,product_id,quantity,product_code_snapshot,product_name_snapshot,category_name_snapshot,color_name_snapshot,fit_name_snapshot,size_name_snapshot) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [lid, orderId, ln, skuId, String(m.product_id), qty, String(m.product_code), String(m.product_name), catName, String(m.color_name), fitName, String(m.size_name)]);
        lines.push({ id: lid, lineNo: ln, skuId, productId: String(m.product_id), quantity: qty, productCode: String(m.product_code), productName: String(m.product_name), categoryName: catName, colorName: String(m.color_name), fitName, sizeName: String(m.size_name), sourceStock: m.source_stock === null || m.source_stock === undefined ? null : String(m.source_stock) });
      }
      await client.query("COMMIT");
      created = { id: orderId, number, businessDate: bizDate, hallId: input.hallId, storeName, authorName, source: input.source, status: "PENDING", note, totalQuantity: lines.reduce((a, b) => a + b.quantity, 0), categories: sumCats(lines), printReadyAt: readyAt, printStatus: "PENDING", printedAt: null, printCount: 0, canWithdraw: cfg.bufferMinutes > 0, trackings: [], createdAt: nowIso, updatedAt: nowIso, sourceWarehouseId: cfg.sourceWarehouseId, sourceWarehouseName: cfg.sourceWarehouseName, targetWarehouseId, lines };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (reqKey && (err as { code?: string } | null)?.code === "23505") dupKey = true;
      else throw err;
    } finally { client.release(); }
    if (dupKey && reqKey) { const d = await lookupIdempotent(); if (d) return d; throw new ReplenishmentError("CONFLICT", "补货单已提交，请刷新列表确认", 409); }
    return created!;
  }
  async listOrders(filter: ReplenishmentListFilter, restrictHallId: string | null): Promise<ReplenishmentListPageDto> {
    const page = Math.max(1, Math.trunc(filter.page ?? 1)), pageSize = ([20, 50, 100, 200] as const).includes((filter.pageSize ?? 20) as 20 | 50 | 100 | 200) ? (filter.pageSize ?? 20) : 20;
    const where: string[] = ["o.status <> 'WITHDRAWN'"], params: unknown[] = [], push = (v: unknown) => { params.push(v); return `$${params.length}`; };
    if (restrictHallId) where.push(`o.hall_id=${push(restrictHallId)}`); else if (filter.hallId) where.push(`o.hall_id=${push(filter.hallId)}`);
    if (filter.status === "PENDING" || filter.status === "COMPLETED") where.push(`o.status=${push(filter.status)}`);
    if (filter.startDate) where.push(`o.business_date>=${push(filter.startDate)}::date`);
    if (filter.endDate) where.push(`o.business_date<=${push(filter.endDate)}::date`);
    if (filter.productId) where.push(`EXISTS(SELECT 1 FROM naijue_erp.replenishment_line lp WHERE lp.order_id=o.id AND lp.product_id=${push(filter.productId)}::uuid)`);
    if (filter.keyword?.trim()) { const p = push(`%${filter.keyword.trim()}%`); where.push(`(o.number ILIKE ${p} OR o.store_name_snapshot ILIKE ${p} OR o.author_name ILIKE ${p} OR COALESCE(o.note,'') ILIKE ${p} OR o.trackings::text ILIKE ${p} OR EXISTS(SELECT 1 FROM naijue_erp.replenishment_line l WHERE l.order_id=o.id AND (l.product_code_snapshot ILIKE ${p} OR l.product_name_snapshot ILIKE ${p})))`); }
    const wSql = where.join(" AND ");
    const totRes = await this.query(`SELECT COUNT(*)::integer AS total_count,COALESCE((SELECT SUM(l.quantity) FROM naijue_erp.replenishment_line l WHERE l.order_id IN (SELECT o.id FROM naijue_erp.replenishment_order o WHERE ${wSql})),0) AS total_qty FROM naijue_erp.replenishment_order o WHERE ${wSql}`, params);
    const totalCount = Number(totRes.rows[0]?.total_count ?? 0), totalQuantity = Number(totRes.rows[0]?.total_qty ?? 0);
    const rowsRes = await this.query(`SELECT o.id,o.number,o.business_date::text AS business_date,o.hall_id,o.store_name_snapshot,o.author_name,o.source,o.status,o.note,o.print_ready_at,o.print_status,o.printed_at,o.print_count,o.trackings,o.created_at,o.updated_at FROM naijue_erp.replenishment_order o WHERE ${wSql} ORDER BY o.created_at DESC,o.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, pageSize, (page - 1) * pageSize]);
    if (!rowsRes.rows.length) return { items: [], totalCount, totalQuantity, page, pageSize };
    const linesRes = await this.query(`SELECT order_id,category_name_snapshot,quantity FROM naijue_erp.replenishment_line WHERE order_id=ANY($1::uuid[])`, [rowsRes.rows.map(r => String(r.id))]);
    const lMap = new Map<string, { categoryName: string | null; quantity: number }[]>();
    for (const l of linesRes.rows) { const oid = String(l.order_id); if (!lMap.has(oid)) lMap.set(oid, []); lMap.get(oid)!.push({ categoryName: l.category_name_snapshot ? String(l.category_name_snapshot) : null, quantity: Number(l.quantity) }); }
    const nowMs = new Date(this.now()).getTime();
    const items: ReplenishmentOrderSummaryDto[] = rowsRes.rows.map(r => {
      const id = String(r.id), ols = lMap.get(id) ?? [], st = String(r.status) as ReplenishmentOrderSummaryDto["status"], ps = String(r.print_status) as ReplenishmentOrderSummaryDto["printStatus"], readyAt = toIso(r.print_ready_at);
      return { id, number: String(r.number), businessDate: String(r.business_date), hallId: String(r.hall_id), storeName: String(r.store_name_snapshot), authorName: String(r.author_name), source: String(r.source) as ReplenishmentOrderSummaryDto["source"], status: st, note: r.note ? String(r.note) : "", totalQuantity: ols.reduce((a, b) => a + b.quantity, 0), categories: sumCats(ols), printReadyAt: readyAt, printStatus: ps, printedAt: r.printed_at ? toIso(r.printed_at) : null, printCount: Number(r.print_count ?? 0), canWithdraw: st === "PENDING" && ps === "PENDING" && nowMs < toMs(r.print_ready_at), trackings: parseTrackings(r.trackings), createdAt: toIso(r.created_at), updatedAt: toIso(r.updated_at) };
    });
    return { items, totalCount, totalQuantity, page, pageSize };
  }
  async getOrderDetail(orderId: string, restrictHallId: string | null, includeWithdrawn = false): Promise<ReplenishmentOrderDetailDto | null> {
    const cfg = await this.getConfig();
    const res = await this.query(`SELECT o.id,o.number,o.business_date::text AS business_date,o.hall_id,o.store_name_snapshot,o.author_name,o.source,o.status,o.note,o.print_ready_at,o.print_status,o.print_claimed_at,o.print_claim_source,o.printed_at,o.print_count,o.trackings,o.created_at,o.updated_at,o.linked_transfer_id,COALESCE(dw.id,(SELECT w.id FROM naijue_erp.warehouse w WHERE w.hall_id=o.hall_id AND w.enabled=true ORDER BY (w.name LIKE '%特卖%') ASC,w.name ASC LIMIT 1)) AS target_warehouse_id FROM naijue_erp.replenishment_order o LEFT JOIN naijue_erp.hall h ON h.id=o.hall_id LEFT JOIN naijue_erp.warehouse dw ON dw.id=h.default_sales_warehouse_id AND dw.hall_id=h.id AND dw.enabled=true WHERE o.id=$1${includeWithdrawn ? "" : " AND o.status<>'WITHDRAWN'"}`, [orderId]);
    const r = res.rows[0]; if (!r || (restrictHallId && String(r.hall_id).toLowerCase() !== restrictHallId.trim().toLowerCase())) return null;
    const lr = await this.query(`SELECT l.id,l.line_no,l.sku_id,l.product_id,l.quantity,l.product_code_snapshot,l.product_name_snapshot,l.category_name_snapshot,l.color_name_snapshot,l.fit_name_snapshot,l.size_name_snapshot,CASE WHEN ib.quantity IS NOT NULL THEN ib.quantity WHEN $2::uuid IS NOT NULL AND naijue_erp.standard_inventory_key_proof($2::uuid,l.sku_id)->>'state'='EXPLICIT_ZERO' THEN 0 ELSE NULL END AS source_stock FROM naijue_erp.replenishment_line l LEFT JOIN naijue_erp.inventory_balance ib ON ib.sku_id=l.sku_id AND ib.warehouse_id=$2 WHERE l.order_id=$1 ORDER BY l.line_no ASC`, [orderId, cfg.sourceWarehouseId]);
    const prodIds = [...new Set(lr.rows.map(l => String(l.product_id)))];
    const sizesByProd = new Map<string, string[]>();
    if (prodIds.length) {
      const sgr = await this.query(`SELECT p.id AS product_id,sz.name AS size_name FROM naijue_erp.product p JOIN naijue_erp.size_group_member sgm ON sgm.size_group_id=p.size_group_id JOIN naijue_erp.size sz ON sz.id=sgm.size_id WHERE p.id=ANY($1::uuid[]) ORDER BY sgm.display_order ASC,sz.name ASC`, [prodIds]);
      for (const sr of sgr.rows) {
        const pid = String(sr.product_id);
        const list = sizesByProd.get(pid) ?? (sizesByProd.set(pid, []), sizesByProd.get(pid)!);
        const sname = String(sr.size_name);
        if (!list.includes(sname)) list.push(sname);
      }
    }
    const trLinked = !restrictHallId ? (await this.query(`SELECT id,number,status FROM naijue_erp.transfer_header WHERE status IN ('DRAFT','APPROVED') AND (id=$1::uuid OR id IN (SELECT target_id FROM naijue_erp.operation_receipt WHERE request_key LIKE $2 AND target_id IS NOT NULL)) ORDER BY (id=$1::uuid) DESC,(status='DRAFT') DESC,created_at DESC NULLS LAST,id DESC LIMIT 1`, [r.linked_transfer_id ? String(r.linked_transfer_id) : null, `replenish-transfer-${String(r.id)}-%`])).rows[0] : undefined;
    const trDraft = trLinked && String(trLinked.status) === "DRAFT" ? trLinked : undefined;
    const lines: ReplenishmentLineDto[] = lr.rows.map(l => {
      const pid = String(l.product_id), sgSizes = sizesByProd.get(pid);
      return { id: String(l.id), lineNo: Number(l.line_no), skuId: String(l.sku_id), productId: pid, quantity: Number(l.quantity), productCode: String(l.product_code_snapshot), productName: String(l.product_name_snapshot), categoryName: l.category_name_snapshot ? String(l.category_name_snapshot) : null, colorName: String(l.color_name_snapshot), fitName: l.fit_name_snapshot ? String(l.fit_name_snapshot) : null, sizeName: String(l.size_name_snapshot), sourceStock: l.source_stock === null || l.source_stock === undefined ? null : String(l.source_stock), ...(sgSizes?.length ? { sizeGroupSizes: sgSizes } : {}) };
    });
    const st = String(r.status) as ReplenishmentOrderDetailDto["status"], ps = String(r.print_status) as ReplenishmentOrderDetailDto["printStatus"], readyAt = toIso(r.print_ready_at), nowMs = new Date(this.now()).getTime();
    const claimTtlMs = String(r.print_claim_source ?? "").startsWith("MANUAL_V2:") ? 900_000 : 120_000;
    const printClaimed = ps === "PENDING" && Boolean(r.print_claimed_at) && toMs(r.print_claimed_at) > nowMs - claimTtlMs;
    return { id: String(r.id), number: String(r.number), businessDate: String(r.business_date), hallId: String(r.hall_id), storeName: String(r.store_name_snapshot), authorName: String(r.author_name), source: String(r.source) as ReplenishmentOrderDetailDto["source"], status: st, note: r.note ? String(r.note) : "", totalQuantity: lines.reduce((a, b) => a + b.quantity, 0), categories: sumCats(lines), printReadyAt: readyAt, printStatus: ps, printClaimed, printedAt: r.printed_at ? toIso(r.printed_at) : null, printCount: Number(r.print_count ?? 0), canWithdraw: st === "PENDING" && ps === "PENDING" && nowMs < toMs(r.print_ready_at), trackings: parseTrackings(r.trackings), createdAt: toIso(r.created_at), updatedAt: toIso(r.updated_at), sourceWarehouseId: cfg.sourceWarehouseId, sourceWarehouseName: cfg.sourceWarehouseName, targetWarehouseId: r.target_warehouse_id ? String(r.target_warehouse_id) : null, linkedTransferDraftId: trDraft ? String(trDraft.id) : null, linkedTransferDraftNumber: trDraft ? String(trDraft.number) : null, linkedTransferNumber: trLinked ? String(trLinked.number) : null, lines };
  }
  async withdrawOrder(orderId: string, restrictHallId: string | null, requireSource?: "ERP" | "WECHAT"): Promise<ReplenishmentOrderDetailDto> {
    const head = (await this.query(`SELECT id,hall_id,source,status,deleted_at FROM naijue_erp.replenishment_order WHERE id=$1`, [orderId])).rows[0];
    if (!head || (restrictHallId && String(head.hall_id).toLowerCase() !== restrictHallId.trim().toLowerCase()) || (requireSource && String(head.source) !== requireSource)) {
      throw new ReplenishmentError("NOT_FOUND", "补货单不存在或无权操作", 404);
    }
    if (head.deleted_at != null) {
      throw new ReplenishmentError("ORDER_DELETED", "该补货单已被仓库删除，无法撤回重填", 409);
    }
    const detail = await this.getOrderDetail(orderId, restrictHallId, true);
    if (!detail || (requireSource && detail.source !== requireSource)) throw new ReplenishmentError("NOT_FOUND", "补货单不存在或无权操作", 404);
    if (detail.status === "WITHDRAWN") {
      const checkDel = (await this.query(`SELECT deleted_at FROM naijue_erp.replenishment_order WHERE id=$1`, [orderId])).rows[0];
      if (checkDel?.deleted_at != null) {
        throw new ReplenishmentError("ORDER_DELETED", "该补货单已被仓库删除，无法撤回重填", 409);
      }
      return detail;
    }
    const params: unknown[] = [orderId, this.now()];
    const srcSql = requireSource ? ` AND source=$3` : "";
    if (requireSource) params.push(requireSource);
    const res = await this.query(`UPDATE naijue_erp.replenishment_order SET status='WITHDRAWN',print_claimed_at=NULL,print_claim_source=NULL,updated_at=GREATEST($2::timestamptz,clock_timestamp()) WHERE id=$1 AND status='PENDING' AND deleted_at IS NULL AND print_status='PENDING' AND (print_claimed_at IS NULL OR (COALESCE(print_claim_source,'') LIKE 'MANUAL_V2:%' AND print_claimed_at<=GREATEST($2::timestamptz,clock_timestamp()) - interval '900 seconds') OR (COALESCE(print_claim_source,'') NOT LIKE 'MANUAL_V2:%' AND print_claimed_at<=GREATEST($2::timestamptz,clock_timestamp()) - interval '120 seconds')) AND print_ready_at>GREATEST($2::timestamptz,clock_timestamp())${srcSql} RETURNING id`, params);
    if (!res.rows.length) {
      const post = (await this.query(`SELECT status,deleted_at,source,hall_id FROM naijue_erp.replenishment_order WHERE id=$1`, [orderId])).rows[0];
      if (post?.deleted_at != null) {
        throw new ReplenishmentError("ORDER_DELETED", "该补货单已被仓库删除，无法撤回重填", 409);
      }
      const again = await this.getOrderDetail(orderId, restrictHallId, true);
      if (again && again.status === "WITHDRAWN" && (!requireSource || again.source === requireSource)) return again;
      throw new ReplenishmentError("CANNOT_WITHDRAW", "仓库已开始打单配货或已过可撤回时间，无法撤回", 409);
    }
    return { ...detail, status: "WITHDRAWN", canWithdraw: false };
  }
  async deleteOrder(orderId: string): Promise<{ readonly id: string; readonly number: string }> {
    if (this.activeTransferCreates.has(orderId)) throw new ReplenishmentError("TRANSFER_BUSY", "另一操作员正在为本补货单生成调拨草稿，请稍候再试", 409);
    const nowIso = this.now(), client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const row = (await client.query(`SELECT id,number,status,transfer_claim_key,transfer_claim_at FROM naijue_erp.replenishment_order WHERE id=$1 FOR UPDATE`, [orderId])).rows[0];
      if (!row || String(row.status) === "WITHDRAWN") throw new ReplenishmentError("NOT_FOUND", "补货单不存在或已删除", 404);
      if (String(row.status) !== "PENDING") throw new ReplenishmentError("CANNOT_DELETE", "已发货的补货单请先退回待处理后再删除", 409);
      if (row.transfer_claim_key && row.transfer_claim_at && toMs(row.transfer_claim_at) > new Date(nowIso).getTime() - 120_000) throw new ReplenishmentError("TRANSFER_BUSY", "另一操作员正在为本补货单生成调拨草稿，请稍候再试", 409);
      await client.query(`UPDATE naijue_erp.replenishment_order SET status='WITHDRAWN',deleted_at=GREATEST($2::timestamptz,clock_timestamp()),print_claimed_at=NULL,print_claim_source=NULL,transfer_claim_key=NULL,transfer_claim_at=NULL,updated_at=GREATEST($2::timestamptz,clock_timestamp()) WHERE id=$1 AND status='PENDING'`, [orderId, nowIso]);
      await client.query("COMMIT");
      return { id: String(row.id), number: String(row.number) };
    } catch (err) { await client.query("ROLLBACK").catch(() => {}); throw err; } finally { client.release(); }
  }
  async shipOrders(orderIds: readonly string[], trackings: readonly ReplenishmentTrackingItem[], actorAccountId: string, expectedStatus?: "PENDING" | "COMPLETED", expectedTrackingNos?: readonly string[], expectedUpdatedAtById?: Readonly<Record<string, string>>): Promise<{ readonly updatedCount: number }> {
    const ids = [...new Set(orderIds.map(s => s.trim()).filter(Boolean))];
    if (!ids.length || ids.length > 50) throw new ReplenishmentError("INVALID_INPUT", "请选择 1 至 50 张补货单");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const cr = await client.query(`SELECT id,hall_id,status,trackings,updated_at FROM naijue_erp.replenishment_order WHERE id=ANY($1::uuid[]) AND status<>'WITHDRAWN' FOR UPDATE`, [ids]);
      if (cr.rows.length !== ids.length) throw new ReplenishmentError("NOT_FOUND", "包含不存在或已撤回的补货单", 404);
      const wantStatus = ids.length > 1 ? "PENDING" : expectedStatus;
      if (wantStatus && cr.rows.some(r => String(r.status) !== wantStatus)) throw new ReplenishmentError("STATUS_CONFLICT", "补货单状态已被他人更新，请刷新列表后重试", 409);
      for (const r of cr.rows) {
        const expIso = expectedUpdatedAtById?.[String(r.id)];
        const expMs = expIso ? new Date(expIso).getTime() : Number.NaN;
        if (!Number.isFinite(expMs) || toMs(r.updated_at) !== expMs) {
          throw new ReplenishmentError("STATUS_CONFLICT", "补货单状态或发货信息已被他人更新，请刷新后重试", 409);
        }
      }
      if (wantStatus === "COMPLETED" && expectedTrackingNos !== undefined) {
        const curNos = parseTrackings(cr.rows[0]?.trackings).map(t => t.no);
        if (curNos.length !== expectedTrackingNos.length || curNos.some((no, idx) => no !== expectedTrackingNos[idx])) {
          throw new ReplenishmentError("STATUS_CONFLICT", "物流单号已被他人更新，请刷新后重试", 409);
        }
      }
      if (ids.length > 1 && new Set(cr.rows.map(r => String(r.hall_id))).size > 1) throw new ReplenishmentError("CROSS_STORE_BATCH", "批量合箱发货仅支持同一家门店的补货单", 400);
      await client.query(`UPDATE naijue_erp.replenishment_order SET status='COMPLETED',trackings=$2::jsonb,completed_at=COALESCE(completed_at,$3),completed_by_account_id=COALESCE(completed_by_account_id,$4),updated_at=GREATEST($3::timestamptz,updated_at + interval '1 millisecond') WHERE id=ANY($1::uuid[])`, [ids, JSON.stringify(trackings), this.now(), actorAccountId]);
      await client.query("COMMIT");
      return { updatedCount: ids.length };
    } catch (err) { await client.query("ROLLBACK").catch(() => {}); throw err; } finally { client.release(); }
  }
  async revertToPending(orderId: string, expectedTrackingNos?: readonly string[], expectedUpdatedAt?: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const cr = await client.query(`SELECT status,trackings,updated_at FROM naijue_erp.replenishment_order WHERE id=$1 AND status='COMPLETED' FOR UPDATE`, [orderId]);
      if (!cr.rows.length) throw new ReplenishmentError("NOT_FOUND", "仅已完成的补货单可退回待处理", 404);
      if (expectedUpdatedAt && toMs(cr.rows[0]?.updated_at) !== new Date(expectedUpdatedAt).getTime()) {
        throw new ReplenishmentError("STATUS_CONFLICT", "补货单发货信息已被他人更新，请刷新后重试", 409);
      }
      if (expectedTrackingNos !== undefined) {
        const curNos = parseTrackings(cr.rows[0]?.trackings).map(t => t.no);
        if (curNos.length !== expectedTrackingNos.length || curNos.some((no, idx) => no !== expectedTrackingNos[idx])) {
          throw new ReplenishmentError("STATUS_CONFLICT", "物流单号已被他人更新，请刷新后重试", 409);
        }
      }
      await client.query(`UPDATE naijue_erp.replenishment_order SET status='PENDING',trackings='[]'::jsonb,completed_at=NULL,completed_by_account_id=NULL,updated_at=GREATEST($2::timestamptz,updated_at + interval '1 millisecond') WHERE id=$1 AND status='COMPLETED'`, [orderId, this.now()]);
      await client.query("COMMIT");
    } catch (err) { await client.query("ROLLBACK").catch(() => {}); throw err; } finally { client.release(); }
  }
  async createTransferFromOrder(
    orderId: string,
    input: { readonly requestKey: string; readonly lines: readonly { readonly skuId: string; readonly quantity: number }[] },
    executeSave: (proposal: { readonly requestKey: string; readonly businessDate: string; readonly fromWarehouseId: string; readonly toWarehouseId: string; readonly note: string; readonly lines: readonly { readonly skuId: string; readonly quantity: number }[] }) => Promise<{ readonly transferId: string }>,
  ): Promise<{ readonly transferId: string; readonly reused: boolean }> {
    const reqKey = input.requestKey.trim();
    if (!reqKey) throw new ReplenishmentError("INVALID_INPUT", "缺少请求标识");
    const agg = new Map<string, number>();
    for (const l of input.lines) {
      const sid = String(l.skuId ?? "").trim().toLowerCase(), q = Math.trunc(l.quantity), next = (agg.get(sid) ?? 0) + q;
      if (!sid || !Number.isFinite(q) || q <= 0 || next > 9999) throw new ReplenishmentError("INVALID_QUANTITY", "单规格调拨总数须为 1 至 9999 的正整数");
      agg.set(sid, next);
    }
    if (!agg.size) throw new ReplenishmentError("INVALID_INPUT", "请至少选择一件商品生成调拨草稿");
    const normLines = [...agg.entries()].map(([skuId, quantity]) => ({ skuId, quantity }));
    const reqSig = normLines.map(l => `${l.skuId}:${l.quantity}`).sort().join(",");
    if (this.activeTransferCreates.has(orderId)) {
      throw new ReplenishmentError("TRANSFER_BUSY", "另一操作员正在为本补货单生成调拨草稿，请稍候刷新查看", 409);
    }
    this.activeTransferCreates.add(orderId);
    const nowIso = this.now();
    let claimed = false;
    try {
      const claimRes = await this.query(`UPDATE naijue_erp.replenishment_order o SET transfer_claim_key=$2,transfer_claim_at=$3::timestamptz WHERE o.id=$1 AND o.status<>'WITHDRAWN' AND (o.transfer_claim_key IS NULL OR o.transfer_claim_key=$2 OR o.transfer_claim_at<=$3::timestamptz - interval '120 seconds') RETURNING o.id,o.linked_transfer_id`, [orderId, reqKey, nowIso]);
      if (!claimRes.rows.length) {
        const exists = (await this.query(`SELECT id FROM naijue_erp.replenishment_order WHERE id=$1 AND status<>'WITHDRAWN'`, [orderId])).rows.length > 0;
        if (!exists) throw new ReplenishmentError("NOT_FOUND", "补货单不存在或已撤回", 404);
        throw new ReplenishmentError("TRANSFER_BUSY", "另一操作员正在为本补货单生成调拨草稿，请稍候刷新查看", 409);
      }
      claimed = true;
      const storedLinkedId = claimRes.rows[0]?.linked_transfer_id ? String(claimRes.rows[0].linked_transfer_id) : null;
      const fresh = await this.getOrderDetail(orderId, null);
      if (!fresh) throw new ReplenishmentError("NOT_FOUND", "补货单不存在或已撤回", 404);
      if (fresh.canWithdraw || (fresh.printStatus === "PENDING" && toMs(fresh.printReadyAt) > new Date(this.now()).getTime())) {
        throw new ReplenishmentError("BUFFER_ACTIVE", "该补货单门店刚提交仍可撤回，请等可撤回时间结束后再转调拨单", 409);
      }
      const fromWarehouseId = fresh.sourceWarehouseId, toWarehouseId = fresh.targetWarehouseId;
      if (!fromWarehouseId || !toWarehouseId) throw new ReplenishmentError("INVALID_STORE", "缺少多立方总仓或营业厅默认仓库配置", 400);
      const savePrefix = `replenish-transfer-${orderId}-%`, saveKey = `replenish-transfer-${orderId}-${reqKey}`.slice(0, 120);
      const draftRow = (await this.query(`SELECT h.id,h.number,h.status,h.business_date::text AS business_date,h.from_warehouse_id,h.to_warehouse_id,COALESCE((SELECT json_agg(json_build_object('sku_id',l.sku_id,'quantity',l.quantity)) FROM naijue_erp.transfer_line l WHERE l.transfer_id=h.id AND l.is_current=true),'[]'::json) AS lines_json FROM naijue_erp.transfer_header h WHERE h.status IN ('DRAFT','APPROVED') AND (h.id=$1::uuid OR h.id IN (SELECT target_id FROM naijue_erp.operation_receipt WHERE request_key LIKE $2 AND target_id IS NOT NULL)) ORDER BY (h.id=$1::uuid) DESC,h.created_at DESC NULLS LAST,h.id DESC LIMIT 1`, [storedLinkedId ?? fresh.linkedTransferDraftId ?? null, savePrefix])).rows[0];
      if (draftRow) {
        if (String(draftRow.status) === "APPROVED") {
          throw new ReplenishmentError("TRANSFER_APPROVED", `本补货单已生成并审核调拨单（${String(draftRow.number)}），不可重复转调拨单；如需重做请先弃审并删除原调拨单`, 409);
        }
        const dl = Array.isArray(draftRow.lines_json) ? (draftRow.lines_json as readonly { sku_id?: unknown; quantity?: unknown }[]) : [];
        const dSig = dl.map(x => `${String(x.sku_id).trim().toLowerCase()}:${Number(x.quantity)}`).sort().join(",");
        if (String(draftRow.business_date) === fresh.businessDate && String(draftRow.from_warehouse_id).toLowerCase() === fromWarehouseId.toLowerCase() && String(draftRow.to_warehouse_id).toLowerCase() === toWarehouseId.toLowerCase() && dSig === reqSig) {
          await this.query(`UPDATE naijue_erp.replenishment_order SET linked_transfer_id=$2::uuid,transfer_claim_key=NULL,transfer_claim_at=NULL WHERE id=$1 AND status<>'WITHDRAWN'`, [orderId, String(draftRow.id)]);
          claimed = false;
          return { transferId: String(draftRow.id), reused: true };
        }
        throw new ReplenishmentError("TRANSFER_EXISTS", `本补货单已有关联的未审核调拨草稿（${String(draftRow.number)}），请先在调拨单中修改或删除后再重新生成`, 409);
      }
      const note = `由补货单 ${fresh.number} 生成${fresh.note ? `；${fresh.note}` : ""}`.slice(0, 200);
      const res = await executeSave({ requestKey: saveKey, businessDate: fresh.businessDate, fromWarehouseId, toWarehouseId, note, lines: normLines });
      const liveSt = (await this.query(`SELECT status FROM naijue_erp.transfer_header WHERE id=$1`, [res.transferId])).rows[0]?.status;
      if (String(liveSt ?? "") === "VOID") {
        throw new ReplenishmentError("TRANSFER_VOIDED", "原调拨单草稿已被删除，请重新点击生成", 409);
      }
      await this.query(`UPDATE naijue_erp.replenishment_order SET linked_transfer_id=$2::uuid,transfer_claim_key=NULL,transfer_claim_at=NULL WHERE id=$1 AND status<>'WITHDRAWN'`, [orderId, res.transferId]);
      claimed = false;
      return { transferId: res.transferId, reused: false };
    } finally {
      if (claimed) await this.query(`UPDATE naijue_erp.replenishment_order SET transfer_claim_key=NULL,transfer_claim_at=NULL WHERE id=$1 AND transfer_claim_key=$2`, [orderId, reqKey]).catch(() => {});
      this.activeTransferCreates.delete(orderId);
    }
  }
  async markPrinted(orderId: string, opts?: { readonly idempotent?: boolean; readonly mode?: "claim" | "confirm" | "release"; readonly expectedClaimedAt?: string }): Promise<{ readonly printCount: number; readonly printedAt: string; readonly claimedAt?: string }> {
    const nowIso = this.now();
    if (opts?.mode === "release") {
      const rr = opts.expectedClaimedAt
        ? await this.query(`UPDATE naijue_erp.replenishment_order SET print_claimed_at=NULL,print_claim_source=NULL WHERE id=$1 AND status<>'WITHDRAWN' AND (print_claim_source='MANUAL_V2:' || $3::text OR print_claim_source='MANUAL:' || $3::text) RETURNING print_count,COALESCE(printed_at,$2::timestamptz) AS printed_at`, [orderId, nowIso, opts.expectedClaimedAt])
        : { rows: [] };
      const rf = rr.rows[0]; return { printCount: Number(rf?.print_count ?? 0), printedAt: rf?.printed_at ? toIso(rf.printed_at) : nowIso };
    }
    if (opts?.mode === "claim") {
      const st = opts.expectedClaimedAt ? "ONLINE" : (await this.getConfig()).printerStatus;
      const takeLevel = st === "ERROR" ? 2 : st === "OFFLINE" ? 1 : 0;
      const res = opts.expectedClaimedAt
        ? await this.query(`UPDATE naijue_erp.replenishment_order SET print_claimed_at=$2::timestamptz,print_claim_source='MANUAL_V2:' || $3::text WHERE id=$1 AND status<>'WITHDRAWN' AND ((print_claim_source='MANUAL_V2:' || $3::text AND print_claimed_at>$2::timestamptz - interval '900 seconds') OR (print_claim_source='MANUAL:' || $3::text AND print_claimed_at>$2::timestamptz - interval '120 seconds')) RETURNING print_count,COALESCE(printed_at,$2::timestamptz) AS printed_at,substring(print_claim_source from 11) AS claim_token`, [orderId, nowIso, opts.expectedClaimedAt])
        : await this.query(`UPDATE naijue_erp.replenishment_order SET print_claimed_at=$2::timestamptz,print_claim_source='MANUAL_V2:' || $2::text WHERE id=$1 AND status<>'WITHDRAWN' AND (print_claimed_at IS NULL OR print_claim_source='AGENT_INTERRUPTED' OR (COALESCE(print_claim_source,'') LIKE 'MANUAL_V2:%' AND print_claimed_at<=$2::timestamptz - interval '900 seconds') OR (COALESCE(print_claim_source,'') NOT LIKE 'MANUAL_V2:%' AND COALESCE(print_claim_source,'')<>'AGENT' AND print_claimed_at<=$2::timestamptz - interval '120 seconds') OR (print_claim_source='AGENT' AND ($3::int=2 OR (($3::int=1 OR status<>'PENDING' OR print_status<>'PENDING') AND print_claimed_at<=$2::timestamptz - interval '180 seconds')))) RETURNING print_count,COALESCE(printed_at,$2::timestamptz) AS printed_at,substring(print_claim_source from 11) AS claim_token`, [orderId, nowIso, takeLevel]);
      if (!res.rows.length) throw new ReplenishmentError("PRINT_BUSY", "补货单已被撤回或正在打印中，请等出纸完成或确认打印机离线后再试", 409);
      const f = res.rows[0]!;
      return { printCount: Number(f.print_count), printedAt: toIso(f.printed_at), ...(f.claim_token ? { claimedAt: String(f.claim_token) } : {}) };
    }
    if (opts?.idempotent) {
      const res = await this.query(`UPDATE naijue_erp.replenishment_order SET print_status='PRINTED',print_claimed_at=CASE WHEN print_claim_source='AGENT' OR (COALESCE(print_claim_source,'') LIKE 'MANUAL_V2:%' AND print_claimed_at<=$2::timestamptz - interval '900 seconds') OR (COALESCE(print_claim_source,'') NOT LIKE 'MANUAL_V2:%' AND print_claimed_at<=$2::timestamptz - interval '120 seconds') THEN NULL ELSE print_claimed_at END,print_claim_source=CASE WHEN print_claim_source='AGENT' OR (COALESCE(print_claim_source,'') LIKE 'MANUAL_V2:%' AND print_claimed_at<=$2::timestamptz - interval '900 seconds') OR (COALESCE(print_claim_source,'') NOT LIKE 'MANUAL_V2:%' AND print_claimed_at<=$2::timestamptz - interval '120 seconds') THEN NULL ELSE print_claim_source END,printed_at=COALESCE(printed_at,$2),agent_acked_at=COALESCE(agent_acked_at,$2),print_count=CASE WHEN agent_acked_at IS NULL THEN print_count+1 ELSE print_count END WHERE id=$1 AND status<>'WITHDRAWN' RETURNING print_count,printed_at`, [orderId, nowIso]);
      if (!res.rows.length) throw new ReplenishmentError("PRINT_BUSY", "补货单已被撤回或不存在", 409);
      const f = res.rows[0]!; return { printCount: Number(f.print_count), printedAt: toIso(f.printed_at) };
    }
    if (!opts?.expectedClaimedAt) throw new ReplenishmentError("PRINT_CLAIM_REQUIRED", "请先点击「打印」获取本次打印占用后再确认已出纸", 409);
    const res = await this.query(`UPDATE naijue_erp.replenishment_order SET print_status='PRINTED',print_claimed_at=NULL,print_claim_source=NULL,last_confirmed_claim_at=$3::timestamptz,printed_at=$2,print_count=print_count+1 WHERE id=$1 AND status<>'WITHDRAWN' AND (print_claim_source='MANUAL_V2:' || $3::text OR print_claim_source='MANUAL:' || $3::text) RETURNING print_count,printed_at`, [orderId, nowIso, opts.expectedClaimedAt]);
    if (res.rows.length) { const f = res.rows[0]!; return { printCount: Number(f.print_count), printedAt: toIso(f.printed_at) }; }
    const ex = (await this.query(`SELECT print_status,print_count,printed_at,last_confirmed_claim_at FROM naijue_erp.replenishment_order WHERE id=$1 AND status<>'WITHDRAWN'`, [orderId])).rows[0];
    if (ex && String(ex.print_status) === "PRINTED" && ex.last_confirmed_claim_at && ex.printed_at && toMs(ex.last_confirmed_claim_at) === new Date(opts.expectedClaimedAt).getTime()) {
      return { printCount: Number(ex.print_count), printedAt: toIso(ex.printed_at) };
    }
    throw new ReplenishmentError("PRINT_BUSY", "本次打印占用已过期或已被其他打印接管，请重新点击「打印」", 409);
  }
  async pollForPrintAgent(input: { readonly printerName: string | null; readonly printerStatus: "ONLINE" | "ERROR"; readonly errorMessage: string | null; readonly pendingAckIds?: readonly string[]; readonly interruptedIds?: readonly string[] }): Promise<{ readonly orders: readonly ReplenishmentOrderDetailDto[]; readonly inWindow: boolean; readonly resolvedAckIds: readonly string[] }> {
    const nowIso = this.now(), pendingAckIds = [...(input.pendingAckIds ?? [])], interruptedIds = [...(input.interruptedIds ?? [])];
    await this.query(`UPDATE naijue_erp.replenishment_config SET printer_name=COALESCE($1,printer_name),printer_status=$2,printer_error_message=$3,printer_heartbeat_at=$4,updated_at=$4 WHERE id=1`, [input.printerName, input.printerStatus, input.printerStatus === "ERROR" ? (input.errorMessage ?? "打印机异常") : null, nowIso]);
    if (interruptedIds.length) {
      await this.query(`UPDATE naijue_erp.replenishment_order SET print_claim_source='AGENT_INTERRUPTED' WHERE id::text = ANY($1::text[]) AND print_claim_source='AGENT'`, [interruptedIds]);
    }
    await this.query(`UPDATE naijue_erp.replenishment_order SET print_claimed_at=NULL,print_claim_source=NULL WHERE print_claim_source IN ('AGENT','AGENT_INTERRUPTED') AND print_claimed_at<=$1::timestamptz - interval '120 seconds' AND NOT (id::text = ANY($2::text[]))`, [nowIso, pendingAckIds]);
    const resolvedAckIds = pendingAckIds.length ? (await this.query(`SELECT id::text AS id FROM naijue_erp.replenishment_order WHERE id::text = ANY($1::text[]) AND (print_status='PRINTED' OR status='WITHDRAWN')`, [pendingAckIds])).rows.map(r => String(r.id)) : [];
    const cfg = await this.getConfig(), okWin = inWindow(nowIso, cfg.printWindowStart, cfg.printWindowEnd);
    if (input.printerStatus !== "ONLINE" || !okWin) return { orders: [], inWindow: okWin, resolvedAckIds };
    const due = await this.query(`WITH picked AS (SELECT id FROM naijue_erp.replenishment_order WHERE status='PENDING' AND print_status='PENDING' AND print_ready_at<=$1::timestamptz AND NOT (id::text = ANY($2::text[])) AND (print_claimed_at IS NULL OR (COALESCE(print_claim_source,'') LIKE 'MANUAL_V2:%' AND print_claimed_at<=$1::timestamptz - interval '900 seconds') OR (COALESCE(print_claim_source,'') NOT LIKE 'MANUAL_V2:%' AND print_claimed_at<=$1::timestamptz - interval '120 seconds')) ORDER BY created_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE naijue_erp.replenishment_order o SET print_claimed_at=$1::timestamptz,print_claim_source='AGENT' FROM picked WHERE o.id=picked.id RETURNING o.id`, [nowIso, pendingAckIds]);
    const orders: ReplenishmentOrderDetailDto[] = [];
    for (const r of due.rows) {
      const id = String(r.id), d = await this.getOrderDetail(id, null);
      if (d && d.status === "PENDING" && d.printStatus === "PENDING") orders.push(d);
      else await this.query(`UPDATE naijue_erp.replenishment_order SET print_claimed_at=NULL,print_claim_source=NULL WHERE id=$1 AND print_claim_source='AGENT' AND print_claimed_at=$2::timestamptz`, [id, nowIso]);
    }
    return { orders, inWindow: okWin, resolvedAckIds };
  }
  async getTrackingCache(trackingNo: string) {
    const r = (await this.query(`SELECT carrier,is_signed,tracks,fetched_at FROM naijue_erp.replenishment_tracking_cache WHERE tracking_no=$1`, [trackingNo])).rows[0];
    return r ? { carrier: String(r.carrier), isSigned: Boolean(r.is_signed), tracks: Array.isArray(r.tracks) ? (r.tracks as ReplenishmentTrackingStep[]) : [], fetchedAt: toIso(r.fetched_at) } : null;
  }
  async saveTrackingCache(input: { readonly trackingNo: string; readonly carrier: string; readonly phoneLast4: string; readonly isSigned: boolean; readonly tracks: readonly ReplenishmentTrackingStep[] }): Promise<void> {
    await this.query(`INSERT INTO naijue_erp.replenishment_tracking_cache (tracking_no,carrier,phone_last4,is_signed,tracks,fetched_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT (tracking_no) DO UPDATE SET carrier=EXCLUDED.carrier,phone_last4=EXCLUDED.phone_last4,is_signed=EXCLUDED.is_signed,tracks=EXCLUDED.tracks,fetched_at=EXCLUDED.fetched_at WHERE NOT replenishment_tracking_cache.is_signed OR EXCLUDED.is_signed`, [input.trackingNo, input.carrier, input.phoneLast4 || null, input.isSigned, JSON.stringify(input.tracks), this.now()]);
  }
}
