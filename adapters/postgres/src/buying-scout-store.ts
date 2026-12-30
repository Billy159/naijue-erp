import { ScoutError, type ScoutInput, type BuyingScoutStore } from "../../../packages/application/src/buying-scout-ports.ts";
import { randomUUID } from "node:crypto";
import { runReadCommittedTransaction, runRepeatableReadSnapshot, type PgPool, type PgQuery } from "./pg-transactions.ts";
import type { ProductImageMetadata } from "../../../packages/application/src/product-query-ports.ts";

type Row = Record<string, unknown>;
function required(row?: Row) {
  if (!row) throw new ScoutError("NOT_FOUND", "记录不存在或已删除", 404);
  return row;
}
const palette = ["#b45309", "#087e79", "#c15420", "#2563eb", "#be185d", "#476c23"];
const supplierFields = `id, name, CASE WHEN lower(color_hex)='#7c3aed' THEN '#b45309' ELSE color_hex END AS "colorHex", created_at AS "createdAt", updated_at AS "updatedAt"`;
const itemFields = `id, supplier_id AS "supplierId", purchase_price::float8 AS "purchasePrice",
  status, tags, note, created_at AS "createdAt", updated_at AS "updatedAt"`;
async function supplier(q: PgQuery, name: string, account: string | null) {
  await q("SELECT pg_advisory_xact_lock(hashtext('buying_scout_supplier'))");
  return required((await q(`INSERT INTO naijue_erp.buying_scout_supplier(id,name,color_hex,created_by_account_id)
    SELECT $1,$2,($3::text[])[1 + (count(*) % cardinality($3::text[]))::int],$4
    FROM naijue_erp.buying_scout_supplier
    ON CONFLICT (lower(trim(name))) DO UPDATE SET updated_at=clock_timestamp() RETURNING ${supplierFields}`,
    [randomUUID(), name, palette, account])).rows[0]);
}
function photo(id: string, displayOrder: number, photoBase = "/api/buying-scout") {
  const base = photoBase + "/files/" + id;
  return { id, displayOrder, thumbnailUrl: base + "/thumbnail", originalUrl: base + "/original" };
}
function paths(rows: Row[]) {
  return rows.flatMap(r => [String(r.file_path), String(r.thumb_path)]);
}
function checkPhotoLimit(count: number) {
  if (count >= 9) throw new ScoutError("PHOTO_LIMIT_EXCEEDED", "每款最多 9 张图");
}
async function lockItem(q: PgQuery, id: string) {
  required((await q("SELECT id FROM naijue_erp.buying_scout_item WHERE id=$1 FOR UPDATE", [id])).rows[0]);
}
const year = "business_date >= DATE '2026-01-01' AND business_date < DATE '2027-01-01'";
const categoryNames = { short: "短袖T恤", long: "长袖T恤" };
const average = (r: Row) => Number(r.sold) > 0 ? Math.round(Number(r.revenue_cents) / 100 / Number(r.sold)) : null;

async function products(q: PgQuery, categories: string[], id: string | null) {
  // Aggregate each fact independently so multiple halls and warehouses never multiply each other.
  const result = await q(`WITH target AS (
    SELECT p.id,p.product_code,p.name,p.year,p.collar_pants_type,p.purchase_price,c.name category
    FROM naijue_erp.product p JOIN naijue_erp.product_category c ON c.id=p.category_id
    WHERE p.deleted_at IS NULL AND c.name=ANY($1::text[]) AND ($2::uuid IS NULL OR p.id=$2)
  ), sales AS (
    SELECT product_id,sum(sold) sold,sum(revenue_cents) revenue_cents
    FROM naijue_erp.hall_sku_daily_sales_summary JOIN target ON target.id=product_id
    WHERE ${year} GROUP BY product_id
  ), inventory AS (
    SELECT s.product_id,sum(b.quantity) stock FROM naijue_erp.inventory_balance b
    JOIN naijue_erp.sku s ON s.id=b.sku_id JOIN target ON target.id=s.product_id GROUP BY s.product_id
  )
  SELECT t.*,a.sold,a.revenue_cents,b.stock,
    ARRAY(SELECT i.id FROM (
      SELECT DISTINCT ON (file_path) id,display_order,created_at
      FROM naijue_erp.product_color_photo WHERE product_id=t.id
      ORDER BY file_path,display_order,created_at,id
    ) i
      ORDER BY i.display_order,i.created_at,i.id) color_ids,
    (SELECT jsonb_agg(jsonb_build_object('id',i.id,'fileRef',i.file_ref,'mime',i.mime,
      'byteSize',i.byte_size,'displayOrder',i.display_order)
      ORDER BY i.priority,i.display_order,i.id)
      FROM (
        SELECT DISTINCT ON (file_ref) id,file_ref,mime,byte_size,display_order,
          array_position(ARRAY['MAIN','WHITE_BACKGROUND','COLOR','FRONT'],image_role::text) priority
        FROM naijue_erp.product_image WHERE product_id=t.id
        ORDER BY file_ref,priority,display_order,id
      ) i) images
    FROM target t LEFT JOIN sales a ON a.product_id=t.id LEFT JOIN inventory b ON b.product_id=t.id
    ORDER BY t.product_code,t.id`, [categories, id]);
  return result.rows.map(r => {
    const sold = Number(r.sold), stock = Number(r.stock), total = sold + Math.max(stock, 0);
    const sellThroughPct = total > 0 ? Math.round(sold * 100 / total) : 0;
    const productId = String(r.id);
    return {
      productId, productCode: String(r.product_code), name: String(r.name), categoryName: String(r.category),
      year: r.year == null ? null : Number(r.year), collar: String(r.collar_pants_type ?? ""),
      purchasePrice: r.purchase_price == null ? null : Number(r.purchase_price),
      sold, stock, avgDealPrice: average(r), sellThroughPct, score: sold * sellThroughPct,
      images: ((r.images ?? []) as ProductImageMetadata[]).map(i => ({ ...i, productId, byteSize: BigInt(i.byteSize) })),
      colorIds: r.color_ids as string[],
    };
  });
}

