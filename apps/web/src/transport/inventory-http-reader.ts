import type { InventoryReader, InventoryFilter, Selection } from '../inventory/contracts.ts';
import { createHttpJsonQuery, type HttpQueryOptions } from './http-query.ts';
import { candidatesResponse, inventoryResponse, inventoryViewResponse, inventoryTotalResponse } from './response-validation.ts';

function filterBody(filter: InventoryFilter) {
  return { products: filter.products.map(selection), categories: filter.categories.map(selection), warehouses: filter.warehouses.map(selection),
    suppliers: filter.suppliers.map(selection), fits: filter.fits.map(selection), seasons: filter.seasons.map(selection) };
}
function selection(value: Selection): Selection { return { id: value.id, label: value.label }; }
/** Required host injection, with no default endpoint, prefetch, cache or fixture branch. */
export function createInventoryHttpReader(options: HttpQueryOptions): InventoryReader {
  const http = createHttpJsonQuery(options);
  const matrixHttp = createHttpJsonQuery({ ...options, maxResponseBytes: options.maxResponseBytes ?? 32 * 1024 * 1024 });
  return Object.freeze({
    readInventory(read) {
      const { filter, page, pageSize } = read.parameters;
      // Explicit projection prevents extra client identity/role fields from becoming authorization.
      const body = { filter: filterBody(filter), page, pageSize };
      return matrixHttp.post('/inventory/query', body, read.signal, value => inventoryResponse(value, read.parameters));
    },
    readPage(read) {
      const { filter, page, pageSize } = read.parameters;
      return matrixHttp.post('/inventory/query', { filter: filterBody(filter), page, pageSize }, read.signal,
        value => inventoryViewResponse(value, read.parameters), 'page');
    },
    readTotal(read) {
      return http.post('/inventory/query', { filter: filterBody(read.parameters.filter) }, read.signal, inventoryTotalResponse, 'total');
    },
    readCandidates(read) {
      const { kind, search, page, pageSize, selectedIds, categoryIds } = read.parameters;
      return http.post('/inventory/candidates/query', { kind, search, page, pageSize, selectedIds: [...selectedIds], categoryIds: [...categoryIds] },
        read.signal, value => candidatesResponse(value, read.parameters));
    },
  } satisfies InventoryReader);
}
