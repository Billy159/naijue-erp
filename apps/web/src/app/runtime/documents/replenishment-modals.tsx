import { useEffect, useRef, useState } from 'react';
import Alert from '@arco-design/web-react/es/Alert';
import Button from '@arco-design/web-react/es/Button';
import Input from '@arco-design/web-react/es/Input';
import Select from '@arco-design/web-react/es/Select';
import Tag from '@arco-design/web-react/es/Tag';
import type { ReplenishmentConfigDto, ReplenishmentOrderDetailDto, ReplenishmentOrderSummaryDto, ReplenishmentTrackingResultDto } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import { StandardOverlay } from '../../../components/standard-overlay.tsx';
import { ReplenishmentHttpError, type ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { buildReplenishmentA4PrintHtml, buildReplenishmentMatrixGroups, buildWindowsAutoPrintAgentBat, openReplenishmentPrintWindow } from '../../../replenishment/print-a4.ts';

const inferCarrier = (no: string) => /^SF\d{10,}/.test(no) ? '顺丰速运' : /^(?:ZT|75|78|73|54|37)\d{10,}/.test(no) ? '中通快递' : /^(?:YT|YTO)\d{10,}/.test(no) ? '圆通速递' : /^(?:YD|43|46|31)\d{11,}/.test(no) ? '韵达快递' : /^(?:JD|JDV|JDVA)\d{10,}/.test(no) ? '京东物流' : '快递包裹';
const BUFFER_OPTS = [{ value: 10, label: '10 分钟（默认）' }, { value: 5, label: '5 分钟' }, { value: 2, label: '2 分钟' }, { value: 0, label: '不缓冲，立即打印' }];
const TIME_OPTS = Array.from({ length: 36 }, (_, i) => {
  const mins = 6 * 60 + i * 30;
  const hh = String(Math.floor(mins / 60)).padStart(2, '0');
  const mm = String(mins % 60).padStart(2, '0');
  return `${hh}:${mm}`;
});

export function ReplenishmentPrintModal(p: { order: ReplenishmentOrderDetailDto | null; client: ReplenishmentHttpClient; onClose: () => void; onPrinted: (order: ReplenishmentOrderDetailDto, claimedAt: string) => Promise<{ readonly printCount: number; readonly printedAt: string }> }) {
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), [live, setLive] = useState<ReplenishmentOrderDetailDto | null>(null), [claimedAt, setClaimedAt] = useState<string | null>(null);
  const claimedRef = useRef<{ orderId: string; claimedAt: string } | null>(null);
  const mountedRef = useRef(true);
  const confirmingRef = useRef(false);
  useEffect(() => {
    const prev = claimedRef.current;
    if (prev && prev.orderId !== p.order?.id && !confirmingRef.current) {
      claimedRef.current = null;
      void p.client.markPrinted(prev.orderId, undefined, 'release', prev.claimedAt).catch(() => {});
    }
    setErr(''); setLive(p.order); setClaimedAt(null);
  }, [p.order?.id, p.client]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const active = claimedRef.current;
      if (active && !confirmingRef.current) {
        claimedRef.current = null;
        void p.client.markPrinted(active.orderId, undefined, 'release', active.claimedAt).catch(() => {});
      }
    };
  }, [p.client]);
  useEffect(() => {
    if (!claimedAt || !live?.id) return;
    const oid = live.id, lease = claimedAt;
    const iv = window.setInterval(() => {
      if (confirmingRef.current || claimedRef.current?.claimedAt !== lease) return;
      void p.client.markPrinted(oid, undefined, 'claim', lease).catch(e => {
        if (!mountedRef.current || confirmingRef.current || claimedRef.current?.claimedAt !== lease) return;
        const msg = e instanceof Error ? e.message : '';
        if (msg.includes('PRINT_BUSY') || msg.includes('占用') || msg.includes('撤回')) {
          claimedRef.current = null;
          setClaimedAt(null);
          setErr('打印占用已超时或被其他任务接管，请核对是否已出纸后重新操作');
        }
      });
    }, 45_000);
    const onPageHide = () => {
      if (confirmingRef.current || claimedRef.current?.claimedAt !== lease) return;
      claimedRef.current = null;
      setClaimedAt(null);
      void p.client.markPrinted(oid, undefined, 'release', lease, true).catch(() => {});
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.clearInterval(iv);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [claimedAt, live?.id, p.client]);
  if (!live) return null;
  const order = live, html = buildReplenishmentA4PrintHtml({ ...order, printCount: order.printCount + 1, printedAt: new Date().toISOString() });
  const closeModal = () => { if (busy) return; const active = claimedRef.current; claimedRef.current = null; if (active) void p.client.markPrinted(active.orderId, undefined, 'release', active.claimedAt).catch(() => {}); setClaimedAt(null); p.onClose(); };
  const triggerPrint = async () => {
    if (claimedRef.current?.orderId === order.id) return;
    setBusy(true); setErr('');
    const prevLease = claimedRef.current?.orderId === order.id ? claimedRef.current.claimedAt : undefined;
    let newlyAcquiredLease: string | null = null;
    let renewedExisting = false;
    try {
      const c = await p.client.markPrinted(order.id, undefined, 'claim', prevLease);
      newlyAcquiredLease = c.claimedAt ?? null;
      renewedExisting = Boolean(prevLease && newlyAcquiredLease === prevLease);
      if (!mountedRef.current) {
        if (newlyAcquiredLease) void p.client.markPrinted(order.id, undefined, 'release', newlyAcquiredLease).catch(() => {});
        return;
      }
      claimedRef.current = newlyAcquiredLease ? { orderId: order.id, claimedAt: newlyAcquiredLease } : null;
      if (renewedExisting) setClaimedAt(newlyAcquiredLease);
      const fresh = (await p.client.getDetail(order.id)).order;
      if (!mountedRef.current) {
        if (newlyAcquiredLease) void p.client.markPrinted(order.id, undefined, 'release', newlyAcquiredLease).catch(() => {});
        claimedRef.current = null;
        return;
      }
      const printDoc: ReplenishmentOrderDetailDto = { ...fresh, printCount: fresh.printCount + 1, printedAt: new Date().toISOString() };
      setLive(fresh); setClaimedAt(newlyAcquiredLease); openReplenishmentPrintWindow(printDoc);
    } catch (e) {
      if (newlyAcquiredLease && !renewedExisting) {
        if (claimedRef.current?.claimedAt === newlyAcquiredLease) claimedRef.current = null;
        if (mountedRef.current) setClaimedAt(null);
        void p.client.markPrinted(order.id, undefined, 'release', newlyAcquiredLease).catch(() => {});
      } else if (!newlyAcquiredLease && e instanceof ReplenishmentHttpError && e.status === 409) {
        claimedRef.current = null;
        if (mountedRef.current) setClaimedAt(null);
      }
      if (mountedRef.current) setErr(e instanceof Error ? e.message : '补货单已被撤回或自动打印正在出纸中，请稍候');
    } finally { if (mountedRef.current) setBusy(false); }
  };
  const markDone = async () => { if (!claimedAt) return; setBusy(true); setErr(''); confirmingRef.current = true; try { const res = await p.onPrinted(order, claimedAt), next: ReplenishmentOrderDetailDto = { ...order, printStatus: 'PRINTED', printCount: res.printCount, printedAt: res.printedAt }; claimedRef.current = null; if (mountedRef.current) { setClaimedAt(null); setLive(next); } } catch (e) { if (e instanceof ReplenishmentHttpError && e.status === 409) { claimedRef.current = null; if (mountedRef.current) setClaimedAt(null); } if (mountedRef.current) setErr(e instanceof Error ? e.message : '补货单已被撤回或无法标记打印'); } finally { confirmingRef.current = false; if (mountedRef.current) setBusy(false); } };
  return (
    <StandardOverlay title={`打印预览 · ${order.number}（${order.storeName}）`} closeLabel="关闭打印预览" close={closeModal} closePlacement="header" width={900} footer={
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 8 }}>
        <span style={{ fontSize: 12, color: '#86909c' }}>仅点「确认已出纸」才会标记已打印；未确认直接关闭将释放占用，继续交由自动打印</span>
        <div style={{ display: 'flex', gap: 8 }}><Button disabled={busy} onClick={closeModal}>{claimedAt ? '取消/关闭' : '关闭'}</Button><Button type={claimedAt ? 'primary' : 'default'} disabled={!claimedAt} loading={busy} onClick={() => void markDone()}>确认已出纸</Button><Button type={claimedAt ? 'default' : 'primary'} disabled={Boolean(claimedAt)} loading={busy} onClick={() => void triggerPrint()}>打印</Button></div>
      </div>
    }>
      {err && <Alert type="error" content={err} style={{ marginBottom: 10 }} />}
      <iframe title="补货配货单打印预览" srcDoc={html} style={{ width: '100%', height: '66vh', border: '1px solid #e5e6eb', borderRadius: 4, background: '#fff' }} />
    </StandardOverlay>
  );
}

