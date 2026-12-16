export interface NativeZipEntry { readonly name: string; readonly data: string | Uint8Array }
export interface NativeZipOptions { readonly reserveBytes?: (bytes: number) => void; readonly signal?: AbortSignal }

const UTF8 = new TextEncoder();
const CRC32 = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC32[i] = c >>> 0;
}
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC32[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const checkpoint = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw signal.reason ?? new DOMException('已取消导出。', 'AbortError');
};
const deflateCache = new WeakMap<Function, boolean>();
function supportsDeflateRaw(): boolean {
  const CS = globalThis.CompressionStream;
  if (typeof CS !== 'function') return false;
  const cached = deflateCache.get(CS);
  if (cached !== undefined) return cached;
  try { const p = new CS('deflate-raw'); void p.readable.cancel().catch(() => {}); deflateCache.set(CS, true); return true; }
  catch { deflateCache.set(CS, false); return false; }
}
async function deflateRaw(input: Uint8Array, reserve?: (n: number) => void, signal?: AbortSignal): Promise<Uint8Array> {
  checkpoint(signal);
  const cs = new CompressionStream('deflate-raw'), w = cs.writable.getWriter(), r = cs.readable.getReader(), chunks: Uint8Array[] = [];
  let total = 0, writeErr: unknown;
  const onAbort = () => { void r.cancel().catch(() => {}); void w.abort().catch(() => {}); };
  signal?.addEventListener('abort', onAbort, { once: true });
  const wp = (async () => { try { await w.write(input as Uint8Array<ArrayBuffer>); await w.close(); } catch (e) { writeErr = e; } })();
  try {
    for (;;) { checkpoint(signal); const { done, value } = await r.read(); if (done) break; checkpoint(signal); reserve?.(value.byteLength); chunks.push(value); total += value.byteLength; }
    await wp; checkpoint(signal); if (writeErr !== undefined) throw writeErr;
  } catch (e) {
    try { await r.cancel(); } catch {} try { await w.abort(); } catch {} await wp; checkpoint(signal); throw e;
  } finally { signal?.removeEventListener('abort', onAbort); }
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(total); let off = 0;
  for (const ch of chunks) { out.set(ch, off); off += ch.byteLength; }
  return out;
}

export async function buildNativeZip(entries: readonly NativeZipEntry[], opts?: NativeZipOptions): Promise<Uint8Array<ArrayBuffer>> {
  const reserve = opts?.reserveBytes, signal = opts?.signal, useDeflate = supportsDeflateRaw(), method = useDeflate ? 8 : 0;
  const enc: { n: Uint8Array; crc: number; u: number; c: Uint8Array; off: number }[] = [];
  let local = 0, central = 0;
  for (const e of entries) {
    checkpoint(signal);
    const n = UTF8.encode(e.name), raw = typeof e.data === 'string' ? UTF8.encode(e.data) : e.data;
    const c = useDeflate ? await deflateRaw(raw, reserve, signal) : (checkpoint(signal), reserve?.(raw.byteLength), raw);
    const hl = 30 + n.byteLength, cl = 46 + n.byteLength;
    reserve?.(hl + cl); enc.push({ n, crc: crc32(raw), u: raw.byteLength, c, off: local }); local += hl + c.byteLength; central += cl;
  }
  reserve?.(22); checkpoint(signal);
  const out = new Uint8Array(new ArrayBuffer(local + central + 22)), v = new DataView(out.buffer); let p = 0;
  for (const e of enc) { v.setUint32(p, 0x04034b50, true); v.setUint16(p + 4, 20, true); v.setUint16(p + 6, 0x0800, true); v.setUint16(p + 8, method, true); v.setUint16(p + 12, 0x0021, true); v.setUint32(p + 14, e.crc, true); v.setUint32(p + 18, e.c.byteLength, true); v.setUint32(p + 22, e.u, true); v.setUint16(p + 26, e.n.byteLength, true); p += 30; out.set(e.n, p); p += e.n.byteLength; out.set(e.c, p); p += e.c.byteLength; }
  for (const e of enc) { v.setUint32(p, 0x02014b50, true); v.setUint16(p + 4, 20, true); v.setUint16(p + 6, 20, true); v.setUint16(p + 8, 0x0800, true); v.setUint16(p + 10, method, true); v.setUint16(p + 14, 0x0021, true); v.setUint32(p + 16, e.crc, true); v.setUint32(p + 20, e.c.byteLength, true); v.setUint32(p + 24, e.u, true); v.setUint16(p + 28, e.n.byteLength, true); v.setUint32(p + 42, e.off, true); p += 46; out.set(e.n, p); p += e.n.byteLength; }
  v.setUint32(p, 0x06054b50, true); v.setUint16(p + 8, enc.length, true); v.setUint16(p + 10, enc.length, true); v.setUint32(p + 12, central, true); v.setUint32(p + 16, local, true);
  return out;
}
