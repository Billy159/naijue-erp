import { UiAlertBar, UiBatchExportDialog, UiButton, UiCellLink, UiDetailTable, UiModal } from '../../ui/index.ts';
import type { NormalTransferRow } from './session.ts';
import { transferCount } from '../../../transfers/format.ts';

export interface BatchApprovePreviewRow {
  readonly id: string;
  readonly number: string;
  readonly summary: string;
  readonly metric: string;
}

export interface BatchApproveFailureRow {
  readonly id: string;
  readonly number: string;
  readonly summary: string;
  readonly message: string;
  readonly onOpen?: () => void;
}

export function TransferBatchApproveModals(p: {
  confirmOpen: boolean;
  submitting: boolean;
  error: string;
  summaryText: string;
  items: readonly BatchApprovePreviewRow[];
  result: { readonly succeededCount: number; readonly failures: readonly BatchApproveFailureRow[] } | null;
  onCancelConfirm: () => void;
  onConfirm: () => void;
  onCloseResult: () => void;
}) {
  return (
    <>
      <UiModal
        visible={p.confirmOpen}
        title="确认批量审核调拨单"
        width={640}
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
            审核后将逐张扣减调出仓库存、增加调入仓库存；单张未通过不会影响其他单据正常审核。
          </UiAlertBar>
          {p.error ? <UiAlertBar tone="danger" label="审核失败">{p.error}</UiAlertBar> : null}
          <UiDetailTable
            rowKey={(r: BatchApprovePreviewRow) => r.id}
            data={[...p.items]}
            scroll={{ y: 280 }}
            columns={[
              { title: '调拨单号', dataIndex: 'number', width: 148 },
              { title: '调拨方向', dataIndex: 'summary', ellipsis: true },
              { title: '数量', dataIndex: 'metric', width: 88, align: 'right' as const },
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
                rowKey={(r: BatchApproveFailureRow) => r.id}
                data={[...p.result.failures]}
                scroll={{ y: 280 }}
                columns={[
                  { title: '调拨单号', dataIndex: 'number', width: 148 },
                  { title: '未通过原因', dataIndex: 'message', ellipsis: true },
                  {
                    title: '操作',
                    dataIndex: 'op',
                    width: 64,
                    align: 'right' as const,
                    render: (_: unknown, row: BatchApproveFailureRow) =>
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

export function TransferBatchExportModal(p: {
  rows: readonly NormalTransferRow[] | null;
  summaryQty: string;
  onCancel: () => void;
  onSubmit: (signal: AbortSignal) => Promise<void>;
  onDone: () => void;
}) {
  if (!p.rows) return null;
  const rows = [...p.rows];
  return (
    <UiBatchExportDialog
      title="合并导出银泰模版"
      onCancel={p.onCancel}
      onSubmit={p.onSubmit}
      onDone={p.onDone}
    >
      <p className="td-modal-meta-line">
        共 <strong>{rows.length}</strong> 张调拨单，涉及商品合计 <strong>{p.summaryQty}</strong> 件；相同款号/颜色/尺码将自动合并数量。
      </p>
      <UiDetailTable
        rowKey={(r: NormalTransferRow) => r.id}
        data={rows}
        scroll={{ y: 280 }}
        columns={[
          { title: '日期', dataIndex: 'businessDate', width: 100 },
          { title: '调拨单号', dataIndex: 'number', width: 146 },
          { title: '出库仓', dataIndex: 'fromWarehouseName', ellipsis: true },
          { title: '入库仓', dataIndex: 'toWarehouseName', ellipsis: true },
          {
            title: '数量',
            dataIndex: 'totalQuantity',
            width: 76,
            align: 'right' as const,
            render: (val: string | null) => val === null ? '—' : transferCount(val.startsWith('-') ? val.slice(1) : val),
          },
        ]}
      />
    </UiBatchExportDialog>
  );
}
