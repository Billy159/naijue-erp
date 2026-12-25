import type { FastifyInstance } from "fastify";
import type { PgPool } from "../../../../adapters/postgres/src/pg-transactions.ts";
import { PostgresOrdinaryDocumentListReader, type NativeOrdinaryDocumentListOptions } from "../../../../adapters/postgres/src/ordinary-document-list-reader.ts";
import { PostgresTransferQueryReader } from "../../../../adapters/postgres/src/transfer-query-reader.ts";
import { PostgresTransferUnitOfWork } from "../../../../adapters/postgres/src/transfer-unit-of-work.ts";
import type { DbRuntimeSession } from "../../../../adapters/postgres/src/db-runtime-session.ts";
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
  readonly issuer: DbRuntimeSession | null;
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
    const transfers = new PostgresTransferQueryReader(pool, ordinary, mvccCache);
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
    const dependencies: TransferDependencies = {
      ...documentCommands.transfers,
      now,
      unitOfWork: new PostgresTransferUnitOfWork(pool, issuer ? { runtime27: issuer.runtime27 } : undefined, true),
    };
    if (typeof dependencies.references?.assertValid !== "function") {
      throw new TypeError("Document commands require complete transfer reference validation");
    }
    app.register(createTransferHttpPlugin({
      authenticate: authenticateTransfer,
      dependencies,
    }));
    return dependencies;
  }
  return null;
}
