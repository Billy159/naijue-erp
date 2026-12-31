import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  createPublicMobileColorPhotoClient,
  type ColorPhotoDto,
  type ColorPhotoQueueItemDto,
  type ColorPhotoSlot,
  type ProductColorPhotosDto,
  type RetouchedProductImageDto,
} from '../products/color-photo-client.ts';
import { decodeBarcodeFromRgba } from '../products/barcode-decoder.ts';

type FixedSlot = 'FRONT' | 'BACK' | 'HANG_TAG';
const FIXED_SLOTS: readonly { readonly slot: FixedSlot; readonly title: string; readonly key: 'front' | 'back' | 'hangTag' }[] = [
  { slot: 'FRONT', title: '正面图', key: 'front' },
  { slot: 'BACK', title: '背面图', key: 'back' },
  { slot: 'HANG_TAG', title: '吊牌图', key: 'hangTag' },
];

function MobilePhotoApp({ token }: { readonly token: string }) {
  const client = useMemo(() => createPublicMobileColorPhotoClient(token), [token]);
  const [view, setView] = useState<'queue' | 'shoot'>('queue');
  const [tab, setTab] = useState<'pending' | 'done'>('pending');
  const [query, setQuery] = useState('');
  const [queue, setQueue] = useState<{ pendingCount: number; doneCount: number; hasMore: boolean; items: readonly ColorPhotoQueueItemDto[]; loadedTab?: string; loadedQuery?: string }>({ pendingCount: 0, doneCount: 0, hasMore: false, items: [] });
  const [loadingQueue, setLoadingQueue] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [linkError, setLinkError] = useState('');

  const [activeProduct, setActiveProduct] = useState<ProductColorPhotosDto | null>(null);
  const [activeColorId, setActiveColorId] = useState('');
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [photoNotice, setPhotoNotice] = useState('');
  const [deleting, setDeleting] = useState(false);
  const slotLocks = useRef(new Set<string>());
  const [uploadingSlots, setUploadingSlots] = useState<ReadonlySet<string>>(() => new Set());
  const [pendingDetails, setPendingDetails] = useState<readonly { readonly id: string; readonly productId: string; readonly colorId: string; readonly previewUrl: string }[]>([]);
  const [previewGallery, setPreviewGallery] = useState<{ items: readonly { url: string; label: string; filename: string }[]; index: number; hint?: string } | null>(null);
  const [retouchedTab, setRetouchedTab] = useState<'MAIN' | 'WHITE_TAG' | 'DETAIL'>('MAIN');
  const [savingPhotos, setSavingPhotos] = useState(false);
  const [toast, setToast] = useState('');
  const [scanning, setScanning] = useState(false);
  const isWeChat = useMemo(() => typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent), []);

  const activeProductIdRef = useRef<string | null>(null), scrollTargetColorRef = useRef<string | null>(null), pendingDetailsRef = useRef(pendingDetails);
  pendingDetailsRef.current = pendingDetails;
  const detailSeqRef = useRef(0), queueSeqRef = useRef(0), scanSeqRef = useRef(0), tabRef = useRef(tab), queryRef = useRef(query);
  tabRef.current = tab; queryRef.current = query;
  const debounceTimerRef = useRef<number | undefined>(undefined), skipDebounceQueryRef = useRef<string | null>(null), toastTimer = useRef<number | undefined>(undefined);
  const videoRef = useRef<HTMLVideoElement | null>(null), streamRef = useRef<MediaStream | null>(null), scanTimer = useRef<number | undefined>(undefined);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 2600);
  }, []);

  const loadQueue = useCallback(async (targetTab: 'pending' | 'done', targetQuery: string, append = false, currentCount = 0) => {
    window.clearTimeout(debounceTimerRef.current); debounceTimerRef.current = undefined;
    const seq = ++queueSeqRef.current;
    const isCurrent = () => queueSeqRef.current === seq
      && queryRef.current === targetQuery && tabRef.current === targetTab;
    setLinkError('');
    if (append) setLoadingMore(true); else { setLoadingMore(false); setLoadingQueue(true); }
    try {
      const data = await client.readQueue(targetTab, targetQuery, append ? currentCount : 0, 100);
      if (!isCurrent()) return null;
      setQueue(old => append ? { ...data, items: [...old.items, ...data.items], loadedTab: targetTab, loadedQuery: targetQuery } : { ...data, loadedTab: targetTab, loadedQuery: targetQuery });
      return data;
    } catch (e) {
      if (!isCurrent()) return null;
      if (!append) setQueue(old => ({ ...old, hasMore: false, items: [] }));
      setLinkError(e instanceof Error ? e.message : '加载待拍列表失败');
      return null;
    } finally {
      if (isCurrent()) { if (append) setLoadingMore(false); else setLoadingQueue(false); }
    }
  }, [client]);

  useEffect(() => {
    if (skipDebounceQueryRef.current === query) { skipDebounceQueryRef.current = null; return; }
    setLinkError('');
    setLoadingQueue(true);
    debounceTimerRef.current = window.setTimeout(() => { void loadQueue(tab, query); }, query.trim() ? 220 : 0);
    return () => { window.clearTimeout(debounceTimerRef.current); debounceTimerRef.current = undefined; };
  }, [tab, query, loadQueue]);

  const openItem = useCallback(async (productId: string, colorId: string) => {
    setPhotoNotice('');
    const seq = ++detailSeqRef.current; activeProductIdRef.current = productId; scrollTargetColorRef.current = colorId;
    setView('shoot'); setRetouchedTab('MAIN'); setActiveProduct(null); setActiveColorId(colorId); setLoadingDetail(true);
    try {
      const detail = await client.readProduct(productId);
      if (detailSeqRef.current !== seq || activeProductIdRef.current !== productId) return;
      if (detail.colors.length === 0) {
        showToast('该款暂无启用颜色，请重新选择'); activeProductIdRef.current = null; setActiveProduct(null); setView('queue');
        void loadQueue(tabRef.current, queryRef.current); return;
      }
      const matched = detail.colors.some(c => c.colorId === colorId) ? colorId : detail.colors[0]!.colorId;
      scrollTargetColorRef.current = matched; setActiveProduct(detail); setActiveColorId(matched);
    } catch (e) {
      if (detailSeqRef.current !== seq || activeProductIdRef.current !== productId) return;
      showToast(e instanceof Error ? e.message : '读取商品照片失败'); activeProductIdRef.current = null; setView('queue');
    } finally { if (detailSeqRef.current === seq) setLoadingDetail(false); }
  }, [client, showToast, loadQueue]);

  useEffect(() => {
    if (view !== 'shoot' || !activeProduct || !scrollTargetColorRef.current) return;
    const targetId = scrollTargetColorRef.current; scrollTargetColorRef.current = null;
    if (activeProduct.colors[0]?.colorId === targetId) { window.scrollTo({ top: 0 }); return; }
    window.requestAnimationFrame(() => { document.getElementById(`color-section-${targetId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  }, [view, activeProduct]);
  const scrollToColor = (colorId: string) => { setActiveColorId(colorId); document.getElementById(`color-section-${colorId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };

  const stopScanner = useCallback(() => {
    scanSeqRef.current++; window.clearInterval(scanTimer.current); scanTimer.current = undefined;
    streamRef.current?.getTracks().forEach(t => t.stop()); streamRef.current = null; setScanning(false);
  }, []);
  useEffect(() => {
    window.addEventListener('pagehide', stopScanner);
    return () => {
      window.removeEventListener('pagehide', stopScanner);
      stopScanner();
    };
  }, [stopScanner]);

  const writing = uploadingSlots.size > 0 || pendingDetails.length > 0 || deleting;
  useEffect(() => {
    if (!writing) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [writing]);

  const handleDecodedBarcode = useCallback(async (raw: string) => {
    const code = raw.trim();
    if (!code) return;
    stopScanner();
    if (queryRef.current !== code) skipDebounceQueryRef.current = code;
    queryRef.current = code;
    setQuery(code);
    const data = await loadQueue(tabRef.current, code);
    if (!data) return;
    const hit = data.items.find(i => i.exactBarcodeMatch) ?? null;
    if (hit) { showToast(`扫中：${hit.productCode} ${hit.colorName}`); void openItem(hit.productId, hit.colorId); }
    else showToast(`已识别条码 ${code}，未匹配到启用款色`);
  }, [stopScanner, loadQueue, showToast, openItem]);

  const decodeBarcodeFromPhotoFile = async (file: File | undefined) => {
    if (!file) return;
    showToast('正在识别吊牌条码…');
    try {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas unavailable');
      let w = 0, h = 0;
      let drawn = false;
      if (typeof Image === 'function' && typeof URL?.createObjectURL === 'function') {
        const url = URL.createObjectURL(file);
        try {
          const img = await new Promise<HTMLImageElement>((res, rej) => { const el = new Image(); el.onload = () => res(el); el.onerror = rej; el.src = url; });
          const scale = Math.min(1, 1400 / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
          w = Math.max(1, Math.round((img.naturalWidth || img.width) * scale)); h = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
          canvas.width = w; canvas.height = h; ctx.drawImage(img, 0, 0, w, h);
          drawn = true;
        } catch { /* fallback to createImageBitmap */ } finally { URL.revokeObjectURL(url); }
      }
      if (!drawn && typeof createImageBitmap === 'function') {
        const bm = await createImageBitmap(file);
        try {
          const scale = Math.min(1, 1400 / Math.max(bm.width, bm.height));
          w = Math.max(1, Math.round(bm.width * scale)); h = Math.max(1, Math.round(bm.height * scale));
          canvas.width = w; canvas.height = h; ctx.drawImage(bm, 0, 0, w, h);
          drawn = true;
        } finally { bm.close(); }
      }
      if (!drawn) throw new Error('image decode unavailable');
      const hit = decodeBarcodeFromRgba(ctx.getImageData(0, 0, w, h).data, w, h, true);
      if (hit) await handleDecodedBarcode(hit);
      else showToast('未能识别出条码，请凑近拍清楚吊牌条码或直接输货号');
    } catch { showToast('条码图片读取失败，请重试或直接输货号'); }
  };

  const startScanner = async () => {
    if (!navigator.mediaDevices?.getUserMedia) { showToast('当前环境无法开实时相机，可直接输入货号'); return; }
    const BD = (window as unknown as { BarcodeDetector?: new (opts?: { formats?: string[] }) => { detect(src: HTMLVideoElement): Promise<{ rawValue?: string }[]> } }).BarcodeDetector;
    const myScanSeq = ++scanSeqRef.current; setScanning(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      if (scanSeqRef.current !== myScanSeq) { stream.getTracks().forEach(t => t.stop()); return; }
      streamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
      if (scanSeqRef.current !== myScanSeq) { stream.getTracks().forEach(t => t.stop()); if (streamRef.current === stream) streamRef.current = null; return; }
      const nativeDetector = BD ? new BD({ formats: ['code_128', 'ean_13', 'ean_8', 'code_39', 'qr_code'] }) : null;
      const scanCanvas = document.createElement('canvas');
      const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
      let busyFrame = false;
      scanTimer.current = window.setInterval(async () => {
        if (busyFrame || scanSeqRef.current !== myScanSeq || !videoRef.current || videoRef.current.readyState < 2) return;
        busyFrame = true;
        try {
          let raw: string | null = null;
          if (nativeDetector) { try { raw = (await nativeDetector.detect(videoRef.current))[0]?.rawValue?.trim() || null; } catch { /* fallback */ } }
          if (!raw && scanCtx && videoRef.current.videoWidth > 0 && videoRef.current.videoHeight > 0) {
            const vw = videoRef.current.videoWidth, vh = videoRef.current.videoHeight;
            const sx = Math.floor(vw * 0.08), sw = Math.floor(vw * 0.84), sy = Math.floor(vh * 0.28), sh = Math.floor(vh * 0.44);
            const cw = Math.min(960, sw), ch = Math.max(1, Math.round((sh * cw) / sw));
            scanCanvas.width = cw; scanCanvas.height = ch;
            scanCtx.drawImage(videoRef.current, sx, sy, sw, sh, 0, 0, cw, ch);
            raw = decodeBarcodeFromRgba(scanCtx.getImageData(0, 0, cw, ch).data, cw, ch, false);
          }
          if (scanSeqRef.current !== myScanSeq || !raw) return;
          await handleDecodedBarcode(raw);
        } catch { /* ignore */ } finally { busyFrame = false; }
      }, 240);
    } catch {
      if (scanSeqRef.current !== myScanSeq) return;
      stopScanner();
      showToast('未能打开摄像头，请检查微信相机权限或直接输货号');
    }
  };

  const returnToQueue = () => {
    activeProductIdRef.current = null;
    detailSeqRef.current++;
    setView('queue');
    void loadQueue(tab, query);
  };

  const refreshPhotos = async (productId: string, actionDoneLabel: string) => {
    if (activeProductIdRef.current !== productId) return null;
    const seq = ++detailSeqRef.current;
    const isCurrent = () => detailSeqRef.current === seq && activeProductIdRef.current === productId;
    try {
      const refreshed = await client.readProduct(productId);
      if (!isCurrent()) return null;
      setActiveProduct(refreshed);
      setPhotoNotice('');
      return refreshed;
    } catch {
      if (isCurrent()) setPhotoNotice(actionDoneLabel);
      return null;
    } finally {
      if (isCurrent()) setLoadingDetail(false);
    }
  };

  const uploadingActive = Boolean(activeProduct && (
    [...uploadingSlots].some(key => key.startsWith(`${activeProduct.productId}:`))
    || pendingDetails.some(item => item.productId === activeProduct.productId)
  ));

  const handleUploadFiles = async (targetColorId: string, slot: ColorPhotoSlot, fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || !activeProduct || photoNotice || deleting) return;
    const targetColor = activeProduct.colors.find(c => c.colorId === targetColorId);
    if (!targetColor) return;
    const targetProductId = activeProduct.productId;
    setActiveColorId(targetColorId);
    const wasDone = targetColor.isComplete;
    if (slot === 'DETAIL') {
      const inFlight = pendingDetailsRef.current.filter(d => d.productId === targetProductId && d.colorId === targetColorId).length;
      const files = Array.from(fileList).slice(0, Math.max(0, 5 - targetColor.details.length - inFlight));
      if (files.length === 0) { showToast('细节图已满 5 张'); return; }
      const jobs = files.map((file, i) => ({ id: `pd-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`, productId: targetProductId, colorId: targetColorId, file, previewUrl: typeof URL?.createObjectURL === 'function' ? URL.createObjectURL(file) : '' }));
      setPendingDetails(old => [...old, ...jobs.map(({ id, productId, colorId, previewUrl }) => ({ id, productId, colorId, previewUrl }))]);
      let uploadedCount = 0, lastErr: unknown = null, latestProduct: ProductColorPhotosDto | null = null;
      for (const job of jobs) {
        try {
          await client.upload(targetProductId, targetColorId, 'DETAIL', job.file);
          uploadedCount++;
          latestProduct = await refreshPhotos(targetProductId, '照片已上传');
        } catch (e) {
          lastErr = e;
        } finally {
          if (job.previewUrl) URL.revokeObjectURL(job.previewUrl);
          setPendingDetails(old => old.filter(x => x.id !== job.id));
        }
      }
      if (uploadedCount > 0) void loadQueue(tabRef.current, queryRef.current);
      const updatedColor = latestProduct?.colors.find(c => c.colorId === targetColorId);
      if (lastErr) showToast(uploadedCount > 0 ? `已上传 ${uploadedCount} 张，另有失败：${lastErr instanceof Error ? lastErr.message : '请重试'}` : (lastErr instanceof Error ? lastErr.message : '上传失败，请重试'));
      else if (!wasDone && updatedColor?.isComplete) showToast(`${latestProduct?.productCode ?? activeProduct.productCode} ${updatedColor.colorName} 已拍齐 ✓，已移出待拍列表`);
      else showToast(uploadedCount > 1 ? `已自动上传 ${uploadedCount} 张细节图 ✓` : '细节图已自动上传到线上 ✓');
      return;
    }
    const uploadKey = `${targetProductId}:${targetColorId}:${slot}`;
    if (uploadingSlots.has(uploadKey) || slotLocks.current.has(uploadKey)) return;
    slotLocks.current.add(uploadKey);
    setUploadingSlots(new Set(slotLocks.current));
    try {
      await client.upload(targetProductId, targetColorId, slot, fileList[0]!);
      const refreshed = await refreshPhotos(targetProductId, '照片已上传');
      void loadQueue(tabRef.current, queryRef.current);
      if (!refreshed) return;
      const updatedColor = refreshed.colors.find(c => c.colorId === targetColorId);
      showToast(!wasDone && updatedColor?.isComplete ? `${refreshed.productCode} ${updatedColor.colorName} 已拍齐 ✓，已移出待拍列表` : '已自动上传到线上 ✓');
    } catch (e) {
      showToast(e instanceof Error ? e.message : '上传失败，请重试');
    } finally {
      slotLocks.current.delete(uploadKey);
      setUploadingSlots(new Set(slotLocks.current));
    }
  };

  const openSinglePreview = (url: string, label: string, filename = 'photo.jpg') => setPreviewGallery({ items: [{ url, label, filename }], index: 0 });
  const retouchedLabel = (img: RetouchedProductImageDto, idx: number): string =>
    img.role === 'MAIN' ? (['模特正面', '模特微侧', '模特背面', '细节四宫格', '白底正面'][idx] ?? `主图 ${idx + 1}`)
      : img.role === 'WHITE_BACKGROUND' ? (idx === 0 ? '白底正面' : idx === 1 ? '白底背面' : `白底图 ${idx + 1}`)
        : img.role === 'HANG_TAG' ? '精修吊牌' : img.role === 'DETAIL' ? `详情图 ${idx + 1}` : `精修图 ${idx + 1}`;
  const savePhotosToAlbum = async (items: readonly { url: string; label: string; filename: string }[], startIndex = 0) => {
    if (items.length === 0 || savingPhotos) return;
    if (isWeChat) { setPreviewGallery({ items, index: startIndex, hint: '微信内请长按下方高清图 → 选择「保存到手机」' }); return; }
    setSavingPhotos(true);
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof navigator.canShare === 'function') {
        try {
          const files: File[] = [];
          for (const it of items) { const r = await fetch(it.url); if (r.ok) { const b = await r.blob(); files.push(new File([b], it.filename, { type: b.type || 'image/jpeg' })); } }
          if (files.length > 0 && navigator.canShare({ files })) {
            await navigator.share({ files, title: items.length > 1 ? `保存 ${files.length} 张精修图` : items[0]!.label });
            showToast(files.length > 1 ? `已调起系统保存（共 ${files.length} 张）` : '已调起系统保存到相册');
            return;
          }
        } catch (err) { if (err instanceof DOMException && err.name === 'AbortError') return; }
      }
      for (const it of items) {
        const a = document.createElement('a');
        a.href = `${it.url}${it.url.includes('?') ? '&' : '?'}download=1&name=${encodeURIComponent(it.filename)}`;
        a.download = it.filename; document.body.appendChild(a); a.click(); a.remove();
        if (items.length > 1) await new Promise(r => window.setTimeout(r, 260));
      }
      showToast(items.length > 1 ? `已开始下载 ${items.length} 张精修图` : '已开始下载原图');
    } catch { setPreviewGallery({ items, index: startIndex, hint: '请长按下方图片保存到手机相册' }); } finally { setSavingPhotos(false); }
  };

  const handleDeletePhoto = async (photo: ColorPhotoDto) => {
    if (!activeProduct || uploadingActive || deleting || photoNotice) return;
    const targetProductId = activeProduct.productId;
    setDeleting(true);
    try {
      await client.remove(photo.id);
      const refreshed = await refreshPhotos(targetProductId, '照片已删除');
      if (refreshed) showToast('已删除照片');
      void loadQueue(tabRef.current, queryRef.current);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  const nextPendingProduct = useMemo(() => {
    if (!activeProduct) return null;
    return queue.items.find(i => !i.isComplete && i.productId !== activeProduct.productId) ?? null;
  }, [queue.items, activeProduct]);

  const groupedQueue = useMemo(() => {
    type StyleGroup = { productId: string; productCode: string; productName: string; lastPurchaseDate: string | null; retouchedCount: number; colors: ColorPhotoQueueItemDto[] };
    const byProduct = new Map<string, StyleGroup>();
    for (const item of queue.items) {
      const existing = byProduct.get(item.productId);
      if (existing) {
        existing.colors.push(item);
        existing.retouchedCount = Math.max(existing.retouchedCount, item.retouchedCount ?? 0);
        if (item.lastPurchaseDate && (!existing.lastPurchaseDate || item.lastPurchaseDate > existing.lastPurchaseDate)) {
          existing.lastPurchaseDate = item.lastPurchaseDate;
        }
      } else {
        byProduct.set(item.productId, { productId: item.productId, productCode: item.productCode, productName: item.productName, lastPurchaseDate: item.lastPurchaseDate, retouchedCount: item.retouchedCount ?? 0, colors: [item] });
      }
    }
    const byDate = new Map<string, { label: string; styles: StyleGroup[] }>();
    for (const style of byProduct.values()) {
      const key = style.lastPurchaseDate ?? 'NO_PURCHASE';
      const label = style.lastPurchaseDate ? `${style.lastPurchaseDate} 进货` : '暂无进货单记录';
      const group = byDate.get(key);
      if (group) group.styles.push(style);
      else byDate.set(key, { label, styles: [style] });
    }
    return Array.from(byDate.entries());
  }, [queue.items]);

  const pill = (text: string, ok: boolean) => (
    <span key={text} style={{ fontSize: 11, padding: '2px 6px', borderRadius: 4, background: ok ? '#e8ffea' : '#f2f3f5', color: ok ? '#009a29' : '#86909c', fontWeight: ok ? 600 : 400 }}>{text}</span>
  );

  if (linkError && !query.trim() && !queue.items.length && view === 'queue') {
    return (
      <div style={{ minHeight: '100vh', background: '#f5f6f8', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, fontFamily: '-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif' }}>
        <div style={{ background: '#fff', borderRadius: 16, padding: 24, textAlign: 'center', maxWidth: 340, width: '100%', boxShadow: '0 2px 10px rgba(0,0,0,0.06)' }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: '#1d2129', marginBottom: 8 }}>无法打开商品拍照页</div>
          <div style={{ fontSize: 13, color: '#86909c', marginBottom: 16 }}>{linkError}</div>
          <button type="button" onClick={() => void loadQueue(tab, query)} style={{ border: 0, borderRadius: 10, background: '#165dff', color: '#fff', padding: '10px 20px', fontSize: 14, fontWeight: 600 }}>重试</button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100vh', background: '#f5f6f8', color: '#1d2129', fontFamily: '-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",sans-serif', maxWidth: 520, margin: '0 auto', paddingBottom: view === 'shoot' ? 84 : 24 }}>
      {toast && (
        <div style={{ position: 'fixed', top: 14, left: '50%', transform: 'translateX(-50%)', zIndex: 90, background: 'rgba(29,33,41,0.92)', color: '#fff', padding: '8px 14px', borderRadius: 10, fontSize: 13, fontWeight: 500, whiteSpace: 'nowrap', maxWidth: '90vw', overflow: 'hidden', textOverflow: 'ellipsis', boxShadow: '0 4px 14px rgba(0,0,0,0.18)' }}>
          {toast}
        </div>
      )}

      {view === 'queue' && (
        <div>
          <div style={{ position: 'sticky', top: 0, zIndex: 20, background: '#fff', borderBottom: '1px solid #e5e6eb', padding: '12px 14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
              <div style={{ fontSize: 17, fontWeight: 700 }}>商品拍照上传</div>
              <div style={{ fontSize: 11, color: '#009a29', fontWeight: 600 }}>● 实时同步线上</div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ position: 'relative', flex: 1 }}>
                <input value={query} maxLength={512} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && query.trim()) { const cq = query; void loadQueue(tab, cq).then(d => { if (!d) return; const hit = d.items.find(i => i.exactBarcodeMatch) ?? (d.items.length === 1 ? d.items[0] : null); if (hit) void openItem(hit.productId, hit.colorId); }); } }} placeholder="输货号或扫条码（含已拍完）" style={{ width: '100%', boxSizing: 'border-box', border: '1px solid #e5e6eb', borderRadius: 10, background: '#f5f6f8', padding: '10px 36px 10px 12px', fontSize: 14, outline: 'none' }} />
                {query && <button type="button" onClick={() => setQuery('')} style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', border: 0, background: '#dcdfe6', color: '#4e5969', borderRadius: 99, width: 20, height: 20, fontSize: 12, lineHeight: '20px', padding: 0 }}>×</button>}
              </div>
              <button type="button" onClick={() => void startScanner()} style={{ border: 0, borderRadius: 10, background: '#1d2129', color: '#fff', padding: '0 14px', fontSize: 13, fontWeight: 600, flexShrink: 0 }}>扫条码</button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 }}>
              <div style={{ display: 'inline-flex', background: '#f2f3f5', borderRadius: 9, padding: 3 }}>
                <button type="button" onClick={() => setTab('pending')} style={{ border: 0, borderRadius: 7, padding: '6px 12px', fontSize: 12, fontWeight: tab === 'pending' ? 600 : 400, background: tab === 'pending' ? '#fff' : 'transparent', color: tab === 'pending' ? '#1d2129' : '#86909c' }}>待拍 ({queue.pendingCount})</button>
                <button type="button" onClick={() => setTab('done')} style={{ border: 0, borderRadius: 7, padding: '6px 12px', fontSize: 12, fontWeight: tab === 'done' ? 600 : 400, background: tab === 'done' ? '#fff' : 'transparent', color: tab === 'done' ? '#1d2129' : '#86909c' }}>已拍完 ({queue.doneCount})</button>
              </div>
              <span style={{ fontSize: 11, color: '#86909c' }}>↓ 按进货日期由新到旧</span>
            </div>
          </div>

          <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 14 }}>
            {loadingQueue ? <div style={{ padding: 40, textAlign: 'center', color: '#86909c', fontSize: 13 }}>正在读取线上待拍货品…</div>
              : linkError ? (
                <div role="alert">
                  {linkError}
                  <button type="button" onClick={() => void loadQueue(tab, query)}>重试</button>
                </div>
              ) : groupedQueue.length === 0 ? <div style={{ background: '#fff', borderRadius: 14, padding: 36, textAlign: 'center', color: '#86909c', fontSize: 13 }}>{query.trim() ? `未找到匹配 “${query}” 的商品` : tab === 'pending' ? '太棒了，所有进货商品都已拍完！' : '暂无已拍完的商品'}</div>
                : groupedQueue.map(([key, g]) => (
                  <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0 4px', fontSize: 12, fontWeight: 600, color: '#4e5969' }}><span>📅 {g.label}</span><span style={{ color: '#86909c', fontWeight: 400 }}>{g.styles.length} 款</span></div>
                    {g.styles.map(style => {
                      const firstTarget = style.colors.find(c => !c.isComplete) ?? style.colors[0]!, allDone = style.colors.every(c => c.isComplete), single = style.colors.length === 1 ? style.colors[0]! : null;
                      return (
                        <div key={style.productId} onClick={() => void openItem(style.productId, firstTarget.colorId)} style={{ border: '1px solid #e5e6eb', borderRadius: 14, background: '#fff', padding: '12px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, cursor: 'pointer' }}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span style={{ fontFamily: 'monospace', fontSize: 15, fontWeight: 700, color: '#1d2129' }}>{style.productCode}</span>
                              {single ? <span style={{ fontSize: 13, fontWeight: 600, color: '#165dff', background: '#e8f3ff', padding: '1px 7px', borderRadius: 6 }}>{single.colorName}</span>
                                : <span style={{ fontSize: 11, fontWeight: 600, color: '#4e5969', background: '#f2f3f5', padding: '2px 7px', borderRadius: 6 }}>同款 {style.colors.length} 色</span>}
                              {allDone && <span style={{ fontSize: 11, color: '#009a29', background: '#e8ffea', padding: '1px 6px', borderRadius: 6, fontWeight: 600 }}>已拍完</span>}
                              {style.retouchedCount > 0 && <span style={{ fontSize: 11, color: '#531dab', background: '#f9f0ff', padding: '1px 6px', borderRadius: 6, fontWeight: 600 }}>✨ 已出精修图</span>}
                            </div>
                            <div style={{ fontSize: 12, color: '#86909c', marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{style.productName}</div>
                            {single ? (
                              <div style={{ display: 'flex', gap: 5, marginTop: 7, flexWrap: 'wrap' }}>
                                {pill(single.hasFront ? '正✓' : '正', single.hasFront)}{pill(single.hasBack ? '背✓' : '背', single.hasBack)}{pill(single.hasHangTag ? '牌✓' : '牌', single.hasHangTag)}{pill(`细 ${single.detailCount}/5`, single.detailCount >= 3)}
                              </div>
                            ) : (
                              <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                                {style.colors.map(c => { const dc = (c.hasFront ? 1 : 0) + (c.hasBack ? 1 : 0) + (c.hasHangTag ? 1 : 0) + Math.min(3, c.detailCount); return (
                                  <button key={c.colorId} type="button" onClick={e => { e.stopPropagation(); void openItem(style.productId, c.colorId); }} style={{ border: 0, borderRadius: 7, padding: '3px 8px', fontSize: 12, fontWeight: 600, background: c.isComplete ? '#e8ffea' : '#e8f3ff', color: c.isComplete ? '#009a29' : '#165dff', cursor: 'pointer' }}>{c.colorName}{c.isComplete ? ' ✓' : dc > 0 ? ` ${dc}/6` : ''}</button>
                                ); })}
                              </div>
                            )}
                          </div>
                          <span style={{ fontSize: 12, fontWeight: 600, padding: '7px 11px', borderRadius: 9, background: allDone ? '#f2f3f5' : '#1d2129', color: allDone ? '#4e5969' : '#fff', flexShrink: 0 }}>{allDone ? '查看' : '去拍 →'}</span>
                        </div>
                      );
                    })}
                  </div>
                ))}
            {queue.hasMore && !linkError && !loadingQueue && queue.loadedTab === tab && queue.loadedQuery === query && (
              <button type="button" disabled={loadingMore} onClick={() => void loadQueue(tab, query, true, queue.items.length)} style={{ width: '100%', border: '1px solid #e5e6eb', borderRadius: 12, background: '#fff', color: '#4e5969', padding: '11px 0', fontSize: 13, fontWeight: 600 }}>{loadingMore ? '正在加载更多…' : '加载更多货品'}</button>
            )}
          </div>
        </div>
      )}

      {view === 'shoot' && (() => {
        const doneColors = activeProduct?.colors.filter(c => c.isComplete).length ?? 0;
        const totalColors = activeProduct?.colors.length ?? 0;
        const allColorsDone = totalColors > 0 && doneColors === totalColors;
        return (
        <div>
          <div style={{ position: 'sticky', top: 0, zIndex: 20, background: '#fff', borderBottom: '1px solid #e5e6eb', padding: '10px 12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <button
                type="button"
                onClick={returnToQueue}
                style={{ border: 0, borderRadius: 8, background: '#f2f3f5', color: '#4e5969', padding: '7px 10px', fontSize: 12, fontWeight: 600 }}>
                ← 回待拍
              </button>
              <div style={{ flex: 1, minWidth: 0, textAlign: 'center' }}>
                <div style={{ fontFamily: 'monospace', fontSize: 15, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {activeProduct?.productCode ?? '加载中…'}
                </div>
                <div style={{ fontSize: 11, color: '#86909c', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {activeProduct?.productName ?? ''}
                </div>
              </div>
              <span style={{ fontSize: 11, fontWeight: 600, padding: '4px 8px', borderRadius: 99, background: allColorsDone ? '#e8ffea' : '#fff3e0', color: allColorsDone ? '#009a29' : '#b25e09', flexShrink: 0 }}>
                {totalColors > 1 ? `已齐 ${doneColors}/${totalColors} 色` : allColorsDone ? '已拍完 ✓' : '待拍中'}
              </span>
            </div>

            {photoNotice && (
              <div role="alert" style={{ background: '#fff3e0', color: '#873800', padding: 10, marginTop: 8 }}>
                {photoNotice}，列表刷新失败，请刷新核对。
                {photoNotice === '照片已上传' && '无需重复上传。'}
                <button
                  type="button"
                  onClick={() => {
                    const id = activeProductIdRef.current;
                    if (id) void refreshPhotos(id, photoNotice);
                  }}
                >
                  刷新照片
                </button>
              </div>
            )}
            {activeProduct && activeProduct.colors.length > 1 && (
              <div style={{ display: 'flex', gap: 6, overflowX: 'auto', marginTop: 8, paddingBottom: 2 }}>
                {activeProduct.colors.map(c => {
                  const selected = c.colorId === activeColorId;
                  return (
                    <button key={c.colorId} type="button" onClick={() => scrollToColor(c.colorId)} style={{ flexShrink: 0, border: selected ? '1px solid #1d2129' : '1px solid #e5e6eb', borderRadius: 8, padding: '5px 10px', fontSize: 12, fontWeight: selected ? 600 : 400, background: selected ? '#1d2129' : c.isComplete ? '#e8ffea' : '#f7f8fa', color: selected ? '#fff' : c.isComplete ? '#009a29' : '#4e5969' }}>
                      {c.colorName}{c.isComplete ? ' ✓' : ''}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {loadingDetail || !activeProduct ? (
            <div style={{ padding: 48, textAlign: 'center', color: '#86909c', fontSize: 13 }}>正在读取线上照片…</div>
          ) : (
            <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ borderRadius: 10, padding: '9px 12px', fontSize: 12, background: allColorsDone ? '#e8ffea' : '#e8f3ff', color: allColorsDone ? '#009a29' : '#165dff', fontWeight: 500 }}>
                {allColorsDone
                  ? '✓ 本款全部颜色已拍齐，均已自动移出待拍列表（随时可重拍或补图）'
                  : totalColors > 1
                    ? `本款共 ${totalColors} 个颜色都在本页，上下滑动可一起拍；每色拍齐正/背/吊牌和至少 3 张细节图自动移出待拍`
                    : '拍齐正面、背面、吊牌和至少 3 张细节图后自动移出待拍列表；拍完即传不丢图'}
              </div>

              {(() => {
                const allR = activeProduct.retouchedImages ?? [];
                if (allR.length === 0) return null;
                const mainL = allR.filter(i => i.role === 'MAIN'), wtL = allR.filter(i => i.role === 'WHITE_BACKGROUND' || i.role === 'HANG_TAG'), detL = allR.filter(i => i.role === 'DETAIL');
                const curL = retouchedTab === 'MAIN' ? (mainL.length > 0 ? mainL : allR) : retouchedTab === 'WHITE_TAG' ? wtL : detL;
                const gItems = curL.map((img, idx) => { const lbl = retouchedLabel(img, idx); return { url: img.originalUrl, label: `${activeProduct.productCode} · ${lbl}`, filename: `${activeProduct.productCode}_${lbl}.jpg` }; });
                return (
                  <div style={{ background: '#fff', borderRadius: 14, padding: 14, border: '1px solid #d3adf7', boxShadow: '0 2px 10px rgba(83,29,171,0.06)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div><div style={{ fontSize: 14, fontWeight: 700, color: '#1d2129' }}>✨ 已生成精修成品图</div><div style={{ fontSize: 11, color: '#86909c', marginTop: 2 }}>点图放大看细节，支持一键存到手机相册</div></div>
                      <button type="button" disabled={savingPhotos || gItems.length === 0} onClick={() => void savePhotosToAlbum(gItems, 0)} style={{ border: 0, borderRadius: 9, background: '#531dab', color: '#fff', padding: '7px 11px', fontSize: 12, fontWeight: 600, flexShrink: 0, opacity: savingPhotos ? 0.65 : 1 }}>{savingPhotos ? '准备中…' : `⬇ 一键存本组 (${gItems.length})`}</button>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {([['MAIN', `模特主图 (${mainL.length})`], ['WHITE_TAG', `白底/吊牌 (${wtL.length})`], ['DETAIL', `详情图 (${detL.length})`]] as const).map(([k, txt]) => (
                        <button key={k} type="button" onClick={() => setRetouchedTab(k)} style={{ border: 0, borderRadius: 8, padding: '5px 10px', fontSize: 12, fontWeight: retouchedTab === k ? 600 : 400, background: retouchedTab === k ? '#1d2129' : '#f2f3f5', color: retouchedTab === k ? '#fff' : '#4e5969' }}>{txt}</button>
                      ))}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
                      {curL.map((img, idx) => { const lbl = retouchedLabel(img, idx), it = gItems[idx]!; return (
                        <div key={img.id} style={{ position: 'relative', aspectRatio: img.role === 'DETAIL' ? '3 / 4' : '1 / 1', borderRadius: 10, overflow: 'hidden', border: '1px solid #e5e6eb', background: '#f7f8fa' }}>
                          <img src={img.thumbnailUrl} alt={lbl} onClick={() => setPreviewGallery({ items: gItems, index: idx })} style={{ width: '100%', height: '100%', objectFit: 'cover', cursor: 'pointer' }} />
                          <span style={{ position: 'absolute', top: 6, left: 6, fontSize: 10, padding: '2px 6px', borderRadius: 5, background: 'rgba(29,33,41,0.72)', color: '#fff', fontWeight: 600 }}>{lbl}</span>
                          <button type="button" onClick={e => { e.stopPropagation(); void savePhotosToAlbum([it], 0); }} style={{ position: 'absolute', right: 6, bottom: 6, border: 0, borderRadius: 7, background: 'rgba(255,255,255,0.92)', color: '#1d2129', padding: '4px 8px', fontSize: 11, fontWeight: 600, boxShadow: '0 2px 6px rgba(0,0,0,0.14)' }}>⬇ 存相册</button>
                        </div>
                      ); })}
                    </div>
                  </div>
                );
              })()}

              {activeProduct.colors.map(color => {
                const fixedCount = (color.front ? 1 : 0) + (color.back ? 1 : 0) + (color.hangTag ? 1 : 0);
                const curPending = pendingDetails.filter(d => d.productId === activeProduct.productId && d.colorId === color.colorId);
                const usedCount = color.details.length + curPending.length;
                const remaining = Math.max(0, 5 - usedCount);
                const focused = totalColors > 1 && color.colorId === activeColorId;
                return (
                  <div
                    key={color.colorId}
                    id={`color-section-${color.colorId}`}
                    style={{ scrollMarginTop: 112, background: '#fff', borderRadius: 14, padding: 14, border: focused ? '1.5px solid #165dff' : '1px solid #e5e6eb', display: 'flex', flexDirection: 'column', gap: 12 }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingBottom: 10, borderBottom: '1px solid #f2f3f5' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 15, fontWeight: 700, color: color.isComplete ? '#009a29' : '#165dff', background: color.isComplete ? '#e8ffea' : '#e8f3ff', padding: '3px 10px', borderRadius: 8 }}>{color.colorName}</span>
                        <span style={{ fontSize: 12, color: '#86909c' }}>正背牌 {fixedCount}/3 · 细节 {usedCount}/5</span>
                      </div>
                      <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 99, background: color.isComplete ? '#e8ffea' : '#fff3e0', color: color.isComplete ? '#009a29' : '#b25e09' }}>
                        {color.isComplete ? '已拍齐 ✓' : '待拍中'}
                      </span>
                    </div>

                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 13, fontWeight: 600 }}><span>正面 / 背面 / 吊牌（各 1 张，重拍覆盖）</span><span style={{ color: '#86909c', fontSize: 12 }}>{fixedCount} / 3</span></div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
                        {FIXED_SLOTS.map(({ slot, title, key }) => {
                          const photo = color[key], busy = uploadingSlots.has(`${activeProduct.productId}:${color.colorId}:${slot}`);
                          return (
                            <div key={slot} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              <div style={{ position: 'relative', aspectRatio: '3 / 4', borderRadius: 12, overflow: 'hidden', border: photo ? '1px solid #e5e6eb' : '2px dashed #c9cdd4', background: '#f7f8fa', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
                                {busy ? <div style={{ fontSize: 12, color: '#165dff', fontWeight: 600 }}>上传中…</div>
                                  : photo ? (<>
                                    <img src={photo.thumbnailUrl} alt={title} onClick={() => openSinglePreview(photo.originalUrl, `${activeProduct.productCode} · ${color.colorName} · ${title}`, `${activeProduct.productCode}_${color.colorName}_${title}.jpg`)} style={{ width: '100%', height: '100%', objectFit: 'cover', cursor: 'pointer' }} />
                                    <span style={{ position: 'absolute', top: 4, left: 4, fontSize: 10, padding: '1px 5px', borderRadius: 4, background: 'rgba(0,154,41,0.88)', color: '#fff', fontWeight: 600 }}>{title} ✓</span>
                                    <button
                                      type="button"
                                      disabled={uploadingActive || deleting || Boolean(photoNotice)}
                                      onClick={() => void handleDeletePhoto(photo)}
                                      style={{ position: 'absolute', top: 4, right: 4, border: 0, width: 22, height: 22, borderRadius: 99, background: 'rgba(0,0,0,0.6)', color: '#fff', fontSize: 13, lineHeight: '22px', padding: 0 }}
                                    >
                                      ×
                                    </button>
                                  </>) : (
                                    <label style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, cursor: 'pointer' }}>
                                      <span style={{ fontSize: 22 }}>📷</span><span style={{ fontSize: 12, fontWeight: 600, color: '#4e5969' }}>{title}</span><span style={{ fontSize: 10, color: '#86909c' }}>点击拍照</span>
                                      <input
                                        type="file"
                                        accept="image/*"
                                        capture="environment"
                                        disabled={busy || deleting || Boolean(photoNotice)}
                                        style={{ display: 'none' }}
                                        onChange={e => {
                                          void handleUploadFiles(color.colorId, slot, e.target.files);
                                          e.target.value = '';
                                        }}
                                      />
                                    </label>
                                  )}
                              </div>
                              <div style={{ display: 'flex', gap: 4 }}>
                                <label style={{ flex: 1, textAlign: 'center', fontSize: 11, padding: '5px 0', borderRadius: 7, background: '#1d2129', color: '#fff', fontWeight: 600, cursor: 'pointer' }}>{photo ? '重拍' : '拍照'}
                                  <input
                                    type="file"
                                    accept="image/*"
                                    capture="environment"
                                    disabled={busy || deleting || Boolean(photoNotice)}
                                    style={{ display: 'none' }}
                                    onChange={e => {
                                      void handleUploadFiles(color.colorId, slot, e.target.files);
                                      e.target.value = '';
                                    }}
                                  />
                                </label>
                                <label style={{ padding: '5px 7px', borderRadius: 7, background: '#f2f3f5', color: '#4e5969', fontSize: 11, cursor: 'pointer' }}>相册
                                  <input
                                    type="file"
                                    accept="image/*"
                                    disabled={busy || deleting || Boolean(photoNotice)}
                                    style={{ display: 'none' }}
                                    onChange={e => {
                                      void handleUploadFiles(color.colorId, slot, e.target.files);
                                      e.target.value = '';
                                    }}
                                  />
                                </label>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div style={{ paddingTop: 10, borderTop: '1px solid #f2f3f5' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                        <div><div style={{ fontSize: 13, fontWeight: 600 }}>细节图 / 详情图（至少 3 张，最多 5 张）</div><div style={{ fontSize: 11, color: '#86909c', marginTop: 2 }}>可拍领口、袖口、拉链、面料等细节，上传中可直接拍下一张</div></div>
                        <span style={{ fontSize: 12, fontWeight: 600, padding: '2px 8px', borderRadius: 99, background: usedCount >= 3 ? '#e8ffea' : '#fff3e0', color: usedCount >= 3 ? '#009a29' : '#b25e09' }}>{usedCount} / 5</span>
                      </div>
                      {remaining > 0 && (
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
                          <label style={{ textAlign: 'center', padding: '9px 0', borderRadius: 10, background: '#f2f3f5', color: '#1d2129', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>📷 现拍 1 张
                            <input
                              type="file"
                              accept="image/*"
                              capture="environment"
                              disabled={deleting || Boolean(photoNotice)}
                              style={{ display: 'none' }}
                              onChange={e => {
                                void handleUploadFiles(color.colorId, 'DETAIL', e.target.files);
                                e.target.value = '';
                              }}
                            />
                          </label>
                          <label style={{ textAlign: 'center', padding: '9px 0', borderRadius: 10, background: '#e8ffea', color: '#009a29', border: '1px solid #aff0b5', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>🖼️ 相册多选 (余 {remaining})
                            <input
                              type="file"
                              accept="image/*"
                              multiple
                              disabled={deleting || Boolean(photoNotice)}
                              style={{ display: 'none' }}
                              onChange={e => {
                                void handleUploadFiles(color.colorId, 'DETAIL', e.target.files);
                                e.target.value = '';
                              }}
                            />
                          </label>
                        </div>
                      )}
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                        {color.details.map((d, idx) => (
                          <div key={d.id} style={{ position: 'relative', aspectRatio: '1 / 1', borderRadius: 10, overflow: 'hidden', border: '1px solid #e5e6eb', background: '#f7f8fa' }}>
                            <img src={d.thumbnailUrl} alt={`细节图 ${idx + 1}`} onClick={() => openSinglePreview(d.originalUrl, `${activeProduct.productCode} · ${color.colorName} · 细节图 ${idx + 1}`, `${activeProduct.productCode}_${color.colorName}_细节${idx + 1}.jpg`)} style={{ width: '100%', height: '100%', objectFit: 'cover', cursor: 'pointer' }} />
                            <span style={{ position: 'absolute', bottom: 4, left: 4, fontSize: 10, padding: '1px 5px', borderRadius: 4, background: 'rgba(0,0,0,0.58)', color: '#fff' }}>细节 {idx + 1}</span>
                            <button
                              type="button"
                              disabled={uploadingActive || deleting || Boolean(photoNotice)}
                              onClick={() => void handleDeletePhoto(d)}
                              style={{ position: 'absolute', top: 4, right: 4, border: 0, width: 22, height: 22, borderRadius: 99, background: 'rgba(0,0,0,0.6)', color: '#fff', fontSize: 13, lineHeight: '22px', padding: 0 }}
                            >
                              ×
                            </button>
                          </div>
                        ))}
                        {curPending.map(p => (
                          <div key={p.id} style={{ position: 'relative', aspectRatio: '1 / 1', borderRadius: 10, overflow: 'hidden', border: '1px dashed #165dff', background: '#e8f3ff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            {p.previewUrl && <img src={p.previewUrl} alt="上传中" style={{ width: '100%', height: '100%', objectFit: 'cover', opacity: 0.55 }} />}
                            <span style={{ position: 'absolute', fontSize: 11, fontWeight: 600, color: '#fff', background: 'rgba(22,93,255,0.85)', padding: '2px 7px', borderRadius: 6 }}>上传中…</span>
                          </div>
                        ))}
                        {remaining > 0 && (
                          <label style={{ aspectRatio: '1 / 1', borderRadius: 10, border: '2px dashed #c9cdd4', background: '#f7f8fa', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, cursor: 'pointer' }}>
                            <span style={{ fontSize: 20 }}>📷</span><span style={{ fontSize: 11, fontWeight: 600, color: '#4e5969' }}>{usedCount === 0 ? '拍细节图' : '拍下一张'}</span>
                            <input
                              type="file"
                              accept="image/*"
                              capture="environment"
                              disabled={deleting || Boolean(photoNotice)}
                              style={{ display: 'none' }}
                              onChange={e => {
                                void handleUploadFiles(color.colorId, 'DETAIL', e.target.files);
                                e.target.value = '';
                              }}
                            />
                          </label>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div style={{ position: 'fixed', bottom: 0, left: '50%', transform: 'translateX(-50%)', width: '100%', maxWidth: 520, boxSizing: 'border-box', background: '#fff', borderTop: '1px solid #e5e6eb', padding: '10px 14px', zIndex: 25 }}>
            <button
              type="button"
              onClick={() => {
                if (nextPendingProduct) void openItem(nextPendingProduct.productId, nextPendingProduct.colorId);
                else returnToQueue();
              }}
              style={{ width: '100%', border: 0, borderRadius: 12, background: '#1d2129', color: '#fff', padding: '13px 16px', fontSize: 14, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {nextPendingProduct ? `下一款待拍：${nextPendingProduct.productCode}（${nextPendingProduct.productName}）→` : '返回待拍货品列表'}
            </button>
          </div>
        </div>
        );
      })()}

      {scanning && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 80, background: '#000', display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 16px', color: '#fff' }}><span style={{ fontSize: 15, fontWeight: 600 }}>扫吊牌条码</span><button type="button" onClick={stopScanner} style={{ border: 0, borderRadius: 8, background: 'rgba(255,255,255,0.2)', color: '#fff', padding: '6px 12px', fontSize: 13 }}>取消</button></div>
          <div style={{ flex: 1, position: 'relative', overflow: 'hidden' }}><video ref={videoRef} playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} /><div style={{ position: 'absolute', left: '50%', top: '45%', transform: 'translate(-50%,-50%)', width: '76%', height: 140, border: '2px solid #00b42a', borderRadius: 12, boxShadow: '0 0 0 9999px rgba(0,0,0,0.45)' }} /></div>
          <div style={{ padding: '14px 16px 24px', textAlign: 'center', color: '#c9cdd4', fontSize: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>将吊牌条码横放在绿框内自动识别</div>
            <label style={{ display: 'block', padding: '10px 14px', borderRadius: 10, background: 'rgba(255,255,255,0.16)', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>📷 对不上焦？用原相机拍吊牌识别<input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={e => { void decodeBarcodeFromPhotoFile(e.target.files?.[0]); e.target.value = ''; }} /></label>
          </div>
        </div>
      )}

      {previewGallery && (() => {
        const cur = previewGallery.items[previewGallery.index] ?? previewGallery.items[0];
        if (!cur) return null;
        const total = previewGallery.items.length;
        return (
          <div onClick={() => setPreviewGallery(null)} style={{ position: 'fixed', inset: 0, zIndex: 95, background: 'rgba(0,0,0,0.92)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 16, gap: 10 }}>
            <div style={{ width: '100%', maxWidth: 480, display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#fff', fontSize: 13 }}>
              <span style={{ fontWeight: 600 }}>{cur.label}{total > 1 ? ` (${previewGallery.index + 1}/${total})` : ''}</span>
              <button type="button" onClick={() => setPreviewGallery(null)} style={{ border: 0, borderRadius: 8, background: 'rgba(255,255,255,0.18)', color: '#fff', padding: '5px 10px', fontSize: 12 }}>关闭</button>
            </div>
            {(previewGallery.hint || isWeChat) && <div onClick={e => e.stopPropagation()} style={{ background: 'rgba(0,180,42,0.9)', color: '#fff', padding: '6px 12px', borderRadius: 99, fontSize: 12, fontWeight: 600 }}>{previewGallery.hint ?? '长按下方图片 → 保存到手机相册'}</div>}
            <img onClick={e => e.stopPropagation()} src={cur.url} alt={cur.label} style={{ maxWidth: '100%', maxHeight: '70vh', borderRadius: 8, objectFit: 'contain' }} />
            <div onClick={e => e.stopPropagation()} style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 4 }}>
              {total > 1 && <button type="button" disabled={previewGallery.index <= 0} onClick={() => setPreviewGallery(g => g ? { ...g, index: Math.max(0, g.index - 1) } : null)} style={{ border: 0, borderRadius: 9, background: 'rgba(255,255,255,0.18)', color: '#fff', padding: '8px 14px', fontSize: 13, opacity: previewGallery.index <= 0 ? 0.35 : 1 }}>← 上一张</button>}
              {!isWeChat && <button type="button" disabled={savingPhotos} onClick={() => void savePhotosToAlbum([cur], 0)} style={{ border: 0, borderRadius: 9, background: '#165dff', color: '#fff', padding: '8px 16px', fontSize: 13, fontWeight: 600 }}>{savingPhotos ? '保存中…' : '⬇ 保存到手机相册'}</button>}
              {total > 1 && <button type="button" disabled={previewGallery.index >= total - 1} onClick={() => setPreviewGallery(g => g ? { ...g, index: Math.min(g.items.length - 1, g.index + 1) } : null)} style={{ border: 0, borderRadius: 9, background: 'rgba(255,255,255,0.18)', color: '#fff', padding: '8px 14px', fontSize: 13, opacity: previewGallery.index >= total - 1 ? 0.35 : 1 }}>下一张 →</button>}
            </div>
          </div>
        );
      })()}
    </div>
  );
}

export function mountPublicProductPhotoMobile(token: string): { dispose(): void } {
  document.title = '商品拍照上传';
  document.documentElement.removeAttribute('data-replica-starting');
  document.getElementById('replica-startup')?.remove();
  document.getElementById('replica-startup-style')?.remove();
  const host = document.createElement('div');
  host.id = 'naijue-public-product-photo';
  document.body.replaceChildren(host);
  const root = createRoot(host);
  root.render(<MobilePhotoApp token={token} />);
  return { dispose() { root.unmount(); } };
}
