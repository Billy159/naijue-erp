import { randomUUID } from "node:crypto";
import path from "node:path";
import type { BoundedPostgresConfig, PostgresPoolDriverFactory } from "../../../adapters/postgres/src/bounded-pool.ts";
import { createSalesActionAuthorization } from "../../../packages/application/src/sales-authorization.ts";
import { ordinarySalesRules } from "../../../packages/application/src/native-sales-preparation.ts";
import { ordinaryTransferReferences } from "../../../packages/application/src/native-transfer-preparation.ts";
import { createSourceConfirmedTransferAuthorization } from "../../../packages/application/src/transfer-policy.ts";
import { createSourceConfirmedCurrentFormAuthorization } from "../../../packages/application/src/source-confirmed-current-form-authorization.ts";
import type { CredentialRequestTag } from "../../../packages/application/src/maintenance-commit-ports.ts";
import { createSourceAuthenticationPolicy } from "../../../packages/authentication/src/source-policy.ts";
import { createPasswordWorkGate } from "../../../packages/authentication/src/password-work-gate.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import { createLoginAdmission } from "./login-admission.ts";
import type { LoginRateBudget } from "./login-admission.ts";
import type { InventoryOutputSpoolOptions } from "./inventory-http.ts";
import type { CapacityAdmission } from "./capacity-admission.ts";
import {
  createPostgresApplicationApi,
  type PostgresApplicationApi,
  type PostgresApplicationApiOptions,
} from "./create-app.ts";

export const PRODUCTION_PUBLIC_ORIGIN = "https://1n5635n614.goho.co";

export interface MaintenanceSelection {
  readonly organizationMaintenance?: true;
  readonly catalogueMaintenance?: true;
  readonly paymentMaintenance?: true;
  readonly partyMaintenance?: true;
  readonly productMaintenance?: true;
  readonly staffMaintenance?: true;
}

export interface ProductionRuntimeConfiguration {
  readonly schemaVersion: 1;
  readonly inventoryOutputSpool?: InventoryOutputSpoolOptions;
  readonly profile: "source-confirmed-native-v1";
  readonly documentCommands: "DISABLED" | "NATIVE_RUNTIME";
  readonly publicOrigin: string;
  readonly http: { readonly host: "127.0.0.1" | "0.0.0.0"; readonly port: number; readonly acceptedHosts: readonly string[] };
  readonly assets: { readonly root: string; readonly entry: string };
  readonly build: { readonly sourceCommit: string; readonly buildId: string };
  readonly postgres: BoundedPostgresConfig;
  readonly authentication: {
    readonly sessionTtlSeconds: number;
    readonly policy: "source-confirmed-v1";
    readonly passwordWork: { readonly maxConcurrent: number; readonly maxAnonymous: number; readonly retryAfterSeconds: number };
    readonly loginAdmission: {
      readonly global: LoginRateBudget;
      readonly source: LoginRateBudget;
      readonly sourceAccount: LoginRateBudget;
      readonly entryTtlMillis: number;
      readonly maxEntries: number;
      readonly maxRetryAfterSeconds: number;
    };
  };
}

export type ProductionServerProfile = "production-v1" | "source-confirmed-native-exact35-v1";

export interface ProductionServerConfiguration
  extends Omit<ProductionRuntimeConfiguration, "profile" | "documentCommands">, MaintenanceSelection {
  readonly profile: ProductionServerProfile;
  readonly documentCommands: "NATIVE_RUNTIME";
  readonly productMedia: { readonly root: string; readonly rootKey: string };
  readonly staffCredentialRequestKeyFile?: string;
}

