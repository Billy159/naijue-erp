import { runRepeatableReadSnapshot, type PgPool } from "./pg-transactions.ts";
import {
  DispatchReferenceError,
  type DispatchCategoryOption,
  type DispatchDays,
  type DispatchProductHallsDto,
  type DispatchProductSkuMatrixDto,
  type DispatchReferenceItemDto,
  type DispatchReferenceListDto,
  type DispatchReferenceListFilter,
  type DispatchReferenceMetaDto,
  type DispatchReferenceStorePort,
  type DispatchReplenishmentHintDto,
  type DispatchSkuColorRowDto,
  type DispatchSkuMatrixResultDto,
  type DispatchStoreOption,
  type DispatchTopStoreDto,
} from "../../../packages/application/src/dispatch-reference-contracts.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function nullableNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function intText(v: unknown): string {
  const s = String(v ?? "0").trim();
  if (!s) return "0";
  const dot = s.indexOf(".");
  return dot >= 0 ? (s.slice(0, dot) || "0") : s;
}

function nullableIntText(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  return intText(v);
}

function nullableMoney2Text(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  const raw = String(v).trim();
  if (!raw) return null;
  const neg = raw.startsWith("-");
  const unsigned = neg || raw.startsWith("+") ? raw.slice(1) : raw;
  const [iRaw = "0", fRaw = ""] = unsigned.split(".");
  const intPart = iRaw.replace(/^0+(?=\d)/, "") || "0";
  const fracPart = fRaw.slice(0, 2).replace(/0+$/, "");
  const sign = neg && !(intPart === "0" && fracPart === "") ? "-" : "";
  return fracPart ? `${sign}${intPart}.${fracPart}` : `${sign}${intPart}`;
}

function roundRationalIntAbs(r: Rational): string {
  const absNum = r.num < 0n ? -r.num : r.num;
  // 精确半入舍入：(2 * |num| + den) / (2 * den)，避免先转 JS Number 在半元边界多进 1 元
  return ((absNum * 2n + r.den) / (2n * r.den)).toString();
}

function roundRational1Decimal(r: Rational | null): { readonly value: number; readonly text: string } | null {
  if (!r) return null;
  const neg = r.num < 0n;
  const absNum = neg ? -r.num : r.num;
  // 精确半入舍入到角（0.1 元）：floor((20 * |num| + den) / (2 * den))，避免中间有限小数除法跨过舍入边界
  const tenths = (absNum * 20n + r.den) / (2n * r.den);
  const intPart = tenths / 10n;
  const fracDigit = tenths % 10n;
  const sign = neg && tenths !== 0n ? "-" : "";
  const text = fracDigit === 0n ? `${sign}${intPart}` : `${sign}${intPart}.${fracDigit}`;
  return { value: Number(text), text };
}

// 精确比较 PostgreSQL numeric 字符串，避免超大净额转为 JS Number 时丢失排序精度
function compareDecimalDesc(a: unknown, b: unknown): number {
  const parse = (v: unknown): { neg: boolean; intPart: string; fracPart: string } => {
    const raw = String(v ?? "0").trim();
    const neg = raw.startsWith("-");
    const unsigned = neg || raw.startsWith("+") ? raw.slice(1) : raw;
    const [iRaw = "0", fRaw = ""] = unsigned.split(".");
    const intPart = iRaw.replace(/^0+(?=\d)/, "") || "0";
    const fracPart = fRaw.replace(/0+$/, "");
    const isZero = intPart === "0" && fracPart === "";
    return { neg: isZero ? false : neg, intPart, fracPart };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa.neg !== pb.neg) return pa.neg ? 1 : -1;
  const cmpMag = (() => {
    if (pa.intPart.length !== pb.intPart.length) return pa.intPart.length - pb.intPart.length;
    if (pa.intPart !== pb.intPart) return pa.intPart < pb.intPart ? -1 : 1;
    const len = Math.max(pa.fracPart.length, pb.fracPart.length);
    const fa = pa.fracPart.padEnd(len, "0");
    const fb = pb.fracPart.padEnd(len, "0");
    if (fa !== fb) return fa < fb ? -1 : 1;
    return 0;
  })();
  return pa.neg ? cmpMag : -cmpMag;
}

type Rational = { readonly num: bigint; readonly den: bigint };

function parseDecimalToRational(v: unknown): Rational {
  const raw = String(v ?? "0").trim();
  const neg = raw.startsWith("-");
  const unsigned = neg || raw.startsWith("+") ? raw.slice(1) : raw;
  const [iRaw = "0", fRaw = ""] = unsigned.split(".");
  const digits = (iRaw + fRaw).replace(/^0+(?=\d)/, "") || "0";
  const den = 10n ** BigInt(fRaw.length);
  const n = BigInt(digits);
  return { num: neg && n !== 0n ? -n : n, den };
}

function makeAvgRational(netAmt: unknown, sold: unknown): Rational | null {
  const rawSold = String(sold ?? "0").trim();
  const s = /^-?\d+$/.test(rawSold) ? BigInt(rawSold) : BigInt(Math.trunc(num(sold)));
  if (s <= 0n) return null;
  const r = parseDecimalToRational(netAmt);
  return { num: r.num, den: r.den * s };
}

function subRational(a: Rational, b: Rational): Rational {
  return { num: a.num * b.den - b.num * a.den, den: a.den * b.den };
}

function compareRationalDesc(a: Rational | null, b: Rational | null): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const lhs = a.num * b.den;
  const rhs = b.num * a.den;
  if (lhs === rhs) return 0;
  return lhs > rhs ? -1 : 1;
}

function dateStr(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, "0");
    const d = String(v.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  const s = String(v).trim();
  return s ? s.slice(0, 10) : null;
}

// 统一计算已审核销货净额：先按 (sales_id, product_id) 合并同行金额，再对未分摊正金额按剩余整单折让先乘后除分摊，消除同单同款 1/3 循环小数尾差
function salesNetLinesCte(daysParam: string): string {
  return `sales_order_totals AS (
    SELECT sh.id AS sales_id, sh.hall_id,
           GREATEST(0, COALESCE(sh.order_discount, 0) - SUM(COALESCE(sl.allocated_discount, 0))) AS unalloc_discount,
           SUM(CASE WHEN sl.allocated_discount IS NULL AND sl.line_amount > 0 THEN sl.line_amount ELSE 0 END) AS unalloc_pos_sum,
           SUM(CASE WHEN sl.allocated_discount IS NULL THEN ABS(sl.line_amount) ELSE 0 END) AS unalloc_abs_sum,
           COUNT(*) FILTER (WHERE sl.allocated_discount IS NULL) AS unalloc_line_count
    FROM naijue_erp.sales_header sh
    JOIN naijue_erp.sales_line sl ON sl.sales_id = sh.id AND sl.is_current = true
    WHERE sh.status = 'APPROVED'
      AND sh.business_date >= ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date - (${daysParam}::int - 1))
      AND sh.business_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date
    GROUP BY sh.id, sh.hall_id, sh.order_discount
  ),
  sales_prod_raw AS (
    SELECT ot.sales_id, ot.hall_id, s.product_id,
           SUM(CASE WHEN COALESCE(sl.is_gift, false) THEN 0 ELSE sl.quantity END)::numeric AS quantity,
           SUM(sl.line_amount - COALESCE(sl.allocated_discount, 0)) AS base_net_amt,
           ot.unalloc_discount,
           CASE
             WHEN ot.unalloc_discount > 0 AND ot.unalloc_pos_sum > 0
             THEN SUM(CASE WHEN sl.allocated_discount IS NULL AND sl.line_amount > 0 THEN sl.line_amount ELSE 0 END)
             WHEN ot.unalloc_discount > 0 AND ot.unalloc_abs_sum > 0
             THEN SUM(CASE WHEN sl.allocated_discount IS NULL THEN ABS(sl.line_amount) ELSE 0 END)
             WHEN ot.unalloc_discount > 0 AND ot.unalloc_line_count > 0
             THEN (COUNT(*) FILTER (WHERE sl.allocated_discount IS NULL))::numeric
             ELSE 0::numeric
           END AS alloc_weight,
           CASE
             WHEN ot.unalloc_discount > 0 AND ot.unalloc_pos_sum > 0 THEN ot.unalloc_pos_sum
             WHEN ot.unalloc_discount > 0 AND ot.unalloc_abs_sum > 0 THEN ot.unalloc_abs_sum
             WHEN ot.unalloc_discount > 0 AND ot.unalloc_line_count > 0 THEN ot.unalloc_line_count::numeric
             ELSE 0::numeric
           END AS alloc_total
    FROM sales_order_totals ot
    JOIN naijue_erp.sales_line sl ON sl.sales_id = ot.sales_id AND sl.is_current = true
    JOIN naijue_erp.sku s ON s.id = sl.sku_id
    GROUP BY ot.sales_id, ot.hall_id, ot.unalloc_discount, ot.unalloc_pos_sum, ot.unalloc_abs_sum, ot.unalloc_line_count, s.product_id
  ),
  sales_net_lines AS (
    SELECT hall_id, product_id, quantity, false AS is_gift,
           base_net_amt
           - CASE
               WHEN unalloc_discount > 0 AND alloc_total > 0
               THEN div(SUM(alloc_weight) OVER (PARTITION BY sales_id ORDER BY product_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) * unalloc_discount * 200 + alloc_total, 2 * alloc_total) * 0.01::numeric
                  - div((SUM(alloc_weight) OVER (PARTITION BY sales_id ORDER BY product_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) - alloc_weight) * unalloc_discount * 200 + alloc_total, 2 * alloc_total) * 0.01::numeric
               ELSE 0
             END AS net_line_amt
    FROM sales_prod_raw
  )`;
}

interface SourceWarehouseInfo {
  readonly warehouseId: string | null;
  readonly warehouseName: string;
  readonly hallId: string | null;
}

