import test from "node:test";
import assert from "node:assert/strict";
import { BARCODE_SCHEMES as S, generateSkuBarcode, inferSiblingMainBarcode } from "../packages/application/src/barcode-generation.ts";
test("2026 uses literal numeric fit and original codes including leading zeros", () => { for (const fit of ["3", "5", "6", "7", "8", "9", "05"])
    assert.equal(generateSkuBarcode({ schemeId: S.y2026, productSegment: "5395661", fitCode: fit, colorCode: "504", sizeCode: "207" }), `5${fit}5395661504207`); for (const fit of ["A", "Y", "5版", null])
    assert.throws(() => generateSkuBarcode({ schemeId: S.y2026, productSegment: "5395661", fitCode: fit, colorCode: "504", sizeCode: "207" }), { code: "PRODUCT_BARCODE_FIT_CODE_REQUIRED" }); });
test("five other scheme identities concatenate original variable-length codes without fit", () => { for (const [id, prefix] of [[S.y2018, "8"], [S.y2020, "0"], [S.y2021, "6"], [S.y2021fit, "2"], [S.y2023, "9"]] as const)
    assert.equal(generateSkuBarcode({ schemeId: id, productSegment: "00ABC12", fitCode: "A", colorCode: "0004", sizeCode: "006" }), `${prefix}00ABC120004006`); });
test("whole barcode retains original text and respects explicit scannable upper bound", () => { const base = { schemeId: S.y2018, fitCode: null, colorCode: "0", sizeCode: "06" }; for (const length of [511, 512]) {
    const source = "0".repeat(length - 4);
    assert.equal(generateSkuBarcode({ ...base, productSegment: source }), `8${source}006`);
} assert.throws(() => generateSkuBarcode({ ...base, productSegment: "0".repeat(509) }), { code: "PRODUCT_BARCODE_TOO_LONG" }); for (const source of ["abc\n123", "abc\x7f123"])
    assert.throws(() => generateSkuBarcode({ ...base, productSegment: source }), { code: "PRODUCT_BARCODE_ITEM_CODE_REQUIRED" }); });
test("inferSiblingMainBarcode infers historical missing sizes strictly without collisions or ambiguity", () => {
  // 2021 scheme: 316MS5533951 墨绿色 (multiple siblings) & 上青色 (1 sibling matching 13-digit scheme length)
  assert.equal(inferSiblingMainBarcode({
    targetSizeCode: "205", expectedCodeLength: 13,
    siblings: [{ barcode: "6553395130402", sizeCode: "202" }, { barcode: "6553395130403", sizeCode: "203" }, { barcode: "6553395130406", sizeCode: "206" }],
  }), "6553395130405");
  assert.equal(inferSiblingMainBarcode({
    targetSizeCode: "201", expectedCodeLength: 13,
    siblings: [{ barcode: "6553395151502", sizeCode: "202" }],
  }), "6553395151501");
  // Reject 1-sibling length mismatch or unknown scheme length
  assert.equal(inferSiblingMainBarcode({
    targetSizeCode: "201", expectedCodeLength: 13,
    siblings: [{ barcode: "65533951515029", sizeCode: "202" }],
  }), null);
  assert.equal(inferSiblingMainBarcode({
    targetSizeCode: "201", expectedCodeLength: null,
    siblings: [{ barcode: "6553395151502", sizeCode: "202" }],
  }), null);
  // Reject 无尺码 (900), duplicate last-2 group, inconsistent prefixes, and 2-vs-3 digit ambiguity
  assert.equal(inferSiblingMainBarcode({ targetSizeCode: "900", expectedCodeLength: 13, siblings: [{ barcode: "6553395151502", sizeCode: "202" }] }), null);
  assert.equal(inferSiblingMainBarcode({ targetSizeCode: "205", expectedCodeLength: 13, groupHasDuplicateLast2: true, siblings: [{ barcode: "6553395130402", sizeCode: "202" }] }), null);
  assert.equal(inferSiblingMainBarcode({
    targetSizeCode: "205", expectedCodeLength: 13,
    siblings: [{ barcode: "6553395130402", sizeCode: "202" }, { barcode: "6553395199903", sizeCode: "203" }],
  }), null);
  // 2-vs-3 digit ambiguity: sibling ends with full '202', target starts with '3' ('305') -> prefix differs between 2-digit & 3-digit
  assert.equal(inferSiblingMainBarcode({
    targetSizeCode: "305", expectedCodeLength: 14,
    siblings: [{ barcode: "91234567504202", sizeCode: "202" }, { barcode: "91234567504203", sizeCode: "203" }],
  }), null);
  // Same leading digit ('205') matches both 2-digit and 3-digit identically -> safe
  assert.equal(inferSiblingMainBarcode({
    targetSizeCode: "205", expectedCodeLength: 14,
    siblings: [{ barcode: "91234567504202", sizeCode: "202" }, { barcode: "91234567504203", sizeCode: "203" }],
  }), "91234567504205");
});
