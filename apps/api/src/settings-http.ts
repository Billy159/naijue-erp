import type { FastifyPluginAsync } from "fastify";
import { withSchemeGenerationMetadata } from "../../../packages/application/src/settings-read-services.ts";
import type { ActorContext } from "../../../packages/application/src/sales-service.ts";
import type { StoreSettingsReadDependencies } from "../../../packages/application/src/settings-read-services.ts";
import { createStoreSettingsReadService } from "../../../packages/application/src/settings-read-services.ts";
import { invalidStoreSettingsQuery } from "../../../packages/application/src/settings-read-services.ts";
import type { CatalogueSettingsReadDependencies } from "../../../packages/application/src/settings-read-services.ts";
import { createCatalogueSettingsReadService } from "../../../packages/application/src/settings-read-services.ts";
import { invalidCatalogueSettingsQuery } from "../../../packages/application/src/settings-read-services.ts";
import type { DictionaryReadDependencies } from "../../../packages/application/src/settings-read-services.ts";
import { createDictionaryReadService } from "../../../packages/application/src/settings-read-services.ts";
import { invalidDictionaryQuery } from "../../../packages/application/src/settings-read-services.ts";
import type { PartyActor, PartyKind, PartyReadDependencies } from "../../../packages/application/src/settings-read-services.ts";
import { createPartyReadService } from "../../../packages/application/src/settings-read-services.ts";
import type { PartyDependencies } from "../../../packages/application/src/party-maintenance-service.ts";
import { createPartyMaintenanceService } from "../../../packages/application/src/party-maintenance-service.ts";
import { checkedPartyActor, parsePartyCommand, parsePartySearch } from "../../../packages/application/src/party-maintenance-service.ts";
import type { CatalogueMaintenanceDependencies } from "../../../packages/application/src/catalogue-maintenance-service.ts";
import { createCatalogueMaintenanceService } from "../../../packages/application/src/catalogue-maintenance-service.ts";
import type { PaymentMaintenanceDependencies, PaymentMaintenanceKind } from "../../../packages/application/src/payment-maintenance-service.ts";
import { createPaymentMaintenanceService } from "../../../packages/application/src/payment-maintenance-service.ts";
import type { StaffMaintenanceDependencies } from "../../../packages/application/src/staff-maintenance-service.ts";
import { createStaffMaintenanceService } from "../../../packages/application/src/staff-maintenance-service.ts";
import type { OrganizationMaintenanceKind, OrganizationReadUnitOfWork, OrganizationWriteDependencies } from "../../../packages/application/src/organization-maintenance-service.ts";
import { createOrganizationMaintenanceReadService, createOrganizationMaintenanceService } from "../../../packages/application/src/organization-maintenance-service.ts";
import type { SettingsAuditReader } from "../../../packages/application/src/settings-read-services.ts";
import { createSettingsAuditService } from "../../../packages/application/src/settings-read-services.ts";
import { PasswordWorkRejected } from "../../../packages/authentication/src/index.ts";
import { DomainError } from "../../../packages/domain/src/index.ts";
import { assertNoQuery } from "./http-plugin-helpers.ts";
import { hasUnexpectedQuery, installAuthenticatedPlugin, isJsonContentType, replyUnsupportedMediaType, type HttpAuthenticationInput } from "./http-plugin-helpers.ts";

type Auth = (input: HttpAuthenticationInput) => Promise<ActorContext | null>;
type PartyAuth = (input: HttpAuthenticationInput) => Promise<PartyActor | null>;
const reqAuth = (fn: unknown, msg: string) => { if (typeof fn !== "function") throw new TypeError(msg); };
const cmdStatus = (bad: string[], notFound: string[], conflict: string[], unavail: string[] = [], extra: Record<string, number> = {}) => (code: string) =>
  bad.includes(code) ? 400 : code === "FORBIDDEN" ? 403 : notFound.includes(code) ? 404 : conflict.includes(code) ? 409 : unavail.includes(code) ? 503 : extra[code];

function postPlugin(authenticate: Auth, statuses: Record<string, number>, onBadQuery: () => never, routes: readonly (readonly [string, (actor: ActorContext, body: unknown, signal: AbortSignal, req: { headers: Record<string, unknown> }) => Promise<unknown>])[], label: string): FastifyPluginAsync {
  reqAuth(authenticate, `${label} requires trusted authentication`);
  return async app => {
    const { getContext } = installAuthenticatedPlugin(app, { authenticate, abortSignal: true, statuses, authFailureMessage: `${label} authentication failed`, missingContextMessage: `Missing ${label} context`, domainErrorMessage: (_c, s) => s === 403 ? "Access denied" : `${label} rejected`, internalErrorMessage: `${label} could not be completed` });
    for (const [url, read] of routes) app.post(url, { bodyLimit: 8192 }, async (req, rep) => {
      if (hasUnexpectedQuery(req.query)) onBadQuery();
      if (!isJsonContentType(req)) return replyUnsupportedMediaType(rep);
      const { actor, controller } = getContext(req);
      return rep.type("application/json").send(await read(actor, req.body, controller.signal, req as unknown as { headers: Record<string, unknown> }));
    });
  };
}

