import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReplenishmentOrderDetailDto, ReplenishmentProductStockColorDto, ReplenishmentProductStockDto, ReplenishmentStoreOption } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import { ReplenishmentHttpError, type ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import {
  UiAlertBar,
  UiButton,
  UiDatePicker,
  UiDrawer,
  UiFilterInput,
  UiModal,
  UiProductPicker,
  UiSelect,
  UiSizeMatrix,
  UiStatusTag,
  type ProductChoice,
  type UiProductSearchPageResult,
  type UiSizeMatrixRow,
} from '../../ui/index.ts';
import { isSameResponsibleHall, orderedResponsibleStaff } from '../../ui/warehouse-region.ts';
import { groupRetouchedImages } from '../transfer/adapters.ts';
import {
  buildEditorMatrixSections,
  buildOrderedStoreChoices,
  countOverStockSizes,
  DEFAULT_EMPTY_SIZES,
  editorRowIdentity,
  formatStockSummaryAttributes,
  loadErpPendingCreate,
  mergeColorRow,
  readReplenishStaffOptions,
  removeErpPendingCreate,
  saveErpPendingCreate,
  todayBusinessDate,
  type ReplenishEditorRow,
  type ReplenishRoleCapabilities,
  type ReplenishStaffOption,
} from './model.ts';
import { isSalespersonOnly } from '../../../../../../packages/domain/src/roles.ts';
import { ReplenishProductSidePanelV2, type ReplenishViewedProductTarget } from './ReplenishProductSidePanelV2.tsx';

const RETAINED_STAFF_PREFIX = '__retained__:';

export function ReplenishCreateDrawerV2(p: {
  principal: AuthenticationPrincipal;
  httpOptions: HttpQueryOptions;
  caps: ReplenishRoleCapabilities;
  initialPrefill: ReplenishmentOrderDetailDto | null;
  scope: ReadScope;
  client: ReplenishmentHttpClient;
  productReader: ProductReadOnlyReader;
  onGuardStateChange?: (state: { readonly dirty: boolean; readonly writing: boolean }) => void;
  onClose: () => void;
  onCreated: (order: ReplenishmentOrderDetailDto) => void;
  denied: (error: HttpQueryError) => void;
}) {
  const accountId = p.principal.accountId;
  const defaultHallId = p.principal.hallId;
  const defaultAuthorName = p.principal.staffName ?? p.principal.loginName;
  const isSales = p.caps.isSalesperson;
  const savedPending = useRef(p.initialPrefill ? null : loadErpPendingCreate(accountId)).current;

  const initAuthor = savedPending?.authorName
    ?? (p.initialPrefill?.authorName && p.initialPrefill.authorName !== '未填写' ? p.initialPrefill.authorName : defaultAuthorName);

  const [businessDate, setBusinessDate] = useState(savedPending?.businessDate ?? p.initialPrefill?.businessDate ?? todayBusinessDate());
  const [stores, setStores] = useState<readonly ReplenishmentStoreOption[]>([]);
  const [hallId, setHallId] = useState(savedPending?.hallId ?? p.initialPrefill?.hallId ?? defaultHallId ?? '');
  const [staffList, setStaffList] = useState<readonly ReplenishStaffOption[]>([]);
  const [staffError, setStaffError] = useState(false);
  const [staffRetry, setStaffRetry] = useState(0);
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(() => (initAuthor === defaultAuthorName && p.principal.staffId ? p.principal.staffId : null));
  const [authorName, setAuthorName] = useState(initAuthor);
  const [note, setNote] = useState(savedPending?.note ?? p.initialPrefill?.note ?? '');
  const [rows, setRows] = useState<ReplenishEditorRow[]>(() => savedPending?.rows ?? []);
  const [qtyBySku, setQtyBySku] = useState<Record<string, number>>(() => savedPending?.qtyBySku ?? {});
  const [prefillLoading, setPrefillLoading] = useState(() => Boolean(p.initialPrefill?.lines.length));
  const [specSwitching, setSpecSwitching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [pendingSubmit, setPendingSubmit] = useState(() => Boolean(savedPending));
  const [notice, setNotice] = useState<{ tone: 'warning' | 'danger' | 'info'; text: string } | null>(null);
  const [hallErr, setHallErr] = useState('');
  const [staffFieldErr, setStaffFieldErr] = useState('');
  const [entryErr, setEntryErr] = useState('');
  const [autoFocusRowKey, setAutoFocusRowKey] = useState<string | undefined>(undefined);
  const [viewProduct, setViewProduct] = useState<ReplenishViewedProductTarget | null>(null);
  const [deletingRow, setDeletingRow] = useState<{ row: UiSizeMatrixRow; label: string } | null>(null);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [cacheTick, setCacheTick] = useState(0);
  const [pickerMap, setPickerMap] = useState<ReadonlyMap<string, ProductChoice>>(() => new Map());

  const entryInputRef = useRef<HTMLInputElement>(null);
  const productCacheRef = useRef<Map<string, ReplenishmentProductStockDto>>(new Map());
  const specRefreshTsRef = useRef<Map<string, number>>(new Map());
  const rowsRef = useRef(rows);
  const qtyBySkuRef = useRef(qtyBySku);
  const submitLockedRef = useRef(false);
  const specSwitchingRef = useRef(false);
  const submitKeyRef = useRef(savedPending?.key ?? `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
  rowsRef.current = rows;
  qtyBySkuRef.current = qtyBySku;
  submitLockedRef.current = submitting || pendingSubmit;

  const formLocked = submitting || pendingSubmit || specSwitching || prefillLoading;
  const visibleSkus = useMemo(() => new Set(rows.flatMap(r => r.sizes.map(s => s.skuId))), [rows]);
  const totalQty = useMemo(() => Object.entries(qtyBySku).reduce((a, [id, q]) => a + (visibleSkus.has(id) ? q : 0), 0), [qtyBySku, visibleSkus]);
  const styleCount = useMemo(() => new Set(rows.filter(r => r.sizes.some(s => (qtyBySku[s.skuId] ?? 0) > 0)).map(r => r.productId)).size, [rows, qtyBySku]);
  const overStockCount = useMemo(() => countOverStockSizes(rows, qtyBySku), [rows, qtyBySku]);
  const isDirty = rows.length > 0 || note.trim().length > 0 || pendingSubmit;

  useEffect(() => { p.onGuardStateChange?.({ dirty: isDirty, writing: submitting || pendingSubmit }); }, [isDirty, submitting, pendingSubmit, p.onGuardStateChange]);
  useEffect(() => { if (!pendingSubmit) submitKeyRef.current = `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`; }, [hallId, businessDate, authorName, note, qtyBySku, pendingSubmit]);

  useEffect(() => {
    const s = p.scope.signal;
    void p.client.listStores(s).then(r => {
      if (s.aborted) return;
      setStores(r.stores);
      setHallId(prev => (prev && (r.stores.some(st => st.hallId === prev) || pendingSubmit) ? prev : (r.stores[0]?.hallId ?? '')));
    }, err => {
      if (!s.aborted && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
    });
  }, [p.scope, p.client, p.denied]);

  useEffect(() => {
    if (!p.scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setStaffError(false);
    void readReplenishStaffOptions(p.httpOptions, p.scope, p.principal, signal).then(items => {
      if (signal.aborted) return;
      setStaffList(items);
      if (!selectedStaffId && authorName) {
        const hit = items.find(st => st.name === authorName);
        if (hit) setSelectedStaffId(hit.id);
      }
    }).catch(err => {
      if (signal.aborted) return;
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setStaffError(true);
    });
    return () => ctrl.abort();
  }, [p.httpOptions, p.scope, p.principal, p.denied, staffRetry]);

  // Hydrate missing product specs for recovered pending drafts so inline color/fit selectors always show all options.
  useEffect(() => {
    const missingCodes = [...new Set(rows.filter(r => !productCacheRef.current.has(r.productId)).map(r => r.productCode))];
    if (!missingCodes.length || prefillLoading) return;
    let cancelled = false;
    void Promise.allSettled(missingCodes.map(c => p.client.searchProductStock(c, p.scope.signal))).then(rs => {
      if (p.scope.signal.aborted || cancelled) return;
      let changed = false;
      for (const r of rs) if (r.status === 'fulfilled') for (const pr of r.value.items) { productCacheRef.current.set(pr.productId, pr); changed = true; }
      if (changed) setCacheTick(t => t + 1);
    });
    return () => { cancelled = true; };
  }, [rows, prefillLoading, p.client, p.scope]);

  useEffect(() => {
    if (!p.initialPrefill?.lines.length) { setPrefillLoading(false); return; }
    setPrefillLoading(true);
    const init: Record<string, number> = {}, baseMap = new Map<string, ReplenishEditorRow>();
    for (const l of p.initialPrefill.lines) {
      init[l.skuId] = (init[l.skuId] ?? 0) + l.quantity;
      const k = `${l.productId}|${l.colorName}|${l.fitName ?? ''}`;
      if (!baseMap.has(k)) baseMap.set(k, { productId: l.productId, productCode: l.productCode, productName: l.productName, colorName: l.colorName, fitName: l.fitName, sizes: [] });
      const row = baseMap.get(k)!;
      if (!row.sizes.some(s => s.skuId === l.skuId)) baseMap.set(k, { ...row, sizes: [...row.sizes, { skuId: l.skuId, sizeName: l.sizeName, stock: l.sourceStock ?? null }] });
    }
    setQtyBySku(init); setRows([...baseMap.values()]);
    const codes = [...new Set(p.initialPrefill.lines.map(l => l.productCode))]; let cancelled = false;
    void Promise.allSettled(codes.map(c => p.client.searchProductStock(c, p.scope.signal))).then(rs => {
      if (p.scope.signal.aborted || cancelled) return;
      const skuCatalog = new Map<string, { pr: ReplenishmentProductStockDto; col: ReplenishmentProductStockColorDto }>();
      for (const r of rs) if (r.status === 'fulfilled') for (const pr of r.value.items) { productCacheRef.current.set(pr.productId, pr); for (const col of pr.colors) for (const s of col.sizes) skuCatalog.set(s.skuId, { pr, col }); }
      if (!skuCatalog.size) { setPrefillLoading(false); return; }
      const initBySku = new Map(p.initialPrefill!.lines.map(l => [l.skuId, l]));
      setRows(cur => {
        const curSkus = new Set(cur.flatMap(r => r.sizes.map(s => s.skuId))), rebuilt = new Map<string, ReplenishEditorRow>();
        for (const l of p.initialPrefill!.lines) {
          if (!curSkus.has(l.skuId)) continue;
          const hit = skuCatalog.get(l.skuId), same = hit && hit.pr.productId === l.productId && hit.col.colorName === l.colorName && hit.col.fitName === l.fitName && hit.col.sizes.some(s => s.skuId === l.skuId && s.sizeName === l.sizeName);
          if (same) {
            const k = `${hit.pr.productId}|${hit.col.colorName}|${hit.col.fitName ?? ''}`, prev = rebuilt.get(k), nextSz = prev ? [...prev.sizes] : [];
            for (const s of hit.col.sizes) { const il = initBySku.get(s.skuId); if ((!il || (curSkus.has(s.skuId) && il.productId === hit.pr.productId && il.colorName === hit.col.colorName && il.fitName === hit.col.fitName && il.sizeName === s.sizeName)) && !nextSz.some(x => x.skuId === s.skuId)) nextSz.push({ skuId: s.skuId, sizeName: s.sizeName, stock: s.stock }); }
            rebuilt.set(k, { productId: hit.pr.productId, productCode: hit.pr.productCode, productName: hit.pr.productName, colorName: hit.col.colorName, fitName: hit.col.fitName, sizes: nextSz });
          } else {
            const k = `${l.productId}|${l.colorName}|${l.fitName ?? ''}`;
            if (!rebuilt.has(k)) rebuilt.set(k, { productId: l.productId, productCode: l.productCode, productName: l.productName, colorName: l.colorName, fitName: l.fitName, sizes: [] });
            const row = rebuilt.get(k)!;
            if (!row.sizes.some(s => s.skuId === l.skuId)) rebuilt.set(k, { ...row, sizes: [...row.sizes, { skuId: l.skuId, sizeName: l.sizeName, stock: l.sourceStock ?? null }] });
          }
        }
        const activeSkus = new Set([...rebuilt.values()].flatMap(r => r.sizes.map(s => s.skuId)));
        for (const row of cur) {
          const left = row.sizes.filter(s => !activeSkus.has(s.skuId) && !initBySku.has(s.skuId)); if (!left.length) continue;
          const k = `${row.productId}|${row.colorName}|${row.fitName ?? ''}`, ex = rebuilt.get(k);
          rebuilt.set(k, ex ? { ...ex, sizes: [...ex.sizes, ...left.filter(s => !ex.sizes.some(x => x.skuId === s.skuId))] } : { ...row, sizes: left });
        }
        return [...rebuilt.values()];
      });
      setPrefillLoading(false); setCacheTick(t => t + 1);
    });
    return () => { cancelled = true; };
  }, [p.initialPrefill, p.client, p.scope]);

  const refreshRowSpecs = useCallback((productId: string, productCode: string) => {
    if (formLocked) return;
    const now = Date.now(), last = specRefreshTsRef.current.get(productId) ?? 0;
    if (productCacheRef.current.has(productId) && now - last < 4000) return;
    specRefreshTsRef.current.set(productId, now);
    void p.client.searchProductStock(productCode, p.scope.signal).then(res => {
      if (p.scope.signal.aborted) return;
      for (const pr of res.items) productCacheRef.current.set(pr.productId, pr);
      if (!res.items.some(pr => pr.productId === productId)) productCacheRef.current.delete(productId);
      setCacheTick(t => t + 1);
    }, () => {});
  }, [formLocked, p.client, p.scope]);

  const storeChoices = useMemo(() => buildOrderedStoreChoices(stores, defaultHallId), [stores, defaultHallId]);
  const storeName = stores.find(s => s.hallId === hallId)?.hallName ?? '';
  const { sections, rowByKey, skuIdsByRowAndSize } = useMemo(() => buildEditorMatrixSections(rows, qtyBySku), [rows, qtyBySku]);
  const focusProductInput = useCallback(() => { requestAnimationFrame(() => { entryInputRef.current?.focus({ preventScroll: true }); entryInputRef.current?.select(); }); }, []);

  const isSalesOnly = isSalespersonOnly(p.principal);
  const staffScope = useMemo(() => (isSalesOnly && p.principal.hallId ? staffList.filter(st => st.hallId === p.principal.hallId) : staffList), [staffList, isSalesOnly, p.principal.hallId]);
  const matchedStaff = useMemo(() => {
    if (selectedStaffId) { const byId = staffScope.find(st => st.id === selectedStaffId); if (byId) return byId; }
    return authorName ? staffScope.find(st => st.name === authorName) ?? null : null;
  }, [staffScope, selectedStaffId, authorName]);
  const selectedStaffValue = matchedStaff ? matchedStaff.id : (authorName ? `${RETAINED_STAFF_PREFIX}${authorName}` : '');
  const staffChoices = useMemo(() => {
    const empId = p.principal.staffId, myHallId = p.principal.hallId;
    const mapped = orderedResponsibleStaff(staffScope, { currentEmployeeId: empId, currentHallId: myHallId }).map(st => {
      const hallText = st.hallName?.trim() || '总部', recommended = isSameResponsibleHall(st, { currentEmployeeId: empId, currentHallId: myHallId });
      return { value: st.id, label: st.name, meta: hallText, search: `${st.name} ${hallText}${recommended ? ' 本厅 推荐' : ''}`, ...(recommended ? { badge: '本厅推荐' } : {}) };
    });
    return !matchedStaff && authorName ? [{ value: `${RETAINED_STAFF_PREFIX}${authorName}`, label: authorName, meta: '已留存', search: authorName }, ...mapped] : mapped;
  }, [staffScope, matchedStaff, authorName, p.principal.staffId, p.principal.hallId]);

  const handleStaffChange = (val: string) => {
    setStaffFieldErr('');
    if (!val) return;
    if (val.startsWith(RETAINED_STAFF_PREFIX)) { setSelectedStaffId(null); setAuthorName(val.slice(RETAINED_STAFF_PREFIX.length)); return; }
    const hit = staffScope.find(st => st.id === val);
    if (hit) { setSelectedStaffId(hit.id); setAuthorName(hit.name); }
  };

  const pickerProducts = useMemo<ProductChoice[]>(() => {
    const byId = new Map<string, ProductChoice>(pickerMap);
    for (const row of rows) {
      if (!byId.has(row.productId)) {
        byId.set(row.productId, { id: row.productId, styleCode: row.productCode, name: row.productName, systemCode: '' });
      }
    }
    return [...byId.values()];
  }, [pickerMap, rows]);

  const searchProductsPage = useCallback(async (term: string, _page: number, abortSignal: AbortSignal): Promise<UiProductSearchPageResult> => {
    const signal = AbortSignal.any([p.scope.signal, abortSignal]);
    try {
      const res = await p.client.searchProductStock(term, signal);
      if (signal.aborted) return { ids: [], hasMore: false };
      for (const pr of res.items) productCacheRef.current.set(pr.productId, pr);
      setPickerMap(prev => {
        const next = new Map(prev);
        for (const pr of res.items) {
          next.set(pr.productId, {
            id: pr.productId,
            styleCode: pr.productCode,
            name: pr.productName,
            systemCode: '',
            ...(pr.categoryName ? { category: pr.categoryName } : {}),
          });
        }
        return next;
      });
      setCacheTick(t => t + 1);
      return { ids: res.items.map(item => item.productId), hasMore: false, total: res.items.length };
    } catch (err) {
      if (!signal.aborted && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      throw err;
    }
  }, [p.client, p.scope, p.denied]);

  const showSupplier = canViewProductSupplier(p.scope.identity);
  const showYear = canViewProductYear(p.scope.identity);

  const readProductDetail = useCallback(async (id: string, abortSignal: AbortSignal): Promise<ProductChoice> => {
    const signal = AbortSignal.any([p.scope.signal, abortSignal]);
    const req = { parameters: { productId: id }, signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: id };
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
    if (accessErr) {
      p.denied(accessErr);
      throw accessErr;
    }
    const cachedStock = productCacheRef.current.get(id);
    const code = basics?.code ?? cachedStock?.productCode ?? id;
    const { flatUrls, groups } = groupRetouchedImages(code, images?.images);
    const attrs: Record<string, string> = {};
    if (cachedStock) Object.assign(attrs, formatStockSummaryAttributes(cachedStock));
    if (showYear && basics?.yearLabel) attrs['年份'] = basics.yearLabel;
    if (basics?.thickness) attrs['厚薄'] = basics.thickness;
    if (basics?.collarPantsType) attrs['领型 / 裤型'] = basics.collarPantsType;
    return {
      id,
      styleCode: code,
      name: basics?.name ?? cachedStock?.productName ?? '',
      systemCode: basics?.systemCode ?? '',
      ...(basics?.categoryLabel ? { category: basics.categoryLabel } : cachedStock?.categoryName ? { category: cachedStock.categoryName } : {}),
      ...(basics?.retailPrice ? { retailPrice: basics.retailPrice } : {}),
      ...(basics?.seasonLabel ? { season: basics.seasonLabel } : {}),
      ...(showSupplier ? { supplier: basics?.supplierLabel ?? '' } : {}),
      ...(specs?.colors?.length ? { colors: specs.colors.map(c => c.label) } : {}),
      ...(specs?.fits?.length ? { fit: specs.fits.map(f => f.label).join(' / ') } : {}),
      ...(flatUrls.length ? { photos: flatUrls } : {}),
      ...(groups.length ? { photoGroups: groups } : {}),
      ...(Object.keys(attrs).length ? { attributes: attrs } : {}),
    };
  }, [p.productReader, p.scope, p.denied, showSupplier, showYear]);

  const addColorForProduct = (pr: ReplenishmentProductStockDto) => {
    if (formLocked) return;
    productCacheRef.current.set(pr.productId, pr);
    if (!pr.colors.length) { setNotice({ tone: 'warning', text: `「${pr.productCode}」暂无可用规格，请先维护商品规格。` }); return; }
    const existingKeys = new Set(rowsRef.current.filter(r => r.productId === pr.productId).map(r => `${r.colorName}|${r.fitName ?? ''}`));
    const unused = pr.colors.filter(c => !existingKeys.has(`${c.colorName}|${c.fitName ?? ''}`));
    if (!unused.length) { setNotice({ tone: 'info', text: `「${pr.productCode}」的全部颜色与版型已在明细中，请直接修改对应行数量。` }); return; }
    const colorFits = unused.filter(c => c.colorName === unused[0]!.colorName);
    const defaultCol = colorFits.find(c => c.fitName === '标准' || c.fitName === '均码' || c.fitName === '常规') ?? colorFits[0]!;
    const merged = mergeColorRow(rowsRef.current, qtyBySkuRef.current, pr, defaultCol, {});
    if (merged.staleSpec) { setNotice({ tone: 'warning', text: '同货号已有行的规格与最新商品资料不一致，请先删行后重新选择。' }); return; }
    setNotice(null); setEntryErr(''); setRows(merged.rows); setQtyBySku(merged.qtyBySku);
    const targetRow = merged.rows.find(r => r.productId === pr.productId && r.colorName === defaultCol.colorName && r.fitName === defaultCol.fitName);
    if (targetRow) setAutoFocusRowKey(editorRowIdentity(targetRow));
    else focusProductInput();
  };

  const resolveProductStock = async (productId: string): Promise<ReplenishmentProductStockDto | null> => {
    const cached = productCacheRef.current.get(productId);
    if (cached) return cached;
    const choice = pickerMap.get(productId);
    if (!choice?.styleCode) return null;
    try {
      const res = await p.client.searchProductStock(choice.styleCode, p.scope.signal);
      if (p.scope.signal.aborted) return null;
      for (const pr of res.items) productCacheRef.current.set(pr.productId, pr);
      setCacheTick(t => t + 1);
      return res.items.find(pr => pr.productId === productId) ?? null;
    } catch {
      return null;
    }
  };

  const commitDeleteRow = (row: UiSizeMatrixRow) => {
    const curRows = rowsRef.current;
    const rowIndex = curRows.findIndex(r => editorRowIdentity(r) === row.key);
    if (rowIndex < 0) return;
    const targetOld = curRows[rowIndex]!;
    const remaining = curRows.filter((_, i) => i !== rowIndex);
    const keepSkus = new Set(remaining.flatMap(r => r.sizes.map(s => s.skuId)));
    const sids = new Set(targetOld.sizes.map(s => s.skuId));
    setQtyBySku(o => { const n = { ...o }; for (const id of sids) if (!keepSkus.has(id)) delete n[id]; return n; });
    setRows(remaining);
    if (viewProduct?.rowKey === row.key) setViewProduct(null);
  };

  const handleDeleteRow = (row: UiSizeMatrixRow) => {
    if (formLocked) return;
    const curRow = rowsRef.current.find(r => editorRowIdentity(r) === row.key);
    if (!curRow) return;
    const hasQty = curRow.sizes.some(s => (qtyBySkuRef.current[s.skuId] ?? 0) > 0);
    if (hasQty) {
      setDeletingRow({
        row,
        label: [curRow.productCode, curRow.productName, curRow.colorName, curRow.fitName].filter(Boolean).join(' / '),
      });
      return;
    }
    commitDeleteRow(row);
  };

  const handleReplaceRowProduct = async (row: UiSizeMatrixRow, nextId: string | undefined) => {
    if (formLocked) return;
    if (!nextId) { handleDeleteRow(row); return; }
    if (nextId === row.productId) return;
    const pr = await resolveProductStock(nextId);
    if (p.scope.signal.aborted || submitLockedRef.current) return;
    if (!pr || !pr.colors.length) { setNotice({ tone: 'warning', text: '该商品暂无可用规格，请重新选择。' }); return; }
    const curRows = rowsRef.current;
    const rowIndex = curRows.findIndex(r => editorRowIdentity(r) === row.key);
    if (rowIndex < 0) return;
    const targetOld = curRows[rowIndex]!;
    const remaining = curRows.filter((_, i) => i !== rowIndex);
    const keepSkus = new Set(remaining.flatMap(r => r.sizes.map(s => s.skuId)));
    const oldSkus = new Set(targetOld.sizes.map(s => s.skuId));
    const cleanedQty: Record<string, number> = { ...qtyBySkuRef.current };
    for (const id of oldSkus) if (!keepSkus.has(id)) delete cleanedQty[id];
    const existingKeys = new Set(remaining.filter(r => r.productId === pr.productId).map(r => `${r.colorName}|${r.fitName ?? ''}`));
    const unused = pr.colors.filter(c => !existingKeys.has(`${c.colorName}|${c.fitName ?? ''}`));
    const pool = unused.length ? unused : pr.colors;
    const colorFits = pool.filter(c => c.colorName === pool[0]!.colorName);
    const defaultCol = colorFits.find(c => c.fitName === '标准' || c.fitName === '均码' || c.fitName === '常规') ?? colorFits[0]!;
    const merged = mergeColorRow(remaining, cleanedQty, pr, defaultCol, {});
    if (merged.staleSpec) { setNotice({ tone: 'warning', text: '同货号已有行的规格与最新商品资料不一致，请先删行后重新选择。' }); return; }
    setNotice(null); setEntryErr(''); setRows(merged.rows); setQtyBySku(merged.qtyBySku);
    const targetRow = merged.rows.find(r => r.productId === pr.productId && r.colorName === defaultCol.colorName && r.fitName === defaultCol.fitName);
    if (targetRow) {
      const nextKey = editorRowIdentity(targetRow);
      setAutoFocusRowKey(nextKey);
      if (viewProduct?.rowKey === row.key) setViewProduct({ rowKey: nextKey, productId: pr.productId, code: pr.productCode, name: pr.productName });
    }
  };

  const applyRowSpecChange = (rowKey: string, kind: 'color' | 'fit', nextVal: string | null) => {
    const r0 = rowsRef.current.find(row => editorRowIdentity(row) === rowKey);
    if (!r0 || submitLockedRef.current || specSwitchingRef.current) return;
    specSwitchingRef.current = true; setSpecSwitching(true);
    void p.client.searchProductStock(r0.productCode, p.scope.signal).then(res => {
      if (p.scope.signal.aborted || submitLockedRef.current) return;
      for (const item of res.items) productCacheRef.current.set(item.productId, item);
      const pr = res.items.find(item => item.productId === r0.productId);
      if (!pr) { productCacheRef.current.delete(r0.productId); setCacheTick(t => t + 1); setNotice({ tone: 'warning', text: '该商品已停用或规格已变更，请先删行后重新选择。' }); return; }
      setCacheTick(t => t + 1);
      const curRows = rowsRef.current, curQty = qtyBySkuRef.current, rowIndex = curRows.findIndex(row => editorRowIdentity(row) === rowKey), r = rowIndex >= 0 ? curRows[rowIndex] : undefined;
      if (!r) return;
      let targetCol: ReplenishmentProductStockColorDto | undefined;
      if (kind === 'color') {
        targetCol = pr.colors.find(c => c.colorName === nextVal && c.fitName === r.fitName);
        if (!targetCol) {
          const sameColor = pr.colors.filter(c => c.colorName === nextVal), rowHasQty = r.sizes.some(s => (curQty[s.skuId] ?? 0) > 0);
          if (sameColor.length === 1 || !rowHasQty) targetCol = sameColor.find(c => c.fitName === '标准' || c.fitName === '均码' || c.fitName === '常规') ?? sameColor[0];
          else if (sameColor.length > 1) { setNotice({ tone: 'warning', text: `颜色「${String(nextVal)}」不含原版型且有多个版型，请先清空数量或删行重选。` }); return; }
        }
      } else targetCol = pr.colors.find(c => c.colorName === r.colorName && c.fitName === nextVal);
      if (!targetCol || (targetCol.colorName === r.colorName && targetCol.fitName === r.fitName)) return;
      const liveInfo = new Map<string, { sizeName: string; colorName: string; fitName: string | null }>();
      for (const c of pr.colors) for (const ls of c.sizes) liveInfo.set(ls.skuId, { sizeName: ls.sizeName, colorName: c.colorName, fitName: c.fitName });
      const qtyBySz = new Map<string, number>(), srcCnt = new Map<string, number>(), tgtCnt = new Map<string, number>();
      for (const s of r.sizes) {
        const live = liveInfo.get(s.skuId), q = curQty[s.skuId] ?? 0;
        if (q > 0 && (!live || live.sizeName !== s.sizeName || live.colorName !== r.colorName || live.fitName !== r.fitName)) { setNotice({ tone: 'warning', text: '该行包含已停用或规格已变更的商品，请先删行后重新选择。' }); return; }
        srcCnt.set(s.sizeName, (srcCnt.get(s.sizeName) ?? 0) + 1); if (q > 0) qtyBySz.set(s.sizeName, (qtyBySz.get(s.sizeName) ?? 0) + q);
      }
      for (const ns of targetCol.sizes) tgtCnt.set(ns.sizeName, (tgtCnt.get(ns.sizeName) ?? 0) + 1);
      const tgtSzSet = new Set(targetCol.sizes.map(ns => ns.sizeName)), missing = [...qtyBySz.keys()].filter(sz => !tgtSzSet.has(sz));
      if (missing.length) { setNotice({ tone: 'warning', text: `目标规格缺少尺码 ${missing.join('、')}，无法直接切换，请先调整数量或删行重选。` }); return; }
      const amb = [...qtyBySz.keys()].filter(sz => (srcCnt.get(sz) ?? 0) > 1 || (tgtCnt.get(sz) ?? 0) > 1);
      if (amb.length) { setNotice({ tone: 'warning', text: `尺码 ${amb.join('、')} 对应多个规格，无法自动映射，请先删行后重新选择。` }); return; }
      const oldSkus = new Set(r.sizes.map(s => s.skuId)), remaining = curRows.filter((_, i) => i !== rowIndex), keepSkus = new Set(remaining.flatMap(row => row.sizes.map(s => s.skuId)));
      if (r.sizes.some(s => (curQty[s.skuId] ?? 0) > 0 && keepSkus.has(s.skuId))) { setNotice({ tone: 'warning', text: '该行包含与其他行重复的商品规格，无法直接切换，请先删行后重新选择。' }); return; }
      const tgtSkus = new Set(targetCol.sizes.map(ns => ns.skuId));
      for (const er of remaining) if ((er.productId === pr.productId && er.colorName === targetCol.colorName && er.fitName === targetCol.fitName) || er.sizes.some(s => tgtSkus.has(s.skuId))) for (const es of er.sizes) { const l = liveInfo.get(es.skuId); if ((curQty[es.skuId] ?? 0) > 0 && (!l || l.sizeName !== es.sizeName || l.colorName !== er.colorName || l.fitName !== er.fitName)) { setNotice({ tone: 'warning', text: '目标规格行包含已停用或规格已变更的商品，请先删行后重新选择。' }); return; } }
      const cleanedQty: Record<string, number> = { ...curQty }; for (const sid of oldSkus) if (!keepSkus.has(sid)) delete cleanedQty[sid];
      const mappedAdd: Record<string, number> = {}; for (const ns of targetCol.sizes) { const q = qtyBySz.get(ns.sizeName) ?? 0; if (q > 0 && mappedAdd[ns.skuId] === undefined) { mappedAdd[ns.skuId] = q; qtyBySz.delete(ns.sizeName); } }
      const merged = mergeColorRow(remaining, cleanedQty, pr, targetCol, mappedAdd);
      if (merged.overflow) { setNotice({ tone: 'warning', text: '合并后单规格补货总数超过 9999 件，请先调整数量再切换规格。' }); return; }
      if (merged.staleSpec) { setNotice({ tone: 'warning', text: '目标规格行包含规格已变更的商品，请先删行后重新选择。' }); return; }
      setNotice(null); setRows(merged.rows); setQtyBySku(merged.qtyBySku);
    }, () => { if (!p.scope.signal.aborted) setNotice({ tone: 'warning', text: '刷新商品最新规格失败，请稍后重试。' }); }).finally(() => { specSwitchingRef.current = false; if (!p.scope.signal.aborted) setSpecSwitching(false); });
  };

  const handleQuantityChange = (rowKey: string, sizeId: string, value: string) => {
    if (formLocked) return;
    const skuIds = skuIdsByRowAndSize.get(rowKey)?.get(sizeId); if (!skuIds?.length) return;
    const trimmed = value.trim();
    if (trimmed === '' || trimmed === '0') {
      setQtyBySku(old => { const n = { ...old }; for (const id of skuIds) n[id] = 0; return n; });
      return;
    }
    const stripped = trimmed.replace(/^0+/, '');
    if (/^\d{1,4}$/.test(stripped)) {
      setEntryErr('');
      setQtyBySku(old => { const n = { ...old }; n[skuIds[0]!] = Number(stripped); for (let i = 1; i < skuIds.length; i++) n[skuIds[i]!] = 0; return n; });
    }
  };

  const submit = async () => {
    if (submitting || specSwitchingRef.current || prefillLoading) return;
    const specBySku = new Map<string, { expectedProductId: string; expectedColorName: string; expectedFitName: string | null; expectedSizeName: string }>();
    for (const r of rows) for (const s of r.sizes) if (!specBySku.has(s.skuId)) specBySku.set(s.skuId, { expectedProductId: r.productId, expectedColorName: r.colorName, expectedFitName: r.fitName, expectedSizeName: s.sizeName });
    const items = Object.entries(qtyBySku).filter(([id, q]) => specBySku.has(id) && q > 0).map(([skuId, quantity]) => ({ skuId, quantity, ...specBySku.get(skuId)! }));
    let hasErr = false;
    if (!hallId) { setHallErr('请选择申请营业厅'); hasErr = true; } else setHallErr('');
    if (!authorName.trim()) { setStaffFieldErr('请选择营业员'); hasErr = true; } else setStaffFieldErr('');
    if (hasErr) return;
    if (!items.length && !note.trim()) { setEntryErr('请至少填写一件补货商品或备注'); return; }
    setEntryErr(''); setNotice(null); setSubmitting(true); setPendingSubmit(true);
    const reqKey = submitKeyRef.current;
    saveErpPendingCreate(accountId, { key: reqKey, hallId, businessDate, authorName: authorName.trim(), note, rows, qtyBySku });
    let stillPending = true;
    try {
      const r = await p.client.createOrder({ hallId, businessDate, authorName: authorName.trim(), note, clientRequestKey: reqKey, items });
      stillPending = false; removeErpPendingCreate(accountId, reqKey); setPendingSubmit(false);
      submitKeyRef.current = `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      p.onGuardStateChange?.({ dirty: false, writing: false }); p.onCreated(r.order);
    } catch (e) {
      if (e instanceof HttpQueryError && e.kind === 'unauthenticated') { stillPending = false; setPendingSubmit(false); p.denied(e); return; }
      if ((e instanceof ReplenishmentHttpError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429) || (e instanceof HttpQueryError && e.kind === 'forbidden')) { stillPending = false; removeErpPendingCreate(accountId, reqKey); setPendingSubmit(false); }
      setNotice({ tone: 'danger', text: e instanceof Error ? e.message : '提交补货单失败，请稍后重试。' });
    } finally { setSubmitting(false); if (!stillPending) p.onGuardStateChange?.({ dirty: false, writing: false }); }
  };

  const requestClose = () => {
    if (viewProduct) { setViewProduct(null); return; }
    if (submitting) return;
    if (pendingSubmit) { setNotice({ tone: 'warning', text: '上次提交尚未收到服务器确认，请先点击右上角「重试确认提交」核实结果，避免重复下单。' }); return; }
    if (isDirty) { setCloseConfirmOpen(true); return; }
    p.onClose();
  };

  const lastSec = sections.at(-1), entrySizes = lastSec ? lastSec.sizes : DEFAULT_EMPTY_SIZES.map(name => ({ id: name, name })), entryGroupId = lastSec ? lastSec.sizeGroupId : 'tops';
  void cacheTick;

  const entryProductNode = (
    <UiProductPicker
      mode="single"
      variant="inline"
      placeholder="搜索款号 / 名称添加商品"
      inputRef={entryInputRef}
      disabled={formLocked}
      products={pickerProducts}
      searchPage={searchProductsPage}
      readDetail={readProductDetail}
      historyKey={`nj.erp.replenish.entryProducts:${accountId}`}
      value={[]}
      onChange={ids => {
        const pickedId = ids[0];
        if (!pickedId) return;
        void resolveProductStock(pickedId).then(pr => { if (pr) addColorForProduct(pr); });
      }}
    />
  );

  return (
    <>
      <UiDrawer
        visible
        closeLabel="关闭新增补货单"
        sidePanelWidth={380}
        bodyClassName="td-drawer-body"
        maskClosable={!submitting && !pendingSubmit && !isDirty}
        onClose={requestClose}
        sidePanel={viewProduct ? <ReplenishProductSidePanelV2 target={viewProduct} productReader={p.productReader} scope={p.scope} denied={p.denied} onClose={() => setViewProduct(null)} /> : undefined}
        title={
          <div className="td-head-left">
            <span className="td-doc-no">新增补货单</span>
            <UiStatusTag tone="warning" label="待处理" />
            {p.initialPrefill ? <span className="td-save-state">· 已带回原单 {p.initialPrefill.number}</span> : isDirty ? <span className="td-save-state is-dirty">· 有未提交修改</span> : null}
          </div>
        }
        extra={
          <div className="td-head-actions">
            <UiButton type="primary" loading={submitting} disabled={specSwitching || prefillLoading} onClick={() => void submit()}>
              {prefillLoading ? '加载原单中…' : specSwitching ? '切换规格中…' : submitting ? '提交中…' : pendingSubmit ? '重试确认提交' : '提交补货单'}
            </UiButton>
          </div>
        }
        footer={
          <div className="td-footer">
            <div className="td-footer-left">
              <strong className="td-footer-total">共 {styleCount} 款 · 合计 {totalQty} 件</strong>
            </div>
            {overStockCount > 0 ? (
              <div className="td-footer-right">
                <span className="rp-footer-hint rp-footer-hint--warning">有 {overStockCount} 个尺码超总仓余量</span>
              </div>
            ) : null}
          </div>
        }
      >
        <div className="td-doc-meta is-editable">
          <div className="td-meta-grid-12">
            <div className="td-meta-field td-col-2">
              <span className="td-meta-label">单据日期 <em className="td-req">*</em></span>
              <div className="nj-field-err-wrap">
                <UiDatePicker ariaLabel="单据日期" value={businessDate} allowClear={false} disabled={formLocked} onChange={setBusinessDate} />
              </div>
            </div>
            <div className="td-meta-field td-col-2">
              <span className="td-meta-label">营业员 <em className="td-req">*</em></span>
              <div className={`nj-field-err-wrap${staffFieldErr ? ' is-field-error' : ''}`}>
                <UiSelect ariaLabel="营业员" placeholder="选择营业员" disabled={formLocked} allowClear={false} showSearch choices={staffChoices} value={selectedStaffValue} onChange={handleStaffChange} />
                {staffFieldErr ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{staffFieldErr}</span> : null}
              </div>
            </div>
            <div className="td-meta-field td-col-4">
              <span className="td-meta-label">申请营业厅{!isSales ? <> <em className="td-req">*</em></> : null}</span>
              {isSales ? (
                <div className="td-ro-val rp-ro-val--field">{storeName || '—'}</div>
              ) : (
                <div className={`nj-field-err-wrap${hallErr ? ' is-field-error' : ''}`}>
                  <UiSelect ariaLabel="申请营业厅" placeholder="请选择申请营业厅" disabled={formLocked} showSearch choices={storeChoices} value={hallId} onChange={v => { setHallId(v); setHallErr(''); }} />
                  {hallErr ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{hallErr}</span> : null}
                </div>
              )}
            </div>
            <div className="td-meta-field td-col-12">
              <span className="td-meta-label">备注</span>
              <UiFilterInput aria-label="备注" value={note} disabled={formLocked} allowClear placeholder="输入备注或辅料需求（可选）" onChange={v => { setNote(v); if (v.trim()) setEntryErr(''); }} />
            </div>
          </div>
        </div>

        <div className="td-alerts">
          {staffError ? (
            <UiAlertBar tone="warning" label="营业员" actions={<UiButton onClick={() => setStaffRetry(n => n + 1)}>重试</UiButton>}>
              营业员候选读取失败，可点击重试重新加载。
            </UiAlertBar>
          ) : null}
          {pendingSubmit && !submitting ? <UiAlertBar tone="warning" label="待确认提交结果">上次提交未收到服务器回复，已锁住当前内容防止重复下单；请直接点击右上角「重试确认提交」核实结果。</UiAlertBar> : null}
          {notice ? <UiAlertBar tone={notice.tone} label={notice.tone === 'danger' ? '请检查' : '提示'} onClose={() => setNotice(null)}>{notice.text}</UiAlertBar> : null}
        </div>

        <div className="td-stage">
          <div className="td-matrix-pane">
            <div className="td-section-bar">
              <div className="td-section-title">
                <strong>补货明细</strong>
                {sections.length > 0 ? <span className="td-section-sub">{sections.length} 个尺码组</span> : null}
              </div>
            </div>
            <UiSizeMatrix
              editable
              disabled={formLocked}
              sections={sections}
              {...(autoFocusRowKey ? { autoFocusRowKey } : {})}
              {...(viewProduct ? { activeRowKey: viewProduct.rowKey } : {})}
              {...(entryErr ? { entryError: entryErr } : {})}
              entryRow={{ sizeGroupId: entryGroupId, sizes: entrySizes, productNode: entryProductNode }}
              onQuantityChange={handleQuantityChange}
              onEnterAfterLastQty={focusProductInput}
              onDeleteRow={handleDeleteRow}
              onViewProduct={row => setViewProduct(prev => (prev?.rowKey === row.key ? null : { rowKey: row.key, productId: row.productId, code: row.productCode, name: row.productName }))}
              renderProductCell={row => (
                <UiProductPicker
                  mode="single"
                  variant="inline"
                  placeholder="搜索款号 / 名称"
                  disabled={formLocked}
                  products={pickerProducts}
                  searchPage={searchProductsPage}
                  readDetail={readProductDetail}
                  historyKey={`nj.erp.replenish.entryProducts:${accountId}`}
                  value={[row.productId]}
                  onChange={ids => { void handleReplaceRowProduct(row, ids[0]); }}
                />
              )}
              renderColorCell={row => {
                const cached = productCacheRef.current.get(row.productId);
                const rawColors = cached ? [...new Set(cached.colors.map(c => c.colorName))] : [];
                if (row.color && !rawColors.includes(row.color)) rawColors.push(row.color);
                const choices = rawColors.map(c => ({ value: c, label: c }));
                return (
                  <span className="rp-inline-spec-wrap" onPointerDown={() => refreshRowSpecs(row.productId, row.productCode)} onFocus={() => refreshRowSpecs(row.productId, row.productCode)}>
                    <UiSelect
                      variant="inline"
                      ariaLabel="颜色"
                      placeholder="颜色"
                      disabled={formLocked}
                      choices={choices}
                      value={row.color}
                      onChange={v => applyRowSpecChange(row.key, 'color', v)}
                    />
                  </span>
                );
              }}
              renderFitCell={row => {
                const entry = rowByKey.get(row.key)?.row;
                const cached = productCacheRef.current.get(row.productId);
                const colorMatched = cached ? cached.colors.filter(c => c.colorName === row.color) : [];
                const fitSource = colorMatched.length ? colorMatched : (cached?.colors ?? []);
                const rawFits = [...new Set(fitSource.map(c => c.fitName))];
                const curFit = entry?.fitName ?? null;
                if (!rawFits.includes(curFit)) rawFits.push(curFit);
                const choices = rawFits.map(f => ({ value: f ?? '__DEFAULT__', label: f || '默认' }));
                return (
                  <span className="rp-inline-spec-wrap" onPointerDown={() => refreshRowSpecs(row.productId, row.productCode)} onFocus={() => refreshRowSpecs(row.productId, row.productCode)}>
                    <UiSelect
                      variant="inline"
                      ariaLabel="版型"
                      placeholder="版型"
                      disabled={formLocked}
                      choices={choices}
                      value={curFit ?? '__DEFAULT__'}
                      onChange={v => applyRowSpecChange(row.key, 'fit', v === '__DEFAULT__' ? null : v)}
                    />
                  </span>
                );
              }}
            />
          </div>
        </div>
      </UiDrawer>

      <UiModal
        visible={deletingRow !== null}
        title="删掉这组明细吗？"
        width={420}
        onCancel={() => setDeletingRow(null)}
        footer={
          <>
            <UiButton onClick={() => setDeletingRow(null)}>取消</UiButton>
            <UiButton
              type="primary"
              status="danger"
              disabled={formLocked}
              onClick={() => {
                if (deletingRow) commitDeleteRow(deletingRow.row);
                setDeletingRow(null);
              }}
            >
              确认删除
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>{deletingRow?.label}：只从这张单里删，不会删除商品资料。</p>
      </UiModal>

      <UiModal
        visible={closeConfirmOpen}
        title="这张补货单还没提交"
        width={420}
        onCancel={() => setCloseConfirmOpen(false)}
        footer={
          <>
            <UiButton onClick={() => setCloseConfirmOpen(false)}>继续编辑</UiButton>
            <UiButton
              type="primary"
              status="danger"
              onClick={() => {
                setCloseConfirmOpen(false);
                p.onGuardStateChange?.({ dirty: false, writing: false });
                p.onClose();
              }}
            >
              放弃修改
            </UiButton>
          </>
        }
      >
        <p style={{ margin: 0 }}>刚才填的内容还没提交，直接离开会丢失，要继续吗？</p>
      </UiModal>
    </>
  );
}
