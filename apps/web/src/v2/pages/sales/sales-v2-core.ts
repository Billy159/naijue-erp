import type { CurrentFormProduct, CurrentFormSku, CurrentSalesReferenceItem } from '../../../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import { effectiveOperationalRole, hasAnyStaffRole } from '../../../../../../packages/domain/src/roles.ts';
import { allocateSalesDiscount, discountUnitPrice } from '../../../../../../packages/domain/src/sales-money.ts';
import { minorAmount, quantity } from '../../../../../../packages/domain/src/values.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import type { NormalSalesRow } from '../../../documents/normal-list-reader.ts';
import { isLegacyExchangeSale } from '../../../current-form/sales-business-mode.ts';
import {
  defaultDealPriceForProduct,
  isExplicitZeroSettlementRow,
  isNonRetailCustomer,
  productReferencePrice,
} from '../../../current-form/sales-proposal.ts';
import type { SalesDetailDto, SalesLineDto } from '../../../sales/contracts.ts';
import { salesInputMoney } from '../../../sales/commands/form-model.ts';
import { salesMoney } from '../../../sales/model.ts';
import { isCurrentPureReturn, isCurrentPureReturnListRow } from '../../../sales/sales-return-display.ts';
import { formatPlainTableAmount } from '../../ui/size-matrix-math.ts';

export {
  defaultDealPriceForProduct,
  isExplicitZeroSettlementRow,
  isNonRetailCustomer,
  productReferencePrice,
  isCurrentPureReturn,
  isCurrentPureReturnListRow,
  isLegacyExchangeSale,
  salesInputMoney,
  salesMoney,
};

export type SalesOperationalRole = 'ADMIN' | 'WAREHOUSE' | 'SALESPERSON' | 'FINANCE';

export function resolveSalesOpRole(principal: Pick<AuthenticationPrincipal, 'role' | 'roles'>): SalesOperationalRole {
  const op = effectiveOperationalRole(principal) ?? principal.role;
  if (op === 'ADMIN' || op === 'WAREHOUSE' || op === 'SALESPERSON' || op === 'FINANCE') return op;
  return 'FINANCE';
}

export interface SalesRoleCapabilities {
  readonly role: SalesOperationalRole;
  readonly canCreate: boolean;
  readonly canApprove: boolean;
  readonly canBatchApprove: boolean;
  readonly canUnapprove: boolean;
  readonly canPrintLabels: boolean;
  readonly hideWholesalePrices: boolean;
  readonly hideMinimumPrice: boolean;
  readonly lockRetailCustomer: boolean;
  readonly disallowZeroCreditSale: boolean;
  readonly blockBelowMinimumApprove: boolean;
  readonly restrictSpecialApprove: boolean;
}

export function getSalesRoleCapabilities(principal: Pick<AuthenticationPrincipal, 'role' | 'roles'>): SalesRoleCapabilities {
  const role = resolveSalesOpRole(principal);
  const isFinance = role === 'FINANCE';
  const isSalesperson = role === 'SALESPERSON';
  const isAdminOrWarehouse = role === 'ADMIN' || role === 'WAREHOUSE';
  const hasFullApproverRole = hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE', 'FINANCE');
  const canApproveSales = hasFullApproverRole || isSalesperson;
  return {
    role,
    canCreate: !isFinance,
    canApprove: canApproveSales,
    canBatchApprove: hasFullApproverRole,
    canUnapprove: hasFullApproverRole,
    canPrintLabels: isAdminOrWarehouse,
    hideWholesalePrices: isSalesperson,
    hideMinimumPrice: true,
    lockRetailCustomer: isSalesperson,
    disallowZeroCreditSale: isSalesperson,
    blockBelowMinimumApprove: !hasFullApproverRole,
    restrictSpecialApprove: !hasFullApproverRole,
  };
}

export function canApproveSalesDocument(
  header: Pick<SalesDetailDto['document']['header'], 'hallId' | 'createdByAccountId'>,
  principal: Pick<AuthenticationPrincipal, 'role' | 'roles' | 'accountId' | 'hallId'>,
): boolean {
  if (hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE', 'FINANCE')) return true;
  if (resolveSalesOpRole(principal) !== 'SALESPERSON') return false;
  return principal.hallId !== null
    && header.hallId !== null
    && (header.hallId === principal.hallId || header.createdByAccountId === principal.accountId);
}

export function resolveSalesListCustomerScope(
  role: SalesOperationalRole,
  selectedFilterHallIds: readonly string[],
): { readonly hallId: string | null; readonly useListReferences: boolean } {
  if (role === 'FINANCE') return { hallId: null, useListReferences: true };
  if (role === 'SALESPERSON') return { hallId: null, useListReferences: false };
  return { hallId: selectedFilterHallIds.length === 1 ? selectedFilterHallIds[0]! : null, useListReferences: false };
}

export function ownsSalesDraft(
  header: Pick<SalesDetailDto['document']['header'], 'hallId' | 'createdByAccountId'>,
  principal: Pick<AuthenticationPrincipal, 'role' | 'roles' | 'accountId' | 'hallId'>,
): boolean {
  const role = resolveSalesOpRole(principal);
  if (role === 'FINANCE') return false;
  if (role !== 'SALESPERSON') return true;
  return principal.hallId !== null
    && header.hallId !== null
    && header.createdByAccountId === principal.accountId;
}

export function requiresPreservingFactsMode(detail: SalesDetailDto): boolean {
  const h = detail.document.header;
  return h.hallId === null
    || (detail.stockBasis === 'CUTOFF_HISTORY' && h.businessType === 'SALE' && detail.document.lines.some(row => row.quantity.startsWith('-')))
    || detail.document.lines.some(row => row.pricingRule === null || row.zeroConfirmed === null || row.isGift === null || row.allocatedDiscount === null)
    || detail.document.settlements.some(row => row.paymentMethodId === null);
}

/** Parse nonnegative yuan string (up to 2 decimal places) to exact minor bigint. Returns null on invalid input. */
export function parseYuanToMinor(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 102 || !/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, fraction = ''] = trimmed.split('.');
  const minor = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (minor > 999999999999999999n) return null;
  return minor;
}

/** Tolerant parser for live typing preview: treats empty string as 0n and trailing dot ("120.") as whole yuan. */
export function parseTolerantYuanToMinor(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!trimmed) return 0n;
  const normalized = trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed;
  return parseYuanToMinor(normalized);
}

