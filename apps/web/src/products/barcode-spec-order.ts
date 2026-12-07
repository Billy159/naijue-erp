const FIT_ORDER: Readonly<Record<string, number>> = {
  "A版": 0, "B版": 1, "C版": 2, "D版": 3, "E版": 4, "Y版": 5,
};

export function compareZhText(a: string, b: string): number {
  return a.localeCompare(b, "zh-Hans-CN", { numeric: true });
}

export function fitDisplayRank(label: string): number {
  return Object.hasOwn(FIT_ORDER, label) ? FIT_ORDER[label]! : 99;
}

export function compareBarcodeSpec(
  a: { readonly colorId: string; readonly fitId: string; readonly sizeId: string; readonly id?: string | null; readonly skuCode?: string },
  b: { readonly colorId: string; readonly fitId: string; readonly sizeId: string; readonly id?: string | null; readonly skuCode?: string },
  names: ReadonlyMap<string, string>,
  sizeRank: ReadonlyMap<string, number>,
): number {
  const ca = names.get(a.colorId) ?? a.colorId;
  const cb = names.get(b.colorId) ?? b.colorId;
  if (ca !== cb) {
    const d = compareZhText(ca, cb);
    if (d !== 0) return d;
  }
  if (a.colorId !== b.colorId) return a.colorId < b.colorId ? -1 : 1;

  const fa = names.get(a.fitId) ?? a.fitId;
  const fb = names.get(b.fitId) ?? b.fitId;
  const fra = fitDisplayRank(fa);
  const frb = fitDisplayRank(fb);
  if (fra !== frb) return fra - frb;
  if (fa !== fb) {
    const d = compareZhText(fa, fb);
    if (d !== 0) return d;
  }
  if (a.fitId !== b.fitId) return a.fitId < b.fitId ? -1 : 1;

  const sra = sizeRank.get(a.sizeId);
  const srb = sizeRank.get(b.sizeId);
  if (sra !== undefined && srb !== undefined && sra !== srb) return sra - srb;
  const sa = names.get(a.sizeId) ?? a.sizeId;
  const sb = names.get(b.sizeId) ?? b.sizeId;
  const aNo = sa === "无尺码";
  const bNo = sb === "无尺码";
  if (aNo !== bNo) return aNo ? 1 : -1;
  if (sa !== sb) {
    const d = compareZhText(sa, sb);
    if (d !== 0) return d;
  }
  if (a.sizeId !== b.sizeId) return a.sizeId < b.sizeId ? -1 : 1;

  const ka = a.id ?? a.skuCode ?? "";
  const kb = b.id ?? b.skuCode ?? "";
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}
