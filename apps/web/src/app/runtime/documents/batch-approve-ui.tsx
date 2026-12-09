import { useEffect, useMemo, useRef, useState } from 'react';
import { createHttpJsonQuery, HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { SaleDialog } from './native-dialog.tsx';

export const BATCH_APPROVE_MAX_ITEMS = 50;
export type BatchApprovePath = '/transfers/batch-approve' | '/sales/batch-approve' | '/purchases/batch-approve';
export interface BatchApproveTarget { readonly id: string; readonly expectedVersion: number }
export interface BatchApproveItemResult { readonly id: string; readonly status: 'APPROVED' | 'FAILED'; readonly version?: number; readonly operationId?: string; readonly code?: string; readonly message?: string }
export interface BatchApproveResponse { readonly totalCount: number; readonly succeededCount: number; readonly failedCount: number; readonly results: readonly BatchApproveItemResult[] }
export interface BatchApprovePreviewItem { readonly id: string; readonly number: string; readonly summary: string; readonly metric: string }
export interface BatchApproveResultFailure { readonly id: string; readonly number: string; readonly summary: string; readonly message: string; readonly onOpen?: () => void }

export async function postBatchApprove(httpOptions: HttpQueryOptions, path: BatchApprovePath, requestKey: string, items: readonly BatchApproveTarget[], signal: AbortSignal): Promise<BatchApproveResponse> {
  const http = createHttpJsonQuery({ ...httpOptions, timeoutMs: Math.max(httpOptions.timeoutMs ?? 0, 120_000) }, 512 * 1024);
  return http.post(path, { requestKey, items }, signal, value => {
    const res = value as Partial<BatchApproveResponse> | null;
    if (!res || typeof res !== 'object' || typeof res.totalCount !== 'number' || typeof res.succeededCount !== 'number' || typeof res.failedCount !== 'number' || !Array.isArray(res.results)) {
      throw new HttpQueryError('malformed-response', 'INVALID_BATCH_APPROVE_RESPONSE', 200);
    }
    return res as BatchApproveResponse;
  });
}

export function useBatchApproveController<Row>(p: {
  readonly enabled: boolean;
  readonly http?: HttpQueryOptions;
  readonly path: BatchApprovePath;
  readonly docLabel: string;
  readonly signal: AbortSignal;
  readonly isActive: () => boolean;
  readonly newRequestKey?: () => string;
  readonly rows: readonly Row[];
  readonly resetKey: string;
  readonly getId: (row: Row) => string;
  readonly getVersion: (row: Row) => number;
  readonly getNumber: (row: Row) => string;
  readonly getSummary: (row: Row) => string;
  readonly getMetric: (row: Row) => string;
  readonly isEligible: (row: Row) => boolean;
  readonly onRefresh: () => void;
  readonly onOpenRow: (row: Row) => void;
  readonly onAccessFailure: (error: HttpQueryError) => void;
  readonly onNotify?: (msg: string) => void;
}) {
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [limitNotice, setLimitNotice] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');
  const [result, setResult] = useState<{ readonly succeededCount: number; readonly failures: readonly BatchApproveResultFailure[] } | null>(null);
  const requestKeyRef = useRef<string | null>(null);
  const unmountCtrlRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    unmountCtrlRef.current = ctrl;
    return () => { ctrl.abort(); };
  }, []);

  useEffect(() => { setSelectedIds(new Set()); setLimitNotice(''); }, [p.resetKey]);

  const eligibleRows = useMemo(() => (p.enabled ? p.rows.filter(p.isEligible) : []), [p.enabled, p.rows, p.isEligible]);
  const eligibleIdSet = useMemo(() => new Set(eligibleRows.map(p.getId)), [eligibleRows, p.getId]);
  const activeIds = useMemo(() => {
    const next = new Set<string>();
    for (const id of selectedIds) if (eligibleIdSet.has(id)) next.add(id);
    return next;
  }, [selectedIds, eligibleIdSet]);
  const selectedRows = useMemo(() => eligibleRows.filter(row => activeIds.has(p.getId(row))), [eligibleRows, activeIds, p.getId]);
  const maxSelectable = Math.min(eligibleRows.length, BATCH_APPROVE_MAX_ITEMS);
  const allEligibleSelected = maxSelectable > 0 && activeIds.size >= maxSelectable;
  const someSelected = activeIds.size > 0 && !allEligibleSelected;

  const toggleRow = (id: string) => {
    if (!eligibleIdSet.has(id)) return;
    setBanner('');
    setSelectedIds(prev => {
      const next = new Set<string>();
      for (const existing of prev) if (eligibleIdSet.has(existing)) next.add(existing);
      if (next.has(id)) { next.delete(id); setLimitNotice(''); }
      else if (next.size >= BATCH_APPROVE_MAX_ITEMS) { setLimitNotice(`单次最多选择 ${BATCH_APPROVE_MAX_ITEMS} 张单据。`); }
      else { next.add(id); setLimitNotice(''); }
      return next;
    });
  };
  const toggleAll = () => {
    if (maxSelectable === 0) return;
    setBanner('');
    if (allEligibleSelected) { setSelectedIds(new Set()); setLimitNotice(''); return; }
    const next = new Set<string>();
    for (const row of eligibleRows) { if (next.size >= BATCH_APPROVE_MAX_ITEMS) break; next.add(p.getId(row)); }
    setSelectedIds(next);
    setLimitNotice(eligibleRows.length > BATCH_APPROVE_MAX_ITEMS ? `当前页可审单据超过 ${BATCH_APPROVE_MAX_ITEMS} 张，已为您勾选前 ${BATCH_APPROVE_MAX_ITEMS} 张。` : '');
  };
  const clear = () => { setSelectedIds(new Set()); setLimitNotice(''); };
  const openConfirm = () => { requestKeyRef.current = null; setError(''); setConfirmOpen(true); };

  const previewItems: BatchApprovePreviewItem[] = useMemo(
    () => selectedRows.map(row => ({ id: p.getId(row), number: p.getNumber(row), summary: p.getSummary(row), metric: p.getMetric(row) })),
    [selectedRows, p.getId, p.getNumber, p.getSummary, p.getMetric],
  );

  const submit = async () => {
    if (!p.enabled || !p.http || !p.newRequestKey || submitting || selectedRows.length === 0) return;
    const snap = [...selectedRows];
    const rowById = new Map<string, Row>(snap.map(r => [p.getId(r), r]));
    const requestKey = requestKeyRef.current ?? p.newRequestKey();
    requestKeyRef.current = requestKey;
    const mountSignal = unmountCtrlRef.current?.signal;
    const combinedSignal = mountSignal ? AbortSignal.any([p.signal, mountSignal]) : p.signal;
    const isAlive = () => p.isActive() && !combinedSignal.aborted;
    setSubmitting(true); setError(''); setBanner('');
    try {
      const res = await postBatchApprove(p.http, p.path, requestKey, snap.map(r => ({ id: p.getId(r), expectedVersion: p.getVersion(r) })), combinedSignal);
      if (!isAlive()) return;
      requestKeyRef.current = null;
      setConfirmOpen(false);
      clear();
      p.onRefresh();
      const failures: BatchApproveResultFailure[] = res.results.filter(i => i.status === 'FAILED').map(i => {
        const row = rowById.get(i.id);
        return { id: i.id, number: row ? p.getNumber(row) : i.id, summary: row ? p.getSummary(row) : '', message: i.message ?? '审核未通过，请打开单据核对后再试。', ...(row ? { onOpen: () => p.onOpenRow(row) } : {}) };
      });
      if (failures.length > 0) setResult({ succeededCount: res.succeededCount, failures });
      else { const msg = `已成功审核 ${res.succeededCount} 张${p.docLabel}。`; setBanner(msg); p.onNotify?.(msg); }
    } catch (err) {
      if (!isAlive()) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) { setConfirmOpen(false); p.onAccessFailure(err); return; }
      clear();
      p.onRefresh();
      const uncertain = err instanceof HttpQueryError && (err.kind === 'timeout' || err.kind === 'unavailable');
      setError(uncertain ? '网络超时或中断，部分单据可能已完成审核，已自动刷新列表，请核对最新状态。' : (err instanceof Error && err.message ? err.message : '批量审核请求失败，已刷新列表，请核对最新状态。'));
    } finally {
      if (isAlive()) setSubmitting(false);
    }
  };

  return {
    eligibleCount: eligibleRows.length, selectedIds: activeIds, selectedRows, allEligibleSelected, someSelected,
    limitNotice, confirmOpen, submitting, error, banner, result, previewItems,
    toggleRow, toggleAll, clear, openConfirm, closeConfirm: () => setConfirmOpen(false), closeResult: () => setResult(null), submit,
  };
}

