import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import { BoundedPostgresPool } from "../../../adapters/postgres/src/bounded-pool.ts";
import type { BoundedPostgresConfig, PostgresPoolDriverFactory } from "../../../adapters/postgres/src/bounded-pool.ts";
import { PostgresAuthenticationStore } from "../../../adapters/postgres/src/auth-store.ts";
import { PostgresInventoryQueryReader } from "../../../adapters/postgres/src/inventory-query-reader.ts";
import { PostgresInventoryLedgerQueryReader } from "../../../adapters/postgres/src/inventory-ledger-query-reader.ts";
import { PostgresProductQueryReader } from "../../../adapters/postgres/src/product-query-reader.ts";
import { PostgresCurrentFormReader } from "../../../adapters/postgres/src/current-form-reader.ts";
import { createSourceConfirmedPostgresReadAuthorization } from "../../../adapters/postgres/src/source-confirmed-read-authorization.ts";
import type { PgReadAuthorizationPool } from "../../../adapters/postgres/src/source-confirmed-read-authorization.ts";
import { PostgresStoreSettingsReadReader } from "../../../adapters/postgres/src/store-settings-read-reader.ts";
import { PostgresSalesUnitOfWork } from "../../../adapters/postgres/src/sales-unit-of-work.ts";
import { PostgresTransferUnitOfWork } from "../../../adapters/postgres/src/transfer-unit-of-work.ts";
import { PostgresProductManagementQueryReader } from "../../../adapters/postgres/src/product-management-query-reader.ts";
import { PostgresCatalogueSettingsReadReader } from "../../../adapters/postgres/src/catalogue-settings-read-reader.ts";
import { PostgresDictionaryReadReader } from "../../../adapters/postgres/src/dictionary-read-reader.ts";
import { PostgresPartyReadReader } from "../../../adapters/postgres/src/party-read-reader.ts";
import { PostgresPartyUnitOfWork } from "../../../adapters/postgres/src/party-maintenance-store.ts";
import { PostgresProductDetailsQueryReader } from "../../../adapters/postgres/src/product-details-query-reader.ts";
import { Ordinary27ProductWarehouseStockReader } from "../../../adapters/postgres/src/ordinary27-product-warehouse-stock-reader.ts";
import { PostgresProductWarehouseStockReader } from "../../../adapters/postgres/src/product-warehouse-stock-reader.ts";
import { PostgresMaintenanceCommandUnitOfWork, maintenanceContextClient } from "../../../adapters/postgres/src/maintenance-command-unit-of-work.ts";
import { PostgresCatalogueMaintenanceUnitOfWork } from "../../../adapters/postgres/src/catalogue-maintenance-store.ts";
import { PostgresPaymentMaintenanceUnitOfWork } from "../../../adapters/postgres/src/payment-maintenance-store.ts";
import { PostgresStaffMaintenanceUnitOfWork } from "../../../adapters/postgres/src/staff-maintenance-store.ts";
import { PostgresOrganizationMaintenanceUnitOfWork, PostgresOrganizationMaintenanceReadUnitOfWork } from "../../../adapters/postgres/src/organization-maintenance-store.ts";
import { PostgresSettingsAuditUnitOfWork } from "../../../adapters/postgres/src/settings-audit-reader.ts";
import { PostgresProductMaintenanceUnitOfWork } from "../../../adapters/postgres/src/product-maintenance-store.ts";
import { createOrdinary27ProductCapacityFactory } from "../../../adapters/postgres/src/ordinary27-product-capacity.ts";
import { createRuntime27CommandIssuer, createRuntime27MaintenanceCapabilities, verifyDatabaseSchemaReady } from "../../../adapters/postgres/src/runtime27-command-issuer.ts";
import { PrivateProductMediaStage } from "../../../adapters/media/src/product-media-stage.ts";
import { PrivateControlledProductMedia } from "../../../adapters/media/src/controlled-product-media.ts";
import { SharpProductImageCodec } from "../../../adapters/media/src/sharp-product-image-codec.ts";
import { acquireReadClient, awaitRead } from "../../../packages/application/src/read-resource.ts";
import type { InventoryQueryAuthorization } from "../../../packages/application/src/inventory-query-contracts.ts";
import type { SalesQueryAuthorization } from "../../../packages/application/src/sales-query-ports.ts";
import type { TransferQueryAuthorization } from "../../../packages/application/src/transfer-query-ports.ts";
import type { CurrentFormAuthorization } from "../../../packages/application/src/current-form-ports.ts";
import { createSourceConfirmedTransferQueryAuthorization } from "../../../packages/application/src/transfer-query-service.ts";
import type { ControlledProductMedia, ProductQueryAuthorization } from "../../../packages/application/src/product-query-ports.ts";
import type { SalesDependencies, ActorContext } from "../../../packages/application/src/ports.ts";
import type { TransferDependencies } from "../../../packages/application/src/transfer-ports.ts";
import type { StoreSettingsReadAuthorization } from "../../../packages/application/src/store-settings-read-ports.ts";
import type { ProductManagementQueryAuthorization } from "../../../packages/application/src/product-management-query-ports.ts";
import type { CatalogueSettingsReadAuthorization } from "../../../packages/application/src/catalogue-settings-read-ports.ts";
import type { DictionaryReadAuthorization } from "../../../packages/application/src/dictionary-read-ports.ts";
import type { PartyReadAuthorization } from "../../../packages/application/src/party-read-ports.ts";
import type { ProductDetailsQueryAuthorization } from "../../../packages/application/src/product-details-query-ports.ts";
import type { CredentialRequestTag } from "../../../packages/application/src/maintenance-commit-ports.ts";
import type { ProductMaintenanceTransaction, ProductMaintenanceUnitOfWork } from "../../../packages/application/src/product-maintenance-ports.ts";
import { authorizeProductMaintenance } from "../../../packages/application/src/product-maintenance-authorization.ts";
import { activeProductRead } from "../../../packages/application/src/product-query-validation.ts";
import { createSourcePartyAuthorization } from "../../../packages/application/src/party-maintenance-policy.ts";
import { createApprovedPartyCodeAllocator } from "../../../packages/application/src/party-numbering.ts";
import type { AuthenticationPolicy } from "../../../packages/authentication/src/ports.ts";
import { createAuthenticationService } from "../../../packages/authentication/src/service.ts";
import { createNodeScryptPasswords, isNodeScryptPasswordHash, NODE_SCRYPT_DUMMY_HASH } from "../../../packages/authentication/src/passwords.ts";
import { createNodeMigratedLegacyPasswords, isNodeMigratedPasswordHash } from "../../../packages/authentication/src/legacy-passwords.ts";
import { createAuthenticationPasswordWork, gatePasswordCodec } from "../../../packages/authentication/src/password-work-gate.ts";
import type { PasswordWorkGate } from "../../../packages/authentication/src/password-work-gate.ts";
import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import type { LoginAdmission } from "./login-admission.ts";
import type { CapacityAdmission } from "./capacity-admission.ts";
import { installRequestDiagnostics, observeInventoryPageCheck, observeInventoryQueryProgress, observeRequestStage, requestDiagnostic } from "./request-diagnostics.ts";
import { createAuthenticationHttpPlugin, createSalesSessionAuthenticator } from "./authentication.ts";
import { createTransferSessionAuthenticator } from "./transfer-authentication.ts";
import { createPartySessionAuthenticator } from "./party-authentication.ts";
import { createInventoryHttpPlugin, type InventoryOutputSpoolOptions } from "./inventory-http.ts";
import { createInventoryLedgerQueryHttpPlugin } from "./inventory-ledger-query-http.ts";
import { registerDocumentQueryRoutes } from "./register-document-query-routes.ts";
import { createProductQueryHttpPlugin } from "./product-query-http.ts";
import { createCurrentFormHttpPlugin } from "./current-form-http.ts";
import { createAuthenticatedDocumentCommandsPlugin } from "./authenticated-document-commands.ts";
import { createStoreSettingsReadHttpPlugin } from "./store-settings-read-http.ts";
import { createProductManagementQueryHttpPlugin } from "./product-management-query-http.ts";
import { createCatalogueSettingsReadHttpPlugin } from "./catalogue-settings-read-http.ts";
import { createDictionaryReadHttpPlugin } from "./dictionary-read-http.ts";
import { createPartyReadHttpPlugin } from "./party-read-http.ts";
import { createPartyMaintenanceHttpPlugin } from "./party-maintenance-http.ts";
import { createProductDetailsQueryHttpPlugin } from "./product-details-query-http.ts";
import { createCatalogueMaintenanceHttpPlugin } from "./catalogue-maintenance-http.ts";
import { createPaymentMaintenanceHttpPlugin } from "./payment-maintenance-http.ts";
import { createStaffMaintenanceHttpPlugin } from "./staff-maintenance-http.ts";
import { createOrganizationMaintenanceHttpPlugin, createOrganizationMaintenanceReadHttpPlugin } from "./organization-maintenance-http.ts";
import { createSettingsAuditHttpPlugin } from "./settings-audit-http.ts";
import { createProductMaintenanceHttpPlugin } from "./product-maintenance-http.ts";
import { createProductMediaHttpPlugin } from "./product-media-http.ts";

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
  readonly capacityAdmission?: CapacityAdmission;
  readonly inventoryOutputSpool?: InventoryOutputSpoolOptions;
  readonly postgres: BoundedPostgresConfig;
  readonly authentication: {
    readonly trustedOrigin: string;
    readonly now: () => string;
    readonly policy: AuthenticationPolicy;
    readonly credentialCompatibility?: "legacy-pbkdf2-v1";
    readonly work?: { readonly passwordGate: PasswordWorkGate; readonly loginAdmission: LoginAdmission };
  };
  readonly authorization: PostgresReadApiAuthorization;
  readonly productMedia: ControlledProductMedia | null;
  readonly currentForms?: { readonly authorization: CurrentFormAuthorization };
}

