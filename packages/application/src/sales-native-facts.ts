import { hasUnchangedHistoricalSettlement, isHistoricalReceiveAmountCorrection, provesHistoricalReceiveAmountSave, retainedSalesApprovalSnapshot } from './sales-retained-approval.ts';
import type { SalesDocument, SalesDraft, SalesLineRow } from "../../domain/src/documents.ts";
import { requireDomain } from "../../domain/src/errors.ts";
import type { EntityId, MinorAmount } from "../../domain/src/values.ts";
import type { CustomerPriceTier } from "./customer-pricing.ts";
import type { SalesBusinessRules, SalesTransaction } from "./ports.ts";
import { sameSalesLine, sameSalesSettlement, sameSalesSettlementFacts } from "./sales-change-evidence.ts";
import { createCandidateSalesBusinessRules } from "./sales-business-rules.ts";
import type { ProductSalesPricingFacts, SalesRuleFactResolver } from "./sales-business-rules.ts";

export const SALES_NATIVE_FACT_MAX_LINES = 2000;
export const SALES_NATIVE_FACT_QUERY_BATCH_SIZE = 200;
export type NativeSalesReferenceMode = "RETAIN_HISTORICAL_UNKNOWN_HALL_SAVE";
export interface NativeSalesReferenceFacts {
  readonly salesId: EntityId<"sales">;
  readonly actorRole?: "ADMIN" | "WAREHOUSE" | "FINANCE" | "SALESPERSON";
  readonly actorHasFinanceRole?: boolean;
  readonly hall: { readonly id: EntityId<"hall">; readonly enabled: boolean; readonly defaultCustomerId?: EntityId<"customer"> | null } | null;
  readonly warehouse: { readonly id: EntityId<"warehouse">; readonly hallId: EntityId<"hall">; readonly enabled: boolean };
  readonly customer: { readonly id: EntityId<"customer">; readonly enabled: boolean; readonly priceTier?: CustomerPriceTier; readonly creditLimit?: MinorAmount | null; readonly existingBalance?: MinorAmount };
  readonly salesperson: { readonly id: EntityId<"staff">; readonly employmentStatus: string } | null;
  readonly paymentAccounts: readonly { readonly id: EntityId<"paymentAccount">; readonly enabled: boolean;
    readonly methodId: EntityId<"paymentMethod">; readonly methodEnabled: boolean }[];
  readonly skus: readonly { readonly id: EntityId<"sku">; readonly productId: EntityId<"product">; readonly enabled: boolean;
    readonly snapshot: Omit<SalesLineRow["snapshot"], "barcode"> }[];
  readonly products: readonly ProductSalesPricingFacts[];
  readonly barcodes: readonly { readonly raw: string; readonly skuId: EntityId<"sku">; readonly enabled: boolean }[];
  readonly retainedLines: readonly Pick<SalesLineRow, "id" | "skuId" | "snapshot">[];
}
const fields = ["productCode", "productName", "colorName", "fitName", "sizeName", "barcode"] as const;
function resolver(document: SalesDraft | SalesDocument, facts: NativeSalesReferenceFacts, previous?: SalesDocument, owner?:SalesTransaction,
  retainedHallProof?:()=>void, retainedReceiveAmount = false, priorApproved?: SalesDocument, enforceSalespersonDefaultCustomer = false, historical = false, isApproval = false): SalesRuleFactResolver {
  const skus = new Map(facts.skus.map(row => [row.id, row])); const products = new Map(facts.products.map(row => [row.id, row]));
  const accounts = new Map(facts.paymentAccounts.map(row => [row.id, row])); const retained = new Map(facts.retainedLines.map(row => [row.id, row]));
  requireDomain(skus.size === facts.skus.length && products.size === facts.products.length && accounts.size === facts.paymentAccounts.length
    && retained.size === facts.retainedLines.length, "INVALID_NATIVE_SALES_FACTS", "Repeated native fact identities are not accepted");
  const isRestrictedSalesperson = facts.actorRole === "SALESPERSON" && facts.actorHasFinanceRole !== true;
  return {
    sku: id => skus.get(id), productPricing: id => products.get(id),
    enforceMinimumPriceOnApprove: isRestrictedSalesperson || facts.actorRole === undefined,
    forbidGiftAndZeroPriceOnApprove: isRestrictedSalesperson,
    assertDocumentReferences(proposed) {
      const h = proposed.header;
      const retainedHall = retainedHallProof !== undefined && previous !== undefined && h.hallId === previous.header.hallId && h.warehouseId === previous.header.warehouseId;
      if (retainedHall) retainedHallProof!();
      const unchangedApprovedCustomer = priorApproved !== undefined && h.customerId === priorApproved.header.customerId;
      const unchangedApprovedSalesperson = priorApproved !== undefined && h.salespersonId === priorApproved.header.salespersonId;
      requireDomain(h.id === document.header.id && h.id === facts.salesId && (h.hallId === null ? retainedHall && facts.hall === null : h.hallId === facts.hall?.id && facts.hall.enabled === true)
        && h.warehouseId === facts.warehouse.id && facts.warehouse.enabled === true && (retainedHall || facts.warehouse.hallId === h.hallId)
        && h.customerId === facts.customer.id && (facts.customer.enabled === true || unchangedApprovedCustomer),
      "SALES_REFERENCE_UNAVAILABLE", "Native sales hall, same-hall warehouse and customer must remain enabled");
      const unchangedDraftHallCustomer = previous !== undefined && h.hallId === previous.header.hallId && h.customerId === previous.header.customerId;
      if (enforceSalespersonDefaultCustomer && !unchangedDraftHallCustomer && facts.actorRole === "SALESPERSON" && facts.hall !== null && facts.hall.defaultCustomerId !== undefined) {
        requireDomain(facts.hall.defaultCustomerId !== null && h.customerId === facts.hall.defaultCustomerId,
          "SALES_REFERENCE_UNAVAILABLE", "Salespeople may only save or approve sales for the selected hall's default retail customer");
      }
      requireDomain(h.salespersonId === null ? facts.salesperson === null
        : facts.salesperson?.id === h.salespersonId && (facts.salesperson.employmentStatus === "在职" || unchangedApprovedSalesperson),
      "SALES_REFERENCE_UNAVAILABLE", "Optional native staff must remain in employment; no invented role or staff-hall restriction");
      const unchangedApprovedSettlements = priorApproved !== undefined && proposed.settlements.length === priorApproved.settlements.length
        && proposed.settlements.every((row, index) => sameSalesSettlementFacts(priorApproved.settlements[index]!, row));
      if (!historical && !retainedHall && !unchangedApprovedSettlements) {
        const nonzeroSettlements = proposed.settlements.filter(row => row.amount > 0n);
        const hasReceive = nonzeroSettlements.some(row => row.direction === "RECEIVE");
        const hasRefund = nonzeroSettlements.some(row => row.direction === "REFUND");
        requireDomain(!(hasReceive && hasRefund), "INVALID_SETTLEMENT", "同一张销货单禁止同时混填收款与退款账户");
        if (isApproval || previous === undefined || facts.actorRole === "SALESPERSON") {
          if (proposed.header.netDue > 0n) {
            requireDomain(!hasRefund, "INVALID_SETTLEMENT", "应收净额为正数的单据不能填写退款结算");
          } else if (proposed.header.netDue < 0n) {
            requireDomain(!hasReceive, "INVALID_SETTLEMENT", "应退净额为负数的单据不能填写收款结算");
          } else {
            requireDomain(nonzeroSettlements.length === 0, "INVALID_SETTLEMENT", "应收净额为 0 的单据不能填写收退款金额");
          }
        }
        if (facts.actorRole === "SALESPERSON" && facts.actorHasFinanceRole !== true) {
          const settledNet = proposed.settlements.reduce((sum, row) => sum + (row.direction === "RECEIVE" ? row.amount : -row.amount), 0n);
          if (proposed.header.netDue !== 0n) {
            requireDomain(
              proposed.settlements.length > 0 && proposed.settlements.every(row => row.amount > 0n) && settledNet === proposed.header.netDue,
              "INVALID_SETTLEMENT",
              "营业员开具散客单必须全额结清，实收或实退合计须等于单据应收净额",
            );
          } else {
            requireDomain(proposed.settlements.every(row => row.amount === 0n), "INVALID_SETTLEMENT", "零净额换货单无需填写收退款金额");
          }
        }
      }
      for (const settlement of proposed.settlements) {
        const account = accounts.get(settlement.paymentAccountId);
        const unchangedApprovedAccount = priorApproved !== undefined && priorApproved.settlements.some(old => old.paymentAccountId === settlement.paymentAccountId);
        requireDomain(account !== undefined && ((account.enabled === true && account.methodEnabled === true) || unchangedApprovedAccount),
          "SALES_REFERENCE_UNAVAILABLE", "Settlement account and its actual method must remain enabled");
        const untouchedUnknown = settlement.paymentMethodId === null && (previous?.settlements.some(old => old.id === settlement.id && sameSalesSettlementFacts(old, settlement)) || hasUnchangedHistoricalSettlement(document,settlement.id,owner));
        const unchangedApprovedSettlement = priorApproved !== undefined && priorApproved.settlements.some(old => old.id === settlement.id && sameSalesSettlementFacts(old, settlement));
        requireDomain(untouchedUnknown || unchangedApprovedSettlement || retainedReceiveAmount || (settlement.paymentMethodId !== null && settlement.paymentMethodId === account.methodId),
          "SETTLEMENT_METHOD_MISMATCH", "Selected payment-method identity must match the locked account actual method");
      }
      for (const line of proposed.lines.filter(row => row.isCurrent)) {
        const current = skus.get(line.skuId);
        const unchangedApprovedSku = priorApproved !== undefined && priorApproved.lines.some(old => old.isCurrent && old.skuId === line.skuId);
        requireDomain(current !== undefined && (current.enabled === true || unchangedApprovedSku), "SKU_UNAVAILABLE", "Current formal SKU facts are unavailable");
        const old = retained.get(line.id);
        if (old?.skuId === line.skuId && fields.every(key => old.snapshot[key] === line.snapshot[key])) continue;
        requireDomain(fields.filter(key => key !== "barcode").every(key => line.snapshot[key] === current.snapshot[key as keyof typeof current.snapshot]),
          "SALES_SNAPSHOT_MISMATCH", "New or replaced snapshot labels must match the selected native SKU");
        requireDomain(line.snapshot.barcode === null || facts.barcodes.some(binding => binding.raw === line.snapshot.barcode && binding.skuId === line.skuId && binding.enabled),
          "BARCODE_UNAVAILABLE", "An observed raw barcode must have its current enabled canonical SKU binding");
      }
    }
  };
}
async function facts(tx: SalesTransaction | undefined, document: SalesDraft | SalesDocument, mode?: NativeSalesReferenceMode): Promise<NativeSalesReferenceFacts> {
  requireDomain(tx && typeof tx.getCurrentSalesReferenceFacts === "function", "NATIVE_CATALOGUE_FACTS_UNAVAILABLE",
    "Native sales rules require complete trusted facts from the original command transaction");
  return tx.getCurrentSalesReferenceFacts(document, mode);
}
async function historicalHallProof(previous:SalesDocument|undefined, proposed:SalesDraft|SalesDocument, current:NativeSalesReferenceFacts | undefined,
  tx:SalesTransaction|undefined, stockBasis:'CUTOFF_HISTORY'|'RUNTIME_LEDGER'|undefined):Promise<(()=>void)|undefined> {
  const h=proposed.header;
  if(h.hallId!==null&&h.hallId===current?.warehouse.hallId)return undefined;
  if(stockBasis!=='CUTOFF_HISTORY'||!previous||h.hallId!==previous.header.hallId||h.warehouseId!==previous.header.warehouseId)return undefined;
  requireDomain(tx?.getRetainedSalesApprovalHistory,'HISTORICAL_HALL_PROVENANCE_REQUIRED','Exceptional historical hall requires the original transaction migration evidence');
  const history=await tx.getRetainedSalesApprovalHistory(previous.header.id,previous.header.version,true);
  history.assertCurrent();const origin=history.migrationOrigin;
  requireDomain(origin&&origin.header.id===previous.header.id&&origin.header.hallId===h.hallId&&origin.header.warehouseId===h.warehouseId,
    'HISTORICAL_HALL_PROVENANCE_REQUIRED','Unknown or cross-hall sales references must match the sealed source document');
  return ()=>history.assertCurrent();
}
export function createNativeTransactionSalesBusinessRules(): SalesBusinessRules {
  return Object.freeze<SalesBusinessRules>({
    async assertDraftChange(previous, draft, tx, stockBasis) {
      if (draft.header.hallId === null) {
        const h = draft.header, old = previous?.header;
        const lockedFields = ["id", "number", "businessType", "hallId", "warehouseId", "customerId", "salespersonId", "grossAmount", "orderDiscount", "netDue"] as const;
        requireDomain(stockBasis === "CUTOFF_HISTORY" && previous && old?.status === "DRAFT"
          && lockedFields.every(field => h[field] === old[field])
          && (h.responsibleStaffId === undefined || h.responsibleStaffId === old.responsibleStaffId),
          "SALES_REFERENCE_UNAVAILABLE", "An unknown historical sales hall permits only an unchanged reference set and metadata edits");
        const oldLines = new Map(previous.lines.filter(line => line.isCurrent).map(line => [line.id, line]));
        const oldSettlements = new Map(previous.settlements.map(row => [row.id, row]));
        requireDomain(draft.lines.length === oldLines.size && draft.lines.every(line => {
          const prior = oldLines.get(line.id); return prior !== undefined && sameSalesLine(prior, line) && oldLines.delete(line.id);
        }) && draft.settlements.length === oldSettlements.size && draft.settlements.every(row => {
          const prior = oldSettlements.get(row.id); return prior !== undefined && sameSalesSettlement(prior, row) && oldSettlements.delete(row.id);
        }), "SALES_REFERENCE_UNAVAILABLE", "Unknown historical hall requires exact retained lines and settlements");
        const hallProof = await historicalHallProof(previous, draft, undefined, tx, stockBasis);
        requireDomain(hallProof, "HISTORICAL_HALL_PROVENANCE_REQUIRED", "A retained unknown hall needs an exact sealed migration origin");
        const current = await facts(tx, draft, "RETAIN_HISTORICAL_UNKNOWN_HALL_SAVE");
        await createCandidateSalesBusinessRules(resolver(draft, current, previous, tx, hallProof, false, undefined, false, true)).assertDraftChange(previous, draft, tx, stockBasis);
        return;
      }
      const current = await facts(tx, draft);
      requireDomain(draft.header.salespersonId !== null || (previous !== undefined && previous.header.salespersonId === draft.header.salespersonId), "SALES_REFERENCE_UNAVAILABLE", "Select an actual in-employment salesperson for a new sales SAVE");
      const hallProof=await historicalHallProof(previous,draft,current,tx,stockBasis);
      const soleReceipt=draft.settlements[0];
      const currentMethod=current.paymentAccounts.find(account=>account.id===soleReceipt?.paymentAccountId)?.methodId;
      const retainedReceiveAmount=stockBasis==='CUTOFF_HISTORY'&&previous!==undefined&&tx!==undefined&&soleReceipt!==undefined
        && currentMethod!==undefined&&currentMethod!==soleReceipt.paymentMethodId
        && await provesHistoricalReceiveAmountSave(previous,draft,tx);
      await createCandidateSalesBusinessRules(resolver(draft, current, previous, tx, hallProof, retainedReceiveAmount, undefined, true, stockBasis === "CUTOFF_HISTORY")).assertDraftChange(previous, draft, tx, stockBasis);
    },
    async assertReferencesAndEconomics(document, tx, retained, stockBasis) {
      const priorApproved = retained ? retainedSalesApprovalSnapshot(retained, document, tx) : undefined;
      const current = await facts(tx, document), previous=stockBasis === 'CUTOFF_HISTORY' ? document : priorApproved;
      const hallProof=await historicalHallProof(previous,document,current,tx,stockBasis);
      const retainedReceiveAmount=stockBasis==='CUTOFF_HISTORY'&&priorApproved!==undefined&&isHistoricalReceiveAmountCorrection(priorApproved,document);
      await createCandidateSalesBusinessRules(resolver(document, current, previous,tx,hallProof,retainedReceiveAmount,priorApproved,false,stockBasis === "CUTOFF_HISTORY",true)).assertReferencesAndEconomics(document, tx, retained, stockBasis);
    }
  });
}
