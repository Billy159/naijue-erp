import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DictionarySizeGroup } from '../../../../../../packages/application/src/dictionary-read-ports.ts';
import type { createCurrentFormHttpReader } from '../../../current-form/http-reader.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { formatExactMoney } from '../../../app/runtime/documents/document-list-totals.tsx';
import { parsePriceToMinor, type PurchaseBusinessType, type PurchaseDetailDto } from '../../../purchases/contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiDetailTable, UiFilterInput } from '../../ui/index.ts';
import { applyPurchaseScanHit, formatScanUnitPrice, normalizePurchaseCellInput, parsePurchaseQty, type PurchaseRowState } from './model.ts';

type CurrentFormReader = ReturnType<typeof createCurrentFormHttpReader>;
export interface PurchaseScanGuardState { readonly blocked: boolean; readonly reason: string }
interface ScanRow { readonly key: string; readonly rowKey: string; readonly sizeId: string; readonly code: string; readonly name: string; readonly color: string; readonly fit: string; readonly size: string; readonly priceLabel: string; readonly priceInvalid: boolean; readonly quantity: string }

function playErrorBeep() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx(), osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = 'sine'; osc.frequency.value = 320; gain.gain.value = 0.06;
    osc.connect(gain); gain.connect(ctx.destination); osc.start(); osc.stop(ctx.currentTime + 0.14);
    osc.onended = () => { void ctx.close().catch(() => {}); };
  } catch { /* audio optional */ }
}

const CLOSE_ICON = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>;
const SCAN_PREFIX_ICON = <svg className="td-scan-input-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2" /><path d="M17 3h2a2 2 0 0 1 2 2v2" /><path d="M21 17v2a2 2 0 0 1-2 2h-2" /><path d="M7 21H5a2 2 0 0 1-2-2v-2" /><path d="M7 12h10" /></svg>;

