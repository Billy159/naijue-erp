import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { InventoryReader } from '../../../inventory/contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import {
  emptySalesFilter,
  type SalesBusinessTypeGroup,
  type SalesFilterDraft,
  type SalesListQuery,
  type SalesQueryPageSize,
  type SalesReference,
} from '../../../sales/contracts.ts';
import { salesHallLabel } from '../../../sales/historical-hall.ts';
import { pageFacts, salesCount, salesMoney, salesParameters } from '../../../sales/model.ts';
import { createHttpJsonQuery, HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import { documentDateOrderMessage } from '../../../documents/date-order-message.ts';
import { readDocumentListSwrSnapshot, writeDocumentListSwrSnapshot } from '../../../documents/list-swr-cache.ts';
import { documentRowKey, type OrdinarySalesPage } from '../../../documents/normal-list-reader.ts';
import { renderSalesTotalsSummary, useDocumentListTotals } from '../../../documents/document-list-totals.tsx';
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
  type UiFilterChoice,
} from '../../ui/index.ts';
import {
  buildSalesHallChoices,
  buildSalesStaffChoices,
  buildSalesWarehousePickerOptions,
  useSalesFilterReferences,
  useSalesRemoteProductSearch,
} from './adapters.ts';
import { SalesCustomerSelectV2 } from './SalesCustomerSelectV2.tsx';
import { SalesListCategoryCell } from './SalesCategoryCell.tsx';
import {
  classifySalesListRow,
  describeSalesBatchApproveImpact,
  formatSalesBusinessTypeCell,
  formatSalesListQtyCell,
  formatSalesTableMoney,
  formatSalesUpdatedMinute,
  resolveSalesListCustomerScope,
  type SalesOperationalRole,
} from './sales-v2-core.ts';
import type { NormalSalesRow, V2SalesSession, V2SalesStaffOption } from './session.ts';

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

const BUSINESS_TYPE_CHOICES: readonly UiFilterChoice[] = [
  { value: 'SALE', label: '销售' },
  { value: 'RETURN_EXCHANGE', label: '退货/换货' },
];

