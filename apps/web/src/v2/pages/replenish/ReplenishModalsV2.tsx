import { useEffect, useMemo, useRef, useState } from 'react';
import { Input } from '@arco-design/web-react';
import type { ReplenishmentConfigDto, ReplenishmentOrderDetailDto, ReplenishmentOrderSummaryDto, ReplenishmentTrackingResultDto } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import { ReplenishmentHttpError, type ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { buildReplenishmentA4PrintHtml, buildReplenishmentMatrixGroups, buildWindowsAutoPrintAgentBat, formatBeijingTime, openReplenishmentPrintWindow } from '../../../replenishment/print-a4.ts';
import { UiAlertBar, UiButton, UiModal, UiSelect, UiStatusTag } from '../../ui/index.ts';
import { inferCourierLabel } from './model.ts';
import { downloadQrPng, encodeQrMatrix } from './qr-code.ts';

const BUFFER_CHOICES = [{ value: '10', label: '10 分钟（默认）' }, { value: '5', label: '5 分钟' }, { value: '2', label: '2 分钟' }, { value: '0', label: '不缓冲，立即打印' }];
const TIME_OPTS = Array.from({ length: 36 }, (_, i) => `${String(Math.floor((360 + i * 30) / 60)).padStart(2, '0')}:${String((360 + i * 30) % 60).padStart(2, '0')}`);

function OfflineQrSvg({ text }: { readonly text: string }) {
  const pathData = useMemo(() => {
    try { const qr = encodeQrMatrix(text), qz = 3, total = qr.size + qz * 2, parts: string[] = []; for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) if (qr.modules[r * qr.size + c]) parts.push(`M${c + qz},${r + qz}h1v1h-1z`); return { total, d: parts.join('') }; } catch { return null; }
  }, [text]);
  return pathData ? <svg xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${pathData.total} ${pathData.total}`} shapeRendering="crispEdges" role="img" aria-label="微信免登录补货表二维码"><rect width={pathData.total} height={pathData.total} fill="#ffffff" /><path d={pathData.d} fill="#1d2129" /></svg> : null;
}

export function ReplenishWithdrawConfirmModalV2(p: { target: { readonly id: string; readonly number: string; readonly storeName?: string } | null; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  return <UiModal visible={p.target !== null} title="撤回补货单" width={420} maskClosable={!p.busy} escToExit={!p.busy} onCancel={() => { if (!p.busy) p.onCancel(); }} footer={<><UiButton disabled={p.busy} onClick={p.onCancel}>先不撤回</UiButton><UiButton type="primary" status="danger" loading={p.busy} onClick={p.onConfirm}>确认撤回并重填</UiButton></>}><p style={{ margin: 0, lineHeight: 1.6 }}>确定撤回补货单 <strong>{p.target?.number}</strong>{p.target?.storeName ? `（${p.target.storeName}）` : ''} 吗？撤回后原单将作废，已填货品与备注会自动带回新建表单供你修改重提。</p></UiModal>;
}
export function ReplenishRevertConfirmModalV2(p: { orderNumber: string | null; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  return <UiModal visible={p.orderNumber !== null} title="退回待处理" width={420} maskClosable={!p.busy} escToExit={!p.busy} onCancel={() => { if (!p.busy) p.onCancel(); }} footer={<><UiButton disabled={p.busy} onClick={p.onCancel}>取消</UiButton><UiButton type="primary" status="danger" loading={p.busy} onClick={p.onConfirm}>确认退回</UiButton></>}><p style={{ margin: 0, lineHeight: 1.6 }}>确定将 <strong>{p.orderNumber}</strong> 退回「待处理」状态吗？退回后将清空已登记的物流单号，需重新发货完成。</p></UiModal>;
}

export function ReplenishPrintModalV2(p: { order: ReplenishmentOrderDetailDto | null; client: ReplenishmentHttpClient; onClose: () => void; onPrinted: (order: ReplenishmentOrderDetailDto, claimedAt: string) => Promise<{ readonly printCount: number; readonly printedAt: string }> }) {
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), [live, setLive] = useState<ReplenishmentOrderDetailDto | null>(null), [claimedAt, setClaimedAt] = useState<string | null>(null), [confirmLeaveOpen, setConfirmLeaveOpen] = useState(false);
  const claimedRef = useRef<{ orderId: string; claimedAt: string } | null>(null), mountedRef = useRef(true), confirmingRef = useRef(false);
  useEffect(() => { const prev = claimedRef.current; if (prev && prev.orderId !== p.order?.id && !confirmingRef.current) { claimedRef.current = null; void p.client.markPrinted(prev.orderId, undefined, 'release', prev.claimedAt).catch(() => {}); } setErr(''); setLive(p.order); setClaimedAt(null); setConfirmLeaveOpen(false); }, [p.order?.id, p.client]);
  useEffect(() => { mountedRef.current = true; const onPageHide = () => { const a = claimedRef.current; if (a && !confirmingRef.current) { claimedRef.current = null; void p.client.markPrinted(a.orderId, undefined, 'release', a.claimedAt, true).catch(() => {}); } }; window.addEventListener('pagehide', onPageHide); return () => { mountedRef.current = false; window.removeEventListener('pagehide', onPageHide); onPageHide(); }; }, [p.client]);
  useEffect(() => {
    if (!claimedAt || !live?.id) return;
    const oid = live.id, lease = claimedAt;
    const iv = window.setInterval(() => {
      if (confirmingRef.current || claimedRef.current?.claimedAt !== lease) return;
      void p.client.markPrinted(oid, undefined, 'claim', lease).catch(e => { if (!mountedRef.current || confirmingRef.current || claimedRef.current?.claimedAt !== lease) return; const msg = e instanceof Error ? e.message : ''; if (msg.includes('PRINT_BUSY') || msg.includes('占用') || msg.includes('撤回')) { claimedRef.current = null; setClaimedAt(null); setErr('打印占用已超时或被其他任务接管，请核对是否已出纸后重新操作。'); } });
    }, 45_000);
    return () => window.clearInterval(iv);
  }, [claimedAt, live?.id, p.client]);
  if (!live) return null;
  const order = live, html = buildReplenishmentA4PrintHtml({ ...order, printCount: order.printCount + 1, printedAt: new Date().toISOString() });
  const forceClose = () => { if (busy) return; const a = claimedRef.current; claimedRef.current = null; if (a) void p.client.markPrinted(a.orderId, undefined, 'release', a.claimedAt).catch(() => {}); setClaimedAt(null); setConfirmLeaveOpen(false); p.onClose(); };
  const requestClose = () => { if (busy) return; if (claimedRef.current) { setConfirmLeaveOpen(true); return; } forceClose(); };
  const triggerPrint = async () => {
    if (claimedRef.current?.orderId === order.id) return;
    setBusy(true); setErr(''); const prevLease = claimedRef.current?.orderId === order.id ? claimedRef.current.claimedAt : undefined; let newlyAcquiredLease: string | null = null, renewed = false;
    try {
      const c = await p.client.markPrinted(order.id, undefined, 'claim', prevLease);
      newlyAcquiredLease = c.claimedAt ?? null; renewed = Boolean(prevLease && newlyAcquiredLease === prevLease);
      if (!mountedRef.current) { if (newlyAcquiredLease) void p.client.markPrinted(order.id, undefined, 'release', newlyAcquiredLease).catch(() => {}); return; }
      claimedRef.current = newlyAcquiredLease ? { orderId: order.id, claimedAt: newlyAcquiredLease } : null; if (renewed) setClaimedAt(newlyAcquiredLease);
      const fresh = (await p.client.getDetail(order.id)).order;
      if (!mountedRef.current) { if (newlyAcquiredLease) void p.client.markPrinted(order.id, undefined, 'release', newlyAcquiredLease).catch(() => {}); claimedRef.current = null; return; }
      setLive(fresh); setClaimedAt(newlyAcquiredLease); openReplenishmentPrintWindow({ ...fresh, printCount: fresh.printCount + 1, printedAt: new Date().toISOString() });
    } catch (e) {
      if (newlyAcquiredLease && !renewed) { if (claimedRef.current?.claimedAt === newlyAcquiredLease) claimedRef.current = null; if (mountedRef.current) setClaimedAt(null); void p.client.markPrinted(order.id, undefined, 'release', newlyAcquiredLease).catch(() => {}); }
      else if (!newlyAcquiredLease && e instanceof ReplenishmentHttpError && e.status === 409) { claimedRef.current = null; if (mountedRef.current) setClaimedAt(null); }
      if (mountedRef.current) setErr(e instanceof Error ? e.message : '补货单已被撤回或自动打印正在出纸中，请稍候。');
    } finally { if (mountedRef.current) setBusy(false); }
  };
  const markDone = async () => {
    if (!claimedAt) return;
    setBusy(true); setErr(''); confirmingRef.current = true;
    try { const res = await p.onPrinted(order, claimedAt); claimedRef.current = null; if (mountedRef.current) { setClaimedAt(null); setLive({ ...order, printStatus: 'PRINTED', printCount: res.printCount, printedAt: res.printedAt }); } }
    catch (e) { if (e instanceof ReplenishmentHttpError && e.status === 409) { claimedRef.current = null; if (mountedRef.current) setClaimedAt(null); } if (mountedRef.current) setErr(e instanceof Error ? e.message : '补货单已被撤回或无法标记打印。'); }
    finally { confirmingRef.current = false; if (mountedRef.current) setBusy(false); }
  };
  return (
    <>
      <UiModal visible title={`配货单打印预览 · ${order.number}（${order.storeName}）`} width={900} maskClosable={!busy && !claimedAt} escToExit={!busy} onCancel={requestClose} footer={<div className="rp-modal-footer-split"><span className="rp-footer-hint">仅点「确认已出纸」才标记已打印；未确认直接关闭将释放占用，继续交由仓库自动打印。</span><div className="rp-modal-footer-actions"><UiButton disabled={busy} onClick={requestClose}>{claimedAt ? '取消并关闭' : '关闭'}</UiButton><UiButton type={claimedAt ? 'primary' : 'secondary'} disabled={!claimedAt} loading={busy} onClick={() => void markDone()}>确认已出纸</UiButton><UiButton type={claimedAt ? 'secondary' : 'primary'} disabled={Boolean(claimedAt)} loading={busy} onClick={() => void triggerPrint()}>打印</UiButton></div></div>}>
        <div className="rp-modal-stack">{err ? <UiAlertBar tone="danger" label="打印提示">{err}</UiAlertBar> : null}{claimedAt ? <UiAlertBar tone="info" label="已占位">已暂停该单自动打印以防重打。请确认打印机实际出纸后点击「确认已出纸」。</UiAlertBar> : null}<iframe title="杰卫亚服饰补货配货单打印预览" srcDoc={html} className="rp-print-frame" /></div>
      </UiModal>
      <UiModal visible={confirmLeaveOpen} title="尚未确认是否已出纸" width={420} onCancel={() => setConfirmLeaveOpen(false)} footer={<><UiButton onClick={() => setConfirmLeaveOpen(false)}>留下来确认</UiButton><UiButton type="primary" status="warning" onClick={forceClose}>未出纸，释放并关闭</UiButton></>}><p style={{ margin: 0, lineHeight: 1.6 }}>你已点击「打印」但尚未点击「确认已出纸」。直接关闭将释放本次打印占用，仓库自动打印守护可能会再次出纸；确认尚未出纸再关闭吗？</p></UiModal>
    </>
  );
}

export function ReplenishShipModalV2(p: { targets: readonly ReplenishmentOrderSummaryDto[]; onClose: () => void; onConfirm: (orderIds: readonly string[], trackings: readonly string[], expectedStatus: 'PENDING' | 'COMPLETED', expectedTrackingNos?: readonly string[], expectedUpdatedAtById?: Readonly<Record<string, string>>) => Promise<void> }) {
  const isEdit = p.targets.length === 1 && p.targets[0]!.status === 'COMPLETED';
  const snapUpd = (list: readonly ReplenishmentOrderSummaryDto[]): Record<string, string> => Object.fromEntries(list.flatMap(t => (t.updatedAt ? [[t.id, t.updatedAt]] : [])));
  const [tags, setTags] = useState<string[]>(() => (isEdit ? p.targets[0]!.trackings.map(t => t.no) : []));
  const initialNosRef = useRef<readonly string[]>(isEdit ? p.targets[0]!.trackings.map(t => t.no) : []), initialUpdRef = useRef<Record<string, string>>(snapUpd(p.targets));
  const [input, setInput] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState(''), inputRef = useRef<HTMLInputElement | null>(null);
  const targetKey = p.targets.map(t => `${t.id}:${t.status}:${t.updatedAt ?? ''}`).join(',');
  useEffect(() => { if (p.targets.length) { const init = isEdit ? p.targets[0]!.trackings.map(t => t.no) : []; initialNosRef.current = init; initialUpdRef.current = snapUpd(p.targets); setTags(init); setInput(''); setErr(''); window.setTimeout(() => inputRef.current?.focus(), 60); } }, [targetKey]);
  if (!p.targets.length) return null;
  const ids = p.targets.map(t => t.id), hasBufferOrder = p.targets.some(t => t.canWithdraw);
  const commit = async (list: readonly string[]) => { setBusy(true); setErr(''); try { await p.onConfirm(ids, list, isEdit ? 'COMPLETED' : 'PENDING', isEdit ? initialNosRef.current : undefined, initialUpdRef.current); p.onClose(); } catch (e) { setErr(e instanceof Error ? e.message : '保存发货信息失败，已保留你刚扫入的单号，请核对后重试。'); } finally { setBusy(false); } };
  const addTag = (raw: string) => { const v = raw.trim().toUpperCase(); if (!v || tags.includes(v)) return tags; const n = [...tags, v]; setTags(n); return n; };
  const onEnter = () => { const v = input.trim().toUpperCase(); if (!v) { if (tags.length && !busy) void commit(tags); return; } addTag(v); setInput(''); };
  const onSave = () => { const list = input.trim() ? addTag(input) : tags; setInput(''); if (list.length) void commit(list); };
  return (
    <UiModal visible title={p.targets.length > 1 ? `批量合箱填单号（共 ${p.targets.length} 单）` : isEdit ? '修改物流单号' : '填单号完成'} width={520} maskClosable={!busy} escToExit={!busy} onCancel={() => { if (!busy) p.onClose(); }} footer={<div className="rp-modal-footer-split"><UiButton disabled={busy} onClick={() => void commit([])}>无单号直接完成</UiButton><div className="rp-modal-footer-actions"><UiButton disabled={busy} onClick={p.onClose}>取消</UiButton><UiButton type="primary" loading={busy} disabled={!tags.length && !input.trim()} onClick={onSave}>{isEdit ? '保存单号' : '保存并完成'}</UiButton></div></div>}>
      <div className="rp-modal-stack">
        {err ? <UiAlertBar tone="danger" label="保存未完成">{err}</UiAlertBar> : null}
        {hasBufferOrder ? <UiAlertBar tone="warning" label="含缓冲中单据">所选单据中含仍在缓冲期内的补货单（门店此时仍可撤回），请确认后再发货。</UiAlertBar> : null}
        <div className="rp-modal-list-box">{p.targets.map(t => <div key={t.id} className="rp-modal-list-row"><span><strong className="rp-meta-value--mono">{t.number}</strong> · {t.storeName}（{t.authorName} · {t.totalQuantity}件）</span>{t.canWithdraw ? <span className="rp-mini-badge rp-mini-badge--warning">缓冲中</span> : null}</div>)}</div>
        <div><div className="rp-meta-label" style={{ marginBottom: 6 }}>扫入或输入快递单号（回车添箱，空框再回车直接完成）</div><Input ref={inst => { inputRef.current = inst?.dom ?? null; }} value={input} onChange={setInput} onPressEnter={onEnter} placeholder="扫码枪扫入面单号，如 SF1689203847123" style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }} allowClear disabled={busy} /></div>
        <div className="rp-tag-list">{!tags.length ? <span className="rp-settings-desc">暂未扫入快递单号，支持多箱连续扫码添加</span> : tags.map(no => <span key={no} className="rp-tracking-chip"><span>{inferCourierLabel(no)} {no}</span><button type="button" disabled={busy} aria-label={`移除单号 ${no}`} onClick={() => setTags(prev => prev.filter(x => x !== no))}>×</button></span>)}</div>
      </div>
    </UiModal>
  );
}

export function ReplenishLogisticsModalV2(p: { order: ReplenishmentOrderSummaryDto | null; client: ReplenishmentHttpClient; onClose: () => void; onNotify: (msg: string) => void }) {
  const [results, setResults] = useState<readonly ReplenishmentTrackingResultDto[]>([]), [loading, setLoading] = useState(false), [err, setErr] = useState('');
  useEffect(() => {
    setResults([]); setErr(''); if (!p.order?.trackings.length) return;
    const ctrl = new AbortController(); setLoading(true);
    void Promise.all(p.order.trackings.map(t => p.client.queryTracking(t.no, ctrl.signal))).then(l => { if (!ctrl.signal.aborted) setResults(l); }, e => { if (!ctrl.signal.aborted) setErr(e instanceof Error ? e.message : '物流轨迹读取失败'); }).finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [p.order, p.client]);
  if (!p.order) return null;
  const copyNo = (no: string) => { void navigator.clipboard?.writeText(no).catch(() => {}); p.onNotify(`已复制快递单号：${no}`); };
  return (
    <UiModal visible title={`物流轨迹 · ${p.order.number}`} width={560} onCancel={p.onClose} footer={<UiButton onClick={p.onClose}>关闭</UiButton>}>
      {err ? <UiAlertBar tone="danger" label="查询失败">{err}</UiAlertBar> : loading ? <div className="rp-modal-stack" aria-busy="true"><span className="nj-skel-bar" style={{ width: '60%', height: 18 }} /><span className="nj-skel-bar" style={{ width: '90%', height: 14 }} /></div> : !results.length ? <div className="rp-settings-desc">本单暂无快递单号。</div> : (
        <div className="rp-logistics-list">{results.map((r, idx) => <div key={r.trackingNo} className="rp-logistics-card"><div className="rp-logistics-head"><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}><strong>{results.length > 1 ? `箱 ${idx + 1} · ` : ''}{r.carrier}</strong><span className="rp-meta-value--mono">{r.trackingNo}</span>{r.isSigned ? <UiStatusTag tone="success" label="已签收" /> : null}</span><span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><UiButton type="text" onClick={() => copyNo(r.trackingNo)}>复制</UiButton><a href={r.queryUrl} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--nj-color-primary)', fontSize: 12, textDecoration: 'none' }}>快递100直查 →</a></span></div><div className="rp-logistics-body">{r.tracks.length ? <div className="rp-timeline">{r.tracks.map((s, si) => <div key={si} className="rp-timeline-step"><div className="rp-timeline-step__time">{s.time}</div><div className="rp-timeline-step__desc">{s.description}</div></div>)}</div> : <div className="rp-settings-desc">暂未获取到在线轨迹，可点右上角「复制」或「快递100直查」查看完整物流。</div>}</div></div>)}</div>
      )}
    </UiModal>
  );
}

export function ReplenishTransferModalV2(p: { order: ReplenishmentOrderDetailDto | null; pendingLines?: readonly { readonly skuId: string; readonly quantity: number }[] | null; onClose: () => void; onGenerate: (lines: readonly { readonly skuId: string; readonly quantity: number }[]) => Promise<void> }) {
  const [qtyMap, setQtyMap] = useState<Record<string, number>>({}), [hiddenRows, setHiddenRows] = useState<Set<string>>(new Set()), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  useEffect(() => { if (!p.order) return; const init: Record<string, number> = {}; for (const l of (p.pendingLines?.length ? p.pendingLines : p.order.lines)) init[l.skuId] = (init[l.skuId] ?? 0) + l.quantity; setQtyMap(init); setHiddenRows(new Set()); setErr(''); }, [p.order?.id]);
  useEffect(() => { if (!p.pendingLines?.length) return; const next: Record<string, number> = {}; for (const l of p.pendingLines) next[l.skuId] = (next[l.skuId] ?? 0) + l.quantity; setQtyMap(next); setHiddenRows(new Set()); }, [p.pendingLines]);
  if (!p.order) return null;
  const order = p.order, groups = buildReplenishmentMatrixGroups(order.lines), activeLines: { skuId: string; quantity: number }[] = [];
  for (const g of groups) for (const r of g.rows) { const rk = `${g.groupKey}|${r.productId}|${r.colorName}|${r.fitName ?? ''}`; if (hiddenRows.has(rk)) continue; for (const sz of g.sizes) for (const id of (r.skusBySize[sz] ?? [])) if ((qtyMap[id] ?? 0) > 0) activeLines.push({ skuId: id, quantity: qtyMap[id]! }); }
  const locked = Boolean(p.pendingLines?.length), totalQty = activeLines.reduce((a, b) => a + b.quantity, 0);
  const run = async () => { if (!activeLines.length) return; setBusy(true); setErr(''); try { await p.onGenerate(activeLines); p.onClose(); } catch (e) { setErr(e instanceof Error ? e.message : '生成调拨单草稿失败'); } finally { setBusy(false); } };
  return (
    <UiModal visible title="一键生成调拨单草稿" width={860} maskClosable={!busy} escToExit={!busy} onCancel={() => { if (!busy) p.onClose(); }} footer={<div className="rp-modal-footer-split"><span className="rp-footer-hint">本次实配共 <strong style={{ color: 'var(--nj-color-text)' }}>{totalQty}</strong> 件，生成后将直接跳转新版调拨单</span><div className="rp-modal-footer-actions"><UiButton disabled={busy} onClick={p.onClose}>取消</UiButton><UiButton type="primary" loading={busy} disabled={!activeLines.length} onClick={() => void run()}>{locked ? '重试确认原草稿' : '生成并打开调拨单'}</UiButton></div></div>}>
      <div className="rp-modal-stack">
        {err ? <UiAlertBar tone="danger" label="生成失败">{err}</UiAlertBar> : null}
        {locked ? <UiAlertBar tone="info" label="待确认上次请求">上次生成调拨草稿尚未收到服务器回复，已锁住上次填写的实配数量以防重复建单；点击「重试确认原草稿」即可安全核实结果。</UiAlertBar> : null}
        <div className="rp-settings-desc">调出仓库：<strong style={{ color: 'var(--nj-color-text)' }}>{order.sourceWarehouseName}</strong> → 调入门店：<strong style={{ color: 'var(--nj-color-text)' }}>{order.storeName}</strong>（可按仓库实际配货数调整下方各尺码件数）</div>
        <div className="nj-theme nj-matrix is-editable" style={{ maxHeight: '52vh' }}><div className="nj-matrix__scroll">{groups.map(g => {
          const vRows = g.rows.filter(r => !hiddenRows.has(`${g.groupKey}|${r.productId}|${r.colorName}|${r.fitName ?? ''}`));
          if (!vRows.length) return null;
          return <section key={g.groupKey} className="nj-matrix__section"><table className="nj-matrix__table"><colgroup><col className="nj-mx-col-product" /><col className="nj-mx-col-color" />{g.sizes.map(sz => <col key={sz} className="nj-mx-col-size" />)}<col className="nj-mx-col-subtotal" /><col style={{ width: 68 }} /></colgroup><thead><tr><th>款号／商品名称</th><th>颜色／版型</th>{g.sizes.map(sz => <th key={sz} className="nj-mx-size-th nj-mx-grid-cell">{sz}</th>)}<th className="nj-mx-num nj-mx-grid-cell">小计</th><th className="nj-mx-action-th nj-mx-grid-cell">操作</th></tr></thead><tbody>{vRows.map(r => { const rk = `${g.groupKey}|${r.productId}|${r.colorName}|${r.fitName ?? ''}`, rt = g.sizes.reduce((a, sz) => a + (r.skusBySize[sz] ?? []).reduce((s, id) => s + (qtyMap[id] ?? 0), 0), 0); return <tr key={rk}><td><div className="nj-mx-product-cell"><strong className="nj-mx-code">{r.productCode}</strong><span className="nj-mx-name">{r.productName}</span></div></td><td>{r.colorLabel}</td>{g.sizes.map(sz => { const ids = r.skusBySize[sz] ?? []; return !ids.length ? <td key={sz} className="nj-mx-size-td nj-mx-grid-cell nj-mx-size-blank" /> : <td key={sz} className="nj-mx-size-td nj-mx-grid-cell">{ids.map(id => <input key={id} type="text" inputMode="numeric" disabled={busy || locked} className="nj-mx-qty-input" aria-label={`${r.productCode} ${r.colorLabel} ${sz} 实配数量`} value={qtyMap[id] || ''} onChange={e => { const raw = e.target.value.trim(); if (raw === '') setQtyMap(o => ({ ...o, [id]: 0 })); else if (/^\d{1,4}$/.test(raw)) setQtyMap(o => ({ ...o, [id]: Number(raw) })); }} />)}</td>; })} <td className="nj-mx-num nj-mx-subtotal nj-mx-grid-cell">{rt || ''}</td><td className="nj-mx-action-td nj-mx-grid-cell"><button type="button" className="nj-mx-link nj-mx-link--danger" disabled={busy || locked} onClick={() => setHiddenRows(o => new Set(o).add(rk))}>移除</button></td></tr>; })}</tbody></table></section>;
        })}</div></div>
      </div>
    </UiModal>
  );
}

export function ReplenishSettingsModalV2(p: { visible: boolean; config: ReplenishmentConfigDto | null; onClose: () => void; onSave: (patch: { printWindowStart: string; printWindowEnd: string; bufferMinutes: number; sfSenderPhoneLast4: string }) => Promise<void>; onNotify: (msg: string) => void }) {
  const [start, setStart] = useState('08:30'), [end, setEnd] = useState('20:30'), [buffer, setBuffer] = useState('10'), [sf4, setSf4] = useState('1881'), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  useEffect(() => { if (!p.config) return; setStart(p.config.printWindowStart); setEnd(p.config.printWindowEnd); setBuffer(String(p.config.bufferMinutes)); setSf4(p.config.sfSenderPhoneLast4); setErr(''); }, [p.config, p.visible]);
  const timeChoices = useMemo(() => [...new Set([start, end, ...TIME_OPTS])].sort().map(t => ({ value: t, label: t })), [start, end]);
  if (!p.visible || !p.config) return null;
  const fullUrl = `${window.location.origin}${p.config.publicPath}`, ps = p.config.printerStatus;
  const downloadAgent = () => { if (!p.config?.printToken) return; const f = buildWindowsAutoPrintAgentBat(window.location.origin, p.config.printToken, '1106'), u = URL.createObjectURL(new Blob([f.content], { type: 'text/plain;charset=utf-8' })), a = document.createElement('a'); a.href = u; a.download = f.filename; a.click(); window.setTimeout(() => URL.revokeObjectURL(u), 1000); p.onNotify('已下载 HP 1106 自动打印守护安装包，在仓库电脑双击即可开机自启'); };
  const save = async () => { setBusy(true); setErr(''); try { await p.onSave({ printWindowStart: start, printWindowEnd: end, bufferMinutes: Number(buffer), sfSenderPhoneLast4: sf4.trim() }); p.onClose(); } catch (e) { setErr(e instanceof Error ? e.message : '保存设置失败'); } finally { setBusy(false); } };
  return (
    <UiModal visible title="补货表设置" width={560} maskClosable={!busy} escToExit={!busy} onCancel={() => { if (!busy) p.onClose(); }} footer={<><UiButton disabled={busy} onClick={p.onClose}>取消</UiButton><UiButton type="primary" loading={busy} onClick={() => void save()}>保存设置</UiButton></>}>
      <div className="rp-modal-stack">
        {err ? <UiAlertBar tone="danger" label="保存失败">{err}</UiAlertBar> : null}
        <div className="rp-settings-section">
          <div><div className="rp-settings-title">打单时间与缓冲规则</div><div className="rp-settings-desc">夜间提交的补货单将在次日开窗时按序自动出纸；缓冲期内门店可自行撤回修改。</div></div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div className="rp-meta-item"><span className="rp-meta-label">自动打印时间窗</span><div style={{ display: 'flex', alignItems: 'center', gap: 6 }}><UiSelect value={start} onChange={setStart} choices={timeChoices} showSearch={false} ariaLabel="自动打印开始时间" /><span className="rp-settings-desc">至</span><UiSelect value={end} onChange={setEnd} choices={timeChoices} showSearch={false} ariaLabel="自动打印结束时间" /></div></div>
            <div className="rp-meta-item"><span className="rp-meta-label">提交后静默缓冲时间</span><UiSelect value={buffer} onChange={setBuffer} choices={BUFFER_CHOICES} showSearch={false} ariaLabel="静默缓冲时间" /></div>
          </div>
          <div className="rp-meta-item" style={{ maxWidth: 240 }}><span className="rp-meta-label">仓库寄件手机号后 4 位（顺丰查轨迹自动附带）</span><Input maxLength={4} value={sf4} onChange={setSf4} placeholder="如 1881" style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }} /></div>
        </div>
        <div className="rp-settings-section">
          <div><div className="rp-settings-title">门店微信免登录入口</div><div className="rp-settings-desc">全公司共用链接与离线二维码，发到门店微信群或打印张贴，点开即填。</div></div>
          <div className="rp-qr-box"><div className="rp-qr-preview"><OfflineQrSvg text={fullUrl} /></div><div className="rp-qr-info"><div className="rp-qr-url">{fullUrl}</div><div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><UiButton onClick={() => { void navigator.clipboard?.writeText(fullUrl).catch(() => {}); p.onNotify('已复制门店微信免登录补货链接'); }}>复制链接</UiButton><UiButton onClick={() => { try { downloadQrPng(fullUrl, '杰卫亚补货表-门店微信扫码入口.png'); p.onNotify('已下载门店补货表二维码图片'); } catch { p.onNotify('当前链接较长，暂无法导出二维码，请直接复制链接发送'); } }}>下载二维码</UiButton></div></div></div>
        </div>
        <div className="rp-settings-section"><div className="rp-settings-row"><div><div className="rp-settings-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span>HP 1106 自动打印守护（Windows）</span><UiStatusTag tone={ps === 'ONLINE' ? 'success' : ps === 'ERROR' ? 'danger' : 'neutral'} label={ps === 'ONLINE' ? '在线' : ps === 'ERROR' ? '异常' : '未连机'} /></div><div className="rp-settings-desc" style={{ marginTop: 4 }}>{p.config.printerName ? `打印机：${p.config.printerName}` : '尚未检测到连机打印机'}{p.config.printerHeartbeatAt ? ` · 最近心跳 ${formatBeijingTime(p.config.printerHeartbeatAt)}` : ''}</div>{ps === 'ERROR' && p.config.printerErrorMessage ? <div style={{ fontSize: 12, color: 'var(--nj-color-error-text)', marginTop: 3 }}>异常原因：{p.config.printerErrorMessage}</div> : null}</div><UiButton onClick={downloadAgent} disabled={!p.config.printToken}>下载安装包</UiButton></div></div>
      </div>
    </UiModal>
  );
}
