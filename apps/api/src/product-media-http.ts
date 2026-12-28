import { timingSafeEqual } from "node:crypto";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import { PRODUCT_IMAGE_UPLOAD_MAX_BYTES } from "../../../packages/application/src/product-query-ports.ts";
import type { ControlledProductMediaProvider, ProductMediaStage } from "../../../packages/application/src/product-query-ports.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import type { HttpAuthenticationInput } from "./http-plugin-helpers.ts";
import { assertNoQuery, parseRequestKey } from "./input.ts";
import { CapacityAdmissionRejected } from './capacity-admission.ts';
import type { CapacityAdmission, CapacityAdmissionLease } from './capacity-admission.ts';
import { observeRequestStage } from "./request-diagnostics.ts";
const uploadLimit = PRODUCT_IMAGE_UPLOAD_MAX_BYTES;
interface ProductMediaHttpOptions {
  readonly internalAccelSecret?: string;
  readonly authenticate: (input: HttpAuthenticationInput) => Promise<ActorContext | null>;
  readonly provider: Pick<ControlledProductMediaProvider, "deliver"> | null;
  readonly imageStage?: ProductMediaStage | null;
  readonly capacityAdmission?: CapacityAdmission;
  readonly colorPhotoUpload?: ((request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) | null;
}
export function createProductMediaHttpPlugin(options: ProductMediaHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function" || !Object.hasOwn(options, "provider") || options.provider !== null && typeof options.provider?.deliver !== "function") throw TypeError("Explicit media authentication and provider availability required");
  if (options.imageStage != null && typeof options.imageStage.stage !== "function") throw TypeError("Explicit private product media stage required");
  const imageStage = options.imageStage ?? null;
  const capacity = options.capacityAdmission;
  if (imageStage !== null && typeof capacity?.acquire !== 'function') throw TypeError('Product media upload requires explicit singleton capacity admission');
  const acquire = capacity?.acquire.bind(capacity);
  return async app => {
    app.addContentTypeParser(["image/png", "image/jpeg", "image/webp"], { parseAs: "buffer", bodyLimit: uploadLimit }, (_request, body, done) => done(null, body));
    const actors = new WeakMap<object, ActorContext>();
    type UploadWork = {controller: AbortController; lease: CapacityAdmissionLease | undefined; working: boolean; detach(): void};
    const uploads = new WeakMap<object, UploadWork>();
    const finish = async (request: object): Promise<void> => {
      const work = uploads.get(request);
      if (!work || work.working) return; // Response close cannot release a still-running codec/file worker.
      uploads.delete(request); work.detach();
      work.lease?.release();
    };
    const isColorPhotoUpload = (request: FastifyRequest) =>
      options.colorPhotoUpload != null && request.method === "POST" && request.url === "/products/media/uploads" && typeof request.headers["x-color-photo-slot"] === "string";
    app.addHook("onRequest", async (request, reply) => {
      reply.header("Cache-Control", "no-store").header("Pragma", "no-cache").header("X-Content-Type-Options", "nosniff");
      if (isColorPhotoUpload(request)) return;
      const actor = await options.authenticate({ headers: Object.freeze({ ...request.headers }), ip: request.ip, method: request.method, url: request.url });
      if (actor === null) {
        observeRequestStage("AUTHENTICATION", { code: "UNAUTHENTICATED" });
        return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "Authentication required" } });
      }
      actors.set(request, actor);
    });
    app.addHook("onResponse", async request => { actors.delete(request); await finish(request); });
    app.addHook('onError', async request => { await finish(request); });
    app.addHook('onRequestAbort', async request => { await finish(request); });
    app.setErrorHandler((error, request, reply) => {
      if (error instanceof DomainError && error.code === "PASSWORD_CHANGE_REQUIRED") return reply.code(403).send({error: {code: error.code, message: error.message}});
      if (error instanceof CapacityAdmissionRejected) {
        observeRequestStage("HANDLER", { code: error.code });
        return reply.header('Retry-After', String(error.retryAfterSeconds)).code(503).send({error: {code:error.code,message:error.message}});
      }
      const statuses: Readonly<Record<string, number>> = { FORBIDDEN: 403, PRODUCT_IMAGE_NOT_FOUND: 404, PRODUCT_MEDIA_NOT_READY: 503, PRODUCT_READ_ABORTED: 408,
        INVALID_PRODUCT_QUERY: 400, INVALID_PRODUCT_IMAGE_QUERY: 400, INVALID_HTTP_INPUT: 400, INVALID_ID: 400,
        INVALID_UPLOAD: 400, INVALID_MEDIA_TYPE: 400, INVALID_MEDIA_DIMENSIONS: 400, MEDIA_TOO_LARGE: 413,
        PRODUCT_NOT_FOUND: 404, PRODUCT_DELETED: 409, IDEMPOTENCY_CONFLICT: 409, MEDIA_SCOPE_MISMATCH: 409, UPLOAD_EXPIRED: 409 };
      const parserStatuses: Readonly<Record<string, number>> = { FST_ERR_CTP_EMPTY_JSON_BODY: 400, FST_ERR_CTP_INVALID_JSON_BODY: 400, FST_ERR_CTP_BODY_TOO_LARGE: 413, FST_ERR_CTP_INVALID_MEDIA_TYPE: 415 };
      const status = error instanceof DomainError ? statuses[error.code] : parserStatuses[(error as { code?: string }).code ?? ""];
      const code = error instanceof DomainError ? error.code : status === 400 ? "INVALID_UPLOAD" : status === 413 ? "BODY_TOO_LARGE" : status === 415 ? "UNSUPPORTED_MEDIA_TYPE" : "INTERNAL_ERROR";
      const finalCode = status === undefined ? "INTERNAL_ERROR" : code;
      observeRequestStage("HANDLER", { code: finalCode });
      return reply.code(status ?? 500).send({ error: { code: finalCode,
        message: request.method === "POST" ? "Product image upload could not be completed" : "Controlled product image could not be delivered" } });
    });
    async function admit(request: FastifyRequest, reply: FastifyReply) {
      if (imageStage !== null) {
        const controller = new AbortController(), abort = () => controller.abort(), close = () => { if (!reply.raw.writableFinished) controller.abort(); };
        const work: UploadWork = {controller, lease:undefined, working:false, detach() {request.raw.off('aborted',abort);reply.raw.off('close',close);}};
        uploads.set(request,work);request.raw.once('aborted',abort);reply.raw.once('close',close);
        if (request.raw.aborted || reply.raw.destroyed) controller.abort();
        try {
          const lease = await acquire!('upload',controller.signal);
          if (uploads.get(request) !== work || controller.signal.aborted) {
            lease.release();
            throw new DomainError('PRODUCT_READ_ABORTED','Upload request ended');}
          work.lease=lease;lease.assertValid();
        } catch(error) {
          await finish(request);
          if (controller.signal.aborted) throw new DomainError('PRODUCT_READ_ABORTED','Upload request ended');
          throw error;
        }
      }
    }
    app.post("/products/media/upload-batches", { bodyLimit: 28 * 1024 * 1024, onRequest: admit }, async (request, reply) => {
      const work = uploads.get(request);
      if (work) work.working = true;
      try {
        assertNoQuery(request.query);
        if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) return reply.code(415).send({ error: { code: "UNSUPPORTED_MEDIA_TYPE" } });
        const actor = actors.get(request);
        if (!imageStage?.stageBatch || !actor || !work?.lease) throw new DomainError("PRODUCT_MEDIA_NOT_READY", "Batch stage unavailable");
        const lease = work.lease;
        lease.assertValid();
        const body = request.body as Record<string, unknown>;
        function valid(ok: unknown): asserts ok {
          if (!ok) throw new DomainError("INVALID_UPLOAD", "Invalid media batch");
        }
        valid(body && Array.isArray(body.files) && Array.isArray(body.items) && body.files.length <= 64 && body.items.length <= 64);
        valid(body.productId === null || typeof body.productId === "string");
        const productId = body.productId === null ? null : entityId("product", body.productId);
        const commandKey = parseRequestKey(body.commandKey);
        const files = body.files.map(f => {
          valid(f && typeof f.base64Data === "string" && typeof f.mimeType === "string" && typeof f.contentSha256 === "string");
          const bytes = Buffer.from(f.base64Data, "base64");
          if (bytes.length > uploadLimit) throw new DomainError("MEDIA_TOO_LARGE", "Original too large");
          valid(bytes.length && bytes.toString("base64") === f.base64Data);
          return { bytes, mimeType: f.mimeType, contentSha256: f.contentSha256 };
        });
        const items = body.items.map(i => {
          valid(i && typeof i.contentSha256 === "string");
          return { uploadKey: parseRequestKey(i.uploadKey), contentSha256: i.contentSha256 };
        });
        const results = await imageStage.stageBatch({ actor, productId, commandKey, files, items,
          signal: work.controller.signal, assertWriteAdmission: async () => lease.assertValid() });
        return { uploads: results };
      } finally { if (work) work.working = false; await finish(request); }
    });
    app.post<{ Body: Buffer }>("/products/media/uploads", { bodyLimit: uploadLimit, async onRequest(request, reply) {
      const mime = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
      if (!mime || !["image/png", "image/jpeg", "image/webp"].includes(mime))
        return reply.code(415).send({ error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "Use binary PNG, JPEG or WEBP" } });
      if (isColorPhotoUpload(request)) return;
      await admit(request, reply);
    } }, async (request, reply) => {
      if (isColorPhotoUpload(request)) return options.colorPhotoUpload!(request, reply);
      const work=uploads.get(request);
      if (work) work.working=true;
      try {
        assertNoQuery(request.query); const actor = actors.get(request); if (!actor) throw Error("Missing current media actor");
        const declaredMime = request.headers["content-type"]!.split(";")[0]!.trim().toLowerCase();
        const commandKey = parseRequestKey(request.headers["x-command-key"]), uploadKey = parseRequestKey(request.headers["x-upload-key"]);
        const headerProductId = request.headers["x-product-id"];
        if (headerProductId !== undefined && typeof headerProductId !== "string") throw new DomainError("INVALID_HTTP_INPUT", "Invalid upload product scope");
        const productId = headerProductId === undefined ? null : entityId("product", headerProductId);
        if (!Buffer.isBuffer(request.body)) throw new DomainError("INVALID_UPLOAD", "Binary image body required");
        if (imageStage === null) throw new DomainError("PRODUCT_MEDIA_NOT_READY", "Private product media stage unavailable");
        if (!work?.lease || work.controller.signal.aborted) throw new DomainError('PRODUCT_READ_ABORTED','Upload request ended');
        work.lease.assertValid();
        const uploaded = await imageStage.stage({ actor, productId, commandKey, uploadKey, declaredMime, bytes: request.body, signal: work.controller.signal });
        if (work.controller.signal.aborted) throw new DomainError('PRODUCT_READ_ABORTED','Upload request ended');
        return { uploadId: uploaded.uploadId, mime: uploaded.mime, byteSize: uploaded.byteSize, expiresAt: uploaded.expiresAt };
      } finally { if (work) work.working=false; await finish(request); }
    });
    app.get<{ Params: { productId: string; imageId: string; revision: string; variant: string } }>("/products/media/:productId/:imageId/:revision/:variant", { exposeHeadRoute: false }, async (request, reply) => {
      assertNoQuery(request.query); const actor = actors.get(request); if (!actor) throw Error("Missing current media actor");
      const { productId, imageId, revision, variant } = request.params;
      if (!/^[a-f0-9]{64}$/.test(revision) || variant !== "thumbnail" && variant !== "original") throw new DomainError("PRODUCT_IMAGE_NOT_FOUND", "Image unavailable");
      if (options.provider === null) throw new DomainError("PRODUCT_MEDIA_NOT_READY", "Controlled media provider unavailable");
      const controller = new AbortController(), abort = () => controller.abort(), close = () => { if (!reply.raw.writableFinished) controller.abort(); };
      request.raw.once("aborted", abort); reply.raw.once("close", close);
      const requireConnected = () => {
        if (request.raw.aborted || reply.raw.destroyed || reply.raw.socket?.destroyed) controller.abort();
        if (controller.signal.aborted) throw new DomainError("PRODUCT_READ_ABORTED", "Media request ended");
      };
      try {
        requireConnected();
        const supplied = request.headers["x-naijue-internal-accel-secret"], secret = options.internalAccelSecret;
        const accel = !!secret?.trim() && typeof supplied === "string" && Buffer.byteLength(secret) === Buffer.byteLength(supplied)
          && timingSafeEqual(Buffer.from(secret), Buffer.from(supplied));
        const result = await options.provider.deliver({ actor, productId, imageId, revision, variant, signal: controller.signal, ...(accel ? { internalAccel: true } : {}) });
        requireConnected();
        if (!Buffer.isBuffer(result.bytes) || result.bytes.length < 1 || result.bytes.length > 8388608 || !["image/png", "image/jpeg", "image/webp"].includes(result.mime)) throw Error("Invalid controlled media bytes");
        reply.header("Cache-Control", "private, max-age=3600, immutable");
        reply.removeHeader("Pragma");
        if (accel && result.internalPath &&
          /^\/_internal_media\/stages\/[a-f0-9-]{36}\/(original\.bin|thumbnail\.webp)$/.test(result.internalPath)) {
          return reply.type(result.mime).header("X-Accel-Redirect", result.internalPath).send();
        }
        return reply.type(result.mime).send(result.bytes);
      } finally { request.raw.off("aborted", abort); reply.raw.off("close", close); }
    });
  };
}
