import { runReadCommittedTransaction, type PgPool, type PgQuery } from "./pg-transactions.ts";
import {
  CHATGPT_IMAGE_MAX_BATCH_ITEMS, chatgptSlot, ProductChatgptImageError,
  type ChatgptBatchInput, type ChatgptSlotInput, type ProductChatgptImageRow,
  type ProductChatgptImagesDetail, type ProductChatgptImageStorePort,
} from "../../../packages/application/src/product-chatgpt-image-ports.ts";
function mapError(error: unknown) {
  return (error as { code?: unknown })?.code === "42P01"
    ? new ProductChatgptImageError("SCHEMA_NOT_READY", "ChatGPT 图片库尚未完成数据库迁移", 503)
    : error;
}
function row(r: Record<string, unknown>): ProductChatgptImageRow {
  return {
    id: String(r.id), productId: String(r.product_id), colorId: String(r.color_id),
    role: r.image_role as ProductChatgptImageRow["role"], displayOrder: Number(r.display_order),
    filePath: String(r.file_path), thumbPath: String(r.thumb_path),
    mime: r.mime as ProductChatgptImageRow["mime"], byteSize: Number(r.byte_size),
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  };
}
const files = (r: Record<string, unknown>) => [String(r.file_path), String(r.thumb_path)];
async function assertActive(q: PgQuery, productId: string, colorId: string) {
  const result = await q(`SELECT 1 FROM naijue_erp.sku s
    JOIN naijue_erp.product p ON p.id=s.product_id AND p.deleted_at IS NULL AND p.enabled
    JOIN naijue_erp.color c ON c.id=s.color_id AND c.deleted_at IS NULL AND c.enabled
    WHERE s.product_id=$1 AND s.color_id=$2 AND s.enabled LIMIT 1`, [productId, colorId]);
  if (!result.rows.length) throw new ProductChatgptImageError("PRODUCT_COLOR_NOT_FOUND", "该商品下不存在指定启用颜色", 404);
}
async function lockColor(q: PgQuery, productId: string, colorId: string) {
  await q("SELECT pg_advisory_xact_lock(hashtext(lower('chatgpt-img:' || $1)))", [`${productId}:${colorId}`]);
  await assertActive(q, productId, colorId);
}
async function clearColor(q: PgQuery, productId: string, colorId: string) {
  const { rows } = await q(`DELETE FROM naijue_erp.product_chatgpt_image
    WHERE product_id=$1 AND color_id=$2 RETURNING file_path, thumb_path`, [productId, colorId]);
  return { deletedCount: rows.length, deletedFiles: rows.flatMap(files) };
}
export class PostgresProductChatgptImageStore implements ProductChatgptImageStorePort {
  private readonly pool: PgPool;
  constructor(pool: PgPool) { this.pool = pool; }
  private async read<T>(work: (q: PgQuery) => Promise<T>) {
    const client = await this.pool.connect();
    try { return await work((sql, params) => client.query(sql, params)); }
    catch (error) { throw mapError(error); }
    finally { client.release(); }
  }
  assertProductColorExists(productId: string, colorId: string) {
    return this.read(q => assertActive(q, productId, colorId));
  }
  listByProduct(productId: string): Promise<ProductChatgptImagesDetail> {
    return this.read(async q => {
      const { rows } = await q(`SELECT p.id AS pid, p.product_code, p.name AS product_name,
        active.color_id AS cid, active.color_name, i.*
        FROM naijue_erp.product p
        LEFT JOIN LATERAL (
          SELECT DISTINCT c.id AS color_id, c.name AS color_name
          FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id=s.color_id
          WHERE s.product_id=p.id AND s.enabled AND c.enabled AND c.deleted_at IS NULL
        ) active ON true
        LEFT JOIN naijue_erp.product_chatgpt_image i ON i.product_id=p.id AND i.color_id=active.color_id
        WHERE p.id=$1 AND p.enabled AND p.deleted_at IS NULL
        ORDER BY active.color_name, active.color_id, i.image_role, i.display_order, i.created_at`, [productId]);
      const p = rows[0];
      if (!p) throw new ProductChatgptImageError("PRODUCT_NOT_FOUND", "商品不存在或已停用", 404);
      const groups = new Map<string, { colorId: string; colorName: string; images: ProductChatgptImageRow[] }>();
      const images: ProductChatgptImageRow[] = [];
      const counts = { MAIN: 0, WHITE_BACKGROUND: 0, HANG_TAG: 0, DETAIL: 0, COLOR: 0 };
      for (const r of rows) {
        if (!r.cid) continue;
        const colorId = String(r.cid);
        if (!groups.has(colorId)) groups.set(colorId, { colorId, colorName: String(r.color_name), images: [] });
        if (!r.id) continue;
        const image = row(r);
        groups.get(colorId)!.images.push(image);
        images.push(image); counts[image.role]++;
      }
      return { productId: String(p.pid), productCode: String(p.product_code), productName: String(p.product_name),
        colors: [...groups.values()], images, counts };
    });
  }
  getById(imageId: string) {
    return this.read(async q => {
      const r = (await q("SELECT * FROM naijue_erp.product_chatgpt_image WHERE id=$1", [imageId])).rows[0];
      return r ? row(r) : null;
    });
  }
  async saveSlot(input: ChatgptSlotInput) {
    const { images, replacedFiles } = await this.saveBatch({ ...input, replaceColorSet: false, items: [input] });
    return { image: images[0]!, replacedFiles };
  }
  async saveBatch({ productId, colorId, uploadedByAccountId, items, replaceColorSet = true }: ChatgptBatchInput) {
    if (!items.length || items.length > CHATGPT_IMAGE_MAX_BATCH_ITEMS) {
      throw new ProductChatgptImageError("INVALID_BATCH", "每批请上传 1 至 16 张图片", 400);
    }
    const slots = new Set<string>();
    for (const { role, displayOrder } of items) {
      chatgptSlot(role, displayOrder);
      const key = `${role}:${displayOrder}`;
      if (slots.has(key)) throw new ProductChatgptImageError("DUPLICATE_SLOT", "图片位置重复", 400);
      slots.add(key);
    }
    return runReadCommittedTransaction(this.pool, async q => {
      await lockColor(q, productId, colorId);
      const replacedFiles = replaceColorSet ? (await clearColor(q, productId, colorId)).deletedFiles : [];
      const images: ProductChatgptImageRow[] = [];
      for (const item of items) {
        if (!replaceColorSet) {
          const old = await q(`DELETE FROM naijue_erp.product_chatgpt_image
            WHERE product_id=$1 AND color_id=$2 AND image_role=$3 AND display_order=$4
            RETURNING file_path, thumb_path`, [productId, colorId, item.role, item.displayOrder]);
          replacedFiles.push(...old.rows.flatMap(files));
        }
        const inserted = await q(`INSERT INTO naijue_erp.product_chatgpt_image
          (id, product_id, color_id, image_role, display_order, file_path, thumb_path, mime, byte_size, uploaded_by_account_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
          [item.id, productId, colorId, item.role, item.displayOrder, item.filePath, item.thumbPath, item.mime, item.byteSize, uploadedByAccountId]);
        images.push(row(inserted.rows[0]!));
      }
      return { images, replacedFiles };
    }, { mapError });
  }
  deleteById(productId: string, imageId: string) {
    return runReadCommittedTransaction(this.pool, async q => {
      const params = [productId, imageId];
      const found = await q("SELECT color_id FROM naijue_erp.product_chatgpt_image WHERE product_id=$1 AND id=$2", params);
      const missing = new ProductChatgptImageError("PRODUCT_IMAGE_NOT_FOUND", "图片不存在", 404);
      if (!found.rows[0]) throw missing;
      await lockColor(q, productId, String(found.rows[0].color_id));
      const result = await q("DELETE FROM naijue_erp.product_chatgpt_image WHERE product_id=$1 AND id=$2 RETURNING file_path, thumb_path", params);
      if (!result.rows.length) throw missing;
      return { deletedFiles: result.rows.flatMap(files) };
    }, { mapError });
  }
  deleteColorSet(productId: string, colorId: string) {
    return runReadCommittedTransaction(this.pool, async q => {
      await lockColor(q, productId, colorId);
      return clearColor(q, productId, colorId);
    }, { mapError });
  }
}
