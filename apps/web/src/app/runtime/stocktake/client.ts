import type {
  StocktakeBarcodeScanResult,
  StocktakeBookStockItem,
  StocktakeCommandResult,
  StocktakeDetailResponse,
  StocktakeListQuery,
  StocktakeListResponse,
  StocktakeProductPage,
  StocktakeReferences,
  StocktakeSaveDraftInput,
} from '../../../../../../packages/application/src/stocktake-ports.ts';
import { createHttpJsonQuery, type HttpQueryOptions } from '../../../transport/http-query.ts';

export function createStocktakeHttpClient(options: HttpQueryOptions) {
  const http = createHttpJsonQuery(options);
  const commandHttp = createHttpJsonQuery(options, 2 * 1024 * 1024);
  return Object.freeze({
    readReferences(signal?: AbortSignal): Promise<StocktakeReferences> {
      return http.post('/stocktakes/references/query', {}, signal ?? new AbortController().signal, v => v as StocktakeReferences);
    },
    readList(query: StocktakeListQuery, signal?: AbortSignal): Promise<StocktakeListResponse> {
      return http.post('/stocktakes/query', query, signal ?? new AbortController().signal, v => v as StocktakeListResponse);
    },
    readDetail(stocktakeId: string, signal?: AbortSignal): Promise<StocktakeDetailResponse> {
      return http.post('/stocktakes/detail/query', { stocktakeId }, signal ?? new AbortController().signal, v => v as StocktakeDetailResponse);
    },
    readProducts(
      query: { readonly warehouseId: string; readonly search: string; readonly page: number; readonly pageSize: number },
      signal?: AbortSignal,
    ): Promise<StocktakeProductPage> {
      return http.post('/stocktakes/products/query', query, signal ?? new AbortController().signal, v => v as StocktakeProductPage);
    },
    readBookStock(warehouseId: string, skuIds: readonly string[], signal?: AbortSignal): Promise<{ readonly items: readonly StocktakeBookStockItem[] }> {
      return http.post('/stocktakes/book-stock/query', { warehouseId, skuIds: [...new Set(skuIds)] }, signal ?? new AbortController().signal, v => v as { items: readonly StocktakeBookStockItem[] });
    },
    scanBarcode(warehouseId: string, barcode: string, signal?: AbortSignal): Promise<StocktakeBarcodeScanResult> {
      return http.post('/stocktakes/barcode/query', { warehouseId, barcode }, signal ?? new AbortController().signal, v => v as StocktakeBarcodeScanResult);
    },
    saveDraft(requestKey: string, expectedVersion: number | null, draft: StocktakeSaveDraftInput, signal?: AbortSignal): Promise<StocktakeCommandResult> {
      return commandHttp.post('/stocktakes/commands', { action: 'SAVE', requestKey, expectedVersion, draft }, signal ?? new AbortController().signal, v => v as StocktakeCommandResult);
    },
    transition(action: 'APPROVE' | 'UNAPPROVE' | 'VOID', requestKey: string, stocktakeId: string, expectedVersion: number, signal?: AbortSignal): Promise<StocktakeCommandResult> {
      return commandHttp.post('/stocktakes/commands', { action, requestKey, stocktakeId, expectedVersion }, signal ?? new AbortController().signal, v => v as StocktakeCommandResult);
    },
  });
}

export type StocktakeHttpClient = ReturnType<typeof createStocktakeHttpClient>;
