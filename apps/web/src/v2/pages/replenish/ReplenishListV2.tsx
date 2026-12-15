import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReplenishmentConfigDto, ReplenishmentListFilter, ReplenishmentListPageDto, ReplenishmentOrderDetailDto, ReplenishmentOrderSummaryDto, ReplenishmentStoreOption } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { ReplenishmentHttpError, type ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { formatBeijingTime } from '../../../replenishment/print-a4.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiAlertBar, UiBatchBar, UiButton, UiCategorySummary, UiCellLink, UiCheckbox, UiDataTable, UiDateRange, UiEmpty, UiFilterBar, UiFilterInput, UiFilterRegion, UiListPage, UiPageHeader, UiPagination, UiSelect, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { addErpRetryWithdraw, buildOrderedStoreChoices, emptyReplenishFilter, loadReplenishListViewMemory, readErpRetryWithdraws, removeErpRetryWithdraw, saveReplenishListViewMemory, type ReplenishRoleCapabilities, type RetryWithdrawItem } from './model.ts';
import { ReplenishLogisticsModalV2, ReplenishPrintModalV2, ReplenishSettingsModalV2, ReplenishShipModalV2, ReplenishWithdrawConfirmModalV2 } from './ReplenishModalsV2.tsx';

const BATCH_LIMIT = 50;

export function ReplenishListV2(p: {
  scope: ReadScope; accountId: string; hallId: string | null; caps: ReplenishRoleCapabilities; client: ReplenishmentHttpClient;
  refreshEpoch: number; retrySyncEpoch?: number; createdNotice?: { readonly order: ReplenishmentOrderDetailDto; readonly nonce: number } | null;
  onCreate: () => void; onOpenDetail: (id: string) => void; onWithdrawnToEdit: (order: ReplenishmentOrderDetailDto) => void;
  onWritingChange?: (writing: boolean) => void; denied: (error: HttpQueryError) => void;
}) {
  const isSales = p.caps.isSalesperson;
  const initMem = useRef(loadReplenishListViewMemory(p.accountId)).current;
  const [draft, setDraft] = useState<ReplenishmentListFilter>(() => initMem.draft);
  const [applied, setApplied] = useState<ReplenishmentListFilter>(() => initMem.applied);
  const [page, setPage] = useState(initMem.page);
  const [pageSize, setPageSize] = useState<20 | 50 | 100 | 200>(initMem.pageSize);
  const [more, setMore] = useState(initMem.more);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [pageData, setPageData] = useState<ReplenishmentListPageDto | null>(null), [pendingTotal, setPendingTotal] = useState<number | undefined>(undefined);
  const [stores, setStores] = useState<readonly ReplenishmentStoreOption[]>([]), [config, setConfig] = useState<ReplenishmentConfigDto | null>(null);
  const [batchMode, setBatchMode] = useState<'normal' | 'ship'>('normal'), [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set()), [batchNotice, setBatchNotice] = useState('');
  const [banner, setBanner] = useState<{ tone: 'success' | 'danger' | 'info'; text: string; viewOrderId?: string } | null>(null);
  const [shipTargets, setShipTargets] = useState<readonly ReplenishmentOrderSummaryDto[]>([]), [printOrder, setPrintOrder] = useState<ReplenishmentOrderDetailDto | null>(null), [logisticsOrder, setLogisticsOrder] = useState<ReplenishmentOrderSummaryDto | null>(null), [settingsOpen, setSettingsOpen] = useState(false);
  const [withdrawTarget, setWithdrawTarget] = useState<{ id: string; number: string; storeName?: string } | null>(null), [withdrawing, setWithdrawing] = useState(false);
  const [retryWithdraws, setRetryWithdraws] = useState<RetryWithdrawItem[]>(() => readErpRetryWithdraws(p.accountId));

  const reqCtrl = useRef<AbortController | null>(null), scrollRef = useRef<HTMLDivElement>(null), bannerTimer = useRef<number | null>(null);
  const appliedRef = useRef(applied), pageRef = useRef(page), pageSizeRef = useRef(pageSize);
  appliedRef.current = applied; pageRef.current = page; pageSizeRef.current = pageSize;

  useEffect(() => {
    saveReplenishListViewMemory(p.accountId, { draft, applied, page, pageSize, more });
  }, [p.accountId, draft, applied, page, pageSize, more]);

  const showBanner = useCallback((text: string, tone: 'success' | 'danger' | 'info' = 'success', viewOrderId?: string) => {
    if (bannerTimer.current !== null) window.clearTimeout(bannerTimer.current);
    setBanner({ tone, text, ...(viewOrderId ? { viewOrderId } : {}) });
    if (tone !== 'danger') bannerTimer.current = window.setTimeout(() => { bannerTimer.current = null; setBanner(null); }, 4500);
  }, []);
  useEffect(() => () => { if (bannerTimer.current !== null) window.clearTimeout(bannerTimer.current); }, []);

  const prevCreatedNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!p.createdNotice || p.createdNotice.nonce === prevCreatedNonce.current) return;
    prevCreatedNonce.current = p.createdNotice.nonce;
    const ord = p.createdNotice.order;
    const bufMins = Math.max(0, Math.round((Date.parse(ord.printReadyAt) - Date.parse(ord.createdAt)) / 60000));
    const msg = ord.status === 'WITHDRAWN'
      ? `原补货单 ${ord.number} 已创建并已撤回`
      : ord.canWithdraw && bufMins > 0
        ? `已提交补货单 ${ord.number}（${bufMins} 分钟缓冲期内可撤回修改）`
        : `已提交补货单 ${ord.number}`;
    showBanner(msg, 'success', ord.status === 'WITHDRAWN' ? undefined : ord.id);
  }, [p.createdNotice, showBanner]);

  const fetchPendingTotal = useCallback(() => {
    if (!p.scope.active) return;
    void p.client.listOrders({ status: 'PENDING', page: 1, pageSize: 20 }, p.scope.signal).then(res => { if (!p.scope.signal.aborted) setPendingTotal(res.totalCount); }, () => {});
  }, [p.client, p.scope]);

  const loadList = useCallback((f: ReplenishmentListFilter, nextPage: number, nextSize: 20 | 50 | 100 | 200) => {
    reqCtrl.current?.abort(); const ctrl = new AbortController(); reqCtrl.current = ctrl; const signal = AbortSignal.any([ctrl.signal, p.scope.signal]);
    setBusy(true); setError(''); setApplied({ ...f }); setPage(nextPage); setPageSize(nextSize);
    void p.client.listOrders({ ...f, page: nextPage, pageSize: nextSize }, signal).then(res => {
      if (signal.aborted) return;
      setPageData(res); setSelectedIds(new Set()); setBatchNotice(''); fetchPendingTotal();
    }, err => {
      if (signal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setError(err instanceof Error ? err.message : '补货表列表读取失败');
    }).finally(() => { if (!signal.aborted) setBusy(false); });
  }, [p.client, p.scope, p.denied, fetchPendingTotal]);

  useEffect(() => {
    const s = p.scope.signal;
    void p.client.listStores(s).then(r => { if (!s.aborted) setStores(r.stores); }, () => {});
    if (!isSales) void p.client.getConfig(s).then(r => { if (!s.aborted) setConfig(r.config); }, () => {});
    loadList(appliedRef.current, pageRef.current, pageSizeRef.current);
    return () => reqCtrl.current?.abort();
  }, [p.scope, isSales, p.client]);

  const prevRefreshEpoch = useRef(p.refreshEpoch);
  useEffect(() => {
    if (p.refreshEpoch !== prevRefreshEpoch.current) {
      prevRefreshEpoch.current = p.refreshEpoch;
      setRetryWithdraws(readErpRetryWithdraws(p.accountId));
      loadList(appliedRef.current, pageRef.current, pageSizeRef.current);
    }
  }, [p.refreshEpoch, p.accountId, loadList]);
  useEffect(() => { setRetryWithdraws(readErpRetryWithdraws(p.accountId)); }, [p.retrySyncEpoch, p.accountId]);

  const items = pageData?.items ?? [], changed = JSON.stringify(draft) !== JSON.stringify(applied);
  const storeChoices = useMemo(() => buildOrderedStoreChoices(stores, p.hallId), [stores, p.hallId]);
  const statusChoices = useMemo(() => [{ value: 'PENDING', label: '待处理', ...(pendingTotal !== undefined ? { meta: `全库 ${pendingTotal} 张` } : {}) }, { value: 'COMPLETED', label: '已完成' }], [pendingTotal]);
  const lockedStore = useMemo(() => { for (const id of selectedIds) { const h = items.find(o => o.id === id && o.status === 'PENDING'); if (h) return { hallId: h.hallId, storeName: h.storeName }; } return null; }, [selectedIds, items]);
  const pendingItems = useMemo(() => items.filter(o => o.status === 'PENDING'), [items]);
  const sameStorePending = useMemo(() => (lockedStore ? pendingItems.filter(o => o.hallId === lockedStore.hallId) : []), [lockedStore, pendingItems]);
  const selectedOrders = useMemo(() => items.filter(o => selectedIds.has(o.id) && o.status === 'PENDING'), [items, selectedIds]);
  const selectedTotalQty = useMemo(() => selectedOrders.reduce((s, o) => s + o.totalQuantity, 0), [selectedOrders]);

  const toggleRow = (row: ReplenishmentOrderSummaryDto) => {
    if (row.status !== 'PENDING' || (lockedStore && row.hallId !== lockedStore.hallId)) return;
    setBatchNotice('');
    setSelectedIds(prev => {
      const n = new Set(prev);
      if (n.has(row.id)) n.delete(row.id);
      else if (n.size >= BATCH_LIMIT) setBatchNotice(`单次批量合箱最多选择 ${BATCH_LIMIT} 张补货单。`);
      else n.add(row.id);
      return n;
    });
  };
  const selectAllSameStore = () => {
    if (!lockedStore) return;
    setSelectedIds(new Set(sameStorePending.slice(0, BATCH_LIMIT).map(o => o.id)));
    if (sameStorePending.length > BATCH_LIMIT) setBatchNotice(`该门店待处理超过 ${BATCH_LIMIT} 张，已选前 ${BATCH_LIMIT} 张。`);
  };
  const handleOpenPrint = async (id: string) => {
    try { const r = await p.client.getDetail(id, p.scope.signal); if (!p.scope.signal.aborted) setPrintOrder(r.order); }
    catch (err) { if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err); else showBanner(err instanceof Error ? err.message : '读取打印数据失败', 'danger'); }
  };
  const executeWithdraw = async (id: string, number: string) => {
    if (withdrawing) return;
    setWithdrawing(true); p.onWritingChange?.(true); setRetryWithdraws(addErpRetryWithdraw(p.accountId, { id, number }));
    try {
      const r = await p.client.withdrawOrder(id);
      setRetryWithdraws(removeErpRetryWithdraw(p.accountId, id)); setWithdrawTarget(null); p.onWritingChange?.(false); p.onWithdrawnToEdit(r.order);
    } catch (err) {
      if (err instanceof HttpQueryError && err.kind === 'unauthenticated') { p.denied(err); return; }
      if ((err instanceof ReplenishmentHttpError && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 408 && err.status !== 429) || (err instanceof HttpQueryError && err.kind === 'forbidden')) {
        setRetryWithdraws(removeErpRetryWithdraw(p.accountId, id)); loadList(appliedRef.current, pageRef.current, pageSizeRef.current);
      }
      setWithdrawTarget(null); showBanner(err instanceof Error ? err.message : '撤回失败，可点击上方横幅重试恢复原单', 'danger');
    } finally { setWithdrawing(false); p.onWritingChange?.(false); }
  };
  const handleReset = () => { const e = emptyReplenishFilter(); setDraft(e); loadList(e, 1, pageSize); };

  const showCheckCol = !isSales && batchMode === 'ship';
  const allSameChecked = Boolean(lockedStore && sameStorePending.length > 0 && sameStorePending.slice(0, BATCH_LIMIT).every(o => selectedIds.has(o.id)));
  const hasActiveFilter = Boolean(applied.startDate || applied.endDate || (applied.status && applied.status !== 'ALL') || applied.hallId || (applied.keyword ?? '').trim());
  const exitBatchMode = () => { setBatchMode('normal'); setSelectedIds(new Set()); setBatchNotice(''); };

  const columns: UiDataColumn<ReplenishmentOrderSummaryDto>[] = [
    ...(showCheckCol ? [{
      key: 'select', headerClassName: 'nj-check-col', className: 'nj-check-col',
      header: <UiCheckbox aria-label="全选同门店待处理补货单" disabled={!lockedStore} checked={allSameChecked} indeterminate={Boolean(lockedStore && selectedIds.size > 0 && !allSameChecked)} onChange={(c: boolean) => (c ? selectAllSameStore() : setSelectedIds(new Set()))} />,
      render: (row: ReplenishmentOrderSummaryDto) => {
        const isDone = row.status === 'COMPLETED', cross = Boolean(lockedStore && row.hallId !== lockedStore.hallId);
        return <span title={isDone ? '已完成补货单无需合箱填单号' : cross ? `当前已锁定「${lockedStore!.storeName}」，批量合箱仅限同一家门店` : '勾选同门店待处理补货单合箱填单号'} onClick={e => e.stopPropagation()}><UiCheckbox aria-label={`选择 ${row.number}`} checked={selectedIds.has(row.id)} disabled={isDone || cross} onChange={() => toggleRow(row)} /></span>;
      },
    }] : []),
    { key: 'date', header: '日期', className: 'nj-tabular', render: row => row.businessDate },
    { key: 'number', header: '补货单号', render: row => <UiCellLink variant="number" onClick={e => { e.stopPropagation(); p.onOpenDetail(row.id); }}>{row.number}</UiCellLink> },
    {
      key: 'status', header: '状态',
      render: row => {
        const d = row.status === 'COMPLETED';
        return (
          <span className="rp-status-cell">
            <UiStatusTag tone={d ? 'success' : 'warning'} label={d ? '已完成' : '待处理'} />
            {!d && row.canWithdraw ? <span title={`缓冲截止：${formatBeijingTime(row.printReadyAt)}`}><UiStatusTag tone="info" label="缓冲中" /></span> : null}
            {!isSales && !d && !row.canWithdraw ? <span className="rp-print-subtext">{row.printStatus === 'PRINTED' ? '已打单' : '待打单'}</span> : null}
          </span>
        );
      },
    },
    ...(!isSales ? [{ key: 'store', header: '申请营业厅', className: 'rp-ellipsis', cellTitle: (row: ReplenishmentOrderSummaryDto) => row.storeName, render: (row: ReplenishmentOrderSummaryDto) => row.storeName }] : []),
    {
      key: 'items', header: '商品信息', cellTitle: row => (row.note ? `备注：${row.note}` : undefined),
      render: row => <span className="rp-items-cell">{row.categories.length > 0 ? <UiCategorySummary items={row.categories.map(c => ({ key: c.categoryName, label: c.categoryName, count: c.quantity }))} visibleLimit={2} collapsedVisible={2} unit="件" /> : <span className="rp-pill rp-pill--muted">仅备注</span>}{row.note ? <span className="rp-note-flag" title={row.note}>· 含备注</span> : null}</span>,
    },
    { key: 'qty', header: '数量', headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', render: row => row.totalQuantity },
    { key: 'author', header: '填写人', className: 'rp-ellipsis', cellTitle: row => row.authorName, render: row => row.authorName },
    {
      key: 'tracking', header: '物流单号',
      render: row => (!row.trackings.length ? <span style={{ color: 'var(--nj-color-text-muted)' }}>—</span> : <span className="rp-tracking-cell"><UiCellLink className="rp-tracking-link" onClick={e => { e.stopPropagation(); setLogisticsOrder(row); }}>{row.trackings[0]!.no}</UiCellLink>{row.trackings.length > 1 ? <span className="rp-pill rp-pill--muted">{row.trackings.length}箱</span> : null}</span>),
    },
    {
      key: 'actions', header: '操作', headerClassName: `nj-sticky-action-th ${isSales ? 'rp-action-col--sales' : 'rp-action-col'}`, className: `nj-sticky-action-td ${isSales ? 'rp-action-col--sales' : 'rp-action-col'}`,
      render: row => (
        <span className="rp-row-actions">
          <UiCellLink onClick={e => { e.stopPropagation(); p.onOpenDetail(row.id); }}>查看</UiCellLink>
          {isSales ? (row.canWithdraw ? <UiCellLink status="danger" onClick={e => { e.stopPropagation(); setWithdrawTarget({ id: row.id, number: row.number, storeName: row.storeName }); }}>撤回</UiCellLink> : null)
            : (<><UiCellLink onClick={e => { e.stopPropagation(); setShipTargets([row]); }}>{row.status === 'COMPLETED' ? '改单号' : '填单号'}</UiCellLink><UiCellLink onClick={e => { e.stopPropagation(); void handleOpenPrint(row.id); }}>打印</UiCellLink></>)}
        </span>
      ),
    },
  ];

  const isEmptySource = Boolean(pageData && !pageData.items.length && !hasActiveFilter);
  return (
    <UiListPage className="replenish-list-page">
      <UiPageHeader
        title="补货表列表"
        actions={!isSales && batchMode === 'ship' ? (
          <>
            <UiButton onClick={exitBatchMode}>取消</UiButton>
            <UiButton type="primary" disabled={selectedOrders.length === 0 || busy} onClick={() => setShipTargets(selectedOrders)}>确认批量填单号</UiButton>
          </>
        ) : (
          <>
            {!isSales ? <UiButton disabled={busy} onClick={() => { setBanner(null); setBatchNotice(''); setSelectedIds(new Set()); setBatchMode('ship'); }}>批量填单号</UiButton> : null}
            {!isSales ? <UiButton disabled={busy} onClick={() => setSettingsOpen(true)}>设置</UiButton> : null}
            <UiButton type="primary" onClick={p.onCreate}>+ 新增补货单</UiButton>
          </>
        )}
      />
      <UiFilterRegion aria-label="补货表筛选">
        <UiFilterBar
          expanded={more} onExpandedChange={setMore} onQuery={() => loadList(draft, 1, pageSize)} onReset={handleReset}
          {...(changed ? { actionHint: '筛选条件已修改，点击「查询」更新列表' } : {})}
          fields={[
            { key: 'date', label: '申请日期', active: Boolean(draft.startDate || draft.endDate), render: id => <UiDateRange id={id} label="申请日期" start={draft.startDate ?? ''} end={draft.endDate ?? ''} onChange={(s, e) => setDraft(d => ({ ...d, startDate: s || null, endDate: e || null }))} /> },
            { key: 'status', label: '状态', active: draft.status !== 'ALL' && Boolean(draft.status), render: id => <UiSelect id={id} ariaLabel="状态" placeholder="全部状态" allowClear showSearch={false} choices={statusChoices} value={draft.status === 'ALL' || !draft.status ? '' : draft.status} onChange={v => setDraft(d => ({ ...d, status: (v || 'ALL') as 'ALL' | 'PENDING' | 'COMPLETED' }))} /> },
            ...(!isSales ? [{ key: 'store', label: '申请营业厅', active: Boolean(draft.hallId), render: (id: string) => <UiSelect id={id} ariaLabel="申请营业厅" placeholder="全部营业厅" allowClear showSearch choices={storeChoices} value={draft.hallId ?? ''} onChange={v => setDraft(d => ({ ...d, hallId: v || null }))} /> }] : []),
          ]}
          advancedFields={[{ key: 'keyword', label: '单号 / 货号 / 物流单号 / 备注', active: Boolean((draft.keyword ?? '').trim()), render: id => <UiFilterInput id={id} value={draft.keyword ?? ''} placeholder="输入单号、货号、物流单号或备注" onChange={keyword => setDraft(d => ({ ...d, keyword }))} onPressEnter={() => loadList(draft, 1, pageSize)} /> }]}
        />
        <div className="rp-alerts-stack">
          {!isSales && config?.printerStatus === 'ERROR' ? <UiAlertBar tone="danger" label="打印机异常" actions={<UiCellLink onClick={() => setSettingsOpen(true)}>查看设置</UiCellLink>}>仓库打印机（{config.printerName || 'HP LaserJet P1106'}）{config.printerErrorMessage || '缺纸或脱机'}，已暂停自动拉单。</UiAlertBar> : null}
          {retryWithdraws.map(rw => <UiAlertBar key={rw.id} tone="warning" label="撤回待恢复" actions={<UiButton disabled={withdrawing} onClick={() => void executeWithdraw(rw.id, rw.number)}>重新恢复</UiButton>}>刚才撤回补货单 {rw.number} 没有收到确认，点右侧「重新恢复」即可安全找回原单内容。</UiAlertBar>)}
          {banner ? (
            <UiAlertBar
              tone={banner.tone}
              label={banner.tone === 'danger' ? '操作提示' : '已完成'}
              actions={(
                <>
                  {banner.viewOrderId ? <UiCellLink onClick={() => p.onOpenDetail(banner.viewOrderId!)}>查看单据</UiCellLink> : null}
                  {banner.viewOrderId && hasActiveFilter ? <UiCellLink onClick={handleReset}>重置筛选查看</UiCellLink> : null}
                </>
              )}
              onClose={() => setBanner(null)}
            >
              {banner.text}
            </UiAlertBar>
          ) : null}
          {showCheckCol ? (
            <UiBatchBar
              label="批量填单号" tone="primary"
              actions={(
                <>
                  {lockedStore && sameStorePending.length > selectedOrders.length ? <UiCellLink onClick={selectAllSameStore}>全选本店待处理</UiCellLink> : null}
                  {selectedOrders.length > 0 ? <UiCellLink onClick={() => { setSelectedIds(new Set()); setBatchNotice(''); }}>清空选择</UiCellLink> : null}
                  <UiCellLink onClick={exitBatchMode}>退出</UiCellLink>
                </>
              )}
            >
              {batchNotice ? <span>{batchNotice} </span> : null}
              {lockedStore
                ? <span>已锁定 <strong>{lockedStore.storeName}</strong> · 已选 <strong>{selectedOrders.length}</strong> 张（合计 {selectedTotalQty} 件）</span>
                : <span>已选 <strong>0</strong> 张（当前页共 {pendingItems.length} 张待处理，同一家门店可合箱）</span>}
            </UiBatchBar>
          ) : null}
        </div>
      </UiFilterRegion>
      <UiDataTable
        scrollRef={scrollRef} loading={busy} rows={items} columns={columns} rowKey={row => row.id} ariaLabel={busy ? '正在读取补货单' : '补货表数据列表'}
        isRowSelected={row => showCheckCol && selectedIds.has(row.id)}
        isRowInteractive={row => showCheckCol && row.status === 'PENDING' && (!lockedStore || row.hallId === lockedStore.hallId)}
        {...(showCheckCol ? { onRowClick: (row: ReplenishmentOrderSummaryDto) => toggleRow(row) } : {})}
        selectionTone="primary"
        empty={<UiEmpty message={error || (isEmptySource ? '暂无补货单' : '没有符合条件的补货单')} actions={<UiButton onClick={error || isEmptySource ? () => loadList(applied, page, pageSize) : handleReset}>{error ? '重试' : isEmptySource ? '刷新' : '重置筛选条件'}</UiButton>} />}
      />
      <UiPagination
        total={pageData?.totalCount ?? 0} current={pageData?.page ?? page} pageSize={pageData?.pageSize ?? pageSize} pageSizes={[20, 50, 100, 200]} unit="张" pageSizeAriaLabel="每页补货单数量"
        totalLabel={pageData ? `共 ${pageData.totalCount} 张` : '分页资料尚未读取'} summary={pageData ? <span>合计：数量 <strong>{pageData.totalQuantity}</strong> 件</span> : undefined}
        onPageChange={n => { if (scrollRef.current) scrollRef.current.scrollTop = 0; loadList(applied, n, pageSize); }}
        onPageSizeChange={ns => { if (scrollRef.current) scrollRef.current.scrollTop = 0; loadList(applied, 1, ns as 20 | 50 | 100 | 200); }}
      />
      <ReplenishPrintModalV2 order={printOrder} client={p.client} onClose={() => setPrintOrder(null)} onPrinted={async (ord, ca) => { const r = await p.client.markPrinted(ord.id, undefined, 'confirm', ca); showBanner(`已确认 ${ord.number} 出纸并标记已打印`, 'success'); loadList(appliedRef.current, pageRef.current, pageSizeRef.current); return r; }} />
      <ReplenishShipModalV2 targets={shipTargets} onClose={() => setShipTargets([])} onConfirm={async (ids, tks, exp, expNos, expUpd) => { await p.client.shipOrders(ids, tks, exp, p.scope.signal, expNos, expUpd); exitBatchMode(); showBanner(tks.length ? `已完成 ${ids.length} 张补货单发货` : `已无单号完成 ${ids.length} 张补货单`, 'success'); loadList(appliedRef.current, pageRef.current, pageSizeRef.current); }} />
      <ReplenishLogisticsModalV2 order={logisticsOrder} client={p.client} onClose={() => setLogisticsOrder(null)} onNotify={msg => showBanner(msg, 'info')} />
      <ReplenishSettingsModalV2 visible={settingsOpen} config={config} onClose={() => setSettingsOpen(false)} onNotify={msg => showBanner(msg, 'info')} onSave={async patch => { setConfig((await p.client.updateConfig(patch, p.scope.signal)).config); showBanner('补货表设置已保存', 'success'); }} />
      <ReplenishWithdrawConfirmModalV2 target={withdrawTarget} busy={withdrawing} onCancel={() => setWithdrawTarget(null)} onConfirm={() => { if (withdrawTarget) void executeWithdraw(withdrawTarget.id, withdrawTarget.number); }} />
    </UiListPage>
  );
}
