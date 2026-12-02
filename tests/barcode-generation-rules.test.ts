import test from "node:test";
import assert from "node:assert/strict";
import { BARCODE_SCHEMES as S, generateSkuBarcode } from "../packages/application/src/barcode-generation.ts";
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
