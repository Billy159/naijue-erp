import type { SalesHistoryEntry, SalesHistoryQuery, SalesQueryPageSize } from '../../../../packages/application/src/sales-query-ports.ts';
import { parseSalesHistoryQuery } from '../../../../packages/application/src/sales-query-validation.ts';
import type { HttpQueryOptions } from '../transport/http-query.ts';
import { createDocumentHistoryHttpReader } from '../transport/document-history-reader.ts';
import type { QueryRead } from '../loading/latest-query.ts';

export interface SalesHistoryPageDto {
  readonly salesId: string;
  readonly page: number;
  readonly pageSize: SalesQueryPageSize;
  readonly exactTotal: string;
  readonly items: readonly SalesHistoryEntry[];
}
export interface SalesHistoryReader {
  readHistory(read: QueryRead<SalesHistoryQuery>): Promise<SalesHistoryPageDto>;
}

export function createSalesHistoryHttpReader(options: HttpQueryOptions): SalesHistoryReader {
  return createDocumentHistoryHttpReader<'salesId', SalesQueryPageSize, SalesHistoryQuery>(options, {
    endpoint: '/sales/history/query',
    idKey: 'salesId',
    label: 'sales',
    parseQuery: parseSalesHistoryQuery,
  });
}
