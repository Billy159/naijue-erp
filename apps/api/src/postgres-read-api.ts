import { verifyRoot645Database, type Root645DocumentWorkCopy } from './root645-acceptance.ts';
import { ordinarySalesRules } from "../../../packages/application/src/native-sales-preparation.ts";
import { ordinaryTransferReferences } from "../../../packages/application/src/native-transfer-preparation.ts";
import {productionAdmissionReason,type ProductionGeneration} from './production-generation.ts';
import {createAccountMaintenanceHttpPlugin} from './account-maintenance-http.ts';
import {PostgresAccountMaintenanceUnitOfWork} from '../../../adapters/postgres/src/account-maintenance-store.ts';
import type {Fresh35CurrentProductionServiceInput,Fresh35OrdinaryAdmissionV2} from '../../../tools/unified-import/fresh35-host-session.mjs';
import type {Runtime27Admission35Hooks} from '../../../adapters/postgres/src/runtime27-command-issuer.ts';
import type {CapacityRuntimeTarget} from './capacity-runtime-probe.ts';
import { Ordinary27ProductWarehouseStockReader } from '../../../adapters/postgres/src/ordinary27-product-warehouse-stock-reader.ts';
import { createOrdinary27ProductCapacityFactory } from '../../../adapters/postgres/src/ordinary27-product-capacity.ts';
import { createRuntime27CommandIssuer, createRuntime27MaintenanceCapabilities } from '../../../adapters/postgres/src/runtime27-command-issuer.ts';
import { createStandard27BarcodeReadHost } from '../../../adapters/postgres/src/standard27-barcode-read-host.ts';
import type { Barcode27ReviewedHostPins } from '../../../adapters/postgres/src/standard27-barcode-read-host.ts';
import type { CurrentFormHttpOptions } from './current-form-http.ts';
import { installRequestDiagnostics, observeInventoryPageCheck, observeInventoryQueryProgress, observeRequestStage, requestDiagnostic } from './request-diagnostics.ts';
import { assertStaffCreateReadPermissionAdmission } from './staff-create-read-permission-admission.ts';
import { acquireReadClient, awaitRead } from '../../../packages/application/src/read-resource.ts';
import { validateCoreSourceMembers } from "../../../packages/application/src/inventory-cutoff-import.ts";
import type { CoreSourceMembers } from "../../../packages/application/src/inventory-cutoff-import.ts";
import type { NativeRuntime26Capability } from "../../../packages/application/src/native-import-schema-contract.ts";
import { createMaintainedCatalogue26TransactionProof } from '../../../adapters/postgres/src/catalogue-completeness.ts';
import type { ProductCapacityFactory } from '../../../adapters/postgres/src/product-maintenance-store.ts';
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createSettingsAuditHttpPlugin } from "./settings-audit-http.ts";
import { PostgresSettingsAuditUnitOfWork } from "../../../adapters/postgres/src/settings-audit-reader.ts";
import type { SettingsAuditCoreReadCapability } from "../../../adapters/postgres/src/settings-audit-reader.ts";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import { isAbsolute, resolve } from "node:path";
import { BoundedPostgresPool } from "../../../adapters/postgres/src/bounded-pool.ts";
import type { BoundedPostgresConfig, PostgresPoolDriverFactory } from "../../../adapters/postgres/src/bounded-pool.ts";
import { PostgresAuthenticationStore } from "../../../adapters/postgres/src/auth-store.ts";
import { PostgresInventoryQueryReader } from "../../../adapters/postgres/src/inventory-query-reader.ts";
import { PostgresInventoryLedgerQueryReader } from "../../../adapters/postgres/src/inventory-ledger-query-reader.ts";
import { PostgresProductQueryReader } from "../../../adapters/postgres/src/product-query-reader.ts";
import { PostgresCurrentFormReader } from "../../../adapters/postgres/src/current-form-reader.ts";
import { createSourceConfirmedPostgresReadAuthorization } from "../../../adapters/postgres/src/source-confirmed-read-authorization.ts";
import type { InventoryQueryAuthorization } from "../../../packages/application/src/inventory-query-contracts.ts";
import type { SalesQueryAuthorization } from "../../../packages/application/src/sales-query-ports.ts";
import type { TransferQueryAuthorization } from "../../../packages/application/src/transfer-query-ports.ts";
import type { CurrentFormAuthorization } from "../../../packages/application/src/current-form-ports.ts";
import { createSourceConfirmedTransferQueryAuthorization } from "../../../packages/application/src/transfer-query-service.ts";
import type { ControlledProductMedia, ProductQueryAuthorization } from "../../../packages/application/src/product-query-ports.ts";
import type { AuthenticationPolicy } from "../../../packages/authentication/src/ports.ts";
import { createAuthenticationService } from "../../../packages/authentication/src/service.ts";
import { createNodeScryptPasswords, isNodeScryptPasswordHash, NODE_SCRYPT_DUMMY_HASH } from "../../../packages/authentication/src/passwords.ts";
import { createNodeMigratedLegacyPasswords, isNodeMigratedPasswordHash } from "../../../packages/authentication/src/legacy-passwords.ts";
import { createAuthenticationPasswordWork, gatePasswordCodec } from '../../../packages/authentication/src/password-work-gate.ts';
import type { PasswordWorkGate } from '../../../packages/authentication/src/password-work-gate.ts';
import type { LoginAdmission } from './login-admission.ts';
import { createAuthenticationHttpPlugin, createSalesSessionAuthenticator } from "./authentication.ts";
import { createTransferSessionAuthenticator } from "./transfer-authentication.ts";
import { createInventoryHttpPlugin } from "./inventory-http.ts";
import type { InventoryOutputSpoolOptions } from "./inventory-http.ts";
import { createInventoryLedgerQueryHttpPlugin } from "./inventory-ledger-query-http.ts";
import { registerDocumentQueryRoutes } from "./register-document-query-routes.ts";
import { createProductQueryHttpPlugin } from "./product-query-http.ts";
import { createCurrentFormHttpPlugin } from "./current-form-http.ts";
import { createAuthenticatedDocumentCommandsPlugin } from "./authenticated-document-commands.ts";
import { createStoreSettingsReadHttpPlugin } from "./store-settings-read-http.ts";
import { PostgresStoreSettingsReadReader } from "../../../adapters/postgres/src/store-settings-read-reader.ts";
import type { PublishedDocumentAnchorProfile } from '../../../adapters/postgres/src/published-document-inventory-anchor-reader.ts';
import { PostgresSalesUnitOfWork } from "../../../adapters/postgres/src/sales-unit-of-work.ts";
import type { PgSalesPool } from "../../../adapters/postgres/src/sales-unit-of-work.ts";
import { PostgresTransferUnitOfWork } from "../../../adapters/postgres/src/transfer-unit-of-work.ts";
import type { NativeCatalogueCompletenessVerifier } from "../../../adapters/postgres/src/sales-native-facts.ts";
import type { SalesDependencies } from "../../../packages/application/src/ports.ts";
import type { TransferDependencies } from "../../../packages/application/src/transfer-ports.ts";
import type { StoreSettingsReadAuthorization, StoreSettingsCoreReadCapability, StoreSettingsScope } from "../../../packages/application/src/store-settings-read-ports.ts";
import type { ProductManagementQueryAuthorization } from "../../../packages/application/src/product-management-query-ports.ts";
import type { CatalogueSettingsReadAuthorization } from "../../../packages/application/src/catalogue-settings-read-ports.ts";
import type { DictionaryReadAuthorization } from "../../../packages/application/src/dictionary-read-ports.ts";
import { PostgresProductManagementQueryReader } from "../../../adapters/postgres/src/product-management-query-reader.ts";
import { PostgresCatalogueSettingsReadReader, type CatalogueSettingsCoreReadCapability } from "../../../adapters/postgres/src/catalogue-settings-read-reader.ts";
import { PostgresDictionaryReadReader } from "../../../adapters/postgres/src/dictionary-read-reader.ts";
import { createProductManagementQueryHttpPlugin } from "./product-management-query-http.ts";
import { createCatalogueSettingsReadHttpPlugin } from "./catalogue-settings-read-http.ts";
import { createDictionaryReadHttpPlugin } from "./dictionary-read-http.ts";
import type { PartyReadAuthorization } from "../../../packages/application/src/party-read-ports.ts";
import { PostgresPartyReadReader, type PartyCoreReadCapability } from "../../../adapters/postgres/src/party-read-reader.ts";
import { createPartyReadHttpPlugin } from "./party-read-http.ts";
import { createPartySessionAuthenticator } from "./party-authentication.ts";
import { createPartyMaintenanceHttpPlugin } from "./party-maintenance-http.ts";
import { PostgresPartyUnitOfWork } from "../../../adapters/postgres/src/party-maintenance-store.ts";
import { createSourcePartyAuthorization } from "../../../packages/application/src/party-maintenance-policy.ts";
import { createApprovedPartyCodeAllocator } from "../../../packages/application/src/party-numbering.ts";
import type { ImportedHistoryReadAuthorization } from "../../../packages/application/src/imported-history-query-ports.ts";
import type { HistoryRevisionDependencies } from "../../../packages/application/src/history-revision-contracts.ts";
import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
import type { PgReadAuthorizationPool } from "../../../adapters/postgres/src/source-confirmed-read-authorization.ts";
import type { ProductDetailsQueryAuthorization } from "../../../packages/application/src/product-details-query-ports.ts";
import { createProductDetailsQueryHttpPlugin } from "./product-details-query-http.ts";
import { PostgresProductDetailsQueryReader } from "../../../adapters/postgres/src/product-details-query-reader.ts";
import { PostgresProductWarehouseStockReader } from "../../../adapters/postgres/src/product-warehouse-stock-reader.ts";
import { PostgresMaintenanceCommandUnitOfWork, maintenanceContextClient } from "../../../adapters/postgres/src/maintenance-command-unit-of-work.ts";
import { PostgresCatalogueMaintenanceUnitOfWork } from "../../../adapters/postgres/src/catalogue-maintenance-store.ts";
import { createCatalogueMaintenanceHttpPlugin } from "./catalogue-maintenance-http.ts";
import { PostgresPaymentMaintenanceUnitOfWork } from "../../../adapters/postgres/src/payment-maintenance-store.ts";
import { createPaymentMaintenanceHttpPlugin } from "./payment-maintenance-http.ts";
import { PostgresStaffMaintenanceUnitOfWork } from "../../../adapters/postgres/src/staff-maintenance-store.ts";
import { createStaffMaintenanceHttpPlugin } from "./staff-maintenance-http.ts";
import type { CredentialRequestTag } from "../../../packages/application/src/maintenance-commit-ports.ts";
import { PostgresOrganizationMaintenanceUnitOfWork, PostgresOrganizationMaintenanceReadUnitOfWork, type OrganizationCoreReadCapability } from "../../../adapters/postgres/src/organization-maintenance-store.ts";
import { createOrganizationMaintenanceHttpPlugin, createOrganizationMaintenanceReadHttpPlugin } from "./organization-maintenance-http.ts";
import { PrivateProductMediaStage } from "../../../adapters/media/src/product-media-stage.ts";
import { PrivateControlledProductMedia } from "../../../adapters/media/src/controlled-product-media.ts";
import { SharpProductImageCodec } from "../../../adapters/media/src/sharp-product-image-codec.ts";
import { PostgresProductMaintenanceUnitOfWork } from "../../../adapters/postgres/src/product-maintenance-store.ts";
import { authorizeProductMaintenance } from "../../../packages/application/src/product-maintenance-authorization.ts";
import { activeProductRead } from "../../../packages/application/src/product-query-validation.ts";
import type { ProductMaintenanceTransaction, ProductMaintenanceUnitOfWork } from "../../../packages/application/src/product-maintenance-ports.ts";
import { createProductMaintenanceHttpPlugin } from "./product-maintenance-http.ts";
import { createProductMediaHttpPlugin } from "./product-media-http.ts";
import type { CapacityAdmission } from './capacity-admission.ts';
import {captureCapacityRuntimePoolBinder} from './capacity-runtime-probe.ts';

export interface PostgresReadApiExplicitAuthorization {
  readonly mode?: never;
  readonly inventory: InventoryQueryAuthorization;
  readonly sales: SalesQueryAuthorization;
  readonly transfers: TransferQueryAuthorization;
  readonly products: ProductQueryAuthorization;
}
export interface PostgresReadApiNativeAuthorization {
  readonly mode: "source-confirmed-native";
  readonly inventory?: never;
  readonly sales?: never;
  readonly transfers?: never;
  readonly products?: never;
}
export type PostgresReadApiAuthorization = PostgresReadApiExplicitAuthorization | PostgresReadApiNativeAuthorization;

