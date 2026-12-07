import { performance } from 'node:perf_hooks';
import { PassThrough } from 'node:stream';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { awaitRead } from '../../../packages/application/src/shared-primitives.ts';
import type { ActorContext } from '../../../packages/application/src/sales-service.ts';
import { createProductQueryService, invalidProductQuery, PRODUCT_IMAGE_UPLOAD_MAX_BYTES, type ProductQueryDependencies, type ControlledProductMediaProvider, type ProductMediaStage } from '../../../packages/application/src/product-read-services.ts';
import { createProductManagementQueryService, invalidProductManagementQuery, type ProductManagementQueryDependencies } from '../../../packages/application/src/product-read-services.ts';
import { createProductDetailsQueryService, invalidProductDetailsQuery, type ProductDetailsQueryDependencies } from '../../../packages/application/src/product-read-services.ts';
import { DomainError } from '../../../packages/domain/src/index.ts';
import { hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput, type HttpAuthenticationInput as ProductQueryAuthenticationInput } from './http-plugin-helpers.ts';
import { createProductMaintenanceService, type ProductMaintenanceDependencies } from '../../../packages/application/src/product-maintenance-service.ts';
import { assertNoQuery, parseRequestKey } from './http-plugin-helpers.ts';
import { entityId } from '../../../packages/domain/src/index.ts';
import { CapacityAdmissionRejected, type CapacityAdmission, type CapacityAdmissionLease } from './runtime-ops.ts';
import { observeRequestStage } from './request-diagnostics.ts';

