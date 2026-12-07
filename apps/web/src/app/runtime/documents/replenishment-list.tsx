import { useEffect, useRef, useState, type CSSProperties } from 'react';
import Alert from '@arco-design/web-react/es/Alert';
import Tag from '@arco-design/web-react/es/Tag';
import type { ReplenishmentConfigDto, ReplenishmentListFilter, ReplenishmentListPageDto, ReplenishmentOrderDetailDto, ReplenishmentOrderSummaryDto, ReplenishmentStoreOption } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { ReplenishmentHttpError, type ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { ExpandCaret } from '../common/ui/expand-caret.tsx';
import { Pagination } from '../common/ui/pagination.tsx';
import { ReplenishmentLogisticsModal, ReplenishmentPrintModal, ReplenishmentSettingsModal, ReplenishmentShipModal } from './replenishment-modals.tsx';
import { SourceDate, SourceSingle } from './source-controls.tsx';

const erpRetryPrefix = (accountId: string) => `naijue.replenish.erp.retry.${accountId}.`;
export function readErpRetryWithdraws(accountId: string): { id: string; number: string }[] {
  const out: { id: string; number: string }[] = [], prefix = erpRetryPrefix(accountId);
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const raw = JSON.parse(localStorage.getItem(k) ?? 'null');
      if (raw && typeof raw.id === 'string' && typeof raw.number === 'string') out.push({ id: raw.id, number: raw.number });
    }
  } catch {}
  return out;
}
export function addErpRetryWithdraw(accountId: string, item: { id: string; number: string }): { id: string; number: string }[] {
  try { localStorage.setItem(`${erpRetryPrefix(accountId)}${item.id}`, JSON.stringify(item)); } catch {}
  return readErpRetryWithdraws(accountId);
}
export function removeErpRetryWithdraw(accountId: string, id: string): { id: string; number: string }[] {
  try { localStorage.removeItem(`${erpRetryPrefix(accountId)}${id}`); } catch {}
  return readErpRetryWithdraws(accountId);
}
export interface ReplenishmentListViewState { accountId: string; draft: ReplenishmentListFilter; applied: ReplenishmentListFilter; page: number; pageSize: 20 | 50 | 100 | 200; more: boolean; retryWithdraws: { id: string; number: string }[] }
export function newReplenishmentListViewState(accountId: string): ReplenishmentListViewState {
  const empty: ReplenishmentListFilter = { startDate: null, endDate: null, status: 'ALL', hallId: null, keyword: '' };
  return { accountId, draft: { ...empty }, applied: { ...empty }, page: 1, pageSize: 20, more: false, retryWithdraws: readErpRetryWithdraws(accountId) };
}

const STATUS_OPTS = [{ value: 'PENDING', label: '待处理' }, { value: 'COMPLETED', label: '已完成' }];

