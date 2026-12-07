import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { BoundedPostgresConfig } from "../../../adapters/postgres/src/pg-core.ts";
import type { PgPool } from "../../../adapters/postgres/src/pg-core.ts";
import { PostgresAuthenticationStore } from "../../../adapters/postgres/src/auth-store.ts";
import { PostgresInventoryQueryReader } from "../../../adapters/postgres/src/inventory-query-reader.ts";
import { PostgresInventoryLedgerQueryReader } from "../../../adapters/postgres/src/inventory-query-reader.ts";
import { PostgresProductQueryReader } from "../../../adapters/postgres/src/product-query-reader.ts";
import { PostgresProductManagementQueryReader } from "../../../adapters/postgres/src/product-query-reader.ts";
import { PostgresProductDetailsQueryReader, isProductImageFileRefRetained } from "../../../adapters/postgres/src/product-query-reader.ts";
import { Ordinary27ProductWarehouseStockReader } from "../../../adapters/postgres/src/product-query-reader.ts";
import { PostgresMaintenanceCommandUnitOfWork } from "../../../adapters/postgres/src/maintenance-command-unit-of-work.ts";
import { createOrdinary27ProductCapacityFactory, PostgresProductMaintenanceUnitOfWork } from "../../../adapters/postgres/src/document-command-helpers.ts";
import { PostgresCurrentFormReader } from "../../../adapters/postgres/src/document-query-readers.ts";
import { PostgresOrdinaryDocumentListReader, type NativeOrdinaryDocumentListOptions } from "../../../adapters/postgres/src/document-query-readers.ts";
import { PostgresSalesQueryReader } from "../../../adapters/postgres/src/document-query-readers.ts";
import { PostgresSalesUnitOfWork } from "../../../adapters/postgres/src/sales-unit-of-work.ts";
import { PostgresTransferQueryReader } from "../../../adapters/postgres/src/document-query-readers.ts";
import { PostgresTransferUnitOfWork } from "../../../adapters/postgres/src/transfer-unit-of-work.ts";
import { PostgresStoreSettingsReadReader } from "../../../adapters/postgres/src/settings-readers.ts";
import { PostgresCatalogueSettingsReadReader } from "../../../adapters/postgres/src/settings-readers.ts";
import { PostgresDictionaryReadReader } from "../../../adapters/postgres/src/settings-readers.ts";
import { PostgresPartyReadReader } from "../../../adapters/postgres/src/settings-readers.ts";
import { PostgresPartyUnitOfWork } from "../../../adapters/postgres/src/maintenance-stores.ts";
import { PostgresCatalogueMaintenanceUnitOfWork } from "../../../adapters/postgres/src/maintenance-stores.ts";
import { PostgresPaymentMaintenanceUnitOfWork } from "../../../adapters/postgres/src/maintenance-stores.ts";
import { PostgresStaffMaintenanceUnitOfWork } from "../../../adapters/postgres/src/maintenance-stores.ts";
import { PostgresOrganizationMaintenanceUnitOfWork, PostgresOrganizationMaintenanceReadUnitOfWork } from "../../../adapters/postgres/src/maintenance-stores.ts";
import { PostgresSettingsAuditUnitOfWork } from "../../../adapters/postgres/src/settings-readers.ts";
import type { Runtime27CommandIssuer, Runtime27MaintenanceCapabilities } from "../../../adapters/postgres/src/document-command-helpers.ts";
import type { SourceConfirmedApplicationReadAuthorization } from "../../../adapters/postgres/src/settings-readers.ts";
import { PrivateProductMediaStage } from "../../../adapters/media/src/index.ts";
import { PrivateControlledProductMedia } from "../../../adapters/media/src/index.ts";
import { SharpProductImageCodec } from "../../../adapters/media/src/index.ts";
import type { InventoryQueryAuthorization } from "../../../packages/application/src/inventory-services.ts";
import type { SalesQueryAuthorization } from "../../../packages/application/src/sales-query-service.ts";
import type { TransferQueryAuthorization } from "../../../packages/application/src/transfer-query-service.ts";
import type { CurrentFormAuthorization } from "../../../packages/application/src/current-form-ports.ts";
import type { ControlledProductMedia, ProductQueryAuthorization } from "../../../packages/application/src/product-read-services.ts";
import type { SalesDependencies } from "../../../packages/application/src/sales-service.ts";
import type { TransferDependencies } from "../../../packages/application/src/transfer-service.ts";
import type { StoreSettingsReadAuthorization } from "../../../packages/application/src/settings-read-services.ts";
import type { ProductManagementQueryAuthorization } from "../../../packages/application/src/product-read-services.ts";
import type { CatalogueSettingsReadAuthorization } from "../../../packages/application/src/settings-read-services.ts";
import type { DictionaryReadAuthorization } from "../../../packages/application/src/settings-read-services.ts";
import type { PartyReadAuthorization } from "../../../packages/application/src/settings-read-services.ts";
import type { CredentialRequestTag } from "../../../packages/application/src/shared-primitives.ts";
import type { ProductMaintenanceTransaction, ProductMaintenanceUnitOfWork } from "../../../packages/application/src/product-maintenance-service.ts";
import { authorizeProductMaintenance } from "../../../packages/application/src/product-maintenance-service.ts";
import { activeProductRead } from "../../../packages/application/src/product-read-services.ts";
import { createNativeManualSalesBusinessRules, ordinarySalesRules } from "../../../packages/application/src/native-sales-preparation.ts";
import { createNativeManualTransferReferences, ordinaryTransferReferences } from "../../../packages/application/src/transfer-service.ts";
import { createSourcePartyAuthorization } from "../../../packages/application/src/party-maintenance-service.ts";
import { createApprovedPartyCodeAllocator } from "../../../packages/application/src/party-maintenance-service.ts";
import { createAuthenticationService } from "../../../packages/authentication/src/index.ts";
import { createNodeScryptPasswords, isNodeScryptPasswordHash, NODE_SCRYPT_DUMMY_HASH } from "../../../packages/authentication/src/index.ts";
import { createNodeMigratedLegacyPasswords, isNodeMigratedPasswordHash } from "../../../packages/authentication/src/index.ts";
import { createAuthenticationPasswordWork, gatePasswordCodec, type PasswordWorkGate } from "../../../packages/authentication/src/index.ts";
import type { AuthenticationPolicy } from "../../../packages/authentication/src/index.ts";
import { requireDomain } from "../../../packages/domain/src/index.ts";
import { entityId } from "../../../packages/domain/src/index.ts";
import type { LoginAdmission } from "./runtime-ops.ts";
import type { CapacityAdmission } from "./runtime-ops.ts";
import { observeInventoryPageCheck, observeInventoryQueryProgress } from "./request-diagnostics.ts";
import { createAuthenticationHttpPlugin, createPartySessionAuthenticator, createSalesSessionAuthenticator, createTransferSessionAuthenticator, type AuthenticationHttpOptions } from "./authentication.ts";
import { createInventoryHttpPlugin, createInventoryLedgerQueryHttpPlugin, type InventoryHttpOptions, type InventoryOutputSpoolOptions } from "./inventory-http.ts";
import { createProductDetailsQueryHttpPlugin, createProductManagementQueryHttpPlugin, createProductQueryHttpPlugin } from "./product-http.ts";
import { createProductMaintenanceHttpPlugin } from "./product-http.ts";
import { createProductMediaHttpPlugin } from "./product-http.ts";
import { createCurrentFormHttpPlugin, createSalesQueryHttpPlugin, createTransferQueryHttpPlugin } from "./document-http.ts";
import { createSalesHttpPlugin } from "./document-http.ts";
import { createTransferHttpPlugin } from "./document-http.ts";
import { createCatalogueMaintenanceHttpPlugin, createCatalogueSettingsReadHttpPlugin, createDictionaryReadHttpPlugin, createOrganizationMaintenanceHttpPlugin, createOrganizationMaintenanceReadHttpPlugin, createPartyMaintenanceHttpPlugin, createPartyReadHttpPlugin, createPaymentMaintenanceHttpPlugin, createSettingsAuditHttpPlugin, createStaffMaintenanceHttpPlugin, createStoreSettingsReadHttpPlugin } from "./settings-http.ts";

