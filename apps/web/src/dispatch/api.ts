import { httpErrorMessage, httpStatusCode, readResponseText } from '../transport/http-error-message.ts';
import type { DispatchReferenceMetaDto } from '../../../../packages/application/src/dispatch-reference-contracts.ts';
import type { AnalysisList, AnalysisListFilter, AnalysisMeta, AnalysisProduct } from '../../../../packages/application/src/merchandise-analysis-contracts.ts';
import { HttpQueryError, type HttpQueryOptions } from '../transport/http-query.ts';
import { createJsonRequest } from '../transport/json-client.ts';

class DispatchReferenceHttpError extends Error {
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
  const text = await readResponseText(res);
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  if (!res.ok) {
    const errObj = (data as { error?: { message?: string; code?: string } } | null)?.error;
    throw new DispatchReferenceHttpError(httpErrorMessage(res.status, data), res.status, errObj?.code ?? httpStatusCode(res.status));
  }
  if (!data || typeof data !== 'object') throw new Error('服务器返回的数据无效，请重试');
  return data as T;
}

export function createDispatchReferenceHttpClient(options: HttpQueryOptions) {
  const send = createJsonRequest(options);
  const get = async <T>(path: string, signal?: AbortSignal) =>
    parseJson<T>(await send(path, { method: 'GET' }, signal));

  return Object.freeze({
    getMeta: (signal?: AbortSignal) => get<DispatchReferenceMetaDto>('/dispatch-reference/meta', signal),
    getAnalysisMeta: (signal: AbortSignal) => get<AnalysisMeta>('/dispatch-reference/analysis/meta', signal),
    queryAnalysisList: (f: Filters, signal: AbortSignal) => {
      const qs = contextParams(f);
      qs.set('role', f.keyword ? 'all' : f.role);
      qs.set('catGroup', f.keyword ? 'all' : f.catGroup);
      if (f.keyword) qs.set('keyword', f.keyword);
      else {
        for (const id of f.seasonIds) qs.append('seasonIds', id);
        for (const t of f.tags ?? []) qs.append('tags', t);
        for (const a of f.actions ?? []) qs.append('actions', a);
      }
      if (f.sortCol) qs.set('sortCol', f.sortCol);
      qs.set('page', String(f.page));
      qs.set('pageSize', String(f.pageSize));
      return get<AnalysisList>(`/dispatch-reference/analysis/list?${qs}`, signal);
    },
    getAnalysisProduct: (id: string, f: Filters, signal: AbortSignal) =>
      get<AnalysisProduct>(`/dispatch-reference/analysis/product/${encodeURIComponent(id)}?${contextParams(f)}`, signal),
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
