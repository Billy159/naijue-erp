import { DomainError, requireDomain } from "../../domain/src/index.ts";
import { entityId, nextVersion, version, type EntityId, type EntityKind, type Version } from "../../domain/src/index.ts";
import type { ActorContext } from "./sales-service.ts";
import { requestHash } from "./shared-primitives.ts";
import { checkedNonBlankName, checkedRequestKey, checkedRoleActor, plainRecord } from "./shared-primitives.ts";

export type PartyKind = "CUSTOMER" | "SUPPLIER";
export type PartyAction = "CREATE" | "EDIT" | "DISABLE" | "RESTORE";
export type PartyRole = "ADMIN" | "WAREHOUSE" | "SALESPERSON";
export interface PartyActor extends ActorContext { readonly role: PartyRole }
export interface CustomerRecord { readonly id: EntityId<"customer">; readonly code: string; readonly name: string; readonly enabled: boolean; readonly version: Version; readonly createdAt: string | null; readonly updatedAt: string | null }
export interface SupplierRecord { readonly id: EntityId<"supplier">; readonly code: string; readonly name: string; readonly enabled: boolean; readonly version: Version; readonly createdAt: string | null; readonly updatedAt: string | null }
export type PartyRecord = CustomerRecord | SupplierRecord;
export type PartyCommand = { readonly kind: PartyKind; readonly actor: PartyActor; readonly requestKey: string } & ({ readonly action: "CREATE"; readonly name: string } | { readonly action: "EDIT"; readonly id: string; readonly expectedVersion: Version; readonly name: string; readonly enabled: boolean } | { readonly action: "DISABLE" | "RESTORE"; readonly id: string; readonly expectedVersion: Version });
export interface PartyResult { readonly operationId: EntityId<"operation">; readonly kind: PartyKind; readonly partyId: string; readonly version: Version; readonly code: string; readonly enabled: boolean }
export interface PartyReceipt { readonly id: EntityId<"operation">; readonly actorAccountId: EntityId<"account">; readonly requestKey: string; readonly requestHash: string; readonly kind: PartyKind; readonly action: PartyAction; readonly targetId: string; readonly result: PartyResult; readonly completedAt: string }
export interface PartyAuditValues { readonly version: Version; readonly code?: string; readonly name?: string; readonly enabled?: boolean }
export interface PartyAudit { readonly id: EntityId<"audit">; readonly operationId: EntityId<"operation">; readonly actorAccountId: EntityId<"account">; readonly kind: PartyKind; readonly targetId: string; readonly action: PartyAction; readonly before: PartyAuditValues | null; readonly after: PartyAuditValues; readonly occurredAt: string }
export interface PartySearch { readonly search: string; readonly enabled: "ALL" | "ENABLED" | "DISABLED"; readonly page: number; readonly pageSize: 20 | 50 | 100 }
export interface PartyPage<T> { readonly items: readonly T[]; readonly total: number; readonly page: number; readonly pageSize: 20 | 50 | 100 }
export interface PartyCandidate { readonly id: string; readonly code: string; readonly name: string }
export interface PartyTransaction {
  getReceipt(actor: EntityId<"account">, requestKey: string, kind: PartyKind): Promise<PartyReceipt | undefined>;
  getCustomer(id: EntityId<"customer">): Promise<CustomerRecord | undefined>; getSupplier(id: EntityId<"supplier">): Promise<SupplierRecord | undefined>;
  reserveCustomerCode(): Promise<string>; reserveSupplierCode(): Promise<string>;
  putCustomer(row: CustomerRecord): Promise<void>; putSupplier(row: SupplierRecord): Promise<void>;
  customerIsEnabledHallDefault(id: EntityId<"customer">): Promise<boolean>;
  searchCustomers(query: PartySearch): Promise<PartyPage<CustomerRecord>>; searchSuppliers(query: PartySearch): Promise<PartyPage<SupplierRecord>>;
  appendAudit(row: PartyAudit): Promise<void>; insertReceipt(row: PartyReceipt): Promise<void>;
}
export interface PartyUnitOfWork { transaction<T>(work: (tx: PartyTransaction) => Promise<T>): Promise<T> }
export type PartyIntent = PartyAction | "LIST" | "DETAIL" | "CANDIDATES" | "RECEIPT";
export interface PartyAuthorization { assertAllowed(actor: PartyActor, kind: PartyKind, intent: PartyIntent, tx: PartyTransaction): Promise<void> }
export interface PartyCodeAllocator { allocateCustomerCode(tx: PartyTransaction): Promise<string>; allocateSupplierCode(tx: PartyTransaction): Promise<string> }
export interface PartyDependencies { readonly unitOfWork: PartyUnitOfWork; readonly authorization: PartyAuthorization; readonly codes: PartyCodeAllocator; readonly now: () => string; readonly newId: <K extends EntityKind>(kind: K) => EntityId<K> }

