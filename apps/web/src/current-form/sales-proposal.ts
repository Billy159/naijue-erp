import { BoundedReadPool, readCompleteSkuPages } from '../loading/index.ts';
import type { DictionarySizeGroup } from '../../../../packages/application/src/settings-read-services.ts';
import type { SalesDraftDto } from '../sales/commands/index.ts';
import type { CurrentFormLineContext, CurrentFormPage, CurrentFormProduct, CurrentFormSku, CurrentSalesReferenceItem, CurrentSalesReferenceQuery } from '../../../../packages/application/src/current-form-ports.ts';
import { businessDate, entityId, minorAmount, quantity } from '../../../../packages/domain/src/index.ts';
import { allocateSalesDiscount, discountUnitPrice } from '../../../../packages/domain/src/index.ts';
import type { ReadScope } from '../loading/index.ts';
import { HttpQueryError } from '../transport/index.ts';
import { deepFreeze as freeze, sameReadScope } from '../transport/index.ts';
import type { createCurrentFormHttpReader } from './shared.ts';
import { currentBusinessDate } from './shared.ts';
import { defaultDocumentFit, standardDocumentFitSkus, documentSpecOptions } from './shared.ts';
import { DocumentScanController } from '../components/document-scan.ts';
import { salesBusinessMode, salesBusinessType, type SalesBusinessMode } from './shared.ts';
import { parseNativeSalesSaveProposal, type NativeSalesSaveProposal } from '../../../../packages/application/src/native-sales-preparation.ts';

export type SalesProposalReader = Pick<ReturnType<typeof createCurrentFormHttpReader>, 'readSalesReferences' | 'readProducts' | 'readProductSkus'> & Partial<Pick<ReturnType<typeof createCurrentFormHttpReader>, 'readBarcode' | 'readSizeGroups' | 'readFits'>>;
export type SalesProposalPicker = CurrentSalesReferenceQuery['kind'] | 'product' | 'sku';
export interface SalesSpecChoice { readonly id: string; readonly name: string }
export interface SalesProposalSpecification { readonly color: SalesSpecChoice; readonly fit: SalesSpecChoice; readonly size: SalesSpecChoice; readonly sizeGroup: SalesSpecChoice }
interface SalesProposalLineFields { readonly key: string; readonly product: CurrentFormProduct; readonly quantity: string; readonly dealPrice: string; readonly sourceLine?: SalesDraftDto['lines'][number]; readonly sourceSnapshot?: SalesDraftDto['lines'][number]['snapshot']; readonly pricingRule: 'UNIT_PRICE' | 'DISCOUNT' | null; readonly discount: string; readonly isGift: boolean | null; readonly zeroConfirmed: boolean | null }
export type SalesProposalLine = SalesProposalLineFields & ({ readonly sku: CurrentFormSku; readonly specification?: never } | { readonly sku: null; readonly specification: SalesProposalSpecification });
export type SalesProposalPricingLine = Omit<SalesProposalLine, 'sku' | 'specification' | 'sourceSnapshot'>;
export const salesProposalLineSelection = (l: SalesProposalLine) => l.sku ? { color: { id: l.sku.colorId, name: l.sku.colorName }, fit: { id: l.sku.fitId, name: l.sku.fitName }, size: { id: l.sku.sizeId, name: l.sku.sizeName }, sizeGroup: null } : l.specification;
export interface SalesProposalEntry { readonly key: string; readonly order: number | null; readonly pricingRule: SalesProposalLine['pricingRule']; readonly discount: string; readonly isGift: boolean; readonly zeroConfirmed: boolean; readonly product: CurrentFormProduct | null; readonly sku: CurrentFormSku | null; readonly color: SalesSpecChoice | null; readonly fit: SalesSpecChoice | null; readonly size: SalesSpecChoice | null; readonly sizeGroup: SalesSpecChoice | null; readonly skuPage: number; readonly defaultFit?: SalesSpecChoice | null; readonly query: string; readonly quantity: string; readonly dealPrice: string }
export interface SalesProposal { readonly responsible?: { readonly id: string; readonly name: string } | null; readonly settlementFactsMissing?: boolean; readonly historicalSaleOrigin?: { readonly kind: 'SIGNED_SALE'; readonly originalOrderDiscount: string }; readonly businessType: 'SALE' | 'RETURN' | 'EXCHANGE'; readonly businessDate: string; readonly note: string; readonly orderDiscount: string; readonly hall: CurrentSalesReferenceItem | null; readonly customer: CurrentSalesReferenceItem | null; readonly salesperson: CurrentSalesReferenceItem | null; readonly warehouse: CurrentSalesReferenceItem | null; readonly lines: readonly SalesProposalLine[]; readonly settlements: readonly { readonly key: string; readonly method: CurrentSalesReferenceItem | null; readonly account: CurrentSalesReferenceItem | null; readonly direction: 'RECEIVE' | 'REFUND'; readonly amount: string }[] }
type Candidate = CurrentSalesReferenceItem | CurrentFormProduct | CurrentFormSku;
export interface SalesProposalSnapshot { readonly draft: SalesProposal; readonly dirty: boolean; readonly disposed: boolean; readonly errors: readonly string[]; readonly notice: string | null; readonly totals: { readonly grossMinor: string; readonly netDueMinor: string; readonly settledMinor: string; readonly balanced: boolean } | null; readonly entries: Readonly<Record<'IN' | 'OUT', readonly SalesProposalEntry[]>>; readonly lineEdit: Pick<SalesProposalLine, 'quantity' | 'dealPrice' | 'pricingRule' | 'discount' | 'isGift' | 'zeroConfirmed'> & { readonly key: string; readonly original: SalesProposalLine; readonly product: CurrentFormProduct; readonly sku: CurrentFormSku | null; readonly color: SalesSpecChoice | null; readonly fit: SalesSpecChoice | null; readonly size: SalesSpecChoice | null; readonly sizeGroup: SalesSpecChoice | null; readonly skuPage: number } | null; readonly sizeGroups: { readonly phase: 'unavailable' | 'ready'; readonly groups: readonly DictionarySizeGroup[] }; readonly picker: { readonly kind: SalesProposalPicker; readonly search: string; readonly page: number; readonly product: CurrentFormProduct | null; readonly method: CurrentSalesReferenceItem | null; readonly phase: 'loading' | 'ready' | 'error'; readonly result: CurrentFormPage<Candidate> | null; readonly specSkus?: readonly CurrentFormSku[]; readonly appendingCandidates?: true } | null }

const emptyEntry = (d: 'IN' | 'OUT', key: string): SalesProposalEntry => ({ key, order: null, product: null, sku: null, color: null, fit: null, size: null, sizeGroup: null, skuPage: 1, query: '', quantity: d === 'IN' ? '-1' : '1', dealPrice: '', pricingRule: 'UNIT_PRICE', discount: '', isGift: false, zeroConfirmed: false });
const emptyEntries = () => ({ IN: [emptyEntry('IN', 'entry-IN-0')], OUT: [emptyEntry('OUT', 'entry-OUT-0')] });
const empty = (): SalesProposal => ({ businessType: 'SALE', businessDate: currentBusinessDate(), note: '', orderDiscount: '0.00', hall: null, customer: null, salesperson: null, warehouse: null, lines: [], settlements: [] });
const returnQty = (v: string) => /^\+?[1-9]\d{0,18}$/.test(v) ? '-' + v.replace(/^\+/, '') : v;
const fmtMinor = (v: bigint) => { const a = v < 0n ? -v : v; return `${a / 100n}.${(a % 100n).toString().padStart(2, '0')}`; };
function amount(raw: string): bigint {
  const v = raw.trim(); if (v.length > 102 || !/^\d+(?:\.\d{1,2})?$/.test(v)) throw Error();
  const [w, f = ''] = v.split('.'), r = BigInt(w!) * 100n + BigInt(f.padEnd(2, '0'));
  if (r.toString().length > 100) throw Error(); return r;
}
const parseTenths = (raw: string) => {
  if (!/^\d{1,2}(?:\.\d)?$/.test(raw.trim())) throw Error();
  const [w, f = '0'] = raw.trim().split('.'), n = Number(w) * 10 + Number(f);
  if (n > 100) throw Error(); return n;
};
export const salesProposalMoneyInputDisplay = (raw: string) => { try { return fmtMinor(amount(raw)); } catch { return raw; } };
export function salesUnchangedSourceLine(r: SalesProposalPricingLine): SalesDraftDto['lines'][number] | null {
  const old = r.sourceLine;
  if (!old || r.quantity !== old.quantity || r.dealPrice !== fmtMinor(BigInt(old.dealPrice)) || r.pricingRule !== old.pricingRule || r.isGift !== old.isGift || r.zeroConfirmed !== old.zeroConfirmed || r.discount !== (old.discountTenths === null ? '' : `${Math.trunc(old.discountTenths / 10)}.${old.discountTenths % 10}`)) return null;
  if ('sku' in r && (!r.sku || (r.sku as CurrentFormSku).id !== old.skuId)) return null;
  return old;
}
export function salesProposalHasMixedQuantities(lines: readonly { readonly quantity: string }[]): boolean {
  let inc = false, out = false;
  for (const r of lines) try { const v = quantity(r.quantity); inc ||= v < 0n; out ||= v > 0n; } catch {}
  return inc && out;
}
export const mixedSalesDiscountNotice = '销售单只录正数量。换货请先开退货单，再另开销售单。';
export function salesProposalMoney(draft: Omit<SalesProposal, 'lines'> & { readonly lines: readonly SalesProposalPricingLine[] }) {
  try {
    const amounts = draft.lines.map(r => {
      if (!/^-?[1-9]\d{0,18}$/.test(r.quantity)) throw Error();
      const orig = salesUnchangedSourceLine(r); if (orig) return BigInt(orig.lineAmount);
      let price = 0n;
      if (!r.isGift) {
        if (r.pricingRule === 'UNIT_PRICE' || r.pricingRule === null) price = amount(r.dealPrice);
        else { if (r.product.retailPrice === null) throw Error(); price = discountUnitPrice(minorAmount(amount(r.product.retailPrice).toString()), parseTenths(r.discount)); }
      }
      return BigInt(r.quantity) * price;
    });
    const disc = amount(draft.orderDiscount);
    if (!draft.historicalSaleOrigin && salesProposalHasMixedQuantities(draft.lines) && disc !== 0n) throw Error();
    if (draft.businessType === 'SALE' && !draft.historicalSaleOrigin && !draft.lines.some(r => r.quantity.startsWith('-'))) allocateSalesDiscount(amounts.map(v => minorAmount(v.toString())), minorAmount(disc.toString()));
    else if (disc !== 0n && draft.businessType !== 'SALE') throw Error();
    const gross = amounts.reduce((s, v) => s + v, 0n), net = gross - disc;
    let settled: bigint | null;
    try {
      settled = draft.settlements.reduce((s, r) => {
        if (!r.method && !r.account && r.amount.trim() === '' && r.direction === 'RECEIVE') return s;
        if (!r.method || !r.account || r.account.paymentMethodId !== r.method.id || r.direction !== 'RECEIVE' && r.direction !== 'REFUND') throw Error();
        return s + (r.direction === 'RECEIVE' ? 1n : -1n) * amount(r.amount);
      }, 0n);
      if (draft.settlementFactsMissing && !draft.settlements.length) settled = null;
    } catch { settled = null; }
    return { grossMinor: gross.toString(), netDueMinor: net.toString(), orderDiscountMinor: disc.toString(), settledMinor: settled?.toString() ?? null, differenceMinor: settled === null ? null : (net - settled).toString(), balanced: settled !== null && net === settled };
  } catch { return null; }
}
export function salesProposalPriceDisplay(r: SalesProposalPricingLine): { dealPrice: string; discount: string } {
  if (r.isGift) return { dealPrice: '0.00', discount: '0' };
  if (r.pricingRule === 'DISCOUNT') {
    try { if (r.product.retailPrice === null) throw Error(); return { dealPrice: fmtMinor(discountUnitPrice(minorAmount(amount(r.product.retailPrice).toString()), parseTenths(r.discount))), discount: r.discount }; }
    catch { return { dealPrice: '', discount: r.discount }; }
  }
  let discount = '';
  try { const ref = r.product.retailPrice === null ? 0n : amount(r.product.retailPrice); if (ref > 0n) { const t = (amount(r.dealPrice) * 100n + ref / 2n) / ref; discount = t % 10n === 0n ? String(t / 10n) : `${t / 10n}.${t % 10n}`; } } catch {}
  return { dealPrice: r.dealPrice, discount };
}
export function salesProposalNeedsZeroConfirmation(r: SalesProposalPricingLine): boolean {
  if (r.isGift || r.zeroConfirmed) return false;
  try { return amount(salesProposalPriceDisplay(r).dealPrice) === 0n; } catch { return false; }
}
const candidateReadFailure = '候选读取失败，未改变草稿。可明确重试。';
const candidateSizeGroupFailure = '商品所属尺码组资料缺失或不一致，请重新读取或核对商品资料；未使用其他尺码组，原输入已保留。';

