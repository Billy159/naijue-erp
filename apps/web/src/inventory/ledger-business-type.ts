import type { InventoryLedgerBusinessType, InventoryLedgerEntry } from './ledger-contracts.ts';

export const ledgerBusinessTypeLabels: Readonly<Record<InventoryLedgerBusinessType, string>> = {
  BASELINE: '库存初始化 / 期初', TRANSFER_IN: '调拨入', TRANSFER_OUT: '调拨出',
  SALE: '销货出库', RETURN: '退货入库', EXCHANGE: '换货', UNAPPROVE: '弃审', UNKNOWN: '未知类型',
};

export function ledgerBusinessTypeLabel(entry: InventoryLedgerEntry): string {
  // Use the action even for a previously fetched legacy row. The signs and
  // before/after values are displayed separately from the original endpoints.
  if (entry.eventKind === 'UNAPPROVE') {
    if (entry.source.kind === 'TRANSFER') {
      return entry.source.endpoint === 'FROM' ? '调拨弃审（退回）' : '调拨弃审（扣回）';
    }
    if (entry.source.kind === 'SALES') return '销货单弃审';
    return ledgerBusinessTypeLabels.UNAPPROVE;
  }
  return ledgerBusinessTypeLabels[entry.display?.businessType ?? 'UNKNOWN'];
}
