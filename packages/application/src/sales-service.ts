import { SalesCreditLimitExceededError, SalesSettlementMismatchError } from '../../domain/src/sales-settlement-error.ts';
import { loadHistoricalSaleOrigin, isHistoricalSignedSale, assertHistoricalUnknownRowsUnchanged, certifyHistoricalReceiveAmountApproval, certifyRetainedSalesApproval, needsRetainedSalesApproval, retainedSalesApprovalSnapshot, SALES_RETAINED_APPROVAL_MAX_HISTORY, type SalesRetainedApprovalHistory } from './sales-retained-approval.ts';
import { assertActiveSalesWrite, isRetiredSalesExchange, parseNativeSalesSaveProposal, prepareNativeSalesOnTransaction } from './native-sales-preparation.ts';
import { sourceConfirmedCreateDocumentNumber } from './runtime-document-number.ts';
import { businessDate } from '../../domain/src/values.ts';
import { applyInventoryEntry, assertPostingCoverage, resolvePostLockTimestamp } from "./inventory-posting.ts";
import type { SalesDocument, SalesDraft, SalesLineRow } from "../../domain/src/documents.ts";
import { DomainError, requireDomain } from "../../domain/src/errors.ts";
import type { InventoryLedgerRow } from "../../domain/src/inventory.ts";
import { addMoney, checkedQuantity, entityId, minorAmount, negateMoney, nextVersion, version } from "../../domain/src/values.ts";
import type { EntityId } from "../../domain/src/values.ts";
import type { ActorContext, OperationReceiptRow, SalesCommand, LegacySalesCommand, StoredSales, SalesDependencies, SalesResult } from "./ports.ts";
import { requestHash } from "./request-hash.ts";
import { planDocumentInventoryTransition } from "../../domain/src/document-inventory-effects.ts";
import type { DocumentInventoryPriorEvidence } from "../../domain/src/document-inventory-effects.ts";
import { sameSalesLine, sameSalesSettlementFacts } from "./sales-change-evidence.ts";
import { salesChangeEvidence } from "./sales-change-evidence.ts";

