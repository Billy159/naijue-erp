import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type {
  CurrentFormProduct,
  CurrentSalesReferenceItem,
} from '../../../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import { compareSizeGroupRank } from '../../../../../../packages/domain/src/size-group-order.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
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
  UiSizeMatrix,
  UiWarehousePicker,
  type ProductChoice,
  type UiProductSearchPageResult,
  type UiSizeMatrixExtraColumn,
  type UiSizeMatrixRow,
  type UiSizeMatrixRowError,
  type UiSizeMatrixSection,
} from '../../ui/index.ts';
import {
  buildSalesStaffChoices,
  buildSalesWarehousePickerOptions,
  groupSalesRetouchedImages,
} from './adapters.ts';
import type { SalesLabelLineInput, SalesLabelModalRequest } from './SalesLabelModalV2.tsx';
import type { SalesViewedProductTarget } from './SalesProductSidePanelV2.tsx';
import {
  computeSalesCreditStatus,
  computeSalesMatrixLiveSummary,
  findBelowMinimumMatrixRows,
  formatBalanceText,
  formatCreditLimitText,
  formatMinorToYuan,
  formatSalesPaymentStatusText,
  isExplicitZeroSettlementRow,
  isNonRetailCustomer,
  parseYuanToMinor,
  productReferencePrice,
  resolveEditableSectionSizes,
  resolveSalesRowPriceDisplay,
  salesInputMoney,
  salesRowNeedsZeroConfirmation,
  type SalesLiveMoneySummary,
  type SalesRoleCapabilities,
} from './sales-v2-core.ts';
import type { SalesMatrixDraftRow, V2SalesSession, V2SalesStaffOption } from './session.ts';

const DEFAULT_EMPTY_SIZES = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', '无尺码'].map(name => ({ id: name, name }));

const SCAN_BTN_ICON = (
  <svg className="td-scan-btn-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 7V5a2 2 0 0 1 2-2h2" />
    <path d="M17 3h2a2 2 0 0 1 2 2v2" />
    <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
    <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
    <path d="M7 12h10" />
  </svg>
);

