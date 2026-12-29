import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import Fastify from "fastify";
import sharp from "sharp";
import { SharpProductImageCodec } from "../../../adapters/media/src/sharp-product-image-codec.ts";
import { PostgresProductChatgptImageStore } from "../../../adapters/postgres/src/product-chatgpt-image-store.ts";
import {
  ProductChatgptImageError, type ProductChatgptImageRow, type ProductChatgptImageStorePort,
} from "../../../packages/application/src/product-chatgpt-image-ports.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import { createProductChatgptImageHttpPlugin } from "./product-chatgpt-image-http.ts";

const productId = randomUUID(), colorId = randomUUID(), accountId = entityId("account", randomUUID());
const base = `/products/${productId}/chatgpt-images`, target = `${base}/${colorId}`;
const limits = { MAIN: 6, WHITE_BACKGROUND: 2, HANG_TAG: 1, DETAIL: 8, COLOR: 1 };
const png = await sharp({ create: { width: 12, height: 8, channels: 3, background: "red" } }).png().toBuffer();
const item = (role: string, slotIndex: number) => ({ role, slotIndex, mime: "image/png", base64Data: png.toString("base64") });
const all = Object.entries(limits).flatMap(([role, limit]) => Array.from({ length: limit }, (_, i) => item(role, i)));

async function setup(t: TestContext) {
  const mediaRoot = await mkdtemp(path.join(os.tmpdir(), "chatgpt-test-"));
  const rows = new Map<string, ProductChatgptImageRow>();
  const remove = (images: ProductChatgptImageRow[]) => images.flatMap(r => {
    rows.delete(r.id);
    return [r.filePath, r.thumbPath];
  });
  const store: ProductChatgptImageStorePort = {
    async assertProductColorExists(p, c) {
      if (p !== productId || c !== colorId) throw new ProductChatgptImageError("PRODUCT_COLOR_NOT_FOUND", "颜色不存在", 404);
    },
    async listByProduct() {
      const images = [...rows.values()];
      return { productId, productCode: "P1", productName: "衬衫", images, counts: { MAIN: 0, DETAIL: 0, COLOR: 0, WHITE_BACKGROUND: 0, HANG_TAG: 0 },
        colors: [{ colorId, colorName: "红", images }] };
    },
    async getById(id) { return rows.get(id) ?? null; },
    async saveSlot(input) {
      const { images, replacedFiles } = await this.saveBatch({ ...input, items: [input], replaceColorSet: false });
      return { image: images[0]!, replacedFiles };
    },
    async saveBatch(input) {
      assert.equal(input.uploadedByAccountId, accountId);
      const replacedFiles = remove([...rows.values()].filter(r => input.replaceColorSet !== false ||
        input.items.some(i => i.role === r.role && i.displayOrder === r.displayOrder)));
      const images = input.items.map(i => ({ ...i, productId, colorId, createdAt: new Date().toISOString() }));
      for (const image of images) rows.set(image.id, image);
      return { images, replacedFiles };
    },
    async deleteById(p, id) {
      const image = rows.get(id);
      if (!image || p !== productId) throw new ProductChatgptImageError("PRODUCT_IMAGE_NOT_FOUND", "图片不存在", 404);
      return { deletedFiles: remove([image]) };
    },
    async deleteColorSet(p, c) {
      assert.deepEqual([p, c], [productId, colorId]);
      return { deletedCount: rows.size, deletedFiles: remove([...rows.values()]) };
    },
  };
  const app = Fastify();
  t.after(async () => { await app.close(); await rm(mediaRoot, { recursive: true, force: true }); });
  let role: "ADMIN" | "WAREHOUSE" | "SALESPERSON" | null = "ADMIN";
  const sharpCodec = new SharpProductImageCodec();
  let active = 0, max = 0, calls = 0;
  app.register(createProductChatgptImageHttpPlugin({
    authenticate: async () => role && { accountId, role, hallId: null }, store, mediaRoot,
    codec: { async decode(...args) {
      calls++;
      max = Math.max(max, ++active);
      try { return await sharpCodec.decode(...args); } finally { active--; }
    } },
  }));
  const post = (slot: string, payload: Buffer = png, type = "image/png") =>
    app.inject({ method: "POST", url: `${target}/${slot}`, headers: { "content-type": type }, payload });
  const batch = (items: unknown, replaceColorSet?: unknown) =>
    app.inject({ method: "POST", url: target + "/batch", payload: { items, replaceColorSet } });
  const del = (suffix: string) => app.inject({ method: "DELETE", url: base + "/" + suffix });
  const files = () => readdir(path.join(mediaRoot, "chatgpt-product-images", productId, colorId));
  return { app, post, batch, del, files, mediaRoot, rows, store, login(value: typeof role) { role = value; }, stats: () => ({ max, calls }) };
}

