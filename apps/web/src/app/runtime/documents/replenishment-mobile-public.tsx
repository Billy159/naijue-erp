import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ReplenishmentOrderSummaryDto, ReplenishmentProductStockDto, ReplenishmentStoreOption, ReplenishmentTrackingResultDto } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import { createPublicReplenishmentClient, ReplenishmentHttpError, type PublicReplenishmentClient } from '../../../replenishment/http-client.ts';
import { formatBeijingTime } from '../../../replenishment/print-a4.ts';

interface CartItem { readonly skuId: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly sizeName: string; readonly quantity: number; readonly stockRef: string | null }
const LS_HALL = 'naijue.replenish.public.hallId', LS_AUTHOR = 'naijue.replenish.public.author', LS_RETRY_PREFIX = 'naijue.replenish.public.retry.', LS_PENDING_CREATE_PREFIX = 'naijue.replenish.public.pendingCreate.';
interface PendingMobileCreate { key: string; hallId: string; authorName: string; note: string; cart: Record<string, CartItem> }
function loadMobilePendingCreate(): PendingMobileCreate | null {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(LS_PENDING_CREATE_PREFIX)) continue;
      const raw = localStorage.getItem(k);
      if (!raw) continue;
      const p = JSON.parse(raw) as Partial<PendingMobileCreate>;
      if (typeof p.key === 'string' && p.key && typeof p.hallId === 'string' && typeof p.authorName === 'string' && typeof p.note === 'string' && p.cart && typeof p.cart === 'object') {
        return { key: p.key, hallId: p.hallId, authorName: p.authorName, note: p.note, cart: p.cart as Record<string, CartItem> };
      }
    }
  } catch {}
  return null;
}
function saveMobilePendingCreate(val: PendingMobileCreate) {
  try { localStorage.setItem(`${LS_PENDING_CREATE_PREFIX}${val.key}`, JSON.stringify(val)); } catch {}
}
function removeMobilePendingCreate(key: string) {
  try { localStorage.removeItem(`${LS_PENDING_CREATE_PREFIX}${key}`); } catch {}
}