export function SalesListV2(p: {
  session: V2SalesSession;
  http: HttpQueryOptions;
  accountId: string;
  staffId: string;
  hallId?: string | null;
  role: SalesOperationalRole;
  resetFilterEpoch?: number;
  canCreate: boolean;
  canBatchApprove: boolean;
  canApproveRow: (row: NormalSalesRow) => boolean;
  newRequestKey: () => string;
  inventoryReader: InventoryReader;
  productReader: ProductReadOnlyReader;
  onOpen: (row: NormalSalesRow) => void;
  onCreate: () => void;
  denied: (error: HttpQueryError) => void;
}) {
  const query = p.session.list;
  const state = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot);
  const sessionRev = p.session.scope.identity.sessionRevision ?? '';
  const swrSeed = useMemo(
    () => readDocumentListSwrSnapshot<OrdinarySalesPage>('sales', p.accountId, sessionRev),
    [p.accountId, sessionRev],
  );

  const [draft, setDraft] = useState<SalesFilterDraft>(() => emptySalesFilter());
  const [applied, setApplied] = useState<SalesFilterDraft>(() => emptySalesFilter());
  const [pageSize, setPageSize] = useState<SalesQueryPageSize>(20);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [draftCount, setDraftCount] = useState<number | undefined>(() => {
    if (swrSeed?.draftCount !== undefined) {
      const n = Number(swrSeed.draftCount);
      if (Number.isSafeInteger(n) && n >= 0) return n;
    }
    return undefined;
  });
  const isDefaultFirstPage = pageSize === 20 && JSON.stringify(applied) === JSON.stringify(emptySalesFilter());
  const data = state.success?.data ?? (isDefaultFirstPage ? swrSeed ?? undefined : undefined);
  const busy = state.phase === 'loading' && !data;
  const requestedRef = useRef<{ sequence: number; draft: SalesFilterDraft } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const hallsRef = useSalesFilterReferences({ reader: p.session.references, scope: p.session.scope, kind: 'hall', denied: p.denied });
  const salespeopleRef = useSalesFilterReferences({
    reader: p.session.references,
    scope: p.session.scope,
    kind: 'salesperson',
    enabled: more || draft.salesperson.length > 0,
    denied: p.denied,
  });
  const warehousesRef = useSalesFilterReferences({
    reader: p.session.references,
    scope: p.session.scope,
    kind: 'warehouse',
    enabled: more || draft.warehouse.length > 0,
    denied: p.denied,
  });

  // Load staff hall mapping lazily with advanced filters (salesperson lives inside advancedFields)
  const [staffMeta, setStaffMeta] = useState<readonly V2SalesStaffOption[]>([]);
  const loadStaffMeta = more || draft.salesperson.length > 0;
  useEffect(() => {
    if (!p.session.scope.active || !loadStaffMeta || staffMeta.length > 0) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.session.scope.signal, ctrl.signal]);
    void p.session.readStaffOptions(signal).then(items => {
      if (!signal.aborted) setStaffMeta(items);
    }).catch(() => {});
    return () => ctrl.abort();
  }, [p.session, loadStaffMeta, staffMeta.length]);

  const warehouseOptions = useMemo(() => {
    const merged = [...new Map([...warehousesRef.items, ...draft.warehouse].map(w => [w.id, { id: w.id, name: w.label }])).values()];
    return buildSalesWarehousePickerOptions(merged, p.hallId ?? null);
  }, [warehousesRef.items, draft.warehouse, p.hallId]);

  const { recent: recentWarehouses, commit: commitRecentWarehouses } = useWarehouseHistory(
    `nj.erp.sales.recentWarehouses:${warehouseOptions.employeeWarehouseId || 'none'}`,
  );

  const hallChoices = useMemo<UiFilterChoice[]>(() => {
    const merged = [...new Map([...hallsRef.items, ...draft.hall].map(h => [h.id, { id: h.id, name: h.label }])).values()];
    return buildSalesHallChoices(merged, p.hallId ?? null);
  }, [hallsRef.items, draft.hall, p.hallId]);

  const salespersonChoices = useMemo<UiFilterChoice[]>(() => {
    const metaById = new Map(staffMeta.map(s => [s.id, s]));
    const merged = [...new Map([...salespeopleRef.items, ...draft.salesperson].map(s => [s.id, s])).values()];
    const enriched: V2SalesStaffOption[] = merged.map(s => {
      const m = metaById.get(s.id);
      return {
        id: s.id,
        name: s.label,
        hallId: m?.hallId ?? null,
        hallName: m?.hallName ?? null,
        role: m?.role ?? null,
      };
    });
    return buildSalesStaffChoices(enriched, { currentEmployeeId: p.staffId, currentHallId: p.hallId ?? null });
  }, [salespeopleRef.items, draft.salesperson, staffMeta, p.staffId, p.hallId]);

  const selectedListCustomer = useMemo(() => {
    const first = draft.customer[0];
    if (!first) return null;
    return {
      id: first.id,
      name: first.label,
      code: null,
      hallId: null,
      hallName: null,
      paymentMethodId: null,
      paymentMethodName: null,
    };
  }, [draft.customer]);

  const remoteProducts = useSalesRemoteProductSearch({
    inventoryReader: p.inventoryReader,
    productReader: p.productReader,
    scope: p.session.scope,
    selected: draft.products ?? [],
    denied: p.denied,
  });

  const execute = (parameters: SalesListQuery, chosen: SalesFilterDraft) => {
    const snap = structuredClone(chosen);
    void query.run(parameters);
    const req = query.getSnapshot().request;
    if (req) requestedRef.current = { sequence: req.sequence, draft: snap };
  };

  useEffect(() => {
    const success = state.success;
    if (success) {
      setPageSize(success.parameters.pageSize);
      const nextApplied = requestedRef.current?.sequence === success.sequence ? requestedRef.current.draft : applied;
      if (requestedRef.current?.sequence === success.sequence) {
        setApplied(nextApplied);
      }
      if (
        success.parameters.page === 1
        && success.parameters.pageSize === 20
        && JSON.stringify(nextApplied) === JSON.stringify(emptySalesFilter())
      ) {
        writeDocumentListSwrSnapshot('sales', p.accountId, sessionRev, success.data);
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
      execute(salesParameters(applied, pageSize), applied);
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
        filter: {
          startDate: null,
          endDate: null,
          statuses: ['DRAFT'],
          businessTypes: [],
          hallIds: [],
          salespersonIds: [],
          customerIds: [],
          warehouseIds: [],
          number: null,
        },
        page: 1,
        pageSize: 20,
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

  const setField = <K extends keyof SalesFilterDraft>(key: K, value: SalesFilterDraft[K]) =>
    setDraft(old => ({ ...old, [key]: value }));

  const size = state.success?.parameters.pageSize ?? pageSize;
  const run = (reset = false) => {
    try {
      const next = reset ? emptySalesFilter() : draft;
      const parameters = salesParameters(next, size);
      if (reset) {
        setDraft(next);
      } else {
        commitRecentWarehouses({ from: next.warehouse.map(w => w.id) });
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
  const facts = pageFacts(page, size, data?.exactTotal ?? null);
  const goto = (n: number) => {
    if (state.success && n >= 1 && BigInt(n) <= facts.pages) {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      execute({ ...state.success.parameters, page: n }, applied);
    }
  };

  const listResetKey = `${state.success?.sequence ?? 0}:${page}:${size}`;
  const rows = data?.items ?? [];

  // Batch approve mode
  const [batchMode, setBatchMode] = useState<'normal' | 'approve'>('normal');
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [batchNotice, setBatchNotice] = useState('');
  const [batchBanner, setBatchBanner] = useState('');
  const [batchError, setBatchError] = useState('');
  const [approveConfirmOpen, setApproveConfirmOpen] = useState(false);
  const [approveSubmitting, setApproveSubmitting] = useState(false);
  const [approveResult, setApproveResult] = useState<{ readonly succeededCount: number; readonly failures: readonly UiBatchApproveFailureRow[] } | null>(null);
  const approveKeyRef = useRef<string | null>(null);
  const lastResetEpochRef = useRef(p.resetFilterEpoch ?? 0);

  useEffect(() => {
    const next = p.resetFilterEpoch ?? 0;
    if (next > 0 && next !== lastResetEpochRef.current) {
      lastResetEpochRef.current = next;
      const fresh = emptySalesFilter();
      setDraft(fresh);
      setApplied(fresh);
      setError('');
      execute(salesParameters(fresh, pageSize), fresh);
    }
  }, [p.resetFilterEpoch]);

  useEffect(() => {
    setSelectedIds(new Set());
    setBatchNotice('');
  }, [listResetKey, batchMode]);

  const eligibleRows = useMemo(() => {
    if (batchMode !== 'approve') return [];
    return rows.filter(r => r.status === 'DRAFT' && r.dataset !== 'HISTORY' && p.canApproveRow(r));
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

  const selectedDueText = useMemo(() => {
    let due = 0n;
    for (const r of selectedRows) {
      if (r.netDue !== null) due += BigInt(r.netDue);
    }
    return salesMoney(due.toString());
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
        setBatchNotice(`单次最多选择 ${BATCH_LIMIT} 张销货单。`);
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
    const rowById = new Map<string, NormalSalesRow>(snap.map(r => [r.id, r]));
    const requestKey = approveKeyRef.current ?? p.newRequestKey();
    approveKeyRef.current = requestKey;
    setApproveSubmitting(true);
    setBatchError('');
    try {
      const http = createHttpJsonQuery({ ...p.http, timeoutMs: Math.max(p.http.timeoutMs ?? 0, 120_000) }, 512 * 1024);
      const res = await http.post<BatchApproveResponse>(
        '/sales/batch-approve',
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
            summary: r
              ? [salesHallLabel(r.hallName, r.hallId, r.historicalHallEvidence, r.dataset === 'HISTORY', r.historicalHallDiffersFromCurrent), r.salespersonName].filter(Boolean).join(' / ')
              : '',
            message: item.message ?? '审核未通过，请打开单据核对后再试。',
            ...(r ? { onOpen: () => p.onOpen(r) } : {}),
          };
        });
      if (failures.length > 0) setApproveResult({ succeededCount: res.succeededCount, failures });
      else setBatchBanner(`已成功批量审核 ${res.succeededCount} 张销货单。`);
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

  const totals = useDocumentListTotals({
    scope: p.session.scope,
    busy,
    filter: state.success?.parameters.filter ?? (data ? salesParameters(applied, pageSize).filter : null),
    exactTotal: data?.exactTotal ?? null,
    readRevision: data && 'readRevision' in data ? data.readRevision : null,
    listSequence: state.success?.sequence ?? (data ? 0 : null),
    bundledTotals: data && 'readRevision' in data ? (data.totals ?? null) : null,
    zeroTotals: { quantity: '0', incomingQuantity: '0', outgoingQuantity: '0', grossAmount: '0', orderDiscount: '0', netDue: '0' },
    readTotals: p.session.readTotals,
    onAccessFailure: p.denied,
    onConflictRetry: () => { if (!busy) refreshCurrent(); },
  });

  const mapRefIds = (ids: string[], pool: readonly SalesReference[], selected: readonly SalesReference[]): readonly SalesReference[] => {
    const byId = new Map<string, SalesReference>([...pool, ...selected].map(x => [x.id, x]));
    return ids.flatMap(id => {
      const hit = byId.get(id);
      return hit ? [hit] : [];
    });
  };

  const showCheckCol = batchMode === 'approve';
  const columns: UiDataColumn<NormalSalesRow>[] = [];
  if (showCheckCol) {
    columns.push({
      key: 'select',
      headerClassName: 'nj-check-col',
      className: 'nj-check-col',
      header: (
        <UiCheckbox
          aria-label="全选本页可审核销货单"
          checked={allSelected}
          indeterminate={someSelected}
          disabled={maxSelectable === 0 || approveSubmitting}
          onChange={toggleAll}
        />
      ),
      render: row => {
        const eligible = eligibleIdSet.has(row.id);
        const disabledReason = row.status !== 'DRAFT'
          ? '仅未审核单据支持批量审核'
          : row.dataset === 'HISTORY'
            ? '历史归档单据不支持批量审核'
            : '当前账号无权审核此单';
        return (
          <span title={!eligible ? disabledReason : undefined} onClick={e => e.stopPropagation()}>
            <UiCheckbox
              aria-label={`选择销货单 ${row.number}`}
              checked={activeIds.has(row.id)}
              disabled={!eligible || approveSubmitting}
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
      render: row => row.businessDate ?? '—',
    },
    {
      key: 'number',
      header: '销货单号',
      render: row => (
        <UiCellLink variant="number" onClick={e => { e.stopPropagation(); p.onOpen(row); }}>
          {row.number}
        </UiCellLink>
      ),
    },
    {
      key: 'status',
      header: '状态',
      className: 'sales-status-col',
      render: row => <UiDocumentStatus status={row.status} />,
    },
    {
      key: 'businessType',
      header: '业务类型',
      render: row => {
        const kind = classifySalesListRow(row);
        const cls = kind === 'RETURN' ? ' is-return' : kind === 'EXCHANGE' ? ' is-exchange' : '';
        return (
          <span className={`sales-type-badge${cls}`}>
            {formatSalesBusinessTypeCell(row)}
          </span>
        );
      },
    },
    {
      key: 'hall',
      header: '营业厅',
      cellTitle: row => salesHallLabel(row.hallName, row.hallId, row.historicalHallEvidence, row.dataset === 'HISTORY', row.historicalHallDiffersFromCurrent),
      render: row => salesHallLabel(row.hallName, row.hallId, row.historicalHallEvidence, row.dataset === 'HISTORY', row.historicalHallDiffersFromCurrent),
    },
    {
      key: 'customer',
      header: '客户',
      cellTitle: row => row.customerName ?? '',
      render: row => row.customerName ?? '—',
    },
    {
      key: 'salesperson',
      header: '营业员',
      cellTitle: row => row.salespersonName ?? '',
      render: row => row.salespersonName ?? '—',
    },
    {
      key: 'items',
      header: '商品信息',
      className: 'sales-items-col',
      render: row => <SalesListCategoryCell row={row} session={p.session} denied={p.denied} />,
    },
    {
      key: 'qty',
      header: '数量',
      headerClassName: 'nj-align-right',
      className: 'nj-align-right nj-tabular',
      render: row => {
        const kind = classifySalesListRow(row);
        const text = formatSalesListQtyCell(row);
        const cls = kind === 'RETURN' || text.startsWith('-')
          ? 'sales-neg-num'
          : kind === 'EXCHANGE'
            ? 'sales-exchange-num'
            : undefined;
        return <span className={cls}>{text}</span>;
      },
    },
    {
      key: 'netDue',
      header: '金额',
      headerClassName: 'nj-align-right sales-money-col',
      className: 'nj-align-right nj-tabular sales-money-col',
      render: row => {
        if (row.netDue === null) return '—';
        const formatted = formatSalesTableMoney(row.netDue);
        return <span className={formatted.startsWith('-') ? 'sales-neg-num' : undefined}>{formatted}</span>;
      },
    },
    { key: 'approvedBy', header: '审核人', cellTitle: row => row.approvedByName ?? '', render: row => row.approvedByName ?? '—' },
    {
      key: 'updatedAt',
      header: '最后更新',
      className: 'nj-tabular',
      render: row => (row.updatedAt ? formatSalesUpdatedMinute(row.updatedAt) : row.dataset === 'HISTORY' ? row.updatedLocalAt ?? '—' : '—'),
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
  ) : (
    <>
      {p.canBatchApprove ? (
        <UiButton disabled={busy} onClick={() => { setBatchBanner(''); setBatchError(''); setBatchMode('approve'); }}>批量审核</UiButton>
      ) : null}
      {p.canCreate ? (
        <UiButton type="primary" onClick={p.onCreate}>+ 新增销货单</UiButton>
      ) : null}
    </>
  );

  const statusChoices = useMemo(() => documentStatusChoices(draftCount), [draftCount]);
  const totalCountNum = data ? Number(data.exactTotal) : 0;
  const batchSummaryText = `共选中 ${selectedRows.length} 张销货单，应收净额合计 ¥${selectedDueText}。`;
  const batchImpactText = useMemo(() => describeSalesBatchApproveImpact(selectedRows), [selectedRows]);
  const refError = hallsRef.error || salespeopleRef.error || warehousesRef.error;

  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [page]);

  return (
    <UiListPage className="sales-list-page">
      <UiPageHeader title="销货单列表" actions={headerActions} />
      <UiFilterRegion aria-label="销货单筛选">
        <div inert={approveSubmitting}>
          <UiFilterBar
            className="sales-filters"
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
                    allowDisabledSelection={false}
                    products={remoteProducts.products}
                    searchPage={remoteProducts.searchPage}
                    readDetail={remoteProducts.readDetail}
                    historyKey={`nj.erp.sales.recentProducts:${p.accountId}`}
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
                key: 'hall',
                label: '营业厅',
                active: draft.hall.length > 0,
                render: id => (
                  <UiFilterSelect
                    id={id}
                    label="营业厅"
                    choices={hallChoices}
                    value={draft.hall.map(h => h.id)}
                    placeholder="全部营业厅"
                    onChange={ids => setField('hall', mapRefIds(ids, hallsRef.items, draft.hall))}
                  />
                ),
              },
              {
                key: 'customer',
                label: '客户',
                active: draft.customer.length > 0,
                render: () => {
                  const scope = resolveSalesListCustomerScope(p.role, draft.hall.map(h => h.id));
                  return <SalesCustomerSelectV2 session={p.session} hallId={scope.hallId} useListReferences={scope.useListReferences} value={selectedListCustomer} placeholder="搜索 / 选择客户" denied={p.denied} onSelect={hit => setField('customer', [{ id: hit.id, label: hit.name }])} onClear={() => setField('customer', [])} />;
                },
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
                    placeholder="输入销货单号模糊搜索"
                    onChange={number => setField('number', number)}
                    onPressEnter={() => run(false)}
                  />
                ),
              },
              {
                key: 'businessTypes',
                label: '业务类型',
                active: draft.businessTypes.length > 0,
                render: id => (
                  <UiFilterSelect
                    id={id}
                    label="业务类型"
                    choices={BUSINESS_TYPE_CHOICES}
                    value={[...draft.businessTypes]}
                    placeholder="全部类型"
                    onChange={next => setField('businessTypes', next as SalesBusinessTypeGroup[])}
                  />
                ),
              },
              {
                key: 'salesperson',
                label: '营业员',
                active: draft.salesperson.length > 0,
                render: id => (
                  <UiFilterSelect
                    id={id}
                    label="营业员"
                    choices={salespersonChoices}
                    value={draft.salesperson.map(s => s.id)}
                    placeholder="全部营业员"
                    onChange={ids => setField('salesperson', mapRefIds(ids, salespeopleRef.items, draft.salesperson))}
                  />
                ),
              },
              {
                key: 'warehouse',
                label: '出库仓',
                active: draft.warehouse.length > 0,
                render: id => (
                  <UiWarehousePicker
                    {...warehouseOptions}
                    id={id}
                    label="出库仓"
                    {...(recentWarehouses.from ? { recentIds: recentWarehouses.from } : {})}
                    valueKey="id"
                    value={draft.warehouse.map(w => w.id)}
                    onChange={ids => setField('warehouse', mapRefIds(ids, warehousesRef.items, draft.warehouse))}
                  />
                ),
              },
            ]}
          />
        </div>

        {refError ? (
          <UiBatchBar
            label="筛选候选"
            tone="primary"
            actions={
              <UiCellLink
                onClick={() => {
                  if (hallsRef.error) hallsRef.retry();
                  if (salespeopleRef.error) salespeopleRef.retry();
                  if (warehousesRef.error) warehousesRef.retry();
                }}
              >
                重试加载
              </UiCellLink>
            }
          >
            部分筛选项（营业厅/营业员/客户/仓库）加载失败，筛选候选暂不完整。
          </UiBatchBar>
        ) : null}
        {error ? <UiBatchBar label="筛选提示" tone="primary">{error}</UiBatchBar> : null}
        {batchBanner ? (
          <UiBatchBar label="已完成" tone="success" actions={<UiCellLink onClick={() => setBatchBanner('')}>关闭</UiCellLink>}>
            <span>{batchBanner}</span>
          </UiBatchBar>
        ) : null}
        {batchMode === 'approve' ? (
          <UiBatchBar
            label="批量审核"
            tone="success"
            actions={
              <>
                {selectedRows.length > 0 ? <UiCellLink disabled={approveSubmitting} onClick={() => setSelectedIds(new Set())}>清空选择</UiCellLink> : null}
                <UiCellLink disabled={approveSubmitting} onClick={() => setBatchMode('normal')}>退出</UiCellLink>
              </>
            }
          >
            {batchNotice ? <span>{batchNotice}</span> : null}
            <span>
              已选 <strong>{selectedRows.length}</strong> 张
              {selectedRows.length > 0
                ? `（应收净额合计 ¥${selectedDueText}）`
                : `（当前页共 ${eligibleRows.length} 张可审核）`}
            </span>
          </UiBatchBar>
        ) : null}
      </UiFilterRegion>

      <UiDataTable
        scrollRef={scrollRef}
        loading={busy}
        rows={rows}
        columns={columns}
        rowKey={row => documentRowKey(row)}
        ariaLabel={busy ? '正在读取销货单' : '销货单数据列表'}
        isRowSelected={row => showCheckCol && activeIds.has(row.id)}
        isRowInteractive={row => showCheckCol && eligibleIdSet.has(row.id) && !approveSubmitting}
        {...(showCheckCol ? { onRowClick: (row: NormalSalesRow) => { toggleRow(row.id); } } : {})}
        selectionTone="success"
        empty={
          <UiDocumentEmpty
            failed={Boolean(state.error)}
            emptySource={Boolean(
              data
              && !data.items.length
              && !draft.startDate
              && !draft.endDate
              && !draft.statuses.length
              && !draft.businessTypes.length
              && !draft.hall.length
              && !draft.salesperson.length
              && !draft.customer.length
              && !draft.warehouse.length
              && !(draft.products?.length)
              && !draft.number.trim(),
            )}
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
        pageSizeAriaLabel="每页销货单数量"
        totalLabel={data ? `共 ${salesCount(data.exactTotal)} 张` : '分页资料尚未读取'}
        summary={data ? renderSalesTotalsSummary(totals.state, totals.retry, busy) : undefined}
        onPageChange={goto}
        onPageSizeChange={next => {
          if (state.success) execute({ ...state.success.parameters, page: 1, pageSize: next as SalesQueryPageSize }, applied);
        }}
      />

      <UiBatchApproveModals
        confirmTitle="确认批量审核销货单"
        confirmWidth={660}
        resultWidth={680}
        numberColumnTitle="销货单号"
        numberColumnWidth={152}
        summaryColumnTitle="营业厅 / 营业员"
        metricColumnTitle="应收净额"
        metricColumnWidth={112}
        confirmOpen={approveConfirmOpen}
        submitting={approveSubmitting}
        error={batchError}
        summaryText={batchSummaryText}
        impactText={batchImpactText}
        items={selectedRows.map(r => ({
          id: r.id,
          number: r.number,
          summary: [
            salesHallLabel(r.hallName, r.hallId, r.historicalHallEvidence, r.dataset === 'HISTORY', r.historicalHallDiffersFromCurrent),
            r.salespersonName,
          ].filter(Boolean).join(' / '),
          metric: r.netDue === null ? '—' : `¥${salesMoney(r.netDue)}`,
        }))}
        result={approveResult}
        onCancelConfirm={() => setApproveConfirmOpen(false)}
        onConfirm={() => void submitBatchApprove()}
        onCloseResult={() => setApproveResult(null)}
      />
    </UiListPage>
  );
}
