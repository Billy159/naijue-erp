import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import { checkedActor } from "../../../packages/application/src/validation-primitives.ts";
import type { PostgresSalesPerformanceStore } from "../../../adapters/postgres/src/sales-performance-store.ts";
import {
  hasUnexpectedQuery,
  installAuthenticatedPlugin,
  isJsonContentType,
  replyUnsupportedMediaType,
  type HttpAuthenticationInput,
} from "./http-plugin-helpers.ts";

export interface SalesPerformanceHttpOptions {
  readonly authenticate: (input: HttpAuthenticationInput) => Promise<ActorContext | null>;
  readonly store: PostgresSalesPerformanceStore;
}

const statuses: Readonly<Record<string, number>> = {
  INVALID_PERFORMANCE_INPUT: 400,
  FORBIDDEN: 403,
  PERFORMANCE_READ_ABORTED: 408,
};

export function createSalesPerformanceHttpPlugin(options: SalesPerformanceHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") {
    throw new TypeError("Sales performance HTTP requires explicit authentication");
  }
  const { store } = options;

  return async function salesPerformanceHttp(app) {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate: options.authenticate,
      mapActor: actor => checkedActor(actor, "Invalid trusted performance actor"),
      abortSignal: true,
      statuses,
      authFailureMessage: "Sales performance authentication failed",
      missingContextMessage: "Missing trusted performance context",
      domainErrorMessage: (_code, status, err) => status === 403 ? err.message : err.message,
      internalErrorMessage: "业绩报告请求处理失败，请稍后重试",
    });

    const postJson = <T>(
      path: string,
      handler: (actor: ActorContext, body: unknown, signal: AbortSignal) => Promise<T>,
    ) => {
      app.post(path, async (request, reply) => {
        if (hasUnexpectedQuery(request.query)) {
          return reply.code(400).send({ error: { code: "INVALID_HTTP_INPUT", message: "Unexpected query string" } });
        }
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        const { actor, controller } = getContext(request);
        return handler(actor, request.body, controller.signal);
      });
    };

    postJson("/sales/performance/query", (actor, body, signal) =>
      store.queryReport(actor, (body && typeof body === "object" ? body : {}) as { mode?: unknown; date?: unknown }, signal));

    postJson("/sales/performance/hall-detail/query", (actor, body, signal) =>
      store.queryHallDetail(actor, (body && typeof body === "object" ? body : {}) as { mode?: unknown; date?: unknown; hallKey?: unknown }, signal));

    postJson("/sales/performance/wecom/settings/query", (actor, _body, signal) =>
      store.getWecomSettings(actor, signal));

    postJson("/sales/performance/wecom/settings/save", (actor, body) =>
      store.saveWecomSettings(actor, body));

    postJson("/sales/performance/wecom/push", (actor, body) =>
      store.pushManual(actor, body));
  };
}
