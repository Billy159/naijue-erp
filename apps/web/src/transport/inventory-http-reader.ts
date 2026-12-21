import type { InventoryReader, InventoryFilter, Selection } from '../inventory/contracts.ts';
import { createHttpJsonQuery, type HttpQueryOptions } from './http-query.ts';
import { candidatesResponse, inventoryResponse, inventoryViewResponse, inventoryTotalResponse } from './response-validation.ts';

function filterBody(filter: InventoryFilter) {
  return { products: filter.products.map(selection), categories: filter.categories.map(selection), warehouses: filter.warehouses.map(selection),
    suppliers: filter.suppliers.map(selection), fits: filter.fits.map(selection), seasons: filter.seasons.map(selection),
    ...(filter.colors?.length ? { colors: filter.colors.map(selection) } : {}), ...(filter.years?.length ? { years: filter.years.map(selection) } : {}) };
}
function selection(value: Selection): Selection { return { id: value.id, label: value.label }; }
export function createInventoryHttpReader(options: HttpQueryOptions): InventoryReader {
  const http = createHttpJsonQuery(options);
  const matrixHttp = createHttpJsonQuery({ ...options, maxResponseBytes: options.maxResponseBytes ?? 32 * 1024 * 1024 });
  return Object.freeze({
    readInventory(read) {
      const { filter, page, pageSize } = read.parameters;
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
      const { kind, search, page, pageSize, selectedIds, categoryIds, productIds, includeDisabled } = read.parameters;
      return http.post('/inventory/candidates/query', { kind, search, page, pageSize, selectedIds: [...selectedIds], categoryIds: [...categoryIds], ...(productIds?.length ? { productIds: [...productIds] } : {}), ...(includeDisabled === true ? { includeDisabled: true } : {}) },
        read.signal, value => candidatesResponse(value, read.parameters));
    },
  } satisfies InventoryReader);
}
