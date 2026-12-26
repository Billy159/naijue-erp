import type { InventoryLedgerPage, InventoryLedgerQuery } from '../../../../packages/application/src/inventory-ledger-query-contracts.ts';
import type { QueryRead } from '../loading/latest-query.ts';

export type { InventoryLedgerBusinessType, InventoryLedgerCursor, InventoryLedgerEntry, InventoryLedgerFilter, InventoryLedgerPage, InventoryLedgerQuery } from '../../../../packages/application/src/inventory-ledger-query-contracts.ts';
export interface InventoryLedgerReader {
  readLedger(read: QueryRead<InventoryLedgerQuery>): Promise<InventoryLedgerPage>;
}
