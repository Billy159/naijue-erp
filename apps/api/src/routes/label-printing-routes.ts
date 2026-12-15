import type { FastifyInstance } from "fastify";
import type { PgSalesPool } from "../../../../adapters/postgres/src/sales-unit-of-work.ts";
import type { Runtime27CommandIssuer } from "../../../../adapters/postgres/src/runtime27-command-issuer.ts";
import { PostgresLabelPrintingStore } from "../../../../adapters/postgres/src/label-printing-store.ts";
import type { RegisteredAuthRoutes } from "./auth-routes.ts";
import { createLabelPrintingHttpPlugin } from "../label-printing-http.ts";

export interface LabelPrintingRoutesOptions {
  readonly pool: PgSalesPool;
  readonly auth: RegisteredAuthRoutes;
  readonly issuer: Runtime27CommandIssuer | null;
  readonly now: () => string;
  readonly mvccCache?: import("../../../../adapters/postgres/src/mvcc-domain-cache.ts").MvccDomainCache | undefined;
}

export function registerLabelPrintingRoutes(app: FastifyInstance, input: LabelPrintingRoutesOptions): void {
  const store = new PostgresLabelPrintingStore(input.pool, {
    ...(input.issuer ? { runtime27: input.issuer.runtime27, ordinaryRead: input.issuer.ordinaryRead } : {}),
    ...(input.mvccCache ? { mvccCache: input.mvccCache } : {}),
    now: input.now,
  });
  app.register(createLabelPrintingHttpPlugin({
    authenticate: input.auth.authenticateTransfer,
    store,
  }));
}