export interface PostgresReadApiOptions {
  /** Explicit singleton supplied by the trusted host; no default probe, capacity window or byte budget. Required by active assembly. */
  readonly capacityAdmission?: CapacityAdmission;
  /** Trusted host-only private output resources; absence keeps output unavailable. */
  readonly inventoryOutputSpool?: InventoryOutputSpoolOptions;
  /** Explicit target, TLS choice and finite resource settings; never URI/env/pgpass discovery. */
  readonly postgres: BoundedPostgresConfig;
  readonly authentication: {
    readonly trustedOrigin: string;
    readonly now: () => string;
    readonly policy: AuthenticationPolicy;
    /** Trusted host opt-in only; absent keeps the original scrypt-only codec. */
    readonly credentialCompatibility?: "legacy-pbkdf2-v1";
    /** Explicit shared instance resources; optional in the legacy configuration type, required before constructing any active API. */
    readonly work?: { readonly passwordGate: PasswordWorkGate; readonly loginAdmission: LoginAdmission };
  };
  /** Trusted host-only selection: explicit providers OR the closed source-confirmed native profile.
   * No default, mixed overrides, request-selected mode, invented or widened hall grants. */
  readonly authorization: PostgresReadApiAuthorization;
  /** Required explicit availability. null keeps existing media-unavailable failures honest. */
  readonly productMedia: ControlledProductMedia | null;
  /** Separate trusted opt-in: absence (including native profile alone) installs no CURRENT routes.
   * Proposals only; grants never enable commands or create a listener. */
  readonly currentForms?: { readonly authorization: CurrentFormAuthorization };
}
/** Concrete assembly only: one proof per ORIGINAL active maintenance callback, no pool lease or request cache. */
export function createSourceConfirmedProductCapacityFactory(pool: PgSalesPool, runtime: NativeRuntime26Capability): ProductCapacityFactory {
  return context => {
    const client = maintenanceContextClient(context, pool);
    const active = () => { requireDomain(maintenanceContextClient(context, pool) === client, 'TRANSACTION_SCOPE', 'Original product capacity client required'); };
    const proof = createMaintainedCatalogue26TransactionProof(client, runtime, active);
    return async completion => { active(); await proof.assertPendingCapacity(completion); active(); };
  };
}
export interface PostgresReadApi {
  /** Ready for inject or an explicitly configured host. Never listening on return. */
  readonly app: FastifyInstance;
  /** Delegates to Fastify shutdown, then disposes this API's one owned bounded pool. */
  close(): Promise<void>;
  readonly postgresBackgroundFailureCount: number;
  /** Fresh original-issuer admission; false for legacy/unverified dependencies and closing APIs. */
  readiness?(signal?: AbortSignal): Promise<boolean>;
}
export interface PostgresApplicationApi extends PostgresReadApi { readonly trustedOrigin: string }
export interface PostgresDocumentCommandsCapability {
  readonly sales: Omit<SalesDependencies, "unitOfWork" | "now">;
  readonly transfers: Omit<TransferDependencies, "unitOfWork" | "now">;
  readonly catalogueCompleteness?: NativeCatalogueCompletenessVerifier;
  readonly nativeManualSalesPreparation: true;
  readonly nativeManualTransferPreparation: true;
}
export interface CommittedCoreReadBinding {
  readonly profile: "COMMITTED_CORE_SETTINGS_V14"; readonly batchId: string; readonly operationId: string; readonly coreSourceDigest: string;
}
export type CoreReadModule = "organization" | "customers" | "catalogue";
export function checkedCoreReadModules(value: unknown): readonly CoreReadModule[] {
  if (!Array.isArray(value) || new Set(value).size !== value.length || value.some(v => !["organization", "customers", "catalogue"].includes(v))) throw new TypeError("Explicit CORE read modules required");
  return Object.freeze([...value]) as readonly CoreReadModule[];
}
export interface PostgresApplicationApiOptions extends PostgresReadApiOptions {
  readonly coreInitializationRead?: CommittedCoreReadBinding;
  readonly coreReadModules?: readonly CoreReadModule[];
  /** Host-only write opt-in; requires a separately reviewed PRODUCT_MAINTENANCE purpose. */
  readonly organizationMaintenance?: true;
  readonly catalogueMaintenance?: true;
  readonly paymentMaintenance?: true;
  readonly partyMaintenance?: true;
  readonly productMaintenance?: true;
  /** Stable private tag capability only; null honestly disables password-dependent branches. */
  readonly staffMaintenance?: { readonly credentialRequestTag: CredentialRequestTag | null };
  /** Closed trusted production selector. It installs independently defined read
   * policies below, never commands or a fallback from LIVE to HISTORY. */
  readonly nativeReadExtensions?: { readonly profile: "source-confirmed-r1-v1" };
  readonly documentCommands?: PostgresDocumentCommandsCapability;
  readonly storeSettingsRead?: { readonly authorization: StoreSettingsReadAuthorization };
  readonly productManagementRead?: { readonly authorization: ProductManagementQueryAuthorization };
  readonly catalogueSettingsRead?: { readonly authorization: CatalogueSettingsReadAuthorization };
  readonly dictionaryRead?: { readonly authorization: DictionaryReadAuthorization };
  readonly partyRead?: { readonly authorization: PartyReadAuthorization };
  /** Explicit historical policy only. Native/LIVE authorization never enables this dataset. */
  readonly importedHistoryRead?: { readonly authorization: ImportedHistoryReadAuthorization };
}
type ApplicationCapabilities = { readonly coreReadModules: readonly CoreReadModule[]; readonly coreInitializationRead: CommittedCoreReadBinding | null; readonly commands: PostgresDocumentCommandsCapability | null;
  readonly organizationMaintenance: boolean;
  readonly catalogueMaintenance: boolean;
  readonly paymentMaintenance: boolean;
  readonly partyMaintenance: boolean;
  readonly productMaintenance: boolean;
  readonly staffMaintenance: { readonly credentialRequestTag: CredentialRequestTag | null } | null;
  readonly nativeReadExtensions: boolean;
  readonly settings: StoreSettingsReadAuthorization | null;
  readonly productManagement: ProductManagementQueryAuthorization | null;
  readonly catalogueSettings: CatalogueSettingsReadAuthorization | null;
  readonly dictionary: DictionaryReadAuthorization | null;
  readonly party: PartyReadAuthorization | null;
  readonly importedHistory: ImportedHistoryReadAuthorization | null };
function ownData(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  if (!descriptor || !("value" in descriptor)) throw new TypeError("Application capabilities require own data properties");
  return descriptor.value;
}
function exactBag(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    || Reflect.ownKeys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value, k)))
    throw new TypeError("Application capability has missing or unknown fields");
  return Object.fromEntries(keys.map(k => [k, ownData(value, k)]));
}
function method<T extends (...args: never[]) => unknown>(value: unknown, name: string): T {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Explicit application provider required");
  let current: object | null = value;
  while (current && current !== Object.prototype) {
    const descriptor = Object.getOwnPropertyDescriptor(current, name);
    if (descriptor) {
      if (!("value" in descriptor) || typeof descriptor.value !== "function") throw new TypeError("Application provider method must be a data function");
      return descriptor.value.bind(value) as T;
    }
    current = Object.getPrototypeOf(current) as object | null;
  }
  throw new TypeError("Complete application provider methods required");
}
function checkedApplicationCapabilities(options: PostgresApplicationApiOptions, ordinary27 = false): ApplicationCapabilities {
  const organizationMaintenance = "organizationMaintenance" in options;
  if (organizationMaintenance && ownData(options, "organizationMaintenance") !== true) throw new TypeError("Explicit organization maintenance selection required");
  const catalogueMaintenance = "catalogueMaintenance" in options;
  if (catalogueMaintenance && ownData(options, "catalogueMaintenance") !== true) throw new TypeError("Explicit catalogue maintenance selection required");
  const paymentMaintenance = "paymentMaintenance" in options;
  if (paymentMaintenance && ownData(options, "paymentMaintenance") !== true) throw new TypeError("Explicit payment maintenance selection required");
  const partyMaintenance = "partyMaintenance" in options;
  if (partyMaintenance && ownData(options, "partyMaintenance") !== true) throw new TypeError("Explicit party maintenance selection required");
  const productMaintenance = "productMaintenance" in options;
  if (productMaintenance && ownData(options, "productMaintenance") !== true) throw new TypeError("Explicit product maintenance selection required");
  let staffMaintenance: ApplicationCapabilities["staffMaintenance"] = null;
  if ("staffMaintenance" in options) {
    const selected = exactBag(ownData(options, "staffMaintenance"), ["credentialRequestTag"]);
    if (selected.credentialRequestTag !== null && typeof selected.credentialRequestTag !== "function") throw new TypeError("Explicit stable credential tag capability or null required");
    staffMaintenance = Object.freeze({ credentialRequestTag: selected.credentialRequestTag as CredentialRequestTag | null });
  }
  let coreInitializationRead: CommittedCoreReadBinding | null = null;
  if ("coreInitializationRead" in options) {
    const core = exactBag(ownData(options, "coreInitializationRead"), ["profile", "batchId", "operationId", "coreSourceDigest"]);
    entityId("operation", core.batchId as string); entityId("operation", core.operationId as string);
    if (core.profile !== "COMMITTED_CORE_SETTINGS_V14" || typeof core.coreSourceDigest !== "string" || !/^[a-f0-9]{64}$/.test(core.coreSourceDigest)
      || options.authorization.mode !== "source-confirmed-native" || options.productMedia !== null
      || ["inventoryOutputSpool", "nativeReadExtensions", "documentCommands", "currentForms", "storeSettingsRead", "productManagementRead", "catalogueSettingsRead", "dictionaryRead", "partyRead", "importedHistoryRead"].some(k => k in options))
      throw new TypeError("CORE host mounts only original authentication and exact committed member settings reads");
    coreInitializationRead = Object.freeze(core as unknown as CommittedCoreReadBinding);
  }
  const coreReadModules = "coreReadModules" in options ? checkedCoreReadModules(ownData(options, "coreReadModules")) : [];
  if ("coreReadModules" in options && coreInitializationRead === null) throw new TypeError("CORE read modules require an exact committed CORE binding");
  const nativeReadExtensions = "nativeReadExtensions" in options;
  if (nativeReadExtensions) {
    const extension = exactBag(ownData(options, "nativeReadExtensions"), ["profile"]);
    if (extension.profile !== "source-confirmed-r1-v1" || options.authorization?.mode !== "source-confirmed-native"
      || ["storeSettingsRead", "productManagementRead", "catalogueSettingsRead", "dictionaryRead", "partyRead", "importedHistoryRead"].some(k => k in options))
      throw new TypeError("Native read extensions require only their exact trusted profile and native identity policy");
  }
  let commands: PostgresDocumentCommandsCapability | null = null, settings: StoreSettingsReadAuthorization | null = null;
  let productManagement: ProductManagementQueryAuthorization | null = null,
    catalogueSettings: CatalogueSettingsReadAuthorization | null = null, dictionary: DictionaryReadAuthorization | null = null,
    party: PartyReadAuthorization | null = null, importedHistory: ImportedHistoryReadAuthorization | null = null;
  if ("documentCommands" in options) {
    const bag = exactBag(ownData(options, "documentCommands"), ordinary27 ? ["sales", "transfers", "nativeManualSalesPreparation", "nativeManualTransferPreparation"] : ["sales", "transfers", "catalogueCompleteness", "nativeManualSalesPreparation", "nativeManualTransferPreparation"]);
    if (bag.nativeManualSalesPreparation !== true || bag.nativeManualTransferPreparation !== true)
      throw new TypeError("Application commands require explicit native preparation for both document types");
    const sales = exactBag(bag.sales, ["rules", "authorization", "newId"]), transfers = exactBag(bag.transfers, ["references", "authorization", "newId"]);
    // These two frozen native providers are already complete. Preserve their identity
    // through host validation; capture and bind every other provider as before.
    const salesRules = ordinary27 && sales.rules === ordinarySalesRules ? ordinarySalesRules : Object.freeze({
      assertDraftChange: method<SalesDependencies["rules"]["assertDraftChange"]>(sales.rules, "assertDraftChange"),
      assertReferencesAndEconomics: method<SalesDependencies["rules"]["assertReferencesAndEconomics"]>(sales.rules, "assertReferencesAndEconomics"),
      inventoryDelta: method<SalesDependencies["rules"]["inventoryDelta"]>(sales.rules, "inventoryDelta"),
    });
    commands = Object.freeze({ sales: Object.freeze({ rules: salesRules,
      authorization: Object.freeze({ assertAllowed: method<SalesDependencies["authorization"]["assertAllowed"]>(sales.authorization, "assertAllowed") }),
      newId: method<SalesDependencies["newId"]>(bag.sales, "newId") }),
      transfers: Object.freeze({ references: ordinary27 && transfers.references === ordinaryTransferReferences
        ? ordinaryTransferReferences
        : Object.freeze({ assertValid: method<TransferDependencies["references"]["assertValid"]>(transfers.references, "assertValid") }),
        authorization: Object.freeze({ assertAllowed: method<TransferDependencies["authorization"]["assertAllowed"]>(transfers.authorization, "assertAllowed") }),
        newId: method<TransferDependencies["newId"]>(bag.transfers, "newId") }),
      ...(ordinary27 ? {} : { catalogueCompleteness: Object.freeze({ assertComplete: method<NativeCatalogueCompletenessVerifier["assertComplete"]>(bag.catalogueCompleteness, "assertComplete") }) }),
      nativeManualSalesPreparation: true, nativeManualTransferPreparation: true });
  }
  if ("storeSettingsRead" in options) {
    const bag = exactBag(ownData(options, "storeSettingsRead"), ["authorization"]);
    settings = Object.freeze({ authorize: method<StoreSettingsReadAuthorization["authorize"]>(bag.authorization, "authorize") });
  }
  if ("productManagementRead" in options) {
    const bag = exactBag(ownData(options, "productManagementRead"), ["authorization"]);
    productManagement = Object.freeze({ authorize: method<ProductManagementQueryAuthorization["authorize"]>(bag.authorization, "authorize") });
  }
  if ("catalogueSettingsRead" in options) {
    const bag = exactBag(ownData(options, "catalogueSettingsRead"), ["authorization"]);
    catalogueSettings = Object.freeze({ authorize: method<CatalogueSettingsReadAuthorization["authorize"]>(bag.authorization, "authorize") });
  }
  if ("dictionaryRead" in options) {
    const bag = exactBag(ownData(options, "dictionaryRead"), ["authorization"]);
    dictionary = Object.freeze({ authorize: method<DictionaryReadAuthorization["authorize"]>(bag.authorization, "authorize") });
  }
  if ("partyRead" in options) {
    const bag = exactBag(ownData(options, "partyRead"), ["authorization"]);
    party = Object.freeze({ authorize: method<PartyReadAuthorization["authorize"]>(bag.authorization, "authorize") });
  }
  if ("importedHistoryRead" in options) {
    const bag = exactBag(ownData(options, "importedHistoryRead"), ["authorization"]);
    importedHistory = Object.freeze({ authorize: method<ImportedHistoryReadAuthorization["authorize"]>(bag.authorization, "authorize") });
  }
  return Object.freeze({ coreInitializationRead, coreReadModules, organizationMaintenance, catalogueMaintenance, paymentMaintenance, partyMaintenance, productMaintenance, staffMaintenance, commands, nativeReadExtensions, settings, productManagement, catalogueSettings, dictionary, party, importedHistory });
}

