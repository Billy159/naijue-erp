import { constants, type ReadStream } from "node:fs";
import { open, lstat, realpath, unlink, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { InventoryQueryDependencies } from "../../../packages/application/src/inventory-query-contracts.ts";
import { checkedInventoryActor, createInventoryQueryService } from "../../../packages/application/src/inventory-query-service.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import { rejectInventoryInput } from "../../../packages/application/src/inventory-query-validation.ts";
import { hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export type InventoryAuthenticationInput = HttpAuthenticationInput;
export interface InventoryHttpOptions {
  readonly authenticate: (input: InventoryAuthenticationInput) => Promise<ActorContext | null>;
  readonly dependencies: InventoryQueryDependencies;
  readonly outputSpool?: InventoryOutputSpoolOptions;
}
export interface InventoryOutputSpoolOptions {
  readonly directory: string; readonly maxBytes: number; readonly maxConcurrent: number; readonly maxDurationMs: number;
}
function* outputJsonParts(value: unknown): Generator<string> {
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) { yield JSON.stringify(value); return; }
  if (Array.isArray(value)) { yield "["; for (let i = 0; i < value.length; i++) { if (i) yield ","; yield* outputJsonParts(value[i]); } yield "]"; return; }
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    yield "{"; let first = true; for (const [key, item] of Object.entries(value as Record<string, unknown>)) { if (!first) yield ","; first = false; yield JSON.stringify(key); yield ":"; yield* outputJsonParts(item); } yield "}"; return;
  }
  throw new DomainError("INVENTORY_INTEGRITY_FAILED", "Inventory output contains an invalid frame value");
}
const statuses: Readonly<Record<string, number>> = {
  INVALID_INVENTORY_INPUT: 400, FORBIDDEN: 403, INVENTORY_NOT_READY: 503, INVENTORY_READ_ABORTED: 408, INVENTORY_READ_TOO_LARGE: 503,
};
const domainMessages: Readonly<Record<string, string>> = {
  INVALID_INVENTORY_INPUT: "Inventory read parameters rejected", FORBIDDEN: "Access denied",
  INVENTORY_NOT_READY: "Inventory facts are not ready for this read", INVENTORY_READ_ABORTED: "Inventory read is no longer active",
  INVENTORY_READ_TOO_LARGE: "Complete inventory output exceeds the configured resource limit",
};
export function createInventoryHttpPlugin(options: InventoryHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Inventory HTTP requires explicit trusted authentication");
  const authenticate = options.authenticate, service = createInventoryQueryService(options.dependencies);
  const outputSpool = options.outputSpool === undefined ? undefined : Object.freeze({ ...options.outputSpool });
  if (outputSpool && (!isAbsolute(outputSpool.directory) || !Number.isSafeInteger(outputSpool.maxBytes) || outputSpool.maxBytes <= 0
    || !Number.isSafeInteger(outputSpool.maxConcurrent) || outputSpool.maxConcurrent !== 1
    || !Number.isSafeInteger(outputSpool.maxDurationMs) || outputSpool.maxDurationMs <= 0 || outputSpool.maxDurationMs > 2147483647))
    throw new TypeError("Inventory output requires explicit bounded private spool settings");
  let activeOutputs = 0;
  return async function inventoryHttp(app) {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate, mapActor: checkedInventoryActor, abortSignal: true, statuses,
      authFailureMessage: "Trusted inventory authentication failed",
      missingContextMessage: "Missing trusted inventory request context",
      domainErrorMessage: code => domainMessages[code] ?? "Inventory read rejected",
      internalErrorMessage: "The inventory read could not be completed",
    });
    for (const [url, read] of [["/inventory/query", service.readInventory], ["/inventory/candidates/query", service.readCandidates]] as const) {
      app.post(url, { bodyLimit: 65_536 }, async (request, reply) => {
        if (hasUnexpectedQuery(request.query)) rejectInventoryInput();
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        const { actor, controller } = getContext(request);
        const view = request.headers["x-naijue-inventory-view"];
        if (view !== undefined && (url !== "/inventory/query" || (view !== "page" && view !== "total"))) rejectInventoryInput();
        if (url === "/inventory/query") reply.header("Vary", "X-Naijue-Inventory-View");
        const selected = view === "page" ? service.readPage : view === "total" ? service.readTotal : read;
        const snapshot = await selected(actor, request.body, controller.signal);
        return reply.header("X-Inventory-Read-Reference", snapshot.readReference).header("X-Inventory-Readiness", snapshot.readiness).send(snapshot.data);
      });
    }
    app.post("/inventory/output/query", { bodyLimit: 65_536 }, async (request, reply) => {
      if (hasUnexpectedQuery(request.query)) rejectInventoryInput();
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const state = getContext(request), actor = state.actor;
      if (!outputSpool || activeOutputs >= outputSpool.maxConcurrent) throw new DomainError("INVENTORY_NOT_READY", "Complete output resources are unavailable");
      const active = () => { if (state.controller.signal.aborted) throw new DomainError("INVENTORY_READ_ABORTED", "Inventory output is no longer active"); };
      active(); activeOutputs++;
      let file: FileHandle | undefined, filePath: string | undefined, stream: ReadStream | undefined, cleanupPromise: Promise<void> | undefined;
      const abortedOutput = () => {
        const error = new DomainError("INVENTORY_READ_ABORTED", "Inventory output is no longer active");
        stream?.destroy(error); if (stream && !reply.raw.writableFinished) reply.raw.destroy();
      };
      const timer = setTimeout(() => state.controller.abort(), outputSpool.maxDurationMs); timer.unref();
      const cleanup = (): Promise<void> => cleanupPromise ??= (async () => {
        clearTimeout(timer); state.controller.signal.removeEventListener("abort", abortedOutput);
        try { stream?.destroy(); if (file) await file.close(); }
        finally { try { if (file && filePath) await unlink(filePath); } finally { activeOutputs--; state.cleanup(); } }
      })();
      state.extraCleanup = cleanup; state.controller.signal.addEventListener("abort", abortedOutput, { once: true });
      try {
        const directory = resolve(outputSpool.directory);
        let stat: Awaited<ReturnType<typeof lstat>>, actualDirectory: string;
        try { stat = await lstat(directory); actualDirectory = await realpath(directory); }
        catch (error) {
          if (["ENOENT", "ENOTDIR", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new DomainError("INVENTORY_NOT_READY", "Private output directory is unavailable");
          throw error;
        }
        if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || actualDirectory !== directory
          || typeof process.getuid === "function" && stat.uid !== process.getuid()) throw new DomainError("INVENTORY_NOT_READY", "Private output directory is unavailable");
        active(); filePath = join(directory, `inventory-${randomUUID()}.ndjson`);
        file = await open(filePath, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        active(); const target = file; let bytes = 0, pending = "", pendingBytes = 0, reference: string | undefined, complete = false;
        const flush = async () => { active(); if (pending) { await target.writeFile(Buffer.from(pending)); pending = ""; pendingBytes = 0; } active(); };
        for await (const frame of service.readOutput(actor, request.body, state.controller.signal)) {
          active(); if (reference === undefined) { if (frame.kind !== "summary") throw Error("Inventory output summary is unavailable"); reference = frame.readReference; }
          for (const part of (function* () { yield* outputJsonParts(frame); yield "\n"; })()) {
            const length = Buffer.byteLength(part);
            if (bytes + length > outputSpool.maxBytes) throw new DomainError("INVENTORY_READ_TOO_LARGE", "Complete inventory output exceeds its private resource bound");
            if (pendingBytes + length > 65_536) await flush();
            bytes += length; pending += part; pendingBytes += length;
          }
          if (frame.kind === "complete") complete = true;
        }
        if (!reference || !complete) throw Error("Complete inventory output is unavailable");
        await flush(); await target.sync(); active();
        const storedBytes = (await target.stat()).size; active();
        if (storedBytes !== bytes) throw Error("Complete inventory output bytes are unavailable");
        stream = target.createReadStream({ start: 0, end: bytes - 1, autoClose: false, highWaterMark: 65_536 });
        stream.once("close", () => { void cleanup().catch(error => request.log.error({ err: error }, "Inventory output cleanup failed")); });
        return reply.header("X-Inventory-Read-Reference", reference).header("X-Inventory-Readiness", "ready").type("application/x-ndjson").send(stream);
      } catch (error) {
        try { await cleanup(); } catch (cleanupError) { throw new AggregateError([error, cleanupError], "Inventory output and cleanup failed"); }
        throw error;
      }
    });
  };
}
