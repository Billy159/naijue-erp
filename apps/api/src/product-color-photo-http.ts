import { randomUUID, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { ProductColorPhotoError, type ColorPhotoCodecPort, type ColorPhotoSlot, type ProductColorGroup, type ProductColorPhotoRow, type ProductColorPhotoStorePort, type RetouchedProductImageRow } from "../../../packages/application/src/product-color-photo-ports.ts";
import { PRODUCT_IMAGE_UPLOAD_MAX_BYTES } from "../../../packages/application/src/product-query-ports.ts";
import type { TransferActor } from "../../../packages/application/src/transfer-ports.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import { hasAnyStaffRole } from "../../../packages/domain/src/roles.ts";
import type { HttpAuthenticationInput } from "./http-plugin-helpers.ts";
export interface ProductColorPhotoHttpOptions {
  readonly authenticate: (input: HttpAuthenticationInput) => Promise<TransferActor | null>;
  readonly store: ProductColorPhotoStorePort;
  readonly codec: ColorPhotoCodecPort;
  readonly mediaRoot: string;
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_SLOTS = new Set<ColorPhotoSlot>(["FRONT", "BACK", "HANG_TAG", "DETAIL"]);
const MIME_EXT: Readonly<Record<string, string>> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const isInside = (root: string, target: string) => { const rel = path.relative(root, target); return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel); };
const eqToken = (a: string, b: string) => { const ba = Buffer.from(a, "utf8"), bb = Buffer.from(b, "utf8"); return ba.length === bb.length && timingSafeEqual(ba, bb); };
const canMaintain = (a: TransferActor) => hasAnyStaffRole(a, "ADMIN", "WAREHOUSE");
function createLimiter(max: number, windowMs = 60_000, maxEntries = 4096) {
  const m = new Map<string, { c: number; r: number }>();
  return (k: string, t = Date.now()) => {
    const cur = m.get(k);
    if (!cur || t >= cur.r) {
      if (cur) m.delete(k);
      else if (m.size >= maxEntries) { for (const [ek, ev] of m) if (t >= ev.r) m.delete(ek); if (m.size >= maxEntries) { const o = m.keys().next().value; if (o !== undefined) m.delete(o); } }
      m.set(k, { c: 1, r: t + windowMs }); return true;
    }
    if (cur.c >= max) return false;
    cur.c++; return true;
  };
}
const reqUuid = (raw: string, label: string) => { const s = (raw ?? "").trim().toLowerCase(); if (!UUID_RE.test(s)) throw new ProductColorPhotoError("INVALID_ID", `${label}格式无效`, 400); return s; };
const reqSlot = (raw: string) => { const s = (raw ?? "").trim().toUpperCase() as ColorPhotoSlot; if (!VALID_SLOTS.has(s)) throw new ProductColorPhotoError("INVALID_SLOT", "图片位置仅支持 FRONT、BACK、HANG_TAG、DETAIL", 400); return s; };
const fmtPhoto = (r: ProductColorPhotoRow, prefix: string) => ({ id: r.id, productId: r.productId, colorId: r.colorId, slot: r.slot, mime: r.mime, byteSize: r.byteSize, displayOrder: r.displayOrder, source: r.source, createdAt: r.createdAt, thumbnailUrl: `${prefix}/${r.id}/thumbnail`, originalUrl: `${prefix}/${r.id}/original` });
const fmtRetouched = (r: RetouchedProductImageRow, prefix: string) => ({ id: r.id, productId: r.productId, role: r.role, colorId: r.colorId, mime: r.mime, byteSize: r.byteSize, displayOrder: r.displayOrder, createdAt: r.createdAt, thumbnailUrl: `${prefix}/${r.id}/thumbnail`, originalUrl: `${prefix}/${r.id}/original` });
const fmtGroup = (g: ProductColorGroup, prefix: string) => ({ colorId: g.colorId, colorName: g.colorName, isComplete: g.isComplete, front: g.front ? fmtPhoto(g.front, prefix) : null, back: g.back ? fmtPhoto(g.back, prefix) : null, hangTag: g.hangTag ? fmtPhoto(g.hangTag, prefix) : null, details: g.details.map(d => fmtPhoto(d, prefix)) });
export function createProductColorPhotoMediaUploadHandler(options: ProductColorPhotoHttpOptions) {
  const { authenticate, store, codec } = options, mediaRoot = path.resolve(options.mediaRoot);
  const allowPubWrite = createLimiter(600), allowBadToken = createLimiter(60);
  const safeUnlink = async (rel: string) => { const abs = path.resolve(mediaRoot, rel); if (!isInside(mediaRoot, abs)) return; try { await unlink(abs); } catch { /* ignore */ } };
  const writeAtomic = async (rel: string, bytes: Buffer) => {
    const abs = path.resolve(mediaRoot, rel);
    if (!isInside(mediaRoot, abs)) throw new ProductColorPhotoError("INVALID_PATH", "存储路径无效", 500);
    await mkdir(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.${randomUUID()}.tmp`; await writeFile(tmp, bytes); await rename(tmp, abs);
  };
  return async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header("Cache-Control", "no-store").header("Pragma", "no-cache");
    try {
      const productId = reqUuid(String(req.headers["x-product-id"] ?? ""), "商品标识");
      const colorId = reqUuid(String(req.headers["x-color-id"] ?? ""), "颜色标识");
      const slot = reqSlot(String(req.headers["x-color-photo-slot"] ?? ""));
      const mobileTokenRaw = typeof req.headers["x-mobile-photo-token"] === "string" ? req.headers["x-mobile-photo-token"].trim() : "";
      let source: "MOBILE" | "WEB" = "WEB", uploadedByAccountId: string | null = null, urlPrefix = "/api/product-color-photos/files";
      if (mobileTokenRaw) {
        const ip = (req.ip || req.raw.socket.remoteAddress || "unknown").trim() || "unknown";
        if (!allowPubWrite(ip)) return reply.code(429).send({ error: { code: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" } });
        const expected = await store.getPublicToken();
        if (!eqToken(mobileTokenRaw, expected)) {
          if (!allowBadToken(ip)) return reply.code(429).send({ error: { code: "RATE_LIMITED", message: "链接校验失败次数过多" } });
          return reply.code(404).send({ error: { code: "INVALID_TOKEN", message: "拍照链接无效或已失效" } });
        }
        source = "MOBILE"; urlPrefix = `/api/mobile-photos/public/${encodeURIComponent(mobileTokenRaw)}/files`;
      } else {
        const actor = await authenticate({ headers: Object.freeze({ ...req.headers }), ip: req.ip, method: req.method, url: req.url });
        if (!actor) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "请先登录系统" } });
        if (!canMaintain(actor)) return reply.code(403).send({ error: { code: "FORBIDDEN", message: "当前角色无权上传或删除商品实拍图" } });
        uploadedByAccountId = actor.accountId;
      }
      const declaredMime = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() ?? "";
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new ProductColorPhotoError("INVALID_UPLOAD", "请上传有效的图片文件", 400);
      if (!["image/png", "image/jpeg", "image/webp"].includes(declaredMime)) throw new ProductColorPhotoError("INVALID_MEDIA_TYPE", "仅支持 PNG、JPEG、WebP 图片格式", 415);
      await store.assertProductColorExists(productId, colorId);
      const c = new AbortController(), abort = () => c.abort(); req.raw.once("aborted", abort);
      try {
        const decoded = await codec.decode(req.body, declaredMime, c.signal), photoId = randomUUID(), ext = MIME_EXT[decoded.original.mime] ?? "jpg";
        const filePath = path.posix.join("color-photos", productId, colorId, `${photoId}.${ext}`);
        const thumbPath = path.posix.join("color-photos", productId, colorId, `${photoId}.thumb.webp`);
        await writeAtomic(filePath, decoded.original.bytes);
        try {
          await writeAtomic(thumbPath, decoded.thumbnail.bytes);
          const saved = await store.savePhoto({ id: photoId, productId, colorId, slot, filePath, thumbPath, mime: decoded.original.mime, byteSize: Number(decoded.original.byteSize), source, uploadedByAccountId });
          for (const oldPath of saved.replacedFiles) void safeUnlink(oldPath);
          return { photo: fmtPhoto(saved.photo, urlPrefix) };
        } catch (err) {
          let persisted = false;
          try { persisted = (await store.getPhotoById(photoId)) !== null; } catch { persisted = true; }
          if (!persisted) { await safeUnlink(filePath); await safeUnlink(thumbPath); }
          throw err;
        }
      } finally { req.raw.off("aborted", abort); }
    } catch (err) {
      if (err instanceof ProductColorPhotoError) return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
      if (err instanceof DomainError && err.code === "PASSWORD_CHANGE_REQUIRED") return reply.code(403).send({error: {code: err.code, message: err.message}});
      if (err instanceof DomainError) {
        const s = err.code === "MEDIA_TOO_LARGE" ? 413 : err.code === "INVALID_MEDIA_TYPE" ? 415 : err.code === "PRODUCT_READ_ABORTED" ? 408 : err.code === "PRODUCT_MEDIA_NOT_READY" ? 503 : 400;
        return reply.code(s).send({ error: { code: err.code, message: err.message } });
      }
      return reply.code(500).send({ error: { code: "INTERNAL_ERROR", message: "图片上传失败，请重试" } });
    }
  };
}
export function createProductColorPhotoHttpPlugin(options: ProductColorPhotoHttpOptions): FastifyPluginAsync {
  const { authenticate, store, codec } = options, mediaRoot = path.resolve(options.mediaRoot);
  const allowPubRead = createLimiter(6000), allowPubWrite = createLimiter(600), allowBadToken = createLimiter(60);
  const safeUnlink = async (rel: string) => { const abs = path.resolve(mediaRoot, rel); if (!isInside(mediaRoot, abs)) return; try { await unlink(abs); } catch { /* ignore */ } };
  const writeAtomic = async (rel: string, bytes: Buffer) => {
    const abs = path.resolve(mediaRoot, rel);
    if (!isInside(mediaRoot, abs)) throw new ProductColorPhotoError("INVALID_PATH", "存储路径无效", 500);
    await mkdir(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.${randomUUID()}.tmp`; await writeFile(tmp, bytes); await rename(tmp, abs);
  };
  async function handleUpload(input: { productId: string; colorId: string; slot: ColorPhotoSlot; declaredMime: string; body: unknown; source: "MOBILE" | "WEB"; uploadedByAccountId: string | null; signal: AbortSignal; urlPrefix: string }) {
    if (!Buffer.isBuffer(input.body) || input.body.length === 0) throw new ProductColorPhotoError("INVALID_UPLOAD", "请上传有效的图片文件", 400);
    if (!["image/png", "image/jpeg", "image/webp"].includes(input.declaredMime)) throw new ProductColorPhotoError("INVALID_MEDIA_TYPE", "仅支持 PNG、JPEG、WebP 图片格式", 415);
    await store.assertProductColorExists(input.productId, input.colorId);
    const decoded = await codec.decode(input.body, input.declaredMime, input.signal), photoId = randomUUID(), ext = MIME_EXT[decoded.original.mime] ?? "jpg";
    const filePath = path.posix.join("color-photos", input.productId, input.colorId, `${photoId}.${ext}`);
    const thumbPath = path.posix.join("color-photos", input.productId, input.colorId, `${photoId}.thumb.webp`);
    await writeAtomic(filePath, decoded.original.bytes);
    try {
      await writeAtomic(thumbPath, decoded.thumbnail.bytes);
      const saved = await store.savePhoto({ id: photoId, productId: input.productId, colorId: input.colorId, slot: input.slot, filePath, thumbPath, mime: decoded.original.mime, byteSize: Number(decoded.original.byteSize), source: input.source, uploadedByAccountId: input.uploadedByAccountId });
      for (const oldPath of saved.replacedFiles) void safeUnlink(oldPath);
      return fmtPhoto(saved.photo, input.urlPrefix);
    } catch (err) {
      let persisted = false;
      try { persisted = (await store.getPhotoById(photoId)) !== null; } catch { persisted = true; }
      if (!persisted) { await safeUnlink(filePath); await safeUnlink(thumbPath); }
      throw err;
    }
  }
  async function deliverFile(photoId: string, variant: string, reply: FastifyReply) {
    if (variant !== "thumbnail" && variant !== "original") throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片不存在", 404);
    const row = await store.getPhotoById(photoId); if (!row) throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片不存在", 404);
    const abs = path.resolve(mediaRoot, variant === "thumbnail" ? row.thumbPath : row.filePath);
    if (!isInside(mediaRoot, abs)) throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片路径无效", 404);
    let bytes: Buffer; try { bytes = await readFile(abs); } catch { throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片文件不存在", 404); }
    return reply.header("Cache-Control", "no-store").header("Pragma", "no-cache").header("X-Content-Type-Options", "nosniff").type(variant === "thumbnail" ? "image/webp" : row.mime).send(bytes);
  }
  const retouchedManifestCache = new Map<string, boolean>();
  async function isRetouchedManifest(fileRef: string): Promise<boolean> {
    if (!fileRef.startsWith("staged-product-media:")) return false;
    const hit = retouchedManifestCache.get(fileRef);
    if (hit !== undefined) return hit;
    const uploadId = fileRef.slice("staged-product-media:".length);
    if (!UUID_RE.test(uploadId)) return false;
    const abs = path.resolve(mediaRoot, path.posix.join("stages", uploadId, "manifest.json"));
    if (!isInside(mediaRoot, abs)) return false;
    try {
      const st = await lstat(abs);
      if (!st.isFile() || st.isSymbolicLink() || st.size > 16384) return false;
      const parsed = JSON.parse(await readFile(abs, "utf8")) as { commandKey?: unknown };
      const ok = typeof parsed.commandKey === "string" && parsed.commandKey.startsWith("retouch-");
      if (retouchedManifestCache.size >= 4096) { const o = retouchedManifestCache.keys().next().value; if (o !== undefined) retouchedManifestCache.delete(o); }
      retouchedManifestCache.set(fileRef, ok);
      return ok;
    } catch { return false; }
  }
  async function deliverRetouchedFile(imageId: string, variant: string, downloadName: string | undefined, reply: FastifyReply) {
    if (variant !== "thumbnail" && variant !== "original") throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片不存在", 404);
    const row = store.getRetouchedImageById ? await store.getRetouchedImageById(imageId) : null;
    if (!row || !(await isRetouchedManifest(row.fileRef))) throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片不存在", 404);
    const uploadId = row.fileRef.slice("staged-product-media:".length);
    const abs = path.resolve(mediaRoot, path.posix.join("stages", uploadId, variant === "thumbnail" ? "thumbnail.webp" : "original.bin"));
    if (!isInside(mediaRoot, abs)) throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片路径无效", 404);
    let bytes: Buffer;
    try { const st = await lstat(abs); if (!st.isFile() || st.isSymbolicLink()) throw new Error("not file"); bytes = await readFile(abs); }
    catch { throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片文件不存在", 404); }
    reply.header("Cache-Control", "private, max-age=300").header("X-Content-Type-Options", "nosniff");
    if (downloadName) {
      const ext = MIME_EXT[row.mime] ?? "jpg", safe = downloadName.replace(/[^A-Za-z0-9\u4e00-\u9fa5._-]/g, "_").slice(0, 80) || `retouched_${imageId.slice(0, 8)}`;
      reply.header("Content-Disposition", `attachment; filename="photo.${ext}"; filename*=UTF-8''${encodeURIComponent(safe.endsWith(`.${ext}`) ? safe : `${safe}.${ext}`)}`);
    }
    return reply.type(variant === "thumbnail" ? "image/webp" : row.mime).send(bytes);
  }
  return async function productColorPhotoHttp(app) {
    app.addContentTypeParser(["image/png", "image/jpeg", "image/webp"], { parseAs: "buffer", bodyLimit: PRODUCT_IMAGE_UPLOAD_MAX_BYTES }, (_r, body, done) => done(null, body));
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof ProductColorPhotoError) return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
      if (err instanceof DomainError && err.code === "PASSWORD_CHANGE_REQUIRED") return reply.code(403).send({error: {code: err.code, message: err.message}});
      if (err instanceof DomainError) {
        const s = err.code === "MEDIA_TOO_LARGE" ? 413 : err.code === "INVALID_MEDIA_TYPE" ? 415 : err.code === "PRODUCT_READ_ABORTED" ? 408 : err.code === "PRODUCT_MEDIA_NOT_READY" ? 503 : 400;
        return reply.code(s).send({ error: { code: err.code, message: err.message } });
      }
      if ((err as { code?: unknown }).code === "42P01") return reply.code(503).send({ error: { code: "SCHEMA_NOT_READY", message: "商品实拍图数据表尚未初始化" } });
      const sc = typeof (err as { statusCode?: unknown }).statusCode === "number" ? (err as { statusCode: number }).statusCode : 500;
      if (sc === 413) return reply.code(413).send({ error: { code: "BODY_TOO_LARGE", message: "图片超过 8MB 限制" } });
      if (sc === 415) return reply.code(415).send({ error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "仅支持 PNG、JPEG、WebP 图片" } });
      return reply.code(sc >= 400 && sc < 500 ? sc : 500).send({ error: { code: "INTERNAL_ERROR", message: "图片处理失败，请重试" } });
    });
    const reqActor = async (req: FastifyRequest, reply: FastifyReply, write = false): Promise<TransferActor | null> => {
      const actor = await authenticate({ headers: Object.freeze({ ...req.headers }), ip: req.ip, method: req.method, url: req.url });
      if (!actor) { await reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "请先登录系统" } }); return null; }
      if (write && !canMaintain(actor)) { await reply.code(403).send({ error: { code: "FORBIDDEN", message: "当前角色无权上传或删除商品实拍图" } }); return null; }
      return actor;
    };
    const reqPublic = async (req: FastifyRequest<{ Params: { token: string } }>, reply: FastifyReply, write = false): Promise<string | null> => {
      const ip = (req.ip || req.raw.socket.remoteAddress || "unknown").trim() || "unknown";
      if (!(write ? allowPubWrite(ip) : allowPubRead(ip))) { await reply.code(429).send({ error: { code: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" } }); return null; }
      const token = (req.params.token ?? "").trim(), expected = await store.getPublicToken();
      if (!token || !eqToken(token, expected)) {
        if (!allowBadToken(ip)) { await reply.code(429).send({ error: { code: "RATE_LIMITED", message: "链接校验失败次数过多" } }); return null; }
        await reply.code(404).send({ error: { code: "INVALID_TOKEN", message: "拍照链接无效或已失效" } }); return null;
      }
      return token;
    };
    app.get("/product-color-photos/config", async (req, reply) => { reply.header("Cache-Control", "no-store"); if (!(await reqActor(req, reply, true))) return; return { publicPath: `/m/photo/${await store.getPublicToken()}` }; });
    app.get<{ Params: { productId: string } }>("/products/:productId/color-photos", async (req, reply) => {
      reply.header("Cache-Control", "no-store"); if (!(await reqActor(req, reply))) return;
      const d = await store.getProductColorPhotos(reqUuid(req.params.productId, "商品标识"));
      return { productId: d.productId, productCode: d.productCode, productName: d.productName, colors: d.colors.map(g => fmtGroup(g, "/api/product-color-photos/files")) };
    });
    app.post<{ Params: { productId: string; colorId: string; slot: string }; Body: Buffer }>("/products/:productId/color-photos/:colorId/:slot", { bodyLimit: PRODUCT_IMAGE_UPLOAD_MAX_BYTES }, async (req, reply) => {
      reply.header("Cache-Control", "no-store"); const actor = await reqActor(req, reply, true); if (!actor) return;
      const c = new AbortController(), abort = () => c.abort(); req.raw.once("aborted", abort);
      try { return { photo: await handleUpload({ productId: reqUuid(req.params.productId, "商品标识"), colorId: reqUuid(req.params.colorId, "颜色标识"), slot: reqSlot(req.params.slot), declaredMime: req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() ?? "", body: req.body, source: "WEB", uploadedByAccountId: actor.accountId, signal: c.signal, urlPrefix: "/api/product-color-photos/files" }) }; }
      finally { req.raw.off("aborted", abort); }
    });
    app.delete<{ Params: { productId: string; photoId: string } }>("/products/:productId/color-photos/:photoId", async (req, reply) => {
      reply.header("Cache-Control", "no-store"); if (!(await reqActor(req, reply, true))) return;
      const res = await store.deletePhoto(reqUuid(req.params.photoId, "图片标识"), reqUuid(req.params.productId, "商品标识"));
      if (!res.deleted) throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片不存在", 404);
      for (const f of res.filesToRemove) void safeUnlink(f); return { deleted: true };
    });
    app.get<{ Params: { photoId: string; variant: string } }>("/product-color-photos/files/:photoId/:variant", async (req, reply) => {
      if (!(await reqActor(req, reply))) return; return deliverFile(reqUuid(req.params.photoId, "图片标识"), req.params.variant, reply);
    });
    app.get<{ Params: { token: string }; Querystring: { tab?: string; q?: string; limit?: string; offset?: string } }>("/mobile-photos/public/:token/queue", async (req, reply) => {
      reply.header("Cache-Control", "no-store"); if (!(await reqPublic(req, reply, false))) return;
      const tab = req.query.tab === "done" ? "done" : "pending";
      const rawQ = typeof req.query.q === "string" ? req.query.q : "";
      if (rawQ.includes("\0") || rawQ.length > 512) throw new ProductColorPhotoError("INVALID_INPUT", "搜索关键字过长或包含无效字符", 400);
      const query = rawQ;
      const rl = Number(req.query.limit ?? 100), limit = Number.isFinite(rl) && rl >= 1 && rl <= 500 ? Math.floor(rl) : 100;
      const rawOff = req.query.offset === undefined || req.query.offset === "" ? 0 : Number(req.query.offset);
      if (!Number.isSafeInteger(rawOff) || rawOff < 0) throw new ProductColorPhotoError("INVALID_INPUT", "分页偏移参数无效", 400);
      const res = await store.listQueue({ tab, query, limit, offset: rawOff });
      const items = await Promise.all(res.items.map(async item => {
        const { retouchedFileRefs, ...rest } = item;
        if (!retouchedFileRefs || retouchedFileRefs.length === 0) return rest;
        const flags = await Promise.all(retouchedFileRefs.map(isRetouchedManifest));
        const cnt = flags.filter(Boolean).length;
        return cnt > 0 ? { ...rest, retouchedCount: cnt } : rest;
      }));
      return { ...res, items };
    });
    app.get<{ Params: { token: string; productId: string } }>("/mobile-photos/public/:token/products/:productId", async (req, reply) => {
      reply.header("Cache-Control", "no-store"); const token = await reqPublic(req, reply, false); if (!token) return;
      const d = await store.getProductColorPhotos(reqUuid(req.params.productId, "商品标识"));
      const encodedToken = encodeURIComponent(token);
      const prefix = `/api/mobile-photos/public/${encodedToken}/files`;
      const retouchedPrefix = `/api/mobile-photos/public/${encodedToken}/retouched`;
      const verifiedRetouched: RetouchedProductImageRow[] = [];
      for (const r of d.retouchedImages ?? []) { if (await isRetouchedManifest(r.fileRef)) verifiedRetouched.push(r); }
      return {
        productId: d.productId, productCode: d.productCode, productName: d.productName,
        colors: d.colors.map(g => fmtGroup(g, prefix)),
        retouchedImages: verifiedRetouched.map(r => fmtRetouched(r, retouchedPrefix)),
      };
    });
    app.post<{ Params: { token: string; productId: string; colorId: string; slot: string }; Body: Buffer }>("/mobile-photos/public/:token/products/:productId/colors/:colorId/:slot", { bodyLimit: PRODUCT_IMAGE_UPLOAD_MAX_BYTES }, async (req, reply) => {
      reply.header("Cache-Control", "no-store"); const token = await reqPublic(req, reply, true); if (!token) return;
      const c = new AbortController(), abort = () => c.abort(); req.raw.once("aborted", abort);
      try { return { photo: await handleUpload({ productId: reqUuid(req.params.productId, "商品标识"), colorId: reqUuid(req.params.colorId, "颜色标识"), slot: reqSlot(req.params.slot), declaredMime: req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() ?? "", body: req.body, source: "MOBILE", uploadedByAccountId: null, signal: c.signal, urlPrefix: `/api/mobile-photos/public/${encodeURIComponent(token)}/files` }) }; }
      finally { req.raw.off("aborted", abort); }
    });
    app.delete<{ Params: { token: string; photoId: string } }>("/mobile-photos/public/:token/photos/:photoId", async (req, reply) => {
      reply.header("Cache-Control", "no-store"); if (!(await reqPublic(req, reply, true))) return;
      const res = await store.deletePhoto(reqUuid(req.params.photoId, "图片标识"));
      if (!res.deleted) throw new ProductColorPhotoError("PRODUCT_IMAGE_NOT_FOUND", "图片不存在", 404);
      for (const f of res.filesToRemove) void safeUnlink(f); return { deleted: true };
    });
    app.get<{ Params: { token: string; photoId: string; variant: string } }>("/mobile-photos/public/:token/files/:photoId/:variant", async (req, reply) => {
      if (!(await reqPublic(req, reply, false))) return; return deliverFile(reqUuid(req.params.photoId, "图片标识"), req.params.variant, reply);
    });
    app.get<{ Params: { token: string; imageId: string; variant: string }; Querystring: { download?: string; name?: string } }>("/mobile-photos/public/:token/retouched/:imageId/:variant", async (req, reply) => {
      if (!(await reqPublic(req, reply, false))) return;
      const dlName = req.query.download === "1" ? (req.query.name?.trim() || "photo") : undefined;
      return deliverRetouchedFile(reqUuid(req.params.imageId, "图片标识"), req.params.variant, dlName, reply);
    });
  };
}
