import { ordinarySalesRules } from "../../../packages/application/src/native-sales-preparation.ts";
import { ordinaryTransferReferences } from "../../../packages/application/src/native-transfer-preparation.ts";
import type {ProductionGeneration} from './production-generation.ts';
import type {CapacityRuntimeTarget} from './capacity-runtime-probe.ts';
import type {Fresh35CurrentProductionServiceInput} from '../../../tools/unified-import/fresh35-host-session.mjs';
import { randomUUID } from "node:crypto";
import path from "node:path";
import { PostgresImportedCatalogueCompletenessVerifier } from "../../../adapters/postgres/src/catalogue-completeness.ts";
import type { BoundedPostgresConfig, PostgresPoolDriverFactory } from "../../../adapters/postgres/src/bounded-pool.ts";
import { createSalesActionAuthorization } from "../../../packages/application/src/sales-authorization.ts";
import { createNativeTransactionSalesBusinessRules } from "../../../packages/application/src/sales-native-facts.ts";
import { createSourceConfirmedTransferAuthorization, createSourceConfirmedTransferReferences } from "../../../packages/application/src/transfer-policy.ts";
import { createSourceConfirmedCurrentFormAuthorization } from "../../../packages/application/src/source-confirmed-current-form-authorization.ts";
import { createSourceAuthenticationPolicy } from "../../../packages/authentication/src/source-policy.ts";
import { createPasswordWorkGate } from "../../../packages/authentication/src/password-work-gate.ts";
import { createLoginAdmission } from "./login-admission.ts";
import type { LoginRateBudget } from "./login-admission.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import { createPostgresRuntime27DocumentApplicationApi, createPostgresRuntime35ApplicationApi, createPostgresSyntheticRuntime35ApplicationApi } from "./postgres-read-api.ts";
import { createPostgresApplicationApi } from "./postgres-read-api.ts";
import { createPostgresRuntime26ApplicationApi } from "./postgres-read-api.ts";
import { createPostgresRuntime26MediaApplicationApi, createPostgresRuntime26DocumentApplicationApi } from "./postgres-read-api.ts";
import { createPostgresRuntime26HistoryRevisionApplicationApi } from "./postgres-read-api.ts";
import type { CredentialRequestTag } from "../../../packages/application/src/maintenance-commit-ports.ts";
import type { Runtime26HistoryRevisionConfiguration } from "./postgres-read-api.ts";
import type { InventoryOutputSpoolOptions } from "./inventory-http.ts";
import { checkedCoreReadModules } from "./postgres-read-api.ts";
import type { CoreReadModule, PostgresApplicationApiOptions, PostgresApplicationApi, CommittedCoreReadBinding } from "./postgres-read-api.ts";
import type { CapacityAdmission } from './capacity-admission.ts';
import { root645Database, root645Login, type Root645DocumentWorkCopy } from './root645-acceptance.ts';

export const PRODUCTION_PUBLIC_ORIGIN = "https://1n5635n614.goho.co";
export const PRIVATE_STAGE_ORIGIN = "https://localhost:18443";
export const ROOT645_ACCEPTANCE_ORIGIN = "https://root645.localhost:19443";
export const ROOT645_DOCUMENT_ACCEPTANCE_ORIGIN = "https://root645-actions.localhost:19445";
export interface ProductionRuntimeConfiguration {
  readonly schemaVersion: 1;
  readonly inventoryOutputSpool?: InventoryOutputSpoolOptions;
  readonly profile: "source-confirmed-native-v1";
  /** R1 must select DISABLED. Opening command routes is a separate explicit deployment choice. */
  readonly documentCommands: "DISABLED" | "NATIVE_RUNTIME";
  readonly publicOrigin: typeof PRODUCTION_PUBLIC_ORIGIN | typeof PRIVATE_STAGE_ORIGIN | typeof ROOT645_ACCEPTANCE_ORIGIN
    | typeof ROOT645_DOCUMENT_ACCEPTANCE_ORIGIN;
  readonly http: { readonly host: "0.0.0.0" | "127.0.0.1"; readonly port: 3000; readonly acceptedHosts: readonly string[] };
  readonly assets: { readonly root: string; readonly entry: string };
  readonly build: { readonly sourceCommit: string; readonly buildId: string };
  readonly postgres: BoundedPostgresConfig;
  readonly authentication: {
    readonly sessionTtlSeconds: number;
    readonly policy: "source-confirmed-v1";
    readonly passwordWork: { readonly maxConcurrent: number; readonly maxAnonymous: number; readonly retryAfterSeconds: number };
    readonly loginAdmission: {
      readonly global: LoginRateBudget; readonly source: LoginRateBudget; readonly sourceAccount: LoginRateBudget;
      readonly entryTtlMillis: number; readonly maxEntries: number; readonly maxRetryAfterSeconds: number;
    };
  };
}
function bag(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype
    || Reflect.ownKeys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key)
      || !("value" in Object.getOwnPropertyDescriptor(value, key)!))) throw new TypeError("Incomplete or unknown production configuration fields");
  return value as Record<string, unknown>;
}
function text(value: unknown): value is string { return typeof value === "string" && value.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(value); }
function integer(value: unknown, min: number, max: number): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max; }