function bag(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype
    || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) {
    throw new TypeError("Incomplete or unknown production configuration fields");
  }
  return value as Record<string, unknown>;
}
function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(value);
}
function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function parseProductionRuntimeConfiguration(input: unknown, privateStage = false): ProductionRuntimeConfiguration {
  const c = bag(input, [
    "schemaVersion", "profile", "documentCommands", "publicOrigin", "http", "assets", "build", "postgres", "authentication",
    ...(input !== null && typeof input === "object" && Object.hasOwn(input, "inventoryOutputSpool") ? ["inventoryOutputSpool"] : []),
  ]);
  const http = bag(c.http, ["host", "port", "acceptedHosts"]);
  const assets = bag(c.assets, ["root", "entry"]);
  const build = bag(c.build, ["sourceCommit", "buildId"]);
  const auth = bag(c.authentication, ["sessionTtlSeconds", "policy", "passwordWork", "loginAdmission"]);
  bag(auth.passwordWork, ["maxConcurrent", "maxAnonymous", "retryAfterSeconds"]);
  const admission = bag(auth.loginAdmission, ["global", "source", "sourceAccount", "entryTtlMillis", "maxEntries", "maxRetryAfterSeconds"]);
  for (const name of ["global", "source", "sourceAccount"] as const) bag(admission[name], ["burst", "tokens", "intervalMillis"]);

  const authentication = auth as unknown as ProductionRuntimeConfiguration["authentication"];
  createPasswordWorkGate(authentication.passwordWork);
  createLoginAdmission({ ...authentication.loginAdmission, now: () => performance.now() });

  const pg = bag(c.postgres, [
    "target", "max", "maxPendingAcquisitions", "connectionTimeoutMillis", "acquisitionTimeoutMillis",
    "queryTimeoutMillis", "statementTimeoutMillis", "lockTimeoutMillis", "idleInTransactionTimeoutMillis",
    "idlePoolTimeoutMillis", "disposeGraceMillis", "disposeTimeoutMillis",
  ]);
  const target = bag(pg.target, ["host", "port", "database", "user", "password", "ssl"]);
  if (target.ssl !== false) {
    const ssl = bag(target.ssl, target.ssl && typeof target.ssl === "object" && Object.hasOwn(target.ssl, "ca") ? ["rejectUnauthorized", "ca"] : ["rejectUnauthorized"]);
    if (ssl.rejectUnauthorized !== true || ("ca" in ssl && !text(ssl.ca))) {
      throw new TypeError("Explicit verified database TLS configuration required");
    }
  }
  let originUrl: URL;
  try {
    originUrl = new URL(typeof c.publicOrigin === "string" ? c.publicOrigin : "");
  } catch {
    throw new TypeError("Invalid explicit production host or authentication configuration");
  }
  if (c.schemaVersion !== 1 || c.profile !== "source-confirmed-native-v1"
    || originUrl.protocol !== "https:" || originUrl.origin !== c.publicOrigin || originUrl.username || originUrl.password
    || (c.documentCommands !== "DISABLED" && c.documentCommands !== "NATIVE_RUNTIME")
    || (http.host !== "0.0.0.0" && http.host !== "127.0.0.1") || !integer(http.port, 1024, 65535)
    || !Array.isArray(http.acceptedHosts) || http.acceptedHosts.length < 1 || http.acceptedHosts.length > 8
    || !http.acceptedHosts.every((v: unknown) => typeof v === "string" && /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::[1-9]\d{0,4})?$/.test(v))
    || new Set(http.acceptedHosts).size !== http.acceptedHosts.length || !text(assets.root) || !text(assets.entry)
    || typeof build.sourceCommit !== "string" || !/^[0-9a-f]{40}$/.test(build.sourceCommit) || !text(build.buildId) || build.buildId.length > 100
    || !integer(auth.sessionTtlSeconds, 1, 2147483647) || auth.policy !== "source-confirmed-v1") {
    throw new TypeError("Invalid explicit production host or authentication configuration");
  }
  if (privateStage && target.ssl !== false) {
    throw new TypeError("Invalid explicit production host or authentication configuration");
  }
  if (Object.hasOwn(c, "inventoryOutputSpool")) {
    const spool = bag(c.inventoryOutputSpool, ["directory", "maxBytes", "maxConcurrent", "maxDurationMs"]);
    if (spool.directory !== "/private/inventory-exports" || spool.maxBytes !== 536870912 || !integer(spool.maxConcurrent, 1, 8) || spool.maxDurationMs !== 120000) {
      throw new TypeError("Only the approved bounded private inventory output configuration is supported");
    }
  }
  return structuredClone(c) as unknown as ProductionRuntimeConfiguration;
}

