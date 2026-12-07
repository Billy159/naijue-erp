import { isHistoricalReceiveAmountCorrection, loadHistoricalSaleOrigin, isHistoricalSignedSale, preservesHistoricalSignedSale, allocateCurrentSalesDiscount, sameSalesLinePricingFacts, createNativeTransactionSalesBusinessRules } from './sales-domain-rules.ts';
import { DOCUMENT_PREPARE_MAX_REQUEST_BYTES, DOCUMENT_PREPARE_MAX_LINES, DOCUMENT_PREPARE_MAX_NOTE_LENGTH, documentJsonByteLength, documentPreparedDraftFitsSaveBudget, sourceConfirmedCreateDocumentNumber, parseDocumentSkuSelection, type DocumentSkuSelection } from './shared-primitives.ts';
import { requireDomain, discountUnitPrice, businessDate, decimalToMinor, entityId, minorAmount, multiplyMoney, quantity, type SalesDocument, type SalesDraft, type SalesLineRow, type EntityId } from '../../domain/src/index.ts';
import type { ActorContext, SalesDependencies, SalesBusinessRules, SalesTransaction, StoredSales } from './sales-service.ts';

export const isRetiredSalesExchange = (doc: SalesDocument | undefined): boolean => doc?.header.businessType === 'EXCHANGE' || (doc?.header.businessType === 'RETURN' && doc.lines.some(l => l.isCurrent && l.quantity > 0n));
export function assertActiveSalesWrite(businessType: SalesDraft['header']['businessType'], lines: readonly { readonly quantity: bigint | string }[], previous?: SalesDocument, historicalSigned = false): void {
  const q = (v: bigint | string) => typeof v === 'string' ? quantity(v) : v;
  requireDomain(!isRetiredSalesExchange(previous) && businessType !== 'EXCHANGE' && (businessType !== 'RETURN' || lines.every(l => q(l.quantity) < 0n)), 'INVALID_BUSINESS_TYPE', 'Current returns require negative quantities; legacy exchanges are read-only');
  if (businessType === 'SALE' && !historicalSigned && !(previous?.header.businessType === 'SALE' && previous.lines.some(r => r.isCurrent && r.quantity < 0n)))
    requireDomain(lines.every(r => q(r.quantity) > 0n), 'INVALID_SALES_QUANTITY', '销售数量必须为正。换货请先开退货单，再另开销售单。');
}
export interface NativeSalesSaveProposal {
  readonly salesId: string | null; readonly businessType: 'SALE' | 'RETURN' | 'EXCHANGE'; readonly businessDate: string; readonly note: string | null;
  readonly hallId: string | null; readonly customerId: string; readonly salespersonId: string | null; readonly warehouseId: string; readonly orderDiscount: string;
  readonly responsibleStaffId?: string | null;
  readonly lines: readonly (DocumentSkuSelection & { readonly existingLineId: string | null; readonly quantity: string; readonly dealPrice: string | null; readonly pricingRule: 'UNIT_PRICE' | 'DISCOUNT' | null; readonly discountTenths: number | null; readonly isGift: boolean | null; readonly zeroConfirmed: boolean | null })[];
  readonly settlements: readonly { readonly existingSettlementId: string | null; readonly paymentAccountId: string; readonly paymentMethodId: string | null; readonly direction: 'RECEIVE' | 'REFUND'; readonly amount: string }[];
}
const MAX_MONEY = 999999999999999999n, ZERO = minorAmount('0'), SNAPSHOT_KEYS = ['productCode', 'productName', 'colorName', 'fitName', 'sizeName', 'barcode'] as const;
function money(value: unknown) { requireDomain(typeof value === 'string' && value.length <= 19 && /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value), 'INVALID_MONEY', 'Exact nonnegative yuan text required'); return decimalToMinor(value, { scale: 2, maxAbsMinor: MAX_MONEY }); }
export function createNativeManualSalesBusinessRules(): SalesBusinessRules {
  const native = createNativeTransactionSalesBusinessRules();
  return {
    async assertDraftChange(previous, draft, tx, stockBasis) {
      await native.assertDraftChange(previous, draft, tx, stockBasis);
      const prior = new Map((previous?.lines ?? []).map(r => [r.id, r]));
      const changed = draft.lines.filter(r => r.isCurrent && !(prior.get(r.id)?.skuId === r.skuId && prior.get(r.id)!.referencePrice === r.referencePrice && SNAPSHOT_KEYS.every(k => prior.get(r.id)!.snapshot[k] === r.snapshot[k])));
      if (!changed.length) return;
      requireDomain(tx?.getCurrentSalesSnapshots && tx.getCurrentSalesReferenceFacts, 'NATIVE_CATALOGUE_FACTS_UNAVAILABLE', 'Original transaction native snapshots required');
      const [snapshots, facts] = await Promise.all([tx.getCurrentSalesSnapshots(changed.map(r => r.skuId)), tx.getCurrentSalesReferenceFacts(draft)]);
      for (const row of changed) {
        const snap = snapshots.get(row.skuId), sku = facts.skus.find(s => s.id === row.skuId), product = sku && facts.products.find(p => p.id === sku.productId);
        requireDomain(snap && SNAPSHOT_KEYS.every(k => snap[k] === row.snapshot[k]), 'SALES_SNAPSHOT_MISMATCH', 'Manual sales requires current MAIN snapshot');
        requireDomain(product && product.referencePrice === row.referencePrice, 'SALES_SNAPSHOT_MISMATCH', 'New line reference snapshot must match current product price');
      }
    },
    assertReferencesAndEconomics: native.assertReferencesAndEconomics,
  };
}
const manualSalesRules = createNativeManualSalesBusinessRules(), baseSalesRules = createNativeTransactionSalesBusinessRules();
export const ordinarySalesRules: SalesBusinessRules = { ...manualSalesRules, async assertReferencesAndEconomics(...args) { await baseSalesRules.assertReferencesAndEconomics(...args); await manualSalesRules.assertReferencesAndEconomics(...args); } };
async function assertPreparedDraft(deps: SalesDependencies, ...args: Parameters<SalesBusinessRules['assertDraftChange']>) { await manualSalesRules.assertDraftChange(...args); if (deps.rules !== ordinarySalesRules) await deps.rules.assertDraftChange(...args); }
function existingData(input: unknown, keys: readonly string[]): Record<string, unknown> { requireDomain(input !== null && typeof input === 'object' && Object.getPrototypeOf(input) === Object.prototype && Object.keys(input).length === keys.length && keys.every(k => Object.hasOwn(input, k)), 'INVALID_HTTP_INPUT', 'Exact sales proposal required'); return input as Record<string, unknown>; }
function existingArray(input: unknown, min: number, max: number): unknown[] { requireDomain(Array.isArray(input) && input.length >= min && input.length <= max, 'INVALID_HTTP_INPUT', 'Bounded proposal array required'); return input; }
function parsePricingFields(line: Record<string, unknown>, allowQuotedDiscount: boolean) {
  const retainedUnknown = typeof line.dealPrice === 'string' && (line.pricingRule === null || line.isGift === null || line.zeroConfirmed === null);
  requireDomain(retainedUnknown || (line.pricingRule === 'UNIT_PRICE' || line.pricingRule === 'DISCOUNT') && typeof line.isGift === 'boolean' && typeof line.zeroConfirmed === 'boolean', allowQuotedDiscount ? 'UNKNOWN_PRICING_FACTS' : 'INVALID_HTTP_INPUT', 'Explicit pricing intent required');
  requireDomain(retainedUnknown || (line.pricingRule === 'UNIT_PRICE' ? line.discountTenths === null && (line.isGift || typeof line.dealPrice === 'string') : line.pricingRule === 'DISCOUNT' && (line.dealPrice === null || allowQuotedDiscount && typeof line.dealPrice === 'string') && typeof line.discountTenths === 'number' && Number.isInteger(line.discountTenths) && line.discountTenths >= 0 && line.discountTenths <= 100), 'INVALID_LINE_DISCOUNT', 'Unambiguous pricing intent required');
  requireDomain((line.pricingRule === null || line.pricingRule === 'UNIT_PRICE' || line.pricingRule === 'DISCOUNT') && (line.isGift === null || typeof line.isGift === 'boolean') && (line.zeroConfirmed === null || typeof line.zeroConfirmed === 'boolean') && (line.discountTenths === null || typeof line.discountTenths === 'number' && Number.isInteger(line.discountTenths) && line.discountTenths >= 0 && line.discountTenths <= 100), 'INVALID_HTTP_INPUT', 'Exact retained pricing scalars required');
  requireDomain(typeof line.quantity === 'string' && quantity(line.quantity) !== 0n, 'INVALID_SALES_QUANTITY', 'Actual signed quantity required');
  if (line.dealPrice !== null) money(line.dealPrice);
}
export function parseNativeSalesSaveProposal(input: unknown): NativeSalesSaveProposal {
  const extraKeys = input !== null && typeof input === 'object' && Object.hasOwn(input, 'responsibleStaffId') ? ['responsibleStaffId'] : [];
  const p = existingData(input, ['salesId', 'businessType', 'businessDate', 'note', 'hallId', 'customerId', 'salespersonId', 'warehouseId', 'orderDiscount', 'lines', 'settlements', ...extraKeys]);
  requireDomain(p.businessType === 'SALE' || p.businessType === 'RETURN' || p.businessType === 'EXCHANGE', 'INVALID_HTTP_INPUT', 'Explicit sales type required');
  requireDomain(p.salesId === null || typeof p.salesId === 'string', 'INVALID_HTTP_INPUT', 'Actual target or explicit new target required');
  requireDomain(p.note === null || typeof p.note === 'string' && p.note.length <= DOCUMENT_PREPARE_MAX_NOTE_LENGTH, 'INVALID_HTTP_INPUT', 'Bounded note required');
  const responsibleField = extraKeys.length ? { responsibleStaffId: p.responsibleStaffId === null ? null : entityId('staff', (requireDomain(typeof p.responsibleStaffId === 'string', 'INVALID_HTTP_INPUT', 'Actual responsible staff or null required'), p.responsibleStaffId)) } : {};
  const lines = existingArray(p.lines, 1, DOCUMENT_PREPARE_MAX_LINES).map(value => {
    requireDomain(value !== null && typeof value === 'object', 'INVALID_HTTP_INPUT', 'Actual line required');
    const which = Object.hasOwn(value, 'skuId') ? 'skuId' : 'spec', l = existingData(value, ['existingLineId', which, 'quantity', 'dealPrice', 'pricingRule', 'discountTenths', 'isGift', 'zeroConfirmed']);
    parsePricingFields(l, true);
    return { ...parseDocumentSkuSelection({ [which]: l[which] }), existingLineId: l.existingLineId === null ? null : entityId('salesLine', l.existingLineId as string), quantity: l.quantity as string, dealPrice: l.dealPrice as string | null, pricingRule: l.pricingRule as 'UNIT_PRICE' | 'DISCOUNT' | null, discountTenths: l.discountTenths as number | null, isGift: l.isGift as boolean | null, zeroConfirmed: l.zeroConfirmed as boolean | null };
  });
  const settlements = existingArray(p.settlements, 0, DOCUMENT_PREPARE_MAX_LINES).map(value => {
    const s = existingData(value, ['existingSettlementId', 'paymentAccountId', 'paymentMethodId', 'direction', 'amount']);
    requireDomain(s.direction === 'RECEIVE' || s.direction === 'REFUND', 'INVALID_SETTLEMENT', 'Explicit settlement direction required'); money(s.amount);
    return { existingSettlementId: s.existingSettlementId === null ? null : entityId('settlement', s.existingSettlementId as string), paymentAccountId: entityId('paymentAccount', s.paymentAccountId as string), paymentMethodId: s.paymentMethodId === null && s.existingSettlementId !== null && p.salesId !== null ? null : entityId('paymentMethod', s.paymentMethodId as string), direction: s.direction as 'RECEIVE' | 'REFUND', amount: s.amount as string };
  });
  const orderDiscount = (money(p.orderDiscount), p.orderDiscount as string);
  const proposal: NativeSalesSaveProposal = { salesId: p.salesId === null ? null : entityId('sales', p.salesId as string), businessType: p.businessType, businessDate: businessDate(p.businessDate as string), note: p.note as string | null, hallId: p.hallId === null && p.salesId !== null ? null : entityId('hall', p.hallId as string), customerId: entityId('customer', p.customerId as string), salespersonId: p.salespersonId === null ? null : entityId('staff', p.salespersonId as string), warehouseId: entityId('warehouse', p.warehouseId as string), orderDiscount, ...responsibleField, lines, settlements };
  requireDomain(proposal.salesId !== null || lines.every(l => l.existingLineId === null) && settlements.every(s => s.existingSettlementId === null), 'INVALID_HTTP_INPUT', 'New document cannot adopt old rows');
  requireDomain(proposal.businessType === 'SALE' || money(orderDiscount) === 0n, 'INDEPENDENT_RETURN_DISCOUNT', 'Independent return/exchange whole discount must be zero');
  requireDomain(documentJsonByteLength(proposal) <= DOCUMENT_PREPARE_MAX_REQUEST_BYTES, 'SALES_PAYLOAD_TOO_LARGE', 'Bounded proposal required');
  return proposal;
}
const unchangedProposalLine = (row: NativeSalesSaveProposal['lines'][number], old: SalesLineRow): boolean => row.existingLineId === old.id && quantity(row.quantity) === old.quantity && row.dealPrice !== null && money(row.dealPrice) === old.dealPrice && row.pricingRule === old.pricingRule && row.discountTenths === old.discountTenths && row.zeroConfirmed === old.zeroConfirmed && row.isGift === old.isGift;
function retainedHistoricalProposal(proposal: NativeSalesSaveProposal, stored: StoredSales | undefined, skuIds: readonly string[]): SalesDraft | undefined {
  const previous = stored?.document;
  if (stored?.stockBasis !== 'CUTOFF_HISTORY' || !previous || previous.header.businessType !== 'SALE') return undefined;
  const signed = previous.lines.some(l => l.isCurrent && l.quantity < 0n), firstReversal = previous.header.status === 'DRAFT' && previous.header.version >= 2;
  if (!signed && !firstReversal) return undefined;
  const old = previous.lines.filter(l => l.isCurrent);
  if (proposal.lines.length !== old.length || proposal.settlements.length !== previous.settlements.length || !proposal.lines.every((r, i) => unchangedProposalLine(r, old[i]!) && skuIds[i] === old[i]!.skuId) || !proposal.settlements.every((r, i) => { const l = previous.settlements[i]!; return r.existingSettlementId === l.id && r.paymentAccountId === l.paymentAccountId && r.paymentMethodId === l.paymentMethodId && r.direction === l.direction; })) return undefined;
  const responsible = Object.hasOwn(proposal, 'responsibleStaffId') ? { responsibleStaffId: proposal.responsibleStaffId === null ? null : entityId('staff', proposal.responsibleStaffId as string) } : {};
  const draft: SalesDraft = { header: { id: previous.header.id, number: previous.header.number, grossAmount: previous.header.grossAmount, netDue: previous.header.netDue, businessType: proposal.businessType, businessDate: businessDate(proposal.businessDate), note: proposal.note, hallId: proposal.hallId === null ? null : entityId('hall', proposal.hallId), customerId: entityId('customer', proposal.customerId), salespersonId: proposal.salespersonId === null ? null : entityId('staff', proposal.salespersonId), warehouseId: entityId('warehouse', proposal.warehouseId), orderDiscount: money(proposal.orderDiscount), ...responsible }, lines: structuredClone(old), settlements: previous.settlements.map((row, i) => ({ ...row, amount: money(proposal.settlements[i]!.amount) })) };
  return (signed && preservesHistoricalSignedSale(previous, draft, stored.stockBasis)) || (firstReversal && isHistoricalReceiveAmountCorrection(previous, draft, previous.header.version >= 3)) ? draft : undefined;
}
async function assembleSalesDraft(dependencies: SalesDependencies, tx: SalesTransaction, actor: ActorContext, proposal: NativeSalesSaveProposal, documentId: EntityId<'sales'>, stored: StoredSales | undefined, skuIds: readonly string[]): Promise<SalesDraft> {
  const previous = stored?.document, used = new Set<string>([documentId, ...(previous?.lines.map(l => l.id) ?? []), ...(previous?.settlements.map(s => s.id) ?? [])]);
  const nextId = <K extends 'salesLine' | 'settlement'>(kind: K): EntityId<K> => { const id = entityId(kind, dependencies.newId(kind)); requireDomain(!used.has(id), 'INVALID_ID', 'Distinct generated row identity required'); used.add(id); return id; };
  const responsible = Object.hasOwn(proposal, 'responsibleStaffId') ? { responsibleStaffId: proposal.responsibleStaffId === null ? null : entityId('staff', proposal.responsibleStaffId as string) } : {};
  const header = { id: documentId, number: previous?.header.number ?? sourceConfirmedCreateDocumentNumber('SALE', documentId), businessType: proposal.businessType, businessDate: businessDate(proposal.businessDate), hallId: proposal.hallId === null ? null : entityId('hall', proposal.hallId), customerId: entityId('customer', proposal.customerId), salespersonId: proposal.salespersonId === null ? null : entityId('staff', proposal.salespersonId), warehouseId: entityId('warehouse', proposal.warehouseId), note: proposal.note, orderDiscount: money(proposal.orderDiscount), grossAmount: ZERO, netDue: ZERO, ...responsible };
  const oldLines = new Map((previous?.lines ?? []).map(r => [r.id as string, r])), oldSettlements = new Map((previous?.settlements ?? []).map(r => [r.id as string, r])), pointers = new Set<string>(), fresh = new Set<string>();
  const lines: SalesLineRow[] = proposal.lines.map((row, i) => {
    const old = row.existingLineId === null ? undefined : oldLines.get(row.existingLineId);
    requireDomain(row.existingLineId === null || old?.salesId === documentId && old.isCurrent && !pointers.has(row.existingLineId), 'INVALID_HTTP_INPUT', 'Unique current owned line pointer required');
    if (row.existingLineId !== null) pointers.add(row.existingLineId);
    const skuId = entityId('sku', skuIds[i]!), retain = old?.skuId === skuId, id = retain ? old.id : nextId('salesLine');
    if (!retain) fresh.add(id);
    if (old && retain && unchangedProposalLine(row, old)) return { ...structuredClone(old), lineNo: i + 1 };
    return { id, salesId: documentId, lineNo: i + 1, skuId, quantity: quantity(row.quantity), referencePrice: retain ? old.referencePrice : null, dealPrice: row.dealPrice === null ? ZERO : money(row.dealPrice), pricingRule: row.pricingRule, discountTenths: row.discountTenths, zeroConfirmed: row.zeroConfirmed, isGift: row.isGift, lineAmount: ZERO, allocatedDiscount: ZERO, isCurrent: true, snapshot: retain ? { ...old.snapshot } : { productCode: '', productName: '', colorName: '', fitName: '', sizeName: '', barcode: null } };
  });
  pointers.clear();
  const settlements = proposal.settlements.map((row, i) => {
    const old = row.existingSettlementId === null ? undefined : oldSettlements.get(row.existingSettlementId);
    requireDomain(row.existingSettlementId === null || old?.salesId === documentId && !pointers.has(row.existingSettlementId), 'INVALID_HTTP_INPUT', 'Unique owned settlement pointer required');
    if (row.existingSettlementId !== null) pointers.add(row.existingSettlementId);
    const retain = old?.paymentAccountId === row.paymentAccountId;
    if (retain) requireDomain(old.paymentMethodId === row.paymentMethodId, 'IMMUTABLE_SETTLEMENT_METHOD', 'Retained method cannot change');
    if (row.paymentMethodId === null) { requireDomain(retain && old.paymentMethodId === null && old.direction === row.direction && old.amount === money(row.amount), 'UNKNOWN_SETTLEMENT_FACTS', 'Only unchanged historical settlement may retain unknown method'); return { ...structuredClone(old), lineNo: i + 1 }; }
    return { id: retain ? old.id : nextId('settlement'), salesId: documentId, lineNo: i + 1, paymentAccountId: entityId('paymentAccount', row.paymentAccountId), paymentMethodId: entityId('paymentMethod', row.paymentMethodId), direction: row.direction, amount: money(row.amount) };
  });
  requireDomain(tx.getCurrentSalesSnapshots && tx.getCurrentSalesReferenceFacts, 'NATIVE_CATALOGUE_FACTS_UNAVAILABLE', 'Original current native facts required');
  const wanted = lines.filter(l => fresh.has(l.id)), snapshots = wanted.length ? await tx.getCurrentSalesSnapshots(wanted.map(l => l.skuId)) : new Map();
  const selected: SalesDraft = { header, settlements, lines: lines.map(l => { if (!fresh.has(l.id)) return l; const snap = snapshots.get(l.skuId); requireDomain(snap, 'SKU_UNAVAILABLE', 'Actual native snapshot required'); return { ...l, snapshot: { ...snap } }; }) };
  const facts = await tx.getCurrentSalesReferenceFacts(selected), skus = new Map(facts.skus.map(s => [s.id, s])), products = new Map(facts.products.map(p => [p.id, p]));
  const priced = selected.lines.map(l => {
    if (previous?.lines.some(old => sameSalesLinePricingFacts(old, l))) return l;
    const sku = skus.get(l.skuId), product = sku && products.get(sku.productId);
    requireDomain(product && product.referencePrice !== undefined, 'PRODUCT_PRICING_UNAVAILABLE', 'Complete current pricing required');
    const referencePrice = fresh.has(l.id) ? product.referencePrice : l.referencePrice; let dealPrice = l.dealPrice;
    if (l.isGift) { requireDomain(dealPrice === 0n, 'INVALID_GIFT_PRICE', 'Gift price must be zero'); dealPrice = ZERO; }
    else if (l.pricingRule === 'DISCOUNT') { requireDomain(referencePrice !== null, 'PRODUCT_PRICING_UNAVAILABLE', 'Discount needs actual reference'); const actual = discountUnitPrice(referencePrice, l.discountTenths!); requireDomain(dealPrice === actual, 'SALES_DISPLAYED_PRICE_CHANGED', 'Locked reference no longer gives the displayed discounted price'); dealPrice = actual; }
    return { ...l, referencePrice, dealPrice, lineAmount: multiplyMoney(dealPrice, l.quantity) };
  });
  const signedHist = isHistoricalSignedSale(previous, stored?.stockBasis, tx);
  const allocations = header.businessType === 'SALE' && !signedHist ? allocateCurrentSalesDiscount(priced, header.orderDiscount) : priced.map(() => ZERO);
  const grossAmount = minorAmount(priced.reduce((s, l) => s + l.lineAmount, 0n).toString());
  requireDomain(grossAmount >= -MAX_MONEY && grossAmount <= MAX_MONEY && priced.every(l => l.lineAmount >= -MAX_MONEY && l.lineAmount <= MAX_MONEY), 'MONEY_STORAGE_OVERFLOW', 'Calculated amounts must fit storage');
  const draft: SalesDraft = { header: { ...header, grossAmount, netDue: minorAmount((grossAmount - header.orderDiscount).toString()) }, settlements, lines: priced.map((l, i) => ({ ...l, allocatedDiscount: previous && signedHist ? (previous.lines.find(old => old.id === l.id)?.allocatedDiscount ?? (previous.lines.some(old => old.id === l.id && old.allocatedDiscount === null) ? null : ZERO)) : allocations[i]! })) };
  await assertPreparedDraft(dependencies, previous, draft, tx, stored?.stockBasis);
  const result = !previous && tx.reserveRuntimeDocumentNumber ? { ...draft, header: { ...draft.header, number: await tx.reserveRuntimeDocumentNumber({ kind: 'SALES', documentId: header.id, actorAccountId: actor.accountId }) } } : draft;
  requireDomain(documentPreparedDraftFitsSaveBudget(result), 'SALES_PAYLOAD_TOO_LARGE', 'Prepared draft exceeds SAVE budget');
  return result;
}
export async function prepareNativeSalesOnTransaction(dependencies: SalesDependencies, tx: SalesTransaction, actor: ActorContext, proposal: NativeSalesSaveProposal, documentId: string, stored: StoredSales | undefined, skuIds: readonly string[]): Promise<SalesDraft> {
  const previous = stored?.document;
  requireDomain(proposal.lines.every(r => r.isGift || r.pricingRule !== 'DISCOUNT' || r.dealPrice !== null), 'SALES_PRICE_QUOTE_REQUIRED', 'Confirm the displayed discounted price before a new SAVE');
  requireDomain(!previous || previous.header.status === 'DRAFT', 'INVALID_STATE', 'Only actual drafts can be edited');
  requireDomain(skuIds.length === proposal.lines.length, 'INVALID_LINES', 'Resolved selections must retain current rows');
  if (stored) await loadHistoricalSaleOrigin(stored.document, stored.stockBasis, tx);
  assertActiveSalesWrite(proposal.businessType, proposal.lines, previous, isHistoricalSignedSale(previous, stored?.stockBasis, tx));
  const preserved = retainedHistoricalProposal(proposal, stored, skuIds);
  if (preserved) { requireDomain(documentPreparedDraftFitsSaveBudget(preserved), 'SALES_PAYLOAD_TOO_LARGE', 'Retained draft exceeds SAVE budget'); await assertPreparedDraft(dependencies, previous, preserved, tx, stored?.stockBasis); return preserved; }
  return assembleSalesDraft(dependencies, tx, actor, proposal, entityId('sales', documentId), stored, skuIds);
}