/** JSON data only, with no environment, URI, credential or policy defaults. Validation
 * precedes driver creation. The pool additionally validates every finite PG setting. */
export type PrivateRuntime = boolean | "root645" | "root645-documents";
export function parseProductionRuntimeConfiguration(input: unknown, privateStage: PrivateRuntime = false): ProductionRuntimeConfiguration {
  const c = bag(input, ["schemaVersion", "profile", "documentCommands", "publicOrigin", "http", "assets", "build", "postgres", "authentication", ...(input !== null && typeof input === "object" && Object.hasOwn(input, "inventoryOutputSpool") ? ["inventoryOutputSpool"] : [])]);
  const http = bag(c.http, ["host", "port", "acceptedHosts"]), assets = bag(c.assets, ["root", "entry"]), build = bag(c.build, ["sourceCommit", "buildId"]);
  const auth = bag(c.authentication, ["sessionTtlSeconds", "policy", "passwordWork", "loginAdmission"]);
  bag(auth.passwordWork, ["maxConcurrent", "maxAnonymous", "retryAfterSeconds"]);
  const admission = bag(auth.loginAdmission, ["global", "source", "sourceAccount", "entryTtlMillis", "maxEntries", "maxRetryAfterSeconds"]);
  for (const name of ["global", "source", "sourceAccount"] as const) bag(admission[name], ["burst", "tokens", "intervalMillis"]);
  // Reuse the actual consumers' finite-budget validation at bootstrap. These
  // constructors perform no password work, connection, timer or admission.
  const authentication = auth as unknown as ProductionRuntimeConfiguration["authentication"];
  createPasswordWorkGate(authentication.passwordWork);
  createLoginAdmission({ ...authentication.loginAdmission, now: () => performance.now() });
  const pg = bag(c.postgres, ["target", "max", "maxPendingAcquisitions", "connectionTimeoutMillis", "acquisitionTimeoutMillis", "queryTimeoutMillis", "statementTimeoutMillis",
    "lockTimeoutMillis", "idleInTransactionTimeoutMillis", "idlePoolTimeoutMillis", "disposeGraceMillis", "disposeTimeoutMillis"]);
  const target = bag(pg.target, ["host", "port", "database", "user", "password", "ssl"]);
  if (target.ssl !== false) {
    const ssl = bag(target.ssl, target.ssl && typeof target.ssl === "object" && Object.hasOwn(target.ssl, "ca") ? ["rejectUnauthorized", "ca"] : ["rejectUnauthorized"]);
    if (ssl.rejectUnauthorized !== true || ("ca" in ssl && !text(ssl.ca))) throw new TypeError("Explicit verified database TLS configuration required");
  }
  const workCopy = privateStage === "root645" || privateStage === "root645-documents";
  const privateOrigin = privateStage === "root645-documents" ? ROOT645_DOCUMENT_ACCEPTANCE_ORIGIN
    : workCopy ? ROOT645_ACCEPTANCE_ORIGIN : PRIVATE_STAGE_ORIGIN;
  if (c.schemaVersion !== 1 || c.profile !== "source-confirmed-native-v1" || (c.publicOrigin !== PRODUCTION_PUBLIC_ORIGIN && c.publicOrigin !== privateOrigin)
    || (privateStage && c.publicOrigin !== privateOrigin)
    || (c.publicOrigin === privateOrigin && (!Array.isArray(http.acceptedHosts)
      || http.acceptedHosts.length !== 1 || http.acceptedHosts[0] !== new URL(privateOrigin).host
      || c.documentCommands !== (privateStage ? "NATIVE_RUNTIME" : "DISABLED")
      || target.database !== (workCopy ? root645Database : "demo_8877_stage_longterm")
      || target.user !== (workCopy ? root645Login : "njstage_app")
      || (privateStage && (target.host !== "127.0.0.1" || target.ssl !== false))))
    || (c.documentCommands !== "DISABLED" && c.documentCommands !== "NATIVE_RUNTIME")
    || http.host !== (workCopy ? "127.0.0.1" : "0.0.0.0") || http.port !== 3000 || !Array.isArray(http.acceptedHosts) || http.acceptedHosts.length < 1 || http.acceptedHosts.length > 8
    || !http.acceptedHosts.every((v: unknown) => typeof v === "string" && /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::[1-9]\d{0,4})?$/.test(v))
    || new Set(http.acceptedHosts).size !== http.acceptedHosts.length || !text(assets.root) || !text(assets.entry)
    || typeof build.sourceCommit !== "string" || !/^[0-9a-f]{40}$/.test(build.sourceCommit) || !text(build.buildId) || build.buildId.length > 100
    || !integer(auth.sessionTtlSeconds, 1, 2147483647) || (workCopy && auth.sessionTtlSeconds !== 43200) || auth.policy !== "source-confirmed-v1") throw new TypeError("Invalid explicit production host or authentication configuration");
  if (Object.hasOwn(c, "inventoryOutputSpool")) {
    const spool = bag(c.inventoryOutputSpool, ["directory", "maxBytes", "maxConcurrent", "maxDurationMs"]);
    if (spool.directory !== "/private/inventory-exports" || spool.maxBytes !== 536870912 || spool.maxConcurrent !== 1 || spool.maxDurationMs !== 120000)
      throw new TypeError("Only the approved bounded private inventory output configuration is supported");
  }
  return structuredClone(c) as unknown as ProductionRuntimeConfiguration;
}

