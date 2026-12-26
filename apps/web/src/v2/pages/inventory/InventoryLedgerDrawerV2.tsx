import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { RoleSubject } from '../../../../../../packages/domain/src/roles.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import { resolveInventorySourceRoute } from '../../../documents/inventory-source-navigation.ts';
import type { InventoryCellTarget } from '../../../inventory/contracts.ts';
import { ledgerBalanceTransitionView, unrecordedLedgerBalance } from '../../../inventory/ledger-balance-transition-view.ts';
import { ledgerBusinessTypeLabel, ledgerBusinessTypeLabels } from '../../../inventory/ledger-business-type.ts';
import type { InventoryLedgerEntry, InventoryLedgerFilter, InventoryLedgerReader } from '../../../inventory/ledger-contracts.ts';
import { createInventoryLedgerQuery } from '../../../inventory/ledger-http-reader.ts';
import { formatQuantity } from '../../../inventory/model.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import {
  UiAlertBar,
  UiButton,
  UiCellLink,
  UiDataTable,
  UiDateRange,
  UiDrawer,
  UiEmpty,
  UiFilterField,
  UiFilterInput,
  UiPagination,
  UiSelect,
  type UiDataColumn,
} from '../../ui/index.ts';
import { canOpenLedgerSource } from './preferences.ts';

function formatShanghaiDay(time: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(time);
}

interface InventoryLedgerDrawerV2Props {
  readonly target: InventoryCellTarget;
  readonly quantity: string | null;
  readonly scope: ReadScope;
  readonly http: HttpQueryOptions;
  readonly reader: InventoryLedgerReader;
  readonly onAccessFailure: (error: HttpQueryError) => void;
  readonly onNavigateSource: (route: string) => void;
  readonly onClose: () => void;
}

