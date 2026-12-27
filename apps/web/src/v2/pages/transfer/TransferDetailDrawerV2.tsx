import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Message } from '@arco-design/web-react';
import { effectiveOperationalRole } from '../../../../../../packages/domain/src/roles.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import { transferProposalLineIdentity, transferProposalRowKey } from '../../../current-form/transfer-proposal.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import { LatestQuery } from '../../../loading/latest-query.ts';
import { createProductFullPageHttpReader } from '../../../products/product-page-http-reader.ts';
import type { TransferDetailDto } from '../../../transfers/contracts.ts';
import { TransferCommandError } from '../../../transfers/commands/contracts.ts';
import { transferMatrix } from '../../../transfers/matrix.ts';
import { assertTransferDetailsUnchanged, createTransferYintaiWorkbook, triggerXlsxDownload } from '../../../transfers/yintai-export.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import {
  UiActionMenu, UiAlertBar, UiButton, UiDocumentHistoryModal, UiDocumentStatus, UiDrawer, UiModal, UiScanToggleButton,
  type UiSizeMatrixCellHint, type UiSizeMatrixRowError,
} from '../../ui/index.ts';
import { TransferDetailCategoryFooter } from './CategorySummaryCell.tsx';
import { canApproveTransfer, canUnapproveTransfer, ownsTransferDraft } from './permissions.ts';
import { canLeaveV2Transfer, type V2TransferSession } from './session.ts';
import {
  DocumentLabelModalHostV2,
  type DocumentLabelLineInput as V2LabelLineInput,
  type DocumentLabelModalRequest as LabelModalRequest,
} from '../labels/DocumentLabelModalHostV2.tsx';
import { ProductArchiveSidePanelV2, TransferDetailSkeletonV2, type ViewedProductTarget } from './TransferProductSidePanelV2.tsx';
import { resolveSectionSizesV2, sumRawQuantitiesV2, TransferProposalBodyV2, type FieldErrors } from './TransferProposalBodyV2.tsx';
import { TransferReadBodyV2 } from './TransferReadBodyV2.tsx';
import { TransferScanEditablePaneV2, TransferScanReadOnlyPaneV2 } from './TransferScanPaneV2.tsx';
import { TransferSlipPrintModalV2 } from './TransferSlipPrintModalV2.tsx';

export { resolveSectionSizesV2, sumRawQuantitiesV2 };