function cmdPlugin<K extends string>(authenticate: Auth, statuses: (code: string) => number | undefined, prefixes: readonly (readonly [string, K, number])[], exec: (actor: ActorContext, kind: K, body: unknown) => Promise<unknown>, receipt: (actor: ActorContext, kind: K, key: string) => Promise<unknown>, label: string, beforeDomainError?: Parameters<typeof installAuthenticatedPlugin>[1]["beforeDomainError"]): FastifyPluginAsync {
  reqAuth(authenticate, `${label} requires trusted authentication`);
  return async app => {
    const { getActor } = installAuthenticatedPlugin(app, { authenticate, statuses, missingContextMessage: `Missing ${label} actor`, ...(beforeDomainError ? { beforeDomainError } : {}), domainErrorMessage: (_c, s) => s === 403 ? "Access denied" : `${label} rejected`, internalErrorMessage: `${label} could not be completed; recover with original request key` });
    for (const [prefix, kind, bodyLimit] of prefixes) {
      app.post(`${prefix}/commands`, { bodyLimit }, async (req, rep) => { assertNoQuery(req.query); if (!isJsonContentType(req)) return replyUnsupportedMediaType(rep); return exec(getActor(req), kind, req.body); });
      app.get<{ Params: { requestKey: string } }>(`${prefix}/receipts/:requestKey`, async req => { assertNoQuery(req.query); return receipt(getActor(req), kind, req.params.requestKey); });
    }
  };
}

export function createStoreSettingsReadHttpPlugin(o: { readonly authenticate: Auth; readonly dependencies: StoreSettingsReadDependencies }): FastifyPluginAsync {
  const s = createStoreSettingsReadService(o.dependencies);
  return postPlugin(o.authenticate, { STORE_SETTINGS_INVALID_QUERY: 400, STORE_SETTINGS_FORBIDDEN: 403, FORBIDDEN: 403, STORE_SETTINGS_READ_ABORTED: 408 }, invalidStoreSettingsQuery, [
    ["/store-settings-read/stores/query", (a, b, sig) => s.readList(a, "stores", b, sig)], ["/store-settings-read/stores/detail/query", (a, b, sig) => s.readDetail(a, "stores", b, sig)],
    ["/store-settings-read/warehouses/query", (a, b, sig) => s.readList(a, "warehouses", b, sig)], ["/store-settings-read/warehouses/detail/query", (a, b, sig) => s.readDetail(a, "warehouses", b, sig)],
  ], "Store settings read");
}

export function createCatalogueSettingsReadHttpPlugin(o: { readonly authenticate: Auth; readonly exactReadback?: true; readonly dependencies: CatalogueSettingsReadDependencies }): FastifyPluginAsync {
  const s = createCatalogueSettingsReadService(o.dependencies);
  const routes: [string, (a: ActorContext, b: unknown, sig: AbortSignal) => Promise<unknown>][] = [["/catalogue-settings-read/categories/query", s.readCategories], ["/catalogue-settings-read/colors/query", s.readColors], ["/catalogue-settings-read/fits/query", s.readFits]];
  if (o.exactReadback) routes.push(["/catalogue-settings-read/by-id", s.readById]);
  return postPlugin(o.authenticate, { CATALOGUE_SETTINGS_INVALID_QUERY: 400, CATALOGUE_SETTINGS_FORBIDDEN: 403, FORBIDDEN: 403, CATALOGUE_SETTINGS_READ_TOO_LARGE: 413, CATALOGUE_SETTINGS_READ_ABORTED: 408 }, invalidCatalogueSettingsQuery, routes, "Catalogue settings read");
}

