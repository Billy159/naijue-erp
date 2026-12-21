import { useEffect, useMemo, useRef, useState } from 'react';
import { Message } from '@arco-design/web-react';
import type { ReplenishmentOrderDetailDto } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { ReplenishmentHttpError, type ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { formatBeijingTime } from '../../../replenishment/print-a4.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiActionMenu, UiAlertBar, UiButton, UiCellLink, UiDrawer, UiSizeMatrix, UiStatusTag } from '../../ui/index.ts';
import { addErpRetryWithdraw, buildDetailMatrixSections, collectDetailTransferRefs, formatBufferCountdown, removeErpRetryWithdraw, type ReplenishRoleCapabilities } from './model.ts';
import { ReplenishDeleteConfirmModalV2, ReplenishLogisticsModalV2, ReplenishPrintModalV2, ReplenishRevertConfirmModalV2, ReplenishShipModalV2, ReplenishWithdrawConfirmModalV2 } from './ReplenishModalsV2.tsx';
import { ReplenishProductSidePanelV2, type ReplenishViewedProductTarget } from './ReplenishProductSidePanelV2.tsx';

function ReplenishDetailSkeletonV2() {
  return (
    <div className="td-skel-root" role="status" aria-label="正在读取补货单详情" aria-busy="true">
      <div className="td-doc-meta">
        <div className="td-meta-grid-12">
          <div className="td-meta-field td-col-2">
            <span className="nj-skel-bar" style={{ width: 54, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '85%', height: 22 }} />
          </div>
          <div className="td-meta-field td-col-2">
            <span className="nj-skel-bar" style={{ width: 46, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '72%', height: 22 }} />
          </div>
          <div className="td-meta-field td-col-4">
            <span className="nj-skel-bar" style={{ width: 68, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '78%', height: 22 }} />
          </div>
          <div className="td-meta-field td-col-4">
            <span className="nj-skel-bar" style={{ width: 68, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '82%', height: 22 }} />
          </div>
          <div className="td-meta-field td-col-12">
            <span className="nj-skel-bar" style={{ width: 32, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '56%', height: 22 }} />
          </div>
        </div>
      </div>

      <div className="td-section-bar">
        <div className="td-section-title">
          <span className="nj-skel-bar" style={{ width: 68, height: 18 }} />
          <span className="nj-skel-bar" style={{ width: 56, height: 14 }} />
        </div>
      </div>

      <div className="td-skel-table">
        <div className="td-skel-thead">
          <span className="nj-skel-bar" style={{ width: 92, height: 13 }} />
          <span className="nj-skel-bar" style={{ width: 34, height: 13 }} />
          <span className="nj-skel-bar" style={{ width: 34, height: 13 }} />
          {Array.from({ length: 7 }, (_, i) => (
            <span key={i} className="nj-skel-bar" style={{ width: '64%', height: 13, margin: '0 auto' }} />
          ))}
          <span className="nj-skel-bar" style={{ width: 28, height: 13, margin: '0 auto' }} />
          <span className="nj-skel-bar" style={{ width: 36, height: 13, margin: '0 auto' }} />
        </div>
        {Array.from({ length: 5 }, (_, rowIdx) => (
          <div key={rowIdx} className="td-skel-tr">
            <span className="nj-skel-bar" style={{ width: `${68 + (rowIdx % 3) * 8}%`, height: 16 }} />
            <span className="nj-skel-bar" style={{ width: 42, height: 15 }} />
            <span className="nj-skel-bar" style={{ width: 34, height: 15 }} />
            {Array.from({ length: 7 }, (_, cIdx) => (
              <span key={cIdx} className="nj-skel-bar" style={{ width: '48%', height: 15, margin: '0 auto' }} />
            ))}
            <span className="nj-skel-bar" style={{ width: 28, height: 15, margin: '0 auto' }} />
            <span className="nj-skel-bar" style={{ width: 34, height: 15, margin: '0 auto' }} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function ReplenishDetailDrawerV2(p: {
  orderId: string;
  accountId: string;
  caps: ReplenishRoleCapabilities;
  scope: ReadScope;
  client: ReplenishmentHttpClient;
  productReader: ProductReadOnlyReader;
  onWritingChange?: (writing: boolean) => void;
  onClose: () => void;
  onMutated: () => void;
  onRetrySync?: () => void;
  onWithdrawnToEdit: (order: ReplenishmentOrderDetailDto) => void;
  denied: (error: HttpQueryError) => void;
}) {
  const isSales = p.caps.isSalesperson;
  const [order, setOrder] = useState<ReplenishmentOrderDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [tick, setTick] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [viewProduct, setViewProduct] = useState<ReplenishViewedProductTarget | null>(null);
  const [shipOpen, setShipOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [logisticsOpen, setLogisticsOpen] = useState(false);
  const [withdrawConfirmOpen, setWithdrawConfirmOpen] = useState(false);
  const [revertConfirmOpen, setRevertConfirmOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const clockSkewRetriesRef = useRef(0);

  useEffect(() => {
    setError('');
    setLoading(true);
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    void p.client.getDetail(p.orderId, signal).then(
      r => {
        if (!signal.aborted) {
          setOrder(r.order);
          setNowMs(Date.now());
          setLoading(false);
        }
      },
      err => {
        if (signal.aborted) return;
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
        else {
          setError(err instanceof Error ? err.message : '补货单详情读取失败');
          setLoading(false);
        }
      },
    );
    return () => ctrl.abort();
  }, [p.orderId, p.scope, tick, p.client, p.denied]);

  const needsCountdown = Boolean(order && order.status === 'PENDING' && order.printStatus === 'PENDING' && (order.canWithdraw || Date.parse(order.printReadyAt) > nowMs));
  useEffect(() => {
    if (!needsCountdown || !order) return;
    const iv = window.setInterval(() => setNowMs(Date.now()), 1000);
    const waitMs = Date.parse(order.printReadyAt) - Date.now() + 800;
    let rt: number | undefined;
    if (waitMs > 0 && waitMs < 3_600_000) {
      clockSkewRetriesRef.current = 0;
      rt = window.setTimeout(() => setTick(v => v + 1), waitMs);
    } else if (waitMs <= 0 && order.canWithdraw && clockSkewRetriesRef.current < 6) {
      clockSkewRetriesRef.current++;
      rt = window.setTimeout(() => setTick(v => v + 1), 1500);
    }
    return () => {
      window.clearInterval(iv);
      if (rt !== undefined) window.clearTimeout(rt);
    };
  }, [needsCountdown, order?.id, order?.printReadyAt, order?.canWithdraw, tick]);

  const sections = useMemo(() => (order ? buildDetailMatrixSections(order.lines, !isSales) : []), [order, isSales]);
  const transferRefs = useMemo(() => (order && !isSales ? collectDetailTransferRefs(order.lines) : []), [order, isSales]);
  const styleCount = useMemo(() => (order ? new Set(order.lines.map(l => l.productId)).size : 0), [order]);

  const handleWithdraw = async () => {
    if (!order || busyAction) return;
    setBusyAction(true);
    setActionError('');
    p.onWritingChange?.(true);
    addErpRetryWithdraw(p.accountId, { id: order.id, number: order.number });
    p.onRetrySync?.();
    try {
      const r = await p.client.withdrawOrder(order.id);
      removeErpRetryWithdraw(p.accountId, order.id);
      p.onRetrySync?.();
      setWithdrawConfirmOpen(false);
      p.onWritingChange?.(false);
      p.onMutated();
      p.onWithdrawnToEdit(r.order);
    } catch (e) {
      if (e instanceof HttpQueryError && e.kind === 'unauthenticated') {
        p.denied(e);
        return;
      }
      if ((e instanceof ReplenishmentHttpError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429) || (e instanceof HttpQueryError && e.kind === 'forbidden')) {
        removeErpRetryWithdraw(p.accountId, order.id);
        p.onRetrySync?.();
        setTick(v => v + 1);
      }
      setWithdrawConfirmOpen(false);
      setActionError(e instanceof Error ? e.message : '撤回失败，可重试或返回列表点击重新恢复。');
    } finally {
      setBusyAction(false);
      p.onWritingChange?.(false);
    }
  };

  const handleRevert = async () => {
    if (!order || busyAction) return;
    setBusyAction(true);
    setActionError('');
    try {
      await p.client.revertOrder(order.id, p.scope.signal, order.trackings.map(t => t.no), order.updatedAt);
      setRevertConfirmOpen(false);
      Message.success(`${order.number} 已退回待处理`);
      p.onMutated();
      setTick(v => v + 1);
    } catch (e) {
      if (e instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(e.kind)) {
        setRevertConfirmOpen(false);
        p.denied(e);
        return;
      }
      setRevertConfirmOpen(false);
      setActionError(e instanceof Error ? e.message : '退回失败，请刷新后重试');
      setTick(v => v + 1);
    } finally {
      setBusyAction(false);
    }
  };

  const handleDelete = async () => {
    if (!order || busyAction) return;
    setBusyAction(true); setActionError(''); p.onWritingChange?.(true);
    try {
      const r = await p.client.deleteOrder(order.id, p.scope.signal);
      setDeleteConfirmOpen(false); p.onWritingChange?.(false); Message.success(`补货单 ${r.deleted.number} 已删除`); p.onMutated(); p.onClose();
    } catch (e) {
      setDeleteConfirmOpen(false);
      if (e instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(e.kind)) { p.denied(e); return; }
      setActionError(e instanceof Error ? e.message : '删除失败，请刷新后重试。');
    } finally { setBusyAction(false); p.onWritingChange?.(false); }
  };

  const isDone = order?.status === 'COMPLETED';
  const countdown = order ? formatBufferCountdown(order.printReadyAt, nowMs) : { active: false, remainingMs: 0, shortText: '', longText: '' };
  const canWithdraw = Boolean(order?.canWithdraw && countdown.active);
  const hasAlerts = actionError || (isSales && canWithdraw);

  return (
    <>
      <UiDrawer
        visible
        closeLabel="关闭补货单详情"
        sidePanelWidth={380}
        bodyClassName="td-drawer-body"
        onClose={() => (viewProduct ? setViewProduct(null) : p.onClose())}
        sidePanel={viewProduct ? <ReplenishProductSidePanelV2 target={viewProduct} productReader={p.productReader} scope={p.scope} denied={p.denied} onClose={() => setViewProduct(null)} /> : undefined}
        title={(
          <div className="td-head-left">
            <span className="td-doc-no">{order ? order.number : '补货单详情'}</span>
            {order ? (
              isDone ? <UiStatusTag tone="success" label="已完成" />
                : order.printStatus === 'PENDING' && countdown.active ? <UiStatusTag tone="info" label={`可撤回 · 剩 ${countdown.shortText}`} />
                  : <UiStatusTag tone="warning" label="待处理" />
            ) : null}
          </div>
        )}
        extra={order ? (
          isSales ? (
            canWithdraw ? (
              <div className="td-head-actions">
                <UiButton status="danger" disabled={busyAction} onClick={() => setWithdrawConfirmOpen(true)}>撤回并重填</UiButton>
              </div>
            ) : null
          ) : (
            <div className="td-head-actions">
              <UiButton onClick={() => setPrintOpen(true)}>打印配货单</UiButton>
              <UiActionMenu label="更多" buttonType="secondary" disabled={busyAction} items={isDone ? [{ key: 'revert', label: '退回待处理', danger: true }] : [{ key: 'delete', label: '删除补货单', danger: true }]} onSelect={key => { if (key === 'revert') setRevertConfirmOpen(true); else if (key === 'delete') setDeleteConfirmOpen(true); }} />
              <span className="td-head-sep" aria-hidden="true" />
              {!isDone ? (
                <UiButton type="primary" onClick={() => setShipOpen(true)}>填单号完成</UiButton>
              ) : (
                <UiButton onClick={() => setShipOpen(true)}>修改单号</UiButton>
              )}
            </div>
          )
        ) : null}
        footer={order ? (
          <div className="td-footer">
            <div className="td-footer-left">
              <strong className="td-footer-total">{order.lines.length > 0 ? `共 ${styleCount} 款 · 合计 ${order.totalQuantity} 件` : '仅备注'}</strong>
            </div>
            {!isSales ? (
              <div className="td-footer-right">
                <span className="td-kbd-hint">{order.printStatus === 'PRINTED' ? `已打印 ${order.printCount} 次` : order.printClaimed ? '正在打印中' : '未打印'}</span>
              </div>
            ) : null}
          </div>
        ) : null}
      >
        {loading && !order ? (
          <ReplenishDetailSkeletonV2 />
        ) : error && !order ? (
          <div className="td-alerts">
            <UiAlertBar tone="danger" label="读取失败" actions={<UiButton onClick={() => setTick(v => v + 1)}>重试</UiButton>}>
              {error}
            </UiAlertBar>
          </div>
        ) : order ? (
          <>
            <div className="td-doc-meta is-readonly">
              <div className="td-meta-grid-12">
                <div className="td-meta-field td-col-3">
                  <span className="td-meta-label">创建时间</span>
                  <div className="td-ro-val nj-tabular">{formatBeijingTime(order.createdAt)}</div>
                </div>
                <div className="td-meta-field td-col-2">
                  <span className="td-meta-label">营业员</span>
                  <div className="td-ro-val">{order.authorName}</div>
                </div>
                <div className="td-meta-field td-col-3">
                  <span className="td-meta-label">申请营业厅</span>
                  <div className="td-ro-val" title={order.storeName}>{order.storeName}</div>
                </div>
                <div className="td-meta-field td-col-4">
                  <span className="td-meta-label">发货与物流</span>
                  <div className="rp-meta-value">
                    {!isDone ? (
                      <span className="td-ro-val is-muted">待仓库发货</span>
                    ) : !order.trackings.length ? (
                      <span className="td-ro-val">已完成（无单号 / 自送）</span>
                    ) : (
                      <UiCellLink variant="number" onClick={() => setLogisticsOpen(true)}>
                        {order.trackings[0]!.carrier} {order.trackings[0]!.no}{order.trackings.length > 1 ? ` 等${order.trackings.length}箱` : ''}
                      </UiCellLink>
                    )}
                  </div>
                </div>
                <div className="td-meta-field td-col-12">
                  <span className="td-meta-label">备注</span>
                  <div className={order.note ? 'td-ro-val rp-note-val' : 'td-ro-val is-muted'}>{order.note || '无备注'}</div>
                </div>
              </div>
            </div>
            {hasAlerts || transferRefs.length > 0 ? (
              <div className="td-alerts">
                {actionError ? <UiAlertBar tone="danger" label="提示" onClose={() => setActionError('')}>{actionError}</UiAlertBar> : null}
                {isSales && canWithdraw ? (
                  <UiAlertBar tone="info" label="可撤回修改">
                    还剩 {countdown.longText} 可撤回重填。
                  </UiAlertBar>
                ) : null}
                {!isSales && transferRefs.length > 0 ? (
                  <UiAlertBar tone="info" label="外厅调货">
                    本单有 {transferRefs.length} 个尺码多立方总仓余量不足（下方矩阵已高亮标出），可在明细下方直接查看有货外厅。
                  </UiAlertBar>
                ) : null}
              </div>
            ) : null}
            <div className="td-stage">
              <div className="td-matrix-pane">
                <div className="td-section-bar">
                  <div className="td-section-title">
                    <strong>补货明细</strong>
                    {sections.length > 0 ? <span className="td-section-sub">{sections.length} 个尺码组</span> : null}
                  </div>
                </div>
                <UiSizeMatrix
                  sections={sections}
                  editable={false}
                  emptyText="本单无商品明细"
                  {...(viewProduct ? { activeRowKey: viewProduct.rowKey } : {})}
                  onViewProduct={row => setViewProduct(prev => (prev?.rowKey === row.key ? null : { rowKey: row.key, productId: row.productId, code: row.productCode, name: row.productName }))}
                />
                {!isSales && transferRefs.length > 0 ? (
                  <div className="rp-transfer-ref">
                    <div className="rp-transfer-ref-head">
                      <strong>外厅调货参考（仅列出总仓不足项，不含已停用营业厅）</strong>
                      <span>共 {transferRefs.length} 项</span>
                    </div>
                    <div className="rp-transfer-ref-body">
                      {transferRefs.map(ref => (
                        <div key={ref.key} className="rp-transfer-ref-row">
                          <div className="rp-transfer-ref-meta">
                            <strong className="rp-transfer-ref-code">{ref.productCode}</strong>
                            <span>{ref.productName} · {ref.colorLabel} · <strong>{ref.sizeName}</strong></span>
                            <span className={ref.insufficient ? 'rp-transfer-ref-summary is-danger' : 'rp-transfer-ref-summary'}>
                              要 {ref.quantity} 件（总仓 {ref.sourceStock}，外厅 {ref.otherStock} 件{ref.otherStoreCount > 0 ? ` / ${ref.otherStoreCount} 家店` : ''}）
                            </span>
                          </div>
                          <div className="rp-transfer-ref-stores">
                            {ref.otherStores.length > 0 ? ref.otherStores.map(st => (
                              <span key={st.warehouseName} className="rp-transfer-store-chip" title={st.warehouseName}>
                                {st.shortName} <strong>{st.quantity}</strong>
                              </span>
                            )) : <span className="rp-transfer-ref-empty">暂无外厅正库存</span>}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </>
        ) : null}
      </UiDrawer>
      <ReplenishShipModalV2
        targets={shipOpen && order ? [order] : []}
        onClose={() => setShipOpen(false)}
        denied={p.denied}
        onConfirm={async (ids, tks, exp, expNos, expUpd) => {
          await p.client.shipOrders(ids, tks, exp, p.scope.signal, expNos, expUpd);
          Message.success('发货信息已保存');
          p.onMutated();
          setTick(v => v + 1);
        }}
      />
      <ReplenishPrintModalV2
        order={printOpen && order ? order : null}
        client={p.client}
        onClose={() => setPrintOpen(false)}
        denied={p.denied}
        onPrinted={async (ord, ca) => p.client.markPrinted(ord.id, undefined, 'confirm', ca)}
        onBatchDone={() => {
          setPrintOpen(false);
          p.onMutated();
          setTick(v => v + 1);
        }}
      />
      <ReplenishLogisticsModalV2
        order={logisticsOpen && order ? order : null}
        client={p.client}
        onClose={() => setLogisticsOpen(false)}
        onNotify={msg => Message.info(msg)}
        denied={p.denied}
      />
      <ReplenishWithdrawConfirmModalV2
        target={withdrawConfirmOpen && order ? { id: order.id, number: order.number, storeName: order.storeName } : null}
        busy={busyAction}
        onCancel={() => setWithdrawConfirmOpen(false)}
        onConfirm={() => void handleWithdraw()}
      />
      <ReplenishRevertConfirmModalV2 orderNumber={revertConfirmOpen && order ? order.number : null} busy={busyAction} onCancel={() => setRevertConfirmOpen(false)} onConfirm={() => void handleRevert()} />
      <ReplenishDeleteConfirmModalV2 target={deleteConfirmOpen && order ? { number: order.number, storeName: order.storeName } : null} busy={busyAction} onCancel={() => setDeleteConfirmOpen(false)} onConfirm={() => void handleDelete()} />
    </>
  );
}
