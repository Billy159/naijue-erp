import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ReplenishmentOrderSummaryDto, ReplenishmentProductStockDto, ReplenishmentPublicLineDto, ReplenishmentPublicOrderDetailDto, ReplenishmentStoreOption, ReplenishmentTrackingResultDto } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import { decodeBarcodeFromRgba } from '../../../products/barcode-decoder.ts';
import { createPublicReplenishmentClient, ReplenishmentHttpError, type PublicReplenishmentClient } from '../../../replenishment/http-client.ts';
import { formatBeijingTime } from '../../../replenishment/print-a4.ts';
import { buildOrderedStoreChoices } from '../../../v2/pages/replenish/model.ts';

interface CartItem { readonly skuId: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly sizeName: string; readonly quantity: number; readonly stockRef: string | null }
interface PendingMobileCreate { key: string; hallId: string; authorName: string; note: string; cart: Record<string, CartItem> }
interface QtyEditTarget { readonly product: ReplenishmentProductStockDto; readonly colorLabel: string; readonly size: { readonly skuId: string; readonly sizeName: string; readonly stock: string | null } }
interface WithdrawConfirmTarget { readonly id: string; readonly number: string; readonly hallId: string; readonly isRetry?: boolean }

const LS_HALL = 'naijue.replenish.public.hallId', LS_AUTHOR = 'naijue.replenish.public.author', LS_RETRY_PREFIX = 'naijue.replenish.public.retry.', LS_PENDING_CREATE_PREFIX = 'naijue.replenish.public.pendingCreate.';
const colorKeyOf = (c: { readonly colorName: string; readonly fitName: string | null }) => `${c.colorName}|${c.fitName ?? ''}`;
const colorLabelOf = (c: { readonly colorName: string; readonly fitName: string | null }) => { const sf = c.fitName ? c.fitName.split('（')[0]!.trim() : ''; return sf && sf !== '均码' && sf !== '标准' ? `${c.colorName}/${sf}` : c.colorName; };

const MOBILE_CSS = `
html,body{margin:0;padding:0;background:#f7f8fa;color:#1d2129;-webkit-tap-highlight-color:transparent;}
.mrp-shell{min-height:100vh;background:#f7f8fa;color:#1d2129;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;display:flex;flex-direction:column;max-width:520px;margin:0 auto;position:relative;box-sizing:border-box;}
@media(min-width:521px){.mrp-shell{border-left:1px solid #e5e6eb;border-right:1px solid #e5e6eb;}}
.mrp-header{background:#ffffff;position:sticky;top:0;z-index:20;border-bottom:1px solid #e5e6eb;}
.mrp-title{padding:12px 16px 8px;text-align:center;font-size:16px;font-weight:600;color:#1d2129;}
.mrp-tabs{display:grid;grid-template-columns:1fr 1fr;font-size:13px;font-weight:500;}
.mrp-tab{padding:10px 0;border:0;background:transparent;cursor:pointer;color:#86909c;border-bottom:2px solid transparent;font-family:inherit;font-size:13px;font-weight:500;display:inline-flex;align-items:center;justify-content:center;gap:4px;}
.mrp-tab.is-active{color:#165dff;border-bottom-color:#165dff;}
.mrp-tab-badge{padding:1px 6px;border-radius:4px;background:#fff2e0;color:#d45b00;border:1px solid #ffcf8b;font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;}
.mrp-body{padding:12px 12px calc(96px + env(safe-area-inset-bottom,0px));display:flex;flex-direction:column;gap:10px;flex:1;}
.mrp-body--list{padding-bottom:calc(24px + env(safe-area-inset-bottom,0px));}
.mrp-card{background:#ffffff;border:1px solid #e5e6eb;border-radius:6px;padding:12px;}
.mrp-card--flush{padding:0;overflow:hidden;}
.mrp-field-label{font-size:12px;color:#4e5969;margin-bottom:4px;line-height:16px;}
.mrp-input,.mrp-textarea,.mrp-store-btn{width:100%;box-sizing:border-box;border:1px solid #d9dfe8;border-radius:4px;background:#ffffff;color:#1d2129;font-size:13px;font-family:inherit;outline:none;transition:border-color .15s,background .15s,box-shadow .15s;}
.mrp-input,.mrp-store-btn{height:34px;padding:0 10px;}
.mrp-textarea{padding:8px 10px;resize:none;line-height:1.5;}
.mrp-input:focus,.mrp-textarea:focus,.mrp-store-btn:focus-visible{border-color:#165dff;box-shadow:0 0 0 2px rgba(22,93,255,0.12);}
.mrp-input:disabled,.mrp-textarea:disabled,.mrp-store-btn:disabled{background:#f2f3f5;opacity:.7;cursor:not-allowed;}
.mrp-store-btn{display:flex;align-items:center;justify-content:space-between;gap:6px;text-align:left;font-weight:500;cursor:pointer;}
.mrp-store-btn span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.mrp-search-wrap{position:relative;flex:1;min-width:0;}
.mrp-search-input{padding-right:32px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}
.mrp-clear-btn{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:26px;height:26px;border:0;border-radius:4px;background:transparent;color:#86909c;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;}
.mrp-clear-btn:active{background:#f2f3f5;color:#1d2129;}
.mrp-scan-btn{flex-shrink:0;height:34px;border:1px solid #bed5ff;border-radius:4px;background:#e8f3ff;color:#165dff;padding:0 12px;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;}
.mrp-scan-btn:active{background:#d6e8ff;}
.mrp-warn-bar{background:#fff2e0;color:#d45b00;border:1px solid #ffcf8b;border-radius:6px;padding:8px 12px;font-size:12px;line-height:1.5;display:flex;justify-content:space-between;align-items:center;gap:8px;}
.mrp-warn-btn{border:0;border-radius:4px;background:#d45b00;color:#ffffff;padding:5px 10px;font-size:12px;font-weight:500;cursor:pointer;flex-shrink:0;font-family:inherit;}
.mrp-color-btn{border:1px solid #e5e6eb;border-radius:4px;padding:4px 10px;font-size:12px;font-weight:500;cursor:pointer;background:#f2f3f5;color:#4e5969;font-family:inherit;}
.mrp-color-btn.is-active{background:#165dff;border-color:#165dff;color:#ffffff;}
.mrp-size-cell{position:relative;border-radius:4px;padding:6px 2px;text-align:center;cursor:pointer;user-select:none;background:#f7f8fa;border:1px solid #e5e6eb;font-variant-numeric:tabular-nums;}
.mrp-size-cell.is-picked{background:#eef5ff;border-color:#165dff;}
.mrp-size-cell.is-over{background:#fff2e0;border-color:#d45b00;}
.mrp-size-stock{font-size:11px;color:#4e5969;margin-top:1px;}
.mrp-size-stock.is-zero{color:#c9cdd4;}
.mrp-size-badge{margin-top:3px;border:0;border-radius:3px;padding:0 6px;height:18px;line-height:18px;font-size:11px;font-weight:600;color:#ffffff;background:#165dff;cursor:pointer;}
.mrp-size-cell.is-over .mrp-size-badge{background:#d45b00;}
.mrp-footer{position:fixed;left:50%;transform:translateX(-50%);bottom:0;width:100%;max-width:520px;box-sizing:border-box;background:#ffffff;border-top:1px solid #e5e6eb;padding:10px 14px calc(10px + env(safe-area-inset-bottom,0px));display:flex;justify-content:space-between;align-items:center;z-index:25;}
@media(min-width:521px){.mrp-footer{border-left:1px solid #e5e6eb;border-right:1px solid #e5e6eb;}}
.mrp-submit-btn{border:0;border-radius:4px;background:#165dff;color:#ffffff;padding:8px 18px;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;}
.mrp-submit-btn:active{background:#4080ff;}
.mrp-submit-btn:disabled{opacity:.6;cursor:not-allowed;}
.mrp-status{display:inline-flex;align-items:center;height:24px;padding:0 8px;border-radius:4px;font-size:12px;font-weight:500;border:1px solid transparent;box-sizing:border-box;}
.mrp-status--done{background:#e5f7f6;color:#0a7c78;border-color:#8adbd5;}
.mrp-status--pending{background:#fff2e0;color:#d45b00;border-color:#ffcf8b;}
.mrp-status--info{background:#e8f3ff;color:#165dff;border-color:#bed5ff;}
.mrp-sheet-mask{position:fixed;inset:0;z-index:75;background:rgba(29,33,41,0.45);display:flex;align-items:flex-end;justify-content:center;}
.mrp-sheet{background:#ffffff;width:100%;max-width:520px;max-height:76vh;border-radius:8px 8px 0 0;display:flex;flex-direction:column;overflow:hidden;padding-bottom:env(safe-area-inset-bottom,0px);}
.mrp-sheet-head{display:flex;align-items:center;justify-content:space-between;padding:12px 16px 10px;border-bottom:1px solid #f0f1f4;}
.mrp-sheet-list{flex:1 1 auto;overflow-y:auto;padding:6px 12px 14px;display:flex;flex-direction:column;gap:4px;}
.mrp-store-opt{width:100%;border:1px solid transparent;border-radius:4px;background:#ffffff;padding:9px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;text-align:left;font-size:13px;color:#1d2129;cursor:pointer;font-family:inherit;}
.mrp-store-opt:active,.mrp-store-opt:hover{background:#f7f9fc;}
.mrp-store-opt.is-selected{background:#eef5ff;border-color:#bed5ff;color:#165dff;font-weight:600;}
`;

