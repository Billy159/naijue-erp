import { createRequestDiagnostic, withRequestDiagnostic } from './request-diagnostics.ts';
import { createReadinessProbe } from './readiness-probe.ts';
import { permitsRoot645Api, permitsRoot645DocumentApi } from './root645-acceptance.ts';
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { PRODUCT_IMAGE_CODEC_LIMITS } from "../../../adapters/media/src/sharp-product-image-codec.ts";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gzip, brotliCompress, constants } from "node:zlib";
import type { PostgresApplicationApi } from "./postgres-read-api.ts";
import { parseProductionRuntimeConfiguration } from "./production-provider-composition.ts";
import { productionRuntime26HostConfiguration } from "./production-provider-composition.ts";
import { productionRuntime26R3HostConfiguration, productionRuntime26R2HostConfiguration } from "./production-provider-composition.ts";
import type { ProductionRuntimeConfiguration, ProductionRuntime26Configuration, ProductionRuntime26R2Configuration, ProductionRuntime26R3Configuration } from "./production-provider-composition.ts";

export interface ProductionApplicationHostOptions { readonly api: PostgresApplicationApi; readonly configuration: ProductionRuntimeConfiguration; readonly writeLog?: (line: string) => void; readonly privateStage?: true | "root645" | "root645-documents" }
export interface ProductionApplicationHost { readonly publicOrigin: string; close(): Promise<void> }
/** One bounded, nonblocking JSON-line emitter. Backpressure drops events, never queues business data. */
function hostLog(write?: (line: string) => void) {
  let window = performance.now(), emitted = 0, dropped = 0;
  return (record: {requestId: string; route: "API" | "HEALTH" | "STATIC" | "HOST"; operation: "READ" | "WRITE" | "CLOSE";
    phase: "REQUEST_END" | "DRAIN_START" | "DRAIN_END"; status: number; durationMs: number;
    readFacts?:ReturnType<typeof createRequestDiagnostic>["readFacts"];routeTemplate?:string;stage?:string;errorCode?:string|null;failureStage?:string|null;poolRejections?:number;admissionRejections?:number;
    reason: "DRAIN_REQUESTED" | "COMPLETED" | "CLIENT_CLOSED" | "CLEANUP_COMPLETE" | "CLEANUP_FAILED_OUTCOME_UNKNOWN"}): void => {
    const now=performance.now();if(now-window>=1000){window=now;emitted=0;}
    if(emitted>=128 || (!write && process.stdout.writableNeedDrain)){dropped=Math.min(2147483647,dropped+1);return;}
    const line=JSON.stringify({...record,dropCount:dropped})+"\n";if(Buffer.byteLength(line)>1024){dropped=Math.min(2147483647,dropped+1);return;}emitted++;
    try{if(write)write(line);else process.stdout.write(line,()=>{});dropped=0;}catch{/* A failed operational sink must not alter a business response. */}
  };
}
const forbidden = (name: string): boolean => name.startsWith(".")
  || /^(?:source(?:[-_.].*)?|incoming(?:[-_.].*)?|provenance(?:[-_.].*)?|metafile(?:[-_.].*)?)$/i.test(name)
  || /(?:^|[-_.])(?:keys?|private|secrets?|pem|crt|cert)(?:[-_.]|$)/i.test(name);
