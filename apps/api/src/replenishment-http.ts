import { timingSafeEqual } from "node:crypto";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { ReplenishmentError, type ReplenishmentStorePort, type ReplenishmentTrackingResultDto } from "../../../packages/application/src/replenishment-contracts.ts";
import type { TransferActor, TransferCommand, TransferResult } from "../../../packages/application/src/transfer-ports.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import type { HttpAuthenticationInput } from "./http-plugin-helpers.ts";
import { buildDirectTrackingUrl, fetchUpstreamTracking, inferCourierCarrier } from "./replenishment-tracking.ts";

export interface ReplenishmentHttpOptions { readonly authenticate: (input: HttpAuthenticationInput) => Promise<TransferActor | null>; readonly store: ReplenishmentStorePort; readonly now: () => string; readonly executeTransferCommand?: (command: TransferCommand) => Promise<TransferResult> }
const eqToken = (a: string, b: string) => { const ba = Buffer.from(a, "utf8"), bb = Buffer.from(b, "utf8"); return ba.length === bb.length && timingSafeEqual(ba, bb); };
function limiter(max: number) {
  const m = new Map<string, { c: number; r: number }>();
  return (k: string) => { const t = Date.now(), cur = m.get(k); if (!cur || t >= cur.r) { if (m.size > 2000) m.clear(); m.set(k, { c: 1, r: t + 60_000 }); return true; } if (cur.c >= max) return false; cur.c++; return true; };
}
const parseItems = (raw: unknown) => {
  if (!Array.isArray(raw)) return [];
  return raw.map(x => {
    const o = x && typeof x === "object" ? (x as Record<string, unknown>) : null, skuId = o ? String(o.skuId ?? "").trim() : "", rawQ = o?.quantity;
    if (!skuId || typeof rawQ !== "number" || !Number.isInteger(rawQ) || rawQ <= 0 || rawQ > 9999) throw new ReplenishmentError("INVALID_QUANTITY", "补货数量须为 1 至 9999 的正整数");
    return { skuId, quantity: rawQ, ...(typeof o?.expectedProductId === "string" ? { expectedProductId: o.expectedProductId } : {}), ...(typeof o?.expectedColorName === "string" ? { expectedColorName: o.expectedColorName } : {}), ...(o && "expectedFitName" in o && (o.expectedFitName === null || typeof o.expectedFitName === "string") ? { expectedFitName: o.expectedFitName as string | null } : {}), ...(typeof o?.expectedSizeName === "string" ? { expectedSizeName: o.expectedSizeName } : {}) };
  });
};
const parseTrackings = (raw: unknown) => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), out: { readonly no: string; readonly carrier: string }[] = [];
  for (const e of raw) { const no = (typeof e === "string" ? e : e && typeof e === "object" ? String((e as { no?: unknown }).no ?? "") : "").trim().toUpperCase(); if (!no) continue; if (no.length > 64) throw new ReplenishmentError("INVALID_TRACKING", "物流单号长度不能超过 64 位", 400); if (seen.has(no)) continue; seen.add(no); out.push({ no, carrier: inferCourierCarrier(no).name }); }
  return out;
};
const pubConfig = (cfg: Awaited<ReturnType<ReplenishmentStorePort["getConfig"]>>) => ({ publicPath: cfg.publicPath, printWindowStart: cfg.printWindowStart, printWindowEnd: cfg.printWindowEnd, bufferMinutes: cfg.bufferMinutes, sfSenderPhoneLast4: cfg.sfSenderPhoneLast4, sourceWarehouseId: cfg.sourceWarehouseId, sourceWarehouseName: cfg.sourceWarehouseName, printerName: cfg.printerName, printerStatus: cfg.printerStatus, printerErrorMessage: cfg.printerErrorMessage, printerHeartbeatAt: cfg.printerHeartbeatAt, printToken: cfg.printToken });

