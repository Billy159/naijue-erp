import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type {
  CurrentFormProduct,
  CurrentSalesReferenceItem,
} from '../../../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import { salesDraftCategories } from '../../../documents/sales-detail-summary.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import { documentSpecOptions } from '../../../current-form/document-fit-default.ts';
import { salesBusinessMode, type SalesBusinessMode } from '../../../current-form/sales-business-mode.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import { HistoricalHallNote } from '../../../sales/historical-hall-note.tsx';
import type { SalesDetailDto } from '../../../sales/contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import {
  UiAlertBar,
  UiButton,
  UiCellLink,
  UiDatePicker,
  UiFilterInput,
  UiModal,
  UiProductPicker,
  UiSelect,
  UiStatusTag,
  UiWarehousePicker,
  type ProductChoice,
  type UiProductSearchPageResult,
} from '../../ui/index.ts';
import {
  buildSalesHallChoices,
  buildSalesStaffChoices,
  buildSalesWarehousePickerOptions,
  groupSalesRetouchedImages,
} from './adapters.ts';
import { SalesCustomerSelectV2 } from './SalesCustomerSelectV2.tsx';
import type {
  DocumentLabelLineInput as SalesLabelLineInput,
  DocumentLabelModalRequest as SalesLabelModalRequest,
} from '../labels/DocumentLabelModalHostV2.tsx';
import { SalesPriceInputWithPopover } from './SalesPriceInputV2.tsx';
import type { SalesViewedProductTarget } from './SalesProductSidePanelV2.tsx';
import { SalesSpecMultiSelectV2 } from './SalesSpecMultiSelectV2.tsx';
import {
  computeSalesCreditStatus,
  computeSalesMatrixLiveSummary,
  findBelowMinimumMatrixRows,
  formatBalanceText,
  formatCreditLimitText,
  formatMinorToYuan,
  formatSalesPaymentStatusText,
  formatSalesTableMoney,
  formatTenthsToDisplay,
  isNonRetailCustomer,
  parseYuanToMinor,
  productReferencePrice,
  resolveSalesRowPriceDisplay,
  salesInputMoney,
  salesRowNeedsZeroConfirmation,
  type SalesLiveMoneySummary,
  type SalesRoleCapabilities,
} from './sales-v2-core.ts';
import {
  getSalesRowQuantity,
  type SalesMatrixDraftRow,
  type V2SalesSession,
  type V2SalesStaffOption,
} from './session.ts';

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

export interface SalesSkuRowError {
  readonly color?: string;
  readonly fit?: string;
  readonly size?: string;
  readonly qty?: string;
  readonly dealPrice?: string;
}

export interface SalesEditableFooterStats {
  readonly styles: number;
  readonly money: SalesLiveMoneySummary;
  readonly qtyTotals: {
    readonly outgoingQty: bigint;
    readonly incomingQty: bigint;
    readonly giftQty: bigint;
    readonly netQty: bigint;
  };
  readonly categorySummary?: SalesDetailDto['categorySummary'];
  readonly sizeGroupBlocked: boolean;
  readonly belowMinimumCount: number;
}