function MobileReplenishApp({ client }: { readonly client: PublicReplenishmentClient }) {
  const savedPending = useRef(loadMobilePendingCreate()).current;
  const [subTab, setSubTab] = useState<'form' | 'list'>('form'), [stores, setStores] = useState<readonly ReplenishmentStoreOption[]>([]);
  const [hallId, setHallId] = useState(() => savedPending?.hallId ?? (() => { try { return localStorage.getItem(LS_HALL) ?? ''; } catch { return ''; } })());
  const [authorName, setAuthorName] = useState(() => savedPending?.authorName ?? (() => { try { return localStorage.getItem(LS_AUTHOR) ?? ''; } catch { return ''; } })());
  const [note, setNote] = useState(() => savedPending?.note ?? ''), [search, setSearch] = useState(''), [suggestions, setSuggestions] = useState<readonly ReplenishmentProductStockDto[]>([]);
  const [activeProduct, setActiveProduct] = useState<ReplenishmentProductStockDto | null>(null), [activeColor, setActiveColor] = useState('');
  const [cart, setCart] = useState<Record<string, CartItem>>(() => savedPending?.cart ?? {}), [orders, setOrders] = useState<readonly ReplenishmentOrderSummaryDto[]>([]);
  const readMobileRetries = (): { id: string; number: string; hallId: string }[] => {
    const out: { id: string; number: string; hallId: string }[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(LS_RETRY_PREFIX)) continue;
        const raw = JSON.parse(localStorage.getItem(k) ?? 'null');
        if (raw && typeof raw.id === 'string' && typeof raw.number === 'string' && typeof raw.hallId === 'string') out.push({ id: raw.id, number: raw.number, hallId: raw.hallId });
      }
    } catch {}
    return out;
  };
  const [tracksByNo, setTracksByNo] = useState<Record<string, ReplenishmentTrackingResultDto>>({}), [busy, setBusy] = useState(false), [pendingSubmit, setPendingSubmit] = useState(() => Boolean(savedPending)), [toast, setToast] = useState(''), [linkError, setLinkError] = useState(''), [ordersErr, setOrdersErr] = useState(''), [scanning, setScanning] = useState(false), [retryWithdraws, setRetryWithdraws] = useState<readonly { id: string; number: string; hallId: string }[]>(readMobileRetries), [listTick, setListTick] = useState(0);
  const formLocked = busy || pendingSubmit;
  const videoRef = useRef<HTMLVideoElement | null>(null), streamRef = useRef<MediaStream | null>(null), timerRef = useRef<number | undefined>(undefined), toastTimer = useRef<number | undefined>(undefined), submitKey = useRef(savedPending?.key ?? `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
  const showToast = (m: string) => { setToast(m); window.clearTimeout(toastTimer.current); toastTimer.current = window.setTimeout(() => setToast(''), 3400); };
  const stopCamera = () => { setScanning(false); streamRef.current?.getTracks().forEach(t => t.stop()); streamRef.current = null; };

  useEffect(() => { void client.listStores().then(r => { setStores(r.stores); if (!savedPending && (!hallId || !r.stores.some(s => s.hallId === hallId)) && r.stores[0]) setHallId(r.stores[0].hallId); }, e => setLinkError(e instanceof Error ? e.message : '补货表链接无效')); return () => stopCamera(); }, [client]);
  useEffect(() => { if (!hallId) return; let cancelled = false; setOrders([]); setOrdersErr(''); try { localStorage.setItem(LS_HALL, hallId); } catch {} void client.listOrders(hallId).then(r => { if (!cancelled) setOrders(r.items); }, e => { if (!cancelled) setOrdersErr(e instanceof Error ? e.message : '加载本店进度失败'); }); return () => { cancelled = true; }; }, [hallId, subTab, listTick, client]);
  useEffect(() => { if (!pendingSubmit) submitKey.current = `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`; }, [hallId, authorName, note, cart, pendingSubmit]);
  useEffect(() => { try { localStorage.setItem(LS_AUTHOR, authorName); } catch {} }, [authorName]);
  useEffect(() => { if (subTab !== 'list') return; for (const o of orders) if (o.status === 'COMPLETED') for (const tk of o.trackings) if (!tracksByNo[tk.no]) void client.queryTracking(tk.no).then(r => setTracksByNo(old => ({ ...old, [tk.no]: r })), () => {}); }, [subTab, orders, client]);

  const onSearch = (v: string) => { if (formLocked) return; setSearch(v); window.clearTimeout(timerRef.current); const q = v.trim(); if (!q) { setSuggestions([]); return; } timerRef.current = window.setTimeout(() => { void client.searchProductStock(q).then(r => setSuggestions(r.items), () => {}); }, 180); };
  const colorKeyOf = (c: { readonly colorName: string; readonly fitName: string | null }) => `${c.colorName}|${c.fitName ?? ''}`;
  const colorLabelOf = (c: { readonly colorName: string; readonly fitName: string | null }) => { const sf = c.fitName ? c.fitName.split('（')[0]!.trim() : ''; return sf && sf !== '均码' && sf !== '标准' ? `${c.colorName}/${sf}` : c.colorName; };
  const pickProd = (pr: ReplenishmentProductStockDto) => { setActiveProduct(pr); setActiveColor(pr.colors[0] ? colorKeyOf(pr.colors[0]) : ''); setSearch(pr.productCode); setSuggestions([]); };
  const startScan = async () => {
    const Detector = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => { detect: (s: HTMLVideoElement) => Promise<{ rawValue?: string }[]> } }).BarcodeDetector;
    if (!navigator.mediaDevices?.getUserMedia || !Detector) { showToast('当前浏览器不支持实时扫一维码，请直接输入货号后 4 位'); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); streamRef.current = stream; setScanning(true);
      setTimeout(() => {
        if (videoRef.current) { videoRef.current.srcObject = stream; void videoRef.current.play(); }
        const det = new Detector({ formats: ['ean_13', 'code_128', 'code_39', 'qr_code'] });
        const tick = async () => {
          if (!streamRef.current || !videoRef.current) return;
          try { const raw = (await det.detect(videoRef.current))[0]?.rawValue?.trim(); if (raw) { stopCamera(); const r = await client.searchProductStock(raw); if (r.items[0]) { pickProd(r.items[0]); showToast(`已识别 ${r.items[0].productCode}`); } else showToast(`未匹配条码 ${raw}`); return; } } catch {}
          if (streamRef.current) requestAnimationFrame(() => void tick());
        };
        requestAnimationFrame(() => void tick());
      }, 120);
    } catch { stopCamera(); showToast('未能开启摄像头权限，请直接输入货号查询'); }
  };
  const tap = (pr: ReplenishmentProductStockDto, color: string, sz: { skuId: string; sizeName: string; stock: string | null }, delta: number) => { if (formLocked) return; setCart(old => { const next = Math.min(9999, Math.max(0, (old[sz.skuId]?.quantity ?? 0) + delta)), c = { ...old }; if (!next) delete c[sz.skuId]; else c[sz.skuId] = { skuId: sz.skuId, productCode: pr.productCode, productName: pr.productName, colorName: color, sizeName: sz.sizeName, quantity: next, stockRef: sz.stock }; return c; }); };
  const editExact = (pr: ReplenishmentProductStockDto, color: string, sz: { skuId: string; sizeName: string; stock: string | null }) => { if (formLocked) return; const raw = window.prompt(`修改 ${pr.productCode}（${color}/${sz.sizeName}）补货件数（输 0 清空）：`, String(cart[sz.skuId]?.quantity ?? 0)); if (raw === null) return; const t = raw.trim(); if (!/^\d{1,4}$/.test(t)) { showToast('请输入 0 至 9999 的整数'); return; } const n = Number(t); setCart(old => { const c = { ...old }; if (!n) delete c[sz.skuId]; else c[sz.skuId] = { skuId: sz.skuId, productCode: pr.productCode, productName: pr.productName, colorName: color, sizeName: sz.sizeName, quantity: n, stockRef: sz.stock }; return c; }); };
  const submit = async () => {
    const items = Object.values(cart).map(i => ({ skuId: i.skuId, quantity: i.quantity }));
    if (!hallId) { showToast('请选择所属门店'); return; }
    if (!items.length && !note.trim()) { showToast('请先轻点尺码选货，或在备注栏填写需求'); return; }
    setBusy(true); setPendingSubmit(true);
    const reqKey = submitKey.current;
    saveMobilePendingCreate({ key: reqKey, hallId, authorName, note, cart });
    try {
      const r = await client.createOrder({ hallId, authorName, note, clientRequestKey: reqKey, items });
      removeMobilePendingCreate(reqKey);
      setPendingSubmit(false);
      submitKey.current = `wx-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      setCart({}); setNote(''); setActiveProduct(null); setSearch(''); setSubTab('list');
      const bufMins = Math.max(0, Math.round((new Date(r.order.printReadyAt).getTime() - new Date(r.order.createdAt).getTime()) / 60000));
      showToast(r.order.status === 'WITHDRAWN' ? `原补货单 ${r.order.number} 已创建并已撤回` : r.order.canWithdraw && bufMins > 0 ? `已提交 ${r.order.number}！${bufMins} 分钟内可撤回` : `已提交 ${r.order.number}`);
      setListTick(v => v + 1);
    } catch (e) {
      if (e instanceof ReplenishmentHttpError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429) {
        removeMobilePendingCreate(reqKey);
        setPendingSubmit(false);
      }
      showToast(e instanceof Error ? e.message : '提交失败');
    } finally { setBusy(false); }
  };
  const withdraw = async (id: string, number: string, targetHallId = hallId) => {
    if (formLocked) return;
    if ((Object.keys(cart).length > 0 || note.trim()) && !window.confirm('当前填单页还有未提交的内容，撤回历史单将覆盖当前草稿，是否继续？')) return;
    setBusy(true);
    try { localStorage.setItem(`${LS_RETRY_PREFIX}${id}`, JSON.stringify({ id, number, hallId: targetHallId })); } catch {}
    setRetryWithdraws(readMobileRetries());
    try {
      const r = await client.withdrawOrder(id, targetHallId), next: Record<string, CartItem> = {};
      for (const l of r.order.lines) next[l.skuId] = { skuId: l.skuId, productCode: l.productCode, productName: l.productName, colorName: colorLabelOf(l), sizeName: l.sizeName, quantity: l.quantity, stockRef: l.sourceStock ?? null };
      try { localStorage.removeItem(`${LS_RETRY_PREFIX}${id}`); } catch {}
      setRetryWithdraws(readMobileRetries()); setHallId(r.order.hallId); setAuthorName(r.order.authorName === '未填写' ? '' : r.order.authorName); setCart(next); setNote(r.order.note); setSubTab('form'); showToast(`已撤回 ${r.order.number}，内容已恢复到表单`);
      setListTick(v => v + 1);
    } catch (e) { if (e instanceof ReplenishmentHttpError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) { try { localStorage.removeItem(`${LS_RETRY_PREFIX}${id}`); } catch {} setRetryWithdraws(readMobileRetries()); setListTick(v => v + 1); } showToast(e instanceof Error ? e.message : '撤回失败，可点击重试恢复原单'); } finally { setBusy(false); }
  };

  if (linkError) return <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f4f5f7', padding: 24 }}><div style={{ background: '#fff', borderRadius: 16, padding: 24, textAlign: 'center', maxWidth: 340, width: '100%' }}><div style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>补货表链接不可用</div><div style={{ fontSize: 13, color: '#86909c' }}>{linkError}</div></div></div>;
  const storeName = stores.find(s => s.hallId === hallId)?.hallName ?? '门店', cartList = Object.values(cart), totalQty = cartList.reduce((a, b) => a + b.quantity, 0), styleCount = new Set(cartList.map(i => i.productCode)).size, pendingCount = orders.filter(o => o.status === 'PENDING').length;
  const groupedCart = (() => { const m = new Map<string, { code: string; color: string; pairs: string[]; total: number; skuIds: string[] }>(); for (const it of cartList) { const k = `${it.productCode}|${it.colorName}`; if (!m.has(k)) m.set(k, { code: it.productCode, color: it.colorName, pairs: [], total: 0, skuIds: [] }); const r = m.get(k)!; r.pairs.push(`${it.sizeName}×${it.quantity}`); r.total += it.quantity; r.skuIds.push(it.skuId); } return [...m.values()]; })();
  const colorObj = activeProduct?.colors.find(c => colorKeyOf(c) === activeColor) ?? activeProduct?.colors[0] ?? null;
  const hasOver = colorObj ? colorObj.sizes.some(sz => sz.stock !== null && BigInt(cart[sz.skuId]?.quantity ?? 0) > BigInt(sz.stock)) : false;

  return (
    <div style={{ minHeight: '100vh', background: '#f4f5f7', color: '#1d2129', fontFamily: 'PingFang SC, Microsoft YaHei, sans-serif', display: 'flex', flexDirection: 'column', maxWidth: 520, margin: '0 auto' }}>
      <div style={{ background: '#fff', position: 'sticky', top: 0, zIndex: 20, borderBottom: '1px solid #e5e6eb' }}>
        <div style={{ padding: '12px 16px 8px', textAlign: 'center', fontSize: 16, fontWeight: 600 }}>杰卫亚补货表</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', fontSize: 13, fontWeight: 500 }}>
          <button type="button" disabled={busy} onClick={() => setSubTab('form')} style={{ padding: '10px 0', border: 0, background: 'transparent', cursor: 'pointer', color: subTab === 'form' ? '#165dff' : '#86909c', borderBottom: `2px solid ${subTab === 'form' ? '#165dff' : 'transparent'}` }}>填补货单</button>
          <button type="button" disabled={busy} onClick={() => setSubTab('list')} style={{ padding: '10px 0', border: 0, background: 'transparent', cursor: 'pointer', color: subTab === 'list' ? '#165dff' : '#86909c', borderBottom: `2px solid ${subTab === 'list' ? '#165dff' : 'transparent'}` }}>本店进度 {pendingCount > 0 && <span style={{ marginLeft: 4, padding: '1px 6px', borderRadius: 999, background: '#fff3e0', color: '#b25e09', fontSize: 11 }}>{pendingCount}</span>}</button>
        </div>
      </div>
      {toast && <div style={{ position: 'fixed', top: 64, left: '50%', transform: 'translateX(-50%)', zIndex: 50, background: 'rgba(29,33,41,0.92)', color: '#fff', padding: '8px 14px', borderRadius: 999, fontSize: 12, maxWidth: '88vw' }}>{toast}</div>}
      {scanning && <div style={{ position: 'fixed', inset: 0, zIndex: 60, background: '#000', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}><video ref={videoRef} playsInline muted style={{ width: '100%', maxHeight: '75vh', objectFit: 'cover' }} /><div style={{ color: '#fff', fontSize: 13, marginTop: 12 }}>请将吊牌条码对准取景框</div><button type="button" onClick={stopCamera} style={{ marginTop: 16, padding: '8px 24px', borderRadius: 999, border: '1px solid #fff', background: 'transparent', color: '#fff', fontSize: 13 }}>关闭扫码</button></div>}

      {subTab === 'form' ? (
        <>
          <div style={{ padding: '12px 12px 84px', display: 'flex', flexDirection: 'column', gap: 10, flex: 1 }}>
            {pendingSubmit && !busy && <div style={{ background: '#fff3e0', color: '#b25e09', borderRadius: 10, padding: '8px 12px', fontSize: 12 }}>上次提交未收到服务器回执，已锁定当前内容；请直接点击底部「重试确认提交」核实结果，避免重复下单。</div>}
            <div style={{ background: '#fff', borderRadius: 12, padding: 12, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
              <div><div style={{ fontSize: 12, color: '#86909c', marginBottom: 4 }}>门店 <span style={{ color: '#b42318' }}>*</span></div><select disabled={formLocked} value={hallId} onChange={e => setHallId(e.target.value)} style={{ width: '100%', border: 0, borderRadius: 8, background: '#f2f3f5', padding: '8px 10px', fontSize: 13, fontWeight: 500 }}>{hallId && !stores.some(s => s.hallId === hallId) && <option value={hallId}>原提交门店</option>}{stores.map(s => <option key={s.hallId} value={s.hallId}>{s.hallName}</option>)}</select></div>
              <div><div style={{ fontSize: 12, color: '#86909c', marginBottom: 4 }}>填写人（选填）</div><input disabled={formLocked} type="text" value={authorName} onChange={e => setAuthorName(e.target.value)} placeholder="姓名" style={{ width: '100%', border: 0, borderRadius: 8, background: '#f2f3f5', padding: '8px 10px', fontSize: 13 }} /></div>
            </div>
            <div style={{ background: '#fff', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 10, boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, position: 'relative' }}>
                <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
                  <input disabled={formLocked} type="text" value={search} onChange={e => onSearch(e.target.value)} placeholder="输入货号查多立方库存" style={{ width: '100%', border: 0, borderRadius: 8, background: '#f2f3f5', padding: '8px 28px 8px 10px', fontSize: 13, fontFamily: 'monospace' }} />
                  {search && !formLocked && <button type="button" onClick={() => { setSearch(''); setSuggestions([]); }} style={{ position: 'absolute', right: 6, top: 6, border: 0, background: 'transparent', color: '#86909c', fontSize: 16, cursor: 'pointer' }}>×</button>}
                  {suggestions.length > 0 && !formLocked && <div style={{ position: 'absolute', left: 0, right: 0, top: '100%', marginTop: 6, zIndex: 30, background: '#fff', border: '1px solid #e5e6eb', borderRadius: 10, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', maxHeight: 240, overflowY: 'auto' }}>{suggestions.map(pr => <button key={pr.productId} type="button" onMouseDown={e => { e.preventDefault(); pickProd(pr); }} style={{ width: '100%', textAlign: 'left', padding: '10px 12px', border: 0, borderBottom: '1px solid #f2f3f5', background: '#fff', display: 'flex', justifyContent: 'space-between', fontSize: 12, cursor: 'pointer' }}><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><strong style={{ fontFamily: 'monospace' }}>{pr.productCode}</strong><span style={{ color: '#86909c', marginLeft: 6 }}>{pr.productName}</span></span><span style={{ color: '#86909c', flexShrink: 0, marginLeft: 8 }}>余 {pr.totalStock === null ? '—' : pr.totalStock}</span></button>)}</div>}
                </div>
                <button type="button" disabled={formLocked} onClick={() => void startScan()} style={{ flexShrink: 0, border: 0, borderRadius: 8, background: '#eef4ff', color: '#165dff', padding: '8px 10px', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}>扫吊牌</button>
              </div>
              {activeProduct && colorObj && (
                <div style={{ borderTop: '1px solid #f2f3f5', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}><span style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{activeProduct.productCode} · {activeProduct.productName}</span><button type="button" onClick={() => { setActiveProduct(null); setSearch(''); }} style={{ border: 0, background: 'transparent', color: '#165dff', fontSize: 12, flexShrink: 0, cursor: 'pointer' }}>搜下一款</button></div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>{activeProduct.colors.map(c => { const ck = colorKeyOf(c), lbl = colorLabelOf(c), pCnt = c.sizes.reduce((a, sz) => a + (cart[sz.skuId]?.quantity ?? 0), 0), act = ck === colorKeyOf(colorObj); return <button key={ck} type="button" onClick={() => setActiveColor(ck)} style={{ border: 0, borderRadius: 999, padding: '4px 12px', fontSize: 12, fontWeight: 500, cursor: 'pointer', background: act ? '#165dff' : '#f2f3f5', color: act ? '#fff' : '#4e5969' }}>{lbl}{pCnt > 0 ? ` · ${pCnt}` : ''}</button>; })}</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
                    {colorObj.sizes.map(sz => { const lbl = colorLabelOf(colorObj), q = cart[sz.skuId]?.quantity ?? 0, over = sz.stock !== null && BigInt(q) > BigInt(sz.stock); return <div key={sz.skuId} onClick={() => tap(activeProduct, lbl, sz, 1)} style={{ position: 'relative', borderRadius: 8, padding: '6px 2px', textAlign: 'center', cursor: 'pointer', userSelect: 'none', background: q > 0 ? (over ? '#fff3e0' : '#eef4ff') : '#f5f6f8', boxShadow: q > 0 ? `inset 0 0 0 1.5px ${over ? '#b25e09' : '#165dff'}` : undefined }}>{q > 0 && <button type="button" onClick={e => { e.stopPropagation(); tap(activeProduct, lbl, sz, -1); }} style={{ position: 'absolute', top: -8, right: -8, width: 24, height: 24, border: 0, background: 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}><span style={{ width: 16, height: 16, borderRadius: 999, background: '#4e5969', color: '#fff', fontSize: 12, lineHeight: '16px', textAlign: 'center' }}>−</span></button>}<div style={{ fontSize: 12, fontWeight: 600 }}>{sz.sizeName}</div><div style={{ fontSize: 11, color: '#86909c' }}>余{sz.stock === null ? '—' : sz.stock}</div>{q > 0 && <button type="button" onClick={e => { e.stopPropagation(); editExact(activeProduct, lbl, sz); }} style={{ marginTop: 3, border: 0, borderRadius: 999, padding: '0 6px', fontSize: 11, fontWeight: 600, color: '#fff', background: over ? '#b25e09' : '#165dff', cursor: 'pointer' }}>×{q}</button>}</div>; })}
                  </div>
                  {hasOver && <div style={{ background: '#fff3e0', color: '#b25e09', borderRadius: 8, padding: '6px 10px', fontSize: 12 }}>含超多立方余量尺码，仍可提交，以仓库实配为准</div>}
                </div>
              )}
            </div>
            <div style={{ background: '#fff', borderRadius: 12, overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
              <div style={{ padding: '8px 12px', borderBottom: '1px solid #f2f3f5', display: 'flex', justifyContent: 'space-between', fontSize: 12 }}><span style={{ fontWeight: 600 }}>已添加补货</span><span style={{ color: '#86909c' }}>{styleCount} 款 · {totalQty} 件</span></div>
              {!groupedCart.length ? <div style={{ padding: 14, textAlign: 'center', fontSize: 12, color: '#86909c' }}>暂未添加货品，在上方输货号轻点尺码即可加入</div> : <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}><tbody>{groupedCart.map(r => <tr key={`${r.code}-${r.color}`} style={{ borderBottom: '1px solid #f2f3f5' }}><td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}><strong style={{ fontFamily: 'monospace' }}>{r.code}</strong> {r.color}</td><td style={{ padding: '8px 6px', color: '#4e5969' }}>{r.pairs.join('、')}</td><td style={{ padding: '8px 6px', textAlign: 'right', fontWeight: 600 }}>{r.total}</td><td style={{ padding: '8px 10px', textAlign: 'right' }}><button type="button" disabled={formLocked} onClick={() => setCart(old => { const c = { ...old }; for (const id of r.skuIds) delete c[id]; return c; })} style={{ border: 0, background: 'transparent', color: '#b42318', cursor: 'pointer' }}>删</button></td></tr>)}</tbody></table>}
            </div>
            <div style={{ background: '#fff', borderRadius: 12, padding: 12, boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}><div style={{ fontSize: 12, fontWeight: 500, marginBottom: 6 }}>备注 / 辅料需求</div><textarea disabled={formLocked} rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="衣架、手提袋、急件说明等（仅填备注也可提交）" style={{ width: '100%', border: 0, borderRadius: 8, background: '#f2f3f5', padding: '8px 10px', fontSize: 13, resize: 'none' }} /></div>
          </div>
          <div style={{ position: 'fixed', left: '50%', transform: 'translateX(-50%)', bottom: 0, width: '100%', maxWidth: 520, background: '#fff', borderTop: '1px solid #e5e6eb', padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', zIndex: 25 }}><div style={{ fontSize: 14, fontWeight: 600 }}>共 {totalQty} 件</div><button type="button" disabled={busy} onClick={() => void submit()} style={{ border: 0, borderRadius: 999, background: '#165dff', color: '#fff', padding: '9px 20px', fontSize: 13, fontWeight: 500, cursor: 'pointer' }}>{busy ? '提交中…' : pendingSubmit ? '重试确认提交' : `提交至 ${storeName}`}</button></div>
        </>
      ) : (
        <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {retryWithdraws.map(rw => (
            <div key={rw.id} style={{ background: '#fff3e0', color: '#b25e09', borderRadius: 10, padding: '10px 12px', fontSize: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span>撤回 {rw.number} 未收到结果，可重试恢复明细</span>
              <button type="button" disabled={busy} onClick={() => void withdraw(rw.id, rw.number, rw.hallId)} style={{ border: 0, borderRadius: 6, background: '#b25e09', color: '#fff', padding: '5px 10px', fontSize: 12, fontWeight: 500, cursor: 'pointer', flexShrink: 0 }}>重试恢复</button>
            </div>
          ))}
          {ordersErr ? <div style={{ padding: 28, textAlign: 'center', color: '#b42318', fontSize: 13 }}>{ordersErr}</div> : !orders.length ? <div style={{ padding: 40, textAlign: 'center', color: '#86909c', fontSize: 13 }}>本店暂无补货记录</div> : orders.map(o => {
            const isDone = o.status === 'COMPLETED';
            return (
              <div key={o.id} style={{ background: '#fff', borderRadius: 12, padding: 12, fontSize: 12, boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}><span style={{ fontFamily: 'monospace', fontWeight: 600 }}>{o.number}</span><span style={{ padding: '2px 8px', borderRadius: 4, fontWeight: 500, background: isDone ? '#e8ffea' : '#fff3e0', color: isDone ? '#009a29' : '#b25e09' }}>{isDone ? '已完成' : '待处理'}</span></div>
                <div style={{ color: '#86909c', marginBottom: 6 }}>{formatBeijingTime(o.createdAt)} · {o.authorName} · 共 {o.totalQuantity} 件</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>{o.categories.length ? o.categories.map(c => <span key={c.categoryName} style={{ background: '#f2f3f5', color: '#4e5969', padding: '2px 7px', borderRadius: 4 }}>{c.categoryName} {c.quantity}</span>) : <span style={{ color: '#86909c' }}>仅备注</span>}</div>
                {o.note && <div style={{ color: '#86909c', marginTop: 6 }}>备注：{o.note}</div>}
                {o.canWithdraw && o.source === 'WECHAT' && <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid #f2f3f5', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><span style={{ background: '#e8f3ff', color: '#165dff', padding: '2px 8px', borderRadius: 4 }}>缓冲期内可撤回</span><button type="button" onClick={() => void withdraw(o.id, o.number, o.hallId)} style={{ border: 0, background: 'transparent', color: '#b42318', fontWeight: 500, cursor: 'pointer' }}>撤回</button></div>}
                {isDone && o.trackings.map((tk, idx) => { const tr = tracksByNo[tk.no]; return <div key={tk.no} style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid #f2f3f5' }}><div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}><span style={{ fontFamily: 'monospace', fontWeight: 500 }}>{o.trackings.length > 1 ? `箱${idx + 1} · ` : ''}{tk.carrier} {tk.no}</span><button type="button" onClick={() => { void navigator.clipboard?.writeText(tk.no).catch(() => {}); showToast(`已复制 ${tk.no}`); }} style={{ border: 0, background: 'transparent', color: '#165dff', cursor: 'pointer' }}>复制</button></div>{tr?.tracks.length ? <div style={{ background: '#f7f8fa', borderRadius: 8, padding: 8, color: '#4e5969' }}>{tr.tracks[0]!.time} {tr.tracks[0]!.description}</div> : <div style={{ background: '#f7f8fa', borderRadius: 8, padding: '6px 8px', display: 'flex', justifyContent: 'space-between', color: '#86909c' }}><span>点击直查完整物流</span><a href={tr?.queryUrl ?? `https://www.kuaidi100.com/chaxun?nu=${encodeURIComponent(tk.no)}`} target="_blank" rel="noopener noreferrer" style={{ color: '#165dff', textDecoration: 'none' }}>查轨迹 →</a></div>}</div>; })}
                {isDone && !o.trackings.length && <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid #f2f3f5', color: '#86909c' }}>已完成（无单号 / 自送）</div>}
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
