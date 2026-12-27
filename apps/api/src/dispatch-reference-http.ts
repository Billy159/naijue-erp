import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import {
  DispatchReferenceError,
  type DispatchDays,
  type DispatchGlobalTab,
  type DispatchReferenceStorePort,
  type DispatchSortKey,
  type DispatchStoreTab,
} from "../../../packages/application/src/dispatch-reference-contracts.ts";
import {
  analysisRoles, categoryGroups, periods, productTags, sortColumns, warehouseActionCodes,
  type AnalysisQuery, type ProductTag, type WarehouseActionCode,
} from "../../../packages/application/src/merchandise-analysis-contracts.ts";
import { resolveAnalysisDates } from "../../../packages/application/src/merchandise-analysis-engine.ts";
import type { TransferActor, TransferCommand, TransferResult } from "../../../packages/application/src/transfer-ports.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import { hasAnyStaffRole, type RoleSubject } from "../../../packages/domain/src/roles.ts";
import { beijingDateIso, entityId } from "../../../packages/domain/src/values.ts";
import { resolveSessionPrincipal, type AuthenticationHttpOptions } from "./authentication.ts";
export interface DispatchTransferWarehouseCheck {
  readonly hallId: string;
  readonly fromWarehouseId: string;
  readonly toWarehouseId: string;
  readonly isRetry: boolean;
  readonly qtyBySku: ReadonlyMap<string, number>;
}
interface DispatchReferenceHttpOptions {
  readonly authentication: AuthenticationHttpOptions;
  readonly store: DispatchReferenceStorePort;
  readonly now: () => string;
  readonly executeTransferCommand?: (command: TransferCommand, warehouseCheck?: DispatchTransferWarehouseCheck) => Promise<TransferResult>;
}
function parseDays(raw: unknown): DispatchDays {
  if (raw === undefined || raw === null || raw === "") return 90;
  if (typeof raw !== "number" && typeof raw !== "string") {
    throw new DispatchReferenceError("INVALID_DAYS", "天数参数格式无效", 400);
  }
  const n = Number(raw);
  return n === 30 || n === 180 ? n : 90;
}
function parseBodyStr(raw: unknown, fieldName: string): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") {
    throw new DispatchReferenceError("INVALID_PARAM", `参数 ${fieldName} 格式无效`, 400);
  }
  return raw.trim();
}
function parseBodyStringList(raw: unknown, fieldName: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.some(item => typeof item !== "string")) {
    throw new DispatchReferenceError("INVALID_PARAM", `参数 ${fieldName} 须为字符串数组`, 400);
  }
  return (raw as string[]).map(s => s.trim());
}
function parseSort(raw: unknown): DispatchSortKey {
  const s = String(raw ?? "");
  if (s === "sold" || s === "avgPrice" || s === "storeStock" || s === "priceDiff" || s === "pressStock") return s;
  return "score";
}
function parseTab(raw: unknown, hasHall: boolean): DispatchGlobalTab | DispatchStoreTab {
  const s = String(raw ?? "");
  if (hasHall) return s === "unpushed" ? "unpushed" : "existing";
  return s === "bad" ? "bad" : "good";
}
export function createDispatchReferenceHttpPlugin(options: DispatchReferenceHttpOptions): FastifyPluginAsync {
  const { authentication, store, now } = options;
  const trustedOrigin = new URL(authentication.trustedOrigin).origin;
  const boundService = Object.freeze({ resolve: authentication.service.resolve.bind(authentication.service) });
  async function requireReadPrincipal(req: FastifyRequest, reply: FastifyReply) {
    const principal = await resolveSessionPrincipal(boundService, trustedOrigin, {
      headers: req.headers,
      method: req.method,
      url: req.url,
    });
    if (!principal) {
      await reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "请先登录系统" } });
      return null;
    }
    const subject: RoleSubject = { role: principal.role, ...(principal.roles ? { roles: principal.roles } : {}) };
    if (!hasAnyStaffRole(subject, "ADMIN", "WAREHOUSE", "FINANCE")) {
      await reply.code(403).send({ error: { code: "FORBIDDEN", message: "当前角色无权访问货品分析" } });
      return null;
    }
    return { principal, subject };
  }
  async function requireWriteActor(req: FastifyRequest, reply: FastifyReply): Promise<TransferActor | null> {
    const auth = await requireReadPrincipal(req, reply);
    if (!auth) return null;
    if (!hasAnyStaffRole(auth.subject, "ADMIN", "WAREHOUSE")) {
      await reply.code(403).send({ error: { code: "FORBIDDEN", message: "当前角色无权生成调拨单草稿" } });
      return null;
    }
    const role = hasAnyStaffRole(auth.subject, "ADMIN") ? "ADMIN" : "WAREHOUSE";
    return Object.freeze({
      accountId: entityId("account", auth.principal.accountId),
      hallId: auth.principal.hallId === null ? null : entityId("hall", auth.principal.hallId),
      role,
    });
  }
  return async function dispatchReferenceHttp(app) {
    app.addHook("onRequest", async (_req, reply) => {
      reply.header("Cache-Control", "no-store").header("Pragma", "no-cache");
    });
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof DispatchReferenceError) {
        return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
      }
      if (err instanceof DomainError) {
        const sc = err.code === "PASSWORD_CHANGE_REQUIRED" || err.code === "FORBIDDEN" || err.code === "DESTINATION_SCOPE_FORBIDDEN" ? 403
          : err.code === "DOCUMENT_NOT_FOUND" || err.code === "PRODUCT_NOT_FOUND" ? 404
          : err.code === "SAME_WAREHOUSE" || err.code === "EMPTY_DOCUMENT" || err.code === "INVALID_TRANSFER_LINE" || err.code === "INVALID_LINES" ? 422
          : 409;
        return reply.code(sc).send({ error: { code: err.code, message: err.message } });
      }
      const sc = typeof (err as { statusCode?: unknown }).statusCode === "number" ? (err as { statusCode: number }).statusCode : 500;
      if (sc >= 400 && sc < 500) {
        return reply.code(sc).send({ error: { code: "INVALID_REQUEST", message: "请求参数格式有误，请检查后重试" } });
      }
      return reply.code(500).send({ error: { code: "INTERNAL_ERROR", message: "货品分析请求处理失败，请稍后重试" } });
    });
    app.get("/dispatch-reference/meta", async (req, reply) => {
      if (!(await requireReadPrincipal(req, reply))) return;
      return store.getMeta();
    });
    const singleQueryStr = (v: unknown, field: string): string => {
      if (v === undefined || v === null) return "";
      if (typeof v !== "string") throw new DispatchReferenceError("INVALID_QUERY", `查询参数 ${field} 不支持重复传参`);
      return v.trim();
    };
    const invalid = (field: string): never => {
      throw new DispatchReferenceError("INVALID_QUERY", `查询参数 ${field} 无效`);
    };
    const uuid = (value: string, field: string) =>
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : invalid(field);
    const choice = <T extends string>(q: Record<string, unknown>, field: string, allowed: readonly T[], fallback: T): T => {
      const value = singleQueryStr(q[field], field) || fallback;
      return allowed.find(v => v === value) ?? invalid(field);
    };
    const analysisQuery = (q: Record<string, unknown>, canViewProfit: boolean): AnalysisQuery => {
      const hall = singleQueryStr(q.hallId, "hallId");
      const period = choice(q, "period", periods, "30d");
      return { hallId: hall ? uuid(hall, "hallId") : null, canViewProfit,
        ...resolveAnalysisDates(period, now(), singleQueryStr(q.startDate, "startDate"), singleQueryStr(q.endDate, "endDate")) };
    };
    const canProfit = (s: RoleSubject) => hasAnyStaffRole(s, "ADMIN", "WAREHOUSE", "FINANCE");
    app.get("/dispatch-reference/analysis/meta", async (req, reply) => {
      const auth = await requireReadPrincipal(req, reply);
      if (!auth) return;
      const canViewProfit = canProfit(auth.subject);
      return { ...await store.getAnalysisMeta(canViewProfit), canViewProfit };
    });
    const multiChoice = <T extends string>(raw: unknown, field: string, allowed: readonly T[]): T[] => {
      const vals = (Array.isArray(raw) ? raw : [raw])
        .flatMap(v => singleQueryStr(v, field).split(",")).map(v => v.trim()).filter(Boolean);
      const out: T[] = [];
      for (const v of vals) {
        const hit = allowed.find(a => a === v);
        if (!hit) invalid(field);
        if (!out.includes(hit!)) out.push(hit!);
      }
      return out;
    };
    app.get("/dispatch-reference/analysis/list", async (req, reply) => {
      const auth = await requireReadPrincipal(req, reply);
      if (!auth) return;
      const canViewProfit = canProfit(auth.subject);
      const q = req.query as Record<string, unknown>;
      const role = choice(q, "role", ["all", ...analysisRoles] as const, "all");
      const tags = multiChoice<ProductTag>(q.tags, "tags", productTags);
      const actions = multiChoice<WarehouseActionCode>(q.actions, "actions", warehouseActionCodes);
      if ((role === "profit" || tags.includes("profit")) && !canViewProfit) {
        throw new DispatchReferenceError("FORBIDDEN", "无权查看利润款", 403);
      }
      const rawPage = singleQueryStr(q.page, "page") || "1";
      const page = Number(rawPage);
      if (!/^[1-9]\d*$/.test(rawPage) || !Number.isSafeInteger(page)) invalid("page");
      const pageSize = Number(choice(q, "pageSize", ["20", "50", "100"] as const, "50")) as 20 | 50 | 100;
      const seasonIds = (Array.isArray(q.seasonIds) ? q.seasonIds : [q.seasonIds])
        .flatMap(v => singleQueryStr(v, "seasonIds").split(",")).map(v => v.trim()).filter(Boolean);
      const sortCol = choice(q, "sortCol", sortColumns, "");
      if (!canViewProfit && (sortCol === "margin" || sortCol === "rate" || sortCol === "capital")) {
        throw new DispatchReferenceError("FORBIDDEN", "无权按毛利排序", 403);
      }
      const list = await store.queryAnalysisList({
        ...analysisQuery(q, canViewProfit), role, tags, actions, page, pageSize, seasonIds,
        keyword: singleQueryStr(q.keyword, "keyword"), sortCol,
        catGroup: choice(q, "catGroup", categoryGroups.map(g => g.key), "all"),
      });
      const result = q.includeMeta === "1"
        ? { ...list, meta: { ...await store.getAnalysisMeta(canViewProfit), canViewProfit } } : list;
      if (canViewProfit) return result;
      return { ...result, canViewProfit, roleCounts: { ...result.roleCounts, profit: null },
        summary: { ...result.summary, totalMargin: null, totalTiedCapital: null },
        items: result.items.map(item => {
          const { profit: _p, ...safeReasons } = item.tagReasons;
          return {
            ...item, cost: null, tiedCapital: null, totalMargin: null, unitMargin: null, marginRate: null, catAvgMarginRate: null,
            productTags: item.productTags.filter(t => t !== "profit"), tagReasons: safeReasons,
          };
        }) };
    });
    app.get("/dispatch-reference/analysis/product/:productId", async (req, reply) => {
      const auth = await requireReadPrincipal(req, reply);
      if (!auth) return;
      const canViewProfit = canProfit(auth.subject);
      const productId = uuid((req.params as { productId: string }).productId, "productId");
      const data = await store.getAnalysisProduct(productId, analysisQuery(req.query as Record<string, unknown>, canViewProfit));
      if (!data) throw new DispatchReferenceError("NOT_FOUND", "商品不存在", 404);
      if (canViewProfit) return data;
      const { profit: _p, ...safeReasons } = data.tagReasons;
      return {
        ...data, canViewProfit, cost: null, tiedCapital: null, totalMargin: null, unitMargin: null, marginRate: null, catAvgMarginRate: null,
        productTags: data.productTags.filter(t => t !== "profit"), tagReasons: safeReasons,
      };
    });
    app.get("/dispatch-reference/list", async (req, reply) => {
      if (!(await requireReadPrincipal(req, reply))) return;
      const q = (req.query ?? {}) as Record<string, unknown>;
      const hallId = singleQueryStr(q.hallId, "hallId") || null;
      const rawPs = Number(singleQueryStr(q.pageSize, "pageSize") || "50");
      const pageSize = rawPs === 20 || rawPs === 100 ? rawPs : 50;
      return store.queryList({
        hallId,
        tab: parseTab(singleQueryStr(q.tab, "tab") || undefined, Boolean(hallId)),
        keyword: singleQueryStr(q.keyword, "keyword") || null,
        categoryId: singleQueryStr(q.categoryId, "categoryId") || null,
        days: parseDays(singleQueryStr(q.days, "days") || undefined),
        inStockOnly: singleQueryStr(q.inStockOnly, "inStockOnly") !== "false",
        sortBy: parseSort(singleQueryStr(q.sortBy, "sortBy") || undefined),
        page: Math.max(1, Number(singleQueryStr(q.page, "page") || "1") || 1),
        pageSize,
      });
    });
    app.get("/dispatch-reference/product/:productId/halls", async (req, reply) => {
      if (!(await requireReadPrincipal(req, reply))) return;
      const productId = String((req.params as { productId?: string }).productId ?? "").trim();
      const q = (req.query ?? {}) as Record<string, unknown>;
      const days = parseDays(singleQueryStr(q.days, "days") || undefined);
      const data = await store.getProductHalls(productId, days);
      if (!data) return reply.code(404).send({ error: { code: "NOT_FOUND", message: "商品不存在" } });
      return data;
    });
    app.post("/dispatch-reference/sku-matrix", async (req, reply) => {
      if (!(await requireReadPrincipal(req, reply))) return;
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const hallId = parseBodyStr(b.hallId, "hallId");
      const productIds = parseBodyStringList(b.productIds, "productIds");
      if (!hallId) throw new DispatchReferenceError("INVALID_HALL", "缺少目标门店");
      const data = await store.getSkuMatrix(hallId, productIds);
      if (!data) return reply.code(404).send({ error: { code: "NOT_FOUND", message: "目标门店不存在或已停用" } });
      return data;
    });
    // 跟踪在途提交与已主动取消的 requestKey，防止断线重连或在途请求尚未拿锁时被误解锁导致重复建单
    const inFlightByKey = new Map<string, Promise<void>>();
    const cancelledKeys = new Set<string>();
    const markCancelled = (k: string) => {
      cancelledKeys.add(k);
      if (cancelledKeys.size > 5000) {
        const oldest = cancelledKeys.values().next().value;
        if (oldest !== undefined) cancelledKeys.delete(oldest);
      }
    };
    app.post("/dispatch-reference/cancel-pending", async (req, reply) => {
      const actor = await requireWriteActor(req, reply);
      if (!actor) return;
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const requestKey = typeof b.requestKey === "string" ? b.requestKey.trim().slice(0, 80) : "";
      if (!requestKey) throw new DispatchReferenceError("INVALID_REQUEST_KEY", "缺少 requestKey 参数");
      const k = `${String(actor.accountId)}:${requestKey}`;
      markCancelled(k);
      while (inFlightByKey.has(k)) {
        try { await inFlightByKey.get(k); } catch { /* ignore */ }
      }
      const transferId = store.findTransferReceipt
        ? await store.findTransferReceipt(String(actor.accountId), requestKey)
        : null;
      return { transferId };
    });
    app.post("/dispatch-reference/create-transfer", async (req, reply) => {
      const actor = await requireWriteActor(req, reply);
      if (!actor) return;
      if (!options.executeTransferCommand) {
        throw new DispatchReferenceError("TRANSFER_UNAVAILABLE", "当前环境未启用调拨单写入服务", 503);
      }
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const hallId = parseBodyStr(b.hallId, "hallId");
      if (b.lines !== undefined && !Array.isArray(b.lines)) {
        throw new DispatchReferenceError("INVALID_LINES", "配货明细格式无效", 400);
      }
      const rawLines = Array.isArray(b.lines) ? b.lines : [];
      const lines = rawLines.map(item => {
        const o = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
        const skuId = o && typeof o.skuId === "string" ? o.skuId.trim().toLowerCase() : "";
        const qty = o && typeof o.quantity === "number" ? o.quantity : Number.NaN;
        if (!skuId || !Number.isInteger(qty) || qty <= 0 || qty > 9999) {
          throw new DispatchReferenceError("INVALID_QUANTITY", "配货数量须为 1 至 9999 的正整数");
        }
        return { skuId, quantity: qty };
      });
      if (!hallId) throw new DispatchReferenceError("INVALID_HALL", "缺少目标门店");
      if (!lines.length) throw new DispatchReferenceError("EMPTY_LINES", "请至少填写一件配货数量");
      if (lines.length > 200) throw new DispatchReferenceError("TOO_MANY_LINES", "单张调拨单最多包含 200 条规格明细");
      const rawReqKey = typeof b.requestKey === "string" && b.requestKey.trim() ? b.requestKey.trim().slice(0, 80) : "";
      const requestKey = rawReqKey || `dispatch-ref:${randomUUID()}`;
      const flightKey = `${String(actor.accountId)}:${requestKey}`;
      while (inFlightByKey.has(flightKey)) {
        try { await inFlightByKey.get(flightKey); } catch { /* ignore */ }
      }
      if (cancelledKeys.has(flightKey)) {
        throw new DispatchReferenceError("REQUEST_CANCELLED", "原提交已被解锁取消，请重新核对后提交", 409);
      }
      let releaseFlight!: () => void;
      const flightPromise = new Promise<void>(resolve => { releaseFlight = resolve; });
      inFlightByKey.set(flightKey, flightPromise);
      try {
        const wh = await store.resolveTransferWarehouses(hallId);
        const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const parseOptionalWh = (raw: unknown, field: string): string | null => {
          if (raw === undefined || raw === null || raw === "") return null;
          if (typeof raw !== "string" || !uuidRe.test(raw.trim())) {
            throw new DispatchReferenceError("INVALID_WAREHOUSE", `参数 ${field} 须为有效仓库 ID`, 400);
          }
          return raw.trim().toLowerCase();
        };
        const reqFromWh = parseOptionalWh(b.fromWarehouseId, "fromWarehouseId");
        const reqToWh = parseOptionalWh(b.toWarehouseId, "toWarehouseId");
        const isRetry = b.isRetry === true;
        const hasExistingReceipt = Boolean(
          isRetry && rawReqKey && store.hasOperationReceipt && (await store.hasOperationReceipt(String(actor.accountId), rawReqKey)),
        );
        let fromWarehouseId: string | null;
        let toWarehouseId: string | null;
        if (hasExistingReceipt) {
          // 已落库回执的重放必须保持原仓库，以命中 transferService 的 requestKey 幂等校验
          fromWarehouseId = reqFromWh ?? wh?.fromWarehouseId ?? null;
          toWarehouseId = reqToWh ?? wh?.toWarehouseId ?? null;
        } else {
          // 首次提交或首次请求未送达服务端时，一律按当前最新有效仓库配置核对
          if (!wh?.fromWarehouseId || !wh?.toWarehouseId) {
            if (isRetry) {
              throw new DispatchReferenceError(
                "WAREHOUSE_UNAVAILABLE_RETRY",
                "当前总仓或目标门店仓库暂不可用，请稍后重试或点击「核对并解锁」重新配货",
                409,
              );
            }
            throw new DispatchReferenceError("WAREHOUSE_UNAVAILABLE", "未找到可用的总仓或目标门店仓库", 422);
          }
          const partialWarehouse = (reqFromWh !== null) !== (reqToWh !== null);
          if (partialWarehouse || (reqFromWh && reqFromWh !== wh.fromWarehouseId) || (reqToWh && reqToWh !== wh.toWarehouseId)) {
            if (isRetry) {
              throw new DispatchReferenceError(
                "WAREHOUSE_CONFIG_CHANGED_RETRY",
                "配货总仓或目标门店默认仓配置已变更，请点击「核对并解锁」重新核对库存后再提交",
                409,
              );
            }
            throw new DispatchReferenceError("WAREHOUSE_CONFIG_CHANGED", "配货总仓或目标门店默认仓配置已变更，请重新打开配货车核对库存后再提交", 422);
          }
          fromWarehouseId = wh.fromWarehouseId;
          toWarehouseId = wh.toWarehouseId;
        }
        const hallName = wh?.hallName ?? "选定门店";
        if (!fromWarehouseId || !toWarehouseId) throw new DispatchReferenceError("WAREHOUSE_UNAVAILABLE", "未找到可用的总仓或目标门店仓库", 422);
        if (fromWarehouseId === toWarehouseId) {
          throw new DispatchReferenceError("SAME_WAREHOUSE", "调出仓库与调入仓库不能相同", 422);
        }
        const qtyBySku = new Map<string, number>();
        for (const l of lines) qtyBySku.set(l.skuId, (qtyBySku.get(l.skuId) ?? 0) + l.quantity);
        // 调拨单草稿（SAVE）本身不扣减库存；此处先做快速预检，真实 Postgres 写入时还会于同一写事务内加 FOR SHARE 复核余额
        if (!hasExistingReceipt && store.getWarehouseSkuStocks) {
          const liveStocks = await store.getWarehouseSkuStocks(fromWarehouseId, lines.map(l => l.skuId));
          for (const [skuId, totalQty] of qtyBySku.entries()) {
            const avail = skuId in liveStocks ? liveStocks[skuId] : 0;
            if (avail === null || avail === undefined) {
              if (isRetry) {
                throw new DispatchReferenceError("INVENTORY_NOT_READY_RETRY", "部分规格总仓库存尚未核准（未知），请点击「核对并解锁」调整后再提交", 409);
              }
              throw new DispatchReferenceError("INVENTORY_NOT_READY", "部分规格总仓库存尚未核准（未知），暂不可生成调拨单，请先核对库存", 422);
            }
            if (totalQty > avail) {
              if (isRetry) {
                throw new DispatchReferenceError("INSUFFICIENT_STOCK_RETRY", "部分规格总仓现存已不足，请点击「核对并解锁」调整数量后再提交", 409);
              }
              throw new DispatchReferenceError("INSUFFICIENT_STOCK", "部分规格总仓现存不足，请重新打开配货车核对最新库存后再提交", 422);
            }
          }
        }
        if (cancelledKeys.has(flightKey)) {
          throw new DispatchReferenceError("REQUEST_CANCELLED", "原提交已被解锁取消，请重新核对后提交", 409);
        }
        const rawBizDate = typeof b.businessDate === "string" ? b.businessDate.trim() : "";
        const rawNote = typeof b.note === "string" ? b.note.trim() : "";
        if (isRetry && (!rawReqKey || !/^\d{4}-\d{2}-\d{2}$/.test(rawBizDate) || !rawNote)) {
          throw new DispatchReferenceError("INVALID_RETRY_PAYLOAD", "重试请求缺少原始单据日期、备注或提交编号，请点击「核对并解锁」后重新提交", 400);
        }
        const businessDate = /^\d{4}-\d{2}-\d{2}$/.test(rawBizDate) ? rawBizDate : beijingDateIso(now());
        const note = rawNote
          ? rawNote.slice(0, 200)
          : `调拨合单（发往${hallName}）`;
        const res = await options.executeTransferCommand({
          actor,
          action: "SAVE",
          requestKey,
          expectedVersion: null,
          proposal: {
            transferId: null,
            businessDate,
            fromWarehouseId: entityId("warehouse", fromWarehouseId),
            toWarehouseId: entityId("warehouse", toWarehouseId),
            note,
            lines: lines.map(l => ({
              existingLineId: null,
              skuId: entityId("sku", l.skuId),
              quantity: String(l.quantity),
            })),
          },
        }, hasExistingReceipt ? undefined : { hallId, fromWarehouseId, toWarehouseId, isRetry, qtyBySku });
        return { transferId: String(res.transferId), hallId, hallName, lineCount: lines.length };
      } finally {
        if (inFlightByKey.get(flightKey) === flightPromise) inFlightByKey.delete(flightKey);
        releaseFlight();
      }
    });
  };
}
