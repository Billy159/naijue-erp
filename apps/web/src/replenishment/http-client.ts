import type { ReplenishmentConfigDto, ReplenishmentCreateInput, ReplenishmentListFilter, ReplenishmentListPageDto, ReplenishmentOrderDetailDto, ReplenishmentProductStockDto, ReplenishmentPublicOrderDetailDto, ReplenishmentStoreOption, ReplenishmentTrackingResultDto } from '../../../../packages/application/src/replenishment-contracts.ts';
import { HttpQueryError, type HttpQueryOptions } from '../transport/http-query.ts';
import { resolveSameOriginBase } from '../transport/http-stream.ts';

export class ReplenishmentHttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status: number, code = 'HTTP_ERROR') {
    super(message);
    this.name = 'ReplenishmentHttpError';
    this.status = status;
    this.code = code;
  }
}

async function parseJson<T>(res: Response): Promise<T> {
  if (res.status === 401) throw new HttpQueryError('unauthenticated', 'UNAUTHENTICATED', 401);
  if (res.status === 403) throw new HttpQueryError('forbidden', 'FORBIDDEN', 403);
  const text = await res.text(); let data: unknown = null; try { data = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) {
    const errObj = (data as { error?: { message?: string; code?: string } } | null)?.error;
    throw new ReplenishmentHttpError(errObj?.message ?? `请求失败（${res.status}）`, res.status, errObj?.code ?? 'HTTP_ERROR');
  }
  return data as T;
}

export function createReplenishmentHttpClient(options: HttpQueryOptions) {
  const base = resolveSameOriginBase(options.origin, options.basePath, { originMessage: 'Explicit origin required.', clientMessage: 'Explicit same-origin required.' });
  const get = async <T>(path: string, signal?: AbortSignal) => parseJson<T>(await options.fetch(`${base}${path}`, { method: 'GET', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) }));
  const post = async <T>(path: string, body: unknown, signal?: AbortSignal, keepalive = false) => parseJson<T>(await options.fetch(`${base}${path}`, { method: 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}), ...(keepalive ? { keepalive: true } : {}) }));
  return Object.freeze({
    listStores: (signal?: AbortSignal) => get<{ readonly stores: readonly ReplenishmentStoreOption[] }>('/replenishment/stores', signal),
    searchProductStock: (q: string, signal?: AbortSignal) => get<{ readonly items: readonly ReplenishmentProductStockDto[] }>(`/replenishment/product-stock?q=${encodeURIComponent(q)}`, signal),
    listOrders: (f: ReplenishmentListFilter, signal?: AbortSignal) => {
      const qs = new URLSearchParams();
      if (f.startDate) qs.set('startDate', f.startDate); if (f.endDate) qs.set('endDate', f.endDate);
      if (f.status && f.status !== 'ALL') qs.set('status', f.status); if (f.hallId) qs.set('hallId', f.hallId);
      if (f.productId) qs.set('productId', f.productId);
      if (f.keyword?.trim()) qs.set('keyword', f.keyword.trim());
      qs.set('page', String(f.page ?? 1)); qs.set('pageSize', String(f.pageSize ?? 20));
      return get<ReplenishmentListPageDto>(`/replenishment/list?${qs.toString()}`, signal);
    },
    getDetail: (id: string, signal?: AbortSignal) => get<{ readonly order: ReplenishmentOrderDetailDto }>(`/replenishment/detail/${encodeURIComponent(id)}`, signal),
    createOrder: (input: Omit<ReplenishmentCreateInput, 'source'>, signal?: AbortSignal) => post<{ readonly order: ReplenishmentOrderDetailDto }>('/replenishment/create', input, signal),
    withdrawOrder: (id: string, signal?: AbortSignal) => post<{ readonly order: ReplenishmentOrderDetailDto }>(`/replenishment/${encodeURIComponent(id)}/withdraw`, {}, signal),
    deleteOrder: (id: string, signal?: AbortSignal) => post<{ readonly deleted: { readonly id: string; readonly number: string } }>(`/replenishment/${encodeURIComponent(id)}/delete`, {}, signal),
    shipOrders: (orderIds: readonly string[], trackings: readonly string[], expectedStatus?: 'PENDING' | 'COMPLETED', signal?: AbortSignal, expectedTrackingNos?: readonly string[], expectedUpdatedAtById?: Readonly<Record<string, string>>) => post<{ readonly updatedCount: number }>('/replenishment/ship', { orderIds, trackings, ...(expectedStatus ? { expectedStatus } : {}), ...(expectedTrackingNos !== undefined ? { expectedTrackingNos } : {}), ...(expectedUpdatedAtById && Object.keys(expectedUpdatedAtById).length ? { expectedUpdatedAtById } : {}) }, signal),
    revertOrder: (id: string, signal?: AbortSignal, expectedTrackingNos?: readonly string[], expectedUpdatedAt?: string) => post<{ readonly ok: boolean }>(`/replenishment/${encodeURIComponent(id)}/revert`, { ...(expectedTrackingNos !== undefined ? { expectedTrackingNos } : {}), ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}) }, signal),
    createTransfer: (id: string, body: { readonly requestKey: string; readonly lines: readonly { readonly skuId: string; readonly quantity: number }[] }) => post<{ readonly transferId: string; readonly reused: boolean }>(`/replenishment/${encodeURIComponent(id)}/create-transfer`, body),
    markPrinted: (id: string, signal?: AbortSignal, mode?: 'claim' | 'confirm' | 'release', expectedClaimedAt?: string, keepalive = false) => post<{ readonly printCount: number; readonly printedAt: string; readonly claimedAt?: string }>(`/replenishment/${encodeURIComponent(id)}/mark-printed`, mode ? { mode, ...(expectedClaimedAt ? { expectedClaimedAt } : {}) } : {}, signal, keepalive),
    queryTracking: (no: string, signal?: AbortSignal) => get<ReplenishmentTrackingResultDto>(`/replenishment/tracking/${encodeURIComponent(no)}`, signal),
    getConfig: (signal?: AbortSignal) => get<{ readonly config: ReplenishmentConfigDto }>('/replenishment/config', signal),
    updateConfig: (patch: { readonly printWindowStart?: string; readonly printWindowEnd?: string; readonly bufferMinutes?: number; readonly sfSenderPhoneLast4?: string }, signal?: AbortSignal) => post<{ readonly config: ReplenishmentConfigDto }>('/replenishment/config', patch, signal),
  });
}
export type ReplenishmentHttpClient = ReturnType<typeof createReplenishmentHttpClient>;

