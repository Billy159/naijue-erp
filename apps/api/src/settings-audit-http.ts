import type { FastifyPluginAsync } from "fastify";
import type { ProductQueryAuthenticationInput } from "./product-query-http.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { SettingsAuditReader } from "../../../packages/application/src/settings-audit-ports.ts";
import { createSettingsAuditService } from "../../../packages/application/src/settings-audit-service.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import { hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType } from "./http-plugin-helpers.ts";

export interface SettingsAuditHttpOptions {
  readonly authenticate: (input: ProductQueryAuthenticationInput) => Promise<ActorContext | null>;
  readonly reader: SettingsAuditReader;
}
const statuses: Readonly<Record<string, number>> = { INVALID_SETTINGS_AUDIT_QUERY: 400, FORBIDDEN: 403, SETTINGS_AUDIT_ABORTED: 408 };
export function createSettingsAuditHttpPlugin(options: SettingsAuditHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Settings audit require trusted authentication");
  const authenticate = options.authenticate, service = createSettingsAuditService(options.reader);
  return async app => {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate, abortSignal: true, statuses,
      authFailureMessage: "Trusted settings audit authentication failed",
      missingContextMessage: "Missing trusted settings audit context",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Settings audit read rejected",
      internalErrorMessage: "The settings audit read could not be completed",
    });
    app.post("/settings/audit/query", { bodyLimit: 8192 }, async (request, reply) => {
      if (hasUnexpectedQuery(request.query)) throw new DomainError("INVALID_SETTINGS_AUDIT_QUERY", "Query string is not supported");
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const { actor, controller } = getContext(request);
      return reply.type("application/json").send(await service.query(actor, request.body, controller.signal));
    });
  };
}
