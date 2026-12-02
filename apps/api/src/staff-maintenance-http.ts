import type { FastifyPluginAsync } from "fastify";
import type { ProductQueryAuthenticationInput } from "./product-query-http.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { StaffMaintenanceDependencies } from "../../../packages/application/src/staff-maintenance-service.ts";
import { createStaffMaintenanceService } from "../../../packages/application/src/staff-maintenance-service.ts";
import { assertNoQuery } from "./input.ts";
import { PasswordWorkRejected } from "../../../packages/authentication/src/password-work-gate.ts";
import { installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType } from "./http-plugin-helpers.ts";

export interface StaffMaintenanceHttpOptions {
  readonly authenticate: (input: ProductQueryAuthenticationInput) => Promise<ActorContext | null>;
  readonly dependencies: StaffMaintenanceDependencies;
}
const statusFor = (code: string): number | undefined =>
  ["INVALID_STAFF_COMMAND", "INVALID_ACCOUNT_COMMAND", "INVALID_ACCOUNT_PASSWORD", "INVALID_PARTY_INPUT", "INVALID_ID", "INVALID_HTTP_INPUT", "INVALID_REQUEST"].includes(code) ? 400
    : code === "FORBIDDEN" ? 403
    : ["STAFF_NOT_FOUND", "RECEIPT_NOT_FOUND"].includes(code) ? 404
    : ["VERSION_CONFLICT", "IDEMPOTENCY_CONFLICT", "VERSION_STORAGE_OVERFLOW", "NO_STAFF_CHANGE", "INVALID_STAFF_STATE", "INVALID_STAFF_ACCOUNT_STATE", "STAFF_REFERENCE_UNAVAILABLE", "LAST_AVAILABLE_ADMIN", "ACCOUNT_LOGIN_CONFLICT"].includes(code) ? 409
    : ["ACCOUNT_CREDENTIALS_NOT_READY", "MAINTENANCE_PREPARE_NOT_READY"].includes(code) ? 503 : undefined;

export function createStaffMaintenanceHttpPlugin(options: StaffMaintenanceHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Staff writes require trusted authentication");
  const authenticate = options.authenticate, service = createStaffMaintenanceService(options.dependencies);
  return async app => {
    const { getActor } = installAuthenticatedPlugin(app, {
      authenticate, statuses: statusFor, missingContextMessage: "Missing staff actor",
      beforeDomainError: (error, _request, reply) => {
        if (error instanceof PasswordWorkRejected && error.code === "PASSWORD_WORK_BUSY")
          return reply.header("Retry-After", String(error.retryAfterSeconds)).code(429).send({ error: { code: "AUTHENTICATION_BUSY", message: "Authentication capacity is temporarily unavailable" } });
        return undefined;
      },
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Staff maintenance rejected",
      internalErrorMessage: "Staff maintenance could not be completed; recover with original request key",
    });
    app.post("/staff/commands", { bodyLimit: 16384 }, async (request, reply) => {
      assertNoQuery(request.query);
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      return service.execute(getActor(request), request.body);
    });
    app.get<{ Params: { requestKey: string } }>("/staff/receipts/:requestKey", async request => {
      assertNoQuery(request.query);
      return service.receipt(getActor(request), request.params.requestKey);
    });
  };
}