function validateDraft(draft: SalesDraft, previous?: SalesDocument, retainUnknownFacts = true, historical = false, draftIncomplete = false): void {
  requireDomain(draft.header.hallId !== null || historical && previous?.header.hallId === null && previous.header.warehouseId === draft.header.warehouseId, 'SALES_REFERENCE_UNAVAILABLE', 'Unknown hall may only be retained unchanged on stored historical sales');
  requireDomain(draft.header.number.length > 0, "INVALID_NUMBER", "Document number cannot be empty");
  requireDomain(["SALE", "RETURN", "EXCHANGE"].includes(draft.header.businessType), "INVALID_BUSINESS_TYPE", "Unsupported sales business type");
  requireDomain(draft.header.orderDiscount >= 0n, "INVALID_DISCOUNT", "Order discount is nonnegative");
  requireDomain(draft.lines.length > 0 && draft.lines.every(line => line.isCurrent), "INVALID_LINES", "Draft commands contain the actual current lines only");
  const ids = new Set<string>(); const positions = new Set<number>();
  for (const line of draft.lines) {
    checkedQuantity(line.quantity);
    requireDomain(line.salesId === draft.header.id && Number.isSafeInteger(line.lineNo) && line.lineNo > 0
      && !ids.has(line.id) && !positions.has(line.lineNo), "INVALID_LINE", "Line identities and positions must be unique and owned by this document");
    requireDomain(line.dealPrice >= 0n && (line.referencePrice === null || line.referencePrice >= 0n)
      && (line.allocatedDiscount === null || line.allocatedDiscount >= 0n), "INVALID_PRICE", "Prices and allocated discounts must be nonnegative");
    const snapshotFields = ["productCode", "productName", "colorName", "fitName", "sizeName", "barcode"] as const;
    const priorLine = previous?.lines.find(old => old.isCurrent && old.id === line.id && old.skuId === line.skuId);
    requireDomain(snapshotFields.filter(field => field !== "barcode").every(field => typeof line.snapshot[field] === "string")
      || (priorLine !== undefined && snapshotFields.every(field => priorLine.snapshot[field] === line.snapshot[field])),
    "UNKNOWN_SNAPSHOT_FACTS", "Unknown original labels may be preserved exactly, never invented on a new or replaced line");
    const retainedUnknown = retainUnknownFacts && (line.pricingRule === null || line.zeroConfirmed === null || line.isGift === null || line.allocatedDiscount === null)
      && previous?.header.businessType === draft.header.businessType
      && previous.lines.some(old => old.isCurrent && old.id === line.id && sameSalesLine(old, line));
    requireDomain(draftIncomplete && (line.pricingRule === null || line.pricingRule === 'UNIT_PRICE' || line.pricingRule === 'DISCOUNT') && (line.isGift === null || typeof line.isGift === 'boolean') && (line.zeroConfirmed === null || typeof line.zeroConfirmed === 'boolean') || retainedUnknown || ((line.pricingRule === "UNIT_PRICE" || line.pricingRule === "DISCOUNT") && typeof line.zeroConfirmed === "boolean"
      && typeof line.isGift === "boolean" && (line.allocatedDiscount !== null || historical && previous?.lines.some(old=>old.id===line.id && old.allocatedDiscount===line.allocatedDiscount))
      && (line.discountTenths === null || (Number.isInteger(line.discountTenths) && line.discountTenths >= 0 && line.discountTenths <= 100))),
    "UNKNOWN_PRICING_FACTS", "Active lines require explicit pricing rule, discount metadata and zero confirmation");
    ids.add(line.id); positions.add(line.lineNo);
  }
  ids.clear(); positions.clear();
  for (const row of draft.settlements) {
    const retainedUnknown = retainUnknownFacts && previous?.settlements.some(old => old.id === row.id && sameSalesSettlementFacts(old, row));
    requireDomain(row.salesId === draft.header.id && (typeof row.paymentMethodId === "string" || (row.paymentMethodId === null && retainedUnknown)) && row.amount >= 0n && ["RECEIVE", "REFUND"].includes(row.direction)
      && Number.isSafeInteger(row.lineNo) && row.lineNo > 0 && !ids.has(row.id) && !positions.has(row.lineNo),
    "INVALID_SETTLEMENT", "Expected owned, unique, nonnegative receive/refund rows");
    if (row.paymentMethodId !== null) entityId("paymentMethod", row.paymentMethodId);
    ids.add(row.id); positions.add(row.lineNo);
  }
}
function validateSettlement(document: SalesDocument): void {
  const settled = document.settlements.reduce((sum, row) => addMoney(sum, row.direction === "RECEIVE" ? row.amount : negateMoney(row.amount)), minorAmount("0"));
  if (settled !== document.header.netDue) throw new SalesSettlementMismatchError(document.header.netDue, settled);
}
function mergeRetainedLines(previous: SalesDocument | undefined, incoming: readonly SalesLineRow[]): readonly SalesLineRow[] {
  const currentIds = new Set(incoming.map(line => line.id));
  return [...(previous?.lines ?? []).filter(line => !currentIds.has(line.id)).map(line => ({ ...line, isCurrent: false })), ...incoming];
}

export interface SalesReceiptView {
  readonly requestKey: string;
  readonly action: OperationReceiptRow["action"];
  readonly status: OperationReceiptRow["status"];
  readonly completedAt: string;
  readonly result: SalesResult;
}