function loadMobilePendingCreate(): PendingMobileCreate | null {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i); if (!k || !k.startsWith(LS_PENDING_CREATE_PREFIX)) continue;
      const p = JSON.parse(localStorage.getItem(k) ?? 'null') as Partial<PendingMobileCreate> | null;
      if (p && typeof p.key === 'string' && p.key && typeof p.hallId === 'string' && typeof p.authorName === 'string' && typeof p.note === 'string' && p.cart && typeof p.cart === 'object') return { key: p.key, hallId: p.hallId, authorName: p.authorName, note: p.note, cart: p.cart as Record<string, CartItem> };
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
      const k = localStorage.key(i); if (!k || !k.startsWith(LS_RETRY_PREFIX)) continue;
      const raw = JSON.parse(localStorage.getItem(k) ?? 'null');
      if (raw && typeof raw.id === 'string' && typeof raw.number === 'string' && typeof raw.hallId === 'string') out.push({ id: raw.id, number: raw.number, hallId: raw.hallId });
    }
  } catch {}
  return out;
}
function groupDetailLines(lines: readonly ReplenishmentPublicLineDto[]) {
  const m = new Map<string, { code: string; name: string; color: string; pairs: string[]; total: number }>();
  for (const l of lines) {
    const color = colorLabelOf(l), k = `${l.productId}|${color}`;
    if (!m.has(k)) m.set(k, { code: l.productCode, name: l.productName, color, pairs: [], total: 0 });
    const row = m.get(k)!; row.pairs.push(`${l.sizeName}×${l.quantity}`); row.total += l.quantity;
  }
  return [...m.values()];
}

