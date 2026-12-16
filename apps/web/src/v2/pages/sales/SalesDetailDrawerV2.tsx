import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import { salesDocumentOutput } from '../../../components/document-output-contracts.ts';
import { createDocumentWorkbook } from '../../../components/workbook-export.ts';
import { salesExchangeSummary, salesQuantitySummary, salesSignedFlowSummary } from '../../../documents/sales-detail-summary.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import { LatestQuery } from '../../../loading/latest-query.ts';
import type { SalesDetailDto, SalesDetailQuery } from '../../../sales/contracts.ts';
import { SalesCommandError } from '../../../sales/commands/contracts.ts';
import { salesInputMoney } from '../../../sales/commands/form-model.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import {
  UiActionMenu,
  UiAlertBar,
  UiButton,
  UiDocumentHistoryModal,
  UiDocumentStatus,
  UiDrawer,
  UiModal,
  UiScanToggleButton,
} from '../../ui/index.ts';
import { SalesDetailCategoryFooter } from './SalesCategoryCell.tsx';
import {
  SalesEditableBodyV2,
  type SalesEditableFooterStats,
  type SalesHeaderFieldErrors,
  type SalesSkuRowError,
} from './SalesEditableBodyV2.tsx';
import {
  DocumentLabelModalHostV2,
  type DocumentLabelLineInput as SalesLabelLineInput,
  type DocumentLabelModalRequest as SalesLabelModalRequest,
} from '../labels/DocumentLabelModalHostV2.tsx';
import { SalesProductSidePanelV2, type SalesViewedProductTarget } from './SalesProductSidePanelV2.tsx';
import { SalesReadBodyV2 } from './SalesReadBodyV2.tsx';
import { SalesScanEditablePaneV2, SalesScanReadOnlyPaneV2 } from './SalesScanPaneV2.tsx';
import { SalesSlipPrintModalV2 } from './SalesSlipPrintModalV2.tsx';
import {
  computeSalesMatrixMoney,
  findBelowMinimumMatrixRows,
  formatMinorToYuan,
  getSalesRoleCapabilities,
  isCurrentPureReturn,
  isExplicitZeroSettlementRow,
  isLegacyExchangeSale,
  isNonRetailCustomer,
  ownsSalesDraft,
  parseYuanToMinor,
  requiresPreservingFactsMode,
  resolveSalesRowPriceDisplay,
  salesRowNeedsZeroConfirmation,
  type SalesBelowMinimumItem,
} from './sales-v2-core.ts';
import { canLeaveV2Sales, type V2SalesSession } from './session.ts';

function downloadSalesWorkbook(detail: SalesDetailDto): void {
  const bytes = createDocumentWorkbook(salesDocumentOutput(detail));
  const safeNo = detail.document.header.number.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 100);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = `销货单-${safeNo}-v${detail.document.header.version}.xlsx`;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function findBelowMinimumDetailLines(detail: SalesDetailDto): readonly SalesBelowMinimumItem[] {
  const out: SalesBelowMinimumItem[] = [];
  for (const line of detail.document.lines) {
    if (line.isGift === true || BigInt(line.quantity) <= 0n) continue;
    const minRaw = detail.lineMinimumPrices?.[line.id];
    if (!minRaw) continue;
    const minMinor = parseYuanToMinor(minRaw);
    const dealMinor = BigInt(line.dealPrice);
    if (minMinor !== null && dealMinor < minMinor) {
      const code = line.snapshot.productCode ?? '';
      const name = line.snapshot.productName ?? '';
      const spec = [line.snapshot.colorName, line.snapshot.fitName, line.snapshot.sizeName].filter(Boolean).join(' · ');
      const title = `${code} ${name}`.trim();
      out.push({
        rowKey: line.id,
        productCode: code,
        productName: name,
        ...(spec ? { specLabel: spec } : {}),
        productLabel: spec ? `${title}（${spec}）` : title,
        dealPrice: salesInputMoney(line.dealPrice),
        minimumPrice: minRaw,
        diffAmount: formatMinorToYuan(minMinor - dealMinor),
      });
    }
  }
  return out;
}

