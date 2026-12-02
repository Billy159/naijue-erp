import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PgSalesPool as PgPool } from "../../../../adapters/postgres/src/sales-unit-of-work.ts";
import type { PgReadAuthorizationPool } from "../../../../adapters/postgres/src/source-confirmed-read-authorization.ts";
import { PostgresStoreSettingsReadReader } from "../../../../adapters/postgres/src/store-settings-read-reader.ts";
import { PostgresCatalogueSettingsReadReader } from "../../../../adapters/postgres/src/catalogue-settings-read-reader.ts";
import { PostgresDictionaryReadReader } from "../../../../adapters/postgres/src/dictionary-read-reader.ts";
import { PostgresPartyReadReader } from "../../../../adapters/postgres/src/party-read-reader.ts";
import { PostgresPartyUnitOfWork } from "../../../../adapters/postgres/src/party-maintenance-store.ts";
import { PostgresMaintenanceCommandUnitOfWork, maintenanceContextClient } from "../../../../adapters/postgres/src/maintenance-command-unit-of-work.ts";
import { PostgresCatalogueMaintenanceUnitOfWork } from "../../../../adapters/postgres/src/catalogue-maintenance-store.ts";
import { PostgresPaymentMaintenanceUnitOfWork } from "../../../../adapters/postgres/src/payment-maintenance-store.ts";
import { PostgresStaffMaintenanceUnitOfWork } from "../../../../adapters/postgres/src/staff-maintenance-store.ts";
import { PostgresOrganizationMaintenanceUnitOfWork, PostgresOrganizationMaintenanceReadUnitOfWork } from "../../../../adapters/postgres/src/organization-maintenance-store.ts";
import { PostgresSettingsAuditUnitOfWork } from "../../../../adapters/postgres/src/settings-audit-reader.ts";
import type { Runtime27CommandIssuer, Runtime27MaintenanceCapabilities } from "../../../../adapters/postgres/src/runtime27-command-issuer.ts";
import { acquireReadClient, awaitRead } from "../../../../packages/application/src/read-resource.ts";
import type { ActorContext } from "../../../../packages/application/src/ports.ts";
import type { StoreSettingsReadAuthorization } from "../../../../packages/application/src/store-settings-read-ports.ts";
import type { ProductManagementQueryAuthorization } from "../../../../packages/application/src/product-management-query-ports.ts";
import type { CatalogueSettingsReadAuthorization } from "../../../../packages/application/src/catalogue-settings-read-ports.ts";
import type { DictionaryReadAuthorization } from "../../../../packages/application/src/dictionary-read-ports.ts";
import type { PartyReadAuthorization } from "../../../../packages/application/src/party-read-service.ts";
import type { ProductDetailsQueryAuthorization } from "../../../../packages/application/src/product-details-query-ports.ts";
import { createSourcePartyAuthorization } from "../../../../packages/application/src/party-maintenance-service.ts";
import { createApprovedPartyCodeAllocator } from "../../../../packages/application/src/party-numbering.ts";
import { createNodeScryptPasswords } from "../../../../packages/authentication/src/passwords.ts";
import { gatePasswordCodec } from "../../../../packages/authentication/src/password-work-gate.ts";
import { requireDomain } from "../../../../packages/domain/src/errors.ts";
import { entityId } from "../../../../packages/domain/src/values.ts";
import type { PostgresApplicationApiOptions } from "./types.ts";
import type { RegisteredAuthRoutes } from "./auth-routes.ts";
import { createStoreSettingsReadHttpPlugin } from "../store-settings-read-http.ts";
import { createCatalogueSettingsReadHttpPlugin } from "../catalogue-settings-read-http.ts";
import { createDictionaryReadHttpPlugin } from "../dictionary-read-http.ts";
import { createPartyReadHttpPlugin } from "../party-read-http.ts";
import { createPartyMaintenanceHttpPlugin } from "../party-maintenance-http.ts";
import { createCatalogueMaintenanceHttpPlugin } from "../catalogue-maintenance-http.ts";
import { createPaymentMaintenanceHttpPlugin } from "../payment-maintenance-http.ts";
import { createStaffMaintenanceHttpPlugin } from "../staff-maintenance-http.ts";
import { createOrganizationMaintenanceHttpPlugin, createOrganizationMaintenanceReadHttpPlugin } from "../organization-maintenance-http.ts";
import { createSettingsAuditHttpPlugin } from "../settings-audit-http.ts";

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

