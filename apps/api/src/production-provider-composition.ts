import { randomUUID } from "node:crypto";
import path from "node:path";
import type { BoundedPostgresConfig, PostgresPoolDriverFactory } from "../../../adapters/postgres/src/pg-core.ts";
import { createSalesActionAuthorization } from "../../../packages/application/src/sales-domain-rules.ts";
import { ordinarySalesRules } from "../../../packages/application/src/native-sales-preparation.ts";
import { ordinaryTransferReferences } from "../../../packages/application/src/transfer-service.ts";
import { createSourceConfirmedTransferAuthorization } from "../../../packages/application/src/transfer-service.ts";
import { createSourceConfirmedCurrentFormAuthorization } from "../../../packages/application/src/current-form-ports.ts";
import type { CredentialRequestTag } from "../../../packages/application/src/shared-primitives.ts";
import { createSourceAuthenticationPolicy } from "../../../packages/authentication/src/index.ts";
import { createPasswordWorkGate } from "../../../packages/authentication/src/index.ts";
import { entityId } from "../../../packages/domain/src/index.ts";
import { createLoginAdmission, type LoginRateBudget } from "./runtime-ops.ts";
import type { InventoryOutputSpoolOptions } from "./inventory-http.ts";
import type { CapacityAdmission } from "./runtime-ops.ts";
import { createPostgresRuntime35ApplicationApi, type PostgresApplicationApi, type PostgresApplicationApiOptions } from "./create-app.ts";

export const PRODUCTION_PUBLIC_ORIGIN = "https://1n5635n614.goho.co";
export interface MaintenanceSelection { readonly organizationMaintenance?: true; readonly catalogueMaintenance?: true; readonly paymentMaintenance?: true; readonly partyMaintenance?: true; readonly productMaintenance?: true; readonly staffMaintenance?: true }
export interface ProductionRuntimeConfiguration {
  readonly schemaVersion: 1; readonly inventoryOutputSpool?: InventoryOutputSpoolOptions; readonly profile: "source-confirmed-native-v1";
  readonly documentCommands: "DISABLED" | "NATIVE_RUNTIME"; readonly publicOrigin: string;
  readonly http: { readonly host: "127.0.0.1" | "0.0.0.0"; readonly port: number; readonly acceptedHosts: readonly string[] };
  readonly assets: { readonly root: string; readonly entry: string }; readonly build: { readonly sourceCommit: string; readonly buildId: string };
  readonly postgres: BoundedPostgresConfig;
  readonly authentication: { readonly sessionTtlSeconds: number; readonly policy: "source-confirmed-v1"; readonly passwordWork: { readonly maxConcurrent: number; readonly maxAnonymous: number; readonly retryAfterSeconds: number }; readonly loginAdmission: { readonly global: LoginRateBudget; readonly source: LoginRateBudget; readonly sourceAccount: LoginRateBudget; readonly entryTtlMillis: number; readonly maxEntries: number; readonly maxRetryAfterSeconds: number } };
}
export interface ProductionRuntime35Configuration extends Omit<ProductionRuntimeConfiguration, "profile" | "documentCommands">, MaintenanceSelection {
  readonly profile: "source-confirmed-native-exact35-v1"; readonly documentCommands: "NATIVE_RUNTIME";
  readonly productMedia: { readonly root: string; readonly rootKey: string }; readonly staffCredentialRequestKeyFile?: string;
}

function bag(v: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype || Object.keys(v).length !== keys.length || keys.some(k => !Object.hasOwn(v, k))) throw new TypeError("Incomplete or unknown production configuration fields");
  return v as Record<string, unknown>;
}
const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(v);
const int = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;