export interface SourceConfirmedApplicationReadAuthorization {
  readonly settings: StoreSettingsReadAuthorization; readonly productManagement: ProductManagementQueryAuthorization;
  readonly catalogueSettings: CatalogueSettingsReadAuthorization; readonly dictionary: DictionaryReadAuthorization;
  readonly party: PartyReadAuthorization; readonly importedHistory: ImportedHistoryReadAuthorization;
  readonly productDetails: ProductDetailsQueryAuthorization;
}
/** Explicit operation policies, based on formal server/security/policies.ts:
 * party directories and supplier candidates=>ADMIN/WAREHOUSE, customer candidates=>all current roles,
 * productMasters.list/barcodes.scheme=>all, products.list/detail and inventory
 * =>all. Each tab/directory/HISTORY grant is constructed separately here.
 * HISTORY sales uses exact current hall; restricted transfer remains closed. */
export function createSourceConfirmedApplicationReadAuthorization(pool: PgReadAuthorizationPool): SourceConfirmedApplicationReadAuthorization {
  if (typeof pool?.connect !== "function") throw new TypeError("Explicit shared native read pool required");
  const allowed = (condition: unknown): void => requireDomain(condition, "FORBIDDEN", "Current native read authority unavailable");
  async function current(actor: ActorContext, signal: AbortSignal): Promise<"ADMIN" | "WAREHOUSE" | "SALESPERSON"> {
    allowed(!signal.aborted); entityId("account", actor.accountId); if (actor.hallId !== null) entityId("hall", actor.hallId);
    const cancelled = () => new Error("Current read authority check cancelled");
    const client = await acquireReadClient(pool, signal, cancelled); let released = false;
    const release = (error?: Error) => { if (!released) { released = true; client.release(error); } };
    try {
      allowed(!signal.aborted);
      const rows = (await awaitRead(client.query(`/* application-read:identity */ SELECT a.id account_id,a.staff_id,a.login_enabled,
        s.role,s.employment_status,s.hall_id,h.id native_hall_id,h.enabled hall_enabled
        FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id=a.staff_id
        LEFT JOIN naijue_erp.hall h ON h.id=s.hall_id WHERE a.id=$1::uuid LIMIT 2`, [actor.accountId]), signal, cancelled, () => release(cancelled()))).rows;
      allowed(!signal.aborted && rows.length === 1); const row = rows[0]!;
      allowed(row.account_id === actor.accountId && typeof row.staff_id === "string" && row.login_enabled === true
        && row.employment_status === "在职" && (row.role === "ADMIN" || row.role === "WAREHOUSE" || row.role === "SALESPERSON"));
      entityId("staff", row.staff_id as string);
      allowed(row.hall_id === actor.hallId && (row.role !== "SALESPERSON" || actor.hallId !== null)
        && (actor.hallId === null ? row.native_hall_id === null && row.hall_enabled === null : row.native_hall_id === actor.hallId && row.hall_enabled === true));
      if ("role" in actor) allowed(actor.role === row.role);
      return row.role as "ADMIN" | "WAREHOUSE" | "SALESPERSON";
    } finally { release(); }
  }
  return Object.freeze({
    settings: Object.freeze<StoreSettingsReadAuthorization>({ async authorize(actor, intent, signal) {
      allowed((intent.kind === "stores" || intent.kind === "warehouses") && (intent.operation === "list" || intent.operation === "detail"));
      allowed(await current(actor, signal) !== "SALESPERSON");
      return { kind: intent.kind, operation: intent.operation, scope: { kind: "ALL" }, references: "REFERENCES", targetId: intent.operation === "detail" ? intent.parameters.id : null };
    } }),
    productManagement: Object.freeze<ProductManagementQueryAuthorization>({ async authorize(actor, intent, signal) {
      allowed(intent.kind === "list" || intent.kind === "candidates"); const role = await current(actor, signal);
      return { kind: "all", totalStock: "all-warehouses", ...(role === "SALESPERSON" ? { hideSupplier: true as const, hideYear: true as const } : {}) };
    } }),
    catalogueSettings: Object.freeze<CatalogueSettingsReadAuthorization>({ async authorize(actor, intent, signal) {
      allowed(intent.kind === "categories" ? intent.operation === "tree" : (intent.kind === "colors" || intent.kind === "fits") && intent.operation === "list");
      await current(actor, signal); return intent.kind === "categories" ? { kind: "categories", operation: "tree", productCounts: "ALL" } : { kind: intent.kind, operation: "list" };
    } }),
    dictionary: Object.freeze<DictionaryReadAuthorization>({ async authorize(actor, intent, signal) {
      allowed((intent.kind === "size-groups" || intent.kind === "seasons" || intent.kind === "barcode-schemes")
        && (intent.operation === "list" || intent.kind === "barcode-schemes" && intent.operation === "detail"));
      await current(actor, signal); return { kind: intent.kind, targetId: intent.operation === "detail" ? intent.parameters.schemeId : null };
    } }),
    party: Object.freeze<PartyReadAuthorization>({ async authorize(actor, intent, signal) {
      allowed((intent.kind === "CUSTOMER" || intent.kind === "SUPPLIER") && ["LIST", "DETAIL", "CANDIDATES"].includes(intent.operation));
      const role = await current(actor, signal); allowed(role !== "SALESPERSON" || (intent.kind === "CUSTOMER" && intent.operation === "CANDIDATES"));
      return { kind: intent.kind, operation: intent.operation, targetId: intent.operation === "DETAIL" ? intent.id : null };
    } }),
    importedHistory: Object.freeze<ImportedHistoryReadAuthorization>({ async authorize(actor, intent, signal) {
      allowed((intent.kind === "sales" || intent.kind === "transfers") && (intent.operation === "list" || intent.operation === "detail"));
      const role = await current(actor, signal); allowed(role !== "SALESPERSON" || actor.hallId !== null);
      return { dataset: "HISTORY", actorAccountId: actor.accountId, kind: intent.kind, operation: intent.operation,
        targetId: intent.operation === "detail" ? intent.parameters.documentId : null,
        scope: role === "SALESPERSON" ? intent.kind === "sales"
          ? { kind: "HALL_IDS", hallIds: [actor.hallId!] }
          : { kind: "TRANSFER_HALL_IDS", hallIds: [actor.hallId!] } : { kind: "ALL" } };
    } }),
    productDetails: Object.freeze<ProductDetailsQueryAuthorization>({ async authorize(actor, intent, signal) {
      allowed(["prices", "barcodes", "stock"].includes(intent.kind)); await current(actor, signal);
      return { kind: intent.kind, productId: entityId("product", intent.parameters.productId) };
    } })
  });
}

function exactHttpsOrigin(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try { const url = new URL(value); return url.protocol === "https:" && url.origin === value && !url.username && !url.password; }
  catch { return false; }
}
type CapturedAuthorization = { readonly kind: "source-confirmed-native" }
  | { readonly kind: "providers"; readonly providers: PostgresReadApiExplicitAuthorization };
function checkedAuthorization(value: PostgresReadApiAuthorization): CapturedAuthorization {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Explicit PostgreSQL read authorization is required");
  if ("mode" in value) {
    // A closed, own-key selector is not a provider bag. Reject unknown modes and
    // every override (including undefined/non-enumerable/symbol properties).
    const prototype = Object.getPrototypeOf(value);
    if (!Object.hasOwn(value, "mode") || value.mode !== "source-confirmed-native" || Reflect.ownKeys(value).length !== 1
      || (prototype !== null && prototype !== Object.prototype))
      throw new TypeError("Native PostgreSQL read authorization requires only its explicit source-confirmed-native mode");
    return Object.freeze({ kind: "source-confirmed-native" });
  }
  if (typeof value.inventory?.authorize !== "function" || typeof value.sales?.authorize !== "function"
    || typeof value.transfers?.authorize !== "function" || typeof value.products?.authorize !== "function")
    throw new TypeError("Explicit PostgreSQL read authorization providers are required");
  return Object.freeze({ kind: "providers", providers: Object.freeze({
    inventory: Object.freeze({ authorize: value.inventory.authorize.bind(value.inventory) }),
    sales: Object.freeze({ authorize: value.sales.authorize.bind(value.sales) }),
    transfers: Object.freeze({ authorize: value.transfers.authorize.bind(value.transfers) }),
    products: Object.freeze({ authorize: value.products.authorize.bind(value.products) })
  }) });
}
function checkedHost(options: PostgresReadApiOptions) {
  const auth = options?.authentication; const media = options?.productMedia;
  if (!exactHttpsOrigin(auth?.trustedOrigin) || typeof auth?.now !== "function" || !auth.policy
    || ("credentialCompatibility" in auth && (!Object.hasOwn(auth, "credentialCompatibility") || auth.credentialCompatibility !== "legacy-pbkdf2-v1"))
    || !Object.hasOwn(options, "productMedia") || (media !== null && (!media || !exactHttpsOrigin(media.deliveryOrigin)
      || typeof media.resolveThumbnails !== "function" || typeof media.resolveOriginal !== "function"))) {
    throw new TypeError("PostgreSQL read API requires explicit trusted HTTPS origin, authentication policy/clock, read authorization and media availability");
  }
  const work = auth.work;
  if (typeof work?.passwordGate?.run !== 'function' || typeof work?.loginAdmission?.acquire !== 'function')
    throw new TypeError('PostgreSQL authentication requires explicit shared password work and login admission; no production defaults');
  const authenticationWork = Object.freeze({passwordGate: Object.freeze({run: work.passwordGate.run.bind(work.passwordGate)}),
    loginAdmission: Object.freeze({acquire: work.loginAdmission.acquire.bind(work.loginAdmission)})});
  const capacity = options.capacityAdmission;
  if (typeof capacity?.acquire !== 'function' || typeof capacity.close !== 'function')
    throw new TypeError('PostgreSQL API requires explicit singleton capacity admission; no default window or probe');
  const capacityAdmission = Object.freeze({acquire: capacity.acquire.bind(capacity), close: capacity.close.bind(capacity)});
  const capacityRuntimePoolBinder = captureCapacityRuntimePoolBinder(capacity);
  const inventoryOutputSpool = Object.hasOwn(options, "inventoryOutputSpool")
    ? Object.freeze({ ...exactBag(options.inventoryOutputSpool, ["directory", "maxBytes", "maxConcurrent", "maxDurationMs"]) }) as unknown as InventoryOutputSpoolOptions : undefined;
  // Capture provider methods and origins before the first await. Changing the caller's
  // configuration object later cannot replace these boundaries or enable a write plugin.
  return {
    inventoryOutputSpool, trustedOrigin: auth.trustedOrigin, now: auth.now, policy: auth.policy, credentialCompatibility: auth.credentialCompatibility, authenticationWork, capacityAdmission, capacityRuntimePoolBinder,
    authorization: checkedAuthorization(options.authorization), currentForms: checkedCurrentForms(options),
    media: media === null ? null : Object.freeze({ deliveryOrigin: media.deliveryOrigin,
      resolveThumbnails: media.resolveThumbnails.bind(media), resolveOriginal: media.resolveOriginal.bind(media),
      ...(media.resolveAvailableThumbnails === undefined ? {} : { resolveAvailableThumbnails: media.resolveAvailableThumbnails.bind(media) }) })
  };
}
function checkedCurrentForms(options: PostgresReadApiOptions): CurrentFormAuthorization | null {
  if (!("currentForms" in options)) return null;
  const forms = options.currentForms;
  if (!Object.hasOwn(options, "currentForms") || !forms || typeof forms !== "object" || Array.isArray(forms)
    || Reflect.ownKeys(forms).length !== 1 || !Object.hasOwn(forms, "authorization")
    || (Object.getPrototypeOf(forms) !== Object.prototype && Object.getPrototypeOf(forms) !== null))
    throw new TypeError("Current forms require an explicit trusted authorization provider");
  const authorization = forms.authorization;
  if (!authorization || typeof authorization !== "object" || Array.isArray(authorization))
    throw new TypeError("Current forms require an explicit trusted authorization provider");
  const authorize = authorization?.authorize;
  if (typeof authorize !== "function") throw new TypeError("Current forms require an explicit trusted authorization provider");
  return Object.freeze({ authorize: authorize.bind(authorization) });
}