export function createReplenishmentHttpPlugin(options: ReplenishmentHttpOptions): FastifyPluginAsync {
  const { authenticate, store, now } = options, allowRead = limiter(1200), allowWrite = limiter(120);
  async function resolveTracking(trackingNo: string): Promise<ReplenishmentTrackingResultDto> {
    const cleaned = trackingNo.trim().toUpperCase(), queryUrl = buildDirectTrackingUrl(cleaned), nowIso = now(), nowMs = new Date(nowIso).getTime();
    const cached = await store.getTrackingCache(cleaned);
    if (cached && (cached.isSigned || nowMs - new Date(cached.fetchedAt).getTime() < 3600_000)) return { trackingNo: cleaned, carrier: cached.carrier, isSigned: cached.isSigned, fallback: cached.tracks.length === 0, queryUrl, tracks: cached.tracks, fetchedAt: cached.fetchedAt };
    const cfg = await store.getConfig(), up = await fetchUpstreamTracking({ trackingNo: cleaned, phoneLast4: cfg.sfSenderPhoneLast4, apiUrl: cfg.logisticsApiUrl, apiKey: cfg.logisticsApiKey });
    if (up.ok && up.tracks.length) { await store.saveTrackingCache({ trackingNo: cleaned, carrier: up.carrier, phoneLast4: cfg.sfSenderPhoneLast4, isSigned: up.isSigned, tracks: up.tracks }); return { trackingNo: cleaned, carrier: up.carrier, isSigned: up.isSigned, fallback: false, queryUrl, tracks: up.tracks, fetchedAt: nowIso }; }
    return { trackingNo: cleaned, carrier: cached?.carrier ?? inferCourierCarrier(cleaned).name, isSigned: cached?.isSigned ?? false, fallback: true, queryUrl, tracks: cached?.tracks ?? [], fetchedAt: cached?.fetchedAt ?? nowIso };
  }
  return async function replenishmentHttp(app) {
    app.addHook("onRequest", async (_req, reply) => { reply.header("Cache-Control", "no-store").header("Pragma", "no-cache"); });
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof ReplenishmentError) return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
      if (err instanceof DomainError) {
        const sc = err.code === "FORBIDDEN" || err.code === "DESTINATION_SCOPE_FORBIDDEN" ? 403 : err.code === "DOCUMENT_NOT_FOUND" || err.code === "PRODUCT_NOT_FOUND" ? 404 : err.code === "SAME_WAREHOUSE" || err.code === "EMPTY_DOCUMENT" || err.code === "INVALID_TRANSFER_LINE" || err.code === "INVALID_LINES" || err.code === "INVALID_LINE" ? 422 : 409;
        return reply.code(sc).send({ error: { code: err.code, message: err.message } });
      }
      if ((err as { code?: unknown }).code === "42P01") {
        return reply.code(503).send({ error: { code: "SCHEMA_NOT_READY", message: "补货表数据表尚未初始化，请联系管理员执行迁移" } });
      }
      const sc = typeof (err as { statusCode?: unknown }).statusCode === "number" ? (err as { statusCode: number }).statusCode : 500;
      if (sc >= 400 && sc < 500) {
        const code = typeof (err as { code?: unknown }).code === "string" ? (err as { code: string }).code : "INVALID_REQUEST";
        const msg = sc === 413 ? "提交内容过长，请精简备注或明细后重试" : sc === 415 ? "请求格式不支持" : "请求参数格式有误，请检查后重试";
        return reply.code(sc).send({ error: { code, message: msg } });
      }
      return reply.code(500).send({ error: { code: "INTERNAL_ERROR", message: "补货表请求处理失败，请稍后重试" } });
    });
    const reqActor = async (req: FastifyRequest, reply: FastifyReply) => { const a = await authenticate({ headers: req.headers, method: req.method, url: req.url, ip: req.ip ?? "" }); if (!a) { await reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "请先登录系统" } }); return null; } if (a.role === "FINANCE") { await reply.code(403).send({ error: { code: "FORBIDDEN", message: "当前角色无权访问补货表" } }); return null; } return a; };
    const reqWh = async (req: FastifyRequest, reply: FastifyReply) => { const a = await reqActor(req, reply); if (!a) return null; if (a.role !== "ADMIN" && a.role !== "WAREHOUSE") { await reply.code(403).send({ error: { code: "FORBIDDEN", message: "当前角色无权执行此操作" } }); return null; } return a; };
    const reqPub = async (req: FastifyRequest, reply: FastifyReply, write = false) => {
      const qh = String((req.query as { hallId?: string } | undefined)?.hallId ?? "").trim();
      const bh = req.body && typeof req.body === "object" ? String((req.body as { hallId?: unknown }).hallId ?? "").trim() : "";
      const bucket = qh || bh || (req.raw.socket.remoteAddress ?? "unknown");
      if (!(write ? allowWrite(`w:${bucket}`) : allowRead(`r:${bucket}`))) { await reply.code(429).send({ error: { code: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" } }); return false; }
      const t = String((req.params as { token?: string }).token ?? "").trim(), cfg = await store.getConfig();
      if (!t || !eqToken(t, cfg.publicToken)) { await reply.code(404).send({ error: { code: "INVALID_LINK", message: "补货表链接无效或已更新，请联系仓库获取最新链接" } }); return false; }
      return true;
    };
    const reqPrint = async (req: FastifyRequest, reply: FastifyReply) => {
      const t = String(req.headers["x-naijue-print-token"] ?? "").trim(), cfg = await store.getConfig();
      if (!t || !eqToken(t, cfg.printToken)) { await reply.code(401).send({ error: { code: "INVALID_PRINT_TOKEN", message: "打印守护密钥无效" } }); return false; }
      return true;
    };
    app.get("/replenishment/stores", async (req, reply) => { const a = await reqActor(req, reply); if (!a) return; const stores = await store.listStores(); return { stores: a.role === "SALESPERSON" ? stores.filter(s => s.hallId === a.hallId) : stores }; });
    app.get("/replenishment/product-stock", async (req, reply) => { if (!(await reqActor(req, reply))) return; return { items: await store.searchProductStock(String((req.query as { q?: string }).q ?? ""), 12) }; });
    app.get("/replenishment/list", async (req, reply) => { const a = await reqActor(req, reply); if (!a) return; const q = req.query as Record<string, string | undefined>; return store.listOrders({ startDate: q.startDate || null, endDate: q.endDate || null, status: q.status === "PENDING" || q.status === "COMPLETED" ? q.status : "ALL", hallId: q.hallId || null, keyword: q.keyword || null, page: q.page ? Number(q.page) : 1, pageSize: (q.pageSize ? Number(q.pageSize) : 20) as 20 | 50 | 100 | 200 }, a.role === "SALESPERSON" ? a.hallId : null); });
    app.get("/replenishment/detail/:id", async (req, reply) => { const a = await reqActor(req, reply); if (!a) return; const d = await store.getOrderDetail(String((req.params as { id?: string }).id ?? ""), a.role === "SALESPERSON" ? a.hallId : null); return d ? { order: d } : reply.code(404).send({ error: { code: "NOT_FOUND", message: "补货单不存在" } }); });
    app.post("/replenishment/create", async (req, reply) => { const a = await reqActor(req, reply); if (!a) return; const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>, reqHallId = String(b.hallId ?? "").trim(); if (a.role === "SALESPERSON" && reqHallId && reqHallId.toLowerCase() !== String(a.hallId).toLowerCase()) throw new ReplenishmentError("FORBIDDEN", "当前账号所属门店与原提交门店不一致，请刷新后重新填写", 403); const hallId = a.role === "SALESPERSON" ? String(a.hallId) : reqHallId; if (!hallId) throw new ReplenishmentError("INVALID_STORE", "请选择申请门店"); return reply.code(201).send({ order: await store.createOrder({ hallId, authorName: String(b.authorName ?? "").trim(), note: String(b.note ?? ""), source: "ERP", clientRequestKey: typeof b.clientRequestKey === "string" ? b.clientRequestKey : null, items: parseItems(b.items) }, a.accountId) }); });
    app.post("/replenishment/:id/withdraw", async (req, reply) => { const a = await reqActor(req, reply); if (!a) return; return { order: await store.withdrawOrder(String((req.params as { id?: string }).id ?? ""), a.role === "SALESPERSON" ? a.hallId : null) }; });
    app.post("/replenishment/ship", async (req, reply) => { const a = await reqWh(req, reply); if (!a) return; const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>; const orderIds = Array.isArray(b.orderIds) ? b.orderIds.map(String) : []; const exp = b.expectedStatus === "PENDING" || b.expectedStatus === "COMPLETED" ? b.expectedStatus : undefined; const expNos = Array.isArray(b.expectedTrackingNos) ? b.expectedTrackingNos.map(v => String(v ?? "").trim().toUpperCase()).filter(Boolean) : undefined; const expUpdById: Record<string, string> = {}; if (b.expectedUpdatedAtById && typeof b.expectedUpdatedAtById === "object") { for (const [k, v] of Object.entries(b.expectedUpdatedAtById as Record<string, unknown>)) { if (typeof v === "string" && v.trim()) expUpdById[k.trim()] = v.trim(); } } else if (typeof b.expectedUpdatedAt === "string" && b.expectedUpdatedAt.trim() && orderIds.length === 1 && orderIds[0]) { expUpdById[orderIds[0].trim()] = b.expectedUpdatedAt.trim(); } return store.shipOrders(orderIds, parseTrackings(b.trackings), a.accountId, exp, expNos, Object.keys(expUpdById).length ? expUpdById : undefined); });
    app.post("/replenishment/:id/revert", async (req, reply) => { if (!(await reqWh(req, reply))) return; const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>; const expNos = Array.isArray(b.expectedTrackingNos) ? b.expectedTrackingNos.map(v => String(v ?? "").trim().toUpperCase()).filter(Boolean) : undefined; const expUpd = typeof b.expectedUpdatedAt === "string" && b.expectedUpdatedAt.trim() ? b.expectedUpdatedAt.trim() : undefined; await store.revertToPending(String((req.params as { id?: string }).id ?? ""), expNos, expUpd); return { ok: true }; });
    app.post("/replenishment/:id/create-transfer", async (req, reply) => {
      const a = await reqWh(req, reply);
      if (!a) return;
      if (!options.executeTransferCommand) throw new ReplenishmentError("TRANSFER_UNAVAILABLE", "当前环境未启用调拨单写入服务", 503);
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const requestKey = typeof b.requestKey === "string" ? b.requestKey.trim() : "";
      const lines = parseItems(b.lines);
      const exec = options.executeTransferCommand;
      return store.createTransferFromOrder(String((req.params as { id?: string }).id ?? ""), { requestKey, lines }, async proposal => {
        const res = await exec({
          actor: a,
          action: "SAVE",
          requestKey: proposal.requestKey,
          expectedVersion: null,
          proposal: {
            transferId: null,
            businessDate: proposal.businessDate,
            fromWarehouseId: proposal.fromWarehouseId,
            toWarehouseId: proposal.toWarehouseId,
            note: proposal.note,
            lines: proposal.lines.map(l => ({ existingLineId: null, skuId: l.skuId, quantity: String(l.quantity) })),
          },
        });
        return { transferId: String(res.transferId) };
      });
    });
    app.post("/replenishment/:id/mark-printed", async (req, reply) => { if (!(await reqWh(req, reply))) return; const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>; const mode = b.mode === "claim" || b.mode === "release" || b.mode === "confirm" ? b.mode : undefined; const expectedClaimedAt = typeof b.expectedClaimedAt === "string" && b.expectedClaimedAt.trim() ? b.expectedClaimedAt.trim() : undefined; return store.markPrinted(String((req.params as { id?: string }).id ?? ""), { ...(mode ? { mode } : {}), ...(expectedClaimedAt ? { expectedClaimedAt } : {}) }); });
    app.get("/replenishment/tracking/:trackingNo", async (req, reply) => { if (!(await reqActor(req, reply))) return; return resolveTracking(String((req.params as { trackingNo?: string }).trackingNo ?? "")); });
    app.get("/replenishment/config", async (req, reply) => { if (!(await reqWh(req, reply))) return; return { config: pubConfig(await store.getConfig()) }; });
    app.post("/replenishment/config", async (req, reply) => { if (!(await reqWh(req, reply))) return; const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>; return { config: pubConfig(await store.updateConfig({ ...(typeof b.printWindowStart === "string" ? { printWindowStart: b.printWindowStart } : {}), ...(typeof b.printWindowEnd === "string" ? { printWindowEnd: b.printWindowEnd } : {}), ...(typeof b.bufferMinutes === "number" ? { bufferMinutes: b.bufferMinutes } : {}), ...(typeof b.sfSenderPhoneLast4 === "string" ? { sfSenderPhoneLast4: b.sfSenderPhoneLast4 } : {}) })) }; });
    app.get("/replenishment/public/:token/stores", async (req, reply) => { if (!(await reqPub(req, reply))) return; return { stores: await store.listStores() }; });
    app.get("/replenishment/public/:token/product-stock", async (req, reply) => { if (!(await reqPub(req, reply))) return; return { items: await store.searchProductStock(String((req.query as { q?: string }).q ?? ""), 10) }; });
    app.get("/replenishment/public/:token/orders", async (req, reply) => { if (!(await reqPub(req, reply))) return; const h = String((req.query as { hallId?: string }).hallId ?? "").trim(); return h ? store.listOrders({ hallId: h, page: 1, pageSize: 20 }, h) : { items: [], totalCount: 0, totalQuantity: 0, page: 1, pageSize: 20 }; });
    app.post("/replenishment/public/:token/orders", async (req, reply) => { if (!(await reqPub(req, reply, true))) return; const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>, h = String(b.hallId ?? "").trim(); if (!h) throw new ReplenishmentError("INVALID_STORE", "请选择所属门店"); return reply.code(201).send({ order: await store.createOrder({ hallId: h, authorName: String(b.authorName ?? "").trim(), note: String(b.note ?? ""), source: "WECHAT", clientRequestKey: typeof b.clientRequestKey === "string" ? b.clientRequestKey : null, items: parseItems(b.items) }, null) }); });
    app.post("/replenishment/public/:token/orders/:id/withdraw", async (req, reply) => { if (!(await reqPub(req, reply, true))) return; const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>, h = String(b.hallId ?? "").trim(); if (!h) throw new ReplenishmentError("INVALID_STORE", "缺少所属营业厅信息，无法撤回"); return { order: await store.withdrawOrder(String((req.params as { id?: string }).id ?? ""), h, "WECHAT") }; });
    app.get("/replenishment/public/:token/tracking/:trackingNo", async (req, reply) => { if (!(await reqPub(req, reply))) return; return resolveTracking(String((req.params as { trackingNo?: string }).trackingNo ?? "")); });
    app.post("/replenishment/print-agent/poll", async (req, reply) => { if (!(await reqPrint(req, reply))) return; const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>; const parseIdList = (raw: unknown) => (Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : []).filter((x): x is string => typeof x === "string" && x.trim().length > 0).map(x => x.trim().slice(0, 64)).slice(0, 200); return store.pollForPrintAgent({ printerName: typeof b.printerName === "string" ? b.printerName.slice(0, 200) : null, printerStatus: b.printerStatus === "ERROR" ? "ERROR" : "ONLINE", errorMessage: typeof b.errorMessage === "string" ? b.errorMessage.slice(0, 500) : null, pendingAckIds: parseIdList(b.pendingAckIds), interruptedIds: parseIdList(b.interruptedIds) }); });
    app.post("/replenishment/print-agent/:id/ack", async (req, reply) => { if (!(await reqPrint(req, reply))) return; return store.markPrinted(String((req.params as { id?: string }).id ?? ""), { idempotent: true }); });
  };
}