export function createPublicReplenishmentClient(token: string) {
  const prefix = `/api/replenishment/public/${encodeURIComponent(token)}`;
  const req = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(`${prefix}${path}`, { mode: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) }, ...init });
    const text = await res.text(); let data: unknown = null; try { data = text ? JSON.parse(text) : null; } catch {}
    if (!res.ok) {
      const errObj = (data as { error?: { message?: string; code?: string } } | null)?.error;
      throw new ReplenishmentHttpError(errObj?.message ?? `请求失败（${res.status}）`, res.status, errObj?.code ?? 'HTTP_ERROR');
    }
    return data as T;
  };
  return Object.freeze({
    listStores: () => req<{ readonly stores: readonly ReplenishmentStoreOption[] }>('/stores'),
    searchProductStock: (q: string, signal?: AbortSignal) => req<{ readonly items: readonly ReplenishmentProductStockDto[] }>(`/product-stock?q=${encodeURIComponent(q)}`, signal ? { signal } : undefined),
    listOrders: (hallId: string) => req<ReplenishmentListPageDto>(`/orders?hallId=${encodeURIComponent(hallId)}`),
    getOrderDetail: (id: string, hallId: string) => req<{ readonly order: ReplenishmentPublicOrderDetailDto }>(`/orders/${encodeURIComponent(id)}?hallId=${encodeURIComponent(hallId)}`),
    createOrder: (input: { readonly hallId: string; readonly authorName: string; readonly note: string; readonly clientRequestKey?: string; readonly items: readonly { readonly skuId: string; readonly quantity: number }[] }) => req<{ readonly order: ReplenishmentOrderDetailDto }>('/orders', { method: 'POST', body: JSON.stringify(input) }),
    withdrawOrder: (id: string, hallId: string) => req<{ readonly order: ReplenishmentOrderDetailDto }>(`/orders/${encodeURIComponent(id)}/withdraw`, { method: 'POST', body: JSON.stringify({ hallId }) }),
    queryTracking: (no: string) => req<ReplenishmentTrackingResultDto>(`/tracking/${encodeURIComponent(no)}`),
  });
}
export type PublicReplenishmentClient = ReturnType<typeof createPublicReplenishmentClient>;