export function createDictionaryReadHttpPlugin(o: { readonly authenticate: Auth; readonly dependencies: DictionaryReadDependencies }): FastifyPluginAsync {
  const s = createDictionaryReadService(o.dependencies);
  return postPlugin(o.authenticate, { INVALID_DICTIONARY_QUERY: 400, FORBIDDEN: 403, DICTIONARY_READ_TOO_LARGE: 413, DICTIONARY_READ_ABORTED: 408 }, invalidDictionaryQuery, [
    ["/dictionary-read/size-groups/query", s.readSizeGroups], ["/dictionary-read/seasons/query", s.readSeasons], ["/dictionary-read/barcode-schemes/query", s.readBarcodeSchemes],
    ["/dictionary-read/barcode-scheme/query", async (a, b, sig, req) => { const p = await s.readBarcodeScheme(a, b, sig); return req.headers["x-naijue-scheme-detail"] === "scheme-segments-v1" && p !== null ? withSchemeGenerationMetadata(p) : p; }],
  ], "Dictionary read");
}

export function createSettingsAuditHttpPlugin(o: { readonly authenticate: Auth; readonly reader: SettingsAuditReader }): FastifyPluginAsync {
  const s = createSettingsAuditService(o.reader);
  return postPlugin(o.authenticate, { INVALID_SETTINGS_AUDIT_QUERY: 400, FORBIDDEN: 403, SETTINGS_AUDIT_ABORTED: 408 }, () => { throw new DomainError("INVALID_SETTINGS_AUDIT_QUERY", "Query string is not supported"); }, [["/settings/audit/query", s.query]], "Settings audit");
}

export function createPartyReadHttpPlugin(o: { readonly authenticate: PartyAuth; readonly dependencies: PartyReadDependencies; readonly kinds?: readonly PartyKind[] }): FastifyPluginAsync {
  reqAuth(o?.authenticate, "Explicit party read authentication required");
  const s = createPartyReadService(o.dependencies);
  return async app => {
    const { getContext } = installAuthenticatedPlugin(app, { authenticate: o.authenticate, mapActor: checkedPartyActor, abortSignal: true, jsonTransportErrors: false, statuses: { INVALID_PARTY_INPUT: 400, INVALID_ID: 400, INVALID_HTTP_INPUT: 400, FORBIDDEN: 403, PARTY_NOT_FOUND: 404, PARTY_READ_TOO_LARGE: 422, PARTY_READ_ABORTED: 408 }, authFailureMessage: "Party read authentication failed", missingContextMessage: "Missing trusted party read context", domainErrorMessage: (_c, st) => st === 403 ? "Access denied" : "Party read rejected", internalErrorMessage: "The party read could not be completed" });
    for (const [p, k] of [["customers", "CUSTOMER"], ["suppliers", "SUPPLIER"]] as const) {
      if (o.kinds !== undefined && !o.kinds.includes(k)) continue;
      app.get(`/${p}`, async req => { const { actor, controller } = getContext(req); return s.search(actor, k, parsePartySearch(req.query, false, true), false, controller.signal); });
      app.get(`/${p}/candidates`, async req => { const { actor, controller } = getContext(req), { enabled: _e, ...q } = parsePartySearch(req.query, true, true); return s.search(actor, k, q, true, controller.signal); });
      app.get<{ Params: { id: string } }>(`/${p}/:id`, async req => { assertNoQuery(req.query); const { actor, controller } = getContext(req); return s.detail(actor, k, req.params.id, controller.signal); });
    }
  };
}

export function createPartyMaintenanceHttpPlugin(o: { readonly authenticate: PartyAuth; readonly dependencies: PartyDependencies; readonly includeReadRoutes?: boolean }): FastifyPluginAsync {
  reqAuth(o?.authenticate, "Party HTTP requires explicit trusted authentication");
  const inc = o.includeReadRoutes ?? true, s = createPartyMaintenanceService(o.dependencies);
  return async app => {
    const { getActor } = installAuthenticatedPlugin(app, { authenticate: o.authenticate, mapActor: checkedPartyActor, statuses: { INVALID_PARTY_INPUT: 400, INVALID_ID: 400, INVALID_VERSION: 400, INVALID_HTTP_INPUT: 400, FORBIDDEN: 403, PARTY_NOT_FOUND: 404, RECEIPT_NOT_FOUND: 404, VERSION_CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409, PARTY_CODE_CONFLICT: 409, PARTY_CODE_EXHAUSTED: 409, CUSTOMER_DEFAULT_IN_USE: 409, INVALID_PARTY_STATE: 409, NO_PARTY_CHANGE: 409, VERSION_STORAGE_OVERFLOW: 409, PARTY_READ_TOO_LARGE: 422 }, authFailureMessage: "Party authentication failed", missingContextMessage: "Missing trusted party actor", domainErrorMessage: (_c, st) => st === 403 ? "Access denied" : "Party request rejected", internalErrorMessage: "The request could not be completed" });
    for (const [p, k] of [["customers", "CUSTOMER"], ["suppliers", "SUPPLIER"]] as const satisfies readonly (readonly [string, PartyKind])[]) {
      app.post(`/${p}/commands`, { bodyLimit: 8192 }, async (req, rep) => { assertNoQuery(req.query); if (!isJsonContentType(req)) return replyUnsupportedMediaType(rep); return s.execute(parsePartyCommand(req.body, getActor(req), k)); });
      if (inc) {
        app.get(`/${p}`, async req => s.search(getActor(req), k, parsePartySearch(req.query, false, true)));
        app.get(`/${p}/candidates`, async req => { const { enabled: _e, ...q } = parsePartySearch(req.query, true, true); return s.search(getActor(req), k, q, true); });
        app.get<{ Params: { id: string } }>(`/${p}/:id`, async req => { assertNoQuery(req.query); return s.detail(getActor(req), k, req.params.id); });
      }
      app.get<{ Params: { requestKey: string } }>(`/${p}/receipts/:requestKey`, async req => { assertNoQuery(req.query); return s.receipt(getActor(req), k, req.params.requestKey); });
    }
  };
}