export function parseSignedYuanToMinor(raw: string | null | undefined): bigint | null {
  if (!raw) return 0n;
  const trimmed = raw.trim();
  if (!trimmed) return 0n;
  const neg = trimmed.startsWith('-');
  const abs = parseYuanToMinor(neg ? trimmed.slice(1) : trimmed);
  if (abs === null) return null;
  return neg ? -abs : abs;
}

/** Parse 0..10 discount string (max 1 decimal place) to integer tenths 0..100. */
export function parseDiscountTenths(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,2}(?:\.\d)?$/.test(trimmed)) return null;
  const [whole, fraction = '0'] = trimmed.split('.');
  const tenths = Number(whole) * 10 + Number(fraction);
  if (!Number.isInteger(tenths) || tenths < 0 || tenths > 100) return null;
  return tenths;
}

export function formatTenthsToDisplay(tenths: number): string {
  return tenths % 10 === 0 ? String(tenths / 10) : `${Math.trunc(tenths / 10)}.${tenths % 10}`;
}

/**
 * Format read-only discount display for a persisted sales line:
 * - Returns null for gift lines (rendered as V2 light Tag).
 * - Uses persisted discountTenths when present; otherwise back-calculates from dealPrice / referencePrice
 *   so UNIT_PRICE lines (99% of store sales) always display an accurate discount like "3折" / "3.3折".
 */
export function formatSalesReadOnlyDiscount(line: {
  readonly isGift: boolean | null;
  readonly discountTenths: number | null;
  readonly referencePrice: string | null;
  readonly dealPrice: string;
}): string | null {
  if (line.isGift === true) return null;
  if (line.discountTenths != null) {
    return `${formatTenthsToDisplay(line.discountTenths)}折`;
  }
  if (line.referencePrice == null) return '—';
  try {
    const ref = BigInt(line.referencePrice);
    const deal = BigInt(line.dealPrice);
    if (ref <= 0n || deal < 0n) return '—';
    const tenths = (deal * 100n + ref / 2n) / ref;
    return tenths % 10n === 0n ? `${tenths / 10n}折` : `${tenths / 10n}.${tenths % 10n}折`;
  } catch {
    return '—';
  }
}

