import { httpErrorMessage, httpStatusCode, readResponseText, readTransport } from '../transport/http-error-message.ts';
import type {
  ReplenishmentListPageDto,
  ReplenishmentOrderDetailDto,
  ReplenishmentProductStockDto,
  ReplenishmentPublicOrderDetailDto,
  ReplenishmentStoreOption,
  ReplenishmentTrackingResultDto,
  ReplenishmentUpdateInput,
} from '../../../../packages/application/src/replenishment-contracts.ts';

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

type PrefetchOutcome = { readonly ok: true; readonly r: Response } | { readonly ok: false; readonly e: unknown };

interface ReplenishPrefetchBag {
  readonly token?: string | undefined;
  stores?: Promise<PrefetchOutcome> | undefined;
  ordersHallId?: string | undefined;
  orders?: Promise<PrefetchOutcome> | undefined;
}

declare global {
  interface Window {
    __njReplenishPrefetch?: ReplenishPrefetchBag | undefined;
  }
}

async function decodePublicResponse<T>(res: Response): Promise<T> {
  const text = await readResponseText(res);
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) {
    const errObj = (data as { error?: { message?: string; code?: string } } | null)?.error;
    throw new ReplenishmentHttpError(httpErrorMessage(res.status, data), res.status, errObj?.code ?? httpStatusCode(res.status));
  }
  return data as T;
}

function takePrefetchedResponse(token: string, kind: 'stores' | 'orders', hallId?: string): Promise<PrefetchOutcome> | null {
  if (typeof window === 'undefined') return null;
  const bag = window.__njReplenishPrefetch;
  if (!bag || bag.token !== token) return null;
  if (kind === 'stores' && bag.stores) {
    const promise = bag.stores;
    delete bag.stores;
    return promise;
  }
  if (kind === 'orders' && bag.orders) {
    const promise = bag.orders;
    const matched = Boolean(hallId && bag.ordersHallId === hallId);
    delete bag.orders;
    delete bag.ordersHallId;
    return matched ? promise : null;
  }
  return null;
}

export function createPublicReplenishmentClient(token: string) {
  const prefix = `/api/replenishment/public/${encodeURIComponent(token)}`;
  const req = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const res = await readTransport(() => fetch(`${prefix}${path}`, {
      mode: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
      ...init,
    }));
    return decodePublicResponse<T>(res);
  };
  const reqWithPrefetch = async <T>(
    path: string,
    kind: 'stores' | 'orders',
    hallId?: string,
  ): Promise<T> => {
    const prefetched = takePrefetchedResponse(token, kind, hallId);
    if (prefetched) {
      const outcome = await readTransport(() => prefetched.then(result => {
        if (!result.ok) throw result.e;
        return result.r;
      }));
      return decodePublicResponse<T>(outcome);
    }
    return req<T>(path);
  };
  return Object.freeze({
    listStores: () => reqWithPrefetch<{ readonly stores: readonly ReplenishmentStoreOption[] }>('/stores', 'stores'),
    searchProductStock: (q: string, signal?: AbortSignal, hallId?: string | null) =>
      req<{ readonly items: readonly ReplenishmentProductStockDto[] }>(
        `/product-stock?q=${encodeURIComponent(q)}${hallId ? `&hallId=${encodeURIComponent(hallId)}` : ''}`,
        signal ? { signal } : undefined,
      ),
    listOrders: (hallId: string) =>
      reqWithPrefetch<ReplenishmentListPageDto>(`/orders?hallId=${encodeURIComponent(hallId)}`, 'orders', hallId),
    getOrderDetail: (id: string, hallId: string) =>
      req<{ readonly order: ReplenishmentPublicOrderDetailDto }>(
        `/orders/${encodeURIComponent(id)}?hallId=${encodeURIComponent(hallId)}`,
      ),
    createOrder: (input: {
      readonly hallId: string;
      readonly authorName: string;
      readonly note: string;
      readonly clientRequestKey?: string;
      readonly items: readonly { readonly skuId: string; readonly quantity: number }[];
    }) => req<{ readonly order: ReplenishmentOrderDetailDto }>('/orders', { method: 'POST', body: JSON.stringify(input) }),
    updateOrder: (id: string, input: ReplenishmentUpdateInput, signal?: AbortSignal) =>
      req<{ readonly order: ReplenishmentOrderDetailDto }>(`/orders/${encodeURIComponent(id)}/update`, { method: 'POST', body: JSON.stringify(input), ...(signal ? { signal } : {}) }),
    withdrawOrder: (id: string, hallId: string) =>
      req<{ readonly order: ReplenishmentOrderDetailDto }>(
        `/orders/${encodeURIComponent(id)}/withdraw`,
        { method: 'POST', body: JSON.stringify({ hallId }) },
      ),
    queryTracking: (no: string) => req<ReplenishmentTrackingResultDto>(`/tracking/${encodeURIComponent(no)}`),
  });
}

export type PublicReplenishmentClient = ReturnType<typeof createPublicReplenishmentClient>;
