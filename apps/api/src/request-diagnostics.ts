import type { InventoryPageCheck, InventoryPageCheckError, InventoryPageCoverage, InventoryQueryProgress } from "../../../adapters/postgres/src/inventory-query-reader.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import type { PostgresDiagnosticSample } from "../../../adapters/postgres/src/pg-core.ts";
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { FastifyInstance } from "fastify";

const readRoutes = new Set([
  "/accounts/detail/query", "/accounts/query", "/auth/session", "/catalogue-settings-read/by-id", "/catalogue-settings-read/categories/query", "/catalogue-settings-read/colors/query", "/catalogue-settings-read/fits/query",
  "/catalogue/categories/receipts/:requestKey", "/catalogue/colors/receipts/:requestKey", "/catalogue/fits/receipts/:requestKey",
  "/current-form/barcode/query", "/current-form/product-skus/query", "/current-form/products/query", "/current-form/sales-references/query", "/current-form/saved-edit-sku-batch-v2/query", "/current-form/sku-batch/query", "/current-form/transfer-warehouses/query",
  "/customers", "/customers/:id", "/customers/candidates", "/customers/receipts/:requestKey",
  "/dictionary-read/barcode-scheme/query", "/dictionary-read/barcode-schemes/query", "/dictionary-read/seasons/query", "/dictionary-read/size-groups/query",
  "/inventory/candidates/query", "/inventory/ledger/query", "/inventory/output/query", "/inventory/query",
  "/organization/halls/detail/query", "/organization/halls/query", "/organization/halls/receipts/:requestKey", "/organization/warehouses/detail/query", "/organization/warehouses/query", "/organization/warehouses/receipts/:requestKey",
  "/payment/accounts/detail/query", "/payment/accounts/query", "/payment/accounts/receipts/:requestKey", "/payment/methods/detail/query", "/payment/methods/query", "/payment/methods/receipts/:requestKey",
  "/product-management/candidates/query", "/product-management/query", "/products/barcodes/query", "/products/basics/query", "/products/image/query", "/products/images/query", "/products/maintenance/candidates/query", "/products/maintenance/images/query", "/products/maintenance/v2/detail/query", "/products/media/:productId/:imageId/:revision/:variant", "/products/prices/query", "/products/receipts/:requestKey", "/products/specifications/query", "/products/stock-overview/query", "/products/stock/query",
  "/sales/detail/query", "/sales/history/query", "/sales/query", "/sales/receipts/:requestKey", "/sales/references/query", "/sales/totals/query", "/settings/audit/query",
  "/staff/detail/query", "/staff/query", "/staff/receipts/:requestKey",
  "/store-settings-read/stores/detail/query", "/store-settings-read/stores/query", "/store-settings-read/warehouses/detail/query", "/store-settings-read/warehouses/query",
  "/suppliers", "/suppliers/:id", "/suppliers/candidates", "/suppliers/receipts/:requestKey",
  "/transfers/detail/query", "/transfers/history/query", "/transfers/query", "/transfers/receipts/:requestKey", "/transfers/totals/query", "/transfers/warehouses/query",
]);
const routes = new Set([
  ...readRoutes, "/auth/login", "/auth/logout", "/auth/password", "/catalogue/categories/commands", "/catalogue/colors/commands", "/catalogue/fits/commands", "/customers/commands", "/healthz",
  "/organization/halls/commands", "/organization/warehouses/commands", "/payment/accounts/commands", "/payment/methods/commands", "/products/media/uploads", "/products/v2/commands", "/readyz",
  "/sales/commands", "/staff/commands", "/suppliers/commands", "/transfers/commands",
]);
export const DIAGNOSTIC_READ_ROUTES: ReadonlySet<string> = readRoutes;
export const DIAGNOSTIC_ROUTES: ReadonlySet<string> = routes;
const codes = new Set(["UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "INTERNAL_ERROR", "CAPACITY_ADMISSION_UNAVAILABLE", "LOGIN_ADMISSION_BUSY", "PASSWORD_WORK_BUSY", "PG_POOL_OVERLOADED", "PG_POOL_CLOSED", "PG_ACQUIRE_TIMEOUT", "PG_ACQUIRE_FAILED", "PG_CLIENT_CLOSED", "PG_QUERY_IN_PROGRESS", "PG_QUERY_FAILED", "PG_RELEASE_FAILED", "SERVICE_NOT_READY", "PRODUCT_MANAGEMENT_READ_TIMEOUT", "PRODUCT_MANAGEMENT_READ_ABORTED", "PRODUCT_MANAGEMENT_STOCK_NOT_READY"]);
export type DiagnosticStage = "HOST_VALIDATION" | "AUTHENTICATION" | "VALIDATION" | "HANDLER" | "POOL_ACQUIRE" | "DB_QUERY" | "SERIALIZE" | "COMPLETE";
const timedRoutes = new Set(["/inventory/query", "/sales/detail/query", "/transfers/query", "/products/basics/query", "/products/images/query", "/products/specifications/query", "/dictionary-read/seasons/query"]);
type ReadPhase = PostgresDiagnosticSample["phase"] | "A";
const readPhases = new Set<ReadPhase>(["P", "Q", "IP", "IW", "IC", "IB", "IT", "DR", "TC", "TP", "TM", "A", "SD", "SH", "SP", "SL", "SS", "SO"]);
type SalesDetailMode = "VIEW" | "EDIT" | "FULL";
interface FixedReadDiagnostics { ms: Partial<Record<ReadPhase, number>>; salesDetailMode?: SalesDetailMode; admission?: string; first?: ReadPhase; state?: string; pressure?: PostgresDiagnosticSample["pressure"]; inventoryPageCheck?: InventoryPageCheck; inventoryCoverage?: InventoryPageCoverage; inventoryTotalsDispatched?: boolean }
export interface RequestDiagnostic { readFacts?: FixedReadDiagnostics; readonly requestId: string; routeTemplate: string; operation: "READ" | "WRITE"; stage: DiagnosticStage; errorCode: string | null; failureStage: DiagnosticStage | null; poolRejections: number; admissionRejections: number }
const contexts = new WeakMap<IncomingMessage, RequestDiagnostic>(), local = new AsyncLocalStorage<RequestDiagnostic>();

export function createRequestDiagnostic(req: IncomingMessage, requestId = randomUUID()): RequestDiagnostic {
  const val: RequestDiagnostic = { requestId, routeTemplate: "OTHER", operation: req.method === "GET" || req.method === "HEAD" ? "READ" : "WRITE", stage: "HOST_VALIDATION", errorCode: null, failureStage: null, poolRejections: 0, admissionRejections: 0 };
  const p = (req.url ?? "").split("?", 1)[0]!.replace(/^\/api(?=\/|$)/, "") || "/";
  if (routes.has(p)) { val.routeTemplate = p; if (readRoutes.has(p)) val.operation = "READ"; }
  contexts.set(req, val); return val;
}
export const requestDiagnostic = (req: IncomingMessage) => contexts.get(req);
export const withRequestDiagnostic = <T>(ctx: RequestDiagnostic, work: () => T): T => local.run(ctx, work);
export function observeRequestStage(stage: DiagnosticStage, error?: unknown, sample?: PostgresDiagnosticSample | { phase: "A"; elapsedMs: number; pressure?: never; admission?: string }): void {
  const ctx = local.getStore(); if (!ctx) return;
  if (error !== undefined || !sample) ctx.stage = stage;
  const raw = error && typeof error === "object" && Object.hasOwn(error, "code") ? (error as { code?: unknown }).code : undefined;
  if (sample && timedRoutes.has(ctx.routeTemplate) && readPhases.has(sample.phase) && Number.isFinite(sample.elapsedMs) && sample.elapsedMs >= 0) {
    const facts = ctx.readFacts ??= { ms: {} };
    facts.ms[sample.phase] = Math.min(2147483647, (facts.ms[sample.phase] ?? 0) + Math.round(sample.elapsedMs));
    if (sample.phase === "A" && sample.admission) facts.admission = sample.admission;
    if (error !== undefined && !facts.first && !facts.inventoryPageCheck) {
      facts.first = sample.phase;
      if (stage === "DB_QUERY" && typeof raw === "string" && /^[0-9A-Z]{5}$/.test(raw)) facts.state = raw;
      if (raw === "PG_POOL_OVERLOADED" && sample.pressure) facts.pressure = sample.pressure;
    }
  }
  if (error !== undefined) {
    const code = raw === "57014" ? "DB_TIMEOUT" : raw === "40P01" ? "DB_DEADLOCK" : typeof raw === "string" && codes.has(raw) ? raw : "UNKNOWN_FAILURE";
    if (!ctx.errorCode) { ctx.errorCode = code; ctx.failureStage = stage; }
    if (code === "PG_POOL_OVERLOADED" || code === "PG_ACQUIRE_TIMEOUT") ctx.poolRejections = 1;
    if (code === "CAPACITY_ADMISSION_UNAVAILABLE" || code === "LOGIN_ADMISSION_BUSY" || code === "PASSWORD_WORK_BUSY") ctx.admissionRejections = 1;
  }
}
export const observeSalesDetailMode = (mode: SalesDetailMode): void => { const c = local.getStore(); if (c?.routeTemplate === "/sales/detail/query") (c.readFacts ??= { ms: {} }).salesDetailMode = mode; };
const invChecks = new Set<InventoryPageCheck>(["KEY_COVERAGE", "KEY_IDENTITY", "STOCK_PRESENCE", "MISSING_BALANCE_PROOF", "MISSING_BALANCE_LEDGER", "STORED_BALANCE_NO_LEDGER", "STORED_BALANCE_VALUE", "PAGE_MATRIX"]);
export function observeInventoryPageCheck(err: InventoryPageCheckError): void {
  const c = local.getStore(); if (c?.routeTemplate !== "/inventory/query" || !invChecks.has(err.check)) return;
  (c.readFacts ??= { ms: {} }).inventoryPageCheck ??= err.check;
  if (!c.errorCode) { c.errorCode = err.code === "INVENTORY_READ_TOO_LARGE" ? "INVENTORY_READ_TOO_LARGE" : "INVENTORY_PAGE_CHECK_FAILED"; c.failureStage = "HANDLER"; }
}
export function observeInventoryQueryProgress(progress: InventoryQueryProgress): void {
  const c = local.getStore(); if (c?.routeTemplate !== "/inventory/query") return;
  const f = c.readFacts ??= { ms: {} }; if (typeof progress === "boolean") f.inventoryTotalsDispatched = progress; else f.inventoryCoverage = progress;
}
export function installRequestDiagnostics(app: FastifyInstance): void {
  app.addHook("onRequest", (req, _rep, done) => {
    const ctx = requestDiagnostic(req.raw) ?? createRequestDiagnostic(req.raw), tpl = req.routeOptions.url;
    if (tpl && routes.has(tpl)) { ctx.routeTemplate = tpl; if (readRoutes.has(tpl)) ctx.operation = "READ"; }
    withRequestDiagnostic(ctx, () => { observeRequestStage("AUTHENTICATION"); done(); });
  });
  app.addHook("preValidation", async () => observeRequestStage("VALIDATION"));
  app.addHook("preHandler", async () => observeRequestStage("HANDLER"));
  app.addHook("onError", async (_req, _rep, err) => observeRequestStage(local.getStore()?.stage ?? "HANDLER", err));
  app.addHook("onSend", async (_req, rep, payload) => {
    if (!local.getStore()?.errorCode && rep.statusCode >= 400 && typeof payload === "string" && payload.length <= 2048) try { const v = JSON.parse(payload); if (v?.error?.code) observeRequestStage(local.getStore()?.stage ?? "HANDLER", { code: v.error.code }); } catch {}
    observeRequestStage("SERIALIZE"); return payload;
  });
}
