import type { FastifyInstance } from "fastify";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import { PostgresFinanceStore } from "../../../../adapters/postgres/src/finance-store.ts";
import { PostgresFinanceQueryReader } from "../../../../adapters/postgres/src/finance-query-reader.ts";
import type { RegisteredAuthRoutes } from "./auth-routes.ts";
import { createFinanceHttpPlugin } from "../finance-http.ts";

export interface FinanceRoutesOptions {
  readonly pool: PgPool;
  readonly auth: RegisteredAuthRoutes;
  readonly now: () => string;
  readonly mvccCache?: import("../../../../adapters/postgres/src/mvcc-domain-cache.ts").MvccDomainCache | undefined;
}

export function registerFinanceRoutes(app: FastifyInstance, input: FinanceRoutesOptions): void {
  app.register(createFinanceHttpPlugin({
    authenticate: input.auth.authenticate,
    dependencies: {
      store: new PostgresFinanceStore(input.pool),
      reader: new PostgresFinanceQueryReader(input.pool, input.mvccCache),
      now: input.now,
    },
  }));
}