export function ReplenishmentShipModal(p: { targets: readonly ReplenishmentOrderSummaryDto[]; onClose: () => void; onConfirm: (orderIds: readonly string[], trackings: readonly string[], expectedStatus: 'PENDING' | 'COMPLETED', expectedTrackingNos?: readonly string[], expectedUpdatedAtById?: Readonly<Record<string, string>>) => Promise<void> }) {
  const isEdit = p.targets.length === 1 && p.targets[0]!.status === 'COMPLETED';
  const snapUpd = (list: readonly ReplenishmentOrderSummaryDto[]): Record<string, string> => Object.fromEntries(list.flatMap(t => t.updatedAt ? [[t.id, t.updatedAt]] : []));
  const [tags, setTags] = useState<string[]>(() => (isEdit ? p.targets[0]!.trackings.map(t => t.no) : []));
  const initialNosRef = useRef<readonly string[]>(isEdit ? p.targets[0]!.trackings.map(t => t.no) : []);
  const initialUpdRef = useRef<Record<string, string>>(snapUpd(p.targets));
  const [input, setInput] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const ref = useRef<HTMLInputElement | null>(null);
  const targetKey = p.targets.map(t => `${t.id}:${t.status}`).join(',');
  useEffect(() => { if (p.targets.length) { const init = isEdit ? p.targets[0]!.trackings.map(t => t.no) : []; initialNosRef.current = init; initialUpdRef.current = snapUpd(p.targets); setTags(init); setInput(''); setErr(''); setTimeout(() => ref.current?.focus(), 60); } }, [targetKey]);
  if (!p.targets.length) return null;
  const ids = p.targets.map(t => t.id);
  const commit = async (list: readonly string[]) => { setBusy(true); setErr(''); try { await p.onConfirm(ids, list, isEdit ? 'COMPLETED' : 'PENDING', isEdit ? initialNosRef.current : undefined, initialUpdRef.current); p.onClose(); } catch (e) { setErr(e instanceof Error ? e.message : '保存发货信息失败'); } finally { setBusy(false); } };
  const onEnter = () => { const v = input.trim().toUpperCase(); if (!v) { if (tags.length && !busy) void commit(tags); return; } if (!tags.includes(v)) setTags(prev => [...prev, v]); setInput(''); };
  const onSave = () => { const v = input.trim().toUpperCase(), list = v && !tags.includes(v) ? [...tags, v] : tags; if (list.length) void commit(list); };
  return (
    <StandardOverlay title={p.targets.length > 1 ? `批量合箱填单号（共 ${p.targets.length} 单）` : (isEdit ? '修改物流单号' : '填单号完成')} closeLabel="关闭填单号弹窗" close={() => { if (!busy) p.onClose(); }} closePlacement="header" width={500} footer={
      <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', gap: 8 }}>
        <Button disabled={busy} onClick={() => void commit([])}>无单号直接完成</Button>
        <div style={{ display: 'flex', gap: 8 }}><Button disabled={busy} onClick={p.onClose}>取消</Button><Button type="primary" loading={busy} disabled={!tags.length && !input.trim()} onClick={onSave}>保存并完成</Button></div>
      </div>
    }>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
        {err && <Alert type="error" content={err} />}
        <div style={{ background: '#f7f8fa', border: '1px solid #e5e6eb', borderRadius: 4, padding: '8px 10px', color: '#4e5969', maxHeight: 120, overflowY: 'auto' }}>{p.targets.map(t => <div key={t.id}>{t.number} · {t.storeName}（{t.authorName}）</div>)}</div>
        <div>
          <div style={{ marginBottom: 6, fontWeight: 500 }}>扫入或输入快递单号（回车添加包裹；空框再按回车直接保存）</div>
          <Input ref={inst => { ref.current = inst?.dom ?? null; }} value={input} onChange={setInput} onPressEnter={onEnter} placeholder="扫面单自动回车生成标签，如 SF1689203847123" style={{ fontFamily: 'monospace' }} allowClear />
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, minHeight: 28 }}>
          {!tags.length ? <span style={{ color: '#86909c', fontSize: 12 }}>暂未扫入单号</span> : tags.map(no => (
            <Tag key={no} color="arcoblue" closable onClose={() => setTags(prev => prev.filter(x => x !== no))} style={{ fontFamily: 'monospace' }}>{inferCarrier(no)} {no}</Tag>
          ))}
        </div>
      </div>
    </StandardOverlay>
  );
}

