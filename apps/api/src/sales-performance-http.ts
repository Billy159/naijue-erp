import { decryptCardBannerToken, renderWecomBrandIconPng, renderWecomCardBannerPng } from './wecom-card-renderer.ts';
import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import { checkedActor } from "../../../packages/application/src/validation-primitives.ts";
import type { SalesPerformanceStorePort } from "../../../packages/application/src/sales-performance-ports.ts";
import { hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export interface SalesPerformanceHttpOptions {
  readonly authenticate: (input: HttpAuthenticationInput) => Promise<ActorContext | null>;
  readonly store: SalesPerformanceStorePort;
}
const statuses: Readonly<Record<string, number>> = { INVALID_PERFORMANCE_INPUT: 400, FORBIDDEN: 403, PERFORMANCE_READ_ABORTED: 408, PERFORMANCE_UNAVAILABLE: 503 };

export function createSalesPerformanceHttpPlugin(options: SalesPerformanceHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Sales performance HTTP requires explicit authentication");
  const { store } = options;
  return async function salesPerformanceHttp(app) {
    app.get('/sales/performance/wecom/brand-icon.png', async (request, reply) => hasUnexpectedQuery(request.query) ? reply.code(400).send({ error: { code: "INVALID_HTTP_INPUT", message: "Unexpected query string" } }) : reply.type('image/png').header('Cache-Control', 'public, max-age=86400').header('X-Content-Type-Options', 'nosniff').send(await renderWecomBrandIconPng()));
    app.get('/sales/performance/wecom/card-image.png', async (request, reply) => {
      const q = (request.query && typeof request.query === 'object' ? request.query : {}) as Record<string, unknown>, keys = Object.keys(q), token = typeof q.t === 'string' ? q.t : '';
      if (keys.length !== 1 || keys[0] !== 't' || !token) return reply.code(404).header('X-Content-Type-Options', 'nosniff').send({ error: { code: "NOT_FOUND", message: "图片链接无效或已失效" } });
      const webhook = await store.getWecomWebhookUrlForCardSigning(), data = webhook ? decryptCardBannerToken(token, webhook) : null;
      if (!data) return reply.code(404).header('X-Content-Type-Options', 'nosniff').send({ error: { code: "NOT_FOUND", message: "图片链接无效或已失效" } });
      return reply.type('image/png').header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff').send(await renderWecomCardBannerPng(data));
    });
    await app.register(async app => {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate: options.authenticate, mapActor: actor => checkedActor(actor, "Invalid trusted performance actor"),
      abortSignal: true, statuses, authFailureMessage: "Sales performance authentication failed", missingContextMessage: "Missing trusted performance context",
      domainErrorMessage: (_code, _status, err) => err.message, internalErrorMessage: "业绩报告请求处理失败，请稍后重试",
    });
    const postJson = <T>(path: string, handler: (actor: ActorContext, body: unknown, signal: AbortSignal) => Promise<T>) => {
      app.post(path, async (request, reply) => {
        if (hasUnexpectedQuery(request.query)) return reply.code(400).send({ error: { code: "INVALID_HTTP_INPUT", message: "Unexpected query string" } });
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        const { actor, controller } = getContext(request);
        return handler(actor, request.body, controller.signal);
      });
    };
    postJson("/sales/performance/wecom/preview/query", (actor, body, signal) => store.queryWecomPreview(actor, (body && typeof body === "object" ? body : {}) as { mode?: unknown; date?: unknown }, signal));
    postJson("/sales/performance/query", (actor, body, signal) => store.queryReport(actor, (body && typeof body === "object" ? body : {}) as { mode?: unknown; date?: unknown }, signal));
    postJson("/sales/performance/hall-detail/query", (actor, body, signal) => store.queryHallDetail(actor, (body && typeof body === "object" ? body : {}) as { mode?: unknown; date?: unknown; hallKey?: unknown }, signal));
    postJson("/sales/performance/wecom/settings/query", (actor, _body, signal) => store.getWecomSettings(actor, signal));
    postJson("/sales/performance/wecom/settings/save", (actor, body) => store.saveWecomSettings(actor, body));
    postJson("/sales/performance/wecom/push", (actor, body) => store.pushManual(actor, body));
    });
  };
}
