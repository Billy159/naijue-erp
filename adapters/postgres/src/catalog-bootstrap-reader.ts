import { SKU_ORDER } from "./current-form-reader.ts";
import { createHash } from "node:crypto";
import type {
  CatalogBarcodeIndex, CatalogBootstrapProductRecord, CatalogBootstrapQueryInput, CatalogBootstrapReader,
  CatalogBootstrapResponse, CatalogBootstrapWarehouseRecord,
} from "../../../packages/application/src/catalog-bootstrap-ports.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { effectiveOperationalRole, hasAnyStaffRole } from "../../../packages/domain/src/roles.ts";
import { checkedOrdinaryDocumentListOptions, type OrdinaryDocumentRuntime27Capability } from "./ordinary-document-list-reader.ts";
import type { MvccDomainCache } from "./mvcc-domain-cache.ts";
import { runRepeatableReadSnapshot, type PgPool, type PgQuery } from "./pg-transactions.ts";
import { readActiveAccountIdentity, type CurrentIdentity } from "./source-confirmed-read-authorization.ts";

interface CachedCatalogProjection {
  readonly categories: readonly string[]; readonly seasons: readonly string[]; readonly suppliers: readonly string[];
  readonly colors: readonly string[]; readonly fits: readonly string[];
  readonly products: readonly CatalogBootstrapProductRecord[];
  readonly allWarehouses: readonly CatalogBootstrapWarehouseRecord[];
}
type CatalogPayloadBody = Omit<Extract<CatalogBootstrapResponse, { readonly unchanged: false }>, "unchanged" | "stamp">;
interface CachedCatalogEnvelope { readonly stamp: string; readonly payload: CatalogPayloadBody }

export function computeCatalogContentStamp(cacheKey: string, payload: CatalogPayloadBody): string {
  const hash16 = createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
  return `h:${hash16}|${cacheKey}`;
}

function intern(dict: string[], map: Map<string, number>, raw: unknown): number {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return -1;
  const hit = map.get(s);
  if (hit !== undefined) return hit;
  const idx = dict.length;
  dict.push(s);
  map.set(s, idx);
  return idx;
}

export class PostgresCatalogBootstrapReader implements CatalogBootstrapReader {
  readonly #pool: PgPool;
  readonly #runtime27: OrdinaryDocumentRuntime27Capability | undefined;
  readonly #mvccCache: MvccDomainCache | undefined;

  constructor(pool: PgPool, runtime27?: OrdinaryDocumentRuntime27Capability, mvccCache?: MvccDomainCache) {
    if (typeof pool?.connect !== "function") throw new TypeError("Catalog bootstrap reader requires an explicit PostgreSQL pool");
    this.#pool = pool;
    this.#runtime27 = runtime27 ? checkedOrdinaryDocumentListOptions({ profile: "source-confirmed-unified-native-v1", runtime27 }).runtime27 : undefined;
    this.#mvccCache = mvccCache;
  }

