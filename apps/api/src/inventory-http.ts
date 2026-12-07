import { constants, type ReadStream } from "node:fs";
import { lstat, open, realpath, unlink, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/sales-service.ts";
import type { InventoryQueryDependencies } from "../../../packages/application/src/inventory-services.ts";
import type { InventoryLedgerQueryDependencies } from "../../../packages/application/src/inventory-services.ts";
import { createInventoryLedgerQueryService } from "../../../packages/application/src/inventory-services.ts";
import { invalidInventoryLedgerQuery, parseInventoryLedgerQuery } from "../../../packages/application/src/inventory-services.ts";
import { checkedInventoryActor, createInventoryQueryService } from "../../../packages/application/src/inventory-services.ts";
import { DomainError } from "../../../packages/domain/src/index.ts";
import { rejectInventoryInput } from "../../../packages/application/src/inventory-services.ts";
import { hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export type InventoryAuthenticationInput = HttpAuthenticationInput;
export interface InventoryOutputSpoolOptions { readonly directory: string; readonly maxBytes: number; readonly maxConcurrent: number; readonly maxDurationMs: number }
export interface InventoryHttpOptions { readonly authenticate: (input: InventoryAuthenticationInput) => Promise<ActorContext | null>; readonly dependencies: InventoryQueryDependencies; readonly outputSpool?: InventoryOutputSpoolOptions }
export interface InventoryLedgerQueryHttpOptions { readonly authenticate: (input: InventoryAuthenticationInput) => Promise<ActorContext | null>; readonly dependencies: InventoryLedgerQueryDependencies }

function serializeOutputFrame(frame: unknown): string {
  if (!frame || typeof frame !== "object" || Array.isArray(frame) || Object.getPrototypeOf(frame) !== Object.prototype) throw new DomainError("INVENTORY_INTEGRITY_FAILED", "Inventory output contains an invalid frame value");
  return JSON.stringify(frame) + "\n";
}
const statuses: Readonly<Record<string, number>> = { INVALID_INVENTORY_INPUT: 400, FORBIDDEN: 403, INVENTORY_NOT_READY: 503, INVENTORY_READ_ABORTED: 408, INVENTORY_READ_TOO_LARGE: 503 };
const domainMessages: Readonly<Record<string, string>> = { INVALID_INVENTORY_INPUT: "Inventory read parameters rejected", FORBIDDEN: "Access denied", INVENTORY_NOT_READY: "Inventory facts are not ready for this read", INVENTORY_READ_ABORTED: "Inventory read is no longer active", INVENTORY_READ_TOO_LARGE: "Complete inventory output exceeds the configured resource limit" };

export function createInventoryHttpPlugin(options: InventoryHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Inventory HTTP requires explicit trusted authentication");
  const authenticate = options.authenticate, service = createInventoryQueryService(options.dependencies);
  const outputSpool = options.outputSpool === undefined ? undefined : Object.freeze({ ...options.outputSpool });
  if (outputSpool && (!isAbsolute(outputSpool.directory) || !Number.isSafeInteger(outputSpool.maxBytes) || outputSpool.maxBytes <= 0 || !Number.isSafeInteger(outputSpool.maxConcurrent) || outputSpool.maxConcurrent < 1 || outputSpool.maxConcurrent > 8 || !Number.isSafeInteger(outputSpool.maxDurationMs) || outputSpool.maxDurationMs <= 0 || outputSpool.maxDurationMs > 2147483647)) throw new TypeError("Inventory output requires explicit bounded private spool settings");
  let activeOutputs = 0;
  return async function inventoryHttp(app) {
    const { getContext } = installAuthenticatedPlugin(app, { authenticate, mapActor: checkedInventoryActor, abortSignal: true, statuses, authFailureMessage: "Trusted inventory authentication failed", missingContextMessage: "Missing trusted inventory request context", domainErrorMessage: c => domainMessages[c] ?? "Inventory read rejected", internalErrorMessage: "The inventory read could not be completed" });
    for (const [url, read] of [["/inventory/query", service.readInventory], ["/inventory/candidates/query", service.readCandidates]] as const) {
      app.post(url, { bodyLimit: 65_536 }, async (req, rep) => {
        if (hasUnexpectedQuery(req.query)) rejectInventoryInput();
        if (!isJsonContentType(req)) return replyUnsupportedMediaType(rep);
        const { actor, controller } = getContext(req), view = req.headers["x-naijue-inventory-view"];
        if (view !== undefined && (url !== "/inventory/query" || (view !== "page" && view !== "total"))) rejectInventoryInput();
        if (url === "/inventory/query") rep.header("Vary", "X-Naijue-Inventory-View");
        const snap = await (view === "page" ? service.readPage : view === "total" ? service.readTotal : read)(actor, req.body, controller.signal);
        return rep.header("X-Inventory-Read-Reference", snap.readReference).header("X-Inventory-Readiness", snap.readiness).send(snap.data);
      });
    }
    app.post("/inventory/output/query", { bodyLimit: 65_536 }, async (req, rep) => {
      if (hasUnexpectedQuery(req.query)) rejectInventoryInput();
      if (!isJsonContentType(req)) return replyUnsupportedMediaType(rep);
      const state = getContext(req), actor = state.actor;
      if (!outputSpool || activeOutputs >= outputSpool.maxConcurrent) throw new DomainError("INVENTORY_NOT_READY", "Complete output resources are unavailable");
      const active = () => { if (state.controller.signal.aborted) throw new DomainError("INVENTORY_READ_ABORTED", "Inventory output is no longer active"); };
      active(); activeOutputs++;
      let file: FileHandle | undefined, filePath: string | undefined, stream: ReadStream | undefined, cleanupP: Promise<void> | undefined;
      const aborted = () => { stream?.destroy(new DomainError("INVENTORY_READ_ABORTED", "Inventory output is no longer active")); if (stream && !rep.raw.writableFinished) rep.raw.destroy(); };
      const timer = setTimeout(() => state.controller.abort(), outputSpool.maxDurationMs); timer.unref();
      const cleanup = (): Promise<void> => cleanupP ??= (async () => {
        clearTimeout(timer); state.controller.signal.removeEventListener("abort", aborted);
        try { stream?.destroy(); if (file) await file.close(); } finally { try { if (file && filePath) await unlink(filePath); } finally { activeOutputs--; state.cleanup(); } }
      })();
      state.extraCleanup = cleanup; state.controller.signal.addEventListener("abort", aborted, { once: true });
      try {
        const dir = resolve(outputSpool.directory); let st: Awaited<ReturnType<typeof lstat>>, real: string;
        try { st = await lstat(dir); real = await realpath(dir); } catch (e) { if (["ENOENT", "ENOTDIR", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "")) throw new DomainError("INVENTORY_NOT_READY", "Private output directory is unavailable"); throw e; }
        if (!st.isDirectory() || st.isSymbolicLink() || (st.mode & 0o077) !== 0 || real !== dir || (typeof process.getuid === "function" && st.uid !== process.getuid())) throw new DomainError("INVENTORY_NOT_READY", "Private output directory is unavailable");
        active(); filePath = join(dir, `inventory-${randomUUID()}.ndjson`);
        file = await open(filePath, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        active(); const target = file; let bytes = 0, pending = "", pendingBytes = 0, ref: string | undefined, complete = false;
        const flush = async () => { active(); if (pending) { await target.writeFile(Buffer.from(pending)); pending = ""; pendingBytes = 0; } active(); };
        for await (const frame of service.readOutput(actor, req.body, state.controller.signal)) {
          active(); if (ref === undefined) { if (frame.kind !== "summary") throw Error("Inventory output summary is unavailable"); ref = frame.readReference; }
          const line = serializeOutputFrame(frame), len = Buffer.byteLength(line);
          if (bytes + len > outputSpool.maxBytes) throw new DomainError("INVENTORY_READ_TOO_LARGE", "Complete inventory output exceeds its private resource bound");
          if (pendingBytes + len > 65_536) await flush(); bytes += len; pending += line; pendingBytes += len;
          if (frame.kind === "complete") complete = true;
        }
        if (!ref || !complete) throw Error("Complete inventory output is unavailable");
        await flush(); await target.sync(); active();
        const st2 = await target.stat(); active();
        if (st2.size !== bytes) throw Error("Complete inventory output bytes are unavailable");
        stream = target.createReadStream({ start: 0, end: bytes - 1, autoClose: false, highWaterMark: 65_536 });
        stream.once("close", () => { void cleanup().catch(e => req.log.error({ err: e }, "Inventory output cleanup failed")); });
        return rep.header("X-Inventory-Read-Reference", ref).header("X-Inventory-Readiness", "ready").type("application/x-ndjson").send(stream);
      } catch (e) { try { await cleanup(); } catch (ce) { throw new AggregateError([e, ce], "Inventory output and cleanup failed"); } throw e; }
    });
  };
}
const ledgerStatuses: Readonly<Record<string, number>> = { INVALID_INVENTORY_LEDGER_QUERY: 400, FORBIDDEN: 403, SKU_NOT_FOUND: 404, INVENTORY_NOT_READY: 503, INVENTORY_READ_ABORTED: 408, INVENTORY_LEDGER_CONTRACT_UPGRADE_REQUIRED: 409 };
export function createInventoryLedgerQueryHttpPlugin(options: InventoryLedgerQueryHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Inventory ledger HTTP requires explicit trusted authentication");
  const service = createInventoryLedgerQueryService(options.dependencies);
  return async app => {
    const { getContext } = installAuthenticatedPlugin(app, { authenticate: options.authenticate, mapActor: checkedInventoryActor, abortSignal: true, statuses: ledgerStatuses, authFailureMessage: "Trusted inventory ledger authentication failed", missingContextMessage: "Missing trusted inventory ledger request context", domainErrorMessage: (_c, s) => s === 403 ? "Access denied" : s === 409 ? "Reload the application to read this ledger page" : "Inventory ledger read rejected", internalErrorMessage: "The inventory ledger read could not be completed" });
    app.post("/inventory/ledger/query", { bodyLimit: 65_536 }, async (req, rep) => {
      if (hasUnexpectedQuery(req.query)) invalidInventoryLedgerQuery();
      if (!isJsonContentType(req)) return replyUnsupportedMediaType(rep);
      const { actor, controller } = getContext(req), header = "x-naijue-ledger-transition", contract = req.headers[header];
      let occ = 0; for (let i = 0; i < req.raw.rawHeaders.length; i += 2) if (req.raw.rawHeaders[i]?.toLowerCase() === header) occ++;
      if (occ > 1 || (contract !== undefined && contract !== "recorded-v1")) invalidInventoryLedgerQuery();
      const params = parseInventoryLedgerQuery(req.body), numbered = params.page !== undefined;
      if (contract !== undefined && !numbered) invalidInventoryLedgerQuery();
      if (numbered) { const prior = rep.getHeader("Vary"), val = Array.isArray(prior) ? prior.join(", ") : prior === undefined ? "" : String(prior); if (!val.split(",").some(item => item.trim() === "*" || item.trim().toLowerCase() === header)) rep.header("Vary", val ? `${val}, X-Naijue-Ledger-Transition` : "X-Naijue-Ledger-Transition"); }
      const snap = await service.readLedger(actor, params, controller.signal);
      if (contract === undefined && numbered && snap.data.entries.some(e => e.display?.balanceTransition.state === "KNOWN")) throw new DomainError("INVENTORY_LEDGER_CONTRACT_UPGRADE_REQUIRED", "An explicit recorded-transition contract is required");
      if (contract === "recorded-v1") rep.header("X-Naijue-Ledger-Transition", "recorded-v1");
      return rep.header("X-Inventory-Read-Reference", snap.readReference).header("X-Inventory-Readiness", snap.readiness).send(snap.data);
    });
  };
}
