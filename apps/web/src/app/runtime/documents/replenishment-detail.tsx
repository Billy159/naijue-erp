import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import type { ReplenishmentOrderDetailDto, ReplenishmentProductStockColorDto, ReplenishmentProductStockDto, ReplenishmentStoreOption } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { ReplenishmentHttpError, type ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { buildReplenishmentMatrixGroups, formatBeijingTime } from '../../../replenishment/print-a4.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import { ProductCandidatePreview } from '../products/preview.tsx';
import { DocumentDetailBack } from './document-detail-back.tsx';
import { PageLoadingSkeleton } from '../common/loading-states.tsx';
import { DocumentDetailFooter, DocumentDetailSummary } from './document-detail-footer.tsx';
import { FinderMatch } from './product-finder-presentation.tsx';
import { ProposalTrigger } from './proposal-picker.tsx';
import { ReplenishmentLogisticsModal, ReplenishmentPrintModal, ReplenishmentShipModal, ReplenishmentTransferModal } from './replenishment-modals.tsx';
import { SourceSingle } from './source-controls.tsx';
import type { DispatchReplenishmentHintDto } from '../../../../../../packages/application/src/dispatch-reference-contracts.ts';
import { createDispatchReferenceHttpClient } from '../dispatch/api.ts';

interface PendingTransferDraftReq { ownerAccountId: string; sig: string; key: string; lines: readonly { readonly skuId: string; readonly quantity: number }[] }
const transferReqStorageKey = (accountId: string, orderId: string) => `naijue.replenish.transfer.req.${accountId}.${orderId}`;
const canonicalLineSig = (lines: readonly { readonly skuId: string; readonly quantity: number | string }[]) => [...lines].map(l => `${l.skuId.trim().toLowerCase()}:${Number(l.quantity)}`).sort().join(',');
function loadTransferReqKey(accountId: string, orderId: string): PendingTransferDraftReq | null {
  try {
    const raw = window.localStorage.getItem(transferReqStorageKey(accountId, orderId)); if (!raw) return null;
    const p = JSON.parse(raw) as Partial<PendingTransferDraftReq>;
    const validLines = Array.isArray(p.lines) && p.lines.every(l => l && typeof l.skuId === 'string' && typeof l.quantity === 'number' && l.quantity > 0);
    return typeof p.ownerAccountId === 'string' && p.ownerAccountId === accountId && typeof p.sig === 'string' && typeof p.key === 'string' && p.key && validLines ? { ownerAccountId: p.ownerAccountId, sig: p.sig, key: p.key, lines: p.lines as { skuId: string; quantity: number }[] } : null;
  } catch { return null; }
}
function saveTransferReqKey(accountId: string, orderId: string, val: PendingTransferDraftReq | null) {
  try { const k = transferReqStorageKey(accountId, orderId); if (val) window.localStorage.setItem(k, JSON.stringify(val)); else window.localStorage.removeItem(k); } catch {}
}

export function ReplenishmentDetail(p: { id: string; accountId: string; role: 'ADMIN' | 'WAREHOUSE' | 'SALESPERSON'; scope: ReadScope; httpOptions: HttpQueryOptions; client: ReplenishmentHttpClient; viewProduct?: (product: { id: string; label: string }) => void; newRequestKey: () => string; onWritingChange?: (writing: boolean) => void; onWithdrawFailed?: (item: { id: string; number: string }) => void; onWithdrawSucceeded?: (id: string) => void; back: () => void; openTransferEdit: (transferId: string) => void; onWithdrawnToEdit: (order: ReplenishmentOrderDetailDto) => void; notify: (msg: string) => void; denied: (error: HttpQueryError) => void }) {
  const isSales = p.role === 'SALESPERSON';
  const [order, setOrder] = useState<ReplenishmentOrderDetailDto | null>(null), [error, setError] = useState(''), [tick, setTick] = useState(0);
  const [hintsByProduct, setHintsByProduct] = useState<Readonly<Record<string, DispatchReplenishmentHintDto>>>({});
  const [shipOpen, setShipOpen] = useState(false), [printOpen, setPrintOpen] = useState(false), [logisticsOpen, setLogisticsOpen] = useState(false), [transferOpen, setTransferOpen] = useState(false);
  const [pendingTransfer, setPendingTransfer] = useState<PendingTransferDraftReq | null>(() => loadTransferReqKey(p.accountId, p.id));
  const transferKeyRef = useRef<PendingTransferDraftReq | null>(pendingTransfer);
  useEffect(() => {
    const sync = () => { const loaded = loadTransferReqKey(p.accountId, p.id); transferKeyRef.current = loaded; setPendingTransfer(loaded); }; sync();
    const k = transferReqStorageKey(p.accountId, p.id), onStorage = (ev: StorageEvent) => { if (!ev.key || ev.key === k) sync(); };
    window.addEventListener('storage', onStorage); return () => window.removeEventListener('storage', onStorage);
  }, [p.accountId, p.id]);
  useEffect(() => {
    setError(''); const signal = p.scope.signal;
    void p.client.getDetail(p.id, signal).then(r => { if (!signal.aborted) setOrder(r.order); }, err => { if (signal.aborted) return; if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err); else setError(err instanceof Error ? err.message : '补货单详情读取失败'); });
  }, [p.id, p.scope, tick]);
  useEffect(() => {
    if (!order || order.printStatus !== 'PENDING') return;
    const waitMs = new Date(order.printReadyAt).getTime() - Date.now() + 800; if (waitMs <= 0) return;
    const t = window.setTimeout(() => setTick(v => v + 1), Math.min(waitMs, 3_600_000)); return () => window.clearTimeout(t);
  }, [order?.id, order?.printStatus, order?.printReadyAt, tick]);
  useEffect(() => {
    if (isSales || !order || !order.lines.length) { setHintsByProduct({}); return; }
    const pids = [...new Set(order.lines.map(l => l.productId))];
    const ac = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ac.signal]);
    setHintsByProduct({});
    const dispatchClient = createDispatchReferenceHttpClient(p.httpOptions);
    void (async () => {
      try {
        const map: Record<string, DispatchReplenishmentHintDto> = {};
        for (let i = 0; i < pids.length; i += 200) {
          const chunk = pids.slice(i, i + 200);
          const r = await dispatchClient.getReplenishmentHints(order.hallId, chunk, 90, signal);
          if (signal.aborted) return;
          for (const h of r.hints) map[h.productId] = h;
        }
        if (!signal.aborted) setHintsByProduct(map);
      } catch {
        /* 审单提醒降级静默失败，清空旧提醒避免展示过期库存 */
        if (!signal.aborted) setHintsByProduct({});
      }
    })();
    return () => ac.abort();
  }, [isSales, order?.id, order?.hallId, order?.updatedAt, tick, p.httpOptions, p.scope]);

  if (error) return <div className="iw-state" role="alert">{error} <button type="button" className="btn" onClick={() => setTick(v => v + 1)}>重试</button></div>;
  if (!order) return <PageLoadingSkeleton variant="form" title="查看补货单" label="正在读取补货单…" backAction={<DocumentDetailBack onBack={p.back} />} />;
  const isDone = order.status === 'COMPLETED', groups = buildReplenishmentMatrixGroups(order.lines), styleCount = new Set(order.lines.map(l => l.productId)).size;
  const handleRevert = async () => { try { await p.client.revertOrder(order.id, p.scope.signal, order.trackings.map(t => t.no), order.updatedAt); p.notify(`${order.number} 已退回待处理`); setTick(v => v + 1); } catch (e) { p.notify(e instanceof Error ? e.message : '退回失败'); } };
  const handleWithdraw = async () => { p.onWritingChange?.(true); p.onWithdrawFailed?.({ id: order.id, number: order.number }); try { const r = await p.client.withdrawOrder(order.id); p.onWithdrawSucceeded?.(order.id); p.notify(`已撤回 ${r.order.number}，原内容已带回表单`); p.onWritingChange?.(false); p.onWithdrawnToEdit(r.order); } catch (e) { if (e instanceof HttpQueryError && e.kind === 'unauthenticated') { p.denied(e); return; } if ((e instanceof ReplenishmentHttpError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429) || (e instanceof HttpQueryError && e.kind === 'forbidden')) { p.onWithdrawSucceeded?.(order.id); setTick(v => v + 1); } p.notify(e instanceof Error ? e.message : '撤回失败，可重试或返回列表点击重试恢复'); } finally { p.onWritingChange?.(false); } };
  const handleGenTransfer = async (lines: readonly { readonly skuId: string; readonly quantity: number }[]) => {
    p.onWritingChange?.(true);
    try {
      const sig = canonicalLineSig(lines), existing = transferKeyRef.current ?? loadTransferReqKey(p.accountId, order.id);
      let entry: PendingTransferDraftReq;
      if (existing) {
        if (existing.sig !== sig) { transferKeyRef.current = existing; setPendingTransfer(existing); throw new Error('检测到存在未收到回执的调拨草稿请求，已为您同步并锁定原提交数量，请核对后点击「重试原草稿请求」'); }
        entry = existing;
      } else entry = { ownerAccountId: p.accountId, sig, key: p.newRequestKey(), lines: lines.map(l => ({ skuId: l.skuId, quantity: l.quantity })) };
      transferKeyRef.current = entry; setPendingTransfer(entry); saveTransferReqKey(p.accountId, order.id, entry);
      try {
        const res = await p.client.createTransfer(order.id, { requestKey: entry.key, lines: entry.lines });
        transferKeyRef.current = null; setPendingTransfer(null); saveTransferReqKey(p.accountId, order.id, null);
        p.notify(res.reused ? '已打开已生成的调拨单草稿' : '已生成调拨单草稿'); p.onWritingChange?.(false); p.openTransferEdit(res.transferId);
      } catch (err) {
        if (err instanceof HttpQueryError && err.kind === 'unauthenticated') { p.denied(err); return; }
        if ((err instanceof ReplenishmentHttpError && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 408 && err.status !== 429) || (err instanceof HttpQueryError && err.kind === 'forbidden')) { transferKeyRef.current = null; setPendingTransfer(null); saveTransferReqKey(p.accountId, order.id, null); }
        throw err;
      }
    } finally { p.onWritingChange?.(false); }
  };

  return (
    <section className="tc-workbench tc-editor transfer-editor">
      <div className="tc-head">
        <DocumentDetailBack onBack={p.back} />
        <h1>补货单详情</h1>
        <span className="tc-status" data-document-status={isDone ? 'effective' : 'pending'}>{isDone ? '已完成' : '待处理'}</span>
        <span id="tc-save-state">· {order.number}</span>
        <div className="actions">
          {isSales ? (order.canWithdraw && <button type="button" className="btn tc-delete-action" onClick={() => void handleWithdraw()}>撤回</button>) : (<>
            {!isDone ? <button type="button" className="btn primary" onClick={() => setShipOpen(true)}>填单号完成</button> : (<><button type="button" className="btn" onClick={() => setShipOpen(true)}>修改单号</button><button type="button" className="btn tc-delete-action" onClick={() => void handleRevert()}>退回待处理</button></>)}
            {order.lines.length > 0 && <button type="button" className="btn" disabled={order.canWithdraw || (order.printStatus === 'PENDING' && new Date(order.printReadyAt).getTime() > Date.now())} title={order.canWithdraw || (order.printStatus === 'PENDING' && new Date(order.printReadyAt).getTime() > Date.now()) ? '缓冲期内不可转调拨单，避免门店撤回冲突' : undefined} onClick={() => setTransferOpen(true)}>一键转调拨单</button>}
            <button type="button" className="btn" onClick={() => setPrintOpen(true)}>打印</button>
          </>)}
        </div>
      </div>
      <div className="tc-doc-header">
        <div className="tc-gold-doc-fields" style={{ gridTemplateColumns: isSales ? 'repeat(4, minmax(140px, 1fr))' : 'minmax(150px, 1.1fr) minmax(96px, .7fr) minmax(150px, 1fr) minmax(155px, 1fr) minmax(150px, 1fr) minmax(170px, 1.2fr)' }}>
          <label className="tc-gold-field tc-gold-meta"><span>申请营业厅</span><span className="sale-read-value">{order.storeName}</span></label>
          <label className="tc-gold-field tc-gold-meta"><span>填写人</span><span className="sale-read-value">{order.authorName}</span></label>
          <label className="tc-gold-field tc-gold-meta"><span>提交时间</span><span className="sale-read-value">{formatBeijingTime(order.createdAt)}</span></label>
          <label className="tc-gold-field tc-gold-meta"><span>单号</span><span className="sale-read-value" style={{ fontWeight: 600, fontFamily: 'monospace' }}>{order.number}</span></label>
          {!isSales && <label className="tc-gold-field tc-gold-meta"><span>自动打印</span><span className="sale-read-value">{order.printStatus === 'PRINTED' ? `已打印（${formatBeijingTime(order.printedAt).slice(11)}，第 ${order.printCount} 次）` : order.canWithdraw ? '缓冲中' : '待自动打印'}</span></label>}
          <div className="tc-gold-field tc-gold-meta"><span>发货与物流</span><span className="sale-read-value">{!isDone ? '待发货' : !order.trackings.length ? '无单号完成' : (<><span>{order.trackings[0]!.carrier} {order.trackings[0]!.no}</span>{order.trackings.length > 1 && <span className="tc-product-tag" style={{ marginLeft: 4 }}>共{order.trackings.length}箱</span>}{' '}<button type="button" className="tc-link" onClick={() => setLogisticsOpen(true)}>查看物流</button></>)}</span></div>
        </div>
      </div>
      <div className="tc-note-row"><span>备注</span><span className="sale-read-value" style={{ display: 'flex', alignItems: 'center', minHeight: 32, padding: '4px 10px', background: 'var(--ca-surface-muted)', borderRadius: 4, fontSize: 13, color: 'var(--ca-ink)' }}>{order.note || '—'}</span></div>
      <div className="tc-layout mx-transfer-layout"><div className="tc-main">
        <div className="tc-section-head"><strong>补货明细</strong><span id="tc-lines-hint">{groups.length ? `${styleCount}款 ${order.totalQuantity}件` : '仅备注'}</span></div>
        <div id="tc-lines" className="mx-results" tabIndex={0} aria-label="补货数量矩阵，可横向与纵向滚动">
          {!groups.length ? <div style={{ padding: 28, textAlign: 'center', color: '#86909c', fontSize: 13 }}>本单无具体款号明细，请查看上方备注需求</div> : groups.map(g => (
            <section key={g.groupKey} className="mx-section" style={{ '--mx-table-width': `${(p.viewProduct ? 564 : 496) + g.sizes.length * 56}px` } as CSSProperties}>
              <table className="mx-table">
                <colgroup><col style={{ width: 280 }} /><col style={{ width: 76 }} /><col style={{ width: 88 }} />{g.sizes.map(sz => <col key={sz} style={{ width: 56 }} />)}<col style={{ width: 52 }} />{p.viewProduct && <col style={{ width: 68 }} />}</colgroup>
                <thead><tr><th className="mx-product">款号／商品名称</th><th className="tc-color mx-color">颜色</th><th className="mx-fit-col">版型</th>{g.sizes.map(sz => <th key={sz} data-size-id={sz} style={{ textAlign: 'center' }}>{sz}</th>)}<th className="tc-subtotal">小计</th>{p.viewProduct && <th className="ui-action-cell">操作</th>}</tr></thead>
                <tbody>{g.rows.map(r => (
                  <tr key={`${r.productId}-${r.colorName}-${r.fitName ?? ''}`}>
                    <td className="mx-product">
                      <span className="mx-product-line"><strong>{r.productCode}</strong><span>{r.productName}</span></span>
                      {!isSales && hintsByProduct[r.productId] && (() => {
                        const h = hintsByProduct[r.productId]!;
                        const isPress = h.storeStock !== null && h.storeStock >= 10 && h.storeSold === 0 && (h.daysSinceShip === null || h.daysSinceShip >= 30);
                        const isOut = h.storeStock === 0 && !h.storeHasPosSku && h.storeSold > 0;
                        const priceText = h.storeAvgPrice !== null ? ` · 均价 ¥${h.storeAvgPriceText ?? (Number.isInteger(h.storeAvgPrice) ? h.storeAvgPrice : h.storeAvgPrice.toFixed(1))}` : '';
                        const stockText = h.storeStock === null ? '现存未知' : `现存 ${h.storeStockText ?? h.storeStock} 件${isOut ? '（断货）' : ''}`;
                        const text = isPress
                          ? `提醒：本店现压 ${h.storeStockText ?? h.storeStock} 件${h.daysSinceShip !== null ? `（${h.daysSinceShip}天前铺货）` : ''}，近90天卖 0 件`
                          : `近90天本店卖 ${h.storeSoldText ?? h.storeSold} 件${priceText} · ${stockText}`;
                        return <div style={{ fontSize: 11, marginTop: 2, color: isPress ? 'var(--ca-critical)' : isOut ? 'var(--ca-success)' : 'var(--ca-ink-3)' }}>{text}</div>;
                      })()}
                    </td>
                    <td className="tc-color mx-color">{r.colorName}</td><td className="mx-fit-col">{r.fitName || '—'}</td>
                    {g.sizes.map(sz => <td key={sz} style={{ textAlign: 'center', fontWeight: r.qtyBySize[sz] ? 600 : 400 }}>{r.qtyDisplayBySize[sz] || ''}</td>)}
                    <td className="tc-subtotal" style={{ fontWeight: 600 }}>{r.totalQuantity}</td>
                    {p.viewProduct && <td className="ui-action-cell"><div className="mx-actions"><button type="button" className="btn" data-t="detail" data-document-product onClick={() => p.viewProduct?.({ id: r.productId, label: `${r.productCode} ${r.productName}` })}>查看</button></div></td>}
                  </tr>
                ))}</tbody>
              </table>
            </section>
          ))}
        </div>
        <div style={{ marginTop: 12 }}><DocumentDetailFooter id="tc-totals" className="tc-gold-footer"><DocumentDetailSummary styles={styleCount} quantity={order.totalQuantity} /></DocumentDetailFooter></div>
      </div></div>
      <ReplenishmentShipModal targets={shipOpen ? [order] : []} onClose={() => setShipOpen(false)} onConfirm={async (ids, tks, exp, expNos, expUpd) => { await p.client.shipOrders(ids, tks, exp, p.scope.signal, expNos, expUpd); p.notify('发货信息已保存'); setTick(v => v + 1); }} />
      <ReplenishmentPrintModal order={printOpen ? order : null} client={p.client} onClose={() => setPrintOpen(false)} onPrinted={async (ord, claimedAt) => { const r = await p.client.markPrinted(ord.id, undefined, 'confirm', claimedAt); p.notify(`已标记 ${ord.number} 打印`); setTick(v => v + 1); return r; }} />
      <ReplenishmentLogisticsModal order={logisticsOpen ? order : null} client={p.client} onClose={() => setLogisticsOpen(false)} notify={p.notify} />
      <ReplenishmentTransferModal order={transferOpen ? order : null} pendingLines={transferOpen ? (pendingTransfer?.lines ?? null) : null} onClose={() => setTransferOpen(false)} onGenerate={handleGenTransfer} />
    </section>
  );
}