  async #resolveIdentityFast(actor: ActorContext, signal: AbortSignal): Promise<CurrentIdentity | null> {
    if (!this.#mvccCache) return null;
    const active = () => { if (signal.aborted) throw new DomainError("CATALOG_BOOTSTRAP_ABORTED", "Catalog bootstrap read aborted"); };
    active();
    const key = `authz:id:${actor.accountId}:${actor.hallId ?? ""}`;
    return this.#mvccCache.memoizeEphemeral(key, () =>
      runRepeatableReadSnapshot(this.#pool, {
        assertActive: active,
        label: "CatalogBootstrapIdentity",
        ...(this.#runtime27 ? { beforeWork: client => this.#runtime27!.assertReady(client, "ORDINARY_DOCUMENT_READ") } : {}),
      }, query => readActiveAccountIdentity(query, actor, "catalog-bootstrap:identity")),
    );
  }

  async #buildCatalogProjection(query: PgQuery, canSeeSupplyChain: boolean): Promise<CachedCatalogProjection> {
    const prodRes = await query(`/* catalog-bootstrap:products */
      WITH sku_specs AS (
        SELECT s.product_id,
          ARRAY_AGG(DISTINCT c.name ORDER BY c.name) AS color_names,
          ARRAY_AGG(DISTINCT f.name ORDER BY f.name) AS fit_names
        FROM naijue_erp.sku s
        JOIN naijue_erp.color c ON c.id = s.color_id
        JOIN naijue_erp.fit f ON f.id = s.fit_id
        GROUP BY s.product_id
      ),
      img_products AS (
        SELECT DISTINCT i.product_id FROM naijue_erp.product_image i
      )
      SELECT p.id, p.product_code, p.name, COALESCE(p.system_item_code, '') AS system_code,
        p.enabled, p.year, p.size_group_id, p.minimum_price::text AS minimum_price, p.retail_price::text AS retail_price,
        p.thickness, p.collar_pants_type,
        p.category_id, c.name AS category_name,
        se.name AS season_name,
        ${canSeeSupplyChain ? "su.name AS supplier_name," : "NULL::text AS supplier_name,"}
        COALESCE(sp.color_names, ARRAY[]::text[]) AS color_names,
        COALESCE(sp.fit_names, ARRAY[]::text[]) AS fit_names,
        (ip.product_id IS NOT NULL) AS has_images
      FROM naijue_erp.product p
      JOIN naijue_erp.product_category c ON c.id = p.category_id
      LEFT JOIN LATERAL (
        SELECT string_agg(d.name, '、' ORDER BY d.display_order, d.id) AS name
        FROM naijue_erp.season d WHERE d.id = ANY(p.season_ids)
      ) se ON true
      ${canSeeSupplyChain ? "LEFT JOIN naijue_erp.supplier su ON su.id = p.supplier_id" : ""}
      LEFT JOIN sku_specs sp ON sp.product_id = p.id
      LEFT JOIN img_products ip ON ip.product_id = p.id
      WHERE p.deleted_at IS NULL
      ORDER BY p.product_code COLLATE "C" ASC, p.id ASC
      LIMIT 20000`);

    const whRes = await query(`/* catalog-bootstrap:warehouses */
      SELECT w.id, w.name, w.hall_id, h.name AS hall_name, h.enabled AS hall_enabled
      FROM naijue_erp.warehouse w
      JOIN naijue_erp.hall h ON h.id = w.hall_id
      WHERE w.enabled = true
      ORDER BY w.name ASC, w.id ASC
      LIMIT 1000`);

    const categories: string[] = [], seasons: string[] = [], suppliers: string[] = [], colors: string[] = [], fits: string[] = [];
    const catMap = new Map<string, number>(), seaMap = new Map<string, number>(), supMap = new Map<string, number>(), colMap = new Map<string, number>(), fitMap = new Map<string, number>();

    const products: CatalogBootstrapProductRecord[] = prodRes.rows.map(r => {
      const categoryIdx = intern(categories, catMap, r.category_name);
      const seasonIdx = intern(seasons, seaMap, r.season_name);
      const supplierIdx = canSeeSupplyChain ? intern(suppliers, supMap, r.supplier_name) : -1;
      const colorIdxs = Array.isArray(r.color_names) ? r.color_names.map(n => intern(colors, colMap, n)).filter(i => i >= 0) : [];
      const fitIdxs = Array.isArray(r.fit_names) ? r.fit_names.map(n => intern(fits, fitMap, n)).filter(i => i >= 0) : [];
      const yearText = canSeeSupplyChain && r.year !== null && r.year !== undefined ? String(r.year) : "";
      const thickness = typeof r.thickness === "string" ? r.thickness.trim() : "";
      const collar = typeof r.collar_pants_type === "string" ? r.collar_pants_type.trim() : "";
      return {
        id: String(r.id),
        code: String(r.product_code),
        name: String(r.name),
        systemCode: typeof r.system_code === "string" ? r.system_code : "",
        categoryId: String(r.category_id), categoryIdx,
        seasonIdx,
        supplierIdx,
        sizeGroupId: String(r.size_group_id), minimumPrice: typeof r.minimum_price === "string" ? r.minimum_price : null,
        retailPrice: typeof r.retail_price === "string" ? r.retail_price : "",
        ...(yearText ? { year: yearText } : {}),
        ...(thickness ? { thickness } : {}),
        ...(collar ? { collarPantsType: collar } : {}),
        colorIdxs,
        fitIdxs,
        ...(r.enabled === false ? { disabled: true as const } : {}),
        ...(r.has_images === true ? { hasImages: true as const } : {}),
      };
    });

    const allWarehouses: CatalogBootstrapWarehouseRecord[] = whRes.rows.map(w => ({
      id: String(w.id),
      name: String(w.name),
      hallId: String(w.hall_id),
      hallName: String(w.hall_name),
      hallEnabled: Boolean(w.hall_enabled),
    }));

    return { categories, seasons, suppliers, colors, fits, products, allWarehouses };
  }

  async #readSalespersonTransferWarehouseIds(query: PgQuery, hallId: string): Promise<readonly string[]> {
    const run = async () => {
      const res = await query(
        `/* catalog-bootstrap:sp-wh */ SELECT DISTINCT w.id
         FROM naijue_erp.warehouse w
         WHERE w.enabled = true
           AND EXISTS (
             SELECT 1 FROM naijue_erp.transfer_header h
             JOIN naijue_erp.warehouse fw ON fw.id = h.from_warehouse_id
             JOIN naijue_erp.warehouse tw ON tw.id = h.to_warehouse_id
             WHERE h.status <> 'VOID'
               AND (h.from_warehouse_id = w.id OR h.to_warehouse_id = w.id)
               AND (fw.hall_id = $1::uuid OR tw.hall_id = $1::uuid OR (h.created_hall_id = $1::uuid AND h.created_role = 'SALESPERSON'))
           )
         ORDER BY w.id`,
        [hallId],
      );
      return res.rows.map(r => String(r.id));
    };
    return this.#mvccCache
      ? this.#mvccCache.getOrCompute(query, ["CATALOG", "TRANSFERS"], "cb:sp-wh", hallId, run, 64)
      : run();
  }

  private async barcodeIndex(query: PgQuery, products: readonly CatalogBootstrapProductRecord[]): Promise<CatalogBarcodeIndex> {
    const load = async (): Promise<CatalogBarcodeIndex> => {
      const { rows } = await query(`/* catalog-bootstrap:barcode-index */
        SELECT s.id, s.sku_code, s.product_id, s.color_id, s.fit_id, s.size_id, s.enabled,
          (s.enabled AND p.enabled AND c.enabled AND f.enabled AND c.deleted_at IS NULL AND f.deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM naijue_erp.product_category pc WHERE pc.id=p.category_id AND pc.deleted_at IS NOT NULL)
            AND m.size_id IS NOT NULL) AS usable, (f.code = '5') IS TRUE AS standard_fit,
          c.name AS color_name, f.name AS fit_name, z.name AS size_name,
          b.barcode, b.barcode_kind, b.enabled AS barcode_enabled
        FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id=s.product_id AND p.deleted_at IS NULL
        JOIN naijue_erp.color c ON c.id=s.color_id JOIN naijue_erp.fit f ON f.id=s.fit_id
        JOIN naijue_erp.size z ON z.id=s.size_id LEFT JOIN naijue_erp.sku_barcode b ON b.sku_id=s.id
        LEFT JOIN naijue_erp.size_group_member m ON m.size_group_id=p.size_group_id AND m.size_id=s.size_id
        WHERE s.product_id = ANY($1::uuid[])
        ORDER BY ${SKU_ORDER}, b.barcode COLLATE "C",b.id`, [products.map(p => p.id)]);
      const skus = new Map<string, CatalogBarcodeIndex["skus"][number]>();
      const barcodes: CatalogBarcodeIndex["barcodes"][number][] = [];
      for (const r of rows) {
        const id = String(r.id), productId = String(r.product_id);
        if (!skus.has(id)) skus.set(id, { id, productId, standardFit: r.standard_fit === true, usable: r.usable === true, skuCode: String(r.sku_code), colorId: String(r.color_id), fitId: String(r.fit_id),
          sizeId: String(r.size_id), colorName: String(r.color_name), fitName: String(r.fit_name),
          sizeName: String(r.size_name), enabled: r.enabled === true, mainBarcode: null });
        if (typeof r.barcode !== "string") continue;
        const kind = r.barcode_kind === "MAIN" ? "MAIN" : "LEGACY";
        if (kind === "MAIN" && r.barcode_enabled === true) skus.get(id)!.mainBarcode = r.barcode;
        barcodes.push({ barcode: r.barcode, skuId: id, productId, kind, enabled: r.barcode_enabled === true });
      }
      return { skus: [...skus.values()], barcodes };
    };
    return this.#mvccCache ? this.#mvccCache.getOrCompute(query, ["CATALOG"], "cb:barcodes", "all", load, 2) : load();
  }

  async readBootstrap(actor: ActorContext, input: CatalogBootstrapQueryInput, signal: AbortSignal): Promise<CatalogBootstrapResponse> {
    const active = () => { if (signal.aborted) throw new DomainError("CATALOG_BOOTSTRAP_ABORTED", "Catalog bootstrap read aborted"); };
    active();

    if (this.#mvccCache) {
      const fastIdentity = await this.#resolveIdentityFast(actor, signal);
      if (fastIdentity) {
        const opRole = effectiveOperationalRole(fastIdentity);
        const canSeeSupplyChain = hasAnyStaffRole(fastIdentity, "ADMIN", "WAREHOUSE");
        const isSp = opRole === "SALESPERSON";
        const domains = isSp ? (["CATALOG", "TRANSFERS"] as const) : (["CATALOG"] as const);
        const cacheKey = (isSp ? `sc:${canSeeSupplyChain ? 1 : 0}:sp:${fastIdentity.hallId ?? ""}` : `sc:${canSeeSupplyChain ? 1 : 0}:all`) + (input.includeBarcodeIndex ? ":barcodes" : "");
        const fastHit = this.#mvccCache.tryGetFast<CachedCatalogEnvelope>(domains, "cb:payload", cacheKey);
        if (fastHit) {
          if (input.ifNoneMatchStamp === fastHit.value.stamp) return { unchanged: true, stamp: fastHit.value.stamp };
          return { unchanged: false, stamp: fastHit.value.stamp, ...fastHit.value.payload };
        }
      }
    }

    return runRepeatableReadSnapshot(this.#pool, {
      assertActive: active,
      label: "CatalogBootstrap",
      checkAfterCommit: false,
      ...(this.#runtime27 ? { beforeWork: client => this.#runtime27!.assertReady(client, "ORDINARY_DOCUMENT_READ") } : {}),
    }, async query => {
      const identity = await readActiveAccountIdentity(query, actor, "catalog-bootstrap:identity");
      active();
      const readyRow = (await query("/* catalog-bootstrap:ready */ SELECT naijue_erp.standard_business_ready() AS ready")).rows[0];
      requireDomain(readyRow?.ready === true, "ORDINARY_DOCUMENTS_NOT_READY", "Catalog bootstrap is not published");

      const opRole = effectiveOperationalRole(identity);
      const canSeeSupplyChain = hasAnyStaffRole(identity, "ADMIN", "WAREHOUSE");
      const isSp = opRole === "SALESPERSON";
      const domains = isSp ? (["CATALOG", "TRANSFERS"] as const) : (["CATALOG"] as const);
      const cacheKey = (isSp ? `sc:${canSeeSupplyChain ? 1 : 0}:sp:${identity.hallId ?? ""}` : `sc:${canSeeSupplyChain ? 1 : 0}:all`) + (input.includeBarcodeIndex ? ":barcodes" : "");

      const computeEnvelope = async (): Promise<CachedCatalogEnvelope> => {
        const baseKey = `sc:${canSeeSupplyChain ? 1 : 0}`;
        const base = this.#mvccCache
          ? await this.#mvccCache.getOrCompute(query, ["CATALOG"], "cb:base", baseKey, () => this.#buildCatalogProjection(query, canSeeSupplyChain), 4)
          : await this.#buildCatalogProjection(query, canSeeSupplyChain);
        const transferWarehouseIds = isSp
          ? (identity.hallId ? await this.#readSalespersonTransferWarehouseIds(query, identity.hallId) : [])
          : undefined;
        const payload: CatalogPayloadBody = {
          canSeeSupplyChain,
          categories: base.categories,
          seasons: base.seasons,
          suppliers: base.suppliers,
          colors: base.colors,
          fits: base.fits,
          products: opRole === "ADMIN" || opRole === "WAREHOUSE" || isSp ? base.products : base.products.map(({ minimumPrice: _, ...item }) => item),
          warehouses: base.allWarehouses,
          ...(transferWarehouseIds !== undefined ? { transferWarehouseIds } : {}),
        };
        const result = input.includeBarcodeIndex ? {
          ...payload, baseStamp: computeCatalogContentStamp(cacheKey.slice(0, -":barcodes".length), payload),
          barcodeIndex: await this.barcodeIndex(query, base.products),
        } : payload;
        return { stamp: computeCatalogContentStamp(cacheKey, result), payload: result };
      };

      const envelope = this.#mvccCache
        ? await this.#mvccCache.getOrCompute(query, domains, "cb:payload", cacheKey, computeEnvelope, 32)
        : await computeEnvelope();
      if (input.ifNoneMatchStamp === envelope.stamp) return { unchanged: true, stamp: envelope.stamp };
      return { unchanged: false, stamp: envelope.stamp, ...envelope.payload };
    });
  }
}