type Auth = (input: HttpAuthenticationInput) => Promise<ActorContext | null>;
function postJsonQueries(app: Parameters<FastifyPluginAsync>[0], getContext: ReturnType<typeof installAuthenticatedPlugin<ActorContext>>["getContext"], bodyLimit: number, onUnexpectedQuery: () => never, routes: readonly (readonly [string, (a: ActorContext, b: unknown, s: AbortSignal) => Promise<unknown>])[], onResult?: (url: string, res: unknown, rep: FastifyReply) => unknown) {
  for (const [url, read] of routes) app.post(url, { bodyLimit }, async (req, rep) => {
    if (hasUnexpectedQuery(req.query)) onUnexpectedQuery();
    if (!isJsonContentType(req)) return replyUnsupportedMediaType(rep);
    const { actor, controller } = getContext(req), res = await read(actor, req.body, controller.signal);
    return onResult?.(url, res, rep) ?? rep.type("application/json").send(res);
  });
}
export function createProductQueryHttpPlugin(options: { readonly authenticate: Auth; readonly dependencies: ProductQueryDependencies }): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Product query HTTP requires explicit trusted authentication");
  const s = createProductQueryService(options.dependencies);
  return async app => {
    const { getContext } = installAuthenticatedPlugin(app, { authenticate: options.authenticate, abortSignal: true, statuses: { INVALID_PRODUCT_QUERY: 400, FORBIDDEN: 403, PRODUCT_IMAGE_NOT_FOUND: 404, PRODUCT_READ_TOO_LARGE: 413, PRODUCT_READ_ABORTED: 408, PRODUCT_MEDIA_NOT_IMPLEMENTED: 501, PRODUCT_MEDIA_NOT_READY: 503 }, authFailureMessage: "Trusted product query authentication failed", missingContextMessage: "Missing trusted product query context", domainErrorMessage: (_c, st) => st === 403 ? "Access denied" : st === 501 ? "Controlled product media storage/delivery is not implemented" : "Product read rejected", internalErrorMessage: "The product read could not be completed" });
    postJsonQueries(app, getContext, 8192, invalidProductQuery, [["/products/basics/query", s.readBasics], ["/products/specifications/query", s.readSpecifications], ["/products/images/query", s.readImages], ["/products/image/query", s.readImage]]);
  };
}
export function createProductManagementQueryHttpPlugin(options: { readonly authenticate: Auth; readonly dependencies: ProductManagementQueryDependencies; readonly readBudgetMs?: number }): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Product management HTTP requires explicit trusted authentication");
  const authenticate = options.authenticate, service = createProductManagementQueryService(options.dependencies), budget = options.readBudgetMs ?? 20_000;
  if (!Number.isSafeInteger(budget) || budget < 1 || budget > 20_000) throw new TypeError("Bounded product read budget required");
  return async app => {
    const actors = new WeakMap<object, ActorContext>(), reads = new WeakMap<object, { controller: AbortController; deadline: number; expired: () => boolean; cancelled: () => DomainError; cleanup: () => void; bodyCleanup: () => void }>();
    app.addHook("onRequest", async (req, rep) => {
      rep.header("Cache-Control", "no-store").header("Pragma", "no-cache");
      const controller = new AbortController(), deadline = performance.now() + budget;
      let budgetExpired = false;
      const expired = () => budgetExpired || performance.now() >= deadline;
      const cancelled = () => new DomainError(expired() ? "PRODUCT_MANAGEMENT_READ_TIMEOUT" : "PRODUCT_MANAGEMENT_READ_ABORTED", "Product management read budget ended");
      const finished = () => { reads.get(req)?.cleanup(); actors.delete(req); }, aborted = () => { controller.abort(); finished(); }, closed = () => { if (!rep.raw.writableFinished) controller.abort(); finished(); };
      const timer = setTimeout(() => { budgetExpired = true; controller.abort(); }, budget); timer.unref();
      req.raw.once("aborted", aborted); rep.raw.once("close", closed);
      const state = { controller, deadline, expired, cancelled, bodyCleanup: () => {}, cleanup: () => { clearTimeout(timer); req.raw.off("aborted", aborted); rep.raw.off("close", closed); state.bodyCleanup(); } };
      reads.set(req, state);
      let actor: ActorContext | null;
      try { actor = await awaitRead(authenticate({ headers: Object.freeze({ ...req.headers }), ip: req.ip, method: req.method, url: req.url }), controller.signal, cancelled); }
      catch { if (controller.signal.aborted) throw cancelled(); throw new Error("Trusted product management authentication failed"); }
      if (actor === null) { observeRequestStage("AUTHENTICATION", { code: "UNAUTHENTICATED" }); return rep.code(401).send({ error: { code: "UNAUTHENTICATED", message: "Authentication required" } }); }
      actors.set(req, actor);
    });
    app.addHook("preParsing", (req, _rep, payload, done) => {
      const state = reads.get(req); if (!state) return done(new Error("Missing trusted product management context")); if (state.controller.signal.aborted) return done(state.cancelled());
      const body = new PassThrough(); let disposed = false;
      Object.defineProperty(body, "receivedEncodedLength", { get: () => payload.receivedEncodedLength });
      const abort = () => { body.destroy(state.cancelled()); }, failed = (e: Error) => { body.destroy(e); };
      const cleanup = () => { if (disposed) return; disposed = true; state.controller.signal.removeEventListener("abort", abort); payload.off("error", failed); payload.unpipe(body); body.destroy(); };
      const closed = () => { cleanup(); body.off("end", cleanup); body.off("error", cleanup); };
      body.once("end", cleanup); body.once("error", cleanup); body.once("close", closed);
      state.bodyCleanup = cleanup; state.controller.signal.addEventListener("abort", abort, { once: true }); payload.once("error", failed);
      done(null, body);
      if (state.controller.signal.aborted) abort(); else if (!body.destroyed) payload.pipe(body);
    });
    app.addHook("onResponse", async req => { reads.get(req)?.cleanup(); reads.delete(req); actors.delete(req); });
    app.addHook("onSend", async (req, rep, payload) => {
      const state = reads.get(req);
      if (state && !rep.raw.destroyed && (state.controller.signal.aborted || state.expired()) && rep.statusCode < 400) {
        const err = state.cancelled(); observeRequestStage("SERIALIZE", err); state.controller.abort();
        rep.code(err.code === "PRODUCT_MANAGEMENT_READ_TIMEOUT" ? 503 : 408).type("application/json");
        return JSON.stringify({ error: { code: err.code, message: "Product management read budget ended" } });
      }
      return payload;
    });
    app.setErrorHandler((err, req, rep) => {
      const state = reads.get(req); state?.bodyCleanup(); if (rep.sent || rep.raw.destroyed) return;
      if (state && performance.now() >= state.deadline) err = state.cancelled() as typeof err;
      const stMap: Readonly<Record<string, number>> = { INVALID_PRODUCT_MANAGEMENT_QUERY: 400, FORBIDDEN: 403, PRODUCT_MANAGEMENT_READ_TOO_LARGE: 413, PRODUCT_MANAGEMENT_READ_ABORTED: 408, PRODUCT_MANAGEMENT_STOCK_NOT_READY: 503, PRODUCT_MANAGEMENT_READ_TIMEOUT: 503 };
      if (err instanceof DomainError && Object.hasOwn(stMap, err.code)) { const st = stMap[err.code]!; observeRequestStage("HANDLER", { code: err.code }); return rep.code(st).send({ error: { code: err.code, message: st === 403 ? "Access denied" : st === 503 ? "Complete stock scope is unavailable" : "Product management read rejected" } }); }
      const code = (err as { code?: string }).code;
      if (code === "FST_ERR_CTP_BODY_TOO_LARGE") { observeRequestStage("VALIDATION", { code: "BODY_TOO_LARGE" }); return rep.code(413).send({ error: { code: "BODY_TOO_LARGE", message: "Request body is too large" } }); }
      if (code === "FST_ERR_CTP_INVALID_JSON_BODY" || code === "FST_ERR_CTP_EMPTY_JSON_BODY") { observeRequestStage("VALIDATION", { code: "INVALID_JSON" }); return rep.code(400).send({ error: { code: "INVALID_JSON", message: "A valid JSON body is required" } }); }
      if (code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") { observeRequestStage("VALIDATION", { code: "UNSUPPORTED_MEDIA_TYPE" }); return rep.code(415).send({ error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "Use application/json" } }); }
      observeRequestStage("HANDLER", { code: "INTERNAL_ERROR" }); return rep.code(500).send({ error: { code: "INTERNAL_ERROR", message: "The product management read could not be completed" } });
    });
    for (const [url, read] of [["/product-management/query", service.readList], ["/product-management/candidates/query", service.readCandidates]] as const) app.post(url, { bodyLimit: 65_536 }, async (req, rep) => {
      if (hasUnexpectedQuery(req.query)) invalidProductManagementQuery();
      if (!isJsonContentType(req)) return replyUnsupportedMediaType(rep);
      const actor = actors.get(req), state = reads.get(req); if (!actor || !state) throw new Error("Missing trusted product management context");
      const res = await awaitRead<unknown>(read(actor, req.body, state.controller.signal), state.controller.signal, state.cancelled);
      if (performance.now() >= state.deadline) { state.controller.abort(); throw state.cancelled(); }
      return rep.type("application/json").send(res);
    });
  };
}
export function createProductDetailsQueryHttpPlugin(options: { readonly authenticate: Auth; readonly dependencies: ProductDetailsQueryDependencies }): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Product details require trusted authentication");
  const s = createProductDetailsQueryService(options.dependencies);
  return async app => {
    const { getContext } = installAuthenticatedPlugin(app, { authenticate: options.authenticate, abortSignal: true, statuses: { INVALID_PRODUCT_QUERY: 400, INVALID_PRODUCT_DETAILS_QUERY: 400, FORBIDDEN: 403, PRODUCT_READ_ABORTED: 408, PRODUCT_STOCK_NOT_READY: 503, INVENTORY_NOT_READY: 503, INVALID_PRODUCT_STOCK_OVERVIEW_DATA: 503 }, authFailureMessage: "Trusted product details authentication failed", missingContextMessage: "Missing trusted product details context", beforeDomainError: (err, req, rep) => req.url.split("?")[0] === "/products/stock-overview/query" && err instanceof DomainError && ["INVENTORY_INTEGRITY_FAILED", "INVENTORY_READ_TOO_LARGE"].includes(err.code) ? rep.code(503).send({ error: { code: "INVENTORY_NOT_READY", message: "Product stock overview is unavailable" } }) : undefined, domainErrorMessage: (_c, st) => st === 403 ? "Access denied" : "Product details read rejected", internalErrorMessage: "The product details read could not be completed" });
    postJsonQueries(app, getContext, 8192, invalidProductDetailsQuery, [["/products/prices/query", s.readPrices], ["/products/barcodes/query", s.readBarcodes], ["/products/stock/query", s.readStock], ["/products/stock-overview/query", s.readStockOverview]], (url, res, rep) => url === "/products/stock-overview/query" && res === null ? rep.code(404).send({ error: { code: "PRODUCT_NOT_FOUND", message: "Product was not found" } }) : undefined);
  };
}
export interface ProductMaintenanceHttpOptions {
  readonly authenticate: (input: ProductQueryAuthenticationInput) => Promise<ActorContext | null>;
  readonly dependencies: ProductMaintenanceDependencies;
}
const badCodes = ["INVALID_PRODUCT_MEDIA_COMMAND", "INVALID_UPLOAD", "INVALID_MEDIA_TYPE", "INVALID_MEDIA_DIMENSIONS", "INVALID_PRODUCT_MAINTENANCE", "INVALID_PRODUCT_QUERY", "INVALID_PARTY_INPUT", "INVALID_ID", "INVALID_HTTP_INPUT", "INVALID_REQUEST", "INCOMPLETE_CATALOGUE_PRICE_INPUT", "INVALID_CATALOGUE_PRICE_INPUT", "MONEY_PRECISION", "MONEY_OVERFLOW", "PRODUCT_SCHEME_REQUIRED", "PRODUCT_REQUIRED_FIELDS", "PRODUCT_SYSTEM_ITEM_CODE_REQUIRED", "PRODUCT_SPEC_REQUIRED"];
const conflictCodes = ["PRODUCT_EVIDENCE_CAPACITY_EXCEEDED", "VERSION_CONFLICT", "IDEMPOTENCY_CONFLICT", "PRODUCT_DELETED", "VERSION_STORAGE_OVERFLOW", "INVALID_PRODUCT_STATE", "IMMUTABLE_PRODUCT_CODE", "IMMUTABLE_SKU_IDENTITY", "IMMUTABLE_BARCODE_IDENTITY", "PRODUCT_SPEC_CONFLICT", "PRODUCT_CODE_CONFLICT", "BARCODE_CONFLICT", "PRODUCT_BARCODE_SKU_NOT_AVAILABLE", "PRODUCT_BARCODE_MAIN_EXISTS", "PRODUCT_REFERENCE_UNAVAILABLE", "PRODUCT_SIZE_GROUP_MISMATCH", "PRODUCT_IN_USE", "NO_PRODUCT_CHANGE", "PRODUCT_SPEC_NOT_FOUND", "PRODUCT_SEASON_UNKNOWN_RESET", "MEDIA_SCOPE_MISMATCH", "UPLOAD_EXPIRED", "COLOR_IMAGE_CONFLICT", "PRODUCT_BARCODE_ITEM_CODE_REQUIRED", "PRODUCT_BARCODE_FIT_CODE_REQUIRED", "PRODUCT_BARCODE_COLOR_CODE_REQUIRED", "PRODUCT_BARCODE_SIZE_CODE_REQUIRED", "PRODUCT_BARCODE_HISTORICAL_MAPPING_REQUIRED", "PRODUCT_BARCODE_SOURCE_PRODUCT_REQUIRED", "PRODUCT_BARCODE_HISTORICAL_COLOR_REQUIRED", "PRODUCT_BARCODE_HISTORICAL_SIZE_REQUIRED", "PRODUCT_BARCODE_SCHEME_NOT_READY"];
const statusFor = (code: string): number | undefined =>
  badCodes.includes(code) ? 400 : code === "FORBIDDEN" ? 403 : ["PRODUCT_NOT_FOUND", "PRODUCT_IMAGE_NOT_FOUND", "RECEIPT_NOT_FOUND"].includes(code) ? 404
    : conflictCodes.includes(code) ? 409 : code === "PRODUCT_READ_ABORTED" ? 408 : ["PRODUCT_MAINTENANCE_TOO_LARGE", "MEDIA_TOO_LARGE"].includes(code) ? 413
    : ["PRODUCT_EVIDENCE_CAPACITY_NOT_READY", "PRODUCT_SPEC_GENERATION_NOT_READY", "PRODUCT_DELETE_NOT_READY", "MAINTENANCE_PREPARE_NOT_READY", "PRODUCT_SEASON_NOT_READY", "PRODUCT_MEDIA_NOT_READY"].includes(code) ? 503 : undefined;