export interface SalesHeaderFieldErrors {
  hall?: string;
  salesperson?: string;
  customer?: string;
  warehouse?: string;
  settlement?: string;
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
  readonly sizeGroupBlocked: boolean;
  readonly belowMinimumCount: number;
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
  rowErrors: Record<string, UiSizeMatrixRowError>;
  onClearFieldError: (key: keyof SalesHeaderFieldErrors) => void;
  onClearRowError: (rowKey: string) => void;
  viewProduct: SalesViewedProductTarget | null;
  onToggleViewProduct: (target: SalesViewedProductTarget) => void;
  scanOpen: boolean;
  splitActive?: boolean;
  onToggleScan: () => void;
  onOpenRowLabel: (req: SalesLabelModalRequest) => void;
  onFooterChange: (info: SalesEditableFooterStats) => void;
}) {
  const m = p.session.matrix;
  const state = useSyncExternalStore(m.subscribe, m.getSnapshot, m.getSnapshot);
  const { draft } = state;
  const isReturn = draft.businessType === 'RETURN';

  // Dropdown candidate lists
  const [halls, setHalls] = useState<readonly CurrentSalesReferenceItem[]>([]);
  const [warehouses, setWarehouses] = useState<readonly CurrentSalesReferenceItem[]>([]);
  const [customers, setCustomers] = useState<readonly CurrentSalesReferenceItem[]>([]);
  const [staffList, setStaffList] = useState<readonly V2SalesStaffOption[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<readonly CurrentSalesReferenceItem[]>([]);
  const [accountsByMethod, setAccountsByMethod] = useState<ReadonlyMap<string, readonly CurrentSalesReferenceItem[]>>(() => new Map());
  const autoFillAccountForMethodRef = useRef<Set<string>>(new Set());
  const [refError, setRefError] = useState(false);
  const [refRetry, setRefRetry] = useState(0);
  const [hallSyncNotice, setHallSyncNotice] = useState('');

  // Size groups dictionary
  const [groups, setGroups] = useState<ReadonlyMap<string, DictionarySizeGroup>>(() => new Map());
  const [groupError, setGroupError] = useState(false);
  const [groupRetry, setGroupRetry] = useState(0);

  // Entry product search cache (customer-scoped for accurate wholesale/lastDealPrice/minimumPrice)
  const [entryProductMap, setEntryProductMap] = useState<ReadonlyMap<string, CurrentFormProduct>>(() => new Map());
  const entryProductMapRef = useRef(entryProductMap);
  entryProductMapRef.current = entryProductMap;
  const entryInputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [autoFocusRowKey, setAutoFocusRowKey] = useState<string | undefined>(undefined);

  // Price popover (wholesale & historical deal price quick pick)
  const [priceMenu, setPriceMenu] = useState<{ rowId: string; top?: number; bottom?: number; left: number; maxHeight: number } | null>(null);
  const openPriceMenu = (rowId: string, el: HTMLInputElement) => {
    const rect = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.right - 228, window.innerWidth - 236));
    const below = Math.max(0, window.innerHeight - rect.bottom - 12);
    const above = Math.max(0, rect.top - 12);
    const up = below < 260 && above > below;
    const maxHeight = Math.max(120, Math.min(300, up ? above : below));
    setPriceMenu(up ? { rowId, bottom: window.innerHeight - rect.top + 4, left, maxHeight } : { rowId, top: rect.bottom + 4, left, maxHeight });
  };
  useEffect(() => {
    if (!priceMenu) return;
    const dismiss = (e: Event) => {
      if (e.type === 'scroll' && e.target instanceof HTMLElement && e.target.closest('.sales-price-popover')) return;
      setPriceMenu(null);
    };
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [priceMenu]);

  // Confirmation dialogs
  const [deleting, setDeleting] = useState<{ rowId: string; label: string } | null>(null);
  const [undoRow, setUndoRow] = useState<{ row: SalesMatrixDraftRow; index: number; label: string } | null>(null);
  const [mergePrompt, setMergePrompt] = useState<{
    rowId: string;
    kind: 'color' | 'fit';
    nextId: string;
    productCode: string;
    productName: string;
    nextColorName: string;
    nextFitName: string;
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

  // Load halls & staff
  useEffect(() => {
    const scope = p.session.scope;
    if (!scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    setRefError(false);
    const loadAllRefs = async (kind: 'hall') => {
      const all: CurrentSalesReferenceItem[] = [];
      for (let page = 1; page <= 20; page++) {
        const res = await p.session.current.readSalesReferences({ kind, hallId: null, search: '', page, pageSize: 20 }, signal);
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
      loadAllRefs('hall').catch(onErr),
      p.session.readStaffOptions(signal).catch(onErr),
    ]).then(([hList, sList]) => {
      if (signal.aborted) return;
      if (hList) setHalls(hList);
      if (sList) setStaffList(sList);
      setRefError(hadErr);
    });
    return () => ctrl.abort();
  }, [p.session, p.denied, refRetry]);

  // Load hall-scoped warehouses, customers, and payment methods
  const hallIdValue = draft.hall?.id ?? null;
  useEffect(() => {
    const scope = p.session.scope;
    if (!scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    const typedHallId = hallIdValue ? entityId('hall', hallIdValue) : null;

    const loadAll = async (kind: 'warehouse' | 'customer' | 'paymentMethod') => {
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
      loadAll('warehouse').catch(onErr),
      loadAll('customer').catch(onErr),
      loadAll('paymentMethod').catch(onErr),
    ]).then(([whs, custs, methods]) => {
      if (signal.aborted) return;
      if (whs) setWarehouses(whs);
      if (custs) setCustomers(custs);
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
      // Auto-select recommended (or sole) payment account after user picked a method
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
        if (picked) {
          m.setSettlementAccount(row.key, picked);
        }
        autoFillAccountForMethodRef.current.delete(token);
        autoFillAccountForMethodRef.current.delete(`*:${row.method.id}`);
      }
    });
    return () => ctrl.abort();
  }, [methodIdsWanted, hallIdValue, p.session.current, p.session.scope, p.denied]);

  // Preload initial products for picker whenever hall/customer changes
  const customerIdValue = draft.customer?.id ?? null;
  useEffect(() => {
    const scope = p.session.scope;
    if (!scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    const context = hallIdValue ? { kind: 'SALES' as const, hallId: entityId('hall', hallIdValue) } : { kind: 'SALES_DRAFT' as const };
    const customerId = customerIdValue ? entityId('customer', customerIdValue) : undefined;
    void p.session.current.readProducts({ context, search: '', page: 1, pageSize: 20, ...(customerId ? { customerId } : {}) }, signal)
      .then(res => {
        if (signal.aborted) return;
        setEntryProductMap(new Map(res.items.map(item => [item.id, item])));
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

  // Options for header controls
  const hallChoices = useMemo(() => {
    const merged = draft.hall && !halls.some(h => h.id === draft.hall!.id) ? [draft.hall, ...halls] : halls;
    return merged.map(h => ({
      value: h.id,
      label: h.name,
      ...(p.principal.hallId && h.id === p.principal.hallId ? { badge: '本厅' } : {}),
    }));
  }, [halls, draft.hall, p.principal.hallId]);

  const staffChoices = useMemo(
    () => buildSalesStaffChoices(
      staffList,
      { currentEmployeeId: p.session.currentEmployee.id, currentHallId: draft.hall?.id ?? p.principal.hallId },
      draft.salesperson ? { id: draft.salesperson.id, name: draft.salesperson.name } : null,
    ),
    [staffList, p.session.currentEmployee.id, draft.hall?.id, p.principal.hallId, draft.salesperson],
  );

  const customerChoices = useMemo(() => {
    const merged = draft.customer && !customers.some(c => c.id === draft.customer!.id) ? [draft.customer, ...customers] : customers;
    return merged.map(c => ({
      value: c.id,
      label: c.name,
      ...(c.isRecommended ? { badge: '推荐' } : {}),
      ...(!draft.hall && c.hallName ? { meta: c.hallName } : {}),
    }));
  }, [customers, draft.customer, draft.hall]);

  const warehouseOptions = useMemo(() => {
    const merged = draft.warehouse && !warehouses.some(w => w.id === draft.warehouse!.id) ? [draft.warehouse, ...warehouses] : warehouses;
    return buildSalesWarehousePickerOptions(merged, draft.hall?.id ?? p.principal.hallId);
  }, [warehouses, draft.warehouse, draft.hall?.id, p.principal.hallId]);

  // Hall change sync helpers (sync recommended warehouse & salesperson retail customer)
  const syncHallDependents = useCallback(async (nextHallId: string, notifyWarehouse: boolean) => {
    const scope = p.session.scope;
    if (!scope.active) return;
    const typedHallId = entityId('hall', nextHallId);
    try {
      const whRes = await p.session.current.readSalesReferences({ kind: 'warehouse', hallId: typedHallId, search: '', page: 1, pageSize: 20 }, scope.signal);
      if (!scope.active || m.getSnapshot().draft.hall?.id !== nextHallId) return;
      if (!m.getSnapshot().draft.warehouse) {
        const rec = whRes.recommendationAvailability === 'AVAILABLE' ? whRes.items.filter(w => w.isRecommended === true) : [];
        const pick = rec.length === 1 ? rec[0] : whRes.items.length === 1 ? whRes.items[0] : undefined;
        if (pick && pick.hallId === nextHallId) {
          m.setWarehouse(pick);
          if (notifyWarehouse) setHallSyncNotice(`出库仓已同步为 ${pick.name}`);
        }
      }
      if (p.caps.lockRetailCustomer) {
        const custRes = await p.session.current.readSalesReferences({ kind: 'customer', hallId: typedHallId, search: '', page: 1, pageSize: 20 }, scope.signal);
        if (!scope.active || m.getSnapshot().draft.hall?.id !== nextHallId) return;
        if (custRes.items.length === 1) {
          if (m.getSnapshot().draft.customer?.id !== custRes.items[0]!.id) {
            await m.applyCustomer(custRes.items[0]!, false);
          }
        } else {
          if (m.getSnapshot().draft.customer) m.clearCustomer();
          setHallSyncNotice('当前营业厅未配置默认零售客户，请联系管理员在「营业厅与仓库」中设置。');
        }
      }
    } catch { /* non-fatal */ }
  }, [p.session, p.caps.lockRetailCustomer, m]);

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

  // Live tolerant financial projection (never flashes "¥—" while typing orderDiscount or dealPrice)
  const money = useMemo(() => computeSalesMatrixLiveSummary({
    businessType: draft.businessType,
    orderDiscount: draft.orderDiscount,
    rows: draft.rows.map(r => ({ ...r, key: r.id })),
    settlements: draft.settlements,
    settlementFactsMissing: draft.settlementFactsMissing,
    preservesHistoricalSale: Boolean(draft.historicalSaleOrigin),
  }), [draft]);

  const hasDiscountRow = useMemo(() => draft.rows.some(r => r.pricingRule === 'DISCOUNT'), [draft.rows]);
  const [showDiscountCols, setShowDiscountCols] = useState(hasDiscountRow);
  useEffect(() => {
    if (hasDiscountRow) setShowDiscountCols(true);
  }, [hasDiscountRow]);

  const hasFieldError = Object.keys(p.fieldErrors).length > 0;
  const [headerCollapsed, setHeaderCollapsed] = useState(Boolean(p.splitActive) && !hasFieldError);
  useEffect(() => {
    setHeaderCollapsed(Boolean(p.splitActive) && !hasFieldError);
  }, [p.splitActive, hasFieldError]);

  const nonRetail = isNonRetailCustomer(draft.customer);
  const creditStatus = useMemo(() => computeSalesCreditStatus(draft.customer, money, draft.isCutoffHistory), [draft.customer, money, draft.isCutoffHistory]);
  const belowMinRows = useMemo(() => findBelowMinimumMatrixRows(draft.rows.map(r => ({ ...r, key: r.id }))), [draft.rows]);
  const belowMinKeySet = useMemo(() => new Set(belowMinRows.map(b => b.rowKey)), [belowMinRows]);
  const showBelowMinWarning = belowMinRows.length > 0 && (p.caps.hideWholesalePrices || !nonRetail);

  const rowById = useMemo(() => new Map(draft.rows.map(r => [r.id, r])), [draft.rows]);

  // Group rows by size group
  const groupedSections = useMemo(() => {
    const sgIds = [...new Set(draft.rows.flatMap(r => (r.product.sizeGroupId ? [String(r.product.sizeGroupId)] : [])))];
    return sgIds
      .map(id => ({
        id,
        group: groups.get(id),
        rows: draft.rows.filter(r => r.product.sizeGroupId === id),
      }))
      .sort((a, b) => compareSizeGroupRank(a.group, b.group));
  }, [draft.rows, groups]);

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
  const sizeGroupUnavailable = groupError || groupedSections.some(sec => !sec.group);

  useEffect(() => {
    p.onFooterChange({
      styles: styleCount,
      money,
      qtyTotals,
      sizeGroupBlocked: sizeGroupUnavailable,
      belowMinimumCount: belowMinRows.length,
    });
  }, [styleCount, money, qtyTotals, sizeGroupUnavailable, belowMinRows.length]);

  const matrixSections: UiSizeMatrixSection[] = useMemo(() => groupedSections.map(sec => {
    const sizeList = resolveEditableSectionSizes(sec.group, sec.rows);
    const matrixSizes = sizeList.length ? sizeList : DEFAULT_EMPTY_SIZES;
    const rows: UiSizeMatrixRow[] = sec.rows.map(row => {
      const qtyRecord: Record<string, string> = {};
      for (const sz of matrixSizes) {
        const raw = row.sizeQuantities[sz.id] ?? '';
        qtyRecord[sz.id] = raw === '0' || raw === '-0' ? '' : raw;
      }
      return {
        key: row.id,
        productId: row.product.id,
        productCode: row.product.code,
        productName: row.product.name,
        color: row.color?.name ?? '',
        fit: row.fit?.name ?? '',
        quantities: qtyRecord,
        ...(row.phase !== 'ready' ? { availableSizeIds: [] } : {}),
        ...(row.phase === 'error' ? { replacementNotice: '规格读取失败，可在上方重试或删除' } : {}),
      };
    });
    return {
      sizeGroupId: sec.id,
      sizeGroupName: sec.group?.name ?? '尺码组',
      sizes: matrixSizes,
      rows,
    };
  }), [groupedSections]);

  // Default 2 price columns: 成交单价(80) / 金额(82); optional 参考价(56) / 折扣(46) on demand
  const extraColumns: readonly UiSizeMatrixExtraColumn[] = useMemo(() => {
    const discountCols: UiSizeMatrixExtraColumn[] = showDiscountCols
      ? [
          {
            key: 'refPrice',
            title: '参考价',
            width: 56,
            align: 'right',
            placement: 'after-subtotal',
            render: row => {
              const dr = rowById.get(row.key);
              const ref = dr ? productReferencePrice(dr.product) : null;
              return <span className="sales-mx-ref-val">{ref ?? '—'}</span>;
            },
          },
          {
            key: 'discount',
            title: '折扣',
            width: 46,
            align: 'right',
            placement: 'after-subtotal',
            render: (row, ctx) => {
              const dr = rowById.get(row.key);
              if (!dr) return null;
              const disp = resolveSalesRowPriceDisplay(dr);
              return (
                <input
                  type="text"
                  inputMode="decimal"
                  className="sales-mx-input"
                  aria-label={`${dr.product.code} 折扣`}
                  placeholder="折"
                  value={disp.discount}
                  disabled={ctx.disabled || dr.isGift === true}
                  onChange={e => {
                    p.onClearRowError(row.key);
                    m.updateRowPricing(dr.id, { pricingRule: 'DISCOUNT', discount: e.target.value, zeroConfirmed: false });
                  }}
                />
              );
            },
          },
        ]
      : [];
    return [
      ...discountCols,
      {
        key: 'dealPrice',
        title: '成交单价',
        width: showDiscountCols ? 74 : 80,
        align: 'right',
        placement: 'after-subtotal',
        render: (row, ctx) => {
          const dr = rowById.get(row.key);
          if (!dr) return null;
          const disp = resolveSalesRowPriceDisplay(dr);
          const refPrice = productReferencePrice(dr.product);
          const canShowMenu = !p.caps.hideWholesalePrices
            && nonRetail
            && dr.isGift !== true
            && !ctx.disabled
            && ((dr.product.wholesalePrices && dr.product.wholesalePrices.length > 0) || dr.product.lastDealPrice != null);
          const isHistoryMatch = canShowMenu && dr.product.lastDealPrice != null && disp.dealPrice === dr.product.lastDealPrice;
          const isBelowMin = belowMinKeySet.has(dr.id);
          const needsZero = salesRowNeedsZeroConfirmation(dr);
          const titleParts: string[] = [];
          if (isBelowMin) titleParts.push(`低于最低售价 ¥${dr.product.minimumPrice}`);
          if (isHistoryMatch && dr.product.lastDealDate) titleParts.push(`客户历史价（${dr.product.lastDealDate}）`);
          if (refPrice) titleParts.push(`参考价 ¥${refPrice}${disp.discount ? `（${disp.discount}折）` : ''}`);
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              {dr.isGift === true ? (
                <span className="sales-mx-gift-tag" style={{ marginLeft: 'auto' }}>赠品 0</span>
              ) : (
                <input
                  type="text"
                  inputMode="decimal"
                  data-sales-deal-price={dr.id}
                  className={`sales-mx-input${ctx.error ? ' is-danger' : isBelowMin ? ' is-warn' : ''}`}
                  aria-label={`${dr.product.code} 成交单价`}
                  placeholder={isHistoryMatch ? '' : (refPrice ? `¥${refPrice}` : '单价')}
                  title={titleParts.length ? titleParts.join(' · ') : undefined}
                  value={disp.dealPrice}
                  disabled={ctx.disabled}
                  onFocus={e => { if (canShowMenu) openPriceMenu(dr.id, e.currentTarget); }}
                  onClick={e => { if (canShowMenu) openPriceMenu(dr.id, e.currentTarget); }}
                  onBlur={() => setPriceMenu(cur => (cur?.rowId === dr.id ? null : cur))}
                  onKeyDown={e => {
                    if (e.key === 'Escape' && priceMenu?.rowId === dr.id) {
                      e.stopPropagation();
                      setPriceMenu(null);
                    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      setPriceMenu(null);
                      entryInputRef.current?.focus();
                      entryInputRef.current?.select();
                    }
                  }}
                  onChange={e => {
                    p.onClearRowError(row.key);
                    m.updateRowPricing(dr.id, { dealPrice: e.target.value, pricingRule: 'UNIT_PRICE', zeroConfirmed: false });
                  }}
                />
              )}
              {needsZero && !ctx.disabled ? (
                <button
                  type="button"
                  className="nj-mx-link"
                  style={{ fontSize: 11, flexShrink: 0 }}
                  title="点击确认按 0 元普通商品销售"
                  onClick={() => setZeroConfirmRowId(dr.id)}
                >
                  确0
                </button>
              ) : null}
            </div>
          );
        },
      },
      {
        key: 'lineAmount',
        title: '金额',
        width: showDiscountCols ? 76 : 82,
        align: 'right',
        placement: 'after-subtotal',
        render: row => {
          const dr = rowById.get(row.key);
          if (!dr) return null;
          const { dealMinor } = resolveSalesRowPriceDisplay(dr);
          if (dealMinor === null) return <span className="nj-muted">—</span>;
          let qtySum = 0n;
          let hasQty = false;
          for (const raw of Object.values(dr.sizeQuantities)) {
            const s = raw.trim();
            if (!s) continue;
            if (!/^-?[1-9]\d{0,18}$/.test(s)) return <span className="nj-muted">—</span>;
            qtySum += BigInt(s);
            hasQty = true;
          }
          if (!hasQty) return null;
          const amt = qtySum * dealMinor;
          return (
            <span className={`sales-mx-amt-val${amt < 0n ? ' is-negative' : ''}`}>
              {formatMinorToYuan(amt)}
            </span>
          );
        },
      },
    ];
  }, [rowById, showDiscountCols, p.caps.hideWholesalePrices, nonRetail, belowMinKeySet, priceMenu?.rowId, m, p.onClearRowError]);

  // Keyboard flow: Enter after last size cell jumps to that row's dealPrice input (then Enter there jumps to product search)
  const focusDealPriceForLastRow = () => {
    const active = document.activeElement as HTMLInputElement | null;
    const rowKey = active?.dataset.rowKey;
    if (rowKey) {
      const priceInput = rootRef.current?.querySelector<HTMLInputElement>(`input[data-sales-deal-price="${CSS.escape(rowKey)}"]`);
      if (priceInput && !priceInput.disabled) {
        priceInput.focus();
        priceInput.select();
        return;
      }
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

  const handleSpecChange = (row: UiSizeMatrixRow, kind: 'color' | 'fit', nextId: string) => {
    if (!nextId) return;
    p.onClearRowError(row.key);
    const res = m.replaceRowSpec(row.key, kind, nextId, false);
    if (res.status === 'needs-merge' && res.nextColor && res.nextFit) {
      setMergePrompt({
        rowId: row.key,
        kind,
        nextId,
        productCode: row.productCode,
        productName: row.productName,
        nextColorName: res.nextColor.name,
        nextFitName: res.nextFit.name,
        movingQuantity: res.movingQuantity ?? '0',
      });
    }
  };

  const lastSec = matrixSections[matrixSections.length - 1];
  const entrySizes = lastSec ? lastSec.sizes : DEFAULT_EMPTY_SIZES;
  const entryGroupId = lastSec ? lastSec.sizeGroupId : '__default__';

  const entryRowNode = (
    <UiProductPicker
      mode="single"
      variant="inline"
      allowDisabledSelection={false}
      placeholder="搜索款号 / 名称添加商品"
      inputRef={entryInputRef}
      products={entryProductChoices}
      searchPage={searchEntryProductsPage}
      readDetail={readEntryProductDetail}
      historyKey={`nj.erp.sales.entryProducts:${p.principal.accountId}`}
      value={[]}
      onChange={ids => {
        const pickedId = ids[0];
        if (!pickedId) return;
        const found = entryProductMap.get(pickedId);
        if (found) {
          void m.addProductRow(found).then(res => {
            if (res.ok && res.rowId) setAutoFocusRowKey(res.rowId);
          });
        }
      }}
    />
  );

  // Payment rows (Scheme B: top row 2)
  const paymentRows = draft.settlements.length > 0 ? draft.settlements : [null];
  const paymentStatusText = draft.rows.length > 0 || draft.settlements.length > 0 ? formatSalesPaymentStatusText(money) : '';
  const paymentMethodChoices = useMemo(
    () => paymentMethods.map(pm => ({ value: pm.id, label: pm.name, ...(pm.isRecommended ? { badge: '推荐' } : {}) })),
    [paymentMethods],
  );

  const ungroupedRows = draft.rows.filter(r => !r.product.sizeGroupId);
  const failedSkuRows = draft.rows.filter(r => r.product.sizeGroupId && r.phase === 'error');
  const errorBannerText = [state.notice, state.errors.join('；')].filter(Boolean).join('；');

  const activePriceMenuRow = priceMenu ? rowById.get(priceMenu.rowId) : undefined;
  const pricePopoverNode = priceMenu && activePriceMenuRow && typeof document !== 'undefined'
    ? createPortal(
        <div
          className="sales-price-popover"
          role="listbox"
          aria-label="批发价与历史价快捷选择"
          style={{
            left: priceMenu.left,
            maxHeight: priceMenu.maxHeight,
            ...(priceMenu.top !== undefined ? { top: priceMenu.top } : { bottom: priceMenu.bottom }),
          }}
        >
          <div className="sales-price-popover-head">
            <span>价格档位{productReferencePrice(activePriceMenuRow.product) ? ` · 参考价 ¥${productReferencePrice(activePriceMenuRow.product)}` : ''}</span>
            <span>单价</span>
          </div>
          {activePriceMenuRow.product.lastDealPrice != null ? (
            <button
              type="button"
              role="option"
              className="sales-price-option is-history"
              onMouseDown={e => {
                e.preventDefault();
                m.updateRowPricing(activePriceMenuRow.id, {
                  dealPrice: activePriceMenuRow.product.lastDealPrice!,
                  pricingRule: 'UNIT_PRICE',
                  zeroConfirmed: false,
                });
                setPriceMenu(null);
              }}
            >
              <span>历史成交价{activePriceMenuRow.product.lastDealDate ? ` (${activePriceMenuRow.product.lastDealDate})` : ''}</span>
              <strong>¥{activePriceMenuRow.product.lastDealPrice}</strong>
            </button>
          ) : null}
          {(activePriceMenuRow.product.wholesalePrices ?? []).map(opt => (
            <button
              type="button"
              role="option"
              key={opt.tier}
              className="sales-price-option"
              onMouseDown={e => {
                e.preventDefault();
                m.updateRowPricing(activePriceMenuRow.id, {
                  dealPrice: opt.price,
                  pricingRule: 'UNIT_PRICE',
                  zeroConfirmed: false,
                });
                setPriceMenu(null);
              }}
            >
              <span>{opt.label}</span>
              <strong>¥{opt.price}</strong>
            </button>
          ))}
          <div className="sales-price-popover-foot">点击选用 · 也可直接手填</div>
        </div>,
        document.body,
      )
    : null;

  const roundOffBlocked = Boolean(draft.historicalSaleOrigin) || isReturn || money.hasNegativeQty;
  const canQuickRoundOff = !p.busy
    && !roundOffBlocked
    && money.unpricedRowCount === 0
    && !money.discountInvalid
    && money.settledMinor !== null
    && money.settledMinor > 0n
    && money.differenceMinor !== null
    && money.differenceMinor > 0n
    && money.grossMinor >= money.orderDiscountMinor + money.differenceMinor;
  const showBalanceBox = creditStatus.showBalance && !p.caps.lockRetailCustomer;
  const showRoundOffField = !isReturn;

  return (
    <div ref={rootRef} style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: '1 1 0%', minHeight: 0 }}>
      {headerCollapsed && !hasFieldError ? (
        <div className="sales-meta-collapsed">
          <div className="sales-meta-collapsed-items">
            <strong>{draft.businessDate || '未选日期'}</strong>
            <span className="sales-meta-collapsed-sep">/</span>
            <span className={isReturn ? 'sales-neg-num' : undefined}>{isReturn ? '退货' : '销售'}</span>
            <span className="sales-meta-collapsed-sep">/</span>
            <span>{draft.hall?.name ?? '未选营业厅'}</span>
            <span className="sales-meta-collapsed-sep">/</span>
            <span>{draft.customer?.name ?? '未选客户'}</span>
            <span className="sales-meta-collapsed-sep">/</span>
            <span>{draft.warehouse?.name ?? '未选出库仓'}</span>
            {paymentStatusText ? (
              <>
                <span className="sales-meta-collapsed-sep">/</span>
                <span className={`sales-payment-status ${money.balanced ? 'is-balanced' : 'is-unbalanced'}`}>{paymentStatusText}</span>
              </>
            ) : null}
          </div>
          <UiCellLink onClick={() => setHeaderCollapsed(false)}>展开表头</UiCellLink>
        </div>
      ) : (
        <div className="td-doc-meta is-editable">
          <div className="sales-meta-grid-12">
          {/* Row 1: 6 equal columns */}
          <div className="td-meta-field sales-col-2">
            <span className="td-meta-label">单据日期 <em className="td-req">*</em></span>
            <UiDatePicker
              ariaLabel="单据日期"
              value={draft.businessDate}
              allowClear={false}
              disabled={p.busy}
              onChange={businessDate => m.setHeader({ businessDate })}
            />
          </div>

          <div className="td-meta-field sales-col-2">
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
                else m.setBusinessMode(nextMode);
              }}
            />
          </div>

          <div className="td-meta-field sales-col-2">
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
                  setHallSyncNotice('');
                  const hit = halls.find(h => h.id === id) ?? (draft.hall?.id === id ? draft.hall : null);
                  if (!hit) return;
                  const prevId = draft.hall?.id ?? null;
                  const { clearedWarehouse } = m.setHall(hit);
                  if (prevId !== hit.id && p.caps.lockRetailCustomer && m.getSnapshot().draft.customer) {
                    m.clearCustomer();
                  }
                  void syncHallDependents(hit.id, clearedWarehouse);
                }}
              />
              {p.fieldErrors.hall ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.hall}</span> : null}
            </div>
          </div>

          <div className="td-meta-field sales-col-2">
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
                  if (hit) {
                    m.setSalesperson({
                      id: hit.id,
                      name: hit.name,
                      code: null,
                      hallId: hit.hallId ? entityId('hall', hit.hallId) : null,
                      hallName: hit.hallName,
                      paymentMethodId: null,
                      paymentMethodName: null,
                    });
                  }
                }}
              />
              {p.fieldErrors.salesperson ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.salesperson}</span> : null}
            </div>
          </div>

          <div className="td-meta-field sales-col-2">
            <span className="td-meta-label">客户 <em className="td-req">*</em></span>
            <div className={`nj-field-err-wrap${p.fieldErrors.customer ? ' is-field-error' : ''}`}>
              {p.caps.lockRetailCustomer ? (
                <div className="sales-locked-customer" title={draft.customer?.name ?? '本营业厅默认零售客户'}>
                  <span>{draft.customer?.name ?? (draft.hall ? '未配置默认零售客户' : '请先选择营业厅')}</span>
                  {draft.hall && !draft.customer && !p.busy ? (
                    <UiCellLink onClick={() => void syncHallDependents(draft.hall!.id, false)}>重试</UiCellLink>
                  ) : null}
                </div>
              ) : (
                <UiSelect
                  ariaLabel="客户"
                  value={draft.customer?.id ?? ''}
                  placeholder="选择客户"
                  disabled={p.busy || state.customerRefreshing}
                  allowClear={false}
                  showSearch
                  choices={customerChoices}
                  onChange={id => {
                    p.onClearFieldError('customer');
                    setHallSyncNotice('');
                    const hit = customers.find(c => c.id === id);
                    if (!hit) return;
                    if (!p.caps.hideWholesalePrices && m.customerTierChangeRequiresPrompt(hit)) {
                      setCustomerSwitchPrompt(hit);
                    } else {
                      void m.applyCustomer(hit, false).then(ok => {
                        const after = m.getSnapshot().draft;
                        if (ok && after.hall && !after.warehouse) void syncHallDependents(after.hall.id, false);
                      });
                    }
                  }}
                />
              )}
              {p.fieldErrors.customer ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.customer}</span> : null}
            </div>
          </div>

          <div className="td-meta-field sales-col-2">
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
                  setHallSyncNotice('');
                  const id = ids[0];
                  if (!id) { m.setWarehouse(null); return; }
                  const hit = warehouses.find(w => w.id === id);
                  if (hit) {
                    const hadHall = Boolean(draft.hall);
                    m.setWarehouse(hit);
                    if (!hadHall && hit.hallId && p.caps.lockRetailCustomer) {
                      void syncHallDependents(hit.hallId, false);
                    }
                  }
                }}
              />
              {p.fieldErrors.warehouse ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.warehouse}</span> : null}
            </div>
          </div>

          {/* Row 2 (Scheme B + Top Round-Off): Customer balance + 抹零 + Multi-payment rows + Note */}
          {showBalanceBox ? (
            <div className="td-meta-field sales-col-2">
              <div className="sales-balance-label-row">
                <span className="td-meta-label">客户余额</span>
                {creditStatus.creditLimitMinor !== null ? (
                  <span className="sales-credit-meta">额度 {formatCreditLimitText(creditStatus.creditLimitMinor)}</span>
                ) : null}
              </div>
              <div className={`sales-balance-box${creditStatus.overLimit ? ' is-overlimit' : ''}`}>
                <span className="sales-balance-val">{formatBalanceText(creditStatus.balanceMinor)}</span>
                {creditStatus.overLimit ? <span className="sales-overlimit-pill">超额</span> : null}
              </div>
            </div>
          ) : null}

          {showRoundOffField ? (
            <div className="td-meta-field sales-col-2">
              <span className="td-meta-label">抹零</span>
              <div className="sales-roundoff-input">
                <UiFilterInput
                  aria-label="抹零"
                  placeholder="0.00"
                  allowClear={false}
                  disabled={p.busy || roundOffBlocked}
                  title={roundOffBlocked ? '含负数数量或历史锁定单据不支持抹零' : undefined}
                  value={draft.orderDiscount}
                  onChange={orderDiscount => m.setHeader({ orderDiscount })}
                  onBlur={() => {
                    const current = m.getSnapshot().draft.orderDiscount;
                    const raw = current.trim();
                    if (raw === '') {
                      if (current !== '0.00') m.setHeader({ orderDiscount: '0.00' });
                    } else {
                      const parsed = parseYuanToMinor(raw.endsWith('.') ? raw.slice(0, -1) : raw);
                      if (parsed !== null) {
                        const formatted = formatMinorToYuan(parsed);
                        if (formatted !== current) m.setHeader({ orderDiscount: formatted });
                      }
                    }
                  }}
                />
              </div>
            </div>
          ) : null}

          <div className={`td-meta-field ${showBalanceBox && showRoundOffField ? 'sales-col-5' : (showBalanceBox || showRoundOffField) ? 'sales-col-6' : 'sales-col-7'}`}>
            <div className="sales-payment-head">
              <span className="td-meta-label">
                {isReturn ? '退款' : '收款'}
                {p.caps.disallowZeroCreditSale ? <> <em className="td-req">*</em></> : null}
                {!p.caps.disallowZeroCreditSale && nonRetail && !isReturn ? <span className="sales-credit-meta" style={{ marginLeft: 6 }}>挂账填 0</span> : null}
              </span>
              <div className="sales-payment-status-wrap">
                {paymentStatusText ? (
                  <span className={`sales-payment-status ${money.balanced ? 'is-balanced' : 'is-unbalanced'}`}>
                    {paymentStatusText}
                  </span>
                ) : null}
                {canQuickRoundOff ? (
                  <button
                    type="button"
                    className="sales-roundoff-btn"
                    title={`将未收尾数 ¥${formatMinorToYuan(money.differenceMinor!)} 记入抹零并结清`}
                    onClick={() => m.applyRoundOffDifference(money.differenceMinor!)}
                  >
                    抹零
                  </button>
                ) : null}
              </div>
            </div>
            <div className={`nj-field-err-wrap${p.fieldErrors.settlement ? ' is-field-error' : ''}`}>
              <div className="sales-payment-rows">
                {paymentRows.map((payment, idx) => {
                  const isZeroRow = !p.caps.disallowZeroCreditSale && !draft.isCutoffHistory && Boolean(payment && isExplicitZeroSettlementRow(payment));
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
                  const amountDisplay = payment
                    ? (payment.direction === 'REFUND' ? '-' : '') + payment.amount
                    : ((p.caps.disallowZeroCreditSale || nonRetail) && !isReturn ? '' : '0.00');

                  return (
                    <div key={payment?.key ?? `blank-${idx}`} className="sales-payment-row">
                      <UiSelect
                        ariaLabel={`第${idx + 1}笔支付方式`}
                        placeholder="支付方式"
                        value={payment?.method?.id ?? ''}
                        disabled={p.busy || isZeroRow}
                        allowClear
                        showSearch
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
                              const picked = rec.length === 1 ? rec[0] : (cached.length === 1 ? cached[0] : null);
                              if (picked) m.setSettlementAccount(targetRow.key, picked);
                            } else {
                              autoFillAccountForMethodRef.current.add(`${targetRow?.key ?? '*'}:${hit.id}`);
                            }
                          }
                        }}
                      />
                      <UiSelect
                        ariaLabel={`第${idx + 1}笔资金账户`}
                        placeholder="资金账户"
                        value={payment?.account?.id ?? ''}
                        disabled={p.busy || isZeroRow || !payment?.method}
                        allowClear
                        showSearch
                        choices={acctChoices}
                        onChange={aid => {
                          p.onClearFieldError('settlement');
                          if (!payment) return;
                          const hit = acctList.find(a => a.id === aid) ?? null;
                          m.setSettlementAccount(payment.key, hit);
                        }}
                      />
                      <UiFilterInput
                        aria-label={`第${idx + 1}笔${isReturn ? '退款金额' : '收款金额'}`}
                        placeholder={(p.caps.disallowZeroCreditSale || nonRetail) && !isReturn ? '待填写' : '0.00'}
                        allowClear={false}
                        disabled={p.busy}
                        value={amountDisplay}
                        onChange={val => {
                          p.onClearFieldError('settlement');
                          m.updateSignedSettlement(payment?.key ?? null, val);
                        }}
                      />
                      <span className="sales-payment-row-actions">
                        {idx === paymentRows.length - 1 && paymentRows.length < 3 ? (
                          <UiCellLink
                            disabled={p.busy || !payment || isZeroRow}
                            onClick={() => m.addSettlement()}
                          >
                            +添加
                          </UiCellLink>
                        ) : null}
                        {payment && paymentRows.length > 1 ? (
                          <UiCellLink
                            disabled={p.busy}
                            onClick={() => m.removeSettlement(payment.key)}
                          >
                            删
                          </UiCellLink>
                        ) : null}
                      </span>
                    </div>
                  );
                })}
              </div>
              {p.fieldErrors.settlement ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{p.fieldErrors.settlement}</span> : null}
            </div>
          </div>

          <div className={`td-meta-field ${showBalanceBox && showRoundOffField ? 'sales-col-3' : (showBalanceBox || showRoundOffField) ? 'sales-col-4' : 'sales-col-5'}`}>
            <div className="sales-payment-head">
              <span className="td-meta-label">备注</span>
              {p.splitActive && !hasFieldError ? <UiCellLink onClick={() => setHeaderCollapsed(true)}>收起表头</UiCellLink> : null}
            </div>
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
      )}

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
        {hallSyncNotice ? (
          <UiAlertBar tone="info" label="同步" onClose={() => setHallSyncNotice('')}>{hallSyncNotice}</UiAlertBar>
        ) : null}
        {refError ? (
          <UiAlertBar tone="warning" label="资料读取" actions={<UiButton onClick={() => setRefRetry(n => n + 1)}>重试</UiButton>}>
            营业厅 / 仓库 / 客户 / 营业员候选读取失败，可点击重试恢复。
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
        {state.customerRefreshing ? (
          <UiAlertBar tone="info" label="价格同步">正在按新客户刷新商品参考价与历史价，请稍候…</UiAlertBar>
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
              <strong>{isReturn ? '退货明细' : '销售明细'}</strong>
              {matrixSections.length > 0 ? <span className="td-section-sub">{matrixSections.length} 个尺码组</span> : null}
              <span className="td-section-sub">
                {isReturn ? '（退货单直接输数字自动记为负数）' : '（退换货可直接输负数）'}
              </span>
            </div>
            <div className="td-section-actions">
              <UiButton onClick={() => setShowDiscountCols(v => !v)}>
                {showDiscountCols ? '收起折扣列' : '显示折扣列'}
              </UiButton>
              <UiButton
                type={p.scanOpen ? 'secondary' : 'primary'}
                className={p.scanOpen ? 'td-scan-trigger' : 'td-scan-primary-btn'}
                disabled={p.busy || !m.canScan}
                onClick={p.onToggleScan}
              >
                {SCAN_BTN_ICON}
                <span>{p.scanOpen ? '收起扫码录入' : '扫码录入'}</span>
              </UiButton>
            </div>
          </div>

          <UiSizeMatrix
            className={`sales-matrix${showDiscountCols ? ' has-discount-cols' : ''}`}
            editable={!p.busy && !sizeGroupUnavailable}
            disabled={p.busy || sizeGroupUnavailable}
            allowNegative
            extraColumns={extraColumns}
            sections={matrixSections}
            {...(autoFocusRowKey ? { autoFocusRowKey } : {})}
            {...(p.viewProduct?.rowKey ? { activeRowKey: p.viewProduct.rowKey } : {})}
            rowErrors={p.rowErrors}
            entryRow={{ sizeGroupId: entryGroupId, sizes: entrySizes, productNode: entryRowNode }}
            onQuantityChange={(rowKey, sizeId, raw) => {
              p.onClearRowError(rowKey);
              m.setRowSizeQuantity(rowKey, sizeId, raw);
            }}
            onEnterAfterLastQty={focusDealPriceForLastRow}
            renderProductCell={row => {
              const dr = rowById.get(row.key);
              return (
                <UiProductPicker
                  mode="single"
                  variant="inline"
                  allowDisabledSelection={false}
                  placeholder="搜索款号 / 名称"
                  disabled={p.busy}
                  products={entryProductChoices}
                  searchPage={searchEntryProductsPage}
                  readDetail={readEntryProductDetail}
                  historyKey={`nj.erp.sales.entryProducts:${p.principal.accountId}`}
                  value={[row.productId]}
                  onChange={ids => {
                    const nextId = ids[0];
                    if (!nextId) {
                      if (!dr) return;
                      const hasQty = Object.values(dr.sizeQuantities).some(v => v.trim() !== '');
                      if (hasQty) {
                        setDeleting({
                          rowId: dr.id,
                          label: [dr.product.code, dr.product.name, dr.color?.name, dr.fit?.name].filter(Boolean).join(' / '),
                        });
                      } else {
                        p.onClearRowError(dr.id);
                        m.removeRow(dr.id);
                      }
                      return;
                    }
                    if (nextId === row.productId) return;
                    const found = entryProductMap.get(nextId);
                    if (!found) return;
                    p.onClearRowError(row.key);
                    void m.replaceRowProduct(row.key, found).then(res => {
                      if (res.ok && res.rowId) setAutoFocusRowKey(res.rowId);
                    });
                  }}
                />
              );
            }}
            renderColorCell={row => {
              const dr = rowById.get(row.key);
              if (!dr) return null;
              const opts: { value: string; label: string }[] = [...new Map<string, { value: string; label: string }>(
                documentSpecOptions(dr.skus, 'color', dr).map(sku => [sku.colorId, { value: sku.colorId, label: sku.colorName }]),
              ).values()];
              if (dr.color && !opts.some(o => o.value === dr.color!.id)) {
                opts.unshift({ value: dr.color.id, label: dr.color.name });
              }
              return (
                <div data-nj-spec-empty={dr.color ? undefined : 'true'}>
                  <UiSelect
                    variant="inline"
                    ariaLabel="颜色"
                    value={dr.color?.id ?? ''}
                    placeholder="颜色"
                    disabled={p.busy || dr.phase !== 'ready'}
                    choices={opts}
                    onChange={cid => handleSpecChange(row, 'color', cid)}
                  />
                </div>
              );
            }}
            renderFitCell={row => {
              const dr = rowById.get(row.key);
              if (!dr) return null;
              const opts: { value: string; label: string }[] = [...new Map<string, { value: string; label: string }>(
                documentSpecOptions(dr.skus, 'fit', dr).map(sku => [sku.fitId, { value: sku.fitId, label: sku.fitName }]),
              ).values()];
              if (dr.fit && !opts.some(o => o.value === dr.fit!.id)) {
                opts.unshift({ value: dr.fit.id, label: dr.fit.name });
              }
              return (
                <div data-nj-spec-empty={dr.fit ? undefined : 'true'}>
                  <UiSelect
                    variant="inline"
                    ariaLabel="版型"
                    value={dr.fit?.id ?? ''}
                    placeholder="版型"
                    disabled={p.busy || dr.phase !== 'ready'}
                    choices={opts}
                    onChange={fid => handleSpecChange(row, 'fit', fid)}
                  />
                </div>
              );
            }}
            renderRowLabelAction={row => {
              const dr = rowById.get(row.key);
              if (!dr) return null;
              const labelLines = buildRowLabelLines(dr);
              return (
                <>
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
                      title={labelLines.length === 0 ? '填写有效数量后即可打印吊牌' : '选码打印吊牌'}
                      onClick={() => p.onOpenRowLabel({
                        kind: 'row',
                        title: `${dr.product.code} ${dr.color?.name ?? ''}/${dr.fit?.name ?? ''}`,
                        sessionScope: dr.id,
                        lines: labelLines,
                      })}
                    >
                      吊牌
                    </button>
                  ) : null}
                </>
              );
            }}
            onViewProduct={row => p.onToggleViewProduct({
              rowKey: row.key,
              productId: row.productId,
              code: row.productCode,
              name: row.productName,
            })}
            onDeleteRow={row => {
              const dr = rowById.get(row.key);
              if (!dr) return;
              const hasQty = Object.values(dr.sizeQuantities).some(v => v.trim() !== '');
              if (hasQty) {
                setDeleting({
                  rowId: dr.id,
                  label: [dr.product.code, dr.product.name, dr.color?.name, dr.fit?.name].filter(Boolean).join(' / '),
                });
              } else {
                p.onClearRowError(dr.id);
                m.removeRow(dr.id);
              }
            }}
          />
        </div>
      </div>

      {pricePopoverNode}

      {/* Modals */}
      <UiModal
        visible={deleting !== null}
        title="删掉这组明细吗？"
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
          {mergePrompt?.productCode} {mergePrompt?.productName} · {mergePrompt?.nextColorName} / {mergePrompt?.nextFitName}：
          原行 {mergePrompt?.movingQuantity ?? ''} 件将按尺码合并到本单已有的同款同色同版型同价明细中。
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
                if (typeSwitchTarget) m.setBusinessMode(typeSwitchTarget);
                setTypeSwitchTarget(null);
              }}
            >
              确认切换
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>切换后，已录商品数量的正负方向会跟着翻转，整单优惠与收退款也会清零，请切换后重新核对。</p>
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
                setCustomerSwitchPrompt(null);
                if (target) {
                  void m.applyCustomer(target, false).then(ok => {
                    const after = m.getSnapshot().draft;
                    if (ok && after.hall && !after.warehouse) void syncHallDependents(after.hall.id, false);
                  });
                }
              }}
            >
              保留原价
            </UiButton>
            <UiButton
              type="primary"
              onClick={() => {
                const target = customerSwitchPrompt;
                setCustomerSwitchPrompt(null);
                if (target) {
                  void m.applyCustomer(target, true).then(ok => {
                    const after = m.getSnapshot().draft;
                    if (ok && after.hall && !after.warehouse) void syncHallDependents(after.hall.id, false);
                  });
                }
              }}
            >
              按新客户重算
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          新客户「{customerSwitchPrompt?.name}」的默认价格等级与原客户不同。选择「按新客户重算」会更新已录入商品的参考价与成交单价；选择「保留原价」则维持当前单价不变。
        </p>
      </UiModal>
    </div>
  );
}
