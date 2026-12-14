import { UiAlertBar, UiButton, UiCellLink, UiDetailTable, UiModal } from '../../ui/index.ts';

export interface SalesBatchApprovePreviewRow {
  readonly id: string;
  readonly number: string;
  readonly summary: string;
  readonly metric: string;
}

export interface SalesBatchApproveFailureRow {
  readonly id: string;
  readonly number: string;
  readonly summary: string;
  readonly message: string;
  readonly onOpen?: () => void;
}

export function SalesBatchApproveModals(p: {
  confirmOpen: boolean;
  submitting: boolean;
  error: string;
  summaryText: string;
  impactText: string;
  items: readonly SalesBatchApprovePreviewRow[];
  result: { readonly succeededCount: number; readonly failures: readonly SalesBatchApproveFailureRow[] } | null;
  onCancelConfirm: () => void;
  onConfirm: () => void;
  onCloseResult: () => void;
}) {
  return (
    <>
      <UiModal
        visible={p.confirmOpen}
        title="确认批量审核销货单"
        width={660}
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
          <UiAlertBar tone="info" label="说明">
            {p.impactText}
          </UiAlertBar>
          {p.error ? <UiAlertBar tone="danger" label="审核失败">{p.error}</UiAlertBar> : null}
          <UiDetailTable
            rowKey={(r: SalesBatchApprovePreviewRow) => r.id}
            data={[...p.items]}
            scroll={{ y: 280 }}
            columns={[
              { title: '销货单号', dataIndex: 'number', width: 152 },
              { title: '营业厅 / 营业员', dataIndex: 'summary', ellipsis: true },
              { title: '应收净额', dataIndex: 'metric', width: 112, align: 'right' as const },
            ]}
          />
        </div>
      </UiModal>

      <UiModal
        visible={p.result !== null}
        title="批量审核结果"
        width={680}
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
                rowKey={(r: SalesBatchApproveFailureRow) => r.id}
                data={[...p.result.failures]}
                scroll={{ y: 280 }}
                columns={[
                  { title: '销货单号', dataIndex: 'number', width: 152 },
                  { title: '未通过原因', dataIndex: 'message', ellipsis: true },
                  {
                    title: '操作',
                    dataIndex: 'op',
                    width: 64,
                    align: 'right' as const,
                    render: (_: unknown, row: SalesBatchApproveFailureRow) =>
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
