import { createJsonClient } from '../transport/json-client.ts';
import type { HttpQueryOptions } from '../transport/http-query.ts';
import type { WecomPushPreviewView, PerformancePeriodMode, PushWecomPerformanceInput, PushWecomPerformanceResult, SalesPerformanceHallDetail, SalesPerformanceReport, SaveWecomPerformanceSettingsInput, WecomPerformanceSettingsView } from '../../../../packages/application/src/sales-performance-ports.ts';

export class SalesPerformanceHttpError extends Error {
  readonly kind: 'unauthenticated' | 'forbidden' | 'invalid' | 'network' | 'aborted' | 'server';
  readonly code: string; readonly status: number | null;
  constructor(kind: SalesPerformanceHttpError['kind'], code: string, message: string, status: number | null = null) {
    super(message); this.name = kind === 'aborted' ? 'AbortError' : 'SalesPerformanceHttpError'; this.kind = kind; this.code = code; this.status = status;
  }
}
export function createSalesPerformanceHttpClient(http: HttpQueryOptions) {
  const { post } = createJsonClient(http, {
    ErrorType: SalesPerformanceHttpError,
    messages: { 403: '当前账号无权访问业绩报告' },
    malformedMessage: '服务端响应不完整，请重试',
  });
  return Object.freeze({
    queryReport: (input: { readonly mode: PerformancePeriodMode; readonly date?: string | null }, signal?: AbortSignal) => post<SalesPerformanceReport>('/sales/performance/query', input, signal),
    queryHallDetail: (input: { readonly mode: PerformancePeriodMode; readonly date?: string | null; readonly hallKey: string }, signal?: AbortSignal) => post<SalesPerformanceHallDetail>('/sales/performance/hall-detail/query', input, signal),
    getWecomPreview: (input: { readonly mode: PerformancePeriodMode; readonly date?: string | null }, signal?: AbortSignal) => post<WecomPushPreviewView>('/sales/performance/wecom/preview/query', input, signal),
    getWecomSettings: (signal?: AbortSignal) => post<WecomPerformanceSettingsView>('/sales/performance/wecom/settings/query', {}, signal),
    saveWecomSettings: (input: SaveWecomPerformanceSettingsInput, signal?: AbortSignal) => post<WecomPerformanceSettingsView>('/sales/performance/wecom/settings/save', input, signal),
    pushWecom: (input: PushWecomPerformanceInput, signal?: AbortSignal) => post<PushWecomPerformanceResult>('/sales/performance/wecom/push', input, signal),
  });
}
