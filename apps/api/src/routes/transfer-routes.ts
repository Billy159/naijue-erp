import type { FastifyInstance } from "fastify";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import { PostgresOrdinaryDocumentListReader, type NativeOrdinaryDocumentListOptions } from "../../../../adapters/postgres/src/ordinary-document-list-reader.ts";
import { PostgresTransferQueryReader } from "../../../../adapters/postgres/src/transfer-query-reader.ts";
import { PostgresTransferUnitOfWork } from "../../../../adapters/postgres/src/transfer-unit-of-work.ts";
import type { Runtime27CommandIssuer } from "../../../../adapters/postgres/src/runtime27-command-issuer.ts";
import {
  ordinaryTransferReferences,
  createNativeTransferExistingPreparation,
  createNativeTransferPreparation,
  createNativeManualTransferReferences,
} from "../../../../packages/application/src/native-transfer-preparation.ts";
import type { TransferDependencies } from "../../../../packages/application/src/transfer-ports.ts";
import type { TransferQueryAuthorization } from "../../../../packages/application/src/transfer-query-ports.ts";
import type { PostgresDocumentCommandsCapability } from "./types.ts";
import type { RegisteredAuthRoutes } from "./auth-routes.ts";
import { createTransferQueryHttpPlugin } from "../transfer-query-http.ts";
import { createTransferHttpPlugin } from "../transfer-http.ts";

export interface TransferRoutesOptions {
  readonly pool: PgPool;
  readonly auth: RegisteredAuthRoutes;
  readonly authorization: TransferQueryAuthorization;
  readonly issuer: Runtime27CommandIssuer | null;
  readonly now: () => string;
  readonly documentCommands?: PostgresDocumentCommandsCapability | undefined;
  readonly mvccCache?: import("../../../../adapters/postgres/src/mvcc-domain-cache.ts").MvccDomainCache | undefined;
}

export function registerTransferRoutes(app: FastifyInstance, input: TransferRoutesOptions): TransferDependencies | null {
  const { pool, auth, authorization, issuer, now, documentCommands, mvccCache } = input;
  const { authenticateTransfer } = auth;

  if (issuer) {
    const ordinary: NativeOrdinaryDocumentListOptions = { profile: "source-confirmed-unified-native-v1", runtime27: issuer.ordinaryRead };
    const lists = new PostgresOrdinaryDocumentListReader(pool, ordinary, mvccCache);
    const transfers = new PostgresTransferQueryReader(pool, ordinary);
    app.register(createTransferQueryHttpPlugin({
      authenticate: authenticateTransfer,
      listProfile: "ordinary-v1",
      ordinaryHistory: true,
      dependencies: {
        authorization,
        reader: {
          readList: lists.readTransferList.bind(lists),
          readTotals: lists.readTransferTotals.bind(lists),
          readDetail: transfers.readDetail.bind(transfers),
          readHistory: transfers.readHistory.bind(transfers),
          readWarehouses: transfers.readWarehouses.bind(transfers),
        },
      },
    }));
  }

  if (documentCommands) {
    const baseTransfers: TransferDependencies = {
      ...documentCommands.transfers,
      now,
      unitOfWork: new PostgresTransferUnitOfWork(pool, issuer ? { runtime27: issuer.runtime27 } : undefined, "EXACT35", true),
    };
    if (typeof baseTransfers.references?.assertValid !== "function") {
      throw new TypeError("Document commands require complete transfer reference validation");
    }
    const nativeReferences = createNativeManualTransferReferences();
    const originalReferences = baseTransfers.references;
    const dependencies: TransferDependencies = originalReferences !== ordinaryTransferReferences
      ? {
        ...baseTransfers,
        references: {
          async assertValid(...args) {
            await originalReferences.assertValid(...args);
            await nativeReferences.assertValid(...args);
          },
          async assertLockedBalances(...args) {
            await originalReferences.assertLockedBalances?.(...args);
            await nativeReferences.assertLockedBalances?.(...args);
          },
        },
      }
      : baseTransfers;
    app.register(createTransferHttpPlugin({
      authenticate: authenticateTransfer,
      dependencies,
      preparation: createNativeTransferPreparation(dependencies),
      existingPreparation: createNativeTransferExistingPreparation(dependencies),
    }));
    return dependencies;
  }
  return null;
}
