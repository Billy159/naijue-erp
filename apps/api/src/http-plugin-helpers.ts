import type { IncomingHttpHeaders } from "node:http";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { PartyKind } from "../../../packages/application/src/party-maintenance-ports.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import { isStaffRole, type StaffRole } from "../../../packages/domain/src/roles.ts";
import { entityId, type EntityId } from "../../../packages/domain/src/values.ts";
import { observeRequestStage } from "./request-diagnostics.ts";

export function exactJson(value: unknown): string {
  const encoded = JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? item.toString() : item);
  if (typeof encoded !== "string") throw new TypeError("Response must be JSON serializable");
  return encoded;
}

export function checkedActorContext(value: ActorContext): ActorContext {
  try {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, "hallId")) throw new Error("Invalid actor");
    return Object.freeze({ accountId: entityId("account", value.accountId), hallId: value.hallId === null ? null : entityId("hall", value.hallId) });
  } catch {
    throw new Error("Invalid trusted authentication result");
  }
}

export function checkedRoleActor<TRole extends StaffRole = StaffRole>(value: {
  readonly accountId: string;
  readonly hallId: string | null;
  readonly role: TRole;
}): { readonly accountId: EntityId<"account">; readonly hallId: EntityId<"hall"> | null; readonly role: TRole } {
  try {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, "accountId") || !Object.hasOwn(value, "hallId") || !Object.hasOwn(value, "role") || !isStaffRole(value.role)) {
      throw new Error("Invalid actor");
    }
    return Object.freeze({
      accountId: entityId("account", value.accountId),
      hallId: value.hallId === null ? null : entityId("hall", value.hallId),
      role: value.role,
    });
  } catch {
    throw new Error("Invalid trusted authentication result");
  }
}

export function partyPricingWire(value: unknown, kind: PartyKind, version: unknown): unknown {
  if (kind !== "CUSTOMER" || version === "customer-pricing-v1" || !value || typeof value !== "object" || Array.isArray(value)) return value;
  const stripRecord = (item: unknown): unknown => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const { priceTier: _pt, creditLimit: _cl, ...legacy } = item as Record<string, unknown>;
    return legacy;
  };
  const row = value as Record<string, unknown>;
  if ("items" in row && Array.isArray(row.items)) return { ...row, items: row.items.map(stripRecord) };
  return stripRecord(row);
}

export const SESSION_REQUEST_RAW = Symbol.for("naijue.httpRequestRaw");

export function attachSessionRequestRaw<T extends object>(target: T, raw: object | undefined): T {
  if (raw && typeof raw === "object") {
    Object.defineProperty(target, SESSION_REQUEST_RAW, { value: raw, enumerable: false, configurable: false, writable: false });
  }
  return target;
}

export interface HttpAuthenticationInput {
  readonly headers: Readonly<IncomingHttpHeaders>;
  readonly ip: string;
  readonly method: string;
  readonly url: string;
}

export interface HttpRequestContext<TActor> {
  actor: TActor | null;
  readonly controller: AbortController;
  readonly cleanup: () => void;
  extraCleanup?: () => Promise<void> | void;
}

const REQUEST_CTX = Symbol("naijue.httpRequestContext");
type RequestWithCtx<TActor> = FastifyRequest & { [REQUEST_CTX]?: HttpRequestContext<TActor> };

export interface AuthenticatedPluginConfig<TActor> {
  readonly authenticate: (input: HttpAuthenticationInput) => Promise<TActor | null>;
  readonly mapActor?: (actor: TActor) => TActor;
  readonly authFailureMessage?: string;
  readonly missingContextMessage?: string;
  readonly pragmaNoCache?: boolean;
  readonly abortSignal?: boolean;
  readonly statuses: Readonly<Record<string, number>> | ((code: string) => number | undefined);
  readonly domainErrorMessage?: (code: string, status: number, error: DomainError) => string;
  readonly domainErrorExtra?: (error: DomainError) => Record<string, unknown> | undefined;
  readonly beforeDomainError?: (error: unknown, request: FastifyRequest, reply: FastifyReply) => unknown;
  readonly internalErrorMessage: string;
  readonly jsonTransportErrors?: boolean;
  readonly exactSerialize?: (value: unknown) => string;
}

export function isJsonContentType(request: FastifyRequest): boolean {
  return request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

export function replyUnsupportedMediaType(reply: FastifyReply) {
  return reply.code(415).send({ error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "Use application/json" } });
}

export function hasUnexpectedQuery(query: unknown): boolean {
  return !query || typeof query !== "object" || Array.isArray(query) || Object.keys(query).length > 0;
}

