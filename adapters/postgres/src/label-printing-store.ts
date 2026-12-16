import { randomUUID } from "node:crypto";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { effectiveOperationalRole, hasAnyStaffRole, tryNormalizeStaffRoles } from "../../../packages/domain/src/roles.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import {
  computeSha256Hex, inferGarmentScopeFromCategory, LABEL_TEMPLATE_MAX_BYTES,
  type BtwDetectedFields, type GarmentScope, type LabelKind, type LabelPrintBatchMissingBarcode,
  type LabelPrintBatchMissingTemplate, type LabelPrintBatchReadyItem, type LabelPrintBatchResult,
  type LabelPrintingStorePort, type LabelProductSearchItem, type LabelProductWorkspace, type LabelSizeColumn,
  type LabelSizeDefaultGroup, type LabelSkuCell, type LabelTemplateBinary, type LabelTemplateListResult, type LabelTemplateMeta,
} from "../../../packages/application/src/label-printing-ports.ts";
import type { PgSalesClient, PgSalesPool } from "./sales-unit-of-work.ts";
import type { Runtime27CommandCapability } from "./runtime27-command-capability.ts";
import type { OrdinaryDocumentRuntime27Capability } from "./ordinary-document-list-reader.ts";
import { inspectBtwTemplateBytes } from "./btw-inspector.ts";

type Row = Record<string, unknown>;
type LabelActor = { readonly accountId: string; readonly staffName: string; readonly role: "ADMIN" | "WAREHOUSE" | "SALESPERSON" };
type DefaultRec = { readonly sizeGroupId: string; readonly fitId: string | null; readonly garmentScope: GarmentScope; readonly sizeId: string; readonly offlineModel: string; readonly offlineSpec: string };
type OverrideRec = { readonly productId: string; readonly fitId: string; readonly sizeId: string; readonly offlineModel: string; readonly offlineSpec: string; readonly clearModel: boolean; readonly clearSpec: boolean };
const CLEAR_OVERRIDE_TOKENS = new Set(["-", "—", "–", "无"]);
const isModelLessSpecText = (spec: string) => spec === "均码" || spec.includes("无尺码");

const stamp = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const escapeLike = (raw: string): string => raw.replace(/[\\%_]/g, "\\$&");
const mapSchemaErr = (e: unknown): unknown => (e && typeof e === "object" && (e as { code?: unknown }).code === "42P01") ? new DomainError("SERVICE_UNAVAILABLE", "标签打印数据表尚未初始化，请联系管理员先执行 0010_label_printing.sql 数据库迁移") : e;
function checkedPage(raw: number | undefined, fb: number, max: number): number {
  const n = raw === undefined ? fb : raw;
  requireDomain(typeof n === "number" && Number.isSafeInteger(n) && n >= 1 && n <= max, "INVALID_QUERY", "分页参数超出有效范围");
  return n;
}
function parseDetectedFields(raw: unknown): BtwDetectedFields {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return { zlibOk: o.zlibOk === true, hasNamedBarcode: o.hasNamedBarcode === true, hasNamedSize: o.hasNamedSize === true, hasColorLine: o.hasColorLine === true, hasFitLine: o.hasFitLine === true, hasModelPattern: o.hasModelPattern === true, hasBarcodeValue: o.hasBarcodeValue === true, warning: typeof o.warning === "string" && o.warning.length > 0 ? o.warning : null };
}
function mapTemplateRow(r: Row): LabelTemplateMeta {
  return { id: String(r.template_id ?? r.id), productId: String(r.product_id), labelKind: String(r.label_kind) as LabelKind, fileName: String(r.file_name), careWidth: r.care_width == null ? null : String(r.care_width), sha256: String(r.sha256), byteSize: Number(r.byte_size), version: Number(r.version), detectedFields: parseDetectedFields(r.detected_fields), updatedByName: String(r.updated_by_name ?? ""), updatedAt: String(r.updated_at) };
}
const mapOptTemplate = (r: Row): LabelTemplateMeta | null => (r.template_id ? mapTemplateRow(r) : null);
const mapDefaultRow = (r: Row): DefaultRec => ({ sizeGroupId: String(r.size_group_id), fitId: r.fit_id === null ? null : String(r.fit_id), garmentScope: String(r.garment_scope) as GarmentScope, sizeId: String(r.size_id), offlineModel: String(r.offline_model ?? ""), offlineSpec: String(r.offline_spec ?? "") });
const mapOverrideRow = (r: Row): OverrideRec => ({ productId: String(r.product_id), fitId: String(r.fit_id), sizeId: String(r.size_id), offlineModel: String(r.offline_model ?? ""), offlineSpec: String(r.offline_spec ?? ""), clearModel: r.clear_model === true, clearSpec: r.clear_spec === true });