function resolveAutoSpecs(rows: readonly CurrentFormSku[], groups: readonly DictionarySizeGroup[], product: CurrentFormProduct, init: { color: SalesSpecChoice | null; fit: SalesSpecChoice | null; size: SalesSpecChoice | null; sizeGroup: SalesSpecChoice | null; sku: CurrentFormSku | null }, allowDefaultFit: boolean) {
  let { color, fit, size, sizeGroup, sku } = init, defaultFit: SalesSpecChoice | null = null;
  if (!color) { const cs = [...new Map(rows.filter(r => !fit || r.fitId === fit.id).map(r => [r.colorId, { id: r.colorId, name: r.colorName }])).values()]; if (cs.length === 1) color = cs[0]!; }
  if (color && !fit) {
    const fs = [...new Map(rows.filter(r => r.colorId === color!.id).map(r => [r.fitId, { id: r.fitId, name: r.fitName }])).values()];
    if (fs.length === 1) fit = fs[0]!;
    else if (allowDefaultFit) { defaultFit = defaultDocumentFit(standardDocumentFitSkus(rows), color.id); fit = defaultFit; }
  }
  if (color && fit && !size) {
    const matching = rows.filter(r => r.productId === product.id && r.colorId === color!.id && r.fitId === fit!.id);
    const group = groups.find(g => g.id === product.sizeGroupId) ?? groups[0] ?? null;
    if (matching.length === 1) { sku = matching[0]!; size = { id: sku.sizeId, name: sku.sizeName }; sizeGroup = group ? { id: group.id, name: group.name } : null; }
    else if (group && group.sizes.length === 1) { const s = group.sizes[0]!; size = { id: s.id, name: s.name }; sizeGroup = { id: group.id, name: group.name }; sku = matching.find(r => r.sizeId === s.id) ?? null; }
  }
  return { color, fit, defaultFit, size, sizeGroup, sku };
}