export function parseProductionRuntimeConfiguration(input: unknown, privateStage = false): ProductionRuntimeConfiguration {
  const c = bag(input, ["schemaVersion", "profile", "documentCommands", "publicOrigin", "http", "assets", "build", "postgres", "authentication", ...(input !== null && typeof input === "object" && Object.hasOwn(input, "inventoryOutputSpool") ? ["inventoryOutputSpool"] : [])]);
  const http = bag(c.http, ["host", "port", "acceptedHosts"]), assets = bag(c.assets, ["root", "entry"]), build = bag(c.build, ["sourceCommit", "buildId"]);
  const auth = bag(c.authentication, ["sessionTtlSeconds", "policy", "passwordWork", "loginAdmission"]);
  bag(auth.passwordWork, ["maxConcurrent", "maxAnonymous", "retryAfterSeconds"]);
  const adm = bag(auth.loginAdmission, ["global", "source", "sourceAccount", "entryTtlMillis", "maxEntries", "maxRetryAfterSeconds"]);
  for (const n of ["global", "source", "sourceAccount"] as const) bag(adm[n], ["burst", "tokens", "intervalMillis"]);
  const authentication = auth as unknown as ProductionRuntimeConfiguration["authentication"];
  createPasswordWorkGate(authentication.passwordWork); createLoginAdmission({ ...authentication.loginAdmission, now: () => performance.now() });
  const pg = bag(c.postgres, ["target", "max", "maxPendingAcquisitions", "connectionTimeoutMillis", "acquisitionTimeoutMillis", "queryTimeoutMillis", "statementTimeoutMillis", "lockTimeoutMillis", "idleInTransactionTimeoutMillis", "idlePoolTimeoutMillis", "disposeGraceMillis", "disposeTimeoutMillis"]);
  const target = bag(pg.target, ["host", "port", "database", "user", "password", "ssl"]);
  if (target.ssl !== false) {
    const ssl = bag(target.ssl, target.ssl && typeof target.ssl === "object" && Object.hasOwn(target.ssl, "ca") ? ["rejectUnauthorized", "ca"] : ["rejectUnauthorized"]);
    if (ssl.rejectUnauthorized !== true || ("ca" in ssl && !text(ssl.ca))) throw new TypeError("Explicit verified database TLS configuration required");
  }
  let originUrl: URL; try { originUrl = new URL(typeof c.publicOrigin === "string" ? c.publicOrigin : ""); } catch { throw new TypeError("Invalid explicit production host or authentication configuration"); }
  if (c.schemaVersion !== 1 || c.profile !== "source-confirmed-native-v1" || originUrl.protocol !== "https:" || originUrl.origin !== c.publicOrigin || originUrl.username || originUrl.password || (c.documentCommands !== "DISABLED" && c.documentCommands !== "NATIVE_RUNTIME") || (http.host !== "0.0.0.0" && http.host !== "127.0.0.1") || !int(http.port, 1024, 65535) || !Array.isArray(http.acceptedHosts) || http.acceptedHosts.length < 1 || http.acceptedHosts.length > 8 || !http.acceptedHosts.every((v: unknown) => typeof v === "string" && /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::[1-9]\d{0,4})?$/.test(v)) || new Set(http.acceptedHosts).size !== http.acceptedHosts.length || !text(assets.root) || !text(assets.entry) || typeof build.sourceCommit !== "string" || !/^[0-9a-f]{40}$/.test(build.sourceCommit) || !text(build.buildId) || build.buildId.length > 100 || !int(auth.sessionTtlSeconds, 1, 2147483647) || auth.policy !== "source-confirmed-v1" || (privateStage && target.ssl !== false))
    throw new TypeError("Invalid explicit production host or authentication configuration");
  if (Object.hasOwn(c, "inventoryOutputSpool")) {
    const s = bag(c.inventoryOutputSpool, ["directory", "maxBytes", "maxConcurrent", "maxDurationMs"]);
    if (s.directory !== "/private/inventory-exports" || s.maxBytes !== 536870912 || !int(s.maxConcurrent, 1, 8) || s.maxDurationMs !== 120000) throw new TypeError("Only the approved bounded private inventory output configuration is supported");
  }
  return structuredClone(c) as unknown as ProductionRuntimeConfiguration;
}

function buildProductionApplicationOptions(config: Pick<ProductionRuntimeConfiguration, "inventoryOutputSpool" | "postgres" | "publicOrigin" | "authentication" | "documentCommands">, capacityAdmission?: CapacityAdmission): PostgresApplicationApiOptions {
  return {
    ...(capacityAdmission === undefined ? {} : { capacityAdmission }), ...(config.inventoryOutputSpool === undefined ? {} : { inventoryOutputSpool: config.inventoryOutputSpool }),
    postgres: config.postgres, productMedia: null, authorization: { mode: "source-confirmed-native" }, nativeReadExtensions: { profile: "source-confirmed-r1-v1" },
    authentication: { trustedOrigin: config.publicOrigin, now: () => new Date().toISOString(), credentialCompatibility: "legacy-pbkdf2-v1", policy: createSourceAuthenticationPolicy(config.authentication.sessionTtlSeconds), work: { passwordGate: createPasswordWorkGate({ ...config.authentication.passwordWork, maxQueue: config.authentication.passwordWork.maxConcurrent * 4, queueTimeoutMillis: 2000 }), loginAdmission: createLoginAdmission({ ...config.authentication.loginAdmission, maxInFlightPerAccount: 2, now: () => performance.now() }) } },
    currentForms: { authorization: createSourceConfirmedCurrentFormAuthorization() },
    ...(config.documentCommands === "DISABLED" ? {} : { documentCommands: { sales: { authorization: createSalesActionAuthorization(), rules: ordinarySalesRules, newId: k => entityId(k, randomUUID()) }, transfers: { authorization: createSourceConfirmedTransferAuthorization(), references: ordinaryTransferReferences, newId: k => entityId(k, randomUUID()) }, nativeManualSalesPreparation: true, nativeManualTransferPreparation: true } }),
  };
}
export const productionApplicationOptions = (input: unknown, capacityAdmission?: CapacityAdmission, privateStage = false): PostgresApplicationApiOptions => buildProductionApplicationOptions(parseProductionRuntimeConfiguration(input, privateStage), capacityAdmission);

