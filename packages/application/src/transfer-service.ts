import { DOCUMENT_PREPARE_MAX_LINES, DOCUMENT_PREPARE_MAX_NOTE_LENGTH, DOCUMENT_PREPARE_MAX_REQUEST_BYTES, documentJsonByteLength, documentPreparedDraftFitsSaveBudget, sourceConfirmedCreateDocumentNumber, parseDocumentSkuSelection, requestHash, canonicalValuesEqual, type DocumentSkuSelection, type RuntimeDocumentNumberTransaction, type DocumentSpecificationResolution } from './shared-primitives.ts';
import { requireDomain, businessDate, entityId, quantity, planTransferEffects, nextVersion, version, type EntityId, type SkuSnapshot, type DocumentStatus, type TransferHeaderRow, type TransferLineRow, type InventoryBalanceRow, type InventoryLedgerRow, type EntityKind, type Version } from '../../domain/src/index.ts';
import { applyInventoryEntry, assertPostingCoverage, type InventoryPostingTransaction, type ActorContext } from './sales-service.ts';
import { planDocumentInventoryTransition, type DocumentInventoryPriorEvidence } from '../../domain/src/document-inventory-effects.ts';

function responsibleKeys(value: unknown): string[] {
  return value !== null && typeof value === 'object' && Object.hasOwn(value, 'responsibleStaffId') ? ['responsibleStaffId'] : [];
}
function responsibleIntent(row: { readonly responsibleStaffId?: unknown }): { readonly responsibleStaffId?: EntityId<'staff'> | null } {
  return Object.hasOwn(row, 'responsibleStaffId') ? { responsibleStaffId: row.responsibleStaffId === null ? null : entityId('staff', row.responsibleStaffId as string) } : {};
}
export interface NativeTransferSaveProposal {
  readonly transferId: string | null; readonly responsibleStaffId?: string | null;
  readonly businessDate: string; readonly note: string | null;
  readonly fromWarehouseId: string; readonly toWarehouseId: string;
  readonly lines: readonly (DocumentSkuSelection & { readonly existingLineId: string | null; readonly quantity: string })[];
}
function proposalObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  requireDomain(value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k)), 'INVALID_HTTP_INPUT', 'Exact own proposal required');
  return value as Record<string, unknown>;
}
export function parseNativeTransferSaveProposal(input: unknown): NativeTransferSaveProposal {
  const p = proposalObject(input, ['transferId', 'businessDate', 'note', 'fromWarehouseId', 'toWarehouseId', 'lines', ...responsibleKeys(input)]);
  requireDomain(p.transferId === null || typeof p.transferId === 'string', 'INVALID_HTTP_INPUT', 'Actual target or explicit new target required');
  requireDomain(p.note === null || typeof p.note === 'string' && p.note.length <= DOCUMENT_PREPARE_MAX_NOTE_LENGTH, 'INVALID_HTTP_INPUT', 'Bounded note required');
  requireDomain(Array.isArray(p.lines) && p.lines.length > 0 && p.lines.length <= DOCUMENT_PREPARE_MAX_LINES, 'INVALID_LINES', 'Bounded current lines required');
  const lines = p.lines.map(value => {
    requireDomain(value !== null && typeof value === 'object', 'INVALID_HTTP_INPUT', 'Actual line required');
    const which = Object.hasOwn(value, 'skuId') ? 'skuId' : 'spec';
    const line = proposalObject(value, ['existingLineId', which, 'quantity']);
    requireDomain(typeof line.quantity === 'string' && quantity(line.quantity) > 0n, 'INVALID_TRANSFER_LINE', 'Positive actual quantity required');
    return { ...parseDocumentSkuSelection({ [which]: line[which] }), existingLineId: line.existingLineId === null ? null : entityId('transferLine', line.existingLineId as string), quantity: line.quantity };
  });
  const result = {
    transferId: p.transferId === null ? null : entityId('transfer', p.transferId as string), businessDate: businessDate(p.businessDate as string),
    note: p.note as string | null, fromWarehouseId: entityId('warehouse', p.fromWarehouseId as string), toWarehouseId: entityId('warehouse', p.toWarehouseId as string), lines, ...responsibleIntent(p),
  };
  requireDomain(result.transferId !== null || lines.every(l => l.existingLineId === null), 'INVALID_HTTP_INPUT', 'New target cannot adopt old rows');
  requireDomain(documentJsonByteLength(result) <= DOCUMENT_PREPARE_MAX_REQUEST_BYTES, 'TRANSFER_PAYLOAD_TOO_LARGE', 'Bounded proposal required');
  return result;
}
const snapshotFields = ['productCode', 'productName', 'colorName', 'fitName', 'sizeName', 'barcode'] as const;
const sameSnapshot = (a: SkuSnapshot, b: SkuSnapshot): boolean => snapshotFields.every(key => a[key] === b[key]);
export function createNativeManualTransferReferences(): TransferReferences {
  const source = createSourceConfirmedTransferReferences();
  return { async assertValid(tx, actor, action, previous, proposed) {
    await source.assertValid(tx, actor, action, previous, proposed);
    if (action !== 'SAVE') return;
    const retained = new Map((previous?.lines ?? []).map(line => [line.id, line]));
    const changed = proposed.lines.filter(line => line.isCurrent && !(retained.get(line.id)?.skuId === line.skuId && sameSnapshot(retained.get(line.id)!.snapshot, line.snapshot)));
    if (!changed.length) return;
    requireDomain(tx.getCurrentTransferSnapshots, 'NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE', 'Trusted transaction snapshots required');
    const snapshots = await tx.getCurrentTransferSnapshots(changed.map(line => line.skuId));
    for (const line of changed) {
      const snapshot = snapshots.get(line.skuId);
      requireDomain(snapshot && sameSnapshot(snapshot, line.snapshot), 'TRANSFER_SNAPSHOT_MISMATCH', 'Prepared snapshot is stale or altered');
    }
  },
  async assertLockedBalances(tx, action, proposed) { await source.assertLockedBalances?.(tx, action, proposed); } };
}
const manualTransferReferences = createNativeManualTransferReferences();
const baseTransferReferences = createSourceConfirmedTransferReferences();
export const ordinaryTransferReferences: TransferReferences = {
  async assertValid(tx, actor, action, previous, proposed) {
    if (action !== 'SAVE') await baseTransferReferences.assertValid(tx, actor, action, previous, proposed);
    await manualTransferReferences.assertValid(tx, actor, action, previous, proposed);
  },
  async assertLockedBalances(tx, action, proposed) { await baseTransferReferences.assertLockedBalances?.(tx, action, proposed); },
};
export async function prepareNativeTransferOnTransaction(dependencies: TransferDependencies, tx: TransferTransaction, actor: TransferActor,
  proposal: NativeTransferSaveProposal, documentId: string, stored: StoredTransfer | undefined, skuIds: readonly string[]): Promise<TransferDraft> {
  const previous = stored?.document;
  requireDomain(!previous || previous.header.status === 'DRAFT', 'INVALID_STATE', 'Only actual draft edits permitted');
  requireDomain(skuIds.length === proposal.lines.length, 'INVALID_LINES', 'Resolved selection must retain all actual lines');
  const id = entityId('transfer', documentId);
  const header: TransferDraft['header'] = {
    id, number: previous?.header.number ?? sourceConfirmedCreateDocumentNumber('TRANSFER', id),
    businessDate: businessDate(proposal.businessDate), fromWarehouseId: entityId('warehouse', proposal.fromWarehouseId),
    toWarehouseId: entityId('warehouse', proposal.toWarehouseId), note: proposal.note, ...responsibleIntent(proposal),
  };
  const used = new Set<string>([id, ...(previous?.lines.map(l => l.id) ?? [])]), pointers = new Set<string>(), fresh = new Set<string>();
  const lines = proposal.lines.map((row, i) => {
    const old = row.existingLineId === null ? undefined : previous?.lines.find(l => l.id === row.existingLineId);
    requireDomain(row.existingLineId === null || old?.transferId === id && old.isCurrent && !pointers.has(row.existingLineId), 'INVALID_HTTP_INPUT', 'Unique current owned line pointer required');
    if (row.existingLineId !== null) pointers.add(row.existingLineId);
    const skuId = entityId('sku', skuIds[i]!), retain = old?.skuId === skuId;
    const lid = retain ? old.id : entityId('transferLine', dependencies.newId('transferLine'));
    if (!retain) { requireDomain(!used.has(lid), previous ? 'INVALID_ID' : 'INVALID_LINE', 'Distinct server line identity required'); used.add(lid); fresh.add(lid); }
    return { id: lid, transferId: header.id, lineNo: i + 1, skuId, quantity: quantity(row.quantity), isCurrent: true as const, snapshot: retain ? { ...old.snapshot } : { productCode: '', productName: '', colorName: '', fitName: '', sizeName: '', barcode: null } };
  });
  requireDomain(tx.getCurrentTransferSnapshots, 'NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE', 'Original current native snapshots required');
  const freshLines = lines.filter(l => fresh.has(l.id));
  const snapshots = freshLines.length ? await tx.getCurrentTransferSnapshots(freshLines.map(l => l.skuId)) : new Map();
  const draft: TransferDraft = { header, lines: lines.map(l => {
    if (!fresh.has(l.id)) return l;
    const snapshot = snapshots.get(l.skuId); requireDomain(snapshot, 'NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE', 'Actual selected snapshot required');
    return { ...l, snapshot: { ...snapshot } };
  }) };
  await dependencies.references.assertValid(tx, actor, 'SAVE', previous, draft);
  const result = !previous && tx.reserveRuntimeDocumentNumber
    ? { ...draft, header: { ...header, number: await tx.reserveRuntimeDocumentNumber({ kind: 'TRANSFER', documentId: header.id, actorAccountId: actor.accountId }) } }
    : draft;
  requireDomain(documentPreparedDraftFitsSaveBudget(result), 'TRANSFER_PAYLOAD_TOO_LARGE', 'Prepared SAVE exceeds original budget');
  return result;
}
export type TransferAction = "SAVE" | "APPROVE" | "UNAPPROVE" | "VOID";
export type TransferRole = "ADMIN" | "WAREHOUSE" | "SALESPERSON";
export interface TransferActor extends ActorContext { readonly role: TransferRole }
export interface RuntimeTransferHeader extends TransferHeaderRow { readonly responsibleStaffId: EntityId<"staff"> | null; readonly note: string | null; readonly createdByAccountId: EntityId<"account"> | null; readonly createdByStaffId?: EntityId<"staff"> | null; readonly approvedByStaffId?: EntityId<"staff"> | null; readonly createdHallId: EntityId<"hall"> | null; readonly createdRole: TransferRole | null; readonly createdAt: string | null; readonly updatedAt: string | null; readonly approvedByAccountId: EntityId<"account"> | null; readonly approvedAt: string | null }
export interface TransferDocument { readonly header: RuntimeTransferHeader; readonly lines: readonly TransferLineRow[] }
export type TransferDraftHeader = Pick<RuntimeTransferHeader, "id" | "number" | "businessDate" | "fromWarehouseId" | "toWarehouseId" | "note"> & { readonly responsibleStaffId?: EntityId<"staff"> | null };
export interface TransferDraft { readonly header: TransferDraftHeader; readonly lines: readonly TransferLineRow[] }
export type LegacyTransferCommand = { readonly actor: TransferActor; readonly requestKey: string } & ({ readonly action: "SAVE"; readonly expectedVersion: Version | null; readonly draft: TransferDraft } | { readonly action: "APPROVE" | "UNAPPROVE" | "VOID"; readonly transferId: EntityId<"transfer">; readonly expectedVersion: Version });
export type TransferCommand = LegacyTransferCommand | { readonly actor: TransferActor; readonly requestKey: string; readonly action: "SAVE"; readonly expectedVersion: Version | null; readonly proposal: NativeTransferSaveProposal };
export interface TransferResult { readonly operationId: EntityId<"operation">; readonly transferId: EntityId<"transfer">; readonly version: Version; readonly status: DocumentStatus; readonly ledgerEntryIds: readonly EntityId<"ledger">[] }
export interface TransferReceiptRow { readonly id: EntityId<"operation">; readonly actorAccountId: EntityId<"account">; readonly requestKey: string; readonly requestHash: string; readonly action: TransferAction; readonly targetTransferId: EntityId<"transfer">; readonly status: "COMMITTED"; readonly result: TransferResult; readonly completedAt: string }
export interface TransferAuditValues { readonly header: Pick<RuntimeTransferHeader, "number" | "businessDate" | "fromWarehouseId" | "toWarehouseId" | "status" | "version" | "note" | "responsibleStaffId"> & Partial<Pick<RuntimeTransferHeader, "createdByStaffId" | "approvedByStaffId">>; readonly lines: readonly Omit<TransferLineRow, "transferId">[] }
export interface TransferAuditRow { readonly id: EntityId<"audit">; readonly operationId: EntityId<"operation">; readonly actorAccountId: EntityId<"account">; readonly transferId: EntityId<"transfer">; readonly action: TransferAction; readonly occurredAt: string; readonly before: TransferAuditValues | null; readonly after: TransferAuditValues }
export interface StoredTransfer { readonly document: TransferDocument; readonly stockBasis: "RUNTIME_LEDGER" | "CUTOFF_HISTORY" }
export interface TransferWarehouseFact { readonly id: EntityId<"warehouse">; readonly hallId: EntityId<"hall">; readonly enabled: boolean; readonly hallEnabled: boolean; readonly hasNonzeroInventory: boolean }
export interface TransferSkuFact { readonly id: EntityId<"sku">; readonly enabled: boolean }
export interface TransferCurrentIdentity { readonly accountId: EntityId<"account">; readonly staffId: EntityId<"staff">; readonly loginEnabled: boolean; readonly role: string; readonly employmentStatus: string; readonly hallId: EntityId<"hall"> | null; readonly hallEnabled: boolean | null }
export interface TransferTransaction extends InventoryPostingTransaction, RuntimeDocumentNumberTransaction {
  resolveDocumentSkus?(input: DocumentSpecificationResolution): Promise<readonly EntityId<"sku">[]>;
  getCurrentTransferIdentity?(accountId: EntityId<"account">): Promise<TransferCurrentIdentity | undefined>;
  getCurrentTransferSnapshots?(skuIds: readonly EntityId<"sku">[]): Promise<ReadonlyMap<EntityId<"sku">, import('../../domain/src/index.ts').SkuSnapshot>>;
  getTransfer(id: EntityId<"transfer">): Promise<StoredTransfer | undefined>; putRuntimeTransfer(document: TransferDocument): Promise<void>;
  getReceipt(actorId: EntityId<"account">, requestKey: string): Promise<TransferReceiptRow | undefined>; insertReceipt(row: TransferReceiptRow): Promise<void>;
  getWarehouseFact(id: EntityId<"warehouse">): Promise<TransferWarehouseFact | undefined>;
  getWarehouseSkuQuantities?(warehouseId: EntityId<"warehouse">, skuIds: readonly EntityId<"sku">[]): Promise<ReadonlyMap<EntityId<"sku">, bigint>>;
  getSkuFact(id: EntityId<"sku">): Promise<TransferSkuFact | undefined>;
  lockBalances(keys: readonly { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku"> }[]): Promise<void>;
  getBalance(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<InventoryBalanceRow | undefined>; putBalance(row: InventoryBalanceRow): Promise<void>;
  listTransferLedger(id: EntityId<"transfer">): Promise<readonly InventoryLedgerRow[]>; appendLedger(row: InventoryLedgerRow): Promise<void>; appendAudit(row: TransferAuditRow): Promise<void>;
}
export interface TransferUnitOfWork { transaction<T>(work: (tx: TransferTransaction) => Promise<T>): Promise<T> }
export interface TransferAuthorization { assertAllowed(actor: TransferActor, action: TransferAction, document: TransferDocument | TransferDraft, previous?: TransferDocument, tx?: TransferTransaction, mode?: "COMMAND" | "RECEIPT"): Promise<void> }
export interface TransferReferences { assertValid(tx: TransferTransaction, actor: TransferActor, action: TransferAction, previous: TransferDocument | undefined, proposed: TransferDocument | TransferDraft): Promise<void>; assertLockedBalances?(tx: TransferTransaction, action: TransferAction, proposed: TransferDocument): Promise<void> }
export interface TransferDependencies { readonly unitOfWork: TransferUnitOfWork; readonly authorization: TransferAuthorization; readonly references: TransferReferences; readonly now: () => string; readonly newId: <K extends EntityKind>(kind: K) => EntityId<K> }
const validId = (kind: "account" | "staff" | "hall", v: unknown): boolean => { try { return typeof v === "string" && entityId(kind, v) === v; } catch { return false; } };
export const createSourceConfirmedTransferAuthorization = (): TransferAuthorization => ({
  async assertAllowed(actor, action, doc, previous, tx, mode = "COMMAND") {
    requireDomain(tx, "TRANSFER_POLICY_CONTEXT_REQUIRED", "Transfer authorization requires transaction-local trusted warehouse facts");
    requireDomain(typeof tx.getCurrentTransferIdentity === "function", "FORBIDDEN", "Transfer action requires current transaction identity");
    const id = await tx.getCurrentTransferIdentity(actor.accountId);
    requireDomain(id && validId("account", actor.accountId) && id.accountId === actor.accountId && validId("staff", id.staffId) && id.loginEnabled === true && id.employmentStatus === "在职" && ["ADMIN", "WAREHOUSE", "SALESPERSON"].includes(id.role) && id.role === actor.role && id.hallId === actor.hallId && (id.hallId === null ? id.hallEnabled === null : validId("hall", id.hallId) && id.hallEnabled === true), "FORBIDDEN", "Current account is not authorized for transfer actions");
    const warehouses = [await tx.getWarehouseFact(doc.header.fromWarehouseId), await tx.getWarehouseFact(doc.header.toWarehouseId)];
    requireDomain(warehouses.every((r): r is TransferWarehouseFact => r !== undefined), "WAREHOUSE_UNAVAILABLE", "Both warehouses must exist");
    if (id.role !== "SALESPERSON") return;
    requireDomain(mode === "RECEIPT" || action !== "UNAPPROVE", "FORBIDDEN", "Salespeople cannot unapprove transfers");
    requireDomain(id.hallId !== null, "FORBIDDEN", "Salesperson requires an authoritative hall");
    const creator = previous?.header ?? ("createdRole" in doc.header ? (doc as TransferDocument).header : undefined);
    const touchesHall = warehouses.some(r => r?.hallId === id.hallId);
    if (mode === "RECEIPT") {
      const createdHere = creator ? creator.createdRole === "SALESPERSON" && creator.createdHallId === id.hallId && creator.createdByAccountId === actor.accountId : false;
      requireDomain(createdHere || touchesHall, "FORBIDDEN", "Transfer is outside current hall visibility");
      return;
    }
    requireDomain(touchesHall, "FORBIDDEN", "Transfer must involve salesperson's current hall");
    if (creator) requireDomain(creator.createdRole === "SALESPERSON" && creator.createdHallId === id.hallId && creator.createdByAccountId === actor.accountId, "FORBIDDEN", "Salespeople can only operate on their own hall transfers");
  },
});
export function createSourceConfirmedTransferReferences(): TransferReferences { return {
  async assertValid(tx, _actor, action, previous, proposed) {
    const h = proposed.header; requireDomain(h.fromWarehouseId !== h.toWarehouseId, "SAME_WAREHOUSE", "Transfer warehouses must differ");
    const fromFact = await tx.getWarehouseFact(h.fromWarehouseId), toFact = await tx.getWarehouseFact(h.toWarehouseId);
    requireDomain(fromFact && toFact, "WAREHOUSE_UNAVAILABLE", "Warehouse does not exist");
    if (action === "SAVE" || action === "APPROVE") {
      const fromActive = fromFact.enabled && fromFact.hallEnabled, toActive = toFact.enabled && toFact.hallEnabled;
      requireDomain(toActive, "WAREHOUSE_UNAVAILABLE", "Target warehouse and hall must be enabled");
      if (!fromActive) {
        requireDomain(fromFact.hasNonzeroInventory, "WAREHOUSE_UNAVAILABLE", "Disabled warehouses may only transfer out existing nonzero inventory");
        if (typeof tx.getWarehouseSkuQuantities === "function") {
          const reqBySku = new Map<EntityId<"sku">, bigint>();
          for (const l of proposed.lines.filter(x => x.isCurrent)) reqBySku.set(l.skuId, (reqBySku.get(l.skuId) ?? 0n) + l.quantity);
          const balances = await tx.getWarehouseSkuQuantities(h.fromWarehouseId, [...reqBySku.keys()]);
          for (const [skuId, req] of reqBySku) { const avail = balances.get(skuId) ?? 0n; requireDomain(avail > 0n && req <= avail, "WAREHOUSE_UNAVAILABLE", "停用仓库仅允许调出当前正库存规格，且调出数量不能超过现有库存"); }
        }
      }
    }
    const remaining = new Map<string, bigint>();
    if ((action === "SAVE" || action === "APPROVE") && previous && previous.header.fromWarehouseId === h.fromWarehouseId && previous.header.toWarehouseId === h.toWarehouseId)
      for (const l of previous.lines.filter(x => x.isCurrent)) remaining.set(l.skuId, (remaining.get(l.skuId) ?? 0n) + l.quantity);
    for (const l of proposed.lines.filter(x => x.isCurrent)) {
      const sku = await tx.getSkuFact(l.skuId); requireDomain(sku, "SKU_UNAVAILABLE", "Formal SKU is missing");
      if (sku.enabled || (action !== "SAVE" && action !== "APPROVE")) continue;
      const allow = remaining.get(l.skuId) ?? 0n;
      requireDomain((action === "SAVE" || action === "APPROVE") && l.quantity > 0n && l.quantity <= allow, "SKU_UNAVAILABLE", "Disabled SKU cannot introduce or increase usage or move endpoints");
      remaining.set(l.skuId, allow - l.quantity);
    }
  },
  async assertLockedBalances(tx, action, proposed) {
    if (action !== "APPROVE") return;
    const fromFact = await tx.getWarehouseFact(proposed.header.fromWarehouseId); requireDomain(fromFact, "WAREHOUSE_UNAVAILABLE", "Warehouse does not exist");
    if (fromFact.enabled && fromFact.hallEnabled) return;
    const reqBySku = new Map<EntityId<"sku">, bigint>();
    for (const l of proposed.lines.filter(x => x.isCurrent)) reqBySku.set(l.skuId, (reqBySku.get(l.skuId) ?? 0n) + l.quantity);
    for (const [skuId, req] of reqBySku) { const locked = await tx.getBalance(proposed.header.fromWarehouseId, skuId); const avail = locked?.quantity ?? 0n; requireDomain(avail > 0n && req <= avail, "WAREHOUSE_UNAVAILABLE", "停用仓库仅允许调出当前正库存规格，且调出数量不能超过现有库存"); }
  },
}; }
function auditValues(doc: TransferDocument, changedLineIds: ReadonlySet<string>): TransferAuditValues {
  const { number, businessDate: bd, fromWarehouseId, toWarehouseId, status, version: v, note, responsibleStaffId, createdByStaffId, approvedByStaffId } = doc.header;
  return { header: { number, businessDate: bd, fromWarehouseId, toWarehouseId, status, version: v, note, responsibleStaffId, ...(createdByStaffId === undefined ? {} : { createdByStaffId }), ...(approvedByStaffId === undefined ? {} : { approvedByStaffId }) }, lines: doc.lines.filter(l => changedLineIds.has(l.id)).map(({ transferId: _, ...l }) => l) };
}
function validateDraft(draft: TransferDraft, prev?: TransferDocument): void {
  requireDomain(draft.header.number.length > 0, "INVALID_NUMBER", "Document number cannot be empty");
  requireDomain(draft.lines.length > 0 && draft.lines.every(l => l.isCurrent), "INVALID_LINES", "Transfer saves contain actual current lines only");
  const snapFields = ["productCode", "productName", "colorName", "fitName", "sizeName", "barcode"] as const;
  const prior = new Map(prev?.lines.filter(l => l.isCurrent).map(l => [l.id, l]) ?? []);
  for (const line of draft.lines) {
    const ret = prior.get(line.id);
    requireDomain(snapFields.filter(f => f !== "barcode").every(f => typeof line.snapshot[f] === "string") || (ret !== undefined && ret.skuId === line.skuId && snapFields.every(f => ret.snapshot[f] === line.snapshot[f])), "UNKNOWN_SNAPSHOT_FACTS", "Unknown original labels may be preserved exactly, never invented on new or replaced transfer lines");
  }
  planTransferEffects({ ...draft.header, status: "DRAFT", version: version(1) }, draft.lines);
}
export interface TransferReceiptView { readonly requestKey: string; readonly action: TransferReceiptRow["action"]; readonly status: TransferReceiptRow["status"]; readonly completedAt: string; readonly result: TransferResult }
export function createTransferService(dependencies: TransferDependencies): { execute(command: TransferCommand): Promise<TransferResult>; receipt(actor: TransferActor, requestKey: string): Promise<TransferReceiptView> } {
  const { unitOfWork, authorization, references, now, newId } = dependencies;
  if (typeof unitOfWork?.transaction !== "function" || typeof authorization?.assertAllowed !== "function" || typeof references?.assertValid !== "function" || typeof now !== "function" || typeof newId !== "function") throw new TypeError("Transfer requires explicit trusted policy, references and storage");
  return {
    async execute(input) {
      const submitted = structuredClone(input);
      if (submitted.action === "SAVE" && "proposal" in submitted) { const p = parseNativeTransferSaveProposal(submitted.proposal); requireDomain((p.transferId === null) === (submitted.expectedVersion === null), "INVALID_VERSION", "Target and expected version must agree"); }
      requireDomain(submitted.requestKey.length > 0, "INVALID_REQUEST_KEY", "An original operation key is required");
      const fingerprint = requestHash({ ...submitted, actor: { accountId: submitted.actor.accountId } });
      return unitOfWork.transaction(async tx => {
        const receipt = await tx.getReceipt(submitted.actor.accountId, submitted.requestKey);
        if (receipt) {
          requireDomain(receipt.requestHash === fingerprint, "IDEMPOTENCY_CONFLICT", "The original key has different content");
          const current = await tx.getTransfer(receipt.targetTransferId); requireDomain(current, "DOCUMENT_NOT_FOUND", "Committed target is unavailable");
          await authorization.assertAllowed(submitted.actor, submitted.action, current.document, undefined, tx, "RECEIPT"); return receipt.result;
        }
        let command: LegacyTransferCommand, proposalHandled = false, resolvedStored: StoredTransfer | undefined, preparedAt: string | undefined, preparedOpId: EntityId<"operation"> | undefined;
        if (submitted.action === "SAVE" && "proposal" in submitted) {
          const proposal = parseNativeTransferSaveProposal(submitted.proposal), id = proposal.transferId === null ? newId("transfer") : entityId("transfer", proposal.transferId);
          resolvedStored = await tx.getTransfer(id); proposalHandled = true; const prev = resolvedStored?.document;
          requireDomain(submitted.expectedVersion === (prev?.header.version ?? null), "VERSION_CONFLICT", "Expected document version differs");
          requireDomain(!prev || prev.header.status === "DRAFT", "INVALID_STATE", "Only an actual draft may be edited");
          const proposed: TransferDraft = { header: { id, number: prev?.header.number ?? sourceConfirmedCreateDocumentNumber("TRANSFER", id), businessDate: businessDate(proposal.businessDate), fromWarehouseId: entityId("warehouse", proposal.fromWarehouseId), toWarehouseId: entityId("warehouse", proposal.toWarehouseId), note: proposal.note }, lines: [] };
          await authorization.assertAllowed(submitted.actor, "SAVE", prev ?? proposed, undefined, tx);
          if (prev) await authorization.assertAllowed(submitted.actor, "SAVE", proposed, prev, tx);
          preparedAt = now(); requireDomain(Number.isFinite(Date.parse(preparedAt)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(preparedAt), "INVALID_ACTION_TIME", "Actual trusted time required");
          preparedOpId = newId("operation"); requireDomain(tx.resolveDocumentSkus, "NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE", "Original document specification resolver required");
          const ids = await tx.resolveDocumentSkus({ scope: { kind: "TRANSFER", documentId: id, operationId: preparedOpId, actor: submitted.actor, completedAt: preparedAt }, selections: proposal.lines.map(l => "spec" in l ? { spec: l.spec! } : { skuId: l.skuId! }), newId: k => newId(k) });
          const draft = await prepareNativeTransferOnTransaction(dependencies, tx, submitted.actor, proposal, id, resolvedStored, ids);
          command = { actor: submitted.actor, action: "SAVE", requestKey: submitted.requestKey, expectedVersion: submitted.expectedVersion, draft: { ...draft, header: { ...draft.header, ...(proposal.responsibleStaffId === undefined ? {} : { responsibleStaffId: proposal.responsibleStaffId === null ? null : entityId("staff", proposal.responsibleStaffId) }) } } };
        } else command = submitted;
        const transferId = command.action === "SAVE" ? command.draft.header.id : command.transferId;
        const stored = proposalHandled ? resolvedStored : await tx.getTransfer(transferId), previous = stored?.document;
        requireDomain(previous || command.action === "SAVE", "DOCUMENT_NOT_FOUND", "Transfer does not exist");
        requireDomain(command.expectedVersion === (previous?.header.version ?? null), "VERSION_CONFLICT", "Expected version does not match");
        const target = previous ?? (command.action === "SAVE" ? command.draft : undefined); requireDomain(target, "DOCUMENT_NOT_FOUND", "Transfer does not exist");
        await authorization.assertAllowed(command.actor, command.action, target, undefined, tx);
        if (previous && command.action === "SAVE") await authorization.assertAllowed(command.actor, "SAVE", command.draft, previous, tx);
        await references.assertValid(tx, command.actor, command.action, previous, command.action === "SAVE" ? command.draft : target);
        const timestamp = preparedAt ?? now(); requireDomain(!Number.isNaN(Date.parse(timestamp)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp), "INVALID_ACTION_TIME", "A real action time with timezone is required");
        const operationId = preparedOpId ?? newId("operation"), ledgerEntryIds: EntityId<"ledger">[] = [];
        const actionStaffId = (command.action === "APPROVE" || (command.action === "SAVE" && previous === undefined)) ? (await tx.getCurrentTransferIdentity?.(command.actor.accountId))?.staffId ?? null : null;
        let next: TransferDocument;
        if (command.action === "SAVE") {
          requireDomain(!previous || previous.header.status === "DRAFT", "INVALID_STATE", "Only draft transfers may be edited");
          validateDraft(command.draft, previous);
          if (previous) requireDomain(command.draft.header.number === previous.header.number, "DOCUMENT_NUMBER_MISMATCH", "A saved document keeps its original number");
          else if (tx.assertRuntimeDocumentNumber) await tx.assertRuntimeDocumentNumber({ kind: "TRANSFER", documentId: transferId, actorAccountId: command.actor.accountId, number: command.draft.header.number });
          const curIds = new Set(command.draft.lines.map(l => l.id));
          next = { header: { ...command.draft.header, responsibleStaffId: Object.hasOwn(command.draft.header, "responsibleStaffId") ? (command.draft.header.responsibleStaffId === null ? null : entityId("staff", command.draft.header.responsibleStaffId as string)) : previous?.header.responsibleStaffId ?? null, status: "DRAFT", version: previous ? nextVersion(previous.header.version) : version(1), createdByAccountId: previous ? previous.header.createdByAccountId : command.actor.accountId, createdByStaffId: previous ? previous.header.createdByStaffId ?? null : actionStaffId, approvedByStaffId: null, createdHallId: previous ? previous.header.createdHallId : command.actor.hallId, createdRole: previous ? previous.header.createdRole : command.actor.role, createdAt: previous ? previous.header.createdAt : timestamp, updatedAt: timestamp, approvedByAccountId: null, approvedAt: null }, lines: [...(previous?.lines ?? []).filter(l => !curIds.has(l.id)).map(l => ({ ...l, isCurrent: false })), ...command.draft.lines] };
        } else {
          requireDomain(previous, "DOCUMENT_NOT_FOUND", "Transfer does not exist");
          if (command.action === "APPROVE") { requireDomain(previous.header.status === "DRAFT", "INVALID_STATE", "Only a draft may be approved"); validateDraft({ header: previous.header, lines: previous.lines.filter(l => l.isCurrent) }, previous); }
          else if (command.action === "UNAPPROVE") requireDomain(previous.header.status === "APPROVED", "INVALID_STATE", "Only an approved transfer may be unapproved");
          else requireDomain(previous.header.status === "DRAFT", "INVALID_STATE", "Only a saved draft may be voided");
          next = { ...previous, header: { ...previous.header, status: command.action === "APPROVE" ? "APPROVED" : command.action === "VOID" ? "VOID" : "DRAFT", version: nextVersion(previous.header.version), updatedAt: timestamp, approvedByAccountId: command.action === "APPROVE" ? command.actor.accountId : null, approvedByStaffId: command.action === "APPROVE" ? actionStaffId : null, approvedAt: command.action === "APPROVE" ? timestamp : null } };
        }
        let priorEvidence: DocumentInventoryPriorEvidence | undefined;
        if (previous && (command.action === "APPROVE" || command.action === "UNAPPROVE")) {
          const entries = await tx.listTransferLedger(transferId);
          if (entries.length > 0 || command.action === "APPROVE") priorEvidence = { kind: "RUNTIME_LEDGER", entries };
          else { const anchor = await tx.getDocumentInventoryAnchor?.("TRANSFER", transferId); requireDomain(anchor, "MISSING_POSTING_PROVENANCE", "Unapproval needs a complete original runtime posting or real baseline migration anchor"); priorEvidence = { kind: "BASELINE_ANCHOR", anchor, entries }; }
        }
        const posting = planDocumentInventoryTransition({ action: command.action, operationId, before: previous ? { kind: "TRANSFER", ...previous } : null, after: { kind: "TRANSFER", ...next }, ...(priorEvidence === undefined ? {} : { priorEvidence }) });
        const effects: readonly InventoryLedgerRow[] = posting.ledgerIntents.map(({ intentKey: _, ...intent }) => ({ ...intent, id: newId("ledger"), postedAt: timestamp }));
        if (effects.length > 0) { await tx.lockBalances(posting.touchedKeys); await assertPostingCoverage(tx, effects); if (command.action === "APPROVE") await references.assertLockedBalances?.(tx, command.action, next); for (const e of effects) { await applyInventoryEntry(tx, e); ledgerEntryIds.push(e.id); } }
        await tx.putRuntimeTransfer(next);
        const oldLines = new Map(previous?.lines.map(l => [l.id, l]) ?? []);
        const changedIds = new Set(next.lines.filter(l => { const o = oldLines.get(l.id); return o === undefined || !canonicalValuesEqual(o, l); }).map(l => l.id));
        await tx.appendAudit({ id: newId("audit"), operationId, actorAccountId: command.actor.accountId, transferId, action: command.action, occurredAt: timestamp, before: previous ? auditValues(previous, changedIds) : null, after: auditValues(next, changedIds) });
        const result: TransferResult = { operationId, transferId, version: next.header.version, status: next.header.status, ledgerEntryIds };
        await tx.insertReceipt({ id: operationId, actorAccountId: command.actor.accountId, requestKey: command.requestKey, requestHash: fingerprint, action: command.action, targetTransferId: transferId, status: "COMMITTED", result, completedAt: timestamp });
        return result;
      });
    },
    async receipt(actor, requestKey) {
      return unitOfWork.transaction(async tx => {
        const found = await tx.getReceipt(actor.accountId, requestKey); requireDomain(found, "RECEIPT_NOT_FOUND", "Operation receipt is unavailable");
        const stored = await tx.getTransfer(found.targetTransferId); requireDomain(stored, "DOCUMENT_NOT_FOUND", "Operation target is unavailable");
        await authorization.assertAllowed(actor, found.action, stored.document, undefined, tx, "RECEIPT");
        return { requestKey: found.requestKey, action: found.action, status: found.status, completedAt: found.completedAt, result: found.result };
      });
    },
  };
}
