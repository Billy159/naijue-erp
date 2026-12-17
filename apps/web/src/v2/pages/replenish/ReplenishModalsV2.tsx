import { useEffect, useMemo, useRef, useState } from 'react';
import { Checkbox, Message, Tag, Timeline } from '@arco-design/web-react';
import type { ReplenishmentConfigDto, ReplenishmentOrderDetailDto, ReplenishmentOrderSummaryDto, ReplenishmentTrackingResultDto } from '../../../../../../packages/application/src/replenishment-contracts.ts';
import {
  CURRENT_WIN_HELPER_VERSION,
  downloadLocalPrintHelper,
  MAC_HELPER_INSTALL_COMMAND,
  probeLocalPrintBridge,
  readReplenishPrintPrinter,
  resolveLocalPrinterName,
  saveReplenishPrintPrinter,
  selfUpdateLocalPrintHelper,
  sendA4ToLocalPrintBridge,
  type LocalPrintBridgeStatus,
} from '../../../components/local-print-bridge.ts';
import { ReplenishmentHttpError, type ReplenishmentHttpClient } from '../../../replenishment/http-client.ts';
import { buildReplenishmentA4PrintHtml, buildReplenishmentA4Sections } from '../../../replenishment/print-a4.ts';
import { PrintBatch } from '../../../replenishment/print-batch.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiFilterInput, UiModal, UiSelect, UiStatusTag } from '../../ui/index.ts';
import { inferCourierLabel } from './model.ts';
import { downloadQrPng, encodeQrMatrix } from './qr-code.ts';

const BUFFER_CHOICES = [{ value: '10', label: '10 分钟（默认）' }, { value: '5', label: '5 分钟' }, { value: '2', label: '2 分钟' }, { value: '0', label: '不可撤回' }];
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
      <p className="rp-modal-copy">{p.target?.linkedTransferNumber ? <>该补货单已关联调拨单 <strong>{p.target.linkedTransferNumber}</strong>，删除补货单不会删除该调拨单。删除后 <strong>{p.target.number}</strong> 将从列表中移除且不可恢复，确认继续吗？</> : <>删除后 <strong>{p.target?.number}</strong>{p.target?.storeName ? `（${p.target.storeName}）` : ''} 将从列表中移除且不可恢复，确认继续吗？</>}</p>
    </UiModal>
  );
}

interface PrintProps {
  order: ReplenishmentOrderDetailDto | null;
  orders?: readonly ReplenishmentOrderDetailDto[];
  client: ReplenishmentHttpClient;
  onClose: () => void;
  onPrinted: (order: ReplenishmentOrderDetailDto, claimedAt: string) => Promise<{ readonly printCount: number; readonly printedAt: string }>;
  onBatchDone?: () => void;
  denied?: (error: HttpQueryError) => void;
}

export function ReplenishPrintModalV2(p: PrintProps) {
  const selected = p.orders?.length ? p.orders : p.order ? [p.order] : [];
  const orders = [...new Map(selected.map(o => [o.id, o])).values()];
  return orders.length ? <PrintPreview key={JSON.stringify(orders.map(o => o.id))} {...p} orders={orders} /> : null;
}

