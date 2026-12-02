import type { InventoryLedgerPage, InventoryLedgerQuery } from '../../../../packages/application/src/inventory-ledger-query-contracts.ts';
import type { QueryRead } from '../loading/latest-query.ts';
import type { HttpQueryError } from '../transport/http-query.ts';

export type { InventoryLedgerBusinessType, InventoryLedgerCursor, InventoryLedgerEntry, InventoryLedgerFilter, InventoryLedgerPage, InventoryLedgerQuery } from '../../../../packages/application/src/inventory-ledger-query-contracts.ts';
export interface InventoryLedgerReader {
  readLedger(read: QueryRead<InventoryLedgerQuery>): Promise<InventoryLedgerPage>;
}
export interface InventoryLedgerCapability {
  readonly reader: InventoryLedgerReader;
  readonly onAccessFailure: (error: HttpQueryError) => void;
  readonly onOpenSource?: (entry: import('../../../../packages/application/src/inventory-ledger-query-contracts.ts').InventoryLedgerEntry) => boolean | Promise<boolean>;
}
