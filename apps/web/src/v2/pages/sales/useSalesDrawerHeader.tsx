import { useMemo } from 'react';
import type { SalesDetailDto } from '../../../sales/contracts.ts';
import { UiActionMenu, UiButton, UiDocumentStatus, UiScanToggleButton } from '../../ui/index.ts';
import { type SalesDrawerConfirmAction } from './SalesDrawerModalsV2.tsx';
import type {
  DocumentLabelLineInput as SalesLabelLineInput,
  DocumentLabelModalRequest as SalesLabelModalRequest,
} from '../labels/DocumentLabelModalHostV2.tsx';
import { downloadSalesWorkbook } from './sales-drawer-helpers.ts';
import { getSalesRoleCapabilities } from './sales-v2-core.ts';

interface HeaderOptions {
  data: SalesDetailDto | null | undefined;
  caps: ReturnType<typeof getSalesRoleCapabilities>;
  scanPendingCount: number;
  toggleScan(): void;
  handleSaveCreate(andApprove: boolean): void;
  handleSaveExisting(): void;
  requestExistingApprove(): void;
  beginEditExisting(detail: SalesDetailDto): void;
  setLabelModal(request: SalesLabelModalRequest): void;
  setNotice(message: string): void;
  setPrintOpen(open: boolean): void;
  setHistoryOpen(open: boolean): void;
  setConfirm(action: SalesDrawerConfirmAction): void;
  isCreate: boolean;
  existingDirty: boolean;
  splitActive: boolean;
  isHistoryDoc: boolean;
  canOutput: boolean;
  canEditDraft: boolean;
  editing: boolean;
  preservingEdit: boolean;
  unsupportedEdit: boolean;
  canApproveThisDoc: boolean;
  retiredExchange: boolean;
  salespersonBelowMin: boolean;
  scanOpen: boolean;
  busy: boolean;
  customerRefreshing: boolean;
  sizeGroupBlocked: boolean;
  approving: boolean;
  autoEditPending: boolean;
  preparing: boolean;
  canScan: boolean;
  hasHistory: boolean;
}