export function ReplenishmentLogisticsModal(p: { order: ReplenishmentOrderSummaryDto | null; client: ReplenishmentHttpClient; onClose: () => void; notify: (msg: string) => void }) {
  const [results, setResults] = useState<readonly ReplenishmentTrackingResultDto[]>([]), [loading, setLoading] = useState(false), [err, setErr] = useState('');
  useEffect(() => {
    setResults([]); setErr('');
    if (!p.order || !p.order.trackings.length) return;
    const ctrl = new AbortController(); setLoading(true);
    void Promise.all(p.order.trackings.map(t => p.client.queryTracking(t.no, ctrl.signal))).then(list => { if (!ctrl.signal.aborted) setResults(list); }, e => { if (!ctrl.signal.aborted) setErr(e instanceof Error ? e.message : '物流轨迹读取失败'); }).finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [p.order, p.client]);
  if (!p.order) return null;
  const copy = (t: string) => { void navigator.clipboard?.writeText(t).catch(() => {}); p.notify(`已复制单号：${t}`); };
  return (
    <StandardOverlay title={`物流轨迹 · ${p.order.number}`} closeLabel="关闭物流轨迹" close={p.onClose} closePlacement="header" width={540} footer={<Button onClick={p.onClose}>关闭</Button>}>
      {err ? <Alert type="error" content={err} /> : loading ? <div style={{ padding: 20, textAlign: 'center', color: '#86909c' }}>正在查询物流轨迹…</div> : !results.length ? <div style={{ padding: 16, color: '#86909c' }}>暂无快递单号。</div> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxHeight: '60vh', overflowY: 'auto', fontSize: 13 }}>
          {results.map((r, idx) => (
            <div key={r.trackingNo} style={{ borderTop: idx > 0 ? '1px solid #e5e6eb' : undefined, paddingTop: idx > 0 ? 12 : 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#f7f8fa', border: '1px solid #e5e6eb', borderRadius: 4, padding: '6px 10px', marginBottom: 8 }}>
                <span><strong>{results.length > 1 ? `箱 ${idx + 1} · ` : ''}{r.carrier}</strong> <span style={{ fontFamily: 'monospace' }}>{r.trackingNo}</span> {r.isSigned && <Tag size="small" color="green" style={{ marginLeft: 4 }}>已签收</Tag>}</span>
                <span style={{ display: 'flex', gap: 4, alignItems: 'center' }}><Button type="text" size="mini" onClick={() => copy(r.trackingNo)}>复制</Button><a href={r.queryUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#165dff', fontSize: 12, textDecoration: 'none' }}>直查 →</a></span>
              </div>
              {r.tracks.length ? <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingLeft: 10, borderLeft: '2px solid #e5e6eb' }}>{r.tracks.map((s, si) => <div key={si}><div style={{ fontSize: 12, color: '#86909c' }}>{s.time}</div><div style={{ color: si === 0 ? '#1d2129' : '#4e5969', fontWeight: si === 0 ? 500 : 400 }}>{s.description}</div></div>)}</div> : <div style={{ color: '#86909c', fontSize: 12 }}>暂未获取到在线轨迹，可点右上角「复制」或「直查」查看完整物流。</div>}
            </div>
          ))}
        </div>
      )}
    </StandardOverlay>
  );
}

