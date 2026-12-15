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
import { UiAlertBar, UiButton, UiCellLink, UiFilterInput, UiModal, UiSelect, UiStatusTag } from '../../ui/index.ts';
import { buildOrderedStoreChoices } from './model.ts';

interface CartItem {
  readonly skuId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly colorName: string;
  readonly sizeName: string;
  readonly quantity: number;
  readonly stockRef: string | null;
}
interface PendingMobileCreate {
  key: string;
  hallId: string;
  authorName: string;
  note: string;
  cart: Record<string, CartItem>;
}
interface QtyEditTarget {
  readonly product: ReplenishmentProductStockDto;
  readonly colorLabel: string;
  readonly size: { readonly skuId: string; readonly sizeName: string; readonly stock: string | null };
}
interface WithdrawConfirmTarget {
  readonly id: string;
  readonly number: string;
  readonly hallId: string;
  readonly isRetry?: boolean;
}

const LS_HALL = 'naijue.replenish.public.hallId';
const LS_AUTHOR = 'naijue.replenish.public.author';
const LS_RETRY_PREFIX = 'naijue.replenish.public.retry.';
const LS_PENDING_CREATE_PREFIX = 'naijue.replenish.public.pendingCreate.';

const colorKeyOf = (c: { readonly colorName: string; readonly fitName: string | null }) => `${c.colorName}|${c.fitName ?? ''}`;
const colorLabelOf = (c: { readonly colorName: string; readonly fitName: string | null }) => {
  const sf = c.fitName ? c.fitName.split('（')[0]!.trim() : '';
  return sf && sf !== '均码' && sf !== '标准' ? `${c.colorName}/${sf}` : c.colorName;
};