export function formatMinorToYuan(minor: bigint): string {
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  return `${neg ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

export const formatSalesTableMoney = (minor: bigint | string): string => formatPlainTableAmount(minor, { minor: true });
export const formatGroupedMoney = (minor: bigint): string => minor < 0n ? `-¥${formatPlainTableAmount(-minor, { minor: true })}` : `¥${formatPlainTableAmount(minor, { minor: true })}`;

export function formatBalanceText(balanceMinor: bigint): string {
  if (balanceMinor > 0n) return `欠款 ¥${salesInputMoney(balanceMinor.toString())}`;
  if (balanceMinor < 0n) return `预存 ¥${salesInputMoney((-balanceMinor).toString())}`;
  return '¥0.00';
}

export function formatCreditLimitText(limitMinor: bigint): string {
  const raw = salesInputMoney(limitMinor.toString());
  const [w, f = '00'] = raw.split('.');
  const grouped = w!.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return f === '00' ? `¥${grouped}` : `¥${grouped}.${f}`;
}

/**
 * Normalize a single matrix quantity cell for sales.
 * - In RETURN mode, positive integers like "2" are automatically normalized to "-2" so store staff don't have to type minus signs manually.
 * - Clears leading zeros ("02" -> "2", "-02" -> "-2", "0" -> "").
 */
export function normalizeSalesQtyInput(raw: string, businessType: 'SALE' | 'RETURN' | 'EXCHANGE'): string {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '0' || trimmed === '-0') return '';
  if (trimmed === '-') return '-';
  if (businessType === 'RETURN') {
    const cleaned = trimmed.replace(/^\+/, '');
    if (/^[0]*[1-9]\d{0,18}$/.test(cleaned)) {
      return `-${cleaned.replace(/^0+/, '')}`;
    }
    if (/^-[0]*[1-9]\d{0,18}$/.test(cleaned)) {
      return `-${cleaned.slice(1).replace(/^0+/, '')}`;
    }
    return trimmed;
  }
  if (/^[0]+[1-9]\d{0,18}$/.test(trimmed)) return trimmed.replace(/^0+/, '');
  if (/^-[0]+[1-9]\d{0,18}$/.test(trimmed)) return `-${trimmed.slice(1).replace(/^0+/, '')}`;
  return trimmed;
}

const ZERO_ONLY_AMOUNT_RE = /^(?:0+(?:\.0*)?|\.0*)$/;

/**
 * Normalize a signed settlement amount input.
 * - In RETURN mode, store staff can type positive amounts like "500" without a minus sign:
 *   they are stored as direction "REFUND" and displayed with a leading "-" (e.g. "-500").
 *   Deleting down to a bare "-" clears the input cleanly so it never gets stuck.
 * - In SALE / EXCHANGE mode, preserve explicit sign-driven direction ("-" => REFUND, otherwise RECEIVE).
 */
export function normalizeSalesSettlementInput(
  raw: string,
  businessType: 'SALE' | 'RETURN' | 'EXCHANGE',
): { readonly direction: 'RECEIVE' | 'REFUND'; readonly amount: string } {
  if (businessType === 'RETURN') {
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed === '-') {
      return { direction: 'REFUND', amount: '' };
    }
    const unsigned = trimmed.replace(/^[+-]+/, '');
    if (unsigned === '') {
      return { direction: 'REFUND', amount: '' };
    }
    return { direction: 'REFUND', amount: unsigned };
  }
  const neg = raw.startsWith('-');
  return {
    direction: neg ? 'REFUND' : 'RECEIVE',
    amount: neg ? raw.slice(1) : raw,
  };
}

/** Format a settlement row's amount input value for display. */
export function formatSalesSettlementInputDisplay(
  payment: { readonly direction: 'RECEIVE' | 'REFUND'; readonly amount: string; readonly method: unknown; readonly account: unknown } | null | undefined,
  businessType: 'SALE' | 'RETURN' | 'EXCHANGE',
): string {
  if (!payment) return '';
  if (businessType === 'RETURN') {
    if (payment.amount === '') return '';
    if (payment.direction === 'REFUND') {
      return ZERO_ONLY_AMOUNT_RE.test(payment.amount.trim()) ? payment.amount : `-${payment.amount}`;
    }
    return payment.amount;
  }
  if (payment.amount === '' && (payment.method !== null || payment.account !== null)) return '';
  return (payment.direction === 'REFUND' ? '-' : '') + payment.amount;
}

export interface SalesMatrixPricingFields {
  readonly product: Pick<CurrentFormProduct, 'retailPrice' | 'customerPrice' | 'minimumPrice' | 'code' | 'name'>;
  readonly pricingRule: 'UNIT_PRICE' | 'DISCOUNT' | null;
  readonly dealPrice: string;
  readonly discount: string;
  readonly isGift: boolean | null;
  readonly zeroConfirmed: boolean | null;
  readonly direction?: 'POS' | 'NEG';
  readonly sizeQuantities?: Readonly<Record<string, string>>;
  readonly pendingQty?: string;
}

/** True when a sales row represents a negative-quantity return/exchange-in line (no positive qty present). */
export function isSalesRowNegativeReturn(
  row: Pick<SalesMatrixPricingFields, 'direction' | 'sizeQuantities' | 'pendingQty'>,
): boolean {
  const rawValues: string[] = [];
  if (row.sizeQuantities) {
    for (const raw of Object.values(row.sizeQuantities)) {
      const s = raw.trim();
      if (s && s !== '0' && s !== '-0') rawValues.push(s);
    }
  }
  if (rawValues.length === 0 && row.pendingQty) {
    const p = row.pendingQty.trim();
    if (p && p !== '0' && p !== '-0') rawValues.push(p);
  }
  if (rawValues.length > 0) {
    const hasPos = rawValues.some(s => /^\+?[1-9]\d{0,18}$/.test(s));
    const hasNeg = rawValues.some(s => s.startsWith('-'));
    return hasNeg && !hasPos;
  }
  return row.direction === 'NEG';
}

/**
 * Parse a sales unit price input into exact nonnegative minor units.
 * Negative input (e.g. "-759") is accepted ONLY when `allowNegative` is true (return / negative-quantity row),
 * resolving to its exact nonnegative magnitude (75900n) so `quantity (-1) * dealMinor (75900n) = -75900n`.
 */
export function parseSalesUnitPriceToMinor(
  raw: string,
  allowNegative: boolean,
  tolerant = false,
): bigint | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const isNeg = trimmed.startsWith('-');
  if (isNeg && !allowNegative) return null;
  let unsigned = isNeg ? trimmed.slice(1) : trimmed;
  if (!unsigned) return null;
  if (tolerant && unsigned.endsWith('.')) {
    unsigned = unsigned.slice(0, -1);
    if (!unsigned) return null;
  }
  return parseYuanToMinor(unsigned);
}

/** True when the user typed a negative unit price on a row whose quantity is not negative. */
export function hasNegativeSalesDealPriceMismatch(row: SalesMatrixPricingFields): boolean {
  return row.isGift !== true
    && row.pricingRule !== 'DISCOUNT'
    && row.dealPrice.trim().startsWith('-')
    && !isSalesRowNegativeReturn(row);
}

/** Resolve displayed unit price & discount string from a matrix row without mutating raw input. */
export function resolveSalesRowPriceDisplay(row: SalesMatrixPricingFields): {
  readonly dealPrice: string;
  readonly discount: string;
  readonly dealMinor: bigint | null;
} {
  if (row.isGift === true) {
    return { dealPrice: '0.00', discount: '0', dealMinor: 0n };
  }
  const refRaw = productReferencePrice(row.product);
  const refMinor = refRaw !== null ? parseYuanToMinor(refRaw) : null;

  if (row.pricingRule === 'DISCOUNT') {
    const tenths = parseDiscountTenths(row.discount);
    if (refMinor === null || tenths === null) {
      return { dealPrice: '', discount: row.discount, dealMinor: null };
    }
    const dealMinor = discountUnitPrice(minorAmount(refMinor.toString()), tenths);
    return {
      dealPrice: formatMinorToYuan(dealMinor),
      discount: row.discount,
      dealMinor,
    };
  }

  const dealMinor = parseSalesUnitPriceToMinor(row.dealPrice, isSalesRowNegativeReturn(row));
  let discount = '';
  if (dealMinor !== null && refMinor !== null && refMinor > 0n) {
    const tenths = (dealMinor * 100n + refMinor / 2n) / refMinor;
    discount = tenths % 10n === 0n ? String(tenths / 10n) : `${tenths / 10n}.${tenths % 10n}`;
  }
  return { dealPrice: row.dealPrice, discount, dealMinor };
}

export function salesRowNeedsZeroConfirmation(row: SalesMatrixPricingFields): boolean {
  if (row.isGift === true || row.zeroConfirmed === true) return false;
  const { dealMinor } = resolveSalesRowPriceDisplay(row);
  return dealMinor === 0n;
}

export interface SalesMatrixRowLike extends SalesMatrixPricingFields {
  readonly key: string;
  readonly specLabel?: string;
  readonly sizeQuantities: Readonly<Record<string, string>>;
}

export interface SalesBelowMinimumItem {
  readonly rowKey: string;
  readonly productCode?: string;
  readonly productName?: string;
  readonly specLabel?: string;
  readonly productLabel: string;
  readonly dealPrice: string;
  readonly minimumPrice: string;
  readonly diffAmount?: string;
  readonly afterOrderDiscount?: boolean;
}

export interface SalespersonSpecialBlockInfo {
  readonly reason: 'GIFT_OR_ZERO';
  readonly title: string;
  readonly body: string;
}

interface ExpandedSalesMatrixLine {
  readonly row: SalesMatrixRowLike;
  readonly qty: bigint;
  readonly dealMinor: bigint | null;
  readonly lineAmount: bigint;
}

function expandSalesMatrixLines(rows: readonly SalesMatrixRowLike[]): {
  readonly lines: readonly ExpandedSalesMatrixLine[];
  readonly hasAnyNegative: boolean;
  readonly totalGross: bigint;
} {
  const lines: ExpandedSalesMatrixLine[] = [];
  let hasAnyNegative = false;
  let totalGross = 0n;
  for (const row of rows) {
    const { dealMinor } = resolveSalesRowPriceDisplay(row);
    for (const raw of Object.values(row.sizeQuantities)) {
      const s = raw.trim();
      if (!/^-?[1-9]\d{0,18}$/.test(s)) continue;
      let q: bigint;
      try {
        q = quantity(s);
      } catch {
        continue;
      }
      if (q < 0n) hasAnyNegative = true;
      const lineAmount = dealMinor !== null && row.isGift !== true ? dealMinor * q : 0n;
      if (lineAmount > 0n) totalGross += lineAmount;
      lines.push({ row, qty: q, dealMinor, lineAmount });
    }
  }
  return { lines, hasAnyNegative, totalGross };
}

const ZERO_PRICE_MATRIX_BLOCK: SalespersonSpecialBlockInfo = {
  reason: 'GIFT_OR_ZERO',
  title: '包含非赠品 0 元商品，营业员无法审核',
  body: '单据中包含非赠品 0 元（或抹零后 0 元）商品，营业员无法直接审核。你可以先保存草稿，再联系仓库人员、财务人员或管理员审核。',
};

const ZERO_PRICE_DETAIL_BLOCK: SalespersonSpecialBlockInfo = {
  reason: 'GIFT_OR_ZERO',
  title: '包含非赠品 0 元商品，营业员无法审核',
  body: '单据包含非赠品 0 元（或抹零后 0 元）商品，营业员无法直接审核，请联系仓库人员、财务人员或管理员审核。',
};

export function detectSalespersonSpecialBlockForMatrix(input: {
  readonly businessType: 'SALE' | 'RETURN' | 'EXCHANGE';
  readonly rows: readonly SalesMatrixRowLike[];
  readonly orderDiscount?: string;
}): SalespersonSpecialBlockInfo | null {
  for (const row of input.rows) {
    const hasQty = Object.values(row.sizeQuantities).some(raw => /^-?[1-9]\d{0,18}$/.test(raw.trim()));
    if (!hasQty || row.isGift === true) continue;
    const { dealMinor } = resolveSalesRowPriceDisplay(row);
    if (dealMinor === 0n) return ZERO_PRICE_MATRIX_BLOCK;
  }
  if (input.businessType === 'SALE' && input.orderDiscount) {
    const discountMinor = parseYuanToMinor(input.orderDiscount) ?? 0n;
    if (discountMinor > 0n) {
      const { lines, hasAnyNegative, totalGross } = expandSalesMatrixLines(input.rows);
      if (!hasAnyNegative && lines.length > 0 && discountMinor <= totalGross) {
        const allocatedShares = allocateSalesDiscount(
          lines.map(item => minorAmount((item.lineAmount >= 0n ? item.lineAmount : 0n).toString())),
          minorAmount(discountMinor.toString()),
        );
        for (const [index, entry] of lines.entries()) {
          if (entry.qty <= 0n || entry.dealMinor === null || entry.row.isGift === true) continue;
          const allocated = allocatedShares[index] ?? 0n;
          if (entry.lineAmount - allocated <= 0n) return ZERO_PRICE_MATRIX_BLOCK;
        }
      }
    }
  }
  return null;
}

export function detectSalespersonSpecialBlockForDetail(detail: SalesDetailDto): SalespersonSpecialBlockInfo | null {
  if (detail.document.lines.some(line => line.isGift !== true && BigInt(line.dealPrice) <= 0n)) {
    return ZERO_PRICE_DETAIL_BLOCK;
  }
  if (detail.document.header.businessType === 'SALE') {
    const discountMinor = BigInt(detail.document.header.orderDiscount);
    if (discountMinor > 0n && detail.document.lines.length > 0) {
      const hasMissingAlloc = detail.document.lines.some(line => line.allocatedDiscount === null);
      let computedShares: readonly bigint[] | null = null;
      if (hasMissingAlloc) {
        const hasNeg = detail.document.lines.some(line => BigInt(line.quantity) < 0n);
        const totalGross = detail.document.lines.reduce((sum, line) => {
          const amt = BigInt(line.lineAmount);
          return amt > 0n ? sum + amt : sum;
        }, 0n);
        if (!hasNeg && discountMinor <= totalGross) {
          computedShares = allocateSalesDiscount(
            detail.document.lines.map(line => {
              const amt = BigInt(line.lineAmount);
              return minorAmount((amt >= 0n ? amt : 0n).toString());
            }),
            minorAmount(discountMinor.toString()),
          );
        }
      }
      for (const [index, line] of detail.document.lines.entries()) {
        if (line.isGift === true || BigInt(line.quantity) <= 0n) continue;
        const allocated = line.allocatedDiscount !== null
          ? BigInt(line.allocatedDiscount)
          : (computedShares ? (computedShares[index] ?? 0n) : 0n);
        if (BigInt(line.lineAmount) - allocated <= 0n) return ZERO_PRICE_DETAIL_BLOCK;
      }
    }
  }
  return null;
}

export function findBelowMinimumMatrixRows(
  rows: readonly SalesMatrixRowLike[],
  orderDiscountRaw?: string,
  businessType: 'SALE' | 'RETURN' | 'EXCHANGE' = 'SALE',
): readonly SalesBelowMinimumItem[] {
  const { lines, hasAnyNegative, totalGross } = expandSalesMatrixLines(rows);
  const discountMinor = businessType === 'SALE' && !hasAnyNegative && orderDiscountRaw
    ? (parseYuanToMinor(orderDiscountRaw) ?? 0n)
    : 0n;
  const allocatedShares = discountMinor > 0n && discountMinor <= totalGross && lines.length > 0
    ? allocateSalesDiscount(
        lines.map(item => minorAmount((item.lineAmount >= 0n ? item.lineAmount : 0n).toString())),
        minorAmount(discountMinor.toString()),
      )
    : null;

  const hitsByRowKey = new Map<string, { readonly item: SalesBelowMinimumItem; readonly effectiveMinor: bigint }>();
  const recordHit = (rowKey: string, item: SalesBelowMinimumItem, effectiveMinor: bigint) => {
    const existing = hitsByRowKey.get(rowKey);
    if (!existing || effectiveMinor < existing.effectiveMinor) {
      hitsByRowKey.set(rowKey, { item, effectiveMinor });
    }
  };

  for (const [index, entry] of lines.entries()) {
    const { row, qty, dealMinor, lineAmount } = entry;
    if (row.isGift === true || qty <= 0n) continue;
    const minRaw = row.product.minimumPrice;
    if (!minRaw) continue;
    const minMinor = parseYuanToMinor(minRaw);
    if (minMinor === null || dealMinor === null) continue;
    const label = `${row.product.code} ${row.product.name}`.trim();
    if (dealMinor < minMinor) {
      recordHit(
        row.key,
        {
          rowKey: row.key,
          productCode: row.product.code,
          productName: row.product.name,
          ...(row.specLabel ? { specLabel: row.specLabel } : {}),
          productLabel: label,
          dealPrice: formatMinorToYuan(dealMinor),
          minimumPrice: minRaw,
          diffAmount: formatMinorToYuan(minMinor - dealMinor),
        },
        dealMinor,
      );
    } else if (allocatedShares !== null) {
      const allocated = allocatedShares[index] ?? 0n;
      const netLineAmount = lineAmount - allocated;
      if (netLineAmount < minMinor * qty) {
        const rawUnit = netLineAmount / qty;
        const effectiveUnit = rawUnit < 0n ? 0n : rawUnit;
        recordHit(
          row.key,
          {
            rowKey: row.key,
            productCode: row.product.code,
            productName: row.product.name,
            ...(row.specLabel ? { specLabel: row.specLabel } : {}),
            productLabel: label,
            dealPrice: formatMinorToYuan(effectiveUnit),
            minimumPrice: minRaw,
            diffAmount: formatMinorToYuan(minMinor - effectiveUnit),
            afterOrderDiscount: true,
          },
          effectiveUnit,
        );
      }
    }
  }
  return [...hitsByRowKey.values()].map(entry => entry.item);
}

export interface SalesSettlementInputLike {
  readonly key: string;
  readonly method: CurrentSalesReferenceItem | null;
  readonly account: CurrentSalesReferenceItem | null;
  readonly direction: 'RECEIVE' | 'REFUND';
  readonly amount: string;
}

export interface SalesMoneySummary {
  readonly grossMinor: bigint;
  readonly orderDiscountMinor: bigint;
  readonly netDueMinor: bigint;
  readonly settledMinor: bigint | null;
  readonly differenceMinor: bigint | null;
  readonly balanced: boolean;
  readonly hasNegativeQty: boolean;
  readonly hasPositiveQty: boolean;
  readonly outgoingQty: bigint;
  readonly incomingQty: bigint;
  readonly giftQty: bigint;
  readonly netQty: bigint;
}

export function computeSalesMatrixMoney(params: {
  readonly businessType: 'SALE' | 'RETURN' | 'EXCHANGE';
  readonly orderDiscount: string;
  readonly rows: readonly SalesMatrixRowLike[];
  readonly settlements: readonly SalesSettlementInputLike[];
  readonly settlementFactsMissing?: boolean;
  readonly preservesHistoricalSale?: boolean;
}): SalesMoneySummary | null {
  let grossMinor = 0n;
  let hasNegativeQty = false;
  let hasPositiveQty = false;
  let outgoingQty = 0n;
  let incomingQty = 0n;
  let giftQty = 0n;
  const lineAmounts: bigint[] = [];

  for (const row of params.rows) {
    const { dealMinor } = resolveSalesRowPriceDisplay(row);
    let rowHasQty = false;
    for (const raw of Object.values(row.sizeQuantities)) {
      const s = raw.trim();
      if (!s) continue;
      if (!/^-?[1-9]\d{0,18}$/.test(s)) return null;
      let q: bigint;
      try { q = quantity(s); } catch { return null; }
      rowHasQty = true;
      if (q < 0n) {
        hasNegativeQty = true;
        if (row.isGift === true) giftQty += q;
        else incomingQty -= q;
      } else {
        hasPositiveQty = true;
        if (row.isGift === true) giftQty += q;
        else outgoingQty += q;
      }
      if (dealMinor === null) return null;
      const lineAmt = q * dealMinor;
      lineAmounts.push(lineAmt);
      grossMinor += lineAmt;
    }
    void rowHasQty;
  }

  const orderDiscountMinor = params.orderDiscount.trim() === '' ? 0n : parseYuanToMinor(params.orderDiscount);
  if (orderDiscountMinor === null) return null;

  if (!params.preservesHistoricalSale) {
    if (params.businessType !== 'SALE' && orderDiscountMinor !== 0n) return null;
    if (hasNegativeQty && orderDiscountMinor !== 0n) return null;
    if (params.businessType === 'SALE' && !hasNegativeQty && lineAmounts.length > 0) {
      try {
        allocateSalesDiscount(
          lineAmounts.map(v => minorAmount(v.toString())),
          minorAmount(orderDiscountMinor.toString()),
        );
      } catch {
        return null;
      }
    } else if (lineAmounts.length === 0 && orderDiscountMinor !== 0n) {
      return null;
    }
  }

  const netDueMinor = grossMinor - orderDiscountMinor;

  let settledMinor: bigint | null = 0n;
  for (const row of params.settlements) {
    if (!row.method && !row.account && row.amount.trim() === '' && (row.direction === 'RECEIVE' || params.businessType === 'RETURN')) {
      continue;
    }
    if (isExplicitZeroSettlementRow(row)) {
      continue;
    }
    if (!row.method || !row.account || row.account.paymentMethodId !== row.method.id) {
      settledMinor = null;
      break;
    }
    const amt = parseYuanToMinor(row.amount);
    if (amt === null) {
      settledMinor = null;
      break;
    }
    settledMinor += (row.direction === 'RECEIVE' ? 1n : -1n) * amt;
  }
  if (params.settlementFactsMissing && params.settlements.length === 0) {
    settledMinor = null;
  }

  const differenceMinor = settledMinor === null ? null : netDueMinor - settledMinor;
  const balanced = differenceMinor !== null && differenceMinor === 0n;

  return {
    grossMinor,
    orderDiscountMinor,
    netDueMinor,
    settledMinor,
    differenceMinor,
    balanced,
    hasNegativeQty,
    hasPositiveQty,
    outgoingQty,
    incomingQty,
    giftQty,
    netQty: outgoingQty - incomingQty + giftQty,
  };
}

export interface SalesLiveMoneySummary extends SalesMoneySummary {
  readonly unpricedRowCount: number;
  readonly discountInvalid: boolean;
}

/**
 * Live display summary that never flashes the entire drawer to "¥—" while typing an order discount
 * (empty string or trailing decimal point) or before every row has a deal price filled in.
 */
export function computeSalesMatrixLiveSummary(params: {
  readonly businessType: 'SALE' | 'RETURN' | 'EXCHANGE';
  readonly orderDiscount: string;
  readonly rows: readonly SalesMatrixRowLike[];
  readonly settlements: readonly SalesSettlementInputLike[];
  readonly settlementFactsMissing?: boolean;
  readonly preservesHistoricalSale?: boolean;
}): SalesLiveMoneySummary {
  let grossMinor = 0n;
  let hasNegativeQty = false;
  let hasPositiveQty = false;
  let outgoingQty = 0n;
  let incomingQty = 0n;
  let giftQty = 0n;
  let unpricedRowCount = 0;

  for (const row of params.rows) {
    let rowQtySum = 0n;
    let rowHasQty = false;
    for (const raw of Object.values(row.sizeQuantities)) {
      const s = raw.trim();
      if (!s || !/^-?[1-9]\d{0,18}$/.test(s)) continue;
      let q: bigint;
      try { q = quantity(s); } catch { continue; }
      rowHasQty = true;
      rowQtySum += q;
      if (q < 0n) {
        hasNegativeQty = true;
        if (row.isGift === true) giftQty += q;
        else incomingQty -= q;
      } else {
        hasPositiveQty = true;
        if (row.isGift === true) giftQty += q;
        else outgoingQty += q;
      }
    }
    if (!rowHasQty) continue;
    const resolved = resolveSalesRowPriceDisplay(row);
    const dealMinor = resolved.dealMinor !== null
      ? resolved.dealMinor
      : (row.pricingRule !== 'DISCOUNT' && row.dealPrice.trim() !== ''
        ? parseSalesUnitPriceToMinor(row.dealPrice, isSalesRowNegativeReturn(row), true)
        : null);
    if (dealMinor === null) {
      unpricedRowCount++;
    } else {
      grossMinor += rowQtySum * dealMinor;
    }
  }

  const parsedDiscount = parseTolerantYuanToMinor(params.orderDiscount);
  let orderDiscountMinor = parsedDiscount ?? 0n;
  let discountInvalid = parsedDiscount === null;
  if (!params.preservesHistoricalSale) {
    if ((params.businessType !== 'SALE' || hasNegativeQty) && orderDiscountMinor !== 0n) {
      discountInvalid = true;
    } else if (grossMinor > 0n && orderDiscountMinor > grossMinor) {
      discountInvalid = true;
    } else if (grossMinor === 0n && orderDiscountMinor > 0n) {
      discountInvalid = true;
    }
  }
  if (discountInvalid && parsedDiscount === null) orderDiscountMinor = 0n;

  const netDueMinor = grossMinor - orderDiscountMinor;

  let settledMinor: bigint | null = 0n;
  for (const row of params.settlements) {
    if (!row.method && !row.account && row.amount.trim() === '' && (row.direction === 'RECEIVE' || params.businessType === 'RETURN')) {
      continue;
    }
    if (isExplicitZeroSettlementRow(row)) {
      continue;
    }
    if (!row.method || !row.account || row.account.paymentMethodId !== row.method.id) {
      settledMinor = null;
      break;
    }
    if (row.amount.trim() === '') {
      settledMinor = null;
      break;
    }
    const amt = parseTolerantYuanToMinor(row.amount);
    if (amt === null) {
      settledMinor = null;
      break;
    }
    settledMinor += (row.direction === 'RECEIVE' ? 1n : -1n) * amt;
  }
  if (params.settlementFactsMissing && params.settlements.length === 0) {
    settledMinor = null;
  }

  const differenceMinor = settledMinor === null ? null : netDueMinor - settledMinor;
  const balanced = differenceMinor !== null && differenceMinor === 0n && unpricedRowCount === 0 && !discountInvalid;

  return {
    grossMinor,
    orderDiscountMinor,
    netDueMinor,
    settledMinor,
    differenceMinor,
    balanced,
    hasNegativeQty,
    hasPositiveQty,
    outgoingQty,
    incomingQty,
    giftQty,
    netQty: outgoingQty - incomingQty + giftQty,
    unpricedRowCount,
    discountInvalid,
  };
}

export interface SalesCreditStatusSummary {
  readonly showBalance: boolean;
  readonly balanceMinor: bigint;
  readonly creditLimitMinor: bigint | null;
  readonly thisUnpaidMinor: bigint;
  readonly projectedDebtMinor: bigint;
  readonly overLimit: boolean;
  readonly shortfallMinor: bigint;
}

export function computeSalesCreditStatus(
  customer: CurrentSalesReferenceItem | null | undefined,
  money: Pick<SalesMoneySummary, 'netDueMinor' | 'differenceMinor'> | null,
  isCutoffHistory = false,
): SalesCreditStatusSummary {
  const balanceMinor = parseSignedYuanToMinor(customer?.balance) ?? 0n;
  const showBalance = Boolean(customer && isNonRetailCustomer(customer));
  const creditLimitMinor = customer?.creditLimit != null ? parseYuanToMinor(customer.creditLimit) : null;
  const thisUnpaidMinor = money?.differenceMinor != null
    ? money.differenceMinor
    : money?.netDueMinor != null
      ? money.netDueMinor
      : 0n;
  const projectedDebtMinor = balanceMinor + thisUnpaidMinor;
  const overLimit = !isCutoffHistory
    && !customer?.balanceScoped
    && creditLimitMinor !== null
    && thisUnpaidMinor > 0n
    && projectedDebtMinor > creditLimitMinor;
  const shortfallMinor = overLimit ? projectedDebtMinor - creditLimitMinor : 0n;
  return {
    showBalance,
    balanceMinor,
    creditLimitMinor,
    thisUnpaidMinor,
    projectedDebtMinor,
    overLimit,
    shortfallMinor,
  };
}

export function formatSalesPaymentStatusText(
  money: (Pick<SalesMoneySummary, 'netDueMinor' | 'settledMinor' | 'differenceMinor' | 'balanced'> & {
    readonly unpricedRowCount?: number;
    readonly discountInvalid?: boolean;
  }) | null,
): string {
  if (!money) return '';
  if (money.discountInvalid) {
    return '抹零金额无效或超出商品总额';
  }
  if (money.unpricedRowCount && money.unpricedRowCount > 0) {
    return `还有 ${money.unpricedRowCount} 款待填单价`;
  }
  if (money.settledMinor === null || money.differenceMinor === null) {
    return '收退款资料未完整或金额无效，待核对';
  }
  const abs = (v: bigint) => salesInputMoney((v < 0n ? -v : v).toString());
  const paid = `${money.settledMinor < 0n ? '已退' : '已收'} ¥${abs(money.settledMinor)}`;
  if (money.differenceMinor === 0n) return `${paid} · 已结清`;
  const label = money.netDueMinor < 0n
    ? (money.differenceMinor < 0n ? '未退' : '超退')
    : (money.differenceMinor > 0n ? '未收' : '超收');
  return `${paid} · ${label} ¥${abs(money.differenceMinor)}`;
}

/**
 * Build a stable row grouping signature for sales matrix rows so rows with the same
 * product + color + fit but different direction, gift flag, pricing rule, or price NEVER merge silently.
 */
export function salesPricingSignature(input: {
  readonly direction: 'POS' | 'NEG';
  readonly isGift: boolean | null;
  readonly pricingRule: 'UNIT_PRICE' | 'DISCOUNT' | null;
  readonly dealPrice: string;
  readonly discount: string;
  readonly zeroConfirmed: boolean | null;
}): string {
  const rawDeal = input.dealPrice.trim();
  const canonicalDeal = input.isGift
    ? '0.00'
    : input.pricingRule === 'DISCOUNT'
      ? rawDeal
      : (() => {
          const parsed = parseSalesUnitPriceToMinor(rawDeal, input.direction === 'NEG');
          return parsed !== null ? formatMinorToYuan(parsed) : rawDeal;
        })();
  return JSON.stringify([
    input.direction,
    input.isGift,
    input.pricingRule,
    canonicalDeal,
    input.pricingRule === 'DISCOUNT' ? input.discount.trim() : '',
    input.zeroConfirmed,
  ]);
}

export function salesMatrixMergeKey(input: {
  readonly productId: string;
  readonly colorId: string;
  readonly fitId: string;
  readonly direction: 'POS' | 'NEG';
  readonly isGift: boolean | null;
  readonly pricingRule: 'UNIT_PRICE' | 'DISCOUNT' | null;
  readonly dealPrice: string;
  readonly discount: string;
  readonly zeroConfirmed: boolean | null;
}): string {
  return JSON.stringify([
    input.productId,
    input.colorId,
    input.fitId,
    salesPricingSignature(input),
  ]);
}

/**
 * Group read-only detail lines into size-group sections without losing distinct prices,
 * gift flags, or positive/negative directions for the same product+color+fit.
 */
export interface SalesReadOnlyMatrixRow {
  readonly key: string;
  readonly productId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly color: string;
  readonly fit: string;
  readonly direction: 'POS' | 'NEG';
  readonly isGift: boolean | null;
  readonly referencePrice: string | null;
  readonly discountTenths: number | null;
  readonly dealPrice: string;
  readonly quantities: Record<string, string>;
  readonly rowAmountMinor: bigint;
  readonly lines: readonly SalesLineDto[];
}

export interface SalesReadOnlyMatrixSection {
  readonly sizeGroupId: string;
  readonly sizeGroupName: string;
  readonly sizes: readonly { readonly id: string; readonly name: string }[];
  readonly rows: readonly SalesReadOnlyMatrixRow[];
}

export function buildSalesReadOnlySections(detail: SalesDetailDto): readonly SalesReadOnlyMatrixSection[] {
  const { lines } = detail.document;
  if (lines.length === 0) return [];
  const lineSgMap = detail.printCatalog?.lineSizeGroupIds ?? {};
  const sgById = new Map((detail.printCatalog?.sizeGroups ?? []).map(g => [g.sizeGroupId, g]));

  interface SecAccum {
    sizeGroupId: string;
    sizeGroupName: string;
    sizeOrder: { id: string; name: string }[];
    sizeSeen: Set<string>;
    rows: Map<string, {
      key: string;
      productId: string;
      productCode: string;
      productName: string;
      color: string;
      fit: string;
      direction: 'POS' | 'NEG';
      isGift: boolean | null;
      referencePrice: string | null;
      discountTenths: number | null;
      dealPrice: string;
      sizeQty: Map<string, bigint>;
      rowAmountMinor: bigint;
      lines: SalesLineDto[];
    }>;
  }

  const sections = new Map<string, SecAccum>();

  for (const line of lines) {
    const sgIdRaw = lineSgMap[line.id] ?? '__fallback__';
    const sgCatalog = sgIdRaw !== '__fallback__' ? sgById.get(sgIdRaw) : undefined;
    const secKey = sgCatalog ? sgCatalog.sizeGroupId : '__fallback__';
    let sec = sections.get(secKey);
    if (!sec) {
      const sizeOrder: { id: string; name: string }[] = [];
      const sizeSeen = new Set<string>();
      if (sgCatalog) {
        const sortedMembers = [...sgCatalog.members].sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
        for (const m of sortedMembers) {
          const sid = m.name;
          if (!sizeSeen.has(sid)) {
            sizeSeen.add(sid);
            sizeOrder.push({ id: sid, name: m.name });
          }
        }
      }
      sec = {
        sizeGroupId: secKey,
        sizeGroupName: sgCatalog?.name ?? '商品尺码',
        sizeOrder,
        sizeSeen,
        rows: new Map(),
      };
      sections.set(secKey, sec);
    }

    const sizeName = line.snapshot.sizeName?.trim() || '无尺码';
    if (!sec.sizeSeen.has(sizeName)) {
      sec.sizeSeen.add(sizeName);
      sec.sizeOrder.push({ id: sizeName, name: sizeName });
    }

    const qty = BigInt(line.quantity);
    const direction: 'POS' | 'NEG' = qty < 0n ? 'NEG' : 'POS';
    const code = line.snapshot.productCode?.trim() || '—';
    const name = line.snapshot.productName?.trim() || '—';
    const color = line.snapshot.colorName?.trim() || '—';
    const fit = line.snapshot.fitName?.trim() || '—';

    const baseGroupKey = JSON.stringify([
      secKey,
      code,
      name,
      color,
      fit,
      direction,
      line.isGift,
      line.referencePrice,
      line.discountTenths,
      line.dealPrice,
    ]);
    // Avoid colliding distinct SKUs that share the same snapshot size name
    let targetKey = baseGroupKey;
    const existing = sec.rows.get(baseGroupKey);
    if (existing && existing.lines.some(l => (l.snapshot.sizeName?.trim() || '无尺码') === sizeName && l.skuId !== line.skuId)) {
      targetKey = `${baseGroupKey}:${line.id}`;
    }

    let row = sec.rows.get(targetKey);
    if (!row) {
      row = {
        key: targetKey,
        productId: line.skuId,
        productCode: code,
        productName: name,
        color,
        fit,
        direction,
        isGift: line.isGift,
        referencePrice: line.referencePrice,
        discountTenths: line.discountTenths,
        dealPrice: line.dealPrice,
        sizeQty: new Map(),
        rowAmountMinor: 0n,
        lines: [],
      };
      sec.rows.set(targetKey, row);
    }
    row.sizeQty.set(sizeName, (row.sizeQty.get(sizeName) ?? 0n) + qty);
    row.rowAmountMinor += BigInt(line.lineAmount);
    row.lines.push(line);
  }

  return [...sections.values()].map(sec => ({
    sizeGroupId: sec.sizeGroupId,
    sizeGroupName: sec.sizeGroupName,
    sizes: sec.sizeOrder,
    rows: [...sec.rows.values()].map(r => {
      const quantities: Record<string, string> = {};
      for (const sz of sec.sizeOrder) {
        const q = r.sizeQty.get(sz.id);
        quantities[sz.id] = q && q !== 0n ? q.toString() : '';
      }
      return {
        key: r.key,
        productId: r.productId,
        productCode: r.productCode,
        productName: r.productName,
        color: r.color,
        fit: r.fit,
        direction: r.direction,
        isGift: r.isGift,
        referencePrice: r.referencePrice,
        discountTenths: r.discountTenths,
        dealPrice: r.dealPrice,
        quantities,
        rowAmountMinor: r.rowAmountMinor,
        lines: r.lines,
      };
    }),
  }));
}

export function resolveEditableSectionSizes(
  group: DictionarySizeGroup | undefined,
  rows: readonly { readonly skus: readonly CurrentFormSku[]; readonly sizeQuantities: Readonly<Record<string, string>> }[],
): { readonly id: string; readonly name: string }[] {
  const sizes: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  const add = (id: string, name: string | null | undefined) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    sizes.push({ id, name: name?.trim() || '未记录尺码' });
  };
  for (const sz of group?.sizes ?? []) add(sz.id, sz.name);
  for (const row of rows) {
    for (const sku of row.skus) add(sku.sizeId, sku.sizeName);
    for (const sid of Object.keys(row.sizeQuantities)) add(sid, sid);
  }
  return sizes;
}

export function describeSalesBatchApproveImpact(rows: readonly Pick<NormalSalesRow, 'businessType' | 'incomingQuantity' | 'dataset' | 'currentPureReturn'>[]): string {
  const allSale = rows.length > 0 && rows.every(r => r.businessType === 'SALE' && r.incomingQuantity === '0');
  const allPureReturn = rows.length > 0 && rows.every(r => isCurrentPureReturnListRow(r));
  if (allSale) {
    return '审核后将逐张扣减库存并生成销售流水（仍校验最低售价与结算一致）；单张未通过不会影响其他单据正常审核。';
  }
  if (allPureReturn) {
    return '审核后将逐张增加退回库存并生成退货流水（仍校验结算一致）；单张未通过不会影响其他单据正常审核。';
  }
  return '审核后将按各单明细数量逐张更新库存（售出明细扣减库存、退入明细增加库存）并生成对应流水（仍校验最低售价与结算一致）；单张未通过不会影响其他单据正常审核。';
}

export type SalesListDisplayKind = 'SALE' | 'RETURN' | 'EXCHANGE';

function parseNonNegBigInt(raw: string | null | undefined): bigint | null {
  if (!raw) return null;
  const s = raw.trim();
  return /^(?:0|[1-9]\d*)$/.test(s) ? BigInt(s) : null;
}

/**
 * Classify a sales list row purely by actual incoming/outgoing quantities so pure-return rows
 * (even historical/imported ones with incoming > 0 and outgoing === 0) always display cleanly as "退货"
 * instead of confusing "退货/换货" + "退1 · 换0".
 */
export function classifySalesListRow(
  row: Pick<NormalSalesRow, 'businessType' | 'incomingQuantity' | 'outgoingQuantity' | 'dataset' | 'currentPureReturn'>,
): SalesListDisplayKind {
  const inc = parseNonNegBigInt(row.incomingQuantity);
  const out = parseNonNegBigInt(row.outgoingQuantity);
  if (row.businessType === 'SALE') {
    if (inc !== null && inc > 0n) {
      return out !== null && out > 0n ? 'EXCHANGE' : 'RETURN';
    }
    return 'SALE';
  }
  if (out !== null && out > 0n) {
    return 'EXCHANGE';
  }
  if (isCurrentPureReturnListRow(row) || (inc !== null && inc > 0n && (out === null || out === 0n))) {
    return 'RETURN';
  }
  return row.businessType === 'EXCHANGE' ? 'EXCHANGE' : 'RETURN';
}

export function formatSalesListQtyCell(row: Pick<NormalSalesRow, 'businessType' | 'quantity' | 'incomingQuantity' | 'outgoingQuantity' | 'dataset' | 'currentPureReturn'>): string {
  const kind = classifySalesListRow(row);
  if (kind === 'SALE') return row.quantity ?? '—';
  if (kind === 'RETURN') {
    const inc = parseNonNegBigInt(row.incomingQuantity);
    if (inc !== null && inc > 0n) return `-${inc.toString()}`;
    return row.quantity ?? '—';
  }
  return `售${row.outgoingQuantity ?? '—'} 退${row.incomingQuantity ?? '—'}`;
}

export function formatSalesBusinessTypeCell(row: Pick<NormalSalesRow, 'businessType' | 'incomingQuantity' | 'outgoingQuantity' | 'dataset' | 'currentPureReturn'>): string {
  const kind = classifySalesListRow(row);
  if (kind === 'SALE') return '销售';
  if (kind === 'RETURN') return '退货';
  return '销售含退';
}

const UPDATED_CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function formatSalesUpdatedMinute(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.replace('T', ' ').slice(0, 16);
  const parts = Object.fromEntries(UPDATED_CLOCK.formatToParts(date).map(({ type, value: v }) => [type, v]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}