function PrintPreview(p: PrintProps & { orders: readonly ReplenishmentOrderDetailDto[] }) {
  const [orders, setOrders] = useState(p.orders);
  const [separate, setSeparate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(0);
  const [err, setErr] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [bridge, setBridge] = useState<LocalPrintBridgeStatus>({ connected: false, printers: [] });
  const [detecting, setDetecting] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [printerName, setPrinterName] = useState<string>(() => readReplenishPrintPrinter());
  const batch = useRef<PrintBatch | null>(null);
  const html = useMemo(() => buildReplenishmentA4PrintHtml(orders, separate), [orders, separate]);
  const halls = new Set(orders.map(o => o.hallId)).size;
  const bufferCount = orders.filter(o => o.canWithdraw).length;
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.userAgent);
  const activePrinter = resolveLocalPrinterName(printerName, bridge);
  const helperReady = bridge.connected && bridge.a4Ready === true;
  const canSelfUpdate = bridge.connected && !bridge.a4Ready && bridge.canSelfUpdate === true && bridge.platform === 'win32';
  const printerChoices = useMemo(() => bridge.printers.map(pr => ({ value: pr.name, label: pr.isDefault ? `${pr.name}（默认）` : pr.name })), [bridge.printers]);

  const release = (keepalive = false) => {
    batch.current?.close(keepalive);
    batch.current = null;
  };

  const refreshBridge = async (signal?: AbortSignal) => {
    setDetecting(true);
    try {
      const st = await probeLocalPrintBridge(signal);
      if (signal?.aborted) return;
      setBridge(st);
      setPrinterName(prev => {
        const next = resolveLocalPrinterName(prev, st);
        if (next && next !== prev) saveReplenishPrintPrinter(next);
        return next || prev;
      });
    } finally {
      if (!signal?.aborted) setDetecting(false);
    }
  };

  useEffect(() => {
    const ctrl = new AbortController();
    void refreshBridge(ctrl.signal);
    const hide = () => {
      release(true);
      setPending(0);
      setBusy(false);
      setLeaving(false);
    };
    const show = (e: PageTransitionEvent) => { if (e.persisted) hide(); };
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    const timer = window.setInterval(() => {
      const active = batch.current;
      if (!active) return;
      void active.renew().catch(error => {
        if (active !== batch.current) return;
        hide();
        if (!handleModalDenied(error, p)) setErr('无法保持打印占用，请核实出纸情况后重新选择。');
      });
    }, 45_000);
    return () => {
      ctrl.abort();
      window.clearInterval(timer);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      release(true);
    };
  }, [p.client]);

  const handleSelfUpdate = async () => {
    if (updating || busy) return;
    setUpdating(true);
    setErr('');
    try {
      const next = await selfUpdateLocalPrintHelper(bridge);
      setBridge(next);
      const resolved = resolveLocalPrinterName(printerName, next);
      if (resolved) { setPrinterName(resolved); saveReplenishPrintPrinter(resolved); }
      Message.success(`本机打印小助手已升级到 v${CURRENT_WIN_HELPER_VERSION}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '升级失败，请下载新版小助手重新运行');
    } finally {
      setUpdating(false);
    }
  };

  const confirmRemaining = async (active: PrintBatch, targetOrders: readonly ReplenishmentOrderDetailDto[], pageCount?: number) => {
    try {
      await active.confirm(targetOrders, p.onPrinted);
      if (active !== batch.current) return;
      release();
      setPending(0);
      const pageLabel = pageCount ? `（A4 共 ${pageCount} 页）` : '';
      Message.success(`已发送到「${activePrinter}」${pageLabel}，自动标记 ${targetOrders.length} 单已打印`);
      (p.onBatchDone ?? p.onClose)();
    } catch (error) {
      if (active !== batch.current) return;
      if (handleModalDenied(error, p, release)) return;
      if (error instanceof ReplenishmentHttpError && error.status === 409) {
        release();
        setPending(0);
        setErr(`纸张已发往打印机，但有 ${active.pending || targetOrders.length} 单状态冲突未能自动标记，请刷新列表核对。`);
      } else {
        setPending(active.pending);
        setErr(`纸张已发往打印机，但网络异常导致还有 ${active.pending} 单未更新状态，请点击「重传已打印状态」，无需重打。`);
      }
    }
  };

  const triggerDirectPrint = async () => {
    if (busy || updating) return;
    if (pending && batch.current) {
      setBusy(true);
      setErr('');
      try { await confirmRemaining(batch.current, orders); } finally { setBusy(false); }
      return;
    }
    if (!helperReady || !activePrinter) {
      setErr('请先启动或升级本机打印小助手并选择 A4 打印机。');
      return;
    }
    if (batch.current) return;
    setBusy(true);
    setErr('');
    const active = new PrintBatch(p.client);
    batch.current = active;
    try {
      const fresh = await active.prepare(orders);
      if (active !== batch.current) return;
      if (buildReplenishmentA4PrintHtml(fresh, separate) !== html) {
        setOrders(fresh);
        throw new Error('单据内容已更新，请核对预览后再次打印。');
      }
      setOrders(fresh);
      const sections = buildReplenishmentA4Sections(fresh);
      const jobTitle = fresh.length === 1 ? `补货配货单-${fresh[0]!.storeName}` : `补货合并配货单-${fresh.length}单`;
      const { pageCount } = await sendA4ToLocalPrintBridge({
        printerName: activePrinter,
        jobTitle,
        separatePages: separate,
        sections,
      });
      if (active !== batch.current) return;
      await confirmRemaining(active, fresh, pageCount);
    } catch (error) {
      if (active !== batch.current) return;
      release();
      if (!handleModalDenied(error, p)) setErr(error instanceof Error ? error.message : '打印发送失败，请检查打印机后重试。');
    } finally { if (!batch.current || active === batch.current) setBusy(false); }
  };

  const requestClose = () => {
    if (busy || updating) return;
    if (pending) setLeaving(true);
    else p.onClose();
  };

  const statusText = detecting
    ? '正在检测本机打印小助手…'
    : helperReady
      ? `打印小助手已就绪${bridge.version ? `（v${bridge.version}）` : ''}`
      : bridge.connected
        ? `打印小助手版本较旧（需升级以支持 A4 直打）`
        : '未检测到本机打印小助手';

  return <>
    <UiModal visible title={orders.length === 1 ? `配货单打印预览 · ${orders[0]!.storeName}` : `合并打印预览（${orders.length} 单）`}
      width={920} maskClosable={!busy && !pending} escToExit={!busy && !leaving} onCancel={requestClose}
      footer={<div className="rp-modal-footer-split">
        <span className="rp-footer-hint">{pending ? '纸张已发送，请点击右侧按钮补传已打印状态（无需重打）。' : '通过本机打印小助手按 A4 竖向直接出纸，发送成功后自动标记已打印。'}</span>
        <div className="rp-modal-footer-actions">
          <UiButton disabled={busy || updating} onClick={requestClose}>关闭</UiButton>
          <UiButton type="primary" disabled={busy || updating || (!pending && (!helperReady || !activePrinter))} loading={busy} onClick={() => void triggerDirectPrint()}>
            {pending ? '重传已打印状态' : '直接打印'}
          </UiButton>
        </div>
      </div>}>
      <div className="rp-modal-stack">
        <div className="rp-print-bar">
          <div className="rp-print-bar-left">
            <span className={`rp-print-helper-dot${helperReady ? ' is-ok' : bridge.connected ? ' is-warn' : ''}`} aria-hidden="true" />
            <span className="rp-print-status-text">{statusText}</span>
            {helperReady && printerChoices.length > 0 ? (
              <div className="rp-print-printer-select">
                <UiSelect
                  value={activePrinter}
                  choices={printerChoices}
                  showSearch={false}
                  disabled={busy || !!pending}
                  ariaLabel="选择 A4 打印机"
                  onChange={val => { setPrinterName(val); saveReplenishPrintPrinter(val); }}
                />
              </div>
            ) : null}
            <UiButton className="rp-btn-compact" disabled={busy || updating || detecting} onClick={() => void refreshBridge()}>重新检测</UiButton>
          </div>
          {halls > 1 ? <Checkbox checked={separate} disabled={busy || !!pending} onChange={setSeparate}>每家营业厅独立分页</Checkbox> : null}
        </div>
        {!detecting && !helperReady ? (
          <UiAlertBar tone="warning" label={bridge.connected ? '小助手需要升级' : '未连接本机打印小助手'}>
            <div className="rp-print-helper-guide">
              <span>
                {canSelfUpdate
                  ? `当前本机打印小助手为 v${bridge.version}，点击右侧按钮在线升级到 v${CURRENT_WIN_HELPER_VERSION} 后即可直接 A4 静默出纸并自动标记已打印。`
                  : isMac
                    ? 'Mac 请先在终端运行安装命令启动最新版小助手（支持 A4 直打），再点「重新检测」。'
                    : `请下载并双击运行最新版 Windows 打印小助手（v${CURRENT_WIN_HELPER_VERSION}，开机后台自动运行），启动后点「重新检测」。`}
              </span>
              <span className="rp-print-helper-actions">
                {canSelfUpdate ? (
                  <UiButton className="rp-btn-compact" type="primary" loading={updating} onClick={() => void handleSelfUpdate()}>一键升级小助手</UiButton>
                ) : isMac ? (
                  <UiButton className="rp-btn-compact" onClick={() => {
                    downloadLocalPrintHelper('macos');
                    void navigator.clipboard?.writeText(MAC_HELPER_INSTALL_COMMAND).catch(() => {});
                    Message.info('已下载 Mac 安装脚本并复制终端命令');
                  }}>下载 Mac 小助手</UiButton>
                ) : (
                  <UiButton className="rp-btn-compact" type="primary" onClick={() => { downloadLocalPrintHelper('windows'); Message.info('已下载 Windows 一键安装包，双击运行后点重新检测'); }}>下载 Windows 小助手</UiButton>
                )}
              </span>
            </div>
          </UiAlertBar>
        ) : null}
        {err && <UiAlertBar tone="danger" label="打印提示">{err}</UiAlertBar>}
        {!!bufferCount && !pending && <UiAlertBar tone="warning" label="含可撤回单据">有 {bufferCount} 单仍在撤回期内，确认需求后可继续打印。</UiAlertBar>}
        <iframe key={String(separate)} title="配货单打印预览" srcDoc={html} className="rp-print-frame" />
      </div>
    </UiModal>
    <UiModal visible={leaving} title="还有单据未同步已打印状态" width={420} onCancel={() => setLeaving(false)}
      footer={<><UiButton onClick={() => setLeaving(false)}>留下来重传</UiButton>
        <UiButton type="primary" status="warning" onClick={() => { release(); p.onClose(); }}>直接关闭</UiButton></>}>
      <p className="rp-modal-copy">纸张已发往打印机，但还有 {pending} 单因网络问题未更新状态。直接关闭后不会记录这些单据本次打印，确定关闭吗？</p>
    </UiModal>
  </>;
}

export function ReplenishShipModalV2(p: {
  targets: readonly ReplenishmentOrderSummaryDto[];
  onClose: () => void;
  onConfirm: (
    orderIds: readonly string[],
    trackings: readonly string[],
    expectedStatus: 'PENDING' | 'COMPLETED' | undefined,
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
  const completed = p.targets.filter(t => t.status === 'COMPLETED');
  const expectedStatus = completed.length === 0 ? 'PENDING' : completed.length === ids.length ? 'COMPLETED' : undefined;

  const commit = async (list: readonly string[]) => {
    setBusy(true);
    setErr('');
    try {
      if (ids.length > 1 && ids.some(id => !initialUpdRef.current[id])) throw new Error('单据版本不完整，请刷新后重新选择。');
      await p.onConfirm(ids, list, expectedStatus, isEdit ? initialNosRef.current : undefined, initialUpdRef.current);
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
      title={p.targets.length > 1 ? `批量填单号（共 ${p.targets.length} 单）` : isEdit ? '修改物流单号' : '填单号完成'}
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
        {completed.length > 0 && <UiAlertBar tone="warning" label="覆盖已完成单据">
          保存后将替换以下单据的原单号，选择「无单号直接完成」会清空原单号。
          {completed.map(t => <div key={t.id}>{t.storeName} · {t.number}　{t.trackings.map(item => item.no).join('、') || '原无单号'}</div>)}
        </UiAlertBar>}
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
                  <UiButton className="rp-btn-compact" onClick={() => copyNo(r.trackingNo)}>复制</UiButton>
                  {r.isSigned ? <UiStatusTag tone="success" label="已签收" /> : null}
                </span>
                <span className="rp-logistics-actions">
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
                  <div className="rp-settings-desc">暂未接入在线物流接口，可点单号旁「复制」或右侧「快递100直查」查看物流。</div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </UiModal>
  );
}

export function ReplenishSettingsModalV2(p: {
  visible: boolean;
  config: ReplenishmentConfigDto | null;
  onClose: () => void;
  onSave: (patch: { bufferMinutes: number }) => Promise<void>;
  onNotify: (msg: string) => void;
  denied?: (error: HttpQueryError) => void;
}) {
  const [buffer, setBuffer] = useState('10');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!p.config) return;
    setBuffer(String(p.config.bufferMinutes));
    setErr('');
  }, [p.config, p.visible]);

  if (!p.visible || !p.config) return null;

  const fullUrl = `${window.location.origin}${p.config.publicPath}`;
  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await p.onSave({ bufferMinutes: Number(buffer) });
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
            <div className="rp-meta-item">
              <span className="rp-meta-label">提交后可撤回时间</span>
              <UiSelect value={buffer} onChange={setBuffer} choices={BUFFER_CHOICES} showSearch={false} ariaLabel="提交后可撤回时间" />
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
      </div>
    </UiModal>
  );
}
