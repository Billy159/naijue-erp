import { isHistoricalReceiveAmountCorrection, loadHistoricalSaleOrigin, isHistoricalSignedSale } from './sales-retained-approval.ts';
import { preservesHistoricalSignedSale, allocateCurrentSalesDiscount, sameSalesLinePricingFacts } from "./sales-business-rules.ts";
import { DOCUMENT_PREPARE_MAX_REQUEST_BYTES, DOCUMENT_PREPARE_MAX_LINES, DOCUMENT_PREPARE_MAX_NOTE_LENGTH, documentJsonByteLength, documentPreparedDraftFitsSaveBudget } from "./document-payload-budget.ts";
import type { SalesDocument, SalesDraft, SalesLineRow } from "../../domain/src/documents.ts";
import { requireDomain } from "../../domain/src/errors.ts";
import { discountUnitPrice } from "../../domain/src/sales-money.ts";
import { businessDate, decimalToMinor, entityId, minorAmount, multiplyMoney, quantity } from "../../domain/src/values.ts";
import type { ActorContext, SalesDependencies, SalesBusinessRules, SalesTransaction } from "./ports.ts";
import { createNativeTransactionSalesBusinessRules } from "./sales-native-facts.ts";
import { sourceConfirmedCreateDocumentNumber } from "./runtime-document-number.ts";
import { parseDocumentSkuSelection } from './document-specification.ts';
import type { DocumentSkuSelection } from './document-specification.ts';
import type { StoredSales } from './ports.ts';
import type { EntityId } from '../../domain/src/values.ts';