test("ChatGPT images authenticate all six routes before parsing, and restrict writes", async t => {
  const { app, post, batch, del, login } = await setup(t);
  for (const role of [null, "SALESPERSON"] as const) {
    login(role);
    assert.equal((await app.inject(base)).statusCode, role ? 200 : 401);
    assert.equal((await app.inject(`/product-chatgpt-images/files/${randomUUID()}/original`)).statusCode, role ? 404 : 401);
    for (const request of [() => post("MAIN/0"), () => batch([]), () => del(randomUUID()), () => del("colors/" + colorId)]) {
      assert.equal((await request()).statusCode, role ? 403 : 401);
    }
  }
  login("WAREHOUSE");
  assert.equal((await post("MAIN/0")).statusCode, 200);
});

test("ChatGPT exact slot bounds, invalid IDs and inactive colors", async t => {
  const { app, post, stats } = await setup(t);
  for (const [role, limit] of Object.entries(limits)) {
    for (let i = 0; i < limit; i++) assert.equal((await post(role + "/" + i)).statusCode, 200);
    assert.equal((await post(role + "/" + limit)).statusCode, 400);
  }
  for (const slot of ["MAIN/-1", "MAIN/1.5", "MAIN/1x", "FRONT/0", "constructor/0"]) assert.equal((await post(slot)).statusCode, 400);
  assert.equal((await app.inject("/products/bad/chatgpt-images")).statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: base + "/" + randomUUID() + "/batch", payload: { items: [all[0]] } })).statusCode, 404);
  assert.equal(stats().calls, 18);
});

test("ChatGPT slot replacement changes UUID and removes both old files, serves private variants", async t => {
  const { app, post, files, rows, mediaRoot } = await setup(t);
  const first = (await post("MAIN/0")).json().image;
  const image = (await post("MAIN/0")).json().image;
  assert.notEqual(first.id, image.id);
  assert.equal(rows.get(image.id)?.filePath, `chatgpt-product-images/${productId}/${colorId}/${image.id}.png`);
  assert.deepEqual((await files()).sort(), [image.id + ".png", image.id + ".thumb.webp"]);
  const list = (await app.inject(base)).json();
  assert.deepEqual(list.roleLimits, limits);
  assert.deepEqual(list.images, [image]);
  assert.deepEqual(list.colors[0].images, [image]);
  assert.ok(!("filePath" in image) && !("thumbPath" in image));
  assert.equal(image.originalUrl, `/api/product-chatgpt-images/files/${image.id}/original`);
  const get = (url: string) => app.inject(url.slice(4));
  assert.equal((await get(first.originalUrl)).statusCode, 404);
  const original = await get(image.originalUrl), thumbnail = await get(image.thumbnailUrl);
  assert.deepEqual(original.rawPayload, png);
  assert.equal(original.headers["cache-control"], "private, max-age=86400");
  assert.equal(original.headers["x-content-type-options"], "nosniff");
  assert.equal((await sharp(thumbnail.rawPayload).metadata()).format, "webp");
  assert.equal((await get(image.originalUrl.replace("/original", "/bad"))).statusCode, 404);
  const file = path.join(mediaRoot, rows.get(image.id)!.filePath);
  await unlink(file);
  assert.equal((await get(image.originalUrl)).statusCode, 404);
  const other = path.join(mediaRoot, "other");
  await writeFile(other, "private");
  await symlink(other, file);
  assert.equal((await get(image.originalUrl)).statusCode, 404);
});

