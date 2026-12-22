import { useEffect, useMemo, useRef, useState } from 'react';
import {
  checkLabelBridgeCompletedJobs,
  downloadLocalPrintHelper,
  isLocalPrintHelperOutdated,
  openLabelInBarTender,
  openLocalPrinterPreferences,
  pollLabelBarTenderEdit,
  previewLabelViaBridge,
  printLabelsViaBridge,
  probeLocalPrintBridge,
  selfUpdateLocalPrintHelper,
  type LocalPrintBridgeStatus,
} from '../../../components/local-print-bridge.ts';
import {
  base64ToUint8,
  downloadBtwFileToBrowser,
  formatLabelSizeText,
  labelTemplateCacheKey,
  pickPreferredLabelPrinter,
  savePreferredLabelPrinter,
  setLabelPrintActive,
  syncTemplatesToLocalBridge,
  type LabelApiClient,
  type LabelPrintBatchResult,
} from '../../../labels/api.ts';
import {
  UiAlertBar,
  UiButton,
  UiDescriptions,
  UiModal,
  UiSelect,
  UiStatusTag,
  type UiSelectChoice,
} from '../../ui/index.ts';
import { MAX_LABEL_QTY, sortLabelPrintBatchItems } from './labels-core.ts';

export interface LabelPrintModalV2Props {
  readonly api: LabelApiClient;
  readonly batch: LabelPrintBatchResult;
  readonly requestedItems?: readonly { readonly skuId: string; readonly quantity: number }[];
  readonly title?: string;
  readonly sessionScope?: string;
  readonly canManageTemplates?: boolean;
  readonly onClose: () => void;
  readonly onPrinted?: (printedCount: number) => void;
  readonly onTemplateSynced?: () => void;
  readonly onPrintingChange?: (printing: boolean) => void;
  readonly onQuantityChange?: (skuId: string, quantity: number) => void;
}

