import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { StoreSettingsReadDependencies } from "../../../packages/application/src/store-settings-read-ports.ts";
import { createStoreSettingsReadService } from "../../../packages/application/src/store-settings-read-service.ts";
import { invalidStoreSettingsQuery } from "../../../packages/application/src/store-settings-read-validation.ts";
import { installAuthenticatedPlugin, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

type StoreSettingsReadAuthenticationInput = HttpAuthenticationInput;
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
    const { postJson } = installAuthenticatedPlugin(app, {
      authenticate, abortSignal: true, statuses,
      authFailureMessage: "Trusted store settings authentication failed",
      missingContextMessage: "Missing trusted store settings context",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Store settings read rejected",
      internalErrorMessage: "The store settings read could not be completed",
    });
    for (const kind of ["stores", "warehouses"] as const) for (const operation of ["list", "detail"] as const) {
      postJson(`/store-settings-read/${kind}/${operation === "list" ? "" : "detail/"}query`, (actor, body, signal) =>
        operation === "list" ? service.readList(actor, kind, body, signal) : service.readDetail(actor, kind, body, signal),
        { bodyLimit: 8192, onUnexpectedQuery: invalidStoreSettingsQuery, jsonReply: true });
    }
  };
}
