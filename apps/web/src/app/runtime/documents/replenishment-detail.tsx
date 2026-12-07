import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { ReplenishmentOrderDetailDto, ReplenishmentProductStockDto, ReplenishmentStoreOption } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { ReplenishmentHttpError, type ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { buildReplenishmentMatrixGroups, formatBeijingTime } from '../../../replenishment/print-a4.ts';
import { TransferCommandError } from '../../../transfers/commands/contracts.ts';
import { createTransferCommandHttpClient } from '../../../transfers/commands/http-client.ts';
import { createTransferHttpReader } from '../../../transfers/http-reader.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import { DocumentDetailBack } from './document-detail-back.tsx';
import { DocumentDetailFooter, DocumentDetailSummary } from './document-detail-footer.tsx';
import { SourceSingle } from './source-controls.tsx';
import { ReplenishmentLogisticsModal, ReplenishmentPrintModal, ReplenishmentShipModal, ReplenishmentTransferModal } from './replenishment-modals.tsx';

interface PendingTransferDraftReq { ownerAccountId: string; sig: string; key: string; businessDate: string; fromWarehouseId: string; toWarehouseId: string; note: string; lines: readonly { readonly skuId: string; readonly quantity: number }[]; transferId?: string; doneAt?: number }
const transferReqStorageKey = (_accountId: string, orderId: string) => `naijue.replenish.transfer.req.${orderId}`;
const canonicalLineSig = (lines: readonly { readonly skuId: string; readonly quantity: number | string }[]) =>
  [...lines].map(l => `${l.skuId.trim().toLowerCase()}:${Number(l.quantity)}`).sort().join(',');
function loadRawTransferReq(accountId: string, orderId: string): PendingTransferDraftReq | null {
  try {
    const raw = window.localStorage.getItem(transferReqStorageKey(accountId, orderId));
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<PendingTransferDraftReq>;
    const validLines = Array.isArray(p.lines) && p.lines.every(l => l && typeof l.skuId === 'string' && typeof l.quantity === 'number' && l.quantity > 0);
    return typeof p.ownerAccountId === 'string' && p.ownerAccountId && typeof p.sig === 'string' && typeof p.key === 'string' && p.key && typeof p.businessDate === 'string' && typeof p.fromWarehouseId === 'string' && typeof p.toWarehouseId === 'string' && typeof p.note === 'string' && validLines
      ? { ownerAccountId: p.ownerAccountId, sig: p.sig, key: p.key, businessDate: p.businessDate, fromWarehouseId: p.fromWarehouseId, toWarehouseId: p.toWarehouseId, note: p.note, lines: p.lines as { skuId: string; quantity: number }[], ...(typeof p.transferId === 'string' && typeof p.doneAt === 'number' ? { transferId: p.transferId, doneAt: p.doneAt } : {}) }
      : null;
  } catch { return null; }
}
function loadTransferReqKey(accountId: string, orderId: string): PendingTransferDraftReq | null {
  const raw = loadRawTransferReq(accountId, orderId);
  return raw && !raw.transferId ? raw : null;
}
function saveTransferReqKey(accountId: string, orderId: string, val: PendingTransferDraftReq | null) {
  try {
    const k = transferReqStorageKey(accountId, orderId);
    if (val) window.localStorage.setItem(k, JSON.stringify(val));
    else window.localStorage.removeItem(k);
  } catch {}
}

export function ReplenishmentDetail(p: { id: string; accountId: string; role: 'ADMIN' | 'WAREHOUSE' | 'SALESPERSON'; scope: ReadScope; httpOptions: HttpQueryOptions; client: ReplenishmentHttpClient; newRequestKey: () => string; onWritingChange?: (writing: boolean) => void; onWithdrawFailed?: (item: { id: string; number: string }) => void; onWithdrawSucceeded?: (id: string) => void; back: () => void; openTransferEdit: (transferId: string) => void; onWithdrawnToEdit: (order: ReplenishmentOrderDetailDto) => void; notify: (msg: string) => void; denied: (error: HttpQueryError) => void }) {
  const isSales = p.role === 'SALESPERSON';
  const [order, setOrder] = useState<ReplenishmentOrderDetailDto | null>(null), [error, setError] = useState(''), [tick, setTick] = useState(0);
  const [shipOpen, setShipOpen] = useState(false), [printOpen, setPrintOpen] = useState(false), [logisticsOpen, setLogisticsOpen] = useState(false), [transferOpen, setTransferOpen] = useState(false);
  const [pendingTransfer, setPendingTransfer] = useState<PendingTransferDraftReq | null>(() => loadTransferReqKey(p.accountId, p.id));
  const transferKeyRef = useRef<PendingTransferDraftReq | null>(pendingTransfer);
  useEffect(() => {
    const sync = () => { const loaded = loadTransferReqKey(p.accountId, p.id); transferKeyRef.current = loaded; setPendingTransfer(loaded); };
    sync();
    const k = transferReqStorageKey(p.accountId, p.id);
    const onStorage = (ev: StorageEvent) => { if (!ev.key || ev.key === k) sync(); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [p.accountId, p.id]);

  useEffect(() => {
    setError(''); const signal = p.scope.signal;
    void p.client.getDetail(p.id, signal).then(r => { if (!signal.aborted) setOrder(r.order); }, err => { if (signal.aborted) return; if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err); else setError(err instanceof Error ? err.message : '补货单详情读取失败'); });
  }, [p.id, p.scope, tick]);
  useEffect(() => {
    if (!order || order.printStatus !== 'PENDING') return;
    const waitMs = new Date(order.printReadyAt).getTime() - Date.now() + 800;
    if (waitMs <= 0) return;
    const t = window.setTimeout(() => setTick(v => v + 1), Math.min(waitMs, 3_600_000));
    return () => window.clearTimeout(t);
  }, [order?.id, order?.printStatus, order?.printReadyAt, tick]);

  if (error) return <div className="iw-state" role="alert">{error} <button type="button" className="btn" onClick={() => setTick(v => v + 1)}>重试</button></div>;
  if (!order) return <p className="iw-state" role="status">正在读取补货单…</p>;
  const isDone = order.status === 'COMPLETED', groups = buildReplenishmentMatrixGroups(order.lines);
  const styleCount = new Set(order.lines.map(l => l.productId)).size;
  const handleRevert = async () => { try { await p.client.revertOrder(order.id, p.scope.signal, order.trackings.map(t => t.no), order.updatedAt); p.notify(`${order.number} 已退回待处理`); setTick(v => v + 1); } catch (e) { p.notify(e instanceof Error ? e.message : '退回失败'); } };
  const handleWithdraw = async () => { p.onWritingChange?.(true); p.onWithdrawFailed?.({ id: order.id, number: order.number }); try { const r = await p.client.withdrawOrder(order.id); p.onWithdrawSucceeded?.(order.id); p.notify(`已撤回 ${r.order.number}，原内容已带回表单`); p.onWritingChange?.(false); p.onWithdrawnToEdit(r.order); } catch (e) { if (e instanceof HttpQueryError && e.kind === 'unauthenticated') { p.denied(e); return; } if ((e instanceof ReplenishmentHttpError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429) || (e instanceof HttpQueryError && e.kind === 'forbidden')) { p.onWithdrawSucceeded?.(order.id); setTick(v => v + 1); } p.notify(e instanceof Error ? e.message : '撤回失败，可重试或返回列表点击重试恢复'); } finally { p.onWritingChange?.(false); } };
  const handleGenTransfer = async (lines: readonly { readonly skuId: string; readonly quantity: number }[]) => {
    p.onWritingChange?.(true);
    try {
      const sig = canonicalLineSig(lines);
      const runCritical = async (): Promise<{ transferId: string; reused: boolean }> => {
        const fresh = (await p.client.getDetail(order.id, p.scope.signal)).order;
        const racedRaw = loadRawTransferReq(p.accountId, order.id);
        const existing = transferKeyRef.current ?? (racedRaw && !racedRaw.transferId ? racedRaw : null);
        const candidateDraftId = fresh.linkedTransferDraftId ?? racedRaw?.transferId ?? null;
        if (candidateDraftId) {
          try {
            const live = await createTransferHttpReader(p.httpOptions).readDetail({ identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: candidateDraftId, parameters: { transferId: candidateDraftId as Parameters<ReturnType<typeof createTransferHttpReader>['readDetail']>[0]['parameters']['transferId'] }, signal: p.scope.signal });
            const hdr = live.document.header;
            if (hdr.status === 'DRAFT') {
              const targetWh = fresh.targetWarehouseId ?? existing?.toWarehouseId ?? '';
              const sourceWh = fresh.sourceWarehouseId ?? existing?.fromWarehouseId ?? '';
              if (hdr.businessDate === fresh.businessDate && hdr.fromWarehouseId === sourceWh && hdr.toWarehouseId === targetWh && canonicalLineSig(live.document.lines) === sig) {
                transferKeyRef.current = null;
                setPendingTransfer(null);
                if (existing) saveTransferReqKey(p.accountId, order.id, { ...existing, transferId: candidateDraftId, doneAt: Date.now() });
                return { transferId: candidateDraftId, reused: true };
              }
              throw new Error(`本补货单已有关联的未审核调拨草稿（${hdr.number}），请先在调拨单中修改或作废后再重新生成`);
            }
            if (racedRaw?.transferId) saveTransferReqKey(p.accountId, order.id, null);
          } catch (e) {
            if (e instanceof HttpQueryError && e.status === 404) {
              if (racedRaw?.transferId) saveTransferReqKey(p.accountId, order.id, null);
            } else {
              throw e;
            }
          }
        }
        let entry: PendingTransferDraftReq;
        let isRetry = false;
        if (existing) {
          if (existing.ownerAccountId !== p.accountId) {
            throw new Error('另一仓库账号有尚未收到回执的调拨草稿请求，请先在调拨单列表核实或切回原账号重试');
          }
          if (existing.sig !== sig) {
            transferKeyRef.current = existing;
            setPendingTransfer(existing);
            throw new Error('检测到另一标签页存在未收到回执的调拨草稿请求，已为您同步并锁定原提交数量，请核对后点击「重试原草稿请求」');
          }
          entry = existing;
          isRetry = true;
        } else {
          if (fresh.canWithdraw || (fresh.printStatus === 'PENDING' && new Date(fresh.printReadyAt).getTime() > Date.now())) throw new Error('该补货单仍在缓冲期内，门店可能撤回，请缓冲结束后再转调拨单');
          const fromWarehouseId = fresh.sourceWarehouseId;
          const toWarehouseId = fresh.targetWarehouseId;
          if (!fromWarehouseId || !toWarehouseId) throw new Error('缺少多立方总仓或营业厅默认仓库配置');
          const note = `由补货单 ${fresh.number} 生成${fresh.note ? `；${fresh.note}` : ''}`.slice(0, 200);
          entry = { ownerAccountId: p.accountId, sig, key: p.newRequestKey(), businessDate: fresh.businessDate, fromWarehouseId, toWarehouseId, note, lines: lines.map(l => ({ skuId: l.skuId, quantity: l.quantity })) };
        }
        transferKeyRef.current = entry;
        setPendingTransfer(entry);
        saveTransferReqKey(p.accountId, order.id, entry);
        let claimedOnServer = false;
        try {
          await p.client.linkTransfer(order.id, { action: 'claim', claimKey: entry.key });
          claimedOnServer = true;
          const res = await createTransferCommandHttpClient(p.httpOptions).execute({ action: 'SAVE', requestKey: entry.key, expectedVersion: null, proposal: { transferId: null, businessDate: entry.businessDate, fromWarehouseId: entry.fromWarehouseId, toWarehouseId: entry.toWarehouseId, note: entry.note, lines: entry.lines.map(l => ({ existingLineId: null, skuId: l.skuId, quantity: String(l.quantity) })) } }, p.scope.signal);
          await p.client.linkTransfer(order.id, { action: 'bind', claimKey: entry.key, transferId: res.transferId }).catch(() => {});
          transferKeyRef.current = null;
          setPendingTransfer(null);
          saveTransferReqKey(p.accountId, order.id, { ...entry, transferId: res.transferId, doneAt: Date.now() });
          return { transferId: res.transferId, reused: false };
        } catch (err) {
          const definitelyNotCommitted = !claimedOnServer
            ? !isRetry
            : (err instanceof TransferCommandError && (err.outcome === 'rejected' || (!isRetry && err.outcome === 'not-sent')))
              || (err instanceof HttpQueryError && err.status !== null && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429);
          if (definitelyNotCommitted) {
            if (claimedOnServer) void p.client.linkTransfer(order.id, { action: 'release', claimKey: entry.key }).catch(() => {});
            transferKeyRef.current = null;
            setPendingTransfer(null);
            saveTransferReqKey(p.accountId, order.id, null);
          }
          throw err;
        }
      };
      const locksApi = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: { request: <T>(name: string, opts: { ifAvailable?: boolean }, cb: (lock: unknown) => Promise<T>) => Promise<T> } }).locks : undefined;
      const out = locksApi
        ? await locksApi.request(`naijue-replenish-transfer-${order.id}`, { ifAvailable: true }, async lock => {
            if (!lock) throw new Error('另一标签页正在生成该补货单的调拨草稿，请稍候查看');
            return runCritical();
          })
        : await runCritical();
      p.notify(out.reused ? '已打开已生成的调拨单草稿' : '已生成调拨单草稿');
      p.onWritingChange?.(false);
      p.openTransferEdit(out.transferId);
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
          {isSales ? (
            order.canWithdraw && <button type="button" className="btn tc-delete-action" onClick={() => void handleWithdraw()}>撤回</button>
          ) : (
            <>
              {!isDone ? (
                <button type="button" className="btn primary" onClick={() => setShipOpen(true)}>填单号完成</button>
              ) : (
                <>
                  <button type="button" className="btn" onClick={() => setShipOpen(true)}>修改单号</button>
                  <button type="button" className="btn tc-delete-action" onClick={() => void handleRevert()}>退回待处理</button>
                </>
              )}
              {order.lines.length > 0 && <button type="button" className="btn" disabled={order.canWithdraw || (order.printStatus === 'PENDING' && new Date(order.printReadyAt).getTime() > Date.now())} title={order.canWithdraw || (order.printStatus === 'PENDING' && new Date(order.printReadyAt).getTime() > Date.now()) ? '缓冲期内不可转调拨单，避免门店撤回冲突' : undefined} onClick={() => setTransferOpen(true)}>一键转调拨单</button>}
              <button type="button" className="btn" onClick={() => setPrintOpen(true)}>打印</button>
            </>
          )}
        </div>
      </div>

      <div className="tc-doc-header">
        <div className="tc-gold-doc-fields" style={{ gridTemplateColumns: isSales ? 'repeat(4, minmax(140px, 1fr))' : 'minmax(150px, 1.1fr) minmax(96px, .7fr) minmax(150px, 1fr) minmax(155px, 1fr) minmax(150px, 1fr) minmax(170px, 1.2fr)' }}>
          <label className="tc-gold-field tc-gold-meta"><span>申请营业厅</span><span className="sale-read-value">{order.storeName}</span></label>
          <label className="tc-gold-field tc-gold-meta"><span>填写人</span><span className="sale-read-value">{order.authorName}</span></label>
          <label className="tc-gold-field tc-gold-meta"><span>提交时间</span><span className="sale-read-value">{formatBeijingTime(order.createdAt)}</span></label>
          <label className="tc-gold-field tc-gold-meta"><span>单号</span><span className="sale-read-value" style={{ fontWeight: 600, fontFamily: 'monospace' }}>{order.number}</span></label>
          {!isSales && (
            <label className="tc-gold-field tc-gold-meta">
              <span>自动打印</span>
              <span className="sale-read-value">{order.printStatus === 'PRINTED' ? `已打印（${formatBeijingTime(order.printedAt).slice(11)}，第 ${order.printCount} 次）` : order.canWithdraw ? '缓冲中' : '待自动打印'}</span>
            </label>
          )}
          <div className="tc-gold-field tc-gold-meta">
            <span>发货与物流</span>
            <span className="sale-read-value">
              {!isDone ? '待发货' : !order.trackings.length ? '无单号完成' : (
                <>
                  <span>{order.trackings[0]!.carrier} {order.trackings[0]!.no}</span>
                  {order.trackings.length > 1 && <span className="tc-product-tag" style={{ marginLeft: 4 }}>共{order.trackings.length}箱</span>}
                  {' '}
                  <button type="button" className="tc-link" onClick={() => setLogisticsOpen(true)}>查看物流</button>
                </>
              )}
            </span>
          </div>
        </div>
      </div>

      <div className="tc-note-row">
        <span>备注</span>
        <span className="sale-read-value" style={{ display: 'flex', alignItems: 'center', minHeight: 32, padding: '4px 10px', background: 'var(--ca-surface-muted)', borderRadius: 4, fontSize: 13, color: 'var(--ca-ink)' }}>{order.note || '—'}</span>
      </div>

      <div className="tc-layout mx-transfer-layout">
        <div className="tc-main">
          <div className="tc-section-head">
            <strong>补货明细</strong>
            <span id="tc-lines-hint">{groups.length ? `${styleCount}款 ${order.totalQuantity}件` : '仅备注'}</span>
          </div>
          <div id="tc-lines" className="mx-results" tabIndex={0} aria-label="补货数量矩阵，可横向与纵向滚动">
            {!groups.length ? (
              <div style={{ padding: 28, textAlign: 'center', color: '#86909c', fontSize: 13 }}>本单无具体款号明细，请查看上方备注需求</div>
            ) : groups.map(g => (
              <section key={g.groupKey} className="mx-section" style={{ '--mx-table-width': `${440 + g.sizes.length * 56}px` } as CSSProperties}>
                <table className="mx-table">
                  <colgroup>
                    <col style={{ width: 280 }} />
                    <col style={{ width: 96 }} />
                    {g.sizes.map(sz => <col key={sz} style={{ width: 56 }} />)}
                    <col style={{ width: 64 }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th className="mx-product">款号／商品名称</th>
                      <th className="tc-color mx-color">颜色</th>
                      {g.sizes.map(sz => <th key={sz} data-size-id={sz} style={{ textAlign: 'center' }}>{sz}</th>)}
                      <th className="tc-subtotal" style={{ position: 'static', right: 'auto', boxShadow: 'none', textAlign: 'center', width: 72, minWidth: 72, maxWidth: 72 }}>小计</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.rows.map(r => (
                      <tr key={`${r.productId}-${r.colorLabel}`}>
                        <td className="mx-product"><span className="mx-product-line"><strong>{r.productCode}</strong><span>{r.productName}</span></span></td>
                        <td className="tc-color mx-color">{r.colorLabel}</td>
                        {g.sizes.map(sz => <td key={sz} style={{ textAlign: 'center', fontWeight: r.qtyBySize[sz] ? 600 : 400 }}>{r.qtyDisplayBySize[sz] || ''}</td>)}
                        <td className="tc-subtotal" style={{ position: 'static', right: 'auto', boxShadow: 'none', textAlign: 'center', width: 72, minWidth: 72, maxWidth: 72, fontWeight: 600 }}>{r.totalQuantity}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            ))}
          </div>
          <div style={{ marginTop: 12 }}>
            <DocumentDetailFooter id="tc-totals" className="tc-gold-footer">
              <DocumentDetailSummary styles={styleCount} quantity={order.totalQuantity} />
            </DocumentDetailFooter>
          </div>
        </div>
      </div>

      <ReplenishmentShipModal targets={shipOpen ? [order] : []} onClose={() => setShipOpen(false)} onConfirm={async (ids, tks, exp, expNos, expUpd) => { await p.client.shipOrders(ids, tks, exp, p.scope.signal, expNos, expUpd); p.notify('发货信息已保存'); setTick(v => v + 1); }} />
      <ReplenishmentPrintModal order={printOpen ? order : null} client={p.client} onClose={() => setPrintOpen(false)} onPrinted={async (ord, claimedAt) => { const r = await p.client.markPrinted(ord.id, undefined, 'confirm', claimedAt); p.notify(`已标记 ${ord.number} 打印`); setTick(v => v + 1); return r; }} />
      <ReplenishmentLogisticsModal order={logisticsOpen ? order : null} client={p.client} onClose={() => setLogisticsOpen(false)} notify={p.notify} />
      <ReplenishmentTransferModal order={transferOpen ? order : null} pendingLines={transferOpen ? (pendingTransfer?.lines ?? null) : null} onClose={() => setTransferOpen(false)} onGenerate={handleGenTransfer} />
    </section>
  );
}

interface EditorRow { readonly productId: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly fitName: string | null; readonly sizes: readonly { readonly skuId: string; readonly sizeName: string; readonly stock: string | null }[] }

const TOP_ORDER = ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', 'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL', '6XL', '无尺码'];
const sizeRank = (name: string): number => {
  const idx = TOP_ORDER.indexOf(name);
  if (idx >= 0) return idx;
  const num = Number(name);
  if (Number.isFinite(num)) return 100 + num;
  return 1000;
};
function groupEditorRows(rows: readonly EditorRow[]): readonly { readonly key: string; readonly sizeNames: readonly string[]; readonly items: readonly { readonly row: EditorRow; readonly index: number }[] }[] {
  const buckets = new Map<string, { sizes: Set<string>; items: { row: EditorRow; index: number }[] }>();
  rows.forEach((row, index) => {
    const isNum = row.sizes.length > 0 && row.sizes.every(s => /^\d{2}$/.test(s.sizeName));
    const isTop = !isNum && row.sizes.some(s => TOP_ORDER.includes(s.sizeName));
    const key = isTop ? 'tops' : isNum ? 'numeric' : 'other';
    if (!buckets.has(key)) buckets.set(key, { sizes: new Set(), items: [] });
    const b = buckets.get(key)!;
    for (const s of row.sizes) b.sizes.add(s.sizeName);
    b.items.push({ row, index });
  });
  return ['tops', 'numeric', 'other'].filter(k => buckets.has(k)).map(k => {
    const b = buckets.get(k)!;
    return { key: k, sizeNames: [...b.sizes].sort((a, z) => sizeRank(a) - sizeRank(z) || a.localeCompare(z)), items: b.items };
  });
}

interface PendingErpCreate { key: string; hallId: string; authorName: string; note: string; rows: EditorRow[]; qtyBySku: Record<string, number> }
const erpPendingCreatePrefix = (accountId: string) => `naijue.replenish.erp.pendingCreate.${accountId}.`;
function loadErpPendingCreate(accountId: string): PendingErpCreate | null {
  try {
    const prefix = erpPendingCreatePrefix(accountId);
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const raw = window.localStorage.getItem(k);
      if (!raw) continue;
      const p = JSON.parse(raw) as Partial<PendingErpCreate>;
      if (typeof p.key === 'string' && p.key && typeof p.hallId === 'string' && typeof p.authorName === 'string' && typeof p.note === 'string' && Array.isArray(p.rows) && p.qtyBySku && typeof p.qtyBySku === 'object') {
        return { key: p.key, hallId: p.hallId, authorName: p.authorName, note: p.note, rows: p.rows as EditorRow[], qtyBySku: p.qtyBySku as Record<string, number> };
      }
    }
  } catch {}
  return null;
}
function saveErpPendingCreate(accountId: string, val: PendingErpCreate) {
  try { window.localStorage.setItem(`${erpPendingCreatePrefix(accountId)}${val.key}`, JSON.stringify(val)); } catch {}
}
function removeErpPendingCreate(accountId: string, key: string) {
  try { window.localStorage.removeItem(`${erpPendingCreatePrefix(accountId)}${key}`); } catch {}
}

export function ReplenishmentEditor(p: { accountId: string; role: 'ADMIN' | 'WAREHOUSE' | 'SALESPERSON'; defaultHallId: string | null; defaultAuthorName: string; initialPrefill: ReplenishmentOrderDetailDto | null; scope: ReadScope; client: ReplenishmentHttpClient; onWritingChange?: (writing: boolean) => void; back: () => void; onCreated: (order: ReplenishmentOrderDetailDto) => void; notify: (msg: string) => void; denied: (error: HttpQueryError) => void }) {
  const isSales = p.role === 'SALESPERSON';
  const savedPending = useRef(p.initialPrefill ? null : loadErpPendingCreate(p.accountId)).current;
  const [stores, setStores] = useState<readonly ReplenishmentStoreOption[]>([]), [hallId, setHallId] = useState(savedPending?.hallId ?? p.initialPrefill?.hallId ?? p.defaultHallId ?? '');
  const [authorName, setAuthorName] = useState(savedPending?.authorName ?? p.initialPrefill?.authorName ?? p.defaultAuthorName), [note, setNote] = useState(savedPending?.note ?? p.initialPrefill?.note ?? '');
  const [search, setSearch] = useState(''), [suggestions, setSuggestions] = useState<readonly ReplenishmentProductStockDto[]>([]), [rows, setRows] = useState<EditorRow[]>(() => savedPending?.rows ?? []), [qtyBySku, setQtyBySku] = useState<Record<string, number>>(() => savedPending?.qtyBySku ?? {}), [submitting, setSubmitting] = useState(false), [pendingSubmit, setPendingSubmit] = useState(() => Boolean(savedPending));
  const timer = useRef<number | undefined>(undefined), submitKey = useRef(savedPending?.key ?? `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

  useEffect(() => { p.onWritingChange?.(submitting || pendingSubmit); }, [submitting, pendingSubmit]);
  useEffect(() => { if (!pendingSubmit) submitKey.current = `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`; }, [hallId, authorName, note, qtyBySku, pendingSubmit]);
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

  const formLocked = submitting || pendingSubmit;
  const onSearch = (v: string) => { if (formLocked) return; setSearch(v); window.clearTimeout(timer.current); const q = v.trim(); if (!q) { setSuggestions([]); return; } timer.current = window.setTimeout(() => { void p.client.searchProductStock(q, p.scope.signal).then(r => setSuggestions(r.items), () => {}); }, 180); };
  const addProd = (pr: ReplenishmentProductStockDto) => { if (formLocked) return; setSuggestions([]); setSearch(''); setRows(old => { const next = [...old]; for (const col of pr.colors) { const colSkus = new Set(col.sizes.map(s => s.skuId)); const idx = next.findIndex(r => (r.productId === pr.productId && r.colorName === col.colorName && r.fitName === col.fitName) || r.sizes.some(s => colSkus.has(s.skuId))); const fresh = col.sizes.map(s => ({ skuId: s.skuId, sizeName: s.sizeName, stock: s.stock })); if (idx >= 0) { const prev = next[idx]!; const merged = [...fresh]; for (const ps of prev.sizes) if (!merged.some(s => s.skuId === ps.skuId)) merged.push(ps); next[idx] = { productId: pr.productId, productCode: pr.productCode, productName: pr.productName, colorName: col.colorName, fitName: col.fitName, sizes: merged }; } else { next.push({ productId: pr.productId, productCode: pr.productCode, productName: pr.productName, colorName: col.colorName, fitName: col.fitName, sizes: fresh }); } } return next; }); };
  const visibleSkus = new Set(rows.flatMap(r => r.sizes.map(s => s.skuId)));
  const storeName = stores.find(s => s.hallId === hallId)?.hallName ?? '';
  const totalQty = Object.entries(qtyBySku).reduce((a, [id, q]) => a + (visibleSkus.has(id) ? q : 0), 0);
  const styleCount = new Set(rows.filter(r => r.sizes.some(s => (qtyBySku[s.skuId] ?? 0) > 0)).map(r => r.productId)).size;
  const sections = groupEditorRows(rows);
  const submit = async () => {
    const items = Object.entries(qtyBySku).filter(([id, q]) => visibleSkus.has(id) && q > 0).map(([skuId, quantity]) => ({ skuId, quantity }));
    if (!hallId) { p.notify('请选择申请营业厅'); return; }
    if (!items.length && !note.trim()) { p.notify('请至少填写一件补货商品，或在备注栏写明需求'); return; }
    setSubmitting(true); setPendingSubmit(true); p.onWritingChange?.(true);
    const reqKey = submitKey.current;
    saveErpPendingCreate(p.accountId, { key: reqKey, hallId, authorName, note, rows, qtyBySku });
    let stillPending = true;
    try {
      const r = await p.client.createOrder({ hallId, authorName, note, clientRequestKey: reqKey, items });
      stillPending = false;
      removeErpPendingCreate(p.accountId, reqKey);
      setPendingSubmit(false);
      submitKey.current = `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      p.notify(r.order.status === 'WITHDRAWN' ? `原补货单 ${r.order.number} 已创建并已撤回` : `已提交补货单 ${r.order.number}`); p.onWritingChange?.(false); p.onCreated(r.order);
    } catch (e) {
      if (e instanceof HttpQueryError && e.kind === 'unauthenticated') {
        stillPending = false;
        setPendingSubmit(false);
        p.onWritingChange?.(false);
        p.denied(e);
        return;
      }
      const definitiveReject = (e instanceof ReplenishmentHttpError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429)
        || (e instanceof HttpQueryError && e.kind === 'forbidden');
      if (definitiveReject) {
        stillPending = false;
        removeErpPendingCreate(p.accountId, reqKey);
        setPendingSubmit(false);
      }
      p.notify(e instanceof Error ? e.message : '提交补货单失败');
    } finally { setSubmitting(false); if (!stillPending) p.onWritingChange?.(false); }
  };

  return (
    <section className="tc-workbench tc-editor transfer-editor transfer-proposal-editor">
      <div className="tc-head">
        <DocumentDetailBack onBack={p.back} disabled={formLocked} />
        <h1>新增补货单</h1>
        <span className="tc-status" data-document-status="pending">待处理</span>
        <span id="tc-save-state">· {submitting ? '正在提交' : pendingSubmit ? '待确认提交结果' : rows.length > 0 || note.trim() ? '有未提交内容' : '未提交'}</span>
        <div className="actions">
          <button type="button" className="btn" disabled={formLocked} onClick={p.back}>取消</button>
          <button type="button" className="btn primary" disabled={submitting} onClick={() => void submit()}>{submitting ? '提交中…' : pendingSubmit ? '重试确认提交' : `提交补货单${storeName ? `（${storeName}）` : ''}`}</button>
        </div>
      </div>
      {pendingSubmit && !submitting && (
        <div role="status" style={{ marginBottom: 10, padding: '8px 12px', borderRadius: 4, background: '#fff7e8', border: '1px solid #ffd591', color: '#ad4e00', fontSize: 12 }}>
          上次提交未收到服务器确认，已锁定当前明细与请求键；请直接点击「重试确认提交」核实结果，避免重复建单。
        </div>
      )}

      <div className="tc-doc-header">
        <div className="tc-gold-doc-fields" style={{ gridTemplateColumns: 'minmax(220px, 1.4fr) minmax(160px, 1fr) minmax(160px, 1fr)' }}>
          <label className="tc-gold-field">
            <span className="tc-required-label">申请营业厅<span className="ui-required"> *</span></span>
            <SourceSingle label="申请营业厅" value={hallId} disabled={isSales || formLocked} clearable={false} placeholder="选择申请营业厅" items={stores.map(s => ({ value: s.hallId, label: s.hallName }))} change={v => setHallId(v)} />
          </label>
          <label className="tc-gold-field">
            <span>填写人</span>
            <input type="text" disabled={formLocked} value={authorName} placeholder="填写人姓名" onChange={e => setAuthorName(e.target.value)} />
          </label>
          <label className="tc-gold-field tc-gold-meta">
            <span>单号</span>
            <strong className="tc-doc-number-value">提交后生成</strong>
          </label>
        </div>
      </div>

      <label className="tc-note-row">
        <span>备注</span>
        <input id="tc-note" aria-label="备注" disabled={formLocked} value={note} onChange={e => setNote(e.target.value)} placeholder="备注 / 辅料需求（衣架、手提袋、急件等，仅填备注也可提交）" />
      </label>

      <div className="tc-layout mx-transfer-layout">
        <div className="tc-main">
          <div className="tc-section-head">
            <strong>补货明细</strong>
            <span id="tc-lines-hint">输入货号添加款号，按尺码查看多立方余量并填写补货件数</span>
          </div>
          <div id="tc-lines" className="mx-results" tabIndex={0} aria-label="补货数量矩阵，可横向与纵向滚动">
            {sections.map(sec => (
              <section key={sec.key} className="mx-section" style={{ '--mx-table-width': `${496 + sec.sizeNames.length * 60}px` } as CSSProperties}>
                <table className="mx-table">
                  <colgroup>
                    <col style={{ width: 260 }} />
                    <col style={{ width: 92 }} />
                    {sec.sizeNames.map(sz => <col key={sz} style={{ width: 60 }} />)}
                    <col style={{ width: 56 }} />
                    <col style={{ width: 64 }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th className="mx-product">款号／商品名称</th>
                      <th className="tc-color mx-color">颜色</th>
                      {sec.sizeNames.map(sz => <th key={sz} data-size-id={sz} style={{ textAlign: 'center' }}>{sz}</th>)}
                      <th className="tc-subtotal" style={{ position: 'static', right: 'auto', boxShadow: 'none', textAlign: 'center' }}>小计</th>
                      <th className="ui-action-cell">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sec.items.map(({ row: r, index: ri }) => {
                      const rt = r.sizes.reduce((a, s) => a + (qtyBySku[s.skuId] ?? 0), 0);
                      const cl = r.fitName && r.fitName !== '均码' && r.fitName !== '标准' ? `${r.colorName}/${r.fitName}` : r.colorName;
                      return (
                        <tr key={`${r.productId}-${r.colorName}-${r.fitName ?? ''}`}>
                          <td className="mx-product"><span className="mx-product-line"><strong>{r.productCode}</strong><span>{r.productName}</span></span></td>
                          <td className="tc-color mx-color">{cl}</td>
                          {sec.sizeNames.map(szName => {
                            const matched = r.sizes.filter(s => s.sizeName === szName);
                            if (!matched.length) return <td key={szName} className="mx-size-gap" />;
                            return (
                              <td key={szName} style={{ textAlign: 'center', verticalAlign: 'bottom', paddingTop: 4, paddingBottom: 4 }}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'center' }}>
                                  {matched.map(sz => {
                                    const v = qtyBySku[sz.skuId] ?? 0, over = sz.stock !== null && BigInt(v) > BigInt(sz.stock);
                                    return (
                                      <div key={sz.skuId}>
                                        <div style={{ fontSize: 11, color: '#86909c', lineHeight: 1.2, marginBottom: 2 }}>余{sz.stock === null ? '—' : sz.stock}</div>
                                        <input className="tc-qty" disabled={formLocked} type="text" inputMode="numeric" aria-label={`${r.productCode} ${cl} ${sz.sizeName} 补货数量`} value={v || ''} onChange={e => { const raw = e.target.value.trim(); if (raw === '') setQtyBySku(o => ({ ...o, [sz.skuId]: 0 })); else if (/^\d{1,4}$/.test(raw)) setQtyBySku(o => ({ ...o, [sz.skuId]: Number(raw) })); }} style={over ? { borderColor: '#b25e09', background: '#fff3e0' } : undefined} />
                                      </div>
                                    );
                                  })}
                                </div>
                              </td>
                            );
                          })}
                          <td className="tc-subtotal" style={{ position: 'static', right: 'auto', boxShadow: 'none', textAlign: 'center', fontWeight: 600 }}>{rt || ''}</td>
                          <td className="ui-action-cell">
                            <div className="mx-actions">
                              <button disabled={formLocked} type="button" className="btn" onClick={() => { const remaining = rows.filter((_, i) => i !== ri), keepSkus = new Set(remaining.flatMap(row => row.sizes.map(s => s.skuId))), sids = new Set(r.sizes.map(s => s.skuId)); setQtyBySku(o => { const n = { ...o }; for (const id of sids) if (!keepSkus.has(id)) delete n[id]; return n; }); setRows(remaining); }}>删除</button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
            ))}

            <section className="mx-section mx-draft-dock" style={{ overflow: 'visible' }}>
              <div style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 12 }}>
                <div style={{ position: 'relative', width: 340, maxWidth: '100%' }}>
                  <input className="tc-matrix-product-input" type="text" disabled={formLocked} value={search} onChange={e => onSearch(e.target.value)} placeholder="商品款号 / 名称 / 条码（实时查多立方余量）" aria-label="商品款号 / 名称 / 条码" style={{ width: '100%', paddingRight: 26 }} />
                  {search && <button type="button" onClick={() => { setSearch(''); setSuggestions([]); }} style={{ position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)', border: 0, background: 'transparent', cursor: 'pointer', color: '#86909c' }}>×</button>}
                  {suggestions.length > 0 && (
                    <div style={{ position: 'absolute', left: 0, right: 0, ...(rows.length > 0 ? { bottom: '100%', marginBottom: 4 } : { top: '100%', marginTop: 4 }), zIndex: 40, background: '#fff', border: '1px solid #e5e6eb', borderRadius: 6, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', maxHeight: 260, overflowY: 'auto' }}>
                      {suggestions.map(pr => (
                        <button key={pr.productId} type="button" onMouseDown={e => { e.preventDefault(); addProd(pr); }} style={{ width: '100%', textAlign: 'left', padding: '8px 12px', border: 0, borderBottom: '1px solid #f2f3f5', background: '#fff', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                          <span><strong style={{ fontFamily: 'monospace' }}>{pr.productCode}</strong> <span style={{ color: '#86909c', marginLeft: 6 }}>{pr.productName}</span></span>
                          <span style={{ color: '#86909c' }}>多立方余 {pr.totalStock === null ? '—' : pr.totalStock}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {!rows.length && <span style={{ fontSize: 12, color: '#86909c' }}>输入货号或品名添加款号后，在上方尺码格直接填写补货件数</span>}
              </div>
            </section>
          </div>
          <div id="tc-totals" className="tc-foot tc-gold-footer">
            <strong>{styleCount}款 {totalQty}件</strong>
          </div>
        </div>
      </div>
    </section>
  );
}
