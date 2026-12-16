import { useEffect, useMemo, useRef, useState } from 'react';
import { Tag, Timeline } from '@arco-design/web-react';
import type { ReplenishmentConfigDto, ReplenishmentOrderDetailDto, ReplenishmentOrderSummaryDto, ReplenishmentTrackingResultDto } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import { ReplenishmentHttpError, type ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { buildReplenishmentA4PrintHtml, buildReplenishmentMatrixGroups, buildWindowsAutoPrintAgentBat, formatBeijingTime, openReplenishmentPrintWindow } from '../../../replenishment/print-a4.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiFilterInput, UiModal, UiSelect, UiSizeMatrix, UiStatusTag, type UiSizeMatrixSection } from '../../ui/index.ts';
import { inferCourierLabel } from './model.ts';
import { downloadQrPng, encodeQrMatrix } from './qr-code.ts';

const BUFFER_CHOICES = [{ value: '10', label: '10 分钟（默认）' }, { value: '5', label: '5 分钟' }, { value: '2', label: '2 分钟' }, { value: '0', label: '不可撤回，立即打印' }];
const TIME_OPTS = Array.from({ length: 36 }, (_, i) => `${String(Math.floor((360 + i * 30) / 60)).padStart(2, '0')}:${String((360 + i * 30) % 60).padStart(2, '0')}`);

function handleModalDenied(e: unknown, p: { readonly onClose: () => void; readonly denied?: (error: HttpQueryError) => void }, onReset?: () => void): boolean {
  if (!(e instanceof HttpQueryError) || (e.kind !== 'unauthenticated' && e.kind !== 'forbidden')) return false;
  onReset?.();
  p.onClose();
  p.denied?.(e);
  return true;
}

function OfflineQrSvg({ text }: { readonly text: string }) {
  const pathData = useMemo(() => {
    try {
      const qr = encodeQrMatrix(text);
      const qz = 3;
      const total = qr.size + qz * 2;
      const parts: string[] = [];
      for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) if (qr.modules[r * qr.size + c]) parts.push(`M${c + qz},${r + qz}h1v1h-1z`);
      return { total, d: parts.join('') };
    } catch {
      return null;
    }
  }, [text]);
  return pathData ? (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${pathData.total} ${pathData.total}`} shapeRendering="crispEdges" role="img" aria-label="微信免登录补货表二维码">
      <rect width={pathData.total} height={pathData.total} fill="var(--nj-color-surface)" />
      <path d={pathData.d} fill="var(--nj-color-text)" />
    </svg>
  ) : null;
}

export function ReplenishWithdrawConfirmModalV2(p: { target: { readonly id: string; readonly number: string; readonly storeName?: string } | null; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <UiModal visible={p.target !== null} title="撤回补货单" width={420} maskClosable={!p.busy} escToExit={!p.busy} onCancel={() => { if (!p.busy) p.onCancel(); }} footer={<><UiButton disabled={p.busy} onClick={p.onCancel}>先不撤回</UiButton><UiButton type="primary" status="danger" loading={p.busy} onClick={p.onConfirm}>确认撤回并重填</UiButton></>}>
      <p className="rp-modal-copy">确定撤回补货单 <strong>{p.target?.number}</strong>{p.target?.storeName ? `（${p.target.storeName}）` : ''} 吗？撤回后原单将被删除，已填货品与备注会自动带回新建表单供你修改重提。</p>
    </UiModal>
  );
}

export function ReplenishRevertConfirmModalV2(p: { orderNumber: string | null; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <UiModal visible={p.orderNumber !== null} title="退回待处理" width={420} maskClosable={!p.busy} escToExit={!p.busy} onCancel={() => { if (!p.busy) p.onCancel(); }} footer={<><UiButton disabled={p.busy} onClick={p.onCancel}>取消</UiButton><UiButton type="primary" status="danger" loading={p.busy} onClick={p.onConfirm}>确认退回</UiButton></>}>
      <p className="rp-modal-copy">确定将 <strong>{p.orderNumber}</strong> 退回「待处理」状态吗？退回后将清空已登记的物流单号，需重新发货完成。</p>
    </UiModal>
  );
}

export function ReplenishDeleteConfirmModalV2(p: { target: { readonly number: string; readonly storeName?: string; readonly linkedTransferNumber?: string | null } | null; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <UiModal visible={p.target !== null} title="确认删除补货单" width={420} maskClosable={!p.busy} escToExit={!p.busy} onCancel={() => { if (!p.busy) p.onCancel(); }} footer={<><UiButton disabled={p.busy} onClick={p.onCancel}>取消</UiButton><UiButton type="primary" status="danger" loading={p.busy} onClick={p.onConfirm}>确认删除</UiButton></>}>
      <p className="rp-modal-copy">{p.target?.linkedTransferNumber ? <>该补货单已关联调拨单 <strong>{p.target.linkedTransferNumber}</strong>，删除补货单不会删除该调拨单。删除后 <strong>{p.target.number}</strong> 将从列表和打印队列中移除且不可恢复，确认继续吗？</> : <>删除后 <strong>{p.target?.number}</strong>{p.target?.storeName ? `（${p.target.storeName}）` : ''} 将从列表和打印队列中移除且不可恢复，确认继续吗？</>}</p>
    </UiModal>
  );
}

export function ReplenishPrintModalV2(p: {
  order: ReplenishmentOrderDetailDto | null;
  client: ReplenishmentHttpClient;
  onClose: () => void;
  onPrinted: (order: ReplenishmentOrderDetailDto, claimedAt: string) => Promise<{ readonly printCount: number; readonly printedAt: string }>;
  denied?: (error: HttpQueryError) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [live, setLive] = useState<ReplenishmentOrderDetailDto | null>(null);
  const [claimedAt, setClaimedAt] = useState<string | null>(null);
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState(false);
  const claimedRef = useRef<{ orderId: string; claimedAt: string } | null>(null);
  const mountedRef = useRef(true);
  const confirmingRef = useRef(false);

  useEffect(() => {
    const prev = claimedRef.current;
    if (prev && prev.orderId !== p.order?.id && !confirmingRef.current) {
      claimedRef.current = null;
      void p.client.markPrinted(prev.orderId, undefined, 'release', prev.claimedAt).catch(() => {});
    }
    setErr('');
    setLive(p.order);
    setClaimedAt(null);
    setConfirmLeaveOpen(false);
  }, [p.order?.id, p.client]);

  useEffect(() => {
    mountedRef.current = true;
    const onPageHide = () => {
      const a = claimedRef.current;
      if (a && !confirmingRef.current) {
        claimedRef.current = null;
        if (mountedRef.current) setClaimedAt(null);
        void p.client.markPrinted(a.orderId, undefined, 'release', a.claimedAt, true).catch(() => {});
      }
    };
    const onPageShow = (ev: PageTransitionEvent) => {
      if (ev.persisted && mountedRef.current) {
        claimedRef.current = null;
        setClaimedAt(null);
      }
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      onPageHide();
    };
  }, [p.client]);

  useEffect(() => {
    if (!claimedAt || !live?.id) return;
    const oid = live.id;
    const lease = claimedAt;
    const iv = window.setInterval(() => {
      if (confirmingRef.current || claimedRef.current?.claimedAt !== lease) return;
      void p.client.markPrinted(oid, undefined, 'claim', lease).catch(e => {
        if (!mountedRef.current || confirmingRef.current || claimedRef.current?.claimedAt !== lease) return;
        if (handleModalDenied(e, p, () => { claimedRef.current = null; setClaimedAt(null); })) return;
        const msg = e instanceof Error ? e.message : '';
        if (msg.includes('PRINT_BUSY') || msg.includes('占用') || msg.includes('撤回')) {
          claimedRef.current = null; setClaimedAt(null);
          setErr('打印占用已超时或被其他任务接管，请核对是否已出纸后重新操作。');
        }
      });
    }, 45_000);
    return () => window.clearInterval(iv);
  }, [claimedAt, live?.id, p.client]);

  if (!live) return null;
  const order = live;
  const html = buildReplenishmentA4PrintHtml({ ...order, printCount: order.printCount + 1, printedAt: new Date().toISOString() });

  const forceClose = () => {
    if (busy) return;
    const a = claimedRef.current;
    claimedRef.current = null;
    if (a) void p.client.markPrinted(a.orderId, undefined, 'release', a.claimedAt).catch(() => {});
    setClaimedAt(null);
    setConfirmLeaveOpen(false);
    p.onClose();
  };
  const requestClose = () => {
    if (busy) return;
    if (claimedRef.current) {
      setConfirmLeaveOpen(true);
      return;
    }
    forceClose();
  };

  const triggerPrint = async () => {
    if (claimedRef.current?.orderId === order.id) return;
    setBusy(true);
    setErr('');
    const prevLease = claimedRef.current?.orderId === order.id ? claimedRef.current.claimedAt : undefined;
    let newlyAcquiredLease: string | null = null;
    let renewed = false;
    try {
      const c = await p.client.markPrinted(order.id, undefined, 'claim', prevLease);
      newlyAcquiredLease = c.claimedAt ?? null;
      renewed = Boolean(prevLease && newlyAcquiredLease === prevLease);
      if (!mountedRef.current) {
        if (newlyAcquiredLease) void p.client.markPrinted(order.id, undefined, 'release', newlyAcquiredLease).catch(() => {});
        return;
      }
      claimedRef.current = newlyAcquiredLease ? { orderId: order.id, claimedAt: newlyAcquiredLease } : null;
      if (renewed) setClaimedAt(newlyAcquiredLease);
      const fresh = (await p.client.getDetail(order.id)).order;
      if (!mountedRef.current) {
        if (newlyAcquiredLease) void p.client.markPrinted(order.id, undefined, 'release', newlyAcquiredLease).catch(() => {});
        claimedRef.current = null;
        return;
      }
      setLive(fresh);
      setClaimedAt(newlyAcquiredLease);
      openReplenishmentPrintWindow({ ...fresh, printCount: fresh.printCount + 1, printedAt: new Date().toISOString() });
    } catch (e) {
      if (newlyAcquiredLease && !renewed) {
        if (claimedRef.current?.claimedAt === newlyAcquiredLease) claimedRef.current = null;
        if (mountedRef.current) setClaimedAt(null);
        void p.client.markPrinted(order.id, undefined, 'release', newlyAcquiredLease).catch(() => {});
      } else if (!newlyAcquiredLease && e instanceof ReplenishmentHttpError && e.status === 409) {
        claimedRef.current = null;
        if (mountedRef.current) setClaimedAt(null);
      }
      if (handleModalDenied(e, p, () => { claimedRef.current = null; if (mountedRef.current) setClaimedAt(null); })) return;
      if (mountedRef.current) setErr(e instanceof Error ? e.message : '补货单已被撤回或自动打印正在出纸中，请稍候。');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const markDone = async () => {
    if (!claimedAt) return;
    setBusy(true);
    setErr('');
    confirmingRef.current = true;
    try {
      const res = await p.onPrinted(order, claimedAt);
      claimedRef.current = null;
      if (mountedRef.current) {
        setClaimedAt(null);
        setLive({ ...order, printStatus: 'PRINTED', printCount: res.printCount, printedAt: res.printedAt });
      }
    } catch (e) {
      if (handleModalDenied(e, p, () => { claimedRef.current = null; if (mountedRef.current) setClaimedAt(null); })) return;
      if (e instanceof ReplenishmentHttpError && e.status === 409) { claimedRef.current = null; if (mountedRef.current) setClaimedAt(null); }
      if (mountedRef.current) setErr(e instanceof Error ? e.message : '补货单已被撤回或无法标记打印。');
    } finally {
      confirmingRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <>
      <UiModal
        visible
        title={`配货单打印预览 · ${order.number}（${order.storeName}）`}
        width={900}
        maskClosable={!busy && !claimedAt}
        escToExit={!busy}
        onCancel={requestClose}
        footer={(
          <div className="rp-modal-footer-split">
            <span className="rp-footer-hint">仅点「确认已出纸」才标记已打印；未确认直接关闭将释放占用，继续交由仓库自动打印。</span>
            <div className="rp-modal-footer-actions">
              <UiButton disabled={busy} onClick={requestClose}>{claimedAt ? '取消并关闭' : '关闭'}</UiButton>
              <UiButton type={claimedAt ? 'primary' : 'secondary'} disabled={!claimedAt} loading={busy} onClick={() => void markDone()}>确认已出纸</UiButton>
              <UiButton type={claimedAt ? 'secondary' : 'primary'} disabled={Boolean(claimedAt)} loading={busy} onClick={() => void triggerPrint()}>打印</UiButton>
            </div>
          </div>
        )}
      >
        <div className="rp-modal-stack">
          {err ? <UiAlertBar tone="danger" label="打印提示">{err}</UiAlertBar> : null}
          {claimedAt ? <UiAlertBar tone="info" label="已占位">已暂停该单自动打印以防重打。请确认打印机实际出纸后点击「确认已出纸」。</UiAlertBar> : null}
          <iframe title="杰威亚服饰补货配货单打印预览" srcDoc={html} className="rp-print-frame" />
        </div>
      </UiModal>
      <UiModal
        visible={confirmLeaveOpen}
        title="尚未确认是否已出纸"
        width={420}
        onCancel={() => setConfirmLeaveOpen(false)}
        footer={(
          <>
            <UiButton onClick={() => setConfirmLeaveOpen(false)}>留下来确认</UiButton>
            <UiButton type="primary" status="warning" onClick={forceClose}>未出纸，释放并关闭</UiButton>
          </>
        )}
      >
        <p className="rp-modal-copy">
          你已点击「打印」但尚未点击「确认已出纸」。直接关闭将释放本次打印占用，仓库自动打印守护可能会再次出纸；确认尚未出纸再关闭吗？
        </p>
      </UiModal>
    </>
  );
}

export function ReplenishShipModalV2(p: {
  targets: readonly ReplenishmentOrderSummaryDto[];
  onClose: () => void;
  onConfirm: (
    orderIds: readonly string[],
    trackings: readonly string[],
    expectedStatus: 'PENDING' | 'COMPLETED',
    expectedTrackingNos?: readonly string[],
    expectedUpdatedAtById?: Readonly<Record<string, string>>,
  ) => Promise<void>;
  denied?: (error: HttpQueryError) => void;
}) {
  const isEdit = p.targets.length === 1 && p.targets[0]!.status === 'COMPLETED';
  const snapUpd = (list: readonly ReplenishmentOrderSummaryDto[]): Record<string, string> => Object.fromEntries(list.flatMap(t => (t.updatedAt ? [[t.id, t.updatedAt]] : [])));
  const [tags, setTags] = useState<string[]>(() => (isEdit ? p.targets[0]!.trackings.map(t => t.no) : []));
  const initialNosRef = useRef<readonly string[]>(isEdit ? p.targets[0]!.trackings.map(t => t.no) : []);
  const initialUpdRef = useRef<Record<string, string>>(snapUpd(p.targets));
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const inputWrapRef = useRef<HTMLDivElement | null>(null);
  const targetKey = p.targets.map(t => `${t.id}:${t.status}:${t.updatedAt ?? ''}`).join(',');

  useEffect(() => {
    if (p.targets.length) {
      const init = isEdit ? p.targets[0]!.trackings.map(t => t.no) : [];
      initialNosRef.current = init;
      initialUpdRef.current = snapUpd(p.targets);
      setTags(init);
      setInput('');
      setErr('');
      window.setTimeout(() => inputWrapRef.current?.querySelector('input')?.focus(), 60);
    }
  }, [targetKey]);

  if (!p.targets.length) return null;
  const ids = p.targets.map(t => t.id);
  const hasBufferOrder = p.targets.some(t => t.canWithdraw);

  const commit = async (list: readonly string[]) => {
    setBusy(true);
    setErr('');
    try {
      await p.onConfirm(ids, list, isEdit ? 'COMPLETED' : 'PENDING', isEdit ? initialNosRef.current : undefined, initialUpdRef.current);
      p.onClose();
    } catch (e) {
      if (handleModalDenied(e, p)) return;
      setErr(e instanceof Error ? e.message : '保存发货信息失败，已保留你刚扫入的单号，请核对后重试。');
    } finally {
      setBusy(false);
    }
  };
  const addTag = (raw: string) => {
    const v = raw.trim().toUpperCase();
    if (!v || tags.includes(v)) return tags;
    const n = [...tags, v];
    setTags(n);
    return n;
  };
  const onEnter = () => {
    const v = input.trim().toUpperCase();
    if (!v) {
      if (tags.length && !busy) void commit(tags);
      return;
    }
    addTag(v);
    setInput('');
  };
  const onSave = () => {
    const list = input.trim() ? addTag(input) : tags;
    setInput('');
    if (list.length) void commit(list);
  };

  return (
    <UiModal
      visible
      title={p.targets.length > 1 ? `批量合箱填单号（共 ${p.targets.length} 单）` : isEdit ? '修改物流单号' : '填单号完成'}
      width={520}
      maskClosable={!busy}
      escToExit={!busy}
      onCancel={() => { if (!busy) p.onClose(); }}
      footer={(
        <div className="rp-modal-footer-split">
          <UiButton disabled={busy} onClick={() => void commit([])}>无单号直接完成</UiButton>
          <div className="rp-modal-footer-actions">
            <UiButton disabled={busy} onClick={p.onClose}>取消</UiButton>
            <UiButton type="primary" loading={busy} disabled={!tags.length && !input.trim()} onClick={onSave}>
              {isEdit ? '保存单号' : '保存并完成'}
            </UiButton>
          </div>
        </div>
      )}
    >
      <div className="rp-modal-stack">
        {err ? <UiAlertBar tone="danger" label="保存未完成">{err}</UiAlertBar> : null}
        {hasBufferOrder ? <UiAlertBar tone="warning" label="含可撤回单据">所选单据中有刚提交、门店仍可撤回的补货单，请确认后再发货。</UiAlertBar> : null}
        <div className="rp-modal-list-box">
          {p.targets.map(t => (
            <div key={t.id} className="rp-modal-list-row">
              <span><strong className="rp-meta-value--mono">{t.number}</strong> · {t.storeName}（{t.authorName} · {t.totalQuantity}件）</span>
              {t.canWithdraw ? <UiStatusTag tone="info" label="可撤回" /> : null}
            </div>
          ))}
        </div>
        <div ref={inputWrapRef}>
          <div className="rp-meta-label rp-field-label">扫入或输入快递单号（回车添箱，空框再回车直接完成）</div>
          <UiFilterInput
            className="rp-mono-input"
            value={input}
            onChange={setInput}
            onPressEnter={onEnter}
            placeholder="扫码枪扫入面单号，如 SF1689203847123"
            disabled={busy}
          />
        </div>
        <div className="rp-tag-list">
          {!tags.length ? (
            <span className="rp-settings-desc">暂未扫入快递单号，支持多箱连续扫码添加</span>
          ) : tags.map(no => (
            <Tag
              key={no}
              className="rp-tracking-tag"
              color="arcoblue"
              closable={!busy}
              onClose={() => setTags(prev => prev.filter(x => x !== no))}
            >
              {inferCourierLabel(no)} {no}
            </Tag>
          ))}
        </div>
      </div>
    </UiModal>
  );
}

export function ReplenishLogisticsModalV2(p: { order: ReplenishmentOrderSummaryDto | null; client: ReplenishmentHttpClient; onClose: () => void; onNotify: (msg: string) => void; denied?: (error: HttpQueryError) => void }) {
  const [results, setResults] = useState<readonly ReplenishmentTrackingResultDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    setResults([]);
    setErr('');
    if (!p.order?.trackings.length) return;
    const ctrl = new AbortController();
    setLoading(true);
    void Promise.all(p.order.trackings.map(t => p.client.queryTracking(t.no, ctrl.signal)))
      .then(
        l => { if (!ctrl.signal.aborted) setResults(l); },
        e => {
          if (ctrl.signal.aborted || handleModalDenied(e, p)) return;
          setErr(e instanceof Error ? e.message : '物流轨迹读取失败');
        },
      )
      .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [p.order, p.client, p.denied]);

  if (!p.order) return null;
  const copyNo = (no: string) => {
    void navigator.clipboard?.writeText(no).catch(() => {});
    p.onNotify(`已复制快递单号：${no}`);
  };

  return (
    <UiModal visible title={`物流轨迹 · ${p.order.number}`} width={560} onCancel={p.onClose} footer={<UiButton onClick={p.onClose}>关闭</UiButton>}>
      {err ? (
        <UiAlertBar tone="danger" label="查询失败">{err}</UiAlertBar>
      ) : loading ? (
        <div className="rp-modal-stack" aria-busy="true">
          <span className="nj-skel-bar" style={{ width: '60%', height: 18 }} />
          <span className="nj-skel-bar" style={{ width: '90%', height: 14 }} />
        </div>
      ) : !results.length ? (
        <div className="rp-settings-desc">本单暂无快递单号。</div>
      ) : (
        <div className="rp-logistics-list">
          {results.map((r, idx) => (
            <div key={r.trackingNo} className="rp-logistics-card">
              <div className="rp-logistics-head">
                <span className="rp-logistics-meta">
                  <strong>{results.length > 1 ? `箱 ${idx + 1} · ` : ''}{r.carrier}</strong>
                  <span className="rp-meta-value--mono">{r.trackingNo}</span>
                  {r.isSigned ? <UiStatusTag tone="success" label="已签收" /> : null}
                </span>
                <span className="rp-logistics-actions">
                  <UiButton type="text" onClick={() => copyNo(r.trackingNo)}>复制</UiButton>
                  <UiButton type="text" onClick={() => window.open(r.queryUrl, '_blank', 'noopener,noreferrer')}>快递100直查 →</UiButton>
                </span>
              </div>
              <div className="rp-logistics-body">
                {r.tracks.length ? (
                  <Timeline className="rp-logistics-timeline">
                    {r.tracks.map((s, si) => (
                      <Timeline.Item key={si} label={s.time} {...(si === 0 ? { dotColor: 'var(--nj-color-primary)' } : {})}>
                        {s.description}
                      </Timeline.Item>
                    ))}
                  </Timeline>
                ) : (
                  <div className="rp-settings-desc">暂未获取到在线轨迹，可点右上角「复制」或「快递100直查」查看完整物流。</div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </UiModal>
  );
}

export function ReplenishTransferModalV2(p: {
  order: ReplenishmentOrderDetailDto | null;
  pendingLines?: readonly { readonly skuId: string; readonly quantity: number }[] | null;
  onClose: () => void;
  onGenerate: (lines: readonly { readonly skuId: string; readonly quantity: number }[]) => Promise<void>;
}) {
  const [qtyMap, setQtyMap] = useState<Record<string, number>>({});
  const [hiddenRows, setHiddenRows] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!p.order) return;
    const init: Record<string, number> = {};
    for (const l of (p.pendingLines?.length ? p.pendingLines : p.order.lines)) init[l.skuId] = (init[l.skuId] ?? 0) + l.quantity;
    setQtyMap(init);
    setHiddenRows(new Set());
    setErr('');
  }, [p.order?.id]);

  useEffect(() => {
    if (!p.pendingLines?.length) return;
    const next: Record<string, number> = {};
    for (const l of p.pendingLines) next[l.skuId] = (next[l.skuId] ?? 0) + l.quantity;
    setQtyMap(next);
    setHiddenRows(new Set());
  }, [p.pendingLines]);

  if (!p.order) return null;
  const order = p.order;
  const groups = buildReplenishmentMatrixGroups(order.lines);
  const activeLines: { skuId: string; quantity: number }[] = [];
  const skuByRowAndSize = new Map<string, Map<string, readonly string[]>>();
  const matrixSections: UiSizeMatrixSection[] = [];

  for (const g of groups) {
    const vRows = g.rows.filter(r => !hiddenRows.has(`${g.groupKey}|${r.productId}|${r.colorName}|${r.fitName ?? ''}`));
    if (!vRows.length) continue;
    matrixSections.push({
      sizeGroupId: g.groupKey,
      sizeGroupName: g.label,
      sizes: g.sizes.map(sz => ({ id: sz, name: sz })),
      rows: vRows.map(r => {
        const rk = `${g.groupKey}|${r.productId}|${r.colorName}|${r.fitName ?? ''}`;
        const quantities: Record<string, string> = {};
        const availableSizeIds: string[] = [];
        const szMap = new Map<string, readonly string[]>();
        for (const sz of g.sizes) {
          const ids = r.skusBySize[sz] ?? [];
          if (!ids.length) continue;
          availableSizeIds.push(sz);
          szMap.set(sz, ids);
          let sum = 0;
          for (const id of ids) {
            const q = qtyMap[id] ?? 0;
            if (q > 0) {
              activeLines.push({ skuId: id, quantity: q });
              sum += q;
            }
          }
          quantities[sz] = sum > 0 ? String(sum) : '';
        }
        skuByRowAndSize.set(rk, szMap);
        return { key: rk, productId: r.productId, productCode: r.productCode, productName: r.productName, color: r.colorName, fit: r.fitName || '—', quantities, availableSizeIds, hideView: true };
      }),
    });
  }

  const locked = Boolean(p.pendingLines?.length);
  const totalQty = activeLines.reduce((a, b) => a + b.quantity, 0);

  const handleQtyChange = (rowKey: string, sizeId: string, value: string) => {
    const ids = skuByRowAndSize.get(rowKey)?.get(sizeId);
    if (!ids?.length) return;
    const raw = value.trim();
    if (raw === '' || raw === '0') {
      setQtyMap(o => { const n = { ...o }; for (const id of ids) n[id] = 0; return n; });
      return;
    }
    const stripped = raw.replace(/^0+/, '');
    if (/^\d{1,4}$/.test(stripped)) {
      setQtyMap(o => {
        const n = { ...o };
        n[ids[0]!] = Number(stripped);
        for (let i = 1; i < ids.length; i++) n[ids[i]!] = 0;
        return n;
      });
    }
  };

  const run = async () => {
    if (!activeLines.length) return;
    setBusy(true);
    setErr('');
    try {
      await p.onGenerate(activeLines);
      p.onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '生成调拨单草稿失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <UiModal
      visible
      title="一键生成调拨单草稿"
      width={880}
      maskClosable={!busy}
      escToExit={!busy}
      onCancel={() => { if (!busy) p.onClose(); }}
      footer={(
        <div className="rp-modal-footer-split">
          <span className="rp-footer-hint">本次实配共 <strong className="rp-strong-text">{totalQty}</strong> 件，生成后将直接跳转新版调拨单</span>
          <div className="rp-modal-footer-actions">
            <UiButton disabled={busy} onClick={p.onClose}>取消</UiButton>
            <UiButton type="primary" loading={busy} disabled={!activeLines.length} onClick={() => void run()}>
              {locked ? '重试确认原草稿' : '生成并打开调拨单'}
            </UiButton>
          </div>
        </div>
      )}
    >
      <div className="rp-modal-stack">
        {err ? <UiAlertBar tone="danger" label="生成失败">{err}</UiAlertBar> : null}
        {locked ? <UiAlertBar tone="info" label="待确认上次请求">上次生成调拨草稿尚未收到服务器回复，已锁住上次填写的实配数量以防重复建单；点击「重试确认原草稿」即可安全核实结果。</UiAlertBar> : null}
        <div className="rp-settings-desc">
          调出仓库：<strong className="rp-strong-text">{order.sourceWarehouseName}</strong> → 调入门店：<strong className="rp-strong-text">{order.storeName}</strong>（可按仓库实际配货数调整下方各尺码件数）
        </div>
        <div className="rp-transfer-matrix">
          <UiSizeMatrix
            editable
            disabled={busy || locked}
            sections={matrixSections}
            emptyText="已移除全部商品行，如需恢复请关闭弹窗后重新打开。"
            onQuantityChange={handleQtyChange}
            onDeleteRow={row => setHiddenRows(o => new Set(o).add(row.key))}
          />
        </div>
      </div>
    </UiModal>
  );
}

export function ReplenishSettingsModalV2(p: {
  visible: boolean;
  config: ReplenishmentConfigDto | null;
  onClose: () => void;
  onSave: (patch: { printWindowStart: string; printWindowEnd: string; bufferMinutes: number; sfSenderPhoneLast4: string }) => Promise<void>;
  onNotify: (msg: string) => void;
  denied?: (error: HttpQueryError) => void;
}) {
  const [start, setStart] = useState('08:30');
  const [end, setEnd] = useState('20:30');
  const [buffer, setBuffer] = useState('10');
  const [sf4, setSf4] = useState('1881');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!p.config) return;
    setStart(p.config.printWindowStart);
    setEnd(p.config.printWindowEnd);
    setBuffer(String(p.config.bufferMinutes));
    setSf4(p.config.sfSenderPhoneLast4);
    setErr('');
  }, [p.config, p.visible]);

  const timeChoices = useMemo(() => [...new Set([start, end, ...TIME_OPTS])].sort().map(t => ({ value: t, label: t })), [start, end]);
  if (!p.visible || !p.config) return null;

  const fullUrl = `${window.location.origin}${p.config.publicPath}`;
  const ps = p.config.printerStatus;

  const downloadAgent = () => {
    if (!p.config?.printToken) return;
    const f = buildWindowsAutoPrintAgentBat(window.location.origin, p.config.printToken, '1106');
    const u = URL.createObjectURL(new Blob([f.content], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = u;
    a.download = f.filename;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(u), 1000);
    p.onNotify('已下载 HP 1106 自动打印守护安装包，在仓库电脑双击即可开机自启');
  };

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await p.onSave({ printWindowStart: start, printWindowEnd: end, bufferMinutes: Number(buffer), sfSenderPhoneLast4: sf4.trim() });
      p.onClose();
    } catch (e) {
      if (handleModalDenied(e, p)) return;
      setErr(e instanceof Error ? e.message : '保存设置失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <UiModal
      visible
      title="补货表设置"
      width={560}
      maskClosable={!busy}
      escToExit={!busy}
      onCancel={() => { if (!busy) p.onClose(); }}
      footer={(
        <>
          <UiButton disabled={busy} onClick={p.onClose}>取消</UiButton>
          <UiButton type="primary" loading={busy} onClick={() => void save()}>保存设置</UiButton>
        </>
      )}
    >
      <div className="rp-modal-stack">
        {err ? <UiAlertBar tone="danger" label="保存失败">{err}</UiAlertBar> : null}
        <div className="rp-settings-section">
          <div>
            <div className="rp-settings-title">打单时间与撤回规则</div>
            <div className="rp-settings-desc">夜间提交的补货单将在次日打单时段按序自动出纸；可撤回时间内门店可自行撤回修改。</div>
          </div>
          <div className="rp-settings-grid">
            <div className="rp-meta-item">
              <span className="rp-meta-label">自动打印时段</span>
              <div className="rp-time-range">
                <UiSelect value={start} onChange={setStart} choices={timeChoices} showSearch={false} ariaLabel="自动打印开始时间" />
                <span className="rp-settings-desc">至</span>
                <UiSelect value={end} onChange={setEnd} choices={timeChoices} showSearch={false} ariaLabel="自动打印结束时间" />
              </div>
            </div>
            <div className="rp-meta-item">
              <span className="rp-meta-label">提交后可撤回时间</span>
              <UiSelect value={buffer} onChange={setBuffer} choices={BUFFER_CHOICES} showSearch={false} ariaLabel="提交后可撤回时间" />
            </div>
          </div>
          <div className="rp-meta-item rp-sf4-field">
            <span className="rp-meta-label">仓库寄件手机号后 4 位（顺丰查轨迹自动附带）</span>
            <UiFilterInput className="rp-mono-input" maxLength={4} value={sf4} onChange={setSf4} placeholder="如 1881" />
          </div>
        </div>
        <div className="rp-settings-section">
          <div>
            <div className="rp-settings-title">门店微信免登录入口</div>
            <div className="rp-settings-desc">全公司共用链接与离线二维码，发到门店微信群或打印张贴，点开即填。</div>
          </div>
          <div className="rp-qr-box">
            <div className="rp-qr-preview"><OfflineQrSvg text={fullUrl} /></div>
            <div className="rp-qr-info">
              <div className="rp-qr-url">{fullUrl}</div>
              <div className="rp-qr-actions">
                <UiButton onClick={() => { void navigator.clipboard?.writeText(fullUrl).catch(() => {}); p.onNotify('已复制门店微信免登录补货链接'); }}>复制链接</UiButton>
                <UiButton onClick={() => { try { downloadQrPng(fullUrl, '杰威亚补货表-门店微信扫码入口.png'); p.onNotify('已下载门店补货表二维码图片'); } catch { p.onNotify('当前链接较长，暂无法导出二维码，请直接复制链接发送'); } }}>下载二维码</UiButton>
              </div>
            </div>
          </div>
        </div>
        <div className="rp-settings-section">
          <div className="rp-settings-row">
            <div>
              <div className="rp-settings-title rp-settings-title-row">
                <span>HP 1106 自动打印守护（Windows）</span>
                <UiStatusTag tone={ps === 'ONLINE' ? 'success' : ps === 'ERROR' ? 'danger' : 'neutral'} label={ps === 'ONLINE' ? '在线' : ps === 'ERROR' ? '异常' : '未连机'} />
              </div>
              <div className="rp-settings-desc rp-settings-desc--spaced">
                {p.config.printerName ? `打印机：${p.config.printerName}` : '尚未检测到连机打印机'}
                {p.config.printerHeartbeatAt ? ` · 最近心跳 ${formatBeijingTime(p.config.printerHeartbeatAt)}` : ''}
              </div>
            </div>
            <UiButton onClick={downloadAgent} disabled={!p.config.printToken}>下载安装包</UiButton>
          </div>
          {ps === 'ERROR' && p.config.printerErrorMessage ? (
            <UiAlertBar tone="danger" label="异常原因">{p.config.printerErrorMessage}</UiAlertBar>
          ) : null}
        </div>
      </div>
    </UiModal>
  );
}
