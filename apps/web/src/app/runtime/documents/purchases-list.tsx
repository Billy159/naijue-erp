import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReadScope } from '../../../loading/read-scope.ts';
import {
  emptyPurchaseFilter, purchaseBusinessTypeLabels, purchaseStatusLabels,
  type PurchaseBusinessType, type PurchaseFilterDraft, type PurchaseListPageDto, type PurchaseStatus,
  type PurchaseSummaryDto, type PurchaseSupplierCandidateDto, type PurchaseTotalsDto,
} from '../../../purchases/contracts.ts';
import type { PurchaseHttpClient } from '../../../purchases/http-client.ts';
import type { TransferWarehouseReference } from '../../../../../../packages/application/src/transfer-query-ports.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import { BatchApproveDialogs, BatchSelectHeaderCell, BatchSelectRowCell, BatchStatusBar, disabledReasonForDocument, useBatchApproveController } from './batch-approve-ui.tsx';
import { transferCount, transferUpdatedMinute } from '../../../transfers/format.ts';
import { candidateQuery, CandidateScrollStatus, useCandidateScroll } from '../common/ui/candidate-scroll.tsx';
import type { InventoryReader, Selection } from '../../../inventory/contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import { CandidateSelect } from '../inventory/candidates.tsx';
import { ExpandCaret } from '../common/ui/expand-caret.tsx';
import { Pagination } from '../common/ui/pagination.tsx';
import { FullCategoryTags } from './category-tags.tsx';
import { documentDateOrderMessage } from '../../../documents/date-order-message.ts';
import { formatExactCount, formatExactMoney } from '../../../documents/document-list-totals.tsx';
import { SourceDate, SourceMulti } from './source-controls.tsx';

export interface PurchaseListViewState {
  draft: PurchaseFilterDraft;
  applied: PurchaseFilterDraft;
  more: boolean;
  scrollTop: number;
  scrollLeft: number;
  page: number;
  pageSize: 20 | 50 | 100 | 200;
  reload: boolean;
}

export function newPurchaseListViewState(): PurchaseListViewState {
  return {
    draft: emptyPurchaseFilter(),
    applied: emptyPurchaseFilter(),
    more: false,
    scrollTop: 0,
    scrollLeft: 0,
    page: 1,
    pageSize: 20,
    reload: true,
  };
}

