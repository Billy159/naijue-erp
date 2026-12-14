/** Compute how many selected product tags fit inside the multi-select input before folding into +N. */
export function computeProductTagCount(
  codes: readonly string[],
  containerWidth: number,
  totalCount = codes.length,
): number {
  if (codes.length <= 1) return codes.length;
  const available = Math.max(0, containerWidth - 64);
  const gap = 4;
  const effectiveTotal = Math.max(codes.length, totalCount);
  let used = 0;
  let count = 0;
  for (let i = 0; i < codes.length; i++) {
    let charPx = 0;
    for (const ch of codes[i]!) charPx += ch.charCodeAt(0) > 127 ? 12 : 7.4;
    const tagW = Math.max(44, Math.ceil(charPx) + 29);
    const remaining = effectiveTotal - (i + 1);
    const moreW = remaining > 0 ? (remaining >= 10 ? 32 : 24) + gap : 0;
    const step = (count > 0 ? gap : 0) + tagW;
    if (count > 0 && used + step + moreW > available) break;
    used += step;
    count++;
  }
  return Math.max(1, count);
}