function buildProductionApplicationOptions(
  config: Pick<ProductionRuntimeConfiguration, "inventoryOutputSpool" | "postgres" | "publicOrigin" | "authentication" | "documentCommands">,
  capacityAdmission?: CapacityAdmission,
): PostgresApplicationApiOptions {
  return {
    ...(capacityAdmission === undefined ? {} : { capacityAdmission }),
    ...(config.inventoryOutputSpool === undefined ? {} : { inventoryOutputSpool: config.inventoryOutputSpool }),
    postgres: config.postgres,
    productMedia: null,
    authorization: { mode: "source-confirmed-native" },
    nativeReadExtensions: { profile: "source-confirmed-r1-v1" },
    authentication: {
      trustedOrigin: config.publicOrigin,
      now: () => new Date().toISOString(),
      credentialCompatibility: "legacy-pbkdf2-v1",
      policy: createSourceAuthenticationPolicy(config.authentication.sessionTtlSeconds),
      work: {
        passwordGate: createPasswordWorkGate({ ...config.authentication.passwordWork, maxQueue: config.authentication.passwordWork.maxConcurrent * 4, queueTimeoutMillis: 2000 }),
        loginAdmission: createLoginAdmission({ ...config.authentication.loginAdmission, maxInFlightPerAccount: 2, now: () => performance.now() }),
      },
    },
    currentForms: { authorization: createSourceConfirmedCurrentFormAuthorization() },
    ...(config.documentCommands === "DISABLED" ? {} : {
      documentCommands: {
        sales: { authorization: createSalesActionAuthorization(), rules: ordinarySalesRules, newId: kind => entityId(kind, randomUUID()) },
        transfers: { authorization: createSourceConfirmedTransferAuthorization(), references: ordinaryTransferReferences, newId: kind => entityId(kind, randomUUID()) },
        nativeManualSalesPreparation: true,
        nativeManualTransferPreparation: true,
      },
    }),
  };
}

export function productionApplicationOptions(
  input: unknown,
  capacityAdmission?: CapacityAdmission,
  privateStage = false,
): PostgresApplicationApiOptions {
  return buildProductionApplicationOptions(parseProductionRuntimeConfiguration(input, privateStage), capacityAdmission);
}

export function parseProductionServerConfiguration(input: unknown, privateStage = false): ProductionServerConfiguration {
  const optional = [
    "organizationMaintenance", "catalogueMaintenance", "paymentMaintenance", "partyMaintenance",
    "staffMaintenance", "productMaintenance", "staffCredentialRequestKeyFile", "inventoryOutputSpool",
  ];
  const c = bag(input, [
    "schemaVersion", "profile", "documentCommands", "publicOrigin", "http", "assets", "build", "postgres", "authentication", "productMedia",
    ...(input !== null && typeof input === "object" ? optional.filter(key => Object.hasOwn(input, key)) : []),
  ]);
  if ((c.profile !== "production-v1" && c.profile !== "source-confirmed-native-exact35-v1") || c.documentCommands !== "NATIVE_RUNTIME") {
    throw new TypeError("Explicit production native runtime profile required");
  }
  const media = bag(c.productMedia, ["root", "rootKey"]);
  if (!text(media.root) || !path.isAbsolute(media.root) || path.resolve(media.root) !== media.root
    || typeof media.rootKey !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(media.rootKey)) {
    throw new TypeError("Explicit exact35 private product media root and key required");
  }
  const maintenance: Record<string, true> = {};
  for (const key of optional.slice(0, 6)) {
    if (Object.hasOwn(c, key)) {
      if (c[key] !== true) throw new TypeError("Explicit exact35 maintenance selection required");
      maintenance[key] = true;
    }
  }
  if (Object.hasOwn(c, "staffCredentialRequestKeyFile") && (c.staffMaintenance !== true || !text(c.staffCredentialRequestKeyFile)
    || !path.isAbsolute(c.staffCredentialRequestKeyFile) || path.resolve(c.staffCredentialRequestKeyFile) !== c.staffCredentialRequestKeyFile)) {
    throw new TypeError("Explicit staff-selected canonical private credential file required");
  }
  const {
    productMedia: _media, staffCredentialRequestKeyFile: _credential,
    organizationMaintenance: _organization, catalogueMaintenance: _catalogue,
    paymentMaintenance: _payment, partyMaintenance: _party, staffMaintenance: _staff, productMaintenance: _product,
    ...base
  } = c;
  const checked = parseProductionRuntimeConfiguration({ ...base, profile: "source-confirmed-native-v1" }, privateStage);
  return {
    ...checked,
    profile: c.profile,
    documentCommands: "NATIVE_RUNTIME",
    ...maintenance,
    productMedia: { root: media.root, rootKey: media.rootKey },
    ...(Object.hasOwn(c, "staffCredentialRequestKeyFile") ? { staffCredentialRequestKeyFile: c.staffCredentialRequestKeyFile as string } : {}),
  };
}