export function isRetiredSalesExchange(document: SalesDocument | undefined): boolean {
  return document?.header.businessType === "EXCHANGE"
    || (document?.header.businessType === "RETURN" && document.lines.some(line => line.isCurrent && line.quantity > 0n));
}
export function assertActiveSalesWrite(businessType: SalesDraft["header"]["businessType"], lines: readonly { readonly quantity: bigint | string }[], previous?: SalesDocument, historicalSigned = false): void {
  const qty = (line: { readonly quantity: bigint | string }) => typeof line.quantity === "string" ? quantity(line.quantity) : line.quantity;
  requireDomain(!isRetiredSalesExchange(previous) && businessType !== "EXCHANGE"
    && (businessType !== "RETURN" || lines.every(line => qty(line) < 0n))
    && (historicalSigned || businessType !== "SALE" || lines.some(line => qty(line) > 0n)),
    "INVALID_BUSINESS_TYPE", "销货单至少需包含一条正数销售明细，纯退货请使用销售退货单");
}
export interface NativeSalesCreateProposal {
  readonly businessType: "SALE" | "RETURN" | "EXCHANGE"; readonly businessDate: string; readonly note: string | null;
  readonly hallId: string; readonly customerId: string; readonly salespersonId: string | null; readonly warehouseId: string;
  readonly orderDiscount: string;
  readonly lines: readonly { readonly skuId: string; readonly quantity: string; readonly dealPrice: string | null;
    readonly pricingRule: "UNIT_PRICE" | "DISCOUNT"; readonly discountTenths: number | null;
    readonly isGift: boolean; readonly zeroConfirmed: boolean }[];
  readonly settlements: readonly { readonly paymentAccountId: string; readonly paymentMethodId: string;
    readonly direction: "RECEIVE" | "REFUND"; readonly amount: string }[];
}
export interface NativeSalesExistingProposal extends Omit<NativeSalesCreateProposal, "lines" | "settlements" | "hallId"> {
  readonly hallId: string | null; readonly salesId: string; readonly expectedVersion: number;
  readonly lines: readonly (Omit<NativeSalesCreateProposal["lines"][number],"pricingRule"|"isGift"|"zeroConfirmed"> & { readonly existingLineId: string | null; readonly pricingRule:"UNIT_PRICE"|"DISCOUNT"|null; readonly isGift:boolean|null; readonly zeroConfirmed:boolean|null })[];
  readonly settlements: readonly (Omit<NativeSalesCreateProposal["settlements"][number], "paymentMethodId"> & { readonly existingSettlementId: string | null; readonly paymentMethodId: string | null })[];
}
export interface NativeSalesSaveProposal extends Omit<NativeSalesCreateProposal,'lines'|'settlements'|'hallId'> {
  readonly hallId: string | null; readonly salesId:string|null; readonly responsibleStaffId?: string | null;
  readonly lines:readonly (DocumentSkuSelection & Omit<NativeSalesExistingProposal['lines'][number],'skuId'>)[];
  readonly settlements:NativeSalesExistingProposal['settlements'];
}
export const NATIVE_DOCUMENT_PREPARE_MAX_LINES = DOCUMENT_PREPARE_MAX_LINES;
function money(value: unknown) {
  requireDomain(typeof value === "string" && value.length <= 19 && /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value), "INVALID_MONEY", "Exact nonnegative yuan text required");
  return decimalToMinor(value, { scale: 2, maxAbsMinor: 999999999999999999n });
}
export function createNativeManualSalesBusinessRules(): SalesBusinessRules {
  const native = createNativeTransactionSalesBusinessRules();
  return Object.freeze({
    async assertDraftChange(previous, draft, tx, stockBasis) {
      await native.assertDraftChange(previous, draft, tx, stockBasis);
      const prior = new Map((previous?.lines ?? []).map(row => [row.id, row]));
      const keys = ["productCode", "productName", "colorName", "fitName", "sizeName", "barcode"] as const;
      const changed = draft.lines.filter(row => row.isCurrent && !(prior.get(row.id)?.skuId === row.skuId
        && prior.get(row.id)!.referencePrice === row.referencePrice && keys.every(key => prior.get(row.id)!.snapshot[key] === row.snapshot[key])));
      if (changed.length === 0) return;
      requireDomain(tx?.getCurrentSalesSnapshots && tx.getCurrentSalesReferenceFacts, "NATIVE_CATALOGUE_FACTS_UNAVAILABLE", "Original transaction native snapshots required");
      const snapshots = await tx.getCurrentSalesSnapshots(changed.map(row => row.skuId));
      const facts = await tx.getCurrentSalesReferenceFacts(draft);
      for (const row of changed) {
        const snapshot = snapshots.get(row.skuId), sku = facts.skus.find(sku => sku.id === row.skuId);
        const product = sku && facts.products.find(product => product.id === sku.productId);
        requireDomain(snapshot && keys.every(key => snapshot[key] === row.snapshot[key]), "SALES_SNAPSHOT_MISMATCH", "Manual sales requires current MAIN snapshot");
        requireDomain(product && product.referencePrice === row.referencePrice, "SALES_SNAPSHOT_MISMATCH", "New line reference snapshot must match current product price");
      }
    },
    assertReferencesAndEconomics: native.assertReferencesAndEconomics
  } satisfies SalesBusinessRules);
}

const manualSalesRules = createNativeManualSalesBusinessRules();
export const ordinarySalesRules: SalesBusinessRules = manualSalesRules;

async function assertPreparedDraft(dependencies: SalesDependencies, ...args: Parameters<SalesBusinessRules["assertDraftChange"]>) {
  await manualSalesRules.assertDraftChange(...args);
  const rules = dependencies.rules;
  if (rules !== ordinarySalesRules) await rules.assertDraftChange(...args);
}