export function createProductMaintenanceHttpPlugin(options: ProductMaintenanceHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Product maintenance requires trusted authentication");
  const authenticate = options.authenticate, service = createProductMaintenanceService(options.dependencies);
  return async app => {
    const { getActor } = installAuthenticatedPlugin(app, {
      authenticate, statuses: statusFor,
      authFailureMessage: "Product authentication failed",
      missingContextMessage: "Missing product actor",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Product maintenance rejected",
      internalErrorMessage: "Product maintenance could not be completed; recover with original request key",
    });
    app.post("/products/maintenance/images/query", { bodyLimit: 8192 }, async (request, reply) => {
      assertNoQuery(request.query);
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const controller = new AbortController(), abort = () => controller.abort(), close = () => { if (!reply.raw.writableFinished) controller.abort(); };
      request.raw.once("aborted", abort); reply.raw.once("close", close);
      try {
        if (request.raw.aborted || reply.raw.destroyed || reply.raw.socket?.destroyed) controller.abort();
        return await service.readImages(getActor(request), request.body, controller.signal);
      } finally { request.raw.off("aborted", abort); reply.raw.off("close", close); }
    });
    for (const [url, limit, fn] of [
      ["/products/v2/commands", 1_048_576, service.executeV2],
      ["/products/maintenance/v2/detail/query", 8192, service.detailV2],
      ["/products/maintenance/candidates/query", 8192, service.candidates],
    ] as const) {
      app.post(url, { bodyLimit: limit }, async (request, reply) => {
        assertNoQuery(request.query);
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        return fn(getActor(request), request.body);
      });
    }
    app.get<{ Params: { requestKey: string } }>("/products/receipts/:requestKey", async request => {
      assertNoQuery(request.query);
      return service.receipt(getActor(request), request.params.requestKey);
    });
  };
}
const uploadLimit = PRODUCT_IMAGE_UPLOAD_MAX_BYTES;
export interface ProductMediaHttpOptions { readonly authenticate: (input: ProductQueryAuthenticationInput) => Promise<ActorContext | null>; readonly provider: Pick<ControlledProductMediaProvider, "deliver"> | null; readonly imageStage?: Pick<ProductMediaStage, "stage"> | null; readonly capacityAdmission?: CapacityAdmission }
const MEDIA_STATUSES: Readonly<Record<string, number>> = { FORBIDDEN: 403, PRODUCT_IMAGE_NOT_FOUND: 404, PRODUCT_MEDIA_NOT_READY: 503, PRODUCT_READ_ABORTED: 408, INVALID_PRODUCT_QUERY: 400, INVALID_PRODUCT_IMAGE_QUERY: 400, INVALID_HTTP_INPUT: 400, INVALID_ID: 400, INVALID_UPLOAD: 400, INVALID_MEDIA_TYPE: 400, INVALID_MEDIA_DIMENSIONS: 400, MEDIA_TOO_LARGE: 413, PRODUCT_NOT_FOUND: 404, PRODUCT_DELETED: 409, IDEMPOTENCY_CONFLICT: 409, MEDIA_SCOPE_MISMATCH: 409, UPLOAD_EXPIRED: 409 };

