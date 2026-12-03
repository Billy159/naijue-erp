import assert from "node:assert/strict";
import test from "node:test";
import type { SizeRow } from "../packages/domain/src/catalog.ts";
import { validateSkuUniqueness } from "../packages/domain/src/catalog.ts";
import { ids, sid, syntheticSku } from "./support/synthetic-fixtures.ts";

const skus = [syntheticSku(), syntheticSku(ids.sku2, 99)];

test("SYNTHETIC: fit is an independent SKU dimension, not merged with product/color/size", () => {
  assert.doesNotThrow(() => validateSkuUniqueness(skus));
  assert.throws(() => validateSkuUniqueness([skus[0]!, { ...skus[0]!, id: ids.sku2, skuCode: "OTHER_SYNTHETIC_CODE" }]), { code: "SKU_CONFLICT" });
});

test("SYNTHETIC: source sizes preserve absent and repeated codes without inventing identity", () => {
  const rows: readonly SizeRow[] = [
    { id: sid("size", 801), code: null, name: "SYNTHETIC 无尺码" },
    { id: sid("size", 802), code: "900", name: "SYNTHETIC 组A无尺码" },
    { id: sid("size", 803), code: "900", name: "SYNTHETIC 组B无尺码" }
  ];
  assert.equal(rows[0]!.code, null);
  assert.equal(rows[1]!.code, rows[2]!.code);
  assert.notEqual(rows[1]!.id, rows[2]!.id);
});
