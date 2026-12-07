import { DomainError, requireDomain } from "../../domain/src/index.ts";
import { entityId } from "../../domain/src/index.ts";
import { CATALOGUE_SETTINGS_MAX_CATEGORIES } from "./settings-read-services.ts";
import { assertMaintenanceResultMatches, diffMaintenanceFacts } from "./shared-primitives.ts";
import { canonicalValuesEqual, checkedActionTimestamp, checkedActor, checkedRequestKey, parseUuid, plainRecord } from "./shared-primitives.ts";
import { requestHash } from "./shared-primitives.ts";
import type { MaintenanceEvidenceSession, MaintenanceJsonObject, MaintenanceResult } from "./shared-primitives.ts";
import type { ActorContext } from "./sales-service.ts";

export type CatalogueMaintenanceKind = "CATEGORY" | "COLOR" | "FIT";
export type CategoryOrderAction = "REORDER" | "UNDO_REORDER";
export type CatalogueMaintenanceAction = "CREATE" | "EDIT" | "DISABLE" | "RESTORE" | "DELETE" | CategoryOrderAction;
export interface CategoryWriteValues { readonly name: string; readonly parentId: string | null; readonly displayOrder: number }
export interface CatalogueEntryWriteValues { readonly name: string; readonly code: string; readonly enabled: boolean }
export type CatalogueWriteRecord = { readonly id: string; readonly version: number; readonly deletedAt: string | null } & ((CategoryWriteValues & { readonly kind: "CATEGORY" }) | (CatalogueEntryWriteValues & { readonly kind: "COLOR" | "FIT" }));
export interface CategoryOrderExpected { readonly id: string; readonly expectedVersion: number }
export interface CategoryOrderMember { readonly id: string; readonly version: number; readonly displayOrder: number }
export interface CategoryOrderEvidence { readonly parent_id: string | null; readonly moved_id: string; readonly undo_of_operation_id: string | null; readonly rows: readonly { readonly id: string; readonly version: number; readonly display_order: number }[] }
export interface CategoryOrderResult extends MaintenanceResult { readonly kind: "CATEGORY"; readonly order: { readonly parentId: string | null; readonly undoOfOperationId: string | null; readonly members: readonly CategoryOrderMember[] } }
export type CatalogueMaintenanceResult = MaintenanceResult | CategoryOrderResult;
export type CategoryOrderCommand = { readonly requestKey: string; readonly expectedSiblings: readonly CategoryOrderExpected[] } & ({ readonly action: "REORDER"; readonly parentId: string | null; readonly movedId: string; readonly orderedIds: readonly string[] } | { readonly action: "UNDO_REORDER"; readonly originalOperationId: string });
export type CatalogueSingleMaintenanceCommand = { readonly requestKey: string } & ({ readonly action: "CREATE"; readonly values: CategoryWriteValues | CatalogueEntryWriteValues } | { readonly action: "EDIT"; readonly id: string; readonly expectedVersion: number; readonly values: CategoryWriteValues | CatalogueEntryWriteValues } | { readonly action: "DISABLE" | "RESTORE" | "DELETE"; readonly id: string; readonly expectedVersion: number });
export type CatalogueMaintenanceCommand = CatalogueSingleMaintenanceCommand | CategoryOrderCommand;
export type CategoryWriteRecord = Extract<CatalogueWriteRecord, { readonly kind: "CATEGORY" }>;
export interface CategoryOrderOriginal { readonly actorAccountId: string; readonly result: CategoryOrderResult; readonly before: CategoryOrderEvidence; readonly after: CategoryOrderEvidence }
export interface CategoryOrderTransaction { assertReady(): Promise<void>; loadSiblings(parentId: string | null): Promise<readonly CategoryWriteRecord[]>; loadOriginal(operationId: string, actorAccountId: string): Promise<CategoryOrderOriginal | undefined>; put(previous: CategoryWriteRecord, next: CategoryWriteRecord): Promise<void> }
export interface CatalogueMaintenanceTransaction { readonly evidence: MaintenanceEvidenceSession; lockDirectory(): Promise<void>; load(kind: CatalogueMaintenanceKind, id: string): Promise<CatalogueWriteRecord | undefined>; validateChange(previous: CatalogueWriteRecord | undefined, next: CatalogueWriteRecord): Promise<void>; assertUnreferenced(record: CatalogueWriteRecord): Promise<void>; put(previous: CatalogueWriteRecord | undefined, next: CatalogueWriteRecord): Promise<void>; readonly categoryOrder?: CategoryOrderTransaction }
export interface CatalogueMaintenanceUnitOfWork { transaction<T>(work: (tx: CatalogueMaintenanceTransaction) => Promise<T>): Promise<T> }
export interface CatalogueMaintenanceDependencies { readonly unitOfWork: CatalogueMaintenanceUnitOfWork; readonly now: () => string; readonly newId: (kind: "category" | "color" | "fit" | "operation") => string }
export interface CatalogueMaintenanceService { execute(actor: ActorContext, kind: CatalogueMaintenanceKind, input: unknown): Promise<CatalogueMaintenanceResult>; receipt(actor: ActorContext, kind: CatalogueMaintenanceKind, requestKey: string): Promise<{ readonly requestKey: string; readonly action: string; readonly status: "COMMITTED"; readonly completedAt: string; readonly result: CatalogueMaintenanceResult }> }