function SalesDetailSkeletonV2({ label }: { label: string }) {
  return (
    <div className="td-skel-root" role="status" aria-label={label} aria-busy="true">
      <div className="td-doc-meta sales-meta-card">
        <div className="sales-meta-grid">
          {[4, 3, 5, 6, 6].map((span, i) => (
            <div key={i} className={`td-meta-field sales-span-${span}`}>
              <span className="nj-skel-bar" style={{ width: 48, height: 14 }} />
              <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
            </div>
          ))}
          <div className="td-meta-field sales-span-7">
            <span className="nj-skel-bar" style={{ width: 40, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
          <div className="sales-span-5 sales-balance-roundoff-group">
            <div className="td-meta-field">
              <span className="nj-skel-bar" style={{ width: 52, height: 14 }} />
              <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
            </div>
            <div className="td-meta-field">
              <span className="nj-skel-bar" style={{ width: 32, height: 14 }} />
              <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
            </div>
          </div>
          <div className="td-meta-field sales-span-12">
            <span className="nj-skel-bar" style={{ width: 40, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
          <div className="td-meta-field sales-span-24">
            <span className="nj-skel-bar" style={{ width: 28, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
        </div>
      </div>

      <div className="td-section-bar">
        <div className="td-section-title">
          <span className="nj-skel-bar" style={{ width: 72, height: 18 }} />
          <span className="nj-skel-bar" style={{ width: 56, height: 14 }} />
        </div>
        <span className="nj-skel-bar" style={{ width: 96, height: 32 }} />
      </div>

      <div className="td-skel-table">
        <div className="td-skel-thead sales-skel-grid">
          <span className="nj-skel-bar" style={{ width: 96, height: 13 }} />
          <span className="nj-skel-bar" style={{ width: 32, height: 13 }} />
          <span className="nj-skel-bar" style={{ width: 32, height: 13 }} />
          <span className="nj-skel-bar" style={{ width: 32, height: 13 }} />
          <span className="nj-skel-bar" style={{ width: 28, height: 13, marginLeft: 'auto' }} />
          <span className="nj-skel-bar" style={{ width: 42, height: 13, marginLeft: 'auto' }} />
          <span className="nj-skel-bar" style={{ width: 32, height: 13, marginLeft: 'auto' }} />
          <span className="nj-skel-bar" style={{ width: 52, height: 13, marginLeft: 'auto' }} />
          <span className="nj-skel-bar" style={{ width: 42, height: 13, marginLeft: 'auto' }} />
          <span className="nj-skel-bar" style={{ width: 40, height: 13, margin: '0 auto' }} />
        </div>
        {Array.from({ length: 6 }, (_, rowIdx) => (
          <div key={rowIdx} className="td-skel-tr sales-skel-grid">
            <span className="nj-skel-bar" style={{ width: `${62 + (rowIdx % 3) * 10}%`, height: 15 }} />
            <span className="nj-skel-bar" style={{ width: 44, height: 15 }} />
            <span className="nj-skel-bar" style={{ width: 36, height: 15 }} />
            <span className="nj-skel-bar" style={{ width: 40, height: 15 }} />
            <span className="nj-skel-bar" style={{ width: 24, height: 15, marginLeft: 'auto' }} />
            <span className="nj-skel-bar" style={{ width: 48, height: 14, marginLeft: 'auto' }} />
            <span className="nj-skel-bar" style={{ width: 30, height: 14, marginLeft: 'auto' }} />
            <span className="nj-skel-bar" style={{ width: 52, height: 15, marginLeft: 'auto' }} />
            <span className="nj-skel-bar" style={{ width: 58, height: 15, marginLeft: 'auto' }} />
            <span className="nj-skel-bar" style={{ width: 64, height: 14, margin: '0 auto' }} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function SalesDetailDrawerV2(p: {
  visible: boolean;
  mode: 'create' | 'view';
  documentId: string | null;
  session: V2SalesSession;
  principal: AuthenticationPrincipal;
  productReader: ProductReadOnlyReader;
  onClose: () => void;
  onOpenDocument: (id: string) => void;
  onListChanged: (resetFilters?: boolean) => void;
  onScanPendingChange?: (count: number) => void;
  denied: (error: HttpQueryError) => void;
}) {
  const { session, principal, productReader, denied } = p;
  const { editor, matrix, scope } = session;
  const commands = editor.commands;
  const caps = useMemo(() => getSalesRoleCapabilities(principal), [principal]);

  const onListChangedRef = useRef(p.onListChanged);
  const onOpenDocumentRef = useRef(p.onOpenDocument);
  const onCloseRef = useRef(p.onClose);
  const onScanPendingRef = useRef(p.onScanPendingChange);
  onListChangedRef.current = p.onListChanged;
  onOpenDocumentRef.current = p.onOpenDocument;
  onCloseRef.current = p.onClose;
  onScanPendingRef.current = p.onScanPendingChange;

  const editorState = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot);
  const writeState = editorState.command;
  const matrixState = useSyncExternalStore(matrix.subscribe, matrix.getSnapshot, matrix.getSnapshot);

  const isCreate = p.mode === 'create';
  const docId = p.documentId;

  const detailQuery = useMemo(
    () => new LatestQuery<SalesDetailQuery, SalesDetailDto>({
      scope,
      execute: async read => {
        const view = await session.readViewDetail(read);
        if (view.stockBasis === 'CUTOFF_HISTORY' && view.historicalHallEvidence === undefined) {
          return session.reader.readDetail(read);
        }
        return view;
      },
      versionOf: detail => BigInt(detail.document.header.version),
    }),
    [scope, session.readViewDetail, session.reader, docId],
  );
  useEffect(() => () => detailQuery.dispose(), [detailQuery]);

  const [editing, setEditing] = useState(false);
  const [preservingEdit, setPreservingEdit] = useState(false);
  const [unsupportedEdit, setUnsupportedEdit] = useState(false);
  const [autoEditLoading, setAutoEditLoading] = useState(false);
  const [autoEditRetryEpoch, setAutoEditRetryEpoch] = useState(0);
  const [preparing, setPreparing] = useState(false);
  const [approving, setApproving] = useState(false);
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<'APPROVE' | 'UNAPPROVE' | 'VOID' | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [labelModal, setLabelModal] = useState<SalesLabelModalRequest | null>(null);
  const [recovery, setRecovery] = useState(true);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanController, setScanController] = useState<import('../../../components/document-scan-controller.ts').DocumentScanController | null>(null);
  const scanControllerRef = useRef<import('../../../components/document-scan-controller.ts').DocumentScanController | null>(null);
  const scanDirRef = useRef<'IN' | 'OUT' | null>(null);
  const scanPendingRef = useRef(0);
  const [scanPendingCount, setScanPendingCount] = useState(0);
  const [viewProduct, setViewProduct] = useState<SalesViewedProductTarget | null>(null);
  const [pendingHallNames, setPendingHallNames] = useState<{ readonly hallName: string; readonly warehouseName: string } | null>(null);
  const [belowMinModal, setBelowMinModal] = useState<{
    readonly intent: 'SAVE_CREATE' | 'APPROVE_CREATE' | 'SAVE_EXISTING' | 'APPROVE_EXISTING' | 'BLOCK_APPROVE';
    readonly items: readonly SalesBelowMinimumItem[];
  } | null>(null);
  const [negativeStockModal, setNegativeStockModal] = useState<{
    readonly allowNegativeStock: boolean;
    readonly warehouseName: string;
    readonly salesId: string;
    readonly version: number;
    readonly wasCreate: boolean;
    readonly items: readonly {
      readonly skuId: string;
      readonly code: string;
      readonly name: string;
      readonly spec: string;
      readonly currentQuantity: string;
      readonly outQuantity: string;
      readonly afterQuantity: string;
    }[];
  } | null>(null);
  const [stockSnap, setStockSnap] = useState<{
    readonly warehouseId: string;
    readonly allowNegativeStock: boolean;
    readonly balances: Readonly<Record<string, string>>;
  } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<SalesHeaderFieldErrors>({});
  const [rowErrors, setRowErrors] = useState<Record<string, SalesSkuRowError>>({});
  const [footerStats, setFooterStats] = useState<SalesEditableFooterStats>({
    styles: 0,
    money: {
      grossMinor: 0n,
      orderDiscountMinor: 0n,
      netDueMinor: 0n,
      settledMinor: 0n,
      differenceMinor: 0n,
      balanced: true,
      hasNegativeQty: false,
      hasPositiveQty: false,
      outgoingQty: 0n,
      incomingQty: 0n,
      giftQty: 0n,
      netQty: 0n,
      unpricedRowCount: 0,
      discountInvalid: false,
    },
    qtyTotals: { outgoingQty: 0n, incomingQty: 0n, giftQty: 0n, netQty: 0n },
    sizeGroupBlocked: false,
    belowMinimumCount: 0,
  });

  const autoEditVersion = useRef<number | null>(null);
  const autoChecked = useRef<string | null>(null);
  const approveAfterSavePending = useRef(false);
  const pendingApproveVersion = useRef<number | null>(null);
  const defaultCtrlRef = useRef<AbortController | null>(null);

  const detailState = useSyncExternalStore(detailQuery.subscribe, detailQuery.getSnapshot, detailQuery.getSnapshot);
  const rawDetailData = detailState.success?.data;
  const data = rawDetailData && docId && rawDetailData.document.header.id === docId ? rawDetailData : undefined;

  const updateScanPending = useCallback((count: number) => {
    scanPendingRef.current = count;
    setScanPendingCount(count);
    onScanPendingRef.current?.(count);
  }, []);

  const replaceScanController = useCallback((next: import('../../../components/document-scan-controller.ts').DocumentScanController | null) => {
    const prev = scanControllerRef.current;
    scanControllerRef.current = next;
    setScanController(next);
    if (prev && prev !== next) {
      queueMicrotask(() => prev.dispose());
    }
  }, []);

  const stopScan = useCallback(() => {
    scanDirRef.current = null;
    replaceScanController(null);
    setScanOpen(false);
    updateScanPending(0);
  }, [replaceScanController, updateScanPending]);

  useEffect(() => () => {
    defaultCtrlRef.current?.abort();
    setScanController(prev => { prev?.dispose(); return null; });
    onScanPendingRef.current?.(0);
    if (!commands.hasUnresolvedWrite) editor.discardEditor(true);
  }, [commands, editor]);

  useEffect(() => {
    if (!p.visible) return;
    stopScan();
    setViewProduct(null);
    setFieldErrors({});
    setRowErrors({});
    setNotice('');
    setConfirm(null);
    setBelowMinModal(null);
    setNegativeStockModal(null);
    setStockSnap(null);
    setDiscardOpen(false);
    setHistoryOpen(false);
    setPrintOpen(false);
    setLabelModal(null);
    setEditing(false);
    setPreservingEdit(false);
    setUnsupportedEdit(false);
    setAutoEditLoading(false);
    autoEditVersion.current = null;
    autoChecked.current = null;
    approveAfterSavePending.current = false;
    pendingApproveVersion.current = null;
  }, [p.visible, p.mode, p.documentId, stopScan]);

  const invalidDocId = useMemo(() => {
    if (isCreate || !docId) return false;
    try { entityId('sales', docId); return false; } catch { return true; }
  }, [isCreate, docId]);

  const runDetail = useCallback(() => {
    if (!docId || isCreate || invalidDocId) return Promise.resolve();
    return detailQuery.run({ salesId: entityId('sales', docId) });
  }, [docId, isCreate, invalidDocId, detailQuery]);

  useEffect(() => {
    if (!p.visible || isCreate || !docId || invalidDocId) return;
    void runDetail();
    return () => detailQuery.cancel();
  }, [p.visible, isCreate, docId, invalidDocId, runDetail, detailQuery]);

  useEffect(() => {
    if (detailState.error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(detailState.error.kind)) {
      denied(detailState.error);
    }
  }, [detailState.error, denied]);

  // Create mode initialization & automatic default chain (salesperson -> hall -> warehouse -> customer -> retail settlement)
  useEffect(() => {
    if (!p.visible || !isCreate || !scope.active) return;
    matrix.reset(true);
    editor.discardEditor(true);
    defaultCtrlRef.current?.abort();
    const ctrl = new AbortController();
    defaultCtrlRef.current = ctrl;
    const signal = AbortSignal.any([ctrl.signal, scope.signal]);

    void (async () => {
      try {
        const beforeSp = matrix.getSnapshot().draft;
        let exact: Awaited<ReturnType<typeof session.current.readAuthenticatedSalesperson>>;
        try {
          exact = await session.current.readAuthenticatedSalesperson(signal);
        } catch (firstErr) {
          if (signal.aborted || (firstErr instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(firstErr.kind))) {
            throw firstErr;
          }
          await new Promise<void>(resolve => {
            const t = window.setTimeout(resolve, 280);
            signal.addEventListener('abort', () => { window.clearTimeout(t); resolve(); }, { once: true });
          });
          if (signal.aborted) return;
          exact = await session.current.readAuthenticatedSalesperson(signal);
        }
        if (signal.aborted || !matrix.matchesIdentity(scope)) return;
        if (exact?.id === session.currentEmployee.id) {
          matrix.applyDefaultSalesperson(exact, session.currentEmployee.id, beforeSp);
        } else if (!matrix.getSnapshot().draft.salesperson) {
          setNotice('当前登录员工未在可选在职人员中找到，请手工选择营业员。');
        }
        const preferredHallId = principal.hallId ?? exact?.hallId ?? null;
        let hall = matrix.getSnapshot().draft.hall;
        if (!hall) {
          const beforeHall = matrix.getSnapshot().draft;
          const halls = await session.current.readSalesReferences({ kind: 'hall', hallId: null, search: '', page: 1, pageSize: 20 }, signal);
          if (signal.aborted) return;
          const matchedHall = preferredHallId ? halls.items.find(r => r.id === preferredHallId) : halls.items.length === 1 ? halls.items[0] : undefined;
          if (matchedHall && matrix.applyDefaultReference('hall', matchedHall, beforeHall)) {
            hall = matrix.getSnapshot().draft.hall;
          }
        }
        if (!hall || signal.aborted) return;
        const hallId = entityId('hall', hall.id);

        // Outbound warehouse stays blank for manual selection (promo / pop-up safety)

        const beforeCust = matrix.getSnapshot().draft;
        const custs = await session.current.readSalesReferences({ kind: 'customer', hallId, search: '', page: 1, pageSize: 20 }, signal).catch(() => null);
        if (signal.aborted || matrix.getSnapshot().draft.hall?.id !== hall.id) return;
        if (custs) {
          const rec = custs.recommendationAvailability === 'AVAILABLE' ? custs.items.filter(r => r.isRecommended === true) : [];
          const pickCust = rec.length === 1 ? rec[0] : custs.items.length === 1 ? custs.items[0] : undefined;
          if (pickCust) {
            if (!matrix.applyDefaultReference('customer', pickCust, beforeCust) && caps.lockRetailCustomer) {
              const latest = matrix.getSnapshot().draft;
              if (!latest.customer && latest.hall?.id === hall.id) {
                matrix.applyDefaultReference('customer', pickCust, latest);
              }
            }
          }
        }

        const curCust = matrix.getSnapshot().draft.customer;
        if (isNonRetailCustomer(curCust)) return;
        const beforeSettle = matrix.getSnapshot().draft;
        const methods = await session.current.readSalesReferences({ kind: 'paymentMethod', hallId, search: '', page: 1, pageSize: 20 }, signal).catch(() => null);
        if (signal.aborted || matrix.getSnapshot().draft.hall?.id !== hall.id) return;
        if (methods && matrix.getSnapshot().draft.settlements.length === 0) {
          const recM = methods.recommendationAvailability === 'AVAILABLE' ? methods.items.filter(r => r.isRecommended === true) : [];
          const pickM = recM.length === 1 ? recM[0] : (methods.items.length === 1 || caps.lockRetailCustomer ? methods.items[0] : undefined);
          if (pickM) {
            const accts = await session.current.readSalesReferences({ kind: 'paymentAccount', hallId, paymentMethodId: entityId('paymentMethod', pickM.id), search: '', page: 1, pageSize: 20 }, signal).catch(() => null);
            if (signal.aborted || matrix.getSnapshot().draft.hall?.id !== hall.id) return;
            if (accts) {
              const recA = accts.recommendationAvailability === 'AVAILABLE' ? accts.items.filter(r => r.isRecommended === true) : [];
              const pickA = recA.length === 1 ? recA[0] : (accts.items.length === 1 || caps.lockRetailCustomer ? accts.items[0] : undefined);
              if (pickA) matrix.applyDefaultSettlement(pickM, pickA, beforeSettle);
            }
          }
        }
      } catch (err) {
        if (!signal.aborted) {
          if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) denied(err);
          else setNotice('当前登录员工资料读取失败，请手工选择营业员。');
        }
      }
    })();

    return () => {
      ctrl.abort();
      if (defaultCtrlRef.current === ctrl) defaultCtrlRef.current = null;
    };
  }, [p.visible, isCreate, scope, matrix, editor, session, principal.hallId, caps.lockRetailCustomer, denied]);

  // Begin editing existing DRAFT document
  const beginEditExisting = useCallback(async (detail: SalesDetailDto) => {
    setUnsupportedEdit(false);
    setPreservingEdit(false);
    setNotice('');
    setPreparing(true);
    setAutoEditLoading(true);
    try {
      editor.discardEditor(true);
      matrix.reset(true);
      if (!(await editor.openExisting(detail.document.header.id))) {
        if (scope.active) setNotice('单据尚未读取完成，请重试。');
        return;
      }
      if (!scope.active) return;
      const currentDetail = editor.getSnapshot().command.editor?.detail;
      if (!currentDetail || currentDetail.document.header.version !== detail.document.header.version) {
        editor.discardEditor(true);
        onListChangedRef.current();
        await runDetail();
        setNotice('单据已更新，请核对最新内容。');
        return;
      }
      if (isLegacyExchangeSale(currentDetail.document)) {
        setUnsupportedEdit(true);
        return;
      }
      if (requiresPreservingFactsMode(currentDetail)) {
        setPreservingEdit(true);
        return;
      }
      const ok = await matrix.initializeFromDetail(currentDetail, scope.signal);
      if (!scope.active) return;
      if (!ok) {
        setNotice('原单规格资料读取未完成，已保留只读视图，请点击「重试编辑」再试。');
        return;
      }
      setEditing(true);
    } catch (err) {
      if (!scope.active) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) denied(err);
      else setNotice('编辑资料读取失败，已保留原单据，请重试。');
    } finally {
      if (scope.active) {
        setPreparing(false);
        setAutoEditLoading(false);
      }
    }
  }, [editor, matrix, scope, runDetail, denied]);

  const hasUnresolvedWrite = commands.hasUnresolvedWrite;
  useEffect(() => {
    if (!p.visible || isCreate || !data) return;
    const h = data.document.header;
    const canEdit = caps.role !== 'FINANCE' && !isLegacyExchangeSale(data.document) && ownsSalesDraft(h, principal);
    if (canEdit && h.status === 'DRAFT' && !editing && !preservingEdit && !unsupportedEdit && !hasUnresolvedWrite && autoEditVersion.current !== h.version) {
      autoEditVersion.current = h.version;
      void beginEditExisting(data);
    }
  }, [p.visible, isCreate, data, caps.role, principal, editing, preservingEdit, unsupportedEdit, hasUnresolvedWrite, autoEditRetryEpoch, beginEditExisting]);

  const busy = ['submitting', 'checking', 'replaying', 'uncertain', 'committed'].includes(writeState.write.phase)
    || preparing
    || approving
    || editorState.preparing
    || writeState.editor?.phase === 'loading';
  const customerRefreshing = matrixState.customerRefreshing;

  const activeMatrix = isCreate || editing;

  // Live stock lookup for outbound warehouse + SKUs so detail rows show current stock bubbles before approval
  const stockLookupTarget = useMemo(() => {
    if (!p.visible) return null;
    if (activeMatrix) {
      const whId = matrixState.draft.warehouse?.id ?? null;
      if (!whId) return null;
      const skuSet = new Set<string>();
      for (const row of matrixState.draft.rows) {
        const sku = row.color && row.fit && row.size
          ? row.skus.find(s => s.colorId === row.color!.id && s.fitId === row.fit!.id && s.sizeId === row.size!.id) ?? null
          : null;
        const skuId = sku?.id ?? (row.size ? row.sourceLineBySize[row.size.id]?.skuId ?? null : null);
        if (skuId) skuSet.add(skuId);
      }
      const skuIds = [...skuSet].sort();
      return skuIds.length > 0 ? { warehouseId: whId, skuIds, key: `${whId}:${skuIds.join(',')}` } : null;
    }
    if (data && data.document.header.status === 'DRAFT' && data.document.header.warehouseId) {
      const whId = data.document.header.warehouseId;
      const skuIds = [...new Set(data.document.lines.map(l => l.skuId))].sort();
      return skuIds.length > 0 ? { warehouseId: whId, skuIds, key: `${whId}:${skuIds.join(',')}` } : null;
    }
    return null;
  }, [p.visible, activeMatrix, matrixState.draft.warehouse?.id, matrixState.draft.rows, data]);

  useEffect(() => {
    if (!stockLookupTarget || !scope.active) {
      setStockSnap(null);
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const allBalances: Record<string, string> = {};
          let allowNeg = false;
          for (let i = 0; i < stockLookupTarget.skuIds.length; i += 200) {
            const chunk = stockLookupTarget.skuIds.slice(i, i + 200).map(id => entityId('sku', id));
            const res = await session.current.readWarehouseStock(
              { warehouseId: entityId('warehouse', stockLookupTarget.warehouseId), skuIds: chunk },
              AbortSignal.any([scope.signal, ctrl.signal]),
            );
            allowNeg = res.allowNegativeStock;
            Object.assign(allBalances, res.balances);
          }
          if (!ctrl.signal.aborted && scope.active) {
            setStockSnap({ warehouseId: stockLookupTarget.warehouseId, allowNegativeStock: allowNeg, balances: allBalances });
          }
        } catch {
          // Non-blocking hint; server approval remains authoritative
        }
      })();
    }, 150);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [stockLookupTarget?.key, scope, session.current]);

  const stockHintsByRowId = useMemo(() => {
    const activeWhId = matrixState.draft.warehouse?.id ?? null;
    if (!activeMatrix || !stockSnap || !activeWhId || stockSnap.warehouseId !== activeWhId) return undefined;
    const netDeltaBySku = new Map<string, bigint>();
    const rowMeta: { readonly rowId: string; readonly skuId: string; readonly qty: bigint }[] = [];
    for (const row of matrixState.draft.rows) {
      const sizeId = row.size?.id ?? null;
      const rawQty = (sizeId ? row.sizeQuantities[sizeId] : row.pendingQty)?.trim() ?? '';
      if (!/^-?[1-9]\d*$/.test(rawQty)) continue;
      const qty = BigInt(rawQty);
      const sku = row.color && row.fit && row.size
        ? row.skus.find(s => s.colorId === row.color!.id && s.fitId === row.fit!.id && s.sizeId === row.size!.id) ?? null
        : null;
      const skuId = sku?.id ?? (sizeId ? row.sourceLineBySize[sizeId]?.skuId ?? null : null);
      if (!skuId) continue;
      netDeltaBySku.set(skuId, (netDeltaBySku.get(skuId) ?? 0n) - qty);
      rowMeta.push({ rowId: row.id, skuId, qty });
    }
    const hints: Record<string, { readonly currentStock: string; readonly afterStock: string; readonly blocking: boolean }> = {};
    for (const item of rowMeta) {
      if (item.qty <= 0n) continue;
      const netDelta = netDeltaBySku.get(item.skuId) ?? 0n;
      if (netDelta >= 0n) continue;
      const curStr = stockSnap.balances[item.skuId];
      if (curStr === undefined) continue;
      const after = BigInt(curStr) + netDelta;
      if (after < 0n) {
        hints[item.rowId] = { currentStock: curStr, afterStock: after.toString(), blocking: false };
      }
    }
    return Object.keys(hints).length > 0 ? hints : undefined;
  }, [activeMatrix, stockSnap, matrixState.draft.warehouse?.id, matrixState.draft.rows]);

  const stockHintsByLineId = useMemo(() => {
    if (activeMatrix || !data || data.document.header.status !== 'DRAFT' || !stockSnap || stockSnap.warehouseId !== data.document.header.warehouseId) return undefined;
    const netDeltaBySku = new Map<string, bigint>();
    for (const line of data.document.lines) {
      const qty = BigInt(line.quantity);
      netDeltaBySku.set(line.skuId, (netDeltaBySku.get(line.skuId) ?? 0n) - qty);
    }
    const hints: Record<string, { readonly currentStock: string; readonly afterStock: string; readonly blocking: boolean }> = {};
    for (const line of data.document.lines) {
      if (BigInt(line.quantity) <= 0n) continue;
      const netDelta = netDeltaBySku.get(line.skuId) ?? 0n;
      if (netDelta >= 0n) continue;
      const curStr = stockSnap.balances[line.skuId];
      if (curStr === undefined) continue;
      const after = BigInt(curStr) + netDelta;
      if (after < 0n) {
        hints[line.id] = { currentStock: curStr, afterStock: after.toString(), blocking: false };
      }
    }
    return Object.keys(hints).length > 0 ? hints : undefined;
  }, [activeMatrix, data, stockSnap]);

  const handleConfirmNegativeStockApprove = async () => {
    const target = negativeStockModal;
    if (!target || !target.allowNegativeStock) return;
    setNegativeStockModal(null);
    if (target.wasCreate) {
      await approveNewlyCreated(target.salesId, target.version, true);
      return;
    }
    setPreparing(true);
    try {
      const currentData = detailQuery.getSnapshot().success?.data;
      if (currentData && currentData.document.header.id === target.salesId && currentData.document.header.version === target.version) {
        const result = await submitDisplayedAction(currentData, 'APPROVE', { confirmNegativeStock: true });
        if (!scope.active) return;
        if (result === 'committed') {
          await refreshCommitted();
        } else if (result === 'changed') {
          autoEditVersion.current = null;
          setAutoEditRetryEpoch(n => n + 1);
          onListChangedRef.current();
          await runDetail();
          setNotice('单据已更新，请核对最新内容后再操作。');
        } else {
          const failWrite = commands.getSnapshot().write;
          if (!tryHandleNegativeStockError(failWrite.error, target, currentData)) {
            setNotice(commands.getSnapshot().notice ?? '负库存审核未能完成，请重试。');
          }
        }
      } else {
        await continueSavedApprove(target.version, true);
      }
    } finally {
      if (scope.active) setPreparing(false);
    }
  };
  const sizeGroupBlocked = Boolean(activeMatrix && footerStats.sizeGroupBlocked);
  const salespersonBelowMin = Boolean(
    caps.blockBelowMinimumApprove && (
      activeMatrix
        ? footerStats.belowMinimumCount > 0
        : data?.document.header.status === 'DRAFT' && data.document.lines.some(line => {
            if (line.isGift === true || BigInt(line.quantity) <= 0n) return false;
            const minRaw = data.lineMinimumPrices?.[line.id];
            if (!minRaw) return false;
            const minMinor = parseYuanToMinor(minRaw);
            return minMinor !== null && BigInt(line.dealPrice) < minMinor;
          })
    ),
  );

  const finishCreatedToView = useCallback((salesId: string) => {
    stopScan();
    editor.discardEditor(true);
    matrix.reset(true);
    onListChangedRef.current(true);
    onOpenDocumentRef.current(salesId);
  }, [stopScan, editor, matrix]);

  const refreshCommitted = useCallback(async (suppressAutoEdit = false): Promise<boolean> => {
    if (!docId) return false;
    const write = commands.getSnapshot().write;
    const isActive = () => scope.active && detailQuery.getSnapshot().phase !== 'disposed';
    if (!isActive() || write.phase !== 'committed' || write.result?.salesId !== docId) return false;
    const ok = await commands.readCurrent();
    if (ok && isActive() && commands.getSnapshot().write === write) {
      const current = commands.getSnapshot().editor?.current;
      const shown = detailQuery.getSnapshot().success?.data;
      if (current?.document.header.id === docId && (!shown || current.document.header.version >= shown.document.header.version) && editor.adoptCurrent(true) && isActive()) {
        if (suppressAutoEdit) autoEditVersion.current = current.document.header.version;
        else autoEditVersion.current = null;
        detailQuery.acceptAuthoritative({ salesId: entityId('sales', docId) }, current);
        setEditing(false);
        setPreservingEdit(false);
        setPendingHallNames(null);
        matrix.reset(true);
        onListChangedRef.current();
        return true;
      }
    }
    if (isActive() && commands.getSnapshot().write === write) {
      setNotice('已保存成功，请点「刷新单据」查看最新内容。');
    }
    return false;
  }, [docId, commands, scope.active, detailQuery, editor, matrix]);

  const submitDisplayedAction = useCallback(async (
    shown: SalesDetailDto,
    action: 'APPROVE' | 'UNAPPROVE' | 'VOID',
    options?: { readonly confirmNegativeStock?: true },
  ): Promise<'committed' | 'changed' | 'failed'> => {
    if (!scope.active) return 'failed';
    editor.discardEditor(true);
    if (!(await editor.openExisting(shown.document.header.id))) return 'failed';
    const current = editor.getSnapshot().command.editor?.detail?.document.header;
    const expected = shown.document.header;
    if (!current || current.id !== expected.id || current.version !== expected.version || current.status !== expected.status) {
      editor.discardEditor(true);
      return 'changed';
    }
    await editor.submit(action, options);
    return editor.getSnapshot().command.write.phase === 'committed' ? 'committed' : 'failed';
  }, [scope.active, editor]);

  const tryHandleNegativeStockError = useCallback((
    err: unknown,
    target: { readonly salesId: string; readonly version: number; readonly wasCreate: boolean },
    detailForLabels: SalesDetailDto | null,
  ): boolean => {
    if (!(err instanceof SalesCommandError)) return false;
    if (err.code !== 'INSUFFICIENT_STOCK' && err.code !== 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED') return false;
    const diag = err.negativeStock;
    const allowNegativeStock = diag ? diag.allowNegativeStock : err.code === 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED';
    const infoBySku = new Map<string, { readonly code: string; readonly name: string; readonly spec: string }>();
    const detailRef = detailForLabels ?? editor.getSnapshot().command.editor?.detail ?? null;
    const lines = detailRef?.document.lines ?? [];
    for (const line of lines) {
      infoBySku.set(line.skuId, {
        code: line.snapshot.productCode ?? '',
        name: line.snapshot.productName ?? '',
        spec: [line.snapshot.colorName, line.snapshot.fitName, line.snapshot.sizeName].filter(Boolean).join(' · '),
      });
    }
    for (const row of matrix.getSnapshot().draft.rows) {
      const sku = row.color && row.fit && row.size
        ? row.skus.find(s => s.colorId === row.color!.id && s.fitId === row.fit!.id && s.sizeId === row.size!.id) ?? null
        : null;
      const skuId = sku?.id ?? (row.size ? row.sourceLineBySize[row.size.id]?.skuId ?? null : null);
      if (skuId && !infoBySku.has(skuId)) {
        infoBySku.set(skuId, {
          code: row.product.code,
          name: row.product.name,
          spec: [row.color?.name, row.fit?.name, row.size?.name].filter(Boolean).join(' · '),
        });
      }
    }
    const shortages = diag?.shortages ?? [];
    if (shortages.length > 0) {
      const whId = shortages[0]!.warehouseId;
      setStockSnap(prev => {
        const nextBalances: Record<string, string> = prev && prev.warehouseId === whId ? { ...prev.balances } : {};
        for (const s of shortages) nextBalances[s.skuId] = s.currentQuantity;
        return { warehouseId: whId, allowNegativeStock, balances: nextBalances };
      });
    }
    const warehouseName = detailRef?.referenceNames.warehouseName ?? matrix.getSnapshot().draft.warehouse?.name ?? '当前出库仓';
    setNegativeStockModal({
      allowNegativeStock,
      warehouseName,
      salesId: target.salesId,
      version: target.version,
      wasCreate: target.wasCreate,
      items: shortages.map(s => {
        const info = infoBySku.get(s.skuId);
        return {
          skuId: s.skuId,
          code: info?.code || s.skuId,
          name: info?.name ?? '',
          spec: info?.spec ?? '',
          currentQuantity: s.currentQuantity,
          outQuantity: s.deltaQuantity.startsWith('-') ? s.deltaQuantity.slice(1) : s.deltaQuantity,
          afterQuantity: s.afterQuantity,
        };
      }),
    });
    return true;
  }, [editor, matrix]);

  const continueSavedApprove = useCallback(async (savedVersion: number, confirmNegativeStock = false) => {
    if (!docId) return;
    pendingApproveVersion.current = savedVersion;
    const refreshedOk = await refreshCommitted(true);
    if (!refreshedOk || !scope.active) return;
    pendingApproveVersion.current = null;
    const refreshed = detailQuery.getSnapshot().success?.data;
    if (!refreshed) return;
    if (refreshed.document.header.version !== savedVersion || refreshed.document.header.status !== 'DRAFT') {
      autoEditVersion.current = null;
      setAutoEditRetryEpoch(n => n + 1);
      setNotice('单据已保存，但期间已被其他人修改，请核对最新内容后再审核。');
      return;
    }
    const result = await submitDisplayedAction(refreshed, 'APPROVE', confirmNegativeStock ? { confirmNegativeStock: true } : undefined);
    if (!scope.active) return;
    if (result === 'committed') {
      await refreshCommitted();
    } else if (result === 'changed') {
      autoEditVersion.current = null;
      setAutoEditRetryEpoch(n => n + 1);
      onListChangedRef.current();
      await runDetail();
      setNotice('单据已更新，请核对最新内容后再操作。');
    } else {
      const writeErr = commands.getSnapshot().write.error;
      if (!['submitting', 'checking', 'replaying', 'uncertain'].includes(commands.getSnapshot().write.phase)) {
        autoEditVersion.current = null;
        setAutoEditRetryEpoch(n => n + 1);
      }
      if (tryHandleNegativeStockError(writeErr, { salesId: refreshed.document.header.id, version: refreshed.document.header.version, wasCreate: false }, refreshed)) {
        return;
      }
      setNotice(commands.getSnapshot().notice ?? '单据已保存，但审核尚未完成，请核对后重试。');
    }
  }, [docId, refreshCommitted, scope.active, detailQuery, submitDisplayedAction, runDetail, commands, tryHandleNegativeStockError]);

  const approveNewlyCreated = useCallback(async (salesId: string, version: number, confirmNegativeStock = false) => {
    setApproving(true);
    try {
      editor.discardEditor(true);
      const opened = await editor.openExisting(salesId);
      if (!scope.active) return;
      const reopenedDetail = editor.getSnapshot().command.editor?.detail ?? null;
      const reopened = reopenedDetail?.document.header;
      if (opened && reopened && reopened.version === version && reopened.status === 'DRAFT') {
        await editor.submit('APPROVE', confirmNegativeStock ? { confirmNegativeStock: true } : undefined);
        if (!scope.active) return;
        const after = editor.getSnapshot().command.write;
        if (['submitting', 'checking', 'replaying', 'uncertain'].includes(after.phase)) return;
        if (after.phase === 'rejected' && tryHandleNegativeStockError(after.error, { salesId, version, wasCreate: true }, reopenedDetail)) {
          return;
        }
      }
      if (scope.active) finishCreatedToView(salesId);
    } finally {
      if (scope.active) setApproving(false);
    }
  }, [editor, scope.active, finishCreatedToView, tryHandleNegativeStockError]);

  const recover = useCallback(async (work: Promise<boolean>) => {
    await work;
    if (!scope.active) return;
    const after = commands.getSnapshot().write;
    if (after.phase === 'rejected') {
      approveAfterSavePending.current = false;
      return;
    }
    if (after.phase === 'committed' && after.result) {
      setRecovery(false);
      if (isCreate) {
        if (approveAfterSavePending.current && after.result.status === 'DRAFT') {
          approveAfterSavePending.current = false;
          await approveNewlyCreated(after.result.salesId, after.result.version);
        } else {
          approveAfterSavePending.current = false;
          finishCreatedToView(after.result.salesId);
        }
      } else if (approveAfterSavePending.current && after.result.status === 'DRAFT') {
        approveAfterSavePending.current = false;
        setPreparing(true);
        try {
          await continueSavedApprove(after.result.version);
        } finally {
          if (scope.active) setPreparing(false);
        }
      } else {
        approveAfterSavePending.current = false;
        await refreshCommitted();
      }
    }
  }, [scope.active, commands, isCreate, approveNewlyCreated, finishCreatedToView, continueSavedApprove, refreshCommitted]);

  const recoverRef = useRef(recover);
  recoverRef.current = recover;
  useEffect(() => {
    const key = writeState.write.command?.requestKey ?? null;
    if (writeState.write.phase !== 'uncertain' || !key) {
      if (writeState.write.phase === 'idle' || writeState.write.phase === 'committed') autoChecked.current = null;
      if (writeState.write.phase === 'rejected') approveAfterSavePending.current = false;
      return;
    }
    if (autoChecked.current !== key) {
      autoChecked.current = key;
      setRecovery(true);
      void recoverRef.current(commands.checkReceipt());
    }
  }, [writeState.write.phase, writeState.write.command?.requestKey, commands]);

  // Inline bubble validation before SAVE
  const validateMatrixBeforeSave = (): boolean => {
    const { draft } = matrix.getSnapshot();
    const fErr: SalesHeaderFieldErrors = {};
    const rErr: Record<string, SalesSkuRowError> = {};

    if (!draft.hall) fErr.hall = '请选择营业厅';
    if (!draft.salesperson && !matrix.getSnapshot().seeded) fErr.salesperson = '请选择营业员';
    if (!draft.customer) fErr.customer = '请选择客户';
    if (!draft.warehouse) fErr.warehouse = '请选择出库仓';
    if (draft.businessType === 'SALE') {
      const rawDisc = draft.orderDiscount.trim();
      const parsedDisc = rawDisc === '' ? null : parseYuanToMinor(rawDisc);
      if (rawDisc === '') {
        fErr.orderDiscount = '请填写抹零';
      } else if (parsedDisc === null) {
        fErr.orderDiscount = '格式无效';
      } else if (
        !draft.historicalSaleOrigin
        && parsedDisc !== 0n
        && draft.rows.some(r => Object.values(r.sizeQuantities).some(v => v.trim().startsWith('-')))
      ) {
        fErr.orderDiscount = '负数单需为0';
      }
    }

    for (const row of draft.rows) {
      if (!row.product.sizeGroupId) {
        setNotice(`商品「${row.product.code} ${row.product.name}」未配置尺码组，请先删除后再保存。`);
        return false;
      }
      const err: { color?: string; fit?: string; size?: string; qty?: string; dealPrice?: string } = {};
      if (!row.color) err.color = '请选择颜色';
      if (!row.fit) err.fit = '请选择版型';
      const hasQty = Object.values(row.sizeQuantities).some(v => /^-?[1-9]\d{0,18}$/.test(v.trim()));
      if (!row.size && !hasQty) err.size = '请选择尺码';
      else if (!hasQty) err.qty = '请填写数量';
      const { dealMinor } = resolveSalesRowPriceDisplay(row);
      if (row.isGift !== true && dealMinor === null) {
        err.dealPrice = '请填写单价';
      } else if (salesRowNeedsZeroConfirmation(row)) {
        err.dealPrice = '请确认0元或设赠品';
      }
      if (Object.keys(err).length > 0) rErr[row.id] = err;
    }

    // Settlement inline check (salesperson netDue === 0 pure gift/zero-price sale does not require payment)
    const money = computeSalesMatrixMoney({
      businessType: draft.businessType,
      orderDiscount: draft.orderDiscount,
      rows: draft.rows.map(r => ({ ...r, key: r.id })),
      settlements: draft.settlements,
      settlementFactsMissing: draft.settlementFactsMissing,
      preservesHistoricalSale: Boolean(draft.historicalSaleOrigin),
    });
    const requiresSalespersonPayment = caps.disallowZeroCreditSale && (money === null || money.netDueMinor !== 0n);
    const requiresNonRetailDeclaration = !caps.disallowZeroCreditSale
      && !draft.settlementFactsMissing
      && isNonRetailCustomer(draft.customer)
      && (money === null || money.netDueMinor !== 0n);
    const allSettlementsEmpty = draft.settlements.length === 0 || draft.settlements.every(s => !s.method && !s.account && s.amount.trim() === '');
    const isZeroNet = money !== null && money.netDueMinor === 0n;
    const hasSettlementErr = draft.settlements.some(s => {
      if (!s.method && !s.account && s.amount.trim() === '' && s.direction === 'RECEIVE') return false;
      if (isZeroNet && s.amount.trim() === '') return false;
      if (isExplicitZeroSettlementRow(s)) return requiresSalespersonPayment;
      return !s.method || !s.account || parseYuanToMinor(s.amount) === null;
    });
    const canShowCreditHint = !caps.disallowZeroCreditSale && isNonRetailCustomer(draft.customer) && !draft.isCutoffHistory;
    const creditActionHint = draft.businessType === 'RETURN' ? '不退款（冲抵余额）' : '本单挂账';
    const settleActionLabel = draft.businessType === 'RETURN' ? '退款' : '收款';
    if (hasSettlementErr || (requiresSalespersonPayment && allSettlementsEmpty)) {
      fErr.settlement = canShowCreditHint
        ? `请补全支付方式、账户与金额，或勾选「${creditActionHint}」`
        : `请补全支付方式、账户与实${settleActionLabel}金额`;
    } else if (requiresNonRetailDeclaration && allSettlementsEmpty) {
      fErr.settlement = `请填写${settleActionLabel}信息，或勾选「${creditActionHint}」`;
    }

    setFieldErrors(fErr);
    setRowErrors(rErr);
    if (Object.keys(fErr).length > 0 || Object.keys(rErr).length > 0) return false;
    if (draft.rows.length === 0) {
      setNotice('请至少添加一款商品并填写数量。');
      return false;
    }
    return true;
  };

  const collectActiveBelowMinItems = (): readonly SalesBelowMinimumItem[] => {
    if (activeMatrix) {
      const draft = matrix.getSnapshot().draft;
      if (!caps.hideWholesalePrices && isNonRetailCustomer(draft.customer)) return [];
      return findBelowMinimumMatrixRows(draft.rows.map(r => {
        const spec = [r.color?.name, r.fit?.name, r.size?.name].filter(Boolean).join(' · ');
        return {
          ...r,
          key: r.id,
          ...(spec ? { specLabel: spec } : {}),
        };
      }));
    }
    if (data && data.document.header.status === 'DRAFT') {
      const cp = data.customerPricing;
      const nonRetailDetail = Boolean(cp && (cp.isHallDefaultCustomer !== undefined ? !cp.isHallDefaultCustomer : cp.priceTier !== 'retail_price'));
      if (!caps.hideWholesalePrices && nonRetailDetail) return [];
      return findBelowMinimumDetailLines(data);
    }
    return [];
  };

  const handleSaveCreate = async (andApprove: boolean, skipBelowMinConfirm = false) => {
    if (sizeGroupBlocked) { setNotice('商品尺码组尚未读取完成，请重试加载后再操作。'); return; }
    if (scanPendingRef.current > 0) { setNotice('还有扫码未处理，请等待核对完成后再保存。'); return; }
    if (!validateMatrixBeforeSave()) return;
    if (!skipBelowMinConfirm) {
      const below = collectActiveBelowMinItems();
      if (below.length > 0) {
        setBelowMinModal({
          intent: andApprove ? (caps.blockBelowMinimumApprove ? 'BLOCK_APPROVE' : 'APPROVE_CREATE') : 'SAVE_CREATE',
          items: below,
        });
        return;
      }
    }
    const built = matrix.buildSaveProposal(null);
    if (!built.ok) return;

    const effectiveApprove = andApprove && caps.canApprove;
    stopScan();
    setNotice('');
    approveAfterSavePending.current = effectiveApprove;
    if (effectiveApprove) setApproving(true);
    try {
      editor.discardEditor(true);
      await commands.submitProposal(built.proposal);
      const current = commands.getSnapshot().write;
      if (['submitting', 'checking', 'replaying', 'uncertain'].includes(current.phase)) return;
      if (current.phase !== 'committed' || !current.result) { approveAfterSavePending.current = false; return; }
      if (!approveAfterSavePending.current) {
        finishCreatedToView(current.result.salesId);
        return;
      }
      approveAfterSavePending.current = false;
      await approveNewlyCreated(current.result.salesId, current.result.version);
    } catch {
      approveAfterSavePending.current = false;
      if (scope.active) setNotice('保存尚未完成，已填内容已保留。');
    } finally {
      if (scope.active) setApproving(false);
    }
  };

  const handleSaveExisting = async (skipBelowMinConfirm = false) => {
    if (preservingEdit) {
      setNotice('');
      await editor.save();
      if (commands.getSnapshot().write.phase === 'committed') await refreshCommitted();
      return;
    }
    if (!data) return;
    if (sizeGroupBlocked) { setNotice('商品尺码组尚未读取完成，请重试加载后再保存。'); return; }
    if (scanPendingRef.current > 0) { setNotice('还有扫码未处理，请等待核对完成后再保存。'); return; }
    if (!validateMatrixBeforeSave()) return;
    if (!skipBelowMinConfirm) {
      const below = collectActiveBelowMinItems();
      if (below.length > 0) {
        setBelowMinModal({ intent: 'SAVE_EXISTING', items: below });
        return;
      }
    }
    const origLines = new Set<string>(data.document.lines.map(l => l.id));
    const origSettlements = new Set<string>(data.document.settlements.map(s => s.id));
    const built = matrix.buildSaveProposal(data.document.header.id, origLines, origSettlements, data.document.header.note);
    if (!built.ok) return;

    stopScan();
    setNotice('');
    approveAfterSavePending.current = false;
    pendingApproveVersion.current = null;
    await commands.submitProposal(built.proposal);
    if (commands.getSnapshot().write.phase === 'committed') await refreshCommitted();
  };

  const requestExistingApprove = () => {
    if (editing && !validateMatrixBeforeSave()) return;
    const below = collectActiveBelowMinItems();
    if (below.length > 0) {
      setBelowMinModal({
        intent: caps.blockBelowMinimumApprove ? 'BLOCK_APPROVE' : 'APPROVE_EXISTING',
        items: below,
      });
      return;
    }
    setConfirm('APPROVE');
  };

  const handleStatusConfirm = async () => {
    const action = confirm;
    setConfirm(null);
    if (!action || !data) return;
    if (action === 'APPROVE' && !caps.canApprove) return;
    if (action === 'UNAPPROVE' && !caps.canUnapprove) return;
    if (editing && (action === 'APPROVE' || action === 'VOID') && scanPendingRef.current > 0) {
      setNotice('还有扫码未处理，请等待核对完成后再操作。');
      return;
    }
    if (action === 'APPROVE' && sizeGroupBlocked) {
      setNotice('商品尺码组尚未读取完成，请重试加载后再审核。');
      return;
    }
    setNotice('');
    approveAfterSavePending.current = false;
    pendingApproveVersion.current = null;
    setPreparing(true);
    try {
      const dirty = editing ? matrixState.dirty : preservingEdit ? editor.hasDirtyDraft : false;
      if (editing && action === 'APPROVE' && dirty) {
        if (!validateMatrixBeforeSave()) return;
        const origLines = new Set<string>(data.document.lines.map(l => l.id));
        const origSettlements = new Set<string>(data.document.settlements.map(s => s.id));
        const built = matrix.buildSaveProposal(data.document.header.id, origLines, origSettlements, data.document.header.note);
        if (!built.ok) return;
        stopScan();
        approveAfterSavePending.current = true;
        await commands.submitProposal(built.proposal);
        const saveWrite = commands.getSnapshot().write;
        if (!scope.active) return;
        if (['submitting', 'checking', 'replaying', 'uncertain'].includes(saveWrite.phase)) return;
        if (saveWrite.phase !== 'committed' || !saveWrite.result) { approveAfterSavePending.current = false; return; }
        if (approveAfterSavePending.current) {
          approveAfterSavePending.current = false;
          await continueSavedApprove(saveWrite.result.version);
        }
        return;
      }
      if (preservingEdit && action === 'APPROVE' && dirty) {
        approveAfterSavePending.current = true;
        await editor.save();
        const saveWrite = commands.getSnapshot().write;
        if (!scope.active) return;
        if (['submitting', 'checking', 'replaying', 'uncertain'].includes(saveWrite.phase)) return;
        if (saveWrite.phase !== 'committed' || !saveWrite.result) { approveAfterSavePending.current = false; return; }
        if (approveAfterSavePending.current) {
          approveAfterSavePending.current = false;
          await continueSavedApprove(saveWrite.result.version);
        }
        return;
      }
      const wasPreserving = preservingEdit;
      if (editing && (action === 'VOID' || action === 'APPROVE')) {
        stopScan();
      }
      const result = await submitDisplayedAction(data, action);
      if (!scope.active) return;
      if (result === 'committed') {
        await refreshCommitted();
      } else if (result === 'changed') {
        autoEditVersion.current = null;
        setEditing(false);
        setPreservingEdit(false);
        setPendingHallNames(null);
        matrix.reset(true);
        onListChangedRef.current();
        await runDetail();
        setNotice('单据已更新，请核对最新内容后再操作。');
      } else {
        const failWrite = commands.getSnapshot().write;
        const failNotice = commands.getSnapshot().notice;
        // Keep user in editing/preservingEdit mode when approve/void fails so they can fix directly
        if (wasPreserving && data) {
          await editor.openExisting(data.document.header.id).catch(() => {});
        }
        if (action === 'APPROVE' && tryHandleNegativeStockError(failWrite.error, { salesId: data.document.header.id, version: data.document.header.version, wasCreate: false }, data)) {
          return;
        }
        setNotice(failNotice ?? '状态操作尚未完成，请检查后重试。');
      }
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) denied(err);
      else if (scope.active) setNotice('状态操作尚未完成，请检查后重试。');
    } finally {
      if (scope.active) setPreparing(false);
    }
  };

  const requestClose = () => {
    if (busy) return;
    if (scanPendingRef.current > 0) {
      setNotice('还有扫码未处理，请等待核对完成后再关闭窗口。');
      return;
    }
    const dirty = isCreate ? !canLeaveV2Sales(session, scanPendingRef.current) : (editing ? matrixState.dirty : preservingEdit ? editor.hasDirtyDraft : false);
    if (dirty) {
      setDiscardOpen(true);
      return;
    }
    stopScan();
    editor.discardEditor(true);
    matrix.reset(true);
    onCloseRef.current();
  };

  const confirmDiscard = () => {
    if (busy) return;
    stopScan();
    editor.discardEditor(true);
    matrix.reset(true);
    setDiscardOpen(false);
    setEditing(false);
    setPreservingEdit(false);
    setPendingHallNames(null);
    onCloseRef.current();
  };

  const toggleScan = () => {
    if (scanOpen) {
      if (scanPendingRef.current > 0) {
        setNotice('还有扫码未处理，请等待核对完成后再收起扫码录入。');
        return;
      }
      stopScan();
      return;
    }
    setViewProduct(null);
    if (activeMatrix) {
      const dir: 'IN' | 'OUT' = matrixState.draft.businessType === 'RETURN' ? 'IN' : 'OUT';
      scanDirRef.current = dir;
      replaceScanController(matrix.createScanner(dir));
    }
    setScanOpen(true);
  };

  // Follow businessType switches (RETURN forces IN; SALE resets to OUT)
  useEffect(() => {
    const defaultDir: 'IN' | 'OUT' = matrixState.draft.businessType === 'RETURN' ? 'IN' : 'OUT';
    if (scanOpen && activeMatrix && scanDirRef.current !== defaultDir) {
      scanDirRef.current = defaultDir;
      replaceScanController(matrix.createScanner(defaultDir));
    }
  }, [matrixState.draft.businessType, scanOpen, activeMatrix, matrix, replaceScanController]);

  const toggleViewProduct = (target: SalesViewedProductTarget) => {
    if (viewProduct?.rowKey === target.rowKey) {
      setViewProduct(null);
      return;
    }
    if (scanOpen && scanPendingRef.current > 0) {
      setNotice('还有扫码未处理，请等待核对完成后再查看商品资料。');
      return;
    }
    stopScan();
    setViewProduct(target);
  };

  const h = data?.document.header;
  const isHistoryDoc = !isCreate && Boolean(data && data.stockBasis === 'CUTOFF_HISTORY');
  const retiredExchange = Boolean(data && isLegacyExchangeSale(data.document));
  const canEditDraft = !isCreate && Boolean(data && h && caps.role !== 'FINANCE' && !retiredExchange && ownsSalesDraft(h, principal));
  const autoEditPending = Boolean(
    !isCreate
    && data
    && canEditDraft
    && data.document.header.status === 'DRAFT'
    && !editing
    && !preservingEdit
    && !unsupportedEdit
    && !hasUnresolvedWrite
    && (autoEditLoading || autoEditVersion.current !== data.document.header.version),
  );
  const splitActive = Boolean(viewProduct || scanOpen);
  const existingDirty = Boolean((editing && matrixState.dirty) || (preservingEdit && editor.hasDirtyDraft));
  const canOutput = !isCreate && !busy && !autoEditPending && Boolean(data) && detailState.phase === 'success' && scope.active && !existingDirty;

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
    ...(!isCreate && session.reader.readHistory ? [{ key: 'history', label: '操作历史', dividerBefore: collapseOutputIntoMore }] : []),
    ...(!isCreate && h?.status === 'DRAFT' && canEditDraft ? [{ key: 'void', label: '作废销货单', danger: true, dividerBefore: true }] : []),
  ];

  const hasRightPrimaryAction = isCreate
    || editing
    || preservingEdit
    || (canEditDraft && h?.status === 'DRAFT' && (!unsupportedEdit || caps.canApprove))
    || (!retiredExchange && caps.canApprove && h?.status === 'DRAFT')
    || (caps.canUnapprove && !retiredExchange && h?.status === 'APPROVED');
  const outputDisabledTitle = existingDirty ? '请先保存当前修改后再输出' : undefined;
  const belowMinBlockTitle = salespersonBelowMin ? '有商品成交单价低于最低售价，营业员无法审核，点击查看明细最低售价' : undefined;

  const drawerExtra = isCreate ? (
    <div className="td-head-actions">
      <UiScanToggleButton
        mode="edit"
        open={scanOpen}
        disabled={busy || !matrix.canScan}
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
            disabled={busy || !matrix.canScan}
            onClick={toggleScan}
          />
          <UiButton
            type={caps.canApprove ? 'secondary' : 'primary'}
            disabled={busy || customerRefreshing || !existingDirty || scanPendingCount > 0 || sizeGroupBlocked}
            title={!existingDirty ? '暂无未保存修改' : undefined}
            onClick={() => void handleSaveExisting()}
          >
            {busy && !preparing ? '保存中…' : '保存'}
          </UiButton>
          {caps.canApprove ? (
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
            type={caps.canApprove ? 'secondary' : 'primary'}
            disabled={busy || !existingDirty}
            title={!existingDirty ? '暂无未保存修改' : undefined}
            onClick={() => void handleSaveExisting()}
          >
            {busy && !preparing ? '保存中…' : '保存'}
          </UiButton>
          {caps.canApprove ? (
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
      ) : (canEditDraft || (caps.canApprove && !retiredExchange)) && h.status === 'DRAFT' ? (
        <>
          {canEditDraft && !unsupportedEdit ? <UiButton disabled={busy} onClick={() => { if (data) void beginEditExisting(data); }}>重试编辑</UiButton> : null}
          {caps.canApprove && !retiredExchange ? (
            <UiButton type="primary" disabled={busy} title={belowMinBlockTitle} onClick={requestExistingApprove}>审核</UiButton>
          ) : null}
        </>
      ) : caps.canUnapprove && !retiredExchange && h.status === 'APPROVED' ? (
        <UiButton disabled={busy} onClick={() => setConfirm('UNAPPROVE')}>弃审</UiButton>
      ) : null}
    </div>
  ) : null;

  const sidePanelNode: ReactNode = viewProduct ? (
    <SalesProductSidePanelV2
      key={viewProduct.productId}
      target={viewProduct}
      productReader={productReader}
      scope={scope}
      denied={denied}
      onClose={() => setViewProduct(null)}
    />
  ) : scanOpen ? (
    activeMatrix && scanController ? (
      <SalesScanEditablePaneV2
        controller={scanController}
        session={matrix}
        direction={matrixState.draft.businessType === 'RETURN' ? 'IN' : 'OUT'}
        {...(h?.number ? { number: h.number } : {})}
        busy={busy}
        onClose={stopScan}
        onPendingChange={updateScanPending}
      />
    ) : data ? (
      <SalesScanReadOnlyPaneV2 detail={data} onClose={stopScan} />
    ) : null
  ) : undefined;

  // Footer financial summary (round-off input lives beside top payment section)
  const renderFooter = () => {
    if (activeMatrix) {
      const m = footerStats.money;
      const qt = footerStats.qtyTotals;
      const isRet = matrixState.draft.businessType === 'RETURN';

      return (
        <div className="td-footer">
          <div className="td-footer-left">
            <strong className="td-footer-total">
              {isRet
                ? `共 ${footerStats.styles} 款 · 退回 ${qt.incomingQty.toString()} 件`
                : `共 ${footerStats.styles} 款 · 合计 ${qt.netQty.toString()} 件`}
            </strong>
            {qt.giftQty !== 0n ? <span className="td-save-state">其中赠品 {qt.giftQty.toString()} 件</span> : null}
            <SalesDetailCategoryFooter summary={footerStats.categorySummary} />
            {m.unpricedRowCount > 0 ? <span className="td-save-state">（{m.unpricedRowCount} 款待填单价）</span> : null}
          </div>
          <div className="sales-footer-finance">
            {!isRet ? (
              <>
                <span className="sales-footer-metric">
                  商品金额 <strong>¥{formatMinorToYuan(m.grossMinor)}</strong>
                </span>
                {m.discountInvalid ? (
                  <span className="sales-footer-metric is-refund">
                    <strong>抹零无效</strong>
                  </span>
                ) : (
                  <>
                    {m.orderDiscountMinor > 0n ? (
                      <span className="sales-footer-metric">
                        抹零 <strong>-¥{formatMinorToYuan(m.orderDiscountMinor)}</strong>
                      </span>
                    ) : null}
                    <span className={`sales-footer-metric ${m.netDueMinor < 0n ? 'is-refund' : 'is-net'}`}>
                      {m.netDueMinor < 0n ? '应退' : '应结'} <strong>¥{formatMinorToYuan(m.netDueMinor < 0n ? -m.netDueMinor : m.netDueMinor)}</strong>
                    </span>
                  </>
                )}
              </>
            ) : (
              <span className="sales-footer-metric is-refund">
                <strong>{salesExchangeSummary(m.netDueMinor.toString())}</strong>
              </span>
            )}
          </div>
        </div>
      );
    }
    if (!data || !h) {
      return (
        <div className="td-footer">
          <span className="td-kbd-hint">{autoEditPending ? '正在准备销货单…' : '正在读取销货单…'}</span>
        </div>
      );
    }
    const pureReturn = isCurrentPureReturn(data);
    const units = data.document.lines.every((l): l is typeof l & { readonly isGift: boolean } => l.isGift !== null)
      ? salesQuantitySummary(data.document.lines)
      : null;
    const signedFlow = h.businessType === 'SALE' && data.document.lines.some(r => r.quantity.startsWith('-'))
      ? salesSignedFlowSummary(data.document.lines)
      : null;
    const totalQty = data.document.lines.reduce((sum, l) => sum + BigInt(l.quantity), 0n).toString();
    return (
      <div className="td-footer">
        <div className="td-footer-left">
          <strong className="td-footer-total">
            {h.businessType === 'SALE'
              ? `共 ${data.productSummary?.productCount ?? '—'} 款 · 合计 ${totalQty} 件`
              : `${pureReturn ? '退货' : '退回'} ${units?.incoming ?? '—'} 件${!pureReturn ? ` · 换出 ${units?.outgoing ?? '—'} 件` : ''}`}
          </strong>
          {signedFlow ? <span className="td-save-state">卖出 {signedFlow.sold} · 退回 {signedFlow.returned}</span> : null}
          {units && units.giftQuantity !== '0' ? <span className="td-save-state">赠品 {units.giftQuantity} 件</span> : null}
          <SalesDetailCategoryFooter summary={data.categorySummary} />
        </div>
        <div className="sales-footer-finance">
          {h.businessType === 'SALE' ? (
            <>
              <span className="sales-footer-metric">商品金额 <strong>¥{salesInputMoney(h.grossAmount)}</strong></span>
              {BigInt(h.orderDiscount) > 0n ? (
                <span className="sales-footer-metric">抹零 <strong>-¥{salesInputMoney(h.orderDiscount)}</strong></span>
              ) : null}
              <span className={`sales-footer-metric ${BigInt(h.netDue) < 0n ? 'is-refund' : 'is-net'}`}>
                {BigInt(h.netDue) < 0n ? '应退' : '应结'} <strong>¥{salesInputMoney(BigInt(h.netDue) < 0n ? (-BigInt(h.netDue)).toString() : h.netDue)}</strong>
              </span>
            </>
          ) : (
            <span className="sales-footer-metric is-refund"><strong>{salesExchangeSummary(h.netDue)}</strong></span>
          )}
        </div>
      </div>
    );
  };

  const confirmMeta = confirm === 'APPROVE'
    ? {
        title: existingDirty ? '保存并审核销货单' : '确认审核销货单',
        body: existingDirty
          ? `将先保存「${h?.number}」的最新修改，随后立即按本单更新库存和收退款流水，确认继续吗？`
          : `审核后「${h?.number}」将立即更新库存和收退款流水，确认继续吗？`,
        confirmText: existingDirty ? '保存并审核' : '确认审核',
        danger: false,
      }
    : confirm === 'UNAPPROVE'
      ? { title: '确认弃审销货单', body: `弃审后「${h?.number}」将撤回本次库存与结算变动，恢复为未审核并可直接修改，确认继续吗？`, confirmText: '确认弃审', danger: false }
      : confirm === 'VOID'
        ? { title: '确认作废销货单', body: `作废后「${h?.number}」不可恢复，也不可再修改或审核，但仍可查看，确认继续吗？`, confirmText: '确认作废', danger: true }
        : null;

  const preservingNote = editorState.input?.note ?? '';
  const pendingHallDraft = editorState.command.editor?.draft?.header;
  const pendingHallChanged = Boolean(
    preservingEdit && data && pendingHallDraft
    && (pendingHallDraft.hallId !== data.document.header.hallId || pendingHallDraft.warehouseId !== data.document.header.warehouseId),
  );

  return (
    <>
      <UiDrawer
        visible={p.visible}
        title={drawerTitle}
        extra={drawerExtra}
        footer={renderFooter()}
        closeLabel="返回列表"
        sidePanel={sidePanelNode}
        sidePanelWidth={viewProduct ? 380 : 580}
        maskClosable={!activeMatrix && !preservingEdit}
        escToExit={!splitActive}
        bodyClassName="td-drawer-body"
        onClose={requestClose}
      >
        <div className="td-alerts">
          {(() => {
            const displayNotice = negativeStockModal ? null : (notice || editorState.notice || writeState.notice);
            return displayNotice ? (
              <UiAlertBar tone="info" label="提示" onClose={() => setNotice('')}>
                {displayNotice}
              </UiAlertBar>
            ) : null;
          })()}

          {(() => {
            if (negativeStockModal) return null;
            const activeHintCount = activeMatrix
              ? Object.keys(stockHintsByRowId ?? {}).length
              : (h?.status === 'DRAFT' ? Object.keys(stockHintsByLineId ?? {}).length : 0);
            if (activeHintCount === 0) return null;
            const hintText = activeMatrix
              ? (caps.canApprove
                  ? `当前有 ${activeHintCount} 款商品超出出库仓库存，仍可正常保存草稿；审核时将弹出二次确认。`
                  : `当前有 ${activeHintCount} 款商品超出出库仓库存，仍可正常保存草稿；保存后由仓库人员、财务或管理员二次确认审核。`)
              : (caps.canApprove
                  ? `当前有 ${activeHintCount} 款商品超出出库仓库存，审核时将弹出二次确认。`
                  : `当前有 ${activeHintCount} 款商品超出出库仓库存，已保存为草稿，需由仓库人员、财务或管理员二次确认审核。`);
            return (
              <UiAlertBar tone="warning" label="负库存提示">
                {hintText}
              </UiAlertBar>
            );
          })()}

          {['submitting', 'checking', 'replaying'].includes(writeState.write.phase) ? (
            <UiAlertBar tone="info" label="提交中" actions={<UiButton onClick={() => commands.cancelWaiting()}>取消等待</UiButton>}>
              正在处理请求，请稍候…
            </UiAlertBar>
          ) : null}

          {writeState.write.phase === 'uncertain' && !recovery ? (
            <UiAlertBar tone="warning" label="待确认" actions={<UiButton type="primary" onClick={() => setRecovery(true)}>查看保存进度</UiButton>}>
              {writeState.notice ?? '刚才网络波动，暂不确定是否已存好。可点右侧按钮查一下结果。'}
            </UiAlertBar>
          ) : null}

          {!isCreate && docId && writeState.write.phase === 'committed' && writeState.write.result?.salesId === docId && writeState.editor?.phase !== 'loading' ? (
            <UiAlertBar
              tone="warning"
              label="待同步"
              actions={
                <UiButton
                  type="primary"
                  onClick={() => {
                    const v = pendingApproveVersion.current;
                    if (v !== null) {
                      setPreparing(true);
                      void continueSavedApprove(v).finally(() => { if (scope.active) setPreparing(false); });
                    } else {
                      void refreshCommitted();
                    }
                  }}
                >
                  刷新单据
                </UiButton>
              }
            >
              {notice || '已保存成功，请点「刷新单据」查看最新内容。'}
            </UiAlertBar>
          ) : null}

          {isCreate && writeState.write.phase === 'committed' && writeState.write.result ? (
            <UiAlertBar
              tone="success"
              label="已保存"
              actions={<UiButton type="primary" onClick={() => finishCreatedToView(writeState.write.result!.salesId)}>查看已保存单据</UiButton>}
            >
              销货单已保存成功。
            </UiAlertBar>
          ) : null}
        </div>

        {activeMatrix ? (
          <SalesEditableBodyV2
            session={session}
            principal={principal}
            caps={caps}
            productReader={productReader}
            denied={denied}
            busy={busy}
            {...(h?.number ? { docNumber: h.number } : {})}
            originalDetail={data ?? null}
            fieldErrors={fieldErrors}
            rowErrors={rowErrors}
            onClearFieldError={k => setFieldErrors(prev => { const next = { ...prev }; delete next[k]; return next; })}
            onClearRowError={rk => setRowErrors(prev => { const next = { ...prev }; delete next[rk]; return next; })}
            viewProduct={viewProduct}
            onToggleViewProduct={toggleViewProduct}
            onOpenRowLabel={req => { if (caps.canPrintLabels) setLabelModal(req); }}
            onFooterChange={setFooterStats}
            {...(stockHintsByRowId ? { stockHintsByRowId } : {})}
          />
        ) : invalidDocId ? (
          <UiAlertBar tone="danger" label="地址无效" actions={<UiButton type="primary" onClick={() => onCloseRef.current()}>返回列表</UiButton>}>
            销货单地址无效，请返回列表重新打开。
          </UiAlertBar>
        ) : !data || autoEditPending ? (
          !data && detailState.error ? (
            <UiAlertBar tone="danger" label="读取失败" actions={<UiButton onClick={() => void runDetail()}>重试</UiButton>}>
              销货单读取失败，请重试。
            </UiAlertBar>
          ) : (
            <SalesDetailSkeletonV2 label={autoEditPending ? '正在准备销货单…' : '正在读取销货单…'} />
          )
        ) : (
          <SalesReadBodyV2
            data={data}
            session={session}
            activeRowKey={viewProduct?.rowKey ?? null}
            canPrintLabels={caps.canPrintLabels}
            {...(preservingEdit && editorState.input
              ? {
                  preservingMode: {
                    note: preservingNote,
                    busy,
                    canReassignHall: Boolean(editor.historicalHallReferenceReader),
                    ...(pendingHallChanged && pendingHallDraft
                      ? {
                          pendingHallLabel: pendingHallNames
                            ? `厅：${pendingHallNames.hallName} / 仓：${pendingHallNames.warehouseName}`
                            : '已选择新营业厅与出库仓（保存后生效）',
                        }
                      : {}),
                    onNoteChange: nextNote => editor.updateInput({ ...editorState.input!, note: nextNote }),
                    onApplyHallWarehouse: (hall, wh) => {
                      setPendingHallNames({ hallName: hall.name, warehouseName: wh.name });
                      editor.applyHistoricalHallWarehouse(hall, wh);
                    },
                  },
                }
              : {})}
            onViewProduct={toggleViewProduct}
            onOpenRowLabel={req => { if (caps.canPrintLabels) setLabelModal(req); }}
            onNotice={setNotice}
            denied={denied}
            {...(stockHintsByLineId ? { stockHintsByLineId } : {})}
          />
        )}
      </UiDrawer>

      <UiModal
        visible={writeState.write.phase === 'uncertain' && recovery}
        title="正在确认保存结果"
        width={460}
        onCancel={() => setRecovery(false)}
        footer={
          <>
            <UiButton onClick={() => void recover(commands.checkReceipt())}>查一下结果</UiButton>
            <UiButton type="primary" onClick={() => void recover(commands.replayOriginal())}>重新发送</UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>{writeState.notice ?? '刚才网络波动，暂不确定是否已存好。可先查一下保存结果，确认未保存再重发。'}</p>
      </UiModal>

      <UiModal
        visible={belowMinModal !== null}
        title={belowMinModal?.intent === 'BLOCK_APPROVE' ? '成交单价低于最低售价，无法审核' : '成交单价低于最低售价，确认继续吗？'}
        width={600}
        onCancel={() => setBelowMinModal(null)}
        footer={
          belowMinModal?.intent === 'BLOCK_APPROVE' ? (
            <>
              <UiButton onClick={() => setBelowMinModal(null)}>我知道了</UiButton>
              {isCreate ? (
                <UiButton
                  type="primary"
                  disabled={busy}
                  onClick={() => {
                    setBelowMinModal(null);
                    void handleSaveCreate(false, true);
                  }}
                >
                  仅保存草稿
                </UiButton>
              ) : editing && existingDirty ? (
                <UiButton
                  type="primary"
                  disabled={busy}
                  onClick={() => {
                    setBelowMinModal(null);
                    void handleSaveExisting(true);
                  }}
                >
                  仅保存草稿
                </UiButton>
              ) : null}
            </>
          ) : (
            <>
              <UiButton onClick={() => setBelowMinModal(null)}>返回修改</UiButton>
              <UiButton
                type="primary"
                status="danger"
                disabled={busy}
                onClick={() => {
                  const intent = belowMinModal?.intent;
                  setBelowMinModal(null);
                  if (intent === 'SAVE_CREATE') void handleSaveCreate(false, true);
                  else if (intent === 'APPROVE_CREATE') void handleSaveCreate(true, true);
                  else if (intent === 'SAVE_EXISTING') void handleSaveExisting(true);
                  else if (intent === 'APPROVE_EXISTING') setConfirm('APPROVE');
                }}
              >
                {belowMinModal?.intent === 'APPROVE_CREATE' || belowMinModal?.intent === 'APPROVE_EXISTING' ? '确认并审核' : '确认保存'}
              </UiButton>
            </>
          )
        }
      >
        <p className="td-confirm-lead">
          {belowMinModal?.intent === 'BLOCK_APPROVE'
            ? <>共 <strong>{belowMinModal.items.length}</strong> 款商品低于最低售价，营业员不可审核，可调整单价或先存草稿后联系仓库人员、财务或管理员：</>
            : <>共 <strong>{belowMinModal?.items.length ?? 0}</strong> 款商品成交单价低于最低售价，请核对后再继续：</>}
        </p>
        <div className="td-confirm-table-wrap">
          <table className="td-confirm-table">
            <thead>
              <tr>
                <th>商品 / 规格</th>
                <th className="is-num">成交单价</th>
                <th className="is-num">最低售价</th>
                <th className="is-num">低于底价</th>
              </tr>
            </thead>
            <tbody>
              {(belowMinModal?.items ?? []).map(item => (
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
                    <span className={belowMinModal?.intent === 'BLOCK_APPROVE' ? 'td-confirm-num-danger' : 'td-confirm-num-warn'}>
                      ¥{item.dealPrice}
                    </span>
                  </td>
                  <td className="is-num">
                    <span className="td-confirm-num-strong">¥{item.minimumPrice}</span>
                  </td>
                  <td className="is-num">
                    <span className="td-confirm-pill-danger">
                      {item.diffAmount ? `-¥${item.diffAmount}` : '—'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </UiModal>

      <UiModal
        visible={negativeStockModal !== null}
        title={negativeStockModal?.allowNegativeStock ? '审核后将产生负库存，确认继续审核吗？' : '当前库存不足，无法审核'}
        width={600}
        onCancel={() => {
          const target = negativeStockModal;
          setNegativeStockModal(null);
          if (target?.wasCreate) finishCreatedToView(target.salesId);
        }}
        footer={
          negativeStockModal?.allowNegativeStock ? (
            <>
              <UiButton
                onClick={() => {
                  const target = negativeStockModal;
                  setNegativeStockModal(null);
                  if (target?.wasCreate) finishCreatedToView(target.salesId);
                }}
              >
                {canEditDraft || negativeStockModal?.wasCreate ? '返回修改' : '取消'}
              </UiButton>
              <UiButton
                type="primary"
                status="danger"
                disabled={busy}
                onClick={() => void handleConfirmNegativeStockApprove()}
              >
                确认负库存审核
              </UiButton>
            </>
          ) : (
            <UiButton
              type="primary"
              onClick={() => {
                const target = negativeStockModal;
                setNegativeStockModal(null);
                if (target?.wasCreate) finishCreatedToView(target.salesId);
              }}
            >
              我知道了
            </UiButton>
          )
        }
      >
        <p className="td-confirm-lead">
          {negativeStockModal?.allowNegativeStock
            ? <>「<strong>{negativeStockModal.warehouseName}</strong>」共 <strong>{negativeStockModal.items.length}</strong> 款商品审核后将变为负库存，单据已保存，请核对当前库存后再确认审核：</>
            : <>「<strong>{negativeStockModal?.warehouseName ?? '当前出库仓'}</strong>」不允许负库存审核，单据已存为草稿，请补货或调整数量：</>}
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
              {(negativeStockModal?.items ?? []).map(item => (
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
        onCancel={() => setConfirm(null)}
        footer={
          <>
            <UiButton onClick={() => setConfirm(null)}>取消</UiButton>
            <UiButton
              type="primary"
              {...(confirmMeta?.danger ? { status: 'danger' as const } : {})}
              disabled={busy}
              onClick={() => void handleStatusConfirm()}
            >
              {confirmMeta?.confirmText ?? '确定'}
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>{confirmMeta?.body}</p>
      </UiModal>

      <UiModal
        visible={discardOpen}
        title="这张销货单还没保存"
        width={420}
        onCancel={() => setDiscardOpen(false)}
        footer={
          <>
            <UiButton onClick={() => setDiscardOpen(false)}>继续编辑</UiButton>
            <UiButton type="primary" status="danger" disabled={busy} onClick={confirmDiscard}>放弃修改</UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>刚才改的内容还没存，直接离开会丢失，要继续吗？</p>
      </UiModal>

      <UiDocumentHistoryModal
        visible={historyOpen}
        documentId={docId}
        title={h?.number ? `操作历史 · ${h.number}` : '销货单操作历史'}
        subtitle="仅显示本系统已记录的保存、审核、弃审和作废；旧系统操作记录未必保留。"
        scope={scope}
        {...(session.reader.readHistory && docId
          ? {
              readPage: (page, pageSize, signal) =>
                session.reader.readHistory!({
                  parameters: { salesId: entityId('sales', docId), page, pageSize },
                  signal,
                  identity: scope.identity,
                  routeInstanceId: scope.routeInstanceId,
                  entityId: docId,
                }),
            }
          : {})}
        onClose={() => setHistoryOpen(false)}
        denied={denied}
      />

      <SalesSlipPrintModalV2
        visible={printOpen}
        detail={data ?? null}
        onClose={() => setPrintOpen(false)}
      />

      <DocumentLabelModalHostV2
        request={labelModal}
        onClose={() => setLabelModal(null)}
      />
    </>
  );
}
