import { requireDomain } from "../../domain/src/errors.ts";

export const BARCODE_SCHEMES = Object.freeze({
  y2018: "c0b009e7-6f61-447a-b87e-ceea62711ec9",
  y2020: "82656465-2758-4be8-a965-412a971e9c4b",
  y2021: "bc7ff32c-1025-4c30-8950-0b33a492c538",
  y2021fit: "48c4fe44-7521-44c1-a0e3-c547a1691028",
  y2023: "9c584ada-9d42-4159-9e51-208577657021",
  y2026: "0e70e45e-1a51-4d44-afe8-0002cf3fb7ef",
});
const prefixes: Readonly<Record<string, string>> = Object.freeze({
  [BARCODE_SCHEMES.y2018]: "8", [BARCODE_SCHEMES.y2020]: "0",
  [BARCODE_SCHEMES.y2021]: "6", [BARCODE_SCHEMES.y2021fit]: "2",
  [BARCODE_SCHEMES.y2023]: "9", [BARCODE_SCHEMES.y2026]: "5",
});
export function generateSkuBarcode(input: {
  readonly schemeId: string; readonly productSegment: string | null; readonly fitCode: string | null;
  readonly colorCode: string | null; readonly sizeCode: string | null;
}): string {
  const prefix = Object.hasOwn(prefixes, input.schemeId) ? prefixes[input.schemeId] : undefined;
  requireDomain(prefix, "PRODUCT_BARCODE_SCHEME_NOT_READY", "未知条码方案不能生成");
  const valid = (x: string | null): x is string => typeof x === "string" && x.length > 0 && x.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(x);
  requireDomain(valid(input.productSegment), "PRODUCT_BARCODE_ITEM_CODE_REQUIRED", "缺少有效默认条码");
  requireDomain(valid(input.colorCode), "PRODUCT_BARCODE_COLOR_CODE_REQUIRED", "缺少有效颜色编码");
  requireDomain(valid(input.sizeCode), "PRODUCT_BARCODE_SIZE_CODE_REQUIRED", "缺少有效尺码编码");
  const fit = input.schemeId === BARCODE_SCHEMES.y2026 ? input.fitCode : "";
  requireDomain(input.schemeId !== BARCODE_SCHEMES.y2026 || typeof fit === "string" && /^[0-9]+$/.test(fit), "PRODUCT_BARCODE_FIT_CODE_REQUIRED", "缺少数字版型编码");
  const raw = `${prefix}${fit}${input.productSegment}${input.colorCode}${input.sizeCode}`;
  requireDomain(raw.length <= 512, "PRODUCT_BARCODE_TOO_LONG", "条码超过系统可扫码长度，未生成");
  return raw;
}
/** Infer a missing MAIN barcode from unambiguous same-(color, fit) sibling MAIN barcodes. */
export function inferSiblingMainBarcode(input: {
  readonly targetSizeCode: string | null;
  readonly siblings: readonly { readonly barcode: string; readonly sizeCode: string | null }[];
  readonly expectedCodeLength: number | null;
  readonly groupHasDuplicateLast2?: boolean;
}): string | null {
  const tc = input.targetSizeCode?.trim() ?? "";
  if (tc.length < 2 || tc === "900" || input.groupHasDuplicateLast2 || input.siblings.length === 0) return null;
  const len = input.siblings[0]!.barcode.length;
  if (len <= 2 || len > 512) return null;
  if (input.siblings.length === 1 && (input.expectedCodeLength === null || len !== input.expectedCodeLength)) return null;
  let pref2: string | null = null, allMatch3 = true, pref3: string | null = null;
  for (const s of input.siblings) {
    const sc = s.sizeCode?.trim() ?? "";
    if (s.barcode.length !== len || sc.length < 2 || sc === "900" || !s.barcode.endsWith(sc.slice(-2))) return null;
    const p2 = s.barcode.slice(0, -2);
    if (pref2 === null) pref2 = p2; else if (pref2 !== p2) return null;
    if (sc.length === 3 && len > 3 && s.barcode.endsWith(sc)) {
      const p3 = s.barcode.slice(0, -3);
      if (pref3 === null) pref3 = p3; else if (pref3 !== p3) allMatch3 = false;
    } else { allMatch3 = false; }
  }
  if (pref2 === null) return null;
  const candidate = `${pref2}${tc.slice(-2)}`;
  if (allMatch3 && pref3 !== null && `${pref3}${tc}` !== candidate) return null;
  return candidate.length <= 512 ? candidate : null;
}
