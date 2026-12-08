import type { HttpQueryOptions } from '../transport/http-query.ts';
import type {
  PerformancePeriodMode,
  PushWecomPerformanceInput,
  PushWecomPerformanceResult,
  SalesPerformanceHallDetail,
  SalesPerformanceReport,
  SaveWecomPerformanceSettingsInput,
  WecomPerformanceSettingsView,
} from '../../../../packages/application/src/sales-performance-ports.ts';

export class SalesPerformanceHttpError extends Error {
  readonly kind: 'unauthenticated' | 'forbidden' | 'invalid' | 'network' | 'aborted' | 'server';
  readonly code: string;
  readonly status: number | null;
  constructor(
    kind: SalesPerformanceHttpError['kind'],
    code: string,
    message: string,
    status: number | null = null,
  ) {
    super(message);
    this.name = kind === 'aborted' ? 'AbortError' : 'SalesPerformanceHttpError';
    this.kind = kind;
    this.code = code;
    this.status = status;
  }
}

export function createSalesPerformanceHttpClient(http: HttpQueryOptions) {
  const base = http.origin.replace(/\/$/, '') + http.basePath.replace(/\/$/, '');

  async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    let response: Response;
    try {
      response = await http.fetch(`${base}${path}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body ?? {}),
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError' || signal?.aborted) {
        throw new SalesPerformanceHttpError('aborted', 'ABORTED', '请求已取消');
      }
      throw new SalesPerformanceHttpError('network', 'NETWORK_ERROR', '网络连接中断，请检查网络后重试');
    }

    let payload: unknown = null;
    let jsonParseFailed = false;
    try {
      payload = await response.json();
    } catch {
      payload = null;
      jsonParseFailed = true;
    }

    if (!response.ok) {
      const errObj = (payload as { error?: { code?: string; message?: string } } | null)?.error;
      const code = typeof errObj?.code === 'string' ? errObj.code : `HTTP_${response.status}`;
      const message = typeof errObj?.message === 'string' && errObj.message.trim()
        ? errObj.message
        : response.status === 401 ? '登录已失效，请重新登录'
        : response.status === 403 ? '当前账号无权访问业绩报告'
        : '操作失败，请稍后重试';
      const kind = response.status === 401 ? 'unauthenticated'
        : response.status === 403 ? 'forbidden'
        : response.status === 400 || response.status === 422 ? 'invalid'
        : 'server';
      throw new SalesPerformanceHttpError(kind, code, message, response.status);
    }

    if (jsonParseFailed || payload === null) {
      throw new SalesPerformanceHttpError('network', 'MALFORMED_RESPONSE', '服务端响应不完整，请重试', response.status);
    }
    return payload as T;
  }

  return Object.freeze({
    queryReport: (input: { readonly mode: PerformancePeriodMode; readonly date?: string | null }, signal?: AbortSignal) =>
      post<SalesPerformanceReport>('/sales/performance/query', input, signal),
    queryHallDetail: (input: { readonly mode: PerformancePeriodMode; readonly date?: string | null; readonly hallKey: string }, signal?: AbortSignal) =>
      post<SalesPerformanceHallDetail>('/sales/performance/hall-detail/query', input, signal),
    getWecomSettings: (signal?: AbortSignal) =>
      post<WecomPerformanceSettingsView>('/sales/performance/wecom/settings/query', {}, signal),
    saveWecomSettings: (input: SaveWecomPerformanceSettingsInput, signal?: AbortSignal) =>
      post<WecomPerformanceSettingsView>('/sales/performance/wecom/settings/save', input, signal),
    pushWecom: (input: PushWecomPerformanceInput, signal?: AbortSignal) =>
      post<PushWecomPerformanceResult>('/sales/performance/wecom/push', input, signal),
  });
}

export type SalesPerformanceHttpClient = ReturnType<typeof createSalesPerformanceHttpClient>;
