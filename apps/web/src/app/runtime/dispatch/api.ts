import type {
  DispatchDays,
  DispatchProductHallsDto,
  DispatchReferenceListDto,
  DispatchReferenceListFilter,
  DispatchReferenceMetaDto,
  DispatchReplenishmentHintDto,
  DispatchSkuMatrixResultDto,
} from '../../../../../../packages/application/src/dispatch-reference-contracts.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import { resolveSameOriginBase } from '../../../transport/http-stream.ts';

export class DispatchReferenceHttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status: number, code = 'HTTP_ERROR') {
    super(message);
    this.name = 'DispatchReferenceHttpError';
    this.status = status;
    this.code = code;
  }
}

async function parseJson<T>(res: Response): Promise<T> {
  if (res.status === 401) throw new HttpQueryError('unauthenticated', 'UNAUTHENTICATED', 401);
  if (res.status === 403) throw new HttpQueryError('forbidden', 'FORBIDDEN', 403);
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  if (!res.ok) {
    const errObj = (data as { error?: { message?: string; code?: string } } | null)?.error;
    throw new DispatchReferenceHttpError(errObj?.message ?? `请求失败（${res.status}）`, res.status, errObj?.code ?? 'HTTP_ERROR');
  }
  return data as T;
}

export function createDispatchReferenceHttpClient(options: HttpQueryOptions) {
  const base = resolveSameOriginBase(options.origin, options.basePath, {
    originMessage: 'Explicit origin required.',
    clientMessage: 'Explicit same-origin required.',
  });
  const get = async <T>(path: string, signal?: AbortSignal) =>
    parseJson<T>(await options.fetch(`${base}${path}`, {
      method: 'GET',
      mode: 'same-origin',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      ...(signal ? { signal } : {}),
    }));
  const post = async <T>(path: string, body: unknown, signal?: AbortSignal) =>
    parseJson<T>(await options.fetch(`${base}${path}`, {
      method: 'POST',
      mode: 'same-origin',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    }));

  return Object.freeze({
    getMeta: (signal?: AbortSignal) => get<DispatchReferenceMetaDto>('/dispatch-reference/meta', signal),
    queryList: (f: DispatchReferenceListFilter, signal?: AbortSignal) => {
      const qs = new URLSearchParams();
      if (f.hallId) qs.set('hallId', f.hallId);
      qs.set('tab', f.tab);
      if (f.keyword?.trim()) qs.set('keyword', f.keyword.trim());
      if (f.categoryId) qs.set('categoryId', f.categoryId);
      qs.set('days', String(f.days));
      qs.set('inStockOnly', f.inStockOnly ? 'true' : 'false');
      qs.set('sortBy', f.sortBy);
      qs.set('page', String(f.page));
      qs.set('pageSize', String(f.pageSize));
      return get<DispatchReferenceListDto>(`/dispatch-reference/list?${qs.toString()}`, signal);
    },
    getProductHalls: (productId: string, days: DispatchDays, signal?: AbortSignal) =>
      get<DispatchProductHallsDto>(`/dispatch-reference/product/${encodeURIComponent(productId)}/halls?days=${days}`, signal),
    getSkuMatrix: (hallId: string, productIds: readonly string[], signal?: AbortSignal) =>
      post<DispatchSkuMatrixResultDto>('/dispatch-reference/sku-matrix', { hallId, productIds }, signal),
    getReplenishmentHints: (hallId: string, productIds: readonly string[], days: DispatchDays = 90, signal?: AbortSignal) =>
      post<{ readonly hints: readonly DispatchReplenishmentHintDto[] }>('/dispatch-reference/replenishment-hints', { hallId, productIds, days }, signal),
    createTransfer: (body: { readonly hallId: string; readonly lines: readonly { readonly skuId: string; readonly quantity: number }[]; readonly requestKey?: string; readonly businessDate?: string; readonly fromWarehouseId?: string; readonly toWarehouseId?: string; readonly isRetry?: boolean; readonly note?: string }, signal?: AbortSignal) =>
      post<{ readonly transferId: string; readonly hallId: string; readonly hallName: string; readonly lineCount: number }>('/dispatch-reference/create-transfer', body, signal),
    checkReceipt: (requestKey: string, signal?: AbortSignal) =>
      get<{ readonly transferId: string | null }>(`/dispatch-reference/receipt?requestKey=${encodeURIComponent(requestKey)}`, signal),
  });
}

export type DispatchReferenceHttpClient = ReturnType<typeof createDispatchReferenceHttpClient>;