export function createProductMediaHttpPlugin(options: ProductMediaHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function" || !Object.hasOwn(options, "provider") || (options.provider !== null && typeof options.provider?.deliver !== "function")) throw TypeError("Explicit media authentication and provider availability required");
  if (options.imageStage != null && typeof options.imageStage.stage !== "function") throw TypeError("Explicit private product media stage required");
  const imageStage = options.imageStage ?? null, capacity = options.capacityAdmission;
  if (imageStage !== null && typeof capacity?.acquire !== "function") throw TypeError("Product media upload requires explicit singleton capacity admission");
  const acquire = capacity?.acquire.bind(capacity);
  return async app => {
    app.addContentTypeParser(["image/png", "image/jpeg", "image/webp"], { parseAs: "buffer", bodyLimit: uploadLimit }, (_req, body, done) => done(null, body));
    type UploadWork = { controller: AbortController; lease: CapacityAdmissionLease | undefined; working: boolean; knownOutcome: boolean; detach(): void };
    const actors = new WeakMap<object, ActorContext>(), uploads = new WeakMap<object, UploadWork>();
    const finish = async (req: object): Promise<void> => {
      const w = uploads.get(req); if (!w || w.working) return;
      uploads.delete(req); w.detach();
      if (w.lease?.complete) await w.lease.complete(w.knownOutcome); else w.lease?.release();
    };
    app.addHook("onRequest", async (req, rep) => {
      rep.header("Cache-Control", "no-store").header("Pragma", "no-cache").header("X-Content-Type-Options", "nosniff");
      const actor = await options.authenticate({ headers: Object.freeze({ ...req.headers }), ip: req.ip, method: req.method, url: req.url });
      if (actor === null) { observeRequestStage("AUTHENTICATION", { code: "UNAUTHENTICATED" }); return rep.code(401).send({ error: { code: "UNAUTHENTICATED", message: "Authentication required" } }); }
      actors.set(req, actor);
    });
    app.addHook("onResponse", async req => { actors.delete(req); await finish(req); });
    app.addHook("onError", async req => finish(req));
    app.addHook("onRequestAbort", async req => finish(req));
    app.setErrorHandler((err, req, rep) => {
      if (err instanceof CapacityAdmissionRejected) { observeRequestStage("HANDLER", { code: err.code }); return rep.header("Retry-After", String(err.retryAfterSeconds)).code(503).send({ error: { code: err.code, message: err.message } }); }
      const parser: Readonly<Record<string, number>> = { FST_ERR_CTP_BODY_TOO_LARGE: 413, FST_ERR_CTP_INVALID_MEDIA_TYPE: 415 };
      const status = err instanceof DomainError ? MEDIA_STATUSES[err.code] : parser[(err as { code?: string }).code ?? ""];
      const finalCode = status === undefined ? "INTERNAL_ERROR" : err instanceof DomainError ? err.code : status === 413 ? "BODY_TOO_LARGE" : "UNSUPPORTED_MEDIA_TYPE";
      observeRequestStage("HANDLER", { code: finalCode });
      return rep.code(status ?? 500).send({ error: { code: finalCode, message: req.method === "POST" ? "Product image upload could not be completed" : "Controlled product image could not be delivered" } });
    });
    app.post<{ Body: Buffer }>("/products/media/uploads", {
      bodyLimit: uploadLimit,
      async onRequest(req, rep) {
        const mime = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
        if (!mime || !["image/png", "image/jpeg", "image/webp"].includes(mime)) return rep.code(415).send({ error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "Use binary PNG, JPEG or WEBP" } });
        if (imageStage === null) return;
        const c = new AbortController(), abort = () => c.abort(), close = () => { if (!rep.raw.writableFinished) c.abort(); };
        const work: UploadWork = { controller: c, lease: undefined, working: false, knownOutcome: true, detach() { req.raw.off("aborted", abort); rep.raw.off("close", close); } };
        uploads.set(req, work); req.raw.once("aborted", abort); rep.raw.once("close", close);
        if (req.raw.aborted || rep.raw.destroyed) c.abort();
        try {
          const lease = await acquire!("upload", c.signal);
          if (uploads.get(req) !== work || c.signal.aborted) { if (lease.complete) await lease.complete(true); else lease.release(); throw new DomainError("PRODUCT_READ_ABORTED", "Upload request ended"); }
          work.lease = lease; lease.assertValid();
        } catch (e) { await finish(req); if (c.signal.aborted) throw new DomainError("PRODUCT_READ_ABORTED", "Upload request ended"); throw e; }
      },
    }, async req => {
      const work = uploads.get(req); if (work) work.working = true;
      try {
        assertNoQuery(req.query); const actor = actors.get(req); if (!actor) throw Error("Missing current media actor");
        const declaredMime = req.headers["content-type"]!.split(";")[0]!.trim().toLowerCase(), commandKey = parseRequestKey(req.headers["x-command-key"]), uploadKey = parseRequestKey(req.headers["x-upload-key"]), hdrPid = req.headers["x-product-id"];
        if (hdrPid !== undefined && typeof hdrPid !== "string") throw new DomainError("INVALID_HTTP_INPUT", "Invalid upload product scope");
        const productId = hdrPid === undefined ? null : entityId("product", hdrPid);
        if (!Buffer.isBuffer(req.body)) throw new DomainError("INVALID_UPLOAD", "Binary image body required");
        if (imageStage === null) throw new DomainError("PRODUCT_MEDIA_NOT_READY", "Private product media stage unavailable");
        if (!work?.lease || work.controller.signal.aborted) throw new DomainError("PRODUCT_READ_ABORTED", "Upload request ended");
        work.lease.assertValid(); const assertOp = work.lease.assertOperational; if (assertOp) await assertOp();
        const up = await imageStage.stage({ actor, productId, commandKey, uploadKey, declaredMime, bytes: req.body, signal: work.controller.signal, ...(assertOp && { assertWriteAdmission: async () => { await assertOp(); work.knownOutcome = false; } }) });
        work.knownOutcome = true; if (work.controller.signal.aborted) throw new DomainError("PRODUCT_READ_ABORTED", "Upload request ended");
        return { uploadId: up.uploadId, mime: up.mime, byteSize: up.byteSize, expiresAt: up.expiresAt };
      } finally { if (work) work.working = false; await finish(req); }
    });
    app.get<{ Params: { productId: string; imageId: string; revision: string; variant: string } }>("/products/media/:productId/:imageId/:revision/:variant", { exposeHeadRoute: false }, async (req, rep) => {
      assertNoQuery(req.query); const actor = actors.get(req); if (!actor) throw Error("Missing current media actor");
      const { productId, imageId, revision, variant } = req.params;
      if (!/^[a-f0-9]{64}$/.test(revision) || (variant !== "thumbnail" && variant !== "original")) throw new DomainError("PRODUCT_IMAGE_NOT_FOUND", "Image unavailable");
      if (options.provider === null) throw new DomainError("PRODUCT_MEDIA_NOT_READY", "Controlled media provider unavailable");
      const c = new AbortController(), abort = () => c.abort(), close = () => { if (!rep.raw.writableFinished) c.abort(); };
      req.raw.once("aborted", abort); rep.raw.once("close", close);
      const check = () => { if (req.raw.aborted || rep.raw.destroyed || rep.raw.socket?.destroyed) c.abort(); if (c.signal.aborted) throw new DomainError("PRODUCT_READ_ABORTED", "Media request ended"); };
      try {
        check(); const res = await options.provider.deliver({ actor, productId, imageId, revision, variant, signal: c.signal }); check();
        if (!Buffer.isBuffer(res.bytes) || res.bytes.length < 1 || res.bytes.length > 8388608 || !["image/png", "image/jpeg", "image/webp"].includes(res.mime)) throw Error("Invalid controlled media bytes");
        return rep.type(res.mime).send(res.bytes);
      } finally { req.raw.off("aborted", abort); rep.raw.off("close", close); }
    });
  };
}