export const PARTY_SEQUENCE_MAX = 9223372036854775807n;
const codePrefix = (kind: PartyKind): "KH" | "GYS" => { requireDomain(kind === "CUSTOMER" || kind === "SUPPLIER", "INVALID_PARTY_INPUT", "Unknown party numbering kind"); return kind === "CUSTOMER" ? "KH" : "GYS"; };
const suffixNum = (digits: string): bigint => { const c = digits.replace(/^0+/, "") || "0", lim = PARTY_SEQUENCE_MAX.toString(); requireDomain(c.length < lim.length || (c.length === lim.length && c <= lim), "PARTY_CODE_EXHAUSTED", "Sequence storage exhausted"); return BigInt(c); };
export function nextApprovedPartyNumber(kind: PartyKind, lastValue: string, isCalled: boolean, highestExistingCode: string | null): bigint {
  const pre = codePrefix(kind); requireDomain(typeof lastValue === "string" && /^[1-9]\d*$/.test(lastValue) && typeof isCalled === "boolean", "INVALID_DATABASE_VALUE", "Invalid native sequence state");
  let next = suffixNum(lastValue) + (isCalled ? 1n : 0n);
  if (highestExistingCode !== null) { requireDomain(typeof highestExistingCode === "string" && new RegExp(`^${pre}[0-9]+$`).test(highestExistingCode), "INVALID_DATABASE_VALUE", "Wrong exact-prefix existing code supplied for allocation"); const ex = suffixNum(highestExistingCode.slice(pre.length)); if (ex >= next) next = ex + 1n; }
  requireDomain(next >= 1n && next <= PARTY_SEQUENCE_MAX, "PARTY_CODE_EXHAUSTED", "Party code sequence storage exhausted"); return next;
}
export function formatApprovedPartyCode(kind: PartyKind, number: bigint): string {
  const pre = codePrefix(kind); requireDomain(typeof number === "bigint" && number >= 1n && number <= PARTY_SEQUENCE_MAX, "PARTY_CODE_EXHAUSTED", "Party code exceeds sequence storage"); return pre + number.toString().padStart(6, "0");
}
export const createApprovedPartyCodeAllocator = (): PartyCodeAllocator => Object.freeze({ allocateCustomerCode: (tx: PartyTransaction) => tx.reserveCustomerCode(), allocateSupplierCode: (tx: PartyTransaction) => tx.reserveSupplierCode() });

function invalid(): never { throw new DomainError("INVALID_PARTY_INPUT", "Request does not match the independent party contract"); }
export const partyObject = (input: unknown, keys: readonly string[]): Record<string, unknown> => plainRecord(input, keys, invalid, true);
export const partyKind = (input: unknown): PartyKind => { if (input !== "CUSTOMER" && input !== "SUPPLIER") invalid(); return input; };
export const partyRequestKey = (input: unknown): string => checkedRequestKey(input, invalid);
export const partyName = (input: unknown): string => checkedNonBlankName(input, invalid);
export const checkedPartyActor = (input: PartyActor): PartyActor => checkedRoleActor(input, "Invalid trusted party actor", { roleMessage: "Invalid trusted party role", identityMessage: "Invalid trusted party actor identity" });
export function parsePartyCommand(input: unknown, actor: PartyActor, kind: PartyKind): PartyCommand {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid();
  const action = (input as Record<string, unknown>).action; if (!["CREATE", "EDIT", "DISABLE", "RESTORE"].includes(action as string)) invalid();
  const r = partyObject(input, action === "CREATE" ? ["action", "requestKey", "name"] : action === "EDIT" ? ["action", "requestKey", "id", "expectedVersion", "name", "enabled"] : ["action", "requestKey", "id", "expectedVersion"]);
  const requestKey = partyRequestKey(r.requestKey);
  if (action === "CREATE") return { kind, actor, action, requestKey, name: partyName(r.name) };
  if (typeof r.id !== "string" || typeof r.expectedVersion !== "number" || r.expectedVersion > 2147483647) invalid();
  const id = entityId(kind === "CUSTOMER" ? "customer" : "supplier", r.id), expectedVersion = version(r.expectedVersion);
  if (action === "EDIT") { if (typeof r.enabled !== "boolean") invalid(); return { kind, actor, action, requestKey, id, expectedVersion, name: partyName(r.name), enabled: r.enabled }; }
  return { kind, actor, action: action as "DISABLE" | "RESTORE", requestKey, id, expectedVersion };
}
export function parsePartySearch(input: unknown, candidates: boolean, wire = false): PartySearch {
  const r = partyObject(wire && input && typeof input === "object" && !Array.isArray(input) ? { ...input } : input, candidates ? ["search", "page", "pageSize"] : ["search", "enabled", "page", "pageSize"]);
  if (typeof r.search !== "string" || r.search.length > 200 || r.search.includes("\0")) invalid();
  const num = (v: unknown): number => { if (wire) { if (typeof v !== "string" || !/^[1-9]\d*$/.test(v)) invalid(); v = Number(v); } if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1) invalid(); return v; };
  const page = num(r.page), pageSize = num(r.pageSize), enabled = candidates ? "ENABLED" : r.enabled;
  if (![20, 50, 100].includes(pageSize) || !Number.isSafeInteger((page - 1) * pageSize) || (enabled !== "ALL" && enabled !== "ENABLED" && enabled !== "DISABLED")) invalid();
  return { search: r.search, page, pageSize: pageSize as PartySearch["pageSize"], enabled };
}
export function assertAllocatedPartyCode(input: unknown): asserts input is string { requireDomain(typeof input === "string" && input.trim().length > 0 && !input.includes("\0"), "INVALID_ALLOCATED_CODE", "Trusted allocator must return a nonempty exact code"); }

