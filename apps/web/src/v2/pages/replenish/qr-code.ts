// Zero-dependency offline ISO-18004 QR Code encoder (Byte mode, ECC-M, Versions 1..10).
interface QrSpec { readonly v: number; readonly tot: number; readonly ec: number; readonly blks: readonly (readonly [number, number])[]; readonly align: readonly number[] }
const SPECS: readonly QrSpec[] = [
  { v: 1, tot: 26, ec: 10, blks: [[1, 16]], align: [] }, { v: 2, tot: 44, ec: 16, blks: [[1, 28]], align: [6, 18] },
  { v: 3, tot: 70, ec: 26, blks: [[1, 44]], align: [6, 22] }, { v: 4, tot: 100, ec: 18, blks: [[2, 32]], align: [6, 26] },
  { v: 5, tot: 134, ec: 24, blks: [[2, 43]], align: [6, 30] }, { v: 6, tot: 172, ec: 16, blks: [[4, 27]], align: [6, 34] },
  { v: 7, tot: 196, ec: 18, blks: [[4, 31]], align: [6, 22, 38] }, { v: 8, tot: 242, ec: 22, blks: [[2, 38], [2, 39]], align: [6, 24, 42] },
  { v: 9, tot: 292, ec: 22, blks: [[3, 36], [2, 37]], align: [6, 26, 46] }, { v: 10, tot: 346, ec: 26, blks: [[4, 43], [1, 44]], align: [6, 28, 50] },
];
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
const mul = (a: number, b: number) => (a && b ? EXP[LOG[a]! + LOG[b]!]! : 0);
function rsCompute(data: Uint8Array, ec: number): Uint8Array {
  let gen = new Uint8Array([1]);
  for (let i = 0; i < ec; i++) {
    const next = new Uint8Array(gen.length + 1), root = EXP[i]!;
    for (let j = 0; j < gen.length; j++) { next[j] = (next[j] ?? 0) ^ gen[j]!; next[j + 1] = (next[j + 1] ?? 0) ^ mul(gen[j]!, root); }
    gen = next;
  }
  const rem = new Uint8Array(ec);
  for (let i = 0; i < data.length; i++) {
    const f = data[i]! ^ rem[0]!;
    for (let j = 0; j < ec - 1; j++) rem[j] = rem[j + 1]!;
    rem[ec - 1] = 0;
    if (f) for (let j = 0; j < ec; j++) rem[j] = rem[j]! ^ mul(gen[j + 1]!, f);
  }
  return rem;
}
function buildCodewords(bytes: Uint8Array, spec: QrSpec): Uint8Array {
  const totalData = spec.blks.reduce((s, [c, d]) => s + c * d, 0), bits: number[] = [];
  const push = (v: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
  push(4, 4); push(bytes.length, spec.v <= 9 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  for (let i = 0, t = Math.min(4, totalData * 8 - bits.length); i < t; i++) bits.push(0);
  while (bits.length % 8) bits.push(0);
  const data = new Uint8Array(totalData); let idx = 0;
  for (let i = 0; i < bits.length; i += 8) { let v = 0; for (let b = 0; b < 8; b++) v = (v << 1) | bits[i + b]!; data[idx++] = v; }
  for (let p = 0; idx < totalData; p++) data[idx++] = p & 1 ? 0x11 : 0xec;
  const dBlks: Uint8Array[] = [], eBlks: Uint8Array[] = [];
  for (let off = 0, bi = 0; bi < spec.blks.length; bi++) {
    const [cnt, dc] = spec.blks[bi]!;
    for (let i = 0; i < cnt; i++) { const sl = data.slice(off, off + dc); off += dc; dBlks.push(sl); eBlks.push(rsCompute(sl, spec.ec)); }
  }
  const out = new Uint8Array(spec.tot); let oi = 0;
  for (let i = 0, mx = Math.max(...dBlks.map(b => b.length)); i < mx; i++) for (const b of dBlks) if (i < b.length) out[oi++] = b[i]!;
  for (let i = 0; i < spec.ec; i++) for (const b of eBlks) out[oi++] = b[i]!;
  return out;
}
const fmtBits = (m: number) => { let r = m << 10; for (let i = 14; i >= 10; i--) if ((r >>> i) & 1) r ^= 0x537 << (i - 10); return ((m << 10) | r) ^ 0x5412; };
const verBits = (v: number) => { let r = v << 12; for (let i = 17; i >= 12; i--) if ((r >>> i) & 1) r ^= 0x1f25 << (i - 12); return (v << 12) | r; };
const maskOn = (m: number, r: number, c: number) => [((r + c) % 2) === 0, r % 2 === 0, c % 3 === 0, (r + c) % 3 === 0, ((r >> 1) + Math.floor(c / 3)) % 2 === 0, ((r * c) % 2) + ((r * c) % 3) === 0, (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (((r + c) % 2) + ((r * c) % 3)) % 2 === 0][m]!;

export interface QrMatrix { readonly version: number; readonly size: number; readonly modules: Uint8Array }
export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = SPECS.find(s => Math.ceil(((s.v <= 9 ? 12 : 20) + bytes.length * 8) / 8) <= s.blks.reduce((a, [c, d]) => a + c * d, 0));
  if (!spec) throw new RangeError('二维码内容过长');
  const size = spec.v * 4 + 17, cw = buildCodewords(bytes, spec), isFunc = new Uint8Array(size * size), base = new Uint8Array(size * size);
  const setF = (r: number, c: number, d: boolean) => { if (r >= 0 && c >= 0 && r < size && c < size) { isFunc[r * size + c] = 1; base[r * size + c] = d ? 1 : 0; } };
  for (const [tr, tc] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
    for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
      const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      setF(tr + dr, tc + dc, inside && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)));
    }
  }
  for (const r of spec.align) for (const c of spec.align) if (!((r <= 8 && c <= 8) || (r <= 8 && c >= size - 8) || (r >= size - 8 && c <= 8))) for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) setF(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
  for (let i = 8; i < size - 8; i++) { if (!isFunc[6 * size + i]) setF(6, i, i % 2 === 0); if (!isFunc[i * size + 6]) setF(i, 6, i % 2 === 0); }
  for (let i = 0; i <= 8; i++) { if (!isFunc[8 * size + i]) setF(8, i, false); if (!isFunc[i * size + 8]) setF(i, 8, false); }
  for (let i = size - 8; i < size; i++) { setF(8, i, false); setF(i, 8, false); }
  setF(size - 8, 8, true);
  if (spec.v >= 7) { const vb = verBits(spec.v); for (let i = 0; i < 18; i++) { const d = Boolean((vb >>> i) & 1), a = Math.floor(i / 3), b = size - 11 + (i % 3); setF(a, b, d); setF(b, a, d); } }
  for (let bi = 0, up = true, right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx; if (isFunc[r * size + c]) continue;
        base[r * size + c] = bi < cw.length * 8 && ((cw[bi >>> 3]! >>> (7 - (bi & 7))) & 1) ? 1 : 0; bi++;
      }
    }
    up = !up;
  }
  let best = new Uint8Array(size * size), bestScore = Number.POSITIVE_INFINITY;
  for (let m = 0; m < 8; m++) {
    const cand = new Uint8Array(base);
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (!isFunc[r * size + c] && maskOn(m, r, c)) cand[r * size + c] = (cand[r * size + c] ?? 0) ^ 1;
    const f = fmtBits(m);
    for (let i = 0; i <= 5; i++) cand[8 * size + i] = (f >>> (14 - i)) & 1;
    cand[8 * size + 7] = (f >>> 8) & 1; cand[8 * size + 8] = (f >>> 7) & 1; cand[7 * size + 8] = (f >>> 6) & 1;
    for (let i = 9; i < 15; i++) cand[(14 - i) * size + 8] = (f >>> (14 - i)) & 1;
    for (let i = 0; i < 8; i++) cand[8 * size + (size - 1 - i)] = (f >>> i) & 1;
    for (let i = 8; i < 15; i++) cand[(size - 15 + i) * size + 8] = (f >>> i) & 1;
    cand[(size - 8) * size + 8] = 1;
    let p = 0, dark = 0;
    for (let r = 0; r < size; r++) for (let c = 0, rc = -1, rl = 0; c < size; c++) { const v = cand[r * size + c]!; dark += v; if (v === rc) { rl++; if (rl === 5) p += 3; else if (rl > 5) p++; } else { rc = v; rl = 1; } if (r + 1 < size && c + 1 < size && v === cand[r * size + c + 1] && v === cand[(r + 1) * size + c] && v === cand[(r + 1) * size + c + 1]) p += 3; }
    for (let c = 0; c < size; c++) for (let r = 0, rc = -1, rl = 0; r < size; r++) { const v = cand[r * size + c]!; if (v === rc) { rl++; if (rl === 5) p += 3; else if (rl > 5) p++; } else { rc = v; rl = 1; } }
    p += Math.floor(Math.abs((dark * 100) / cand.length - 50) / 5) * 10;
    if (p < bestScore) { bestScore = p; best = cand; }
  }
  return { version: spec.v, size, modules: best };
}
export function buildQrSvgMarkup(text: string, qz = 3): string {
  const qr = encodeQrMatrix(text), tot = qr.size + qz * 2, parts: string[] = [];
  for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) if (qr.modules[r * qr.size + c]) parts.push(`M${c + qz},${r + qz}h1v1h-1z`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${tot} ${tot}" shape-rendering="crispEdges"><rect width="${tot}" height="${tot}" fill="#ffffff"/><path d="${parts.join('')}" fill="#1d2129"/></svg>`;
}
export function downloadQrPng(text: string, filename: string, px = 512): void {
  const qr = encodeQrMatrix(text), qz = 4, tot = qr.size + qz * 2, sc = Math.max(4, Math.floor(px / tot)), dim = tot * sc;
  const cv = document.createElement('canvas'); cv.width = dim; cv.height = dim; const ctx = cv.getContext('2d'); if (!ctx) return;
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, dim, dim); ctx.fillStyle = '#1d2129';
  for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) if (qr.modules[r * qr.size + c]) ctx.fillRect((c + qz) * sc, (r + qz) * sc, sc, sc);
  const a = document.createElement('a'); a.href = cv.toDataURL('image/png'); a.download = filename; document.body.appendChild(a); a.click(); a.remove();
}
