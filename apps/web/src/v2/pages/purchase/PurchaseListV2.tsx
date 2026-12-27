import { usePagedList } from '../../app/list-swr.ts';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { InventoryReader } from '../../../inventory/contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import {
  emptyPurchaseFilter, purchaseBusinessTypeLabels, type PurchaseBusinessType, type PurchaseFilterDraft,
  type PurchaseListPageDto, type PurchaseStatus, type PurchaseSummaryDto, type PurchaseTotalsDto,
} from '../../../purchases/contracts.ts';
import type { PurchaseHttpClient } from '../../../purchases/http-client.ts';
import { transferCount, transferPageFacts, transferUpdatedMinute, type TransferPageSize } from '../../../transfers/format.ts';
import { createHttpJsonQuery, HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import { documentDateOrderMessage } from '../../../documents/date-order-message.ts';
import { formatExactCount, formatExactMoney } from '../../../documents/document-list-totals.tsx';
import {
  documentStatusChoices, UiAlertBar, UiBatchApproveModals, UiBatchBar, UiButton, UiCellLink, UiCheckbox, UiDataTable, UiDateRange,
  UiDocumentEmpty, UiDocumentStatus, UiFilterBar, UiFilterInput, UiFilterRegion, UiFilterSelect,
  UiListPage, UiPageHeader, UiPagination, UiProductPicker, UiWarehousePicker, useWarehouseHistory, type UiBatchApproveFailureRow, type UiDataColumn,
} from '../../ui/index.ts';
import { buildSupplierChoice, usePurchaseSuppliers, usePurchaseWarehouses, useRemoteProductSearch } from './adapters.ts';
import { formatPurchaseTableMoney } from './model.ts';
import { PurchaseListCategoryCellV2 } from './PurchaseCategoryCellV2.tsx';
const BATCH_LIMIT = 50;
const FILTER_ID_LIMIT = 100;
interface BatchApproveResponse { readonly totalCount: number; readonly succeededCount: number; readonly failedCount: number; readonly results: readonly { readonly id: string; readonly status: 'APPROVED' | 'FAILED'; readonly message?: string }[] }
export function PurchaseListV2(p: {
  scope: ReadScope; client: PurchaseHttpClient; http: HttpQueryOptions; accountId: string; hallId?: string | null;
  refreshEpoch: number; resetFilterEpoch: number; newRequestKey: () => string;
  inventoryReader: InventoryReader; productReader: ProductReadOnlyReader;
  onCreate: () => void; onOpen: (row: PurchaseSummaryDto) => void; denied: (error: HttpQueryError) => void;
}) {
  const [draft, setDraft] = useState<PurchaseFilterDraft>(() => emptyPurchaseFilter());
  const [applied, setApplied] = useState<PurchaseFilterDraft>(() => emptyPurchaseFilter());
  const [pageSize, setPageSize] = useState<TransferPageSize>(20);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [listError, setListError] = useState('');
  const [filterError, setFilterError] = useState('');
  const [pageData, beginPage, seeded] = usePagedList<PurchaseListPageDto>('purchase', p.scope, [applied, 1, pageSize]);
  const [listSeq, setListSeq] = useState(0);
  const [totalsQuerySeq, setTotalsQuerySeq] = useState(0);
  const [draftCountSeq, setDraftCountSeq] = useState(1);
  const [draftCount, setDraftCount] = useState<number | undefined>(undefined);
  const [totalsState, setTotalsState] = useState<{ readonly seq: number; readonly phase: 'idle' | 'loading' | 'ready' | 'error'; readonly data: PurchaseTotalsDto | null }>({ seq: 0, phase: 'idle', data: null });
  const [totalsRetryTick, setTotalsRetryTick] = useState(0);
  // Start totals with the list, but publish only for an accepted list response.
  const pendingTotals = useRef<Promise<PurchaseTotalsDto> | null>(null);
  const totalsFilterRef = useRef<PurchaseFilterDraft>(emptyPurchaseFilter());
  const reqCtrlRef = useRef<AbortController | null>(null);
  const lastAttemptRef = useRef<{ filter: PurchaseFilterDraft; page: number; pageSize: TransferPageSize }>({ filter: emptyPurchaseFilter(), page: 1, pageSize: 20 });
  const scrollRef = useRef<HTMLDivElement>(null);
  const { byId: warehouseById, warehouseOptions, error: warehouseError, retry: retryWarehouses } = usePurchaseWarehouses({ client: p.client, scope: p.scope, hallId: p.hallId ?? null, denied: p.denied });
  const { recent: recentWarehouses, commit: commitRecentWarehouses } = useWarehouseHistory(`nj.erp.purchase.recentWarehouses:${warehouseOptions.employeeWarehouseId || 'none'}`);
  const { suppliers, byId: supplierById, error: supplierError, retry: retrySuppliers } = usePurchaseSuppliers({ client: p.client, scope: p.scope, denied: p.denied });
  const remoteProducts = useRemoteProductSearch({ inventoryReader: p.inventoryReader, productReader: p.productReader, scope: p.scope, selected: draft.products, denied: p.denied });
  const execute = useCallback((filter: PurchaseFilterDraft, targetPage: number, targetPageSize: TransferPageSize, reason: 'filter' | 'mutate' | 'page' = 'filter') => {
    const dateErr = documentDateOrderMessage(filter.startDate ?? '', filter.endDate ?? '');
    if (dateErr) { setFilterError(dateErr); return; }
    setFilterError(''); reqCtrlRef.current?.abort();
    const ctrl = new AbortController(); reqCtrlRef.current = ctrl;
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    const snap = structuredClone(filter);
    lastAttemptRef.current = { filter: snap, page: targetPage, pageSize: targetPageSize };
    const finishPage = beginPage([snap, targetPage, targetPageSize]);
    setBusy(true); setListError('');
    const totals = reason === 'page' ? null : p.client.readTotals(snap, signal);
    void totals?.catch(() => {}); // the list can finish after a rejected aggregate
    if (reason === 'mutate') setDraftCountSeq(s => s + 1);
    void p.client.readList(snap, targetPage, targetPageSize, signal).then(res => {
      if (signal.aborted) return;
      const total = Number(res.exactTotal);
      const currentPage = res.page ?? targetPage;
      const sizeNow = res.pageSize || targetPageSize;
      if (res.items.length === 0 && Number.isSafeInteger(total) && total > 0 && currentPage > 1 && sizeNow > 0) {
        const safePage = Math.max(1, Math.ceil(total / sizeNow));
        if (safePage < currentPage) {
          execute(snap, safePage, sizeNow as TransferPageSize, reason);
          return;
        }
      }
      if (totals) pendingTotals.current = totals;
      setPageSize(res.pageSize as TransferPageSize); finishPage(res); setListSeq(s => s + 1);
      if (reason !== 'page') { totalsFilterRef.current = snap; setApplied(snap); setTotalsQuerySeq(s => s + 1); }
    }, err => {
      if (signal.aborted) return;
      finishPage(null);
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setListError('进货单读取失败，请重试。');
    }).finally(() => { if (reqCtrlRef.current === ctrl) { reqCtrlRef.current = null; setBusy(false); } });
  }, [beginPage, p.client, p.scope, p.denied]);
  useEffect(() => { execute(emptyPurchaseFilter(), 1, 20, 'filter'); return () => { reqCtrlRef.current?.abort(); reqCtrlRef.current = null; }; }, [execute]);
  const lastRefreshRef = useRef(p.refreshEpoch);
  useEffect(() => { if (p.refreshEpoch > 0 && p.refreshEpoch !== lastRefreshRef.current) { lastRefreshRef.current = p.refreshEpoch; const cur = lastAttemptRef.current; execute(cur.filter, cur.page, cur.pageSize, 'mutate'); } }, [p.refreshEpoch, execute]);
  const lastResetRef = useRef(p.resetFilterEpoch);
  useEffect(() => { if (p.resetFilterEpoch > 0 && p.resetFilterEpoch !== lastResetRef.current) { lastResetRef.current = p.resetFilterEpoch; const fresh = emptyPurchaseFilter(); setDraft(fresh); setApplied(fresh); setFilterError(''); execute(fresh, 1, pageSize, 'mutate'); } }, [p.resetFilterEpoch, pageSize, execute]);
  useEffect(() => {
    if (!p.scope.active || draftCountSeq === 0) return;
    const ctrl = new AbortController(), signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    void p.client.readList({ ...emptyPurchaseFilter(), statuses: ['DRAFT'] }, 1, 1, signal).then(res => {
      if (signal.aborted) return;
      const n = Number(res.exactTotal); if (Number.isSafeInteger(n) && n >= 0) setDraftCount(n);
    }).catch(() => {});
    return () => ctrl.abort();
  }, [p.client, p.scope, draftCountSeq]);
  useEffect(() => {
    if (totalsQuerySeq === 0) return;
    const seq = totalsQuerySeq, ctrl = new AbortController(), signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setTotalsState({ seq, phase: 'loading', data: null });
    const totals = pendingTotals.current ?? p.client.readTotals(totalsFilterRef.current, signal);
    pendingTotals.current = null;
    void totals.then(data => { if (!signal.aborted) setTotalsState({ seq, phase: 'ready', data }); }, err => {
      if (signal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setTotalsState({ seq, phase: 'error', data: null });
    });
    return () => ctrl.abort();
  }, [totalsQuerySeq, totalsRetryTick, p.client, p.scope, p.denied]);
  const setField = <K extends keyof PurchaseFilterDraft>(key: K, val: PurchaseFilterDraft[K]) => setDraft(old => ({ ...old, [key]: val }));
  const runQuery = (reset = false) => {
    const next = reset ? emptyPurchaseFilter() : draft;
    if (reset) { setDraft(next); setFilterError(''); }
    else {
      if (next.suppliers.length > FILTER_ID_LIMIT) { setFilterError(`供应商单次最多筛选 ${FILTER_ID_LIMIT} 项，请减少后再查询。`); return; }
      if (next.warehouses.length > FILTER_ID_LIMIT) { setFilterError(`仓库单次最多筛选 ${FILTER_ID_LIMIT} 项，请减少后再查询。`); return; }
      setFilterError('');
      commitRecentWarehouses({ warehouse: next.warehouses.map(w => w.id) });
    }
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    execute(next, 1, pageSize, 'filter');
  };
  const changed = JSON.stringify(draft) !== JSON.stringify(applied);
  const page = pageData?.page ?? 1, size = (pageData?.pageSize ?? pageSize) as TransferPageSize;
  const facts = transferPageFacts(page, size, pageData?.exactTotal ?? null);
  const goto = (n: number) => { if (n >= 1 && BigInt(n) <= facts.pages) { if (scrollRef.current) scrollRef.current.scrollTop = 0; execute(applied, n, size, 'page'); } };
  useLayoutEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = 0; }, [page]);
  const rows = pageData?.items ?? [];
  const [batchActive, setBatchActive] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [batchNotice, setBatchNotice] = useState('');
  const [batchBanner, setBatchBanner] = useState('');
  const [batchError, setBatchError] = useState('');
  const [approveConfirmOpen, setApproveConfirmOpen] = useState(false);
  const [approveSubmitting, setApproveSubmitting] = useState(false);
  const [approveResult, setApproveResult] = useState<{ readonly succeededCount: number; readonly failures: readonly UiBatchApproveFailureRow[] } | null>(null);
  const approveKeyRef = useRef<string | null>(null);
  useEffect(() => { setSelectedIds(new Set()); setBatchNotice(''); }, [listSeq, page, size, batchActive]);
  const eligibleRows = useMemo(() => (batchActive && !seeded ? rows.filter(r => r.status === 'DRAFT') : []), [batchActive, seeded, rows]);
  const eligibleIdSet = useMemo(() => new Set(eligibleRows.map(r => r.id)), [eligibleRows]);
  const activeIds = useMemo(() => { const s = new Set<string>(); for (const id of selectedIds) if (eligibleIdSet.has(id)) s.add(id); return s; }, [selectedIds, eligibleIdSet]);
  const selectedRows = useMemo(() => eligibleRows.filter(r => activeIds.has(r.id)), [eligibleRows, activeIds]);
  const maxSelectable = Math.min(eligibleRows.length, BATCH_LIMIT);
  const allSelected = maxSelectable > 0 && activeIds.size >= maxSelectable;
  const someSelected = activeIds.size > 0 && !allSelected;
  const batchSummaryText = useMemo(() => {
    let netQty = 0n, totalAmount = 0n;
    for (const r of selectedRows) { netQty += BigInt(r.incomingQuantity) - BigInt(r.returnQuantity); totalAmount += BigInt(r.totalAmount); }
    return `共选中 ${selectedRows.length} 张进货单，净入库 ${formatExactCount(netQty.toString())} 件，应付净额合计 ${formatExactMoney(totalAmount.toString())}。`;
  }, [selectedRows]);
  const toggleRow = (id: string) => {
    if (!eligibleIdSet.has(id) || approveSubmitting) return;
    setBatchBanner(''); setBatchError('');
    setSelectedIds(prev => {
      const next = new Set<string>(); for (const x of prev) if (eligibleIdSet.has(x)) next.add(x);
      if (next.has(id)) { next.delete(id); setBatchNotice(''); }
      else if (next.size >= BATCH_LIMIT) setBatchNotice(`单次最多选择 ${BATCH_LIMIT} 张进货单。`);
      else { next.add(id); setBatchNotice(''); }
      return next;
    });
  };
  const toggleAll = () => {
    if (maxSelectable === 0 || approveSubmitting) return;
    setBatchBanner(''); setBatchError('');
    if (allSelected) { setSelectedIds(new Set()); setBatchNotice(''); return; }
    const next = new Set<string>(); for (const r of eligibleRows) { if (next.size >= BATCH_LIMIT) break; next.add(r.id); }
    setSelectedIds(next);
    setBatchNotice(eligibleRows.length > BATCH_LIMIT ? `当前页符合条件单据超过 ${BATCH_LIMIT} 张，已勾选前 ${BATCH_LIMIT} 张。` : '');
  };
  const submitBatchApprove = async () => {
    if (approveSubmitting || selectedRows.length === 0) return;
    const snap = [...selectedRows], rowById = new Map(snap.map(r => [r.id, r]));
    const requestKey = approveKeyRef.current ?? p.newRequestKey(); approveKeyRef.current = requestKey;
    setApproveSubmitting(true); setBatchError('');
    try {
      const http = createHttpJsonQuery({ ...p.http, timeoutMs: Math.max(p.http.timeoutMs ?? 0, 120_000) }, 512 * 1024);
      const res = await http.post<BatchApproveResponse>('/purchases/batch-approve', { requestKey, items: snap.map(r => ({ id: r.id, expectedVersion: r.version })) }, p.scope.signal, value => {
        const parsed = value as Partial<BatchApproveResponse> | null;
        if (!parsed || typeof parsed.totalCount !== 'number' || typeof parsed.succeededCount !== 'number' || typeof parsed.failedCount !== 'number' || !Array.isArray(parsed.results)) throw new HttpQueryError('malformed-response', 'INVALID_BATCH_APPROVE_RESPONSE', 200);
        return parsed as BatchApproveResponse;
      });
      if (!p.scope.active) return;
      approveKeyRef.current = null; setApproveConfirmOpen(false); setBatchActive(false); setSelectedIds(new Set()); execute(applied, page, size, 'mutate');
      const failures: UiBatchApproveFailureRow[] = res.results.filter(it => it.status === 'FAILED').map(it => {
        const r = rowById.get(it.id);
        return { id: it.id, number: r?.number ?? it.id, summary: r ? `${r.supplierName} · ${r.warehouseName}` : '', message: it.message ?? '审核未通过，请打开单据核对后再试。', ...(r ? { onOpen: () => p.onOpen(r) } : {}) };
      });
      if (failures.length > 0) setApproveResult({ succeededCount: res.succeededCount, failures });
      else setBatchBanner(`已成功批量审核 ${res.succeededCount} 张进货单。`);
    } catch (err) {
      if (!p.scope.active) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) { setApproveConfirmOpen(false); p.denied(err); return; }
      setBatchError(err instanceof Error ? err.message : '批量审核未完成，请刷新后核对单据状态。'); execute(applied, page, size, 'mutate');
    } finally { if (p.scope.active) setApproveSubmitting(false); }
  };
  const supplierChoices = useMemo(() => {
    const merged = new Map<string, { id: string; name: string; code: string }>();
    for (const s of suppliers) merged.set(s.id, { id: s.id, name: s.name, code: s.code });
    for (const s of draft.suppliers) if (!merged.has(s.id)) merged.set(s.id, { id: s.id, name: s.name, code: '' });
    return [...merged.values()].map(s => buildSupplierChoice(s));
  }, [suppliers, draft.suppliers]);
  const mapById = (ids: string[], source: ReadonlyMap<string, { id: string; name: string }>, current: readonly { id: string; name: string }[]) => {
    const m = new Map<string, { id: string; name: string }>();
    for (const [id, x] of source) m.set(id, { id, name: x.name });
    for (const x of current) if (!m.has(x.id)) m.set(x.id, x);
    return ids.flatMap(id => { const hit = m.get(id); return hit ? [hit] : []; });
  };
  const renderQtyCell = (row: PurchaseSummaryDto) => {
    const inQ = BigInt(row.incomingQuantity), retQ = BigInt(row.returnQuantity);
    if (inQ > 0n && retQ > 0n) return <><span>进{transferCount(inQ.toString())}</span><span> · </span><span className="pu-neg">退{transferCount(retQ.toString())}</span></>;
    if (retQ > 0n) return <span className="pu-neg">-{transferCount(retQ.toString())}</span>;
    return transferCount(inQ.toString());
  };
  const columns: UiDataColumn<PurchaseSummaryDto>[] = [
    ...(batchActive ? [{
      key: 'select', headerClassName: 'nj-check-col', className: 'nj-check-col',
      header: <UiCheckbox aria-label="全选本页可审核进货单" checked={allSelected} indeterminate={someSelected} disabled={maxSelectable === 0 || approveSubmitting} onChange={toggleAll} />,
      render: (row: PurchaseSummaryDto) => {
        const eligible = eligibleIdSet.has(row.id);
        return <span title={!eligible ? '仅未审核单据支持批量审核' : undefined} onClick={e => e.stopPropagation()}><UiCheckbox aria-label={`选择进货单 ${row.number}`} checked={activeIds.has(row.id)} disabled={!eligible || approveSubmitting} onChange={() => toggleRow(row.id)} /></span>;
      },
    }] : []),
    { key: 'businessDate', header: '日期', className: 'nj-tabular', render: r => r.businessDate },
    { key: 'number', header: '进货单号', render: r => <UiCellLink variant="number" onClick={e => { e.stopPropagation(); p.onOpen(r); }}>{r.number}</UiCellLink> },
    { key: 'status', header: '状态', render: r => <UiDocumentStatus status={r.status} /> },
    { key: 'businessType', header: '业务类型', render: r => <span className={r.businessType === 'RETURN' ? 'pu-neg' : undefined}>{purchaseBusinessTypeLabels[r.businessType]}</span> },
    { key: 'supplier', header: '供应商', className: 'pu-col-supplier', cellTitle: r => r.supplierName, render: r => r.supplierName || '—' },
    { key: 'items', header: '商品信息', className: 'pu-col-items', render: r => <PurchaseListCategoryCellV2 summary={r.categorySummary} /> },
    { key: 'qty', header: '数量', headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', render: renderQtyCell },
    { key: 'amount', header: '应付净额', headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', render: r => <span className={r.totalAmount.startsWith('-') ? 'pu-neg' : undefined}>{formatPurchaseTableMoney(r.totalAmount)}</span> },
    { key: 'responsible', header: '负责人', render: r => r.responsibleName ?? '—' },
    { key: 'approvedBy', header: '审核人', cellTitle: r => r.approvedByName ?? '', render: r => r.approvedByName ?? '—' },
    { key: 'updatedAt', header: '最后更新', className: 'nj-tabular', render: r => (r.updatedAt ? transferUpdatedMinute(r.updatedAt) : '—') },
    { key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th', className: 'nj-sticky-action-td', render: r => <UiCellLink onClick={e => { e.stopPropagation(); p.onOpen(r); }} aria-label={`查看 ${r.number}`}>查看</UiCellLink> },
  ];
  const activeTotals = totalsQuerySeq === 0 || !pageData ? { phase: 'idle' as const, data: null }
    : pageData.exactTotal === '0' ? { phase: 'ready' as const, data: { documentCount: '0', incomingQuantity: '0', returnQuantity: '0', netQuantity: '0', totalAmount: '0' } }
      : totalsState.seq === totalsQuerySeq ? totalsState : { phase: 'loading' as const, data: null };
  const summaryNode = activeTotals.phase === 'error'
    ? <>合计暂不可用 <UiCellLink disabled={busy} onClick={() => setTotalsRetryTick(n => n + 1)}>重试</UiCellLink></>
    : activeTotals.phase === 'ready' && activeTotals.data
      ? (
        <span className="pu-list-totals">
          <span className="pu-list-totals__item" title={BigInt(activeTotals.data.incomingQuantity) > 0n && BigInt(activeTotals.data.returnQuantity) > 0n ? `进货 ${formatExactCount(activeTotals.data.incomingQuantity)} 件 · 退货 ${formatExactCount(activeTotals.data.returnQuantity)} 件` : undefined}>
            <span className="pu-list-totals__label">净入库</span>
            <strong className={`pu-list-totals__val${activeTotals.data.netQuantity.startsWith('-') ? ' pu-neg' : ''}`}>{formatExactCount(activeTotals.data.netQuantity)} 件</strong>
          </span>
          <span className="pu-list-totals__dot" aria-hidden="true">·</span>
          <span className="pu-list-totals__item">
            <span className="pu-list-totals__label">应付</span>
            <strong className={`pu-list-totals__val${activeTotals.data.totalAmount.startsWith('-') ? ' pu-neg' : ''}`}>{formatExactMoney(activeTotals.data.totalAmount)}</strong>
          </span>
        </span>
      )
      : (busy || activeTotals.phase === 'loading' ? '合计计算中…' : undefined);
  const headerActions = batchActive
    ? <><UiButton disabled={approveSubmitting} onClick={() => setBatchActive(false)}>取消</UiButton><UiButton type="primary" disabled={selectedRows.length === 0 || approveSubmitting || busy} onClick={() => { approveKeyRef.current = null; setBatchError(''); setApproveConfirmOpen(true); }}>{selectedRows.length > 0 ? `确认批量审核 (${selectedRows.length})` : '确认批量审核'}</UiButton></>
    : <><UiButton disabled={busy} onClick={() => { setBatchBanner(''); setBatchError(''); setBatchActive(true); }}>批量审核</UiButton><UiButton type="primary" onClick={p.onCreate}>+ 新增进货单</UiButton></>;
  const statusChoices = useMemo(() => documentStatusChoices(draftCount), [draftCount]);
  const businessTypeChoices = useMemo(() => (['PURCHASE', 'RETURN'] as const).map(v => ({ value: v, label: purchaseBusinessTypeLabels[v] })), []);
  const isEmptySource = Boolean(pageData && !pageData.items.length && !applied.startDate && !applied.endDate && !applied.statuses.length && !applied.suppliers.length && !applied.warehouses.length && !applied.products.length && !applied.businessTypes.length && !applied.keyword.trim());
  return (
    <UiListPage>
      <UiPageHeader title="进货单列表" actions={headerActions} />
      <UiFilterRegion aria-label="进货单筛选">
        <div inert={approveSubmitting}>
          <UiFilterBar
            expanded={more} onExpandedChange={setMore} onQuery={() => runQuery(false)} onReset={() => runQuery(true)}
            {...(changed ? { actionHint: '筛选条件已修改，点击「查询」更新列表' } : {})}
            fields={[
              { key: 'date', label: '业务日期', active: Boolean(draft.startDate || draft.endDate), render: id => <UiDateRange id={id} label="业务日期" start={draft.startDate ?? ''} end={draft.endDate ?? ''} onChange={(s, e) => setDraft(old => ({ ...old, startDate: s || null, endDate: e || null }))} /> },
              {
                key: 'products', label: '商品', active: draft.products.length > 0,
                render: id => (
                  <UiProductPicker
                    id={id} mode="single" products={remoteProducts.products} searchPage={remoteProducts.searchPage} readDetail={remoteProducts.readDetail}
                    historyKey={`nj.erp.purchase.recentProducts:${p.accountId}`} value={draft.products.map(it => it.id)}
                    onChange={ids => setField('products', ids.map(prodId => {
                      const hit = remoteProducts.cache.get(prodId), ex = draft.products.find(x => x.id === prodId);
                      return ex ?? { id: prodId, label: hit ? `${hit.styleCode} ${hit.name}`.trim() : prodId };
                    }))}
                  />
                ),
              },
              { key: 'statuses', label: '状态', active: draft.statuses.length > 0, render: id => <UiFilterSelect id={id} label="状态" choices={statusChoices} value={[...draft.statuses]} className="nj-status-select" metaTone="warning" placeholder="全部状态" onChange={next => setField('statuses', next as PurchaseStatus[])} /> },
              { key: 'suppliers', label: '供应商', active: draft.suppliers.length > 0, render: id => <UiFilterSelect id={id} label="供应商" className="pu-supplier-select" choices={supplierChoices} value={draft.suppliers.map(s => s.id)} placeholder="全部供应商" searchPlaceholder="搜索供应商名称或城市" allLabel="全部供应商" metaTone="muted" onChange={ids => { if (ids.length > FILTER_ID_LIMIT) { setFilterError(`供应商单次最多筛选 ${FILTER_ID_LIMIT} 项，已保留前 ${FILTER_ID_LIMIT} 项。`); setField('suppliers', mapById(ids.slice(0, FILTER_ID_LIMIT), supplierById, draft.suppliers)); } else { setFilterError(''); setField('suppliers', mapById(ids, supplierById, draft.suppliers)); } }} /> },
              { key: 'warehouses', label: '仓库', active: draft.warehouses.length > 0, render: id => <UiWarehousePicker {...warehouseOptions} id={id} label="仓库" {...(recentWarehouses.warehouse ? { recentIds: recentWarehouses.warehouse } : {})} valueKey="id" value={draft.warehouses.map(w => w.id)} onChange={ids => { if (ids.length > FILTER_ID_LIMIT) { setFilterError(`仓库单次最多筛选 ${FILTER_ID_LIMIT} 项，已保留前 ${FILTER_ID_LIMIT} 项。`); setField('warehouses', mapById(ids.slice(0, FILTER_ID_LIMIT), warehouseById, draft.warehouses)); } else { setFilterError(''); setField('warehouses', mapById(ids, warehouseById, draft.warehouses)); } }} /> },
            ]}
            advancedFields={[
              { key: 'keyword', label: '单号 / 商品 / 备注', active: Boolean(draft.keyword.trim()), render: id => <UiFilterInput id={id} value={draft.keyword} placeholder="输入单号、款号、商品或备注" onChange={keyword => setField('keyword', keyword)} /> },
              { key: 'businessTypes', label: '业务类型', active: draft.businessTypes.length > 0, render: id => <UiFilterSelect id={id} label="业务类型" choices={businessTypeChoices} value={[...draft.businessTypes]} placeholder="全部业务类型" allLabel="全部业务类型" onChange={next => setField('businessTypes', next as PurchaseBusinessType[])} /> },
            ]}
          />
        </div>
        {supplierError ? <UiBatchBar label="供应商" tone="primary" actions={<UiCellLink onClick={retrySuppliers}>重试加载</UiCellLink>}>供应商列表加载失败，筛选候选暂不完整。</UiBatchBar> : null}
        {warehouseError ? <UiBatchBar label="仓库列表" tone="primary" actions={<UiCellLink onClick={retryWarehouses}>重试加载</UiCellLink>}>仓库列表加载失败，筛选候选暂不完整。</UiBatchBar> : null}
        {filterError ? <UiBatchBar label="筛选提示" tone="primary" actions={<UiCellLink onClick={() => setFilterError('')}>关闭</UiCellLink>}>{filterError}</UiBatchBar> : null}
        {listError && rows.length > 0 ? <UiAlertBar tone="danger" label="查询失败" actions={<UiButton onClick={() => execute(lastAttemptRef.current.filter, lastAttemptRef.current.page, lastAttemptRef.current.pageSize)}>重试</UiButton>}>{listError}</UiAlertBar> : null}
        {batchBanner ? <UiBatchBar label="已完成" tone="success" actions={<UiCellLink onClick={() => setBatchBanner('')}>关闭</UiCellLink>}><span>{batchBanner}</span></UiBatchBar> : null}
        {batchActive ? (
          <UiBatchBar label="批量审核" tone="success" actions={<>{selectedRows.length > 0 ? <UiCellLink disabled={approveSubmitting} onClick={() => setSelectedIds(new Set())}>清空选择</UiCellLink> : null}<UiCellLink disabled={approveSubmitting} onClick={() => setBatchActive(false)}>退出</UiCellLink></>}>
            {batchNotice ? <span>{batchNotice}</span> : null}
            <span>已选 <strong>{selectedRows.length}</strong> 张{selectedRows.length > 0 ? '' : `（当前页共 ${eligibleRows.length} 张可审核）`}</span>
          </UiBatchBar>
        ) : null}
      </UiFilterRegion>
      <UiDataTable
        className="pu-list-table"
        scrollRef={scrollRef} loading={busy && !seeded} rows={rows} columns={columns} rowKey={r => r.id}
        ariaLabel={busy ? '正在读取单据' : '进货单数据列表'}
        isRowSelected={r => batchActive && activeIds.has(r.id)}
        isRowInteractive={r => batchActive && eligibleIdSet.has(r.id) && !approveSubmitting}
        {...(batchActive ? { onRowClick: (r: PurchaseSummaryDto) => toggleRow(r.id) } : {})}
        selectionTone="success"
        empty={<UiDocumentEmpty failed={Boolean(listError)} emptySource={isEmptySource} retry={() => execute(lastAttemptRef.current.filter, lastAttemptRef.current.page, lastAttemptRef.current.pageSize)} reset={() => runQuery(true)} />}
      />
      <UiPagination
        total={pageData ? Number(pageData.exactTotal) : 0} current={page} pageSize={size} pageSizes={[20, 50, 100, 200]}
        unit="张" pageSizeAriaLabel="每页进货单数量"
        totalLabel={pageData ? `共 ${transferCount(pageData.exactTotal)} 张` : '分页资料尚未读取'}
        summary={pageData ? summaryNode : undefined}
        onPageChange={goto} onPageSizeChange={next => execute(applied, 1, next as TransferPageSize, 'page')}
      />
      <UiBatchApproveModals
        confirmTitle="确认批量审核进货单"
        confirmWidth={640}
        resultWidth={760}
        numberColumnTitle="进货单号"
        numberColumnWidth={156}
        summaryColumnTitle="供应商 · 仓库"
        metricColumnTitle="应付净额"
        metricColumnWidth={112}
        showSummaryInFailures
        impactText="审核后将逐张按进货/退货明细更新对应仓库库存；单张未通过不会影响其他单据正常审核。"
        confirmOpen={approveConfirmOpen} submitting={approveSubmitting} error={batchError} summaryText={batchSummaryText}
        items={selectedRows.map(r => ({ id: r.id, number: r.number, summary: `${r.supplierName} · ${r.warehouseName}`, metric: formatExactMoney(r.totalAmount), negative: r.totalAmount.startsWith('-') }))}
        result={approveResult} onCancelConfirm={() => setApproveConfirmOpen(false)} onConfirm={() => void submitBatchApprove()} onCloseResult={() => setApproveResult(null)}
      />
    </UiListPage>
  );
}
