import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Fastify from "fastify";
import sharp from "sharp";
import { entityId } from "../../../packages/domain/src/values.ts";
import { createProductColorPhotoHttpPlugin } from "./product-color-photo-http.ts";
import { SharpProductImageCodec } from "../../../adapters/media/src/sharp-product-image-codec.ts";
import {
  ProductColorPhotoError,
  type ColorPhotoSlot,
  type ProductColorPhotoRow,
  type ProductColorPhotoStorePort,
  type RetouchedProductImageRow,
} from "../../../packages/application/src/product-color-photo-ports.ts";

async function makePng(): Promise<Buffer> {
  return sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 20, g: 80, b: 160 } } }).png().toBuffer();
}

function createFakeStore(token: string, productId: string, colorId: string, retouched: readonly RetouchedProductImageRow[] = []) {
  const photos = new Map<string, ProductColorPhotoRow>();
  const fake = {
    async getPublicToken() { return token; },
    async listQueue(input: { tab: "pending" | "done"; query: string; limit: number }) {
      const list = [...photos.values()].filter(p => p.productId === productId && p.colorId === colorId);
      const hasFront = list.some(x => x.slot === "FRONT");
      const hasBack = list.some(x => x.slot === "BACK");
      const hasHangTag = list.some(x => x.slot === "HANG_TAG");
      const detailCount = list.filter(x => x.slot === "DETAIL").length;
      const isComplete = hasFront && hasBack && hasHangTag && detailCount >= 3;
      const item = {
        productId,
        productCode: "26081",
        productName: "测试大衣",
        colorId,
        colorName: "藏青色",
        lastPurchaseDate: "2026-12-11",
        hasFront,
        hasBack,
        hasHangTag,
        detailCount,
        totalCount: list.length,
        isComplete,
      };
      const items = input.query.trim()
        ? [item]
        : (input.tab === "pending" ? (isComplete ? [] : [item]) : (isComplete ? [item] : []));
      return { pendingCount: isComplete ? 0 : 1, doneCount: isComplete ? 1 : 0, hasMore: false, items };
    },
    async getProductColorPhotos(pid: string) {
      if (pid !== productId) throw new ProductColorPhotoError("PRODUCT_NOT_FOUND", "商品不存在", 404);
      const list = [...photos.values()].filter(p => p.productId === pid);
      const front = list.find(x => x.slot === "FRONT") ?? null;
      const back = list.find(x => x.slot === "BACK") ?? null;
      const hangTag = list.find(x => x.slot === "HANG_TAG") ?? null;
      const details = list.filter(x => x.slot === "DETAIL");
      return {
        productId,
        productCode: "26081",
        productName: "测试大衣",
        colors: [{ colorId, colorName: "藏青色", front, back, hangTag, details, isComplete: Boolean(front && back && hangTag && details.length >= 3) }],
        retouchedImages: retouched,
      };
    },
    async assertProductColorExists(pid: string, cid: string) {
      if (pid !== productId || cid !== colorId) {
        throw new ProductColorPhotoError("PRODUCT_COLOR_NOT_FOUND", "该商品下不存在指定颜色", 404);
      }
    },
    async savePhoto(input: {
      id: string; productId: string; colorId: string; slot: ColorPhotoSlot;
      filePath: string; thumbPath: string; mime: "image/png" | "image/jpeg" | "image/webp";
      byteSize: number; source: "MOBILE" | "WEB"; uploadedByAccountId: string | null;
    }) {
      const replacedFiles: string[] = [];
      if (input.slot === "DETAIL") {
        const count = [...photos.values()].filter(x => x.productId === input.productId && x.colorId === input.colorId && x.slot === "DETAIL").length;
        if (count >= 5) throw new ProductColorPhotoError("DETAIL_LIMIT_REACHED", "每个颜色最多上传 5 张细节图", 409);
      } else {
        for (const [id, existing] of photos) {
          if (existing.productId === input.productId && existing.colorId === input.colorId && existing.slot === input.slot) {
            replacedFiles.push(existing.filePath, existing.thumbPath);
            photos.delete(id);
          }
        }
      }
      const row: ProductColorPhotoRow = { ...input, displayOrder: photos.size, createdAt: "2026-12-12T00:00:00.000Z" };
      photos.set(row.id, row);
      return { photo: row, replacedFiles };
    },
    async deletePhoto(photoId: string, pid?: string) {
      const existing = photos.get(photoId);
      if (!existing || (pid && existing.productId !== pid)) return { deleted: false, filesToRemove: [] };
      photos.delete(photoId);
      return { deleted: true, filesToRemove: [existing.filePath, existing.thumbPath] };
    },
    async getPhotoById(photoId: string) {
      return photos.get(photoId) ?? null;
    },
    async getRetouchedImageById(imageId: string) {
      return retouched.find(r => r.id === imageId) ?? null;
    },
  };
  return fake as unknown as ProductColorPhotoStorePort;
}

