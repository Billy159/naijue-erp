import { runRepeatableReadSnapshot, type PgClient, type PgPool, type PgQuery } from "./pg-transactions.ts";
import { ProductColorPhotoError, type ColorPhotoMime, type ColorPhotoSlot, type ColorPhotoSource, type ProductColorGroup, type ProductColorPhotoQueueResult, type ProductColorPhotoRow, type ProductColorPhotosDetail, type ProductColorPhotoStorePort, type ProductColorPhotoSummary, type RetouchedImageRole, type RetouchedProductImageRow } from "../../../packages/application/src/product-color-photo-ports.ts";

function mapRow(r: Record<string, unknown>): ProductColorPhotoRow {
  return { id: String(r.id), productId: String(r.product_id), colorId: String(r.color_id), slot: r.slot as ColorPhotoSlot, filePath: String(r.file_path), thumbPath: String(r.thumb_path), mime: r.mime as ColorPhotoMime, byteSize: Number(r.byte_size), displayOrder: Number(r.display_order), source: r.source as ColorPhotoSource, createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at) };
}
function mapRetouchedRow(r: Record<string, unknown>): RetouchedProductImageRow {
  return { id: String(r.id), productId: String(r.product_id), role: (r.image_role ? String(r.image_role) : null) as RetouchedImageRole | null, colorId: r.color_id ? String(r.color_id) : null, fileRef: String(r.file_ref), mime: r.mime as ColorPhotoMime, byteSize: Number(r.byte_size), displayOrder: Number(r.display_order), createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at) };
}
function buildGroups(colors: readonly { readonly colorId: string; readonly colorName: string }[], photos: readonly ProductColorPhotoRow[]): ProductColorGroup[] {
  const byColor = new Map<string, ProductColorPhotoRow[]>();
  for (const p of photos) { const a = byColor.get(p.colorId); if (a) a.push(p); else byColor.set(p.colorId, [p]); }
  return colors.map(c => {
    const list = byColor.get(c.colorId) ?? [], front = list.find(x => x.slot === "FRONT") ?? null, back = list.find(x => x.slot === "BACK") ?? null, hangTag = list.find(x => x.slot === "HANG_TAG") ?? null;
    const details = list.filter(x => x.slot === "DETAIL").sort((a, b) => a.displayOrder - b.displayOrder || a.createdAt.localeCompare(b.createdAt));
    return { colorId: c.colorId, colorName: c.colorName, front, back, hangTag, details, isComplete: Boolean(front && back && hangTag && details.length >= 3) };
  });
}

