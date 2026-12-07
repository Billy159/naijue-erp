import { useEffect, useRef, useState } from 'react';
import { Modal } from '@arco-design/web-react';
import type { ReplenishmentConfigDto, ReplenishmentOrderDetailDto, ReplenishmentOrderSummaryDto, ReplenishmentTrackingResultDto } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import type { ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { buildReplenishmentA4PrintHtml, buildReplenishmentMatrixGroups, buildWindowsAutoPrintAgentBat, openReplenishmentPrintWindow } from '../../../replenishment/print-a4.ts';

const inferCarrier = (no: string) => /^SF\d{10,}/.test(no) ? '顺丰速运' : /^(?:ZT|75|78|73|54|37)\d{10,}/.test(no) ? '中通快递' : /^(?:YT|YTO)\d{10,}/.test(no) ? '圆通速递' : /^(?:YD|43|46|31)\d{11,}/.test(no) ? '韵达快递' : /^(?:JD|JDV|JDVA)\d{10,}/.test(no) ? '京东物流' : '快递包裹';

export function ReplenishmentPrintModal(p: { order: ReplenishmentOrderDetailDto | null; client: ReplenishmentHttpClient; onClose: () => void; onPrinted: (order: ReplenishmentOrderDetailDto) => Promise<void> }) {
  const [busy, setBusy] = useState(false), [openedPrint, setOpenedPrint] = useState(false), [err, setErr] = useState('');
  useEffect(() => { setOpenedPrint(false); setErr(''); }, [p.order]);
  if (!p.order) return null;
  const order = p.order, html = buildReplenishmentA4PrintHtml(order);
  const triggerPrint = async () => { setBusy(true); setErr(''); try { await p.client.markPrinted(order.id, undefined, true); const fresh = await p.client.getDetail(order.id); openReplenishmentPrintWindow(fresh.order); setOpenedPrint(true); } catch (e) { setErr(e instanceof Error ? e.message : '补货单已被撤回或无法打印'); } finally { setBusy(false); } };
  const confirmPrinted = async () => { setBusy(true); setErr(''); try { await p.onPrinted(order); p.onClose(); } catch (e) { setErr(e instanceof Error ? e.message : '标记已打印失败'); } finally { setBusy(false); } };
  return (
    <Modal visible title={`打印预览 · ${order.number}（${order.storeName}）`} onCancel={p.onClose} style={{ width: 880, maxWidth: '95vw' }} footer={<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 8 }}><span style={{ fontSize: 12, color: err ? '#f53f3f' : '#86909c' }}>{err || (openedPrint ? '确认已出纸后点「确认已打印」，取消打印请直接关闭（不影响自动队列）' : '')}</span><div style={{ display: 'flex', gap: 8 }}><button type="button" className="btn" onClick={p.onClose}>关闭</button><button type="button" className="btn primary" disabled={busy} onClick={() => void triggerPrint()}>打印</button>{openedPrint && <button type="button" className="btn" disabled={busy} onClick={() => void confirmPrinted()}>{busy ? '标记中…' : '确认已打印'}</button>}</div></div>}>
      <iframe title="补货配货单打印预览" srcDoc={html} style={{ width: '100%', height: '68vh', border: '1px solid #e5e6eb', borderRadius: 6, background: '#fff' }} />
    </Modal>
  );
}

