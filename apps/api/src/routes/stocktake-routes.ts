import type { FastifyInstance } from "fastify";
import type { PgSalesPool } from "../../../../adapters/postgres/src/sales-unit-of-work.ts";
import type { Runtime27CommandIssuer } from "../../../../adapters/postgres/src/runtime27-command-issuer.ts";
import { PostgresStocktakeStore } from "../../../../adapters/postgres/src/stocktake-store.ts";
import type { RegisteredAuthRoutes } from "./auth-routes.ts";
import type { PostgresDocumentCommandsCapability } from "./types.ts";
import { createStocktakeHttpPlugin } from "../stocktake-http.ts";

export interface StocktakeRoutesOptions {
  readonly pool: PgSalesPool;
  readonly auth: RegisteredAuthRoutes;
  readonly issuer: Runtime27CommandIssuer | null;
  readonly now: () => string;
  readonly documentCommands?: PostgresDocumentCommandsCapability | undefined;
}

export function registerStocktakeRoutes(app: FastifyInstance, input: StocktakeRoutesOptions): void {
  const store = new PostgresStocktakeStore(input.pool, {
    ...(input.issuer ? { runtime27: input.issuer.runtime27, ordinaryRead: input.issuer.ordinaryRead } : {}),
    now: input.now,
  });
  app.register(createStocktakeHttpPlugin({
    authenticate: input.auth.authenticateTransfer,
    store,
    enableCommands: Boolean(input.documentCommands),
  }));
}