export function ReplenishmentTransferModal(p: { order: ReplenishmentOrderDetailDto | null; pendingLines?: readonly { readonly skuId: string; readonly quantity: number }[] | null; onClose: () => void; onGenerate: (lines: readonly { readonly skuId: string; readonly quantity: number }[]) => Promise<void> }) {
  const [qtyMap, setQtyMap] = useState<Record<string, number>>({}), [hiddenRows, setHiddenRows] = useState<Set<string>>(new Set()), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  useEffect(() => {
    if (!p.order) return;
    const init: Record<string, number> = {};
    if (p.pendingLines && p.pendingLines.length) {
      for (const l of p.pendingLines) init[l.skuId] = (init[l.skuId] ?? 0) + l.quantity;
    } else {
      for (const l of p.order.lines) init[l.skuId] = (init[l.skuId] ?? 0) + l.quantity;
    }
    setQtyMap(init); setHiddenRows(new Set()); setErr('');
  }, [p.order?.id]);
  useEffect(() => {
    if (!p.pendingLines || !p.pendingLines.length) return;
    const next: Record<string, number> = {};
    for (const l of p.pendingLines) next[l.skuId] = (next[l.skuId] ?? 0) + l.quantity;
    setQtyMap(next); setHiddenRows(new Set());
  }, [p.pendingLines]);
  if (!p.order) return null;
  const order = p.order, groups = buildReplenishmentMatrixGroups(order.lines), activeLines: { skuId: string; quantity: number }[] = [];
  for (const g of groups) for (const r of g.rows) { const rk = `${g.groupKey}|${r.productId}|${r.colorName}|${r.fitName ?? ''}`; if (hiddenRows.has(rk)) continue; for (const sz of g.sizes) for (const id of (r.skusBySize[sz] ?? [])) if ((qtyMap[id] ?? 0) > 0) activeLines.push({ skuId: id, quantity: qtyMap[id]! }); }
  const locked = Boolean(p.pendingLines && p.pendingLines.length > 0);
  const totalQty = activeLines.reduce((a, b) => a + b.quantity, 0);
  const run = async () => { if (!activeLines.length) return; setBusy(true); setErr(''); try { await p.onGenerate(activeLines); p.onClose(); } catch (e) { setErr(e instanceof Error ? e.message : '生成调拨单草稿失败'); } finally { setBusy(false); } };
  return (
    <StandardOverlay title="一键带出调拨单草稿" closeLabel="关闭转调拨弹窗" close={() => { if (!busy) p.onClose(); }} closePlacement="header" width={820} footer={
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
        <span style={{ fontSize: 12, color: '#86909c' }}>当前草稿共 <strong>{totalQty}</strong> 件</span>
        <div style={{ display: 'flex', gap: 8 }}><Button disabled={busy} onClick={p.onClose}>取消</Button><Button type="primary" loading={busy} disabled={!activeLines.length} onClick={() => void run()}>{locked ? '重试原草稿请求' : '生成调拨单草稿'}</Button></div>
      </div>
    }>
      {err && <Alert type="error" content={err} style={{ marginBottom: 10 }} />}
      {locked && <Alert type="info" content="检测到上次生成草稿尚未收到回执，已锁定上次提交的数量以防止重复建单；点击「重试原草稿请求」即可安全确认结果。" style={{ marginBottom: 10 }} />}
      <div style={{ fontSize: 12, color: '#86909c', marginBottom: 10 }}>调出仓库：<strong style={{ color: '#1d2129' }}>{order.sourceWarehouseName}</strong>　→　调入门店：<strong style={{ color: '#1d2129' }}>{order.storeName}</strong></div>
      <div style={{ maxHeight: '55vh', overflow: 'auto' }}>
        {groups.map(g => {
          const vRows = g.rows.filter(r => !hiddenRows.has(`${g.groupKey}|${r.productId}|${r.colorName}|${r.fitName ?? ''}`));
          if (!vRows.length) return null;
          return (
            <section key={g.groupKey} className="mx-section" style={{ marginBottom: 10 }}>
              <table className="mx-table" style={{ width: '100%' }}>
                <thead><tr><th className="mx-product">款号／商品名称</th><th className="tc-color mx-color">颜色</th>{g.sizes.map(sz => <th key={sz} data-size-id={sz} style={{ width: 58, textAlign: 'center' }}>{sz}</th>)}<th className="tc-subtotal" style={{ position: 'static', right: 'auto', boxShadow: 'none', textAlign: 'center' }}>小计</th><th className="ui-action-cell">操作</th></tr></thead>
                <tbody>{vRows.map(r => { const rk = `${g.groupKey}|${r.productId}|${r.colorName}|${r.fitName ?? ''}`, rt = g.sizes.reduce((a, sz) => a + (r.skusBySize[sz] ?? []).reduce((s, id) => s + (qtyMap[id] ?? 0), 0), 0); return <tr key={rk}><td className="mx-product"><span className="mx-product-line"><strong>{r.productCode}</strong><span>{r.productName}</span></span></td><td className="tc-color mx-color">{r.colorLabel}</td>{g.sizes.map(sz => { const ids = r.skusBySize[sz] ?? []; return !ids.length ? <td key={sz} /> : <td key={sz}><div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'center' }}>{ids.map(id => <input key={id} disabled={busy || locked} className="tc-qty" type="text" inputMode="numeric" value={qtyMap[id] || ''} onChange={e => { const raw = e.target.value.trim(); if (raw === '') setQtyMap(o => ({ ...o, [id]: 0 })); else if (/^\d{1,4}$/.test(raw)) setQtyMap(o => ({ ...o, [id]: Number(raw) })); }} />)}</div></td>; })}<td className="tc-subtotal" style={{ position: 'static', right: 'auto', boxShadow: 'none', textAlign: 'center', fontWeight: 600 }}>{rt || ''}</td><td className="ui-action-cell"><button type="button" className="btn tc-link" style={{ color: 'var(--ca-danger, #b42318)' }} disabled={busy || locked} onClick={() => setHiddenRows(o => new Set(o).add(rk))}>删除</button></td></tr>; })}</tbody>
              </table>
            </section>
          );
        })}
      </div>
    </StandardOverlay>
  );
}