export interface PostgresReadApiExplicitAuthorization { readonly mode?: never; readonly inventory: InventoryQueryAuthorization; readonly sales: SalesQueryAuthorization; readonly transfers: TransferQueryAuthorization; readonly products: ProductQueryAuthorization }
export interface PostgresReadApiNativeAuthorization { readonly mode: "source-confirmed-native"; readonly inventory?: never; readonly sales?: never; readonly transfers?: never; readonly products?: never }
export type PostgresReadApiAuthorization = PostgresReadApiExplicitAuthorization | PostgresReadApiNativeAuthorization;
export interface PostgresReadApiOptions {
  readonly capacityAdmission?: CapacityAdmission; readonly inventoryOutputSpool?: InventoryOutputSpoolOptions; readonly postgres: BoundedPostgresConfig;
  readonly authentication: { readonly trustedOrigin: string; readonly now: () => string; readonly policy: AuthenticationPolicy; readonly credentialCompatibility?: "legacy-pbkdf2-v1"; readonly work?: { readonly passwordGate: PasswordWorkGate; readonly loginAdmission: LoginAdmission } };
  readonly authorization: PostgresReadApiAuthorization; readonly productMedia: ControlledProductMedia | null; readonly currentForms?: { readonly authorization: CurrentFormAuthorization };
}
export interface PostgresReadApi { readonly app: FastifyInstance; close(): Promise<void>; readonly postgresBackgroundFailureCount: number; readiness?(signal?: AbortSignal): Promise<boolean> }
export interface PostgresApplicationApi extends PostgresReadApi { readonly trustedOrigin: string }
export interface PostgresDocumentCommandsCapability { readonly sales: Omit<SalesDependencies, "unitOfWork" | "now">; readonly transfers: Omit<TransferDependencies, "unitOfWork" | "now">; readonly nativeManualSalesPreparation: true; readonly nativeManualTransferPreparation: true }
export interface ProductMediaConfiguration { readonly root: string; readonly rootKey: string; readonly publicRoots: readonly string[] }
export interface PostgresApplicationApiOptions extends PostgresReadApiOptions {
  readonly organizationMaintenance?: true; readonly catalogueMaintenance?: true; readonly paymentMaintenance?: true; readonly partyMaintenance?: true; readonly productMaintenance?: true;
  readonly staffMaintenance?: { readonly credentialRequestTag: CredentialRequestTag | null };
  readonly nativeReadExtensions?: { readonly profile: "source-confirmed-r1-v1" }; readonly documentCommands?: PostgresDocumentCommandsCapability;
  readonly storeSettingsRead?: { readonly authorization: StoreSettingsReadAuthorization }; readonly productManagementRead?: { readonly authorization: ProductManagementQueryAuthorization };
  readonly catalogueSettingsRead?: { readonly authorization: CatalogueSettingsReadAuthorization }; readonly dictionaryRead?: { readonly authorization: DictionaryReadAuthorization };
  readonly partyRead?: { readonly authorization: PartyReadAuthorization };
}
export interface RegisteredAuthRoutes { readonly authentication: AuthenticationHttpOptions; readonly authenticate: ReturnType<typeof createSalesSessionAuthenticator>; readonly authenticateTransfer: ReturnType<typeof createTransferSessionAuthenticator>; readonly authenticateParty: ReturnType<typeof createPartySessionAuthenticator> }