export function BatchSelectHeaderCell(p: { readonly eligibleCount: number; readonly allSelected: boolean; readonly someSelected: boolean; readonly disabled?: boolean; readonly onToggleAll: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = p.someSelected; }, [p.someSelected]);
  return (
    <th className="tc-batch-check">
      <input ref={ref} type="checkbox" checked={p.allSelected} disabled={p.disabled || p.eligibleCount === 0}
        aria-label="全选当前页未审核单据" title={p.eligibleCount === 0 ? '当前页没有可审核单据' : '全选 / 取消全选当前页未审核单据'} onChange={p.onToggleAll} />
    </th>
  );
}

export function BatchSelectRowCell(p: { readonly number: string; readonly eligible: boolean; readonly checked: boolean; readonly disabledReason?: string; readonly submitting?: boolean; readonly onToggle: () => void }) {
  return (
    <td className="tc-batch-check">
      <input type="checkbox" checked={p.eligible && p.checked} disabled={!p.eligible || p.submitting === true}
        aria-label={p.eligible ? `选择单据 ${p.number}` : `${p.number}（${p.disabledReason ?? '不可审核'}）`}
        title={p.eligible ? `选择 ${p.number}` : (p.disabledReason ?? '不可审核')} onChange={p.onToggle} />
    </td>
  );
}