const load = (tx: PartyTransaction, kind: PartyKind, id: string): Promise<PartyRecord | undefined> => kind === "CUSTOMER" ? tx.getCustomer(entityId("customer", id)) : tx.getSupplier(entityId("supplier", id));
const auditValues = (r: PartyRecord, p?: PartyRecord): PartyAuditValues => ({ version: r.version, ...(!p || r.code !== p.code ? { code: r.code } : {}), ...(!p || r.name !== p.name ? { name: r.name } : {}), ...(!p || r.enabled !== p.enabled ? { enabled: r.enabled } : {}) });
export function createPartyMaintenanceService(deps: PartyDependencies) {
  const { unitOfWork, authorization, codes, now, newId } = deps ?? {};
  if (typeof unitOfWork?.transaction !== "function" || typeof authorization?.assertAllowed !== "function" || typeof codes?.allocateCustomerCode !== "function" || typeof codes?.allocateSupplierCode !== "function" || typeof now !== "function" || typeof newId !== "function") throw new TypeError("Party maintenance requires explicit current authorization, trusted split-code allocators, storage, clock and identifiers");
  return Object.freeze({
    async execute(input: PartyCommand): Promise<PartyResult> {
      const isolated = structuredClone(input), actor = checkedPartyActor(isolated.actor), kind = partyKind(isolated.kind), { actor: _a, kind: _k, ...body } = isolated;
      const cmd = parsePartyCommand(body, actor, kind), fp = requestHash({ ...cmd, actor: { accountId: actor.accountId } });
      return unitOfWork.transaction(async tx => {
        await authorization.assertAllowed(actor, kind, cmd.action, tx);
        const receipt = await tx.getReceipt(actor.accountId, cmd.requestKey, kind);
        if (receipt) { requireDomain(receipt.requestHash === fp, "IDEMPOTENCY_CONFLICT", "Original operation key has different content"); requireDomain(await load(tx, kind, receipt.targetId), "PARTY_NOT_FOUND", "Committed party is unavailable"); await authorization.assertAllowed(actor, kind, cmd.action, tx); return structuredClone(receipt.result); }
        let prev: PartyRecord | undefined, next: PartyRecord;
        const ts = now(); requireDomain(typeof ts === "string" && !Number.isNaN(Date.parse(ts)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(ts), "INVALID_ACTION_TIME", "Real system time with timezone is required");
        if (cmd.action === "CREATE") {
          const id = newId(kind === "CUSTOMER" ? "customer" : "supplier"); requireDomain(!(await load(tx, kind, id)), "VERSION_CONFLICT", "New party identity already exists");
          const code = kind === "CUSTOMER" ? await codes.allocateCustomerCode(tx) : await codes.allocateSupplierCode(tx); assertAllocatedPartyCode(code);
          const vals = { code, name: cmd.name, enabled: true, version: version(1), createdAt: ts, updatedAt: ts };
          next = kind === "CUSTOMER" ? { id: entityId("customer", id), ...vals } : { id: entityId("supplier", id), ...vals };
        } else {
          prev = await load(tx, kind, cmd.id); requireDomain(prev, "PARTY_NOT_FOUND", "Party is unavailable");
          requireDomain(prev.version === cmd.expectedVersion, "VERSION_CONFLICT", "Expected version does not match"); requireDomain(prev.version < 2147483647, "VERSION_STORAGE_OVERFLOW", "Version storage exhausted");
          if (cmd.action === "EDIT") requireDomain(cmd.name !== prev.name || cmd.enabled !== prev.enabled, "NO_PARTY_CHANGE", "No name or enabled-state change supplied");
          if (cmd.action === "DISABLE") requireDomain(prev.enabled, "INVALID_PARTY_STATE", "Party is already disabled");
          if (cmd.action === "RESTORE") requireDomain(!prev.enabled, "INVALID_PARTY_STATE", "Party is already enabled");
          const enabled = cmd.action === "EDIT" ? cmd.enabled : cmd.action === "DISABLE" ? false : cmd.action === "RESTORE" ? true : prev.enabled;
          if (kind === "CUSTOMER" && prev.enabled && !enabled) requireDomain(!(await tx.customerIsEnabledHallDefault(entityId("customer", prev.id))), "CUSTOMER_DEFAULT_IN_USE", "An enabled hall still uses this default customer");
          next = { ...prev, name: cmd.action === "EDIT" ? cmd.name : prev.name, enabled, version: nextVersion(prev.version), updatedAt: ts };
        }
        if (kind === "CUSTOMER") await tx.putCustomer(next as CustomerRecord); else await tx.putSupplier(next as SupplierRecord);
        const operationId = newId("operation"), result: PartyResult = { operationId, kind, partyId: next.id, version: next.version, code: next.code, enabled: next.enabled };
        await tx.appendAudit({ id: newId("audit"), operationId, actorAccountId: actor.accountId, kind, targetId: next.id, action: cmd.action, before: prev ? auditValues(prev, next) : null, after: auditValues(next, prev), occurredAt: ts });
        await tx.insertReceipt({ id: operationId, actorAccountId: actor.accountId, requestKey: cmd.requestKey, requestHash: fp, kind, action: cmd.action, targetId: next.id, result, completedAt: ts });
        return result;
      });
    },
    async search(actorInput: PartyActor, kindInput: PartyKind, input: unknown, candidates = false) {
      const actor = checkedPartyActor(actorInput), kind = partyKind(kindInput), query = parsePartySearch(input, candidates);
      return unitOfWork.transaction(async tx => {
        await authorization.assertAllowed(actor, kind, candidates ? "CANDIDATES" : "LIST", tx);
        const res: PartyPage<PartyRecord> = kind === "CUSTOMER" ? await tx.searchCustomers(query) : await tx.searchSuppliers(query);
        return candidates ? { ...res, items: res.items.map(({ id, code, name }) => ({ id, code, name })) } : res;
      });
    },
    async detail(actorInput: PartyActor, kindInput: PartyKind, id: string) {
      const actor = checkedPartyActor(actorInput), kind = partyKind(kindInput); entityId(kind === "CUSTOMER" ? "customer" : "supplier", id);
      return unitOfWork.transaction(async tx => { await authorization.assertAllowed(actor, kind, "DETAIL", tx); const row = await load(tx, kind, id); requireDomain(row, "PARTY_NOT_FOUND", "Party is unavailable"); return row; });
    },
    async receipt(actorInput: PartyActor, kindInput: PartyKind, keyInput: string) {
      const actor = checkedPartyActor(actorInput), kind = partyKind(kindInput), key = partyRequestKey(keyInput);
      return unitOfWork.transaction(async tx => {
        await authorization.assertAllowed(actor, kind, "RECEIPT", tx); const row = await tx.getReceipt(actor.accountId, key, kind);
        requireDomain(row, "RECEIPT_NOT_FOUND", "Receipt is unavailable"); requireDomain(await load(tx, kind, row.targetId), "PARTY_NOT_FOUND", "Committed party is unavailable");
        await authorization.assertAllowed(actor, kind, row.action, tx);
        return { requestKey: row.requestKey, action: row.action, status: "COMMITTED" as const, completedAt: row.completedAt, result: row.result };
      });
    },
  });
}
export const createSourcePartyAuthorization = (): PartyAuthorization => ({
  async assertAllowed(actor, kind, intent) { const cur = checkedPartyActor(actor); partyKind(kind); requireDomain(intent === "CANDIDATES" || cur.role === "ADMIN" || cur.role === "WAREHOUSE", "FORBIDDEN", "Party maintenance requires an approved maintenance role"); },
});