/** Trusted executable resource is passed separately, by identity; closed JSON configuration never carries it.
 * Omitting it leaves active-factory configuration refusal intact, rather than constructing a permissive gate. */
export function productionApplicationOptions(input: unknown, capacityAdmission?: CapacityAdmission, privateStage: PrivateRuntime = false): PostgresApplicationApiOptions {
  const config = parseProductionRuntimeConfiguration(input, privateStage);
  return {
    ...(capacityAdmission === undefined ? {} : {capacityAdmission}),
    ...(config.inventoryOutputSpool === undefined ? {} : { inventoryOutputSpool: config.inventoryOutputSpool }),
    postgres: config.postgres, productMedia: null, authorization: { mode: "source-confirmed-native" },
    nativeReadExtensions: { profile: "source-confirmed-r1-v1" },
    authentication: { trustedOrigin: config.publicOrigin, now: () => new Date().toISOString(), credentialCompatibility: "legacy-pbkdf2-v1",
      policy: createSourceAuthenticationPolicy(config.authentication.sessionTtlSeconds),
      work: { passwordGate: createPasswordWorkGate(config.authentication.passwordWork),
        loginAdmission: createLoginAdmission({ ...config.authentication.loginAdmission, now: () => performance.now() }) } },
    currentForms: { authorization: createSourceConfirmedCurrentFormAuthorization() },
    ...(config.documentCommands === "DISABLED" ? {} : { documentCommands: {
      sales: { authorization: createSalesActionAuthorization(), rules: createNativeTransactionSalesBusinessRules(), newId: kind => entityId(kind, randomUUID()) },
      transfers: { authorization: createSourceConfirmedTransferAuthorization(), references: createSourceConfirmedTransferReferences(), newId: kind => entityId(kind, randomUUID()) },
      catalogueCompleteness: new PostgresImportedCatalogueCompletenessVerifier(), nativeManualSalesPreparation: true, nativeManualTransferPreparation: true
    } })
  };
}
/** Explicit standard runtime27 selector. The same host settings and resource
 * gates are used; no legacy catalogue-source verifier is required. */
export interface ProductionRuntime27Configuration extends Omit<ProductionRuntimeConfiguration,'profile'> {
 readonly profile:'source-confirmed-native-exact27-v1';
}
export function parseProductionRuntime27Configuration(input:unknown):ProductionRuntime27Configuration {
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.getPrototypeOf(input)!==Object.prototype
   ||Object.getOwnPropertyDescriptor(input,'profile')?.value!=='source-confirmed-native-exact27-v1')throw new TypeError('Explicit runtime27 profile required');
 const checked=parseProductionRuntimeConfiguration({...input,profile:'source-confirmed-native-v1'});
 if(checked.documentCommands!=='NATIVE_RUNTIME')throw new TypeError('Runtime27 document commands must be selected');
 return {...checked,profile:'source-confirmed-native-exact27-v1'};
}
export function productionRuntime27HostConfiguration(input:unknown):ProductionRuntimeConfiguration {
 const c=parseProductionRuntime27Configuration(input);return {...c,profile:'source-confirmed-native-v1'};
}
function ordinaryDocumentCommands(options: PostgresApplicationApiOptions) {
  const commands = options.documentCommands;
  if (!commands) throw new TypeError("Ordinary document commands required");
  return {
    sales: { ...commands.sales, rules: ordinarySalesRules },
    transfers: { ...commands.transfers, references: ordinaryTransferReferences },
    nativeManualSalesPreparation: commands.nativeManualSalesPreparation,
    nativeManualTransferPreparation: commands.nativeManualTransferPreparation
  };
}
export async function createProductionRuntime27ApplicationApi(input:unknown,driver?:PostgresPoolDriverFactory,capacityAdmission?:CapacityAdmission):Promise<PostgresApplicationApi>{
 const options=productionApplicationOptions(productionRuntime27HostConfiguration(input),capacityAdmission);
 return createPostgresRuntime27DocumentApplicationApi({...options,productMaintenance:true,documentCommands:ordinaryDocumentCommands(options)},{sales:true,transfers:true},driver);
}

/** Fresh35 uses the existing host, budgets and private media settings. Its
 * database capability is supplied by the fresh35 assembly, never an exact27
 * profile substitution or an exact26 metadata review. */
