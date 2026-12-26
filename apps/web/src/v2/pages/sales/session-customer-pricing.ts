import type { CurrentFormLineContext, CurrentFormProduct, CurrentSalesReferenceItem } from '../../../../../../packages/application/src/current-form-ports.ts';
import type { EntityId } from '../../../../../../packages/domain/src/values.ts';
import type { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { type SalesMatrixDraftRow } from './sales-matrix-operations.ts';
import { defaultDealPriceForProduct, formatMinorToYuan, isNonRetailCustomer, resolveSalesRowPriceDisplay } from './sales-v2-core.ts';

export function priceCustomerRows(
  rows: readonly SalesMatrixDraftRow[],
  refreshed: ReadonlyMap<string, CurrentFormProduct>,
  nextCustomer: CurrentSalesReferenceItem,
  options: { customerChanged: boolean; tierChanged: boolean; recalculatePrices: boolean; isSp: boolean },
): readonly SalesMatrixDraftRow[] {
  const { customerChanged, tierChanged, recalculatePrices, isSp } = options;
  const freezeDiscountToUnitPrice = (row: SalesMatrixDraftRow): SalesMatrixDraftRow => {
    if (row.isGift === true || row.pricingRule !== 'DISCOUNT') return row;
    const { dealMinor } = resolveSalesRowPriceDisplay(row);
    if (dealMinor === null) return row;
    return { ...row, pricingRule: 'UNIT_PRICE', dealPrice: formatMinorToYuan(dealMinor), discount: '' };
  };

  return rows.map(row => {
    const updated = refreshed.get(row.product.id);
    if (!updated) {
      return customerChanged && (row.product.lastDealPrice != null || row.product.lastDealDate != null)
        ? { ...row, product: { ...row.product, lastDealPrice: null, lastDealDate: null } }
        : row;
    }
    if (!recalculatePrices) {
      const hasSource = Object.keys(row.sourceLineBySize).length > 0;
      if (hasSource || !tierChanged) {
        const shouldAutoFillEmpty = !hasSource
          && row.isGift !== true
          && row.pricingRule === 'UNIT_PRICE'
          && row.dealPrice.trim() === ''
          && isNonRetailCustomer(nextCustomer)
          && !isSp;
        const autoEmptyDeal = shouldAutoFillEmpty ? defaultDealPriceForProduct(updated, nextCustomer, isSp) : '';
        return {
          ...row,
          ...(autoEmptyDeal ? { dealPrice: autoEmptyDeal } : {}),
          product: {
            ...row.product,
            ...(updated.minimumPrice !== undefined ? { minimumPrice: updated.minimumPrice } : {}),
            ...(updated.wholesalePrices !== undefined ? { wholesalePrices: updated.wholesalePrices } : {}),
            ...(updated.customerPrice !== undefined ? { customerPrice: updated.customerPrice } : {}),
            ...(updated.priceFallbackToRetail !== undefined ? { priceFallbackToRetail: updated.priceFallbackToRetail } : {}),
            lastDealPrice: updated.lastDealPrice ?? null,
            lastDealDate: updated.lastDealDate ?? null,
          },
        };
      }
      return { ...freezeDiscountToUnitPrice(row), product: updated };
    }
    if (row.isGift === true) return { ...row, product: updated };
    const autoDeal = defaultDealPriceForProduct(updated, nextCustomer, isSp)
      || (!isNonRetailCustomer(nextCustomer) ? (updated.retailPrice ?? '') : '');
    return {
      ...row,
      product: updated,
      dealPrice: autoDeal,
      pricingRule: 'UNIT_PRICE' as const,
      discount: '',
      zeroConfirmed: false,
      sourceLineBySize: {},
    };
  });
}

export async function refreshCustomerProducts(
  rows: readonly SalesMatrixDraftRow[],
  reader: ReturnType<typeof createCurrentFormHttpReader>,
  context: CurrentFormLineContext,
  customerId: EntityId<'customer'>,
  scope: ReadScope,
  isCurrent: () => boolean,
  onAccessFailure: ((error: HttpQueryError) => void) | undefined,
): Promise<Map<string, CurrentFormProduct> | null> {
  const refreshed = new Map<string, CurrentFormProduct>();
  const targets = new Map<string, CurrentFormProduct>();
  for (const row of rows) targets.set(row.product.id, row.product);
  for (const [pid, prod] of targets.entries()) {
    try {
      for (let page = 1; page <= 20; page++) {
        const res = await reader.readProducts({ context, search: prod.code, page, pageSize: 20, customerId }, scope.signal);
        if (!isCurrent()) {
          return null;
        }
        const found = res.items.find(item => item.id === pid);
        if (found) { refreshed.set(pid, found); break; }
        if (res.items.length < 20 || BigInt(page * 20) >= res.exactTotal) break;
      }
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
        scope.dispose();
        onAccessFailure?.(err);
        return null;
      }
    }
  }
  return refreshed;
}
