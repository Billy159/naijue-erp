import { useEffect, useMemo, useRef, useState } from 'react';
import { downloadLocalPrintHelper, openLabelInBarTender, pollLabelBarTenderEdit, previewLabelViaBridge, probeLocalPrintBridge, type LocalPrintBridgeStatus } from '../../../components/local-print-bridge.ts';
import { base64ToUint8, createLabelApiClient, formatLabelSizeText, labelTemplateCacheKey, syncTemplatesToLocalBridge, type GarmentScope, type LabelKind, type LabelPrintBatchResult, type LabelProductSearchItem, type LabelProductWorkspace, type LabelSizeDefaultGroup } from './api.ts';
import { LabelPrintModal } from './label-print-modal.tsx';
import { lookupExcelStandardSize, lookupStandardPresetSize, STANDARD_SIZE_PRESETS, type StandardSizePresetId } from './size-reference.ts';
import { ensureLabelPrintingStyles } from './styles.ts';

type PageView = 'print' | 'detail' | 'defaults';
interface RecentProduct { readonly productId: string; readonly productCode: string; readonly productName: string; readonly categoryName: string; readonly retailPrice?: string | null; readonly sizeGroupName?: string; }
const RECENT_STORAGE_KEY = 'naijue_label_recent_products_v1';
const CARE_WIDTH_OPTIONS = ['6.5cm', '5.5cm', '3.5cm', '3.0cm'] as const;
const MAX_PRINT_BATCH_SKUS = 2000;