export interface ProductionRuntime35Configuration extends Omit<ProductionRuntimeConfiguration, 'profile' | 'documentCommands'>, MaintenanceSelection {
  readonly profile: 'source-confirmed-native-exact35-v1' | 'source-confirmed-native-exact35-production-v2';
  readonly documentCommands: 'NATIVE_RUNTIME';
  readonly productMedia: ProductionRuntime26R3Configuration['productMedia'];
  readonly staffCredentialRequestKeyFile?: string;
}
export function parseProductionRuntime35Configuration(input: unknown, privateStage: PrivateRuntime = false): ProductionRuntime35Configuration {
  const optional = ['organizationMaintenance', 'catalogueMaintenance', 'paymentMaintenance', 'partyMaintenance', 'staffMaintenance', 'productMaintenance', 'staffCredentialRequestKeyFile', 'inventoryOutputSpool'];
  const c = bag(input, ['schemaVersion', 'profile', 'documentCommands', 'publicOrigin', 'http', 'assets', 'build', 'postgres', 'authentication', 'productMedia',
    ...(input !== null && typeof input === 'object' ? optional.filter(key => Object.hasOwn(input, key)) : [])]);
  if (!['source-confirmed-native-exact35-v1','source-confirmed-native-exact35-production-v2'].includes(c.profile as string) || c.documentCommands !== 'NATIVE_RUNTIME')
    throw new TypeError('Explicit fresh35 native runtime profile required');
  if (privateStage && (c.profile !== 'source-confirmed-native-exact35-v1' || optional.some(key => Object.hasOwn(c, key))))
    throw new TypeError('Private stage requires the isolated Exact35 profile without maintenance');
  const media = bag(c.productMedia, ['root', 'rootKey']);
  if (!text(media.root) || !path.isAbsolute(media.root) || path.resolve(media.root) !== media.root
    || typeof media.rootKey !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(media.rootKey))
    throw new TypeError('Explicit fresh35 private product media root and key required');
  const maintenance: Record<string, true> = {};
  for (const key of optional.slice(0, 6)) if (Object.hasOwn(c, key)) {
    if (c[key] !== true) throw new TypeError('Explicit fresh35 maintenance selection required');
    maintenance[key] = true;
  }
  if (Object.hasOwn(c, 'staffCredentialRequestKeyFile') && (c.staffMaintenance !== true || !text(c.staffCredentialRequestKeyFile)
    || !path.isAbsolute(c.staffCredentialRequestKeyFile) || path.resolve(c.staffCredentialRequestKeyFile) !== c.staffCredentialRequestKeyFile))
    throw new TypeError('Explicit staff-selected canonical private credential file required');
  const { productMedia: _media, staffCredentialRequestKeyFile: _credential, organizationMaintenance: _organization,
    catalogueMaintenance: _catalogue, paymentMaintenance: _payment, partyMaintenance: _party, staffMaintenance: _staff,
    productMaintenance: _product, ...base } = c;
  const checked = parseProductionRuntimeConfiguration({ ...base, profile: 'source-confirmed-native-v1' }, privateStage);
  return { ...checked, profile: c.profile as ProductionRuntime35Configuration['profile'], documentCommands: 'NATIVE_RUNTIME', ...maintenance,
    productMedia: { root: media.root, rootKey: media.rootKey },
    ...(Object.hasOwn(c, 'staffCredentialRequestKeyFile') ? { staffCredentialRequestKeyFile: c.staffCredentialRequestKeyFile as string } : {}) };
}
export function productionRuntime35HostConfiguration(input: unknown, privateStage: PrivateRuntime = false): ProductionRuntimeConfiguration {
  const { productMedia: _media, staffCredentialRequestKeyFile: _credential, organizationMaintenance: _organization,
    catalogueMaintenance: _catalogue, paymentMaintenance: _payment, partyMaintenance: _party, staffMaintenance: _staff,
    productMaintenance: _product, ...base } = parseProductionRuntime35Configuration(input, privateStage);
  return parseProductionRuntimeConfiguration({ ...base, profile: 'source-confirmed-native-v1' }, privateStage);
}
export async function createProductionRuntime35ApplicationApi(input: unknown, driver?: PostgresPoolDriverFactory,
  staffCredentialRequestTag: CredentialRequestTag | null = null, capacityAdmission?: CapacityAdmission, capacityTarget?: CapacityRuntimeTarget,
  currentService?: Fresh35CurrentProductionServiceInput, generation?: ProductionGeneration): Promise<PostgresApplicationApi> {
  const config = parseProductionRuntime35Configuration(input);
  if (currentService !== undefined && config.profile !== 'source-confirmed-native-exact35-production-v2')
    throw new TypeError('Current service proof requires the production Exact35 profile');
  const options = productionApplicationOptions(productionRuntime35HostConfiguration(config), capacityAdmission);
  return createPostgresRuntime35ApplicationApi({ ...options, ...maintenanceOptions(config, staffCredentialRequestTag), documentCommands: ordinaryDocumentCommands(options) },
    driver, { ...config.productMedia, publicRoots: [config.assets.root] },
    config.profile === 'source-confirmed-native-exact35-production-v2'
      ? {...(capacityTarget?{capacityTarget}:{}),...(currentService?{currentService}:{}),...(generation?{generation}:{})} : undefined);
}

export async function createPrivateStageRuntime35ApplicationApi(input: unknown, capacityAdmission: CapacityAdmission): Promise<PostgresApplicationApi> {
  const config = parseProductionRuntime35Configuration(input, true);
  const options = productionApplicationOptions(productionRuntime35HostConfiguration(config, true), capacityAdmission, true);
  return createPostgresRuntime35ApplicationApi({ ...options, documentCommands: ordinaryDocumentCommands(options) },
    undefined, { ...config.productMedia, publicRoots: [config.assets.root] });
}

