import { useEffect, useMemo, useState } from 'react';
import { Tabs } from '@arco-design/web-react';
import type { SalesPerformanceHallDetail, SalesPerformanceLineItem, SalesPerformanceStyleItem } from '../../../../../../packages/application/src/sales-performance-ports.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiDrawer, UiEmpty, UiFilterInput, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { buildV2SalesViewHash, filterDetailLines, filterDetailStyles, formatMoneyDisplay, formatPlainMoney, parseMinorCents, renderHallChips, type HallDrawerMonthlyMetrics } from './core.ts';

export interface HallDetailDrawerV2Props { readonly visible: boolean; readonly hallKey: string | null; readonly hallNameFallback: string; readonly periodLabelFallback: string; readonly hallMetrics?: HallDrawerMonthlyMetrics | null; readonly detail: SalesPerformanceHallDetail | null; readonly loading: boolean; readonly error: string | null; readonly exporting: boolean; readonly onClose: () => void; readonly onAfterClose?: () => void; readonly onRetry: () => void; readonly onExport: (view: 'style' | 'doc', filteredStyles: readonly SalesPerformanceStyleItem[], filteredLines: readonly SalesPerformanceLineItem[]) => Promise<void>; readonly onNavigateSalesView: (salesViewHash: string) => void; }