function loadRecentProducts(): readonly RecentProduct[] {
  try {
    const raw = localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is RecentProduct => Boolean(x && typeof x.productId === 'string' && typeof x.productCode === 'string')).slice(0, 8);
  } catch { return []; }
}
function saveRecentProduct(item: RecentProduct): readonly RecentProduct[] {
  const next = [item, ...loadRecentProducts().filter(x => x.productId !== item.productId)].slice(0, 8);
  try { localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  return next;
}

export interface LabelPrintingPageProps { readonly apiBase?: string; readonly canManageTemplates: boolean; readonly onToast?: (msg: string) => void; readonly onPrintingChange?: (printing: boolean) => void; }

export function LabelPrintingPage(p: LabelPrintingPageProps) {
  const api = useMemo(() => createLabelApiClient(p.apiBase ?? '/api'), [p.apiBase]);
  const [view, setView] = useState<PageView>('print');
  const [labelKind, setLabelKind] = useState<LabelKind>('PRICE_TAG');
  const [bridge, setBridge] = useState<LocalPrintBridgeStatus>({ connected: false, printers: [] });
  const [helperOpen, setHelperOpen] = useState(false);

  const [searchText, setSearchText] = useState(''), [searchOpen, setSearchOpen] = useState(false), [searchResults, setSearchResults] = useState<readonly LabelProductSearchItem[]>([]), [searching, setSearching] = useState(false);
  const [hoverProdId, setHoverProdId] = useState<string | null>(null), [hoverImgUrl, setHoverImgUrl] = useState<string | null>(null);
  const imageCacheRef = useRef<Map<string, string | null>>(new Map());
  const [recentProducts, setRecentProducts] = useState<readonly RecentProduct[]>(loadRecentProducts);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<LabelProductWorkspace | null>(null), [wsLoading, setWsLoading] = useState(false), [wsError, setWsError] = useState<string | null>(null);
  const [qtyMap, setQtyMap] = useState<Record<string, string>>({});
  const [printBatch, setPrintBatch] = useState<{ res: LabelPrintBatchResult; items: readonly { skuId: string; quantity: number }[] } | null>(null), [resolvingBatch, setResolvingBatch] = useState(false);

  const [detailPriceWs, setDetailPriceWs] = useState<LabelProductWorkspace | null>(null), [detailCareWs, setDetailCareWs] = useState<LabelProductWorkspace | null>(null), [detailLoading, setDetailLoading] = useState(false), [detailCareWidth, setDetailCareWidth] = useState(''), [detailFitId, setDetailFitId] = useState('');
  const [detailDraft, setDetailDraft] = useState<Record<string, { offlineModel: string; offlineSpec: string }>>({}), [savingDetail, setSavingDetail] = useState(false), [uploadingKind, setUploadingKind] = useState<LabelKind | null>(null);
  const priceFileRef = useRef<HTMLInputElement | null>(null), careFileRef = useRef<HTMLInputElement | null>(null);
  const [viewTpl, setViewTpl] = useState<{ ws: LabelProductWorkspace; template: NonNullable<LabelProductWorkspace['template']> } | null>(null), [viewTplPng, setViewTplPng] = useState<string | null>(null), [viewTplLoading, setViewTplLoading] = useState(false), [viewTplErr, setViewTplErr] = useState<string | null>(null);
  const [editSession, setEditSession] = useState<{ editId: string; productId: string; labelKind: LabelKind; fileName: string; initialTemplateId: string; initialSha256: string; initialVersion: number; changed: boolean; bytesBase64?: string } | null>(null), [syncingEdit, setSyncingEdit] = useState(false);
  const [defaultGroups, setDefaultGroups] = useState<readonly LabelSizeDefaultGroup[]>([]), [defaultsLoading, setDefaultsLoading] = useState(false), [activeGroupId, setActiveGroupId] = useState(''), [activeFitId, setActiveFitId] = useState(''), [activeScope, setActiveScope] = useState<GarmentScope>('ALL');
  const [defaultDraft, setDefaultDraft] = useState<Record<string, { offlineModel: string; offlineSpec: string }>>({}), [savingDefaults, setSavingDefaults] = useState(false);
  const wsSeqRef = useRef(0), detailSeqRef = useRef(0), resolveSeqRef = useRef(0), prevProductIdRef = useRef<string | null>(null);
  const labelKindRef = useRef<LabelKind>(labelKind); labelKindRef.current = labelKind;
  const selectedProductIdRef = useRef<string | null>(selectedProductId); selectedProductIdRef.current = selectedProductId;
  const detailFitIdRef = useRef<string>(detailFitId); detailFitIdRef.current = detailFitId;
  const detailProductIdRef = useRef<string | null>(null); detailProductIdRef.current = detailPriceWs?.productId ?? detailCareWs?.productId ?? null;
  const viewRef = useRef<PageView>(view); viewRef.current = view;

  const notify = (msg: string) => p.onToast?.(msg);
  useEffect(() => { ensureLabelPrintingStyles(); void probeLocalPrintBridge().then(setBridge); }, []);
  useEffect(() => {
    if (!helperOpen) return;
    const onDocClick = (e: MouseEvent) => { if (!(e.target as HTMLElement | null)?.closest('.lp-helper-wrap')) setHelperOpen(false); };
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, [helperOpen]);

  useEffect(() => {
    if (view !== 'print') return;
    const q = searchText.trim();
    if (!q && !searchOpen) return;
    let cancelled = false; const ctrl = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try { const res = await api.searchProducts({ search: q, labelKind, page: 1, pageSize: 20 }, ctrl.signal); if (!cancelled) setSearchResults(res.items); }
      catch { if (!cancelled) setSearchResults([]); }
      finally { if (!cancelled) setSearching(false); }
    }, 180);
    return () => { cancelled = true; ctrl.abort(); window.clearTimeout(timer); };
  }, [api, searchText, searchOpen, labelKind, view]);

  const loadWorkspace = async (productId: string, kind: LabelKind, resetQty: boolean) => {
    const seq = ++wsSeqRef.current;
    resolveSeqRef.current++;
    setResolvingBatch(false);
    setWsLoading(true); setWsError(null);
    if (resetQty) { setWorkspace(null); setQtyMap({}); setPrintBatch(null); setViewTpl(null); }
    try {
      const ws = await api.readProductWorkspace(productId, kind);
      if (wsSeqRef.current === seq) {
        setWorkspace(ws);
        setRecentProducts(saveRecentProduct({ productId: ws.productId, productCode: ws.productCode, productName: ws.productName, categoryName: ws.categoryName, retailPrice: ws.retailPrice, sizeGroupName: ws.sizeGroupName }));
      }
    } catch (err) {
      if (wsSeqRef.current === seq) setWsError(err instanceof Error ? err.message : '加载商品规格失败');
    } finally {
      if (wsSeqRef.current === seq) setWsLoading(false);
    }
  };

  useEffect(() => {
    if (!selectedProductId) return;
    // 同款在价格牌/洗水唛间切换时有意保留已填张数（先打价格牌再切洗水唛同批打印），仅切换货号时清空
    const changedProduct = prevProductIdRef.current !== selectedProductId;
    prevProductIdRef.current = selectedProductId;
    void loadWorkspace(selectedProductId, labelKind, changedProduct);
  }, [selectedProductId, labelKind]);

  const loadProductDetail = async (productId: string, keepFitId?: string, preserveDraft = false, syncCareWidth = false) => {
    const seq = ++detailSeqRef.current;
    setDetailLoading(true);
    const sameProduct = detailProductIdRef.current === productId;
    if (!sameProduct) {
      detailProductIdRef.current = null;
      setDetailPriceWs(null);
      setDetailCareWs(null);
      setDetailFitId('');
      setDetailDraft({});
    }
    try {
      const [priceWs, careWs] = await Promise.all([
        api.readProductWorkspace(productId, 'PRICE_TAG'),
        api.readProductWorkspace(productId, 'CARE_LABEL'),
      ]);
      if (detailSeqRef.current !== seq) return;
      detailProductIdRef.current = priceWs.productId;
      setDetailPriceWs(priceWs);
      setDetailCareWs(careWs);
      if (!sameProduct || syncCareWidth) {
        setDetailCareWidth(careWs.template?.careWidth ?? '');
      }
      const desiredFitId = preserveDraft && sameProduct ? detailFitIdRef.current : keepFitId;
      const fitId = desiredFitId && priceWs.fits.some(f => f.fitId === desiredFitId) ? desiredFitId : (priceWs.fits[0]?.fitId ?? '');
      const keptSameFit = preserveDraft && sameProduct && fitId === detailFitIdRef.current;
      if (!keptSameFit) {
        setDetailFitId(fitId);
        const draft: Record<string, { offlineModel: string; offlineSpec: string }> = {};
        for (const item of priceWs.fitSizeMappings.find(f => f.fitId === fitId)?.items ?? []) {
          draft[item.sizeId] = { offlineModel: item.overrideModel, offlineSpec: item.overrideSpec };
        }
        setDetailDraft(draft);
      }
    } catch (err) {
      if (detailSeqRef.current === seq) notify(err instanceof Error ? err.message : '加载模板与号型配置失败');
    } finally {
      if (detailSeqRef.current === seq) setDetailLoading(false);
    }
  };

  const openProductDetail = () => { if (!selectedProductId) return; setView('detail'); void loadProductDetail(selectedProductId, undefined, false, true); };
  const switchDetailFit = (fitId: string) => {
    setDetailFitId(fitId);
    const src = detailPriceWs ?? detailCareWs, draft: Record<string, { offlineModel: string; offlineSpec: string }> = {};
    for (const item of src?.fitSizeMappings.find(f => f.fitId === fitId)?.items ?? []) draft[item.sizeId] = { offlineModel: item.overrideModel, offlineSpec: item.overrideSpec };
    setDetailDraft(draft);
  };
  const loadDefaultMappings = async () => {
    setDefaultsLoading(true);
    try {
      const res = await api.readDefaultSizeMappings(); setDefaultGroups(res.groups);
      if (res.groups.length > 0) setActiveGroupId(prev => (prev && res.groups.some(g => g.sizeGroupId === prev) ? prev : res.groups[0]!.sizeGroupId));
    } catch (err) { notify(err instanceof Error ? err.message : '加载号型对照失败'); }
    finally { setDefaultsLoading(false); }
  };
  useEffect(() => { if (view === 'defaults') void loadDefaultMappings(); }, [view]);
  const activeGroup = useMemo(() => defaultGroups.find(g => g.sizeGroupId === activeGroupId) ?? null, [defaultGroups, activeGroupId]);
  useEffect(() => {
    if (!activeGroup) return;
    const fitFilter = activeFitId || null, draft: Record<string, { offlineModel: string; offlineSpec: string }> = {};
    for (const sz of activeGroup.sizes) {
      const exact = activeGroup.mappings.find(m => m.sizeId === sz.sizeId && m.fitId === fitFilter && m.garmentScope === activeScope);
      draft[sz.sizeId] = { offlineModel: exact?.offlineModel ?? '', offlineSpec: exact?.offlineSpec ?? '' };
    }
    setDefaultDraft(draft);
  }, [activeGroup, activeFitId, activeScope]);
  useEffect(() => {
    if (!editSession || editSession.changed) return;
    const currentEditId = editSession.editId;
    const timer = window.setInterval(async () => {
      try { const res = await pollLabelBarTenderEdit(currentEditId); const b64 = res.bytesBase64; if (res.changed && b64) setEditSession(prev => prev && prev.editId === currentEditId ? { ...prev, changed: true, bytesBase64: b64 } : prev); }
      catch { /* ignore */ }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [editSession]);
  const isValidQtyText = (v: string) => { const t = v.trim(); return t === '' || (/^[0-9]+$/.test(t) && Number(t) <= 1_000_000); };
  const activeSkuSet = useMemo(() => {
    const s = new Set<string>(), visibleSizeIds = new Set((workspace?.sizes ?? []).map(sz => sz.sizeId));
    for (const row of workspace?.rows ?? []) for (const c of row.cells) if (visibleSizeIds.has(c.sizeId) && (labelKind !== 'PRICE_TAG' || c.mainBarcode)) s.add(c.skuId);
    return s;
  }, [workspace, labelKind]);
  const hasInvalidQty = useMemo(() => Object.entries(qtyMap).some(([id, v]) => activeSkuSet.has(id) && !isValidQtyText(v)), [qtyMap, activeSkuSet]);
  const totalSelectedQty = useMemo(() => Object.entries(qtyMap).reduce((s, [id, v]) => {
    if (!activeSkuSet.has(id)) return s;
    const t = v.trim(), n = /^[0-9]+$/.test(t) ? Number(t) : 0; return Number.isSafeInteger(n) && n > 0 && n <= 1_000_000 ? s + n : s;
  }, 0), [qtyMap, activeSkuSet]);
  const selectedSkuCount = useMemo(() => Object.entries(qtyMap).filter(([id, v]) => {
    if (!activeSkuSet.has(id)) return false;
    const t = v.trim(), n = /^[0-9]+$/.test(t) ? Number(t) : 0; return Number.isSafeInteger(n) && n > 0 && n <= 1_000_000;
  }).length, [qtyMap, activeSkuSet]);
  const exceedsBatchLimit = selectedSkuCount > MAX_PRINT_BATCH_SKUS, bridgeReady = bridge.connected && (bridge.version ?? 0) >= 9 && bridge.bartenderReady === true;
  const handleBumpAllPlus2 = () => {
    if (!workspace) return;
    if (activeSkuSet.size > MAX_PRINT_BATCH_SKUS) { notify(`该商品可打印规格（${activeSkuSet.size} 个）超过单次打印上限 ${MAX_PRINT_BATCH_SKUS} 个，请分批填写`); return; }
    setQtyMap(prev => {
      const next = { ...prev };
      for (const skuId of activeSkuSet) { const cur = (prev[skuId] ?? '').trim(); next[skuId] = String(Math.min(1_000_000, (/^[0-9]+$/.test(cur) ? Number(cur) : 0) + 2)); }
      return next;
    });
  };
  const handleResolveAndOpenModal = async (items: readonly { skuId: string; quantity: number }[]) => {
    if (items.length === 0) { notify('请先填写至少一个尺码的打印张数'); return; }
    const seq = ++resolveSeqRef.current, reqProductId = selectedProductIdRef.current, reqKind = labelKindRef.current;
    setResolvingBatch(true); setWsError(null);
    try {
      const res = await api.resolvePrintBatch({ labelKind: reqKind, items });
      if (resolveSeqRef.current === seq && selectedProductIdRef.current === reqProductId && labelKindRef.current === reqKind) setPrintBatch({ res, items });
    } catch (err) {
      if (resolveSeqRef.current === seq && selectedProductIdRef.current === reqProductId && labelKindRef.current === reqKind) setWsError(err instanceof Error ? err.message : '准备打印数据失败');
    } finally { if (resolveSeqRef.current === seq) setResolvingBatch(false); }
  };

  const handleOpenTemplateInBarTender = async (productId: string, kind: LabelKind, template: NonNullable<LabelProductWorkspace['template']>) => {
    const status = await probeLocalPrintBridge(); setBridge(status);
    if (!status.connected || (status.version ?? 0) < 9 || !status.bartenderReady) { notify('请先安装并启动最新版 Windows 打印小助手（含 BarTender 10.1）'); return; }
    try {
      const shaMap = await syncTemplatesToLocalBridge(api, [template]);
      const actualSha = shaMap.get(labelTemplateCacheKey(template)) ?? template.sha256;
      const opened = await openLabelInBarTender({ sha256: actualSha, fileName: template.fileName });
      setEditSession({ editId: opened.editId, productId, labelKind: kind, fileName: template.fileName, initialTemplateId: template.id, initialSha256: opened.initialSha256, initialVersion: template.version, changed: false });
      notify(`已在 BarTender 中打开「${template.fileName}」，保存后可一键同步回 ERP`);
    } catch (err) { notify(err instanceof Error ? err.message : '打开 BarTender 失败'); }
  };

  const handleSyncEdited = async () => {
    if (!editSession) return;
    setSyncingEdit(true);
    try {
      const latest = await pollLabelBarTenderEdit(editSession.editId);
      if (!latest.changed || !latest.bytesBase64) {
        setEditSession(prev => prev && prev.editId === editSession.editId ? { ...prev, changed: false } : prev);
        notify('当前本地文件与打开时一致，无需同步');
        return;
      }
      await api.uploadTemplate({ productId: editSession.productId, labelKind: editSession.labelKind, fileName: editSession.fileName, careWidth: null, expectedTemplateId: editSession.initialTemplateId, expectedSha256: editSession.initialSha256, expectedVersion: editSession.initialVersion, bytes: base64ToUint8(latest.bytesBase64) });
      const { productId: pid, labelKind: kind } = editSession; setEditSession(null); notify('模板修改已同步回 ERP 模板库');
      setViewTpl(prev => prev && prev.ws.productId === pid && prev.template.labelKind === kind ? null : prev);
      if (selectedProductIdRef.current === pid && labelKindRef.current === kind) void loadWorkspace(pid, kind, false);
      if (viewRef.current === 'detail' && selectedProductIdRef.current === pid) void loadProductDetail(pid, detailFitIdRef.current, true);
    } catch (err) { notify(err instanceof Error ? err.message : '同步模板失败'); }
    finally { setSyncingEdit(false); }
  };

  const handleUploadTemplate = async (productId: string, kind: LabelKind, file: File, careWidth: string | null) => {
    setUploadingKind(kind);
    try {
      const meta = await api.uploadTemplate({ productId, labelKind: kind, fileName: file.name, careWidth: kind === 'CARE_LABEL' ? careWidth : null, bytes: await file.arrayBuffer() });
      notify(`已上传「${meta.fileName}」(v${meta.version})${meta.detectedFields.warning ? ` · 提示：${meta.detectedFields.warning}` : ''}`);
      setViewTpl(prev => prev && prev.ws.productId === productId && prev.template.labelKind === kind ? null : prev);
      if (selectedProductIdRef.current === productId) {
        void loadWorkspace(productId, labelKindRef.current, false);
        if (viewRef.current === 'detail') void loadProductDetail(productId, detailFitIdRef.current, true, kind === 'CARE_LABEL');
      }
    } catch (err) { notify(err instanceof Error ? err.message : '上传模板失败'); }
    finally { setUploadingKind(null); }
  };

  const handleUpdateCareWidth = async () => {
    const tpl = detailCareWs?.template;
    if (!detailCareWs || !tpl || !p.canManageTemplates || !detailCareWidth.trim()) return;
    const pid = detailCareWs.productId;
    setUploadingKind('CARE_LABEL');
    try {
      const dl = await api.downloadTemplateBytes(pid, 'CARE_LABEL');
      await api.uploadTemplate({ productId: pid, labelKind: 'CARE_LABEL', fileName: tpl.fileName, careWidth: detailCareWidth.trim(), expectedTemplateId: tpl.id, expectedSha256: dl.sha256 ?? tpl.sha256, expectedVersion: tpl.version, bytes: dl.bytes });
      notify(`洗水唛宽度已更新为 ${detailCareWidth.trim()}`);
      if (selectedProductIdRef.current === pid) {
        void loadProductDetail(pid, detailFitId, true, true);
        void loadWorkspace(pid, labelKindRef.current, false);
      }
    } catch (err) { notify(err instanceof Error ? err.message : '更新宽度失败'); }
    finally { setUploadingKind(null); }
  };

  const handleDeleteTemplate = async (productId: string, productCode: string, kind: LabelKind) => {
    if (!window.confirm(`确认删除 ${productCode} 的${kind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}模板吗？`)) return;
    setUploadingKind(kind);
    try {
      await api.deleteTemplate(productId, kind);
      notify('已删除模板');
      if (selectedProductIdRef.current === productId) {
        if (kind === 'CARE_LABEL') setDetailCareWidth('');
        setViewTpl(prev => prev && prev.ws.productId === productId && prev.template.labelKind === kind ? null : prev);
        void loadWorkspace(productId, labelKindRef.current, false);
        if (viewRef.current === 'detail') void loadProductDetail(productId, detailFitIdRef.current, true, kind === 'CARE_LABEL');
      }
    } catch (err) { notify(err instanceof Error ? err.message : '删除失败'); }
    finally { setUploadingKind(null); }
  };

  const handleApplyPresetToDetail = (presetId: StandardSizePresetId) => {
    const baseWs = detailPriceWs ?? detailCareWs;
    if (!baseWs || !detailFitId) return;
    const fitName = baseWs.fits.find(f => f.fitId === detailFitId)?.fitName ?? '';
    const presetLabel = STANDARD_SIZE_PRESETS.find(x => x.id === presetId)?.label ?? presetId;
    let filled = 0;
    const next: Record<string, { offlineModel: string; offlineSpec: string }> = { ...detailDraft };
    for (const sz of baseWs.sizes) {
      const hit = lookupStandardPresetSize(presetId, fitName, sz.sizeName);
      if (hit) { next[sz.sizeId] = { offlineModel: hit.offlineModel, offlineSpec: hit.offlineSpec }; filled++; }
    }
    setDetailDraft(next);
    notify(filled > 0 ? `已按「${presetLabel}」填入 ${filled} 个尺码，可微调后点「保存号型」生效` : `当前尺码组暂无可匹配「${presetLabel}」的尺码`);
  };

  const pickSampleForTemplate = (ws: LabelProductWorkspace, kind: LabelKind) => {
    const sizeById = new Map(ws.sizes.map(s => [s.sizeId, s.sizeName]));
    for (const row of ws.rows) for (const c of row.cells) {
      if (kind === 'PRICE_TAG' && !c.mainBarcode) continue;
      return { colorName: row.colorName, fitName: row.fitName, sizeName: sizeById.get(c.sizeId) ?? '', offlineModel: c.offlineModel, offlineSpec: c.offlineSpec, mainBarcode: c.mainBarcode };
    }
    const firstRow = ws.rows[0], firstCell = firstRow?.cells[0];
    return { colorName: firstRow?.colorName ?? '标准色', fitName: firstRow?.fitName ?? '标准', sizeName: firstCell ? (sizeById.get(firstCell.sizeId) ?? '') : (ws.sizes[0]?.sizeName ?? ''), offlineModel: firstCell?.offlineModel ?? '', offlineSpec: firstCell?.offlineSpec ?? '', mainBarcode: firstCell?.mainBarcode ?? null };
  };

  useEffect(() => {
    if (!viewTpl) { setViewTplPng(null); setViewTplErr(null); setViewTplLoading(false); return; }
    let cancelled = false; const ctrl = new AbortController();
    setViewTplPng(null); setViewTplErr(null); setViewTplLoading(true);
    void (async () => {
      try {
        const st = await probeLocalPrintBridge(ctrl.signal);
        if (cancelled) return;
        setBridge(st);
        if (!st.connected || (st.version ?? 0) < 9 || !st.bartenderReady) { setViewTplErr('连接本机 Windows 小助手后将直接渲染 .btw 文件的真实 PNG 样张'); return; }
        const shaMap = await syncTemplatesToLocalBridge(api, [viewTpl.template], ctrl.signal);
        const actualSha = shaMap.get(labelTemplateCacheKey(viewTpl.template)) ?? viewTpl.template.sha256;
        const sample = pickSampleForTemplate(viewTpl.ws, viewTpl.template.labelKind);
        const res = await previewLabelViaBridge({ sha256: actualSha, barcode: viewTpl.template.labelKind === 'PRICE_TAG' ? sample.mainBarcode : null, sizeText: formatLabelSizeText(sample.offlineModel, sample.offlineSpec, sample.sizeName), colorText: sample.colorName, fitText: sample.fitName }, ctrl.signal);
        if (!cancelled) setViewTplPng(res.pngDataUrl || null);
      } catch (err) {
        if (!cancelled && !ctrl.signal.aborted) setViewTplErr(err instanceof Error ? err.message : '加载样张预览失败');
      } finally { if (!cancelled) setViewTplLoading(false); }
    })();
    return () => { cancelled = true; ctrl.abort(); };
  }, [api, viewTpl]);

  const hoverCandidateList: readonly (LabelProductSearchItem | RecentProduct)[] = !searchText.trim() && recentProducts.length > 0 ? recentProducts : searchResults;
  const activeHoverProd = hoverCandidateList.find(it => it.productId === hoverProdId) ?? hoverCandidateList[0] ?? null;
  const activeHoverProdId = searchOpen ? (activeHoverProd?.productId ?? null) : null;
  useEffect(() => {
    if (!activeHoverProdId) { setHoverImgUrl(null); return; }
    if (imageCacheRef.current.has(activeHoverProdId)) { setHoverImgUrl(imageCacheRef.current.get(activeHoverProdId) ?? null); return; }
    let cancelled = false; const ctrl = new AbortController(); setHoverImgUrl(null);
    const base = (p.apiBase ?? '/api').replace(/\/+$/, '');
    void fetch(`${base}/products/images/query`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: activeHoverProdId }), signal: ctrl.signal })
      .then(async r => { if (!r.ok) return; const data = await r.json() as { images?: readonly { thumbnailUrl?: string }[] } | null; const url = data?.images?.[0]?.thumbnailUrl ?? null; imageCacheRef.current.set(activeHoverProdId, url); if (!cancelled) setHoverImgUrl(url); })
      .catch(() => { if (!cancelled) setHoverImgUrl(null); });
    return () => { cancelled = true; ctrl.abort(); };
  }, [activeHoverProdId, p.apiBase]);

  const handleSaveDetailOverrides = async () => {
    const baseWs = detailPriceWs ?? detailCareWs;
    if (!baseWs || !detailFitId) return;
    const pid = baseWs.productId;
    setSavingDetail(true);
    try {
      await api.saveProductSizeOverrides({ productId: pid, fitId: detailFitId, items: baseWs.sizes.map(sz => ({ sizeId: sz.sizeId, offlineModel: detailDraft[sz.sizeId]?.offlineModel ?? '', offlineSpec: detailDraft[sz.sizeId]?.offlineSpec ?? '' })) });
      notify('已保存本款号型配置');
      if (selectedProductIdRef.current === pid) {
        await loadProductDetail(pid, detailFitId, false);
        if (selectedProductIdRef.current === pid) void loadWorkspace(pid, labelKindRef.current, false);
      }
    } catch (err) { notify(err instanceof Error ? err.message : '保存本款号型失败'); }
    finally { setSavingDetail(false); }
  };

  const handleResetDetailOverrides = async () => {
    const baseWs = detailPriceWs ?? detailCareWs;
    if (!baseWs || !detailFitId) return;
    const pid = baseWs.productId;
    setSavingDetail(true);
    try {
      await api.resetProductSizeOverrides(pid, detailFitId);
      notify('已恢复当前版型的尺码组默认号型');
      if (selectedProductIdRef.current === pid) {
        setDetailDraft({});
        await loadProductDetail(pid, detailFitId);
        if (selectedProductIdRef.current === pid) void loadWorkspace(pid, labelKindRef.current, false);
      }
    } catch (err) { notify(err instanceof Error ? err.message : '恢复默认失败'); }
    finally { setSavingDetail(false); }
  };

  const handleFillExcelReference = () => {
    if (!activeGroup) return;
    if (activeGroup.sizeGroupName.includes('女') && activeScope === 'ALL') {
      notify('女装上装胸围与下装腰围不同，请先切换为「仅上装」或「仅裤装」后再填入国标参考');
      return;
    }
    const fitName = activeGroup.fits.find(f => f.fitId === activeFitId)?.fitName ?? '';
    let filled = 0;
    const next: Record<string, { offlineModel: string; offlineSpec: string }> = { ...defaultDraft };
    for (const sz of activeGroup.sizes) {
      const cur = next[sz.sizeId];
      if (cur && (cur.offlineModel.trim() || cur.offlineSpec.trim())) continue;
      const ref = lookupExcelStandardSize(activeGroup.sizeGroupName, fitName, activeScope, sz.sizeName);
      if (ref) { next[sz.sizeId] = { offlineModel: ref.offlineModel, offlineSpec: ref.offlineSpec }; filled++; }
    }
    setDefaultDraft(next);
    notify(filled > 0 ? `已按奈爵标准对照填入 ${filled} 个空白尺码，点击「保存」生效` : '当前尺码均已填写或暂无可自动匹配的国标参考');
  };

  const handleSaveDefaults = async () => {
    if (!activeGroup) return;
    setSavingDefaults(true);
    try {
      await api.saveDefaultSizeMappings({ sizeGroupId: activeGroup.sizeGroupId, fitId: activeFitId || null, garmentScope: activeScope, items: activeGroup.sizes.map(sz => ({ sizeId: sz.sizeId, offlineModel: defaultDraft[sz.sizeId]?.offlineModel ?? '', offlineSpec: defaultDraft[sz.sizeId]?.offlineSpec ?? '' })) });
      notify('已保存尺码组默认号型'); void loadDefaultMappings();
    } catch (err) { notify(err instanceof Error ? err.message : '保存号型对照失败'); }
    finally { setSavingDefaults(false); }
  };

  const rawDetailBaseWs = detailPriceWs ?? detailCareWs;
  const detailBaseWs = rawDetailBaseWs && rawDetailBaseWs.productId === selectedProductId ? rawDetailBaseWs : null;
  const detailFitName = detailBaseWs?.fits.find(f => f.fitId === detailFitId)?.fitName ?? '';
  const activeTemplate = !wsLoading && workspace?.template?.labelKind === labelKind ? workspace.template : null;

  return (
    <div className="lp-page">
      {editSession?.changed && p.canManageTemplates && (
        <div className="lp-alert lp-alert-ok">
          <span>检测到你在 BarTender 中保存了「{editSession.fileName}」的修改，是否同步回 ERP 模板库？</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setEditSession(null)} disabled={syncingEdit}>暂不同步</button>
            <button type="button" className="btn primary" onClick={() => void handleSyncEdited()} disabled={syncingEdit}>{syncingEdit ? '同步中…' : '一键同步回 ERP'}</button>
          </div>
        </div>
      )}

      {/* ==================== VIEW 1: 主工作台（严格对齐库存状况表 4 层结构） ==================== */}
      {view === 'print' && (
        <>
          {!bridgeReady && (
            <div className="lp-alert lp-alert-warn">
              <span>本机打印小助手未连接（127.0.0.1:19877），打印与 BarTender 实景预览暂不可用。</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" className="btn" onClick={() => downloadLocalPrintHelper('windows')}>下载 Windows 小助手</button>
                <button type="button" className="btn" onClick={() => void probeLocalPrintBridge().then(setBridge)}>重新检测</button>
              </div>
            </div>
          )}

          {/* 第 1 层：页头（左纯标题，右低频工具） */}
          <div className="lp-head">
            <h1>标签打印</h1>
            <div className="lp-head-actions">
              {p.canManageTemplates && <button type="button" className="lp-head-action" onClick={() => setView('defaults')}>尺码组默认号型</button>}
              <div className="lp-helper-wrap">
                <button type="button" className="lp-head-action" onClick={() => setHelperOpen(v => !v)}>
                  <span className={`lp-dot ${bridgeReady ? 'ok' : 'warn'}`} />
                  <span>打印小助手</span>
                </button>
                {helperOpen && (
                  <div className="lp-pop lp-helper-pop">
                    <div style={{ fontWeight: 600, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className={`lp-dot ${bridgeReady ? 'ok' : 'warn'}`} />
                      <span>{bridgeReady ? `本机小助手 v${bridge.version} 已就绪` : '本机打印小助手未连接'}</span>
                    </div>
                    <div className="lp-muted" style={{ marginBottom: 10, lineHeight: 1.5 }}>
                      {bridgeReady ? '已连接 127.0.0.1:19877 · BarTender 10.1 可用。换新电脑使用时可在此直接下载安装。' : '未检测到本机小助手（127.0.0.1:19877），请先下载安装 Windows 小助手并启动。'}
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button type="button" className="btn" onClick={() => { downloadLocalPrintHelper('windows'); setHelperOpen(false); }}>下载 Windows 小助手</button>
                      <button type="button" className="btn" onClick={() => { void probeLocalPrintBridge().then(st => { setBridge(st); notify(st.connected ? `已检测到小助手 v${st.version}` : '未检测到本机打印小助手'); }); setHelperOpen(false); }}>重新检测</button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 第 2 层：独立查询与标签类型行 */}
          <section className="lp-query" aria-label="商品查询与标签类型">
            <div className="lp-query-field">
              <label className="lp-query-label" htmlFor="lp-product-search">商品</label>
              <div className="lp-search-wrap">
                <input id="lp-product-search" type="text" className="lp-search-input" placeholder="搜索货号、尾号或商品名称（如 5351 / 休闲西服）" value={searchText} onFocus={() => setSearchOpen(true)} onBlur={() => window.setTimeout(() => setSearchOpen(false), 180)} onChange={e => { setSearchText(e.target.value); setSearchOpen(true); }} />
                {searchOpen && (
                  <div className="lp-picker-pop">
                    <div className="lp-picker-list">
                      <div className="lp-dropdown-head">{searchText.trim() ? '搜索结果' : recentProducts.length > 0 ? '最近打印' : '商品列表'}</div>
                      {!searchText.trim() && recentProducts.length > 0 && recentProducts.map(item => (
                        <div key={`recent-${item.productId}`} className="lp-dropdown-item" onMouseEnter={() => setHoverProdId(item.productId)} onMouseDown={e => { e.preventDefault(); setSelectedProductId(item.productId); setSearchText(`${item.productCode} ${item.productName}`); setSearchOpen(false); }}>
                          <div><span className="lp-code">{item.productCode}</span> <span>{item.productName}</span>{item.categoryName && <span className="lp-muted"> · {item.categoryName}</span>}</div><span className="lp-muted">最近</span>
                        </div>
                      ))}
                      {(searchText.trim() || recentProducts.length === 0) && (<>
                        {searching && <div className="lp-dropdown-item lp-muted">搜索中…</div>}
                        {!searching && searchResults.length === 0 && <div className="lp-dropdown-item lp-muted">未找到匹配商品</div>}
                        {!searching && searchResults.map(item => (
                          <div key={item.productId} className="lp-dropdown-item" onMouseEnter={() => setHoverProdId(item.productId)} onMouseDown={e => { e.preventDefault(); setSelectedProductId(item.productId); setSearchText(`${item.productCode} ${item.productName}`); setSearchOpen(false); }}>
                            <div><span className="lp-code">{item.productCode}</span> <span>{item.productName}</span>{item.categoryName && <span className="lp-muted"> · {item.categoryName}</span>}</div>
                            <span className={`lp-badge ${item.template ? 'lp-badge-ok' : 'lp-badge-warn'}`}>{item.template ? `已传 v${item.template.version}` : '未传'}</span>
                          </div>
                        ))}
                      </>)}
                    </div>
                    {activeHoverProd && (
                      <aside className="lp-picker-card" onMouseDown={e => e.preventDefault()}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, fontWeight: 600, color: 'var(--ca-ink-2)' }}>
                          <span>商品资料</span>
                          {'seasonName' in activeHoverProd && typeof activeHoverProd.seasonName === 'string' && activeHoverProd.seasonName ? <span className="lp-badge lp-badge-muted">{activeHoverProd.seasonName}</span> : null}
                        </div>
                        <div className="lp-picker-photo">{hoverImgUrl ? <img src={hoverImgUrl} alt={activeHoverProd.productName} /> : <span className="lp-muted">暂无款式图</span>}</div>
                        <div className="lp-picker-meta">
                          <div><small>款号</small><span className="lp-mono">{activeHoverProd.productCode}</span></div>
                          <div><small>零售价</small><span>{activeHoverProd.retailPrice ? `¥${activeHoverProd.retailPrice}` : '—'}</span></div>
                          <div><small>分类</small><span>{activeHoverProd.categoryName || '—'}</span></div>
                          <div><small>尺码组</small><span>{activeHoverProd.sizeGroupName || '—'}</span></div>
                        </div>
                      </aside>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="lp-query-field">
              <span className="lp-query-label">标签类型</span>
              <div className="lp-seg" role="group" aria-label="标签类型">
                <button type="button" className={labelKind === 'PRICE_TAG' ? 'active' : ''} onClick={() => setLabelKind('PRICE_TAG')}>价格牌</button>
                <button type="button" className={labelKind === 'CARE_LABEL' ? 'active' : ''} onClick={() => setLabelKind('CARE_LABEL')}>洗水唛</button>
              </div>
            </div>
          </section>

          {wsError && <div className="lp-alert lp-alert-danger" role="alert">{wsError}</div>}
          {!selectedProductId && <div className="lp-empty">请在上方搜索并选择要打印{labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}的商品款号；也可以直接在调拨单、销货单、进货单详情页点击「整单打印」或单行「打价格牌」。</div>}
          {wsLoading && !workspace && <div className="lp-empty">正在加载商品尺码矩阵…</div>}

          {workspace && (
            <>
              {/* 第 3 层：紧凑结果工具条（贴在矩阵上方） */}
              <div className="lp-result-tools">
                <div className="lp-stats">
                  <span className="lp-code">{workspace.productCode}</span>
                  <strong>{workspace.productName}</strong>
                  {wsLoading ? (
                    <span className="lp-stats-meta">正在切换{labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}模板…</span>
                  ) : activeTemplate ? (
                    <>
                      <span className="lp-badge lp-badge-ok">已上传{labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'} .btw{activeTemplate.careWidth ? ` · ${activeTemplate.careWidth}` : ''}</span>
                      <span className="lp-stats-meta">{activeTemplate.fileName} · {activeTemplate.updatedAt.slice(0, 16).replace('T', ' ')}（{activeTemplate.updatedByName}）</span>
                    </>
                  ) : (
                    <>
                      <span className="lp-badge lp-badge-warn">未上传{labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'} .btw</span>
                      <span className="lp-stats-meta">请先上传模板后再打印</span>
                    </>
                  )}
                </div>
                <div className="lp-result-actions">
                  {activeTemplate && <button type="button" className="lp-plain-action" onClick={() => setViewTpl({ ws: workspace, template: activeTemplate })}>查看模板</button>}
                  <button type="button" className="lp-plain-action" style={!wsLoading && !activeTemplate ? { fontWeight: 600 } : undefined} onClick={openProductDetail}>{wsLoading || activeTemplate ? '模板与号型' : `上传${labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}模板`}</button>
                </div>
              </div>

              {activeTemplate?.detectedFields.warning && <div className="lp-alert lp-alert-warn">模板检查提示：{activeTemplate.detectedFields.warning}</div>}

              {/* 第 4 层：颜色 × 版型 × 尺码矩阵 */}
              <div className="lp-matrix-wrap">
                <table className="lp-matrix">
                  <thead>
                    <tr>
                      <th className="left" style={{ width: 92 }}>颜色</th>
                      <th className="left" style={{ width: 76 }}>版型</th>
                      {workspace.sizes.map(sz => <th key={sz.sizeId}>{sz.sizeName}</th>)}
                      <th style={{ width: 72 }}>小计</th>
                    </tr>
                  </thead>
                  <tbody>
                    {workspace.rows.length === 0 ? (
                      <tr><td colSpan={3 + workspace.sizes.length} className="lp-empty" style={{ border: 0 }}>该商品暂无已启用的 SKU 规格</td></tr>
                    ) : workspace.rows.map(row => {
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
                          <td className="left"><strong>{row.colorName}</strong></td>
                          <td className="left" style={{ color: 'var(--ca-ink-2)' }}>{row.fitName}</td>
                          {workspace.sizes.map(sz => {
                            const cell = cellBySize.get(sz.sizeId);
                            if (!cell) return <td key={sz.sizeId} className="lp-muted">—</td>;
                            const missingBc = labelKind === 'PRICE_TAG' && !cell.mainBarcode;
                            const val = qtyMap[cell.skuId] ?? '';
                            const valid = isValidQtyText(val);
                            const sizeText = formatLabelSizeText(cell.offlineModel, cell.offlineSpec, sz.sizeName);
                            return (
                              <td key={sz.sizeId}>
                                <div className="lp-cell-box">
                                  {missingBc ? <input type="text" className="lp-qty-input" value="无条码" disabled title="该尺码缺少主条码，无法打印价格牌；切至洗水唛可正常打印" /> : (
                                    <input type="text" inputMode="numeric" aria-label={`${row.colorName} ${row.fitName} ${sz.sizeName} 张数`} className={`lp-qty-input ${valid && Number(val.trim()) > 0 ? 'has-qty' : ''}`} style={!valid ? { borderColor: '#f53f3f', color: '#cb2634' } : undefined} placeholder="0" disabled={resolvingBatch} value={val} onChange={e => setQtyMap(prev => ({ ...prev, [cell.skuId]: e.target.value }))} />
                                  )}
                                  <span className="lp-cell-model" title={sizeText}>{sizeText}</span>
                                </div>
                              </td>
                            );
                          })}
                          <td style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{rowSum}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="lp-foot">
                <div className="lp-foot-left">
                  <span className="lp-total">合计：<strong>{totalSelectedQty}</strong> 张</span>
                  <button type="button" className="btn" onClick={handleBumpAllPlus2} disabled={resolvingBatch || hasInvalidQty || workspace.rows.length === 0}>全尺码 +2</button>
                  <button type="button" className="btn" onClick={() => setQtyMap({})} disabled={resolvingBatch || Object.values(qtyMap).every(v => v.trim() === '')}>清空</button>
                  {hasInvalidQty && <span style={{ color: '#cb2634', fontSize: 12 }}>存在无效或超限数量（需为 0~1,000,000 整数）</span>}
                  {exceedsBatchLimit && <span style={{ color: '#cb2634', fontSize: 12 }}>单次最多打印 {MAX_PRINT_BATCH_SKUS} 个规格（当前 {selectedSkuCount} 个），请分批填数</span>}
                </div>
                <button type="button" className="btn primary" disabled={hasInvalidQty || exceedsBatchLimit || totalSelectedQty === 0 || !activeTemplate || resolvingBatch} onClick={() => {
                  if (hasInvalidQty) { setWsError('存在无效或超限打印张数，请修正后再打印'); return; }
                  void handleResolveAndOpenModal(Object.entries(qtyMap).filter(([skuId]) => activeSkuSet.has(skuId)).map(([skuId, raw]) => ({ skuId, quantity: Number(raw.trim()) })).filter(it => Number.isSafeInteger(it.quantity) && it.quantity > 0));
                }}>{resolvingBatch ? '准备中…' : '打印预览'}</button>
              </div>
            </>
          )}
        </>
      )}

      {/* ==================== VIEW 2: 该款二级详情页（复用系统 .pc-detail-workbench） ==================== */}
      {view === 'detail' && (
        <div className="pc-detail-workbench">
          <div className="pc-detail-sticky">
            <div className="gold-head iw-head pc-page-head">
              <h1>{detailBaseWs ? `${detailBaseWs.productCode} · ${detailBaseWs.productName}` : '模板与号型配置'}</h1>
              <div className="actions iw-head-actions">
                <button type="button" className="btn" disabled={savingDetail || uploadingKind !== null} onClick={() => setView('print')}>返回打标</button>
                {p.canManageTemplates && detailBaseWs && detailFitId && (
                  <button type="button" className="btn primary" disabled={savingDetail || detailLoading || uploadingKind !== null} onClick={() => void handleSaveDetailOverrides()}>{savingDetail ? '保存中…' : '保存号型'}</button>
                )}
              </div>
            </div>
          </div>

          <section className="pc-editor-body pc-detail-body">
            {detailLoading && !detailBaseWs && <div className="lp-empty">正在加载模板与号型配置…</div>}
            {detailBaseWs && (
              <>
                <input ref={priceFileRef} type="file" accept=".btw" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void handleUploadTemplate(detailBaseWs.productId, 'PRICE_TAG', f, null); }} />
                <input ref={careFileRef} type="file" accept=".btw" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void handleUploadTemplate(detailBaseWs.productId, 'CARE_LABEL', f, detailCareWidth || null); }} />

                <section className="pc-spec-section">
                  <div className="pc-section-line">
                    <h3>模板配置</h3>
                    <span className="lp-muted" style={{ marginLeft: 10 }}>{detailBaseWs.sizeGroupName} · 价格牌与洗水唛模板在此统一维护</span>
                  </div>
                  <div className="pc-detail-table" style={{ maxWidth: 980 }}>
                    <table>
                      <thead><tr><th>模板类型</th><th>状态</th><th>模板文件 (.btw)</th><th>标签宽度</th><th>最后更新</th><th>操作</th></tr></thead>
                      <tbody>
                        {([['PRICE_TAG', '价格牌模板', detailPriceWs?.template ?? null], ['CARE_LABEL', '洗水唛模板', detailCareWs?.template ?? null]] as const).map(([kind, label, tpl]) => {
                          const isCare = kind === 'CARE_LABEL';
                          const widthDirty = Boolean(isCare && tpl && detailCareWidth.trim() && (tpl.careWidth || '') !== detailCareWidth.trim());
                          return (
                            <tr key={kind}>
                              <td style={{ fontWeight: 600, width: 110 }}>{label}</td>
                              <td style={{ width: 82 }}>{tpl ? <span className="lp-badge lp-badge-ok">已上传</span> : <span className="lp-badge lp-badge-muted">未上传</span>}</td>
                              <td className={tpl ? 'lp-mono' : 'lp-muted'}>
                                {tpl ? `${tpl.fileName} (v${tpl.version})` : '暂未上传 .btw 模板文件'}
                                {tpl?.detectedFields.warning && <div style={{ color: '#875a12', fontSize: 11 }}>{tpl.detectedFields.warning}</div>}
                              </td>
                              <td style={{ width: 165 }}>
                                {isCare ? (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                    <select className="lp-inline-select" disabled={!p.canManageTemplates || uploadingKind !== null || detailLoading || savingDetail} value={detailCareWidth} onChange={e => setDetailCareWidth(e.target.value)}>
                                      {(!tpl || !tpl.careWidth) && <option value="">未标注</option>}
                                      {detailCareWidth && !(CARE_WIDTH_OPTIONS as readonly string[]).includes(detailCareWidth) && <option value={detailCareWidth}>{detailCareWidth}</option>}
                                      {tpl?.careWidth && tpl.careWidth !== detailCareWidth && !(CARE_WIDTH_OPTIONS as readonly string[]).includes(tpl.careWidth) && <option value={tpl.careWidth}>{tpl.careWidth}</option>}
                                      {CARE_WIDTH_OPTIONS.map(w => <option key={w} value={w}>{w}</option>)}
                                    </select>
                                    {widthDirty && p.canManageTemplates && <button type="button" className="btn" disabled={uploadingKind !== null || detailLoading || savingDetail} onClick={() => void handleUpdateCareWidth()}>更新宽度</button>}
                                  </span>
                                ) : <span className="lp-muted">—</span>}
                              </td>
                              <td className="lp-muted" style={{ width: 165 }}>{tpl ? `${tpl.updatedAt.slice(0, 16).replace('T', ' ')}（${tpl.updatedByName}）` : '—'}</td>
                              <td style={{ width: 250, whiteSpace: 'nowrap' }}>
                                {tpl && <button type="button" className="btn" disabled={detailLoading || savingDetail} onClick={() => { const srcWs = isCare ? detailCareWs : detailPriceWs; if (srcWs) setViewTpl({ ws: srcWs, template: tpl }); }}>查看模板</button>}
                                {tpl && <button type="button" className="btn" disabled={detailLoading || savingDetail} onClick={() => void handleOpenTemplateInBarTender(detailBaseWs.productId, kind, tpl)}>BarTender 打开</button>}
                                {p.canManageTemplates && <button type="button" className="btn" disabled={uploadingKind !== null || detailLoading || savingDetail} onClick={() => (isCare ? careFileRef : priceFileRef).current?.click()}>{uploadingKind === kind ? '上传中…' : tpl ? '替换' : '上传 .btw'}</button>}
                                {tpl && p.canManageTemplates && <button type="button" className="btn" disabled={uploadingKind !== null || detailLoading || savingDetail} style={{ color: 'var(--ca-critical,#b23d42)' }} onClick={() => void handleDeleteTemplate(detailBaseWs.productId, detailBaseWs.productCode, kind)}>删除</button>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className="pc-spec-section">
                  <div className="pc-section-line" style={{ justifyContent: 'space-between', maxWidth: 980 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                      <h3>本款线下号型（特例覆盖）</h3>
                      {detailBaseWs.fits.length > 0 && (
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--ca-ink-2)' }}>
                          <span>当前版型：</span>
                          <select className="lp-inline-select" disabled={savingDetail || detailLoading || uploadingKind !== null} value={detailFitId} onChange={e => switchDetailFit(e.target.value)}>
                            {detailBaseWs.fits.map(f => <option key={f.fitId} value={f.fitId}>{f.fitName}</option>)}
                          </select>
                        </label>
                      )}
                      {p.canManageTemplates && detailFitId && (
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--ca-ink-2)' }}>
                          <span>快捷套用：</span>
                          <select className="lp-inline-select accent" disabled={savingDetail || detailLoading || uploadingKind !== null} value="" onChange={e => { const pid = e.target.value as StandardSizePresetId | ''; if (pid) handleApplyPresetToDetail(pid); }}>
                            <option value="">一键套用 7 套标准预设…</option>
                            {STANDARD_SIZE_PRESETS.map(rp => <option key={rp.id} value={rp.id}>套用：{rp.label}</option>)}
                          </select>
                        </label>
                      )}
                    </div>
                    {p.canManageTemplates && detailFitId && <button type="button" className="btn" disabled={savingDetail || detailLoading || uploadingKind !== null} onClick={() => void handleResetDetailOverrides()}>恢复当前版型默认</button>}
                  </div>
                  <small className="lp-muted" style={{ display: 'block', margin: '0 0 8px' }}>一般货号沿用尺码组默认无需填写；仅特例款在此覆盖，只影响标签打印显示。</small>
                  <div className="pc-detail-table" style={{ maxWidth: 980 }}>
                    <table>
                      <thead><tr><th style={{ width: 96 }}>线上尺码</th><th style={{ width: 140 }}>{detailFitName || '当前'}版型生效</th><th style={{ width: 180 }}>本款国标号型</th><th style={{ width: 150 }}>本款线下规格</th><th>实际打印显示</th></tr></thead>
                      <tbody>
                        {detailBaseWs.sizes.map(sz => {
                          const cur = detailBaseWs.fitSizeMappings.find(f => f.fitId === detailFitId)?.items.find(i => i.sizeId === sz.sizeId);
                          const draftModel = detailDraft[sz.sizeId]?.offlineModel ?? '';
                          const draftSpec = detailDraft[sz.sizeId]?.offlineSpec ?? '';
                          const clearedModel = !draftModel.trim() && Boolean(cur?.overrideModel);
                          const clearedSpec = !draftSpec.trim() && Boolean(cur?.overrideSpec);
                          const effModel = draftModel.trim() || (clearedModel ? '' : (cur?.offlineModel || ''));
                          const effSpec = draftSpec.trim() || (clearedSpec ? '' : (cur?.offlineSpec || ''));
                          const previewText = (clearedModel || clearedSpec)
                            ? `${effModel || '（沿用默认号型）'}${effSpec ? `(${effSpec})` : clearedSpec ? '（沿用默认规格）' : ''}`
                            : formatLabelSizeText(effModel, effSpec, sz.sizeName);
                          return (
                            <tr key={sz.sizeId}>
                              <td style={{ fontWeight: 600 }}>{sz.sizeName}</td>
                              <td className="lp-muted">{cur?.offlineModel || '跟随默认'}</td>
                              <td><input type="text" className="lp-inline-input" disabled={!p.canManageTemplates || savingDetail || detailLoading} placeholder={cur?.offlineModel ? `当前：${cur.offlineModel}` : '留空跟随默认'} value={draftModel} onChange={e => setDetailDraft(prev => ({ ...prev, [sz.sizeId]: { offlineModel: e.target.value, offlineSpec: prev[sz.sizeId]?.offlineSpec ?? '' } }))} /></td>
                              <td><input type="text" className="lp-inline-input" style={{ width: 110 }} disabled={!p.canManageTemplates || savingDetail || detailLoading} placeholder={cur?.offlineSpec ? `当前：${cur.offlineSpec}` : sz.sizeName} value={draftSpec} onChange={e => setDetailDraft(prev => ({ ...prev, [sz.sizeId]: { offlineModel: prev[sz.sizeId]?.offlineModel ?? '', offlineSpec: e.target.value } }))} /></td>
                              <td className="lp-mono" style={{ color: 'var(--ca-ink-2)' }}>{previewText}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              </>
            )}
          </section>
        </div>
      )}

      {/* ==================== VIEW 3: 尺码组默认号型（复用 .pc-detail-workbench） ==================== */}
      {view === 'defaults' && (
        <div className="pc-detail-workbench">
          <div className="pc-detail-sticky">
            <div className="gold-head iw-head pc-page-head">
              <h1>尺码组默认号型</h1>
              <div className="actions iw-head-actions">
                <button type="button" className="btn" disabled={savingDefaults} onClick={() => setView('print')}>返回打标</button>
                {p.canManageTemplates && activeGroup && <button type="button" className="btn" disabled={savingDefaults || defaultsLoading} onClick={handleFillExcelReference}>填入国标参考</button>}
                {p.canManageTemplates && activeGroup && <button type="button" className="btn primary" disabled={savingDefaults || defaultsLoading} onClick={() => void handleSaveDefaults()}>{savingDefaults ? '保存中…' : '保存'}</button>}
              </div>
            </div>
          </div>

          <section className="pc-editor-body pc-detail-body">
            <div className="lp-groups-grid">
              <div className="lp-group-list">
                {defaultsLoading && <div className="lp-empty" style={{ border: 0 }}>加载中…</div>}
                {!defaultsLoading && defaultGroups.map(g => (
                  <button key={g.sizeGroupId} type="button" className={`lp-group-item ${g.sizeGroupId === activeGroupId ? 'active' : ''}`} disabled={savingDefaults} onClick={() => { setActiveGroupId(g.sizeGroupId); setActiveFitId(''); setActiveScope('ALL'); }}>
                    <span>{g.sizeGroupName}</span><span className="lp-muted">{g.sizes.length} 码</span>
                  </button>
                ))}
              </div>
              <div>
                {activeGroup ? (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 14 }}>{activeGroup.sizeGroupName}</strong>
                      <select className="lp-inline-select" disabled={savingDefaults || defaultsLoading} value={activeFitId} onChange={e => setActiveFitId(e.target.value)}><option value="">通用版型（默认）</option>{activeGroup.fits.map(f => <option key={f.fitId} value={f.fitId}>版型：{f.fitName}</option>)}</select>
                      <select className="lp-inline-select" disabled={savingDefaults || defaultsLoading} value={activeScope} onChange={e => setActiveScope(e.target.value as GarmentScope)}><option value="ALL">通用上下装</option><option value="TOP">仅上装</option><option value="BOTTOM">仅裤装</option></select>
                      <span className="lp-muted">优先级：单款版型特例 &gt; 尺码组+版型 &gt; 尺码组通用</span>
                    </div>
                    <div className="pc-detail-table">
                      <table>
                        <thead><tr><th style={{ width: 96 }}>线上尺码</th><th style={{ width: 185 }}>线下国标号型（可留空）</th><th style={{ width: 145 }}>线下规格（可留空）</th><th>打印显示预览</th></tr></thead>
                        <tbody>
                          {activeGroup.sizes.map(sz => {
                            const m = defaultDraft[sz.sizeId]?.offlineModel ?? '';
                            const sp = defaultDraft[sz.sizeId]?.offlineSpec ?? '';
                            return (
                              <tr key={sz.sizeId}>
                                <td style={{ fontWeight: 600 }}>{sz.sizeName}</td>
                                <td><input type="text" className="lp-inline-input" disabled={!p.canManageTemplates || savingDefaults || defaultsLoading} placeholder="如 175/92A" value={m} onChange={e => setDefaultDraft(prev => ({ ...prev, [sz.sizeId]: { offlineModel: e.target.value, offlineSpec: prev[sz.sizeId]?.offlineSpec ?? '' } }))} /></td>
                                <td><input type="text" className="lp-inline-input" style={{ width: 110 }} disabled={!p.canManageTemplates || savingDefaults || defaultsLoading} placeholder={sz.sizeName} value={sp} onChange={e => setDefaultDraft(prev => ({ ...prev, [sz.sizeId]: { offlineModel: prev[sz.sizeId]?.offlineModel ?? '', offlineSpec: e.target.value } }))} /></td>
                                <td className="lp-mono" style={{ color: 'var(--ca-ink-2)' }}>{formatLabelSizeText(m, sp, sz.sizeName)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                ) : <div className="lp-empty">请选择左侧尺码组</div>}
              </div>
            </div>
          </section>
        </div>
      )}

      {/* ==================== 弹窗：查看模板（0 填数实景样张核对） ==================== */}
      {viewTpl && (() => {
        const sample = pickSampleForTemplate(viewTpl.ws, viewTpl.template.labelKind);
        const isPrice = viewTpl.template.labelKind === 'PRICE_TAG';
        return (
          <div className="lp-modal-backdrop" role="dialog" aria-modal="true" aria-label="查看模板" onClick={() => setViewTpl(null)}>
            <div className="lp-modal-card compact" onClick={e => e.stopPropagation()}>
              <div className="lp-modal-head">
                <div>
                  <h3 className="lp-modal-title">查看{isPrice ? '价格牌' : '洗水唛'}模板 · {viewTpl.ws.productCode}</h3>
                  <div className="lp-modal-sub">{viewTpl.template.fileName} (v{viewTpl.template.version}){viewTpl.template.careWidth ? ` · 宽 ${viewTpl.template.careWidth}` : ''}</div>
                </div>
                <button type="button" className="btn" onClick={() => setViewTpl(null)}>关闭</button>
              </div>
              <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10, background: 'var(--ca-surface-subtle,#f6f7f8)', overflowY: 'auto' }}>
                <div className="lp-preview-stage">
                  {viewTplLoading && <div className="lp-muted">正在由 BarTender 渲染真实样张…</div>}
                  {!viewTplLoading && viewTplPng && <img src={viewTplPng} alt="BarTender 实景样张" className="lp-preview-img" />}
                  {!viewTplLoading && !viewTplPng && <div className="lp-muted">{viewTplErr ?? '连接本机 Windows 小助手后将直接渲染 .btw 文件的真实 PNG 样张'}</div>}
                </div>
                <div className="lp-replace-strip">
                  <div className="lp-muted">样张示例替换字段（成分、价格与静态表沿用原 .btw 不动）</div>
                  <div className="lp-replace-grid">
                    <div className="lp-replace-cell"><small>颜色 / 版型</small><strong>{sample.colorName} · {sample.fitName}</strong></div>
                    <div className="lp-replace-cell"><small>线下号型 / 规格</small><strong>{formatLabelSizeText(sample.offlineModel, sample.offlineSpec, sample.sizeName)}</strong></div>
                    <div className="lp-replace-cell"><small>{isPrice ? '主条码' : '洗水唛带宽'}</small><strong>{isPrice ? (sample.mainBarcode || '无条码') : (viewTpl.template.careWidth || '未标注')}</strong></div>
                  </div>
                </div>
              </div>
              <div className="lp-modal-foot">
                <button type="button" className="btn" onClick={() => void handleOpenTemplateInBarTender(viewTpl.ws.productId, viewTpl.template.labelKind, viewTpl.template)}>在 BarTender 中打开</button>
                <button type="button" className="btn primary" onClick={() => setViewTpl(null)}>关闭</button>
              </div>
            </div>
          </div>
        );
      })()}

      {printBatch && <LabelPrintModal api={api} batch={printBatch.res} requestedItems={printBatch.items} canManageTemplates={p.canManageTemplates} {...(p.onPrintingChange ? { onPrintingChange: p.onPrintingChange } : {})} onClose={() => setPrintBatch(null)} onPrinted={cnt => notify(`已发送 ${cnt} 张标签到打印机`)} onQuantityChange={(skuId, qty) => setQtyMap(prev => ({ ...prev, [skuId]: qty > 0 ? String(qty) : '' }))} onTemplateSynced={() => { if (selectedProductId) void loadWorkspace(selectedProductId, labelKind, false); }} />}
    </div>
  );
}
