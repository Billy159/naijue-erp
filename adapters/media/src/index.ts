import path from 'node:path';
import sharp, { type Sharp, type SharpOptions } from 'sharp';
import { checkedProductGrant, activeProductRead, parseProductImageQuery, type ProductImageMime, type ProductMediaRead, type ProductMediaStage, type ProductMediaUploadDto, type ProductMediaUploadInput, type ControlledProductMediaBytes, type ControlledProductMediaDelivery, type ControlledProductMediaLink, type ControlledProductMediaProvider, type CurrentProductImageSnapshotReader, type ProductQueryAuthorization } from '../../../packages/application/src/product-read-services.ts';
import { constants, type Stats } from 'node:fs';
import { lstat, open, readdir, realpath, link, mkdir, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { DomainError, requireDomain, entityId } from '../../../packages/domain/src/index.ts';
import { checkedActor } from '../../../packages/application/src/shared-primitives.ts';
import type { ActorContext } from '../../../packages/application/src/sales-service.ts';

export function productImageSignatureMatches(bytes: Buffer, mime: ProductImageMime): boolean {
  if (mime === 'image/png') return bytes.length >= 8 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (mime === 'image/jpeg') return bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  return bytes.length >= 12 && bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP' && bytes.readUInt32LE(4)+8 === bytes.length;
}
export function isContainedPath(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
export interface VerifiedPrivateFileReadOptions { readonly file: string; readonly root: string; readonly expected: Stats; readonly expectedSize: number; readonly assertActive: () => void; readonly assertAvailable: (ok: unknown) => void }
export async function readVerifiedPrivateFile(o: VerifiedPrivateFileReadOptions): Promise<Buffer> {
  const handle = await open(o.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat();
    o.assertAvailable(before.isFile() && before.dev === o.expected.dev && before.ino === o.expected.ino && before.size === o.expectedSize);
    const buf = Buffer.alloc(o.expectedSize + 1); let len = 0;
    while (len < buf.length) { o.assertActive(); const { bytesRead } = await handle.read(buf, len, buf.length - len, len); if (bytesRead === 0) break; len += bytesRead; }
    const after = await handle.stat(), cur = await lstat(o.file);
    o.assertAvailable(len === o.expectedSize && after.size === before.size && after.mtimeMs === before.mtimeMs && after.ino === cur.ino && after.dev === cur.dev && !cur.isSymbolicLink() && isContainedPath(o.root, await realpath(o.file)));
    return buf.subarray(0, len);
  } finally { await handle.close(); }
}
export const PRODUCT_IMAGE_CODEC_PROFILE = "SHARP_0_35_5_FULL_DECODE_V1" as const;
export const PRODUCT_IMAGE_CODEC_LIMITS = Object.freeze({ inputBytesMax: 8388608, dimensionMax: 8192, decodedPixelsMax: 20_000_000, channelsMax: 4, decodedBytesMax: 80_000_000, thumbnailWidthMax: 320, thumbnailHeightMax: 320, thumbnailBytesMax: 262144, processingSecondsMax: 10, activeCodecsMax: 1, queuedCodecsMax: 2 });
export interface ValidatedProductImage {
  readonly profile: typeof PRODUCT_IMAGE_CODEC_PROFILE;
  readonly original: { readonly bytes: Buffer; readonly mime: ProductImageMime; readonly byteSize: bigint; readonly sha256: string; readonly width: number; readonly height: number; readonly channels: number };
  readonly thumbnail: { readonly bytes: Buffer; readonly mime: "image/webp"; readonly byteSize: bigint; readonly sha256: string; readonly width: number; readonly height: number; readonly derivedFromOriginalSha256: string };
}
const limits = PRODUCT_IMAGE_CODEC_LIMITS, hash = (b: Buffer | string) => createHash("sha256").update(b).digest("hex"), fail = (c: string, m: string) => new DomainError(c, m);
const active = (s: AbortSignal): void => requireDomain(s instanceof AbortSignal && !s.aborted, "PRODUCT_READ_ABORTED", "Image processing cancelled");
function valid(ok: unknown, code = "INVALID_UPLOAD"): asserts ok { requireDomain(ok, code, "Image input is invalid or exceeds the frozen media contract"); }
type Waiter = { signal: AbortSignal; resolve(release: () => void): void; reject(error: Error): void; abort(): void };
const waiting: Waiter[] = []; let occupied = false;
export const productImageCodecSnapshot = (): { readonly active: number; readonly queued: number } => Object.freeze({ active: occupied ? 1 : 0, queued: waiting.length });
function lease(): () => void {
  let released = false;
  return () => {
    if (released) return; released = true; occupied = false;
    while (waiting.length) {
      const next = waiting.shift()!; next.signal.removeEventListener("abort", next.abort);
      if (next.signal.aborted) { next.reject(fail("PRODUCT_READ_ABORTED", "Image processing cancelled")); continue; }
      occupied = true; next.resolve(lease()); break;
    }
  };
}
async function acquire(signal: AbortSignal): Promise<() => void> {
  active(signal); if (!occupied) { occupied = true; return lease(); }
  requireDomain(waiting.length < limits.queuedCodecsMax, "PRODUCT_MEDIA_NOT_READY", "Image processing capacity unavailable");
  return new Promise((resolve, reject) => {
    const w: Waiter = { signal, resolve, reject, abort() { const i = waiting.indexOf(w); if (i >= 0) waiting.splice(i, 1); signal.removeEventListener("abort", w.abort); reject(fail("PRODUCT_READ_ABORTED", "Image processing cancelled")); } };
    waiting.push(w); signal.addEventListener("abort", w.abort, { once: true }); if (signal.aborted) w.abort();
  });
}
function binaryFormat(bytes: Buffer): ProductImageMime {
  if (productImageSignatureMatches(bytes, "image/png")) {
    let off = 8, ended = false;
    while (off < bytes.length) { valid(off + 12 <= bytes.length); const len = bytes.readUInt32BE(off), type = bytes.toString("ascii", off + 4, off + 8); valid(len <= bytes.length - off - 12 && type !== "acTL"); off += len + 12; if (type === "IEND") { ended = true; break; } }
    valid(ended && off === bytes.length); return "image/png";
  }
  if (productImageSignatureMatches(bytes, "image/jpeg")) {
    let off = 2;
    while (off < bytes.length) { valid(bytes[off] === 255); while (bytes[off] === 255) off++; const marker = bytes[off++]; valid(marker !== undefined); if (marker === 218 || marker === 217) break; if (marker === 1 || (marker >= 208 && marker <= 215)) continue; valid(off + 2 <= bytes.length); const len = bytes.readUInt16BE(off); valid(len >= 2 && off + len <= bytes.length && !(marker === 226 && bytes.toString("ascii", off + 2, off + 6) === "MPF\0")); off += len; }
    return "image/jpeg";
  }
  if (productImageSignatureMatches(bytes, "image/webp")) {
    valid(bytes.readUInt32LE(4) + 8 === bytes.length); let off = 12;
    while (off < bytes.length) { valid(off + 8 <= bytes.length); const type = bytes.toString("ascii", off, off + 4), len = bytes.readUInt32LE(off + 4); valid(len <= bytes.length - off - 8 && type !== "ANIM" && type !== "ANMF"); if (type === "VP8X") valid(len >= 1 && (bytes[off + 8]! & 2) === 0); off += 8 + len + (len % 2); }
    valid(off === bytes.length); return "image/webp";
  }
  throw fail("INVALID_MEDIA_TYPE", "Only binary PNG, JPEG and WEBP are supported");
}
export class SharpProductImageCodec {
  readonly profile = PRODUCT_IMAGE_CODEC_PROFILE;
  constructor() {
    if (sharp.versions.sharp !== "0.35.5" || !["png", "jpeg", "webp"].every(f => sharp.format[f as "png"].input.buffer && sharp.format[f as "png"].output.buffer)) throw TypeError("The frozen Sharp0.35.5 binary codecs are unavailable");
  }
  async decode(input: Uint8Array, declaredMime: string, signal: AbortSignal): Promise<ValidatedProductImage> {
    active(signal); valid(input instanceof Uint8Array && input.byteLength > 0); valid(input.byteLength <= limits.inputBytesMax, "MEDIA_TOO_LARGE"); valid(["image/png", "image/jpeg", "image/webp"].includes(declaredMime), "INVALID_MEDIA_TYPE");
    const bytes = Buffer.from(input); valid(binaryFormat(bytes) === declaredMime, "INVALID_MEDIA_TYPE");
    const release = await acquire(signal), deadline = performance.now() + limits.processingSecondsMax * 1000, pipelines = new Set<Sharp>();
    let stopped: DomainError | undefined, rejectStop: (e: Error) => void = () => {};
    const stop = (e: DomainError) => { if (stopped) return; stopped = e; for (const p of pipelines) p.destroy(); rejectStop(e); };
    const check = () => { active(signal); if (stopped) throw stopped; requireDomain(performance.now() < deadline, "PRODUCT_MEDIA_NOT_READY", "Image processing deadline exceeded"); };
    const pipe = (src: Buffer, opts: SharpOptions) => { check(); const p = sharp(src, { ...opts, failOn: "warning", limitInputChannels: limits.channelsMax, unlimited: false }).timeout({ seconds: Math.max(1, Math.ceil((deadline - performance.now()) / 1000)) }); pipelines.add(p); return p; };
    const stoppedP = new Promise<never>((_r, rej) => { rejectStop = rej; });
    const abort = () => stop(fail("PRODUCT_READ_ABORTED", "Image processing cancelled")), timer = setTimeout(() => stop(fail("PRODUCT_MEDIA_NOT_READY", "Image processing deadline exceeded")), limits.processingSecondsMax * 1000);
    signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) abort();
    const work = (async (): Promise<ValidatedProductImage> => {
      try {
        check(); const meta = await pipe(bytes, { limitInputPixels: false }).metadata(); check();
        valid(meta.format === (declaredMime === "image/jpeg" ? "jpeg" : declaredMime.slice(6)), "INVALID_MEDIA_TYPE");
        valid((meta.pages ?? 1) === 1 && meta.delay === undefined && meta.loop === undefined);
        const { width, height, channels } = meta;
        valid(Number.isSafeInteger(width) && width > 0 && width <= limits.dimensionMax && Number.isSafeInteger(height) && height > 0 && height <= limits.dimensionMax && width * height <= limits.decodedPixelsMax && Number.isSafeInteger(channels) && channels >= 1 && channels <= limits.channelsMax, "INVALID_MEDIA_DIMENSIONS");
        const depthBytes = ({ uchar: 1, char: 1, ushort: 2, short: 2, uint: 4, int: 4, float: 4, double: 8, complex: 8, dpcomplex: 16 } as Readonly<Record<string, number>>)[meta.depth];
        valid(depthBytes !== undefined && width * height * channels * depthBytes <= limits.decodedBytesMax, "INVALID_MEDIA_DIMENSIONS");
        const dec = await pipe(bytes, { limitInputPixels: limits.decodedPixelsMax }).autoOrient().toColourspace("srgb").raw({ depth: "uchar" }).toBuffer({ resolveWithObject: true }); check();
        valid(dec.info.width > 0 && dec.info.width <= limits.dimensionMax && dec.info.height > 0 && dec.info.height <= limits.dimensionMax && dec.info.channels >= 1 && dec.info.channels <= limits.channelsMax && dec.data.length === dec.info.width * dec.info.height * dec.info.channels && dec.data.length <= limits.decodedBytesMax, "INVALID_MEDIA_DIMENSIONS");
        const thumb = await pipe(dec.data, { limitInputPixels: limits.decodedPixelsMax, raw: { width: dec.info.width, height: dec.info.height, channels: dec.info.channels } }).resize({ width: limits.thumbnailWidthMax, height: limits.thumbnailHeightMax, fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer({ resolveWithObject: true }); check();
        valid(thumb.info.format === "webp" && thumb.info.width > 0 && thumb.info.width <= Math.min(limits.thumbnailWidthMax, dec.info.width) && thumb.info.height > 0 && thumb.info.height <= Math.min(limits.thumbnailHeightMax, dec.info.height) && thumb.data.length > 0 && thumb.data.length <= limits.thumbnailBytesMax, "MEDIA_TOO_LARGE");
        const sha256 = hash(bytes);
        return Object.freeze({ profile: this.profile, original: Object.freeze({ bytes, mime: declaredMime as ProductImageMime, byteSize: BigInt(bytes.length), sha256, width, height, channels }), thumbnail: Object.freeze({ bytes: thumb.data, mime: "image/webp" as const, byteSize: BigInt(thumb.data.length), sha256: hash(thumb.data), width: thumb.info.width, height: thumb.info.height, derivedFromOriginalSha256: sha256 }) });
      } catch (e) { if (stopped) throw stopped; if (e instanceof DomainError) throw e; throw fail("INVALID_UPLOAD", "Image could not be fully decoded"); }
    })();
    const settled = work.finally(() => { clearTimeout(timer); signal.removeEventListener("abort", abort); for (const p of pipelines) p.destroy(); release(); });
    void settled.catch(() => {}); return Promise.race([settled, stoppedP]);
  }
}
export type { ProductMediaStage, ProductMediaUploadDto, ProductMediaUploadInput };

export const PRODUCT_MEDIA_STAGE_PROFILE = "PRIVATE_PRODUCT_MEDIA_STAGE_V1" as const;
export const PRODUCT_MEDIA_STAGE_EXPIRY_SECONDS = 86400;
export interface ProductMediaStageAuthorization { (input: { readonly actor: ActorContext; readonly productId: string | null; readonly commandKey: string; readonly purpose: "UPLOAD" | "CONSUME" }, signal: AbortSignal): Promise<void> }
export interface ProductMediaStageOptions { readonly root: string; readonly rootKey: string; readonly publicRoots: readonly string[]; readonly codec: SharpProductImageCodec; readonly authorize: ProductMediaStageAuthorization; readonly now: () => Date; readonly isRetainedUpload?: (uploadId: string, signal: AbortSignal) => Promise<boolean> }
export interface ProductMediaConsumeInput { readonly actor: ActorContext; readonly productId: string | null; readonly commandKey: string; readonly uploadId: string; readonly signal: AbortSignal }
export interface PreparedProductMediaStage {
  readonly profile: typeof PRODUCT_MEDIA_STAGE_PROFILE; readonly uploadId: string; readonly fileRef: string; readonly actorAccountId: string; readonly productId: string | null; readonly commandKey: string; readonly uploadKey: string; readonly createdAt: string; readonly expiresAt: string;
  readonly original: PrivateProductMediaBlob; readonly thumbnail: PrivateProductMediaBlob & { readonly mime: "image/webp"; readonly derivedFromOriginalSha256: string };
}
type Binding = { actor: ActorContext; productId: string | null; commandKey: string };
type StoredBlob = { mime: ProductImageMime; byteSize: string; sha256: string; width: number; height: number; channels?: number; derivedFromOriginalSha256?: string };
type StoredStage = { format: typeof PRODUCT_MEDIA_STAGE_PROFILE; codecProfile: typeof PRODUCT_IMAGE_CODEC_PROFILE; uploadId: string; fileRef: string; actorAccountId: string; productId: string | null; commandKey: string; uploadKey: string; createdAt: string; expiresAt: string; original: StoredBlob & { channels: number }; thumbnail: StoredBlob & { mime: "image/webp"; derivedFromOriginalSha256: string } };
function ready(ok: unknown): asserts ok { requireDomain(ok, "PRODUCT_MEDIA_NOT_READY", "Private media staging is unavailable"); }
function input(ok: unknown): asserts ok { requireDomain(ok, "INVALID_UPLOAD", "Invalid original media upload binding"); }
function exact(v: unknown, keys: readonly string[]): Record<string, unknown> { ready(v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype); const r = v as Record<string, unknown>; ready(Object.keys(r).length === keys.length && keys.every(k => Object.hasOwn(r, k))); return r; }
const key = (v: unknown): string => { input(typeof v === "string" && /^[A-Za-z0-9._:-]{1,200}$/.test(v)); return v; };
const scope = (v: unknown): string | null => v === null ? null : (input(typeof v === "string"), entityId("product", v));
const isMissing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";
const stageKey = (a: string, c: string, u: string): string => hash(JSON.stringify([a, c, u]));
const storedId = (v: unknown): void => ready(typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v));

export class PrivateProductMediaStage implements ProductMediaStage {
  readonly profile = PRODUCT_MEDIA_STAGE_PROFILE;
  private readonly root: string; private readonly rootKey: string; private readonly publicRoots: readonly string[];
  private readonly codec: SharpProductImageCodec; private readonly authorize: ProductMediaStageAuthorization; private readonly now: () => Date;
  private readonly isRetainedUpload: ((uploadId: string, signal: AbortSignal) => Promise<boolean>) | undefined;
  private lastPruneAt = 0; private pruning = false;
  constructor(o: ProductMediaStageOptions) {
    if (!o || typeof o.root !== "string" || !path.isAbsolute(o.root) || path.resolve(o.root) !== o.root || typeof o.rootKey !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(o.rootKey) || !Array.isArray(o.publicRoots) || !o.publicRoots.length || o.publicRoots.some(p => typeof p !== "string" || !path.isAbsolute(p)) || !(o.codec instanceof SharpProductImageCodec) || o.codec.profile !== PRODUCT_IMAGE_CODEC_PROFILE || typeof o.authorize !== "function" || typeof o.now !== "function" || (o.isRetainedUpload !== undefined && typeof o.isRetainedUpload !== "function"))
      throw TypeError("Explicit private root, real codec, clock and actual scope authorization required");
    this.root = o.root; this.rootKey = o.rootKey; this.publicRoots = Object.freeze(o.publicRoots.map(p => path.resolve(p)));
    if (this.publicRoots.some(p => isContainedPath(p, this.root) || isContainedPath(this.root, p))) throw TypeError("Private staging must be separate from public trees");
    this.codec = o.codec; this.authorize = o.authorize; this.now = o.now; this.isRetainedUpload = o.isRetainedUpload;
  }
  private instant(): Date { const n = this.now(); ready(n instanceof Date && Number.isFinite(n.getTime())); return new Date(n.getTime()); }
  private async allowed(binding: Binding, purpose: "UPLOAD" | "CONSUME", signal: AbortSignal): Promise<void> { active(signal); const r: unknown = await this.authorize(Object.freeze({ ...binding, purpose }), signal); active(signal); ready(r === undefined); }
  private async privateDirectory(dir: string): Promise<void> { ready(isContainedPath(this.root, dir)); const i = await lstat(dir); ready(i.isDirectory() && !i.isSymbolicLink() && (i.mode & 0o777) === 0o700 && (typeof process.getuid !== "function" || i.uid === process.getuid()) && await realpath(dir) === dir); }
  private async syncDirectory(dir: string): Promise<void> { await this.privateDirectory(dir); const h = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); try { await h.sync(); } finally { await h.close(); } }
  private async layout(signal: AbortSignal, create: boolean): Promise<void> {
    active(signal); await this.privateDirectory(this.root);
    for (const p of this.publicRoots) { let c = p; try { c = await realpath(p); } catch (e) { if (!isMissing(e)) throw e; } ready(!isContainedPath(c, this.root) && !isContainedPath(this.root, c)); }
    for (const n of ["stages", "keys"]) { const d = path.join(this.root, n); if (create) try { await mkdir(d, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; } await this.privateDirectory(d); }
    if (create) await this.syncDirectory(this.root); active(signal);
  }
  private async immutableFile(file: string, bytes: Buffer, signal: AbortSignal): Promise<void> {
    active(signal); await this.privateDirectory(path.dirname(file));
    const h = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try { await h.writeFile(bytes); await h.sync(); const i = await h.stat(); ready(i.isFile() && i.size === bytes.length && (i.mode & 0o777) === 0o600); active(signal); } finally { await h.close(); }
  }
  private async boundedFile(file: string, max: number, signal: AbortSignal): Promise<Buffer> {
    active(signal); await this.privateDirectory(path.dirname(file)); const expected = await lstat(file);
    ready(expected.isFile() && !expected.isSymbolicLink() && (expected.mode & 0o777) === 0o600 && expected.size > 0 && expected.size <= max && (typeof process.getuid !== "function" || expected.uid === process.getuid()) && isContainedPath(this.root, await realpath(file)));
    const bytes = await readVerifiedPrivateFile({ file, root: this.root, expected, expectedSize: expected.size, assertActive: () => active(signal), assertAvailable: ready });
    active(signal); return bytes;
  }
  private record(bytes: Buffer): StoredStage {
    let parsed: unknown; try { parsed = JSON.parse(bytes.toString("utf8")); } catch { ready(false); }
    const r = exact(parsed, ["format", "codecProfile", "uploadId", "fileRef", "actorAccountId", "productId", "commandKey", "uploadKey", "createdAt", "expiresAt", "original", "thumbnail"]);
    ready(r.format === PRODUCT_MEDIA_STAGE_PROFILE && r.codecProfile === PRODUCT_IMAGE_CODEC_PROFILE); storedId(r.uploadId); storedId(r.actorAccountId); if (r.productId !== null) storedId(r.productId);
    ready(typeof r.commandKey === "string" && /^[A-Za-z0-9._:-]{1,200}$/.test(r.commandKey) && typeof r.uploadKey === "string" && /^[A-Za-z0-9._:-]{1,200}$/.test(r.uploadKey) && r.fileRef === `staged-product-media:${r.uploadId}` && typeof r.createdAt === "string" && typeof r.expiresAt === "string");
    const created = Date.parse(r.createdAt), expires = Date.parse(r.expiresAt);
    ready(Number.isFinite(created) && Number.isFinite(expires) && new Date(created).toISOString() === r.createdAt && new Date(expires).toISOString() === r.expiresAt && expires - created === PRODUCT_MEDIA_STAGE_EXPIRY_SECONDS * 1000);
    const o = exact(r.original, ["mime", "byteSize", "sha256", "width", "height", "channels"]), t = exact(r.thumbnail, ["mime", "byteSize", "sha256", "width", "height", "derivedFromOriginalSha256"]);
    for (const [b, max, dim] of [[o, limits.inputBytesMax, limits.dimensionMax], [t, limits.thumbnailBytesMax, 320]] as const)
      ready(["image/png", "image/jpeg", "image/webp"].includes(b.mime as string) && typeof b.byteSize === "string" && /^[1-9]\d{0,7}$/.test(b.byteSize) && BigInt(b.byteSize) <= BigInt(max) && typeof b.sha256 === "string" && /^[a-f0-9]{64}$/.test(b.sha256) && typeof b.width === "number" && Number.isSafeInteger(b.width) && b.width > 0 && b.width <= dim && typeof b.height === "number" && Number.isSafeInteger(b.height) && b.height > 0 && b.height <= dim);
    ready(typeof o.channels === "number" && Number.isSafeInteger(o.channels) && o.channels >= 1 && o.channels <= 4 && (o.width as number) * (o.height as number) <= limits.decodedPixelsMax && t.mime === "image/webp" && t.derivedFromOriginalSha256 === o.sha256 && (t.width as number) * (t.height as number) <= (o.width as number) * (o.height as number));
    return r as unknown as StoredStage;
  }
  private async published(index: string, signal: AbortSignal): Promise<{ bytes: Buffer; record: StoredStage } | null> {
    try { const bytes = await this.boundedFile(path.join(this.root, "keys", `${index}.json`), 16384, signal), record = this.record(bytes); ready(stageKey(record.actorAccountId, record.commandKey, record.uploadKey) === index); return { bytes, record }; }
    catch (e) { if (isMissing(e)) return null; throw e; }
  }
  createManifestResolver(): PrivateProductMediaManifestResolver { return Object.freeze({ resolve: (read: ProductMediaRead) => this.resolveNativeManifests(read) }); }
  private async resolveNativeManifests(read: ProductMediaRead): Promise<ReadonlyMap<string, PrivateProductMediaManifest>> {
    active(read.signal); checkedActor(read.actor); const productId = entityId("product", read.productId); checkedProductGrant(read.grant, { productId });
    ready(Array.isArray(read.images) && read.images.length <= 1000 && new Set(read.images.map(i => i.id)).size === read.images.length);
    const refs = new Map<string, string>();
    for (const img of read.images) {
      entityId("product", img.id); ready(img.productId === productId && typeof img.fileRef === "string" && typeof img.byteSize === "bigint" && img.byteSize > 0n && img.byteSize <= BigInt(limits.inputBytesMax) && ["image/png", "image/jpeg", "image/webp"].includes(img.mime));
      if (!img.fileRef.startsWith("staged-product-media:")) continue;
      const uploadId = img.fileRef.slice("staged-product-media:".length); storedId(uploadId); refs.set(img.id, uploadId);
    }
    const result = new Map<string, PrivateProductMediaManifest>(); if (!refs.size) return result;
    try {
      await this.layout(read.signal, false); const cached = new Map<string, StoredStage>(), missingThumbs = new Set<string>();
      for (const img of read.images) {
        const uploadId = refs.get(img.id); if (!uploadId) continue;
        let rec = cached.get(uploadId);
        if (!rec) {
          const bytes = await this.boundedFile(path.join(this.root, "stages", uploadId, "manifest.json"), 16384, read.signal); rec = this.record(bytes);
          const idx = await this.published(stageKey(rec.actorAccountId, rec.commandKey, rec.uploadKey), read.signal);
          ready(rec.uploadId === uploadId && idx?.record.uploadId === uploadId && idx.bytes.equals(bytes));
          try { const th = await lstat(path.join(this.root, "stages", uploadId, "thumbnail.webp")); ready(th.isFile() && !th.isSymbolicLink() && (th.mode & 0o777) === 0o600 && BigInt(th.size).toString() === rec.thumbnail.byteSize && (typeof process.getuid !== "function" || th.uid === process.getuid())); }
          catch (e) { if (!isMissing(e)) throw e; missingThumbs.add(uploadId); }
          cached.set(uploadId, rec);
        }
        ready(rec.fileRef === img.fileRef && (rec.productId === null || rec.productId === productId) && rec.original.mime === img.mime && BigInt(rec.original.byteSize) === img.byteSize);
        result.set(img.id, Object.freeze({ productId, imageId: img.id, fileRef: img.fileRef,
          original: Object.freeze({ rootKey: this.rootKey, relativePath: `stages/${uploadId}/original.bin`, mime: rec.original.mime, byteSize: BigInt(rec.original.byteSize), sha256: rec.original.sha256 }),
          thumbnail: missingThumbs.has(uploadId) ? null : Object.freeze({ rootKey: this.rootKey, relativePath: `stages/${uploadId}/thumbnail.webp`, mime: "image/webp" as const, byteSize: BigInt(rec.thumbnail.byteSize), sha256: rec.thumbnail.sha256, derivedFromOriginalSha256: rec.original.sha256 }) }));
      }
      active(read.signal); return result;
    } catch (e) { if (e instanceof DomainError) throw e; throw new DomainError("PRODUCT_MEDIA_NOT_READY", "Native image private mapping could not be verified"); }
  }
  private async verified(rec: StoredStage, bytes: Buffer, signal: AbortSignal): Promise<PreparedProductMediaStage> {
    active(signal); const now = this.instant().getTime(); ready(now >= Date.parse(rec.createdAt)); requireDomain(now < Date.parse(rec.expiresAt), "UPLOAD_EXPIRED", "Original staged media expired");
    const dir = path.join(this.root, "stages", rec.uploadId); await this.privateDirectory(dir);
    ready((await this.boundedFile(path.join(dir, "manifest.json"), 16384, signal)).equals(bytes));
    const idx = await this.published(stageKey(rec.actorAccountId, rec.commandKey, rec.uploadKey), signal); ready(idx?.bytes.equals(bytes) && idx.record.uploadId === rec.uploadId);
    const orig = await this.boundedFile(path.join(dir, "original.bin"), limits.inputBytesMax, signal), thumb = await this.boundedFile(path.join(dir, "thumbnail.webp"), limits.thumbnailBytesMax, signal);
    ready(BigInt(orig.length).toString() === rec.original.byteSize && hash(orig) === rec.original.sha256 && BigInt(thumb.length).toString() === rec.thumbnail.byteSize && hash(thumb) === rec.thumbnail.sha256 && productImageSignatureMatches(orig, rec.original.mime) && productImageSignatureMatches(thumb, "image/webp"));
    active(signal); const verifiedAt = this.instant().getTime(); ready(verifiedAt >= Date.parse(rec.createdAt)); requireDomain(verifiedAt < Date.parse(rec.expiresAt), "UPLOAD_EXPIRED", "Original staged media expired");
    return Object.freeze({ profile: this.profile, uploadId: rec.uploadId, fileRef: rec.fileRef, actorAccountId: rec.actorAccountId, productId: rec.productId, commandKey: rec.commandKey, uploadKey: rec.uploadKey, createdAt: rec.createdAt, expiresAt: rec.expiresAt,
      original: Object.freeze({ rootKey: this.rootKey, relativePath: `stages/${rec.uploadId}/original.bin`, mime: rec.original.mime, byteSize: BigInt(rec.original.byteSize), sha256: rec.original.sha256 }),
      thumbnail: Object.freeze({ rootKey: this.rootKey, relativePath: `stages/${rec.uploadId}/thumbnail.webp`, mime: "image/webp" as const, byteSize: BigInt(rec.thumbnail.byteSize), sha256: rec.thumbnail.sha256, derivedFromOriginalSha256: rec.original.sha256 }) });
  }
  private async durableResult(p: PreparedProductMediaStage, signal: AbortSignal): Promise<ProductMediaUploadDto> {
    active(signal); await this.syncDirectory(path.join(this.root, "keys")); active(signal);
    return { uploadId: p.uploadId, mime: p.original.mime, byteSize: p.original.byteSize.toString(), expiresAt: p.expiresAt };
  }
  private stored(binding: Binding, uploadKey: string, uploadId: string, d: ValidatedProductImage): StoredStage {
    const created = this.instant(), expires = new Date(created.getTime() + PRODUCT_MEDIA_STAGE_EXPIRY_SECONDS * 1000); ready(Number.isFinite(expires.getTime()));
    return { format: this.profile, codecProfile: d.profile, uploadId, fileRef: `staged-product-media:${uploadId}`, actorAccountId: binding.actor.accountId, productId: binding.productId, commandKey: binding.commandKey, uploadKey, createdAt: created.toISOString(), expiresAt: expires.toISOString(),
      original: { mime: d.original.mime, byteSize: d.original.byteSize.toString(), sha256: d.original.sha256, width: d.original.width, height: d.original.height, channels: d.original.channels },
      thumbnail: { mime: "image/webp", byteSize: d.thumbnail.byteSize.toString(), sha256: d.thumbnail.sha256, width: d.thumbnail.width, height: d.thumbnail.height, derivedFromOriginalSha256: d.thumbnail.derivedFromOriginalSha256 } };
  }
  async stage(v: ProductMediaUploadInput): Promise<ProductMediaUploadDto> {
    const { signal, declaredMime } = v, binding = { actor: checkedActor(v.actor), productId: scope(v.productId), commandKey: key(v.commandKey) }, uploadKey = key(v.uploadKey); active(signal);
    input(v.bytes instanceof Uint8Array && v.bytes.byteLength > 0); requireDomain(["image/png", "image/jpeg", "image/webp"].includes(declaredMime), "INVALID_MEDIA_TYPE", "Only supported binary image MIME is accepted"); requireDomain(v.bytes.byteLength <= limits.inputBytesMax, "MEDIA_TOO_LARGE", "Original image exceeds storage limit");
    const bytes = Buffer.from(v.bytes), digest = hash(bytes), index = stageKey(binding.actor.accountId, binding.commandKey, uploadKey);
    await this.allowed(binding, "UPLOAD", signal);
    try {
      await this.layout(signal, true);
      const replay = async (w: { record: StoredStage; bytes: Buffer }) => {
        const r = w.record; requireDomain(r.actorAccountId === binding.actor.accountId && r.commandKey === binding.commandKey && r.uploadKey === uploadKey && r.productId === binding.productId && r.original.sha256 === digest && r.original.byteSize === bytes.length.toString() && r.original.mime === declaredMime, "IDEMPOTENCY_CONFLICT", "Original upload key has different content or scope");
        return await this.durableResult(await this.verified(r, w.bytes, signal), signal);
      };
      const prior = await this.published(index, signal); if (prior) return await replay(prior);
      const decoded = await this.codec.decode(bytes, declaredMime, signal); active(signal);
      ready(decoded.profile === PRODUCT_IMAGE_CODEC_PROFILE && decoded.original.sha256 === digest && decoded.original.bytes.equals(bytes) && decoded.thumbnail.derivedFromOriginalSha256 === digest);
      await this.allowed(binding, "UPLOAD", signal);
      const completed = await this.published(index, signal); if (completed) return await replay(completed);
      const uploadId = randomUUID(), record = this.stored(binding, uploadKey, uploadId, decoded), dir = path.join(this.root, "stages", uploadId);
      if (v.assertWriteAdmission) { await v.assertWriteAdmission(); active(signal); }
      await mkdir(dir, { mode: 0o700 }); await this.privateDirectory(dir);
      await this.immutableFile(path.join(dir, "original.bin"), decoded.original.bytes, signal);
      await this.immutableFile(path.join(dir, "thumbnail.webp"), decoded.thumbnail.bytes, signal);
      const manifest = Buffer.from(JSON.stringify(record)); await this.immutableFile(path.join(dir, "manifest.json"), manifest, signal);
      await this.syncDirectory(dir); await this.syncDirectory(path.join(this.root, "stages")); active(signal);
      if (v.assertWriteAdmission) { await v.assertWriteAdmission(); active(signal); }
      try { await link(path.join(dir, "manifest.json"), path.join(this.root, "keys", `${index}.json`)); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; const w = await this.published(index, signal); ready(w); return await replay(w); }
      await this.syncDirectory(this.root); const output = await this.durableResult(await this.verified(record, manifest, signal), signal);
      this.scheduleOpportunisticPrune(); return output;
    } catch (e) { if (e instanceof DomainError) throw e; throw new DomainError("PRODUCT_MEDIA_NOT_READY", "Private media stage could not be verified"); }
  }
  private scheduleOpportunisticPrune(): void {
    if (!this.isRetainedUpload || this.pruning) return;
    const nowMs = this.instant().getTime(); if (nowMs - this.lastPruneAt < 600_000) return;
    this.lastPruneAt = nowMs; this.pruning = true; const c = new AbortController(), t = setTimeout(() => c.abort(), 15_000); t.unref?.();
    void this.pruneExpiredStages(8, c.signal).catch(() => undefined).finally(() => { clearTimeout(t); this.pruning = false; });
  }
  async pruneExpiredStages(limit = 8, signal: AbortSignal = new AbortController().signal): Promise<number> {
    if (!this.isRetainedUpload || !Number.isSafeInteger(limit) || limit <= 0) return 0;
    active(signal); await this.layout(signal, false);
    const stagesDir = path.join(this.root, "stages"), entries = await readdir(stagesDir), cutoffMs = this.instant().getTime() - 3_600_000; let removed = 0;
    for (const entry of entries) {
      if (removed >= limit || signal.aborted) break;
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(entry)) continue;
      const dir = path.join(stagesDir, entry); if (!isContainedPath(stagesDir, dir)) continue;
      try {
        const rec = this.record(await this.boundedFile(path.join(dir, "manifest.json"), 16384, signal));
        if (rec.uploadId !== entry || Date.parse(rec.expiresAt) > cutoffMs || await this.isRetainedUpload(entry, signal)) continue;
        let reclaimed = false;
        for (const blob of ["original.bin", "thumbnail.webp"] as const) { const target = path.join(dir, blob); if (!isContainedPath(dir, target)) continue; try { await unlink(target); reclaimed = true; } catch (err) { if (!isMissing(err)) throw err; } }
        if (reclaimed) removed++;
      } catch { continue; }
    }
    return removed;
  }
  async consume(v: ProductMediaConsumeInput): Promise<PreparedProductMediaStage> {
    const { signal, uploadId } = v, binding = { actor: checkedActor(v.actor), productId: scope(v.productId), commandKey: key(v.commandKey) }; active(signal);
    input(typeof uploadId === "string"); entityId("product", uploadId); await this.allowed(binding, "CONSUME", signal);
    try {
      await this.layout(signal, false);
      let bytes: Buffer; try { bytes = await this.boundedFile(path.join(this.root, "stages", uploadId, "manifest.json"), 16384, signal); } catch (e) { if (isMissing(e)) throw new DomainError("INVALID_UPLOAD", "Original upload is unavailable"); throw e; }
      const r = this.record(bytes); ready(r.uploadId === uploadId);
      requireDomain(r.actorAccountId === binding.actor.accountId && r.productId === binding.productId && r.commandKey === binding.commandKey, "MEDIA_SCOPE_MISMATCH", "Original media stage belongs to another command scope");
      return await this.verified(r, bytes, signal);
    } catch (e) { if (e instanceof DomainError) throw e; throw new DomainError("PRODUCT_MEDIA_NOT_READY", "Private media stage could not be verified"); }
  }
}
export type { ControlledProductMediaBytes, ControlledProductMediaDelivery, ControlledProductMediaProvider };

export interface PrivateProductMediaBlob { readonly rootKey: string; readonly relativePath: string; readonly mime: ProductImageMime; readonly byteSize: bigint; readonly sha256: string }
export interface PrivateProductMediaManifest { readonly productId: string; readonly imageId: string; readonly fileRef: string; readonly original: PrivateProductMediaBlob; readonly thumbnail: (PrivateProductMediaBlob & { readonly derivedFromOriginalSha256: string }) | null }
export interface PrivateProductMediaManifestResolver { resolve(read: ProductMediaRead): Promise<ReadonlyMap<string, PrivateProductMediaManifest>> }
export interface PrivateControlledProductMediaOptions { readonly deliveryOrigin: string; readonly basePath: string; readonly privateRoots: Readonly<Record<string, string>>; readonly publicRoots: readonly string[]; readonly manifests: PrivateProductMediaManifestResolver; readonly authorization: ProductQueryAuthorization; readonly reader: CurrentProductImageSnapshotReader }
function available(ok: unknown): asserts ok { requireDomain(ok, "PRODUCT_MEDIA_NOT_READY", "Controlled product media is unavailable"); }
const fp = (m: PrivateProductMediaManifest): string => createHash("sha256").update(JSON.stringify([m.productId, m.imageId, m.fileRef, ...[m.original, m.thumbnail].map(b => b === null ? null : [b.rootKey, b.relativePath, b.mime, b.byteSize.toString(), b.sha256])])).digest("hex");
type BatchWaiter = { readonly signal: AbortSignal; readonly resolve: (bytes: Buffer) => void; readonly reject: (error: unknown) => void; readonly abort: () => void };
type PendingByteBatch = { readonly controller: AbortController; readonly waiters: Set<BatchWaiter> };

export class PrivateControlledProductMedia implements ControlledProductMediaProvider {
  readonly deliveryOrigin: string;
  private readonly basePath: string; private readonly roots: Readonly<Record<string, string>>; private readonly publicRoots: readonly string[];
  private readonly manifests: PrivateProductMediaManifestResolver; private readonly authorization: ProductQueryAuthorization; private readonly reader: CurrentProductImageSnapshotReader;
  private readonly pendingByteBatches = new Map<string, PendingByteBatch>();
  constructor(o: PrivateControlledProductMediaOptions) {
    let origin: URL; try { origin = new URL(o.deliveryOrigin); } catch { throw TypeError("Explicit HTTPS media origin required"); }
    if (origin.protocol !== "https:" || origin.origin !== o.deliveryOrigin || origin.username || origin.password || typeof o.basePath !== "string" || !/^(?:\/[A-Za-z0-9_-]+)*$/.test(o.basePath) || !o.privateRoots || !Object.keys(o.privateRoots).length || !Array.isArray(o.publicRoots) || !o.publicRoots.length || typeof o.manifests?.resolve !== "function" || typeof o.authorization?.authorize !== "function" || typeof o.reader?.readCurrentImage !== "function")
      throw TypeError("Explicit private roots, manifest index and current delivery authorization required");
    const roots: Record<string, string> = {};
    for (const [k, v] of Object.entries(o.privateRoots)) { if (!/^[A-Za-z0-9_-]{1,100}$/.test(k) || typeof v !== "string" || !path.isAbsolute(v)) throw TypeError("Explicit absolute private roots required"); roots[k] = path.resolve(v); }
    const pub = o.publicRoots.map(p => { if (typeof p !== "string" || !path.isAbsolute(p)) throw TypeError("Explicit public roots required"); return path.resolve(p); });
    if (Object.values(roots).some(r => pub.some(p => isContainedPath(p, r) || isContainedPath(r, p)))) throw TypeError("Private media must be separate from public trees");
    this.deliveryOrigin = origin.origin; this.basePath = o.basePath; this.roots = Object.freeze(roots); this.publicRoots = Object.freeze(pub);
    this.manifests = o.manifests; this.authorization = o.authorization; this.reader = o.reader;
  }
  private checkedBlob(b: PrivateProductMediaBlob): PrivateProductMediaBlob {
    available(b && Object.hasOwn(this.roots, b.rootKey) && typeof b.relativePath === "string" && b.relativePath.length > 0 && b.relativePath.length <= 4096 && !path.isAbsolute(b.relativePath) && !/[\\\x00-\x1f%?#:]/.test(b.relativePath) && b.relativePath.split("/").every(s => s.length > 0 && s !== "." && s !== "..") && ["image/png", "image/jpeg", "image/webp"].includes(b.mime) && typeof b.byteSize === "bigint" && b.byteSize > 0n && b.byteSize <= 8388608n && typeof b.sha256 === "string" && /^[a-f0-9]{64}$/.test(b.sha256));
    return Object.freeze({ rootKey: b.rootKey, relativePath: b.relativePath, mime: b.mime, byteSize: b.byteSize, sha256: b.sha256 });
  }
  private async mapped(read: ProductMediaRead): Promise<ReadonlyMap<string, PrivateProductMediaManifest>> {
    checkedActor(read.actor); activeProductRead(read.signal); checkedProductGrant(read.grant, { productId: entityId("product", read.productId) });
    available(Array.isArray(read.images) && read.images.length <= 1000 && new Set(read.images.map(i => i.id)).size === read.images.length);
    for (const i of read.images) { entityId("product", i.id); available(i.productId === read.productId && typeof i.fileRef === "string" && i.fileRef.length > 0 && typeof i.byteSize === "bigint" && i.byteSize > 0n && i.byteSize <= 8388608n && ["image/png", "image/jpeg", "image/webp"].includes(i.mime)); }
    const raw = await this.manifests.resolve(read); activeProductRead(read.signal);
    available(raw instanceof Map && raw.size <= read.images.length);
    const result = new Map<string, PrivateProductMediaManifest>(), byId = new Map(read.images.map(i => [i.id, i]));
    for (const [id, input] of raw) {
      const img = byId.get(id); available(img && input && input.imageId === id && input.productId === img.productId && input.fileRef === img.fileRef);
      const original = this.checkedBlob(input.original); available(original.mime === img.mime && original.byteSize === img.byteSize);
      let thumbnail: PrivateProductMediaManifest["thumbnail"] = null;
      if (input.thumbnail !== null) { const b = this.checkedBlob(input.thumbnail); available(input.thumbnail.derivedFromOriginalSha256 === original.sha256 && (b.rootKey !== original.rootKey || b.relativePath !== original.relativePath)); thumbnail = Object.freeze({ ...b, derivedFromOriginalSha256: original.sha256 }); }
      result.set(id, Object.freeze({ productId: img.productId, imageId: id, fileRef: img.fileRef, original, thumbnail }));
    }
    return result;
  }
  private link = (m: PrivateProductMediaManifest, variant: "thumbnail" | "original"): ControlledProductMediaLink => ({ imageId: m.imageId, variant, url: `${this.deliveryOrigin}${this.basePath}/products/media/${m.productId}/${m.imageId}/${fp(m)}/${variant}` });
  async resolveAvailableThumbnails(read: ProductMediaRead): Promise<readonly ControlledProductMediaLink[]> { const m = await this.mapped(read); return read.images.flatMap(i => { const x = m.get(i.id); return x?.thumbnail ? [this.link(x, "thumbnail")] : []; }); }
  async resolveThumbnails(read: ProductMediaRead): Promise<readonly ControlledProductMediaLink[]> { const l = await this.resolveAvailableThumbnails(read); available(l.length === read.images.length); return l; }
  async resolveOriginal(read: ProductMediaRead): Promise<ControlledProductMediaLink> { available(read.images.length === 1); const m = (await this.mapped(read)).get(read.images[0]!.id); available(m); return this.link(m, "original"); }
  private async bytes(blob: PrivateProductMediaBlob, signal: AbortSignal): Promise<Buffer> {
    activeProductRead(signal); const configured = this.roots[blob.rootKey]!, root = await realpath(configured), rootInfo = await lstat(configured);
    available(!rootInfo.isSymbolicLink() && rootInfo.isDirectory() && (rootInfo.mode & 0o022) === 0 && root === configured);
    for (const p of this.publicRoots) { let c = p; try { c = await realpath(p); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; } available(!isContainedPath(c, root) && !isContainedPath(root, c)); }
    let file = root; const segs = blob.relativePath.split("/");
    for (let n = 0; n < segs.length; n++) { file = path.join(file, segs[n]!); const info = await lstat(file); available(!info.isSymbolicLink() && isContainedPath(root, file) && (n < segs.length - 1 ? info.isDirectory() && (info.mode & 0o022) === 0 : info.isFile() && info.size === Number(blob.byteSize))); }
    available(isContainedPath(root, await realpath(file)));
    const bytes = await readVerifiedPrivateFile({ file, root, expected: await lstat(file), expectedSize: Number(blob.byteSize), assertActive: () => activeProductRead(signal), assertAvailable: available });
    available(createHash("sha256").update(bytes).digest("hex") === blob.sha256 && productImageSignatureMatches(bytes, blob.mime));
    activeProductRead(signal); return bytes;
  }
  private async flushByteBatch(key: string, batch: PendingByteBatch, blob: PrivateProductMediaBlob): Promise<void> {
    this.pendingByteBatches.delete(key); if (!batch.waiters.size) return;
    try {
      const bytes = await this.bytes(blob, batch.controller.signal);
      for (const w of batch.waiters) { const res = batch.waiters.size === 1 ? bytes : Buffer.from(bytes); batch.waiters.delete(w); w.signal.removeEventListener("abort", w.abort); w.resolve(res); }
    } catch (e) { for (const w of batch.waiters) { w.signal.removeEventListener("abort", w.abort); w.reject(e); } batch.waiters.clear(); }
  }
  private batchedBytes(key: string, blob: PrivateProductMediaBlob, signal: AbortSignal): Promise<Buffer> {
    activeProductRead(signal); let batch = this.pendingByteBatches.get(key);
    if (batch?.waiters.size === 8) return this.bytes(blob, signal);
    if (!batch) { batch = { controller: new AbortController(), waiters: new Set() }; this.pendingByteBatches.set(key, batch); setImmediate(() => { void this.flushByteBatch(key, batch!, blob); }); }
    const cur = batch;
    return new Promise((resolve, reject) => {
      const w: BatchWaiter = { signal, resolve, reject, abort: () => { cur.waiters.delete(w); if (!cur.waiters.size && this.pendingByteBatches.get(key) !== cur) cur.controller.abort(); try { activeProductRead(signal); } catch (e) { reject(e); } } };
      cur.waiters.add(w); signal.addEventListener("abort", w.abort, { once: true });
    });
  }
  async deliver(input: ControlledProductMediaDelivery): Promise<ControlledProductMediaBytes> {
    const actor = checkedActor(input.actor), parameters = parseProductImageQuery({ productId: input.productId, imageId: input.imageId }); activeProductRead(input.signal);
    requireDomain(/^[a-f0-9]{64}$/.test(input.revision) && (input.variant === "thumbnail" || input.variant === "original"), "PRODUCT_IMAGE_NOT_FOUND", "Product image is unavailable");
    const grant = checkedProductGrant(await this.authorization.authorize(actor, { kind: "image", parameters }, input.signal), parameters); activeProductRead(input.signal);
    const image = await this.reader.readCurrentImage({ actor, grant, parameters, signal: input.signal }); activeProductRead(input.signal);
    requireDomain(image && image.id === parameters.imageId && image.productId === parameters.productId, "PRODUCT_IMAGE_NOT_FOUND", "Product image is unavailable");
    const manifest = (await this.mapped({ actor, grant, productId: parameters.productId, images: [image], signal: input.signal })).get(image.id); available(manifest);
    requireDomain(fp(manifest) === input.revision, "PRODUCT_IMAGE_NOT_FOUND", "Product image revision is unavailable");
    const blob = input.variant === "original" ? manifest.original : manifest.thumbnail; available(blob);
    const key = JSON.stringify([actor.accountId, actor.hallId, input.revision, input.variant, blob.rootKey, blob.relativePath, blob.mime, blob.byteSize.toString(), blob.sha256]);
    try { const bytes = await this.batchedBytes(key, blob, input.signal); activeProductRead(input.signal); return { mime: blob.mime, bytes }; }
    catch (e) { if ((e as { code?: string }).code === "PRODUCT_READ_ABORTED") throw e; available(false); }
  }
}