export function PurchaseScanEditablePaneV2(p: {
  scope: ReadScope; currentForm: CurrentFormReader; number?: string; businessType: PurchaseBusinessType;
  rows: readonly PurchaseRowState[]; rowsRef: React.RefObject<readonly PurchaseRowState[]>;
  sizeGroups: ReadonlyMap<string, DictionarySizeGroup>; sizeNames: Readonly<Record<string, string>>;
  netQtyText: string; busy: boolean; onApplyRows: (nextRows: readonly PurchaseRowState[]) => void;
  onUpdateCell: (rowKey: string, sizeId: string, value: string) => void;
  onRememberSizeName: (sizeId: string, sizeName: string) => void;
  onResolveProductDefault: (productId: string) => Promise<string>;
  onScanGuardChange: (state: PurchaseScanGuardState) => void; onClose: () => void; denied: (error: HttpQueryError) => void;
}) {
  const [raw, setRaw] = useState('');
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [failedCode, setFailedCode] = useState('');
  const [failedReason, setFailedReason] = useState('');
  const [queuedCount, setQueuedCount] = useState(0);
  const [retryPending, setRetryPending] = useState(false);
  const [activeCellKey, setActiveCellKey] = useState<string | null>(null);
  const [latestKey, setLatestKey] = useState<string | null>(null);
  const [successInfo, setSuccessInfo] = useState<{ readonly key: string; readonly delta: bigint; readonly before: string | null; readonly after: string; readonly code: string; readonly name: string; readonly color: string; readonly fit: string; readonly size: string; readonly priceLabel: string } | null>(null);
  const [undoItem, setUndoItem] = useState<{ readonly rowKey: string; readonly sizeId: string; readonly previousQty: string; readonly label: string } | null>(null);

  const paneRef = useRef<HTMLElement>(null), rawRef = useRef(''), statusRef = useRef(status); statusRef.current = status;
  const businessTypeRef = useRef(p.businessType); businessTypeRef.current = p.businessType;
  const busyRef = useRef(p.busy); busyRef.current = p.busy;
  const queueRef = useRef<Array<{ readonly code: string; readonly delta: bigint; readonly enqueuedType: PurchaseBusinessType }>>([]);
  const drainingRef = useRef(false), failedDeltaRef = useRef<bigint>(1n), retryNextDeltaRef = useRef<bigint | null>(null), mountedRef = useRef(true);
  const latestPropsRef = useRef(p); latestPropsRef.current = p;

  const isScanLocked = () => statusRef.current === 'error';
  const syncGuard = () => {
    const busyScan = drainingRef.current || queueRef.current.length > 0;
    const locked = isScanLocked() || retryNextDeltaRef.current !== null;
    latestPropsRef.current.onScanGuardChange({
      blocked: busyScan || locked,
      reason: busyScan ? '扫码队列还有未核对完成的条码，请等待核对完成后再操作。' : locked ? '扫码区有未处理的失败条码，请先点“重新扫码”或“忽略并继续”。' : '',
    });
  };
  const changeRaw = (val: string) => { rawRef.current = val; setRaw(val); };
  const focusScanInput = (selectAll = false) => requestAnimationFrame(() => {
    const el = paneRef.current?.querySelector<HTMLInputElement>('input[aria-label="进货扫码条码输入"]');
    if (el) { el.focus({ preventScroll: true }); if (selectAll) el.select(); }
  });
  const lockError = (code: string, delta: bigint, message: string) => {
    setFailedCode(code); failedDeltaRef.current = delta; setFailedReason(message);
    setStatus('error'); statusRef.current = 'error'; setQueuedCount(queueRef.current.length); syncGuard(); playErrorBeep();
    requestAnimationFrame(() => paneRef.current?.querySelector<HTMLButtonElement>('[data-scan-retry="true"]')?.focus({ preventScroll: true }));
  };

  useLayoutEffect(() => {
    mountedRef.current = true; focusScanInput(); syncGuard();
    return () => { mountedRef.current = false; queueRef.current.length = 0; drainingRef.current = false; latestPropsRef.current.onScanGuardChange({ blocked: false, reason: '' }); };
  }, []);
  useEffect(() => { if (!undoItem) return; const t = window.setTimeout(() => setUndoItem(null), 5000); return () => window.clearTimeout(t); }, [undoItem]);
  useEffect(() => { if (status !== 'success' || !latestKey) return; requestAnimationFrame(() => paneRef.current?.querySelector<HTMLElement>('.td-scan-prod-cell.is-latest')?.scrollIntoView({ block: 'nearest' })); }, [status, latestKey, successInfo?.after]);

  const drainQueue = async () => {
    if (drainingRef.current) return;
    drainingRef.current = true; setStatus('loading'); statusRef.current = 'loading'; syncGuard();
    try {
      while (queueRef.current.length > 0) {
        const cur = latestPropsRef.current;
        if (!mountedRef.current || !cur.scope.active) { queueRef.current.length = 0; break; }
        if (busyRef.current || isScanLocked()) break;
        const { code, delta, enqueuedType } = queueRef.current.shift()!;
        setQueuedCount(queueRef.current.length);
        if (businessTypeRef.current !== enqueuedType) { lockError(code, delta, '扫码核对期间业务类型已变更，已暂停写入，请确认后再重新扫码。'); return; }
        try {
          const res = await cur.currentForm.readBarcode({ context: { kind: 'TRANSFER_DRAFT' }, barcode: code }, cur.scope.signal);
          if (!mountedRef.current || cur.scope.signal.aborted) return;
          if (res.state !== 'FOUND' || !res.sku) { lockError(code, delta, res.state === 'UNAVAILABLE' ? '该条码对应的商品规格已停用，请核对吊牌。' : '未找到对应商品条码，请检查吊牌或商品条码档案。'); return; }
          const sku = res.sku, defaultPrice = await cur.onResolveProductDefault(sku.productId);
          if (!mountedRef.current || cur.scope.signal.aborted) return;
          if (businessTypeRef.current !== enqueuedType) { lockError(code, delta, '扫码核对期间业务类型已变更，已暂停写入，请确认后再重新扫码。'); return; }
          cur.onRememberSizeName(sku.sizeId, sku.sizeName);
          const hit = applyPurchaseScanHit({ rows: cur.rowsRef.current, businessType: enqueuedType, sku, defaultPrice, delta });
          if (!hit.ok) { lockError(code, delta, hit.message); return; }
          cur.onApplyRows(hit.rows);
          const cellKey = `${hit.rowKey}:${hit.sizeId}`;
          setLatestKey(cellKey);
          setSuccessInfo({ key: cellKey, delta, before: hit.before, after: hit.after, code: sku.productCode, name: sku.productName, color: sku.colorName, fit: sku.fitName, size: sku.sizeName, priceLabel: formatScanUnitPrice(hit.unitPrice) });
        } catch (err) {
          if (!mountedRef.current) return;
          if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) { queueRef.current.length = 0; cur.denied(err); return; }
          lockError(code, delta, '条码核对失败，已暂停扫码，请重试。'); return;
        }
      }
      if (mountedRef.current && !isScanLocked()) { setStatus('success'); statusRef.current = 'success'; focusScanInput(); }
    } finally {
      drainingRef.current = false;
      if (mountedRef.current) { setQueuedCount(queueRef.current.length); syncGuard(); }
    }
  };

  const enqueueScan = () => {
    if (busyRef.current || isScanLocked()) return;
    const code = rawRef.current.trim(); if (!code) return;
    changeRaw('');
    const currentType = businessTypeRef.current, delta = currentType === 'RETURN' ? -1n : 1n;
    if (retryNextDeltaRef.current !== null) { retryNextDeltaRef.current = null; setRetryPending(false); queueRef.current.unshift({ code, delta, enqueuedType: currentType }); }
    else queueRef.current.push({ code, delta, enqueuedType: currentType });
    setQueuedCount(queueRef.current.length); syncGuard();
    if (!drainingRef.current) void drainQueue();
  };

  const handleRetryScan = () => { retryNextDeltaRef.current = failedDeltaRef.current; setRetryPending(true); setStatus('idle'); statusRef.current = 'idle'; changeRaw(failedCode); syncGuard(); focusScanInput(true); };
  const handleIgnoreAndContinue = () => { retryNextDeltaRef.current = null; setRetryPending(false); setStatus('idle'); statusRef.current = 'idle'; changeRaw(''); syncGuard(); if (queueRef.current.length > 0) void drainQueue(); else focusScanInput(); };
  const canDismiss = !drainingRef.current && queuedCount === 0 && status !== 'error' && !retryPending;

  const scanRows = useMemo<ScanRow[]>(() => {
    const out: ScanRow[] = [];
    for (const r of p.rows) {
      const groupSizes = p.sizeGroups.get(r.sizeGroupId)?.sizes, priceLabel = formatScanUnitPrice(r.unitPrice), priceInvalid = parsePriceToMinor(r.unitPrice) === null;
      for (const [sizeId, cell] of Object.entries(r.cells)) {
        const key = `${r.key}:${sizeId}`;
        if (cell.quantity.trim() === '' && activeCellKey !== key) continue;
        out.push({ key, rowKey: r.key, sizeId, code: r.productCode, name: r.productName, color: r.colorName, fit: r.fitName, size: p.sizeNames[sizeId] ?? groupSizes?.find(s => s.id === sizeId)?.name ?? '尺码', priceLabel, priceInvalid, quantity: cell.quantity });
      }
    }
    if (latestKey) { const idx = out.findIndex(it => it.key === latestKey); if (idx > 0) { const [top] = out.splice(idx, 1); out.unshift(top!); } }
    return out;
  }, [p.rows, p.sizeGroups, p.sizeNames, activeCellKey, latestKey]);

  const failed = status === 'error';
  return (
    <aside ref={paneRef} className="td-scan-pane is-split" aria-label="进货扫码录入" onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); if (canDismiss) p.onClose(); } }}>
      <div className="td-scan-head">
        <div className="td-scan-head-title"><strong>扫码录入</strong><span className="td-scan-doc">{p.number ?? '新增进货单'}</span>{p.businessType === 'RETURN' ? <span className="pu-biz-tag pu-biz-tag--return">退货 -1</span> : null}</div>
        <UiButton type="text" className="nj-close-btn" disabled={!canDismiss} title={!canDismiss ? '请先完成当前扫码处理后再关闭' : '关闭扫码录入'} onClick={() => { if (canDismiss) p.onClose(); }} aria-label="关闭扫码录入">{CLOSE_ICON}</UiButton>
      </div>
      <div>
        <div className={`td-scan-card is-${failed ? 'error' : status === 'success' && successInfo ? 'success' : 'idle'}`} role={failed ? 'alert' : 'status'}>
          <div className="td-scan-card__left">
            {failed ? (
              <>
                <div className="td-scan-card__top"><strong>扫码失败 · 已暂停</strong><span className="td-scan-card__detail" title={failedCode}>{failedCode}</span></div>
                <p className="td-scan-card__detail">{failedReason}</p>
                {queuedCount > 0 ? <p className="td-scan-card__detail">队列中还有 {queuedCount} 条已扫条码待继续处理。</p> : null}
                <div className="td-scan-card__btns"><UiButton data-scan-retry="true" onClick={handleRetryScan}>重新扫码</UiButton><UiButton onClick={handleIgnoreAndContinue}>忽略并继续</UiButton></div>
              </>
            ) : retryPending ? (
              <>
                <div className="td-scan-card__top"><strong>待补扫确认</strong><span className="td-scan-card__detail" title={failedCode}>{failedCode}</span></div>
                <p className="td-scan-card__detail">请重新扫描或修改条码并回车，或点击忽略跳过此条。</p>
                <div className="td-scan-card__btns"><UiButton onClick={handleIgnoreAndContinue}>忽略并继续</UiButton></div>
              </>
            ) : status === 'success' && successInfo ? (
              <>
                <div className="td-scan-card__top"><strong>✓ {successInfo.before === null ? '新增成功' : successInfo.delta < 0n ? '数量 -1' : '数量 +1'}</strong><span className="td-scan-card__delta">{successInfo.before === null ? `当前 ${successInfo.after} 件` : `${successInfo.before} → ${successInfo.after}`}</span></div>
                <p className="td-scan-card__prod">{successInfo.code} {successInfo.name}</p>
                <p className="td-scan-card__spec">{successInfo.color} / {successInfo.fit} / {successInfo.size} · 单价 {successInfo.priceLabel}</p>
              </>
            ) : (
              <>
                <div className="td-scan-card__top"><strong>{status === 'loading' ? '正在核对条码…' : queuedCount > 0 ? '已接收条码，等待核对…' : '待扫码'}</strong></div>
                <p className="td-scan-card__detail">{p.busy ? '正在提交，请稍候' : queuedCount > 0 ? `队列中还有 ${queuedCount} 次扫码，正在按顺序核对` : p.businessType === 'RETURN' ? '扫描条码并回车，按采购退货（-1）连续录入' : '扫描条码并回车，自动累加数量并带出默认进货价'}</p>
              </>
            )}
          </div>
          <div className="td-scan-total" aria-label={`当前净入库数量 ${p.netQtyText}`}>
            <strong className={p.netQtyText.startsWith('-') ? 'pu-neg' : undefined} style={p.netQtyText.length >= 8 ? { fontSize: 22 } : p.netQtyText.length >= 5 ? { fontSize: 32 } : undefined}>{p.netQtyText}</strong>
          </div>
        </div>
        <div className="td-scan-input-box">
          <span className="td-meta-label">条码</span>
          <UiFilterInput value={raw} onChange={changeRaw} disabled={p.busy || failed} prefix={SCAN_PREFIX_ICON} placeholder={failed ? '扫码已暂停，请先处理异常' : '扫描条码回车自动录入，清空后可连续扫下一件'} onPressEnter={e => { if (!e.nativeEvent.isComposing && e.keyCode !== 229) enqueueScan(); }} aria-label="进货扫码条码输入" />
        </div>
      </div>
      {undoItem && !p.busy ? (
        <div className="td-scan-undo-wrap">
          <UiAlertBar tone="info" actions={<UiButton onClick={() => { p.onUpdateCell(undoItem.rowKey, undoItem.sizeId, undoItem.previousQty); setUndoItem(null); }}>撤回</UiButton>}>已删除「{undoItem.label}」（5 秒内可撤回）</UiAlertBar>
        </div>
      ) : null}
      <div className="td-scan-list-wrap">
        <div className="td-scan-list-head"><strong>录入明细</strong><span>{scanRows.length} 条明细</span></div>
        {scanRows.length === 0 ? <div className="td-scan-empty">暂无录入明细。扫码后会出现在这里。</div> : (
          <UiDetailTable
            rowKey={(r: ScanRow) => r.key} data={scanRows} scroll={{ y: 420 }}
            columns={[
              { title: '款号／商品名称', dataIndex: 'code', width: 152, ellipsis: true, render: (_: unknown, it: ScanRow) => <span className={`td-scan-prod-cell ${latestKey === it.key ? 'is-latest' : ''}`}><strong>{it.code}</strong><span>{it.name}</span></span> },
              { title: '颜色', dataIndex: 'color', width: 52, ellipsis: true },
              { title: '版型', dataIndex: 'fit', width: 48, ellipsis: true },
              { title: '尺码', dataIndex: 'size', width: 58, ellipsis: true },
              { title: '单价', dataIndex: 'priceLabel', width: 68, align: 'right' as const, render: (v: string, it: ScanRow) => <span className={`pu-scan-price${it.priceInvalid ? ' is-invalid' : ''}`}>{v}</span> },
              {
                title: '数量', dataIndex: 'quantity', width: 66,
                render: (_: unknown, it: ScanRow) => {
                  const parsed = parsePurchaseQty(it.quantity, p.businessType);
                  return (
                    <div className={parsed !== null && parsed < 0n ? 'pu-scan-qty-neg' : undefined}>
                      <UiFilterInput value={it.quantity} disabled={p.busy} allowClear={false} onFocus={() => setActiveCellKey(it.key)} onBlur={() => setActiveCellKey(c => (c === it.key ? null : c))} onChange={val => p.onUpdateCell(it.rowKey, it.sizeId, normalizePurchaseCellInput(val, p.businessType))} onPressEnter={() => focusScanInput()} aria-label={`${it.code} ${it.color} ${it.size} 数量`} />
                    </div>
                  );
                },
              },
              {
                title: '操作', dataIndex: 'op', width: 44,
                render: (_: unknown, it: ScanRow) => (
                  <UiButton type="text" status="danger" disabled={p.busy} onClick={() => {
                    const prevQty = it.quantity; setActiveCellKey(c => (c === it.key ? null : c)); if (latestKey === it.key) setLatestKey(null);
                    p.onUpdateCell(it.rowKey, it.sizeId, '');
                    if (prevQty.trim()) setUndoItem({ rowKey: it.rowKey, sizeId: it.sizeId, previousQty: prevQty, label: [it.code, it.color, it.size].join(' / ') });
                  }}>删除</UiButton>
                ),
              },
            ]}
          />
        )}
      </div>
    </aside>
  );
}

