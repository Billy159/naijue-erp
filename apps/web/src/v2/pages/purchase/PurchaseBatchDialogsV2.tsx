import { UiAlertBar, UiButton, UiCellLink, UiDetailTable, UiModal } from '../../ui/index.ts';
export interface PurchaseBatchPreviewRow { readonly id: string; readonly number: string; readonly summary: string; readonly metric: string; readonly negative?: boolean }
export interface PurchaseBatchFailureRow { readonly id: string; readonly number: string; readonly summary: string; readonly message: string; readonly onOpen?: () => void }
export function PurchaseBatchApproveModalsV2(p: {
  confirmOpen: boolean; submitting: boolean; error: string; summaryText: string; items: readonly PurchaseBatchPreviewRow[];
  result: { readonly succeededCount: number; readonly failures: readonly PurchaseBatchFailureRow[] } | null;
  onCancelConfirm: () => void; onConfirm: () => void; onCloseResult: () => void;
}) {
  return (
    <>
      <UiModal
        visible={p.confirmOpen} title="确认批量审核进货单" width={640} onCancel={() => { if (!p.submitting) p.onCancelConfirm(); }}
        footer={<><UiButton disabled={p.submitting} onClick={p.onCancelConfirm}>取消</UiButton><UiButton type="primary" loading={p.submitting} disabled={p.items.length === 0} onClick={p.onConfirm}>{p.submitting ? '正在批量审核…' : `确认审核 (${p.items.length})`}</UiButton></>}
      >
        <div className="td-modal-stack">
          <p className="td-modal-meta-line">{p.summaryText}</p>
          <UiAlertBar tone="info" label="说明">审核后将逐张按进货/退货明细更新对应仓库库存；单张未通过不会影响其他单据正常审核。</UiAlertBar>
          {p.error ? <UiAlertBar tone="danger" label="审核失败">{p.error}</UiAlertBar> : null}
          <UiDetailTable
            rowKey={(r: PurchaseBatchPreviewRow) => r.id} data={[...p.items]} scroll={{ y: 280 }}
            columns={[
              { title: '进货单号', dataIndex: 'number', width: 156 },
              { title: '供应商 · 仓库', dataIndex: 'summary', ellipsis: true },
              { title: '应付净额', dataIndex: 'metric', width: 112, align: 'right' as const, render: (v: string, r: PurchaseBatchPreviewRow) => <span className={r.negative ? 'pu-neg' : undefined}>{v}</span> },
            ]}
          />
        </div>
      </UiModal>
      <UiModal visible={p.result !== null} title="批量审核结果" width={760} onCancel={p.onCloseResult} footer={<UiButton type="primary" onClick={p.onCloseResult}>我知道了</UiButton>}>
        {p.result ? (
          <div className="td-modal-stack">
            <UiAlertBar tone={p.result.failures.length > 0 ? 'warning' : 'success'} label="结果">已审核成功 {p.result.succeededCount} 张，未通过 {p.result.failures.length} 张。</UiAlertBar>
            {p.result.failures.length > 0 ? (
              <UiDetailTable
                rowKey={(r: PurchaseBatchFailureRow) => r.id} data={[...p.result.failures]} scroll={{ y: 280 }}
                columns={[
                  { title: '进货单号', dataIndex: 'number', width: 152 },
                  { title: '供应商 · 仓库', dataIndex: 'summary', width: 204, ellipsis: true },
                  { title: '未通过原因', dataIndex: 'message' },
                  { title: '操作', dataIndex: 'op', width: 64, align: 'right' as const, render: (_: unknown, r: PurchaseBatchFailureRow) => (r.onOpen ? <UiCellLink onClick={() => { p.onCloseResult(); r.onOpen?.(); }}>查看</UiCellLink> : null) },
                ]}
              />
            ) : null}
          </div>
        ) : null}
      </UiModal>
    </>
  );
}
