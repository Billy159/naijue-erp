import { BoundedReadPool,readCompleteSkuPages } from '../loading/bounded-read-pool.ts';
import type { DictionarySizeGroup } from '../../../../packages/application/src/dictionary-read-ports.ts';
import type { SalesDraftDto } from '../sales/commands/contracts.ts';
import type { CurrentFormLineContext, CurrentFormPage, CurrentFormProduct, CurrentFormSku, CurrentSalesReferenceItem, CurrentSalesReferenceQuery } from '../../../../packages/application/src/current-form-ports.ts';
import { businessDate, entityId, minorAmount, quantity } from '../../../../packages/domain/src/values.ts';
import { effectiveOperationalRole } from '../../../../packages/domain/src/roles.ts';
import { allocateSalesDiscount, discountUnitPrice } from '../../../../packages/domain/src/sales-money.ts';
import type { ReadScope } from '../loading/read-scope.ts';
import { HttpQueryError } from '../transport/http-query.ts';
import type { createCurrentFormHttpReader } from './http-reader.ts';
import { currentBusinessDate } from './business-date.ts';
import { defaultDocumentFit, standardDocumentFitSkus, documentSpecOptions } from './document-fit-default.ts';
import { DocumentScanController } from '../components/document-scan-controller.ts';
import { salesBusinessMode, salesBusinessType, type SalesBusinessMode } from './sales-business-mode.ts';
import { parseNativeSalesSaveProposal, type NativeSalesSaveProposal } from '../../../../packages/application/src/native-sales-preparation.ts';
export type SalesProposalReader = Pick<ReturnType<typeof createCurrentFormHttpReader>, 'readSalesReferences' | 'readProducts' | 'readProductSkus'>
  & Partial<Pick<ReturnType<typeof createCurrentFormHttpReader>, 'readBarcode' | 'readSizeGroups' | 'readFits'>>;
