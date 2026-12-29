import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import {
  CHATGPT_IMAGE_MAX_BATCH_ITEMS, CHATGPT_IMAGE_ROLE_LIMITS, chatgptSlot, ProductChatgptImageError,
  type ChatgptImageItem, type ChatgptImageMime, type ProductChatgptImageRow, type ProductChatgptImageStorePort,
} from "../../../packages/application/src/product-chatgpt-image-ports.ts";
import type { ColorPhotoCodecPort } from "../../../packages/application/src/product-color-photo-ports.ts";
import { PRODUCT_IMAGE_UPLOAD_MAX_BYTES } from "../../../packages/application/src/product-query-ports.ts";
import type { TransferActor } from "../../../packages/application/src/transfer-ports.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import { hasAnyStaffRole } from "../../../packages/domain/src/roles.ts";
import type { HttpAuthenticationInput } from "./http-plugin-helpers.ts";
interface Options {
  authenticate(input: HttpAuthenticationInput): Promise<TransferActor | null>;
  store: ProductChatgptImageStorePort;
  codec: ColorPhotoCodecPort;
  mediaRoot: string;
}
type Target = { productId: string; colorId: string };
type Upload = ReturnType<typeof chatgptSlot> & { mime: ChatgptImageMime; data: Buffer | string };
const extensions = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const directory = "chatgpt-product-images";
function uuid(value: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new ProductChatgptImageError("INVALID_ID", "标识格式无效", 400);
  }
  return value.toLowerCase();
}
function mime(value: unknown) {
  if (typeof value !== "string" || !Object.hasOwn(extensions, value)) {
    throw new ProductChatgptImageError("INVALID_MEDIA_TYPE", "仅支持 PNG、JPEG、WebP 图片", 415);
  }
  return value as ChatgptImageMime;
}
function format({ id, productId, colorId, role, displayOrder, mime, byteSize, createdAt }: ProductChatgptImageRow) {
  const prefix = `/api/product-chatgpt-images/files/${id}`;
  return { id, productId, colorId, role, displayOrder, slotIndex: displayOrder, mime, byteSize, createdAt,
    originalUrl: `${prefix}/original`, thumbnailUrl: `${prefix}/thumbnail` };
}
function parseBatch(body: unknown) {
  const { items, replaceColorSet = true } = (body ?? {}) as Record<string, unknown>;
  if (typeof replaceColorSet !== "boolean" || !Array.isArray(items) || !items.length || items.length > CHATGPT_IMAGE_MAX_BATCH_ITEMS) {
    throw new ProductChatgptImageError("INVALID_BATCH", "批量参数无效，每批请上传 1 至 16 张图片", 400);
  }
  const seen = new Set<string>();
  const uploads = items.map((item): Upload => {
    const slot = chatgptSlot(item?.role, item?.slotIndex);
    const key = `${slot.role}:${slot.displayOrder}`;
    if (seen.has(key)) throw new ProductChatgptImageError("DUPLICATE_SLOT", "图片位置重复", 400);
    seen.add(key);
    const data = item.base64Data;
    if (typeof data !== "string" || !data.length) throw new ProductChatgptImageError("INVALID_UPLOAD", "缺少图片数据", 400);
    if (data.length > Math.ceil(PRODUCT_IMAGE_UPLOAD_MAX_BYTES / 3) * 4) throw tooLarge();
    return { ...slot, mime: mime(item.mime), data };
  });
  return { uploads, replaceColorSet };
}
const tooLarge = () => new ProductChatgptImageError("MEDIA_TOO_LARGE", "单张图片不能超过 8 MB", 413);
const missing = () => new ProductChatgptImageError("PRODUCT_IMAGE_NOT_FOUND", "图片不存在", 404);
function bytes(data: Buffer | string) {
  const buffer = typeof data === "string" ? Buffer.from(data, "base64") : data;
  if (!buffer.length || (typeof data === "string" && buffer.toString("base64") !== data)) {
    throw new ProductChatgptImageError("INVALID_UPLOAD", "图片数据无效", 400);
  }
  if (buffer.length > PRODUCT_IMAGE_UPLOAD_MAX_BYTES) throw tooLarge();
  return buffer;
}
function isInside(root: string, abs: string) {
  const rel = path.relative(root, abs);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}
