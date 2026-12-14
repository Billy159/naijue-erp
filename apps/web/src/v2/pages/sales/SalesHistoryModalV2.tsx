import { useEffect, useState } from 'react';
import type { SalesHistoryEntry } from '../../../../../../packages/application/src/sales-query-ports.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { SalesHistoryReader } from '../../../sales/history-http-reader.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiDetailTable, UiModal } from '../../ui/index.ts';

const ACTION_LABELS: Readonly<Record<string, string>> = {
  CREATE: '创建',
  SAVE: '保存修改',
  APPROVE: '审核',
  UNAPPROVE: '弃审',
  VOID: '作废',
};

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function SalesHistoryModalV2(p: {
  visible: boolean;
  salesId: string | null;
  docNumber?: string;
  scope: ReadScope;
  reader?: SalesHistoryReader;
  onClose: () => void;
  denied: (error: HttpQueryError) => void;
}) {
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [items, setItems] = useState<readonly SalesHistoryEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!p.visible || !p.salesId || !p.reader || !p.scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setLoading(true);
    setError(false);
    void p.reader.readHistory({
      parameters: { salesId: entityId('sales', p.salesId), page, pageSize: 20 },
      signal,
      identity: p.scope.identity,
      routeInstanceId: p.scope.routeInstanceId,
      entityId: p.salesId,
    }).then(res => {
      if (signal.aborted) return;
      setItems(res.items);
      const parsedTotal = Number(res.exactTotal);
      setTotal(Number.isSafeInteger(parsedTotal) ? parsedTotal : res.items.length);
    }).catch(err => {
      if (signal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
        p.denied(err);
        return;
      }
      setError(true);
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => ctrl.abort();
  }, [p.visible, p.salesId, p.reader, p.scope, page, attempt, p.denied]);

  useEffect(() => { if (!p.visible) setPage(1); }, [p.visible]);

  const pages = Math.max(1, Math.ceil(total / 20));

  return (
    <UiModal
      visible={p.visible}
      title={p.docNumber ? `操作历史 · ${p.docNumber}` : '销货单操作历史'}
      width={620}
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
        <p className="td-modal-meta-line">仅显示本系统已记录的保存、审核、弃审和作废；旧系统操作记录未必保留。</p>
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
          rowKey={(r: SalesHistoryEntry) => r.id}
          loading={loading}
          data={[...items]}
          scroll={{ y: 360 }}
          columns={[
            { title: '时间', dataIndex: 'occurredAt', width: 156, render: (v: string) => formatTime(v) },
            { title: '操作', dataIndex: 'action', width: 108, render: (v: string) => ACTION_LABELS[v] ?? v },
            {
              title: '版本变更',
              dataIndex: 'newVersion',
              width: 112,
              render: (_: unknown, r: SalesHistoryEntry) => (r.oldVersion === null ? `→ v${r.newVersion}` : `v${r.oldVersion} → v${r.newVersion}`),
            },
            { title: '操作单号', dataIndex: 'operationId', ellipsis: true },
          ]}
        />
      </div>
    </UiModal>
  );
}