function loadMobilePendingCreate(): PendingMobileCreate | null {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(LS_PENDING_CREATE_PREFIX)) continue;
      const p = JSON.parse(localStorage.getItem(k) ?? 'null') as Partial<PendingMobileCreate> | null;
      if (p && typeof p.key === 'string' && p.key && typeof p.hallId === 'string' && typeof p.authorName === 'string' && typeof p.note === 'string' && p.cart && typeof p.cart === 'object') {
        return { key: p.key, hallId: p.hallId, authorName: p.authorName, note: p.note, cart: p.cart as Record<string, CartItem> };
      }
    }
  } catch {}
  return null;
}
const saveMobilePendingCreate = (v: PendingMobileCreate) => { try { localStorage.setItem(`${LS_PENDING_CREATE_PREFIX}${v.key}`, JSON.stringify(v)); } catch {} };
const removeMobilePendingCreate = (key: string) => { try { localStorage.removeItem(`${LS_PENDING_CREATE_PREFIX}${key}`); } catch {} };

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
  const savedPending = useRef(loadMobilePendingCreate()).current;
  const [subTab, setSubTab] = useState<'form' | 'list'>('form');
  const [stores, setStores] = useState<readonly ReplenishmentStoreOption[]>([]);
  const [hallId, setHallId] = useState(() => savedPending?.hallId ?? (() => { try { return localStorage.getItem(LS_HALL) ?? ''; } catch { return ''; } })());
  const [authorName, setAuthorName] = useState(() => savedPending?.authorName ?? (() => { try { return localStorage.getItem(LS_AUTHOR) ?? ''; } catch { return ''; } })());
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
  const [qtyEdit, setQtyEdit] = useState<{ target: QtyEditTarget; draft: string; error: string } | null>(null);
  const [withdrawConfirm, setWithdrawConfirm] = useState<WithdrawConfirmTarget | null>(null);
  const [expandedOrders, setExpandedOrders] = useState<ReadonlySet<string>>(() => new Set());
  const [detailById, setDetailById] = useState<Record<string, ReplenishmentPublicOrderDetailDto>>({});
  const [detailLoadingIds, setDetailLoadingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [detailErrById, setDetailErrById] = useState<Record<string, string>>({});

  const formLocked = busy || pendingSubmit;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scanFileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | undefined>(undefined);
  const scanSeqRef = useRef(0);
  const timerRef = useRef<number | undefined>(undefined);
  const searchSeqRef = useRef(0);
  const submitKey = useRef(savedPending?.key ?? `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

  const orderedStores = useMemo(() => buildOrderedStoreChoices(stores, null), [stores]);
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
    document.title = '杰卫亚补货表';
    void client.listStores().then(r => {
      setStores(r.stores);
      if (!savedPending) {
        const sorted = buildOrderedStoreChoices(r.stores, null);
        setHallId(prev => (prev && r.stores.some(s => s.hallId === prev) ? prev : (sorted[0]?.value ?? r.stores[0]?.hallId ?? '')));
      }
    }, e => setLinkError(e instanceof Error ? e.message : '补货表链接无效'));
    return () => { stopCamera(); window.clearTimeout(timerRef.current); searchSeqRef.current++; };
  }, [client, stopCamera, savedPending]);

  useEffect(() => {
    if (!hallId) return;
    let cancelled = false;
    setOrders([]);
    setOrdersErr('');
    setExpandedOrders(new Set());
    setDetailById({});
    setDetailErrById({});
    try { localStorage.setItem(LS_HALL, hallId); } catch {}
    void client.listOrders(hallId).then(
      r => { if (!cancelled) setOrders(r.items); },
      e => { if (!cancelled) setOrdersErr(e instanceof Error ? e.message : '加载本店进度失败'); },
    );
    return () => { cancelled = true; };
  }, [hallId, subTab, listTick, client]);

  useEffect(() => { if (!pendingSubmit) submitKey.current = `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`; }, [hallId, authorName, note, cart, pendingSubmit]);
  useEffect(() => { try { localStorage.setItem(LS_AUTHOR, authorName); } catch {} }, [authorName]);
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

  const onSearch = (v: string) => {
    if (formLocked) return;
    setSearch(v);
    window.clearTimeout(timerRef.current);
    const seq = ++searchSeqRef.current;
    const q = v.trim();
    if (!q) { setSuggestions([]); return; }
    timerRef.current = window.setTimeout(() => {
      void client.searchProductStock(q).then(r => { if (searchSeqRef.current === seq) setSuggestions(r.items); }, () => {});
    }, 180);
  };

  const pickProd = useCallback((pr: ReplenishmentProductStockDto) => {
    window.clearTimeout(timerRef.current);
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
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no-canvas');
      let w = 0;
      let h = 0;
      if (typeof createImageBitmap === 'function') {
        const bm = await createImageBitmap(file);
        try {
          const sc = Math.min(1, 1400 / Math.max(bm.width, bm.height));
          w = Math.max(1, Math.round(bm.width * sc));
          h = Math.max(1, Math.round(bm.height * sc));
          canvas.width = w;
          canvas.height = h;
          ctx.drawImage(bm, 0, 0, w, h);
        } finally { bm.close(); }
      } else {
        const url = URL.createObjectURL(file);
        try {
          const img = await new Promise<HTMLImageElement>((res, rej) => { const el = new Image(); el.onload = () => res(el); el.onerror = rej; el.src = url; });
          const sc = Math.min(1, 1400 / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
          w = Math.max(1, Math.round((img.naturalWidth || img.width) * sc));
          h = Math.max(1, Math.round((img.naturalHeight || img.height) * sc));
          canvas.width = w;
          canvas.height = h;
          ctx.drawImage(img, 0, 0, w, h);
        } finally { URL.revokeObjectURL(url); }
      }
      const hit = decodeBarcodeFromRgba(ctx.getImageData(0, 0, w, h).data, w, h, true);
      if (hit) await handleDecodedBarcode(hit);
      else showToast('未识别出条码，请凑近拍清吊牌条码或直接输货号', 'warning');
    } catch {
      showToast('条码图片读取失败，请重试或直接输货号', 'warning');
    }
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

  const openQtyEditor = (pr: ReplenishmentProductStockDto, colorLabel: string, sz: { skuId: string; sizeName: string; stock: string | null }) => {
    if (!formLocked) setQtyEdit({ target: { product: pr, colorLabel, size: sz }, draft: String(cart[sz.skuId]?.quantity ?? 0), error: '' });
  };

  const commitQtyEdit = (overrideVal?: number) => {
    if (!qtyEdit) return;
    const { product, colorLabel, size } = qtyEdit.target;
    let num = overrideVal ?? 0;
    if (overrideVal === undefined) {
      const t = qtyEdit.draft.trim();
      if (!/^\d{1,4}$/.test(t)) {
        setQtyEdit(prev => (prev ? { ...prev, error: '请输入 0 至 9999 的整数' } : null));
        return;
      }
      num = Number(t);
    }
    setCart(old => {
      const c = { ...old };
      if (!num) delete c[size.skuId];
      else c[size.skuId] = { skuId: size.skuId, productCode: product.productCode, productName: product.productName, colorName: colorLabel, sizeName: size.sizeName, quantity: num, stockRef: size.stock };
      return c;
    });
    setQtyEdit(null);
  };

  const submit = async () => {
    const items = Object.values(cart).map(i => ({ skuId: i.skuId, quantity: i.quantity }));
    if (!hallId) { showToast('请选择所属门店', 'warning'); return; }
    if (!items.length && !note.trim()) { showToast('请先轻点尺码选货或填写备注', 'warning'); return; }
    setBusy(true);
    setPendingSubmit(true);
    const reqKey = submitKey.current;
    saveMobilePendingCreate({ key: reqKey, hallId, authorName, note, cart });
    try {
      const r = await client.createOrder({ hallId, authorName, note, clientRequestKey: reqKey, items });
      removeMobilePendingCreate(reqKey);
      setPendingSubmit(false);
      submitKey.current = `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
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
      if (e instanceof ReplenishmentHttpError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429) {
        removeMobilePendingCreate(reqKey);
        setPendingSubmit(false);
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
          <div className="mrp-empty-title">杰卫亚补货表链接不可用</div>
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
  const hasOver = colorObj ? colorObj.sizes.some(sz => sz.stock !== null && BigInt(cart[sz.skuId]?.quantity ?? 0) > BigInt(sz.stock)) : false;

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

  return (
    <div className="nj-theme mrp-shell">
      <div className="mrp-header">
        <div className="mrp-title">杰卫亚补货表</div>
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
        visible={qtyEdit !== null}
        className="mrp-modal"
        width={340}
        title="修改补货件数"
        onCancel={() => setQtyEdit(null)}
        footer={(
          <div className="mrp-modal-footer-split">
            <UiButton type="text" status="danger" onClick={() => commitQtyEdit(0)}>清零移除</UiButton>
            <div className="mrp-modal-footer-actions">
              <UiButton onClick={() => setQtyEdit(null)}>取消</UiButton>
              <UiButton type="primary" onClick={() => commitQtyEdit()}>确定</UiButton>
            </div>
          </div>
        )}
      >
        {qtyEdit ? (
          <div className="mrp-modal-stack">
            <div className="mrp-muted-sub">
              {qtyEdit.target.product.productCode} · {qtyEdit.target.colorLabel} / {qtyEdit.target.size.sizeName}（总仓余 {qtyEdit.target.size.stock ?? '—'}）
            </div>
            <div className="mrp-qty-row">
              <UiButton aria-label="减少一件" onClick={() => setQtyEdit(prev => prev ? { ...prev, draft: String(Math.max(0, (Number(prev.draft) || 0) - 1)), error: '' } : null)}>−</UiButton>
              <UiFilterInput
                className="mrp-qty-input"
                allowClear={false}
                inputMode="numeric"
                autoFocus
                aria-label="补货件数"
                value={qtyEdit.draft}
                onChange={v => setQtyEdit(prev => prev ? { ...prev, draft: v, error: '' } : null)}
                onPressEnter={() => commitQtyEdit()}
              />
              <UiButton aria-label="增加一件" onClick={() => setQtyEdit(prev => prev ? { ...prev, draft: String(Math.min(9999, (Number(prev.draft) || 0) + 1)), error: '' } : null)}>+</UiButton>
            </div>
            {qtyEdit.error ? <div className="mrp-error-text">{qtyEdit.error}</div> : null}
          </div>
        ) : null}
      </UiModal>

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
                : <>撤回 <strong className="mrp-search-code">{withdrawConfirm.number}</strong> 后，原单将作废，已填货品与备注会自动带回填单页方便修改重提。</>}
            </p>
            {hasDraft ? (
              <UiAlertBar tone="danger" label="注意">
                当前填单页还有未提交的内容（{totalQty > 0 ? `共 ${totalQty} 件` : '含备注'}），继续操作将覆盖当前草稿。
              </UiAlertBar>
            ) : null}
          </div>
        ) : null}
      </UiModal>

      {subTab === 'form' ? (
        <>
          <div className="mrp-body">
            {retryBanners}
            {pendingSubmit && !busy ? (
              <UiAlertBar tone="warning" label="待确认">
                上次提交没收到服务器回复，已锁住当前内容防止重复下单；请直接点底部「重试确认提交」核实结果。
              </UiAlertBar>
            ) : null}
            <div className="mrp-card">
              <div className="mrp-grid-2">
                <div className="mrp-field">
                  <span className="mrp-field-label">门店 <em className="mrp-req">*</em></span>
                  <UiSelect
                    ariaLabel="选择所属门店"
                    placeholder="请选择门店"
                    disabled={formLocked}
                    allowClear={false}
                    showSearch
                    highlightMatch
                    popupMatchWidth={false}
                    popupMinWidth={240}
                    choices={orderedStores}
                    value={hallId}
                    onChange={setHallId}
                  />
                </div>
                <div className="mrp-field">
                  <span className="mrp-field-label">营业员</span>
                  <UiFilterInput aria-label="营业员" disabled={formLocked} allowClear value={authorName} onChange={setAuthorName} placeholder="姓名（选填）" />
                </div>
              </div>
            </div>

            <div className="mrp-card">
              <div className="mrp-search-row">
                <div className="mrp-search-wrap">
                  <UiFilterInput
                    aria-label="搜索货号"
                    disabled={formLocked}
                    allowClear
                    value={search}
                    onChange={onSearch}
                    placeholder="输入货号查多立方库存"
                  />
                  {suggestions.length > 0 && !formLocked ? (
                    <div className="mrp-search-dropdown" role="listbox">
                      {suggestions.map(pr => (
                        <button key={pr.productId} type="button" role="option" className="mrp-search-option" onMouseDown={e => { e.preventDefault(); pickProd(pr); }}>
                          <span className="mrp-search-main">
                            <strong className="mrp-search-code">{pr.productCode}</strong>
                            <span className="mrp-search-name">{pr.productName}</span>
                          </span>
                          <span className="mrp-search-stock">余 {pr.totalStock === null ? '—' : pr.totalStock}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
                <UiButton type="secondary" disabled={formLocked} onClick={() => void startScan()}>扫吊牌</UiButton>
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
                          {q > 0 ? <button type="button" onClick={e => { e.stopPropagation(); openQtyEditor(activeProduct, lbl, sz); }} className="mrp-size-badge">×{q}</button> : null}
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
                <Input.TextArea disabled={formLocked} autoSize={{ minRows: 2, maxRows: 4 }} value={note} onChange={setNote} placeholder="输入备注或辅料需求（可选）" />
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
                      : o.canWithdraw ? <UiStatusTag tone="info" label="缓冲中" />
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
                      <span className="mrp-muted-sub">缓冲期内可撤回修改</span>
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
