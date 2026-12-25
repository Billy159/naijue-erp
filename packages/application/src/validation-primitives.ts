import { DomainError, requireDomain } from "../../domain/src/errors.ts";
import { isStaffRole, tryNormalizeStaffRoles, type StaffRole } from "../../domain/src/roles.ts";
import { entityId } from "../../domain/src/values.ts";
import type { EntityId } from "../../domain/src/values.ts";
import { canonicalRequestValue } from "./canonical-request-value.ts";
import type { ActorContext } from "./ports.ts";

export function plainRecord(value: unknown, keys: readonly string[], onInvalid: () => never, allowNullPrototype = false): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) onInvalid();
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && !(allowNullPrototype && proto === null)) onInvalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || !keys.every(key => Object.hasOwn(row, key))) onInvalid();
  return row;
}

export function checkedActor(actor: ActorContext, message = "Invalid trusted actor"): ActorContext {
  try {
    if (!actor || !Object.hasOwn(actor, "hallId")) throw new Error("Missing hall fact");
    return Object.freeze({
      accountId: entityId("account", actor.accountId),
      hallId: actor.hallId === null ? null : entityId("hall", actor.hallId)
    });
  } catch {
    throw new Error(message);
  }
}

export interface RoleActorContext extends ActorContext {
  readonly role: StaffRole;
  readonly roles?: readonly StaffRole[] | undefined;
}

export function checkedRoleActor<T extends RoleActorContext>(
  actor: T,
  message = "Invalid trusted role actor",
  options: { readonly roleMessage?: string; readonly identityMessage?: string } = {}
): T {
  if (!actor || typeof actor !== "object" || !["accountId", "hallId", "role"].every(key => Object.hasOwn(actor, key))) {
    throw new Error(message);
  }
  if (!isStaffRole(actor.role)) {
    throw new Error(options.roleMessage ?? message);
  }
  let normalizedRoles: readonly StaffRole[] | undefined;
  if (actor.roles !== undefined) {
    const parsed = tryNormalizeStaffRoles(actor.roles);
    if (!parsed) throw new Error(options.roleMessage ?? message);
    normalizedRoles = parsed;
  }
  try {
    return Object.freeze({
      accountId: entityId("account", actor.accountId),
      hallId: actor.hallId === null ? null : entityId("hall", actor.hallId),
      role: actor.role,
      ...(normalizedRoles ? { roles: normalizedRoles } : {}),
    }) as T;
  } catch {
    throw new Error(options.identityMessage ?? message);
  }
}

function defaultInvalidRequestKey(): never {
  throw new DomainError("INVALID_PARTY_INPUT", "Request does not match the maintenance contract");
}

export function checkedRequestKey(input: unknown, onInvalid: () => never = defaultInvalidRequestKey): string {
  if (typeof input !== "string" || !/^[A-Za-z0-9._:-]{1,200}$/.test(input)) onInvalid();
  return input;
}

export function checkedNonBlankName(input: unknown, onInvalid: () => never = defaultInvalidRequestKey): string {
  if (typeof input !== "string" || input.trim().length === 0 || input.includes("\0") || input.length > 2048) onInvalid();
  return input;
}

export function assertSignalActive(signal: AbortSignal, code: string, message: string, strictInstance = false): void {
  if (strictInstance && !(signal instanceof AbortSignal)) throw new TypeError("An explicit AbortSignal is required");
  if (signal.aborted) throw new DomainError(code, message);
}

export function checkedActionTimestamp(value: string, normalizeMicros = false): string {
  if (normalizeMicros) {
    const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d:\d\d)$/.exec(value);
    requireDomain(match && Number.isFinite(Date.parse(value)), "INVALID_ACTION_TIME", "Trusted exact time required");
    return `${new Date(value).toISOString().slice(0, 19)}.${(match[2] ?? "").padEnd(6, "0")}Z`;
  }
  requireDomain(typeof value === "string" && Number.isFinite(Date.parse(value)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(value),
    "INVALID_ACTION_TIME", "Trusted completion time required");
  return value;
}

export function canonicalValuesEqual(left: unknown, right: unknown): boolean {
  return canonicalRequestValue(left) === canonicalRequestValue(right);
}

export type CheckedAccountId = EntityId<"account">;
