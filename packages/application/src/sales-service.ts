import { assertHistoricalUnknownRowsUnchanged, certifyHistoricalReceiveAmountApproval, certifyRetainedSalesApproval, isHistoricalSignedSale, loadHistoricalSaleOrigin, needsRetainedSalesApproval, retainedSalesApprovalSnapshot, SALES_RETAINED_APPROVAL_MAX_HISTORY, type RetainedSalesApproval, type SalesRetainedApprovalHistory } from './sales-domain-rules.ts';
import type { NativeSalesReferenceFacts, NativeSalesReferenceMode } from './sales-domain-rules.ts';
import { sourceConfirmedCreateDocumentNumber, type RuntimeDocumentNumberTransaction } from './shared-primitives.ts';
import type { DocumentStatus, SalesDocument, SalesDraft, SalesLineRow } from '../../domain/src/index.ts';
import type { InventoryBalanceRow, InventoryLedgerRow } from '../../domain/src/index.ts';
import { addQuantity, checkedQuantity, nextVersion, version, addMoney, businessDate, entityId, minorAmount, negateMoney, type EntityId, type EntityKind, type Version } from '../../domain/src/index.ts';
import { assertActiveSalesWrite, isRetiredSalesExchange, parseNativeSalesSaveProposal, prepareNativeSalesOnTransaction, type NativeSalesSaveProposal } from './native-sales-preparation.ts';
import type { DocumentSpecificationResolution } from './shared-primitives.ts';
import { DomainError, requireDomain } from '../../domain/src/index.ts';
import { planDocumentInventoryTransition, type DocumentInventoryAnchor, type DocumentInventoryPriorEvidence } from '../../domain/src/document-inventory-effects.ts';
import { SalesSettlementMismatchError } from '../../domain/src/index.ts';
import { requestHash } from './shared-primitives.ts';
import { salesChangeEvidence, sameSalesLine, sameSalesSettlementFacts } from './sales-domain-rules.ts';

