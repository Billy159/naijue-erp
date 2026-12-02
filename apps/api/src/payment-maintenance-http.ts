import type { FastifyPluginAsync } from "fastify";
import type { ProductQueryAuthenticationInput } from "./product-query-http.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { PaymentMaintenanceDependencies, PaymentMaintenanceKind } from "../../../packages/application/src/payment-maintenance-service.ts";
import { createPaymentMaintenanceService } from "../../../packages/application/src/payment-maintenance-service.ts";
import { assertNoQuery } from "./input.ts";
import { installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType } from "./http-plugin-helpers.ts";

export interface PaymentMaintenanceHttpOptions {
  readonly authenticate: (input: ProductQueryAuthenticationInput) => Promise<ActorContext | null>;
  readonly dependencies: PaymentMaintenanceDependencies;
}
const statusFor = (code: string): number | undefined =>
  ["INVALID_PAYMENT_COMMAND", "INVALID_PARTY_INPUT", "INVALID_ID", "INVALID_HTTP_INPUT", "INVALID_REQUEST"].includes(code) ? 400
    : code === "FORBIDDEN" ? 403
    : ["PAYMENT_NOT_FOUND", "RECEIPT_NOT_FOUND"].includes(code) ? 404
    : code === "PAYMENT_RELATION_TOO_LARGE" ? 413
    : ["IDEMPOTENCY_CONFLICT", "VERSION_CONFLICT", "VERSION_STORAGE_OVERFLOW", "IMMUTABLE_PAYMENT_METHOD", "INVALID_PAYMENT_STATE", "NO_PAYMENT_CHANGE", "PAYMENT_METHOD_IN_USE", "PAYMENT_REFERENCE_UNAVAILABLE", "PAYMENT_RELATION_IN_USE"].includes(code) ? 409
    : code === "MAINTENANCE_PREPARE_NOT_READY" ? 503 : undefined;

export function createPaymentMaintenanceHttpPlugin(options: PaymentMaintenanceHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Payment maintenance requires trusted authentication");
  const service = createPaymentMaintenanceService(options.dependencies), authenticate = options.authenticate;
  return async app => {
    const { getActor } = installAuthenticatedPlugin(app, {
      authenticate, statuses: statusFor, missingContextMessage: "Missing payment actor",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Payment maintenance rejected",
      internalErrorMessage: "Payment maintenance could not be completed; recover with original request key",
    });
    for (const [prefix, kind] of [["/payment/methods", "PAYMENT_METHOD"], ["/payment/accounts", "PAYMENT_ACCOUNT"]] as const satisfies readonly (readonly [string, PaymentMaintenanceKind])[]) {
      app.post(`${prefix}/commands`, { bodyLimit: 1_048_576 }, async (request, reply) => {
        assertNoQuery(request.query);
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        return service.execute(getActor(request), kind, request.body);
      });
      app.get<{ Params: { requestKey: string } }>(`${prefix}/receipts/:requestKey`, async request => {
        assertNoQuery(request.query);
        return service.receipt(getActor(request), kind, request.params.requestKey);
      });
    }
  };
}
