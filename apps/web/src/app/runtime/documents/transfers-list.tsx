import type { InventoryReader, Selection } from '../../../inventory/contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import { documentDateOrderMessage } from './date-order-message.ts';
import { useTransferCategoryPopover } from './transfer-category-popover.tsx';
import { renderTransferTotalsSummary, useDocumentListTotals } from './document-list-totals.tsx';
import { useState, useEffect, useLayoutEffect, useRef, useMemo, useSyncExternalStore } from 'react';
import type { ReplicaTransferSession } from './transfers-session.ts';
import { documentRowKey, type NormalTransferRow } from './normal-list-reader.ts';
import { emptyTransferFilter, type TransferFilterDraft, type TransferWarehouse, type TransferListQuery } from '../../../transfers/contracts.ts';
import { transferParameters } from '../../../transfers/model.ts';
import { transferPageFacts, transferCount, transferUpdatedMinute, type TransferPageSize } from '../../../transfers/format.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import { BatchApproveDialogs, disabledReasonForDocument, useBatchApproveController } from './batch-approve-ui.tsx';
import type { TransferListViewState } from './transfers-list-state.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import { createProductFullPageHttpReader } from '../../../products/product-page-http-reader.ts';
import { assertTransferDetailsUnchanged, createTransferYintaiWorkbook, runConcurrent, triggerXlsxDownload } from '../../../transfers/yintai-export.ts';
import {
  documentStatusChoices,
  UiBatchBar,
  UiButton,
  UiCellLink,
  UiCheckbox,
  UiDataTable,
  UiDateRange,
  UiDocumentEmpty,
  UiDocumentStatus,
  UiFilterBar,
  UiFilterInput,
  UiFilterRegion,
  UiFilterSelect,
  UiListPage,
  UiPageHeader,
  UiPagination,
  UiProductPicker,
  UiWarehousePicker,
  useWarehouseHistory,
  type UiDataColumn,
} from '../ui-assets/index.ts';
import { useUiAssetsStyle } from '../ui-assets/use-ui-assets-style.ts';
import { useRemoteProductSearch, useTransferWarehouses } from './transfers-v2-adapters.ts';

export { newTransferListViewState } from './transfers-list-state.ts';
export type { TransferListViewState } from './transfers-list-state.ts';

const BATCH_EXPORT_MAX_ITEMS = 50;

export function checkedWarehouseSelection(items: readonly { readonly id: string }[], known: readonly TransferWarehouse[]): readonly TransferWarehouse[] {
  const rows = new Map<string, TransferWarehouse>(known.map(row => [row.id, row])), seen = new Set<string>();
  return items.map(item => {
    const row = rows.get(item.id);
    if (!row || seen.has(item.id)) throw new Error('完整仓库筛选项未取得，原选择已保留。');
    seen.add(item.id);
    return row;
  });
}

