import { DomainError, requireDomain } from "../../domain/src/index.ts";
import { entityId } from "../../domain/src/index.ts";
import { assertMaintenanceResultMatches, diffMaintenanceFacts, readAuthorizedMaintenanceReceipt } from "./shared-primitives.ts";
import { checkedActionTimestamp, checkedActor, checkedNonBlankName, checkedRequestKey, parseUuid, plainRecord } from "./shared-primitives.ts";
import type { MaintenanceEvidenceSession, MaintenanceJsonObject, MaintenanceResult } from "./shared-primitives.ts";
import type { ActorContext } from "./sales-service.ts";
import { requestHash } from "./shared-primitives.ts";

export type OrganizationMaintenanceKind = "HALL" | "WAREHOUSE" | "STAFF" | "ACCOUNT" | "PAYMENT_METHOD" | "PAYMENT_ACCOUNT";
export interface OrganizationListQuery { readonly search: string; readonly status: "normal" | "disabled" | "all"; readonly hallId: string | null; readonly page: number; readonly pageSize: 20 | 50 | 100 }
export type StaffRoleFilter = "" | "ADMIN" | "WAREHOUSE" | "SALESPERSON";
export type StaffLoginStatusFilter = "" | "open" | "closed";
export interface StaffRoleListQuery extends OrganizationListQuery { readonly role: StaffRoleFilter }
export interface StaffLoginStatusListQuery extends OrganizationListQuery { readonly role?: StaffRoleFilter; readonly loginStatus: StaffLoginStatusFilter }
export interface PaymentAccountMethodListQuery extends OrganizationListQuery { readonly paymentMethodId: string | null }
export type OrganizationReadListQuery = OrganizationListQuery | StaffRoleListQuery | StaffLoginStatusListQuery | PaymentAccountMethodListQuery;
export interface OrganizationReference { readonly id: string; readonly name: string; readonly enabled: boolean }
interface Base { readonly id: string; readonly version: number; readonly createdAt: string | null; readonly updatedAt: string | null }
export type OrganizationMaintenanceRecord =
  | (Base & { readonly kind: "HALL"; readonly name: string; readonly enabled: boolean; readonly defaultCustomer: OrganizationReference | null; readonly defaultSalesWarehouse: (OrganizationReference & { readonly hallId: string }) | null })
  | (Base & { readonly kind: "WAREHOUSE"; readonly name: string; readonly enabled: boolean; readonly hall: OrganizationReference })
  | (Base & { readonly kind: "STAFF"; readonly name: string; readonly hall: OrganizationReference | null; readonly role: string; readonly contact: string | null; readonly employmentStatus: string; readonly departureDate?: string | null; readonly account: { readonly id: string; readonly loginName: string; readonly loginEnabled: boolean; readonly authVersion: number; readonly version: number } | null })
  | (Base & { readonly kind: "ACCOUNT"; readonly loginName: string; readonly loginEnabled: boolean; readonly authVersion: number; readonly staff: { readonly id: string; readonly name: string; readonly role: string; readonly employmentStatus: string; readonly hallId: string | null } })
  | (Base & { readonly kind: "PAYMENT_METHOD"; readonly name: string; readonly enabled: boolean })
  | (Base & { readonly kind: "PAYMENT_ACCOUNT"; readonly name: string; readonly enabled: boolean; readonly paymentMethod: OrganizationReference; readonly halls: readonly OrganizationReference[] });
