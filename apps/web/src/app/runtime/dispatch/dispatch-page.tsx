import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  DispatchDays,
  DispatchProductHallsDto,
  DispatchReferenceListDto,
  DispatchReferenceMetaDto,
  DispatchSkuMatrixResultDto,
  DispatchSortKey,
} from '../../../../../../packages/application/src/dispatch-reference-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { Pagination } from '../common/ui/pagination.tsx';
import { DispatchReferenceHttpError, type DispatchReferenceHttpClient } from './api.ts';

interface PendingTransferDraft {
  readonly sig: string;
  readonly requestKey: string;
  readonly businessDate: string;
  readonly fromWarehouseId: string | null;
  readonly toWarehouseId: string | null;
  readonly note?: string;
  readonly lines: readonly { readonly skuId: string; readonly quantity: number }[];
}

interface CartStoreEntry {
  readonly hallName: string;
  readonly productIds: readonly string[];
  readonly qtyByProduct: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly pendingTransfer?: PendingTransferDraft | null;
}

type DispatchCartState = Readonly<Record<string, CartStoreEntry>>;

const MAX_CART_PRODUCTS_PER_STORE = 200;
const MAX_SKU_QTY = 9999;

function todayBeijingDate(): string {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
}

function canonicalLinesSig(lines: readonly { readonly skuId: string; readonly quantity: number }[]): string {
  return [...lines].map(l => `${l.skuId.toLowerCase()}:${l.quantity}`).sort().join(',');
}

function pruneSubmittedCartLines(
  accountId: string,
  hallId: string,
  submittedLines: readonly { readonly skuId: string; readonly quantity: number }[],
): { readonly saved: boolean; readonly remainingLineCount: number } {
  const curHall = loadCart(accountId)[hallId];
  const submittedSkus = new Set(submittedLines.map(l => l.skuId));
  let remainingLineCount = 0;
  let nextHall: CartStoreEntry | null = null;
  if (curHall) {
    const nextQtyByProduct: Record<string, Record<string, number>> = {};
    const nextProductIds: string[] = [];
    for (const pid of curHall.productIds) {
      const skuMap = curHall.qtyByProduct[pid];
      if (!skuMap) {
        // 尚未配码的已选款保留在配货车中，不随其他款的分批建单被误删
        nextProductIds.push(pid);
        continue;
      }
      let hadSubmitted = false;
      const rem: Record<string, number> = {};
      for (const [skuId, qty] of Object.entries(skuMap)) {
        if (submittedSkus.has(skuId)) {
          hadSubmitted = true;
        } else if (Number.isInteger(qty) && qty > 0) {
          rem[skuId] = qty;
          remainingLineCount += 1;
        }
      }
      if (Object.keys(rem).length > 0) {
        nextProductIds.push(pid);
        nextQtyByProduct[pid] = rem;
      } else if (!hadSubmitted) {
        // 本批未涉及该款（尚未录入正数件数），保留在车中待后续配码
        nextProductIds.push(pid);
      }
    }
    if (nextProductIds.length > 0) {
      nextHall = {
        hallName: curHall.hallName,
        productIds: nextProductIds,
        qtyByProduct: nextQtyByProduct,
      };
    }
  }
  const saved = saveCartHall(accountId, hallId, nextHall);
  return { saved, remainingLineCount };
}

function collectEntryLines(entry: CartStoreEntry): { readonly skuId: string; readonly quantity: number }[] {
  const out: { skuId: string; quantity: number }[] = [];
  for (const pid of entry.productIds) {
    const skuMap = entry.qtyByProduct[pid];
    if (!skuMap) continue;
    for (const [skuId, quantity] of Object.entries(skuMap)) {
      if (Number.isInteger(quantity) && quantity > 0) out.push({ skuId, quantity });
    }
  }
  return out;
}

function entryTotalPieces(entry: CartStoreEntry): number {
  return collectEntryLines(entry).reduce((sum, l) => sum + l.quantity, 0);
}

function cartHallPrefix(accountId: string): string {
  return `naijue:dispatch-cart-hall:v1:${accountId}:`;
}

function cartHallKey(accountId: string, hallId: string): string {
  return `${cartHallPrefix(accountId)}${hallId}`;
}

function pendingStoragePrefix(accountId: string): string {
  return `naijue:dispatch-pending:v1:${accountId}:`;
}

function pendingStorageKey(accountId: string, hallId: string): string {
  return `${pendingStoragePrefix(accountId)}${hallId}`;
}

function parsePendingTransfer(rawVal: unknown): PendingTransferDraft | null {
  const pt = rawVal && typeof rawVal === 'object'
    ? (rawVal as { sig?: unknown; requestKey?: unknown; businessDate?: unknown; fromWarehouseId?: unknown; toWarehouseId?: unknown; note?: unknown; lines?: unknown })
    : null;
  if (!pt) return null;
  const ptLines = Array.isArray(pt.lines)
    ? pt.lines
      .filter((x): x is { skuId: string; quantity: number } => Boolean(x && typeof x === 'object' && typeof (x as { skuId?: unknown }).skuId === 'string' && typeof (x as { quantity?: unknown }).quantity === 'number' && Number.isInteger((x as { quantity: number }).quantity) && (x as { quantity: number }).quantity > 0))
      .map(x => ({ skuId: x.skuId, quantity: x.quantity }))
    : [];
  if (typeof pt.sig === 'string' && typeof pt.requestKey === 'string' && pt.requestKey && typeof pt.businessDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(pt.businessDate) && ptLines.length > 0) {
    return {
      sig: pt.sig,
      requestKey: pt.requestKey,
      businessDate: pt.businessDate,
      fromWarehouseId: typeof pt.fromWarehouseId === 'string' && pt.fromWarehouseId ? pt.fromWarehouseId : null,
      toWarehouseId: typeof pt.toWarehouseId === 'string' && pt.toWarehouseId ? pt.toWarehouseId : null,
      ...(typeof pt.note === 'string' && pt.note.trim() ? { note: pt.note.trim() } : {}),
      lines: ptLines,
    };
  }
  return null;
}

function loadPendingTransfer(accountId: string, hallId: string): PendingTransferDraft | null {
  try {
    const raw = localStorage.getItem(pendingStorageKey(accountId, hallId));
    if (!raw) return null;
    return parsePendingTransfer(JSON.parse(raw));
  } catch {
    return null;
  }
}

function savePendingTransfer(accountId: string, hallId: string, pending: PendingTransferDraft | null): boolean {
  try {
    const key = pendingStorageKey(accountId, hallId);
    if (!pending) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(pending));
    return true;
  } catch {
    return false;
  }
}

function parseHallEntry(accountId: string, hallId: string, rawObj: unknown): CartStoreEntry | null {
  if (!rawObj || typeof rawObj !== 'object') return null;
  const e = rawObj as { hallName?: unknown; productIds?: unknown; qtyByProduct?: unknown; pendingTransfer?: unknown };
  const productIds = Array.isArray(e.productIds) ? [...new Set(e.productIds.filter((x): x is string => typeof x === 'string' && x.length > 0))].slice(0, MAX_CART_PRODUCTS_PER_STORE) : [];
  if (!productIds.length) return null;
  const pidSet = new Set(productIds);
  const qtyByProduct: Record<string, Record<string, number>> = {};
  if (e.qtyByProduct && typeof e.qtyByProduct === 'object') {
    for (const [pid, sm] of Object.entries(e.qtyByProduct as Record<string, unknown>)) {
      if (!pidSet.has(pid) || !sm || typeof sm !== 'object') continue;
      const cleanMap: Record<string, number> = {};
      for (const [sid, q] of Object.entries(sm as Record<string, unknown>)) {
        if (typeof q === 'number' && Number.isInteger(q) && q > 0) cleanMap[sid] = q;
      }
      if (Object.keys(cleanMap).length) qtyByProduct[pid] = cleanMap;
    }
  }
  const pendingTransfer = loadPendingTransfer(accountId, hallId) ?? parsePendingTransfer(e.pendingTransfer);
  return { hallName: String(e.hallName ?? ''), productIds, qtyByProduct, ...(pendingTransfer ? { pendingTransfer } : {}) };
}

function loadCartHall(accountId: string, hallId: string): CartStoreEntry | null {
  try {
    const raw = localStorage.getItem(cartHallKey(accountId, hallId));
    if (!raw) return null;
    return parseHallEntry(accountId, hallId, JSON.parse(raw));
  } catch {
    return null;
  }
}

function saveCartHall(accountId: string, hallId: string, entry: CartStoreEntry | null): boolean {
  try {
    const key = cartHallKey(accountId, hallId);
    if (!entry || entry.productIds.length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify({
        hallName: entry.hallName,
        productIds: entry.productIds,
        qtyByProduct: entry.qtyByProduct,
      }));
    }
    return true;
  } catch {
    return false;
  }
}

function loadCart(accountId: string): DispatchCartState {
  try {
    const out: Record<string, CartStoreEntry> = {};
    const prefix = cartHallPrefix(accountId);
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const hallId = k.slice(prefix.length);
      if (!hallId) continue;
      const entry = loadCartHall(accountId, hallId);
      if (entry) out[hallId] = entry;
    }
    return out;
  } catch {
    return {};
  }
}

