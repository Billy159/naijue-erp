import { randomUUID } from "node:crypto";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { hasAnyStaffRole, hasStaffRole } from "../../../packages/domain/src/roles.ts";
import { computeStocktakeLines, type StocktakeStatus } from "../../../packages/domain/src/stocktake.ts";
import { addQuantity, businessDate, entityId, negateQuantity, nextVersion, quantity, version } from "../../../packages/domain/src/values.ts";
import { requestHash } from "../../../packages/application/src/request-hash.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { StocktakeBarcodeScanResult, StocktakeBookStockItem, StocktakeCommand, StocktakeCommandResult, StocktakeDetailResponse, StocktakeListItem, StocktakeListQuery, StocktakeListResponse, StocktakeProductOption, StocktakeProductPage, StocktakeReferences, StocktakeStorePort } from "../../../packages/application/src/stocktake-ports.ts";
import { PostgresPostingBalances } from "./inventory-posting-balances.ts";
import type { PgSalesClient, PgSalesPool } from "./sales-unit-of-work.ts";
import type { Runtime27CommandCapability } from "./runtime27-command-capability.ts";
import type { OrdinaryDocumentRuntime27Capability } from "./ordinary-document-list-reader.ts";
import { loadActiveAccountIdentitySnapshot, loadLockedAccountIdentityRecord } from "./account-identity.ts";
import { versionToSql } from "./codec.ts";

type Row = Record<string, unknown>;
const stamp = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
function monotonicPostIso(nowIso: string, priorIsos: readonly (string | null | undefined)[]): string {
  let maxMs = -Infinity;
  for (const raw of priorIsos) { if (!raw) continue; const ms = Date.parse(raw); if (Number.isFinite(ms) && ms > maxMs) maxMs = ms; }
  const nowMs = Date.parse(nowIso);
  return Number.isFinite(maxMs) && (!Number.isFinite(nowMs) || nowMs <= maxMs) ? new Date(maxMs + 1).toISOString() : nowIso;
}
function checkedDate(raw: string): ReturnType<typeof businessDate> {
  const d = businessDate(raw);
  requireDomain(!d.startsWith("0000-"), "INVALID_BUSINESS_DATE", "日期年份无效");
  return d;
}
function checkedPage(raw: number | undefined, fallback: number, max: number): number {
  const n = raw === undefined ? fallback : raw;
  requireDomain(typeof n === "number" && Number.isSafeInteger(n) && n >= 1 && n <= max, "INVALID_QUERY", "分页参数超出有效范围");
  return n;
}
const knownZeroSql = (whExpr: string, skuExpr: string) =>
  `(NOT EXISTS (SELECT 1 FROM naijue_erp.inventory_ledger l WHERE l.warehouse_id = ${whExpr} AND l.sku_id = ${skuExpr}) AND naijue_erp.standard_inventory_key_proof(${whExpr}, ${skuExpr})->>'state' = 'EXPLICIT_ZERO')`;

interface StocktakeActor { readonly role: "ADMIN" | "WAREHOUSE"; readonly hallId: string | null; }

export class PostgresStocktakeStore implements StocktakeStorePort {
  private readonly pool: PgSalesPool;
  private readonly runtime27: Runtime27CommandCapability | null;
  private readonly ordinaryRead: OrdinaryDocumentRuntime27Capability | null;
  private readonly now: () => string;

  constructor(pool: PgSalesPool, options?: { readonly runtime27?: Runtime27CommandCapability; readonly ordinaryRead?: OrdinaryDocumentRuntime27Capability; readonly now?: () => string }) {
    this.pool = pool; this.runtime27 = options?.runtime27 ?? null; this.ordinaryRead = options?.ordinaryRead ?? null; this.now = options?.now ?? (() => new Date().toISOString());
  }

  private async resolveActor(client: PgSalesClient, actor: ActorContext, lockForShare = false): Promise<StocktakeActor> {
    if (!lockForShare) {
      const loaded = await loadActiveAccountIdentitySnapshot((sql, values) => client.query(sql, values), actor.accountId, {
        tag: "stocktake:actor",
        requireStaffId: false,
        forbiddenMessage: "仅管理员和仓库人员可操作盘点单",
      });
      const subject = { role: loaded.primaryRole, roles: loaded.roles };
      requireDomain(hasAnyStaffRole(subject, "ADMIN", "WAREHOUSE"), "FORBIDDEN", "仅管理员和仓库人员可操作盘点单");
      return { role: hasStaffRole(subject, "ADMIN") ? "ADMIN" : "WAREHOUSE", hallId: loaded.hallId };
    }
    const record = await loadLockedAccountIdentityRecord((sql, values) => client.query(sql, values), entityId("account", actor.accountId), {
      tagPrefix: "stocktake",
      lockRows: true,
    });
    const subject = record ? { role: record.rawRole, roles: record.roles ?? undefined } : null;
    requireDomain(record && record.loginEnabled === true && record.employmentStatus === "在职" && hasAnyStaffRole(subject, "ADMIN", "WAREHOUSE"), "FORBIDDEN", "仅管理员和仓库人员可操作盘点单");
    if (record.hallId !== null) requireDomain(record.hallEnabled === true, "FORBIDDEN", "所属营业厅已停用，无权操作盘点单");
    return { role: hasStaffRole(subject, "ADMIN") ? "ADMIN" : "WAREHOUSE", hallId: record.hallId };
  }

  private async assertWarehouseAuthorized(client: PgSalesClient, _auth: StocktakeActor, warehouseId: string, requireEnabled = false, lockForShare = false): Promise<void> {
    const row = (await client.query(`SELECT w.id, w.hall_id, w.enabled, h.enabled AS hall_enabled FROM naijue_erp.warehouse w JOIN naijue_erp.hall h ON h.id = w.hall_id WHERE w.id = $1::uuid${lockForShare ? " FOR SHARE OF w, h" : ""}`, [warehouseId])).rows[0];
    requireDomain(row, "INVALID_WAREHOUSE", "仓库不存在");
    if (requireEnabled) requireDomain(row.enabled === true && row.hall_enabled === true, "INVALID_WAREHOUSE", "请选择已启用的仓库和营业厅");
  }

  private async assertSkusActiveForStocktake(client: PgSalesClient, skuIds: readonly string[]): Promise<void> {
    if (skuIds.length === 0) return;
    const valid = (await client.query(
      `SELECT s.id FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id = s.product_id JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id
       WHERE s.id = ANY($1::uuid[]) AND s.enabled = true AND p.enabled = true AND c.enabled = true AND f.enabled = true AND p.deleted_at IS NULL AND c.deleted_at IS NULL AND f.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM naijue_erp.product_category pc WHERE pc.id = p.category_id AND pc.deleted_at IS NOT NULL)
         AND EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id AND m.size_id = s.size_id) FOR SHARE OF s, p, c, f`,
      [skuIds],
    )).rows;
    requireDomain(valid.length === skuIds.length, "INVALID_STATE", "盘点明细包含已停用、已删除或档案失效的商品规格，无法保存或审核");
  }