export interface OrganizationMaintenancePage { readonly kind: OrganizationMaintenanceKind; readonly page: number; readonly pageSize: 20 | 50 | 100; readonly total: number; readonly items: readonly OrganizationMaintenanceRecord[] }
export interface OrganizationReadTransaction { readonly evidence: MaintenanceEvidenceSession; readList(kind: OrganizationMaintenanceKind, query: OrganizationReadListQuery): Promise<OrganizationMaintenancePage>; readDetail(kind: OrganizationMaintenanceKind, id: string): Promise<OrganizationMaintenanceRecord | null> }
export interface OrganizationReadUnitOfWork { transaction<T>(work: (tx: OrganizationReadTransaction) => Promise<T>): Promise<T> }
export interface OrganizationReadService { list(actor: ActorContext, kind: OrganizationMaintenanceKind, input: unknown): Promise<OrganizationMaintenancePage>; detail(actor: ActorContext, kind: OrganizationMaintenanceKind, input: unknown): Promise<OrganizationMaintenanceRecord | null> }
export type OrganizationWriteKind = "HALL" | "WAREHOUSE";
export type OrganizationWriteAction = "CREATE" | "EDIT" | "DISABLE" | "RESTORE";
export interface HallWriteValues { readonly name: string; readonly enabled: boolean; readonly defaultCustomerId: string | null; readonly defaultSalesWarehouseId: string | null }
export interface WarehouseWriteValues { readonly name: string; readonly enabled: boolean; readonly hallId: string }
export type OrganizationWriteRecord = (HallWriteValues & { readonly kind: "HALL"; readonly id: string; readonly version: number }) | (WarehouseWriteValues & { readonly kind: "WAREHOUSE"; readonly id: string; readonly version: number; readonly createdOperationId: string | null });
export type OrganizationWriteCommand = { readonly requestKey: string } & ({ readonly action: "CREATE"; readonly values: HallWriteValues | WarehouseWriteValues } | { readonly action: "EDIT"; readonly id: string; readonly expectedVersion: number; readonly values: HallWriteValues | WarehouseWriteValues } | { readonly action: "DISABLE" | "RESTORE"; readonly id: string; readonly expectedVersion: number });
export interface OrganizationWriteTransaction { readonly evidence: MaintenanceEvidenceSession; lockTopology(): Promise<void>; load(kind: OrganizationWriteKind, id: string): Promise<OrganizationWriteRecord | undefined>; validateChange(previous: OrganizationWriteRecord | undefined, next: OrganizationWriteRecord, actor?: ActorContext): Promise<void>; put(previous: OrganizationWriteRecord | undefined, next: OrganizationWriteRecord): Promise<void> }
export interface OrganizationWriteUnitOfWork { transaction<T>(work: (tx: OrganizationWriteTransaction) => Promise<T>): Promise<T> }
export interface OrganizationWriteDependencies { readonly unitOfWork: OrganizationWriteUnitOfWork; readonly now: () => string; readonly newId: (kind: "hall" | "warehouse" | "operation") => string }
export interface OrganizationWriteService { execute(actor: ActorContext, kind: OrganizationWriteKind, input: unknown): Promise<MaintenanceResult>; receipt(actor: ActorContext, kind: OrganizationWriteKind, requestKey: string): Promise<{ readonly requestKey: string; readonly action: string; readonly status: "COMMITTED"; readonly completedAt: string; readonly result: MaintenanceResult }> }

