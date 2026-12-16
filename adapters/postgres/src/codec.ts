import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { decimalToMinor, entityId, quantity, version } from "../../../packages/domain/src/values.ts";
import type { EntityId, EntityKind, MinorAmount, Quantity, Version } from "../../../packages/domain/src/values.ts";

const SQL_TIMESTAMP_EXPR_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*|\(\))?$/;
/** Canonical microsecond ISO-8601 UTC timestamp SQL projection (`YYYY-MM-DD"T"HH24:MI:SS.US"Z"`). */
export function sqlUtcTimestamp(column: string): string {
  requireDomain(SQL_TIMESTAMP_EXPR_RE.test(column), "INVALID_DATABASE_VALUE", "SQL timestamp projection requires a static column identifier");
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}
export function entityIdFromSql<K extends EntityKind>(kind: K, value: unknown): EntityId<K> {
  return entityId(kind, stringValue(value));
}
export function nullableEntityIdFromSql<K extends EntityKind>(kind: K, value: unknown): EntityId<K> | null {
  return value === null ? null : entityIdFromSql(kind, value);
}
export function enumFromSql<T extends string>(
  value: unknown,
  choices: readonly T[],
  errorCode = "INVALID_DATABASE_VALUE",
  message = "Unexpected persisted enum value",
): T {
  requireDomain(typeof value === "string" && choices.includes(value as T), errorCode, message);
  return value as T;
}

export function moneyToSql(value: MinorAmount): string {
  const magnitude = value < 0n ? -value : value;
  requireDomain(magnitude <= 999999999999999999n, "MONEY_STORAGE_OVERFLOW", "Value exceeds approved decimal(18,2) storage; it must not be rounded or truncated");
  const digits = magnitude.toString().padStart(3, "0");
  return `${value < 0n ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
export function moneyFromSql(value: unknown): MinorAmount {
  requireDomain(typeof value === "string", "INVALID_DATABASE_VALUE", "Exact SQL numeric text is required");
  const amount = decimalToMinor(value, { scale: 2 });
  moneyToSql(amount);
  return amount;
}
export function quantityFromSql(value: unknown): Quantity {
  requireDomain(typeof value === "string", "INVALID_DATABASE_VALUE", "Exact SQL bigint text is required");
  return quantity(value);
}
export function versionToSql(value: Version): number {
  requireDomain(value <= 2147483647, "VERSION_STORAGE_OVERFLOW", "Version exceeds the approved PostgreSQL integer storage boundary");
  return value;
}
export function versionFromSql(value: unknown): Version {
  requireDomain(typeof value === "number", "INVALID_DATABASE_VALUE", "SQL integer version is required");
  return version(versionToSql(version(value)));
}
/** Audit bigint strings are explicitly integer minor units/quantities, never JSON floats. */
export function auditJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? item.toString() : item);
}
export function jsonObject(value: unknown): Record<string, unknown> {
  const decoded: unknown = typeof value === "string" ? JSON.parse(value) : value;
  requireDomain(typeof decoded === "object" && decoded !== null && !Array.isArray(decoded), "INVALID_DATABASE_VALUE", "Expected a JSON object");
  return decoded as Record<string, unknown>;
}
export function stringValue(value: unknown): string {
  requireDomain(typeof value === "string", "INVALID_DATABASE_VALUE", "Expected database text");
  return value;
}
export function nullableString(value: unknown): string | null { return value === null ? null : stringValue(value); }
export function booleanValue(value: unknown): boolean {
  requireDomain(typeof value === "boolean", "INVALID_DATABASE_VALUE", "Expected database boolean");
  return value;
}
export function integerValue(value: unknown): number {
  requireDomain(typeof value === "number" && Number.isSafeInteger(value), "INVALID_DATABASE_VALUE", "Expected database integer");
  return value;
}

export const COMPLETE_SCOPE_DECISION = "COMPLETE_SCOPE;ABSENT_IS_ZERO;ALL_FILES_VERIFIED;FINAL_DELTA_VERIFIED;NO_UNRESOLVED_EXCEPTIONS";

export type ImportCheckpointTarget = "WAREHOUSE" | "SKU" | "INVENTORY_LEDGER" | "IMPORT_BATCH";
export type ImportCheckpointCounts = Record<ImportCheckpointTarget, number>;
export interface ImportCheckpoint {
  readonly sequence: number;
  readonly cursor: number;
  readonly counts: ImportCheckpointCounts;
  readonly expected: ImportCheckpointCounts;
}
const CHECKPOINT_TARGETS: readonly ImportCheckpointTarget[] = ["WAREHOUSE", "SKU", "INVENTORY_LEDGER", "IMPORT_BATCH"];
function decodeCheckpointCounts(value: unknown, expected: boolean): ImportCheckpointCounts {
  const row = jsonObject(value);
  const result = Object.fromEntries(CHECKPOINT_TARGETS.map(target => [target, integerValue(row[target])])) as ImportCheckpointCounts;
  requireDomain(Object.keys(row).length === 4 && Object.values(result).every(v => v >= 0 && v < 2147483646), "INVALID_DATABASE_VALUE", "Invalid persisted import counts");
  if (expected) {
    requireDomain(result.IMPORT_BATCH === 1 && result.WAREHOUSE >= 0 && result.SKU >= 0, "INVALID_DATABASE_VALUE", "Invalid expected import counts");
  }
  return result;
}
export function decodeImportCheckpoint(value: unknown): ImportCheckpoint {
  const row = jsonObject(value);
  const result: ImportCheckpoint = {
    sequence: integerValue(row.sequence),
    cursor: integerValue(row.cursor),
    counts: decodeCheckpointCounts(row.counts, false),
    expected: decodeCheckpointCounts(row.expected, true),
  };
  requireDomain(Object.keys(row).length === 4 && result.sequence >= 0 && result.sequence < 2147483646 && result.cursor >= 0
    && result.cursor < 2147483646 && CHECKPOINT_TARGETS.every(target => result.counts[target] <= result.expected[target]),
    "INVALID_DATABASE_VALUE", "Invalid persisted import checkpoint");
  return result;
}