const mime: Readonly<Record<string, string>> = Object.freeze({ ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2" });
function safeRelative(value: string, directory = false): boolean {
  const segments = value.split("/");
  // This emitted public directory is not a source tree. Permit only traversal
  // of that exact root directory and its direct compiled CSS files.
  const compiledStyles = segments[0] === "source-styles" && (directory ? segments.length === 1
    : segments.length === 2 && path.extname(segments[1]!) === ".css");
  // The trusted emitted graph also has this compiled helper chunk. Keep the
  // exception to its exact two-segment esbuild hashed JS shape; source trees,
  // other source-prefixed names and source maps remain forbidden.
  const compiledSourceHelper = !directory && segments.length === 2 && segments[0] === "chunks"
    && /^source-helpers-[A-Z0-9]{8}\.js$/.test(segments[1]!);
  return value.length > 0 && value.length < 2048 && !/[\\\x00-\x1f\x7f]/.test(value)
    && segments.every((segment, index) => segment.length > 0 && segment !== "." && segment !== ".."
      && (!forbidden(segment) || index === 0 && compiledStyles || index === 1 && compiledSourceHelper));
}
/** Same bounded public-output boundary as the local HTTPS host. The reverse proxy
 * serves no source tree: only these captured emitted bytes can leave this host. */
interface CapturedAsset { readonly bytes: Buffer; readonly type: string; readonly gzip?: Buffer; readonly br?: Buffer }
const gzipAsset = promisify(gzip), brotliAsset = promisify(brotliCompress);
// Encode captured public JS/CSS once at startup, never on the request path.
async function captureBuild(root: string, entry: string): Promise<ReadonlyMap<string, CapturedAsset>> {
  if (!path.isAbsolute(root) || path.resolve(root) !== root || !safeRelative(entry) || /synthetic|fixture|harness/i.test(entry)
    || path.extname(entry) !== ".html" || await realpath(root) !== root)
    throw new TypeError("Explicit canonical build directory and public HTML entry required");
  for (let parent = root; ; parent = path.dirname(parent)) {
    if ((await lstat(parent)).isSymbolicLink() || /^(?:source(?:[-_.].*)?|incoming(?:[-_.].*)?|provenance(?:[-_.].*)?)$/i.test(path.basename(parent)))
      throw new TypeError("Build ancestors cannot be links or source/provenance locations");
    if (parent === path.dirname(parent)) break;
  }
  const result = new Map<string, CapturedAsset>(); let total = 0, files = 0, entries = 0;
  async function walk(directory: string, prefix: string, depth: number): Promise<void> {
    if (depth > 16) throw new TypeError("Build exceeds directory depth limit");
    for (const item of await readdir(directory, { withFileTypes: true })) {
      if (++entries > 8192) throw new TypeError("Build exceeds directory entry limit");
      const absolute = path.join(directory, item.name), relative = prefix + item.name, stat = await lstat(absolute);
      if (stat.isSymbolicLink()) throw new TypeError("Build output may not contain symbolic links");
      if (!safeRelative(relative, stat.isDirectory())) continue;
      if (stat.isDirectory()) { await walk(absolute, relative + "/", depth + 1); continue; }
      const type = mime[path.extname(relative).toLowerCase()];
      if (!stat.isFile() || !type) continue;
      if (++files > 2048 || stat.size > 16 * 1024 * 1024 || total + stat.size > 64 * 1024 * 1024) throw new TypeError("Build exceeds public asset limits");
      if (await realpath(absolute) !== absolute) throw new TypeError("Build files must be canonical");
      const bytes = await readFile(absolute); total += bytes.byteLength;
      if (bytes.byteLength !== stat.size || total > 64 * 1024 * 1024) throw new TypeError("Build changed during capture");
      if (/\.(?:js|css)$/i.test(relative)) {
        const gz = await gzipAsset(bytes);
        const br = await brotliAsset(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
        result.set(relative, Object.freeze({ bytes, type,
          ...(gz.length < bytes.length ? { gzip: gz } : {}), ...(br.length < bytes.length ? { br } : {}) }));
      } else result.set(relative, Object.freeze({ bytes, type }));
    }
  }
  await walk(root, "", 0);
  if (!result.has(entry)) throw new TypeError("The configured actual build HTML entry is unavailable");
  return result;
}
function selectEncoding(header: string | undefined, asset: CapturedAsset): "gzip" | "br" | "identity" | undefined {
  if (!header?.trim()) return "identity";
  const qualities = new Map<string, number>();
  for (const item of header.split(",")) {
    const [rawName, ...parameters] = item.trim().toLowerCase().split(";");
    const name = rawName?.trim();
    if (!name) continue;
    let quality = 1;
    for (const parameter of parameters) {
      const [key, value] = parameter.trim().split("=");
      if (key === "q") quality = value && /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(value) ? Number(value) : 0;
    }
    qualities.set(name, quality);
  }
  const wildcard = qualities.get("*");
  // Identity is acceptable by default; explicit preferences can outrank it.
  const identity = qualities.get("identity") ?? (wildcard === 0 ? 0 : 1);
  let selected: "gzip" | "br" | "identity" | undefined = identity > 0 ? "identity" : undefined;
  let best = qualities.get("identity") ?? 0;
  for (const encoding of ["br", "gzip"] as const) {
    const quality = qualities.get(encoding) ?? wildcard ?? 0;
    if (asset[encoding] && quality > 0 && quality > best) { selected = encoding; best = quality; }
  }
  return selected;
}
function failure(response: ServerResponse, status: number): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  response.end(JSON.stringify({ error: { code: status === 404 ? "NOT_FOUND" : "HOST_REQUEST_REJECTED" } }));
}
/** Prepare without opening a socket; also permits protocol checks of the exact
 * production handler. Ownership of API shutdown belongs to start below/caller. */
export async function createProductionRequestHandler(options: ProductionApplicationHostOptions,
  isClosing: () => boolean = () => false): Promise<(request: IncomingMessage, response: ServerResponse) => void> {
  const config = parseProductionRuntimeConfiguration(options.configuration, options.privateStage), api = options.api;
  if (typeof api?.close !== "function" || typeof api?.app?.routing !== "function" || api.app.server.listening
    || api.trustedOrigin !== config.publicOrigin) throw new TypeError("Explicit non-listening application with the exact public origin required");
  const routing = api.app.routing.bind(api.app), hosts = new Set(config.http.acceptedHosts), entry = config.assets.entry;
  const assets = await captureBuild(config.assets.root, entry);
  const health = Buffer.from(JSON.stringify({ status: "HOST_ALIVE", databaseChecked: false, apiBase: "/api", ...config.build }));
  const log=hostLog(options.writeLog);
  const readiness = createReadinessProbe(signal => typeof api.readiness === 'function' ? api.readiness(signal) : Promise.resolve(false), isClosing);
  return (request, response) => {
    const raw = request.url;
    const requestId=randomUUID(),started=performance.now();let recorded=false;
    const diagnostic=createRequestDiagnostic(request,requestId);
    const route=typeof raw==="string" && (raw==="/api" || raw.startsWith("/api/")) ? "API" : typeof raw==="string" && /^\/(?:healthz|readyz)(?:\?|$)/.test(raw) ? "HEALTH" : "STATIC";
    const ended=(reason:"COMPLETED"|"CLIENT_CLOSED")=>{if(recorded)return;recorded=true;
      log({requestId,route,operation:diagnostic.operation,phase:"REQUEST_END",routeTemplate:diagnostic.routeTemplate,
        stage:reason==='COMPLETED'?'COMPLETE':diagnostic.stage,errorCode:diagnostic.errorCode??(response.statusCode===404?'NOT_FOUND':response.statusCode>=500?'INTERNAL_ERROR':null),
        ...(diagnostic.readFacts ? {readFacts:diagnostic.readFacts} : {}),
        failureStage:diagnostic.failureStage,poolRejections:diagnostic.poolRejections,admissionRejections:diagnostic.admissionRejections,
        status:Number.isInteger(response.statusCode)&&response.statusCode>=100&&response.statusCode<=599?response.statusCode:0,
        durationMs:Math.min(2147483647,Math.max(0,Math.round(performance.now()-started))),reason});};
    if(typeof response.once==="function"){response.once("finish",()=>ended("COMPLETED"));response.once("close",()=>ended(response.writableEnded?"COMPLETED":"CLIENT_CLOSED"));}
    // Proxy headers are deliberately ignored. The trusted origin is configuration,
    // and accepted Host values must be supplied by the deployment owner.

    if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//") || /[\\\x00-\x1f\x7f]/.test(raw)
      || !hosts.has(request.headers.host ?? "")) return failure(response, 400);
    response.setHeader?.("x-naijue-build", config.build.buildId);
    if (isClosing() && raw.split("?",1)[0] !== "/healthz") return failure(response, 503);
    if (raw === "/api" || raw.startsWith("/api/") || raw.startsWith("/api?")) {
      if (options.privateStage === "root645" && !permitsRoot645Api(request.method, raw)) return failure(response, 404);
      if (options.privateStage === "root645-documents" && !permitsRoot645DocumentApi(request.method, raw)) return failure(response, 404);
      request.url = raw.slice(4) || "/"; if (request.url.startsWith("?")) request.url = "/" + request.url;
      withRequestDiagnostic(diagnostic,()=>routing(request, response)); return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") return failure(response, 405);
    const pathname = raw.split("?", 1)[0]!;
    if (pathname === "/healthz") {
      response.writeHead(200, { "content-type": "application/json; charset=utf-8", "content-length": health.byteLength, "cache-control": "no-store", "x-content-type-options": "nosniff" });
      response.end(request.method === "HEAD" ? undefined : health); return;
    }
    if (pathname === "/readyz") {
      const send = (ready: boolean): void => {
        if (request.destroyed || response.destroyed || response.writableEnded) return;
        const payload = Buffer.from(JSON.stringify({ status: ready && !isClosing() ? "READY" : "NOT_READY" }));
        response.writeHead(ready && !isClosing() ? 200 : 503,{"content-type":"application/json; charset=utf-8","content-length":payload.length,"cache-control":"no-store"});
        response.end(request.method === "HEAD" ? undefined : payload);
      };
      if (typeof api.readiness !== "function") { send(false); return; }
      const controller = new AbortController();
      const abort = () => controller.abort();
      request.once?.('aborted', abort); response.once?.('close', abort);
      void readiness(controller.signal).then(send,()=>send(false)).catch(()=>{ if (!response.destroyed) response.destroy(); }).finally(()=>{
        request.removeListener?.('aborted',abort);response.removeListener?.('close',abort);
      }); return;
    }
    let name: string;
    try { name = pathname === "/" ? entry : pathname.startsWith("/assets/") ? decodeURIComponent(pathname.slice(8)) : ""; }
    catch { return failure(response, 400); }
    const buildPrefix = `${config.build.buildId}/`;
    if (pathname.startsWith("/assets/") && name.startsWith(buildPrefix)) name = name.slice(buildPrefix.length);
    if (!safeRelative(name)) return failure(response, 404);
    const asset = assets.get(name); if (!asset) return failure(response, 404);
    const encoding = selectEncoding(request.headers["accept-encoding"], asset);
    if (!encoding) {
      response.writeHead(406, { "vary": "Accept-Encoding", "content-length": 0, "cache-control": "no-store", "x-content-type-options": "nosniff" });
      response.end(); return;
    }
    const bytes = encoding === "identity" ? asset.bytes : asset[encoding]!;
    const immutable = /\.(?:js|css)$/i.test(name) && pathname === `/assets/${buildPrefix}${name}`;
    response.writeHead(200, { "content-type": asset.type, "content-length": bytes.byteLength, "vary": "Accept-Encoding",
      ...(encoding === "identity" ? {} : { "content-encoding": encoding }),
      "cache-control": immutable ? "public,max-age=31536000,immutable" : "no-store", "x-content-type-options": "nosniff" });
    response.end(request.method === "HEAD" ? undefined : bytes);
  };
}
async function closeListener(server: Server | undefined, sockets: ReadonlySet<Duplex>, drainMs: number): Promise<void> {
  if (!server) return;
  const stopped = new Promise<void>((resolve, reject) => server.close(error => {
    if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") reject(error); else resolve();
  }));
  // Operation budget, then configured acquisition/disposal allowance; requestTimeout only bounds incoming bytes.
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    // Node treats timer delays above its signed 32-bit limit as 1 ms.
    const schedule = (remaining: number): void => {
      const interval = Math.min(remaining, 2_147_483_647);
      timer = setTimeout(() => {
        if (remaining > interval) { schedule(remaining - interval); return; }
        for (const socket of sockets) socket.destroy();
        reject(new Error("Production request drain deadline exceeded; request outcomes may require original-key recovery"));
      }, interval);
      timer.unref();
    };
    schedule(drainMs);
  });
  try { await Promise.race([stopped,deadline]); } finally { if(timer)clearTimeout(timer); }
}
/** Internal container HTTP only. C must keep port 3000 off public bindings and
 * terminate HTTPS on the approved existing proxy. No X-Forwarded trust, migrations
 * or automatic database discovery. Takes API ownership even if startup fails. */