export interface PostgresReadApi {
  readonly app: FastifyInstance;
  close(): Promise<void>;
  readonly postgresBackgroundFailureCount: number;
  readiness?(signal?: AbortSignal): Promise<boolean>;
}
export interface PostgresApplicationApi extends PostgresReadApi {
  readonly trustedOrigin: string;
}
export interface PostgresDocumentCommandsCapability {
  readonly sales: Omit<SalesDependencies, "unitOfWork" | "now">;
  readonly transfers: Omit<TransferDependencies, "unitOfWork" | "now">;
  readonly nativeManualSalesPreparation: true;
  readonly nativeManualTransferPreparation: true;
}
export interface ProductMediaConfiguration {
  readonly root: string;
  readonly rootKey: string;
  readonly publicRoots: readonly string[];
}
export interface PostgresApplicationApiOptions extends PostgresReadApiOptions {
  readonly organizationMaintenance?: true;
  readonly catalogueMaintenance?: true;
  readonly paymentMaintenance?: true;
  readonly partyMaintenance?: true;
  readonly productMaintenance?: true;
  readonly staffMaintenance?: { readonly credentialRequestTag: CredentialRequestTag | null };
  readonly nativeReadExtensions?: { readonly profile: "source-confirmed-r1-v1" };
  readonly documentCommands?: PostgresDocumentCommandsCapability;
  readonly storeSettingsRead?: { readonly authorization: StoreSettingsReadAuthorization };
  readonly productManagementRead?: { readonly authorization: ProductManagementQueryAuthorization };
  readonly catalogueSettingsRead?: { readonly authorization: CatalogueSettingsReadAuthorization };
  readonly dictionaryRead?: { readonly authorization: DictionaryReadAuthorization };
  readonly partyRead?: { readonly authorization: PartyReadAuthorization };
}