interface EditorRow { readonly productId: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly fitName: string | null; readonly sizes: readonly { readonly skuId: string; readonly sizeName: string; readonly stock: string | null }[] }
const DEFAULT_EMPTY_SIZES = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL'];
const TOP_ORDER = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', 'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL', '6XL', '无尺码'];
const sizeRank = (name: string): number => { const idx = TOP_ORDER.indexOf(name); if (idx >= 0) return idx; const num = Number(name); return Number.isFinite(num) ? 100 + num : 1000; };
const sizeBucketKey = (sizes: readonly { readonly sizeName: string }[]): 'tops' | 'numeric' | 'other' => sizes.length > 0 && sizes.every(s => /^\d{2}$/.test(s.sizeName)) ? 'numeric' : sizes.some(s => TOP_ORDER.includes(s.sizeName)) ? 'tops' : 'other';
function groupEditorRows(rows: readonly EditorRow[]): readonly { readonly key: 'tops' | 'numeric' | 'other'; readonly sizeNames: readonly string[]; readonly items: readonly { readonly row: EditorRow; readonly index: number }[] }[] {
  const buckets = new Map<'tops' | 'numeric' | 'other', { sizes: Set<string>; items: { row: EditorRow; index: number }[] }>();
  rows.forEach((row, index) => { const key = sizeBucketKey(row.sizes); if (!buckets.has(key)) buckets.set(key, { sizes: new Set(), items: [] }); const b = buckets.get(key)!; for (const s of row.sizes) b.sizes.add(s.sizeName); b.items.push({ row, index }); });
  return (['tops', 'numeric', 'other'] as const).filter(k => buckets.has(k)).map(k => { const b = buckets.get(k)!; return { key: k, sizeNames: [...b.sizes].sort((a, z) => sizeRank(a) - sizeRank(z) || a.localeCompare(z)), items: b.items }; });
}
interface PendingErpCreate { key: string; hallId: string; authorName: string; note: string; rows: EditorRow[]; qtyBySku: Record<string, number> }
const erpPendingCreatePrefix = (accountId: string) => `naijue.replenish.erp.pendingCreate.${accountId}.`;
function loadErpPendingCreate(accountId: string): PendingErpCreate | null {
  try {
    const prefix = erpPendingCreatePrefix(accountId);
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i); if (!k || !k.startsWith(prefix)) continue;
      const raw = window.localStorage.getItem(k); if (!raw) continue;
      const p = JSON.parse(raw) as Partial<PendingErpCreate>;
      if (typeof p.key === 'string' && p.key && typeof p.hallId === 'string' && typeof p.authorName === 'string' && typeof p.note === 'string' && Array.isArray(p.rows) && p.qtyBySku && typeof p.qtyBySku === 'object') return { key: p.key, hallId: p.hallId, authorName: p.authorName, note: p.note, rows: p.rows as EditorRow[], qtyBySku: p.qtyBySku as Record<string, number> };
    }
  } catch {}
  return null;
}
const saveErpPendingCreate = (accountId: string, val: PendingErpCreate) => { try { window.localStorage.setItem(`${erpPendingCreatePrefix(accountId)}${val.key}`, JSON.stringify(val)); } catch {} };
const removeErpPendingCreate = (accountId: string, key: string) => { try { window.localStorage.removeItem(`${erpPendingCreatePrefix(accountId)}${key}`); } catch {} };