test("product color photos: upload, overwrite, 5-detail cap, auto-complete queue, delete, and role check", async (t) => {
  const mediaRoot = await mkdtemp(path.join(os.tmpdir(), "nj-color-photo-"));
  t.after(() => rm(mediaRoot, { recursive: true, force: true }));

  const token = "testphototoken1234567890";
  const productId = "11111111-1111-4111-8111-111111111111";
  const colorId = "22222222-2222-4222-8222-222222222222";
  let actorRole: "ADMIN" | "SALESPERSON" = "ADMIN";

  const app = Fastify({ logger: false });
  app.register(createProductColorPhotoHttpPlugin({
    authenticate: async () => ({
      accountId: entityId("account", "33333333-3333-4333-8333-333333333333"),
      hallId: null,
      role: actorRole,
    }),
    store: createFakeStore(token, productId, colorId),
    codec: new SharpProductImageCodec(),
    mediaRoot,
  }));
  await app.ready();
  t.after(() => app.close());

  const png = await makePng();

  // 1. Universal config link
  const cfgRes = await app.inject({ method: "GET", url: "/product-color-photos/config" });
  assert.equal(cfgRes.statusCode, 200);
  assert.equal(cfgRes.json().publicPath, `/m/photo/${token}`);

  // 2. Bad public token rejected
  const badRes = await app.inject({ method: "GET", url: "/mobile-photos/public/wrongtoken1234567890/queue" });
  assert.equal(badRes.statusCode, 404);

  // 3. Initially in pending queue
  const q1 = await app.inject({ method: "GET", url: `/mobile-photos/public/${token}/queue?tab=pending` });
  assert.equal(q1.statusCode, 200);
  assert.equal(q1.json().pendingCount, 1);
  assert.equal(q1.json().items.length, 1);

  const stamp = q1.json().stamp;
  assert.match(stamp, /^[a-f0-9]{64}$/);
  for (const viaHeader of [true,false]) {
    const same = await app.inject({ method: "GET", url: `/mobile-photos/public/${token}/queue?tab=pending${viaHeader ? "" : "&ifNoneMatchStamp=" + stamp}`,
      headers: viaHeader ? { "x-if-none-match-stamp": stamp } : {} });
    assert.deepEqual(same.json(), { unchanged: true, stamp });
  }

  // 4. Mobile uploads FRONT, BACK, HANG_TAG -> still pending until >= 3 details
  for (const slot of ["FRONT", "BACK", "HANG_TAG"]) {
    const up = await app.inject({
      method: "POST",
      url: `/mobile-photos/public/${token}/products/${productId}/colors/${colorId}/${slot}`,
      headers: { "content-type": "image/png" },
      payload: png,
    });
    assert.equal(up.statusCode, 200, up.body);
  }
  const qStillPending = await app.inject({ method: "GET", url: `/mobile-photos/public/${token}/queue?tab=pending` });
  assert.equal(qStillPending.json().items.length, 1);
  assert.equal(qStillPending.json().doneCount, 0);

  // 5. Overwrite FRONT replaces old photo id and serves thumbnail/original
  const up2 = await app.inject({
    method: "POST",
    url: `/products/${productId}/color-photos/${colorId}/FRONT`,
    headers: { "content-type": "image/png" },
    payload: png,
  });
  assert.equal(up2.statusCode, 200);
  const frontId = up2.json().photo.id as string;
  const thumbRes = await app.inject({ method: "GET", url: `/product-color-photos/files/${frontId}/thumbnail` });
  assert.equal(thumbRes.statusCode, 200);
  assert.equal(thumbRes.headers["content-type"], "image/webp");

  // 6. DETAIL allows up to 5, 6th rejected with 409
  let lastDetailId = "";
  for (let i = 0; i < 5; i++) {
    const d = await app.inject({
      method: "POST",
      url: `/mobile-photos/public/${token}/products/${productId}/colors/${colorId}/DETAIL`,
      headers: { "content-type": "image/png" },
      payload: png,
    });
    assert.equal(d.statusCode, 200);
    lastDetailId = d.json().photo.id;
  }
  const d6 = await app.inject({
    method: "POST",
    url: `/mobile-photos/public/${token}/products/${productId}/colors/${colorId}/DETAIL`,
    headers: { "content-type": "image/png" },
    payload: png,
  });
  assert.equal(d6.statusCode, 409);
  const qDoneAfter = await app.inject({ method: "GET", url: `/mobile-photos/public/${token}/queue?tab=pending` });
  assert.equal(qDoneAfter.json().items.length, 0);
  assert.equal(qDoneAfter.json().doneCount, 1);

  // 7. Delete detail photo works
  const del = await app.inject({ method: "DELETE", url: `/products/${productId}/color-photos/${lastDetailId}` });
  assert.equal(del.statusCode, 200);

  // 8. Non-ADMIN/WAREHOUSE blocked on desktop write and config link
  actorRole = "SALESPERSON";
  const forbidCfg = await app.inject({ method: "GET", url: "/product-color-photos/config" });
  assert.equal(forbidCfg.statusCode, 403);
  const forbid = await app.inject({
    method: "POST",
    url: `/products/${productId}/color-photos/${colorId}/FRONT`,
    headers: { "content-type": "image/png" },
    payload: png,
  });
  assert.equal(forbid.statusCode, 403);
});