export type SalesProposalPicker = CurrentSalesReferenceQuery['kind'] | 'product' | 'sku';
interface SalesProposalLineFields {
  readonly key: string;
  readonly product: CurrentFormProduct; readonly quantity: string; readonly dealPrice: string;
  readonly sourceLine?: SalesDraftDto['lines'][number];
  readonly sourceSnapshot?: SalesDraftDto['lines'][number]['snapshot'];
  readonly pricingRule: 'UNIT_PRICE' | 'DISCOUNT' | null; readonly discount: string; readonly isGift: boolean | null; readonly zeroConfirmed: boolean | null;
}
export interface SalesProposalSpecification {
  readonly color: SalesSpecChoice; readonly fit: SalesSpecChoice; readonly size: SalesSpecChoice; readonly sizeGroup: SalesSpecChoice;
}
export type SalesProposalLine = SalesProposalLineFields & ({ readonly sku: CurrentFormSku; readonly specification?: never } | { readonly sku: null; readonly specification: SalesProposalSpecification });
export type SalesProposalPricingLine = Omit<SalesProposalLine, 'sku' | 'specification' | 'sourceSnapshot'>;
export interface SalesSpecChoice { readonly id: string; readonly name: string }
export function salesProposalLineSelection(line: SalesProposalLine) {
  return line.sku ? { color: { id: line.sku.colorId, name: line.sku.colorName }, fit: { id: line.sku.fitId, name: line.sku.fitName }, size: { id: line.sku.sizeId, name: line.sku.sizeName }, sizeGroup: null } : line.specification;
}
export interface SalesProposalEntry {
  readonly key: string; readonly order: number | null; readonly pricingRule: SalesProposalLine['pricingRule']; readonly discount: string; readonly isGift: boolean; readonly zeroConfirmed: boolean;
  readonly product: CurrentFormProduct | null; readonly sku: CurrentFormSku | null;
  readonly color: SalesSpecChoice | null; readonly fit: SalesSpecChoice | null; readonly size: SalesSpecChoice | null; readonly sizeGroup: SalesSpecChoice | null; readonly skuPage: number;
  readonly defaultFit?: SalesSpecChoice | null;
  readonly query: string; readonly quantity: string; readonly dealPrice: string;
}
const emptyEntry = (direction: 'IN' | 'OUT', key: string): SalesProposalEntry => ({ key, order: null, product: null, sku: null, color: null, fit: null, size: null, sizeGroup: null, skuPage: 1, query: '', quantity: direction === 'IN' ? '-1' : '1', dealPrice: '', pricingRule: 'UNIT_PRICE', discount: '', isGift: false, zeroConfirmed: false });
const emptyEntries = () => ({ IN: [emptyEntry('IN', 'entry-IN-0')], OUT: [emptyEntry('OUT', 'entry-OUT-0')] });
export interface SalesProposal {
  readonly responsible?: { readonly id: string; readonly name: string } | null;
  readonly settlementFactsMissing?: boolean; readonly isCutoffHistory?: boolean;
  readonly historicalSaleOrigin?: { readonly kind: 'SIGNED_SALE'; readonly originalOrderDiscount: string };
  readonly businessType: 'SALE' | 'RETURN' | 'EXCHANGE'; readonly businessDate: string; readonly note: string; readonly orderDiscount: string;
  readonly hall: CurrentSalesReferenceItem | null; readonly customer: CurrentSalesReferenceItem | null;
  readonly salesperson: CurrentSalesReferenceItem | null; readonly warehouse: CurrentSalesReferenceItem | null;
  readonly lines: readonly SalesProposalLine[];
  readonly settlements: readonly { readonly key: string; readonly method: CurrentSalesReferenceItem | null; readonly account: CurrentSalesReferenceItem | null; readonly direction: 'RECEIVE' | 'REFUND'; readonly amount: string }[];
}
type Candidate = CurrentSalesReferenceItem | CurrentFormProduct | CurrentFormSku;
export interface SalesProposalSnapshot {
  readonly draft: SalesProposal; readonly dirty: boolean; readonly disposed: boolean; readonly errors: readonly string[]; readonly notice: string | null;
  readonly totals: { readonly grossMinor: string; readonly netDueMinor: string; readonly settledMinor: string; readonly balanced: boolean } | null;
  readonly entries: Readonly<Record<'IN' | 'OUT', readonly SalesProposalEntry[]>>;
  readonly lineEdit: Pick<SalesProposalLine, 'quantity' | 'dealPrice' | 'pricingRule' | 'discount' | 'isGift' | 'zeroConfirmed'> & { readonly key: string; readonly original: SalesProposalLine; readonly product: CurrentFormProduct; readonly sku: CurrentFormSku | null; readonly color: SalesSpecChoice | null; readonly fit: SalesSpecChoice | null; readonly size: SalesSpecChoice | null; readonly sizeGroup: SalesSpecChoice | null; readonly skuPage: number } | null;
  readonly sizeGroups: { readonly phase: 'unavailable' | 'ready'; readonly groups: readonly DictionarySizeGroup[] };
  readonly customerRefreshing?: boolean;
  readonly picker: { readonly kind: SalesProposalPicker; readonly search: string; readonly page: number;
    readonly product: CurrentFormProduct | null; readonly method: CurrentSalesReferenceItem | null;
    readonly phase: 'loading' | 'ready' | 'error'; readonly result: CurrentFormPage<Candidate> | null; readonly specSkus?: readonly CurrentFormSku[]; readonly appendingCandidates?: true } | null;
}
function returnQuantity(value: string): string {
  return /^\+?[1-9]\d{0,18}$/.test(value) ? '-' + value.replace(/^\+/, '') : value;
}
const empty = (): SalesProposal => ({ businessType: 'SALE', businessDate: currentBusinessDate(), note: '', orderDiscount: '0.00', hall: null, customer: null, salesperson: null, warehouse: null, lines: [], settlements: [] });
function freeze<T>(value: T): T { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
function amount(raw: string): bigint {
  const value = raw.trim(); if (value.length > 102 || !/^\d+(?:\.\d{1,2})?$/.test(value)) throw Error();
  const [whole, fraction = ''] = value.split('.'); const result = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (result.toString().length > 100) throw Error(); return result;
}
function signedAmount(raw: string | null | undefined): bigint {
  if (!raw) return 0n;
  const trimmed = raw.trim();
  const neg = trimmed.startsWith('-');
  const abs = amount(neg ? trimmed.slice(1) : trimmed);
  return neg ? -abs : abs;
}
export function productReferencePrice(product: Pick<CurrentFormProduct, 'retailPrice' | 'customerPrice'>): string | null { return product.retailPrice !== null ? product.retailPrice : (product.customerPrice ?? null); }
export function effectiveLineEditProduct(edit: NonNullable<SalesProposalSnapshot['lineEdit']>): CurrentFormProduct {
  return edit.original.sourceLine && edit.sku?.id === edit.original.sourceLine.skuId ? edit.original.product : edit.product;
}
export function isNonRetailCustomer(customer: CurrentSalesReferenceItem | null | undefined): boolean {
  if (!customer) return false;
  if (customer.isHallDefaultCustomer !== undefined) return !customer.isHallDefaultCustomer;
  return !!customer.priceTier && customer.priceTier !== 'retail_price';
}
export function defaultDealPriceForProduct(
  product: Pick<CurrentFormProduct, 'retailPrice' | 'customerPrice' | 'priceFallbackToRetail' | 'lastDealPrice'>,
  customer: CurrentSalesReferenceItem | null | undefined,
  isSalesperson = false,
): string {
  if (isSalesperson || !isNonRetailCustomer(customer)) return '';
  if (product.lastDealPrice !== undefined && product.lastDealPrice !== null) return product.lastDealPrice;
  if (!product.priceFallbackToRetail && customer?.priceTier && customer.priceTier !== 'retail_price' && product.customerPrice) {
    return product.customerPrice;
  }
  return '';
}
export interface BelowMinimumPriceLine {
  readonly lineIndex: number;
  readonly productLabel: string;
  readonly dealPrice: string;
  readonly minimumPrice: string;
}
export function salesProposalBelowMinimumLines(
  draft: Pick<SalesProposal, 'lines'>,
  entries: SalesProposalSnapshot['entries'],
  lineEdit: SalesProposalSnapshot['lineEdit'],
): readonly BelowMinimumPriceLine[] {
  const result: BelowMinimumPriceLine[] = [];
  const checkRow = (row: SalesProposalPricingLine, lineIndex: number) => {
    if (row.isGift === true) return;
    const minRaw = row.product.minimumPrice;
    if (minRaw === undefined || minRaw === null) return;
    let qty: bigint;
    try { qty = quantity(row.quantity); } catch { return; }
    if (qty <= 0n) return;
    let dealMinor: bigint;
    try {
      if (row.pricingRule === 'DISCOUNT') {
        const refPrice = productReferencePrice(row.product);
        if (refPrice === null || !/^\d{1,2}(?:\.\d)?$/.test(row.discount.trim())) return;
        const [whole, fraction = '0'] = row.discount.trim().split('.');
        dealMinor = discountUnitPrice(minorAmount(amount(refPrice).toString()), Number(whole) * 10 + Number(fraction));
      } else {
        if (row.dealPrice.trim() === '') return;
        dealMinor = amount(row.dealPrice);
      }
    } catch { return; }
    let minMinor: bigint;
    try { minMinor = amount(minRaw); } catch { return; }
    if (dealMinor < minMinor) {
      result.push({
        lineIndex,
        productLabel: `${row.product.code} ${row.product.name}`.trim(),
        dealPrice: `${dealMinor / 100n}.${(dealMinor % 100n).toString().padStart(2, '0')}`,
        minimumPrice: minRaw,
      });
    }
  };
  draft.lines.forEach((row, index) => {
    const active = lineEdit?.key === row.key ? { ...lineEdit, product: effectiveLineEditProduct(lineEdit) } : row;
    checkRow(active, index + 1);
  });
  let idx = draft.lines.length;
  for (const entry of Object.values(entries).flat().filter(row => row.product).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
    idx++;
    checkRow({ ...entry, product: entry.product! }, idx);
  }
  return result;
}
export function isExplicitZeroSettlementRow(row: { readonly amount: string }): boolean {
  if (row.amount.trim() === '') return false;
  try { return amount(row.amount) === 0n; } catch { return false; }
}
export function salesProposalCreditStatus(
  draft: Pick<SalesProposal, 'customer' | 'businessType' | 'isCutoffHistory'>,
  money: ReturnType<typeof salesProposalMoney>
): {
  readonly showBalance: boolean;
  readonly balanceMinor: bigint;
  readonly creditLimitMinor: bigint | null;
  readonly thisUnpaidMinor: bigint;
  readonly projectedDebtMinor: bigint;
  readonly overLimit: boolean;
  readonly shortfallMinor: bigint;
} {
  const customer = draft.customer;
  const balanceMinor = signedAmount(customer?.balance);
  const showBalance = !!customer && isNonRetailCustomer(customer);
  const creditLimitMinor = customer?.creditLimit != null ? amount(customer.creditLimit) : null;
  const thisUnpaidMinor = money?.differenceMinor != null
    ? BigInt(money.differenceMinor)
    : money?.netDueMinor != null
      ? BigInt(money.netDueMinor)
      : 0n;
  const projectedDebtMinor = balanceMinor + thisUnpaidMinor;
  const overLimit = !draft.isCutoffHistory && !customer?.balanceScoped && creditLimitMinor !== null && thisUnpaidMinor > 0n && projectedDebtMinor > creditLimitMinor;
  const shortfallMinor = overLimit ? projectedDebtMinor - creditLimitMinor : 0n;
  return { showBalance, balanceMinor, creditLimitMinor, thisUnpaidMinor, projectedDebtMinor, overLimit, shortfallMinor };
}
export function salesProposalMoneyInputDisplay(raw:string):string {
 try {const value=amount(raw);return `${value/100n}.${(value%100n).toString().padStart(2,'0')}`;}catch{return raw;}
}
/** Exact untouched imported row, used only for presentation/transport; server rechecks owned facts. */
export function salesUnchangedSourceLine(row: SalesProposalPricingLine): SalesDraftDto['lines'][number] | null {
 const old = row.sourceLine;
 if (!old || row.quantity !== old.quantity || row.dealPrice !== `${BigInt(old.dealPrice)/100n}.${(BigInt(old.dealPrice)%100n).toString().padStart(2,'0')}` || row.pricingRule !== old.pricingRule || row.isGift !== old.isGift || row.zeroConfirmed !== old.zeroConfirmed || row.discount !== (old.discountTenths === null ? '' : `${Math.trunc(old.discountTenths/10)}.${old.discountTenths%10}`)) return null;
 if ('sku' in row && (!row.sku || (row.sku as CurrentFormSku).id !== old.skuId)) return null;
 return old;
}
/** Quantity signs, including zero-priced gifts, define a mixed document. */
export function salesProposalHasMixedQuantities(lines: readonly { readonly quantity: string }[]): boolean {
  let incoming = false, outgoing = false;
  for (const row of lines) { try { const value = quantity(row.quantity); incoming ||= value < 0n; outgoing ||= value > 0n; } catch { /* Invalid input remains invalid at SAVE. */ } }
  return incoming && outgoing;
}
export const mixedSalesDiscountNotice = '含负数数量的单据不能填整单优惠，请清零后重试。';
/** Display projection only. Missing/invalid input stays unknown, never a saved
 * zero, price authority or an approval decision. Uses the same integer money rules. */
export function salesProposalMoney(draft: Omit<SalesProposal, 'lines'> & { readonly lines: readonly SalesProposalPricingLine[] }): { readonly grossMinor: string; readonly netDueMinor: string; readonly orderDiscountMinor: string;
  readonly settledMinor: string | null; readonly differenceMinor: string | null; readonly balanced: boolean } | null {
  try {
    const amounts = draft.lines.map(row => {
      if (!/^-?[1-9]\d{0,18}$/.test(row.quantity)) throw Error();
      const original = salesUnchangedSourceLine(row); if (original) return BigInt(original.lineAmount);
      let price = 0n;
      if (!row.isGift) {
        if (row.pricingRule === 'UNIT_PRICE' || row.pricingRule === null) price = amount(row.dealPrice);
        else {
          const refPrice = productReferencePrice(row.product);
          if (refPrice === null || !/^\d{1,2}(?:\.\d)?$/.test(row.discount.trim())) throw Error();
          const [whole, fraction = '0'] = row.discount.trim().split('.');
          price = discountUnitPrice(minorAmount(amount(refPrice).toString()), Number(whole) * 10 + Number(fraction));
        }
      }
      return BigInt(row.quantity) * price;
    });
    const discount = amount(draft.orderDiscount);
    const hasNegativeLine = draft.lines.some(row => row.quantity.startsWith('-'));
    if (!draft.historicalSaleOrigin && hasNegativeLine && discount !== 0n) throw Error();
    if (draft.businessType === 'SALE' && !draft.historicalSaleOrigin && !hasNegativeLine) allocateSalesDiscount(amounts.map(value => minorAmount(value.toString())), minorAmount(discount.toString()));
    else if (discount !== 0n && draft.businessType !== 'SALE') throw Error();
    const gross = amounts.reduce((sum, value) => sum + value, 0n), net = gross - discount;
    let settled: bigint | null;
    try { settled = draft.settlements.reduce((sum, row) => {
      // A wholly unused UI row is not a payment or an assumed zero.
      if (!row.method && !row.account && row.amount.trim() === '' && row.direction === 'RECEIVE') return sum;
      // Explicit 0 without account/method represents credit/unpaid sales.
      if (isExplicitZeroSettlementRow(row)) return sum;
      if (!row.method || !row.account || row.account.paymentMethodId !== row.method.id || row.direction !== 'RECEIVE' && row.direction !== 'REFUND') throw Error();
      return sum + (row.direction === 'RECEIVE' ? 1n : -1n) * amount(row.amount);
    }, 0n); if (draft.settlementFactsMissing && !draft.settlements.length) settled = null; } catch { settled = null; }
    return { grossMinor: gross.toString(), netDueMinor: net.toString(), orderDiscountMinor: discount.toString(), settledMinor: settled?.toString() ?? null,
      differenceMinor: settled === null ? null : (net - settled).toString(), balanced: settled !== null && net === settled };
  } catch { return null; }
}
/** Visible linked fields only; the original pricingRule remains the SAVE authority.
 * Keep raw unit-price/discount input, including incomplete text, untouched. */
export function salesProposalPriceDisplay(row:SalesProposalPricingLine):{dealPrice:string;discount:string}{
 if(row.isGift)return {dealPrice:'0.00',discount:'0'};
 const yuan=(v:bigint)=>`${v/100n}.${String(v%100n).padStart(2,'0')}`;
 if(row.pricingRule==='DISCOUNT'){
  try{
   const refPrice=productReferencePrice(row.product);
   if(refPrice===null||!/^\d{1,2}(?:\.\d)?$/.test(row.discount.trim()))throw Error();
   const [whole,fraction='0']=row.discount.trim().split('.'),tenths=Number(whole)*10+Number(fraction);
   return {dealPrice:yuan(discountUnitPrice(minorAmount(amount(refPrice).toString()),tenths)),discount:row.discount};
  }catch{return {dealPrice:'',discount:row.discount};}
 }
 let discount='';
 try{const refPrice=productReferencePrice(row.product);const reference=refPrice===null?0n:amount(refPrice);if(reference>0n){const tenths=(amount(row.dealPrice)*100n+reference/2n)/reference;discount=tenths%10n===0n?String(tenths/10n):`${tenths/10n}.${tenths%10n}`;}}catch{/* Unknown input stays blank. */}
 return {dealPrice:row.dealPrice,discount};
}
/** Confirmation affordance only; minimum-price and SAVE authority stay unchanged. */
export function salesProposalNeedsZeroConfirmation(row:SalesProposalPricingLine):boolean {
 if(row.isGift||row.zeroConfirmed)return false;
 try{return amount(salesProposalPriceDisplay(row).dealPrice)===0n;}catch{return false;}
}
/** Local sales/independent return/exchange proposals. Never creates native numbers/IDs, barcode facts,
 * minimum-price authority, approval eligibility, inventory effects or commands. */
const candidateReadFailure = '候选读取失败，未改变草稿。可明确重试。';
const candidateSizeGroupFailure = '商品所属尺码组资料缺失或不一致，请重新读取或核对商品资料；未使用其他尺码组，原输入已保留。';

export class SalesProposalSession {
  readonly #skuPool=new BoundedReadPool();
  readonly #scope: ReadScope; readonly #reader: SalesProposalReader; readonly #onAccessFailure: ((error: HttpQueryError) => void) | undefined; readonly #listeners = new Set<() => void>();
  #seeded = false;
  #savedSignedSale = false;
  #storedSignedRows = false;
  get allowsSignedSaleRows(): boolean { return this.#savedSignedSale || this.#storedSignedRows; }
  #savedDiscount: string | null = null;
  get preservesHistoricalSale(): boolean { return this.#savedSignedSale; }
  #salespersonDefaultClosed = false;
  readonly #touchedDefaults = new Set<'hall' | 'customer' | 'warehouse' | 'settlement'>();
  readonly #specSkus = new Map<string, readonly CurrentFormSku[]>();
  readonly #dictionaryGroups = new Map<string, DictionarySizeGroup>();
  #savedWarehouse: { readonly hallId: string; readonly warehouseId: string } | null = null;
  readonly #savedLines = new Map<string, { readonly skuId: string; readonly snapshot: SalesDraftDto['lines'][number]['snapshot']; readonly product: CurrentFormProduct }>();
  readonly #manualSettlementKeys = new Set<string>();
  readonly #savedSettlementKeys = new Set<string>();
  readonly #manualPriceEntryProducts = new Map<string, string | null>();
  #defaultAutoSettlementKey: string | null = null;
  #customerRefreshSeq = 0;
  #customerRefreshing = false;
  #lastCustomerTier: string | null = null;
  #request: AbortController | null = null; #sequence = 0; #nextSettlement = 0; #nextLine = 0; #settlementTarget: string | null = null; #revision = 0; #entryTarget: { readonly direction: 'IN' | 'OUT'; readonly key: string } | null = null; #nextEntry = 0; #nextEntryOrder = 0; #inlineSettlement = false;
  #state: SalesProposalSnapshot = freeze({ draft: empty(), dirty: false, disposed: false, errors: [], notice: null, totals: null, sizeGroups: { phase: 'unavailable', groups: [] }, picker: null, lineEdit: null, entries: emptyEntries() });
  constructor(scope: ReadScope, reader: SalesProposalReader, onAccessFailure?: (error: HttpQueryError) => void) { this.#scope = scope; this.#reader = reader; this.#onAccessFailure = onAccessFailure; scope.signal.addEventListener('abort', this.dispose, { once: true }); if (!scope.active) this.dispose(); }
  readonly getSnapshot = (): SalesProposalSnapshot => this.#state;
  readonly subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  matchesIdentity(scope: ReadScope): boolean {
    const owner = this.#scope.identity, target = scope.identity;
    return !this.#state.disposed && this.#scope.active && scope.active && owner.accountId === target.accountId && owner.sessionRevision === target.sessionRevision && owner.permissionRevision === target.permissionRevision;
  }
  /** A current-reference candidate matched to the trusted session employee by the
   * caller. No name/role/hall inference; the server still rechecks employment. */
  applyDefaultSalesperson(candidate: CurrentSalesReferenceItem, trustedStaffId: string, expectedDraft: SalesProposal): boolean {
    if (this.#state.disposed || !this.#scope.active || this.#seeded || this.#salespersonDefaultClosed
      || this.#state.draft !== expectedDraft || this.#state.draft.salesperson !== null) return false;
    try {
      if (entityId('staff', trustedStaffId) !== candidate.id || entityId('staff', candidate.id) !== candidate.id
        || typeof candidate.name !== 'string' || !candidate.name.trim() || candidate.code !== null
        || candidate.paymentMethodId !== null || candidate.paymentMethodName !== null
        || (candidate.hallId === null ? candidate.hallName !== null : entityId('hall', candidate.hallId) !== candidate.hallId || typeof candidate.hallName !== 'string')) return false;
    } catch { return false; }
    this.#salespersonDefaultClosed = true;
    this.#publish({ draft: { ...this.#state.draft, salesperson: structuredClone(candidate) }, errors: [], notice: null, totals: null });
    return true;
  }
  applyDefaultReference(kind: 'hall' | 'customer' | 'warehouse', candidate: CurrentSalesReferenceItem, expectedDraft: SalesProposal): boolean {
    if (this.#state.disposed || !this.#scope.active || this.#seeded || this.#touchedDefaults.has(kind) || this.#state.draft !== expectedDraft || this.#state.draft[kind] !== null) return false;
    if (kind === 'customer') {
      const hasPricedProducts = this.#state.draft.lines.length > 0 || !!this.#state.lineEdit || Object.values(this.#state.entries).flat().some(e => !!e.product);
      if (hasPricedProducts && isNonRetailCustomer(candidate)) return false;
      this.#lastCustomerTier = candidate.priceTier ?? 'retail_price';
      if (this.#state.picker?.kind === 'product') this.closePicker();
    }
    this.#publish({ draft: { ...this.#state.draft, [kind]: structuredClone(candidate) }, errors: [], notice: null, totals: null });
    return true;
  }
  applyDefaultSettlement(method: CurrentSalesReferenceItem, account: CurrentSalesReferenceItem, expectedDraft: SalesProposal): boolean {
    if (this.#state.disposed || !this.#scope.active || this.#seeded || this.#touchedDefaults.has('settlement') || this.#state.draft !== expectedDraft
      || this.#state.draft.settlements.length > 0 || account.paymentMethodId !== method.id) return false;
    const key = `local-settlement-${++this.#nextSettlement}`;
    this.#defaultAutoSettlementKey = key;
    const baseDraft: SalesProposal = {
      ...this.#state.draft,
      settlements: [{ key, method: structuredClone(method), account: structuredClone(account), direction: 'RECEIVE', amount: '0.00' }],
    };
    const synced = this.#syncAutoSettlements(baseDraft, this.#state.entries, this.#state.lineEdit);
    this.#publish({ draft: synced, errors: [], notice: null, totals: null });
    return true;
  }
  /** Cold session initialization from a validated native saved document plus
   * actual current SKU reads. Local presentation only; never a native draft,
   * permission, ID allocation or preparation proof. Raw invalid input survives. */
  initializeFromSaved(value: SalesProposal, dirty = false): boolean {
    if (this.#seeded || this.#state.disposed || this.#state.dirty || this.#state.draft.lines.length || this.#state.picker) return false;
    let draft: SalesProposal;
    try {
      draft = structuredClone(value);
      if (!['SALE', 'RETURN', 'EXCHANGE'].includes(draft.businessType) || !Array.isArray(draft.lines) || !draft.lines.length || draft.lines.length > 200 || new Set(draft.lines.map(line => line.key)).size !== draft.lines.length || !Array.isArray(draft.settlements) || draft.settlements.length > 2000 || new Set(draft.settlements.map(row => row.key)).size !== draft.settlements.length) return false;
      if (typeof draft.businessDate !== 'string' || typeof draft.note !== 'string' || typeof draft.orderDiscount !== 'string' || draft.lines.some(line => !line.key || !line.sku || line.sku.productId !== line.product.id || typeof line.quantity !== 'string' || typeof line.dealPrice !== 'string')) return false;
    } catch { return false; }
    for (const line of draft.lines) if (line.sku && line.sourceSnapshot) this.#savedLines.set(line.key, Object.freeze({ skuId: line.sku.id, snapshot: line.sourceSnapshot, product: line.product }));
    if (draft.historicalSaleOrigin && (draft.businessType !== 'SALE' || draft.historicalSaleOrigin.kind !== 'SIGNED_SALE' || !/^(?:0|[1-9]\d*)$/.test(draft.historicalSaleOrigin.originalOrderDiscount) || BigInt(draft.historicalSaleOrigin.originalOrderDiscount) !== amount(draft.orderDiscount))) return false;
    this.#savedSignedSale = draft.businessType === 'SALE' && draft.historicalSaleOrigin?.kind === 'SIGNED_SALE';
    this.#storedSignedRows = draft.businessType === 'SALE' && draft.lines.some(row => row.quantity.startsWith('-'));
    this.#savedDiscount = this.#savedSignedSale ? draft.orderDiscount : null;
    this.#seeded = true; this.#savedWarehouse = draft.hall && draft.warehouse ? { hallId: draft.hall.id, warehouseId: draft.warehouse.id } : null; this.#revision++;
    this.#manualSettlementKeys.clear();
    this.#savedSettlementKeys.clear();
    this.#defaultAutoSettlementKey = null;
    this.#customerRefreshSeq++;
    this.#customerRefreshing = false;
    this.#lastCustomerTier = draft.customer?.priceTier ?? null;
    for (const row of draft.settlements) {
      if (row.key !== 'local-settlement-saved-zero') this.#savedSettlementKeys.add(row.key);
    }
    const singleBalancedSaved = draft.settlements.length === 1 && !draft.settlementFactsMissing && !this.#savedSignedSale && !isNonRetailCustomer(draft.customer) && (!draft.customer?.balanceScoped || draft.customer?.isHallDefaultCustomer === true) && (() => {
      try {
        const netDue = this.#computeNetDue(draft, emptyEntries(), null);
        if (netDue === null) return false;
        const row = draft.settlements[0]!;
        if (!row.method) return false;
        return ((row.direction === 'RECEIVE' ? 1n : -1n) * amount(row.amount)) === netDue;
      } catch { return false; }
    })();
    if (!singleBalancedSaved) {
      for (const row of draft.settlements) this.#manualSettlementKeys.add(row.key);
    }
    this.#publish({ draft, dirty, entries: emptyEntries(), lineEdit: null, errors: [], notice: null, totals: null }); return true;
  }
  markUnchanged(reference: SalesProposal): boolean {
    if (!this.#seeded || this.#state.disposed || this.#state.draft !== reference || this.#state.lineEdit || Object.values(this.#state.entries).flat().some(entry => entry.product || entry.query.trim())) return false;
    this.#publish({ dirty: false, notice: null }); return true;
  }
  #publish(patch: Partial<SalesProposalSnapshot>): void { this.#state = freeze({ ...this.#state, ...patch }); for (const listener of [...this.#listeners]) { try { listener(); } catch { /* continue invalidation */ } } }
  #cancelRead(): void { this.#sequence++; this.#request?.abort(); this.#request = null; }
  #formatMinor(value: bigint): string {
    const abs = value < 0n ? -value : value;
    return `${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
  }
  #computeNetDue(draft: SalesProposal, entries: SalesProposalSnapshot['entries'], lineEdit: SalesProposalSnapshot['lineEdit']): bigint | null {
    const lines: SalesProposalPricingLine[] = draft.lines.map(row => lineEdit?.key === row.key ? { ...lineEdit, product: effectiveLineEditProduct(lineEdit) } : row);
    for (const entry of Object.values(entries).flat().filter(row => row.product).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
      lines.push({ ...entry, product: entry.product! });
    }
    const summary = salesProposalMoney({ ...draft, lines });
    return summary ? BigInt(summary.netDueMinor) : null;
  }
  #syncAutoSettlements(draft: SalesProposal, entries: SalesProposalSnapshot['entries'], lineEdit: SalesProposalSnapshot['lineEdit']): SalesProposal {
    if (!draft.settlements.length) return draft;
    if (isNonRetailCustomer(draft.customer) || (draft.customer === null && this.#lastCustomerTier !== null && this.#lastCustomerTier !== 'retail_price')) return draft;
    const autoRows = draft.settlements.filter(row => !this.#manualSettlementKeys.has(row.key));
    if (autoRows.length !== 1) return draft;
    const autoRow = autoRows[0]!;
    const netDue = this.#computeNetDue(draft, entries, lineEdit);
    if (netDue === null) return draft;
    let otherSettled = 0n;
    for (const row of draft.settlements) {
      if (row.key === autoRow.key) continue;
      try { otherSettled += (row.direction === 'RECEIVE' ? 1n : -1n) * amount(row.amount); } catch { return draft; }
    }
    const remaining = netDue - otherSettled;
    if (remaining === 0n && autoRow.amount === '') return draft;
    if (draft.settlements.length > 1) {
      const expectedDirection: 'RECEIVE' | 'REFUND' = netDue < 0n ? 'REFUND' : 'RECEIVE';
      if (autoRow.direction !== expectedDirection) return draft;
      if ((remaining < 0n && expectedDirection === 'RECEIVE') || (remaining > 0n && expectedDirection === 'REFUND')) return draft;
    }
    const direction: 'RECEIVE' | 'REFUND' = draft.settlements.length > 1 ? autoRow.direction : (remaining < 0n ? 'REFUND' : 'RECEIVE');
    const nextAmount = this.#formatMinor(remaining);
    if (autoRow.direction === direction && autoRow.amount === nextAmount) return draft;
    return { ...draft, settlements: draft.settlements.map(row => row.key === autoRow.key ? { ...row, direction, amount: nextAmount } : row) };
  }
  #edit(draft: SalesProposal): boolean {
    if (this.#state.disposed || this.#state.draft.businessType === 'EXCHANGE') return false;
    this.#revision++;
    const businessType = this.#savedSignedSale ? 'SALE' : salesBusinessType(salesBusinessMode(draft.businessType));
    const synced = this.#syncAutoSettlements({ ...draft, businessType }, this.#state.entries, this.#state.lineEdit);
    this.#publish({ draft: synced, dirty: true, errors: [], notice: null, totals: null }); return true;
  }
  setHeader(patch: Pick<Partial<SalesProposal>, 'businessDate' | 'note' | 'orderDiscount'>): boolean { return this.#edit({ ...this.#state.draft, ...patch }); }
  selectResponsibleStaff(value: { readonly id: string; readonly name: string }): boolean {
    try { entityId('staff', value.id); if (typeof value.name !== 'string') return false; } catch { return false; }
    return this.#edit({ ...this.#state.draft, responsible: { id: value.id, name: value.name } });
  }
  clearResponsibleStaff(): boolean {
    if (this.#state.disposed) return false;
    return this.#edit({ ...this.#state.draft, responsible: null });
  }
  setBusinessType(businessType: SalesProposal['businessType']): boolean {
    if (!['SALE', 'RETURN'].includes(businessType) || this.#savedSignedSale && businessType !== 'SALE') return false;
    // SALE has no incoming-entry section. Keep its unfinished input visible in
    // the combined mode until the user completes or explicitly clears it.
    const incoming = this.#state.entries.IN;
    if (businessType === 'SALE' && incoming.some(entry => entry.product || entry.query.trim())) {
      this.#publish({ notice: '退回商品还有未完成录入，请先在“录入退回商品”中完成或清除，再切换销售。' });
      return false;
    }
    // Preserve explicit row signs and prices; never silently reverse stock intent.
    if (this.#state.draft.businessType === 'EXCHANGE' || businessType === 'RETURN' && this.#state.entries.OUT.some(entry => entry.product || entry.query.trim())) return false;
    const lines = businessType === 'RETURN'
      ? this.#state.draft.lines.map(line => ({ ...line, quantity: returnQuantity(line.quantity) }))
      : this.#state.draft.lines;
    return this.#edit({ ...this.#state.draft, businessType, lines, orderDiscount: '0.00' });
  }
  setBusinessMode(mode: SalesBusinessMode): boolean {
    if (this.#state.disposed || this.#state.draft.businessType === 'EXCHANGE' || this.#state.lineEdit || mode !== 'SALE' && mode !== 'RETURN_EXCHANGE' || this.#savedSignedSale && mode !== 'SALE') return false;
    if (mode === salesBusinessMode(this.#state.draft.businessType)) return true;
    // Frozen sales-current.js changeType applies only after the page confirms:
    // default row directions, no order adjustment/funds, and fresh blank rows.
    // Frozen chooseEntry already puts selected, unfinished work in doc.lines;
    // this session keeps that same work in entries until specs are complete.
    // Keep exact native quantities and identities rather than copying Number().
    const defaultQuantity = (raw: string) => {
      if (!/^[+-]?\d{1,19}$/.test(raw)) return raw;
      const value = BigInt(raw), magnitude = value < 0n ? -value : value;
      return (mode === 'RETURN_EXCHANGE' ? -magnitude : magnitude).toString();
    };
    const lines = this.#state.draft.lines.map(row => ({ ...row, quantity: defaultQuantity(row.quantity) }));
    const selected = Object.values(this.#state.entries).flat().filter(entry => !!entry.product)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(entry => ({ ...entry, quantity: defaultQuantity(entry.quantity) }));
    const entries = emptyEntries();
    if (selected.length) {
      const direction = mode === 'SALE' ? 'OUT' : 'IN';
      for (const key of ['IN', 'OUT'] as const) entries[key] = [emptyEntry(key, `entry-${key}-${++this.#nextEntry}`)];
      entries[direction] = [...selected, ...entries[direction]];
    }
    this.#cancelRead(); this.#settlementTarget = null; this.#entryTarget = null; this.#inlineSettlement = false; this.#manualSettlementKeys.clear(); this.#savedSettlementKeys.clear(); this.#defaultAutoSettlementKey = null; this.#customerRefreshSeq++; this.#customerRefreshing = false; this.#revision++;
    this.#publish({ draft: { ...this.#state.draft, businessType: salesBusinessType(mode), lines, orderDiscount: '0.00', settlements: [] },
      entries, picker: null, dirty: true, errors: [], notice: null, totals: null, customerRefreshing: false });
    return true;
  }
  #lineKey(keyOrUniqueSku: string): string | null {
    const rows = this.#state.draft.lines;
    if (rows.some(row => row.key === keyOrUniqueSku)) return keyOrUniqueSku;
    const matches = rows.filter(row => row.sku?.id === keyOrUniqueSku);
    return matches.length === 1 ? matches[0]!.key : null;
  }
  updateLine(keyOrUniqueSku: string, patch: Partial<Pick<SalesProposalLine, 'quantity' | 'dealPrice' | 'pricingRule' | 'discount' | 'isGift' | 'zeroConfirmed'>>): boolean {
    const key = this.#lineKey(keyOrUniqueSku); if (!key) return false;
    if (patch.quantity !== undefined && this.#state.draft.businessType === 'RETURN') patch = { ...patch, quantity: returnQuantity(patch.quantity) };
    return this.#edit({ ...this.#state.draft, lines: this.#state.draft.lines.map(row => row.key === key ? { ...row, ...patch } : row) });
  }
  removeLine(keyOrUniqueSku: string): boolean {
    const key = this.#lineKey(keyOrUniqueSku); if (!key) return false;
    if (this.#state.lineEdit?.key === key) this.cancelLineEdit();
    return this.#edit({ ...this.#state.draft, lines: this.#state.draft.lines.filter(row => row.key !== key) });
  }
  restoreLine(line: SalesProposalLine, index: number, expectedDraft?: SalesProposal): boolean {
    const rows = this.#state.draft.lines;
    if (this.#state.disposed || this.#state.lineEdit || (expectedDraft && this.#state.draft !== expectedDraft) || rows.length >= 200 || rows.some(row => row.key === line.key)) return false;
    const at = Math.max(0, Math.min(index, rows.length));
    return this.#edit({ ...this.#state.draft, lines: [...rows.slice(0, at), line, ...rows.slice(at)] });
  }
  beginLineEdit(key: string): boolean {
    const original = this.#state.draft.lines.find(row => row.key === key);
    if (this.#state.disposed || !original || this.#seeded && !this.#state.draft.hall) return false;
    if (this.#state.lineEdit && this.#state.lineEdit.key !== key) { this.#publish({ notice: '请先确认或取消当前行的改选。' }); return false; }
    if (!this.#state.lineEdit) {
      this.closePicker(); this.#settlementTarget = null; this.#entryTarget = null;
      this.#publish({ lineEdit: { key, original, quantity: original.quantity, dealPrice: original.dealPrice, pricingRule: original.pricingRule, discount: original.discount, isGift: original.isGift, zeroConfirmed: original.zeroConfirmed, product: original.product, sku: original.sku, ...salesProposalLineSelection(original), skuPage: 1 } });
    }
    return true;
  }
  async openLinePicker(key: string, kind: 'product' | 'sku' = 'sku'): Promise<void> {
    if (!this.beginLineEdit(key)) return;
    await this.#read(kind, '', kind === 'sku' ? this.#state.lineEdit!.skuPage : 1, kind === 'sku' ? this.#state.lineEdit!.product : null, null);
  }
  confirmLineEdit(): boolean {
    const edit = this.#state.lineEdit, draft = this.#state.draft;
    if (this.#state.disposed || this.#state.picker || !edit) return false;
    const identity = this.#localLineIdentity(edit);
    if (!identity) { this.#publish({ notice: '请选择商品实际组内的完整规格；改选及原单输入均已保留。' }); return false; }
    if (draft.lines.find(row => row.key === edit.key) !== edit.original) { this.#publish({ notice: '原行已变化，请取消改选后重新选择。' }); return false; }
    const changed = this.#edit({ ...draft, lines: draft.lines.map(row => {
      if (row.key !== edit.key) return row;
      const { sourceSnapshot, sourceLine, sku: _oldSku, specification: _oldSpecification, ...retained } = row, original = this.#savedLines.get(row.key), restored = !!identity.sku && original?.skuId === identity.sku.id;
      const { category: _currentCategory, customerPrice: _currentCustomerPrice, priceFallbackToRetail: _currentFallback, ...currentProduct } = edit.product;
      // A stored reference belongs to the original SKU. A size-only change has
      // no current price read; do not relabel the old reference as a new fact.
      const product = restored ? { ...currentProduct, retailPrice: original.product.retailPrice, ...(original.product.category ? { category: original.product.category } : {}) }
        : sourceSnapshot && edit.product === row.product ? { ...edit.product, retailPrice: null } : edit.product;
      return { ...retained, quantity: edit.quantity, dealPrice: edit.dealPrice, pricingRule: edit.pricingRule, discount: edit.discount, isGift: edit.isGift, zeroConfirmed: edit.zeroConfirmed, ...(restored ? { sourceSnapshot: original!.snapshot, ...(sourceLine ? { sourceLine } : {}) } : {}), product, ...identity };
    }) });
    if (changed) { const updatedRow = this.#state.draft.lines.find(row => row.key === edit.key); this.#publish({ lineEdit: null, ...(updatedRow && productReferencePrice(updatedRow.product) === null ? { notice: '新规格参考价尚未读到。可重新选择商品核对参考价，或明确填写成交单价；未确认价格不会保存。' } : {}) }); }
    return changed;
  }
  updateLineEdit(patch: Partial<Pick<SalesProposalLine, 'quantity' | 'dealPrice' | 'pricingRule' | 'discount' | 'isGift' | 'zeroConfirmed'>>): boolean {
    const edit = this.#state.lineEdit; if (!edit || this.#state.disposed) return false;
    if (patch.quantity !== undefined && this.#state.draft.businessType === 'RETURN') patch = { ...patch, quantity: returnQuantity(patch.quantity) };
    const nextEdit = { ...edit, ...patch };
    const synced = this.#syncAutoSettlements(this.#state.draft, this.#state.entries, nextEdit);
    this.#publish({ draft: synced, lineEdit: nextEdit, errors: [], notice: null }); return true;
  }
  cancelLineEdit(): void {
    this.closePicker();
    if (!this.#state.disposed) {
      const synced = this.#syncAutoSettlements(this.#state.draft, this.#state.entries, null);
      this.#publish({ draft: synced, lineEdit: null });
    }
  }
  #entry(direction: 'IN' | 'OUT', key?: string): SalesProposalEntry | undefined {
    const rows = this.#state.entries[direction]; return key === undefined ? rows.at(-1) : rows.find(row => row.key === key);
  }
  #replaceEntry(direction: 'IN' | 'OUT', entry: SalesProposalEntry): void {
    const filled = !!entry.product || !!entry.query.trim();
    entry = { ...entry, order: filled ? entry.order ?? ++this.#nextEntryOrder : null };
    const entries = { ...this.#state.entries };
    entries[direction] = entries[direction].map(row => row.key === entry.key ? entry : row);
    // Frozen entries()/chooseEntry: selected pending rows stay in place, with
    // one further blank row. All input still belongs to this same session.
    for (const key of ['IN', 'OUT'] as const) {
      const blank = key === direction && !filled ? entry : entries[key].find(row => !row.product && !row.query.trim());
      entries[key] = entries[key].filter(row => row.product || row.query.trim() || row === blank);
      if (!blank) entries[key] = [...entries[key], emptyEntry(key, `entry-${key}-${++this.#nextEntry}`)];
    }
    this.#revision++;
    const synced = this.#syncAutoSettlements(this.#state.draft, entries, this.#state.lineEdit);
    this.#publish({ draft: synced, entries, dirty: true, errors: [], notice: null });
  }
  updateEntry(direction: 'IN' | 'OUT', patch: Partial<Pick<SalesProposalEntry, 'query' | 'quantity' | 'dealPrice' | 'pricingRule' | 'discount' | 'isGift' | 'zeroConfirmed'>>, key?: string): void {
    const entry = this.#entry(direction, key); if (this.#state.disposed || !entry || direction === 'OUT' && this.#state.draft.businessType === 'RETURN') return;
    if (patch.dealPrice !== undefined || patch.discount !== undefined || patch.pricingRule !== undefined) this.#manualPriceEntryProducts.set(entry.key, entry.product?.id ?? null);
    if (patch.quantity !== undefined && this.#state.draft.businessType === 'RETURN') patch = { ...patch, quantity: returnQuantity(patch.quantity) };
    this.#replaceEntry(direction, { ...entry, ...patch, ...(patch.query !== undefined && patch.query !== entry.product?.code ? { product: null, sku: null, color: null, fit: null, defaultFit: null, size: null, sizeGroup: null, skuPage: 1 } : {}) });
  }
  clearEntry(direction: 'IN' | 'OUT', key?: string): void {
    const entry = this.#entry(direction, key); if (this.#state.disposed || !entry) return;
    this.#manualPriceEntryProducts.delete(entry.key);
    this.closePicker(); const rows = this.#state.entries[direction].filter(row => row !== entry);
    if (!rows.some(row => !row.product && !row.query.trim())) rows.push(emptyEntry(direction, `entry-${direction}-${++this.#nextEntry}`));
    this.#revision++;
    const nextEntries = { ...this.#state.entries, [direction]: rows };
    const synced = this.#syncAutoSettlements(this.#state.draft, nextEntries, this.#state.lineEdit);
    this.#publish({ draft: synced, entries: nextEntries, dirty: true, errors: [], notice: null });
  }
  /** Move only preceding, fully specified rows into this same unsaved draft.
   * Stop at incomplete input so picking the next product never reorders rows. */
  finalizeEntriesBefore(direction: 'IN' | 'OUT', key: string): void {
    if (this.#state.disposed || this.#state.lineEdit || !this.#entry(direction, key)) return;
    for (const entry of this.#state.entries[direction]) {
      if (entry.key === key || !entry.sku || !this.canAppendEntry(direction, entry.key)
        || !/^-?[1-9]\d{0,18}$/.test(entry.quantity) || this.#state.draft.lines.length >= 200) break;
      try { quantity(entry.quantity); } catch { break; }
      if (!this.appendEntry(direction, entry.key)) break;
    }
  }
  async openEntryPicker(direction: 'IN' | 'OUT', kind: 'product' | 'sku', key?: string): Promise<void> {
    if (this.#state.draft.businessType === 'RETURN' && direction === 'OUT') return;
    const entry = this.#entry(direction, key);
    if (this.#state.disposed || !entry || this.#state.lineEdit || kind === 'sku' && !entry.product) return;
    this.#entryTarget = { direction, key: entry.key }; this.#settlementTarget = null; this.#inlineSettlement = false;
    await this.#read(kind, kind === 'product' ? entry.query : '', kind === 'sku' ? entry.skuPage : 1, kind === 'sku' ? entry.product : null, null);
  }
  /** Size membership comes from the complete native dictionary. A selected
   * coordinate is local input until a real SKU matches product/color/fit/size. */
  selectSpec(kind: 'color' | 'fit' | 'size', id: string): boolean {
    const picker = this.#state.picker, target = this.#entryTarget, edit = this.#state.lineEdit;
    const selection = edit ?? (target ? this.#entry(target.direction, target.key) : null);
    if (this.#state.disposed || picker?.kind !== 'sku' || picker.phase !== 'ready' || !selection?.product || picker.product?.id !== selection.product.id) return false;
    const rows = picker.specSkus ?? picker.result!.items as readonly CurrentFormSku[];
    let patch: Partial<Pick<SalesProposalEntry, 'color' | 'fit' | 'defaultFit' | 'size' | 'sizeGroup' | 'sku'>>;
    if (kind === 'size') {
      const legacy = rows.find(row => row.id === id || row.sizeId === id);
      const sizeId = legacy?.sizeId ?? id;
      const group = this.#state.sizeGroups.groups.find(group => group.sizes.some(size => size.id === sizeId));
      const size = group?.sizes.find(size => size.id === sizeId);
      // A current product group is a hard boundary, not a default display group.
      // Legacy synthetic readers may lack the dictionary method; they can bind
      // only an exact returned native SKU, never another dictionary coordinate.
      const chosen = size ?? (!this.#reader.readSizeGroups && legacy ? { id: legacy.sizeId, name: legacy.sizeName } : null);
      if (!chosen || !selection.color || !selection.fit) return false;
      const sku = rows.find(row => row.productId === selection.product!.id && row.colorId === selection.color!.id && row.fitId === selection.fit!.id && row.sizeId === chosen.id) ?? null;
      patch = { size: { id: chosen.id, name: chosen.name }, sizeGroup: group ? { id: group.id, name: group.name } : null, sku };
    } else {
      const row = documentSpecOptions(rows, kind, selection).find(row => kind === 'color' ? row.colorId === id : row.fitId === id);
      if (!row) return false;
      if (kind === 'color') {
        const entry = !edit && target ? this.#entry(target.direction, target.key) : null;
        const manualFit = !entry?.defaultFit && selection.fit && rows.some(sku => sku.colorId === row.colorId && sku.fitId === selection.fit!.id) ? selection.fit : null;
        const automaticFit = !manualFit && !this.#seeded && entry && picker.specSkus
          ? defaultDocumentFit(standardDocumentFitSkus(picker.specSkus), row.colorId) : null;
        patch = {
          color: { id: row.colorId, name: row.colorName },
          fit: manualFit ?? automaticFit,
          ...(entry ? { defaultFit: automaticFit } : {}),
          size: null, sizeGroup: null, sku: null,
        };
      } else {
        patch = { fit: { id: row.fitId, name: row.fitName }, ...(!edit ? { defaultFit: null } : {}), size: null, sizeGroup: null, sku: null };
      }
    }
    if (edit) this.#publish({ lineEdit: { ...edit, ...patch, skuPage: picker.page } });
    else if (target) { const entry = this.#entry(target.direction, target.key); if (entry) this.#replaceEntry(target.direction, { ...entry, ...patch, skuPage: picker.page }); }
    this.closePicker(); return true;
  }
  selectSpecWithAutoComplete(kind: 'color' | 'fit' | 'size', id: string): { readonly ok: boolean; readonly completed: boolean } {
    const picker = this.#state.picker, target = this.#entryTarget, edit = this.#state.lineEdit;
    const rows = picker?.kind === 'sku' && picker.phase === 'ready' ? (picker.specSkus ?? picker.result?.items as readonly CurrentFormSku[] ?? []) : [];
    const groups = this.#state.sizeGroups.groups;
    const ok = this.selectSpec(kind, id);
    if (!ok || kind === 'size') return { ok, completed: ok && kind === 'size' };
    const current = edit ? this.#state.lineEdit : target ? this.#entry(target.direction, target.key) : null;
    if (!current?.product || !rows.length) return { ok, completed: false };
    let color = current.color, fit = current.fit, size = current.size, sizeGroup = current.sizeGroup, sku = current.sku;
    if (!color) {
      const colors = [...new Map(rows.filter(row => !fit || row.fitId === fit.id).map(row => [row.colorId, { id: row.colorId, name: row.colorName }])).values()];
      if (colors.length === 1) color = colors[0]!;
    }
    if (color && !fit) {
      const fits = [...new Map(rows.filter(row => row.colorId === color!.id).map(row => [row.fitId, { id: row.fitId, name: row.fitName }])).values()];
      if (fits.length === 1) fit = fits[0]!;
    }
    if (color && fit && !size) {
      const matching = rows.filter(row => row.productId === current.product!.id && row.colorId === color!.id && row.fitId === fit!.id);
      const group = groups.find(item => item.id === current.product!.sizeGroupId) ?? groups[0] ?? null;
      if (matching.length === 1) {
        sku = matching[0]!;
        size = { id: sku.sizeId, name: sku.sizeName };
        sizeGroup = group ? { id: group.id, name: group.name } : null;
      } else if (group && group.sizes.length === 1) {
        const onlySize = group.sizes[0]!;
        size = { id: onlySize.id, name: onlySize.name };
        sizeGroup = { id: group.id, name: group.name };
        sku = matching.find(row => row.sizeId === onlySize.id) ?? null;
      }
    }
    const changed = color !== current.color || fit !== current.fit || size !== current.size || sku !== current.sku;
    if (changed) {
      const patch = { color, fit, size, sizeGroup, sku };
      if (edit && this.#state.lineEdit) this.#publish({ lineEdit: { ...this.#state.lineEdit, ...patch } });
      else if (target) { const latest = this.#entry(target.direction, target.key); if (latest) this.#replaceEntry(target.direction, { ...latest, ...patch }); }
    }
    return { ok, completed: !!(color && fit && size) };
  }
  selectMultipleSizes(ids: readonly string[]): { readonly ok: boolean; readonly count: number; readonly firstKey: string | null } {
    const uniqueIds = [...new Set(ids)], fail = { ok: false, count: 0, firstKey: null } as const;
    if (!uniqueIds.length) return fail;
    if (uniqueIds.length === 1) { const ok = this.selectSpec('size', uniqueIds[0]!); return { ok, count: ok ? 1 : 0, firstKey: null }; }
    const picker = this.#state.picker, target = this.#entryTarget, draft = this.#state.draft, entry = target ? this.#entry(target.direction, target.key) : null;
    if (this.#state.disposed || this.#state.lineEdit || picker?.kind !== 'sku' || picker.phase !== 'ready' || !target || !entry?.product || picker.product?.id !== entry.product.id) return fail;
    if (!entry.color || !entry.fit) { this.#publish({ notice: '请先选择颜色和版型，再选择尺码。' }); return fail; }
    const otherPending = Object.values(this.#state.entries).flat().filter(item => item.key !== entry.key && (item.product || item.query.trim())).length;
    if (draft.lines.length + otherPending + uniqueIds.length > 200) { this.#publish({ notice: '单据明细最多 200 行，请减少所选尺码数量。' }); return fail; }
    if (!/^-?[1-9]\d{0,18}$/.test(entry.quantity) || (draft.businessType !== 'SALE' && entry.quantity.startsWith('-') !== (target.direction === 'IN'))) { this.#publish({ notice: '请先填写有效的非零数量，再批量选择尺码。' }); return fail; }
    try { quantity(entry.quantity); } catch { this.#publish({ notice: '数量超出可用范围，输入已保留。' }); return fail; }
    const rows = picker.specSkus ?? picker.result!.items as readonly CurrentFormSku[], resolved: { readonly identity: Pick<Extract<SalesProposalLine, { sku: CurrentFormSku }>, 'sku'> | Pick<Extract<SalesProposalLine, { sku: null }>, 'sku' | 'specification'>; readonly sku: CurrentFormSku | null; readonly size: SalesSpecChoice; readonly sizeGroup: SalesSpecChoice | null }[] = [];
    for (const id of uniqueIds) {
      const legacy = rows.find(row => row.id === id || row.sizeId === id), sizeId = legacy?.sizeId ?? id, group = this.#state.sizeGroups.groups.find(g => g.sizes.some(size => size.id === sizeId)), chosen = group?.sizes.find(s => s.id === sizeId) ?? (!this.#reader.readSizeGroups && legacy ? { id: legacy.sizeId, name: legacy.sizeName } : null);
      if (!chosen) return fail;
      const sku = rows.find(row => row.productId === entry.product!.id && row.colorId === entry.color!.id && row.fitId === entry.fit!.id && row.sizeId === chosen.id) ?? null, sizeChoice = { id: chosen.id, name: chosen.name }, sizeGroup = group ? { id: group.id, name: group.name } : null, identity = this.#localLineIdentity({ product: entry.product, sku, color: entry.color, fit: entry.fit, size: sizeChoice, sizeGroup });
      if (!identity) return fail;
      resolved.push({ identity, sku, size: sizeChoice, sizeGroup });
    }
    this.closePicker();
    if (otherPending > 0) {
      const expanded = resolved.map((item, idx) => ({ ...entry, key: idx === 0 ? entry.key : `entry-${target.direction}-${++this.#nextEntry}`, sku: item.sku, size: item.size, sizeGroup: item.sizeGroup, skuPage: picker.page }));
      if (this.#manualPriceEntryProducts.has(entry.key)) { const manualProd = this.#manualPriceEntryProducts.get(entry.key) ?? null; expanded.slice(1).forEach(r => this.#manualPriceEntryProducts.set(r.key, manualProd)); }
      const nextList = this.#state.entries[target.direction].flatMap(row => row.key === entry.key ? expanded : [row]);
      if (!nextList.some(row => !row.product && !row.query.trim())) nextList.push(emptyEntry(target.direction, `entry-${target.direction}-${++this.#nextEntry}`));
      const entries = { ...this.#state.entries, [target.direction]: nextList }, ordered = Object.values(entries).flat().filter(row => row.product || row.query.trim()).sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER)), rank = new Map(ordered.map((row, idx) => [row.key, idx + 1]));
      this.#nextEntryOrder = Math.max(this.#nextEntryOrder, ordered.length);
      const reordered = { IN: entries.IN.map(row => rank.has(row.key) ? { ...row, order: rank.get(row.key)! } : row), OUT: entries.OUT.map(row => rank.has(row.key) ? { ...row, order: rank.get(row.key)! } : row) };
      this.#revision++; this.#publish({ draft: this.#syncAutoSettlements(this.#state.draft, reordered, this.#state.lineEdit), entries: reordered, dirty: true, errors: [], notice: null });
      return { ok: true, count: expanded.length, firstKey: expanded[0]!.key };
    }
    const newLines: SalesProposalLine[] = resolved.map(item => ({ key: `local-line-${++this.#nextLine}`, ...item.identity, product: entry.product!, quantity: entry.quantity, dealPrice: entry.dealPrice, pricingRule: entry.pricingRule, discount: entry.discount, isGift: entry.isGift, zeroConfirmed: entry.zeroConfirmed }));
    this.#manualPriceEntryProducts.delete(entry.key);
    const nextRows = this.#state.entries[target.direction].filter(row => row !== entry); if (!nextRows.some(row => !row.product && !row.query.trim())) nextRows.push(emptyEntry(target.direction, `entry-${target.direction}-${++this.#nextEntry}`));
    const nextEntries = { ...this.#state.entries, [target.direction]: nextRows }; this.#revision++; this.#publish({ draft: this.#syncAutoSettlements({ ...draft, lines: [...draft.lines, ...newLines] }, nextEntries, this.#state.lineEdit), entries: nextEntries, dirty: true, errors: [], notice: null });
    return { ok: true, count: newLines.length, firstKey: newLines[0]!.key };
  }
  async selectProductWithAutoSpecs(id: string): Promise<{ readonly ok: boolean; readonly completed: boolean }> {
    const target = this.#entryTarget, edit = this.#state.lineEdit;
    const ok = await this.select(id);
    if (!ok || this.#state.disposed || !this.#scope.active) return { ok, completed: false };
    const current = edit ? this.#state.lineEdit : target ? this.#entry(target.direction, target.key) : null;
    if (!current?.product?.sizeGroupId) return { ok, completed: false };
    const product = current.product;
    await this.#read('sku', '', 1, product, null);
    if (this.#state.disposed || !this.#scope.active) return { ok, completed: false };
    const latest = edit ? this.#state.lineEdit : target ? this.#entry(target.direction, target.key) : null;
    const picker = this.#state.picker;
    if (!latest || latest.product?.id !== product.id || picker?.kind !== 'sku' || picker.phase !== 'ready' || picker.product?.id !== product.id) {
      if (picker?.kind === 'sku') this.closePicker();
      return { ok, completed: false };
    }
    const rows = picker.specSkus ?? [];
    const groups = this.#state.sizeGroups.groups;
    const colors = [...new Map(rows.map(row => [row.colorId, { id: row.colorId, name: row.colorName }])).values()];
    const color = colors.length === 1 ? colors[0]! : null;
    let fit: SalesSpecChoice | null = null;
    let defaultFit: SalesSpecChoice | null = null;
    if (color) {
      const fits = [...new Map(rows.filter(row => row.colorId === color.id).map(row => [row.fitId, { id: row.fitId, name: row.fitName }])).values()];
      if (fits.length === 1) fit = fits[0]!;
      else if (!this.#seeded && !edit) {
        defaultFit = defaultDocumentFit(standardDocumentFitSkus(rows), color.id);
        fit = defaultFit;
      }
    }
    let size: SalesSpecChoice | null = null, sizeGroup: SalesSpecChoice | null = null, sku: CurrentFormSku | null = null;
    if (color && fit) {
      const matching = rows.filter(row => row.productId === product.id && row.colorId === color.id && row.fitId === fit!.id);
      const group = groups.find(item => item.id === product.sizeGroupId) ?? groups[0] ?? null;
      if (matching.length === 1) {
        sku = matching[0]!;
        size = { id: sku.sizeId, name: sku.sizeName };
        sizeGroup = group ? { id: group.id, name: group.name } : null;
      } else if (group && group.sizes.length === 1) {
        const onlySize = group.sizes[0]!;
        size = { id: onlySize.id, name: onlySize.name };
        sizeGroup = { id: group.id, name: group.name };
        sku = matching.find(row => row.sizeId === onlySize.id) ?? null;
      }
    }
    this.closePicker();
    if (color || fit || size || sku) {
      if (edit && this.#state.lineEdit) this.#publish({ lineEdit: { ...this.#state.lineEdit, color, fit, size, sizeGroup, sku } });
      else if (target) { const row = this.#entry(target.direction, target.key); if (row) this.#replaceEntry(target.direction, { ...row, color, fit, defaultFit, size, sizeGroup, sku }); }
    }
    return { ok, completed: !!(color && fit && size) };
  }
  #localLineIdentity(row: { readonly product: CurrentFormProduct; readonly sku: CurrentFormSku | null; readonly color: SalesSpecChoice | null; readonly fit: SalesSpecChoice | null; readonly size: SalesSpecChoice | null; readonly sizeGroup: SalesSpecChoice | null }): Pick<Extract<SalesProposalLine, { sku: CurrentFormSku }>, 'sku'> | Pick<Extract<SalesProposalLine, { sku: null }>, 'sku' | 'specification'> | null {
    if (row.sku) return row.sku.productId === row.product.id && (!row.color || row.sku.colorId === row.color.id) && (!row.fit || row.sku.fitId === row.fit.id) && (!row.size || row.sku.sizeId === row.size.id) ? { sku: row.sku } : null;
    if (!row.color || !row.fit || !row.size || !row.product.sizeGroupId || row.sizeGroup?.id !== row.product.sizeGroupId || !this.#dictionaryGroups.get(row.product.sizeGroupId)?.sizes.some(size => size.id === row.size!.id)) return null;
    return { sku: null, specification: { color: row.color, fit: row.fit, size: row.size, sizeGroup: row.sizeGroup } };
  }
  get canConfirmLineEdit(): boolean { const edit = this.#state.lineEdit; return !!edit && !this.#state.picker && !!this.#localLineIdentity(edit) && this.#state.draft.lines.find(row => row.key === edit.key) === edit.original; }
  canAppendEntry(direction: 'IN' | 'OUT', key?: string): boolean { const entry = this.#entry(direction, key); return !!entry?.product && entry.query === entry.product.code && !!this.#localLineIdentity({ ...entry, product: entry.product }); }
  appendEntry(direction: 'IN' | 'OUT', key?: string): boolean {
    const entry = this.#entry(direction, key), draft = this.#state.draft;
    const identity = entry?.product ? this.#localLineIdentity({ ...entry, product: entry.product }) : null;
    if (this.#state.disposed || this.#state.lineEdit || !entry?.product || entry.query !== entry.product.code || !identity) {
      this.#publish({ notice: entry?.size && !entry.sku ? `所选 ${entry.product?.code ?? ''} / ${entry.color?.name ?? ''} / ${entry.fit?.name ?? ''} / ${entry.size.name} 尚无真实 SKU；数量、价格及尺码输入已保留。` : '请选择款号、颜色、版型及尺码后完成录入。' }); return false;
    }
    if (draft.lines.length >= 200 || !/^-?[1-9]\d{0,18}$/.test(entry.quantity) || draft.businessType !== 'SALE' && entry.quantity.startsWith('-') !== (direction === 'IN')) {
      this.#publish({ notice: '请核对当前分区的数量方向及 200 行上限；输入已保留。' }); return false;
    }
    try { quantity(entry.quantity); } catch { this.#publish({ notice: '数量超出可用范围，输入已保留。' }); return false; }
    this.closePicker();
    const ok = this.#edit({ ...draft, lines: [...draft.lines, { key: `local-line-${++this.#nextLine}`, ...identity, product: entry.product, quantity: entry.quantity, dealPrice: entry.dealPrice, pricingRule: entry.pricingRule, discount: entry.discount, isGift: entry.isGift, zeroConfirmed: entry.zeroConfirmed }] });
    if (ok) this.clearEntry(direction, entry.key);
    return ok;
  }
  flushEntries(): boolean {
    for (const direction of ['IN', 'OUT'] as const) for (const entry of this.#state.entries[direction]) {
      if ((entry.product || entry.query.trim()) && !this.appendEntry(direction, entry.key)) return false;
    }
    return true;
  }
  addSettlement(): boolean {
    const draft = this.#state.draft;
    if (this.#state.disposed) return false;
    this.#touchedDefaults.add('settlement');
    if (draft.settlements.length >= 3) { this.#publish({ notice: '最多添加3笔收退款，原输入已保留。' }); return false; }
    let existingSettled = 0n;
    try {
      for (const row of draft.settlements) existingSettled += (row.direction === 'RECEIVE' ? 1n : -1n) * amount(row.amount);
    } catch { this.#publish({ notice: '请先为已有收退款行填写有效金额，再添加下一笔；原输入已保留。' }); return false; }
    const netDue = this.#computeNetDue(draft, this.#state.entries, this.#state.lineEdit);
    const remaining = netDue === null ? null : netDue - existingSettled;
    const expectedDirection: 'RECEIVE' | 'REFUND' = (netDue !== null && netDue < 0n) || draft.businessType === 'RETURN' ? 'REFUND' : 'RECEIVE';
    const overshot = remaining !== null && ((remaining < 0n && expectedDirection === 'RECEIVE') || (remaining > 0n && expectedDirection === 'REFUND'));
    const singleAutoBalanced = draft.settlements.length === 1 && !this.#manualSettlementKeys.has(draft.settlements[0]!.key) && remaining === 0n;
    if (!singleAutoBalanced) {
      for (const row of draft.settlements) this.#manualSettlementKeys.add(row.key);
    }
    const autoFill = remaining !== null && remaining !== 0n && !overshot;
    const key = `local-settlement-${++this.#nextSettlement}`;
    if (singleAutoBalanced || overshot) this.#manualSettlementKeys.add(key);
    return this.#edit({
      ...draft,
      settlements: [
        ...draft.settlements,
        {
          key,
          method: null,
          account: null,
          direction: autoFill && remaining! < 0n ? 'REFUND' : 'RECEIVE',
          amount: autoFill ? this.#formatMinor(remaining!) : '',
        },
      ],
    });
  }
  async openPaymentPicker(key: string | null, kind: 'paymentMethod' | 'paymentAccount'): Promise<void> {
    const row = this.#state.draft.settlements.find(row => row.key === key);
    if (this.#state.disposed || this.#state.lineEdit || key !== null && !row || kind === 'paymentAccount' && !row?.method) return;
    this.#touchedDefaults.add('settlement');
    this.#entryTarget = null; this.#settlementTarget = key; this.#inlineSettlement = true;
    await this.#read(kind, '', 1, null, kind === 'paymentAccount' ? row!.method : null);
  }
  updateSignedSettlement(key: string | null, raw: string): boolean {
    if (this.#state.disposed) return false;
    this.#touchedDefaults.add('settlement');
    // First visible amount accepts local draft intent before hall selection.
    // It does not authorize a hall-scoped picker or create a valid settlement:
    // method/account remain unknown and native SAVE validation is unchanged.
    if (key === null && !this.#state.draft.hall && !this.#state.draft.settlements.length) {
      const nextKey = `local-settlement-${++this.#nextSettlement}`;
      this.#manualSettlementKeys.add(nextKey);
      return this.#edit({ ...this.#state.draft, settlements: [{ key: nextKey, method: null, account: null,
        direction: raw.startsWith('-') ? 'REFUND' : 'RECEIVE', amount: raw.startsWith('-') ? raw.slice(1) : raw }] });
    }
    if (key === null) {
      const nextKey = `local-settlement-${++this.#nextSettlement}`;
      this.#manualSettlementKeys.add(nextKey);
      const val = raw.startsWith('-') ? raw.slice(1) : raw;
      return this.#edit({ ...this.#state.draft, settlements: [...this.#state.draft.settlements, { key: nextKey, method: null, account: null,
        direction: raw.startsWith('-') ? 'REFUND' : 'RECEIVE', amount: val }] });
    }
    const val = raw.startsWith('-') ? raw.slice(1) : raw;
    return this.updateSettlement(key, { direction: raw.startsWith('-') ? 'REFUND' : 'RECEIVE', amount: val });
  }
  updateSettlement(key: string, patch: { readonly amount?: string; readonly direction?: 'RECEIVE' | 'REFUND' }): boolean {
    if (!this.#state.draft.settlements.some(row => row.key === key)) return false;
    this.#touchedDefaults.add('settlement');
    if (patch.amount !== undefined) this.#manualSettlementKeys.add(key);
    return this.#edit({ ...this.#state.draft, settlements: this.#state.draft.settlements.map(row => row.key === key ? { ...row, ...patch } : row) });
  }
  removeSettlement(key: string): boolean {
    this.#touchedDefaults.add('settlement');
    this.#manualSettlementKeys.delete(key);
    return this.#edit({ ...this.#state.draft, settlements: this.#state.draft.settlements.filter(row => row.key !== key) });
  }
  clearReference(kind: 'hall' | 'salesperson' | 'customer' | 'warehouse' | 'paymentMethod' | 'paymentAccount', paymentKey?: string): boolean {
    if (this.#state.disposed) return false;
    this.closePicker();
    const draft = this.#state.draft;
    if (kind === 'salesperson') this.#salespersonDefaultClosed = true;
    if (kind === 'paymentMethod' || kind === 'paymentAccount') { if (paymentKey && paymentKey === this.#defaultAutoSettlementKey) this.#defaultAutoSettlementKey = null; this.#touchedDefaults.add('settlement'); return this.#edit({ ...draft, settlements: draft.settlements.map(row => row.key === paymentKey ? { ...row, account: null, ...(kind === 'paymentMethod' ? { method: null } : {}) } : row) }); }
    if (kind === 'hall') { this.#touchedDefaults.add('hall'); this.#touchedDefaults.add('warehouse'); this.#savedWarehouse = null; return this.#edit({ ...draft, hall: null, warehouse: null }); }
    if (kind === 'customer') { this.#customerRefreshSeq++; this.#customerRefreshing = false; this.#lastCustomerTier = draft.customer?.priceTier ?? this.#lastCustomerTier; this.#touchedDefaults.add('customer'); this.#publish({ customerRefreshing: false }); }
    if (kind === 'warehouse') this.#touchedDefaults.add(kind);
    return this.#edit({ ...draft, [kind]: null });
  }
  clearSalesperson(): boolean { return this.clearReference('salesperson'); }
  #catalogueContext(): CurrentFormLineContext {
    const hall = this.#state.draft.hall;
    return hall ? { kind: 'SALES', hallId: entityId('hall', hall.id) } : { kind: 'SALES_DRAFT' };
  }
  get canScan(): boolean { return !this.#state.disposed && !!this.#reader.readBarcode; }
  readonly #loadingScanners = new Set<DocumentScanController>();
  createScanner(direction: 'IN' | 'OUT', inlineEntryKey?: string): DocumentScanController {
    const scannedProducts = new WeakMap<object, { readonly product: CurrentFormProduct; readonly customerId: string | null }>();
    const controller = new DocumentScanController({ timeoutMs: 3_000, scope: this.#scope, ...(this.#onAccessFailure ? { onAccessFailure: this.#onAccessFailure } : {}),
      target: () => {
        const { hall, warehouse, businessType } = this.#state.draft;
        return this.canScan && !this.#state.lineEdit && !(direction === 'IN' && businessType === 'SALE' && !this.#savedSignedSale) && !(direction === 'OUT' && businessType === 'RETURN')
          ? { key: `${this.#revision}:${direction}`, context: hall && warehouse ? { kind: 'SALES', hallId: entityId('hall', hall.id), warehouseId: entityId('warehouse', warehouse.id) } : { kind: 'SALES_DRAFT' } } : null;
      },
      resolve: async (query, signal) => {
        const startedAt = Date.now();
        const result = await this.#reader.readBarcode!(query, signal);
        if (result.state !== 'FOUND' || signal.aborted) return result;
        const alreadyInDraft = this.#state.draft.lines.some(row => row.sku?.id === result.sku.id && row.quantity.startsWith('-') === (direction === 'IN'));
        if (alreadyInDraft) return result;
        const remainingMs = 2_500 - (Date.now() - startedAt);
        if (remainingMs <= 150) return result;
        const lookupBudgetMs = Math.min(1_200, remainingMs);
        const expectedCustomerId = this.#state.draft.customer?.id ?? null;
        const customerId = expectedCustomerId ? entityId('customer', expectedCustomerId) : undefined;
        const local = new AbortController();
        const onOuterAbort = () => local.abort();
        signal.addEventListener('abort', onOuterAbort, { once: true });
        const timer = setTimeout(() => local.abort(), lookupBudgetMs);
        try {
          const res = await this.#reader.readProducts({ context: this.#catalogueContext(), search: result.sku.productCode, page: 1, pageSize: 20, ...(customerId ? { customerId } : {}) }, local.signal);
          const found = res.items.find(item => item.id === result.sku.productId);
          if (found) scannedProducts.set(result, { product: found, customerId: expectedCustomerId });
        } catch {
          // Non-fatal: bounded lookup never drops a found barcode; server-side minimum price enforcement remains authoritative on APPROVE.
        } finally {
          clearTimeout(timer);
          signal.removeEventListener('abort', onOuterAbort);
        }
        return result;
      },
      apply: result => {
        const draft = this.#state.draft, matches = draft.lines.filter(row => row.sku?.id === result.sku.id && row.quantity.startsWith('-') === (direction === 'IN'));
        if (matches.length > 1) return { ok: false, message: '同规格有多条明细，请在原行明确修改数量；未选择或合并价格行。' };
        const existing = matches[0];
        if (!existing && draft.lines.length >= 200) return { ok: false, message: '本草稿最多 200 行，未新增明细。' };
        try {
          if (existing && !/^-?[1-9]\d{0,18}$/.test(existing.quantity)) throw Error();
          const next = existing ? (quantity(existing.quantity) + (direction === 'IN' ? -1n : 1n)).toString() : direction === 'IN' ? '-1' : '1'; quantity(next);
          // Exact lookup supplies identity/names; synchronous product metadata lookup
          // hydrates minimumPrice (and reference/wholesale pricing for the same customer)
          // before inserting the row so no background draft mutation can interrupt save/lineEdit.
          const hydrated = scannedProducts.get(result);
          const sameCustomer = !!hydrated && hydrated.customerId === (draft.customer?.id ?? null);
          const product: CurrentFormProduct = { id: result.sku.productId, code: result.sku.productCode, name: result.sku.productName, retailPrice: hydrated?.product.retailPrice ?? null, minimumPriceAvailability: 'UNAVAILABLE', ...(hydrated?.product.minimumPrice !== undefined ? { minimumPrice: hydrated.product.minimumPrice } : {}), ...(sameCustomer && hydrated.product.customerPrice !== undefined ? { customerPrice: hydrated.product.customerPrice } : {}), ...(sameCustomer && hydrated.product.priceFallbackToRetail !== undefined ? { priceFallbackToRetail: hydrated.product.priceFallbackToRetail } : {}), ...(sameCustomer && hydrated.product.wholesalePrices !== undefined ? { wholesalePrices: hydrated.product.wholesalePrices } : {}), ...(sameCustomer && hydrated.product.lastDealPrice !== undefined ? { lastDealPrice: hydrated.product.lastDealPrice } : {}), ...(sameCustomer && hydrated.product.lastDealDate !== undefined ? { lastDealDate: hydrated.product.lastDealDate } : {}) };
          const lineKey = `local-line-${++this.#nextLine}`;
          const autoDealPrice = defaultDealPriceForProduct(product, draft.customer, this.#isOperationalSalesperson());
          const ok = this.#edit({ ...draft, lines: existing ? draft.lines.map(row => row === existing ? { ...row, quantity: next } : row)
            : [...draft.lines, { key: lineKey, sku: result.sku, product, quantity: next, dealPrice: autoDealPrice, pricingRule: 'UNIT_PRICE', discount: '', isGift: false, zeroConfirmed: false }] });
          if (ok && inlineEntryKey) this.clearEntry(direction, inlineEntryKey);
          return { ok, message: ok ? `已录入 ${result.sku.skuCode}，数量 ${next}。${existing ? '' : autoDealPrice ? `已自动带入单价 ¥${autoDealPrice}。` : '请填写成交价。'}` : '当前草稿已关闭，未录入。' };
        } catch { return { ok: false, message: '原行数量尚未有效或已达上限，请先修正原行；未覆盖输入。' }; }
      },
    });
    controller.subscribe(() => {
      if (controller.getSnapshot().phase === 'loading') this.#loadingScanners.add(controller);
      else this.#loadingScanners.delete(controller);
    });
    return controller;
  }
  #isOperationalSalesperson(): boolean {
    const id = this.#scope.identity;
    return id.role !== undefined && effectiveOperationalRole({ role: id.role, roles: id.roles }) === 'SALESPERSON';
  }
  #scanReadyToSave(): boolean {
    if (!this.#loadingScanners.size) return true;
    this.#publish({ errors: ['正在核对条码，请等扫码完成再保存。'] });
    return false;
  }
  async openPicker(kind: Exclude<SalesProposalPicker, 'sku' | 'paymentAccount'>): Promise<void> {
    if (this.#state.disposed) return;
    if (this.#state.lineEdit) { this.#publish({ notice: '请先确认或取消当前行的改选。' }); return; }
    if (kind === 'salesperson') this.#salespersonDefaultClosed = true;
    if (kind === 'hall' || kind === 'customer' || kind === 'warehouse') this.#touchedDefaults.add(kind);
    if (kind === 'paymentMethod') this.#touchedDefaults.add('settlement');
    this.#settlementTarget = null; this.#entryTarget = null; this.#inlineSettlement = false;
    await this.#read(kind, '', 1, null, null);
  }
  async openSettlementPicker(key: string): Promise<void> {
    if (this.#state.disposed || !this.#state.draft.settlements.some(row => row.key === key)) return;
    if (this.#state.lineEdit) { this.#publish({ notice: '请先确认或取消当前行的改选。' }); return; }
    this.#touchedDefaults.add('settlement');
    this.#settlementTarget = key; this.#entryTarget = null; this.#inlineSettlement = false;
    await this.#read('paymentMethod', '', 1, null, null);
  }
  async search(search: string): Promise<void> { const p = this.#state.picker; if (p && p.kind !== 'sku') { if (p.kind === 'product' && this.#entryTarget) this.updateEntry(this.#entryTarget.direction, { query: search }, this.#entryTarget.key); await this.#read(p.kind, search, 1, p.product, p.method); } }
  async page(page: number): Promise<void> {
    const p = this.#state.picker;
    if (!p || p.phase !== 'ready' || !p.result || !Number.isSafeInteger(page) || page < 1 || BigInt(page - 1) * 20n >= p.result.exactTotal) return;
    await this.#read(p.kind, p.search, page, p.product, p.method);
  }
  loadMoreReferences(): Promise<void> { return this.#loadMoreCandidates('REFERENCE'); }
  loadMoreProducts(): Promise<void> { return this.#loadMoreCandidates('PRODUCT'); }
  async #loadMoreCandidates(group:'REFERENCE'|'PRODUCT'): Promise<void> {
    const p = this.#state.picker;
    if (!p || p.kind === 'sku' || (p.kind==='product')!==(group==='PRODUCT') || p.phase !== 'ready' ||
      !p.result || BigInt(p.page) * 20n >= p.result.exactTotal) return;
    await this.#read(p.kind, p.search, p.page + 1, p.product, p.method, p.result);
  }
  async retry(): Promise<void> {
    const p = this.#state.picker;
    if (p?.phase !== 'error') return;
    if (p.kind === 'sku') this.#dictionaryGroups.clear();
    await this.#read(p.kind, p.search, p.page, p.product, p.method, p.appendingCandidates ? p.result : null);
  }
  closePicker(): void {
    const { picker, notice } = this.#state;
    const clearError = picker?.phase === 'error' &&
      (notice === candidateReadFailure || notice === candidateSizeGroupFailure);
    this.#cancelRead(); this.#settlementTarget = null; this.#entryTarget = null; this.#inlineSettlement = false;
    if (!this.#state.disposed) this.#publish({ picker: null, ...(clearError ? { notice: null } : {}) });
  }
  async #read(kind: SalesProposalPicker, search: string, page: number, product: CurrentFormProduct | null, method: CurrentSalesReferenceItem | null, previousCandidates: CurrentFormPage<Candidate> | null = null): Promise<void> {
    if (this.#state.disposed) return;
    this.#cancelRead(); const sequence = this.#sequence, request = new AbortController(); this.#request = request;
    const signal = AbortSignal.any([request.signal, this.#scope.signal]); const hall = this.#state.draft.hall;
    this.#publish({ picker: { kind, search, page, product, method, phase: 'loading', result: previousCandidates, ...(previousCandidates ? { appendingCandidates: true } : {}) }, ...(kind === 'sku' ? { sizeGroups: { phase: 'unavailable' as const, groups: [] } } : {}), notice: null });
    try {
      const hallId = hall ? entityId('hall', hall.id) : null;
      let result: CurrentFormPage<Candidate>;
      if (kind === 'product') {
        const customerId = this.#state.draft.customer ? entityId('customer', this.#state.draft.customer.id) : undefined;
        result = await this.#reader.readProducts({ context: this.#catalogueContext(), search, page, pageSize: 20, ...(customerId ? { customerId } : {}) }, signal);
      }
      else if (kind === 'sku') {
        const query = { context: this.#catalogueContext(), productId: product!.id, page, pageSize: 20 as const };
        this.#specSkus.clear();
        if(!product?.sizeGroupId)throw new Error('CURRENT_PRODUCT_SIZE_GROUP_MISSING');
        const complete=await readCompleteSkuPages(this.#skuPool,signal,(next,operationSignal)=>this.#reader.readProductSkus({...query,page:next},operationSignal),page,product.id,product.sizeGroupId);
        if(signal.aborted||sequence!==this.#sequence||this.#state.disposed)return;
        result=complete.first;
        const key=`${hallId}:${product.id}`;this.#specSkus.set(key,complete.items);
        if (this.#reader.readSizeGroups) {
          const skus = this.#specSkus.get(key) ?? [];
          const declared = product && 'sizeGroupId' in product && typeof product.sizeGroupId === 'string' ? product.sizeGroupId : null;
          const projected = new Set(skus.map(sku => sku.sizeGroupId));
          // Only explicit current product metadata is the hard boundary. An
          // existing SKU, a default group or a complete global dictionary cannot
          // supply missing product metadata, including for zero-SKU products.
          if (!declared) throw new Error('CURRENT_PRODUCT_SIZE_GROUP_MISSING');
          if (projected.size > 1 || [...projected].some(id => id !== declared)) throw new Error('CURRENT_PRODUCT_SIZE_GROUP_CONFLICT');
          const assigned = declared;this.#dictionaryGroups.delete(assigned);
          {
            const groups: DictionarySizeGroup[] = [];
            for (let next = 1; ; next++) {
              const data = await this.#reader.readSizeGroups({ search: '', page: next, pageSize: 100 }, signal);
              if (signal.aborted || sequence !== this.#sequence || this.#state.disposed) return;
              groups.push(...data.items);
              if(data.items.some(group=>group.id===assigned)||next*data.pageSize>=data.total)break;
            }
            for (const group of groups) this.#dictionaryGroups.set(group.id, group);

          }
          if (signal.aborted || sequence !== this.#sequence || this.#state.disposed) return;
          const actual = this.#dictionaryGroups.get(assigned);
          if (!actual) throw new Error('CURRENT_PRODUCT_SIZE_GROUP_MISSING');
          this.#publish({ sizeGroups: { phase: 'ready', groups: [actual] } });
        }
      }
      else {
        const query: CurrentSalesReferenceQuery = kind === 'hall' ? { kind, hallId: null, search, page, pageSize: 20 }
          : kind === 'salesperson' || kind === 'paymentMethod' ? { kind, hallId, search, page, pageSize: 20 }
          : kind === 'paymentAccount' ? { kind, hallId, paymentMethodId: entityId('paymentMethod', method!.id), search, page, pageSize: 20 }
          : { kind, hallId, search, page, pageSize: 20 };
        result = await this.#reader.readSalesReferences(query, signal);
      }
      if (signal.aborted || sequence !== this.#sequence || this.#state.disposed) return;
      this.#publish({ picker: { kind, search, page, product, method, phase: 'ready', result: previousCandidates ? { ...result, items: [...new Map([...previousCandidates.items, ...result.items].map(row => [row.id, row])).values()] } : result, ...(kind === 'sku' ? { specSkus: this.#specSkus.get(`${hallId}:${product!.id}`) ?? [] } : {}) } });
    } catch (error) {
      if (signal.aborted || sequence !== this.#sequence || this.#state.disposed) return;
      if (error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(error.kind)) { this.#scope.dispose(); try { this.#onAccessFailure?.(error); } catch { /* Scope already cleared. */ } return; }
      this.#publish({ picker: { kind, search, page, product, method, phase: 'error', result: previousCandidates, ...(previousCandidates ? { appendingCandidates: true } : {}) }, notice: error instanceof Error && error.message.startsWith('CURRENT_PRODUCT_SIZE_GROUP_') ? candidateSizeGroupFailure : candidateReadFailure });
    } finally { if (this.#request === request) this.#request = null; }
  }
  hallChangeRequiresReset(_id: string): boolean {
    return false;
  }
  /** Capture a validated candidate before closing its menu; confirmation never trusts a later picker. */
  prepareHallChange(id: string): (() => boolean) | null {
    const { picker, draft, entries, lineEdit } = this.#state;
    if (this.#state.disposed || !this.#scope.active || picker?.kind !== 'hall' || (picker.phase !== 'ready' && !picker.appendingCandidates) || !this.hallChangeRequiresReset(id)) return null;
    const hall = picker.result?.items.find(row => row.id === id) as CurrentSalesReferenceItem | undefined;
    if (!hall || hall.hallId !== hall.id) return null;
    this.closePicker(); let consumed = false;
    return () => {
      if (consumed || this.#state.disposed || !this.#scope.active || this.#state.draft !== draft || this.#state.entries !== entries || this.#state.lineEdit !== lineEdit || this.#state.picker !== null) return false;
      consumed = true;
      this.#cancelRead(); this.#savedLines.clear(); this.#specSkus.clear(); this.#savedWarehouse = null;
      this.#settlementTarget = null; this.#entryTarget = null; this.#inlineSettlement = false; this.#salespersonDefaultClosed = true; this.#touchedDefaults.add('hall'); this.#touchedDefaults.add('customer'); this.#touchedDefaults.add('warehouse'); this.#touchedDefaults.add('settlement'); this.#manualSettlementKeys.clear(); this.#savedSettlementKeys.clear(); this.#manualPriceEntryProducts.clear(); this.#defaultAutoSettlementKey = null; this.#customerRefreshSeq++; this.#customerRefreshing = false; this.#lastCustomerTier = null; this.#revision++;
      this.#publish({ draft: { ...draft, hall, customer: null, salesperson: null, warehouse: null, lines: [], settlements: [], orderDiscount: '0.00' }, entries: emptyEntries(), lineEdit: null, picker: null, dirty: true, errors: [], notice: null, totals: null, customerRefreshing: false });
      return true;
    };
  }
  customerTierChangeRequiresPrompt(id: string): boolean {
    const { picker, draft, entries, lineEdit } = this.#state;
    if (picker?.kind !== 'customer') return false;
    const nextCustomer = picker.result?.items.find(row => row.id === id) as CurrentSalesReferenceItem | undefined;
    if (!nextCustomer || (draft.customer && nextCustomer.id === draft.customer.id)) return false;
    const oldTier = draft.customer?.priceTier ?? this.#lastCustomerTier ?? 'retail_price';
    const nextTier = nextCustomer.priceTier ?? 'retail_price';
    if (oldTier === nextTier && !(draft.customer === null && nextTier !== 'retail_price')) return false;
    return draft.lines.length > 0 || !!lineEdit || Object.values(entries).flat().some(entry => !!entry.product);
  }
  prepareCustomerChange(id: string): ((recalculatePrices: boolean) => Promise<boolean>) | null {
    const p = this.#state.picker;
    if (this.#state.disposed || !this.#scope.active || p?.kind !== 'customer' || (p.phase !== 'ready' && !p.appendingCandidates)) return null;
    const nextCustomer = p.result?.items.find(row => row.id === id) as CurrentSalesReferenceItem | undefined;
    if (!nextCustomer) return null;
    const expectedHallId = this.#state.draft.hall?.id ?? null;
    this.closePicker();
    let consumed = false;
    return (recalculatePrices: boolean) => {
      if (consumed || this.#state.disposed || !this.#scope.active || (this.#state.draft.hall?.id ?? null) !== expectedHallId) return Promise.resolve(false);
      consumed = true;
      return this.#applyCustomerCandidate(nextCustomer, recalculatePrices);
    };
  }
  async applyCustomerSelection(id: string, recalculatePrices: boolean): Promise<boolean> {
    const p = this.#state.picker;
    if (this.#state.disposed || p?.kind !== 'customer' || (p.phase !== 'ready' && !p.appendingCandidates)) return false;
    const nextCustomer = p.result?.items.find(row => row.id === id) as CurrentSalesReferenceItem | undefined;
    if (!nextCustomer) return false;
    this.closePicker();
    return this.#applyCustomerCandidate(nextCustomer, recalculatePrices);
  }
  async #applyCustomerCandidate(nextCustomer: CurrentSalesReferenceItem, recalculatePrices: boolean): Promise<boolean> {
    if (this.#state.disposed || !this.#scope.active) return false;
    const refreshSeq = ++this.#customerRefreshSeq;
    this.#customerRefreshing = false;
    this.#touchedDefaults.add('customer');
    let draft = this.#state.draft;
    const expectedHallId = draft.hall?.id ?? null;
    const oldTier = draft.customer?.priceTier ?? this.#lastCustomerTier ?? 'retail_price';
    const nextTier = nextCustomer.priceTier ?? 'retail_price';
    const pruneUntouchedAutoForNonRetail = (rows: SalesProposal['settlements']): SalesProposal['settlements'] => {
      if (!isNonRetailCustomer(nextCustomer)) return rows;
      const onlyUntouchedAuto = rows.length === 1
        && rows[0]!.key === this.#defaultAutoSettlementKey
        && !this.#manualSettlementKeys.has(rows[0]!.key)
        && !this.#savedSettlementKeys.has(rows[0]!.key);
      if (onlyUntouchedAuto) { this.#defaultAutoSettlementKey = null; return []; }
      return rows;
    };
    const freezeDiscountToUnitPrice = <T extends { readonly product: CurrentFormProduct; readonly dealPrice: string; readonly isGift: boolean | null; readonly pricingRule: SalesProposalLine['pricingRule']; readonly discount: string }>(row: T): T => {
      if (row.isGift === true || row.pricingRule !== 'DISCOUNT') return row;
      const refPrice = productReferencePrice(row.product);
      const rawDiscount = row.discount.trim();
      if (refPrice === null || !/^\d{1,2}(?:\.\d)?$/.test(rawDiscount)) return row;
      try {
        const [whole, fraction = '0'] = rawDiscount.split('.');
        const tenths = Number(whole) * 10 + Number(fraction);
        if (tenths > 100) return row;
        const unit = discountUnitPrice(minorAmount(amount(refPrice).toString()), tenths);
        return { ...row, pricingRule: 'UNIT_PRICE', dealPrice: this.#formatMinor(unit), discount: '' };
      } catch {
        return row;
      }
    };
    const autoHall: CurrentSalesReferenceItem | null = !draft.hall && nextCustomer.hallId && nextCustomer.hallName
      ? Object.freeze({ id: nextCustomer.hallId, name: nextCustomer.hallName, code: null, hallId: nextCustomer.hallId, hallName: nextCustomer.hallName, paymentMethodId: null, paymentMethodName: null })
      : null;
    if (autoHall) this.#touchedDefaults.add('hall');
    const customerChanged = (draft.customer?.id ?? null) !== nextCustomer.id;
    const hasProducts = draft.lines.length > 0
      || Object.values(this.#state.entries).flat().some(e => !!e.product)
      || !!this.#state.lineEdit;
    const hasStaleCustomerPricing = customerChanged && hasProducts && (
      (isNonRetailCustomer(nextCustomer) && !this.#isOperationalSalesperson())
      || draft.lines.some(row => row.product.lastDealPrice != null || (row.product.wholesalePrices?.length ?? 0) > 0)
      || Object.values(this.#state.entries).flat().some(e => !!e.product && (e.product.lastDealPrice != null || (e.product.wholesalePrices?.length ?? 0) > 0))
      || (!!this.#state.lineEdit && (this.#state.lineEdit.product.lastDealPrice != null || (this.#state.lineEdit.product.wholesalePrices?.length ?? 0) > 0))
    );
    const tierChanged = oldTier !== nextTier || (draft.customer === null && nextTier !== 'retail_price');
    if (!recalculatePrices && !tierChanged && !hasStaleCustomerPricing) {
      const settlements = pruneUntouchedAutoForNonRetail(draft.settlements);
      const nextLines = customerChanged
        ? draft.lines.map(row => row.product.lastDealPrice != null || row.product.lastDealDate != null ? { ...row, product: { ...row.product, lastDealPrice: null, lastDealDate: null } } : row)
        : draft.lines;
      this.#lastCustomerTier = nextTier;
      this.#revision++;
      const businessType = this.#savedSignedSale ? 'SALE' : salesBusinessType(salesBusinessMode(draft.businessType));
      const synced = this.#syncAutoSettlements({ ...draft, ...(autoHall ? { hall: autoHall } : {}), businessType, customer: nextCustomer, lines: nextLines, settlements }, this.#state.entries, this.#state.lineEdit);
      this.#publish({ draft: synced, dirty: true, errors: [], notice: null, totals: null, customerRefreshing: false });
      return true;
    }
    const customerId = entityId('customer', nextCustomer.id);
    const context = this.#catalogueContext();
    const collectTargetProducts = (): Map<string, CurrentFormProduct> => {
      const map = new Map<string, CurrentFormProduct>();
      for (const line of this.#state.draft.lines) {
        if (recalculatePrices || !line.sourceLine || hasStaleCustomerPricing) map.set(line.product.id, line.product);
      }
      for (const entry of Object.values(this.#state.entries).flat()) {
        if (entry.product) map.set(entry.product.id, entry.product);
      }
      if (this.#state.lineEdit && (recalculatePrices || hasStaleCustomerPricing || !this.#state.lineEdit.original.sourceLine || this.#state.lineEdit.sku?.id !== this.#state.lineEdit.original.sourceLine.skuId)) {
        map.set(this.#state.lineEdit.product.id, this.#state.lineEdit.product);
      }
      return map;
    };
    const refreshed = new Map<string, CurrentFormProduct>();
    this.#customerRefreshing = true;
    this.#publish({ customerRefreshing: true });
    try {
      for (let pass = 0; pass < 3; pass++) {
        const targets = collectTargetProducts();
        const missing = [...targets.entries()].filter(([pid]) => !refreshed.has(pid));
        if (missing.length === 0) break;
        for (const [pid, prod] of missing) {
          try {
            for (let page = 1; page <= 50; page++) {
              const res = await this.#reader.readProducts({ context, search: prod.code, page, pageSize: 20, customerId }, this.#scope.signal);
              if (refreshSeq !== this.#customerRefreshSeq || this.#state.disposed || !this.#scope.active || (this.#state.draft.hall?.id ?? null) !== expectedHallId) return false;
              const found = res.items.find(item => item.id === pid);
              if (found) { refreshed.set(pid, found); break; }
              if (res.items.length < 20 || BigInt(page * 20) >= res.exactTotal) break;
            }
          } catch { /* Handled below when any target product is missing from refreshed */ }
        }
        if (refreshSeq !== this.#customerRefreshSeq || this.#state.disposed || !this.#scope.active || (this.#state.draft.hall?.id ?? null) !== expectedHallId) return false;
      }
    } finally {
      if (refreshSeq === this.#customerRefreshSeq) {
        this.#customerRefreshing = false;
        if (!this.#state.disposed) this.#publish({ customerRefreshing: false });
      }
    }
    if (recalculatePrices || tierChanged) {
      const requiredTargets = new Set<string>();
      for (const line of this.#state.draft.lines) {
        if (recalculatePrices || !line.sourceLine) requiredTargets.add(line.product.id);
      }
      for (const entry of Object.values(this.#state.entries).flat()) {
        if (entry.product) requiredTargets.add(entry.product.id);
      }
      if (this.#state.lineEdit && (recalculatePrices || !this.#state.lineEdit.original.sourceLine || this.#state.lineEdit.sku?.id !== this.#state.lineEdit.original.sourceLine.skuId)) {
        requiredTargets.add(this.#state.lineEdit.product.id);
      }
      for (const pid of requiredTargets) {
        if (!refreshed.has(pid)) {
          this.#publish({ notice: '部分商品的新客户价格读取失败，已取消客户切换，原价格已保留，请重试。' });
          return false;
        }
      }
    }
    if (!recalculatePrices) {
      const attachPopoverMetadata = <T extends { readonly product: CurrentFormProduct }>(row: T): T => {
        const updated = refreshed.get(row.product.id);
        if (!updated) {
          return customerChanged && (row.product.lastDealPrice != null || row.product.lastDealDate != null)
            ? { ...row, product: { ...row.product, lastDealPrice: null, lastDealDate: null } }
            : row;
        }
        return {
          ...row,
          product: {
            ...row.product,
            ...(updated.minimumPrice !== undefined ? { minimumPrice: updated.minimumPrice } : {}),
            ...(updated.wholesalePrices !== undefined ? { wholesalePrices: updated.wholesalePrices } : {}),
            lastDealPrice: updated.lastDealPrice ?? null,
            lastDealDate: updated.lastDealDate ?? null,
          },
        };
      };
      const keepPriceWithNewRef = <T extends { readonly product: CurrentFormProduct; readonly dealPrice: string; readonly isGift: boolean | null; readonly pricingRule: SalesProposalLine['pricingRule']; readonly discount: string }>(row: T): T => {
        if (!tierChanged) return attachPopoverMetadata(row);
        const updated = refreshed.get(row.product.id);
        const frozen = freezeDiscountToUnitPrice(row);
        return updated ? { ...frozen, product: updated } : frozen;
      };
      const lineMap = new Map<string, SalesProposalLine>();
      const nextLines = this.#state.draft.lines.map(row => {
        const nextRow = row.sourceLine ? attachPopoverMetadata(row) : keepPriceWithNewRef(row);
        lineMap.set(row.key, nextRow);
        return nextRow;
      });
      const nextEntries = {
        IN: this.#state.entries.IN.map(e => { if (e.product) { this.#manualPriceEntryProducts.set(e.key, e.product.id); return keepPriceWithNewRef({ ...e, product: e.product }); } return e; }),
        OUT: this.#state.entries.OUT.map(e => { if (e.product) { this.#manualPriceEntryProducts.set(e.key, e.product.id); return keepPriceWithNewRef({ ...e, product: e.product }); } return e; }),
      };
      const currentEdit = this.#state.lineEdit;
      const keepEditBase = currentEdit && (!currentEdit.original.sourceLine || currentEdit.sku?.id !== currentEdit.original.sourceLine.skuId) ? keepPriceWithNewRef(currentEdit) : currentEdit;
      const keepMappedOriginal = keepEditBase ? lineMap.get(keepEditBase.key) : undefined;
      const nextLineEdit = keepEditBase && keepMappedOriginal
        ? { ...keepEditBase, key: keepMappedOriginal.key, original: keepMappedOriginal }
        : keepEditBase;
      this.closePicker();
      this.#lastCustomerTier = nextTier;
      this.#revision++;
      const businessType = this.#savedSignedSale ? 'SALE' : salesBusinessType(salesBusinessMode(this.#state.draft.businessType));
      const latestSettlements = pruneUntouchedAutoForNonRetail(this.#state.draft.settlements);
      const synced = this.#syncAutoSettlements({ ...this.#state.draft, ...(autoHall && !this.#state.draft.hall ? { hall: autoHall } : {}), businessType, customer: nextCustomer, lines: nextLines, settlements: latestSettlements }, nextEntries, nextLineEdit);
      this.#publish({ draft: synced, entries: nextEntries, lineEdit: nextLineEdit, dirty: true, errors: [], notice: null, totals: null });
      return true;
    }
    const isSp = this.#isOperationalSalesperson();
    const recalcDealPriceForProduct = (updated: CurrentFormProduct): string =>
      defaultDealPriceForProduct(updated, nextCustomer, isSp)
      || (!isNonRetailCustomer(nextCustomer) ? (updated.retailPrice ?? '') : '');
    const updateProductPrice = <T extends { readonly product: CurrentFormProduct; readonly dealPrice: string; readonly isGift: boolean | null; readonly pricingRule: SalesProposalLine['pricingRule']; readonly discount: string }>(row: T): T => {
      const updated = refreshed.get(row.product.id);
      if (!updated) return row;
      if (row.isGift === true) return { ...row, product: updated };
      const autoDeal = recalcDealPriceForProduct(updated);
      return { ...row, product: updated, dealPrice: autoDeal, pricingRule: 'UNIT_PRICE', discount: '' };
    };
    const lineMap = new Map<string, SalesProposalLine>();
    const nextLines = this.#state.draft.lines.map(row => {
      const updated = refreshed.get(row.product.id);
      if (!updated) { lineMap.set(row.key, row); return row; }
      const retainHistoricalIdentity = this.#savedSignedSale && !!row.sourceLine;
      const { sourceLine: _oldSource, ...rest } = row;
      const base = retainHistoricalIdentity ? row : { ...rest, key: `local-line-${++this.#nextLine}` };
      const nextProduct: CurrentFormProduct = retainHistoricalIdentity
        ? {
            ...row.product,
            ...(updated.minimumPrice !== undefined ? { minimumPrice: updated.minimumPrice } : {}),
            wholesalePrices: updated.wholesalePrices ?? [],
            lastDealPrice: updated.lastDealPrice ?? null,
            lastDealDate: updated.lastDealDate ?? null,
          }
        : updated;
      const nextRow = row.isGift === true
        ? { ...base, product: nextProduct }
        : { ...base, product: nextProduct, dealPrice: recalcDealPriceForProduct(updated), pricingRule: 'UNIT_PRICE' as const, discount: '' };
      lineMap.set(row.key, nextRow);
      return nextRow;
    });
    const nextEntries = {
      IN: this.#state.entries.IN.map(e => e.product ? updateProductPrice({ ...e, product: e.product }) : e),
      OUT: this.#state.entries.OUT.map(e => e.product ? updateProductPrice({ ...e, product: e.product }) : e),
    };
    const currentEdit = this.#state.lineEdit;
    const retainEditHistorical = !!currentEdit && this.#savedSignedSale && !!currentEdit.original.sourceLine && currentEdit.sku?.id === currentEdit.original.sourceLine.skuId;
    const recalcEditUpdated = currentEdit ? updateProductPrice(currentEdit) : null;
    const recalcEditBase = recalcEditUpdated && retainEditHistorical
      ? {
          ...recalcEditUpdated,
          product: {
            ...currentEdit!.original.product,
            ...(recalcEditUpdated.product.minimumPrice !== undefined ? { minimumPrice: recalcEditUpdated.product.minimumPrice } : {}),
            wholesalePrices: recalcEditUpdated.product.wholesalePrices ?? [],
            lastDealPrice: recalcEditUpdated.product.lastDealPrice ?? null,
            lastDealDate: recalcEditUpdated.product.lastDealDate ?? null,
          },
        }
      : recalcEditUpdated;
    const recalcMappedOriginal = recalcEditBase ? lineMap.get(recalcEditBase.key) : undefined;
    const nextLineEdit = recalcEditBase && recalcMappedOriginal
      ? { ...recalcEditBase, key: recalcMappedOriginal.key, original: recalcMappedOriginal }
      : recalcEditBase;
    this.closePicker();
    this.#lastCustomerTier = nextTier;
    this.#revision++;
    const businessType = this.#savedSignedSale ? 'SALE' : salesBusinessType(salesBusinessMode(this.#state.draft.businessType));
    const latestSettlements = pruneUntouchedAutoForNonRetail(this.#state.draft.settlements);
    const synced = this.#syncAutoSettlements({ ...this.#state.draft, businessType, customer: nextCustomer, lines: nextLines, settlements: latestSettlements }, nextEntries, nextLineEdit);
    this.#publish({ draft: synced, entries: nextEntries, lineEdit: nextLineEdit, dirty: true, errors: [], notice: null, totals: null });
    return true;
  }
  async select(id: string, initialQuantity: '1' | '-1' = '1'): Promise<boolean> {
    const p = this.#state.picker; if (this.#state.disposed || !p || (p.phase !== 'ready' && !p.appendingCandidates)) return false;
    const item = p.result?.items.find(row => row.id === id); if (!item) return false;
    if (p.kind === 'product' && (this.#entryTarget || this.#state.lineEdit)) {
      const product = item as CurrentFormProduct, target = this.#entryTarget;
      const autoDealPrice = defaultDealPriceForProduct(product, this.#state.draft.customer, this.#isOperationalSalesperson());
      if (this.#state.lineEdit) {
        const sameProduct = product.id === this.#state.lineEdit.product.id;
        this.#publish({ lineEdit: { ...this.#state.lineEdit, product, sku: null, color: null, fit: null, size: null, sizeGroup: null, skuPage: 1, ...(sameProduct ? {} : { dealPrice: this.#state.lineEdit.isGift ? '0.00' : autoDealPrice, pricingRule: 'UNIT_PRICE' as const, discount: '', zeroConfirmed: false }) } });
      }
      else if (target) {
        const entry = this.#entry(target.direction, target.key); if (!entry) return false;
        if (this.#state.draft.lines.length + Object.values(this.#state.entries).flat().filter(row => row.product || row.query.trim()).length > 200) { this.#publish({ notice: '已达 200 行上限。请修改现有行。' }); return false; }
        const hasManualEntry = this.#manualPriceEntryProducts.has(entry.key);
        const manualProductId = this.#manualPriceEntryProducts.get(entry.key);
        const keepManualPrice = hasManualEntry && (manualProductId === null || manualProductId === product.id);
        if (keepManualPrice) this.#manualPriceEntryProducts.set(entry.key, product.id);
        else this.#manualPriceEntryProducts.delete(entry.key);
        this.#replaceEntry(target.direction, { ...entry, product, query: product.code, sku: null, color: null, fit: null, defaultFit: null, size: null, sizeGroup: null, skuPage: 1, ...(keepManualPrice ? {} : { dealPrice: entry.isGift ? '0.00' : autoDealPrice, pricingRule: 'UNIT_PRICE' as const, discount: '', zeroConfirmed: false }) });
      }
      this.closePicker();
      return true;
    }
    if (p.kind === 'paymentMethod' && this.#inlineSettlement) {
      const target = this.#settlementTarget, draft = this.#state.draft;
      if (target === null && draft.settlements.length >= 3) return false;
      const row = draft.settlements.find(row => row.key === target);
      if (target !== null && !row) return false;
      if (row && row.key === this.#defaultAutoSettlementKey) this.#defaultAutoSettlementKey = null;
      this.closePicker();
      return this.#edit({ ...draft, settlements: row ? draft.settlements.map(value => value === row ? { ...value, method: item as CurrentSalesReferenceItem, account: null } : value)
        : [...draft.settlements, { key: `local-settlement-${++this.#nextSettlement}`, method: item as CurrentSalesReferenceItem, account: null, direction: 'RECEIVE', amount: '' }] });
    }
    if (p.kind === 'product') {
      if (this.#state.lineEdit) this.#publish({ lineEdit: { ...this.#state.lineEdit, product: item as CurrentFormProduct, sku: null } });
      await this.#read('sku', '', 1, item as CurrentFormProduct, null); return true;
    }
    if (p.kind === 'paymentMethod') { await this.#read('paymentAccount', '', 1, null, item as CurrentSalesReferenceItem); return true; }
    const draft = this.#state.draft;
    if (p.kind === 'sku') {
      if (this.#state.lineEdit) {
        if ((item as CurrentFormSku).productId !== p.product?.id) return false;
        this.#publish({ lineEdit: { ...this.#state.lineEdit, product: p.product!, sku: item as CurrentFormSku, color: { id: (item as CurrentFormSku).colorId, name: (item as CurrentFormSku).colorName }, fit: { id: (item as CurrentFormSku).fitId, name: (item as CurrentFormSku).fitName }, size: { id: (item as CurrentFormSku).sizeId, name: (item as CurrentFormSku).sizeName }, sizeGroup: null } });
        this.closePicker(); return true;
      }
      if (initialQuantity !== '1' && initialQuantity !== '-1') return false;
      if (draft.lines.length >= 200) { this.#publish({ notice: '已达 200 行上限。请修改现有行。' }); return false; }
      return this.#edit({ ...draft, lines: [...draft.lines, { key: `local-line-${++this.#nextLine}`, sku: item as CurrentFormSku, product: p.product!, quantity: draft.businessType === 'RETURN' ? returnQuantity(initialQuantity) : initialQuantity, dealPrice: '', pricingRule: 'UNIT_PRICE', discount: '', isGift: false, zeroConfirmed: false }] });
    }
    if (p.kind === 'paymentAccount') {
      const target = this.#settlementTarget;
      if (target !== null) {
        if (!draft.settlements.some(row => row.key === target)) { this.closePicker(); return false; }
        if (target === this.#defaultAutoSettlementKey) this.#defaultAutoSettlementKey = null;
        this.closePicker();
        return this.#edit({ ...draft, settlements: draft.settlements.map(row => row.key === target ? { ...row, method: p.method!, account: item as CurrentSalesReferenceItem } : row) });
      }
      if (draft.settlements.length >= 3) { this.#publish({ notice: '收退明细已达原生单据 3 行上限。' }); return false; }
      this.closePicker(); return this.#edit({ ...draft, settlements: [...draft.settlements, { key: `local-settlement-${++this.#nextSettlement}`, method: p.method!, account: item as CurrentSalesReferenceItem, direction: 'RECEIVE', amount: '' }] });
    }
    if (p.kind === 'customer') {
      return this.applyCustomerSelection(id, false);
    }
    if (p.kind === 'salesperson') this.#salespersonDefaultClosed = true;
    if (p.kind === 'hall') {
      this.#touchedDefaults.add('hall');
      const nextHall = item as CurrentSalesReferenceItem;
      const keepWarehouse = draft.warehouse && (draft.warehouse.hallId === nextHall.id || (this.#savedWarehouse?.hallId === nextHall.id && this.#savedWarehouse.warehouseId === draft.warehouse.id));
      if (!keepWarehouse) { this.#touchedDefaults.add('warehouse'); this.#savedWarehouse = null; }
      this.closePicker();
      return this.#edit({ ...draft, hall: nextHall, warehouse: keepWarehouse ? draft.warehouse : null });
    }
    if (p.kind === 'warehouse') {
      this.#touchedDefaults.add('warehouse');
      const nextWarehouse = item as CurrentSalesReferenceItem;
      const autoHall: CurrentSalesReferenceItem | null = !draft.hall && nextWarehouse.hallId && nextWarehouse.hallName
        ? Object.freeze({ id: nextWarehouse.hallId, name: nextWarehouse.hallName, code: null, hallId: nextWarehouse.hallId, hallName: nextWarehouse.hallName, paymentMethodId: null, paymentMethodName: null })
        : null;
      if (autoHall) this.#touchedDefaults.add('hall');
      this.closePicker();
      return this.#edit({ ...draft, ...(autoHall ? { hall: autoHall } : {}), warehouse: nextWarehouse });
    }
    this.closePicker(); return this.#edit({ ...draft, [p.kind]: item as CurrentSalesReferenceItem });
  }
  get hasSpecificationInputs(): boolean {
    return this.#state.draft.lines.some(row => row.sku === null) || !!this.#state.lineEdit && !this.#state.lineEdit.sku || Object.values(this.#state.entries).flat().some(entry => (entry.product || entry.query.trim()) && !entry.sku);
  }
  /** Visible money/quantity intent includes pending coordinates without making a SKU. */
  get pricingLines(): readonly SalesProposalPricingLine[] | null {
    const { draft, lineEdit, entries } = this.#state;
    if (lineEdit && !draft.lines.includes(lineEdit.original)) return null;
    const lines: SalesProposalPricingLine[] = draft.lines.map(row => lineEdit?.key === row.key ? { ...lineEdit, product: effectiveLineEditProduct(lineEdit) } : row);
    for (const entry of Object.values(entries).flat().filter(entry => entry.product || entry.query.trim()).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
      if (!entry.product) return null;
      lines.push({ ...entry, product: entry.product });
    }
    return lines;
  }
  #settlementErrors(allowRetainedMethod: ReadonlySet<string> = new Set()): string[] {
    const settlements = this.#state.draft.settlements;
    const isSalesperson = this.#isOperationalSalesperson();
    const netDue = this.#computeNetDue(this.#state.draft, this.#state.entries, this.#state.lineEdit);
    const requiresPayment = isSalesperson && !this.#state.draft.settlementFactsMissing && (netDue === null || netDue !== 0n);
    if (requiresPayment && (settlements.length === 0 || settlements.every(row => row.amount.trim() === ''))) {
      return ['请填写收款金额，营业员不允许挂账填 0。'];
    }
    if (!isSalesperson && !this.#state.draft.settlementFactsMissing && isNonRetailCustomer(this.#state.draft.customer) && (settlements.length === 0 || settlements.every(row => row.amount.trim() === ''))) {
      return ['请填写收款金额；若本单挂账请填 0。'];
    }
    return settlements.flatMap((row, index) => {
      if (isExplicitZeroSettlementRow(row)) {
        if (requiresPayment) return [`第 ${index + 1} 笔收款：营业员不允许挂账填 0，请填写实际收退款金额。`];
        return [];
      }
      const direction = row.direction === 'REFUND' ? '退款' : row.direction === 'RECEIVE' ? '收款' : '收退款';
      const label = `第 ${index + 1} 笔${direction}`;
      const missingMethod = !row.method && !allowRetainedMethod.has(row.key);
      if (missingMethod || !row.account) return [`${label}：请选择${missingMethod && !row.account ? '支付方式和资金账户' : missingMethod ? '支付方式' : '资金账户'}。`];
      if (row.account.paymentMethodId !== (row.method?.id ?? null)) return [`${label}：资金账户和支付方式不匹配，请重新选。`];
      try { amount(row.amount); } catch { return [`${label}：请填写有效金额，最多两位小数。`]; }
      if (row.direction !== 'REFUND' && row.direction !== 'RECEIVE') return [`${label}：请核对收退款方向。`];
      return [];
    });
  }
  /** Capture the approved original SAVE body, retaining actual saved pointers only. */
  saveProposal(salesId: string | null, originalLines: ReadonlySet<string> = new Set(), originalSettlements: ReadonlySet<string> = new Set()): NativeSalesSaveProposal | null {
    const { draft, lineEdit, entries } = this.#state;
    if (this.#state.disposed || !this.#scope.active || !this.#scanReadyToSave()) return null;
    if (this.#customerRefreshing) { this.#publish({ notice: '正在更新新客户价格，请稍候片刻后再保存。' }); return null; }
    try {
      const headers = [!draft.hall && '营业厅', !draft.salesperson && !this.#seeded && '在职营业员', !draft.customer && '客户', !draft.warehouse && '出库仓'].filter(Boolean);
      const saveErrors = headers.length ? [`请选择${headers.join('、')}。`] : this.#settlementErrors(originalSettlements);
      if (saveErrors.length) { this.#publish({ errors: saveErrors, notice: '还没保存，已保留你填的内容。' }); return null; }
      if (!draft.hall || !draft.customer || !draft.warehouse) return null;
      if (draft.warehouse.hallId !== draft.hall.id && !(this.#savedWarehouse?.hallId === draft.hall.id && this.#savedWarehouse.warehouseId === draft.warehouse.id)) { this.#publish({ errors: ['出库仓不属于所选营业厅，请重新选。'], notice: '还没保存，已保留你填的内容。' }); return null; }
      if (this.#savedSignedSale && amount(draft.orderDiscount) !== amount(this.#savedDiscount!)) throw Error();
      const pricing = this.pricingLines; if (!pricing) throw Error();
      const yuan = (raw: string) => { const value = amount(raw); return `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`; };
      const tenths = (raw: string) => { if (!/^\d{1,2}(?:\.\d)?$/.test(raw.trim())) throw Error(); const [whole, fraction = '0'] = raw.trim().split('.'), value = Number(whole) * 10 + Number(fraction); if (value > 100) throw Error(); return value; };
      const selection = (row: { readonly product: CurrentFormProduct; readonly sku: CurrentFormSku | null; readonly color: SalesSpecChoice | null; readonly fit: SalesSpecChoice | null; readonly size: SalesSpecChoice | null; readonly sizeGroup: SalesSpecChoice | null }) => {
        const identity = this.#localLineIdentity(row); if (!identity) throw Error();
        return identity.sku ? { skuId: identity.sku.id } : { spec: { productId: row.product.id, colorId: identity.specification.color.id, fitId: identity.specification.fit.id, sizeId: identity.specification.size.id } };
      };
      const price = (row: SalesProposalPricingLine) => {
        const old = salesUnchangedSourceLine(row);
        if (old) return { quantity: old.quantity, dealPrice: yuan(row.dealPrice), pricingRule: old.pricingRule, discountTenths: old.discountTenths, isGift: old.isGift, zeroConfirmed: old.zeroConfirmed };
        if (row.pricingRule === null || row.isGift === null || row.zeroConfirmed === null) {
          // Explicit price is a draft fact, not an inferred pricing/gift intent.
          // The server requires the missing facts before approving changed rows.
          const value = amount(row.dealPrice);
          return { quantity: row.quantity, dealPrice: `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`, pricingRule: row.pricingRule,
            discountTenths: row.pricingRule === 'DISCOUNT' ? tenths(row.discount) : null, isGift: row.isGift, zeroConfirmed: row.zeroConfirmed };
        }
        const refPrice = productReferencePrice(row.product);
        const value = row.isGift ? 0n : row.pricingRule === 'UNIT_PRICE' ? amount(row.dealPrice) : refPrice === null ? null : discountUnitPrice(minorAmount(amount(refPrice).toString()), tenths(row.discount));
        if (value === null || value === 0n && !row.isGift && !row.zeroConfirmed) throw Error();
        return { quantity: row.quantity, dealPrice: row.isGift ? row.pricingRule === 'DISCOUNT' ? null : '0.00' : `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`, pricingRule: row.pricingRule,
          discountTenths: row.pricingRule === 'DISCOUNT' ? tenths(row.discount) : null, isGift: row.isGift, zeroConfirmed: row.zeroConfirmed };
      };
      const lines: NativeSalesSaveProposal['lines'][number][] = draft.lines.map(row => {
        const edited = lineEdit?.key === row.key ? lineEdit : null;
        if (edited && edited.original !== row) throw Error();
        const editedForPrice = edited && row.sourceLine && edited.sku?.id === row.sourceLine.skuId ? { ...edited, product: row.product } : edited;
        return { existingLineId: originalLines.has(row.key) ? row.key : null, ...(edited ? selection(edited) : row.sku ? { skuId: row.sku.id } : selection({ product: row.product, sku: null, ...row.specification })), ...price(editedForPrice ?? row) };
      });
      for (const direction of ['IN', 'OUT'] as const) for (const entry of entries[direction]) if (entry.product || entry.query.trim()) {
        if (!entry.product || entry.query !== entry.product.code || draft.businessType !== 'SALE' && entry.quantity.startsWith('-') !== (direction === 'IN')) throw Error();
        lines.push({ existingLineId: null, ...selection({ ...entry, product: entry.product }), ...price({ ...entry, product: entry.product }) });
      }
      const businessType = salesBusinessType(salesBusinessMode(draft.businessType));
      if (businessType === 'RETURN' && lines.some(row => !row.quantity.startsWith('-'))) throw Error();
      if (businessType === 'SALE' && !this.#savedSignedSale && lines.some(row => row.quantity.startsWith('-')) && amount(draft.orderDiscount) !== 0n) { this.#publish({ errors: [mixedSalesDiscountNotice], notice: '保存资料未通过校验，原输入已保留，未发送保存。' }); return null; }
      if (!salesProposalMoney({ ...draft, businessType, lines: pricing })) throw Error();
      const proposal = parseNativeSalesSaveProposal({ ...(draft.responsible ? { responsibleStaffId: draft.responsible.id } : draft.responsible === null ? { responsibleStaffId: null } : {}), salesId, businessType, businessDate: draft.businessDate, note: draft.note === '' ? null : draft.note,
        hallId: draft.hall.id, customerId: draft.customer.id, salespersonId: draft.salesperson?.id ?? null, warehouseId: draft.warehouse.id, orderDiscount: yuan(draft.orderDiscount), lines,
        settlements: draft.settlements.filter(row => (originalSettlements.has(row.key) && !!row.account) || !isExplicitZeroSettlementRow(row)).map(row => { if (!row.account || (!row.method && !originalSettlements.has(row.key)) || row.account.paymentMethodId !== (row.method?.id ?? null)) throw Error(); return { existingSettlementId: originalSettlements.has(row.key) ? row.key : null,
          paymentAccountId: row.account.id, paymentMethodId: row.method?.id ?? null, direction: row.direction, amount: yuan(row.amount) }; }) });
      this.#publish({ errors: [], notice: null }); return freeze(proposal);
    } catch { this.#publish({ errors: ['请完成当前商品组内的规格、数量、价格及收退款资料；普通零价须确认。'], notice: '保存资料未通过校验，原输入已保留，未发送保存。' }); return null; }
  }
  validate(): SalesProposal | null {
    if (this.#state.disposed || !this.#scanReadyToSave()) return null;
    if (this.#customerRefreshing) { this.#publish({ notice: '正在更新新客户价格，请稍候片刻后再保存。' }); return null; }
    if (!this.flushEntries()) return null;
    if (this.#state.lineEdit) { this.#publish({ errors: ['请先确认或取消当前行的改选。'] }); return null; }
    const draft = this.#state.draft, errors: string[] = [], gross: bigint[] = [];
    try { businessDate(draft.businessDate); } catch { errors.push('请输入有效单据日期。'); }
    const missingHeaders = [!draft.hall && '营业厅', !draft.customer && '客户', !draft.warehouse && '出库仓'].filter(Boolean);
    if (missingHeaders.length) errors.push(`请选择${missingHeaders.join('、')}。`);
    if (!draft.salesperson) errors.push('请选择在职营业员。');
    if (draft.warehouse && draft.warehouse.hallId !== draft.hall?.id && !(this.#savedWarehouse?.hallId === draft.hall?.id && this.#savedWarehouse?.warehouseId === draft.warehouse.id)) errors.push('仓库必须属于所选营业厅。');
    if (draft.note.length > 10000) errors.push('备注不能超过 10000 字符。');
    if (!draft.lines.length) errors.push('请至少添加一个实际规格。');
    for (const row of draft.lines) {
      try {
        if (!/^-?[1-9]\d{0,18}$/.test(row.quantity)) throw Error(); const q = quantity(row.quantity); let price: bigint;
        if (row.isGift) price = 0n;
        else if (row.pricingRule === 'UNIT_PRICE') price = amount(row.dealPrice);
        else {
          const refPrice = productReferencePrice(row.product);
          if (row.pricingRule !== 'DISCOUNT' || refPrice === null || !/^\d{1,2}(?:\.\d)?$/.test(row.discount.trim())) throw Error();
          const [whole, fraction = '0'] = row.discount.trim().split('.');
          price = discountUnitPrice(minorAmount(amount(refPrice).toString()), Number(whole) * 10 + Number(fraction));
        }
        if (price === 0n && !row.isGift && !row.zeroConfirmed) throw Error(); gross.push(q * price);
      } catch { errors.push(`${row.sku?.skuCode ?? row.product.code}：请核对非零带符号整数数量、非负两位单价或有明确参考价的 0～10 折；普通零价须确认。`); }
    }
    const hasNegativeLine = draft.lines.some(row => row.quantity.startsWith('-'));
    if (draft.businessType === 'RETURN' && draft.lines.some(row => !row.quantity.startsWith('-'))) errors.push('退货明细数量必须为负整数。');
    let discount = 0n, settled = 0n;
    try { discount = amount(draft.orderDiscount); if (this.#savedSignedSale) { if (discount !== amount(this.#savedDiscount!)) throw Error(); } else if (hasNegativeLine || draft.businessType !== 'SALE') { if (discount !== 0n) throw Error(); } else if (gross.length === draft.lines.length) allocateSalesDiscount(gross.map(value => minorAmount(value.toString())), minorAmount(discount.toString())); }
    catch { errors.push(hasNegativeLine && !this.#savedSignedSale ? mixedSalesDiscountNotice : draft.businessType === 'SALE' ? '整单优惠须为非负两位金额，且不超过商品金额。' : '独立退货／换货整单优惠必须为零。'); }
    const settlementErrors = this.#settlementErrors();
    errors.push(...settlementErrors);
    if (!settlementErrors.length) for (const row of draft.settlements) {
      if (isExplicitZeroSettlementRow(row)) continue;
      settled += (row.direction === 'RECEIVE' ? 1n : -1n) * amount(row.amount);
    }
    const total = gross.reduce((sum, value) => sum + value, 0n), net = total - discount;
    this.#publish({ errors, totals: errors.length ? null : { grossMinor: total.toString(), netDueMinor: net.toString(), settledMinor: settled.toString(), balanced: net === settled },
      notice: errors.length ? '请先修正标红提示后再保存。' : null });
    return errors.length ? null : draft;
  }
  reset(discardConfirmed = false): boolean {
    if (this.#state.disposed || this.#state.dirty && !discardConfirmed) return false;
    this.#salespersonDefaultClosed = false;
    this.#touchedDefaults.clear();
    this.#manualSettlementKeys.clear(); this.#savedSettlementKeys.clear(); this.#manualPriceEntryProducts.clear(); this.#defaultAutoSettlementKey = null; this.#customerRefreshSeq++; this.#customerRefreshing = false; this.#lastCustomerTier = null;
    this.#savedLines.clear(); this.#specSkus.clear(); this.#dictionaryGroups.clear(); this.#cancelRead(); this.#settlementTarget = null; this.#entryTarget = null; this.#inlineSettlement = false; this.#revision++; this.#publish({ draft: empty(), dirty: false, sizeGroups: { phase: 'unavailable', groups: [] }, picker: null, lineEdit: null, entries: emptyEntries(), errors: [], notice: null, totals: null }); return true;
  }
  cancel(discardConfirmed = false): boolean { if (!this.reset(discardConfirmed)) return false; this.dispose(); return true; }
  readonly dispose = (): void => { if (this.#state.disposed) return; this.#manualSettlementKeys.clear(); this.#savedSettlementKeys.clear(); this.#manualPriceEntryProducts.clear(); this.#defaultAutoSettlementKey = null; this.#customerRefreshSeq++; this.#customerRefreshing = false; this.#lastCustomerTier = null; this.#savedLines.clear(); this.#specSkus.clear(); this.#dictionaryGroups.clear();  this.#savedWarehouse = null; this.#cancelRead(); this.#settlementTarget = null; this.#entryTarget = null; this.#inlineSettlement = false; this.#scope.signal.removeEventListener('abort', this.dispose); this.#publish({ draft: empty(), dirty: false, disposed: true, sizeGroups: { phase: 'unavailable', groups: [] }, picker: null, lineEdit: null, entries: emptyEntries(), errors: [], notice: null, totals: null }); this.#listeners.clear(); };
}
