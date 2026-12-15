import type { DictionarySizeGroup } from '../../../../packages/application/src/dictionary-read-ports.ts';
import type { SalesDraftDto } from '../sales/commands/contracts.ts';
import type { CurrentFormPage, CurrentFormProduct, CurrentFormSku, CurrentSalesReferenceItem, CurrentSalesReferenceQuery } from '../../../../packages/application/src/current-form-ports.ts';
import { minorAmount, quantity } from '../../../../packages/domain/src/values.ts';
import { allocateSalesDiscount, discountUnitPrice } from '../../../../packages/domain/src/sales-money.ts';

export type SalesProposalPicker = CurrentSalesReferenceQuery['kind'] | 'product' | 'sku';

interface SalesProposalLineFields {
  readonly key: string;
  readonly product: CurrentFormProduct;
  readonly quantity: string;
  readonly dealPrice: string;
  readonly sourceLine?: SalesDraftDto['lines'][number];
  readonly sourceSnapshot?: SalesDraftDto['lines'][number]['snapshot'];
  readonly pricingRule: 'UNIT_PRICE' | 'DISCOUNT' | null;
  readonly discount: string;
  readonly isGift: boolean | null;
  readonly zeroConfirmed: boolean | null;
}

export interface SalesSpecChoice {
  readonly id: string;
  readonly name: string;
}

export interface SalesProposalSpecification {
  readonly color: SalesSpecChoice;
  readonly fit: SalesSpecChoice;
  readonly size: SalesSpecChoice;
  readonly sizeGroup: SalesSpecChoice;
}

export type SalesProposalLine = SalesProposalLineFields & (
  | { readonly sku: CurrentFormSku; readonly specification?: never }
  | { readonly sku: null; readonly specification: SalesProposalSpecification }
);

export type SalesProposalPricingLine = Omit<SalesProposalLine, 'sku' | 'specification' | 'sourceSnapshot'>;

export function salesProposalLineSelection(line: SalesProposalLine) {
  return line.sku
    ? {
        color: { id: line.sku.colorId, name: line.sku.colorName },
        fit: { id: line.sku.fitId, name: line.sku.fitName },
        size: { id: line.sku.sizeId, name: line.sku.sizeName },
        sizeGroup: null,
      }
    : line.specification;
}

export interface SalesProposalEntry {
  readonly key: string;
  readonly order: number | null;
  readonly pricingRule: SalesProposalLine['pricingRule'];
  readonly discount: string;
  readonly isGift: boolean;
  readonly zeroConfirmed: boolean;
  readonly product: CurrentFormProduct | null;
  readonly sku: CurrentFormSku | null;
  readonly color: SalesSpecChoice | null;
  readonly fit: SalesSpecChoice | null;
  readonly size: SalesSpecChoice | null;
  readonly sizeGroup: SalesSpecChoice | null;
  readonly skuPage: number;
  readonly defaultFit?: SalesSpecChoice | null;
  readonly query: string;
  readonly quantity: string;
  readonly dealPrice: string;
}

export interface SalesProposal {
  readonly responsible?: { readonly id: string; readonly name: string } | null;
  readonly settlementFactsMissing?: boolean;
  readonly isCutoffHistory?: boolean;
  readonly historicalSaleOrigin?: { readonly kind: 'SIGNED_SALE'; readonly originalOrderDiscount: string };
  readonly businessType: 'SALE' | 'RETURN' | 'EXCHANGE';
  readonly businessDate: string;
  readonly note: string;
  readonly orderDiscount: string;
  readonly hall: CurrentSalesReferenceItem | null;
  readonly customer: CurrentSalesReferenceItem | null;
  readonly salesperson: CurrentSalesReferenceItem | null;
  readonly warehouse: CurrentSalesReferenceItem | null;
  readonly lines: readonly SalesProposalLine[];
  readonly settlements: readonly {
    readonly key: string;
    readonly method: CurrentSalesReferenceItem | null;
    readonly account: CurrentSalesReferenceItem | null;
    readonly direction: 'RECEIVE' | 'REFUND';
    readonly amount: string;
  }[];
}

