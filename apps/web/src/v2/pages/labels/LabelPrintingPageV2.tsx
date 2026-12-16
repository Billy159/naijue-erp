import './labels.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  openLabelInBarTender,
  pollLabelBarTenderEdit,
  probeLocalPrintBridge,
  type LocalPrintBridgeStatus,
} from '../../../components/local-print-bridge.ts';
import {
  base64ToUint8,
  createLabelApiClient,
  downloadBtwFileToBrowser,
  formatLabelSizeText,
  labelTemplateCacheKey,
  syncTemplatesToLocalBridge,
  type LabelKind,
  type LabelPrintBatchResult,
  type LabelProductSearchItem,
  type LabelProductWorkspace,
} from '../../../labels/api.ts';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import { groupRetouchedImages } from '../transfer/adapters.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import {
  UiAlertBar,
  UiButton,
  UiListPage,
  UiModal,
  UiPageHeader,
  UiProductPicker,
  UiSegmented,
  UiSelect,
  UiStatusTag,
  type ProductChoice,
  type UiProductSearchPageResult,
  type UiSelectChoice,
} from '../../ui/index.ts';
import {
  bumpAllActiveQtyByTwo,
  canManageLabelTemplates,
  CARE_WIDTH_OPTIONS,
  computeMatrixSummary,
  isValidQtyText,
  MAX_PRINT_BATCH_SKUS,
  readRecentLabelProducts,
  saveRecentLabelProduct,
  seedLabelSearchHistoryFromLegacy,
  type LabelBarTenderEditSession,
  type LabelPrintingRouteState,
  type RecentLabelProduct,
} from './labels-core.ts';
import { LabelHelperCapsuleV2 } from './LabelHelperCapsuleV2.tsx';
import { LabelPrintModalV2 } from './LabelPrintModalV2.tsx';
import { ProductTemplateDrawerV2 } from './ProductTemplateDrawerV2.tsx';
import { SizeDefaultsDrawerV2 } from './SizeDefaultsDrawerV2.tsx';

const KIND_SEG_ITEMS = [
  { value: 'PRICE_TAG' as const, label: '价格牌' },
  { value: 'CARE_LABEL' as const, label: '洗水唛' },
];

const UNSET_CARE_WIDTH = '__UNSET__';

interface ToastBanner {
  readonly id: number;
  readonly tone: 'info' | 'success' | 'warning' | 'danger';
  readonly message: string;
}

