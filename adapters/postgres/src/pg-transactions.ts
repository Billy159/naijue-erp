import type { DbRuntimeCapability } from "./db-runtime-capability.ts";
import type { Pool } from "pg";

export interface PgQueryResult {
  readonly rows: Record<string, unknown>[];
  readonly rowCount: number | null;
}

export interface PgClient {
  query(text: string, values?: unknown[]): Promise<PgQueryResult>;
  release(error?: Error | boolean): void;
}

export interface PgPool {
  connect(): Promise<PgClient>;
}

export type PgQuery = (sql: string, values?: unknown[]) => Promise<PgQueryResult>;

type PgPoolCompatibility = Pool extends PgPool ? true : never;
const pgPoolCompatibility: PgPoolCompatibility = true;
void pgPoolCompatibility;

interface TransactionMessages {
  readonly outcome?: string;
  readonly rollback?: string;
  readonly aggregate?: string;
}

interface RepeatableReadSnapshotOptions {
  readonly messages?: TransactionMessages;
  readonly checkControlQueries?: boolean;
  readonly beforeCommit?: (client: PgClient, query: PgQuery) => Promise<void>;
  readonly assertActive: () => void;
  readonly label?: string;
  readonly checkAfterQuery?: boolean;
  readonly checkAfterBegin?: boolean;
  readonly checkAfterCommit?: boolean;
  readonly beforeWork?: (client: PgClient, query: PgQuery) => Promise<void>;
  readonly onError?: (error: unknown) => void;
}

/**
 * Executes work inside a single REPEATABLE READ READ ONLY transaction.
 * Never issues a second ROLLBACK after COMMIT has been attempted; if COMMIT
 * throws (unknown outcome), the connection is discarded on release.
 */
export async function runRepeatableReadSnapshot<T>(
  pool: PgPool,
  options: RepeatableReadSnapshotOptions,
  work: (query: PgQuery, client: PgClient) => Promise<T>
): Promise<T> {
  const {
    assertActive,
    label = "Read",
    checkAfterQuery = false,
    checkAfterBegin = false,
    checkAfterCommit = true,
    beforeWork, beforeCommit, messages,
    onError,
  } = options;

  assertActive();
  const client = await pool.connect();
  let began = false;
  let committing = false;
  let committed = false;
  let discard: Error | undefined;

  const query: PgQuery = checkAfterQuery
    ? async (sql, values = []) => {
        assertActive();
        const result = await client.query(sql, values);
        assertActive();
        return result;
      }
    : (sql, values = []) => {
        assertActive();
        return client.query(sql, values);
      };

  // A cancelled control query can leave the outcome unknown even after SQL returns.
  const control = options.checkControlQueries ? query : (sql: string) => client.query(sql);
  try {
    if (!options.checkControlQueries) assertActive();
    await control("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    began = true;
    if (checkAfterBegin) assertActive();
    if (beforeWork) {
      await beforeWork(client, query);
      assertActive();
    }
    const result = await work(query, client);
    assertActive();
    if (beforeCommit) await beforeCommit(client, query);
    committing = true;
    await control("COMMIT");
    committed = true;
    if (checkAfterCommit) assertActive();
    return result;
  } catch (error) {
    if (onError) {
      try { onError(error); } catch { /* Diagnostics must not alter rollback or response behavior. */ }
    }
    if (!committed && (!began || committing)) {
      discard = error instanceof Error ? error : new Error(messages?.outcome ?? `${label} snapshot failed`);
    }
    if (began && !committing) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        discard = rollbackError instanceof Error ? rollbackError : new Error(messages?.rollback ?? `${label} rollback failed`);
        throw new AggregateError([error, rollbackError], messages?.aggregate ?? `${label} read and rollback failed; connection discarded`);
      }
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

interface ReadCommittedTransactionOptions {
  readonly messages?: TransactionMessages;
  readonly beforeBegin?: (client: PgClient) => void;
  readonly onError?: () => void;
  readonly mapError?: ((error: unknown) => unknown) | undefined;
  readonly beforeRelease?: () => void;
  readonly label?: string;
}

/**
 * Executes read-write work inside a single READ COMMITTED transaction.
 * Never issues a second ROLLBACK after COMMIT has been attempted; if BEGIN/COMMIT
 * or ROLLBACK throws (unknown connection state), the connection is discarded on release.
 */
export async function runReadCommittedTransaction<T>(
  pool: PgPool,
  work: (query: PgQuery, client: PgClient) => Promise<T>,
  options?: ReadCommittedTransactionOptions,
): Promise<T> {
  const { label = "Write", messages } = options ?? {};
  const client = await pool.connect();
  let began = false;
  let committing = false;
  let committed = false;
  let discard: Error | undefined;

  try {
    options?.beforeBegin?.(client);
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    began = true;
    const result = await work((sql, values) => client.query(sql, values), client);
    committing = true;
    await client.query("COMMIT");
    committed = true;
    return result;
  } catch (error) {
    options?.onError?.();
    if (!committed && (!began || committing)) {
      discard = error instanceof Error ? error : new Error(messages?.outcome ?? `${label} transaction failed`);
    }
    if (began && !committing) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        discard = rollbackError instanceof Error ? rollbackError : new Error(messages?.rollback ?? `${label} rollback failed`);
        throw new AggregateError([error, rollbackError], messages?.aggregate ?? `${label} transaction and rollback failed; connection discarded`);
      }
    }
    throw options?.mapError ? options.mapError(error) : error;
  } finally {
    try { options?.beforeRelease?.(); } finally { client.release(discard); }
  }
}

export function runDocumentTransaction<T, Tx extends { assertPostingComplete(): void; close(): void }>(
  pool: PgPool,
  runtime: DbRuntimeCapability | undefined,
  create: (client: PgClient) => Tx,
  work: (tx: Tx) => Promise<T>,
  { beforeWork, mapError }: {
    readonly beforeWork?: ((client: PgClient) => Promise<void>) | undefined;
    readonly mapError?: (error: unknown) => unknown;
  } = {},
): Promise<T> {
  let tx: Tx;
  return runReadCommittedTransaction(pool, async (_query, client) => {
    if (runtime) await runtime.assertReady(client, "DOCUMENT_COMMAND");
    if (beforeWork) await beforeWork(client);
    const result = await work(tx);
    tx.assertPostingComplete();
    tx.close();
    return result;
  }, {
    label: "PostgreSQL",
    beforeBegin: client => { tx = create(client); },
    onError: () => tx?.close(),
    mapError,
  });
}
