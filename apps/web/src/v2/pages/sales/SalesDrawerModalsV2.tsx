import { entityId } from '../../../../../../packages/domain/src/values.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { SalesDetailDto } from '../../../sales/contracts.ts';
import type { SalesHistoryReader } from '../../../sales/history-http-reader.ts';
import type { HttpQueryError } from '../../../transport/http-query.ts';
import { UiButton, UiDocumentHistoryModal, UiModal } from '../../ui/index.ts';
import {
  DocumentLabelModalHostV2,
  type DocumentLabelModalRequest as SalesLabelModalRequest,
} from '../labels/DocumentLabelModalHostV2.tsx';
import { SalesSlipPrintModalV2 } from './SalesSlipPrintModalV2.tsx';
import type { SalesNegativeStockModalState } from './sales-drawer-helpers.ts';
import type { SalesBelowMinimumItem, SalespersonSpecialBlockInfo } from './sales-v2-core.ts';

export type SalesDrawerConfirmAction = 'APPROVE' | 'UNAPPROVE' | 'VOID';

export interface SalesBelowMinModalState {
  readonly intent: 'SAVE_CREATE' | 'APPROVE_CREATE' | 'SAVE_EXISTING' | 'APPROVE_EXISTING' | 'BLOCK_APPROVE';
  readonly items: readonly SalesBelowMinimumItem[];
}