export function ReplenishmentSettingsModal(p: { visible: boolean; config: ReplenishmentConfigDto | null; onClose: () => void; onSave: (patch: { printWindowStart: string; printWindowEnd: string; bufferMinutes: number; sfSenderPhoneLast4: string }) => Promise<void>; notify: (msg: string) => void }) {
  const [start, setStart] = useState('08:30'), [end, setEnd] = useState('20:30'), [buffer, setBuffer] = useState(10), [sf4, setSf4] = useState('1881'), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  useEffect(() => { if (!p.config) return; setStart(p.config.printWindowStart); setEnd(p.config.printWindowEnd); setBuffer(p.config.bufferMinutes); setSf4(p.config.sfSenderPhoneLast4); setErr(''); }, [p.config, p.visible]);
  if (!p.visible || !p.config) return null;
  const fullUrl = `${window.location.origin}${p.config.publicPath}`, ps = p.config.printerStatus;
  const downloadAgent = () => { if (!p.config?.printToken) return; const f = buildWindowsAutoPrintAgentBat(window.location.origin, p.config.printToken, '1106'), u = URL.createObjectURL(new Blob([f.content], { type: 'text/plain;charset=utf-8' })), a = document.createElement('a'); a.href = u; a.download = f.filename; a.click(); setTimeout(() => URL.revokeObjectURL(u), 1000); p.notify('已下载 HP 1106 自动打印守护安装包，在仓库电脑双击即可开机自启'); };
  const save = async () => { setBusy(true); setErr(''); try { await p.onSave({ printWindowStart: start, printWindowEnd: end, bufferMinutes: buffer, sfSenderPhoneLast4: sf4 }); p.onClose(); } catch (e) { setErr(e instanceof Error ? e.message : '保存设置失败'); } finally { setBusy(false); } };
  return (
    <StandardOverlay title="补货表设置" closeLabel="关闭补货表设置" close={() => { if (!busy) p.onClose(); }} closePlacement="header" width={500} footer={
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}><Button disabled={busy} onClick={p.onClose}>取消</Button><Button type="primary" loading={busy} onClick={() => void save()}>保存设置</Button></div>
    }>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontSize: 13 }}>
        {err && <Alert type="error" content={err} />}
        <div>
          <div style={{ fontWeight: 500, marginBottom: 4 }}>自动打印时间窗</div>
          <div style={{ fontSize: 12, color: '#86909c', marginBottom: 6 }}>夜间提交的补货单将在次日开窗时按序自动出纸</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Select value={start} onChange={v => setStart(String(v))} style={{ width: 140 }} options={[...new Set([start, ...TIME_OPTS])].sort().map(t => ({ value: t, label: t }))} />
            <span style={{ color: '#86909c' }}>至</span>
            <Select value={end} onChange={v => setEnd(String(v))} style={{ width: 140 }} options={[...new Set([end, ...TIME_OPTS])].sort().map(t => ({ value: t, label: t }))} />
          </div>
        </div>
        <div>
          <div style={{ fontWeight: 500, marginBottom: 6 }}>提交后静默缓冲时间（缓冲期内营业员可撤回）</div>
          <Select value={buffer} onChange={v => setBuffer(Number(v))} options={BUFFER_OPTS} style={{ width: '100%' }} />
        </div>
        <div>
          <div style={{ fontWeight: 500, marginBottom: 6 }}>仓库寄件手机号后 4 位（顺丰查轨迹自动附带）</div>
          <Input maxLength={4} value={sf4} onChange={setSf4} style={{ fontFamily: 'monospace' }} />
        </div>
        <div style={{ height: 1, background: '#e5e6eb', margin: '2px 0' }} />
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <div><div style={{ fontWeight: 500 }}>微信免登录填报链接</div><div style={{ fontSize: 12, color: '#86909c', marginTop: 2 }}>全公司共用，发到门店群点开即填</div></div>
          <Button onClick={() => { void navigator.clipboard?.writeText(fullUrl).catch(() => {}); p.notify('已复制微信免登录填报链接'); }}>复制链接</Button>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <div>
            <div style={{ fontWeight: 500, display: 'flex', alignItems: 'center', gap: 6 }}>
              HP 1106 自动打印守护（Windows）
              <Tag size="small" color={ps === 'ONLINE' ? 'green' : ps === 'ERROR' ? 'red' : 'gray'}>{ps === 'ONLINE' ? '在线' : ps === 'ERROR' ? '异常' : '未连机'}</Tag>
            </div>
            <div style={{ fontSize: 12, color: '#86909c', marginTop: 2 }}>仓库电脑双击安装，自动出纸并监测缺纸</div>
          </div>
          <Button onClick={downloadAgent}>下载安装包</Button>
        </div>
      </div>
    </StandardOverlay>
  );
}
