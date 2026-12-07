import { DomainError, requireDomain } from "../../domain/src/errors.ts";
import { entityId, version } from "../../domain/src/values.ts";
import { parseCustomerCreditLimit, parseCustomerPriceTier } from "./customer-pricing.ts";
import type { PartyActor, PartyCommand, PartyKind, PartySearch } from "./party-maintenance-ports.ts";
import { checkedNonBlankName, checkedRequestKey, checkedRoleActor, plainRecord } from "./validation-primitives.ts";

function invalid(): never { throw new DomainError("INVALID_PARTY_INPUT", "Request does not match the independent party contract"); }
export function partyObject(input: unknown, keys: readonly string[]): Record<string, unknown> {
  return plainRecord(input, keys, invalid, true);
}
export function partyKind(input: unknown): PartyKind { if (input !== "CUSTOMER" && input !== "SUPPLIER") invalid(); return input; }
export function partyRequestKey(input: unknown): string { return checkedRequestKey(input, invalid); }
export function partyName(input: unknown): string { return checkedNonBlankName(input, invalid); }
export function checkedPartyActor(input: PartyActor): PartyActor {
  return checkedRoleActor(input, "Invalid trusted party actor", {
    roleMessage: "Invalid trusted party role",
    identityMessage: "Invalid trusted party actor identity"
  });
}
export function parsePartyCommand(input: unknown, actor: PartyActor, kind: PartyKind): PartyCommand {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid();
  const raw = input as Record<string, unknown>;
  const action = raw.action;
  if (!["CREATE", "EDIT", "DISABLE", "RESTORE"].includes(action as string)) invalid();
  const baseKeys = action === "CREATE" ? ["action", "requestKey", "name"] : action === "EDIT" ? ["action", "requestKey", "id", "expectedVersion", "name", "enabled"] : ["action", "requestKey", "id", "expectedVersion"];
  const extraKeys: string[] = [];
  if (kind === "CUSTOMER" && (action === "CREATE" || action === "EDIT")) {
    if (Object.hasOwn(raw, "priceTier")) extraKeys.push("priceTier");
    if (Object.hasOwn(raw, "creditLimit")) extraKeys.push("creditLimit");
  }
  const row = partyObject(input, [...baseKeys, ...extraKeys]); const requestKey = partyRequestKey(row.requestKey);
  const customerExtras = kind === "CUSTOMER" && (action === "CREATE" || action === "EDIT") ? {
    ...(Object.hasOwn(row, "priceTier") ? { priceTier: parseCustomerPriceTier(row.priceTier, invalid) } : {}),
    ...(Object.hasOwn(row, "creditLimit") ? { creditLimit: parseCustomerCreditLimit(row.creditLimit, invalid) } : {}),
  } : {};
  if (action === "CREATE") return { kind, actor, action, requestKey, name: partyName(row.name), ...customerExtras };
  if (typeof row.id !== "string" || typeof row.expectedVersion !== "number" || row.expectedVersion > 2147483647) invalid();
  const id = entityId(kind === "CUSTOMER" ? "customer" : "supplier", row.id); const expectedVersion = version(row.expectedVersion);
  if (action === "EDIT") {
    if (typeof row.enabled !== "boolean") invalid();
    return { kind, actor, action, requestKey, id, expectedVersion, name: partyName(row.name), enabled: row.enabled, ...customerExtras };
  }
  return { kind, actor, action: action as "DISABLE" | "RESTORE", requestKey, id, expectedVersion };
}
export function parsePartySearch(input: unknown, candidates: boolean, wire = false): PartySearch {
  const candidate = wire && input && typeof input === "object" && !Array.isArray(input) ? { ...input } : input;
  const row = partyObject(candidate, candidates ? ["search", "page", "pageSize"] : ["search", "enabled", "page", "pageSize"]);
  if (typeof row.search !== "string" || row.search.length > 200 || row.search.includes("\0")) invalid();
  const number = (value: unknown): number => {
    if (wire) { if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) invalid(); value = Number(value); }
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) invalid(); return value;
  };
  const page = number(row.page); const pageSize = number(row.pageSize);
  if (![20, 50, 100].includes(pageSize) || !Number.isSafeInteger((page - 1) * pageSize)) invalid();
  const enabled = candidates ? "ENABLED" : row.enabled;
  if (enabled !== "ALL" && enabled !== "ENABLED" && enabled !== "DISABLED") invalid();
  return { search: row.search, page, pageSize: pageSize as PartySearch["pageSize"], enabled };
}
export function assertAllocatedPartyCode(input: unknown): asserts input is string {
  requireDomain(typeof input === "string" && input.trim().length > 0 && !input.includes("\0"), "INVALID_ALLOCATED_CODE", "Trusted allocator must return a nonempty exact code");
}
