import type { CurrentSalesReferenceItem } from '../../../../../../packages/application/src/current-form-ports.ts';
import { type SalesMatrixDraft } from './sales-matrix-operations.ts';
import {
  computeSalesMatrixMoney,
  formatMinorToYuan,
  isExplicitZeroSettlementRow,
  isNonRetailCustomer,
  parseYuanToMinor,
} from './sales-v2-core.ts';

export function syncAutoSettlements(draft: SalesMatrixDraft, lastCustomerTier: string | null, manualSettlementKeys: ReadonlySet<string>): SalesMatrixDraft {
  if (draft.settlements.length === 0) return draft;
  if (
    isNonRetailCustomer(draft.customer)
    || (draft.customer === null && lastCustomerTier !== null && lastCustomerTier !== 'retail_price')
  ) {
    return draft;
  }
  const autoRows = draft.settlements.filter(row => !manualSettlementKeys.has(row.key));
  if (autoRows.length !== 1) return draft;
  const autoRow = autoRows[0]!;
  const money = computeSalesMatrixMoney({
    businessType: draft.businessType,
    orderDiscount: draft.orderDiscount,
    rows: draft.rows.map(r => ({ ...r, key: r.id })),
    settlements: draft.settlements,
    settlementFactsMissing: draft.settlementFactsMissing,
    preservesHistoricalSale: Boolean(draft.historicalSaleOrigin),
  });
  if (!money) return draft;
  let otherSettled = 0n;
  for (const row of draft.settlements) {
    if (row.key === autoRow.key) continue;
    if (isExplicitZeroSettlementRow(row)) continue;
    const amt = parseYuanToMinor(row.amount);
    if (amt === null) return draft;
    otherSettled += (row.direction === 'RECEIVE' ? 1n : -1n) * amt;
  }
  const remaining = money.netDueMinor - otherSettled;
  if (remaining === 0n && autoRow.amount === '') return draft;
  if (draft.settlements.length > 1) {
    const expectedDirection: 'RECEIVE' | 'REFUND' = money.netDueMinor < 0n ? 'REFUND' : 'RECEIVE';
    if (autoRow.direction !== expectedDirection) return draft;
    if ((remaining < 0n && expectedDirection === 'RECEIVE') || (remaining > 0n && expectedDirection === 'REFUND')) return draft;
  }
  const direction: 'RECEIVE' | 'REFUND' = draft.settlements.length > 1
    ? autoRow.direction
    : (remaining < 0n || (remaining === 0n && draft.businessType === 'RETURN') ? 'REFUND' : 'RECEIVE');
  if (autoRow.direction === direction) return draft;
  return {
    ...draft,
    settlements: draft.settlements.map(row => (row.key === autoRow.key ? { ...row, direction } : row)),
  };
}

export function isCreditZeroDraft(draft: SalesMatrixDraft): boolean {
  return isNonRetailCustomer(draft.customer)
    && !draft.isCutoffHistory
    && draft.settlements.length === 1
    && !draft.settlements[0]!.method
    && !draft.settlements[0]!.account
    && isExplicitZeroSettlementRow(draft.settlements[0]!);
}

export function appendSettlement(
  draft: SalesMatrixDraft, manualSettlementKeys: Set<string>, nextKey: () => string,
): SalesMatrixDraft | string {
  if (draft.settlements.length >= 3) {
    return '最多添加 3 笔收退款，原输入已保留。';
  }
  let existingSettled = 0n;
  for (const row of draft.settlements) {
    if (isExplicitZeroSettlementRow(row)) continue;
    const amt = parseYuanToMinor(row.amount);
    if (amt === null) {
      return '请先为已有收退款行填写有效金额，再添加下一笔。';
    }
    existingSettled += (row.direction === 'RECEIVE' ? 1n : -1n) * amt;
  }
  const money = computeSalesMatrixMoney({
    businessType: draft.businessType,
    orderDiscount: draft.orderDiscount,
    rows: draft.rows.map(r => ({ ...r, key: r.id })),
    settlements: draft.settlements,
    settlementFactsMissing: draft.settlementFactsMissing,
    preservesHistoricalSale: Boolean(draft.historicalSaleOrigin),
  });
  const remaining = money ? money.netDueMinor - existingSettled : null;
  const expectedDirection: 'RECEIVE' | 'REFUND' = (money && money.netDueMinor < 0n) || draft.businessType === 'RETURN' ? 'REFUND' : 'RECEIVE';
  const overshot = remaining !== null && ((remaining < 0n && expectedDirection === 'RECEIVE') || (remaining > 0n && expectedDirection === 'REFUND'));
  const singleAutoBalanced = draft.settlements.length === 1 && !manualSettlementKeys.has(draft.settlements[0]!.key) && remaining === 0n;
  if (!singleAutoBalanced) {
    for (const row of draft.settlements) manualSettlementKeys.add(row.key);
  }
  const autoFill = remaining !== null && remaining !== 0n && !overshot;
  const key = nextKey();
  if (singleAutoBalanced || overshot) manualSettlementKeys.add(key);
  return {
    ...draft,
    settlements: [
      ...draft.settlements,
      {
        key,
        method: null,
        account: null,
        direction: autoFill && remaining! < 0n ? 'REFUND' : expectedDirection,
        amount: autoFill ? formatMinorToYuan(remaining! < 0n ? -remaining! : remaining!) : '',
      },
    ],
  };
}

export function customerSettlements(
  rows: SalesMatrixDraft['settlements'],
  nextCustomer: CurrentSalesReferenceItem,
  defaultAutoSettlementKey: string | null,
  manualSettlementKeys: Set<string>,
  savedSettlementKeys: ReadonlySet<string>,
  clearDefault: () => void,
  clearManual: () => void,
): SalesMatrixDraft['settlements'] {
  if (isNonRetailCustomer(nextCustomer)) {
    const onlyUntouchedAuto = rows.length === 1
      && rows[0]!.key === defaultAutoSettlementKey
      && !manualSettlementKeys.has(rows[0]!.key)
      && !savedSettlementKeys.has(rows[0]!.key);
    if (onlyUntouchedAuto) {
      clearDefault();
      return [];
    }
    return rows;
  }
  const onlyCreditZero = rows.length === 1
    && !rows[0]!.method
    && !rows[0]!.account
    && isExplicitZeroSettlementRow(rows[0]!);
  if (onlyCreditZero) {
    manualSettlementKeys.delete(rows[0]!.key);
    clearManual();
    return [];
  }
  return rows;
}