export function registerAuthRoutes(app: FastifyInstance, pool: PgPool, auth: PostgresReadApiOptions["authentication"], capacity: CapacityAdmission): RegisteredAuthRoutes {
  const work = auth.work!, migrated = auth.credentialCompatibility === "legacy-pbkdf2-v1";
  const service = createAuthenticationService({
    store: new PostgresAuthenticationStore(pool), now: auth.now, policy: auth.policy, sessionAdmission: { acquire: signal => capacity.acquire("session", signal) },
    passwords: createAuthenticationPasswordWork(migrated ? createNodeMigratedLegacyPasswords() : createNodeScryptPasswords(), work.passwordGate, { supports: migrated ? isNodeMigratedPasswordHash : isNodeScryptPasswordHash, dummyHash: NODE_SCRYPT_DUMMY_HASH }),
  });
  const authentication: AuthenticationHttpOptions = Object.freeze({ service, trustedOrigin: auth.trustedOrigin, loginAdmission: work.loginAdmission });
  app.register(createAuthenticationHttpPlugin(authentication));
  return Object.freeze({ authentication, authenticate: createSalesSessionAuthenticator(authentication), authenticateTransfer: createTransferSessionAuthenticator(authentication), authenticateParty: createPartySessionAuthenticator(authentication) });
}
export function registerInventoryRoutes(app: FastifyInstance, { pool, authenticate, authorization, issuer, outputSpool }: { readonly pool: PgPool; readonly authenticate: InventoryHttpOptions["authenticate"]; readonly authorization: InventoryQueryAuthorization; readonly issuer: Runtime27CommandIssuer; readonly outputSpool?: InventoryOutputSpoolOptions | undefined }): void {
  app.register(createInventoryHttpPlugin({ authenticate, ...(outputSpool === undefined ? {} : { outputSpool }), dependencies: { authorization, reader: new PostgresInventoryQueryReader(pool, issuer.ordinaryRead, observeInventoryPageCheck, observeInventoryQueryProgress) } }));
  app.register(createInventoryLedgerQueryHttpPlugin({ authenticate, dependencies: { authorization, reader: new PostgresInventoryLedgerQueryReader(pool, issuer.ordinaryRead) } }));
}
export function registerSalesRoutes(app: FastifyInstance, { pool, auth: { authenticate }, authorization, issuer, now, currentForms, documentCommands }: { readonly pool: PgPool; readonly auth: RegisteredAuthRoutes; readonly authorization: SalesQueryAuthorization; readonly issuer: Runtime27CommandIssuer; readonly now: () => string; readonly currentForms?: { readonly authorization: CurrentFormAuthorization } | undefined; readonly documentCommands?: PostgresDocumentCommandsCapability | undefined }): void {
  if (issuer) {
    const ordinary: NativeOrdinaryDocumentListOptions = { profile: "source-confirmed-unified-native-v1", runtime27: issuer.ordinaryRead };
    const lists = new PostgresOrdinaryDocumentListReader(pool, ordinary), sales = new PostgresSalesQueryReader(pool, ordinary);
    app.register(createSalesQueryHttpPlugin({ authenticate, listProfile: "ordinary-v1", ordinaryHistory: true, dependencies: { authorization, reader: { readList: lists.readSalesList.bind(lists), readTotals: lists.readSalesTotals.bind(lists), readDetail: sales.readDetail.bind(sales), readViewDetail: sales.readViewDetail.bind(sales), readEditDetail: sales.readEditDetail.bind(sales), readReferences: sales.readReferences.bind(sales), readHistory: sales.readHistory.bind(sales) } } }));
  }
  if (currentForms) app.register(createCurrentFormHttpPlugin({ authenticate, reader: new PostgresCurrentFormReader(pool, currentForms.authorization, { runtime27Ordinary: issuer.ordinaryRead }) }));
  if (documentCommands) {
    const base: SalesDependencies = { ...documentCommands.sales, now, unitOfWork: new PostgresSalesUnitOfWork(pool, { runtime27: issuer.runtime27 }) }, native = createNativeManualSalesBusinessRules(), orig = base.rules;
    const dependencies: SalesDependencies = orig !== ordinarySalesRules ? { ...base, rules: { async assertDraftChange(...a) { await orig.assertDraftChange(...a); await native.assertDraftChange(...a); }, async assertReferencesAndEconomics(...a) { await orig.assertReferencesAndEconomics(...a); await native.assertReferencesAndEconomics(...a); } } } : base;
    app.register(createSalesHttpPlugin({ authenticate, dependencies }));
  }
}
export function registerTransferRoutes(app: FastifyInstance, { pool, auth: { authenticateTransfer }, authorization, issuer, now, documentCommands }: { readonly pool: PgPool; readonly auth: RegisteredAuthRoutes; readonly authorization: TransferQueryAuthorization; readonly issuer: Runtime27CommandIssuer; readonly now: () => string; readonly documentCommands?: PostgresDocumentCommandsCapability | undefined }): void {
  if (issuer) {
    const ordinary: NativeOrdinaryDocumentListOptions = { profile: "source-confirmed-unified-native-v1", runtime27: issuer.ordinaryRead };
    const lists = new PostgresOrdinaryDocumentListReader(pool, ordinary), transfers = new PostgresTransferQueryReader(pool, ordinary);
    app.register(createTransferQueryHttpPlugin({ authenticate: authenticateTransfer, listProfile: "ordinary-v1", ordinaryHistory: true, dependencies: { authorization, reader: { readList: lists.readTransferList.bind(lists), readTotals: lists.readTransferTotals.bind(lists), readDetail: transfers.readDetail.bind(transfers), readHistory: transfers.readHistory.bind(transfers), readWarehouses: transfers.readWarehouses.bind(transfers) } } }));
  }
  if (documentCommands) {
    const base: TransferDependencies = { ...documentCommands.transfers, now, unitOfWork: new PostgresTransferUnitOfWork(pool, { runtime27: issuer.runtime27 }) };
    if (typeof base.references?.assertValid !== "function") throw new TypeError("Document commands require complete transfer reference validation");
    const native = createNativeManualTransferReferences(), orig = base.references;
    app.register(createTransferHttpPlugin({ authenticate: authenticateTransfer, dependencies: orig !== ordinaryTransferReferences ? { ...base, references: { async assertValid(...a) { await orig.assertValid(...a); await native.assertValid(...a); }, async assertLockedBalances(...a) { await orig.assertLockedBalances?.(...a); await native.assertLockedBalances?.(...a); } } } : base }));
  }
}
export function registerProductRoutes(app: FastifyInstance, { pool, options, auth: { authenticate }, capacity, issuer, maintenanceProof, policies, extensions, media }: { readonly pool: PgPool; readonly options: PostgresApplicationApiOptions; readonly auth: RegisteredAuthRoutes; readonly capacity: CapacityAdmission; readonly issuer: Runtime27CommandIssuer | null; readonly maintenanceProof: Runtime27MaintenanceCapabilities | null; readonly policies: { readonly inventory: InventoryQueryAuthorization; readonly products: ProductQueryAuthorization }; readonly extensions: SourceConfirmedApplicationReadAuthorization | null; readonly media?: ProductMediaConfiguration | undefined }): void {
  const now = options.authentication.now, newId = () => randomUUID(), productReader = new PostgresProductQueryReader(pool, issuer?.ordinaryRead);
  let productMedia = options.productMedia;
  if (issuer && options.productMaintenance && media === undefined) app.register(createProductMaintenanceHttpPlugin({ authenticate, dependencies: { unitOfWork: new PostgresProductMaintenanceUnitOfWork(new PostgresMaintenanceCommandUnitOfWork(pool), { ordinary27Capacity: createOrdinary27ProductCapacityFactory(pool, issuer.runtime27), deletionGuard: null }), now, newId, media: options.productMedia } }));
  if (media !== undefined) {
    if (!issuer || !maintenanceProof) throw new TypeError("Private media requires the exact35 runtime");
    const originalWork = new PostgresProductMaintenanceUnitOfWork(new PostgresMaintenanceCommandUnitOfWork(pool), { deletionGuard: null, ordinary27Capacity: createOrdinary27ProductCapacityFactory(pool, issuer.runtime27), mediaWriteCapability: maintenanceProof.productMediaWrite, imageColorSwapCapability: maintenanceProof.imageColorSwap });
    const currentWork = new AsyncLocalStorage<{ tx: ProductMaintenanceTransaction; active: boolean }>();
    const unitOfWork: ProductMaintenanceUnitOfWork = { seasonContract: "product-season-array-v1", transaction: fn => originalWork.transaction(async tx => { const scope = { tx, active: true }; try { return await currentWork.run(scope, () => fn(tx)); } finally { scope.active = false; } }) };
    const stage = new PrivateProductMediaStage({
      ...media, codec: new SharpProductImageCodec(), now: () => new Date(now()),
      async isRetainedUpload(uploadId, sig) { return isProductImageFileRefRetained(pool, issuer.ordinaryRead, `staged-product-media:${uploadId}`, sig); },
      async authorize(req, sig) {
        activeProductRead(sig); const action = req.productId === null ? "CREATE" : "EDIT";
        if (req.purpose === "CONSUME") { const scope = currentWork.getStore(); requireDomain(scope?.active, "PRODUCT_MEDIA_NOT_READY", "Original active product transaction required"); await authorizeProductMaintenance(scope.tx.evidence, req.actor, action); }
        else await originalWork.transaction(async tx => { await authorizeProductMaintenance(tx.evidence, req.actor, action); if (req.productId !== null) { const p = await tx.load(req.productId); requireDomain(p !== undefined, "PRODUCT_NOT_FOUND", "Product unavailable"); requireDomain(p.product.deletedAt === null, "PRODUCT_DELETED", "Deleted product is read-only"); } });
        activeProductRead(sig);
      },
    });
    const controlled = new PrivateControlledProductMedia({ deliveryOrigin: options.authentication.trustedOrigin, basePath: "/api", privateRoots: { [media.rootKey]: media.root }, publicRoots: media.publicRoots, manifests: stage.createManifestResolver(), authorization: policies.products, reader: productReader });
    productMedia = controlled;
    app.register(createProductMaintenanceHttpPlugin({ authenticate, dependencies: { unitOfWork, now, newId, newImageId: newId, imageStage: stage, media: controlled } }));
    app.register(createProductMediaHttpPlugin({ authenticate, provider: controlled, imageStage: stage, capacityAdmission: capacity }));
  }
  app.register(createProductQueryHttpPlugin({ authenticate, dependencies: { authorization: policies.products, reader: productReader, media: productMedia } }));
  if (extensions) {
    app.register(createProductManagementQueryHttpPlugin({ authenticate, dependencies: { authorization: extensions.productManagement, reader: new PostgresProductManagementQueryReader(pool, issuer?.ordinaryRead) } }));
    if (issuer) app.register(createProductDetailsQueryHttpPlugin({ authenticate, dependencies: { authorization: extensions.productDetails, reader: new PostgresProductDetailsQueryReader(pool, issuer.ordinaryRead), stockReader: new Ordinary27ProductWarehouseStockReader(pool, policies.inventory, issuer.ordinaryRead) } }));
  }
  if (options.productManagementRead) app.register(createProductManagementQueryHttpPlugin({ authenticate, dependencies: { authorization: options.productManagementRead.authorization, reader: new PostgresProductManagementQueryReader(pool, issuer?.ordinaryRead) } }));
}
export function registerSettingsRoutes(app: FastifyInstance, { pool, options, auth: { authenticate, authenticateParty }, issuer, maintenanceProof, extensions }: { readonly pool: PgPool; readonly options: PostgresApplicationApiOptions; readonly auth: RegisteredAuthRoutes; readonly issuer: Runtime27CommandIssuer | null; readonly maintenanceProof: Runtime27MaintenanceCapabilities | null; readonly extensions: SourceConfirmedApplicationReadAuthorization | null }): void {
  const now = options.authentication.now, work = options.authentication.work!, newId = () => randomUUID();
  if (issuer && (options.organizationMaintenance || options.catalogueMaintenance || options.paymentMaintenance || options.staffMaintenance)) {
    const driver = new PostgresMaintenanceCommandUnitOfWork(pool, issuer.runtime27);
    if (options.organizationMaintenance) app.register(createOrganizationMaintenanceHttpPlugin({ authenticate, dependencies: { unitOfWork: new PostgresOrganizationMaintenanceUnitOfWork(driver), now, newId } }));
    if (options.catalogueMaintenance) app.register(createCatalogueMaintenanceHttpPlugin({ authenticate, dependencies: { unitOfWork: new PostgresCatalogueMaintenanceUnitOfWork(driver, maintenanceProof?.categoryOrderWrite), now, newId } }));
    if (options.staffMaintenance) {
      const tag = options.staffMaintenance.credentialRequestTag;
      app.register(createStaffMaintenanceHttpPlugin({ authenticate, dependencies: { unitOfWork: new PostgresStaffMaintenanceUnitOfWork(driver), now, newId, credentials: tag === null ? null : { passwords: gatePasswordCodec(createNodeScryptPasswords(), work.passwordGate, "authenticated"), credentialRequestTag: tag, assertNewPassword: options.authentication.policy.assertNewPassword.bind(options.authentication.policy) } } }));
    }
    if (options.paymentMaintenance) app.register(createPaymentMaintenanceHttpPlugin({ authenticate, dependencies: { unitOfWork: new PostgresPaymentMaintenanceUnitOfWork(driver), now, newId } }));
  }
  if (issuer && options.partyMaintenance) app.register(createPartyMaintenanceHttpPlugin({ authenticate: authenticateParty, includeReadRoutes: false, dependencies: { unitOfWork: new PostgresPartyUnitOfWork(pool), authorization: createSourcePartyAuthorization(), codes: createApprovedPartyCodeAllocator(), now, newId: kind => entityId(kind, randomUUID()) } }));
  if (extensions) {
    app.register(createStoreSettingsReadHttpPlugin({ authenticate, dependencies: { authorization: extensions.settings, reader: new PostgresStoreSettingsReadReader(pool) } }));
    app.register(createCatalogueSettingsReadHttpPlugin({ authenticate, ...(options.catalogueMaintenance ? { exactReadback: true as const } : {}), dependencies: { authorization: extensions.catalogueSettings, reader: new PostgresCatalogueSettingsReadReader(pool, issuer?.ordinaryRead) } }));
    app.register(createDictionaryReadHttpPlugin({ authenticate, dependencies: { authorization: extensions.dictionary, reader: new PostgresDictionaryReadReader(pool) } }));
    app.register(createPartyReadHttpPlugin({ authenticate: authenticateParty, dependencies: { authorization: extensions.party, reader: new PostgresPartyReadReader(pool) } }));
    app.register(createOrganizationMaintenanceReadHttpPlugin({ authenticate, unitOfWork: new PostgresOrganizationMaintenanceReadUnitOfWork(new PostgresMaintenanceCommandUnitOfWork(pool)) }));
    app.register(createSettingsAuditHttpPlugin({ authenticate, reader: new PostgresSettingsAuditUnitOfWork(new PostgresMaintenanceCommandUnitOfWork(pool)) }));
  }
  if (options.storeSettingsRead) app.register(createStoreSettingsReadHttpPlugin({ authenticate, dependencies: { authorization: options.storeSettingsRead.authorization, reader: new PostgresStoreSettingsReadReader(pool) } }));
  if (options.catalogueSettingsRead) app.register(createCatalogueSettingsReadHttpPlugin({ authenticate, ...(options.catalogueMaintenance ? { exactReadback: true as const } : {}), dependencies: { authorization: options.catalogueSettingsRead.authorization, reader: new PostgresCatalogueSettingsReadReader(pool, issuer?.ordinaryRead) } }));
  if (options.dictionaryRead) app.register(createDictionaryReadHttpPlugin({ authenticate, dependencies: { authorization: options.dictionaryRead.authorization, reader: new PostgresDictionaryReadReader(pool) } }));
  if (options.partyRead) app.register(createPartyReadHttpPlugin({ authenticate: authenticateParty, dependencies: { authorization: options.partyRead.authorization, reader: new PostgresPartyReadReader(pool) } }));
}
