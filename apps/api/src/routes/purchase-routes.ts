import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import { PostgresPurchaseQueryReader } from "../../../../adapters/postgres/src/purchase-query-reader.ts";
import { PostgresPurchaseUnitOfWork } from "../../../../adapters/postgres/src/purchase-unit-of-work.ts";
import type { Runtime27CommandIssuer } from "../../../../adapters/postgres/src/runtime27-command-issuer.ts";
import { entityId } from "../../../../packages/domain/src/values.ts";
import type { EntityId, EntityKind } from "../../../../packages/domain/src/values.ts";
import { createPurchaseHttpPlugin } from "../purchase-http.ts";
import { createPurchaseQueryHttpPlugin } from "../purchase-query-http.ts";
import type { RegisteredAuthRoutes } from "./auth-routes.ts";
import type { PostgresDocumentCommandsCapability } from "./types.ts";

export interface PurchaseRoutesOptions {
  readonly pool: PgPool;
  readonly auth: RegisteredAuthRoutes;
  readonly issuer: Runtime27CommandIssuer | null;
  readonly now: () => string;
  readonly documentCommands?: PostgresDocumentCommandsCapability | undefined;
  readonly mvccCache?: import("../../../../adapters/postgres/src/mvcc-domain-cache.ts").MvccDomainCache | undefined;
}

export function registerPurchaseRoutes(app: FastifyInstance, input: PurchaseRoutesOptions): void {
  const { pool, auth, issuer, now, documentCommands, mvccCache } = input;
  const { authenticateTransfer } = auth;

  app.register(createPurchaseQueryHttpPlugin({
    authenticate: authenticateTransfer,
    reader: new PostgresPurchaseQueryReader(pool, issuer?.ordinaryRead, mvccCache),
  }));

  if (documentCommands) {
    app.register(createPurchaseHttpPlugin({
      authenticate: authenticateTransfer,
      dependencies: {
        unitOfWork: new PostgresPurchaseUnitOfWork(pool, { ...(issuer ? { runtime27: issuer.runtime27 } : {}), enforceNegativeStockPolicy: true }),
        now,
        newId: <K extends EntityKind>(kind: K): EntityId<K> => entityId(kind, randomUUID()),
      },
    }));
  }
}