export function TransfersList(p: {
  session: ReplicaTransferSession;
  view: TransferListViewState;
  hallId?: string | null;
  canCreate: boolean;
  batchApprove?: { readonly http: HttpQueryOptions; readonly newRequestKey: () => string; readonly canApproveRow: (row: NormalTransferRow) => boolean };
  productSearch?: { readonly reader: InventoryReader; readonly productReader: ProductReadOnlyReader; readonly notify?: (message: string) => void };
  yintaiExport?: { readonly http: HttpQueryOptions };
  open: (row: NormalTransferRow) => void;
  create?: () => void;
  denied: (error: HttpQueryError) => void;
}) {
  useUiAssetsStyle();

  const query = p.session.list;
  const state = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot);
  const data = state.success?.data;
  const busy = state.phase === 'loading';
  const [draft, setDraft] = useState(p.view.draft);
  const [applied, setApplied] = useState(p.view.applied);
  const [more, setMore] = useState(p.view.more);
  const [error, setError] = useState('');
  const [draftCount, setDraftCount] = useState<number | undefined>(undefined);
  const scroll = useRef<HTMLDivElement>(null);

  useEffect(() => { p.view.draft = draft; p.view.more = more; }, [draft, more]);

  const { byId: warehouseById, warehouseOptions } = useTransferWarehouses({
    reader: p.session.references,
    scope: p.session.scope,
    hallId: p.hallId ?? null,
    denied: p.denied,
  });
  const { recent: recentWarehouses, commit: commitRecentWarehouses } = useWarehouseHistory(
    `nj.erp.transfer.recentWarehouses:${warehouseOptions.employeeWarehouseId || 'none'}`,
  );

  const remoteProducts = p.productSearch
    ? useRemoteProductSearch({
        inventoryReader: p.productSearch.reader,
        productReader: p.productSearch.productReader,
        scope: p.session.scope,
        selected: draft.products ?? [],
        denied: p.denied,
      })
    : null;

  const execute = (parameters: TransferListQuery, chosen: TransferFilterDraft) => {
    const snapshot = structuredClone(chosen);
    void query.run(parameters);
    const request = query.getSnapshot().request;
    if (request) p.view.requested = { sequence: request.sequence, draft: snapshot };
  };

  useEffect(() => {
    const success = state.success, requested = p.view.requested;
    if (success) {
      p.view.size = success.parameters.pageSize as TransferPageSize;
      if (requested?.sequence === success.sequence) {
        p.view.applied = requested.draft;
        setApplied(requested.draft);
      }
    }
  }, [state.success]);

  useEffect(() => {
    if (state.phase === 'idle' || p.view.reload || p.session.needsListRefresh) {
      p.view.reload = false;
      execute(transferParameters(p.view.applied, p.view.size), p.view.applied);
    }
    return () => query.cancel();
  }, [query]);

  // Fetch global pending-review count (DRAFT) via ordinary totals endpoint so 状态 dropdown displays 全库 N 张
  const listReadRevision = data && 'readRevision' in data ? data.readRevision : null;
  useEffect(() => {
    if (!p.session.scope.active || !listReadRevision) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.session.scope.signal, ctrl.signal]);
    void p.session.readTotals({
      parameters: {
        filter: { startDate: null, endDate: null, statuses: ['DRAFT'], fromWarehouseIds: [], toWarehouseIds: [], number: null },
        expectedRevision: listReadRevision,
      },
      signal,
      identity: p.session.scope.identity,
      routeInstanceId: p.session.scope.routeInstanceId,
      entityId: null,
    }).then(res => {
      if (signal.aborted) return;
      const n = Number(res.exactTotal);
      if (Number.isSafeInteger(n) && n >= 0) setDraftCount(n);
    }).catch(() => {});
    return () => ctrl.abort();
  }, [p.session, listReadRevision, state.success?.sequence]);

  useEffect(() => {
    if (state.error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(state.error.kind)) p.denied(state.error);
  }, [state.error]);

  useLayoutEffect(() => {
    if (scroll.current) {
      scroll.current.scrollTop = p.view.scrollTop;
      scroll.current.scrollLeft = p.view.scrollLeft;
    }
  }, []);

  const categories = useTransferCategoryPopover(p.session, state.request, p.denied);
  const set = <K extends keyof TransferFilterDraft>(key: K, value: TransferFilterDraft[K]) => setDraft(old => ({ ...old, [key]: value }));
  const size = (state.success?.parameters.pageSize ?? p.view.size) as TransferPageSize;

  const run = (reset = false) => {
    try {
      const next = reset ? emptyTransferFilter() : draft;
      const parameters = transferParameters(next, size);
      if (reset) {
        setDraft(next);
      } else {
        commitRecentWarehouses({
          from: next.from.map(w => w.id),
          to: next.to.map(w => w.id),
        });
      }
      setError('');
      p.view.scrollTop = 0;
      execute(parameters, next);
    } catch {
      setError(documentDateOrderMessage(draft.startDate, draft.endDate) ?? '请检查查询条件和日期。');
    }
  };

  const changed = JSON.stringify(draft) !== JSON.stringify(applied);
  const page = data?.page ?? 1;
  const facts = transferPageFacts(page, size, data?.exactTotal ?? null);
  const goto = (n: number) => {
    if (state.success && n >= 1 && BigInt(n) <= facts.pages) {
      p.view.scrollTop = 0;
      execute({ ...state.success.parameters, page: n }, p.view.applied);
    }
  };

  const batchEnabled = !!p.batchApprove;
  const listResetKey = `${state.success?.sequence ?? 0}:${page}:${size}`;
  const batch = useBatchApproveController<NormalTransferRow>({
    enabled: batchEnabled,
    ...(p.batchApprove ? { http: p.batchApprove.http, newRequestKey: p.batchApprove.newRequestKey } : {}),
    path: '/transfers/batch-approve',
    docLabel: '调拨单',
    signal: p.session.scope.signal,
    isActive: () => p.session.scope.active,
    rows: data?.items ?? [],
    resetKey: listResetKey,
    getId: r => r.id,
    getVersion: r => r.version,
    getNumber: r => r.number,
    getSummary: r => `${r.fromWarehouseName ?? '—'} → ${r.toWarehouseName ?? '—'}`,
    getMetric: r => `${r.totalQuantity === null ? '—' : transferCount(r.totalQuantity.startsWith('-') ? r.totalQuantity.slice(1) : r.totalQuantity)} 件`,
    isEligible: r => r.status === 'DRAFT' && r.dataset !== 'HISTORY' && (p.batchApprove?.canApproveRow(r) ?? false),
    onRefresh: () => { if (state.success) execute({ ...state.success.parameters }, p.view.applied); },
    onOpenRow: p.open,
    onAccessFailure: p.denied,
  });

  const exportEnabled = !!p.yintaiExport;
  const yintaiReader = useMemo(() => (p.yintaiExport ? createProductFullPageHttpReader(p.yintaiExport.http, ['barcodes']) : null), [p.yintaiExport]);
  const [exportMode, setExportMode] = useState(false);
  const [exportSelectedIds, setExportSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [exporting, setExporting] = useState(false);
  const [exportBanner, setExportBanner] = useState('');
  const [exportLimitNotice, setExportLimitNotice] = useState('');
  const [exportError, setExportError] = useState('');
  const exportAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => { exportAbortRef.current?.abort(); exportAbortRef.current = null; }, []);
  const requestSeq = state.request?.sequence ?? 0;
  useEffect(() => { exportAbortRef.current?.abort(); exportAbortRef.current = null; setExporting(false); }, [requestSeq, listResetKey]);
  useEffect(() => { setExportSelectedIds(new Set()); setExportLimitNotice(''); }, [listResetKey]);

  const exportEligibleRows = useMemo(() => (exportEnabled ? (data?.items ?? []).filter(r => r.status !== 'VOID') : []), [exportEnabled, data?.items]);
  const exportEligibleIdSet = useMemo(() => new Set<string>(exportEligibleRows.map(r => r.id)), [exportEligibleRows]);
  const exportActiveIds = useMemo(() => {
    const next = new Set<string>();
    for (const id of exportSelectedIds) if (exportEligibleIdSet.has(id)) next.add(id);
    return next;
  }, [exportSelectedIds, exportEligibleIdSet]);
  const exportSelectedRows = useMemo(() => exportEligibleRows.filter(r => exportActiveIds.has(r.id)), [exportEligibleRows, exportActiveIds]);
  const exportMaxSelectable = Math.min(exportEligibleRows.length, BATCH_EXPORT_MAX_ITEMS);
  const exportAllSelected = exportMaxSelectable > 0 && exportActiveIds.size >= exportMaxSelectable;
  const exportSomeSelected = exportActiveIds.size > 0 && !exportAllSelected;

  const toggleExportRow = (id: string) => {
    if (!exportEligibleIdSet.has(id) || exporting) return;
    setExportBanner(''); setExportError('');
    setExportSelectedIds(prev => {
      const next = new Set<string>();
      for (const existing of prev) if (exportEligibleIdSet.has(existing)) next.add(existing);
      if (next.has(id)) {
        next.delete(id);
        setExportLimitNotice('');
      } else if (next.size >= BATCH_EXPORT_MAX_ITEMS) {
        setExportLimitNotice(`单次最多合并导出 ${BATCH_EXPORT_MAX_ITEMS} 张调拨单。`);
      } else {
        next.add(id);
        setExportLimitNotice('');
      }
      return next;
    });
  };
  const toggleExportAll = () => {
    if (exportMaxSelectable === 0 || exporting) return;
    setExportBanner(''); setExportError('');
    if (exportAllSelected) { setExportSelectedIds(new Set()); setExportLimitNotice(''); return; }
    const next = new Set<string>();
    for (const row of exportEligibleRows) { if (next.size >= BATCH_EXPORT_MAX_ITEMS) break; next.add(row.id); }
    setExportSelectedIds(next);
    setExportLimitNotice(exportEligibleRows.length > BATCH_EXPORT_MAX_ITEMS ? `当前页可导出单据超过 ${BATCH_EXPORT_MAX_ITEMS} 张，已为您勾选前 ${BATCH_EXPORT_MAX_ITEMS} 张。` : '');
  };
  const clearExportSelection = () => { setExportSelectedIds(new Set()); setExportLimitNotice(''); setExportError(''); };
  const exitExportMode = () => { if (exporting) return; setExportMode(false); setExportSelectedIds(new Set()); setExportLimitNotice(''); setExportError(''); };
  const enterExportMode = () => { if (!exportEnabled || exporting) return; batch.exit(); setExportBanner(''); setExportError(''); setExportLimitNotice(''); setExportMode(true); };
  const enterApproveMode = () => { if (!batchEnabled || exporting) return; setExportMode(false); setExportSelectedIds(new Set()); setExportLimitNotice(''); setExportError(''); setExportBanner(''); batch.enter(); };

  const runBatchExport = async () => {
    if (!exportEnabled || !yintaiReader || exporting || exportSelectedRows.length === 0) return;
    const snap = [...exportSelectedRows];
    const startSeq = state.success?.sequence ?? 0;
    const startReqSeq = state.request?.sequence ?? 0;
    const own = new AbortController();
    exportAbortRef.current?.abort();
    exportAbortRef.current = own;
    const signal = AbortSignal.any([p.session.scope.signal, own.signal]);
    const isAlive = () => {
      const q = query.getSnapshot();
      return p.session.scope.active && !signal.aborted && q.phase !== 'loading' && (q.request?.sequence ?? 0) === startReqSeq && (q.success?.sequence ?? 0) === startSeq;
    };
    const readDetails = () => runConcurrent(snap, 4, row =>
      p.session.readViewedDetail({ parameters: { transferId: entityId('transfer', row.documentId) }, signal, identity: p.session.scope.identity, routeInstanceId: p.session.scope.routeInstanceId, entityId: row.documentId }),
    );
    const verifyFresh = (details: readonly import('../../../transfers/contracts.ts').TransferDetailDto[]) => {
      try {
        assertTransferDetailsUnchanged(snap, details);
      } catch (stale) {
        setExportSelectedIds(new Set());
        const snapQ = query.getSnapshot();
        if (snapQ.phase !== 'loading' && snapQ.request?.sequence === startReqSeq && snapQ.success && snapQ.success.sequence === startSeq) {
          execute({ ...snapQ.success.parameters }, p.view.applied);
        }
        throw stale;
      }
    };
    setExporting(true); setExportError(''); setExportBanner('');
    try {
      const details = await readDetails();
      if (!isAlive()) return;
      verifyFresh(details);
      const workbook = await createTransferYintaiWorkbook(details, p.session.scope, yintaiReader, signal);
      if (!isAlive()) return;
      const confirmed = await readDetails();
      if (!isAlive()) return;
      verifyFresh(confirmed);
      triggerXlsxDownload(workbook.bytes, workbook.filename);
      setExportMode(false); setExportSelectedIds(new Set()); setExportLimitNotice('');
      setExportBanner(snap.length === 1 ? `已导出 ${snap[0]!.number} 的银泰模版。` : `已合并导出 ${snap.length} 张调拨单的银泰模版。`);
    } catch (err) {
      if (!isAlive()) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) { setExportMode(false); p.denied(err); return; }
      setExportError(err instanceof Error && err.message ? err.message : '银泰模版导出失败，请重试。');
    } finally {
      if (exportAbortRef.current === own) exportAbortRef.current = null;
      if (p.session.scope.active && !own.signal.aborted) setExporting(false);
    }
  };

  const exportSummaryQty = useMemo(() => {
    let q = 0n;
    for (const r of exportSelectedRows) if (r.totalQuantity !== null) q += BigInt(r.totalQuantity);
    return q < 0n ? '-' + transferCount((-q).toString()) : transferCount(q.toString());
  }, [exportSelectedRows]);
  const showCheckCol = (batchEnabled && batch.active) || (exportEnabled && exportMode);
  const batchSummaryText = useMemo(() => {
    let q = 0n;
    for (const r of batch.selectedRows) if (r.totalQuantity !== null) q += BigInt(r.totalQuantity);
    return `共 ${batch.selectedRows.length} 张调拨单，涉及商品合计 ${transferCount(q.toString())} 件。`;
  }, [batch.selectedRows]);

  const totals = useDocumentListTotals({
    scope: p.session.scope,
    busy,
    filter: state.success?.parameters.filter ?? null,
    exactTotal: data?.exactTotal ?? null,
    readRevision: data && 'readRevision' in data ? data.readRevision : null,
    listSequence: state.success?.sequence ?? null,
    zeroTotals: { totalQuantity: '0' },
    readTotals: p.session.readTotals,
    onAccessFailure: p.denied,
    onConflictRetry: () => { if (!busy && state.success) execute({ ...state.success.parameters }, p.view.applied); },
  });

  const knownWarehouses = useMemo(() => [...new Map([...warehouseById.values(), ...draft.from, ...draft.to].map(w => [w.id, w])).values()], [warehouseById, draft.from, draft.to]);
  const mapWarehouseIds = (ids: string[]) => checkedWarehouseSelection(ids.map(id => ({ id })), knownWarehouses);

  const columns: UiDataColumn<NormalTransferRow>[] = [];
  if (showCheckCol) {
    columns.push({
      key: 'select',
      headerClassName: 'nj-check-col',
      className: 'nj-check-col',
      header: (
        <UiCheckbox
          aria-label={exportMode ? '全选当前页可导出调拨单' : '全选当前页可审核调拨单'}
          checked={exportMode ? exportAllSelected : batch.allEligibleSelected}
          indeterminate={exportMode ? exportSomeSelected : batch.someSelected}
          disabled={exportMode ? (busy || exporting || exportMaxSelectable === 0) : (busy || batch.submitting || batch.eligibleCount === 0)}
          onChange={() => (exportMode ? toggleExportAll() : batch.toggleAll())}
        />
      ),
      render: row => {
        const hasRowPerm = p.batchApprove?.canApproveRow(row) ?? false;
        const approveEligible = batchEnabled && row.status === 'DRAFT' && row.dataset !== 'HISTORY' && hasRowPerm;
        const exportEligible = exportEnabled && row.status !== 'VOID';
        const eligible = exportMode ? exportEligible : approveEligible;
        const selected = eligible && (exportMode ? exportActiveIds.has(row.id) : batch.selectedIds.has(row.id));
        const disabledReason = exportMode
          ? (row.status === 'VOID' ? '已作废单据不参与银泰模板导出' : undefined)
          : disabledReasonForDocument(row.status, row.dataset === 'HISTORY', hasRowPerm);
        return (
          <span title={!eligible ? disabledReason : undefined}>
            <UiCheckbox
              aria-label={`选择 ${row.number}`}
              checked={selected}
              disabled={!eligible || (exportMode ? exporting : batch.submitting)}
              onChange={() => (exportMode ? toggleExportRow(row.id) : batch.toggleRow(row.id))}
            />
          </span>
        );
      },
    });
  }

  columns.push(
    { key: 'date', header: '日期', className: 'nj-tabular', render: row => row.businessDate ?? '—' },
    {
      key: 'number',
      header: '调拨单号',
      render: row => <UiCellLink variant="number" onClick={() => p.open(row)}>{row.number}</UiCellLink>,
    },
    { key: 'status', header: '状态', render: row => <UiDocumentStatus status={row.status} /> },
    { key: 'from', header: '出库仓', cellTitle: row => row.fromWarehouseName ?? '', render: row => row.fromWarehouseName ?? '—' },
    { key: 'to', header: '入库仓', cellTitle: row => row.toWarehouseName ?? '', render: row => row.toWarehouseName ?? '—' },
    { key: 'items', header: '商品信息', render: row => categories.tags(row) },
    {
      key: 'qty',
      header: '数量',
      headerClassName: 'nj-align-right',
      className: 'nj-align-right nj-tabular',
      render: row => (row.totalQuantity === null ? '—' : row.totalQuantity.startsWith('-') ? '-' + transferCount(row.totalQuantity.slice(1)) : transferCount(row.totalQuantity)),
    },
    { key: 'responsible', header: '负责人', render: row => row.responsibleName ?? '—' },
    {
      key: 'updatedAt',
      header: '最后更新',
      className: 'nj-tabular',
      render: row => (row.updatedAt ? transferUpdatedMinute(row.updatedAt) : row.dataset === 'HISTORY' ? row.updatedLocalAt ?? '—' : '—'),
    },
    {
      key: 'actions',
      header: '操作',
      headerClassName: 'nj-align-right',
      className: 'nj-align-right',
      render: row => <UiCellLink onClick={() => p.open(row)} aria-label={`查看 ${row.number}`}>查看</UiCellLink>,
    },
  );

  const headerActions = (exportEnabled || batchEnabled || (p.canCreate && p.create)) ? (
    batchEnabled && batch.active ? (
      <>
        <UiButton disabled={batch.submitting} onClick={batch.exit}>取消</UiButton>
        <UiButton type="primary" disabled={batch.selectedRows.length === 0 || batch.submitting || busy} onClick={batch.openConfirm}>
          {batch.selectedRows.length > 0 ? `确认批量审核 (${batch.selectedRows.length})` : '确认批量审核'}
        </UiButton>
      </>
    ) : exportEnabled && exportMode ? (
      <>
        <UiButton disabled={exporting} onClick={exitExportMode}>取消</UiButton>
        <UiButton type="primary" disabled={exportSelectedRows.length === 0 || exporting || busy} onClick={() => void runBatchExport()}>
          {exporting ? '正在导出…' : exportSelectedRows.length > 0 ? `合并导出银泰模版 (${exportSelectedRows.length})` : '合并导出银泰模版'}
        </UiButton>
      </>
    ) : (
      <>
        {exportEnabled && <UiButton disabled={busy || exporting} onClick={enterExportMode}>导出银泰模版</UiButton>}
        {batchEnabled && <UiButton disabled={batch.submitting || busy} onClick={enterApproveMode}>批量审核</UiButton>}
        {p.canCreate && p.create && <UiButton type="primary" style={{ minWidth: 112 }} onClick={p.create}>+ 新增调拨单</UiButton>}
      </>
    )
  ) : undefined;

  const statusChoices = useMemo(() => documentStatusChoices(draftCount), [draftCount]);
  const totalCountNum = data ? Number(data.exactTotal) : 0;

  return (
    <div className="nj-transfer-v2-root nj-theme">
      <UiListPage>
        <UiPageHeader title="调拨单列表" {...(headerActions ? { actions: headerActions } : {})} />
        <UiFilterRegion aria-label="调拨单筛选">
          <form id="tc-list-filter" onSubmit={event => event.preventDefault()}>
            <UiFilterBar
              className="transfer-filters"
              expanded={more}
              onExpandedChange={setMore}
              onQuery={() => run(false)}
              onReset={() => run(true)}
              {...(changed ? { actionHint: '筛选条件已修改，点击「查询」更新列表' } : {})}
              fields={[
                {
                  key: 'date',
                  label: '业务日期',
                  render: id => (
                    <UiDateRange
                      id={id}
                      label="业务日期"
                      start={draft.startDate}
                      end={draft.endDate}
                      onChange={(startDate, endDate) => setDraft(old => ({ ...old, startDate, endDate }))}
                    />
                  ),
                },
                ...(remoteProducts
                  ? [{
                      key: 'products',
                      label: '商品',
                      render: (id: string) => (
                        <UiProductPicker
                          id={id}
                          products={remoteProducts.products}
                          searchIds={remoteProducts.searchIds}
                          readDetail={remoteProducts.readDetail}
                          historyKey="nj.erp.transfer.recentProducts"
                          value={(draft.products ?? []).map(item => item.id)}
                          onChange={ids => {
                            const selected: Selection[] = ids.map(prodId => {
                              const hit = remoteProducts.cache.get(prodId);
                              const existing = (draft.products ?? []).find(x => x.id === prodId);
                              return existing ?? { id: prodId, label: hit ? `${hit.styleCode} ${hit.name}`.trim() : prodId };
                            });
                            set('products', selected);
                          }}
                        />
                      ),
                    }]
                  : []),
                {
                  key: 'statuses',
                  label: '状态',
                  active: draft.statuses.length > 0,
                  render: id => (
                    <UiFilterSelect
                      id={id}
                      label="状态"
                      choices={statusChoices}
                      value={[...draft.statuses]}
                      className="nj-status-select"
                      metaTone="warning"
                      placeholder="全部状态"
                      onChange={next => set('statuses', next as ('DRAFT' | 'APPROVED' | 'VOID')[])}
                    />
                  ),
                },
                {
                  key: 'from',
                  label: '出库仓',
                  active: draft.from.length > 0,
                  render: id => (
                    <UiWarehousePicker
                      {...warehouseOptions}
                      id={id}
                      label="出库仓"
                      {...(recentWarehouses.from ? { recentIds: recentWarehouses.from } : {})}
                      valueKey="id"
                      value={draft.from.map(w => w.id)}
                      onChange={ids => { try { set('from', mapWarehouseIds(ids)); } catch {} }}
                    />
                  ),
                },
                {
                  key: 'to',
                  label: '入库仓',
                  active: draft.to.length > 0,
                  render: id => (
                    <UiWarehousePicker
                      {...warehouseOptions}
                      id={id}
                      label="入库仓"
                      {...(recentWarehouses.to ? { recentIds: recentWarehouses.to } : {})}
                      valueKey="id"
                      value={draft.to.map(w => w.id)}
                      onChange={ids => { try { set('to', mapWarehouseIds(ids)); } catch {} }}
                    />
                  ),
                },
              ]}
              advancedFields={[
                {
                  key: 'number',
                  label: '单号',
                  active: Boolean(draft.number.trim()),
                  render: id => (
                    <UiFilterInput
                      id={id}
                      value={draft.number}
                      placeholder="输入单号模糊搜索"
                      onChange={number => set('number', number)}
                    />
                  ),
                },
              ]}
            />
          </form>

          {error && (
            <UiBatchBar label="筛选提示" tone="primary">{error}</UiBatchBar>
          )}

          {batchEnabled && !exportMode && (batch.active || batch.banner || batch.limitNotice) && (
            <UiBatchBar
              label="批量审核"
              tone="success"
              actions={batch.active ? (
                <>
                  {batch.selectedRows.length > 0 && <UiCellLink disabled={batch.submitting} onClick={batch.clear}>清空选择</UiCellLink>}
                  <UiCellLink disabled={batch.submitting} onClick={batch.exit}>退出</UiCellLink>
                </>
              ) : undefined}
            >
              {batch.banner && <span>{batch.banner}</span>}
              {batch.limitNotice && <span>{batch.limitNotice}</span>}
              {batch.active && (
                <span>
                  已选 <strong>{batch.selectedRows.length}</strong> 张
                  {batch.selectedRows.length > 0 ? `（${batchSummaryText}）` : `（当前页共 ${batch.eligibleCount} 张可审核）`}
                </span>
              )}
            </UiBatchBar>
          )}

          {exportEnabled && (exportMode || exportBanner || exportError || exportLimitNotice) && (
            <UiBatchBar
              label="导出银泰"
              tone="primary"
              actions={exportMode ? (
                <>
                  {exportSelectedRows.length > 0 && <UiCellLink disabled={exporting} onClick={clearExportSelection}>清空选择</UiCellLink>}
                  <UiCellLink disabled={exporting} onClick={exitExportMode}>退出</UiCellLink>
                </>
              ) : undefined}
            >
              {exportBanner && <span>{exportBanner}</span>}
              {exportError && <span>{exportError}</span>}
              {exportLimitNotice && <span>{exportLimitNotice}</span>}
              {exportMode && (
                <span>
                  批量导出银泰模版：已选 <strong>{exportSelectedRows.length}</strong> 张
                  {exportSelectedRows.length > 0 ? `（合计 ${exportSummaryQty} 件，相同规格自动合并）` : `（当前页共 ${exportEligibleRows.length} 张可导出）`}
                </span>
              )}
            </UiBatchBar>
          )}
        </UiFilterRegion>

        <UiDataTable
          scrollRef={scroll}
          loading={busy}
          rows={data?.items ?? []}
          columns={columns}
          rowKey={row => documentRowKey(row)}
          isRowSelected={row => showCheckCol && (exportMode ? exportActiveIds.has(row.id) : batch.selectedIds.has(row.id))}
          isRowInteractive={row => {
            if (!showCheckCol) return false;
            if (exportMode) return exportEligibleIdSet.has(row.id) && !exporting;
            return batchEnabled && row.status === 'DRAFT' && row.dataset !== 'HISTORY' && (p.batchApprove?.canApproveRow(row) ?? false) && !batch.submitting;
          }}
          onRowClick={row => {
            if (!showCheckCol) return;
            if (exportMode) toggleExportRow(row.id);
            else batch.toggleRow(row.id);
          }}
          selectionTone={exportMode ? 'primary' : 'success'}
          tableClassName="nj-transfer-table"
          empty={
            <UiDocumentEmpty
              failed={Boolean(state.error)}
              emptySource={Boolean(data && !data.items.length && !draft.startDate && !draft.endDate && !draft.statuses.length && !draft.from.length && !draft.to.length && !(draft.products?.length) && !draft.number.trim())}
              retry={() => {
                if (state.request) {
                  setError('');
                  execute(state.request.parameters, p.view.requested?.sequence === state.request.sequence ? p.view.requested.draft : p.view.applied);
                }
              }}
              reset={() => run(true)}
            />
          }
        />

        <UiPagination
          total={totalCountNum}
          current={page}
          pageSize={size}
          pageSizes={[20, 50, 100, 200]}
          unit="张"
          pageSizeAriaLabel="每页调拨单数量"
          totalLabel={data ? `共 ${transferCount(data.exactTotal)} 张` : '分页资料尚未读取'}
          summary={data ? renderTransferTotalsSummary(totals.state, totals.retry, busy) : undefined}
          onPageChange={goto}
          onPageSizeChange={next => {
            if (state.success) execute({ ...state.success.parameters, page: 1, pageSize: next as TransferPageSize }, p.view.applied);
          }}
        />

        <BatchApproveDialogs
          docLabel="调拨单"
          variant="transfer"
          summaryText={batchSummaryText}
          impactText="审核后将逐张扣减调出仓库存、增加调入仓库存；单张未通过不会影响其他单据正常审核。"
          confirmOpen={batch.confirmOpen}
          submitting={batch.submitting}
          error={batch.error}
          items={batch.previewItems}
          result={batch.result}
          onCancelConfirm={batch.closeConfirm}
          onConfirm={() => void batch.submit()}
          onCloseResult={batch.closeResult}
        />
        {categories.body}
      </UiListPage>
    </div>
  );
}
