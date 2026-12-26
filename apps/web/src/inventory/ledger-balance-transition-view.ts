import type { InventoryLedgerBalanceTransition } from '../../../../packages/application/src/inventory-ledger-balance-transition.ts';
import { formatQuantity } from './model.ts';

export function ledgerBalanceTransitionView(transition: InventoryLedgerBalanceTransition): { readonly text: string; readonly title: string } {
  if (transition.state === 'KNOWN') return Object.freeze({
    text: `${formatQuantity(transition.before)} → ${formatQuantity(transition.after)}`,
    title: '本条流水已保存的变化前后库存',
  });
  if (transition.state === 'UNKNOWN') return Object.freeze({ text: '未知 → 未知', title: '未保存本条流水的变化前后库存' });
  throw new TypeError('Invalid inventory ledger balance transition view');
}

export function unrecordedLedgerBalance(eventKind: string, sourceKind: string) {
  return eventKind === 'CUTOFF_BASELINE' && sourceKind === 'CUTOFF_BASELINE'
    ? { text: '历史期初导入', title: '切账时导入的期初库存' }
    : { text: '未记前后结存', title: '切账前或历史导入单据未逐笔记录前后结存' };
}