function existingData(input: unknown, keys: readonly string[]): Record<string, unknown> {
  requireDomain(input !== null && typeof input === "object" && Object.getPrototypeOf(input) === Object.prototype
    && Object.keys(input).length === keys.length, "INVALID_HTTP_INPUT", "Exact existing sales proposal required");
  const src = input as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    requireDomain(Object.hasOwn(src, key), "INVALID_HTTP_INPUT", "Own proposal data properties required");
    result[key] = src[key];
  }
  return result;
}
function existingArray(input: unknown, minimum: number, maximum: number): unknown[] {
  requireDomain(Array.isArray(input) && Object.getPrototypeOf(input) === Array.prototype && input.length >= minimum && input.length <= maximum,
    "INVALID_HTTP_INPUT", "Bounded dense proposal array required");
  return Array.from({ length: input.length }, (_, i) => {
    requireDomain(Object.hasOwn(input, i), "INVALID_HTTP_INPUT", "Own array values required");
    return input[i];
  });
}
/** Separate closed successor parser; the original CREATE parser/hash is untouched. */
export function parseNativeSalesSaveProposal(input:unknown):NativeSalesSaveProposal {
  const extraKeys = input !== null && typeof input === 'object' && Object.hasOwn(input, 'responsibleStaffId') ? ['responsibleStaffId'] : [];
  const p=existingData(input,['salesId','businessType','businessDate','note','hallId','customerId','salespersonId','warehouseId','orderDiscount','lines','settlements',...extraKeys]);
  requireDomain(p.businessType==='SALE'||p.businessType==='RETURN'||p.businessType==='EXCHANGE','INVALID_HTTP_INPUT','Explicit sales type required');
  requireDomain(p.salesId===null||typeof p.salesId==='string','INVALID_HTTP_INPUT','Actual target or explicit new target required');
  requireDomain(p.note===null||typeof p.note==='string'&&p.note.length<=DOCUMENT_PREPARE_MAX_NOTE_LENGTH,'INVALID_HTTP_INPUT','Bounded note required');
  const responsibleField = extraKeys.length > 0
    ? { responsibleStaffId: p.responsibleStaffId === null ? null : entityId('staff', (requireDomain(typeof p.responsibleStaffId === 'string', 'INVALID_HTTP_INPUT', 'Actual responsible staff or null required'), p.responsibleStaffId)) }
    : {};
  const lines=existingArray(p.lines,1,DOCUMENT_PREPARE_MAX_LINES).map(value=>{
    requireDomain(value!==null&&typeof value==='object','INVALID_HTTP_INPUT','Actual line required');
    const which=Object.hasOwn(value,'skuId')?'skuId':'spec';
    const l=existingData(value,['existingLineId',which,'quantity','dealPrice','pricingRule','discountTenths','isGift','zeroConfirmed']);
    requireDomain(typeof l.quantity==='string'&&quantity(l.quantity)!==0n,'INVALID_SALES_QUANTITY','Actual signed quantity required');
    const retainedUnknown=typeof l.dealPrice==='string'&&(l.pricingRule===null||l.isGift===null||l.zeroConfirmed===null);
    requireDomain(retainedUnknown || typeof l.isGift==='boolean'&&typeof l.zeroConfirmed==='boolean','UNKNOWN_PRICING_FACTS','Actual pricing intent required');
    requireDomain(retainedUnknown || (l.pricingRule==='UNIT_PRICE'?l.discountTenths===null&&(l.isGift||typeof l.dealPrice==='string'):
      l.pricingRule==='DISCOUNT'&&(l.dealPrice===null||typeof l.dealPrice==='string')&&typeof l.discountTenths==='number'&&Number.isInteger(l.discountTenths)&&l.discountTenths>=0&&l.discountTenths<=100),'INVALID_LINE_DISCOUNT','Unambiguous pricing intent required');
    requireDomain((l.pricingRule===null||l.pricingRule==='UNIT_PRICE'||l.pricingRule==='DISCOUNT')&&(l.isGift===null||typeof l.isGift==='boolean')&&(l.zeroConfirmed===null||typeof l.zeroConfirmed==='boolean')&&(l.discountTenths===null||typeof l.discountTenths==='number'&&Number.isInteger(l.discountTenths)&&l.discountTenths>=0&&l.discountTenths<=100),'INVALID_HTTP_INPUT','Exact retained pricing scalars required');
    if(l.dealPrice!==null)money(l.dealPrice);
    return {...parseDocumentSkuSelection({[which]:l[which]}),existingLineId:l.existingLineId===null?null:entityId('salesLine',l.existingLineId as string),
      quantity:l.quantity,dealPrice:l.dealPrice as string|null,pricingRule:l.pricingRule as 'UNIT_PRICE'|'DISCOUNT'|null,discountTenths:l.discountTenths as number|null,isGift:l.isGift as boolean|null,zeroConfirmed:l.zeroConfirmed as boolean|null};
  });
  const settlements=existingArray(p.settlements,0,DOCUMENT_PREPARE_MAX_LINES).map(value=>{
    const s=existingData(value,['existingSettlementId','paymentAccountId','paymentMethodId','direction','amount']);
    requireDomain(s.direction==='RECEIVE'||s.direction==='REFUND','INVALID_SETTLEMENT','Actual settlement direction required');
    return {existingSettlementId:s.existingSettlementId===null?null:entityId('settlement',s.existingSettlementId as string),paymentAccountId:entityId('paymentAccount',s.paymentAccountId as string),
      paymentMethodId:s.paymentMethodId===null && s.existingSettlementId!==null && p.salesId!==null?null:entityId('paymentMethod',s.paymentMethodId as string),direction:s.direction as 'RECEIVE'|'REFUND',amount:(money(s.amount),s.amount as string)};
  });
  const proposal:NativeSalesSaveProposal={salesId:p.salesId===null?null:entityId('sales',p.salesId as string),businessType:p.businessType,businessDate:businessDate(p.businessDate as string),
    note:p.note as string|null,hallId:p.hallId===null&&p.salesId!==null?null:entityId('hall',p.hallId as string),customerId:entityId('customer',p.customerId as string),salespersonId:p.salespersonId===null?null:entityId('staff',p.salespersonId as string),
    warehouseId:entityId('warehouse',p.warehouseId as string),orderDiscount:(money(p.orderDiscount),p.orderDiscount as string),...responsibleField,lines,settlements};
  requireDomain(proposal.salesId!==null||lines.every(l=>l.existingLineId===null)&&settlements.every(s=>s.existingSettlementId===null),'INVALID_HTTP_INPUT','New document cannot adopt old rows');
  requireDomain(proposal.businessType==='SALE'||money(proposal.orderDiscount)===0n,'INDEPENDENT_RETURN_DISCOUNT','Independent return/exchange whole discount must be zero');
  requireDomain(documentJsonByteLength(proposal)<=DOCUMENT_PREPARE_MAX_REQUEST_BYTES,'SALES_PAYLOAD_TOO_LARGE','Bounded proposal required');return proposal;
}

