import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Message } from '@arco-design/web-react';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import type { DocumentScanController } from '../../../components/document-scan-controller.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import { LatestQuery } from '../../../loading/latest-query.ts';
import type { SalesDetailDto, SalesDetailQuery } from '../../../sales/contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import {
  UiActionMenu,
  UiAlertBar,
  UiButton,
  UiDocumentStatus,
  UiDrawer,
  UiScanToggleButton,
} from '../../ui/index.ts';
import { SalesDetailSkeletonV2, SalesDrawerFooterV2 } from './SalesDrawerFooterV2.tsx';
import {
  SalesDrawerModalsV2,
  type SalesBelowMinModalState,
  type SalesDrawerConfirmAction,
} from './SalesDrawerModalsV2.tsx';
import {
  SalesEditableBodyV2,
  type SalesEditableFooterStats,
  type SalesHeaderFieldErrors,
  type SalesSkuRowError,
} from './SalesEditableBodyV2.tsx';
import type {
  DocumentLabelLineInput as SalesLabelLineInput,
  DocumentLabelModalRequest as SalesLabelModalRequest,
} from '../labels/DocumentLabelModalHostV2.tsx';
import { SalesProductSidePanelV2, type SalesViewedProductTarget } from './SalesProductSidePanelV2.tsx';
import { SalesReadBodyV2 } from './SalesReadBodyV2.tsx';
import { SalesScanEditablePaneV2, SalesScanReadOnlyPaneV2 } from './SalesScanPaneV2.tsx';
import {
  computeSalesDetailStockCells,
  computeSalesMatrixStockCells,
  countShortageStockCells,
  downloadSalesWorkbook,
  findBelowMinimumDetailLines,
  parseSalesNegativeStockError,
  validateSalesMatrixDraftForSave,
  type SalesNegativeStockModalState,
  type SalesStockSnapshot,
} from './sales-drawer-helpers.ts';
import {
  canApproveSalesDocument,
  detectSalespersonSpecialBlockForDetail,
  detectSalespersonSpecialBlockForMatrix,
  findBelowMinimumMatrixRows,
  getSalesRoleCapabilities,
  isLegacyExchangeSale,
  isNonRetailCustomer,
  ownsSalesDraft,
  requiresPreservingFactsMode,
  type SalesBelowMinimumItem,
  type SalespersonSpecialBlockInfo,
} from './sales-v2-core.ts';
import { canLeaveV2Sales, type V2SalesSession } from './session.ts';

