import { useReactivation } from '../../app/use-reactivation.ts';
import './sales-performance.css';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { beijingTodayIso, type WecomPushPreviewView, type PerformancePeriodMode, type SalesPerformanceHallDetail, type SalesPerformanceHallRow, type SalesPerformanceLineItem, type SalesPerformanceReport, type SalesPerformanceStyleItem, type SaveWecomPerformanceSettingsInput, type WecomPerformanceSettingsView } from '../../../../../../packages/application/src/sales-performance-ports.ts';
import { createSalesPerformanceHttpClient, SalesPerformanceHttpError } from '../../../sales-performance/client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiEmpty, UiFilterField, UiFilterRegion, UiFilterSelect, UiListPage, UiPageHeader, UiSortHeading, UiStatusTag, UiSwitch, type UiDataColumn } from '../../ui/index.ts';
import { buildHallChoicesWithCache, buildMainTableProjection, canManageWecomPush, DEFAULT_SORT_STATE, describeWecomStatus, findPosterHallMetrics, formatHallLabel, formatMoneyDisplay, formatPlainMoney, getQuickPeriodAnchor, isSamePeriod, MODE_LABELS, MODE_SHORT_LABELS, normalizePerformanceDate, parseMinorCents, projectPosterView, resolveModeSwitchAnchor, resolvePeriodBounds, type CachedHallChoiceInfo, type SalesPerformanceRouteState, type SalesPerformanceSortKey, type SalesPerformanceSortState, type SalesPerformanceViewMode } from './core.ts';
import { HallDetailDrawerV2 } from './HallDetailDrawerV2.tsx';
import { PeriodDatePickerV2 } from './PeriodDatePickerV2.tsx';
import { WarRoomViewV2 } from './WarRoomViewV2.tsx';
import { WecomPushModalV2 } from './WecomPushModalV2.tsx';
import { buildHallDetailWorkbookSpec, buildMainReportWorkbookSpec, downloadPerformanceWorkbook } from './workbook.ts';

export type { SalesPerformanceRouteState } from './core.ts';
type MainDisplayRow =
  | { readonly kind: 'hall'; readonly key: string; readonly row: SalesPerformanceHallRow; readonly zero: boolean }
  | { readonly kind: 'total'; readonly key: '__TOTAL__' };

