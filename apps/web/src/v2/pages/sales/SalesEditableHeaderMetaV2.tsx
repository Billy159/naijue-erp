import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CurrentSalesReferenceItem } from '../../../../../../packages/application/src/current-form-ports.ts';
import { isSalespersonOnly } from '../../../../../../packages/domain/src/roles.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import { salesBusinessMode, type SalesBusinessMode } from '../../../current-form/sales-business-mode.ts';
import type { SalesDetailDto } from '../../../sales/contracts.ts';
import { HistoricalHallNote } from '../../../sales/historical-hall-note.tsx';
import { HttpQueryError } from '../../../transport/http-query.ts';
import {
  UiAlertBar,
  UiButton,
  UiCellLink,
  UiDatePicker,
  UiFilterInput,
  UiModal,
  UiSelect,
  UiStatusTag,
  UiWarehousePicker,
} from '../../ui/index.ts';
import {
  buildSalesHallChoices,
  buildSalesStaffChoices,
  buildSalesWarehousePickerOptions,
} from './adapters.ts';
import { SalesCustomerSelectV2 } from './SalesCustomerSelectV2.tsx';
import {
  computeSalesCreditStatus,
  formatBalanceText,
  formatCreditLimitText,
  formatMinorToYuan,
  formatSalesPaymentStatusText,
  isNonRetailCustomer,
  parseYuanToMinor,
  type SalesLiveMoneySummary,
  type SalesRoleCapabilities,
} from './sales-v2-core.ts';
import type { SalesMatrixSnapshot, V2SalesSession, V2SalesStaffOption } from './session.ts';

const PAY_PLUS_ICON = (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </svg>
);

const PAY_REMOVE_ICON = (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </svg>
);

export interface SalesHeaderFieldErrors {
  hall?: string;
  salesperson?: string;
  customer?: string;
  warehouse?: string;
  orderDiscount?: string;
  settlement?: string;
}

async function withTransientRetry<T>(task: () => Promise<T>, signal: AbortSignal): Promise<T> {
  try {
    return await task();
  } catch (err) {
    if (signal.aborted || (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind))) {
      throw err;
    }
    await new Promise<void>(resolve => {
      const t = window.setTimeout(resolve, 280);
      signal.addEventListener('abort', () => { window.clearTimeout(t); resolve(); }, { once: true });
    });
    if (signal.aborted) throw err;
    return task();
  }
}