test("public mobile retouched gallery: lists retouchedImages and serves thumbnail/original with download header", async (t) => {
  const mediaRoot = await mkdtemp(path.join(os.tmpdir(), "nj-retouched-photo-"));
  t.after(() => rm(mediaRoot, { recursive: true, force: true }));
  const productId = entityId("product", "30000000-0000-4000-8000-000000000001");
  const colorId = entityId("color", "40000000-0000-4000-8000-000000000002");
  const imageId = "50000000-0000-4000-8000-000000000003";
  const uploadId = "60000000-0000-4000-8000-000000000004";
  const manualImageId = "50000000-0000-4000-8000-000000000005";
  const manualUploadId = "60000000-0000-4000-8000-000000000006";
  const token = "retouch-token-456";
  const stageDir = path.join(mediaRoot, "stages", uploadId);
  const manualDir = path.join(mediaRoot, "stages", manualUploadId);
  await mkdir(stageDir, { recursive: true });
  await mkdir(manualDir, { recursive: true });
  const jpg = await sharp({ create: { width: 24, height: 24, channels: 3, background: { r: 30, g: 40, b: 60 } } }).jpeg().toBuffer();
  const webp = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 30, g: 40, b: 60 } } }).webp().toBuffer();
  await writeFile(path.join(stageDir, "original.bin"), jpg);
  await writeFile(path.join(stageDir, "thumbnail.webp"), webp);
  await writeFile(path.join(stageDir, "manifest.json"), JSON.stringify({ commandKey: "retouch-abc123" }));
  await writeFile(path.join(manualDir, "original.bin"), jpg);
  await writeFile(path.join(manualDir, "thumbnail.webp"), webp);
  await writeFile(path.join(manualDir, "manifest.json"), JSON.stringify({ commandKey: "product-edit-manual-1" }));

  const retouched: RetouchedProductImageRow[] = [{
    id: imageId, productId, role: "MAIN", colorId: null, fileRef: `staged-product-media:${uploadId}`,
    mime: "image/jpeg", byteSize: jpg.length, displayOrder: 1, createdAt: "2026-12-13T06:00:00.000Z",
  }, {
    id: manualImageId, productId, role: "MAIN", colorId: null, fileRef: `staged-product-media:${manualUploadId}`,
    mime: "image/jpeg", byteSize: jpg.length, displayOrder: 2, createdAt: "2026-12-13T06:00:00.000Z",
  }];
  const app = Fastify({ logger: false });
  await app.register(createProductColorPhotoHttpPlugin({
    authenticate: async () => null,
    store: createFakeStore(token, productId, colorId, retouched),
    codec: new SharpProductImageCodec(),
    mediaRoot,
  }));
  t.after(() => app.close());

  const detail = await app.inject({ method: "GET", url: `/mobile-photos/public/${token}/products/${productId}` });
  assert.equal(detail.statusCode, 200);
  const imgs = detail.json().retouchedImages;
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].role, "MAIN");
  assert.equal(imgs[0].thumbnailUrl, `/api/mobile-photos/public/${token}/retouched/${imageId}/thumbnail`);

  const thumb = await app.inject({ method: "GET", url: `/mobile-photos/public/${token}/retouched/${imageId}/thumbnail` });
  assert.equal(thumb.statusCode, 200);
  assert.equal(thumb.headers["content-type"], "image/webp");

  const orig = await app.inject({ method: "GET", url: `/mobile-photos/public/${token}/retouched/${imageId}/original?download=1&name=723MP_model` });
  assert.equal(orig.statusCode, 200);
  assert.equal(orig.headers["content-type"], "image/jpeg");
  assert.match(String(orig.headers["content-disposition"]), /attachment;.*723MP_model\.jpg/);

  const badTok = await app.inject({ method: "GET", url: `/mobile-photos/public/wrong-token/retouched/${imageId}/original` });
  assert.equal(badTok.statusCode, 404);

  const manualBlocked = await app.inject({ method: "GET", url: `/mobile-photos/public/${token}/retouched/${manualImageId}/original` });
  assert.equal(manualBlocked.statusCode, 404);
});
