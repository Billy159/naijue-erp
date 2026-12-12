import type { DispatchDays, DispatchReferenceMetaDto, DispatchReplenishmentHintDto } from '../../../../../../packages/application/src/dispatch-reference-contracts.ts';
import type { AnalysisList, AnalysisListFilter, AnalysisMeta, AnalysisProduct } from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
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
  if (!data || typeof data !== 'object') throw new Error('服务器返回的数据无效，请重试');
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
    getAnalysisMeta: (signal: AbortSignal) => get<AnalysisMeta>('/dispatch-reference/analysis/meta', signal),
    queryAnalysisList: (f: Filters, signal: AbortSignal) => {
      const qs = contextParams(f);
      qs.set('role', f.keyword ? 'best' : f.role);
      qs.set('catGroup', f.keyword ? 'all' : f.catGroup);
      if (f.keyword) qs.set('keyword', f.keyword);
      else for (const id of f.seasonIds) qs.append('seasonIds', id);
      if (f.sortCol) qs.set('sortCol', f.sortCol);
      qs.set('page', String(f.page));
      qs.set('pageSize', String(f.pageSize));
      return get<AnalysisList>(`/dispatch-reference/analysis/list?${qs}`, signal);
    },
    getAnalysisProduct: (id: string, f: Filters, signal: AbortSignal) =>
      get<AnalysisProduct>(`/dispatch-reference/analysis/product/${encodeURIComponent(id)}?${contextParams(f)}`, signal),
    getReplenishmentHints: (hallId: string, productIds: readonly string[], days: DispatchDays = 90, signal?: AbortSignal) =>
      post<{ readonly hints: readonly DispatchReplenishmentHintDto[] }>('/dispatch-reference/replenishment-hints', { hallId, productIds, days }, signal),
  });
}

export type DispatchReferenceHttpClient = ReturnType<typeof createDispatchReferenceHttpClient>;

export type Filters = Omit<AnalysisListFilter, 'canViewProfit' | 'today' | 'periodDays' | 'lyStart' | 'lyEnd'>;

// 款号查询按全盘排序，保留页面上原有的诊断条件，退出搜索后恢复。
function contextParams(f: Filters) {
  const qs = new URLSearchParams({ period: f.period });
  if (f.hallId && !f.keyword) qs.set('hallId', f.hallId);
  if (f.period === 'custom') {
    qs.set('startDate', f.startDate);
    qs.set('endDate', f.endDate);
  }
  return qs;
}
