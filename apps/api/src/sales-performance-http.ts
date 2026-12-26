import { renderWecomBrandIconPng } from './wecom-card-renderer.ts';
import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import { checkedActor } from "../../../packages/application/src/validation-primitives.ts";
import type { SalesPerformanceStorePort } from "../../../packages/application/src/sales-performance-ports.ts";
import { hasUnexpectedQuery, installAuthenticatedPlugin, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

interface SalesPerformanceHttpOptions {
  readonly authenticate: (input: HttpAuthenticationInput) => Promise<ActorContext | null>;
  readonly store: SalesPerformanceStorePort;
}
const statuses: Readonly<Record<string, number>> = { INVALID_PERFORMANCE_INPUT: 400, FORBIDDEN: 403, PERFORMANCE_READ_ABORTED: 408, PERFORMANCE_UNAVAILABLE: 503 };

export function createSalesPerformanceHttpPlugin(options: SalesPerformanceHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Sales performance HTTP requires explicit authentication");
  const { store } = options;
  return async function salesPerformanceHttp(app) {
    app.get('/sales/performance/wecom/brand-icon.png', async (request, reply) => hasUnexpectedQuery(request.query) ? reply.code(400).send({ error: { code: "INVALID_HTTP_INPUT", message: "Unexpected query string" } }) : reply.type('image/png').header('Cache-Control', 'public, max-age=86400').header('X-Content-Type-Options', 'nosniff').send(await renderWecomBrandIconPng()));
    await app.register(async app => {
    const { postJson } = installAuthenticatedPlugin(app, {
      authenticate: options.authenticate, mapActor: actor => checkedActor(actor, "Invalid trusted performance actor"),
      abortSignal: true, statuses, authFailureMessage: "Sales performance authentication failed", missingContextMessage: "Missing trusted performance context",
      domainErrorMessage: (_code, _status, err) => err.message, internalErrorMessage: "业绩报告请求处理失败，请稍后重试",
    });
    postJson("/sales/performance/wecom/preview/query", (actor, body, signal) => store.queryWecomPreview(actor, (body && typeof body === "object" ? body : {}) as { mode?: unknown; date?: unknown }, signal));
    postJson("/sales/performance/query", (actor, body, signal) => store.queryReport(actor, (body && typeof body === "object" ? body : {}) as { mode?: unknown; date?: unknown }, signal));
    postJson("/sales/performance/hall-detail/query", (actor, body, signal) => store.queryHallDetail(actor, (body && typeof body === "object" ? body : {}) as { mode?: unknown; date?: unknown; hallKey?: unknown }, signal));
    postJson("/sales/performance/wecom/settings/query", (actor, _body, signal) => store.getWecomSettings(actor, signal));
    postJson("/sales/performance/wecom/settings/save", (actor, body) => store.saveWecomSettings(actor, body));
    postJson("/sales/performance/wecom/push", (actor, body) => store.pushManual(actor, body));
    });
  };
}