export function InventoryLedgerDrawerV2(p: InventoryLedgerDrawerV2Props) {
  const [query] = useState(() => createInventoryLedgerQuery(p.scope, p.reader, p.onAccessFailure));
  const state = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot);

  const [draft, setDraft] = useState<InventoryLedgerFilter>(() => ({
    dateFrom: formatShanghaiDay(Date.now() - 30 * 86_400_000),
    dateTo: formatShanghaiDay(Date.now()),
    businessType: null,
    source: '',
  }));
  const [error, setError] = useState('');
  const [openingId, setOpeningId] = useState<string | null>(null);
  const navCtrlRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(false);
  const closedRef = useRef(false);

  const close = () => {
    closedRef.current = true;
    navCtrlRef.current?.abort();
    navCtrlRef.current = null;
    p.onClose();
  };

  const read = (page = 1, filter: InventoryLedgerFilter = draft) => {
    if (filter.dateFrom && filter.dateTo && filter.dateFrom > filter.dateTo) {
      setError('开始日期不能晚于结束日期');
      return;
    }
    setError('');
    void query.run({
      warehouseId: entityId('warehouse', p.target.warehouse.id),
      skuId: entityId('sku', p.target.skuId),
      pageSize: 20,
      after: null,
      page,
      filter,
    });
  };

  useEffect(() => {
    let active = true;
    mountedRef.current = true;
    queueMicrotask(() => {
      if (active && mountedRef.current) read(1);
    });
    return () => {
      active = false;
      mountedRef.current = false;
      navCtrlRef.current?.abort();
      navCtrlRef.current = null;
      query.cancel();
      queueMicrotask(() => {
        if (!mountedRef.current) query.dispose();
      });
    };
  }, [query]);

  const data = state.success?.data;
  const busy = state.phase === 'loading';

  const roleSubject: RoleSubject = useMemo(
    () => ({
      role: p.scope.identity.role ?? '',
      ...(p.scope.identity.roles ? { roles: p.scope.identity.roles } : {}),
    }),
    [p.scope.identity.role, p.scope.identity.roles],
  );

  const businessTypeChoices = useMemo(
    () => [
      { value: '', label: '全部类型' },
      ...Object.entries(ledgerBusinessTypeLabels).map(([value, label]) => ({ value, label })),
    ],
    [],
  );

  const handleOpenSource = async (entry: InventoryLedgerEntry) => {
    if (!mountedRef.current || closedRef.current || !p.scope.active || openingId === entry.id) return;
    if (!canOpenLedgerSource(entry, roleSubject)) return;
    navCtrlRef.current?.abort();
    const ctrl = new AbortController();
    navCtrlRef.current = ctrl;
    setOpeningId(entry.id);
    setError('');
    try {
      const route = await resolveInventorySourceRoute({
        http: p.http,
        scope: p.scope,
        entry,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted || !mountedRef.current || closedRef.current || !p.scope.active) return;
      if (route) {
        close();
        p.onNavigateSource(route);
      } else {
        setError('这张单据暂时打不开。');
      }
    } catch (err) {
      if (ctrl.signal.aborted || !mountedRef.current || closedRef.current) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
        p.onAccessFailure(err);
        return;
      }
      setError('没打开这张单据，点一下编号再试。');
    } finally {
      if (navCtrlRef.current === ctrl) navCtrlRef.current = null;
      if (mountedRef.current && !closedRef.current) setOpeningId(null);
    }
  };

  const columns: UiDataColumn<InventoryLedgerEntry>[] = [
    {
      key: 'date',
      header: '业务日期',
      className: 'nj-tabular',
      render: entry => entry.display?.date ?? entry.businessDate,
    },
    {
      key: 'type',
      header: '业务类型',
      render: entry => ledgerBusinessTypeLabel(entry),
    },
    {
      key: 'delta',
      header: '变化',
      headerClassName: 'nj-align-right',
      className: 'nj-align-right nj-tabular',
      render: entry => {
        const neg = entry.quantityDelta.startsWith('-');
        return (
          <span className={neg ? 'inv-v2-delta-neg' : 'inv-v2-delta-pos'}>
            {neg ? '' : '+'}
            {formatQuantity(entry.quantityDelta)}
          </span>
        );
      },
    },
    {
      key: 'transition',
      header: '变化前 → 后',
      className: 'nj-tabular nj-muted-cell',
      render: entry => {
        const transition = entry.display?.balanceTransition;
        if (transition?.state === 'KNOWN') return ledgerBalanceTransitionView(transition).text;
        if (transition?.reason !== 'NO_RECORDED_BALANCE_TRANSITION') return <span className="v2-cell-muted">暂未记录</span>;
        const view = unrecordedLedgerBalance(entry.eventKind, entry.source.kind);
        return <span className="v2-cell-muted" title={view.title}>{view.text}</span>;
      },
    },
    {
      key: 'source',
      header: '来源单据',
      render: entry => {
        const num = entry.display?.sourceNumber;
        if (!num) return <span className="nj-muted-cell">未记录</span>;
        if (canOpenLedgerSource(entry, roleSubject)) {
          return (
            <UiCellLink
              variant="number"
              disabled={openingId === entry.id}
              onClick={() => void handleOpenSource(entry)}
            >
              {num}
            </UiCellLink>
          );
        }
        return num;
      },
    },
    {
      key: 'operator',
      header: '操作人',
      className: 'nj-muted-cell',
      render: entry => entry.display?.operator.name ?? '未记录',
    },
  ];

  const totalNum = data?.filteredTotal ? Number(data.filteredTotal) : 0;

  return (
    <UiDrawer
      visible
      width="min(calc(100vw - 48px), 1080px)"
      className="inv-v2-ledger-drawer"
      title="库存流水"
      closeLabel="关闭库存流水"
      onClose={close}
    >
      <div className="inv-v2-ledger-identity">
        <strong>{p.target.productLabel}</strong>
        <span>
          {p.target.color.label} · {p.target.fit.label} · {p.target.size.label} · {p.target.warehouse.label} · 当前库存{' '}
          {p.quantity !== null ? formatQuantity(p.quantity) : '未知'}
        </span>
      </div>

      <form
        className="inv-v2-ledger-filter"
        onSubmit={e => {
          e.preventDefault();
        }}
      >
        <UiFilterField label="业务日期">
          <UiDateRange
            label="业务日期"
            start={draft.dateFrom ?? ''}
            end={draft.dateTo ?? ''}
            onChange={(start, end) => setDraft(old => ({ ...old, dateFrom: start || null, dateTo: end || null }))}
          />
        </UiFilterField>
        <UiFilterField label="业务类型">
          <UiSelect
            ariaLabel="业务类型"
            value={draft.businessType ?? ''}
            choices={businessTypeChoices}
            placeholder="全部类型"
            onChange={val =>
              setDraft(old => ({ ...old, businessType: (val || null) as InventoryLedgerFilter['businessType'] }))
            }
          />
        </UiFilterField>
        <UiFilterField label="来源单据">
          <UiFilterInput
            aria-label="来源单据"
            placeholder="输入单据编号"
            value={draft.source}
            onChange={source => setDraft(old => ({ ...old, source }))}
          />
        </UiFilterField>
        <UiButton type="primary" loading={busy} onClick={() => read(1)}>
          查询
        </UiButton>
      </form>

      {openingId ? <UiAlertBar tone="info" label="跳转中">正在打开来源单据…</UiAlertBar> : null}

      {error || state.phase === 'error' ? (
        <UiAlertBar
          tone="danger"
          label="提示"
          actions={
            state.phase === 'error' ? (
              <UiButton
                type="text"
                onClick={() => read(state.request?.parameters.page ?? 1, state.request?.parameters.filter ?? draft)}
              >
                再试一次
              </UiButton>
            ) : undefined
          }
        >
          {error || '库存流水没查出来，请再试一次。'}
        </UiAlertBar>
      ) : null}

      <UiDataTable
        className="inv-v2-ledger-table"
        ariaLabel="库存流水列表"
        loading={busy}
        rows={data?.entries ?? []}
        columns={columns}
        rowKey={entry => entry.id}
        empty={<UiEmpty message={state.phase === 'success' ? '所选时段暂无库存变动，可拉宽业务日期再查' : state.phase === 'error' ? '库存流水加载失败' : '正在加载库存流水…'} />}
      />

      <UiPagination
        className="inv-v2-ledger-footer"
        total={totalNum}
        current={data?.page ?? 1}
        pageSize={20}
        pageSizes={[20]}
        unit="条"
        totalLabel={
          busy
            ? '正在读取库存流水…'
            : data
              ? `${state.phase === 'error' ? '上一次成功查询：' : ''}共 ${data.filteredTotal} 条`
              : state.phase === 'error' ? '库存流水加载失败' : '正在加载库存流水…'
        }
        onPageChange={nextPage => {
          if (state.success?.parameters.filter) read(nextPage, state.success.parameters.filter);
        }}
        onPageSizeChange={() => {}}
      />
    </UiDrawer>
  );
}