/** Explicit, opt-in auth + native read composition. Import/construction never connects or listens.
 * Authentication may persist/revoke sessions or change the authenticated user's own password.
 * No sales/transfer/party commands, admin/account maintenance, migrations, imports or seeds are enabled.
 * The optional trusted driver seam is for protocol-double tests, not an alternate production provider. */
export async function createPostgresReadApi(options: PostgresReadApiOptions, createDriver?: PostgresPoolDriverFactory): Promise<PostgresReadApi> {
  return composePostgresApi({ options, createDriver, capabilities: null });
}
/** Independent opt-in application entry; all plugins share one auth/pool and register before ready. */
export async function createPostgresApplicationApi(options: PostgresApplicationApiOptions, createDriver?: PostgresPoolDriverFactory): Promise<PostgresApplicationApi> {
  if (!options || typeof options !== "object") throw new TypeError("Explicit application configuration required");
  const capabilities = checkedApplicationCapabilities(options);
  return await composePostgresApi({ options, createDriver, capabilities }) as PostgresApplicationApi;
}
/** Separate exact26 R1 entry, never an ambient upgrade of the legacy factory.
 * The only runtime authority input is a closed independently pinned file pair;
 * callers cannot supply a pool, issuer, capability callback or command provider. */
export async function createPostgresRuntime26ApplicationApi(options: PostgresApplicationApiOptions,
  review: { readonly reviewFile: string; readonly trustedReviewSha256: string }, createDriver?: PostgresPoolDriverFactory): Promise<PostgresApplicationApi> {
  if (!options || typeof options !== "object" || "documentCommands" in options || (!("currentForms" in options) && !("coreInitializationRead" in options)))
    throw new TypeError("Exact26 R1 requires explicit current forms and no document commands");
  const pin = exactBag(review, ["reviewFile", "trustedReviewSha256"]);
  if (typeof pin.reviewFile !== "string" || !isAbsolute(pin.reviewFile) || resolve(pin.reviewFile) !== pin.reviewFile
    || typeof pin.trustedReviewSha256 !== "string" || !/^[0-9a-f]{64}$/.test(pin.trustedReviewSha256))
    throw new TypeError("Closed exact26 independent metadata review pin required");
  const capabilities = checkedApplicationCapabilities(options);
  if (!capabilities.nativeReadExtensions && capabilities.coreInitializationRead === null) throw new TypeError("Exact26 R1 requires the source-confirmed read policies");
  return await composePostgresApi({
    options, createDriver, capabilities,
    runtime26Review: Object.freeze({ reviewFile: pin.reviewFile, trustedReviewSha256: pin.trustedReviewSha256 }),
  }) as PostgresApplicationApi;
}
export interface Runtime26ExistingPreparation { readonly sales: boolean; readonly transfers: boolean }
/** Trusted host policy, independently supplied for HISTORY writes. Read policies
 * and LIVE command providers cannot stand in for this authorization. */
export type Runtime26HistoryRevisionConfiguration = { readonly authorization: HistoryRevisionDependencies["authorization"] }
  | { readonly profile: "SOURCE_CONFIRMED_HISTORY_REVISION_V16" };
type Runtime26HistoryAuthorization = HistoryRevisionDependencies["authorization"] | { readonly profile: "SOURCE_CONFIRMED_HISTORY_REVISION_V16" };
function checkedRuntime26HistoryAuthorization(history: Runtime26HistoryRevisionConfiguration): Runtime26HistoryAuthorization {
  if (history !== null && typeof history === "object" && Object.hasOwn(history, "profile")) {
    const selected = exactBag(history, ["profile"]);
    if (selected.profile !== "SOURCE_CONFIRMED_HISTORY_REVISION_V16") throw new TypeError("Explicit original historical write policy selection required");
    return Object.freeze({ profile: "SOURCE_CONFIRMED_HISTORY_REVISION_V16" as const });
  }
  const selected = exactBag(history, ["authorization"]), authorization = exactBag(selected.authorization, ["authorize"]);
  if (typeof authorization.authorize !== "function") throw new TypeError("Explicit independent HISTORY write policy required");
  return Object.freeze({ authorize: (authorization.authorize as HistoryRevisionDependencies["authorization"]["authorize"]).bind(selected.authorization) });
}
/** Same application/pool/authentication, with the existing numeric HISTORY
 * revision routes. Actual HISTORY_REVISION metadata is required before ready. */
export async function createPostgresRuntime26HistoryRevisionApplicationApi(options: PostgresApplicationApiOptions,
  review: { readonly reviewFile: string; readonly trustedReviewSha256: string }, history: Runtime26HistoryRevisionConfiguration,
  createDriver?: PostgresPoolDriverFactory): Promise<PostgresApplicationApi> {
  if (!options || typeof options !== "object" || "documentCommands" in options || "coreInitializationRead" in options || !("currentForms" in options))
    throw new TypeError("HISTORY revision requires the full read application and separate historical write policy");
  const pin = exactBag(review, ["reviewFile", "trustedReviewSha256"]);
  if (typeof pin.reviewFile !== "string" || !isAbsolute(pin.reviewFile) || resolve(pin.reviewFile) !== pin.reviewFile
    || typeof pin.trustedReviewSha256 !== "string" || !/^[0-9a-f]{64}$/.test(pin.trustedReviewSha256))
    throw new TypeError("Explicit HISTORY write policy and exact runtime review required");
  const fixed = checkedRuntime26HistoryAuthorization(history);
  const capabilities = checkedApplicationCapabilities(options);
  if (!capabilities.nativeReadExtensions) throw new TypeError("HISTORY revision requires the original published-history read application");
  return await composePostgresApi({
    options, createDriver, capabilities,
    runtime26Review: Object.freeze({ reviewFile: pin.reviewFile, trustedReviewSha256: pin.trustedReviewSha256 }),
    runtime26HistoryAuthorization: fixed,
  }) as PostgresApplicationApi;
}
/** Independent R2 successor. Original command providers and catalogue proof are
 * mandatory; only the existing-prepare selectors are new, explicitly per kind. */
export async function createPostgresRuntime26DocumentApplicationApi(options: PostgresApplicationApiOptions,
  review: { readonly reviewFile: string; readonly trustedReviewSha256: string }, existingPreparation: Runtime26ExistingPreparation,
  createDriver?: PostgresPoolDriverFactory, history?: Runtime26HistoryRevisionConfiguration): Promise<PostgresApplicationApi> {
  return composeRuntime26DocumentApplicationApi(options, review, existingPreparation, createDriver, undefined, history);
}
/** R3 mounts the existing product/media leaves with the same owned pool and issuer.
 * Private storage configuration is supplied by the production host, never HTTP. */
export interface Runtime26ProductMediaConfiguration {
  readonly root: string; readonly rootKey: string; readonly publicRoots: readonly string[];
}
export async function createPostgresRuntime26MediaApplicationApi(options: PostgresApplicationApiOptions,
  review: { readonly reviewFile: string; readonly trustedReviewSha256: string }, existingPreparation: Runtime26ExistingPreparation,
  media: Runtime26ProductMediaConfiguration, createDriver?: PostgresPoolDriverFactory, history?: Runtime26HistoryRevisionConfiguration): Promise<PostgresApplicationApi> {
  if (options.productMedia !== null || !media || !isAbsolute(media.root) || resolve(media.root) !== media.root
    || !/^[A-Za-z0-9_-]{1,100}$/.test(media.rootKey) || !Array.isArray(media.publicRoots) || media.publicRoots.length === 0
    || media.publicRoots.some(root => typeof root !== "string" || !isAbsolute(root)))
    throw new TypeError("Explicit original private media root and public build roots required");
  return composeRuntime26DocumentApplicationApi(options, review, existingPreparation, createDriver,
    Object.freeze({ root: media.root, rootKey: media.rootKey, publicRoots: Object.freeze([...media.publicRoots]) }), history);
}
async function composeRuntime26DocumentApplicationApi(options: PostgresApplicationApiOptions,
  review: { readonly reviewFile: string; readonly trustedReviewSha256: string }, existingPreparation: Runtime26ExistingPreparation,
  createDriver?: PostgresPoolDriverFactory, media?: Runtime26ProductMediaConfiguration, history?: Runtime26HistoryRevisionConfiguration): Promise<PostgresApplicationApi> {
  if (!options || typeof options !== "object" || !("documentCommands" in options) || !("currentForms" in options))
    throw new TypeError("Exact26 R2 requires explicit native document commands and current forms");
  const pin = exactBag(review, ["reviewFile", "trustedReviewSha256"]), preparation = exactBag(existingPreparation, ["sales", "transfers"]);
  if (typeof pin.reviewFile !== "string" || !isAbsolute(pin.reviewFile) || resolve(pin.reviewFile) !== pin.reviewFile
    || typeof pin.trustedReviewSha256 !== "string" || !/^[0-9a-f]{64}$/.test(pin.trustedReviewSha256)
    || typeof preparation.sales !== "boolean" || typeof preparation.transfers !== "boolean")
    throw new TypeError("Closed exact26 review and independent boolean existing-preparation selectors required");
  const historyAuthorization = history === undefined ? undefined : checkedRuntime26HistoryAuthorization(history);
  const capabilities = checkedApplicationCapabilities(options);
  if (!capabilities.nativeReadExtensions || capabilities.commands === null) throw new TypeError("Exact26 R2 requires native policies and complete original command proof providers");
  return await composePostgresApi({
    options, createDriver, capabilities,
    runtime26Review: Object.freeze({ reviewFile: pin.reviewFile, trustedReviewSha256: pin.trustedReviewSha256 }),
    runtime26ExistingPreparation: Object.freeze({ sales: preparation.sales, transfers: preparation.transfers }),
    runtime26ProductMedia: media,
    runtime26HistoryAuthorization: historyAuthorization,
  }) as PostgresApplicationApi;
}
/** Explicit ordinary runtime27 document assembly. Existing exact26 routes are unchanged. */
export async function createPostgresRuntime27DocumentApplicationApi(options: PostgresApplicationApiOptions,
  existingPreparation: Runtime26ExistingPreparation, createDriver?: PostgresPoolDriverFactory): Promise<PostgresApplicationApi> {
  if (!options || typeof options !== 'object' || !('documentCommands' in options) || !('currentForms' in options)) throw new TypeError('Explicit runtime27 document commands and current forms required');
  const selected=exactBag(existingPreparation,['sales','transfers']);
  if(typeof selected.sales!=='boolean'||typeof selected.transfers!=='boolean')throw new TypeError('Explicit independent existing document selectors required');
  const capabilities=checkedApplicationCapabilities(options,true);
  if(!capabilities.commands || capabilities.organizationMaintenance || capabilities.catalogueMaintenance || capabilities.paymentMaintenance || capabilities.partyMaintenance || capabilities.staffMaintenance)
    throw new TypeError('Runtime27 document assembly does not grant unrelated maintenance routes');
  return await composePostgresApi({
    options, createDriver, capabilities,
    runtime26ExistingPreparation: Object.freeze({ sales: selected.sales, transfers: selected.transfers }),
    ordinary27: true,
    anchorProfile: 'EXACT27',
  }) as PostgresApplicationApi;
}
/** The fresh35 native tables retain migration chain 1..27 and its ordinary
 * runtime role. Reuse that issuer and its pool-bound ordinary readers. */
