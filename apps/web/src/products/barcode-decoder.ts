// Pure-TS 1D barcode decoder (Code 128 A/B/C + EAN-13) for iOS/Android WeChat WKWebView.
const C128 = ['212222','222122','222221','121223','121322','131222','122213','122312','132212','221213','221312','231212','112232','122132','122231','113222','123122','123221','223211','221132','221231','213212','223112','312131','311222','321122','321221','312212','322112','322211','212123','212321','232121','111323','131123','131321','112313','132113','132311','211313','231113','231311','112133','112331','132131','113123','113321','133121','313121','211331','231131','213113','213311','213131','311123','311321','331121','312113','312311','332111','314111','221411','431111','111224','111422','121124','121421','141122','141221','112214','112412','122114','122411','142112','142211','241211','221114','413111','241112','134111','111242','121142','121241','114212','124112','124211','411212','421112','421211','212141','214121','412121','111143','111341','131141','114113','114311','411113','411311','113141','114131','311141','411131','211412','211214','211232','2331112'].map(p => Array.from(p, Number));
const EAN_L = ['3211','2221','2122','1411','1132','1231','1114','1312','1213','3112'].map(p => Array.from(p, Number));
const EAN_G = EAN_L.map(w => [...w].reverse());
const EAN_P = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];

function extractRuns(luma: Uint8Array, th: number): { runs: number[]; firstBlack: boolean } {
  const runs: number[] = []; let cur = luma[0]! < th, count = 1; const firstBlack = cur;
  for (let i = 1; i < luma.length; i++) { const b = luma[i]! < th; if (b === cur) count++; else { runs.push(count); cur = b; count = 1; } }
  runs.push(count); return { runs, firstBlack };
}
function matchC128(runs: readonly number[], off: number): number {
  let sum = 0; for (let i = 0; i < 6; i++) sum += runs[off + i]!;
  if (sum < 6) return -1;
  let best = -1, bestErr = 0.72;
  for (let c = 0; c < 106; c++) {
    const pat = C128[c]!; let err = 0;
    for (let i = 0; i < 6; i++) { const d = Math.abs((runs[off + i]! * 11) / sum - pat[i]!); if (d > 0.65) { err = 99; break; } err += d; }
    if (err < bestErr) { bestErr = err; best = c; }
  }
  return best;
}
function isC128Stop(runs: readonly number[], off: number): boolean {
  if (off + 7 > runs.length) return false;
  let sum = 0; for (let i = 0; i < 7; i++) sum += runs[off + i]!;
  const pat = C128[106]!; let err = 0;
  for (let i = 0; i < 7; i++) { const d = Math.abs((runs[off + i]! * 13) / sum - pat[i]!); if (d > 0.7) return false; err += d; }
  return err < 1.1;
}
function decodeC128Runs(runs: readonly number[], firstBlack: boolean): string | null {
  for (let start = firstBlack ? 0 : 1; start + 19 <= runs.length; start += 2) {
    const sc = matchC128(runs, start); if (sc < 103 || sc > 105) continue;
    const codes: number[] = [sc]; let pos = start + 6, ok = false;
    while (pos + 7 <= runs.length) {
      if (isC128Stop(runs, pos)) { ok = true; break; }
      if (pos + 6 > runs.length) break;
      const c = matchC128(runs, pos); if (c < 0 || c > 102) break;
      codes.push(c); pos += 6; if (codes.length > 64) break;
    }
    if (!ok || codes.length < 3) continue;
    let sum = codes[0]!; for (let i = 1; i < codes.length - 1; i++) sum += codes[i]! * i;
    if (sum % 103 !== codes[codes.length - 1]!) continue;
    let mode: 'A' | 'B' | 'C' = sc === 103 ? 'A' : sc === 104 ? 'B' : 'C', out = '';
    for (let i = 1; i < codes.length - 1; i++) {
      const c = codes[i]!;
      if (c === 99) { mode = 'C'; continue; } if (c === 100) { mode = 'B'; continue; } if (c === 101) { mode = 'A'; continue; }
      if (c >= 96) continue;
      if (mode === 'C') out += c < 10 ? `0${c}` : String(c);
      else if (mode === 'B') out += String.fromCharCode(c + 32);
      else out += c < 64 ? String.fromCharCode(c + 32) : '';
    }
    if (out.length >= 4) return out;
  }
  return null;
}
function matchEan(runs: readonly number[], off: number, table: readonly (readonly number[])[]): number {
  let sum = 0; for (let i = 0; i < 4; i++) sum += runs[off + i]!;
  if (sum < 4) return -1;
  let best = -1, bestErr = 0.65;
  for (let d = 0; d < 10; d++) {
    const pat = table[d]!; let err = 0;
    for (let i = 0; i < 4; i++) { const df = Math.abs((runs[off + i]! * 7) / sum - pat[i]!); if (df > 0.6) { err = 99; break; } err += df; }
    if (err < bestErr) { bestErr = err; best = d; }
  }
  return best;
}
function decodeEan13Runs(runs: readonly number[], firstBlack: boolean): string | null {
  for (let start = firstBlack ? 0 : 1; start + 59 <= runs.length; start += 2) {
    const u = (runs[start]! + runs[start + 1]! + runs[start + 2]!) / 3;
    if (u < 1 || Math.abs(runs[start]! - u) > u * 0.6 || Math.abs(runs[start + 1]! - u) > u * 0.6 || Math.abs(runs[start + 2]! - u) > u * 0.6) continue;
    let parity = '', digits = '', pos = start + 3, valid = true;
    for (let i = 0; i < 6; i++, pos += 4) {
      const dl = matchEan(runs, pos, EAN_L), dg = matchEan(runs, pos, EAN_G);
      if (dl >= 0 && dg < 0) { digits += dl; parity += 'L'; } else if (dg >= 0 && dl < 0) { digits += dg; parity += 'G'; } else { valid = false; break; }
    }
    const first = valid ? EAN_P.indexOf(parity) : -1; if (first < 0) continue;
    pos += 5;
    for (let i = 0; i < 6; i++, pos += 4) { const dr = matchEan(runs, pos, EAN_L); if (dr < 0) { valid = false; break; } digits += dr; }
    if (!valid) continue;
    const full = `${first}${digits}`; let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(full[i]) * (i % 2 === 0 ? 1 : 3);
    if ((10 - (sum % 10)) % 10 === Number(full[12])) return full;
  }
  return null;
}
export function decodeBarcodeFromLumaLine(luma: Uint8Array): string | null {
  if (luma.length < 40) return null;
  let min = 255, max = 0;
  for (let i = 0; i < luma.length; i++) { const v = luma[i]!; if (v < min) min = v; if (v > max) max = v; }
  if (max - min < 28) return null;
  for (const ratio of [0.5, 0.42, 0.58]) {
    const { runs, firstBlack } = extractRuns(luma, min + (max - min) * ratio);
    const hit = decodeC128Runs(runs, firstBlack) ?? decodeEan13Runs(runs, firstBlack);
    if (hit) return hit;
    const rev = [...runs].reverse(), revB = runs.length % 2 === 1 ? firstBlack : !firstBlack;
    const rHit = decodeC128Runs(rev, revB) ?? decodeEan13Runs(rev, revB);
    if (rHit) return rHit;
  }
  return null;
}
export function decodeBarcodeFromRgba(rgba: Uint8ClampedArray, width: number, height: number, dense = false): string | null {
  const steps = dense ? 24 : 9, hLine = new Uint8Array(width);
  for (let s = 1; s <= steps; s++) {
    const rowOff = Math.min(height - 1, Math.floor((height * s) / (steps + 1))) * width * 4;
    for (let x = 0; x < width; x++) { const o = rowOff + x * 4; hLine[x] = (rgba[o]! * 77 + rgba[o + 1]! * 150 + rgba[o + 2]! * 29) >> 8; }
    const hit = decodeBarcodeFromLumaLine(hLine); if (hit) return hit;
  }
  if (dense) {
    const vLine = new Uint8Array(height);
    for (let s = 1; s <= 12; s++) {
      const x = Math.min(width - 1, Math.floor((width * s) / 13));
      for (let y = 0; y < height; y++) { const o = (y * width + x) * 4; vLine[y] = (rgba[o]! * 77 + rgba[o + 1]! * 150 + rgba[o + 2]! * 29) >> 8; }
      const hit = decodeBarcodeFromLumaLine(vLine); if (hit) return hit;
    }
  }
  return null;
}