export function ReplenishmentList(p: { scope: ReadScope; role: 'ADMIN' | 'WAREHOUSE' | 'SALESPERSON'; client: ReplenishmentHttpClient; view: ReplenishmentListViewState; onWritingChange?: (writing: boolean) => void; create: () => void; openDetail: (id: string) => void; onWithdrawnToEdit: (order: ReplenishmentOrderDetailDto) => void; notify: (msg: string) => void; denied: (error: HttpQueryError) => void }) {
  const isSales = p.role === 'SALESPERSON';
  const [draft, setDraft] = useState<ReplenishmentListFilter>(() => ({ ...p.view.draft })), [applied, setApplied] = useState<ReplenishmentListFilter>(() => ({ ...p.view.applied }));
  const [more, setMore] = useState(p.view.more), [busy, setBusy] = useState(false), [error, setError] = useState(''), [pageData, setPageData] = useState<ReplenishmentListPageDto | null>(null);
  const [stores, setStores] = useState<readonly ReplenishmentStoreOption[]>([]), [config, setConfig] = useState<ReplenishmentConfigDto | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set()), [shipTargets, setShipTargets] = useState<readonly ReplenishmentOrderSummaryDto[]>([]);
  const [printOrder, setPrintOrder] = useState<ReplenishmentOrderDetailDto | null>(null), [logisticsOrder, setLogisticsOrder] = useState<ReplenishmentOrderSummaryDto | null>(null), [settingsOpen, setSettingsOpen] = useState(false), [retryWithdraws, setRetryWithdraws] = useState<readonly { id: string; number: string }[]>(() => p.view.retryWithdraws);
  const reqCtrl = useRef<AbortController | null>(null), withdrawingRef = useRef(false);

  const loadList = (f: ReplenishmentListFilter, page: number, pageSize: 20 | 50 | 100 | 200) => {
    reqCtrl.current?.abort(); const ctrl = new AbortController(); reqCtrl.current = ctrl;
    const signal = AbortSignal.any([ctrl.signal, p.scope.signal]);
    setBusy(true); setError(''); p.view.applied = { ...f }; p.view.page = page; p.view.pageSize = pageSize; setApplied({ ...f });
    void p.client.listOrders({ ...f, page, pageSize }, signal).then(res => {
      if (signal.aborted) return; setPageData(res); setSelectedIds(new Set());
    }, err => {
      if (signal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setError(err instanceof Error ? err.message : '补货表列表读取失败');
    }).finally(() => { if (!signal.aborted) setBusy(false); });
  };

  useEffect(() => {
    const s = p.scope.signal;
    void p.client.listStores(s).then(r => { if (!s.aborted) setStores(r.stores); }, () => {});
    if (!isSales) void p.client.getConfig(s).then(r => { if (!s.aborted) setConfig(r.config); }, () => {});
    loadList(p.view.applied, p.view.page, p.view.pageSize);
    return () => reqCtrl.current?.abort();
  }, [p.scope]);

  useEffect(() => { p.view.draft = draft; p.view.more = more; }, [draft, more]);

  const items = pageData?.items ?? [];
  const lockHallId = (() => { for (const id of selectedIds) { const h = items.find(o => o.id === id && o.status === 'PENDING'); if (h) return h.hallId; } return null; })();
  const sameStorePending = lockHallId ? items.filter(o => o.hallId === lockHallId && o.status === 'PENDING') : [];
  const changed = JSON.stringify(draft) !== JSON.stringify(applied);
  const moreCount = (draft.keyword ?? '').trim() ? 1 : 0;
  const storeOpts = stores.map(s => ({ value: s.hallId, label: s.hallName }));
  const filterGridStyle = {
    '--tc-list-filter-columns': isSales
      ? 'minmax(130px, .8fr) minmax(130px, .8fr) 155px max-content'
      : 'minmax(130px, .75fr) minmax(130px, .75fr) 155px minmax(180px, 1.15fr) max-content',
    '--tc-list-filter-min-width': '0px',
  } as CSSProperties;
  const chkCellStyle: CSSProperties = { width: 44, padding: '0 8px', textAlign: 'center', overflow: 'visible', textOverflow: 'clip' };

  const handleReset = () => { const e: ReplenishmentListFilter = { startDate: null, endDate: null, status: 'ALL', hallId: null, keyword: '' }; setDraft(e); loadList(e, 1, p.view.pageSize); };
  const handleOpenPrint = async (id: string) => { try { setPrintOrder((await p.client.getDetail(id, p.scope.signal)).order); } catch (err) { p.notify(err instanceof Error ? err.message : '读取打印数据失败'); } };
  const handleWithdraw = async (id: string, number: string) => { if (withdrawingRef.current) return; withdrawingRef.current = true; p.onWritingChange?.(true); p.view.retryWithdraws = addErpRetryWithdraw(p.view.accountId, { id, number }); setRetryWithdraws([...p.view.retryWithdraws]); try { const r = await p.client.withdrawOrder(id); p.view.retryWithdraws = removeErpRetryWithdraw(p.view.accountId, id); setRetryWithdraws([...p.view.retryWithdraws]); p.notify(`已撤回 ${r.order.number}，原内容已带回表单`); p.onWritingChange?.(false); p.onWithdrawnToEdit(r.order); } catch (err) { if (err instanceof HttpQueryError && err.kind === 'unauthenticated') { p.denied(err); return; } if ((err instanceof ReplenishmentHttpError && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 408 && err.status !== 429) || (err instanceof HttpQueryError && err.kind === 'forbidden')) { p.view.retryWithdraws = removeErpRetryWithdraw(p.view.accountId, id); setRetryWithdraws([...p.view.retryWithdraws]); loadList(applied, p.view.page, p.view.pageSize); } p.notify(err instanceof Error ? err.message : '撤回失败，可点击重试恢复原单'); } finally { withdrawingRef.current = false; p.onWritingChange?.(false); } };

  return (
    <section className="tc-workbench tc-list" data-document-list="replenishment">
      {!isSales && config?.printerStatus === 'ERROR' && (
        <Alert type="error" style={{ marginBottom: 10 }} content={`打印异常告警：仓库打印机（${config.printerName || 'HP LaserJet P1106'}）${config.printerErrorMessage || '缺纸或脱机'}，已暂停自动拉单。`} />
      )}
      {retryWithdraws.map(rw => (
        <Alert key={rw.id} type="warning" style={{ marginBottom: 10 }} content={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}><span>撤回 {rw.number} 未收到确认，可重试以恢复原单内容</span><button type="button" className="btn" onClick={() => void handleWithdraw(rw.id, rw.number)}>重试恢复</button></span>} />
      ))}
      <div className="tc-head">
        <h1>补货表列表</h1>
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
          {!isSales && selectedIds.size > 0 && <button type="button" className="btn primary" onClick={() => setShipTargets(items.filter(o => selectedIds.has(o.id)))}>批量填单号 ({selectedIds.size})</button>}
          {!isSales && <button type="button" className="btn" onClick={() => setSettingsOpen(true)}>设置</button>}
          <button type="button" className="btn primary" onClick={p.create}>新增补货单</button>
        </div>
      </div>

      <form id="tc-list-filter" className="tc-filters tc-filters-two-row" style={filterGridStyle} onSubmit={e => e.preventDefault()}>
        <div className="tc-filter-row tc-filter-primary">
          <label className="tc-date-field"><span>开始日期</span><span className="tc-arco-date-host"><SourceDate label="开始日期" value={draft.startDate ?? ''} change={v => setDraft(d => ({ ...d, startDate: v || null }))} /></span></label>
          <label className="tc-date-field"><span>结束日期</span><span className="tc-arco-date-host"><SourceDate label="结束日期" value={draft.endDate ?? ''} change={v => setDraft(d => ({ ...d, endDate: v || null }))} /></span></label>
          <label className="tc-status-field"><span>状态</span><SourceSingle label="状态" placeholder="全部状态" value={draft.status === 'ALL' || !draft.status ? '' : draft.status} items={STATUS_OPTS} clearable change={v => setDraft(d => ({ ...d, status: (v || 'ALL') as 'ALL' | 'PENDING' | 'COMPLETED' }))} /></label>
          {!isSales && <label><span>申请营业厅</span><SourceSingle label="申请营业厅" placeholder="全部营业厅" value={draft.hallId ?? ''} items={storeOpts} clearable change={v => setDraft(d => ({ ...d, hallId: v || null }))} /></label>}
          <div className="tc-filter-actions">
            <button type="button" className="btn tc-filter-toggle" aria-expanded={more} aria-controls="tc-extra-filters" onClick={() => setMore(v => !v)}>
              <span className="iw-filter-icon" aria-hidden>☷</span><span>{more ? '收起筛选' : '高级筛选'}</span>{moreCount > 0 && <span className="iw-filter-count">{moreCount}</span>}<ExpandCaret direction={more ? 'up' : 'down'} />
            </button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => loadList(draft, 1, p.view.pageSize)}>查询</button>
            <button type="button" className="btn" onClick={handleReset}>重置</button>
          </div>
        </div>
        {more && (
          <div className="tc-filter-row tc-filter-secondary" id="tc-extra-filters">
            <label className="tc-number-field">
              <span>单号 / 货号 / 物流单号 / 备注</span>
              <input name="q" aria-label="单号 / 货号 / 物流单号 / 备注" autoComplete="off" placeholder="输入单号、货号、物流单号或备注" value={draft.keyword ?? ''} onChange={e => setDraft(d => ({ ...d, keyword: e.target.value }))} />
            </label>
          </div>
        )}
      </form>

      <p className="ui-query-note" role="status" data-pending={changed ? 'true' : undefined} style={{ color: changed ? 'var(--ca-warning)' : 'var(--ca-ink-2)' }}>
        {busy ? '正在读取补货单…' : changed ? '条件已修改，点击“查询”更新结果。' : '修改条件后点击“查询”；“重置”恢复全部结果。'}
      </p>

      <div className="tc-list-scroll" aria-busy={busy}>
        {error && <p className="tc-empty" role="alert" style={{ textAlign: 'center', padding: '32px 12px' }}>{error} <button type="button" className="btn" onClick={() => loadList(applied, p.view.page, p.view.pageSize)}>重试</button></p>}
        {pageData ? (
          <>
            <table style={{ minWidth: isSales ? 980 : 1204 }}>
              <colgroup>
                {!isSales && <col style={{ width: 40 }} />}
                <col style={{ width: 90 }} />
                <col style={{ width: 138 }} />
                <col style={{ width: 134 }} />
                {!isSales && <col style={{ width: 150 }} />}
                <col style={{ width: isSales ? 320 : 230 }} />
                <col style={{ width: 52 }} />
                <col style={{ width: 64 }} />
                <col style={{ width: 162 }} />
                <col style={{ width: isSales ? 110 : 144 }} />
              </colgroup>
              <thead>
                <tr>
                  {!isSales && <th style={chkCellStyle}><input type="checkbox" aria-label="全选同店待处理补货单" disabled={!lockHallId} checked={sameStorePending.length > 0 && sameStorePending.slice(0, 50).every(o => selectedIds.has(o.id))} onChange={e => setSelectedIds(e.target.checked ? new Set(sameStorePending.slice(0, 50).map(o => o.id)) : new Set())} /></th>}
                  <th>日期</th><th>补货单号</th><th>状态</th>{!isSales && <th>申请营业厅</th>}<th>商品信息</th><th className="tc-num">数量</th><th>填写人</th><th>物流单号</th><th className="ui-action-cell">操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map(o => {
                  const isDone = o.status === 'COMPLETED', chk = selectedIds.has(o.id), dis = isDone || (lockHallId !== null && o.hallId !== lockHallId);
                  return (
                    <tr key={o.id}>
                      {!isSales && <td style={chkCellStyle}><input type="checkbox" aria-label={`选择 ${o.number}`} checked={chk} disabled={dis} onChange={e => { if (dis) return; const c = e.target.checked; setSelectedIds(prev => { const n = new Set(prev); if (c) { if (n.size >= 50) { p.notify('单次批量合箱最多选择 50 张补货单'); return prev; } n.add(o.id); } else n.delete(o.id); return n; }); }} /></td>}
                      <td>{o.businessDate}</td>
                      <td><button type="button" className="btn tc-link" onClick={() => p.openDetail(o.id)}>{o.number}</button></td>
                      <td>
                        <span data-document-status={isDone ? 'effective' : 'pending'} className={'tc-state-tag ' + (isDone ? 'tc-state-audited' : 'tc-state-draft')}>{isDone ? '已完成' : '待处理'}</span>
                        {!isDone && o.canWithdraw && <Tag size="small" color="arcoblue" style={{ marginLeft: 4 }}>缓冲中</Tag>}
                        {!isDone && !o.canWithdraw && o.printStatus === 'PRINTED' && <span style={{ marginLeft: 6, fontSize: 12, color: '#86909c' }}>已打</span>}
                      </td>
                      {!isSales && <td title={o.storeName}>{o.storeName}</td>}
                      <td title={o.note ? `备注：${o.note}` : undefined}>
                        <span className="tc-product-tags" style={{ maxWidth: '100%', overflow: 'hidden' }}>
                          {o.categories.length ? o.categories.slice(0, 2).map(c => <span key={c.categoryName} className="tc-product-tag" style={{ maxWidth: 160, flexShrink: 0 }}>{c.categoryName} {c.quantity}</span>) : <span className="tc-product-tag">仅备注</span>}
                          {o.categories.length > 2 && <span className="tc-product-tag" style={{ flexShrink: 0 }}>+{o.categories.length - 2}</span>}
                          {o.note && <span style={{ color: '#86909c', fontSize: 12, marginLeft: 4, flexShrink: 0 }}>· 含备注</span>}
                        </span>
                      </td>
                      <td className="tc-num">{o.totalQuantity}</td>
                      <td title={o.authorName}>{o.authorName}</td>
                      <td style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{o.trackings.length ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%' }}><button type="button" className="btn tc-link" style={{ fontFamily: 'monospace', fontSize: 12, padding: 0, justifyContent: 'flex-start', textAlign: 'left', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} onClick={() => setLogisticsOrder(o)}>{o.trackings[0]!.no}</button>{o.trackings.length > 1 && <Tag size="small" style={{ flexShrink: 0 }}>{o.trackings.length}箱</Tag>}</span> : '—'}</td>
                      <td className="ui-action-cell">
                        <span style={{ display: 'inline-flex', gap: 6 }}>
                          <button type="button" className="btn tc-link" onClick={() => p.openDetail(o.id)}>查看</button>
                          {isSales ? (o.canWithdraw && <button type="button" className="btn tc-link" style={{ color: 'var(--ca-danger, #b42318)' }} onClick={() => void handleWithdraw(o.id, o.number)}>撤回</button>) : (
                            <><button type="button" className="btn tc-link" onClick={() => setShipTargets([o])}>{isDone ? '改单号' : '填单号'}</button><button type="button" className="btn tc-link" onClick={() => void handleOpenPrint(o.id)}>打印</button></>
                          )}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!items.length && <div className="tc-empty" style={{ textAlign: 'center', padding: '120px 12px' }}>没有符合条件的补货单</div>}
          </>
        ) : !busy && !error && <div className="tc-empty" style={{ textAlign: 'center', padding: '40px 12px' }}>列表资料尚未读取</div>}
      </div>

      <div className="tc-foot tc-list-pagination">
        {pageData ? (
          <Pagination documentNavigation documentNavigationLabel="补货表列表分页" unit="张" pageSizes={[20, 50, 100, 200]} selectLabel="每页补货单数量" className="tc-document-pagination" page={pageData.page} size={pageData.pageSize} total={BigInt(pageData.totalCount)} busy={busy} summary={<span>合计：数量 <strong>{pageData.totalQuantity}</strong> 件</span>} change={n => loadList(applied, n, p.view.pageSize)} sizeChange={s => loadList(applied, 1, s as 20 | 50 | 100 | 200)} />
        ) : <span>分页资料尚未读取</span>}
      </div>

      <ReplenishmentPrintModal order={printOrder} client={p.client} onClose={() => setPrintOrder(null)} onPrinted={async (ord, claimedAt) => { const r = await p.client.markPrinted(ord.id, undefined, 'confirm', claimedAt); p.notify(`已标记 ${ord.number} 打印`); loadList(applied, p.view.page, p.view.pageSize); return r; }} />
      <ReplenishmentShipModal targets={shipTargets} onClose={() => setShipTargets([])} onConfirm={async (ids, tks, exp, expNos, expUpd) => { await p.client.shipOrders(ids, tks, exp, p.scope.signal, expNos, expUpd); p.notify(tks.length ? `已完成 ${ids.length} 张补货单` : `已无单号完成 ${ids.length} 张补货单`); loadList(applied, p.view.page, p.view.pageSize); }} />
      <ReplenishmentLogisticsModal order={logisticsOrder} client={p.client} onClose={() => setLogisticsOrder(null)} notify={p.notify} />
      <ReplenishmentSettingsModal visible={settingsOpen} config={config} onClose={() => setSettingsOpen(false)} notify={p.notify} onSave={async patch => { setConfig((await p.client.updateConfig(patch, p.scope.signal)).config); p.notify('补货表设置已保存'); }} />
    </section>
  );
}