type Candidate = CurrentSalesReferenceItem | CurrentFormProduct | CurrentFormSku;

export interface SalesProposalSnapshot {
  readonly draft: SalesProposal;
  readonly dirty: boolean;
  readonly disposed: boolean;
  readonly errors: readonly string[];
  readonly notice: string | null;
  readonly totals: { readonly grossMinor: string; readonly netDueMinor: string; readonly settledMinor: string; readonly balanced: boolean } | null;
  readonly entries: Readonly<Record<'IN' | 'OUT', readonly SalesProposalEntry[]>>;
  readonly lineEdit: Pick<SalesProposalLine, 'quantity' | 'dealPrice' | 'pricingRule' | 'discount' | 'isGift' | 'zeroConfirmed'> & {
    readonly key: string;
    readonly original: SalesProposalLine;
    readonly product: CurrentFormProduct;
    readonly sku: CurrentFormSku | null;
    readonly color: SalesSpecChoice | null;
    readonly fit: SalesSpecChoice | null;
    readonly size: SalesSpecChoice | null;
    readonly sizeGroup: SalesSpecChoice | null;
    readonly skuPage: number;
  } | null;
  readonly sizeGroups: { readonly phase: 'unavailable' | 'ready'; readonly groups: readonly DictionarySizeGroup[] };
  readonly customerRefreshing?: boolean;
  readonly picker: {
    readonly kind: SalesProposalPicker;
    readonly search: string;
    readonly page: number;
    readonly product: CurrentFormProduct | null;
    readonly method: CurrentSalesReferenceItem | null;
    readonly phase: 'loading' | 'ready' | 'error';
    readonly result: CurrentFormPage<Candidate> | null;
    readonly specSkus?: readonly CurrentFormSku[];
    readonly appendingCandidates?: true;
  } | null;
}

function amount(raw: string): bigint {
  const value = raw.trim();
  if (value.length > 102 || !/^\d+(?:\.\d{1,2})?$/.test(value)) throw Error();
  const [whole, fraction = ''] = value.split('.');
  const result = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (result.toString().length > 100) throw Error();
  return result;
}

function signedAmount(raw: string | null | undefined): bigint {
  if (!raw) return 0n;
  const trimmed = raw.trim();
  const neg = trimmed.startsWith('-');
  const abs = amount(neg ? trimmed.slice(1) : trimmed);
  return neg ? -abs : abs;
}

export function productReferencePrice(product: Pick<CurrentFormProduct, 'retailPrice' | 'customerPrice'>): string | null {
  return product.retailPrice !== null ? product.retailPrice : (product.customerPrice ?? null);
}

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
  money: ReturnType<typeof salesProposalMoney>,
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

export function salesProposalMoneyInputDisplay(raw: string): string {
  try {
    const value = amount(raw);
    return `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`;
  } catch {
    return raw;
  }
}

export function salesUnchangedSourceLine(row: SalesProposalPricingLine): SalesDraftDto['lines'][number] | null {
  const old = row.sourceLine;
  if (
    !old
    || row.quantity !== old.quantity
    || row.dealPrice !== `${BigInt(old.dealPrice) / 100n}.${(BigInt(old.dealPrice) % 100n).toString().padStart(2, '0')}`
    || row.pricingRule !== old.pricingRule
    || row.isGift !== old.isGift
    || row.zeroConfirmed !== old.zeroConfirmed
    || row.discount !== (old.discountTenths === null ? '' : `${Math.trunc(old.discountTenths / 10)}.${old.discountTenths % 10}`)
  ) {
    return null;
  }
  if ('sku' in row && (!row.sku || (row.sku as CurrentFormSku).id !== old.skuId)) return null;
  return old;
}

export function salesProposalHasMixedQuantities(lines: readonly { readonly quantity: string }[]): boolean {
  let incoming = false;
  let outgoing = false;
  for (const row of lines) {
    try {
      const value = quantity(row.quantity);
      incoming ||= value < 0n;
      outgoing ||= value > 0n;
    } catch {
      /* Invalid input remains invalid at SAVE. */
    }
  }
  return incoming && outgoing;
}