export function TransferDetailDrawerV2(p: {
  visible: boolean;
  mode: 'create' | 'view';
  documentId: string | null;
  initialNotice?: string;
  session: V2TransferSession;
  principal: AuthenticationPrincipal;
  http: HttpQueryOptions;
  productReader: ProductReadOnlyReader;
  existingEdit: boolean;
  onClose: () => void;
  onOpenDocument: (id: string, opts?: { readonly initialNotice?: string }) => void;
  onListChanged: (resetFilters?: boolean) => void;
  denied: (error: HttpQueryError) => void;
}) {
  const { session, principal, http, productReader, denied } = p;
  const { workspace, scope } = session;
  const onListChangedRef = useRef(p.onListChanged);
  const onOpenDocumentRef = useRef(p.onOpenDocument);
  const onCloseRef = useRef(p.onClose);
  onListChangedRef.current = p.onListChanged;
  onOpenDocumentRef.current = p.onOpenDocument;
  onCloseRef.current = p.onClose;
  const exportCtrlRef = useRef<AbortController | null>(null);
  const writeState = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot, workspace.getSnapshot);
  const createState = useSyncExternalStore(session.create.subscribe, session.create.getSnapshot, session.create.getSnapshot);
  const isCreate = p.mode === 'create';
  const docId = p.documentId;

  const detailQuery = useMemo(
    () => new LatestQuery({ scope, execute: session.readViewedDetail, versionOf: detail => BigInt(detail.document.header.version) }),
    [scope, session.readViewedDetail, docId],
  );
  useEffect(() => () => detailQuery.dispose(), [detailQuery]);
  useEffect(() => () => {
    exportCtrlRef.current?.abort();
    exportCtrlRef.current = null;
    setScanController(prev => { prev?.dispose(); return null; });
    if (!workspace.hasUnresolvedWrite) workspace.discardEditor();
  }, [workspace]);
  const detailState = useSyncExternalStore(detailQuery.subscribe, detailQuery.getSnapshot, detailQuery.getSnapshot);

  const yintaiReader = useMemo(() => createProductFullPageHttpReader(http, ['barcodes']), [http]);

  const [editing, setEditing] = useState(false);
  const [unsupportedEdit, setUnsupportedEdit] = useState(false);
  const [autoEditLoading, setAutoEditLoading] = useState(false);
  const [autoEditRetryEpoch, setAutoEditRetryEpoch] = useState(0);
  const [preparing, setPreparing] = useState(false);
  const [approving, setApproving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState(p.initialNotice ?? '');
  const preserveInitialNoticeRef = useRef(Boolean(p.initialNotice));
  const [confirm, setConfirm] = useState<'APPROVE' | 'UNAPPROVE' | 'VOID' | null>(null);
  const [negativeStockModal, setNegativeStockModal] = useState<{
    readonly allowNegativeStock: boolean;
    readonly warehouseName: string;
    readonly transferId: string;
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
  const [discardOpen, setDiscardOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [labelModal, setLabelModal] = useState<LabelModalRequest | null>(null);
  const [recovery, setRecovery] = useState(true);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanController, setScanController] = useState<import('../../../components/document-scan-controller.ts').DocumentScanController | null>(null);
  const scanPendingRef = useRef(0);
  const [scanPendingCount, setScanPendingCount] = useState(0);
  const [viewProduct, setViewProduct] = useState<ViewedProductTarget | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [rowErrors, setRowErrors] = useState<Record<string, UiSizeMatrixRowError>>({});
  const [footerInfo, setFooterInfo] = useState<{ styles: number; totalQty: string | null; sizeGroupBlocked: boolean }>({ styles: 0, totalQty: '0', sizeGroupBlocked: false });
  const [editingToHallId, setEditingToHallId] = useState<string | null>(null);

  const autoEditVersion = useRef<number | null>(null);
  const autoChecked = useRef<string | null>(null);
  const approveAfterSavePending = useRef(false);
  const pendingApproveVersion = useRef<number | null>(null);
  const defaultRequest = useRef<AbortController | null>(null);

  const role = effectiveOperationalRole(principal) ?? principal.role;
  const rawDetailData = detailState.success?.data;
  const data = rawDetailData && docId && rawDetailData.document.header.id === docId ? rawDetailData : undefined;

  const stopScan = useCallback(() => {
    setScanController(prev => { prev?.dispose(); return null; });
    setScanOpen(false);
    scanPendingRef.current = 0;
    setScanPendingCount(0);
  }, []);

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
    setNegativeStockModal(null);
    setStockSnap(null);
    setDiscardOpen(false);
    setHistoryOpen(false);
    setPrintOpen(false);
    setLabelModal(null);
    setEditing(false);
    setUnsupportedEdit(false);
    setAutoEditLoading(false);
    autoEditVersion.current = null;
    autoChecked.current = null;
    approveAfterSavePending.current = false;
    pendingApproveVersion.current = null;
  }, [p.visible, p.mode, p.documentId, stopScan]);

  const invalidDocId = useMemo(() => {
    if (isCreate || !docId) return false;
    try {
      entityId('transfer', docId);
      return false;
    } catch {
      return true;
    }
  }, [isCreate, docId]);

  const runDetail = useCallback(() => {
    if (!docId || isCreate || invalidDocId) return Promise.resolve();
    return detailQuery.run({ transferId: entityId('transfer', docId) });
  }, [docId, isCreate, invalidDocId, detailQuery]);

  useEffect(() => {
    if (!p.visible || isCreate || !docId || invalidDocId) return;
    void runDetail();
    return () => detailQuery.cancel();
  }, [p.visible, isCreate, docId, invalidDocId, runDetail, detailQuery]);

  useEffect(() => {
    if (!p.visible || !isCreate) return;
    session.proposal.reset(true);
    session.create.reset();
    if (!session.proposal.getSnapshot().draft.businessDate) {
      const today = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      session.proposal.setHeader({ businessDate: `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}` });
    }
  }, [p.visible, isCreate, session.proposal, session.create]);

  useEffect(() => {
    if (detailState.error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(detailState.error.kind)) {
      denied(detailState.error);
    }
  }, [detailState.error, denied]);

  const beginEditExisting = useCallback(async (detail: TransferDetailDto) => {
    setUnsupportedEdit(false);
    if (preserveInitialNoticeRef.current) {
      preserveInitialNoticeRef.current = false;
    } else {
      setNotice('');
    }
    if (
      workspace.getSnapshot().editor?.phase === 'ready'
      && workspace.getSnapshot().editor?.transferId === detail.document.header.id
      && workspace.existingDocument?.getSnapshot().phase === 'ready'
    ) {
      setEditing(true);
      return;
    }
    setPreparing(true);
    setAutoEditLoading(true);
    try {
      if (!(await workspace.openExisting(detail.document.header.id))) {
        if (scope.active) setNotice('单据尚未读取完成，请重试。');
        return;
      }
      if (!scope.active) return;
      const current = workspace.getSnapshot().editor;
      if (current?.detail?.document.header.version !== detail.document.header.version) {
        workspace.discardEditor();
        onListChangedRef.current();
        await runDetail();
        setNotice('单据已更新，请核对最新内容。');
        return;
      }
      if (!current.draft || !current.input) {
        setUnsupportedEdit(true);
        setNotice('这张历史调拨单暂不支持直接修改。');
        return;
      }
      const full = workspace.prepareExistingDocument();
      await (full ? full.initialize() : Promise.resolve());
      if (!scope.active) return;
      const ready = full?.getSnapshot();
      if (ready?.phase !== 'ready' || !ready.proposal) {
        setEditing(false);
        setUnsupportedEdit(ready?.phase === 'unavailable');
        setNotice(ready?.notice ?? '编辑资料读取未完成，已保留原单据，请重试。');
        return;
      }
      setUnsupportedEdit(false);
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
  }, [workspace, scope, runDetail, denied]);

  const hasUnresolvedWrite = workspace.hasUnresolvedWrite;
  useEffect(() => {
    if (!p.visible || isCreate || !data) return;
    const h = data.document.header;
    const editable = p.existingEdit && (session.ordinary || data.stockBasis === 'RUNTIME_LEDGER');
    if (editable && h.status === 'DRAFT' && ownsTransferDraft(data, principal) && !editing && !unsupportedEdit && !hasUnresolvedWrite && autoEditVersion.current !== h.version) {
      autoEditVersion.current = h.version;
      void beginEditExisting(data);
    }
  }, [p.visible, isCreate, data, p.existingEdit, session.ordinary, principal, editing, unsupportedEdit, hasUnresolvedWrite, autoEditRetryEpoch, beginEditExisting]);

  const busy = ['submitting', 'checking', 'replaying', 'uncertain', 'committed'].includes(writeState.write.phase)
    || preparing
    || approving
    || createState.preparing
    || writeState.editor?.phase === 'loading'
    || workspace.existingDocument?.getSnapshot().preparing === true;
  const activeProposal = isCreate ? session.proposal : (editing ? (workspace.existingDocument?.getSnapshot().proposal ?? null) : null);
  const observedProposal = activeProposal ?? session.proposal;
  const activeProposalSnap = useSyncExternalStore(observedProposal.subscribe, observedProposal.getSnapshot, observedProposal.getSnapshot);
  const sizeGroupBlocked = Boolean(activeProposal && footerInfo.sizeGroupBlocked);

  // Live stock lookup for outbound warehouse + SKUs so detail rows show current stock bubbles before approval
  const stockLookupTarget = useMemo(() => {
    if (!p.visible) return null;
    if (activeProposal) {
      const whId = activeProposalSnap.draft.from?.id ?? null;
      if (!whId) return null;
      const skuSet = new Set<string>();
      for (const line of activeProposalSnap.draft.lines) {
        if (line.sku?.id) skuSet.add(line.sku.id);
      }
      for (const row of activeProposalSnap.pendingRows) {
        if (!row.color || !row.fit) continue;
        for (const [sizeId, rawQty] of Object.entries(row.sizeQuantities)) {
          if (!/^[1-9]\d*$/.test(rawQty.trim())) continue;
          const match = row.skus.find(s => s.colorId === row.color!.id && s.fitId === row.fit!.id && s.sizeId === sizeId);
          if (match) skuSet.add(match.id);
        }
      }
      const skuIds = [...skuSet].sort();
      return skuIds.length > 0 ? { warehouseId: whId, skuIds, key: `${whId}:${skuIds.join(',')}` } : null;
    }
    if (data && data.document.header.status === 'DRAFT') {
      const isIncomingHallSalesperson = effectiveOperationalRole(principal) === 'SALESPERSON'
        && principal.hallId !== null
        && data.references.toHallId === principal.hallId;
      if (isIncomingHallSalesperson) return null;
      const whId = data.document.header.fromWarehouseId;
      const skuIds = [...new Set(data.document.lines.map(l => l.skuId))].sort();
      return skuIds.length > 0 ? { warehouseId: whId, skuIds, key: `${whId}:${skuIds.join(',')}` } : null;
    }
    return null;
  }, [p.visible, activeProposal, activeProposalSnap.draft.from?.id, activeProposalSnap.draft.lines, activeProposalSnap.pendingRows, data, principal]);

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

  const stockCellHints = useMemo(() => {
    if (activeProposal) {
      const whId = activeProposalSnap.draft.from?.id ?? null;
      if (!stockSnap || !whId || stockSnap.warehouseId !== whId) return undefined;
      const totalOutBySku = new Map<string, bigint>();
      const cellEntries: { readonly rowKey: string; readonly sizeId: string; readonly sizeName: string; readonly skuId: string }[] = [];
      for (const line of activeProposalSnap.draft.lines) {
        if (!line.sku?.id) continue;
        const raw = line.quantity.trim();
        if (!/^[1-9]\d*$/.test(raw)) continue;
        const qty = BigInt(raw);
        totalOutBySku.set(line.sku.id, (totalOutBySku.get(line.sku.id) ?? 0n) + qty);
        const ident = transferProposalLineIdentity(line);
        cellEntries.push({ rowKey: transferProposalRowKey(ident), sizeId: ident.sizeId, sizeName: ident.sizeName, skuId: line.sku.id });
      }
      for (const row of activeProposalSnap.pendingRows) {
        if (!row.color || !row.fit) continue;
        for (const [sizeId, raw] of Object.entries(row.sizeQuantities)) {
          if (!/^[1-9]\d*$/.test(raw.trim())) continue;
          const match = row.skus.find(s => s.colorId === row.color!.id && s.fitId === row.fit!.id && s.sizeId === sizeId);
          if (!match) continue;
          const qty = BigInt(raw.trim());
          totalOutBySku.set(match.id, (totalOutBySku.get(match.id) ?? 0n) + qty);
          cellEntries.push({ rowKey: row.id, sizeId, sizeName: match.sizeName, skuId: match.id });
        }
      }
      const result: Record<string, Record<string, UiSizeMatrixCellHint>> = {};
      for (const entry of cellEntries) {
        const out = totalOutBySku.get(entry.skuId) ?? 0n;
        const curStr = stockSnap.balances[entry.skuId];
        if (curStr === undefined || out <= 0n) continue;
        const after = BigInt(curStr) - out;
        if (after < 0n) {
          (result[entry.rowKey] ??= {})[entry.sizeId] = {
            text: `当前库存 ${curStr} 件`,
            tone: stockSnap.allowNegativeStock ? 'warning' : 'danger',
            title: `${entry.sizeName} 当前库存 ${curStr} 件，审核后预计 ${after.toString()} 件`,
          };
        }
      }
      return Object.keys(result).length > 0 ? result : undefined;
    }
    if (data && data.document.header.status === 'DRAFT' && stockSnap && stockSnap.warehouseId === data.document.header.fromWarehouseId) {
      const totalOutBySku = new Map<string, bigint>();
      for (const line of data.document.lines) {
        const qty = BigInt(line.quantity);
        if (qty > 0n) totalOutBySku.set(line.skuId, (totalOutBySku.get(line.skuId) ?? 0n) + qty);
      }
      const result: Record<string, Record<string, UiSizeMatrixCellHint>> = {};
      const sections = transferMatrix(data);
      for (const sec of sections) {
        for (const row of sec.rows) {
          for (const member of sec.group.members) {
            const sku = row.skus.get(member.sizeId);
            if (!sku) continue;
            const out = totalOutBySku.get(sku.skuId) ?? 0n;
            const curStr = stockSnap.balances[sku.skuId];
            if (curStr === undefined || out <= 0n) continue;
            const after = BigInt(curStr) - out;
            if (after < 0n) {
              (result[row.key] ??= {})[member.sizeId] = {
                text: `当前库存 ${curStr} 件`,
                tone: stockSnap.allowNegativeStock ? 'warning' : 'danger',
                title: `${member.name} 当前库存 ${curStr} 件，审核后预计 ${after.toString()} 件`,
              };
            }
          }
        }
      }
      return Object.keys(result).length > 0 ? result : undefined;
    }
    return undefined;
  }, [activeProposal, activeProposalSnap.draft.from?.id, activeProposalSnap.draft.lines, activeProposalSnap.pendingRows, data, stockSnap, principal]);

  const finishCreatedToView = useCallback((transferId: string, initialNotice?: string) => {
    stopScan();
    workspace.discardEditor();
    session.proposal.reset(true);
    session.create.reset();
    onListChangedRef.current(true);
    onOpenDocumentRef.current(transferId, initialNotice ? { initialNotice } : undefined);
  }, [stopScan, workspace, session.proposal, session.create]);

  const showingCommit = !isCreate && docId && writeState.write.phase === 'committed' && writeState.write.result?.transferId === docId;
  const attemptedRefresh = useRef<typeof writeState.write | null>(null);
  const [failedRefresh, setFailedRefresh] = useState<typeof writeState.write | null>(null);
  const refreshCommitted = useCallback(async (suppressAutoEdit = false): Promise<boolean> => {
    if (!docId) return false;
    const write = workspace.getSnapshot().write;
    const isActive = () => workspace.matchesIdentity(scope) && detailQuery.getSnapshot().phase !== 'disposed';
    if (!isActive() || write.phase !== 'committed' || write.result?.transferId !== docId || workspace.getSnapshot().editor?.phase === 'loading') {
      return false;
    }
    attemptedRefresh.current = write;
    setFailedRefresh(null);
    const ok = await workspace.readCommittedDetail(scope, docId, session.readViewedDetail);
    if (ok && isActive() && workspace.getSnapshot().write === write) {
      const current = workspace.getSnapshot().editor?.current;
      const shown = detailQuery.getSnapshot().success?.data;
      if (current?.document.header.id === docId && (!shown || current.document.header.version >= shown.document.header.version) && workspace.adoptCurrent() && isActive()) {
        if (suppressAutoEdit) autoEditVersion.current = current.document.header.version;
        detailQuery.acceptAuthoritative({ transferId: entityId('transfer', docId) }, current);
        setEditing(false);
        onListChangedRef.current();
        return true;
      }
    }
    if (isActive() && workspace.getSnapshot().write === write) {
      setFailedRefresh(write);
    }
    return false;
  }, [docId, workspace, scope, session.readViewedDetail, detailQuery]);

  useEffect(() => {
    const write = writeState.write;
    if (!showingCommit || writeState.editor?.phase === 'loading' || attemptedRefresh.current === write) return;
    // Let save / save-and-approve claim the read first, preserving the approval continuation.
    const timer = window.setTimeout(() => {
      if (workspace.getSnapshot().write === write && attemptedRefresh.current !== write) void refreshCommitted();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [showingCommit, writeState.write, writeState.editor?.phase, workspace, refreshCommitted]);

  const submitDisplayedAction = useCallback(async (
    shown: TransferDetailDto,
    action: 'APPROVE' | 'UNAPPROVE' | 'VOID',
    options?: { readonly confirmNegativeStock?: true },
  ): Promise<'committed' | 'changed' | 'failed'> => {
    if ((!session.ordinary && shown.stockBasis !== 'RUNTIME_LEDGER') || !scope.active) return 'failed';
    if (!(await workspace.openExisting(shown.document.header.id))) return 'failed';
    const current = workspace.getSnapshot().editor?.detail?.document.header;
    const expected = shown.document.header;
    if (!current || current.id !== expected.id || current.version !== expected.version || current.status !== expected.status) {
      workspace.discardEditor();
      return 'changed';
    }
    await workspace.submit(action, options);
    return workspace.getSnapshot().write.phase === 'committed' ? 'committed' : 'failed';
  }, [session.ordinary, scope.active, workspace]);

  const tryHandleNegativeStockError = useCallback((
    err: unknown,
    target: { readonly transferId: string; readonly version: number; readonly wasCreate: boolean },
    detailForLabels: TransferDetailDto | null,
  ): boolean => {
    if (!(err instanceof TransferCommandError)) return false;
    if (err.code !== 'INSUFFICIENT_STOCK' && err.code !== 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED') return false;
    const diag = err.negativeStock;
    const allowNegativeStock = diag ? diag.allowNegativeStock : err.code === 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED';
    const infoBySku = new Map<string, { readonly code: string; readonly name: string; readonly spec: string }>();
    const detailRef = detailForLabels ?? workspace.getSnapshot().editor?.detail ?? null;
    const lines = detailRef?.document.lines ?? [];
    for (const line of lines) {
      infoBySku.set(line.skuId, {
        code: line.snapshot.productCode ?? '',
        name: line.snapshot.productName ?? '',
        spec: [line.snapshot.colorName, line.snapshot.fitName, line.snapshot.sizeName].filter(Boolean).join(' · '),
      });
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
    const warehouseName = detailRef?.references.fromWarehouseName ?? activeProposal?.getSnapshot().draft.from?.name ?? '当前调出仓';
    setNegativeStockModal({
      allowNegativeStock,
      warehouseName,
      transferId: target.transferId,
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
  }, [workspace]);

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
      const writeErr = workspace.getSnapshot().write.error;
      const willAutoEdit = !['submitting', 'checking', 'replaying', 'uncertain'].includes(workspace.getSnapshot().write.phase);
      if (tryHandleNegativeStockError(writeErr, { transferId: refreshed.document.header.id, version: refreshed.document.header.version, wasCreate: false }, refreshed)) {
        if (willAutoEdit) {
          autoEditVersion.current = null;
          setAutoEditRetryEpoch(n => n + 1);
        }
        return;
      }
      const failMsg = workspace.getSnapshot().notice ?? '单据已保存，但审核尚未完成，请核对后重试。';
      if (willAutoEdit) {
        preserveInitialNoticeRef.current = true;
        autoEditVersion.current = null;
        setAutoEditRetryEpoch(n => n + 1);
      }
      setNotice(failMsg);
    }
  }, [docId, refreshCommitted, scope.active, detailQuery, submitDisplayedAction, runDetail, workspace, tryHandleNegativeStockError]);

  const approveNewlyCreated = useCallback(async (transferId: string, version: number, confirmNegativeStock = false) => {
    setApproving(true);
    try {
      workspace.discardEditor();
      const opened = await workspace.openExisting(transferId);
      if (!scope.active) return;
      const reopenedDetail = workspace.getSnapshot().editor?.detail ?? null;
      const reopened = reopenedDetail?.document.header;
      let failMsg: string | undefined;
      if (opened && reopened && reopened.version === version && reopened.status === 'DRAFT') {
        await workspace.submit('APPROVE', confirmNegativeStock ? { confirmNegativeStock: true } : undefined);
        if (!scope.active) return;
        const after = workspace.getSnapshot().write;
        if (['submitting', 'checking', 'replaying', 'uncertain'].includes(after.phase)) return;
        if (after.phase === 'rejected' && tryHandleNegativeStockError(after.error, { transferId, version, wasCreate: true }, reopenedDetail)) {
          return;
        }
        if (after.phase !== 'committed') {
          failMsg = workspace.getSnapshot().notice ?? '单据已保存为草稿，但自动审核未通过，请核对后重试。';
        }
      } else {
        failMsg = workspace.getSnapshot().notice ?? '单据已保存为草稿，但自动审核未通过，请核对后重试。';
      }
      if (failMsg) {
        Message.warning(failMsg);
      }
      if (scope.active) finishCreatedToView(transferId, failMsg);
    } finally {
      if (scope.active) setApproving(false);
    }
  }, [workspace, scope.active, finishCreatedToView, tryHandleNegativeStockError]);

  const handleConfirmNegativeStockApprove = async () => {
    const target = negativeStockModal;
    if (!target || !target.allowNegativeStock) return;
    setNegativeStockModal(null);
    if (target.wasCreate) {
      await approveNewlyCreated(target.transferId, target.version, true);
      return;
    }
    setPreparing(true);
    try {
      const currentData = detailQuery.getSnapshot().success?.data;
      if (currentData && currentData.document.header.id === target.transferId && currentData.document.header.version === target.version) {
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
          const failWrite = workspace.getSnapshot().write;
          if (!['submitting', 'checking', 'replaying', 'uncertain'].includes(failWrite.phase)) {
            autoEditVersion.current = null;
            setAutoEditRetryEpoch(n => n + 1);
          }
          if (!tryHandleNegativeStockError(failWrite.error, target, currentData)) {
            setNotice(workspace.getSnapshot().notice ?? '负库存审核未能完成，请重试。');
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
    const after = workspace.getSnapshot().write;
    if (after.phase === 'rejected') {
      approveAfterSavePending.current = false;
      return;
    }
    if (after.phase === 'committed' && after.result) {
      setRecovery(false);
      if (isCreate) {
        if (approveAfterSavePending.current && after.result.status === 'DRAFT') {
          approveAfterSavePending.current = false;
          await approveNewlyCreated(after.result.transferId, after.result.version);
        } else {
          approveAfterSavePending.current = false;
          finishCreatedToView(after.result.transferId);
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
        approveAfterSavePending.current = false; workspace.discardEditor(); setEditing(false); onListChangedRef.current();
        const num = detailQuery.getSnapshot().success?.data?.document.header.number; Message.success(num ? `调拨单 ${num} 已删除` : '调拨单已删除'); onCloseRef.current();
      } else {
        approveAfterSavePending.current = false;
        await refreshCommitted();
      }
    }
  }, [scope, workspace, isCreate, approveNewlyCreated, finishCreatedToView, continueSavedApprove, refreshCommitted, detailQuery]);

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
      void recoverRef.current(workspace.checkReceipt());
    }
  }, [writeState.write.phase, writeState.write.command?.requestKey, workspace]);

  const validateActiveProposal = (): boolean => {
    if (!activeProposal) return true;
    const snap = activeProposal.getSnapshot();
    const fErr: FieldErrors = {};
    const rErr: Record<string, UiSizeMatrixRowError> = {};
    if (!snap.draft.from) fErr.from = '请选择出库仓';
    if (!snap.draft.to) fErr.to = '请选择入库仓';
    if (snap.draft.from && snap.draft.to && snap.draft.from.id === snap.draft.to.id) fErr.to = '入库仓不能与出库仓相同';
    const chosenResponsible = snap.draft.responsible === undefined ? (data?.document.header.responsibleStaffId ?? null) : snap.draft.responsible;
    if (!chosenResponsible) fErr.responsible = '请选择负责人';

    for (const row of snap.pendingRows) {
      if (!row.product.sizeGroupId) {
        setNotice(`商品「${row.product.code} ${row.product.name}」未配置尺码组，请先在上方提示条点击删除后再保存。`);
        return false;
      }
      const err: UiSizeMatrixRowError = {};
      if (!row.color) err.color = '请选择颜色';
      if (!row.fit) err.fit = '请选择版型';
      const hasPositiveQty = Object.values(row.sizeQuantities).some(v => typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v.trim()));
      if (!hasPositiveQty) err.qty = '请填写数量';
      if (Object.keys(err).length > 0) rErr[row.id] = err;
    }

    setFieldErrors(fErr);
    setRowErrors(rErr);
    if (Object.keys(fErr).length > 0 || Object.keys(rErr).length > 0) return false;
    if (snap.draft.lines.length === 0 && snap.pendingRows.length === 0) {
      setNotice('请至少添加一款调拨商品并填写数量。');
      return false;
    }
    return true;
  };

  const handleSaveCreate = async (andApprove: boolean) => {
    const effectiveApprove = andApprove && canApprove;
    if (sizeGroupBlocked) { setNotice('商品尺码组尚未读取完成，请重试加载后再操作。'); return; }
    if (scanPendingRef.current > 0) { setNotice('还有扫码未处理，请等待核对完成后再保存。'); return; }
    if (!validateActiveProposal()) return;
    stopScan();
    setNotice('');
    approveAfterSavePending.current = effectiveApprove;
    if (effectiveApprove) setApproving(true);
    try {
      await session.create.save();
      const current = workspace.getSnapshot().write;
      if (['submitting', 'checking', 'replaying', 'uncertain'].includes(current.phase)) return;
      if (current.phase !== 'committed' || !current.result) { approveAfterSavePending.current = false; return; }
      if (!approveAfterSavePending.current) {
        finishCreatedToView(current.result.transferId);
        return;
      }
      approveAfterSavePending.current = false;
      await approveNewlyCreated(current.result.transferId, current.result.version);
    } catch {
      approveAfterSavePending.current = false;
      if (scope.active) setNotice('保存尚未完成，已填内容已保留。');
    } finally {
      if (scope.active) setApproving(false);
    }
  };

  const handleSaveExisting = async () => {
    if (sizeGroupBlocked) { setNotice('商品尺码组尚未读取完成，请重试加载后再保存。'); return; }
    if (scanPendingRef.current > 0) { setNotice('还有扫码未处理，请等待核对完成后再保存。'); return; }
    if (!validateActiveProposal()) return;
    stopScan();
    setNotice('');
    approveAfterSavePending.current = false;
    pendingApproveVersion.current = null;
    await workspace.submit('SAVE');
    if (workspace.getSnapshot().write.phase === 'committed') await refreshCommitted();
  };

  useEffect(() => {
    setEditingToHallId(null);
  }, [isCreate, docId]);

  const handleStatusConfirm = async () => {
    const action = confirm;
    setConfirm(null);
    if (!action || !data) return;
    if (action === 'APPROVE' && !canApprove) return;
    if (action === 'UNAPPROVE' && !canUnapprove) return;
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
      if (editing && action === 'APPROVE' && workspace.hasDirtyDraft) {
        if (!validateActiveProposal()) return;
        stopScan();
        approveAfterSavePending.current = true;
        await workspace.submit('SAVE');
        const saveWrite = workspace.getSnapshot().write;
        if (!scope.active) return;
        if (['submitting', 'checking', 'replaying', 'uncertain'].includes(saveWrite.phase)) return;
        if (saveWrite.phase !== 'committed' || !saveWrite.result) { approveAfterSavePending.current = false; return; }
        if (approveAfterSavePending.current) {
          approveAfterSavePending.current = false;
          await continueSavedApprove(saveWrite.result.version);
        }
        return;
      }
      const wasEditing = editing;
      if (editing && (action === 'VOID' || action === 'APPROVE')) {
        stopScan();
        workspace.discardEditor();
        setEditing(false);
      }
      const result = await submitDisplayedAction(data, action);
      if (!scope.active) return;
      if (result === 'committed') {
        if (action === 'VOID') { workspace.discardEditor(); setEditing(false); onListChangedRef.current(); Message.success(`调拨单 ${data.document.header.number} 已删除`); onCloseRef.current(); return; }
        await refreshCommitted();
      } else if (result === 'changed') {
        if (wasEditing) {
          autoEditVersion.current = null;
          setAutoEditRetryEpoch(n => n + 1);
        }
        p.onListChanged();
        await runDetail();
        setNotice('单据已更新，请核对最新内容后再操作。');
      } else {
        const failWrite = workspace.getSnapshot().write;
        if ((wasEditing || action === 'APPROVE') && !['submitting', 'checking', 'replaying', 'uncertain'].includes(failWrite.phase)) {
          autoEditVersion.current = null;
          setAutoEditRetryEpoch(n => n + 1);
        }
        if (action === 'APPROVE' && tryHandleNegativeStockError(failWrite.error, { transferId: data.document.header.id, version: data.document.header.version, wasCreate: false }, data)) {
          return;
        }
        setNotice(workspace.getSnapshot().notice ?? '状态操作尚未完成，请检查后重试。');
      }
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) denied(err);
      else if (scope.active) {
        if (editing || action === 'APPROVE') {
          autoEditVersion.current = null;
          setAutoEditRetryEpoch(n => n + 1);
        }
        setNotice('状态操作尚未完成，请检查后重试。');
      }
    } finally {
      if (scope.active) setPreparing(false);
    }
  };

  const handleExportSingleYintai = async () => {
    if (!data || exporting || !scope.active) return;
    const h = data.document.header;
    if (h.status === 'VOID') return;
    exportCtrlRef.current?.abort();
    const ctrl = new AbortController();
    exportCtrlRef.current = ctrl;
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    setExporting(true);
    setNotice('');
    try {
      const readOne = () => session.readViewedDetail({
        parameters: { transferId: entityId('transfer', h.id) },
        signal,
        identity: scope.identity,
        routeInstanceId: scope.routeInstanceId,
        entityId: h.id,
      });
      const verify = (d: TransferDetailDto) => {
        try { assertTransferDetailsUnchanged([{ documentId: h.id, version: h.version, number: h.number }], [d]); }
        catch (stale) { onListChangedRef.current(); void runDetail(); throw stale; }
      };
      const latest = await readOne();
      if (signal.aborted) return;
      verify(latest);
      const workbook = await createTransferYintaiWorkbook([latest], scope, yintaiReader, signal);
      if (signal.aborted) return;
      verify(await readOne());
      if (signal.aborted) return;
      triggerXlsxDownload(workbook.bytes, workbook.filename);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) denied(err);
      else if (scope.active) setNotice(err instanceof Error ? err.message : '银泰模版导出失败，请重试。');
    } finally {
      if (exportCtrlRef.current === ctrl) exportCtrlRef.current = null;
      if (scope.active && !ctrl.signal.aborted) setExporting(false);
    }
  };

  const requestClose = () => {
    if (busy) return;
    if (scanPendingRef.current > 0) {
      setNotice('还有扫码未处理，请等待核对完成后再关闭窗口。');
      return;
    }
    if (isCreate ? !canLeaveV2Transfer(session) : (editing && workspace.hasDirtyDraft)) {
      setDiscardOpen(true);
      return;
    }
    exportCtrlRef.current?.abort();
    stopScan();
    if (!workspace.discardEditor()) return;
    if (isCreate) {
      session.proposal.reset(true);
      session.create.reset();
    }
    onCloseRef.current();
  };

  const confirmDiscard = () => {
    if (busy) return;
    exportCtrlRef.current?.abort();
    stopScan();
    if (isCreate) {
      if (!session.create.getSnapshot().preparing && !workspace.hasUnresolvedWrite && workspace.discardEditor() && session.proposal.reset(true) && session.create.reset()) {
        setDiscardOpen(false);
        setEditing(false);
        onCloseRef.current();
      }
      return;
    }
    if (!workspace.discardEditor()) return;
    setDiscardOpen(false);
    setEditing(false);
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
    if (activeProposal) {
      const ctrl = activeProposal.createScanner();
      setScanController(prev => { prev?.dispose(); return ctrl; });
    }
    setScanOpen(true);
  };

  const toggleViewProduct = (target: ViewedProductTarget) => {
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
  const isHistoryDoc = !isCreate && !!data && !session.ordinary && data.stockBasis !== 'RUNTIME_LEDGER';
  const editable = !isCreate && !!data && p.existingEdit && (session.ordinary || data.stockBasis === 'RUNTIME_LEDGER');
  const canEditDraft = editable && !!data && ownsTransferDraft(data, principal);
  const effectiveToHallId = (isCreate || editing) ? editingToHallId : (data?.references.toHallId ?? null);
  const canApprove = canApproveTransfer(principal, effectiveToHallId);
  const canUnapprove = canUnapproveTransfer(principal);
  const canPrintLabels = role === 'ADMIN' || role === 'WAREHOUSE';
  const autoEditPending = Boolean(
    !isCreate
    && data
    && canEditDraft
    && data.document.header.status === 'DRAFT'
    && !editing
    && !unsupportedEdit
    && !hasUnresolvedWrite
    && (autoEditLoading || autoEditVersion.current !== data.document.header.version),
  );
  const splitActive = Boolean(viewProduct || scanOpen);
  const existingDirty = Boolean(editing && workspace.hasDirtyDraft);
  const canOutput = !isCreate && !busy && !autoEditPending && !!data && detailState.phase === 'success' && scope.active && !existingDirty;

  const docLabelLines: V2LabelLineInput[] = useMemo(() => {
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
    if (!canPrintLabels || !h || !canOutput || docLabelLines.length === 0) return;
    setLabelModal({ kind: 'whole', title: `${h.number} · 整单打印吊牌`, lines: docLabelLines });
  };

  const drawerTitle = (
    <div className="td-head-left">
      <span className="td-doc-no">{isCreate ? '新增调拨单' : (h?.number ?? '调拨单详情')}</span>
      <UiDocumentStatus status={isCreate ? 'DRAFT' : (h?.status ?? 'DRAFT')} />
      {existingDirty ? (
        <span className="td-save-state is-dirty">· 有未保存修改</span>
      ) : !isCreate && h?.status === 'APPROVED' && !splitActive && canUnapprove ? (
        <span className="td-save-state">修改前请先弃审</span>
      ) : !isCreate && isHistoryDoc && !splitActive ? (
        <span className="td-save-state">历史归档单据</span>
      ) : null}
    </div>
  );

  const collapseOutputIntoMore = Boolean(!isCreate && h && splitActive && h.status !== 'VOID');
  const moreMenuItems = [
    ...(collapseOutputIntoMore
      ? [
          { key: 'export', label: '导出银泰模版', disabled: !canOutput || exporting },
          ...(canPrintLabels ? [{ key: 'labels', label: '打印吊牌', disabled: !canOutput || docLabelLines.length === 0 }] : []),
        ]
      : []),
    ...(!isCreate && session.reader.readHistory ? [{ key: 'history', label: '操作历史', dividerBefore: collapseOutputIntoMore }] : []),
    ...(!isCreate && h?.status === 'DRAFT' && canEditDraft ? [{ key: 'void', label: '删除调拨单', danger: true, dividerBefore: true }] : []),
  ];

  const hasRightPrimaryAction = isCreate
    || editing
    || (editable && h?.status === 'DRAFT' && ((canEditDraft && !unsupportedEdit) || canApprove))
    || (editable && h?.status === 'APPROVED' && canUnapprove);
  const outputDisabledTitle = existingDirty ? '请先保存当前修改后再导出或打印' : undefined;

  const drawerExtra = isCreate ? (
    <div className="td-head-actions">
      <UiScanToggleButton
        mode="edit"
        open={scanOpen}
        disabled={busy || !activeProposal?.canScan}
        onClick={toggleScan}
      />
      <span className="td-head-sep" aria-hidden="true" />
      <UiButton
        type={canApprove ? 'secondary' : 'primary'}
        disabled={busy || scanPendingCount > 0 || sizeGroupBlocked}
        onClick={() => void handleSaveCreate(false)}
      >
        {busy && !approving ? '保存中…' : '保存'}
      </UiButton>
      {canApprove ? (
        <UiButton type="primary" disabled={busy || scanPendingCount > 0 || sizeGroupBlocked} onClick={() => void handleSaveCreate(true)}>
          {approving ? '保存并审核中…' : '保存并审核'}
        </UiButton>
      ) : null}
    </div>
  ) : h && !autoEditPending ? (
    <div className="td-head-actions">
      <UiButton disabled={!canOutput} title={outputDisabledTitle} onClick={() => setPrintOpen(true)}>
        打印
      </UiButton>
      {!splitActive && h.status !== 'VOID' ? (
        <>
          <UiButton disabled={!canOutput || exporting} loading={exporting} title={outputDisabledTitle} onClick={() => void handleExportSingleYintai()}>
            导出银泰模版
          </UiButton>
          {canPrintLabels ? (
            <UiButton disabled={!canOutput || docLabelLines.length === 0} title={outputDisabledTitle} onClick={openWholeDocLabels}>
              打印吊牌
            </UiButton>
          ) : null}
        </>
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
            if (key === 'export') void handleExportSingleYintai();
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
            disabled={busy || !activeProposal?.canScan}
            onClick={toggleScan}
          />
          <UiButton
            type={canApprove ? 'secondary' : 'primary'}
            disabled={busy || !existingDirty || scanPendingCount > 0 || sizeGroupBlocked}
            title={!existingDirty ? '暂无未保存修改' : undefined}
            onClick={() => void handleSaveExisting()}
          >
            {busy && !preparing ? '保存中…' : '保存'}
          </UiButton>
          {canApprove ? (
            <UiButton type="primary" disabled={busy || scanPendingCount > 0 || sizeGroupBlocked} onClick={() => setConfirm('APPROVE')}>
              {preparing ? '处理中…' : existingDirty ? '保存并审核' : '审核'}
            </UiButton>
          ) : null}
        </>
      ) : editable && h.status === 'DRAFT' && (canEditDraft || canApprove) ? (
        <>
          {canEditDraft && !unsupportedEdit ? (
            <UiButton disabled={busy} onClick={() => { if (data) void beginEditExisting(data); }}>重试编辑</UiButton>
          ) : null}
          {canApprove ? (
            <UiButton type="primary" disabled={busy} onClick={() => setConfirm('APPROVE')}>审核</UiButton>
          ) : null}
        </>
      ) : editable && h.status === 'APPROVED' && canUnapprove ? (
        <UiButton disabled={busy} onClick={() => setConfirm('UNAPPROVE')}>弃审</UiButton>
      ) : null}
    </div>
  ) : null;

  const readOnlyTotals = useMemo<{ styles: number; totalQty: string | null }>(() => {
    if (!data) return { styles: 0, totalQty: '0' };
    const sections = transferMatrix(data);
    const styles = new Set(sections.flatMap(sec => sec.rows.map(r => r.current.productId))).size;
    const totalQty = sumRawQuantitiesV2(data.document.lines.map(l => l.quantity));
    return { styles, totalQty };
  }, [data]);

  const sidePanelNode: ReactNode = viewProduct ? (
    <ProductArchiveSidePanelV2
      key={viewProduct.productId}
      target={viewProduct}
      productReader={productReader}
      scope={scope}
      denied={denied}
      onClose={() => setViewProduct(null)}
    />
  ) : scanOpen ? (
    activeProposal && scanController ? (
      <TransferScanEditablePaneV2
        controller={scanController}
        session={activeProposal}
        {...(h?.number ? { number: h.number } : {})}
        busy={busy}
        onClose={stopScan}
        onPendingChange={count => { scanPendingRef.current = count; setScanPendingCount(count); }}
      />
    ) : data ? (
      <TransferScanReadOnlyPaneV2 detail={data} onClose={stopScan} />
    ) : null
  ) : undefined;

  const drawerFooter = (
    <div className="td-footer">
      <div className="td-footer-left">
        <strong className="td-footer-total">
          共 {activeProposal ? footerInfo.styles : readOnlyTotals.styles} 款 · 合计 {(activeProposal ? footerInfo.totalQty : readOnlyTotals.totalQty) ?? '—'} 件
        </strong>
        {!activeProposal && data ? <TransferDetailCategoryFooter summary={data.categorySummary} /> : null}
      </div>
      {autoEditPending ? (
        <div className="td-footer-right">
          <span className="td-kbd-hint">正在准备编辑…</span>
        </div>
      ) : null}
    </div>
  );

  const confirmMeta = confirm === 'APPROVE'
    ? {
        title: existingDirty ? '保存并审核调拨单' : '确认审核调拨单',
        body: existingDirty
          ? `将先保存「${h?.number}」的最新修改，随后立即扣减出库仓库存并增加入库仓库存，确认继续吗？`
          : `审核后「${h?.number}」将立即扣减出库仓库存、增加入库仓库存，确认继续吗？`,
        confirmText: existingDirty ? '保存并审核' : '确认审核',
        danger: false,
      }
    : confirm === 'UNAPPROVE'
      ? { title: '确认弃审调拨单', body: `弃审后「${h?.number}」将回滚双方库存变动并回到未审核状态，确认继续吗？`, confirmText: '确认弃审', danger: false }
      : confirm === 'VOID'
        ? { title: '确认删除调拨单', body: `删除后「${h?.number}」将从列表移除且不可恢复，确认继续吗？`, confirmText: '确认删除', danger: true }
        : null;

  return (
    <>
      <UiDrawer
        visible={p.visible}
        title={drawerTitle}
        extra={drawerExtra}
        footer={drawerFooter}
        closeLabel="返回列表"
        sidePanel={sidePanelNode}
        sidePanelWidth={viewProduct ? 380 : 580}
        maskClosable={!activeProposal}
        escToExit={!splitActive}
        bodyClassName="td-drawer-body"
        onClose={requestClose}
      >
        <div className="td-alerts">
          {(() => {
            const prepNotice = isCreate ? createState.notice : (workspace.existingDocument?.getSnapshot().notice ?? null);
            const displayNotice = negativeStockModal || showingCommit ? null : (notice || prepNotice || writeState.notice);
            return displayNotice ? (
              <UiAlertBar tone="info" label="提示" onClose={() => { preserveInitialNoticeRef.current = false; setNotice(''); }}>
                {displayNotice}
              </UiAlertBar>
            ) : null;
          })()}

          {['submitting', 'checking', 'replaying'].includes(writeState.write.phase) ? (
            <UiAlertBar tone="info" label="提交中" actions={<UiButton onClick={() => workspace.cancelWaiting()}>取消等待</UiButton>}>
              正在处理请求，请稍候…
            </UiAlertBar>
          ) : null}

          {writeState.write.phase === 'uncertain' && !recovery ? (
            <UiAlertBar tone="warning" label="待确认" actions={<UiButton type="primary" onClick={() => setRecovery(true)}>查看保存进度</UiButton>}>
              {writeState.notice ?? '刚才网络波动，暂不确定是否已存好。可点右侧按钮查一下结果。'}
            </UiAlertBar>
          ) : null}

          {showingCommit && failedRefresh !== writeState.write ? (
            <UiAlertBar tone="info">已存好，正在加载最新单据…</UiAlertBar>
          ) : showingCommit ? (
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
                  重新加载
                </UiButton>
              }
            >
              单据已保存，最新内容加载失败，请点「重新加载」。
            </UiAlertBar>
          ) : null}

          {isCreate && writeState.write.phase === 'committed' && writeState.write.result ? (
            <UiAlertBar
              tone="success"
              label="已保存"
              actions={<UiButton type="primary" onClick={() => finishCreatedToView(writeState.write.result!.transferId)}>查看已保存单据</UiButton>}
            >
              单据已保存成功。
            </UiAlertBar>
          ) : null}
        </div>

        {activeProposal ? (
          <TransferProposalBodyV2
            proposal={activeProposal}
            session={session}
            principal={principal}
            productReader={productReader}
            denied={denied}
            busy={busy}
            {...(h?.number ? { docNumber: h.number } : {})}
            {...(h?.responsibleStaffId ? { retainedResponsible: { id: h.responsibleStaffId, name: data?.references.responsibleName ?? '—' } } : {})}
            {...(h ? { retainedToWarehouse: { id: h.toWarehouseId, hallId: data?.references.toHallId ?? null } } : {})}
            onToHallResolved={setEditingToHallId}
            responsibleStaff={session.responsibleStaff}
            {...(isCreate ? { onResponsibleIntent: () => { session.proposal.touchResponsibleStaff(); defaultRequest.current?.abort(); } } : {})}
            fieldErrors={fieldErrors}
            rowErrors={rowErrors}
            onClearFieldError={k => setFieldErrors(prev => { const next = { ...prev }; delete next[k]; return next; })}
            onClearRowError={rk => setRowErrors(prev => { const next = { ...prev }; delete next[rk]; return next; })}
            viewProduct={viewProduct}
            onToggleViewProduct={toggleViewProduct}
            canPrintLabels={canPrintLabels}
            onOpenRowLabel={req => { if (canPrintLabels) setLabelModal(req); }}
            onFooterChange={setFooterInfo}
            {...(stockCellHints ? { cellHints: stockCellHints } : {})}
          />
        ) : invalidDocId ? (
          <UiAlertBar tone="danger" label="地址无效" actions={<UiButton type="primary" onClick={() => onCloseRef.current()}>返回列表</UiButton>}>
            调拨单地址无效，请返回列表重新打开。
          </UiAlertBar>
        ) : !data || autoEditPending ? (
          !data && detailState.error ? (
            <UiAlertBar tone="danger" label="读取失败" actions={<UiButton onClick={() => void runDetail()}>重试</UiButton>}>
              调拨单读取失败，请重试。
            </UiAlertBar>
          ) : (
            <TransferDetailSkeletonV2 label={autoEditPending ? '正在准备调拨单…' : '正在读取调拨单…'} />
          )
        ) : (
          <TransferReadBodyV2
            data={data}
            activeRowKey={viewProduct?.rowKey ?? null}
            canPrintLabels={canPrintLabels}
            {...(stockCellHints ? { cellHints: stockCellHints } : {})}
            onViewProduct={toggleViewProduct}
            onOpenRowLabel={req => { if (canPrintLabels) setLabelModal(req); }}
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
            <UiButton onClick={() => void recover(workspace.checkReceipt())}>查一下结果</UiButton>
            <UiButton type="primary" onClick={() => void recover(workspace.replayOriginal())}>重新发送</UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>{writeState.notice ?? '刚才网络波动，暂不确定是否已存好。可先查一下保存结果，确认未保存再重发。'}</p>
      </UiModal>

      <UiModal
        visible={negativeStockModal !== null}
        title={negativeStockModal?.allowNegativeStock ? '审核后将产生负库存，确认继续审核吗？' : '当前库存不足，无法审核'}
        width={600}
        onCancel={() => {
          const target = negativeStockModal;
          setNegativeStockModal(null);
          if (target?.wasCreate) finishCreatedToView(target.transferId);
        }}
        footer={
          negativeStockModal?.allowNegativeStock ? (
            <>
              <UiButton
                onClick={() => {
                  const target = negativeStockModal;
                  setNegativeStockModal(null);
                  if (target?.wasCreate) finishCreatedToView(target.transferId);
                }}
              >
                返回修改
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
                if (target?.wasCreate) finishCreatedToView(target.transferId);
              }}
            >
              我知道了
            </UiButton>
          )
        }
      >
        <p className="td-confirm-lead">
          {negativeStockModal?.allowNegativeStock
            ? <>「<strong>{negativeStockModal.warehouseName}</strong>」共 <strong>{negativeStockModal.items.length}</strong> 款商品审核后将变为负库存，请核对后确认：</>
            : <>「<strong>{negativeStockModal?.warehouseName ?? '当前调出仓'}</strong>」不允许负库存审核，调拨单已存为草稿，请补货或调整数量：</>}
        </p>
        <div className="td-confirm-table-wrap">
          <table className="td-confirm-table">
            <thead>
              <tr>
                <th>商品 / 规格</th>
                <th className="is-num">当前库存</th>
                <th className="is-num">本次调出</th>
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
        title="这张调拨单还没保存"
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
        title={h?.number ? `操作历史 · ${h.number}` : '调拨单操作历史'}
        scope={scope}
        {...(session.reader.readHistory && docId
          ? {
              readPage: (page, pageSize, signal) =>
                session.reader.readHistory!({
                  parameters: { transferId: entityId('transfer', docId), page, pageSize },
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

      <TransferSlipPrintModalV2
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
