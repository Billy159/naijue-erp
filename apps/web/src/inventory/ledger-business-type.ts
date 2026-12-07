import type { InventoryLedgerBusinessType, InventoryLedgerEntry } from './ledger-contracts.ts';

export const ledgerBusinessTypeLabels: Readonly<Record<InventoryLedgerBusinessType, string>> = {
  BASELINE: '库存初始化 / 期初', TRANSFER_IN: '调拨入', TRANSFER_OUT: '调拨出',
  SALE: '销货出库', RETURN: '退货入库', EXCHANGE: '换货', PURCHASE_IN: '进货入库', PURCHASE_RETURN: '采购退货', STOCKTAKE_IN: '盘盈入库', STOCKTAKE_OUT: '盘亏出库', UNAPPROVE: '弃审', UNKNOWN: '未知类型',
};

export function ledgerBusinessTypeLabel(entry: InventoryLedgerEntry): string {
  if (entry.eventKind === 'UNAPPROVE') {
    if (entry.source.kind === 'TRANSFER') {
      return entry.source.endpoint === 'FROM' ? '调拨弃审（退回）' : '调拨弃审（扣回）';
    }
    if (entry.source.kind === 'SALES') return '销货单弃审';
    if (entry.source.kind === 'PURCHASE') return '进货单弃审';
    if (entry.source.kind === 'STOCKTAKE') return '盘点单弃审';
    return ledgerBusinessTypeLabels.UNAPPROVE;
  }
  return ledgerBusinessTypeLabels[entry.display?.businessType ?? 'UNKNOWN'];
}