const kinds: readonly string[] = ["HALL", "WAREHOUSE", "STAFF", "ACCOUNT", "PAYMENT_METHOD", "PAYMENT_ACCOUNT"];
function invalidCmd(): never { throw new DomainError("INVALID_ORGANIZATION_COMMAND", "Invalid hall/warehouse command"); }
function invalid(): never { throw new DomainError("INVALID_ORGANIZATION_QUERY", "Invalid settings read parameters"); }
export const organizationWriteKind = (v: unknown): OrganizationWriteKind => { if (v !== "HALL" && v !== "WAREHOUSE") invalidCmd(); return v; };
export const organizationKind = (v: unknown): OrganizationMaintenanceKind => { if (typeof v !== "string" || !kinds.includes(v)) invalid(); return v as OrganizationMaintenanceKind; };
const bag = (v: unknown): Record<string, unknown> => { requireDomain(v !== null && typeof v === "object" && !Array.isArray(v), "INVALID_DATABASE_VALUE", "Invalid trusted settings record"); return v as Record<string, unknown>; };
const uuid = (v: unknown): string => { requireDomain(typeof v === "string", "INVALID_DATABASE_VALUE", "Missing native reference id"); return entityId("hall", v); };
const text = (v: unknown): string => { requireDomain(typeof v === "string" && v.trim().length > 0, "INVALID_DATABASE_VALUE", "Missing native label"); return v; };
const bool = (v: unknown): boolean => { requireDomain(typeof v === "boolean", "INVALID_DATABASE_VALUE", "Missing native state"); return v; };
const ver = (v: unknown): number => { requireDomain(typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 2147483647, "INVALID_DATABASE_VALUE", "Invalid native version"); return v; };
const stamp = (v: unknown): string | null => { requireDomain(v === null || (typeof v === "string" && Number.isFinite(Date.parse(v)) && /Z$/.test(v)), "INVALID_DATABASE_VALUE", "Invalid real account timestamp"); return v; };
const ref = (v: unknown): OrganizationReference => { const r = bag(v); return { id: uuid(r.id), name: text(r.name), enabled: bool(r.enabled) }; };