function storage(mediaRoot: string) {
  // Check each directory before descending, including when cleaning up paths returned by the DB.
  async function resolve(rel: string, create = false) {
    const abs = path.resolve(mediaRoot, rel);
    if (!isInside(mediaRoot, abs) || !isInside(path.join(mediaRoot, directory), abs) || path.relative(mediaRoot, abs) !== rel) throw missing();
    let parent = mediaRoot;
    if (create) await mkdir(parent, { recursive: true });
    for (const part of path.dirname(rel).split(path.sep)) {
      parent = path.join(parent, part);
      if (create) await mkdir(parent, { recursive: true });
      if (!(await lstat(parent)).isDirectory()) throw missing();
    }
    return abs;
  }
  async function safeUnlink(paths: readonly string[]) {
    for (const rel of paths) {
      try { await unlink(await resolve(rel)); } catch { /* best effort after commit or rollback */ }
    }
  }
  async function writeAtomic(rel: string, data: Buffer) {
    const abs = await resolve(rel, true);
    const tmp = `${abs}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, data, { flag: "wx" });
      await rename(tmp, abs);
    } catch (error) { await unlink(tmp).catch(() => {}); throw error; }
  }
  async function read(rel: string) {
    try {
      const abs = await resolve(rel);
      if (!(await lstat(abs)).isFile()) throw missing();
      return await readFile(abs);
    } catch { throw missing(); }
  }
  return { safeUnlink, writeAtomic, read };
}
export function createProductChatgptImageHttpPlugin({ authenticate, store, codec, mediaRoot }: Options): FastifyPluginAsync {
  const disk = storage(path.resolve(mediaRoot));
  const actors = new WeakMap<FastifyRequest, TransferActor>();
  async function upload(req: FastifyRequest, reply: FastifyReply, target: Target, uploads: Upload[], replaceColorSet?: boolean) {
    const productId = uuid(target.productId), colorId = uuid(target.colorId);
    const owner = { productId, colorId, uploadedByAccountId: actors.get(req)!.accountId };
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    const check = () => {
      if (abortController.signal.aborted || reply.raw.destroyed) throw new ProductChatgptImageError("PRODUCT_READ_ABORTED", "上传已取消", 408);
    };
    req.raw.once("aborted", abort); reply.raw.once("close", abort);
    const written: string[] = [], items: ChatgptImageItem[] = [];
    try {
      await store.assertProductColorExists(productId, colorId);
      for (const item of uploads) {
        check();
        const { original, thumbnail } = await codec.decode(bytes(item.data), item.mime, abortController.signal);
        check();
        const id = randomUUID(), prefix = path.join(directory, productId, colorId, id);
        const filePath = `${prefix}.${extensions[original.mime]}`, thumbPath = `${prefix}.thumb.webp`;
        await disk.writeAtomic(filePath, original.bytes);
        written.push(filePath);
        await disk.writeAtomic(thumbPath, thumbnail.bytes);
        written.push(thumbPath);
        items.push({ id, role: item.role, displayOrder: item.displayOrder, filePath, thumbPath,
          mime: original.mime, byteSize: Number(original.byteSize) });
      }
      check();
      const result = replaceColorSet === undefined
        ? await store.saveSlot({ ...owner, ...items[0]! })
        : await store.saveBatch({ ...owner, items, replaceColorSet });
      written.length = 0;
      await disk.safeUnlink(result.replacedFiles);
      return "image" in result ? { image: format(result.image) } : { count: result.images.length, images: result.images.map(format) };
    } finally {
      await disk.safeUnlink(written);
      req.raw.off("aborted", abort); reply.raw.off("close", abort);
    }
  }
  return async app => {
    app.addContentTypeParser(["image/png", "image/jpeg", "image/webp"], { parseAs: "buffer", bodyLimit: PRODUCT_IMAGE_UPLOAD_MAX_BYTES }, (_req, body, done) => done(null, body));
    app.addHook("onRequest", async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const actor = await authenticate({ headers: Object.freeze({ ...req.headers }), ip: req.ip, method: req.method, url: req.url });
      if (!actor) throw new ProductChatgptImageError("UNAUTHENTICATED", "请先登录系统", 401);
      if ((req.method === "POST" || req.method === "DELETE") && !hasAnyStaffRole(actor, "ADMIN", "WAREHOUSE")) {
        throw new ProductChatgptImageError("FORBIDDEN", "当前角色无权维护 ChatGPT 商品图片", 403);
      }
      actors.set(req, actor);
    });
    app.setErrorHandler((error, _req, reply) => {
      if (error instanceof ProductChatgptImageError || error instanceof DomainError) {
        const status = error instanceof ProductChatgptImageError ? error.status :
          new Map([["PASSWORD_CHANGE_REQUIRED", 403], ["MEDIA_TOO_LARGE", 413], ["INVALID_MEDIA_TYPE", 415],
            ["PRODUCT_READ_ABORTED", 408], ["PRODUCT_MEDIA_NOT_READY", 503]]).get(error.code) ?? 400;
        return reply.code(status).send({ error: { code: error.code, message: error.message } });
      }
      const status = (error as { statusCode?: number }).statusCode ?? 500;
      if (status >= 400 && status < 500) return reply.code(status).send({ error: { code: "INVALID_REQUEST", message: "请求格式或大小无效" } });
      return reply.code(500).send({ error: { code: "INTERNAL_ERROR", message: "图片处理失败，请重试" } });
    });
    app.get<{ Params: { productId: string } }>("/products/:productId/chatgpt-images", async req => {
      const { productId, productCode, productName, colors, images } = await store.listByProduct(uuid(req.params.productId));
      return { productId, productCode, productName, roleLimits: CHATGPT_IMAGE_ROLE_LIMITS,
        colors: colors.map(c => ({ colorId: c.colorId, colorName: c.colorName, images: c.images.map(format) })), images: images.map(format) };
    });
    app.post<{ Params: Target & { role: string; slotIndex: string } }>("/products/:productId/chatgpt-images/:colorId/:role/:slotIndex",
      { bodyLimit: PRODUCT_IMAGE_UPLOAD_MAX_BYTES }, async (req, reply) => {
        const { role, slotIndex } = req.params;
        const slot = chatgptSlot(role, /^\d+$/.test(slotIndex) ? Number(slotIndex) : NaN);
        const type = mime(req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase());
        if (!Buffer.isBuffer(req.body)) throw new ProductChatgptImageError("INVALID_UPLOAD", "请上传图片", 400);
        return upload(req, reply, req.params, [{ ...slot, mime: type, data: req.body }]);
      });
    app.post<{ Params: Target }>("/products/:productId/chatgpt-images/:colorId/batch", { bodyLimit: 64 * 1024 * 1024 }, async (req, reply) => {
      const { uploads, replaceColorSet } = parseBatch(req.body);
      return upload(req, reply, req.params, uploads, replaceColorSet);
    });
    app.delete<{ Params: { productId: string; imageId: string } }>("/products/:productId/chatgpt-images/:imageId", async req => {
      const imageId = uuid(req.params.imageId);
      const { deletedFiles } = await store.deleteById(uuid(req.params.productId), imageId);
      await disk.safeUnlink(deletedFiles);
      return { deleted: true, imageId };
    });
    app.delete<{ Params: Target }>("/products/:productId/chatgpt-images/colors/:colorId", async req => {
      const { deletedCount, deletedFiles } = await store.deleteColorSet(uuid(req.params.productId), uuid(req.params.colorId));
      await disk.safeUnlink(deletedFiles);
      return { deletedCount };
    });
    app.get<{ Params: { imageId: string; variant: string } }>("/product-chatgpt-images/files/:imageId/:variant", async (req, reply) => {
      const { imageId, variant } = req.params;
      if (variant !== "original" && variant !== "thumbnail") throw missing();
      const image = await store.getById(uuid(imageId));
      if (!image) throw missing();
      const thumb = variant === "thumbnail";
      const data = await disk.read(thumb ? image.thumbPath : image.filePath);
      return reply.header("Cache-Control", "private, max-age=86400").header("X-Content-Type-Options", "nosniff")
        .type(thumb ? "image/webp" : image.mime).send(data);
    });
  };
}
