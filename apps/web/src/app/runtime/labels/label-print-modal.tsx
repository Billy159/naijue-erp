import { useEffect, useMemo, useRef, useState } from 'react';
import { checkLabelBridgeCompletedJobs, downloadLocalPrintHelper, isLocalPrintHelperOutdated, openLabelInBarTender, openLocalPrinterPreferences, pollLabelBarTenderEdit, previewLabelViaBridge, printLabelsViaBridge, probeLocalPrintBridge, selfUpdateLocalPrintHelper, type LocalPrintBridgeStatus } from '../../../components/local-print-bridge.ts';
import { base64ToUint8, downloadBtwFileToBrowser, formatLabelSizeText, labelTemplateCacheKey, pickPreferredLabelPrinter, savePreferredLabelPrinter, setLabelPrintActive, syncTemplatesToLocalBridge, type LabelApiClient, type LabelPrintBatchResult } from '../../../labels/api.ts';

export interface LabelPrintModalProps {
  readonly api: LabelApiClient; readonly batch: LabelPrintBatchResult; readonly requestedItems?: readonly { readonly skuId: string; readonly quantity: number }[]; readonly title?: string; readonly sessionScope?: string;
  readonly canManageTemplates?: boolean; readonly onClose: () => void;
  readonly onPrinted?: (printedCount: number) => void; readonly onTemplateSynced?: () => void; readonly onPrintingChange?: (printing: boolean) => void;
  readonly onQuantityChange?: (skuId: string, quantity: number) => void;
}