function mergeColorRow(baseRows: readonly EditorRow[], baseQty: Readonly<Record<string, number>>, pr: ReplenishmentProductStockDto, col: ReplenishmentProductStockColorDto, addQty: Readonly<Record<string, number>>): { rows: EditorRow[]; qtyBySku: Record<string, number>; overflow: boolean; staleSpec: boolean } {
  const nextRows = [...baseRows], nextQty: Record<string, number> = { ...baseQty };
  for (const [skuId, q] of Object.entries(addQty)) if (q > 0 && (nextQty[skuId] ?? 0) + q > 9999) return { rows: nextRows, qtyBySku: nextQty, overflow: true, staleSpec: false };
  const idx = nextRows.findIndex(r => r.productId === pr.productId && r.colorName === col.colorName && r.fitName === col.fitName);
  const fresh = col.sizes.map(s => ({ skuId: s.skuId, sizeName: s.sizeName, stock: s.stock })), freshBySku = new Map(fresh.map(s => [s.skuId, s.sizeName]));
  for (const r of baseRows) for (const s of r.sizes) { const nextSz = freshBySku.get(s.skuId); if (nextSz !== undefined && (baseQty[s.skuId] ?? 0) > 0 && (r.productId !== pr.productId || r.colorName !== col.colorName || r.fitName !== col.fitName || s.sizeName !== nextSz)) return { rows: nextRows, qtyBySku: nextQty, overflow: false, staleSpec: true }; }
  let targetIdx = idx;
  if (idx >= 0) {
    const prev = nextRows[idx]!, merged = [...fresh];
    for (const ps of prev.sizes) if (!merged.some(s => s.skuId === ps.skuId)) merged.push(ps);
    nextRows[idx] = { productId: pr.productId, productCode: pr.productCode, productName: pr.productName, colorName: col.colorName, fitName: col.fitName, sizes: merged };
  } else { targetIdx = nextRows.length; nextRows.push({ productId: pr.productId, productCode: pr.productCode, productName: pr.productName, colorName: col.colorName, fitName: col.fitName, sizes: fresh }); }
  const ownedSkus = new Set(nextRows[targetIdx]!.sizes.map(s => s.skuId));
  const dedupedRows = nextRows.map((r, i) => (i === targetIdx ? r : { ...r, sizes: r.sizes.filter(s => !ownedSkus.has(s.skuId)) })).filter(r => r.sizes.length > 0);
  for (const [skuId, q] of Object.entries(addQty)) if (q > 0) nextQty[skuId] = (nextQty[skuId] ?? 0) + q;
  return { rows: dedupedRows, qtyBySku: nextQty, overflow: false, staleSpec: false };
}

