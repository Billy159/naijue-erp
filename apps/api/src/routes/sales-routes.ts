import type { FastifyInstance } from "fastify";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import { PostgresCurrentFormReader } from "../../../../adapters/postgres/src/current-form-reader.ts";
import { PostgresOrdinaryDocumentListReader, type NativeOrdinaryDocumentListOptions } from "../../../../adapters/postgres/src/ordinary-document-list-reader.ts";
import { PostgresSalesQueryReader } from "../../../../adapters/postgres/src/sales-query-reader.ts";
import { PostgresSalesUnitOfWork } from "../../../../adapters/postgres/src/sales-unit-of-work.ts";
import type { Runtime27CommandIssuer } from "../../../../adapters/postgres/src/runtime27-command-issuer.ts";
import {
  ordinarySalesRules,
  createNativeSalesExistingPreparation,
  createNativeSalesPreparation,
  createNativeManualSalesBusinessRules,
} from "../../../../packages/application/src/native-sales-preparation.ts";
import type { SalesDependencies } from "../../../../packages/application/src/ports.ts";
import type { SalesQueryAuthorization } from "../../../../packages/application/src/sales-query-ports.ts";
import type { CurrentFormAuthorization } from "../../../../packages/application/src/current-form-ports.ts";
import type { PostgresDocumentCommandsCapability } from "./types.ts";
import type { RegisteredAuthRoutes } from "./auth-routes.ts";
import { createSalesQueryHttpPlugin } from "../sales-query-http.ts";
import { createCurrentFormHttpPlugin } from "../current-form-http.ts";
import { createSalesHttpPlugin } from "../sales-http.ts";
import { resolveSessionPrincipal } from "../authentication.ts";
import { effectiveOperationalRole } from "../../../../packages/domain/src/roles.ts";
import { entityId } from "../../../../packages/domain/src/values.ts";

export interface SalesRoutesOptions {
  readonly pool: PgPool;
  readonly auth: RegisteredAuthRoutes;
  readonly authorization: SalesQueryAuthorization;
  readonly issuer: Runtime27CommandIssuer | null;
  readonly now: () => string;
  readonly currentForms?: { readonly authorization: CurrentFormAuthorization } | undefined;
  readonly documentCommands?: PostgresDocumentCommandsCapability | undefined;
  readonly mvccCache?: import("../../../../adapters/postgres/src/mvcc-domain-cache.ts").MvccDomainCache | undefined;
}

export function registerSalesRoutes(app: FastifyInstance, input: SalesRoutesOptions): void {
  const { pool, auth, authorization, issuer, now, currentForms, documentCommands, mvccCache } = input;
  const { authenticate } = auth;

  if (issuer) {
    const ordinary: NativeOrdinaryDocumentListOptions = { profile: "source-confirmed-unified-native-v1", runtime27: issuer.ordinaryRead };
    const lists = new PostgresOrdinaryDocumentListReader(pool, ordinary, mvccCache);
    const sales = new PostgresSalesQueryReader(pool, ordinary, "EXACT35");
    app.register(createSalesQueryHttpPlugin({
      authenticate,
      listProfile: "ordinary-v1",
      ordinaryHistory: true,
      dependencies: {
        authorization,
        reader: {
          readList: lists.readSalesList.bind(lists),
          readTotals: lists.readSalesTotals.bind(lists),
          readDetail: sales.readDetail.bind(sales),
          readViewDetail: sales.readViewDetail.bind(sales),
          readEditDetail: sales.readEditDetail.bind(sales),
          readReferences: sales.readReferences.bind(sales),
          readHistory: sales.readHistory.bind(sales),
        },
      },
    }));
  }

  if (currentForms) {
    app.register(createCurrentFormHttpPlugin({
      authenticate,
      reader: new PostgresCurrentFormReader(pool, currentForms.authorization, issuer ? { runtime27Ordinary: issuer.ordinaryRead, ...(mvccCache ? { mvccCache } : {}) } : undefined),
    }));
  }

  if (documentCommands) {
    const baseSales: SalesDependencies = {
      ...documentCommands.sales,
      now,
      unitOfWork: new PostgresSalesUnitOfWork(pool, issuer ? { runtime27: issuer.runtime27 } : undefined, "EXACT35", true),
    };
    const nativeSalesRules = createNativeManualSalesBusinessRules();
    const originalSalesRules = baseSales.rules;
    const dependencies: SalesDependencies = originalSalesRules !== ordinarySalesRules
      ? {
        ...baseSales,
        rules: {
          async assertDraftChange(...args) {
            await originalSalesRules.assertDraftChange(...args);
            await nativeSalesRules.assertDraftChange(...args);
          },
          async assertReferencesAndEconomics(...args) {
            await originalSalesRules.assertReferencesAndEconomics(...args);
            await nativeSalesRules.assertReferencesAndEconomics(...args);
          },
        },
      }
      : baseSales;
    const authenticateSalesBatchApprove = async (req: Parameters<typeof auth.authenticateTransfer>[0]) => {
      const principal = await resolveSessionPrincipal(auth.authentication.service, auth.authentication.trustedOrigin, req);
      if (principal === null) return null;
      const role = effectiveOperationalRole(principal);
      if (!role) return null;
      const accountId = entityId("account", principal.accountId);
      const hallId = principal.hallId === null ? null : entityId("hall", principal.hallId);
      return Object.freeze({ accountId, hallId, role, ...(principal.roles ? { roles: principal.roles } : {}) });
    };
    app.register(createSalesHttpPlugin({
      authenticate,
      authenticateBatchApprove: authenticateSalesBatchApprove,
      dependencies,
      preparation: createNativeSalesPreparation(dependencies),
      existingPreparation: createNativeSalesExistingPreparation(dependencies),
    }));
  }
}