export function SalesDetailDrawerV2(p: {
  visible: boolean;
  mode: 'create' | 'view';
  documentId: string | null;
  initialNotice?: string;
  session: V2SalesSession;
  principal: AuthenticationPrincipal;
  productReader: ProductReadOnlyReader;
  onClose: () => void;
  onOpenDocument: (id: string, opts?: { readonly initialNotice?: string }) => void;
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
  const [defaultsLoading, setDefaultsLoading] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [approving, setApproving] = useState(false);
  const [notice, setNotice] = useState(p.initialNotice ?? '');
  const preserveInitialNoticeRef = useRef(Boolean(p.initialNotice));
  const [confirm, setConfirm] = useState<SalesDrawerConfirmAction | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [labelModal, setLabelModal] = useState<SalesLabelModalRequest | null>(null);
  const [recovery, setRecovery] = useState(true);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanController, setScanController] = useState<DocumentScanController | null>(null);
  const scanControllerRef = useRef<DocumentScanController | null>(null);
  const scanDirRef = useRef<'IN' | 'OUT' | null>(null);
  const scanPendingRef = useRef(0);
  const [scanPendingCount, setScanPendingCount] = useState(0);
  const [viewProduct, setViewProduct] = useState<SalesViewedProductTarget | null>(null);
  const [pendingHallNames, setPendingHallNames] = useState<{ readonly hallName: string; readonly warehouseName: string } | null>(null);
  const [belowMinModal, setBelowMinModal] = useState<SalesBelowMinModalState | null>(null);
  const [specialBlockModal, setSpecialBlockModal] = useState<SalespersonSpecialBlockInfo | null>(null);
  const [negativeStockModal, setNegativeStockModal] = useState<SalesNegativeStockModalState | null>(null);
  const [stockSnap, setStockSnap] = useState<SalesStockSnapshot | null>(null);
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

  const replaceScanController = useCallback((next: DocumentScanController | null) => {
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
    if (!p.visible) {
      preserveInitialNoticeRef.current = false;
      return;
    }
    stopScan();
    setViewProduct(null);
    setFieldErrors({});
    setRowErrors({});
    if (p.initialNotice) {
      preserveInitialNoticeRef.current = true;
      setNotice(p.initialNotice);
    } else {
      preserveInitialNoticeRef.current = false;
      setNotice('');
    }
    setConfirm(null);
    setBelowMinModal(null);
    setSpecialBlockModal(null);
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

  // Create mode initialization & automatic default chain (salesperson -> hall -> customer -> retail settlement)
  useEffect(() => {
    if (!p.visible || !isCreate || !scope.active) { setDefaultsLoading(false); return; }
    setDefaultsLoading(true);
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

        const [custs, warehouses] = await Promise.all([
          session.current.readSalesReferences({ kind: 'customer', hallId, search: '', page: 1, pageSize: 20 }, signal).catch(() => null),
          session.current.readSalesReferences({ kind: 'warehouse', hallId, search: '', page: 1, pageSize: 20 }, signal).catch(() => null),
        ]);
        if (signal.aborted || matrix.getSnapshot().draft.hall?.id !== hall.id) return;
        if (!matrix.getSnapshot().draft.warehouse && warehouses?.items.length) {
          const recWh = warehouses.recommendationAvailability === 'AVAILABLE' ? warehouses.items.filter(w => w.isRecommended === true) : [];
          const pickWh = recWh.length === 1 ? recWh[0] : warehouses.items.length === 1 ? warehouses.items[0] : undefined;
          if (pickWh) matrix.applyDefaultReference('warehouse', pickWh, matrix.getSnapshot().draft);
        }
        if (custs) {
          const beforeCust = matrix.getSnapshot().draft;
          const rec = custs.recommendationAvailability === 'AVAILABLE' ? custs.items.filter(r => r.isRecommended === true) : [];
          const pickCust = rec.length === 1 ? rec[0] : custs.items.length === 1 ? custs.items[0] : undefined;
          if (pickCust && !matrix.applyDefaultReference('customer', pickCust, beforeCust) && caps.lockRetailCustomer) {
            const latest = matrix.getSnapshot().draft;
            if (!latest.customer && latest.hall?.id === hall.id) matrix.applyDefaultReference('customer', pickCust, latest);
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
      } finally {
        if (!signal.aborted) setDefaultsLoading(false);
      }
    })();

    return () => {
      ctrl.abort();
      if (defaultCtrlRef.current === ctrl) { defaultCtrlRef.current = null; setDefaultsLoading(false); }
    };
  }, [p.visible, isCreate, scope, matrix, editor, session, principal.hallId, caps.lockRetailCustomer, denied]);

  const beginEditExisting = useCallback(async (detail: SalesDetailDto) => {
    setUnsupportedEdit(false);
    setPreservingEdit(false);
    if (preserveInitialNoticeRef.current) {
      preserveInitialNoticeRef.current = false;
    } else {
      setNotice('');
    }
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

  const stockCellsByRowId = useMemo(() => {
    const activeWhId = matrixState.draft.warehouse?.id ?? null;
    if (!activeMatrix || !stockSnap || !activeWhId || stockSnap.warehouseId !== activeWhId) return undefined;
    return computeSalesMatrixStockCells(matrixState.draft.rows, stockSnap, caps.restrictSpecialApprove);
  }, [activeMatrix, stockSnap, matrixState.draft.warehouse?.id, matrixState.draft.rows, caps.restrictSpecialApprove]);

  const stockCellsByLineId = useMemo(() => {
    if (activeMatrix || !data || data.document.header.status !== 'DRAFT' || !stockSnap || stockSnap.warehouseId !== data.document.header.warehouseId) return undefined;
    return computeSalesDetailStockCells(data.document.lines, stockSnap, caps.restrictSpecialApprove);
  }, [activeMatrix, data, stockSnap, caps.restrictSpecialApprove]);

  const sizeGroupBlocked = Boolean(activeMatrix && footerStats.sizeGroupBlocked);
  const salespersonBelowMin = Boolean(
    caps.blockBelowMinimumApprove && (
      activeMatrix
        ? footerStats.belowMinimumCount > 0
        : data?.document.header.status === 'DRAFT' && findBelowMinimumDetailLines(data).length > 0
    ),
  );

  const finishCreatedToView = useCallback((salesId: string, initialNotice?: string) => {
    stopScan();
    editor.discardEditor(true);
    matrix.reset(true);
    onListChangedRef.current(true);
    onOpenDocumentRef.current(salesId, initialNotice ? { initialNotice } : undefined);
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
    const parsed = parseSalesNegativeStockError({
      err,
      target,
      detailRef: detailForLabels ?? editor.getSnapshot().command.editor?.detail ?? null,
      matrixRows: matrix.getSnapshot().draft.rows,
      fallbackWarehouseName: matrix.getSnapshot().draft.warehouse?.name ?? '当前出库仓',
    });
    if (!parsed) return false;
    if (parsed.stockUpdate) {
      const upd = parsed.stockUpdate;
      setStockSnap(prev => ({
        warehouseId: upd.warehouseId,
        allowNegativeStock: upd.allowNegativeStock,
        balances: prev && prev.warehouseId === upd.warehouseId ? { ...prev.balances, ...upd.balances } : upd.balances,
      }));
    }
    setNegativeStockModal(parsed.modal);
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
      if (refreshed.document.header.status === 'DRAFT') preserveInitialNoticeRef.current = true;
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
      preserveInitialNoticeRef.current = true;
      autoEditVersion.current = null;
      setAutoEditRetryEpoch(n => n + 1);
      onListChangedRef.current();
      await runDetail();
      setNotice('单据已更新，请核对最新内容后再操作。');
    } else {
      const writeErr = commands.getSnapshot().write.error;
      const willAutoEdit = !['submitting', 'checking', 'replaying', 'uncertain'].includes(commands.getSnapshot().write.phase);
      if (tryHandleNegativeStockError(writeErr, { salesId: refreshed.document.header.id, version: refreshed.document.header.version, wasCreate: false }, refreshed)) {
        if (willAutoEdit) {
          autoEditVersion.current = null;
          setAutoEditRetryEpoch(n => n + 1);
        }
        return;
      }
      const failMsg = editor.getSnapshot().notice ?? commands.getSnapshot().notice ?? '单据已保存，但审核尚未完成，请核对后重试。';
      if (willAutoEdit) {
        preserveInitialNoticeRef.current = true;
        autoEditVersion.current = null;
        setAutoEditRetryEpoch(n => n + 1);
      }
      setNotice(failMsg);
    }
  }, [docId, refreshCommitted, scope.active, detailQuery, submitDisplayedAction, runDetail, editor, commands, tryHandleNegativeStockError]);

  const approveNewlyCreated = useCallback(async (salesId: string, version: number, confirmNegativeStock = false) => {
    setApproving(true);
    try {
      editor.discardEditor(true);
      const opened = await editor.openExisting(salesId);
      if (!scope.active) return;
      const reopenedDetail = editor.getSnapshot().command.editor?.detail ?? null;
      const reopened = reopenedDetail?.document.header;
      let failMsg: string | undefined;
      if (opened && reopened && reopened.version === version && reopened.status === 'DRAFT') {
        await editor.submit('APPROVE', confirmNegativeStock ? { confirmNegativeStock: true } : undefined);
        if (!scope.active) return;
        const after = editor.getSnapshot().command.write;
        if (['submitting', 'checking', 'replaying', 'uncertain'].includes(after.phase)) return;
        if (after.phase === 'rejected' && tryHandleNegativeStockError(after.error, { salesId, version, wasCreate: true }, reopenedDetail)) {
          return;
        }
        if (after.phase !== 'committed') {
          failMsg = editor.getSnapshot().notice ?? commands.getSnapshot().notice ?? '单据已保存为草稿，但自动审核未通过，请核对后重试。';
        }
      } else {
        failMsg = editor.getSnapshot().notice ?? commands.getSnapshot().notice ?? '单据已保存为草稿，但自动审核未通过，请核对后重试。';
      }
      if (failMsg) {
        Message.warning(failMsg);
      }
      if (scope.active) finishCreatedToView(salesId, failMsg);
    } finally {
      if (scope.active) setApproving(false);
    }
  }, [editor, commands, scope.active, finishCreatedToView, tryHandleNegativeStockError]);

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
            setNotice(editor.getSnapshot().notice ?? commands.getSnapshot().notice ?? '负库存审核未能完成，请重试。');
          }
        }
      } else {
        await continueSavedApprove(target.version, true);
      }
    } finally {
      if (scope.active) setPreparing(false);
    }
  };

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
      } else if (after.result.status === 'VOID') {
        approveAfterSavePending.current = false; autoEditVersion.current = null; setEditing(false); setPreservingEdit(false); setPendingHallNames(null); matrix.reset(true); editor.discardEditor(true); onListChangedRef.current();
        const num = detailQuery.getSnapshot().success?.data?.document.header.number; Message.success(num ? `销货单 ${num} 已删除` : '销货单已删除'); onCloseRef.current();
      } else {
        approveAfterSavePending.current = false;
        await refreshCommitted();
      }
    }
  }, [scope.active, commands, isCreate, approveNewlyCreated, finishCreatedToView, continueSavedApprove, refreshCommitted, matrix, editor, detailQuery]);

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

  const validateMatrixBeforeSave = (): boolean => {
    const snap = matrix.getSnapshot();
    const res = validateSalesMatrixDraftForSave(snap.draft, snap.seeded, caps);
    if (res.fieldErrors) setFieldErrors(res.fieldErrors);
    if (res.rowErrors) setRowErrors(res.rowErrors);
    if (res.notice) setNotice(res.notice);
    return res.ok;
  };

  const collectActiveBelowMinItems = (): readonly SalesBelowMinimumItem[] => {
    if (activeMatrix) {
      const draft = matrix.getSnapshot().draft;
      if (!caps.hideWholesalePrices && isNonRetailCustomer(draft.customer)) return [];
      return findBelowMinimumMatrixRows(
        draft.rows.map(r => {
          const spec = [r.color?.name, r.fit?.name, r.size?.name].filter(Boolean).join(' · ');
          return {
            ...r,
            key: r.id,
            ...(spec ? { specLabel: spec } : {}),
          };
        }),
        draft.orderDiscount,
        draft.businessType,
      );
    }
    if (data && data.document.header.status === 'DRAFT') {
      const cp = data.customerPricing;
      const nonRetailDetail = Boolean(cp && (cp.isHallDefaultCustomer !== undefined ? !cp.isHallDefaultCustomer : cp.priceTier !== 'retail_price'));
      if (!caps.hideWholesalePrices && nonRetailDetail) return [];
      return findBelowMinimumDetailLines(data);
    }
    return [];
  };

  const collectActiveSpecialBlock = (): SalespersonSpecialBlockInfo | null => {
    if (!caps.restrictSpecialApprove) return null;
    if (activeMatrix) {
      const draft = matrix.getSnapshot().draft;
      return detectSalespersonSpecialBlockForMatrix({
        businessType: draft.businessType,
        orderDiscount: draft.orderDiscount,
        rows: draft.rows.map(r => ({ ...r, key: r.id })),
      });
    }
    if (data && data.document.header.status === 'DRAFT') {
      return detectSalespersonSpecialBlockForDetail(data);
    }
    return null;
  };

  const handleSaveCreate = async (andApprove: boolean, skipBelowMinConfirm = false) => {
    if (sizeGroupBlocked) { setNotice('商品尺码组尚未读取完成，请重试加载后再操作。'); return; }
    if (scanPendingRef.current > 0) { setNotice('还有扫码未处理，请等待核对完成后再保存。'); return; }
    if (!validateMatrixBeforeSave()) return;
    if (andApprove && caps.restrictSpecialApprove) {
      const specialBlock = collectActiveSpecialBlock();
      if (specialBlock) {
        setSpecialBlockModal(specialBlock);
        return;
      }
    }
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
    if (caps.restrictSpecialApprove) {
      const specialBlock = collectActiveSpecialBlock();
      if (specialBlock) {
        setSpecialBlockModal(specialBlock);
        return;
      }
    }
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
    if (action === 'APPROVE' && !canApproveSalesDocument(data.document.header, principal)) return;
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
        if (action === 'VOID') { autoEditVersion.current = null; setEditing(false); setPreservingEdit(false); setPendingHallNames(null); matrix.reset(true); editor.discardEditor(true); onListChangedRef.current(); Message.success(`销货单 ${data.document.header.number} 已删除`); onCloseRef.current(); return; }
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
        const failNotice = editor.getSnapshot().notice ?? commands.getSnapshot().notice;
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
  const canApproveThisDoc = isCreate
    ? caps.canApprove
    : Boolean(data && h && caps.canApprove && !retiredExchange && canApproveSalesDocument(h, principal));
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
        footer={
          <SalesDrawerFooterV2
            activeMatrix={activeMatrix}
            matrixBusinessType={matrixState.draft.businessType}
            footerStats={footerStats}
            data={data}
            autoEditPending={autoEditPending}
          />
        }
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
              <UiAlertBar tone="info" label="提示" onClose={() => { preserveInitialNoticeRef.current = false; setNotice(''); }}>
                {displayNotice}
              </UiAlertBar>
            ) : null;
          })()}

          {(() => {
            if (negativeStockModal) return null;
            const activeHintCount = activeMatrix
              ? countShortageStockCells(stockCellsByRowId)
              : (h?.status === 'DRAFT' ? countShortageStockCells(stockCellsByLineId) : 0);
            const activeZeroBlock = activeMatrix
              ? detectSalespersonSpecialBlockForMatrix({ businessType: matrixState.draft.businessType, orderDiscount: matrixState.draft.orderDiscount, rows: matrixState.draft.rows.map(r => ({ ...r, key: r.id })) })
              : (data && h?.status === 'DRAFT' ? detectSalespersonSpecialBlockForDetail(data) : null);
            const roBelowMin = !activeMatrix && data && h?.status === 'DRAFT'
              ? ((!caps.hideWholesalePrices && Boolean(data.customerPricing && (data.customerPricing.isHallDefaultCustomer !== undefined ? !data.customerPricing.isHallDefaultCustomer : data.customerPricing.priceTier !== 'retail_price'))) ? [] : findBelowMinimumDetailLines(data))
              : [];
            return (
              <>
                {activeHintCount > 0 ? (
                  <UiAlertBar tone={caps.restrictSpecialApprove ? 'danger' : 'warning'} label="负库存提示">
                    {activeMatrix
                      ? (!caps.restrictSpecialApprove
                          ? `当前有 ${activeHintCount} 款商品超出出库仓库存，仍可正常保存草稿；审核时将弹出二次确认。`
                          : `当前有 ${activeHintCount} 款商品超出出库仓库存，营业员无法负库存审核；可先保存草稿后由仓库人员、财务或管理员核对审核。`)
                      : (!caps.restrictSpecialApprove
                          ? `当前有 ${activeHintCount} 款商品超出出库仓库存，审核时将弹出二次确认。`
                          : `当前有 ${activeHintCount} 款商品超出出库仓库存，营业员无法负库存审核，请联系仓库人员、财务或管理员核对审核。`)}
                  </UiAlertBar>
                ) : null}
                {roBelowMin.length > 0 ? (
                  <UiAlertBar tone={caps.blockBelowMinimumApprove ? 'danger' : 'warning'} label={caps.hideMinimumPrice ? '价格提醒' : '最低售价'}>
                    {roBelowMin.map(b => (
                      caps.hideMinimumPrice
                        ? `${b.productLabel} ${b.afterOrderDiscount ? '抹零折算价' : '成交价'} ¥${b.dealPrice} 低于销售底价`
                        : `${b.productLabel} ${b.afterOrderDiscount ? '抹零折算价' : '成交价'} ¥${b.dealPrice} 低于最低售价 ¥${b.minimumPrice}`
                    )).join('；')}。
                    {caps.blockBelowMinimumApprove ? '营业员无法审核，请联系仓库人员、财务或管理员核对审核。' : '请确认价格无误后再审核。'}
                  </UiAlertBar>
                ) : null}
                {activeZeroBlock ? (
                  <UiAlertBar tone={caps.restrictSpecialApprove ? 'danger' : 'warning'} label="非赠品 0 元">
                    {caps.restrictSpecialApprove
                      ? '单据包含非赠品 0 元（或抹零后 0 元）商品，营业员无法审核；如属赠品请点「赠品」标记，否则请先保存草稿并联系仓库人员、财务或管理员核对审核。'
                      : '单据包含非赠品 0 元（或抹零后 0 元）商品，请确认价格或是否需标记为赠品后再审核。'}
                  </UiAlertBar>
                ) : null}
              </>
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
            defaultsLoading={isCreate && defaultsLoading}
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
            {...(stockCellsByRowId ? { stockCellsByRowId } : {})}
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
            hideWholesalePrices={caps.hideWholesalePrices}
            hideMinimumPrice={caps.hideMinimumPrice}
            blockBelowMinimumApprove={caps.blockBelowMinimumApprove}
            {...(stockCellsByLineId ? { stockCellsByLineId } : {})}
          />
        )}
      </UiDrawer>

      <SalesDrawerModalsV2
        busy={busy}
        isCreate={isCreate}
        editing={editing}
        existingDirty={existingDirty}
        canEditDraft={canEditDraft}
        docId={docId}
        docNumber={h?.number}
        data={data}
        scope={scope}
        historyReader={session.reader.readHistory ? { readHistory: session.reader.readHistory } : undefined}
        denied={denied}
        uncertainRecoveryVisible={writeState.write.phase === 'uncertain' && recovery}
        uncertainNotice={writeState.notice}
        onCloseRecovery={() => setRecovery(false)}
        onCheckReceipt={() => void recover(commands.checkReceipt())}
        onReplayOriginal={() => void recover(commands.replayOriginal())}
        belowMinModal={belowMinModal}
        hideMinimumPrice={caps.hideMinimumPrice}
        onCloseBelowMinModal={() => setBelowMinModal(null)}
        specialBlockModal={specialBlockModal}
        onCloseSpecialBlockModal={() => setSpecialBlockModal(null)}
        isRestrictedApprover={caps.restrictSpecialApprove}
        onSaveCreate={(andApprove, skip) => void handleSaveCreate(andApprove, skip)}
        onSaveExisting={skip => void handleSaveExisting(skip)}
        onSetConfirm={setConfirm}
        negativeStockModal={negativeStockModal}
        onCloseNegativeStockModal={target => {
          setNegativeStockModal(null);
          if (target?.wasCreate) finishCreatedToView(target.salesId);
        }}
        onConfirmNegativeStockApprove={() => void handleConfirmNegativeStockApprove()}
        confirm={confirm}
        onConfirmStatusAction={() => void handleStatusConfirm()}
        discardOpen={discardOpen}
        onCloseDiscard={() => setDiscardOpen(false)}
        onConfirmDiscard={confirmDiscard}
        historyOpen={historyOpen}
        onCloseHistory={() => setHistoryOpen(false)}
        printOpen={printOpen}
        onClosePrint={() => setPrintOpen(false)}
        labelModal={labelModal}
        onCloseLabelModal={() => setLabelModal(null)}
      />
    </>
  );
}
