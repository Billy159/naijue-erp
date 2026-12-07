import { useEffect, useMemo, useRef, useState } from 'react';
import { downloadLocalPrintHelper, openLabelInBarTender, pollLabelBarTenderEdit, probeLocalPrintBridge, type LocalPrintBridgeStatus } from '../../../components/local-print-bridge.ts';
import { base64ToUint8, createLabelApiClient, formatLabelSizeText, labelTemplateCacheKey, syncTemplatesToLocalBridge, type GarmentScope, type LabelKind, type LabelPrintBatchResult, type LabelProductSearchItem, type LabelProductWorkspace, type LabelSizeDefaultGroup, type LabelTemplateListResult } from './api.ts';
import { LabelPrintModal } from './label-print-modal.tsx';
import { ensureLabelPrintingStyles } from './styles.ts';

type PageTab = 'print' | 'templates' | 'defaults';
const CARE_WIDTH_OPTIONS = ['6.5cm', '5.5cm', '3.5cm', '3.0cm'] as const;
export interface LabelPrintingPageProps { readonly apiBase?: string; readonly canManageTemplates: boolean; readonly onToast?: (msg: string) => void; readonly onPrintingChange?: (printing: boolean) => void; }

export function LabelPrintingPage(p: LabelPrintingPageProps) {
  const api = useMemo(() => createLabelApiClient(p.apiBase ?? '/api'), [p.apiBase]);
  const [tab, setTab] = useState<PageTab>('print'), [labelKind, setLabelKind] = useState<LabelKind>('PRICE_TAG');
  const [bridge, setBridge] = useState<LocalPrintBridgeStatus>({ connected: false, printers: [] });
  const [searchText, setSearchText] = useState(''), [searchOpen, setSearchOpen] = useState(false), [searchResults, setSearchResults] = useState<readonly LabelProductSearchItem[]>([]), [searching, setSearching] = useState(false);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null), [workspace, setWorkspace] = useState<LabelProductWorkspace | null>(null), [wsLoading, setWsLoading] = useState(false);
  const [qtyMap, setQtyMap] = useState<Record<string, string>>({}), [printBatch, setPrintBatch] = useState<{ res: LabelPrintBatchResult; items: readonly { skuId: string; quantity: number }[] } | null>(null), [resolvingBatch, setResolvingBatch] = useState(false), [wsError, setWsError] = useState<string | null>(null);
  const [overrideModalOpen, setOverrideModalOpen] = useState(false), [overrideFitId, setOverrideFitId] = useState(''), [overrideDraft, setOverrideDraft] = useState<Record<string, { offlineModel: string; offlineSpec: string }>>({}), [savingOverride, setSavingOverride] = useState(false);
  const [uploadCareWidth, setUploadCareWidth] = useState(''), [uploadingSingle, setUploadingSingle] = useState(false);
  const singleFileInputRef = useRef<HTMLInputElement | null>(null), tplRowFileRef = useRef<HTMLInputElement | null>(null), batchFileRef = useRef<HTMLInputElement | null>(null), wsSeqRef = useRef(0), tplSeqRef = useRef(0), labelKindRef = useRef<LabelKind>('PRICE_TAG'), selectedProductIdRef = useRef<string | null>(null);
  labelKindRef.current = labelKind;
  selectedProductIdRef.current = selectedProductId;
  const [editSession, setEditSession] = useState<{ editId: string; productId: string; labelKind: LabelKind; fileName: string; initialTemplateId: string; initialSha256: string; initialVersion: number; changed: boolean; bytesBase64?: string } | null>(null), [syncingEdit, setSyncingEdit] = useState(false);
  const [tplSearch, setTplSearch] = useState(''), [tplStatus, setTplStatus] = useState<'ALL' | 'READY' | 'MISSING'>('ALL'), [tplCareWidth, setTplCareWidth] = useState(''), [tplPage, setTplPage] = useState(1);
  const [tplList, setTplList] = useState<LabelTemplateListResult | null>(null), [tplLoading, setTplLoading] = useState(false), [tplTarget, setTplTarget] = useState<{ productId: string; careWidth: string | null } | null>(null), [batchProgress, setBatchProgress] = useState<string | null>(null);
  const [defaultGroups, setDefaultGroups] = useState<readonly LabelSizeDefaultGroup[]>([]), [defaultsLoading, setDefaultsLoading] = useState(false), [activeGroupId, setActiveGroupId] = useState(''), [activeFitId, setActiveFitId] = useState(''), [activeScope, setActiveScope] = useState<GarmentScope>('ALL');
  const [defaultDraft, setDefaultDraft] = useState<Record<string, { offlineModel: string; offlineSpec: string }>>({}), [savingDefaults, setSavingDefaults] = useState(false);

  const notify = (msg: string) => p.onToast?.(msg);
  useEffect(() => { ensureLabelPrintingStyles(); void probeLocalPrintBridge().then(setBridge); }, []);

  useEffect(() => {
    if (tab !== 'print') return;
    let cancelled = false; const ctrl = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try { const res = await api.searchProducts({ search: searchText.trim(), labelKind, page: 1, pageSize: 20 }, ctrl.signal); if (!cancelled) setSearchResults(res.items); }
      catch { if (!cancelled) setSearchResults([]); }
      finally { if (!cancelled) setSearching(false); }
    }, 180);
    return () => { cancelled = true; ctrl.abort(); window.clearTimeout(timer); };
  }, [api, searchText, labelKind, tab]);

  const loadWorkspace = async (productId: string, kind: LabelKind) => {
    const seq = ++wsSeqRef.current;
    setWsLoading(true); setWsError(null); setWorkspace(null); setQtyMap({});
    try {
      const ws = await api.readProductWorkspace(productId, kind);
      if (wsSeqRef.current === seq) {
        setWorkspace(ws);
        if (kind === 'CARE_LABEL') setUploadCareWidth(ws.template?.careWidth ?? '');
      }
    } catch (err) {
      if (wsSeqRef.current === seq) setWsError(err instanceof Error ? err.message : '加载商品规格失败');
    } finally {
      if (wsSeqRef.current === seq) setWsLoading(false);
    }
  };
  useEffect(() => { if (selectedProductId) void loadWorkspace(selectedProductId, labelKind); }, [selectedProductId, labelKind]);

  useEffect(() => {
    if (!editSession || editSession.changed) return;
    const currentEditId = editSession.editId;
    const timer = window.setInterval(async () => {
      try { const res = await pollLabelBarTenderEdit(currentEditId); const b64 = res.bytesBase64; if (res.changed && b64) setEditSession(prev => prev && prev.editId === currentEditId ? { ...prev, changed: true, bytesBase64: b64 } : prev); }
      catch { /* ignore */ }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [editSession]);

  const loadTemplates = async (pageOverride?: number, kindOverride?: LabelKind) => {
    const seq = ++tplSeqRef.current;
    const reqKind = kindOverride ?? labelKindRef.current;
    setTplLoading(true); setTplList(null);
    try {
      const res = await api.listTemplates({ labelKind: reqKind, search: tplSearch.trim(), status: tplStatus, careWidth: reqKind === 'CARE_LABEL' && tplCareWidth ? tplCareWidth : null, page: pageOverride ?? tplPage, pageSize: 50 });
      if (tplSeqRef.current === seq && labelKindRef.current === reqKind) setTplList(res);
    } catch (err) { if (tplSeqRef.current === seq && labelKindRef.current === reqKind) notify(err instanceof Error ? err.message : '加载模板列表失败'); }
    finally { if (tplSeqRef.current === seq && labelKindRef.current === reqKind) setTplLoading(false); }
  };
  useEffect(() => { if (tab === 'templates') void loadTemplates(); }, [tab, labelKind, tplStatus, tplCareWidth, tplPage]);

  const loadDefaultMappings = async () => {
    setDefaultsLoading(true);
    try {
      const res = await api.readDefaultSizeMappings(); setDefaultGroups(res.groups);
      if (res.groups.length > 0) setActiveGroupId(prev => (prev && res.groups.some(g => g.sizeGroupId === prev) ? prev : res.groups[0]!.sizeGroupId));
    } catch (err) { notify(err instanceof Error ? err.message : '加载号型对照失败'); }
    finally { setDefaultsLoading(false); }
  };
  useEffect(() => { if (tab === 'defaults') void loadDefaultMappings(); }, [tab]);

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

  const isValidQtyText = (v: string) => { const t = v.trim(); return t === '' || (/^[0-9]+$/.test(t) && Number(t) <= 1_000_000); };
  const hasInvalidQty = useMemo(() => Object.values(qtyMap).some(v => !isValidQtyText(v)), [qtyMap]);
  const totalSelectedQty = useMemo(() => Object.values(qtyMap).reduce((s, v) => { const t = v.trim(); if (!/^[0-9]+$/.test(t)) return s; const n = Number(t); return Number.isSafeInteger(n) && n > 0 && n <= 1_000_000 ? s + n : s; }, 0), [qtyMap]);
  const bridgeReady = bridge.connected && (bridge.version ?? 0) >= 9 && bridge.bartenderReady === true;

  const handleResolveAndOpenModal = async (items: readonly { skuId: string; quantity: number }[]) => {
    if (items.length === 0) { notify('请先填写至少一个尺码的打印张数'); return; }
    setResolvingBatch(true); setWsError(null);
    try { setPrintBatch({ res: await api.resolvePrintBatch({ labelKind, items }), items }); }
    catch (err) { setWsError(err instanceof Error ? err.message : '准备打印数据失败'); }
    finally { setResolvingBatch(false); }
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
      if (selectedProductIdRef.current === pid && labelKindRef.current === kind) void loadWorkspace(pid, kind);
      if (tab === 'templates' && labelKindRef.current === kind) void loadTemplates(undefined, kind);
    } catch (err) { notify(err instanceof Error ? err.message : '同步模板失败'); }
    finally { setSyncingEdit(false); }
  };

  const handleUploadForProduct = async (productId: string, file: File, careWidth: string | null) => {
    const uploadKind = labelKindRef.current;
    setUploadingSingle(true);
    try {
      const meta = await api.uploadTemplate({ productId, labelKind: uploadKind, fileName: file.name, careWidth: uploadKind === 'CARE_LABEL' ? careWidth : null, bytes: await file.arrayBuffer() });
      notify(`已上传「${meta.fileName}」(v${meta.version})${meta.detectedFields.warning ? ` · 提示：${meta.detectedFields.warning}` : ''}`);
      if (selectedProductIdRef.current === productId && labelKindRef.current === uploadKind) void loadWorkspace(productId, uploadKind);
      if (tab === 'templates' && labelKindRef.current === uploadKind) void loadTemplates(undefined, uploadKind);
    } catch (err) { notify(err instanceof Error ? err.message : '上传模板失败'); }
    finally { setUploadingSingle(false); }
  };

  const handleBatchUploadFiles = async (files: FileList | null) => {
    const btwFiles = files ? Array.from(files).filter(f => /\.btw$/i.test(f.name)) : [];
    if (btwFiles.length === 0) { notify('请选择 .btw 模板文件'); return; }
    let ok = 0, skip = 0; const failed: string[] = [];
    for (let i = 0; i < btwFiles.length; i++) {
      const file = btwFiles[i]!; setBatchProgress(`正在处理 (${i + 1}/${btwFiles.length})：${file.name}`);
      const rawCode = file.name.replace(/\.btw$/i, '');
      if (!rawCode || rawCode.trim() !== rawCode) { skip++; failed.push(`${file.name}(未识别款号)`); continue; }
      try {
        const res = await api.searchProducts({ search: rawCode, labelKind, page: 1, pageSize: 10 });
        const exact = res.items.find(it => it.productCode === rawCode) ?? null;
        if (!exact) { skip++; failed.push(`${file.name}(未匹配到精确款号)`); continue; }
        await api.uploadTemplate({ productId: exact.productId, labelKind, fileName: file.name, careWidth: labelKind === 'CARE_LABEL' ? (exact.template ? null : (tplCareWidth || '6.5cm')) : null, bytes: await file.arrayBuffer() });
        ok++;
      } catch (err) { skip++; failed.push(`${file.name}(${err instanceof Error ? err.message : '失败'})`); }
    }
    setBatchProgress(null); notify(`批量导入完成：成功 ${ok} 个${skip > 0 ? `，跳过/失败 ${skip} 个` : ''}`);
    if (failed.length > 0 && failed.length <= 5) notify(`未导入：${failed.join('；')}`);
    void loadTemplates(1);
  };

  const switchOverrideFit = (fitId: string) => {
    setOverrideFitId(fitId);
    const draft: Record<string, { offlineModel: string; offlineSpec: string }> = {};
    for (const item of workspace?.fitSizeMappings.find(f => f.fitId === fitId)?.items ?? []) {
      draft[item.sizeId] = { offlineModel: item.overrideModel, offlineSpec: item.overrideSpec };
    }
    setOverrideDraft(draft);
  };
  const openOverrideModal = () => { if (!workspace || workspace.fits.length === 0) return; switchOverrideFit(workspace.fits[0]!.fitId); setOverrideModalOpen(true); };

  const handleSaveOverrides = async () => {
    if (!workspace || !overrideFitId) return;
    setSavingOverride(true);
    try {
      await api.saveProductSizeOverrides({ productId: workspace.productId, fitId: overrideFitId, items: workspace.sizes.map(sz => ({ sizeId: sz.sizeId, offlineModel: overrideDraft[sz.sizeId]?.offlineModel ?? '', offlineSpec: overrideDraft[sz.sizeId]?.offlineSpec ?? '' })) });
      setOverrideModalOpen(false); notify('已保存本款号型特例'); void loadWorkspace(workspace.productId, labelKind);
    } catch (err) { notify(err instanceof Error ? err.message : '保存本款号型特例失败'); }
    finally { setSavingOverride(false); }
  };

  const handleResetOverrides = async () => {
    if (!workspace || !overrideFitId) return;
    setSavingOverride(true);
    try { await api.resetProductSizeOverrides(workspace.productId, overrideFitId); setOverrideModalOpen(false); notify('已恢复为尺码组默认号型'); void loadWorkspace(workspace.productId, labelKind); }
    catch (err) { notify(err instanceof Error ? err.message : '恢复默认失败'); }
    finally { setSavingOverride(false); }
  };

  const handleSaveDefaults = async () => {
    if (!activeGroup) return;
    setSavingDefaults(true);
    try {
      await api.saveDefaultSizeMappings({ sizeGroupId: activeGroup.sizeGroupId, fitId: activeFitId || null, garmentScope: activeScope, items: activeGroup.sizes.map(sz => ({ sizeId: sz.sizeId, offlineModel: defaultDraft[sz.sizeId]?.offlineModel ?? '', offlineSpec: defaultDraft[sz.sizeId]?.offlineSpec ?? '' })) });
      notify('已保存号型默认对照'); void loadDefaultMappings();
    } catch (err) { notify(err instanceof Error ? err.message : '保存号型对照失败'); }
    finally { setSavingDefaults(false); }
  };

  return (
    <div className="lp-page">
      <div className="lp-tabs">
        <div className="lp-tab-list" role="tablist">
          {([['print', '打标'], ['templates', '模板管理 (.btw)'], ['defaults', '号型默认对照']] as const).map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={`lp-tab-btn ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{label}</button>
          ))}
        </div>
        <div className="lp-toolbar-right">
          <span className="lp-muted"><span className={`lp-dot ${bridgeReady ? 'ok' : 'warn'}`} />{bridgeReady ? `BarTender 10.1 已连接 (v${bridge.version})` : '打印小助手未连接'}</span>
          {!bridgeReady && <button type="button" className="btn" onClick={() => downloadLocalPrintHelper('windows')}>下载 Windows 小助手</button>}
          <button type="button" className="btn" onClick={() => void probeLocalPrintBridge().then(setBridge)}>检测</button>
        </div>
      </div>

      {editSession?.changed && p.canManageTemplates && (
        <div className="lp-alert lp-alert-ok">
          <span>检测到你在 BarTender 中保存了「{editSession.fileName}」的修改，是否同步回 ERP 模板库？</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setEditSession(null)} disabled={syncingEdit}>暂不同步</button>
            <button type="button" className="btn primary" onClick={() => void handleSyncEdited()} disabled={syncingEdit}>{syncingEdit ? '同步中…' : '一键同步回 ERP'}</button>
          </div>
        </div>
      )}

      {tab === 'print' && (
        <>
          <div className="lp-card lp-toolbar">
            <div className="lp-toolbar-left" style={{ flex: 1 }}>
              <div className="lp-seg" role="group" aria-label="标签类型">
                <button type="button" className={labelKind === 'PRICE_TAG' ? 'active' : ''} onClick={() => setLabelKind('PRICE_TAG')}>价格牌</button>
                <button type="button" className={labelKind === 'CARE_LABEL' ? 'active' : ''} onClick={() => setLabelKind('CARE_LABEL')}>洗水唛</button>
              </div>
              <div className="lp-search-wrap">
                <input type="text" className="lp-search-input" placeholder="输入款号、尾号或商品名称搜索（如 5351 / 休闲西服）" value={searchText} onFocus={() => setSearchOpen(true)} onBlur={() => window.setTimeout(() => setSearchOpen(false), 180)} onChange={e => { setSearchText(e.target.value); setSearchOpen(true); }} />
                {searchOpen && (
                  <div className="lp-dropdown">
                    {searching && <div className="lp-dropdown-item lp-muted">搜索中…</div>}
                    {!searching && searchResults.length === 0 && <div className="lp-dropdown-item lp-muted">未找到匹配商品</div>}
                    {!searching && searchResults.map(item => (
                      <div key={item.productId} className="lp-dropdown-item" onMouseDown={e => { e.preventDefault(); setSelectedProductId(item.productId); setSearchText(`${item.productCode} ${item.productName}`); setSearchOpen(false); }}>
                        <div><span className="lp-code">{item.productCode}</span> <span>{item.productName}</span>{item.categoryName && <span className="lp-muted"> · {item.categoryName}</span>}</div>
                        <span className={`lp-badge ${item.template ? 'lp-badge-ok' : 'lp-badge-warn'}`}>{item.template ? `已传模板 v${item.template.version}` : '未传模板'}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
          {wsError && <div className="lp-alert lp-alert-danger" role="alert">{wsError}</div>}
          {!selectedProductId && <div className="lp-card lp-empty">请在上方搜索并选择要打印{labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}的商品款号；也可以直接在调拨单、销货单、进货单详情页点击「整单打印」或单行「打价格牌」。</div>}
          {wsLoading && <div className="lp-card lp-empty">正在加载商品尺码矩阵…</div>}
          {workspace && !wsLoading && (
            <>
              <div className="lp-product-bar">
                <div className="lp-product-meta">
                  <span className="lp-code" style={{ fontSize: 15 }}>{workspace.productCode}</span><strong>{workspace.productName}</strong>
                  <span className="lp-muted">{workspace.categoryName} · {workspace.sizeGroupName}</span>
                  {workspace.retailPrice && <span className="lp-muted">系统吊牌价 ¥{workspace.retailPrice}（打印价格以 .btw 为准）</span>}
                  {workspace.template ? <span className="lp-badge lp-badge-ok">已上传：{workspace.template.fileName} (v{workspace.template.version}{workspace.template.careWidth ? ` · ${workspace.template.careWidth}` : ''})</span> : <span className="lp-badge lp-badge-warn">未上传{labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'} .btw 模板</span>}
                </div>
                <div className="lp-toolbar-right">
                  {workspace.template && <button type="button" className="btn" onClick={() => void handleOpenTemplateInBarTender(workspace.productId, labelKind, workspace.template!)}>在 BarTender 中打开</button>}
                  {p.canManageTemplates && (
                    <>
                      {labelKind === 'CARE_LABEL' && <select className="lp-input-sm" value={uploadCareWidth} onChange={e => setUploadCareWidth(e.target.value)}><option value="">未标注 / 保持原宽度</option>{CARE_WIDTH_OPTIONS.map(w => <option key={w} value={w}>{w}</option>)}</select>}
                      <input ref={singleFileInputRef} type="file" accept=".btw" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void handleUploadForProduct(workspace.productId, f, uploadCareWidth || null); }} />
                      <button type="button" className="btn" disabled={uploadingSingle} onClick={() => singleFileInputRef.current?.click()}>{uploadingSingle ? '上传中…' : workspace.template ? '替换 .btw' : '上传 .btw'}</button>
                      <button type="button" className="btn" onClick={openOverrideModal}>本款号型特例</button>
                    </>
                  )}
                </div>
              </div>
              {workspace.template?.detectedFields.warning && <div className="lp-alert lp-alert-warn">模板检查提示：{workspace.template.detectedFields.warning}</div>}
              <div className="lp-matrix-wrap">
                <table className="lp-matrix">
                  <thead><tr><th className="left">颜色</th><th className="left">版型</th>{workspace.sizes.map(sz => <th key={sz.sizeId}>{sz.sizeName}</th>)}</tr></thead>
                  <tbody>
                    {workspace.rows.length === 0 ? <tr><td colSpan={2 + workspace.sizes.length} className="lp-empty">该商品暂无已启用的 SKU 规格</td></tr> : workspace.rows.map(row => {
                      const cellBySize = new Map(row.cells.map(c => [c.sizeId, c]));
                      return (
                        <tr key={`${row.colorId}-${row.fitId}`}>
                          <td className="left"><strong>{row.colorName}</strong></td><td className="left">{row.fitName}</td>
                          {workspace.sizes.map(sz => {
                            const cell = cellBySize.get(sz.sizeId); if (!cell) return <td key={sz.sizeId} className="lp-muted">—</td>;
                            const missingBc = labelKind === 'PRICE_TAG' && !cell.mainBarcode, val = qtyMap[cell.skuId] ?? '', sizeText = formatLabelSizeText(cell.offlineModel, cell.offlineSpec, sz.sizeName);
                            return (
                              <td key={sz.sizeId}><div className="lp-cell-box">
                                <input type="text" inputMode="numeric" aria-label={`${row.colorName} ${row.fitName} ${sz.sizeName} 张数`} className={`lp-qty-input ${isValidQtyText(val) && Number(val.trim()) > 0 ? 'has-qty' : ''}`} style={!isValidQtyText(val) ? { borderColor: '#f53f3f', color: '#cb2634' } : undefined} placeholder="0" disabled={missingBc} value={val} onChange={e => setQtyMap(prev => ({ ...prev, [cell.skuId]: e.target.value }))} />
                                <span className="lp-cell-model" title={sizeText}>{sizeText}</span>
                                {missingBc ? <span className="lp-cell-nobc">缺主条码</span> : <button type="button" className="lp-cell-quick" disabled={!workspace.template || resolvingBatch} onClick={() => void handleResolveAndOpenModal([{ skuId: cell.skuId, quantity: 1 }])}>只打1张</button>}
                              </div></td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="lp-footer-bar">
                <div className="lp-muted">已填写共 <strong style={{ color: '#1d2129', fontSize: 14 }}>{totalSelectedQty}</strong> 张{labelKind === 'PRICE_TAG' ? '价格牌 · 双排价格牌自动按同尺码配对排版' : '洗水唛'}{hasInvalidQty && <span style={{ color: '#cb2634', marginLeft: 8 }}>存在无效或超限数量（需为 0~1,000,000 整数）</span>}</div>
                <div className="lp-toolbar-right">
                  <button type="button" className="btn" onClick={() => setQtyMap({})} disabled={Object.values(qtyMap).every(v => v.trim() === '')}>清空数量</button>
                  <button type="button" className="btn primary" disabled={hasInvalidQty || totalSelectedQty === 0 || !workspace.template || resolvingBatch} onClick={() => { if (hasInvalidQty) { setWsError('存在无效或超限打印张数，请修正后再打印'); return; } void handleResolveAndOpenModal(Object.entries(qtyMap).map(([skuId, raw]) => ({ skuId, quantity: Number(raw.trim()) })).filter(it => Number.isSafeInteger(it.quantity) && it.quantity > 0)); }}>{resolvingBatch ? '准备中…' : `预览并打印 (${totalSelectedQty} 张)`}</button>
                </div>
              </div>
            </>
          )}
        </>
      )}

      {tab === 'templates' && (
        <div className="lp-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="lp-toolbar">
            <div className="lp-toolbar-left">
              <div className="lp-seg">
                <button type="button" className={labelKind === 'PRICE_TAG' ? 'active' : ''} onClick={() => { setLabelKind('PRICE_TAG'); setTplPage(1); }}>价格牌模板</button>
                <button type="button" className={labelKind === 'CARE_LABEL' ? 'active' : ''} onClick={() => { setLabelKind('CARE_LABEL'); setTplPage(1); }}>洗水唛模板</button>
              </div>
              <input type="text" className="lp-input-sm" style={{ width: 220 }} placeholder="搜款号 / 商品名称 / 文件名" value={tplSearch} onChange={e => setTplSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { setTplPage(1); void loadTemplates(1); } }} />
              <select className="lp-input-sm" value={tplStatus} onChange={e => { setTplStatus(e.target.value as 'ALL' | 'READY' | 'MISSING'); setTplPage(1); }}><option value="ALL">全部状态</option><option value="READY">已上传</option><option value="MISSING">未上传</option></select>
              {labelKind === 'CARE_LABEL' && <select className="lp-input-sm" value={tplCareWidth} onChange={e => { setTplCareWidth(e.target.value); setTplPage(1); }}><option value="">全部宽度</option>{CARE_WIDTH_OPTIONS.map(w => <option key={w} value={w}>{w}</option>)}</select>}
              <button type="button" className="btn" onClick={() => { setTplPage(1); void loadTemplates(1); }}>查询</button>
            </div>
            {p.canManageTemplates && (
              <div className="lp-toolbar-right">
                <input ref={batchFileRef} type="file" accept=".btw" multiple hidden onChange={e => { const files = e.target.files; void handleBatchUploadFiles(files); e.target.value = ''; }} />
                <button type="button" className="btn primary" disabled={batchProgress !== null} onClick={() => batchFileRef.current?.click()}>{batchProgress ? '批量导入中…' : '批量导入 .btw（按文件名匹配款号）'}</button>
              </div>
            )}
          </div>
          {batchProgress && <div className="lp-alert lp-alert-ok">{batchProgress}</div>}
          <input ref={tplRowFileRef} type="file" accept=".btw" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f && tplTarget) void handleUploadForProduct(tplTarget.productId, f, tplTarget.careWidth); }} />
          <table className="lp-table">
            <thead><tr><th>款号 / 商品</th><th>品类</th><th>模板状态</th>{labelKind === 'CARE_LABEL' && <th>宽度</th>}<th>更新时间 / 更新人</th><th className="num">操作</th></tr></thead>
            <tbody>
              {tplLoading && <tr><td colSpan={labelKind === 'CARE_LABEL' ? 6 : 5} className="lp-empty">加载中…</td></tr>}
              {!tplLoading && (tplList?.items.length ?? 0) === 0 && <tr><td colSpan={labelKind === 'CARE_LABEL' ? 6 : 5} className="lp-empty">暂无匹配的记录</td></tr>}
              {!tplLoading && tplList?.items.map(row => (
                <tr key={row.productId}>
                  <td><div className="lp-code">{row.productCode}</div><div className="lp-muted">{row.productName}</div></td>
                  <td>{row.categoryName || '—'}</td>
                  <td>{row.template ? <div><span className="lp-badge lp-badge-ok">已上传 v{row.template.version}</span> <span className="lp-muted">{row.template.fileName}</span>{row.template.detectedFields.warning && <div style={{ color: '#d46b08', fontSize: 11, marginTop: 2 }}>{row.template.detectedFields.warning}</div>}</div> : <span className="lp-badge lp-badge-warn">未上传</span>}</td>
                  {labelKind === 'CARE_LABEL' && <td>{row.template?.careWidth || '—'}</td>}
                  <td className="lp-muted">{row.template ? `${row.template.updatedAt.slice(0, 16).replace('T', ' ')} · ${row.template.updatedByName}` : '—'}</td>
                  <td className="num" style={{ whiteSpace: 'nowrap' }}>
                    {row.template && <button type="button" className="lp-link-btn" onClick={() => void handleOpenTemplateInBarTender(row.productId, row.template!.labelKind, row.template!)}>在 BarTender 中打开</button>}
                    {p.canManageTemplates && <button type="button" className="lp-link-btn" onClick={() => { setTplTarget({ productId: row.productId, careWidth: row.template ? null : (tplCareWidth || '6.5cm') }); tplRowFileRef.current?.click(); }}>{row.template ? '替换' : '上传'}</button>}
                    {row.template && p.canManageTemplates && <button type="button" className="lp-link-btn" style={{ color: '#f53f3f' }} onClick={async () => { const delKind = row.template!.labelKind; if (!window.confirm(`确认删除 ${row.productCode} 的${delKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}模板吗？`)) return; try { await api.deleteTemplate(row.productId, delKind); notify('已删除模板'); void loadTemplates(undefined, labelKindRef.current); } catch (err) { notify(err instanceof Error ? err.message : '删除失败'); } }}>删除</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {tplList && tplList.total > tplList.pageSize && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8 }}>
              <span className="lp-muted">共 {tplList.total} 条，第 {tplPage} / {Math.ceil(tplList.total / tplList.pageSize)} 页</span>
              <button type="button" className="btn" disabled={tplPage <= 1} onClick={() => setTplPage(v => Math.max(1, v - 1))}>上一页</button>
              <button type="button" className="btn" disabled={tplPage * tplList.pageSize >= tplList.total} onClick={() => setTplPage(v => v + 1)}>下一页</button>
            </div>
          )}
        </div>
      )}

      {tab === 'defaults' && (
        <div className="lp-split">
          <div className="lp-group-list">
            {defaultsLoading && <div className="lp-empty">加载中…</div>}
            {!defaultsLoading && defaultGroups.map(g => (
              <button key={g.sizeGroupId} type="button" className={`lp-group-item ${g.sizeGroupId === activeGroupId ? 'active' : ''}`} onClick={() => { setActiveGroupId(g.sizeGroupId); setActiveFitId(''); setActiveScope('ALL'); }}><span>{g.sizeGroupName}</span><span className="lp-muted">{g.sizes.length} 码</span></button>
            ))}
          </div>
          <div className="lp-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {activeGroup ? (
              <>
                <div className="lp-toolbar">
                  <div className="lp-toolbar-left">
                    <strong>{activeGroup.sizeGroupName}</strong>
                    <select className="lp-input-sm" value={activeFitId} onChange={e => setActiveFitId(e.target.value)}><option value="">通用版型（默认）</option>{activeGroup.fits.map(f => <option key={f.fitId} value={f.fitId}>版型：{f.fitName}</option>)}</select>
                    <select className="lp-input-sm" value={activeScope} onChange={e => setActiveScope(e.target.value as GarmentScope)}><option value="ALL">通用上下装</option><option value="TOP">仅上装</option><option value="BOTTOM">仅裤装</option></select>
                  </div>
                  {p.canManageTemplates && <button type="button" className="btn primary" disabled={savingDefaults} onClick={() => void handleSaveDefaults()}>{savingDefaults ? '保存中…' : '保存默认对照'}</button>}
                </div>
                <div className="lp-muted">只影响打印标签时的线下号型显示，绝不修改线上库存尺码与历史单据。优先级：单款特例 &gt; 尺码组+版型 &gt; 尺码组通用。</div>
                <table className="lp-table">
                  <thead><tr><th>线上尺码</th><th>线下国标号型（如 175/92A，可留空）</th><th>线下规格（如 48 / XL，可留空）</th></tr></thead>
                  <tbody>{activeGroup.sizes.map(sz => (
                    <tr key={sz.sizeId}>
                      <td><strong>{sz.sizeName}</strong></td>
                      <td><input type="text" className="lp-input-sm" style={{ width: 180 }} disabled={!p.canManageTemplates} placeholder="如 175/92A" value={defaultDraft[sz.sizeId]?.offlineModel ?? ''} onChange={e => setDefaultDraft(prev => ({ ...prev, [sz.sizeId]: { offlineModel: e.target.value, offlineSpec: prev[sz.sizeId]?.offlineSpec ?? '' } }))} /></td>
                      <td><input type="text" className="lp-input-sm" style={{ width: 140 }} disabled={!p.canManageTemplates} placeholder={sz.sizeName} value={defaultDraft[sz.sizeId]?.offlineSpec ?? ''} onChange={e => setDefaultDraft(prev => ({ ...prev, [sz.sizeId]: { offlineModel: prev[sz.sizeId]?.offlineModel ?? '', offlineSpec: e.target.value } }))} /></td>
                    </tr>
                  ))}</tbody>
                </table>
              </>
            ) : <div className="lp-empty">请选择左侧尺码组</div>}
          </div>
        </div>
      )}

      {printBatch && <LabelPrintModal api={api} batch={printBatch.res} requestedItems={printBatch.items} canManageTemplates={p.canManageTemplates} {...(p.onPrintingChange ? { onPrintingChange: p.onPrintingChange } : {})} onClose={() => setPrintBatch(null)} onPrinted={cnt => notify(`已发送 ${cnt} 张标签到打印机`)} onTemplateSynced={() => { if (selectedProductId) void loadWorkspace(selectedProductId, labelKind); }} />}

      {overrideModalOpen && workspace && (
        <div className="lp-modal-backdrop" role="dialog" aria-modal="true" aria-label="本款号型特例">
          <div className="lp-modal-card compact">
            <div className="lp-modal-head"><div><h3 className="lp-modal-title">本款号型特例 · {workspace.productCode}</h3><div className="lp-modal-sub">仅覆写当前款号打印时的线下号型，不影响尺码组默认规则</div></div><button type="button" className="btn" onClick={() => setOverrideModalOpen(false)} disabled={savingOverride}>关闭</button></div>
            <div style={{ padding: '12px 18px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span>版型：</span><select className="lp-input-sm" value={overrideFitId} onChange={e => switchOverrideFit(e.target.value)}>{workspace.fits.map(f => <option key={f.fitId} value={f.fitId}>{f.fitName}</option>)}</select></label>
                <button type="button" className="btn" onClick={() => void handleResetOverrides()} disabled={savingOverride}>恢复默认对照</button>
              </div>
              <table className="lp-table">
                <thead><tr><th>尺码</th><th>线下号型（留空跟随默认）</th><th>线下规格（留空跟随默认）</th></tr></thead>
                <tbody>{workspace.sizes.map(sz => {
                  const cur = workspace.fitSizeMappings.find(f => f.fitId === overrideFitId)?.items.find(i => i.sizeId === sz.sizeId);
                  return (
                    <tr key={sz.sizeId}>
                      <td><strong>{sz.sizeName}</strong></td>
                      <td><input type="text" className="lp-input-sm" placeholder={cur && cur.offlineModel ? `当前生效：${cur.offlineModel}` : '跟随默认'} value={overrideDraft[sz.sizeId]?.offlineModel ?? ''} onChange={e => setOverrideDraft(prev => ({ ...prev, [sz.sizeId]: { offlineModel: e.target.value, offlineSpec: prev[sz.sizeId]?.offlineSpec ?? '' } }))} /></td>
                      <td><input type="text" className="lp-input-sm" placeholder={cur && cur.offlineSpec ? `当前生效：${cur.offlineSpec}` : `默认：${sz.sizeName}`} value={overrideDraft[sz.sizeId]?.offlineSpec ?? ''} onChange={e => setOverrideDraft(prev => ({ ...prev, [sz.sizeId]: { offlineModel: prev[sz.sizeId]?.offlineModel ?? '', offlineSpec: e.target.value } }))} /></td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
            <div className="lp-modal-foot"><button type="button" className="btn" onClick={() => setOverrideModalOpen(false)} disabled={savingOverride}>取消</button><button type="button" className="btn primary" onClick={() => void handleSaveOverrides()} disabled={savingOverride}>{savingOverride ? '保存中…' : '保存本款特例'}</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
