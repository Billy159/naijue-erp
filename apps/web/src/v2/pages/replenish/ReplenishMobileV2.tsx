import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Input, Message, Tabs } from '@arco-design/web-react';
import type {
  ReplenishmentOrderSummaryDto,
  ReplenishmentProductStockDto,
  ReplenishmentPublicLineDto,
  ReplenishmentPublicOrderDetailDto,
  ReplenishmentStoreOption,
  ReplenishmentTrackingResultDto,
} from '../../../../../../packages/application/src/replenishment-contracts.ts';
import { decodeBarcodeFromRgba } from '../../../products/barcode-decoder.ts';
import { createPublicReplenishmentClient, ReplenishmentHttpError, type PublicReplenishmentClient } from '../../../replenishment/http-client.ts';
import { formatBeijingTime } from '../../../replenishment/print-a4.ts';
import { UiButton, UiModal } from '../../ui/controls.tsx';
import { UiAlertBar } from '../../ui/Drawer.tsx';
import { UiFilterInput } from '../../ui/filters.tsx';
import { UiCellLink, UiStatusTag } from '../../ui/list.tsx';
import {
  buildOrderedStoreChoices,
  loadMobilePendingCreate,
  mobilePendingTokenScope,
  removeMobilePendingCreate,
  saveMobilePendingCreate,
  shouldClearMobilePendingSubmit,
  type MobileCartItem as CartItem,
} from './model.ts';

interface WithdrawConfirmTarget { readonly id: string; readonly number: string; readonly hallId: string; readonly isRetry?: boolean; }
interface SearchCacheEntry { readonly items: readonly ReplenishmentProductStockDto[]; readonly complete: boolean; readonly ts: number; }

const LS_HALL = 'naijue.replenish.public.hallId', LS_AUTHOR = 'naijue.replenish.public.author';
const COOKIE_HALL = 'nj_replenish_pub_hall', COOKIE_AUTHOR = 'nj_replenish_pub_author', COOKIE_MAX_AGE_SEC = 365 * 24 * 3600;
const LS_RETRY_PREFIX = 'naijue.replenish.public.retry.';
const SEARCH_CACHE_TTL_MS = 45_000, SEARCH_PAGE_LIMIT = 10;

function readCookieValue(name: string): string {
  try {
    const prefix = `${name}=`;
    for (const part of document.cookie.split(';')) { const t = part.trim(); if (t.startsWith(prefix)) return decodeURIComponent(t.slice(prefix.length)); }
  } catch {}
  return '';
}
function writeCookieValue(name: string, value: string) {
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = value ? `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${COOKIE_MAX_AGE_SEC}; SameSite=Lax${secure}` : `${name}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  } catch {}
}
function readMobilePref(lsKey: string, cookieName: string): string {
  let lsVal = '';
  try { lsVal = localStorage.getItem(lsKey) ?? ''; } catch {}
  if (lsVal) { if (readCookieValue(cookieName) !== lsVal) writeCookieValue(cookieName, lsVal); return lsVal; }
  const ckVal = readCookieValue(cookieName);
  if (ckVal) { try { localStorage.setItem(lsKey, ckVal); } catch {} return ckVal; }
  return '';
}
function writeMobilePref(lsKey: string, cookieName: string, value: string) {
  try { if (value) localStorage.setItem(lsKey, value); else localStorage.removeItem(lsKey); } catch {}
  writeCookieValue(cookieName, value);
}

const colorKeyOf = (c: { readonly colorName: string; readonly fitName: string | null }) => `${c.colorName}|${c.fitName ?? ''}`;
const colorLabelOf = (c: { readonly colorName: string; readonly fitName: string | null }) => {
  const sf = c.fitName ? c.fitName.split('（')[0]!.trim() : '';
  return sf && sf !== '均码' && sf !== '标准' ? `${c.colorName}/${sf}` : c.colorName;
};

const newMobileSubmitKey = () => `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

function readMobileRetries(): WithdrawConfirmTarget[] {
  const out: WithdrawConfirmTarget[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(LS_RETRY_PREFIX)) continue;
      const raw = JSON.parse(localStorage.getItem(k) ?? 'null');
      if (raw && typeof raw.id === 'string' && typeof raw.number === 'string' && typeof raw.hallId === 'string') {
        out.push({ id: raw.id, number: raw.number, hallId: raw.hallId });
      }
    }
  } catch {}
  return out;
}

function groupDetailLines(lines: readonly ReplenishmentPublicLineDto[]) {
  const m = new Map<string, { code: string; name: string; color: string; pairs: string[]; total: number }>();
  for (const l of lines) {
    const color = colorLabelOf(l);
    const k = `${l.productId}|${color}`;
    if (!m.has(k)) m.set(k, { code: l.productCode, name: l.productName, color, pairs: [], total: 0 });
    const row = m.get(k)!;
    row.pairs.push(`${l.sizeName}×${l.quantity}`);
    row.total += l.quantity;
  }
  return [...m.values()];
}

