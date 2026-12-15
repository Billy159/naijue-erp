import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import {
  effectiveOperationalRole,
  primaryStaffRole,
  requiresHallForRoles,
  tryNormalizeStaffRoles,
  type StaffRole,
} from "../../../packages/domain/src/roles.ts";
import { entityId, type EntityId } from "../../../packages/domain/src/values.ts";
import { booleanValue, stringValue } from "./codec.ts";
import type { PgQuery } from "./pg-transactions.ts";

export interface ActiveAccountIdentity {
  readonly accountId: EntityId<"account">;
  readonly staffId: EntityId<"staff"> | null;
  readonly staffName: string | null;
  readonly primaryRole: StaffRole;
  readonly operationalRole: StaffRole;
  readonly roles: readonly StaffRole[];
  readonly hallId: EntityId<"hall"> | null;
}

export interface SnapshotIdentityOptions {
  readonly tag: string;
  readonly expectedHallId?: string | null;
  readonly requireActorHallMatch?: boolean;
  readonly requireNativeHallMatch?: boolean;
  readonly requireHallWhenSalesperson?: boolean;
  readonly requireStaffId?: boolean;
  readonly includeStaffName?: boolean;
  readonly lockAccountStaff?: boolean;
  readonly forbiddenMessage?: string;
}

export interface LockedAccountIdentityRecord {
  readonly accountId: EntityId<"account">;
  readonly staffId: EntityId<"staff">;
  readonly loginEnabled: boolean;
  readonly employmentStatus: string;
  readonly rawRole: string;
  readonly roles: readonly StaffRole[] | null;
  readonly primaryRole: StaffRole | null;
  readonly operationalRole: string;
  readonly hallId: EntityId<"hall"> | null;
  readonly hallEnabled: boolean | null;
}

export interface LockedIdentityOptions {
  readonly tagPrefix: string;
  readonly lockRows?: boolean;
  readonly verifyAccountMatch?: boolean;
  readonly ambiguousMessage?: string;
  readonly hallAmbiguousMessage?: string;
  readonly afterStep?: () => void;
}

function tryEntityId<K extends "account" | "staff" | "hall">(kind: K, value: unknown): EntityId<K> | null {
  if (typeof value !== "string") return null;
  try {
    return entityId(kind, value);
  } catch {
    return null;
  }
}

function deny(message: string): never {
  throw new DomainError("FORBIDDEN", message);
}

/**
 * Canonical single-query account + staff + hall identity loader for MVCC read snapshots
 * (and optional FOR SHARE OF a, s locks where hall row locking is not required).
 * Fails closed with DomainError("FORBIDDEN", ...) on any missing, disabled, resigned,
 * malformed, or stale hall state.
 */
export async function loadActiveAccountIdentitySnapshot(
  query: PgQuery,
  accountIdInput: string,
  options: SnapshotIdentityOptions,
): Promise<ActiveAccountIdentity> {
  const {
    tag,
    expectedHallId,
    requireActorHallMatch = false,
    requireNativeHallMatch = false,
    requireHallWhenSalesperson = false,
    requireStaffId = true,
    includeStaffName = false,
    lockAccountStaff = false,
    forbiddenMessage = "Current account is not authorized for business reads",
  } = options;

  const nameSelect = includeStaffName ? " s.name AS staff_name," : "";
  const suffix = lockAccountStaff ? " FOR SHARE OF a, s" : " LIMIT 2";
  const rows = (await query(
    `/* ${tag} */ SELECT a.id AS account_id, a.staff_id, a.login_enabled,${nameSelect} s.role, s.roles, s.employment_status, s.hall_id, h.id AS native_hall_id, h.enabled AS hall_enabled FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id = a.staff_id LEFT JOIN naijue_erp.hall h ON h.id = s.hall_id WHERE a.id = $1::uuid${suffix}`,
    [accountIdInput],
  )).rows;

  if (rows.length !== 1) deny(forbiddenMessage);
  const row = rows[0]!;
  const accountId = tryEntityId("account", row.account_id);
  if (!accountId || accountId !== accountIdInput || row.login_enabled !== true || row.employment_status !== "在职") {
    deny(forbiddenMessage);
  }

  let staffId: EntityId<"staff"> | null = null;
  if (requireStaffId || row.staff_id !== undefined) {
    staffId = tryEntityId("staff", row.staff_id);
    if (requireStaffId && !staffId) deny(forbiddenMessage);
  }

  const roles = tryNormalizeStaffRoles(row.roles) ?? tryNormalizeStaffRoles([row.role]);
  if (!roles) deny(forbiddenMessage);

  let hallId: EntityId<"hall"> | null = null;
  if (row.hall_id !== null && row.hall_id !== undefined) {
    hallId = tryEntityId("hall", row.hall_id);
    if (!hallId) deny(forbiddenMessage);
  }

  if (requireActorHallMatch && hallId !== (expectedHallId ?? null)) deny(forbiddenMessage);
  if (requireHallWhenSalesperson && requiresHallForRoles(roles) && hallId === null) deny(forbiddenMessage);

  if (hallId === null) {
    if (requireNativeHallMatch && (row.native_hall_id !== null || row.hall_enabled !== null)) deny(forbiddenMessage);
  } else {
    if (requireNativeHallMatch && tryEntityId("hall", row.native_hall_id) !== hallId) deny(forbiddenMessage);
    if (row.hall_enabled !== true) deny(forbiddenMessage);
  }

  const primaryRole = primaryStaffRole(roles);
  const operationalRole = effectiveOperationalRole({ role: primaryRole, roles }) ?? primaryRole;
  const staffName = includeStaffName ? (typeof row.staff_name === "string" ? row.staff_name : "") : null;

  return Object.freeze({
    accountId,
    staffId,
    staffName,
    primaryRole,
    operationalRole,
    roles,
    hallId,
  });
}