export class PostgresProductColorPhotoStore implements ProductColorPhotoStorePort {
  private readonly pool: PgPool;
  private readonly mvccCache: import("./mvcc-domain-cache.ts").MvccDomainCache | undefined;
  constructor(pool: PgPool, mvccCache?: import("./mvcc-domain-cache.ts").MvccDomainCache) { this.pool = pool; this.mvccCache = mvccCache; }
  private async withClient<T>(fn: (client: PgClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { return await fn(client); } finally { client.release(); }
  }
  private cachedRead<T>(domains: readonly ("CATALOG" | "PURCHASES" | "PHOTOS")[], bucket: string, key: string, fn: (q: PgQuery) => Promise<T>, max = 128): Promise<T> {
    if (!this.mvccCache) return this.withClient(c => fn((s, v) => c.query(s, v)));
    return runRepeatableReadSnapshot(this.pool, { assertActive: () => {}, label: "ColorPhotos" }, query => this.mvccCache!.getOrCompute(query, domains, bucket, key, () => fn(query), max));
  }
  async getPublicToken(): Promise<string> {
    return this.cachedRead(["PHOTOS"], "pcp:token", "1", async q => {
      const token = (await q("SELECT public_token FROM naijue_erp.product_color_photo_config WHERE id = 1")).rows[0]?.public_token;
      if (typeof token !== "string" || !token) throw new ProductColorPhotoError("SCHEMA_NOT_READY", "商品实拍图配置尚未初始化", 503);
      return token;
    }, 4);
  }
  async listQueue(input: { readonly tab: "pending" | "done"; readonly query: string; readonly limit: number; readonly offset?: number }): Promise<ProductColorPhotoQueueResult> {
    const q = input.query.trim(), hasQuery = q.length > 0, qLike = `%${q.replace(/[%_\\]/g, "\\$&")}%`, offset = Math.max(0, Math.floor(input.offset ?? 0));
    return this.cachedRead(["CATALOG", "PURCHASES", "PHOTOS"], "pcp:queue", JSON.stringify([input.tab, q, input.limit, offset]), async runQ => {
      const client = { query: runQ };
      const res = await client.query(`
        WITH active_pc AS (
          SELECT DISTINCT p.id AS product_id, p.product_code AS product_code, p.name AS product_name, c.id AS color_id, c.name AS color_name
          FROM naijue_erp.sku s
          JOIN naijue_erp.product p ON p.id = s.product_id AND p.deleted_at IS NULL AND p.enabled = true
          JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL AND c.enabled = true
          LEFT JOIN naijue_erp.product_category pc1 ON pc1.id = p.category_id
          LEFT JOIN naijue_erp.product_category pc0 ON pc0.id = pc1.parent_id
          WHERE s.enabled = true
            AND COALESCE(pc1.name, '') !~ '辅料及其他|配饰|饰品|鞋帽|箱包|内衣' AND COALESCE(pc0.name, '') !~ '辅料及其他|配饰|饰品|鞋帽|箱包|内衣'
            AND p.name !~ '样衣|样品|虚拟|围巾|丝巾|披肩|袜|领带|领结|皮带|腰带|帽子|手套|内裤|平角裤|三角裤|鞋|靴|背包|手包|钱包|公文包|礼盒|礼袋|手提袋|衣架|配饰|袖扣|胸针|眼镜|雨伞|毛巾|赠品' AND p.product_code !~ '虚拟'
        ), latest_purchase AS (
          SELECT s.product_id, s.color_id, MAX(ph.business_date) AS last_purchase_date
          FROM naijue_erp.purchase_line pl JOIN naijue_erp.purchase_header ph ON ph.id = pl.purchase_id JOIN naijue_erp.sku s ON s.id = pl.sku_id
          WHERE ph.status = 'APPROVED' AND ph.business_type = 'PURCHASE' AND pl.is_current = true
          GROUP BY s.product_id, s.color_id
        ), photo_stats AS (
          SELECT product_id, color_id, BOOL_OR(slot = 'FRONT') AS has_front, BOOL_OR(slot = 'BACK') AS has_back, BOOL_OR(slot = 'HANG_TAG') AS has_hang_tag,
            COUNT(*) FILTER (WHERE slot = 'DETAIL')::int AS detail_count, COUNT(*)::int AS total_count
          FROM naijue_erp.product_color_photo GROUP BY product_id, color_id
        ), retouched_stats AS (
          -- Candidate studio retouched product_image refs on active products with a completed mobile-photo color; HTTP layer verifies manifest commandKey prefix 'retouch-'.
          SELECT i.product_id, ARRAY_AGG(i.file_ref ORDER BY i.display_order ASC, i.created_at ASC) AS retouched_file_refs
          FROM naijue_erp.product_image i
          WHERE i.file_ref LIKE 'staged-product-media:%'
            AND i.image_role IN ('MAIN', 'WHITE_BACKGROUND', 'HANG_TAG', 'DETAIL')
            AND EXISTS (
              SELECT 1 FROM naijue_erp.product_color_photo pcp
              JOIN naijue_erp.color c ON c.id = pcp.color_id AND c.deleted_at IS NULL AND c.enabled = true
              WHERE pcp.product_id = i.product_id
                AND EXISTS (SELECT 1 FROM naijue_erp.sku s WHERE s.product_id = pcp.product_id AND s.color_id = pcp.color_id AND s.enabled = true)
              GROUP BY pcp.color_id
              HAVING BOOL_OR(pcp.slot = 'FRONT') AND BOOL_OR(pcp.slot = 'BACK') AND BOOL_OR(pcp.slot = 'HANG_TAG') AND COUNT(*) FILTER (WHERE pcp.slot = 'DETAIL') >= 3
            )
          GROUP BY i.product_id
        ), combined AS (
          SELECT a.product_id, a.product_code, a.product_name, a.color_id, a.color_name, lp.last_purchase_date,
            to_char(lp.last_purchase_date, 'YYYY-MM-DD') AS last_purchase_date_text,
            COALESCE(ps.has_front, false) AS has_front, COALESCE(ps.has_back, false) AS has_back, COALESCE(ps.has_hang_tag, false) AS has_hang_tag,
            COALESCE(ps.detail_count, 0) AS detail_count, COALESCE(ps.total_count, 0) AS total_count,
            COALESCE(rs.retouched_file_refs, ARRAY[]::text[]) AS retouched_file_refs,
            (COALESCE(ps.has_front, false) AND COALESCE(ps.has_back, false) AND COALESCE(ps.has_hang_tag, false) AND COALESCE(ps.detail_count, 0) >= 3) AS is_complete,
            CASE WHEN $1::text <> '' THEN EXISTS (
              SELECT 1 FROM naijue_erp.sku s2 JOIN naijue_erp.sku_barcode sb ON sb.sku_id = s2.id
              WHERE s2.product_id = a.product_id AND s2.color_id = a.color_id AND s2.enabled = true AND sb.enabled = true AND sb.barcode = $1
            ) ELSE false END AS exact_barcode_match
          FROM active_pc a
          LEFT JOIN latest_purchase lp ON lp.product_id = a.product_id AND lp.color_id = a.color_id
          LEFT JOIN photo_stats ps ON ps.product_id = a.product_id AND ps.color_id = a.color_id
          LEFT JOIN retouched_stats rs ON rs.product_id = a.product_id
        ), totals AS (
          SELECT COUNT(*) FILTER (WHERE NOT is_complete)::int AS pending_count, COUNT(*) FILTER (WHERE is_complete)::int AS done_count FROM combined
        )
        SELECT c.*, t.pending_count, t.done_count FROM combined c CROSS JOIN totals t
        WHERE (($1::text <> '' AND (c.exact_barcode_match OR c.product_code ILIKE $2 ESCAPE '\\' OR c.product_name ILIKE $2 ESCAPE '\\' OR c.color_name ILIKE $2 ESCAPE '\\'))
          OR ($1::text = '' AND (($3::text = 'pending' AND NOT c.is_complete) OR ($3::text = 'done' AND c.is_complete))))
        ORDER BY c.exact_barcode_match DESC, c.last_purchase_date DESC NULLS LAST, c.product_code ASC, c.color_name ASC, c.product_id ASC, c.color_id ASC
        LIMIT $4 OFFSET $5`, [q, qLike, input.tab, input.limit + 1, offset]);
      const hasMore = res.rows.length > input.limit, pageRows = hasMore ? res.rows.slice(0, input.limit) : res.rows;
      let pendingCount = 0, doneCount = 0;
      if (pageRows.length > 0) { pendingCount = Number(pageRows[0]!.pending_count ?? 0); doneCount = Number(pageRows[0]!.done_count ?? 0); }
      else {
        const counts = await client.query(`WITH active_pc AS (SELECT DISTINCT p.id AS product_id, c.id AS color_id FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id = s.product_id AND p.deleted_at IS NULL AND p.enabled = true JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL AND c.enabled = true LEFT JOIN naijue_erp.product_category pc1 ON pc1.id = p.category_id LEFT JOIN naijue_erp.product_category pc0 ON pc0.id = pc1.parent_id WHERE s.enabled = true AND COALESCE(pc1.name, '') !~ '辅料及其他|配饰|饰品|鞋帽|箱包|内衣' AND COALESCE(pc0.name, '') !~ '辅料及其他|配饰|饰品|鞋帽|箱包|内衣' AND p.name !~ '样衣|样品|虚拟|围巾|丝巾|披肩|袜|领带|领结|皮带|腰带|帽子|手套|内裤|平角裤|三角裤|鞋|靴|背包|手包|钱包|公文包|礼盒|礼袋|手提袋|衣架|配饰|袖扣|胸针|眼镜|雨伞|毛巾|赠品' AND p.product_code !~ '虚拟'), ps AS (SELECT product_id, color_id, (BOOL_OR(slot = 'FRONT') AND BOOL_OR(slot = 'BACK') AND BOOL_OR(slot = 'HANG_TAG') AND COUNT(*) FILTER (WHERE slot = 'DETAIL') >= 3) AS is_complete FROM naijue_erp.product_color_photo GROUP BY product_id, color_id) SELECT COUNT(*) FILTER (WHERE NOT COALESCE(ps.is_complete, false))::int AS pending_count, COUNT(*) FILTER (WHERE COALESCE(ps.is_complete, false))::int AS done_count FROM active_pc a LEFT JOIN ps ON ps.product_id = a.product_id AND ps.color_id = a.color_id`);
        pendingCount = Number(counts.rows[0]?.pending_count ?? 0); doneCount = Number(counts.rows[0]?.done_count ?? 0);
      }
      const items: ProductColorPhotoSummary[] = pageRows.map(r => {
        const refs = Array.isArray(r.retouched_file_refs) ? r.retouched_file_refs.filter((x): x is string => typeof x === "string") : [];
        return { productId: String(r.product_id), productCode: String(r.product_code), productName: String(r.product_name), colorId: String(r.color_id), colorName: String(r.color_name), lastPurchaseDate: typeof r.last_purchase_date_text === "string" && r.last_purchase_date_text.length >= 10 ? r.last_purchase_date_text.slice(0, 10) : null, hasFront: Boolean(r.has_front), hasBack: Boolean(r.has_back), hasHangTag: Boolean(r.has_hang_tag), detailCount: Number(r.detail_count), totalCount: Number(r.total_count), isComplete: Boolean(r.is_complete), ...(refs.length > 0 ? { retouchedFileRefs: refs } : {}), ...(hasQuery && Boolean(r.exact_barcode_match) ? { exactBarcodeMatch: true } : {}) };
      });
      return { pendingCount, doneCount, hasMore, items };
    }, 256);
  }
  async getProductColorPhotos(productId: string): Promise<ProductColorPhotosDetail> {
    return this.cachedRead(["CATALOG", "PHOTOS"], "pcp:detail", productId, async runQ => {
      const client = { query: runQ };
      const p = (await client.query("SELECT id, product_code, name FROM naijue_erp.product WHERE id = $1 AND deleted_at IS NULL AND enabled = true", [productId])).rows[0];
      if (!p) throw new ProductColorPhotoError("PRODUCT_NOT_FOUND", "商品不存在或已停用", 404);
      const colorsRes = await client.query("SELECT DISTINCT c.id AS color_id, c.name AS color_name FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL AND c.enabled = true WHERE s.product_id = $1 AND s.enabled = true ORDER BY c.name ASC", [productId]);
      const photosRes = await client.query("SELECT id, product_id, color_id, slot, file_path, thumb_path, mime, byte_size, display_order, source, created_at FROM naijue_erp.product_color_photo WHERE product_id = $1 ORDER BY slot ASC, display_order ASC, created_at ASC", [productId]);
      const groups = buildGroups(colorsRes.rows.map(r => ({ colorId: String(r.color_id), colorName: String(r.color_name) })), photosRes.rows.map(mapRow));
      const hasCompletedColor = groups.some(g => g.isComplete);
      const retouchedRes = hasCompletedColor
        ? await client.query(
          "SELECT id, product_id, image_role, color_id, file_ref, mime, byte_size, display_order, created_at FROM naijue_erp.product_image WHERE product_id = $1 AND file_ref LIKE 'staged-product-media:%' AND image_role IN ('MAIN', 'WHITE_BACKGROUND', 'HANG_TAG', 'DETAIL') ORDER BY display_order ASC, created_at ASC",
          [productId],
        )
        : { rows: [] };
      return { productId: String(p.id), productCode: String(p.product_code), productName: String(p.name), colors: groups, retouchedImages: retouchedRes.rows.map(mapRetouchedRow) };
    }, 256);
  }
  async assertProductColorExists(productId: string, colorId: string): Promise<void> {
    await this.withClient(async client => {
      const res = await client.query("SELECT 1 AS ok FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id = s.product_id AND p.deleted_at IS NULL AND p.enabled = true JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL AND c.enabled = true WHERE s.product_id = $1 AND s.color_id = $2 AND s.enabled = true LIMIT 1", [productId, colorId]);
      if (res.rows.length === 0) throw new ProductColorPhotoError("PRODUCT_COLOR_NOT_FOUND", "该商品下不存在指定启用颜色", 404);
    });
  }
  async savePhoto(input: { readonly id: string; readonly productId: string; readonly colorId: string; readonly slot: ColorPhotoSlot; readonly filePath: string; readonly thumbPath: string; readonly mime: ColorPhotoMime; readonly byteSize: number; readonly source: ColorPhotoSource; readonly uploadedByAccountId: string | null }): Promise<{ readonly photo: ProductColorPhotoRow; readonly replacedFiles: readonly string[] }> {
    const client = await this.pool.connect();
    let began = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); began = true;
      await client.query("SELECT pg_advisory_xact_lock(hashtext(lower($1)))", [`${input.productId}:${input.colorId}`]);
      const valid = await client.query("SELECT 1 AS ok FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id = s.product_id AND p.deleted_at IS NULL AND p.enabled = true JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL AND c.enabled = true WHERE s.product_id = $1 AND s.color_id = $2 AND s.enabled = true LIMIT 1", [input.productId, input.colorId]);
      if (valid.rows.length === 0) throw new ProductColorPhotoError("PRODUCT_COLOR_NOT_FOUND", "该商品下不存在指定启用颜色", 404);
      const replacedFiles: string[] = []; let displayOrder = 0;
      if (input.slot === "DETAIL") {
        const cur = await client.query("SELECT COUNT(*)::int AS cnt, MAX(display_order)::int AS max_ord FROM naijue_erp.product_color_photo WHERE product_id = $1 AND color_id = $2 AND slot = 'DETAIL'", [input.productId, input.colorId]);
        if (Number(cur.rows[0]?.cnt ?? 0) >= 5) throw new ProductColorPhotoError("DETAIL_LIMIT_REACHED", "每个颜色最多上传 5 张细节图", 409);
        displayOrder = cur.rows[0]?.max_ord == null ? 0 : Number(cur.rows[0].max_ord) + 1;
      } else {
        const old = await client.query("DELETE FROM naijue_erp.product_color_photo WHERE product_id = $1 AND color_id = $2 AND slot = $3 RETURNING file_path, thumb_path", [input.productId, input.colorId, input.slot]);
        for (const r of old.rows) replacedFiles.push(String(r.file_path), String(r.thumb_path));
      }
      const inserted = await client.query("INSERT INTO naijue_erp.product_color_photo (id, product_id, color_id, slot, file_path, thumb_path, mime, byte_size, display_order, source, uploaded_by_account_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, product_id, color_id, slot, file_path, thumb_path, mime, byte_size, display_order, source, created_at", [input.id, input.productId, input.colorId, input.slot, input.filePath, input.thumbPath, input.mime, input.byteSize, displayOrder, input.source, input.uploadedByAccountId]);
      await client.query("COMMIT"); began = false;
      return { photo: mapRow(inserted.rows[0]!), replacedFiles };
    } catch (err) {
      if (began) { try { await client.query("ROLLBACK"); } catch { /* ignore */ } }
      throw err;
    } finally { client.release(); }
  }
  async deletePhoto(photoId: string, productId?: string): Promise<{ readonly deleted: boolean; readonly filesToRemove: readonly string[] }> {
    return this.withClient(async client => {
      const res = productId
        ? await client.query("DELETE FROM naijue_erp.product_color_photo WHERE id = $1 AND product_id = $2 RETURNING file_path, thumb_path", [photoId, productId])
        : await client.query("DELETE FROM naijue_erp.product_color_photo WHERE id = $1 RETURNING file_path, thumb_path", [photoId]);
      if (res.rows.length === 0) return { deleted: false, filesToRemove: [] };
      return { deleted: true, filesToRemove: [String(res.rows[0]!.file_path), String(res.rows[0]!.thumb_path)] };
    });
  }
  async getPhotoById(photoId: string): Promise<ProductColorPhotoRow | null> {
    return this.withClient(async client => {
      const res = await client.query("SELECT id, product_id, color_id, slot, file_path, thumb_path, mime, byte_size, display_order, source, created_at FROM naijue_erp.product_color_photo WHERE id = $1", [photoId]);
      return res.rows[0] ? mapRow(res.rows[0]) : null;
    });
  }
  async getRetouchedImageById(imageId: string): Promise<RetouchedProductImageRow | null> {
    return this.withClient(async client => {
      const res = await client.query(
        `SELECT i.id, i.product_id, i.image_role, i.color_id, i.file_ref, i.mime, i.byte_size, i.display_order, i.created_at
         FROM naijue_erp.product_image i
         JOIN naijue_erp.product p ON p.id = i.product_id AND p.deleted_at IS NULL AND p.enabled = true
         WHERE i.id = $1
           AND i.file_ref LIKE 'staged-product-media:%'
           AND i.image_role IN ('MAIN', 'WHITE_BACKGROUND', 'HANG_TAG', 'DETAIL')
           AND EXISTS (
             SELECT 1 FROM naijue_erp.product_color_photo pcp
             JOIN naijue_erp.color c ON c.id = pcp.color_id AND c.deleted_at IS NULL AND c.enabled = true
             WHERE pcp.product_id = i.product_id
               AND EXISTS (SELECT 1 FROM naijue_erp.sku s WHERE s.product_id = pcp.product_id AND s.color_id = pcp.color_id AND s.enabled = true)
             GROUP BY pcp.color_id
             HAVING BOOL_OR(pcp.slot = 'FRONT') AND BOOL_OR(pcp.slot = 'BACK') AND BOOL_OR(pcp.slot = 'HANG_TAG') AND COUNT(*) FILTER (WHERE pcp.slot = 'DETAIL') >= 3
           )`,
        [imageId],
      );
      return res.rows[0] ? mapRetouchedRow(res.rows[0]) : null;
    });
  }
}
