import { useEffect, useState } from 'react';
import type { ReadScope } from '../../loading/read-scope.ts';
import { HttpQueryError } from '../../transport/http-query.ts';
import { UiButton, UiModal } from './controls.tsx';
import {
  DOCUMENT_HISTORY_ACTION_LABELS,
  formatDocumentHistoryTime,
  formatDocumentHistoryVersionChange,
} from './document-modal-core.ts';
import { UiDetailTable } from './Documents.tsx';
import { UiAlertBar } from './Drawer.tsx';
import { UiCellLink } from './list.tsx';

export {
  DOCUMENT_HISTORY_ACTION_LABELS,
  formatDocumentHistoryTime,
  formatDocumentHistoryVersionChange,
};

interface UiDocumentHistoryItem {
  readonly id: string;
  readonly occurredAt: string;
  readonly action: string;
  readonly actorName?: string | null;
  readonly oldVersion: number | null;
  readonly newVersion: number;
  readonly operationId: string;
}

interface UiDocumentHistoryPage {
  readonly items: readonly UiDocumentHistoryItem[];
  readonly exactTotal: string | number | bigint;
}

const HISTORY_PAGE_SIZE = 20;

export function UiDocumentHistoryModal(p: {
  visible: boolean;
  documentId: string | null;
  title: string;
  width?: number;
  subtitle?: string;
  showActorColumn?: boolean;
  timeFormat?: 'local-minute' | 'beijing-second';
  scope: ReadScope;
  readPage?: (page: number, pageSize: 20, signal: AbortSignal) => Promise<UiDocumentHistoryPage>;
  onClose: () => void;
  denied: (error: HttpQueryError) => void;
}) {
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [items, setItems] = useState<readonly UiDocumentHistoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!p.visible || !p.documentId || !p.readPage || !p.scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setLoading(true);
    setError(false);
    void p.readPage(page, HISTORY_PAGE_SIZE, signal)
      .then(res => {
        if (signal.aborted) return;
        setItems(res.items);
        const parsedTotal = Number(res.exactTotal);
        setTotal(Number.isSafeInteger(parsedTotal) ? parsedTotal : res.items.length);
      })
      .catch(err => {
        if (signal.aborted) return;
        if (err instanceof HttpQueryError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) {
          p.denied(err);
          return;
        }
        setError(true);
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [p.visible, p.documentId, p.readPage, p.scope, page, attempt, p.denied]);

  useEffect(() => {
    if (!p.visible) setPage(1);
  }, [p.visible]);

  const pages = Math.max(1, Math.ceil(total / HISTORY_PAGE_SIZE));
  const timeMode = p.timeFormat ?? 'local-minute';

  return (
    <UiModal
      visible={p.visible}
      title={p.title}
      width={p.width ?? (p.showActorColumn ? 660 : 620)}
      onCancel={p.onClose}
      footer={
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
          <span className="nj-muted" style={{ fontSize: 12 }}>
            共 {total} 条记录 · 第 {page} / {pages} 页
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            {pages > 1 ? (
              <>
                <UiButton disabled={loading || page <= 1} onClick={() => setPage(n => Math.max(1, n - 1))}>上一页</UiButton>
                <UiButton disabled={loading || page >= pages} onClick={() => setPage(n => Math.min(pages, n + 1))}>下一页</UiButton>
              </>
            ) : null}
            <UiButton type="primary" onClick={p.onClose}>关闭</UiButton>
          </div>
        </div>
      }
    >
      <div className="td-modal-stack">
        {p.subtitle ? <p className="td-modal-meta-line">{p.subtitle}</p> : null}
        {error ? (
          <UiAlertBar
            tone="danger"
            label="读取失败"
            actions={<UiButton onClick={() => setAttempt(n => n + 1)}>重试</UiButton>}
          >
            操作历史读取失败，请重试。
          </UiAlertBar>
        ) : null}
        <UiDetailTable
          rowKey={(r: UiDocumentHistoryItem) => r.id}
          loading={loading}
          data={[...items]}
          scroll={{ y: 360 }}
          columns={[
            {
              title: '时间',
              dataIndex: 'occurredAt',
              width: timeMode === 'beijing-second' ? 168 : 156,
              render: (v: string) => formatDocumentHistoryTime(v, timeMode),
            },
            {
              title: '操作',
              dataIndex: 'action',
              width: p.showActorColumn ? 96 : 108,
              render: (v: string) => DOCUMENT_HISTORY_ACTION_LABELS[v] ?? v,
            },
            ...(p.showActorColumn
              ? [{ title: '操作人', dataIndex: 'actorName', width: 96, render: (v: string | null | undefined) => v || '—' }]
              : []),
            {
              title: '版本变更',
              dataIndex: 'newVersion',
              width: p.showActorColumn ? 102 : 112,
              render: (_: unknown, r: UiDocumentHistoryItem) => (
                <span title={r.operationId ? `操作记录号：${r.operationId}` : undefined}>
                  {formatDocumentHistoryVersionChange(r.oldVersion, r.newVersion)}
                </span>
              ),
            },
          ]}
        />
      </div>
    </UiModal>
  );
}

interface UiBatchApprovePreviewRow {
  readonly id: string;
  readonly number: string;
  readonly summary: string;
  readonly metric: string;
  readonly negative?: boolean;
}

export interface UiBatchApproveFailureRow {
  readonly id: string;
  readonly number: string;
  readonly summary: string;
  readonly message: string;
  readonly onOpen?: () => void;
}

export function UiBatchApproveModals(p: {
  confirmTitle: string;
  confirmWidth?: number;
  resultWidth?: number;
  numberColumnTitle: string;
  numberColumnWidth?: number;
  summaryColumnTitle: string;
  metricColumnTitle: string;
  metricColumnWidth?: number;
  showSummaryInFailures?: boolean;
  confirmOpen: boolean;
  submitting: boolean;
  error: string;
  summaryText: string;
  impactText: string;
  items: readonly UiBatchApprovePreviewRow[];
  result: { readonly succeededCount: number; readonly failures: readonly UiBatchApproveFailureRow[] } | null;
  onCancelConfirm: () => void;
  onConfirm: () => void;
  onCloseResult: () => void;
}) {
  const numWidth = p.numberColumnWidth ?? 152;
  return (
    <>
      <UiModal
        visible={p.confirmOpen}
        title={p.confirmTitle}
        width={p.confirmWidth ?? 640}
        onCancel={() => { if (!p.submitting) p.onCancelConfirm(); }}
        footer={
          <>
            <UiButton disabled={p.submitting} onClick={p.onCancelConfirm}>取消</UiButton>
            <UiButton type="primary" loading={p.submitting} disabled={p.items.length === 0} onClick={p.onConfirm}>
              {p.submitting ? '正在批量审核…' : `确认审核 (${p.items.length})`}
            </UiButton>
          </>
        }
      >
        <div className="td-modal-stack">
          <p className="td-modal-meta-line">{p.summaryText}</p>
          <UiAlertBar tone="info" label="说明">{p.impactText}</UiAlertBar>
          {p.error ? <UiAlertBar tone="danger" label="审核失败">{p.error}</UiAlertBar> : null}
          <UiDetailTable
            rowKey={(r: UiBatchApprovePreviewRow) => r.id}
            data={[...p.items]}
            scroll={{ y: 280 }}
            columns={[
              { title: p.numberColumnTitle, dataIndex: 'number', width: numWidth },
              { title: p.summaryColumnTitle, dataIndex: 'summary', ellipsis: true },
              {
                title: p.metricColumnTitle,
                dataIndex: 'metric',
                width: p.metricColumnWidth ?? 112,
                align: 'right' as const,
                render: (v: string, r: UiBatchApprovePreviewRow) => (
                  <span className={r.negative ? 'pu-neg' : undefined}>{v}</span>
                ),
              },
            ]}
          />
        </div>
      </UiModal>

      <UiModal
        visible={p.result !== null}
        title="批量审核结果"
        width={p.resultWidth ?? (p.showSummaryInFailures ? 760 : 680)}
        onCancel={p.onCloseResult}
        footer={<UiButton type="primary" onClick={p.onCloseResult}>我知道了</UiButton>}
      >
        {p.result ? (
          <div className="td-modal-stack">
            <UiAlertBar tone={p.result.failures.length > 0 ? 'warning' : 'success'} label="结果">
              已审核成功 {p.result.succeededCount} 张，未通过 {p.result.failures.length} 张。
            </UiAlertBar>
            {p.result.failures.length > 0 ? (
              <UiDetailTable
                rowKey={(r: UiBatchApproveFailureRow) => r.id}
                data={[...p.result.failures]}
                scroll={{ y: 280 }}
                columns={[
                  { title: p.numberColumnTitle, dataIndex: 'number', width: 152 },
                  ...(p.showSummaryInFailures
                    ? [{ title: p.summaryColumnTitle, dataIndex: 'summary', width: 204, ellipsis: true }]
                    : []),
                  { title: '未通过原因', dataIndex: 'message', ellipsis: !p.showSummaryInFailures },
                  {
                    title: '操作',
                    dataIndex: 'op',
                    width: 64,
                    align: 'right' as const,
                    render: (_: unknown, row: UiBatchApproveFailureRow) =>
                      row.onOpen ? (
                        <UiCellLink onClick={() => { p.onCloseResult(); row.onOpen?.(); }}>查看</UiCellLink>
                      ) : null,
                  },
                ]}
              />
            ) : null}
          </div>
        ) : null}
      </UiModal>
    </>
  );
}
