import { useEffect, useState, type ReactNode } from 'react';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type { DispatchReferenceHttpClient } from '../../../dispatch/api.ts';

export interface Source {
  client: DispatchReferenceHttpClient;
  scope: ReadScope;
  denied: (error: HttpQueryError) => void;
}

// 用请求身份隔开相邻两次结果，避免切厅或切榜后短暂展示旧数据。
type Loader<T> = (signal: AbortSignal) => Promise<T>;
export function useRead<T>({ scope, denied }: Source, load: Loader<T>) {
  const [attempt, retry] = useState(0);
  const [result, set] = useState<{ load: Loader<T>; attempt: number; data?: T; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    if (!signal.aborted) void load(signal).then(data => {
      if (!signal.aborted) set({ load, attempt, data });
    }, err => {
      if (signal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) denied(err);
      else set({ load, attempt, error: err instanceof Error ? err.message : '读取失败' });
    });
    return () => controller.abort();
  }, [load, attempt, scope, denied]);
  const current = result?.load === load && result.attempt === attempt ? result : undefined;
  return { data: current?.data, notice: <div className="ma-notice" role={current?.error ? 'alert' : 'status'}>
    {current?.error ? <>{current.error} <button className="btn" onClick={() => retry(attempt + 1)}>重试</button></> : '正在加载…'}
  </div> };
}

export const money = (value: number | null) => value == null ? '—' : '¥' + value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
export const pct = (value: number | null) => value == null ? '—' : value.toFixed(1) + '%';
export function Tag({ tone = 'gray', children }: { tone?: string; children: ReactNode }) {
  return <span className={'ma-tag ' + tone}>{children}</span>;
}
export function Trend({ sold, pct }: { sold: number | null; pct: number | null }) {
  return <>{sold ?? '—'} {pct != null && <small className={pct > 0 ? 'ma-up' : pct < 0 ? 'ma-down' : ''}>
    {pct > 0 ? '↑' : pct < 0 ? '↓' : '持平 '}{Math.abs(pct)}%</small>}</>;
}
