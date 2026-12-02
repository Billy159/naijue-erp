import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { StoreSettingsReadDependencies } from "../../../packages/application/src/store-settings-read-ports.ts";
import { createStoreSettingsReadService } from "../../../packages/application/src/store-settings-read-service.ts";
import { invalidStoreSettingsQuery } from "../../../packages/application/src/store-settings-read-validation.ts";
import { hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export type StoreSettingsReadAuthenticationInput = HttpAuthenticationInput;
export interface StoreSettingsReadHttpOptions {
  readonly authenticate: (input: StoreSettingsReadAuthenticationInput) => Promise<ActorContext | null>;
  readonly dependencies: StoreSettingsReadDependencies;
}
const statuses: Readonly<Record<string, number>> = {
  STORE_SETTINGS_INVALID_QUERY: 400, STORE_SETTINGS_FORBIDDEN: 403, FORBIDDEN: 403, STORE_SETTINGS_READ_ABORTED: 408,
};
export function createStoreSettingsReadHttpPlugin(options: StoreSettingsReadHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Store settings HTTP requires explicit trusted authentication");
  const service = createStoreSettingsReadService(options.dependencies), authenticate = options.authenticate;
  return async app => {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate, abortSignal: true, statuses,
      authFailureMessage: "Trusted store settings authentication failed",
      missingContextMessage: "Missing trusted store settings context",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Store settings read rejected",
      internalErrorMessage: "The store settings read could not be completed",
    });
    for (const kind of ["stores", "warehouses"] as const) for (const operation of ["list", "detail"] as const) {
      app.post(`/store-settings-read/${kind}/${operation === "list" ? "" : "detail/"}query`, { bodyLimit: 8192 }, async (request, reply) => {
        if (hasUnexpectedQuery(request.query)) invalidStoreSettingsQuery();
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        const { actor, controller } = getContext(request);
        return reply.type("application/json").send(await (operation === "list" ? service.readList(actor, kind, request.body, controller.signal) : service.readDetail(actor, kind, request.body, controller.signal)));
      });
    }
  };
}