function invalid(): never { throw new DomainError("INVALID_CATALOGUE_COMMAND", "Invalid category/color/fit command"); }
export const catalogueMaintenanceKind = (v: unknown): CatalogueMaintenanceKind => { if (v !== "CATEGORY" && v !== "COLOR" && v !== "FIT") invalid(); return v; };
const obj = (v: unknown, keys: readonly string[]) => plainRecord(v, keys, invalid, true);
const cid = (v: unknown): string => parseUuid(v, "category", invalid);
const text = (v: unknown, lim: number): string => { if (typeof v !== "string" || !v.trim() || v.includes("\0") || v.length > lim) invalid(); return v; };
const ver = (v: unknown): number => { if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 2147483647) invalid(); return v; };
const ord = (v: unknown): number => { if (typeof v !== "number" || !Number.isInteger(v) || v < -2147483648 || v > 2147483647) invalid(); return v; };
export const isCategoryOrderCommand = (c: CatalogueMaintenanceCommand): c is CategoryOrderCommand => c.action === "REORDER" || c.action === "UNDO_REORDER";
export function checkedCategoryOrderEvidence(v: unknown): CategoryOrderEvidence {
  try {
    const r = obj(v, ["parent_id", "moved_id", "undo_of_operation_id", "rows"]);
    if (!Array.isArray(r.rows) || r.rows.length < 2 || r.rows.length > CATALOGUE_SETTINGS_MAX_CATEGORIES) invalid();
    const rows = r.rows.map(x => { const m = obj(x, ["id", "version", "display_order"]); return { id: cid(m.id), version: ver(m.version), display_order: ord(m.display_order) }; });
    const moved_id = cid(r.moved_id); if (rows.some((m, i) => i > 0 && rows[i - 1]!.id >= m.id) || !rows.some(m => m.id === moved_id)) invalid();
    return { parent_id: r.parent_id === null ? null : cid(r.parent_id), moved_id, undo_of_operation_id: r.undo_of_operation_id === null ? null : cid(r.undo_of_operation_id), rows };
  } catch { throw new DomainError("INVALID_DATABASE_VALUE", "Invalid persisted category order evidence"); }
}
export function checkedCategoryOrderResult(v: unknown): CategoryOrderResult {
  try {
    const r = obj(v, ["operationId", "kind", "targetId", "version", "order"]), o = obj(r.order, ["parentId", "undoOfOperationId", "members"]);
    if (r.kind !== "CATEGORY" || !Array.isArray(o.members) || o.members.length < 2 || o.members.length > CATALOGUE_SETTINGS_MAX_CATEGORIES) invalid();
    const members = o.members.map(x => { const m = obj(x, ["id", "version", "displayOrder"]); return { id: cid(m.id), version: ver(m.version), displayOrder: ord(m.displayOrder) }; });
    const targetId = cid(r.targetId), vNum = ver(r.version);
    if (new Set(members.map(m => m.id)).size !== members.length || members.some((m, i) => i > 0 && (members[i - 1]!.displayOrder > m.displayOrder || (members[i - 1]!.displayOrder === m.displayOrder && members[i - 1]!.id >= m.id))) || !members.some(m => m.id === targetId && m.version === vNum)) invalid();
    return { operationId: cid(r.operationId), kind: "CATEGORY", targetId, version: vNum, order: { parentId: o.parentId === null ? null : cid(o.parentId), undoOfOperationId: o.undoOfOperationId === null ? null : cid(o.undoOfOperationId), members } };
  } catch { throw new DomainError("INVALID_DATABASE_VALUE", "Invalid category order result"); }
}
export function parseCatalogueMaintenanceCommand(kindInput: CatalogueMaintenanceKind, input: unknown): CatalogueMaintenanceCommand {
  const kind = catalogueMaintenanceKind(kindInput); if (!input || typeof input !== "object" || Array.isArray(input)) invalid();
  const action = (input as Record<string, unknown>).action;
  if (action === "REORDER" || action === "UNDO_REORDER") {
    if (kind !== "CATEGORY") invalid();
    const r = obj(input, action === "REORDER" ? ["action", "requestKey", "parentId", "movedId", "expectedSiblings", "orderedIds"] : ["action", "requestKey", "originalOperationId", "expectedSiblings"]);
    const requestKey = checkedRequestKey(r.requestKey);
    if (!Array.isArray(r.expectedSiblings) || r.expectedSiblings.length < 2 || r.expectedSiblings.length > CATALOGUE_SETTINGS_MAX_CATEGORIES) invalid();
    const expectedSiblings = r.expectedSiblings.map(x => { const m = obj(x, ["id", "expectedVersion"]); return { id: cid(m.id), expectedVersion: ver(m.expectedVersion) }; });
    if (new Set(expectedSiblings.map(m => m.id)).size !== expectedSiblings.length) invalid();
    if (action === "UNDO_REORDER") return { action, requestKey, originalOperationId: cid(r.originalOperationId), expectedSiblings };
    if (!Array.isArray(r.orderedIds) || r.orderedIds.length !== expectedSiblings.length) invalid();
    const orderedIds = r.orderedIds.map(cid), movedId = cid(r.movedId), ids = new Set(expectedSiblings.map(m => m.id));
    if (new Set(orderedIds).size !== orderedIds.length || orderedIds.some(k => !ids.has(k)) || !ids.has(movedId)) invalid();
    return { action, requestKey, parentId: r.parentId === null ? null : cid(r.parentId), movedId, expectedSiblings, orderedIds };
  }
  if (!["CREATE", "EDIT", "DELETE", "DISABLE", "RESTORE"].includes(action as string) || (kind === "CATEGORY" && (action === "DISABLE" || action === "RESTORE"))) invalid();
  const full = action === "CREATE" || action === "EDIT", row = obj(input, ["action", "requestKey", ...(action === "CREATE" ? [] : ["id", "expectedVersion"]), ...(full ? ["values"] : [])]), requestKey = checkedRequestKey(row.requestKey);
  const target = action === "CREATE" ? null : cid(row.id), expectedVersion = action === "CREATE" ? null : ver(row.expectedVersion);
  if (!full) return { action: action as "DISABLE" | "RESTORE" | "DELETE", requestKey, id: target!, expectedVersion: expectedVersion! };
  const vals = obj(row.values, kind === "CATEGORY" ? ["name", "parentId", "displayOrder"] : ["name", "code", "enabled"]), name = text(vals.name, 40);
  let parsed: CategoryWriteValues | CatalogueEntryWriteValues;
  if (kind === "CATEGORY") parsed = { name, parentId: vals.parentId === null ? null : cid(vals.parentId), displayOrder: ord(vals.displayOrder) };
  else { const code = text(vals.code, 12); if (typeof vals.enabled !== "boolean" || (kind === "FIT" && !/^[A-Z356789]$/.test(code))) invalid(); parsed = { name, code, enabled: vals.enabled }; }
  return action === "CREATE" ? { action, requestKey, values: parsed } : { action: "EDIT", requestKey, id: target!, expectedVersion: expectedVersion!, values: parsed };
}
export async function authorizeCatalogueMaintenance(evidence: MaintenanceEvidenceSession, actor: ActorContext, kind: CatalogueMaintenanceKind, action: string): Promise<void> { await evidence.assertAllowed(checkedActor(actor), kind, action); }
const facts = (r: CatalogueWriteRecord): MaintenanceJsonObject => ({ id: r.id, name: r.name, version: r.version, deleted_at: r.deletedAt, ...(r.kind === "CATEGORY" ? { parent_id: r.parentId, display_order: r.displayOrder } : { code: r.code, enabled: r.enabled }) });
const byId = (a: { id: string }, b: { id: string }): number => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const byOrder = (a: { id: string; displayOrder: number }, b: { id: string; displayOrder: number }): number => a.displayOrder - b.displayOrder || byId(a, b);
const orderEvidence = (rows: readonly CategoryWriteRecord[], parentId: string | null, movedId: string, undoOf: string | null): CategoryOrderEvidence => ({ parent_id: parentId, moved_id: movedId, undo_of_operation_id: undoOf, rows: [...rows].sort(byId).map(r => ({ id: r.id, version: r.version, display_order: r.displayOrder })) });