export async function createRoot645AcceptanceApplicationApi(input: unknown, capacityAdmission: CapacityAdmission,
  documentWorkCopy?: Root645DocumentWorkCopy): Promise<PostgresApplicationApi> {
  const mode = documentWorkCopy === undefined ? 'root645' : 'root645-documents';
  const config = parseProductionRuntime35Configuration(input, mode);
  const options = productionApplicationOptions(productionRuntime35HostConfiguration(config, mode), capacityAdmission, mode);
  return createPostgresRuntime35ApplicationApi({ ...options, documentCommands: ordinaryDocumentCommands(options) }, undefined,
    { ...config.productMedia, publicRoots: [config.assets.root] }, undefined, documentWorkCopy ?? 'root645');
}

/** Explicit in-process synthetic acceptance only. No production profile/CLI routing. */
export async function createSyntheticRuntime35ApplicationApi(input: unknown, driver: PostgresPoolDriverFactory | undefined,
  staffCredentialRequestTag: CredentialRequestTag | null, capacityAdmission: CapacityAdmission,
  capacityTarget: CapacityRuntimeTarget): Promise<PostgresApplicationApi> {
  const config = parseProductionRuntime35Configuration(input);
  if(config.profile !== 'source-confirmed-native-exact35-v1' || !capacityAdmission || !capacityTarget)
    throw new TypeError('Explicit isolated fresh35 configuration and real capacity required');
  const options = productionApplicationOptions(productionRuntime35HostConfiguration(config), capacityAdmission);
  return createPostgresSyntheticRuntime35ApplicationApi({...options, ...maintenanceOptions(config,staffCredentialRequestTag), documentCommands:ordinaryDocumentCommands(options)},
    driver, {...config.productMedia,publicRoots:[config.assets.root]},capacityTarget);
}

/** A single owned bounded pool is constructed inside the existing application
 * factory. All native facts/completeness checks run on the original command tx.
 * No fixtures, migrations, seeds, fake authentication or retry loop are composed. */
export async function createProductionApplicationApi(input: unknown, driver?: PostgresPoolDriverFactory,
  capacityAdmission?: CapacityAdmission): Promise<PostgresApplicationApi> {
  return createPostgresApplicationApi(productionApplicationOptions(input, capacityAdmission), driver);
}

/** Independent R1 successor. The old closed nine-field parser/factory/profile
 * above remain unchanged and reject this profile. No command enablement here. */