const MAINT_KEYS = ["organizationMaintenance", "catalogueMaintenance", "paymentMaintenance", "partyMaintenance", "staffMaintenance", "productMaintenance"] as const;
const OPT35 = [...MAINT_KEYS, "staffCredentialRequestKeyFile", "inventoryOutputSpool"] as const;
export function parseProductionRuntime35Configuration(input: unknown, privateStage = false): ProductionRuntime35Configuration {
  const c = bag(input, ["schemaVersion", "profile", "documentCommands", "publicOrigin", "http", "assets", "build", "postgres", "authentication", "productMedia", ...(input !== null && typeof input === "object" ? OPT35.filter(k => Object.hasOwn(input, k)) : [])]);
  if (c.profile !== "source-confirmed-native-exact35-v1" || c.documentCommands !== "NATIVE_RUNTIME") throw new TypeError("Explicit exact35 native runtime profile required");
  const media = bag(c.productMedia, ["root", "rootKey"]);
  if (!text(media.root) || !path.isAbsolute(media.root) || path.resolve(media.root) !== media.root || typeof media.rootKey !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(media.rootKey)) throw new TypeError("Explicit exact35 private product media root and key required");
  const maint: Record<string, true> = {};
  for (const k of MAINT_KEYS) if (Object.hasOwn(c, k)) { if (c[k] !== true) throw new TypeError("Explicit exact35 maintenance selection required"); maint[k] = true; }
  if (Object.hasOwn(c, "staffCredentialRequestKeyFile") && (c.staffMaintenance !== true || !text(c.staffCredentialRequestKeyFile) || !path.isAbsolute(c.staffCredentialRequestKeyFile) || path.resolve(c.staffCredentialRequestKeyFile) !== c.staffCredentialRequestKeyFile)) throw new TypeError("Explicit staff-selected canonical private credential file required");
  const { productMedia: _m, staffCredentialRequestKeyFile: _ck, organizationMaintenance: _o, catalogueMaintenance: _ca, paymentMaintenance: _p, partyMaintenance: _pa, staffMaintenance: _s, productMaintenance: _pr, ...base } = c;
  const checked = parseProductionRuntimeConfiguration({ ...base, profile: "source-confirmed-native-v1" }, privateStage);
  return { ...checked, profile: "source-confirmed-native-exact35-v1", documentCommands: "NATIVE_RUNTIME", ...maint, productMedia: { root: media.root, rootKey: media.rootKey }, ...(Object.hasOwn(c, "staffCredentialRequestKeyFile") ? { staffCredentialRequestKeyFile: c.staffCredentialRequestKeyFile as string } : {}) };
}
export function productionRuntime35HostConfiguration(input: unknown, privateStage = false): ProductionRuntimeConfiguration {
  const { productMedia: _m, staffCredentialRequestKeyFile: _ck, organizationMaintenance: _o, catalogueMaintenance: _ca, paymentMaintenance: _p, partyMaintenance: _pa, staffMaintenance: _s, productMaintenance: _pr, ...base } = parseProductionRuntime35Configuration(input, privateStage);
  return parseProductionRuntimeConfiguration({ ...base, profile: "source-confirmed-native-v1" }, privateStage);
}
export async function createProductionRuntime35ApplicationApi(input: unknown, driver?: PostgresPoolDriverFactory, staffCredentialRequestTag: CredentialRequestTag | null = null, capacityAdmission?: CapacityAdmission): Promise<PostgresApplicationApi> {
  const config = parseProductionRuntime35Configuration(input);
  if (staffCredentialRequestTag !== null && (typeof staffCredentialRequestTag !== "function" || config.staffMaintenance !== true)) throw new TypeError("Stable staff credential capability requires explicit staff maintenance selection");
  const maint = { ...(config.organizationMaintenance ? { organizationMaintenance: true as const } : {}), ...(config.catalogueMaintenance ? { catalogueMaintenance: true as const } : {}), ...(config.paymentMaintenance ? { paymentMaintenance: true as const } : {}), ...(config.partyMaintenance ? { partyMaintenance: true as const } : {}), ...(config.productMaintenance ? { productMaintenance: true as const } : {}), ...(config.staffMaintenance ? { staffMaintenance: { credentialRequestTag: staffCredentialRequestTag } } : {}) };
  return createPostgresRuntime35ApplicationApi({ ...buildProductionApplicationOptions(config, capacityAdmission), ...maint }, driver, { ...config.productMedia, publicRoots: [config.assets.root] });
}
