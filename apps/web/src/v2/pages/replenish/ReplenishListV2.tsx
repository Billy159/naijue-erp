import { usePagedList } from '../../app/list-swr.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Message } from '@arco-design/web-react';
import type { ReplenishmentConfigDto, ReplenishmentListFilter, ReplenishmentListPageDto, ReplenishmentOrderDetailDto, ReplenishmentOrderSummaryDto, ReplenishmentStoreOption } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import type { InventoryReader } from '../../../inventory/contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { ReplenishmentHttpError, type ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { formatBeijingTime } from '../../../replenishment/print-a4.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import {
  UiAlertBar, UiBatchBar, UiButton, UiCategorySummary, UiCellLink, UiCheckbox, UiDataTable, UiDateRange, UiEmpty,
  UiFilterBar, UiFilterInput, UiFilterRegion, UiFilterSelect, UiListPage, UiPageHeader, UiPagination, UiProductPicker,
  UiStatusTag, UiWarehousePicker, useWarehouseHistory, type UiDataColumn,
} from '../../ui/index.ts';
import { useRemoteProductSearch } from '../transfer/adapters.ts';
import {
  addErpRetryWithdraw, buildStoreWarehouseOptions, emptyReplenishFilter, loadReplenishListViewMemory, readErpRetryWithdraws,
  removeErpRetryWithdraw, saveReplenishListViewMemory, type ReplenishRoleCapabilities, type RetryWithdrawItem,
} from './model.ts';
import { ReplenishLogisticsModalV2, ReplenishPrintModalV2, ReplenishSettingsModalV2, ReplenishShipModalV2, ReplenishWithdrawConfirmModalV2 } from './ReplenishModalsV2.tsx';

import { useReplenishmentReminders } from './reminders.ts';
import { listUnprinted, loadPrintDetails } from './print-selection.ts';

const SHIP_LIMIT = 50;