function fastZeroScopeCtes(productFilterSql = "true"): string {
  return `fast_zero_scope AS MATERIALIZED (
    SELECT b.id AS batch_id
    FROM naijue_erp.import_batch b
    WHERE b.inventory_mode = 'CUTOFF_STOCK_BASELINE'
      AND b.mapping_version = 'STANDARD_INITIAL_EXPLICIT_KEYS_V1'
      AND b.status = 'IMPORTED'
      AND naijue_erp.standard_business_ready()
      AND EXISTS (
        SELECT 1 FROM naijue_erp.import_record approved
        WHERE approved.import_batch_id = b.id
          AND approved.target_type = 'IMPORT_BATCH'
          AND approved.target_id = b.id
          AND approved.status = 'IMPORTED'
          AND approved.source_entity_type = 'STANDARD_BASELINE_APPROVAL'
          AND approved.source_key = 'FINAL_BASELINE_SCOPE_V1'
      )
    LIMIT 1
  ),
  fast_admitted_warehouses AS MATERIALIZED (
    SELECT w0.id
    FROM fast_zero_scope fz
    JOIN naijue_erp.warehouse w0 ON true
    JOIN naijue_erp.hall h0 ON h0.id = w0.hall_id
    WHERE EXISTS (
      SELECT 1 FROM naijue_erp.import_record src
      WHERE src.import_batch_id = fz.batch_id
        AND src.status = 'IMPORTED'
        AND src.target_type = 'WAREHOUSE'
        AND src.target_id = w0.id
    ) OR (w0.created_operation_id IS NOT NULL AND naijue_erp.native_creation_operation_valid('WAREHOUSE', w0.id, w0.created_operation_id))
  ),
  fast_admitted_skus AS MATERIALIZED (
    SELECT k0.id
    FROM fast_zero_scope fz
    JOIN naijue_erp.sku k0 ON k0.enabled = true
    JOIN naijue_erp.product p0 ON p0.id = k0.product_id AND p0.deleted_at IS NULL AND (${productFilterSql})
    JOIN naijue_erp.color c0 ON c0.id = k0.color_id
    JOIN naijue_erp.fit f0 ON f0.id = k0.fit_id
    JOIN naijue_erp.size z0 ON z0.id = k0.size_id
    JOIN naijue_erp.size_group_member m0 ON m0.size_group_id = p0.size_group_id AND m0.size_id = k0.size_id
    WHERE EXISTS (
      SELECT 1 FROM naijue_erp.import_record src
      WHERE src.import_batch_id = fz.batch_id
        AND src.status = 'IMPORTED'
        AND src.target_type = 'SKU'
        AND src.target_id = k0.id
    ) OR (k0.created_operation_id IS NOT NULL AND naijue_erp.native_creation_operation_valid('SKU', k0.id, k0.created_operation_id))
  ),
  fast_explicit_key_records AS MATERIALIZED (
    SELECT ir.target_id
    FROM fast_zero_scope fz
    JOIN naijue_erp.import_record ir
      ON ir.import_batch_id = fz.batch_id
     AND ir.target_type = 'INVENTORY_KEY'
     AND ir.status = 'IMPORTED'
  )`;
}

function fastProvenExplicitZeroSql(warehouseExpr: string, skuExpr: string): string {
  return `(
    EXISTS (SELECT 1 FROM fast_admitted_warehouses faw WHERE faw.id = ${warehouseExpr})
    AND EXISTS (SELECT 1 FROM fast_admitted_skus fas WHERE fas.id = ${skuExpr})
    AND NOT EXISTS (SELECT 1 FROM fast_explicit_key_records fek WHERE fek.target_id = naijue_erp.standard_inventory_key_id(${warehouseExpr}, ${skuExpr}))
  )`;
}

function isNotExplicitZeroSql(warehouseExpr: string, skuExpr: string): string {
  // Use CASE WHEN so PostgreSQL cannot reorder AND operands and evaluate standard_inventory_key_proof first
  return `(CASE WHEN ${fastProvenExplicitZeroSql(warehouseExpr, skuExpr)} THEN false ELSE naijue_erp.standard_inventory_key_proof(${warehouseExpr}, ${skuExpr})->>'state' IS DISTINCT FROM 'EXPLICIT_ZERO' END)`;
}

function isExplicitZeroSql(warehouseExpr: string, skuExpr: string): string {
  // Use CASE WHEN so PostgreSQL cannot reorder OR operands and evaluate standard_inventory_key_proof first
  return `(CASE WHEN ${fastProvenExplicitZeroSql(warehouseExpr, skuExpr)} THEN true ELSE naijue_erp.standard_inventory_key_proof(${warehouseExpr}, ${skuExpr})->>'state' = 'EXPLICIT_ZERO' END)`;
}

export class PostgresDispatchReferenceStore implements DispatchReferenceStorePort {
  private readonly pool: PgPool;
  private hasReplenishmentConfigTable: boolean | null = null;

  constructor(pool: PgPool) {
    this.pool = pool;
  }

  private async checkReplenishmentConfigExists(
    q: (sql: string, params?: unknown[]) => Promise<{ readonly rows: readonly Record<string, unknown>[] }>,
  ): Promise<boolean> {
    if (this.hasReplenishmentConfigTable === true) return true;
    const reg = await q(`SELECT to_regclass('naijue_erp.replenishment_config') IS NOT NULL AS exists`);
    const exists = Boolean(reg.rows[0]?.exists);
    if (exists) this.hasReplenishmentConfigTable = true;
    return exists;
  }

  private async query(sql: string, params?: readonly unknown[]): Promise<{ readonly rows: readonly Record<string, unknown>[] }> {
    const client = await this.pool.connect();
    try {
      const res = await client.query(sql, params ? [...params] : undefined);
      return { rows: res.rows as readonly Record<string, unknown>[] };
    } finally {
      client.release();
    }
  }

  private async resolveSourceWarehouse(
    q: (sql: string, params?: unknown[]) => Promise<{ readonly rows: readonly Record<string, unknown>[] }> = (sql, params) => this.query(sql, params),
  ): Promise<SourceWarehouseInfo> {
    if (await this.checkReplenishmentConfigExists(q)) {
      const cfg = await q(
        `SELECT w.id, w.name, w.hall_id, w.enabled
         FROM naijue_erp.replenishment_config c
         LEFT JOIN naijue_erp.warehouse w ON w.id = c.source_warehouse_id
         WHERE c.id = 1
         LIMIT 1`,
      );
      if (cfg.rows[0]?.id && cfg.rows[0].enabled) {
        return {
          warehouseId: String(cfg.rows[0].id),
          warehouseName: String(cfg.rows[0].name),
          hallId: String(cfg.rows[0].hall_id),
        };
      }
      // 若配置表存在且明确指定了 source_warehouse_id 但该仓已停用，则禁止自动回退到其他仓；
      // 若 source_warehouse_id 为空（如先迁移后录入仓库），则与补货模块一致按「多立方」查找启用总仓
      if (cfg.rows[0]?.id) {
        return {
          warehouseId: null,
          warehouseName: "总仓",
          hallId: cfg.rows[0].hall_id ? String(cfg.rows[0].hall_id) : null,
        };
      }
      const fbWh = await q(
        `SELECT id, name, hall_id, enabled
         FROM naijue_erp.warehouse
         WHERE name LIKE '%多立方%'
         ORDER BY enabled DESC, name ASC, id ASC
         LIMIT 1`,
      );
      if (fbWh.rows[0]?.enabled) {
        return {
          warehouseId: String(fbWh.rows[0].id),
          warehouseName: String(fbWh.rows[0].name),
          hallId: String(fbWh.rows[0].hall_id),
        };
      }
      let excludedHallId = fbWh.rows[0]?.hall_id ? String(fbWh.rows[0].hall_id) : null;
      if (!excludedHallId) {
        const fbHallByName = await q(
          `SELECT id FROM naijue_erp.hall WHERE name LIKE '%多立方%' ORDER BY enabled DESC, name ASC, id ASC LIMIT 1`,
        );
        if (fbHallByName.rows[0]?.id) excludedHallId = String(fbHallByName.rows[0].id);
      }
      return { warehouseId: null, warehouseName: "总仓", hallId: excludedHallId };
    }
    const wh = await q(
      `SELECT id, name, hall_id
       FROM naijue_erp.warehouse
       WHERE enabled = true AND name LIKE '%多立方%'
       ORDER BY name ASC, id ASC
       LIMIT 1`,
    );
    if (wh.rows[0]) {
      return {
        warehouseId: String(wh.rows[0].id),
        warehouseName: String(wh.rows[0].name),
        hallId: String(wh.rows[0].hall_id),
      };
    }
    return { warehouseId: null, warehouseName: "总仓", hallId: null };
  }

  async getMeta(): Promise<DispatchReferenceMetaDto> {
    return runRepeatableReadSnapshot(this.pool, { assertActive: () => {}, label: "DispatchReferenceMeta" }, async q => {
      const src = await this.resolveSourceWarehouse(q);
      const storesRes = await q(
        `SELECT h.id AS hall_id, h.name AS hall_name,
                COALESCE(dw.id, (
                  SELECT w.id FROM naijue_erp.warehouse w
                  WHERE w.hall_id = h.id AND w.enabled = true
                  ORDER BY w.name ASC LIMIT 1
                )) AS default_warehouse_id
         FROM naijue_erp.hall h
         LEFT JOIN naijue_erp.warehouse dw ON dw.id = h.default_sales_warehouse_id AND dw.enabled = true
         WHERE h.enabled = true
           AND ($1::uuid IS NULL OR h.id <> $1::uuid)
         ORDER BY h.name ASC`,
        [src.hallId],
      );
      const catsRes = await q(
        `SELECT id AS category_id, name AS category_name
         FROM naijue_erp.product_category
         WHERE deleted_at IS NULL
         ORDER BY display_order ASC, name ASC`,
      );

      const stores: DispatchStoreOption[] = storesRes.rows.map(r => ({
        hallId: String(r.hall_id),
        hallName: String(r.hall_name),
        defaultWarehouseId: r.default_warehouse_id ? String(r.default_warehouse_id) : null,
      }));
      const categories: DispatchCategoryOption[] = catsRes.rows.map(r => ({
        categoryId: String(r.category_id),
        categoryName: String(r.category_name),
      }));

      return {
        sourceWarehouseId: src.warehouseId,
        sourceWarehouseName: src.warehouseName,
        stores,
        categories,
      };
    });
  }

  async resolveTransferWarehouses(hallId: string): Promise<{ readonly fromWarehouseId: string; readonly toWarehouseId: string; readonly hallName: string } | null> {
    if (!UUID_RE.test(hallId)) return null;
    const normHallId = hallId.toLowerCase();
    const src = await this.resolveSourceWarehouse();
    if (!src.warehouseId || (src.hallId && normHallId === src.hallId.toLowerCase())) return null;
    const res = await this.query(
      `SELECT h.name AS hall_name, dw.id AS target_warehouse_id
       FROM naijue_erp.hall h
       LEFT JOIN naijue_erp.warehouse dw
         ON dw.id = h.default_sales_warehouse_id AND dw.enabled = true AND dw.hall_id = h.id
       WHERE h.id = $1::uuid AND h.enabled = true`,
      [hallId],
    );
    const row = res.rows[0];
    if (!row || !row.target_warehouse_id) return null;
    return {
      fromWarehouseId: src.warehouseId,
      toWarehouseId: String(row.target_warehouse_id),
      hallName: String(row.hall_name),
    };
  }

