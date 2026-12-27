import type { FastifyPluginAsync } from "fastify";
import {
  parseCatalogBootstrapQuery, type CatalogBootstrapQueryInput, type CatalogBootstrapReader,
} from "../../../packages/application/src/catalog-bootstrap-ports.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import {
  checkedActorContext, exactJson, hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType,
  replyUnsupportedMediaType, type HttpAuthenticationInput,
} from "./http-plugin-helpers.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";

interface CatalogBootstrapHttpOptions {
  readonly authenticate: (input: HttpAuthenticationInput) => Promise<ActorContext | null>;
  readonly reader: CatalogBootstrapReader;
}

const statuses: Readonly<Record<string, number>> = {
  INVALID_CATALOG_BOOTSTRAP_QUERY: 400,
  FORBIDDEN: 403,
  CATALOG_BOOTSTRAP_ABORTED: 408,
  ORDINARY_DOCUMENTS_NOT_READY: 503,
  NATIVE_RUNTIME27_NOT_READY: 503,
};

export function createCatalogBootstrapHttpPlugin(options: CatalogBootstrapHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function" || typeof options?.reader?.readBootstrap !== "function") {
    throw new TypeError("Catalog bootstrap HTTP requires explicit trusted authentication and reader");
  }
  const { authenticate, reader } = options;
  return async function catalogBootstrapHttp(app) {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate,
      mapActor: checkedActorContext,
      abortSignal: true,
      statuses,
      authFailureMessage: "Trusted catalog bootstrap authentication failed",
      missingContextMessage: "Missing trusted catalog bootstrap context",
      domainErrorMessage: (_code, status) => (status === 403 ? "Access denied" : "Catalog bootstrap query rejected"),
      internalErrorMessage: "The catalog bootstrap read could not be completed",
    });

    app.post("/catalog-bootstrap/query", { bodyLimit: 8192 }, async (request, reply) => {
      if (hasUnexpectedQuery(request.query)) {
        throw new DomainError("INVALID_CATALOG_BOOTSTRAP_QUERY", "Unexpected URL query string");
      }
      if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
      const { actor, controller } = getContext(request);
      const parsed: CatalogBootstrapQueryInput = parseCatalogBootstrapQuery(request.body);
      const result = await reader.readBootstrap(actor, parsed, controller.signal);
      return reply.type("application/json").send(exactJson({ ...result, accountId: actor.accountId }));
    });
  };
}
