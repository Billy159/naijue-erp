import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Input, Trigger } from '@arco-design/web-react';
import type { ReplenishmentOrderDetailDto, ReplenishmentProductStockColorDto, ReplenishmentProductStockDto, ReplenishmentStoreOption } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { ReplenishmentHttpError, type ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiDrawer, UiModal, UiSelect, UiSizeMatrix, UiStatusTag, type UiSizeMatrixRow } from '../../ui/index.ts';
import { popupAlign } from '../../ui/tokens.ts';
import { buildEditorMatrixSections, buildOrderedStoreChoices, countOverStockSizes, DEFAULT_EMPTY_SIZES, editorRowIdentity, loadErpPendingCreate, mergeColorRow, removeErpPendingCreate, saveErpPendingCreate, type ReplenishEditorRow, type ReplenishRoleCapabilities } from './model.ts';
import { ReplenishProductSidePanelV2, type ReplenishViewedProductTarget } from './ReplenishProductSidePanelV2.tsx';

interface CandidateMediaInfo {
  readonly thumbnailUrl: string | null;
  readonly retailPrice: string | null;
  readonly categoryLabel: string | null;
}

function HighlightMatch({ text, query }: { readonly text: string; readonly query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return <>{text}</>;
  return <>{text.slice(0, idx)}<mark className="rp-search-mark">{text.slice(idx, idx + q.length)}</mark>{text.slice(idx + q.length)}</>;
}

export function ReplenishCreateDrawerV2(p: {
  accountId: string; caps: ReplenishRoleCapabilities; defaultHallId: string | null; defaultAuthorName: string; initialPrefill: ReplenishmentOrderDetailDto | null;
  scope: ReadScope; client: ReplenishmentHttpClient; productReader: ProductReadOnlyReader;
  onGuardStateChange?: (state: { readonly dirty: boolean; readonly writing: boolean }) => void; onClose: () => void; onCreated: (order: ReplenishmentOrderDetailDto) => void; denied: (error: HttpQueryError) => void;
}) {
  const isSales = p.caps.isSalesperson, savedPending = useRef(p.initialPrefill ? null : loadErpPendingCreate(p.accountId)).current;
  const [stores, setStores] = useState<readonly ReplenishmentStoreOption[]>([]), [hallId, setHallId] = useState(savedPending?.hallId ?? p.initialPrefill?.hallId ?? p.defaultHallId ?? '');
  const [authorName, setAuthorName] = useState(savedPending?.authorName ?? p.initialPrefill?.authorName ?? p.defaultAuthorName), [note, setNote] = useState(savedPending?.note ?? p.initialPrefill?.note ?? '');
  const [rows, setRows] = useState<ReplenishEditorRow[]>(() => savedPending?.rows ?? []), [qtyBySku, setQtyBySku] = useState<Record<string, number>>(() => savedPending?.qtyBySku ?? {});
  const [prefillLoading, setPrefillLoading] = useState(() => Boolean(p.initialPrefill?.lines.length)), [specSwitching, setSpecSwitching] = useState(false), [submitting, setSubmitting] = useState(false), [pendingSubmit, setPendingSubmit] = useState(() => Boolean(savedPending));
  const [notice, setNotice] = useState<{ tone: 'warning' | 'danger' | 'info'; text: string } | null>(null), [hallErr, setHallErr] = useState(''), [entryErr, setEntryErr] = useState(''), [autoFocusRowKey, setAutoFocusRowKey] = useState<string | undefined>(undefined);
  const [viewProduct, setViewProduct] = useState<ReplenishViewedProductTarget | null>(null), [closeConfirmOpen, setCloseConfirmOpen] = useState(false), [cacheTick, setCacheTick] = useState(0);
  const [search, setSearch] = useState(''), [loadedQuery, setLoadedQuery] = useState(''), [suggestions, setSuggestions] = useState<readonly ReplenishmentProductStockDto[]>([]), [searchOpen, setSearchOpen] = useState(false), [searchLoading, setSearchLoading] = useState(false), [activeIdx, setActiveIdx] = useState(0);
  const [previewMedia, setPreviewMedia] = useState<Record<string, CandidateMediaInfo>>({});

  const searchInputRef = useRef<HTMLInputElement | null>(null), searchTimerRef = useRef<number | undefined>(undefined), searchSeqRef = useRef(0), productCacheRef = useRef<Map<string, ReplenishmentProductStockDto>>(new Map()), mediaLoadingRef = useRef<Set<string>>(new Set()), specRefreshTsRef = useRef<Map<string, number>>(new Map());
  const rowsRef = useRef(rows), qtyBySkuRef = useRef(qtyBySku), submitLockedRef = useRef(false), specSwitchingRef = useRef(false);
  const submitKeyRef = useRef(savedPending?.key ?? `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
  rowsRef.current = rows; qtyBySkuRef.current = qtyBySku; submitLockedRef.current = submitting || pendingSubmit;

  const formLocked = submitting || pendingSubmit || specSwitching || prefillLoading;
  const visibleSkus = useMemo(() => new Set(rows.flatMap(r => r.sizes.map(s => s.skuId))), [rows]);
  const totalQty = useMemo(() => Object.entries(qtyBySku).reduce((a, [id, q]) => a + (visibleSkus.has(id) ? q : 0), 0), [qtyBySku, visibleSkus]);
  const styleCount = useMemo(() => new Set(rows.filter(r => r.sizes.some(s => (qtyBySku[s.skuId] ?? 0) > 0)).map(r => r.productId)).size, [rows, qtyBySku]);
  const overStockCount = useMemo(() => countOverStockSizes(rows, qtyBySku), [rows, qtyBySku]);
  const isDirty = rows.length > 0 || note.trim().length > 0 || pendingSubmit;

  useEffect(() => () => window.clearTimeout(searchTimerRef.current), []);
  useEffect(() => { p.onGuardStateChange?.({ dirty: isDirty, writing: submitting || pendingSubmit }); }, [isDirty, submitting, pendingSubmit, p.onGuardStateChange]);
  useEffect(() => { if (!pendingSubmit) submitKeyRef.current = `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`; }, [hallId, authorName, note, qtyBySku, pendingSubmit]);
  useEffect(() => {
    const s = p.scope.signal;
    void p.client.listStores(s).then(r => { if (s.aborted) return; setStores(r.stores); setHallId(prev => (prev && (r.stores.some(st => st.hallId === prev) || pendingSubmit) ? prev : (r.stores[0]?.hallId ?? ''))); }, () => {});
  }, [p.scope, p.client]);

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

  const activePreview = suggestions[activeIdx] ?? suggestions[0] ?? null;
  // Fetch product thumbnail, retail price, and category for hovered/selected search candidate (matches legacy ProductCandidatePreview).
  useEffect(() => {
    const pid = searchOpen ? activePreview?.productId : undefined;
    if (!pid || !p.scope.active || previewMedia[pid] || mediaLoadingRef.current.has(pid)) return;
    mediaLoadingRef.current.add(pid);
    const ctrl = new AbortController(), signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    const req = { parameters: { productId: pid }, signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: pid };
    void Promise.allSettled([p.productReader.readProductBasics(req), p.productReader.readProductImages(req)]).then(([bRes, iRes]) => {
      mediaLoadingRef.current.delete(pid);
      if (signal.aborted) return;
      for (const r of [bRes, iRes]) {
        if (r.status === 'rejected' && r.reason instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(r.reason.kind)) {
          p.denied(r.reason);
          return;
        }
      }
      if (bRes.status === 'rejected' && iRes.status === 'rejected') return;
      const basics = bRes.status === 'fulfilled' ? bRes.value : null;
      const imgs = iRes.status === 'fulfilled' ? (iRes.value?.images ?? []) : [];
      const pickImg = imgs.find(i => i.role === 'MAIN') ?? imgs.find(i => i.role === 'WHITE_BACKGROUND') ?? imgs[0];
      const rawPrice = basics?.retailPrice?.trim() || null;
      const retailPrice = rawPrice ? (rawPrice.startsWith('¥') ? rawPrice : `¥${rawPrice}`) : null;
      setPreviewMedia(prev => ({ ...prev, [pid]: { thumbnailUrl: pickImg?.thumbnailUrl ?? null, retailPrice, categoryLabel: basics?.categoryLabel ?? null } }));
    });
    return () => { ctrl.abort(); mediaLoadingRef.current.delete(pid); };
  }, [searchOpen, activePreview?.productId, previewMedia, p.productReader, p.scope]);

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

  const storeChoices = useMemo(() => buildOrderedStoreChoices(stores, p.defaultHallId), [stores, p.defaultHallId]);
  const storeName = stores.find(s => s.hallId === hallId)?.hallName ?? '';
  const { sections, rowByKey, skuIdsByRowAndSize } = useMemo(() => buildEditorMatrixSections(rows, qtyBySku), [rows, qtyBySku]);
  const focusProductInput = useCallback(() => { requestAnimationFrame(() => { searchInputRef.current?.focus({ preventScroll: true }); searchInputRef.current?.select(); }); }, []);

  const runSearch = (q: string) => {
    window.clearTimeout(searchTimerRef.current); const trimmed = q.trim();
    if (!trimmed) { ++searchSeqRef.current; setSuggestions([]); setLoadedQuery(''); setSearchLoading(false); setActiveIdx(0); return; }
    const seq = ++searchSeqRef.current; setSuggestions([]); setLoadedQuery(''); setSearchLoading(true); setActiveIdx(0);
    searchTimerRef.current = window.setTimeout(() => {
      void p.client.searchProductStock(trimmed, p.scope.signal).then(r => {
        if (p.scope.signal.aborted || seq !== searchSeqRef.current) return;
        for (const pr of r.items) productCacheRef.current.set(pr.productId, pr);
        setSuggestions(r.items); setLoadedQuery(trimmed); setActiveIdx(0); setSearchLoading(false); setCacheTick(t => t + 1);
      }, err => { if (!p.scope.signal.aborted && seq === searchSeqRef.current) { setSuggestions([]); setLoadedQuery(''); setSearchLoading(false); if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err); } });
    }, 150);
  };

  const addColorForProduct = (pr: ReplenishmentProductStockDto) => {
    if (formLocked) return;
    productCacheRef.current.set(pr.productId, pr);
    if (!pr.colors.length) { setNotice({ tone: 'warning', text: `「${pr.productCode}」暂无可用规格，请先维护商品规格。` }); return; }
    const existingKeys = new Set(rowsRef.current.filter(r => r.productId === pr.productId).map(r => `${r.colorName}|${r.fitName ?? ''}`)), unused = pr.colors.filter(c => !existingKeys.has(`${c.colorName}|${c.fitName ?? ''}`));
    if (!unused.length) { setSearch(''); setSearchOpen(false); setNotice({ tone: 'info', text: `「${pr.productCode}」的全部颜色与版型已在明细中，请直接修改对应行数量。` }); return; }
    const colorFits = unused.filter(c => c.colorName === unused[0]!.colorName), defaultCol = colorFits.find(c => c.fitName === '标准' || c.fitName === '均码' || c.fitName === '常规') ?? colorFits[0]!;
    const merged = mergeColorRow(rowsRef.current, qtyBySkuRef.current, pr, defaultCol, {});
    if (merged.staleSpec) { setNotice({ tone: 'warning', text: '同货号已有行的规格与最新商品资料不一致，请先删行后重新选择。' }); return; }
    setNotice(null); setEntryErr(''); setRows(merged.rows); setQtyBySku(merged.qtyBySku); setSearch(''); setSearchOpen(false);
    const targetRow = merged.rows.find(r => r.productId === pr.productId && r.colorName === defaultCol.colorName && r.fitName === defaultCol.fitName);
    if (targetRow) setAutoFocusRowKey(editorRowIdentity(targetRow)); else focusProductInput();
  };

  const handleAddSiblingColor = async (row: UiSizeMatrixRow) => {
    if (formLocked) return;
    const cached = productCacheRef.current.get(row.productId); if (cached) { addColorForProduct(cached); return; }
    try {
      const res = await p.client.searchProductStock(row.productCode, p.scope.signal); if (p.scope.signal.aborted) return;
      for (const it of res.items) productCacheRef.current.set(it.productId, it); setCacheTick(t => t + 1);
      const pr = res.items.find(it => it.productId === row.productId);
      if (pr) addColorForProduct(pr); else setNotice({ tone: 'warning', text: '该商品已停用或无更多可用颜色。' });
    } catch { setNotice({ tone: 'warning', text: '读取商品颜色失败，请稍后重试。' }); }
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

  const handleDeleteRow = (row: UiSizeMatrixRow) => {
    if (formLocked) return;
    const entry = rowByKey.get(row.key); if (!entry) return;
    const remaining = rows.filter((_, i) => i !== entry.index), keepSkus = new Set(remaining.flatMap(r => r.sizes.map(s => s.skuId))), sids = new Set(entry.row.sizes.map(s => s.skuId));
    setQtyBySku(o => { const n = { ...o }; for (const id of sids) if (!keepSkus.has(id)) delete n[id]; return n; });
    setRows(remaining); if (viewProduct?.rowKey === row.key) setViewProduct(null);
  };

  const submit = async () => {
    if (submitting || specSwitchingRef.current || prefillLoading) return;
    const specBySku = new Map<string, { expectedProductId: string; expectedColorName: string; expectedFitName: string | null; expectedSizeName: string }>();
    for (const r of rows) for (const s of r.sizes) if (!specBySku.has(s.skuId)) specBySku.set(s.skuId, { expectedProductId: r.productId, expectedColorName: r.colorName, expectedFitName: r.fitName, expectedSizeName: s.sizeName });
    const items = Object.entries(qtyBySku).filter(([id, q]) => specBySku.has(id) && q > 0).map(([skuId, quantity]) => ({ skuId, quantity, ...specBySku.get(skuId)! }));
    if (!hallId) { setHallErr('请选择申请营业厅'); return; }
    setHallErr('');
    if (!items.length && !note.trim()) { setEntryErr('请至少填写一件补货商品，或在备注栏写明辅料/补货需求'); return; }
    setEntryErr(''); setNotice(null); setSubmitting(true); setPendingSubmit(true);
    const reqKey = submitKeyRef.current; saveErpPendingCreate(p.accountId, { key: reqKey, hallId, authorName, note, rows, qtyBySku });
    let stillPending = true;
    try {
      const r = await p.client.createOrder({ hallId, authorName, note, clientRequestKey: reqKey, items });
      stillPending = false; removeErpPendingCreate(p.accountId, reqKey); setPendingSubmit(false);
      submitKeyRef.current = `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      p.onGuardStateChange?.({ dirty: false, writing: false }); p.onCreated(r.order);
    } catch (e) {
      if (e instanceof HttpQueryError && e.kind === 'unauthenticated') { stillPending = false; setPendingSubmit(false); p.denied(e); return; }
      if ((e instanceof ReplenishmentHttpError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429) || (e instanceof HttpQueryError && e.kind === 'forbidden')) { stillPending = false; removeErpPendingCreate(p.accountId, reqKey); setPendingSubmit(false); }
      setNotice({ tone: 'danger', text: e instanceof Error ? e.message : '提交补货单失败，请稍后重试。' });
    } finally { setSubmitting(false); if (!stillPending) p.onGuardStateChange?.({ dirty: false, writing: false }); }
  };

  const requestClose = () => {
    if (viewProduct) { setViewProduct(null); return; }
    if (submitting) return;
    if (pendingSubmit) { setNotice({ tone: 'warning', text: '上次提交尚未收到服务器确认，请先点击「重试确认提交」核实结果，避免重复下单。' }); return; }
    if (isDirty) { setCloseConfirmOpen(true); return; }
    p.onClose();
  };

  const lastSec = sections.at(-1), entrySizes = lastSec ? lastSec.sizes : DEFAULT_EMPTY_SIZES.map(name => ({ id: name, name })), entryGroupId = lastSec ? lastSec.sizeGroupId : 'tops';
  const activeMedia = activePreview ? previewMedia[activePreview.productId] : undefined;
  void cacheTick;

  const entryProductNode = (
    <div className="rp-product-entry">
      <Trigger trigger="focus" position="bl" popupAlign={popupAlign} className="nj-popup" duration={0} popupVisible={searchOpen && !formLocked} onVisibleChange={v => { if (!v) setSearchOpen(false); }} popup={() => (
        <div className="rp-search-popup" role="dialog" aria-label="商品候选与多立方总仓余量">
          {!suggestions.length && searchLoading ? (
            <div style={{ padding: '16px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}><span className="nj-skel-bar" style={{ width: '48%', height: 14 }} /><span className="nj-skel-bar" style={{ width: '76%', height: 14 }} /></div>
          ) : !suggestions.length ? (
            <div style={{ padding: '16px 14px', fontSize: 13, color: 'var(--nj-color-text-muted)' }}>{search.trim() ? '未找到匹配款号，请换关键词试试' : '输入款号、商品名称或条码查询多立方总仓余量'}</div>
          ) : (
            <div className="rp-search-layout">
              <div className="rp-search-col">
                <div className="rp-search-list" role="listbox">
                  <div className="rp-search-head"><span>款号</span><span>商品名称</span><span style={{ textAlign: 'right' }}>总仓余量</span></div>
                  {suggestions.map((item, idx) => (
                    <button key={item.productId} type="button" role="option" aria-selected={idx === activeIdx} className={`rp-search-option${idx === activeIdx ? ' is-active' : ''}`} onMouseDown={e => e.preventDefault()} onMouseEnter={() => setActiveIdx(idx)} onClick={() => { if (!searchLoading && loadedQuery === search.trim()) addColorForProduct(item); }}>
                      <span className="rp-search-code" title={item.productCode}><HighlightMatch text={item.productCode} query={search} /></span>
                      <span className="rp-search-name" title={item.productName}>{item.productName}</span>
                      <span className="rp-search-stock">{item.totalStock === null ? '—' : `${item.totalStock}件`}</span>
                    </button>
                  ))}
                </div>
                <div className="rp-search-foot">{searchLoading ? '正在查找…' : `已加载 ${suggestions.length} 条`}</div>
              </div>
              {activePreview ? (
                <aside className="rp-search-preview">
                  <div className="rp-search-card-head">
                    {activeMedia?.thumbnailUrl ? <img src={activeMedia.thumbnailUrl} alt={activePreview.productName} className="rp-search-thumb" /> : null}
                    <div className="rp-search-card-meta">
                      <div className="rp-search-preview-title">{activePreview.productCode} · {activePreview.productName}</div>
                      <div className="rp-search-preview-tags">
                        {activeMedia?.retailPrice ? <strong className="rp-search-price">{activeMedia.retailPrice}</strong> : null}
                        {activeMedia?.categoryLabel ? <span className="rp-search-cat">{activeMedia.categoryLabel}</span> : null}
                        <span className="rp-search-preview-sub">多立方总仓：{activePreview.totalStock === null ? '—' : `${activePreview.totalStock} 件`}</span>
                      </div>
                    </div>
                  </div>
                  <div className="rp-search-color-list">
                    {activePreview.colors.map(col => {
                      const colSum = col.sizes.every(s => s.stock !== null) ? col.sizes.reduce((a, s) => a + BigInt(s.stock!), 0n).toString() : '—';
                      const fitPart = col.fitName && col.fitName !== '均码' && col.fitName !== '标准' ? ` / ${col.fitName}` : '';
                      return (
                        <div key={`${col.colorName}|${col.fitName ?? ''}`} className="rp-search-color-card">
                          <div className="rp-search-color-head"><span>{col.colorName}{fitPart}</span><span style={{ color: 'var(--nj-color-primary)' }}>余 {colSum}</span></div>
                          <div className="rp-search-size-pills">{col.sizes.map(sz => <span key={sz.skuId} className="rp-search-size-pill">{sz.sizeName}: {sz.stock ?? '—'}</span>)}</div>
                        </div>
                      );
                    })}
                  </div>
                </aside>
              ) : null}
            </div>
          )}
        </div>
      )}>
        <input ref={searchInputRef} type="text" className="rp-product-entry-input" autoComplete="off" spellCheck={false} disabled={formLocked} placeholder="输款号 / 名称 / 条码加行" aria-label="搜索商品款号、名称或条码" value={search}
          onChange={e => { const v = e.target.value; setSearch(v); if (v.trim()) { setSearchOpen(true); runSearch(v); } else { setSearchOpen(false); runSearch(''); } }}
          onFocus={() => { if (search.trim()) { setSearchOpen(true); if (!suggestions.length) runSearch(search); } }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Escape' && searchOpen) { e.preventDefault(); e.stopPropagation(); setSearchOpen(false); }
            else if (e.key === 'ArrowDown' && suggestions.length > 0) { e.preventDefault(); setSearchOpen(true); setActiveIdx(i => (i + 1) % suggestions.length); }
            else if (e.key === 'ArrowUp' && suggestions.length > 0) { e.preventDefault(); setSearchOpen(true); setActiveIdx(i => (i - 1 + suggestions.length) % suggestions.length); }
            else if (e.key === 'Enter') { e.preventDefault(); if (searchOpen && !searchLoading && loadedQuery === search.trim() && suggestions.length > 0) { const chosen = suggestions[activeIdx] ?? suggestions[0]; if (chosen) addColorForProduct(chosen); } else if (search.trim() && !searchLoading) { setSearchOpen(true); runSearch(search); } }
          }}
        />
      </Trigger>
    </div>
  );

  return (
    <>
      <UiDrawer visible closeLabel="关闭新增补货单" sidePanelWidth={380} maskClosable={!submitting && !pendingSubmit && !isDirty} onClose={requestClose}
        sidePanel={viewProduct ? <ReplenishProductSidePanelV2 target={viewProduct} productReader={p.productReader} scope={p.scope} denied={p.denied} onClose={() => setViewProduct(null)} /> : undefined}
        title={<><span>新增补货单</span><UiStatusTag tone="warning" label="待处理" />{p.initialPrefill ? <span className="rp-head-sub">· 已带回原单 {p.initialPrefill.number} 内容，修改后将生成新单</span> : isDirty ? <span className="rp-head-sub">· 有未提交修改</span> : null}</>}
        extra={<><UiButton disabled={submitting || pendingSubmit} onClick={requestClose}>取消</UiButton><UiButton type="primary" loading={submitting} disabled={specSwitching || prefillLoading} onClick={() => void submit()}>{prefillLoading ? '加载原单中…' : specSwitching ? '切换规格中…' : submitting ? '提交中…' : pendingSubmit ? '重试确认提交' : `提交补货单${storeName ? `（${storeName}）` : ''}`}</UiButton></>}
        footer={<div className="rp-drawer-footer">{overStockCount > 0 ? <span className="rp-footer-hint rp-footer-hint--warning">有 {overStockCount} 个尺码超过多立方总仓当前余量（仍可提交，以仓库实配为准）</span> : <span className="rp-footer-hint">仅填备注也可提交；超余量尺码仍可提交，以仓库实配为准</span>}<span className="rp-footer-totals">{totalQty > 0 ? <><span>共 <strong>{styleCount}</strong> 款</span><span>合计 <strong>{totalQty}</strong> 件</span></> : <span>{note.trim() ? '仅备注需求' : '未填件数'}</span>}</span></div>}
      >
        <div className="rp-drawer-content">
          {pendingSubmit && !submitting ? <UiAlertBar tone="warning" label="待确认提交结果">上次提交未收到服务器回复，已锁住当前内容防止重复下单；请直接点击右上角「重试确认提交」核实结果。</UiAlertBar> : null}
          {notice ? <UiAlertBar tone={notice.tone} label={notice.tone === 'danger' ? '请检查' : '提示'} onClose={() => setNotice(null)}>{notice.text}</UiAlertBar> : null}
          <div className="rp-meta-grid rp-meta-grid--create">
            <div className="rp-meta-item">
              <span className="rp-meta-label">申请营业厅{!isSales ? <> <em className="td-req">*</em></> : null}</span>
              {isSales ? (
                <span className="rp-meta-value rp-meta-value--readonly">{storeName || '—'}</span>
              ) : (
                <div className={`nj-field-err-wrap${hallErr ? ' is-field-error' : ''}`}>
                  <UiSelect ariaLabel="申请营业厅" placeholder="请选择申请营业厅" disabled={formLocked} showSearch choices={storeChoices} value={hallId} onChange={v => { setHallId(v); setHallErr(''); }} />
                  {hallErr ? <span className="nj-err-bubble nj-err-bubble--bottom" role="alert">{hallErr}</span> : null}
                </div>
              )}
            </div>
            <div className="rp-meta-item"><span className="rp-meta-label">填写人</span><Input value={authorName} disabled={formLocked} placeholder="填写人姓名" onChange={setAuthorName} /></div>
            <div className="rp-meta-item"><span className="rp-meta-label">单号</span><span className="rp-meta-value" style={{ height: 32, color: 'var(--nj-color-text-muted)', fontWeight: 400 }}>提交后自动生成</span></div>
          </div>
          <div className="rp-note-field"><span className="rp-meta-label">备注 / 辅料需求</span><Input value={note} disabled={formLocked} placeholder="衣架、手提袋、加急说明等（仅填备注不选货也可提交）" onChange={v => { setNote(v); if (v.trim()) setEntryErr(''); }} allowClear /></div>
          <div className="rp-section-bar"><div className="rp-section-title"><strong>补货明细</strong><span className="rp-section-sub">单元格上方显示多立方总仓当前余量</span></div></div>
          <div className="rp-matrix-wrap">
            <UiSizeMatrix
              editable disabled={formLocked} sections={sections}
              {...(autoFocusRowKey ? { autoFocusRowKey } : {})} {...(viewProduct ? { activeRowKey: viewProduct.rowKey } : {})}
              {...(entryErr ? { entryError: entryErr } : {})}
              entryRow={{ sizeGroupId: entryGroupId, sizes: entrySizes, productNode: entryProductNode, hintText: '搜款加行' }}
              onQuantityChange={handleQuantityChange} onEnterAfterLastQty={focusProductInput} onDeleteRow={handleDeleteRow}
              onViewProduct={row => setViewProduct(prev => (prev?.rowKey === row.key ? null : { rowKey: row.key, productId: row.productId, code: row.productCode, name: row.productName }))}
              renderColorCell={row => {
                const cached = productCacheRef.current.get(row.productId), choices = (cached ? [...new Set(cached.colors.map(c => c.colorName))] : [row.color]).map(c => ({ value: c, label: c }));
                if (cached && choices.length <= 1) return <span className="rp-inline-readonly" title={row.color} onPointerDown={() => refreshRowSpecs(row.productId, row.productCode)}>{row.color}</span>;
                return <span className="rp-inline-spec-wrap" onPointerDown={() => refreshRowSpecs(row.productId, row.productCode)} onFocus={() => refreshRowSpecs(row.productId, row.productCode)}><UiSelect variant="inline" ariaLabel="切换颜色" disabled={formLocked} showSearch={false} choices={choices} value={row.color} onChange={v => applyRowSpecChange(row.key, 'color', v)} /></span>;
              }}
              renderFitCell={row => {
                const entry = rowByKey.get(row.key)?.row, cached = productCacheRef.current.get(row.productId), rawFits = cached ? [...new Set(cached.colors.filter(c => c.colorName === row.color).map(c => c.fitName))] : [entry?.fitName ?? null], choices = rawFits.map(f => ({ value: f ?? '__DEFAULT__', label: f || '默认' }));
                const fitLabel = entry?.fitName || '默认';
                if (cached && choices.length <= 1) return <span className="rp-inline-readonly" title={fitLabel} onPointerDown={() => refreshRowSpecs(row.productId, row.productCode)}>{fitLabel}</span>;
                return <span className="rp-inline-spec-wrap" onPointerDown={() => refreshRowSpecs(row.productId, row.productCode)} onFocus={() => refreshRowSpecs(row.productId, row.productCode)}><UiSelect variant="inline" ariaLabel="切换版型" disabled={formLocked} showSearch={false} choices={choices} value={entry?.fitName ?? '__DEFAULT__'} onChange={v => applyRowSpecChange(row.key, 'fit', v === '__DEFAULT__' ? null : v)} /></span>;
              }}
              renderRowLabelAction={row => {
                const cached = productCacheRef.current.get(row.productId);
                if (!cached || cached.colors.length <= 1) return null;
                const used = new Set(rows.filter(r => r.productId === row.productId).map(r => `${r.colorName}|${r.fitName ?? ''}`));
                return cached.colors.some(c => !used.has(`${c.colorName}|${c.fitName ?? ''}`)) ? <button type="button" className="nj-mx-link" disabled={formLocked} title="快速添加同款下一个颜色" onClick={() => void handleAddSiblingColor(row)}>+同款色</button> : null;
              }}
            />
          </div>
        </div>
      </UiDrawer>
      <UiModal visible={closeConfirmOpen} title="这张补货单还没提交" width={420} onCancel={() => setCloseConfirmOpen(false)} footer={<><UiButton onClick={() => setCloseConfirmOpen(false)}>留下来继续填</UiButton><UiButton type="primary" status="danger" onClick={() => { setCloseConfirmOpen(false); p.onGuardStateChange?.({ dirty: false, writing: false }); p.onClose(); }}>不提交并关闭</UiButton></>}><p style={{ margin: 0, lineHeight: 1.6 }}>刚才填写的补货内容还没有提交，直接关闭会丢失，确定要离开吗？</p></UiModal>
    </>
  );
}