export interface SourceConfirmedApplicationReadAuthorization {
  readonly settings: StoreSettingsReadAuthorization;
  readonly productManagement: ProductManagementQueryAuthorization;
  readonly catalogueSettings: CatalogueSettingsReadAuthorization;
  readonly dictionary: DictionaryReadAuthorization;
  readonly party: PartyReadAuthorization;
  readonly productDetails: ProductDetailsQueryAuthorization;
}

export function createSourceConfirmedApplicationReadAuthorization(pool: PgReadAuthorizationPool): SourceConfirmedApplicationReadAuthorization {
  if (typeof pool?.connect !== "function") throw new TypeError("Explicit shared native read pool required");
  const allowed = (condition: unknown): void => requireDomain(condition, "FORBIDDEN", "Current native read authority unavailable");
  async function current(actor: ActorContext, signal: AbortSignal): Promise<"ADMIN" | "WAREHOUSE" | "SALESPERSON"> {
    allowed(!signal.aborted);
    entityId("account", actor.accountId);
    if (actor.hallId !== null) entityId("hall", actor.hallId);
    const cancelled = () => new Error("Current read authority check cancelled");
    const client = await acquireReadClient(pool, signal, cancelled);
    let released = false;
    const release = (error?: Error) => { if (!released) { released = true; client.release(error); } };
    try {
      allowed(!signal.aborted);
      const rows = (await awaitRead(client.query(`/* application-read:identity */ SELECT a.id account_id,a.staff_id,a.login_enabled,
        s.role,s.employment_status,s.hall_id,h.id native_hall_id,h.enabled hall_enabled
        FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id=a.staff_id
        LEFT JOIN naijue_erp.hall h ON h.id=s.hall_id WHERE a.id=$1::uuid LIMIT 2`, [actor.accountId]), signal, cancelled, () => release(cancelled()))).rows;
      allowed(!signal.aborted && rows.length === 1);
      const row = rows[0]!;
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
    settings: Object.freeze<StoreSettingsReadAuthorization>({
      async authorize(actor, intent, signal) {
        allowed((intent.kind === "stores" || intent.kind === "warehouses") && (intent.operation === "list" || intent.operation === "detail"));
        allowed(await current(actor, signal) !== "SALESPERSON");
        return { kind: intent.kind, operation: intent.operation, scope: { kind: "ALL" }, references: "REFERENCES", targetId: intent.operation === "detail" ? intent.parameters.id : null };
      },
    }),
    productManagement: Object.freeze<ProductManagementQueryAuthorization>({
      async authorize(actor, intent, signal) {
        allowed(intent.kind === "list" || intent.kind === "candidates");
        const role = await current(actor, signal);
        return { kind: "all", totalStock: "all-warehouses", ...(role === "SALESPERSON" ? { hideSupplier: true as const, hideYear: true as const } : {}) };
      },
    }),
    catalogueSettings: Object.freeze<CatalogueSettingsReadAuthorization>({
      async authorize(actor, intent, signal) {
        allowed(intent.kind === "categories" ? intent.operation === "tree" : (intent.kind === "colors" || intent.kind === "fits") && intent.operation === "list");
        await current(actor, signal);
        return intent.kind === "categories" ? { kind: "categories", operation: "tree", productCounts: "ALL" } : { kind: intent.kind, operation: "list" };
      },
    }),
    dictionary: Object.freeze<DictionaryReadAuthorization>({
      async authorize(actor, intent, signal) {
        allowed((intent.kind === "size-groups" || intent.kind === "seasons" || intent.kind === "barcode-schemes")
          && (intent.operation === "list" || (intent.kind === "barcode-schemes" && intent.operation === "detail")));
        await current(actor, signal);
        return { kind: intent.kind, targetId: intent.operation === "detail" ? intent.parameters.schemeId : null };
      },
    }),
    party: Object.freeze<PartyReadAuthorization>({
      async authorize(actor, intent, signal) {
        allowed((intent.kind === "CUSTOMER" || intent.kind === "SUPPLIER") && ["LIST", "DETAIL", "CANDIDATES"].includes(intent.operation));
        const role = await current(actor, signal);
        allowed(role !== "SALESPERSON" || (intent.kind === "CUSTOMER" && intent.operation === "CANDIDATES"));
        return { kind: intent.kind, operation: intent.operation, targetId: intent.operation === "DETAIL" ? intent.id : null };
      },
    }),
    productDetails: Object.freeze<ProductDetailsQueryAuthorization>({
      async authorize(actor, intent, signal) {
        allowed(["prices", "barcodes", "stock"].includes(intent.kind));
        await current(actor, signal);
        return { kind: intent.kind, productId: entityId("product", intent.parameters.productId) };
      },
    }),
  });
}

