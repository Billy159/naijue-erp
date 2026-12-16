import { UiButton, UiModal } from '../../ui/index.ts';
import type { SalesMatrixDraftRow, V2SalesMatrixSession } from './session.ts';

export interface SalesSpecMergePrompt {
  readonly rowId: string;
  readonly kind: 'color' | 'fit' | 'size';
  readonly nextId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly nextColorName: string;
  readonly nextFitName: string;
  readonly nextSizeName: string;
  readonly movingQuantity: string;
}

export function SalesEditableRowModalsV2(p: {
  matrix: V2SalesMatrixSession;
  busy: boolean;
  deleting: { readonly rowId: string; readonly label: string } | null;
  onCloseDeleting: () => void;
  onDeletedRow: (undo: { row: SalesMatrixDraftRow; index: number; label: string }) => void;
  mergePrompt: SalesSpecMergePrompt | null;
  onCloseMergePrompt: () => void;
  zeroConfirmRowId: string | null;
  onCloseZeroConfirm: () => void;
  onClearRowError: (rowKey: string) => void;
}) {
  return (
    <>
      <UiModal
        visible={p.deleting !== null}
        title="删掉这条明细吗？"
        width={420}
        onCancel={p.onCloseDeleting}
        footer={
          <>
            <UiButton onClick={p.onCloseDeleting}>取消</UiButton>
            <UiButton
              type="primary"
              status="danger"
              disabled={p.busy}
              onClick={() => {
                if (p.deleting) {
                  p.onClearRowError(p.deleting.rowId);
                  const removed = p.matrix.removeRow(p.deleting.rowId);
                  if (removed) p.onDeletedRow({ row: removed.row, index: removed.index, label: p.deleting.label });
                }
                p.onCloseDeleting();
              }}
            >
              确认删除
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>{p.deleting?.label}：只从这张单里删，不会删除商品资料。</p>
      </UiModal>

      <UiModal
        visible={p.mergePrompt !== null}
        title="合并到已有明细吗？"
        width={440}
        onCancel={p.onCloseMergePrompt}
        footer={
          <>
            <UiButton onClick={p.onCloseMergePrompt}>取消</UiButton>
            <UiButton
              type="primary"
              disabled={p.busy}
              onClick={() => {
                if (!p.mergePrompt) return;
                p.matrix.replaceRowSpec(p.mergePrompt.rowId, p.mergePrompt.kind, p.mergePrompt.nextId, true);
                p.onCloseMergePrompt();
              }}
            >
              确认合并
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          {p.mergePrompt?.productCode} {p.mergePrompt?.productName} · {p.mergePrompt?.nextColorName} / {p.mergePrompt?.nextFitName} / {p.mergePrompt?.nextSizeName}：
          原行 {p.mergePrompt?.movingQuantity ?? ''} 件将合并到本单已有的同规格同价明细中。
        </p>
      </UiModal>

      <UiModal
        visible={p.zeroConfirmRowId !== null}
        title="按 0 元录入吗？"
        width={420}
        onCancel={p.onCloseZeroConfirm}
        footer={
          <>
            <UiButton onClick={p.onCloseZeroConfirm}>取消</UiButton>
            <UiButton
              type="primary"
              onClick={() => {
                if (p.zeroConfirmRowId) {
                  p.onClearRowError(p.zeroConfirmRowId);
                  p.matrix.updateRowPricing(p.zeroConfirmRowId, { zeroConfirmed: true });
                }
                p.onCloseZeroConfirm();
              }}
            >
              确认 0 元录入
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>这条明细的单价是 0 元，不算赠品，审核时仍会计入库存变动并参与销售数量统计。</p>
      </UiModal>
    </>
  );
}