export function ReplenishMobileV2({ token, client: providedClient }: { readonly token?: string; readonly client?: PublicReplenishmentClient }) {
  const client = useMemo(() => providedClient ?? createPublicReplenishmentClient(token ?? ''), [providedClient, token]);
  const tokenScope = useMemo(() => mobilePendingTokenScope(token), [token]);
  const savedPending = useRef(loadMobilePendingCreate(tokenScope)).current;
  const [subTab, setSubTab] = useState<'form' | 'list'>('form');
  const [stores, setStores] = useState<readonly ReplenishmentStoreOption[]>([]);
  const [hallId, setHallId] = useState(() => savedPending?.hallId ?? readMobilePref(LS_HALL, COOKIE_HALL));
  const [authorName, setAuthorName] = useState(() => savedPending?.authorName ?? readMobilePref(LS_AUTHOR, COOKIE_AUTHOR));
  const [note, setNote] = useState(() => savedPending?.note ?? '');
  const [search, setSearch] = useState('');
  const [suggestions, setSuggestions] = useState<readonly ReplenishmentProductStockDto[]>([]);
  const [activeProduct, setActiveProduct] = useState<ReplenishmentProductStockDto | null>(null);
  const [activeColor, setActiveColor] = useState('');
  const [cart, setCart] = useState<Record<string, CartItem>>(() => savedPending?.cart ?? {});
  const [orders, setOrders] = useState<readonly ReplenishmentOrderSummaryDto[]>([]);
  const [tracksByNo, setTracksByNo] = useState<Record<string, ReplenishmentTrackingResultDto>>({});
  const [busy, setBusy] = useState(false);
  const [pendingSubmit, setPendingSubmit] = useState(() => Boolean(savedPending));
  const [linkError, setLinkError] = useState('');
  const [ordersErr, setOrdersErr] = useState('');
  const [scanning, setScanning] = useState(false);
  const [cameraFallbackHint, setCameraFallbackHint] = useState('');
  const [retryWithdraws, setRetryWithdraws] = useState<readonly WithdrawConfirmTarget[]>(readMobileRetries);
  const [listTick, setListTick] = useState(0);
  const [withdrawConfirm, setWithdrawConfirm] = useState<WithdrawConfirmTarget | null>(null);
  const [abandonConfirmOpen, setAbandonConfirmOpen] = useState(false);
  const [expandedOrders, setExpandedOrders] = useState<ReadonlySet<string>>(() => new Set());
  const [detailById, setDetailById] = useState<Record<string, ReplenishmentPublicOrderDetailDto>>({});
  const [detailLoadingIds, setDetailLoadingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [detailErrById, setDetailErrById] = useState<Record<string, string>>({});

  const formLocked = busy || pendingSubmit;
  const hallIdRef = useRef(hallId);
  hallIdRef.current = hallId;
  const searchRowRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scanFileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | undefined>(undefined);
  const scanSeqRef = useRef(0);
  const timerRef = useRef<number | undefined>(undefined);
  const searchSeqRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchCacheRef = useRef<Map<string, SearchCacheEntry>>(new Map());
  const submitKey = useRef(savedPending?.key ?? newMobileSubmitKey());

  const orderedStores = useMemo(() => buildOrderedStoreChoices(stores, null), [stores]);
  const storeById = useMemo(() => new Map(stores.map(s => [s.hallId, s])), [stores]);
  const activeStoreStaff = useMemo(() => storeById.get(hallId)?.staffNames ?? [], [storeById, hallId]);
  const staffOptions = useMemo(() => {
    const trimmed = authorName.trim();
    if (trimmed && !activeStoreStaff.includes(trimmed)) return [trimmed, ...activeStoreStaff];
    return activeStoreStaff;
  }, [activeStoreStaff, authorName]);

  const showToast = useCallback((m: string, kind: 'info' | 'success' | 'warning' = 'info') => {
    if (kind === 'success') Message.success({ content: m, duration: 2800 });
    else if (kind === 'warning') Message.warning({ content: m, duration: 3200 });
    else Message.info({ content: m, duration: 2800 });
  }, []);

  const stopCamera = useCallback(() => {
    scanSeqRef.current++;
    window.clearInterval(scanTimerRef.current);
    scanTimerRef.current = undefined;
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
    setScanning(false);
    setCameraFallbackHint('');
  }, []);

  useEffect(() => {
    document.title = '杰威亚补货表';
    void client.listStores().then(r => {
      setStores(r.stores);
      if (!savedPending) {
        const sorted = buildOrderedStoreChoices(r.stores, null);
        const prev = hallIdRef.current;
        const resolved = prev && r.stores.some(s => s.hallId === prev) ? prev : (sorted[0]?.value ?? r.stores[0]?.hallId ?? '');
        const staff = r.stores.find(s => s.hallId === resolved)?.staffNames ?? [];
        setHallId(resolved);
        if (staff.length > 0) {
          setAuthorName(cur => (cur && staff.includes(cur) ? cur : ''));
        }
      }
    }, e => setLinkError(e instanceof Error ? e.message : '补货表链接无效'));
    return () => {
      stopCamera();
      window.clearTimeout(timerRef.current);
      searchAbortRef.current?.abort();
      searchSeqRef.current++;
    };
  }, [client, stopCamera, savedPending]);

  useEffect(() => {
    if (!suggestions.length) return;
    const handleOutside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && searchRowRef.current?.contains(target)) return;
      setSuggestions([]);
    };
    document.addEventListener('pointerdown', handleOutside);
    document.addEventListener('mousedown', handleOutside);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      document.removeEventListener('mousedown', handleOutside);
    };
  }, [suggestions.length]);

  useEffect(() => {
    if (!hallId) return;
    let cancelled = false;
    setOrders([]);
    setOrdersErr('');
    setExpandedOrders(new Set());
    setDetailById({});
    setDetailErrById({});
    writeMobilePref(LS_HALL, COOKIE_HALL, hallId);
    void client.listOrders(hallId).then(
      r => { if (!cancelled) setOrders(r.items); },
      e => { if (!cancelled) setOrdersErr(e instanceof Error ? e.message : '加载本店进度失败'); },
    );
    return () => { cancelled = true; };
  }, [hallId, subTab, listTick, client]);

  useEffect(() => { if (!pendingSubmit) submitKey.current = newMobileSubmitKey(); }, [hallId, authorName, note, cart, pendingSubmit]);
  useEffect(() => { writeMobilePref(LS_AUTHOR, COOKIE_AUTHOR, authorName); }, [authorName]);
  useEffect(() => {
    if (subTab !== 'list') return;
    for (const o of orders) {
      if (o.status === 'COMPLETED') {
        for (const tk of o.trackings) {
          if (!tracksByNo[tk.no]) {
            void client.queryTracking(tk.no).then(r => setTracksByNo(old => ({ ...old, [tk.no]: r })), () => {});
          }
        }
      }
    }
  }, [subTab, orders, client]);

  const handleHallChange = (nextHallId: string) => {
    if (formLocked) return;
    setHallId(nextHallId);
    const nextStaff = storeById.get(nextHallId)?.staffNames ?? [];
    if (nextStaff.length > 0) {
      setAuthorName(cur => (cur && nextStaff.includes(cur) ? cur : ''));
    }
  };

  const onSearch = (v: string) => {
    if (formLocked) return;
    setSearch(v);
    window.clearTimeout(timerRef.current);
    searchAbortRef.current?.abort();
    const seq = ++searchSeqRef.current;
    const q = v.trim();
    if (!q) { setSuggestions([]); return; }

    const key = q.toUpperCase();
    const now = Date.now();
    const cache = searchCacheRef.current;
    const exact = cache.get(key);
    if (exact && now - exact.ts < SEARCH_CACHE_TTL_MS) {
      setSuggestions(exact.items);
      return;
    }

    // Check longest cached prefix for instant 0ms optimistic preview, while still letting the fast server query reconcile exact barcode matches
    for (let len = key.length - 1; len >= 1; len--) {
      const hit = cache.get(key.slice(0, len));
      if (!hit || now - hit.ts >= SEARCH_CACHE_TTL_MS) continue;
      const narrowed = hit.items.filter(pr => pr.productCode.toUpperCase().includes(key) || pr.productName.toUpperCase().includes(key));
      if (narrowed.length > 0) setSuggestions(narrowed);
      break;
    }

    timerRef.current = window.setTimeout(() => {
      const ctrl = new AbortController();
      searchAbortRef.current = ctrl;
      void client.searchProductStock(q, ctrl.signal).then(r => {
        if (searchSeqRef.current !== seq || ctrl.signal.aborted) return;
        if (cache.size >= 120) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(key, { items: r.items, complete: r.items.length < SEARCH_PAGE_LIMIT, ts: Date.now() });
        setSuggestions(r.items);
      }, () => {});
    }, 40);
  };

  const pickProd = useCallback((pr: ReplenishmentProductStockDto) => {
    window.clearTimeout(timerRef.current);
    searchAbortRef.current?.abort();
    searchSeqRef.current++;
    setActiveProduct(pr);
    setActiveColor(pr.colors[0] ? colorKeyOf(pr.colors[0]) : '');
    setSearch(pr.productCode);
    setSuggestions([]);
  }, []);

  const handleDecodedBarcode = useCallback(async (raw: string) => {
    const code = raw.trim();
    if (!code) return;
    stopCamera();
    try {
      const r = await client.searchProductStock(code);
      if (r.items[0]) {
        pickProd(r.items[0]);
        showToast(`已识别 ${r.items[0].productCode}`, 'success');
      } else {
        setSearch(code);
        showToast(`已扫出条码 ${code}，未匹配到启用款号`, 'warning');
      }
    } catch {
      showToast(`已扫出条码 ${code}，查询商品失败请重试`, 'warning');
    }
  }, [client, pickProd, showToast, stopCamera]);

  const decodeBarcodeFromPhotoFile = async (file: File | undefined) => {
    if (!file) return;
    showToast('正在识别吊牌条码…', 'info');
    try {
      const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no-canvas');
      const drawScaled = (src: CanvasImageSource, sw: number, sh: number) => {
        const sc = Math.min(1, 1400 / Math.max(sw, sh)), w = Math.max(1, Math.round(sw * sc)), h = Math.max(1, Math.round(sh * sc));
        canvas.width = w; canvas.height = h; ctx.drawImage(src, 0, 0, w, h);
        return { w, h };
      };
      let dims: { w: number; h: number };
      if (typeof createImageBitmap === 'function') {
        const bm = await createImageBitmap(file);
        try { dims = drawScaled(bm, bm.width, bm.height); } finally { bm.close(); }
      } else {
        const url = URL.createObjectURL(file);
        try {
          const img = await new Promise<HTMLImageElement>((res, rej) => { const el = new Image(); el.onload = () => res(el); el.onerror = rej; el.src = url; });
          dims = drawScaled(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
        } finally { URL.revokeObjectURL(url); }
      }
      const hit = decodeBarcodeFromRgba(ctx.getImageData(0, 0, dims.w, dims.h).data, dims.w, dims.h, true);
      if (hit) await handleDecodedBarcode(hit);
      else showToast('未识别出条码，请凑近拍清吊牌条码或直接输货号', 'warning');
    } catch { showToast('条码图片读取失败，请重试或直接输货号', 'warning'); }
  };

  const startScan = async () => {
    if (formLocked) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraFallbackHint('当前环境不支持实时取景，可直接点下方「拍吊牌照片识别」');
      setScanning(true);
      return;
    }
    const BD = (window as unknown as { BarcodeDetector?: new (o?: { formats?: string[] }) => { detect(s: HTMLVideoElement): Promise<{ rawValue?: string }[]> } }).BarcodeDetector;
    const mySeq = ++scanSeqRef.current;
    setCameraFallbackHint('');
    setScanning(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      if (scanSeqRef.current !== mySeq) { stream.getTracks().forEach(t => t.stop()); return; }
      streamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
      if (scanSeqRef.current !== mySeq) { stream.getTracks().forEach(t => t.stop()); if (streamRef.current === stream) streamRef.current = null; return; }
      const nativeDet = BD ? new BD({ formats: ['code_128', 'ean_13', 'ean_8', 'code_39', 'qr_code'] }) : null;
      const scanCanvas = document.createElement('canvas');
      const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
      let busyFrame = false;
      scanTimerRef.current = window.setInterval(async () => {
        if (busyFrame || scanSeqRef.current !== mySeq || !videoRef.current || videoRef.current.readyState < 2) return;
        busyFrame = true;
        try {
          let raw: string | null = null;
          if (nativeDet) { try { raw = (await nativeDet.detect(videoRef.current))[0]?.rawValue?.trim() || null; } catch {} }
          if (!raw && scanCtx && videoRef.current.videoWidth > 0 && videoRef.current.videoHeight > 0) {
            const vw = videoRef.current.videoWidth;
            const vh = videoRef.current.videoHeight;
            const sx = Math.floor(vw * 0.08);
            const sw = Math.floor(vw * 0.84);
            const sy = Math.floor(vh * 0.28);
            const sh = Math.floor(vh * 0.44);
            const cw = Math.min(960, sw);
            const ch = Math.max(1, Math.round((sh * cw) / sw));
            scanCanvas.width = cw;
            scanCanvas.height = ch;
            scanCtx.drawImage(videoRef.current, sx, sy, sw, sh, 0, 0, cw, ch);
            raw = decodeBarcodeFromRgba(scanCtx.getImageData(0, 0, cw, ch).data, cw, ch, false);
          }
          if (scanSeqRef.current === mySeq && raw) await handleDecodedBarcode(raw);
        } catch {} finally { busyFrame = false; }
      }, 240);
    } catch {
      streamRef.current?.getTracks().forEach(t => t.stop());
      streamRef.current = null;
      setCameraFallbackHint('未能开启实时摄像头，请检查微信相机权限，或直接点下方「拍吊牌照片识别」');
    }
  };

  const tap = (pr: ReplenishmentProductStockDto, color: string, sz: { skuId: string; sizeName: string; stock: string | null }, delta: number) => {
    if (formLocked) return;
    setCart(old => {
      const next = Math.min(9999, Math.max(0, (old[sz.skuId]?.quantity ?? 0) + delta));
      const c = { ...old };
      if (!next) delete c[sz.skuId];
      else c[sz.skuId] = { skuId: sz.skuId, productCode: pr.productCode, productName: pr.productName, colorName: color, sizeName: sz.sizeName, quantity: next, stockRef: sz.stock };
      return c;
    });
  };

  const abandonPendingSubmit = () => {
    removeMobilePendingCreate(tokenScope, submitKey.current);
    setPendingSubmit(false);
    setAbandonConfirmOpen(false);
    submitKey.current = newMobileSubmitKey();
    showToast('已放弃待提交草稿，现可重新编辑提交', 'info');
  };

  const submit = async () => {
    const items = Object.values(cart).map(i => ({ skuId: i.skuId, quantity: i.quantity }));
    if (!hallId) { showToast('请选择所属门店', 'warning'); return; }
    if (!items.length && !note.trim()) { showToast('请先轻点尺码选货或填写备注', 'warning'); return; }
    setBusy(true);
    setPendingSubmit(true);
    const reqKey = submitKey.current;
    saveMobilePendingCreate(tokenScope, { key: reqKey, hallId, authorName, note, cart });
    try {
      const r = await client.createOrder({ hallId, authorName, note, clientRequestKey: reqKey, items });
      removeMobilePendingCreate(tokenScope, reqKey);
      setPendingSubmit(false);
      submitKey.current = newMobileSubmitKey();
      setCart({});
      setNote('');
      setActiveProduct(null);
      setSearch('');
      setSubTab('list');
      const bufMins = Math.max(0, Math.round((new Date(r.order.printReadyAt).getTime() - new Date(r.order.createdAt).getTime()) / 60000));
      showToast(
        r.order.status === 'WITHDRAWN'
          ? `原补货单 ${r.order.number} 已创建并已撤回`
          : r.order.canWithdraw && bufMins > 0
            ? `已提交 ${r.order.number}（${bufMins} 分钟内可撤回）`
            : `已提交 ${r.order.number}`,
        'success',
      );
      setListTick(v => v + 1);
    } catch (e) {
      if (shouldClearMobilePendingSubmit(e)) {
        removeMobilePendingCreate(tokenScope, reqKey);
        setPendingSubmit(false);
        submitKey.current = newMobileSubmitKey();
      }
      showToast(e instanceof Error ? e.message : '提交失败，请重试确认', 'warning');
    } finally {
      setBusy(false);
    }
  };

  const executeWithdraw = async (target: WithdrawConfirmTarget) => {
    if (formLocked) return;
    setWithdrawConfirm(null);
    setBusy(true);
    try { localStorage.setItem(`${LS_RETRY_PREFIX}${target.id}`, JSON.stringify({ id: target.id, number: target.number, hallId: target.hallId })); } catch {}
    setRetryWithdraws(readMobileRetries());
    try {
      const r = await client.withdrawOrder(target.id, target.hallId);
      const next: Record<string, CartItem> = {};
      for (const l of r.order.lines) next[l.skuId] = { skuId: l.skuId, productCode: l.productCode, productName: l.productName, colorName: colorLabelOf(l), sizeName: l.sizeName, quantity: l.quantity, stockRef: l.sourceStock ?? null };
      try { localStorage.removeItem(`${LS_RETRY_PREFIX}${target.id}`); } catch {}
      setRetryWithdraws(readMobileRetries());
      setHallId(r.order.hallId);
      setAuthorName(r.order.authorName === '未填写' ? '' : r.order.authorName);
      setCart(next);
      setNote(r.order.note);
      setSubTab('form');
      showToast(`已撤回 ${r.order.number}，原单明细已带回填单页`, 'success');
      setListTick(v => v + 1);
    } catch (e) {
      if (e instanceof ReplenishmentHttpError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) {
        try { localStorage.removeItem(`${LS_RETRY_PREFIX}${target.id}`); } catch {}
        setRetryWithdraws(readMobileRetries());
        setListTick(v => v + 1);
      }
      showToast(e instanceof Error ? e.message : '撤回失败，可点上方「重试恢复」找回原单', 'warning');
    } finally {
      setBusy(false);
    }
  };

  const loadOrderDetail = async (order: ReplenishmentOrderSummaryDto) => {
    const id = order.id;
    if (detailLoadingIds.has(id)) return;
    setDetailLoadingIds(prev => new Set(prev).add(id));
    setDetailErrById(prev => { const n = { ...prev }; delete n[id]; return n; });
    try {
      const res = await client.getOrderDetail(id, order.hallId);
      setDetailById(prev => ({ ...prev, [id]: res.order }));
    } catch (e) {
      setDetailErrById(prev => ({ ...prev, [id]: e instanceof Error ? e.message : '明细加载失败' }));
    } finally {
      setDetailLoadingIds(prev => { const n = new Set(prev); n.delete(id); return n; });
    }
  };

  const toggleOrderDetail = async (order: ReplenishmentOrderSummaryDto) => {
    const id = order.id;
    if (expandedOrders.has(id)) {
      setExpandedOrders(prev => { const n = new Set(prev); n.delete(id); return n; });
      return;
    }
    setExpandedOrders(prev => new Set(prev).add(id));
    if (!detailById[id]) await loadOrderDetail(order);
  };

  if (linkError) {
    return (
      <div className="nj-theme mrp-empty-page">
        <div className="mrp-empty-card">
          <div className="mrp-empty-title">杰威亚补货表链接不可用</div>
          <div className="mrp-empty-desc">{linkError}</div>
        </div>
      </div>
    );
  }

  const cartList = Object.values(cart);
  const totalQty = cartList.reduce((a, b) => a + b.quantity, 0);
  const styleCount = new Set(cartList.map(i => i.productCode)).size;
  const pendingCount = orders.filter(o => o.status === 'PENDING').length;
  const hasDraft = cartList.length > 0 || note.trim().length > 0;
  const groupedCart = (() => {
    const m = new Map<string, { code: string; color: string; pairs: string[]; total: number; skuIds: string[] }>();
    for (const it of cartList) {
      const k = `${it.productCode}|${it.colorName}`;
      if (!m.has(k)) m.set(k, { code: it.productCode, color: it.colorName, pairs: [], total: 0, skuIds: [] });
      const r = m.get(k)!;
      r.pairs.push(`${it.sizeName}×${it.quantity}`);
      r.total += it.quantity;
      r.skuIds.push(it.skuId);
    }
    return [...m.values()];
  })();
  const colorObj = activeProduct?.colors.find(c => colorKeyOf(c) === activeColor) ?? activeProduct?.colors[0] ?? null;
  const hasOver = colorObj ? colorObj.sizes.some(sz => {
    const q = cart[sz.skuId]?.quantity ?? 0;
    return q > 0 && sz.stock !== null && BigInt(q) > BigInt(sz.stock);
  }) : false;

  const handleRetryBannerClick = (rw: WithdrawConfirmTarget) => {
    if (busy) return;
    if (hasDraft) setWithdrawConfirm({ ...rw, isRetry: true });
    else void executeWithdraw(rw);
  };

  const retryBanners = retryWithdraws.map(rw => (
    <UiAlertBar key={rw.id} tone="warning" label="待恢复" actions={<UiButton disabled={busy} onClick={() => handleRetryBannerClick(rw)}>重试恢复</UiButton>}>
      刚才撤回 {rw.number} 未收到确认，点右侧可安全找回原单。
    </UiAlertBar>
  ));

  const missingPendingStore = Boolean(pendingSubmit && hallId && !orderedStores.some(c => c.value === hallId));
  const useFreeTextStaff = stores.length > 0 && activeStoreStaff.length === 0;

  return (
    <div className="nj-theme mrp-shell">
      <div className="mrp-header">
        <div className="mrp-title">杰威亚补货表</div>
        <Tabs
          className="mrp-tabs"
          type="line"
          activeTab={subTab}
          onChange={key => { if (!busy) setSubTab(key as 'form' | 'list'); }}
        >
          <Tabs.TabPane key="form" title="填补货单" />
          <Tabs.TabPane
            key="list"
            title={(
              <span className="mrp-tab-title">
                <span>本店进度</span>
                {pendingCount > 0 ? <span className="mrp-tab-badge">{pendingCount}</span> : null}
              </span>
            )}
          />
        </Tabs>
      </div>

      {scanning ? (
        <div className="mrp-scan-overlay">
          {!cameraFallbackHint ? (
            <div className="mrp-scan-viewport">
              <video ref={videoRef} playsInline muted className="mrp-scan-video" />
              <div aria-hidden="true" className="mrp-scan-frame" />
            </div>
          ) : (
            <div className="mrp-scan-fallback">{cameraFallbackHint}</div>
          )}
          <div className="mrp-scan-tip">
            {cameraFallbackHint ? '支持拍一张清晰的吊牌条码照本地识别' : '将吊牌一维条码对准蓝框'}
          </div>
          <div className="mrp-scan-actions">
            <input
              ref={scanFileInputRef}
              className="mrp-hidden-input"
              type="file"
              accept="image/*"
              capture="environment"
              onChange={e => {
                const f = e.target.files?.[0];
                e.target.value = '';
                void decodeBarcodeFromPhotoFile(f);
              }}
            />
            <UiButton type="primary" onClick={() => scanFileInputRef.current?.click()}>拍吊牌照片识别</UiButton>
            <UiButton onClick={stopCamera}>关闭</UiButton>
          </div>
        </div>
      ) : null}

      <UiModal
        visible={withdrawConfirm !== null}
        className="mrp-modal"
        width={340}
        title={withdrawConfirm?.isRetry ? '确认重试恢复原单？' : '确认撤回补货单？'}
        onCancel={() => setWithdrawConfirm(null)}
        footer={(
          <>
            <UiButton onClick={() => setWithdrawConfirm(null)}>{withdrawConfirm?.isRetry ? '暂不恢复' : '先不撤回'}</UiButton>
            <UiButton type="primary" status="danger" onClick={() => { if (withdrawConfirm) void executeWithdraw(withdrawConfirm); }}>
              {withdrawConfirm?.isRetry ? '确认恢复并覆盖' : hasDraft ? '确认撤回并覆盖' : '确认撤回'}
            </UiButton>
          </>
        )}
      >
        {withdrawConfirm ? (
          <div className="mrp-modal-stack">
            <p className="mrp-modal-copy">
              {withdrawConfirm.isRetry
                ? <>继续恢复 <strong className="mrp-search-code">{withdrawConfirm.number}</strong> 的原单明细将覆盖当前填单页草稿，确认继续吗？</>
                : <>撤回 <strong className="mrp-search-code">{withdrawConfirm.number}</strong> 后，原单将被删除，已填货品与备注会自动带回填单页方便修改重提。</>}
            </p>
            {hasDraft ? (
              <UiAlertBar tone="danger" label="注意">
                当前填单页还有未提交的内容（{totalQty > 0 ? `共 ${totalQty} 件` : '含备注'}），继续操作将覆盖当前草稿。
              </UiAlertBar>
            ) : null}
          </div>
        ) : null}
      </UiModal>

      <UiModal
        visible={abandonConfirmOpen}
        className="mrp-modal"
        width={340}
        title="确认放弃待提交草稿？"
        onCancel={() => setAbandonConfirmOpen(false)}
        footer={(
          <>
            <UiButton onClick={() => setAbandonConfirmOpen(false)}>先不放弃</UiButton>
            <UiButton type="primary" status="danger" onClick={abandonPendingSubmit}>确认放弃</UiButton>
          </>
        )}
      >
        <div className="mrp-modal-stack">
          <p className="mrp-modal-copy">
            放弃后将解除表单锁定并换发新的提交编号，当前已选商品和备注仍会保留在页面中，方便重新核对提交。
          </p>
          <UiAlertBar tone="warning" label="提醒">
            请先到「本店进度」确认刚才没有下单成功，避免重复提交补货单。
          </UiAlertBar>
        </div>
      </UiModal>

      {subTab === 'form' ? (
        <>
          <div className="mrp-body">
            {retryBanners}
            {pendingSubmit && !busy ? (
              <UiAlertBar
                tone="warning"
                label="待确认"
                actions={<UiButton disabled={busy} onClick={() => setAbandonConfirmOpen(true)}>放弃待提交草稿</UiButton>}
              >
                上次提交没收到服务器回复，已锁住当前内容防止重复下单；请直接点底部「重试确认提交」核实结果。
              </UiAlertBar>
            ) : null}
            <div className="mrp-card">
              <div className="mrp-grid-2">
                <div className="mrp-field">
                  <label className="mrp-field-label" htmlFor="mrp-store-select">门店 <em className="mrp-req">*</em></label>
                  <div className="mrp-native-select-wrap">
                    <select
                      id="mrp-store-select"
                      aria-label="选择所属门店"
                      className={`mrp-native-select${!hallId ? ' is-placeholder' : ''}`}
                      disabled={formLocked || !orderedStores.length}
                      value={hallId}
                      onChange={e => handleHallChange(e.target.value)}
                    >
                      {!orderedStores.length ? (
                        missingPendingStore ? <option value={hallId}>原提交门店</option> : <option value="">加载门店中…</option>
                      ) : (
                        <>
                          {missingPendingStore ? <option value={hallId}>原提交门店</option> : null}
                          {orderedStores.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                        </>
                      )}
                    </select>
                  </div>
                </div>
                <div className="mrp-field">
                  <label className="mrp-field-label" htmlFor="mrp-staff-select">营业员（选填）</label>
                  <div className="mrp-native-select-wrap">
                    {useFreeTextStaff ? (
                      <UiFilterInput
                        id="mrp-staff-select"
                        aria-label="营业员（选填）"
                        disabled={formLocked}
                        allowClear
                        value={authorName}
                        onChange={setAuthorName}
                        placeholder="输入姓名（选填）"
                      />
                    ) : (
                      <select
                        id="mrp-staff-select"
                        aria-label="营业员（选填）"
                        className={`mrp-native-select${!authorName ? ' is-placeholder' : ''}`}
                        disabled={formLocked}
                        value={authorName}
                        onChange={e => setAuthorName(e.target.value)}
                      >
                        <option value="">{staffOptions.length ? '不选（选填）' : '暂无关联营业员'}</option>
                        {staffOptions.map(name => <option key={name} value={name}>{name}</option>)}
                      </select>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="mrp-card">
              <div
                ref={searchRowRef}
                className="mrp-search-row"
                onBlur={e => {
                  const next = e.relatedTarget;
                  if (next instanceof Node && !searchRowRef.current?.contains(next)) {
                    setSuggestions([]);
                  }
                }}
              >
                <div className="mrp-search-wrap">
                  <UiFilterInput
                    aria-label="搜索货号"
                    disabled={formLocked}
                    allowClear
                    value={search}
                    onChange={onSearch}
                    onKeyDown={e => { if (e.key === 'Escape') setSuggestions([]); }}
                    placeholder="输入货号查多立方库存"
                  />
                </div>
                <UiButton type="secondary" disabled={formLocked} onClick={() => void startScan()}>扫吊牌</UiButton>
                {suggestions.length > 0 && !formLocked ? (
                  <div className="mrp-search-dropdown" role="listbox">
                    {suggestions.map(pr => (
                      <button key={pr.productId} type="button" role="option" className="mrp-search-option" onClick={() => pickProd(pr)}>
                        <span className="mrp-search-main">
                          <strong className="mrp-search-code">{pr.productCode}</strong>
                          <span className="mrp-search-name">{pr.productName}</span>
                        </span>
                        <span className={`mrp-search-stock${pr.totalStock === null ? ' is-unknown' : ''}`}>余 {pr.totalStock === null ? '—' : pr.totalStock}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>

              {activeProduct && colorObj ? (
                <div className="mrp-active-prod">
                  <div className="mrp-active-head">
                    <span className="mrp-active-title">{activeProduct.productCode} · {activeProduct.productName}</span>
                    <UiCellLink onClick={() => { setActiveProduct(null); setSearch(''); }}>搜下一款</UiCellLink>
                  </div>
                  <div className="mrp-color-row">
                    {activeProduct.colors.map(c => {
                      const ck = colorKeyOf(c);
                      const lbl = colorLabelOf(c);
                      const pCnt = c.sizes.reduce((a, sz) => a + (cart[sz.skuId]?.quantity ?? 0), 0);
                      const act = ck === colorKeyOf(colorObj);
                      return (
                        <UiButton key={ck} type={act ? 'primary' : 'secondary'} className="mrp-color-btn" onClick={() => setActiveColor(ck)}>
                          {lbl}{pCnt > 0 ? ` · ${pCnt}` : ''}
                        </UiButton>
                      );
                    })}
                  </div>
                  <div className="mrp-size-grid">
                    {colorObj.sizes.map(sz => {
                      const lbl = colorLabelOf(colorObj);
                      const q = cart[sz.skuId]?.quantity ?? 0;
                      const over = sz.stock !== null && BigInt(q) > BigInt(sz.stock);
                      const isZero = sz.stock !== null && BigInt(sz.stock) <= 0n;
                      return (
                        <div key={sz.skuId} onClick={() => tap(activeProduct, lbl, sz, 1)} className={`mrp-size-cell${q > 0 ? (over ? ' is-over' : ' is-picked') : ''}`}>
                          {q > 0 ? (
                            <button type="button" aria-label={`减少 ${sz.sizeName}`} className="mrp-size-minus" onClick={e => { e.stopPropagation(); tap(activeProduct, lbl, sz, -1); }}>
                              <span>−</span>
                            </button>
                          ) : null}
                          <div className="mrp-size-name">{sz.sizeName}</div>
                          <div className={`mrp-size-stock${isZero ? ' is-zero' : ''}`}>余{sz.stock === null ? '—' : sz.stock}</div>
                          {q > 0 ? <span className="mrp-size-badge">×{q}</span> : null}
                        </div>
                      );
                    })}
                  </div>
                  {hasOver ? <UiAlertBar tone="warning" label="提醒">含超多立方总仓余量尺码</UiAlertBar> : null}
                </div>
              ) : null}
            </div>

            <div className="mrp-card mrp-card--flush">
              <div className="mrp-cart-head">
                <strong>已添加补货</strong>
                <span className="mrp-cart-summary">{styleCount} 款 · {totalQty} 件</span>
              </div>
              {!groupedCart.length ? (
                <div className="mrp-cart-empty">暂未添加商品</div>
              ) : (
                <div className="mrp-cart-list">
                  {groupedCart.map(r => (
                    <div key={`${r.code}-${r.color}`} className="mrp-cart-row">
                      <div className="mrp-cart-row-main">
                        <div className="mrp-cart-row-title">
                          <strong className="mrp-search-code">{r.code}</strong>
                          <span className="mrp-cart-row-color">{r.color}</span>
                        </div>
                        <div className="mrp-cart-row-sizes">{r.pairs.join('、')}</div>
                      </div>
                      <div className="mrp-cart-row-right">
                        <strong className="mrp-cart-row-qty">{r.total} 件</strong>
                        <UiCellLink status="danger" disabled={formLocked} onClick={() => setCart(old => { const c = { ...old }; for (const id of r.skuIds) delete c[id]; return c; })}>删</UiCellLink>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="mrp-card">
              <div className="mrp-field">
                <span className="mrp-field-label">备注</span>
                <Input.TextArea className="mrp-textarea" disabled={formLocked} autoSize={{ minRows: 2, maxRows: 4 }} value={note} onChange={setNote} placeholder="输入备注或辅料需求（可选）" />
              </div>
            </div>
          </div>

          <div className="mrp-footer">
            <span className="mrp-footer-total">共 {styleCount} 款 · 合计 {totalQty} 件</span>
            <UiButton type="primary" loading={busy} onClick={() => void submit()}>
              {busy ? '提交中…' : pendingSubmit ? '重试确认提交' : '提交补货单'}
            </UiButton>
          </div>
        </>
      ) : (
        <div className="mrp-body mrp-body--list">
          {retryBanners}
          {ordersErr ? (
            <UiAlertBar tone="danger" label="加载失败">{ordersErr}</UiAlertBar>
          ) : !orders.length ? (
            <div className="mrp-list-empty">本店暂无补货记录</div>
          ) : (
            orders.map(o => {
              const isDone = o.status === 'COMPLETED';
              const isExpanded = expandedOrders.has(o.id);
              const detail = detailById[o.id];
              const detailLoading = detailLoadingIds.has(o.id);
              const detailErr = detailErrById[o.id];
              const groupedLines = detail ? groupDetailLines(detail.lines) : [];
              return (
                <div key={o.id} className="mrp-card mrp-order-card">
                  <div className="mrp-order-head">
                    <strong className="mrp-search-code">{o.number}</strong>
                    {isDone ? <UiStatusTag tone="success" label="已完成" />
                      : o.canWithdraw ? <UiStatusTag tone="info" label="可撤回" />
                        : <UiStatusTag tone="warning" label="待处理" />}
                  </div>
                  <div className="mrp-order-meta">{formatBeijingTime(o.createdAt)} · {o.authorName} · 共 {o.totalQuantity} 件</div>
                  <div className="mrp-order-cats">
                    <div className="mrp-cat-tags">
                      {o.categories.length ? o.categories.map(c => <span key={c.categoryName} className="mrp-cat-tag">{c.categoryName} {c.quantity}</span>) : <span className="mrp-muted-sub">仅备注</span>}
                    </div>
                    {o.totalQuantity > 0 ? <UiCellLink onClick={() => void toggleOrderDetail(o)}>{isExpanded ? '收起明细 ▴' : '看明细 ▾'}</UiCellLink> : null}
                  </div>
                  {isExpanded ? (
                    <div className="mrp-detail-box">
                      {detailLoading ? (
                        <div className="mrp-detail-loading">正在加载商品明细…</div>
                      ) : detailErr ? (
                        <div className="mrp-detail-error">
                          <span>{detailErr}</span>
                          <UiCellLink onClick={() => void loadOrderDetail(o)}>重试</UiCellLink>
                        </div>
                      ) : !groupedLines.length ? (
                        <div className="mrp-muted-sub">无商品明细</div>
                      ) : (
                        groupedLines.map(row => (
                          <div key={`${row.code}-${row.color}`} className="mrp-detail-row">
                            <div className="mrp-detail-row-main">
                              <div>
                                <strong className="mrp-search-code">{row.code}</strong>
                                <span className="mrp-detail-row-color">{row.color}</span>
                              </div>
                              <div className="mrp-detail-row-pairs">{row.pairs.join('、')}</div>
                            </div>
                            <strong className="mrp-detail-row-qty">{row.total}件</strong>
                          </div>
                        ))
                      )}
                    </div>
                  ) : null}
                  {o.note ? <div className="mrp-order-note">备注：{o.note}</div> : null}
                  {o.canWithdraw && o.source === 'WECHAT' ? (
                    <div className="mrp-order-sep mrp-order-row-between">
                      <span className="mrp-muted-sub">刚提交，当前仍可撤回重填</span>
                      <UiCellLink status="danger" disabled={formLocked} onClick={() => setWithdrawConfirm({ id: o.id, number: o.number, hallId: o.hallId })}>撤回</UiCellLink>
                    </div>
                  ) : null}
                  {isDone && o.trackings.map((tk, idx) => {
                    const tr = tracksByNo[tk.no];
                    const queryUrl = tr?.queryUrl ?? `https://www.kuaidi100.com/chaxun?nu=${encodeURIComponent(tk.no)}`;
                    return (
                      <div key={tk.no} className="mrp-order-sep mrp-order-track-wrap">
                        <div className="mrp-order-row-between">
                          <span className="mrp-search-code mrp-track-no">{o.trackings.length > 1 ? `箱${idx + 1} · ` : ''}{tk.carrier} {tk.no}</span>
                          <UiCellLink onClick={() => { void navigator.clipboard?.writeText(tk.no).catch(() => {}); showToast(`已复制 ${tk.no}`, 'success'); }}>复制</UiCellLink>
                        </div>
                        {tr?.tracks.length ? (
                          <div className="mrp-track-box">{tr.tracks[0]!.time} {tr.tracks[0]!.description}</div>
                        ) : (
                          <div className="mrp-track-box mrp-order-row-between">
                            <span>点击直查完整物流</span>
                            <UiCellLink onClick={() => window.open(queryUrl, '_blank', 'noopener,noreferrer')}>查轨迹 →</UiCellLink>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {isDone && !o.trackings.length ? <div className="mrp-order-sep mrp-muted-sub">已完成（无单号 / 自送）</div> : null}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