export function ReplenishmentShipModal(p: { targets: readonly ReplenishmentOrderSummaryDto[]; onClose: () => void; onConfirm: (orderIds: readonly string[], trackings: readonly string[], expectedStatus: 'PENDING' | 'COMPLETED') => Promise<void> }) {
  const isEdit = p.targets.length === 1 && p.targets[0]!.status === 'COMPLETED';
  const [tags, setTags] = useState<string[]>(() => (isEdit ? p.targets[0]!.trackings.map(t => t.no) : []));
  const [input, setInput] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (p.targets.length) { setTags(isEdit ? p.targets[0]!.trackings.map(t => t.no) : []); setInput(''); setErr(''); setTimeout(() => ref.current?.focus(), 60); } }, [p.targets, isEdit]);
  if (!p.targets.length) return null;
  const ids = p.targets.map(t => t.id);
  const commit = async (list: readonly string[]) => { setBusy(true); setErr(''); try { await p.onConfirm(ids, list, isEdit ? 'COMPLETED' : 'PENDING'); p.onClose(); } catch (e) { setErr(e instanceof Error ? e.message : '保存发货信息失败'); } finally { setBusy(false); } };
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return; e.preventDefault(); const v = input.trim().toUpperCase();
    if (!v) { if (tags.length && !busy) void commit(tags); return; }
    if (!tags.includes(v)) setTags(prev => [...prev, v]); setInput('');
  };
  const onSave = () => { const v = input.trim().toUpperCase(), list = v && !tags.includes(v) ? [...tags, v] : tags; if (list.length) void commit(list); };
  return (
    <Modal visible title={p.targets.length > 1 ? `批量合箱填单号（共 ${p.targets.length} 单）` : (isEdit ? '修改物流单号' : '填单号完成')} onCancel={p.onClose} style={{ width: 480, maxWidth: '94vw' }} footer={<div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', gap: 8 }}><button type="button" className="btn" disabled={busy} onClick={() => void commit([])}>无单号直接完成</button><div style={{ display: 'flex', gap: 8 }}><button type="button" className="btn" disabled={busy} onClick={p.onClose}>取消</button><button type="button" className="btn primary" disabled={busy || (!tags.length && !input.trim())} onClick={onSave}>{busy ? '保存中…' : '保存并完成'}</button></div></div>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
        {err && <div role="alert" style={{ background: '#ffece8', color: '#cb2634', border: '1px solid #f53f3f', borderRadius: 6, padding: '6px 10px', fontSize: 12 }}>{err}</div>}
        <div style={{ background: '#f7f8fa', border: '1px solid #e5e6eb', borderRadius: 6, padding: '8px 10px', color: '#4e5969', maxHeight: 120, overflowY: 'auto' }}>{p.targets.map(t => <div key={t.id}>{t.number} · {t.storeName}（{t.authorName}）</div>)}</div>
        <div><div style={{ marginBottom: 6, fontWeight: 500 }}>扫入或输入快递单号（回车添加包裹；空框再按回车直接保存）</div><input ref={ref} type="text" value={input} onChange={e => setInput(e.target.value)} onKeyDown={onKey} placeholder="扫面单自动回车生成标签，如 SF1689203847123" style={{ width: '100%', padding: '7px 10px', border: '1px solid #c9cdd4', borderRadius: 6, fontFamily: 'monospace', fontSize: 13 }} /></div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, minHeight: 28 }}>{tags.length === 0 ? <span style={{ color: '#86909c', fontSize: 12 }}>暂未扫入单号</span> : tags.map(no => <span key={no} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: '#e8f3ff', color: '#165dff', padding: '2px 8px', borderRadius: 4, fontSize: 12, fontFamily: 'monospace' }}>{inferCarrier(no)} {no}<button type="button" onClick={() => setTags(prev => prev.filter(x => x !== no))} style={{ border: 0, background: 'transparent', color: '#165dff', cursor: 'pointer', padding: 0, fontWeight: 700 }}>×</button></span>)}</div>
      </div>
    </Modal>
  );
}

