import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import type { InventoryReader } from '../../../inventory/contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import { emptyTransferFilter, type TransferFilterDraft, type TransferListQuery, type TransferWarehouse } from '../../../transfers/contracts.ts';
import { transferCount, transferPageFacts, transferUpdatedMinute, type TransferPageSize } from '../../../transfers/format.ts';
import { transferParameters } from '../../../transfers/model.ts';
import { createHttpJsonQuery, HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import { documentDateOrderMessage } from '../../../documents/date-order-message.ts';
import { readDocumentListSwrSnapshot, writeDocumentListSwrSnapshot } from '../../../documents/list-swr-cache.ts';
import { documentRowKey, type OrdinaryTransferPage } from '../../../documents/normal-list-reader.ts';
import { useDocumentListTotals, renderTransferTotalsSummary } from '../../../documents/document-list-totals.tsx';
import {
  documentStatusChoices,
  UiBatchApproveModals,
  UiBatchBar,
  type UiBatchApproveFailureRow,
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
} from '../../ui/index.ts';
import { useRemoteProductSearch, useTransferWarehouses } from './adapters.ts';
import { TransferListCategoryCell } from './CategorySummaryCell.tsx';
import type { NormalTransferRow, V2TransferSession } from './session.ts';

const BATCH_LIMIT = 50;

interface BatchApproveResponse {
  readonly totalCount: number;
  readonly succeededCount: number;
  readonly failedCount: number;
  readonly results: readonly {
    readonly id: string;
    readonly status: 'APPROVED' | 'FAILED';
    readonly message?: string;
  }[];
}

export function TransferListV2(p: {
  session: V2TransferSession;
  http: HttpQueryOptions;
  accountId: string;
  hallId?: string | null;
  resetFilterEpoch?: number;
  canCreate: boolean;
  canBatchApprove: boolean;
  canApproveRow: (row: NormalTransferRow) => boolean;
  newRequestKey: () => string;
  inventoryReader: InventoryReader;
  productReader: ProductReadOnlyReader;
  onOpen: (row: NormalTransferRow) => void;
  onCreate: () => void;
  denied: (error: HttpQueryError) => void;
}) {
  const query = p.session.list;
  const state = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot);
  const sessionRev = p.session.scope.identity.sessionRevision ?? '';
  const swrSeed = useMemo(
    () => readDocumentListSwrSnapshot<OrdinaryTransferPage>('transfers', p.accountId, sessionRev),
    [p.accountId, sessionRev],
  );

  const [draft, setDraft] = useState<TransferFilterDraft>(() => emptyTransferFilter());
  const [applied, setApplied] = useState<TransferFilterDraft>(() => emptyTransferFilter());
  const [pageSize, setPageSize] = useState<TransferPageSize>(20);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [draftCount, setDraftCount] = useState<number | undefined>(() => {
    if (swrSeed?.draftCount !== undefined) {
      const n = Number(swrSeed.draftCount);
      if (Number.isSafeInteger(n) && n >= 0) return n;
    }
    return undefined;
  });
  const isDefaultFirstPage = pageSize === 20 && JSON.stringify(applied) === JSON.stringify(emptyTransferFilter());
  const data = state.success?.data ?? (isDefaultFirstPage ? swrSeed ?? undefined : undefined);
  const busy = state.phase === 'loading' && !data;
  const requestedRef = useRef<{ sequence: number; draft: TransferFilterDraft } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const { byId: warehouseById, warehouseOptions, error: warehouseError, retry: retryWarehouses } = useTransferWarehouses({
    reader: p.session.references,
    scope: p.session.scope,
    hallId: p.hallId ?? null,
    denied: p.denied,
  });
  const { recent: recentWarehouses, commit: commitRecentWarehouses } = useWarehouseHistory(
    `nj.erp.transfer.recentWarehouses:${warehouseOptions.employeeWarehouseId || 'none'}`,
  );
  const remoteProducts = useRemoteProductSearch({
    inventoryReader: p.inventoryReader,
    productReader: p.productReader,
    scope: p.session.scope,
    selected: draft.products ?? [],
    denied: p.denied,
  });

  const execute = (parameters: TransferListQuery, chosen: TransferFilterDraft) => {
    const snap = structuredClone(chosen);
    void query.run(parameters);
    const req = query.getSnapshot().request;
    if (req) requestedRef.current = { sequence: req.sequence, draft: snap };
  };

  useEffect(() => {
    const success = state.success;
    if (success) {
      setPageSize(success.parameters.pageSize as TransferPageSize);
      const nextApplied = requestedRef.current?.sequence === success.sequence ? requestedRef.current.draft : applied;
      if (requestedRef.current?.sequence === success.sequence) {
        setApplied(nextApplied);
      }
      if (
        success.parameters.page === 1
        && success.parameters.pageSize === 20
        && JSON.stringify(nextApplied) === JSON.stringify(emptyTransferFilter())
      ) {
        writeDocumentListSwrSnapshot('transfers', p.accountId, sessionRev, success.data);
      }
      const total = success.data.exactTotal !== null ? Number(success.data.exactTotal) : 0;
      const currentPage = success.data.page ?? success.parameters.page;
      const pageSizeNow = success.parameters.pageSize;
      if (success.data.items.length === 0 && Number.isSafeInteger(total) && total > 0 && currentPage > 1 && pageSizeNow > 0) {
        const safePage = Math.max(1, Math.ceil(total / pageSizeNow));
        if (safePage < currentPage) {
          execute({ ...success.parameters, page: safePage }, nextApplied);
        }
      }
    }
  }, [state.success]);

  useEffect(() => {
    if (state.phase === 'idle' || p.session.needsListRefresh) {
      execute(transferParameters(applied, pageSize), applied);
    }
    return () => query.cancel();
  }, [query]);

  // Global pending-review count (DRAFT) for 状态 dropdown badge 全库 N 张
  useEffect(() => {
    if (!p.session.scope.active) return;
    if (data && 'draftCount' in data && typeof data.draftCount === 'string') {
      const bundled = Number(data.draftCount);
      if (Number.isSafeInteger(bundled) && bundled >= 0) setDraftCount(bundled);
      return;
    }
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.session.scope.signal, ctrl.signal]);
    void p.session.readOrdinaryList({
      parameters: {
        filter: { startDate: null, endDate: null, statuses: ['DRAFT'], fromWarehouseIds: [], toWarehouseIds: [], number: null },
        page: 1,
        pageSize: 1,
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
  }, [p.session, state.success?.sequence, data]);

  useEffect(() => {
    if (state.error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(state.error.kind)) {
      p.denied(state.error);
    }
  }, [state.error, p.denied]);

  const setField = <K extends keyof TransferFilterDraft>(key: K, value: TransferFilterDraft[K]) =>
    setDraft(old => ({ ...old, [key]: value }));

  const size = (state.success?.parameters.pageSize ?? pageSize) as TransferPageSize;
  const run = (reset = false) => {
    try {
      const next = reset ? emptyTransferFilter() : draft;
      const parameters = transferParameters(next, size);
      if (reset) {
        setDraft(next);
      } else {
        commitRecentWarehouses({ from: next.from.map(w => w.id), to: next.to.map(w => w.id) });
      }
      setError('');
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      execute(parameters, next);
    } catch {
      const msg = documentDateOrderMessage(draft.startDate, draft.endDate);
      setError(msg ?? '请检查查询条件和日期。');
    }
  };

  const changed = JSON.stringify(draft) !== JSON.stringify(applied);
  const page = data?.page ?? 1;
  const facts = transferPageFacts(page, size, data?.exactTotal ?? null);
  const goto = (n: number) => {
    if (state.success && n >= 1 && BigInt(n) <= facts.pages) {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      execute({ ...state.success.parameters, page: n }, applied);
    }
  };

  const listResetKey = `${state.success?.sequence ?? 0}:${page}:${size}`;
  const rows = data?.items ?? [];

  // Batch mode state: 'normal' | 'approve' | 'export'
  const [batchMode, setBatchMode] = useState<'normal' | 'approve' | 'export'>('normal');
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [batchNotice, setBatchNotice] = useState('');
  const [batchBanner, setBatchBanner] = useState('');
  const [batchError, setBatchError] = useState('');
  const [approveConfirmOpen, setApproveConfirmOpen] = useState(false);
  const [approveSubmitting, setApproveSubmitting] = useState(false);
  const [approveResult, setApproveResult] = useState<{ readonly succeededCount: number; readonly failures: readonly UiBatchApproveFailureRow[] } | null>(null);
  const [exportingBatch, setExportingBatch] = useState(false);
  const exportCtrlRef = useRef<AbortController | null>(null);
  const approveKeyRef = useRef<string | null>(null);
  const lastResetEpochRef = useRef(p.resetFilterEpoch ?? 0);

  useEffect(() => () => {
    exportCtrlRef.current?.abort();
    exportCtrlRef.current = null;
  }, []);

  useEffect(() => {
    const next = p.resetFilterEpoch ?? 0;
    if (next > 0 && next !== lastResetEpochRef.current) {
      lastResetEpochRef.current = next;
      const fresh = emptyTransferFilter();
      setDraft(fresh);
      setApplied(fresh);
      setError('');
      execute(transferParameters(fresh, pageSize), fresh);
    }
  }, [p.resetFilterEpoch]);

  useEffect(() => {
    setSelectedIds(new Set());
    setBatchNotice('');
  }, [listResetKey, batchMode]);

  const eligibleRows = useMemo(() => {
    if (batchMode === 'approve') {
      return rows.filter(r => r.status === 'DRAFT' && r.dataset !== 'HISTORY' && p.canApproveRow(r));
    }
    if (batchMode === 'export') {
      return rows.filter(r => r.status !== 'VOID');
    }
    return [];
  }, [batchMode, rows, p.canApproveRow]);

  const eligibleIdSet = useMemo(() => new Set<string>(eligibleRows.map(r => r.id)), [eligibleRows]);
  const activeIds = useMemo(() => {
    const next = new Set<string>();
    for (const id of selectedIds) if (eligibleIdSet.has(id)) next.add(id);
    return next;
  }, [selectedIds, eligibleIdSet]);
  const selectedRows = useMemo(() => eligibleRows.filter(r => activeIds.has(r.id)), [eligibleRows, activeIds]);
  const maxSelectable = Math.min(eligibleRows.length, BATCH_LIMIT);
  const allSelected = maxSelectable > 0 && activeIds.size >= maxSelectable;
  const someSelected = activeIds.size > 0 && !allSelected;

  const selectedQtyText = useMemo(() => {
    let sum = 0n;
    for (const r of selectedRows) {
      if (r.totalQuantity) {
        const raw = r.totalQuantity.startsWith('-') ? r.totalQuantity.slice(1) : r.totalQuantity;
        if (/^\d+$/.test(raw)) sum += BigInt(raw);
      }
    }
    return transferCount(sum.toString());
  }, [selectedRows]);

  const toggleRow = (id: string) => {
    if (!eligibleIdSet.has(id) || approveSubmitting) return;
    setBatchBanner('');
    setBatchError('');
    setSelectedIds(prev => {
      const next = new Set<string>();
      for (const existing of prev) if (eligibleIdSet.has(existing)) next.add(existing);
      if (next.has(id)) {
        next.delete(id);
        setBatchNotice('');
      } else if (next.size >= BATCH_LIMIT) {
        setBatchNotice(`单次最多选择 ${BATCH_LIMIT} 张调拨单。`);
      } else {
        next.add(id);
        setBatchNotice('');
      }
      return next;
    });
  };

  const toggleAll = () => {
    if (maxSelectable === 0 || approveSubmitting) return;
    setBatchBanner('');
    setBatchError('');
    if (allSelected) {
      setSelectedIds(new Set());
      setBatchNotice('');
      return;
    }
    const next = new Set<string>();
    for (const r of eligibleRows) {
      if (next.size >= BATCH_LIMIT) break;
      next.add(r.id);
    }
    setSelectedIds(next);
    setBatchNotice(eligibleRows.length > BATCH_LIMIT ? `当前页符合条件单据超过 ${BATCH_LIMIT} 张，已勾选前 ${BATCH_LIMIT} 张。` : '');
  };

  const refreshCurrent = () => {
    if (state.success) execute({ ...state.success.parameters }, applied);
  };

  const submitBatchApprove = async () => {
    if (!p.canBatchApprove || approveSubmitting || selectedRows.length === 0) return;
    const snap = [...selectedRows];
    const rowById = new Map<string, NormalTransferRow>(snap.map(r => [r.id, r]));
    const requestKey = approveKeyRef.current ?? p.newRequestKey();
    approveKeyRef.current = requestKey;
    setApproveSubmitting(true);
    setBatchError('');
    try {
      const http = createHttpJsonQuery({ ...p.http, timeoutMs: Math.max(p.http.timeoutMs ?? 0, 120_000) }, 512 * 1024);
      const res = await http.post<BatchApproveResponse>(
        '/transfers/batch-approve',
        { requestKey, items: snap.map(r => ({ id: r.id, expectedVersion: r.version })) },
        p.session.scope.signal,
        value => {
          const parsed = value as Partial<BatchApproveResponse> | null;
          if (!parsed || typeof parsed.totalCount !== 'number' || typeof parsed.succeededCount !== 'number' || typeof parsed.failedCount !== 'number' || !Array.isArray(parsed.results)) {
            throw new HttpQueryError('malformed-response', 'INVALID_BATCH_APPROVE_RESPONSE', 200);
          }
          return parsed as BatchApproveResponse;
        },
      );
      if (!p.session.scope.active) return;
      approveKeyRef.current = null;
      setApproveConfirmOpen(false);
      setBatchMode('normal');
      setSelectedIds(new Set());
      refreshCurrent();
      const failures: UiBatchApproveFailureRow[] = res.results
        .filter(item => item.status === 'FAILED')
        .map(item => {
          const r = rowById.get(item.id);
          return {
            id: item.id,
            number: r?.number ?? item.id,
            summary: r ? `${r.fromWarehouseName ?? '—'} → ${r.toWarehouseName ?? '—'}` : '',
            message: item.message ?? '审核未通过，请打开单据核对后再试。',
            ...(r ? { onOpen: () => p.onOpen(r) } : {}),
          };
        });
      if (failures.length > 0) setApproveResult({ succeededCount: res.succeededCount, failures });
      else setBatchBanner(`已成功批量审核 ${res.succeededCount} 张调拨单。`);
    } catch (err) {
      if (!p.session.scope.active) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
        setApproveConfirmOpen(false);
        p.denied(err);
        return;
      }
      setBatchError(err instanceof Error ? err.message : '批量审核未完成，请刷新后核对单据状态。');
      refreshCurrent();
    } finally {
      if (p.session.scope.active) setApproveSubmitting(false);
    }
  };

  const cancelBatchExport = () => {
    exportCtrlRef.current?.abort();
    exportCtrlRef.current = null;
    setExportingBatch(false);
    setBatchMode('normal');
  };

  const runDirectBatchExport = async () => {
    if (exportingBatch || selectedRows.length === 0) return;
    const targets = [...selectedRows];
    exportCtrlRef.current?.abort();
    const ctrl = new AbortController();
    exportCtrlRef.current = ctrl;
    const combined = AbortSignal.any([p.session.scope.signal, ctrl.signal]);
    setExportingBatch(true);
    setBatchNotice('');
    setBatchBanner('');
    try {
      const [
        { assertTransferDetailsUnchanged, createTransferYintaiWorkbook, runConcurrent, triggerXlsxDownload },
        { createProductFullPageHttpReader },
      ] = await Promise.all([
        import('../../../transfers/yintai-export.ts'),
        import('../../../products/product-page-http-reader.ts'),
      ]);
      if (combined.aborted) return;
      const yintaiReader = createProductFullPageHttpReader(p.http, ['barcodes']);
      const readAll = () => runConcurrent(
        targets,
        4,
        row => p.session.readViewedDetail({
          parameters: { transferId: entityId('transfer', row.documentId) },
          signal: combined,
          identity: p.session.scope.identity,
          routeInstanceId: p.session.scope.routeInstanceId,
          entityId: row.documentId,
        }),
      );
      const details = await readAll();
      if (combined.aborted) return;
      try {
        assertTransferDetailsUnchanged(targets, details);
      } catch (stale) {
        setBatchNotice(stale instanceof Error ? stale.message : '单据状态或内容已更新，已自动刷新列表，请重新选择导出。');
        refreshCurrent();
        return;
      }
      const workbook = await createTransferYintaiWorkbook(details, p.session.scope, yintaiReader, combined);
      if (combined.aborted) return;
      const recheck = await readAll();
      if (combined.aborted) return;
      try {
        assertTransferDetailsUnchanged(targets, recheck);
      } catch (stale) {
        setBatchNotice(stale instanceof Error ? stale.message : '单据状态或内容已更新，已自动刷新列表，请重新选择导出。');
        refreshCurrent();
        return;
      }
      triggerXlsxDownload(workbook.bytes, workbook.filename);
      setBatchMode('normal');
      setSelectedIds(new Set());
      setBatchBanner(`已合并导出 ${targets.length} 张调拨单（银泰模版）。`);
    } catch (err) {
      if (combined.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
        p.denied(err);
        return;
      }
      setBatchNotice(err instanceof Error ? err.message : '银泰模版导出失败，请重试。');
    } finally {
      if (exportCtrlRef.current === ctrl) {
        exportCtrlRef.current = null;
        if (p.session.scope.active) setExportingBatch(false);
      }
    }
  };

  const totals = useDocumentListTotals({
    scope: p.session.scope,
    busy,
    filter: state.success?.parameters.filter ?? (data ? transferParameters(applied, pageSize).filter : null),
    exactTotal: data?.exactTotal ?? null,
    readRevision: data && 'readRevision' in data ? data.readRevision : null,
    listSequence: state.success?.sequence ?? (data ? 0 : null),
    bundledTotals: data && 'readRevision' in data ? (data.totals ?? null) : null,
    zeroTotals: { totalQuantity: '0' },
    readTotals: p.session.readTotals,
    onAccessFailure: p.denied,
    onConflictRetry: () => { if (!busy) refreshCurrent(); },
  });

  const knownWarehouses = useMemo<readonly TransferWarehouse[]>(
    () => [...new Map([...warehouseById.values(), ...draft.from, ...draft.to].map(w => [w.id, w])).values()],
    [warehouseById, draft.from, draft.to],
  );
  const mapWarehouseIds = (ids: string[]): readonly TransferWarehouse[] => {
    const byId = new Map<string, TransferWarehouse>(knownWarehouses.map(w => [w.id, w]));
    return ids.flatMap(id => {
      const hit = byId.get(id);
      return hit ? [hit] : [];
    });
  };

  const showCheckCol = batchMode !== 'normal';
  const columns: UiDataColumn<NormalTransferRow>[] = [];
  if (showCheckCol) {
    columns.push({
      key: 'select',
      headerClassName: 'nj-check-col',
      className: 'nj-check-col',
      header: (
        <UiCheckbox
          aria-label={batchMode === 'export' ? '全选本页可导出调拨单' : '全选本页可审核调拨单'}
          checked={allSelected}
          indeterminate={someSelected}
          disabled={maxSelectable === 0 || approveSubmitting || exportingBatch}
          onChange={toggleAll}
        />
      ),
      render: row => {
        const eligible = eligibleIdSet.has(row.id);
        const disabledReason = batchMode === 'export'
          ? (row.status === 'VOID' ? '已删除单据不支持导出银泰模版' : undefined)
          : (row.status !== 'DRAFT' ? '仅未审核单据支持批量审核' : row.dataset === 'HISTORY' ? '历史归档单据不支持批量审核' : '当前账号无权审核此单');
        return (
          <span title={!eligible ? disabledReason : undefined} onClick={e => e.stopPropagation()}>
            <UiCheckbox
              aria-label={`选择调拨单 ${row.number}`}
              checked={activeIds.has(row.id)}
              disabled={!eligible || approveSubmitting || exportingBatch}
              onChange={() => toggleRow(row.id)}
            />
          </span>
        );
      },
    });
  }

  columns.push(
    {
      key: 'businessDate',
      header: '日期',
      className: 'nj-tabular',
      render: row => row.businessDate,
    },
    {
      key: 'number',
      header: '调拨单号',
      render: row => (
        <UiCellLink variant="number" onClick={e => { e.stopPropagation(); p.onOpen(row); }}>
          {row.number}
        </UiCellLink>
      ),
    },
    {
      key: 'status',
      header: '状态',
      render: row => <UiDocumentStatus status={row.status} />,
    },
    {
      key: 'from',
      header: '出库仓',
      className: 'tf-col-warehouse',
      cellTitle: row => row.fromWarehouseName ?? '',
      render: row => row.fromWarehouseName ?? '—',
    },
    {
      key: 'to',
      header: '入库仓',
      className: 'tf-col-warehouse',
      cellTitle: row => row.toWarehouseName ?? '',
      render: row => row.toWarehouseName ?? '—',
    },
    {
      key: 'items',
      header: '商品信息',
      className: 'tf-col-items',
      render: row => <TransferListCategoryCell row={row} session={p.session} denied={p.denied} />,
    },
    {
      key: 'qty',
      header: '数量',
      headerClassName: 'nj-align-right',
      className: 'nj-align-right nj-tabular',
      render: row => (row.totalQuantity === null ? '—' : transferCount(row.totalQuantity.startsWith('-') ? row.totalQuantity.slice(1) : row.totalQuantity)),
    },
    {
      key: 'responsible',
      header: '负责人',
      render: row => row.responsibleName ?? '—',
    },
    { key: 'approvedBy', header: '审核人', cellTitle: row => row.approvedByName ?? '', render: row => row.approvedByName ?? '—' },
    {
      key: 'updatedAt',
      header: '最后更新',
      className: 'nj-tabular',
      render: row => (row.updatedAt ? transferUpdatedMinute(row.updatedAt) : row.dataset === 'HISTORY' ? row.updatedLocalAt ?? '—' : '—'),
    },
    {
      key: 'actions',
      header: '操作',
      headerClassName: 'nj-sticky-action-th',
      className: 'nj-sticky-action-td',
      render: row => (
        <UiCellLink onClick={e => { e.stopPropagation(); p.onOpen(row); }} aria-label={`查看 ${row.number}`}>
          查看
        </UiCellLink>
      ),
    },
  );

  const headerActions = batchMode === 'approve' ? (
    <>
      <UiButton disabled={approveSubmitting} onClick={() => setBatchMode('normal')}>取消</UiButton>
      <UiButton
        type="primary"
        disabled={selectedRows.length === 0 || approveSubmitting || busy}
        onClick={() => { approveKeyRef.current = null; setBatchError(''); setApproveConfirmOpen(true); }}
      >
        {selectedRows.length > 0 ? `确认批量审核 (${selectedRows.length})` : '确认批量审核'}
      </UiButton>
    </>
  ) : batchMode === 'export' ? (
    <>
      <UiButton onClick={cancelBatchExport}>
        {exportingBatch ? '取消导出' : '取消'}
      </UiButton>
      <UiButton
        type="primary"
        loading={exportingBatch}
        disabled={selectedRows.length === 0 || busy || exportingBatch}
        onClick={() => void runDirectBatchExport()}
      >
        {exportingBatch ? '正在生成文件…' : selectedRows.length > 0 ? `合并导出银泰模版 (${selectedRows.length})` : '合并导出银泰模版'}
      </UiButton>
    </>
  ) : (
    <>
      <UiButton disabled={busy} onClick={() => { setBatchBanner(''); setBatchError(''); setBatchMode('export'); }}>导出银泰模版</UiButton>
      {p.canBatchApprove ? (
        <UiButton disabled={busy} onClick={() => { setBatchBanner(''); setBatchError(''); setBatchMode('approve'); }}>批量审核</UiButton>
      ) : null}
      {p.canCreate ? (
        <UiButton type="primary" onClick={p.onCreate}>+ 新增调拨单</UiButton>
      ) : null}
    </>
  );

  const statusChoices = useMemo(() => documentStatusChoices(draftCount), [draftCount]);
  const totalCountNum = data ? Number(data.exactTotal) : 0;
  const approveSummaryText = `共选中 ${selectedRows.length} 张调拨单，涉及商品合计 ${selectedQtyText} 件。`;

  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [page]);

  return (
    <UiListPage>
      <UiPageHeader title="调拨单列表" actions={headerActions} />
      <UiFilterRegion aria-label="调拨单筛选">
        <div inert={approveSubmitting || exportingBatch}>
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
                active: Boolean(draft.startDate || draft.endDate),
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
              {
                key: 'products',
                label: '商品',
                active: Boolean(draft.products?.length),
                render: id => (
                  <UiProductPicker
                    id={id}
                    mode="single"
                    products={remoteProducts.products}
                    searchPage={remoteProducts.searchPage}
                    readDetail={remoteProducts.readDetail}
                    historyKey={`nj.erp.transfer.recentProducts:${p.accountId}`}
                    value={(draft.products ?? []).map(item => item.id)}
                    onChange={ids => {
                      const selected = ids.map(prodId => {
                        const hit = remoteProducts.cache.get(prodId);
                        const existing = (draft.products ?? []).find(x => x.id === prodId);
                        return existing ?? { id: prodId, label: hit ? `${hit.styleCode} ${hit.name}`.trim() : prodId };
                      });
                      setField('products', selected);
                    }}
                  />
                ),
              },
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
                    onChange={next => setField('statuses', next as ('DRAFT' | 'APPROVED' | 'VOID')[])}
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
                    onChange={ids => setField('from', mapWarehouseIds(ids))}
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
                    onChange={ids => setField('to', mapWarehouseIds(ids))}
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
                    onChange={number => setField('number', number)}
                    onPressEnter={() => run(false)}
                  />
                ),
              },
            ]}
          />
        </div>

        {warehouseError ? (
          <UiBatchBar label="仓库列表" tone="primary" actions={<UiCellLink onClick={retryWarehouses}>重试加载</UiCellLink>}>
            仓库列表加载失败，筛选候选暂不完整。
          </UiBatchBar>
        ) : null}
        {error ? <UiBatchBar label="筛选提示" tone="primary">{error}</UiBatchBar> : null}
        {batchBanner ? (
          <UiBatchBar label="已完成" tone="success" actions={<UiCellLink onClick={() => setBatchBanner('')}>关闭</UiCellLink>}>
            <span>{batchBanner}</span>
          </UiBatchBar>
        ) : null}
        {batchMode !== 'normal' ? (
          <UiBatchBar
            label={batchMode === 'approve' ? '批量审核' : '导出银泰'}
            tone={batchMode === 'approve' ? 'success' : 'primary'}
            actions={
              <>
                {selectedRows.length > 0 ? <UiCellLink disabled={approveSubmitting || exportingBatch} onClick={() => setSelectedIds(new Set())}>清空选择</UiCellLink> : null}
                <UiCellLink disabled={approveSubmitting} onClick={batchMode === 'export' ? cancelBatchExport : () => setBatchMode('normal')}>
                  {exportingBatch ? '取消导出' : '退出'}
                </UiCellLink>
              </>
            }
          >
            {batchNotice ? <span>{batchNotice}</span> : null}
            <span>
              已选 <strong>{selectedRows.length}</strong> 张
              {selectedRows.length > 0
                ? `（合计 ${selectedQtyText} 件${batchMode === 'export' ? '，相同规格自动合并' : ''}）`
                : `（当前页共 ${eligibleRows.length} 张可${batchMode === 'approve' ? '审核' : '导出'}）`}
            </span>
          </UiBatchBar>
        ) : null}
      </UiFilterRegion>

      <UiDataTable
        className="tf-list-table"
        scrollRef={scrollRef}
        loading={busy}
        rows={rows}
        columns={columns}
        rowKey={row => documentRowKey(row)}
        ariaLabel={busy ? '正在读取单据' : '调拨单数据列表'}
        isRowSelected={row => showCheckCol && activeIds.has(row.id)}
        isRowInteractive={row => showCheckCol && eligibleIdSet.has(row.id) && !approveSubmitting && !exportingBatch}
        {...(showCheckCol ? { onRowClick: (row: NormalTransferRow) => { if (!exportingBatch) toggleRow(row.id); } } : {})}
        selectionTone={batchMode === 'export' ? 'primary' : 'success'}
        empty={
          <UiDocumentEmpty
            failed={Boolean(state.error)}
            emptySource={Boolean(data && !data.items.length && !draft.startDate && !draft.endDate && !draft.statuses.length && !draft.from.length && !draft.to.length && !(draft.products?.length) && !draft.number.trim())}
            retry={() => { if (state.request) execute(state.request.parameters, applied); }}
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
          if (state.success) execute({ ...state.success.parameters, page: 1, pageSize: next as TransferPageSize }, applied);
        }}
      />

      <UiBatchApproveModals
        confirmTitle="确认批量审核调拨单"
        confirmWidth={640}
        resultWidth={680}
        numberColumnTitle="调拨单号"
        numberColumnWidth={148}
        summaryColumnTitle="调拨方向"
        metricColumnTitle="数量"
        metricColumnWidth={88}
        impactText="审核后将逐张扣减调出仓库存、增加调入仓库存；单张未通过不会影响其他单据正常审核。"
        confirmOpen={approveConfirmOpen}
        submitting={approveSubmitting}
        error={batchError}
        summaryText={approveSummaryText}
        items={selectedRows.map(r => ({
          id: r.id,
          number: r.number,
          summary: `${r.fromWarehouseName ?? '—'} → ${r.toWarehouseName ?? '—'}`,
          metric: `${r.totalQuantity === null ? '—' : transferCount(r.totalQuantity.startsWith('-') ? r.totalQuantity.slice(1) : r.totalQuantity)} 件`,
        }))}
        result={approveResult}
        onCancelConfirm={() => setApproveConfirmOpen(false)}
        onConfirm={() => void submitBatchApprove()}
        onCloseResult={() => setApproveResult(null)}
      />
    </UiListPage>
  );
}
