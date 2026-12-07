import { useEffect, useRef, useState } from 'react';
import type { ReplenishmentOrderDetailDto, ReplenishmentProductStockDto, ReplenishmentStoreOption } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { buildReplenishmentMatrixGroups, formatBeijingTime } from '../../../replenishment/print-a4.ts';
import { createTransferCommandHttpClient } from '../../../transfers/commands/http-client.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import { ReplenishmentLogisticsModal, ReplenishmentPrintModal, ReplenishmentShipModal, ReplenishmentTransferModal } from './replenishment-modals.tsx';

export function ReplenishmentDetail(p: { id: string; role: 'ADMIN' | 'WAREHOUSE' | 'SALESPERSON'; scope: ReadScope; httpOptions: HttpQueryOptions; client: ReplenishmentHttpClient; newRequestKey: () => string; onWritingChange?: (writing: boolean) => void; back: () => void; openTransferEdit: (transferId: string) => void; onWithdrawnToEdit: (order: ReplenishmentOrderDetailDto) => void; notify: (msg: string) => void; denied: (error: HttpQueryError) => void }) {
  const isSales = p.role === 'SALESPERSON';
  const [order, setOrder] = useState<ReplenishmentOrderDetailDto | null>(null), [error, setError] = useState(''), [tick, setTick] = useState(0);
  const [shipOpen, setShipOpen] = useState(false), [printOpen, setPrintOpen] = useState(false), [logisticsOpen, setLogisticsOpen] = useState(false), [transferOpen, setTransferOpen] = useState(false);
  const transferKeyRef = useRef<{ sig: string; key: string } | null>(null);

  useEffect(() => {
    setError(''); const signal = p.scope.signal;
    void p.client.getDetail(p.id, signal).then(r => { if (!signal.aborted) setOrder(r.order); }, err => { if (signal.aborted) return; if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err); else setError(err instanceof Error ? err.message : '补货单详情读取失败'); });
  }, [p.id, p.scope, tick]);

  if (error) return <div className="iw-state" role="alert">{error} <button type="button" className="btn" onClick={() => setTick(v => v + 1)}>重试</button></div>;
  if (!order) return <p className="iw-state" role="status">正在读取补货单…</p>;
  const isDone = order.status === 'COMPLETED', groups = buildReplenishmentMatrixGroups(order.lines);
  const handleRevert = async () => { try { await p.client.revertOrder(order.id, p.scope.signal); p.notify(`${order.number} 已退回待处理`); setTick(v => v + 1); } catch (e) { p.notify(e instanceof Error ? e.message : '退回失败'); } };
  const handleWithdraw = async () => { p.onWritingChange?.(true); try { const r = await p.client.withdrawOrder(order.id); p.notify(`已撤回 ${r.order.number}，原内容已带回表单`); p.onWritingChange?.(false); p.onWithdrawnToEdit(r.order); } catch (e) { p.notify(e instanceof Error ? e.message : '撤回失败'); setTick(v => v + 1); } finally { p.onWritingChange?.(false); } };
  const handleGenTransfer = async (lines: readonly { readonly skuId: string; readonly quantity: number }[]) => {
    if (!order.sourceWarehouseId || !order.targetWarehouseId) { p.notify('缺少多立方总仓或营业厅默认仓库配置'); return; }
    const sig = lines.map(l => `${l.skuId}:${l.quantity}`).join(',');
    if (!transferKeyRef.current || transferKeyRef.current.sig !== sig) transferKeyRef.current = { sig, key: p.newRequestKey() };
    p.onWritingChange?.(true);
    try {
      const noteText = `由补货单 ${order.number} 生成${order.note ? `；${order.note}` : ''}`.slice(0, 200);
      const res = await createTransferCommandHttpClient(p.httpOptions).execute({ action: 'SAVE', requestKey: transferKeyRef.current.key, expectedVersion: null, proposal: { transferId: null, businessDate: order.businessDate, fromWarehouseId: order.sourceWarehouseId, toWarehouseId: order.targetWarehouseId, note: noteText, lines: lines.map(l => ({ existingLineId: null, skuId: l.skuId, quantity: String(l.quantity) })) } }, p.scope.signal);
      transferKeyRef.current = null;
      p.notify('已生成调拨单草稿'); p.onWritingChange?.(false); p.openTransferEdit(res.transferId);
    } finally { p.onWritingChange?.(false); }
  };

  return (
    <section className="tc-workbench">
      <div className="tc-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}><button type="button" className="btn" onClick={p.back}>← 返回列表</button><h1 style={{ fontFamily: 'monospace' }}>{order.number}</h1><span className={`status-pill ${isDone ? 'approved' : 'draft'}`}>{isDone ? '已完成' : '待处理'}</span></div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {isSales ? (order.canWithdraw && <button type="button" className="btn" onClick={() => void handleWithdraw()}>撤回</button>) : (
            <>{!isDone ? <button type="button" className="btn primary" onClick={() => setShipOpen(true)}>填单号完成</button> : <><button type="button" className="btn" onClick={() => setShipOpen(true)}>修改单号</button><button type="button" className="btn" onClick={() => void handleRevert()}>退回待处理</button></>}{order.lines.length > 0 && <button type="button" className="btn" onClick={() => setTransferOpen(true)}>一键转调拨单</button>}<button type="button" className="btn" onClick={() => setPrintOpen(true)}>打印</button></>
          )}
        </div>
      </div>

      <div style={{ background: '#fff', border: '1px solid #e5e6eb', borderRadius: 8, padding: 16, marginBottom: 14, fontSize: 13 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
          <div><div style={{ color: '#86909c', fontSize: 12 }}>申请营业厅</div><div style={{ fontWeight: 600, fontSize: 14, marginTop: 2 }}>{order.storeName}</div></div>
          <div><div style={{ color: '#86909c', fontSize: 12 }}>填写人</div><div style={{ marginTop: 4 }}>{order.authorName}</div></div>
          <div><div style={{ color: '#86909c', fontSize: 12 }}>提交时间</div><div style={{ marginTop: 4 }}>{formatBeijingTime(order.createdAt)}</div></div>
          {!isSales && <div><div style={{ color: '#86909c', fontSize: 12 }}>自动打印</div><div style={{ marginTop: 4 }}>{order.printStatus === 'PRINTED' ? `已打印（${formatBeijingTime(order.printedAt).slice(11)}，第 ${order.printCount} 次）` : order.canWithdraw ? '缓冲中' : '待自动打印'}</div></div>}
          <div><div style={{ color: '#86909c', fontSize: 12 }}>发货与物流</div><div style={{ marginTop: 4 }}>{!isDone ? <span style={{ color: '#86909c' }}>待发货</span> : !order.trackings.length ? <span style={{ color: '#86909c' }}>无单号完成</span> : <><strong>{order.trackings[0]!.carrier}</strong> <span style={{ fontFamily: 'monospace' }}>{order.trackings[0]!.no}</span>{order.trackings.length > 1 && <span className="tc-product-tag" style={{ marginLeft: 4 }}>共{order.trackings.length}箱</span>} <button type="button" className="link-btn" onClick={() => setLogisticsOpen(true)}>查看物流</button></>}</div></div>
        </div>
        <div style={{ borderTop: '1px solid #e5e6eb', marginTop: 12, paddingTop: 10 }}><span style={{ color: '#86909c' }}>门店备注 / 辅料需求：</span><span style={{ fontWeight: 500 }}>{order.note || '—'}</span></div>
      </div>

      <div style={{ background: '#fff', border: '1px solid #e5e6eb', borderRadius: 8, padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}><strong style={{ fontSize: 14 }}>补货货品明细</strong><span style={{ fontSize: 13, fontWeight: 600 }}>合计 {order.totalQuantity} 件</span></div>
        {!groups.length ? <div style={{ padding: 24, textAlign: 'center', color: '#86909c', fontSize: 13 }}>本单无具体款号明细，请查看上方备注需求</div> : (
          <div style={{ overflowX: 'auto' }}>
            {groups.map((g, gi) => (
              <table key={g.groupKey} className="data-table" style={{ width: '100%', marginTop: gi > 0 ? 12 : 0 }}>
                <thead><tr><th style={{ width: 42, textAlign: 'center' }}>序</th><th>存货名称</th><th style={{ width: 130 }}>款号</th><th style={{ width: 90, textAlign: 'center' }}>颜色</th>{g.sizes.map(sz => <th key={sz} style={{ width: 64, textAlign: 'center' }}>{sz}</th>)}<th style={{ width: 68, textAlign: 'center' }}>数量</th></tr></thead>
                <tbody>{g.rows.map((r, i) => <tr key={`${r.productId}-${r.colorLabel}`}><td style={{ textAlign: 'center' }}>{i + 1}</td><td>{r.productName}</td><td style={{ fontFamily: 'monospace', fontWeight: 600 }}>{r.productCode}</td><td style={{ textAlign: 'center' }}>{r.colorLabel}</td>{g.sizes.map(sz => <td key={sz} style={{ textAlign: 'center', fontWeight: r.qtyBySize[sz] ? 600 : 400 }}>{r.qtyBySize[sz] || ''}</td>)}<td style={{ textAlign: 'center', fontWeight: 600 }}>{r.totalQuantity}</td></tr>)}</tbody>
              </table>
            ))}
          </div>
        )}
      </div>

      <ReplenishmentShipModal targets={shipOpen ? [order] : []} onClose={() => setShipOpen(false)} onConfirm={async (ids, tks, exp) => { await p.client.shipOrders(ids, tks, exp, p.scope.signal); p.notify('发货信息已保存'); setTick(v => v + 1); }} />
      <ReplenishmentPrintModal order={printOpen ? order : null} client={p.client} onClose={() => setPrintOpen(false)} onPrinted={async ord => { const r = await p.client.markPrinted(ord.id, p.scope.signal); p.notify(`已标记 ${ord.number} 打印`); setTick(v => v + 1); return r; }} />
      <ReplenishmentLogisticsModal order={logisticsOpen ? order : null} client={p.client} onClose={() => setLogisticsOpen(false)} notify={p.notify} />
      <ReplenishmentTransferModal order={transferOpen ? order : null} onClose={() => setTransferOpen(false)} onGenerate={handleGenTransfer} />
    </section>
  );
}

interface EditorRow { readonly productId: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly fitName: string | null; readonly sizes: readonly { readonly skuId: string; readonly sizeName: string; readonly stock: number | null }[] }

export function ReplenishmentEditor(p: { role: 'ADMIN' | 'WAREHOUSE' | 'SALESPERSON'; defaultHallId: string | null; defaultAuthorName: string; initialPrefill: ReplenishmentOrderDetailDto | null; scope: ReadScope; client: ReplenishmentHttpClient; onWritingChange?: (writing: boolean) => void; back: () => void; onCreated: (order: ReplenishmentOrderDetailDto) => void; notify: (msg: string) => void }) {
  const isSales = p.role === 'SALESPERSON';
  const [stores, setStores] = useState<readonly ReplenishmentStoreOption[]>([]), [hallId, setHallId] = useState(p.initialPrefill?.hallId ?? p.defaultHallId ?? '');
  const [authorName, setAuthorName] = useState(p.initialPrefill?.authorName ?? p.defaultAuthorName), [note, setNote] = useState(p.initialPrefill?.note ?? '');
  const [search, setSearch] = useState(''), [suggestions, setSuggestions] = useState<readonly ReplenishmentProductStockDto[]>([]), [rows, setRows] = useState<EditorRow[]>([]), [qtyBySku, setQtyBySku] = useState<Record<string, number>>({}), [submitting, setSubmitting] = useState(false);
  const timer = useRef<number | undefined>(undefined), submitKey = useRef(`erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

  useEffect(() => { submitKey.current = `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`; }, [hallId, authorName, note, qtyBySku]);
  useEffect(() => { void p.client.listStores(p.scope.signal).then(r => { if (!p.scope.signal.aborted) { setStores(r.stores); if (!hallId && r.stores[0]) setHallId(r.stores[0].hallId); } }, () => {}); }, [p.scope]);
  useEffect(() => {
    if (!p.initialPrefill?.lines.length) return;
    const init: Record<string, number> = {}, baseMap = new Map<string, EditorRow>();
    for (const l of p.initialPrefill.lines) {
      init[l.skuId] = (init[l.skuId] ?? 0) + l.quantity;
      const k = `${l.productId}|${l.colorName}|${l.fitName ?? ''}`;
      if (!baseMap.has(k)) baseMap.set(k, { productId: l.productId, productCode: l.productCode, productName: l.productName, colorName: l.colorName, fitName: l.fitName, sizes: [] });
      const row = baseMap.get(k)!;
      if (!row.sizes.some(s => s.skuId === l.skuId)) baseMap.set(k, { ...row, sizes: [...row.sizes, { skuId: l.skuId, sizeName: l.sizeName, stock: l.sourceStock ?? null }] });
    }
    setQtyBySku(init); setRows([...baseMap.values()]);
    const codes = [...new Set(p.initialPrefill.lines.map(l => l.productCode))];
    void Promise.allSettled(codes.map(c => p.client.searchProductStock(c, p.scope.signal))).then(rs => {
      if (p.scope.signal.aborted) return;
      const merged = new Map(baseMap);
      for (const r of rs) if (r.status === 'fulfilled') for (const pr of r.value.items) if (codes.includes(pr.productCode)) for (const col of pr.colors) {
        const k = `${pr.productId}|${col.colorName}|${col.fitName ?? ''}`, prev = merged.get(k);
        if (!prev) continue;
        const sizes = col.sizes.map(s => ({ skuId: s.skuId, sizeName: s.sizeName, stock: s.stock }));
        for (const ps of prev.sizes) if (!sizes.some(s => s.skuId === ps.skuId)) sizes.push(ps);
        merged.set(k, { ...prev, sizes });
      }
      setRows(cur => cur.map(row => merged.get(`${row.productId}|${row.colorName}|${row.fitName ?? ''}`) ?? row));
    });
  }, [p.initialPrefill]);

  const onSearch = (v: string) => { setSearch(v); window.clearTimeout(timer.current); const q = v.trim(); if (!q) { setSuggestions([]); return; } timer.current = window.setTimeout(() => { void p.client.searchProductStock(q, p.scope.signal).then(r => setSuggestions(r.items), () => {}); }, 180); };
  const addProd = (pr: ReplenishmentProductStockDto) => { setSuggestions([]); setSearch(''); setRows(old => { const next = [...old]; for (const col of pr.colors) if (!next.some(r => r.productId === pr.productId && r.colorName === col.colorName && r.fitName === col.fitName)) next.push({ productId: pr.productId, productCode: pr.productCode, productName: pr.productName, colorName: col.colorName, fitName: col.fitName, sizes: col.sizes.map(s => ({ skuId: s.skuId, sizeName: s.sizeName, stock: s.stock })) }); return next; }); };
  const visibleSkus = new Set(rows.flatMap(r => r.sizes.map(s => s.skuId)));
  const storeName = stores.find(s => s.hallId === hallId)?.hallName ?? '', totalQty = Object.entries(qtyBySku).reduce((a, [id, q]) => a + (visibleSkus.has(id) ? q : 0), 0);
  const submit = async () => {
    const items = Object.entries(qtyBySku).filter(([id, q]) => visibleSkus.has(id) && q > 0).map(([skuId, quantity]) => ({ skuId, quantity }));
    if (!hallId) { p.notify('请选择申请营业厅'); return; }
    if (!items.length && !note.trim()) { p.notify('请至少填写一件补货商品，或在备注栏写明需求'); return; }
    setSubmitting(true); p.onWritingChange?.(true);
    try { const r = await p.client.createOrder({ hallId, authorName, note, clientRequestKey: submitKey.current, items }, p.scope.signal); submitKey.current = `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`; p.notify(`已提交补货单 ${r.order.number}`); p.onWritingChange?.(false); p.onCreated(r.order); }
    catch (e) { p.notify(e instanceof Error ? e.message : '提交补货单失败'); } finally { setSubmitting(false); p.onWritingChange?.(false); }
  };

  return (
    <section className="tc-workbench">
      <div className="tc-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}><button type="button" className="btn" disabled={submitting} onClick={p.back}>← 返回列表</button><h1>新增补货单</h1></div>
        <button type="button" className="btn primary" disabled={submitting} onClick={() => void submit()}>{submitting ? '提交中…' : `提交补货单${storeName ? `（${storeName}）` : ''}`}</button>
      </div>
      <div style={{ background: '#fff', border: '1px solid #e5e6eb', borderRadius: 8, padding: 16, marginBottom: 14, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, fontSize: 13 }}>
        <label><div style={{ color: '#86909c', fontSize: 12, marginBottom: 4 }}>申请营业厅 *</div><select value={hallId} disabled={isSales || submitting} onChange={e => setHallId(e.target.value)} style={{ width: '100%', padding: '6px 8px', border: '1px solid #c9cdd4', borderRadius: 6 }}>{stores.map(s => <option key={s.hallId} value={s.hallId}>{s.hallName}</option>)}</select></label>
        <label><div style={{ color: '#86909c', fontSize: 12, marginBottom: 4 }}>填写人</div><input disabled={submitting} type="text" value={authorName} onChange={e => setAuthorName(e.target.value)} style={{ width: '100%', padding: '6px 8px', border: '1px solid #c9cdd4', borderRadius: 6 }} /></label>
        <label style={{ gridColumn: 'span 2' }}><div style={{ color: '#86909c', fontSize: 12, marginBottom: 4 }}>备注 / 辅料需求（衣架、手提袋、急件等，仅填备注也可提交）</div><input disabled={submitting} type="text" value={note} onChange={e => setNote(e.target.value)} placeholder="如：顺带发 20 个大号手提袋" style={{ width: '100%', padding: '6px 8px', border: '1px solid #c9cdd4', borderRadius: 6 }} /></label>
      </div>
      <div style={{ background: '#fff', border: '1px solid #e5e6eb', borderRadius: 8, padding: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', width: 340, maxWidth: '100%' }}>
            <input type="text" value={search} onChange={e => onSearch(e.target.value)} placeholder="输入货号或品名添加款号（实时查多立方库存）" style={{ width: '100%', padding: '7px 28px 7px 10px', border: '1px solid #c9cdd4', borderRadius: 6, fontFamily: 'monospace', fontSize: 13 }} />
            {search && <button type="button" onClick={() => { setSearch(''); setSuggestions([]); }} style={{ position: 'absolute', right: 8, top: 6, border: 0, background: 'transparent', cursor: 'pointer', color: '#86909c' }}>×</button>}
            {suggestions.length > 0 && <div style={{ position: 'absolute', left: 0, right: 0, top: '100%', marginTop: 4, zIndex: 30, background: '#fff', border: '1px solid #e5e6eb', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', maxHeight: 280, overflowY: 'auto' }}>{suggestions.map(pr => <button key={pr.productId} type="button" onMouseDown={e => { e.preventDefault(); addProd(pr); }} style={{ width: '100%', textAlign: 'left', padding: '8px 12px', border: 0, borderBottom: '1px solid #f2f3f5', background: '#fff', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', fontSize: 12 }}><span><strong style={{ fontFamily: 'monospace' }}>{pr.productCode}</strong> <span style={{ color: '#86909c', marginLeft: 6 }}>{pr.productName}</span></span><span style={{ color: '#86909c' }}>多立方余 {pr.totalStock === null ? '—' : pr.totalStock}</span></button>)}</div>}
          </div>
          <span style={{ fontSize: 13, fontWeight: 600 }}>已填共 {totalQty} 件</span>
        </div>
        {!rows.length ? <div style={{ padding: 28, textAlign: 'center', color: '#86909c', fontSize: 13 }}>在上方输入货号添加款号后，可直接在宽屏矩阵中查看多立方余量并填写补货件数</div> : (
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table" style={{ width: '100%' }}>
              <thead><tr><th style={{ width: 120 }}>款号</th><th>存货名称</th><th style={{ width: 90, textAlign: 'center' }}>颜色</th><th>多立方余量与补货件数</th><th style={{ width: 64, textAlign: 'center' }}>小计</th><th style={{ width: 56, textAlign: 'center' }}>操作</th></tr></thead>
              <tbody>{rows.map((r, ri) => { const rt = r.sizes.reduce((a, s) => a + (qtyBySku[s.skuId] ?? 0), 0), cl = r.fitName && r.fitName !== '均码' && r.fitName !== '标准' ? `${r.colorName}/${r.fitName}` : r.colorName; return <tr key={`${r.productId}-${r.colorName}-${r.fitName ?? ''}`}><td style={{ fontFamily: 'monospace', fontWeight: 600 }}>{r.productCode}</td><td>{r.productName}</td><td style={{ textAlign: 'center' }}>{cl}</td><td><div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{r.sizes.map(sz => { const v = qtyBySku[sz.skuId] ?? 0, over = sz.stock !== null && v > sz.stock; return <div key={sz.skuId} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 52 }}><span style={{ fontSize: 11, fontWeight: 600 }}>{sz.sizeName}</span><span style={{ fontSize: 11, color: sz.stock === 0 ? '#f53f3f' : '#86909c' }}>余{sz.stock === null ? '—' : sz.stock}</span><input disabled={submitting} type="text" inputMode="numeric" value={v || ''} onChange={e => { const raw = e.target.value.trim(); if (raw === '') setQtyBySku(o => ({ ...o, [sz.skuId]: 0 })); else if (/^\d{1,4}$/.test(raw)) setQtyBySku(o => ({ ...o, [sz.skuId]: Number(raw) })); }} style={{ width: 48, textAlign: 'center', padding: '2px 4px', borderRadius: 4, marginTop: 2, border: `1px solid ${over ? '#ff7d00' : '#c9cdd4'}`, background: over ? '#fff7e8' : '#fff' }} /></div>; })}</div></td><td style={{ textAlign: 'center', fontWeight: 600 }}>{rt || ''}</td><td style={{ textAlign: 'center' }}><button disabled={submitting} type="button" onClick={() => { const sids = new Set(r.sizes.map(s => s.skuId)); setQtyBySku(o => { const n = { ...o }; for (const id of sids) delete n[id]; return n; }); setRows(o => o.filter((_, i) => i !== ri)); }} style={{ border: 0, background: 'transparent', color: '#f53f3f', cursor: 'pointer' }}>删行</button></td></tr>; })}</tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