// SKU/spec identity is resolved and checked by the caller; compare only shared row facts.
function unchangedProposalLine(row: Omit<NativeSalesExistingProposal['lines'][number], 'skuId'>, old: SalesLineRow): boolean {
 return row.existingLineId===old.id && quantity(row.quantity)===old.quantity && row.dealPrice!==null && money(row.dealPrice)===old.dealPrice && row.pricingRule===old.pricingRule && row.discountTenths===old.discountTenths && row.zeroConfirmed===old.zeroConfirmed && row.isGift===old.isGift;
}

function retainedHistoricalProposal(proposal:NativeSalesSaveProposal,stored:StoredSales|undefined,skuIds:readonly string[]):SalesDraft|undefined {
 const previous=stored?.document;
 if(stored?.stockBasis!=='CUTOFF_HISTORY'||!previous||previous.header.businessType!=='SALE')return undefined;
 const signed=previous.lines.some(l=>l.isCurrent&&l.quantity<0n);
 const firstReversal=previous.header.status==='DRAFT'&&previous.header.version>=2;
 if(!signed&&!firstReversal)return undefined;
 const old=previous.lines.filter(l=>l.isCurrent);
 if(proposal.lines.length!==old.length||proposal.settlements.length!==previous.settlements.length)return undefined;
 if(!proposal.lines.every((r,i)=>{const l=old[i]!;return r.existingLineId===l.id&&skuIds[i]===l.skuId&&quantity(r.quantity)===l.quantity&&r.dealPrice!==null&&money(r.dealPrice)===l.dealPrice&&r.pricingRule===l.pricingRule&&r.discountTenths===l.discountTenths&&r.isGift===l.isGift&&r.zeroConfirmed===l.zeroConfirmed;}))return undefined;
 if(!proposal.settlements.every((r,i)=>{const l=previous.settlements[i]!;return r.existingSettlementId===l.id&&r.paymentAccountId===l.paymentAccountId&&r.paymentMethodId===l.paymentMethodId&&r.direction===l.direction;}))return undefined;
 const settlements=previous.settlements.map((row,index)=>({...row,amount:money(proposal.settlements[index]!.amount)}));
 const responsible = Object.hasOwn(proposal, 'responsibleStaffId')
   ? { responsibleStaffId: proposal.responsibleStaffId === null ? null : entityId('staff', proposal.responsibleStaffId as string) }
   : {};
 const draft:SalesDraft={header:{id:previous.header.id,number:previous.header.number,grossAmount:previous.header.grossAmount,netDue:previous.header.netDue,businessType:proposal.businessType,businessDate:businessDate(proposal.businessDate),note:proposal.note,hallId:proposal.hallId===null?null:entityId('hall',proposal.hallId),customerId:entityId('customer',proposal.customerId),salespersonId:proposal.salespersonId===null?null:entityId('staff',proposal.salespersonId),warehouseId:entityId('warehouse',proposal.warehouseId),orderDiscount:money(proposal.orderDiscount),...responsible},lines:structuredClone(old),settlements};
 return (signed&&preservesHistoricalSignedSale(previous,draft,stored.stockBasis))
   ||(firstReversal&&isHistoricalReceiveAmountCorrection(previous,draft,previous.header.version>=3))?draft:undefined;
}