export function ReplenishmentLogisticsModal(p: { order: ReplenishmentOrderSummaryDto | null; client: ReplenishmentHttpClient; onClose: () => void; notify: (msg: string) => void }) {
  const [results, setResults] = useState<readonly ReplenishmentTrackingResultDto[]>([]), [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!p.order || !p.order.trackings.length) { setResults([]); return; }
    const ctrl = new AbortController(); setLoading(true);
    void Promise.all(p.order.trackings.map(t => p.client.queryTracking(t.no, ctrl.signal))).then(list => { if (!ctrl.signal.aborted) setResults(list); }).catch(() => {}).finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [p.order, p.client]);
  if (!p.order) return null;
  const copy = (t: string) => { void navigator.clipboard?.writeText(t).catch(() => {}); p.notify(`已复制单号：${t}`); };
  return (
    <Modal visible title={`物流轨迹 · ${p.order.number}`} onCancel={p.onClose} footer={<button type="button" className="btn" onClick={p.onClose}>关闭</button>} style={{ width: 520, maxWidth: '94vw' }}>
      {loading ? <div style={{ padding: 20, textAlign: 'center', color: '#86909c' }}>正在查询物流轨迹…</div> : !results.length ? <div style={{ padding: 16, color: '#86909c' }}>暂无快递单号。</div> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxHeight: '60vh', overflowY: 'auto', fontSize: 13 }}>
          {results.map((r, idx) => (
            <div key={r.trackingNo} style={{ borderTop: idx > 0 ? '1px solid #e5e6eb' : undefined, paddingTop: idx > 0 ? 12 : 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#f7f8fa', border: '1px solid #e5e6eb', borderRadius: 6, padding: '6px 10px', marginBottom: 8 }}>
                <span>{results.length > 1 ? `箱${idx + 1} · ` : ''}<strong>{r.carrier}</strong> <span style={{ fontFamily: 'monospace', marginLeft: 4 }}>{r.trackingNo}</span></span>
                <div style={{ display: 'flex', gap: 10 }}><button type="button" className="link-btn" onClick={() => copy(r.trackingNo)}>复制</button><a href={r.queryUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#165dff' }}>查件页 →</a></div>
              </div>
              {r.tracks.length ? <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingLeft: 4 }}>{r.tracks.map((s, i) => <div key={`${s.time}-${i}`} style={{ display: 'flex', gap: 10, color: i === 0 ? '#1d2129' : '#86909c', fontSize: 12 }}><span style={{ flexShrink: 0 }}>{s.time}</span><span>{s.description}</span></div>)}</div> : <div style={{ color: '#86909c', fontSize: 12 }}>暂未获取到页内轨迹，可点右上角「查件页 →」一键直查。</div>}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

export function ReplenishmentTransferModal(p: { order: ReplenishmentOrderDetailDto | null; onClose: () => void; onGenerate: (lines: readonly { readonly skuId: string; readonly quantity: number }[]) => Promise<void> }) {
  const [qtyMap, setQtyMap] = useState<Record<string, number>>({}), [hiddenRows, setHiddenRows] = useState<Set<string>>(new Set()), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  useEffect(() => { if (!p.order) return; const init: Record<string, number> = {}; for (const l of p.order.lines) init[l.skuId] = (init[l.skuId] ?? 0) + l.quantity; setQtyMap(init); setHiddenRows(new Set()); setErr(''); }, [p.order]);
  if (!p.order) return null;
  const order = p.order, groups = buildReplenishmentMatrixGroups(order.lines), activeLines: { skuId: string; quantity: number }[] = [];
  for (const g of groups) for (const r of g.rows) { const rk = `${g.groupKey}|${r.productId}|${r.colorName}|${r.fitName ?? ''}`; if (hiddenRows.has(rk)) continue; for (const sz of g.sizes) for (const id of (r.skusBySize[sz] ?? [])) if ((qtyMap[id] ?? 0) > 0) activeLines.push({ skuId: id, quantity: qtyMap[id]! }); }
  const totalQty = activeLines.reduce((a, b) => a + b.quantity, 0);
  const run = async () => { if (!activeLines.length) return; setBusy(true); setErr(''); try { await p.onGenerate(activeLines); p.onClose(); } catch (e) { setErr(e instanceof Error ? e.message : '生成调拨单草稿失败'); } finally { setBusy(false); } };
  return (
    <Modal visible title="一键带出调拨单草稿" onCancel={p.onClose} style={{ width: 780, maxWidth: '95vw' }} footer={<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}><span style={{ fontSize: 12, color: '#86909c' }}>当前草稿共 {totalQty} 件</span><div style={{ display: 'flex', gap: 8 }}><button type="button" className="btn" disabled={busy} onClick={p.onClose}>取消</button><button type="button" className="btn primary" disabled={busy || !activeLines.length} onClick={() => void run()}>{busy ? '生成中…' : '生成调拨单草稿'}</button></div></div>}>
      {err && <div role="alert" style={{ background: '#ffece8', color: '#cb2634', border: '1px solid #f53f3f', borderRadius: 6, padding: '6px 10px', fontSize: 12, marginBottom: 10 }}>{err}</div>}
      <div style={{ fontSize: 12, color: '#86909c', marginBottom: 10 }}>调出仓库：<strong style={{ color: '#1d2129' }}>{order.sourceWarehouseName}</strong>　→　调入门店：<strong style={{ color: '#1d2129' }}>{order.storeName}</strong></div>
      <div style={{ maxHeight: '55vh', overflow: 'auto' }}>
        {groups.map(g => {
          const vRows = g.rows.filter(r => !hiddenRows.has(`${g.groupKey}|${r.productId}|${r.colorName}|${r.fitName ?? ''}`));
          if (!vRows.length) return null;
          return (
            <table key={g.groupKey} className="data-table" style={{ width: '100%', marginBottom: 10, fontSize: 12 }}>
              <thead><tr><th>款号 / 存货名称</th><th style={{ width: 76, textAlign: 'center' }}>颜色</th>{g.sizes.map(sz => <th key={sz} style={{ width: 58, textAlign: 'center' }}>{sz}</th>)}<th style={{ width: 54, textAlign: 'center' }}>小计</th><th style={{ width: 54, textAlign: 'center' }}>操作</th></tr></thead>
              <tbody>{vRows.map(r => { const rk = `${g.groupKey}|${r.productId}|${r.colorName}|${r.fitName ?? ''}`, rt = g.sizes.reduce((a, sz) => a + (r.skusBySize[sz] ?? []).reduce((s, id) => s + (qtyMap[id] ?? 0), 0), 0); return <tr key={rk}><td><div style={{ fontFamily: 'monospace', fontWeight: 600 }}>{r.productCode}</div><div style={{ color: '#86909c' }}>{r.productName}</div></td><td style={{ textAlign: 'center' }}>{r.colorLabel}</td>{g.sizes.map(sz => { const ids = r.skusBySize[sz] ?? []; return !ids.length ? <td key={sz} /> : <td key={sz} style={{ textAlign: 'center' }}><div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'center' }}>{ids.map(id => <input key={id} type="number" min={0} value={qtyMap[id] || ''} onChange={e => setQtyMap(o => ({ ...o, [id]: Math.max(0, Math.trunc(Number(e.target.value) || 0)) }))} style={{ width: 44, textAlign: 'center', padding: '2px 4px', border: '1px solid #c9cdd4', borderRadius: 4 }} />)}</div></td>; })}<td style={{ textAlign: 'center', fontWeight: 600 }}>{rt || ''}</td><td style={{ textAlign: 'center' }}><button type="button" onClick={() => setHiddenRows(o => new Set(o).add(rk))} style={{ border: 0, background: 'transparent', color: '#f53f3f', cursor: 'pointer' }}>删行</button></td></tr>; })}</tbody>
            </table>
          );
        })}
      </div>
    </Modal>
  );
}

export function ReplenishmentSettingsModal(p: { visible: boolean; config: ReplenishmentConfigDto | null; onClose: () => void; onSave: (patch: { printWindowStart: string; printWindowEnd: string; bufferMinutes: number; sfSenderPhoneLast4: string }) => Promise<void>; notify: (msg: string) => void }) {
  const [start, setStart] = useState('08:30'), [end, setEnd] = useState('20:30'), [buffer, setBuffer] = useState(10), [sf4, setSf4] = useState('1881'), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  useEffect(() => { if (!p.config) return; setStart(p.config.printWindowStart); setEnd(p.config.printWindowEnd); setBuffer(p.config.bufferMinutes); setSf4(p.config.sfSenderPhoneLast4); setErr(''); }, [p.config, p.visible]);
  if (!p.visible || !p.config) return null;
  const fullUrl = `${window.location.origin}${p.config.publicPath}`;
  const downloadAgent = () => { if (!p.config?.printToken) return; const f = buildWindowsAutoPrintAgentBat(window.location.origin, p.config.printToken, '1106'), u = URL.createObjectURL(new Blob([f.content], { type: 'text/plain;charset=utf-8' })), a = document.createElement('a'); a.href = u; a.download = f.filename; a.click(); setTimeout(() => URL.revokeObjectURL(u), 1000); p.notify('已下载 HP 1106 自动打印守护安装包，在仓库电脑双击即可开机自启'); };
  const save = async () => { setBusy(true); setErr(''); try { await p.onSave({ printWindowStart: start, printWindowEnd: end, bufferMinutes: buffer, sfSenderPhoneLast4: sf4 }); p.onClose(); } catch (e) { setErr(e instanceof Error ? e.message : '保存设置失败'); } finally { setBusy(false); } };
  return (
    <Modal visible title="补货表设置" onCancel={p.onClose} style={{ width: 480, maxWidth: '94vw' }} footer={<><button type="button" className="btn" disabled={busy} onClick={p.onClose}>取消</button><button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? '保存中…' : '保存设置'}</button></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontSize: 13 }}>
        {err && <div role="alert" style={{ background: '#ffece8', color: '#cb2634', border: '1px solid #f53f3f', borderRadius: 6, padding: '6px 10px', fontSize: 12 }}>{err}</div>}
        <div><div style={{ fontWeight: 500, marginBottom: 6 }}>自动打印时间窗（夜间单次日开窗自动出纸）</div><div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><input type="time" value={start} onChange={e => setStart(e.target.value)} style={{ padding: '5px 8px', border: '1px solid #c9cdd4', borderRadius: 6 }} /><span style={{ color: '#86909c' }}>至</span><input type="time" value={end} onChange={e => setEnd(e.target.value)} style={{ padding: '5px 8px', border: '1px solid #c9cdd4', borderRadius: 6 }} /></div></div>
        <div><div style={{ fontWeight: 500, marginBottom: 6 }}>提交后静默缓冲时间（缓冲期内营业员可撤回）</div><select value={buffer} onChange={e => setBuffer(Number(e.target.value))} style={{ width: '100%', padding: '6px 8px', border: '1px solid #c9cdd4', borderRadius: 6 }}><option value={10}>10 分钟（默认）</option><option value={5}>5 分钟</option><option value={2}>2 分钟</option><option value={0}>不缓冲，立即打印</option></select></div>
        <div><div style={{ fontWeight: 500, marginBottom: 6 }}>仓库寄件手机号后 4 位（顺丰查轨迹自动附带）</div><input type="text" maxLength={4} value={sf4} onChange={e => setSf4(e.target.value)} style={{ width: '100%', padding: '6px 8px', border: '1px solid #c9cdd4', borderRadius: 6, fontFamily: 'monospace' }} /></div>
        <div style={{ borderTop: '1px solid #e5e6eb', paddingTop: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}><div><div style={{ fontWeight: 500 }}>微信免登录填报链接</div><div style={{ fontSize: 12, color: '#86909c', marginTop: 2 }}>全公司共用，发到门店群点开即填</div></div><button type="button" className="btn" onClick={() => { void navigator.clipboard?.writeText(fullUrl).catch(() => {}); p.notify('已复制微信免登录填报链接'); }}>复制链接</button></div>
        <div style={{ borderTop: '1px solid #e5e6eb', paddingTop: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}><div><div style={{ fontWeight: 500 }}>HP 1106 自动打印守护（Windows）</div><div style={{ fontSize: 12, color: '#86909c', marginTop: 2 }}>仓库电脑双击安装，自动出纸并监测缺纸</div></div><button type="button" className="btn" onClick={downloadAgent}>下载安装包</button></div>
      </div>
    </Modal>
  );
}
