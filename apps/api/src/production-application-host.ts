import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { PRODUCT_IMAGE_CODEC_LIMITS } from "../../../adapters/media/src/index.ts";
import { createRequestDiagnostic, withRequestDiagnostic } from "./request-diagnostics.ts";
import { createReadinessProbe } from "./runtime-ops.ts";
import type { PostgresApplicationApi } from "./create-app.ts";
import { parseProductionRuntimeConfiguration, type ProductionRuntimeConfiguration } from "./production-provider-composition.ts";

export interface ProductionApplicationHostOptions { readonly api: PostgresApplicationApi; readonly configuration: ProductionRuntimeConfiguration; readonly writeLog?: (line: string) => void; readonly privateStage?: boolean }
export interface ProductionApplicationHost { readonly publicOrigin: string; close(): Promise<void> }
function hostLog(write?: (line: string) => void) {
  let win = performance.now(), emitted = 0, dropped = 0;
  return (record: { requestId: string; route: "API" | "HEALTH" | "STATIC" | "HOST"; operation: "READ" | "WRITE" | "CLOSE"; phase: "REQUEST_END" | "DRAIN_START" | "DRAIN_END"; status: number; durationMs: number; readFacts?: ReturnType<typeof createRequestDiagnostic>["readFacts"]; routeTemplate?: string; stage?: string; errorCode?: string | null; failureStage?: string | null; poolRejections?: number; admissionRejections?: number; reason: "DRAIN_REQUESTED" | "COMPLETED" | "CLIENT_CLOSED" | "CLEANUP_COMPLETE" | "CLEANUP_FAILED_OUTCOME_UNKNOWN" }): void => {
    const now = performance.now(); if (now - win >= 1000) { win = now; emitted = 0; }
    if (emitted >= 128 || (!write && process.stdout.writableNeedDrain)) { dropped = Math.min(2147483647, dropped + 1); return; }
    const line = JSON.stringify({ ...record, dropCount: dropped }) + "\n"; if (Buffer.byteLength(line) > 1024) { dropped = Math.min(2147483647, dropped + 1); return; }
    emitted++; try { if (write) write(line); else process.stdout.write(line, () => {}); dropped = 0; } catch {}
  };
}
const forbidden = (n: string): boolean => n.startsWith(".") || /^(?:source(?:[-_.].*)?|incoming(?:[-_.].*)?|provenance(?:[-_.].*)?|metafile(?:[-_.].*)?)$/i.test(n) || /(?:^|[-_.])(?:keys?|private|secrets?|pem|crt|cert)(?:[-_.]|$)/i.test(n);
const mime: Readonly<Record<string, string>> = Object.freeze({ ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2" });
function safeRelative(v: string, dir = false): boolean {
  const segs = v.split("/"), compCss = segs[0] === "source-styles" && (dir ? segs.length === 1 : segs.length === 2 && path.extname(segs[1]!) === ".css");
  const compHelper = !dir && segs.length === 2 && segs[0] === "chunks" && /^source-helpers-[A-Z0-9]{8}\.js$/.test(segs[1]!);
  return v.length > 0 && v.length < 2048 && !/[\\\x00-\x1f\x7f]/.test(v) && segs.every((s, i) => s.length > 0 && s !== "." && s !== ".." && (!forbidden(s) || (i === 0 && compCss) || (i === 1 && compHelper)));
}
interface CapturedAsset { readonly bytes: Buffer; readonly type: string; readonly gzip?: Buffer; readonly br?: Buffer }
const gzipAsset = promisify(gzip), brotliAsset = promisify(brotliCompress);
async function captureBuild(root: string, entry: string): Promise<ReadonlyMap<string, CapturedAsset>> {
  if (!path.isAbsolute(root) || path.resolve(root) !== root || !safeRelative(entry) || /synthetic|fixture|harness/i.test(entry) || path.extname(entry) !== ".html" || await realpath(root) !== root) throw new TypeError("Explicit canonical build directory and public HTML entry required");
  for (let p = root; ; p = path.dirname(p)) { if ((await lstat(p)).isSymbolicLink() || /^(?:source(?:[-_.].*)?|incoming(?:[-_.].*)?|provenance(?:[-_.].*)?)$/i.test(path.basename(p))) throw new TypeError("Build ancestors cannot be links or source/provenance locations"); if (p === path.dirname(p)) break; }
  const result = new Map<string, CapturedAsset>(); let total = 0, files = 0, entries = 0;
  async function walk(dir: string, prefix: string, depth: number): Promise<void> {
    if (depth > 16) throw new TypeError("Build exceeds directory depth limit");
    for (const item of await readdir(dir, { withFileTypes: true })) {
      if (++entries > 8192) throw new TypeError("Build exceeds directory entry limit");
      const abs = path.join(dir, item.name), rel = prefix + item.name, st = await lstat(abs);
      if (st.isSymbolicLink()) throw new TypeError("Build output may not contain symbolic links");
      if (!safeRelative(rel, st.isDirectory())) continue;
      if (st.isDirectory()) { await walk(abs, rel + "/", depth + 1); continue; }
      const type = mime[path.extname(rel).toLowerCase()]; if (!st.isFile() || !type) continue;
      if (++files > 2048 || st.size > 16 * 1024 * 1024 || total + st.size > 64 * 1024 * 1024) throw new TypeError("Build exceeds public asset limits");
      if (await realpath(abs) !== abs) throw new TypeError("Build files must be canonical");
      const bytes = await readFile(abs); total += bytes.byteLength;
      if (bytes.byteLength !== st.size || total > 64 * 1024 * 1024) throw new TypeError("Build changed during capture");
      if (/\.(?:js|css)$/i.test(rel)) {
        const gz = await gzipAsset(bytes), br = await brotliAsset(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } });
        result.set(rel, Object.freeze({ bytes, type, ...(gz.length < bytes.length ? { gzip: gz } : {}), ...(br.length < bytes.length ? { br } : {}) }));
      } else result.set(rel, Object.freeze({ bytes, type }));
    }
  }
  await walk(root, "", 0); if (!result.has(entry)) throw new TypeError("The configured actual build HTML entry is unavailable"); return result;
}
function selectEncoding(header: string | undefined, asset: CapturedAsset): "gzip" | "br" | "identity" | undefined {
  if (!header?.trim()) return "identity";
  const q = new Map<string, number>();
  for (const item of header.split(",")) {
    const [rawName, ...params] = item.trim().toLowerCase().split(";"), name = rawName?.trim(); if (!name) continue;
    let weight = 1; for (const p of params) { const [k, v] = p.trim().split("="); if (k === "q") weight = v && /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(v) ? Number(v) : 0; }
    q.set(name, weight);
  }
  const wc = q.get("*"), id = q.get("identity") ?? (wc === 0 ? 0 : 1);
  let sel: "gzip" | "br" | "identity" | undefined = id > 0 ? "identity" : undefined, best = q.get("identity") ?? 0;
  for (const enc of ["br", "gzip"] as const) { const w = q.get(enc) ?? wc ?? 0; if (asset[enc] && w > 0 && w > best) { sel = enc; best = w; } }
  return sel;
}
function failure(res: ServerResponse, status: number): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(JSON.stringify({ error: { code: status === 404 ? "NOT_FOUND" : "HOST_REQUEST_REJECTED" } }));
}
export async function createProductionRequestHandler(options: ProductionApplicationHostOptions, isClosing: () => boolean = () => false): Promise<(req: IncomingMessage, res: ServerResponse) => void> {
  const config = parseProductionRuntimeConfiguration(options.configuration, options.privateStage), api = options.api;
  if (typeof api?.close !== "function" || typeof api?.app?.routing !== "function" || api.app.server.listening || api.trustedOrigin !== config.publicOrigin) throw new TypeError("Explicit non-listening application with the exact public origin required");
  const routing = api.app.routing.bind(api.app), hosts = new Set(config.http.acceptedHosts), entry = config.assets.entry, assets = await captureBuild(config.assets.root, entry);
  const health = Buffer.from(JSON.stringify({ status: "HOST_ALIVE", databaseChecked: false, apiBase: "/api", ...config.build })), log = hostLog(options.writeLog);
  const readiness = createReadinessProbe(signal => typeof api.readiness === "function" ? api.readiness(signal) : Promise.resolve(false), isClosing);
  return (req, res) => {
    const raw = req.url, requestId = randomUUID(), started = performance.now(), diagnostic = createRequestDiagnostic(req, requestId); let recorded = false;
    const route = typeof raw === "string" && (raw === "/api" || raw.startsWith("/api/")) ? "API" : typeof raw === "string" && /^\/(?:healthz|readyz)(?:\?|$)/.test(raw) ? "HEALTH" : "STATIC";
    const ended = (reason: "COMPLETED" | "CLIENT_CLOSED") => {
      if (recorded) return; recorded = true;
      log({ requestId, route, operation: diagnostic.operation, phase: "REQUEST_END", routeTemplate: diagnostic.routeTemplate, stage: reason === "COMPLETED" ? "COMPLETE" : diagnostic.stage, errorCode: diagnostic.errorCode ?? (res.statusCode === 404 ? "NOT_FOUND" : res.statusCode >= 500 ? "INTERNAL_ERROR" : null), ...(diagnostic.readFacts ? { readFacts: diagnostic.readFacts } : {}), failureStage: diagnostic.failureStage, poolRejections: diagnostic.poolRejections, admissionRejections: diagnostic.admissionRejections, status: Number.isInteger(res.statusCode) && res.statusCode >= 100 && res.statusCode <= 599 ? res.statusCode : 0, durationMs: Math.min(2147483647, Math.max(0, Math.round(performance.now() - started))), reason });
    };
    if (typeof res.once === "function") { res.once("finish", () => ended("COMPLETED")); res.once("close", () => ended(res.writableEnded ? "COMPLETED" : "CLIENT_CLOSED")); }
    if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//") || /[\\\x00-\x1f\x7f]/.test(raw) || !hosts.has(req.headers.host ?? "")) return failure(res, 400);
    res.setHeader?.("x-naijue-build", config.build.buildId);
    if (isClosing() && raw.split("?", 1)[0] !== "/healthz") return failure(res, 503);
    if (raw === "/api" || raw.startsWith("/api/") || raw.startsWith("/api?")) { req.url = raw.slice(4) || "/"; if (req.url.startsWith("?")) req.url = "/" + req.url; withRequestDiagnostic(diagnostic, () => routing(req, res)); return; }
    if (req.method !== "GET" && req.method !== "HEAD") return failure(res, 405);
    const pathname = raw.split("?", 1)[0]!;
    if (pathname === "/healthz") { res.writeHead(200, { "content-type": "application/json; charset=utf-8", "content-length": health.byteLength, "cache-control": "no-store", "x-content-type-options": "nosniff" }); res.end(req.method === "HEAD" ? undefined : health); return; }
    if (pathname === "/readyz") {
      const send = (ready: boolean): void => { if (req.destroyed || res.destroyed || res.writableEnded) return; const p = Buffer.from(JSON.stringify({ status: ready && !isClosing() ? "READY" : "NOT_READY" })); res.writeHead(ready && !isClosing() ? 200 : 503, { "content-type": "application/json; charset=utf-8", "content-length": p.length, "cache-control": "no-store" }); res.end(req.method === "HEAD" ? undefined : p); };
      if (typeof api.readiness !== "function") { send(false); return; }
      const c = new AbortController(), abort = () => c.abort(); req.once?.("aborted", abort); res.once?.("close", abort);
      void readiness(c.signal).then(send, () => send(false)).catch(() => { if (!res.destroyed) res.destroy(); }).finally(() => { req.removeListener?.("aborted", abort); res.removeListener?.("close", abort); }); return;
    }
    let name: string; try { name = pathname === "/" ? entry : pathname.startsWith("/assets/") ? decodeURIComponent(pathname.slice(8)) : ""; } catch { return failure(res, 400); }
    const buildPrefix = `${config.build.buildId}/`; if (pathname.startsWith("/assets/") && name.startsWith(buildPrefix)) name = name.slice(buildPrefix.length);
    const asset = safeRelative(name) ? assets.get(name) : undefined; if (!asset) return failure(res, 404);
    const enc = selectEncoding(req.headers["accept-encoding"], asset);
    if (!enc) { res.writeHead(406, { vary: "Accept-Encoding", "content-length": 0, "cache-control": "no-store", "x-content-type-options": "nosniff" }); res.end(); return; }
    const bytes = enc === "identity" ? asset.bytes : asset[enc]!, imm = /\.(?:js|css)$/i.test(name) && pathname === `/assets/${buildPrefix}${name}`;
    res.writeHead(200, { "content-type": asset.type, "content-length": bytes.byteLength, vary: "Accept-Encoding", ...(enc === "identity" ? {} : { "content-encoding": enc }), "cache-control": imm ? "public,max-age=31536000,immutable" : "no-store", "x-content-type-options": "nosniff" });
    res.end(req.method === "HEAD" ? undefined : bytes);
  };
}
async function closeListener(server: Server | undefined, sockets: ReadonlySet<Duplex>, drainMs: number): Promise<void> {
  if (!server) return;
  const stopped = new Promise<void>((res, rej) => server.close(e => e && (e as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING" ? rej(e) : res()));
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_r, rej) => { const sched = (rem: number) => { const iv = Math.min(rem, 2_147_483_647); timer = setTimeout(() => { if (rem > iv) { sched(rem - iv); return; } for (const s of sockets) s.destroy(); rej(new Error("Production request drain deadline exceeded; request outcomes may require original-key recovery")); }, iv); timer.unref(); }; sched(drainMs); });
  try { await Promise.race([stopped, deadline]); } finally { if (timer) clearTimeout(timer); }
}
export async function startProductionApplicationHost(options: ProductionApplicationHostOptions): Promise<ProductionApplicationHost> {
  const log = hostLog(options.writeLog), apiClose = typeof options?.api?.close === "function" ? options.api.close.bind(options.api) : undefined, sockets = new Set<Duplex>();
  let drainMs = 0, server: Server | undefined, closing: Promise<void> | undefined;
  const close = (): Promise<void> => closing ??= (async () => {
    const errs: unknown[] = [], started = performance.now(), requestId = randomUUID();
    log({ requestId, route: "HOST", operation: "CLOSE", phase: "DRAIN_START", status: 503, durationMs: 0, reason: "DRAIN_REQUESTED" });
    try { await closeListener(server, sockets, drainMs); } catch (e) { errs.push(e); }
    try { await apiClose?.(); } catch (e) { errs.push(e); }
    log({ requestId, route: "HOST", operation: "CLOSE", phase: "DRAIN_END", status: errs.length ? 503 : 200, durationMs: Math.min(2147483647, Math.max(0, Math.round(performance.now() - started))), reason: errs.length ? "CLEANUP_FAILED_OUTCOME_UNKNOWN" : "CLEANUP_COMPLETE" });
    if (errs.length) throw new AggregateError(errs, "Production listener/API shutdown failed");
  })();
  try {
    const config = parseProductionRuntimeConfiguration(options.configuration, options.privateStage), p = config.postgres;
    drainMs = Math.max(config.inventoryOutputSpool?.maxDurationMs ?? 0, PRODUCT_IMAGE_CODEC_LIMITS.processingSecondsMax * 1000, p.queryTimeoutMillis) + p.acquisitionTimeoutMillis + p.disposeGraceMillis + p.disposeTimeoutMillis;
    const handle = await createProductionRequestHandler({ ...options, configuration: config }, () => closing !== undefined);
    server = createServer({ maxHeaderSize: 16_384 }, handle);
    server.requestTimeout = 30_000; server.headersTimeout = 10_000; server.keepAliveTimeout = 1_000;
    server.on("connection", s => { sockets.add(s); s.once("close", () => sockets.delete(s)); });
    const l = server;
    await new Promise<void>((res, rej) => { const fail = (e: Error) => { l.off("listening", ready); rej(e); }, ready = () => { l.off("error", fail); res(); }; l.once("error", fail); l.once("listening", ready); l.listen(config.http.port, config.http.host); });
    return Object.freeze({ publicOrigin: config.publicOrigin, close });
  } catch (e) { try { await close(); } catch (c) { throw new AggregateError([e, c], "Production startup and cleanup failed"); } throw e; }
}