test("ChatGPT decodes all 18 serially, supports patch and default replace, and deletes one or a set", async t => {
  const { batch, del, files, stats, rows } = await setup(t);
  const full = (await batch(all)).json();
  assert.equal(full.count, 18);
  assert.deepEqual(stats(), { max: 1, calls: 18 });
  assert.equal((await files()).length, 36);
  assert.equal((await batch([all[0]], false)).json().count, 1);
  assert.equal(rows.size, 18);
  assert.ok(!rows.has(full.images[0].id) && rows.has(full.images[1].id));
  assert.equal((await files()).length, 36);
  const result = (await batch(all.slice(0, 3))).json();
  assert.equal(rows.size, 3);
  assert.equal((await files()).length, 6);
  const imageId = result.images[0].id;
  assert.deepEqual((await del(imageId)).json(), { deleted: true, imageId });
  assert.equal((await del(imageId)).statusCode, 404);
  assert.equal((await files()).length, 4);
  assert.deepEqual((await del("colors/" + colorId)).json(), { deletedCount: 2 });
  assert.deepEqual(await files(), []);
});

test("ChatGPT rejects malformed batches and oversized or mismatched images", async t => {
  const { batch, post, stats } = await setup(t);
  for (const items of [null, {}, [], [null], [all[0], all[0]], [item("MAIN", 6)], [item("DETAIL", 8)], [item("BAD", 0)],
    [{ ...all[0], slotIndex: "0" }], [{ ...all[0], base64Data: "" }], [{ ...all[0], base64Data: "!!" }]]) {
    assert.equal((await batch(items)).statusCode, 400);
  }
  const oversized = await batch([...all, all[0]]);
  assert.equal(oversized.statusCode, 400);
  assert.match(oversized.json().error.message, /每批请上传 1 至 18 张图片/);
  assert.equal((await batch(all, "false")).statusCode, 400);
  assert.equal((await batch([{ ...all[0], base64Data: Buffer.alloc(8388609).toString("base64") }])).statusCode, 413);
  assert.equal((await post("MAIN/0", Buffer.alloc(8388609))).statusCode, 413);
  assert.equal(stats().calls, 0);
  assert.equal((await post("MAIN/0", png, "image/jpeg")).statusCode, 415);
});

test("ChatGPT failed decode or DB save removes new files only, missing schema returns 503", async t => {
  const { app, batch, post, store, files } = await setup(t);
  await post("COLOR/0");
  const before = await files();
  assert.equal((await batch([all[0], { ...all[1], base64Data: "YWJj" }])).statusCode, 415);
  assert.deepEqual(await files(), before);
  store.saveBatch = async () => { throw new Error("rollback"); };
  assert.equal((await batch(all.slice(0, 2))).statusCode, 500);
  assert.deepEqual(await files(), before);
  let released = 0;
  const pg = new PostgresProductChatgptImageStore({ async connect() {
    return { async query() { throw Object.assign(new Error("missing"), { code: "42P01" }); }, release() { released++; } };
  } });
  store.listByProduct = pg.listByProduct.bind(pg);
  store.saveSlot = pg.saveSlot.bind(pg);
  for (const res of [await app.inject(base), await post("MAIN/0")]) {
    assert.equal(res.statusCode, 503);
    assert.equal(res.json().error.code, "SCHEMA_NOT_READY");
  }
  assert.equal(released, 2);
  assert.deepEqual(await files(), before);
});
