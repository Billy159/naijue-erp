import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeBarcodeFromLumaLine, decodeBarcodeFromRgba } from './barcode-decoder.ts';

const C128_PATTERNS = [
  '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
  '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
  '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
  '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
  '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
  '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
  '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
  '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
  '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
  '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
  '114131','311141','411131','211412','211214','211232','2331112',
];

function renderC128Luma(codes: number[], scale = 3): Uint8Array {
  let sum = codes[0]!;
  for (let i = 1; i < codes.length; i++) sum += codes[i]! * i;
  const full = [...codes, sum % 103, 106];
  const pixels: number[] = Array(20 * scale).fill(245);
  for (const c of full) {
    const pat = C128_PATTERNS[c]!;
    for (let i = 0; i < pat.length; i++) {
      const val = i % 2 === 0 ? 18 : 242;
      for (let k = 0; k < Number(pat[i]) * scale; k++) pixels.push(val);
    }
  }
  for (let k = 0; k < 20 * scale; k++) pixels.push(245);
  return Uint8Array.from(pixels);
}

test('barcode-decoder: decodes 16-digit Code 128C hang-tag barcode (normal & upside-down)', () => {
  const digits = '0533300170100107';
  const codes = [105];
  for (let i = 0; i < digits.length; i += 2) codes.push(Number(digits.slice(i, i + 2)));
  const luma = renderC128Luma(codes, 3);
  assert.equal(decodeBarcodeFromLumaLine(luma), digits);
  assert.equal(decodeBarcodeFromLumaLine(Uint8Array.from([...luma].reverse())), digits);
});

test('barcode-decoder: decodes alphanumeric Code 128B from RGBA image', () => {
  const text = '910KZ6379351';
  const codes = [104, ...Array.from(text, ch => ch.charCodeAt(0) - 32)];
  const luma = renderC128Luma(codes, 2);
  const w = luma.length, h = 40;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const v = luma[x]!;
      rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255;
    }
  }
  assert.equal(decodeBarcodeFromRgba(rgba, w, h), text);
});
