import type { TransferHistoryEntry, TransferHistoryQuery } from '../../../../packages/application/src/transfer-query-ports.ts';
import { parseTransferHistoryQuery } from '../../../../packages/application/src/transfer-query-validation.ts';
import type { HttpQueryOptions } from '../transport/http-query.ts';
import { createDocumentHistoryHttpReader } from '../transport/document-history-reader.ts';
import type { QueryRead } from '../loading/latest-query.ts';

export interface TransferHistoryPageDto {
  readonly transferId: string;
  readonly page: number;
  readonly pageSize: number;
  readonly exactTotal: string;
  readonly items: readonly TransferHistoryEntry[];
}
export interface TransferHistoryReader {
  readHistory(read: QueryRead<TransferHistoryQuery>): Promise<TransferHistoryPageDto>;
}

export function createTransferHistoryHttpReader(options: HttpQueryOptions): TransferHistoryReader {
  return createDocumentHistoryHttpReader<'transferId', number, TransferHistoryQuery>(options, {
    endpoint: '/transfers/history/query',
    idKey: 'transferId',
    label: 'transfer',
    parseQuery: parseTransferHistoryQuery,
  });
}