export function HallDetailDrawerV2(p: HallDetailDrawerV2Props) {
  const [view, setView] = useState<'style' | 'doc'>('style'), [lineKind, setLineKind] = useState<'all' | 'SALE' | 'RETURN'>('all'), [search, setSearch] = useState('');
  useEffect(() => { if (!p.visible || !p.hallKey) return; setView('style'); setLineKind('all'); setSearch(''); }, [p.visible, p.hallKey]);
  const filteredStyles = useMemo(() => (p.detail ? filterDetailStyles(p.detail.byStyle, search) : []), [p.detail, search]);
  const filteredLines = useMemo(() => (p.detail ? filterDetailLines(p.detail.lines, lineKind, search) : []), [p.detail, lineKind, search]);
  const hallTitle = p.detail?.hallName ?? p.hallNameFallback, periodLabel = p.detail?.period.displayLabel ?? p.periodLabelFallback;
  const isClosedHall = Boolean(p.detail && !p.detail.enabled && p.detail.hallId !== null), hasReturn = Boolean(p.detail && parseMinorCents(p.detail.summary.returnAmount) > 0n);

  const styleColumns = useMemo<readonly UiDataColumn<SalesPerformanceStyleItem>[]>(() => [
    { key: 'style', header: '款号 / 品名', render: s => <div className="sp-style-cell">{s.productCode ? <span className="sp-code-mono">{s.productCode}</span> : null}<span className="sp-prod-name">{s.productName}</span></div> },
    { key: 'spec', header: '颜色 / 尺码', className: 'nj-muted-cell', render: s => [s.colorName, s.sizeName].filter(Boolean).join(' / ') || '—' },
    { key: 'salesQty', header: '销件', headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', render: s => s.salesQty },
    { key: 'returnQty', header: '退件', headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', render: s => <span className={BigInt(s.returnQty) > 0n ? 'sp-num-neg' : 'sp-num-muted'}>{s.returnQty}</span> },
    { key: 'netQty', header: '净件数', headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', render: s => <strong>{s.netQty}</strong> },
    { key: 'netAmount', header: '净销售额', headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', render: s => <strong className={parseMinorCents(s.netAmount) < 0n ? 'sp-num-neg' : undefined}>{formatPlainMoney(s.netAmount)}</strong> },
  ], []);

  const lineColumns = useMemo<readonly UiDataColumn<SalesPerformanceLineItem>[]>(() => [
    { key: 'date', header: '日期', className: 'nj-tabular nj-muted-cell', render: l => l.businessDate },
    { key: 'docNo', header: '销货单号', className: 'nj-tabular', render: l => { const h = buildV2SalesViewHash(l.salesId); return h ? <UiCellLink variant="number" onClick={() => p.onNavigateSalesView(h)}>{l.documentNumber}</UiCellLink> : <span className="sp-num-muted">{l.documentNumber}</span>; } },
    { key: 'style', header: '款式 / 规格', render: l => { const spec = [l.colorName, l.sizeName].filter(Boolean).join(' / '); return <><div className="sp-style-cell">{l.productCode ? <span className="sp-code-mono">{l.productCode}</span> : null}<span className="sp-prod-name">{l.productName}</span></div>{spec ? <div className="sp-line-spec">{spec}</div> : null}</>; } },
    { key: 'kind', header: '类型', render: l => <UiStatusTag tone={l.kind === 'RETURN' ? 'danger' : 'success'} label={l.kind === 'RETURN' ? '退货' : '销售'} /> },
    { key: 'qty', header: '件数', headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', render: l => { const q = BigInt(l.quantity); return <span className={l.kind === 'RETURN' ? 'sp-num-neg' : undefined}>{q > 0n ? `+${l.quantity}` : l.quantity}</span>; } },
    { key: 'price', header: '单价', headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', render: l => formatPlainMoney(l.dealPrice) },
    { key: 'netAmount', header: '净额', headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', render: l => <strong className={l.kind === 'RETURN' || l.netAmount.startsWith('-') ? 'sp-num-neg' : undefined}>{formatPlainMoney(l.netAmount)}</strong> },
  ], [p.onNavigateSalesView]);

  return (
    <UiDrawer visible={p.visible} width="min(calc(100vw - 48px), 1440px)" className="sp-detail-drawer" bodyClassName="sp-detail-drawer-body" closeLabel="关闭商品销售明细" maskClosable onClose={p.onClose} {...(p.onAfterClose ? { afterClose: p.onAfterClose } : {})}
      title={<div className="td-head-left"><span className="td-doc-no">{hallTitle} · 商品销售明细</span>{isClosedHall ? <UiStatusTag tone="neutral" label="已撤柜" /> : null}{periodLabel ? <span className="sp-drawer-period">{periodLabel}</span> : null}</div>}
      extra={<div className="td-head-actions"><UiButton disabled={p.loading || !p.detail || p.exporting} loading={p.exporting} onClick={() => void p.onExport(view, filteredStyles, filteredLines)}>导出明细</UiButton></div>}
      footer={<div className="sp-drawer-foot"><span className="nj-muted">{p.detail ? (view === 'style' ? `款式汇总：共 ${filteredStyles.length} 项${search.trim() ? `（总 ${p.detail.byStyle.length} 项）` : ''}` : `单据明细：共 ${filteredLines.length} 条${p.detail.truncated ? `（全期 ${p.detail.totalLines} 条，仅展示最近 1000 条）` : ''}`) : ' '}</span>{view === 'doc' ? <span className="nj-muted">点击销货单号可查看原单详情</span> : null}</div>}>
      {p.detail ? (
        <>
          <div className="sp-kpi-grid sp-kpi-grid--3" aria-label="营业厅业绩汇总">
            <div className="sp-kpi-card"><span className="sp-kpi-label">净销售额</span><div className={`sp-kpi-val ${parseMinorCents(p.detail.summary.netSalesAmount) < 0n ? 'sp-num-neg' : ''}`}>{formatMoneyDisplay(p.detail.summary.netSalesAmount)}</div><span className="sp-kpi-sub">净 {p.detail.summary.netQty} 件</span></div>
            <div className="sp-kpi-card"><span className="sp-kpi-label">销售额</span><div className="sp-kpi-val">{formatMoneyDisplay(p.detail.summary.salesAmount)}</div><span className="sp-kpi-sub">售 {p.detail.summary.salesQty} 件</span></div>
            <div className="sp-kpi-card"><span className="sp-kpi-label">退货金额</span><div className={`sp-kpi-val ${hasReturn ? 'sp-num-neg' : 'sp-num-muted'}`}>{formatMoneyDisplay(p.detail.summary.returnAmount)}</div><span className={`sp-kpi-sub ${BigInt(p.detail.summary.returnQty) > 0n ? 'sp-num-neg' : ''}`}>退 {p.detail.summary.returnQty} 件</span></div>
          </div>
          {p.hallMetrics && !p.hallMetrics.isHq && (p.hallMetrics.mtdRank !== null || p.hallMetrics.momPct || p.hallMetrics.yoyPct || p.hallMetrics.zeroDays !== null) ? (
            <div className="sp-v5-chips sp-drawer-metrics-strip">{renderHallChips({ mtdRank: p.hallMetrics.mtdRank, mtdRankDelta: p.hallMetrics.mtdRankDelta, mtdIsNew: p.hallMetrics.mtdIsNew, momPct: p.hallMetrics.momPct, yoyPct: p.hallMetrics.yoyPct, zeroDays: p.hallMetrics.zeroDays, showMonthly: p.hallMetrics.momPct !== null || p.hallMetrics.yoyPct !== null }).map((c, i) => <span key={i} className={c.cls}>{c.text}</span>)}</div>
          ) : null}
        </>
      ) : p.loading ? (
        <div className="sp-kpi-grid sp-kpi-grid--3" aria-hidden="true">{[0, 1, 2].map(idx => <div key={idx} className="sp-kpi-card"><span className="nj-skel-bar sp-skel-label" /><span className="nj-skel-bar sp-skel-value" /><span className="nj-skel-bar sp-skel-sub" /></div>)}</div>
      ) : null}
      <div className="sp-drawer-toolbar">
        <div className="sp-drawer-toolbar-left">
          <Tabs className="nj-theme sp-drawer-tabs" type="line" headerPadding={false} activeTab={view} onChange={key => setView(key === 'doc' ? 'doc' : 'style')}><Tabs.TabPane key="style" title={`按款式汇总${p.detail ? ` (${p.detail.byStyle.length})` : ''}`} /><Tabs.TabPane key="doc" title={`按单据明细${p.detail ? ` (${p.detail.truncated ? '1000+' : p.detail.lines.length})` : ''}`} /></Tabs>
          {view === 'doc' ? <div className="sp-seg-group" role="group" aria-label="单据明细类型筛选">{([['all', '全部'], ['SALE', '仅销售'], ['RETURN', '仅退货']] as const).map(([k, label]) => <button key={k} type="button" className={`sp-seg-btn ${lineKind === k ? 'is-active' : ''}`} aria-pressed={lineKind === k} onClick={() => setLineKind(k)}>{label}</button>)}</div> : null}
        </div>
        <div className="sp-drawer-search"><UiFilterInput value={search} aria-label="搜索商品或单号" placeholder={view === 'doc' ? '搜款号 / 品名 / 颜色 / 尺码 / 销货单号' : '搜款号 / 品名 / 颜色 / 尺码'} onChange={setSearch} /></div>
      </div>
      {p.error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={p.onRetry}>重试</UiButton>}>{p.error}</UiAlertBar> : null}
      {p.detail?.truncated && view === 'doc' ? <UiAlertBar tone="warning" label="明细已截断" actions={<UiButton type="text" onClick={() => setView('style')}>切到按款式汇总</UiButton>}>本期单据明细共 {p.detail.totalLines} 条，当前展示最近 1000 条；完整统计请查看「按款式汇总」。</UiAlertBar> : null}
      {view === 'style' ? (
        <UiDataTable<SalesPerformanceStyleItem> className="sp-drawer-table" ariaLabel="按款式汇总明细表" rows={filteredStyles} columns={styleColumns} rowKey={s => s.styleKey} loading={p.loading} empty={<UiEmpty message={search.trim() ? '没有匹配的商品款式' : '该时段暂无销售商品'} actions={search.trim() ? <UiButton onClick={() => setSearch('')}>清空搜索</UiButton> : undefined} />} />
      ) : (
        <UiDataTable<SalesPerformanceLineItem> className="sp-drawer-table" ariaLabel="按单据明细表" rows={filteredLines} columns={lineColumns} rowKey={l => l.lineId} loading={p.loading} empty={<UiEmpty message={search.trim() || lineKind !== 'all' ? '没有匹配的单据明细' : '该时段暂无单据明细'} actions={search.trim() || lineKind !== 'all' ? <UiButton onClick={() => { setSearch(''); setLineKind('all'); }}>重置筛选</UiButton> : undefined} />} />
      )}
    </UiDrawer>
  );
}
