import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  createPublicMobileColorPhotoClient,
  type ColorPhotoDto,
  type ColorPhotoQueueItemDto,
  type ColorPhotoSlot,
  type ProductColorPhotosDto,
} from '../../../products/color-photo-client.ts';
import { decodeBarcodeFromRgba } from '../../../products/barcode-decoder.ts';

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
  const [uploadingSlots, setUploadingSlots] = useState<ReadonlySet<string>>(() => new Set());
  const [pendingDetails, setPendingDetails] = useState<readonly { readonly id: string; readonly productId: string; readonly colorId: string; readonly previewUrl: string }[]>([]);
  const [previewPhoto, setPreviewPhoto] = useState<{ url: string; label: string } | null>(null);
  const [toast, setToast] = useState('');
  const [scanning, setScanning] = useState(false);

  const activeProductIdRef = useRef<string | null>(null);
  const pendingDetailsRef = useRef(pendingDetails);
  pendingDetailsRef.current = pendingDetails;
  const openSeqRef = useRef(0);
  const queueSeqRef = useRef(0);
  const scanSeqRef = useRef(0);
  const tabRef = useRef(tab);
  const queryRef = useRef(query);
  tabRef.current = tab;
  queryRef.current = query;
  const debounceTimerRef = useRef<number | undefined>(undefined);
  const skipDebounceQueryRef = useRef<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimer = useRef<number | undefined>(undefined);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 2600);
  }, []);

  const loadQueue = useCallback(async (targetTab: 'pending' | 'done', targetQuery: string, append = false, currentCount = 0) => {
    window.clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = undefined;
    const seq = ++queueSeqRef.current;
    if (append) {
      setLoadingMore(true);
    } else {
      setLoadingMore(false);
      setLoadingQueue(true);
    }
    try {
      const data = await client.readQueue(targetTab, targetQuery, append ? currentCount : 0, 100);
      if (queueSeqRef.current !== seq) return null;
      setQueue(old => append ? { ...data, items: [...old.items, ...data.items], loadedTab: targetTab, loadedQuery: targetQuery } : { ...data, loadedTab: targetTab, loadedQuery: targetQuery });
      setLinkError('');
      return data;
    } catch (e) {
      if (queueSeqRef.current !== seq) return null;
      if (!append) setQueue(old => ({ ...old, hasMore: false, items: [] }));
      const msg = e instanceof Error ? e.message : '加载待拍列表失败';
      setLinkError(msg);
      return null;
    } finally {
      if (queueSeqRef.current === seq) {
        if (append) setLoadingMore(false);
        else setLoadingQueue(false);
      }
    }
  }, [client]);

  useEffect(() => {
    if (skipDebounceQueryRef.current === query) {
      skipDebounceQueryRef.current = null;
      return;
    }
    debounceTimerRef.current = window.setTimeout(() => { void loadQueue(tab, query); }, query.trim() ? 220 : 0);
    return () => {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = undefined;
    };
  }, [tab, query, loadQueue]);

  const openItem = useCallback(async (productId: string, colorId: string) => {
    const seq = ++openSeqRef.current;
    activeProductIdRef.current = productId;
    setView('shoot');
    setActiveProduct(null);
    setActiveColorId(colorId);
    setLoadingDetail(true);
    try {
      const detail = await client.readProduct(productId);
      if (openSeqRef.current !== seq || activeProductIdRef.current !== productId) return;
      if (!detail.colors.some(c => c.colorId === colorId)) {
        showToast('该颜色已停用或不存在，请重新选择');
        activeProductIdRef.current = null;
        setActiveProduct(null);
        setView('queue');
        void loadQueue(tabRef.current, queryRef.current);
        return;
      }
      setActiveProduct(detail);
      setActiveColorId(colorId);
    } catch (e) {
      if (openSeqRef.current !== seq) return;
      showToast(e instanceof Error ? e.message : '读取商品照片失败');
      activeProductIdRef.current = null;
      setView('queue');
    } finally {
      if (openSeqRef.current === seq) setLoadingDetail(false);
    }
  }, [client, showToast]);

  const stopScanner = useCallback(() => {
    scanSeqRef.current++;
    window.clearInterval(scanTimer.current);
    scanTimer.current = undefined;
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
    setScanning(false);
  }, []);

  useEffect(() => () => stopScanner(), [stopScanner]);

  const handleDecodedBarcode = useCallback(async (raw: string) => {
    const code = raw.trim();
    if (!code) return;
    stopScanner();
    skipDebounceQueryRef.current = code;
    setQuery(code);
    const data = await loadQueue(tabRef.current, code);
    const hit = data?.items.find(i => i.exactBarcodeMatch) ?? null;
    if (hit) {
      showToast(`扫中：${hit.productCode} ${hit.colorName}`);
      void openItem(hit.productId, hit.colorId);
    } else {
      showToast(`已识别条码 ${code}，未匹配到启用款色`);
    }
  }, [stopScanner, loadQueue, showToast, openItem]);

  const decodeBarcodeFromPhotoFile = async (file: File | undefined) => {
    if (!file) return;
    showToast('正在识别吊牌条码…');
    try {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas unavailable');
      let w = 0, h = 0;
      if (typeof createImageBitmap === 'function') {
        const bm = await createImageBitmap(file);
        try {
          const scale = Math.min(1, 1400 / Math.max(bm.width, bm.height));
          w = Math.max(1, Math.round(bm.width * scale));
          h = Math.max(1, Math.round(bm.height * scale));
          canvas.width = w; canvas.height = h;
          ctx.drawImage(bm, 0, 0, w, h);
        } finally { bm.close(); }
      } else {
        const url = URL.createObjectURL(file);
        try {
          const img = await new Promise<HTMLImageElement>((res, rej) => { const el = new Image(); el.onload = () => res(el); el.onerror = rej; el.src = url; });
          const scale = Math.min(1, 1400 / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
          w = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
          h = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
          canvas.width = w; canvas.height = h;
          ctx.drawImage(img, 0, 0, w, h);
        } finally { URL.revokeObjectURL(url); }
      }
      const imgData = ctx.getImageData(0, 0, w, h);
      const hit = decodeBarcodeFromRgba(imgData.data, w, h, true);
      if (hit) {
        await handleDecodedBarcode(hit);
      } else {
        showToast('未能识别出条码，请凑近拍清楚吊牌条码或直接输货号');
      }
    } catch {
      showToast('条码图片读取失败，请重试或直接输货号');
    }
  };

  const startScanner = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      showToast('当前环境无法开实时相机，可直接输入货号');
      return;
    }
    const BD = (window as unknown as { BarcodeDetector?: new (opts?: { formats?: string[] }) => { detect(src: HTMLVideoElement): Promise<{ rawValue?: string }[]> } }).BarcodeDetector;
    const myScanSeq = ++scanSeqRef.current;
    setScanning(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      if (scanSeqRef.current !== myScanSeq) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      if (scanSeqRef.current !== myScanSeq) {
        stream.getTracks().forEach(t => t.stop());
        if (streamRef.current === stream) streamRef.current = null;
        return;
      }
      const nativeDetector = BD ? new BD({ formats: ['code_128', 'ean_13', 'ean_8', 'code_39', 'qr_code'] }) : null;
      const scanCanvas = document.createElement('canvas');
      const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
      let busyFrame = false;
      scanTimer.current = window.setInterval(async () => {
        if (busyFrame || scanSeqRef.current !== myScanSeq || !videoRef.current || videoRef.current.readyState < 2) return;
        busyFrame = true;
        try {
          let raw: string | null = null;
          if (nativeDetector) {
            try {
              const hits = await nativeDetector.detect(videoRef.current);
              raw = hits[0]?.rawValue?.trim() || null;
            } catch { /* fallback to built-in decoder */ }
          }
          if (!raw && scanCtx && videoRef.current.videoWidth > 0 && videoRef.current.videoHeight > 0) {
            const vw = videoRef.current.videoWidth, vh = videoRef.current.videoHeight;
            const sx = Math.floor(vw * 0.08), sw = Math.floor(vw * 0.84);
            const sy = Math.floor(vh * 0.28), sh = Math.floor(vh * 0.44);
            const cw = Math.min(960, sw), ch = Math.max(1, Math.round((sh * cw) / sw));
            scanCanvas.width = cw; scanCanvas.height = ch;
            scanCtx.drawImage(videoRef.current, sx, sy, sw, sh, 0, 0, cw, ch);
            const frame = scanCtx.getImageData(0, 0, cw, ch);
            raw = decodeBarcodeFromRgba(frame.data, cw, ch, false);
          }
          if (scanSeqRef.current !== myScanSeq || !raw) return;
          await handleDecodedBarcode(raw);
        } catch { /* ignore frame error */ } finally {
          busyFrame = false;
        }
      }, 240);
    } catch {
      stopScanner();
      showToast('未能打开摄像头，请检查微信相机权限或直接输货号');
    }
  };

  const activeColor = activeProduct?.colors.find(c => c.colorId === activeColorId) ?? null;

  const handleUploadFiles = async (slot: ColorPhotoSlot, fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || !activeProduct || !activeColor) return;
    const targetProductId = activeProduct.productId;
    const targetColorId = activeColor.colorId;
    if (slot === 'DETAIL') {
      const inFlight = pendingDetailsRef.current.filter(d => d.productId === targetProductId && d.colorId === targetColorId).length;
      const files = Array.from(fileList).slice(0, Math.max(0, 5 - activeColor.details.length - inFlight));
      if (files.length === 0) {
        showToast('细节图已满 5 张');
        return;
      }
      const jobs = files.map((file, i) => ({
        id: `pd-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`,
        productId: targetProductId,
        colorId: targetColorId,
        file,
        previewUrl: typeof URL?.createObjectURL === 'function' ? URL.createObjectURL(file) : '',
      }));
      setPendingDetails(old => [...old, ...jobs.map(({ id, productId, colorId, previewUrl }) => ({ id, productId, colorId, previewUrl }))]);
      let uploadedCount = 0;
      let lastErr: unknown = null;
      for (const job of jobs) {
        try {
          await client.upload(targetProductId, targetColorId, 'DETAIL', job.file);
          uploadedCount++;
        } catch (e) {
          lastErr = e;
        } finally {
          if (job.previewUrl) URL.revokeObjectURL(job.previewUrl);
          setPendingDetails(old => old.filter(x => x.id !== job.id));
        }
        try {
          const refreshed = await client.readProduct(targetProductId);
          if (activeProductIdRef.current === targetProductId) setActiveProduct(refreshed);
        } catch { /* ignore */ }
      }
      if (uploadedCount > 0) void loadQueue(tabRef.current, queryRef.current);
      if (lastErr) {
        showToast(uploadedCount > 0
          ? `已上传 ${uploadedCount} 张，另有失败：${lastErr instanceof Error ? lastErr.message : '请重试'}`
          : (lastErr instanceof Error ? lastErr.message : '上传失败，请重试'));
      } else {
        showToast(uploadedCount > 1 ? `已自动上传 ${uploadedCount} 张细节图 ✓` : '细节图已自动上传到线上 ✓');
      }
      return;
    }
    const files = [fileList[0]!];
    const wasDone = activeColor.isComplete;
    const uploadKey = `${targetProductId}:${targetColorId}:${slot}`;
    setUploadingSlots(old => new Set([...old, uploadKey]));
    let uploadedCount = 0;
    try {
      for (const f of files) {
        await client.upload(targetProductId, targetColorId, slot, f);
        uploadedCount++;
      }
      const refreshed = await client.readProduct(targetProductId);
      if (activeProductIdRef.current === targetProductId) {
        setActiveProduct(refreshed);
      }
      const updatedColor = refreshed.colors.find(c => c.colorId === targetColorId);
      if (!wasDone && updatedColor?.isComplete) {
        showToast(`${refreshed.productCode} ${updatedColor.colorName} 已拍完 ✓，已移出待拍列表`);
      } else {
        showToast('已自动上传到线上 ✓');
      }
      void loadQueue(tabRef.current, queryRef.current);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '上传失败，请重试');
    } finally {
      setUploadingSlots(old => {
        const next = new Set(old);
        next.delete(uploadKey);
        return next;
      });
    }
  };

  const handleDeletePhoto = async (photo: ColorPhotoDto) => {
    if (!activeProduct) return;
    const targetProductId = activeProduct.productId;
    try {
      await client.remove(photo.id);
      const refreshed = await client.readProduct(targetProductId);
      if (activeProductIdRef.current === targetProductId) {
        setActiveProduct(refreshed);
      }
      showToast('已删除照片');
      void loadQueue(tabRef.current, queryRef.current);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '删除失败');
    }
  };

  const nextPendingItem = useMemo(() => {
    if (!activeProduct || !activeColor) return null;
    return queue.items.find(i => !i.isComplete && !(i.productId === activeProduct.productId && i.colorId === activeColor.colorId)) ?? null;
  }, [queue.items, activeProduct, activeColor]);

  const groupedQueue = useMemo(() => {
    const map = new Map<string, { label: string; rows: ColorPhotoQueueItemDto[] }>();
    for (const item of queue.items) {
      const key = item.lastPurchaseDate ?? 'NO_PURCHASE';
      const label = item.lastPurchaseDate ? `${item.lastPurchaseDate} 进货` : '暂无进货单记录';
      const group = map.get(key);
      if (group) group.rows.push(item);
      else map.set(key, { label, rows: [item] });
    }
    return Array.from(map.entries());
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
                <input
                  value={query}
                  maxLength={512}
                  onChange={e => setQuery(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && query.trim()) {
                      const currentQuery = query;
                      void loadQueue(tab, currentQuery).then(data => {
                        if (!data) return;
                        const hit = data.items.find(i => i.exactBarcodeMatch) ?? (data.items.length === 1 ? data.items[0] : null);
                        if (hit) void openItem(hit.productId, hit.colorId);
                      });
                    }
                  }}
                  placeholder="输货号或扫条码（含已拍完）"
                  style={{ width: '100%', boxSizing: 'border-box', border: '1px solid #e5e6eb', borderRadius: 10, background: '#f5f6f8', padding: '10px 36px 10px 12px', fontSize: 14, outline: 'none' }}
                />
                {query && (
                  <button type="button" onClick={() => setQuery('')} style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', border: 0, background: '#dcdfe6', color: '#4e5969', borderRadius: 99, width: 20, height: 20, fontSize: 12, lineHeight: '20px', padding: 0 }}>×</button>
                )}
              </div>
              <button type="button" onClick={() => void startScanner()} style={{ border: 0, borderRadius: 10, background: '#1d2129', color: '#fff', padding: '0 14px', fontSize: 13, fontWeight: 600, flexShrink: 0 }}>
                扫条码
              </button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 }}>
              <div style={{ display: 'inline-flex', background: '#f2f3f5', borderRadius: 9, padding: 3 }}>
                <button type="button" onClick={() => setTab('pending')} style={{ border: 0, borderRadius: 7, padding: '6px 12px', fontSize: 12, fontWeight: tab === 'pending' ? 600 : 400, background: tab === 'pending' ? '#fff' : 'transparent', color: tab === 'pending' ? '#1d2129' : '#86909c' }}>
                  待拍 ({queue.pendingCount})
                </button>
                <button type="button" onClick={() => setTab('done')} style={{ border: 0, borderRadius: 7, padding: '6px 12px', fontSize: 12, fontWeight: tab === 'done' ? 600 : 400, background: tab === 'done' ? '#fff' : 'transparent', color: tab === 'done' ? '#1d2129' : '#86909c' }}>
                  已拍完 ({queue.doneCount})
                </button>
              </div>
              <span style={{ fontSize: 11, color: '#86909c' }}>↓ 按进货日期由新到旧</span>
            </div>
          </div>

          <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 14 }}>
            {loadingQueue ? (
              <div style={{ padding: 40, textAlign: 'center', color: '#86909c', fontSize: 13 }}>正在读取线上待拍货品…</div>
            ) : groupedQueue.length === 0 ? (
              <div style={{ background: '#fff', borderRadius: 14, padding: 36, textAlign: 'center', color: '#86909c', fontSize: 13 }}>
                {query.trim() ? `未找到匹配 “${query}” 的商品` : tab === 'pending' ? '太棒了，所有进货商品都已拍完！' : '暂无已拍完的商品'}
              </div>
            ) : groupedQueue.map(([key, g]) => (
              <div key={key} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0 4px', fontSize: 12, fontWeight: 600, color: '#4e5969' }}>
                  <span>📅 {g.label}</span>
                  <span style={{ color: '#86909c', fontWeight: 400 }}>{g.rows.length} 个颜色</span>
                </div>
                {g.rows.map(item => (
                  <button
                    key={`${item.productId}:${item.colorId}`}
                    type="button"
                    onClick={() => void openItem(item.productId, item.colorId)}
                    style={{ width: '100%', textAlign: 'left', border: '1px solid #e5e6eb', borderRadius: 14, background: '#fff', padding: '12px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: 'monospace', fontSize: 15, fontWeight: 700, color: '#1d2129' }}>{item.productCode}</span>
                        <span style={{ fontSize: 13, fontWeight: 600, color: '#165dff', background: '#e8f3ff', padding: '1px 7px', borderRadius: 6 }}>{item.colorName}</span>
                        {item.isComplete && <span style={{ fontSize: 11, color: '#009a29', background: '#e8ffea', padding: '1px 6px', borderRadius: 6, fontWeight: 600 }}>已拍完</span>}
                      </div>
                      <div style={{ fontSize: 12, color: '#86909c', marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.productName}</div>
                      <div style={{ display: 'flex', gap: 5, marginTop: 7, flexWrap: 'wrap' }}>
                        {pill(item.hasFront ? '正✓' : '正', item.hasFront)}
                        {pill(item.hasBack ? '背✓' : '背', item.hasBack)}
                        {pill(item.hasHangTag ? '牌✓' : '牌', item.hasHangTag)}
                        {pill(`细 ${item.detailCount}/5`, item.detailCount >= 3)}
                      </div>
                    </div>
                    <span style={{ fontSize: 12, fontWeight: 600, padding: '7px 11px', borderRadius: 9, background: item.isComplete ? '#f2f3f5' : '#1d2129', color: item.isComplete ? '#4e5969' : '#fff', flexShrink: 0 }}>
                      {item.isComplete ? '查看' : '去拍 →'}
                    </span>
                  </button>
                ))}
              </div>
            ))}
            {queue.hasMore && !loadingQueue && queue.loadedTab === tab && queue.loadedQuery === query && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadQueue(tab, query, true, queue.items.length)}
                style={{ width: '100%', border: '1px solid #e5e6eb', borderRadius: 12, background: '#fff', color: '#4e5969', padding: '11px 0', fontSize: 13, fontWeight: 600 }}
              >
                {loadingMore ? '正在加载更多…' : '加载更多货品'}
              </button>
            )}
          </div>
        </div>
      )}

      {view === 'shoot' && (
        <div>
          <div style={{ position: 'sticky', top: 0, zIndex: 20, background: '#fff', borderBottom: '1px solid #e5e6eb', padding: '10px 12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <button type="button" onClick={() => { activeProductIdRef.current = null; setView('queue'); void loadQueue(tab, query); }} style={{ border: 0, borderRadius: 8, background: '#f2f3f5', color: '#4e5969', padding: '7px 10px', fontSize: 12, fontWeight: 600 }}>
                ← 回待拍
              </button>
              <div style={{ flex: 1, minWidth: 0, textAlign: 'center' }}>
                <div style={{ fontFamily: 'monospace', fontSize: 15, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {activeProduct?.productCode ?? '加载中…'} {activeColor ? `· ${activeColor.colorName}` : ''}
                </div>
                <div style={{ fontSize: 11, color: '#86909c', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {activeProduct?.productName ?? ''}
                </div>
              </div>
              <span style={{ fontSize: 11, fontWeight: 600, padding: '4px 8px', borderRadius: 99, background: activeColor?.isComplete ? '#e8ffea' : '#fff3e0', color: activeColor?.isComplete ? '#009a29' : '#b25e09', flexShrink: 0 }}>
                {activeColor?.isComplete ? '已拍完 ✓' : '待拍中'}
              </span>
            </div>

            {activeProduct && activeProduct.colors.length > 1 && (
              <div style={{ display: 'flex', gap: 6, overflowX: 'auto', marginTop: 8, paddingBottom: 2 }}>
                {activeProduct.colors.map(c => {
                  const selected = c.colorId === activeColorId;
                  return (
                    <button key={c.colorId} type="button" onClick={() => setActiveColorId(c.colorId)} style={{ flexShrink: 0, border: selected ? '1px solid #1d2129' : '1px solid #e5e6eb', borderRadius: 8, padding: '5px 10px', fontSize: 12, fontWeight: selected ? 600 : 400, background: selected ? '#1d2129' : '#f7f8fa', color: selected ? '#fff' : '#4e5969' }}>
                      {c.colorName}{c.isComplete ? ' ✓' : ''}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {loadingDetail || !activeColor ? (
            <div style={{ padding: 48, textAlign: 'center', color: '#86909c', fontSize: 13 }}>正在读取线上照片…</div>
          ) : (
            <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ borderRadius: 10, padding: '9px 12px', fontSize: 12, background: activeColor.isComplete ? '#e8ffea' : '#e8f3ff', color: activeColor.isComplete ? '#009a29' : '#165dff', fontWeight: 500 }}>
                {activeColor.isComplete
                  ? '✓ 本颜色已拍齐，已自动移出待拍列表（随时可重拍覆盖或补细节图）'
                  : '拍齐正面、背面、吊牌和至少 3 张细节图后自动移出待拍列表；拍完即传不丢图'}
              </div>

              {/* 基础三图：正面 / 背面 / 吊牌 */}
              <div style={{ background: '#fff', borderRadius: 14, padding: 14, border: '1px solid #e5e6eb' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10, fontSize: 13, fontWeight: 600 }}>
                  <span>正面 / 背面 / 吊牌（各 1 张，重拍覆盖）</span>
                  <span style={{ color: '#86909c', fontSize: 12 }}>{(activeColor.front ? 1 : 0) + (activeColor.back ? 1 : 0) + (activeColor.hangTag ? 1 : 0)} / 3</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
                  {FIXED_SLOTS.map(({ slot, title, key }) => {
                    const photo = activeColor[key];
                    const busy = uploadingSlots.has(`${activeProduct?.productId}:${activeColor.colorId}:${slot}`);
                    return (
                      <div key={slot} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ position: 'relative', aspectRatio: '3 / 4', borderRadius: 12, overflow: 'hidden', border: photo ? '1px solid #e5e6eb' : '2px dashed #c9cdd4', background: '#f7f8fa', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
                          {busy ? (
                            <div style={{ fontSize: 12, color: '#165dff', fontWeight: 600 }}>上传中…</div>
                          ) : photo ? (
                            <>
                              <img
                                src={photo.thumbnailUrl}
                                alt={title}
                                onClick={() => setPreviewPhoto({ url: photo.originalUrl, label: `${activeProduct?.productCode} · ${activeColor.colorName} · ${title}` })}
                                style={{ width: '100%', height: '100%', objectFit: 'cover', cursor: 'pointer' }}
                              />
                              <span style={{ position: 'absolute', top: 4, left: 4, fontSize: 10, padding: '1px 5px', borderRadius: 4, background: 'rgba(0,154,41,0.88)', color: '#fff', fontWeight: 600 }}>{title} ✓</span>
                              <button
                                type="button"
                                onClick={() => void handleDeletePhoto(photo)}
                                style={{ position: 'absolute', top: 4, right: 4, border: 0, width: 22, height: 22, borderRadius: 99, background: 'rgba(0,0,0,0.6)', color: '#fff', fontSize: 13, lineHeight: '22px', padding: 0 }}
                              >×</button>
                            </>
                          ) : (
                            <label style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, cursor: 'pointer' }}>
                              <span style={{ fontSize: 22 }}>📷</span>
                              <span style={{ fontSize: 12, fontWeight: 600, color: '#4e5969' }}>{title}</span>
                              <span style={{ fontSize: 10, color: '#86909c' }}>点击拍照</span>
                              <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={e => { void handleUploadFiles(slot, e.target.files); e.target.value = ''; }} />
                            </label>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <label style={{ flex: 1, textAlign: 'center', fontSize: 11, padding: '5px 0', borderRadius: 7, background: '#1d2129', color: '#fff', fontWeight: 600, cursor: 'pointer' }}>
                            {photo ? '重拍' : '拍照'}
                            <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={e => { void handleUploadFiles(slot, e.target.files); e.target.value = ''; }} />
                          </label>
                          <label style={{ padding: '5px 7px', borderRadius: 7, background: '#f2f3f5', color: '#4e5969', fontSize: 11, cursor: 'pointer' }}>
                            相册
                            <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => { void handleUploadFiles(slot, e.target.files); e.target.value = ''; }} />
                          </label>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 细节图（最多 5 张，不限部位，支持边传边拍下一张） */}
              {(() => {
                const curPending = pendingDetails.filter(d => d.productId === activeProduct?.productId && d.colorId === activeColor.colorId);
                const usedCount = activeColor.details.length + curPending.length;
                const remaining = Math.max(0, 5 - usedCount);
                return (
                  <div style={{ background: '#fff', borderRadius: 14, padding: 14, border: '1px solid #e5e6eb' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>细节图 / 详情图（至少 3 张，最多 5 张）</div>
                        <div style={{ fontSize: 11, color: '#86909c', marginTop: 2 }}>可拍领口、袖口、拉链、面料等细节，上传中可直接拍下一张</div>
                      </div>
                      <span style={{ fontSize: 12, fontWeight: 600, padding: '2px 8px', borderRadius: 99, background: usedCount >= 3 ? '#e8ffea' : '#fff3e0', color: usedCount >= 3 ? '#009a29' : '#b25e09' }}>{usedCount} / 5</span>
                    </div>

                    {remaining > 0 && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
                        <label style={{ textAlign: 'center', padding: '9px 0', borderRadius: 10, background: '#f2f3f5', color: '#1d2129', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                          📷 现拍 1 张
                          <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={e => { void handleUploadFiles('DETAIL', e.target.files); e.target.value = ''; }} />
                        </label>
                        <label style={{ textAlign: 'center', padding: '9px 0', borderRadius: 10, background: '#e8ffea', color: '#009a29', border: '1px solid #aff0b5', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                          🖼️ 相册多选 (余 {remaining})
                          <input type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={e => { void handleUploadFiles('DETAIL', e.target.files); e.target.value = ''; }} />
                        </label>
                      </div>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                      {activeColor.details.map((d, idx) => (
                        <div key={d.id} style={{ position: 'relative', aspectRatio: '1 / 1', borderRadius: 10, overflow: 'hidden', border: '1px solid #e5e6eb', background: '#f7f8fa' }}>
                          <img
                            src={d.thumbnailUrl}
                            alt={`细节图 ${idx + 1}`}
                            onClick={() => setPreviewPhoto({ url: d.originalUrl, label: `${activeProduct?.productCode} · ${activeColor.colorName} · 细节图 ${idx + 1}` })}
                            style={{ width: '100%', height: '100%', objectFit: 'cover', cursor: 'pointer' }}
                          />
                          <span style={{ position: 'absolute', bottom: 4, left: 4, fontSize: 10, padding: '1px 5px', borderRadius: 4, background: 'rgba(0,0,0,0.58)', color: '#fff' }}>细节 {idx + 1}</span>
                          <button
                            type="button"
                            onClick={() => void handleDeletePhoto(d)}
                            style={{ position: 'absolute', top: 4, right: 4, border: 0, width: 22, height: 22, borderRadius: 99, background: 'rgba(0,0,0,0.6)', color: '#fff', fontSize: 13, lineHeight: '22px', padding: 0 }}
                          >×</button>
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
                          <span style={{ fontSize: 20 }}>📷</span>
                          <span style={{ fontSize: 11, fontWeight: 600, color: '#4e5969' }}>{usedCount === 0 ? '拍细节图' : '拍下一张'}</span>
                          <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={e => { void handleUploadFiles('DETAIL', e.target.files); e.target.value = ''; }} />
                        </label>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {/* 底部固定按钮：直接切下一个待拍 */}
          <div style={{ position: 'fixed', bottom: 0, left: '50%', transform: 'translateX(-50%)', width: '100%', maxWidth: 520, boxSizing: 'border-box', background: '#fff', borderTop: '1px solid #e5e6eb', padding: '10px 14px', zIndex: 25 }}>
            <button
              type="button"
              onClick={() => {
                if (nextPendingItem) {
                  void openItem(nextPendingItem.productId, nextPendingItem.colorId);
                } else {
                  setView('queue');
                  void loadQueue(tab, query);
                }
              }}
              style={{ width: '100%', border: 0, borderRadius: 12, background: '#1d2129', color: '#fff', padding: '13px 16px', fontSize: 14, fontWeight: 600 }}
            >
              {nextPendingItem
                ? `下一个待拍：${nextPendingItem.productCode} ${nextPendingItem.colorName} →`
                : '返回待拍货品列表'}
            </button>
          </div>
        </div>
      )}

      {/* 扫码浮层 */}
      {scanning && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 80, background: '#000', display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 16px', color: '#fff' }}>
            <span style={{ fontSize: 15, fontWeight: 600 }}>扫吊牌条码</span>
            <button type="button" onClick={stopScanner} style={{ border: 0, borderRadius: 8, background: 'rgba(255,255,255,0.2)', color: '#fff', padding: '6px 12px', fontSize: 13 }}>取消</button>
          </div>
          <div style={{ flex: 1, position: 'relative', overflow: 'hidden' }}>
            <video ref={videoRef} playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            <div style={{ position: 'absolute', left: '50%', top: '45%', transform: 'translate(-50%,-50%)', width: '76%', height: 140, border: '2px solid #00b42a', borderRadius: 12, boxShadow: '0 0 0 9999px rgba(0,0,0,0.45)' }} />
          </div>
          <div style={{ padding: '14px 16px 24px', textAlign: 'center', color: '#c9cdd4', fontSize: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>将吊牌条码横放在绿框内自动识别</div>
            <label style={{ display: 'block', padding: '10px 14px', borderRadius: 10, background: 'rgba(255,255,255,0.16)', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
              📷 对不上焦？用原相机拍吊牌识别
              <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={e => { void decodeBarcodeFromPhotoFile(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          </div>
        </div>
      )}

      {/* 原图放大预览 */}
      {previewPhoto && (
        <div onClick={() => setPreviewPhoto(null)} style={{ position: 'fixed', inset: 0, zIndex: 95, background: 'rgba(0,0,0,0.9)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ color: '#fff', fontSize: 13, marginBottom: 10 }}>{previewPhoto.label}</div>
          <img src={previewPhoto.url} alt={previewPhoto.label} style={{ maxWidth: '100%', maxHeight: '80vh', borderRadius: 8, objectFit: 'contain' }} />
          <div style={{ color: '#c9cdd4', fontSize: 12, marginTop: 12 }}>点击任意位置关闭</div>
        </div>
      )}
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