export function PurchaseScanReadOnlyPaneV2(p: { detail: PurchaseDetailDto; onClose: () => void }) {
  const { header, lines } = p.detail.document;
  const meta = header.status === 'APPROVED' ? { tone: 'success' as const, label: '已审核', text: '仅查看扫码录入记录，修改前请先弃审。' } : header.status === 'DRAFT' ? { tone: 'warning' as const, label: '未审核', text: '当前为只读状态，仅查看录入记录。' } : { tone: 'warning' as const, label: '已作废', text: '此单已作废，仅查看扫码录入记录。' };
  return (
    <aside className="td-scan-pane is-split" aria-label="查看扫码记录" onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); p.onClose(); } }}>
      <div className="td-scan-head"><div className="td-scan-head-title"><strong>查看扫码记录</strong><span className="td-scan-doc">{header.number}</span></div><UiButton type="text" className="nj-close-btn" onClick={p.onClose} aria-label="关闭扫码记录">{CLOSE_ICON}</UiButton></div>
      <div className="td-scan-undo-wrap"><UiAlertBar tone={meta.tone} label={meta.label}>{meta.text}</UiAlertBar></div>
      <div className="td-scan-list-wrap">
        <div className="td-scan-list-head"><strong>录入明细</strong><span>{lines.length} 条明细</span></div>
        {lines.length === 0 ? <div className="td-scan-empty">暂无录入明细。</div> : (
          <UiDetailTable
            rowKey={r => r.id} data={[...lines]} scroll={{ y: 520 }}
            columns={[
              { title: '款号／商品名称', dataIndex: 'snapshot', width: 170, ellipsis: true, render: (_: unknown, l) => <span className="td-scan-prod-cell"><strong>{l.snapshot.productCode ?? '—'}</strong><span>{l.snapshot.productName ?? '—'}</span></span> },
              { title: '颜色', dataIndex: 'color', width: 56, render: (_: unknown, l) => l.snapshot.colorName ?? '—' },
              { title: '版型', dataIndex: 'fit', width: 52, render: (_: unknown, l) => l.snapshot.fitName ?? '—' },
              { title: '尺码', dataIndex: 'size', width: 62, render: (_: unknown, l) => l.snapshot.sizeName ?? '—' },
              { title: '单价', dataIndex: 'unitPrice', width: 74, align: 'right' as const, render: (v: string) => <span className="pu-scan-price">{formatExactMoney(v)}</span> },
              { title: '数量', dataIndex: 'quantity', width: 58, align: 'right' as const, render: (v: string) => <span className={v.startsWith('-') ? 'pu-neg' : undefined}>{v}</span> },
            ]}
          />
        )}
      </div>
    </aside>
  );
}