export function LabelPrintModalV2(p: LabelPrintModalV2Props) {
  const { api, batch, onClose, onPrinted, onTemplateSynced, onQuantityChange } = p;
  const [requestedItemsState, setRequestedItemsState] = useState<readonly { readonly skuId: string; readonly quantity: number }[]>(() =>
    p.requestedItems && p.requestedItems.length > 0
      ? p.requestedItems
      : batch.readyItems.map(it => ({ skuId: it.skuId, quantity: it.quantity })),
  );
  const [curBatch, setCurBatch] = useState<LabelPrintBatchResult>(() => ({
    ...batch,
    readyItems: sortLabelPrintBatchItems(batch.readyItems, p.requestedItems),
  }));
  const [qtyInputs, setQtyInputs] = useState<Readonly<Record<string, string>>>(() => {
    const init: Record<string, string> = {};
    for (const it of batch.readyItems) init[it.skuId] = String(it.quantity);
    return init;
  });

  const isPrice = curBatch.labelKind === 'PRICE_TAG';
  const kindLabel = isPrice ? '价格牌' : '洗水唛';
  const [bridge, setBridge] = useState<LocalPrintBridgeStatus>({ connected: false, printers: [] });
  const [probing, setProbing] = useState(true);
  const [updatingHelper, setUpdatingHelper] = useState(false);
  const [printerName, setPrinterName] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [activeWidthGroup, setActiveWidthGroup] = useState('ALL');
  const [previewPng, setPreviewPng] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [openingPrefs, setOpeningPrefs] = useState(false);
  const [confirmCloseUncertain, setConfirmCloseUncertain] = useState(false);

  const computeStorageKey = (items: readonly { readonly skuId: string; readonly quantity: number }[]) => {
    const routeScope = typeof window !== 'undefined' ? window.location.hash : '';
    return `naijue_lbl_batch:${routeScope}:${p.sessionScope ?? ''}:${batch.labelKind}:${p.title ?? 'manual'}:${items.map(it => `${it.skuId}=${it.quantity}`).sort().join(',')}`;
  };
  const storageKeyRef = useRef<string>(computeStorageKey(requestedItemsState));

  const loadSavedSession = () => {
    try {
      const raw = sessionStorage.getItem(storageKeyRef.current);
      if (raw) {
        const parsed = JSON.parse(raw) as { id?: string; counts?: Record<string, number>; attempted?: Record<string, string[]> };
        if (typeof parsed.id === 'string' && parsed.id) {
          return {
            id: parsed.id,
            counts: parsed.counts && typeof parsed.counts === 'object' ? parsed.counts : {},
            attempted: parsed.attempted && typeof parsed.attempted === 'object' ? parsed.attempted : {},
          };
        }
      }
    } catch { /* ignore */ }
    return {
      id: `lbl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      counts: {} as Record<string, number>,
      attempted: {} as Record<string, string[]>,
    };
  };

  const [savedInit] = useState(loadSavedSession);
  const [batchSessionId, setBatchSessionId] = useState(savedInit.id);
  const [printing, setPrinting] = useState(false);
  const printAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    printAbortRef.current?.abort();
    p.onPrintingChange?.(false);
  }, []);

  useEffect(() => {
    p.onPrintingChange?.(printing);
    if (!printing) return;
    setLabelPrintActive(true);
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      setLabelPrintActive(false);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [printing]);

  const attemptedJobsRef = useRef<Map<string, string[]>>(new Map(Object.entries(savedInit.attempted)));
  const [printProgress, setPrintProgress] = useState<string | null>(null);
  const [printedCounts, setPrintedCounts] = useState<Readonly<Record<string, number>>>(() => savedInit.counts);

  const remQtyFor = (skuId: string, total: number, counts: Readonly<Record<string, number>> = printedCounts) =>
    Math.max(0, total - Math.max(0, counts[skuId] ?? 0));

  const persistSession = (
    id: string,
    counts: Readonly<Record<string, number>>,
    reqItems: readonly { readonly skuId: string; readonly quantity: number }[] = requestedItemsState,
  ) => {
    const hasProgress = Object.values(counts).some(v => v > 0) || attemptedJobsRef.current.size > 0;
    if (!hasProgress) {
      try { sessionStorage.removeItem(storageKeyRef.current); } catch { /* ignore */ }
      return;
    }
    if (reqItems.length > 0 && reqItems.every(it => remQtyFor(it.skuId, it.quantity, counts) === 0)) {
      try { sessionStorage.removeItem(storageKeyRef.current); } catch { /* ignore */ }
      return;
    }
    try {
      sessionStorage.setItem(
        storageKeyRef.current,
        JSON.stringify({ id, counts, attempted: Object.fromEntries(attemptedJobsRef.current.entries()) }),
      );
    } catch { /* ignore */ }
  };

  const [uncertainSkuIds, setUncertainSkuIds] = useState<readonly string[]>([]);
  const [uncertainConfirmed, setUncertainConfirmed] = useState<Record<string, string>>({});

  const resolveUncertainSession = () => {
    const nextCounts: Record<string, number> = { ...printedCounts };
    for (const skuId of uncertainSkuIds) {
      const target = requestedItemsState.find(x => x.skuId === skuId)?.quantity ?? 0;
      const maxAdd = remQtyFor(skuId, target, nextCounts);
      const raw = (uncertainConfirmed[skuId] ?? '0').trim();
      if (!/^[0-9]+$/.test(raw) || Number(raw) > maxAdd) {
        setErrorMsg(`请输入 0 ~ ${maxAdd} 之间的整数已出张数`);
        return;
      }
      nextCounts[skuId] = (nextCounts[skuId] ?? 0) + Number(raw);
      attemptedJobsRef.current.delete(skuId);
    }
    const id = `lbl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setBatchSessionId(id);
    setPrintedCounts(nextCounts);
    persistSession(id, nextCounts);
    setErrorMsg(null);
    setUncertainSkuIds([]);
    setUncertainConfirmed({});
  };

  const [staleDetected, setStaleDetected] = useState(false);
  const [refreshingStale, setRefreshingStale] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [editSession, setEditSession] = useState<{
    editId: string;
    productId: string;
    fileName: string;
    initialTemplateId: string;
    initialSha256: string;
    initialVersion: number;
    changed: boolean;
    bytesBase64?: string;
  } | null>(null);
  const [syncingEdit, setSyncingEdit] = useState(false);

  const effectiveItems = curBatch.readyItems;
  const showProductCol = useMemo(
    () => new Set(effectiveItems.map(it => it.productId)).size > 1,
    [effectiveItems],
  );
  const singleProductSummary = !showProductCol && effectiveItems[0]
    ? `${effectiveItems[0].productCode} ${effectiveItems[0].productName}`
    : null;

  const widthGroups = useMemo(() => {
    if (isPrice) return [];
    const map = new Map<string, { total: number; remaining: number }>();
    for (const it of effectiveItems) {
      const k = it.template.careWidth || '未标注宽度';
      const cur = map.get(k) ?? { total: 0, remaining: 0 };
      cur.total += it.quantity;
      cur.remaining += remQtyFor(it.skuId, it.quantity);
      map.set(k, cur);
    }
    return [...map.entries()].map(([width, stat]) => ({ width, ...stat }));
  }, [effectiveItems, isPrice, printedCounts]);

  const selectedWidthGroup = useMemo(
    () => (widthGroups.length <= 1
      ? 'ALL'
      : (widthGroups.some(g => g.width === activeWidthGroup) ? activeWidthGroup : widthGroups[0]!.width)),
    [widthGroups, activeWidthGroup],
  );

  const visibleItems = useMemo(() => {
    if (isPrice || widthGroups.length <= 1) return effectiveItems;
    return effectiveItems.filter(it => (it.template.careWidth || '未标注宽度') === selectedWidthGroup);
  }, [effectiveItems, isPrice, widthGroups, selectedWidthGroup]);

  const remainingItems = useMemo(
    () => visibleItems.filter(it => remQtyFor(it.skuId, it.quantity) > 0),
    [visibleItems, printedCounts],
  );
  const totalQty = useMemo(
    () => remainingItems.reduce((sum, it) => sum + remQtyFor(it.skuId, it.quantity), 0),
    [remainingItems, printedCounts],
  );
  const visibleTotalQty = useMemo(
    () => visibleItems.reduce((sum, it) => sum + it.quantity, 0),
    [visibleItems],
  );
  const selectedItem = visibleItems[selectedIdx] ?? visibleItems[0] ?? null;
  const bridgeReady = bridge.connected && (bridge.version ?? 0) >= 9 && bridge.bartenderReady === true;

  const hasAnyPrintProgress = Object.values(printedCounts).some(v => v > 0) || attemptedJobsRef.current.size > 0;
  const allVisibleCompleted = visibleItems.length > 0 && remainingItems.length === 0 && uncertainSkuIds.length === 0 && visibleTotalQty > 0;
  const allRequestedCompleted =
    requestedItemsState.length > 0
    && uncertainSkuIds.length === 0
    && attemptedJobsRef.current.size === 0
    && requestedItemsState.every(it => remQtyFor(it.skuId, it.quantity) === 0);
  const hasUnfinishedProgress = hasAnyPrintProgress && !allRequestedCompleted;

  const isValidRowQty = (skuId: string, raw: string) => {
    const t = raw.trim();
    if (!/^[0-9]+$/.test(t)) return false;
    const n = Number(t);
    const min = allRequestedCompleted ? 0 : Math.max(0, printedCounts[skuId] ?? 0);
    return Number.isSafeInteger(n) && n >= min && n <= MAX_LABEL_QTY;
  };

  const canEditQty = Boolean(onQuantityChange) && !printing && !syncingEdit && !refreshingStale && uncertainSkuIds.length === 0 && !hasUnfinishedProgress;
  const hasInvalidModalQty = useMemo(
    () => canEditQty && effectiveItems.some(it => !isValidRowQty(it.skuId, qtyInputs[it.skuId] ?? String(it.quantity))),
    [canEditQty, effectiveItems, qtyInputs, printedCounts, allRequestedCompleted],
  );

  const handleRowQtyInput = (skuId: string, raw: string) => {
    if (!canEditQty) return;
    if (allRequestedCompleted && Object.keys(printedCounts).length > 0) {
      setPrintedCounts({});
      setBatchSessionId(`lbl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    }
    setQtyInputs(prev => ({ ...prev, [skuId]: raw }));
    setErrorMsg(null);
    if (!isValidRowQty(skuId, raw)) return;
    const nextQty = Number(raw.trim());
    const nextReq = requestedItemsState.some(it => it.skuId === skuId)
      ? requestedItemsState.map(it => (it.skuId === skuId ? { ...it, quantity: nextQty } : it))
      : [...requestedItemsState, { skuId, quantity: nextQty }];
    setCurBatch(prev => ({
      ...prev,
      readyItems: prev.readyItems.map(it => (it.skuId === skuId ? { ...it, quantity: nextQty } : it)),
    }));
    setRequestedItemsState(nextReq);
    onQuantityChange?.(skuId, nextQty);
  };

  const applyBridgeStatus = (st: LocalPrintBridgeStatus) => {
    setBridge(st);
    if (st.connected && st.printers.length > 0) {
      setPrinterName(prev => (prev && st.printers.some(x => x.name === prev) ? prev : pickPreferredLabelPrinter(st.printers, batch.labelKind)));
    }
  };

  const refreshBridge = async () => {
    setProbing(true);
    try {
      const st = await probeLocalPrintBridge();
      applyBridgeStatus(st);
    } finally {
      setProbing(false);
    }
  };

  const handleSelfUpdateHelper = () => {
    setUpdatingHelper(true);
    setErrorMsg(null);
    setPreviewError(null);
    setSuccessMsg(null);
    void selfUpdateLocalPrintHelper(bridge)
      .then(st => {
        applyBridgeStatus(st);
        setSuccessMsg(`本机小助手已在线升级至 v${st.version ?? ''} 并自动重启`);
      })
      .catch(err => setErrorMsg(err instanceof Error ? err.message : '在线升级失败'))
      .finally(() => setUpdatingHelper(false));
  };

  useEffect(() => { void refreshBridge(); }, [batch.labelKind]);
  useEffect(() => { setSelectedIdx(0); }, [activeWidthGroup, batch]);

  useEffect(() => {
    setPreviewPng(null);
    setPreviewError(null);
    if (!selectedItem || !bridgeReady) return;
    let cancelled = false;
    const ctrl = new AbortController();
    setPreviewLoading(true);
    void (async () => {
      try {
        const shaMap = await syncTemplatesToLocalBridge(api, [selectedItem.template], ctrl.signal);
        const actualSha = shaMap.get(labelTemplateCacheKey(selectedItem.template)) ?? selectedItem.template.sha256;
        const res = await previewLabelViaBridge(
          {
            sha256: actualSha,
            ...(printerName ? { printerName } : {}),
            barcode: isPrice ? selectedItem.mainBarcode : null,
            sizeText: formatLabelSizeText(selectedItem.offlineModel, selectedItem.offlineSpec, selectedItem.sizeName),
            modelText: selectedItem.offlineModel,
            specText: selectedItem.offlineSpec,
            colorText: selectedItem.colorName,
            fitText: selectedItem.fitName,
          },
          ctrl.signal,
        );
        if (!cancelled) setPreviewPng(res.pngDataUrl);
      } catch (err) {
        if (!cancelled) setPreviewError(err instanceof Error ? err.message : '样张预览生成失败');
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [
    api,
    selectedItem?.skuId,
    selectedItem?.template.sha256,
    selectedItem?.offlineModel,
    selectedItem?.offlineSpec,
    selectedItem?.mainBarcode,
    selectedItem?.colorName,
    selectedItem?.fitName,
    selectedItem?.sizeName,
    bridgeReady,
    bridge.version,
    printerName,
  ]);

  useEffect(() => {
    if (!editSession || editSession.changed) return;
    const currentEditId = editSession.editId;
    const timer = window.setInterval(async () => {
      try {
        const res = await pollLabelBarTenderEdit(currentEditId);
        const b64 = res.bytesBase64;
        if (res.changed && b64) {
          setEditSession(prev => (prev && prev.editId === currentEditId ? { ...prev, changed: true, bytesBase64: b64 } : prev));
        }
      } catch { /* ignore */ }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [editSession]);

  const handleOpenPrinterPreferences = async () => {
    if (!printerName || openingPrefs) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    if ((bridge.version ?? 0) < 12) {
      setErrorMsg(`当前本机小助手为 v${bridge.version ?? 0}，请先点击右侧「${bridge.canSelfUpdate ? '一键升级小助手' : '下载 Windows 小助手'}」升级到 v12 以上（支持 64 位 Windows 打开打印深度/首选项）`);
      return;
    }
    setOpeningPrefs(true);
    try {
      await openLocalPrinterPreferences(printerName);
      setSuccessMsg(`已在 Windows 中打开「${printerName}」的打印首选项，调完打印深度并确定后可直接打印`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '打开打印机首选项失败');
    } finally {
      setOpeningPrefs(false);
    }
  };

  const handleOpenInBarTender = async () => {
    if (!selectedItem) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      if (!bridgeReady) {
        await downloadBtwFileToBrowser(api, selectedItem.productId, curBatch.labelKind, selectedItem.template.fileName);
        setSuccessMsg(`未连接本机打印小助手，已直接下载「${selectedItem.template.fileName}」，可直接用 BarTender 打开`);
        return;
      }
      const shaMap = await syncTemplatesToLocalBridge(api, [selectedItem.template]);
      const actualSha = shaMap.get(labelTemplateCacheKey(selectedItem.template)) ?? selectedItem.template.sha256;
      const opened = await openLabelInBarTender({ sha256: actualSha, fileName: selectedItem.template.fileName });
      setEditSession({
        editId: opened.editId,
        productId: selectedItem.productId,
        fileName: selectedItem.template.fileName,
        initialTemplateId: selectedItem.template.id,
        initialSha256: opened.initialSha256,
        initialVersion: selectedItem.template.version,
        changed: false,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '打开 BarTender 失败');
    }
  };

  const handleSyncEditedTemplate = async () => {
    if (!editSession || printing) return;
    setSyncingEdit(true);
    setErrorMsg(null);
    try {
      const latest = await pollLabelBarTenderEdit(editSession.editId);
      if (!latest.changed || !latest.bytesBase64) {
        setEditSession(prev => (prev && prev.editId === editSession.editId ? { ...prev, changed: false } : prev));
        setErrorMsg('当前本地文件与打开时一致，无需同步');
        return;
      }
      const updated = await api.uploadTemplate({
        productId: editSession.productId,
        labelKind: curBatch.labelKind,
        fileName: editSession.fileName,
        careWidth: null,
        expectedTemplateId: editSession.initialTemplateId,
        expectedSha256: editSession.initialSha256,
        expectedVersion: editSession.initialVersion,
        bytes: base64ToUint8(latest.bytesBase64),
      });
      setCurBatch(prev => ({
        ...prev,
        readyItems: prev.readyItems.map(it => (it.productId === updated.productId ? { ...it, template: updated } : it)),
      }));
      setEditSession(null);
      setSuccessMsg(`已同步新版模板「${updated.fileName}」(v${updated.version})，当前打印窗口已自动切换为新版`);
      onTemplateSynced?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '回传模板失败');
    } finally {
      setSyncingEdit(false);
    }
  };

  const hasRemainingRequested = requestedItemsState.some(it => remQtyFor(it.skuId, it.quantity) > 0);

  const reconcileAttemptedJobs = async (
    signal?: AbortSignal,
    baseCounts: Readonly<Record<string, number>> = printedCounts,
    sessionId: string = batchSessionId,
  ): Promise<Readonly<Record<string, number>>> => {
    const entries = [...attemptedJobsRef.current.entries()].filter(([, keys]) => keys.length > 0);
    if (entries.length === 0) return baseCounts;
    const status = await checkLabelBridgeCompletedJobs(entries.flatMap(([, keys]) => keys), signal);
    const done = new Set(status.completed);
    const unc = new Set(status.uncertain);
    const uncSkus = entries.filter(([, keys]) => keys.some(k => unc.has(k))).map(([skuId]) => skuId);
    if (uncSkus.length > 0) {
      setUncertainSkuIds(uncSkus);
      setUncertainConfirmed(prev => {
        const next = { ...prev };
        for (const id of uncSkus) if (!(id in next)) next[id] = '0';
        return next;
      });
      throw new Error(`检测到 ${uncSkus.length} 个规格上次打印中途异常中断，无法确认是否已出纸，已阻止自动重打；请填写实际已出纸张数后确认续打剩余`);
    }
    const next: Record<string, number> = { ...baseCounts };
    let changed = false;
    for (const [skuId, keys] of entries) {
      const doneKey = keys.find(k => done.has(k));
      if (doneKey) {
        const tail = Number(doneKey.split(':').at(-1) ?? 0);
        const target = requestedItemsState.find(x => x.skuId === skuId)?.quantity ?? 0;
        const add = Number.isSafeInteger(tail) && tail > 0 ? tail : target;
        next[skuId] = (next[skuId] ?? 0) + add;
        attemptedJobsRef.current.delete(skuId);
        changed = true;
      }
    }
    if (changed) {
      setPrintedCounts(next);
      persistSession(sessionId, next);
    }
    return next;
  };

  const handleRefreshRemaining = async () => {
    setRefreshingStale(true);
    setErrorMsg(null);
    try {
      const confirmedCounts = await reconcileAttemptedJobs();
      const unprinted = requestedItemsState
        .map(it => ({ skuId: it.skuId, quantity: remQtyFor(it.skuId, it.quantity, confirmedCounts) }))
        .filter(it => it.quantity > 0);
      if (unprinted.length === 0) {
        setStaleDetected(false);
        setSuccessMsg('经小助手核对，本批剩余规格均已打印完成，无需重打');
        return;
      }
      const fresh = await api.resolvePrintBatch({ labelKind: curBatch.labelKind, items: unprinted });
      const origBySku = new Map(requestedItemsState.map(it => [it.skuId, it.quantity]));
      const nextReady = sortLabelPrintBatchItems([
        ...curBatch.readyItems.filter(it => remQtyFor(it.skuId, it.quantity, confirmedCounts) === 0),
        ...fresh.readyItems.map(r => ({ ...r, quantity: origBySku.get(r.skuId) ?? r.quantity })),
      ], requestedItemsState);
      setCurBatch(prev => ({
        ...prev,
        readyItems: nextReady,
        missingTemplates: fresh.missingTemplates,
        missingBarcodes: fresh.missingBarcodes,
      }));
      setQtyInputs(prev => {
        const next = { ...prev };
        for (const r of nextReady) if (!(r.skuId in next)) next[r.skuId] = String(r.quantity);
        return next;
      });
      setStaleDetected(false);
      setSuccessMsg('已刷新剩余未打印规格（已核对打印进度，打过的不会重打）');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '刷新剩余规格失败');
    } finally {
      setRefreshingStale(false);
    }
  };

  const handlePrint = async () => {
    if (syncingEdit || refreshingStale || hasInvalidModalQty) return;
    if (!bridgeReady) {
      setErrorMsg('本机打印小助手未连接或未检测到 BarTender 10.1，请先安装/启动最新版 Windows 小助手');
      return;
    }
    if (!printerName) {
      setErrorMsg('请先选择标签打印机');
      return;
    }
    if (onQuantityChange && !hasAnyPrintProgress) {
      const activeItems = requestedItemsState.filter(it => it.quantity > 0);
      const nextKey = computeStorageKey(activeItems.length > 0 ? activeItems : requestedItemsState);
      if (nextKey !== storageKeyRef.current) {
        try {
          const existingRaw = sessionStorage.getItem(nextKey);
          if (existingRaw) {
            const parsed = JSON.parse(existingRaw) as { id?: string; counts?: Record<string, number>; attempted?: Record<string, string[]> };
            if (
              parsed.id
              && parsed.id !== batchSessionId
              && (Object.values(parsed.counts ?? {}).some(v => v > 0) || Object.keys(parsed.attempted ?? {}).length > 0)
            ) {
              setErrorMsg('这组标签还有上次未确认完的打印进度，请关闭窗口重新打开，系统会自动续打剩余张数');
              return;
            }
          }
        } catch { /* ignore */ }
        storageKeyRef.current = nextKey;
      }
    }

    const isReprint = allVisibleCompleted;
    setPrinting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setStaleDetected(false);
    const ctrl = new AbortController();
    printAbortRef.current = ctrl;
    let sentThisRun = 0;

    try {
      let activeSessionId = batchSessionId;
      let confirmedCounts: Record<string, number> = { ...(await reconcileAttemptedJobs(ctrl.signal, printedCounts, activeSessionId)) };
      if (isReprint) {
        activeSessionId = `lbl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        for (const it of visibleItems) {
          confirmedCounts[it.skuId] = 0;
          attemptedJobsRef.current.delete(it.skuId);
        }
        setBatchSessionId(activeSessionId);
        setPrintedCounts(confirmedCounts);
      }
      const pending = visibleItems.filter(it => remQtyFor(it.skuId, it.quantity, confirmedCounts) > 0);
      if (pending.length === 0) {
        setSuccessMsg(isReprint ? '当前列表张数为 0，无需发送打印' : '经小助手核对，当前列表规格均已打印完成，无需重复出标');
        return;
      }
      savePreferredLabelPrinter(batch.labelKind, printerName);
      const runningCounts: Record<string, number> = { ...confirmedCounts };

      for (let i = 0; i < pending.length; i++) {
        if (ctrl.signal.aborted) break;
        const it = pending[i]!;
        const needQty = remQtyFor(it.skuId, it.quantity, runningCounts);
        if (needQty <= 0) continue;
        setPrintProgress(`正在复核并打印 (${i + 1}/${pending.length})：${it.productCode} ${it.colorName}/${it.sizeName}`);

        let shaMap: ReadonlyMap<string, string>;
        try {
          shaMap = await syncTemplatesToLocalBridge(api, [it.template], ctrl.signal);
        } catch (syncErr) {
          setStaleDetected(true);
          throw syncErr;
        }
        if (ctrl.signal.aborted) break;

        const actualSha = shaMap.get(labelTemplateCacheKey(it.template)) ?? it.template.sha256;
        const fresh = await api.resolvePrintBatch(
          { labelKind: batch.labelKind, items: [{ skuId: it.skuId, quantity: needQty }] },
          ctrl.signal,
        );
        if (ctrl.signal.aborted) break;

        const cur = fresh.readyItems.find(r => r.skuId === it.skuId);
        if (
          !cur
          || cur.template.id !== it.template.id
          || cur.template.sha256 !== actualSha
          || cur.template.version !== it.template.version
          || cur.template.careWidth !== it.template.careWidth
          || cur.mainBarcode !== it.mainBarcode
          || cur.offlineModel !== it.offlineModel
          || cur.offlineSpec !== it.offlineSpec
          || cur.colorName !== it.colorName
          || cur.fitName !== it.fitName
          || cur.sizeName !== it.sizeName
        ) {
          setStaleDetected(true);
          throw new Error(`规格「${it.productCode} ${it.colorName}/${it.sizeName}」的模板、条码或号型已更新，请点击「刷新剩余规格」核对后再继续打印`);
        }

        const sizeText = formatLabelSizeText(it.offlineModel, it.offlineSpec, it.sizeName);
        const bcVal = isPrice ? it.mainBarcode : null;
        const printedBefore = Math.max(0, runningCounts[it.skuId] ?? 0);
        const jobKey = `${activeSessionId}:${printerName}:${it.skuId}:${actualSha}:${bcVal ?? ''}:${sizeText}:${it.offlineModel}|${it.offlineSpec}:${it.colorName}:${it.fitName}:${printedBefore}:${needQty}`;
        const prevKeys = attemptedJobsRef.current.get(it.skuId) ?? [];
        if (!prevKeys.includes(jobKey)) {
          attemptedJobsRef.current.set(it.skuId, [...prevKeys, jobKey]);
          persistSession(activeSessionId, runningCounts);
        }

        try {
          const res = await printLabelsViaBridge(
            {
              jobKey,
              printerName,
              labelKind: curBatch.labelKind,
              items: [{ sha256: actualSha, barcode: bcVal, sizeText, modelText: it.offlineModel, specText: it.offlineSpec, colorText: it.colorName, fitText: it.fitName, quantity: needQty }],
            },
            ctrl.signal,
          );
          sentThisRun += res.printedCount;
          runningCounts[it.skuId] = Math.min(it.quantity, (runningCounts[it.skuId] ?? 0) + needQty);
          attemptedJobsRef.current.delete(it.skuId);
          if (!ctrl.signal.aborted) {
            const snap = { ...runningCounts };
            setPrintedCounts(snap);
            persistSession(activeSessionId, snap);
          }
        } catch (printErr) {
          const pm = printErr instanceof Error ? printErr.message : '';
          if (pm.includes('阻止自动重打') || pm.includes('超时')) {
            setUncertainSkuIds([it.skuId]);
            setUncertainConfirmed(prev => ({ ...prev, [it.skuId]: prev[it.skuId] ?? '0' }));
          }
          throw printErr;
        }
      }

      if (!ctrl.signal.aborted) {
        if (requestedItemsState.length > 0 && requestedItemsState.every(it => remQtyFor(it.skuId, it.quantity, runningCounts) === 0)) {
          try { sessionStorage.removeItem(storageKeyRef.current); } catch { /* ignore */ }
        }
        setSuccessMsg(`已发送 ${sentThisRun} 张${kindLabel}到打印机「${printerName}」`);
        onPrinted?.(sentThisRun);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '发送打印失败';
      if (!ctrl.signal.aborted) {
        setErrorMsg(`${msg}${sentThisRun > 0 ? `（已完成 ${sentThisRun} 张，重试将仅打印剩余规格）` : ''}`);
      }
    } finally {
      if (printAbortRef.current === ctrl) printAbortRef.current = null;
      if (!ctrl.signal.aborted) {
        setPrinting(false);
        setPrintProgress(null);
      }
    }
  };

  const requestClose = () => {
    if (printing) return;
    if (uncertainSkuIds.length > 0) {
      setConfirmCloseUncertain(true);
      return;
    }
    onClose();
  };

  const printerChoices = useMemo<UiSelectChoice[]>(
    () => bridge.printers.map(pr => ({
      value: pr.name,
      label: pr.name,
      ...(pr.isDefault ? { badge: '默认', badgeTone: 'neutral' as const } : {}),
    })),
    [bridge.printers],
  );

  const hasAlerts = Boolean(
    curBatch.missingTemplates.length > 0
    || curBatch.missingBarcodes.length > 0
    || (editSession?.changed && p.canManageTemplates !== false)
    || hasInvalidModalQty
    || errorMsg
    || uncertainSkuIds.length > 0
    || successMsg,
  );

  const printBtnLabel = printing
    ? '正在打印…'
    : allVisibleCompleted
      ? (widthGroups.length > 1
        ? `再次打印 ${selectedWidthGroup} · ${visibleTotalQty} 张${kindLabel}`
        : `再次打印 ${visibleTotalQty} 张${kindLabel}`)
      : visibleTotalQty === 0
        ? '请先填写打印张数'
        : widthGroups.length > 1
          ? `确认打印 ${selectedWidthGroup} · ${totalQty} 张${kindLabel}`
          : `确认打印 ${totalQty} 张${kindLabel}`;

  return (
    <>
      <UiModal
        visible
        width="min(1060px, 96vw)"
        className="nj-theme lbl-print-modal"
        escToExit={!printing}
        maskClosable={!printing}
        closable={!printing}
        onCancel={requestClose}
        title={
          <span className="lbl-print-head-title">
            <span>{p.title ?? `${kindLabel}打印预览与确认`}</span>
            <span className="lbl-print-head-sub">
              {singleProductSummary ? <span className="lbl-style-code">{singleProductSummary}</span> : null}
              <UiStatusTag
                tone={allVisibleCompleted ? 'success' : 'neutral'}
                label={allVisibleCompleted
                  ? `已打完 ${visibleItems.length} 规格 · 可再次打印`
                  : `待打 ${remainingItems.length} 规格 · 共 ${totalQty} 张`}
              />
              {curBatch.missingTemplates.length > 0 ? (
                <UiStatusTag tone="warning" label={`待补模板 ${curBatch.missingTemplates.length} 款`} />
              ) : null}
              {curBatch.missingBarcodes.length > 0 ? (
                <UiStatusTag tone="danger" label={`缺主条码 ${curBatch.missingBarcodes.length} 项`} />
              ) : null}
            </span>
          </span>
        }
        footer={
          <div className="lbl-print-modal-foot">
            {printProgress ? (
              <span className="lbl-print-progress">{printProgress}</span>
            ) : (
              <span className="lbl-footer-hint">
                {bridgeReady
                  ? '点击左侧任意一行可核对样张；已打印张数会自动记录防重打'
                  : '请先按顶部提示连接 Windows 打印小助手后再出纸'}
              </span>
            )}
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <UiButton disabled={printing} onClick={requestClose}>关闭</UiButton>
              <UiButton
                type="primary"
                loading={printing}
                disabled={printing || syncingEdit || refreshingStale || hasInvalidModalQty || uncertainSkuIds.length > 0 || visibleTotalQty === 0 || !bridgeReady}
                onClick={() => void handlePrint()}
              >
                {printBtnLabel}
              </UiButton>
            </div>
          </div>
        }
      >
        {!probing && !bridgeReady ? (
          <div className="lbl-print-bridge-alert-wrap">
            <UiAlertBar
              tone="warning"
              label={bridge.connected ? '小助手待升级' : '未连小助手'}
              actions={
                <>
                  {bridge.connected && bridge.canSelfUpdate && isLocalPrintHelperOutdated(bridge) ? (
                    <UiButton
                      type="primary"
                      loading={updatingHelper}
                      disabled={updatingHelper || printing}
                      onClick={handleSelfUpdateHelper}
                    >
                      {updatingHelper ? '升级中…' : '一键升级小助手'}
                    </UiButton>
                  ) : (
                    <UiButton disabled={printing} onClick={() => downloadLocalPrintHelper('windows')}>
                      下载 Windows 小助手
                    </UiButton>
                  )}
                  <UiButton loading={probing} disabled={probing || printing} onClick={() => void refreshBridge()}>
                    重新检测
                  </UiButton>
                </>
              }
            >
              {bridge.connected
                ? `检测到旧版或非 BarTender 环境（v${bridge.version ?? 0}），升级 Windows 小助手后即可预览样张并出纸。`
                : '本机打印小助手尚未连接，请先启动 Windows 小助手后点击「重新检测」即可出纸。'}
            </UiAlertBar>
          </div>
        ) : (
          <div className="lbl-print-bridge-bar">
            <UiStatusTag
              tone={probing ? 'neutral' : 'success'}
              label={probing ? '正在检测本机打印小助手…' : `本机小助手 v${bridge.version} 已就绪`}
            />
            <div className="lbl-print-bridge-actions">
              {bridgeReady ? (
                <>
                  <UiSelect
                    value={printerName}
                    choices={printerChoices}
                    placeholder="选择标签打印机"
                    ariaLabel="选择标签打印机"
                    className="lbl-printer-select"
                    showSelectedBadge
                    disabled={printing}
                    onChange={setPrinterName}
                  />
                  <UiButton
                    loading={openingPrefs}
                    disabled={!printerName || printing || openingPrefs}
                    onClick={() => void handleOpenPrinterPreferences()}
                  >
                    {openingPrefs ? '打开中…' : '打印深度/首选项'}
                  </UiButton>
                </>
              ) : null}
              {bridge.connected && bridge.canSelfUpdate && isLocalPrintHelperOutdated(bridge) ? (
                <UiButton
                  type="primary"
                  loading={updatingHelper}
                  disabled={updatingHelper || printing}
                  onClick={handleSelfUpdateHelper}
                >
                  {updatingHelper ? '升级中…' : '一键升级小助手'}
                </UiButton>
              ) : null}
              {bridgeReady && isLocalPrintHelperOutdated(bridge) && !bridge.canSelfUpdate ? (
                <UiButton disabled={printing} onClick={() => downloadLocalPrintHelper('windows')}>
                  下载 Windows 小助手
                </UiButton>
              ) : null}
              <UiButton loading={probing} disabled={probing || printing} onClick={() => void refreshBridge()}>
                重新检测
              </UiButton>
            </div>
          </div>
        )}

        {!isPrice && widthGroups.length > 1 ? (
          <div className="lbl-width-bar" role="group" aria-label="洗水唛带宽分组">
            <span>检测到多种洗水唛宽度，请逐组换带打印：</span>
            {widthGroups.map(g => (
              <button
                key={g.width}
                type="button"
                disabled={printing}
                className={`lbl-width-chip${selectedWidthGroup === g.width ? ' is-active' : ''}`}
                onClick={() => setActiveWidthGroup(g.width)}
              >
                <span>{g.width}</span>
                <span>{g.remaining === 0 ? '已完成' : `剩 ${g.remaining} 张`}</span>
              </button>
            ))}
          </div>
        ) : null}

        {hasAlerts ? (
          <div className="lbl-print-alerts">
            {curBatch.missingTemplates.length > 0 ? (
              <UiAlertBar
                tone="warning"
                label={`待补模板 ${curBatch.missingTemplates.length} 款`}
                actions={
                  hasRemainingRequested ? (
                    <UiButton type="text" disabled={refreshingStale || printing} onClick={() => void handleRefreshRemaining()}>
                      {refreshingStale ? '刷新中…' : '刷新剩余规格'}
                    </UiButton>
                  ) : null
                }
              >
                以下款号暂未上传模板，未参与本次打印：{curBatch.missingTemplates.map(m => `${m.productCode} ${m.productName}`).join('、')}
              </UiAlertBar>
            ) : null}

            {curBatch.missingBarcodes.length > 0 ? (
              <UiAlertBar
                tone="danger"
                label={`缺主条码 ${curBatch.missingBarcodes.length} 项`}
                actions={
                  hasRemainingRequested ? (
                    <UiButton type="text" disabled={refreshingStale || printing} onClick={() => void handleRefreshRemaining()}>
                      {refreshingStale ? '刷新中…' : '刷新剩余规格'}
                    </UiButton>
                  ) : null
                }
              >
                以下规格缺少有效主条码已阻断打印，请先在商品信息维护主条码：
                {curBatch.missingBarcodes.map(m => `${m.productCode} ${m.colorName}/${m.fitName}/${m.sizeName}`).join('、')}
              </UiAlertBar>
            ) : null}

            {editSession?.changed && p.canManageTemplates !== false ? (
              <UiAlertBar
                tone="success"
                label="BarTender 已保存"
                actions={
                  <UiButton type="primary" loading={syncingEdit} disabled={syncingEdit || printing} onClick={() => void handleSyncEditedTemplate()}>
                    {syncingEdit ? '同步中…' : '一键同步回 ERP 模板库'}
                  </UiButton>
                }
              >
                检测到你在 BarTender 保存了「{editSession.fileName}」的修改。
              </UiAlertBar>
            ) : null}

            {hasInvalidModalQty ? (
              <UiAlertBar tone="danger" label="数量有误">
                张数需为整数（不小于已出纸张数且不超过 1,000,000），请修正后再打印。
              </UiAlertBar>
            ) : null}

            {errorMsg || uncertainSkuIds.length > 0 ? (
              <UiAlertBar
                tone="danger"
                label="打印异常"
                actions={
                  staleDetected ? (
                    <UiButton type="secondary" disabled={refreshingStale || printing} onClick={() => void handleRefreshRemaining()}>
                      {refreshingStale ? '刷新中…' : '刷新剩余规格'}
                    </UiButton>
                  ) : null
                }
              >
                <div>
                  <span>
                    {errorMsg ?? `检测到 ${uncertainSkuIds.length} 个规格上次打印中途异常中断，无法确认是否已出纸，请填写实际已出纸张数后确认续打剩余`}
                  </span>
                  {uncertainSkuIds.length > 0 ? (
                    <div className="lbl-uncertain-row">
                      {uncertainSkuIds.map(id => {
                        const it = curBatch.readyItems.find(x => x.skuId === id);
                        const max = remQtyFor(id, requestedItemsState.find(x => x.skuId === id)?.quantity ?? 0);
                        return (
                          <label key={id} className="lbl-uncertain-label">
                            <span>{it ? `${it.productCode} ${it.sizeName}` : id} 已出(0~{max})：</span>
                            <input
                              type="text"
                              inputMode="numeric"
                              className="lbl-qty-input"
                              style={{ width: 64, height: 26 }}
                              value={uncertainConfirmed[id] ?? '0'}
                              onChange={e => setUncertainConfirmed(prev => ({ ...prev, [id]: e.target.value }))}
                            />
                          </label>
                        );
                      })}
                      <UiButton type="primary" disabled={printing} onClick={resolveUncertainSession}>
                        确认已出张数并续打剩余
                      </UiButton>
                    </div>
                  ) : null}
                </div>
              </UiAlertBar>
            ) : null}

            {successMsg ? <UiAlertBar tone="success" label="完成">{successMsg}</UiAlertBar> : null}
          </div>
        ) : null}

        <div className="lbl-print-split">
          <div className="lbl-print-left">
            <div className="lbl-print-left-scroll">
              {visibleItems.length === 0 ? (
                <div className="lbl-meta-text" style={{ padding: '42px 16px', textAlign: 'center' }}>
                  没有可打印的就绪明细，请先补齐模板或主条码。
                </div>
              ) : (
                <table className="lbl-print-table">
                  <thead>
                    <tr>
                      {showProductCol ? <th>款号 / 商品</th> : null}
                      <th>颜色 / 版型</th>
                      <th>尺码</th>
                      <th>线下号型</th>
                      {isPrice ? <th>主条码</th> : <th>宽度</th>}
                      <th className="is-num">{onQuantityChange ? '张数（可改）' : '张数'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleItems.map((it, idx) => {
                      const rawVal = qtyInputs[it.skuId] ?? String(it.quantity);
                      const valid = isValidRowQty(it.skuId, rawVal);
                      const rem = remQtyFor(it.skuId, it.quantity);
                      const done = rem === 0;
                      return (
                        <tr
                          key={`${it.skuId}-${idx}`}
                          className={`${idx === selectedIdx ? 'is-selected' : ''}${done ? ' is-done' : ''}`}
                          onClick={() => setSelectedIdx(idx)}
                        >
                          {showProductCol ? (
                            <td>
                              <div className="lbl-style-code">{it.productCode}</div>
                              <div className="lbl-meta-text">{it.productName}</div>
                            </td>
                          ) : null}
                          <td>{it.colorName} / {it.fitName}</td>
                          <td><strong>{it.sizeName}</strong></td>
                          <td>{formatLabelSizeText(it.offlineModel, it.offlineSpec, it.sizeName)}</td>
                          {isPrice ? <td className="lbl-mono">{it.mainBarcode}</td> : <td>{it.template.careWidth || '—'}</td>}
                          <td className="is-num" onClick={e => { if (onQuantityChange) e.stopPropagation(); }}>
                            {onQuantityChange ? (
                              <input
                                type="text"
                                inputMode="numeric"
                                aria-label={`${it.productCode} ${it.colorName} ${it.sizeName} 张数`}
                                className={`lbl-qty-input${!valid ? ' is-invalid' : Number(rawVal.trim()) > 0 ? ' is-filled' : ''}`}
                                style={{ width: 58, height: 26 }}
                                disabled={!canEditQty}
                                value={rawVal}
                                title={hasUnfinishedProgress ? '本批已开始出标，张数已锁定以防重打' : '修改张数将同步回主页面'}
                                onChange={e => handleRowQtyInput(it.skuId, e.target.value)}
                              />
                            ) : (
                              <span>
                                <strong>{it.quantity}</strong>
                                {done ? <span className="lbl-meta-text" style={{ marginLeft: 4 }}>已出</span> : null}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
            {visibleItems.length > 0 ? (
              <div className="lbl-print-left-bar">
                <span>共 {visibleItems.length} 个规格（点击任意行核对右侧样张）</span>
                {visibleItems.length > 8 ? <span>可上下滚动查看全部</span> : null}
              </div>
            ) : null}
          </div>

          <div className="lbl-print-right">
            <div className="lbl-print-preview-head">
              <strong>实景样张核对</strong>
              {selectedItem ? (
                <UiButton type="secondary" disabled={printing} onClick={() => void handleOpenInBarTender()}>
                  打开模板
                </UiButton>
              ) : null}
            </div>

            {selectedItem ? (
              <>
                <div className="lbl-print-preview-stage">
                  {previewLoading ? (
                    <div style={{ width: '100%', maxWidth: 260, display: 'flex', flexDirection: 'column', gap: 10 }} role="status" aria-busy="true">
                      <span className="nj-skeleton" style={{ width: '100%', height: 140 }} />
                      <span className="nj-skeleton" style={{ width: '64%', height: 12 }} />
                    </div>
                  ) : previewPng ? (
                    <img src={previewPng} alt="BarTender 实景样张" className="lbl-preview-img" />
                  ) : (
                    <div className="lbl-preview-fallback">
                      <div className="lbl-meta-text">
                        {previewError ?? '本行自动替换字段如下（成分、价格与静态表沿用原 .btw 不动；连接小助手后可渲染真实 PNG 样张）'}
                      </div>
                      <UiDescriptions
                        column={1}
                        size="small"
                        data={[
                          { label: '模板文件', value: `${selectedItem.template.fileName} (v${selectedItem.template.version})` },
                          { label: '款号 / 品名', value: `${selectedItem.productCode} ${selectedItem.productName}` },
                          { label: '颜色 / 版型', value: `${selectedItem.colorName} / ${selectedItem.fitName}` },
                          { label: '线下号型 / 规格', value: formatLabelSizeText(selectedItem.offlineModel, selectedItem.offlineSpec, selectedItem.sizeName) },
                          isPrice
                            ? { label: '主条码', value: <span className="lbl-mono">{selectedItem.mainBarcode || '无条码'}</span> }
                            : { label: '洗水唛带宽', value: <span className="lbl-mono">{selectedItem.template.careWidth || '未标注'}</span> },
                        ]}
                      />
                    </div>
                  )}
                </div>

                {previewPng ? (
                  <div className="lbl-replace-strip" style={{ marginTop: 0 }}>
                    <div className="lbl-replace-title">本行自动替换字段（成分、价格与静态表沿用原 .btw 不动）</div>
                    <div className="lbl-replace-grid">
                      <div className="lbl-replace-cell">
                        <small>颜色 / 版型</small>
                        <strong>{selectedItem.colorName} / {selectedItem.fitName}</strong>
                      </div>
                      <div className="lbl-replace-cell">
                        <small>线下号型 / 规格</small>
                        <strong>{formatLabelSizeText(selectedItem.offlineModel, selectedItem.offlineSpec, selectedItem.sizeName)}</strong>
                      </div>
                      <div className="lbl-replace-cell">
                        <small>{isPrice ? '主条码' : '洗水唛带宽'}</small>
                        <strong className="lbl-mono">
                          {isPrice ? (selectedItem.mainBarcode || '无条码') : (selectedItem.template.careWidth || '未标注')}
                        </strong>
                      </div>
                    </div>
                  </div>
                ) : null}
                <div className="lbl-print-preview-foot">
                  {bridgeReady
                    ? '点击左侧任意一行可切换核对；如需调整深浅，可点击上方「打印深度/首选项」。'
                    : '点击左侧任意一行可切换核对当前行替换字段；启动 Windows 小助手后支持实景样张与打印深度调节。'}
                </div>
              </>
            ) : (
              <div className="lbl-meta-text" style={{ padding: '32px 0', textAlign: 'center' }}>暂无可预览的规格</div>
            )}
          </div>
        </div>
      </UiModal>

      <UiModal
        visible={confirmCloseUncertain}
        title="存在未核对的异常中断规格"
        width={420}
        onCancel={() => setConfirmCloseUncertain(false)}
        footer={
          <>
            <UiButton onClick={() => setConfirmCloseUncertain(false)}>留在弹窗核对</UiButton>
            <UiButton
              type="primary"
              status="warning"
              onClick={() => {
                setConfirmCloseUncertain(false);
                onClose();
              }}
            >
              暂时关闭
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0, lineHeight: 1.6 }}>
          刚才有 {uncertainSkuIds.length} 个规格在打印途中异常中断，建议填完实际已出纸张数后再续打。暂时关闭后，重新打开同一批次仍会保留核对记录。
        </p>
      </UiModal>
    </>
  );
}