export function MobileReplenishApp({ client }: { readonly client: PublicReplenishmentClient }) {
  const savedPending = useRef(loadMobilePendingCreate()).current;
  const [subTab, setSubTab] = useState<'form' | 'list'>('form'), [stores, setStores] = useState<readonly ReplenishmentStoreOption[]>([]);
  const [hallId, setHallId] = useState(() => savedPending?.hallId ?? (() => { try { return localStorage.getItem(LS_HALL) ?? ''; } catch { return ''; } })());
  const [authorName, setAuthorName] = useState(() => savedPending?.authorName ?? (() => { try { return localStorage.getItem(LS_AUTHOR) ?? ''; } catch { return ''; } })());
  const [note, setNote] = useState(() => savedPending?.note ?? ''), [search, setSearch] = useState(''), [suggestions, setSuggestions] = useState<readonly ReplenishmentProductStockDto[]>([]);
  const [activeProduct, setActiveProduct] = useState<ReplenishmentProductStockDto | null>(null), [activeColor, setActiveColor] = useState('');
  const [cart, setCart] = useState<Record<string, CartItem>>(() => savedPending?.cart ?? {}), [orders, setOrders] = useState<readonly ReplenishmentOrderSummaryDto[]>([]);
  const [tracksByNo, setTracksByNo] = useState<Record<string, ReplenishmentTrackingResultDto>>({}), [busy, setBusy] = useState(false), [pendingSubmit, setPendingSubmit] = useState(() => Boolean(savedPending));
  const [toast, setToast] = useState(''), [linkError, setLinkError] = useState(''), [ordersErr, setOrdersErr] = useState('');
  const [scanning, setScanning] = useState(false), [cameraFallbackHint, setCameraFallbackHint] = useState('');
  const [storeSheetOpen, setStoreSheetOpen] = useState(false), [storeQuery, setStoreQuery] = useState('');
  const [retryWithdraws, setRetryWithdraws] = useState<readonly WithdrawConfirmTarget[]>(readMobileRetries), [listTick, setListTick] = useState(0);
  const [qtyEdit, setQtyEdit] = useState<{ target: QtyEditTarget; draft: string; error: string } | null>(null);
  const [withdrawConfirm, setWithdrawConfirm] = useState<WithdrawConfirmTarget | null>(null);
  const [expandedOrders, setExpandedOrders] = useState<ReadonlySet<string>>(() => new Set()), [detailById, setDetailById] = useState<Record<string, ReplenishmentPublicOrderDetailDto>>({});
  const [detailLoadingIds, setDetailLoadingIds] = useState<ReadonlySet<string>>(() => new Set()), [detailErrById, setDetailErrById] = useState<Record<string, string>>({});

  const formLocked = busy || pendingSubmit;
  const videoRef = useRef<HTMLVideoElement | null>(null), streamRef = useRef<MediaStream | null>(null), scanTimerRef = useRef<number | undefined>(undefined), scanSeqRef = useRef(0);
  const timerRef = useRef<number | undefined>(undefined), searchSeqRef = useRef(0), toastTimer = useRef<number | undefined>(undefined), submitKey = useRef(savedPending?.key ?? `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

  const orderedStores = useMemo(() => buildOrderedStoreChoices(stores, null), [stores]);
  const filteredStores = useMemo(() => {
    const terms = storeQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return orderedStores;
    return orderedStores.filter(c => terms.every(t => `${c.label} ${c.meta ?? ''} ${c.search ?? ''}`.toLowerCase().includes(t)));
  }, [orderedStores, storeQuery]);

  const showToast = useCallback((m: string) => { setToast(m); window.clearTimeout(toastTimer.current); toastTimer.current = window.setTimeout(() => setToast(''), 3200); }, []);
  const stopCamera = useCallback(() => { scanSeqRef.current++; window.clearInterval(scanTimerRef.current); scanTimerRef.current = undefined; streamRef.current?.getTracks().forEach(t => t.stop()); streamRef.current = null; setScanning(false); setCameraFallbackHint(''); }, []);

  useEffect(() => {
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
    let cancelled = false; setOrders([]); setOrdersErr(''); setExpandedOrders(new Set()); setDetailById({}); setDetailErrById({});
    try { localStorage.setItem(LS_HALL, hallId); } catch {}
    void client.listOrders(hallId).then(r => { if (!cancelled) setOrders(r.items); }, e => { if (!cancelled) setOrdersErr(e instanceof Error ? e.message : '加载本店进度失败'); });
    return () => { cancelled = true; };
  }, [hallId, subTab, listTick, client]);
  useEffect(() => { if (!pendingSubmit) submitKey.current = `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`; }, [hallId, authorName, note, cart, pendingSubmit]);
  useEffect(() => { try { localStorage.setItem(LS_AUTHOR, authorName); } catch {} }, [authorName]);
  useEffect(() => { if (subTab !== 'list') return; for (const o of orders) if (o.status === 'COMPLETED') for (const tk of o.trackings) if (!tracksByNo[tk.no]) void client.queryTracking(tk.no).then(r => setTracksByNo(old => ({ ...old, [tk.no]: r })), () => {}); }, [subTab, orders, client]);

  const onSearch = (v: string) => {
    if (formLocked) return;
    setSearch(v); window.clearTimeout(timerRef.current); const seq = ++searchSeqRef.current, q = v.trim();
    if (!q) { setSuggestions([]); return; }
    timerRef.current = window.setTimeout(() => { void client.searchProductStock(q).then(r => { if (searchSeqRef.current === seq) setSuggestions(r.items); }, () => {}); }, 180);
  };
  const clearSearch = () => { window.clearTimeout(timerRef.current); searchSeqRef.current++; setSearch(''); setSuggestions([]); };
  const pickProd = useCallback((pr: ReplenishmentProductStockDto) => { window.clearTimeout(timerRef.current); searchSeqRef.current++; setActiveProduct(pr); setActiveColor(pr.colors[0] ? colorKeyOf(pr.colors[0]) : ''); setSearch(pr.productCode); setSuggestions([]); }, []);

  const handleDecodedBarcode = useCallback(async (raw: string) => {
    const code = raw.trim(); if (!code) return;
    stopCamera();
    try {
      const r = await client.searchProductStock(code);
      if (r.items[0]) { pickProd(r.items[0]); showToast(`已识别 ${r.items[0].productCode}`); }
      else { setSearch(code); showToast(`已扫出条码 ${code}，未匹配到启用款号`); }
    } catch { showToast(`已扫出条码 ${code}，查询商品失败请重试`); }
  }, [client, pickProd, showToast, stopCamera]);

  const decodeBarcodeFromPhotoFile = async (file: File | undefined) => {
    if (!file) return;
    showToast('正在识别吊牌条码…');
    try {
      const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d'); if (!ctx) throw new Error('no-canvas');
      let w = 0, h = 0;
      if (typeof createImageBitmap === 'function') {
        const bm = await createImageBitmap(file);
        try { const sc = Math.min(1, 1400 / Math.max(bm.width, bm.height)); w = Math.max(1, Math.round(bm.width * sc)); h = Math.max(1, Math.round(bm.height * sc)); canvas.width = w; canvas.height = h; ctx.drawImage(bm, 0, 0, w, h); } finally { bm.close(); }
      } else {
        const url = URL.createObjectURL(file);
        try {
          const img = await new Promise<HTMLImageElement>((res, rej) => { const el = new Image(); el.onload = () => res(el); el.onerror = rej; el.src = url; });
          const sc = Math.min(1, 1400 / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height)); w = Math.max(1, Math.round((img.naturalWidth || img.width) * sc)); h = Math.max(1, Math.round((img.naturalHeight || img.height) * sc)); canvas.width = w; canvas.height = h; ctx.drawImage(img, 0, 0, w, h);
        } finally { URL.revokeObjectURL(url); }
      }
      const hit = decodeBarcodeFromRgba(ctx.getImageData(0, 0, w, h).data, w, h, true);
      if (hit) await handleDecodedBarcode(hit); else showToast('未识别出条码，请凑近拍清吊牌条码或直接输货号');
    } catch { showToast('条码图片读取失败，请重试或直接输货号'); }
  };

  const startScan = async () => {
    if (formLocked) return;
    if (!navigator.mediaDevices?.getUserMedia) { setCameraFallbackHint('当前环境不支持实时取景，可直接点下方「拍吊牌照片识别」'); setScanning(true); return; }
    const BD = (window as unknown as { BarcodeDetector?: new (o?: { formats?: string[] }) => { detect(s: HTMLVideoElement): Promise<{ rawValue?: string }[]> } }).BarcodeDetector;
    const mySeq = ++scanSeqRef.current; setCameraFallbackHint(''); setScanning(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      if (scanSeqRef.current !== mySeq) { stream.getTracks().forEach(t => t.stop()); return; }
      streamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
      if (scanSeqRef.current !== mySeq) { stream.getTracks().forEach(t => t.stop()); if (streamRef.current === stream) streamRef.current = null; return; }
      const nativeDet = BD ? new BD({ formats: ['code_128', 'ean_13', 'ean_8', 'code_39', 'qr_code'] }) : null;
      const scanCanvas = document.createElement('canvas'), scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
      let busyFrame = false;
      scanTimerRef.current = window.setInterval(async () => {
        if (busyFrame || scanSeqRef.current !== mySeq || !videoRef.current || videoRef.current.readyState < 2) return;
        busyFrame = true;
        try {
          let raw: string | null = null;
          if (nativeDet) { try { raw = (await nativeDet.detect(videoRef.current))[0]?.rawValue?.trim() || null; } catch {} }
          if (!raw && scanCtx && videoRef.current.videoWidth > 0 && videoRef.current.videoHeight > 0) {
            const vw = videoRef.current.videoWidth, vh = videoRef.current.videoHeight, sx = Math.floor(vw * 0.08), sw = Math.floor(vw * 0.84), sy = Math.floor(vh * 0.28), sh = Math.floor(vh * 0.44);
            const cw = Math.min(960, sw), ch = Math.max(1, Math.round((sh * cw) / sw));
            scanCanvas.width = cw; scanCanvas.height = ch; scanCtx.drawImage(videoRef.current, sx, sy, sw, sh, 0, 0, cw, ch);
            raw = decodeBarcodeFromRgba(scanCtx.getImageData(0, 0, cw, ch).data, cw, ch, false);
          }
          if (scanSeqRef.current === mySeq && raw) await handleDecodedBarcode(raw);
        } catch {} finally { busyFrame = false; }
      }, 240);
    } catch { streamRef.current?.getTracks().forEach(t => t.stop()); streamRef.current = null; setCameraFallbackHint('未能开启实时摄像头，请检查微信相机权限，或直接点下方「拍吊牌照片识别」'); }
  };

  const tap = (pr: ReplenishmentProductStockDto, color: string, sz: { skuId: string; sizeName: string; stock: string | null }, delta: number) => {
    if (formLocked) return;
    setCart(old => {
      const next = Math.min(9999, Math.max(0, (old[sz.skuId]?.quantity ?? 0) + delta)), c = { ...old };
      if (!next) delete c[sz.skuId]; else c[sz.skuId] = { skuId: sz.skuId, productCode: pr.productCode, productName: pr.productName, colorName: color, sizeName: sz.sizeName, quantity: next, stockRef: sz.stock };
      return c;
    });
  };
  const openQtyEditor = (pr: ReplenishmentProductStockDto, colorLabel: string, sz: { skuId: string; sizeName: string; stock: string | null }) => { if (!formLocked) setQtyEdit({ target: { product: pr, colorLabel, size: sz }, draft: String(cart[sz.skuId]?.quantity ?? 0), error: '' }); };
  const commitQtyEdit = (overrideVal?: number) => {
    if (!qtyEdit) return;
    const { product, colorLabel, size } = qtyEdit.target;
    let num = overrideVal ?? 0;
    if (overrideVal === undefined) {
      const t = qtyEdit.draft.trim();
      if (!/^\d{1,4}$/.test(t)) { setQtyEdit(prev => (prev ? { ...prev, error: '请输入 0 至 9999 的整数' } : null)); return; }
      num = Number(t);
    }
    setCart(old => { const c = { ...old }; if (!num) delete c[size.skuId]; else c[size.skuId] = { skuId: size.skuId, productCode: product.productCode, productName: product.productName, colorName: colorLabel, sizeName: size.sizeName, quantity: num, stockRef: size.stock }; return c; });
    setQtyEdit(null);
  };

  const submit = async () => {
    const items = Object.values(cart).map(i => ({ skuId: i.skuId, quantity: i.quantity }));
    if (!hallId) { showToast('请选择所属门店'); return; }
    if (!items.length && !note.trim()) { showToast('请先轻点尺码选货，或在备注栏填写需求'); return; }
    setBusy(true); setPendingSubmit(true);
    const reqKey = submitKey.current; saveMobilePendingCreate({ key: reqKey, hallId, authorName, note, cart });
    try {
      const r = await client.createOrder({ hallId, authorName, note, clientRequestKey: reqKey, items });
      removeMobilePendingCreate(reqKey); setPendingSubmit(false); submitKey.current = `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      setCart({}); setNote(''); setActiveProduct(null); setSearch(''); setSubTab('list');
      const bufMins = Math.max(0, Math.round((new Date(r.order.printReadyAt).getTime() - new Date(r.order.createdAt).getTime()) / 60000));
      showToast(r.order.status === 'WITHDRAWN' ? `原补货单 ${r.order.number} 已创建并已撤回` : r.order.canWithdraw && bufMins > 0 ? `已提交 ${r.order.number}！${bufMins} 分钟内可撤回` : `已提交 ${r.order.number}`);
      setListTick(v => v + 1);
    } catch (e) {
      if (e instanceof ReplenishmentHttpError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429) { removeMobilePendingCreate(reqKey); setPendingSubmit(false); }
      showToast(e instanceof Error ? e.message : '提交失败，请重试确认');
    } finally { setBusy(false); }
  };

  const executeWithdraw = async (target: WithdrawConfirmTarget) => {
    if (formLocked) return;
    setWithdrawConfirm(null); setBusy(true);
    try { localStorage.setItem(`${LS_RETRY_PREFIX}${target.id}`, JSON.stringify({ id: target.id, number: target.number, hallId: target.hallId })); } catch {}
    setRetryWithdraws(readMobileRetries());
    try {
      const r = await client.withdrawOrder(target.id, target.hallId), next: Record<string, CartItem> = {};
      for (const l of r.order.lines) next[l.skuId] = { skuId: l.skuId, productCode: l.productCode, productName: l.productName, colorName: colorLabelOf(l), sizeName: l.sizeName, quantity: l.quantity, stockRef: l.sourceStock ?? null };
      try { localStorage.removeItem(`${LS_RETRY_PREFIX}${target.id}`); } catch {}
      setRetryWithdraws(readMobileRetries()); setHallId(r.order.hallId); setAuthorName(r.order.authorName === '未填写' ? '' : r.order.authorName); setCart(next); setNote(r.order.note); setSubTab('form');
      showToast(`已撤回 ${r.order.number}，原单明细已带回填单页`); setListTick(v => v + 1);
    } catch (e) {
      if (e instanceof ReplenishmentHttpError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) { try { localStorage.removeItem(`${LS_RETRY_PREFIX}${target.id}`); } catch {} setRetryWithdraws(readMobileRetries()); setListTick(v => v + 1); }
      showToast(e instanceof Error ? e.message : '撤回失败，可点上方「重试恢复」找回原单');
    } finally { setBusy(false); }
  };

  const loadOrderDetail = async (order: ReplenishmentOrderSummaryDto) => {
    const id = order.id;
    if (detailLoadingIds.has(id)) return;
    setDetailLoadingIds(prev => new Set(prev).add(id)); setDetailErrById(prev => { const n = { ...prev }; delete n[id]; return n; });
    try { const res = await client.getOrderDetail(id, order.hallId); setDetailById(prev => ({ ...prev, [id]: res.order })); }
    catch (e) { setDetailErrById(prev => ({ ...prev, [id]: e instanceof Error ? e.message : '明细加载失败' })); }
    finally { setDetailLoadingIds(prev => { const n = new Set(prev); n.delete(id); return n; }); }
  };
  const toggleOrderDetail = async (order: ReplenishmentOrderSummaryDto) => {
    const id = order.id;
    if (expandedOrders.has(id)) { setExpandedOrders(prev => { const n = new Set(prev); n.delete(id); return n; }); return; }
    setExpandedOrders(prev => new Set(prev).add(id));
    if (!detailById[id]) await loadOrderDetail(order);
  };

  if (linkError) return <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f7f8fa', padding: 24 }}><div style={{ background: '#ffffff', border: '1px solid #e5e6eb', borderRadius: 6, padding: 24, textAlign: 'center', maxWidth: 340, width: '100%' }}><div style={{ fontSize: 16, fontWeight: 600, marginBottom: 8, color: '#1d2129' }}>杰卫亚补货表链接不可用</div><div style={{ fontSize: 13, color: '#86909c' }}>{linkError}</div></div></div>;

  const storeName = stores.find(s => s.hallId === hallId)?.hallName ?? (hallId ? '原提交门店' : '请选择门店');
  const cartList = Object.values(cart), totalQty = cartList.reduce((a, b) => a + b.quantity, 0), styleCount = new Set(cartList.map(i => i.productCode)).size, pendingCount = orders.filter(o => o.status === 'PENDING').length, hasDraft = cartList.length > 0 || note.trim().length > 0;
  const groupedCart = (() => { const m = new Map<string, { code: string; color: string; pairs: string[]; total: number; skuIds: string[] }>(); for (const it of cartList) { const k = `${it.productCode}|${it.colorName}`; if (!m.has(k)) m.set(k, { code: it.productCode, color: it.colorName, pairs: [], total: 0, skuIds: [] }); const r = m.get(k)!; r.pairs.push(`${it.sizeName}×${it.quantity}`); r.total += it.quantity; r.skuIds.push(it.skuId); } return [...m.values()]; })();
  const colorObj = activeProduct?.colors.find(c => colorKeyOf(c) === activeColor) ?? activeProduct?.colors[0] ?? null;
  const hasOver = colorObj ? colorObj.sizes.some(sz => sz.stock !== null && BigInt(cart[sz.skuId]?.quantity ?? 0) > BigInt(sz.stock)) : false;

  const handleRetryBannerClick = (rw: WithdrawConfirmTarget) => {
    if (busy) return;
    if (hasDraft) setWithdrawConfirm({ ...rw, isRetry: true });
    else void executeWithdraw(rw);
  };
  const retryBanners = retryWithdraws.map(rw => (
    <div key={rw.id} className="mrp-warn-bar">
      <span>刚才撤回 {rw.number} 未收到确认，点右侧可安全找回原单</span>
      <button type="button" disabled={busy} onClick={() => handleRetryBannerClick(rw)} className="mrp-warn-btn">重试恢复</button>
    </div>
  ));

  return (
    <div className="mrp-shell">
      <style>{MOBILE_CSS}</style>
      <div className="mrp-header">
        <div className="mrp-title">杰卫亚补货表</div>
        <div className="mrp-tabs">
          <button type="button" disabled={busy} onClick={() => setSubTab('form')} className={`mrp-tab${subTab === 'form' ? ' is-active' : ''}`}>填补货单</button>
          <button type="button" disabled={busy} onClick={() => setSubTab('list')} className={`mrp-tab${subTab === 'list' ? ' is-active' : ''}`}>本店进度{pendingCount > 0 ? <span className="mrp-tab-badge">{pendingCount}</span> : null}</button>
        </div>
      </div>

      {toast && <div style={{ position: 'fixed', top: 64, left: '50%', transform: 'translateX(-50%)', zIndex: 80, background: 'rgba(29,33,41,0.92)', color: '#ffffff', padding: '8px 14px', borderRadius: 6, fontSize: 12, maxWidth: '88vw', textAlign: 'center' }}>{toast}</div>}

      {storeSheetOpen && (
        <div role="dialog" aria-modal="true" aria-label="选择所属门店" className="mrp-sheet-mask" onClick={() => setStoreSheetOpen(false)}>
          <div className="mrp-sheet" onClick={e => e.stopPropagation()}>
            <div className="mrp-sheet-head">
              <strong style={{ fontSize: 15 }}>选择所属门店</strong>
              <button type="button" aria-label="关闭门店选择" onClick={() => setStoreSheetOpen(false)} style={{ border: 0, background: 'transparent', color: '#4e5969', fontSize: 13, cursor: 'pointer', padding: '4px 6px' }}>关闭</button>
            </div>
            <div style={{ padding: '10px 12px 6px' }}>
              <div className="mrp-search-wrap">
                <input type="text" autoFocus className="mrp-input" style={{ paddingRight: 32 }} value={storeQuery} onChange={e => setStoreQuery(e.target.value)} placeholder="搜索门店名称、城市或首字母" />
                {storeQuery && <button type="button" aria-label="清空门店搜索" onClick={() => setStoreQuery('')} className="mrp-clear-btn"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 4l8 8M12 4l-8 8" /></svg></button>}
              </div>
            </div>
            <div className="mrp-sheet-list">
              {!filteredStores.length ? <div style={{ padding: 24, textAlign: 'center', fontSize: 13, color: '#86909c' }}>未找到匹配门店</div> : filteredStores.map(opt => (
                <button key={opt.value} type="button" className={`mrp-store-opt${opt.value === hallId ? ' is-selected' : ''}`} onClick={() => { setHallId(opt.value); setStoreSheetOpen(false); setStoreQuery(''); }}>
                  <span>{opt.label}</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0, fontSize: 12, color: opt.value === hallId ? '#165dff' : '#86909c' }}>{opt.meta ?? ''}{opt.value === hallId ? ' ✓' : ''}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {scanning && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 60, background: '#000000', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '20px 16px calc(24px + env(safe-area-inset-bottom, 0px))' }}>
          {!cameraFallbackHint ? (
            <div style={{ position: 'relative', width: '100%', maxWidth: 480, flex: 1, maxHeight: '66vh', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderRadius: 6 }}>
              <video ref={videoRef} playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              <div aria-hidden="true" style={{ position: 'absolute', left: '8%', right: '8%', top: '28%', height: '44%', border: '2px solid rgba(22,93,255,0.9)', borderRadius: 6, boxShadow: '0 0 0 9999px rgba(0,0,0,0.45)', pointerEvents: 'none' }} />
            </div>
          ) : (
            <div style={{ background: 'rgba(255,255,255,0.1)', color: '#ffffff', borderRadius: 6, padding: '18px 16px', maxWidth: 320, textAlign: 'center', fontSize: 13, lineHeight: 1.6 }}>{cameraFallbackHint}</div>
          )}
          <div style={{ color: '#ffffff', fontSize: 13, marginTop: 14, textAlign: 'center' }}>{cameraFallbackHint ? '支持拍一张清晰的吊牌条码照本地识别' : '将吊牌一维条码对准蓝框（支持苹果/安卓微信）'}</div>
          <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
            <label style={{ padding: '8px 16px', borderRadius: 4, background: '#165dff', color: '#ffffff', fontSize: 13, fontWeight: 500, cursor: 'pointer' }}>
              拍吊牌照片识别
              <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; void decodeBarcodeFromPhotoFile(f); }} />
            </label>
            <button type="button" onClick={stopCamera} style={{ padding: '8px 18px', borderRadius: 4, border: '1px solid rgba(255,255,255,0.65)', background: 'transparent', color: '#ffffff', fontSize: 13, cursor: 'pointer' }}>关闭</button>
          </div>
        </div>
      )}

      {qtyEdit && (
        <div role="dialog" aria-modal="true" aria-label="调整补货件数" onClick={() => setQtyEdit(null)} style={{ position: 'fixed', inset: 0, zIndex: 70, background: 'rgba(29,33,41,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#ffffff', borderRadius: 6, width: '100%', maxWidth: 320, padding: 16, boxShadow: '0 10px 28px rgba(0,0,0,0.18)', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div><div style={{ fontSize: 15, fontWeight: 600 }}>修改补货件数</div><div style={{ fontSize: 12, color: '#86909c', marginTop: 3 }}>{qtyEdit.target.product.productCode} · {qtyEdit.target.colorLabel} / {qtyEdit.target.size.sizeName}（总仓余 {qtyEdit.target.size.stock ?? '—'}）</div></div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button type="button" aria-label="减少一件" onClick={() => setQtyEdit(prev => prev ? { ...prev, draft: String(Math.max(0, (Number(prev.draft) || 0) - 1)), error: '' } : null)} style={{ width: 36, height: 36, borderRadius: 4, border: '1px solid #d9dfe8', background: '#f7f8fa', fontSize: 18, color: '#1d2129', cursor: 'pointer' }}>−</button>
              <input type="text" inputMode="numeric" autoFocus aria-label="补货件数" value={qtyEdit.draft} onChange={e => setQtyEdit(prev => prev ? { ...prev, draft: e.target.value, error: '' } : null)} onKeyDown={e => { if (e.key === 'Enter') commitQtyEdit(); }} style={{ flex: 1, height: 36, textAlign: 'center', borderRadius: 4, border: '1px solid #165dff', fontSize: 16, fontWeight: 600, fontVariantNumeric: 'tabular-nums', outline: 'none' }} />
              <button type="button" aria-label="增加一件" onClick={() => setQtyEdit(prev => prev ? { ...prev, draft: String(Math.min(9999, (Number(prev.draft) || 0) + 1)), error: '' } : null)} style={{ width: 36, height: 36, borderRadius: 4, border: '1px solid #d9dfe8', background: '#f7f8fa', fontSize: 18, color: '#1d2129', cursor: 'pointer' }}>+</button>
            </div>
            {qtyEdit.error && <div style={{ fontSize: 12, color: '#cb2634' }}>{qtyEdit.error}</div>}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <button type="button" onClick={() => commitQtyEdit(0)} style={{ border: 0, background: 'transparent', color: '#cb2634', fontSize: 13, fontWeight: 500, cursor: 'pointer', padding: '6px 4px' }}>清零移除</button>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" onClick={() => setQtyEdit(null)} style={{ border: '1px solid #d9dfe8', background: '#ffffff', color: '#4e5969', borderRadius: 4, padding: '7px 14px', fontSize: 13, cursor: 'pointer' }}>取消</button>
                <button type="button" onClick={() => commitQtyEdit()} style={{ border: 0, background: '#165dff', color: '#ffffff', borderRadius: 4, padding: '7px 16px', fontSize: 13, fontWeight: 500, cursor: 'pointer' }}>确定</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {withdrawConfirm && (
        <div role="dialog" aria-modal="true" aria-label={withdrawConfirm.isRetry ? '确认覆盖当前草稿' : '确认撤回补货单'} onClick={() => setWithdrawConfirm(null)} style={{ position: 'fixed', inset: 0, zIndex: 70, background: 'rgba(29,33,41,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#ffffff', borderRadius: 6, width: '100%', maxWidth: 320, padding: 16, boxShadow: '0 10px 28px rgba(0,0,0,0.18)', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 15, fontWeight: 600 }}>{withdrawConfirm.isRetry ? '确认重试恢复原单？' : '确认撤回补货单？'}</div>
            <div style={{ fontSize: 13, color: '#4e5969', lineHeight: 1.6 }}>
              {withdrawConfirm.isRetry
                ? <>继续恢复 <strong style={{ fontFamily: 'monospace' }}>{withdrawConfirm.number}</strong> 的原单明细将覆盖当前填单页草稿，确认继续吗？</>
                : <>撤回 <strong style={{ fontFamily: 'monospace' }}>{withdrawConfirm.number}</strong> 后，原单将作废，已填货品与备注会自动带回填单页方便修改重提。</>}
            </div>
            {hasDraft && <div style={{ background: '#ffece8', color: '#cb2634', border: '1px solid #fbaca3', borderRadius: 4, padding: '8px 10px', fontSize: 12, lineHeight: 1.5 }}>注意：当前填单页还有未提交的内容（{totalQty > 0 ? `共 ${totalQty} 件` : '含备注'}），继续操作将覆盖当前草稿。</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" onClick={() => setWithdrawConfirm(null)} style={{ border: '1px solid #d9dfe8', background: '#ffffff', color: '#4e5969', borderRadius: 4, padding: '7px 14px', fontSize: 13, cursor: 'pointer' }}>{withdrawConfirm.isRetry ? '暂不恢复' : '先不撤回'}</button>
              <button type="button" onClick={() => void executeWithdraw(withdrawConfirm)} style={{ border: 0, background: '#cb2634', color: '#ffffff', borderRadius: 4, padding: '7px 16px', fontSize: 13, fontWeight: 500, cursor: 'pointer' }}>{withdrawConfirm.isRetry ? '确认恢复并覆盖' : hasDraft ? '确认撤回并覆盖' : '确认撤回'}</button>
            </div>
          </div>
        </div>
      )}

      {subTab === 'form' ? (
        <>
          <div className="mrp-body">
            {retryBanners}
            {pendingSubmit && !busy && <div className="mrp-warn-bar"><span>上次提交没收到服务器回复，已锁住当前内容防止重复下单；请直接点底部「重试确认提交」核实结果。</span></div>}
            <div className="mrp-card" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div style={{ minWidth: 0 }}>
                <div className="mrp-field-label">门店 <span style={{ color: '#cb2634' }}>*</span></div>
                <button type="button" disabled={formLocked} aria-label="选择所属门店" onClick={() => { setStoreQuery(''); setStoreSheetOpen(true); }} className="mrp-store-btn">
                  <span>{storeName}</span>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#86909c" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}><path d="M6 9l6 6 6-6" /></svg>
                </button>
              </div>
              <div style={{ minWidth: 0 }}>
                <div className="mrp-field-label">填写人（选填）</div>
                <input disabled={formLocked} type="text" value={authorName} onChange={e => setAuthorName(e.target.value)} placeholder="姓名" className="mrp-input" />
              </div>
            </div>
            <div className="mrp-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, position: 'relative' }}>
                <div className="mrp-search-wrap">
                  <input disabled={formLocked} type="text" value={search} onChange={e => onSearch(e.target.value)} placeholder="输入货号查多立方库存" className="mrp-input mrp-search-input" />
                  {search && !formLocked && (
                    <button type="button" aria-label="清空搜索" onClick={clearSearch} className="mrp-clear-btn">
                      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
                    </button>
                  )}
                  {suggestions.length > 0 && !formLocked && (
                    <div style={{ position: 'absolute', left: 0, right: 0, top: '100%', marginTop: 4, zIndex: 30, background: '#ffffff', border: '1px solid #e5e6eb', borderRadius: 6, boxShadow: '0 4px 12px rgba(15,23,42,0.08)', maxHeight: 240, overflowY: 'auto' }}>
                      {suggestions.map(pr => (
                        <button key={pr.productId} type="button" onMouseDown={e => { e.preventDefault(); pickProd(pr); }} style={{ width: '100%', textAlign: 'left', padding: '10px 12px', border: 0, borderBottom: '1px solid #f0f1f4', background: '#ffffff', display: 'flex', justifyContent: 'space-between', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><strong style={{ fontFamily: 'monospace' }}>{pr.productCode}</strong><span style={{ color: '#86909c', marginLeft: 6, fontSize: 12 }}>{pr.productName}</span></span>
                          <span style={{ color: '#165dff', flexShrink: 0, marginLeft: 8, fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>余 {pr.totalStock === null ? '—' : pr.totalStock}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <button type="button" disabled={formLocked} onClick={() => void startScan()} className="mrp-scan-btn">扫吊牌</button>
              </div>
              {activeProduct && colorObj && (
                <div style={{ borderTop: '1px solid #f0f1f4', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{activeProduct.productCode} · {activeProduct.productName}</span>
                    <button type="button" onClick={() => { setActiveProduct(null); setSearch(''); }} style={{ border: 0, background: 'transparent', color: '#165dff', fontSize: 12, flexShrink: 0, cursor: 'pointer' }}>搜下一款</button>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {activeProduct.colors.map(c => {
                      const ck = colorKeyOf(c), lbl = colorLabelOf(c), pCnt = c.sizes.reduce((a, sz) => a + (cart[sz.skuId]?.quantity ?? 0), 0), act = ck === colorKeyOf(colorObj);
                      return <button key={ck} type="button" onClick={() => setActiveColor(ck)} className={`mrp-color-btn${act ? ' is-active' : ''}`}>{lbl}{pCnt > 0 ? ` · ${pCnt}` : ''}</button>;
                    })}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
                    {colorObj.sizes.map(sz => {
                      const lbl = colorLabelOf(colorObj), q = cart[sz.skuId]?.quantity ?? 0, over = sz.stock !== null && BigInt(q) > BigInt(sz.stock), isZero = sz.stock !== null && BigInt(sz.stock) <= 0n;
                      return (
                        <div key={sz.skuId} onClick={() => tap(activeProduct, lbl, sz, 1)} className={`mrp-size-cell${q > 0 ? (over ? ' is-over' : ' is-picked') : ''}`}>
                          {q > 0 && <button type="button" aria-label={`减少 ${sz.sizeName}`} onClick={e => { e.stopPropagation(); tap(activeProduct, lbl, sz, -1); }} style={{ position: 'absolute', top: -8, right: -8, width: 24, height: 24, border: 0, background: 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}><span style={{ width: 16, height: 16, borderRadius: 4, background: '#4e5969', color: '#ffffff', fontSize: 12, lineHeight: '16px', textAlign: 'center' }}>−</span></button>}
                          <div style={{ fontSize: 12, fontWeight: 600, color: '#1d2129' }}>{sz.sizeName}</div>
                          <div className={`mrp-size-stock${isZero ? ' is-zero' : ''}`}>余{sz.stock === null ? '—' : sz.stock}</div>
                          {q > 0 && <button type="button" onClick={e => { e.stopPropagation(); openQtyEditor(activeProduct, lbl, sz); }} className="mrp-size-badge">×{q}</button>}
                        </div>
                      );
                    })}
                  </div>
                  {hasOver && <div className="mrp-warn-bar" style={{ padding: '6px 10px' }}><span>含超多立方余量尺码，仍可提交，以仓库实配为准</span></div>}
                </div>
              )}
            </div>
            <div className="mrp-card mrp-card--flush">
              <div style={{ padding: '9px 12px', borderBottom: '1px solid #f0f1f4', display: 'flex', justifyContent: 'space-between', fontSize: 12 }}><span style={{ fontWeight: 600 }}>已添加补货</span><span style={{ color: '#86909c', fontVariantNumeric: 'tabular-nums' }}>{styleCount} 款 · {totalQty} 件</span></div>
              {!groupedCart.length ? <div style={{ padding: 14, textAlign: 'center', fontSize: 12, color: '#86909c' }}>暂未添加货品，在上方输货号或扫吊牌轻点尺码即可加入</div> : (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <tbody>
                    {groupedCart.map(r => (
                      <tr key={`${r.code}-${r.color}`} style={{ borderBottom: '1px solid #f0f1f4' }}>
                        <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}><strong style={{ fontFamily: 'monospace' }}>{r.code}</strong> {r.color}</td>
                        <td style={{ padding: '8px 6px', color: '#4e5969' }}>{r.pairs.join('、')}</td>
                        <td style={{ padding: '8px 6px', textAlign: 'right', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{r.total}</td>
                        <td style={{ padding: '8px 10px', textAlign: 'right' }}><button type="button" disabled={formLocked} onClick={() => setCart(old => { const c = { ...old }; for (const id of r.skuIds) delete c[id]; return c; })} style={{ border: 0, background: 'transparent', color: '#cb2634', cursor: 'pointer' }}>删</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="mrp-card"><div style={{ fontSize: 12, fontWeight: 500, marginBottom: 6, color: '#4e5969' }}>备注 / 辅料需求</div><textarea disabled={formLocked} rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="衣架、手提袋、急件说明等（仅填备注也可提交）" className="mrp-textarea" /></div>
          </div>
          <div className="mrp-footer">
            <div style={{ fontSize: 14, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>共 {totalQty} 件</div>
            <button type="button" disabled={busy} onClick={() => void submit()} className="mrp-submit-btn">{busy ? '提交中…' : pendingSubmit ? '重试确认提交' : `提交至 ${storeName}`}</button>
          </div>
        </>
      ) : (
        <div className="mrp-body mrp-body--list">
          {retryBanners}
          {ordersErr ? <div style={{ padding: 28, textAlign: 'center', color: '#cb2634', fontSize: 13 }}>{ordersErr}</div> : !orders.length ? <div style={{ padding: 40, textAlign: 'center', color: '#86909c', fontSize: 13 }}>本店暂无补货记录</div> : orders.map(o => {
            const isDone = o.status === 'COMPLETED', isExpanded = expandedOrders.has(o.id), detail = detailById[o.id], detailLoading = detailLoadingIds.has(o.id), detailErr = detailErrById[o.id], groupedLines = detail ? groupDetailLines(detail.lines) : [];
            return (
              <div key={o.id} className="mrp-card" style={{ fontSize: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span style={{ fontFamily: 'monospace', fontWeight: 600, fontSize: 13 }}>{o.number}</span>
                  <span className={`mrp-status ${isDone ? 'mrp-status--done' : 'mrp-status--pending'}`}>{isDone ? '已完成' : '待处理'}</span>
                </div>
                <div style={{ color: '#86909c', marginBottom: 6, fontVariantNumeric: 'tabular-nums' }}>{formatBeijingTime(o.createdAt)} · {o.authorName} · 共 {o.totalQuantity} 件</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, flex: 1 }}>{o.categories.length ? o.categories.map(c => <span key={c.categoryName} style={{ background: '#f2f3f5', color: '#4e5969', padding: '2px 7px', borderRadius: 4 }}>{c.categoryName} {c.quantity}</span>) : <span style={{ color: '#86909c' }}>仅备注</span>}</div>
                  {o.totalQuantity > 0 && <button type="button" onClick={() => void toggleOrderDetail(o)} style={{ border: '1px solid #bed5ff', background: '#e8f3ff', color: '#165dff', borderRadius: 4, padding: '3px 8px', fontSize: 11, fontWeight: 500, flexShrink: 0, cursor: 'pointer' }}>{isExpanded ? '收起明细 ▴' : '看明细 ▾'}</button>}
                </div>
                {isExpanded && (
                  <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 4, background: '#f7f8fa', border: '1px solid #f0f1f4' }}>
                    {detailLoading ? <div style={{ color: '#86909c', textAlign: 'center', padding: '6px 0' }}>正在加载商品明细…</div> : detailErr ? <div style={{ color: '#cb2634', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><span>{detailErr}</span><button type="button" onClick={() => void loadOrderDetail(o)} style={{ border: 0, background: 'transparent', color: '#165dff', cursor: 'pointer' }}>重试</button></div> : !groupedLines.length ? <div style={{ color: '#86909c' }}>无具体款号明细</div> : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>{groupedLines.map(row => <div key={`${row.code}-${row.color}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, borderBottom: '1px dashed #e5e6eb', paddingBottom: 5 }}><div style={{ minWidth: 0, flex: 1 }}><div><strong style={{ fontFamily: 'monospace', color: '#1d2129' }}>{row.code}</strong><span style={{ color: '#4e5969', marginLeft: 6 }}>{row.color}</span></div><div style={{ color: '#4e5969', marginTop: 2 }}>{row.pairs.join('、')}</div></div><strong style={{ color: '#1d2129', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>{row.total}件</strong></div>)}</div>
                    )}
                  </div>
                )}
                {o.note && <div style={{ color: '#86909c', marginTop: 6 }}>备注：{o.note}</div>}
                {o.canWithdraw && o.source === 'WECHAT' && <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid #f0f1f4', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><span className="mrp-status mrp-status--info">缓冲期内可撤回</span><button type="button" disabled={formLocked} onClick={() => setWithdrawConfirm({ id: o.id, number: o.number, hallId: o.hallId })} style={{ border: 0, background: 'transparent', color: '#cb2634', fontWeight: 500, cursor: 'pointer', fontSize: 12 }}>撤回</button></div>}
                {isDone && o.trackings.map((tk, idx) => { const tr = tracksByNo[tk.no]; return <div key={tk.no} style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid #f0f1f4' }}><div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}><span style={{ fontFamily: 'monospace', fontWeight: 500 }}>{o.trackings.length > 1 ? `箱${idx + 1} · ` : ''}{tk.carrier} {tk.no}</span><button type="button" onClick={() => { void navigator.clipboard?.writeText(tk.no).catch(() => {}); showToast(`已复制 ${tk.no}`); }} style={{ border: 0, background: 'transparent', color: '#165dff', cursor: 'pointer' }}>复制</button></div>{tr?.tracks.length ? <div style={{ background: '#f7f8fa', borderRadius: 4, padding: 8, color: '#4e5969' }}>{tr.tracks[0]!.time} {tr.tracks[0]!.description}</div> : <div style={{ background: '#f7f8fa', borderRadius: 4, padding: '6px 8px', display: 'flex', justifyContent: 'space-between', color: '#86909c' }}><span>点击直查完整物流</span><a href={tr?.queryUrl ?? `https://www.kuaidi100.com/chaxun?nu=${encodeURIComponent(tk.no)}`} target="_blank" rel="noopener noreferrer" style={{ color: '#165dff', textDecoration: 'none' }}>查轨迹 →</a></div>}</div>; })}
                {isDone && !o.trackings.length && <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid #f0f1f4', color: '#86909c' }}>已完成（无单号 / 自送）</div>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function mountPublicReplenishMobile(token: string): { dispose(): void } {
  document.title = '杰卫亚补货表';
  document.documentElement.removeAttribute('data-replica-starting');
  document.getElementById('replica-startup')?.remove();
  document.getElementById('replica-startup-style')?.remove();
  const host = document.createElement('div'); host.id = 'naijue-public-replenish';
  document.body.replaceChildren(host);
  const root = createRoot(host);
  root.render(<MobileReplenishApp client={createPublicReplenishmentClient(token)} />);
  return { dispose() { root.unmount(); } };
}
