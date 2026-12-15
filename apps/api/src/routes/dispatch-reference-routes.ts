import type { FastifyInstance } from "fastify";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import { PostgresDispatchReferenceStore } from "../../../../adapters/postgres/src/dispatch-reference-store.ts";
import { PostgresTransferUnitOfWork } from "../../../../adapters/postgres/src/transfer-unit-of-work.ts";
import type { TransferCommand, TransferDependencies } from "../../../../packages/application/src/transfer-ports.ts";
import { createTransferService } from "../../../../packages/application/src/transfer-service.ts";
import { createDispatchReferenceHttpPlugin, type DispatchTransferWarehouseCheck } from "../dispatch-reference-http.ts";
import type { RegisteredAuthRoutes } from "./auth-routes.ts";

export interface DispatchReferenceRoutesOptions {
  readonly pool: PgPool;
  readonly auth: RegisteredAuthRoutes;
  readonly now: () => string;
  readonly transferDependencies?: TransferDependencies | null;
  readonly mvccCache?: import("../../../../adapters/postgres/src/mvcc-domain-cache.ts").MvccDomainCache | undefined;
}

export function registerDispatchReferenceRoutes(app: FastifyInstance, input: DispatchReferenceRoutesOptions): void {
  const store = new PostgresDispatchReferenceStore(input.pool, input.mvccCache);
  const transferDeps = input.transferDependencies;
  const transferService = transferDeps ? createTransferService(transferDeps) : null;
  const executeTransferCommand = transferDeps && transferService
    ? (command: TransferCommand, warehouseCheck?: DispatchTransferWarehouseCheck) => {
        if (warehouseCheck && transferDeps.unitOfWork instanceof PostgresTransferUnitOfWork) {
          const guardedUow = transferDeps.unitOfWork.withBeforeWork(client =>
            store.assertTransferWarehousesInTx(
              client,
              warehouseCheck.hallId,
              warehouseCheck.fromWarehouseId,
              warehouseCheck.toWarehouseId,
              warehouseCheck.isRetry,
              warehouseCheck.qtyBySku,
            ),
          );
          return createTransferService({ ...transferDeps, unitOfWork: guardedUow }).execute(command);
        }
        return transferService.execute(command);
      }
    : undefined;
  app.register(createDispatchReferenceHttpPlugin({
    authentication: input.auth.authentication,
    store,
    now: input.now,
    ...(executeTransferCommand ? { executeTransferCommand } : {}),
  }));
}