export interface ProductionRuntime26Configuration extends Omit<ProductionRuntimeConfiguration, "profile" | "documentCommands"> {
  readonly profile: "source-confirmed-native-exact26-r1-v1";
  readonly documentCommands: "DISABLED";
  readonly runtime26Review: { readonly reviewFile: string; readonly trustedReviewSha256: string };
  /** Approved v14 only: real committed CORE identity, supplied by the deployment owner. */
  readonly coreInitializationRead?: CommittedCoreReadBinding;
  readonly coreReadModules?: readonly CoreReadModule[];
  readonly organizationMaintenance?: true;
  readonly catalogueMaintenance?: true;
  readonly paymentMaintenance?: true;
  readonly partyMaintenance?: true;
  readonly productMaintenance?: true;
  readonly staffMaintenance?: true;
}
export function parseProductionRuntime26Configuration(input: unknown): ProductionRuntime26Configuration {
  const coreSelected = input !== null && typeof input === "object" && Object.hasOwn(input, "coreInitializationRead");
  const c = bag(input, ["schemaVersion", "profile", "documentCommands", "publicOrigin", "http", "assets", "build", "postgres", "authentication", "runtime26Review", ...(coreSelected ? ["coreInitializationRead"] : []), ...(input !== null && typeof input === "object" && Object.hasOwn(input, "organizationMaintenance") ? ["organizationMaintenance"] : []), ...(input !== null && typeof input === "object" && Object.hasOwn(input, "productMaintenance") ? ["productMaintenance"] : []), ...(input !== null && typeof input === "object" && Object.hasOwn(input, "staffMaintenance") ? ["staffMaintenance"] : []), ...(input !== null && typeof input === "object" && Object.hasOwn(input, "partyMaintenance") ? ["partyMaintenance"] : []), ...(input !== null && typeof input === "object" && Object.hasOwn(input, "paymentMaintenance") ? ["paymentMaintenance"] : []), ...(input !== null && typeof input === "object" && Object.hasOwn(input, "catalogueMaintenance") ? ["catalogueMaintenance"] : []), ...(input !== null && typeof input === "object" && Object.hasOwn(input, "coreReadModules") ? ["coreReadModules"] : []), ...(input !== null && typeof input === "object" && Object.hasOwn(input, "inventoryOutputSpool") ? ["inventoryOutputSpool"] : [])]);
  const review = bag(c.runtime26Review, ["reviewFile", "trustedReviewSha256"]);
  if (c.profile !== "source-confirmed-native-exact26-r1-v1" || c.documentCommands !== "DISABLED"
    || !text(review.reviewFile) || !path.isAbsolute(review.reviewFile) || path.resolve(review.reviewFile) !== review.reviewFile
    || typeof review.trustedReviewSha256 !== "string" || !/^[0-9a-f]{64}$/.test(review.trustedReviewSha256))
    throw new TypeError("Explicit exact26 R1 profile, disabled commands and closed independent review pin required");
  let coreInitializationRead: CommittedCoreReadBinding | undefined;
  if (coreSelected) {
    if (Object.hasOwn(c, "inventoryOutputSpool")) throw new TypeError("CORE settings profile does not mount inventory output");
    const core = bag(c.coreInitializationRead, ["profile", "batchId", "operationId", "coreSourceDigest"]);
    entityId("operation", core.batchId as string); entityId("operation", core.operationId as string);
    if (core.profile !== "COMMITTED_CORE_SETTINGS_V14" || typeof core.coreSourceDigest !== "string" || !/^[a-f0-9]{64}$/.test(core.coreSourceDigest))
      throw new TypeError("Exact committed CORE receipt, batch and input digest required");
    coreInitializationRead = structuredClone(core) as unknown as CommittedCoreReadBinding;
  }
  if (Object.hasOwn(c, "organizationMaintenance") && c.organizationMaintenance !== true) throw new TypeError("Explicit organization maintenance selection required");
  if (Object.hasOwn(c, "catalogueMaintenance") && c.catalogueMaintenance !== true) throw new TypeError("Explicit catalogue maintenance selection required");
  if (Object.hasOwn(c, "paymentMaintenance") && c.paymentMaintenance !== true) throw new TypeError("Explicit payment maintenance selection required");
  if (Object.hasOwn(c, "partyMaintenance") && c.partyMaintenance !== true) throw new TypeError("Explicit party maintenance selection required");
  if (Object.hasOwn(c, "staffMaintenance") && c.staffMaintenance !== true) throw new TypeError("Explicit staff maintenance selection required");
  if (Object.hasOwn(c, "productMaintenance") && c.productMaintenance !== true) throw new TypeError("Explicit product maintenance selection required");
  const coreReadModules = Object.hasOwn(c, "coreReadModules") ? checkedCoreReadModules(c.coreReadModules) : undefined;
  if (coreReadModules !== undefined && !coreSelected) throw new TypeError("CORE modules require the committed CORE profile");
  const { runtime26Review: _review, coreInitializationRead: _core, coreReadModules: _modules, organizationMaintenance: _organization, catalogueMaintenance: _catalogue, paymentMaintenance: _payment, partyMaintenance: _party, productMaintenance: _product, staffMaintenance: _staff, ...base } = c;
  const checked = parseProductionRuntimeConfiguration({ ...base, profile: "source-confirmed-native-v1" });
  return { ...checked, profile: "source-confirmed-native-exact26-r1-v1", documentCommands: "DISABLED",
    runtime26Review: { reviewFile: review.reviewFile, trustedReviewSha256: review.trustedReviewSha256 },
    ...(c.organizationMaintenance === true ? { organizationMaintenance: true as const } : {}),
    ...(c.catalogueMaintenance === true ? { catalogueMaintenance: true as const } : {}),
    ...(c.paymentMaintenance === true ? { paymentMaintenance: true as const } : {}),
    ...(c.partyMaintenance === true ? { partyMaintenance: true as const } : {}),
    ...(c.productMaintenance === true ? { productMaintenance: true as const } : {}),
    ...(c.staffMaintenance === true ? { staffMaintenance: true as const } : {}),
    ...(coreInitializationRead === undefined ? {} : { coreInitializationRead }), ...(coreReadModules === undefined ? {} : { coreReadModules }) };
}
/** Host-only adaptation after explicit successor validation. The metadata review
 * never enters public build/health output or the legacy application factory. */
export function productionRuntime26HostConfiguration(input: unknown): ProductionRuntimeConfiguration {
  const { runtime26Review: _review, coreInitializationRead: _core, coreReadModules: _modules, organizationMaintenance: _organization, catalogueMaintenance: _catalogue, paymentMaintenance: _payment, partyMaintenance: _party, productMaintenance: _product, staffMaintenance: _staff, ...base } = parseProductionRuntime26Configuration(input);
  return parseProductionRuntimeConfiguration({ ...base, profile: "source-confirmed-native-v1" });
}
type MaintenanceSelection = Pick<ProductionRuntime26Configuration,
  "organizationMaintenance" | "catalogueMaintenance" | "paymentMaintenance" | "partyMaintenance" | "staffMaintenance" | "productMaintenance">;