export function parseOrganizationWriteCommand(kindInput: OrganizationWriteKind, input: unknown): OrganizationWriteCommand {
  const kind = organizationWriteKind(kindInput); if (!input || typeof input !== "object" || Array.isArray(input)) invalidCmd();
  const action = (input as Record<string, unknown>).action; if (!["CREATE", "EDIT", "DISABLE", "RESTORE"].includes(action as string)) invalidCmd();
  const id = (v: unknown): string => parseUuid(v, "hall", invalidCmd), full = action === "CREATE" || action === "EDIT";
  const row = plainRecord(input, ["action", "requestKey", ...(action === "CREATE" ? [] : ["id", "expectedVersion"]), ...(full ? ["values"] : [])], invalidCmd, true);
  const requestKey = checkedRequestKey(row.requestKey), target = action === "CREATE" ? null : id(row.id), expected = row.expectedVersion;
  if (action !== "CREATE" && (typeof expected !== "number" || !Number.isInteger(expected) || expected < 1 || expected > 2147483647)) invalidCmd();
  if (!full) return { action: action as "DISABLE" | "RESTORE", requestKey, id: target!, expectedVersion: expected as number };
  const vals = plainRecord(row.values, kind === "HALL" ? ["name", "enabled", "defaultCustomerId", "defaultSalesWarehouseId"] : ["name", "enabled", "hallId"], invalidCmd, true);
  if (typeof vals.enabled !== "boolean") invalidCmd();
  const base = { name: checkedNonBlankName(vals.name), enabled: vals.enabled };
  const parsed: HallWriteValues | WarehouseWriteValues = kind === "HALL" ? { ...base, defaultCustomerId: vals.defaultCustomerId === null ? null : id(vals.defaultCustomerId), defaultSalesWarehouseId: vals.defaultSalesWarehouseId === null ? null : id(vals.defaultSalesWarehouseId) } : { ...base, hallId: id(vals.hallId) };
  return action === "CREATE" ? { action, requestKey, values: parsed } : { action: "EDIT", requestKey, id: target!, expectedVersion: expected as number, values: parsed };
}
export const parseOrganizationDetailQuery = (input: unknown): string => parseUuid(plainRecord(input, ["id"], invalid).id, "hall", invalid);
export function parseOrganizationListQuery(input: unknown, kind: OrganizationMaintenanceKind): OrganizationReadListQuery {
  organizationKind(kind); if (!input || typeof input !== "object" || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) invalid();
  const r = input as Record<string, unknown>, filtered = kind === "STAFF" && Object.hasOwn(r, "role"), loginFiltered = kind === "STAFF" && Object.hasOwn(r, "loginStatus"), methodFiltered = kind === "PAYMENT_ACCOUNT" && Object.hasOwn(r, "paymentMethodId");
  const keys = ["search", "status", "hallId", "page", "pageSize", ...(filtered ? ["role"] : []), ...(loginFiltered ? ["loginStatus"] : []), ...(methodFiltered ? ["paymentMethodId"] : [])];
  if (Object.keys(r).length !== keys.length || !keys.every(k => Object.hasOwn(r, k)) || typeof r.search !== "string" || r.search.length > 200 || r.search.includes("\0") || !["normal", "disabled", "all"].includes(r.status as string) || typeof r.page !== "number" || !Number.isSafeInteger(r.page) || r.page < 1 || (r.pageSize !== 20 && r.pageSize !== 50 && r.pageSize !== 100) || !Number.isSafeInteger((r.page - 1) * r.pageSize)) invalid();
  if ((filtered && !["", "ADMIN", "WAREHOUSE", "SALESPERSON"].includes(r.role as string)) || (loginFiltered && !["", "open", "closed"].includes(r.loginStatus as string))) invalid();
  const hallId = r.hallId === null ? null : parseUuid(r.hallId, "hall", invalid), paymentMethodId = methodFiltered && r.paymentMethodId !== null ? parseUuid(r.paymentMethodId, "paymentMethod", invalid) : null;
  if (kind === "PAYMENT_METHOD" && hallId !== null) invalid();
  return { search: r.search, status: r.status as OrganizationListQuery["status"], hallId, page: r.page, pageSize: r.pageSize, ...(filtered ? { role: r.role as StaffRoleFilter } : {}), ...(loginFiltered ? { loginStatus: r.loginStatus as StaffLoginStatusFilter } : {}), ...(methodFiltered ? { paymentMethodId } : {}) };
}
export function validateCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number); if (!y || !m || !d || m > 12 || d > 31) return false;
  return d <= [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
}
export function projectOrganizationRecord(input: unknown, kind: OrganizationMaintenanceKind): OrganizationMaintenanceRecord {
  const r = bag(input); requireDomain(r.kind === kind, "INVALID_DATABASE_VALUE", "Mismatched settings kind");
  const base = { id: uuid(r.id), version: ver(r.version), createdAt: stamp(r.createdAt), updatedAt: stamp(r.updatedAt) };
  if (kind !== "ACCOUNT") requireDomain(base.createdAt === null && base.updatedAt === null, "INVALID_DATABASE_VALUE", "Native settings table has no creation timestamp");
  if (kind === "HALL") { const w = r.defaultSalesWarehouse === null ? null : bag(r.defaultSalesWarehouse); return { ...base, kind, name: text(r.name), enabled: bool(r.enabled), defaultCustomer: r.defaultCustomer === null ? null : ref(r.defaultCustomer), defaultSalesWarehouse: w === null ? null : { ...ref(w), hallId: uuid(w.hallId) } }; }
  if (kind === "WAREHOUSE") return { ...base, kind, name: text(r.name), enabled: bool(r.enabled), hall: ref(r.hall) };
  if (kind === "STAFF") {
    const a = r.account === null ? null : bag(r.account), dep = r.departureDate === undefined ? null : r.departureDate;
    requireDomain((dep === null || validateCalendarDate(dep)) && (r.contact === null || typeof r.contact === "string"), "INVALID_DATABASE_VALUE", "Invalid staff fields");
    return { ...base, kind, name: text(r.name), hall: r.hall === null ? null : ref(r.hall), role: text(r.role), contact: r.contact as string | null, employmentStatus: text(r.employmentStatus), ...(Object.hasOwn(r, "departureDate") ? { departureDate: dep as string | null } : {}), account: a === null ? null : { id: uuid(a.id), loginName: text(a.loginName), loginEnabled: bool(a.loginEnabled), authVersion: ver(a.authVersion), version: ver(a.version) } };
  }
  if (kind === "ACCOUNT") { const s = bag(r.staff); requireDomain(base.createdAt !== null && base.updatedAt !== null, "INVALID_DATABASE_VALUE", "Actual account timestamps required"); return { ...base, kind, loginName: text(r.loginName), loginEnabled: bool(r.loginEnabled), authVersion: ver(r.authVersion), staff: { id: uuid(s.id), name: text(s.name), role: text(s.role), employmentStatus: text(s.employmentStatus), hallId: s.hallId === null ? null : uuid(s.hallId) } }; }
  if (kind === "PAYMENT_METHOD") return { ...base, kind, name: text(r.name), enabled: bool(r.enabled) };
  requireDomain(Array.isArray(r.halls) && r.halls.length <= 5000, "INVALID_DATABASE_VALUE", "Invalid bounded account hall references");
  const halls = r.halls.map(ref); requireDomain(new Set(halls.map(h => h.id)).size === halls.length, "INVALID_DATABASE_VALUE", "Duplicate account/hall relation");
  return { ...base, kind, name: text(r.name), enabled: bool(r.enabled), paymentMethod: ref(r.paymentMethod), halls };
}
export async function authorizeOrganizationMaintenance(evidence: MaintenanceEvidenceSession, actor: ActorContext, kind: OrganizationWriteKind, action: string): Promise<void> { await evidence.assertAllowed(checkedActor(actor), kind, action); }
const orgFacts = (r: OrganizationWriteRecord): MaintenanceJsonObject => ({ id: r.id, name: r.name, enabled: r.enabled, version: r.version, ...(r.kind === "HALL" ? { default_customer_id: r.defaultCustomerId, default_sales_warehouse_id: r.defaultSalesWarehouseId } : { hall_id: r.hallId, created_operation_id: r.createdOperationId }) });

