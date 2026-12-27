import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import test from "node:test";
import Fastify from "fastify";
import {
  computeSha256Hex,
  inferGarmentScopeFromCategory,
  type LabelPrintingStorePort,
} from "../../../packages/application/src/label-printing-ports.ts";
import { inspectBtwTemplateBytes } from "../../../adapters/postgres/src/btw-inspector.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import { createLabelPrintingHttpPlugin } from "./label-printing-http.ts";

function buildFakeBtw(utf16Strings: readonly string[]): Buffer {
  const chunks: Buffer[] = [];
  for (const s of utf16Strings) {
    const body = Buffer.from(s, "utf16le");
    const hdr = Buffer.from([0xff, 0xfe, 0xff, s.length]);
    chunks.push(hdr, body);
  }
  const compressed = deflateSync(Buffer.concat(chunks));
  const header = Buffer.from("Bar Tender Format 10.1\r\nSeagull Scientific\r\n", "latin1");
  const iend = Buffer.from("49454e44ae4260820001", "hex");
  return Buffer.concat([header, iend, compressed]);
}

test("inspectBtwTemplateBytes detects named fields, model pattern, barcode and rejects non-btw bytes", async () => {
  const priceBtw = buildFakeBtw(["barcode", "6901234567890", "size_text", "175/92A", "颜色：灰蓝色", "版型：标准"]);
  const inspected = await inspectBtwTemplateBytes(priceBtw, "PRICE_TAG");
  assert.equal(inspected.zlibOk, true);
  assert.equal(inspected.hasNamedBarcode, true);
  assert.equal(inspected.hasNamedSize, true);
  assert.equal(inspected.hasColorLine, true);
  assert.equal(inspected.hasFitLine, true);
  assert.equal(inspected.hasModelPattern, true);
  assert.equal(inspected.hasBarcodeValue, true);
  assert.equal(inspected.warning, null);

  const careBtw = buildFakeBtw(["型号：180/96A", "颜色：黑色"]);
  const inspectedCare = await inspectBtwTemplateBytes(careBtw, "CARE_LABEL");
  assert.equal(inspectedCare.zlibOk, true);
  assert.equal(inspectedCare.hasModelPattern, true);
  assert.equal(inspectedCare.warning, null);

  const invalid = await inspectBtwTemplateBytes(Buffer.from("not a btw file"), "PRICE_TAG");
  assert.equal(invalid.zlibOk, false);
  assert.match(invalid.warning ?? "", /不是有效/);

  // Zip-bomb guard: > 32 MB inflated payload is rejected safely with clear warning
  const bombCompressed = deflateSync(Buffer.alloc(34 * 1024 * 1024, 0));
  const bombBtw = Buffer.concat([
    Buffer.from("Bar Tender Format 10.1\r\nSeagull Scientific\r\n", "latin1"),
    Buffer.from("49454e44ae4260820001", "hex"),
    bombCompressed,
  ]);
  const bombInspected = await inspectBtwTemplateBytes(bombBtw, "PRICE_TAG");
  assert.equal(bombInspected.zlibOk, false);
  assert.equal(bombInspected.warning, "标签模板解压体积异常，请确认 .btw 文件未损坏");
});

test("inferGarmentScopeFromCategory distinguishes bottoms and tops", () => {
  assert.equal(inferGarmentScopeFromCategory("休闲裤"), "BOTTOM");
  assert.equal(inferGarmentScopeFromCategory("牛仔裤"), "BOTTOM");
  assert.equal(inferGarmentScopeFromCategory("西裤"), "BOTTOM");
  assert.equal(inferGarmentScopeFromCategory("牛仔夹克"), "TOP");
  assert.equal(inferGarmentScopeFromCategory("休闲西服"), "TOP");
  assert.equal(inferGarmentScopeFromCategory("针织衫"), "TOP");
});

