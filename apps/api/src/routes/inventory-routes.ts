import type { FastifyInstance } from "fastify";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import { PostgresInventoryQueryReader } from "../../../../adapters/postgres/src/inventory-query-reader.ts";
import { PostgresInventoryLedgerQueryReader } from "../../../../adapters/postgres/src/inventory-ledger-query-reader.ts";
import type { Runtime27CommandIssuer } from "../../../../adapters/postgres/src/runtime27-command-issuer.ts";
import type { InventoryQueryAuthorization } from "../../../../packages/application/src/inventory-query-contracts.ts";
import { observeInventoryPageCheck, observeInventoryQueryProgress } from "../request-diagnostics.ts";
import { createInventoryHttpPlugin, type InventoryHttpOptions, type InventoryOutputSpoolOptions } from "../inventory-http.ts";
import { createInventoryLedgerQueryHttpPlugin } from "../inventory-ledger-query-http.ts";

export interface InventoryRoutesOptions {
  readonly pool: PgPool;
  readonly authenticate: InventoryHttpOptions["authenticate"];
  readonly authorization: InventoryQueryAuthorization;
  readonly issuer: Runtime27CommandIssuer | null;
  readonly outputSpool?: InventoryOutputSpoolOptions | undefined;
  readonly mvccCache?: import("../../../../adapters/postgres/src/mvcc-domain-cache.ts").MvccDomainCache | undefined;
}

export function registerInventoryRoutes(app: FastifyInstance, options: InventoryRoutesOptions): void {
  const { pool, authenticate, authorization, issuer, outputSpool, mvccCache } = options;
  app.register(createInventoryHttpPlugin({
    authenticate,
    ...(outputSpool === undefined ? {} : { outputSpool }),
    dependencies: {
      authorization,
      reader: issuer
        ? new PostgresInventoryQueryReader(pool, null, null, issuer.ordinaryRead, observeInventoryPageCheck, observeInventoryQueryProgress, mvccCache)
        : new PostgresInventoryQueryReader(pool, null, null),
    },
  }));
  app.register(createInventoryLedgerQueryHttpPlugin({
    authenticate,
    dependencies: {
      authorization,
      reader: issuer
        ? new PostgresInventoryLedgerQueryReader(pool, issuer.ordinaryRead)
        : new PostgresInventoryLedgerQueryReader(pool),
    },
  }));
}