export function ReplenishmentEditor(p: { accountId: string; role: 'ADMIN' | 'WAREHOUSE' | 'SALESPERSON'; defaultHallId: string | null; defaultAuthorName: string; initialPrefill: ReplenishmentOrderDetailDto | null; scope: ReadScope; client: ReplenishmentHttpClient; productReader: ProductReadOnlyReader; viewProduct?: (product: { id: string; label: string }) => void; onWritingChange?: (writing: boolean) => void; back: () => void; onCreated: (order: ReplenishmentOrderDetailDto) => void; notify: (msg: string) => void; denied: (error: HttpQueryError) => void }) {
  const isSales = p.role === 'SALESPERSON', savedPending = useRef(p.initialPrefill ? null : loadErpPendingCreate(p.accountId)).current;
  const [stores, setStores] = useState<readonly ReplenishmentStoreOption[]>([]), [hallId, setHallId] = useState(savedPending?.hallId ?? p.initialPrefill?.hallId ?? p.defaultHallId ?? '');
  const [authorName, setAuthorName] = useState(savedPending?.authorName ?? p.initialPrefill?.authorName ?? p.defaultAuthorName), [note, setNote] = useState(savedPending?.note ?? p.initialPrefill?.note ?? '');
  const [search, setSearch] = useState(''), [loadedQuery, setLoadedQuery] = useState(''), [suggestions, setSuggestions] = useState<readonly ReplenishmentProductStockDto[]>([]), [searchLoading, setSearchLoading] = useState(false), [previewId, setPreviewId] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<'PRODUCT' | 'color' | 'fit' | null>(null);
  const [pendingProd, setPendingProd] = useState<ReplenishmentProductStockDto | null>(null), [pendingColor, setPendingColor] = useState(''), [pendingFit, setPendingFit] = useState<string | null | undefined>(undefined), [pendingQty, setPendingQty] = useState<Record<string, number>>({});
  const [editSpec, setEditSpec] = useState<{ rowKey: string; kind: 'color' | 'fit' } | null>(null), [prefillLoading, setPrefillLoading] = useState(() => Boolean(p.initialPrefill?.lines.length)), [specSwitching, setSpecSwitching] = useState(false), [cacheTick, setCacheTick] = useState(0);
  const [rows, setRows] = useState<EditorRow[]>(() => savedPending?.rows ?? []), [qtyBySku, setQtyBySku] = useState<Record<string, number>>(() => savedPending?.qtyBySku ?? {}), [submitting, setSubmitting] = useState(false), [pendingSubmit, setPendingSubmit] = useState(() => Boolean(savedPending));
  const timer = useRef<number | undefined>(undefined), searchSeq = useRef(0), submitKey = useRef(savedPending?.key ?? `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
  const rootRef = useRef<HTMLElement>(null), productInputRef = useRef<HTMLInputElement>(null), productCacheRef = useRef<Map<string, ReplenishmentProductStockDto>>(new Map());
  const rowsRef = useRef(rows), qtyBySkuRef = useRef(qtyBySku), submitLockedRef = useRef(false), specSwitchingRef = useRef(false);
  rowsRef.current = rows; qtyBySkuRef.current = qtyBySku; submitLockedRef.current = submitting || pendingSubmit;

  useEffect(() => { p.onWritingChange?.(submitting || pendingSubmit); }, [submitting, pendingSubmit]);
  useEffect(() => { if (!pendingSubmit) submitKey.current = `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`; }, [hallId, authorName, note, qtyBySku, pendingQty, pendingSubmit]);
  useEffect(() => { void p.client.listStores(p.scope.signal).then(r => { if (!p.scope.signal.aborted) { setStores(r.stores); if (!hallId && r.stores[0]) setHallId(r.stores[0].hallId); } }, () => {}); }, [p.scope]);
  useEffect(() => {
    if (!p.initialPrefill?.lines.length) { setPrefillLoading(false); return; }
    setPrefillLoading(true);
    const init: Record<string, number> = {}, baseMap = new Map<string, EditorRow>();
    for (const l of p.initialPrefill.lines) {
      init[l.skuId] = (init[l.skuId] ?? 0) + l.quantity;
      const k = `${l.productId}|${l.colorName}|${l.fitName ?? ''}`;
      if (!baseMap.has(k)) baseMap.set(k, { productId: l.productId, productCode: l.productCode, productName: l.productName, colorName: l.colorName, fitName: l.fitName, sizes: [] });
      const row = baseMap.get(k)!;
      if (!row.sizes.some(s => s.skuId === l.skuId)) baseMap.set(k, { ...row, sizes: [...row.sizes, { skuId: l.skuId, sizeName: l.sizeName, stock: l.sourceStock ?? null }] });
    }
    setQtyBySku(init); setRows([...baseMap.values()]);
    const codes = [...new Set(p.initialPrefill.lines.map(l => l.productCode))]; let cancelled = false;
    void Promise.allSettled(codes.map(c => p.client.searchProductStock(c, p.scope.signal))).then(rs => {
      if (p.scope.signal.aborted || cancelled) return;
      const skuCatalog = new Map<string, { pr: ReplenishmentProductStockDto; col: ReplenishmentProductStockColorDto }>();
      for (const r of rs) if (r.status === 'fulfilled') for (const pr of r.value.items) { productCacheRef.current.set(pr.productId, pr); for (const col of pr.colors) for (const s of col.sizes) skuCatalog.set(s.skuId, { pr, col }); }
      if (!skuCatalog.size) { setPrefillLoading(false); return; }
      const initialLineBySku = new Map(p.initialPrefill!.lines.map(l => [l.skuId, l]));
      setRows(cur => {
        const curSkus = new Set(cur.flatMap(row => row.sizes.map(s => s.skuId))), rebuilt = new Map<string, EditorRow>();
        for (const l of p.initialPrefill!.lines) {
          if (!curSkus.has(l.skuId)) continue;
          const hit = skuCatalog.get(l.skuId), sameSpec = hit && hit.pr.productId === l.productId && hit.col.colorName === l.colorName && hit.col.fitName === l.fitName && hit.col.sizes.some(s => s.skuId === l.skuId && s.sizeName === l.sizeName);
          if (sameSpec) {
            const k = `${hit.pr.productId}|${hit.col.colorName}|${hit.col.fitName ?? ''}`, prev = rebuilt.get(k), nextSizes = prev ? [...prev.sizes] : [];
            for (const s of hit.col.sizes) { const il = initialLineBySku.get(s.skuId); if ((!il || (curSkus.has(s.skuId) && il.productId === hit.pr.productId && il.colorName === hit.col.colorName && il.fitName === hit.col.fitName && il.sizeName === s.sizeName)) && !nextSizes.some(x => x.skuId === s.skuId)) nextSizes.push({ skuId: s.skuId, sizeName: s.sizeName, stock: s.stock }); }
            rebuilt.set(k, { productId: hit.pr.productId, productCode: hit.pr.productCode, productName: hit.pr.productName, colorName: hit.col.colorName, fitName: hit.col.fitName, sizes: nextSizes });
          } else {
            const k = `${l.productId}|${l.colorName}|${l.fitName ?? ''}`;
            if (!rebuilt.has(k)) rebuilt.set(k, { productId: l.productId, productCode: l.productCode, productName: l.productName, colorName: l.colorName, fitName: l.fitName, sizes: [] });
            const row = rebuilt.get(k)!;
            if (!row.sizes.some(s => s.skuId === l.skuId)) rebuilt.set(k, { ...row, sizes: [...row.sizes, { skuId: l.skuId, sizeName: l.sizeName, stock: l.sourceStock ?? null }] });
          }
        }
        const activeRebuiltSkus = new Set([...rebuilt.values()].flatMap(row => row.sizes.map(s => s.skuId)));
        for (const row of cur) {
          const leftover = row.sizes.filter(s => !activeRebuiltSkus.has(s.skuId) && !initialLineBySku.has(s.skuId)); if (!leftover.length) continue;
          const k = `${row.productId}|${row.colorName}|${row.fitName ?? ''}`, existing = rebuilt.get(k);
          if (existing) { const mergedSizes = [...existing.sizes]; for (const s of leftover) if (!mergedSizes.some(x => x.skuId === s.skuId)) mergedSizes.push(s); rebuilt.set(k, { ...existing, sizes: mergedSizes }); }
          else rebuilt.set(k, { ...row, sizes: leftover });
        }
        return [...rebuilt.values()];
      });
      setEditSpec(null); setPrefillLoading(false); setCacheTick(t => t + 1);
    });
    return () => { cancelled = true; };
  }, [p.initialPrefill]);

  const formLocked = submitting || pendingSubmit || specSwitching || prefillLoading;
  const focusProduct = () => requestAnimationFrame(() => { productInputRef.current?.focus({ preventScroll: true }); productInputRef.current?.select(); });
  const runSearch = (q: string) => {
    window.clearTimeout(timer.current); const trimmed = q.trim();
    if (!trimmed) { setSuggestions([]); setPreviewId(null); setLoadedQuery(''); setSearchLoading(false); return; }
    const seq = ++searchSeq.current; setSuggestions([]); setPreviewId(null); setLoadedQuery(''); setSearchLoading(true);
    timer.current = window.setTimeout(() => {
      void p.client.searchProductStock(trimmed, p.scope.signal).then(r => {
        if (p.scope.signal.aborted || seq !== searchSeq.current) return;
        for (const pr of r.items) productCacheRef.current.set(pr.productId, pr);
        setSuggestions(r.items); setLoadedQuery(trimmed); setPreviewId(r.items[0]?.productId ?? null); setSearchLoading(false);
      }, () => { if (!p.scope.signal.aborted && seq === searchSeq.current) setSearchLoading(false); });
    }, 160);
  };
  const activePendingCol: ReplenishmentProductStockColorDto | null = pendingProd && pendingColor && pendingFit !== undefined ? (pendingProd.colors.find(c => c.colorName === pendingColor && c.fitName === pendingFit) ?? null) : null;
  const flushPendingToRows = (): boolean => {
    if (!pendingProd || !activePendingCol || !Object.values(pendingQty).some(q => q > 0)) return true;
    const merged = mergeColorRow(rows, qtyBySku, pendingProd, activePendingCol, pendingQty);
    if (merged.overflow) { p.notify('同规格补货总数不能超过 9999 件，请调整数量后再试'); return false; }
    if (merged.staleSpec) { p.notify('同货号已有行的规格与最新商品资料不一致，请先删行后重新选择'); return false; }
    setRows(merged.rows); setQtyBySku(merged.qtyBySku); setPendingQty({}); return true;
  };
  const onSearchChange = (v: string) => {
    if (formLocked) return;
    if (pendingProd) { if (!flushPendingToRows()) return; setPendingProd(null); setPendingColor(''); setPendingFit(undefined); }
    setSearch(v); setEditSpec(null);
    if (v.trim()) { setAnchor('PRODUCT'); runSearch(v); } else { setAnchor(null); setSuggestions([]); setLoadedQuery(''); setSearchLoading(false); }
  };
  const chooseProduct = (pr: ReplenishmentProductStockDto) => {
    if (formLocked) return;
    if (pendingProd && !flushPendingToRows()) return;
    productCacheRef.current.set(pr.productId, pr);
    const firstColorName = pr.colors[0]?.colorName ?? '', firstColorFits = pr.colors.filter(c => c.colorName === firstColorName);
    setPendingProd(pr); setPendingColor(firstColorName); setPendingFit(firstColorFits.length === 1 ? firstColorFits[0]!.fitName : undefined); setPendingQty({}); setSearch(pr.productCode); setAnchor(null);
    requestAnimationFrame(() => { (firstColorFits.length === 1 ? (rootRef.current?.querySelector<HTMLElement>('[data-replenish-pending="true"]') ?? rootRef.current?.querySelector<HTMLElement>('[data-replenish-spec="color"]')) : rootRef.current?.querySelector<HTMLElement>('[data-replenish-spec="fit"]'))?.focus({ preventScroll: true }); });
  };
  const clearPending = () => { setPendingProd(null); setPendingColor(''); setPendingFit(undefined); setPendingQty({}); setSearch(''); setAnchor(null); };
  const commitPending = (nextFocusSkuId?: string, restoreFocus = true) => {
    if (!pendingProd || !activePendingCol || !Object.values(pendingQty).some(q => q > 0)) return false;
    const merged = mergeColorRow(rows, qtyBySku, pendingProd, activePendingCol, pendingQty);
    if (merged.overflow) { p.notify('同规格补货总数不能超过 9999 件，请调整数量后再试'); return false; }
    if (merged.staleSpec) { p.notify('同货号已有行的规格与最新商品资料不一致，请先删行后重新选择'); return false; }
    setRows(merged.rows); setQtyBySku(merged.qtyBySku); clearPending();
    if (restoreFocus) requestAnimationFrame(() => { if (nextFocusSkuId) { const el = Array.from(rootRef.current?.querySelectorAll<HTMLInputElement>('[data-replenish-row][data-replenish-sku]') ?? []).find(i => i.dataset.replenishSku === nextFocusSkuId); if (el) { el.focus({ preventScroll: true }); el.select(); return; } } focusProduct(); });
    return true;
  };

  const rowIdentity = (r: EditorRow) => `${r.productId}|${r.colorName}|${r.fitName ?? ''}|${r.sizes[0]?.skuId ?? ''}`;
  const openRowSpec = (rowKey: string, kind: 'color' | 'fit') => {
    if (formLocked || prefillLoading) return;
    setAnchor(null); const r = rows.find(row => rowIdentity(row) === rowKey); if (!r) return;
    const opening = !(editSpec?.rowKey === rowKey && editSpec.kind === kind);
    setEditSpec(opening ? { rowKey, kind } : null);
    if (opening) void p.client.searchProductStock(r.productCode, p.scope.signal).then(res => { if (p.scope.signal.aborted) return; for (const pr of res.items) productCacheRef.current.set(pr.productId, pr); if (!res.items.some(pr => pr.productId === r.productId)) productCacheRef.current.delete(r.productId); setCacheTick(t => t + 1); }, () => {});
  };
  const applyRowSpecChange = (rowKey: string, kind: 'color' | 'fit', nextVal: string | null) => {
    const r0 = rowsRef.current.find(row => rowIdentity(row) === rowKey);
    setEditSpec(null);
    if (!r0 || submitLockedRef.current || specSwitchingRef.current) return;
    specSwitchingRef.current = true; setSpecSwitching(true);
    void p.client.searchProductStock(r0.productCode, p.scope.signal).then(res => {
      if (p.scope.signal.aborted || submitLockedRef.current) return;
      for (const item of res.items) productCacheRef.current.set(item.productId, item);
      const pr = res.items.find(item => item.productId === r0.productId);
      if (!pr) { productCacheRef.current.delete(r0.productId); setCacheTick(t => t + 1); p.notify('该商品已停用或规格已变更，请先删行后重新选择'); return; }
      setCacheTick(t => t + 1);
      const curRows = rowsRef.current, curQty = qtyBySkuRef.current;
      const rowIndex = curRows.findIndex(row => rowIdentity(row) === rowKey), r = rowIndex >= 0 ? curRows[rowIndex] : undefined;
      if (!r) return;
      let targetCol: ReplenishmentProductStockColorDto | undefined;
      if (kind === 'color') {
        targetCol = pr.colors.find(c => c.colorName === nextVal && c.fitName === r.fitName);
        if (!targetCol) { const sameColor = pr.colors.filter(c => c.colorName === nextVal); if (sameColor.length === 1) targetCol = sameColor[0]; else if (sameColor.length > 1) { p.notify(`颜色「${String(nextVal)}」不含原版型且有多个版型，请先删行后重新选择目标颜色与版型`); return; } }
      } else targetCol = pr.colors.find(c => c.colorName === r.colorName && c.fitName === nextVal);
      if (!targetCol || (targetCol.colorName === r.colorName && targetCol.fitName === r.fitName)) return;
      const liveSkuInfo = new Map<string, { sizeName: string; colorName: string; fitName: string | null }>(); for (const c of pr.colors) for (const ls of c.sizes) liveSkuInfo.set(ls.skuId, { sizeName: ls.sizeName, colorName: c.colorName, fitName: c.fitName });
      const qtyBySizeName = new Map<string, number>(), srcSizeCounts = new Map<string, number>(), tgtSizeCounts = new Map<string, number>();
      for (const s of r.sizes) { const live = liveSkuInfo.get(s.skuId), q = curQty[s.skuId] ?? 0; if (q > 0 && (!live || live.sizeName !== s.sizeName || live.colorName !== r.colorName || live.fitName !== r.fitName)) { p.notify('该行包含已停用或规格已变更的商品，请先删行后重新选择'); return; } srcSizeCounts.set(s.sizeName, (srcSizeCounts.get(s.sizeName) ?? 0) + 1); if (q > 0) qtyBySizeName.set(s.sizeName, (qtyBySizeName.get(s.sizeName) ?? 0) + q); }
      for (const ns of targetCol.sizes) tgtSizeCounts.set(ns.sizeName, (tgtSizeCounts.get(ns.sizeName) ?? 0) + 1);
      const targetSizeNames = new Set(targetCol.sizes.map(ns => ns.sizeName)), missingSizes = [...qtyBySizeName.keys()].filter(sz => !targetSizeNames.has(sz));
      if (missingSizes.length) { p.notify(`目标规格缺少尺码 ${missingSizes.join('、')}，无法直接切换，请先调整数量或删行重选`); return; }
      const ambiguousSizes = [...qtyBySizeName.keys()].filter(sz => (srcSizeCounts.get(sz) ?? 0) > 1 || (tgtSizeCounts.get(sz) ?? 0) > 1);
      if (ambiguousSizes.length) { p.notify(`尺码 ${ambiguousSizes.join('、')} 对应多个规格，无法自动映射，请先删行后重新选择`); return; }
      const oldSkus = new Set(r.sizes.map(s => s.skuId)), remaining = curRows.filter((_, i) => i !== rowIndex), keepSkus = new Set(remaining.flatMap(row => row.sizes.map(s => s.skuId)));
      if (r.sizes.some(s => (curQty[s.skuId] ?? 0) > 0 && keepSkus.has(s.skuId))) { p.notify('该行包含与其他行重复的商品规格，无法直接切换，请先删行后重新选择'); return; }
      const targetSkuIds = new Set(targetCol.sizes.map(ns => ns.skuId));
      for (const er of remaining) if ((er.productId === pr.productId && er.colorName === targetCol.colorName && er.fitName === targetCol.fitName) || er.sizes.some(s => targetSkuIds.has(s.skuId))) for (const es of er.sizes) { const l = liveSkuInfo.get(es.skuId); if ((curQty[es.skuId] ?? 0) > 0 && (!l || l.sizeName !== es.sizeName || l.colorName !== er.colorName || l.fitName !== er.fitName)) { p.notify('目标规格行包含已停用或规格已变更的商品，请先删行后重新选择'); return; } }
      const cleanedQty: Record<string, number> = { ...curQty }; for (const sid of oldSkus) if (!keepSkus.has(sid)) delete cleanedQty[sid];
      const mappedAdd: Record<string, number> = {};
      for (const ns of targetCol.sizes) { const q = qtyBySizeName.get(ns.sizeName) ?? 0; if (q > 0 && mappedAdd[ns.skuId] === undefined) { mappedAdd[ns.skuId] = q; qtyBySizeName.delete(ns.sizeName); } }
      const merged = mergeColorRow(remaining, cleanedQty, pr, targetCol, mappedAdd);
      if (merged.overflow) { p.notify('合并后单规格补货总数超过 9999 件，请先调整数量再切换规格'); return; }
      if (merged.staleSpec) { p.notify('目标规格行包含规格已变更的商品，请先删行后重新选择'); return; }
      setRows(merged.rows); setQtyBySku(merged.qtyBySku);
    }, () => { if (!p.scope.signal.aborted) p.notify('刷新商品最新规格失败，请重试'); }).finally(() => { specSwitchingRef.current = false; if (!p.scope.signal.aborted) setSpecSwitching(false); });
  };

  const handleQtyKey = (event: KeyboardEvent<HTMLInputElement>, isPendingCell: boolean) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || !['Enter', 'Tab'].includes(event.key)) return;
    event.preventDefault();
    const inputs = Array.from(rootRef.current?.querySelectorAll<HTMLInputElement>(isPendingCell ? 'input[data-replenish-pending="true"]:not([disabled])' : 'input[data-replenish-qty="true"]:not([data-replenish-pending]):not([disabled])') ?? []);
    const next = inputs[inputs.indexOf(event.currentTarget) + (event.shiftKey ? -1 : 1)];
    if (isPendingCell && (event.key === 'Enter' || !next) && Object.values(pendingQty).some(q => q > 0)) { commitPending(); return; }
    (next ?? productInputRef.current)?.focus(); next?.select();
  };

  const sections = groupEditorRows(rows), pendingBucket = activePendingCol ? sizeBucketKey(activePendingCol.sizes) : null, lastSec = sections.at(-1);
  const dockInLast = !pendingProd || (lastSec !== undefined && pendingBucket === lastSec.key);
  const pendingSizeNames = activePendingCol ? [...new Set(activePendingCol.sizes.map(s => s.sizeName))].sort((a, z) => sizeRank(a) - sizeRank(z) || a.localeCompare(z)) : DEFAULT_EMPTY_SIZES;
  const dockSizes = !rows.length && !pendingProd ? DEFAULT_EMPTY_SIZES : (dockInLast && lastSec ? [...new Set([...lastSec.sizeNames, ...(activePendingCol ? activePendingCol.sizes.map(s => s.sizeName) : [])])].sort((a, z) => sizeRank(a) - sizeRank(z) || a.localeCompare(z)) : pendingSizeNames);
  const visibleSkus = new Set([...rows.flatMap(r => r.sizes.map(s => s.skuId)), ...(activePendingCol ? activePendingCol.sizes.map(s => s.skuId) : [])]);
  const storeName = stores.find(s => s.hallId === hallId)?.hallName ?? '', pendingTotal = activePendingCol ? activePendingCol.sizes.reduce((a, s) => a + (pendingQty[s.skuId] ?? 0), 0) : 0;
  const totalQty = Object.entries(qtyBySku).reduce((a, [id, q]) => a + (visibleSkus.has(id) ? q : 0), 0) + pendingTotal;
  const styleIds = new Set(rows.filter(r => r.sizes.some(s => (qtyBySku[s.skuId] ?? 0) > 0)).map(r => r.productId)); if (pendingProd && pendingTotal > 0) styleIds.add(pendingProd.productId);
  const styleCount = styleIds.size;

  const submit = async () => {
    if (submitting || specSwitchingRef.current || prefillLoading) return;
    let finalRows = rows, finalQty = qtyBySku, hasDraftMerge = false;
    if (pendingProd && activePendingCol && Object.values(pendingQty).some(q => q > 0)) {
      const merged = mergeColorRow(rows, qtyBySku, pendingProd, activePendingCol, pendingQty);
      if (merged.overflow) { p.notify('同规格补货总数不能超过 9999 件，请调整数量后再提交'); return; }
      if (merged.staleSpec) { p.notify('同货号已有行的规格与最新商品资料不一致，请先删行后重新选择'); return; }
      finalRows = merged.rows; finalQty = merged.qtyBySku; hasDraftMerge = true;
    }
    const specBySku = new Map<string, { expectedProductId: string; expectedColorName: string; expectedFitName: string | null; expectedSizeName: string }>();
    for (const r of finalRows) for (const s of r.sizes) if (!specBySku.has(s.skuId)) specBySku.set(s.skuId, { expectedProductId: r.productId, expectedColorName: r.colorName, expectedFitName: r.fitName, expectedSizeName: s.sizeName });
    const items = Object.entries(finalQty).filter(([id, q]) => specBySku.has(id) && q > 0).map(([skuId, quantity]) => ({ skuId, quantity, ...specBySku.get(skuId)! }));
    if (!hallId) { p.notify('请选择申请营业厅'); return; }
    if (!items.length && !note.trim()) { p.notify('请至少填写一件补货商品，或在备注栏写明需求'); return; }
    if (hasDraftMerge) { setRows(finalRows); setQtyBySku(finalQty); clearPending(); }
    setSubmitting(true); setPendingSubmit(true); p.onWritingChange?.(true);
    const reqKey = submitKey.current; saveErpPendingCreate(p.accountId, { key: reqKey, hallId, authorName, note, rows: finalRows, qtyBySku: finalQty });
    let stillPending = true;
    try {
      const r = await p.client.createOrder({ hallId, authorName, note, clientRequestKey: reqKey, items });
      stillPending = false; removeErpPendingCreate(p.accountId, reqKey); setPendingSubmit(false);
      submitKey.current = `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      p.notify(r.order.status === 'WITHDRAWN' ? `原补货单 ${r.order.number} 已创建并已撤回` : `已提交补货单 ${r.order.number}`); p.onWritingChange?.(false); p.onCreated(r.order);
    } catch (e) {
      if (e instanceof HttpQueryError && e.kind === 'unauthenticated') { stillPending = false; setPendingSubmit(false); p.onWritingChange?.(false); p.denied(e); return; }
      if ((e instanceof ReplenishmentHttpError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429) || (e instanceof HttpQueryError && e.kind === 'forbidden')) { stillPending = false; removeErpPendingCreate(p.accountId, reqKey); setPendingSubmit(false); }
      p.notify(e instanceof Error ? e.message : '提交补货单失败');
    } finally { setSubmitting(false); if (!stillPending) p.onWritingChange?.(false); }
  };

  const activePreview = suggestions.find(s => s.productId === previewId) ?? suggestions[0] ?? null;
  const anchorWidth = productInputRef.current?.getBoundingClientRect().width ?? 280, finderWidth = Math.min(Math.max(anchorWidth + 390, 660), (typeof window !== 'undefined' ? window.innerWidth : 1280) - 16);
  const pendingColorOptions = pendingProd ? [...new Set(pendingProd.colors.map(c => c.colorName))] : [], pendingFitOptions = pendingProd ? [...new Set(pendingProd.colors.filter(c => c.colorName === pendingColor).map(c => c.fitName))] : [];

  const renderSpecPicker = (kind: 'color' | 'fit') => {
    const opts = kind === 'color' ? pendingColorOptions : pendingFitOptions, currentVal = kind === 'color' ? pendingColor : (pendingFit ?? ''), displayVal = kind === 'color' ? (pendingColor || '颜色') : (pendingProd && pendingFit !== undefined ? (pendingFit || '默认') : '版型');
    return (
      <ProposalTrigger spec visible={anchor === kind} close={() => setAnchor(null)} popup={() => (
        <div className="mx-spec-menu" style={{ position: 'relative', width: '100%' }} aria-label={`选择${kind === 'color' ? '颜色' : '版型'}`}>
          <div className="mx-spec-menu-head">选择{kind === 'color' ? '颜色' : '版型'}<span>{opts.length} 项</span></div>
          <div className="mx-spec-menu-options" role="listbox" aria-label={`可选${kind === 'color' ? '颜色' : '版型'}`}>
            {opts.map(v => {
              const label = v ?? '默认', selected = kind === 'color' ? v === currentVal : v === pendingFit;
              return <button key={label} type="button" role="option" aria-selected={selected} onMouseDown={e => e.preventDefault()} onClick={() => {
                if (kind === 'color') { const cn = String(v); if (cn !== pendingColor) { if (!flushPendingToRows()) { setAnchor(null); return; } setPendingColor(cn); const sameColor = pendingProd?.colors.filter(c => c.colorName === cn) ?? [], keepFit = pendingFit !== undefined && sameColor.some(c => c.fitName === pendingFit); setPendingFit(keepFit ? pendingFit : sameColor.length === 1 ? sameColor[0]!.fitName : undefined); } }
                else if (v !== pendingFit) { if (!flushPendingToRows()) { setAnchor(null); return; } setPendingFit(v); }
                setAnchor(null); requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(kind === 'color' ? '[data-replenish-spec="fit"]' : '[data-replenish-pending="true"]')?.focus());
              }}>{label}</button>;
            })}
            {!opts.length && <p>本组暂无可用规格</p>}
          </div>
        </div>
      )}>
        <button type="button" className={'mx-spec-picker' + (pendingProd ? ' has-value' : '')} data-replenish-spec={kind} aria-label={`选择${kind === 'color' ? '颜色' : '版型'}`} aria-haspopup="listbox" aria-expanded={anchor === kind} disabled={formLocked || !pendingProd} onMouseDown={e => e.preventDefault()} onClick={() => { setEditSpec(null); setAnchor(cur => (cur === kind ? null : kind)); }}>
          <span>{displayVal}</span><svg viewBox="0 0 12 12" aria-hidden><path d="m2 4 4 4 4-4" /></svg>
        </button>
      </ProposalTrigger>
    );
  };

  const renderDraftRow = (sizeCols: readonly string[]) => (
    <tr key="pending" className="mx-draft-row">
      <td className="mx-product">
        <ProposalTrigger width={finderWidth} visible={anchor === 'PRODUCT' && !formLocked} close={() => setAnchor(null)} popup={() => (
          <div id="transfer-product-finder" className="product-finder pf-inventory-style" style={{ position: 'relative', width: '100%', '--pf-list-width': `${Math.min(anchorWidth, finderWidth - 220)}px` } as CSSProperties} role="dialog" aria-label="商品候选" onKeyDown={ev => {
            if (ev.nativeEvent.isComposing) return;
            if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); setAnchor(null); focusProduct(); }
            if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { const btns = Array.from(ev.currentTarget.querySelectorAll<HTMLButtonElement>('[data-transfer-candidate]')), idx = btns.indexOf(ev.target as HTMLButtonElement); if (btns.length) { ev.preventDefault(); btns[(idx + (ev.key === 'ArrowDown' ? 1 : btns.length - 1) + btns.length) % btns.length]?.focus(); } }
          }}>
            {!suggestions.length && searchLoading ? <div className="pf-list" style={{ padding: '12px 14px', fontSize: 12, color: '#86909c' }} role="status">正在查找…</div> : (
              <div className="pf-layout">
                <div className="pf-results">
                  <div className="pf-list" role="listbox">
                    {suggestions.length > 0 && <div className="pf-heading"><span>商品款号</span><span>商品名称</span></div>}
                    {suggestions.map((item, idx) => <button key={item.productId} type="button" data-finder-option={idx} data-inline-option={idx} data-transfer-candidate role="option" aria-selected={activePreview?.productId === item.productId} onMouseDown={e => e.preventDefault()} onMouseEnter={() => setPreviewId(item.productId)} onFocus={() => setPreviewId(item.productId)} onClick={() => chooseProduct(item)}><strong title={item.productCode}><FinderMatch text={item.productCode} search={search} /></strong><span title={item.productName}>{item.productName}</span></button>)}
                    {!suggestions.length && <p style={{ padding: '12px 14px', margin: 0, fontSize: 12, color: '#86909c' }}>没有匹配结果，请继续输入</p>}
                  </div>
                  <div style={{ padding: '4px 12px', fontSize: 11, color: '#86909c', background: '#fafafa', borderTop: '1px solid #f2f3f5' }}>{searchLoading ? '正在查找…' : `已加载 ${suggestions.length} 条`}</div>
                </div>
                {activePreview && (
                  <aside className="pf-preview">
                    <ProductCandidatePreview key={activePreview.productId} productId={activePreview.productId} reader={p.productReader} scope={p.scope} portal={document.body} onAccessFailure={p.denied} />
                    <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px dashed #e5e6eb', fontSize: 12, display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
                      <small style={{ color: '#86909c', fontSize: 11, flexShrink: 0 }}>多立方余量</small>
                      <strong style={{ color: '#165dff', fontWeight: 600 }}>共 {activePreview.totalStock === null ? '—' : activePreview.totalStock} 件</strong>
                      {activePreview.colors.length > 0 && <span style={{ color: '#4e5969', fontSize: 11 }}>（{activePreview.colors.map(c => `${c.colorName}${c.fitName && c.fitName !== '均码' && c.fitName !== '标准' ? `/${c.fitName}` : ''} ${c.sizes.every(s => s.stock !== null) ? c.sizes.reduce((acc, s) => acc + BigInt(s.stock!), 0n).toString() : '—'}`).join(' / ')}）</span>}
                    </div>
                  </aside>
                )}
              </div>
            )}
          </div>
        )}>
          <div className={'mx-entry-identity' + (pendingProd ? ' has-product' : '')}>
            <input ref={productInputRef} id="mx-transfer-search" className="tc-matrix-product-input" type="text" autoComplete="off" spellCheck={false} role="combobox" aria-expanded={anchor === 'PRODUCT'} aria-label="商品款号 / 名称 / 条码" placeholder="商品款号 / 名称 / 条码" disabled={formLocked} value={search} onChange={e => onSearchChange(e.target.value)} onFocus={() => { if (!pendingProd && search.trim()) { setAnchor('PRODUCT'); if (!suggestions.length) runSearch(search); } }} onKeyDown={ev => {
              if (ev.nativeEvent.isComposing || ev.keyCode === 229) return;
              if (ev.key === 'Enter' || ev.key === 'ArrowDown') { ev.preventDefault(); if (anchor === 'PRODUCT' && !searchLoading && loadedQuery === search.trim() && suggestions.length > 0) { const opts = rootRef.current?.ownerDocument.querySelectorAll<HTMLButtonElement>('[data-transfer-candidate]'); if (ev.key === 'Enter' && opts?.length === 1) opts[0]?.click(); else opts?.[0]?.focus(); } else if (ev.key === 'Enter' && search.trim() && !searchLoading) { setAnchor('PRODUCT'); runSearch(search); } }
              else if (ev.key === 'Escape') { ev.preventDefault(); setAnchor(null); }
            }} />
            {pendingProd && <span className="mx-inline-name" title={pendingProd.productName}>{pendingProd.productName}</span>}
          </div>
        </ProposalTrigger>
      </td>
      <td className="tc-color mx-color">{renderSpecPicker('color')}</td>
      <td className="mx-fit-col">{renderSpecPicker('fit')}</td>
      {sizeCols.map(szName => {
        const matched = activePendingCol ? activePendingCol.sizes.filter(s => s.sizeName === szName) : [];
        if (!matched.length) return <td key={szName} className="mx-size-gap" />;
        return <td key={szName} style={{ textAlign: 'center', verticalAlign: 'bottom', paddingTop: 3, paddingBottom: 3 }}><div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'center' }}>{matched.map(sz => {
          const v = pendingQty[sz.skuId] ?? 0, over = sz.stock !== null && BigInt(v) > BigInt(sz.stock);
          return <div key={sz.skuId} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}><span style={{ fontSize: 10, color: '#a9aeb8', lineHeight: '11px' }}>余{sz.stock === null ? '—' : sz.stock}</span><input className="tc-qty" disabled={formLocked} type="text" inputMode="numeric" data-replenish-qty="true" data-replenish-pending="true" data-replenish-sku={sz.skuId} aria-label={`${pendingProd?.productCode ?? ''} ${pendingColor} ${pendingFit ?? ''} ${szName} 补货数量`} value={v || ''} onKeyDown={e => handleQtyKey(e, true)} onBlur={e => { const next = e.relatedTarget as HTMLElement | null; if (next?.id === 'mx-transfer-search' || next?.closest('.mx-draft-row') || next?.closest('[data-replenish-spec]') || next?.closest('.mx-spec-menu') || next?.closest('[data-replenish-row-delete]')) return; if (Object.values(pendingQty).some(q => q > 0)) commitPending(undefined, false); }} onChange={e => { const raw = e.target.value.trim(); if (raw === '') setPendingQty(o => ({ ...o, [sz.skuId]: 0 })); else if (/^\d{1,4}$/.test(raw)) setPendingQty(o => ({ ...o, [sz.skuId]: Number(raw) })); }} style={over ? { borderColor: '#b25e09', background: '#fff3e0' } : undefined} /></div>;
        })}</div></td>;
      })}
      <td className="tc-subtotal">{pendingTotal || ''}</td>
      <td className="ui-action-cell">{pendingProd && <div className="mx-actions">{p.viewProduct && <button type="button" className="btn" data-t="detail" data-document-product disabled={formLocked} onMouseDown={e => e.preventDefault()} onClick={() => p.viewProduct?.({ id: pendingProd.productId, label: `${pendingProd.productCode} ${pendingProd.productName}` })}>查看</button>}<button type="button" className="btn" disabled={formLocked} onMouseDown={e => e.preventDefault()} onClick={() => { clearPending(); focusProduct(); }}>删除</button></div>}</td>
    </tr>
  );

  const renderCommittedRow = (r: EditorRow, ri: number, sizeCols: readonly string[]) => {
    void cacheTick;
    const rt = r.sizes.reduce((a, s) => a + (qtyBySku[s.skuId] ?? 0), 0), rowKey = rowIdentity(r), cachedProd = productCacheRef.current.get(r.productId);
    const colorChoices = cachedProd ? [...new Set(cachedProd.colors.map(c => c.colorName))] : [r.colorName], fitChoices = cachedProd ? [...new Set(cachedProd.colors.filter(c => c.colorName === r.colorName).map(c => c.fitName))] : [r.fitName];
    return (
      <tr key={rowKey} data-mx-row={rowKey}>
        <td className="mx-product"><span className="mx-product-line"><strong>{r.productCode}</strong><span>{r.productName}</span></span></td>
        <td className="tc-color mx-color"><ProposalTrigger spec visible={editSpec?.rowKey === rowKey && editSpec.kind === 'color'} close={() => setEditSpec(null)} popup={() => (<div className="mx-spec-menu" style={{ position: 'relative', width: '100%' }} aria-label="选择颜色"><div className="mx-spec-menu-head">选择颜色<span>{colorChoices.length} 项</span></div><div className="mx-spec-menu-options" role="listbox">{colorChoices.map(cn => <button key={cn} type="button" role="option" aria-selected={cn === r.colorName} onClick={() => applyRowSpecChange(rowKey, 'color', cn)}>{cn}</button>)}</div></div>)}><button type="button" className="mx-spec-edit" disabled={formLocked || prefillLoading} onClick={() => openRowSpec(rowKey, 'color')}><span className="mx-spec-edit-value">{r.colorName}</span><span className="mx-spec-edit-mark" aria-hidden>改</span></button></ProposalTrigger></td>
        <td className="mx-fit-col"><ProposalTrigger spec visible={editSpec?.rowKey === rowKey && editSpec.kind === 'fit'} close={() => setEditSpec(null)} popup={() => (<div className="mx-spec-menu" style={{ position: 'relative', width: '100%' }} aria-label="选择版型"><div className="mx-spec-menu-head">选择版型<span>{fitChoices.length} 项</span></div><div className="mx-spec-menu-options" role="listbox">{fitChoices.map(fn => <button key={fn ?? '默认'} type="button" role="option" aria-selected={fn === r.fitName} onClick={() => applyRowSpecChange(rowKey, 'fit', fn)}>{fn ?? '默认'}</button>)}</div></div>)}><button type="button" className="mx-spec-edit" disabled={formLocked || prefillLoading} onClick={() => openRowSpec(rowKey, 'fit')}><span className="mx-spec-edit-value">{r.fitName || '默认'}</span><span className="mx-spec-edit-mark" aria-hidden>改</span></button></ProposalTrigger></td>
        {sizeCols.map(szName => {
          const matched = r.sizes.filter(s => s.sizeName === szName);
          if (!matched.length) return <td key={szName} className="mx-size-gap" />;
          return <td key={szName} style={{ textAlign: 'center', verticalAlign: 'bottom', paddingTop: 3, paddingBottom: 3 }}><div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'center' }}>{matched.map(sz => {
            const v = qtyBySku[sz.skuId] ?? 0, over = sz.stock !== null && BigInt(v) > BigInt(sz.stock);
            return <div key={sz.skuId} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}><span style={{ fontSize: 10, color: '#a9aeb8', lineHeight: '11px' }}>余{sz.stock === null ? '—' : sz.stock}</span><input className="tc-qty" disabled={formLocked} type="text" inputMode="numeric" data-replenish-qty="true" data-replenish-row={rowKey} data-replenish-sku={sz.skuId} aria-label={`${r.productCode} ${r.colorName} ${r.fitName ?? ''} ${sz.sizeName} 补货数量`} value={v || ''} onKeyDown={e => handleQtyKey(e, false)} onChange={e => { const raw = e.target.value.trim(); if (raw === '') setQtyBySku(o => ({ ...o, [sz.skuId]: 0 })); else if (/^\d{1,4}$/.test(raw)) setQtyBySku(o => ({ ...o, [sz.skuId]: Number(raw) })); }} style={over ? { borderColor: '#b25e09', background: '#fff3e0' } : undefined} /></div>;
          })}</div></td>;
        })}
        <td className="tc-subtotal">{rt || ''}</td>
        <td className="ui-action-cell"><div className="mx-actions">{p.viewProduct && <button type="button" className="btn" data-t="detail" data-document-product disabled={formLocked} onClick={() => p.viewProduct?.({ id: r.productId, label: `${r.productCode} ${r.productName}` })}>查看</button>}<button disabled={formLocked} type="button" className="btn" data-replenish-row-delete="true" onMouseDown={e => e.preventDefault()} onClick={() => { const remaining = rows.filter((_, i) => i !== ri), keepSkus = new Set(remaining.flatMap(row => row.sizes.map(s => s.skuId))), sids = new Set(r.sizes.map(s => s.skuId)); setQtyBySku(o => { const n = { ...o }; for (const id of sids) if (!keepSkus.has(id)) delete n[id]; return n; }); setRows(remaining); }}>删除</button></div></td>
      </tr>
    );
  };

  const renderMatrixTable = (sizeCols: readonly string[], body: ReactNode, key: string, dock = false) => (
    <section key={key} className={'mx-section' + (dock ? ' mx-draft-dock' : '')} style={{ '--mx-table-width': `${592 + sizeCols.length * 56}px` } as CSSProperties}>
      <table className="mx-table">
        <colgroup><col style={{ width: 280 }} /><col style={{ width: 76 }} /><col style={{ width: 88 }} />{sizeCols.map(sz => <col key={sz} style={{ width: 56 }} />)}<col style={{ width: 52 }} /><col style={{ width: 96 }} /></colgroup>
        <thead><tr><th className="mx-product">款号／商品名称</th><th className="tc-color mx-color">颜色</th><th className="mx-fit-col">版型</th>{sizeCols.map(sz => <th key={sz} data-size-id={sz} style={{ textAlign: 'center' }}>{sz}</th>)}<th className="tc-subtotal">小计</th><th className="ui-action-cell">操作</th></tr></thead>
        <tbody>{body}</tbody>
      </table>
    </section>
  );

  return (
    <section ref={rootRef} className="tc-workbench tc-editor transfer-editor transfer-proposal-editor">
      <div className="tc-head">
        <DocumentDetailBack onBack={p.back} disabled={formLocked} />
        <h1>新增补货单</h1>
        <span className="tc-status" data-document-status="pending">待处理</span>
        <span id="tc-save-state">· {submitting ? '正在提交' : pendingSubmit ? '待确认提交结果' : rows.length > 0 || pendingTotal > 0 || note.trim() ? '有未提交内容' : '未提交'}</span>
        <div className="actions">
          <button type="button" className="btn" disabled={formLocked} onClick={p.back}>取消</button>
          <button type="button" className="btn primary" disabled={submitting || specSwitching || prefillLoading} onClick={() => void submit()}>{prefillLoading ? '加载原单中…' : specSwitching ? '更新规格中…' : submitting ? '提交中…' : pendingSubmit ? '重试确认提交' : `提交补货单${storeName ? `（${storeName}）` : ''}`}</button>
        </div>
      </div>
      {pendingSubmit && !submitting && <div role="status" style={{ marginBottom: 10, padding: '8px 12px', borderRadius: 4, background: '#fff7e8', border: '1px solid #ffd591', color: '#ad4e00', fontSize: 12 }}>上次提交未收到服务器确认，已锁定当前明细与请求键；请直接点击「重试确认提交」核实结果，避免重复建单。</div>}
      <div className="tc-doc-header">
        <div className="tc-gold-doc-fields" style={{ gridTemplateColumns: 'minmax(220px, 1.4fr) minmax(160px, 1fr) minmax(160px, 1fr)' }}>
          <label className="tc-gold-field"><span className="tc-required-label">申请营业厅<span className="ui-required"> *</span></span><SourceSingle label="申请营业厅" value={hallId} disabled={isSales || formLocked} clearable={false} placeholder="选择申请营业厅" items={stores.map(s => ({ value: s.hallId, label: s.hallName }))} change={v => setHallId(v)} /></label>
          <label className="tc-gold-field"><span>填写人</span><input type="text" disabled={formLocked} value={authorName} placeholder="填写人姓名" onChange={e => setAuthorName(e.target.value)} /></label>
          <label className="tc-gold-field tc-gold-meta"><span>单号</span><strong className="tc-doc-number-value">提交后生成</strong></label>
        </div>
      </div>
      <label className="tc-note-row"><span>备注</span><input id="tc-note" aria-label="备注" disabled={formLocked} value={note} onChange={e => setNote(e.target.value)} placeholder="备注 / 辅料需求（衣架、手提袋、急件等，仅填备注也可提交）" /></label>
      <div className="tc-layout mx-transfer-layout"><div className="tc-main">
        <div className="tc-section-head"><strong>补货明细</strong><span id="tc-lines-hint" /></div>
        <div id="tc-lines" className="mx-results" tabIndex={0} aria-label="补货数量矩阵，可横向与纵向滚动">
          {sections.map((sec, si) => { const isLast = si === sections.length - 1, cols = isLast && dockInLast ? dockSizes : sec.sizeNames; return renderMatrixTable(cols, <>{sec.items.map(({ row, index }) => renderCommittedRow(row, index, cols))}{isLast && dockInLast && renderDraftRow(cols)}</>, sec.key, isLast && dockInLast); })}
          {(!sections.length || !dockInLast) && renderMatrixTable(dockSizes, renderDraftRow(dockSizes), 'pending-dock', true)}
        </div>
        <div id="tc-totals" className="tc-foot tc-gold-footer"><strong>{styleCount}款 {totalQty > 0 ? `${totalQty}件` : ''}</strong></div>
      </div></div>
    </section>
  );
}
