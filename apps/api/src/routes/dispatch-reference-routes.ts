import type { FastifyInstance } from "fastify";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import { PostgresDispatchReferenceStore } from "../../../../adapters/postgres/src/dispatch-reference-store.ts";
import type { TransferDependencies } from "../../../../packages/application/src/transfer-ports.ts";
import { createTransferService } from "../../../../packages/application/src/transfer-service.ts";
import { createDispatchReferenceHttpPlugin } from "../dispatch-reference-http.ts";
import type { RegisteredAuthRoutes } from "./auth-routes.ts";

export interface DispatchReferenceRoutesOptions {
  readonly pool: PgPool;
  readonly auth: RegisteredAuthRoutes;
  readonly now: () => string;
  readonly transferDependencies?: TransferDependencies | null;
}

export function registerDispatchReferenceRoutes(app: FastifyInstance, input: DispatchReferenceRoutesOptions): void {
  const store = new PostgresDispatchReferenceStore(input.pool);
  const transferService = input.transferDependencies ? createTransferService(input.transferDependencies) : null;
  app.register(createDispatchReferenceHttpPlugin({
    authentication: input.auth.authentication,
    store,
    now: input.now,
    ...(transferService ? { executeTransferCommand: transferService.execute.bind(transferService) } : {}),
  }));
}