/** Same private opt-ins across original hosts; no JSON credential or ambient write grant. */
function maintenanceOptions(config: MaintenanceSelection, staffCredentialRequestTag: CredentialRequestTag | null) {
  if (staffCredentialRequestTag !== null && (typeof staffCredentialRequestTag !== "function" || config.staffMaintenance !== true))
    throw new TypeError("Stable staff credential capability requires explicit staff maintenance selection");
  return {
    ...(config.organizationMaintenance === true ? { organizationMaintenance: true as const } : {}),
    ...(config.catalogueMaintenance === true ? { catalogueMaintenance: true as const } : {}),
    ...(config.paymentMaintenance === true ? { paymentMaintenance: true as const } : {}),
    ...(config.partyMaintenance === true ? { partyMaintenance: true as const } : {}),
    ...(config.productMaintenance === true ? { productMaintenance: true as const } : {}),
    ...(config.staffMaintenance === true ? { staffMaintenance: { credentialRequestTag: staffCredentialRequestTag } } : {}) };
}
export async function createProductionRuntime26ApplicationApi(input: unknown, driver?: PostgresPoolDriverFactory,
  staffCredentialRequestTag: CredentialRequestTag | null = null, capacityAdmission?: CapacityAdmission): Promise<PostgresApplicationApi> {
  const config = parseProductionRuntime26Configuration(input);
  const options = { ...productionApplicationOptions(productionRuntime26HostConfiguration(config), capacityAdmission), ...maintenanceOptions(config, staffCredentialRequestTag) };
  if (config.coreInitializationRead !== undefined) {
    const { nativeReadExtensions: _extensions, currentForms: _forms, ...coreOptions } = options;
    return createPostgresRuntime26ApplicationApi({ ...coreOptions, coreInitializationRead: config.coreInitializationRead, ...(config.coreReadModules === undefined ? {} : { coreReadModules: config.coreReadModules }) }, config.runtime26Review, driver);
  }
  return createPostgresRuntime26ApplicationApi(options, config.runtime26Review, driver);
}

/** Explicit trusted host entry. The existing private R1 configuration is reused;
 * the separately supplied HISTORY authorization never comes from JSON/HTTP. */
export async function createProductionRuntime26HistoryRevisionApplicationApi(input: unknown,
  history: Runtime26HistoryRevisionConfiguration, driver?: PostgresPoolDriverFactory,
  staffCredentialRequestTag: CredentialRequestTag | null = null, capacityAdmission?: CapacityAdmission): Promise<PostgresApplicationApi> {
  const config = parseProductionRuntime26Configuration(input);
  if (config.coreInitializationRead !== undefined) throw new TypeError("CORE initialization does not enable historical document writes");
  return createPostgresRuntime26HistoryRevisionApplicationApi(
    { ...productionApplicationOptions(productionRuntime26HostConfiguration(config), capacityAdmission), ...maintenanceOptions(config, staffCredentialRequestTag) },
    config.runtime26Review, history, driver);
}

/** Explicit R2 command entry. Neither old19 nor R1 accepts these selectors. */
export interface ProductionRuntime26R2Configuration extends Omit<ProductionRuntimeConfiguration, "profile" | "documentCommands">, MaintenanceSelection {
  readonly profile: "source-confirmed-native-exact26-r2-v1";
  readonly documentCommands: "NATIVE_RUNTIME";
  readonly runtime26Review: ProductionRuntime26Configuration["runtime26Review"];
  readonly existingPreparation: { readonly sales: boolean; readonly transfers: boolean };
}
export function parseProductionRuntime26R2Configuration(input: unknown): ProductionRuntime26R2Configuration {
  const c = bag(input, ["schemaVersion", "profile", "documentCommands", "publicOrigin", "http", "assets", "build", "postgres", "authentication", "runtime26Review", "existingPreparation",
    ...(input !== null && typeof input === "object" ? ["organizationMaintenance", "catalogueMaintenance", "paymentMaintenance", "partyMaintenance", "staffMaintenance", "productMaintenance"].filter(key => Object.hasOwn(input, key)) : []),
    ...(input !== null && typeof input === "object" && Object.hasOwn(input, "inventoryOutputSpool") ? ["inventoryOutputSpool"] : [])]);
  const preparation = bag(c.existingPreparation, ["sales", "transfers"]);
  if (c.profile !== "source-confirmed-native-exact26-r2-v1" || c.documentCommands !== "NATIVE_RUNTIME"
    || typeof preparation.sales !== "boolean" || typeof preparation.transfers !== "boolean")
    throw new TypeError("Explicit R2 native commands and independent existing-preparation selectors required");
  const { existingPreparation: _preparation, ...metadata } = c;
  const checked = parseProductionRuntime26Configuration({ ...metadata, profile: "source-confirmed-native-exact26-r1-v1", documentCommands: "DISABLED" });
  return { ...checked, profile: "source-confirmed-native-exact26-r2-v1", documentCommands: "NATIVE_RUNTIME",
    existingPreparation: { sales: preparation.sales, transfers: preparation.transfers } };
}
export function productionRuntime26R2HostConfiguration(input: unknown): ProductionRuntimeConfiguration {
  const { runtime26Review: _review, existingPreparation: _preparation,
    organizationMaintenance: _organization, catalogueMaintenance: _catalogue, paymentMaintenance: _payment, partyMaintenance: _party, staffMaintenance: _staff, productMaintenance: _product,
    ...base } = parseProductionRuntime26R2Configuration(input);
  return parseProductionRuntimeConfiguration({ ...base, profile: "source-confirmed-native-v1" });
}
export async function createProductionRuntime26R2ApplicationApi(input: unknown, driver?: PostgresPoolDriverFactory,
  staffCredentialRequestTag: CredentialRequestTag | null = null, history?: Runtime26HistoryRevisionConfiguration,
  capacityAdmission?: CapacityAdmission): Promise<PostgresApplicationApi> {
  const config = parseProductionRuntime26R2Configuration(input);
  return createPostgresRuntime26DocumentApplicationApi(
    { ...productionApplicationOptions(productionRuntime26R2HostConfiguration(config), capacityAdmission), ...maintenanceOptions(config, staffCredentialRequestTag) },
    config.runtime26Review, config.existingPreparation, driver, history);
}

