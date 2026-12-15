import { useEffect, useState } from 'react';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { PurchaseHistoryEntryDto } from '../../../purchases/contracts.ts';
import type { PurchaseHttpClient } from '../../../purchases/http-client.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiDetailTable, UiModal } from '../../ui/index.ts';
const ACTION_LABELS: Readonly<Record<string, string>> = { CREATE: '创建', SAVE: '保存修改', APPROVE: '审核', UNAPPROVE: '弃审', VOID: '作废' };
const BJ_TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = Object.fromEntries(BJ_TIME_FORMATTER.formatToParts(d).map(pt => [pt.type, pt.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}
export function PurchaseHistoryModalV2(p: { visible: boolean; purchaseId: string | null; docNumber?: string; scope: ReadScope; client: PurchaseHttpClient; onClose: () => void; denied: (error: HttpQueryError) => void }) {
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [items, setItems] = useState<readonly PurchaseHistoryEntryDto[]>([]);
  const [total, setTotal] = useState(0);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!p.visible || !p.purchaseId || !p.scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setLoading(true); setError(false);
    void p.client.readHistory(p.purchaseId, page, 20, signal).then(res => {
      if (signal.aborted) return;
      setItems(res.items);
      const n = Number(res.exactTotal);
      setTotal(Number.isSafeInteger(n) ? n : res.items.length);
    }).catch(err => {
      if (signal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setError(true);
    }).finally(() => { if (!signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [p.visible, p.purchaseId, p.client, p.scope, page, attempt, p.denied]);
  useEffect(() => { if (!p.visible) setPage(1); }, [p.visible]);
  const pages = Math.max(1, Math.ceil(total / 20));
  return (
    <UiModal
      visible={p.visible} title={p.docNumber ? `操作历史 · ${p.docNumber}` : '进货单操作历史'} width={660} onCancel={p.onClose}
      footer={
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
          <span className="nj-muted" style={{ fontSize: 12 }}>共 {total} 条记录 · 第 {page} / {pages} 页</span>
          <div style={{ display: 'flex', gap: 8 }}>
            {pages > 1 ? (<><UiButton disabled={loading || page <= 1} onClick={() => setPage(n => Math.max(1, n - 1))}>上一页</UiButton><UiButton disabled={loading || page >= pages} onClick={() => setPage(n => Math.min(pages, n + 1))}>下一页</UiButton></>) : null}
            <UiButton type="primary" onClick={p.onClose}>关闭</UiButton>
          </div>
        </div>
      }
    >
      <div className="td-modal-stack">
        {error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton onClick={() => setAttempt(n => n + 1)}>重试</UiButton>}>操作历史读取失败，请重试。</UiAlertBar> : null}
        <UiDetailTable
          rowKey={(r: PurchaseHistoryEntryDto) => r.id} loading={loading} data={[...items]} scroll={{ y: 360 }}
          columns={[
            { title: '时间', dataIndex: 'occurredAt', width: 168, render: (v: string) => formatTime(v) },
            { title: '操作', dataIndex: 'action', width: 96, render: (v: string) => ACTION_LABELS[v] ?? v },
            { title: '操作人', dataIndex: 'actorName', width: 96, render: (v: string | null) => v || '—' },
            { title: '版本变更', dataIndex: 'newVersion', width: 102, render: (_: unknown, r: PurchaseHistoryEntryDto) => (r.oldVersion === null ? `→ v${r.newVersion}` : `v${r.oldVersion} → v${r.newVersion}`) },
            { title: '操作单号', dataIndex: 'operationId', ellipsis: true },
          ]}
        />
      </div>
    </UiModal>
  );
}