function SupplierFilter(p: {
  resetKey: number;
  scope: ReadScope;
  client: PurchaseHttpClient;
  selected: readonly { readonly id: string; readonly name: string }[];
  change: (items: readonly { readonly id: string; readonly name: string }[]) => void;
  denied: (error: HttpQueryError) => void;
}) {
  const query = useMemo(
    () => candidateQuery(p.scope, async read => {
      const res = await p.client.readSuppliers(read.parameters.search, read.parameters.page, 20, read.signal);
      return { page: read.parameters.page, items: res.items, total: res.total };
    }),
    [p.scope, p.client],
  );
  const { state, data, run, next, retry } = useCandidateScroll(query);
  const resetEpoch = useRef(p.resetKey);
  const selectedRef = useRef(p.selected);
  resetEpoch.current = p.resetKey;
  selectedRef.current = p.selected;
  useEffect(() => { query.cancel(); }, [query, p.resetKey]);
  useEffect(() => {
    if (state.error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(state.error.kind)) p.denied(state.error);
  }, [state.error]);
  const cache = useRef<readonly PurchaseSupplierCandidateDto[]>([]);
  useEffect(() => {
    if (data?.items.length) cache.current = [...new Map([...cache.current, ...data.items].map(row => [row.id, row])).values()];
  }, [data]);
  const totalCount = data?.total !== undefined && Number.isSafeInteger(data.total) ? data.total : null;
  const loadAllMatches = async (term: string, abortSignal: AbortSignal, mode: 'select' | 'deselect') => {
    const epoch = p.resetKey;
    const signal = AbortSignal.any([p.scope.signal, abortSignal]);
    const current = () => !signal.aborted && p.scope.active && resetEpoch.current === epoch;
    const all: PurchaseSupplierCandidateDto[] = [];
    const mergedIds = new Set(selectedRef.current.map(row => row.id));
    let total: number | null = null;
    try {
      for (let page = 1; ; page++) {
        if (!current()) throw new DOMException('已取消', 'AbortError');
        const pageData = await p.client.readSuppliers(term, page, 20, signal);
        if (!current()) throw new DOMException('已取消', 'AbortError');
        if (total !== null && total !== pageData.total) throw Error('供应商筛选项已更新，请重新搜索。');
        total = pageData.total;
        all.push(...pageData.items);
        if (mode === 'select') {
          for (const row of pageData.items) mergedIds.add(row.id);
          if (mergedIds.size > 100) throw Error('最多100项，当前选择已保留。');
        }
        if (page * 20 >= total || pageData.items.length === 0) {
          cache.current = [...new Map([...cache.current, ...all].map(row => [row.id, row])).values()];
          return all.map(row => ({ id: row.id, label: row.name }));
        }
      }
    } catch (error) {
      if (current() && error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(error.kind)) p.denied(error);
      throw error;
    }
  };
  return (
    <SourceMulti
      resetKey={p.resetKey}
      loadAllMatches={loadAllMatches}
      totalCount={totalCount}
      maxSelections={100}
      allLabel="全部供应商"
      searchPlaceholder="搜索供应商名称…"
      countUnit="家供应商"
      summaryUnit="家"
      label="供应商"
      selected={p.selected.map(row => ({ id: row.id, label: row.name }))}
      items={(data?.items ?? []).map(row => ({ id: row.id, label: row.name }))}
      change={items => {
        const known = new Map([...cache.current, ...p.selected, ...(data?.items ?? [])].map(row => [row.id, row.name]));
        p.change(items.map(item => ({ id: item.id, name: known.get(item.id) ?? item.label })));
      }}
      open={() => run()}
      close={() => query.cancel()}
      search={search => run(search)}
      next={next}
      loading={state.phase === 'loading'}
      footer={
        <>
          {state.phase === 'success' && data?.total === 0 && <div className="inv-filter-empty">没有匹配的供应商</div>}
          <CandidateScrollStatus hasRows={!!data?.items.length} phase={state.phase} message="候选读取失败" retry={retry} />
        </>
      }
    />
  );
}

