import type { FastifyPluginAsync } from "fastify";
import type { TransferActor } from "../../../packages/application/src/transfer-ports.ts";
import { LABEL_TEMPLATE_MAX_BYTES, type GarmentScope, type LabelKind, type LabelPrintingStorePort } from "../../../packages/application/src/label-printing-ports.ts";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import { assertNoQuery } from "./input.ts";
import { exactJson } from "./sales-http.ts";
import { installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export interface LabelPrintingHttpOptions {
  readonly authenticate: (input: HttpAuthenticationInput) => Promise<TransferActor | null>;
  readonly store: LabelPrintingStorePort;
}
const statuses: Readonly<Record<string, number>> = { FORBIDDEN: 403, NOT_FOUND: 404, VERSION_CONFLICT: 409, SERVICE_UNAVAILABLE: 503, INVALID_HTTP_INPUT: 400, INVALID_ID: 400, INVALID_QUERY: 400, INVALID_QUANTITY: 400, INVALID_UPLOAD: 400, MEDIA_TOO_LARGE: 413, FST_ERR_CTP_BODY_TOO_LARGE: 413 };
function checkedActor(v: TransferActor): TransferActor {
  if (!v || typeof v !== "object" || !["ADMIN", "WAREHOUSE", "SALESPERSON", "FINANCE"].includes(v.role)) throw new Error("Invalid trusted authentication result");
  if (v.role !== "ADMIN" && v.role !== "WAREHOUSE") throw new DomainError("FORBIDDEN", "当前账号无权执行该标签打印操作");
  return Object.freeze({ accountId: entityId("account", v.accountId), hallId: v.hallId === null ? null : entityId("hall", v.hallId), role: v.role });
}
const asObject = (v: unknown): Record<string, unknown> => { requireDomain(v !== null && typeof v === "object" && !Array.isArray(v), "INVALID_HTTP_INPUT", "Expected JSON object body"); return v as Record<string, unknown>; };
const parseLabelKind = (v: unknown): LabelKind => { requireDomain(v === "PRICE_TAG" || v === "CARE_LABEL", "INVALID_HTTP_INPUT", "标签类型仅支持 PRICE_TAG 或 CARE_LABEL"); return v; };
const parseGarmentScope = (v: unknown): GarmentScope => { requireDomain(v === "ALL" || v === "TOP" || v === "BOTTOM", "INVALID_HTTP_INPUT", "上下装范围仅支持 ALL、TOP 或 BOTTOM"); return v; };
const textField = (v: unknown): string => { if (v === undefined || v === null) return ""; requireDomain(typeof v === "string" && !v.includes("\u0000"), "INVALID_HTTP_INPUT", "文本包含非法控制字符"); return v; };
const optPage = (v: unknown, fb: number, max: number): number => { if (v === undefined || v === null) return fb; requireDomain(typeof v === "number" && Number.isSafeInteger(v) && v >= 1 && v <= max, "INVALID_QUERY", "分页参数必须为有效正整数"); return v; };
function decodeHeaderFileName(raw: string | string[] | undefined): string {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (typeof val !== "string" || val.trim().length === 0) throw new DomainError("INVALID_UPLOAD", "缺少上传文件名 (X-Label-Filename)");
  let decoded: string;
  try { decoded = decodeURIComponent(val).trim(); } catch { throw new DomainError("INVALID_UPLOAD", "上传文件名请求头编码无效"); }
  requireDomain(decoded.length > 0 && !decoded.includes("\u0000"), "INVALID_UPLOAD", "上传文件名包含非法控制字符");
  return decoded;
}

export function createLabelPrintingHttpPlugin(options: LabelPrintingHttpOptions): FastifyPluginAsync {
  const { authenticate, store } = options;
  return async function labelPrintingHttp(app) {
    app.addContentTypeParser(["application/octet-stream", "application/x-bartender"], { parseAs: "buffer", bodyLimit: LABEL_TEMPLATE_MAX_BYTES + 1024 }, (_r, body, done) => done(null, body));
    const { getActor } = installAuthenticatedPlugin(app, {
      authenticate, mapActor: checkedActor, pragmaNoCache: true, statuses, exactSerialize: exactJson,
      authFailureMessage: "Trusted authentication failed", missingContextMessage: "Missing trusted actor",
      domainErrorMessage: (_c, s, err) => /[\u4e00-\u9fff]/.test(err.message) ? err.message : (s === 403 ? "当前账号无权执行该标签打印操作" : "标签打印参数有误，请刷新页面后重试"),
      internalErrorMessage: "标签打印请求未能完成",
    });

    app.post("/labels/products/search", async (req, reply) => {
      assertNoQuery(req.query); if (!isJsonContentType(req)) return replyUnsupportedMediaType(reply);
      const actor = getActor(req), b = asObject(req.body);
      return reply.send(await store.searchProducts(actor, { search: textField(b.search), labelKind: parseLabelKind(b.labelKind ?? "PRICE_TAG"), page: optPage(b.page, 1, 100_000), pageSize: optPage(b.pageSize, 20, 100) }));
    });
    app.post("/labels/products/workspace", async (req, reply) => {
      assertNoQuery(req.query); if (!isJsonContentType(req)) return replyUnsupportedMediaType(reply);
      const actor = getActor(req), b = asObject(req.body);
      requireDomain(typeof b.productId === "string", "INVALID_ID", "Expected productId");
      return reply.send(await store.readProductWorkspace(actor, b.productId, parseLabelKind(b.labelKind ?? "PRICE_TAG")));
    });
    app.post("/labels/templates/query", async (req, reply) => {
      assertNoQuery(req.query); if (!isJsonContentType(req)) return replyUnsupportedMediaType(reply);
      const actor = getActor(req), b = asObject(req.body), rawStatus = b.status ?? "ALL", rawWidth = textField(b.careWidth).trim();
      requireDomain(rawStatus === "ALL" || rawStatus === "READY" || rawStatus === "MISSING", "INVALID_HTTP_INPUT", "Invalid status filter");
      return reply.send(await store.listTemplates(actor, { labelKind: parseLabelKind(b.labelKind ?? "PRICE_TAG"), search: textField(b.search), status: rawStatus, careWidth: rawWidth || null, page: optPage(b.page, 1, 100_000), pageSize: optPage(b.pageSize, 50, 200) }));
    });
    app.post<{ Params: { productId: string; labelKind: string }; Body: Buffer }>("/labels/templates/:productId/:labelKind/upload", { bodyLimit: LABEL_TEMPLATE_MAX_BYTES + 1024 }, async (req, reply) => {
      assertNoQuery(req.query); const actor = getActor(req), labelKind = parseLabelKind(req.params.labelKind);
      if (!Buffer.isBuffer(req.body)) throw new DomainError("INVALID_UPLOAD", "请以二进制流上传 .btw 文件 (application/octet-stream)");
      const rawW = req.headers["x-label-care-width"];
      let careWidth: string | null = null;
      if (typeof rawW === "string" && rawW.trim().length > 0) {
        try { careWidth = decodeURIComponent(rawW).trim(); } catch { throw new DomainError("INVALID_HTTP_INPUT", "洗水唛宽度请求头编码无效"); }
        requireDomain(!careWidth.includes("\u0000"), "INVALID_HTTP_INPUT", "洗水唛宽度包含非法控制字符");
      }
      const rawId = req.headers["x-label-expected-id"];
      const expectedTemplateId = typeof rawId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawId.trim()) ? rawId.trim().toLowerCase() : null;
      const rawExp = req.headers["x-label-expected-sha256"];
      const expectedSha256 = typeof rawExp === "string" && /^[a-f0-9]{64}$/.test(rawExp.trim()) ? rawExp.trim() : null;
      const rawVer = req.headers["x-label-expected-version"];
      const parsedVer = typeof rawVer === "string" && /^\d+$/.test(rawVer.trim()) ? Number(rawVer.trim()) : null;
      const expectedVersion = parsedVer !== null && Number.isSafeInteger(parsedVer) && parsedVer > 0 ? parsedVer : null;
      return reply.send({ template: await store.uploadTemplate(actor, { productId: req.params.productId, labelKind, fileName: decodeHeaderFileName(req.headers["x-label-filename"]), careWidth, expectedTemplateId, expectedSha256, expectedVersion, bytes: req.body }) });
    });
    app.get<{ Params: { productId: string; labelKind: string } }>("/labels/templates/:productId/:labelKind/file", { exposeHeadRoute: false }, async (req, reply) => {
      assertNoQuery(req.query); const actor = getActor(req), bin = await store.downloadTemplate(actor, req.params.productId, parseLabelKind(req.params.labelKind));
      return reply.header("Content-Type", "application/octet-stream").header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(bin.fileName)}`).header("X-Label-Sha256", bin.sha256).send(bin.bytes);
    });
    app.post("/labels/templates/delete", async (req, reply) => {
      assertNoQuery(req.query); if (!isJsonContentType(req)) return replyUnsupportedMediaType(reply);
      const actor = getActor(req), b = asObject(req.body); requireDomain(typeof b.productId === "string", "INVALID_ID", "Expected productId");
      await store.deleteTemplate(actor, b.productId, parseLabelKind(b.labelKind)); return reply.send({ deleted: true });
    });
    app.post("/labels/size-defaults/query", async (req, reply) => { assertNoQuery(req.query); return reply.send(await store.readDefaultSizeMappings(getActor(req))); });
    app.post("/labels/size-defaults/save", async (req, reply) => {
      assertNoQuery(req.query); if (!isJsonContentType(req)) return replyUnsupportedMediaType(reply);
      const actor = getActor(req), b = asObject(req.body);
      requireDomain(typeof b.sizeGroupId === "string", "INVALID_ID", "Expected sizeGroupId");
      requireDomain(Array.isArray(b.items) && b.items.length <= 200, "INVALID_HTTP_INPUT", "Expected items array");
      const items = (b.items as unknown[]).map(e => { const o = asObject(e); requireDomain(typeof o.sizeId === "string", "INVALID_ID", "Expected sizeId"); return { sizeId: o.sizeId, offlineModel: textField(o.offlineModel), offlineSpec: textField(o.offlineSpec) }; });
      await store.saveDefaultSizeMappings(actor, { sizeGroupId: b.sizeGroupId, fitId: b.fitId ? String(b.fitId) : null, garmentScope: parseGarmentScope(b.garmentScope ?? "ALL"), items });
      return reply.send({ saved: true });
    });
    app.post("/labels/product-overrides/save", async (req, reply) => {
      assertNoQuery(req.query); if (!isJsonContentType(req)) return replyUnsupportedMediaType(reply);
      const actor = getActor(req), b = asObject(req.body);
      requireDomain(typeof b.productId === "string" && typeof b.fitId === "string", "INVALID_ID", "Expected productId and fitId");
      requireDomain(Array.isArray(b.items) && b.items.length <= 200, "INVALID_HTTP_INPUT", "Expected items array");
      const items = (b.items as unknown[]).map(e => { const o = asObject(e); requireDomain(typeof o.sizeId === "string", "INVALID_ID", "Expected sizeId"); return { sizeId: o.sizeId, offlineModel: textField(o.offlineModel), offlineSpec: textField(o.offlineSpec) }; });
      await store.saveProductSizeOverrides(actor, { productId: b.productId, fitId: b.fitId, items }); return reply.send({ saved: true });
    });
    app.post("/labels/product-overrides/reset", async (req, reply) => {
      assertNoQuery(req.query); if (!isJsonContentType(req)) return replyUnsupportedMediaType(reply);
      const actor = getActor(req), b = asObject(req.body); requireDomain(typeof b.productId === "string", "INVALID_ID", "Expected productId");
      await store.resetProductSizeOverrides(actor, b.productId, b.fitId ? String(b.fitId) : null); return reply.send({ reset: true });
    });
    app.post("/labels/print-batch/resolve", { bodyLimit: 512 * 1024 }, async (req, reply) => {
      assertNoQuery(req.query); if (!isJsonContentType(req)) return replyUnsupportedMediaType(reply);
      const actor = getActor(req), b = asObject(req.body);
      requireDomain(Array.isArray(b.items) && b.items.length > 0 && b.items.length <= 2000, "INVALID_HTTP_INPUT", "Expected items array");
      const items = (b.items as unknown[]).map(e => { const o = asObject(e); requireDomain(typeof o.skuId === "string", "INVALID_ID", "Expected skuId"); requireDomain(typeof o.quantity === "number" && Number.isSafeInteger(o.quantity), "INVALID_QUANTITY", "Expected integer quantity"); return { skuId: o.skuId, quantity: o.quantity }; });
      return reply.send(await store.resolvePrintBatch(actor, { labelKind: parseLabelKind(b.labelKind ?? "PRICE_TAG"), items }));
    });
  };
}