function resolveSizeMapping(defaults: readonly DefaultRec[], overrides: readonly OverrideRec[], productId: string, sizeGroupId: string, fitId: string, scope: "TOP" | "BOTTOM", sizeId: string, sizeName: string): { offlineModel: string; offlineSpec: string; mappingSource: LabelSkuCell["mappingSource"]; isOverridden: boolean } {
  const fitMatch = defaults.find(d => d.sizeGroupId === sizeGroupId && d.fitId === fitId && d.garmentScope === scope && d.sizeId === sizeId) ?? defaults.find(d => d.sizeGroupId === sizeGroupId && d.fitId === fitId && d.garmentScope === "ALL" && d.sizeId === sizeId);
  const grpMatch = defaults.find(d => d.sizeGroupId === sizeGroupId && d.fitId === null && d.garmentScope === scope && d.sizeId === sizeId) ?? defaults.find(d => d.sizeGroupId === sizeGroupId && d.fitId === null && d.garmentScope === "ALL" && d.sizeId === sizeId);
  const base = fitMatch
    ? { offlineModel: fitMatch.offlineModel, offlineSpec: fitMatch.offlineSpec, mappingSource: "GROUP_FIT_DEFAULT" as const }
    : grpMatch
      ? { offlineModel: grpMatch.offlineModel, offlineSpec: grpMatch.offlineSpec, mappingSource: "GROUP_DEFAULT" as const }
      : { offlineModel: "", offlineSpec: sizeName, mappingSource: "FALLBACK" as const };
  const ov = overrides.find(o => o.productId === productId && o.fitId === fitId && o.sizeId === sizeId);
  if (ov) {
    const suppressModel = ov.clearModel || (!ov.offlineModel && isModelLessSpecText(ov.offlineSpec));
    return {
      offlineModel: suppressModel ? "" : (ov.offlineModel || base.offlineModel),
      offlineSpec: ov.clearSpec ? "" : (ov.offlineSpec || base.offlineSpec),
      mappingSource: "PRODUCT_OVERRIDE",
      isOverridden: true,
    };
  }
  return { ...base, isOverridden: false };
}

export class PostgresLabelPrintingStore implements LabelPrintingStorePort {
  private readonly pool: PgSalesPool;
  private readonly runtime27: Runtime27CommandCapability | null;
  private readonly ordinaryRead: OrdinaryDocumentRuntime27Capability | null;
  private readonly now: () => string;
  private readonly mvccCache: import("./mvcc-domain-cache.ts").MvccDomainCache | undefined;

  constructor(pool: PgSalesPool, options?: { readonly runtime27?: Runtime27CommandCapability; readonly ordinaryRead?: OrdinaryDocumentRuntime27Capability; readonly now?: () => string; readonly mvccCache?: import("./mvcc-domain-cache.ts").MvccDomainCache }) {
    this.pool = pool; this.runtime27 = options?.runtime27 ?? null; this.ordinaryRead = options?.ordinaryRead ?? null; this.now = options?.now ?? (() => new Date().toISOString()); this.mvccCache = options?.mvccCache;
  }
  private cached<T>(client: PgSalesClient, bucket: string, key: string, fn: () => Promise<T>): Promise<T> {
    return this.mvccCache ? this.mvccCache.getOrCompute((s, v) => client.query(s, v), ["CATALOG", "LABELS"], bucket, key, fn) : fn();
  }

  private async resolveActor(client: PgSalesClient, actor: ActorContext, requireManage: boolean): Promise<LabelActor> {
    const row = (await client.query(`/* label:actor */ SELECT a.id, a.login_enabled, s.name AS staff_name, s.role, s.roles, s.employment_status, s.hall_id FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id = a.staff_id WHERE a.id = $1::uuid`, [actor.accountId])).rows[0];
    requireDomain(row && row.login_enabled === true && row.employment_status === "在职", "FORBIDDEN", "当前账号无权使用标签打印");
    const roles = tryNormalizeStaffRoles(row.roles) ?? tryNormalizeStaffRoles([row.role]);
    const subject = { role: String(row.role), roles: roles ?? undefined };
    const opRole = effectiveOperationalRole(subject);
    requireDomain(opRole === "ADMIN" || opRole === "WAREHOUSE" || opRole === "SALESPERSON", "FORBIDDEN", "当前角色无权使用标签打印");
    if (requireManage) requireDomain(hasAnyStaffRole(subject, "ADMIN", "WAREHOUSE"), "FORBIDDEN", "仅管理员和仓库人员可维护标签模板与号型对照");
    if (row.hall_id !== null) {
      const h = (await client.query(`SELECT enabled FROM naijue_erp.hall WHERE id = $1::uuid`, [String(row.hall_id)])).rows[0];
      requireDomain(h && h.enabled === true, "FORBIDDEN", "所属营业厅已停用，无权操作");
    }
    return { accountId: String(row.id), staffName: String(row.staff_name ?? ""), role: opRole as LabelActor["role"] };
  }