export async function startProductionApplicationHost(options: ProductionApplicationHostOptions): Promise<ProductionApplicationHost> {
  const log=hostLog(options.writeLog);
  const apiClose = typeof options?.api?.close === "function" ? options.api.close.bind(options.api) : undefined;
  let drainMs = 0; // No listener exists until configuration has supplied resource budgets.
  let server: Server | undefined, closing: Promise<void> | undefined; const sockets = new Set<Duplex>();
  const close = (): Promise<void> => closing ??= (async () => {
    const errors: unknown[] = [],started=performance.now(),requestId=randomUUID();
    log({requestId,route:"HOST",operation:"CLOSE",phase:"DRAIN_START",status:503,durationMs:0,reason:"DRAIN_REQUESTED"});
    try { await closeListener(server, sockets, drainMs); } catch (error) { errors.push(error); }
    try { await apiClose?.(); } catch (error) { errors.push(error); }
    log({requestId,route:"HOST",operation:"CLOSE",phase:"DRAIN_END",status:errors.length?503:200,
      durationMs:Math.min(2147483647,Math.max(0,Math.round(performance.now()-started))),reason:errors.length?"CLEANUP_FAILED_OUTCOME_UNKNOWN":"CLEANUP_COMPLETE"});
    if (errors.length) throw new AggregateError(errors, "Production listener/API shutdown failed");
  })();
  try {
    const config = parseProductionRuntimeConfiguration(options.configuration, options.privateStage);
    const p = config.postgres;
    drainMs = Math.max(config.inventoryOutputSpool?.maxDurationMs ?? 0,
      PRODUCT_IMAGE_CODEC_LIMITS.processingSecondsMax * 1000, p.queryTimeoutMillis)
      + p.acquisitionTimeoutMillis + p.disposeGraceMillis + p.disposeTimeoutMillis;

    const handle = await createProductionRequestHandler({ ...options, configuration: config }, () => closing !== undefined);
    server = createServer({ maxHeaderSize: 16_384 }, handle);
    server.requestTimeout = 30_000; server.headersTimeout = 10_000; server.keepAliveTimeout = 1_000;
    server.on("connection", socket => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
    const listener = server;
    await new Promise<void>((resolve, reject) => {
      const fail = (error: Error) => { listener.off("listening", ready); reject(error); };
      const ready = () => { listener.off("error", fail); resolve(); };
      listener.once("error", fail); listener.once("listening", ready); listener.listen(config.http.port, config.http.host);
    });
    return Object.freeze({ publicOrigin: config.publicOrigin, close });
  } catch (error) {
    try { await close(); } catch (cleanup) { throw new AggregateError([error, cleanup], "Production startup and cleanup failed"); }
    throw error;
  }
}

export interface ProductionRuntime26ApplicationHostOptions { readonly api: PostgresApplicationApi; readonly configuration: ProductionRuntime26Configuration }
/** Explicit successor adapter reuses the original host's captured public output
 * and request boundary. Private review metadata is never a public asset/health field. */
export async function createProductionRuntime26RequestHandler(options: ProductionRuntime26ApplicationHostOptions,
  isClosing: () => boolean = () => false): Promise<(request: IncomingMessage, response: ServerResponse) => void> {
  return createProductionRequestHandler({ api: options.api, configuration: productionRuntime26HostConfiguration(options.configuration) }, isClosing);
}
export async function startProductionRuntime26ApplicationHost(options: ProductionRuntime26ApplicationHostOptions): Promise<ProductionApplicationHost> {
  let configuration: ProductionRuntimeConfiguration;
  try { configuration = productionRuntime26HostConfiguration(options.configuration); }
  catch (error) {
    try { await options?.api?.close(); } catch (cleanup) { throw new AggregateError([error, cleanup], "Exact26 host configuration and API cleanup failed"); }
    throw error;
  }
  return startProductionApplicationHost({ api: options.api, configuration });
}

export interface ProductionRuntime26R2ApplicationHostOptions { readonly api: PostgresApplicationApi; readonly configuration: ProductionRuntime26R2Configuration }
export async function createProductionRuntime26R2RequestHandler(options: ProductionRuntime26R2ApplicationHostOptions,
  isClosing: () => boolean = () => false): Promise<(request: IncomingMessage, response: ServerResponse) => void> {
  return createProductionRequestHandler({ api: options.api, configuration: productionRuntime26R2HostConfiguration(options.configuration) }, isClosing);
}
export async function startProductionRuntime26R2ApplicationHost(options: ProductionRuntime26R2ApplicationHostOptions): Promise<ProductionApplicationHost> {
  let configuration: ProductionRuntimeConfiguration;
  try { configuration = productionRuntime26R2HostConfiguration(options.configuration); }
  catch (error) {
    try { await options?.api?.close(); } catch (cleanup) { throw new AggregateError([error, cleanup], "Exact26 R2 host configuration and API cleanup failed"); }
    throw error;
  }
  return startProductionApplicationHost({ api: options.api, configuration });
}

export interface ProductionRuntime26R3ApplicationHostOptions { readonly api: PostgresApplicationApi; readonly configuration: ProductionRuntime26R3Configuration }
export async function createProductionRuntime26R3RequestHandler(options: ProductionRuntime26R3ApplicationHostOptions,
  isClosing: () => boolean = () => false): Promise<(request: IncomingMessage, response: ServerResponse) => void> {
  return createProductionRequestHandler({ api: options.api, configuration: productionRuntime26R3HostConfiguration(options.configuration) }, isClosing);
}
export async function startProductionRuntime26R3ApplicationHost(options: ProductionRuntime26R3ApplicationHostOptions): Promise<ProductionApplicationHost> {
  let configuration: ProductionRuntimeConfiguration;
  try { configuration = productionRuntime26R3HostConfiguration(options.configuration); }
  catch (error) {
    try { await options?.api?.close(); } catch (cleanup) { throw new AggregateError([error, cleanup], "Exact26 R3 host configuration and API cleanup failed"); }
    throw error;
  }
  return startProductionApplicationHost({ api: options.api, configuration });
}