/** R3 uses the original media implementation with an explicit private root.
 * R1/R2 remain closed to these media fields; private maintenance opt-ins do not provide a stage. */
export interface ProductionRuntime26R3Configuration extends Omit<ProductionRuntime26R2Configuration, "profile"> {
  readonly profile: "source-confirmed-native-exact26-r3-v1";
  readonly staffCredentialRequestKeyFile?: string;
  readonly productMedia: { readonly root: string; readonly rootKey: string };
}
export function parseProductionRuntime26R3Configuration(input: unknown): ProductionRuntime26R3Configuration {
  const c = bag(input, ["schemaVersion", "profile", "documentCommands", "publicOrigin", "http", "assets", "build", "postgres", "authentication", "runtime26Review", "existingPreparation", "productMedia",
    ...(input !== null && typeof input === "object" && Object.hasOwn(input,"staffCredentialRequestKeyFile") ? ["staffCredentialRequestKeyFile"] : []),
    ...(input !== null && typeof input === "object" ? ["organizationMaintenance", "catalogueMaintenance", "paymentMaintenance", "partyMaintenance", "staffMaintenance", "productMaintenance"].filter(key => Object.hasOwn(input, key)) : []), ...(input !== null && typeof input === "object" && Object.hasOwn(input, "inventoryOutputSpool") ? ["inventoryOutputSpool"] : [])]);
  const media = bag(c.productMedia, ["root", "rootKey"]);
  if (c.profile !== "source-confirmed-native-exact26-r3-v1" || !text(media.root) || !path.isAbsolute(media.root)
    || path.resolve(media.root) !== media.root || typeof media.rootKey !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(media.rootKey))
    throw new TypeError("Explicit R3 private product media root and key required");
  if (Object.hasOwn(c,"staffCredentialRequestKeyFile") && (c.staffMaintenance !== true || !text(c.staffCredentialRequestKeyFile)
    || !path.isAbsolute(c.staffCredentialRequestKeyFile) || path.resolve(c.staffCredentialRequestKeyFile) !== c.staffCredentialRequestKeyFile))
    throw new TypeError("Explicit staff-selected canonical private credential file required");
  const { productMedia: _media, staffCredentialRequestKeyFile: _credentialFile, ...base } = c;
  const checked = parseProductionRuntime26R2Configuration({ ...base, profile: "source-confirmed-native-exact26-r2-v1" });
  return { ...checked, profile: "source-confirmed-native-exact26-r3-v1", productMedia: { root: media.root, rootKey: media.rootKey },
    ...(Object.hasOwn(c,"staffCredentialRequestKeyFile") ? {staffCredentialRequestKeyFile:c.staffCredentialRequestKeyFile as string} : {}) };
}
export function productionRuntime26R3HostConfiguration(input: unknown): ProductionRuntimeConfiguration {
  const { productMedia: _media, staffCredentialRequestKeyFile: _credentialFile, ...base } = parseProductionRuntime26R3Configuration(input);
  return productionRuntime26R2HostConfiguration({ ...base, profile: "source-confirmed-native-exact26-r2-v1" });
}
export async function createProductionRuntime26R3ApplicationApi(input: unknown, driver?: PostgresPoolDriverFactory,
  staffCredentialRequestTag: CredentialRequestTag | null = null, history?: Runtime26HistoryRevisionConfiguration,
  capacityAdmission?: CapacityAdmission): Promise<PostgresApplicationApi> {
  const config = parseProductionRuntime26R3Configuration(input);
  return createPostgresRuntime26MediaApplicationApi({ ...productionApplicationOptions(productionRuntime26R3HostConfiguration(config), capacityAdmission), ...maintenanceOptions(config, staffCredentialRequestTag) },
    config.runtime26Review, config.existingPreparation, { ...config.productMedia, publicRoots: [config.assets.root] }, driver, history);
}

/** Complete explicitly selected production successor. Existing R1/R2/R3 selectors
 * remain closed; capacity is a separate explicit host resource. The original historical write provider is built only
 * inside the owned application pool, never from JSON functions or LIVE policy. */
export async function createProductionRuntime26FullApplicationApi(input: unknown, driver?: PostgresPoolDriverFactory,
  staffCredentialRequestTag: CredentialRequestTag | null = null, capacityAdmission?: CapacityAdmission): Promise<PostgresApplicationApi> {
  return createProductionRuntime26R3ApplicationApi(input, driver, staffCredentialRequestTag,
    { profile: "SOURCE_CONFIRMED_HISTORY_REVISION_V16" }, capacityAdmission);
}
