import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Message } from '@arco-design/web-react';
import type { CurrentFormProduct, CurrentFormSku } from '../../../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import { compareSizeGroupRank } from '../../../../../../packages/domain/src/size-group-order.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import { copyProductCode } from '../../../components/copy-product-code.ts';
import { purchaseDocumentOutput } from '../../../components/document-output-contracts.ts';
import { createDocumentWorkbook } from '../../../components/workbook-export.ts';
import { currentBusinessDate } from '../../../current-form/business-date.ts';
import type { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import { parsePriceToMinor, purchaseBusinessTypeLabels, type PurchaseBusinessType, type PurchaseDetailDto } from '../../../purchases/contracts.ts';
import { PurchaseCommandError, type PurchaseHttpClient } from '../../../purchases/http-client.ts';
import { transferCount } from '../../../transfers/format.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import { formatExactMoney } from '../../../documents/document-list-totals.tsx';
import { UiActionMenu, UiAlertBar, UiButton, UiDatePicker, UiDocumentHistoryModal, UiDocumentStatus, UiDrawer, UiFilterInput, UiModal, UiProductPhotos, UiProductPicker, UiScanToggleButton, UiSelect, UiSizeMatrix, UiWarehousePicker, type ProductChoice, type UiProductSearchPageResult, type UiSizeMatrixExtraColumn, type UiSizeMatrixRowError, type UiSizeMatrixSection } from '../../ui/index.ts';
import {
  buildSupplierChoice, buildWarehouseOptions, groupRetouchedImages, isSameResponsibleHall, orderedResponsibleStaff,
  pickDefaultPurchaseWarehouse, useProductArchive, usePurchaseResponsibleStaff, usePurchaseSuppliers, usePurchaseWarehouses,
} from './adapters.ts';
import { readCatalogProductDetailFast, useCatalogBootstrapSnapshot } from '../../ui/use-catalog-bootstrap.ts';
import {
  applyPurchaseProductLoadedToRow, buildInitialPurchaseRows, canReplaceRowProduct, computePurchaseSummary,
  convertRowsForBusinessType, countRowsSignCells, DEFAULT_PURCHASE_EMPTY_SIZES, detectProductReplacementMergeConflict,
  formatPurchaseTableMoney, freshPurchaseRowKey, hasNegativePurchaseUnitPriceMismatch, mergeRowIntoTarget, normalizePurchaseCellInput, restorePurchaseRow,
  parsePurchaseQty, parsePurchaseRowUnitPriceToMinor, prepareRowForProductReplacement, replaceRowSpec, resolvePurchaseSectionSizes, resolveRowSkuId,
  validateAndCollectPurchaseLines, type PurchaseFieldErrors, type PurchaseRowState,
} from './model.ts';
import { PurchaseDetailCategoryFooterV2 } from './PurchaseCategoryCellV2.tsx';
import {
  DocumentLabelModalHostV2,
  type DocumentLabelLineInput as PurchaseLabelLineInput,
  type DocumentLabelModalRequest as PurchaseLabelModalRequest,
} from '../labels/DocumentLabelModalHostV2.tsx';
import { PurchaseScanEditablePaneV2, PurchaseScanReadOnlyPaneV2, type PurchaseScanGuardState } from './PurchaseScanPaneV2.tsx';
import { PurchaseSlipPrintModalV2 } from './PurchaseSlipPrintModalV2.tsx';
type CurrentFormReader = ReturnType<typeof createCurrentFormHttpReader>;
interface ViewedProductTarget { readonly rowKey: string; readonly productId: string; readonly code: string; readonly name: string }
export interface PurchaseDrawerLeaveState { readonly dirty: boolean; readonly unresolvedWrite: boolean; readonly scanBlocked: boolean; readonly scanBlockedReason: string }
const CLOSE_ICON = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>;
function isDefiniteNonCommit(err: unknown): boolean {
  if (!(err instanceof HttpQueryError)) return false;
  if (['invalid-request', 'forbidden', 'unauthenticated', 'not-found', 'conflict', 'too-large'].includes(err.kind)) return true;
  return err.status !== null && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
}
function downloadPurchaseWorkbook(detail: PurchaseDetailDto): void {
  const bytes = createDocumentWorkbook(purchaseDocumentOutput(detail));
  const safeNo = detail.document.header.number.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 100);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  try {
    const link = document.createElement('a'); link.href = url; link.download = `进货单-${safeNo}-v${detail.document.header.version}.xlsx`; link.hidden = true;
    document.body.append(link); link.click(); link.remove();
  } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
function PurchaseProductArchiveSidePanelV2(p: { target: ViewedProductTarget; productReader: ProductReadOnlyReader; scope: ReadScope; denied: (error: HttpQueryError) => void; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const archive = useProductArchive({ productId: p.target.productId, productReader: p.productReader, scope: p.scope, denied: p.denied });
  useEffect(() => { setCopied(false); }, [p.target.productId]);
  const showSupplier = canViewProductSupplier(p.scope.identity), showYear = canViewProductYear(p.scope.identity);
  const code = archive.basics?.code || p.target.code, name = archive.basics?.name || p.target.name;
  const priceRaw = archive.basics?.retailPrice, price = priceRaw ? (priceRaw.startsWith('¥') ? priceRaw : `¥${priceRaw}`) : '';
  const attrs: [string, string | null | undefined][] = [
    ['系统货号', archive.basics?.systemCode], ['商品分类', archive.basics?.categoryLabel],
    ...(showYear ? [['年份', archive.basics?.yearLabel] as [string, string | null | undefined]] : []),
    ['季节', archive.basics?.seasonLabel], ['厚薄', archive.basics?.thickness], ['领型 / 裤型', archive.basics?.collarPantsType],
    ...(showSupplier ? [['供应商', archive.basics?.supplierLabel] as [string, string | null | undefined]] : []),
  ];
  const colors = archive.specs?.colors.map(c => c.label) ?? [], fits = archive.specs?.fits.map(f => f.label) ?? [];
  const hasRetouched = archive.groups.some(g => g.photos.length > 0);
  return (
    <aside className="td-scan-pane is-split" aria-label="商品资料侧拉窗" onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); p.onClose(); } }}>
      <div className="td-scan-head"><div className="td-scan-head-title"><strong>商品资料</strong><UiButton type="text" className="td-prod-copy-btn" title="点击复制款号" onClick={() => void copyProductCode(code, () => { setCopied(true); window.setTimeout(() => setCopied(false), 1600); })}>{code}{copied ? ' · 已复制' : ''}</UiButton></div><UiButton type="text" className="nj-close-btn" onClick={p.onClose} aria-label="关闭商品资料">{CLOSE_ICON}</UiButton></div>
      <div className="td-prod-side-body">
        {archive.loading ? (
          <div className="td-skel-side" aria-label="正在读取商品资料" aria-busy="true"><div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}><span className="nj-skel-bar" style={{ width: '58%', height: 22 }} /><span className="nj-skel-bar" style={{ width: 64, height: 20 }} /></div><div className="td-prod-grid-2">{Array.from({ length: 6 }, (_, i) => <div key={i} className="td-prod-kv-box"><span className="nj-skel-bar" style={{ width: 48, height: 12 }} /><span className="nj-skel-bar" style={{ width: '74%', height: 16, marginTop: 6 }} /></div>)}</div></div>
        ) : archive.error ? <div className="nj-muted" style={{ padding: '20px 0' }}>商品资料读取失败。 <UiButton type="text" onClick={archive.retry}>重试</UiButton></div> : (
          <>
            <div className="td-prod-title-bar"><div className="td-prod-title-left"><h4>{name}</h4>{!hasRetouched ? <span className="td-prod-no-img">暂无精修图</span> : null}</div>{price ? <span className="td-prod-price">{price}</span> : null}</div>
            {hasRetouched ? <div className="td-prod-photo-section"><UiProductPhotos groups={archive.groups} styleCode={code} zoomPosition="left" onDownloadAll={items => { void archive.downloadAll(items); }} /></div> : null}
            <dl className="td-prod-grid-2">{attrs.map(([k, v]) => <div key={k} className="td-prod-kv-box"><dt>{k}</dt><dd className={v ? undefined : 'is-empty'}>{v || '—'}</dd></div>)}</dl>
            <div className="td-prod-spec-block">
              <div className="td-prod-spec-group"><span>颜色</span><div className="td-prod-pills">{colors.length ? colors.map(c => <span key={c} className="td-prod-pill">{c}</span>) : <span className="nj-muted">未设置</span>}</div></div>
              <div className="td-prod-spec-group"><span>版型</span><div className="td-prod-pills">{fits.length ? fits.map(f => <span key={f} className="td-prod-pill">{f}</span>) : <span className="nj-muted">未设置</span>}</div></div>
              <div className="td-prod-spec-group"><span>所属尺码组</span><div className="td-prod-pills"><span className="td-prod-pill" title={archive.specs?.sizes.map(s => s.label).join(' / ') ?? ''}>{archive.specs?.sizeGroup?.label ?? '—'}</span></div></div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
function PurchaseDetailSkeletonV2({ label }: { label: string }) {
  return (
    <div className="td-skel-root" role="status" aria-label={label} aria-busy="true">
      <div className="td-doc-meta"><div className="td-meta-grid-12">{(['td-col-2', 'td-col-2', 'td-col-2', 'pu-col-3', 'pu-col-3', 'td-col-12'] as const).map((cls, i) => <div key={i} className={`td-meta-field ${cls}`}><span className="nj-skel-bar" style={{ width: 48, height: 14 }} /><span className="nj-skel-bar" style={{ width: '100%', height: 32 }} /></div>)}</div></div>
      <div className="td-section-bar"><div className="td-section-title"><span className="nj-skel-bar" style={{ width: 72, height: 18 }} /><span className="nj-skel-bar" style={{ width: 56, height: 14 }} /></div><span className="nj-skel-bar" style={{ width: 96, height: 32 }} /></div>
      <div className="td-skel-table">
        <div className="td-skel-thead"><span className="nj-skel-bar" style={{ width: 92, height: 13 }} /><span className="nj-skel-bar" style={{ width: 34, height: 13 }} /><span className="nj-skel-bar" style={{ width: 34, height: 13 }} />{Array.from({ length: 7 }, (_, i) => <span key={i} className="nj-skel-bar" style={{ width: '64%', height: 13, margin: '0 auto' }} />)}<span className="nj-skel-bar" style={{ width: 28, height: 13, margin: '0 auto' }} /><span className="nj-skel-bar" style={{ width: 36, height: 13, margin: '0 auto' }} /></div>
        {Array.from({ length: 6 }, (_, r) => <div key={r} className="td-skel-tr"><span className="nj-skel-bar" style={{ width: `${72 + (r % 3) * 8}%`, height: 15 }} /><span className="nj-skel-bar" style={{ width: 46, height: 15 }} /><span className="nj-skel-bar" style={{ width: 38, height: 15 }} />{Array.from({ length: 7 }, (_, c) => <span key={c} className="nj-skel-bar" style={{ width: (r + c) % 2 === 0 ? 24 : 18, height: 14, margin: '0 auto', opacity: (r + c) % 3 === 0 ? 0.45 : 0.85 }} />)}<span className="nj-skel-bar" style={{ width: 24, height: 15, margin: '0 auto' }} /><div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}><span className="nj-skel-bar" style={{ width: 28, height: 14 }} /><span className="nj-skel-bar" style={{ width: 28, height: 14 }} /></div></div>)}
      </div>
    </div>
  );
}
export function PurchaseDetailDrawerV2(p: {
  visible: boolean; mode: 'create' | 'view'; documentId: string | null; initialBannerError?: string; initialNotice?: string; scope: ReadScope;
  principal: AuthenticationPrincipal; http: HttpQueryOptions; client: PurchaseHttpClient;
  currentForm: CurrentFormReader; productReader: ProductReadOnlyReader; newRequestKey: () => string;
  onClose: () => void; onOpenDocument: (id: string, opts?: { readonly initialError?: string; readonly initialNotice?: string }) => void; onListChanged: (resetFilters?: boolean) => void;
  onLeaveStateChange: (state: PurchaseDrawerLeaveState) => void; denied: (error: HttpQueryError) => void;
}) {
  const isCreate = p.mode === 'create', docId = p.documentId;
  const onLeaveStateChangeRef = useRef(p.onLeaveStateChange); onLeaveStateChangeRef.current = p.onLeaveStateChange;
  const onListChangedRef = useRef(p.onListChanged); onListChangedRef.current = p.onListChanged;
  const onOpenDocumentRef = useRef(p.onOpenDocument); onOpenDocumentRef.current = p.onOpenDocument;
  const [detail, setDetail] = useState<PurchaseDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(!isCreate);
  const [detailError, setDetailError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [businessDate, setBusinessDate] = useState(() => currentBusinessDate());
  const [businessType, setBusinessType] = useState<PurchaseBusinessType>('PURCHASE');
  const businessTypeRef = useRef<PurchaseBusinessType>(businessType); businessTypeRef.current = businessType;
  const [supplier, setSupplier] = useState<{ id: string; name: string } | null>(null);
  const supplierRef = useRef<{ id: string; name: string } | null>(supplier); supplierRef.current = supplier;
  const [warehouse, setWarehouse] = useState<{ id: string; name: string } | null>(null);
  const defaultWarehouseAppliedRef = useRef(false);
  const [responsible, setResponsible] = useState<{ id: string; name: string } | null>(() => (isCreate && p.principal.staffName ? { id: p.principal.staffId, name: p.principal.staffName } : null));
  const [note, setNote] = useState('');
  const [rows, setRows] = useState<readonly PurchaseRowState[]>([]);
  const rowsRef = useRef<readonly PurchaseRowState[]>(rows); rowsRef.current = rows;
  const [savedDoc, setSavedDoc] = useState<{ id: string; version: number } | null>(null);
  const savedDocRef = useRef<{ id: string; version: number } | null>(savedDoc); savedDocRef.current = savedDoc;
  const pinnedNewIdRef = useRef<string>(docId ?? globalThis.crypto.randomUUID());
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(busy); busyRef.current = busy;
  const [savingMode, setSavingMode] = useState<'save' | 'approve' | 'unapprove' | 'void' | null>(null);
  const pendingSaveKeyRef = useRef<string | null>(null);
  const unconfirmedSaveKeyRef = useRef<string | null>(null);
  const editedDuringPendingSaveRef = useRef(false);
  const pendingApproveRef = useRef<{ readonly requestKey: string; readonly targetKey: string } | null>(null);
  const pendingVoidRef = useRef<{ readonly requestKey: string; readonly targetKey: string } | null>(null);
  const pendingUnapproveRef = useRef<{ readonly requestKey: string; readonly targetKey: string } | null>(null);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [recoveryNotice, setRecoveryNotice] = useState('');
  const [committedTerminal, setCommittedTerminal] = useState<{ readonly id: string; readonly status: 'APPROVED' | 'VOID' } | null>(null);
  const [notice, setNotice] = useState(p.initialNotice ?? '');
  const [bannerError, setBannerError] = useState(p.initialBannerError ?? '');
  const preserveInitialBannerRef = useRef(Boolean(p.initialBannerError || p.initialNotice));
  const [businessTypeFlipUndo, setBusinessTypeFlipUndo] = useState<{ readonly previousRows: readonly PurchaseRowState[]; readonly flippedCount: number } | null>(null);
  const [returnToPurchasePrompt, setReturnToPurchasePrompt] = useState<number | null>(null);
  const [fieldErrors, setFieldErrors] = useState<PurchaseFieldErrors>({});
  const [rowErrors, setRowErrors] = useState<Record<string, UiSizeMatrixRowError>>({});
  const [confirmAction, setConfirmAction] = useState<'APPROVE' | 'UNAPPROVE' | 'VOID' | null>(null);
  const [negativeStockModal, setNegativeStockModal] = useState<{
    readonly allowNegativeStock: boolean;
    readonly warehouseName: string;
    readonly purchaseId: string;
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
  const [discardOpen, setDiscardOpen] = useState(false);
  const [deletingRow, setDeletingRow] = useState<{ readonly key: string; readonly label: string } | null>(null);
  const [mergePrompt, setMergePrompt] = useState<
    | { readonly kind: 'color' | 'fit'; readonly rowKey: string; readonly nextId: string; readonly productId: string; readonly productCode: string; readonly productName: string; readonly nextColorName: string; readonly nextFitName: string; readonly movingQuantity: string; readonly skus: readonly CurrentFormSku[] }
    | { readonly kind: 'replace'; readonly rowKey: string; readonly conflictRowKey: string; readonly productId: string; readonly productCode: string; readonly productName: string; readonly nextColorName: string; readonly nextFitName: string; readonly movingQuantity: string; readonly skus: readonly CurrentFormSku[]; readonly previousRow?: PurchaseRowState }
    | null
  >(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [labelModal, setLabelModal] = useState<PurchaseLabelModalRequest | null>(null);
  const [viewProduct, setViewProduct] = useState<ViewedProductTarget | null>(null);
  const viewProductRef = useRef(viewProduct); viewProductRef.current = viewProduct;
  const [scanOpen, setScanOpen] = useState(false);
  const [scanGuard, setScanGuard] = useState<PurchaseScanGuardState>({ blocked: false, reason: '' });
  const scanGuardRef = useRef(scanGuard); scanGuardRef.current = scanGuard;
  const [sizeGroups, setSizeGroups] = useState<ReadonlyMap<string, DictionarySizeGroup>>(() => new Map());
  const [sizeGroupError, setSizeGroupError] = useState(false);
  const [sizeGroupRetry, setSizeGroupRetry] = useState(0);
  const [sizeNames, setSizeNames] = useState<Readonly<Record<string, string>>>({});
  const [committedSkus, setCommittedSkus] = useState<ReadonlyMap<string, { phase: 'loading' | 'ready' | 'error'; skus: readonly CurrentFormSku[] }>>(() => new Map());
  const committedSkusRef = useRef(committedSkus); committedSkusRef.current = committedSkus;
  const [skuRetryTick, setSkuRetryTick] = useState(0);
  const rowLoadSeqRef = useRef<Map<string, number>>(new Map());
  const [entryProductMap, setEntryProductMap] = useState<ReadonlyMap<string, CurrentFormProduct>>(() => new Map());
  const entryProductMapRef = useRef(entryProductMap); entryProductMapRef.current = entryProductMap;
  const [focusReq, setFocusReq] = useState<{ rowKey: string; seq: number } | null>(null);
  const triggerRowFocus = useCallback((rowKey: string) => setFocusReq(prev => ({ rowKey, seq: (prev?.seq ?? 0) + 1 })), []);
  const entryInputRef = useRef<HTMLInputElement>(null);
  const drawerBodyRef = useRef<HTMLDivElement>(null);
  const hasPendingReceipt = () => Boolean(pendingSaveKeyRef.current || unconfirmedSaveKeyRef.current || pendingApproveRef.current || pendingVoidRef.current || pendingUnapproveRef.current);
  const pushLeaveState = useCallback(() => { onLeaveStateChangeRef.current({ dirty: dirtyRef.current, unresolvedWrite: Boolean(busyRef.current || hasPendingReceipt()), scanBlocked: scanGuardRef.current.blocked, scanBlockedReason: scanGuardRef.current.reason }); }, []);
  const markDirty = useCallback(() => { setDirty(true); dirtyRef.current = true; setBusinessTypeFlipUndo(null); if (pendingSaveKeyRef.current !== null) editedDuringPendingSaveRef.current = true; pushLeaveState(); }, [pushLeaveState]);
  const markClean = useCallback(() => { setDirty(false); dirtyRef.current = false; editedDuringPendingSaveRef.current = false; pushLeaveState(); }, [pushLeaveState]);
  useEffect(() => { pushLeaveState(); }, [busy, dirty, scanGuard, pushLeaveState]);
  const isEditable = isCreate || (detail !== null && detail.document.header.status === 'DRAFT');
  useEffect(() => {
    if (!focusReq || !isEditable) return;
    const raf = requestAnimationFrame(() => {
      const rowEl = drawerBodyRef.current?.querySelector<HTMLTableRowElement>(`tr[data-nj-mx-row="${CSS.escape(focusReq.rowKey)}"]`);
      if (!rowEl) return;
      const missingSpecInput = rowEl.querySelector<HTMLElement>('[data-nj-spec-empty="true"] input:not([disabled]), [data-nj-spec-empty="true"] .arco-select[tabindex]');
      if (missingSpecInput) { missingSpecInput.focus(); return; }
      const qtyInput = rowEl.querySelector<HTMLInputElement>('input[data-nj-mx-qty="true"]:not([disabled])');
      if (qtyInput) { qtyInput.focus(); qtyInput.select(); }
    });
    return () => cancelAnimationFrame(raf);
  }, [focusReq, isEditable]);
  const { warehouses, error: warehouseError, retry: retryWarehouses } = usePurchaseWarehouses({ client: p.client, scope: p.scope, hallId: p.principal.hallId, enabled: isEditable, denied: p.denied });
  const { suppliers, error: supplierError, retry: retrySuppliers } = usePurchaseSuppliers({ client: p.client, scope: p.scope, enabled: isEditable, denied: p.denied });
  const { staff: staffList, error: staffError, retry: retryStaff } = usePurchaseResponsibleStaff({ client: p.client, http: p.http, principal: p.principal, scope: p.scope, enabled: isEditable, denied: p.denied });
  useEffect(() => {
    if (!isCreate || defaultWarehouseAppliedRef.current || warehouses.length === 0) return;
    defaultWarehouseAppliedRef.current = true;
    const def = pickDefaultPurchaseWarehouse(warehouses);
    if (def) setWarehouse(prev => prev ?? { id: def.id, name: def.name });
  }, [isCreate, warehouses]);
  useEffect(() => {
    if (isCreate || !docId || !p.scope.active) return;
    const ctrl = new AbortController(), signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setDetailLoading(true); setDetailError(''); setCommittedTerminal(null);
    void p.client.readDetail(docId, signal).then(res => {
      if (signal.aborted) return;
      const h = res.document.header, initRows = buildInitialPurchaseRows(res);
      const nextGroups = new Map<string, DictionarySizeGroup>(), nextNames: Record<string, string> = {};
      for (const g of res.catalog.sizeGroups) {
        nextGroups.set(g.sizeGroupId, { id: g.sizeGroupId, name: g.name, sizes: g.members.map(m => ({ id: m.sizeId, name: m.name, displayOrder: m.displayOrder })) });
        for (const m of g.members) nextNames[m.sizeId] = m.name;
      }
      const skuMap = new Map<string, PurchaseDetailDto['catalog']['skus'][number]>(res.catalog.skus.map(s => [s.skuId, s]));
      for (const ln of res.document.lines) {
        const lbl = ln.snapshot.sizeName ?? '尺码'; nextNames[`sku:${ln.skuId}`] = lbl;
        const cat = skuMap.get(ln.skuId); if (cat && !nextNames[cat.sizeId]) nextNames[cat.sizeId] = lbl;
      }
      setDetail(res); setBusinessDate(h.businessDate); setBusinessType(h.businessType); businessTypeRef.current = h.businessType;
      const sup = { id: h.supplierId, name: res.references.supplierName }; setSupplier(sup); supplierRef.current = sup;
      setWarehouse({ id: h.warehouseId, name: res.references.warehouseName });
      setResponsible(h.responsibleStaffId && res.references.responsibleName ? { id: h.responsibleStaffId, name: res.references.responsibleName } : null);
      setNote(h.note ?? ''); setRows(initRows); rowsRef.current = initRows;
      const docRef = { id: h.id, version: h.version }; setSavedDoc(docRef); savedDocRef.current = docRef; pinnedNewIdRef.current = h.id;
      setSizeGroups(prev => { const m = new Map(prev); for (const [k, v] of nextGroups) m.set(k, v); return m; });
      setSizeNames(prev => ({ ...prev, ...nextNames }));
      setFieldErrors({}); setRowErrors({});
      if (preserveInitialBannerRef.current) preserveInitialBannerRef.current = false; else setBannerError('');
      markClean(); setDetailLoading(false);
    }, err => {
      if (signal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else { setDetailError(err instanceof Error ? err.message : '进货单详情读取失败，请重试。'); setDetailLoading(false); }
    });
    return () => ctrl.abort();
  }, [isCreate, docId, reloadTick, p.client, p.scope, p.denied]);
  useEffect(() => {
    if (!isEditable || !p.scope.active) return;
    const ctrl = new AbortController(), signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setSizeGroupError(false);
    void (async () => {
      try {
        const loaded = new Map<string, DictionarySizeGroup>();
        for (let page = 1; ; page++) {
          const res = await p.currentForm.readSizeGroups({ search: '', page, pageSize: 100 }, signal);
          if (signal.aborted) return;
          for (const g of res.items) loaded.set(g.id, g);
          if (page * 100 >= res.total || res.items.length === 0) break;
        }
        if (!signal.aborted && loaded.size > 0) setSizeGroups(prev => { const m = new Map(prev); for (const [k, v] of loaded) m.set(k, v); return m; });
      } catch (err) {
        if (!signal.aborted) { if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err); else setSizeGroupError(true); }
      }
    })();
    return () => ctrl.abort();
  }, [isEditable, p.currentForm, p.scope, sizeGroupRetry, p.denied]);
  useEffect(() => {
    if (!isEditable || !p.scope.active) return;
    const ctrl = new AbortController(), signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    void p.currentForm.readProducts({ context: { kind: 'TRANSFER' }, search: '', page: 1, pageSize: 20 }, signal, true).then(res => {
      if (signal.aborted) return;
      setEntryProductMap(prev => { const m = new Map(prev); for (const item of res.items) m.set(item.id, item); return m; });
    }).catch(err => { if (!signal.aborted && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err); });
    return () => ctrl.abort();
  }, [isEditable, p.currentForm, p.scope, p.denied]);
  const loadAllProductSkus = useCallback(async (productId: string, signal: AbortSignal): Promise<CurrentFormSku[]> => {
    const typedId = entityId('product', productId);
    const first = await p.currentForm.readProductSkus({ context: { kind: 'TRANSFER' }, productId: typedId, page: 1, pageSize: 20 }, signal);
    const items = [...first.items], total = Number(first.exactTotal);
    for (let pg = 2; items.length < total && pg <= 300; pg++) {
      const next = await p.currentForm.readProductSkus({ context: { kind: 'TRANSFER' }, productId: typedId, page: pg, pageSize: 20 }, signal);
      if (!next.items.length) break;
      items.push(...next.items);
    }
    if (items.length > 0) {
      setSizeNames(prev => {
        let changed = false; const next = { ...prev };
        for (const s of items) if (next[s.sizeId] !== s.sizeName) { next[s.sizeId] = s.sizeName; changed = true; }
        return changed ? next : prev;
      });
    }
    return items;
  }, [p.currentForm]);
  const rowProductIdsKey = useMemo(() => JSON.stringify([...new Set(rows.filter(r => !r.sourceIsSnapshot && !r.ungrouped && r.skuPhase !== 'loading').map(r => r.productId))].sort()), [rows]);
  useEffect(() => {
    if (!isEditable || !p.scope.active) return;
    const missing = (JSON.parse(rowProductIdsKey) as string[]).filter(id => committedSkusRef.current.get(id)?.phase !== 'ready');
    if (!missing.length) return;
    const ctrl = new AbortController(), signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setCommittedSkus(prev => { const m = new Map(prev); for (const id of missing) { const cur = m.get(id); if (cur?.phase !== 'ready') m.set(id, { phase: 'loading', skus: cur?.skus ?? [] }); } return m; });
    void Promise.all(missing.map(async productId => {
      try {
        const skus = await loadAllProductSkus(productId, signal);
        if (!signal.aborted) setCommittedSkus(prev => { const m = new Map(prev); m.set(productId, { phase: 'ready', skus }); return m; });
      } catch (err) {
        if (signal.aborted) return;
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) { p.denied(err); return; }
        setCommittedSkus(prev => { const m = new Map(prev); m.set(productId, { phase: 'error', skus: prev.get(productId)?.skus ?? [] }); return m; });
      }
    }));
    return () => ctrl.abort();
  }, [isEditable, rowProductIdsKey, skuRetryTick, loadAllProductSkus, p.scope, p.denied]);
  const readProductDefaultInfo = useCallback(async (productId: string) => {
    const res = await p.client.readProductDefaults([productId], p.scope.signal), item = res.items[0];
    return { purchasePrice: item?.purchasePrice ?? '', supplier: item?.supplierId && item.supplierName && item.supplierEnabled ? { id: item.supplierId, name: item.supplierName } : null };
  }, [p.client, p.scope.signal]);
  const resolveScanProductDefault = useCallback(async (productId: string): Promise<string> => {
    const info = await readProductDefaultInfo(productId);
    if (info.supplier && !p.scope.signal.aborted && !supplierRef.current) {
      supplierRef.current = info.supplier; setSupplier(prev => prev ?? info.supplier);
      setFieldErrors(prev => { const n = { ...prev }; delete n.supplier; return n; });
    }
    return info.purchasePrice;
  }, [readProductDefaultInfo, p.scope.signal]);
  const loadRowProductDetails = useCallback(async (
    rowKey: string, prod: { readonly id: string; readonly code: string; readonly name: string; readonly sizeGroupId?: string | null },
    options?: { readonly overwritePrice?: boolean; readonly previousRow?: PurchaseRowState },
  ) => {
    const seq = (rowLoadSeqRef.current.get(rowKey) ?? 0) + 1;
    rowLoadSeqRef.current.set(rowKey, seq);
    const isCurrent = () => {
      if (p.scope.signal.aborted || rowLoadSeqRef.current.get(rowKey) !== seq) return false;
      const cur = rowsRef.current.find(r => r.key === rowKey);
      return Boolean(cur && cur.productId === prod.id);
    };
    try {
      const [skus, defaults] = await Promise.all([loadAllProductSkus(prod.id, p.scope.signal), readProductDefaultInfo(prod.id)]);
      if (!isCurrent()) return;
      if (skus.length === 0) {
        rowLoadSeqRef.current.delete(rowKey);
        const prevRow = options?.previousRow;
        if (prevRow) {
          setRows(prev => { const next = prev.map(r => (r.key === rowKey ? prevRow : r)); rowsRef.current = next; return next; });
          if (viewProductRef.current?.rowKey === rowKey) setViewProduct({ rowKey, productId: prevRow.productId, code: prevRow.productCode, name: prevRow.productName });
        } else {
          setRows(prev => { const next = prev.filter(r => r.key !== rowKey); rowsRef.current = next; return next; });
          if (viewProductRef.current?.rowKey === rowKey) setViewProduct(null);
        }
        setBannerError(`「${prod.code} ${prod.name}」暂无可用规格，请先在商品信息中维护规格后再录入。`);
        return;
      }
      setCommittedSkus(prev => { const m = new Map(prev); m.set(prod.id, { phase: 'ready', skus }); return m; });
      const currentRow = rowsRef.current.find(r => r.key === rowKey);
      const hasQty = currentRow ? Object.values(currentRow.cells).some(c => { const q = parsePurchaseQty(c.quantity, businessTypeRef.current); return q !== null && q !== 0n; }) : false;
      const applied = applyPurchaseProductLoadedToRow(rowsRef.current, rowKey, prod, skus, defaults, options);
      rowsRef.current = applied.rows; setRows(applied.rows);
      if (hasQty && defaults.supplier && !supplierRef.current) {
        supplierRef.current = defaults.supplier; setSupplier(prev => prev ?? defaults.supplier);
        setFieldErrors(prev => { const n = { ...prev }; delete n.supplier; return n; });
      }
      if (options?.overwritePrice) {
        const conflict = detectProductReplacementMergeConflict(applied.rows, rowKey, businessTypeRef.current);
        if (conflict) {
          setMergePrompt({
            kind: 'replace',
            rowKey,
            ...conflict,
            skus,
            ...(options.previousRow ? { previousRow: options.previousRow } : {}),
          });
          return;
        }
      }
      triggerRowFocus(rowKey);
    } catch (err) {
      if (!isCurrent()) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else {
        setRows(prev => { const next = prev.map(r => (r.key === rowKey ? { ...r, skuPhase: 'error' as const } : r)); rowsRef.current = next; return next; });
        setBannerError('');
      }
    }
  }, [loadAllProductSkus, readProductDefaultInfo, p.scope.signal, p.denied]);
  const showEntrySupplier = canViewProductSupplier(p.scope.identity), showEntryYear = canViewProductYear(p.scope.identity);
  const searchEntryProductsPage = useCallback(async (term: string, page: number, abortSignal: AbortSignal): Promise<UiProductSearchPageResult> => {
    const signal = AbortSignal.any([p.scope.signal, abortSignal]);
    try {
      const res = await p.currentForm.readProducts({ context: { kind: 'TRANSFER' }, search: term, page, pageSize: 20 }, signal, true);
      if (signal.aborted) return { ids: [], hasMore: false };
      setEntryProductMap(prev => { const m = new Map(prev); for (const item of res.items) m.set(item.id, item); return m; });
      const totalNum = Number(res.exactTotal);
      return { ids: res.items.map(it => it.id), hasMore: BigInt(page) * 20n < res.exactTotal && res.items.length > 0, ...(Number.isSafeInteger(totalNum) ? { total: totalNum } : {}) };
    } catch (err) {
      if (!signal.aborted && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      throw err;
    }
  }, [p.currentForm, p.scope.signal, p.denied]);
  const catalogSnap = useCatalogBootstrapSnapshot(p.scope.identity.accountId);
  useEffect(() => {
    if (!isEditable || !catalogSnap?.hot || !p.scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    const ids = catalogSnap.products.filter(item => catalogSnap.hot?.product(item.id)).map(item => item.id);
    // Keep one connection in use at most. Missing prices stay on the normal lookup path.
    void (async () => {
      for (let i = 0; i < ids.length && !signal.aborted; i += 200) {
        await p.client.readProductDefaults(ids.slice(i, i + 200), signal);
      }
    })().catch(err => {
      if (!signal.aborted && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
    });
    return () => ctrl.abort();
  }, [isEditable, catalogSnap, p.scope, p.client, p.denied]);
  const readEntryProductDetail = useCallback(async (id: string, abortSignal: AbortSignal): Promise<ProductChoice> => {
    const signal = AbortSignal.any([p.scope.signal, abortSignal]);
    if (catalogSnap) {
      const fast = await readCatalogProductDetailFast(catalogSnap, id, p.productReader, p.scope, signal, showEntrySupplier, showEntryYear, groupRetouchedImages);
      if (fast) return fast;
    }
    const req = { parameters: { productId: id }, signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: id };
    let accessErr: HttpQueryError | null = null;
    const safe = async <T,>(task: Promise<T>): Promise<T | null> => { try { return await task; } catch (err) { if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind) && !accessErr) accessErr = err; return null; } };
    const [basics, specs, images] = await Promise.all([safe(p.productReader.readProductBasics(req)), safe(p.productReader.readProductSpecifications(req)), safe(p.productReader.readProductImages(req))]);
    if (accessErr) { p.denied(accessErr); throw accessErr; }
    const cached = entryProductMapRef.current.get(id), code = basics?.code ?? cached?.code ?? id;
    const { flatUrls, groups } = groupRetouchedImages(code, images?.images);
    const attrs: Record<string, string> = {};
    if (showEntryYear) attrs['年份'] = basics?.yearLabel ?? '';
    if (basics?.thickness) attrs['厚薄'] = basics.thickness;
    if (basics?.collarPantsType) attrs['领型 / 裤型'] = basics.collarPantsType;
    return {
      id, styleCode: code, name: basics?.name ?? cached?.name ?? '', systemCode: basics?.systemCode ?? '',
      ...(basics?.categoryLabel ? { category: basics.categoryLabel } : {}),
      ...(basics?.retailPrice ? { retailPrice: basics.retailPrice } : cached?.retailPrice ? { retailPrice: cached.retailPrice } : {}),
      ...(basics?.seasonLabel ? { season: basics.seasonLabel } : {}),
      ...(showEntrySupplier ? { supplier: basics?.supplierLabel ?? '' } : {}),
      ...(specs?.colors?.length ? { colors: specs.colors.map(c => c.label) } : {}),
      ...(specs?.fits?.length ? { fit: specs.fits.map(f => f.label).join(' / ') } : {}),
      ...(flatUrls.length ? { photos: flatUrls } : {}), ...(groups.length ? { photoGroups: groups } : {}),
      ...(Object.keys(attrs).length ? { attributes: attrs } : {}),
    };
  }, [catalogSnap, p.productReader, p.scope, p.denied, showEntrySupplier, showEntryYear]);
  const entryProductChoices = useMemo<ProductChoice[]>(() => {
    const m = new Map<string, ProductChoice>();
    for (const prod of entryProductMap.values()) m.set(prod.id, { id: prod.id, styleCode: prod.code, name: prod.name, systemCode: '', ...(prod.retailPrice ? { retailPrice: prod.retailPrice } : {}) });
    for (const r of rows) if (!r.sourceIsSnapshot && !m.has(r.productId)) m.set(r.productId, { id: r.productId, styleCode: r.productCode, name: r.productName, systemCode: '' });
    return [...m.values()];
  }, [entryProductMap, rows]);
  const clearRowError = useCallback((rowKey: string) => setRowErrors(prev => { if (!prev[rowKey]) return prev; const n = { ...prev }; delete n[rowKey]; return n; }), []);
  const handleAddProduct = (prod: CurrentFormProduct) => {
    setBannerError('');
    const rowKey = freshPurchaseRowKey(), ungrouped = !prod.sizeGroupId;
    const newRow: PurchaseRowState = { key: rowKey, productId: prod.id, productCode: prod.code, productName: prod.name, sizeGroupId: prod.sizeGroupId ?? 'other', colorId: '', colorName: '', fitId: '', fitName: '', unitPrice: '', cells: {}, skuBySize: {}, skus: [], skuPhase: ungrouped ? 'ready' : 'loading', defaultSupplier: null, ungrouped };
    const nextRows = [...rowsRef.current, newRow]; rowsRef.current = nextRows; setRows(nextRows); markDirty();
    if (!ungrouped) void loadRowProductDetails(rowKey, prod);
  };
  const handleReplaceRowProduct = (row: PurchaseRowState, nextProd: CurrentFormProduct) => {
    const check = canReplaceRowProduct(row, nextProd, businessTypeRef.current);
    if (!check.allowed) { setBannerError(check.message); return; }
    setBannerError(''); clearRowError(row.key);
    const updatedRow = prepareRowForProductReplacement(row, nextProd, businessTypeRef.current);
    const nextRows = rowsRef.current.map(r => (r.key === row.key ? updatedRow : r));
    rowsRef.current = nextRows; setRows(nextRows);
    if (viewProductRef.current?.rowKey === row.key) setViewProduct({ rowKey: row.key, productId: nextProd.id, code: nextProd.code, name: nextProd.name });
    markDirty();
    void loadRowProductDetails(row.key, nextProd, { overwritePrice: true, previousRow: row });
  };
  const handleQtyChange = useCallback((rowKey: string, sizeId: string, raw: string) => {
    clearRowError(rowKey);
    const normalized = normalizePurchaseCellInput(raw, businessTypeRef.current), q = parsePurchaseQty(normalized, businessTypeRef.current);
    const target = rowsRef.current.find(r => r.key === rowKey);
    if (q !== null && q !== 0n && target?.defaultSupplier && !supplierRef.current) {
      supplierRef.current = target.defaultSupplier; setSupplier(prev => prev ?? target.defaultSupplier ?? null);
      setFieldErrors(prev => { const n = { ...prev }; delete n.supplier; return n; });
    }
    setRows(prev => {
      const next = prev.map(r => {
        if (r.key !== rowKey) return r;
        const resolvedSku = resolveRowSkuId(r, sizeId, committedSkusRef.current.get(r.productId)?.skus);
        return { ...r, ...(resolvedSku && !r.skuBySize[sizeId] ? { skuBySize: { ...r.skuBySize, [sizeId]: resolvedSku } } : {}), cells: { ...r.cells, [sizeId]: { ...(r.cells[sizeId] ?? {}), ...(resolvedSku ? { skuId: resolvedSku } : {}), quantity: normalized } } };
      });
      rowsRef.current = next; return next;
    });
    markDirty();
  }, [clearRowError, markDirty]);
  const handleScanUpdateCell = useCallback((rowKey: string, sizeId: string, raw: string) => {
    handleQtyChange(rowKey, sizeId, raw);
    if (normalizePurchaseCellInput(raw, businessTypeRef.current) === '') {
      setRows(prev => {
        const next = prev.map(r => (r.key === rowKey && !r.allowEmptyOnSave ? { ...r, allowEmptyOnSave: true } : r));
        rowsRef.current = next;
        return next;
      });
    }
  }, [handleQtyChange]);
  const handlePriceChange = useCallback((rowKey: string, value: string) => {
    clearRowError(rowKey);
    setRows(prev => { const next = prev.map(r => (r.key === rowKey ? { ...r, unitPrice: value, pendingOverwritePrice: false } : r)); rowsRef.current = next; return next; });
    markDirty();
  }, [clearRowError, markDirty]);
  const [undoRow, setUndoRow] = useState<{ row: PurchaseRowState; idx: number } | null>(null);
  useEffect(() => { setUndoRow(null); }, [docId, reloadTick, savingMode, businessType]);
  useEffect(() => {
    if (!undoRow) return;
    const timer = window.setTimeout(() => setUndoRow(null), 5000);
    return () => window.clearTimeout(timer);
  }, [undoRow]);
  const restoredRowRef = useRef<typeof undoRow>(null);
  const restoreDeletedRow = () => {
    if (!undoRow || busyRef.current || restoredRowRef.current === undoRow) return;
    const { row, idx } = undoRow;
    const restored = restorePurchaseRow(rowsRef.current, row, idx, businessTypeRef.current);
    if (!restored.ok) { setBannerError(restored.message); return; }
    restoredRowRef.current = undoRow;
    rowsRef.current = restored.rows;
    setRows(restored.rows);
    setUndoRow(null);
    if (row.skuPhase === 'loading') {
      void loadRowProductDetails(row.key, {
        id: row.productId, code: row.productCode, name: row.productName,
        sizeGroupId: row.sizeGroupId === 'other' ? null : row.sizeGroupId,
      }, { overwritePrice: row.pendingOverwritePrice ?? true });
    }
    markDirty();
  };
  const removeRowDirect = useCallback((rowKey: string) => {
    clearRowError(rowKey);
    const idx = rowsRef.current.findIndex(r => r.key === rowKey);
    if (idx < 0) return;
    setUndoRow({ row: rowsRef.current[idx]!, idx });
    if (rowsRef.current[idx]?.skuPhase === 'loading') {
      rowLoadSeqRef.current.set(rowKey, (rowLoadSeqRef.current.get(rowKey) ?? 0) + 1);
    } else rowLoadSeqRef.current.delete(rowKey);
    rowsRef.current = rowsRef.current.filter(r => r.key !== rowKey);
    setRows(rowsRef.current);
    if (viewProductRef.current?.rowKey === rowKey) setViewProduct(null);
    markDirty();
  }, [clearRowError, markDirty]);
  const handleRequestDeleteRow = (row: PurchaseRowState) => {
    if (!Object.values(row.cells).some(c => c.quantity.trim() !== '' && c.quantity.trim() !== '0')) { removeRowDirect(row.key); return; }
    setDeletingRow({ key: row.key, label: [row.productCode, row.productName, row.colorName || '未选颜色', row.fitName || '未选版型'].join(' / ') });
  };
  const handleSpecChange = (row: PurchaseRowState, kind: 'color' | 'fit', nextId: string) => {
    if (!nextId) return;
    clearRowError(row.key);
    const skus = committedSkus.get(row.productId)?.skus ?? row.skus ?? [];
    if (!skus.length) return;
    const res = replaceRowSpec(rowsRef.current, row.key, kind, nextId, skus, businessTypeRef.current, false);
    if (res.status === 'error') { setBannerError(res.message ?? '规格变更失败'); return; }
    if (res.status === 'needs-merge' && res.nextColorName && res.nextFitName) {
      setMergePrompt({ rowKey: row.key, kind, nextId, productId: row.productId, productCode: row.productCode, productName: row.productName, nextColorName: res.nextColorName, nextFitName: res.nextFitName, movingQuantity: res.movingQuantity ?? '0', skus });
      return;
    }
    if (res.rows) { rowsRef.current = res.rows; setRows(res.rows); markDirty(); triggerRowFocus(res.targetRowKey ?? row.key); }
  };
  const handleCancelMerge = () => {
    if (mergePrompt?.kind === 'replace' && mergePrompt.previousRow) {
      const prevRow = mergePrompt.previousRow;
      setRows(prev => { const next = prev.map(r => (r.key === mergePrompt.rowKey ? prevRow : r)); rowsRef.current = next; return next; });
      if (viewProductRef.current?.rowKey === mergePrompt.rowKey) {
        setViewProduct({ rowKey: mergePrompt.rowKey, productId: prevRow.productId, code: prevRow.productCode, name: prevRow.productName });
      }
    }
    setMergePrompt(null);
  };
  const handleConfirmMerge = () => {
    if (!mergePrompt) return;
    if (mergePrompt.kind === 'replace') {
      const merged = mergeRowIntoTarget(rowsRef.current, mergePrompt.rowKey, mergePrompt.conflictRowKey, businessTypeRef.current, mergePrompt.skus);
      if (!merged.ok) { setBannerError(merged.message); setMergePrompt(null); return; }
      rowsRef.current = merged.rows; setRows(merged.rows);
      if (viewProductRef.current?.rowKey === mergePrompt.rowKey) {
        setViewProduct({ rowKey: mergePrompt.conflictRowKey, productId: mergePrompt.productId, code: mergePrompt.productCode, name: mergePrompt.productName });
      }
      markDirty();
      setMergePrompt(null);
      triggerRowFocus(mergePrompt.conflictRowKey);
      return;
    }
    const res = replaceRowSpec(rowsRef.current, mergePrompt.rowKey, mergePrompt.kind, mergePrompt.nextId, mergePrompt.skus, businessTypeRef.current, true);
    if (res.status === 'error') { setBannerError(res.message ?? '合并失败'); setMergePrompt(null); return; }
    if (res.rows) {
      rowsRef.current = res.rows; setRows(res.rows);
      if (res.targetRowKey && viewProductRef.current?.rowKey === mergePrompt.rowKey) setViewProduct({ rowKey: res.targetRowKey, productId: mergePrompt.productId, code: mergePrompt.productCode, name: mergePrompt.productName });
      markDirty();
    }
    setMergePrompt(null);
  };
  const singleWarehouseOptions = useMemo(() => {
    const merged = warehouse && !warehouses.some(w => w.id === warehouse.id) ? [warehouse, ...warehouses] : warehouses;
    return buildWarehouseOptions(merged, p.principal.hallId);
  }, [warehouses, warehouse, p.principal.hallId]);
  const supplierChoices = useMemo(() => {
    const list = suppliers.map(s => buildSupplierChoice(s));
    return supplier && !suppliers.some(s => s.id === supplier.id) ? [buildSupplierChoice(supplier, '已留存'), ...list] : list;
  }, [suppliers, supplier]);
  const staffChoices = useMemo(() => {
    const mapped = orderedResponsibleStaff(staffList, { currentEmployeeId: p.principal.staffId, currentHallId: p.principal.hallId }).map(st => {
      const hallText = st.hallName?.trim() || (st.hallKnown ? '总部' : '');
      const rec = isSameResponsibleHall(st, { currentEmployeeId: p.principal.staffId, currentHallId: p.principal.hallId });
      return { value: st.id, label: st.name, ...(hallText ? { meta: hallText } : {}), search: `${st.name}${hallText ? ` ${hallText}` : ''}${rec ? ' 本厅 推荐' : ''}`, ...(rec ? { badge: '本厅推荐' } : {}) };
    });
    return responsible && !staffList.some(st => st.id === responsible.id) ? [{ value: responsible.id, label: responsible.name, meta: '已留存', search: responsible.name }, ...mapped] : mapped;
  }, [staffList, responsible, p.principal.staffId, p.principal.hallId]);
  const summary = useMemo(() => computePurchaseSummary(rows, businessType), [rows, businessType]);
  const groupedSections = useMemo(() => {
    const visibleRows = rows.filter(r => !r.ungrouped), groupIds = [...new Set(visibleRows.map(r => r.sizeGroupId))];
    return groupIds.map(gid => {
      const secRows = visibleRows.filter(r => r.sizeGroupId === gid), group = sizeGroups.get(gid);
      return { id: gid, group, sizes: resolvePurchaseSectionSizes(group, secRows, sizeNames), rows: secRows };
    }).sort((a, b) => compareSizeGroupRank(sizeGroups.get(a.id) ?? (a.id === 'other' ? null : a.id), sizeGroups.get(b.id) ?? (b.id === 'other' ? null : b.id)));
  }, [rows, sizeGroups, sizeNames]);
  const sizeGroupBlocked = sizeGroupError || groupedSections.some(sec => sec.id !== 'other' && !sec.group);
  const ungroupedRows = useMemo(() => rows.filter(r => r.ungrouped), [rows]);
  const failedSkuRows = useMemo(() => rows.filter(r => !r.ungrouped && r.skuPhase === 'error'), [rows]);
  const committedSkuError = useMemo(() => rows.some(r => !r.sourceIsSnapshot && !r.ungrouped && committedSkus.get(r.productId)?.phase === 'error'), [rows, committedSkus]);
  const rowByKey = useMemo(() => new Map(rows.map(r => [r.key, r])), [rows]);
  const matrixSections = useMemo<UiSizeMatrixSection[]>(() => groupedSections.map(sec => {
    const sizes = sec.sizes.length ? sec.sizes.map(s => ({ id: s.id, name: s.name })) : DEFAULT_PURCHASE_EMPTY_SIZES;
    return {
      sizeGroupId: sec.id, sizeGroupName: sec.group?.name ?? '尺码组', sizes,
      rows: sec.rows.map(r => {
        const qtyRecord: Record<string, string> = {}, availIds: string[] = [];
        for (const s of sec.sizes) {
          if ((s.retainedOnly || r.sourceIsSnapshot) ? Boolean(r.cells[s.id]?.skuId ?? r.skuBySize[s.id]) : true) availIds.push(s.id);
          const raw = r.cells[s.id]?.quantity ?? ''; qtyRecord[s.id] = raw === '0' || raw === '-0' ? '' : raw;
        }
        return {
          key: r.key, productId: r.productId, productCode: r.productCode, productName: r.productName, color: r.colorName, fit: r.fitName, quantities: qtyRecord,
          ...(r.sourceIsSnapshot ? { hideView: true } : {}),
          ...(r.skuPhase === 'loading' || r.skuPhase === 'error' ? { availableSizeIds: [] } : availIds.length < sec.sizes.length ? { availableSizeIds: availIds } : {}),
          ...(r.skuPhase === 'loading' ? { replacementNotice: '正在读取规格…' } : r.skuPhase === 'error' ? { replacementNotice: '规格读取失败，请在上方重试或删除' } : {}),
        };
      }),
    };
  }), [groupedSections]);
  const extraColumns = useMemo<readonly UiSizeMatrixExtraColumn[]>(() => [
    {
      key: 'unitPrice', title: isEditable ? <>进货单价 <em className="td-req">*</em></> : '进货单价', width: 84, align: 'right', placement: 'after-subtotal', className: 'pu-price-cell',
      render: (row, ctx) => {
        const targetRow = rowByKey.get(row.key), raw = targetRow?.unitPrice ?? '', stat = summary.rowStats.get(row.key);
        if (!ctx.editable) { const minor = parsePriceToMinor(raw); return <span className="pu-amount-text" style={{ paddingRight: 6 }}>{minor !== null ? formatPurchaseTableMoney(minor.toString()) : (raw || '—')}</span>; }
        const negMismatch = targetRow ? hasNegativePurchaseUnitPriceMismatch(targetRow, businessType) : false;
        const priceNeg = raw.trim().startsWith('-') && !negMismatch;
        return (
          <input
            type="text" inputMode="decimal" data-pu-price-row={row.key} aria-label={`${row.productCode} ${row.color} 进货单价`} placeholder="单价"
            title={negMismatch ? '退货请先将数量改为负数' : undefined}
            className={`pu-price-input${ctx.error || negMismatch || (stat && !stat.priceValid) ? ' is-invalid' : priceNeg ? ' pu-neg' : ''}`} disabled={ctx.disabled} value={raw}
            onChange={e => handlePriceChange(row.key, e.target.value)}
            onKeyDown={e => { if (!e.nativeEvent.isComposing && e.keyCode !== 229 && e.key === 'Enter') { e.preventDefault(); entryInputRef.current?.focus(); entryInputRef.current?.select(); } }}
          />
        );
      },
    },
    {
      key: 'lineAmount', title: '金额', width: 92, align: 'right', placement: 'after-subtotal',
      render: row => {
        const stat = summary.rowStats.get(row.key);
        if (!stat || (!stat.hasAnyQty && stat.amount === 0n)) return '';
        if (!stat.priceValid || !stat.qtyValid || stat.overflow) return <span className="pu-amount-text pu-neg">—</span>;
        return <span className={`pu-amount-text${stat.amount < 0n ? ' pu-neg' : ''}`}>{formatPurchaseTableMoney(stat.amount.toString())}</span>;
      },
    },
  ], [isEditable, rowByKey, summary.rowStats, handlePriceChange, businessType]);
  const buildRowLabelLines = useCallback((row: PurchaseRowState): { lines: PurchaseLabelLineInput[]; missingSku: boolean } => {
    const out: PurchaseLabelLineInput[] = [], pool = committedSkus.get(row.productId)?.skus, groupSizes = sizeGroups.get(row.sizeGroupId)?.sizes;
    let missingSku = false;
    for (const [sizeId, cell] of Object.entries(row.cells)) {
      const q = parsePurchaseQty(cell.quantity, businessType); if (q === null || q === 0n) continue;
      const skuId = resolveRowSkuId(row, sizeId, pool);
      if (!skuId) { missingSku = true; continue; }
      out.push({ skuId, productCode: row.productCode, productName: row.productName, colorName: row.colorName, fitName: row.fitName, sizeName: sizeNames[sizeId] ?? groupSizes?.find(s => s.id === sizeId)?.name ?? sizeId, quantity: q.toString() });
    }
    return { lines: out, missingSku };
  }, [committedSkus, sizeGroups, sizeNames, businessType]);
  const docLabelLines = useMemo<PurchaseLabelLineInput[]>(() => (!detail || detail.document.header.status === 'VOID' ? [] : detail.document.lines.map(ln => ({
    skuId: ln.skuId, productCode: ln.snapshot.productCode ?? '', productName: ln.snapshot.productName ?? '', colorName: ln.snapshot.colorName ?? '', fitName: ln.snapshot.fitName ?? '', sizeName: ln.snapshot.sizeName ?? '', quantity: ln.quantity,
  }))), [detail]);
  const handleTerminalRecovered = useCallback((id: string, status: 'APPROVED' | 'VOID', confirmedSelfVoid = false) => {
    pendingApproveRef.current = null; pendingVoidRef.current = null; pendingSaveKeyRef.current = null; unconfirmedSaveKeyRef.current = null;
    setRecoveryOpen(false); setConfirmAction(null); onListChangedRef.current(isCreate);
    if (!dirtyRef.current || (status === 'VOID' && confirmedSelfVoid)) {
      markClean();
      if (status === 'VOID') { Message.success('进货单已删除'); p.onClose(); return; }
      setNotice(businessTypeRef.current === 'RETURN' ? '采购退货单已审核，库存已扣减。' : '进货单已审核入库，库存已更新。');
      if (isCreate) onOpenDocumentRef.current(id); else setReloadTick(t => t + 1);
      return;
    }
    setCommittedTerminal({ id, status });
    setBannerError(status === 'APPROVED' ? '原进货单此前已完成审核，刚才修改的内容未被保存；请先查看已审核单据并弃审后再修改。' : '原进货单此前已删除，刚才修改的内容未被保存。');
  }, [isCreate, markClean]);
  const collectDraftLines = () => {
    const loadedSkusByProduct = new Map<string, readonly CurrentFormSku[]>();
    for (const [pid, entry] of committedSkusRef.current) if (entry.phase === 'ready') loadedSkusByProduct.set(pid, entry.skus);
    const check = validateAndCollectPurchaseLines({ businessDate, businessType, supplier: supplierRef.current, warehouse, responsible, requireResponsible: true, rows: rowsRef.current, sizeGroupBlocked, loadedSkusByProduct });
    setFieldErrors(check.fieldErrors); setRowErrors(check.rowErrors);
    if (!check.ok || !check.lines) { setBannerError(check.bannerError ?? ''); return null; }
    return check.lines;
  };
  const tryHandleNegativeStockError = useCallback((
    err: unknown,
    target: { readonly id: string; readonly version: number },
  ): boolean => {
    if (!(err instanceof PurchaseCommandError)) return false;
    if (err.code !== 'INSUFFICIENT_STOCK' && err.code !== 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED') return false;
    const diag = err.negativeStock;
    const allowNegativeStock = diag ? diag.allowNegativeStock : err.code === 'NEGATIVE_STOCK_CONFIRMATION_REQUIRED';
    const infoBySku = new Map<string, { readonly code: string; readonly name: string; readonly spec: string }>();
    for (const line of detail?.document.lines ?? []) {
      infoBySku.set(line.skuId, {
        code: line.snapshot.productCode ?? '',
        name: line.snapshot.productName ?? '',
        spec: [line.snapshot.colorName, line.snapshot.fitName, line.snapshot.sizeName].filter(Boolean).join(' · '),
      });
    }
    for (const r of rowsRef.current) {
      const pool = committedSkusRef.current.get(r.productId)?.skus;
      const groupSizes = sizeGroups.get(r.sizeGroupId)?.sizes;
      for (const sizeId of Object.keys(r.cells)) {
        const skuId = resolveRowSkuId(r, sizeId, pool);
        if (skuId && !infoBySku.has(skuId)) {
          const szLabel = sizeNames[sizeId] ?? groupSizes?.find(s => s.id === sizeId)?.name ?? '';
          infoBySku.set(skuId, {
            code: r.productCode,
            name: r.productName,
            spec: [r.colorName, r.fitName, szLabel].filter(Boolean).join(' · '),
          });
        }
      }
    }
    const shortages = diag?.shortages ?? [];
    setNegativeStockModal({
      allowNegativeStock,
      warehouseName: warehouse?.name ?? detail?.references.warehouseName ?? '当前仓库',
      purchaseId: target.id,
      version: target.version,
      wasCreate: isCreate,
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
  }, [detail, isCreate, sizeGroups, sizeNames, warehouse]);
  const dismissNegativeStockModal = useCallback(() => {
    const cur = negativeStockModal;
    setNegativeStockModal(null);
    if (cur?.wasCreate) { markClean(); onOpenDocumentRef.current(cur.purchaseId); }
  }, [markClean, negativeStockModal]);
  const confirmNegativeStockApprove = async () => {
    const cur = negativeStockModal;
    if (!cur || busyRef.current) return;
    setNegativeStockModal(null);
    setBannerError(''); setNotice(''); setBusy(true); busyRef.current = true; setSavingMode('approve'); pushLeaveState();
    const approveKey = p.newRequestKey();
    pendingApproveRef.current = { requestKey: approveKey, targetKey: `${cur.purchaseId}:${cur.version}:neg` };
    try {
      await p.client.transition('APPROVE', approveKey, cur.purchaseId, cur.version, p.scope.signal, { confirmNegativeStock: true });
      pendingApproveRef.current = null;
      setRecoveryOpen(false); setScanOpen(false); markClean(); onListChangedRef.current(cur.wasCreate);
      setNotice(businessTypeRef.current === 'RETURN' ? '采购退货单已审核，库存已扣减。' : '进货单已审核入库，库存已更新。');
      if (cur.wasCreate) onOpenDocumentRef.current(cur.purchaseId); else setReloadTick(t => t + 1);
    } catch (approveErr) {
      if (isDefiniteNonCommit(approveErr)) pendingApproveRef.current = null;
      if (approveErr instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(approveErr.kind)) { p.denied(approveErr); return; }
      if (tryHandleNegativeStockError(approveErr, { id: cur.purchaseId, version: cur.version })) return;
      const errMsg = `草稿已保存，但审核失败：${approveErr instanceof Error ? approveErr.message : '审核未完成'}。可核对后再次点击「审核」重试，不会重复建单。`;
      if (isDefiniteNonCommit(approveErr)) {
        if (cur.wasCreate) { markClean(); onOpenDocumentRef.current(cur.purchaseId, { initialError: errMsg }); return; }
        setBannerError(errMsg);
        return;
      }
      setBannerError(errMsg);
      setRecoveryNotice('刚才网络波动，暂不确定审核是否已生效。可先查一下结果，确认未生效再重试。'); setRecoveryOpen(true);
    } finally {
      setBusy(false); busyRef.current = false; setSavingMode(null); pushLeaveState();
    }
  };
  const submitSave = async (andApprove: boolean) => {
    if (busyRef.current || committedTerminal !== null) return;
    if (scanGuardRef.current.blocked) { setBannerError(scanGuardRef.current.reason || '扫码区尚有未处理完成的条码，请先处理后再提交。'); return; }
    const validatedLines = collectDraftLines();
    if (!validatedLines) return;
    setBannerError(''); setNotice(''); setBusy(true); busyRef.current = true; setSavingMode(andApprove ? 'approve' : 'save'); pushLeaveState();
    try {
      if (pendingApproveRef.current) {
        const rec = await p.client.readReceipt(pendingApproveRef.current.requestKey, p.scope.signal);
        if (rec) { handleTerminalRecovered(rec.purchaseId, 'APPROVED'); return; }
        if (dirtyRef.current || !andApprove) pendingApproveRef.current = null;
      }
      if (pendingVoidRef.current) {
        const rec = await p.client.readReceipt(pendingVoidRef.current.requestKey, p.scope.signal);
        if (rec) { handleTerminalRecovered(rec.purchaseId, 'VOID'); return; }
        pendingVoidRef.current = null;
      }
      let target = savedDocRef.current, reuseSaveKey: string | null = null, recoveredUneditedSave = false;
      if (pendingSaveKeyRef.current) {
        const prevKey = pendingSaveKeyRef.current, recovered = await p.client.readReceipt(prevKey, p.scope.signal);
        if (recovered) {
          pendingSaveKeyRef.current = null; unconfirmedSaveKeyRef.current = null; pendingApproveRef.current = null;
          target = { id: recovered.purchaseId, version: recovered.version }; savedDocRef.current = target; setSavedDoc(target);
          if (!editedDuringPendingSaveRef.current) { markClean(); recoveredUneditedSave = true; } else editedDuringPendingSaveRef.current = false;
        } else if (!editedDuringPendingSaveRef.current) reuseSaveKey = prevKey;
        else { unconfirmedSaveKeyRef.current = prevKey; pendingSaveKeyRef.current = null; editedDuringPendingSaveRef.current = false; }
      } else if (unconfirmedSaveKeyRef.current) {
        const recovered = await p.client.readReceipt(unconfirmedSaveKeyRef.current, p.scope.signal);
        if (recovered) { unconfirmedSaveKeyRef.current = null; pendingApproveRef.current = null; target = { id: recovered.purchaseId, version: recovered.version }; savedDocRef.current = target; setSavedDoc(target); }
      }
      if ((!andApprove && !recoveredUneditedSave) || !target || dirtyRef.current) {
        const runSave = async (purchaseId: string, expectedVersion: number | null, requestKey: string) => {
          pendingSaveKeyRef.current = requestKey; editedDuringPendingSaveRef.current = false;
          try {
            const res = await p.client.save(requestKey, { purchaseId, expectedVersion, businessDate, businessType, supplierId: supplierRef.current!.id, warehouseId: warehouse!.id, responsibleStaffId: responsible?.id ?? null, note: note.trim() || null, lines: validatedLines }, p.scope.signal);
            pendingSaveKeyRef.current = null; unconfirmedSaveKeyRef.current = null; pendingApproveRef.current = null;
            target = { id: res.purchaseId, version: res.version }; savedDocRef.current = target; setSavedDoc(target); markClean();
            return target;
          } catch (err) { if (isDefiniteNonCommit(err)) { pendingSaveKeyRef.current = null; editedDuringPendingSaveRef.current = false; } throw err; }
        };
        const saveKey = reuseSaveKey ?? p.newRequestKey();
        try { target = await runSave(target?.id ?? pinnedNewIdRef.current, target?.version ?? null, saveKey); }
        catch (saveErr) {
          if (saveErr instanceof HttpQueryError && saveErr.kind === 'conflict') {
            let existing: PurchaseDetailDto | null = null;
            try { existing = await p.client.readDetail(target?.id ?? pinnedNewIdRef.current, p.scope.signal); } catch { existing = null; }
            if (existing?.document.header.status === 'APPROVED' || existing?.document.header.status === 'VOID') { handleTerminalRecovered(existing.document.header.id, existing.document.header.status); return; }
            if (unconfirmedSaveKeyRef.current) {
              const late = await p.client.readReceipt(unconfirmedSaveKeyRef.current, p.scope.signal); unconfirmedSaveKeyRef.current = null;
              if (late) { const adopted = { id: late.purchaseId, version: late.version }; savedDocRef.current = adopted; setSavedDoc(adopted); pendingSaveKeyRef.current = null; target = await runSave(adopted.id, adopted.version, p.newRequestKey()); }
              else { pendingSaveKeyRef.current = null; throw saveErr; }
            } else { pendingSaveKeyRef.current = null; throw saveErr; }
          } else throw saveErr;
        }
      }
      if (!target) throw new Error('进货单保存状态异常，请重试。');
      if (andApprove) {
        const targetKey = `${target.id}:${target.version}`;
        let approveKey: string;
        if (pendingApproveRef.current?.targetKey === targetKey) {
          const prevKey = pendingApproveRef.current.requestKey, rec = await p.client.readReceipt(prevKey, p.scope.signal);
          if (rec) {
            pendingApproveRef.current = null; markClean(); onListChangedRef.current(isCreate);
            setNotice(businessType === 'RETURN' ? '采购退货单已审核，库存已扣减。' : '进货单已审核入库，库存已更新。');
            if (isCreate) onOpenDocumentRef.current(target.id); else setReloadTick(t => t + 1);
            return;
          }
          approveKey = prevKey;
        } else approveKey = p.newRequestKey();
        pendingApproveRef.current = { requestKey: approveKey, targetKey };
        try {
          await p.client.transition('APPROVE', approveKey, target.id, target.version, p.scope.signal);
          pendingApproveRef.current = null;
        } catch (approveErr) {
          if (isDefiniteNonCommit(approveErr)) pendingApproveRef.current = null;
          if (approveErr instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(approveErr.kind)) { p.denied(approveErr); return; }
          onListChangedRef.current(isCreate);
          if (tryHandleNegativeStockError(approveErr, target)) return;
          const errMsg = `草稿已保存，但审核失败：${approveErr instanceof Error ? approveErr.message : '审核未完成'}。可核对后再次点击「审核」重试，不会重复建单。`;
          if (isDefiniteNonCommit(approveErr)) {
            if (isCreate) { markClean(); onOpenDocumentRef.current(target.id, { initialError: errMsg }); return; }
            setBannerError(errMsg);
            return;
          }
          setBannerError(errMsg);
          setRecoveryNotice('刚才网络波动，暂不确定审核是否已生效。可先查一下结果，确认未生效再重试。'); setRecoveryOpen(true);
          return;
        }
      }
      pendingSaveKeyRef.current = null; unconfirmedSaveKeyRef.current = null; pendingApproveRef.current = null; pendingVoidRef.current = null;
      setRecoveryOpen(false); setScanOpen(false); markClean(); onListChangedRef.current(isCreate);
      setNotice(andApprove ? (businessType === 'RETURN' ? '采购退货单已审核，库存已扣减。' : '进货单已审核入库，库存已更新。') : '进货单草稿已保存。');
      if (isCreate) onOpenDocumentRef.current(target.id); else setReloadTick(t => t + 1);
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else {
        setBannerError(err instanceof Error ? err.message : '提交失败，请检查后重试。');
        if (!isDefiniteNonCommit(err) && (pendingSaveKeyRef.current || unconfirmedSaveKeyRef.current)) { setRecoveryNotice('刚才网络波动，暂不确定是否已存好。可先查一下结果，确认未保存再重发。'); setRecoveryOpen(true); }
      }
    } finally { setBusy(false); busyRef.current = false; setSavingMode(null); pushLeaveState(); }
  };
  const doVoid = async () => {
    let target = savedDocRef.current;
    if (!target || busyRef.current || committedTerminal !== null) return;
    if (scanGuardRef.current.blocked) { setBannerError(scanGuardRef.current.reason || '扫码区尚有未处理完成的条码，请先处理后再删除。'); return; }
    setBusy(true); busyRef.current = true; setSavingMode('void'); setBannerError(''); setNotice(''); pushLeaveState();
    try {
      if (pendingApproveRef.current) { const rec = await p.client.readReceipt(pendingApproveRef.current.requestKey, p.scope.signal); if (rec) { handleTerminalRecovered(rec.purchaseId, 'APPROVED'); return; } pendingApproveRef.current = null; }
      if (pendingSaveKeyRef.current) {
        const k = pendingSaveKeyRef.current, rec = await p.client.readReceipt(k, p.scope.signal);
        if (rec) { pendingSaveKeyRef.current = null; unconfirmedSaveKeyRef.current = null; target = { id: rec.purchaseId, version: rec.version }; savedDocRef.current = target; setSavedDoc(target); }
        else { unconfirmedSaveKeyRef.current = k; pendingSaveKeyRef.current = null; }
      } else if (unconfirmedSaveKeyRef.current) {
        const rec = await p.client.readReceipt(unconfirmedSaveKeyRef.current, p.scope.signal);
        if (rec) { unconfirmedSaveKeyRef.current = null; target = { id: rec.purchaseId, version: rec.version }; savedDocRef.current = target; setSavedDoc(target); }
      }
      const targetKey = `${target.id}:${target.version}`;
      let voidKey: string;
      if (pendingVoidRef.current?.targetKey === targetKey) {
        const prevKey = pendingVoidRef.current.requestKey, rec = await p.client.readReceipt(prevKey, p.scope.signal);
        if (rec) { handleTerminalRecovered(rec.purchaseId, 'VOID', true); return; }
        voidKey = prevKey;
      } else voidKey = p.newRequestKey();
      pendingVoidRef.current = { requestKey: voidKey, targetKey };
      await p.client.transition('VOID', voidKey, target.id, target.version, p.scope.signal);
      pendingVoidRef.current = null; pendingSaveKeyRef.current = null; unconfirmedSaveKeyRef.current = null; pendingApproveRef.current = null;
      setConfirmAction(null); setRecoveryOpen(false); setScanOpen(false); markClean(); onListChangedRef.current(false);
      Message.success(h?.number ? `进货单 ${h.number} 已删除` : '进货单已删除'); p.onClose();
    } catch (err) {
      if (err instanceof HttpQueryError && err.kind === 'conflict') {
        let existing: PurchaseDetailDto | null = null;
        try { existing = await p.client.readDetail(target.id, p.scope.signal); } catch { existing = null; }
        if (existing?.document.header.status === 'APPROVED') { handleTerminalRecovered(existing.document.header.id, 'APPROVED'); return; }
        if (existing?.document.header.status === 'VOID') {
          let selfVoid = false;
          if (pendingVoidRef.current) {
            try { selfVoid = Boolean(await p.client.readReceipt(pendingVoidRef.current.requestKey, p.scope.signal)); } catch { selfVoid = false; }
          }
          handleTerminalRecovered(existing.document.header.id, 'VOID', selfVoid);
          return;
        }
        pendingVoidRef.current = null; pendingSaveKeyRef.current = null; unconfirmedSaveKeyRef.current = null; pendingApproveRef.current = null;
        preserveInitialBannerRef.current = true;
        setConfirmAction(null); setBannerError('该进货单草稿已在其他窗口更新，已刷新为最新内容，请核对后再操作。'); setReloadTick(t => t + 1);
      } else {
        if (isDefiniteNonCommit(err)) pendingVoidRef.current = null;
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
        else {
          setBannerError(err instanceof Error ? err.message : '删除失败，请重试。');
          if (!isDefiniteNonCommit(err) && pendingVoidRef.current) { setRecoveryNotice('刚才网络波动，暂不确定删除是否已生效。可先查一下结果，确认未生效再重试删除。'); setRecoveryOpen(true); }
        }
      }
    } finally { setBusy(false); busyRef.current = false; setSavingMode(null); pushLeaveState(); }
  };
  const doUnapprove = async () => {
    const h = detail?.document.header;
    if (!h || busyRef.current) return;
    setBusy(true); busyRef.current = true; setSavingMode('unapprove'); setBannerError(''); setNotice(''); pushLeaveState();
    const targetKey = `${h.id}:${h.version}`;
    const unapproveKey = pendingUnapproveRef.current?.targetKey === targetKey ? pendingUnapproveRef.current.requestKey : p.newRequestKey();
    pendingUnapproveRef.current = { requestKey: unapproveKey, targetKey };
    try {
      await p.client.transition('UNAPPROVE', unapproveKey, h.id, h.version, p.scope.signal);
      pendingUnapproveRef.current = null; setConfirmAction(null); setRecoveryOpen(false); setScanOpen(false);
      onListChangedRef.current(false); setNotice('进货单已弃审，库存已回滚，现可直接修改。'); setReloadTick(t => t + 1);
    } catch (err) {
      if (isDefiniteNonCommit(err)) pendingUnapproveRef.current = null;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else {
        setBannerError(err instanceof Error ? err.message : '弃审失败，请刷新后重试。');
        if (!isDefiniteNonCommit(err) && pendingUnapproveRef.current) { setRecoveryNotice('刚才网络波动，暂不确定弃审是否已生效。可先查一下结果，确认未生效再重试弃审。'); setRecoveryOpen(true); }
      }
    } finally { setBusy(false); busyRef.current = false; setSavingMode(null); pushLeaveState(); }
  };
  const checkPendingReceipts = async () => {
    if (busyRef.current) return;
    setBusy(true); busyRef.current = true; setBannerError('');
    try {
      const checks: Array<{ kind: 'UNAPPROVE' | 'APPROVE' | 'VOID' | 'SAVE'; key: string }> = [];
      if (pendingUnapproveRef.current) checks.push({ kind: 'UNAPPROVE', key: pendingUnapproveRef.current.requestKey });
      if (pendingApproveRef.current) checks.push({ kind: 'APPROVE', key: pendingApproveRef.current.requestKey });
      if (pendingVoidRef.current) checks.push({ kind: 'VOID', key: pendingVoidRef.current.requestKey });
      if (pendingSaveKeyRef.current) checks.push({ kind: 'SAVE', key: pendingSaveKeyRef.current });
      if (unconfirmedSaveKeyRef.current) checks.push({ kind: 'SAVE', key: unconfirmedSaveKeyRef.current });
      for (const item of checks) {
        const rec = await p.client.readReceipt(item.key, p.scope.signal);
        if (!rec) continue;
        if (item.kind === 'UNAPPROVE') {
          pendingUnapproveRef.current = null; setRecoveryOpen(false); markClean();
          onListChangedRef.current(false); setNotice('已确认进货单弃审成功，现可直接修改。'); setReloadTick(t => t + 1); return;
        }
        if (rec.status === 'APPROVED' || rec.status === 'VOID') { handleTerminalRecovered(rec.purchaseId, rec.status, item.kind === 'VOID' && rec.status === 'VOID'); return; }
        pendingSaveKeyRef.current = null; unconfirmedSaveKeyRef.current = null;
        const adopted = { id: rec.purchaseId, version: rec.version }; savedDocRef.current = adopted; setSavedDoc(adopted);
        setRecoveryOpen(false); markClean(); onListChangedRef.current(isCreate); setNotice('已确认刚才的草稿保存成功。');
        if (isCreate) onOpenDocumentRef.current(rec.purchaseId); else setReloadTick(t => t + 1);
        return;
      }
      setRecoveryNotice('暂未查到已生效记录，可以点击“重新发送”再次提交。');
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setRecoveryNotice('查询结果时网络仍不稳定，请稍后再试。');
    } finally { setBusy(false); busyRef.current = false; pushLeaveState(); }
  };
  const replayPendingAction = () => {
    setRecoveryOpen(false);
    if (pendingVoidRef.current) void doVoid();
    else if (pendingUnapproveRef.current) void doUnapprove();
    else if (pendingApproveRef.current) void submitSave(true);
    else void submitSave(false);
  };
  const handleCloseRequest = () => {
    if (busyRef.current) return;
    if (scanGuardRef.current.blocked) { setBannerError(scanGuardRef.current.reason || '扫码区还有未处理完成的条码，请先处理后再关闭窗口。'); return; }
    if (hasPendingReceipt()) { setRecoveryOpen(true); return; }
    if (isEditable && dirtyRef.current) { setDiscardOpen(true); return; }
    setViewProduct(null); setScanOpen(false); p.onClose();
  };
  const toggleScan = () => {
    if (scanOpen) {
      if (scanGuardRef.current.blocked) { setBannerError(scanGuardRef.current.reason || '请先完成当前扫码处理后再收起扫码录入。'); return; }
      setScanOpen(false); return;
    }
    setViewProduct(null); setScanOpen(true);
  };
  const toggleViewProduct = (target: ViewedProductTarget) => {
    if (viewProduct?.rowKey === target.rowKey) { setViewProduct(null); return; }
    if (scanOpen && scanGuardRef.current.blocked) { setBannerError(scanGuardRef.current.reason || '请先完成当前扫码处理后再查看商品资料。'); return; }
    setScanOpen(false); setViewProduct(target);
  };
  const handleExportWorkbook = (docDetail: PurchaseDetailDto) => {
    try { downloadPurchaseWorkbook(docDetail); }
    catch (err) { setBannerError(err instanceof Error ? err.message : '导出 Excel 失败，请重试。'); }
  };
  const h = detail?.document.header, splitActive = Boolean(viewProduct || scanOpen);
  const canOutput = !isCreate && !detailLoading && !busy && !scanGuard.blocked && !!detail && !dirty;
  const outputDisabledTitle = scanGuard.blocked ? (scanGuard.reason || '请先处理扫码区未完成条码后再导出或打印') : dirty ? '请先保存当前修改后再导出或打印' : undefined;
  const effectiveStatus = isCreate ? 'DRAFT' : (h?.status ?? 'DRAFT');
  const effectiveBusinessType = isEditable ? businessType : (h?.businessType ?? 'PURCHASE');
  const drawerTitle = (
    <div className="td-head-left">
      <span className="td-doc-no">{isCreate ? '新增进货单' : (detailLoading ? '进货单详情' : (h?.number ?? '进货单详情'))}</span>
      {isCreate || !detailLoading ? <UiDocumentStatus status={effectiveStatus} /> : null}
      {(isCreate || !detailLoading) && effectiveBusinessType === 'RETURN' ? <span className="pu-biz-tag pu-biz-tag--return">采购退货</span> : null}
      {isEditable && dirty ? <span className="td-save-state is-dirty">· 有未保存修改</span> : !isCreate && !detailLoading && h?.status === 'APPROVED' && !splitActive ? <span className="td-save-state">修改前请先弃审</span> : null}
    </div>
  );
  const collapseOutputIntoMore = Boolean(!isCreate && h && splitActive);
  const moreMenuItems = [
    ...(collapseOutputIntoMore ? [
      { key: 'export', label: '导出 Excel', disabled: !canOutput },
      ...(h?.status !== 'VOID' ? [{ key: 'labels-price', label: '打印吊牌', disabled: !canOutput || docLabelLines.length === 0 }] : []),
    ] : []),
    ...(!isCreate && h && h.status !== 'VOID' ? [{ key: 'labels-care', label: '打印洗水唛', disabled: !canOutput || docLabelLines.length === 0, dividerBefore: collapseOutputIntoMore }] : []),
    ...(!isCreate && h ? [{ key: 'history', label: '操作历史', dividerBefore: collapseOutputIntoMore || h.status !== 'VOID' }] : []),
    ...(!isCreate && h?.status === 'DRAFT' ? [{ key: 'void', label: '删除进货单', danger: true, dividerBefore: true }] : []),
  ];
  const requestApproveConfirm = () => {
    if (busyRef.current || committedTerminal !== null) return;
    if (scanGuardRef.current.blocked) { setBannerError(scanGuardRef.current.reason || '扫码区尚有未处理完成的条码，请先处理后再提交。'); return; }
    if (!collectDraftLines()) return;
    setBannerError(''); setConfirmAction('APPROVE');
  };
  const drawerExtra = isCreate ? (
    <div className="td-head-actions">
      <UiScanToggleButton mode="edit" open={scanOpen} disabled={busy} onClick={toggleScan} />
      <span className="td-head-sep" aria-hidden="true" />
      <UiButton disabled={busy || scanGuard.blocked || sizeGroupBlocked} onClick={() => void submitSave(false)}>{savingMode === 'save' ? '保存中…' : '保存'}</UiButton>
      <UiButton type="primary" disabled={busy || scanGuard.blocked || sizeGroupBlocked} onClick={requestApproveConfirm}>{savingMode === 'approve' ? '保存并审核中…' : savedDoc && !dirty ? '审核' : '保存并审核'}</UiButton>
    </div>
  ) : h && !detailLoading ? (
    <div className="td-head-actions">
      <UiButton disabled={!canOutput} title={outputDisabledTitle} onClick={() => setPrintOpen(true)}>打印</UiButton>
      {!splitActive ? <UiButton disabled={!canOutput} title={outputDisabledTitle} onClick={() => { if (detail) handleExportWorkbook(detail); }}>导出 Excel</UiButton> : null}
      {!splitActive && h.status !== 'VOID' ? <UiButton disabled={!canOutput || docLabelLines.length === 0} title={outputDisabledTitle} onClick={() => setLabelModal({ kind: 'whole', labelKind: 'PRICE_TAG', title: `${h.number} · 整单打印吊牌`, lines: docLabelLines })}>打印吊牌</UiButton> : null}
      {h.status !== 'DRAFT' ? <UiScanToggleButton mode="readonly" open={scanOpen} disabled={busy} onClick={toggleScan} /> : null}
      {moreMenuItems.length > 0 ? <UiActionMenu label="更多" buttonType="secondary" items={moreMenuItems} disabled={busy} onSelect={key => { if (key === 'export' && detail) handleExportWorkbook(detail); else if (key === 'labels-price') setLabelModal({ kind: 'whole', labelKind: 'PRICE_TAG', title: `${h.number} · 整单打印吊牌`, lines: docLabelLines }); else if (key === 'labels-care') setLabelModal({ kind: 'whole', labelKind: 'CARE_LABEL', title: `${h.number} · 整单打印洗水唛`, lines: docLabelLines }); else if (key === 'history') setHistoryOpen(true); else if (key === 'void') setConfirmAction('VOID'); }} /> : null}
      {h.status === 'DRAFT' || h.status === 'APPROVED' ? <span className="td-head-sep" aria-hidden="true" /> : null}
      {h.status === 'DRAFT' ? <><UiScanToggleButton mode="edit" open={scanOpen} disabled={busy} onClick={toggleScan} /><UiButton disabled={busy || !dirty || scanGuard.blocked || sizeGroupBlocked} title={!dirty ? '暂无未保存修改' : undefined} onClick={() => void submitSave(false)}>{savingMode === 'save' ? '保存中…' : '保存'}</UiButton><UiButton type="primary" disabled={busy || scanGuard.blocked || sizeGroupBlocked} onClick={requestApproveConfirm}>{savingMode === 'approve' ? '处理中…' : dirty ? '保存并审核' : '审核'}</UiButton></> : h.status === 'APPROVED' ? <UiButton disabled={busy} onClick={() => setConfirmAction('UNAPPROVE')}>{savingMode === 'unapprove' ? '处理中…' : '弃审'}</UiButton> : null}
    </div>
  ) : null;
  const netQtyText = summary.netQty < 0n ? `-${transferCount((-summary.netQty).toString())}` : transferCount(summary.netQty.toString());
  const netAmountRaw = isEditable ? summary.netAmount.toString() : (h?.totalAmount ?? '0');
  const drawerFooter = (
    <div className="td-footer">
      <div className="td-footer-left"><strong className="td-footer-total">共 {summary.styles} 款 · 净入库 <span className={summary.netQty < 0n ? 'pu-neg' : undefined}>{netQtyText}</span> 件</strong>{summary.inQty > 0n && summary.retQty > 0n ? <span className="pu-footer-breakdown">（进货 {transferCount(summary.inQty.toString())} 件 · 退货 <span className="pu-neg">{transferCount(summary.retQty.toString())}</span> 件）</span> : null}{!isEditable && detail?.categorySummary ? <PurchaseDetailCategoryFooterV2 summary={detail.categorySummary} /> : null}</div>
      <div className="td-footer-right">{detailLoading ? <span className="td-kbd-hint">正在读取单据…</span> : <span className={`pu-footer-metric${netAmountRaw.startsWith('-') ? ' is-neg' : ' is-net'}`}>应付净额 <strong>{formatExactMoney(netAmountRaw)}</strong></span>}</div>
    </div>
  );
  const sidePanelNode: ReactNode = viewProduct
    ? <PurchaseProductArchiveSidePanelV2 key={viewProduct.productId} target={viewProduct} productReader={p.productReader} scope={p.scope} denied={p.denied} onClose={() => setViewProduct(null)} />
    : scanOpen ? (isEditable ? <PurchaseScanEditablePaneV2 scope={p.scope} currentForm={p.currentForm} {...(h?.number ? { number: h.number } : {})} businessType={businessType} rows={rows} rowsRef={rowsRef} sizeGroups={sizeGroups} sizeNames={sizeNames} netQtyText={summary.netQty.toString()} busy={busy} onApplyRows={nextRows => { rowsRef.current = nextRows; setRows(nextRows); markDirty(); }} onUpdateCell={handleScanUpdateCell} onUpdatePrice={handlePriceChange} onRememberSizeName={(sid, sname) => setSizeNames(prev => (prev[sid] === sname ? prev : { ...prev, [sid]: sname }))} onResolveProductDefault={resolveScanProductDefault} onScanGuardChange={setScanGuard} onClose={() => setScanOpen(false)} denied={p.denied} /> : detail ? <PurchaseScanReadOnlyPaneV2 detail={detail} onClose={() => setScanOpen(false)} /> : null) : undefined;
  const lastSec = matrixSections[matrixSections.length - 1];
  const maxMatrixSizeCols = Math.max(
    0,
    ...matrixSections.map(s => s.sizes.length),
    isEditable ? (lastSec ? lastSec.sizes.length : DEFAULT_PURCHASE_EMPTY_SIZES.length) : 0,
  );
  const puTableMinWidth = Math.max(720, 654 + maxMatrixSizeCols * 46);
  const entryRowNode = <UiProductPicker mode="single" variant="inline" placeholder="搜索款号 / 名称添加商品" inputRef={entryInputRef} products={entryProductChoices} searchPage={searchEntryProductsPage} readDetail={readEntryProductDetail} historyKey={`nj.erp.purchase.entryProducts:${p.principal.accountId}`} value={[]} onChange={ids => { const id = ids[0]; if (id) { const found = entryProductMap.get(id); if (found) handleAddProduct(found); } }} />;
  const handleEnterAfterLastQty = () => {
    const activeRowKey = (document.activeElement as HTMLInputElement | null)?.dataset.rowKey;
    if (activeRowKey) {
      const targetRow = rowByKey.get(activeRowKey);
      if (targetRow && parsePurchaseRowUnitPriceToMinor(targetRow, businessType) === null) {
        const priceEl = drawerBodyRef.current?.querySelector<HTMLInputElement>(`input[data-pu-price-row="${CSS.escape(activeRowKey)}"]`);
        if (priceEl) { priceEl.focus(); priceEl.select(); return; }
      }
    }
    entryInputRef.current?.focus(); entryInputRef.current?.select();
  };
  const handleMatrixTabCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!isEditable || event.nativeEvent.isComposing || event.keyCode === 229 || event.key !== 'Tab' || !(event.target instanceof HTMLInputElement)) return;
    const target = event.target, tr = target.closest<HTMLTableRowElement>('tr[data-nj-mx-row]');
    if (!tr) return;
    const allRows = Array.from(drawerBodyRef.current?.querySelectorAll<HTMLTableRowElement>('tr[data-nj-mx-row]') ?? []);
    const rowIdx = allRows.indexOf(tr), rowQtyInputs = Array.from(tr.querySelectorAll<HTMLInputElement>('input[data-nj-mx-qty="true"]:not([disabled])'));
    const priceInput = tr.querySelector<HTMLInputElement>('input[data-pu-price-row]:not([disabled])');
    const jump = (el: HTMLInputElement | null | undefined) => { if (!el) return false; event.preventDefault(); event.stopPropagation(); el.focus(); el.select(); return true; };
    if (target.matches('input[data-nj-mx-qty="true"]')) {
      const qtyIdx = rowQtyInputs.indexOf(target);
      if (!event.shiftKey && qtyIdx >= 0 && qtyIdx === rowQtyInputs.length - 1) jump(priceInput);
      else if (event.shiftKey && qtyIdx === 0 && rowIdx > 0) jump(allRows[rowIdx - 1]?.querySelector<HTMLInputElement>('input[data-pu-price-row]:not([disabled])'));
      return;
    }
    if (target.matches('input[data-pu-price-row]')) {
      if (event.shiftKey) { jump(rowQtyInputs[rowQtyInputs.length - 1]); return; }
      for (let i = rowIdx + 1; i < allRows.length; i++) if (jump(allRows[i]?.querySelector<HTMLInputElement>('input[data-nj-mx-qty="true"]:not([disabled])'))) return;
      jump(entryInputRef.current);
    }
  };
  const confirmMeta = confirmAction === 'APPROVE'
    ? { title: isCreate || dirty ? '确认保存并审核进货单' : '确认审核进货单', body: `${isCreate || dirty ? '将先保存当前内容，随后' : '审核后，'}「${warehouse?.name ?? detail?.references.warehouseName ?? '所选仓库'}」库存将按${businessType === 'RETURN' ? '采购退货明细扣减。' : '进货明细更新。'}共 ${summary.styles} 款，净入库 ${netQtyText} 件，应付净额 ${formatExactMoney(netAmountRaw)}。`, confirmText: isCreate || dirty ? '保存并审核' : '确认审核', danger: false }
    : confirmAction === 'UNAPPROVE'
      ? { title: '确认弃审进货单', body: `弃审后「${h?.number}」将按原明细反向回滚「${detail?.references.warehouseName ?? ''}」库存，单据恢复为未审核草稿并可直接修改，确认继续吗？`, confirmText: '确认弃审', danger: false }
      : confirmAction === 'VOID'
        ? { title: '确认删除进货单', body: `删除后「${h?.number}」将从列表移除且不可恢复，不影响当前库存，确认继续吗？`, confirmText: '确认删除', danger: true }
        : null;
  return (
    <>
      <UiDrawer visible={p.visible} title={drawerTitle} extra={drawerExtra} footer={drawerFooter} closeLabel="返回列表" sidePanel={sidePanelNode} sidePanelWidth={viewProduct ? 380 : 580} maskClosable={!isEditable} escToExit={!splitActive} bodyClassName="td-drawer-body" onClose={handleCloseRequest}>
        <div ref={drawerBodyRef} style={{ display: 'flex', flexDirection: 'column', gap: 12, flex: '1 1 0%', minHeight: 0 }}>
          {detailLoading ? <PurchaseDetailSkeletonV2 label="正在读取进货单…" /> : !isCreate && !detail ? (
            <div className="td-alerts" style={{ paddingTop: 14 }}>
              <UiAlertBar tone="danger" label="读取失败" actions={<UiButton onClick={() => setReloadTick(t => t + 1)}>重试</UiButton>}>{detailError || '进货单详情读取失败，请重试。'}</UiAlertBar>
            </div>
          ) : (
            <>
              <div className={`td-doc-meta ${isEditable ? 'is-editable' : 'is-readonly'}`}>
                <div className="td-meta-grid-12">
                  <div className="td-meta-field td-col-2"><span className="td-meta-label">单据日期 {isEditable ? <em className="td-req">*</em> : null}</span>{isEditable ? <div className={`nj-field-err-wrap${fieldErrors.businessDate ? ' is-field-error' : ''}`}><UiDatePicker ariaLabel="单据日期" value={businessDate} allowClear={false} disabled={busy} onChange={val => { setBusinessDate(val || currentBusinessDate()); setFieldErrors(prev => { const n = { ...prev }; delete n.businessDate; return n; }); markDirty(); }} />{fieldErrors.businessDate ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{fieldErrors.businessDate}</span> : null}</div> : <div className="td-ro-val">{h?.businessDate ?? '—'}</div>}</div>
                  <div className="td-meta-field td-col-2"><span className="td-meta-label">业务类型 {isEditable ? <em className="td-req">*</em> : null}</span>{isEditable ? (
                    <UiSelect ariaLabel="业务类型" value={businessType} disabled={busy || scanGuard.blocked} allowClear={false} choices={[{ value: 'PURCHASE', label: purchaseBusinessTypeLabels.PURCHASE }, { value: 'RETURN', label: purchaseBusinessTypeLabels.RETURN }]} onChange={val => {
                      if ((val !== 'PURCHASE' && val !== 'RETURN') || val === businessType) return;
                      if (val === 'RETURN') {
                        const prevRows = rowsRef.current; setBusinessType('RETURN'); businessTypeRef.current = 'RETURN';
                        const conv = convertRowsForBusinessType(prevRows, 'RETURN'); markDirty();
                        if (conv.flippedCount > 0) { rowsRef.current = conv.rows; setRows(conv.rows); setBusinessTypeFlipUndo({ previousRows: prevRows, flippedCount: conv.flippedCount }); setNotice(`已切换为「采购退货」，${conv.flippedCount} 格正数数量已自动转为退货负数。`); }
                        return;
                      }
                      const { negativeCount } = countRowsSignCells(rowsRef.current);
                      if (negativeCount > 0) { setReturnToPurchasePrompt(negativeCount); return; }
                      setBusinessType('PURCHASE'); businessTypeRef.current = 'PURCHASE'; setBusinessTypeFlipUndo(null); markDirty();
                    }} />
                  ) : <div className={`td-ro-val${h?.businessType === 'RETURN' ? ' pu-neg' : ''}`}>{h ? purchaseBusinessTypeLabels[h.businessType] : '—'}</div>}</div>
                  <div className="td-meta-field td-col-2"><span className="td-meta-label">负责人 {isEditable ? <em className="td-req">*</em> : null}</span>{isEditable ? <div className={`nj-field-err-wrap${fieldErrors.responsible ? ' is-field-error' : ''}`}><UiSelect ariaLabel="负责人" value={responsible?.id ?? ''} placeholder="选择负责人" disabled={busy} allowClear={false} showSearch choices={staffChoices} onChange={id => { setFieldErrors(prev => { const n = { ...prev }; delete n.responsible; return n; }); if (!id) return; const hit = staffList.find(st => st.id === id) ?? (responsible?.id === id ? responsible : null); if (hit) { setResponsible({ id: hit.id, name: hit.name }); markDirty(); } }} />{fieldErrors.responsible ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{fieldErrors.responsible}</span> : null}</div> : <div className="td-ro-val">{detail?.references.responsibleName ?? '—'}</div>}</div>
                  <div className="td-meta-field pu-col-3"><span className="td-meta-label">供应商 {isEditable ? <em className="td-req">*</em> : null}</span>{isEditable ? <div className={`nj-field-err-wrap${fieldErrors.supplier ? ' is-field-error' : ''}`}><UiSelect ariaLabel="供应商" className="pu-supplier-select" value={supplier?.id ?? ''} placeholder="选择供应商" disabled={busy} allowClear showSearch choices={supplierChoices} onChange={id => { setFieldErrors(prev => { const n = { ...prev }; delete n.supplier; return n; }); if (!id) { setSupplier(null); supplierRef.current = null; markDirty(); return; } const hit = suppliers.find(s => s.id === id) ?? (supplier?.id === id ? supplier : null); if (hit) { const nextSup = { id: hit.id, name: hit.name }; setSupplier(nextSup); supplierRef.current = nextSup; markDirty(); } }} />{fieldErrors.supplier ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{fieldErrors.supplier}</span> : null}</div> : <div className="td-ro-val" title={detail?.references.supplierName}>{detail?.references.supplierName ?? '—'}</div>}</div>
                  <div className="td-meta-field pu-col-3"><span className="td-meta-label">仓库 {isEditable ? <em className="td-req">*</em> : null}</span>{isEditable ? <div className={`nj-field-err-wrap${fieldErrors.warehouse ? ' is-field-error' : ''}`}><UiWarehousePicker {...singleWarehouseOptions} mode="single" label="仓库" valueKey="id" value={warehouse ? [warehouse.id] : []} disabled={busy} placeholder="选择仓库" onChange={ids => { setFieldErrors(prev => { const n = { ...prev }; delete n.warehouse; return n; }); const id = ids[0]; if (!id) { setWarehouse(null); markDirty(); return; } const hit = warehouses.find(w => w.id === id) ?? (warehouse?.id === id ? warehouse : null); if (hit) { setWarehouse({ id: hit.id, name: hit.name }); markDirty(); } }} />{fieldErrors.warehouse ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{fieldErrors.warehouse}</span> : null}</div> : <div className="td-ro-val" title={detail?.references.warehouseName}>{detail?.references.warehouseName ?? '—'}</div>}</div>
                  <div className="td-meta-field td-col-12"><span className="td-meta-label">备注</span>{isEditable ? <UiFilterInput aria-label="备注" value={note} disabled={busy} allowClear placeholder="输入本单备注、供应商单号或来货说明（可选）" onChange={val => { setNote(val); markDirty(); }} /> : <div className={`td-ro-val${h?.note?.trim() ? '' : ' is-muted'}`}>{h?.note?.trim() || '无备注'}</div>}</div>
                </div>
              </div>
              <div className="td-alerts">
                {isEditable && undoRow && !busy ? (
                  <UiAlertBar tone="info" actions={<UiButton style={{ height: 26 }} onClick={restoreDeletedRow}>撤回</UiButton>}>
                    已删除「{undoRow.row.productCode} {undoRow.row.productName}」（5 秒内可撤回）
                  </UiAlertBar>
                ) : null}
                {notice ? <UiAlertBar tone="success" label="提示" onClose={() => { setNotice(''); setBusinessTypeFlipUndo(null); }} actions={businessTypeFlipUndo ? <UiButton disabled={busy} onClick={() => { const prev = businessTypeFlipUndo.previousRows; setBusinessType('PURCHASE'); businessTypeRef.current = 'PURCHASE'; rowsRef.current = prev; setRows(prev); setBusinessTypeFlipUndo(null); setNotice('已撤销切换，恢复为「普通采购」及原进货数量。'); }}>撤销切换</UiButton> : undefined}>{notice}</UiAlertBar> : null}
                {bannerError ? <UiAlertBar tone="danger" label="提示" onClose={() => setBannerError('')} actions={committedTerminal?.status === 'APPROVED' ? <UiButton type="primary" onClick={() => { markClean(); setCommittedTerminal(null); if (isCreate) onOpenDocumentRef.current(committedTerminal.id); else setReloadTick(t => t + 1); }}>查看已审核单据</UiButton> : committedTerminal?.status === 'VOID' ? <UiButton type="primary" onClick={() => { markClean(); setCommittedTerminal(null); p.onClose(); }}>返回进货单列表</UiButton> : undefined}>{bannerError}</UiAlertBar> : null}
                {!isEditable && h?.status === 'VOID' ? <UiAlertBar tone="warning" label="已删除">此单已删除，仅可查看历史记录，不支持修改、审核或打印吊牌。</UiAlertBar> : null}
                {isEditable && supplierError ? <UiAlertBar tone="warning" label="供应商" actions={<UiButton onClick={retrySuppliers}>重试</UiButton>}>供应商候选读取失败，可点击重试重新加载。</UiAlertBar> : null}
                {isEditable && warehouseError ? <UiAlertBar tone="warning" label="仓库列表" actions={<UiButton onClick={retryWarehouses}>重试</UiButton>}>仓库候选读取失败，可点击重试重新加载。</UiAlertBar> : null}
                {isEditable && staffError ? <UiAlertBar tone="warning" label="负责人" actions={<UiButton onClick={retryStaff}>重试</UiButton>}>负责人候选读取失败，可点击重试重新加载。</UiAlertBar> : null}
                {isEditable && sizeGroupError ? <UiAlertBar tone="warning" label="尺码组" actions={<UiButton onClick={() => setSizeGroupRetry(n => n + 1)}>重试</UiButton>}>商品尺码组尚未读取完成，当前暂不可保存或审核，请重试加载。</UiAlertBar> : null}
                {isEditable && committedSkuError ? <UiAlertBar tone="warning" label="商品规格" actions={<UiButton onClick={() => setSkuRetryTick(n => n + 1)}>重试</UiButton>}>部分已有明细的可用颜色/版型读取失败，可点击重试恢复下拉切换。</UiAlertBar> : null}
                {isEditable && ungroupedRows.map(r => <UiAlertBar key={r.key} tone="warning" label="未配尺码组" actions={<UiButton disabled={busy} onClick={() => removeRowDirect(r.key)}>删除该商品</UiButton>}>{r.productCode} {r.productName} 未配置尺码组，无法参与进货，请删除后继续保存。</UiAlertBar>)}
                {isEditable && failedSkuRows.map(r => <UiAlertBar key={r.key} tone="warning" label="规格读取失败" actions={<><UiButton disabled={busy} onClick={() => { setRows(prev => { const next = prev.map(it => (it.key === r.key ? { ...it, skuPhase: 'loading' as const } : it)); rowsRef.current = next; return next; }); void loadRowProductDetails(r.key, { id: r.productId, code: r.productCode, name: r.productName, sizeGroupId: r.sizeGroupId === 'other' ? null : r.sizeGroupId }, { overwritePrice: Boolean(r.pendingOverwritePrice) }); }}>重试</UiButton><UiButton disabled={busy} onClick={() => removeRowDirect(r.key)}>删除</UiButton></>}>{r.productCode} {r.productName} 颜色/版型或默认进价读取失败，可重试或删除重选。</UiAlertBar>)}
                {hasPendingReceipt() && !busy && !recoveryOpen ? <UiAlertBar tone="warning" label="待确认" actions={<UiButton type="primary" onClick={() => setRecoveryOpen(true)}>查看保存进度</UiButton>}>刚才网络波动，暂不确定上一次提交是否已生效，请先核查结果。</UiAlertBar> : null}
              </div>
              <div className="td-stage">
                <div className="td-matrix-pane">
                  <div className="td-section-bar">
                    <div className="td-section-title"><strong>进货明细{isEditable ? <> <em className="td-req">*</em></> : null}</strong>{matrixSections.length > 0 ? <span className="td-section-sub">{matrixSections.length} 个尺码组</span> : null}{isEditable && businessType === 'RETURN' ? <span className="td-section-sub pu-neg">采购退货：输正数自动转为负数扣减库存与应付</span> : null}</div>
                  </div>
                  <div className="pu-matrix-host" style={{ '--pu-table-min-w': `${puTableMinWidth}px` } as CSSProperties} onKeyDownCapture={handleMatrixTabCapture}>
                    <UiSizeMatrix
                      className="pu-matrix"
                    editable={isEditable && !busy && !sizeGroupBlocked} disabled={busy || sizeGroupBlocked} allowNegative extraColumns={extraColumns} sections={matrixSections}
                    emptyText="暂无进货商品明细，请在下方录入行选择商品或点击右上角扫码录入。"
                    {...(viewProduct?.rowKey ? { activeRowKey: viewProduct.rowKey } : {})}
                    rowErrors={rowErrors} {...(isEditable ? { entryRow: { sizeGroupId: lastSec ? lastSec.sizeGroupId : '__default__', sizes: lastSec ? lastSec.sizes : DEFAULT_PURCHASE_EMPTY_SIZES, productNode: entryRowNode } } : {})}
                    onQuantityChange={handleQtyChange} onEnterAfterLastQty={handleEnterAfterLastQty}
                    {...(isEditable ? {
                      renderProductCell: row => {
                        const sr = rowByKey.get(row.key);
                        if (!sr || sr.sourceIsSnapshot) return <div className="nj-mx-product-cell"><strong className="nj-mx-code" title={row.productCode}>{row.productCode}</strong><span className="nj-mx-name" title={row.productName}>{row.productName}</span></div>;
                        return (
                          <UiProductPicker mode="single" variant="inline" placeholder="搜索款号 / 名称" disabled={busy} products={entryProductChoices} searchPage={searchEntryProductsPage} readDetail={readEntryProductDetail} historyKey={`nj.erp.purchase.entryProducts:${p.principal.accountId}`} value={[row.productId]} onChange={ids => {
                            const nextId = ids[0]; if (!nextId) { handleRequestDeleteRow(sr); return; }
                            if (nextId === row.productId) return;
                            const found = entryProductMap.get(nextId); if (found) handleReplaceRowProduct(sr, found);
                          }} />
                        );
                      },
                      renderColorCell: row => {
                        const sr = rowByKey.get(row.key); if (!sr || sr.sourceIsSnapshot) return <span title={row.color}>{row.color}</span>;
                        const entry = committedSkus.get(sr.productId), rawSkus = entry?.phase === 'ready' ? entry.skus : (sr.skus ?? []);
                        const opts = new Map<string, { value: string; label: string }>();
                        for (const s of rawSkus) if (!opts.has(s.colorId)) opts.set(s.colorId, { value: s.colorId, label: s.colorName });
                        if (sr.colorId && !opts.has(sr.colorId)) opts.set(sr.colorId, { value: sr.colorId, label: sr.colorName });
                        return <div data-nj-spec-empty={sr.colorId ? undefined : 'true'}><UiSelect variant="inline" ariaLabel="颜色" value={sr.colorId} placeholder="颜色" disabled={busy || !(entry?.phase === 'ready' || sr.skuPhase === 'ready')} choices={[...opts.values()]} onChange={cid => handleSpecChange(sr, 'color', cid)} /></div>;
                      },
                      renderFitCell: row => {
                        const sr = rowByKey.get(row.key); if (!sr || sr.sourceIsSnapshot) return <span title={row.fit}>{row.fit}</span>;
                        const entry = committedSkus.get(sr.productId), rawSkus = entry?.phase === 'ready' ? entry.skus : (sr.skus ?? []);
                        const matched = sr.colorId ? rawSkus.filter(s => s.colorId === sr.colorId) : rawSkus;
                        const opts = new Map<string, { value: string; label: string }>();
                        for (const s of (matched.length ? matched : rawSkus)) if (!opts.has(s.fitId)) opts.set(s.fitId, { value: s.fitId, label: s.fitName });
                        if (sr.fitId && !opts.has(sr.fitId)) opts.set(sr.fitId, { value: sr.fitId, label: sr.fitName });
                        return <div data-nj-spec-empty={sr.fitId ? undefined : 'true'}><UiSelect variant="inline" ariaLabel="版型" value={sr.fitId} placeholder="版型" disabled={busy || !(entry?.phase === 'ready' || sr.skuPhase === 'ready')} choices={[...opts.values()]} onChange={fid => handleSpecChange(sr, 'fit', fid)} /></div>;
                      },
                    } : {})}
                    printRowLabelText="吊牌"
                    {...(effectiveStatus !== 'VOID' ? {
                      onPrintRowLabel: row => {
                        const sr = rowByKey.get(row.key); if (!sr) return;
                        const { lines, missingSku } = buildRowLabelLines(sr);
                        if (!missingSku && lines.length > 0) setLabelModal({ kind: 'row', labelKind: 'PRICE_TAG', allowKindSwitch: true, title: `${row.productCode} ${row.color}/${row.fit}`, sessionScope: row.key, lines });
                      },
                      printRowDisabled: row => {
                        const sr = rowByKey.get(row.key), stat = summary.rowStats.get(row.key);
                        if (!sr || !stat || !stat.hasAnyQty) return '请先填写数量后再打印吊牌';
                        if (!stat.qtyValid) return '该行存在无效数量，请修正后再打印';
                        const { lines, missingSku } = buildRowLabelLines(sr);
                        return missingSku ? '请先保存生成新尺码规格后再打印吊牌' : lines.length === 0 ? '该行暂无可打印数量' : false;
                      },
                    } : {})}
                    onViewProduct={row => { const sr = rowByKey.get(row.key); if (!sr?.sourceIsSnapshot) toggleViewProduct({ rowKey: row.key, productId: row.productId, code: row.productCode, name: row.productName }); }}
                    {...(isEditable ? { onDeleteRow: row => { const sr = rowByKey.get(row.key); if (sr) handleRequestDeleteRow(sr); } } : {})}
                    />
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </UiDrawer>
      <UiModal visible={returnToPurchasePrompt !== null} title="切换为「普通采购」" width={460} onCancel={() => setReturnToPurchasePrompt(null)} footer={<><UiButton onClick={() => setReturnToPurchasePrompt(null)}>取消</UiButton><UiButton onClick={() => { setReturnToPurchasePrompt(null); setBusinessType('PURCHASE'); businessTypeRef.current = 'PURCHASE'; setBusinessTypeFlipUndo(null); setNotice('已切换为「普通采购」，已保留现有退货负数明细。'); markDirty(); }}>保留负数</UiButton><UiButton type="primary" onClick={() => { setReturnToPurchasePrompt(null); setBusinessType('PURCHASE'); businessTypeRef.current = 'PURCHASE'; const conv = convertRowsForBusinessType(rowsRef.current, 'PURCHASE'); rowsRef.current = conv.rows; setRows(conv.rows); markDirty(); setNotice(`已切换为「普通采购」，${conv.flippedCount} 格退货数量已恢复为正数进货。`); }}>恢复为正数</UiButton></>}><p style={{ margin: 0 }}>当前明细共有 {returnToPurchasePrompt ?? 0} 格退货负数，是否将它们恢复为正数进货数量？（若本单需混录退货行，可选择「保留负数」）</p></UiModal>
      <UiModal visible={deletingRow !== null} title="删掉这组明细吗？" width={420} onCancel={() => setDeletingRow(null)} footer={<><UiButton onClick={() => setDeletingRow(null)}>取消</UiButton><UiButton type="primary" status="danger" disabled={busy} onClick={() => { if (deletingRow) removeRowDirect(deletingRow.key); setDeletingRow(null); }}>确认删除</UiButton></>}><p style={{ margin: 0 }}>{deletingRow?.label}：只从这张单里删，不会删除商品资料。</p></UiModal>
      <UiModal visible={mergePrompt !== null} title="合并到已有明细吗？" width={440} onCancel={handleCancelMerge} footer={<><UiButton onClick={handleCancelMerge}>取消</UiButton><UiButton type="primary" disabled={busy} onClick={handleConfirmMerge}>确认合并</UiButton></>}><p style={{ margin: 0 }}>{mergePrompt?.productCode} {mergePrompt?.productName} · {mergePrompt?.nextColorName} / {mergePrompt?.nextFitName}：原行 {mergePrompt?.movingQuantity ?? ''} 件将按尺码合并到本单已有的同款同色同版型明细中。</p></UiModal>
      <UiModal visible={negativeStockModal !== null} title={negativeStockModal?.allowNegativeStock ? '审核后将产生负库存，确认继续审核吗？' : '当前库存不足，无法审核'} width={600} onCancel={dismissNegativeStockModal} footer={negativeStockModal?.allowNegativeStock ? <><UiButton onClick={dismissNegativeStockModal}>返回修改</UiButton><UiButton type="primary" status="danger" disabled={busy} onClick={() => void confirmNegativeStockApprove()}>确认负库存审核</UiButton></> : <UiButton type="primary" onClick={dismissNegativeStockModal}>我知道了</UiButton>}>
        <p className="td-confirm-lead">
          {negativeStockModal?.allowNegativeStock
            ? <>「<strong>{negativeStockModal.warehouseName}</strong>」共 <strong>{negativeStockModal.items.length}</strong> 款商品退货审核后将变为负库存，请核对后确认：</>
            : <>「<strong>{negativeStockModal?.warehouseName ?? '当前仓库'}</strong>」不允许负库存审核，单据已存为草稿，请核对库存或调整退货数量：</>}
        </p>
        <div className="td-confirm-table-wrap">
          <table className="td-confirm-table">
            <thead>
              <tr>
                <th>商品 / 规格</th>
                <th className="is-num">当前库存</th>
                <th className="is-num">本次退货</th>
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
                  <td className="is-num"><span className="td-confirm-num-strong">{item.currentQuantity} 件</span></td>
                  <td className="is-num">{item.outQuantity} 件</td>
                  <td className="is-num"><span className="td-confirm-pill-danger">{item.afterQuantity} 件</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </UiModal>
      <UiModal visible={confirmMeta !== null} title={confirmMeta?.title ?? ''} width={440} onCancel={() => setConfirmAction(null)} footer={<><UiButton disabled={busy} onClick={() => setConfirmAction(null)}>取消</UiButton><UiButton type="primary" {...(confirmMeta?.danger ? { status: 'danger' as const } : {})} disabled={busy} onClick={() => { const act = confirmAction; setConfirmAction(null); if (act === 'APPROVE') void submitSave(true); else if (act === 'UNAPPROVE') void doUnapprove(); else if (act === 'VOID') void doVoid(); }}>{confirmMeta?.confirmText ?? '确定'}</UiButton></>}><p style={{ margin: 0 }}>{confirmMeta?.body}</p></UiModal>
      <UiModal visible={discardOpen} title="这张进货单还没保存" width={420} onCancel={() => setDiscardOpen(false)} footer={<><UiButton onClick={() => setDiscardOpen(false)}>继续编辑</UiButton><UiButton type="primary" status="danger" disabled={busy} onClick={() => { setDiscardOpen(false); setViewProduct(null); setScanOpen(false); markClean(); p.onClose(); }}>放弃修改</UiButton></>}><p style={{ margin: 0 }}>刚才改的内容还没存，直接离开会丢失，要继续吗？</p></UiModal>
      <UiModal visible={recoveryOpen} title="正在确认操作结果" width={460} onCancel={() => { if (!busy) setRecoveryOpen(false); }} footer={<><UiButton disabled={busy} onClick={() => void checkPendingReceipts()}>查一下结果</UiButton><UiButton type="primary" disabled={busy} onClick={replayPendingAction}>重新发送</UiButton></>}><p style={{ margin: 0 }}>{recoveryNotice || '刚才网络波动，暂不确定上一次提交是否已生效。可先查一下结果，确认未生效再重发。'}</p></UiModal>
      <UiDocumentHistoryModal
        visible={historyOpen}
        documentId={savedDoc?.id ?? docId}
        title={h?.number ? `操作历史 · ${h.number}` : '进货单操作历史'}
        showActorColumn
        timeFormat="beijing-second"
        scope={p.scope}
        readPage={(page, pageSize, signal) => p.client.readHistory((savedDoc?.id ?? docId)!, page, pageSize, signal)}
        onClose={() => setHistoryOpen(false)}
        denied={p.denied}
      />
      <PurchaseSlipPrintModalV2 visible={printOpen} detail={detail} onClose={() => setPrintOpen(false)} />
      <DocumentLabelModalHostV2 request={labelModal} onClose={() => setLabelModal(null)} />
    </>
  );
}