function WarehouseFilter(p: {
  resetKey: number;
  scope: ReadScope;
  client: PurchaseHttpClient;
  selected: readonly { readonly id: string; readonly name: string }[];
  change: (items: readonly { readonly id: string; readonly name: string }[]) => void;
  denied: (error: HttpQueryError) => void;
}) {
  const query = useMemo(
    () => candidateQuery(p.scope, read => p.client.readWarehouses(read.parameters.search, read.parameters.page, 20, read.signal)),
    [p.scope, p.client],
  );
  const { state, data, run, next, retry } = useCandidateScroll(query);
  const resetEpoch = useRef(p.resetKey);
  const selectedRef = useRef(p.selected);
  resetEpoch.current = p.resetKey;
  selectedRef.current = p.selected;
  useEffect(() => { query.cancel(); }, [query, p.resetKey]);
  useEffect(() => {
    if (state.error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(state.error.kind)) p.denied(state.error);
  }, [state.error]);
  const cache = useRef<readonly TransferWarehouseReference[]>([]);
  useEffect(() => {
    if (data?.items.length) cache.current = [...new Map([...cache.current, ...data.items].map(row => [row.id, row])).values()];
  }, [data]);
  const parsedTotal = data?.exactTotal !== undefined ? Number(data.exactTotal) : null;
  const totalCount = parsedTotal !== null && Number.isSafeInteger(parsedTotal) ? parsedTotal : null;
  const loadAllMatches = async (term: string, abortSignal: AbortSignal, mode: 'select' | 'deselect') => {
    const epoch = p.resetKey;
    const signal = AbortSignal.any([p.scope.signal, abortSignal]);
    const current = () => !signal.aborted && p.scope.active && resetEpoch.current === epoch;
    const all: TransferWarehouseReference[] = [];
    const mergedIds = new Set(selectedRef.current.map(row => row.id));
    let total: string | null = null;
    try {
      for (let page = 1; ; page++) {
        if (!current()) throw new DOMException('已取消', 'AbortError');
        const pageData = await p.client.readWarehouses(term, page, 20, signal);
        if (!current()) throw new DOMException('已取消', 'AbortError');
        if (total !== null && total !== pageData.exactTotal) throw Error('仓库筛选项已更新，请重新搜索。');
        total = pageData.exactTotal;
        all.push(...pageData.items);
        if (mode === 'select') {
          for (const row of pageData.items) mergedIds.add(row.id);
          if (mergedIds.size > 100) throw Error('最多100项，当前选择已保留。');
        }
        if (BigInt(page) * 20n >= BigInt(total) || pageData.items.length === 0) {
          cache.current = [...new Map([...cache.current, ...all].map(row => [row.id, row])).values()];
          return all.map(row => ({ id: row.id, label: row.name }));
        }
      }
    } catch (error) {
      if (current() && error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(error.kind)) p.denied(error);
      throw error;
    }
  };
  return (
    <SourceMulti
      resetKey={p.resetKey}
      loadAllMatches={loadAllMatches}
      totalCount={totalCount}
      maxSelections={100}
      allLabel="全部仓库"
      searchPlaceholder="搜索仓库名称…"
      countUnit="个仓库"
      summaryUnit="仓"
      label="仓库"
      selected={p.selected.map(row => ({ id: row.id, label: row.name }))}
      items={(data?.items ?? []).map(row => ({ id: row.id, label: row.name }))}
      change={items => {
        const known = new Map([...cache.current, ...p.selected, ...(data?.items ?? [])].map(row => [row.id, row.name]));
        p.change(items.map(item => ({ id: item.id, name: known.get(item.id) ?? item.label })));
      }}
      open={() => run()}
      close={() => query.cancel()}
      search={search => run(search)}
      next={next}
      loading={state.phase === 'loading'}
      footer={
        <>
          {state.phase === 'success' && data?.exactTotal === '0' && <div className="inv-filter-empty">没有匹配的仓库</div>}
          <CandidateScrollStatus hasRows={!!data?.items.length} phase={state.phase} message="候选读取失败" retry={retry} />
        </>
      }
    />
  );
}