export function SalesPerformancePageV2(p: V2RegisteredPageProps<SalesPerformanceRouteState>) {
  const client = useMemo(() => createSalesPerformanceHttpClient(p.session.http), [p.session.http]);
  const isAdmin = useMemo(() => canManageWecomPush(p.principal), [p.principal]), filterId = useId();
  const [mode, setMode] = useState<PerformancePeriodMode>(p.initialRoute.mode);
  const [anchorDate, setAnchorDate] = useState<string>(p.initialRoute.date || beijingTodayIso());
  const [beijingToday, setBeijingToday] = useState<string>(() => beijingTodayIso());
  const [viewMode, setViewMode] = useState<SalesPerformanceViewMode>('board');
  const [selectedHallKeys, setSelectedHallKeys] = useState<string[]>([]), [hideZeroHalls, setHideZeroHalls] = useState(false), [sort, setSort] = useState<SalesPerformanceSortState>(DEFAULT_SORT_STATE);
  const [report, setReport] = useState<SalesPerformanceReport | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null), [exportingMain, setExportingMain] = useState(false), [notice, setNotice] = useState<{ readonly tone: 'success' | 'danger'; readonly text: string } | null>(null);
  const [selectedHallKey, setSelectedHallKey] = useState<string | null>(null), [selectedHallFallbackName, setSelectedHallFallbackName] = useState(''), [detail, setDetail] = useState<SalesPerformanceHallDetail | null>(null), [detailLoading, setDetailLoading] = useState(false), [detailError, setDetailError] = useState<string | null>(null), [exportingDetail, setExportingDetail] = useState(false);
  const [wecomSettings, setWecomSettings] = useState<WecomPerformanceSettingsView | null>(null), [wecomOpen, setWecomOpen] = useState(false), [wecomSaving, setWecomSaving] = useState(false), [wecomPushing, setWecomPushing] = useState(false), [wecomError, setWecomError] = useState<string | null>(null);
  const [wecomPreview, setWecomPreview] = useState<WecomPushPreviewView | null>(null), [previewError, setPreviewError] = useState<string | null>(null);
  useEffect(() => { setWecomPreview(null); setPreviewError(null); if (!wecomOpen || !isAdmin) return; const ac = new AbortController(); void client.getWecomPreview({ mode, date: anchorDate }, ac.signal).then(v => { if (!ac.signal.aborted) setWecomPreview(v); }).catch(() => { if (!ac.signal.aborted) setPreviewError('战报预览加载失败，请关闭后重试'); }); return () => ac.abort(); }, [wecomOpen, isAdmin, client, mode, anchorDate]);
  const rememberedDayRef = useRef<string>(p.initialRoute.date || beijingTodayIso());
  const hallLabelCacheRef = useRef<Map<string, CachedHallChoiceInfo>>(new Map());
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null), reportSeqRef = useRef(0), reportAbortRef = useRef<AbortController | null>(null), detailSeqRef = useRef(0), detailAbortRef = useRef<AbortController | null>(null), tableViewportRef = useRef<HTMLDivElement>(null), boardViewportRef = useRef<HTMLDivElement>(null), restoreRef = useRef<{ trigger: HTMLElement | null; scrollTop: number; scrollLeft: number; mode: SalesPerformanceViewMode } | null>(null);

  const showNotice = useCallback((text: string, tone: 'success' | 'danger' = 'success') => { if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current); setNotice({ tone, text }); if (tone === 'success') noticeTimerRef.current = setTimeout(() => { noticeTimerRef.current = null; setNotice(null); }, 4000); }, []);
  useEffect(() => { if (p.active === false) return; const syncToday = () => { if (document.hidden) return; const next = beijingTodayIso(); setBeijingToday(prev => (prev === next ? prev : next)); }; syncToday(); const timer = setInterval(syncToday, 30_000); window.addEventListener('focus', syncToday); document.addEventListener('visibilitychange', syncToday); return () => { clearInterval(timer); window.removeEventListener('focus', syncToday); document.removeEventListener('visibilitychange', syncToday); }; }, [p.active]);
  useEffect(() => () => { if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current); reportAbortRef.current?.abort(); detailAbortRef.current?.abort(); }, []);
  useEffect(() => { const nextDate = p.initialRoute.date || beijingTodayIso(); if (p.initialRoute.mode !== 'MONTH') rememberedDayRef.current = nextDate; setMode(prev => (prev === p.initialRoute.mode ? prev : p.initialRoute.mode)); setAnchorDate(prev => (prev === nextDate ? prev : nextDate)); detailAbortRef.current?.abort(); ++detailSeqRef.current; setSelectedHallKey(null); setDetail(null); setDetailError(null); setDetailLoading(false); }, [p.initialRoute]);
  const handleHttpError = useCallback((err: unknown, fallback: string, setMsg: (msg: string) => void) => { if (err instanceof SalesPerformanceHttpError) { if (err.kind === 'aborted') return; if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { p.session.onAccessFailure({ kind: err.kind }); return; } setMsg(err.message); } else setMsg(fallback); }, [p.session]);
  const loadReport = useCallback(async () => {
    reportAbortRef.current?.abort(); const ac = new AbortController(); reportAbortRef.current = ac; const seq = ++reportSeqRef.current; setLoading(true); setError(null);
    try { const res = await client.queryReport({ mode, date: anchorDate }, ac.signal); if (seq === reportSeqRef.current && !ac.signal.aborted) { for (const r of res.rows) hallLabelCacheRef.current.set(r.hallKey, { label: r.hallName, display: formatHallLabel(r), closed: !r.enabled && r.hallId !== null }); setReport(res); } }
    catch (err) { if (seq === reportSeqRef.current && !ac.signal.aborted) handleHttpError(err, '加载业绩报告失败，请稍后重试', setError); }
    finally { if (seq === reportSeqRef.current && !ac.signal.aborted) setLoading(false); }
  }, [client, mode, anchorDate, handleHttpError]);
  const loadWecomSettings = useCallback(async () => { if (!isAdmin) return; try { setWecomSettings(await client.getWecomSettings()); } catch { /* Non-blocking */ } }, [client, isAdmin]);
  useReactivation(p.active, () => void loadReport());
  useEffect(() => { void loadReport(); }, [loadReport]); useEffect(() => { void loadWecomSettings(); }, [loadWecomSettings]);
  const closeDetail = useCallback(() => { detailAbortRef.current?.abort(); ++detailSeqRef.current; setSelectedHallKey(null); setDetail(null); setDetailError(null); setDetailLoading(false); }, []);
  const restoreFocusAndScroll = useCallback(() => { const saved = restoreRef.current; restoreRef.current = null; if (!saved) return; requestAnimationFrame(() => { const el = saved.mode === 'board' ? boardViewportRef.current : tableViewportRef.current; if (el) { el.scrollTop = saved.scrollTop; el.scrollLeft = saved.scrollLeft; } if (saved.trigger && document.contains(saved.trigger)) saved.trigger.focus({ preventScroll: true }); }); }, []);
  const updatePeriod = useCallback((nextMode: PerformancePeriodMode, nextDate: string, preserveDay = false) => {
    const target = preserveDay ? resolveModeSwitchAnchor(mode, nextMode, nextDate, rememberedDayRef.current) : normalizePerformanceDate(nextMode, nextDate);
    if (nextMode !== 'MONTH') rememberedDayRef.current = target;
    else if (!preserveDay) rememberedDayRef.current = target;
    closeDetail(); setMode(nextMode); setAnchorDate(target); p.onRouteChange({ mode: nextMode, date: target });
  }, [mode, closeDetail, p]);
  const openHallDetail = useCallback(async (hallKey: string, hallName: string) => {
    if (!report || loading || error) return;
    const activeViewport = viewMode === 'board' ? boardViewportRef.current : tableViewportRef.current;
    restoreRef.current = { trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null, scrollTop: activeViewport?.scrollTop ?? 0, scrollLeft: activeViewport?.scrollLeft ?? 0, mode: viewMode };
    detailAbortRef.current?.abort(); const ac = new AbortController(); detailAbortRef.current = ac; const seq = ++detailSeqRef.current;
    setSelectedHallKey(hallKey); setSelectedHallFallbackName(hallName); setDetail(null); setDetailError(null); setDetailLoading(true);
    try { const res = await client.queryHallDetail({ mode: report.period.mode, date: report.period.anchorDate, hallKey }, ac.signal); if (seq === detailSeqRef.current && !ac.signal.aborted) setDetail(res); }
    catch (err) { if (seq === detailSeqRef.current && !ac.signal.aborted) handleHttpError(err, '加载营业厅商品明细失败', setDetailError); }
    finally { if (seq === detailSeqRef.current && !ac.signal.aborted) setDetailLoading(false); }
  }, [client, report, loading, error, handleHttpError]);

  const hallChoices = useMemo(() => buildHallChoicesWithCache(report?.rows ?? [], selectedHallKeys, hallLabelCacheRef.current, p.principal.hallId), [report, selectedHallKeys, p.principal.hallId]);
  const projection = useMemo(() => buildMainTableProjection(report?.rows ?? [], selectedHallKeys, hideZeroHalls, sort), [report, selectedHallKeys, hideZeroHalls, sort]);
  const warRoomView = useMemo(() => projectPosterView(report, selectedHallKeys, hideZeroHalls), [report, selectedHallKeys, hideZeroHalls]);
  const drawerHallMetrics = useMemo(() => findPosterHallMetrics(report, selectedHallKey), [report, selectedHallKey]);
  const toggleSort = useCallback((key: SalesPerformanceSortKey) => setSort(prev => prev.key === key ? { key, direction: prev.direction === 'descending' ? 'ascending' : 'descending' } : { key, direction: 'descending' }), []);
  const currentQuickAnchor = useMemo(() => getQuickPeriodAnchor(mode, 'CURRENT'), [mode, beijingToday]), prevQuickAnchor = useMemo(() => getQuickPeriodAnchor(mode, 'PREVIOUS'), [mode, beijingToday]);
  const isDefaultState = isSamePeriod(mode, anchorDate, currentQuickAnchor) && selectedHallKeys.length === 0 && !hideZeroHalls && sort.key === DEFAULT_SORT_STATE.key && sort.direction === DEFAULT_SORT_STATE.direction;
  const handleReset = useCallback(() => { setSelectedHallKeys([]); setHideZeroHalls(false); setSort(DEFAULT_SORT_STATE); updatePeriod(mode, getQuickPeriodAnchor(mode, 'CURRENT')); }, [mode, updatePeriod]);
  const handleExportMain = useCallback(async () => { if (!report || loading || error || exportingMain) return; setExportingMain(true); try { const spec = buildMainReportWorkbookSpec({ report, exportRows: projection.exportRows, summary: projection.summary, isHallSubset: projection.isHallSubset }); await downloadPerformanceWorkbook(spec.rows, spec.title, spec.filename); showNotice(`已导出 ${spec.filename}`); } catch (err) { showNotice(err instanceof Error && err.message ? `导出失败：${err.message}` : '导出失败，请缩小筛选范围后重试', 'danger'); } finally { setExportingMain(false); } }, [report, loading, error, exportingMain, projection, showNotice]);
  const handleExportDetail = useCallback(async (view: 'style' | 'doc', filteredStyles: readonly SalesPerformanceStyleItem[], filteredLines: readonly SalesPerformanceLineItem[]) => { if (!detail || exportingDetail) return; setExportingDetail(true); try { const spec = buildHallDetailWorkbookSpec({ detail, view, filteredStyles, filteredLines }); await downloadPerformanceWorkbook(spec.rows, spec.title, spec.filename); showNotice(`已导出 ${spec.filename}`); } catch (err) { showNotice(err instanceof Error && err.message ? `导出失败：${err.message}` : '导出失败，请缩小筛选范围后重试', 'danger'); } finally { setExportingDetail(false); } }, [detail, exportingDetail, showNotice]);
  const handleNavigateSalesView = useCallback((salesViewHash: string) => { closeDetail(); window.location.hash = salesViewHash; }, [closeDetail]);
  const openWecomModal = useCallback(() => { if (!isAdmin || !wecomSettings) return; setWecomError(null); setWecomOpen(true); }, [isAdmin, wecomSettings]);
  const handleSaveWecom = useCallback(async (input: SaveWecomPerformanceSettingsInput) => { if (!isAdmin) return; setWecomSaving(true); setWecomError(null); try { setWecomSettings(await client.saveWecomSettings(input)); setWecomOpen(false); showNotice('企业微信推送设置已保存'); } catch (err) { handleHttpError(err, '保存设置失败，请稍后重试', setWecomError); } finally { setWecomSaving(false); } }, [isAdmin, client, handleHttpError, showNotice]);
  const handlePushWecomNow = useCallback(async () => { if (!isAdmin || !report || loading || error) return; setWecomPushing(true); setWecomError(null); try { const res = await client.pushWecom({ mode: report.period.mode, date: report.period.anchorDate, triggerKind: 'MANUAL' }); await loadWecomSettings(); if (res.ok) showNotice(`已推送【${MODE_LABELS[report.period.mode]}】到企业微信群`); else setWecomError(res.errorMessage ?? '企业微信推送失败'); } catch (err) { handleHttpError(err, '推送失败，请稍后重试', setWecomError); } finally { setWecomPushing(false); } }, [isAdmin, report, loading, error, client, loadWecomSettings, handleHttpError, showNotice]);

  const wecomStatus = useMemo(() => describeWecomStatus(wecomSettings), [wecomSettings]);
  const resolvedPeriod = useMemo(() => report?.period ?? resolvePeriodBounds(mode, anchorDate), [report?.period, mode, anchorDate]);
  const activeHallCount = projection.summary.hallCount - projection.summary.zeroHallCount;
  const hasReturnSummary = parseMinorCents(projection.summary.returnAmount) > 0n, hasReturnQtySummary = BigInt(projection.summary.returnQty) > 0n;
  const summaryPrefix = projection.isHallSubset ? '所选营业厅' : '全公司';

  const displayRows = useMemo<readonly MainDisplayRow[]>(() => { if (projection.summary.hallCount === 0) return []; const out: MainDisplayRow[] = []; for (const row of projection.activeRows) out.push({ kind: 'hall', key: row.hallKey, row, zero: false }); for (const row of projection.visibleZeroRows) out.push({ kind: 'hall', key: row.hallKey, row, zero: true }); out.push({ kind: 'total', key: '__TOTAL__' }); return out; }, [projection]);
  const columns = useMemo<readonly UiDataColumn<MainDisplayRow>[]>(() => {
    const sortCol = (key: SalesPerformanceSortKey, label: string, renderCell: (item: MainDisplayRow) => React.ReactNode): UiDataColumn<MainDisplayRow> => ({ key, header: <UiSortHeading label={label} {...(sort.key === key ? { direction: sort.direction } : {})} onClick={() => toggleSort(key)} />, headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', ...(sort.key === key ? { headerAriaSort: sort.direction } : {}), render: renderCell });
    return [
      { key: 'hall', header: '营业厅', className: 'sp-col-hall', headerClassName: 'sp-col-hall', render: item => item.kind === 'total' ? <strong>{summaryPrefix}合计</strong> : <div className="sp-hall-name-wrap">{item.zero ? <span className="sp-num-muted">{item.row.hallName}</span> : <strong>{item.row.hallName}</strong>}{!item.row.enabled && item.row.hallId !== null ? <UiStatusTag tone="neutral" label="已撤柜" /> : null}</div> },
      sortCol('salesAmount', '销售额', item => item.kind === 'total' ? formatPlainMoney(projection.summary.salesAmount) : <span className={item.zero ? 'sp-num-muted' : undefined}>{formatPlainMoney(item.row.salesAmount)}</span>),
      sortCol('salesQty', '件数', item => item.kind === 'total' ? projection.summary.salesQty : <span className={item.zero ? 'sp-num-muted' : undefined}>{item.row.salesQty}</span>),
      sortCol('returnQty', '退货件数', item => { const val = item.kind === 'total' ? projection.summary.returnQty : item.row.returnQty; return <span className={BigInt(val) > 0n ? 'sp-num-neg' : 'sp-num-muted'}>{val}</span>; }),
      sortCol('returnAmount', '退货金额', item => { const val = item.kind === 'total' ? projection.summary.returnAmount : item.row.returnAmount; return <span className={parseMinorCents(val) > 0n ? 'sp-num-neg' : 'sp-num-muted'}>{formatPlainMoney(val)}</span>; }),
      sortCol('netSalesAmount', '净销售额', item => item.kind === 'total' ? <strong className={parseMinorCents(projection.summary.netSalesAmount) < 0n ? 'sp-num-neg' : undefined}>{formatPlainMoney(projection.summary.netSalesAmount)}</strong> : item.zero ? <span className="sp-num-muted">{formatPlainMoney(item.row.netSalesAmount)}</span> : <strong className={parseMinorCents(item.row.netSalesAmount) < 0n ? 'sp-num-neg' : undefined}>{formatPlainMoney(item.row.netSalesAmount)}</strong>),
      sortCol('netQty', '净件数', item => item.kind === 'total' ? <strong>{projection.summary.netQty}</strong> : item.zero ? <span className="sp-num-muted">{item.row.netQty}</span> : <strong>{item.row.netQty}</strong>),
      { key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th', className: 'nj-sticky-action-td', render: item => item.kind === 'hall' && !item.zero ? <UiCellLink onClick={() => void openHallDetail(item.row.hallKey, item.row.hallName)}>看明细</UiCellLink> : <span className="sp-num-muted">—</span> },
    ];
  }, [sort, toggleSort, summaryPrefix, projection.summary, openHallDetail]);

  return (
    <UiListPage className={`sp-v2-page ${viewMode === 'board' ? 'sp-v2-page--board' : ''}`}>
      <UiPageHeader title="业绩报告" actions={<><div className="sp-seg-group sp-view-switch" role="group" aria-label="视图切换"><button type="button" className={`sp-seg-btn ${viewMode === 'board' ? 'is-active' : ''}`} aria-pressed={viewMode === 'board'} onClick={() => setViewMode('board')}>战报视图</button><button type="button" className={`sp-seg-btn ${viewMode === 'table' ? 'is-active' : ''}`} aria-pressed={viewMode === 'table'} onClick={() => setViewMode('table')}>明细表</button></div>{isAdmin ? <UiButton disabled={!wecomSettings} onClick={openWecomModal}>企微推送设置</UiButton> : null}<UiButton disabled={!report || loading || Boolean(error) || exportingMain} loading={exportingMain} onClick={() => void handleExportMain()}>导出 Excel</UiButton></>} />
      <UiFilterRegion className="sp-filter-region" aria-label="业绩报告筛选">
        <div className="sp-filter-row">
          <UiFilterField label="统计周期"><div className="sp-seg-group" role="group" aria-label="报告周期">{(['DAY', 'WEEK', 'MONTH'] as const).map(k => <button key={k} type="button" className={`sp-seg-btn ${mode === k ? 'is-active' : ''}`} aria-pressed={mode === k} onClick={() => updatePeriod(k, anchorDate, true)}>{MODE_SHORT_LABELS[k]}</button>)}</div></UiFilterField>
          <UiFilterField label={mode === 'DAY' ? '业务日期' : mode === 'WEEK' ? '统计周' : '统计月份'} htmlFor={`${filterId}-date`}><PeriodDatePickerV2 id={`${filterId}-date`} mode={mode} value={anchorDate} todayKey={beijingToday} onChange={nextDate => updatePeriod(mode, nextDate)} /></UiFilterField>
          <UiFilterField label="快捷切换"><div className="sp-seg-group" role="group" aria-label="快捷切换">{([['CURRENT', mode === 'DAY' ? '今天' : mode === 'WEEK' ? '本周' : '本月', currentQuickAnchor], ['PREVIOUS', mode === 'DAY' ? '昨天' : mode === 'WEEK' ? '上周' : '上月', prevQuickAnchor]] as const).map(([preset, label, target]) => { const active = isSamePeriod(mode, anchorDate, target); return <button key={preset} type="button" className={`sp-seg-btn ${active ? 'is-active' : ''}`} aria-pressed={active} onClick={() => updatePeriod(mode, getQuickPeriodAnchor(mode, preset))}>{label}</button>; })}</div></UiFilterField>
          <UiFilterField label="营业厅" htmlFor={`${filterId}-hall`} className="sp-filter-hall"><UiFilterSelect id={`${filterId}-hall`} label="营业厅" value={selectedHallKeys} onChange={setSelectedHallKeys} choices={hallChoices} placeholder="全部营业厅" searchPlaceholder="营业厅 / 城市 / 首字母" allLabel="全部营业厅" /></UiFilterField>
          <div className="sp-filter-switch"><UiSwitch size="small" checked={(viewMode === 'board' ? Boolean(warRoomView?.canHideZero) : projection.canHideZero) && hideZeroHalls} disabled={viewMode === 'board' ? !warRoomView?.canHideZero : !projection.canHideZero} ariaLabel="隐藏无业绩营业厅" label={projection.zeroRows.length > 0 ? `隐藏无业绩营业厅（${projection.zeroRows.length}）` : '隐藏无业绩营业厅'} onChange={setHideZeroHalls} /></div>
          <div className="sp-filter-actions">{loading && report ? <span className="sp-refreshing-tag">正在更新…</span> : null}<UiButton disabled={isDefaultState} onClick={handleReset}>重置</UiButton></div>
        </div>
        {notice ? <UiAlertBar tone={notice.tone === 'danger' ? 'danger' : 'success'} label={notice.tone === 'danger' ? '提示' : '已完成'} onClose={() => setNotice(null)}>{notice.text}</UiAlertBar> : null}
        {error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void loadReport()}>重试</UiButton>}>{error}</UiAlertBar> : null}
      </UiFilterRegion>
      {viewMode === 'board' ? <WarRoomViewV2 view={warRoomView} report={report} loading={loading} scrollRef={boardViewportRef} selectedHallKey={selectedHallKey} selectedHallKeys={selectedHallKeys} onSelectHall={(k, name) => void openHallDetail(k, name)} onShowHiddenZero={() => setHideZeroHalls(false)} onClearHallFilter={() => setSelectedHallKeys([])} /> : (
        <>
          <div className="sp-kpi-grid sp-kpi-grid--main" aria-label={`${summaryPrefix}核心业绩摘要`}>
            {loading && !report ? [0, 1, 2, 3].map(idx => <div key={idx} className="sp-kpi-card" aria-hidden="true"><span className="nj-skel-bar sp-skel-label" /><span className="nj-skel-bar sp-skel-value" /><span className="nj-skel-bar sp-skel-sub" /></div>) : <>
              <div className="sp-kpi-card"><span className="sp-kpi-label">{summaryPrefix}净销售额</span><div className={`sp-kpi-val ${parseMinorCents(projection.summary.netSalesAmount) < 0n ? 'sp-num-neg' : ''}`}>{formatMoneyDisplay(projection.summary.netSalesAmount)}</div><span className="sp-kpi-sub">净 {projection.summary.netQty} 件</span></div>
              <div className="sp-kpi-card"><span className="sp-kpi-label">销售额</span><div className="sp-kpi-val">{formatMoneyDisplay(projection.summary.salesAmount)}</div><span className="sp-kpi-sub">售 {projection.summary.salesQty} 件</span></div>
              <div className="sp-kpi-card"><span className="sp-kpi-label">退货金额</span><div className={`sp-kpi-val ${hasReturnSummary ? 'sp-num-neg' : 'sp-num-muted'}`}>{formatMoneyDisplay(projection.summary.returnAmount)}</div><span className={`sp-kpi-sub ${hasReturnQtySummary ? 'sp-num-neg' : ''}`}>退 {projection.summary.returnQty} 件</span></div>
              <div className="sp-kpi-card"><span className="sp-kpi-label">开单门店</span><div className="sp-kpi-val">{activeHallCount} / {projection.summary.hallCount} 厅</div><span className="sp-kpi-sub">{projection.summary.zeroHallCount > 0 ? `无业绩 ${projection.summary.zeroHallCount} 厅` : '全部门店均有业绩'}</span></div>
            </>}
          </div>
          <UiDataTable<MainDisplayRow> scrollRef={tableViewportRef} className="sp-main-table" ariaLabel="营业厅业绩列表" rows={displayRows} columns={columns} rowKey={item => item.key} loading={loading && !report} isRowSelected={item => item.kind === 'hall' && selectedHallKey === item.row.hallKey} isRowInteractive={item => item.kind === 'hall' && !item.zero} rowClassName={item => (item.kind === 'total' ? 'sp-row-total' : item.zero ? 'sp-row-zero' : undefined)} onRowClick={item => { if (item.kind === 'hall' && !item.zero) void openHallDetail(item.row.hallKey, item.row.hallName); }} empty={<UiEmpty message={selectedHallKeys.length > 0 ? '暂无匹配的营业厅' : '本期暂无营业厅业绩数据'} actions={selectedHallKeys.length > 0 ? <UiButton onClick={() => setSelectedHallKeys([])}>清空营业厅筛选</UiButton> : undefined} />} />
        </>
      )}
      <footer className="nj-theme nj-pagination-footer sp-footer">
        <div className="nj-pagination-left">{viewMode === 'board' && warRoomView && !warRoomView.isHallSubset ? <span>在营门店 <strong>{warRoomView.retailTotalCount}</strong> 厅{warRoomView.hqHalls.length > 0 ? `（另含总仓 ${warRoomView.hqHalls.length} 个，不含已停用门店）` : '（不含已停用门店）'}{warRoomView.hiddenZeroCount > 0 ? ` · 已隐藏 ${warRoomView.hiddenZeroCount} 个零业绩厅` : ''}</span> : <span>共 <strong>{projection.summary.hallCount}</strong> 个营业厅{projection.hiddenZeroCount > 0 ? `（已隐藏 ${projection.hiddenZeroCount} 个无业绩厅）` : ''}</span>}<span className="sp-footer-sep" aria-hidden="true">·</span><span>统计区间：{resolvedPeriod.displayLabel}</span></div>
        {isAdmin ? <div className="nj-pagination-right"><span className="sp-wecom-foot-status" title={wecomStatus.lastFailedReason ?? undefined}><span>企微推送：<strong>{wecomStatus.scheduleText}</strong></span>{wecomStatus.lastLogText ? <span className={wecomStatus.lastFailedReason ? 'sp-num-neg' : 'nj-muted'}>· {wecomStatus.lastLogText}</span> : null}</span><UiCellLink disabled={!wecomSettings} onClick={openWecomModal}>预览 / 补发 ›</UiCellLink></div> : null}
      </footer>
      <HallDetailDrawerV2 visible={selectedHallKey !== null} hallKey={selectedHallKey} hallNameFallback={selectedHallFallbackName || '营业厅'} periodLabelFallback={resolvedPeriod.displayLabel} hallMetrics={drawerHallMetrics} detail={detail} loading={detailLoading} error={detailError} exporting={exportingDetail} onClose={closeDetail} onAfterClose={restoreFocusAndScroll} onRetry={() => { if (selectedHallKey) void openHallDetail(selectedHallKey, selectedHallFallbackName); }} onExport={handleExportDetail} onNavigateSalesView={handleNavigateSalesView} />
      {isAdmin ? <WecomPushModalV2 preview={wecomPreview} previewError={previewError} visible={wecomOpen} isAdmin={isAdmin} settings={wecomSettings} report={report} mode={mode} anchorDate={anchorDate} reportLoading={loading} reportError={error} saving={wecomSaving} pushing={wecomPushing} error={wecomError} onClose={() => setWecomOpen(false)} onSave={handleSaveWecom} onPushNow={handlePushWecomNow} /> : null}
    </UiListPage>
  );
}