export const mixedSalesDiscountNotice = '含负数数量的单据不能填整单优惠，请清零后重试。';

export function salesProposalMoney(
  draft: Omit<SalesProposal, 'lines'> & { readonly lines: readonly SalesProposalPricingLine[] },
): {
  readonly grossMinor: string;
  readonly netDueMinor: string;
  readonly orderDiscountMinor: string;
  readonly settledMinor: string | null;
  readonly differenceMinor: string | null;
  readonly balanced: boolean;
} | null {
  try {
    const amounts = draft.lines.map(row => {
      if (!/^-?[1-9]\d{0,18}$/.test(row.quantity)) throw Error();
      const original = salesUnchangedSourceLine(row);
      if (original) return BigInt(original.lineAmount);
      let price = 0n;
      if (!row.isGift) {
        if (row.pricingRule === 'UNIT_PRICE' || row.pricingRule === null) {
          price = amount(row.dealPrice);
        } else {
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
    if (draft.businessType === 'SALE' && !draft.historicalSaleOrigin && !hasNegativeLine) {
      allocateSalesDiscount(amounts.map(value => minorAmount(value.toString())), minorAmount(discount.toString()));
    } else if (discount !== 0n && draft.businessType !== 'SALE') {
      throw Error();
    }
    const gross = amounts.reduce((sum, value) => sum + value, 0n);
    const net = gross - discount;
    let settled: bigint | null;
    try {
      settled = draft.settlements.reduce((sum, row) => {
        if (!row.method && !row.account && row.amount.trim() === '' && row.direction === 'RECEIVE') return sum;
        if (isExplicitZeroSettlementRow(row)) return sum;
        if (!row.method || !row.account || row.account.paymentMethodId !== row.method.id || (row.direction !== 'RECEIVE' && row.direction !== 'REFUND')) {
          throw Error();
        }
        return sum + (row.direction === 'RECEIVE' ? 1n : -1n) * amount(row.amount);
      }, 0n);
      if (draft.settlementFactsMissing && !draft.settlements.length) settled = null;
    } catch {
      settled = null;
    }
    return {
      grossMinor: gross.toString(),
      netDueMinor: net.toString(),
      orderDiscountMinor: discount.toString(),
      settledMinor: settled?.toString() ?? null,
      differenceMinor: settled === null ? null : (net - settled).toString(),
      balanced: settled !== null && net === settled,
    };
  } catch {
    return null;
  }
}

export function salesProposalPriceDisplay(row: SalesProposalPricingLine): { dealPrice: string; discount: string } {
  if (row.isGift) return { dealPrice: '0.00', discount: '0' };
  const yuan = (v: bigint) => `${v / 100n}.${String(v % 100n).padStart(2, '0')}`;
  if (row.pricingRule === 'DISCOUNT') {
    try {
      const refPrice = productReferencePrice(row.product);
      if (refPrice === null || !/^\d{1,2}(?:\.\d)?$/.test(row.discount.trim())) throw Error();
      const [whole, fraction = '0'] = row.discount.trim().split('.');
      const tenths = Number(whole) * 10 + Number(fraction);
      return { dealPrice: yuan(discountUnitPrice(minorAmount(amount(refPrice).toString()), tenths)), discount: row.discount };
    } catch {
      return { dealPrice: '', discount: row.discount };
    }
  }
  let discount = '';
  try {
    const refPrice = productReferencePrice(row.product);
    const reference = refPrice === null ? 0n : amount(refPrice);
    if (reference > 0n) {
      const tenths = (amount(row.dealPrice) * 100n + reference / 2n) / reference;
      discount = tenths % 10n === 0n ? String(tenths / 10n) : `${tenths / 10n}.${tenths % 10n}`;
    }
  } catch {
    /* Unknown input stays blank. */
  }
  return { dealPrice: row.dealPrice, discount };
}

export function salesProposalNeedsZeroConfirmation(row: SalesProposalPricingLine): boolean {
  if (row.isGift || row.zeroConfirmed) return false;
  try {
    return amount(salesProposalPriceDisplay(row).dealPrice) === 0n;
  } catch {
    return false;
  }
}