/**
 * Canonical two-step READ COMMITTED account + staff + hall loader.
 * Locks `user_account` and `staff` first (`FOR SHARE OF a, s`), then locks `hall` (`FOR SHARE`)
 * in a separate statement when `hall_id` is non-null—avoiding outer-join nullable lock errors
 * while observing fresh committed hall state after account/staff lock waits.
 */
export async function loadLockedAccountIdentityRecord(
  query: PgQuery,
  accountId: EntityId<"account">,
  options: LockedIdentityOptions,
): Promise<LockedAccountIdentityRecord | undefined> {
  const {
    tagPrefix,
    lockRows = true,
    verifyAccountMatch = true,
    ambiguousMessage = "Current identity is ambiguous",
    hallAmbiguousMessage = "Current hall is ambiguous",
    afterStep,
  } = options;

  const lockAccountClause = lockRows ? " FOR SHARE OF a, s" : "";
  const rows = (await query(
    `/* ${tagPrefix}:identity */ SELECT a.id AS account_id, a.staff_id, a.login_enabled, s.role, s.roles, s.employment_status, s.hall_id FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id = a.staff_id WHERE a.id = $1::uuid${lockAccountClause}`,
    [accountId],
  )).rows;
  afterStep?.();
  requireDomain(rows.length <= 1, "FORBIDDEN", ambiguousMessage);
  const row = rows[0];
  if (!row) return undefined;

  const nativeAccountId = tryEntityId("account", row.account_id);
  if (verifyAccountMatch) {
    requireDomain(nativeAccountId === accountId, "FORBIDDEN", "Current identity must match the receipt account");
  }
  const resolvedAccountId = nativeAccountId ?? entityId("account", stringValue(row.account_id));
  const staffId = tryEntityId("staff", row.staff_id);
  requireDomain(staffId !== null, "FORBIDDEN", "Current staff identity unavailable");

  let hallId: EntityId<"hall"> | null = null;
  if (row.hall_id !== null) {
    hallId = tryEntityId("hall", row.hall_id);
    requireDomain(hallId !== null, "FORBIDDEN", "Current hall identity unavailable");
  }

  let hallEnabled: boolean | null = null;
  if (hallId !== null) {
    const lockHallClause = lockRows ? " FOR SHARE" : "";
    const halls = (await query(
      `/* ${tagPrefix}:hall */ SELECT id, enabled FROM naijue_erp.hall WHERE id = $1::uuid${lockHallClause}`,
      [hallId],
    )).rows;
    afterStep?.();
    requireDomain(halls.length <= 1, "FORBIDDEN", hallAmbiguousMessage);
    const hall = halls[0];
    hallEnabled = Boolean(hall && tryEntityId("hall", hall.id) === hallId && booleanValue(hall.enabled));
  }

  const rawRole = stringValue(row.role);
  const roles = tryNormalizeStaffRoles(row.roles) ?? tryNormalizeStaffRoles([rawRole]);
  const primaryRole = roles ? primaryStaffRole(roles) : null;
  const operationalRole = effectiveOperationalRole({ role: rawRole, roles: roles ?? undefined }) ?? rawRole;

  return Object.freeze({
    accountId: resolvedAccountId,
    staffId: staffId!,
    loginEnabled: booleanValue(row.login_enabled),
    employmentStatus: stringValue(row.employment_status),
    rawRole,
    roles,
    primaryRole,
    operationalRole,
    hallId,
    hallEnabled,
  });
}