export interface SettingsRoutesOptions {
  readonly pool: PgPool;
  readonly options: PostgresApplicationApiOptions;
  readonly auth: RegisteredAuthRoutes;
  readonly issuer: Runtime27CommandIssuer | null;
  readonly maintenanceProof: Runtime27MaintenanceCapabilities | null;
  readonly extensions: SourceConfirmedApplicationReadAuthorization | null;
}

export function registerSettingsRoutes(app: FastifyInstance, input: SettingsRoutesOptions): void {
  const { pool, options, auth, issuer, maintenanceProof, extensions } = input;
  const { authenticate, authenticateParty } = auth;
  const now = options.authentication.now;
  const work = options.authentication.work!;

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
        dependencies: { unitOfWork: new PostgresOrganizationMaintenanceUnitOfWork(driver, null), now, newId: () => randomUUID() },
      }));
    }
    if (options.catalogueMaintenance) {
      app.register(createCatalogueMaintenanceHttpPlugin({
        authenticate,
        dependencies: { unitOfWork: new PostgresCatalogueMaintenanceUnitOfWork(driver, maintenanceProof?.categoryOrderWrite), now, newId: () => randomUUID() },
      }));
    }
    if (options.staffMaintenance) {
      const tag = options.staffMaintenance.credentialRequestTag;
      app.register(createStaffMaintenanceHttpPlugin({
        authenticate,
        dependencies: {
          unitOfWork: new PostgresStaffMaintenanceUnitOfWork(driver),
          now,
          newId: () => randomUUID(),
          credentials: tag === null ? null : {
            passwords: gatePasswordCodec(createNodeScryptPasswords(), work.passwordGate, "authenticated"),
            credentialRequestTag: tag,
            assertNewPassword: options.authentication.policy.assertNewPassword.bind(options.authentication.policy),
          },
        },
      }));
    }
    if (options.paymentMaintenance) {
      app.register(createPaymentMaintenanceHttpPlugin({
        authenticate,
        dependencies: { unitOfWork: new PostgresPaymentMaintenanceUnitOfWork(driver), now, newId: () => randomUUID() },
      }));
    }
  }

  if (issuer && options.partyMaintenance) {
    app.register(createPartyMaintenanceHttpPlugin({
      authenticate: authenticateParty,
      includeReadRoutes: false,
      dependencies: {
        unitOfWork: new PostgresPartyUnitOfWork(pool, null),
        authorization: createSourcePartyAuthorization(),
        codes: createApprovedPartyCodeAllocator(),
        now,
        newId: kind => entityId(kind, randomUUID()),
      },
    }));
  }

  if (extensions) {
    app.register(createStoreSettingsReadHttpPlugin({ authenticate, dependencies: { authorization: extensions.settings, reader: new PostgresStoreSettingsReadReader(pool) } }));
    app.register(createCatalogueSettingsReadHttpPlugin({
      authenticate,
      ...(options.catalogueMaintenance ? { exactReadback: true as const } : {}),
      dependencies: { authorization: extensions.catalogueSettings, reader: new PostgresCatalogueSettingsReadReader(pool, null, null, issuer?.ordinaryRead) },
    }));
    app.register(createDictionaryReadHttpPlugin({ authenticate, dependencies: { authorization: extensions.dictionary, reader: new PostgresDictionaryReadReader(pool) } }));
    app.register(createPartyReadHttpPlugin({ authenticate: authenticateParty, dependencies: { authorization: extensions.party, reader: new PostgresPartyReadReader(pool, null) } }));
    app.register(createOrganizationMaintenanceReadHttpPlugin({ authenticate, unitOfWork: new PostgresOrganizationMaintenanceReadUnitOfWork(new PostgresMaintenanceCommandUnitOfWork(pool)) }));
    app.register(createSettingsAuditHttpPlugin({ authenticate, reader: new PostgresSettingsAuditUnitOfWork(new PostgresMaintenanceCommandUnitOfWork(pool)) }));
  }

  if (options.storeSettingsRead) {
    app.register(createStoreSettingsReadHttpPlugin({ authenticate, dependencies: { authorization: options.storeSettingsRead.authorization, reader: new PostgresStoreSettingsReadReader(pool) } }));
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
    app.register(createPartyReadHttpPlugin({ authenticate: authenticateParty, dependencies: { authorization: options.partyRead.authorization, reader: new PostgresPartyReadReader(pool, null) } }));
  }
}
