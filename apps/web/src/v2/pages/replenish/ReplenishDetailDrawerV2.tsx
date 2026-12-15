import { useEffect, useMemo, useRef, useState } from 'react';
import type { DispatchReplenishmentHintDto } from '../../../../../../packages/application/src/dispatch-reference-contracts.ts';
import type { ReplenishmentOrderDetailDto } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import { createDispatchReferenceHttpClient } from '../../../app/runtime/dispatch/api.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { ReplenishmentHttpError, type ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { formatBeijingTime } from '../../../replenishment/print-a4.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDrawer, UiSizeMatrix, UiStatusTag } from '../../ui/index.ts';
import { addErpRetryWithdraw, buildDetailMatrixSections, canonicalLineSig, classifyDispatchHint, formatBufferCountdown, loadTransferReqKey, removeErpRetryWithdraw, saveTransferReqKey, transferReqStorageKey, type PendingTransferDraftReq, type ReplenishRoleCapabilities } from './model.ts';
import { ReplenishLogisticsModalV2, ReplenishPrintModalV2, ReplenishRevertConfirmModalV2, ReplenishShipModalV2, ReplenishTransferModalV2, ReplenishWithdrawConfirmModalV2 } from './ReplenishModalsV2.tsx';
import { ReplenishProductSidePanelV2, type ReplenishViewedProductTarget } from './ReplenishProductSidePanelV2.tsx';