export function sendTransportError(error: unknown, reply: FastifyReply, internalMessage: string, includeJsonErrors = true) {
  if (includeJsonErrors) {
    const code = (error as { code?: string })?.code;
    if (code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      observeRequestStage("VALIDATION", { code: "BODY_TOO_LARGE" });
      return reply.code(413).send({ error: { code: "BODY_TOO_LARGE", message: "Request body is too large" } });
    }
    if (code === "FST_ERR_CTP_INVALID_JSON_BODY" || code === "FST_ERR_CTP_EMPTY_JSON_BODY") {
      observeRequestStage("VALIDATION", { code: "INVALID_JSON" });
      return reply.code(400).send({ error: { code: "INVALID_JSON", message: "A valid JSON body is required" } });
    }
    if (code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") {
      observeRequestStage("VALIDATION", { code: "UNSUPPORTED_MEDIA_TYPE" });
      return replyUnsupportedMediaType(reply);
    }
  }
  observeRequestStage("HANDLER", { code: "INTERNAL_ERROR" });
  return reply.code(500).send({ error: { code: "INTERNAL_ERROR", message: internalMessage } });
}

export function installAuthenticatedPlugin<TActor>(app: FastifyInstance, config: AuthenticatedPluginConfig<TActor>) {
  const {
    authenticate,
    mapActor,
    authFailureMessage,
    missingContextMessage = "Missing trusted request context",
    pragmaNoCache = true,
    abortSignal = false,
    statuses,
    domainErrorMessage,
    domainErrorExtra,
    beforeDomainError,
    internalErrorMessage,
    jsonTransportErrors = true,
    exactSerialize,
  } = config;

  app.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (pragmaNoCache) reply.header("Pragma", "no-cache");
    const controller = new AbortController();
    let cleanup = () => {};
    if (abortSignal) {
      const aborted = () => controller.abort();
      const closed = () => { if (!reply.raw.writableFinished) controller.abort(); };
      request.raw.once("aborted", aborted);
      reply.raw.once("close", closed);
      cleanup = () => { request.raw.off("aborted", aborted); reply.raw.off("close", closed); };
    }
    const ctx: HttpRequestContext<TActor> = { actor: null, controller, cleanup };
    (request as RequestWithCtx<TActor>)[REQUEST_CTX] = ctx;
    const authInput = attachSessionRequestRaw(
      { headers: Object.freeze({ ...request.headers }), ip: request.ip, method: request.method, url: request.url },
      request.raw,
    );
    let actor: TActor | null;
    if (authFailureMessage) {
      try {
        actor = await authenticate(authInput);
      } catch (error) {
        if (error instanceof DomainError && error.code === "PASSWORD_CHANGE_REQUIRED") throw error;
        throw new Error(authFailureMessage);
      }
    } else {
      actor = await authenticate(authInput);
    }
    if (actor === null) {
      observeRequestStage("AUTHENTICATION", { code: "UNAUTHENTICATED" });
      const payload = { error: { code: "UNAUTHENTICATED", message: "Authentication required" } };
      return exactSerialize ? reply.code(401).type("application/json").send(exactSerialize(payload)) : reply.code(401).send(payload);
    }
    ctx.actor = mapActor ? mapActor(actor) : actor;
  });

  app.addHook("onResponse", async request => {
    const req = request as RequestWithCtx<TActor>;
    const ctx = req[REQUEST_CTX];
    try { await ctx?.extraCleanup?.(); } finally { ctx?.cleanup(); delete req[REQUEST_CTX]; }
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof DomainError && error.code === "PASSWORD_CHANGE_REQUIRED") return reply.code(403).send({error: {code: error.code, message: error.message}});
    if (beforeDomainError) {
      const handled = beforeDomainError(error, request, reply);
      if (handled !== undefined) return handled;
    }
    if (error instanceof DomainError) {
      const status = typeof statuses === "function"
        ? statuses(error.code)
        : (Object.hasOwn(statuses, error.code) ? statuses[error.code] : undefined);
      if (status !== undefined) {
        observeRequestStage("HANDLER", { code: error.code });
        const message = domainErrorMessage ? domainErrorMessage(error.code, status, error) : (status === 403 ? "Access denied" : "Request rejected");
        const extra = domainErrorExtra?.(error);
        const payload = { error: { code: error.code, message, ...(extra ?? {}) } };
        return exactSerialize ? reply.code(status).type("application/json").send(exactSerialize(payload)) : reply.code(status).send(payload);
      }
    }
    return sendTransportError(error, reply, internalErrorMessage, jsonTransportErrors);
  });

  const getContext = (request: FastifyRequest): HttpRequestContext<TActor> & { readonly actor: TActor } => {
    const ctx = (request as RequestWithCtx<TActor>)[REQUEST_CTX];
    if (!ctx?.actor) throw new Error(missingContextMessage);
    return ctx as HttpRequestContext<TActor> & { readonly actor: TActor };
  };
  return { getContext, getActor: (request: FastifyRequest): TActor => getContext(request).actor };
}