export function PurchasesList(p: {
  scope: ReadScope;
  client: PurchaseHttpClient;
  view: PurchaseListViewState;
  batchApprove?: { readonly http: HttpQueryOptions; readonly newRequestKey: () => string; readonly notify?: (msg: string) => void };
  productSearch?: { readonly reader: InventoryReader; readonly productReader: ProductReadOnlyReader; readonly notify?: (msg: string) => void };
  create: () => void;
  open: (row: PurchaseSummaryDto) => void;
  denied: (error: HttpQueryError) => void;
}) {
  const [draft, setDraft] = useState<PurchaseFilterDraft>(() => structuredClone(p.view.draft));
  const [applied, setApplied] = useState<PurchaseFilterDraft>(() => structuredClone(p.view.applied));
  const [more, setMore] = useState(p.view.more);
  const [resetEpoch, setResetEpoch] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pageData, setPageData] = useState<PurchaseListPageDto | null>(null);
  const [listSeq, setListSeq] = useState(0);
  const [totalsState, setTotalsState] = useState<{ readonly seq: number; readonly phase: 'idle' | 'loading' | 'ready' | 'error'; readonly data: PurchaseTotalsDto | null }>({ seq: 0, phase: 'idle', data: null });
  const [totalsRetryTick, setTotalsRetryTick] = useState(0);
  const reqCtrl = useRef<AbortController | null>(null);
  const lastAttemptRef = useRef<{ filter: PurchaseFilterDraft; page: number; pageSize: 20 | 50 | 100 | 200 }>({
    filter: structuredClone(p.view.applied), page: p.view.page, pageSize: p.view.pageSize,
  });
  const scroll = useRef<HTMLDivElement>(null);

  useEffect(() => { p.view.draft = draft; p.view.more = more; }, [draft, more, p.view]);
  useLayoutEffect(() => {
    if (scroll.current) {
      scroll.current.scrollTop = p.view.scrollTop;
      scroll.current.scrollLeft = p.view.scrollLeft;
    }
  }, []);

  useEffect(() => {
    if (listSeq === 0 || !pageData || pageData.exactTotal === '0') return;
    const seq = listSeq;
    const tCtrl = new AbortController();
    const tSignal = AbortSignal.any([p.scope.signal, tCtrl.signal]);
    setTotalsState({ seq, phase: 'loading', data: null });
    void p.client.readTotals(applied, tSignal).then(totRes => {
      if (tSignal.aborted) return;
      setTotalsState({ seq, phase: 'ready', data: totRes });
    }, err => {
      if (tSignal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setTotalsState({ seq, phase: 'error', data: null });
    });
    return () => { tCtrl.abort(); };
  }, [applied, listSeq, totalsRetryTick, p.scope, p.client]);

  const execute = (filter: PurchaseFilterDraft, page: number, pageSize: 20 | 50 | 100 | 200) => {
    const dateErr = documentDateOrderMessage(filter.startDate ?? '', filter.endDate ?? '');
    if (dateErr) { setError(dateErr); return; }
    reqCtrl.current?.abort();
    const ctrl = new AbortController();
    reqCtrl.current = ctrl;
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setBusy(true); setError('');
    const snap = structuredClone(filter);
    lastAttemptRef.current = { filter: snap, page, pageSize };
    void p.client.readList(snap, page, pageSize, signal)
      .then(listRes => {
        if (signal.aborted) return;
        p.view.applied = snap; p.view.page = page; p.view.pageSize = pageSize; p.view.reload = false;
        setApplied(snap); setPageData(listRes); setListSeq(s => s + 1);
      }, err => {
        if (signal.aborted) return;
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
        else setError('进货单读取失败。');
      }).finally(() => { if (reqCtrl.current === ctrl) { reqCtrl.current = null; setBusy(false); } });
  };

  useEffect(() => {
    execute(p.view.applied, p.view.page, p.view.pageSize);
    return () => { reqCtrl.current?.abort(); reqCtrl.current = null; };
  }, [p.scope]);

  const set = <K extends keyof PurchaseFilterDraft>(key: K, val: PurchaseFilterDraft[K]) => setDraft(old => ({ ...old, [key]: val }));
  const changed = JSON.stringify(draft) !== JSON.stringify(applied);
  const moreCount = Number(Boolean(draft.keyword.trim())) + Number(draft.businessTypes.length > 0);
  const onReset = () => {
    const empty = emptyPurchaseFilter();
    setDraft(empty); setResetEpoch(v => v + 1);
    p.view.scrollTop = 0; p.view.scrollLeft = 0;
    execute(empty, 1, p.view.pageSize);
  };
  const renderQtyCell = (row: PurchaseSummaryDto) => {
    const inQ = BigInt(row.incomingQuantity), retQ = BigInt(row.returnQuantity);
    if (inQ > 0n && retQ > 0n) return <><span>进{transferCount(inQ.toString())}</span> · <span className="purchase-neg">退{transferCount(retQ.toString())}</span></>;
    if (retQ > 0n) return <span className="purchase-neg">-{transferCount(retQ.toString())}</span>;
    return transferCount(inQ.toString());
  };

  const totalCount = BigInt(pageData?.exactTotal ?? '0');
  const batchEnabled = !!p.batchApprove;
  const batch = useBatchApproveController<PurchaseSummaryDto>({
    enabled: batchEnabled, ...(p.batchApprove ? { http: p.batchApprove.http, newRequestKey: p.batchApprove.newRequestKey, ...(p.batchApprove.notify ? { onNotify: p.batchApprove.notify } : {}) } : {}),
    path: '/purchases/batch-approve', docLabel: '进货单', signal: p.scope.signal, isActive: () => p.scope.active,
    rows: pageData?.items ?? [], resetKey: `${listSeq}:${pageData?.page ?? 1}:${pageData?.pageSize ?? p.view.pageSize}`,
    getId: r => r.id, getVersion: r => r.version, getNumber: r => r.number, getSummary: r => `${r.supplierName} · ${r.warehouseName}`,
    getMetric: r => formatExactMoney(r.totalAmount), isEligible: r => r.status === 'DRAFT',
    onRefresh: () => execute(applied, pageData?.page ?? p.view.page, (pageData?.pageSize as 20 | 50 | 100 | 200 | undefined) ?? p.view.pageSize),
    onOpenRow: p.open, onAccessFailure: p.denied,
  });
  const batchSummaryText = useMemo(() => {
    let netQty = 0n, totalAmount = 0n;
    for (const r of batch.selectedRows) { netQty += BigInt(r.incomingQuantity) - BigInt(r.returnQuantity); totalAmount += BigInt(r.totalAmount); }
    return `共 ${batch.selectedRows.length} 张进货单，净入库 ${formatExactCount(netQty.toString())} 件，应付净额合计 ${formatExactMoney(totalAmount.toString())}。`;
  }, [batch.selectedRows]);
  const activeTotals = listSeq === 0 || !pageData
    ? { phase: 'idle' as const, data: null }
    : pageData.exactTotal === '0'
      ? { phase: 'ready' as const, data: { documentCount: '0', incomingQuantity: '0', returnQuantity: '0', netQuantity: '0', totalAmount: '0' } }
      : totalsState.seq === listSeq
        ? totalsState
        : { phase: 'loading' as const, data: null };
  const summaryNode = activeTotals.phase === 'error'
    ? <>合计暂不可用 <button type="button" className="btn tc-link" disabled={busy} onClick={() => setTotalsRetryTick(n => n + 1)}>重试</button></>
    : activeTotals.phase === 'ready' && activeTotals.data
      ? BigInt(activeTotals.data.returnQuantity) > 0n
        ? `合计：进货 ${formatExactCount(activeTotals.data.incomingQuantity)} 件，退货 ${formatExactCount(activeTotals.data.returnQuantity)} 件，净入库 ${formatExactCount(activeTotals.data.netQuantity)} 件，金额 ${formatExactMoney(activeTotals.data.totalAmount)}`
        : `合计：数量 ${formatExactCount(activeTotals.data.netQuantity)} 件，金额 ${formatExactMoney(activeTotals.data.totalAmount)}`
      : (busy || activeTotals.phase === 'loading' ? '合计计算中…' : null);

  return (
    <section className="tc-workbench tc-list" data-document-list="purchase">
      <div className="tc-head">
        <h1>进货单列表</h1>
        <div className="actions">
          {batchEnabled && (batch.active ? (<><button className="btn" type="button" disabled={batch.submitting} onClick={batch.exit}>取消</button><button className="btn primary" type="button" disabled={batch.selectedRows.length === 0 || batch.submitting || busy} onClick={batch.openConfirm}>{batch.selectedRows.length > 0 ? `确认批量审核 (${batch.selectedRows.length})` : '确认批量审核'}</button></>) : (<button className="btn" type="button" disabled={batch.submitting || busy} onClick={batch.enter}>批量审核</button>))}
          {!batch.active && <button className="btn primary" type="button" onClick={p.create}>新增进货单</button>}
        </div>
      </div>
      <form id="tc-list-filter" className="tc-filters tc-filters-two-row" onSubmit={e => e.preventDefault()}>
        <div className="tc-filter-row tc-filter-primary">
          <label className="tc-date-field">
            <span>开始日期</span>
            <span className="tc-arco-date-host">
              <SourceDate label="开始日期" value={draft.startDate ?? ''} change={v => set('startDate', v || null)} />
            </span>
          </label>
          <label className="tc-date-field">
            <span>结束日期</span>
            <span className="tc-arco-date-host">
              <SourceDate label="结束日期" value={draft.endDate ?? ''} change={v => set('endDate', v || null)} />
            </span>
          </label>
          <label className="tc-status-field">
            <span>状态</span>
            <SourceMulti
              resetKey={resetEpoch}
              label="状态"
              selected={draft.statuses.map(id => ({ id, label: purchaseStatusLabels[id] }))}
              items={(['DRAFT', 'APPROVED', 'VOID'] as const).map(id => ({ id, label: purchaseStatusLabels[id] }))}
              change={items => set('statuses', items.map(i => i.id as PurchaseStatus))}
            />
          </label>
          <label>
            <span>供应商</span>
            <SupplierFilter resetKey={resetEpoch} scope={p.scope} client={p.client} selected={draft.suppliers} change={value => set('suppliers', value)} denied={p.denied} />
          </label>
          <label>
            <span>仓库</span>
            <WarehouseFilter resetKey={resetEpoch} scope={p.scope} client={p.client} selected={draft.warehouses} change={value => set('warehouses', value)} denied={p.denied} />
          </label>
          {p.productSearch && <label className="tc-product-field"><span title="商品款号/名称/系统货号">商品款号/名称/系统货号</span><CandidateSelect kind="product" includeDisabled popupPosition="br" selectId="purchase-product-select" intentRevision={resetEpoch} value={draft.products} categoryIds={[]} scope={p.scope} reader={p.productSearch.reader} productReader={p.productSearch.productReader} {...(p.productSearch.notify ? { notify: p.productSearch.notify } : {})} onChange={(items: readonly Selection[] | null) => set('products', items ? [...items] : [])} onAccessFailure={p.denied} /></label>}
          <div className="tc-filter-actions">
            <button
              type="button"
              className="btn tc-filter-toggle"
              aria-expanded={more}
              aria-controls="tc-extra-filters"
              onClick={() => setMore(v => !v)}
            >
              <span className="iw-filter-icon" aria-hidden>☷</span>
              <span>{more ? '收起筛选' : '高级筛选'}</span>
              {moreCount > 0 && <span className="iw-filter-count">{moreCount}</span>}
              <ExpandCaret direction={more ? 'up' : 'down'} />
            </button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => { p.view.scrollTop = 0; execute(draft, 1, p.view.pageSize); }}>查询</button>
            <button type="button" className="btn" onClick={onReset}>重置</button>
          </div>
        </div>
        {more && (
          <div className="tc-filter-row tc-filter-secondary" id="tc-extra-filters">
            <label className="tc-number-field">
              <span>单号 / 商品 / 备注</span>
              <input
                name="q"
                aria-label="单号商品或备注"
                autoComplete="off"
                placeholder="输入单号、款号、商品或备注"
                value={draft.keyword}
                onChange={e => set('keyword', e.target.value)}
              />
            </label>
            <label className="tc-status-field">
              <span>业务类型</span>
              <SourceMulti
                resetKey={resetEpoch}
                allLabel="全部业务类型"
                label="业务类型"
                selected={draft.businessTypes.map(id => ({ id, label: purchaseBusinessTypeLabels[id] }))}
                items={(['PURCHASE', 'RETURN'] as const).map(id => ({ id, label: purchaseBusinessTypeLabels[id] }))}
                change={items => set('businessTypes', items.map(i => i.id as PurchaseBusinessType))}
              />
            </label>
          </div>
        )}
      </form>
      <div className="tc-note-bar">
        <p className="ui-query-note" role="status" data-pending={changed}>
          {busy ? '正在读取进货单…' : changed ? '条件已修改，点击“查询”更新结果。' : '修改条件后点击“查询”；“重置”恢复全部结果。'}
        </p>
        {batchEnabled && <BatchStatusBar active={batch.active} banner={batch.banner} limitNotice={batch.limitNotice} selectedCount={batch.selectedRows.length} eligibleCount={batch.eligibleCount} onClear={batch.clear} onExit={batch.exit} />}
      </div>
      <div
        className="tc-list-scroll"
        aria-busy={busy}
        ref={scroll}
        onScroll={event => {
          p.view.scrollTop = event.currentTarget.scrollTop;
          p.view.scrollLeft = event.currentTarget.scrollLeft;
        }}
      >
        {error && (
          <p className="tc-empty" role="alert">
            {error} <button type="button" className="btn" onClick={() => execute(lastAttemptRef.current.filter, lastAttemptRef.current.page, lastAttemptRef.current.pageSize)}>重试</button>
          </p>
        )}
        {pageData ? (
          <>
            <table className={batchEnabled && batch.active ? 'tc-has-batch-check' : undefined}>
              <thead>
                <tr>
                  {batchEnabled && batch.active && <BatchSelectHeaderCell eligibleCount={batch.eligibleCount} allSelected={batch.allEligibleSelected} someSelected={batch.someSelected} disabled={busy || batch.submitting} onToggleAll={batch.toggleAll} />}
                  {['日期', '进货单号', '状态', '业务类型', '供应商', '仓库', '商品信息', '数量', '应付净额', '负责人', '最后更新', '操作'].map(label => (
                    <th key={label} className={label === '操作' ? 'ui-action-cell' : (label === '数量' || label === '应付净额') ? 'tc-num' : undefined}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pageData.items.map(row => {
                  const eligible = batchEnabled && row.status === 'DRAFT';
                  const selected = batch.active && eligible && batch.selectedIds.has(row.id);
                  const disabledReason = disabledReasonForDocument(row.status, false, true);
                  return (
                  <tr key={row.id} className={selected ? 'tc-row-selected' : undefined}>
                    {batchEnabled && batch.active && <BatchSelectRowCell number={row.number} eligible={eligible} checked={selected} {...(disabledReason ? { disabledReason } : {})} submitting={batch.submitting} onToggle={() => batch.toggleRow(row.id)} />}
                    <td>{row.businessDate}</td>
                    <td><button type="button" className="btn tc-link" onClick={() => p.open(row)}>{row.number}</button></td>
                    <td>
                      <span
                        data-document-status={row.status === 'APPROVED' ? 'effective' : row.status === 'VOID' ? 'void' : 'pending'}
                        className={'tc-state-tag ' + ({ DRAFT: 'tc-state-draft', APPROVED: 'tc-state-audited', VOID: 'tc-state-deleted' }[row.status])}
                      >
                        {purchaseStatusLabels[row.status]}
                      </span>
                    </td>
                    <td>{purchaseBusinessTypeLabels[row.businessType]}</td>
                    <td title={row.supplierName}>{row.supplierName}</td>
                    <td title={row.warehouseName}>{row.warehouseName}</td>
                    <td>{row.categorySummary && row.categorySummary.items.length > 0 ? <FullCategoryTags summary={row.categorySummary} /> : '—'}</td>
                    <td className="tc-num">{renderQtyCell(row)}</td>
                    <td className={'tc-num' + (row.totalAmount.startsWith('-') ? ' purchase-neg' : '')}>{formatExactMoney(row.totalAmount)}</td>
                    <td title={row.responsibleName ?? ''}>{row.responsibleName ?? '—'}</td>
                    <td>{row.updatedAt ? transferUpdatedMinute(row.updatedAt) : '—'}</td>
                    <td className="ui-action-cell"><button type="button" className="btn tc-link" onClick={() => p.open(row)}>查看</button></td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
            {!pageData.items.length && <div className="tc-empty">没有符合条件的进货单</div>}
          </>
        ) : !busy && !error && <div className="tc-empty">列表资料尚未读取</div>}
      </div>
      <div className="tc-foot tc-list-pagination">
        {pageData ? (
          <Pagination
            documentNavigation
            documentNavigationLabel="进货单列表分页"
            unit="张"
            pageSizes={[20, 50, 100, 200]}
            selectLabel="每页进货单数量"
            className="tc-document-pagination"
            page={pageData.page}
            size={pageData.pageSize as 20 | 50 | 100 | 200}
            total={totalCount}
            busy={busy}
            summary={summaryNode}
            change={nextPage => { p.view.scrollTop = 0; execute(applied, nextPage, p.view.pageSize); }}
            sizeChange={nextSize => { p.view.scrollTop = 0; execute(applied, 1, nextSize as 20 | 50 | 100 | 200); }}
          />
        ) : <span>分页资料尚未读取</span>}
      </div>
      <BatchApproveDialogs docLabel="进货单" variant="transfer" summaryText={batchSummaryText} impactText="审核后将逐张按进货/退货明细更新对应仓库库存；单张未通过不会影响其他单据正常审核。"
        confirmOpen={batch.confirmOpen} submitting={batch.submitting} error={batch.error} items={batch.previewItems} result={batch.result}
        onCancelConfirm={batch.closeConfirm} onConfirm={() => void batch.submit()} onCloseResult={batch.closeResult} />
    </section>
  );
}