export class SalesProposalSession {
  readonly #skuPool = new BoundedReadPool();
  readonly #scope: ReadScope; readonly #reader: SalesProposalReader; readonly #onAccessFailure: ((e: HttpQueryError) => void) | undefined; readonly #listeners = new Set<() => void>();
  #seeded = false; #savedSignedSale = false; #storedSignedRows = false; #savedDiscount: string | null = null; #salespersonDefaultClosed = false;
  get allowsSignedSaleRows() { return this.#savedSignedSale || this.#storedSignedRows; }
  get preservesHistoricalSale() { return this.#savedSignedSale; }
  readonly #touchedDefaults = new Set<'hall' | 'customer' | 'warehouse' | 'settlement'>();
  readonly #specSkus = new Map<string, readonly CurrentFormSku[]>();
  readonly #dictionaryGroups = new Map<string, DictionarySizeGroup>();
  #savedWarehouse: { readonly hallId: string; readonly warehouseId: string } | null = null;
  readonly #savedLines = new Map<string, { readonly skuId: string; readonly snapshot: SalesDraftDto['lines'][number]['snapshot']; readonly product: CurrentFormProduct }>();
  readonly #manualSettlementKeys = new Set<string>();
  #request: AbortController | null = null; #seq = 0; #nextSettle = 0; #nextLine = 0; #settleTarget: string | null = null; #rev = 0; #entryTarget: { readonly direction: 'IN' | 'OUT'; readonly key: string } | null = null; #nextEntry = 0; #nextEntryOrder = 0; #inlineSettle = false;
  #state: SalesProposalSnapshot = freeze({ draft: empty(), dirty: false, disposed: false, errors: [], notice: null, totals: null, sizeGroups: { phase: 'unavailable', groups: [] }, picker: null, lineEdit: null, entries: emptyEntries() });
  constructor(scope: ReadScope, reader: SalesProposalReader, onAccessFailure?: (e: HttpQueryError) => void) { this.#scope = scope; this.#reader = reader; this.#onAccessFailure = onAccessFailure; scope.signal.addEventListener('abort', this.dispose, { once: true }); if (!scope.active) this.dispose(); }
  readonly getSnapshot = () => this.#state;
  readonly subscribe = (fn: () => void) => { this.#listeners.add(fn); return () => { this.#listeners.delete(fn); }; };
  matchesIdentity(scope: ReadScope) { return !this.#state.disposed && sameReadScope(this.#scope, scope); }
  applyDefaultSalesperson(c: CurrentSalesReferenceItem, trustedStaffId: string, expectedDraft: SalesProposal): boolean {
    if (this.#state.disposed || !this.#scope.active || this.#seeded || this.#salespersonDefaultClosed || this.#state.draft !== expectedDraft || this.#state.draft.salesperson !== null) return false;
    try { if (entityId('staff', trustedStaffId) !== c.id || entityId('staff', c.id) !== c.id || typeof c.name !== 'string' || !c.name.trim() || c.code !== null || c.paymentMethodId !== null || c.paymentMethodName !== null || (c.hallId === null ? c.hallName !== null : entityId('hall', c.hallId) !== c.hallId || typeof c.hallName !== 'string')) return false; } catch { return false; }
    this.#salespersonDefaultClosed = true; this.#publish({ draft: { ...this.#state.draft, salesperson: structuredClone(c) }, errors: [], notice: null, totals: null }); return true;
  }
  applyDefaultReference(kind: 'hall' | 'customer' | 'warehouse', c: CurrentSalesReferenceItem, expectedDraft: SalesProposal): boolean {
    if (this.#state.disposed || !this.#scope.active || this.#seeded || this.#touchedDefaults.has(kind) || this.#state.draft !== expectedDraft || this.#state.draft[kind] !== null) return false;
    this.#publish({ draft: { ...this.#state.draft, [kind]: structuredClone(c) }, errors: [], notice: null, totals: null }); return true;
  }
  applyDefaultSettlement(method: CurrentSalesReferenceItem, account: CurrentSalesReferenceItem, expectedDraft: SalesProposal): boolean {
    if (this.#state.disposed || !this.#scope.active || this.#seeded || this.#touchedDefaults.has('settlement') || this.#state.draft !== expectedDraft || this.#state.draft.settlements.length > 0 || account.paymentMethodId !== method.id) return false;
    const base: SalesProposal = { ...this.#state.draft, settlements: [{ key: `local-settlement-${++this.#nextSettle}`, method: structuredClone(method), account: structuredClone(account), direction: 'RECEIVE', amount: '0.00' }] };
    this.#publish({ draft: this.#syncAutoSettlements(base, this.#state.entries, this.#state.lineEdit), errors: [], notice: null, totals: null }); return true;
  }
  initializeFromSaved(value: SalesProposal, dirty = false): boolean {
    if (this.#seeded || this.#state.disposed || this.#state.dirty || this.#state.draft.lines.length || this.#state.picker) return false;
    let draft: SalesProposal;
    try {
      draft = structuredClone(value);
      if (!['SALE', 'RETURN', 'EXCHANGE'].includes(draft.businessType) || !Array.isArray(draft.lines) || !draft.lines.length || draft.lines.length > 200 || new Set(draft.lines.map(l => l.key)).size !== draft.lines.length || !Array.isArray(draft.settlements) || draft.settlements.length > 2000 || new Set(draft.settlements.map(r => r.key)).size !== draft.settlements.length) return false;
      if (typeof draft.businessDate !== 'string' || typeof draft.note !== 'string' || typeof draft.orderDiscount !== 'string' || draft.lines.some(l => !l.key || !l.sku || l.sku.productId !== l.product.id || typeof l.quantity !== 'string' || typeof l.dealPrice !== 'string')) return false;
    } catch { return false; }
    for (const l of draft.lines) if (l.sku && l.sourceSnapshot) this.#savedLines.set(l.key, Object.freeze({ skuId: l.sku.id, snapshot: l.sourceSnapshot, product: l.product }));
    if (draft.historicalSaleOrigin && (draft.businessType !== 'SALE' || draft.historicalSaleOrigin.kind !== 'SIGNED_SALE' || !/^(?:0|[1-9]\d*)$/.test(draft.historicalSaleOrigin.originalOrderDiscount) || BigInt(draft.historicalSaleOrigin.originalOrderDiscount) !== amount(draft.orderDiscount))) return false;
    this.#savedSignedSale = draft.businessType === 'SALE' && draft.historicalSaleOrigin?.kind === 'SIGNED_SALE';
    this.#storedSignedRows = draft.businessType === 'SALE' && draft.lines.some(r => r.quantity.startsWith('-'));
    this.#savedDiscount = this.#savedSignedSale ? draft.orderDiscount : null;
    this.#seeded = true; this.#savedWarehouse = draft.hall && draft.warehouse ? { hallId: draft.hall.id, warehouseId: draft.warehouse.id } : null; this.#rev++;
    this.#manualSettlementKeys.clear();
    const singleBalancedSaved = draft.settlements.length === 1 && !draft.settlementFactsMissing && !this.#savedSignedSale && (() => {
      try {
        const netDue = this.#computeNetDue(draft, emptyEntries(), null);
        if (netDue === null) return false;
        const row = draft.settlements[0]!;
        if (!row.method) return false;
        return ((row.direction === 'RECEIVE' ? 1n : -1n) * amount(row.amount)) === netDue;
      } catch { return false; }
    })();
    if (!singleBalancedSaved) for (const r of draft.settlements) this.#manualSettlementKeys.add(r.key);
    this.#publish({ draft, dirty, entries: emptyEntries(), lineEdit: null, errors: [], notice: null, totals: null }); return true;
  }
  markUnchanged(ref: SalesProposal): boolean {
    if (!this.#seeded || this.#state.disposed || this.#state.draft !== ref || this.#state.lineEdit || Object.values(this.#state.entries).flat().some(e => e.product || e.query.trim())) return false;
    this.#publish({ dirty: false, notice: null }); return true;
  }
  #publish(patch: Partial<SalesProposalSnapshot>) { this.#state = freeze({ ...this.#state, ...patch }); for (const fn of [...this.#listeners]) try { fn(); } catch {} }
  #cancelRead() { this.#seq++; this.#request?.abort(); this.#request = null; }
  #computeNetDue(draft: SalesProposal, entries: SalesProposalSnapshot['entries'], lineEdit: SalesProposalSnapshot['lineEdit']): bigint | null {
    const lines: SalesProposalPricingLine[] = draft.lines.map(r => lineEdit?.key === r.key ? lineEdit : r);
    for (const e of Object.values(entries).flat().filter(r => r.product).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) lines.push({ ...e, product: e.product! });
    const s = salesProposalMoney({ ...draft, lines }); return s ? BigInt(s.netDueMinor) : null;
  }
  #syncAutoSettlements(draft: SalesProposal, entries: SalesProposalSnapshot['entries'], lineEdit: SalesProposalSnapshot['lineEdit']): SalesProposal {
    if (!draft.settlements.length) return draft;
    const autoRows = draft.settlements.filter(r => !this.#manualSettlementKeys.has(r.key));
    if (autoRows.length !== 1) return draft;
    const autoRow = autoRows[0]!, netDue = this.#computeNetDue(draft, entries, lineEdit);
    if (netDue === null) return draft;
    let other = 0n;
    for (const r of draft.settlements) { if (r.key === autoRow.key) continue; try { other += (r.direction === 'RECEIVE' ? 1n : -1n) * amount(r.amount); } catch { return draft; } }
    const rem = netDue - other;
    if (rem === 0n && autoRow.amount === '') return draft;
    if (draft.settlements.length > 1) {
      const expectedDirection: 'RECEIVE' | 'REFUND' = netDue < 0n ? 'REFUND' : 'RECEIVE';
      if (autoRow.direction !== expectedDirection) return draft;
      if ((rem < 0n && expectedDirection === 'RECEIVE') || (rem > 0n && expectedDirection === 'REFUND')) return draft;
    }
    const direction: 'RECEIVE' | 'REFUND' = draft.settlements.length > 1 ? autoRow.direction : (rem < 0n ? 'REFUND' : 'RECEIVE'), nextAmount = fmtMinor(rem);
    if (autoRow.direction === direction && autoRow.amount === nextAmount) return draft;
    return { ...draft, settlements: draft.settlements.map(r => r.key === autoRow.key ? { ...r, direction, amount: nextAmount } : r) };
  }
  #edit(draft: SalesProposal): boolean {
    if (this.#state.disposed || this.#state.draft.businessType === 'EXCHANGE') return false;
    this.#rev++;
    const businessType = this.#savedSignedSale ? 'SALE' : salesBusinessType(salesBusinessMode(draft.businessType));
    this.#publish({ draft: this.#syncAutoSettlements({ ...draft, businessType }, this.#state.entries, this.#state.lineEdit), dirty: true, errors: [], notice: null, totals: null }); return true;
  }
  setHeader(patch: Pick<Partial<SalesProposal>, 'businessDate' | 'note' | 'orderDiscount'>) { return this.#edit({ ...this.#state.draft, ...patch }); }
  selectResponsibleStaff(v: { readonly id: string; readonly name: string }): boolean {
    try { entityId('staff', v.id); if (typeof v.name !== 'string') return false; } catch { return false; }
    return this.#edit({ ...this.#state.draft, responsible: { id: v.id, name: v.name } });
  }
  clearResponsibleStaff(): boolean {
    if (this.#state.disposed) return false;
    return this.#edit({ ...this.#state.draft, responsible: null });
  }
  setBusinessType(bt: SalesProposal['businessType']): boolean {
    if (!['SALE', 'RETURN'].includes(bt) || this.#savedSignedSale && bt !== 'SALE') return false;
    if (bt === 'SALE' && this.#state.entries.IN.some(e => e.product || e.query.trim())) { this.#publish({ notice: '退回商品还有未完成录入，请先在“录入退回商品”中完成或清除，再切换销售。' }); return false; }
    if (this.#state.draft.businessType === 'EXCHANGE' || bt === 'RETURN' && this.#state.entries.OUT.some(e => e.product || e.query.trim())) return false;
    const lines = bt === 'RETURN' ? this.#state.draft.lines.map(l => ({ ...l, quantity: returnQty(l.quantity) })) : this.#state.draft.lines;
    return this.#edit({ ...this.#state.draft, businessType: bt, lines, orderDiscount: '0.00' });
  }
  setBusinessMode(mode: SalesBusinessMode): boolean {
    if (this.#state.disposed || this.#state.draft.businessType === 'EXCHANGE' || this.#state.lineEdit || mode !== 'SALE' && mode !== 'RETURN_EXCHANGE' || this.#savedSignedSale && mode !== 'SALE') return false;
    if (mode === salesBusinessMode(this.#state.draft.businessType)) return true;
    const defQty = (raw: string) => { if (!/^[+-]?\d{1,19}$/.test(raw)) return raw; const v = BigInt(raw), m = v < 0n ? -v : v; return (mode === 'RETURN_EXCHANGE' ? -m : m).toString(); };
    const lines = this.#state.draft.lines.map(r => ({ ...r, quantity: defQty(r.quantity) }));
    const selected = Object.values(this.#state.entries).flat().filter(e => !!e.product).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(e => ({ ...e, quantity: defQty(e.quantity) }));
    const entries = emptyEntries();
    if (selected.length) { const dir = mode === 'SALE' ? 'OUT' : 'IN'; for (const k of ['IN', 'OUT'] as const) entries[k] = [emptyEntry(k, `entry-${k}-${++this.#nextEntry}`)]; entries[dir] = [...selected, ...entries[dir]]; }
    this.#cancelRead(); this.#settleTarget = null; this.#entryTarget = null; this.#inlineSettle = false; this.#manualSettlementKeys.clear(); this.#rev++;
    this.#publish({ draft: { ...this.#state.draft, businessType: salesBusinessType(mode), lines, orderDiscount: '0.00', settlements: [] }, entries, picker: null, dirty: true, errors: [], notice: null, totals: null }); return true;
  }
  #lineKey(k: string): string | null { const rs = this.#state.draft.lines; if (rs.some(r => r.key === k)) return k; const m = rs.filter(r => r.sku?.id === k); return m.length === 1 ? m[0]!.key : null; }
  updateLine(k: string, patch: Partial<Pick<SalesProposalLine, 'quantity' | 'dealPrice' | 'pricingRule' | 'discount' | 'isGift' | 'zeroConfirmed'>>): boolean {
    const key = this.#lineKey(k); if (!key) return false;
    if (patch.quantity !== undefined && this.#state.draft.businessType === 'RETURN') patch = { ...patch, quantity: returnQty(patch.quantity) };
    return this.#edit({ ...this.#state.draft, lines: this.#state.draft.lines.map(r => r.key === key ? { ...r, ...patch } : r) });
  }
  removeLine(k: string): boolean { const key = this.#lineKey(k); if (!key) return false; if (this.#state.lineEdit?.key === key) this.cancelLineEdit(); return this.#edit({ ...this.#state.draft, lines: this.#state.draft.lines.filter(r => r.key !== key) }); }
  restoreLine(line: SalesProposalLine, index: number, expectedDraft?: SalesProposal): boolean {
    const rows = this.#state.draft.lines;
    if (this.#state.disposed || this.#state.lineEdit || (expectedDraft && this.#state.draft !== expectedDraft) || rows.length >= 200 || rows.some(r => r.key === line.key)) return false;
    const at = Math.max(0, Math.min(index, rows.length));
    return this.#edit({ ...this.#state.draft, lines: [...rows.slice(0, at), line, ...rows.slice(at)] });
  }
  beginLineEdit(key: string): boolean {
    const orig = this.#state.draft.lines.find(r => r.key === key);
    if (this.#state.disposed || !orig || this.#seeded && !this.#state.draft.hall) return false;
    if (this.#state.lineEdit && this.#state.lineEdit.key !== key) { this.#publish({ notice: '请先确认或取消当前行的改选。' }); return false; }
    if (!this.#state.lineEdit) { this.closePicker(); this.#settleTarget = null; this.#entryTarget = null; this.#publish({ lineEdit: { key, original: orig, quantity: orig.quantity, dealPrice: orig.dealPrice, pricingRule: orig.pricingRule, discount: orig.discount, isGift: orig.isGift, zeroConfirmed: orig.zeroConfirmed, product: orig.product, sku: orig.sku, ...salesProposalLineSelection(orig), skuPage: 1 } }); }
    return true;
  }
  async openLinePicker(key: string, kind: 'product' | 'sku' = 'sku') { if (!this.beginLineEdit(key)) return; await this.#read(kind, '', kind === 'sku' ? this.#state.lineEdit!.skuPage : 1, kind === 'sku' ? this.#state.lineEdit!.product : null, null); }
  confirmLineEdit(): boolean {
    const edit = this.#state.lineEdit, draft = this.#state.draft;
    if (this.#state.disposed || this.#state.picker || !edit) return false;
    const identity = this.#localLineIdentity(edit);
    if (!identity) { this.#publish({ notice: '请选择商品实际组内的完整规格；改选及原单输入均已保留。' }); return false; }
    if (draft.lines.find(r => r.key === edit.key) !== edit.original) { this.#publish({ notice: '原行已变化，请取消改选后重新选择。' }); return false; }
    const changed = this.#edit({ ...draft, lines: draft.lines.map(r => {
      if (r.key !== edit.key) return r;
      const { sourceSnapshot, sourceLine, sku: _s, specification: _sp, ...ret } = r, orig = this.#savedLines.get(r.key), restored = !!identity.sku && orig?.skuId === identity.sku.id, { category: _c, ...curP } = edit.product;
      const product = restored ? { ...curP, retailPrice: orig.product.retailPrice, ...(orig.product.category ? { category: orig.product.category } : {}) } : sourceSnapshot && edit.product === r.product ? { ...edit.product, retailPrice: null } : edit.product;
      return { ...ret, quantity: edit.quantity, dealPrice: edit.dealPrice, pricingRule: edit.pricingRule, discount: edit.discount, isGift: edit.isGift, zeroConfirmed: edit.zeroConfirmed, ...(restored ? { sourceSnapshot: orig!.snapshot, ...(sourceLine ? { sourceLine } : {}) } : {}), product, ...identity };
    }) });
    if (changed) this.#publish({ lineEdit: null, ...(this.#state.draft.lines.find(r => r.key === edit.key)?.product.retailPrice === null ? { notice: '新规格参考价尚未读到。可重新选择商品核对参考价，或明确填写成交单价；未确认价格不会保存。' } : {}) });
    return changed;
  }
  updateLineEdit(patch: Partial<Pick<SalesProposalLine, 'quantity' | 'dealPrice' | 'pricingRule' | 'discount' | 'isGift' | 'zeroConfirmed'>>): boolean {
    const edit = this.#state.lineEdit; if (!edit || this.#state.disposed) return false;
    if (patch.quantity !== undefined && this.#state.draft.businessType === 'RETURN') patch = { ...patch, quantity: returnQty(patch.quantity) };
    const nextEdit = { ...edit, ...patch };
    this.#publish({ draft: this.#syncAutoSettlements(this.#state.draft, this.#state.entries, nextEdit), lineEdit: nextEdit, errors: [], notice: null }); return true;
  }
  cancelLineEdit() { this.closePicker(); if (!this.#state.disposed) this.#publish({ draft: this.#syncAutoSettlements(this.#state.draft, this.#state.entries, null), lineEdit: null }); }
  #entry(d: 'IN' | 'OUT', key?: string) { const rs = this.#state.entries[d]; return key === undefined ? rs.at(-1) : rs.find(r => r.key === key); }
  #replaceEntry(d: 'IN' | 'OUT', entry: SalesProposalEntry) {
    const filled = !!entry.product || !!entry.query.trim(); entry = { ...entry, order: filled ? entry.order ?? ++this.#nextEntryOrder : null };
    const entries = { ...this.#state.entries, [d]: this.#state.entries[d].map(r => r.key === entry.key ? entry : r) };
    for (const k of ['IN', 'OUT'] as const) { const blank = k === d && !filled ? entry : entries[k].find(r => !r.product && !r.query.trim()); entries[k] = entries[k].filter(r => r.product || r.query.trim() || r === blank); if (!blank) entries[k] = [...entries[k], emptyEntry(k, `entry-${k}-${++this.#nextEntry}`)]; }
    this.#rev++; this.#publish({ draft: this.#syncAutoSettlements(this.#state.draft, entries, this.#state.lineEdit), entries, dirty: true, errors: [], notice: null });
  }
  updateEntry(d: 'IN' | 'OUT', patch: Partial<Pick<SalesProposalEntry, 'query' | 'quantity' | 'dealPrice' | 'pricingRule' | 'discount' | 'isGift' | 'zeroConfirmed'>>, key?: string) {
    const entry = this.#entry(d, key); if (this.#state.disposed || !entry || d === 'OUT' && this.#state.draft.businessType === 'RETURN') return;
    if (patch.quantity !== undefined && this.#state.draft.businessType === 'RETURN') patch = { ...patch, quantity: returnQty(patch.quantity) };
    this.#replaceEntry(d, { ...entry, ...patch, ...(patch.query !== undefined && patch.query !== entry.product?.code ? { product: null, sku: null, color: null, fit: null, defaultFit: null, size: null, sizeGroup: null, skuPage: 1 } : {}) });
  }
  clearEntry(d: 'IN' | 'OUT', key?: string) {
    const entry = this.#entry(d, key); if (this.#state.disposed || !entry) return;
    this.closePicker(); const rows = this.#state.entries[d].filter(r => r !== entry);
    if (!rows.some(r => !r.product && !r.query.trim())) rows.push(emptyEntry(d, `entry-${d}-${++this.#nextEntry}`));
    this.#rev++; const next = { ...this.#state.entries, [d]: rows };
    this.#publish({ draft: this.#syncAutoSettlements(this.#state.draft, next, this.#state.lineEdit), entries: next, dirty: true, errors: [], notice: null });
  }
  finalizeEntriesBefore(d: 'IN' | 'OUT', key: string) {
    if (this.#state.disposed || this.#state.lineEdit || !this.#entry(d, key)) return;
    for (const e of this.#state.entries[d]) {
      if (e.key === key || !e.sku || !this.canAppendEntry(d, e.key) || !/^-?[1-9]\d{0,18}$/.test(e.quantity) || this.#state.draft.lines.length >= 200) break;
      try { quantity(e.quantity); } catch { break; }
      if (!this.appendEntry(d, e.key)) break;
    }
  }
  async openEntryPicker(d: 'IN' | 'OUT', kind: 'product' | 'sku', key?: string) {
    if (this.#state.draft.businessType === 'RETURN' && d === 'OUT') return;
    const e = this.#entry(d, key); if (this.#state.disposed || !e || this.#state.lineEdit || kind === 'sku' && !e.product) return;
    if (this.#seeded && !this.#state.draft.hall) { this.closePicker(); this.#publish({ notice: '请先选择营业厅，再查询商品；已输入的搜索内容已保留。' }); return; }
    this.#entryTarget = { direction: d, key: e.key }; this.#settleTarget = null; this.#inlineSettle = false;
    await this.#read(kind, kind === 'product' ? e.query : '', kind === 'sku' ? e.skuPage : 1, kind === 'sku' ? e.product : null, null);
  }
  selectSpec(kind: 'color' | 'fit' | 'size', id: string): boolean {
    const picker = this.#state.picker, target = this.#entryTarget, edit = this.#state.lineEdit, sel = edit ?? (target ? this.#entry(target.direction, target.key) : null);
    if (this.#state.disposed || picker?.kind !== 'sku' || picker.phase !== 'ready' || !sel?.product || picker.product?.id !== sel.product.id) return false;
    const rows = picker.specSkus ?? picker.result!.items as readonly CurrentFormSku[];
    let patch: Partial<Pick<SalesProposalEntry, 'color' | 'fit' | 'defaultFit' | 'size' | 'sizeGroup' | 'sku'>>;
    if (kind === 'size') {
      const legacy = rows.find(r => r.id === id || r.sizeId === id), sizeId = legacy?.sizeId ?? id;
      const group = this.#state.sizeGroups.groups.find(g => g.sizes.some(s => s.id === sizeId)), chosen = group?.sizes.find(s => s.id === sizeId) ?? (!this.#reader.readSizeGroups && legacy ? { id: legacy.sizeId, name: legacy.sizeName } : null);
      if (!chosen || !sel.color || !sel.fit) return false;
      const sku = rows.find(r => r.productId === sel.product!.id && r.colorId === sel.color!.id && r.fitId === sel.fit!.id && r.sizeId === chosen.id) ?? null;
      patch = { size: { id: chosen.id, name: chosen.name }, sizeGroup: group ? { id: group.id, name: group.name } : null, sku };
    } else {
      const row = documentSpecOptions(rows, kind, sel).find(r => kind === 'color' ? r.colorId === id : r.fitId === id); if (!row) return false;
      if (kind === 'color') {
        const entry = !edit && target ? this.#entry(target.direction, target.key) : null;
        const manualFit = !entry?.defaultFit && sel.fit && rows.some(s => s.colorId === row.colorId && s.fitId === sel.fit!.id) ? sel.fit : null;
        const autoFit = !manualFit && !this.#seeded && entry && picker.specSkus ? defaultDocumentFit(standardDocumentFitSkus(picker.specSkus), row.colorId) : null;
        patch = { color: { id: row.colorId, name: row.colorName }, fit: manualFit ?? autoFit, ...(entry ? { defaultFit: autoFit } : {}), size: null, sizeGroup: null, sku: null };
      } else patch = { fit: { id: row.fitId, name: row.fitName }, ...(!edit ? { defaultFit: null } : {}), size: null, sizeGroup: null, sku: null };
    }
    if (edit) this.#publish({ lineEdit: { ...edit, ...patch, skuPage: picker.page } });
    else if (target) { const e = this.#entry(target.direction, target.key); if (e) this.#replaceEntry(target.direction, { ...e, ...patch, skuPage: picker.page }); }
    this.closePicker(); return true;
  }
  selectSpecWithAutoComplete(kind: 'color' | 'fit' | 'size', id: string): { readonly ok: boolean; readonly completed: boolean } {
    const picker = this.#state.picker, target = this.#entryTarget, edit = this.#state.lineEdit;
    const rows = picker?.kind === 'sku' && picker.phase === 'ready' ? (picker.specSkus ?? picker.result?.items as readonly CurrentFormSku[] ?? []) : [], groups = this.#state.sizeGroups.groups;
    const ok = this.selectSpec(kind, id); if (!ok || kind === 'size') return { ok, completed: ok && kind === 'size' };
    const cur = edit ? this.#state.lineEdit : target ? this.#entry(target.direction, target.key) : null;
    if (!cur?.product || !rows.length) return { ok, completed: false };
    const { color, fit, size, sizeGroup, sku } = resolveAutoSpecs(rows, groups, cur.product, cur, false);
    if (color !== cur.color || fit !== cur.fit || size !== cur.size || sku !== cur.sku) {
      const patch = { color, fit, size, sizeGroup, sku };
      if (edit && this.#state.lineEdit) this.#publish({ lineEdit: { ...this.#state.lineEdit, ...patch } });
      else if (target) { const latest = this.#entry(target.direction, target.key); if (latest) this.#replaceEntry(target.direction, { ...latest, ...patch }); }
    }
    return { ok, completed: !!(color && fit && size) };
  }
  async selectProductWithAutoSpecs(id: string): Promise<{ readonly ok: boolean; readonly completed: boolean }> {
    const target = this.#entryTarget, edit = this.#state.lineEdit, ok = await this.select(id);
    if (!ok || this.#state.disposed || !this.#scope.active) return { ok, completed: false };
    const cur = edit ? this.#state.lineEdit : target ? this.#entry(target.direction, target.key) : null;
    if (!cur?.product?.sizeGroupId) return { ok, completed: false };
    const product = cur.product; await this.#read('sku', '', 1, product, null);
    if (this.#state.disposed || !this.#scope.active) return { ok, completed: false };
    const latest = edit ? this.#state.lineEdit : target ? this.#entry(target.direction, target.key) : null, picker = this.#state.picker;
    if (!latest || latest.product?.id !== product.id || picker?.kind !== 'sku' || picker.phase !== 'ready' || picker.product?.id !== product.id) { if (picker?.kind === 'sku') this.closePicker(); return { ok, completed: false }; }
    const { color, fit, defaultFit, size, sizeGroup, sku } = resolveAutoSpecs(picker.specSkus ?? [], this.#state.sizeGroups.groups, product, { color: null, fit: null, size: null, sizeGroup: null, sku: null }, !this.#seeded && !edit);
    this.closePicker();
    if (color || fit || size || sku) {
      if (edit && this.#state.lineEdit) this.#publish({ lineEdit: { ...this.#state.lineEdit, color, fit, size, sizeGroup, sku } });
      else if (target) { const row = this.#entry(target.direction, target.key); if (row) this.#replaceEntry(target.direction, { ...row, color, fit, defaultFit, size, sizeGroup, sku }); }
    }
    return { ok, completed: !!(color && fit && size) };
  }
  #localLineIdentity(r: { readonly product: CurrentFormProduct; readonly sku: CurrentFormSku | null; readonly color: SalesSpecChoice | null; readonly fit: SalesSpecChoice | null; readonly size: SalesSpecChoice | null; readonly sizeGroup: SalesSpecChoice | null }): Pick<Extract<SalesProposalLine, { sku: CurrentFormSku }>, 'sku'> | Pick<Extract<SalesProposalLine, { sku: null }>, 'sku' | 'specification'> | null {
    if (r.sku) return r.sku.productId === r.product.id && (!r.color || r.sku.colorId === r.color.id) && (!r.fit || r.sku.fitId === r.fit.id) && (!r.size || r.sku.sizeId === r.size.id) ? { sku: r.sku } : null;
    if (!r.color || !r.fit || !r.size || !r.product.sizeGroupId || r.sizeGroup?.id !== r.product.sizeGroupId || !this.#dictionaryGroups.get(r.product.sizeGroupId)?.sizes.some(s => s.id === r.size!.id)) return null;
    return { sku: null, specification: { color: r.color, fit: r.fit, size: r.size, sizeGroup: r.sizeGroup } };
  }
  get canConfirmLineEdit() { const e = this.#state.lineEdit; return !!e && !this.#state.picker && !!this.#localLineIdentity(e) && this.#state.draft.lines.find(r => r.key === e.key) === e.original; }
  canAppendEntry(d: 'IN' | 'OUT', key?: string) { const e = this.#entry(d, key); return !!e?.product && e.query === e.product.code && !!this.#localLineIdentity({ ...e, product: e.product }); }
  appendEntry(d: 'IN' | 'OUT', key?: string): boolean {
    const e = this.#entry(d, key), draft = this.#state.draft, id = e?.product ? this.#localLineIdentity({ ...e, product: e.product }) : null;
    if (this.#state.disposed || this.#state.lineEdit || !e?.product || e.query !== e.product.code || !id) { this.#publish({ notice: e?.size && !e.sku ? `所选 ${e.product?.code ?? ''} / ${e.color?.name ?? ''} / ${e.fit?.name ?? ''} / ${e.size.name} 尚无真实 SKU；数量、价格及尺码输入已保留。` : '请选择款号、颜色、版型及尺码后完成录入。' }); return false; }
    if (draft.lines.length >= 200 || !/^-?[1-9]\d{0,18}$/.test(e.quantity) || draft.businessType !== 'SALE' && e.quantity.startsWith('-') !== (d === 'IN')) { this.#publish({ notice: '请核对当前分区的数量方向及 200 行上限；输入已保留。' }); return false; }
    try { quantity(e.quantity); } catch { this.#publish({ notice: '数量超出可用范围，输入已保留。' }); return false; }
    this.closePicker();
    const ok = this.#edit({ ...draft, lines: [...draft.lines, { key: `local-line-${++this.#nextLine}`, ...id, product: e.product, quantity: e.quantity, dealPrice: e.dealPrice, pricingRule: e.pricingRule, discount: e.discount, isGift: e.isGift, zeroConfirmed: e.zeroConfirmed }] });
    if (ok) this.clearEntry(d, e.key);
    return ok;
  }
  flushEntries(): boolean { for (const d of ['IN', 'OUT'] as const) for (const e of this.#state.entries[d]) if ((e.product || e.query.trim()) && !this.appendEntry(d, e.key)) return false; return true; }
  addSettlement(): boolean {
    const draft = this.#state.draft; if (this.#state.disposed) return false;
    this.#touchedDefaults.add('settlement');
    if (!draft.hall || draft.settlements.length >= 3) { this.#publish({ notice: !draft.hall ? '请先选择营业厅，再添加收退款。' : '最多添加3笔收退款，原输入已保留。' }); return false; }
    let existing = 0n;
    try { for (const r of draft.settlements) existing += (r.direction === 'RECEIVE' ? 1n : -1n) * amount(r.amount); }
    catch { this.#publish({ notice: '请先为已有收退款行填写有效金额，再添加下一笔；原输入已保留。' }); return false; }
    const net = this.#computeNetDue(draft, this.#state.entries, this.#state.lineEdit), rem = net === null ? null : net - existing;
    const expectedDirection: 'RECEIVE' | 'REFUND' = (net !== null && net < 0n) || draft.businessType === 'RETURN' ? 'REFUND' : 'RECEIVE';
    const overshot = rem !== null && ((rem < 0n && expectedDirection === 'RECEIVE') || (rem > 0n && expectedDirection === 'REFUND'));
    const singleAutoBalanced = draft.settlements.length === 1 && !this.#manualSettlementKeys.has(draft.settlements[0]!.key) && rem === 0n;
    if (!singleAutoBalanced) for (const r of draft.settlements) this.#manualSettlementKeys.add(r.key);
    const auto = rem !== null && rem !== 0n && !overshot, key = `local-settlement-${++this.#nextSettle}`;
    if (singleAutoBalanced || overshot) this.#manualSettlementKeys.add(key);
    return this.#edit({ ...draft, settlements: [...draft.settlements, { key, method: null, account: null, direction: auto && rem! < 0n ? 'REFUND' : expectedDirection, amount: auto ? fmtMinor(rem!) : '' }] });
  }
  async openPaymentPicker(key: string | null, kind: 'paymentMethod' | 'paymentAccount') {
    const row = this.#state.draft.settlements.find(r => r.key === key);
    if (this.#state.disposed || this.#state.lineEdit || key !== null && !row || kind === 'paymentAccount' && (!this.#state.draft.hall || !row?.method)) return;
    this.#touchedDefaults.add('settlement'); this.#entryTarget = null; this.#settleTarget = key; this.#inlineSettle = true;
    await this.#read(kind, '', 1, null, kind === 'paymentAccount' ? row!.method : null);
  }
  updateSignedSettlement(key: string | null, raw: string): boolean {
    if (this.#state.disposed) return false;
    this.#touchedDefaults.add('settlement');
    const dir: 'RECEIVE' | 'REFUND' = raw.startsWith('-') ? 'REFUND' : 'RECEIVE', amt = raw.startsWith('-') ? raw.slice(1) : raw;
    if (key === null && !this.#state.draft.hall && !this.#state.draft.settlements.length) {
      const k = `local-settlement-${++this.#nextSettle}`; this.#manualSettlementKeys.add(k);
      return this.#edit({ ...this.#state.draft, settlements: [{ key: k, method: null, account: null, direction: dir, amount: amt }] });
    }
    if (key === null) { if (!this.addSettlement()) return false; key = this.#state.draft.settlements.at(-1)!.key; }
    return this.updateSettlement(key, { direction: dir, amount: amt });
  }
  updateSettlement(key: string, patch: { readonly amount?: string; readonly direction?: 'RECEIVE' | 'REFUND' }): boolean {
    if (!this.#state.draft.settlements.some(r => r.key === key)) return false;
    this.#touchedDefaults.add('settlement'); if (patch.amount !== undefined) this.#manualSettlementKeys.add(key);
    return this.#edit({ ...this.#state.draft, settlements: this.#state.draft.settlements.map(r => r.key === key ? { ...r, ...patch } : r) });
  }
  removeSettlement(key: string) { this.#touchedDefaults.add('settlement'); this.#manualSettlementKeys.delete(key); return this.#edit({ ...this.#state.draft, settlements: this.#state.draft.settlements.filter(r => r.key !== key) }); }
  clearReference(kind: 'hall' | 'salesperson' | 'customer' | 'warehouse' | 'paymentMethod' | 'paymentAccount', paymentKey?: string): boolean {
    if (this.#state.disposed) return false;
    this.closePicker(); const draft = this.#state.draft;
    if (kind === 'salesperson') this.#salespersonDefaultClosed = true;
    if (kind === 'paymentMethod' || kind === 'paymentAccount') { this.#touchedDefaults.add('settlement'); return this.#edit({ ...draft, settlements: draft.settlements.map(r => r.key === paymentKey ? { ...r, account: null, ...(kind === 'paymentMethod' ? { method: null } : {}) } : r) }); }
    if (kind === 'hall') { (['hall', 'customer', 'warehouse', 'settlement'] as const).forEach(k => this.#touchedDefaults.add(k)); return this.#edit({ ...draft, hall: null, salesperson: null, customer: null, warehouse: null, settlements: draft.settlements.map(r => ({ ...r, method: null, account: null })) }); }
    if (kind === 'customer' || kind === 'warehouse') this.#touchedDefaults.add(kind);
    return this.#edit({ ...draft, [kind]: null });
  }
  clearSalesperson() { return this.clearReference('salesperson'); }
  #catalogueContext(): CurrentFormLineContext { const h = this.#state.draft.hall; return h ? { kind: 'SALES', hallId: entityId('hall', h.id) } : { kind: 'SALES_DRAFT' }; }
  get canScan() { return !this.#state.disposed && !!this.#reader.readBarcode && (!this.#seeded || !!this.#state.draft.hall && !!this.#state.draft.warehouse); }
  readonly #loadingScanners = new Set<DocumentScanController>();
  createScanner(direction: 'IN' | 'OUT', inlineEntryKey?: string): DocumentScanController {
    const ctrl = new DocumentScanController({
      timeoutMs: 3_000, scope: this.#scope, ...(this.#onAccessFailure ? { onAccessFailure: this.#onAccessFailure } : {}),
      target: () => { const { hall, warehouse, businessType } = this.#state.draft; return this.canScan && !this.#state.lineEdit && !(direction === 'IN' && businessType === 'SALE' && !this.#savedSignedSale) && !(direction === 'OUT' && businessType === 'RETURN') ? { key: `${this.#rev}:${direction}`, context: hall && warehouse ? { kind: 'SALES', hallId: entityId('hall', hall.id), warehouseId: entityId('warehouse', warehouse.id) } : { kind: 'SALES_DRAFT' } } : null; },
      resolve: (q, s) => this.#reader.readBarcode!(q, s),
      apply: res => {
        const draft = this.#state.draft, matches = draft.lines.filter(r => r.sku?.id === res.sku.id && r.quantity.startsWith('-') === (direction === 'IN'));
        if (matches.length > 1) return { ok: false, message: '同规格有多条明细，请在原行明确修改数量；未选择或合并价格行。' };
        const ex = matches[0]; if (!ex && draft.lines.length >= 200) return { ok: false, message: '本草稿最多 200 行，未新增明细。' };
        try {
          if (ex && !/^-?[1-9]\d{0,18}$/.test(ex.quantity)) throw Error();
          const next = ex ? (quantity(ex.quantity) + (direction === 'IN' ? -1n : 1n)).toString() : direction === 'IN' ? '-1' : '1'; quantity(next);
          const product: CurrentFormProduct = { id: res.sku.productId, code: res.sku.productCode, name: res.sku.productName, retailPrice: null, minimumPriceAvailability: 'UNAVAILABLE' };
          const ok = this.#edit({ ...draft, lines: ex ? draft.lines.map(r => r === ex ? { ...r, quantity: next } : r) : [...draft.lines, { key: `local-line-${++this.#nextLine}`, sku: res.sku, product, quantity: next, dealPrice: '', pricingRule: 'UNIT_PRICE', discount: '', isGift: false, zeroConfirmed: false }] });
          if (ok && inlineEntryKey) this.clearEntry(direction, inlineEntryKey);
          return { ok, message: ok ? `已录入 ${res.sku.skuCode}，数量 ${next}。${ex ? '' : '请填写成交价。'}` : '当前草稿已关闭，未录入。' };
        } catch { return { ok: false, message: '原行数量尚未有效或已达上限，请先修正原行；未覆盖输入。' }; }
      },
    });
    ctrl.subscribe(() => { if (ctrl.getSnapshot().phase === 'loading') this.#loadingScanners.add(ctrl); else this.#loadingScanners.delete(ctrl); });
    return ctrl;
  }
  #scanReadyToSave() { if (!this.#loadingScanners.size) return true; this.#publish({ errors: ['正在核对条码，请等扫码完成再保存。'] }); return false; }
  async openPicker(kind: Exclude<SalesProposalPicker, 'sku' | 'paymentAccount'>) {
    if (this.#state.disposed) return;
    if (this.#state.lineEdit) { this.#publish({ notice: '请先确认或取消当前行的改选。' }); return; }
    if (kind === 'salesperson') this.#salespersonDefaultClosed = true;
    if (kind === 'hall' || kind === 'customer' || kind === 'warehouse') this.#touchedDefaults.add(kind);
    if (kind === 'paymentMethod') this.#touchedDefaults.add('settlement');
    if (kind !== 'hall' && kind !== 'salesperson' && (kind !== 'product' || this.#seeded) && !this.#state.draft.hall) { this.#publish({ notice: '请先选择营业厅。' }); return; }
    this.#settleTarget = null; this.#entryTarget = null; this.#inlineSettle = false;
    await this.#read(kind, '', 1, null, null);
  }
  async openSettlementPicker(key: string) {
    if (this.#state.disposed || !this.#state.draft.hall || !this.#state.draft.settlements.some(r => r.key === key)) return;
    if (this.#state.lineEdit) { this.#publish({ notice: '请先确认或取消当前行的改选。' }); return; }
    this.#touchedDefaults.add('settlement'); this.#settleTarget = key; this.#entryTarget = null; this.#inlineSettle = false;
    await this.#read('paymentMethod', '', 1, null, null);
  }
  async search(search: string) { const p = this.#state.picker; if (p && p.kind !== 'sku') { if (p.kind === 'product' && this.#entryTarget) this.updateEntry(this.#entryTarget.direction, { query: search }, this.#entryTarget.key); await this.#read(p.kind, search, 1, p.product, p.method); } }
  async page(page: number) { const p = this.#state.picker; if (!p || p.phase !== 'ready' || !p.result || !Number.isSafeInteger(page) || page < 1 || BigInt(page - 1) * 20n >= p.result.exactTotal) return; await this.#read(p.kind, p.search, page, p.product, p.method); }
  loadMoreReferences() { return this.#loadMore('REFERENCE'); }
  loadMoreProducts() { return this.#loadMore('PRODUCT'); }
  async #loadMore(group: 'REFERENCE' | 'PRODUCT') { const p = this.#state.picker; if (!p || p.kind === 'sku' || (p.kind === 'product') !== (group === 'PRODUCT') || p.phase !== 'ready' || !p.result || BigInt(p.page) * 20n >= p.result.exactTotal) return; await this.#read(p.kind, p.search, p.page + 1, p.product, p.method, p.result); }
  async retry() { const p = this.#state.picker; if (p?.phase !== 'error') return; if (p.kind === 'sku') this.#dictionaryGroups.clear(); await this.#read(p.kind, p.search, p.page, p.product, p.method, p.appendingCandidates ? p.result : null); }
  closePicker() { const { picker, notice } = this.#state, clearErr = picker?.phase === 'error' && (notice === candidateReadFailure || notice === candidateSizeGroupFailure); this.#cancelRead(); this.#settleTarget = null; this.#entryTarget = null; this.#inlineSettle = false; if (!this.#state.disposed) this.#publish({ picker: null, ...(clearErr ? { notice: null } : {}) }); }
  async #read(kind: SalesProposalPicker, search: string, page: number, product: CurrentFormProduct | null, method: CurrentSalesReferenceItem | null, prev: CurrentFormPage<Candidate> | null = null) {
    if (this.#state.disposed) return;
    this.#cancelRead(); const seq = this.#seq, req = new AbortController(); this.#request = req;
    const signal = AbortSignal.any([req.signal, this.#scope.signal]), hall = this.#state.draft.hall;
    this.#publish({ picker: { kind, search, page, product, method, phase: 'loading', result: prev, ...(prev ? { appendingCandidates: true } : {}) }, ...(kind === 'sku' ? { sizeGroups: { phase: 'unavailable' as const, groups: [] } } : {}), notice: null });
    try {
      const hallId = hall ? entityId('hall', hall.id) : null;
      let result: CurrentFormPage<Candidate>;
      if (kind === 'product') result = await this.#reader.readProducts({ context: this.#catalogueContext(), search, page, pageSize: 20 }, signal);
      else if (kind === 'sku') {
        this.#specSkus.clear(); if (!product?.sizeGroupId) throw new Error('CURRENT_PRODUCT_SIZE_GROUP_MISSING');
        const complete = await readCompleteSkuPages(this.#skuPool, signal, (next, opSig) => this.#reader.readProductSkus({ context: this.#catalogueContext(), productId: product.id, page: next, pageSize: 20 }, opSig), page, product.id, product.sizeGroupId);
        if (signal.aborted || seq !== this.#seq || this.#state.disposed) return;
        result = complete.first; const key = `${hallId}:${product.id}`; this.#specSkus.set(key, complete.items);
        if (this.#reader.readSizeGroups) {
          const skus = complete.items, declared = product.sizeGroupId, projected = new Set(skus.map(s => s.sizeGroupId));
          if (projected.size > 1 || [...projected].some(id => id !== declared)) throw new Error('CURRENT_PRODUCT_SIZE_GROUP_CONFLICT');
          this.#dictionaryGroups.delete(declared);
          for (let next = 1; ; next++) {
            const data = await this.#reader.readSizeGroups({ search: '', page: next, pageSize: 100 }, signal);
            if (signal.aborted || seq !== this.#seq || this.#state.disposed) return;
            for (const g of data.items) this.#dictionaryGroups.set(g.id, g);
            if (data.items.some(g => g.id === declared) || next * data.pageSize >= data.total) break;
          }
          const actual = this.#dictionaryGroups.get(declared); if (!actual) throw new Error('CURRENT_PRODUCT_SIZE_GROUP_MISSING');
          this.#publish({ sizeGroups: { phase: 'ready', groups: [actual] } });
        }
      } else {
        const q: CurrentSalesReferenceQuery = kind === 'hall' ? { kind, hallId: null, search, page, pageSize: 20 } : kind === 'salesperson' || kind === 'paymentMethod' ? { kind, hallId, search, page, pageSize: 20 } : kind === 'paymentAccount' ? { kind, hallId: hallId!, paymentMethodId: entityId('paymentMethod', method!.id), search, page, pageSize: 20 } : { kind, hallId: hallId!, search, page, pageSize: 20 };
        result = await this.#reader.readSalesReferences(q, signal);
      }
      if (signal.aborted || seq !== this.#seq || this.#state.disposed) return;
      this.#publish({ picker: { kind, search, page, product, method, phase: 'ready', result: prev ? { ...result, items: [...new Map([...prev.items, ...result.items].map(r => [r.id, r])).values()] } : result, ...(kind === 'sku' ? { specSkus: this.#specSkus.get(`${hallId}:${product!.id}`) ?? [] } : {}) } });
    } catch (e) {
      if (signal.aborted || seq !== this.#seq || this.#state.disposed) return;
      if (e instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(e.kind)) { this.#scope.dispose(); try { this.#onAccessFailure?.(e); } catch {} return; }
      this.#publish({ picker: { kind, search, page, product, method, phase: 'error', result: prev, ...(prev ? { appendingCandidates: true } : {}) }, notice: e instanceof Error && e.message.startsWith('CURRENT_PRODUCT_SIZE_GROUP_') ? candidateSizeGroupFailure : candidateReadFailure });
    } finally { if (this.#request === req) this.#request = null; }
  }
  hallChangeRequiresReset(id: string) { const { draft } = this.#state; return !!(draft.hall && draft.hall.id !== id && (draft.customer || draft.salesperson || draft.warehouse || draft.lines.length || draft.settlements.length || this.#state.lineEdit || Object.values(this.#state.entries).flat().some(e => e.product || e.query.trim()))); }
  prepareHallChange(id: string): (() => boolean) | null {
    const { picker, draft, entries, lineEdit } = this.#state;
    if (this.#state.disposed || !this.#scope.active || picker?.kind !== 'hall' || (picker.phase !== 'ready' && !picker.appendingCandidates) || !this.hallChangeRequiresReset(id)) return null;
    const hall = picker.result?.items.find(r => r.id === id) as CurrentSalesReferenceItem | undefined;
    if (!hall || hall.hallId !== hall.id) return null;
    this.closePicker(); let consumed = false;
    return () => {
      if (consumed || this.#state.disposed || !this.#scope.active || this.#state.draft !== draft || this.#state.entries !== entries || this.#state.lineEdit !== lineEdit || this.#state.picker !== null) return false;
      consumed = true; this.#cancelRead(); this.#savedLines.clear(); this.#specSkus.clear(); this.#savedWarehouse = null;
      this.#settleTarget = null; this.#entryTarget = null; this.#inlineSettle = false; this.#salespersonDefaultClosed = true;
      (['hall', 'customer', 'warehouse', 'settlement'] as const).forEach(k => this.#touchedDefaults.add(k)); this.#manualSettlementKeys.clear(); this.#rev++;
      this.#publish({ draft: { ...draft, hall, customer: null, salesperson: null, warehouse: null, lines: [], settlements: [], orderDiscount: '0.00' }, entries: emptyEntries(), lineEdit: null, picker: null, dirty: true, errors: [], notice: null, totals: null }); return true;
    };
  }
  async select(id: string, initialQty: '1' | '-1' = '1'): Promise<boolean> {
    const p = this.#state.picker; if (this.#state.disposed || !p || (p.phase !== 'ready' && !p.appendingCandidates)) return false;
    const item = p.result?.items.find(r => r.id === id); if (!item) return false;
    if (p.kind === 'product' && (this.#entryTarget || this.#state.lineEdit)) {
      const prod = item as CurrentFormProduct, target = this.#entryTarget;
      if (this.#state.lineEdit) this.#publish({ lineEdit: { ...this.#state.lineEdit, product: prod, sku: null, color: null, fit: null, size: null, sizeGroup: null, skuPage: 1 } });
      else if (target) {
        const entry = this.#entry(target.direction, target.key); if (!entry) return false;
        if (this.#state.draft.lines.length + Object.values(this.#state.entries).flat().filter(r => r.product || r.query.trim()).length > 200) { this.#publish({ notice: '已达 200 行上限。请修改现有行。' }); return false; }
        this.#replaceEntry(target.direction, { ...entry, product: prod, query: prod.code, sku: null, color: null, fit: null, defaultFit: null, size: null, sizeGroup: null, skuPage: 1 });
      }
      this.closePicker(); return true;
    }
    if (p.kind === 'paymentMethod' && this.#inlineSettle) {
      const target = this.#settleTarget, draft = this.#state.draft; if (target === null && draft.settlements.length >= 3) return false;
      const row = draft.settlements.find(r => r.key === target); if (target !== null && !row) return false;
      this.closePicker();
      return this.#edit({ ...draft, settlements: row ? draft.settlements.map(v => v === row ? { ...v, method: item as CurrentSalesReferenceItem, account: null } : v) : [...draft.settlements, { key: `local-settlement-${++this.#nextSettle}`, method: item as CurrentSalesReferenceItem, account: null, direction: 'RECEIVE', amount: '' }] });
    }
    if (p.kind === 'product') { if (this.#state.lineEdit) this.#publish({ lineEdit: { ...this.#state.lineEdit, product: item as CurrentFormProduct, sku: null } }); await this.#read('sku', '', 1, item as CurrentFormProduct, null); return true; }
    if (p.kind === 'paymentMethod') { await this.#read('paymentAccount', '', 1, null, item as CurrentSalesReferenceItem); return true; }
    const draft = this.#state.draft;
    if (p.kind === 'sku') {
      const sku = item as CurrentFormSku;
      if (this.#state.lineEdit) { if (sku.productId !== p.product?.id) return false; this.#publish({ lineEdit: { ...this.#state.lineEdit, product: p.product!, sku, color: { id: sku.colorId, name: sku.colorName }, fit: { id: sku.fitId, name: sku.fitName }, size: { id: sku.sizeId, name: sku.sizeName }, sizeGroup: null } }); this.closePicker(); return true; }
      if (initialQty !== '1' && initialQty !== '-1') return false;
      if (draft.lines.length >= 200) { this.#publish({ notice: '已达 200 行上限。请修改现有行。' }); return false; }
      return this.#edit({ ...draft, lines: [...draft.lines, { key: `local-line-${++this.#nextLine}`, sku, product: p.product!, quantity: draft.businessType === 'RETURN' ? returnQty(initialQty) : initialQty, dealPrice: '', pricingRule: 'UNIT_PRICE', discount: '', isGift: false, zeroConfirmed: false }] });
    }
    if (p.kind === 'paymentAccount') {
      const target = this.#settleTarget;
      if (target !== null) { if (!draft.settlements.some(r => r.key === target)) { this.closePicker(); return false; } this.closePicker(); return this.#edit({ ...draft, settlements: draft.settlements.map(r => r.key === target ? { ...r, method: p.method!, account: item as CurrentSalesReferenceItem } : r) }); }
      if (draft.settlements.length >= 3) { this.#publish({ notice: '收退明细已达原生单据 3 行上限。' }); return false; }
      this.closePicker(); return this.#edit({ ...draft, settlements: [...draft.settlements, { key: `local-settlement-${++this.#nextSettle}`, method: p.method!, account: item as CurrentSalesReferenceItem, direction: 'RECEIVE', amount: '' }] });
    }
    if (p.kind === 'hall' && this.hallChangeRequiresReset(id)) { this.#publish({ notice: '切换营业厅会改变候选范围。请先确认重置草稿，再选择新厅。' }); return false; }
    if (p.kind === 'salesperson') this.#salespersonDefaultClosed = true;
    if (p.kind === 'hall' || p.kind === 'customer' || p.kind === 'warehouse') this.#touchedDefaults.add(p.kind);
    this.closePicker(); return this.#edit({ ...draft, [p.kind]: item });
  }
  get hasSpecificationInputs() { return this.#state.draft.lines.some(r => r.sku === null) || !!this.#state.lineEdit && !this.#state.lineEdit.sku || Object.values(this.#state.entries).flat().some(e => (e.product || e.query.trim()) && !e.sku); }
  get pricingLines(): readonly SalesProposalPricingLine[] | null {
    const { draft, lineEdit, entries } = this.#state; if (lineEdit && !draft.lines.includes(lineEdit.original)) return null;
    const lines: SalesProposalPricingLine[] = draft.lines.map(r => lineEdit?.key === r.key ? lineEdit : r);
    for (const e of Object.values(entries).flat().filter(e => e.product || e.query.trim()).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) { if (!e.product) return null; lines.push({ ...e, product: e.product }); }
    return lines;
  }
  #settlementErrors(allowRetainedMethod: ReadonlySet<string> = new Set()): string[] {
    return this.#state.draft.settlements.flatMap((r, i) => {
      const label = `第 ${i + 1} 笔${r.direction === 'REFUND' ? '退款' : r.direction === 'RECEIVE' ? '收款' : '收退款'}`, missM = !r.method && !allowRetainedMethod.has(r.key);
      if (missM || !r.account) return [`${label}：请选择${missM && !r.account ? '支付方式和资金账户' : missM ? '支付方式' : '资金账户'}。`];
      if (r.account.paymentMethodId !== (r.method?.id ?? null)) return [`${label}：资金账户和支付方式不匹配，请重新选。`];
      try { amount(r.amount); } catch { return [`${label}：请填写有效金额，最多两位小数。`]; }
      return r.direction !== 'REFUND' && r.direction !== 'RECEIVE' ? [`${label}：请核对收退款方向。`] : [];
    });
  }
  saveProposal(salesId: string | null, originalLines: ReadonlySet<string> = new Set(), originalSettlements: ReadonlySet<string> = new Set()): NativeSalesSaveProposal | null {
    const { draft, lineEdit, entries } = this.#state;
    if (this.#state.disposed || !this.#scope.active || !this.#scanReadyToSave()) return null;
    try {
      const headers = [!draft.hall && '营业厅', !draft.salesperson && !this.#seeded && '在职营业员', !draft.customer && '客户', !draft.warehouse && '出库仓'].filter(Boolean);
      const saveErrors = headers.length ? [`请选择${headers.join('、')}。`] : this.#settlementErrors(originalSettlements);
      if (saveErrors.length) { this.#publish({ errors: saveErrors, notice: '还没保存，已保留你填的内容。' }); return null; }
      if (!draft.hall || !draft.customer || !draft.warehouse) return null;
      if (draft.warehouse.hallId !== draft.hall.id && !(this.#savedWarehouse?.hallId === draft.hall.id && this.#savedWarehouse.warehouseId === draft.warehouse.id)) { this.#publish({ errors: ['出库仓不属于所选营业厅，请重新选。'], notice: '还没保存，已保留你填的内容。' }); return null; }
      if (this.#savedSignedSale && amount(draft.orderDiscount) !== amount(this.#savedDiscount!)) throw Error();
      const pricing = this.pricingLines; if (!pricing) throw Error();
      const yuan = (raw: string) => fmtMinor(amount(raw));
      const sel = (r: { readonly product: CurrentFormProduct; readonly sku: CurrentFormSku | null; readonly color: SalesSpecChoice | null; readonly fit: SalesSpecChoice | null; readonly size: SalesSpecChoice | null; readonly sizeGroup: SalesSpecChoice | null }) => { const id = this.#localLineIdentity(r); if (!id) throw Error(); return id.sku ? { skuId: id.sku.id } : { spec: { productId: r.product.id, colorId: id.specification.color.id, fitId: id.specification.fit.id, sizeId: id.specification.size.id } }; };
      const price = (r: SalesProposalPricingLine) => {
        const old = salesUnchangedSourceLine(r);
        if (old) return { quantity: old.quantity, dealPrice: yuan(r.dealPrice), pricingRule: old.pricingRule, discountTenths: old.discountTenths, isGift: old.isGift, zeroConfirmed: old.zeroConfirmed };
        if (r.pricingRule === null || r.isGift === null || r.zeroConfirmed === null) return { quantity: r.quantity, dealPrice: yuan(r.dealPrice), pricingRule: r.pricingRule, discountTenths: r.pricingRule === 'DISCOUNT' ? parseTenths(r.discount) : null, isGift: r.isGift, zeroConfirmed: r.zeroConfirmed };
        const v = r.isGift ? 0n : r.pricingRule === 'UNIT_PRICE' ? amount(r.dealPrice) : r.product.retailPrice === null ? null : discountUnitPrice(minorAmount(amount(r.product.retailPrice).toString()), parseTenths(r.discount));
        if (v === null || v === 0n && !r.isGift && !r.zeroConfirmed) throw Error();
        return { quantity: r.quantity, dealPrice: r.isGift ? r.pricingRule === 'DISCOUNT' ? null : '0.00' : fmtMinor(v), pricingRule: r.pricingRule, discountTenths: r.pricingRule === 'DISCOUNT' ? parseTenths(r.discount) : null, isGift: r.isGift, zeroConfirmed: r.zeroConfirmed };
      };
      const lines: NativeSalesSaveProposal['lines'][number][] = draft.lines.map(r => {
        const ed = lineEdit?.key === r.key ? lineEdit : null; if (ed && ed.original !== r) throw Error();
        return { existingLineId: originalLines.has(r.key) ? r.key : null, ...(ed ? sel(ed) : r.sku ? { skuId: r.sku.id } : sel({ product: r.product, sku: null, ...r.specification })), ...price(ed ?? r) };
      });
      for (const d of ['IN', 'OUT'] as const) for (const e of entries[d]) if (e.product || e.query.trim()) {
        if (!e.product || e.query !== e.product.code || draft.businessType !== 'SALE' && e.quantity.startsWith('-') !== (d === 'IN')) throw Error();
        lines.push({ existingLineId: null, ...sel({ ...e, product: e.product }), ...price({ ...e, product: e.product }) });
      }
      const businessType = salesBusinessType(salesBusinessMode(draft.businessType));
      if (businessType === 'RETURN' && lines.some(r => !r.quantity.startsWith('-'))) throw Error();
      if (businessType === 'SALE' && !this.allowsSignedSaleRows && lines.some(r => r.quantity.startsWith('-'))) { this.#publish({ errors: [mixedSalesDiscountNotice], notice: '保存资料未通过校验，原输入已保留，未发送保存。' }); return null; }
      const totals = salesProposalMoney({ ...draft, businessType, lines: pricing }); if (!totals) throw Error();
      const proposal = parseNativeSalesSaveProposal({ ...(draft.responsible ? { responsibleStaffId: draft.responsible.id } : draft.responsible === null ? { responsibleStaffId: null } : {}), salesId, businessType, businessDate: draft.businessDate, note: draft.note === '' ? null : draft.note, hallId: draft.hall.id, customerId: draft.customer.id, salespersonId: draft.salesperson?.id ?? null, warehouseId: draft.warehouse.id, orderDiscount: yuan(draft.orderDiscount), lines, settlements: draft.settlements.map(r => { if (!r.account || (!r.method && !originalSettlements.has(r.key)) || r.account.paymentMethodId !== (r.method?.id ?? null)) throw Error(); return { existingSettlementId: originalSettlements.has(r.key) ? r.key : null, paymentAccountId: r.account.id, paymentMethodId: r.method?.id ?? null, direction: r.direction, amount: yuan(r.amount) }; }) });
      this.#publish({ errors: [], notice: null, totals: totals.settledMinor === null ? null : { grossMinor: totals.grossMinor, netDueMinor: totals.netDueMinor, settledMinor: totals.settledMinor, balanced: totals.balanced } }); return freeze(proposal);
    } catch { this.#publish({ errors: ['请完成当前商品组内的规格、数量、价格及收退款资料；普通零价须确认。'], notice: '保存资料未通过校验，原输入已保留，未发送保存。' }); return null; }
  }
  reset(discardConfirmed = false): boolean {
    if (this.#state.disposed || this.#state.dirty && !discardConfirmed) return false;
    this.#salespersonDefaultClosed = false; this.#touchedDefaults.clear(); this.#manualSettlementKeys.clear(); this.#savedLines.clear(); this.#specSkus.clear(); this.#dictionaryGroups.clear(); this.#cancelRead(); this.#settleTarget = null; this.#entryTarget = null; this.#inlineSettle = false; this.#rev++;
    this.#publish({ draft: empty(), dirty: false, sizeGroups: { phase: 'unavailable', groups: [] }, picker: null, lineEdit: null, entries: emptyEntries(), errors: [], notice: null, totals: null }); return true;
  }
  cancel(discardConfirmed = false) { if (!this.reset(discardConfirmed)) return false; this.dispose(); return true; }
  readonly dispose = () => { if (this.#state.disposed) return; this.#manualSettlementKeys.clear(); this.#savedLines.clear(); this.#specSkus.clear(); this.#dictionaryGroups.clear(); this.#savedWarehouse = null; this.#cancelRead(); this.#settleTarget = null; this.#entryTarget = null; this.#inlineSettle = false; this.#scope.signal.removeEventListener('abort', this.dispose); this.#publish({ draft: empty(), dirty: false, disposed: true, sizeGroups: { phase: 'unavailable', groups: [] }, picker: null, lineEdit: null, entries: emptyEntries(), errors: [], notice: null, totals: null }); this.#listeners.clear(); };
}