export type SalesAction = "SAVE" | "APPROVE" | "UNAPPROVE" | "VOID";
export interface ActorContext { readonly accountId: EntityId<"account">; readonly hallId: EntityId<"hall"> | null }
export interface CommandEnvelope { readonly actor: ActorContext; readonly requestKey: string }
export type LegacySalesCommand = CommandEnvelope & ({ readonly action: "SAVE"; readonly expectedVersion: Version | null; readonly draft: SalesDraft } | { readonly action: "APPROVE" | "UNAPPROVE" | "VOID"; readonly salesId: EntityId<"sales">; readonly expectedVersion: Version });
export type SalesCommand = LegacySalesCommand | (CommandEnvelope & { readonly action: "SAVE"; readonly expectedVersion: Version | null; readonly proposal: NativeSalesSaveProposal });
export interface SalesResult { readonly operationId: EntityId<"operation">; readonly salesId: EntityId<"sales">; readonly version: Version; readonly status: DocumentStatus; readonly ledgerEntryIds: readonly EntityId<"ledger">[] }
export interface OperationReceiptRow { readonly id: EntityId<"operation">; readonly actorAccountId: EntityId<"account">; readonly requestKey: string; readonly requestHash: string; readonly action: SalesAction; readonly targetSalesId: EntityId<"sales">; readonly status: "COMMITTED"; readonly result: SalesResult; readonly completedAt: string }
export interface SalesAuditValues {
  readonly header: Pick<SalesDocument["header"], "version"> & Partial<Pick<SalesDocument["header"], "number" | "businessType" | "businessDate" | "hallId" | "salespersonId" | "customerId" | "warehouseId" | "status" | "createdByStaffId" | "approvedByStaffId" | "responsibleStaffId" | "grossAmount" | "orderDiscount" | "netDue" | "note" | "updatedAt" | "approvedByAccountId" | "approvedAt">>;
  readonly lines: readonly Pick<SalesLineRow, "id" | "lineNo" | "skuId" | "quantity" | "referencePrice" | "dealPrice" | "pricingRule" | "discountTenths" | "zeroConfirmed" | "lineAmount" | "allocatedDiscount" | "isGift" | "snapshot" | "isCurrent">[];
  readonly settlements: SalesDocument["settlements"];
}
export interface SalesAuditRow { readonly id: EntityId<"audit">; readonly operationId: EntityId<"operation">; readonly actorAccountId: EntityId<"account">; readonly salesId: EntityId<"sales">; readonly action: SalesAction; readonly occurredAt: string; readonly before: SalesAuditValues | null; readonly after: SalesAuditValues }
export interface StoredSales { readonly document: SalesDocument; readonly stockBasis: "RUNTIME_LEDGER" | "CUTOFF_HISTORY" }
export interface SalesCurrentIdentity { readonly accountId: EntityId<"account">; readonly staffId: EntityId<"staff">; readonly loginEnabled: boolean; readonly role: string; readonly employmentStatus: string; readonly hallId: EntityId<"hall"> | null; readonly hallEnabled: boolean | null }
export interface SalesTransaction extends InventoryPostingTransaction, RuntimeDocumentNumberTransaction {
  lockBalances?(keys: readonly { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku"> }[]): Promise<void>;
  resolveDocumentSkus?(input: DocumentSpecificationResolution): Promise<readonly EntityId<"sku">[]>;
  getCurrentSalesIdentity(accountId: EntityId<"account">): Promise<SalesCurrentIdentity | undefined>;
  getCurrentSalesReferenceFacts?(document: SalesDraft | SalesDocument, mode?: NativeSalesReferenceMode): Promise<NativeSalesReferenceFacts>;
  getCurrentSalesSnapshots?(skuIds: readonly EntityId<"sku">[]): Promise<ReadonlyMap<EntityId<"sku">, SalesLineRow["snapshot"]>>;
  getRetainedSalesApprovalHistory?(salesId: EntityId<"sales">, expectedVersion: Version, requireMigrationOrigin?: boolean): Promise<SalesRetainedApprovalHistory>;
  getSales(id: EntityId<"sales">): Promise<StoredSales | undefined>; putRuntimeSales(document: SalesDocument): Promise<void>;
  getReceipt(actorId: EntityId<"account">, requestKey: string): Promise<OperationReceiptRow | undefined>; insertReceipt(row: OperationReceiptRow): Promise<void>;
  getBalance(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<InventoryBalanceRow | undefined>; putBalance(row: InventoryBalanceRow): Promise<void>;
  listSalesLedger(salesId: EntityId<"sales">): Promise<readonly InventoryLedgerRow[]>; appendLedger(row: InventoryLedgerRow): Promise<void>; appendAudit(row: SalesAuditRow): Promise<void>;
}
export interface SalesUnitOfWork { transaction<T>(work: (tx: SalesTransaction) => Promise<T>): Promise<T> }
export interface SalesBusinessRules { assertDraftChange(previous: SalesDocument | undefined, draft: SalesDraft, tx?: SalesTransaction, stockBasis?: StoredSales["stockBasis"]): void | Promise<void>; assertReferencesAndEconomics(document: SalesDocument, tx?: SalesTransaction, retained?: RetainedSalesApproval, stockBasis?: StoredSales["stockBasis"]): void | Promise<void> }
export interface SalesAuthorization { assertAllowed(actor: ActorContext, action: SalesAction, document: SalesDocument | SalesDraft, tx?: SalesTransaction, mode?: "COMMAND" | "RECEIPT"): Promise<void> }
export interface SalesDependencies { readonly unitOfWork: SalesUnitOfWork; readonly rules: SalesBusinessRules; readonly authorization: SalesAuthorization; readonly now: () => string; readonly newId: <K extends EntityKind>(kind: K) => EntityId<K> }
export interface InventoryPostingTransaction {
  getDocumentInventoryAnchor?(kind: "SALES" | "TRANSFER", documentId: EntityId<"sales"> | EntityId<"transfer">): Promise<DocumentInventoryAnchor | undefined>;
  getBalance(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<InventoryBalanceRow | undefined>;
  assertAbsentBalanceIsPublishedZero?(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<void>;
  appendLedger(row: InventoryLedgerRow): Promise<void>;
  putBalance(row: InventoryBalanceRow): Promise<void>;
}
async function proveFirstUse(tx: InventoryPostingTransaction, entry: InventoryLedgerRow): Promise<void> {
  const firstApproval = entry.eventKind === "APPROVE" && entry.reversesEntryId === null && (entry.baselineAnchorOperationId ?? null) === null;
  const firstAnchoredReversal = entry.eventKind === "UNAPPROVE" && entry.reversesEntryId === null && (entry.baselineAnchorOperationId ?? null) !== null;
  requireDomain((firstApproval || firstAnchoredReversal) && tx.assertAbsentBalanceIsPublishedZero,
    "INVENTORY_NOT_READY", "Missing balance requires explicit published-zero proof for the first approval or verified anchor reversal");
  await tx.assertAbsentBalanceIsPublishedZero(entry.warehouseId, entry.skuId);
}
export async function assertPostingCoverage(tx: InventoryPostingTransaction, entries: readonly InventoryLedgerRow[]): Promise<void> {
  const balances = new Map<string, InventoryBalanceRow | undefined>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.warehouseId, entry.skuId]);
    if (!balances.has(key)) balances.set(key, await tx.getBalance(entry.warehouseId, entry.skuId));
    const balance = balances.get(key);
    if (balance === undefined) await proveFirstUse(tx, entry);
    const quantity = checkedQuantity((balance === undefined ? 0n : checkedQuantity(balance.quantity)) + checkedQuantity(entry.quantityDelta));
    balances.set(key, { warehouseId: entry.warehouseId, skuId: entry.skuId, quantity,
      version: balance ? nextVersion(balance.version) : version(1), lastOperationId: entry.operationId, updatedAt: entry.postedAt });
  }
}
export async function applyInventoryEntry(tx: InventoryPostingTransaction, entry: InventoryLedgerRow): Promise<void> {
  const balance = await tx.getBalance(entry.warehouseId, entry.skuId);
  if (balance === undefined) await proveFirstUse(tx, entry);
  const updated: InventoryBalanceRow = balance === undefined
    ? { warehouseId: entry.warehouseId, skuId: entry.skuId, quantity: checkedQuantity(entry.quantityDelta), version: version(1), lastOperationId: entry.operationId, updatedAt: entry.postedAt }
    : { ...balance, quantity: addQuantity(balance.quantity, entry.quantityDelta), version: nextVersion(balance.version), lastOperationId: entry.operationId, updatedAt: entry.postedAt };
  await tx.appendLedger(entry);
  await tx.putBalance(updated);
}
function validateDraft(draft: SalesDraft, previous?: SalesDocument, retainUnknownFacts = true, historical = false, draftIncomplete = false): void {
  requireDomain(draft.header.hallId !== null || (historical && previous?.header.hallId === null && previous.header.warehouseId === draft.header.warehouseId), "SALES_REFERENCE_UNAVAILABLE", "Unknown hall may only be retained unchanged on stored historical sales");
  requireDomain(draft.header.number.length > 0, "INVALID_NUMBER", "Document number cannot be empty");
  requireDomain(["SALE", "RETURN", "EXCHANGE"].includes(draft.header.businessType), "INVALID_BUSINESS_TYPE", "Unsupported sales business type");
  requireDomain(draft.header.orderDiscount >= 0n, "INVALID_DISCOUNT", "Order discount is nonnegative");
  requireDomain(draft.lines.length > 0 && draft.lines.every(l => l.isCurrent), "INVALID_LINES", "Draft commands contain the actual current lines only");
  const ids = new Set<string>(), pos = new Set<number>(), snapFields = ["productCode", "productName", "colorName", "fitName", "sizeName", "barcode"] as const;
  for (const line of draft.lines) {
    checkedQuantity(line.quantity);
    requireDomain(line.salesId === draft.header.id && Number.isSafeInteger(line.lineNo) && line.lineNo > 0 && !ids.has(line.id) && !pos.has(line.lineNo), "INVALID_LINE", "Line identities and positions must be unique and owned by this document");
    requireDomain(line.dealPrice >= 0n && (line.referencePrice === null || line.referencePrice >= 0n) && (line.allocatedDiscount === null || line.allocatedDiscount >= 0n), "INVALID_PRICE", "Prices and allocated discounts must be nonnegative");
    const prior = previous?.lines.find(o => o.isCurrent && o.id === line.id && o.skuId === line.skuId);
    requireDomain(snapFields.filter(f => f !== "barcode").every(f => typeof line.snapshot[f] === "string") || (prior !== undefined && snapFields.every(f => prior.snapshot[f] === line.snapshot[f])), "UNKNOWN_SNAPSHOT_FACTS", "Unknown original labels may be preserved exactly, never invented on a new or replaced line");
    const retainedUnknown = retainUnknownFacts && (line.pricingRule === null || line.zeroConfirmed === null || line.isGift === null || line.allocatedDiscount === null) && previous?.header.businessType === draft.header.businessType && previous.lines.some(o => o.isCurrent && o.id === line.id && sameSalesLine(o, line));
    requireDomain((draftIncomplete && (line.pricingRule === null || line.pricingRule === "UNIT_PRICE" || line.pricingRule === "DISCOUNT") && (line.isGift === null || typeof line.isGift === "boolean") && (line.zeroConfirmed === null || typeof line.zeroConfirmed === "boolean")) || retainedUnknown || ((line.pricingRule === "UNIT_PRICE" || line.pricingRule === "DISCOUNT") && typeof line.zeroConfirmed === "boolean" && typeof line.isGift === "boolean" && (line.allocatedDiscount !== null || (historical && previous?.lines.some(o => o.id === line.id && o.allocatedDiscount === line.allocatedDiscount))) && (line.discountTenths === null || (Number.isInteger(line.discountTenths) && line.discountTenths >= 0 && line.discountTenths <= 100))), "UNKNOWN_PRICING_FACTS", "Active lines require explicit pricing rule, discount metadata and zero confirmation");
    ids.add(line.id); pos.add(line.lineNo);
  }
  ids.clear(); pos.clear();
  for (const row of draft.settlements) {
    const retainedUnknown = retainUnknownFacts && previous?.settlements.some(o => o.id === row.id && sameSalesSettlementFacts(o, row));
    requireDomain(row.salesId === draft.header.id && (typeof row.paymentMethodId === "string" || (row.paymentMethodId === null && retainedUnknown)) && row.amount >= 0n && ["RECEIVE", "REFUND"].includes(row.direction) && Number.isSafeInteger(row.lineNo) && row.lineNo > 0 && !ids.has(row.id) && !pos.has(row.lineNo), "INVALID_SETTLEMENT", "Expected owned, unique, nonnegative receive/refund rows");
    if (row.paymentMethodId !== null) entityId("paymentMethod", row.paymentMethodId);
    ids.add(row.id); pos.add(row.lineNo);
  }
}
const validateSettlement = (doc: SalesDocument): void => {
  const settled = doc.settlements.reduce((sum, r) => addMoney(sum, r.direction === "RECEIVE" ? r.amount : negateMoney(r.amount)), minorAmount("0"));
  if (settled !== doc.header.netDue) throw new SalesSettlementMismatchError(doc.header.netDue, settled);
};
const mergeRetainedLines = (prev: SalesDocument | undefined, incoming: readonly SalesLineRow[]): readonly SalesLineRow[] => {
  const cur = new Set(incoming.map(l => l.id));
  return [...(prev?.lines ?? []).filter(l => !cur.has(l.id)).map(l => ({ ...l, isCurrent: false })), ...incoming];
};

export interface SalesReceiptView { readonly requestKey: string; readonly action: OperationReceiptRow["action"]; readonly status: OperationReceiptRow["status"]; readonly completedAt: string; readonly result: SalesResult }
export function createSalesService(dependencies: SalesDependencies): { execute(command: SalesCommand): Promise<SalesResult>; receipt(actor: ActorContext, requestKey: string): Promise<SalesReceiptView> } {
  const { unitOfWork, rules, authorization, now, newId } = dependencies;
  return {
    async execute(input) {
      const submitted = structuredClone(input);
      if (submitted.action === "SAVE" && "proposal" in submitted) { const p = parseNativeSalesSaveProposal(submitted.proposal); requireDomain((p.salesId === null) === (submitted.expectedVersion === null), "INVALID_VERSION", "Target and expected version must agree"); }
      requireDomain(submitted.requestKey.length > 0, "INVALID_REQUEST_KEY", "An original operation key is required");
      const fingerprint = requestHash({ ...submitted, actor: { accountId: submitted.actor.accountId } });
      return unitOfWork.transaction(async tx => {
        const prior = await tx.getReceipt(submitted.actor.accountId, submitted.requestKey);
        if (prior) {
          requireDomain(prior.requestHash === fingerprint, "IDEMPOTENCY_CONFLICT", "The original key cannot be reused with different content");
          const current = await tx.getSales(prior.targetSalesId); requireDomain(current, "DOCUMENT_NOT_FOUND", "Committed operation target is unavailable");
          await authorization.assertAllowed(submitted.actor, submitted.action, current.document, tx, "RECEIPT"); return prior.result;
        }
        let command: LegacySalesCommand, proposalHandled = false, resolvedStored: StoredSales | undefined, preparedAt: string | undefined, preparedOpId: EntityId<"operation"> | undefined;
        if (submitted.action === "SAVE" && "proposal" in submitted) {
          const proposal = parseNativeSalesSaveProposal(submitted.proposal), id = proposal.salesId === null ? newId("sales") : entityId("sales", proposal.salesId);
          resolvedStored = await tx.getSales(id); proposalHandled = true; const prev = resolvedStored?.document;
          requireDomain(submitted.expectedVersion === (prev?.header.version ?? null), "VERSION_CONFLICT", "Expected document version differs");
          requireDomain(!prev || prev.header.status === "DRAFT", "INVALID_STATE", "Only an actual draft may be edited");
          const proposed: SalesDraft = { header: { id, number: prev?.header.number ?? sourceConfirmedCreateDocumentNumber("SALE", id), businessType: proposal.businessType, businessDate: businessDate(proposal.businessDate), hallId: proposal.hallId === null ? null : entityId("hall", proposal.hallId), customerId: entityId("customer", proposal.customerId), salespersonId: proposal.salespersonId === null ? null : entityId("staff", proposal.salespersonId), warehouseId: entityId("warehouse", proposal.warehouseId), note: proposal.note, orderDiscount: minorAmount("0"), grossAmount: minorAmount("0"), netDue: minorAmount("0") }, lines: [], settlements: [] };
          await authorization.assertAllowed(submitted.actor, "SAVE", prev ?? proposed, tx);
          if (prev) await authorization.assertAllowed(submitted.actor, "SAVE", proposed, tx);
          if (proposal.businessType !== "SALE" || resolvedStored?.stockBasis !== "CUTOFF_HISTORY") assertActiveSalesWrite(proposal.businessType, proposal.lines, prev);
          preparedAt = now(); requireDomain(Number.isFinite(Date.parse(preparedAt)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(preparedAt), "INVALID_ACTION_TIME", "Actual trusted time required");
          preparedOpId = newId("operation"); requireDomain(tx.resolveDocumentSkus, "NATIVE_CATALOGUE_FACTS_UNAVAILABLE", "Original document specification resolver required");
          const ids = await tx.resolveDocumentSkus({ scope: { kind: "SALES", documentId: id, operationId: preparedOpId, actor: submitted.actor, completedAt: preparedAt }, selections: proposal.lines.map(l => "spec" in l ? { spec: l.spec! } : { skuId: l.skuId! }), newId: k => newId(k) });
          command = { actor: submitted.actor, action: "SAVE", requestKey: submitted.requestKey, expectedVersion: submitted.expectedVersion, draft: await prepareNativeSalesOnTransaction(dependencies, tx, submitted.actor, proposal, id, resolvedStored, ids) };
        } else command = submitted;
        const salesId = command.action === "SAVE" ? command.draft.header.id : command.salesId;
        const stored = proposalHandled ? resolvedStored : await tx.getSales(salesId), previous = stored?.document;
        requireDomain(previous || command.action === "SAVE", "DOCUMENT_NOT_FOUND", "Document does not exist");
        requireDomain(command.expectedVersion === (previous?.header.version ?? null), "VERSION_CONFLICT", "Expected document version does not match");
        await authorization.assertAllowed(command.actor, command.action, previous ?? (command.action === "SAVE" ? command.draft : (() => { throw new Error("Document missing"); })()), tx);
        if (previous && command.action === "SAVE") await authorization.assertAllowed(command.actor, "SAVE", command.draft, tx);
        if (command.action !== "SAVE") requireDomain(!isRetiredSalesExchange(previous), "INVALID_BUSINESS_TYPE", "Legacy exchanges are read-only");
        if (previous && (command.action === "SAVE" || command.action === "APPROVE")) await loadHistoricalSaleOrigin(previous, stored?.stockBasis, tx, command.action);
        if (command.action === "SAVE") assertActiveSalesWrite(command.draft.header.businessType, command.draft.lines, previous, isHistoricalSignedSale(previous, stored?.stockBasis, tx));
        const timestamp = preparedAt ?? now(); requireDomain(!Number.isNaN(Date.parse(timestamp)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp), "INVALID_ACTION_TIME", "A real time with timezone is required");
        const operationId = preparedOpId ?? newId("operation");
        const actionStaffId = (command.action === "APPROVE" || (command.action === "SAVE" && previous === undefined)) ? (await tx.getCurrentSalesIdentity(command.actor.accountId))?.staffId ?? null : null;
        let next: SalesDocument; const entryIds: EntityId<"ledger">[] = [];
        if (command.action === "SAVE") {
          requireDomain(!previous || previous.header.status === "DRAFT", "INVALID_STATE", "Only a draft can be edited; approved documents must first be unapproved");
          if (previous && (stored?.stockBasis === "CUTOFF_HISTORY" || needsRetainedSalesApproval(previous))) requireDomain(previous.header.version <= SALES_RETAINED_APPROVAL_MAX_HISTORY, "UNKNOWN_PRICING_FACTS", "Historical sales draft reached maximum retained audit history; approve without further edits");
          validateDraft(command.draft, previous, true, stored?.stockBasis === "CUTOFF_HISTORY", true);
          await rules.assertDraftChange(previous, command.draft, tx, stored?.stockBasis);
          if (previous) requireDomain(command.draft.header.number === previous.header.number, "DOCUMENT_NUMBER_MISMATCH", "A saved document keeps its original number");
          else if (tx.assertRuntimeDocumentNumber) await tx.assertRuntimeDocumentNumber({ kind: "SALES", documentId: salesId, actorAccountId: command.actor.accountId, number: command.draft.header.number });
          const respStaff = Object.hasOwn(command.draft.header, "responsibleStaffId") ? (command.draft.header.responsibleStaffId === null ? null : entityId("staff", command.draft.header.responsibleStaffId as string)) : (previous?.header.responsibleStaffId ?? null);
          next = { header: { ...command.draft.header, responsibleStaffId: respStaff, status: "DRAFT", version: previous ? nextVersion(previous.header.version) : version(1), createdByAccountId: previous ? previous.header.createdByAccountId : command.actor.accountId, createdByStaffId: previous ? previous.header.createdByStaffId ?? null : actionStaffId, approvedByStaffId: null, createdHallId: previous ? previous.header.createdHallId : command.actor.hallId, createdAt: previous ? previous.header.createdAt : timestamp, updatedAt: timestamp, approvedByAccountId: null, approvedAt: null }, lines: mergeRetainedLines(previous, command.draft.lines), settlements: command.draft.settlements };
        } else {
          requireDomain(previous, "DOCUMENT_NOT_FOUND", "Document does not exist"); const nextV = nextVersion(previous.header.version);
          if (command.action === "APPROVE") {
            requireDomain(previous.header.status === "DRAFT", "INVALID_STATE", "Only a draft can be approved");
            const mustHistory = needsRetainedSalesApproval(previous) || stored?.stockBasis === "CUTOFF_HISTORY";
            let history: SalesRetainedApprovalHistory | undefined;
            if ((mustHistory || previous.header.version > 1) && tx.getRetainedSalesApprovalHistory) {
              try { history = await tx.getRetainedSalesApprovalHistory(salesId, previous.header.version); } catch (err) { if (mustHistory || !(err instanceof DomainError) || err.code !== "UNKNOWN_PRICING_FACTS") throw err; history = undefined; }
            }
            const retained = history ? certifyRetainedSalesApproval(previous, history, tx) ?? (stored?.stockBasis === "CUTOFF_HISTORY" ? await certifyHistoricalReceiveAmountApproval(previous, history, tx) : undefined) : undefined;
            if (stored?.stockBasis === "CUTOFF_HISTORY" && needsRetainedSalesApproval(previous)) { requireDomain(history, "UNKNOWN_PRICING_FACTS", "Bound historical pricing audit is required"); assertHistoricalUnknownRowsUnchanged(previous, history); }
            const priorApproved = retained ? retainedSalesApprovalSnapshot(retained, previous, tx) : undefined;
            validateDraft({ header: previous.header, lines: previous.lines.filter(l => l.isCurrent), settlements: previous.settlements }, priorApproved ?? previous, retained !== undefined || isHistoricalSignedSale(previous, stored?.stockBasis, tx), stored?.stockBasis === "CUTOFF_HISTORY");
            if (stored?.stockBasis === "CUTOFF_HISTORY" && previous.settlements.length === 0) requireDomain(retained !== undefined, "HISTORICAL_SETTLEMENT_FACTS_MISSING", "Historical settlement records are missing; restoring unchanged approval requires original approval evidence, economic edits require actual receive/refund facts");
            else validateSettlement(previous);
            await rules.assertReferencesAndEconomics(previous, tx, retained, stored?.stockBasis);
            next = { ...previous, header: { ...previous.header, status: "APPROVED", version: nextV, updatedAt: timestamp, approvedByAccountId: command.actor.accountId, approvedByStaffId: actionStaffId, approvedAt: timestamp } };
          } else if (command.action === "UNAPPROVE") {
            requireDomain(previous.header.status === "APPROVED", "INVALID_STATE", "Only an approved document can be unapproved");
            if (stored?.stockBasis === "CUTOFF_HISTORY" || needsRetainedSalesApproval(previous)) requireDomain(previous.header.version <= SALES_RETAINED_APPROVAL_MAX_HISTORY, "UNKNOWN_PRICING_FACTS", "Historical sales reached maximum retained audit history and cannot be unapproved");
            next = { ...previous, header: { ...previous.header, status: "DRAFT", version: nextV, updatedAt: timestamp, approvedByAccountId: null, approvedByStaffId: null, approvedAt: null } };
          } else {
            requireDomain(previous.header.status === "DRAFT", "INVALID_STATE", "Only a saved draft can be voided");
            next = { ...previous, header: { ...previous.header, status: "VOID", version: nextV, updatedAt: timestamp } };
          }
        }
        let priorEvidence: DocumentInventoryPriorEvidence | undefined;
        if (previous && (command.action === "APPROVE" || command.action === "UNAPPROVE")) {
          const entries = await tx.listSalesLedger(salesId);
          if (entries.length > 0 || command.action === "APPROVE") priorEvidence = { kind: "RUNTIME_LEDGER", entries };
          else { const anchor = await tx.getDocumentInventoryAnchor?.("SALES", salesId); requireDomain(anchor, "MISSING_POSTING_PROVENANCE", "Unapproval needs a complete original runtime posting or real baseline migration anchor"); priorEvidence = { kind: "BASELINE_ANCHOR", anchor, entries }; }
        }
        const posting = planDocumentInventoryTransition({ action: command.action, operationId, ...(stored ? { stockBasis: stored.stockBasis } : {}), before: previous ? { kind: "SALES", ...previous } : null, after: { kind: "SALES", ...next }, ...(priorEvidence === undefined ? {} : { priorEvidence }) });
        const effects: readonly InventoryLedgerRow[] = posting.ledgerIntents.map(({ intentKey: _, ...intent }) => ({ ...intent, id: newId("ledger"), postedAt: timestamp }));
        if (effects.length > 0) { await tx.lockBalances?.(posting.touchedKeys); await assertPostingCoverage(tx, effects); for (const e of effects) { await applyInventoryEntry(tx, e); entryIds.push(e.id); } }
        await tx.putRuntimeSales(next);
        await tx.appendAudit({ id: newId("audit"), operationId, actorAccountId: command.actor.accountId, salesId, action: command.action, occurredAt: timestamp, ...salesChangeEvidence(previous, next) });
        const result: SalesResult = { operationId, salesId, version: next.header.version, status: next.header.status, ledgerEntryIds: entryIds };
        await tx.insertReceipt({ id: operationId, actorAccountId: command.actor.accountId, requestKey: command.requestKey, requestHash: fingerprint, action: command.action, targetSalesId: salesId, status: "COMMITTED", result, completedAt: timestamp });
        return result;
      });
    },
    async receipt(actor, requestKey) {
      return unitOfWork.transaction(async tx => {
        const found = await tx.getReceipt(actor.accountId, requestKey); requireDomain(found, "RECEIPT_NOT_FOUND", "Operation receipt is unavailable");
        const stored = await tx.getSales(found.targetSalesId); requireDomain(stored, "DOCUMENT_NOT_FOUND", "Operation target is unavailable");
        await authorization.assertAllowed(actor, found.action, stored.document, tx, "RECEIPT");
        return { requestKey: found.requestKey, action: found.action, status: found.status, completedAt: found.completedAt, result: found.result };
      });
    },
  };
}
