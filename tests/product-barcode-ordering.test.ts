import test from "node:test";
import assert from "node:assert/strict";
import { compareBarcodeSpec } from "../apps/web/src/products/barcode-spec-order.ts";

test("compareBarcodeSpec orders by color, fit (A before B), then size group order with 无尺码 last", () => {
  const names = new Map([
    ["c-navy", "深藏青"],
    ["c-grey", "灰色"],
    ["f-a", "A版"],
    ["f-b", "B版"],
    ["s-160", "160/XS"],
    ["s-165", "165/S"],
    ["s-185", "185/2XL"],
    ["s-205", "205/6XL"],
    ["s-none", "无尺码"],
  ]);
  const sizeRank = new Map([
    ["s-160", 0],
    ["s-165", 1],
    ["s-185", 2],
    ["s-205", 3],
    ["s-none", 4],
  ]);
  const unsorted = [
    { id: "1", colorId: "c-navy", fitId: "f-b", sizeId: "s-none" },
    { id: "2", colorId: "c-grey", fitId: "f-b", sizeId: "s-165" },
    { id: "3", colorId: "c-grey", fitId: "f-a", sizeId: "s-205" },
    { id: "4", colorId: "c-grey", fitId: "f-a", sizeId: "s-160" },
    { id: "5", colorId: "c-navy", fitId: "f-a", sizeId: "s-185" },
    { id: "6", colorId: "c-grey", fitId: "f-a", sizeId: "s-none" },
  ];
  const sorted = [...unsorted].sort((a, b) => compareBarcodeSpec(a, b, names, sizeRank));
  assert.deepEqual(sorted.map(x => x.id), ["4", "3", "6", "2", "5", "1"]);

  // Also works cleanly without sizeRank (fallback natural order, 无尺码 last).
  const fallback = [...unsorted].sort((a, b) => compareBarcodeSpec(a, b, names, new Map()));
  assert.deepEqual(fallback.map(x => x.id), ["4", "3", "6", "2", "5", "1"]);
});
