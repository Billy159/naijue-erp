import type { PgClient, PgPool } from "./pg-transactions.ts";

export type ColorPhotoSlot = "FRONT" | "BACK" | "HANG_TAG" | "DETAIL";
export type ColorPhotoSource = "MOBILE" | "WEB";
export type ColorPhotoMime = "image/png" | "image/jpeg" | "image/webp";

export interface ProductColorPhotoRow {
  readonly id: string;
  readonly productId: string;
  readonly colorId: string;
  readonly slot: ColorPhotoSlot;
  readonly filePath: string;
  readonly thumbPath: string;
  readonly mime: ColorPhotoMime;
  readonly byteSize: number;
  readonly displayOrder: number;
  readonly source: ColorPhotoSource;
  readonly createdAt: string;
}

export interface ProductColorPhotoSummary {
  readonly productId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly colorId: string;
  readonly colorName: string;
  readonly lastPurchaseDate: string | null;
  readonly hasFront: boolean;
  readonly hasBack: boolean;
  readonly hasHangTag: boolean;
  readonly detailCount: number;
  readonly totalCount: number;
  readonly isComplete: boolean;
  readonly exactBarcodeMatch?: boolean;
}

export interface ProductColorPhotoQueueResult {
  readonly pendingCount: number;
  readonly doneCount: number;
  readonly hasMore: boolean;
  readonly items: readonly ProductColorPhotoSummary[];
}

export interface ProductColorGroup {
  readonly colorId: string;
  readonly colorName: string;
  readonly front: ProductColorPhotoRow | null;
  readonly back: ProductColorPhotoRow | null;
  readonly hangTag: ProductColorPhotoRow | null;
  readonly details: readonly ProductColorPhotoRow[];
  readonly isComplete: boolean;
}

export interface ProductColorPhotosDetail {
  readonly productId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly colors: readonly ProductColorGroup[];
}

export class ProductColorPhotoError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function mapRow(r: Record<string, unknown>): ProductColorPhotoRow {
  return {
    id: String(r.id),
    productId: String(r.product_id),
    colorId: String(r.color_id),
    slot: r.slot as ColorPhotoSlot,
    filePath: String(r.file_path),
    thumbPath: String(r.thumb_path),
    mime: r.mime as ColorPhotoMime,
    byteSize: Number(r.byte_size),
    displayOrder: Number(r.display_order),
    source: r.source as ColorPhotoSource,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  };
}

function buildGroups(
  colors: readonly { readonly colorId: string; readonly colorName: string }[],
  photos: readonly ProductColorPhotoRow[],
): ProductColorGroup[] {
  const byColor = new Map<string, ProductColorPhotoRow[]>();
  for (const p of photos) {
    const arr = byColor.get(p.colorId);
    if (arr) arr.push(p);
    else byColor.set(p.colorId, [p]);
  }
  return colors.map(c => {
    const list = byColor.get(c.colorId) ?? [];
    const front = list.find(x => x.slot === "FRONT") ?? null;
    const back = list.find(x => x.slot === "BACK") ?? null;
    const hangTag = list.find(x => x.slot === "HANG_TAG") ?? null;
    const details = list
      .filter(x => x.slot === "DETAIL")
      .sort((a, b) => a.displayOrder - b.displayOrder || a.createdAt.localeCompare(b.createdAt));
    return {
      colorId: c.colorId,
      colorName: c.colorName,
      front,
      back,
      hangTag,
      details,
      isComplete: Boolean(front && back && hangTag),
    };
  });
}

export class PostgresProductColorPhotoStore {
  private readonly pool: PgPool;
  constructor(pool: PgPool) {
    this.pool = pool;
  }

