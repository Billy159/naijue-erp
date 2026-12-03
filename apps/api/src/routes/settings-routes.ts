import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import type { SourceConfirmedApplicationReadAuthorization } from "../../../../adapters/postgres/src/source-confirmed-read-authorization.ts";
import { PostgresStoreSettingsReadReader } from "../../../../adapters/postgres/src/store-settings-read-reader.ts";
import { PostgresCatalogueSettingsReadReader } from "../../../../adapters/postgres/src/catalogue-settings-read-reader.ts";
import { PostgresDictionaryReadReader } from "../../../../adapters/postgres/src/dictionary-read-reader.ts";
import { PostgresPartyReadReader } from "../../../../adapters/postgres/src/party-read-reader.ts";
import { PostgresPartyUnitOfWork } from "../../../../adapters/postgres/src/party-maintenance-store.ts";
import { PostgresMaintenanceCommandUnitOfWork } from "../../../../adapters/postgres/src/maintenance-command-unit-of-work.ts";
import { PostgresCatalogueMaintenanceUnitOfWork } from "../../../../adapters/postgres/src/catalogue-maintenance-store.ts";
import { PostgresPaymentMaintenanceUnitOfWork } from "../../../../adapters/postgres/src/payment-maintenance-store.ts";
import { PostgresStaffMaintenanceUnitOfWork } from "../../../../adapters/postgres/src/staff-maintenance-store.ts";
import { PostgresOrganizationMaintenanceUnitOfWork, PostgresOrganizationMaintenanceReadUnitOfWork } from "../../../../adapters/postgres/src/organization-maintenance-store.ts";
import { PostgresSettingsAuditUnitOfWork } from "../../../../adapters/postgres/src/settings-audit-reader.ts";
import type { Runtime27CommandIssuer, Runtime27MaintenanceCapabilities } from "../../../../adapters/postgres/src/runtime27-command-issuer.ts";
import { createSourcePartyAuthorization } from "../../../../packages/application/src/party-maintenance-service.ts";
import { createApprovedPartyCodeAllocator } from "../../../../packages/application/src/party-numbering.ts";
import { createNodeScryptPasswords } from "../../../../packages/authentication/src/passwords.ts";
import { gatePasswordCodec } from "../../../../packages/authentication/src/password-work-gate.ts";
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
    const driver = new PostgresMaintenanceCommandUnitOfWork(pool, issuer.runtime27);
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
