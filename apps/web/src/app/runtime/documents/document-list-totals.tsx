import { useEffect, useState, type ReactNode } from 'react';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { QueryRead } from '../../../loading/latest-query.ts';
import { salesMoney } from '../../../sales/model.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type { OrdinarySalesTotalsPage, OrdinaryTransferTotalsPage } from './normal-list-reader.ts';

const SNAPSHOT_SUFFIX_WIDTH = 14;

export function formatExactCount(value: string): string {
  if (!/^(?:0|[1-9]\d*|-[1-9]\d*)$/.test(value)) throw new TypeError('Invalid exact count.');
  const negative = value.startsWith('-');
  const digits = negative ? value.slice(1) : value;
  return `${negative ? '-' : ''}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

export function formatExactMoney(minor: string): string {
  const formatted = salesMoney(minor);
  const negative = formatted.startsWith('-');
  const unsigned = negative ? formatted.slice(1) : formatted;
  const dot = unsigned.indexOf('.');
  const whole = unsigned.slice(0, dot).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = unsigned.slice(dot);
  return `${negative ? '-¥' : '¥'}${whole}${fraction}`;
}

export type DocumentTotalsState<T> =
  | { readonly phase: 'idle' }
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly totals: T }
  | { readonly phase: 'error'; readonly conflict: boolean };

interface CacheEntry<T> {
  readonly key: string;
  readonly phase: 'loading' | 'ready' | 'error';
  readonly totals: T | null;
  readonly conflict: boolean;
}

export function useDocumentListTotals<F, T>(options: {
  readonly scope: ReadScope;
  readonly busy: boolean;
  readonly filter: F | null;
  readonly exactTotal: string | null;
  readonly readRevision: string | null;
  readonly listSequence: number | null;
  readonly zeroTotals: NoInfer<T>;
  readonly readTotals: (read: QueryRead<{ readonly filter: F; readonly expectedRevision: string }>) => Promise<{ readonly exactTotal: string; readonly totals: T }>;
  readonly onAccessFailure: (error: HttpQueryError) => void;
  readonly onConflictRetry: () => void;
}): { readonly state: DocumentTotalsState<T>; readonly retry: () => void } {
  const { scope, busy, filter, exactTotal, readRevision, listSequence, zeroTotals, readTotals, onAccessFailure, onConflictRetry } = options;
  const cacheKey = filter && exactTotal !== null && readRevision
    ? JSON.stringify([filter, exactTotal, readRevision.slice(-SNAPSHOT_SUFFIX_WIDTH)])
    : null;
  const [entry, setEntry] = useState<CacheEntry<T> | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  const isZero = cacheKey !== null && exactTotal === '0';
  const fetchSequence = entry?.key === cacheKey && entry.phase === 'ready' ? null : listSequence;

  useEffect(() => {
    if (!cacheKey || !filter || !readRevision || isZero || !scope.active) return;
    if (entry?.key === cacheKey && entry.phase === 'ready') return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, scope.signal]);
    let active = true;
    setEntry({ key: cacheKey, phase: 'loading', totals: null, conflict: false });
    void readTotals({
      parameters: { filter, expectedRevision: readRevision },
      signal,
      identity: scope.identity,
      routeInstanceId: scope.routeInstanceId,
      entityId: scope.entityId,
    }).then(
      result => {
        if (!active || signal.aborted) return;
        setEntry({ key: cacheKey, phase: 'ready', totals: result.totals, conflict: false });
      },
      error => {
        if (!active || signal.aborted) return;
        if (error instanceof HttpQueryError && (error.kind === 'unauthenticated' || error.kind === 'forbidden')) {
          onAccessFailure(error);
          return;
        }
        setEntry({
          key: cacheKey,
          phase: 'error',
          totals: null,
          conflict: error instanceof HttpQueryError && error.kind === 'conflict',
        });
      },
    );
    return () => {
      active = false;
      controller.abort();
    };
  }, [cacheKey, fetchSequence, retryToken, isZero, scope]);

  let state: DocumentTotalsState<T>;
  if (!cacheKey) {
    state = { phase: 'idle' };
  } else if (isZero) {
    state = { phase: 'ready', totals: zeroTotals };
  } else if (entry?.key === cacheKey && entry.phase === 'ready' && entry.totals !== null) {
    state = { phase: 'ready', totals: entry.totals };
  } else if (entry?.key === cacheKey && entry.phase === 'error') {
    state = { phase: 'error', conflict: entry.conflict };
  } else {
    state = { phase: 'loading' };
  }

  const retry = () => {
    if (busy) return;
    if (state.phase === 'error' && state.conflict) {
      onConflictRetry();
      return;
    }
    setRetryToken(n => n + 1);
  };

  return { state, retry };
}

export function renderSalesTotalsSummary(
  state: DocumentTotalsState<OrdinarySalesTotalsPage['totals']>,
  retry: () => void,
  busy = false,
): ReactNode {
  if (state.phase === 'idle') return null;
  if (state.phase === 'loading') return <span className="tc-totals-sub">合计计算中…</span>;
  if (state.phase === 'error') {
    return <>合计读取失败，<button type="button" className="tc-totals-retry" disabled={busy} onClick={retry}>重试</button></>;
  }
  const { quantity, incomingQuantity, outgoingQuantity, netDue } = state.totals;
  const hasReturn = incomingQuantity !== null && BigInt(incomingQuantity) > 0n;
  return (
    <>
      合计：数量{' '}
      {quantity === null ? (
        <strong>—</strong>
      ) : (
        <>
          <strong>{formatExactCount(quantity)}</strong> 件
          {hasReturn && (
            <span className="tc-totals-sub">
              （售 {formatExactCount(outgoingQuantity ?? '0')} / 退 {formatExactCount(incomingQuantity)}）
            </span>
          )}
        </>
      )}
      ，金额 <strong>{formatExactMoney(netDue)}</strong>
    </>
  );
}

export function renderTransferTotalsSummary(
  state: DocumentTotalsState<OrdinaryTransferTotalsPage['totals']>,
  retry: () => void,
  busy = false,
): ReactNode {
  if (state.phase === 'idle') return null;
  if (state.phase === 'loading') return <span className="tc-totals-sub">合计计算中…</span>;
  if (state.phase === 'error') {
    return <>合计读取失败，<button type="button" className="tc-totals-retry" disabled={busy} onClick={retry}>重试</button></>;
  }
  return <>合计：数量 <strong>{formatExactCount(state.totals.totalQuantity)}</strong> 件</>;
}
