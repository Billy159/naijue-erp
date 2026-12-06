import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import { createFinanceService, type FinanceServiceDependencies } from "../../../packages/application/src/finance-service.ts";
import { checkedActor } from "../../../packages/application/src/validation-primitives.ts";
import {
  hasUnexpectedQuery,
  installAuthenticatedPlugin,
  isJsonContentType,
  replyUnsupportedMediaType,
  type HttpAuthenticationInput,
} from "./http-plugin-helpers.ts";

export interface FinanceHttpOptions {
  readonly authenticate: (input: HttpAuthenticationInput) => Promise<ActorContext | null>;
  readonly dependencies: FinanceServiceDependencies;
}

const statuses: Readonly<Record<string, number>> = {
  INVALID_FINANCE_INPUT: 400,
  INVALID_FINANCE_AMOUNT: 400,
  INVALID_ID: 400,
  INVALID_MONEY: 400,
  MONEY_PRECISION: 400,
  MONEY_OVERFLOW: 400,
  INVALID_BUSINESS_DATE: 400,
  FORBIDDEN: 403,
  FINANCE_NOT_FOUND: 404,
  FINANCE_READ_ABORTED: 408,
  FINANCE_CONFLICT: 409,
  FINANCE_STATUS_CONFLICT: 409,
  VERSION_CONFLICT: 409,
  IDEMPOTENCY_CONFLICT: 409,
  FINANCE_REFERENCE_UNAVAILABLE: 422,
};

export function createFinanceHttpPlugin(options: FinanceHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Finance HTTP requires explicit authentication");
  const service = createFinanceService(options.dependencies);

  return async function financeHttp(app) {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate: options.authenticate,
      mapActor: actor => checkedActor(actor, "Invalid trusted finance actor"),
      abortSignal: true,
      statuses,
      authFailureMessage: "Finance authentication failed",
      missingContextMessage: "Missing trusted finance context",
      domainErrorMessage: (_code, status, err) => status === 403 ? "当前账号无权访问财务功能" : err.message,
      internalErrorMessage: "财务请求处理失败，请稍后重试",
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

    postJson("/finance/references/query", (actor, _body, signal) => service.readReferences(actor, signal));
    postJson("/finance/documents/query", (actor, body, signal) => service.listDocuments(actor, body, signal));
    postJson("/finance/documents/detail/query", (actor, body, signal) => service.getDocumentDetail(actor, body, signal));
    postJson("/finance/documents/commands", (actor, body) => service.executeDocumentCommand(actor, body));
    postJson("/finance/other-parties/query", (actor, body, signal) => service.listOtherParties(actor, body, signal));
    postJson("/finance/other-parties/commands", (actor, body) => service.executeOtherPartyCommand(actor, body));
    postJson("/finance/categories/query", (actor, body, signal) => service.listCategories(actor, body, signal));
    postJson("/finance/categories/commands", (actor, body) => service.executeCategoryCommand(actor, body));
    postJson("/finance/reports/party-reconciliation/query", (actor, body, signal) => service.queryPartyReconciliation(actor, body, signal));
    postJson("/finance/reports/party-statement/query", (actor, body, signal) => service.queryPartyStatement(actor, body, signal));
    postJson("/finance/reports/fund-accounts/query", (actor, body, signal) => service.queryFundAccountSummary(actor, body, signal));
    postJson("/finance/reports/fund-ledger/query", (actor, body, signal) => service.queryFundAccountLedger(actor, body, signal));
    postJson("/finance/reports/expense-stats/query", (actor, body, signal) => service.queryExpenseStats(actor, body, signal));
  };
}