export function SalesDrawerModalsV2(p: {
  busy: boolean;
  isCreate: boolean;
  editing: boolean;
  existingDirty: boolean;
  canEditDraft: boolean;
  docId: string | null;
  docNumber: string | undefined;
  data: SalesDetailDto | undefined;
  scope: ReadScope;
  historyReader: SalesHistoryReader | undefined;
  denied: (error: HttpQueryError) => void;
  uncertainRecoveryVisible: boolean;
  uncertainNotice: string | null | undefined;
  onCloseRecovery: () => void;
  onCheckReceipt: () => void;
  onReplayOriginal: () => void;
  belowMinModal: SalesBelowMinModalState | null;
  hideMinimumPrice?: boolean;
  onCloseBelowMinModal: () => void;
  specialBlockModal: SalespersonSpecialBlockInfo | null;
  onCloseSpecialBlockModal: () => void;
  isRestrictedApprover: boolean;
  onSaveCreate: (andApprove: boolean, skipBelowMinConfirm?: boolean) => void;
  onSaveExisting: (skipBelowMinConfirm?: boolean) => void;
  onSetConfirm: (action: SalesDrawerConfirmAction | null) => void;
  negativeStockModal: SalesNegativeStockModalState | null;
  onCloseNegativeStockModal: (target: SalesNegativeStockModalState | null) => void;
  onConfirmNegativeStockApprove: () => void;
  confirm: SalesDrawerConfirmAction | null;
  onConfirmStatusAction: () => void;
  discardOpen: boolean;
  onCloseDiscard: () => void;
  onConfirmDiscard: () => void;
  historyOpen: boolean;
  onCloseHistory: () => void;
  printOpen: boolean;
  onClosePrint: () => void;
  labelModal: SalesLabelModalRequest | null;
  onCloseLabelModal: () => void;
}) {
  const confirmMeta = p.confirm === 'APPROVE'
    ? {
        title: p.existingDirty ? '保存并审核销货单' : '确认审核销货单',
        body: p.existingDirty
          ? `将先保存「${p.docNumber}」的最新修改，随后立即按本单更新库存和收退款流水，确认继续吗？`
          : `审核后「${p.docNumber}」将立即更新库存和收退款流水，确认继续吗？`,
        confirmText: p.existingDirty ? '保存并审核' : '确认审核',
        danger: false,
      }
    : p.confirm === 'UNAPPROVE'
      ? { title: '确认弃审销货单', body: `弃审后「${p.docNumber}」将撤回本次库存与结算变动，恢复为未审核并可直接修改，确认继续吗？`, confirmText: '确认弃审', danger: false }
      : p.confirm === 'VOID'
        ? { title: '确认删除销货单', body: `删除后「${p.docNumber}」将从列表移除且不可恢复，确认继续吗？`, confirmText: '确认删除', danger: true }
        : null;

  return (
    <>
      <UiModal
        visible={p.uncertainRecoveryVisible}
        title="正在确认保存结果"
        width={460}
        onCancel={p.onCloseRecovery}
        footer={
          <>
            <UiButton onClick={p.onCheckReceipt}>查一下结果</UiButton>
            <UiButton type="primary" onClick={p.onReplayOriginal}>重新发送</UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>{p.uncertainNotice ?? '刚才网络波动，暂不确定是否已存好。可先查一下保存结果，确认未保存再重发。'}</p>
      </UiModal>

      <UiModal
        visible={p.specialBlockModal !== null}
        title={p.specialBlockModal?.title ?? '当前单据营业员无法审核'}
        width={480}
        onCancel={p.onCloseSpecialBlockModal}
        footer={
          <>
            <UiButton onClick={p.onCloseSpecialBlockModal}>我知道了</UiButton>
            {p.isCreate ? (
              <UiButton
                type="primary"
                disabled={p.busy}
                onClick={() => {
                  p.onCloseSpecialBlockModal();
                  p.onSaveCreate(false, true);
                }}
              >
                仅保存草稿
              </UiButton>
            ) : p.editing && p.existingDirty ? (
              <UiButton
                type="primary"
                disabled={p.busy}
                onClick={() => {
                  p.onCloseSpecialBlockModal();
                  p.onSaveExisting(true);
                }}
              >
                仅保存草稿
              </UiButton>
            ) : null}
          </>
        }
      >
        <p style={{ margin: 0 }}>{p.specialBlockModal?.body}</p>
      </UiModal>

      <UiModal
        visible={p.belowMinModal !== null}
        title={p.belowMinModal?.intent === 'BLOCK_APPROVE' ? '成交单价低于销售底价，无法审核' : '成交单价低于销售底价，确认继续吗？'}
        width={p.hideMinimumPrice || p.belowMinModal?.intent === 'BLOCK_APPROVE' ? 500 : 600}
        onCancel={p.onCloseBelowMinModal}
        footer={
          p.belowMinModal?.intent === 'BLOCK_APPROVE' ? (
            <>
              <UiButton onClick={p.onCloseBelowMinModal}>我知道了</UiButton>
              {p.isCreate ? (
                <UiButton
                  type="primary"
                  disabled={p.busy}
                  onClick={() => {
                    p.onCloseBelowMinModal();
                    p.onSaveCreate(false, true);
                  }}
                >
                  仅保存草稿
                </UiButton>
              ) : p.editing && p.existingDirty ? (
                <UiButton
                  type="primary"
                  disabled={p.busy}
                  onClick={() => {
                    p.onCloseBelowMinModal();
                    p.onSaveExisting(true);
                  }}
                >
                  仅保存草稿
                </UiButton>
              ) : null}
            </>
          ) : (
            <>
              <UiButton onClick={p.onCloseBelowMinModal}>返回修改</UiButton>
              <UiButton
                type="primary"
                status="danger"
                disabled={p.busy}
                onClick={() => {
                  const intent = p.belowMinModal?.intent;
                  p.onCloseBelowMinModal();
                  if (intent === 'SAVE_CREATE') p.onSaveCreate(false, true);
                  else if (intent === 'APPROVE_CREATE') p.onSaveCreate(true, true);
                  else if (intent === 'SAVE_EXISTING') p.onSaveExisting(true);
                  else if (intent === 'APPROVE_EXISTING') p.onSetConfirm('APPROVE');
                }}
              >
                {p.belowMinModal?.intent === 'APPROVE_CREATE' || p.belowMinModal?.intent === 'APPROVE_EXISTING' ? '确认并审核' : '确认保存'}
              </UiButton>
            </>
          )
        }
      >
        <p className="td-confirm-lead">
          {p.belowMinModal?.intent === 'BLOCK_APPROVE'
            ? <>共 <strong>{p.belowMinModal.items.length}</strong> 款商品低于销售底价，营业员不可审核，可调整单价或先存草稿后联系仓库人员、财务或管理员：</>
            : <>共 <strong>{p.belowMinModal?.items.length ?? 0}</strong> 款商品成交单价低于销售底价，请核对后再继续：</>}
        </p>
        <div className="td-confirm-table-wrap">
          <table className="td-confirm-table">
            <thead>
              <tr>
                <th>商品 / 规格</th>
                <th className="is-num">成交单价</th>
                {!(p.hideMinimumPrice || p.belowMinModal?.intent === 'BLOCK_APPROVE') ? (
                  <>
                    <th className="is-num">最低售价</th>
                    <th className="is-num">低于底价</th>
                  </>
                ) : (
                  <th className="is-num">校验状态</th>
                )}
              </tr>
            </thead>
            <tbody>
              {(p.belowMinModal?.items ?? []).map(item => (
                <tr key={item.rowKey}>
                  <td>
                    <div className="td-confirm-prod">
                      <div className="td-confirm-prod-main">
                        <span className="td-confirm-code">{item.productCode || item.productLabel}</span>
                        {item.productName ? <span className="td-confirm-name" title={item.productName}>{item.productName}</span> : null}
                      </div>
                      {item.specLabel ? <span className="td-confirm-spec">{item.specLabel}</span> : null}
                    </div>
                  </td>
                  <td className="is-num">
                    <span className={p.belowMinModal?.intent === 'BLOCK_APPROVE' ? 'td-confirm-num-danger' : 'td-confirm-num-warn'}>
                      ¥{item.dealPrice}{item.afterOrderDiscount ? '（含抹零）' : ''}
                    </span>
                  </td>
                  {!(p.hideMinimumPrice || p.belowMinModal?.intent === 'BLOCK_APPROVE') ? (
                    <>
                      <td className="is-num">
                        <span className="td-confirm-num-strong">¥{item.minimumPrice}</span>
                      </td>
                      <td className="is-num">
                        <span className="td-confirm-pill-danger">
                          {item.diffAmount ? `-¥${item.diffAmount}` : '—'}
                        </span>
                      </td>
                    </>
                  ) : (
                    <td className="is-num">
                      <span className="td-confirm-pill-danger">低于销售底价</span>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </UiModal>

      <UiModal
        visible={p.negativeStockModal !== null}
        title={p.negativeStockModal?.allowNegativeStock ? '审核后将产生负库存，确认继续审核吗？' : '当前库存不足，无法审核'}
        width={600}
        onCancel={() => p.onCloseNegativeStockModal(p.negativeStockModal)}
        footer={
          p.negativeStockModal?.allowNegativeStock ? (
            <>
              <UiButton onClick={() => p.onCloseNegativeStockModal(p.negativeStockModal)}>
                {p.canEditDraft || p.negativeStockModal?.wasCreate ? '返回修改' : '取消'}
              </UiButton>
              <UiButton
                type="primary"
                status="danger"
                disabled={p.busy}
                onClick={p.onConfirmNegativeStockApprove}
              >
                确认负库存审核
              </UiButton>
            </>
          ) : (
            <UiButton type="primary" onClick={() => p.onCloseNegativeStockModal(p.negativeStockModal)}>
              我知道了
            </UiButton>
          )
        }
      >
        <p className="td-confirm-lead">
          {p.negativeStockModal?.allowNegativeStock
            ? <>「<strong>{p.negativeStockModal.warehouseName}</strong>」共 <strong>{p.negativeStockModal.items.length}</strong> 款商品审核后将变为负库存，单据已保存，请核对当前库存后再确认审核：</>
            : p.isRestrictedApprover
              ? <>「<strong>{p.negativeStockModal?.warehouseName ?? '当前出库仓'}</strong>」库存不足，营业员不可负库存审核，单据已存为草稿，请调整数量或联系仓库人员、财务或管理员审核：</>
              : <>「<strong>{p.negativeStockModal?.warehouseName ?? '当前出库仓'}</strong>」不允许负库存审核，单据已存为草稿，请补货或调整数量：</>}
        </p>
        <div className="td-confirm-table-wrap">
          <table className="td-confirm-table">
            <thead>
              <tr>
                <th>商品 / 规格</th>
                <th className="is-num">当前库存</th>
                <th className="is-num">本次出库</th>
                <th className="is-num">审核后</th>
              </tr>
            </thead>
            <tbody>
              {(p.negativeStockModal?.items ?? []).map(item => (
                <tr key={item.skuId}>
                  <td>
                    <div className="td-confirm-prod">
                      <div className="td-confirm-prod-main">
                        <span className="td-confirm-code">{item.code}</span>
                        {item.name ? <span className="td-confirm-name" title={item.name}>{item.name}</span> : null}
                      </div>
                      {item.spec ? <span className="td-confirm-spec">{item.spec}</span> : null}
                    </div>
                  </td>
                  <td className="is-num">
                    <span className="td-confirm-num-strong">{item.currentQuantity} 件</span>
                  </td>
                  <td className="is-num">{item.outQuantity} 件</td>
                  <td className="is-num">
                    <span className="td-confirm-pill-danger">{item.afterQuantity} 件</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </UiModal>

      <UiModal
        visible={confirmMeta !== null}
        title={confirmMeta?.title ?? ''}
        width={440}
        onCancel={() => p.onSetConfirm(null)}
        footer={
          <>
            <UiButton onClick={() => p.onSetConfirm(null)}>取消</UiButton>
            <UiButton
              type="primary"
              {...(confirmMeta?.danger ? { status: 'danger' as const } : {})}
              disabled={p.busy}
              onClick={p.onConfirmStatusAction}
            >
              {confirmMeta?.confirmText ?? '确定'}
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>{confirmMeta?.body}</p>
      </UiModal>

      <UiModal
        visible={p.discardOpen}
        title="这张销货单还没保存"
        width={420}
        onCancel={p.onCloseDiscard}
        footer={
          <>
            <UiButton onClick={p.onCloseDiscard}>继续编辑</UiButton>
            <UiButton type="primary" status="danger" disabled={p.busy} onClick={p.onConfirmDiscard}>放弃修改</UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>刚才改的内容还没存，直接离开会丢失，要继续吗？</p>
      </UiModal>

      <UiDocumentHistoryModal
        visible={p.historyOpen}
        documentId={p.docId}
        title={p.docNumber ? `操作历史 · ${p.docNumber}` : '销货单操作历史'}
        subtitle="仅显示本系统已记录的保存、审核、弃审和删除；旧系统操作记录未必保留。"
        scope={p.scope}
        {...(p.historyReader?.readHistory && p.docId
          ? {
              readPage: (page, pageSize, signal) =>
                p.historyReader!.readHistory!({
                  parameters: { salesId: entityId('sales', p.docId!), page, pageSize },
                  signal,
                  identity: p.scope.identity,
                  routeInstanceId: p.scope.routeInstanceId,
                  entityId: p.docId!,
                }),
            }
          : {})}
        onClose={p.onCloseHistory}
        denied={p.denied}
      />

      <SalesSlipPrintModalV2
        visible={p.printOpen}
        detail={p.data ?? null}
        onClose={p.onClosePrint}
      />

      <DocumentLabelModalHostV2
        request={p.labelModal}
        onClose={p.onCloseLabelModal}
      />
    </>
  );
}