export function useSalesDrawerHeader(options: HeaderOptions) {
  const {
    data, caps, isCreate, existingDirty, splitActive, isHistoryDoc, canOutput, canEditDraft,
    editing, preservingEdit, unsupportedEdit, canApproveThisDoc, retiredExchange, salespersonBelowMin,
    scanOpen, busy, customerRefreshing, scanPendingCount, sizeGroupBlocked, approving, autoEditPending,
    preparing, toggleScan, handleSaveCreate, handleSaveExisting, requestExistingApprove, beginEditExisting,
    setLabelModal, setNotice, setPrintOpen, setHistoryOpen, setConfirm, canScan, hasHistory,
  } = options;
  const h = data?.document.header;
  const docLabelLines: SalesLabelLineInput[] = useMemo(() => {
    if (!data || data.document.header.status === 'VOID') return [];
    return data.document.lines.map(ln => ({
      skuId: ln.skuId,
      productCode: ln.snapshot.productCode ?? '',
      productName: ln.snapshot.productName ?? '',
      colorName: ln.snapshot.colorName ?? '',
      fitName: ln.snapshot.fitName ?? '',
      sizeName: ln.snapshot.sizeName ?? '',
      quantity: ln.quantity,
    }));
  }, [data]);

  const openWholeDocLabels = () => {
    if (!caps.canPrintLabels || !h || !canOutput || docLabelLines.length === 0) return;
    setLabelModal({ kind: 'whole', title: `${h.number} · 整单打印吊牌`, lines: docLabelLines });
  };

  const drawerTitle = (
    <div className="td-head-left">
      <span className="td-doc-no">{isCreate ? '新增销货单' : (h?.number ?? '销货单详情')}</span>
      <UiDocumentStatus status={isCreate ? 'DRAFT' : (h?.status ?? 'DRAFT')} />
      {existingDirty ? (
        <span className="td-save-state is-dirty">· 有未保存修改</span>
      ) : !isCreate && h?.status === 'APPROVED' && !splitActive ? (
        <span className="td-save-state">修改前请先弃审</span>
      ) : !isCreate && isHistoryDoc && !splitActive ? (
        <span className="td-save-state">历史归档单据</span>
      ) : null}
    </div>
  );

  const collapseOutputIntoMore = Boolean(!isCreate && h && splitActive);
  const handleExportWorkbook = () => {
    if (!data || !canOutput) return;
    try {
      downloadSalesWorkbook(data);
    } catch {
      setNotice('导出 Excel 失败，请稍后重试。');
    }
  };
  const moreMenuItems = [
    ...(collapseOutputIntoMore ? [{ key: 'export', label: '导出 Excel', disabled: !canOutput }] : []),
    ...(collapseOutputIntoMore && h?.status !== 'VOID' && caps.canPrintLabels
      ? [{ key: 'labels', label: '打印吊牌', disabled: !canOutput || docLabelLines.length === 0 }]
      : []),
    ...(!isCreate && hasHistory ? [{ key: 'history', label: '操作历史', dividerBefore: collapseOutputIntoMore }] : []),
    ...(!isCreate && h?.status === 'DRAFT' && canEditDraft ? [{ key: 'void', label: '删除销货单', danger: true, dividerBefore: true }] : []),
  ];

  const hasRightPrimaryAction = isCreate
    || editing
    || preservingEdit
    || (canEditDraft && h?.status === 'DRAFT' && (!unsupportedEdit || canApproveThisDoc))
    || (canApproveThisDoc && h?.status === 'DRAFT')
    || (caps.canUnapprove && !retiredExchange && h?.status === 'APPROVED');
  const outputDisabledTitle = existingDirty ? '请先保存当前修改后再输出' : undefined;
  const belowMinBlockTitle = salespersonBelowMin ? '有商品成交单价低于销售底价，营业员无法审核，请调高单价或先保存草稿联系主管审核' : undefined;

  const drawerExtra = isCreate ? (
    <div className="td-head-actions">
      <UiScanToggleButton
        mode="edit"
        open={scanOpen}
        disabled={busy || !canScan}
        onClick={toggleScan}
      />
      <span className="td-head-sep" aria-hidden="true" />
      <UiButton
        type={caps.canApprove ? 'secondary' : 'primary'}
        disabled={busy || customerRefreshing || scanPendingCount > 0 || sizeGroupBlocked}
        onClick={() => void handleSaveCreate(false)}
      >
        {busy && !approving ? '保存中…' : '保存'}
      </UiButton>
      {caps.canApprove ? (
        <UiButton
          type="primary"
          disabled={busy || customerRefreshing || scanPendingCount > 0 || sizeGroupBlocked}
          title={belowMinBlockTitle}
          onClick={() => void handleSaveCreate(true)}
        >
          {approving ? '保存并审核中…' : '保存并审核'}
        </UiButton>
      ) : null}
    </div>
  ) : h && !autoEditPending ? (
    <div className="td-head-actions">
      <UiButton disabled={!canOutput} title={outputDisabledTitle} onClick={() => setPrintOpen(true)}>
        打印
      </UiButton>
      {!splitActive ? (
        <UiButton disabled={!canOutput} title={outputDisabledTitle} onClick={handleExportWorkbook}>
          导出 Excel
        </UiButton>
      ) : null}
      {!splitActive && h.status !== 'VOID' && caps.canPrintLabels ? (
        <UiButton disabled={!canOutput || docLabelLines.length === 0} title={outputDisabledTitle} onClick={openWholeDocLabels}>
          打印吊牌
        </UiButton>
      ) : null}
      {!editing ? (
        <UiScanToggleButton mode="readonly" open={scanOpen} onClick={toggleScan} />
      ) : null}
      {moreMenuItems.length > 0 ? (
        <UiActionMenu
          label="更多"
          buttonType="secondary"
          items={moreMenuItems}
          disabled={busy}
          onSelect={key => {
            if (key === 'export') handleExportWorkbook();
            else if (key === 'labels') openWholeDocLabels();
            else if (key === 'history') setHistoryOpen(true);
            else if (key === 'void') setConfirm('VOID');
          }}
        />
      ) : null}
      {hasRightPrimaryAction ? <span className="td-head-sep" aria-hidden="true" /> : null}
      {editing ? (
        <>
          <UiScanToggleButton
            mode="edit"
            open={scanOpen}
            disabled={busy || !canScan}
            onClick={toggleScan}
          />
          <UiButton
            type={canApproveThisDoc ? 'secondary' : 'primary'}
            disabled={busy || customerRefreshing || !existingDirty || scanPendingCount > 0 || sizeGroupBlocked}
            title={!existingDirty ? '暂无未保存修改' : undefined}
            onClick={() => void handleSaveExisting()}
          >
            {busy && !preparing ? '保存中…' : '保存'}
          </UiButton>
          {canApproveThisDoc ? (
            <UiButton
              type="primary"
              disabled={busy || customerRefreshing || scanPendingCount > 0 || sizeGroupBlocked}
              title={belowMinBlockTitle}
              onClick={requestExistingApprove}
            >
              {preparing ? '处理中…' : existingDirty ? '保存并审核' : '审核'}
            </UiButton>
          ) : null}
        </>
      ) : preservingEdit ? (
        <>
          <UiButton
            type={canApproveThisDoc ? 'secondary' : 'primary'}
            disabled={busy || !existingDirty}
            title={!existingDirty ? '暂无未保存修改' : undefined}
            onClick={() => void handleSaveExisting()}
          >
            {busy && !preparing ? '保存中…' : '保存'}
          </UiButton>
          {canApproveThisDoc ? (
            <UiButton
              type="primary"
              disabled={busy}
              title={belowMinBlockTitle}
              onClick={requestExistingApprove}
            >
              {preparing ? '处理中…' : existingDirty ? '保存并审核' : '审核'}
            </UiButton>
          ) : null}
        </>
      ) : (canEditDraft || canApproveThisDoc) && h.status === 'DRAFT' ? (
        <>
          {canEditDraft && !unsupportedEdit ? <UiButton disabled={busy} onClick={() => { if (data) void beginEditExisting(data); }}>重试编辑</UiButton> : null}
          {canApproveThisDoc ? (
            <UiButton type="primary" disabled={busy} title={belowMinBlockTitle} onClick={requestExistingApprove}>审核</UiButton>
          ) : null}
        </>
      ) : caps.canUnapprove && !retiredExchange && h.status === 'APPROVED' ? (
        <UiButton disabled={busy} onClick={() => setConfirm('UNAPPROVE')}>弃审</UiButton>
      ) : null}
    </div>
  ) : null;

  return { drawerTitle, drawerExtra };
}