  private async runRead<T>(actor: ActorContext, work: (client: PgSalesClient, auth: StocktakeActor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect(); let began = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); began = true;
      if (this.ordinaryRead) await this.ordinaryRead.assertReady(client, "ORDINARY_DOCUMENT_READ");
      const auth = await this.resolveActor(client, actor);
      const result = await work(client, auth);
      await client.query("ROLLBACK"); began = false; return result;
    } finally { if (began) await client.query("ROLLBACK").catch(() => {}); client.release(began ? true : undefined); }
  }

  private async runWrite<T>(actor: ActorContext, work: (client: PgSalesClient, auth: StocktakeActor, assertActive: () => void) => Promise<T>): Promise<T> {
    const client = await this.pool.connect(); let active = true, began = false;
    const assertActive = () => { if (!active) throw new DomainError("TRANSACTION_SCOPE", "Stocktake write transaction is no longer active"); };
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); began = true;
      if (this.runtime27) await this.runtime27.assertReady(client, "DOCUMENT_COMMAND");
      const auth = await this.resolveActor(client, actor);
      const result = await work(client, auth, assertActive);
      await client.query("COMMIT"); began = false; return result;
    } catch (error) { if (began) await client.query("ROLLBACK").catch(() => {}); throw error; }
    finally { active = false; client.release(began ? true : undefined); }
  }

  private mapHeader(row: Row): StocktakeListItem {
    return {
      id: entityId("stocktake", String(row.id)), number: String(row.number), businessDate: String(row.business_date),
      warehouseId: entityId("warehouse", String(row.warehouse_id)), warehouseName: String(row.warehouse_name),
      responsibleStaffId: row.responsible_staff_id === null ? null : String(row.responsible_staff_id),
      responsibleStaffName: row.responsible_staff_name === null ? null : String(row.responsible_staff_name),
      status: String(row.status) as StocktakeStatus, totalBookQuantity: String(row.total_book_quantity),
      totalCountedQuantity: String(row.total_counted_quantity), totalVarianceQuantity: String(row.total_variance_quantity),
      lineCount: Number(row.line_count ?? 0), notes: String(row.notes ?? ""), version: Number(row.version),
      createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    };
  }

  async readReferences(actor: ActorContext): Promise<StocktakeReferences> {
    return this.runRead(actor, async (client) => {
      const warehouses = await client.query(`/* stocktake:ref-warehouses */ SELECT w.id, w.name FROM naijue_erp.warehouse w JOIN naijue_erp.hall h ON h.id = w.hall_id WHERE w.enabled = true AND h.enabled = true ORDER BY w.name ASC, w.id ASC`);
      const staff = await client.query(`/* stocktake:ref-staff */ SELECT id, name FROM naijue_erp.staff WHERE employment_status = '在职' ORDER BY name ASC, id ASC`);
      return { warehouses: warehouses.rows.map(r => ({ id: String(r.id), label: String(r.name) })), staff: staff.rows.map(r => ({ id: String(r.id), label: String(r.name) })) };
    });
  }

  async readProducts(actor: ActorContext, query: { readonly warehouseId: string; readonly search: string; readonly page: number; readonly pageSize: number }): Promise<StocktakeProductPage> {
    const warehouseId = entityId("warehouse", query.warehouseId), page = checkedPage(query.page, 1, 1_000_000), pageSize = checkedPage(query.pageSize, 20, 50), offset = (page - 1) * pageSize, search = query.search.trim();
    return this.runRead(actor, async (client, auth) => {
      await this.assertWarehouseAuthorized(client, auth, warehouseId, false);
      const where = `p.enabled = true AND p.deleted_at IS NULL AND ($1::text = '' OR strpos(lower(p.product_code), lower($1)) > 0 OR strpos(lower(p.name), lower($1)) > 0)`;
      const total = Number((await client.query(`/* stocktake:products-count */ SELECT count(*)::int AS total FROM naijue_erp.product p WHERE ${where}`, [search])).rows[0]!.total);
      const products = (await client.query(`/* stocktake:products-page */ SELECT p.id, p.product_code, p.name, sg.name AS size_group_name FROM naijue_erp.product p JOIN naijue_erp.size_group sg ON sg.id = p.size_group_id WHERE ${where} ORDER BY p.product_code ASC, p.id ASC LIMIT $2 OFFSET $3`, [search, pageSize, offset])).rows;
      if (products.length === 0) return { page, pageSize, total, items: [] };
      const skus = (await client.query(
        `/* stocktake:products-skus */ SELECT s.id AS sku_id, s.product_id, s.sku_code, c.name AS color_name, f.name AS fit_name, z.name AS size_name,
           coalesce(b.quantity, 0)::text AS book_quantity, coalesce(b.version, 0) AS book_stocktake_seq
         FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id = s.product_id JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id JOIN naijue_erp.size z ON z.id = s.size_id
         LEFT JOIN naijue_erp.inventory_balance b ON b.warehouse_id = $2::uuid AND b.sku_id = s.id
         JOIN naijue_erp.size_group_member m ON m.size_group_id = p.size_group_id AND m.size_id = s.size_id
         WHERE s.product_id = ANY($1::uuid[]) AND s.enabled = true AND c.enabled = true AND f.enabled = true AND c.deleted_at IS NULL AND f.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM naijue_erp.product_category pc WHERE pc.id = p.category_id AND pc.deleted_at IS NOT NULL) AND (b.warehouse_id IS NOT NULL OR ${knownZeroSql("$2::uuid", "s.id")})
         ORDER BY c.name ASC, f.name ASC, coalesce(m.display_order, 9999) ASC, z.name ASC`,
        [products.map(r => String(r.id)), warehouseId],
      )).rows;
      const byProduct = new Map<string, StocktakeProductOption["skus"][number][]>();
      for (const s of skus) {
        const pid = String(s.product_id), list = byProduct.get(pid) ?? [];
        list.push({ skuId: entityId("sku", String(s.sku_id)), skuCode: String(s.sku_code), colorName: String(s.color_name), fitName: String(s.fit_name), sizeName: String(s.size_name), bookQuantity: String(s.book_quantity), bookStocktakeSeq: Number(s.book_stocktake_seq) });
        byProduct.set(pid, list);
      }
      return { page, pageSize, total, items: products.map(p => ({ id: entityId("product", String(p.id)), productCode: String(p.product_code), name: String(p.name), sizeGroupName: String(p.size_group_name), skus: byProduct.get(String(p.id)) ?? [] })) };
    });
  }

  async readList(actor: ActorContext, query: StocktakeListQuery): Promise<StocktakeListResponse> {
    const page = checkedPage(query.page, 1, 1_000_000), pageSize = checkedPage(query.pageSize, 50, 200), offset = (page - 1) * pageSize;
    return this.runRead(actor, async (client) => {
      const where = `($1::text = '' OR strpos(lower(sh.number), lower($1)) > 0 OR strpos(lower(sh.notes), lower($1)) > 0 OR strpos(lower(w.name), lower($1)) > 0) AND ($2::text IS NULL OR sh.status = $2::text) AND ($3::uuid IS NULL OR sh.warehouse_id = $3::uuid) AND ($4::date IS NULL OR sh.business_date >= $4::date) AND ($5::date IS NULL OR sh.business_date <= $5::date)`;
      const params = [query.search.trim(), query.status, query.warehouseId ? entityId("warehouse", query.warehouseId) : null, query.dateFrom ? checkedDate(query.dateFrom) : null, query.dateTo ? checkedDate(query.dateTo) : null];
      const total = Number((await client.query(`SELECT count(*)::int AS total FROM naijue_erp.stocktake_header sh JOIN naijue_erp.warehouse w ON w.id = sh.warehouse_id WHERE ${where}`, params)).rows[0]!.total);
      const rows = (await client.query(
        `/* stocktake:list-page */ SELECT sh.id, sh.number, to_char(sh.business_date, 'YYYY-MM-DD') AS business_date, sh.warehouse_id, w.name AS warehouse_name,
           sh.responsible_staff_id, st.name AS responsible_staff_name, sh.status, sh.total_book_quantity::text AS total_book_quantity,
           sh.total_counted_quantity::text AS total_counted_quantity, sh.total_variance_quantity::text AS total_variance_quantity,
           (SELECT count(*)::int FROM naijue_erp.stocktake_line sl WHERE sl.stocktake_id = sh.id AND sl.is_current = true) AS line_count,
           sh.notes, sh.version, ${stamp("sh.created_at")} AS created_at, ${stamp("sh.updated_at")} AS updated_at
         FROM naijue_erp.stocktake_header sh JOIN naijue_erp.warehouse w ON w.id = sh.warehouse_id LEFT JOIN naijue_erp.staff st ON st.id = sh.responsible_staff_id
         WHERE ${where} ORDER BY sh.created_at DESC, sh.id ASC LIMIT $6 OFFSET $7`,
        [...params, pageSize, offset],
      )).rows;
      return { page, pageSize, total, items: rows.map(r => this.mapHeader(r)) };
    });
  }

  async readDetail(actor: ActorContext, stocktakeIdRaw: string): Promise<StocktakeDetailResponse> {
    const id = entityId("stocktake", stocktakeIdRaw);
    return this.runRead(actor, async (client, auth) => {
      const headers = (await client.query(
        `/* stocktake:detail-header */ SELECT sh.id, sh.number, to_char(sh.business_date, 'YYYY-MM-DD') AS business_date, sh.warehouse_id, w.name AS warehouse_name,
           sh.responsible_staff_id, st.name AS responsible_staff_name, sh.status, sh.total_book_quantity::text AS total_book_quantity,
           sh.total_counted_quantity::text AS total_counted_quantity, sh.total_variance_quantity::text AS total_variance_quantity,
           (SELECT count(*)::int FROM naijue_erp.stocktake_line sl WHERE sl.stocktake_id = sh.id AND sl.is_current = true) AS line_count,
           sh.notes, sh.version, ${stamp("sh.created_at")} AS created_at, ${stamp("sh.updated_at")} AS updated_at
         FROM naijue_erp.stocktake_header sh JOIN naijue_erp.warehouse w ON w.id = sh.warehouse_id LEFT JOIN naijue_erp.staff st ON st.id = sh.responsible_staff_id WHERE sh.id = $1::uuid`,
        [id],
      )).rows;
      requireDomain(headers.length === 1, "NOT_FOUND", "未找到该盘点单");
      const h = headers[0]!; await this.assertWarehouseAuthorized(client, auth, String(h.warehouse_id), false);
      const lines = (await client.query(
        `/* stocktake:detail-lines */ SELECT sl.id, sl.line_no, sl.sku_id, s.sku_code, p.id AS product_id, p.product_code, p.name AS product_name,
           c.name AS color_name, f.name AS fit_name, z.name AS size_name, sg.name AS size_group_name,
           sl.book_quantity::text AS book_quantity, sl.book_stocktake_seq, sl.counted_quantity::text AS counted_quantity, sl.variance_quantity::text AS variance_quantity, sl.notes
         FROM naijue_erp.stocktake_line sl JOIN naijue_erp.sku s ON s.id = sl.sku_id JOIN naijue_erp.product p ON p.id = s.product_id JOIN naijue_erp.color c ON c.id = s.color_id
         JOIN naijue_erp.fit f ON f.id = s.fit_id JOIN naijue_erp.size z ON z.id = s.size_id JOIN naijue_erp.size_group sg ON sg.id = p.size_group_id
         WHERE sl.stocktake_id = $1::uuid AND sl.is_current = true ORDER BY sl.line_no ASC`,
        [id],
      )).rows;
      return {
        header: this.mapHeader(h),
        lines: lines.map(r => ({
          id: entityId("stocktakeLine", String(r.id)), lineNo: Number(r.line_no), skuId: entityId("sku", String(r.sku_id)), skuCode: String(r.sku_code),
          productId: entityId("product", String(r.product_id)), productCode: String(r.product_code), productName: String(r.product_name),
          colorName: String(r.color_name), fitName: String(r.fit_name), sizeName: String(r.size_name), sizeGroupName: String(r.size_group_name),
          bookQuantity: String(r.book_quantity), bookStocktakeSeq: Number(r.book_stocktake_seq), countedQuantity: String(r.counted_quantity),
          varianceQuantity: String(r.variance_quantity), notes: String(r.notes ?? ""),
        })),
      };
    });
  }

  async readBookStock(actor: ActorContext, warehouseIdRaw: string, skuIdsRaw: readonly string[]): Promise<readonly StocktakeBookStockItem[]> {
    const warehouseId = entityId("warehouse", warehouseIdRaw), skuIds = [...new Set(skuIdsRaw.map(id => entityId("sku", id)))];
    if (skuIds.length === 0) return [];
    requireDomain(skuIds.length <= 2000, "INVALID_QUERY", "一次最多查询 2000 个规格的账面库存");
    return this.runRead(actor, async (client, auth) => {
      await this.assertWarehouseAuthorized(client, auth, warehouseId, false);
      const rows = (await client.query(
        `/* stocktake:book-stock */ SELECT k.sku_id, coalesce(b.quantity, 0)::text AS book_quantity, coalesce(b.version, 0) AS book_stocktake_seq,
           (b.warehouse_id IS NOT NULL OR ${knownZeroSql("$1::uuid", "k.sku_id")}) AS is_known
         FROM unnest($2::uuid[]) AS k(sku_id) LEFT JOIN naijue_erp.inventory_balance b ON b.warehouse_id = $1::uuid AND b.sku_id = k.sku_id`,
        [warehouseId, skuIds],
      )).rows;
      requireDomain(rows.every(r => r.is_known === true), "INVENTORY_NOT_READY", "所选仓库存在尚未完成库存基线确认的商品规格，暂无法盘点");
      return rows.map(r => ({ skuId: entityId("sku", String(r.sku_id)), bookQuantity: String(r.book_quantity), bookStocktakeSeq: Number(r.book_stocktake_seq) }));
    });
  }

  async scanBarcode(actor: ActorContext, warehouseIdRaw: string, barcodeRaw: string): Promise<StocktakeBarcodeScanResult> {
    const warehouseId = entityId("warehouse", warehouseIdRaw), barcode = barcodeRaw;
    requireDomain(typeof barcode === "string" && barcode.length > 0 && barcode.trim().length > 0 && barcode.length <= 128, "INVALID_BARCODE", "请输入有效条码");
    return this.runRead(actor, async (client, auth) => {
      await this.assertWarehouseAuthorized(client, auth, warehouseId, false);
      const rows = (await client.query(
        `/* stocktake:barcode-scan */ SELECT sb.enabled AS binding_enabled, sb.barcode_kind, s.id AS sku_id, s.sku_code, s.enabled AS sku_enabled,
           p.id AS product_id, p.product_code, p.name AS product_name, p.enabled AS product_enabled, p.deleted_at,
           c.name AS color_name, f.name AS fit_name, z.name AS size_name, sg.name AS size_group_name,
           (c.enabled AND f.enabled AND c.deleted_at IS NULL AND f.deleted_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM naijue_erp.product_category pc WHERE pc.id = p.category_id AND pc.deleted_at IS NOT NULL)
             AND EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id AND m.size_id = s.size_id)) AS refs_ok,
           coalesce(b.quantity, 0)::text AS book_quantity, coalesce(b.version, 0) AS book_stocktake_seq,
           (b.warehouse_id IS NOT NULL OR ${knownZeroSql("$1::uuid", "s.id")}) AS is_known
         FROM naijue_erp.sku_barcode sb JOIN naijue_erp.sku s ON s.id = sb.sku_id JOIN naijue_erp.product p ON p.id = s.product_id
         JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id JOIN naijue_erp.size z ON z.id = s.size_id
         JOIN naijue_erp.size_group sg ON sg.id = p.size_group_id LEFT JOIN naijue_erp.inventory_balance b ON b.warehouse_id = $1::uuid AND b.sku_id = s.id
         WHERE sb.barcode COLLATE "C" = $2::text COLLATE "C" LIMIT 2`,
        [warehouseId, barcode],
      )).rows;
      if (rows.length === 0) return { state: "NOT_FOUND", barcode };
      if (rows.length > 1) return { state: "AMBIGUOUS", barcode };
      const r = rows[0]!;
      if (r.binding_enabled !== true || (r.barcode_kind !== "MAIN" && r.barcode_kind !== "CONFIRMED_OLD") || r.sku_enabled !== true || r.product_enabled !== true || r.deleted_at !== null || r.refs_ok !== true) return { state: "DISABLED", barcode };
      requireDomain(r.is_known === true, "INVENTORY_NOT_READY", "该商品在当前仓库尚未完成库存基线确认，暂无法盘点");
      return {
        state: "FOUND", barcode,
        sku: { skuId: entityId("sku", String(r.sku_id)), skuCode: String(r.sku_code), productId: entityId("product", String(r.product_id)), productCode: String(r.product_code), productName: String(r.product_name), colorName: String(r.color_name), fitName: String(r.fit_name), sizeName: String(r.size_name), sizeGroupName: String(r.size_group_name), bookQuantity: String(r.book_quantity), bookStocktakeSeq: Number(r.book_stocktake_seq) },
      };
    });
  }

  async executeCommand(actor: ActorContext, command: StocktakeCommand): Promise<StocktakeCommandResult> {
    requireDomain(typeof command.requestKey === "string" && command.requestKey.trim().length > 0 && command.requestKey.length <= 128, "INVALID_REQUEST_KEY", "Valid requestKey required");
    const hash = requestHash(command);
    return this.runWrite(actor, async (client, auth, assertActive) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:receipt:${JSON.stringify([actor.accountId, command.requestKey])}`]);
      const existing = (await client.query(`SELECT id, request_hash, target_type, target_id, result_data FROM naijue_erp.operation_receipt WHERE actor_account_id = $1::uuid AND request_key = $2::text`, [actor.accountId, command.requestKey])).rows[0];
      if (existing) {
        requireDomain(String(existing.target_type) === "STOCKTAKE", "IDEMPOTENCY_CONFLICT", "相同请求键已用于其他单据类型");
        requireDomain(String(existing.request_hash) === hash, "IDEMPOTENCY_CONFLICT", "相同请求键不能用于不同参数");
        const data = existing.result_data as Record<string, unknown>;
        const hdr = (await client.query(`SELECT number, warehouse_id FROM naijue_erp.stocktake_header WHERE id = $1::uuid`, [existing.target_id])).rows[0];
        requireDomain(hdr, "NOT_FOUND", "盘点单不存在");
        await this.assertWarehouseAuthorized(client, auth, String(hdr.warehouse_id), false);
        return { operationId: String(data.operationId), stocktakeId: String(data.stocktakeId), number: String(hdr.number), version: Number(data.version), status: String(data.status) as StocktakeStatus, ledgerEntryIds: Array.isArray(data.ledgerEntryIds) ? data.ledgerEntryIds.map(String) : [] };
      }

      const operationId = entityId("operation", randomUUID()), auditId = entityId("audit", randomUUID());
      if (command.action === "SAVE") {
        const draft = command.draft, warehouseId = entityId("warehouse", draft.warehouseId), bizDate = checkedDate(draft.businessDate), staffId = draft.responsibleStaffId ? entityId("staff", draft.responsibleStaffId) : null;
        await this.assertWarehouseAuthorized(client, auth, warehouseId, true);
        if (staffId !== null) requireDomain((await client.query(`SELECT 1 FROM naijue_erp.staff WHERE id = $1::uuid`, [staffId])).rows.length === 1, "INVALID_QUERY", "指定的盘点经办人不存在");
        let stocktakeId: ReturnType<typeof entityId<"stocktake">>, docNumber: string, oldVersion: number | null = null, newVersion: number, beforeValues: Record<string, unknown> | null = null, priorUpdatedAt: string | null = null;
        const retainedBookMap = new Map<string, { book: string; seq: number }>();
        if (draft.stocktakeId) {
          stocktakeId = entityId("stocktake", draft.stocktakeId);
          const cur = (await client.query(`SELECT id, number, warehouse_id, status, version, total_variance_quantity, ${stamp("updated_at")} AS updated_at FROM naijue_erp.stocktake_header WHERE id = $1::uuid FOR UPDATE`, [stocktakeId])).rows[0];
          requireDomain(cur, "NOT_FOUND", "盘点单不存在");
          await this.assertWarehouseAuthorized(client, auth, String(cur.warehouse_id), false);
          requireDomain(cur.status === "DRAFT", "INVALID_STATE", "只有草稿状态的盘点单允许修改");
          requireDomain(String(cur.warehouse_id) === warehouseId, "INVALID_STATE", "已有盘点草稿不允许直接更换仓库，如需盘点其他仓库请新建盘点单");
          requireDomain(command.expectedVersion !== null && Number(cur.version) === command.expectedVersion, "VERSION_CONFLICT", "单据已被他人更新，请刷新后重试");
          for (const wid of [...new Set([warehouseId, String(cur.warehouse_id)])].sort()) await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:stocktake-draft:${wid}`]);
          oldVersion = Number(cur.version); newVersion = oldVersion + 1; docNumber = String(cur.number); priorUpdatedAt = String(cur.updated_at);
          beforeValues = { version: oldVersion, status: cur.status, totalVarianceQuantity: String(cur.total_variance_quantity) };
          if (String(cur.warehouse_id) === warehouseId) {
            const prevLines = (await client.query(`SELECT sku_id, book_quantity::text AS book_quantity, book_stocktake_seq FROM naijue_erp.stocktake_line WHERE stocktake_id = $1::uuid AND is_current = true`, [stocktakeId])).rows;
            for (const row of prevLines) retainedBookMap.set(String(row.sku_id), { book: String(row.book_quantity), seq: Number(row.book_stocktake_seq) });
          }
        } else {
          requireDomain(command.expectedVersion === null, "VERSION_CONFLICT", "新建盘点单时 expectedVersion 必须为空");
          await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:stocktake-draft:${warehouseId}`]);
          stocktakeId = entityId("stocktake", randomUUID());
          docNumber = String((await client.query(`SELECT naijue_erp.next_monthly_document_number('STOCKTAKE', $1::date) AS number`, [bizDate])).rows[0]!.number); newVersion = 1;
        }

        const allSkuIds = [...new Set(draft.lines.map(l => entityId("sku", l.skuId)))];
        const liveBookMap = new Map<string, string>(), liveSeqMap = new Map<string, number>();
        if (allSkuIds.length > 0) {
          const dupDraft = (await client.query(
            `SELECT sh.number FROM naijue_erp.stocktake_line sl JOIN naijue_erp.stocktake_header sh ON sh.id = sl.stocktake_id
             WHERE sh.warehouse_id = $1::uuid AND sh.status = 'DRAFT' AND sl.is_current = true AND sl.sku_id = ANY($2::uuid[]) AND ($3::uuid IS NULL OR sh.id <> $3::uuid) LIMIT 1`,
            [warehouseId, allSkuIds, oldVersion !== null ? stocktakeId : null],
          )).rows[0];
          requireDomain(!dupDraft, "INVALID_STATE", `草稿盘点单 ${String(dupDraft?.number ?? "")} 已包含相同商品规格，请勿重复建单盘点`);
          for (const skuId of [...allSkuIds].sort()) await client.query("SELECT naijue_erp.inventory_key_lock($1::uuid, $2::uuid)", [warehouseId, skuId]);
          const bookRows = (await client.query(
            `SELECT k.sku_id, coalesce(b.quantity, 0)::text AS quantity, coalesce(b.version, 0) AS stocktake_seq, (b.warehouse_id IS NOT NULL OR ${knownZeroSql("$1::uuid", "k.sku_id")}) AS is_known
             FROM unnest($2::uuid[]) AS k(sku_id) LEFT JOIN naijue_erp.inventory_balance b ON b.warehouse_id = $1::uuid AND b.sku_id = k.sku_id`,
            [warehouseId, allSkuIds],
          )).rows;
          requireDomain(bookRows.every(r => r.is_known === true), "INVENTORY_NOT_READY", "盘点明细包含当前仓库尚未完成库存基线确认的商品规格");
          for (const r of bookRows) { liveBookMap.set(String(r.sku_id), String(r.quantity)); liveSeqMap.set(String(r.sku_id), Number(r.stocktake_seq)); }
        }

        const lineSeqBySku = new Map<string, number>();
        const computed = computeStocktakeLines(draft.lines.map(l => {
          const skuId = entityId("sku", l.skuId), liveBook = liveBookMap.get(skuId) ?? "0", liveSeq = liveSeqMap.get(skuId) ?? 0, ret = retainedBookMap.get(skuId);
          if (l.bookQuantity !== undefined || l.bookStocktakeSeq !== undefined) {
            requireDomain((l.bookQuantity === undefined || l.bookQuantity === liveBook) && (l.bookStocktakeSeq === undefined || l.bookStocktakeSeq === liveSeq), "VERSION_CONFLICT", "盘点期间商品账面库存已发生变动（含销售、调拨、采购或其他盘点），请点击「刷新最新账面」并核对实盘数量后再保存");
          } else if (ret) {
            requireDomain(ret.book === liveBook && ret.seq === liveSeq, "VERSION_CONFLICT", "盘点草稿保存期间商品账面库存已发生变动，请刷新最新账面并重新核对实盘数量");
          }
          lineSeqBySku.set(skuId, liveSeq);
          return { skuId, bookQuantity: liveBook, countedQuantity: l.countedQuantity, ...(l.notes !== undefined ? { notes: l.notes } : {}) };
        }));

        const saveIso = monotonicPostIso(this.now(), [priorUpdatedAt]);
        const freshAuth = await this.resolveActor(client, actor, true);
        await this.assertWarehouseAuthorized(client, freshAuth, warehouseId, true, true);
        await this.assertSkusActiveForStocktake(client, allSkuIds);
        if (oldVersion !== null) {
          await client.query(
            `UPDATE naijue_erp.stocktake_header SET business_date = $2::date, warehouse_id = $3::uuid, responsible_staff_id = $4::uuid, total_book_quantity = $5::bigint, total_counted_quantity = $6::bigint, total_variance_quantity = $7::bigint, notes = $8, version = $9, updated_at = $10::timestamptz WHERE id = $1::uuid AND version = $11`,
            [stocktakeId, bizDate, warehouseId, staffId, computed.totalBookQuantity.toString(), computed.totalCountedQuantity.toString(), computed.totalVarianceQuantity.toString(), (draft.notes ?? "").trim().slice(0, 1000), newVersion, saveIso, oldVersion],
          );
          await client.query(`UPDATE naijue_erp.stocktake_line SET is_current = false WHERE stocktake_id = $1::uuid AND is_current = true`, [stocktakeId]);
        } else {
          await client.query(
            `INSERT INTO naijue_erp.stocktake_header (id, number, business_date, warehouse_id, responsible_staff_id, status, total_book_quantity, total_counted_quantity, total_variance_quantity, notes, version, created_by_account_id, created_at, updated_at)
             VALUES ($1::uuid, $2, $3::date, $4::uuid, $5::uuid, 'DRAFT', $6::bigint, $7::bigint, $8::bigint, $9, 1, $10::uuid, $11::timestamptz, $11::timestamptz)`,
            [stocktakeId, docNumber, bizDate, warehouseId, staffId, computed.totalBookQuantity.toString(), computed.totalCountedQuantity.toString(), computed.totalVarianceQuantity.toString(), (draft.notes ?? "").trim().slice(0, 1000), actor.accountId, saveIso],
          );
        }
        for (const l of computed.lines) {
          await client.query(
            `INSERT INTO naijue_erp.stocktake_line (id, stocktake_id, line_no, sku_id, book_quantity, book_stocktake_seq, counted_quantity, variance_quantity, notes, is_current, version) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::bigint, $6, $7::bigint, $8::bigint, $9, true, $10)`,
            [randomUUID(), stocktakeId, l.lineNo, l.skuId, l.bookQuantity.toString(), lineSeqBySku.get(l.skuId) ?? 0, l.countedQuantity.toString(), l.varianceQuantity.toString(), l.notes, newVersion],
          );
        }
        const resultData = { operationId, stocktakeId, version: newVersion, status: "DRAFT", ledgerEntryIds: [] as string[] };
        await client.query(`INSERT INTO naijue_erp.operation_receipt (id, actor_account_id, request_key, request_hash, action, target_type, target_id, status, result_data, created_at, completed_at) VALUES ($1::uuid, $2::uuid, $3, $4, 'SAVE', 'STOCKTAKE', $5::uuid, 'COMMITTED', $6::jsonb, $7::timestamptz, $7::timestamptz)`, [operationId, actor.accountId, command.requestKey, hash, stocktakeId, JSON.stringify(resultData), saveIso]);
        await client.query(`INSERT INTO naijue_erp.audit_change (id, operation_id, actor_account_id, object_type, object_id, action, old_version, new_version, before_values, after_values, occurred_at) VALUES ($1::uuid, $2::uuid, $3::uuid, 'STOCKTAKE', $4::uuid, 'SAVE', $5, $6, $7::jsonb, $8::jsonb, $9::timestamptz)`, [auditId, operationId, actor.accountId, stocktakeId, oldVersion, newVersion, beforeValues ? JSON.stringify(beforeValues) : null, JSON.stringify({ version: newVersion, status: "DRAFT", totalVarianceQuantity: computed.totalVarianceQuantity.toString() }), saveIso]);
        return { operationId, stocktakeId, number: docNumber, version: newVersion, status: "DRAFT", ledgerEntryIds: [] };
      }

      const stocktakeId = entityId("stocktake", command.stocktakeId);
      const header = (await client.query(`SELECT id, number, to_char(business_date, 'YYYY-MM-DD') AS business_date, warehouse_id, status, version, approved_seq, ${stamp("updated_at")} AS updated_at, CASE WHEN approved_at IS NULL THEN NULL ELSE ${stamp("approved_at")} END AS approved_at FROM naijue_erp.stocktake_header WHERE id = $1::uuid FOR UPDATE`, [stocktakeId])).rows[0];
      requireDomain(header, "NOT_FOUND", "未找到该盘点单");
      const warehouseId = entityId("warehouse", String(header.warehouse_id));
      await this.assertWarehouseAuthorized(client, auth, warehouseId, false);
      const oldVersion = Number(header.version);
      requireDomain(oldVersion === command.expectedVersion, "VERSION_CONFLICT", "单据版本已变更，请刷新后重试");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:stocktake-draft:${warehouseId}`]);
      const newVersion = oldVersion + 1, docNumber = String(header.number), bizDate = businessDate(String(header.business_date));

      if (command.action === "VOID") {
        requireDomain(header.status === "DRAFT", "INVALID_STATE", "只有草稿盘点单允许作废");
        const freshAuth = await this.resolveActor(client, actor, true);
        await this.assertWarehouseAuthorized(client, freshAuth, warehouseId, false, true);
        const voidIso = monotonicPostIso(this.now(), [String(header.updated_at)]);
        await client.query(`UPDATE naijue_erp.stocktake_header SET status = 'VOID', version = $2, updated_at = $3::timestamptz WHERE id = $1::uuid AND version = $4`, [stocktakeId, newVersion, voidIso, oldVersion]);
        const resultData = { operationId, stocktakeId, version: newVersion, status: "VOID", ledgerEntryIds: [] as string[] };
        await client.query(`INSERT INTO naijue_erp.operation_receipt (id, actor_account_id, request_key, request_hash, action, target_type, target_id, status, result_data, created_at, completed_at) VALUES ($1::uuid, $2::uuid, $3, $4, 'VOID', 'STOCKTAKE', $5::uuid, 'COMMITTED', $6::jsonb, $7::timestamptz, $7::timestamptz)`, [operationId, actor.accountId, command.requestKey, hash, stocktakeId, JSON.stringify(resultData), voidIso]);
        await client.query(`INSERT INTO naijue_erp.audit_change (id, operation_id, actor_account_id, object_type, object_id, action, old_version, new_version, before_values, after_values, occurred_at) VALUES ($1::uuid, $2::uuid, $3::uuid, 'STOCKTAKE', $4::uuid, 'VOID', $5, $6, $7::jsonb, $8::jsonb, $9::timestamptz)`, [auditId, operationId, actor.accountId, stocktakeId, oldVersion, newVersion, JSON.stringify({ version: oldVersion, status: "DRAFT" }), JSON.stringify({ version: newVersion, status: "VOID" }), voidIso]);
        return { operationId, stocktakeId, number: docNumber, version: newVersion, status: "VOID", ledgerEntryIds: [] };
      }

      const balances = this.runtime27 ? PostgresPostingBalances.forRuntime27(client, this.runtime27, assertActive) : new PostgresPostingBalances((sql, values) => client.query(sql, values));
      const ledgerEntryIds: string[] = [];

      if (command.action === "APPROVE") {
        requireDomain(header.status === "DRAFT", "INVALID_STATE", "只有草稿状态的盘点单可以审核");
        const lines = (await client.query(`SELECT id, line_no, sku_id, book_quantity::text AS book_quantity, book_stocktake_seq, counted_quantity::text AS counted_quantity, variance_quantity::text AS variance_quantity, notes FROM naijue_erp.stocktake_line WHERE stocktake_id = $1::uuid AND is_current = true ORDER BY line_no ASC`, [stocktakeId])).rows;
        requireDomain(lines.length > 0, "EMPTY_DOCUMENT", "盘点单至少需要一条商品明细");
        const keys = lines.map(l => ({ warehouseId, skuId: entityId("sku", String(l.sku_id)) }));
        await balances.lock(keys);
        const freshAuth = await this.resolveActor(client, actor, true);
        await this.assertWarehouseAuthorized(client, freshAuth, warehouseId, true, true);
        await this.assertSkusActiveForStocktake(client, [...new Set(keys.map(k => k.skuId))]);
        for (const k of keys) if (!balances.get(k.warehouseId, k.skuId)) await balances.assertZero(k.warehouseId, k.skuId);
        for (const l of lines) {
          const liveRow = balances.get(warehouseId, entityId("sku", String(l.sku_id)));
          const liveBook = liveRow ? liveRow.quantity.toString() : "0", liveSeq = liveRow ? Number(liveRow.version) : 0;
          requireDomain(Number(l.book_stocktake_seq) === liveSeq && String(l.book_quantity) === liveBook, "VERSION_CONFLICT", "盘点待审核期间商品账面库存已发生变动（含销售、调拨、采购或其他盘点），请先刷新最新账面并重新核对实盘数量后再审核");
        }
        let totalBook = 0n, totalCounted = 0n, totalVariance = 0n;
        const postingEffects: { ledgerId: ReturnType<typeof entityId<"ledger">>; lineId: ReturnType<typeof entityId<"stocktakeLine">>; skuId: ReturnType<typeof entityId<"sku">>; delta: ReturnType<typeof quantity> }[] = [];
        for (const l of lines) {
          const lineId = entityId("stocktakeLine", String(l.id)), skuId = entityId("sku", String(l.sku_id)), bookQty = quantity(String(l.book_quantity)), countedQty = quantity(String(l.counted_quantity)), varianceQty = addQuantity(countedQty, negateQuantity(bookQty));
          totalBook += bookQty; totalCounted += countedQty; totalVariance += varianceQty;
          await client.query(`UPDATE naijue_erp.stocktake_line SET version = $2 WHERE id = $1::uuid`, [lineId, newVersion]);
          if (varianceQty !== 0n) { const ledgerId = entityId("ledger", randomUUID()); ledgerEntryIds.push(ledgerId); postingEffects.push({ ledgerId, lineId, skuId, delta: varianceQty }); }
        }
        const postIso = monotonicPostIso(this.now(), [String(header.updated_at), header.approved_at === null ? null : String(header.approved_at), ...keys.map(k => balances.get(k.warehouseId, k.skuId)?.updatedAt)]);
        await client.query(
          `UPDATE naijue_erp.stocktake_header SET status = 'APPROVED', version = $2, total_book_quantity = $3::bigint, total_counted_quantity = $4::bigint, total_variance_quantity = $5::bigint, approved_at = $6::timestamptz, approved_by_account_id = $7::uuid, approved_seq = nextval('naijue_erp.stocktake_approve_seq'), updated_at = $6::timestamptz WHERE id = $1::uuid AND version = $8`,
          [stocktakeId, newVersion, totalBook.toString(), totalCounted.toString(), totalVariance.toString(), postIso, actor.accountId, oldVersion],
        );
        const resultData = { operationId, stocktakeId, version: newVersion, status: "APPROVED", ledgerEntryIds };
        await client.query(`INSERT INTO naijue_erp.operation_receipt (id, actor_account_id, request_key, request_hash, action, target_type, target_id, status, result_data, created_at, completed_at) VALUES ($1::uuid, $2::uuid, $3, $4, 'APPROVE', 'STOCKTAKE', $5::uuid, 'COMMITTED', $6::jsonb, $7::timestamptz, $7::timestamptz)`, [operationId, actor.accountId, command.requestKey, hash, stocktakeId, JSON.stringify(resultData), postIso]);
        await client.query(`INSERT INTO naijue_erp.audit_change (id, operation_id, actor_account_id, object_type, object_id, action, old_version, new_version, before_values, after_values, occurred_at) VALUES ($1::uuid, $2::uuid, $3::uuid, 'STOCKTAKE', $4::uuid, 'APPROVE', $5, $6, $7::jsonb, $8::jsonb, $9::timestamptz)`, [auditId, operationId, actor.accountId, stocktakeId, oldVersion, newVersion, JSON.stringify({ version: oldVersion, status: "DRAFT" }), JSON.stringify({ version: newVersion, status: "APPROVED", totalVarianceQuantity: totalVariance.toString() }), postIso]);
        for (const eff of postingEffects) {
          const token = balances.prepareLiveAppend({ id: eff.ledgerId, operationId, eventKind: "APPROVE" as const, warehouseId, skuId: eff.skuId, quantityDelta: eff.delta, source: { kind: "STOCKTAKE" as const, stocktakeId, stocktakeLineId: eff.lineId, endpoint: "STOCKTAKE_WAREHOUSE" as const }, sourceDocumentVersion: version(newVersion), reversesEntryId: null, businessDate: bizDate, postedAt: postIso });
          await client.query(`INSERT INTO naijue_erp.inventory_ledger (id, operation_id, event_kind, warehouse_id, sku_id, quantity_delta, source_stocktake_line_id, endpoint, source_document_version, reverses_entry_id, business_date, posted_at, quantity_before, quantity_after) VALUES ($1::uuid, $2::uuid, 'APPROVE', $3::uuid, $4::uuid, $5::bigint, $6::uuid, 'STOCKTAKE_WAREHOUSE', $7, NULL, $8::date, $9::timestamptz, $10::bigint, $11::bigint)`, [eff.ledgerId, operationId, warehouseId, eff.skuId, eff.delta.toString(), eff.lineId, versionToSql(version(newVersion)), bizDate, postIso, token.quantityBefore.toString(), token.quantityAfter.toString()]);
          balances.didAppendLive(token);
          const prev = balances.get(warehouseId, eff.skuId);
          await balances.put({ warehouseId, skuId: eff.skuId, quantity: token.quantityAfter, version: prev ? nextVersion(prev.version) : version(1), lastOperationId: operationId, updatedAt: postIso });
        }
        balances.assertLiveComplete();
        return { operationId, stocktakeId, number: docNumber, version: newVersion, status: "APPROVED", ledgerEntryIds };
      }

      requireDomain(header.status === "APPROVED", "INVALID_STATE", "只有已审核的盘点单可以弃审");
      const currentLines = (await client.query(`SELECT id, sku_id FROM naijue_erp.stocktake_line WHERE stocktake_id = $1::uuid AND is_current = true ORDER BY line_no ASC`, [stocktakeId])).rows;
      const allSkuIds = currentLines.map(l => entityId("sku", String(l.sku_id)));
      if (allSkuIds.length > 0) {
        await balances.lock(allSkuIds.map(skuId => ({ warehouseId, skuId })));
        for (const skuId of allSkuIds) if (!balances.get(warehouseId, skuId)) await balances.assertZero(warehouseId, skuId);
      }
      const freshAuth = await this.resolveActor(client, actor, true);
      await this.assertWarehouseAuthorized(client, freshAuth, warehouseId, false, true);
      const unappIso = monotonicPostIso(this.now(), [String(header.updated_at), header.approved_at === null ? null : String(header.approved_at), ...allSkuIds.map(skuId => balances.get(warehouseId, skuId)?.updatedAt)]);
      if (allSkuIds.length > 0) {
        const blocker = (await client.query(
          `SELECT sh.number, sh.status FROM naijue_erp.stocktake_line sl JOIN naijue_erp.stocktake_header sh ON sh.id = sl.stocktake_id
           WHERE sh.warehouse_id = $1::uuid AND sh.id <> $2::uuid AND sl.is_current = true AND sl.sku_id = ANY($3::uuid[]) AND (sh.status = 'DRAFT' OR (sh.status = 'APPROVED' AND sh.approved_seq > COALESCE($4::bigint, 0)))
           ORDER BY CASE WHEN sh.status = 'APPROVED' THEN 0 ELSE 1 END, sh.approved_seq DESC NULLS LAST LIMIT 1`,
          [warehouseId, stocktakeId, allSkuIds, header.approved_seq ?? 0],
        )).rows[0];
        requireDomain(!blocker, "INVALID_STATE", blocker?.status === "APPROVED" ? `后续已审核盘点单 ${String(blocker.number)} 包含本单商品，请先弃审后续盘点单` : `草稿盘点单 ${String(blocker?.number ?? "")} 已包含本单商品，无法弃审恢复为草稿`);
      }
      const originals = (await client.query(`SELECT id, sku_id, quantity_delta::text AS quantity_delta, source_stocktake_line_id FROM naijue_erp.inventory_ledger WHERE source_stocktake_line_id IN (SELECT id FROM naijue_erp.stocktake_line WHERE stocktake_id = $1::uuid) AND event_kind = 'APPROVE' AND source_document_version = $2 ORDER BY id DESC`, [stocktakeId, oldVersion])).rows;
      await client.query(`UPDATE naijue_erp.stocktake_header SET status = 'DRAFT', version = $2, approved_at = NULL, approved_by_account_id = NULL, approved_seq = NULL, updated_at = $3::timestamptz WHERE id = $1::uuid AND version = $4`, [stocktakeId, newVersion, unappIso, oldVersion]);
      const sortedRevIds = originals.map(() => entityId("ledger", randomUUID())).sort();
      const reversals = originals.map((o, i) => {
        const ledgerId = sortedRevIds[i]!; ledgerEntryIds.push(ledgerId);
        return { id: ledgerId, reversesEntryId: entityId("ledger", String(o.id)), lineId: entityId("stocktakeLine", String(o.source_stocktake_line_id)), skuId: entityId("sku", String(o.sku_id)), delta: negateQuantity(quantity(String(o.quantity_delta))) };
      });
      const resultData = { operationId, stocktakeId, version: newVersion, status: "DRAFT", ledgerEntryIds };
      await client.query(`INSERT INTO naijue_erp.operation_receipt (id, actor_account_id, request_key, request_hash, action, target_type, target_id, status, result_data, created_at, completed_at) VALUES ($1::uuid, $2::uuid, $3, $4, 'UNAPPROVE', 'STOCKTAKE', $5::uuid, 'COMMITTED', $6::jsonb, $7::timestamptz, $7::timestamptz)`, [operationId, actor.accountId, command.requestKey, hash, stocktakeId, JSON.stringify(resultData), unappIso]);
      await client.query(`INSERT INTO naijue_erp.audit_change (id, operation_id, actor_account_id, object_type, object_id, action, old_version, new_version, before_values, after_values, occurred_at) VALUES ($1::uuid, $2::uuid, $3::uuid, 'STOCKTAKE', $4::uuid, 'UNAPPROVE', $5, $6, $7::jsonb, $8::jsonb, $9::timestamptz)`, [auditId, operationId, actor.accountId, stocktakeId, oldVersion, newVersion, JSON.stringify({ version: oldVersion, status: "APPROVED" }), JSON.stringify({ version: newVersion, status: "DRAFT" }), unappIso]);
      for (const rev of reversals) {
        const token = balances.prepareLiveAppend({ id: rev.id, operationId, eventKind: "UNAPPROVE" as const, warehouseId, skuId: rev.skuId, quantityDelta: rev.delta, source: { kind: "STOCKTAKE" as const, stocktakeId, stocktakeLineId: rev.lineId, endpoint: "STOCKTAKE_WAREHOUSE" as const }, sourceDocumentVersion: version(newVersion), reversesEntryId: rev.reversesEntryId, businessDate: bizDate, postedAt: unappIso });
        await client.query(`INSERT INTO naijue_erp.inventory_ledger (id, operation_id, event_kind, warehouse_id, sku_id, quantity_delta, source_stocktake_line_id, endpoint, source_document_version, reverses_entry_id, business_date, posted_at, quantity_before, quantity_after) VALUES ($1::uuid, $2::uuid, 'UNAPPROVE', $3::uuid, $4::uuid, $5::bigint, $6::uuid, 'STOCKTAKE_WAREHOUSE', $7, $8::uuid, $9::date, $10::timestamptz, $11::bigint, $12::bigint)`, [rev.id, operationId, warehouseId, rev.skuId, rev.delta.toString(), rev.lineId, versionToSql(version(newVersion)), rev.reversesEntryId, bizDate, unappIso, token.quantityBefore.toString(), token.quantityAfter.toString()]);
        balances.didAppendLive(token);
        const prev = balances.get(warehouseId, rev.skuId)!;
        await balances.put({ warehouseId, skuId: rev.skuId, quantity: addQuantity(prev.quantity, rev.delta), version: nextVersion(prev.version), lastOperationId: operationId, updatedAt: unappIso });
      }
      // When no intervening movement occurred between APPROVE (+1) and UNAPPROVE (+1), exact version = seq + 2 and quantity matches book_quantity, so advance seq for immediate re-approve; if any intervening movement occurred (version >= seq + 3), intentionally keep seq stale so re-approve rejects with VERSION_CONFLICT until the operator refreshes book stock and re-confirms counted quantity.
      await client.query(`UPDATE naijue_erp.stocktake_line sl SET book_stocktake_seq = sl.book_stocktake_seq + 2 WHERE sl.stocktake_id = $1::uuid AND sl.is_current = true AND sl.variance_quantity <> 0 AND EXISTS (SELECT 1 FROM naijue_erp.inventory_balance b WHERE b.warehouse_id = $2::uuid AND b.sku_id = sl.sku_id AND b.quantity = sl.book_quantity AND b.version = sl.book_stocktake_seq + 2)`, [stocktakeId, warehouseId]);
      balances.assertLiveComplete();
      return { operationId, stocktakeId, number: docNumber, version: newVersion, status: "DRAFT", ledgerEntryIds };
    });
  }
}
