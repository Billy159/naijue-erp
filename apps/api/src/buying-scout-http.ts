import { randomUUID } from "node:crypto";
import path from "node:path";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { ScoutError, type BuyingScoutStore as Store, type ScoutInput, type ScoutProduct as Product } from "../../../packages/application/src/buying-scout-ports.ts";
import type { ColorPhotoCodecPort } from "../../../packages/application/src/product-color-photo-ports.ts";
import type { ControlledProductMedia, ProductQueryAuthorization } from "../../../packages/application/src/product-query-ports.ts";
import { parseProductQuery } from "../../../packages/application/src/product-query-validation.ts";
import type { TransferActor } from "../../../packages/application/src/transfer-ports.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import { hasAnyStaffRole } from "../../../packages/domain/src/roles.ts";
import { createFixedWindowRateLimiter, timingSafeEqualText, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";
import { privatePhotoStorage } from "./private-photo-storage.ts";

interface Options {
  authenticate(input: HttpAuthenticationInput): Promise<TransferActor | null>;
  store: Store;
  codec?: ColorPhotoCodecPort;
  mediaRoot?: string;
  productMedia?: ControlledProductMedia | null;
  authorization?: ProductQueryAuthorization;
}
const root = "/buying-scout";
const publicRoot = root + "/public/:token";
const missing = () => new ScoutError("NOT_FOUND", "图片不存在", 404);
function stage(ref: unknown) {
  const match = /^staged-product-media:([a-f0-9-]{36})$/i.exec(String(ref));
  return match ? uuid(match[1]) : null;
}
const extensions = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const bodyLimit = 10 * 1024 * 1024;
function invalid(): never { throw new ScoutError("INVALID_REQUEST", "请检查输入内容"); }
function uuid(v: unknown) {
  if (typeof v !== "string" || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(v)) invalid();
  return v.toLowerCase();
}
function name(v: unknown) {
  if (typeof v !== "string" || !v.trim() || [...v.trim()].length > 80) throw new ScoutError("INVALID_NAME", "请输入 1 至 80 字的档口名");
  return v.trim();
}
function choice<const T extends string>(v: unknown, choices: readonly T[], fallback: T): T {
  if (v === undefined) return fallback;
  if (!choices.includes(v as T)) invalid();
  return v as T;
}
function input(body: unknown, create: boolean) {
  if (!body || typeof body !== "object" || Array.isArray(body)) invalid();
  const { supplierId, supplierName, purchasePrice, status, tags, note } = body as Record<string, unknown>;
  const value: ScoutInput = {};
  if (supplierId !== undefined) value.supplierId = uuid(supplierId);
  if (supplierName !== undefined) value.supplierName = name(supplierName);
  if ((supplierId && supplierName) || (create && !supplierId && !supplierName)) invalid();
  if (purchasePrice !== undefined) {
    if (purchasePrice !== null && (typeof purchasePrice !== "number" || !Number.isFinite(purchasePrice) ||
      purchasePrice < 0 || purchasePrice > 9999999999.99)) invalid();
    value.purchasePrice = purchasePrice;
  }
  if (status !== undefined) value.status = choice(status, ["MUST", "WAIT", "HAGGLE", "DROP"], "WAIT");
  if (tags !== undefined) {
    if (!Array.isArray(tags) || tags.some(t => typeof t !== "string")) invalid();
    value.tags = tags;
  }
  if (note !== undefined) {
    if (typeof note !== "string") invalid();
    value.note = note;
  }
  if (!Object.keys(value).length) invalid();
  return value;
}
function query(q: Record<string, unknown>) {
  const category = choice(q.category, ["short", "long"], "short");
  if (q.collar !== undefined && typeof q.collar !== "string") invalid();
  if (q.search !== undefined && (typeof q.search !== "string" || q.search.trim().length > 80)) invalid();
  return { category, search: (q.search ?? "").trim(), collar: q.collar ?? "",
    scope: choice(q.scope, ["y26", "y2526", "all"], category === "short" ? "y26" : "all"),
    costBand: choice(q.costBand, ["all", "lt50", "50_79", "ge80"], "all"),
    onlyWithImage: choice(q.onlyWithImage, ["0", "1"], "0"),
    sort: choice(q.sort, ["score", "sold", "rate", "cost_asc", "cost_desc"], "score") };
}
function catalog(rows: (Omit<Product, "images" | "colorIds"> & { thumbnailUrl: string | null })[], q: ReturnType<typeof query>) {
  if (q.search) {
    const needle = q.search.toLowerCase();
    const rank = (value: string) => {
      const code = value.toLowerCase();
      return code === needle ? 0 : code.endsWith(needle) ? 1 : code.startsWith(needle) ? 2 : 3;
    };
    const items = rows.sort((a,b) => rank(a.productCode) - rank(b.productCode) ||
      b.score - a.score || b.sold - a.sold || (b.year ?? -Infinity) - (a.year ?? -Infinity) ||
      a.productCode.localeCompare(b.productCode));
    return { category: q.category, search: q.search, summary: { totalCount: items.length,
      y26Count: items.filter(r => r.year === 2026).length, withImageCount: items.filter(r => r.thumbnailUrl).length,
      collars: [] }, items };
  }
  const scoped = rows.filter(r => q.scope === "all" ? r.sold > 0 : r.year === 2026 || (q.scope === "y2526" && r.year === 2025));
  const items = scoped.filter(r => {
    if ((q.collar && r.collar !== q.collar) || (q.onlyWithImage === "1" && !r.thumbnailUrl)) return false;
    const cost = r.purchasePrice;
    return q.costBand === "all" || (cost !== null && (q.costBand === "lt50" ? cost < 50 :
      q.costBand === "ge80" ? cost >= 80 : cost >= 50 && cost < 80));
  }).sort((a,b) => {
    if (q.sort === "score") return b.score - a.score || b.sold - a.sold;
    if (q.sort === "sold") return b.sold - a.sold;
    if (q.sort === "rate") return b.sellThroughPct - a.sellThroughPct || b.sold - a.sold;
    if (a.purchasePrice == null || b.purchasePrice == null) return Number(a.purchasePrice == null) - Number(b.purchasePrice == null);
    return (a.purchasePrice - b.purchasePrice) * (q.sort === "cost_asc" ? 1 : -1);
  });
  return { category: q.category, summary: { totalCount: rows.length, y26Count: rows.filter(r => r.year === 2026).length,
    withImageCount: scoped.filter(r => r.thumbnailUrl).length, collars: [...new Set(scoped.map(r => r.collar).filter(Boolean))] }, items };
}
export function createBuyingScoutHttpPlugin({ authenticate, store, mediaRoot, codec, productMedia, authorization }: Options): FastifyPluginAsync {
  const disk = mediaRoot && privatePhotoStorage(path.resolve(mediaRoot), "buying-scout", () => new ScoutError("NOT_FOUND", "图片不存在", 404));
  const actors = new WeakMap<FastifyRequest, TransferActor>();
  const allowRead = createFixedWindowRateLimiter(6000), allowWrite = createFixedWindowRateLimiter(600);
  const allowInvalid = createFixedWindowRateLimiter(60);
  const publicBases = new WeakMap<FastifyRequest,string>();
  const account = (req: FastifyRequest) => actors.get(req)?.accountId ?? null;
  async function present<T extends Product>({ images, colorIds, ...data }: T, req: FastifyRequest, detail = false) {
    const user = actors.get(req), base = publicBases.get(req);
    if (base) {
      const link = (source: string, id: string) => {
        const url = base + "/product-images/" + source + "/" + id;
        return { id, thumbnailUrl: url + "/thumbnail", originalUrl: url + "/original" };
      };
      const photos = [...images.filter(i => stage(i.fileRef)).map(i => link("main", i.id)),
        ...colorIds.map(id => link("color", id))];
      return { ...data, thumbnailUrl: photos[0]?.thumbnailUrl ?? null, ...(detail ? { photos } : {}) };
    }
    const photos: { id: string; thumbnailUrl: string; originalUrl: string }[] = [];
    if (user && images.length && productMedia && authorization) {
      const signal = new AbortController().signal;
      const parameters = parseProductQuery({ productId: data.productId });
      const grant = await authorization.authorize(user, { kind: "images", parameters }, signal);
      for (const image of images) {
        const read = { actor: user, grant, productId: data.productId, images: [image], signal };
        try {
          const links = await (productMedia.resolveAvailableThumbnails?.(read) ?? productMedia.resolveThumbnails(read));
          const thumbnailUrl = links[0] && new URL(links[0].url).pathname;
          if (!detail && thumbnailUrl) {
            photos.push({ id: image.id, thumbnailUrl, originalUrl: "" });
            break;
          }
          if (detail) {
            const originalUrl = new URL((await productMedia.resolveOriginal(read)).url).pathname;
            photos.push({ id: image.id, thumbnailUrl: thumbnailUrl ?? originalUrl, originalUrl });
          }
        } catch (error) {
          if (!(error instanceof DomainError && ["PRODUCT_MEDIA_NOT_READY","PRODUCT_IMAGE_NOT_FOUND"].includes(error.code))) throw error;
        }
      }
    }
    for (const id of colorIds) {
      const url = "/api/product-color-photos/files/" + id;
      photos.push({ id, thumbnailUrl: url + "/thumbnail", originalUrl: url + "/original" });
    }
    return { ...data, thumbnailUrl: photos[0]?.thumbnailUrl ?? null, ...(detail ? { photos } : {}) };
  }
  return async app => {
    app.addContentTypeParser(Object.keys(extensions), { parseAs: "buffer", bodyLimit }, (_, body, done) => done(null, body));
    app.addHook("onRequest", async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      if (req.routeOptions.url?.startsWith(publicRoot + "/")) {
        const token = (req.params as { token: string }).token;
        const allow = req.method === "GET" || req.method === "HEAD" ? allowRead : allowWrite;
        const limited = () => new ScoutError("RATE_LIMITED", "请求过于频繁，请稍后重试", 429);
        if (!allow(req.ip)) throw limited();
        if (!timingSafeEqualText(token, await store.getPublicToken())) {
          if (!allowInvalid(req.ip)) throw limited();
          throw new ScoutError("INVALID_PUBLIC_LINK", "进货助手链接无效或已失效，请联系管理员获取新链接", 404);
        }
        publicBases.set(req, "/api/buying-scout/public/" + encodeURIComponent(token));
        return;
      }
      const user = await authenticate({ headers: Object.freeze({ ...req.headers }), ip: req.ip, method: req.method, url: req.url });
      if (!user) throw new ScoutError("UNAUTHENTICATED", "请先登录系统", 401);
      if (!hasAnyStaffRole(user, "ADMIN", "WAREHOUSE")) throw new ScoutError("FORBIDDEN", "无权使用进货助手", 403);
      actors.set(req, user);
    });
    app.setErrorHandler((e, req, reply) => {
      if (e instanceof ScoutError || e instanceof DomainError) {
        const status = e instanceof ScoutError ? e.status : new Map([["PASSWORD_CHANGE_REQUIRED",403],["MEDIA_TOO_LARGE",413],
          ["INVALID_MEDIA_TYPE",415],["PRODUCT_MEDIA_NOT_READY",503]]).get(e.code) ?? 400;
        return reply.code(status).send({ error: { code: e.code, message: e.message } });
      }
      const status = (e as { statusCode?: number }).statusCode ?? 500;
      if (status >= 400 && status < 500) return reply.code(status).send({ error: { code: "INVALID_REQUEST", message: "请求格式或大小无效" } });
      req.log.error({ code: (e as { code?: string }).code }, "buying scout request failed");
      return reply.code(500).send({ error: { code: "INTERNAL_ERROR", message: "操作失败，请重试" } });
    });
    app.get(root + "/public-link", async () => {
      const token = await store.getPublicToken();
      return { token, path: "/m/buying/" + encodeURIComponent(token) };
    });
    app.get<{ Params: { source: string; imageId: string; variant: string } }>(
      publicRoot + "/product-images/:source/:imageId/:variant", async (req, reply) => {
        const { source, imageId, variant } = req.params;
        if (!mediaRoot || (source !== "main" && source !== "color") ||
            (variant !== "thumbnail" && variant !== "original")) throw missing();
        const row = await store.productImage(source, uuid(imageId));
        const thumb = variant === "thumbnail";
        const storage = privatePhotoStorage(path.resolve(mediaRoot), source === "main" ? "stages" : "color-photos", missing);
        let file = String(thumb ? row.thumb_path : row.file_path);
        if (source === "main") {
          const uploadId = stage(row.file_ref);
          if (!uploadId) throw missing();
          file = path.join("stages", uploadId, thumb ? "thumbnail.webp" : "original.bin");
        }
        const bytes = await storage.read(file);
        return reply.header("X-Content-Type-Options","nosniff").type(thumb ? "image/webp" : String(row.mime)).send(bytes);
      });
    for (const prefix of [root, publicRoot]) {
      app.get(prefix + "/catalog", async req => {
        const q = query(req.query as Record<string, unknown>);
        const needle = q.search.toLowerCase();
        const products = await store.catalog(needle ? "all" : q.category);
        const rows = needle ? products.filter(r => r.productCode.toLowerCase().includes(needle)) : products;
        const items = [];
        for (let i = 0; i < rows.length; i += 6) {
          items.push(...await Promise.all(rows.slice(i,i+6).map(r => present(r,req))));
        }
        return catalog(items,q);
      });
      app.get<{ Params: { productId: string } }>(prefix + "/catalog/:productId", async req =>
        present(await store.detail(uuid(req.params.productId)), req, true));
      app.get(prefix + "/board", async req => store.board(publicBases.get(req)));
      app.post<{ Body: { name?: unknown } }>(prefix + "/suppliers", async req =>
        store.addSupplier(name(req.body?.name), account(req)));
      app.post(prefix + "/items", async req => store.save(input(req.body,true), account(req)));
      app.patch<{ Params: { itemId: string } }>(prefix + "/items/:itemId", async req =>
        store.save(input(req.body,false), account(req), uuid(req.params.itemId)));
      for (const kind of ["items","photos"] as const) {
        app.delete<{ Params: { id: string } }>(prefix + "/" + kind + "/:id", async req => {
          const files = await store.remove(uuid(req.params.id),kind);
          if (disk) await disk.safeUnlink(files);
          return { deleted: true };
        });
      }
      app.post<{ Params: { itemId: string } }>(prefix + "/items/:itemId/photos", { bodyLimit }, async req => {
        if (!disk || !codec) throw new ScoutError("MEDIA_UNAVAILABLE", "图片服务未配置", 503);
        const itemId = uuid(req.params.itemId);
        const type = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() ?? "";
        if (!Object.hasOwn(extensions,type) || !Buffer.isBuffer(req.body)) throw new ScoutError("INVALID_MEDIA_TYPE", "请上传 JPG、PNG 或 WebP", 415);
        await store.checkPhotoCapacity(itemId);
        const { original, thumbnail } = await codec.decode(req.body, type, new AbortController().signal);
        const id = randomUUID(), base = path.join("buying-scout",itemId,id);
        const filePath = base + "." + extensions[original.mime], thumbPath = base + ".thumb.webp";
        try {
          await disk.writeAtomic(filePath,original.bytes);
          await disk.writeAtomic(thumbPath,thumbnail.bytes);
          return await store.addPhoto(itemId,{ id,filePath,thumbPath,mime: original.mime,byteSize: Number(original.byteSize) }, publicBases.get(req));
        } catch (error) {
          await disk.safeUnlink([filePath,thumbPath]);
          throw error;
        }
      });
      app.get<{ Params: { photoId: string; variant: string } }>(prefix + "/files/:photoId/:variant", async (req,reply) => {
        if (!disk) throw new ScoutError("MEDIA_UNAVAILABLE", "图片服务未配置", 503);
        const { photoId, variant } = req.params;
        if (variant !== "thumbnail" && variant !== "original") invalid();
        const row = await store.file(uuid(photoId)), thumb = variant === "thumbnail";
        const bytes = await disk.read(String(thumb ? row.thumb_path : row.file_path));
        return reply.header("X-Content-Type-Options","nosniff").type(thumb ? "image/webp" : String(row.mime)).send(bytes);
      });
    }
  };
}