  private async withClient<T>(fn: (client: PgClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  }

  async getPublicToken(): Promise<string> {
    return this.withClient(async client => {
      const res = await client.query("SELECT public_token FROM naijue_erp.product_color_photo_config WHERE id = 1");
      const token = res.rows[0]?.public_token;
      if (typeof token !== "string" || !token) {
        throw new ProductColorPhotoError("SCHEMA_NOT_READY", "商品实拍图配置尚未初始化", 503);
      }
      return token;
    });
  }

  async listQueue(input: { readonly tab: "pending" | "done"; readonly query: string; readonly limit: number; readonly offset?: number }): Promise<ProductColorPhotoQueueResult> {
    return this.withClient(async client => {
      const q = input.query.trim();
      const hasQuery = q.length > 0;
      const qLike = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
      const offset = Math.max(0, Math.floor(input.offset ?? 0));
      const res = await client.query(`
        WITH active_pc AS (
          SELECT DISTINCT
            p.id AS product_id,
            p.product_code AS product_code,
            p.name AS product_name,
            c.id AS color_id,
            c.name AS color_name
          FROM naijue_erp.sku s
          JOIN naijue_erp.product p ON p.id = s.product_id AND p.deleted_at IS NULL AND p.enabled = true
          JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL
          WHERE s.enabled = true
        ),
        latest_purchase AS (
          SELECT s.product_id, s.color_id, MAX(ph.business_date) AS last_purchase_date
          FROM naijue_erp.purchase_line pl
          JOIN naijue_erp.purchase_header ph ON ph.id = pl.purchase_id
          JOIN naijue_erp.sku s ON s.id = pl.sku_id
          WHERE ph.status = 'APPROVED' AND ph.business_type = 'PURCHASE' AND pl.is_current = true
          GROUP BY s.product_id, s.color_id
        ),
        photo_stats AS (
          SELECT
            product_id,
            color_id,
            BOOL_OR(slot = 'FRONT') AS has_front,
            BOOL_OR(slot = 'BACK') AS has_back,
            BOOL_OR(slot = 'HANG_TAG') AS has_hang_tag,
            COUNT(*) FILTER (WHERE slot = 'DETAIL')::int AS detail_count,
            COUNT(*)::int AS total_count
          FROM naijue_erp.product_color_photo
          GROUP BY product_id, color_id
        ),
        combined AS (
          SELECT
            a.product_id,
            a.product_code,
            a.product_name,
            a.color_id,
            a.color_name,
            lp.last_purchase_date,
            to_char(lp.last_purchase_date, 'YYYY-MM-DD') AS last_purchase_date_text,
            COALESCE(ps.has_front, false) AS has_front,
            COALESCE(ps.has_back, false) AS has_back,
            COALESCE(ps.has_hang_tag, false) AS has_hang_tag,
            COALESCE(ps.detail_count, 0) AS detail_count,
            COALESCE(ps.total_count, 0) AS total_count,
            (COALESCE(ps.has_front, false) AND COALESCE(ps.has_back, false) AND COALESCE(ps.has_hang_tag, false)) AS is_complete,
            CASE WHEN $1::text <> '' THEN EXISTS (
              SELECT 1 FROM naijue_erp.sku s2
              JOIN naijue_erp.sku_barcode sb ON sb.sku_id = s2.id
              WHERE s2.product_id = a.product_id AND s2.color_id = a.color_id AND sb.enabled = true AND sb.barcode = $1
            ) ELSE false END AS exact_barcode_match
          FROM active_pc a
          LEFT JOIN latest_purchase lp ON lp.product_id = a.product_id AND lp.color_id = a.color_id
          LEFT JOIN photo_stats ps ON ps.product_id = a.product_id AND ps.color_id = a.color_id
        ),
        totals AS (
          SELECT
            COUNT(*) FILTER (WHERE NOT is_complete)::int AS pending_count,
            COUNT(*) FILTER (WHERE is_complete)::int AS done_count
          FROM combined
        )
        SELECT c.*, t.pending_count, t.done_count
        FROM combined c
        CROSS JOIN totals t
        WHERE (
          ($1::text <> '' AND (
            c.exact_barcode_match
            OR c.product_code ILIKE $2 ESCAPE '\\'
            OR c.product_name ILIKE $2 ESCAPE '\\'
            OR c.color_name ILIKE $2 ESCAPE '\\'
          ))
          OR ($1::text = '' AND (($3::text = 'pending' AND NOT c.is_complete) OR ($3::text = 'done' AND c.is_complete)))
        )
        ORDER BY
          c.exact_barcode_match DESC,
          c.last_purchase_date DESC NULLS LAST,
          c.product_code ASC,
          c.color_name ASC
        LIMIT $4 OFFSET $5
      `, [q, qLike, input.tab, input.limit + 1, offset]);

      const hasMore = res.rows.length > input.limit;
      const pageRows = hasMore ? res.rows.slice(0, input.limit) : res.rows;

      let pendingCount = 0;
      let doneCount = 0;
      if (pageRows.length > 0) {
        pendingCount = Number(pageRows[0]!.pending_count ?? 0);
        doneCount = Number(pageRows[0]!.done_count ?? 0);
      } else {
        const counts = await client.query(`
          WITH active_pc AS (
            SELECT DISTINCT p.id AS product_id, c.id AS color_id
            FROM naijue_erp.sku s
            JOIN naijue_erp.product p ON p.id = s.product_id AND p.deleted_at IS NULL AND p.enabled = true
            JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL
            WHERE s.enabled = true
          ),
          ps AS (
            SELECT product_id, color_id,
              (BOOL_OR(slot = 'FRONT') AND BOOL_OR(slot = 'BACK') AND BOOL_OR(slot = 'HANG_TAG')) AS is_complete
            FROM naijue_erp.product_color_photo GROUP BY product_id, color_id
          )
          SELECT
            COUNT(*) FILTER (WHERE NOT COALESCE(ps.is_complete, false))::int AS pending_count,
            COUNT(*) FILTER (WHERE COALESCE(ps.is_complete, false))::int AS done_count
          FROM active_pc a LEFT JOIN ps ON ps.product_id = a.product_id AND ps.color_id = a.color_id
        `);
        pendingCount = Number(counts.rows[0]?.pending_count ?? 0);
        doneCount = Number(counts.rows[0]?.done_count ?? 0);
      }

      const items: ProductColorPhotoSummary[] = pageRows.map(r => {
        const lastPurchaseDate = typeof r.last_purchase_date_text === "string" && r.last_purchase_date_text.length >= 10
          ? r.last_purchase_date_text.slice(0, 10)
          : null;
        return {
          productId: String(r.product_id),
          productCode: String(r.product_code),
          productName: String(r.product_name),
          colorId: String(r.color_id),
          colorName: String(r.color_name),
          lastPurchaseDate,
          hasFront: Boolean(r.has_front),
          hasBack: Boolean(r.has_back),
          hasHangTag: Boolean(r.has_hang_tag),
          detailCount: Number(r.detail_count),
          totalCount: Number(r.total_count),
          isComplete: Boolean(r.is_complete),
          ...(hasQuery && Boolean(r.exact_barcode_match) ? { exactBarcodeMatch: true } : {}),
        };
      });

      return { pendingCount, doneCount, hasMore, items };
    });
  }

  async getProductColorPhotos(productId: string): Promise<ProductColorPhotosDetail> {
    return this.withClient(async client => {
      const prod = await client.query(
        "SELECT id, product_code, name FROM naijue_erp.product WHERE id = $1 AND deleted_at IS NULL",
        [productId],
      );
      const p = prod.rows[0];
      if (!p) throw new ProductColorPhotoError("PRODUCT_NOT_FOUND", "商品不存在或已删除", 404);

      const colorsRes = await client.query(`
        SELECT DISTINCT c.id AS color_id, c.name AS color_name
        FROM naijue_erp.sku s
        JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL
        WHERE s.product_id = $1 AND s.enabled = true
        ORDER BY c.name ASC
      `, [productId]);

      const photosRes = await client.query(`
        SELECT id, product_id, color_id, slot, file_path, thumb_path, mime, byte_size, display_order, source, created_at
        FROM naijue_erp.product_color_photo
        WHERE product_id = $1
        ORDER BY slot ASC, display_order ASC, created_at ASC
      `, [productId]);

      const colors = colorsRes.rows.map(r => ({ colorId: String(r.color_id), colorName: String(r.color_name) }));
      const photos = photosRes.rows.map(mapRow);
      return {
        productId: String(p.id),
        productCode: String(p.product_code),
        productName: String(p.name),
        colors: buildGroups(colors, photos),
      };
    });
  }

  async assertProductColorExists(productId: string, colorId: string): Promise<void> {
    await this.withClient(async client => {
      const res = await client.query(`
        SELECT 1 AS ok
        FROM naijue_erp.sku s
        JOIN naijue_erp.product p ON p.id = s.product_id AND p.deleted_at IS NULL
        JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL
        WHERE s.product_id = $1 AND s.color_id = $2 AND s.enabled = true
        LIMIT 1
      `, [productId, colorId]);
      if (res.rows.length === 0) {
        throw new ProductColorPhotoError("PRODUCT_COLOR_NOT_FOUND", "该商品下不存在指定颜色", 404);
      }
    });
  }

  async savePhoto(input: {
    readonly id: string;
    readonly productId: string;
    readonly colorId: string;
    readonly slot: ColorPhotoSlot;
    readonly filePath: string;
    readonly thumbPath: string;
    readonly mime: ColorPhotoMime;
    readonly byteSize: number;
    readonly source: ColorPhotoSource;
    readonly uploadedByAccountId: string | null;
  }): Promise<{ readonly photo: ProductColorPhotoRow; readonly replacedFiles: readonly string[] }> {
    const client = await this.pool.connect();
    let began = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      began = true;
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${input.productId}:${input.colorId}`]);

      const valid = await client.query(`
        SELECT 1 AS ok
        FROM naijue_erp.sku s
        JOIN naijue_erp.product p ON p.id = s.product_id AND p.deleted_at IS NULL
        JOIN naijue_erp.color c ON c.id = s.color_id AND c.deleted_at IS NULL
        WHERE s.product_id = $1 AND s.color_id = $2 AND s.enabled = true
        LIMIT 1
      `, [input.productId, input.colorId]);
      if (valid.rows.length === 0) {
        throw new ProductColorPhotoError("PRODUCT_COLOR_NOT_FOUND", "该商品下不存在指定颜色", 404);
      }

      const replacedFiles: string[] = [];
      let displayOrder = 0;

      if (input.slot === "DETAIL") {
        const cur = await client.query(`
          SELECT COUNT(*)::int AS cnt, MAX(display_order)::int AS max_ord
          FROM naijue_erp.product_color_photo
          WHERE product_id = $1 AND color_id = $2 AND slot = 'DETAIL'
        `, [input.productId, input.colorId]);
        const cnt = Number(cur.rows[0]?.cnt ?? 0);
        if (cnt >= 5) {
          throw new ProductColorPhotoError("DETAIL_LIMIT_REACHED", "每个颜色最多上传 5 张细节图", 409);
        }
        displayOrder = cur.rows[0]?.max_ord == null ? 0 : Number(cur.rows[0].max_ord) + 1;
      } else {
        const old = await client.query(`
          DELETE FROM naijue_erp.product_color_photo
          WHERE product_id = $1 AND color_id = $2 AND slot = $3
          RETURNING id, file_path, thumb_path
        `, [input.productId, input.colorId, input.slot]);
        for (const r of old.rows) {
          replacedFiles.push(String(r.file_path), String(r.thumb_path));
        }
      }

      const inserted = await client.query(`
        INSERT INTO naijue_erp.product_color_photo (
          id, product_id, color_id, slot, file_path, thumb_path, mime, byte_size, display_order, source, uploaded_by_account_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        RETURNING id, product_id, color_id, slot, file_path, thumb_path, mime, byte_size, display_order, source, created_at
      `, [
        input.id,
        input.productId,
        input.colorId,
        input.slot,
        input.filePath,
        input.thumbPath,
        input.mime,
        input.byteSize,
        displayOrder,
        input.source,
        input.uploadedByAccountId,
      ]);

      await client.query("COMMIT");
      began = false;
      return { photo: mapRow(inserted.rows[0]!), replacedFiles };
    } catch (err) {
      if (began) {
        try { await client.query("ROLLBACK"); } catch { /* ignore */ }
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async deletePhoto(photoId: string, productId?: string): Promise<{ readonly deleted: boolean; readonly filesToRemove: readonly string[] }> {
    return this.withClient(async client => {
      const res = productId
        ? await client.query(
          "DELETE FROM naijue_erp.product_color_photo WHERE id = $1 AND product_id = $2 RETURNING file_path, thumb_path",
          [photoId, productId],
        )
        : await client.query(
          "DELETE FROM naijue_erp.product_color_photo WHERE id = $1 RETURNING file_path, thumb_path",
          [photoId],
        );
      if (res.rows.length === 0) return { deleted: false, filesToRemove: [] };
      const r = res.rows[0]!;
      return { deleted: true, filesToRemove: [String(r.file_path), String(r.thumb_path)] };
    });
  }

  async getPhotoById(photoId: string): Promise<ProductColorPhotoRow | null> {
    return this.withClient(async client => {
      const res = await client.query(
        "SELECT id, product_id, color_id, slot, file_path, thumb_path, mime, byte_size, display_order, source, created_at FROM naijue_erp.product_color_photo WHERE id = $1",
        [photoId],
      );
      return res.rows[0] ? mapRow(res.rows[0]) : null;
    });
  }
}
