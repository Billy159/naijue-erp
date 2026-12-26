import { httpErrorMessage, httpStatusCode, readResponseText, readTransport } from '../transport/http-error-message.ts';
import type { ReplenishmentConfigDto, ReplenishmentCreateInput, ReplenishmentListFilter, ReplenishmentListPageDto, ReplenishmentOrderDetailDto, ReplenishmentProductStockDto, ReplenishmentStoreOption, ReplenishmentTrackingResultDto } from '../../../../packages/application/src/replenishment-contracts.ts';
import { HttpQueryError, type HttpQueryOptions } from '../transport/http-query.ts';
import { resolveSameOriginBase } from '../transport/http-stream.ts';
import { createPublicReplenishmentClient, ReplenishmentHttpError, type PublicReplenishmentClient } from './public-http-client.ts';

export { createPublicReplenishmentClient, ReplenishmentHttpError, type PublicReplenishmentClient };

async function parseJson<T>(res: Response): Promise<T> {
  const text = await readResponseText(res); let data: unknown = null; try { data = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      const error = res.status === 401
        ? new HttpQueryError('unauthenticated', 'UNAUTHENTICATED', 401)
        : new HttpQueryError('forbidden', 'FORBIDDEN', 403);
      error.message = httpErrorMessage(res.status, data);
      throw error;
    }
    const errObj = (data as { error?: { message?: string; code?: string } } | null)?.error;
    throw new ReplenishmentHttpError(httpErrorMessage(res.status, data), res.status, errObj?.code ?? httpStatusCode(res.status));
  }
  return data as T;
}

export const replenishmentChanged = 'replenishment:changed';

export function createReplenishmentHttpClient(options: HttpQueryOptions) {
  const base = resolveSameOriginBase(options.origin, options.basePath, { originMessage: '缺少服务地址，请检查配置。', clientMessage: '服务地址与当前页面不一致，请检查配置。' });
  const get = async <T>(path: string, signal?: AbortSignal) => parseJson<T>(await readTransport(() => options.fetch(`${base}${path}`, { method: 'GET', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) })));
  const post = async <T>(path: string, body: unknown, signal?: AbortSignal, keepalive = false) => parseJson<T>(await readTransport(() => options.fetch(`${base}${path}`, { method: 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}), ...(keepalive ? { keepalive: true } : {}) }))).then(result => {
    if (typeof window !== 'undefined' && (!path.endsWith('/mark-printed') || (body as { mode?: string }).mode === 'confirm')) {
      window.dispatchEvent(new Event(replenishmentChanged));
    }
    return result;
  });
  return Object.freeze({
    reminders: (signal: AbortSignal) => get<{ pending: number; unprinted: number }>('/replenishment/reminders', signal),
    listStores: (signal?: AbortSignal) => get<{ readonly stores: readonly ReplenishmentStoreOption[] }>('/replenishment/stores', signal),
    searchProductStock: (q: string, signal?: AbortSignal, hallId?: string | null) => get<{ readonly items: readonly ReplenishmentProductStockDto[] }>(`/replenishment/product-stock?q=${encodeURIComponent(q)}${hallId ? `&hallId=${encodeURIComponent(hallId)}` : ''}`, signal),
    listOrders: (f: ReplenishmentListFilter, signal?: AbortSignal) => {
      const qs = new URLSearchParams();
      if (f.startDate) qs.set('startDate', f.startDate); if (f.endDate) qs.set('endDate', f.endDate);
      if (f.status && f.status !== 'ALL') qs.set('status', f.status); if (f.hallId) qs.set('hallId', f.hallId);
      if (f.unprintedOnly) qs.set('unprintedOnly', '1');
      if (f.productId) qs.set('productId', f.productId);
      if (f.keyword?.trim()) qs.set('keyword', f.keyword.trim());
      qs.set('page', String(f.page ?? 1)); qs.set('pageSize', String(f.pageSize ?? 20));
      return get<ReplenishmentListPageDto>(`/replenishment/list?${qs.toString()}`, signal);
    },
    getDetail: (id: string, signal?: AbortSignal) => get<{ readonly order: ReplenishmentOrderDetailDto }>(`/replenishment/detail/${encodeURIComponent(id)}`, signal),
    createOrder: (input: Omit<ReplenishmentCreateInput, 'source'>, signal?: AbortSignal) => post<{ readonly order: ReplenishmentOrderDetailDto }>('/replenishment/create', input, signal),
    updateOrder: (id: string, input: import('../../../../packages/application/src/replenishment-contracts.ts').ReplenishmentUpdateInput, signal?: AbortSignal) => post<{ readonly order: ReplenishmentOrderDetailDto }>(`/replenishment/${encodeURIComponent(id)}/update`, input, signal),
    withdrawOrder: (id: string, signal?: AbortSignal) => post<{ readonly order: ReplenishmentOrderDetailDto }>(`/replenishment/${encodeURIComponent(id)}/withdraw`, {}, signal),
    deleteOrder: (id: string, signal?: AbortSignal) => post<{ readonly deleted: { readonly id: string; readonly number: string } }>(`/replenishment/${encodeURIComponent(id)}/delete`, {}, signal),
    shipOrders: (orderIds: readonly string[], trackings: readonly string[], expectedStatus?: 'PENDING' | 'COMPLETED', signal?: AbortSignal, expectedTrackingNos?: readonly string[], expectedUpdatedAtById?: Readonly<Record<string, string>>) => post<{ readonly updatedCount: number }>('/replenishment/ship', { orderIds, trackings, ...(expectedStatus ? { expectedStatus } : {}), ...(expectedTrackingNos !== undefined ? { expectedTrackingNos } : {}), ...(expectedUpdatedAtById && Object.keys(expectedUpdatedAtById).length ? { expectedUpdatedAtById } : {}) }, signal),
    revertOrder: (id: string, signal?: AbortSignal, expectedTrackingNos?: readonly string[], expectedUpdatedAt?: string) => post<{ readonly ok: boolean }>(`/replenishment/${encodeURIComponent(id)}/revert`, { ...(expectedTrackingNos !== undefined ? { expectedTrackingNos } : {}), ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}) }, signal),
    markPrinted: (id: string, signal?: AbortSignal, mode?: 'claim' | 'confirm' | 'release', expectedClaimedAt?: string, keepalive = false) => post<{ readonly printCount: number; readonly printedAt: string; readonly claimedAt?: string }>(`/replenishment/${encodeURIComponent(id)}/mark-printed`, mode ? { mode, ...(expectedClaimedAt ? { expectedClaimedAt } : {}) } : {}, signal, keepalive),
    queryTracking: (no: string, signal?: AbortSignal) => get<ReplenishmentTrackingResultDto>(`/replenishment/tracking/${encodeURIComponent(no)}`, signal),
    getConfig: (signal?: AbortSignal) => get<{ readonly config: ReplenishmentConfigDto }>('/replenishment/config', signal),
    updateConfig: (patch: { readonly bufferMinutes?: number; readonly sfSenderPhoneLast4?: string }, signal?: AbortSignal) => post<{ readonly config: ReplenishmentConfigDto }>('/replenishment/config', patch, signal),
  });
}
export type ReplenishmentHttpClient = ReturnType<typeof createReplenishmentHttpClient>;