export class PostgresBuyingScoutStore implements BuyingScoutStore {
  private pool: PgPool;
  constructor(pool: PgPool) { this.pool = pool; }
  private read<T>(work: (q: PgQuery) => Promise<T>) {
    return runRepeatableReadSnapshot(this.pool, { assertActive() {} }, work);
  }
  catalog(category: keyof typeof categoryNames | "all") {
    return this.read(q => products(q, category === "all" ? Object.values(categoryNames) : [categoryNames[category]], null));
  }
  detail(id: string) {
    return this.read(async q => {
      const product = (await products(q, Object.values(categoryNames), id))[0];
      if (!product) throw new ScoutError("NOT_FOUND", "未找到该款 T 恤", 404);
      const groups = await q(`WITH facts AS (
        SELECT sku_id,sold,0 stock FROM naijue_erp.hall_sku_daily_sales_summary WHERE product_id=$1 AND ${year}
        UNION ALL SELECT b.sku_id,0,b.quantity FROM naijue_erp.inventory_balance b
          JOIN naijue_erp.sku s ON s.id=b.sku_id WHERE s.product_id=$1
      )
      SELECT grouping(c.id) AS is_size,coalesce(c.name,z.name) AS name,
        coalesce(sum(f.sold),0)::float8 sold,coalesce(sum(f.stock),0)::float8 stock
      FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id=s.color_id JOIN naijue_erp.size z ON z.id=s.size_id
      LEFT JOIN facts f ON f.sku_id=s.id WHERE s.product_id=$1
      GROUP BY GROUPING SETS ((c.id,c.name),(z.id,z.name)) ORDER BY sold DESC,name`, [id]);
      const by = (n: number) => groups.rows.filter(r => r.is_size === n).map(({ name, sold, stock }) => ({ name: String(name), sold: Number(sold), stock: Number(stock) }));
      const halls = await q(`SELECT h.name,sum(sold) sold,sum(revenue_cents) revenue_cents
        FROM naijue_erp.hall_sku_daily_sales_summary a JOIN naijue_erp.hall h ON h.id=a.hall_id
        WHERE product_id=$1 AND ${year} GROUP BY h.id,h.name ORDER BY sold DESC,h.name`, [id]);
      return { ...product, colors: by(0), sizes: by(1).filter(r => r.sold !== 0 || r.stock !== 0),
        halls: halls.rows.map(r => ({ name: String(r.name), sold: Number(r.sold), avgDealPrice: average(r) })) };
    });
  }
  getPublicToken() {
    return this.read(async q => {
      const row = required((await q("SELECT public_token FROM naijue_erp.buying_scout_config WHERE id=1")).rows[0]);
      return String(row.public_token);
    });
  }
  productImage(source: "main" | "color", id: string) {
    const table = source === "main" ? "product_image" : "product_color_photo";
    const fields = source === "main" ? "i.file_ref" : "i.file_path,i.thumb_path";
    return this.read(async q => required((await q(`SELECT i.mime,${fields}
      FROM naijue_erp.${table} i JOIN naijue_erp.product p ON p.id=i.product_id
      JOIN naijue_erp.product_category c ON c.id=p.category_id
      WHERE i.id=$1 AND p.deleted_at IS NULL AND c.name=ANY($2::text[])`,
      [id, Object.values(categoryNames)])).rows[0]));
  }
  board(photoBase?: string) {
    return this.read(async q => {
      const suppliers = (await q(`SELECT ${supplierFields} FROM naijue_erp.buying_scout_supplier ORDER BY updated_at DESC,created_at DESC`)).rows;
      const items = (await q(`SELECT ${itemFields} FROM naijue_erp.buying_scout_item ORDER BY created_at DESC`)).rows;
      const photos = new Map<string, ReturnType<typeof photo>[]>();
      for (const r of (await q("SELECT id,item_id,display_order FROM naijue_erp.buying_scout_photo ORDER BY item_id,display_order,created_at")).rows) {
        const key = String(r.item_id), list = photos.get(key) ?? [];
        list.push(photo(String(r.id), Number(r.display_order), photoBase));
        photos.set(key, list);
      }
      return { suppliers, items: items.map(r => ({ ...r, photos: photos.get(String(r.id)) ?? [] })) };
    });
  }
  addSupplier(name: string, account: string | null) {
    return runReadCommittedTransaction(this.pool, q => supplier(q, name, account));
  }
  save(input: ScoutInput, account: string | null, id?: string) {
    return runReadCommittedTransaction(this.pool, async q => {
      let sid = input.supplierId;
      if (input.supplierName) sid = String((await supplier(q, input.supplierName, account)).id);
      else if (sid) required((await q("UPDATE naijue_erp.buying_scout_supplier SET updated_at=clock_timestamp() WHERE id=$1 RETURNING id", [sid])).rows[0]);
      const values = [id ?? randomUUID(), sid, input.purchasePrice, input.status, JSON.stringify(input.tags), input.note];
      if (!id) return required((await q(`INSERT INTO naijue_erp.buying_scout_item
        (id,supplier_id,purchase_price,status,tags,note,created_by_account_id)
        VALUES ($1,$2,$3,coalesce($4,'WAIT'),coalesce($5::jsonb,'[]'),coalesce($6,''),$7) RETURNING ${itemFields}`, [...values, account])).rows[0]);
      return required((await q(`UPDATE naijue_erp.buying_scout_item SET supplier_id=coalesce($2,supplier_id),
        purchase_price=CASE WHEN $7 THEN $3 ELSE purchase_price END,status=coalesce($4,status),
        tags=coalesce($5::jsonb,tags),note=coalesce($6,note),updated_at=now() WHERE id=$1 RETURNING ${itemFields}`,
        [...values, input.purchasePrice !== undefined])).rows[0]);
    });
  }
  checkPhotoCapacity(itemId: string) {
    return this.read(async q => {
      const result = await q(`SELECT count(p.id) AS photos FROM naijue_erp.buying_scout_item i
        LEFT JOIN naijue_erp.buying_scout_photo p ON p.item_id=i.id WHERE i.id=$1 GROUP BY i.id`, [itemId]);
      checkPhotoLimit(Number(required(result.rows[0]).photos));
    });
  }
  addPhoto(itemId: string, file: { id: string; filePath: string; thumbPath: string; mime: string; byteSize: number }, photoBase?: string) {
    return runReadCommittedTransaction(this.pool, async q => {
      await lockItem(q, itemId);
      const { rows } = await q("SELECT display_order FROM naijue_erp.buying_scout_photo WHERE item_id=$1", [itemId]);
      // The preflight saves decoding work. Only this locked check decides the slot.
      checkPhotoLimit(rows.length);
      const slot = Array.from({ length: 9 }, (_, i) => i).find(i => !rows.some(r => r.display_order === i));
      if (slot === undefined) throw new ScoutError("PHOTO_LIMIT_EXCEEDED", "每款最多 9 张图");
      await q(`INSERT INTO naijue_erp.buying_scout_photo(id,item_id,display_order,file_path,thumb_path,mime,byte_size)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`, [file.id, itemId, slot, file.filePath, file.thumbPath, file.mime, file.byteSize]);
      return photo(file.id, slot, photoBase);
    });
  }
  file(id: string) {
    return this.read(async q => required((await q("SELECT file_path,thumb_path,mime FROM naijue_erp.buying_scout_photo WHERE id=$1", [id])).rows[0]));
  }
  remove(id: string, kind: "items" | "photos") {
    return runReadCommittedTransaction(this.pool, async q => {
      if (kind === "photos") {
        const result = await q("DELETE FROM naijue_erp.buying_scout_photo WHERE id=$1 RETURNING file_path,thumb_path", [id]);
        return paths([required(result.rows[0])]);
      }
      await lockItem(q, id);
      const files = await q("SELECT file_path,thumb_path FROM naijue_erp.buying_scout_photo WHERE item_id=$1", [id]);
      await q("DELETE FROM naijue_erp.buying_scout_item WHERE id=$1", [id]);
      return paths(files.rows);
    });
  }
}
