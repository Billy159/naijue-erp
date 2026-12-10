import { createHttpJsonQuery, HttpQueryError, type HttpQueryOptions } from '../transport/http-query.ts';
import { cancelBody, resolveSameOriginBase } from '../transport/http-stream.ts';
import { createPartyHttpClient } from '../parties/http-client.ts';
import type { PartyPageSize } from '../parties/contracts.ts';
import type {
  PurchaseCommandResultDto, PurchaseDetailDto, PurchaseFilterDraft, PurchaseHistoryPageDto,
  PurchaseListPageDto, PurchaseProductDefaultDto, PurchaseResponsibleStaffPageDto, PurchaseSaveInput,
  PurchaseSupplierCandidateDto, PurchaseTotalsDto, PurchaseWarehousePageDto,
} from './contracts.ts';

function serializeFilter(f: PurchaseFilterDraft) {
  return {
    startDate: f.startDate, endDate: f.endDate,
    businessTypes: [...f.businessTypes], statuses: [...f.statuses],
    supplierIds: f.suppliers.map(s => s.id), warehouseIds: f.warehouses.map(w => w.id),
    productIds: f.products.map(p => p.id),
    responsibleStaffId: f.responsible?.id ?? null,
    keyword: f.keyword.trim() || null,
  };
}

export function createPurchaseHttpClient(options: HttpQueryOptions) {
  const http = createHttpJsonQuery(options);
  const commandHttp = createHttpJsonQuery(options, 512 * 1024);
  const parties = createPartyHttpClient(options);
  const base = resolveSameOriginBase(options.origin, options.basePath, {
    originMessage: 'An explicit HTTP application origin is required.',
    clientMessage: 'An explicit same-origin HTTP application origin and basePath are required.',
  });
  return Object.freeze({
    readList(filter: PurchaseFilterDraft, page: number, pageSize: number, signal: AbortSignal): Promise<PurchaseListPageDto> {
      return http.post('/purchases/query', { filter: serializeFilter(filter), page, pageSize }, signal, v => v as PurchaseListPageDto);
    },
    readTotals(filter: PurchaseFilterDraft, signal: AbortSignal): Promise<PurchaseTotalsDto> {
      return http.post('/purchases/totals/query', { filter: serializeFilter(filter) }, signal, v => v as PurchaseTotalsDto);
    },
    readDetail(purchaseId: string, signal: AbortSignal): Promise<PurchaseDetailDto> {
      return http.post('/purchases/detail/query', { purchaseId }, signal, v => v as PurchaseDetailDto);
    },
    readHistory(purchaseId: string, page: number, pageSize: number, signal: AbortSignal): Promise<PurchaseHistoryPageDto> {
      return http.post('/purchases/history/query', { purchaseId, page, pageSize }, signal, v => v as PurchaseHistoryPageDto);
    },
    readWarehouses(search: string, page: number, pageSize: number, signal: AbortSignal): Promise<PurchaseWarehousePageDto> {
      return http.post('/purchases/warehouses/query', { search, selectedIds: [], page, pageSize }, signal, v => v as PurchaseWarehousePageDto);
    },
    readResponsibleStaff(search: string, page: number, pageSize: number, signal: AbortSignal): Promise<PurchaseResponsibleStaffPageDto> {
      return http.post('/purchases/responsible-staff/query', { search, page, pageSize }, signal, v => v as PurchaseResponsibleStaffPageDto);
    },
    async readSuppliers(search: string, page: number, pageSize: number, signal: AbortSignal): Promise<{ readonly items: readonly PurchaseSupplierCandidateDto[]; readonly total: number }> {
      const normalizedSize: PartyPageSize = pageSize >= 100 ? 100 : pageSize >= 50 ? 50 : 20;
      const res = await parties.candidates('SUPPLIER', { search: search.trim(), page, pageSize: normalizedSize }, signal);
      return { items: res.items.map(item => ({ ...item, enabled: true })), total: res.total };
    },
    readProductDefaults(productIds: readonly string[], signal: AbortSignal): Promise<{ readonly items: readonly PurchaseProductDefaultDto[] }> {
      return http.post('/purchases/product-defaults/query', { productIds: [...new Set(productIds)] }, signal, v => v as { items: PurchaseProductDefaultDto[] });
    },
    save(requestKey: string, input: PurchaseSaveInput, signal: AbortSignal): Promise<PurchaseCommandResultDto> {
      return commandHttp.post('/purchases/commands', {
        action: 'SAVE', requestKey, expectedVersion: input.expectedVersion,
        proposal: {
          purchaseId: input.purchaseId, businessDate: input.businessDate, businessType: input.businessType,
          supplierId: input.supplierId, warehouseId: input.warehouseId,
          ...(input.responsibleStaffId !== undefined ? { responsibleStaffId: input.responsibleStaffId } : {}),
          note: input.note, lines: input.lines,
        },
      }, signal, v => v as PurchaseCommandResultDto);
    },
    transition(action: 'APPROVE' | 'UNAPPROVE' | 'VOID', requestKey: string, purchaseId: string, expectedVersion: number, signal: AbortSignal): Promise<PurchaseCommandResultDto> {
      return commandHttp.post('/purchases/commands', { action, requestKey, purchaseId, expectedVersion }, signal, v => v as PurchaseCommandResultDto);
    },
    async readReceipt(requestKey: string, signal: AbortSignal): Promise<PurchaseCommandResultDto | null> {
      const response = await options.fetch(`${base}/purchases/receipts/${encodeURIComponent(requestKey)}`, {
        method: 'GET', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store',
        redirect: 'error', headers: { Accept: 'application/json' }, signal,
      });
      if (response.status === 404) { await cancelBody(response); return null; }
      if (response.status === 401) { await cancelBody(response); throw new HttpQueryError('unauthenticated', 'UNAUTHENTICATED', 401); }
      if (response.status === 403) { await cancelBody(response); throw new HttpQueryError('forbidden', 'FORBIDDEN', 403); }
      if (response.status !== 200) { await cancelBody(response); throw new HttpQueryError('unavailable', 'RECEIPT_UNAVAILABLE', response.status); }
      const payload = await response.json() as { readonly result?: PurchaseCommandResultDto };
      if (!payload?.result?.purchaseId) throw new HttpQueryError('malformed-response', 'INVALID_RECEIPT', 200);
      return payload.result;
    },
  });
}
export type PurchaseHttpClient = ReturnType<typeof createPurchaseHttpClient>;