function computeImpliedDiscountLabel(dealMinor: bigint | null, refPrice: string | null): string | null {
  if (dealMinor === null || dealMinor < 0n || !refPrice) return null;
  const refMinor = parseYuanToMinor(refPrice);
  if (refMinor === null || refMinor <= 0n) return null;
  const tenths = Number((dealMinor * 100n + refMinor / 2n) / refMinor);
  if (!Number.isFinite(tenths) || tenths < 0 || tenths > 100) return null;
  return `${formatTenthsToDisplay(tenths)}折`;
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

export function SalesEditableBodyV2(p: {
  session: V2SalesSession;
  principal: AuthenticationPrincipal;
  caps: SalesRoleCapabilities;
  productReader: ProductReadOnlyReader;
  denied: (error: HttpQueryError) => void;
  busy: boolean;
  docNumber?: string;
  originalDetail?: SalesDetailDto | null;
  fieldErrors: SalesHeaderFieldErrors;
  rowErrors: Record<string, SalesSkuRowError>;
  onClearFieldError: (key: keyof SalesHeaderFieldErrors) => void;
  onClearRowError: (rowKey: string) => void;
  viewProduct: SalesViewedProductTarget | null;
  onToggleViewProduct: (target: SalesViewedProductTarget) => void;
  onOpenRowLabel: (req: SalesLabelModalRequest) => void;
  onFooterChange: (info: SalesEditableFooterStats) => void;
  stockHintsByRowId?: Readonly<Record<string, { readonly currentStock: string; readonly afterStock: string; readonly blocking: boolean }>>;
}) {
  const m = p.session.matrix;
  const state = useSyncExternalStore(m.subscribe, m.getSnapshot, m.getSnapshot);
  const { draft } = state;
  const isReturn = draft.businessType === 'RETURN';

  // Dropdown candidate lists (customers are loaded remotely on demand via SalesCustomerSelectV2)
  const [halls, setHalls] = useState<readonly CurrentSalesReferenceItem[]>([]);
  const [warehouses, setWarehouses] = useState<readonly CurrentSalesReferenceItem[]>([]);
  const [staffList, setStaffList] = useState<readonly V2SalesStaffOption[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<readonly CurrentSalesReferenceItem[]>([]);
  const [accountsByMethod, setAccountsByMethod] = useState<ReadonlyMap<string, readonly CurrentSalesReferenceItem[]>>(() => new Map());
  const autoFillAccountForMethodRef = useRef<Set<string>>(new Set());
  const [refError, setRefError] = useState(false);
  const [refRetry, setRefRetry] = useState(0);
  const [retailCustomerAlert, setRetailCustomerAlert] = useState('');
  const hallSyncSeqRef = useRef(0);
  const hallSyncCtrlRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    hallSyncCtrlRef.current?.abort();
    hallSyncCtrlRef.current = null;
  }, []);

  // Size groups dictionary (canonical size ordering)
  const [groups, setGroups] = useState<ReadonlyMap<string, DictionarySizeGroup>>(() => new Map());
  const [groupError, setGroupError] = useState(false);
  const [groupRetry, setGroupRetry] = useState(0);

  // Entry product search cache (customer-scoped for accurate wholesale/lastDealPrice/minimumPrice)
  const [entryProductMap, setEntryProductMap] = useState<ReadonlyMap<string, CurrentFormProduct>>(() => new Map());
  const entryProductMapRef = useRef(entryProductMap);
  entryProductMapRef.current = entryProductMap;
  const entryInputRef = useRef<HTMLInputElement>(null);
  const [entryPickerResetKey, setEntryPickerResetKey] = useState(0);
  const [inlineScanError, setInlineScanError] = useState('');
  const inlineScanBusyRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [autoFocusRowId, setAutoFocusRowId] = useState<string | null>(null);

  // Confirmation dialogs
  const [deleting, setDeleting] = useState<{ rowId: string; label: string } | null>(null);
  const [undoRow, setUndoRow] = useState<{ row: SalesMatrixDraftRow; index: number; label: string } | null>(null);
  const [mergePrompt, setMergePrompt] = useState<{
    rowId: string;
    kind: 'color' | 'fit' | 'size';
    nextId: string;
    productCode: string;
    productName: string;
    nextColorName: string;
    nextFitName: string;
    nextSizeName: string;
    movingQuantity: string;
  } | null>(null);
  const [zeroConfirmRowId, setZeroConfirmRowId] = useState<string | null>(null);
  const [typeSwitchTarget, setTypeSwitchTarget] = useState<SalesBusinessMode | null>(null);
  const [customerSwitchPrompt, setCustomerSwitchPrompt] = useState<CurrentSalesReferenceItem | null>(null);

  useEffect(() => {
    if (!undoRow) return;
    const t = window.setTimeout(() => setUndoRow(null), 5000);
    return () => window.clearTimeout(t);
  }, [undoRow]);

  // Auto-focus the next missing field (color -> fit -> size -> qty) after adding/replacing a product row
  useEffect(() => {
    if (!autoFocusRowId) return;
    const row = draft.rows.find(r => r.id === autoFocusRowId);
    if (!row || row.phase !== 'ready') return;
    setAutoFocusRowId(null);
    requestAnimationFrame(() => {
      const container = rootRef.current;
      if (!container) return;
      const esc = CSS.escape(row.id);
      if (!row.color) {
        container.querySelector<HTMLElement>(`[data-sales-spec="${esc}:color"] button`)?.focus();
      } else if (!row.fit) {
        container.querySelector<HTMLElement>(`[data-sales-spec="${esc}:fit"] button`)?.focus();
      } else if (!row.size) {
        container.querySelector<HTMLElement>(`[data-sales-spec="${esc}:size"] button`)?.focus();
      } else {
        const qtyInput = container.querySelector<HTMLInputElement>(`input[data-sales-qty="${esc}"]`);
        if (qtyInput && !qtyInput.disabled) {
          qtyInput.focus();
          qtyInput.select();
        }
      }
    });
  }, [autoFocusRowId, draft.rows]);

  // Load halls & staff with automatic single retry on transient errors
  useEffect(() => {
    const scope = p.session.scope;
    if (!scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    setRefError(false);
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
      setRefError(hadErr);
    });
    return () => ctrl.abort();
  }, [p.session, p.denied, refRetry]);

  // Load hall-scoped warehouses & payment methods (customers are loaded remotely via SalesCustomerSelectV2)
  const hallIdValue = draft.hall?.id ?? null;
  useEffect(() => {
    const scope = p.session.scope;
    if (!scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    const typedHallId = hallIdValue ? entityId('hall', hallIdValue) : null;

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
    const onErr = (err: unknown) => {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setRefError(true);
      return null;
    };
    void Promise.all([
      withTransientRetry(() => loadAll('warehouse'), signal).catch(onErr),
      withTransientRetry(() => loadAll('paymentMethod'), signal).catch(onErr),
    ]).then(([whs, methods]) => {
      if (signal.aborted) return;
      if (whs) setWarehouses(whs);
      if (methods) setPaymentMethods(methods);
    });
    return () => ctrl.abort();
  }, [p.session.current, p.session.scope, hallIdValue, p.denied, refRetry]);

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

  // Preload initial products for picker whenever hall/customer changes
  const customerIdValue = draft.customer?.id ?? null;
  useEffect(() => {
    const scope = p.session.scope;
    if (!scope.active) return;
    // Clear stale previous-customer product cache immediately so picking a product never inherits old pricing
    setEntryProductMap(new Map());
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    const context = hallIdValue ? { kind: 'SALES' as const, hallId: entityId('hall', hallIdValue) } : { kind: 'SALES_DRAFT' as const };
    const customerId = customerIdValue ? entityId('customer', customerIdValue) : undefined;
    void p.session.current.readProducts({ context, search: '', page: 1, pageSize: 20, ...(customerId ? { customerId } : {}) }, signal)
      .then(res => {
        if (signal.aborted) return;
        setEntryProductMap(prev => {
          const next = new Map(prev);
          for (const item of res.items) next.set(item.id, item);
          return next;
        });
      })
      .catch(err => {
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      });
    return () => ctrl.abort();
  }, [p.session.current, p.session.scope, hallIdValue, customerIdValue, p.denied]);

  // Ensure size groups for all rows are loaded
  const groupIdsWanted = JSON.stringify(
    [...new Set(draft.rows.flatMap(r => (r.product.sizeGroupId ? [String(r.product.sizeGroupId)] : [])))].sort(),
  );
  useEffect(() => {
    const requested = JSON.parse(groupIdsWanted) as string[];
    if (!requested.length || requested.every(id => groups.has(id))) {
      setGroupError(false);
      return;
    }
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.session.scope.signal, ctrl.signal]);
    setGroupError(false);
    void (async () => {
      try {
        const found = new Map(groups);
        for (let page = 1; ; page++) {
          const result = await m.readSizeGroups({ search: '', page, pageSize: 100 }, signal);
          if (signal.aborted) return;
          for (const g of result.items) if (requested.includes(g.id)) found.set(g.id, g);
          if (requested.every(id => found.has(id))) break;
          if (page * 100 >= result.total) throw new Error('GROUP_UNAVAILABLE');
        }
        if (!signal.aborted) setGroups(found);
      } catch (err) {
        if (!signal.aborted) {
          if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
          else setGroupError(true);
        }
      }
    })();
    return () => ctrl.abort();
  }, [m, p.session.scope, groupIdsWanted, groupRetry, p.denied]);

  // Options for header controls (halls ordered with city meta matching warehouse region rules)
  const hallChoices = useMemo(() => {
    const merged = draft.hall && !halls.some(h => h.id === draft.hall!.id) ? [draft.hall, ...halls] : halls;
    return buildSalesHallChoices(merged, p.principal.hallId);
  }, [halls, draft.hall, p.principal.hallId]);

  const staffChoices = useMemo(
    () => buildSalesStaffChoices(
      staffList,
      { currentEmployeeId: p.session.currentEmployee.id, currentHallId: draft.hall?.id ?? p.principal.hallId },
      draft.salesperson ? { id: draft.salesperson.id, name: draft.salesperson.name } : null,
    ),
    [staffList, p.session.currentEmployee.id, draft.hall?.id, p.principal.hallId, draft.salesperson],
  );

  const warehouseOptions = useMemo(() => {
    const merged = draft.warehouse && !warehouses.some(w => w.id === draft.warehouse!.id) ? [draft.warehouse, ...warehouses] : warehouses;
    return buildSalesWarehousePickerOptions(merged, draft.hall?.id ?? p.principal.hallId);
  }, [warehouses, draft.warehouse, draft.hall?.id, p.principal.hallId]);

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

  // Race-safe hall cascade sync: links hall -> default retail customer -> default settlement (warehouse stays manual for promo/pop-up safety)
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
    try {
      const [custRes, methodsRes] = await Promise.all([
        p.session.current.readSalesReferences({ kind: 'customer', hallId: typedHallId, search: '', page: 1, pageSize: 20 }, signal).catch(() => null),
        p.session.current.readSalesReferences({ kind: 'paymentMethod', hallId: typedHallId, search: '', page: 1, pageSize: 20 }, signal).catch(() => null),
      ]);
      if (signal.aborted || seq !== hallSyncSeqRef.current || m.getSnapshot().draft.hall?.id !== nextHallId) return;

      // 1. Customer (salesperson forced to hall default retail; admin/warehouse only fills empty or replaces prior auto-default retail)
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

      // 2. Default settlement (only for retail customers when settlement is empty or untouched auto-default; amount stays blank for manual check)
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
    } catch { /* non-fatal */ }
  }, [p.session, p.caps.lockRetailCustomer, m]);

  // Auto-retry locked salesperson default retail customer if hall is selected but customer hasn't loaded yet
  useEffect(() => {
    if (!p.caps.lockRetailCustomer || !hallIdValue || draft.customer || retailCustomerAlert) return;
    const t = window.setTimeout(() => {
      if (!m.getSnapshot().draft.customer && m.getSnapshot().draft.hall?.id === hallIdValue) {
        void syncHallDependents(hallIdValue);
      }
    }, 260);
    return () => window.clearTimeout(t);
  }, [p.caps.lockRetailCustomer, hallIdValue, draft.customer, retailCustomerAlert, m, syncHallDependents]);

  // Product picker search
  const showEntrySupplier = canViewProductSupplier(p.session.scope.identity);
  const showEntryYear = canViewProductYear(p.session.scope.identity);

  const searchEntryProductsPage = useCallback(async (term: string, page: number, abortSignal: AbortSignal): Promise<UiProductSearchPageResult> => {
    const signal = AbortSignal.any([p.session.scope.signal, abortSignal]);
    const context = hallIdValue ? { kind: 'SALES' as const, hallId: entityId('hall', hallIdValue) } : { kind: 'SALES_DRAFT' as const };
    const customerId = customerIdValue ? entityId('customer', customerIdValue) : undefined;
    try {
      const res = await p.session.current.readProducts({ context, search: term, page, pageSize: 20, ...(customerId ? { customerId } : {}) }, signal);
      if (signal.aborted) return { ids: [], hasMore: false };
      setEntryProductMap(prev => {
        const next = new Map(prev);
        for (const item of res.items) next.set(item.id, item);
        return next;
      });
      const totalNum = Number(res.exactTotal);
      return {
        ids: res.items.map(item => item.id),
        hasMore: BigInt(page) * 20n < res.exactTotal && res.items.length > 0,
        ...(Number.isSafeInteger(totalNum) ? { total: totalNum } : {}),
      };
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      throw err;
    }
  }, [p.session.current, p.session.scope, hallIdValue, customerIdValue, p.denied]);

  const readEntryProductDetail = useCallback(async (id: string, abortSignal: AbortSignal): Promise<ProductChoice> => {
    const signal = AbortSignal.any([p.session.scope.signal, abortSignal]);
    const req = { parameters: { productId: id }, signal, identity: p.session.scope.identity, routeInstanceId: p.session.scope.routeInstanceId, entityId: id };
    let accessErr: HttpQueryError | null = null;
    const safePart = async <T,>(task: Promise<T>): Promise<T | null> => {
      try { return await task; }
      catch (err) {
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind) && !accessErr) accessErr = err;
        return null;
      }
    };
    const [basics, specs, images] = await Promise.all([
      safePart(p.productReader.readProductBasics(req)),
      safePart(p.productReader.readProductSpecifications(req)),
      safePart(p.productReader.readProductImages(req)),
    ]);
    if (accessErr) { p.denied(accessErr); throw accessErr; }
    const cached = entryProductMapRef.current.get(id);
    const code = basics?.code ?? cached?.code ?? id;
    const { flatUrls, groups: photoGroups } = groupSalesRetouchedImages(code, images?.images);
    const attrs: Record<string, string> = {};
    if (showEntryYear) attrs['年份'] = basics?.yearLabel ?? '';
    if (basics?.thickness) attrs['厚薄'] = basics.thickness;
    if (basics?.collarPantsType) attrs['领型 / 裤型'] = basics.collarPantsType;
    return {
      id,
      styleCode: code,
      name: basics?.name ?? cached?.name ?? '',
      systemCode: basics?.systemCode ?? '',
      ...(basics?.categoryLabel ? { category: basics.categoryLabel } : {}),
      ...(basics?.retailPrice ? { retailPrice: basics.retailPrice } : cached?.retailPrice ? { retailPrice: cached.retailPrice } : {}),
      ...(basics?.seasonLabel ? { season: basics.seasonLabel } : {}),
      ...(showEntrySupplier ? { supplier: basics?.supplierLabel ?? '' } : {}),
      ...(specs?.colors?.length ? { colors: specs.colors.map(c => c.label) } : {}),
      ...(specs?.fits?.length ? { fit: specs.fits.map(f => f.label).join(' / ') } : {}),
      ...(flatUrls.length ? { photos: flatUrls } : {}),
      ...(photoGroups.length ? { photoGroups } : {}),
      ...(Object.keys(attrs).length ? { attributes: attrs } : {}),
    };
  }, [p.productReader, p.session.scope, p.denied, showEntrySupplier, showEntryYear]);

  const entryProductChoices = useMemo<ProductChoice[]>(() => {
    const byId = new Map<string, ProductChoice>();
    for (const prod of entryProductMap.values()) {
      byId.set(prod.id, {
        id: prod.id,
        styleCode: prod.code,
        name: prod.name,
        systemCode: '',
        ...(prod.retailPrice ? { retailPrice: prod.retailPrice } : {}),
      });
    }
    for (const row of draft.rows) {
      if (!byId.has(row.product.id)) {
        byId.set(row.product.id, {
          id: row.product.id,
          styleCode: row.product.code,
          name: row.product.name,
          systemCode: '',
          ...(row.product.retailPrice ? { retailPrice: row.product.retailPrice } : {}),
        });
      }
    }
    return [...byId.values()];
  }, [entryProductMap, draft.rows]);

  // Live tolerant financial projection
  const money = useMemo(() => computeSalesMatrixLiveSummary({
    businessType: draft.businessType,
    orderDiscount: draft.orderDiscount,
    rows: draft.rows.map(r => ({ ...r, key: r.id })),
    settlements: draft.settlements,
    settlementFactsMissing: draft.settlementFactsMissing,
    preservesHistoricalSale: Boolean(draft.historicalSaleOrigin),
  }), [draft]);

  const nonRetail = isNonRetailCustomer(draft.customer);
  const creditStatus = useMemo(() => computeSalesCreditStatus(draft.customer, money, draft.isCutoffHistory), [draft.customer, money, draft.isCutoffHistory]);
  const belowMinRows = useMemo(() => findBelowMinimumMatrixRows(draft.rows.map(r => ({ ...r, key: r.id }))), [draft.rows]);
  const belowMinKeySet = useMemo(() => new Set(belowMinRows.map(b => b.rowKey)), [belowMinRows]);
  const showBelowMinWarning = belowMinRows.length > 0 && (p.caps.hideWholesalePrices || !nonRetail);

  const styleCount = useMemo(() => new Set(draft.rows.map(r => r.product.id)).size, [draft.rows]);
  const qtyTotals = useMemo(() => {
    let outgoingQty = 0n;
    let incomingQty = 0n;
    let giftQty = 0n;
    for (const row of draft.rows) {
      for (const raw of Object.values(row.sizeQuantities)) {
        const s = raw.trim();
        if (!/^-?[1-9]\d{0,18}$/.test(s)) continue;
        const q = BigInt(s);
        if (row.isGift === true) giftQty += q;
        else if (q < 0n) incomingQty -= q;
        else outgoingQty += q;
      }
    }
    return { outgoingQty, incomingQty, giftQty, netQty: outgoingQty - incomingQty + giftQty };
  }, [draft.rows]);

  // Live category breakdown (matches online salesDraftCategories: excludes gifts, counts normal sales categories)
  const draftCategorySummary = useMemo<SalesDetailDto['categorySummary'] | undefined>(() => {
    if (isReturn) return undefined;
    if (p.originalDetail?.categorySummary) {
      const origLines = p.originalDetail.document.lines;
      if (origLines.length === draft.rows.length) {
        let sameLines = true;
        for (let i = 0; i < origLines.length; i++) {
          const orig = origLines[i]!;
          const row = draft.rows[i]!;
          const qty = getSalesRowQuantity(row).trim();
          const matchedSku = row.color && row.fit && row.size
            ? row.skus.find(s => s.colorId === row.color!.id && s.fitId === row.fit!.id && s.sizeId === row.size!.id)
            : undefined;
          if (!matchedSku || matchedSku.id !== orig.skuId || qty !== orig.quantity || row.isGift !== orig.isGift) {
            sameLines = false;
            break;
          }
        }
        if (sameLines) return p.originalDetail.categorySummary;
      }
    }
    const flat: { readonly quantity: string; readonly isGift: boolean | null; readonly product: CurrentFormProduct }[] = [];
    for (const row of draft.rows) {
      for (const raw of Object.values(row.sizeQuantities)) {
        const s = raw.trim();
        if (!/^-?[1-9]\d{0,18}$/.test(s)) continue;
        flat.push({ quantity: s, isGift: row.isGift, product: row.product });
      }
    }
    if (!flat.length) return undefined;
    return salesDraftCategories(flat);
  }, [isReturn, p.originalDetail, draft.rows]);

  const sizeGroupUnavailable = groupError;

  useEffect(() => {
    p.onFooterChange({
      styles: styleCount,
      money,
      qtyTotals,
      ...(draftCategorySummary ? { categorySummary: draftCategorySummary } : {}),
      sizeGroupBlocked: sizeGroupUnavailable,
      belowMinimumCount: belowMinRows.length,
    });
  }, [styleCount, money, qtyTotals, draftCategorySummary, sizeGroupUnavailable, belowMinRows.length]);

  const focusDealPriceOrEntry = (rowId: string) => {
    const priceInput = rootRef.current?.querySelector<HTMLInputElement>(`input[data-sales-deal-price="${CSS.escape(rowId)}"]`);
    if (priceInput && !priceInput.disabled) {
      priceInput.focus();
      priceInput.select();
      return;
    }
    entryInputRef.current?.focus();
    entryInputRef.current?.select();
  };

  // Row label print helper
  const buildRowLabelLines = (dr: SalesMatrixDraftRow): SalesLabelLineInput[] => {
    const lines: SalesLabelLineInput[] = [];
    for (const [sizeId, raw] of Object.entries(dr.sizeQuantities)) {
      const s = raw.trim().replace(/^-/, '');
      if (!s || !/^[1-9]\d{0,18}$/.test(s)) continue;
      const sku = dr.color && dr.fit
        ? dr.skus.find(k => k.colorId === dr.color!.id && k.fitId === dr.fit!.id && k.sizeId === sizeId)
        : undefined;
      if (!sku) continue;
      lines.push({
        skuId: sku.id,
        productCode: dr.product.code,
        productName: dr.product.name,
        colorName: dr.color?.name ?? '',
        fitName: dr.fit?.name ?? '',
        sizeName: sku.sizeName,
        quantity: s,
      });
    }
    return lines;
  };

  const handleSpecConfirm = (dr: SalesMatrixDraftRow, kind: 'color' | 'fit' | 'size', nextIds: readonly string[]) => {
    if (!nextIds.length) return;
    p.onClearRowError(dr.id);
    const sg = kind === 'size' && dr.product.sizeGroupId ? groups.get(dr.product.sizeGroupId) : undefined;
    const extraSpecs = sg ? sg.sizes.map(sz => ({ id: sz.id, name: sz.name })) : undefined;
    const res = m.replaceRowSpecsMultiple(dr.id, kind, nextIds, extraSpecs);
    if (res.status === 'needs-merge' && res.nextColor && res.nextFit && res.nextSize) {
      const mergedNextId = kind === 'color' ? res.nextColor.id : kind === 'fit' ? res.nextFit.id : res.nextSize.id;
      setMergePrompt({
        rowId: dr.id,
        kind,
        nextId: mergedNextId,
        productCode: dr.product.code,
        productName: dr.product.name,
        nextColorName: res.nextColor.name,
        nextFitName: res.nextFit.name,
        nextSizeName: res.nextSize.name,
        movingQuantity: res.movingQuantity ?? '0',
      });
      return;
    }
    if (res.status === 'updated' && res.targetRowId) {
      setAutoFocusRowId(res.targetRowId);
    }
  };

  const getSortedSizeChoices = (dr: SalesMatrixDraftRow): { value: string; label: string }[] => {
    const filtered = dr.skus.filter(s =>
      (!dr.color || s.colorId === dr.color.id)
      && (!dr.fit || s.fitId === dr.fit.id),
    );
    const pool = filtered.length ? filtered : dr.skus;
    const byId = new Map<string, string>();
    const sg = dr.product.sizeGroupId ? groups.get(dr.product.sizeGroupId) : undefined;
    const orderById = new Map<string, number>();
    if (sg) {
      sg.sizes.forEach((sz, index) => {
        orderById.set(sz.id, index);
        byId.set(sz.id, sz.name);
      });
    }
    for (const s of pool) if (!byId.has(s.sizeId)) byId.set(s.sizeId, s.sizeName);
    if (dr.size && !byId.has(dr.size.id)) byId.set(dr.size.id, dr.size.name);

    return [...byId.entries()]
      .sort(([idA], [idB]) => (orderById.get(idA) ?? Number.MAX_SAFE_INTEGER) - (orderById.get(idB) ?? Number.MAX_SAFE_INTEGER))
      .map(([value, label]) => ({ value, label }));
  };

  // Payment rows (Row 2 right, aligned 0px with 营业厅 + 出库仓 above)
  const paymentRows = draft.settlements.length > 0 ? draft.settlements : [null];
  const canToggleCreditSale = !p.caps.disallowZeroCreditSale && nonRetail && !draft.isCutoffHistory;
  const isCreditSale = canToggleCreditSale && state.explicitCreditSale;
  const paymentStatusText = draft.rows.length > 0 || draft.settlements.length > 0 ? formatSalesPaymentStatusText(money) : '';
  const paymentStatusTone = money.balanced
    ? 'is-balanced'
    : (money.differenceMinor !== null && money.differenceMinor < 0n && !isReturn ? 'is-over' : 'is-unbalanced');
  const paymentMethodChoices = useMemo(
    () => paymentMethods.map(pm => ({ value: pm.id, label: pm.name, ...(pm.isRecommended ? { badge: '推荐' } : {}) })),
    [paymentMethods],
  );

  const ungroupedRows = draft.rows.filter(r => !r.product.sizeGroupId);
  const failedSkuRows = draft.rows.filter(r => r.product.sizeGroupId && r.phase === 'error');
  const errorBannerText = [state.notice, state.errors.join('；')].filter(Boolean).join('；');

  const roundOffBlocked = Boolean(draft.historicalSaleOrigin) || isReturn || money.hasNegativeQty;
  useEffect(() => {
    if (roundOffBlocked && p.fieldErrors.orderDiscount) {
      p.onClearFieldError('orderDiscount');
    }
  }, [roundOffBlocked, p.fieldErrors.orderDiscount, p.onClearFieldError]);
  const canQuickRoundOff = !p.busy
    && !roundOffBlocked
    && money.unpricedRowCount === 0
    && !money.discountInvalid
    && money.settledMinor !== null
    && money.settledMinor > 0n
    && money.differenceMinor !== null
    && money.differenceMinor > 0n
    && money.grossMinor >= money.orderDiscountMinor + money.differenceMinor;
  const showRoundOffTop = !isReturn;
  const showBalanceSlot = creditStatus.showBalance && !p.caps.lockRetailCustomer;
  const tableDisabled = p.busy || sizeGroupUnavailable;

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
    <div ref={rootRef} style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: '1 1 0%', minHeight: 0 }}>
      {/* Unified 24-col 3-row header (no divider lines; exact vertical seam alignment):
          Row 1: Date(4) + Type(3) + Salesperson(5) + Hall(6) + Warehouse(6)
          Row 2: Customer(7) + [Customer Historical Balance + Round-Off](5) + V2 Composite Payment(12)
          Row 3: Note(24, label above input matching Transfer) */}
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
                  const hit = staffList.find(s => s.id === id);
                  if (!hit) return;
                  m.setSalesperson({
                    id: hit.id,
                    name: hit.name,
                    code: null,
                    hallId: hit.hallId ? entityId('hall', hit.hallId) : null,
                    hallName: hit.hallName,
                    paymentMethodId: null,
                    paymentMethodName: null,
                  });
                  // Auto-fill hall from salesperson when hall is empty or still auto-filled
                  if (hit.hallId && m.canAutoUpdateHall()) {
                    const matchedHall = halls.find(h => h.id === hit.hallId) ?? (hit.hallName
                      ? {
                          id: hit.hallId,
                          name: hit.hallName,
                          code: null,
                          hallId: entityId('hall', hit.hallId),
                          hallName: hit.hallName,
                          paymentMethodId: null,
                          paymentMethodName: null,
                        }
                      : null);
                    if (matchedHall && m.getSnapshot().draft.hall?.id !== matchedHall.id) {
                      p.onClearFieldError('hall');
                      p.onClearFieldError('warehouse');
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
              {p.fieldErrors.hall ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.hall}</span> : null}
            </div>
          </div>

          <div className="td-meta-field sales-span-6">
            <span className="td-meta-label">出库仓 <em className="td-req">*</em></span>
            <div className={`nj-field-err-wrap${p.fieldErrors.warehouse ? ' is-field-error' : ''}`}>
              <UiWarehousePicker
                {...warehouseOptions}
                mode="single"
                label="出库仓"
                valueKey="id"
                value={draft.warehouse ? [draft.warehouse.id] : []}
                disabled={p.busy}
                placeholder="选择出库仓"
                onChange={ids => {
                  p.onClearFieldError('warehouse');
                  setRetailCustomerAlert('');
                  const id = ids[0];
                  if (!id) { m.setWarehouse(null); return; }
                  const hit = warehouses.find(w => w.id === id);
                  if (hit) {
                    const hadHall = Boolean(draft.hall);
                    m.setWarehouse(hit);
                    if (!hadHall && hit.hallId) {
                      p.onClearFieldError('hall');
                      void syncHallDependents(hit.hallId);
                    }
                  }
                }}
              />
              {p.fieldErrors.warehouse ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.warehouse}</span> : null}
            </div>
          </div>

          <div className="td-meta-field sales-span-7">
            <div className="sales-field-head">
              <span className="td-meta-label">客户 <em className="td-req">*</em></span>
              {p.caps.lockRetailCustomer && draft.hall && !draft.customer && !p.busy ? (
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
                  {draft.customer?.name ?? (draft.hall ? '未配置默认零售客户' : '请先选择营业厅')}
                </div>
              ) : (
                <SalesCustomerSelectV2
                  session={p.session}
                  hallId={hallIdValue}
                  value={draft.customer}
                  disabled={p.busy}
                  refreshing={state.customerRefreshing}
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

          <div className={`sales-span-5 sales-balance-roundoff-group${showRoundOffTop ? '' : ' is-single'}`}>
            <div className="td-meta-field">
              <div className="sales-field-head">
                <span className="td-meta-label">客户余额</span>
                {showBalanceSlot && creditStatus.creditLimitMinor !== null ? (
                  <span className="sales-credit-meta" title={`销售信用额度 ${formatCreditLimitText(creditStatus.creditLimitMinor)}`}>
                    额度 {formatCreditLimitText(creditStatus.creditLimitMinor)}
                  </span>
                ) : null}
              </div>
              <div
                className="sales-balance-slot"
                title={showBalanceSlot
                  ? `${formatBalanceText(creditStatus.balanceMinor)}${creditStatus.creditLimitMinor !== null ? ` · 额度 ${formatCreditLimitText(creditStatus.creditLimitMinor)}` : ''}`
                  : undefined}
              >
                {showBalanceSlot ? (
                  <>
                    <strong className={`sales-balance-val${creditStatus.overLimit ? ' is-overlimit' : ''}`}>
                      {formatBalanceText(creditStatus.balanceMinor)}
                    </strong>
                    {creditStatus.overLimit ? <UiStatusTag tone="danger" label="超额" className="sales-inline-tag" /> : null}
                  </>
                ) : draft.customer ? (
                  <span className="sales-balance-muted">零售现结</span>
                ) : (
                  <span className="sales-balance-muted">—</span>
                )}
              </div>
            </div>

            {showRoundOffTop ? (
              <div className="td-meta-field">
                <div className="sales-field-head">
                  <span className="td-meta-label">抹零 <em className="td-req">*</em></span>
                  {canQuickRoundOff ? (
                    <UiCellLink
                      title={`将未收尾数 ¥${formatMinorToYuan(money.differenceMinor!)} 记入抹零并结清`}
                      onClick={() => {
                        p.onClearFieldError('orderDiscount');
                        m.applyRoundOffDifference(money.differenceMinor!);
                      }}
                    >
                      一键抹零
                    </UiCellLink>
                  ) : null}
                </div>
                <div className={`nj-field-err-wrap${p.fieldErrors.orderDiscount ? ' is-field-error' : ''}`}>
                  <div className={`sales-roundoff-box${money.discountInvalid ? ' is-invalid' : ''}${p.busy || roundOffBlocked ? ' is-disabled' : ''}`}>
                    <span className="sales-pay-currency" aria-hidden="true">¥</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label="抹零"
                      className="sales-pay-amt-input"
                      placeholder="0.00"
                      disabled={p.busy || roundOffBlocked}
                      title={roundOffBlocked ? '含负数数量或历史锁定单据不支持抹零' : undefined}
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
                  </div>
                  {p.fieldErrors.orderDiscount ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.orderDiscount}</span> : null}
                </div>
              </div>
            ) : null}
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

                    const amountInput = (
                      <div className={salespersonFixedPayment ? `sales-pay-amt sales-pay-amt--standalone${p.busy ? ' is-disabled' : ''}` : 'sales-pay-amt'}>
                        <span className="sales-pay-currency" aria-hidden="true">¥</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          aria-label={`第${idx + 1}笔${isReturn ? '退款金额' : '收款金额'}`}
                          className="sales-pay-amt-input"
                          placeholder="输入金额"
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
        {showBelowMinWarning ? (
          <UiAlertBar tone={p.caps.blockBelowMinimumApprove ? 'danger' : 'warning'} label="最低售价">
            {belowMinRows.map(b => `${b.productLabel} 成交价 ¥${b.dealPrice} 低于最低售价 ¥${b.minimumPrice}`).join('；')}。
            {p.caps.blockBelowMinimumApprove
              ? '可先点击「保存」存为草稿，需仓库人员或管理员审核通过。'
              : '请确认价格无误后再保存或审核。'}
          </UiAlertBar>
        ) : null}
        {creditStatus.overLimit && !p.caps.lockRetailCustomer ? (
          <UiAlertBar tone="warning" label="超出信用额度">
            当前{formatBalanceText(creditStatus.balanceMinor)} + 本单挂账 ¥{salesInputMoney(creditStatus.thisUnpaidMinor.toString())} = 预计总欠款 ¥{salesInputMoney(creditStatus.projectedDebtMinor.toString())}，已超出该客户销售信用额度（¥{salesInputMoney(creditStatus.creditLimitMinor!.toString())}），仍可直接审核，请注意控制应收风险。
          </UiAlertBar>
        ) : null}
        {errorBannerText ? <UiAlertBar tone="danger" label="提示">{errorBannerText}</UiAlertBar> : null}
        {groupError ? (
          <UiAlertBar tone="warning" label="尺码组" actions={<UiButton onClick={() => setGroupRetry(n => n + 1)}>重试</UiButton>}>
            商品尺码组尚未读取完成，当前明细暂不可编辑或审核，请重试加载。
          </UiAlertBar>
        ) : null}
        {ungroupedRows.map(row => (
          <UiAlertBar
            key={row.id}
            tone="warning"
            label="未配尺码组"
            actions={<UiButton disabled={p.busy} onClick={() => m.removeRow(row.id)}>删除该商品</UiButton>}
          >
            {row.product.code} {row.product.name} 未配置尺码组，无法参与销货，请删除后继续保存。
          </UiAlertBar>
        ))}
        {failedSkuRows.map(row => (
          <UiAlertBar
            key={row.id}
            tone="warning"
            label="规格读取失败"
            actions={
              <>
                <UiButton disabled={p.busy} onClick={() => void m.retryRowSkus(row.id)}>重试</UiButton>
                <UiButton disabled={p.busy} onClick={() => m.removeRow(row.id)}>删除</UiButton>
              </>
            }
          >
            {row.product.code} {row.product.name} 颜色/版型读取失败，可重试或删除重选。
          </UiAlertBar>
        ))}
        {undoRow && !p.busy ? (
          <UiAlertBar
            tone="info"
            label="已删除"
            actions={<UiButton onClick={() => { m.restoreRow(undoRow.row, undoRow.index); setUndoRow(null); }}>撤回</UiButton>}
          >
            已从本单移除「{undoRow.label}」（5 秒内可撤回）
          </UiAlertBar>
        ) : null}
      </div>

      <div className="td-stage">
        <div className="td-matrix-pane">
          <div className="td-section-bar">
            <div className="td-section-title">
              <strong>{isReturn ? '退货明细' : '销售明细'} <em className="td-req">*</em></strong>
              {draft.rows.length > 0 ? <span className="td-section-sub">共 {draft.rows.length} 条</span> : null}
            </div>
          </div>

          <div className="nj-matrix is-editable sales-sku-wrap">
            <div className="nj-matrix__scroll">
              <table className="sales-sku-table is-editable">
                <colgroup>
                  <col className="sales-sku-col-product" />
                  <col className="sales-sku-col-color" />
                  <col className="sales-sku-col-fit" />
                  <col className="sales-sku-col-size" />
                  <col className="sales-sku-col-qty" />
                  <col className="sales-sku-col-ref" />
                  <col className="sales-sku-col-discount" />
                  <col className="sales-sku-col-price" />
                  <col className="sales-sku-col-amount" />
                  <col className="sales-sku-col-action-ed" />
                </colgroup>
                <thead>
                  <tr>
                    <th>款号 / 商品名称 <em className="td-req">*</em></th>
                    <th>颜色 <em className="td-req">*</em></th>
                    <th>版型 <em className="td-req">*</em></th>
                    <th>尺码 <em className="td-req">*</em></th>
                    <th className="is-right sales-sku-grid-cell">数量 <em className="td-req">*</em></th>
                    <th className="is-right sales-sku-grid-cell">零售价</th>
                    <th className="is-right sales-sku-grid-cell">折扣</th>
                    <th className="is-right sales-sku-grid-cell">成交单价 <em className="td-req">*</em></th>
                    <th className="is-right sales-sku-grid-cell">金额</th>
                    <th className="is-center sales-sku-grid-cell">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.rows.map(dr => {
                    const rowErr = p.rowErrors[dr.id];
                    const stockHint = p.stockHintsByRowId?.[dr.id];
                    const active = p.viewProduct?.rowKey === dr.id;
                    const colorOpts = [...new Map<string, { value: string; label: string }>(
                      documentSpecOptions(dr.skus, 'color', dr).map(s => [s.colorId, { value: s.colorId, label: s.colorName }]),
                    ).values()];
                    if (dr.color && !colorOpts.some(o => o.value === dr.color!.id)) {
                      colorOpts.unshift({ value: dr.color.id, label: dr.color.name });
                    }
                    const fitOpts = [...new Map<string, { value: string; label: string }>(
                      documentSpecOptions(dr.skus, 'fit', dr).map(s => [s.fitId, { value: s.fitId, label: s.fitName }]),
                    ).values()];
                    if (dr.fit && !fitOpts.some(o => o.value === dr.fit!.id)) {
                      fitOpts.unshift({ value: dr.fit.id, label: dr.fit.name });
                    }
                    const sizeOpts = getSortedSizeChoices(dr);

                    const rawQty = getSalesRowQuantity(dr);
                    const qtyClean = rawQty.trim();
                    const qtyNeg = qtyClean.startsWith('-');
                    const qtyValid = /^-?[1-9]\d{0,18}$/.test(qtyClean);

                    const disp = resolveSalesRowPriceDisplay(dr);
                    const refPrice = productReferencePrice(dr.product);
                    const impliedDiscount = dr.pricingRule !== 'DISCOUNT' && dr.isGift !== true
                      ? computeImpliedDiscountLabel(disp.dealMinor, refPrice)
                      : null;

                    const canShowMenu = !p.caps.hideWholesalePrices
                      && nonRetail
                      && dr.isGift !== true
                      && !tableDisabled
                      && ((dr.product.wholesalePrices && dr.product.wholesalePrices.length > 0) || dr.product.lastDealPrice != null);
                    const isHistoryMatch = canShowMenu && dr.product.lastDealPrice != null && disp.dealPrice === dr.product.lastDealPrice;
                    const isBelowMin = showBelowMinWarning && belowMinKeySet.has(dr.id);
                    const needsZero = salesRowNeedsZeroConfirmation(dr);
                    const priceTitleParts: string[] = [];
                    if (isBelowMin) priceTitleParts.push(`低于最低售价 ¥${dr.product.minimumPrice}`);
                    if (isHistoryMatch && dr.product.lastDealDate) priceTitleParts.push(`客户历史价（${dr.product.lastDealDate}）`);
                    if (refPrice) priceTitleParts.push(`零售价 ¥${refPrice}${disp.discount ? `（${disp.discount}折）` : impliedDiscount ? `（约${impliedDiscount}）` : ''}`);

                    const amtMinor = disp.dealMinor !== null && qtyValid ? BigInt(qtyClean) * disp.dealMinor : null;
                    const labelLines = buildRowLabelLines(dr);

                    return (
                      <tr key={dr.id} className={active ? 'is-active-view' : undefined}>
                        <td className="sales-sku-inline-td">
                          <div className="sales-sku-product-edit">
                            <div className="sales-sku-product-picker-wrap">
                              <UiProductPicker
                                mode="single"
                                variant="inline"
                                allowDisabledSelection={false}
                                placeholder="搜索款号 / 名称"
                                disabled={tableDisabled}
                                products={entryProductChoices}
                                searchPage={searchEntryProductsPage}
                                readDetail={readEntryProductDetail}
                                historyKey={`nj.erp.sales.entryProducts:${p.principal.accountId}`}
                                value={[dr.product.id]}
                                onChange={ids => {
                                  const nextId = ids[0];
                                  if (!nextId) {
                                    const hasQty = Object.values(dr.sizeQuantities).some(v => v.trim() !== '');
                                    if (hasQty) {
                                      setDeleting({
                                        rowId: dr.id,
                                        label: [dr.product.code, dr.product.name, dr.color?.name, dr.fit?.name, dr.size?.name].filter(Boolean).join(' / '),
                                      });
                                    } else {
                                      p.onClearRowError(dr.id);
                                      m.removeRow(dr.id);
                                    }
                                    return;
                                  }
                                  if (nextId === dr.product.id) return;
                                  const found = entryProductMap.get(nextId);
                                  if (!found) return;
                                  p.onClearRowError(dr.id);
                                  void m.replaceRowProduct(dr.id, found).then(res => {
                                    if (res.ok && res.rowId) setAutoFocusRowId(res.rowId);
                                  });
                                }}
                              />
                            </div>
                            {dr.isGift === true ? <UiStatusTag tone="info" label="赠品" className="sales-sku-gift-badge" /> : null}
                          </div>
                        </td>

                        <td className={`sales-sku-inline-td${rowErr?.color ? ' nj-mx-cell-err' : ''}`}>
                          <div
                            data-sales-spec={`${dr.id}:color`}
                            className={`nj-field-err-wrap${rowErr?.color ? ' is-field-error' : ''}`}
                          >
                            <SalesSpecMultiSelectV2
                              ariaLabel={`${dr.product.code} 颜色`}
                              title="选择颜色"
                              placeholder="颜色"
                              value={dr.color?.id ?? ''}
                              {...(dr.color?.name ? { displayLabel: dr.color.name } : {})}
                              disabled={tableDisabled || dr.phase !== 'ready'}
                              options={colorOpts}
                              onConfirm={ids => handleSpecConfirm(dr, 'color', ids)}
                            />
                            {rowErr?.color ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{rowErr.color}</span> : null}
                          </div>
                        </td>

                        <td className={`sales-sku-inline-td${rowErr?.fit ? ' nj-mx-cell-err' : ''}`}>
                          <div
                            data-sales-spec={`${dr.id}:fit`}
                            className={`nj-field-err-wrap${rowErr?.fit ? ' is-field-error' : ''}`}
                          >
                            <SalesSpecMultiSelectV2
                              ariaLabel={`${dr.product.code} 版型`}
                              title="选择版型"
                              placeholder="版型"
                              value={dr.fit?.id ?? ''}
                              {...(dr.fit?.name ? { displayLabel: dr.fit.name } : {})}
                              disabled={tableDisabled || dr.phase !== 'ready'}
                              options={fitOpts}
                              onConfirm={ids => handleSpecConfirm(dr, 'fit', ids)}
                            />
                            {rowErr?.fit ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{rowErr.fit}</span> : null}
                          </div>
                        </td>

                        <td className={`sales-sku-inline-td${rowErr?.size ? ' nj-mx-cell-err' : ''}`}>
                          <div
                            data-sales-spec={`${dr.id}:size`}
                            className={`nj-field-err-wrap${rowErr?.size ? ' is-field-error' : ''}`}
                          >
                            <SalesSpecMultiSelectV2
                              ariaLabel={`${dr.product.code} 尺码`}
                              title="选择尺码"
                              placeholder="尺码"
                              value={dr.size?.id ?? ''}
                              {...(dr.size?.name ? { displayLabel: dr.size.name } : {})}
                              disabled={tableDisabled || dr.phase !== 'ready'}
                              options={sizeOpts}
                              onConfirm={ids => handleSpecConfirm(dr, 'size', ids)}
                            />
                            {rowErr?.size ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{rowErr.size}</span> : null}
                          </div>
                        </td>

                        <td className={`sales-sku-input-td sales-sku-grid-cell${rowErr?.qty || stockHint ? ' nj-mx-cell-err' : ''}`}>
                          <div className={`nj-field-err-wrap${rowErr?.qty ? ' is-field-error' : ''}`}>
                            <input
                              type="text"
                              inputMode="numeric"
                              data-sales-qty={dr.id}
                              aria-label={`${dr.product.code} 数量`}
                              className={`sales-sku-input${qtyNeg ? ' is-negative' : ''}${rowErr?.qty || stockHint?.blocking ? ' is-danger' : stockHint ? ' is-warn' : ''}`}
                              placeholder={isReturn ? '-1' : '1'}
                              value={rawQty}
                              disabled={tableDisabled || dr.phase !== 'ready'}
                              onFocus={e => e.currentTarget.select()}
                              onKeyDown={e => {
                                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                  e.preventDefault();
                                  focusDealPriceOrEntry(dr.id);
                                }
                              }}
                              onChange={e => {
                                p.onClearRowError(dr.id);
                                m.setRowQuantity(dr.id, e.target.value);
                              }}
                            />
                            {rowErr?.qty ? <span className="nj-err-bubble nj-err-bubble--bottom nj-err-bubble--right" role="alert">{rowErr.qty}</span> : stockHint ? (
                              <span
                                className={`nj-err-bubble nj-err-bubble--bottom nj-err-bubble--right${stockHint.blocking ? '' : ' nj-err-bubble--warning'}`}
                                role="status"
                                title={`${draft.warehouse?.name ?? '当前出库仓'}库存 ${stockHint.currentStock} 件，审核后预计 ${stockHint.afterStock} 件；负库存仍可正常保存草稿，审核时需二次确认`}
                              >
                                库存 {stockHint.currentStock} 件（可保存）
                              </span>
                            ) : null}
                          </div>
                        </td>

                        <td className="is-right nj-tabular sales-sku-grid-cell">
                          <span className="sales-mx-ref-val">
                            {(() => {
                              if (!refPrice) return '—';
                              const refMinor = parseYuanToMinor(refPrice);
                              return refMinor !== null ? formatSalesTableMoney(refMinor) : refPrice;
                            })()}
                          </span>
                        </td>

                        <td className="sales-sku-input-td is-right sales-sku-grid-cell">
                          {dr.isGift === true ? (
                            <span className="sales-mx-ref-val sales-sku-static-pad">—</span>
                          ) : (
                            <input
                              type="text"
                              inputMode="decimal"
                              className={`sales-sku-input${impliedDiscount && !disp.discount ? ' has-computed-placeholder' : ''}`}
                              aria-label={`${dr.product.code} 折扣`}
                              placeholder={impliedDiscount ?? '折'}
                              title={impliedDiscount ? `当前约 ${impliedDiscount}，可直接输入折扣重算单价` : '输入 0～10 折按零售价计算'}
                              value={disp.discount}
                              disabled={tableDisabled}
                              onFocus={e => e.currentTarget.select()}
                              onKeyDown={e => {
                                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                  e.preventDefault();
                                  focusDealPriceOrEntry(dr.id);
                                }
                              }}
                              onChange={e => {
                                p.onClearRowError(dr.id);
                                m.updateRowPricing(dr.id, { pricingRule: 'DISCOUNT', discount: e.target.value, zeroConfirmed: false });
                              }}
                            />
                          )}
                        </td>

                        <td className={`sales-sku-input-td sales-sku-grid-cell${rowErr?.dealPrice || (isBelowMin && dr.product.minimumPrice) ? ' nj-mx-cell-err' : ''}`}>
                          <div className={`nj-field-err-wrap${rowErr?.dealPrice ? ' is-field-error' : ''}`}>
                            <div className="sales-sku-price-cell">
                              {dr.isGift === true ? (
                                <span className="sales-mx-ref-val sales-sku-static-pad">0.00</span>
                              ) : (
                                <SalesPriceInputWithPopover
                                  product={dr.product}
                                  value={disp.dealPrice}
                                  placeholder=""
                                  ariaLabel={`${dr.product.code} 成交单价`}
                                  {...(priceTitleParts.length ? { title: priceTitleParts.join(' · ') } : {})}
                                  dataRowId={dr.id}
                                  className={`sales-sku-input${rowErr?.dealPrice || (isBelowMin && p.caps.blockBelowMinimumApprove) ? ' is-danger' : isBelowMin ? ' is-warn' : ''}`}
                                  disabled={tableDisabled}
                                  canShowMenu={canShowMenu}
                                  historyLabel={isHistoryMatch ? (dr.product.lastDealDate ? `历史价 ${dr.product.lastDealDate}` : '历史价') : null}
                                  onChange={val => {
                                    p.onClearRowError(dr.id);
                                    m.updateRowPricing(dr.id, { dealPrice: val, pricingRule: 'UNIT_PRICE', zeroConfirmed: false });
                                  }}
                                  onPickPrice={price => {
                                    p.onClearRowError(dr.id);
                                    m.updateRowPricing(dr.id, { dealPrice: price, pricingRule: 'UNIT_PRICE', zeroConfirmed: false });
                                  }}
                                  onEnter={() => {
                                    entryInputRef.current?.focus();
                                    entryInputRef.current?.select();
                                  }}
                                />
                              )}
                              {needsZero && !tableDisabled ? (
                                <UiCellLink
                                  title="点击确认按 0 元普通商品销售"
                                  onClick={() => setZeroConfirmRowId(dr.id)}
                                >
                                  确认0元
                                </UiCellLink>
                              ) : null}
                            </div>
                            {rowErr?.dealPrice ? (
                              <span className="nj-err-bubble nj-err-bubble--bottom nj-err-bubble--right" role="alert">{rowErr.dealPrice}</span>
                            ) : isBelowMin && dr.product.minimumPrice ? (
                              <span
                                className={`nj-err-bubble nj-err-bubble--bottom nj-err-bubble--right${p.caps.blockBelowMinimumApprove ? '' : ' nj-err-bubble--warning'}`}
                                role="status"
                              >
                                最低售价 ¥{dr.product.minimumPrice}
                              </span>
                            ) : null}
                          </div>
                        </td>

                        <td className="is-right nj-tabular sales-sku-grid-cell">
                          {amtMinor !== null ? (
                            <span className={`sales-mx-amt-val${amtMinor < 0n ? ' is-negative' : ''}`}>
                              {formatSalesTableMoney(amtMinor)}
                            </span>
                          ) : (
                            <span className="nj-muted">—</span>
                          )}
                        </td>

                        <td className="is-center sales-sku-grid-cell">
                          <div className="nj-mx-row-actions">
                            <button
                              type="button"
                              className="nj-mx-link"
                              onClick={() => p.onToggleViewProduct({
                                rowKey: dr.id,
                                productId: dr.product.id,
                                code: dr.product.code,
                                name: dr.product.name,
                              })}
                            >
                              查看
                            </button>
                            <button
                              type="button"
                              className="nj-mx-link"
                              disabled={p.busy}
                              aria-pressed={dr.isGift === true}
                              onClick={() => m.updateRowPricing(dr.id, { isGift: !dr.isGift, zeroConfirmed: false })}
                            >
                              {dr.isGift === true ? '撤赠' : '赠品'}
                            </button>
                            {p.caps.canPrintLabels ? (
                              <button
                                type="button"
                                className="nj-mx-link"
                                disabled={p.busy || labelLines.length === 0}
                                title={labelLines.length === 0 ? '选好规格与有效数量后即可打印吊牌' : '打印吊牌'}
                                onClick={() => p.onOpenRowLabel({
                                  kind: 'row',
                                  title: `${dr.product.code} ${dr.color?.name ?? ''}/${dr.fit?.name ?? ''}/${dr.size?.name ?? ''}`,
                                  sessionScope: dr.id,
                                  lines: labelLines,
                                })}
                              >
                                吊牌
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="nj-mx-link nj-mx-link--danger"
                              disabled={p.busy}
                              onClick={() => {
                                const hasQty = Object.values(dr.sizeQuantities).some(v => v.trim() !== '');
                                if (hasQty) {
                                  setDeleting({
                                    rowId: dr.id,
                                    label: [dr.product.code, dr.product.name, dr.color?.name, dr.fit?.name, dr.size?.name].filter(Boolean).join(' / '),
                                  });
                                } else {
                                  p.onClearRowError(dr.id);
                                  m.removeRow(dr.id);
                                }
                              }}
                            >
                              删除
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}

                  <tr className="nj-mx-entry-tr">
                    <td
                      className="nj-mx-entry-cell"
                      onInputCapture={() => { if (inlineScanError) setInlineScanError(''); }}
                      onKeyDownCapture={e => {
                        if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229 || tableDisabled) return;
                        if (inlineScanBusyRef.current) {
                          e.preventDefault();
                          e.stopPropagation();
                          return;
                        }
                        const raw = entryInputRef.current?.value.trim() ?? '';
                        if (raw.length < 4) return;
                        const lower = raw.toLowerCase();
                        const exactProduct = [...entryProductMap.values()].find(item => item.code.toLowerCase() === lower);
                        if (exactProduct) return;
                        const hasOpenMatch = Boolean(document.querySelector('.nj-pp-pop .nj-pp-item.is-active, .nj-pp-pop .nj-pp-item'));
                        if (hasOpenMatch && !/^[A-Za-z0-9_-]{8,}$/.test(raw)) return;
                        e.preventDefault();
                        e.stopPropagation();
                        inlineScanBusyRef.current = true;
                        setInlineScanError('');
                        const playBeep = () => {
                          try {
                            const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
                            if (!AudioCtx) return;
                            const ctx = new AudioCtx();
                            const osc = ctx.createOscillator();
                            const gain = ctx.createGain();
                            osc.type = 'sine';
                            osc.frequency.value = 320;
                            gain.gain.value = 0.06;
                            osc.connect(gain);
                            gain.connect(ctx.destination);
                            osc.start();
                            osc.stop(ctx.currentTime + 0.14);
                            osc.onended = () => { void ctx.close().catch(() => {}); };
                          } catch { /* audio optional */ }
                        };
                        const ctrl = m.createScanner(isReturn ? 'IN' : 'OUT');
                        void ctrl.scan(raw).then(ok => {
                          if (!ok) {
                            const reason = ctrl.getSnapshot().message || '未找到对应商品条码，请核对后重试。';
                            setInlineScanError(`条码「${raw}」扫码失败：${reason}`);
                            playBeep();
                          }
                        }).catch(() => {
                          setInlineScanError(`条码「${raw}」扫码未完成，请重试。`);
                          playBeep();
                        }).finally(() => {
                          ctrl.dispose();
                          inlineScanBusyRef.current = false;
                          setEntryPickerResetKey(n => n + 1);
                          requestAnimationFrame(() => entryInputRef.current?.focus({ preventScroll: true }));
                        });
                      }}
                    >
                      <UiProductPicker
                        key={entryPickerResetKey}
                        mode="single"
                        variant="inline"
                        allowDisabledSelection={false}
                        placeholder="搜索款号 / 名称 / 扫码回车添加商品"
                        disabled={tableDisabled}
                        inputRef={entryInputRef}
                        products={entryProductChoices}
                        searchPage={searchEntryProductsPage}
                        readDetail={readEntryProductDetail}
                        historyKey={`nj.erp.sales.entryProducts:${p.principal.accountId}`}
                        value={[]}
                        onChange={ids => {
                          setInlineScanError('');
                          const pickedId = ids[0];
                          if (!pickedId) return;
                          const found = entryProductMap.get(pickedId);
                          if (found) {
                            void m.addProductRow(found).then(res => {
                              if (res.ok && res.rowId) setAutoFocusRowId(res.rowId);
                            });
                          }
                        }}
                      />
                    </td>
                    <td colSpan={9}>
                      {inlineScanError ? <span className="sales-inline-scan-err" role="alert">{inlineScanError}</span> : null}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* Modals */}
      <UiModal
        visible={deleting !== null}
        title="删掉这条明细吗？"
        width={420}
        onCancel={() => setDeleting(null)}
        footer={
          <>
            <UiButton onClick={() => setDeleting(null)}>取消</UiButton>
            <UiButton
              type="primary"
              status="danger"
              disabled={p.busy}
              onClick={() => {
                if (deleting) {
                  p.onClearRowError(deleting.rowId);
                  const removed = m.removeRow(deleting.rowId);
                  if (removed) setUndoRow({ row: removed.row, index: removed.index, label: deleting.label });
                }
                setDeleting(null);
              }}
            >
              确认删除
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>{deleting?.label}：只从这张单里删，不会删除商品资料。</p>
      </UiModal>

      <UiModal
        visible={mergePrompt !== null}
        title="合并到已有明细吗？"
        width={440}
        onCancel={() => setMergePrompt(null)}
        footer={
          <>
            <UiButton onClick={() => setMergePrompt(null)}>取消</UiButton>
            <UiButton
              type="primary"
              disabled={p.busy}
              onClick={() => {
                if (!mergePrompt) return;
                m.replaceRowSpec(mergePrompt.rowId, mergePrompt.kind, mergePrompt.nextId, true);
                setMergePrompt(null);
              }}
            >
              确认合并
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          {mergePrompt?.productCode} {mergePrompt?.productName} · {mergePrompt?.nextColorName} / {mergePrompt?.nextFitName} / {mergePrompt?.nextSizeName}：
          原行 {mergePrompt?.movingQuantity ?? ''} 件将合并到本单已有的同规格同价明细中。
        </p>
      </UiModal>

      <UiModal
        visible={zeroConfirmRowId !== null}
        title="按 0 元录入吗？"
        width={420}
        onCancel={() => setZeroConfirmRowId(null)}
        footer={
          <>
            <UiButton onClick={() => setZeroConfirmRowId(null)}>取消</UiButton>
            <UiButton
              type="primary"
              onClick={() => {
                if (zeroConfirmRowId) {
                  p.onClearRowError(zeroConfirmRowId);
                  m.updateRowPricing(zeroConfirmRowId, { zeroConfirmed: true });
                }
                setZeroConfirmRowId(null);
              }}
            >
              确认 0 元录入
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>这条明细的单价是 0 元，不算赠品，审核时仍会计入库存变动并参与销售数量统计。</p>
      </UiModal>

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
    </div>
  );
}