export function SalesEditableHeaderMetaV2(p: {
  session: V2SalesSession;
  state: SalesMatrixSnapshot;
  principal: AuthenticationPrincipal;
  caps: SalesRoleCapabilities;
  denied: (error: HttpQueryError) => void;
  busy: boolean;
  originalDetail?: SalesDetailDto | null;
  fieldErrors: SalesHeaderFieldErrors;
  onClearFieldError: (key: keyof SalesHeaderFieldErrors) => void;
  money: SalesLiveMoneySummary;
  creditStatus: ReturnType<typeof computeSalesCreditStatus>;
  nonRetail: boolean;
  defaultsLoading?: boolean;
  extraAlerts: ReactNode;
}) {
  const m = p.session.matrix;
  const { draft } = p.state;
  const isReturn = draft.businessType === 'RETURN';
  const hallIdValue = draft.hall?.id ?? null;
  const lockOwnHall = isSalespersonOnly(p.principal);

  const [halls, setHalls] = useState<readonly CurrentSalesReferenceItem[]>([]);
  const [warehouses, setWarehouses] = useState<readonly CurrentSalesReferenceItem[]>([]);
  const [staffList, setStaffList] = useState<readonly V2SalesStaffOption[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<readonly CurrentSalesReferenceItem[]>([]);
  const [accountsByMethod, setAccountsByMethod] = useState<ReadonlyMap<string, readonly CurrentSalesReferenceItem[]>>(() => new Map());
  const autoFillAccountForMethodRef = useRef<Set<string>>(new Set());
  const [baseRefError, setBaseRefError] = useState(false);
  const [hallRefError, setHallRefError] = useState(false);
  const refError = baseRefError || hallRefError;
  const [retailCustomerLoading, setRetailCustomerLoading] = useState(false);
  const [refRetry, setRefRetry] = useState(0);
  const [retailCustomerAlert, setRetailCustomerAlert] = useState('');
  const [typeSwitchTarget, setTypeSwitchTarget] = useState<SalesBusinessMode | null>(null);
  const [customerSwitchPrompt, setCustomerSwitchPrompt] = useState<CurrentSalesReferenceItem | null>(null);
  const [roundOffExpanded, setRoundOffExpanded] = useState(false);
  const roundOffInputRef = useRef<HTMLInputElement>(null);
  const hallSyncSeqRef = useRef(0);
  const hallSyncCtrlRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    hallSyncCtrlRef.current?.abort();
    hallSyncCtrlRef.current = null;
  }, []);

  // Load halls & staff with automatic single retry on transient errors
  useEffect(() => {
    const scope = p.session.scope;
    if (!scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    setBaseRefError(false);
    const loadAllHalls = async () => {
      const all: CurrentSalesReferenceItem[] = [];
      for (let page = 1; page <= 20; page++) {
        const res = await p.session.current.readSalesReferences({ kind: 'hall', hallId: null, search: '', page, pageSize: 20 }, signal);
        if (signal.aborted) return null;
        all.push(...res.items);
        if (BigInt(page * 20) >= res.exactTotal || res.items.length < 20) break;
      }
      return all;
    };
    let hadErr = false;
    const onErr = (err: unknown) => {
      if (signal.aborted) return null;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else hadErr = true;
      return null;
    };
    void Promise.all([
      withTransientRetry(loadAllHalls, signal).catch(onErr),
      withTransientRetry(() => p.session.readStaffOptions(signal), signal).catch(onErr),
    ]).then(([hList, sList]) => {
      if (signal.aborted) return;
      if (hList) setHalls(hList);
      if (sList) setStaffList(sList);
      setBaseRefError(hadErr);
    });
    return () => ctrl.abort();
  }, [p.session, p.denied, refRetry]);

  // Load hall-scoped warehouses & payment methods
  useEffect(() => {
    const scope = p.session.scope;
    if (!scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    setHallRefError(false);
    const effectiveHallId = hallIdValue ?? (lockOwnHall ? p.principal.hallId : null);
    const typedHallId = effectiveHallId ? entityId('hall', effectiveHallId) : null;

    const loadAll = async (kind: 'warehouse' | 'paymentMethod') => {
      const all: CurrentSalesReferenceItem[] = [];
      for (let page = 1; page <= 20; page++) {
        const res = await p.session.current.readSalesReferences({ kind, hallId: typedHallId, search: '', page, pageSize: 20 }, signal);
        if (signal.aborted) return null;
        all.push(...res.items);
        if (BigInt(page * 20) >= res.exactTotal || res.items.length < 20) break;
      }
      return all;
    };
    let hadErr = false;
    const onErr = (err: unknown) => {
      if (signal.aborted) return null;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else hadErr = true;
      return null;
    };
    void Promise.all([
      withTransientRetry(() => loadAll('warehouse'), signal).catch(onErr),
      withTransientRetry(() => loadAll('paymentMethod'), signal).catch(onErr),
    ]).then(([whs, methods]) => {
      if (signal.aborted) return;
      if (whs) {
        setWarehouses(whs);
        const ownWh = lockOwnHall && effectiveHallId ? whs.filter(w => w.hallId === effectiveHallId) : [];
        if (ownWh.length === 1 && !m.getSnapshot().draft.warehouse) m.setWarehouse(ownWh[0]!, { auto: true });
      }
      if (methods) setPaymentMethods(methods);
      setHallRefError(hadErr);
    });
    return () => ctrl.abort();
  }, [p.session.current, p.session.scope, hallIdValue, p.principal.hallId, lockOwnHall, p.denied, refRetry]);

  // Load payment accounts for all methods currently referenced in settlements
  const methodIdsWanted = JSON.stringify(
    [...new Set(draft.settlements.map(s => s.method?.id).filter((id): id is string => Boolean(id)))].sort(),
  );
  useEffect(() => {
    const scope = p.session.scope;
    const ids = JSON.parse(methodIdsWanted) as string[];
    if (!scope.active || ids.length === 0) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    const typedHallId = hallIdValue ? entityId('hall', hallIdValue) : null;
    void Promise.all(ids.map(async mid => {
      try {
        const all: CurrentSalesReferenceItem[] = [];
        for (let page = 1; page <= 10; page++) {
          const res = await p.session.current.readSalesReferences({
            kind: 'paymentAccount',
            hallId: typedHallId,
            paymentMethodId: entityId('paymentMethod', mid),
            search: '',
            page,
            pageSize: 20,
          }, signal);
          if (signal.aborted) return [mid, null] as const;
          all.push(...res.items);
          if (BigInt(page * 20) >= res.exactTotal || res.items.length < 20) break;
        }
        return [mid, all] as const;
      } catch (err) {
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
        return [mid, null] as const;
      }
    })).then(results => {
      if (signal.aborted) return;
      setAccountsByMethod(prev => {
        const next = new Map(prev);
        for (const [mid, list] of results) {
          if (list) next.set(`${hallIdValue ?? ''}:${mid}`, list);
        }
        return next;
      });
      const resultMap = new Map(results.filter((entry): entry is readonly [string, CurrentSalesReferenceItem[]] => entry[1] !== null));
      const latestSettlements = m.getSnapshot().draft.settlements;
      for (const row of latestSettlements) {
        if (!row.method || row.account) continue;
        const token = `${row.key}:${row.method.id}`;
        if (!autoFillAccountForMethodRef.current.has(token) && !autoFillAccountForMethodRef.current.has(`*:${row.method.id}`)) continue;
        const list = resultMap.get(row.method.id);
        if (!list?.length) continue;
        const recommended = list.filter(a => a.isRecommended);
        const picked = recommended.length === 1 ? recommended[0] : (list.length === 1 ? list[0] : null);
        if (picked) m.setSettlementAccount(row.key, picked);
        autoFillAccountForMethodRef.current.delete(token);
        autoFillAccountForMethodRef.current.delete(`*:${row.method.id}`);
      }
    });
    return () => ctrl.abort();
  }, [methodIdsWanted, hallIdValue, p.session.current, p.session.scope, p.denied, m]);

  const lockedHallId = lockOwnHall ? (p.principal.hallId ?? draft.hall?.id ?? null) : null;
  const ownHallLabel = draft.hall?.name ?? halls.find(h => h.id === p.principal.hallId)?.name ?? '—';
  const scopedStaffList = useMemo(() => (lockOwnHall && lockedHallId ? staffList.filter(st => st.hallId === lockedHallId) : staffList), [staffList, lockOwnHall, lockedHallId]);
  const scopedWarehouses = useMemo(() => (lockOwnHall && lockedHallId ? warehouses.filter(w => w.hallId === lockedHallId) : warehouses), [warehouses, lockOwnHall, lockedHallId]);
  const hallChoices = useMemo(() => buildSalesHallChoices(draft.hall && !halls.some(h => h.id === draft.hall!.id) ? [draft.hall, ...halls] : halls, p.principal.hallId), [halls, draft.hall, p.principal.hallId]);
  const staffChoices = useMemo(() => buildSalesStaffChoices(scopedStaffList, { currentEmployeeId: p.session.currentEmployee.id, currentHallId: lockedHallId ?? draft.hall?.id ?? p.principal.hallId }, draft.salesperson ? { id: draft.salesperson.id, name: draft.salesperson.name } : null), [scopedStaffList, p.session.currentEmployee.id, lockedHallId, draft.hall?.id, p.principal.hallId, draft.salesperson]);
  const warehouseOptions = useMemo(() => buildSalesWarehousePickerOptions(draft.warehouse && !scopedWarehouses.some(w => w.id === draft.warehouse!.id) ? [draft.warehouse, ...scopedWarehouses] : scopedWarehouses, lockedHallId ?? draft.hall?.id ?? p.principal.hallId), [scopedWarehouses, draft.warehouse, lockedHallId, draft.hall?.id, p.principal.hallId]);

  // Race-safe settlement default sync (used when switching wholesale -> retail or business mode)
  const syncHallSettlement = useCallback(async (nextHallId: string) => {
    const scope = p.session.scope;
    if (!scope.active || !m.canAutoUpdateSettlement() || isNonRetailCustomer(m.getSnapshot().draft.customer)) return;
    hallSyncCtrlRef.current?.abort();
    const ctrl = new AbortController();
    hallSyncCtrlRef.current = ctrl;
    const seq = ++hallSyncSeqRef.current;
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    const typedHallId = entityId('hall', nextHallId);
    try {
      const methodsRes = await p.session.current.readSalesReferences({ kind: 'paymentMethod', hallId: typedHallId, search: '', page: 1, pageSize: 20 }, signal);
      if (signal.aborted || seq !== hallSyncSeqRef.current || m.getSnapshot().draft.hall?.id !== nextHallId) return;
      if (!m.canAutoUpdateSettlement() || isNonRetailCustomer(m.getSnapshot().draft.customer)) return;
      const recM = methodsRes.recommendationAvailability === 'AVAILABLE' ? methodsRes.items.filter(r => r.isRecommended === true) : [];
      const pickM = recM.length === 1
        ? recM[0]
        : (methodsRes.items.length === 1 || p.caps.lockRetailCustomer ? methodsRes.items[0] : undefined);
      if (!pickM) {
        m.clearUntouchedAutoSettlement();
        return;
      }
      const acctsRes = await p.session.current.readSalesReferences({
        kind: 'paymentAccount',
        hallId: typedHallId,
        paymentMethodId: entityId('paymentMethod', pickM.id),
        search: '',
        page: 1,
        pageSize: 20,
      }, signal);
      if (signal.aborted || seq !== hallSyncSeqRef.current || m.getSnapshot().draft.hall?.id !== nextHallId) return;
      if (!m.canAutoUpdateSettlement() || isNonRetailCustomer(m.getSnapshot().draft.customer)) return;
      const recA = acctsRes.recommendationAvailability === 'AVAILABLE' ? acctsRes.items.filter(r => r.isRecommended === true) : [];
      const pickA = recA.length === 1 ? recA[0] : (acctsRes.items.length === 1 || p.caps.lockRetailCustomer ? acctsRes.items[0] : undefined);
      if (pickA) m.applyAutoSettlement(pickM, pickA);
      else m.clearUntouchedAutoSettlement();
    } catch { /* non-fatal */ }
  }, [p.session, p.caps.lockRetailCustomer, m]);

  // Race-safe hall cascade sync: links hall -> default retail customer -> default settlement
  const syncHallDependents = useCallback(async (nextHallId: string) => {
    const scope = p.session.scope;
    if (!scope.active) return;
    hallSyncCtrlRef.current?.abort();
    const ctrl = new AbortController();
    hallSyncCtrlRef.current = ctrl;
    const seq = ++hallSyncSeqRef.current;
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    const typedHallId = entityId('hall', nextHallId);
    setRetailCustomerAlert('');
    setRetailCustomerLoading(true);
    try {
      const [custRes, methodsRes] = await Promise.all([
        p.session.current.readSalesReferences({ kind: 'customer', hallId: typedHallId, search: '', page: 1, pageSize: 20 }, signal).catch(() => null),
        p.session.current.readSalesReferences({ kind: 'paymentMethod', hallId: typedHallId, search: '', page: 1, pageSize: 20 }, signal).catch(() => null),
      ]);
      if (signal.aborted || seq !== hallSyncSeqRef.current || m.getSnapshot().draft.hall?.id !== nextHallId) return;

      if (p.caps.lockRetailCustomer) {
        if (custRes && custRes.items.length === 1) {
          if (m.getSnapshot().draft.customer?.id !== custRes.items[0]!.id) {
            await m.applyCustomer(custRes.items[0]!, false, { auto: true });
          }
        } else if (custRes) {
          if (m.getSnapshot().draft.customer) m.clearCustomer();
          setRetailCustomerAlert('当前营业厅未配置默认零售客户，请联系管理员在「营业厅与仓库」中设置。');
        }
      } else if (custRes && m.canAutoUpdateCustomer()) {
        const recC = custRes.recommendationAvailability === 'AVAILABLE' ? custRes.items.filter(c => c.isRecommended === true) : [];
        const pickCust = recC.length === 1 ? recC[0] : (custRes.items.length === 1 ? custRes.items[0] : undefined);
        if (pickCust && !isNonRetailCustomer(pickCust)) {
          if (m.getSnapshot().draft.customer?.id !== pickCust.id) {
            await m.applyCustomer(pickCust, false, { auto: true });
          }
        } else if (m.isAutoCustomer(m.getSnapshot().draft.customer?.id)) {
          m.clearAutoCustomer();
        }
      }

      if (signal.aborted || seq !== hallSyncSeqRef.current || m.getSnapshot().draft.hall?.id !== nextHallId) return;

      const latestCust = m.getSnapshot().draft.customer;
      if (isNonRetailCustomer(latestCust)) {
        m.clearUntouchedAutoSettlement();
      } else if (m.canAutoUpdateSettlement() && methodsRes) {
        const recM = methodsRes.recommendationAvailability === 'AVAILABLE' ? methodsRes.items.filter(r => r.isRecommended === true) : [];
        const pickM = recM.length === 1
          ? recM[0]
          : (methodsRes.items.length === 1 || p.caps.lockRetailCustomer ? methodsRes.items[0] : undefined);
        if (!pickM) {
          m.clearUntouchedAutoSettlement();
        } else {
          const acctsRes = await p.session.current.readSalesReferences({
            kind: 'paymentAccount',
            hallId: typedHallId,
            paymentMethodId: entityId('paymentMethod', pickM.id),
            search: '',
            page: 1,
            pageSize: 20,
          }, signal).catch(() => null);
          if (signal.aborted || seq !== hallSyncSeqRef.current || m.getSnapshot().draft.hall?.id !== nextHallId) return;
          if (!m.canAutoUpdateSettlement() || isNonRetailCustomer(m.getSnapshot().draft.customer)) return;
          if (acctsRes) {
            const recA = acctsRes.recommendationAvailability === 'AVAILABLE' ? acctsRes.items.filter(r => r.isRecommended === true) : [];
            const pickA = recA.length === 1 ? recA[0] : (acctsRes.items.length === 1 || p.caps.lockRetailCustomer ? acctsRes.items[0] : undefined);
            if (pickA) m.applyAutoSettlement(pickM, pickA);
            else m.clearUntouchedAutoSettlement();
          }
        }
      }
    } catch { /* non-fatal */ } finally {
      if (!signal.aborted && seq === hallSyncSeqRef.current) setRetailCustomerLoading(false);
    }
  }, [p.session, p.caps.lockRetailCustomer, m]);

  const customerLookupPending = Boolean(p.defaultsLoading || retailCustomerLoading);
  useEffect(() => {
    if (!p.caps.lockRetailCustomer || !hallIdValue || draft.customer || retailCustomerAlert || customerLookupPending) return;
    const t = window.setTimeout(() => { if (!m.getSnapshot().draft.customer && m.getSnapshot().draft.hall?.id === hallIdValue) void syncHallDependents(hallIdValue); }, 260);
    return () => window.clearTimeout(t);
  }, [p.caps.lockRetailCustomer, hallIdValue, draft.customer, retailCustomerAlert, customerLookupPending, m, syncHallDependents]);

  const roundOffBlocked = Boolean(draft.historicalSaleOrigin) || isReturn || p.money.hasNegativeQty;
  useEffect(() => {
    if (roundOffBlocked && p.fieldErrors.orderDiscount) {
      p.onClearFieldError('orderDiscount');
    }
  }, [roundOffBlocked, p.fieldErrors.orderDiscount, p.onClearFieldError]);

  const paymentRows = draft.settlements.length > 0 ? draft.settlements : [null];
  const canToggleCreditSale = !p.caps.disallowZeroCreditSale && p.nonRetail && !draft.isCutoffHistory;
  const isCreditSale = canToggleCreditSale && p.state.explicitCreditSale;
  const paymentStatusText = draft.rows.length > 0 || draft.settlements.length > 0 ? formatSalesPaymentStatusText(p.money) : '';
  const paymentStatusTone = p.money.balanced
    ? 'is-balanced'
    : (p.money.differenceMinor !== null && p.money.differenceMinor < 0n && !isReturn ? 'is-over' : 'is-unbalanced');
  const paymentMethodChoices = useMemo(
    () => paymentMethods.map(pm => ({ value: pm.id, label: pm.name, ...(pm.isRecommended ? { badge: '推荐' } : {}) })),
    [paymentMethods],
  );

  const canQuickRoundOff = !p.busy
    && !roundOffBlocked
    && p.money.unpricedRowCount === 0
    && !p.money.discountInvalid
    && p.money.settledMinor !== null
    && p.money.settledMinor > 0n
    && p.money.differenceMinor !== null
    && p.money.differenceMinor > 0n
    && p.money.grossMinor >= p.money.orderDiscountMinor + p.money.differenceMinor;
  const showRoundOffTop = !isReturn;
  const showBalanceSlot = p.creditStatus.showBalance && !p.caps.lockRetailCustomer;
  const hasNonZeroRoundOff = p.money.orderDiscountMinor > 0n;
  const showRoundOffInline = showRoundOffTop
    && !roundOffBlocked
    && (roundOffExpanded || hasNonZeroRoundOff || p.money.discountInvalid || Boolean(p.fieldErrors.orderDiscount));

  const renderRoundOffControl = () => {
    if (!showRoundOffTop || roundOffBlocked) return null;
    if (!showRoundOffInline) {
      return (
        <button
          type="button"
          className="sales-roundoff-toggle"
          disabled={p.busy}
          title="如有零头优惠，点此填写整单抹零"
          onClick={() => {
            setRoundOffExpanded(true);
            requestAnimationFrame(() => {
              roundOffInputRef.current?.focus();
              roundOffInputRef.current?.select();
            });
          }}
        >
          + 抹零
        </button>
      );
    }
    return (
      <div className={`nj-field-err-wrap sales-roundoff-inline-wrap${p.fieldErrors.orderDiscount ? ' is-field-error' : ''}`}>
        <div className={`sales-roundoff-box sales-roundoff-box--inline${p.money.discountInvalid ? ' is-invalid' : ''}${p.busy ? ' is-disabled' : ''}`}>
          <span className="sales-roundoff-prefix" aria-hidden="true">抹零 ¥</span>
          <input
            ref={roundOffInputRef}
            type="text"
            inputMode="decimal"
            aria-label="抹零"
            className="sales-pay-amt-input"
            placeholder="0.00"
            disabled={p.busy}
            value={draft.orderDiscount}
            onFocus={e => e.currentTarget.select()}
            onChange={e => {
              p.onClearFieldError('orderDiscount');
              m.setHeader({ orderDiscount: e.target.value });
            }}
            onBlur={() => {
              const current = m.getSnapshot().draft.orderDiscount;
              const raw = current.trim();
              if (raw === '') return;
              const parsed = parseYuanToMinor(raw.endsWith('.') ? raw.slice(0, -1) : raw);
              if (parsed !== null) {
                const formatted = formatMinorToYuan(parsed);
                if (formatted !== current) m.setHeader({ orderDiscount: formatted });
              }
            }}
          />
          {!hasNonZeroRoundOff && !p.money.discountInvalid && !p.fieldErrors.orderDiscount ? (
            <button
              type="button"
              className="sales-roundoff-close"
              aria-label="收起抹零"
              title="收起抹零"
              disabled={p.busy}
              onClick={() => {
                p.onClearFieldError('orderDiscount');
                m.setHeader({ orderDiscount: '0.00' });
                setRoundOffExpanded(false);
              }}
            >
              ×
            </button>
          ) : null}
        </div>
        {p.fieldErrors.orderDiscount ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.orderDiscount}</span> : null}
      </div>
    );
  };

  const afterCustomerApplied = (ok: boolean, picked: CurrentSalesReferenceItem, hadHallBefore: boolean) => {
    if (!ok) return;
    const after = m.getSnapshot().draft;
    if (!after.hall) return;
    if (!hadHallBefore || !after.warehouse) {
      void syncHallDependents(after.hall.id);
    } else if (!isNonRetailCustomer(picked) && m.canAutoUpdateSettlement()) {
      void syncHallSettlement(after.hall.id);
    }
  };

  const applyBusinessModeChange = (nextMode: SalesBusinessMode) => {
    p.onClearFieldError('orderDiscount');
    m.setBusinessMode(nextMode);
    const after = m.getSnapshot().draft;
    if (after.hall && !isNonRetailCustomer(after.customer)) {
      void syncHallSettlement(after.hall.id);
    }
  };

  return (
    <>
      <div className="td-doc-meta is-editable sales-meta-card">
        <div className="sales-meta-grid">
          <div className="td-meta-field sales-span-4">
            <span className="td-meta-label">单据日期 <em className="td-req">*</em></span>
            <UiDatePicker
              ariaLabel="单据日期"
              value={draft.businessDate}
              allowClear={false}
              disabled={p.busy}
              onChange={businessDate => m.setHeader({ businessDate })}
            />
          </div>

          <div className="td-meta-field sales-span-3">
            <span className="td-meta-label">业务类型 <em className="td-req">*</em></span>
            <UiSelect
              ariaLabel="业务类型"
              value={salesBusinessMode(draft.businessType)}
              allowClear={false}
              showSearch={false}
              disabled={p.busy || Boolean(draft.historicalSaleOrigin)}
              choices={[
                { value: 'SALE', label: '销售' },
                { value: 'RETURN_EXCHANGE', label: '退货' },
              ]}
              onChange={raw => {
                const nextMode: SalesBusinessMode = raw === 'RETURN_EXCHANGE' ? 'RETURN_EXCHANGE' : 'SALE';
                if (nextMode === salesBusinessMode(draft.businessType)) return;
                if (draft.rows.length > 0) setTypeSwitchTarget(nextMode);
                else applyBusinessModeChange(nextMode);
              }}
            />
          </div>

          <div className="td-meta-field sales-span-5">
            <span className="td-meta-label">营业员 <em className="td-req">*</em></span>
            <div className={`nj-field-err-wrap${p.fieldErrors.salesperson ? ' is-field-error' : ''}`}>
              <UiSelect
                ariaLabel="营业员"
                value={draft.salesperson?.id ?? ''}
                placeholder="选择营业员"
                disabled={p.busy}
                allowClear={false}
                showSearch
                choices={staffChoices}
                onChange={id => {
                  p.onClearFieldError('salesperson');
                  m.touchSalesperson();
                  const hit = scopedStaffList.find(s => s.id === id);
                  if (!hit) return;
                  m.setSalesperson({ id: hit.id, name: hit.name, code: null, hallId: hit.hallId ? entityId('hall', hit.hallId) : null, hallName: hit.hallName, paymentMethodId: null, paymentMethodName: null });
                  if (!lockOwnHall && hit.hallId && m.canAutoUpdateHall()) {
                    const matchedHall = halls.find(h => h.id === hit.hallId) ?? (hit.hallName ? { id: hit.hallId, name: hit.hallName, code: null, hallId: entityId('hall', hit.hallId), hallName: hit.hallName, paymentMethodId: null, paymentMethodName: null } : null);
                    if (matchedHall && m.getSnapshot().draft.hall?.id !== matchedHall.id) {
                      p.onClearFieldError('hall'); p.onClearFieldError('warehouse');
                      m.setHall(matchedHall, { auto: true });
                      if (p.caps.lockRetailCustomer && m.getSnapshot().draft.customer) m.clearCustomer();
                      void syncHallDependents(matchedHall.id);
                    }
                  }
                }}
              />
              {p.fieldErrors.salesperson ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.salesperson}</span> : null}
            </div>
          </div>

          <div className="td-meta-field sales-span-6">
            <span className="td-meta-label">营业厅 <em className="td-req">*</em></span>
            <div className={`nj-field-err-wrap${p.fieldErrors.hall ? ' is-field-error' : ''}`}>
              {lockOwnHall ? (
                <div className="sales-readonly-text" aria-label="营业厅" title={ownHallLabel}>{ownHallLabel}</div>
              ) : (
              <UiSelect
                ariaLabel="营业厅"
                value={draft.hall?.id ?? ''}
                placeholder="选择营业厅"
                disabled={p.busy}
                allowClear={false}
                showSearch
                choices={hallChoices}
                onChange={id => {
                  p.onClearFieldError('hall');
                  p.onClearFieldError('warehouse');
                  setRetailCustomerAlert('');
                  const hit = halls.find(h => h.id === id) ?? (draft.hall?.id === id ? draft.hall : null);
                  if (!hit) return;
                  const prevId = draft.hall?.id ?? null;
                  m.setHall(hit);
                  if (prevId !== hit.id && p.caps.lockRetailCustomer && m.getSnapshot().draft.customer) {
                    m.clearCustomer();
                  }
                  void syncHallDependents(hit.id);
                }}
              />
              )}
              {p.fieldErrors.hall ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.hall}</span> : null}
            </div>
          </div>

          <div className="td-meta-field sales-span-6">
            <span className="td-meta-label">出库仓 <em className="td-req">*</em></span>
            <div className={`nj-field-err-wrap${p.fieldErrors.warehouse ? ' is-field-error' : ''}`}>
              {lockOwnHall && scopedWarehouses.length === 1 && (!draft.warehouse || draft.warehouse.id === scopedWarehouses[0]!.id) ? (
                <div className="sales-readonly-text" aria-label="出库仓" title={scopedWarehouses[0]!.name}>{scopedWarehouses[0]!.name}</div>
              ) : (
                <UiWarehousePicker
                  {...warehouseOptions}
                  mode="single"
                  label="出库仓"
                  valueKey="id"
                  value={draft.warehouse ? [draft.warehouse.id] : []}
                  disabled={p.busy}
                  placeholder="选择出库仓"
                  onChange={ids => {
                    p.onClearFieldError('warehouse'); setRetailCustomerAlert('');
                    const id = ids[0];
                    if (!id) { m.setWarehouse(null); return; }
                    const hit = scopedWarehouses.find(w => w.id === id);
                    if (hit) {
                      const hadHall = Boolean(draft.hall);
                      m.setWarehouse(hit);
                      if (!hadHall && hit.hallId) { p.onClearFieldError('hall'); void syncHallDependents(hit.hallId); }
                    }
                  }}
                />
              )}
              {p.fieldErrors.warehouse ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.warehouse}</span> : null}
            </div>
          </div>

          <div className="td-meta-field sales-span-7">
            <div className="sales-field-head">
              <span className="td-meta-label">客户 <em className="td-req">*</em></span>
              {p.caps.lockRetailCustomer && draft.hall && !draft.customer && !p.busy && !customerLookupPending ? (
                <UiCellLink onClick={() => void syncHallDependents(draft.hall!.id)}>重试</UiCellLink>
              ) : null}
            </div>
            <div className={`nj-field-err-wrap${p.fieldErrors.customer ? ' is-field-error' : ''}`}>
              {p.caps.lockRetailCustomer ? (
                <div
                  className={`sales-readonly-text${draft.customer ? '' : ' is-muted'}`}
                  aria-label="客户"
                  title={draft.customer?.name ?? '本营业厅默认零售客户'}
                >
                  {draft.customer?.name ?? (customerLookupPending ? '正在读取默认客户…' : (draft.hall ? '未配置默认零售客户' : '请先选择营业厅'))}
                </div>
              ) : (
                <SalesCustomerSelectV2
                  session={p.session}
                  hallId={hallIdValue}
                  value={draft.customer}
                  disabled={p.busy}
                  refreshing={p.state.customerRefreshing}
                  placeholder="选择客户"
                  denied={p.denied}
                  onClear={() => {
                    p.onClearFieldError('customer');
                    m.clearCustomer();
                  }}
                  onSelect={hit => {
                    p.onClearFieldError('customer');
                    setRetailCustomerAlert('');
                    const hadHallBefore = Boolean(draft.hall);
                    if (!p.caps.hideWholesalePrices && m.customerTierChangeRequiresPrompt(hit)) {
                      setCustomerSwitchPrompt(hit);
                    } else {
                      void m.applyCustomer(hit, false).then(ok => afterCustomerApplied(ok, hit, hadHallBefore));
                    }
                  }}
                />
              )}
              {p.fieldErrors.customer ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.customer}</span> : null}
            </div>
          </div>

          <div className="td-meta-field sales-span-5 sales-balance-col">
            <div className="sales-field-head">
              <span className="td-meta-label">客户余额</span>
              {showBalanceSlot && p.creditStatus.creditLimitMinor !== null ? (
                <span className="sales-credit-meta" title={`销售信用额度 ${formatCreditLimitText(p.creditStatus.creditLimitMinor)}`}>
                  额度 {formatCreditLimitText(p.creditStatus.creditLimitMinor)}
                </span>
              ) : null}
            </div>
            <div
              className="sales-balance-slot"
              title={showBalanceSlot
                ? `${formatBalanceText(p.creditStatus.balanceMinor)}${p.creditStatus.creditLimitMinor !== null ? ` · 额度 ${formatCreditLimitText(p.creditStatus.creditLimitMinor)}` : ''}`
                : undefined}
            >
              {showBalanceSlot ? (
                <>
                  <strong className={`sales-balance-val${p.creditStatus.overLimit ? ' is-overlimit' : ''}`}>
                    {formatBalanceText(p.creditStatus.balanceMinor)}
                  </strong>
                  {p.creditStatus.overLimit ? <UiStatusTag tone="danger" label="超额" className="sales-inline-tag" /> : null}
                </>
              ) : draft.customer ? (
                <span className="sales-balance-muted">零售现结</span>
              ) : (
                <span className="sales-balance-muted">—</span>
              )}
            </div>
          </div>

          <div className="td-meta-field sales-span-12">
            <div className="sales-field-head">
              <span className="td-meta-label">
                {isReturn ? '退款' : '收款'} <em className="td-req">*</em>
              </span>
              <div className="sales-payment-status-wrap">
                {paymentStatusText ? (
                  <span className={`sales-payment-status ${paymentStatusTone}`}>
                    {paymentStatusText}
                  </span>
                ) : null}
                {canQuickRoundOff ? (
                  <UiCellLink
                    title={`将未收尾数 ¥${formatMinorToYuan(p.money.differenceMinor!)} 记入抹零并结清`}
                    onClick={() => {
                      p.onClearFieldError('orderDiscount');
                      setRoundOffExpanded(true);
                      m.applyRoundOffDifference(p.money.differenceMinor!);
                    }}
                  >
                    一键抹零
                  </UiCellLink>
                ) : null}
                {canToggleCreditSale && !isCreditSale ? (
                  <UiCellLink
                    disabled={p.busy}
                    onClick={() => {
                      p.onClearFieldError('settlement');
                      m.setExplicitCreditSale(true);
                    }}
                  >
                    {isReturn ? '不退款（冲抵余额）' : '本单挂账'}
                  </UiCellLink>
                ) : null}
              </div>
            </div>

            <div className={`nj-field-err-wrap${p.fieldErrors.settlement ? ' is-field-error' : ''}`}>
              {isCreditSale ? (
                <div className="sales-pay-line">
                  <div className="sales-pay-credit-bar">
                    <span className="sales-pay-credit-text">
                      {isReturn ? '不退款 · 实退 ¥0.00（冲抵客户往来余额）' : '本单挂账 · 实收 ¥0.00（计入客户应收账款）'}
                    </span>
                    <UiCellLink
                      disabled={p.busy}
                      onClick={() => {
                        p.onClearFieldError('settlement');
                        m.setExplicitCreditSale(false);
                      }}
                    >
                      {isReturn ? '取消不退款' : '取消挂账'}
                    </UiCellLink>
                  </div>
                  {renderRoundOffControl()}
                </div>
              ) : (
                <div className="sales-payment-rows">
                  {paymentRows.map((payment, idx) => {
                    const acctKey = `${hallIdValue ?? ''}:${payment?.method?.id ?? ''}`;
                    const acctList = payment?.method ? (accountsByMethod.get(acctKey) ?? []) : [];
                    const acctChoices = [
                      ...(payment?.account && !acctList.some(a => a.id === payment.account!.id) ? [payment.account] : []),
                      ...acctList,
                    ].map(a => ({ value: a.id, label: a.name, ...(a.isRecommended ? { badge: '推荐' } : {}) }));
                    const methodListWithRetained = [
                      ...(payment?.method && !paymentMethods.some(pm => pm.id === payment.method!.id)
                        ? [{ value: payment.method.id, label: payment.method.name }]
                        : []),
                      ...paymentMethodChoices,
                    ];
                    const amountDisplay = !payment
                      ? ''
                      : (payment.amount === '' && (payment.method !== null || payment.account !== null))
                        ? ''
                        : (payment.direction === 'REFUND' ? '-' : '') + payment.amount;
                    const isLastRow = idx === paymentRows.length - 1;
                    const salespersonFixedPayment = p.caps.lockRetailCustomer
                      && paymentMethods.length === 1
                      && acctList.length <= 1
                      && Boolean(payment?.method)
                      && Boolean(payment?.account);
                    const salespersonFixedMethod = p.caps.lockRetailCustomer && paymentMethods.length === 1 && Boolean(payment?.method);
                    const salespersonFixedAccount = p.caps.lockRetailCustomer && acctList.length <= 1 && Boolean(payment?.account);
                    const canAddMore = isLastRow && paymentRows.length < 3 && !salespersonFixedPayment;
                    const canRemoveRow = Boolean(payment) && paymentRows.length > 1;
                    const isMultiPay = paymentRows.length > 1;

                    const parseRowSignedMinor = (row: typeof payment): bigint | null => {
                      if (!row || !row.amount.trim()) return null;
                      const parsed = parseYuanToMinor(row.amount);
                      if (parsed === null) return null;
                      return row.direction === 'REFUND' ? -parsed : parsed;
                    };
                    const currentRowSignedMinor = parseRowSignedMinor(payment);
                    let otherRowsSignedMinor = 0n;
                    let otherRowsValid = true;
                    for (let j = 0; j < paymentRows.length; j++) {
                      if (j === idx) continue;
                      const other = paymentRows[j];
                      if (!other || !other.amount.trim()) continue;
                      const parsedOther = parseRowSignedMinor(other);
                      if (parsedOther === null) { otherRowsValid = false; break; }
                      otherRowsSignedMinor += parsedOther;
                    }
                    const targetRowSignedMinor = otherRowsValid
                      ? p.money.netDueMinor - otherRowsSignedMinor
                      : null;
                    const showQuickFill = isLastRow
                      && !p.busy
                      && p.money.unpricedRowCount === 0
                      && !p.money.discountInvalid
                      && targetRowSignedMinor !== null
                      && targetRowSignedMinor !== 0n
                      && currentRowSignedMinor !== targetRowSignedMinor;
                    const quickFillAbsLabel = targetRowSignedMinor !== null
                      ? formatMinorToYuan(targetRowSignedMinor < 0n ? -targetRowSignedMinor : targetRowSignedMinor)
                      : '';

                    const amountInput = (
                      <div
                        className={salespersonFixedPayment
                          ? `sales-pay-amt sales-pay-amt--standalone sales-pay-amt--highlight${p.busy ? ' is-disabled' : ''}`
                          : 'sales-pay-amt sales-pay-amt--highlight'}
                      >
                        <span className="sales-pay-prefix" aria-hidden="true">{isReturn ? '实退 ¥' : '实收 ¥'}</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          aria-label={`第${idx + 1}笔${isReturn ? '退款金额' : '收款金额'}`}
                          className="sales-pay-amt-input sales-pay-amt-input--strong"
                          placeholder={isReturn ? '请填实退' : '请填实收'}
                          disabled={p.busy}
                          value={amountDisplay}
                          onFocus={e => e.currentTarget.select()}
                          onChange={e => {
                            p.onClearFieldError('settlement');
                            m.updateSignedSettlement(payment?.key ?? null, e.target.value);
                          }}
                        />
                      </div>
                    );

                    return (
                      <div key={idx} className="sales-pay-line">
                        {salespersonFixedPayment ? (
                          <div className="sales-pay-fixed-row">
                            <div
                              className="sales-pay-fixed-info"
                              title={`${payment!.method!.name} · ${payment!.account!.name}`}
                            >
                              {payment!.method!.name} <span className="sales-pay-fixed-dot" aria-hidden="true">·</span> {payment!.account!.name}
                            </div>
                            {amountInput}
                          </div>
                        ) : (
                          <div className={`sales-pay-group${p.busy ? ' is-disabled' : ''}`}>
                            <div className="sales-pay-seg sales-pay-seg--method">
                              {salespersonFixedMethod ? (
                                <span className="sales-pay-readonly-seg" title={payment!.method!.name}>
                                  {payment!.method!.name}
                                </span>
                              ) : (
                                <UiSelect
                                  variant="inline"
                                  ariaLabel={`第${idx + 1}笔支付方式`}
                                  placeholder="支付方式"
                                  value={payment?.method?.id ?? ''}
                                  disabled={p.busy}
                                  allowClear={!p.caps.lockRetailCustomer}
                                  showSearch={!p.caps.lockRetailCustomer}
                                  choices={methodListWithRetained}
                                  onChange={mid => {
                                    p.onClearFieldError('settlement');
                                    const hit = paymentMethods.find(pm => pm.id === mid) ?? null;
                                    m.setSettlementMethod(payment?.key ?? null, hit);
                                    if (hit) {
                                      const nextSettlements = m.getSnapshot().draft.settlements;
                                      const targetRow = payment
                                        ? nextSettlements.find(s => s.key === payment.key)
                                        : nextSettlements[nextSettlements.length - 1];
                                      const cached = accountsByMethod.get(`${hallIdValue ?? ''}:${hit.id}`);
                                      if (targetRow && !targetRow.account && cached?.length) {
                                        const rec = cached.filter(a => a.isRecommended);
                                        const picked = rec.length === 1 ? rec[0] : (cached.length === 1 || p.caps.lockRetailCustomer ? cached[0] : null);
                                        if (picked) m.setSettlementAccount(targetRow.key, picked);
                                      } else {
                                        autoFillAccountForMethodRef.current.add(`${targetRow?.key ?? '*'}:${hit.id}`);
                                      }
                                    }
                                  }}
                                />
                              )}
                            </div>
                            <span className="sales-pay-sep" aria-hidden="true" />
                            <div className="sales-pay-seg sales-pay-seg--account">
                              {salespersonFixedAccount ? (
                                <span className="sales-pay-readonly-seg" title={payment!.account!.name}>
                                  {payment!.account!.name}
                                </span>
                              ) : (
                                <UiSelect
                                  variant="inline"
                                  ariaLabel={`第${idx + 1}笔资金账户`}
                                  placeholder="资金账户"
                                  value={payment?.account?.id ?? ''}
                                  disabled={p.busy || !payment?.method}
                                  allowClear={!p.caps.lockRetailCustomer}
                                  showSearch={!p.caps.lockRetailCustomer}
                                  choices={acctChoices}
                                  onChange={aid => {
                                    p.onClearFieldError('settlement');
                                    if (!payment) return;
                                    const hit = acctList.find(a => a.id === aid) ?? null;
                                    m.setSettlementAccount(payment.key, hit);
                                  }}
                                />
                              )}
                            </div>
                            <span className="sales-pay-sep" aria-hidden="true" />
                            {amountInput}
                          </div>
                        )}
                        <div className={`sales-pay-line-ops${isMultiPay ? ' is-multi' : ''}`}>
                          {showQuickFill ? (
                            <button
                              type="button"
                              className="sales-pay-quick-btn"
                              title={`一键填入${isReturn ? '应退' : '应收'}金额 ¥${quickFillAbsLabel}`}
                              disabled={p.busy}
                              onClick={() => {
                                p.onClearFieldError('settlement');
                                m.updateSignedSettlement(payment?.key ?? null, formatMinorToYuan(targetRowSignedMinor!));
                              }}
                            >
                              填入 ¥{quickFillAbsLabel}
                            </button>
                          ) : null}
                          {canAddMore ? (
                            <button
                              type="button"
                              className="sales-pay-icon-btn"
                              title="添加一笔收退款（最多 3 笔）"
                              aria-label="添加一笔收退款"
                              disabled={p.busy || !payment}
                              onClick={() => m.addSettlement()}
                            >
                              {PAY_PLUS_ICON}
                            </button>
                          ) : null}
                          {canRemoveRow ? (
                            <button
                              type="button"
                              className="sales-pay-icon-btn is-danger"
                              title="删除这笔收退款"
                              aria-label="删除这笔收退款"
                              disabled={p.busy}
                              onClick={() => m.removeSettlement(payment!.key)}
                            >
                              {PAY_REMOVE_ICON}
                            </button>
                          ) : null}
                          {idx === 0 ? renderRoundOffControl() : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              {p.fieldErrors.settlement ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.settlement}</span> : null}
            </div>
          </div>

          <div className="td-meta-field sales-span-24">
            <span className="td-meta-label">备注</span>
            <UiFilterInput
              aria-label="备注"
              value={draft.note}
              disabled={p.busy}
              allowClear
              placeholder="输入本单备注（可选）"
              onChange={note => m.setHeader({ note })}
            />
          </div>
        </div>
      </div>

      <div className="td-alerts">
        {p.originalDetail?.historicalHallEvidence ? (
          <HistoricalHallNote
            evidence={p.originalDetail.historicalHallEvidence}
            differsFromCurrent={
              p.originalDetail.historicalHallEvidence.selected_hall_id !== draft.hall?.id
              || p.originalDetail.historicalHallEvidence.warehouse_id !== draft.warehouse?.id
            }
          />
        ) : null}
        {retailCustomerAlert ? (
          <UiAlertBar tone="warning" label="默认客户" onClose={() => setRetailCustomerAlert('')}>{retailCustomerAlert}</UiAlertBar>
        ) : null}
        {refError ? (
          <UiAlertBar tone="warning" label="资料读取" actions={<UiButton onClick={() => setRefRetry(n => n + 1)}>重试</UiButton>}>
            营业厅 / 仓库 / 营业员候选读取失败，可点击重试恢复。
          </UiAlertBar>
        ) : null}
        {p.extraAlerts}
      </div>

      <UiModal
        visible={typeSwitchTarget !== null}
        title="切换业务类型吗？"
        width={420}
        onCancel={() => setTypeSwitchTarget(null)}
        footer={
          <>
            <UiButton onClick={() => setTypeSwitchTarget(null)}>取消</UiButton>
            <UiButton
              type="primary"
              onClick={() => {
                if (typeSwitchTarget) applyBusinessModeChange(typeSwitchTarget);
                setTypeSwitchTarget(null);
              }}
            >
              确认切换
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>切换后，已录商品数量的正负方向会跟着翻转，抹零与收退款也会清零，请切换后重新核对。</p>
      </UiModal>

      <UiModal
        visible={customerSwitchPrompt !== null}
        title="按新客户价格等级重算单价吗？"
        width={480}
        onCancel={() => setCustomerSwitchPrompt(null)}
        footer={
          <>
            <UiButton onClick={() => setCustomerSwitchPrompt(null)}>取消</UiButton>
            <UiButton
              onClick={() => {
                const target = customerSwitchPrompt;
                const hadHallBefore = Boolean(draft.hall);
                setCustomerSwitchPrompt(null);
                if (target) {
                  void m.applyCustomer(target, false).then(ok => afterCustomerApplied(ok, target, hadHallBefore));
                }
              }}
            >
              保留原价
            </UiButton>
            <UiButton
              type="primary"
              onClick={() => {
                const target = customerSwitchPrompt;
                const hadHallBefore = Boolean(draft.hall);
                setCustomerSwitchPrompt(null);
                if (target) {
                  void m.applyCustomer(target, true).then(ok => afterCustomerApplied(ok, target, hadHallBefore));
                }
              }}
            >
              按新客户重算
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          新客户「{customerSwitchPrompt?.name}」的默认价格等级与原客户不同。选择「按新客户重算」会更新已录入商品的零售价与成交单价；选择「保留原价」则维持当前单价不变。
        </p>
      </UiModal>
    </>
  );
}