export function createSalesService(dependencies: SalesDependencies): {
  execute(command: SalesCommand, options?: { readonly shouldAbort?: () => boolean }): Promise<SalesResult>;
  receipt(actor: ActorContext, requestKey: string): Promise<SalesReceiptView>;
} {
  const { unitOfWork, rules, authorization, now, newId } = dependencies;
  return {
    async execute(input, options) {
      const submitted = structuredClone(input);
      if(submitted.action==='SAVE'&&'proposal' in submitted){
        const proposal=parseNativeSalesSaveProposal(submitted.proposal);
        requireDomain((proposal.salesId===null)===(submitted.expectedVersion===null),'INVALID_VERSION','Target and expected version must agree');
      }
      requireDomain(submitted.requestKey.length > 0, "INVALID_REQUEST_KEY", "An original operation key is required");
      const fingerprint = requestHash({ ...submitted, actor: { accountId: submitted.actor.accountId } });
      return unitOfWork.transaction(async tx => {
        const prior = await tx.getReceipt(submitted.actor.accountId, submitted.requestKey);
        if (prior) {
          requireDomain(prior.requestHash === fingerprint, "IDEMPOTENCY_CONFLICT", "The original key cannot be reused with different content");
          const current = await tx.getSales(prior.targetSalesId);
          requireDomain(current, "DOCUMENT_NOT_FOUND", "Committed operation target is unavailable");
          await authorization.assertAllowed(submitted.actor, submitted.action, current.document, tx, "RECEIPT");
          return prior.result;
        }
        let command:LegacySalesCommand,proposalHandled=false,resolvedStored:StoredSales|undefined,preparedAt:string|undefined,preparedOperationId:EntityId<'operation'>|undefined;
        if(submitted.action==='SAVE'&&'proposal' in submitted){
          const proposal=parseNativeSalesSaveProposal(submitted.proposal),id=proposal.salesId===null?newId('sales'):entityId('sales',proposal.salesId);
          resolvedStored=await tx.getSales(id);proposalHandled=true;
          const previous=resolvedStored?.document;
          requireDomain(submitted.expectedVersion===(previous?.header.version??null),'VERSION_CONFLICT','Expected document version differs');
          requireDomain(!previous||previous.header.status==='DRAFT','INVALID_STATE','Only an actual draft may be edited');
          const proposed:SalesDraft={header:{id,number:previous?.header.number??sourceConfirmedCreateDocumentNumber('SALE',id),businessType:proposal.businessType,
            businessDate:businessDate(proposal.businessDate),hallId:proposal.hallId===null?null:entityId('hall',proposal.hallId),customerId:entityId('customer',proposal.customerId),
            salespersonId:proposal.salespersonId===null?null:entityId('staff',proposal.salespersonId),warehouseId:entityId('warehouse',proposal.warehouseId),
            note:proposal.note,orderDiscount:minorAmount('0'),grossAmount:minorAmount('0'),netDue:minorAmount('0')},lines:[],settlements:[]};
          await authorization.assertAllowed(submitted.actor,'SAVE',previous??proposed,tx);
          if(previous)await authorization.assertAllowed(submitted.actor,'SAVE',proposed,tx);
          if (proposal.businessType !== 'SALE' || resolvedStored?.stockBasis !== 'CUTOFF_HISTORY') {
            assertActiveSalesWrite(proposal.businessType, proposal.lines, previous);
          }
          preparedAt=now();requireDomain(Number.isFinite(Date.parse(preparedAt))&&/(?:Z|[+-]\d{2}:\d{2})$/.test(preparedAt),'INVALID_ACTION_TIME','Actual trusted time required');
          preparedOperationId=newId('operation');
          const selections=proposal.lines.map(l=>'spec' in l?{spec:l.spec!}:{skuId:l.skuId!});
          requireDomain(tx.resolveDocumentSkus,'NATIVE_CATALOGUE_FACTS_UNAVAILABLE','Original document specification resolver required');
          const ids=await tx.resolveDocumentSkus({scope:{kind:'SALES',documentId:id,operationId:preparedOperationId,actor:submitted.actor,completedAt:preparedAt},selections,newId:kind=>newId(kind)});
          const draft=await prepareNativeSalesOnTransaction(dependencies,tx,submitted.actor,proposal,id,resolvedStored,ids);
          command={actor:submitted.actor,action:'SAVE',requestKey:submitted.requestKey,expectedVersion:submitted.expectedVersion,draft};
        }else command=submitted;
        const salesId = command.action === "SAVE" ? command.draft.header.id : command.salesId;
        const stored = proposalHandled ? resolvedStored : await tx.getSales(salesId);
        const previous = stored?.document;
        requireDomain(previous || command.action === "SAVE", "DOCUMENT_NOT_FOUND", "Document does not exist");
        requireDomain(command.expectedVersion === (previous?.header.version ?? null), "VERSION_CONFLICT", "Expected document version does not match");
        await authorization.assertAllowed(command.actor, command.action, previous ?? (command.action === "SAVE" ? command.draft : (() => { throw new Error("Document missing"); })()), tx);
        if (previous && command.action === "SAVE") await authorization.assertAllowed(command.actor, "SAVE", command.draft, tx);
        if (command.action !== "SAVE") requireDomain(!isRetiredSalesExchange(previous), "INVALID_BUSINESS_TYPE", "Legacy exchanges are read-only");
        if(previous && (command.action === "SAVE" || command.action === "APPROVE"))await loadHistoricalSaleOrigin(previous,stored?.stockBasis,tx,command.action);
        if (command.action === "SAVE") assertActiveSalesWrite(command.draft.header.businessType, command.draft.lines, previous, isHistoricalSignedSale(previous, stored?.stockBasis, tx));
        const isPostingAction = command.action === "APPROVE" || command.action === "UNAPPROVE";
        let timestamp = isPostingAction ? (previous?.header.updatedAt ?? "1970-01-01T00:00:00.000Z") : (preparedAt ?? now());
        if (!isPostingAction) {
          requireDomain(!Number.isNaN(Date.parse(timestamp)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp), "INVALID_ACTION_TIME", "A real time with timezone is required");
        }
        const operationId = preparedOperationId ?? newId("operation");
        const currentIdentity = (command.action === "APPROVE" || (command.action === "SAVE" && previous === undefined))
          ? await tx.getCurrentSalesIdentity(command.actor.accountId) : undefined;
        if (command.action === "APPROVE" && command.batchApprove === true) {
          requireDomain(
            currentIdentity !== undefined && (currentIdentity.role === "ADMIN" || currentIdentity.role === "WAREHOUSE"),
            "FORBIDDEN",
            "销货单批量审核仅限管理员与仓库人员操作",
          );
          if (options?.shouldAbort?.()) throw new DomainError("BATCH_CLIENT_DISCONNECTED", "客户端已断开，停止继续过账");
        }
        const actionStaffId = currentIdentity?.staffId ?? null;
        let next: SalesDocument;
        const entryIds: EntityId<"ledger">[] = [];
        if (command.action === "SAVE") {
          requireDomain(!previous || previous.header.status === "DRAFT", "INVALID_STATE", "Only a draft can be edited; approved documents must first be unapproved");
          if (previous && (stored?.stockBasis === "CUTOFF_HISTORY" || needsRetainedSalesApproval(previous))) {
            requireDomain(previous.header.version <= SALES_RETAINED_APPROVAL_MAX_HISTORY, "UNKNOWN_PRICING_FACTS", "Historical sales draft reached maximum retained audit history; approve without further edits");
          }
          validateDraft(command.draft, previous, true, stored?.stockBasis==='CUTOFF_HISTORY', true);
          await rules.assertDraftChange(previous, command.draft, tx, stored?.stockBasis);
          if (previous) requireDomain(command.draft.header.number === previous.header.number,
            "DOCUMENT_NUMBER_MISMATCH", "A saved document keeps its original number");
          else if (tx.assertRuntimeDocumentNumber) await tx.assertRuntimeDocumentNumber({ kind: "SALES", documentId: salesId,
            actorAccountId: command.actor.accountId, number: command.draft.header.number, businessDate: command.draft.header.businessDate });
          next = {
            header: { ...command.draft.header,
              responsibleStaffId: Object.hasOwn(command.draft.header, "responsibleStaffId")
                ? (command.draft.header.responsibleStaffId === null ? null : entityId("staff", command.draft.header.responsibleStaffId as string))
                : (previous?.header.responsibleStaffId ?? null),
              status: "DRAFT", version: previous ? nextVersion(previous.header.version) : version(1),
              createdByAccountId: previous ? previous.header.createdByAccountId : command.actor.accountId,
              createdByStaffId: previous ? previous.header.createdByStaffId ?? null : actionStaffId, approvedByStaffId: null,
              createdHallId: previous ? previous.header.createdHallId : command.actor.hallId,
              createdAt: previous ? previous.header.createdAt : timestamp, updatedAt: timestamp, approvedByAccountId: null, approvedAt: null },
            lines: mergeRetainedLines(previous, command.draft.lines), settlements: command.draft.settlements
          };
        } else {
          requireDomain(previous, "DOCUMENT_NOT_FOUND", "Document does not exist");
          const nextDocumentVersion = nextVersion(previous.header.version);
          if (command.action === "APPROVE") {
            requireDomain(previous.header.status === "DRAFT", "INVALID_STATE", "Only a draft can be approved");
            const mustHaveRetainedHistory = needsRetainedSalesApproval(previous) || stored?.stockBasis === 'CUTOFF_HISTORY';
            let history: SalesRetainedApprovalHistory | undefined;
            if ((mustHaveRetainedHistory || previous.header.version > 1) && tx.getRetainedSalesApprovalHistory) {
              try {
                history = await tx.getRetainedSalesApprovalHistory(salesId, previous.header.version);
              } catch (error) {
                if (mustHaveRetainedHistory || !(error instanceof DomainError) || error.code !== 'UNKNOWN_PRICING_FACTS') throw error;
                history = undefined;
              }
            }
            const retained = history ? certifyRetainedSalesApproval(previous, history, tx)
              ?? (stored?.stockBasis==='CUTOFF_HISTORY' ? await certifyHistoricalReceiveAmountApproval(previous,history,tx) : undefined) : undefined;
            if(stored?.stockBasis==='CUTOFF_HISTORY' && needsRetainedSalesApproval(previous)) {
              requireDomain(history,'UNKNOWN_PRICING_FACTS','Bound historical pricing audit is required');
              assertHistoricalUnknownRowsUnchanged(previous,history);
            }
            const priorApproved = retained ? retainedSalesApprovalSnapshot(retained, previous, tx) : undefined;
            validateDraft({ header: previous.header, lines: previous.lines.filter(line => line.isCurrent), settlements: previous.settlements }, priorApproved ?? previous, retained !== undefined || isHistoricalSignedSale(previous,stored?.stockBasis,tx), stored?.stockBasis === 'CUTOFF_HISTORY');
            if (stored?.stockBasis === 'CUTOFF_HISTORY') {
              if (previous.settlements.length === 0) {
                requireDomain(retained !== undefined, 'HISTORICAL_SETTLEMENT_FACTS_MISSING', 'Historical settlement records are missing; restoring unchanged approval requires original approval evidence, economic edits require actual receive/refund facts');
              } else validateSettlement(previous);
            }
            await rules.assertReferencesAndEconomics(previous, tx, retained, stored?.stockBasis);
            next = { ...previous, header: { ...previous.header, status: "APPROVED", version: nextDocumentVersion, updatedAt: timestamp, approvedByAccountId: command.actor.accountId, approvedByStaffId: actionStaffId, approvedAt: timestamp } };
          } else if (command.action === "UNAPPROVE") {
            requireDomain(previous.header.status === "APPROVED", "INVALID_STATE", "Only an approved document can be unapproved");
            if (stored?.stockBasis === "CUTOFF_HISTORY" || needsRetainedSalesApproval(previous)) {
              requireDomain(previous.header.version <= SALES_RETAINED_APPROVAL_MAX_HISTORY, "UNKNOWN_PRICING_FACTS", "Historical sales reached maximum retained audit history and cannot be unapproved");
            }
            next = { ...previous, header: { ...previous.header, status: "DRAFT", version: nextDocumentVersion, updatedAt: timestamp, approvedByAccountId: null, approvedByStaffId: null, approvedAt: null } };
          } else {
            requireDomain(previous.header.status === "DRAFT", "INVALID_STATE", "Only a saved draft can be voided");
            next = { ...previous, header: { ...previous.header, status: "VOID", version: nextDocumentVersion, updatedAt: timestamp } };
          }
        }
        let priorEvidence: DocumentInventoryPriorEvidence | undefined;
        if (previous && (command.action === "APPROVE" || command.action === "UNAPPROVE")) {
          const entries = await tx.listSalesLedger(salesId);
          if (entries.length > 0 || command.action === "APPROVE") priorEvidence = { kind: "RUNTIME_LEDGER", entries };
          else {
            const anchor = await tx.getDocumentInventoryAnchor?.("SALES", salesId);
            requireDomain(anchor, "MISSING_POSTING_PROVENANCE", "Unapproval needs a complete original runtime posting or real baseline migration anchor");
            priorEvidence = { kind: "BASELINE_ANCHOR", anchor, entries };
          }
        }
        const posting = planDocumentInventoryTransition({ action: command.action, operationId, ...(stored?{stockBasis:stored.stockBasis}:{}), before: previous ? { kind: "SALES", ...previous } : null,
          after: { kind: "SALES", ...next }, ...(priorEvidence === undefined ? {} : { priorEvidence }) });
        if (posting.ledgerIntents.length > 0) {
          await tx.lockBalances?.(posting.touchedKeys);
          const rawTime = now();
          requireDomain(!Number.isNaN(Date.parse(rawTime)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(rawTime), "INVALID_ACTION_TIME", "A real time with timezone is required");
          timestamp = await resolvePostLockTimestamp(tx, posting.touchedKeys, rawTime);
          next = { ...next, header: { ...next.header, updatedAt: timestamp, approvedAt: command.action === "APPROVE" ? timestamp : null } };
          const effects: readonly InventoryLedgerRow[] = posting.ledgerIntents.map(({ intentKey: _intentKey, ...intent }) => ({ ...intent, id: newId("ledger"), postedAt: timestamp }));
          await assertPostingCoverage(tx, effects);
          requireDomain(!options?.shouldAbort?.(), "BATCH_CLIENT_DISCONNECTED", "客户端已断开，停止继续过账");
          for (const entry of effects) { await applyInventoryEntry(tx, entry); entryIds.push(entry.id); }
        } else if (isPostingAction) {
          const rawTime = now();
          requireDomain(!Number.isNaN(Date.parse(rawTime)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(rawTime), "INVALID_ACTION_TIME", "A real time with timezone is required");
          timestamp = rawTime;
          next = { ...next, header: { ...next.header, updatedAt: timestamp, approvedAt: command.action === "APPROVE" ? timestamp : null } };
          requireDomain(!options?.shouldAbort?.(), "BATCH_CLIENT_DISCONNECTED", "客户端已断开，停止继续过账");
        }
        await tx.putRuntimeSales(next);
        await tx.appendAudit({ id: newId("audit"), operationId, actorAccountId: command.actor.accountId, salesId, action: command.action, occurredAt: timestamp,
          ...salesChangeEvidence(previous, next) });
        const result: SalesResult = { operationId, salesId, version: next.header.version, status: next.header.status, ledgerEntryIds: entryIds };
        await tx.insertReceipt({ id: operationId, actorAccountId: command.actor.accountId, requestKey: command.requestKey, requestHash: fingerprint,
          action: command.action, targetSalesId: salesId, status: "COMMITTED", result, completedAt: timestamp });
        return result;
      });
    },
    async receipt(actor, requestKey) {
      return unitOfWork.transaction(async tx => {
        const found = await tx.getReceipt(actor.accountId, requestKey);
        requireDomain(found, "RECEIPT_NOT_FOUND", "Operation receipt is unavailable");
        const stored = await tx.getSales(found.targetSalesId);
        requireDomain(stored, "DOCUMENT_NOT_FOUND", "Operation target is unavailable");
        await authorization.assertAllowed(actor, found.action, stored.document, tx, "RECEIPT");
        return { requestKey: found.requestKey, action: found.action, status: found.status, completedAt: found.completedAt, result: found.result };
      });
    },
  };
}