  async assertTransferWarehousesInTx(
    client: { query(sql: string, values?: unknown[]): Promise<{ readonly rows: Record<string, unknown>[] }> },
    hallId: string,
    fromWarehouseId: string,
    toWarehouseId: string,
    isRetry: boolean,
    qtyBySku?: ReadonlyMap<string, number>,
  ): Promise<void> {
    if (!UUID_RE.test(hallId) || !UUID_RE.test(fromWarehouseId) || !UUID_RE.test(toWarehouseId)) {
      throw new DispatchReferenceError("WAREHOUSE_UNAVAILABLE", "未找到可用的总仓或目标门店仓库", 422);
    }
    hallId = hallId.toLowerCase();
    fromWarehouseId = fromWarehouseId.toLowerCase();
    toWarehouseId = toWarehouseId.toLowerCase();
    // 严格按 replenishment_config -> warehouse(ORDER BY id) -> hall 顺序仅加 FOR SHARE 锁：
    // 与仓库维护(warehouse FOR UPDATE -> hall FOR SHARE)同序，与营业厅维护(hall FOR UPDATE -> warehouse FOR SHARE)在 warehouse 上共享兼容，绝不死锁
    const hasCfgTable = await this.checkReplenishmentConfigExists((sql, params) => client.query(sql, params));
    let cfgSourceId: string | null = null;
    if (hasCfgTable) {
      const cfg = await client.query(
        `SELECT source_warehouse_id FROM naijue_erp.replenishment_config WHERE id = 1 FOR SHARE`,
      );
      if (cfg.rows[0]?.source_warehouse_id) cfgSourceId = String(cfg.rows[0].source_warehouse_id);
    }
    if (cfgSourceId === null) {
      // 未显式配置总仓时，先加共享组织拓扑锁（与组织维护的排他拓扑锁同序互斥），阻断并发新增或改名「多立方」仓库
      await client.query(`SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))`, ["naijue:organization-topology"]);
    }
    const lockedWhRes = await client.query(
      `SELECT id, name, hall_id, enabled
       FROM naijue_erp.warehouse
       WHERE $3::uuid IS NULL
          OR id IN ($1::uuid, $2::uuid, $3::uuid)
       ORDER BY id ASC
       FOR SHARE`,
      [fromWarehouseId, toWarehouseId, cfgSourceId],
    );
    const whById = new Map<string, { readonly id: string; readonly name: string; readonly hallId: string; readonly enabled: boolean }>();
    for (const r of lockedWhRes.rows) {
      whById.set(String(r.id), {
        id: String(r.id),
        name: String(r.name),
        hallId: String(r.hall_id),
        enabled: Boolean(r.enabled),
      });
    }
    const fromWh = whById.get(fromWarehouseId);
    const toWh = whById.get(toWarehouseId);
    let expectedFromId: string | null = cfgSourceId;
    if (expectedFromId === null) {
      const fbFrom = await client.query(
        `SELECT id FROM naijue_erp.warehouse WHERE enabled = true AND name LIKE '%多立方%' ORDER BY name ASC, id ASC LIMIT 1`,
      );
      expectedFromId = fbFrom.rows[0] ? String(fbFrom.rows[0].id) : null;
    }
    const fromValid = expectedFromId === fromWarehouseId && Boolean(fromWh?.enabled);

    const hRes = await client.query(
      `SELECT default_sales_warehouse_id
       FROM naijue_erp.hall
       WHERE id = $1::uuid AND enabled = true
       FOR SHARE`,
      [hallId],
    );
    const hRow = hRes.rows[0];
    if (!hRow || !fromWh?.enabled || !toWh?.enabled) {
      throw new DispatchReferenceError(
        isRetry ? "WAREHOUSE_UNAVAILABLE_RETRY" : "WAREHOUSE_UNAVAILABLE",
        isRetry
          ? "当前总仓或目标门店仓库暂不可用，请稍后重试或点击「核对并解锁」重新配货"
          : "未找到可用的总仓或目标门店仓库",
        isRetry ? 409 : 422,
      );
    }
    const defId = hRow.default_sales_warehouse_id ? String(hRow.default_sales_warehouse_id) : null;
    const toValid = defId === toWarehouseId && toWh.hallId === hallId && fromWh.hallId !== hallId;
    if (!fromValid || !toValid) {
      throw new DispatchReferenceError(
        isRetry ? "WAREHOUSE_CONFIG_CHANGED_RETRY" : "WAREHOUSE_CONFIG_CHANGED",
        isRetry
          ? "配货总仓或目标门店默认仓配置已变更，请点击「核对并解锁」重新核对库存后再提交"
          : "配货总仓或目标门店默认仓配置已变更，请重新打开配货车核对库存后再提交",
        isRetry ? 409 : 422,
      );
    }
    if (qtyBySku && qtyBySku.size > 0) {
      const skuIds = [...qtyBySku.keys()].filter(id => UUID_RE.test(id)).sort();
      if (skuIds.length > 0) {
        // 单条语句锁定并读取已存在的库存余额行（按 sku_id 升序防死锁），杜绝两次查询之间新建余额未被加锁
        const balRes = await client.query(
          `SELECT sku_id, quantity::numeric AS qty
           FROM naijue_erp.inventory_balance
           WHERE warehouse_id = $1::uuid AND sku_id = ANY($2::uuid[])
           ORDER BY sku_id ASC
           FOR SHARE`,
          [fromWarehouseId, skuIds],
        );
        const availBySku = new Map<string, number | null>();
        for (const r of balRes.rows) availBySku.set(String(r.sku_id), nullableNum(r.qty));
        const missingSkus = skuIds.filter(id => !availBySku.has(id));
        if (missingSkus.length > 0) {
          const proofRes = await client.query(
            `WITH ${fastZeroScopeCtes("k0.id = ANY($2::uuid[])")}
             SELECT s.id AS sku_id,
                    ${isExplicitZeroSql("$1::uuid", "s.id")} AS is_zero
             FROM naijue_erp.sku s
             WHERE s.id = ANY($2::uuid[])`,
            [fromWarehouseId, missingSkus],
          );
          for (const r of proofRes.rows) {
            availBySku.set(String(r.sku_id), r.is_zero ? 0 : null);
          }
        }
        for (const [skuId, totalQty] of qtyBySku.entries()) {
          const avail = availBySku.has(skuId) ? availBySku.get(skuId) : 0;
          if (avail === null || avail === undefined) {
            throw new DispatchReferenceError(
              isRetry ? "INVENTORY_NOT_READY_RETRY" : "INVENTORY_NOT_READY",
              isRetry
                ? "部分规格总仓库存尚未核准（未知），请点击「核对并解锁」调整后再提交"
                : "部分规格总仓库存尚未核准（未知），暂不可生成调拨单，请先核对库存",
              isRetry ? 409 : 422,
            );
          }
          if (totalQty > avail) {
            throw new DispatchReferenceError(
              isRetry ? "INSUFFICIENT_STOCK_RETRY" : "INSUFFICIENT_STOCK",
              isRetry
                ? "部分规格总仓现存已不足，请点击「核对并解锁」调整数量后再提交"
                : "部分规格总仓现存不足，请重新打开配货车核对最新库存后再提交",
              isRetry ? 409 : 422,
            );
          }
        }
      }
    }
  }

  async hasOperationReceipt(actorAccountId: string, requestKey: string): Promise<boolean> {
    return (await this.findTransferReceipt(actorAccountId, requestKey)) !== null;
  }