test("label printing HTTP routes handle upload, download, query and print batch resolution", async () => {
  const sampleBytes = buildFakeBtw(["barcode", "6901234567890", "size_text", "175/92A"]);
  const sha = computeSha256Hex(sampleBytes);
  const productId = "11111111-1111-4111-8111-111111111111";
  const skuId = "22222222-2222-4222-8222-222222222222";
  const meta = {
    id: "33333333-3333-4333-8333-333333333333",
    productId,
    labelKind: "PRICE_TAG" as const,
    fileName: "501XF5395351.btw",
    careWidth: null,
    sha256: sha,
    byteSize: sampleBytes.length,
    version: 1,
    detectedFields: await inspectBtwTemplateBytes(sampleBytes, "PRICE_TAG"),
    updatedByName: "林小燕",
    updatedAt: "2026-12-08T00:00:00.000Z",
  };

  let uploadedBytes: Buffer | null = null;
  const store: LabelPrintingStorePort = {
    async searchProducts() {
      return { total: 1, items: [{ productId, productCode: "501XF5395351", productName: "休闲西服", categoryName: "西服", retailPrice: "1280.00", template: meta }] };
    },
    async readProductWorkspace() {
      throw new Error("not used");
    },
    async listTemplates() {
      return { total: 1, page: 1, pageSize: 50, items: [{ productId, productCode: "501XF5395351", productName: "休闲西服", categoryName: "西服", template: meta }] };
    },
    async uploadTemplate(_actor, input) {
      uploadedBytes = input.bytes;
      return meta;
    },
    async downloadTemplate() {
      return { fileName: meta.fileName, sha256: sha, byteSize: sampleBytes.length, bytes: sampleBytes };
    },
    async deleteTemplate() {},
    async readDefaultSizeMappings() {
      return { groups: [] };
    },
    async saveDefaultSizeMappings() {},
    async saveProductSizeOverrides() {},
    async resetProductSizeOverrides() {},
    async resolvePrintBatch(_actor, input) {
      return {
        labelKind: input.labelKind,
        readyItems: [{
          skuId,
          productId,
          productCode: "501XF5395351",
          productName: "休闲西服",
          colorName: "灰蓝色",
          fitName: "标准",
          sizeId: "44444444-4444-4444-8444-444444444444",
          sizeName: "48",
          offlineModel: "175/92A",
          offlineSpec: "48",
          mainBarcode: "6901234567890",
          quantity: input.items[0]!.quantity,
          template: meta,
        }],
        missingTemplates: [],
        missingBarcodes: [],
      };
    },
  };

  const app = Fastify();
  app.register(createLabelPrintingHttpPlugin({
    authenticate: async () => ({ accountId: entityId("account", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"), hallId: null, role: "ADMIN" }),
    store,
  }));
  await app.ready();

  const uploadRes = await app.inject({
    method: "POST",
    url: `/labels/templates/${productId}/PRICE_TAG/upload`,
    headers: {
      "content-type": "application/octet-stream",
      "x-label-filename": encodeURIComponent("501XF5395351.btw"),
    },
    payload: sampleBytes,
  });
  assert.equal(uploadRes.statusCode, 200);
  assert.deepEqual(uploadedBytes, sampleBytes);

  const dlRes = await app.inject({
    method: "GET",
    url: `/labels/templates/${productId}/PRICE_TAG/file`,
  });
  assert.equal(dlRes.statusCode, 200);
  assert.equal(dlRes.headers["x-label-sha256"], sha);
  assert.deepEqual(dlRes.rawPayload, sampleBytes);

  const batchRes = await app.inject({
    method: "POST",
    url: "/labels/print-batch/resolve",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({ labelKind: "PRICE_TAG", items: [{ skuId, quantity: 3 }] }),
  });
  assert.equal(batchRes.statusCode, 200);
  const batchBody = batchRes.json() as { readyItems: { quantity: number; mainBarcode: string }[] };
  assert.equal(batchBody.readyItems.length, 1);
  assert.equal(batchBody.readyItems[0]!.quantity, 3);
  assert.equal(batchBody.readyItems[0]!.mainBarcode, "6901234567890");

  await app.close();
});

test("regression guards: label store SQL schema columns, atomic upsert, /api base and model regex", async () => {
  const { readFileSync } = await import("node:fs");
  const storeSrc = readFileSync(new URL("../../../adapters/postgres/src/label-printing-store.ts", import.meta.url), "utf8");
  assert.doesNotMatch(storeSrc, /INSERT INTO naijue_erp\.label_template[^;]*created_at/, "label_template has no created_at column");
  assert.match(storeSrc, /ON CONFLICT \(size_group_id, COALESCE\(fit_id, '00000000-0000-0000-0000-000000000000'::uuid\), garment_scope, size_id\) DO UPDATE/);

  const apiSrc = readFileSync(new URL("../../web/src/labels/api.ts", import.meta.url), "utf8");
  assert.match(apiSrc, /let defaultLabelApiBase = '\/api'/);

  // Verify model regex replaces full "170/92A(L)" without leaving trailing "(L)"
  const replaced = "号型：170/92A(L)".replace(/\b\d{3}\/\d{2,3}[A-Z](?:\s*\([^)]*\))?/, "175/96A(XL)");
  assert.equal(replaced, "号型：175/96A(XL)");
});

test("label printing HTTP: rejects SALESPERSON and FINANCE with 403 while allowing ADMIN and WAREHOUSE", async () => {
  const store: LabelPrintingStorePort = {
    async searchProducts() { return { items: [], total: 0, page: 1, pageSize: 20 }; },
    async readProductWorkspace() { throw new Error("not used"); },
    async listTemplates() { return { items: [], total: 0, page: 1, pageSize: 50, careWidths: [] }; },
    async uploadTemplate() { throw new Error("not used"); },
    async downloadTemplate() { throw new Error("not used"); },
    async deleteTemplate() {},
    async readDefaultSizeMappings() { return { groups: [] }; },
    async saveDefaultSizeMappings() {},
    async saveProductSizeOverrides() {},
    async resetProductSizeOverrides() {},
    async resolvePrintBatch() { return { labelKind: "PRICE_TAG", readyItems: [], missingTemplates: [], missingBarcodes: [], missingModels: [] }; },
  };
  for (const [role, expectedStatus] of [["SALESPERSON", 403], ["FINANCE", 403], ["WAREHOUSE", 200], ["ADMIN", 200]] as const) {
    const app = Fastify();
    await app.register(createLabelPrintingHttpPlugin({
      authenticate: async () => ({
        accountId: "00000000-0000-4000-8000-000000000001" as never,
        hallId: role === "SALESPERSON" ? ("00000000-0000-4000-8000-000000000010" as never) : null,
        role,
      }),
      store,
    }));
    const res = await app.inject({
      method: "POST",
      url: "/labels/products/search",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ search: "", labelKind: "PRICE_TAG", page: 1, pageSize: 20 }),
    });
    assert.equal(res.statusCode, expectedStatus, `role ${role} should receive ${expectedStatus}`);
    await app.close();
  }
});