interface Runtime35ProductionAdmission {
  readonly capacityTarget?: CapacityRuntimeTarget;
  readonly currentService?: Fresh35CurrentProductionServiceInput;
  readonly generation?: ProductionGeneration;
}
export async function createPostgresRuntime35ApplicationApi(options: PostgresApplicationApiOptions,
  createDriver?: PostgresPoolDriverFactory, media?: Runtime26ProductMediaConfiguration, productionV2?: Runtime35ProductionAdmission,
  acceptance?: 'root645' | Root645DocumentWorkCopy): Promise<PostgresApplicationApi> {
  if (!options || typeof options !== 'object' || !('documentCommands' in options) || !('currentForms' in options))
    throw new TypeError('Fresh35 native document commands and current forms required');
  const capabilities = checkedApplicationCapabilities(options, true);
  if (!capabilities.commands || capabilities.coreInitializationRead)
    throw new TypeError('Fresh35 ordinary native application required');
  return await composePostgresApi({
    options, createDriver, capabilities,
    runtime26ExistingPreparation: Object.freeze({ sales: true, transfers: true }),
    runtime26ProductMedia: media,
    ordinary27: true,
    anchorProfile: 'EXACT35',
    productionV2,
    root645Acceptance: acceptance,
  }) as PostgresApplicationApi;
}
/** Explicit isolated acceptance entry; never selected by the production parser or CLI. */
export async function createPostgresSyntheticRuntime35ApplicationApi(options: PostgresApplicationApiOptions,
  createDriver: PostgresPoolDriverFactory | undefined, media: Runtime26ProductMediaConfiguration,
  capacityTarget: CapacityRuntimeTarget): Promise<PostgresApplicationApi> {
  const capabilities = checkedApplicationCapabilities(options, true);
  if(capabilities.staffMaintenance?.credentialRequestTag===null)throw new TypeError('Synthetic account setup requires real credential providers');
  if (!capabilities.commands || capabilities.coreInitializationRead || !capacityTarget)
    throw new TypeError('Explicit synthetic ordinary application and actual capacity target required');
  return await composePostgresApi({
    options, createDriver, capabilities,
    runtime26ExistingPreparation: Object.freeze({ sales: true, transfers: true }),
    runtime26ProductMedia: media,
    ordinary27: true,
    anchorProfile: 'EXACT35',
    productionV2: { capacityTarget },
    synthetic35: true,
  }) as PostgresApplicationApi;
}

interface PostgresApiCompositionOptions {
  readonly options: PostgresReadApiOptions;
  readonly createDriver: PostgresPoolDriverFactory | undefined;
  readonly capabilities: ApplicationCapabilities | null;
  readonly runtime26Review?: { readonly reviewFile: string; readonly trustedReviewSha256: string };
  readonly runtime26ExistingPreparation?: Runtime26ExistingPreparation;
  readonly runtime26ProductMedia?: Runtime26ProductMediaConfiguration | undefined;
  readonly runtime26HistoryAuthorization?: Runtime26HistoryAuthorization | undefined;
  readonly ordinary27?: boolean;
  readonly anchorProfile?: PublishedDocumentAnchorProfile;
  readonly productionV2?: Runtime35ProductionAdmission | undefined;
  readonly synthetic35?: boolean;
  readonly root645Acceptance?: 'root645' | Root645DocumentWorkCopy | undefined;
}