  async findTransferReceipt(actorAccountId: string, requestKey: string): Promise<string | null> {
    const key = requestKey.trim();
    if (!UUID_RE.test(actorAccountId) || !key) return null;
    const lockKey = `naijue:receipt:${JSON.stringify([actorAccountId, key])}`;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey]);
      const res = await client.query(
        `SELECT target_id FROM naijue_erp.operation_receipt
         WHERE actor_account_id = $1::uuid AND request_key = $2 AND target_type = 'TRANSFER'
         LIMIT 1`,
        [actorAccountId, key],
      );
      await client.query("COMMIT");
      const tid = (res.rows[0] as Record<string, unknown> | undefined)?.target_id;
      return tid ? String(tid) : null;
    } catch (err) {
      try { await client.query("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    } finally {
      client.release();
    }
  }

  async getWarehouseSkuStocks(warehouseId: string, skuIds: readonly string[]): Promise<Readonly<Record<string, number | null>>> {
    if (!UUID_RE.test(warehouseId) || !skuIds.length) return {};
    const validSkus = [...new Set(skuIds.filter(id => UUID_RE.test(id)))];
    if (!validSkus.length) return {};
    const res = await this.query(
      `WITH ${fastZeroScopeCtes("k0.id = ANY($2::uuid[])")}
       SELECT s.id AS sku_id,
              CASE
                WHEN ib.quantity IS NOT NULL THEN ib.quantity::numeric
                WHEN ${isExplicitZeroSql("$1::uuid", "s.id")} THEN 0::numeric
                ELSE NULL
              END AS qty
       FROM naijue_erp.sku s
       LEFT JOIN naijue_erp.inventory_balance ib ON ib.warehouse_id = $1::uuid AND ib.sku_id = s.id
       WHERE s.enabled = true AND s.id = ANY($2::uuid[])`,
      [warehouseId, validSkus],
    );
    const out: Record<string, number | null> = {};
    for (const r of res.rows) out[String(r.sku_id)] = nullableNum(r.qty);
    return out;
  }

  async queryList(filter: DispatchReferenceListFilter): Promise<DispatchReferenceListDto> {
    const targetHallId = filter.hallId && UUID_RE.test(filter.hallId) ? filter.hallId.toLowerCase() : null;
    const catId = filter.categoryId && UUID_RE.test(filter.categoryId) ? filter.categoryId.toLowerCase() : null;
    const kw = (filter.keyword ?? "").trim();
    const days = filter.days;
    const page = Math.max(1, Math.trunc(filter.page || 1));
    const pageSize = filter.pageSize === 20 || filter.pageSize === 100 ? filter.pageSize : 50;

    return runRepeatableReadSnapshot(this.pool, { assertActive: () => {}, label: "DispatchReferenceList" }, async (q) => {
    const src = await this.resolveSourceWarehouse(q);
    let targetHallName: string | null = null;
    if (targetHallId) {
      if (src.hallId && targetHallId === src.hallId.toLowerCase()) {
        throw new DispatchReferenceError("INVALID_HALL", "总仓所属营业厅不支持作为零售门店查询", 400);
      }
      const hr = await q(`SELECT name FROM naijue_erp.hall WHERE id = $1::uuid AND enabled = true`, [targetHallId]);
      if (!hr.rows[0]) throw new DispatchReferenceError("INVALID_HALL", "所选门店不存在或已停用", 404);
      targetHallName = String(hr.rows[0].name);
    }

    const aggRes = await q(
      `WITH ${fastZeroScopeCtes("p0.enabled = true AND ($4::uuid IS NULL OR p0.category_id = $4::uuid)")},
       retail_halls AS (
         SELECT id, name FROM naijue_erp.hall
         WHERE enabled = true AND ($1::uuid IS NULL OR id <> $1::uuid)
       ),
       wh_stock AS (
         SELECT s.product_id,
                SUM(ib.quantity)::numeric AS qty,
                BOOL_OR(
                  ib.quantity > 0
                  AND col.enabled = true
                  AND fit.enabled = true
                  AND EXISTS (
                    SELECT 1 FROM naijue_erp.size_group_member sgm
                    WHERE sgm.size_group_id = p2.size_group_id AND sgm.size_id = s.size_id
                  )
                ) AS has_dispatchable_sku
         FROM naijue_erp.inventory_balance ib
         JOIN naijue_erp.sku s ON s.id = ib.sku_id AND s.enabled = true
         JOIN naijue_erp.product p2 ON p2.id = s.product_id
         JOIN naijue_erp.color col ON col.id = s.color_id
         JOIN naijue_erp.fit fit ON fit.id = s.fit_id
         WHERE $2::uuid IS NOT NULL AND ib.warehouse_id = $2::uuid
         GROUP BY s.product_id
       ),
       store_stock_by_hall AS (
         SELECT product_id, hall_id,
                SUM(sku_qty)::numeric AS qty,
                BOOL_OR(sku_qty > 0) AS has_pos_sku
         FROM (
           SELECT s.product_id, w.hall_id, ib.sku_id, SUM(ib.quantity) AS sku_qty
           FROM naijue_erp.inventory_balance ib
           JOIN naijue_erp.warehouse w ON w.id = ib.warehouse_id AND w.enabled = true
           JOIN retail_halls rh ON rh.id = w.hall_id
           JOIN naijue_erp.sku s ON s.id = ib.sku_id AND s.enabled = true
           GROUP BY s.product_id, w.hall_id, ib.sku_id
         ) per_sku
         GROUP BY product_id, hall_id
       ),
       ${salesNetLinesCte("$3")},
       store_sales_by_hall AS (
         SELECT sn.product_id, sn.hall_id,
                SUM(sn.quantity)::numeric AS sold,
                SUM(sn.net_line_amt) AS net_amt,
                COUNT(*)::int AS sales_events
         FROM sales_net_lines sn
         JOIN retail_halls rh ON rh.id = sn.hall_id
         WHERE COALESCE(sn.is_gift, false) = false
         GROUP BY sn.product_id, sn.hall_id
       ),
       last_ship AS (
         SELECT s.product_id, MAX(th.business_date) AS last_ship_date
         FROM naijue_erp.transfer_header th
         JOIN naijue_erp.warehouse tw ON tw.id = th.to_warehouse_id
         JOIN retail_halls rh ON rh.id = tw.hall_id
         JOIN naijue_erp.warehouse fw ON fw.id = th.from_warehouse_id AND fw.hall_id <> tw.hall_id
         JOIN naijue_erp.transfer_line tl ON tl.transfer_id = th.id AND tl.is_current = true
         JOIN naijue_erp.sku s ON s.id = tl.sku_id
         WHERE th.status = 'APPROVED'
           AND tl.quantity > 0
         GROUP BY s.product_id
       ),
       store_ever_sold AS (
         SELECT DISTINCT s.product_id
         FROM naijue_erp.sales_header sh
         JOIN naijue_erp.sales_line sl ON sl.sales_id = sh.id AND sl.is_current = true
         JOIN naijue_erp.sku s ON s.id = sl.sku_id
         WHERE $6::uuid IS NOT NULL
           AND sh.status = 'APPROVED'
           AND sh.hall_id = $6::uuid
       ),
       prod_base AS (
         SELECT p.id AS product_id, p.product_code, p.name AS product_name,
                pc.name AS category_name, p.purchase_price,
                COALESCE(ws.qty, 0)::numeric AS wh_stock,
                COALESCE(ws.has_dispatchable_sku, false) AS wh_can_dispatch,
                COALESCE(ss_all.all_store_stock, 0)::numeric AS all_store_stock,
                COALESCE(sl_all.sold, 0)::numeric AS sold,
                COALESCE(sl_all.sold_halls, 0)::int AS sold_halls,
                CASE WHEN COALESCE(sl_all.sold, 0) > 0
                     THEN ROUND(sl_all.net_amt / sl_all.sold::numeric, 1)
                     ELSE NULL END AS avg_price,
                sl_all.net_amt AS net_amt_exact,
                COALESCE(sl_all.net_amt, 0) AS net_amt_rank,
                ls.last_ship_date,
                CASE WHEN ls.last_ship_date IS NOT NULL
                     THEN ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date - ls.last_ship_date)::int
                     ELSE NULL END AS days_since_ship,
                CASE WHEN $6::uuid IS NOT NULL THEN COALESCE(ss_one.qty, 0)::numeric ELSE NULL END AS store_known_stock,
                CASE
                  WHEN $6::uuid IS NULL THEN NULL
                  WHEN NOT EXISTS (SELECT 1 FROM naijue_erp.warehouse w2 WHERE w2.hall_id = $6::uuid AND w2.enabled = true) THEN NULL
                  WHEN EXISTS (
                    SELECT 1
                    FROM naijue_erp.sku s2
                    JOIN naijue_erp.warehouse w2 ON w2.hall_id = $6::uuid AND w2.enabled = true
                    LEFT JOIN naijue_erp.inventory_balance ib2 ON ib2.warehouse_id = w2.id AND ib2.sku_id = s2.id
                    WHERE s2.product_id = p.id AND s2.enabled = true AND ib2.sku_id IS NULL
                      AND ${isNotExplicitZeroSql("w2.id", "s2.id")}
                  ) THEN NULL
                  ELSE COALESCE(ss_one.qty, 0)::numeric
                END AS store_stock,
                CASE WHEN $6::uuid IS NOT NULL THEN COALESCE(sl_one.sold, 0)::numeric ELSE NULL END AS store_sold,
                CASE WHEN $6::uuid IS NOT NULL THEN COALESCE(sl_one.sales_events, 0)::int ELSE NULL END AS store_sales_events,
                ($6::uuid IS NOT NULL AND COALESCE(ss_one.has_pos_sku, false)) AS store_has_pos_sku,
                ($6::uuid IS NOT NULL AND ss_ever.product_id IS NOT NULL) AS store_ever_sold,
                CASE WHEN $6::uuid IS NOT NULL AND COALESCE(sl_one.sold, 0) > 0
                     THEN ROUND(sl_one.net_amt / sl_one.sold::numeric, 1)
                     ELSE NULL END AS store_avg_price,
                CASE WHEN $6::uuid IS NOT NULL AND COALESCE(sl_one.sold, 0) > 0
                     THEN sl_one.net_amt
                     ELSE NULL END AS store_net_amt_exact,
                CASE WHEN $6::uuid IS NOT NULL AND COALESCE(sl_one.sold, 0) > 0 AND COALESCE(sl_all.sold, 0) > 0
                     THEN (sl_one.net_amt * sl_all.sold::numeric - sl_all.net_amt * sl_one.sold::numeric) / (sl_one.sold::numeric * sl_all.sold::numeric)
                     ELSE NULL END AS raw_price_diff
         FROM naijue_erp.product p
         LEFT JOIN naijue_erp.product_category pc ON pc.id = p.category_id
         LEFT JOIN wh_stock ws ON ws.product_id = p.id
         LEFT JOIN (
           SELECT product_id, SUM(qty)::numeric AS all_store_stock
           FROM store_stock_by_hall GROUP BY product_id
         ) ss_all ON ss_all.product_id = p.id
         LEFT JOIN (
           SELECT product_id, SUM(sold)::numeric AS sold, SUM(net_amt) AS net_amt,
                  COUNT(*) FILTER (WHERE sold > 0)::int AS sold_halls
           FROM store_sales_by_hall GROUP BY product_id
         ) sl_all ON sl_all.product_id = p.id
         LEFT JOIN last_ship ls ON ls.product_id = p.id
         LEFT JOIN store_stock_by_hall ss_one ON $6::uuid IS NOT NULL AND ss_one.product_id = p.id AND ss_one.hall_id = $6::uuid
         LEFT JOIN store_sales_by_hall sl_one ON $6::uuid IS NOT NULL AND sl_one.product_id = p.id AND sl_one.hall_id = $6::uuid
         LEFT JOIN store_ever_sold ss_ever ON $6::uuid IS NOT NULL AND ss_ever.product_id = p.id
         WHERE p.enabled = true AND p.deleted_at IS NULL
           AND ($4::uuid IS NULL OR p.category_id = $4::uuid)
           AND ($5::text = '' OR p.product_code ILIKE '%' || $5::text || '%' OR p.name ILIKE '%' || $5::text || '%')
           AND ($7::boolean = false OR COALESCE(ws.has_dispatchable_sku, false) = true)
       )
       SELECT * FROM prod_base`,
      [src.hallId, src.warehouseId, days, catId, kw, targetHallId, filter.inStockOnly],
    );

    const allRows = aggRes.rows;

    const isGood = (r: Record<string, unknown>) => num(r.sold) >= 1;
    const isBad = (r: Record<string, unknown>) => {
      const press = num(r.all_store_stock);
      const sold = num(r.sold);
      const dss = nullableNum(r.days_since_ship);
      return press >= 15 && sold <= 3 && (dss === null || dss >= 30);
    };
    // 「本店已有实绩」与「本店无货无销好货」仅依赖不可变的销货门店归属（sales_header.hall_id）与当前库存，不依赖可改隶的仓库历史调拨
    const isStoreExisting = (r: Record<string, unknown>) =>
      num(r.store_sold) > 0
      || num(r.store_known_stock) > 0
      || Boolean(r.store_has_pos_sku)
      || num(r.store_sales_events) > 0
      || Boolean(r.store_ever_sold);
    const isStoreUnpushed = (r: Record<string, unknown>) => {
      const stStock = nullableNum(r.store_stock);
      const stSold = num(r.store_sold);
      const stEvents = num(r.store_sales_events);
      const otherSold = num(r.sold) - stSold;
      return stStock === 0 && !r.store_has_pos_sku && stSold === 0 && stEvents === 0 && !r.store_ever_sold && otherSold >= 5;
    };

    let primaryCount = 0;
    let secondaryCount = 0;
    let filtered: Record<string, unknown>[];

    if (!targetHallId) {
      const goodRows = allRows.filter(isGood);
      const badRows = allRows.filter(isBad);
      primaryCount = goodRows.length;
      secondaryCount = badRows.length;
      filtered = filter.tab === "bad" ? badRows : goodRows;
    } else {
      const existingRows = allRows.filter(isStoreExisting);
      const unpushedRows = allRows.filter(isStoreUnpushed);
      primaryCount = existingRows.length;
      secondaryCount = unpushedRows.length;
      filtered = filter.tab === "unpushed" ? unpushedRows : existingRows;
    }

    // 排序（所有分支均以 product_id 作为唯一兜底排序键，避免跨页重复或遗漏）
    filtered.sort((a, b) => {
      const tie = String(a.product_id).localeCompare(String(b.product_id));
      if (!targetHallId && filter.tab === "bad") {
        return compareDecimalDesc(a.all_store_stock, b.all_store_stock) || compareDecimalDesc(b.sold, a.sold) || tie;
      }
      if (targetHallId && filter.tab === "existing") {
        if (filter.sortBy === "storeStock") return compareDecimalDesc(a.store_known_stock, b.store_known_stock) || compareDecimalDesc(a.store_sold, b.store_sold) || tie;
        if (filter.sortBy === "priceDiff") {
          const sa = makeAvgRational(a.store_net_amt_exact, a.store_sold);
          const aa = makeAvgRational(a.net_amt_exact, a.sold);
          const sb = makeAvgRational(b.store_net_amt_exact, b.store_sold);
          const ab = makeAvgRational(b.net_amt_exact, b.sold);
          const da = sa && aa ? subRational(sa, aa) : null;
          const db = sb && ab ? subRational(sb, ab) : null;
          return compareRationalDesc(da, db) || compareDecimalDesc(a.store_sold, b.store_sold) || tie;
        }
        if (filter.sortBy === "avgPrice") {
          return compareRationalDesc(
            makeAvgRational(a.store_net_amt_exact, a.store_sold),
            makeAvgRational(b.store_net_amt_exact, b.store_sold),
          ) || tie;
        }
        return compareDecimalDesc(a.store_sold, b.store_sold) || compareDecimalDesc(a.store_known_stock, b.store_known_stock) || tie;
      }
      if (filter.sortBy === "sold") return compareDecimalDesc(a.sold, b.sold) || compareDecimalDesc(a.net_amt_rank, b.net_amt_rank) || tie;
      if (filter.sortBy === "avgPrice") {
        return compareRationalDesc(
          makeAvgRational(a.net_amt_exact, a.sold),
          makeAvgRational(b.net_amt_exact, b.sold),
        ) || compareDecimalDesc(a.sold, b.sold) || tie;
      }
      return compareDecimalDesc(a.net_amt_rank, b.net_amt_rank) || compareDecimalDesc(a.sold, b.sold) || tie;
    });

    const total = filtered.length;
    const offset = (page - 1) * pageSize;
    const pageRows = filtered.slice(offset, offset + pageSize);

    // 仅为当前页商品批量补查总仓覆盖完整性及各店排行（避免全量 2000+ 款扫描聚合）
    const pageProductIds = pageRows.map(r => String(r.product_id));
    const whUnknownByPid = new Set<string>();
    const unknownStoreByPid = new Set<string>();
    if (pageProductIds.length > 0) {
      // 对当前页商品在单条查询中批量检查总仓与全部启用门店的库存覆盖完整性
      const covRes = await q(
        `WITH ${fastZeroScopeCtes("p0.id = ANY($2::uuid[])")},
         retail_halls AS (
           SELECT id FROM naijue_erp.hall
           WHERE enabled = true AND ($1::uuid IS NULL OR id <> $1::uuid)
         )
         SELECT pid AS product_id,
                (
                  $3::uuid IS NULL
                  OR EXISTS (
                    SELECT 1
                    FROM naijue_erp.sku s2
                    LEFT JOIN naijue_erp.inventory_balance ib2 ON ib2.warehouse_id = $3::uuid AND ib2.sku_id = s2.id
                    WHERE s2.product_id = pid AND s2.enabled = true AND ib2.sku_id IS NULL
                      AND ${isNotExplicitZeroSql("$3::uuid", "s2.id")}
                  )
                ) AS wh_has_unknown,
                (
                  EXISTS (
                    SELECT 1 FROM retail_halls rh
                    WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.warehouse w2 WHERE w2.hall_id = rh.id AND w2.enabled = true)
                  )
                  OR EXISTS (
                    SELECT 1
                    FROM retail_halls rh
                    JOIN naijue_erp.warehouse w2 ON w2.hall_id = rh.id AND w2.enabled = true
                    JOIN naijue_erp.sku s2 ON s2.product_id = pid AND s2.enabled = true
                    LEFT JOIN naijue_erp.inventory_balance ib2 ON ib2.warehouse_id = w2.id AND ib2.sku_id = s2.id
                    WHERE ib2.sku_id IS NULL
                      AND ${isNotExplicitZeroSql("w2.id", "s2.id")}
                  )
                ) AS has_unknown
         FROM unnest($2::uuid[]) AS pid`,
        [src.hallId, pageProductIds, src.warehouseId],
      );
      for (const r of covRes.rows) {
        if (r.wh_has_unknown) whUnknownByPid.add(String(r.product_id));
        if (r.has_unknown) unknownStoreByPid.add(String(r.product_id));
      }
    }

    const topByProduct = new Map<string, {
      topSold: DispatchTopStoreDto[];
      topPrice: DispatchTopStoreDto[];
      topPress: DispatchTopStoreDto[];
      hasUnknownStoreStock: boolean;
    }>();

    if (!targetHallId && pageProductIds.length > 0) {
      const detailRes = await q(
        `WITH ${fastZeroScopeCtes("p0.id = ANY($2::uuid[])")},
         retail_halls AS (
           SELECT id, name FROM naijue_erp.hall
           WHERE enabled = true AND ($1::uuid IS NULL OR id <> $1::uuid)
         ),
         st_stock AS (
           SELECT product_id, hall_id, SUM(sku_qty)::numeric AS qty, BOOL_OR(sku_qty > 0) AS has_pos_sku
           FROM (
             SELECT s.product_id, w.hall_id, ib.sku_id, SUM(ib.quantity) AS sku_qty
             FROM naijue_erp.inventory_balance ib
             JOIN naijue_erp.warehouse w ON w.id = ib.warehouse_id AND w.enabled = true
             JOIN retail_halls rh ON rh.id = w.hall_id
             JOIN naijue_erp.sku s ON s.id = ib.sku_id AND s.enabled = true
             WHERE s.product_id = ANY($2::uuid[])
             GROUP BY s.product_id, w.hall_id, ib.sku_id
           ) per_sku
           GROUP BY product_id, hall_id
         ),
         ${salesNetLinesCte("$3")},
         st_sales AS (
           SELECT sn.product_id, sn.hall_id,
                  SUM(sn.quantity)::numeric AS sold,
                  SUM(sn.net_line_amt) AS net_amt
           FROM sales_net_lines sn
           JOIN retail_halls rh ON rh.id = sn.hall_id
           WHERE COALESCE(sn.is_gift, false) = false
             AND sn.product_id = ANY($2::uuid[])
           GROUP BY sn.product_id, sn.hall_id
         ),
         pairs AS (
           SELECT product_id, hall_id FROM st_stock
           UNION
           SELECT product_id, hall_id FROM st_sales
         )
         SELECT pr.product_id,
                rh.id AS hall_id, rh.name AS hall_name,
                COALESCE(sl.sold, 0)::numeric AS sold,
                COALESCE(ss.qty, 0)::numeric AS known_stock,
                CASE
                  WHEN NOT EXISTS (SELECT 1 FROM naijue_erp.warehouse w2 WHERE w2.hall_id = rh.id AND w2.enabled = true) THEN NULL
                  WHEN EXISTS (
                    SELECT 1
                    FROM naijue_erp.sku s2
                    JOIN naijue_erp.warehouse w2 ON w2.hall_id = rh.id AND w2.enabled = true
                    LEFT JOIN naijue_erp.inventory_balance ib2 ON ib2.warehouse_id = w2.id AND ib2.sku_id = s2.id
                    WHERE s2.product_id = pr.product_id AND s2.enabled = true AND ib2.sku_id IS NULL
                      AND ${isNotExplicitZeroSql("w2.id", "s2.id")}
                  ) THEN NULL
                  ELSE COALESCE(ss.qty, 0)::numeric
                END AS stock,
                COALESCE(ss.has_pos_sku, false) AS has_pos_sku,
                CASE WHEN COALESCE(sl.sold, 0) > 0 THEN ROUND(sl.net_amt / sl.sold::numeric, 1) ELSE NULL END AS avg_price,
                sl.net_amt AS net_amt_exact
         FROM pairs pr
         JOIN retail_halls rh ON rh.id = pr.hall_id
         LEFT JOIN st_stock ss ON ss.product_id = pr.product_id AND ss.hall_id = pr.hall_id
         LEFT JOIN st_sales sl ON sl.product_id = pr.product_id AND sl.hall_id = pr.hall_id
         WHERE COALESCE(sl.sold, 0) > 0 OR COALESCE(ss.qty, 0) > 0`,
        [src.hallId, pageProductIds, days],
      );

      type TopStoreCandidate = DispatchTopStoreDto & {
        readonly _knownStock: number;
        readonly _rawSold: unknown;
        readonly _rawStock: unknown;
        readonly _rawKnownStock: unknown;
        readonly _avgRat: Rational | null;
      };
      const byP = new Map<string, TopStoreCandidate[]>();
      for (const r of detailRes.rows) {
        if (!r.hall_id || !r.hall_name) continue;
        const pid = String(r.product_id);
        let arr = byP.get(pid);
        if (!arr) { arr = []; byP.set(pid, arr); }
        const stock = nullableNum(r.stock);
        const knownStock = num(r.known_stock);
        const avgRat = makeAvgRational(r.net_amt_exact, r.sold);
        const avgRounded = roundRational1Decimal(avgRat);
        arr.push({
          hallId: String(r.hall_id),
          hallName: String(r.hall_name),
          sold: num(r.sold),
          soldText: intText(r.sold),
          stock,
          stockText: nullableIntText(r.stock),
          ...(stock === null && knownStock > 0 ? { knownStock, knownStockText: intText(r.known_stock) } : {}),
          ...(r.has_pos_sku ? { hasPosSku: true } : {}),
          avgPrice: avgRounded?.value ?? null,
          avgPriceText: avgRounded?.text ?? null,
          _knownStock: knownStock,
          _rawSold: r.sold,
          _rawStock: r.stock,
          _rawKnownStock: r.known_stock,
          _avgRat: avgRat,
        });
      }

      const cmpStockAsc = (a: unknown, b: unknown): number => {
        const aNull = a === null || a === undefined || a === "";
        const bNull = b === null || b === undefined || b === "";
        if (aNull && bNull) return 0;
        if (aNull) return 1;
        if (bNull) return -1;
        return compareDecimalDesc(b, a);
      };

      for (const pid of pageProductIds) {
        const list = byP.get(pid) ?? [];
        const strip = ({ _knownStock: _1, _rawSold: _2, _rawStock: _3, _rawKnownStock: _4, _avgRat: _5, ...dto }: TopStoreCandidate): DispatchTopStoreDto => dto;
        const topSold = [...list].filter(s => s.sold > 0).sort((a, b) => compareDecimalDesc(a._rawSold, b._rawSold) || cmpStockAsc(a._rawStock, b._rawStock)).slice(0, 2).map(strip);
        const topPrice = [...list].filter(s => s.sold >= 2 && s._avgRat !== null).sort((a, b) => compareRationalDesc(a._avgRat, b._avgRat) || compareDecimalDesc(a._rawSold, b._rawSold)).slice(0, 2).map(strip);
        const topPress = [...list].filter(s => s._knownStock > 0).sort((a, b) => compareDecimalDesc(a._rawKnownStock, b._rawKnownStock) || compareDecimalDesc(b._rawSold, a._rawSold)).slice(0, 2).map(strip);
        const hasUnknownStoreStock = unknownStoreByPid.has(pid) || list.some(s => s.stock === null);
        topByProduct.set(pid, { topSold, topPrice, topPress, hasUnknownStoreStock });
      }
    }

    const items: DispatchReferenceItemDto[] = pageRows.map(r => {
      const pid = String(r.product_id);
      const top = topByProduct.get(pid);
      const stAvgRat = makeAvgRational(r.store_net_amt_exact, r.store_sold);
      const allAvgRat = makeAvgRational(r.net_amt_exact, r.sold);
      const avgRounded = roundRational1Decimal(allAvgRat);
      const stAvgRounded = roundRational1Decimal(stAvgRat);
      const diffRat = stAvgRat && allAvgRat ? subRational(stAvgRat, allAvgRat) : null;
      const rawDiff = nullableNum(r.raw_price_diff);
      const priceDiff = diffRat !== null && rawDiff !== null
        ? (() => {
            const absNum = diffRat.num < 0n ? -diffRat.num : diffRat.num;
            // 用精确有理数分子分母判定是否达到 ±¥15 阈值，防止 15 - ε 转 Number 时误进位成 15
            if (absNum < 15n * diffRat.den) return 0;
            return rawDiff;
          })()
        : null;
      const priceDiffText = diffRat !== null && rawDiff !== null
        ? (() => {
            const absNum = diffRat.num < 0n ? -diffRat.num : diffRat.num;
            if (absNum < 15n * diffRat.den) return "0";
            return `${diffRat.num < 0n ? "-" : "+"}¥${roundRationalIntAbs(diffRat)}`;
          })()
        : null;
      return {
        productId: pid,
        productCode: String(r.product_code),
        productName: String(r.product_name),
        categoryName: r.category_name ? String(r.category_name) : null,
        whStock: num(r.wh_stock),
        whStockText: intText(r.wh_stock),
        ...(whUnknownByPid.has(pid) ? { whStockPartial: true } : {}),
        whCanDispatch: Boolean(r.wh_can_dispatch),
        allStoreStock: num(r.all_store_stock),
        allStoreStockText: intText(r.all_store_stock),
        ...((top?.hasUnknownStoreStock || unknownStoreByPid.has(pid)) ? { allStoreStockPartial: true } : {}),
        sold: num(r.sold),
        soldText: intText(r.sold),
        soldHalls: num(r.sold_halls),
        purchasePrice: nullableNum(r.purchase_price),
        purchasePriceText: nullableMoney2Text(r.purchase_price),
        avgPrice: avgRounded?.value ?? null,
        avgPriceText: avgRounded?.text ?? null,
        lastShipDate: dateStr(r.last_ship_date),
        daysSinceShip: nullableNum(r.days_since_ship),
        topSoldStores: top?.topSold ?? [],
        topPriceStores: top?.topPrice ?? [],
        topPressStores: top?.topPress ?? [],
        storeStock: nullableNum(r.store_stock),
        storeStockText: nullableIntText(r.store_stock),
        ...(r.store_has_pos_sku ? { storeHasPosSku: true } : {}),
        storeSold: nullableNum(r.store_sold),
        storeSoldText: nullableIntText(r.store_sold),
        storeAvgPrice: stAvgRounded?.value ?? null,
        storeAvgPriceText: stAvgRounded?.text ?? null,
        priceDiff,
        priceDiffText,
      };
    });

    return {
      mode: targetHallId ? "STORE" : "ALL",
      hallId: targetHallId,
      hallName: targetHallName,
      tab: filter.tab,
      days,
      primaryCount,
      secondaryCount,
      total,
      page,
      pageSize,
      items,
    };
    });
  }

  async getProductHalls(productId: string, days: DispatchDays): Promise<DispatchProductHallsDto | null> {
    if (!UUID_RE.test(productId)) return null;
    return runRepeatableReadSnapshot(this.pool, { assertActive: () => {}, label: "DispatchProductHalls" }, async (q) => {
    const src = await this.resolveSourceWarehouse(q);
    const pRes = await q(
      `WITH ${fastZeroScopeCtes("p0.id = $1::uuid")}
       SELECT p.id, p.product_code, p.name, pc.name AS category_name, p.purchase_price,
              COALESCE((
                SELECT SUM(ib.quantity)::numeric
                FROM naijue_erp.inventory_balance ib
                JOIN naijue_erp.sku s ON s.id = ib.sku_id AND s.enabled = true
                WHERE s.product_id = p.id AND $2::uuid IS NOT NULL AND ib.warehouse_id = $2::uuid
              ), 0) AS wh_stock,
              EXISTS (
                SELECT 1
                FROM naijue_erp.inventory_balance ib
                JOIN naijue_erp.sku s ON s.id = ib.sku_id AND s.enabled = true
                JOIN naijue_erp.color col ON col.id = s.color_id AND col.enabled = true
                JOIN naijue_erp.fit fit ON fit.id = s.fit_id AND fit.enabled = true
                WHERE s.product_id = p.id
                  AND $2::uuid IS NOT NULL
                  AND ib.warehouse_id = $2::uuid
                  AND ib.quantity > 0
                  AND EXISTS (
                    SELECT 1 FROM naijue_erp.size_group_member sgm
                    WHERE sgm.size_group_id = p.size_group_id AND sgm.size_id = s.size_id
                  )
              ) AS wh_can_dispatch,
              (
                $2::uuid IS NULL
                OR EXISTS (
                  SELECT 1
                  FROM naijue_erp.sku s2
                  LEFT JOIN naijue_erp.inventory_balance ib2 ON ib2.warehouse_id = $2::uuid AND ib2.sku_id = s2.id
                  WHERE s2.product_id = p.id AND s2.enabled = true AND ib2.sku_id IS NULL
                    AND ${isNotExplicitZeroSql("$2::uuid", "s2.id")}
                )
              ) AS wh_has_unknown,
              (
                EXISTS (
                  SELECT 1 FROM naijue_erp.hall rh2
                  WHERE rh2.enabled = true AND ($3::uuid IS NULL OR rh2.id <> $3::uuid)
                    AND NOT EXISTS (SELECT 1 FROM naijue_erp.warehouse w2 WHERE w2.hall_id = rh2.id AND w2.enabled = true)
                )
                OR EXISTS (
                  SELECT 1
                  FROM naijue_erp.hall rh2
                  JOIN naijue_erp.warehouse w2 ON w2.hall_id = rh2.id AND w2.enabled = true
                  JOIN naijue_erp.sku s2 ON s2.product_id = p.id AND s2.enabled = true
                  LEFT JOIN naijue_erp.inventory_balance ib2 ON ib2.warehouse_id = w2.id AND ib2.sku_id = s2.id
                  WHERE rh2.enabled = true AND ($3::uuid IS NULL OR rh2.id <> $3::uuid)
                    AND ib2.sku_id IS NULL
                    AND ${isNotExplicitZeroSql("w2.id", "s2.id")}
                )
              ) AS any_retail_unknown
       FROM naijue_erp.product p
       LEFT JOIN naijue_erp.product_category pc ON pc.id = p.category_id
       WHERE p.id = $1::uuid AND p.deleted_at IS NULL`,
      [productId, src.warehouseId, src.hallId],
    );
    const p = pRes.rows[0];
    if (!p) return null;

    const hRes = await q(
      `WITH ${fastZeroScopeCtes("p0.id = $2::uuid")},
       retail_halls AS (
         SELECT h.id, h.name,
                COALESCE(dw.id, (
                  SELECT w.id FROM naijue_erp.warehouse w
                  WHERE w.hall_id = h.id AND w.enabled = true
                  ORDER BY w.name ASC LIMIT 1
                )) AS default_warehouse_id
         FROM naijue_erp.hall h
         LEFT JOIN naijue_erp.warehouse dw ON dw.id = h.default_sales_warehouse_id AND dw.enabled = true
         WHERE h.enabled = true AND ($1::uuid IS NULL OR h.id <> $1::uuid)
       ),
       st_stock AS (
         SELECT hall_id, SUM(sku_qty)::numeric AS qty, BOOL_OR(sku_qty > 0) AS has_pos_sku
         FROM (
           SELECT w.hall_id, ib.sku_id, SUM(ib.quantity) AS sku_qty
           FROM naijue_erp.inventory_balance ib
           JOIN naijue_erp.warehouse w ON w.id = ib.warehouse_id AND w.enabled = true
           JOIN retail_halls rh ON rh.id = w.hall_id
           JOIN naijue_erp.sku s ON s.id = ib.sku_id AND s.enabled = true
           WHERE s.product_id = $2::uuid
           GROUP BY w.hall_id, ib.sku_id
         ) per_sku
         GROUP BY hall_id
       ),
       ${salesNetLinesCte("$3")},
       st_sales AS (
         SELECT sn.hall_id,
                SUM(sn.quantity)::numeric AS sold,
                SUM(sn.net_line_amt) AS net_amt
         FROM sales_net_lines sn
         JOIN retail_halls rh ON rh.id = sn.hall_id
         WHERE COALESCE(sn.is_gift, false) = false
           AND sn.product_id = $2::uuid
         GROUP BY sn.hall_id
       )
       SELECT rh.id AS hall_id, rh.name AS hall_name, rh.default_warehouse_id,
              COALESCE(sl.sold, 0)::numeric AS sold,
              COALESCE(ss.qty, 0)::numeric AS known_stock,
              (ss.qty IS NOT NULL) AS has_known_stock,
              CASE
                WHEN NOT EXISTS (SELECT 1 FROM naijue_erp.warehouse w2 WHERE w2.hall_id = rh.id AND w2.enabled = true) THEN NULL
                WHEN EXISTS (
                  SELECT 1
                  FROM naijue_erp.sku s2
                  JOIN naijue_erp.warehouse w2 ON w2.hall_id = rh.id AND w2.enabled = true
                  LEFT JOIN naijue_erp.inventory_balance ib2 ON ib2.warehouse_id = w2.id AND ib2.sku_id = s2.id
                  WHERE s2.product_id = $2::uuid AND s2.enabled = true AND ib2.sku_id IS NULL
                    AND ${isNotExplicitZeroSql("w2.id", "s2.id")}
                ) THEN NULL
                ELSE COALESCE(ss.qty, 0)::numeric
              END AS stock,
              COALESCE(ss.has_pos_sku, false) AS has_pos_sku,
              COALESCE(sl.net_amt, 0) AS net_amt,
              SUM(COALESCE(sl.net_amt, 0)) OVER () AS total_net_amt,
              CASE WHEN COALESCE(sl.sold, 0) > 0 THEN sl.net_amt / sl.sold ELSE NULL END AS raw_avg_price,
              SUM(COALESCE(sl.sold, 0)) OVER () AS total_sold,
              SUM(COALESCE(ss.qty, 0)) OVER () AS total_stock,
              (
                EXISTS (
                  SELECT 1 FROM retail_halls rh2
                  WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.warehouse w2 WHERE w2.hall_id = rh2.id AND w2.enabled = true)
                )
                OR EXISTS (
                  SELECT 1
                  FROM retail_halls rh2
                  JOIN naijue_erp.warehouse w2 ON w2.hall_id = rh2.id AND w2.enabled = true
                  JOIN naijue_erp.sku s2 ON s2.product_id = $2::uuid AND s2.enabled = true
                  LEFT JOIN naijue_erp.inventory_balance ib2 ON ib2.warehouse_id = w2.id AND ib2.sku_id = s2.id
                  WHERE ib2.sku_id IS NULL
                    AND ${isNotExplicitZeroSql("w2.id", "s2.id")}
                )
              ) AS any_retail_unknown
       FROM retail_halls rh
       LEFT JOIN st_stock ss ON ss.hall_id = rh.id
       LEFT JOIN st_sales sl ON sl.hall_id = rh.id
       ORDER BY COALESCE(sl.sold, 0) DESC, COALESCE(ss.qty, 0) DESC, rh.name ASC`,
      [src.hallId, productId, days],
    );

    const totalSold = hRes.rows[0] ? num(hRes.rows[0].total_sold) : 0;
    const totalStock = hRes.rows[0] ? num(hRes.rows[0].total_stock) : 0;
    let soldHalls = 0;
    let hasUnknownStock = Boolean(p.any_retail_unknown || hRes.rows[0]?.any_retail_unknown);
    const allAvgRounded = hRes.rows[0] ? roundRational1Decimal(makeAvgRational(hRes.rows[0].total_net_amt, hRes.rows[0].total_sold)) : null;
    const stores: DispatchProductHallsDto["stores"][number][] = [];
    for (const r of hRes.rows) {
      const sold = num(r.sold);
      const knownStock = num(r.known_stock);
      const stock = nullableNum(r.stock);
      const avgRounded = roundRational1Decimal(makeAvgRational(r.net_amt, r.sold));
      if (stock === null) hasUnknownStock = true;
      if (sold > 0) soldHalls++;
      stores.push({
        hallId: String(r.hall_id),
        hallName: String(r.hall_name),
        defaultWarehouseId: r.default_warehouse_id ? String(r.default_warehouse_id) : null,
        sold,
        soldText: intText(r.sold),
        stock,
        stockText: nullableIntText(r.stock),
        ...(stock === null && knownStock > 0 ? { knownStock, knownStockText: intText(r.known_stock) } : {}),
        ...(r.has_pos_sku ? { hasPosSku: true } : {}),
        avgPrice: avgRounded?.value ?? null,
        avgPriceText: avgRounded?.text ?? null,
        rawAvgPrice: nullableNum(r.raw_avg_price),
      });
    }

    // 用精确有理数/小数字符串预计算 28 店均价、销量与库存名次（同值同排名），避免前端转 Number 丢失精度
    const pricedEntries = hRes.rows
      .map(r => ({ hallId: String(r.hall_id), rat: makeAvgRational(r.net_amt, r.sold) }))
      .filter((x): x is { hallId: string; rat: Rational } => x.rat !== null)
      .sort((a, b) => compareRationalDesc(a.rat, b.rat));
    const priceRankByHall = new Map<string, number>();
    let curRank = 0;
    for (let i = 0; i < pricedEntries.length; i += 1) {
      if (i > 0 && compareRationalDesc(pricedEntries[i - 1]!.rat, pricedEntries[i]!.rat) !== 0) {
        curRank = i;
      }
      priceRankByHall.set(pricedEntries[i]!.hallId, curRank);
    }

    const soldEntries = hRes.rows
      .map(r => ({ hallId: String(r.hall_id), rawSold: r.sold }))
      .sort((a, b) => compareDecimalDesc(a.rawSold, b.rawSold));
    const soldRankByHall = new Map<string, number>();
    let curSoldRank = 0;
    for (let i = 0; i < soldEntries.length; i += 1) {
      if (i > 0 && compareDecimalDesc(soldEntries[i - 1]!.rawSold, soldEntries[i]!.rawSold) !== 0) {
        curSoldRank = i;
      }
      soldRankByHall.set(soldEntries[i]!.hallId, curSoldRank);
    }

    const stockEntries = hRes.rows
      .map(r => {
        const hasExactStock = r.stock !== null && r.stock !== undefined && r.stock !== "";
        const hasPositivePartial = Boolean(r.has_known_stock) && compareDecimalDesc(r.known_stock, "0") < 0;
        if (!hasExactStock && !hasPositivePartial) return null;
        const rawStock = hasExactStock ? r.stock : r.known_stock;
        return { hallId: String(r.hall_id), rawStock };
      })
      .filter((x): x is { hallId: string; rawStock: unknown } => x !== null)
      .sort((a, b) => compareDecimalDesc(a.rawStock, b.rawStock));
    const stockRankByHall = new Map<string, number>();
    let curStockRank = 0;
    for (let i = 0; i < stockEntries.length; i += 1) {
      if (i > 0 && compareDecimalDesc(stockEntries[i - 1]!.rawStock, stockEntries[i]!.rawStock) !== 0) {
        curStockRank = i;
      }
      stockRankByHall.set(stockEntries[i]!.hallId, curStockRank);
    }

    const rankedStores = stores.map(s => ({
      ...s,
      priceRank: priceRankByHall.get(s.hallId) ?? null,
      soldRank: soldRankByHall.get(s.hallId) ?? null,
      stockRank: stockRankByHall.get(s.hallId) ?? null,
    }));

    return {
      productId: String(p.id),
      productCode: String(p.product_code),
      productName: String(p.name),
      categoryName: p.category_name ? String(p.category_name) : null,
      whStock: num(p.wh_stock),
      whStockText: intText(p.wh_stock),
      ...(p.wh_has_unknown ? { whStockPartial: true } : {}),
      whCanDispatch: Boolean(p.wh_can_dispatch),
      allStoreStock: totalStock,
      allStoreStockText: hRes.rows[0] ? intText(hRes.rows[0].total_stock) : "0",
      ...(hasUnknownStock ? { allStoreStockPartial: true } : {}),
      sold: totalSold,
      soldText: hRes.rows[0] ? intText(hRes.rows[0].total_sold) : "0",
      soldHalls,
      purchasePrice: nullableNum(p.purchase_price),
      purchasePriceText: nullableMoney2Text(p.purchase_price),
      avgPrice: allAvgRounded?.value ?? null,
      avgPriceText: allAvgRounded?.text ?? null,
      stores: rankedStores,
    };
    });
  }

  async getSkuMatrix(hallId: string, productIds: readonly string[]): Promise<DispatchSkuMatrixResultDto | null> {
    if (!UUID_RE.test(hallId)) return null;
    hallId = hallId.toLowerCase();
    const validIds = [...new Set(productIds.filter(id => UUID_RE.test(id)).map(id => id.toLowerCase()))].slice(0, 200);
    const src = await this.resolveSourceWarehouse();
    if (src.hallId && hallId === src.hallId.toLowerCase()) return null;
    const hallRes = await this.query(
      `SELECT h.id, h.name, dw.id AS target_warehouse_id
       FROM naijue_erp.hall h
       LEFT JOIN naijue_erp.warehouse dw
         ON dw.id = h.default_sales_warehouse_id AND dw.enabled = true AND dw.hall_id = h.id
       WHERE h.id = $1::uuid AND h.enabled = true`,
      [hallId],
    );
    const hRow = hallRes.rows[0];
    if (!hRow) return null;
    const targetWarehouseId = hRow.target_warehouse_id ? String(hRow.target_warehouse_id) : null;

    if (validIds.length === 0) {
      return {
        hallId,
        hallName: String(hRow.name),
        targetWarehouseId,
        sourceWarehouseId: src.warehouseId,
        sourceWarehouseName: src.warehouseName,
        products: [],
      };
    }

    const res = await this.query(
      `WITH ${fastZeroScopeCtes("p0.id = ANY($1::uuid[])")},
       target_wh AS (
         SELECT id FROM naijue_erp.warehouse WHERE enabled = true AND hall_id = $3::uuid
       ),
       st_sku_stock AS (
         SELECT s.id AS sku_id,
                COUNT(tw.id)::int AS wh_count,
                BOOL_OR(ib.quantity IS NULL AND ${isNotExplicitZeroSql("tw.id", "s.id")}) AS has_unknown,
                COALESCE(SUM(ib.quantity), 0)::numeric AS qty
         FROM naijue_erp.sku s
         LEFT JOIN target_wh tw ON true
         LEFT JOIN naijue_erp.inventory_balance ib ON ib.warehouse_id = tw.id AND ib.sku_id = s.id
         WHERE s.product_id = ANY($1::uuid[]) AND s.enabled = true
         GROUP BY s.id
       )
       SELECT p.id AS product_id, p.product_code, p.name AS product_name, p.size_group_id,
              s.id AS sku_id, s.color_id, col.name AS color_name, s.fit_id, fit.name AS fit_name,
              sz.id AS size_id, sz.name AS size_name,
              COALESCE(sgm.display_order, 999)::int AS display_order,
              CASE
                WHEN ib_wh.quantity IS NOT NULL THEN ib_wh.quantity::numeric
                WHEN $2::uuid IS NOT NULL AND ${isExplicitZeroSql("$2::uuid", "s.id")} THEN 0::numeric
                ELSE NULL
              END AS wh_stock,
              CASE
                WHEN st.wh_count IS NULL OR st.wh_count = 0 OR COALESCE(st.has_unknown, false) THEN NULL
                ELSE st.qty
              END AS store_stock
       FROM naijue_erp.sku s
       JOIN naijue_erp.product p ON p.id = s.product_id
       JOIN naijue_erp.color col ON col.id = s.color_id
       LEFT JOIN naijue_erp.fit fit ON fit.id = s.fit_id
       JOIN naijue_erp.size sz ON sz.id = s.size_id
       LEFT JOIN naijue_erp.size_group_member sgm ON sgm.size_group_id = p.size_group_id AND sgm.size_id = s.size_id
       LEFT JOIN naijue_erp.inventory_balance ib_wh ON $2::uuid IS NOT NULL AND ib_wh.warehouse_id = $2::uuid AND ib_wh.sku_id = s.id
       LEFT JOIN st_sku_stock st ON st.sku_id = s.id
       WHERE s.product_id = ANY($1::uuid[])
         AND s.enabled = true AND p.enabled = true AND p.deleted_at IS NULL
         AND col.enabled = true AND fit.enabled = true AND sgm.size_id IS NOT NULL
       ORDER BY p.product_code ASC, col.name ASC, s.color_id ASC, fit.name ASC NULLS FIRST, s.fit_id ASC NULLS FIRST, display_order ASC, sz.name ASC, sz.id ASC`,
      [validIds, src.warehouseId, hallId],
    );

    const byProd = new Map<string, {
      productId: string;
      productCode: string;
      productName: string;
      sizeGroupId: string;
      sizeOrder: Map<string, { sizeName: string; order: number }>;
      rows: Map<string, { colorId: string; colorName: string; fitId: string | null; fitName: string | null; sizes: { skuId: string; sizeId: string; sizeName: string; displayOrder: number; whStock: number | null; whStockText: string | null; storeStock: number | null; storeStockText: string | null }[] }>;
    }>();

    for (const r of res.rows) {
      const pid = String(r.product_id);
      let entry = byProd.get(pid);
      if (!entry) {
        entry = {
          productId: pid,
          productCode: String(r.product_code),
          productName: String(r.product_name),
          sizeGroupId: String(r.size_group_id),
          sizeOrder: new Map(),
          rows: new Map(),
        };
        byProd.set(pid, entry);
      }
      const szId = String(r.size_id);
      const szName = String(r.size_name);
      const ord = num(r.display_order);
      const existingSz = entry.sizeOrder.get(szId);
      if (!existingSz || ord < existingSz.order) {
        entry.sizeOrder.set(szId, { sizeName: szName, order: ord });
      }
      const cid = String(r.color_id);
      const cn = String(r.color_name);
      const fid = r.fit_id ? String(r.fit_id) : null;
      const fn = r.fit_name ? String(r.fit_name) : null;
      const rk = `${cid}||${fid ?? ""}`;
      let row = entry.rows.get(rk);
      if (!row) {
        row = { colorId: cid, colorName: cn, fitId: fid, fitName: fn, sizes: [] };
        entry.rows.set(rk, row);
      }
      row.sizes.push({
        skuId: String(r.sku_id),
        sizeId: szId,
        sizeName: szName,
        displayOrder: ord,
        whStock: nullableNum(r.wh_stock),
        whStockText: nullableIntText(r.wh_stock),
        storeStock: nullableNum(r.store_stock),
        storeStockText: nullableIntText(r.store_stock),
      });
    }

    const products: DispatchProductSkuMatrixDto[] = validIds
      .map(id => byProd.get(id))
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .map(entry => {
        const sizeColumns = [...entry.sizeOrder.entries()]
          .sort((a, b) => a[1].order - b[1].order || a[1].sizeName.localeCompare(b[1].sizeName) || a[0].localeCompare(b[0]))
          .map(([sizeId, info]) => ({ sizeId, sizeName: info.sizeName }));
        const rows: DispatchSkuColorRowDto[] = [...entry.rows.values()];
        return {
          productId: entry.productId,
          productCode: entry.productCode,
          productName: entry.productName,
          sizeGroupId: entry.sizeGroupId,
          sizeColumns,
          rows,
        };
      });

    return {
      hallId,
      hallName: String(hRow.name),
      targetWarehouseId,
      sourceWarehouseId: src.warehouseId,
      sourceWarehouseName: src.warehouseName,
      products,
    };
  }

  async getReplenishmentHints(hallId: string, productIds: readonly string[], days: DispatchDays): Promise<readonly DispatchReplenishmentHintDto[]> {
    if (!UUID_RE.test(hallId)) return [];
    const validIds = [...new Set(productIds.filter(id => UUID_RE.test(id)))].slice(0, 200);
    if (!validIds.length) return [];
    const src = await this.resolveSourceWarehouse();

    const res = await this.query(
      `WITH ${fastZeroScopeCtes("p0.id = ANY($3::uuid[])")},
       retail_halls AS (
         SELECT id FROM naijue_erp.hall
         WHERE enabled = true AND ($1::uuid IS NULL OR id <> $1::uuid)
       ),
       st_stock AS (
         SELECT product_id, SUM(sku_qty)::numeric AS qty, BOOL_OR(sku_qty > 0) AS has_pos_sku
         FROM (
           SELECT s.product_id, ib.sku_id, SUM(ib.quantity) AS sku_qty
           FROM naijue_erp.inventory_balance ib
           JOIN naijue_erp.warehouse w ON w.id = ib.warehouse_id AND w.enabled = true AND w.hall_id = $2::uuid
           JOIN naijue_erp.sku s ON s.id = ib.sku_id AND s.enabled = true
           WHERE s.product_id = ANY($3::uuid[])
           GROUP BY s.product_id, ib.sku_id
         ) per_sku
         GROUP BY product_id
       ),
       ${salesNetLinesCte("$4")},
       st_sales AS (
         SELECT sn.product_id,
                SUM(sn.quantity)::numeric AS sold,
                SUM(sn.net_line_amt) AS net_amt
         FROM sales_net_lines sn
         WHERE sn.hall_id = $2::uuid
           AND COALESCE(sn.is_gift, false) = false
           AND sn.product_id = ANY($3::uuid[])
         GROUP BY sn.product_id
       ),
       all_sales AS (
         SELECT sn.product_id,
                SUM(sn.quantity)::numeric AS sold,
                SUM(sn.net_line_amt) AS net_amt
         FROM sales_net_lines sn
         JOIN retail_halls rh ON rh.id = sn.hall_id
         WHERE COALESCE(sn.is_gift, false) = false
           AND sn.product_id = ANY($3::uuid[])
         GROUP BY sn.product_id
       ),
       last_ship AS (
         SELECT s.product_id, MAX(th.business_date) AS last_ship_date
         FROM naijue_erp.transfer_header th
         JOIN naijue_erp.warehouse tw ON tw.id = th.to_warehouse_id AND tw.hall_id = $2::uuid
         JOIN naijue_erp.warehouse fw ON fw.id = th.from_warehouse_id AND fw.hall_id <> $2::uuid
         JOIN naijue_erp.transfer_line tl ON tl.transfer_id = th.id AND tl.is_current = true
         JOIN naijue_erp.sku s ON s.id = tl.sku_id
         WHERE th.status = 'APPROVED'
           AND tl.quantity > 0
           AND s.product_id = ANY($3::uuid[])
         GROUP BY s.product_id
       )
       SELECT pid AS product_id,
              COALESCE(sl.sold, 0)::numeric AS store_sold,
              CASE
                WHEN NOT EXISTS (SELECT 1 FROM naijue_erp.warehouse w2 WHERE w2.hall_id = $2::uuid AND w2.enabled = true) THEN NULL
                WHEN EXISTS (
                  SELECT 1
                  FROM naijue_erp.sku s2
                  JOIN naijue_erp.warehouse w2 ON w2.hall_id = $2::uuid AND w2.enabled = true
                  LEFT JOIN naijue_erp.inventory_balance ib2 ON ib2.warehouse_id = w2.id AND ib2.sku_id = s2.id
                  WHERE s2.product_id = pid AND s2.enabled = true AND ib2.sku_id IS NULL
                    AND ${isNotExplicitZeroSql("w2.id", "s2.id")}
                ) THEN NULL
                ELSE COALESCE(ss.qty, 0)::numeric
              END AS store_stock,
              COALESCE(ss.has_pos_sku, false) AS store_has_pos_sku,
              COALESCE(sl.net_amt, 0) AS store_net_amt,
              COALESCE(asl.net_amt, 0) AS all_net_amt,
              COALESCE(asl.sold, 0)::numeric AS all_sold,
              ls.last_ship_date,
              CASE WHEN ls.last_ship_date IS NOT NULL THEN ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date - ls.last_ship_date)::int ELSE NULL END AS days_since_ship
       FROM unnest($3::uuid[]) AS pid
       LEFT JOIN st_stock ss ON ss.product_id = pid
       LEFT JOIN st_sales sl ON sl.product_id = pid
       LEFT JOIN all_sales asl ON asl.product_id = pid
       LEFT JOIN last_ship ls ON ls.product_id = pid`,
      [src.hallId, hallId, validIds, days],
    );

    return res.rows.map(r => {
      const stAvgRounded = roundRational1Decimal(makeAvgRational(r.store_net_amt, r.store_sold));
      const allAvgRounded = roundRational1Decimal(makeAvgRational(r.all_net_amt, r.all_sold));
      return {
        productId: String(r.product_id),
        storeSold: num(r.store_sold),
        storeSoldText: intText(r.store_sold),
        storeStock: nullableNum(r.store_stock),
        storeStockText: nullableIntText(r.store_stock),
        storeHasPosSku: Boolean(r.store_has_pos_sku),
        storeAvgPrice: stAvgRounded?.value ?? null,
        storeAvgPriceText: stAvgRounded?.text ?? null,
        allAvgPrice: allAvgRounded?.value ?? null,
        allAvgPriceText: allAvgRounded?.text ?? null,
        lastShipDate: dateStr(r.last_ship_date),
        daysSinceShip: nullableNum(r.days_since_ship),
      };
    });
  }
}