export function LabelPrintingPageV2(p: V2RegisteredPageProps<LabelPrintingRouteState>) {
  const { session, principal, initialRoute, registerLeaveGuard, onRouteChange } = p;
  const scope = useMemo(() => session.reads.createScope(`v2-label-printing:${principal.accountId}`), [session.reads, principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);

  const canManage = useMemo(() => canManageLabelTemplates(principal), [principal]);
  const productReader = useMemo(() => createProductHttpReader(session.http), [session.http]);
  const showSupplier = canViewProductSupplier(scope.identity);
  const showYear = canViewProductYear(scope.identity);

  const onAccessFailureRef = useRef(session.onAccessFailure);
  onAccessFailureRef.current = session.onAccessFailure;
  const api = useMemo(
    () =>
      createLabelApiClient(session.http.basePath, err => {
        if (!scope.active) return;
        onAccessFailureRef.current(err);
        scope.dispose();
      }),
    [session.http.basePath, scope],
  );

  const [labelKind, setLabelKind] = useState<LabelKind>(initialRoute.labelKind ?? 'PRICE_TAG');
  const [selectedProductId, setSelectedProductId] = useState<string | null>(initialRoute.productId ?? null);
  const [bridge, setBridge] = useState<LocalPrintBridgeStatus>({ connected: false, printers: [] });
  const [recentProducts, setRecentProducts] = useState<readonly RecentLabelProduct[]>(() =>
    readRecentLabelProducts(principal.accountId),
  );

  const [productCache, setProductCache] = useState<ReadonlyMap<string, ProductChoice>>(() => {
    const map = new Map<string, ProductChoice>();
    for (const r of readRecentLabelProducts(principal.accountId)) {
      map.set(r.productId, { id: r.productId, styleCode: r.productCode, name: r.productName, systemCode: '' });
    }
    return map;
  });
  const productCacheRef = useRef(productCache);
  productCacheRef.current = productCache;

  const mergeProductChoices = useCallback((items: readonly ProductChoice[]) => {
    if (!items.length) return;
    const next = new Map(productCacheRef.current);
    let changed = false;
    for (const item of items) {
      const prev = next.get(item.id);
      if (!prev || prev.styleCode !== item.styleCode || prev.name !== item.name || prev.category !== item.category) {
        next.set(item.id, { ...prev, ...item });
        changed = true;
      }
    }
    if (changed) {
      productCacheRef.current = next;
      setProductCache(next);
    }
  }, []);

  const [workspace, setWorkspace] = useState<LabelProductWorkspace | null>(null);
  const [wsLoading, setWsLoading] = useState(false);
  const [wsError, setWsError] = useState<string | null>(null);
  const [qtyMap, setQtyMap] = useState<Record<string, string>>({});

  const [printBatch, setPrintBatch] = useState<{
    res: LabelPrintBatchResult;
    items: readonly { skuId: string; quantity: number }[];
  } | null>(null);
  const [resolvingBatch, setResolvingBatch] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);

  const [templateDrawerOpen, setTemplateDrawerOpen] = useState(false);
  const [defaultsDrawerOpen, setDefaultsDrawerOpen] = useState(false);
  const [templateDrawerDirty, setTemplateDrawerDirty] = useState(false);
  const [defaultsDrawerDirty, setDefaultsDrawerDirty] = useState(false);
  const [templateReloadTick, setTemplateReloadTick] = useState(0);

  const [editSession, setEditSession] = useState<LabelBarTenderEditSession | null>(null);
  const [syncingEdit, setSyncingEdit] = useState(false);
  const syncingEditRef = useRef(false);
  const pendingEditShaRef = useRef<string | null>(null);
  const [templateBusy, setTemplateBusy] = useState(false);
  const [pendingCareWidth, setPendingCareWidth] = useState('');
  const [deleteTemplateOpen, setDeleteTemplateOpen] = useState(false);
  const templateFileRef = useRef<HTMLInputElement | null>(null);

  const [toast, setToast] = useState<ToastBanner | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const toastIdRef = useRef(0);

  const notify = useCallback((message: string, tone: 'info' | 'success' | 'warning' | 'danger' = 'info') => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    const id = ++toastIdRef.current;
    setToast({ id, tone, message });
    if (tone === 'success' || tone === 'info') {
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        setToast(cur => (cur?.id === id ? null : cur));
      }, 4000);
    }
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
  }, []);

  const wsSeqRef = useRef(0);
  const resolveSeqRef = useRef(0);
  const prevProductIdRef = useRef<string | null>(null);
  const labelKindRef = useRef<LabelKind>(labelKind);
  labelKindRef.current = labelKind;
  const selectedProductIdRef = useRef<string | null>(selectedProductId);
  selectedProductIdRef.current = selectedProductId;
  const printingRef = useRef(isPrinting);
  printingRef.current = isPrinting;
  const dirtyRef = useRef(false);
  dirtyRef.current = templateDrawerDirty || defaultsDrawerDirty;

  useEffect(() => {
    void probeLocalPrintBridge().then(setBridge);
  }, []);

  useEffect(() => {
    seedLabelSearchHistoryFromLegacy(principal.accountId);
    setRecentProducts(readRecentLabelProducts(principal.accountId));
  }, [principal.accountId]);

  const lastExternalRouteRef = useRef(initialRoute);
  useEffect(() => {
    if (lastExternalRouteRef.current === initialRoute) return;
    lastExternalRouteRef.current = initialRoute;
    setSelectedProductId(initialRoute.productId ?? null);
    setLabelKind(initialRoute.labelKind ?? 'PRICE_TAG');
  }, [initialRoute]);

  const handleSelectProduct = useCallback((nextId: string | null) => {
    setSelectedProductId(nextId);
    onRouteChange({ productId: nextId, labelKind: labelKindRef.current });
    if (nextId && typeof document !== 'undefined') {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest('#lbl-v2-product-picker, .nj-product-picker')) {
        active.blur();
      }
    }
  }, [onRouteChange]);

  const handleSwitchLabelKind = useCallback((nextKind: LabelKind) => {
    setLabelKind(nextKind);
    onRouteChange({ productId: selectedProductIdRef.current, labelKind: nextKind });
  }, [onRouteChange]);

  useEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard(() => {
      if (printingRef.current) {
        return {
          canLeave: false,
          blockedTitle: '标签还在打印中',
          blockedReason: '请等这批标签打印完成后，再切换或离开当前页面。',
        };
      }
      if (dirtyRef.current) {
        return {
          canLeave: false,
          forceDiscard: () => {
            setTemplateDrawerOpen(false);
            setDefaultsDrawerOpen(false);
            setTemplateDrawerDirty(false);
            setDefaultsDrawerDirty(false);
          },
        };
      }
      return { canLeave: true };
    });
  }, [registerLeaveGuard]);

  const loadWorkspace = useCallback(async (productId: string, kind: LabelKind, resetQty: boolean) => {
    const seq = ++wsSeqRef.current;
    resolveSeqRef.current++;
    setResolvingBatch(false);
    setWsLoading(true);
    setWsError(null);
    if (resetQty) {
      setWorkspace(null);
      setQtyMap({});
      setPrintBatch(null);
    }
    try {
      const ws = await api.readProductWorkspace(productId, kind);
      if (wsSeqRef.current !== seq) return;
      setWorkspace(ws);
      mergeProductChoices([
        {
          id: ws.productId,
          styleCode: ws.productCode,
          name: ws.productName,
          systemCode: '',
          category: ws.categoryName,
          ...(ws.retailPrice ? { retailPrice: ws.retailPrice } : {}),
        },
      ]);
    } catch (err) {
      if (wsSeqRef.current === seq) {
        setWsError(err instanceof Error ? err.message : '加载商品规格失败');
      }
    } finally {
      if (wsSeqRef.current === seq) setWsLoading(false);
    }
  }, [api, mergeProductChoices]);

  useEffect(() => {
    if (!selectedProductId) {
      wsSeqRef.current++;
      resolveSeqRef.current++;
      prevProductIdRef.current = null;
      setWorkspace(null);
      setWsLoading(false);
      setWsError(null);
      setQtyMap({});
      setPrintBatch(null);
      setResolvingBatch(false);
      setTemplateDrawerOpen(false);
      setDeleteTemplateOpen(false);
      setPendingCareWidth('');
      setEditSession(null);
      pendingEditShaRef.current = null;
      return;
    }
    // 同款切换价格牌/洗水唛时保留已填张数，仅切换货号时清空
    const changedProduct = prevProductIdRef.current !== selectedProductId;
    prevProductIdRef.current = selectedProductId;
    if (changedProduct) {
      setPendingCareWidth('');
      setEditSession(null);
      pendingEditShaRef.current = null;
    }
    setDeleteTemplateOpen(false);
    void loadWorkspace(selectedProductId, labelKind, changedProduct);
  }, [selectedProductId, labelKind, loadWorkspace]);

  // Auto-sync BarTender saves: poll every 1.8s, debounce 1 poll so file write completes cleanly, then auto-upload
  const uploadBarTenderEdit = useCallback(async (sess: LabelBarTenderEditSession, bytesBase64: string, nextDiskSha: string) => {
    if (syncingEditRef.current) return;
    syncingEditRef.current = true;
    setSyncingEdit(true);
    try {
      const meta = await api.uploadTemplate({
        productId: sess.productId,
        labelKind: sess.labelKind,
        fileName: sess.fileName,
        careWidth: sess.careWidth ?? null,
        expectedTemplateId: sess.initialTemplateId,
        expectedSha256: sess.initialSha256,
        expectedVersion: sess.initialVersion,
        bytes: base64ToUint8(bytesBase64),
      });
      pendingEditShaRef.current = null;
      setEditSession(prev => (prev && prev.editId === sess.editId
        ? {
          ...prev,
          initialTemplateId: meta.id,
          initialSha256: meta.sha256,
          initialVersion: meta.version,
          lastSyncedSha256: nextDiskSha,
          syncError: null,
          changed: false,
        }
        : prev));
      notify(
        `检测到本地保存，「${meta.fileName}」已自动同步为 v${meta.version}，可直接打印${meta.detectedFields.warning ? ` · 提示：${meta.detectedFields.warning}` : ''}`,
        meta.detectedFields.warning ? 'warning' : 'success',
      );
      if (selectedProductIdRef.current === sess.productId && labelKindRef.current === sess.labelKind) {
        void loadWorkspace(sess.productId, sess.labelKind, false);
      }
      setTemplateReloadTick(t => t + 1);
    } catch (err) {
      pendingEditShaRef.current = null;
      const msg = err instanceof Error ? err.message : '自动同步模板失败';
      setEditSession(prev => (prev && prev.editId === sess.editId ? { ...prev, changed: true, syncError: msg } : prev));
      notify(`本地模板自动同步失败：${msg}`, 'warning');
    } finally {
      syncingEditRef.current = false;
      setSyncingEdit(false);
    }
  }, [api, loadWorkspace, notify]);

  const editSessionRef = useRef(editSession);
  editSessionRef.current = editSession;

  useEffect(() => {
    if (!editSession || !canManage || editSession.syncError) return;
    const currentEditId = editSession.editId;
    let cancelled = false;
    let timer: number | null = null;
    const schedule = () => { if (!cancelled) timer = window.setTimeout(() => void tick(), 1800); };
    const tick = async () => {
      const pre = editSessionRef.current;
      if (cancelled || !pre || pre.editId !== currentEditId || pre.syncError) return;
      if (syncingEditRef.current) { schedule(); return; }
      try {
        const res = await pollLabelBarTenderEdit(currentEditId);
        if (cancelled) return;
        const latest = editSessionRef.current;
        if (!latest || latest.editId !== currentEditId || latest.syncError || syncingEditRef.current) return;
        const diskSha = res.sha256 ?? '';
        if (!res.changed || !diskSha || diskSha === latest.lastSyncedSha256 || !res.bytesBase64) {
          pendingEditShaRef.current = null;
        } else if (pendingEditShaRef.current !== diskSha) {
          pendingEditShaRef.current = diskSha;
        } else {
          await uploadBarTenderEdit(latest, res.bytesBase64, diskSha);
        }
      } catch { /* ignore transient local bridge poll errors */ }
      schedule();
    };
    schedule();
    return () => { cancelled = true; if (timer !== null) window.clearTimeout(timer); };
  }, [editSession?.editId, editSession?.syncError, canManage, uploadBarTenderEdit]);

  const toPickerChoice = (item: LabelProductSearchItem): ProductChoice => ({
    id: item.productId,
    styleCode: item.productCode,
    name: item.productName,
    systemCode: '',
    category: item.categoryName,
    ...(item.seasonName ? { season: item.seasonName } : {}),
    ...(item.retailPrice ? { retailPrice: item.retailPrice } : {}),
  });

  const searchProductPage = useCallback(async (term: string, page: number, abortSignal: AbortSignal): Promise<UiProductSearchPageResult> => {
    const signal = AbortSignal.any([scope.signal, abortSignal]);
    let res = await api.searchProducts({ search: term, labelKind: labelKindRef.current, page, pageSize: 20 }, signal);
    if (signal.aborted) return { ids: [], hasMore: false };
    if (res.total === 0 && term !== term.toUpperCase()) {
      res = await api.searchProducts({ search: term.toUpperCase(), labelKind: labelKindRef.current, page, pageSize: 20 }, signal);
      if (signal.aborted) return { ids: [], hasMore: false };
    }
    mergeProductChoices(res.items.map(toPickerChoice));
    return {
      ids: res.items.map(it => it.productId),
      hasMore: page * 20 < res.total && res.items.length > 0,
      total: res.total,
    };
  }, [api, scope.signal, mergeProductChoices]);

  const readProductDetail = useCallback(async (id: string, abortSignal: AbortSignal): Promise<ProductChoice> => {
    const signal = AbortSignal.any([scope.signal, abortSignal]);
    const req = { parameters: { productId: id }, signal, identity: scope.identity, routeInstanceId: scope.routeInstanceId, entityId: id };
    try {
      const [basics, specs, images] = await Promise.all([
        productReader.readProductBasics(req),
        productReader.readProductSpecifications(req).catch(err => {
          if (err instanceof HttpQueryError && (err.kind === 'forbidden' || err.kind === 'unauthenticated')) throw err;
          return null;
        }),
        productReader.readProductImages(req).catch(err => {
          if (err instanceof HttpQueryError && (err.kind === 'forbidden' || err.kind === 'unauthenticated')) throw err;
          return null;
        }),
      ]);
      const code = basics?.code ?? '';
      const { flatUrls, groups } = groupRetouchedImages(code, images?.images);
      const attrs: Record<string, string> = {};
      if (showYear && basics?.yearLabel) attrs['年份'] = basics.yearLabel;
      if (basics?.thickness) attrs['厚薄'] = basics.thickness;
      if (basics?.collarPantsType) attrs['领型 / 裤型'] = basics.collarPantsType;
      return {
        id,
        styleCode: code,
        name: basics?.name ?? '',
        systemCode: basics?.systemCode ?? '',
        ...(basics?.categoryLabel ? { category: basics.categoryLabel } : {}),
        ...(basics?.retailPrice ? { retailPrice: basics.retailPrice } : {}),
        ...(basics?.seasonLabel ? { season: basics.seasonLabel } : {}),
        ...(showSupplier && basics?.supplierLabel ? { supplier: basics.supplierLabel } : {}),
        ...(specs?.colors?.length ? { colors: specs.colors.map(c => c.label) } : {}),
        ...(specs?.fits?.length ? { fit: specs.fits.map(f => f.label).join(' / ') } : {}),
        ...(flatUrls.length ? { photos: flatUrls } : {}),
        ...(groups.length ? { photoGroups: groups } : {}),
        ...(Object.keys(attrs).length ? { attributes: attrs } : {}),
      };
    } catch (err) {
      if (!signal.aborted && err instanceof HttpQueryError && (err.kind === 'forbidden' || err.kind === 'unauthenticated')) {
        session.onAccessFailure(err);
      }
      throw err;
    }
  }, [productReader, scope, session, showSupplier, showYear]);

  const pickerProducts = useMemo(() => [...productCache.values()], [productCache]);
  const summary = useMemo(() => computeMatrixSummary(workspace, labelKind, qtyMap), [workspace, labelKind, qtyMap]);
  const workspaceMatchesKind = Boolean(
    !wsLoading && workspace && workspace.productId === selectedProductId && workspace.labelKind === labelKind,
  );
  const activeTemplate = workspaceMatchesKind && workspace?.template?.labelKind === labelKind ? workspace.template : null;
  const bridgeReady = bridge.connected && (bridge.version ?? 0) >= 9 && bridge.bartenderReady === true;

  const productOverrideCount = useMemo(() => {
    if (!workspace) return 0;
    let cnt = 0;
    for (const fm of workspace.fitSizeMappings) {
      for (const item of fm.items) {
        if (item.overrideModel.trim() || item.overrideSpec.trim()) cnt++;
      }
    }
    return cnt;
  }, [workspace]);

  const effectiveCareWidth = labelKind === 'CARE_LABEL'
    ? (activeTemplate ? (activeTemplate.careWidth ?? '') : pendingCareWidth)
    : '';

  const careWidthChoices = useMemo<UiSelectChoice[]>(() => {
    const list: UiSelectChoice[] = [{ value: UNSET_CARE_WIDTH, label: '未标注' }];
    const extras = new Set<string>();
    if (effectiveCareWidth && !(CARE_WIDTH_OPTIONS as readonly string[]).includes(effectiveCareWidth)) extras.add(effectiveCareWidth);
    for (const w of extras) list.push({ value: w, label: w });
    for (const w of CARE_WIDTH_OPTIONS) list.push({ value: w, label: w });
    return list;
  }, [activeTemplate, effectiveCareWidth]);

  const handleUploadTemplate = async (file: File) => {
    if (!workspace || !canManage || !workspaceMatchesKind) return;
    const pid = workspace.productId;
    const kind = labelKindRef.current;
    const uploadCareWidth = kind === 'CARE_LABEL'
      ? (activeTemplate ? (activeTemplate.careWidth ?? null) : (pendingCareWidth || null))
      : null;
    setTemplateBusy(true);
    try {
      const meta = await api.uploadTemplate({
        productId: pid,
        labelKind: kind,
        fileName: file.name,
        careWidth: uploadCareWidth,
        bytes: await file.arrayBuffer(),
      });
      notify(
        `已上传「${meta.fileName}」(v${meta.version})${meta.detectedFields.warning ? ` · 提示：${meta.detectedFields.warning}` : ''}`,
        'success',
      );
      pendingEditShaRef.current = null;
      setEditSession(prev => (prev && prev.productId === pid && prev.labelKind === kind ? null : prev));
      if (selectedProductIdRef.current === pid && labelKindRef.current === kind) {
        if (kind === 'CARE_LABEL') setPendingCareWidth('');
        await loadWorkspace(pid, kind, false);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '上传模板失败', 'danger');
    } finally {
      setTemplateBusy(false);
    }
  };

  const handleChangeCareWidth = async (rawVal: string) => {
    const nextWidth = rawVal === UNSET_CARE_WIDTH ? '' : rawVal.trim();
    if (!workspace || !canManage || labelKind !== 'CARE_LABEL' || !workspaceMatchesKind) return;
    if (!activeTemplate) {
      setPendingCareWidth(nextWidth);
      return;
    }
    if (nextWidth === (activeTemplate.careWidth || '')) return;
    const pid = workspace.productId;
    const tpl = activeTemplate;
    setTemplateBusy(true);
    try {
      const dl = await api.downloadTemplateBytes(pid, 'CARE_LABEL');
      await api.uploadTemplate({
        productId: pid,
        labelKind: 'CARE_LABEL',
        fileName: tpl.fileName,
        careWidth: nextWidth || null,
        expectedTemplateId: tpl.id,
        expectedSha256: dl.sha256 ?? tpl.sha256,
        expectedVersion: tpl.version,
        bytes: dl.bytes,
      });
      notify(nextWidth ? `洗水唛宽度已更新为 ${nextWidth}` : '已清除洗水唛宽度标注', 'success');
      pendingEditShaRef.current = null;
      setEditSession(prev => (prev && prev.productId === pid && prev.labelKind === 'CARE_LABEL' ? null : prev));
      if (selectedProductIdRef.current === pid && labelKindRef.current === 'CARE_LABEL') {
        setPendingCareWidth('');
        await loadWorkspace(pid, 'CARE_LABEL', false);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新洗水唛宽度失败', 'danger');
    } finally {
      setTemplateBusy(false);
    }
  };

  const handleConfirmDeleteTemplate = async () => {
    if (!workspace || !activeTemplate || !canManage || !workspaceMatchesKind) return;
    const pid = workspace.productId;
    const kind = activeTemplate.labelKind;
    setDeleteTemplateOpen(false);
    setTemplateBusy(true);
    try {
      await api.deleteTemplate(pid, kind);
      notify(`已删除${kind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}模板`, 'success');
      pendingEditShaRef.current = null;
      setEditSession(prev => (prev && prev.productId === pid && prev.labelKind === kind ? null : prev));
      if (selectedProductIdRef.current === pid && labelKindRef.current === kind) {
        if (kind === 'CARE_LABEL') setPendingCareWidth('');
        await loadWorkspace(pid, kind, false);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '删除模板失败', 'danger');
    } finally {
      setTemplateBusy(false);
    }
  };

  const handleOpenTemplateInBarTender = useCallback(async (
    productId: string,
    kind: LabelKind,
    template: NonNullable<LabelProductWorkspace['template']>,
  ) => {
    const status = await probeLocalPrintBridge();
    setBridge(status);
    try {
      if (!status.connected || (status.version ?? 0) < 9 || !status.bartenderReady) {
        await downloadBtwFileToBrowser(api, productId, kind, template.fileName);
        notify(`未连接本机打印小助手，已直接下载「${template.fileName}」，改完后点击「重新上传」即可`, 'info');
        return;
      }
      const shaMap = await syncTemplatesToLocalBridge(api, [template]);
      const actualSha = shaMap.get(labelTemplateCacheKey(template)) ?? template.sha256;
      const opened = await openLabelInBarTender({ sha256: actualSha, fileName: template.fileName });
      pendingEditShaRef.current = null;
      setEditSession({
        editId: opened.editId,
        productId,
        labelKind: kind,
        fileName: template.fileName,
        careWidth: template.careWidth ?? null,
        initialTemplateId: template.id,
        initialSha256: opened.initialSha256,
        initialVersion: template.version,
        lastSyncedSha256: opened.initialSha256,
        syncError: null,
        changed: false,
      });
      notify(`已在 BarTender 中打开「${template.fileName}」，修改保存后将自动同步回 ERP`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : '打开 BarTender 失败', 'danger');
    }
  }, [api, notify]);

  const handleSyncEdited = useCallback(async () => {
    if (!editSession) return;
    try {
      const latest = await pollLabelBarTenderEdit(editSession.editId);
      if (!latest.changed || !latest.bytesBase64 || !latest.sha256) {
        setEditSession(prev => (prev && prev.editId === editSession.editId ? { ...prev, changed: false, syncError: null } : prev));
        notify('当前本地文件与上次同步一致，无需重复上传', 'info');
        return;
      }
      await uploadBarTenderEdit({ ...editSession, careWidth: editSession.careWidth ?? null }, latest.bytesBase64, latest.sha256);
    } catch (err) {
      notify(err instanceof Error ? err.message : '同步模板失败', 'danger');
    }
  }, [editSession, notify, uploadBarTenderEdit]);

  const handleBumpAllPlus2 = () => {
    if (!workspace) return;
    const res = bumpAllActiveQtyByTwo(summary.activeSkuSet, qtyMap);
    if (!res.ok) {
      notify(res.message, 'warning');
      return;
    }
    setQtyMap(res.next);
  };

  const handleResolveAndOpenModal = async () => {
    if (summary.hasInvalidQty) {
      setWsError('存在无效或超限打印张数，请修正后再打印');
      return;
    }
    if (summary.exceedsBatchLimit) {
      setWsError(`单次最多打印 ${MAX_PRINT_BATCH_SKUS} 个规格，请分批填写`);
      return;
    }
    if (summary.printableItems.length === 0) {
      notify('请先填写至少一个尺码的打印张数', 'warning');
      return;
    }
    const seq = ++resolveSeqRef.current;
    const reqProductId = selectedProductIdRef.current;
    const reqKind = labelKindRef.current;
    setResolvingBatch(true);
    setWsError(null);
    try {
      const res = await api.resolvePrintBatch({ labelKind: reqKind, items: summary.printableItems });
      if (resolveSeqRef.current === seq && selectedProductIdRef.current === reqProductId && labelKindRef.current === reqKind) {
        setPrintBatch({ res, items: summary.printableItems });
        if (workspace) {
          setRecentProducts(
            saveRecentLabelProduct(principal.accountId, {
              productId: workspace.productId,
              productCode: workspace.productCode,
              productName: workspace.productName,
              lastKind: reqKind,
            }),
          );
        }
      }
    } catch (err) {
      if (resolveSeqRef.current === seq && selectedProductIdRef.current === reqProductId && labelKindRef.current === reqKind) {
        setWsError(err instanceof Error ? err.message : '准备打印数据失败');
      }
    } finally {
      if (resolveSeqRef.current === seq) setResolvingBatch(false);
    }
  };

  // Keyboard navigation & horizontal overflow cue across matrix
  const matrixRef = useRef<HTMLTableElement | null>(null);
  const matrixScrollRef = useRef<HTMLDivElement | null>(null);
  const [matrixScrollState, setMatrixScrollState] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });

  const syncMatrixScrollState = useCallback(() => {
    const el = matrixScrollRef.current;
    if (!el) {
      setMatrixScrollState({ left: false, right: false });
      return;
    }
    const left = el.scrollLeft > 2;
    const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 2;
    setMatrixScrollState(prev => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    syncMatrixScrollState();
    const el = matrixScrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncMatrixScrollState);
    ro.observe(el);
    return () => ro.disconnect();
  }, [workspace, labelKind, syncMatrixScrollState]);
  const handleMatrixKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, rowIdx: number, colIdx: number) => {
    if (!['Enter', 'ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
    const table = matrixRef.current;
    if (!table) return;
    const inputs = Array.from(table.querySelectorAll<HTMLInputElement>('input[data-lbl-r]:not(:disabled)'));
    const curIdx = inputs.indexOf(e.currentTarget);
    if (curIdx < 0) return;

    let target: HTMLInputElement | undefined;
    if (e.key === 'Enter' || e.key === 'ArrowRight') {
      target = inputs[curIdx + 1];
    } else if (e.key === 'ArrowLeft') {
      target = inputs[curIdx - 1];
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      const sameCol = inputs.find(el => Number(el.dataset.lblR) === rowIdx + dir && Number(el.dataset.lblC) === colIdx);
      target = sameCol ?? inputs.find(el => Number(el.dataset.lblR) === rowIdx + dir);
    }
    if (target) {
      e.preventDefault();
      target.focus();
      target.select();
    }
  };

  const printDisabledReason = summary.hasInvalidQty
    ? '存在无效或超限打印张数，请先修正'
    : summary.exceedsBatchLimit
      ? `单次最多打印 ${MAX_PRINT_BATCH_SKUS} 个规格，请分批填数`
      : !activeTemplate
        ? `当前商品尚未上传${labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}模板`
        : summary.totalSelectedQty === 0
          ? '请先在上方表格中填写打印张数'
          : undefined;

  const hasAnyQtyInput = Object.values(qtyMap).some(v => v.trim() !== '');

  return (
    <UiListPage className="lbl-page">
      <UiPageHeader
        title="标签打印"
        actions={
          <div className="lbl-header-actions">
            {canManage ? (
              <UiButton type="secondary" disabled={isPrinting} onClick={() => setDefaultsDrawerOpen(true)}>
                尺码组默认号型
              </UiButton>
            ) : null}
            <LabelHelperCapsuleV2 bridge={bridge} onBridgeChange={setBridge} onNotify={notify} />
          </div>
        }
      />

      {(toast || (editSession?.syncError && canManage)) ? (
        <div className="lbl-alerts-stack">
          {editSession?.syncError && canManage ? (
            <UiAlertBar
              tone="warning"
              label="自动同步暂停"
              actions={
                <>
                  <UiButton type="text" disabled={syncingEdit} onClick={() => { pendingEditShaRef.current = null; setEditSession(null); }}>关闭</UiButton>
                  <UiButton type="primary" loading={syncingEdit} onClick={() => void handleSyncEdited()}>
                    {syncingEdit ? '同步中…' : '重试同步'}
                  </UiButton>
                </>
              }
            >
              检测到你在 BarTender 修改了「{editSession.fileName}」，但自动回传失败：{editSession.syncError}
            </UiAlertBar>
          ) : null}
          {toast ? (
            <UiAlertBar
              tone={toast.tone}
              label={toast.tone === 'danger' ? '错误' : toast.tone === 'warning' ? '提示' : toast.tone === 'success' ? '完成' : '提示'}
              onClose={() => setToast(null)}
            >
              {toast.message}
            </UiAlertBar>
          ) : null}
        </div>
      ) : null}

      <section className="lbl-query-region" aria-label="商品与标签类型选择">
        <div className="lbl-query-left">
          <div className="lbl-query-field lbl-query-field--product">
            <label className="lbl-query-label" htmlFor="lbl-v2-product-picker">商品款号 / 品名</label>
            <UiProductPicker
              id="lbl-v2-product-picker"
              mode="single"
              products={pickerProducts}
              value={selectedProductId ? [selectedProductId] : []}
              historyKey={`v2:label-printing:${principal.accountId}`}
              placeholder="输入款号或商品名称搜索…"
              disabled={isPrinting || templateBusy}
              searchPage={searchProductPage}
              readDetail={readProductDetail}
              onChange={ids => handleSelectProduct(ids[0] ?? null)}
            />
          </div>

          <div className="lbl-query-field">
            <span className="lbl-query-label">标签类型</span>
            <UiSegmented
              items={KIND_SEG_ITEMS}
              value={labelKind}
              disabled={isPrinting || templateBusy}
              ariaLabel="标签类型"
              className="lbl-kind-seg"
              onChange={handleSwitchLabelKind}
            />
          </div>
        </div>

        {workspace ? (
          <div className="lbl-query-right">
            <UiButton
              type="secondary"
              disabled={resolvingBatch || isPrinting || summary.hasInvalidQty || workspace.rows.length === 0}
              onClick={handleBumpAllPlus2}
            >
              全尺码 +2
            </UiButton>
            <UiButton
              type="secondary"
              disabled={resolvingBatch || isPrinting || !hasAnyQtyInput}
              onClick={() => setQtyMap({})}
            >
              清空
            </UiButton>
            <span className="lbl-toolbar-sep" aria-hidden="true" />
            <UiButton
              type="secondary"
              disabled={isPrinting}
              onClick={() => setTemplateDrawerOpen(true)}
            >
              {productOverrideCount > 0 ? `特例配置 · ${productOverrideCount}` : '特例配置'}
            </UiButton>
          </div>
        ) : null}
      </section>

      <div className="lbl-body">
        {wsError ? (
          <div className="lbl-alerts-stack">
            <UiAlertBar
              tone="danger"
              label="加载异常"
              actions={selectedProductId ? <UiButton type="text" onClick={() => void loadWorkspace(selectedProductId, labelKind, false)}>重试</UiButton> : null}
              onClose={() => setWsError(null)}
            >
              {wsError}
            </UiAlertBar>
          </div>
        ) : null}

        {!selectedProductId ? (
          <>
            <div className="lbl-empty-wrap">
              <div className="lbl-empty-card">
                <div className="lbl-empty-head">
                  <h2>选择商品，开始打印{labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}</h2>
                  <p>在上方搜索商品款号即可一屏填数出纸；调拨单、进货单、销货单详情页也支持整单或单行直接打标。</p>
                </div>
                <div className="lbl-steps-grid">
                  <div className="lbl-step-box">
                    <span className="lbl-step-num">01</span>
                    <strong>选款与标签类型</strong>
                    <span>搜索款号并切换价格牌或洗水唛，同款切换会自动保留已填张数。</span>
                  </div>
                  <div className="lbl-step-box">
                    <span className="lbl-step-num">02</span>
                    <strong>填好各尺码张数</strong>
                    <span>逐码填数或一键全尺码加量，缺主条码的价格牌会自动标明防误打。</span>
                  </div>
                  <div className="lbl-step-box">
                    <span className="lbl-step-num">03</span>
                    <strong>核对样张并出纸</strong>
                    <span>出纸前先核对实物样张与条码，支持按洗水唛宽度分批出纸。</span>
                  </div>
                </div>

                {recentProducts.length > 0 ? (
                  <div className="lbl-recent-section">
                    <div className="lbl-recent-title">最近打标过的款号（点击直接打开）</div>
                    <div className="lbl-recent-list">
                      {recentProducts.map(item => (
                        <button
                          key={item.productId}
                          type="button"
                          className="lbl-recent-btn"
                          onClick={() => {
                            mergeProductChoices([
                              { id: item.productId, styleCode: item.productCode, name: item.productName, systemCode: '' },
                            ]);
                            handleSelectProduct(item.productId);
                          }}
                        >
                          <div className="lbl-recent-main">
                            <span className="lbl-recent-code">{item.productCode}</span>
                            <span className="lbl-recent-name">{item.productName}</span>
                          </div>
                          <span className="lbl-recent-kind">{item.lastKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
            <footer className="lbl-footer-bar">
              <span className="lbl-footer-hint">请先在上方搜索并选择商品款号</span>
            </footer>
          </>
        ) : wsLoading && !workspace ? (
          <div className="lbl-skel-wrap" role="status" aria-busy="true" aria-label="正在加载商品尺码矩阵">
            <div className="lbl-skel-row">
              <span className="nj-skeleton" style={{ width: 120, height: 18 }} />
              <span className="nj-skeleton" style={{ width: 220, height: 18 }} />
              <span className="nj-skeleton" style={{ width: 140, height: 22 }} />
            </div>
            <span className="nj-skeleton" style={{ width: '100%', height: 36 }} />
            <span className="nj-skeleton" style={{ width: '100%', height: 52 }} />
            <span className="nj-skeleton" style={{ width: '100%', height: 52 }} />
            <span className="nj-skeleton" style={{ width: '100%', height: 52 }} />
          </div>
        ) : workspace ? (
          <>
            <input
              ref={templateFileRef}
              type="file"
              accept=".btw"
              hidden
              onChange={e => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void handleUploadTemplate(f);
              }}
            />

            <div className="lbl-status-strip">
              <div className="lbl-status-info">
                {wsLoading ? (
                  <UiStatusTag tone="neutral" label={`正在切换${labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}模板…`} />
                ) : !workspaceMatchesKind ? (
                  <>
                    <UiStatusTag tone="danger" label={`未能加载${labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}模板`} />
                    <span className="lbl-meta-text">请点击上方「重试」确认线上模板状态后再操作</span>
                  </>
                ) : activeTemplate ? (
                  <>
                    <UiStatusTag
                      tone="success"
                      label={`已上传${labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'} v${activeTemplate.version}${activeTemplate.careWidth ? ` · ${activeTemplate.careWidth}` : ''}`}
                    />
                    <span className="lbl-meta-text lbl-status-file" title={`${activeTemplate.fileName} · ${activeTemplate.updatedAt.slice(0, 16).replace('T', ' ')}（${activeTemplate.updatedByName}）`}>
                      {activeTemplate.fileName} · {activeTemplate.updatedAt.slice(0, 16).replace('T', ' ')}（{activeTemplate.updatedByName}）
                    </span>
                  </>
                ) : (
                  <>
                    <UiStatusTag tone="warning" label={`未上传${labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}模板`} />
                    <span className="lbl-meta-text">
                      {canManage ? '请直接点击右侧上传 .btw 模板后再打印' : '请联系仓库或管理员上传 .btw 模板'}
                    </span>
                  </>
                )}
                {matrixScrollState.right ? (
                  <span className="lbl-scroll-hint">共 {workspace.sizes.length} 码 · 向右滑动查看全部 →</span>
                ) : null}
              </div>

              <div className="lbl-status-actions">
                {activeTemplate && canManage ? (
                  <UiButton
                    type="secondary"
                    status="danger"
                    disabled={isPrinting || templateBusy}
                    onClick={() => setDeleteTemplateOpen(true)}
                  >
                    删除
                  </UiButton>
                ) : null}
                {labelKind === 'CARE_LABEL' && canManage && workspaceMatchesKind ? (
                  <span className="lbl-inline-field">
                    <span>带宽</span>
                    <UiSelect
                      value={effectiveCareWidth || UNSET_CARE_WIDTH}
                      choices={careWidthChoices}
                      showSearch={false}
                      placeholder="选择带宽"
                      ariaLabel="洗水唛宽度"
                      className="lbl-care-width-select lbl-form-select"
                      disabled={isPrinting || templateBusy}
                      onChange={val => void handleChangeCareWidth(val)}
                    />
                  </span>
                ) : null}
                {activeTemplate ? (
                  <>
                    <UiButton
                      type="secondary"
                      disabled={isPrinting || templateBusy}
                      title={bridgeReady ? '在 BarTender 中打开，保存后自动同步回 ERP' : '下载 .btw 模板到本地'}
                      onClick={() => void handleOpenTemplateInBarTender(workspace.productId, labelKind, activeTemplate)}
                    >
                      打开模板
                    </UiButton>
                    {canManage ? (
                      <UiButton
                        type="secondary"
                        loading={templateBusy}
                        disabled={isPrinting || templateBusy}
                        onClick={() => templateFileRef.current?.click()}
                      >
                        {templateBusy ? '上传中…' : '重新上传'}
                      </UiButton>
                    ) : null}
                  </>
                ) : workspaceMatchesKind && canManage ? (
                  <UiButton
                    type="secondary"
                    loading={templateBusy}
                    disabled={isPrinting || templateBusy}
                    onClick={() => templateFileRef.current?.click()}
                  >
                    {templateBusy ? '上传中…' : '上传模板'}
                  </UiButton>
                ) : null}
                <span className="lbl-toolbar-sep" aria-hidden="true" />
                <UiButton
                  type="primary"
                  loading={resolvingBatch}
                  disabled={Boolean(printDisabledReason) || resolvingBatch || isPrinting || templateBusy}
                  title={printDisabledReason}
                  onClick={() => void handleResolveAndOpenModal()}
                >
                  {resolvingBatch ? '准备中…' : `打印${labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}`}
                </UiButton>
              </div>
            </div>

            {activeTemplate?.detectedFields.warning ? (
              <div className="lbl-inline-warn-wrap">
                <UiAlertBar tone="warning" label="模板检查提示">
                  {activeTemplate.detectedFields.warning}
                </UiAlertBar>
              </div>
            ) : null}

            <div className="lbl-matrix-stage">
              <div
                ref={matrixScrollRef}
                className={`lbl-matrix-surface${matrixScrollState.left ? ' has-scroll-left' : ''}${matrixScrollState.right ? ' has-scroll-right' : ''}`}
                role="region"
                aria-label="尺码填数矩阵"
                onScroll={syncMatrixScrollState}
              >
                <table className="lbl-matrix-table" ref={matrixRef}>
                <thead>
                  <tr>
                    <th className="lbl-col-color">颜色</th>
                    <th className="lbl-col-fit">版型</th>
                    {workspace.sizes.map(sz => (
                      <th key={sz.sizeId} className="lbl-col-size">{sz.sizeName}</th>
                    ))}
                    <th className="lbl-col-subtotal">小计</th>
                  </tr>
                </thead>
                <tbody>
                  {workspace.rows.length === 0 ? (
                    <tr>
                      <td colSpan={3 + workspace.sizes.length} style={{ padding: '36px 16px', color: 'var(--nj-color-text-muted)' }}>
                        该商品暂无已启用的 SKU 规格
                      </td>
                    </tr>
                  ) : workspace.rows.map((row, rowIdx) => {
                    const cellBySize = new Map(row.cells.map(c => [c.sizeId, c]));
                    let rowSum = 0;
                    for (const sz of workspace.sizes) {
                      const c = cellBySize.get(sz.sizeId);
                      if (!c || (labelKind === 'PRICE_TAG' && !c.mainBarcode)) continue;
                      const t = (qtyMap[c.skuId] ?? '').trim();
                      if (/^[0-9]+$/.test(t) && Number(t) <= 1_000_000) rowSum += Number(t);
                    }
                    return (
                      <tr key={`${row.colorId}-${row.fitId}`}>
                        <td className="lbl-col-color"><strong>{row.colorName}</strong></td>
                        <td className="lbl-col-fit" style={{ color: 'var(--nj-color-text-secondary)' }}>{row.fitName}</td>
                        {workspace.sizes.map((sz, colIdx) => {
                          const cell = cellBySize.get(sz.sizeId);
                          if (!cell) return <td key={sz.sizeId} className="lbl-meta-text">—</td>;
                          const missingBc = labelKind === 'PRICE_TAG' && !cell.mainBarcode;
                          const val = qtyMap[cell.skuId] ?? '';
                          const valid = isValidQtyText(val);
                          const numVal = valid && val.trim() ? Number(val.trim()) : 0;
                          const sizeText = formatLabelSizeText(cell.offlineModel, cell.offlineSpec, sz.sizeName);
                          return (
                            <td key={sz.sizeId}>
                              <div className="lbl-cell-box">
                                {missingBc ? (
                                  <span
                                    className="lbl-missing-bc-pill"
                                    title="该尺码缺少主条码，无法打印价格牌；切至洗水唛可正常打印，或先在商品信息维护主条码"
                                  >
                                    缺主条码
                                  </span>
                                ) : (
                                  <input
                                    type="text"
                                    inputMode="numeric"
                                    data-lbl-r={rowIdx}
                                    data-lbl-c={colIdx}
                                    aria-label={`${row.colorName} ${row.fitName} ${sz.sizeName} 张数`}
                                    className={`lbl-qty-input${!valid ? ' is-invalid' : numVal > 0 ? ' is-filled' : ''}`}
                                    disabled={resolvingBatch || isPrinting}
                                    value={val}
                                    onKeyDown={e => handleMatrixKeyDown(e, rowIdx, colIdx)}
                                    onChange={e => setQtyMap(prev => ({ ...prev, [cell.skuId]: e.target.value }))}
                                  />
                                )}
                                <span className="lbl-cell-model" title={sizeText}>{sizeText}</span>
                              </div>
                            </td>
                          );
                        })}
                        <td className={`lbl-col-subtotal${rowSum === 0 ? ' lbl-row-sum-zero' : ''}`}>{rowSum}</td>
                      </tr>
                    );
                  })}
                </tbody>
                </table>
              </div>
            </div>

            <footer className="lbl-footer-bar">
              <div className="lbl-footer-left">
                <span className="lbl-total-summary">
                  已选 <strong>{summary.selectedSkuCount}</strong> 个规格，合计 <strong>{summary.totalSelectedQty}</strong> 张
                </span>
                {summary.skippedWithQtyCount > 0 ? (
                  <span className="lbl-footer-warn">
                    已自动跳过 {summary.skippedWithQtyCount} 个缺主条码尺码（切回洗水唛仍可打）
                  </span>
                ) : null}
                {summary.hasInvalidQty ? (
                  <span className="lbl-footer-error">存在无效或超限数量（需为 0~1,000,000 整数）</span>
                ) : null}
                {summary.exceedsBatchLimit ? (
                  <span className="lbl-footer-error">
                    单次最多打印 {MAX_PRINT_BATCH_SKUS} 个规格（当前 {summary.selectedSkuCount} 个），请分批填数
                  </span>
                ) : null}
              </div>

              <div className="lbl-footer-right">
                <span className="lbl-footer-hint">
                  {printDisabledReason && !summary.hasInvalidQty && !summary.exceedsBatchLimit
                    ? printDisabledReason
                    : `填完张数后直接点击上方右侧「打印${labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}」即可核对出纸`}
                </span>
              </div>
            </footer>
          </>
        ) : null}
      </div>

      <ProductTemplateDrawerV2
        visible={templateDrawerOpen}
        productId={selectedProductId}
        api={api}
        canManageTemplates={canManage}
        reloadTick={templateReloadTick}
        onDataChanged={pid => {
          if (selectedProductIdRef.current === pid) {
            void loadWorkspace(pid, labelKindRef.current, false);
          }
        }}
        onNotify={notify}
        onDirtyChange={setTemplateDrawerDirty}
        onClose={() => setTemplateDrawerOpen(false)}
      />

      <UiModal
        visible={Boolean(deleteTemplateOpen && workspace && activeTemplate)}
        title="确认删除模板"
        width={420}
        onCancel={() => setDeleteTemplateOpen(false)}
        footer={
          <>
            <UiButton onClick={() => setDeleteTemplateOpen(false)}>取消</UiButton>
            <UiButton type="primary" status="danger" onClick={() => void handleConfirmDeleteTemplate()}>
              确认删除
            </UiButton>
          </>
        }
      >
        {workspace && activeTemplate ? (
          <p style={{ margin: 0, lineHeight: 1.6 }}>
            确认删除 <strong>{workspace.productCode}</strong> 的
            {activeTemplate.labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}模板吗？删除后需重新上传 .btw 模板才能打印该类标签。
          </p>
        ) : null}
      </UiModal>

      <SizeDefaultsDrawerV2
        visible={defaultsDrawerOpen}
        api={api}
        canManageTemplates={canManage}
        onSaved={() => {
          if (selectedProductIdRef.current) {
            void loadWorkspace(selectedProductIdRef.current, labelKindRef.current, false);
            setTemplateReloadTick(t => t + 1);
          }
        }}
        onNotify={notify}
        onDirtyChange={setDefaultsDrawerDirty}
        onClose={() => setDefaultsDrawerOpen(false)}
      />

      {printBatch ? (
        <LabelPrintModalV2
          api={api}
          batch={printBatch.res}
          requestedItems={printBatch.items}
          canManageTemplates={canManage}
          onPrintingChange={setIsPrinting}
          onClose={() => setPrintBatch(null)}
          onPrinted={cnt => notify(`已发送 ${cnt} 张标签到打印机`, 'success')}
          onQuantityChange={(skuId, qty) => setQtyMap(prev => ({ ...prev, [skuId]: qty > 0 ? String(qty) : '' }))}
          onTemplateSynced={() => {
            if (selectedProductIdRef.current) {
              void loadWorkspace(selectedProductIdRef.current, labelKindRef.current, false);
              setTemplateReloadTick(t => t + 1);
            }
          }}
        />
      ) : null}
    </UiListPage>
  );
}