export function ReplenishDetailDrawerV2(p: { orderId: string; accountId: string; caps: ReplenishRoleCapabilities; scope: ReadScope; httpOptions: HttpQueryOptions; client: ReplenishmentHttpClient; productReader: ProductReadOnlyReader; newRequestKey: () => string; onWritingChange?: (writing: boolean) => void; onClose: () => void; onMutated: () => void; onRetrySync?: () => void; onWithdrawnToEdit: (order: ReplenishmentOrderDetailDto) => void; onOpenTransfer: (transferId: string) => void; denied: (error: HttpQueryError) => void }) {
  const isSales = p.caps.isSalesperson;
  const [order, setOrder] = useState<ReplenishmentOrderDetailDto | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState(''), [tick, setTick] = useState(0), [nowMs, setNowMs] = useState(() => Date.now());
  const [banner, setBanner] = useState<{ tone: 'success' | 'danger' | 'info' | 'warning'; text: string } | null>(null), [hintsByProduct, setHintsByProduct] = useState<Readonly<Record<string, DispatchReplenishmentHintDto>>>({}), [viewProduct, setViewProduct] = useState<ReplenishViewedProductTarget | null>(null);
  const [shipOpen, setShipOpen] = useState(false), [printOpen, setPrintOpen] = useState(false), [logisticsOpen, setLogisticsOpen] = useState(false), [transferOpen, setTransferOpen] = useState(false), [withdrawConfirmOpen, setWithdrawConfirmOpen] = useState(false), [revertConfirmOpen, setRevertConfirmOpen] = useState(false), [busyAction, setBusyAction] = useState(false);
  const [pendingTransfer, setPendingTransfer] = useState<PendingTransferDraftReq | null>(() => loadTransferReqKey(p.accountId, p.orderId)), transferKeyRef = useRef<PendingTransferDraftReq | null>(pendingTransfer), clockSkewRetriesRef = useRef(0);

  useEffect(() => { const sync = () => { const loaded = loadTransferReqKey(p.accountId, p.orderId); transferKeyRef.current = loaded; setPendingTransfer(loaded); }; sync(); const k = transferReqStorageKey(p.accountId, p.orderId), onStorage = (ev: StorageEvent) => { if (!ev.key || ev.key === k) sync(); }; window.addEventListener('storage', onStorage); return () => window.removeEventListener('storage', onStorage); }, [p.accountId, p.orderId]);
  useEffect(() => {
    setError(''); setLoading(true); const ctrl = new AbortController(), signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    void p.client.getDetail(p.orderId, signal).then(r => { if (!signal.aborted) { setOrder(r.order); setNowMs(Date.now()); setLoading(false); } }, err => { if (signal.aborted) return; if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err); else { setError(err instanceof Error ? err.message : '补货单详情读取失败'); setLoading(false); } });
    return () => ctrl.abort();
  }, [p.orderId, p.scope, tick, p.client, p.denied]);

  const needsCountdown = Boolean(order && order.status === 'PENDING' && order.printStatus === 'PENDING' && (order.canWithdraw || Date.parse(order.printReadyAt) > nowMs));
  useEffect(() => {
    if (!needsCountdown || !order) return;
    const iv = window.setInterval(() => setNowMs(Date.now()), 1000), waitMs = Date.parse(order.printReadyAt) - Date.now() + 800; let rt: number | undefined;
    if (waitMs > 0 && waitMs < 3_600_000) { clockSkewRetriesRef.current = 0; rt = window.setTimeout(() => setTick(v => v + 1), waitMs); }
    else if (waitMs <= 0 && order.canWithdraw && clockSkewRetriesRef.current < 6) { clockSkewRetriesRef.current++; rt = window.setTimeout(() => setTick(v => v + 1), 1500); }
    return () => { window.clearInterval(iv); if (rt !== undefined) window.clearTimeout(rt); };
  }, [needsCountdown, order?.id, order?.printReadyAt, order?.canWithdraw, tick]);

  useEffect(() => {
    if (isSales || !order?.lines.length) { setHintsByProduct({}); return; }
    const pids = [...new Set(order.lines.map(l => l.productId))], ac = new AbortController(), signal = AbortSignal.any([p.scope.signal, ac.signal]), dc = createDispatchReferenceHttpClient(p.httpOptions);
    setHintsByProduct({});
    void (async () => {
      try { const map: Record<string, DispatchReplenishmentHintDto> = {}; for (let i = 0; i < pids.length; i += 200) { const r = await dc.getReplenishmentHints(order.hallId, pids.slice(i, i + 200), 90, signal); if (signal.aborted) return; for (const h of r.hints) map[h.productId] = h; } if (!signal.aborted) setHintsByProduct(map); }
      catch { if (!signal.aborted) setHintsByProduct({}); }
    })();
    return () => ac.abort();
  }, [isSales, order?.id, order?.hallId, order?.updatedAt, tick, p.httpOptions, p.scope]);

  const sections = useMemo(() => (order ? buildDetailMatrixSections(order.lines) : []), [order]), styleCount = useMemo(() => (order ? new Set(order.lines.map(l => l.productId)).size : 0), [order]);
  const riskSummary = useMemo(() => { if (isSales) return { press: 0, out: 0 }; let press = 0, out = 0; for (const h of Object.values(hintsByProduct)) { const c = classifyDispatchHint(h); if (c.kind === 'press') press++; else if (c.kind === 'out') out++; } return { press, out }; }, [isSales, hintsByProduct]);

  const handleWithdraw = async () => {
    if (!order || busyAction) return;
    setBusyAction(true); p.onWritingChange?.(true); addErpRetryWithdraw(p.accountId, { id: order.id, number: order.number }); p.onRetrySync?.();
    try { const r = await p.client.withdrawOrder(order.id); removeErpRetryWithdraw(p.accountId, order.id); p.onRetrySync?.(); setWithdrawConfirmOpen(false); p.onWritingChange?.(false); p.onMutated(); p.onWithdrawnToEdit(r.order); }
    catch (e) {
      if (e instanceof HttpQueryError && e.kind === 'unauthenticated') { p.denied(e); return; }
      if ((e instanceof ReplenishmentHttpError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429) || (e instanceof HttpQueryError && e.kind === 'forbidden')) { removeErpRetryWithdraw(p.accountId, order.id); p.onRetrySync?.(); setTick(v => v + 1); }
      setWithdrawConfirmOpen(false); setBanner({ tone: 'danger', text: e instanceof Error ? e.message : '撤回失败，可重试或返回列表点击重新恢复。' });
    } finally { setBusyAction(false); p.onWritingChange?.(false); }
  };
  const handleRevert = async () => {
    if (!order || busyAction) return;
    setBusyAction(true);
    try { await p.client.revertOrder(order.id, p.scope.signal, order.trackings.map(t => t.no), order.updatedAt); setRevertConfirmOpen(false); setBanner({ tone: 'success', text: `${order.number} 已退回待处理` }); p.onMutated(); setTick(v => v + 1); }
    catch (e) { setRevertConfirmOpen(false); setBanner({ tone: 'danger', text: e instanceof Error ? e.message : '退回失败，请刷新后重试' }); setTick(v => v + 1); }
    finally { setBusyAction(false); }
  };
  const handleGenTransfer = async (lines: readonly { readonly skuId: string; readonly quantity: number }[]) => {
    if (!order) return;
    p.onWritingChange?.(true);
    try {
      const sig = canonicalLineSig(lines), existing = transferKeyRef.current ?? loadTransferReqKey(p.accountId, order.id);
      let entry: PendingTransferDraftReq;
      if (existing) { if (existing.sig !== sig) { transferKeyRef.current = existing; setPendingTransfer(existing); throw new Error('上次生成调拨草稿尚未收到确认，已锁住上次填写的实配数量，请核对后点「重试确认原草稿」。'); } entry = existing; }
      else entry = { ownerAccountId: p.accountId, sig, key: p.newRequestKey(), lines: lines.map(l => ({ skuId: l.skuId, quantity: l.quantity })) };
      transferKeyRef.current = entry; setPendingTransfer(entry); saveTransferReqKey(p.accountId, order.id, entry);
      try { const res = await p.client.createTransfer(order.id, { requestKey: entry.key, lines: entry.lines }); transferKeyRef.current = null; setPendingTransfer(null); saveTransferReqKey(p.accountId, order.id, null); p.onWritingChange?.(false); p.onMutated(); p.onOpenTransfer(res.transferId); }
      catch (err) { if (err instanceof HttpQueryError && err.kind === 'unauthenticated') { p.denied(err); return; } if ((err instanceof ReplenishmentHttpError && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 408 && err.status !== 429) || (err instanceof HttpQueryError && err.kind === 'forbidden')) { transferKeyRef.current = null; setPendingTransfer(null); saveTransferReqKey(p.accountId, order.id, null); setTick(v => v + 1); } throw err; }
    } finally { p.onWritingChange?.(false); }
  };

  const isDone = order?.status === 'COMPLETED', countdown = order ? formatBufferCountdown(order.printReadyAt, nowMs) : { active: false, remainingMs: 0, shortText: '', longText: '' };
  const transferBlocked = Boolean(order && (order.canWithdraw || (order.printStatus === 'PENDING' && countdown.active)));
  const printStatusText = !order ? '—' : order.printStatus === 'PRINTED' ? `已打印（${formatBeijingTime(order.printedAt).slice(11)} · 第 ${order.printCount} 次）` : order.printClaimed ? '打印占用中' : countdown.active ? `缓冲中 · 剩 ${countdown.shortText}` : '待自动打印';

  return (
    <>
      <UiDrawer visible closeLabel="关闭补货单详情" sidePanelWidth={380} bodyClassName="td-drawer-body" onClose={() => (viewProduct ? setViewProduct(null) : p.onClose())}
        sidePanel={viewProduct ? <ReplenishProductSidePanelV2 target={viewProduct} productReader={p.productReader} scope={p.scope} denied={p.denied} onClose={() => setViewProduct(null)} /> : undefined}
        title={<div className="td-head-left"><span className="td-doc-no">{order ? order.number : '补货单详情'}</span>{order ? <UiStatusTag tone={isDone ? 'success' : 'warning'} label={isDone ? '已完成' : '待处理'} /> : null}{order && !isDone && countdown.active ? <UiStatusTag tone="info" label={`缓冲中 · ${countdown.shortText}`} /> : null}</div>}
        extra={order ? (isSales ? (order.canWithdraw ? <div className="td-head-actions"><UiButton status="danger" disabled={busyAction} onClick={() => setWithdrawConfirmOpen(true)}>撤回并重填</UiButton></div> : null) : (<div className="td-head-actions"><UiButton onClick={() => setPrintOpen(true)}>打印配货单</UiButton>{order.lines.length > 0 ? (order.linkedTransferDraftId ? <UiButton onClick={() => p.onOpenTransfer(order.linkedTransferDraftId!)}>打开调拨草稿 {order.linkedTransferDraftNumber ?? ''}</UiButton> : <UiButton disabled={transferBlocked} title={transferBlocked ? (countdown.active ? `缓冲期剩 ${countdown.longText}，结束后才可转调拨单，避免门店撤回冲突` : '缓冲期即将结束，正在核实状态') : undefined} onClick={() => setTransferOpen(true)}>{transferBlocked ? (countdown.active ? `缓冲中（${countdown.shortText}）` : '缓冲即将结束') : '一键转调拨单'}</UiButton>) : null}<span className="td-head-sep" aria-hidden="true" />{!isDone ? <UiButton type="primary" onClick={() => setShipOpen(true)}>填单号完成</UiButton> : (<><UiButton onClick={() => setShipOpen(true)}>修改单号</UiButton><UiButton status="danger" disabled={busyAction} onClick={() => setRevertConfirmOpen(true)}>退回待处理</UiButton></>)}</div>)) : null}
        footer={order ? <div className="td-footer"><div className="td-footer-left"><strong className="td-footer-total">{order.lines.length > 0 ? `共 ${styleCount} 款 · 合计 ${order.totalQuantity} 件` : '仅备注'}</strong></div></div> : null}
      >
        {loading && !order ? (
          <div className="rp-detail-skeleton" aria-busy="true" aria-label="正在读取补货单详情"><div className="rp-skel-grid">{Array.from({ length: 4 }, (_, i) => <div key={i}><span className="nj-skel-bar" style={{ width: 64, height: 12 }} /><span className="nj-skel-bar" style={{ width: '82%', height: 18, marginTop: 6 }} /></div>)}</div><div className="rp-skel-table">{Array.from({ length: 5 }, (_, i) => <span key={i} className="nj-skel-bar" style={{ width: `${75 + (i % 3) * 8}%`, height: 20 }} />)}</div></div>
        ) : error && !order ? (
          <div className="td-alerts"><UiAlertBar tone="danger" label="读取失败" actions={<UiButton onClick={() => setTick(v => v + 1)}>重试</UiButton>}>{error}</UiAlertBar></div>
        ) : order ? (
          <>
            <div className="td-doc-meta is-readonly">
              <div className="td-meta-grid-12">
                <div className="td-meta-field td-col-2"><span className="td-meta-label">单据日期</span><div className="td-ro-val nj-tabular">{order.businessDate}</div></div>
                <div className="td-meta-field td-col-2"><span className="td-meta-label">营业员</span><div className="td-ro-val">{order.authorName}</div></div>
                <div className="td-meta-field td-col-4"><span className="td-meta-label">申请营业厅</span><div className="td-ro-val" title={order.storeName}>{order.storeName}</div></div>
                <div className="td-meta-field td-col-4"><span className="td-meta-label">发货与物流</span><div className="rp-meta-value">{!isDone ? <span className="td-ro-val is-muted">待仓库发货</span> : !order.trackings.length ? <span>已完成（无单号 / 自送）</span> : <><span className="rp-meta-value--mono">{order.trackings[0]!.carrier} {order.trackings[0]!.no}</span>{order.trackings.length > 1 ? <span className="rp-pill rp-pill--muted">共{order.trackings.length}箱</span> : null}<UiCellLink onClick={() => setLogisticsOpen(true)}>查看物流</UiCellLink></>}</div></div>
                <div className="td-meta-field td-col-2"><span className="td-meta-label">提交时间</span><div className="td-ro-val nj-tabular">{formatBeijingTime(order.createdAt).slice(5)}</div></div>
                {!isSales ? <div className="td-meta-field td-col-2"><span className="td-meta-label">自动打印</span><div className="td-ro-val" title={printStatusText}>{printStatusText}</div></div> : null}
                {!isSales ? <div className="td-meta-field td-col-4"><span className="td-meta-label">关联调拨单</span><div className="td-ro-val">{order.linkedTransferDraftId ? <UiCellLink variant="number" onClick={() => p.onOpenTransfer(order.linkedTransferDraftId!)}>{order.linkedTransferDraftNumber || '查看调拨草稿'} →</UiCellLink> : <span className="td-ro-val is-muted">未生成</span>}</div></div> : null}
                <div className="td-meta-field td-col-12">
                  <span className="td-meta-label">备注</span>
                  <div className={order.note ? 'rp-note-inline rp-note-inline--highlight' : 'td-ro-val is-muted'}>{order.note || '无备注'}</div>
                </div>
              </div>
            </div>
            <div className="td-alerts">
              {banner ? <UiAlertBar tone={banner.tone} label={banner.tone === 'danger' ? '提示' : '通知'} onClose={() => setBanner(null)}>{banner.text}</UiAlertBar> : null}
              {isSales && !isDone && countdown.active ? <UiAlertBar tone="info" label="可撤回修改">缓冲期内可撤回修改（约剩 {countdown.longText}），过时后仓库将自动打单配货。</UiAlertBar> : null}
              {!isSales && (riskSummary.press > 0 || riskSummary.out > 0) ? <UiAlertBar tone={riskSummary.press > 0 ? 'danger' : 'success'} label="审单参考">{riskSummary.press > 0 ? `本单有 ${riskSummary.press} 款门店压货预警（近90天零动销）` : ''}{riskSummary.press > 0 && riskSummary.out > 0 ? '；' : ''}{riskSummary.out > 0 ? `${riskSummary.out} 款热销断货建议优先配货` : ''}，详见下方款号标记。</UiAlertBar> : null}
            </div>
            <div className="td-stage">
              <div className="td-matrix-pane">
                <div className="td-section-bar">
                  <div className="td-section-title">
                    <strong>补货明细</strong>
                    {sections.length > 0 ? <span className="td-section-sub">{sections.length} 个尺码组</span> : null}
                  </div>
                </div>
                <UiSizeMatrix sections={sections} editable={false} emptyText="本单无商品明细" {...(viewProduct ? { activeRowKey: viewProduct.rowKey } : {})} onViewProduct={row => setViewProduct(prev => (prev?.rowKey === row.key ? null : { rowKey: row.key, productId: row.productId, code: row.productCode, name: row.productName }))} {...(!isSales ? { renderProductExtra: row => { const h = hintsByProduct[row.productId]; if (!h) return null; const c = classifyDispatchHint(h); return <div className={`rp-hint-row rp-hint-row--${c.kind}`}><span className="rp-hint-tag">{c.badge}</span><span className="rp-hint-text">{c.text}</span></div>; } } : {})} />
              </div>
            </div>
          </>
        ) : null}
      </UiDrawer>
      <ReplenishShipModalV2 targets={shipOpen && order ? [order] : []} onClose={() => setShipOpen(false)} onConfirm={async (ids, tks, exp, expNos, expUpd) => { await p.client.shipOrders(ids, tks, exp, p.scope.signal, expNos, expUpd); setBanner({ tone: 'success', text: '发货信息已保存' }); p.onMutated(); setTick(v => v + 1); }} />
      <ReplenishPrintModalV2 order={printOpen && order ? order : null} client={p.client} onClose={() => setPrintOpen(false)} onPrinted={async (ord, ca) => { const r = await p.client.markPrinted(ord.id, undefined, 'confirm', ca); setBanner({ tone: 'success', text: `已确认 ${ord.number} 出纸并标记已打印` }); p.onMutated(); setTick(v => v + 1); return r; }} />
      <ReplenishLogisticsModalV2 order={logisticsOpen && order ? order : null} client={p.client} onClose={() => setLogisticsOpen(false)} onNotify={msg => setBanner({ tone: 'info', text: msg })} />
      <ReplenishTransferModalV2 order={transferOpen && order ? order : null} pendingLines={transferOpen ? (pendingTransfer?.lines ?? null) : null} onClose={() => setTransferOpen(false)} onGenerate={handleGenTransfer} />
      <ReplenishWithdrawConfirmModalV2 target={withdrawConfirmOpen && order ? { id: order.id, number: order.number, storeName: order.storeName } : null} busy={busyAction} onCancel={() => setWithdrawConfirmOpen(false)} onConfirm={() => void handleWithdraw()} />
      <ReplenishRevertConfirmModalV2 orderNumber={revertConfirmOpen && order ? order.number : null} busy={busyAction} onCancel={() => setRevertConfirmOpen(false)} onConfirm={() => void handleRevert()} />
    </>
  );
}
