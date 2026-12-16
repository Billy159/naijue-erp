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

export interface RepeatableReadSnapshotOptions {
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
    beforeWork,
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

  try {
    assertActive();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    began = true;
    if (checkAfterBegin) assertActive();
    if (beforeWork) {
      await beforeWork(client, query);
      assertActive();
    }
    const result = await work(query, client);
    assertActive();
    committing = true;
    await client.query("COMMIT");
    committed = true;
    if (checkAfterCommit) assertActive();
    return result;
  } catch (error) {
    if (onError) {
      try { onError(error); } catch { /* Diagnostics must not alter rollback or response behavior. */ }
    }
    if (!committed && (!began || committing)) {
      discard = error instanceof Error ? error : new Error(`${label} snapshot failed`);
    }
    if (began && !committing) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        discard = rollbackError instanceof Error ? rollbackError : new Error(`${label} rollback failed`);
        throw new AggregateError([error, rollbackError], `${label} read and rollback failed; connection discarded`);
      }
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

export interface ReadCommittedTransactionOptions {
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
  const label = options?.label ?? "Write";
  const client = await pool.connect();
  let began = false;
  let committing = false;
  let committed = false;
  let discard: Error | undefined;

  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    began = true;
    const result = await work((sql, values) => client.query(sql, values), client);
    committing = true;
    await client.query("COMMIT");
    committed = true;
    return result;
  } catch (error) {
    if (!committed && (!began || committing)) {
      discard = error instanceof Error ? error : new Error(`${label} transaction failed`);
    }
    if (began && !committing) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        discard = rollbackError instanceof Error ? rollbackError : new Error(`${label} rollback failed`);
        throw new AggregateError([error, rollbackError], `${label} transaction and rollback failed; connection discarded`);
      }
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