export function createOrganizationMaintenanceHttpPlugin(o: { readonly authenticate: Auth; readonly dependencies: OrganizationWriteDependencies }): FastifyPluginAsync {
  const s = createOrganizationMaintenanceService(o.dependencies);
  return cmdPlugin(o.authenticate, cmdStatus(["INVALID_ORGANIZATION_COMMAND", "INVALID_PARTY_INPUT", "INVALID_ID", "INVALID_HTTP_INPUT", "INVALID_REQUEST"], ["ORGANIZATION_NOT_FOUND", "RECEIPT_NOT_FOUND"], ["VERSION_CONFLICT", "IDEMPOTENCY_CONFLICT", "INVALID_ORGANIZATION_STATE", "NO_ORGANIZATION_CHANGE", "VERSION_STORAGE_OVERFLOW", "ORGANIZATION_REFERENCE_UNAVAILABLE", "WAREHOUSE_DEFAULT_IN_USE", "LAST_AVAILABLE_ADMIN", "CANNOT_DISABLE_CURRENT_HALL"], ["MAINTENANCE_PREPARE_NOT_READY"]), [["/organization/halls", "HALL", 8192], ["/organization/warehouses", "WAREHOUSE", 8192]], (a, k, b) => s.execute(a, k, b), (a, k, key) => s.receipt(a, k, key), "Hall/warehouse maintenance");
}

export function createOrganizationMaintenanceReadHttpPlugin(o: { readonly authenticate: Auth; readonly unitOfWork: OrganizationReadUnitOfWork; readonly kinds?: readonly OrganizationMaintenanceKind[] }): FastifyPluginAsync {
  reqAuth(o?.authenticate, "Settings reads require current authentication");
  const s = createOrganizationMaintenanceReadService(o.unitOfWork);
  const families: readonly (readonly [string, OrganizationMaintenanceKind])[] = [["/organization/halls", "HALL"], ["/organization/warehouses", "WAREHOUSE"], ["/staff", "STAFF"], ["/accounts", "ACCOUNT"], ["/payment/methods", "PAYMENT_METHOD"], ["/payment/accounts", "PAYMENT_ACCOUNT"]];
  const selected = families.filter(([, k]) => o.kinds === undefined || o.kinds.includes(k));
  return async app => {
    const { getActor } = installAuthenticatedPlugin(app, { authenticate: o.authenticate, statuses: { INVALID_ORGANIZATION_QUERY: 400, INVALID_HTTP_INPUT: 400, INVALID_ID: 400, FORBIDDEN: 403, STAFF_LOGIN_FILTER_NOT_READY: 503 }, authFailureMessage: "Trusted settings authentication failed", missingContextMessage: "Missing current settings actor", domainErrorMessage: (_c, st) => st === 403 ? "Access denied" : "Settings read rejected", internalErrorMessage: "Settings could not be read" });
    for (const [path, k] of selected) for (const op of ["list", "detail"] as const) app.post(`${path}/${op === "detail" ? "detail/" : ""}query`, { bodyLimit: 8192 }, async (req, rep) => { assertNoQuery(req.query); if (!isJsonContentType(req)) return replyUnsupportedMediaType(rep); return op === "list" ? s.list(getActor(req), k, req.body) : s.detail(getActor(req), k, req.body); });
  };
}

