import { useEffect, useRef, useState } from 'react';
import type { ReplenishmentConfigDto, ReplenishmentListFilter, ReplenishmentListPageDto, ReplenishmentOrderDetailDto, ReplenishmentOrderSummaryDto, ReplenishmentStoreOption } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { formatBeijingTime } from '../../../replenishment/print-a4.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { Pagination } from '../common/ui/pagination.tsx';
import { documentDateOrderMessage } from './date-order-message.ts';
import { SourceDate } from './source-controls.tsx';
import { ReplenishmentLogisticsModal, ReplenishmentPrintModal, ReplenishmentSettingsModal, ReplenishmentShipModal } from './replenishment-modals.tsx';

export interface ReplenishmentListViewState { draft: ReplenishmentListFilter; applied: ReplenishmentListFilter; page: number; pageSize: 20 | 50 | 100 | 200 }
export function newReplenishmentListViewState(): ReplenishmentListViewState {
  const empty: ReplenishmentListFilter = { startDate: null, endDate: null, status: 'ALL', hallId: null, keyword: '' };
  return { draft: { ...empty }, applied: { ...empty }, page: 1, pageSize: 20 };
}

export function ReplenishmentList(p: { scope: ReadScope; role: 'ADMIN' | 'WAREHOUSE' | 'SALESPERSON'; client: ReplenishmentHttpClient; view: ReplenishmentListViewState; onWritingChange?: (writing: boolean) => void; create: () => void; openDetail: (id: string) => void; onWithdrawnToEdit: (order: ReplenishmentOrderDetailDto) => void; notify: (msg: string) => void; denied: (error: HttpQueryError) => void }) {
  const isSales = p.role === 'SALESPERSON';
  const [draft, setDraft] = useState<ReplenishmentListFilter>(() => ({ ...p.view.draft })), [applied, setApplied] = useState<ReplenishmentListFilter>(() => ({ ...p.view.applied }));
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [pageData, setPageData] = useState<ReplenishmentListPageDto | null>(null);
  const [stores, setStores] = useState<readonly ReplenishmentStoreOption[]>([]), [config, setConfig] = useState<ReplenishmentConfigDto | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set()), [shipTargets, setShipTargets] = useState<readonly ReplenishmentOrderSummaryDto[]>([]);
  const [printOrder, setPrintOrder] = useState<ReplenishmentOrderDetailDto | null>(null), [logisticsOrder, setLogisticsOrder] = useState<ReplenishmentOrderSummaryDto | null>(null), [settingsOpen, setSettingsOpen] = useState(false);
  const reqCtrl = useRef<AbortController | null>(null), withdrawingRef = useRef(false);
  useEffect(() => { p.view.draft = draft; }, [draft, p.view]);

  const loadList = (filter: ReplenishmentListFilter, page: number, pageSize: 20 | 50 | 100 | 200) => {
    const dateErr = documentDateOrderMessage(filter.startDate ?? '', filter.endDate ?? '');
    if (dateErr) { setError(dateErr); return; }
    reqCtrl.current?.abort(); const ctrl = new AbortController(); reqCtrl.current = ctrl;
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setBusy(true); setError('');
    void p.client.listOrders({ ...filter, page, pageSize }, signal).then(res => {
      if (signal.aborted) return;
      p.view.applied = { ...filter }; p.view.page = page; p.view.pageSize = pageSize;
      setApplied({ ...filter }); setPageData(res); setSelectedIds(new Set());
    }, err => {
      if (signal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setError(err instanceof Error ? err.message : '补货表列表读取失败，请重试。');
    }).finally(() => { if (reqCtrl.current === ctrl) { reqCtrl.current = null; setBusy(false); } });
  };

  useEffect(() => {
    const signal = p.scope.signal;
    if (!isSales) {
      void p.client.listStores(signal).then(r => { if (!signal.aborted) setStores(r.stores); }, () => {});
      void p.client.getConfig(signal).then(r => { if (!signal.aborted) setConfig(r.config); }, () => {});
    }
    loadList(p.view.applied, p.view.page, p.view.pageSize);
    return () => { reqCtrl.current?.abort(); reqCtrl.current = null; };
  }, [p.scope]);

  const items = pageData?.items ?? [];
  const lockHallId = (() => { for (const id of selectedIds) { const h = items.find(o => o.id === id && o.status === 'PENDING'); if (h) return h.hallId; } return null; })();
  const lockStoreName = lockHallId ? (items.find(o => o.hallId === lockHallId)?.storeName ?? '') : '';
  const sameStorePending = lockHallId ? items.filter(o => o.hallId === lockHallId && o.status === 'PENDING') : [];
  const handleReset = () => { const e: ReplenishmentListFilter = { startDate: null, endDate: null, status: 'ALL', hallId: null, keyword: '' }; setDraft(e); loadList(e, 1, p.view.pageSize); };
  const handleOpenPrint = async (id: string) => { try { setPrintOrder((await p.client.getDetail(id, p.scope.signal)).order); } catch (err) { p.notify(err instanceof Error ? err.message : '读取打印数据失败'); } };
  const handleWithdraw = async (id: string) => { if (withdrawingRef.current) return; withdrawingRef.current = true; p.onWritingChange?.(true); try { const r = await p.client.withdrawOrder(id); p.notify(`已撤回 ${r.order.number}，原内容已带回表单`); p.onWritingChange?.(false); p.onWithdrawnToEdit(r.order); } catch (err) { p.notify(err instanceof Error ? err.message : '撤回失败'); loadList(applied, p.view.page, p.view.pageSize); } finally { withdrawingRef.current = false; p.onWritingChange?.(false); } };

  return (
    <section className="tc-workbench tc-list">
      {!isSales && config?.printerStatus === 'ERROR' && <div role="alert" style={{ background: '#ffece8', border: '1px solid #f53f3f', color: '#cb2634', borderRadius: 6, padding: '8px 12px', marginBottom: 10, fontSize: 13 }}><strong>打印异常告警：</strong>仓库打印机（{config.printerName || 'HP LaserJet P1106'}）{config.printerErrorMessage || '缺纸或脱机'}，已暂停自动拉单。</div>}
      <div className="tc-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h1>补货表列表</h1>
          {!isSales && config && <span style={{ fontSize: 12, padding: '2px 10px', borderRadius: 999, background: config.printerStatus === 'ONLINE' ? '#e8ffea' : config.printerStatus === 'ERROR' ? '#ffece8' : '#f2f3f5', color: config.printerStatus === 'ONLINE' ? '#00b42a' : config.printerStatus === 'ERROR' ? '#f53f3f' : '#86909c' }}>{config.printerStatus === 'ONLINE' ? `自动打印在线（${config.printWindowStart}–${config.printWindowEnd} · ${config.bufferMinutes}分钟缓冲）` : config.printerStatus === 'ERROR' ? '自动打印已暂停（缺纸/脱机）' : `自动打印未连机（${config.printWindowStart}–${config.printWindowEnd} · ${config.bufferMinutes}分钟缓冲）`}</span>}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>{!isSales && <button type="button" className="btn" onClick={() => setSettingsOpen(true)}>设置</button>}<button type="button" className="btn primary" onClick={p.create}>新增补货单</button></div>
      </div>

      <form id="replenishment-list-filter" className="tc-filters" onSubmit={e => e.preventDefault()} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }}>
        <label className="tc-date-field"><span>开始日期</span><span className="tc-arco-date-host"><SourceDate label="开始日期" value={draft.startDate ?? ''} change={v => setDraft(o => ({ ...o, startDate: v || null }))} /></span></label>
        <label className="tc-date-field"><span>结束日期</span><span className="tc-arco-date-host"><SourceDate label="结束日期" value={draft.endDate ?? ''} change={v => setDraft(o => ({ ...o, endDate: v || null }))} /></span></label>
        <label className="tc-field"><span>状态</span><select value={draft.status ?? 'ALL'} onChange={e => setDraft(o => ({ ...o, status: e.target.value as 'ALL' | 'PENDING' | 'COMPLETED' }))}><option value="ALL">全部状态</option><option value="PENDING">待处理</option><option value="COMPLETED">已完成</option></select></label>
        {!isSales && <label className="tc-field"><span>申请营业厅</span><select value={draft.hallId ?? ''} onChange={e => setDraft(o => ({ ...o, hallId: e.target.value || null }))}><option value="">全部营业厅</option>{stores.map(s => <option key={s.hallId} value={s.hallId}>{s.hallName}</option>)}</select></label>}
        <label className="tc-field" style={{ minWidth: 200 }}><span>搜索</span><input type="text" value={draft.keyword ?? ''} onChange={e => setDraft(o => ({ ...o, keyword: e.target.value }))} placeholder="单号 / 货号 / 物流单号 / 备注" /></label>
        <div className="tc-filter-actions"><button type="button" className="btn primary" disabled={busy} onClick={() => loadList(draft, 1, p.view.pageSize)}>查询</button><button type="button" className="btn" disabled={busy} onClick={handleReset}>重置</button></div>
      </form>
      <p className="tc-filter-tip">修改条件后点击“查询”；“重置”恢复全部结果。</p>

      {!isSales && selectedIds.size > 0 && lockHallId && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, background: '#e8f3ff', border: '1px solid #94bfff', borderRadius: 6, padding: '8px 12px', marginBottom: 10, fontSize: 13 }}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>已选 <strong>{selectedIds.size}</strong> 张【{lockStoreName}】待处理单（已自动锁定同店防跨店误勾）</span>
            {selectedIds.size < Math.min(50, sameStorePending.length) && <button type="button" className="link-btn" onClick={() => setSelectedIds(new Set(sameStorePending.slice(0, 50).map(o => o.id)))}>全选{lockStoreName}待处理（{Math.min(50, sameStorePending.length)}单{sameStorePending.length > 50 ? '，上限50' : ''}）</button>}
          </div>
          <div style={{ display: 'flex', gap: 8 }}><button type="button" className="btn" onClick={() => setSelectedIds(new Set())}>取消选择</button><button type="button" className="btn primary" onClick={() => setShipTargets(items.filter(o => selectedIds.has(o.id)))}>批量填单号完成（合箱发货）</button></div>
        </div>
      )}
      {error && <div className="iw-state" role="alert">{error}</div>}

      <div className="tc-table-wrap">
        <table className="data-table">
          <thead><tr>{!isSales && <th style={{ width: 38, textAlign: 'center' }}>选</th>}<th>日期</th><th>补货单号</th><th>状态</th>{!isSales && <th>申请营业厅</th>}<th>商品信息</th><th style={{ textAlign: 'right' }}>数量</th><th>填写人</th>{!isSales && <th>自动打印</th>}<th>物流单号</th><th style={{ textAlign: 'right' }}>操作</th></tr></thead>
          <tbody>
            {busy && !pageData ? <tr><td colSpan={isSales ? 8 : 11} style={{ textAlign: 'center', padding: 24, color: '#86909c' }}>正在读取补货表…</td></tr> : !items.length ? <tr><td colSpan={isSales ? 8 : 11} style={{ textAlign: 'center', padding: 24, color: '#86909c' }}>暂无符合条件的补货单</td></tr> : items.map(row => {
              const isDone = row.status === 'COMPLETED', dis = !isDone && lockHallId !== null && lockHallId !== row.hallId;
              return (
                <tr key={row.id}>
                  {!isSales && <td style={{ textAlign: 'center' }}>{!isDone && <input type="checkbox" checked={selectedIds.has(row.id)} disabled={dis || (!selectedIds.has(row.id) && selectedIds.size >= 50)} onChange={e => { const n = new Set(selectedIds); if (e.target.checked && n.size < 50) n.add(row.id); else n.delete(row.id); setSelectedIds(n); }} />}</td>}
                  <td style={{ whiteSpace: 'nowrap' }}>{row.businessDate}</td>
                  <td style={{ whiteSpace: 'nowrap' }}><button type="button" className="link-btn" onClick={() => p.openDetail(row.id)}>{row.number}</button></td>
                  <td style={{ whiteSpace: 'nowrap' }}><span className={`status-pill ${isDone ? 'approved' : 'draft'}`}>{isDone ? '已完成' : '待处理'}</span></td>
                  {!isSales && <td style={{ whiteSpace: 'nowrap' }}>{row.storeName}</td>}
                  <td><span className="tc-product-tags">{row.categories.length ? row.categories.map(c => <span className="tc-product-tag" key={c.categoryName}>{c.categoryName} {c.quantity}</span>) : <span style={{ color: '#86909c' }}>仅备注</span>}</span>{row.note && <div style={{ color: '#86909c', fontSize: 12, marginTop: 2 }}>备注：{row.note}</div>}</td>
                  <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{row.totalQuantity}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{row.authorName}</td>
                  {!isSales && <td style={{ whiteSpace: 'nowrap' }}>{row.printStatus === 'PRINTED' ? <span style={{ color: '#86909c', fontSize: 12 }}>已打({formatBeijingTime(row.printedAt).slice(11)})</span> : row.canWithdraw ? <span style={{ background: '#e8f3ff', color: '#165dff', padding: '2px 6px', borderRadius: 4, fontSize: 12 }}>缓冲中</span> : <span style={{ color: '#ff7d00', fontSize: 12 }}>待自动打印</span>}</td>}
                  <td style={{ whiteSpace: 'nowrap' }}>{row.trackings.length ? <><button type="button" className="link-btn" style={{ fontFamily: 'monospace' }} onClick={() => setLogisticsOrder(row)}>{row.trackings[0]!.no}</button>{row.trackings.length > 1 && <span className="tc-product-tag" style={{ marginLeft: 4 }}>共{row.trackings.length}箱</span>}</> : <span style={{ color: '#86909c' }}>{isDone ? '无单号完成' : '—'}</span>}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}><span style={{ display: 'inline-flex', gap: 10 }}><button type="button" className="link-btn" onClick={() => p.openDetail(row.id)}>查看</button>{isSales ? (row.canWithdraw && <button type="button" className="link-btn" onClick={() => void handleWithdraw(row.id)}>撤回</button>) : <><button type="button" className="link-btn" onClick={() => setShipTargets([row])}>{isDone ? '改单号' : '填单号'}</button><button type="button" className="link-btn" onClick={() => void handleOpenPrint(row.id)}>打印</button></>}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {pageData && <Pagination documentNavigation documentNavigationLabel="补货表列表分页" unit="张" pageSizes={[20, 50, 100, 200]} page={pageData.page} size={pageData.pageSize} total={BigInt(pageData.totalCount)} summary={<span>合计：数量 <strong>{pageData.totalQuantity}</strong> 件</span>} change={n => loadList(applied, n, p.view.pageSize)} sizeChange={s => loadList(applied, 1, s as 20 | 50 | 100 | 200)} />}
      <ReplenishmentPrintModal order={printOrder} client={p.client} onClose={() => setPrintOrder(null)} onPrinted={async ord => { const r = await p.client.markPrinted(ord.id, p.scope.signal); p.notify(`已标记 ${ord.number} 打印`); loadList(applied, p.view.page, p.view.pageSize); return r; }} />
      <ReplenishmentShipModal targets={shipTargets} onClose={() => setShipTargets([])} onConfirm={async (ids, tks, exp) => { await p.client.shipOrders(ids, tks, exp, p.scope.signal); p.notify(tks.length ? `已完成 ${ids.length} 张补货单` : `已无单号完成 ${ids.length} 张补货单`); loadList(applied, p.view.page, p.view.pageSize); }} />
      <ReplenishmentLogisticsModal order={logisticsOrder} client={p.client} onClose={() => setLogisticsOrder(null)} notify={p.notify} />
      <ReplenishmentSettingsModal visible={settingsOpen} config={config} onClose={() => setSettingsOpen(false)} notify={p.notify} onSave={async patch => { setConfig((await p.client.updateConfig(patch, p.scope.signal)).config); p.notify('补货表设置已保存'); }} />
    </section>
  );
}