export function BatchStatusBar(p: { readonly banner: string; readonly limitNotice: string; readonly selectedCount: number; readonly eligibleCount: number; readonly onClear: () => void }) {
  if (!p.banner && !p.limitNotice && p.selectedCount === 0) return null;
  return (
    <div className="tc-batch-status" role="status">
      {p.banner && <span className="tc-batch-status-ok">{p.banner}</span>}
      {p.limitNotice && <span className="tc-batch-status-warn">{p.limitNotice}</span>}
      {p.selectedCount > 0 && <><span>已选 <strong>{p.selectedCount}</strong> 张未审核单据（当前页共 {p.eligibleCount} 张可审）</span><button type="button" className="btn tc-link" onClick={p.onClear}>清空选择</button></>}
    </div>
  );
}

export function BatchApproveDialogs(p: {
  readonly docLabel: string; readonly variant: 'sales' | 'transfer'; readonly impactText: string; readonly summaryText: string;
  readonly confirmOpen: boolean; readonly submitting: boolean; readonly error: string; readonly items: readonly BatchApprovePreviewItem[];
  readonly result: { readonly succeededCount: number; readonly failures: readonly BatchApproveResultFailure[] } | null;
  readonly onCancelConfirm: () => void; readonly onConfirm: () => void; readonly onCloseResult: () => void;
}) {
  return <>
    {p.confirmOpen && (
      <ConfirmDialog variant={p.variant} title={`确认批量审核这 ${p.items.length} 张${p.docLabel}吗？`}
        confirmLabel={p.submitting ? '正在审核…' : `确认批量审核 (${p.items.length})`} confirmDisabled={p.submitting}
        onCancel={p.submitting ? () => {} : p.onCancelConfirm} onConfirm={p.onConfirm}>
        <p className="tc-batch-summary">{p.summaryText}</p>
        <p>{p.impactText}</p>
        {p.error && <p className="tc-batch-error" role="alert">{p.error}</p>}
        <div className="tc-batch-preview-list" aria-label={`待审核${p.docLabel}清单`}>
          {p.items.map(item => (
            <div className="tc-batch-preview-row" key={item.id}>
              <span className="tc-batch-preview-main"><strong>{item.number}</strong>{item.summary ? <span className="tc-batch-preview-meta"> · {item.summary}</span> : null}</span>
              <span className="tc-batch-preview-metric">{item.metric}</span>
            </div>
          ))}
        </div>
      </ConfirmDialog>
    )}
    {p.result && (
      <SaleDialog variant={p.variant} title="批量审核完成（部分单据未通过）" className="erp-confirm tc-batch-result-dialog" close={p.onCloseResult}
        footer={<button type="button" className="btn primary" data-confirm-action onClick={p.onCloseResult}>我知道了</button>}>
        <p className="tc-batch-summary">成功审核 <strong>{p.result.succeededCount}</strong> 张{p.docLabel}，<strong>{p.result.failures.length}</strong> 张未通过（仍保留未审核状态）。</p>
        <div className="tc-batch-preview-list" aria-label="未通过单据明细">
          {p.result.failures.map(item => (
            <div className="tc-batch-result-row" key={item.id}>
              <div className="tc-batch-result-info">
                <div><strong>{item.number}</strong>{item.summary ? <span className="tc-batch-preview-meta"> · {item.summary}</span> : null}</div>
                <div className="tc-batch-error">{item.message}</div>
              </div>
              {item.onOpen && <button type="button" className="btn tc-link tc-batch-open-btn" onClick={() => { p.onCloseResult(); item.onOpen?.(); }}>查看</button>}
            </div>
          ))}
        </div>
      </SaleDialog>
    )}
  </>;
}

export function disabledReasonForDocument(status: 'DRAFT' | 'APPROVED' | 'VOID', isHistory: boolean, hasRowPermission: boolean): string | undefined {
  if (status === 'APPROVED') return '已审核，无需重复审核';
  if (status === 'VOID') return '已作废，不可审核';
  if (isHistory) return '历史归档单据，不可审核';
  if (!hasRowPermission) return '当前账号无权审核此单据';
  return undefined;
}