  private async runRead<T>(actor: ActorContext, work: (client: PgSalesClient, auth: LabelActor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect(); let began = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); began = true;
      if (this.ordinaryRead) await this.ordinaryRead.assertReady(client, "ORDINARY_DOCUMENT_READ");
      const result = await work(client, await this.resolveActor(client, actor, false));
      await client.query("ROLLBACK"); began = false; return result;
    } catch (error) { throw mapSchemaErr(error); } finally { if (began) await client.query("ROLLBACK").catch(() => {}); client.release(began ? true : undefined); }
  }

  private async runWrite<T>(actor: ActorContext, requireManage: boolean, work: (client: PgSalesClient, auth: LabelActor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect(); let began = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); began = true;
      if (this.runtime27) await this.runtime27.assertReady(client, "DOCUMENT_COMMAND");
      const result = await work(client, await this.resolveActor(client, actor, requireManage));
      await client.query("COMMIT"); began = false; return result;
    } catch (error) { if (began) await client.query("ROLLBACK").catch(() => {}); throw mapSchemaErr(error); }
    finally { client.release(began ? true : undefined); }
  }

  async searchProducts(actor: ActorContext, input: { readonly search: string; readonly labelKind: LabelKind; readonly page: number; readonly pageSize: number }): Promise<{ readonly items: readonly LabelProductSearchItem[]; readonly total: number }> {
    const page = checkedPage(input.page, 1, 100_000), pageSize = checkedPage(input.pageSize, 20, 100), q = input.search.trim();
    return this.runRead(actor, client => this.cached(client, "lbl:search", JSON.stringify([input.labelKind, q, page, pageSize]), async () => {
      const countParams: unknown[] = [], params: unknown[] = [input.labelKind];
      let countWhere = `p.deleted_at IS NULL AND p.enabled = true`, where = countWhere;
      let orderBy = `(lt.id IS NOT NULL) DESC, p.product_code ASC`;
      if (q.length > 0) {
        const pat = `%${escapeLike(q)}%`;
        countParams.push(pat); countWhere += ` AND (p.product_code ILIKE $1 ESCAPE '\\' OR p.name ILIKE $1 ESCAPE '\\')`;
        params.push(pat, q); where += ` AND (p.product_code ILIKE $2 ESCAPE '\\' OR p.name ILIKE $2 ESCAPE '\\')`;
        orderBy = `(p.product_code = $3) DESC, (upper(p.product_code) = upper($3)) DESC, (lt.id IS NOT NULL) DESC, p.product_code ASC`;
      }
      const total = Number((await client.query(`/* label:search-count */ SELECT count(*)::int AS total FROM naijue_erp.product p WHERE ${countWhere}`, countParams)).rows[0]?.total ?? 0);
      params.push(pageSize, (page - 1) * pageSize);
      const rows = (await client.query(
        `/* label:search-products */ SELECT p.id AS product_id, p.product_code, p.name AS product_name, coalesce(pc.name, '') AS category_name,
         coalesce(se.name, '') AS season_name, coalesce(sg.name, '') AS size_group_name,
         CASE WHEN p.retail_price IS NULL THEN NULL ELSE p.retail_price::text END AS retail_price,
         lt.id AS template_id, lt.label_kind, lt.file_name, lt.care_width, lt.sha256, lt.byte_size, lt.version, lt.detected_fields,
         coalesce(st.name, '') AS updated_by_name, CASE WHEN lt.updated_at IS NULL THEN NULL ELSE ${stamp("lt.updated_at")} END AS updated_at
         FROM naijue_erp.product p LEFT JOIN naijue_erp.product_category pc ON pc.id = p.category_id
         LEFT JOIN LATERAL (SELECT string_agg(d.name, '、' ORDER BY d.display_order, d.id) AS name FROM naijue_erp.season d WHERE d.id = ANY(coalesce(p.season_ids, CASE WHEN p.season_id IS NOT NULL THEN ARRAY[p.season_id] ELSE '{}'::uuid[] END))) se ON true
         LEFT JOIN naijue_erp.size_group sg ON sg.id = p.size_group_id
         LEFT JOIN naijue_erp.label_template lt ON lt.product_id = p.id AND lt.label_kind = $1::text
         LEFT JOIN naijue_erp.user_account ua ON ua.id = lt.updated_by_account_id LEFT JOIN naijue_erp.staff st ON st.id = ua.staff_id
         WHERE ${where} ORDER BY ${orderBy} LIMIT $${params.length - 1} OFFSET $${params.length}`, params,
      )).rows;
      return { total, items: rows.map(r => ({ productId: entityId("product", String(r.product_id)), productCode: String(r.product_code), productName: String(r.product_name), categoryName: String(r.category_name ?? ""), seasonName: String(r.season_name ?? ""), sizeGroupName: String(r.size_group_name ?? ""), retailPrice: r.retail_price === null ? null : String(r.retail_price), template: mapOptTemplate(r) })) };
    }));
  }

  async readProductWorkspace(actor: ActorContext, productIdRaw: string, labelKind: LabelKind): Promise<LabelProductWorkspace> {
    const productId = entityId("product", productIdRaw);
    return this.runRead(actor, client => this.cached(client, "lbl:ws", `${productId}:${labelKind}`, async () => {
      const pRow = (await client.query(
        `/* label:workspace-product */ SELECT p.id AS product_id, p.product_code, p.name AS product_name, coalesce(pc.name, '') AS category_name,
         p.size_group_id, sg.name AS size_group_name, CASE WHEN p.retail_price IS NULL THEN NULL ELSE p.retail_price::text END AS retail_price,
         lt.id AS template_id, lt.label_kind, lt.file_name, lt.care_width, lt.sha256, lt.byte_size, lt.version, lt.detected_fields,
         coalesce(st.name, '') AS updated_by_name, CASE WHEN lt.updated_at IS NULL THEN NULL ELSE ${stamp("lt.updated_at")} END AS updated_at
         FROM naijue_erp.product p JOIN naijue_erp.size_group sg ON sg.id = p.size_group_id
         LEFT JOIN naijue_erp.product_category pc ON pc.id = p.category_id
         LEFT JOIN naijue_erp.label_template lt ON lt.product_id = p.id AND lt.label_kind = $2::text
         LEFT JOIN naijue_erp.user_account ua ON ua.id = lt.updated_by_account_id LEFT JOIN naijue_erp.staff st ON st.id = ua.staff_id
         WHERE p.id = $1::uuid AND p.deleted_at IS NULL`, [productId, labelKind],
      )).rows[0];
      requireDomain(pRow, "NOT_FOUND", "商品不存在或已删除");
      const sizeGroupId = String(pRow.size_group_id), categoryName = String(pRow.category_name ?? ""), garmentScope = inferGarmentScopeFromCategory(categoryName);
      const sizes: LabelSizeColumn[] = (await client.query(`SELECT z.id AS size_id, coalesce(z.code, '') AS size_code, z.name AS size_name, m.display_order FROM naijue_erp.size_group_member m JOIN naijue_erp.size z ON z.id = m.size_id WHERE m.size_group_id = $1::uuid ORDER BY m.display_order ASC, z.name ASC`, [sizeGroupId])).rows.map(r => ({ sizeId: String(r.size_id), sizeCode: String(r.size_code ?? ""), sizeName: String(r.size_name), displayOrder: Number(r.display_order) }));
      const skuRows = (await client.query(`SELECT s.id AS sku_id, s.color_id, c.name AS color_name, s.fit_id, f.name AS fit_name, s.size_id, (SELECT sb.barcode FROM naijue_erp.sku_barcode sb WHERE sb.sku_id = s.id AND sb.barcode_kind = 'MAIN' AND sb.enabled = true ORDER BY sb.barcode ASC LIMIT 1) AS main_barcode FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id WHERE s.product_id = $1::uuid AND s.enabled = true ORDER BY c.name ASC, f.name ASC`, [productId])).rows;
      const defaults = (await client.query(`SELECT size_group_id, fit_id, garment_scope, size_id, offline_model, offline_spec FROM naijue_erp.label_size_default_mapping WHERE size_group_id = $1::uuid`, [sizeGroupId])).rows.map(mapDefaultRow);
      const overrides = (await client.query(`SELECT o.product_id, o.fit_id, o.size_id, o.offline_model, o.offline_spec, COALESCE((to_jsonb(o)->>'clear_model')::boolean, false) AS clear_model, COALESCE((to_jsonb(o)->>'clear_spec')::boolean, false) AS clear_spec FROM naijue_erp.label_product_size_override o WHERE o.product_id = $1::uuid`, [productId])).rows.map(mapOverrideRow);
      const sizeNameById = new Map(sizes.map(s => [s.sizeId, s.sizeName]));
      const rowMap = new Map<string, { colorId: string; colorName: string; fitId: string; fitName: string; cells: LabelSkuCell[] }>();
      const fitMap = new Map<string, string>(), sampleBc = new Map<string, string>();
      for (const r of skuRows) {
        const colorId = String(r.color_id), colorName = String(r.color_name), fitId = String(r.fit_id), fitName = String(r.fit_name), sizeId = String(r.size_id);
        const mainBarcode = r.main_barcode == null ? null : String(r.main_barcode);
        fitMap.set(fitId, fitName);
        if (mainBarcode && !sampleBc.has(`${fitId}:${sizeId}`)) sampleBc.set(`${fitId}:${sizeId}`, mainBarcode);
        const key = `${colorId}:${fitId}`;
        let group = rowMap.get(key);
        if (!group) { group = { colorId, colorName, fitId, fitName, cells: [] }; rowMap.set(key, group); }
        const res = resolveSizeMapping(defaults, overrides, productId, sizeGroupId, fitId, garmentScope, sizeId, sizeNameById.get(sizeId) ?? "");
        group.cells.push({ skuId: entityId("sku", String(r.sku_id)), sizeId, mainBarcode, offlineModel: res.offlineModel, offlineSpec: res.offlineSpec, mappingSource: res.mappingSource });
      }
      const fits = [...fitMap.entries()].map(([fitId, fitName]) => ({ fitId, fitName }));
      const fitSizeMappings = fits.map(fit => ({
        fitId: fit.fitId, fitName: fit.fitName,
        items: sizes.map(sz => {
          const res = resolveSizeMapping(defaults, overrides, productId, sizeGroupId, fit.fitId, garmentScope, sz.sizeId, sz.sizeName);
          const ov = overrides.find(o => o.productId === productId && o.fitId === fit.fitId && o.sizeId === sz.sizeId);
          return { sizeId: sz.sizeId, sizeName: sz.sizeName, offlineModel: res.offlineModel, offlineSpec: res.offlineSpec, overrideModel: ov ? (ov.clearModel && !isModelLessSpecText(ov.offlineSpec) ? "-" : ov.offlineModel) : "", overrideSpec: ov ? (ov.clearSpec ? "-" : ov.offlineSpec) : "", isOverridden: res.isOverridden, sampleBarcode: sampleBc.get(`${fit.fitId}:${sz.sizeId}`) ?? null };
        }),
      }));
      return { productId, productCode: String(pRow.product_code), productName: String(pRow.product_name), categoryName, garmentScope, sizeGroupId, sizeGroupName: String(pRow.size_group_name), retailPrice: pRow.retail_price === null ? null : String(pRow.retail_price), labelKind, template: mapOptTemplate(pRow), sizes, rows: [...rowMap.values()], fits, fitSizeMappings };
    }));
  }

  async listTemplates(actor: ActorContext, input: { readonly labelKind: LabelKind; readonly search: string; readonly status: "ALL" | "READY" | "MISSING"; readonly careWidth: string | null; readonly page: number; readonly pageSize: number }): Promise<LabelTemplateListResult> {
    const page = checkedPage(input.page, 1, 100_000), pageSize = checkedPage(input.pageSize, 50, 200), q = input.search.trim();
    return this.runRead(actor, client => this.cached(client, "lbl:tpls", JSON.stringify([input.labelKind, q, input.status, input.careWidth ?? null, page, pageSize]), async () => {
      const params: unknown[] = [input.labelKind];
      let where = `p.deleted_at IS NULL AND p.enabled = true`;
      if (q.length > 0) { params.push(`%${escapeLike(q)}%`); where += ` AND (p.product_code ILIKE $${params.length} ESCAPE '\\' OR p.name ILIKE $${params.length} ESCAPE '\\' OR coalesce(lt.file_name, '') ILIKE $${params.length} ESCAPE '\\')`; }
      if (input.status === "READY") where += ` AND lt.id IS NOT NULL`;
      else if (input.status === "MISSING") where += ` AND lt.id IS NULL`;
      if (input.labelKind === "CARE_LABEL" && input.careWidth?.trim()) { params.push(input.careWidth.trim()); where += ` AND lt.care_width = $${params.length}::text`; }
      const total = Number((await client.query(`SELECT count(*)::int AS total FROM naijue_erp.product p LEFT JOIN naijue_erp.label_template lt ON lt.product_id = p.id AND lt.label_kind = $1::text WHERE ${where}`, params)).rows[0]?.total ?? 0);
      params.push(pageSize, (page - 1) * pageSize);
      const rows = (await client.query(
        `SELECT p.id AS product_id, p.product_code, p.name AS product_name, coalesce(pc.name, '') AS category_name,
         lt.id AS template_id, lt.label_kind, lt.file_name, lt.care_width, lt.sha256, lt.byte_size, lt.version, lt.detected_fields,
         coalesce(st.name, '') AS updated_by_name, CASE WHEN lt.updated_at IS NULL THEN NULL ELSE ${stamp("lt.updated_at")} END AS updated_at
         FROM naijue_erp.product p LEFT JOIN naijue_erp.product_category pc ON pc.id = p.category_id
         LEFT JOIN naijue_erp.label_template lt ON lt.product_id = p.id AND lt.label_kind = $1::text
         LEFT JOIN naijue_erp.user_account ua ON ua.id = lt.updated_by_account_id LEFT JOIN naijue_erp.staff st ON st.id = ua.staff_id
         WHERE ${where} ORDER BY (lt.id IS NOT NULL) DESC, lt.updated_at DESC NULLS LAST, p.product_code ASC LIMIT $${params.length - 1} OFFSET $${params.length}`, params,
      )).rows;
      return { total, page, pageSize, items: rows.map(r => ({ productId: entityId("product", String(r.product_id)), productCode: String(r.product_code), productName: String(r.product_name), categoryName: String(r.category_name ?? ""), template: mapOptTemplate(r) })) };
    }));
  }

  async uploadTemplate(actor: ActorContext, input: { readonly productId: string; readonly labelKind: LabelKind; readonly fileName: string; readonly careWidth: string | null; readonly expectedTemplateId?: string | null; readonly expectedSha256?: string | null; readonly expectedVersion?: number | null; readonly bytes: Buffer }): Promise<LabelTemplateMeta> {
    const productId = entityId("product", input.productId), fileName = input.fileName.trim();
    requireDomain(fileName.length > 0 && fileName.length <= 255 && !fileName.includes("\u0000") && /\.btw$/i.test(fileName), "INVALID_UPLOAD", "请上传有效的 .btw 模板文件");
    requireDomain(Buffer.isBuffer(input.bytes) && input.bytes.length > 0 && input.bytes.length <= LABEL_TEMPLATE_MAX_BYTES, "MEDIA_TOO_LARGE", "模板文件不能为空且不能超过 5MB");
    const careWidth = input.labelKind === "CARE_LABEL" && input.careWidth?.trim() ? input.careWidth.trim().slice(0, 32) : null;
    const sha256 = computeSha256Hex(input.bytes), detected = inspectBtwTemplateBytes(input.bytes, input.labelKind);
    requireDomain(detected.zlibOk, "INVALID_UPLOAD", detected.warning ?? "文件内容不是有效的 BarTender (.btw) 模板");
    return this.runWrite(actor, true, async (client, auth) => {
      requireDomain((await client.query(`SELECT id FROM naijue_erp.product WHERE id = $1::uuid AND deleted_at IS NULL`, [productId])).rows[0], "NOT_FOUND", "商品不存在或已删除");
      if (input.expectedTemplateId || input.expectedSha256 || input.expectedVersion != null) {
        const cur = (await client.query(`SELECT id, sha256, version FROM naijue_erp.label_template WHERE product_id = $1::uuid AND label_kind = $2::text FOR UPDATE`, [productId, input.labelKind])).rows[0];
        requireDomain(
          cur
            && (!input.expectedTemplateId || String(cur.id) === input.expectedTemplateId)
            && (!input.expectedSha256 || String(cur.sha256) === input.expectedSha256)
            && (input.expectedVersion == null || Number(cur.version) === input.expectedVersion),
          "VERSION_CONFLICT",
          "模板在编辑期间已被其他操作更新或重建，请刷新后重新打开编辑",
        );
      }
      const row = (await client.query(
        `INSERT INTO naijue_erp.label_template (id, product_id, label_kind, file_name, care_width, sha256, byte_size, btw_bytes, detected_fields, version, updated_by_account_id, updated_at)
         VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::text, $7::integer, $8::bytea, $9::jsonb, 1, $10::uuid, $11::timestamptz)
         ON CONFLICT (product_id, label_kind) DO UPDATE SET file_name = EXCLUDED.file_name, care_width = EXCLUDED.care_width, sha256 = EXCLUDED.sha256, byte_size = EXCLUDED.byte_size, btw_bytes = EXCLUDED.btw_bytes, detected_fields = EXCLUDED.detected_fields, version = naijue_erp.label_template.version + 1, updated_by_account_id = EXCLUDED.updated_by_account_id, updated_at = EXCLUDED.updated_at
         RETURNING id AS template_id, product_id, label_kind, file_name, care_width, sha256, byte_size, version, detected_fields, ${stamp("updated_at")} AS updated_at`,
        [randomUUID(), productId, input.labelKind, fileName, careWidth, sha256, input.bytes.length, input.bytes, JSON.stringify(detected), auth.accountId, this.now()],
      )).rows[0]!;
      return mapTemplateRow({ ...row, updated_by_name: auth.staffName });
    });
  }

  async downloadTemplate(actor: ActorContext, productIdRaw: string, labelKind: LabelKind): Promise<LabelTemplateBinary> {
    const productId = entityId("product", productIdRaw);
    return this.runRead(actor, async (client) => {
      const r = (await client.query(`SELECT file_name, sha256, byte_size, btw_bytes FROM naijue_erp.label_template WHERE product_id = $1::uuid AND label_kind = $2::text`, [productId, labelKind])).rows[0];
      requireDomain(r && Buffer.isBuffer(r.btw_bytes), "NOT_FOUND", "该商品尚未上传对应类型的标签模板");
      return { fileName: String(r.file_name), sha256: String(r.sha256), byteSize: Number(r.byte_size), bytes: r.btw_bytes as Buffer };
    });
  }

  async deleteTemplate(actor: ActorContext, productIdRaw: string, labelKind: LabelKind): Promise<void> {
    const productId = entityId("product", productIdRaw);
    await this.runWrite(actor, true, async (client) => {
      const res = await client.query(`DELETE FROM naijue_erp.label_template WHERE product_id = $1::uuid AND label_kind = $2::text`, [productId, labelKind]);
      requireDomain((res.rowCount ?? 0) > 0, "NOT_FOUND", "模板不存在或已删除");
    });
  }

  async readDefaultSizeMappings(actor: ActorContext): Promise<{ readonly groups: readonly LabelSizeDefaultGroup[] }> {
    return this.runRead(actor, async (client) => {
      const groupRows = (await client.query(`SELECT id, name FROM naijue_erp.size_group ORDER BY name ASC, id ASC`)).rows;
      const memberRows = (await client.query(`SELECT m.size_group_id, z.id AS size_id, coalesce(z.code, '') AS size_code, z.name AS size_name, m.display_order FROM naijue_erp.size_group_member m JOIN naijue_erp.size z ON z.id = m.size_id ORDER BY m.size_group_id ASC, m.display_order ASC, z.name ASC`)).rows;
      const fits = (await client.query(`SELECT id, name FROM naijue_erp.fit WHERE enabled = true ORDER BY name ASC, id ASC`)).rows.map(r => ({ fitId: String(r.id), fitName: String(r.name) }));
      const mappingRows = (await client.query(`SELECT size_group_id, fit_id, garment_scope, size_id, offline_model, offline_spec FROM naijue_erp.label_size_default_mapping`)).rows;
      const membersByGroup = new Map<string, LabelSizeColumn[]>(), mappingsByGroup = new Map<string, LabelSizeDefaultGroup["mappings"][number][]>();
      for (const r of memberRows) { const gid = String(r.size_group_id); (membersByGroup.get(gid) ?? membersByGroup.set(gid, []).get(gid)!).push({ sizeId: String(r.size_id), sizeCode: String(r.size_code ?? ""), sizeName: String(r.size_name), displayOrder: Number(r.display_order) }); }
      for (const r of mappingRows) { const gid = String(r.size_group_id); (mappingsByGroup.get(gid) ?? mappingsByGroup.set(gid, []).get(gid)!).push({ fitId: r.fit_id === null ? null : String(r.fit_id), garmentScope: String(r.garment_scope) as GarmentScope, sizeId: String(r.size_id), offlineModel: String(r.offline_model ?? ""), offlineSpec: String(r.offline_spec ?? "") }); }
      return { groups: groupRows.map(g => ({ sizeGroupId: String(g.id), sizeGroupName: String(g.name), sizes: membersByGroup.get(String(g.id)) ?? [], fits, mappings: mappingsByGroup.get(String(g.id)) ?? [] })) };
    });
  }

  async saveDefaultSizeMappings(actor: ActorContext, input: { readonly sizeGroupId: string; readonly fitId: string | null; readonly garmentScope: GarmentScope; readonly items: readonly { readonly sizeId: string; readonly offlineModel: string; readonly offlineSpec: string }[] }): Promise<void> {
    const sizeGroupId = entityId("sizeGroup", input.sizeGroupId), fitId = input.fitId === null ? null : entityId("fit", input.fitId);
    requireDomain(input.garmentScope === "ALL" || input.garmentScope === "TOP" || input.garmentScope === "BOTTOM", "INVALID_HTTP_INPUT", "无效的上下装适用范围");
    await this.runWrite(actor, true, async (client, auth) => {
      requireDomain((await client.query(`SELECT id FROM naijue_erp.size_group WHERE id = $1::uuid`, [sizeGroupId])).rows[0], "NOT_FOUND", "尺码组不存在");
      if (fitId !== null) requireDomain((await client.query(`SELECT id FROM naijue_erp.fit WHERE id = $1::uuid`, [fitId])).rows[0], "NOT_FOUND", "版型不存在");
      const nowIso = this.now();
      for (const item of input.items) {
        const sizeId = entityId("size", item.sizeId), model = item.offlineModel.trim().slice(0, 64), spec = item.offlineSpec.trim().slice(0, 64);
        if (!model && !spec) {
          await client.query(`DELETE FROM naijue_erp.label_size_default_mapping WHERE size_group_id = $1::uuid AND fit_id IS NOT DISTINCT FROM $2::uuid AND garment_scope = $3::text AND size_id = $4::uuid`, [sizeGroupId, fitId, input.garmentScope, sizeId]);
          continue;
        }
        await client.query(
          `INSERT INTO naijue_erp.label_size_default_mapping (id, size_group_id, fit_id, garment_scope, size_id, offline_model, offline_spec, updated_by_account_id, updated_at)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4::text, $5::uuid, $6::text, $7::text, $8::uuid, $9::timestamptz)
           ON CONFLICT (size_group_id, COALESCE(fit_id, '00000000-0000-0000-0000-000000000000'::uuid), garment_scope, size_id) DO UPDATE
           SET offline_model = EXCLUDED.offline_model, offline_spec = EXCLUDED.offline_spec, updated_by_account_id = EXCLUDED.updated_by_account_id, updated_at = EXCLUDED.updated_at`,
          [randomUUID(), sizeGroupId, fitId, input.garmentScope, sizeId, model, spec, auth.accountId, nowIso],
        );
      }
    });
  }

  async saveProductSizeOverrides(actor: ActorContext, input: { readonly productId: string; readonly fitId: string; readonly items: readonly { readonly sizeId: string; readonly offlineModel: string; readonly offlineSpec: string }[] }): Promise<void> {
    const productId = entityId("product", input.productId), fitId = entityId("fit", input.fitId);
    await this.runWrite(actor, true, async (client, auth) => {
      requireDomain((await client.query(`SELECT id FROM naijue_erp.product WHERE id = $1::uuid AND deleted_at IS NULL`, [productId])).rows[0], "NOT_FOUND", "商品不存在或已删除");
      const nowIso = this.now();
      const hasClearCols = Boolean((await client.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'naijue_erp' AND table_name = 'label_product_size_override' AND column_name = 'clear_model'`)).rows[0]);
      for (const item of input.items) {
        const sizeId = entityId("size", item.sizeId), rawModel = item.offlineModel.trim().slice(0, 64), rawSpec = item.offlineSpec.trim().slice(0, 64);
        const explicitClearModel = CLEAR_OVERRIDE_TOKENS.has(rawModel), explicitClearSpec = CLEAR_OVERRIDE_TOKENS.has(rawSpec);
        const model = explicitClearModel ? "" : rawModel, spec = explicitClearSpec ? "" : rawSpec;
        const clearModel = explicitClearModel || (!rawModel && isModelLessSpecText(spec)), clearSpec = explicitClearSpec;
        if (!model && !spec && !clearModel && !clearSpec) {
          await client.query(`DELETE FROM naijue_erp.label_product_size_override WHERE product_id = $1::uuid AND fit_id = $2::uuid AND size_id = $3::uuid`, [productId, fitId, sizeId]);
          continue;
        }
        if (hasClearCols) {
          await client.query(`INSERT INTO naijue_erp.label_product_size_override (id, product_id, fit_id, size_id, offline_model, offline_spec, clear_model, clear_spec, updated_by_account_id, updated_at) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text, $7::boolean, $8::boolean, $9::uuid, $10::timestamptz) ON CONFLICT (product_id, fit_id, size_id) DO UPDATE SET offline_model = EXCLUDED.offline_model, offline_spec = EXCLUDED.offline_spec, clear_model = EXCLUDED.clear_model, clear_spec = EXCLUDED.clear_spec, updated_by_account_id = EXCLUDED.updated_by_account_id, updated_at = EXCLUDED.updated_at`, [randomUUID(), productId, fitId, sizeId, model, spec, clearModel, clearSpec, auth.accountId, nowIso]);
        } else {
          await client.query(`INSERT INTO naijue_erp.label_product_size_override (id, product_id, fit_id, size_id, offline_model, offline_spec, updated_by_account_id, updated_at) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text, $7::uuid, $8::timestamptz) ON CONFLICT (product_id, fit_id, size_id) DO UPDATE SET offline_model = EXCLUDED.offline_model, offline_spec = EXCLUDED.offline_spec, updated_by_account_id = EXCLUDED.updated_by_account_id, updated_at = EXCLUDED.updated_at`, [randomUUID(), productId, fitId, sizeId, model, spec, auth.accountId, nowIso]);
        }
      }
    });
  }

  async resetProductSizeOverrides(actor: ActorContext, productIdRaw: string, fitIdRaw: string | null): Promise<void> {
    const productId = entityId("product", productIdRaw), fitId = fitIdRaw === null ? null : entityId("fit", fitIdRaw);
    await this.runWrite(actor, true, async (client) => {
      if (fitId === null) await client.query(`DELETE FROM naijue_erp.label_product_size_override WHERE product_id = $1::uuid`, [productId]);
      else await client.query(`DELETE FROM naijue_erp.label_product_size_override WHERE product_id = $1::uuid AND fit_id = $2::uuid`, [productId, fitId]);
    });
  }

  async resolvePrintBatch(actor: ActorContext, input: { readonly labelKind: LabelKind; readonly items: readonly { readonly skuId: string; readonly quantity: number }[] }): Promise<LabelPrintBatchResult> {
    requireDomain(input.items.length > 0 && input.items.length <= 2000, "INVALID_HTTP_INPUT", "打印明细数量必须在 1 到 2000 之间");
    const qtyBySku = new Map<string, number>(), orderedSkuIds: string[] = [];
    for (const item of input.items) {
      const skuId = entityId("sku", item.skuId);
      requireDomain(Number.isSafeInteger(item.quantity) && item.quantity >= 1 && item.quantity <= 1_000_000, "INVALID_QUANTITY", "每个规格的打印张数必须为 1 到 1000000 的整数");
      if (!qtyBySku.has(skuId)) orderedSkuIds.push(skuId);
      const nextQty = (qtyBySku.get(skuId) ?? 0) + item.quantity;
      requireDomain(nextQty <= 1_000_000, "INVALID_QUANTITY", "同一规格合并后的打印张数不能超过 1000000");
      qtyBySku.set(skuId, nextQty);
    }
    return this.runRead(actor, async (client) => {
      const rows = (await client.query(
        `/* label:resolve-batch */ SELECT s.id AS sku_id, s.enabled AS sku_enabled, s.product_id, p.product_code, p.name AS product_name, p.enabled AS product_enabled, p.deleted_at, p.size_group_id, coalesce(pc.name, '') AS category_name,
         c.name AS color_name, s.fit_id, f.name AS fit_name, s.size_id, z.name AS size_name,
         (SELECT sb.barcode FROM naijue_erp.sku_barcode sb WHERE sb.sku_id = s.id AND sb.barcode_kind = 'MAIN' AND sb.enabled = true ORDER BY sb.barcode ASC LIMIT 1) AS main_barcode,
         lt.id AS template_id, lt.label_kind, lt.file_name, lt.care_width, lt.sha256, lt.byte_size, lt.version, lt.detected_fields,
         coalesce(st.name, '') AS updated_by_name, CASE WHEN lt.updated_at IS NULL THEN NULL ELSE ${stamp("lt.updated_at")} END AS updated_at
         FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id = s.product_id LEFT JOIN naijue_erp.product_category pc ON pc.id = p.category_id
         JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id JOIN naijue_erp.size z ON z.id = s.size_id
         LEFT JOIN naijue_erp.label_template lt ON lt.product_id = p.id AND lt.label_kind = $2::text
         LEFT JOIN naijue_erp.user_account ua ON ua.id = lt.updated_by_account_id LEFT JOIN naijue_erp.staff st ON st.id = ua.staff_id
         WHERE s.id = ANY($1::uuid[])`, [orderedSkuIds, input.labelKind],
      )).rows;
      const bySku = new Map<string, Row>(rows.map(r => [String(r.sku_id), r]));
      const sgIds = [...new Set(rows.map(r => String(r.size_group_id)))], pIds = [...new Set(rows.map(r => String(r.product_id)))];
      const defaults = sgIds.length === 0 ? [] : (await client.query(`SELECT size_group_id, fit_id, garment_scope, size_id, offline_model, offline_spec FROM naijue_erp.label_size_default_mapping WHERE size_group_id = ANY($1::uuid[])`, [sgIds])).rows.map(mapDefaultRow);
      const overrides = pIds.length === 0 ? [] : (await client.query(`SELECT o.product_id, o.fit_id, o.size_id, o.offline_model, o.offline_spec, COALESCE((to_jsonb(o)->>'clear_model')::boolean, false) AS clear_model, COALESCE((to_jsonb(o)->>'clear_spec')::boolean, false) AS clear_spec FROM naijue_erp.label_product_size_override o WHERE o.product_id = ANY($1::uuid[])`, [pIds])).rows.map(mapOverrideRow);
      const readyItems: LabelPrintBatchReadyItem[] = [], missingTemplates = new Map<string, LabelPrintBatchMissingTemplate>(), missingBarcodes: LabelPrintBatchMissingBarcode[] = [];
      for (const skuId of orderedSkuIds) {
        const r = bySku.get(skuId);
        if (!r) {
          missingTemplates.set(`missing-sku:${skuId}`, { productId: skuId, productCode: skuId.slice(0, 8), productName: "商品规格已失效", reason: "该规格不存在或已被删除，无法打印" });
          continue;
        }
        const productId = String(r.product_id), productCode = String(r.product_code), productName = String(r.product_name), template = mapOptTemplate(r);
        if (r.deleted_at !== null || r.product_enabled !== true || r.sku_enabled !== true) {
          const key = r.deleted_at !== null || r.product_enabled !== true ? productId : `disabled-sku:${skuId}`;
          if (!missingTemplates.has(key)) missingTemplates.set(key, { productId, productCode, productName, reason: "商品或规格已停用或删除，无法打印" });
          continue;
        }
        if (!template) {
          if (!missingTemplates.has(productId)) missingTemplates.set(productId, { productId, productCode, productName, reason: input.labelKind === "PRICE_TAG" ? "未上传价格牌 .btw 模板" : "未上传洗水唛 .btw 模板" });
          continue;
        }
        const mainBarcode = r.main_barcode == null ? null : String(r.main_barcode);
        if (input.labelKind === "PRICE_TAG" && !mainBarcode) {
          missingBarcodes.push({ skuId, productCode, productName, colorName: String(r.color_name), fitName: String(r.fit_name), sizeName: String(r.size_name) });
          continue;
        }
        const res = resolveSizeMapping(defaults, overrides, productId, String(r.size_group_id), String(r.fit_id), inferGarmentScopeFromCategory(String(r.category_name ?? "")), String(r.size_id), String(r.size_name));
        readyItems.push({ skuId, productId, productCode, productName, colorName: String(r.color_name), fitName: String(r.fit_name), sizeId: String(r.size_id), sizeName: String(r.size_name), offlineModel: res.offlineModel, offlineSpec: res.offlineSpec, mainBarcode, quantity: qtyBySku.get(skuId)!, template });
      }
      return { labelKind: input.labelKind, readyItems, missingTemplates: [...missingTemplates.values()], missingBarcodes };
    });
  }
}