export function createCatalogueMaintenanceService(deps: CatalogueMaintenanceDependencies): CatalogueMaintenanceService {
  if (typeof deps?.unitOfWork?.transaction !== "function" || typeof deps?.now !== "function" || typeof deps?.newId !== "function") throw new TypeError("Catalogue maintenance requires explicit transaction/time/identifiers");
  async function executeOrder(tx: CatalogueMaintenanceTransaction, actor: ActorContext, cmd: CategoryOrderCommand, hash: string): Promise<CategoryOrderResult> {
    const order = tx.categoryOrder!, orig = cmd.action === "UNDO_REORDER" ? await order.loadOriginal(cmd.originalOperationId, actor.accountId) : undefined;
    if (cmd.action === "UNDO_REORDER") requireDomain(orig, "CATALOGUE_NOT_FOUND", "Original category reorder is unavailable");
    const parentId = cmd.action === "REORDER" ? cmd.parentId : orig!.after.parent_id, movedId = cmd.action === "REORDER" ? cmd.movedId : orig!.after.moved_id;
    if (orig) {
      const { before, after } = orig, res = checkedCategoryOrderResult(orig.result), next = new Map(after.rows.map(r => [r.id, r]));
      requireDomain(orig.actorAccountId === actor.accountId && cmd.action === "UNDO_REORDER" && res.operationId === cmd.originalOperationId && before.parent_id === after.parent_id && before.moved_id === after.moved_id && before.undo_of_operation_id === null && after.undo_of_operation_id === null && before.rows.length === after.rows.length && before.rows.every(r => { const n = next.get(r.id); return n && n.version === r.version + (n.display_order === r.display_order ? 0 : 1); }) && res.order.parentId === parentId && res.order.undoOfOperationId === null && canonicalValuesEqual([...res.order.members].sort(byId).map(r => ({ id: r.id, version: r.version, display_order: r.displayOrder })), after.rows), "INVALID_DATABASE_VALUE", "Original reorder proof is incoherent");
    }
    const rows = [...await order.loadSiblings(parentId)].sort(byOrder), code = cmd.action === "REORDER" ? "CATEGORY_ORDER_CONFLICT" : "CATEGORY_UNDO_CONFLICT";
    requireDomain(rows.length === cmd.expectedSiblings.length && rows.every((r, i) => r.kind === "CATEGORY" && r.parentId === parentId && r.deletedAt === null && r.id === cmd.expectedSiblings[i]!.id && r.version === cmd.expectedSiblings[i]!.expectedVersion), code, "Complete category siblings or versions changed");
    const curIds = rows.map(r => r.id); let targetOrders: Map<string, number>;
    if (cmd.action === "REORDER") {
      requireDomain(curIds.includes(movedId) && canonicalValuesEqual(curIds.filter(id => id !== movedId), cmd.orderedIds.filter(id => id !== movedId)), code, "Only the selected sibling may move");
      requireDomain(!canonicalValuesEqual(curIds, cmd.orderedIds), "NO_CATALOGUE_CHANGE", "Category order is unchanged");
      targetOrders = new Map(cmd.orderedIds.map((id, i) => [id, i]));
    } else {
      requireDomain(canonicalValuesEqual(orderEvidence(rows, parentId, movedId, null).rows, orig!.after.rows), code, "Category poststate changed after the original reorder");
      targetOrders = new Map(orig!.before.rows.map(r => [r.id, r.display_order]));
    }
    const next = rows.map(r => { const d = targetOrders.get(r.id); requireDomain(d !== undefined, code, "Missing category order target"); if (d === r.displayOrder) return r; requireDomain(r.version < 2147483647, "VERSION_STORAGE_OVERFLOW", "Category version exhausted"); return { ...r, displayOrder: d, version: r.version + 1 }; });
    const changed = next.filter((r, i) => r.version !== rows[i]!.version).sort(byId); requireDomain(changed.length > 0, "NO_CATALOGUE_CHANGE", "No category order change");
    const anchor = orig ? next.find(r => r.id === orig.result.targetId) : changed[0]; requireDomain(anchor && changed.some(r => r.id === anchor.id), "INVALID_DATABASE_VALUE", "Actual changed category anchor required");
    const old = rows.find(r => r.id === anchor.id)!, undoOf = cmd.action === "UNDO_REORDER" ? cmd.originalOperationId : null;
    const timestamp = checkedActionTimestamp(deps.now()), operationId = entityId("operation", deps.newId("operation"));
    const completion = { operationId, actorAccountId: actor.accountId, requestKey: cmd.requestKey, requestHash: hash, kind: "CATEGORY" as const, action: cmd.action, targetId: anchor.id, oldVersion: old.version, newVersion: anchor.version, beforeValues: { version: old.version, display_order: old.displayOrder, category_order: orderEvidence(rows, parentId, movedId, undoOf) as unknown as MaintenanceJsonObject }, afterValues: { version: anchor.version, display_order: anchor.displayOrder, category_order: orderEvidence(next, parentId, movedId, undoOf) as unknown as MaintenanceJsonObject }, completedAt: timestamp };
    await tx.evidence.prepare!(completion); for (const r of changed) await order.put(rows.find(o => o.id === r.id)!, r);
    const res = checkedCategoryOrderResult(await tx.evidence.complete(completion));
    requireDomain(canonicalValuesEqual(res, { operationId, kind: "CATEGORY", targetId: anchor.id, version: anchor.version, order: { parentId, undoOfOperationId: undoOf, members: [...next].sort(byOrder).map(r => ({ id: r.id, version: r.version, displayOrder: r.displayOrder })) } }), "INVALID_DATABASE_VALUE", "Category receipt differs from the actual complete sibling save");
    return res;
  }
  return Object.freeze({
    async execute(actorInput, kindInput, input) {
      const actor = checkedActor(actorInput), kind = catalogueMaintenanceKind(kindInput), cmd = parseCatalogueMaintenanceCommand(kind, input), hash = requestHash({ actorAccountId: actor.accountId, kind, command: cmd });
      return deps.unitOfWork.transaction(async tx => {
        await tx.lockDirectory();
        if (isCategoryOrderCommand(cmd)) { requireDomain(tx.categoryOrder && typeof tx.evidence.prepare === "function", "CATALOGUE_ORDER_NOT_READY", "Verified category order transaction is unavailable"); await tx.categoryOrder.assertReady(); }
        await authorizeCatalogueMaintenance(tx.evidence, actor, kind, cmd.action);
        const receipt = await tx.evidence.getReceipt(actor.accountId, cmd.requestKey, kind);
        if (receipt) { requireDomain(receipt.requestHash === hash && receipt.action === cmd.action && receipt.result.kind === kind, "IDEMPOTENCY_CONFLICT", "Original catalogue key differs"); await authorizeCatalogueMaintenance(tx.evidence, actor, kind, cmd.action); return isCategoryOrderCommand(cmd) ? checkedCategoryOrderResult(receipt.result) : receipt.result; }
        if (isCategoryOrderCommand(cmd)) return executeOrder(tx, actor, cmd, hash);
        const entityKind = kind === "CATEGORY" ? "category" : kind === "COLOR" ? "color" : "fit", id = cmd.action === "CREATE" ? entityId(entityKind, deps.newId(entityKind)) : cmd.id, prev = await tx.load(kind, id);
        requireDomain(cmd.action === "CREATE" ? prev === undefined : prev !== undefined, cmd.action === "CREATE" ? "VERSION_CONFLICT" : "CATALOGUE_NOT_FOUND", "Native catalogue identity unavailable");
        if (cmd.action !== "CREATE") requireDomain(prev!.kind === kind && prev!.version === cmd.expectedVersion, "VERSION_CONFLICT", "Catalogue entry changed");
        if (kind === "FIT" && (cmd.action === "CREATE" || cmd.action === "EDIT")) { const c = (cmd.values as CatalogueEntryWriteValues).code; requireDomain(/^[356789]$/.test(c) || (cmd.action === "EDIT" && prev?.kind === "FIT" && prev.code === c && /^[A-Z]$/.test(c)), "INVALID_CATALOGUE_COMMAND", "New FIT business code must be one of 3, 5, 6, 7, 8 or 9; existing legacy codes may remain unchanged"); }
        requireDomain(!prev || prev.deletedAt === null, "CATALOGUE_DELETED", "Deleted identity cannot be restored or modified"); requireDomain(!prev || prev.version < 2147483647, "VERSION_STORAGE_OVERFLOW", "Version exhausted");
        const timestamp = checkedActionTimestamp(deps.now()), operationId = entityId("operation", deps.newId("operation")); let next: CatalogueWriteRecord;
        if (cmd.action === "CREATE" || cmd.action === "EDIT") next = kind === "CATEGORY" ? { ...(cmd.values as CategoryWriteValues), id, version: (prev?.version ?? 0) + 1, deletedAt: null, kind } : { ...(cmd.values as CatalogueEntryWriteValues), id, version: (prev?.version ?? 0) + 1, deletedAt: null, kind };
        else if (cmd.action === "DELETE") { await tx.assertUnreferenced(prev!); next = { ...prev!, version: prev!.version + 1, deletedAt: timestamp }; }
        else { requireDomain(prev!.kind !== "CATEGORY", "INVALID_CATALOGUE_COMMAND", "Categories have no enabled state"); requireDomain(cmd.action === "DISABLE" ? prev!.enabled : !prev!.enabled, "INVALID_CATALOGUE_STATE", "State already applied"); next = { ...prev!, version: prev!.version + 1, enabled: cmd.action === "RESTORE" }; }
        const { before, after } = diffMaintenanceFacts(prev ? facts(prev) : null, facts(next));
        requireDomain(prev === undefined || Object.keys(after).some(k => k !== "version"), "NO_CATALOGUE_CHANGE", "No catalogue change supplied");
        await tx.validateChange(prev, next); await tx.put(prev, next);
        const res = await tx.evidence.complete({ operationId, actorAccountId: actor.accountId, requestKey: cmd.requestKey, requestHash: hash, kind, action: cmd.action, targetId: id, oldVersion: prev?.version ?? null, newVersion: next.version, beforeValues: prev ? before : null, afterValues: after, completedAt: timestamp });
        assertMaintenanceResultMatches(res, { kind, targetId: id, operationId, version: next.version }, "Receipt differs from actual catalogue save"); return res;
      });
    },
    async receipt(actorInput, kindInput, keyInput) {
      const actor = checkedActor(actorInput), kind = catalogueMaintenanceKind(kindInput), key = checkedRequestKey(keyInput);
      return deps.unitOfWork.transaction(async tx => {
        await tx.lockDirectory(); await authorizeCatalogueMaintenance(tx.evidence, actor, kind, "RECEIPT");
        const orig = await tx.evidence.getReceipt(actor.accountId, key, kind); requireDomain(orig && orig.result.kind === kind, "RECEIPT_NOT_FOUND", "Original catalogue receipt unavailable");
        await authorizeCatalogueMaintenance(tx.evidence, actor, kind, orig.action);
        const isOrder = orig.action === "REORDER" || orig.action === "UNDO_REORDER";
        if (isOrder) { requireDomain(kind === "CATEGORY" && tx.categoryOrder, "CATALOGUE_ORDER_NOT_READY", "Verified category order receipt is unavailable"); await tx.categoryOrder.assertReady(); }
        return { requestKey: key, action: orig.action, status: "COMMITTED" as const, completedAt: orig.completedAt, result: isOrder ? checkedCategoryOrderResult(orig.result) : orig.result };
      });
    },
  } satisfies CatalogueMaintenanceService);
}