export function createCatalogueMaintenanceHttpPlugin(o: { readonly authenticate: Auth; readonly dependencies: CatalogueMaintenanceDependencies; readonly categoryOnly?: true }): FastifyPluginAsync {
  const s = createCatalogueMaintenanceService(o.dependencies);
  const routes = o.categoryOnly ? [["/catalogue/categories", "CATEGORY", 1_048_576]] as const : [["/catalogue/categories", "CATEGORY", 1_048_576], ["/catalogue/colors", "COLOR", 8192], ["/catalogue/fits", "FIT", 8192]] as const;
  return cmdPlugin(o.authenticate, cmdStatus(["INVALID_CATALOGUE_COMMAND", "INVALID_PARTY_INPUT", "INVALID_ID", "INVALID_HTTP_INPUT", "INVALID_REQUEST"], ["CATALOGUE_NOT_FOUND", "RECEIPT_NOT_FOUND"], ["VERSION_CONFLICT", "IDEMPOTENCY_CONFLICT", "CATALOGUE_DELETED", "VERSION_STORAGE_OVERFLOW", "INVALID_CATALOGUE_STATE", "NO_CATALOGUE_CHANGE", "CATEGORY_CYCLE", "CATEGORY_DEPTH", "CATALOGUE_NAME_CONFLICT", "CATALOGUE_IN_USE", "CATEGORY_ORDER_CONFLICT", "CATEGORY_UNDO_CONFLICT"], ["CATALOGUE_ORDER_NOT_READY"]), routes, (a, k, b) => s.execute(a, k, b), (a, k, key) => s.receipt(a, k, key), "Catalogue maintenance");
}

export function createPaymentMaintenanceHttpPlugin(o: { readonly authenticate: Auth; readonly dependencies: PaymentMaintenanceDependencies }): FastifyPluginAsync {
  const s = createPaymentMaintenanceService(o.dependencies);
  return cmdPlugin<PaymentMaintenanceKind>(o.authenticate, cmdStatus(["INVALID_PAYMENT_COMMAND", "INVALID_PARTY_INPUT", "INVALID_ID", "INVALID_HTTP_INPUT", "INVALID_REQUEST"], ["PAYMENT_NOT_FOUND", "RECEIPT_NOT_FOUND"], ["IDEMPOTENCY_CONFLICT", "VERSION_CONFLICT", "VERSION_STORAGE_OVERFLOW", "IMMUTABLE_PAYMENT_METHOD", "INVALID_PAYMENT_STATE", "NO_PAYMENT_CHANGE", "PAYMENT_METHOD_IN_USE", "PAYMENT_REFERENCE_UNAVAILABLE", "PAYMENT_RELATION_IN_USE"], ["MAINTENANCE_PREPARE_NOT_READY"], { PAYMENT_RELATION_TOO_LARGE: 413 }), [["/payment/methods", "PAYMENT_METHOD", 1_048_576], ["/payment/accounts", "PAYMENT_ACCOUNT", 1_048_576]], (a, k, b) => s.execute(a, k, b), (a, k, key) => s.receipt(a, k, key), "Payment maintenance");
}

export function createStaffMaintenanceHttpPlugin(o: { readonly authenticate: Auth; readonly dependencies: StaffMaintenanceDependencies }): FastifyPluginAsync {
  const s = createStaffMaintenanceService(o.dependencies);
  return cmdPlugin(o.authenticate, cmdStatus(["INVALID_STAFF_COMMAND", "INVALID_ACCOUNT_COMMAND", "INVALID_ACCOUNT_PASSWORD", "INVALID_PARTY_INPUT", "INVALID_ID", "INVALID_HTTP_INPUT", "INVALID_REQUEST"], ["STAFF_NOT_FOUND", "RECEIPT_NOT_FOUND"], ["VERSION_CONFLICT", "IDEMPOTENCY_CONFLICT", "VERSION_STORAGE_OVERFLOW", "NO_STAFF_CHANGE", "INVALID_STAFF_STATE", "INVALID_STAFF_ACCOUNT_STATE", "STAFF_REFERENCE_UNAVAILABLE", "LAST_AVAILABLE_ADMIN", "ACCOUNT_LOGIN_CONFLICT"], ["ACCOUNT_CREDENTIALS_NOT_READY", "MAINTENANCE_PREPARE_NOT_READY"]), [["/staff", "STAFF", 16384]], (a, _k, b) => s.execute(a, b), (a, _k, key) => s.receipt(a, key), "Staff maintenance", (err, _req, rep) => err instanceof PasswordWorkRejected && err.code === "PASSWORD_WORK_BUSY" ? rep.header("Retry-After", String(err.retryAfterSeconds)).code(429).send({ error: { code: "AUTHENTICATION_BUSY", message: "Authentication capacity is temporarily unavailable" } }) : undefined);
}