/** Original pure money rules/current facts on the already-bound outer SAVE transaction. */
export async function prepareNativeSalesOnTransaction(dependencies:SalesDependencies,tx:SalesTransaction,actor:ActorContext,
  proposal:NativeSalesSaveProposal,documentId:string,stored:StoredSales|undefined,skuIds:readonly string[]):Promise<SalesDraft>{
  const previous=stored?.document,zero=minorAmount('0');
  // This path runs only after original-key receipt lookup. Legacy null commands
  // remain parseable/replayable, but cannot silently choose a new monetary intent.
  requireDomain(proposal.lines.every(row=>row.isGift||row.pricingRule!=='DISCOUNT'||row.dealPrice!==null),
    'SALES_PRICE_QUOTE_REQUIRED','Confirm the displayed discounted price before a new SAVE');
  requireDomain(!previous||previous.header.status==='DRAFT','INVALID_STATE','Only actual drafts can be edited');
  requireDomain(skuIds.length===proposal.lines.length,'INVALID_LINES','Resolved selections must retain current rows');
  if(stored)await loadHistoricalSaleOrigin(stored.document,stored.stockBasis,tx);
  assertActiveSalesWrite(proposal.businessType, proposal.lines, previous, isHistoricalSignedSale(previous, stored?.stockBasis, tx));
  const preserved=retainedHistoricalProposal(proposal,stored,skuIds);
  if(preserved){requireDomain(documentPreparedDraftFitsSaveBudget(preserved),'SALES_PAYLOAD_TOO_LARGE','Retained draft exceeds SAVE budget');await assertPreparedDraft(dependencies, previous, preserved, tx, stored?.stockBasis);return preserved;}
  const responsible = Object.hasOwn(proposal, 'responsibleStaffId')
    ? { responsibleStaffId: proposal.responsibleStaffId === null ? null : entityId('staff', proposal.responsibleStaffId as string) }
    : {};
  const header={id:entityId('sales',documentId),number:previous?.header.number??sourceConfirmedCreateDocumentNumber('SALE',entityId('sales',documentId)),
    businessType:proposal.businessType,businessDate:businessDate(proposal.businessDate),hallId:proposal.hallId===null?null:entityId('hall',proposal.hallId),customerId:entityId('customer',proposal.customerId),
    salespersonId:proposal.salespersonId===null?null:entityId('staff',proposal.salespersonId),warehouseId:entityId('warehouse',proposal.warehouseId),note:proposal.note,orderDiscount:money(proposal.orderDiscount),grossAmount:zero,netDue:zero,...responsible};
  const used=new Set<string>([documentId,...(previous?.lines.map(l=>l.id)??[]),...(previous?.settlements.map(s=>s.id)??[])]),pointers=new Set<string>(),fresh=new Set<string>();
  const nextId=<K extends 'salesLine'|'settlement'>(kind:K):EntityId<K>=>{const id=entityId(kind,dependencies.newId(kind));requireDomain(!used.has(id),'INVALID_ID','Distinct generated row identity required');used.add(id);return id;};
  const lines:SalesLineRow[]=proposal.lines.map((row,i)=>{
    const old=row.existingLineId===null?undefined:previous?.lines.find(l=>l.id===row.existingLineId);
    requireDomain(row.existingLineId===null||old?.isCurrent&&!pointers.has(row.existingLineId),'INVALID_HTTP_INPUT','Unique current owned line pointer required');
    if(row.existingLineId!==null)pointers.add(row.existingLineId);
    const skuId=entityId('sku',skuIds[i]!),retain=old?.skuId===skuId,id=retain?old.id:nextId('salesLine');if(!retain)fresh.add(id);
    if (old && retain && unchangedProposalLine(row, old)) return {...structuredClone(old),lineNo:i+1};
    return {id,salesId:header.id,lineNo:i+1,skuId,quantity:quantity(row.quantity),referencePrice:retain?old.referencePrice:null,
      dealPrice:row.dealPrice===null?zero:money(row.dealPrice),pricingRule:row.pricingRule,discountTenths:row.discountTenths,zeroConfirmed:row.zeroConfirmed,isGift:row.isGift,
      lineAmount:zero,allocatedDiscount:zero,isCurrent:true,snapshot:retain?{...old.snapshot}:{productCode:'',productName:'',colorName:'',fitName:'',sizeName:'',barcode:null}};
  });
  pointers.clear();
  const settlements=proposal.settlements.map((row,i)=>{
    const old=row.existingSettlementId===null?undefined:previous?.settlements.find(s=>s.id===row.existingSettlementId);
    requireDomain(row.existingSettlementId===null||old!==undefined&&!pointers.has(row.existingSettlementId),'INVALID_HTTP_INPUT','Unique owned settlement pointer required');
    if(row.existingSettlementId!==null)pointers.add(row.existingSettlementId);
    const retain=old?.paymentAccountId===row.paymentAccountId;
    if(retain)requireDomain(old.paymentMethodId===row.paymentMethodId,'IMMUTABLE_SETTLEMENT_METHOD','Retained method cannot change');
    if(row.paymentMethodId===null){requireDomain(retain && old.paymentMethodId===null && old.direction===row.direction && old.amount===money(row.amount), 'UNKNOWN_SETTLEMENT_FACTS', 'Only the exact unchanged historical settlement may retain an unknown method');return {...structuredClone(old),lineNo:i+1};}
    return {id:retain?old.id:nextId('settlement'),salesId:header.id,lineNo:i+1,paymentAccountId:entityId('paymentAccount',row.paymentAccountId),paymentMethodId:entityId('paymentMethod',row.paymentMethodId),direction:row.direction,amount:money(row.amount)};
  });
  requireDomain(tx.getCurrentSalesSnapshots&&tx.getCurrentSalesReferenceFacts,'NATIVE_CATALOGUE_FACTS_UNAVAILABLE','Original current native facts required');
  const wanted=lines.filter(l=>fresh.has(l.id)),snapshots=wanted.length?await tx.getCurrentSalesSnapshots(wanted.map(l=>l.skuId)):new Map();
  const selected:SalesDraft={header,settlements,lines:lines.map(l=>{if(!fresh.has(l.id))return l;const snapshot=snapshots.get(l.skuId);requireDomain(snapshot,'SKU_UNAVAILABLE','Actual native snapshot required');return {...l,snapshot:{...snapshot}};})};
  const facts=await tx.getCurrentSalesReferenceFacts(selected);
  const priced=selected.lines.map(l=>{
    if(previous?.lines.some(old=>sameSalesLinePricingFacts(old,l))) return l;
    const sku=facts.skus.find(s=>s.id===l.skuId),product=sku&&facts.products.find(p=>p.id===sku.productId);
    requireDomain(product&&product.referencePrice!==undefined,'PRODUCT_PRICING_UNAVAILABLE','Complete current pricing required');
    const referencePrice=fresh.has(l.id)?product.referencePrice:l.referencePrice;let dealPrice=l.dealPrice;
    if(l.isGift){requireDomain(dealPrice===0n,'INVALID_GIFT_PRICE','Gift price must be zero');dealPrice=zero;}
    else if(l.pricingRule==='DISCOUNT'){
      requireDomain(referencePrice!==null,'PRODUCT_PRICING_UNAVAILABLE','Discount needs actual reference');
      const actual=discountUnitPrice(referencePrice,l.discountTenths!);
      requireDomain(dealPrice===actual,'SALES_DISPLAYED_PRICE_CHANGED','Locked reference no longer gives the displayed discounted price');dealPrice=actual;
    }
    return {...l,referencePrice,dealPrice,lineAmount:multiplyMoney(dealPrice,l.quantity)};
  });
  const allocations=header.businessType==='SALE'&&!(isHistoricalSignedSale(previous,stored?.stockBasis,tx))?allocateCurrentSalesDiscount(priced,header.orderDiscount):priced.map(()=>zero);
  const grossAmount=minorAmount(priced.reduce((s,l)=>s+l.lineAmount,0n).toString());
  requireDomain(grossAmount>=-999999999999999999n&&grossAmount<=999999999999999999n&&priced.every(l=>l.lineAmount>=-999999999999999999n&&l.lineAmount<=999999999999999999n),'MONEY_STORAGE_OVERFLOW','Actual amounts must fit storage');
  const draft:SalesDraft={header:{...header,grossAmount,netDue:minorAmount((grossAmount-header.orderDiscount).toString())},settlements,lines:priced.map((l,i)=>({...l,allocatedDiscount:previous && isHistoricalSignedSale(previous,stored?.stockBasis,tx)?(previous.lines.find(old=>old.id===l.id)?.allocatedDiscount??(previous.lines.some(old=>old.id===l.id&&old.allocatedDiscount===null)?null:zero)):allocations[i]!}))};
  await assertPreparedDraft(dependencies, previous, draft, tx, stored?.stockBasis);
  const result=!previous&&tx.reserveRuntimeDocumentNumber?{...draft,header:{...draft.header,number:await tx.reserveRuntimeDocumentNumber({kind:'SALES',documentId:header.id,actorAccountId:actor.accountId,businessDate:header.businessDate})}}:draft;
  requireDomain(documentPreparedDraftFitsSaveBudget(result),'SALES_PAYLOAD_TOO_LARGE','Prepared SAVE exceeds original budget');return result;
}