async function composePostgresApi({
  options,
  createDriver,
  capabilities,
  runtime26Review,
  runtime26ExistingPreparation,
  runtime26ProductMedia,
  runtime26HistoryAuthorization,
  ordinary27 = false,
  anchorProfile = 'EXACT27',
  productionV2,
  synthetic35 = false,
  root645Acceptance,
}: PostgresApiCompositionOptions): Promise<PostgresReadApi | PostgresApplicationApi> {
  const host = checkedHost(options);
  // Fresh35 has its own catalog pins and reuses the ordinary runtime27 role.
  const ordinaryMaintenance = anchorProfile === 'EXACT35';
  if ((capabilities?.organizationMaintenance || capabilities?.catalogueMaintenance || capabilities?.paymentMaintenance || capabilities?.partyMaintenance || capabilities?.staffMaintenance || (capabilities?.productMaintenance && !ordinary27)) && runtime26Review === undefined && !ordinaryMaintenance) throw new TypeError("Maintenance requires the original independently reviewed runtime");
  // Every non-CORE graph below mounts the new stored-pair ledger reader; command
  // graphs also construct the new pair writers. Generic EXACT26 is insufficient.
  // V8 additionally proves the two original category cmin reads and three
  // exact child-row DELETE actions. This is not a JSON opt-in or new authority.
  const requiresRecordedLivePairs = capabilities?.coreInitializationRead == null;
  if (requiresRecordedLivePairs && runtime26Review === undefined && !ordinary27)
    throw new TypeError("Recorded live ledger pairs require the independently reviewed V8 complete-write runtime");
  const ownedPool = new BoundedPostgresPool(options.postgres, createDriver, observeRequestStage);
  let app: FastifyInstance | undefined;
  let closing = false;
  let admission35: Fresh35OrdinaryAdmissionV2 | undefined;
  let admission35Hooks: Runtime27Admission35Hooks | undefined;
  let closeAdmission35: (() => void) | undefined;
  const revoke35=():void=>{closeAdmission35?.();};
  const generation=productionV2?.generation;
  try {
    const acceptance = root645Acceptance && await verifyRoot645Database(ownedPool, options.postgres.target.port,
      root645Acceptance === 'root645' ? undefined : root645Acceptance);
    if (acceptance) {
      if (productionV2 || !host.capacityRuntimePoolBinder)
        throw new TypeError('Root645 capacity requires its verified isolated pool');
      host.capacityRuntimePoolBinder(ownedPool, options.postgres.target, undefined, acceptance);
    } else if (!productionV2) host.capacityRuntimePoolBinder?.(ownedPool, options.postgres.target);
    const issuer = (import.meta as ImportMeta & { exact35?: boolean }).exact35 || runtime26Review === undefined ? null
      : await (await import("../../../adapters/postgres/src/native-import-accounting-capability.ts")).createNativeRuntime26Issuer(ownedPool, {
      ...runtime26Review, verificationProfile: "DEPLOYMENT_BASELINE_REQUEST_IDENTITY_V1",
      ...(runtime26HistoryAuthorization !== undefined ? { requiredObservation: "HISTORY_DRAFT_TRANSFER_LINE_SET_FROM_V8" as const } : requiresRecordedLivePairs ? { requiredObservation: "RECORDED_LIVE_LEDGER_PAIRS_COMPLETE_WRITE_V8" as const } : {})
    });
    if(productionV2){
      const fresh35=await import('../../../tools/unified-import/fresh35-host-session.mjs');
      const currentService=productionV2.currentService,compactZero=currentService?.compactZero;
      if(compactZero!==undefined){exactBag(currentService,['sha256','capacityExpiresAt','compactZero']);exactBag(compactZero,['profile','parentPins','successorSha256']);if(compactZero.profile!=='FRESH35_COMPACT_ZERO_ORDINARY_V2')throw new TypeError('Explicit compact ordinary profile required');}
      if(generation && (synthetic35 || !compactZero))throw new TypeError('Production generation requires exact installed lineage');
      if(synthetic35&&(currentService?.admin154SuccessorSha256!==undefined||compactZero!==undefined))throw new TypeError('Exact successor requires the current production installation');
      if(!ordinaryMaintenance || !host.capacityRuntimePoolBinder || !productionV2.capacityTarget)throw new TypeError('Production V2 requires original owned-pool capacity target');
      const {host:connectHost,port,database,user}=options.postgres.target;
      const connection={host:connectHost,port,database,user};
      admission35=synthetic35 ? await fresh35.admitFresh35SyntheticOrdinaryPoolV1(ownedPool,connection)
        : compactZero!==undefined ? await fresh35.admitFresh35CompactZeroOrdinaryPoolV2(ownedPool,connection,{sha256:currentService!.sha256,capacityExpiresAt:currentService!.capacityExpiresAt},compactZero.parentPins,compactZero.successorSha256,
          generation && {admin154RecordSha256:compactZero.parentPins.sha256,record38Sha256:compactZero.successorSha256,bind:generation.bind})
        : await fresh35.admitFresh35OrdinaryPoolV2(ownedPool,connection,currentService);
      closeAdmission35=()=>{if(admission35)fresh35.closeFresh35OrdinaryAdmissionV2(admission35,ownedPool);};
      admission35Hooks={describe:fresh35.describeFresh35OrdinaryAdmissionV2,assertLease:fresh35.assertFresh35OrdinaryLeaseV2,assertCurrent:fresh35.assertFresh35OrdinaryAdmissionCurrentV2};
      const actual=fresh35.describeFresh35OrdinaryAdmissionV2(admission35), expected=productionV2.capacityTarget;
      if(synthetic35 && (actual.purpose!=='SYNTHETIC_ISOLATED_ORDINARY_V1' || !Number.isSafeInteger(actual.expiresAt) || actual.expiresAt! <= Date.now()))
        throw new TypeError('Current genuine synthetic ordinary admission required');
      if(actual.connectHost!==expected.host || actual.connectPort!==expected.port || actual.database!==expected.database || actual.user!==expected.role
        || actual.databaseOid!==expected.databaseOid || actual.postmasterStart!==expected.postmasterStart)
        throw new TypeError('Production V2 admission and current capacity physical target differ');
      host.capacityRuntimePoolBinder(ownedPool,options.postgres.target,admission35);
    }
    const assertOperational = acceptance ? acceptance.assertCurrent : generation?.assertOperational;
    const issuer27 = ordinary27 ? createRuntime27CommandIssuer(ownedPool, {database:options.postgres.target.database,user:options.postgres.target.user,port:options.postgres.target.port}, 'WHOLE_V2', admission35,assertOperational,admission35Hooks) : null;
    const pool = issuer27?.pool ?? (issuer === null ? ownedPool : issuer.pool);
    const ordinaryMaintenanceProof = ordinaryMaintenance && issuer27 ? createRuntime27MaintenanceCapabilities(pool, issuer27.runtime27) : null;
    const checkAdmission = async (signal?: AbortSignal): Promise<boolean> => {
      if (closing || signal?.aborted || (issuer === null && issuer27 === null)) return false;
      const admission = await pool.connect();
      if (issuer27 !== null) {
        let began=false,rollbackAttempted=false;
        try { await admission.query('BEGIN ISOLATION LEVEL READ COMMITTED'); began=true; await issuer27.runtime27.assertReady(admission,'DOCUMENT_COMMAND');
          rollbackAttempted=true; await admission.query('ROLLBACK'); began=false; return !closing && !signal?.aborted;
        } finally { try { if(began&&!rollbackAttempted) { rollbackAttempted=true; await admission.query('ROLLBACK'); } } finally { admission.release(true); } }
      }
      if (issuer === null) { admission.release(); return false; }
      try {
        // Do not retire a lease during issuer verification: that would revoke
        // the issuer. Cancellation stops subsequent checks and rejects late success.
        const verify: typeof issuer.runtime26.assertReady = async (...args) => {
          if (closing || signal?.aborted) throw new Error('Readiness cancelled');
          await issuer.runtime26.assertReady(...args);
          if (closing || signal?.aborted) throw new Error('Readiness cancelled');
        };
        if (capabilities?.organizationMaintenance || capabilities?.catalogueMaintenance || capabilities?.paymentMaintenance || capabilities?.staffMaintenance || capabilities?.productMaintenance) await verify(admission, "PRODUCT_MAINTENANCE");
        if (capabilities?.productMaintenance) await verify(admission, "PRODUCT_SEASONS_READ");
        if (capabilities?.organizationMaintenance || capabilities?.partyMaintenance) await verify(admission, "CURRENT_CUSTOMER_READ_WRITE");
        if (runtime26HistoryAuthorization !== undefined) await verify(admission, "HISTORY_REVISION");
        for (const purpose of capabilities?.coreInitializationRead ? ["CURRENT_FORM_READ"] as const : ["PRODUCT_SEASONS_READ", "CURRENT_CUSTOMER_READ_WRITE", "CURRENT_FORM_READ", "HISTORY_READ", "INVENTORY_ADMISSION"] as const)
          await verify(admission, purpose);
        // Private staff selection needs actual column capability, not a purpose
        // label alone. This is a CREATE/read floor; original role/action guards
        // and the V8 finite ACL/catalog review boundary remains enforced.
        if (requiresRecordedLivePairs && capabilities?.staffMaintenance) {
          await verify(admission, "PRODUCT_MAINTENANCE");
          await assertStaffCreateReadPermissionAdmission(admission, capabilities.staffMaintenance.credentialRequestTag !== null);
          // The catalog-only observation awaited the physical driver. Recheck
          // original review pins/identity and cancellation after that await.
          await verify(admission, "PRODUCT_MAINTENANCE");
        }
        return !closing && !signal?.aborted;
      } finally { admission.release(); }
    };
    const readiness = async (signal?: AbortSignal): Promise<boolean> => { try { return await (generation ? generation.privateRead(()=>checkAdmission(signal)) : checkAdmission(signal)); } catch { return false; } };
    if (issuer !== null || issuer27 !== null) {
      if(generation)await generation.privateRead(()=>checkAdmission());
      else await checkAdmission();
    }
    const policies = host.authorization.kind === "source-confirmed-native"
      ? Object.freeze({ ...createSourceConfirmedPostgresReadAuthorization(pool), transfers: createSourceConfirmedTransferQueryAuthorization() })
      : host.authorization.providers;
    const extensions = capabilities?.nativeReadExtensions ? createSourceConfirmedApplicationReadAuthorization(pool) : null;
    app = Fastify({ logger: false, trustProxy: false, bodyLimit: 65_536, genReqId: request => requestDiagnostic(request)?.requestId ?? randomUUID() });
    installRequestDiagnostics(app);
    if(generation)app.addHook('onRequest',async (_request,reply)=>{
      const started=performance.now();
      const timing=()=>({phase:'A' as const,elapsedMs:Math.max(0,performance.now()-started)});
      try { await generation.accounting.assertOpen(); observeRequestStage('AUTHENTICATION',undefined,timing()); }
      catch(error) { const admission=productionAdmissionReason(error);
        observeRequestStage('AUTHENTICATION',{code:'SERVICE_NOT_READY'},{...timing(),...(admission?{admission}:{})});
        return reply.code(503).send({error:{code:'SERVICE_NOT_READY',message:'Production admission is closed'}}); }
    });
    app.addHook("onClose", async () => { closing = true; try { revoke35(); } finally { try { host.capacityAdmission.close(); } finally { await ownedPool.dispose(); } } });
    const migrated = host.credentialCompatibility === 'legacy-pbkdf2-v1';
    const service = createAuthenticationService({ store: new PostgresAuthenticationStore(pool), now: host.now, policy: host.policy,
      sessionAdmission: {acquire: signal => host.capacityAdmission.acquire('session', signal)},
      passwords: createAuthenticationPasswordWork(migrated ? createNodeMigratedLegacyPasswords() : createNodeScryptPasswords(), host.authenticationWork.passwordGate,
        {supports: migrated ? isNodeMigratedPasswordHash : isNodeScryptPasswordHash, dummyHash: NODE_SCRYPT_DUMMY_HASH}) });
    const authentication = Object.freeze({ service, trustedOrigin: host.trustedOrigin, loginAdmission: host.authenticationWork.loginAdmission });
    const authenticate = createSalesSessionAuthenticator(authentication);
    if ((issuer || (ordinaryMaintenance && issuer27)) && (capabilities?.organizationMaintenance || capabilities?.catalogueMaintenance || capabilities?.paymentMaintenance || capabilities?.staffMaintenance || issuer?.categoryOrderWrite)) {
      const driver = new PostgresMaintenanceCommandUnitOfWork(pool);
      // Explicit full maintenance checks the reviewed purpose on the original
      // borrowed context, including immediately before its outer COMMIT.
      const work = driver;
      if (capabilities?.organizationMaintenance || capabilities?.catalogueMaintenance || capabilities?.paymentMaintenance || capabilities?.staffMaintenance) {
        // Preserve the original registered driver identity for issuer-bound providers.
        const transaction = driver.transaction.bind(driver);
        driver.transaction = <T>(run: Parameters<typeof driver.transaction<T>>[0]) => transaction(async context => {
          const client = maintenanceContextClient(context, pool);
          if (issuer27) await issuer27.runtime27.assertReady(client, 'DOCUMENT_COMMAND');
          else await issuer!.runtime26.assertReady(client, "PRODUCT_MAINTENANCE");
          const result = await run(context);
          if (issuer27) await issuer27.runtime27.assertReady(client, 'DOCUMENT_COMMAND');
          else await issuer!.runtime26.assertReady(client, "PRODUCT_MAINTENANCE");
          return result;
        });
      }
      if (capabilities?.organizationMaintenance) {
        app.register(createOrganizationMaintenanceHttpPlugin({ authenticate, dependencies: {
          unitOfWork: new PostgresOrganizationMaintenanceUnitOfWork(work, issuer?.historicalCustomerExclusion ?? null), now: host.now, newId: () => randomUUID() } }));
        if (capabilities.coreInitializationRead || extensions === null) app.register(createOrganizationMaintenanceReadHttpPlugin({ authenticate,
          kinds: ["HALL", "WAREHOUSE"], unitOfWork: new PostgresOrganizationMaintenanceReadUnitOfWork(work) }));
      }
      if (capabilities?.catalogueMaintenance || issuer?.categoryOrderWrite) app.register(createCatalogueMaintenanceHttpPlugin({ authenticate, ...(capabilities?.catalogueMaintenance ? {} : { categoryOnly: true as const }),
        dependencies: { unitOfWork: new PostgresCatalogueMaintenanceUnitOfWork(work, ordinaryMaintenanceProof?.categoryOrderWrite ?? issuer?.categoryOrderWrite),
          now: host.now, newId: () => randomUUID() } }));
      if (capabilities?.staffMaintenance) {
        const tag = capabilities.staffMaintenance.credentialRequestTag;
        if(synthetic35)app.register(createAccountMaintenanceHttpPlugin({authenticate,
          dependencies:{unitOfWork:new PostgresAccountMaintenanceUnitOfWork(work),now:host.now,newId:()=>randomUUID(),
            credentials:tag===null?null:{passwords:gatePasswordCodec(createNodeScryptPasswords(),host.authenticationWork.passwordGate,'authenticated'),credentialRequestTag:tag,assertNewPassword:host.policy.assertNewPassword.bind(host.policy)}}}));
        app.register(createStaffMaintenanceHttpPlugin({ authenticate,
          dependencies: { unitOfWork: new PostgresStaffMaintenanceUnitOfWork(work), now: host.now, newId: () => randomUUID(),
            credentials: tag === null ? null : { passwords: gatePasswordCodec(createNodeScryptPasswords(), host.authenticationWork.passwordGate, 'authenticated'), credentialRequestTag: tag,
              assertNewPassword: host.policy.assertNewPassword.bind(host.policy) } } }));
        if (capabilities.coreInitializationRead || extensions === null) app.register(createOrganizationMaintenanceReadHttpPlugin({ authenticate,
          kinds: ["STAFF"], unitOfWork: new PostgresOrganizationMaintenanceReadUnitOfWork(work) }));
      }
      if (capabilities?.paymentMaintenance) {
        app.register(createPaymentMaintenanceHttpPlugin({ authenticate,
          dependencies: { unitOfWork: new PostgresPaymentMaintenanceUnitOfWork(work), now: host.now, newId: () => randomUUID() } }));
        if (capabilities.coreInitializationRead || extensions === null) app.register(createOrganizationMaintenanceReadHttpPlugin({ authenticate, kinds: ["PAYMENT_METHOD", "PAYMENT_ACCOUNT"],
          unitOfWork: new PostgresOrganizationMaintenanceReadUnitOfWork(work) }));
      }
    }
    if (issuer27 && capabilities?.productMaintenance && runtime26ProductMedia === undefined) {
      const driver = new PostgresMaintenanceCommandUnitOfWork(pool);
      const capacity = createOrdinary27ProductCapacityFactory(pool, issuer27.runtime27);
      app.register(createProductMaintenanceHttpPlugin({ authenticate, dependencies: {
        unitOfWork: new PostgresProductMaintenanceUnitOfWork(driver, { ordinary27Capacity: capacity, deletionGuard: null }),
        now: host.now, newId: () => randomUUID(), media: host.media } }));
    }
    if (issuer && capabilities?.productMaintenance && runtime26ProductMedia === undefined) {
      // Original base provider is independent of a private media stage. Its
      // normal imageChanges contract still rejects absent media capabilities.
      const driver = new PostgresMaintenanceCommandUnitOfWork(pool);
      app.register(createProductMaintenanceHttpPlugin({ authenticate, dependencies: {
        unitOfWork: new PostgresProductMaintenanceUnitOfWork(driver, { deletionGuard: null, seasonCapability: issuer.productSeasonArray,
          capacity: createSourceConfirmedProductCapacityFactory(pool, issuer.runtime26) }),
        now: host.now, newId: () => randomUUID(), media: host.media } }));
      if (capabilities.coreInitializationRead || extensions === null) app.register(createProductManagementQueryHttpPlugin({ authenticate,
        dependencies: { authorization: createSourceConfirmedApplicationReadAuthorization(pool).productManagement,
          reader: new PostgresProductManagementQueryReader(pool, issuer.catalogueRetainedDelete, issuer.productSeasonArray, issuer.runtime26) } }));
    }
    if ((issuer || (ordinaryMaintenance && issuer27)) && capabilities?.partyMaintenance) {
      app.register(createPartyMaintenanceHttpPlugin({
        authenticate: createPartySessionAuthenticator(authentication), includeReadRoutes: false,
        dependencies: { unitOfWork: new PostgresPartyUnitOfWork(pool, issuer?.historicalCustomerExclusion ?? null),
          authorization: createSourcePartyAuthorization(), codes: createApprovedPartyCodeAllocator(), now: host.now,
          newId: kind => entityId(kind, randomUUID()) } }));
      // The explicit maintenance deployment reads newly saved native parties at
      // the existing URLs. CORE-only deployment keeps its exact member reader.
      if (capabilities.coreInitializationRead || extensions === null) app.register(createPartyReadHttpPlugin({
        authenticate: createPartySessionAuthenticator(authentication),
        dependencies: { authorization: createSourceConfirmedApplicationReadAuthorization(pool).party,
          reader: new PostgresPartyReadReader(pool, issuer?.historicalCustomerExclusion ?? null) } }));
    }
    if (capabilities?.coreInitializationRead) {
      if (!issuer) throw new TypeError("CORE settings require the original independently reviewed issuer");
      const core = createCommittedCoreSettingsRead(pool, issuer.runtime26, capabilities.coreInitializationRead);
      app.register(createAuthenticationHttpPlugin(authentication));
      app.register(createStoreSettingsReadHttpPlugin({ authenticate, dependencies: { authorization: core.authorization,
        reader: new PostgresStoreSettingsReadReader(pool, core.capability) } }));
      app.register(createSettingsAuditHttpPlugin({ authenticate,
        reader: new PostgresSettingsAuditUnitOfWork(new PostgresMaintenanceCommandUnitOfWork(pool), null, core.auditCapability) }));
      if (capabilities.coreReadModules.includes("organization")) app.register(createOrganizationMaintenanceReadHttpPlugin({ authenticate,
        kinds: [...(capabilities.organizationMaintenance ? [] : ["HALL" as const, "WAREHOUSE" as const]), ...(capabilities.staffMaintenance === null ? ["STAFF" as const] : []), "ACCOUNT"],
        unitOfWork: new PostgresOrganizationMaintenanceReadUnitOfWork(new PostgresMaintenanceCommandUnitOfWork(pool), core.organizationCapability) }));
      if (capabilities.coreReadModules.includes("customers") && !capabilities.partyMaintenance) app.register(createPartyReadHttpPlugin({ authenticate: createPartySessionAuthenticator(authentication), kinds: ["CUSTOMER"],
        dependencies: { authorization: core.partyAuthorization, reader: new PostgresPartyReadReader(pool, null, core.partyCapability) } }));
      if (capabilities.coreReadModules.includes("catalogue")) app.register(createCatalogueSettingsReadHttpPlugin({ authenticate,
        dependencies: { authorization: core.catalogueAuthorization, reader: new PostgresCatalogueSettingsReadReader(pool, null, core.catalogueCapability) } }));
      await app.ready(); const readyApp = app;
      return Object.freeze({ app: readyApp, readiness, close: () => { closing = true; revoke35(); return readyApp.close(); }, trustedOrigin: host.trustedOrigin,
        get postgresBackgroundFailureCount() { return ownedPool.backgroundFailureCount; } });
    }
    const productReader = issuer27 ? new PostgresProductQueryReader(pool, null, null, issuer27.ordinaryRead) : new PostgresProductQueryReader(pool, issuer?.catalogueRetainedDelete ?? null, issuer?.productSeasonArray ?? null);
    let productMedia = host.media;
    if (runtime26ProductMedia !== undefined) {
      if (issuer === null && ordinaryMaintenanceProof === null) throw new TypeError("Private media requires the original native maintenance issuer");
      const driver = new PostgresMaintenanceCommandUnitOfWork(pool);
      const originalWork = new PostgresProductMaintenanceUnitOfWork(driver, issuer27 && ordinaryMaintenanceProof
        ? { deletionGuard: null, ordinary27Capacity: createOrdinary27ProductCapacityFactory(pool, issuer27.runtime27),
          mediaWriteCapability: ordinaryMaintenanceProof.productMediaWrite, imageColorSwapCapability: ordinaryMaintenanceProof.imageColorSwap }
        : { deletionGuard: null, seasonCapability: issuer!.productSeasonArray, mediaWriteCapability: issuer!.productMediaWrite, imageColorSwapCapability: issuer!.imageColorSwap,
          capacity: createSourceConfirmedProductCapacityFactory(pool, issuer!.runtime26) });
      // consume runs within the original product transaction. It must not acquire
      // a second lease (including when the configured pool has just one slot).
      const currentWork = new AsyncLocalStorage<{ tx: ProductMaintenanceTransaction; active: boolean }>();
      const unitOfWork: ProductMaintenanceUnitOfWork = { seasonContract: "product-season-array-v1", transaction: work => originalWork.transaction(async tx => {
        const scope = { tx, active: true };
        try { return await currentWork.run(scope, () => work(tx)); } finally { scope.active = false; }
      }) };
      const stage = new PrivateProductMediaStage({ ...runtime26ProductMedia, codec: new SharpProductImageCodec(), now: () => new Date(host.now()),
        async authorize(input, signal) {
          activeProductRead(signal);
          const action = input.productId === null ? "CREATE" : "EDIT";
          if (input.purpose === "CONSUME") {
            const scope = currentWork.getStore();
            requireDomain(scope?.active, "PRODUCT_MEDIA_NOT_READY", "Original active product transaction required");
            await authorizeProductMaintenance(scope.tx.evidence, input.actor, action);
          } else await originalWork.transaction(async tx => {
            await authorizeProductMaintenance(tx.evidence, input.actor, action);
            if (input.productId !== null) {
              const product = await tx.load(input.productId);
              requireDomain(product !== undefined, "PRODUCT_NOT_FOUND", "Product unavailable");
              requireDomain(product.product.deletedAt === null, "PRODUCT_DELETED", "Deleted product is read-only");
            }
          });
          activeProductRead(signal);
        } });
      const media = new PrivateControlledProductMedia({ deliveryOrigin: host.trustedOrigin, basePath: "/api",
        privateRoots: { [runtime26ProductMedia.rootKey]: runtime26ProductMedia.root }, publicRoots: runtime26ProductMedia.publicRoots,
        manifests: stage.createManifestResolver(), authorization: policies.products, reader: productReader });
      productMedia = media;
      app.register(createProductMaintenanceHttpPlugin({ authenticate, dependencies: { unitOfWork, now: host.now,
        newId: () => randomUUID(), newImageId: () => randomUUID(), imageStage: stage, media } }));
      app.register(createProductMediaHttpPlugin({ authenticate, provider: media, imageStage: stage, capacityAdmission: host.capacityAdmission }));
    }
    // Each register call deliberately preserves the existing plugin's Fastify encapsulation:
    // independent error handlers, per-request identity and independent abort controllers.
    app.register(createAuthenticationHttpPlugin(authentication));
    app.register(createInventoryHttpPlugin({ authenticate, ...(host.inventoryOutputSpool === undefined ? {} : { outputSpool: host.inventoryOutputSpool }), dependencies: { authorization: policies.inventory, reader: issuer27 ? new PostgresInventoryQueryReader(pool, null, undefined, null, issuer27.ordinaryRead, observeInventoryPageCheck, observeInventoryQueryProgress) : new PostgresInventoryQueryReader(pool, issuer?.productSeasonArray ?? null, issuer?.runtime26, issuer?.catalogueRetainedDelete ?? null) } }));
    app.register(createInventoryLedgerQueryHttpPlugin({ authenticate, dependencies: { authorization: policies.inventory, reader: issuer27 ? new PostgresInventoryLedgerQueryReader(pool, undefined, issuer27.ordinaryRead) : new PostgresInventoryLedgerQueryReader(pool, issuer?.runtime26) } }));
    if (issuer27) {
      registerDocumentQueryRoutes(app, {
        pool, authenticate, authenticateTransfer: createTransferSessionAuthenticator(authentication),
        policies, ordinaryRead: issuer27.ordinaryRead, anchorProfile,
      });
    }
    app.register(createProductQueryHttpPlugin({ authenticate, dependencies: { authorization: policies.products, reader: productReader, media: productMedia } }));
    if (host.currentForms !== null) app.register(createCurrentFormHttpPlugin({ authenticate,
      reader: new PostgresCurrentFormReader(pool, host.currentForms, issuer27 ? { runtime27Ordinary: issuer27.ordinaryRead } : issuer === null ? undefined : { runtime26: issuer.runtime26, historicalCustomerExclusion: issuer.historicalCustomerExclusion }) }));
    if (extensions) {
      app.register(createStoreSettingsReadHttpPlugin({ authenticate, dependencies: { authorization: extensions.settings, reader: new PostgresStoreSettingsReadReader(pool) } }));
      app.register(createProductManagementQueryHttpPlugin({ authenticate, dependencies: { authorization: extensions.productManagement, reader: issuer27 ? new PostgresProductManagementQueryReader(pool, null, null, undefined, issuer27.ordinaryRead) : new PostgresProductManagementQueryReader(pool, issuer?.catalogueRetainedDelete ?? null, issuer?.productSeasonArray ?? null, issuer?.runtime26) } }));
      app.register(createCatalogueSettingsReadHttpPlugin({ authenticate, ...(capabilities?.catalogueMaintenance ? { exactReadback: true as const } : {}), dependencies: { authorization: extensions.catalogueSettings,
        reader: new PostgresCatalogueSettingsReadReader(pool, null, null, ordinaryMaintenance ? issuer27?.ordinaryRead : undefined) } }));
      app.register(createDictionaryReadHttpPlugin({ authenticate, dependencies: { authorization: extensions.dictionary, reader: new PostgresDictionaryReadReader(pool) } }));
      app.register(createPartyReadHttpPlugin({ authenticate: createPartySessionAuthenticator(authentication), dependencies: { authorization: extensions.party, reader: new PostgresPartyReadReader(pool, issuer?.historicalCustomerExclusion ?? null) } }));
      app.register(createProductDetailsQueryHttpPlugin({ authenticate, dependencies: { authorization: extensions.productDetails, reader: issuer27 ? new PostgresProductDetailsQueryReader(pool, null, undefined, issuer27.ordinaryRead) : new PostgresProductDetailsQueryReader(pool, issuer?.catalogueRetainedDelete ?? null, issuer?.runtime26), stockReader: issuer27 ? new Ordinary27ProductWarehouseStockReader(pool, policies.inventory, issuer27.ordinaryRead) : new PostgresProductWarehouseStockReader(pool, policies.inventory, null, issuer?.runtime26) } }));
      app.register(createOrganizationMaintenanceReadHttpPlugin({ authenticate, unitOfWork: new PostgresOrganizationMaintenanceReadUnitOfWork(new PostgresMaintenanceCommandUnitOfWork(pool)) }));
      app.register(createSettingsAuditHttpPlugin({ authenticate, reader: new PostgresSettingsAuditUnitOfWork(new PostgresMaintenanceCommandUnitOfWork(pool)) }));
    }
    if (capabilities?.settings) app.register(createStoreSettingsReadHttpPlugin({ authenticate,
      dependencies: { authorization: capabilities.settings, reader: new PostgresStoreSettingsReadReader(pool) } }));
    if (capabilities?.productManagement) app.register(createProductManagementQueryHttpPlugin({ authenticate,
      dependencies: { authorization: capabilities.productManagement, reader: issuer27 ? new PostgresProductManagementQueryReader(pool, null, null, undefined, issuer27.ordinaryRead) : new PostgresProductManagementQueryReader(pool) } }));
    if (capabilities?.catalogueSettings) app.register(createCatalogueSettingsReadHttpPlugin({ authenticate, ...(capabilities.catalogueMaintenance ? { exactReadback: true as const } : {}),
      dependencies: { authorization: capabilities.catalogueSettings, reader: new PostgresCatalogueSettingsReadReader(pool) } }));
    if (capabilities?.dictionary) app.register(createDictionaryReadHttpPlugin({ authenticate,
      dependencies: { authorization: capabilities.dictionary, reader: new PostgresDictionaryReadReader(pool) } }));
    if (capabilities?.party) app.register(createPartyReadHttpPlugin({ authenticate: createPartySessionAuthenticator(authentication),
      dependencies: { authorization: capabilities.party, reader: new PostgresPartyReadReader(pool) } }));
    const historicalRead = extensions && !ordinaryMaintenance ? extensions.importedHistory : capabilities?.importedHistory;
    if (!(import.meta as ImportMeta & { exact35?: boolean }).exact35 && historicalRead) {
      const {createImportedHistoryQueryHttpPlugin} = await import("./imported-history-query-http.ts");
      const {PostgresImportedHistoryQueryReader} = await import("../../../adapters/postgres/src/imported-history-query-reader.ts");
      app.register(createImportedHistoryQueryHttpPlugin({authenticate, dependencies: {authorization: historicalRead,
        reader: new PostgresImportedHistoryQueryReader(pool, extensions && issuer ? {runtime26:issuer.runtime26} : undefined)}}));
    }
    if (!(import.meta as ImportMeta & { exact35?: boolean }).exact35 && runtime26HistoryAuthorization !== undefined) {
      if (issuer === null) throw new TypeError("HISTORY revision requires the original exact runtime issuer");
      const {createSourceConfirmedHistoryRevisionAuthorization} = await import("./history-revision-authorization.ts");
      const {createHistoryRevisionHttpPlugin} = await import("./history-revision-http.ts");
      const {PostgresHistoryRevisionStore} = await import("../../../adapters/postgres/src/history-revision-store.ts");
      app.register(createHistoryRevisionHttpPlugin({ authenticate, dependencies: {
        authorization: "profile" in runtime26HistoryAuthorization
          ? createSourceConfirmedHistoryRevisionAuthorization(pool, issuer.runtime26) : runtime26HistoryAuthorization, now: host.now,
        store: PostgresHistoryRevisionStore.forRuntime26(pool, { runtime26: issuer.runtime26, newId: () => randomUUID() })
      } }));
    }
    if (root645Acceptance !== 'root645' && capabilities?.commands) {
      const c = capabilities.commands;
      if (issuer !== null && runtime26ExistingPreparation === undefined) throw new TypeError("Exact26 commands require the independent R2 selector");
      app.register(createAuthenticatedDocumentCommandsPlugin({ authentication,
        sales: { ...c.sales, now: host.now, unitOfWork: new PostgresSalesUnitOfWork(pool, issuer27 ? {runtime27:issuer27.runtime27} : { catalogueCompleteness: c.catalogueCompleteness!,
          ...(issuer === null ? {} : { runtime26: issuer.runtime26, historicalCustomerExclusion: issuer.historicalCustomerExclusion,
            catalogueReadProof: { profile: "MAINTAINED_CATALOGUE26_V1" as const } }) }, anchorProfile) },
        transfers: { ...c.transfers, now: host.now, unitOfWork: new PostgresTransferUnitOfWork(pool, issuer27 ? {runtime27:issuer27.runtime27} : issuer === null ? undefined : { runtime26: issuer.runtime26 }, anchorProfile) },
        nativeManualSalesPreparation: true, nativeManualTransferPreparation: true,
        ...(runtime26ExistingPreparation?.sales === true ? { nativeExistingSalesPreparation: true } : {}),
        ...(runtime26ExistingPreparation?.transfers === true ? { nativeExistingTransferPreparation: true } : {}) }));
    }
    await app.ready();
    const readyApp = app;
    return Object.freeze({ app: readyApp, readiness, close: () => { closing = true; return readyApp.close(); }, get postgresBackgroundFailureCount() { return ownedPool.backgroundFailureCount; },
      ...(capabilities === null ? {} : { trustedOrigin: host.trustedOrigin }) });
  } catch (error) {
    // Even failed registration owns its pool. Both operations are idempotent; explicitly
    // dispose as a fallback if Fastify fails before reaching the close hook.
    const failures: unknown[] = [error];
    try { revoke35(); } catch (closeError) { failures.push(closeError); }
    try { host.capacityAdmission.close(); } catch (closeError) { failures.push(closeError); }
    try { await app?.close(); } catch (closeError) { failures.push(closeError); }
    try { await ownedPool.dispose(); } catch (disposeError) { if (!failures.includes(disposeError)) failures.push(disposeError); }
    if (failures.length > 1) throw new AggregateError(failures, "PostgreSQL read API construction failed; resource cleanup is not confirmed");
    throw error;
  }
}

