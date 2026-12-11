import { randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { SharpProductImageCodec } from "../../../adapters/media/src/sharp-product-image-codec.ts";
import { isContainedPath } from "../../../adapters/media/src/private-file-read.ts";
import {
  PostgresProductColorPhotoStore,
  ProductColorPhotoError,
  type ColorPhotoSlot,
  type ProductColorGroup,
  type ProductColorPhotoRow,
} from "../../../adapters/postgres/src/product-color-photo-store.ts";
import { PRODUCT_IMAGE_UPLOAD_MAX_BYTES } from "../../../packages/application/src/product-query-ports.ts";
import type { TransferActor } from "../../../packages/application/src/transfer-ports.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import type { HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export interface ProductColorPhotoHttpOptions {
  readonly authenticate: (input: HttpAuthenticationInput) => Promise<TransferActor | null>;
  readonly store: PostgresProductColorPhotoStore;
  readonly mediaRoot: string;
}

function canMaintainColorPhotos(actor: TransferActor): boolean {
  return actor.role === "ADMIN" || actor.role === "WAREHOUSE";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_SLOTS = new Set<ColorPhotoSlot>(["FRONT", "BACK", "HANG_TAG", "DETAIL"]);
const MIME_EXT: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const eqToken = (a: string, b: string) => {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};

function createLimiter(max: number, windowMs = 60_000, maxEntries = 4096) {
  const m = new Map<string, { c: number; r: number }>();
  return (k: string, t = Date.now()) => {
    const cur = m.get(k);
    if (!cur || t >= cur.r) {
      if (cur) m.delete(k);
      else if (m.size >= maxEntries) {
        for (const [ek, ev] of m) if (t >= ev.r) m.delete(ek);
        if (m.size >= maxEntries) {
          const oldest = m.keys().next().value;
          if (oldest !== undefined) m.delete(oldest);
        }
      }
      m.set(k, { c: 1, r: t + windowMs });
      return true;
    }
    if (cur.c >= max) return false;
    cur.c++;
    return true;
  };
}

function reqUuid(raw: string, label: string): string {
  const s = (raw ?? "").trim();
  if (!UUID_RE.test(s)) throw new ProductColorPhotoError("INVALID_ID", `${label}格式无效`, 400);
  return s;
}

function reqSlot(raw: string): ColorPhotoSlot {
  const s = (raw ?? "").trim().toUpperCase() as ColorPhotoSlot;
  if (!VALID_SLOTS.has(s)) throw new ProductColorPhotoError("INVALID_SLOT", "图片位置仅支持 FRONT、BACK、HANG_TAG、DETAIL", 400);
  return s;
}

function formatPhoto(row: ProductColorPhotoRow, urlPrefix: string) {
  return {
    id: row.id,
    productId: row.productId,
    colorId: row.colorId,
    slot: row.slot,
    mime: row.mime,
    byteSize: row.byteSize,
    displayOrder: row.displayOrder,
    source: row.source,
    createdAt: row.createdAt,
    thumbnailUrl: `${urlPrefix}/${row.id}/thumbnail`,
    originalUrl: `${urlPrefix}/${row.id}/original`,
  };
}

function formatGroup(group: ProductColorGroup, urlPrefix: string) {
  return {
    colorId: group.colorId,
    colorName: group.colorName,
    isComplete: group.isComplete,
    front: group.front ? formatPhoto(group.front, urlPrefix) : null,
    back: group.back ? formatPhoto(group.back, urlPrefix) : null,
    hangTag: group.hangTag ? formatPhoto(group.hangTag, urlPrefix) : null,
    details: group.details.map(d => formatPhoto(d, urlPrefix)),
  };
}

export function createProductColorPhotoHttpPlugin(options: ProductColorPhotoHttpOptions): FastifyPluginAsync {
  const { authenticate, store } = options;
  const mediaRoot = path.resolve(options.mediaRoot);
  const codec = new SharpProductImageCodec();
  const allowPubRead = createLimiter(600);
  const allowPubWrite = createLimiter(180);
  const allowBadToken = createLimiter(30);

  async function safeUnlink(relativePath: string): Promise<void> {
    const abs = path.resolve(mediaRoot, relativePath);
    if (!isContainedPath(mediaRoot, abs)) return;
    try { await unlink(abs); } catch { /* ignore ENOENT */ }
  }

  async function writeBufferAtomic(relativePath: string, bytes: Buffer): Promise<void> {
    const abs = path.resolve(mediaRoot, relativePath);
    if (!isContainedPath(mediaRoot, abs)) {
      throw new ProductColorPhotoError("INVALID_PATH", "存储路径无效", 500);
    }
    await mkdir(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.${randomUUID()}.tmp`;
    await writeFile(tmp, bytes);
    await rename(tmp, abs);
  }

  async function handleUpload(input: {
    readonly productId: string;
    readonly colorId: string;
    readonly slot: ColorPhotoSlot;
    readonly declaredMime: string;
    readonly body: unknown;
    readonly source: "MOBILE" | "WEB";
    readonly uploadedByAccountId: string | null;
    readonly signal: AbortSignal;
    readonly urlPrefix: string;
  }) {
    if (!Buffer.isBuffer(input.body) || input.body.length === 0) {
      throw new ProductColorPhotoError("INVALID_UPLOAD", "请上传有效的图片文件", 400);
    }
    if (!["image/png", "image/jpeg", "image/webp"].includes(input.declaredMime)) {
      throw new ProductColorPhotoError("INVALID_MEDIA_TYPE", "仅支持 PNG、JPEG、WebP 图片格式", 415);
    }
    await store.assertProductColorExists(input.productId, input.colorId);
    const decoded = await codec.decode(input.body, input.declaredMime, input.signal);
    const photoId = randomUUID();
    const ext = MIME_EXT[decoded.original.mime] ?? "jpg";
    const filePath = path.posix.join("color-photos", input.productId, input.colorId, `${photoId}.${ext}`);
    const thumbPath = path.posix.join("color-photos", input.productId, input.colorId, `${photoId}.thumb.webp`);

    await writeBufferAtomic(filePath, decoded.original.bytes);
    try {
      await writeBufferAtomic(thumbPath, decoded.thumbnail.bytes);
      const saved = await store.savePhoto({
        id: photoId,
        productId: input.productId,
        colorId: input.colorId,
        slot: input.slot,
        filePath,
        thumbPath,
        mime: decoded.original.mime,
        byteSize: Number(decoded.original.byteSize),
        source: input.source,
        uploadedByAccountId: input.uploadedByAccountId,
      });
      for (const oldPath of saved.replacedFiles) void safeUnlink(oldPath);
      return formatPhoto(saved.photo, input.urlPrefix);
    } catch (err) {
      await safeUnlink(filePath);
      await safeUnlink(thumbPath);
      throw err;
    }
  }

  async function deliverFile(photoId: string, variant: string, reply: FastifyReply) {
    if (variant !== "thumbnail" && variant !== "original") {
      throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片不存在", 404);
    }
    const row = await store.getPhotoById(photoId);
    if (!row) throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片不存在", 404);
    const rel = variant === "thumbnail" ? row.thumbPath : row.filePath;
    const abs = path.resolve(mediaRoot, rel);
    if (!isContainedPath(mediaRoot, abs)) {
      throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片路径无效", 404);
    }
    let bytes: Buffer;
    try {
      bytes = await readFile(abs);
    } catch {
      throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片文件不存在", 404);
    }
    const mime = variant === "thumbnail" ? "image/webp" : row.mime;
    return reply
      .header("Cache-Control", "private, max-age=3600, immutable")
      .header("X-Content-Type-Options", "nosniff")
      .type(mime)
      .send(bytes);
  }

  return async function productColorPhotoHttp(app) {
    app.addContentTypeParser(
      ["image/png", "image/jpeg", "image/webp"],
      { parseAs: "buffer", bodyLimit: PRODUCT_IMAGE_UPLOAD_MAX_BYTES },
      (_req, body, done) => done(null, body),
    );

    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof ProductColorPhotoError) {
        return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
      }
      if (err instanceof DomainError) {
        const status = err.code === "MEDIA_TOO_LARGE" ? 413
          : err.code === "INVALID_MEDIA_TYPE" ? 415
          : err.code === "PRODUCT_READ_ABORTED" ? 408
          : err.code === "PRODUCT_MEDIA_NOT_READY" ? 503
          : 400;
        return reply.code(status).send({ error: { code: err.code, message: err.message } });
      }
      if ((err as { code?: unknown }).code === "42P01") {
        return reply.code(503).send({ error: { code: "SCHEMA_NOT_READY", message: "商品实拍图数据表尚未初始化" } });
      }
      const sc = typeof (err as { statusCode?: unknown }).statusCode === "number" ? (err as { statusCode: number }).statusCode : 500;
      if (sc === 413) return reply.code(413).send({ error: { code: "BODY_TOO_LARGE", message: "图片超过 8MB 限制" } });
      if (sc === 415) return reply.code(415).send({ error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "仅支持 PNG、JPEG、WebP 图片" } });
      return reply.code(sc >= 400 && sc < 500 ? sc : 500).send({ error: { code: "INTERNAL_ERROR", message: "图片处理失败，请重试" } });
    });

    const reqActor = async (req: FastifyRequest, reply: FastifyReply, write = false): Promise<TransferActor | null> => {
      const actor = await authenticate({ headers: Object.freeze({ ...req.headers }), ip: req.ip, method: req.method, url: req.url });
      if (!actor) {
        await reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "请先登录系统" } });
        return null;
      }
      if (write && !canMaintainColorPhotos(actor)) {
        await reply.code(403).send({ error: { code: "FORBIDDEN", message: "当前角色无权上传或删除商品实拍图" } });
        return null;
      }
      return actor;
    };

    const reqPublic = async (req: FastifyRequest<{ Params: { token: string } }>, reply: FastifyReply, write = false): Promise<string | null> => {
      const ip = (req.ip || req.raw.socket.remoteAddress || "unknown").trim() || "unknown";
      const okRate = write ? allowPubWrite(ip) : allowPubRead(ip);
      if (!okRate) {
        await reply.code(429).send({ error: { code: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" } });
        return null;
      }
      const token = (req.params.token ?? "").trim();
      const expected = await store.getPublicToken();
      if (!token || !eqToken(token, expected)) {
        if (!allowBadToken(ip)) {
          await reply.code(429).send({ error: { code: "RATE_LIMITED", message: "链接校验失败次数过多" } });
          return null;
        }
        await reply.code(404).send({ error: { code: "INVALID_TOKEN", message: "拍照链接无效或已失效" } });
        return null;
      }
      return token;
    };

    // ==================== 电脑端 ERP 认证接口 ====================
    app.get("/product-color-photos/config", async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const actor = await reqActor(req, reply, true);
      if (!actor) return;
      const token = await store.getPublicToken();
      return { publicPath: `/m/photo/${token}` };
    });

    app.get<{ Params: { productId: string } }>("/products/:productId/color-photos", async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const actor = await reqActor(req, reply);
      if (!actor) return;
      const productId = reqUuid(req.params.productId, "商品标识");
      const detail = await store.getProductColorPhotos(productId);
      return {
        productId: detail.productId,
        productCode: detail.productCode,
        productName: detail.productName,
        colors: detail.colors.map(g => formatGroup(g, "/api/product-color-photos/files")),
      };
    });

    app.post<{ Params: { productId: string; colorId: string; slot: string }; Body: Buffer }>(
      "/products/:productId/color-photos/:colorId/:slot",
      { bodyLimit: PRODUCT_IMAGE_UPLOAD_MAX_BYTES },
      async (req, reply) => {
        reply.header("Cache-Control", "no-store");
        const actor = await reqActor(req, reply, true);
        if (!actor) return;
        const productId = reqUuid(req.params.productId, "商品标识");
        const colorId = reqUuid(req.params.colorId, "颜色标识");
        const slot = reqSlot(req.params.slot);
        const declaredMime = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() ?? "";
        const controller = new AbortController();
        const abort = () => controller.abort();
        req.raw.once("aborted", abort);
        try {
          const photo = await handleUpload({
            productId,
            colorId,
            slot,
            declaredMime,
            body: req.body,
            source: "WEB",
            uploadedByAccountId: actor.accountId,
            signal: controller.signal,
            urlPrefix: "/api/product-color-photos/files",
          });
          return { photo };
        } finally {
          req.raw.off("aborted", abort);
        }
      },
    );

    app.delete<{ Params: { productId: string; photoId: string } }>(
      "/products/:productId/color-photos/:photoId",
      async (req, reply) => {
        reply.header("Cache-Control", "no-store");
        const actor = await reqActor(req, reply, true);
        if (!actor) return;
        const productId = reqUuid(req.params.productId, "商品标识");
        const photoId = reqUuid(req.params.photoId, "图片标识");
        const res = await store.deletePhoto(photoId, productId);
        if (!res.deleted) throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片不存在", 404);
        for (const f of res.filesToRemove) void safeUnlink(f);
        return { deleted: true };
      },
    );

    app.get<{ Params: { photoId: string; variant: string } }>(
      "/product-color-photos/files/:photoId/:variant",
      async (req, reply) => {
        const actor = await reqActor(req, reply);
        if (!actor) return;
        const photoId = reqUuid(req.params.photoId, "图片标识");
        return deliverFile(photoId, req.params.variant, reply);
      },
    );

    // ==================== 手机微信端公开拍照接口 ====================
    app.get<{ Params: { token: string }; Querystring: { tab?: string; q?: string; limit?: string; offset?: string } }>(
      "/mobile-photos/public/:token/queue",
      async (req, reply) => {
        reply.header("Cache-Control", "no-store");
        const token = await reqPublic(req, reply, false);
        if (!token) return;
        const tab = req.query.tab === "done" ? "done" : "pending";
        const query = typeof req.query.q === "string" ? req.query.q.slice(0, 80) : "";
        const rawLimit = Number(req.query.limit ?? 100);
        const limit = Number.isFinite(rawLimit) && rawLimit >= 1 && rawLimit <= 500 ? Math.floor(rawLimit) : 100;
        const rawOffset = Number(req.query.offset ?? 0);
        const offset = Number.isFinite(rawOffset) && rawOffset >= 0 && rawOffset <= 100_000 ? Math.floor(rawOffset) : 0;
        return store.listQueue({ tab, query, limit, offset });
      },
    );

    app.get<{ Params: { token: string; productId: string } }>(
      "/mobile-photos/public/:token/products/:productId",
      async (req, reply) => {
        reply.header("Cache-Control", "no-store");
        const token = await reqPublic(req, reply, false);
        if (!token) return;
        const productId = reqUuid(req.params.productId, "商品标识");
        const detail = await store.getProductColorPhotos(productId);
        const prefix = `/api/mobile-photos/public/${encodeURIComponent(token)}/files`;
        return {
          productId: detail.productId,
          productCode: detail.productCode,
          productName: detail.productName,
          colors: detail.colors.map(g => formatGroup(g, prefix)),
        };
      },
    );

    app.post<{ Params: { token: string; productId: string; colorId: string; slot: string }; Body: Buffer }>(
      "/mobile-photos/public/:token/products/:productId/colors/:colorId/:slot",
      { bodyLimit: PRODUCT_IMAGE_UPLOAD_MAX_BYTES },
      async (req, reply) => {
        reply.header("Cache-Control", "no-store");
        const token = await reqPublic(req, reply, true);
        if (!token) return;
        const productId = reqUuid(req.params.productId, "商品标识");
        const colorId = reqUuid(req.params.colorId, "颜色标识");
        const slot = reqSlot(req.params.slot);
        const declaredMime = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() ?? "";
        const controller = new AbortController();
        const abort = () => controller.abort();
        req.raw.once("aborted", abort);
        try {
          const photo = await handleUpload({
            productId,
            colorId,
            slot,
            declaredMime,
            body: req.body,
            source: "MOBILE",
            uploadedByAccountId: null,
            signal: controller.signal,
            urlPrefix: `/api/mobile-photos/public/${encodeURIComponent(token)}/files`,
          });
          return { photo };
        } finally {
          req.raw.off("aborted", abort);
        }
      },
    );

    app.delete<{ Params: { token: string; photoId: string } }>(
      "/mobile-photos/public/:token/photos/:photoId",
      async (req, reply) => {
        reply.header("Cache-Control", "no-store");
        const token = await reqPublic(req, reply, true);
        if (!token) return;
        const photoId = reqUuid(req.params.photoId, "图片标识");
        const res = await store.deletePhoto(photoId);
        if (!res.deleted) throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片不存在", 404);
        for (const f of res.filesToRemove) void safeUnlink(f);
        return { deleted: true };
      },
    );

    app.get<{ Params: { token: string; photoId: string; variant: string } }>(
      "/mobile-photos/public/:token/files/:photoId/:variant",
      async (req, reply) => {
        const token = await reqPublic(req, reply, false);
        if (!token) return;
        const photoId = reqUuid(req.params.photoId, "图片标识");
        return deliverFile(photoId, req.params.variant, reply);
      },
    );
  };
}