export function ReplenishListV2(p: {
  scope: ReadScope;
  accountId: string;
  hallId: string | null;
  caps: ReplenishRoleCapabilities;
  client: ReplenishmentHttpClient;
  inventoryReader: InventoryReader;
  productReader: ProductReadOnlyReader;
  refreshEpoch: number;
  retrySyncEpoch?: number;
  createdNotice?: { readonly order: ReplenishmentOrderDetailDto; readonly nonce: number } | null;
  onCreate: () => void;
  onOpenDetail: (id: string) => void;
  onEdit: (id: string) => void;
  onWritingChange?: (writing: boolean) => void;
  denied: (error: HttpQueryError) => void;
}) {
  const isSales = p.caps.isSalesperson;
  const initMem = useRef(loadReplenishListViewMemory(p.accountId)).current;
  const [draft, setDraft] = useState<ReplenishmentListFilter>(() => initMem.draft);
  const [applied, setApplied] = useState<ReplenishmentListFilter>(() => initMem.applied);
  const [productLabel, setProductLabel] = useState(initMem.productLabel ?? '');
  const [page, setPage] = useState(initMem.page);
  const [pageSize, setPageSize] = useState<20 | 50 | 100 | 200>(initMem.pageSize);
  const [more, setMore] = useState(initMem.more);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pageData, beginPage, seeded] = usePagedList<ReplenishmentListPageDto>('replenish', p.scope, [applied, page, pageSize]);
  const reminders = useReplenishmentReminders();
  const pendingTotal = reminders?.pending;
  const [stores, setStores] = useState<readonly ReplenishmentStoreOption[]>([]);
  const [config, setConfig] = useState<ReplenishmentConfigDto | null>(null);
  const [batchMode, setBatchMode] = useState<'normal' | 'ship' | 'print'>('normal');
  const [selected, setSelected] = useState<ReadonlyMap<string, ReplenishmentOrderSummaryDto>>(() => new Map());
  const [preparing, setPreparing] = useState(false);
  const printCtrl = useRef<AbortController | null>(null);
  const [batchNotice, setBatchNotice] = useState('');
  const [actionErr, setActionErr] = useState('');
  const [shipTargets, setShipTargets] = useState<readonly ReplenishmentOrderSummaryDto[]>([]);
  const [printOrders, setPrintOrders] = useState<readonly ReplenishmentOrderDetailDto[]>([]);
  const [logisticsOrder, setLogisticsOrder] = useState<ReplenishmentOrderSummaryDto | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [withdrawTarget, setWithdrawTarget] = useState<{ id: string; number: string; storeName?: string } | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [retryWithdraws, setRetryWithdraws] = useState<RetryWithdrawItem[]>(() => readErpRetryWithdraws(p.accountId));

  const reqCtrl = useRef<AbortController | null>(null);
  const failedQueryRef = useRef<{ filter: ReplenishmentListFilter; page: number; pageSize: 20 | 50 | 100 | 200 } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const appliedRef = useRef(applied);
  const pageRef = useRef(page);
  const pageSizeRef = useRef(pageSize);
  appliedRef.current = applied;
  pageRef.current = page;
  pageSizeRef.current = pageSize;

  const selectedProductSelection = useMemo(
    () => (draft.productId ? [{ id: draft.productId, label: productLabel || draft.productId }] : []),
    [draft.productId, productLabel],
  );
  const remoteProducts = useRemoteProductSearch({
    inventoryReader: p.inventoryReader,
    productReader: p.productReader,
    scope: p.scope,
    selected: selectedProductSelection,
    denied: p.denied,
  });

  const storeWarehouseOptions = useMemo(() => buildStoreWarehouseOptions(stores, p.hallId), [stores, p.hallId]);
  const { recent: recentStores, commit: commitRecentStores } = useWarehouseHistory(`nj.erp.replenish.recentStores:${p.hallId || 'none'}`);

  useEffect(() => {
    saveReplenishListViewMemory(p.accountId, { draft, applied, ...(productLabel ? { productLabel } : {}), page, pageSize, more });
  }, [p.accountId, draft, applied, productLabel, page, pageSize, more]);

  const hasActiveFilter = Boolean(applied.startDate || applied.endDate || (applied.status && applied.status !== 'ALL') || applied.hallId || applied.productId || (applied.keyword ?? '').trim());

  const prevCreatedNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!p.createdNotice || p.createdNotice.nonce === prevCreatedNonce.current) return;
    prevCreatedNonce.current = p.createdNotice.nonce;
    const ord = p.createdNotice.order;
    const suffix = hasActiveFilter ? '（当前筛选可能已隐藏该单）' : '';
    const msg = ord.status === 'WITHDRAWN'
      ? `原补货单 ${ord.number} 已创建并已撤回`
      : `已提交补货单 ${ord.number}${suffix}`;
    Message.success({ content: msg, duration: 3200 });
  }, [p.createdNotice, hasActiveFilter]);


  const loadList = useCallback((f: ReplenishmentListFilter, nextPage: number, nextSize: 20 | 50 | 100 | 200) => {
    reqCtrl.current?.abort();
    const ctrl = new AbortController();
    reqCtrl.current = ctrl;
    const signal = AbortSignal.any([ctrl.signal, p.scope.signal]);
    const finishPage = beginPage([f, nextPage, nextSize]);
    setBusy(true); setError(''); setActionErr(''); failedQueryRef.current = null;
    if (f.hallId) commitRecentStores({ store: [f.hallId] });
    void p.client.listOrders({ ...f, page: nextPage, pageSize: nextSize }, signal).then(res => {
      if (signal.aborted) return;
      const total = res.totalCount;
      const currentPage = res.page ?? nextPage;
      const sizeNow = (res.pageSize || nextSize) as 20 | 50 | 100 | 200;
      if (res.items.length === 0 && total > 0 && currentPage > 1 && sizeNow > 0) {
        const safePage = Math.max(1, Math.ceil(total / sizeNow));
        if (safePage < currentPage) {
          setPage(safePage);
          loadList(f, safePage, sizeNow);
          return;
        }
      }
      setApplied({ ...f }); setPage(currentPage); setPageSize(sizeNow);
      finishPage(res);
      if (JSON.stringify(f) !== JSON.stringify(appliedRef.current)) {
        printCtrl.current?.abort();
        setSelected(new Map()); setBatchNotice('');
      }
    }, err => {
      if (signal.aborted) return;
      finishPage(null);
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else {
        failedQueryRef.current = { filter: { ...f }, page: nextPage, pageSize: nextSize };
        setError(err instanceof Error ? err.message : '补货表列表读取失败');
      }
    }).finally(() => { if (reqCtrl.current === ctrl && !signal.aborted) setBusy(false); });
  }, [beginPage, p.client, p.scope, p.denied, commitRecentStores]);

  useEffect(() => {
    const s = p.scope.signal;
    const onAccessErr = (err: unknown) => {
      if (!s.aborted && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
    };
    void p.client.listStores(s).then(r => { if (!s.aborted) setStores(r.stores); }, onAccessErr);
    if (!isSales) void p.client.getConfig(s).then(r => { if (!s.aborted) setConfig(r.config); }, onAccessErr);
    loadList(appliedRef.current, pageRef.current, pageSizeRef.current);
    return () => { reqCtrl.current?.abort(); printCtrl.current?.abort(); };
  }, [p.scope, isSales, p.client, p.denied]);

  const lastReminders = useRef(reminders);
  useEffect(() => {
    if (busy || !reminders || reminders === lastReminders.current) return;
    const previous = lastReminders.current;
    lastReminders.current = reminders;
    if (previous && (previous.pending !== reminders.pending || previous.unprinted !== reminders.unprinted)) {
      loadList(appliedRef.current, pageRef.current, pageSizeRef.current);
    }
  }, [busy, reminders, loadList]);

  const prevRefreshEpoch = useRef(p.refreshEpoch);
  useEffect(() => {
    if (p.refreshEpoch !== prevRefreshEpoch.current) {
      prevRefreshEpoch.current = p.refreshEpoch;
      setRetryWithdraws(readErpRetryWithdraws(p.accountId));
      loadList(appliedRef.current, pageRef.current, pageSizeRef.current);
    }
  }, [p.refreshEpoch, p.accountId, loadList]);
  useEffect(() => { setRetryWithdraws(readErpRetryWithdraws(p.accountId)); }, [p.retrySyncEpoch, p.accountId]);

  const items = pageData?.items ?? [];
  const changed = JSON.stringify(draft) !== JSON.stringify(applied);
  const statusChoices = useMemo(() => [
    { value: 'PENDING', label: '待处理', ...(pendingTotal !== undefined ? { meta: `全库 ${pendingTotal} 张` } : {}) },
    { value: 'COMPLETED', label: '已完成' },
  ], [pendingTotal]);
  const draftStatuses = draft.status === 'PENDING' ? ['PENDING'] : draft.status === 'COMPLETED' ? ['COMPLETED'] : [];

  const selectedOrders = useMemo(() => Array.from(selected.values()), [selected]);
  const selectedTotalQty = useMemo(() => selectedOrders.reduce((s, o) => s + o.totalQuantity, 0), [selectedOrders]);

  const selectRows = (rows: readonly ReplenishmentOrderSummaryDto[], checked: boolean) => {
    if (preparing || busy) return;
    const next = new Map(selected);
    setBatchNotice('');
    for (const row of rows) {
      if (!checked) next.delete(row.id);
      else if (batchMode === 'ship' && next.size >= SHIP_LIMIT && !next.has(row.id)) {
        setBatchNotice(`批量填单号一次最多选 ${SHIP_LIMIT} 张。`);
        break;
      } else next.set(row.id, row);
    }
    setSelected(next);
  };
  const toggleRow = (row: ReplenishmentOrderSummaryDto) => selectRows([row], !selected.has(row.id));
  const preparePrint = async (rows?: readonly ReplenishmentOrderSummaryDto[]) => {
    if (preparing || busy) return;
    const ctrl = new AbortController();
    printCtrl.current = ctrl;
    const signal = AbortSignal.any([ctrl.signal, p.scope.signal]);
    setPreparing(true); setActionErr(''); setBatchNotice('');
    try {
      if (rows) {
        const details = await loadPrintDetails(p.client, rows, signal);
        if (!signal.aborted) setPrintOrders(details);
      } else {
        const all = await listUnprinted(p.client, signal);
        if (signal.aborted) return;
        setSelected(all);
        setBatchNotice(all.size ? '已跨页选择全部待处理未打印补货单。' : '暂无待处理未打印补货单。');
      }
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setActionErr(err instanceof Error ? err.message : '读取打印数据失败');
    } finally {
      if (printCtrl.current === ctrl) setPreparing(false);
    }
  };
  const executeWithdraw = async (id: string, number: string) => {
    if (withdrawing) return;
    setWithdrawing(true); p.onWritingChange?.(true); setRetryWithdraws(addErpRetryWithdraw(p.accountId, { id, number }));
    try {
      await p.client.withdrawOrder(id);
      setRetryWithdraws(removeErpRetryWithdraw(p.accountId, id)); setWithdrawTarget(null); p.onWritingChange?.(false); Message.success(`已撤回补货单 ${number}`); loadList(appliedRef.current, pageRef.current, pageSizeRef.current);
    } catch (err) {
      if (err instanceof HttpQueryError && err.kind === 'unauthenticated') { p.denied(err); return; }
      if ((err instanceof ReplenishmentHttpError && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 408 && err.status !== 429) || (err instanceof HttpQueryError && err.kind === 'forbidden')) {
        setRetryWithdraws(removeErpRetryWithdraw(p.accountId, id)); loadList(appliedRef.current, pageRef.current, pageSizeRef.current);
      }
      setWithdrawTarget(null); setActionErr(err instanceof Error ? err.message : '撤回失败，可点击上方横幅重试恢复原单');
    } finally { setWithdrawing(false); p.onWritingChange?.(false); }
  };
  const handleReset = () => { const e = emptyReplenishFilter(); setDraft(e); setProductLabel(''); loadList(e, 1, pageSize); };

  const showCheckCol = p.caps.canManage && batchMode !== 'normal';
  const pendingItems = useMemo(() => items.filter(row => row.status === 'PENDING'), [items]);
  const pendingSelected = pendingItems.filter(row => selected.has(row.id)).length;
  const exitBatchMode = () => {
    printCtrl.current?.abort();
    setBatchMode('normal'); setSelected(new Map()); setBatchNotice(''); setActionErr('');
  };

  const columns: UiDataColumn<ReplenishmentOrderSummaryDto>[] = [
    ...(showCheckCol ? [{
      key: 'select', headerClassName: 'nj-check-col', className: 'nj-check-col',
      header: <UiCheckbox aria-label="全选本页待处理补货单" disabled={preparing || busy || !pendingItems.length} checked={pendingItems.length > 0 && pendingSelected === pendingItems.length} indeterminate={pendingSelected > 0 && pendingSelected < pendingItems.length} onChange={(checked: boolean) => selectRows(pendingItems, checked)} />,
      render: (row: ReplenishmentOrderSummaryDto) => (
        <span onClick={e => e.stopPropagation()}><UiCheckbox aria-label={`选择 ${row.number}`} checked={selected.has(row.id)} disabled={preparing || busy} onChange={() => toggleRow(row)} /></span>
      ),
    }] : []),
    { key: 'createdAt', header: '创建时间', className: 'nj-tabular', render: row => formatBeijingTime(row.createdAt) },
    { key: 'number', header: '补货单号', render: row => <UiCellLink variant="number" onClick={e => { e.stopPropagation(); p.onOpenDetail(row.id); }}>{row.number}</UiCellLink> },
    {
      key: 'status', header: '状态',
      render: row => {
        if (row.status === 'COMPLETED') return <UiStatusTag tone="success" label="已完成" />;
        return <UiStatusTag tone="warning" label="待处理" />;
      },
    },
    ...(!isSales ? [{ key: 'store', header: '申请营业厅', className: 'rp-ellipsis', cellTitle: (row: ReplenishmentOrderSummaryDto) => row.storeName, render: (row: ReplenishmentOrderSummaryDto) => row.storeName }] : []),
    {
      key: 'items', header: '商品信息', cellTitle: row => (row.note ? `备注：${row.note}` : undefined),
      render: row => (row.categories.length > 0
        ? <UiCategorySummary items={row.categories.map(c => ({ key: c.categoryName, label: c.categoryName, count: c.quantity }))} visibleLimit={2} collapsedVisible={2} unit="件" />
        : <span className="nj-muted">仅备注</span>),
    },
    { key: 'qty', header: '数量', headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', render: row => row.totalQuantity },
    { key: 'author', header: '营业员', className: 'rp-ellipsis', cellTitle: row => row.authorName, render: row => row.authorName },
    {
      key: 'tracking', header: '物流单号',
      render: row => (!row.trackings.length
        ? <span className="nj-muted">—</span>
        : <UiCellLink disabled={seeded} variant="number" onClick={e => { e.stopPropagation(); setLogisticsOrder(row); }}>{row.trackings[0]!.no}{row.trackings.length > 1 ? ` 等${row.trackings.length}箱` : ''}</UiCellLink>),
    },
    {
      key: 'actions', header: '操作', headerClassName: `nj-sticky-action-th ${isSales ? 'rp-action-col--sales' : 'rp-action-col'}`, className: `nj-sticky-action-td ${isSales ? 'rp-action-col--sales' : 'rp-action-col'}`,
      render: row => (
        <span className="rp-row-actions">
          <UiCellLink onClick={e => { e.stopPropagation(); p.onOpenDetail(row.id); }}>查看</UiCellLink>
          {isSales ? (row.canEdit ? <><UiCellLink disabled={seeded} onClick={e => { e.stopPropagation(); p.onEdit(row.id); }}>修改</UiCellLink><UiCellLink disabled={seeded} status="danger" onClick={e => { e.stopPropagation(); setWithdrawTarget({ id: row.id, number: row.number, storeName: row.storeName }); }}>撤回</UiCellLink></> : null)
            : (<><UiCellLink disabled={seeded} onClick={e => { e.stopPropagation(); setShipTargets([row]); }}>{row.status === 'COMPLETED' ? '改单号' : '填单号'}</UiCellLink><UiCellLink disabled={seeded} onClick={e => { e.stopPropagation(); void preparePrint([row]); }}>打印</UiCellLink></>)}
        </span>
      ),
    },
  ];

  const isEmptySource = Boolean(pageData && !pageData.items.length && !hasActiveFilter);
  const showStaleQueryError = Boolean(error && pageData && pageData.items.length > 0);
  const hasTopAlerts = Boolean(retryWithdraws.length > 0 || actionErr || showStaleQueryError || showCheckCol);

  return (
    <UiListPage className="replenish-list-page">
      <UiPageHeader
        title="补货表列表"
        actions={isSales ? <UiButton type="primary" onClick={p.onCreate}>+ 新增补货单</UiButton> : p.caps.canManage ? (
          <>
            {reminders ? <span className="nj-tabular">待处理 {reminders.pending} 张 · 未打印 {reminders.unprinted} 张</span> : null}
            {showCheckCol ? (
              <>
                <UiButton onClick={exitBatchMode}>取消</UiButton>
                {batchMode === 'print' ? (
                  <UiButton type="primary" disabled={!selected.size || busy || preparing} onClick={() => void preparePrint(selectedOrders)}>确认批量打印</UiButton>
                ) : <UiButton type="primary" disabled={!selected.size || busy} onClick={() => setShipTargets(selectedOrders)}>确认批量填单号</UiButton>}
              </>
            ) : (
              <>
                <UiButton disabled={busy || preparing} onClick={() => setSettingsOpen(true)}>设置</UiButton>
                <UiButton disabled={busy || preparing} onClick={() => setBatchMode('ship')}>批量填单号</UiButton>
                <UiButton type="primary" disabled={busy || preparing} onClick={() => setBatchMode('print')}>批量打印</UiButton>
              </>
            )}
          </>
        ) : null}
      />
      <UiFilterRegion aria-label="补货表筛选">
        <UiFilterBar
          expanded={more}
          onExpandedChange={setMore}
          onQuery={() => loadList(draft, 1, pageSize)}
          onReset={handleReset}
          {...(changed ? { actionHint: '筛选条件已修改，点击「查询」更新列表' } : {})}
          fields={[
            {
              key: 'date', label: '创建时间', active: Boolean(draft.startDate || draft.endDate),
              render: id => <UiDateRange id={id} label="创建时间" start={draft.startDate ?? ''} end={draft.endDate ?? ''} onChange={(s, e) => setDraft(d => ({ ...d, startDate: s || null, endDate: e || null }))} />,
            },
            {
              key: 'product', label: '商品', active: Boolean(draft.productId),
              render: id => (
                <UiProductPicker
                  id={id}
                  mode="single"
                  products={remoteProducts.products}
                  searchPage={remoteProducts.searchPage}
                  readDetail={remoteProducts.readDetail}
                  historyKey={`nj.erp.replenish.listProducts:${p.accountId}`}
                  value={draft.productId ? [draft.productId] : []}
                  onChange={ids => {
                    const pid = ids[0] ?? null;
                    const hit = pid ? remoteProducts.cache.get(pid) : undefined;
                    setProductLabel(hit ? `${hit.styleCode} ${hit.name}`.trim() : '');
                    setDraft(d => ({ ...d, productId: pid }));
                  }}
                />
              ),
            },
            {
              key: 'status', label: '状态', active: draft.status !== 'ALL' && Boolean(draft.status),
              render: id => (
                <UiFilterSelect
                  id={id}
                  label="状态"
                  className="nj-status-select"
                  metaTone="warning"
                  placeholder="全部状态"
                  choices={statusChoices}
                  value={draftStatuses}
                  onChange={next => setDraft(d => ({ ...d, status: next.length === 1 ? (next[0] as 'PENDING' | 'COMPLETED') : 'ALL' }))}
                />
              ),
            },
            ...(!isSales ? [{
              key: 'store', label: '申请营业厅', active: Boolean(draft.hallId),
              render: (id: string) => (
                <UiWarehousePicker
                  {...storeWarehouseOptions}
                  id={id}
                  mode="single"
                  label="申请营业厅"
                  placeholder="全部营业厅"
                  valueKey="id"
                  {...(recentStores.store ? { recentIds: recentStores.store } : {})}
                  value={draft.hallId ? [draft.hallId] : []}
                  onChange={ids => setDraft(d => ({ ...d, hallId: ids[0] ?? null }))}
                />
              ),
            }] : []),
          ]}
          advancedFields={[
            {
              key: 'keyword', label: '单号 / 物流单号 / 备注', active: Boolean((draft.keyword ?? '').trim()),
              render: id => <UiFilterInput id={id} value={draft.keyword ?? ''} placeholder="输入补货单号、物流单号或备注" onChange={keyword => setDraft(d => ({ ...d, keyword }))} onPressEnter={() => loadList(draft, 1, pageSize)} />,
            },
          ]}
        />
        {hasTopAlerts ? (
          <div className="rp-alerts-stack">
            {retryWithdraws.map(rw => <UiAlertBar key={rw.id} tone="warning" label="撤回待恢复" actions={<UiButton disabled={withdrawing} onClick={() => void executeWithdraw(rw.id, rw.number)}>重新恢复</UiButton>}>刚才撤回补货单 {rw.number} 没有收到确认，点右侧「重新恢复」即可安全找回原单内容。</UiAlertBar>)}
            {showStaleQueryError ? (
              <UiAlertBar
                tone="danger"
                label="查询失败"
                actions={(
                  <UiButton onClick={() => {
                    const retry = failedQueryRef.current;
                    if (retry) loadList(retry.filter, retry.page, retry.pageSize);
                    else loadList(appliedRef.current, pageRef.current, pageSizeRef.current);
                  }}>重试</UiButton>
                )}
                onClose={() => setError('')}
              >
                {error}（下方仍为上次查询结果）
              </UiAlertBar>
            ) : null}
            {actionErr ? <UiAlertBar tone="danger" label="操作提示" onClose={() => setActionErr('')}>{actionErr}</UiAlertBar> : null}
            {showCheckCol ? (
              <UiBatchBar
                label={batchMode === 'print' ? '批量打印' : '批量填单号'} tone="primary"
                actions={(
                  <>
                    {batchMode === 'print' ? <UiCellLink disabled={busy || preparing} onClick={() => void preparePrint()}>全选全部待处理未打印单</UiCellLink> : null}
                    {selected.size > 0 ? <UiCellLink disabled={preparing} onClick={() => { setSelected(new Map()); setBatchNotice(''); }}>清空选择</UiCellLink> : null}
                    <UiCellLink onClick={exitBatchMode}>退出</UiCellLink>
                  </>
                )}
              >
                {batchNotice ? <span>{batchNotice} </span> : null}
                {preparing ? '正在读取打印数据…' : <span>已选 <strong>{selected.size}</strong> 张（合计 {selectedTotalQty} 件）</span>}
              </UiBatchBar>
            ) : null}
          </div>
        ) : null}
      </UiFilterRegion>
      <UiDataTable
        scrollRef={scrollRef} loading={busy && !seeded} rows={items} columns={columns} rowKey={row => row.id} ariaLabel={busy ? '正在读取补货单' : '补货表数据列表'}
        isRowSelected={row => showCheckCol && selected.has(row.id)}
        isRowInteractive={() => !showCheckCol || (!preparing && !busy)}
        onRowClick={row => (showCheckCol ? toggleRow(row) : p.onOpenDetail(row.id))}
        selectionTone="primary"
        empty={<UiEmpty message={error || (isEmptySource ? '暂无补货单' : '没有符合条件的补货单')} actions={<UiButton onClick={error || isEmptySource ? () => { const retry = failedQueryRef.current; loadList(retry?.filter ?? applied, retry?.page ?? page, retry?.pageSize ?? pageSize); } : handleReset}>{error ? '重试' : isEmptySource ? '刷新' : '重置筛选条件'}</UiButton>} />}
      />
      <UiPagination
        total={pageData?.totalCount ?? 0} current={pageData?.page ?? page} pageSize={pageData?.pageSize ?? pageSize} pageSizes={[20, 50, 100, 200]} unit="张" pageSizeAriaLabel="每页补货单数量"
        totalLabel={pageData ? `共 ${pageData.totalCount} 张` : '分页资料尚未读取'} summary={pageData ? <span>合计：数量 <strong>{pageData.totalQuantity}</strong> 件</span> : undefined}
        onPageChange={n => { if (scrollRef.current) scrollRef.current.scrollTop = 0; loadList(applied, n, pageSize); }}
        onPageSizeChange={ns => { if (scrollRef.current) scrollRef.current.scrollTop = 0; loadList(applied, 1, ns as 20 | 50 | 100 | 200); }}
      />
      <ReplenishPrintModalV2
        order={printOrders[0] ?? null}
        {...(printOrders.length > 1 ? { orders: printOrders } : {})}
        client={p.client} denied={p.denied}
        onClose={() => setPrintOrders([])}
        onPrinted={async (ord, ca) => {
          const result = await p.client.markPrinted(ord.id, undefined, 'confirm', ca);
          if (printOrders.length > 1) {
            setSelected(prev => { const next = new Map(prev); next.delete(ord.id); return next; });
          }
          return result;
        }}
        onBatchDone={() => {
          setPrintOrders([]);
          if (batchMode === 'print') exitBatchMode();
          loadList(appliedRef.current, pageRef.current, pageSizeRef.current);
        }}
      />
      <ReplenishShipModalV2 targets={shipTargets} denied={p.denied} onClose={() => setShipTargets([])} onConfirm={async (ids, tks, exp, expNos, expUpd) => { await p.client.shipOrders(ids, tks, exp, p.scope.signal, expNos, expUpd); exitBatchMode(); Message.success(tks.length ? `已完成 ${ids.length} 张补货单发货` : `已无单号完成 ${ids.length} 张补货单`); loadList(appliedRef.current, pageRef.current, pageSizeRef.current); }} />
      <ReplenishLogisticsModalV2 order={logisticsOrder} client={p.client} denied={p.denied} onClose={() => setLogisticsOrder(null)} onNotify={msg => Message.info(msg)} />
      <ReplenishSettingsModalV2 visible={settingsOpen} config={config} denied={p.denied} onClose={() => setSettingsOpen(false)} onNotify={msg => Message.info(msg)} />
      <ReplenishWithdrawConfirmModalV2 target={withdrawTarget} busy={withdrawing} onCancel={() => setWithdrawTarget(null)} onConfirm={() => { if (withdrawTarget) void executeWithdraw(withdrawTarget.id, withdrawTarget.number); }} />
    </UiListPage>
  );
}