export function createOrganizationMaintenanceService(deps: OrganizationWriteDependencies): OrganizationWriteService {
  if (typeof deps?.unitOfWork?.transaction !== "function" || typeof deps?.now !== "function" || typeof deps?.newId !== "function") throw new TypeError("Hall/warehouse writes require explicit providers");
  return Object.freeze({
    async execute(actorInput, kindInput, input) {
      const actor = checkedActor(actorInput), kind = organizationWriteKind(kindInput), cmd = parseOrganizationWriteCommand(kind, input), hash = requestHash({ actorAccountId: actor.accountId, kind, command: cmd });
      return deps.unitOfWork.transaction(async tx => {
        await tx.lockTopology(); const orig = await tx.evidence.getReceipt(actor.accountId, cmd.requestKey, kind);
        await authorizeOrganizationMaintenance(tx.evidence, actor, kind, cmd.action);
        if (orig) { requireDomain(orig.requestHash === hash && orig.action === cmd.action && orig.result.kind === kind, "IDEMPOTENCY_CONFLICT", "Original hall/warehouse key differs"); await authorizeOrganizationMaintenance(tx.evidence, actor, kind, cmd.action); return orig.result; }
        const id = cmd.action === "CREATE" ? entityId(kind === "HALL" ? "hall" : "warehouse", deps.newId(kind === "HALL" ? "hall" : "warehouse")) : cmd.id, prev = await tx.load(kind, id);
        requireDomain(cmd.action === "CREATE" ? prev === undefined : prev !== undefined, cmd.action === "CREATE" ? "VERSION_CONFLICT" : "ORGANIZATION_NOT_FOUND", "Native hall/warehouse identity unavailable");
        if (cmd.action !== "CREATE") requireDomain(prev!.kind === kind && prev!.version === cmd.expectedVersion, "VERSION_CONFLICT", "Hall/warehouse changed");
        requireDomain(!prev || prev.version < 2147483647, "VERSION_STORAGE_OVERFLOW", "Version exhausted");
        const operationId = entityId("operation", deps.newId("operation")), ts = checkedActionTimestamp(deps.now());
        let next: OrganizationWriteRecord;
        if (cmd.action === "CREATE" || cmd.action === "EDIT") { const base = { id, version: (prev?.version ?? 0) + 1 }; next = kind === "HALL" ? { ...(cmd.values as HallWriteValues), ...base, kind } : { ...(cmd.values as WarehouseWriteValues), ...base, kind, createdOperationId: prev?.kind === "WAREHOUSE" ? prev.createdOperationId : operationId }; }
        else { requireDomain(cmd.action === "DISABLE" ? prev!.enabled : !prev!.enabled, "INVALID_ORGANIZATION_STATE", "State already applied"); next = { ...prev!, enabled: cmd.action === "RESTORE", version: prev!.version + 1 }; }
        const { before, after } = diffMaintenanceFacts(prev ? orgFacts(prev) : null, orgFacts(next));
        requireDomain(prev === undefined || Object.keys(after).some(k => k !== "version"), "NO_ORGANIZATION_CHANGE", "No actual hall/warehouse changes");
        await tx.validateChange(prev, next, actor);
        const completion = { operationId, actorAccountId: actor.accountId, requestKey: cmd.requestKey, requestHash: hash, kind, action: cmd.action, targetId: id, oldVersion: prev?.version ?? null, newVersion: next.version, beforeValues: prev ? before : null, afterValues: after, completedAt: ts };
        requireDomain(typeof tx.evidence.prepare === "function", "MAINTENANCE_PREPARE_NOT_READY", "Original audit preparation is unavailable");
        await tx.evidence.prepare(completion); await tx.put(prev, next);
        const res = await tx.evidence.complete(completion); assertMaintenanceResultMatches(res, { kind, targetId: id, operationId, version: next.version }, "Receipt differs from actual hall/warehouse save"); return res;
      });
    },
    receipt: (actorInput, kindInput, keyInput) => { const kind = organizationWriteKind(kindInput); return deps.unitOfWork.transaction(tx => readAuthorizedMaintenanceReceipt(tx.evidence, checkedActor(actorInput), kind, checkedRequestKey(keyInput), (ev, a, act) => authorizeOrganizationMaintenance(ev, a, kind, act))); },
  } satisfies OrganizationWriteService);
}
export function createOrganizationMaintenanceReadService(uow: OrganizationReadUnitOfWork): OrganizationReadService {
  if (typeof uow?.transaction !== "function") throw new TypeError("Settings reads require an explicit current-identity transaction");
  return Object.freeze<OrganizationReadService>({
    async list(actorInput, kindInput, input) {
      const actor = checkedActor(actorInput), kind = organizationKind(kindInput), query = parseOrganizationListQuery(input, kind);
      return uow.transaction(async tx => {
        await tx.evidence.assertAllowed(actor, kind, "LIST"); const page = await tx.readList(kind, query);
        requireDomain(page.kind === kind && page.page === query.page && page.pageSize === query.pageSize && Number.isSafeInteger(page.total) && page.total >= 0 && Array.isArray(page.items) && page.items.length === Math.min(query.pageSize, Math.max(0, page.total - (query.page - 1) * query.pageSize)), "INVALID_DATABASE_VALUE", "Invalid settings page");
        const items = page.items.map(i => projectOrganizationRecord(i, kind)); requireDomain(new Set(items.map(i => i.id)).size === items.length, "INVALID_DATABASE_VALUE", "Duplicate native settings identity");
        return { kind, page: query.page, pageSize: query.pageSize, total: page.total, items };
      });
    },
    async detail(actorInput, kindInput, input) {
      const actor = checkedActor(actorInput), kind = organizationKind(kindInput), id = parseOrganizationDetailQuery(input);
      return uow.transaction(async tx => { await tx.evidence.assertAllowed(actor, kind, "DETAIL"); const row = await tx.readDetail(kind, id); if (row === null) return null; const item = projectOrganizationRecord(row, kind); requireDomain(item.id === id, "INVALID_DATABASE_VALUE", "Mismatched settings target"); return item; });
    },
  });
}
