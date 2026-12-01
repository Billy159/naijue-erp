import { hasUnchangedHistoricalSettlement, isHistoricalReceiveAmountCorrection, provesHistoricalReceiveAmountSave, retainedSalesApprovalSnapshot } from './sales-retained-approval.ts';
import type { SalesDocument, SalesDraft, SalesLineRow } from "../../domain/src/documents.ts";
import { requireDomain } from "../../domain/src/errors.ts";
import { negateQuantity } from "../../domain/src/values.ts";
import type { EntityId } from "../../domain/src/values.ts";
import type { SalesBusinessRules, SalesTransaction } from "./ports.ts";
import { sameSalesLine, sameSalesSettlement, sameSalesSettlementFacts } from "./sales-change-evidence.ts";
import { createCandidateSalesBusinessRules } from "./sales-business-rules.ts";
import type { ProductSalesPricingFacts, SalesRuleFactResolver } from "./sales-business-rules.ts";

/** Bounded request-local facts, not a form proposal or a cross-request authorization cache. */
export const SALES_NATIVE_FACT_MAX_LINES = 2000;
export const SALES_NATIVE_FACT_QUERY_BATCH_SIZE = 200;
/** Internal transaction mode, not caller data or a grant. SAVE rules require sealed proof before using it. */
export type NativeSalesReferenceMode = "RETAIN_HISTORICAL_UNKNOWN_HALL_SAVE";
export interface NativeSalesReferenceFacts {
  readonly salesId: EntityId<"sales">;
  readonly hall: { readonly id: EntityId<"hall">; readonly enabled: boolean } | null;
  readonly warehouse: { readonly id: EntityId<"warehouse">; readonly hallId: EntityId<"hall">; readonly enabled: boolean };
  readonly customer: { readonly id: EntityId<"customer">; readonly enabled: boolean };
  readonly salesperson: { readonly id: EntityId<"staff">; readonly employmentStatus: string } | null;
  readonly paymentAccounts: readonly { readonly id: EntityId<"paymentAccount">; readonly enabled: boolean;
    readonly methodId: EntityId<"paymentMethod">; readonly methodEnabled: boolean }[];
  readonly skus: readonly { readonly id: EntityId<"sku">; readonly productId: EntityId<"product">; readonly enabled: boolean;
    readonly snapshot: Omit<SalesLineRow["snapshot"], "barcode"> }[];
  readonly products: readonly ProductSalesPricingFacts[];
  readonly barcodes: readonly { readonly raw: string; readonly skuId: EntityId<"sku">; readonly enabled: boolean }[];
  /** Loaded native snapshots only. A caller cannot grant retained status by resending labels. */
  readonly retainedLines: readonly Pick<SalesLineRow, "id" | "skuId" | "snapshot">[];
}
const fields = ["productCode", "productName", "colorName", "fitName", "sizeName", "barcode"] as const;
function resolver(document: SalesDraft | SalesDocument, facts: NativeSalesReferenceFacts, previous?: SalesDocument, owner?:SalesTransaction,
  retainedHallProof?:()=>void, retainedReceiveAmount = false): SalesRuleFactResolver {
  const skus = new Map(facts.skus.map(row => [row.id, row])); const products = new Map(facts.products.map(row => [row.id, row]));
  const accounts = new Map(facts.paymentAccounts.map(row => [row.id, row])); const retained = new Map(facts.retainedLines.map(row => [row.id, row]));
  requireDomain(skus.size === facts.skus.length && products.size === facts.products.length && accounts.size === facts.paymentAccounts.length
    && retained.size === facts.retainedLines.length, "INVALID_NATIVE_SALES_FACTS", "Repeated native fact identities are not accepted");
  return {
    sku: id => skus.get(id), productPricing: id => products.get(id),
    assertDocumentReferences(proposed) {
      const h = proposed.header;
      const retainedHall = retainedHallProof !== undefined && previous !== undefined && h.hallId === previous.header.hallId && h.warehouseId === previous.header.warehouseId;
      if (retainedHall) retainedHallProof!();
      requireDomain(h.id === document.header.id && h.id === facts.salesId && (h.hallId === null ? retainedHall && facts.hall === null : h.hallId === facts.hall?.id && facts.hall.enabled === true)
        && h.warehouseId === facts.warehouse.id && facts.warehouse.enabled === true && (retainedHall || facts.warehouse.hallId === h.hallId)
        && h.customerId === facts.customer.id && facts.customer.enabled === true,
      "SALES_REFERENCE_UNAVAILABLE", "Native sales hall, same-hall warehouse and customer must remain enabled");
      requireDomain(h.salespersonId === null ? facts.salesperson === null
        : facts.salesperson?.id === h.salespersonId && facts.salesperson.employmentStatus === "在职",
      "SALES_REFERENCE_UNAVAILABLE", "Optional native staff must remain in employment; no invented role or staff-hall restriction");
      for (const settlement of proposed.settlements) {
        const account = accounts.get(settlement.paymentAccountId);
        requireDomain(account?.enabled === true && account.methodEnabled === true,
          "SALES_REFERENCE_UNAVAILABLE", "Settlement account and its actual method must remain enabled");
        const untouchedUnknown = settlement.paymentMethodId === null && (previous?.settlements.some(old => old.id === settlement.id && sameSalesSettlementFacts(old, settlement)) || hasUnchangedHistoricalSettlement(document,settlement.id,owner));
        requireDomain(untouchedUnknown || retainedReceiveAmount || (settlement.paymentMethodId !== null && settlement.paymentMethodId === account.methodId),
          "SETTLEMENT_METHOD_MISMATCH", "Selected payment-method identity must match the locked account actual method");
      }
      for (const line of proposed.lines.filter(row => row.isCurrent)) {
        const current = skus.get(line.skuId); requireDomain(current?.enabled === true, "SKU_UNAVAILABLE", "Current formal SKU facts are unavailable");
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
/** A stored cutoff tag alone cannot certify an exceptional hall relationship.
 * The existing same-client sealed migration reader binds original source facts.
 * Permission remains a separate mandatory check against the sales hall itself. */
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
/** Explicit opt-in economics/reference provider. Command action/reference scope
 * authorization remains separate and mandatory. No host, readiness or facts default. */
export function createNativeTransactionSalesBusinessRules(): SalesBusinessRules {
  return Object.freeze<SalesBusinessRules>({
    async assertDraftChange(previous, draft, tx, stockBasis) {
      // A NULL hall is not a current reference. Only the exact locked historical
      // draft may retain it, with its original rows/economics and sealed source.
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
        await createCandidateSalesBusinessRules(resolver(draft, current, previous, tx, hallProof)).assertDraftChange(previous, draft, tx, stockBasis);
        return;
      }
      const current = await facts(tx, draft);
      // New/changed selection requires an actual staff reference; untouched
      // unknown originals survive a common ordinary metadata edit.
      requireDomain(draft.header.salespersonId !== null || (previous !== undefined && previous.header.salespersonId === draft.header.salespersonId), "SALES_REFERENCE_UNAVAILABLE", "Select an actual in-employment salesperson for a new sales SAVE");
      const hallProof=await historicalHallProof(previous,draft,current,tx,stockBasis);
      const soleReceipt=draft.settlements[0];
      const currentMethod=current.paymentAccounts.find(account=>account.id===soleReceipt?.paymentAccountId)?.methodId;
      const retainedReceiveAmount=stockBasis==='CUTOFF_HISTORY'&&previous!==undefined&&tx!==undefined&&soleReceipt!==undefined
        && currentMethod!==undefined&&currentMethod!==soleReceipt.paymentMethodId
        && await provesHistoricalReceiveAmountSave(previous,draft,tx);
      await createCandidateSalesBusinessRules(resolver(draft, current, previous, tx, hallProof, retainedReceiveAmount)).assertDraftChange(previous, draft, tx, stockBasis);
    },
    async assertReferencesAndEconomics(document, tx, retained, stockBasis) {
      const priorApproved = retained ? retainedSalesApprovalSnapshot(retained, document, tx) : undefined;
      const current = await facts(tx, document), previous=stockBasis === 'CUTOFF_HISTORY' ? document : priorApproved;
      const hallProof=await historicalHallProof(previous,document,current,tx,stockBasis);
      const retainedReceiveAmount=stockBasis==='CUTOFF_HISTORY'&&priorApproved!==undefined&&isHistoricalReceiveAmountCorrection(priorApproved,document);
      await createCandidateSalesBusinessRules(resolver(document, current, previous,tx,hallProof,retainedReceiveAmount)).assertReferencesAndEconomics(document, tx, retained, stockBasis);
    },
    inventoryDelta(document, line) {
      requireDomain(line.quantity !== 0n, "INVALID_SALES_QUANTITY", "Stock effect follows validated signed business quantity");
      return negateQuantity(line.quantity);
    }
  });
}