/** Proof-derived CORE directory policy. The reader rechecks on its original RR client before any data query. */
export function createCommittedCoreSettingsRead(pool: PgSalesPool, runtime26: NativeRuntime26Capability, binding: CommittedCoreReadBinding): {
  readonly authorization: StoreSettingsReadAuthorization; readonly capability: StoreSettingsCoreReadCapability; readonly auditCapability: SettingsAuditCoreReadCapability;
  readonly organizationCapability: OrganizationCoreReadCapability; readonly partyAuthorization: PartyReadAuthorization;
  readonly partyCapability: PartyCoreReadCapability; readonly catalogueAuthorization: CatalogueSettingsReadAuthorization;
  readonly catalogueCapability: CatalogueSettingsCoreReadCapability;
} {
  const fixed = Object.freeze(structuredClone(binding));
  const permit = (value: unknown): void => requireDomain(value, "FORBIDDEN", "Committed CORE member authority unavailable");
  async function membersOn(client: object, actor: ActorContext, signal: AbortSignal, references = false): Promise<{
    scope: Extract<StoreSettingsScope, { kind: "CORE_MEMBERS" }>; members: CoreSourceMembers; role: "ADMIN" | "WAREHOUSE" | "SALESPERSON";
  }> {
    permit(!signal.aborted && fixed.profile === "COMMITTED_CORE_SETTINGS_V14");
    await runtime26.assertReady(client, "CURRENT_FORM_READ");
    const query = method<(sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>>(client, "query");
    const rows = (await query(`/* core-settings:committed-proof */ SELECT a.after_values,r.actor_account_id,
      NOT EXISTS(SELECT 1 FROM jsonb_array_elements(a.after_values->'coreSourceMembers'->'parties') m
        WHERE NOT EXISTS(SELECT 1 FROM naijue_erp.native_party_import_evidence e JOIN naijue_erp.import_source_row sr ON sr.batch_id=e.batch_id AND sr.id=e.source_row_id
          WHERE e.batch_id=r.target_id AND e.source_row_id=(m->>'sourceRowId')::uuid AND e.entity_type=m->>'entity' AND e.source_key=m->>'sourceKey'
            AND e.native_id=(m->>'nativeId')::uuid AND to_jsonb(sr)=to_jsonb(jsonb_populate_record(NULL::naijue_erp.import_source_row,e.source_snapshot)))) AS sources_match,
      (SELECT count(*)=22 FROM naijue_erp.import_record_accounting_claim c JOIN naijue_erp.import_record rec ON rec.id=c.import_record_id
        JOIN naijue_erp.native_party_import_evidence e ON e.batch_id=c.import_batch_id AND e.entity_type='WAREHOUSE' AND e.native_id=c.target_id
        WHERE c.operation_id=r.id AND c.import_batch_id=r.target_id AND c.target_type='WAREHOUSE' AND c.checkpoint_sequence=1
          AND rec.import_batch_id=c.import_batch_id AND rec.target_id=c.target_id AND rec.status='IMPORTED' AND rec.id=(e.warehouse_record->>'id')::uuid) AS claims_match
      FROM naijue_erp.operation_receipt r JOIN naijue_erp.audit_change a ON a.operation_id=r.id
      JOIN naijue_erp.import_batch b ON b.id=r.target_id
      WHERE r.id=$1::uuid AND r.target_id=$2::uuid AND r.target_type='IMPORT' AND r.action='IMPORT_CORE_STAGE' AND r.status='COMMITTED'
        AND a.action=r.action AND a.object_type='IMPORT' AND a.object_id=r.target_id AND a.actor_account_id=r.actor_account_id
        AND a.old_version=1 AND a.new_version=2 AND a.after_values->>'coreSourceDigest'=$3
        AND a.after_values->>'phase'='CORE_INITIALIZED_V1' AND a.after_values->'fullFrozen'='false'::jsonb
        AND r.result_data->>'coreSourceDigest'=$3 AND r.result_data->>'phase'='CORE_INITIALIZED_V1'
        AND b.mapping_version='V2_HISTORY_NULLABLE_1' LIMIT 2`, [fixed.operationId, fixed.batchId, fixed.coreSourceDigest])).rows;
    permit(rows.length === 1 && rows[0]!.sources_match === true && rows[0]!.claims_match === true);
    const birth = rows[0]!.after_values as { coreSourceMembers: CoreSourceMembers };
    validateCoreSourceMembers(birth.coreSourceMembers);
    const identity = (await query(`/* core-settings:current-identity */ SELECT a.id,a.staff_id,a.login_enabled,s.role,s.employment_status,s.hall_id,h.enabled AS hall_enabled
      FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id=a.staff_id LEFT JOIN naijue_erp.hall h ON h.id=s.hall_id WHERE a.id=$1::uuid LIMIT 2`, [actor.accountId])).rows;
    const current = identity[0];
    permit(!signal.aborted && identity.length === 1 && current?.login_enabled === true && current.employment_status === "在职"
      && current.id === actor.accountId && (current.role === "ADMIN" || current.role === "WAREHOUSE" || references && current.role === "SALESPERSON" && actor.hallId !== null)
      && (!("role" in actor) || actor.role === current.role) && current.hall_id === actor.hallId
      && (current.hall_id === null || current.hall_enabled === true)
      && birth.coreSourceMembers.accounts.some(account => account.id === current.id && account.staff_id === current.staff_id));
    const scope = Object.freeze({ kind: "CORE_MEMBERS" as const, hallIds: Object.freeze(birth.coreSourceMembers.parties.filter(row => row.entity === "HALL").map(row => row.nativeId).sort()),
      warehouseIds: Object.freeze(birth.coreSourceMembers.parties.filter(row => row.entity === "WAREHOUSE").map(row => row.nativeId).sort()) });
    return { scope, members: birth.coreSourceMembers, role: current!.role as "ADMIN" | "WAREHOUSE" | "SALESPERSON" };
  }
  const scopeOn = async (client: object, actor: ActorContext, signal: AbortSignal) => (await membersOn(client, actor, signal)).scope;
  async function authorizeReferences(actor: ActorContext, signal: AbortSignal) {
    const client = await pool.connect();
    try { return await membersOn(client, actor, signal, true); } finally { client.release(); }
  }

  return Object.freeze({
    authorization: Object.freeze<StoreSettingsReadAuthorization>({ async authorize(actor, intent, signal) {
      const client = await pool.connect();
      try {
        const scope = await scopeOn(client, actor, signal);
        return { kind: intent.kind, operation: intent.operation, scope, references: "REFERENCES", targetId: intent.operation === "detail" ? intent.parameters.id : null };
      } finally { client.release(); }
    } }),
    capability: Object.freeze<StoreSettingsCoreReadCapability>({ profile: "COMMITTED_CORE_SETTINGS_V14", async assertReady(client, read) {
      const actual = await scopeOn(client, read.actor, read.signal), proposed = read.grant.scope;
      permit(proposed.kind === "CORE_MEMBERS" && JSON.stringify([...proposed.hallIds].sort()) === JSON.stringify(actual.hallIds)
        && JSON.stringify([...proposed.warehouseIds].sort()) === JSON.stringify(actual.warehouseIds));
    } }),
    organizationCapability: Object.freeze<OrganizationCoreReadCapability>({ profile: "COMMITTED_CORE_SETTINGS_V14", async assertReady(context, actor, kind) {
      permit(["HALL", "WAREHOUSE", "STAFF", "ACCOUNT"].includes(kind));
      const actual = await membersOn(maintenanceContextClient(context, pool), actor, new AbortController().signal);
      permit((kind !== "STAFF" && kind !== "ACCOUNT") || actual.role === "ADMIN");
      const ids = (entity: "HALL" | "WAREHOUSE" | "CUSTOMER" | "STAFF") => actual.members.parties.filter(p => p.entity === entity).map(p => p.nativeId).sort();
      const accountIds = actual.members.accounts.map(a => a.id).sort();
      return { ids: kind === "ACCOUNT" ? accountIds : ids(kind as "HALL" | "WAREHOUSE" | "STAFF"),
        hallIds: ids("HALL"), warehouseIds: ids("WAREHOUSE"), customerIds: ids("CUSTOMER"), staffIds: ids("STAFF"), accountIds };
    } }),
    partyAuthorization: Object.freeze<PartyReadAuthorization>({ async authorize(actor, intent, signal) {
      permit(intent.kind === "CUSTOMER" && ["LIST", "DETAIL", "CANDIDATES"].includes(intent.operation));
      const actual = await authorizeReferences(actor, signal); permit(intent.operation === "CANDIDATES" || actual.role !== "SALESPERSON");
      return { kind: intent.kind, operation: intent.operation, targetId: intent.operation === "DETAIL" ? intent.id : null };
    } }),
    partyCapability: Object.freeze<PartyCoreReadCapability>({ profile: "COMMITTED_CORE_SETTINGS_V14", async assertReady(client, read) {
      permit(read.intent.kind === "CUSTOMER");
      const actual = await membersOn(client, read.actor, read.signal, true); permit(read.intent.operation === "CANDIDATES" || actual.role !== "SALESPERSON");
      return actual.members.parties.filter(p => p.entity === "CUSTOMER").map(p => p.nativeId).sort();
    } }),
    catalogueAuthorization: Object.freeze<CatalogueSettingsReadAuthorization>({ async authorize(actor, intent, signal) {
      permit(intent.kind === "categories" ? intent.operation === "tree" : (intent.kind === "colors" || intent.kind === "fits") && intent.operation === "list");
      await authorizeReferences(actor, signal);
      return intent.kind === "categories" ? { kind: "categories", operation: "tree", productCounts: "NONE" } : { kind: intent.kind, operation: "list" };
    } }),
    catalogueCapability: Object.freeze<CatalogueSettingsCoreReadCapability>({ profile: "COMMITTED_CORE_SETTINGS_V14", async assertReady(client, read) {
      const actual = await membersOn(client, read.actor, read.signal, true);
      const kind = read.intent.kind === "categories" ? "CATEGORY" : read.intent.kind === "colors" ? "COLOR" : "FIT";
      const table = kind === "CATEGORY" ? "product_category" : kind === "COLOR" ? "color" : "fit";
      const rows = (await client.query(`/* core-settings:maintained-roots */ SELECT DISTINCT n.id FROM naijue_erp.${table} n
        JOIN naijue_erp.audit_change a ON a.object_id=n.id AND a.object_type=$1 AND a.action='CREATE'
        JOIN naijue_erp.operation_receipt r ON r.id=a.operation_id AND r.target_id=a.object_id AND r.target_type=a.object_type AND r.action=a.action
        WHERE n.deleted_at IS NULL AND a.old_version IS NULL AND a.new_version=1 AND a.before_values IS NULL
          AND r.status='COMMITTED' AND r.actor_account_id=a.actor_account_id AND r.completed_at=a.occurred_at
          AND a.after_values->>'id'=n.id::text AND a.after_values->'version'='1'::jsonb
          AND r.result_data->>'operationId'=r.id::text AND r.result_data->>'kind'=$1
          AND r.result_data->>'targetId'=n.id::text AND r.result_data->'version'='1'::jsonb
          AND a.actor_account_id=ANY($2::uuid[]) ORDER BY n.id`, [kind, actual.members.accounts.map(a => a.id)])).rows;
      return rows.map(row => entityId("category", row.id as string));
    } }),
    auditCapability: Object.freeze<SettingsAuditCoreReadCapability>({ profile: "COMMITTED_CORE_SETTINGS_V14", async assertReady(context, actor, signal) {
      const actual = await scopeOn(maintenanceContextClient(context, pool), actor, signal);
      maintenanceContextClient(context, pool);
      return Object.freeze({ hallIds: actual.hallIds, warehouseIds: actual.warehouseIds });
    } })
  });
}

/** Separate trusted registration entry, never selected by request data and never
 * mixed into the exact26 API graph. The real host remains hard-disabled pending
 * independent target/ACL/RLS/guard review. No issuer override or pool acquisition
 * is supplied here; this returns only a plugin, never a server or listener. */
export function createStandard27BarcodeHttpPlugin(options: {
  readonly pool: PgSalesPool;
  readonly pins: Barcode27ReviewedHostPins;
  readonly authorization: CurrentFormAuthorization;
  readonly authenticate: CurrentFormHttpOptions["authenticate"];
}) {
  const host = createStandard27BarcodeReadHost(options.pool, options.pins);
  const reader = new PostgresCurrentFormReader(host.pool, options.authorization, {
    runtime27Barcode: host.barcode, runtime27BarcodeAggregate: host.aggregate,
  });
  return createCurrentFormHttpPlugin({ authenticate: options.authenticate, reader, routeScope: "BARCODE_ONLY" });
}