export function LabelPrintModal(p: LabelPrintModalProps) {
  const { api, batch, onClose, onPrinted, onTemplateSynced, onQuantityChange } = p;
  const [curBatch, setCurBatch] = useState<LabelPrintBatchResult>(batch);
  const [requestedItemsState, setRequestedItemsState] = useState<readonly { readonly skuId: string; readonly quantity: number }[]>(() =>
    p.requestedItems && p.requestedItems.length > 0 ? p.requestedItems : batch.readyItems.map(it => ({ skuId: it.skuId, quantity: it.quantity })),
  );
  const [qtyInputs, setQtyInputs] = useState<Readonly<Record<string, string>>>(() => {
    const init: Record<string, string> = {};
    for (const it of batch.readyItems) init[it.skuId] = String(it.quantity);
    return init;
  });
  const isPrice = curBatch.labelKind === 'PRICE_TAG', kindLabel = isPrice ? '价格牌' : '洗水唛';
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
        if (typeof parsed.id === 'string' && parsed.id) return { id: parsed.id, counts: parsed.counts && typeof parsed.counts === 'object' ? parsed.counts : {}, attempted: parsed.attempted && typeof parsed.attempted === 'object' ? parsed.attempted : {} };
      }
    } catch { /* ignore */ }
    return { id: `lbl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, counts: {} as Record<string, number>, attempted: {} as Record<string, string[]> };
  };
  const [savedInit] = useState(loadSavedSession);
  const [batchSessionId, setBatchSessionId] = useState(savedInit.id);
  const [printing, setPrinting] = useState(false), printAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => { printAbortRef.current?.abort(); p.onPrintingChange?.(false); }, []);
  useEffect(() => { p.onPrintingChange?.(printing); if (!printing) return; setLabelPrintActive(true); const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; }; window.addEventListener('beforeunload', h); return () => { setLabelPrintActive(false); window.removeEventListener('beforeunload', h); }; }, [printing]);
  const attemptedJobsRef = useRef<Map<string, string[]>>(new Map(Object.entries(savedInit.attempted)));
  const [printProgress, setPrintProgress] = useState<string | null>(null);
  const [printedCounts, setPrintedCounts] = useState<Readonly<Record<string, number>>>(() => savedInit.counts);
  const remQtyFor = (skuId: string, total: number, counts: Readonly<Record<string, number>> = printedCounts) => Math.max(0, total - Math.max(0, counts[skuId] ?? 0));
  const persistSession = (id: string, counts: Readonly<Record<string, number>>, reqItems: readonly { readonly skuId: string; readonly quantity: number }[] = requestedItemsState) => {
    const hasProgress = Object.values(counts).some(v => v > 0) || attemptedJobsRef.current.size > 0;
    if (!hasProgress) {
      try { sessionStorage.removeItem(storageKeyRef.current); } catch { /* ignore */ }
      return;
    }
    if (reqItems.length > 0 && reqItems.every(it => remQtyFor(it.skuId, it.quantity, counts) === 0)) {
      try { sessionStorage.removeItem(storageKeyRef.current); } catch { /* ignore */ }
      return;
    }
    try { sessionStorage.setItem(storageKeyRef.current, JSON.stringify({ id, counts, attempted: Object.fromEntries(attemptedJobsRef.current.entries()) })); } catch { /* ignore */ }
  };
  const [uncertainSkuIds, setUncertainSkuIds] = useState<readonly string[]>([]);
  const [uncertainConfirmed, setUncertainConfirmed] = useState<Record<string, string>>({});
  const resolveUncertainSession = () => {
    const nextCounts: Record<string, number> = { ...printedCounts };
    for (const skuId of uncertainSkuIds) {
      const target = requestedItemsState.find(x => x.skuId === skuId)?.quantity ?? 0;
      const maxAdd = remQtyFor(skuId, target, nextCounts);
      const raw = (uncertainConfirmed[skuId] ?? '0').trim();
      if (!/^[0-9]+$/.test(raw) || Number(raw) > maxAdd) { setErrorMsg(`请输入 0 ~ ${maxAdd} 之间的整数已出张数`); return; }
      nextCounts[skuId] = (nextCounts[skuId] ?? 0) + Number(raw);
      attemptedJobsRef.current.delete(skuId);
    }
    const id = `lbl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setBatchSessionId(id); setPrintedCounts(nextCounts); persistSession(id, nextCounts); setErrorMsg(null); setUncertainSkuIds([]); setUncertainConfirmed({});
  };
  const [staleDetected, setStaleDetected] = useState(false);
  const [refreshingStale, setRefreshingStale] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [editSession, setEditSession] = useState<{ editId: string; productId: string; fileName: string; initialTemplateId: string; initialSha256: string; initialVersion: number; changed: boolean; bytesBase64?: string } | null>(null);
  const [syncingEdit, setSyncingEdit] = useState(false);

  const effectiveItems = curBatch.readyItems;
  const widthGroups = useMemo(() => {
    if (isPrice) return [];
    const counts = new Map<string, number>();
    for (const it of effectiveItems) { const k = it.template.careWidth || '未标注宽度'; counts.set(k, (counts.get(k) ?? 0) + it.quantity); }
    return [...counts.entries()].map(([width, qty]) => ({ width, qty }));
  }, [effectiveItems, isPrice]);
  const visibleItems = useMemo(() => {
    if (isPrice || widthGroups.length <= 1) return effectiveItems;
    const effectiveGroup = widthGroups.some(g => g.width === activeWidthGroup) ? activeWidthGroup : widthGroups[0]!.width;
    return effectiveItems.filter(it => (it.template.careWidth || '未标注宽度') === effectiveGroup);
  }, [effectiveItems, isPrice, widthGroups, activeWidthGroup]);
  const selectedWidthGroup = useMemo(() => (widthGroups.length <= 1 ? 'ALL' : (widthGroups.some(g => g.width === activeWidthGroup) ? activeWidthGroup : widthGroups[0]!.width)), [widthGroups, activeWidthGroup]);
  const remainingItems = useMemo(() => visibleItems.filter(it => remQtyFor(it.skuId, it.quantity) > 0), [visibleItems, printedCounts]);
  const totalQty = useMemo(() => remainingItems.reduce((sum, it) => sum + remQtyFor(it.skuId, it.quantity), 0), [remainingItems, printedCounts]);
  const selectedItem = visibleItems[selectedIdx] ?? visibleItems[0] ?? null;
  const bridgeReady = bridge.connected && (bridge.version ?? 0) >= 9 && bridge.bartenderReady === true;

  const isValidRowQty = (skuId: string, raw: string) => {
    const t = raw.trim();
    if (!/^[0-9]+$/.test(t)) return false;
    const n = Number(t);
    const min = Math.max(0, printedCounts[skuId] ?? 0);
    return Number.isSafeInteger(n) && n >= min && n <= 1_000_000;
  };
  const hasAnyPrintProgress = Object.values(printedCounts).some(v => v > 0) || attemptedJobsRef.current.size > 0;
  const canEditQty = Boolean(onQuantityChange) && !printing && !syncingEdit && !refreshingStale && uncertainSkuIds.length === 0 && !hasAnyPrintProgress;
  const hasInvalidModalQty = useMemo(() => canEditQty && effectiveItems.some(it => !isValidRowQty(it.skuId, qtyInputs[it.skuId] ?? String(it.quantity))), [canEditQty, effectiveItems, qtyInputs, printedCounts]);

  const handleRowQtyInput = (skuId: string, raw: string) => {
    if (!canEditQty) return;
    setQtyInputs(prev => ({ ...prev, [skuId]: raw }));
    setErrorMsg(null);
    if (!isValidRowQty(skuId, raw)) return;
    const nextQty = Number(raw.trim());
    const nextReq = requestedItemsState.some(it => it.skuId === skuId)
      ? requestedItemsState.map(it => it.skuId === skuId ? { ...it, quantity: nextQty } : it)
      : [...requestedItemsState, { skuId, quantity: nextQty }];
    setCurBatch(prev => ({ ...prev, readyItems: prev.readyItems.map(it => it.skuId === skuId ? { ...it, quantity: nextQty } : it) }));
    setRequestedItemsState(nextReq);
    onQuantityChange?.(skuId, nextQty);
  };

  const refreshBridge = async () => {
    setProbing(true);
    try {
      const st = await probeLocalPrintBridge();
      setBridge(st);
      if (st.connected && st.printers.length > 0) setPrinterName(prev => (prev && st.printers.some(x => x.name === prev) ? prev : pickPreferredLabelPrinter(st.printers, batch.labelKind)));
    } finally { setProbing(false); }
  };
  useEffect(() => { void refreshBridge(); }, [batch.labelKind]);
  useEffect(() => { setSelectedIdx(0); }, [activeWidthGroup, batch]);

  useEffect(() => {
    setPreviewPng(null); setPreviewError(null);
    if (!selectedItem || !bridgeReady) return;
    let cancelled = false; const ctrl = new AbortController();
    setPreviewLoading(true);
    (async () => {
      try {
        const shaMap = await syncTemplatesToLocalBridge(api, [selectedItem.template], ctrl.signal);
        const actualSha = shaMap.get(labelTemplateCacheKey(selectedItem.template)) ?? selectedItem.template.sha256;
        const res = await previewLabelViaBridge({ sha256: actualSha, ...(printerName ? { printerName } : {}), barcode: isPrice ? selectedItem.mainBarcode : null, sizeText: formatLabelSizeText(selectedItem.offlineModel, selectedItem.offlineSpec, selectedItem.sizeName), colorText: selectedItem.colorName, fitText: selectedItem.fitName }, ctrl.signal);
        if (!cancelled) setPreviewPng(res.pngDataUrl);
      } catch (err) { if (!cancelled) setPreviewError(err instanceof Error ? err.message : '样张预览生成失败'); }
      finally { if (!cancelled) setPreviewLoading(false); }
    })();
    return () => { cancelled = true; ctrl.abort(); };
  }, [api, selectedItem?.skuId, selectedItem?.template.sha256, selectedItem?.offlineModel, selectedItem?.offlineSpec, selectedItem?.mainBarcode, selectedItem?.colorName, selectedItem?.fitName, selectedItem?.sizeName, bridgeReady, bridge.version, printerName]);

  useEffect(() => {
    if (!editSession || editSession.changed) return;
    const currentEditId = editSession.editId;
    const timer = window.setInterval(async () => {
      try {
        const res = await pollLabelBarTenderEdit(currentEditId); const b64 = res.bytesBase64;
        if (res.changed && b64) setEditSession(prev => prev && prev.editId === currentEditId ? { ...prev, changed: true, bytesBase64: b64 } : prev);
      } catch { /* ignore */ }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [editSession]);

  const handleOpenPrinterPreferences = async () => {
    if (!printerName || openingPrefs) return;
    setErrorMsg(null); setSuccessMsg(null);
    if ((bridge.version ?? 0) < 12) {
      setErrorMsg(`当前本机小助手为 v${bridge.version ?? 0}，请先点击右侧「${bridge.canSelfUpdate ? '一键升级小助手' : '下载 Windows 小助手'}」升级到 v12（修复 64 位 Windows 打开打印深度/首选项）`);
      return;
    }
    setOpeningPrefs(true);
    try {
      await openLocalPrinterPreferences(printerName);
      setSuccessMsg(`已在 Windows 中打开「${printerName}」的打印首选项，调完打印深度并确定后可直接打印`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '打开打印机首选项失败');
    } finally { setOpeningPrefs(false); }
  };

  const handleOpenInBarTender = async () => {
    if (!selectedItem) return;
    setErrorMsg(null); setSuccessMsg(null);
    try {
      if (!bridgeReady) {
        await downloadBtwFileToBrowser(api, selectedItem.productId, curBatch.labelKind, selectedItem.template.fileName);
        setSuccessMsg(`未连接本机打印小助手，已直接下载「${selectedItem.template.fileName}」，可直接用 BarTender 打开`);
        return;
      }
      const shaMap = await syncTemplatesToLocalBridge(api, [selectedItem.template]);
      const actualSha = shaMap.get(labelTemplateCacheKey(selectedItem.template)) ?? selectedItem.template.sha256;
      const opened = await openLabelInBarTender({ sha256: actualSha, fileName: selectedItem.template.fileName });
      setEditSession({ editId: opened.editId, productId: selectedItem.productId, fileName: selectedItem.template.fileName, initialTemplateId: selectedItem.template.id, initialSha256: opened.initialSha256, initialVersion: selectedItem.template.version, changed: false });
    } catch (err) { setErrorMsg(err instanceof Error ? err.message : '打开 BarTender 失败'); }
  };

  const handleSyncEditedTemplate = async () => {
    if (!editSession || printing) return;
    setSyncingEdit(true); setErrorMsg(null);
    try {
      const latest = await pollLabelBarTenderEdit(editSession.editId);
      if (!latest.changed || !latest.bytesBase64) {
        setEditSession(prev => prev && prev.editId === editSession.editId ? { ...prev, changed: false } : prev);
        setErrorMsg('当前本地文件与打开时一致，无需同步');
        return;
      }
      const updated = await api.uploadTemplate({ productId: editSession.productId, labelKind: curBatch.labelKind, fileName: editSession.fileName, careWidth: null, expectedTemplateId: editSession.initialTemplateId, expectedSha256: editSession.initialSha256, expectedVersion: editSession.initialVersion, bytes: base64ToUint8(latest.bytesBase64) });
      setCurBatch(prev => ({ ...prev, readyItems: prev.readyItems.map(it => it.productId === updated.productId ? { ...it, template: updated } : it) }));
      setEditSession(null); setSuccessMsg(`已同步新版模板「${updated.fileName}」(v${updated.version})，当前打印窗口已自动切换为新版`); onTemplateSynced?.();
    } catch (err) { setErrorMsg(err instanceof Error ? err.message : '回传模板失败'); }
    finally { setSyncingEdit(false); }
  };

  const hasRemainingRequested = requestedItemsState.some(it => remQtyFor(it.skuId, it.quantity) > 0);
  const reconcileAttemptedJobs = async (signal?: AbortSignal, baseCounts: Readonly<Record<string, number>> = printedCounts, sessionId: string = batchSessionId): Promise<Readonly<Record<string, number>>> => {
    const entries = [...attemptedJobsRef.current.entries()].filter(([, keys]) => keys.length > 0);
    if (entries.length === 0) return baseCounts;
    const status = await checkLabelBridgeCompletedJobs(entries.flatMap(([, keys]) => keys), signal);
    const done = new Set(status.completed), unc = new Set(status.uncertain);
    const uncSkus = entries.filter(([, keys]) => keys.some(k => unc.has(k))).map(([skuId]) => skuId);
    if (uncSkus.length > 0) {
      setUncertainSkuIds(uncSkus);
      setUncertainConfirmed(prev => { const next = { ...prev }; for (const id of uncSkus) if (!(id in next)) next[id] = '0'; return next; });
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
    if (changed) { setPrintedCounts(next); persistSession(sessionId, next); }
    return next;
  };
  const handleRefreshRemaining = async () => {
    setRefreshingStale(true); setErrorMsg(null);
    try {
      const confirmedCounts = await reconcileAttemptedJobs();
      const unprinted = requestedItemsState.map(it => ({ skuId: it.skuId, quantity: remQtyFor(it.skuId, it.quantity, confirmedCounts) })).filter(it => it.quantity > 0);
      if (unprinted.length === 0) { setStaleDetected(false); setSuccessMsg('经小助手核对，本批剩余规格均已打印完成，无需重打'); return; }
      const fresh = await api.resolvePrintBatch({ labelKind: curBatch.labelKind, items: unprinted });
      const origBySku = new Map(requestedItemsState.map(it => [it.skuId, it.quantity]));
      const nextReady = [...curBatch.readyItems.filter(it => remQtyFor(it.skuId, it.quantity, confirmedCounts) === 0), ...fresh.readyItems.map(r => ({ ...r, quantity: origBySku.get(r.skuId) ?? r.quantity }))];
      setCurBatch(prev => ({ ...prev, readyItems: nextReady, missingTemplates: fresh.missingTemplates, missingBarcodes: fresh.missingBarcodes }));
      setQtyInputs(prev => { const next = { ...prev }; for (const r of nextReady) if (!(r.skuId in next)) next[r.skuId] = String(r.quantity); return next; });
      setStaleDetected(false);
      setSuccessMsg('已刷新剩余未打印规格（已核对打印进度，打过的不会重打）');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '刷新剩余规格失败');
    }
    finally { setRefreshingStale(false); }
  };

  const handlePrint = async () => {
    if (syncingEdit || refreshingStale || hasInvalidModalQty) return;
    if (!bridgeReady) { setErrorMsg('本机打印小助手未连接或未检测到 BarTender 10.1，请先安装/启动最新版 Windows 小助手'); return; }
    if (!printerName) { setErrorMsg('请先选择标签打印机'); return; }
    if (onQuantityChange && !hasAnyPrintProgress) {
      const activeItems = requestedItemsState.filter(it => it.quantity > 0);
      const nextKey = computeStorageKey(activeItems.length > 0 ? activeItems : requestedItemsState);
      if (nextKey !== storageKeyRef.current) {
        try {
          const existingRaw = sessionStorage.getItem(nextKey);
          if (existingRaw) {
            const parsed = JSON.parse(existingRaw) as { id?: string; counts?: Record<string, number>; attempted?: Record<string, string[]> };
            if (parsed.id && parsed.id !== batchSessionId && (Object.values(parsed.counts ?? {}).some(v => v > 0) || Object.keys(parsed.attempted ?? {}).length > 0)) {
              setErrorMsg('这组标签还有上次未确认完的打印进度，请关闭窗口重新打开，系统会自动续打剩余张数');
              return;
            }
          }
        } catch { /* ignore */ }
        storageKeyRef.current = nextKey;
      }
    }
    setPrinting(true); setErrorMsg(null); setSuccessMsg(null); setStaleDetected(false);
    const ctrl = new AbortController(); printAbortRef.current = ctrl;
    let sentThisRun = 0;
    try {
      const confirmedCounts = await reconcileAttemptedJobs(ctrl.signal, printedCounts, batchSessionId);
      const pending = visibleItems.filter(it => remQtyFor(it.skuId, it.quantity, confirmedCounts) > 0);
      if (pending.length === 0) { setSuccessMsg('经小助手核对，当前列表规格均已打印完成，无需重复出标'); return; }
      savePreferredLabelPrinter(batch.labelKind, printerName);
      const runningCounts: Record<string, number> = { ...confirmedCounts };
      for (let i = 0; i < pending.length; i++) {
        if (ctrl.signal.aborted) break;
        const it = pending[i]!;
        const needQty = remQtyFor(it.skuId, it.quantity, runningCounts);
        if (needQty <= 0) continue;
        setPrintProgress(`正在复核并打印 (${i + 1}/${pending.length})：${it.productCode} ${it.colorName}/${it.sizeName}`);
        let shaMap: ReadonlyMap<string, string>;
        try { shaMap = await syncTemplatesToLocalBridge(api, [it.template], ctrl.signal); }
        catch (syncErr) { setStaleDetected(true); throw syncErr; }
        if (ctrl.signal.aborted) break;
        const actualSha = shaMap.get(labelTemplateCacheKey(it.template)) ?? it.template.sha256;
        const fresh = await api.resolvePrintBatch({ labelKind: batch.labelKind, items: [{ skuId: it.skuId, quantity: needQty }] });
        if (ctrl.signal.aborted) break;
        const cur = fresh.readyItems.find(r => r.skuId === it.skuId);
        if (!cur || cur.template.id !== it.template.id || cur.template.sha256 !== actualSha || cur.template.version !== it.template.version || cur.template.careWidth !== it.template.careWidth || cur.mainBarcode !== it.mainBarcode || cur.offlineModel !== it.offlineModel || cur.offlineSpec !== it.offlineSpec || cur.colorName !== it.colorName || cur.fitName !== it.fitName || cur.sizeName !== it.sizeName) {
          setStaleDetected(true);
          throw new Error(`规格「${it.productCode} ${it.colorName}/${it.sizeName}」的模板、条码或号型已更新，请点击「刷新剩余规格」核对后再继续打印`);
        }
        const sizeText = formatLabelSizeText(it.offlineModel, it.offlineSpec, it.sizeName);
        const bcVal = isPrice ? it.mainBarcode : null;
        const printedBefore = Math.max(0, runningCounts[it.skuId] ?? 0);
        const jobKey = `${batchSessionId}:${printerName}:${it.skuId}:${actualSha}:${bcVal ?? ''}:${sizeText}:${it.colorName}:${it.fitName}:${printedBefore}:${needQty}`;
        const prevKeys = attemptedJobsRef.current.get(it.skuId) ?? [];
        if (!prevKeys.includes(jobKey)) { attemptedJobsRef.current.set(it.skuId, [...prevKeys, jobKey]); persistSession(batchSessionId, runningCounts); }
        try {
          const res = await printLabelsViaBridge({ jobKey, printerName, labelKind: curBatch.labelKind, items: [{ sha256: actualSha, barcode: bcVal, sizeText, colorText: it.colorName, fitText: it.fitName, quantity: needQty }] }, ctrl.signal);
          sentThisRun += res.printedCount;
          runningCounts[it.skuId] = Math.min(it.quantity, (runningCounts[it.skuId] ?? 0) + needQty);
          attemptedJobsRef.current.delete(it.skuId);
          if (!ctrl.signal.aborted) { const snap = { ...runningCounts }; setPrintedCounts(snap); persistSession(batchSessionId, snap); }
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
        setSuccessMsg(`已发送 ${sentThisRun} 张${kindLabel}到打印机「${printerName}」`); onPrinted?.(sentThisRun);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '发送打印失败';
      if (!ctrl.signal.aborted) setErrorMsg(`${msg}${sentThisRun > 0 ? `（已完成 ${sentThisRun} 张，重试将仅打印剩余规格）` : ''}`);
    } finally { if (printAbortRef.current === ctrl) printAbortRef.current = null; if (!ctrl.signal.aborted) { setPrinting(false); setPrintProgress(null); } }
  };

  return (
    <div className="lp-modal-backdrop" role="dialog" aria-modal="true" aria-label={p.title ?? `${kindLabel}打印确认`}>
      <div className="lp-modal-card">
        <div className="lp-modal-head">
          <div>
            <h3 className="lp-modal-title">{p.title ?? `${kindLabel}打印预览与确认`}</h3>
            <div className="lp-modal-sub">就绪 <strong>{remainingItems.length}</strong> 个规格，共 <strong>{totalQty}</strong> 张{curBatch.missingTemplates.length > 0 && <span className="lp-tag-warn">待补模板 {curBatch.missingTemplates.length} 款</span>}{curBatch.missingBarcodes.length > 0 && <span className="lp-tag-danger">缺主条码 {curBatch.missingBarcodes.length} 项</span>}</div>
          </div>
          <button type="button" className="btn" onClick={onClose} disabled={printing}>关闭</button>
        </div>
        <div className="lp-bridge-bar">
          <div className="lp-bridge-status"><span className={`lp-dot ${bridgeReady ? 'ok' : 'warn'}`} />{probing ? '正在检测本机打印小助手…' : bridgeReady ? `本机小助手 v${bridge.version} 已就绪（BarTender 10.1 可用）` : bridge.connected ? '检测到旧版或非 BarTender 环境的小助手，请升级 Windows 打印小助手' : '未连接到本机打印小助手（127.0.0.1:19877）'}</div>
          <div className="lp-bridge-actions">
            {bridgeReady && (
              <>
                <label className="lp-printer-pick"><span>打印机：</span><select className="lp-inline-select" value={printerName} onChange={e => setPrinterName(e.target.value)} disabled={printing}>{bridge.printers.map(pr => <option key={pr.name} value={pr.name}>{pr.name}{pr.isDefault ? '（默认）' : ''}</option>)}</select></label>
                <button type="button" className="btn" onClick={() => void handleOpenPrinterPreferences()} disabled={!printerName || printing || openingPrefs}>{openingPrefs ? '打开中…' : '打印深度/首选项'}</button>
              </>
            )}
            {bridge.connected && bridge.canSelfUpdate && isLocalPrintHelperOutdated(bridge) && (
              <button type="button" className="btn primary" disabled={updatingHelper} onClick={() => { setUpdatingHelper(true); setErrorMsg(null); setPreviewError(null); setSuccessMsg(null); void selfUpdateLocalPrintHelper(bridge).then(st => { setBridge(st); setErrorMsg(null); setPreviewError(null); setSuccessMsg(`本机小助手已在线升级至 v${st.version ?? ''} 并自动重启`); }).catch(err => setErrorMsg(err instanceof Error ? err.message : '在线升级失败')).finally(() => setUpdatingHelper(false)); }}>{updatingHelper ? '升级中…' : '一键升级小助手'}</button>
            )}
            {(!bridgeReady || (isLocalPrintHelperOutdated(bridge) && !bridge.canSelfUpdate)) && <button type="button" className="btn" onClick={() => downloadLocalPrintHelper('windows')}>下载 Windows 小助手</button>}
            <button type="button" className="btn" onClick={() => void refreshBridge()} disabled={probing || printing}>重新检测</button>
          </div>
        </div>
        {curBatch.missingTemplates.length > 0 && <div className="lp-alert lp-alert-warn" role="status" style={{ margin: '8px 16px 0' }}><strong>待补模板/失效规格（以下 {curBatch.missingTemplates.length} 项未参与本次打印）：</strong><span>{curBatch.missingTemplates.map(m => `${m.productCode} ${m.productName}`).join('、')}</span>{hasRemainingRequested && <button type="button" className="btn" onClick={() => void handleRefreshRemaining()} disabled={refreshingStale || printing}>{refreshingStale ? '刷新中…' : '刷新剩余规格'}</button>}</div>}
        {curBatch.missingBarcodes.length > 0 && <div className="lp-alert lp-alert-danger" role="alert" style={{ margin: '8px 16px 0' }}><strong>缺少有效主条码（以下 {curBatch.missingBarcodes.length} 个规格已阻断打印，请先在商品管理维护主条码）：</strong><span>{curBatch.missingBarcodes.map(m => `${m.productCode} ${m.colorName}/${m.fitName}/${m.sizeName}`).join('、')}</span>{hasRemainingRequested && <button type="button" className="btn" onClick={() => void handleRefreshRemaining()} disabled={refreshingStale || printing}>{refreshingStale ? '刷新中…' : '刷新剩余规格'}</button>}</div>}
        {!isPrice && widthGroups.length > 1 && <div className="lp-width-bar"><span>检测到多种洗水唛宽度，请逐组换带打印：</span>{widthGroups.map(g => <button key={g.width} type="button" disabled={printing} className={`lp-chip ${selectedWidthGroup === g.width ? 'active' : ''}`} onClick={() => setActiveWidthGroup(g.width)}>{g.width}（{g.qty} 张）</button>)}</div>}
        {editSession?.changed && p.canManageTemplates !== false && <div className="lp-alert lp-alert-ok" style={{ margin: '8px 16px 0' }}><span>检测到你在 BarTender 保存了「{editSession.fileName}」的修改。</span><button type="button" className="btn primary" onClick={() => void handleSyncEditedTemplate()} disabled={syncingEdit || printing}>{syncingEdit ? '同步中…' : '一键同步回 ERP 模板库'}</button></div>}
        {hasInvalidModalQty && <div className="lp-alert lp-alert-danger" role="alert" style={{ margin: '8px 16px 0' }}>张数需为整数（不小于已出纸张数且不超过 1,000,000），请修正后再打印。</div>}
        {errorMsg && <div className="lp-alert lp-alert-danger" role="alert" style={{ margin: '8px 16px 0' }}><span>{errorMsg}</span>{staleDetected && <button type="button" className="btn" onClick={() => void handleRefreshRemaining()} disabled={refreshingStale || printing}>{refreshingStale ? '刷新中…' : '刷新剩余规格'}</button>}{uncertainSkuIds.length > 0 && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>{uncertainSkuIds.map(id => { const it = curBatch.readyItems.find(x => x.skuId === id); const max = remQtyFor(id, requestedItemsState.find(x => x.skuId === id)?.quantity ?? 0); return <label key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><span>{it ? `${it.productCode} ${it.sizeName}` : id} 已出(0~{max})：</span><input type="text" inputMode="numeric" className="lp-qty-input" style={{ width: 64 }} value={uncertainConfirmed[id] ?? '0'} onChange={e => setUncertainConfirmed(prev => ({ ...prev, [id]: e.target.value }))} /></label>; })}<button type="button" className="btn" onClick={resolveUncertainSession} disabled={printing}>确认已出张数并续打剩余</button></span>}</div>}
        {successMsg && <div className="lp-alert lp-alert-ok" role="status" style={{ margin: '8px 16px 0' }}>{successMsg}</div>}
        <div className="lp-modal-body">
          <div className="lp-pane-left">
            {visibleItems.length === 0 ? <div className="lp-empty" style={{ border: 0 }}>没有可打印的就绪明细，请先补齐模板或主条码。</div> : (
              <table className="lp-table">
                <thead><tr><th>款号 / 商品</th><th>颜色 / 版型</th><th>尺码</th><th>线下号型</th>{isPrice ? <th>主条码</th> : <th>宽度</th>}<th className="num">{onQuantityChange ? '张数（可改）' : '张数'}</th></tr></thead>
                <tbody>{visibleItems.map((it, idx) => {
                  const rawVal = qtyInputs[it.skuId] ?? String(it.quantity);
                  const valid = isValidRowQty(it.skuId, rawVal);
                  return (
                    <tr key={`${it.skuId}-${idx}`} className={idx === selectedIdx ? 'selected' : ''} onClick={() => setSelectedIdx(idx)}>
                      <td><div className="lp-code">{it.productCode}</div><div className="lp-muted">{it.productName}</div></td>
                      <td>{it.colorName} / {it.fitName}</td><td><strong>{it.sizeName}</strong></td>
                      <td>{formatLabelSizeText(it.offlineModel, it.offlineSpec, it.sizeName)}</td>
                      {isPrice ? <td className="lp-mono">{it.mainBarcode}</td> : <td>{it.template.careWidth || '—'}</td>}
                      <td className="num" onClick={e => { if (onQuantityChange) e.stopPropagation(); }}>
                        {onQuantityChange ? (
                          <input
                            type="text"
                            inputMode="numeric"
                            aria-label={`${it.productCode} ${it.colorName} ${it.sizeName} 张数`}
                            className={`lp-qty-input ${valid && Number(rawVal.trim()) > 0 ? 'has-qty' : ''}`}
                            style={{ width: 56, height: 26, ...(!valid ? { borderColor: '#f53f3f', color: '#cb2634' } : {}) }}
                            disabled={!canEditQty}
                            value={rawVal}
                            title={hasAnyPrintProgress ? '本批已开始出标，张数已锁定以防重打' : '修改张数将同步回主页面'}
                            onChange={e => handleRowQtyInput(it.skuId, e.target.value)}
                          />
                        ) : (
                          <strong>{it.quantity}</strong>
                        )}
                      </td>
                    </tr>
                  );
                })}</tbody>
              </table>
            )}
          </div>
          <div className="lp-pane-right">
            <div className="lp-preview-head"><strong>实景样张核对</strong>{selectedItem && <button type="button" className="btn" onClick={() => void handleOpenInBarTender()} disabled={printing}>在 BarTender 中打开</button>}</div>
            {selectedItem ? (
              <>
                <div className="lp-preview-stage">
                  {previewLoading && <div className="lp-muted">正在由 BarTender 渲染真实样张…</div>}
                  {!previewLoading && previewPng && <img src={previewPng} alt="BarTender 实景样张" className="lp-preview-img" />}
                  {!previewLoading && !previewPng && (
                    <div className="lp-preview-fallback">
                      <div className="lp-muted">{previewError ?? '连接本机 Windows 小助手后将直接渲染 .btw 文件的真实 PNG 样张'}</div>
                      <dl className="lp-kv"><dt>模板文件</dt><dd>{selectedItem.template.fileName} (v{selectedItem.template.version})</dd><dt>款号</dt><dd>{selectedItem.productCode}</dd><dt>颜色 / 版型</dt><dd>{selectedItem.colorName} / {selectedItem.fitName}</dd><dt>线下号型</dt><dd>{formatLabelSizeText(selectedItem.offlineModel, selectedItem.offlineSpec, selectedItem.sizeName)}</dd>{isPrice && <><dt>主条码</dt><dd className="lp-mono">{selectedItem.mainBarcode}</dd></>}</dl>
                    </div>
                  )}
                </div>
                <div className="lp-replace-strip">
                  <div className="lp-muted">本行自动替换字段（成分、价格与静态表沿用原 .btw 不动）</div>
                  <div className="lp-replace-grid">
                    <div className="lp-replace-cell"><small>颜色 / 版型</small><strong>{selectedItem.colorName} · {selectedItem.fitName}</strong></div>
                    <div className="lp-replace-cell"><small>线下号型 / 规格</small><strong>{formatLabelSizeText(selectedItem.offlineModel, selectedItem.offlineSpec, selectedItem.sizeName)}</strong></div>
                    <div className="lp-replace-cell"><small>{isPrice ? '主条码' : '洗水唛带宽'}</small><strong>{isPrice ? (selectedItem.mainBarcode || '无条码') : (selectedItem.template.careWidth || '未标注')}</strong></div>
                  </div>
                </div>
                <div className="lp-preview-foot">点击左侧任意一行可切换核对；打印深度可点上方「打印深度/首选项」调起驱动设置。</div>
              </>
            ) : <div className="lp-empty" style={{ border: 0 }}>暂无可预览的规格</div>}
          </div>
        </div>
        <div className="lp-modal-foot">
          {printProgress && <span className="lp-muted" style={{ marginRight: 'auto' }}>{printProgress}</span>}
          <button type="button" className="btn" onClick={onClose} disabled={printing}>关闭</button>
          <button type="button" className="btn primary" onClick={() => void handlePrint()} disabled={printing || syncingEdit || refreshingStale || hasInvalidModalQty || remainingItems.length === 0 || !bridgeReady}>{printing ? '正在打印…' : remainingItems.length === 0 ? '全部已发送打印' : `确认打印 ${totalQty} 张${kindLabel}`}</button>
        </div>
      </div>
    </div>
  );
}