function fmtMoney(v: number | null | undefined, text?: string | null): string {
  if (text !== undefined && text !== null && text !== '') return `¥${text}`;
  if (v === null || v === undefined) return '—';
  return Number.isInteger(v) ? `¥${v}` : `¥${v.toFixed(1)}`;
}

function fmtPurchasePrice(v: number | null | undefined, text?: string | null): string {
  if (text !== undefined && text !== null && text !== '') return `¥${text}`;
  if (v === null || v === undefined) return '—';
  return `¥${Number(v.toFixed(2))}`;
}

export function DispatchReferencePage(p: {
  readonly accountId: string;
  readonly canWriteTransfer: boolean;
  readonly scope: ReadScope;
  readonly client: DispatchReferenceHttpClient;
  readonly newRequestKey: () => string;
  readonly onWritingChange?: (writing: boolean) => void;
  readonly openTransferEdit: (transferId: string) => void;
  readonly notify: (msg: string) => void;
  readonly denied: (err: HttpQueryError) => void;
}) {
  const [meta, setMeta] = useState<DispatchReferenceMetaDto | null>(null);
  const [hallId, setHallId] = useState<string | null>(null);
  const [tab, setTab] = useState<'good' | 'bad' | 'existing' | 'unpushed'>('good');
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [days, setDays] = useState<DispatchDays>(90);
  const [inStockOnly, setInStockOnly] = useState(true);
  const [sortBy, setSortBy] = useState<DispatchSortKey>('score');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(50);

  const [listData, setListData] = useState<DispatchReferenceListDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [metaError, setMetaError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const metaLoadedRef = useRef(false);

  // 28家门店下拉搜索框
  const [storeOpen, setStoreOpen] = useState(false);
  const [storeSearch, setStoreSearch] = useState('');
  const comboRef = useRef<HTMLDivElement>(null);

  // 配货车
  const [cart, setCart] = useState<DispatchCartState>(() => loadCart(p.accountId));
  const cartRef = useRef<DispatchCartState>(cart);
  cartRef.current = cart;
  const [cartOpen, setCartOpen] = useState(false);
  const [activeCartHallId, setActiveCartHallId] = useState<string | null>(null);
  const [skuMatrix, setSkuMatrix] = useState<DispatchSkuMatrixResultDto | null>(null);
  const [skuMatrixQueriedIds, setSkuMatrixQueriedIds] = useState<readonly string[]>([]);
  const [skuLoading, setSkuLoading] = useState(false);
  const [skuError, setSkuError] = useState('');
  const [submittingHall, setSubmittingHall] = useState<string | null>(null);

  // 28店排行抽屉
  const [drawerProductId, setDrawerProductId] = useState<string | null>(null);
  const [drawerData, setDrawerData] = useState<DispatchProductHallsDto | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerSort, setDrawerSort] = useState<'sold' | 'stock' | 'price'>('sold');

  const runWithCartLock = async <T,>(targetHallId: string, fn: () => T | Promise<T>, ifAvailable = false): Promise<T | 'busy'> => {
    const lockName = `naijue-dispatch-submit:${p.accountId}:${targetHallId}`;
    const locks = (navigator as Navigator & {
      locks?: {
        request: <R>(
          name: string,
          options: { ifAvailable?: boolean },
          cb: (lock: unknown | null) => R | Promise<R>,
        ) => Promise<R>;
      };
    }).locks;
    if (locks && typeof locks.request === 'function') {
      return locks.request(lockName, { ifAvailable }, lock => {
        if (ifAvailable && !lock) return 'busy' as const;
        return fn();
      });
    }
    return fn();
  };

  // 按门店独立 localStorage key 并经同店 Web Lock 串行读写，避免跨标签页并发改同店互相覆盖或与建单冲突
  const mutateCartHall = (
    targetHallId: string,
    updater: (cur: CartStoreEntry | undefined) => CartStoreEntry | null | undefined,
    onDone?: () => void,
    silentIfBusy = false,
  ) => {
    void (async () => {
      const lockRes = await runWithCartLock(targetHallId, () => {
        const cur = loadCartHall(p.accountId, targetHallId) ?? undefined;
        const updated = updater(cur);
        if (updated !== cur) {
          const saved = saveCartHall(p.accountId, targetHallId, updated ?? null);
          if (!saved) {
            p.notify('浏览器本地存储空间不足，本次配货修改未能保存，请清理缓存后重试');
          }
        }
        const synced = loadCart(p.accountId);
        cartRef.current = synced;
        setCart(synced);
        onDone?.();
      }, true);
      if (lockRes === 'busy' && !silentIfBusy) {
        p.notify('该门店正在提交调拨单，请等待当前请求返回后再修改');
      }
    })();
  };

  // 跨标签页同步配货车与待回执锁，防止同一账号双标签页重复建单
  useEffect(() => {
    const hallPrefix = cartHallPrefix(p.accountId);
    const pendingPrefix = pendingStoragePrefix(p.accountId);
    const onStorage = (e: StorageEvent) => {
      if (e.key !== null && !e.key.startsWith(hallPrefix) && !e.key.startsWith(pendingPrefix)) return;
      const synced = loadCart(p.accountId);
      cartRef.current = synced;
      setCart(synced);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [p.accountId]);

  // 点击外部关闭门店下拉
  useEffect(() => {
    if (!storeOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (comboRef.current && !comboRef.current.contains(e.target as Node)) setStoreOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [storeOpen]);

  // 读取元数据（失败点重试时若尚未加载成功也一并重拉）
  useEffect(() => {
    if (metaLoadedRef.current) return;
    const ac = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ac.signal]);
    setMetaError('');
    void p.client.getMeta(signal).then(
      res => {
        if (!signal.aborted) {
          metaLoadedRef.current = true;
          setMeta(res);
          setMetaError('');
        }
      },
      err => {
        if (signal.aborted) return;
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
        else setMetaError(err instanceof Error ? err.message : '基础资料读取失败');
      },
    );
    return () => ac.abort();
  }, [p.client, p.scope, reloadTick]);

  // 关键字防抖
  useEffect(() => {
    const t = window.setTimeout(() => { setAppliedKeyword(keyword.trim()); setPage(1); }, 250);
    return () => window.clearTimeout(t);
  }, [keyword]);

  // 读取主列表
  useEffect(() => {
    const ac = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ac.signal]);
    setLoading(true);
    setError('');
    void p.client.queryList({
      hallId,
      tab,
      keyword: appliedKeyword || null,
      categoryId: categoryId || null,
      days,
      inStockOnly,
      sortBy,
      page,
      pageSize,
    }, signal).then(
      res => { if (!signal.aborted) { setListData(res); setLoading(false); } },
      err => {
        if (signal.aborted) return;
        setLoading(false);
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
        else setError(err instanceof Error ? err.message : '配货参考读取失败');
      },
    );
    return () => ac.abort();
  }, [p.client, p.scope, hallId, tab, appliedKeyword, categoryId, days, inStockOnly, sortBy, page, pageSize, reloadTick]);

  // 读取 28 店排行抽屉
  useEffect(() => {
    if (!drawerProductId) { setDrawerData(null); return; }
    const ac = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ac.signal]);
    setDrawerData(null);
    setDrawerLoading(true);
    void p.client.getProductHalls(drawerProductId, days, signal).then(
      res => { if (!signal.aborted) { setDrawerData(res); setDrawerLoading(false); } },
      err => {
        if (signal.aborted) return;
        setDrawerLoading(false);
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
        else p.notify(err instanceof Error ? err.message : '门店排行读取失败');
      },
    );
    return () => ac.abort();
  }, [p.client, p.scope, drawerProductId, days]);

  const cartHalls = useMemo(() => Object.keys(cart).filter(hid => (cart[hid]?.productIds.length ?? 0) > 0), [cart]);
  const cartSummary = useMemo(() => {
    let styles = 0;
    let pieces = 0;
    for (const hid of cartHalls) {
      const entry = cart[hid]!;
      styles += entry.productIds.length;
      pieces += entryTotalPieces(entry);
    }
    return { halls: cartHalls.length, styles, pieces };
  }, [cart, cartHalls]);

  // 同步当前配货车选中的门店
  useEffect(() => {
    if (!cartOpen) return;
    if (!cartHalls.length) {
      setActiveCartHallId(null);
      setSkuMatrix(null);
      return;
    }
    if (!activeCartHallId || !cartHalls.includes(activeCartHallId)) {
      setActiveCartHallId(cartHalls[0]!);
    }
  }, [cartOpen, cartHalls, activeCartHallId]);

  const activeCartProductIdsKey = activeCartHallId && cart[activeCartHallId]
    ? cart[activeCartHallId]!.productIds.join(',')
    : '';

  // 打开配货车时按当前门店加载 SKU 矩阵
  useEffect(() => {
    if (!cartOpen || !activeCartHallId || !activeCartProductIdsKey) {
      setSkuMatrix(null);
      setSkuMatrixQueriedIds([]);
      return;
    }
    const productIds = activeCartProductIdsKey.split(',').filter(Boolean);
    const ac = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ac.signal]);
    setSkuMatrix(null);
    setSkuMatrixQueriedIds([]);
    setSkuLoading(true);
    setSkuError('');
    void p.client.getSkuMatrix(activeCartHallId, productIds, signal).then(
      res => {
        if (signal.aborted) return;
        // 被动拉取库存绝不回写 localStorage，避免迟到响应覆盖其他标签页刚保存的数量
        setSkuMatrix(res);
        setSkuMatrixQueriedIds(productIds);
        setSkuLoading(false);
      },
      err => {
        if (signal.aborted) return;
        setSkuMatrix(null);
        setSkuMatrixQueriedIds([]);
        setSkuLoading(false);
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
        else setSkuError(err instanceof Error ? err.message : 'SKU 配码库存读取失败');
      },
    );
    return () => ac.abort();
  }, [p.client, p.scope, cartOpen, activeCartHallId, activeCartProductIdsKey]);

  const isInCart = (targetHallId: string, productId: string) =>
    Boolean(cart[targetHallId]?.productIds.includes(productId));

  const toggleCartProduct = (targetHallId: string, targetHallName: string, productId: string, productCode: string) => {
    let notice = '';
    mutateCartHall(targetHallId, cur => {
      if (cur?.pendingTransfer) {
        notice = `「${targetHallName}」存在未收到回执的调拨单提交，请先打开配货车点击重试`;
        return cur;
      }
      if (cur?.productIds.includes(productId)) {
        const nextIds = cur.productIds.filter(id => id !== productId);
        const nextQty = { ...cur.qtyByProduct };
        delete nextQty[productId];
        notice = `已从「${targetHallName}」配货车移除 ${productCode}`;
        if (nextIds.length === 0) return null;
        return { ...cur, productIds: nextIds, qtyByProduct: nextQty };
      }
      if ((cur?.productIds.length ?? 0) >= MAX_CART_PRODUCTS_PER_STORE) {
        notice = `单家门店配货车最多添加 ${MAX_CART_PRODUCTS_PER_STORE} 款，请先生成调拨单后再继续添加`;
        return cur;
      }
      notice = `已加入「${targetHallName}」配货车（${productCode}）`;
      return {
        hallName: targetHallName,
        productIds: [...(cur?.productIds ?? []), productId],
        qtyByProduct: cur?.qtyByProduct ?? {},
      };
    }, () => { if (notice) p.notify(notice); });
  };

  const removeStoreFromCart = (targetHallId: string) => {
    let notice = '';
    mutateCartHall(targetHallId, cur => {
      if (!cur) return cur;
      if (cur.pendingTransfer) {
        notice = '该店存在未收到回执的调拨单提交，请先点击重试确认回执';
        return cur;
      }
      notice = `已移除「${cur.hallName}」整组配货`;
      return null;
    }, () => { if (notice) p.notify(notice); });
  };

  const removeProductFromCart = (targetHallId: string, productId: string) => {
    mutateCartHall(targetHallId, cur => {
      if (!cur || cur.pendingTransfer) return cur;
      const nextIds = cur.productIds.filter(id => id !== productId);
      const nextQty = { ...cur.qtyByProduct };
      delete nextQty[productId];
      if (nextIds.length === 0) return null;
      return { ...cur, productIds: nextIds, qtyByProduct: nextQty };
    });
  };

  const setSkuQty = (targetHallId: string, productId: string, skuId: string, raw: string) => {
    const trimmed = raw.trim();
    if (trimmed !== '' && !/^\d{1,7}$/.test(trimmed)) return;
    // 保留用户实际录入件数，超出总仓现存或单条上限（9999）时由输入框标红并在提交时明确阻断，避免静默改写
    const n = trimmed === '' ? 0 : Math.max(0, Number.parseInt(trimmed, 10) || 0);
    mutateCartHall(targetHallId, cur => {
      if (!cur || cur.pendingTransfer || !cur.productIds.includes(productId)) return cur;
      const nextProdMap = { ...(cur.qtyByProduct[productId] ?? {}) };
      if (n <= 0) delete nextProdMap[skuId];
      else nextProdMap[skuId] = n;
      const nextQty = { ...cur.qtyByProduct };
      if (Object.keys(nextProdMap).length === 0) delete nextQty[productId];
      else nextQty[productId] = nextProdMap;
      return { ...cur, qtyByProduct: nextQty };
    });
  };

  const clearRowSkus = (targetHallId: string, productId: string, skuIds: readonly string[]) => {
    if (!skuIds.length) return;
    mutateCartHall(targetHallId, cur => {
      if (!cur || cur.pendingTransfer || !cur.productIds.includes(productId)) return cur;
      const prevProdMap = cur.qtyByProduct[productId];
      if (!prevProdMap) return cur;
      const nextProdMap = { ...prevProdMap };
      let changed = false;
      for (const sid of skuIds) {
        if (sid in nextProdMap) {
          delete nextProdMap[sid];
          changed = true;
        }
      }
      if (!changed) return cur;
      const nextQty = { ...cur.qtyByProduct };
      if (Object.keys(nextProdMap).length === 0) delete nextQty[productId];
      else nextQty[productId] = nextProdMap;
      return { ...cur, qtyByProduct: nextQty };
    });
  };

  const clearCart = () => {
    void (async () => {
      const disk = loadCart(p.accountId);
      let skipped = 0;
      for (const hid of Object.keys(disk)) {
        const res = await runWithCartLock(hid, () => {
          if (loadPendingTransfer(p.accountId, hid)) return 'pending' as const;
          saveCartHall(p.accountId, hid, null);
          return 'cleared' as const;
        }, true);
        if (res === 'busy' || res === 'pending') skipped++;
      }
      const synced = loadCart(p.accountId);
      cartRef.current = synced;
      setCart(synced);
      if (skipped > 0) {
        p.notify('存在正在提交或未收到回执的门店，已保留这些门店，其余已清空');
      } else {
        p.notify('已清空配货车');
      }
    })();
  };

  const unlockPendingTransfer = (targetHallId: string, expectedRequestKey: string) => {
    void (async () => {
      const res = await runWithCartLock(targetHallId, async () => {
        const curPending = loadPendingTransfer(p.accountId, targetHallId);
        if (curPending?.requestKey !== expectedRequestKey) {
          const synced = loadCart(p.accountId);
          cartRef.current = synced;
          setCart(synced);
          return { kind: 'stale' as const };
        }
        try {
          // 服务端先标记取消并等待同 requestKey 在途请求结束，再经咨询锁核查回执，杜绝重复建单
          const receipt = await p.client.cancelPending(expectedRequestKey, p.scope.signal);
          if (receipt.transferId) {
            const { saved, remainingLineCount } = pruneSubmittedCartLines(p.accountId, targetHallId, curPending.lines);
            if (saved) savePendingTransfer(p.accountId, targetHallId, null);
            const synced = loadCart(p.accountId);
            cartRef.current = synced;
            setCart(synced);
            return { kind: 'exists' as const, transferId: receipt.transferId, remainingLineCount };
          }
          savePendingTransfer(p.accountId, targetHallId, null);
          const synced = loadCart(p.accountId);
          cartRef.current = synced;
          setCart(synced);
          return { kind: 'unlocked' as const };
        } catch (err) {
          if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
          return { kind: 'network_error' as const };
        }
      }, true);
      if (res === 'busy') p.notify('该门店正在提交调拨单，请等待当前请求返回后再操作');
      else if (res.kind === 'exists') {
        setCartOpen(false);
        p.notify(
          res.remainingLineCount > 0
            ? `检测到原批次已成功生成调拨单草稿（剩余 ${res.remainingLineCount} 条明细已保留在配货车），正在为您打开`
            : '检测到原提交已成功生成调拨单草稿，正在为您打开',
        );
        p.openTransferEdit(res.transferId);
      } else if (res.kind === 'unlocked') p.notify('已核实服务端未建单并解锁，请重新核对库存与数量后提交');
      else if (res.kind === 'network_error') p.notify('网络异常，暂无法核实原提交状态，请稍后重试');
      else p.notify('原提交状态已更新，已同步最新配货车状态');
    })();
  };

  const handleCreateTransferForHall = async (targetHallId: string) => {
    if (!p.canWriteTransfer || submittingHall) return;
    // 在整个建单生命周期持有门店级 Web Lock，防止其他标签页并发提交、放弃锁或清空正在提交中的门店
    const lockRes = await runWithCartLock(targetHallId, async () => {
      const diskCart = loadCart(p.accountId);
      const diskEntry = diskCart[targetHallId];
      if (!diskEntry) {
        cartRef.current = diskCart;
        setCart(diskCart);
        p.notify('该门店配货车已在其他标签页生成调拨单或已清空');
        return;
      }
      const entry = diskEntry;
      let isRetry: boolean;
      let lines: readonly { readonly skuId: string; readonly quantity: number }[];
      let requestKey: string;
      let businessDate: string;
      let fromWarehouseId: string | null;
      let toWarehouseId: string | null;
      let note: string;

      if (entry.pendingTransfer) {
        cartRef.current = diskCart;
        setCart(diskCart);
        isRetry = true;
        lines = entry.pendingTransfer.lines;
        requestKey = entry.pendingTransfer.requestKey;
        businessDate = entry.pendingTransfer.businessDate;
        fromWarehouseId = entry.pendingTransfer.fromWarehouseId;
        toWarehouseId = entry.pendingTransfer.toWarehouseId;
        note = entry.pendingTransfer.note ?? `配货参考合单（发往${entry.hallName}）`;
      } else {
        if (!skuMatrix || skuMatrix.hallId !== targetHallId || skuLoading || skuError) {
          p.notify(skuError ? '当前 SKU 库存读取失败，请先关闭重开后再试' : '正在核对最新 SKU 库存，请稍候再点生成');
          return;
        }
        if (!skuMatrix.sourceWarehouseId || !skuMatrix.targetWarehouseId) {
          p.notify('当前总仓或目标门店暂无可用仓库，请先检查仓库配置后再生成调拨单');
          return;
        }
        const queriedIdSet = new Set(skuMatrixQueriedIds);
        if (entry.productIds.some(pid => !queriedIdSet.has(pid))) {
          cartRef.current = diskCart;
          setCart(diskCart);
          p.notify('配货车内款号已更新，正在刷新最新 SKU 库存，请稍候再点生成');
          return;
        }
        const liveStockBySku = new Map<string, number | null>();
        for (const prod of skuMatrix.products) {
          for (const row of prod.rows) {
            for (const sz of row.sizes) liveStockBySku.set(sz.skuId, sz.whStock);
          }
        }
        const rawLines = collectEntryLines(entry);
        const allPositiveLines = rawLines.filter(l => l.quantity > 0);
        if (!allPositiveLines.length) {
          p.notify(`请先在「${entry.hallName}」的尺码矩阵中填写至少一件有效配货数量`);
          return;
        }
        const hasOverStock = allPositiveLines.some(l => {
          if (!liveStockBySku.has(l.skuId)) return true;
          const avail = liveStockBySku.get(l.skuId);
          return avail === null || avail === undefined || l.quantity > avail || l.quantity > MAX_SKU_QTY;
        });
        if (hasOverStock) {
          p.notify('部分规格总仓库存未知、不足或超出单行上限（已标红），请核对调整后再生成调拨单');
          return;
        }
        lines = allPositiveLines.slice(0, 200);
        const sig = canonicalLinesSig(lines);
        isRetry = false;
        requestKey = p.newRequestKey();
        businessDate = todayBeijingDate();
        fromWarehouseId = skuMatrix.sourceWarehouseId;
        toWarehouseId = skuMatrix.targetWarehouseId;
        note = `配货参考合单（发往${entry.hallName}）`;
        const pendingDraft: PendingTransferDraft = { sig, requestKey, businessDate, fromWarehouseId, toWarehouseId, note, lines };
        if (!savePendingTransfer(p.accountId, targetHallId, pendingDraft)) {
          p.notify('浏览器本地存储空间不足，无法锁定防重提交键，请清理缓存后重试');
          return;
        }
        const withPending = loadCart(p.accountId);
        cartRef.current = withPending;
        setCart(withPending);
      }

      setSubmittingHall(targetHallId);
      p.onWritingChange?.(true);
      try {
        const res = await p.client.createTransfer({
          hallId: targetHallId,
          lines,
          requestKey,
          businessDate,
          isRetry,
          ...(fromWarehouseId ? { fromWarehouseId } : {}),
          ...(toWarehouseId ? { toWarehouseId } : {}),
          note,
        }, p.scope.signal);
        // 仅清理本次已提交的规格明细，超出 200 条的剩余明细保留在配货车中继续分批建单
        let remainingLineCount = 0;
        if (loadPendingTransfer(p.accountId, targetHallId)?.requestKey === requestKey) {
          const pruned = pruneSubmittedCartLines(p.accountId, targetHallId, lines);
          remainingLineCount = pruned.remainingLineCount;
          if (pruned.saved) savePendingTransfer(p.accountId, targetHallId, null);
        }
        const latestCart = loadCart(p.accountId);
        cartRef.current = latestCart;
        setCart(latestCart);
        p.onWritingChange?.(false);
        setSubmittingHall(null);
        setCartOpen(false);
        p.notify(
          remainingLineCount > 0
            ? `已生成「${res.hallName}」本批调拨单草稿（${res.lineCount} 条规格明细），该店剩余 ${remainingLineCount} 条已保留在配货车`
            : `已生成「${res.hallName}」调拨单草稿（${res.lineCount} 条规格明细）`,
        );
        p.openTransferEdit(res.transferId);
      } catch (err) {
        p.onWritingChange?.(false);
        setSubmittingHall(null);
        if (err instanceof DispatchReferenceHttpError && (err.status === 400 || err.status === 404 || err.status === 422)) {
          // 明确的参数或业务校验失败，仅释放与本次 requestKey 匹配的待回执锁
          if (loadPendingTransfer(p.accountId, targetHallId)?.requestKey === requestKey) {
            savePendingTransfer(p.accountId, targetHallId, null);
          }
          const latestCart = loadCart(p.accountId);
          cartRef.current = latestCart;
          setCart(latestCart);
        }
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
        else p.notify(err instanceof Error ? err.message : '生成调拨单草稿失败，请直接重试（不会重复建单）');
      }
    }, true);
    if (lockRes === 'busy') {
      p.notify('该门店正在其他标签页提交调拨单，请稍候查看结果');
    }
  };

  const handleSelectStore = (nextHallId: string | null) => {
    setHallId(nextHallId);
    setTab(nextHallId ? 'existing' : 'good');
    setSortBy(nextHallId ? 'sold' : 'score');
    setPage(1);
    setStoreOpen(false);
  };

  const handleSwitchTab = (nextTab: 'good' | 'bad' | 'existing' | 'unpushed') => {
    setTab(nextTab);
    setPage(1);
    if (!hallId) setSortBy(nextTab === 'bad' ? 'pressStock' : 'score');
    else setSortBy(nextTab === 'unpushed' ? 'score' : 'sold');
  };

  const handleReset = () => {
    setKeyword('');
    setAppliedKeyword('');
    setCategoryId('');
    setDays(90);
    setInStockOnly(true);
    handleSelectStore(null);
  };

  const selectedStoreName = useMemo(() => {
    if (!hallId) return null;
    return meta?.stores.find(s => s.hallId === hallId)?.hallName ?? listData?.hallName ?? '选定门店';
  }, [hallId, meta, listData]);

  const filteredStores = useMemo(() => {
    const q = storeSearch.trim().toLowerCase();
    return (meta?.stores ?? []).filter(s => !q || s.hallName.toLowerCase().includes(q));
  }, [meta, storeSearch]);

  const sortedDrawerStores = useMemo(() => {
    if (!drawerData) return [];
    const rankNum = (v: number | null | undefined) => v ?? Number.MAX_SAFE_INTEGER;
    return [...drawerData.stores].sort((a, b) => {
      if (drawerSort === 'price') return rankNum(a.priceRank) - rankNum(b.priceRank) || rankNum(a.soldRank) - rankNum(b.soldRank);
      if (drawerSort === 'stock') return rankNum(a.stockRank) - rankNum(b.stockRank) || rankNum(b.soldRank) - rankNum(a.soldRank);
      return rankNum(a.soldRank) - rankNum(b.soldRank) || rankNum(a.stockRank) - rankNum(b.stockRank);
    });
  }, [drawerData, drawerSort]);

  // 按尺码组把配货车当前门店的 SKU 矩阵合并成连续的调拨单风格表格（按 colorId/fitId/sizeId 严格对齐，防同名覆盖）
  const skuSections = useMemo(() => {
    if (!skuMatrix || skuMatrix.hallId !== activeCartHallId) return [];
    const byGroup = new Map<string, {
      sizeGroupId: string;
      sizeColumns: { sizeId: string; sizeName: string }[];
      sizeIdSet: Set<string>;
      rows: {
        productId: string;
        productCode: string;
        productName: string;
        colorId: string;
        colorName: string;
        fitId: string | null;
        fitName: string | null;
        cellBySizeId: Map<string, { skuId: string; whStock: number | null; whStockText?: string | null | undefined; storeStock: number | null; storeStockText?: string | null | undefined }>;
      }[];
    }>();
    for (const prod of skuMatrix.products) {
      let sec = byGroup.get(prod.sizeGroupId);
      if (!sec) {
        sec = {
          sizeGroupId: prod.sizeGroupId,
          sizeColumns: [...prod.sizeColumns],
          sizeIdSet: new Set(prod.sizeColumns.map(c => c.sizeId)),
          rows: [],
        };
        byGroup.set(prod.sizeGroupId, sec);
      } else {
        for (const col of prod.sizeColumns) {
          if (!sec.sizeIdSet.has(col.sizeId)) {
            sec.sizeIdSet.add(col.sizeId);
            sec.sizeColumns.push(col);
          }
        }
      }
      for (const r of prod.rows) {
        const cellBySizeId = new Map<string, { skuId: string; whStock: number | null; whStockText?: string | null | undefined; storeStock: number | null; storeStockText?: string | null | undefined }>();
        for (const s of r.sizes) cellBySizeId.set(s.sizeId, { skuId: s.skuId, whStock: s.whStock, whStockText: s.whStockText, storeStock: s.storeStock, storeStockText: s.storeStockText });
        sec.rows.push({
          productId: prod.productId,
          productCode: prod.productCode,
          productName: prod.productName,
          colorId: r.colorId,
          colorName: r.colorName,
          fitId: r.fitId,
          fitName: r.fitName,
          cellBySizeId,
        });
      }
    }
    return [...byGroup.values()];
  }, [skuMatrix, activeCartHallId]);

  const sortBtn = (label: string, key: DispatchSortKey) => {
    const active = sortBy === key;
    return (
      <button type="button" className={'dr-th-sort' + (active ? ' active' : '')} onClick={() => { setSortBy(key); setPage(1); }}>
        {label}<span>{active ? '↓' : '↕'}</span>
      </button>
    );
  };

  const activeCartEntry = activeCartHallId ? cart[activeCartHallId] ?? null : null;
  const activeCartPieces = activeCartEntry ? entryTotalPieces(activeCartEntry) : 0;
  const matchedListData = listData && listData.hallId === hallId && listData.tab === tab && listData.days === days ? listData : null;

  return (
    <section className="dr-page">
      <div className="page-head">
        <h1>配货参考</h1>
        <div className="actions">
          {p.canWriteTransfer && (
            <button type="button" className="btn primary" onClick={() => setCartOpen(true)}>
              配货车（SKU配码）
              <span className="dr-cart-badge">
                {cartSummary.styles > 0 ? `${cartSummary.halls}店 · ${cartSummary.styles}款 ${cartSummary.pieces}件` : '0'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* 唯一一行紧凑筛选条 */}
      <div className="dr-toolbar">
        <div className="dr-store-combo" ref={comboRef}>
          <button
            type="button"
            className={'dr-store-btn' + (hallId ? ' has-store' : '')}
            onClick={() => { setStoreOpen(v => !v); setStoreSearch(''); }}
          >
            <span>{selectedStoreName ?? `全部门店（${meta?.stores.length ?? '…'} 家）`}</span>
            <span className="dr-store-arrow">▼</span>
          </button>
          {storeOpen && (
            <div className="dr-store-dropdown" role="listbox" aria-label="选择目标门店">
              <input
                type="search"
                style={{ width: '100%' }}
                placeholder="搜门店，如：舟山 / 金华 / 丁桥"
                value={storeSearch}
                onChange={e => setStoreSearch(e.target.value)}
                autoFocus
              />
              <div className="dr-store-list">
                <button type="button" className={'dr-store-opt' + (!hallId ? ' active' : '')} onClick={() => handleSelectStore(null)}>
                  <span>全部门店</span>
                  <span className="muted">{meta?.stores.length ?? 0} 家</span>
                </button>
                {filteredStores.map(s => {
                  const cnt = cart[s.hallId]?.productIds.length ?? 0;
                  return (
                    <button key={s.hallId} type="button" className={'dr-store-opt' + (hallId === s.hallId ? ' active' : '')} onClick={() => handleSelectStore(s.hallId)}>
                      <span>{s.hallName}</span>
                      {cnt > 0 && <span className="dr-success" style={{ fontSize: 11 }}>车内{cnt}款</span>}
                    </button>
                  );
                })}
                {!filteredStores.length && <div className="muted" style={{ padding: '12px 8px', textAlign: 'center' }}>无匹配门店</div>}
              </div>
            </div>
          )}
        </div>

        {hallId && <button type="button" className="btn" onClick={() => handleSelectStore(null)}>回全部门店</button>}

        <input
          type="search"
          style={{ width: 190 }}
          placeholder="搜款号 / 品名"
          value={keyword}
          onChange={e => setKeyword(e.target.value)}
        />
        <select value={categoryId} onChange={e => { setCategoryId(e.target.value); setPage(1); }}>
          <option value="">全部商品分类</option>
          {(meta?.categories ?? []).map(c => <option key={c.categoryId} value={c.categoryId}>{c.categoryName}</option>)}
        </select>
        <select value={days} onChange={e => { setDays(Number(e.target.value) as DispatchDays); setPage(1); }}>
          <option value={90}>近 90 天</option>
          <option value={30}>近 30 天</option>
          <option value={180}>近 180 天</option>
        </select>
        <label className="check">
          <input type="checkbox" checked={inStockOnly} onChange={e => { setInStockOnly(e.target.checked); setPage(1); }} />
          仅看总仓有货
        </label>
        <button type="button" className="btn" onClick={handleReset}>重置</button>
      </div>

      <div className="panel">
        <div className="dr-tabs-bar">
          <div className="dr-tabs">
            {!hallId ? (
              <>
                <button type="button" className={'dr-tab' + (tab === 'good' ? ' active' : '')} onClick={() => handleSwitchTab('good')}>
                  好货 <span className="dr-tab-cnt">{listData?.primaryCount ?? '—'}</span>
                </button>
                <button type="button" className={'dr-tab' + (tab === 'bad' ? ' active' : '')} onClick={() => handleSwitchTab('bad')}>
                  差货（压货） <span className="dr-tab-cnt">{listData?.secondaryCount ?? '—'}</span>
                </button>
              </>
            ) : (
              <>
                <button type="button" className={'dr-tab' + (tab === 'existing' ? ' active' : '')} onClick={() => handleSwitchTab('existing')}>
                  本店已有实绩 <span className="dr-tab-cnt">{listData?.primaryCount ?? '—'}</span>
                </button>
                <button type="button" className={'dr-tab' + (tab === 'unpushed' ? ' active' : '')} onClick={() => handleSwitchTab('unpushed')}>
                  本店无货无销好货 <span className="dr-tab-cnt">{listData?.secondaryCount ?? '—'}</span>
                </button>
              </>
            )}
          </div>
          <div className="dr-tip">
            {!hallId
              ? (tab === 'good'
                ? `选款只到款号（${meta?.sourceWarehouseName ?? '总仓'}现货），加进配货车后按 SKU 色码配货`
                : '仅列出最近铺货超 30 天仍压货卖不动的款，避免误杀新款')
              : (tab === 'existing'
                ? '点表头切销量 / 平均售价 / 现存排序；加进配货车后按 SKU 填配码件数'
                : `${selectedStoreName} 当前 0 库存、总仓有现货的热销款，加进配货车后按 SKU 配码`)}
          </div>
        </div>

        <div className="table-scroll" aria-busy={loading}>
          {(error || metaError) && (
            <div className="empty" role="alert">
              {error || metaError} <button type="button" className="btn" onClick={() => setReloadTick(t => t + 1)}>重试</button>
            </div>
          )}
          {!(error || metaError) && (
            <table>
              <thead>
                {!hallId && tab === 'good' && (
                  <tr>
                    <th style={{ width: 48 }}>名次</th>
                    <th>款号 / 品名</th>
                    <th className="num">库存（总仓 / 门店）</th>
                    <th className="num">{sortBtn(`近${days}天销量`, 'sold')}</th>
                    <th className="num">进价</th>
                    <th className="num">{sortBtn('平均售价', 'avgPrice')}</th>
                    <th>卖得最多的店</th>
                    <th>卖价最高的店</th>
                    <th style={{ width: 92 }}>操作</th>
                  </tr>
                )}
                {!hallId && tab === 'bad' && (
                  <tr>
                    <th style={{ width: 48 }}>名次</th>
                    <th>款号 / 品名</th>
                    <th className="num">库存（总仓 / 门店压货）</th>
                    <th className="num">近{days}天仅卖</th>
                    <th className="num">进价</th>
                    <th>最近铺货日期</th>
                    <th>压货最重的店</th>
                    <th style={{ width: 92 }}>操作</th>
                  </tr>
                )}
                {hallId && tab === 'existing' && (
                  <tr>
                    <th>款号 / 品名</th>
                    <th className="num">{sortBtn(`库存（总仓 / ${selectedStoreName}）`, 'storeStock')}</th>
                    <th className="num">{sortBtn(`${selectedStoreName}销量`, 'sold')}</th>
                    <th className="num">进价</th>
                    <th className="num">{sortBtn(`${selectedStoreName}平均售价`, 'avgPrice')}</th>
                    <th className="num">{sortBtn('比全盘均价', 'priceDiff')}</th>
                    <th style={{ width: p.canWriteTransfer ? 156 : 92 }}>操作</th>
                  </tr>
                )}
                {hallId && tab === 'unpushed' && (
                  <tr>
                    <th>款号 / 品名</th>
                    <th className="num">库存（总仓 / {selectedStoreName}）</th>
                    <th className="num">{sortBtn(`他店近${days}天销量`, 'sold')}</th>
                    <th className="num">进价</th>
                    <th className="num">全盘平均售价</th>
                    <th style={{ width: p.canWriteTransfer ? 156 : 92 }}>操作</th>
                  </tr>
                )}
              </thead>
              <tbody>
                {loading && !matchedListData && (
                  <tr><td colSpan={9} className="empty">正在读取配货参考数据…</td></tr>
                )}
                {!loading && matchedListData && matchedListData.items.length === 0 && (
                  <tr><td colSpan={9} className="empty">当前筛选条件下暂无符合的款号</td></tr>
                )}
                {matchedListData?.items.map((item, idx) => {
                  const rank = (matchedListData.page - 1) * matchedListData.pageSize + idx + 1;
                  if (!hallId && tab === 'good') {
                    return (
                      <tr key={item.productId}>
                        <td><span className={'dr-rank' + (rank <= 3 ? ' top' : '')}>{rank}</span></td>
                        <td>
                          <button type="button" className="link" onClick={() => setDrawerProductId(item.productId)}>{item.productCode}</button>
                          <div className="dr-sub">{item.productName}{item.categoryName ? ` · ${item.categoryName}` : ''}</div>
                        </td>
                        <td className="num">
                          <div>{item.whStockPartial ? <>总仓已知 <strong>{item.whStockText ?? item.whStock}</strong> 件+</> : <>总仓 <strong>{item.whStockText ?? item.whStock}</strong> 件</>}</div>
                          <div className="dr-sub">{item.allStoreStockPartial ? `门店已知 ${item.allStoreStockText ?? item.allStoreStock} 件+` : `门店共 ${item.allStoreStockText ?? item.allStoreStock} 件`}</div>
                        </td>
                        <td className="num">
                          <div><strong>{item.soldText ?? item.sold}</strong> 件</div>
                          <div className="dr-sub">{item.soldHalls} 店出单</div>
                        </td>
                        <td className="num muted">{fmtPurchasePrice(item.purchasePrice, item.purchasePriceText)}</td>
                        <td className="num"><strong>{fmtMoney(item.avgPrice, item.avgPriceText)}</strong></td>
                        <td>
                          {item.topSoldStores.length ? item.topSoldStores.map(s => (
                            <div key={s.hallId}>
                              <strong>{s.hallName}</strong> 卖{s.soldText ?? s.sold}·{s.stock === null ? <span className="muted">未知</span> : s.stock === 0 && !s.hasPosSku ? <span className="dr-danger">断货</span> : `剩${s.stockText ?? s.stock}`}
                            </div>
                          )) : <span className="muted">—</span>}
                        </td>
                        <td>
                          {item.topPriceStores.length ? item.topPriceStores.map(s => (
                            <div key={s.hallId}>
                              <strong>{s.hallName}</strong> {fmtMoney(s.avgPrice, s.avgPriceText)} <span className="muted">(卖{s.soldText ?? s.sold})</span>
                            </div>
                          )) : <span className="muted">—</span>}
                        </td>
                        <td>
                          <button type="button" className="btn ghost" style={{ color: 'var(--ca-primary-ink)' }} onClick={() => setDrawerProductId(item.productId)}>28店排行</button>
                        </td>
                      </tr>
                    );
                  }
                  if (!hallId && tab === 'bad') {
                    return (
                      <tr key={item.productId}>
                        <td><span className="dr-rank warn">{rank}</span></td>
                        <td>
                          <button type="button" className="link" onClick={() => setDrawerProductId(item.productId)}>{item.productCode}</button>
                          <div className="dr-sub">{item.productName}{item.categoryName ? ` · ${item.categoryName}` : ''}</div>
                        </td>
                        <td className="num">
                          <div>{item.whStockPartial ? `总仓已知 ${item.whStockText ?? item.whStock} 件+` : `总仓 ${item.whStockText ?? item.whStock} 件`}</div>
                          <div className="dr-danger">{item.allStoreStockPartial ? `门店已知压 ${item.allStoreStockText ?? item.allStoreStock} 件+` : `门店压 ${item.allStoreStockText ?? item.allStoreStock} 件`}</div>
                        </td>
                        <td className="num"><strong>{item.soldText ?? item.sold}</strong> 件</td>
                        <td className="num muted">{fmtPurchasePrice(item.purchasePrice, item.purchasePriceText)}</td>
                        <td>
                          {item.lastShipDate
                            ? <>{item.lastShipDate} {item.daysSinceShip !== null && <span className="badge error">{item.daysSinceShip}天前</span>}</>
                            : <span className="muted">历史结存</span>}
                        </td>
                        <td>
                          {item.topPressStores.length ? item.topPressStores.map(s => (
                            <div key={s.hallId}><strong>{s.hallName}</strong> 压{s.stock === null ? `${s.knownStockText ?? s.knownStock ?? 0}+` : (s.stockText ?? s.stock)}件（卖{s.soldText ?? s.sold}）</div>
                          )) : <span className="muted">—</span>}
                        </td>
                        <td>
                          <button type="button" className="btn ghost" style={{ color: 'var(--ca-primary-ink)' }} onClick={() => setDrawerProductId(item.productId)}>28店排行</button>
                        </td>
                      </tr>
                    );
                  }
                  if (hallId && tab === 'existing') {
                    const added = isInCart(hallId, item.productId);
                    const stStock = item.storeStock;
                    const stSold = item.storeSold ?? 0;
                    const diff = item.priceDiff;
                    const isOut = stStock === 0 && !item.storeHasPosSku && stSold > 0;
                    return (
                      <tr key={item.productId}>
                        <td>
                          <button type="button" className="link" onClick={() => setDrawerProductId(item.productId)}>{item.productCode}</button>
                          <div className="dr-sub">{item.productName}{item.categoryName ? ` · ${item.categoryName}` : ''}</div>
                        </td>
                        <td className="num">
                          <div>{item.whStockPartial ? <>总仓已知 <strong>{item.whStockText ?? item.whStock}</strong> 件+</> : <>总仓 <strong>{item.whStockText ?? item.whStock}</strong> 件</>}</div>
                          <div className={'dr-sub' + (isOut ? ' dr-danger' : '')}>
                            {selectedStoreName} {stStock === null ? '库存未知' : `${item.storeStockText ?? stStock} 件`}{isOut ? '（断货）' : ''}
                          </div>
                        </td>
                        <td className="num"><strong>{item.storeSoldText ?? stSold}</strong> 件</td>
                        <td className="num muted">{fmtPurchasePrice(item.purchasePrice, item.purchasePriceText)}</td>
                        <td className="num">
                          {item.storeAvgPrice !== null ? <strong>{fmtMoney(item.storeAvgPrice, item.storeAvgPriceText)}</strong> : <span className="muted">未售出</span>}
                        </td>
                        <td className="num">
                          {diff === null ? <span className="muted">—</span>
                            : item.priceDiffText && item.priceDiffText.startsWith('+') ? <span className="dr-success">{item.priceDiffText}</span>
                            : item.priceDiffText && item.priceDiffText.startsWith('-') ? <span className="dr-danger">{item.priceDiffText}</span>
                            : item.priceDiffText === '0' ? <span className="muted">持平</span>
                            : diff >= 15 ? <span className="dr-success">+¥{Math.round(diff)}</span>
                            : diff <= -15 ? <span className="dr-danger">-¥{Math.round(Math.abs(diff))}</span>
                            : <span className="muted">持平</span>}
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 4 }}>
                            {p.canWriteTransfer && (
                              <button
                                type="button"
                                className={'btn' + (added ? ' dr-btn-added' : '')}
                                disabled={!(item.whCanDispatch ?? item.whStock > 0) && !added}
                                onClick={() => toggleCartProduct(hallId, selectedStoreName ?? '', item.productId, item.productCode)}
                              >
                                {added ? '已加入 ✓' : '+ 配货车'}
                              </button>
                            )}
                            <button type="button" className="btn ghost" style={{ color: 'var(--ca-primary-ink)' }} onClick={() => setDrawerProductId(item.productId)}>28店</button>
                          </div>
                        </td>
                      </tr>
                    );
                  }
                  // hallId && tab === 'unpushed'
                  const added = hallId ? isInCart(hallId, item.productId) : false;
                  return (
                    <tr key={item.productId}>
                      <td>
                        <button type="button" className="link" onClick={() => setDrawerProductId(item.productId)}>{item.productCode}</button>
                        <div className="dr-sub">{item.productName}{item.categoryName ? ` · ${item.categoryName}` : ''}</div>
                      </td>
                      <td className="num">
                        <div>{item.whStockPartial ? <>总仓已知 <strong>{item.whStockText ?? item.whStock}</strong> 件+</> : <>总仓 <strong>{item.whStockText ?? item.whStock}</strong> 件</>}</div>
                        <div className="dr-sub">{selectedStoreName} 0 件</div>
                      </td>
                      <td className="num">
                        <div><strong>{item.soldText ?? item.sold}</strong> 件</div>
                        <div className="dr-sub">{item.soldHalls} 店出单</div>
                      </td>
                      <td className="num muted">{fmtPurchasePrice(item.purchasePrice, item.purchasePriceText)}</td>
                      <td className="num"><strong>{fmtMoney(item.avgPrice, item.avgPriceText)}</strong></td>
                      <td>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {p.canWriteTransfer && hallId && (
                            <button
                              type="button"
                              className={'btn' + (added ? ' dr-btn-added' : '')}
                              disabled={!(item.whCanDispatch ?? item.whStock > 0) && !added}
                              onClick={() => toggleCartProduct(hallId, selectedStoreName ?? '', item.productId, item.productCode)}
                            >
                              {added ? '已加入 ✓' : '+ 配货车'}
                            </button>
                          )}
                          <button type="button" className="btn ghost" style={{ color: 'var(--ca-primary-ink)' }} onClick={() => setDrawerProductId(item.productId)}>28店</button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {listData && (
          <div style={{ padding: '4px 12px', borderTop: '1px solid var(--ca-line)' }}>
            <Pagination
              documentNavigation
              documentNavigationLabel="配货参考分页"
              unit="款"
              pageSizes={[20, 50, 100]}
              selectLabel="每页款号数"
              page={listData.page}
              size={listData.pageSize}
              total={BigInt(listData.total)}
              busy={loading}
              change={nextPage => setPage(nextPage)}
              sizeChange={nextSize => { setPageSize(nextSize as 20 | 50 | 100); setPage(1); }}
            />
          </div>
        )}
      </div>

      {/* 抽屉 1：单款 28 家门店实绩排行 */}
      {drawerProductId && (
        <div className="dr-drawer-backdrop" onClick={e => { if (e.target === e.currentTarget) setDrawerProductId(null); }}>
          <div className="dr-drawer" role="dialog" aria-label="28店实绩排行">
            <div className="dr-drawer-head">
              <h2>{drawerData ? `${drawerData.productCode} ${drawerData.productName} · 门店排行` : '正在读取门店排行…'}</h2>
              <div className="actions">
                {p.canWriteTransfer && (
                  <button type="button" className="btn primary" style={{ height: 28, minHeight: 28 }} onClick={() => { setDrawerProductId(null); setCartOpen(true); }}>
                    去配货车配码 ({cartSummary.styles})
                  </button>
                )}
                <button type="button" className="btn" style={{ height: 28, minHeight: 28 }} onClick={() => setDrawerProductId(null)}>关闭</button>
              </div>
            </div>
            <div className="dr-drawer-body">
              {drawerLoading && !drawerData && <div className="empty">正在读取各门店销量与平均售价…</div>}
              {drawerData && (
                <>
                  <div className="dr-kpi-grid">
                    <div className="dr-kpi-box"><div className="k">{drawerData.whStockPartial ? '总仓已知剩' : '总仓剩'} / {drawerData.allStoreStockPartial ? '门店已知剩' : '门店共剩'}</div><div className="v">{drawerData.whStockText ?? drawerData.whStock}{drawerData.whStockPartial ? '+' : ''} / {drawerData.allStoreStockText ?? drawerData.allStoreStock}{drawerData.allStoreStockPartial ? '+ 件' : ' 件'}</div></div>
                    <div className="dr-kpi-box"><div className="k">近{days}天销量（出单店数）</div><div className="v">{drawerData.soldText ?? drawerData.sold} 件（{drawerData.soldHalls}店）</div></div>
                    <div className="dr-kpi-box"><div className="k">进价 / 全盘平均售价</div><div className="v">{fmtPurchasePrice(drawerData.purchasePrice, drawerData.purchasePriceText)} → {fmtMoney(drawerData.avgPrice, drawerData.avgPriceText)}</div></div>
                  </div>
                  <div className="muted" style={{ fontSize: 12 }}>点击表头「销量 / 现存 / 平均售价」排序；点「+ 配货车」加入后进配货车按 SKU 色码填件数</div>
                  <div className="table-scroll" style={{ border: '1px solid var(--ca-line)', borderRadius: 4 }}>
                    <table>
                      <thead>
                        <tr>
                          <th style={{ width: 42 }}>名次</th>
                          <th>门店</th>
                          <th className="num">
                            <button type="button" className={'dr-th-sort' + (drawerSort === 'sold' ? ' active' : '')} onClick={() => setDrawerSort('sold')}>销量 {drawerSort === 'sold' ? '↓' : '↕'}</button>
                          </th>
                          <th className="num">
                            <button type="button" className={'dr-th-sort' + (drawerSort === 'stock' ? ' active' : '')} onClick={() => setDrawerSort('stock')}>现存 {drawerSort === 'stock' ? '↓' : '↕'}</button>
                          </th>
                          <th className="num">
                            <button type="button" className={'dr-th-sort' + (drawerSort === 'price' ? ' active' : '')} onClick={() => setDrawerSort('price')}>平均售价 {drawerSort === 'price' ? '↓' : '↕'}</button>
                          </th>
                          {p.canWriteTransfer && <th style={{ width: 94 }}>配货车</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {sortedDrawerStores.map((s, i) => {
                          const added = isInCart(s.hallId, drawerData.productId);
                          return (
                            <tr key={s.hallId}>
                              <td><span className={'dr-rank' + (i < 3 ? ' top' : '')}>{i + 1}</span></td>
                              <td>
                                <strong>{s.hallName}</strong>
                                {s.stock === 0 && !s.hasPosSku && s.sold > 0 && <span className="dr-danger" style={{ marginLeft: 4 }}>断货</span>}
                              </td>
                              <td className="num"><strong>{s.soldText ?? s.sold}</strong> 件</td>
                              <td className={'num' + ((s.stock ?? s.knownStock ?? 0) >= 15 && s.sold === 0 ? ' dr-danger' : '')}>{s.stock === null ? (s.knownStock ? <span className="muted">已知 {s.knownStockText ?? s.knownStock}+ 件</span> : <span className="muted">未知</span>) : `${s.stockText ?? s.stock} 件`}</td>
                              <td className="num">{s.avgPrice !== null ? <strong>{fmtMoney(s.avgPrice, s.avgPriceText)}</strong> : <span className="muted">—</span>}</td>
                              {p.canWriteTransfer && (
                                <td>
                                  <button
                                    type="button"
                                    className={'btn' + (added ? ' dr-btn-added' : '')}
                                    disabled={!(drawerData.whCanDispatch ?? drawerData.whStock > 0) && !added}
                                    onClick={() => toggleCartProduct(s.hallId, s.hallName, drawerData.productId, drawerData.productCode)}
                                  >
                                    {added ? '已加入 ✓' : '+ 配货车'}
                                  </button>
                                </td>
                              )}
                            </tr>
                          );
                        })}
                        {!sortedDrawerStores.length && <tr><td colSpan={6} className="empty">近 {days} 天暂无门店销量或库存记录</td></tr>}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
            <div className="dr-drawer-foot">
              <span className="muted" style={{ fontSize: 12 }}>可连续把同一款加入多家门店的配货车</span>
              <button type="button" className="btn" onClick={() => setDrawerProductId(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* 抽屉 2：配货车（顶部门店标签 + 1:1 调拨单连续 SKU 配码矩阵） */}
      {cartOpen && (
        <div className="dr-drawer-backdrop" onClick={e => { if (e.target === e.currentTarget && !submittingHall) setCartOpen(false); }}>
          <div className="dr-drawer wide" role="dialog" aria-label="配货车">
            <div className="dr-drawer-head">
              <h2>配货车（按门店合单 · SKU 配码）</h2>
              <div className="actions">
                {cartHalls.length > 0 && <button type="button" className="btn ghost" disabled={!!submittingHall} onClick={clearCart}>清空</button>}
                <button type="button" className="btn" disabled={!!submittingHall} onClick={() => setCartOpen(false)}>关闭</button>
              </div>
            </div>

            {cartHalls.length > 0 && (
              <div className="dr-cart-tabs">
                {cartHalls.map(hid => {
                  const e = cart[hid]!;
                  const pcs = entryTotalPieces(e);
                  return (
                    <button
                      key={hid}
                      type="button"
                      className={'dr-cart-stab' + (hid === activeCartHallId ? ' active' : '')}
                      onClick={() => setActiveCartHallId(hid)}
                    >
                      <span>{e.hallName}</span>
                      <span className="muted" style={{ fontSize: 11 }}>{e.productIds.length}款·{pcs}件</span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="dr-drawer-body">
              {!cartHalls.length && (
                <div className="empty" style={{ padding: '60px 16px' }}>
                  配货车还是空的。<br />在「28店排行」或选定具体门店后，点「+ 配货车」即可在这里按 SKU 色码填写配货件数并合单。
                </div>
              )}

              {activeCartHallId && activeCartEntry && (
                <>
                  <div className="dr-cart-bar">
                    <div>
                      <strong style={{ fontSize: 14 }}>调入：{activeCartEntry.hallName}</strong>
                      <span className="muted" style={{ fontSize: 12, marginLeft: 8 }}>{activeCartEntry.productIds.length}款 {activeCartPieces}件</span>
                    </div>
                    <div className="actions">
                      <button
                        type="button"
                        className="btn ghost"
                        style={{ color: 'var(--ca-critical)' }}
                        disabled={!!submittingHall}
                        onClick={() => removeStoreFromCart(activeCartHallId)}
                      >
                        移除此店
                      </button>
                      <button
                        type="button"
                        className="btn primary"
                        disabled={!!submittingHall || (!activeCartEntry.pendingTransfer && (activeCartPieces <= 0 || skuLoading || !!skuError || !skuMatrix || skuMatrix.hallId !== activeCartHallId))}
                        onClick={() => void handleCreateTransferForHall(activeCartHallId)}
                      >
                        {submittingHall === activeCartHallId ? '正在生成…' : activeCartEntry.pendingTransfer ? '重试原提交' : '生成此店调拨单'}
                      </button>
                    </div>
                  </div>

                  {activeCartEntry.pendingTransfer && (
                    <div className="notice warning" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 0 }}>
                      <span>上次提交尚未收到回执，点击「重试原提交」可按原明细（{activeCartEntry.pendingTransfer.lines.length} 条规格）安全找回草稿，不会重复建单。</span>
                      <button type="button" className="btn" style={{ height: 26, minHeight: 26, flexShrink: 0 }} disabled={!!submittingHall} onClick={() => activeCartEntry.pendingTransfer && unlockPendingTransfer(activeCartHallId, activeCartEntry.pendingTransfer.requestKey)}>核对并解锁</button>
                    </div>
                  )}

                  {skuLoading && <div className="empty">正在读取总仓与该店 SKU 色码库存…</div>}
                  {skuError && <div className="empty" role="alert">{skuError}</div>}

                  {!skuLoading && !skuError && skuSections.map(sec => (
                    <div key={sec.sizeGroupId} className="dr-tc-box">
                      <table className="dr-tc-table">
                        <thead>
                          <tr>
                            <th className="left" style={{ minWidth: 168 }}>款号／商品名称</th>
                            <th className="left" style={{ width: 66 }}>颜色</th>
                            <th className="left" style={{ width: 62 }}>版型</th>
                            {sec.sizeColumns.map(col => <th key={col.sizeId}>{col.sizeName}</th>)}
                            <th style={{ width: 52 }}>小计</th>
                            <th style={{ width: 56 }}>操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(() => {
                            const rowCountByProd = new Map<string, number>();
                            for (const row of sec.rows) rowCountByProd.set(row.productId, (rowCountByProd.get(row.productId) ?? 0) + 1);
                            const seenProd = new Set<string>();
                            return sec.rows.map(r => {
                              const prodQtyMap = activeCartEntry.qtyByProduct[r.productId] ?? {};
                              let rSum = 0;
                              const rowSkuIds: string[] = [];
                              for (const col of sec.sizeColumns) {
                                const cell = r.cellBySizeId.get(col.sizeId);
                                if (cell) {
                                  rowSkuIds.push(cell.skuId);
                                  rSum += prodQtyMap[cell.skuId] ?? 0;
                                }
                              }
                              const isMultiRow = (rowCountByProd.get(r.productId) ?? 1) > 1;
                              const isFirstOfProd = !seenProd.has(r.productId);
                              seenProd.add(r.productId);
                              return (
                                <tr key={`${r.productId}-${r.colorId}-${r.fitId ?? ''}`}>
                                  <td className="left">
                                    <strong>{r.productCode}</strong>
                                    <div className="dr-sub">{r.productName}</div>
                                    {isMultiRow && isFirstOfProd && (
                                      <button
                                        type="button"
                                        className="link"
                                        style={{ fontSize: 11, color: 'var(--ca-ink-3)', marginTop: 2 }}
                                        disabled={!!submittingHall || !!activeCartEntry.pendingTransfer}
                                        onClick={() => removeProductFromCart(activeCartHallId, r.productId)}
                                      >
                                        移出整款
                                      </button>
                                    )}
                                  </td>
                                  <td className="left">{r.colorName}</td>
                                  <td className="left muted">{r.fitName ?? '—'}</td>
                                  {sec.sizeColumns.map(col => {
                                    const cell = r.cellBySizeId.get(col.sizeId);
                                    if (!cell) return <td key={col.sizeId} className="sz-cell muted">—</td>;
                                    const val = prodQtyMap[cell.skuId] ?? 0;
                                    const isOverStock = val > MAX_SKU_QTY || (val > 0 && (cell.whStock === null || val > cell.whStock));
                                    const isUnavailable = cell.whStock === null || cell.whStock <= 0;
                                    return (
                                      <td key={col.sizeId} className="sz-cell">
                                        <div className="dr-micro">仓{cell.whStock === null ? '未知' : (cell.whStockText ?? cell.whStock)}/店{cell.storeStock === null ? '未知' : (cell.storeStockText ?? cell.storeStock)}</div>
                                        <input
                                          className="dr-tc-qty"
                                          inputMode="numeric"
                                          value={val > 0 ? String(val) : ''}
                                          placeholder={isUnavailable ? '—' : ''}
                                          style={isOverStock ? { borderColor: '#dc2626', color: '#dc2626' } : undefined}
                                          disabled={(isUnavailable && val <= 0) || !!submittingHall || !!activeCartEntry.pendingTransfer}
                                          aria-label={`${r.productCode} ${r.colorName} ${col.sizeName} 配货件数`}
                                          onChange={e => setSkuQty(activeCartHallId, r.productId, cell.skuId, e.target.value)}
                                        />
                                      </td>
                                    );
                                  })}
                                  <td className="sub-cell">{rSum > 0 ? rSum : ''}</td>
                                  <td className="act-cell">
                                    {isMultiRow ? (
                                      <button
                                        type="button"
                                        className="btn ghost"
                                        style={{ height: 24, minHeight: 24, padding: '0 4px', fontSize: 12 }}
                                        disabled={rSum <= 0 || !!submittingHall || !!activeCartEntry.pendingTransfer}
                                        onClick={() => clearRowSkus(activeCartHallId, r.productId, rowSkuIds)}
                                      >
                                        清行
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        className="btn ghost"
                                        style={{ height: 24, minHeight: 24, padding: '0 4px', fontSize: 12 }}
                                        disabled={!!submittingHall || !!activeCartEntry.pendingTransfer}
                                        onClick={() => removeProductFromCart(activeCartHallId, r.productId)}
                                      >
                                        删除
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              );
                            });
                          })()}
                        </tbody>
                      </table>
                      <div className="dr-tc-foot">
                        <span>单元格上方小字为「总仓现存 / 本店现存」，留空即不发</span>
                        <strong style={{ color: 'var(--ca-ink)' }}>{activeCartEntry.productIds.length}款 {activeCartPieces}件</strong>
                      </div>
                    </div>
                  ))}

                  {skuMatrix && skuMatrix.hallId === activeCartHallId && !skuLoading && !skuError && (() => {
                    const queriedSet = new Set(skuMatrixQueriedIds);
                    const liveProdSet = new Set(skuMatrix.products.map(pr => pr.productId));
                    const liveSkuSet = new Set<string>();
                    for (const pr of skuMatrix.products) {
                      for (const row of pr.rows) {
                        for (const sz of row.sizes) liveSkuSet.add(sz.skuId);
                      }
                    }
                    // 仅针对当前矩阵已查询过的款号判定失效，避免把其他标签页并发新增的款误判为停用
                    const missingIds = activeCartEntry.productIds.filter(pid => queriedSet.has(pid) && !liveProdSet.has(pid));
                    let staleSkuCount = 0;
                    for (const pid of activeCartEntry.productIds) {
                      if (!queriedSet.has(pid) || !liveProdSet.has(pid)) continue;
                      const sm = activeCartEntry.qtyByProduct[pid];
                      if (!sm) continue;
                      for (const [sid, qty] of Object.entries(sm)) {
                        if (qty > 0 && !liveSkuSet.has(sid)) staleSkuCount++;
                      }
                    }
                    if (!missingIds.length && staleSkuCount === 0) return null;
                    return (
                      <div className="dr-cart-bar" style={{ marginTop: 10 }}>
                        <span className="muted" style={{ fontSize: 12 }}>
                          检测到{missingIds.length > 0 ? ` ${missingIds.length} 款已停用商品` : ''}{missingIds.length > 0 && staleSkuCount > 0 ? '及' : ''}{staleSkuCount > 0 ? ` ${staleSkuCount} 条已停用规格` : ''}，请先清理后再生成调拨单
                        </span>
                        <button
                          type="button"
                          className="btn ghost"
                          style={{ height: 26, minHeight: 26, fontSize: 12 }}
                          disabled={!!submittingHall || !!activeCartEntry.pendingTransfer}
                          onClick={() => {
                            const dropProd = new Set(missingIds);
                            const queriedSet = new Set(skuMatrixQueriedIds);
                            mutateCartHall(activeCartHallId, cur => {
                              if (!cur || cur.pendingTransfer) return cur;
                              const nextIds = cur.productIds.filter(pid => !dropProd.has(pid));
                              const nextQty: Record<string, Record<string, number>> = {};
                              for (const pid of nextIds) {
                                const sm = cur.qtyByProduct[pid];
                                if (!sm) continue;
                                // 仅清理当前矩阵已覆盖的款号，避免误删其他标签页并发新增款的有效数量
                                if (!queriedSet.has(pid)) {
                                  nextQty[pid] = sm;
                                  continue;
                                }
                                const cleaned: Record<string, number> = {};
                                for (const [sid, q] of Object.entries(sm)) {
                                  if (liveSkuSet.has(sid) && q > 0) cleaned[sid] = q;
                                }
                                if (Object.keys(cleaned).length > 0) nextQty[pid] = cleaned;
                              }
                              if (nextIds.length === 0) return null;
                              return { ...cur, productIds: nextIds, qtyByProduct: nextQty };
                            });
                          }}
                        >
                          清理失效项
                        </button>
                      </div>
                    );
                  })()}
                </>
              )}
            </div>

            <div className="dr-drawer-foot">
              <span className="muted" style={{ fontSize: 12 }}>
                {cartSummary.styles > 0 ? `配货车共 ${cartSummary.halls} 家店 · ${cartSummary.styles} 款 · ${cartSummary.pieces} 件` : '配货车为空'}
              </span>
              <button type="button" className="btn" disabled={!!submittingHall} onClick={() => setCartOpen(false)}>继续挑货</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
