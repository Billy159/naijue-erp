import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { CatalogueSettingsReadDependencies } from "../../../packages/application/src/catalogue-settings-read-ports.ts";
import { createCatalogueSettingsReadService } from "../../../packages/application/src/catalogue-settings-read-service.ts";
import { invalidCatalogueSettingsQuery } from "../../../packages/application/src/catalogue-settings-read-validation.ts";
import { hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export type CatalogueSettingsReadAuthenticationInput = HttpAuthenticationInput;
export interface CatalogueSettingsReadHttpOptions {
  readonly authenticate: (input: CatalogueSettingsReadAuthenticationInput) => Promise<ActorContext | null>;
  readonly exactReadback?: true;
  readonly dependencies: CatalogueSettingsReadDependencies;
}
const statuses: Readonly<Record<string, number>> = {
  CATALOGUE_SETTINGS_INVALID_QUERY: 400, CATALOGUE_SETTINGS_FORBIDDEN: 403, FORBIDDEN: 403,
  CATALOGUE_SETTINGS_READ_TOO_LARGE: 413, CATALOGUE_SETTINGS_READ_ABORTED: 408,
};
export function createCatalogueSettingsReadHttpPlugin(options: CatalogueSettingsReadHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Catalogue settings read HTTP requires explicit trusted authentication");
  const authenticate = options.authenticate, service = createCatalogueSettingsReadService(options.dependencies);
  return async function catalogueSettingsReadHttp(app) {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate, abortSignal: true, statuses,
      authFailureMessage: "Trusted catalogue settings query authentication failed",
      missingContextMessage: "Missing trusted catalogue settings read context",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Catalogue settings read rejected",
      internalErrorMessage: "The catalogue settings read could not be completed",
    });
    const routes = [["/catalogue-settings-read/categories/query", service.readCategories], ["/catalogue-settings-read/colors/query", service.readColors],
      ["/catalogue-settings-read/fits/query", service.readFits]] as const;
    const byId = ["/catalogue-settings-read/by-id", service.readById] as const;
    for (const [url, read] of options.exactReadback ? [...routes, byId] : routes) {
      app.post(url, { bodyLimit: 8192 }, async (request, reply) => {
        if (hasUnexpectedQuery(request.query)) invalidCatalogueSettingsQuery();
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        const { actor, controller } = getContext(request);
        return reply.type("application/json").send(await read(actor, request.body, controller.signal));
      });
    }
  };
}
