import { withSchemeGenerationMetadata } from "../../../packages/application/src/dictionary-scheme-detail.ts";
import type { FastifyPluginAsync } from "fastify";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { DictionaryReadDependencies } from "../../../packages/application/src/dictionary-read-ports.ts";
import { createDictionaryReadService } from "../../../packages/application/src/dictionary-read-service.ts";
import { invalidDictionaryQuery } from "../../../packages/application/src/dictionary-read-validation.ts";
import { hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

export type DictionaryReadAuthenticationInput = HttpAuthenticationInput;
export interface DictionaryReadHttpOptions {
  readonly authenticate: (input: DictionaryReadAuthenticationInput) => Promise<ActorContext | null>;
  readonly dependencies: DictionaryReadDependencies;
}
const statuses: Readonly<Record<string, number>> = {
  INVALID_DICTIONARY_QUERY: 400, FORBIDDEN: 403, DICTIONARY_READ_TOO_LARGE: 413, DICTIONARY_READ_ABORTED: 408,
};
export function createDictionaryReadHttpPlugin(options: DictionaryReadHttpOptions): FastifyPluginAsync {
  if (typeof options?.authenticate !== "function") throw new TypeError("Dictionary read HTTP requires explicit trusted authentication");
  const authenticate = options.authenticate, service = createDictionaryReadService(options.dependencies);
  return async function dictionaryReadHttp(app) {
    const { getContext } = installAuthenticatedPlugin(app, {
      authenticate, abortSignal: true, statuses,
      authFailureMessage: "Trusted dictionary query authentication failed",
      missingContextMessage: "Missing trusted dictionary read context",
      domainErrorMessage: (_code, status) => status === 403 ? "Access denied" : "Dictionary read rejected",
      internalErrorMessage: "The dictionary read could not be completed",
    });
    for (const [url, read] of [["/dictionary-read/size-groups/query", service.readSizeGroups], ["/dictionary-read/seasons/query", service.readSeasons],
      ["/dictionary-read/barcode-schemes/query", service.readBarcodeSchemes], ["/dictionary-read/barcode-scheme/query", service.readBarcodeScheme]] as const) {
      app.post(url, { bodyLimit: 8192 }, async (request, reply) => {
        if (hasUnexpectedQuery(request.query)) invalidDictionaryQuery();
        if (!isJsonContentType(request)) return replyUnsupportedMediaType(reply);
        const { actor, controller } = getContext(request);
        const payload = await read(actor, request.body, controller.signal);
        return reply.type("application/json").send(url === "/dictionary-read/barcode-scheme/query" && request.headers["x-naijue-scheme-detail"] === "scheme-segments-v1" && payload !== null ? withSchemeGenerationMetadata(payload) : payload);
      });
    }
  };
}