export function toProductionHostConfiguration(input: unknown, privateStage = false): ProductionRuntimeConfiguration {
  const {
    productMedia: _media, staffCredentialRequestKeyFile: _credential,
    organizationMaintenance: _organization, catalogueMaintenance: _catalogue,
    paymentMaintenance: _payment, partyMaintenance: _party, staffMaintenance: _staff, productMaintenance: _product,
    ...base
  } = parseProductionServerConfiguration(input, privateStage);
  return parseProductionRuntimeConfiguration({ ...base, profile: "source-confirmed-native-v1" }, privateStage);
}

export function parseProductionHostConfiguration(input: unknown, privateStage = false): ProductionRuntimeConfiguration {
  if (input !== null && typeof input === "object" && !Array.isArray(input)) {
    const profile = (input as { profile?: unknown }).profile;
    if (profile === "production-v1" || profile === "source-confirmed-native-exact35-v1") {
      return toProductionHostConfiguration(input, privateStage);
    }
  }
  return parseProductionRuntimeConfiguration(input, privateStage);
}

function maintenanceOptions(config: MaintenanceSelection, staffCredentialRequestTag: CredentialRequestTag | null) {
  if (staffCredentialRequestTag !== null && (typeof staffCredentialRequestTag !== "function" || config.staffMaintenance !== true)) {
    throw new TypeError("Stable staff credential capability requires explicit staff maintenance selection");
  }
  return {
    ...(config.organizationMaintenance === true ? { organizationMaintenance: true as const } : {}),
    ...(config.catalogueMaintenance === true ? { catalogueMaintenance: true as const } : {}),
    ...(config.paymentMaintenance === true ? { paymentMaintenance: true as const } : {}),
    ...(config.partyMaintenance === true ? { partyMaintenance: true as const } : {}),
    ...(config.productMaintenance === true ? { productMaintenance: true as const } : {}),
    ...(config.staffMaintenance === true ? { staffMaintenance: { credentialRequestTag: staffCredentialRequestTag } } : {}),
  };
}

export async function createProductionApplicationApi(
  input: unknown,
  driver?: PostgresPoolDriverFactory,
  staffCredentialRequestTag: CredentialRequestTag | null = null,
  capacityAdmission?: CapacityAdmission,
): Promise<PostgresApplicationApi> {
  const config = parseProductionServerConfiguration(input);
  const options = buildProductionApplicationOptions(config, capacityAdmission);
  return createPostgresApplicationApi(
    { ...options, ...maintenanceOptions(config, staffCredentialRequestTag) },
    driver,
    { ...config.productMedia, publicRoots: [config.assets.root] },
  );
}