function exactHttpsOrigin(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value && !url.username && !url.password;
  } catch {
    return false;
  }
}

export async function createPostgresReadApi(options: PostgresReadApiOptions, createDriver?: PostgresPoolDriverFactory): Promise<PostgresReadApi> {
  return composePostgresApi({ options, createDriver, runtime35: false });
}

export async function createPostgresApplicationApi(options: PostgresApplicationApiOptions, createDriver?: PostgresPoolDriverFactory): Promise<PostgresApplicationApi> {
  if (!options || typeof options !== "object") throw new TypeError("Explicit application configuration required");
  return await composePostgresApi({ options, createDriver, runtime35: false }) as PostgresApplicationApi;
}

export async function createPostgresRuntime35ApplicationApi(
  options: PostgresApplicationApiOptions,
  createDriver?: PostgresPoolDriverFactory,
  media?: ProductMediaConfiguration,
): Promise<PostgresApplicationApi> {
  if (!options || typeof options !== "object" || !options.documentCommands || !options.currentForms) {
    throw new TypeError("Exact35 native document commands and current forms required");
  }
  return await composePostgresApi({ options, createDriver, runtime35: true, media }) as PostgresApplicationApi;
}

async function composePostgresApi({
  options,
  createDriver,
  runtime35,
  media,
}: {
  readonly options: PostgresApplicationApiOptions;
  readonly createDriver: PostgresPoolDriverFactory | undefined;
  readonly runtime35: boolean;
  readonly media?: ProductMediaConfiguration | undefined;
}): Promise<PostgresReadApi | PostgresApplicationApi> {
  const auth = options?.authentication;
  const work = auth?.work;
  const capacity = options?.capacityAdmission;
  if (!exactHttpsOrigin(auth?.trustedOrigin) || typeof auth?.now !== "function" || !auth.policy
    || typeof work?.passwordGate?.run !== "function" || typeof work?.loginAdmission?.acquire !== "function"
    || typeof capacity?.acquire !== "function" || typeof capacity?.close !== "function") {
    throw new TypeError("PostgreSQL API requires explicit HTTPS origin, authentication, password work, login admission and capacity admission");
  }

  const ownedPool = new BoundedPostgresPool(options.postgres, createDriver, observeRequestStage);
  let app: FastifyInstance | undefined;
  let closing = false;
  try {
    const issuer = runtime35
      ? createRuntime27CommandIssuer(ownedPool, {
        database: options.postgres.target.database,
        user: options.postgres.target.user,
        port: options.postgres.target.port,
      }, "WHOLE_V2")
      : null;
    const pool = issuer?.pool ?? ownedPool;
    const maintenanceProof = issuer ? createRuntime27MaintenanceCapabilities(pool, issuer.runtime27) : null;

    const checkAdmission = async (signal?: AbortSignal): Promise<boolean> => {
      if (closing || signal?.aborted || issuer === null) return false;
      const client = await pool.connect();
      let began = false;
      let rollbackAttempted = false;
      try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        began = true;
        await issuer.runtime27.assertReady(client, "DOCUMENT_COMMAND");
        rollbackAttempted = true;
        await client.query("ROLLBACK");
        began = false;
        return !closing && !signal?.aborted;
      } finally {
        try {
          if (began && !rollbackAttempted) {
            rollbackAttempted = true;
            await client.query("ROLLBACK");
          }
        } finally {
          client.release(true);
        }
      }
    };
    const readiness = async (signal?: AbortSignal): Promise<boolean> => {
      try { return await checkAdmission(signal); } catch { return false; }
    };
    if (issuer !== null) {
      await checkAdmission();
      await verifyDatabaseSchemaReady(pool);
    }

    const policies = options.authorization.mode === "source-confirmed-native"
      ? Object.freeze({ ...createSourceConfirmedPostgresReadAuthorization(pool), transfers: createSourceConfirmedTransferQueryAuthorization() })
      : options.authorization;
    const extensions = options.nativeReadExtensions ? createSourceConfirmedApplicationReadAuthorization(pool) : null;

    app = Fastify({ logger: false, trustProxy: false, bodyLimit: 65_536, genReqId: request => requestDiagnostic(request)?.requestId ?? randomUUID() });
    installRequestDiagnostics(app);
    app.addHook("onClose", async () => {
      closing = true;
      try { capacity.close(); } finally { await ownedPool.dispose(); }
    });

    const migrated = auth.credentialCompatibility === "legacy-pbkdf2-v1";
    const service = createAuthenticationService({
      store: new PostgresAuthenticationStore(pool),
      now: auth.now,
      policy: auth.policy,
      sessionAdmission: { acquire: signal => capacity.acquire("session", signal) },
      passwords: createAuthenticationPasswordWork(
        migrated ? createNodeMigratedLegacyPasswords() : createNodeScryptPasswords(),
        work.passwordGate,
        { supports: migrated ? isNodeMigratedPasswordHash : isNodeScryptPasswordHash, dummyHash: NODE_SCRYPT_DUMMY_HASH },
      ),
    });
    const authentication = Object.freeze({ service, trustedOrigin: auth.trustedOrigin, loginAdmission: work.loginAdmission });
    const authenticate = createSalesSessionAuthenticator(authentication);

    if (issuer && (options.organizationMaintenance || options.catalogueMaintenance || options.paymentMaintenance || options.staffMaintenance)) {
      const driver = new PostgresMaintenanceCommandUnitOfWork(pool);
      const transaction = driver.transaction.bind(driver);
      driver.transaction = <T>(run: Parameters<typeof driver.transaction<T>>[0]) => transaction(async context => {
        const client = maintenanceContextClient(context, pool);
        await issuer.runtime27.assertReady(client, "DOCUMENT_COMMAND");
        const result = await run(context);
        await issuer.runtime27.assertReady(client, "DOCUMENT_COMMAND");
        return result;
      });
      if (options.organizationMaintenance) {
        app.register(createOrganizationMaintenanceHttpPlugin({
          authenticate,
          dependencies: { unitOfWork: new PostgresOrganizationMaintenanceUnitOfWork(driver, null), now: auth.now, newId: () => randomUUID() },
        }));
      }
      if (options.catalogueMaintenance) {
        app.register(createCatalogueMaintenanceHttpPlugin({
          authenticate,
          dependencies: { unitOfWork: new PostgresCatalogueMaintenanceUnitOfWork(driver, maintenanceProof?.categoryOrderWrite), now: auth.now, newId: () => randomUUID() },
        }));
      }
      if (options.staffMaintenance) {
        const tag = options.staffMaintenance.credentialRequestTag;
        app.register(createStaffMaintenanceHttpPlugin({
          authenticate,
          dependencies: {
            unitOfWork: new PostgresStaffMaintenanceUnitOfWork(driver),
            now: auth.now,
            newId: () => randomUUID(),
            credentials: tag === null ? null : {
              passwords: gatePasswordCodec(createNodeScryptPasswords(), work.passwordGate, "authenticated"),
              credentialRequestTag: tag,
              assertNewPassword: auth.policy.assertNewPassword.bind(auth.policy),
            },
          },
        }));
      }
      if (options.paymentMaintenance) {
        app.register(createPaymentMaintenanceHttpPlugin({
          authenticate,
          dependencies: { unitOfWork: new PostgresPaymentMaintenanceUnitOfWork(driver), now: auth.now, newId: () => randomUUID() },
        }));
      }
    }

    if (issuer && options.productMaintenance && media === undefined) {
      const driver = new PostgresMaintenanceCommandUnitOfWork(pool);
      const productCapacity = createOrdinary27ProductCapacityFactory(pool, issuer.runtime27);
      app.register(createProductMaintenanceHttpPlugin({
        authenticate,
        dependencies: {
          unitOfWork: new PostgresProductMaintenanceUnitOfWork(driver, { ordinary27Capacity: productCapacity, deletionGuard: null }),
          now: auth.now,
          newId: () => randomUUID(),
          media: options.productMedia,
        },
      }));
    }

    if (issuer && options.partyMaintenance) {
      app.register(createPartyMaintenanceHttpPlugin({
        authenticate: createPartySessionAuthenticator(authentication),
        includeReadRoutes: false,
        dependencies: {
          unitOfWork: new PostgresPartyUnitOfWork(pool, null),
          authorization: createSourcePartyAuthorization(),
          codes: createApprovedPartyCodeAllocator(),
          now: auth.now,
          newId: kind => entityId(kind, randomUUID()),
        },
      }));
    }

    const productReader = issuer
      ? new PostgresProductQueryReader(pool, null, null, issuer.ordinaryRead)
      : new PostgresProductQueryReader(pool, null, null);
    let productMedia = options.productMedia;
    if (media !== undefined) {
      if (!issuer || !maintenanceProof) throw new TypeError("Private media requires the exact35 runtime");
      const driver = new PostgresMaintenanceCommandUnitOfWork(pool);
      const originalWork = new PostgresProductMaintenanceUnitOfWork(driver, {
        deletionGuard: null,
        ordinary27Capacity: createOrdinary27ProductCapacityFactory(pool, issuer.runtime27),
        mediaWriteCapability: maintenanceProof.productMediaWrite,
        imageColorSwapCapability: maintenanceProof.imageColorSwap,
      });
      const currentWork = new AsyncLocalStorage<{ tx: ProductMaintenanceTransaction; active: boolean }>();
      const unitOfWork: ProductMaintenanceUnitOfWork = {
        seasonContract: "product-season-array-v1",
        transaction: fn => originalWork.transaction(async tx => {
          const scope = { tx, active: true };
          try { return await currentWork.run(scope, () => fn(tx)); } finally { scope.active = false; }
        }),
      };
      const stage = new PrivateProductMediaStage({
        ...media,
        codec: new SharpProductImageCodec(),
        now: () => new Date(auth.now()),
        async authorize(input, signal) {
          activeProductRead(signal);
          const action = input.productId === null ? "CREATE" : "EDIT";
          if (input.purpose === "CONSUME") {
            const scope = currentWork.getStore();
            requireDomain(scope?.active, "PRODUCT_MEDIA_NOT_READY", "Original active product transaction required");
            await authorizeProductMaintenance(scope.tx.evidence, input.actor, action);
          } else {
            await originalWork.transaction(async tx => {
              await authorizeProductMaintenance(tx.evidence, input.actor, action);
              if (input.productId !== null) {
                const product = await tx.load(input.productId);
                requireDomain(product !== undefined, "PRODUCT_NOT_FOUND", "Product unavailable");
                requireDomain(product.product.deletedAt === null, "PRODUCT_DELETED", "Deleted product is read-only");
              }
            });
          }
          activeProductRead(signal);
        },
      });
      const controlledMedia = new PrivateControlledProductMedia({
        deliveryOrigin: auth.trustedOrigin,
        basePath: "/api",
        privateRoots: { [media.rootKey]: media.root },
        publicRoots: media.publicRoots,
        manifests: stage.createManifestResolver(),
        authorization: policies.products,
        reader: productReader,
      });
      productMedia = controlledMedia;
      app.register(createProductMaintenanceHttpPlugin({
        authenticate,
        dependencies: { unitOfWork, now: auth.now, newId: () => randomUUID(), newImageId: () => randomUUID(), imageStage: stage, media: controlledMedia },
      }));
      app.register(createProductMediaHttpPlugin({ authenticate, provider: controlledMedia, imageStage: stage, capacityAdmission: capacity }));
    }

    app.register(createAuthenticationHttpPlugin(authentication));
    app.register(createInventoryHttpPlugin({
      authenticate,
      ...(options.inventoryOutputSpool === undefined ? {} : { outputSpool: options.inventoryOutputSpool }),
      dependencies: {
        authorization: policies.inventory,
        reader: issuer
          ? new PostgresInventoryQueryReader(pool, null, undefined, null, issuer.ordinaryRead, observeInventoryPageCheck, observeInventoryQueryProgress)
          : new PostgresInventoryQueryReader(pool, null, undefined, null),
      },
    }));
    app.register(createInventoryLedgerQueryHttpPlugin({
      authenticate,
      dependencies: {
        authorization: policies.inventory,
        reader: issuer ? new PostgresInventoryLedgerQueryReader(pool, undefined, issuer.ordinaryRead) : new PostgresInventoryLedgerQueryReader(pool),
      },
    }));
    if (issuer) {
      registerDocumentQueryRoutes(app, {
        pool,
        authenticate,
        authenticateTransfer: createTransferSessionAuthenticator(authentication),
        policies,
        ordinaryRead: issuer.ordinaryRead,
        anchorProfile: "EXACT35",
      });
    }
    app.register(createProductQueryHttpPlugin({ authenticate, dependencies: { authorization: policies.products, reader: productReader, media: productMedia } }));
    if (options.currentForms) {
      app.register(createCurrentFormHttpPlugin({
        authenticate,
        reader: new PostgresCurrentFormReader(pool, options.currentForms.authorization, issuer ? { runtime27Ordinary: issuer.ordinaryRead } : undefined),
      }));
    }
    if (extensions) {
      app.register(createStoreSettingsReadHttpPlugin({ authenticate, dependencies: { authorization: extensions.settings, reader: new PostgresStoreSettingsReadReader(pool) } }));
      app.register(createProductManagementQueryHttpPlugin({
        authenticate,
        dependencies: {
          authorization: extensions.productManagement,
          reader: issuer ? new PostgresProductManagementQueryReader(pool, null, null, undefined, issuer.ordinaryRead) : new PostgresProductManagementQueryReader(pool),
        },
      }));
      app.register(createCatalogueSettingsReadHttpPlugin({
        authenticate,
        ...(options.catalogueMaintenance ? { exactReadback: true as const } : {}),
        dependencies: {
          authorization: extensions.catalogueSettings,
          reader: new PostgresCatalogueSettingsReadReader(pool, null, null, issuer?.ordinaryRead),
        },
      }));
      app.register(createDictionaryReadHttpPlugin({ authenticate, dependencies: { authorization: extensions.dictionary, reader: new PostgresDictionaryReadReader(pool) } }));
      app.register(createPartyReadHttpPlugin({ authenticate: createPartySessionAuthenticator(authentication), dependencies: { authorization: extensions.party, reader: new PostgresPartyReadReader(pool, null) } }));
      app.register(createProductDetailsQueryHttpPlugin({
        authenticate,
        dependencies: {
          authorization: extensions.productDetails,
          reader: issuer ? new PostgresProductDetailsQueryReader(pool, null, undefined, issuer.ordinaryRead) : new PostgresProductDetailsQueryReader(pool),
          stockReader: issuer
            ? new Ordinary27ProductWarehouseStockReader(pool, policies.inventory, issuer.ordinaryRead)
            : new PostgresProductWarehouseStockReader(pool, policies.inventory, null),
        },
      }));
      app.register(createOrganizationMaintenanceReadHttpPlugin({ authenticate, unitOfWork: new PostgresOrganizationMaintenanceReadUnitOfWork(new PostgresMaintenanceCommandUnitOfWork(pool)) }));
      app.register(createSettingsAuditHttpPlugin({ authenticate, reader: new PostgresSettingsAuditUnitOfWork(new PostgresMaintenanceCommandUnitOfWork(pool)) }));
    }
    if (options.storeSettingsRead) {
      app.register(createStoreSettingsReadHttpPlugin({ authenticate, dependencies: { authorization: options.storeSettingsRead.authorization, reader: new PostgresStoreSettingsReadReader(pool) } }));
    }
    if (options.productManagementRead) {
      app.register(createProductManagementQueryHttpPlugin({ authenticate, dependencies: { authorization: options.productManagementRead.authorization, reader: new PostgresProductManagementQueryReader(pool) } }));
    }
    if (options.catalogueSettingsRead) {
      app.register(createCatalogueSettingsReadHttpPlugin({
        authenticate,
        ...(options.catalogueMaintenance ? { exactReadback: true as const } : {}),
        dependencies: { authorization: options.catalogueSettingsRead.authorization, reader: new PostgresCatalogueSettingsReadReader(pool) },
      }));
    }
    if (options.dictionaryRead) {
      app.register(createDictionaryReadHttpPlugin({ authenticate, dependencies: { authorization: options.dictionaryRead.authorization, reader: new PostgresDictionaryReadReader(pool) } }));
    }
    if (options.partyRead) {
      app.register(createPartyReadHttpPlugin({ authenticate: createPartySessionAuthenticator(authentication), dependencies: { authorization: options.partyRead.authorization, reader: new PostgresPartyReadReader(pool) } }));
    }
    if (options.documentCommands) {
      const c = options.documentCommands;
      app.register(createAuthenticatedDocumentCommandsPlugin({
        authentication,
        sales: { ...c.sales, now: auth.now, unitOfWork: new PostgresSalesUnitOfWork(pool, issuer ? { runtime27: issuer.runtime27 } : undefined, "EXACT35") },
        transfers: { ...c.transfers, now: auth.now, unitOfWork: new PostgresTransferUnitOfWork(pool, issuer ? { runtime27: issuer.runtime27 } : undefined, "EXACT35") },
        nativeManualSalesPreparation: true,
        nativeManualTransferPreparation: true,
        nativeExistingSalesPreparation: true,
        nativeExistingTransferPreparation: true,
      }));
    }

    await app.ready();
    const readyApp = app;
    return Object.freeze({
      app: readyApp,
      readiness,
      close: () => { closing = true; return readyApp.close(); },
      get postgresBackgroundFailureCount() { return ownedPool.backgroundFailureCount; },
      trustedOrigin: auth.trustedOrigin,
    });
  } catch (error) {
    const failures: unknown[] = [error];
    try { capacity.close(); } catch (closeError) { failures.push(closeError); }
    try { await app?.close(); } catch (closeError) { failures.push(closeError); }
    try { await ownedPool.dispose(); } catch (disposeError) { if (!failures.includes(disposeError)) failures.push(disposeError); }
    if (failures.length > 1) throw new AggregateError(failures, "PostgreSQL API construction failed; resource cleanup is not confirmed");
    throw error;
  }
}
