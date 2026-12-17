import type { FastifyInstance } from "fastify";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import { PostgresReplenishmentStore } from "../../../../adapters/postgres/src/replenishment-store.ts";
import { createReplenishmentHttpPlugin } from "../replenishment-http.ts";
import type { RegisteredAuthRoutes } from "./auth-routes.ts";

export interface ReplenishmentRoutesOptions {
  readonly pool: PgPool;
  readonly auth: RegisteredAuthRoutes;
  readonly now: () => string;
  readonly mvccCache?: import("../../../../adapters/postgres/src/mvcc-domain-cache.ts").MvccDomainCache | undefined;
}

export function registerReplenishmentRoutes(app: FastifyInstance, input: ReplenishmentRoutesOptions): void {
  const store = new PostgresReplenishmentStore(input.pool, input.now, input.mvccCache);
  app.register(createReplenishmentHttpPlugin({
    authenticate: input.auth.authenticateTransfer,
    store,
    now: input.now,
  }));
}
