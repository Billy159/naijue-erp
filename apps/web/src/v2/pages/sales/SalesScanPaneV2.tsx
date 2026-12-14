import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { quantity } from '../../../../../../packages/domain/src/values.ts';
import type { DocumentScanController } from '../../../components/document-scan-controller.ts';
import type { SalesDetailDto } from '../../../sales/contracts.ts';
import { UiAlertBar, UiButton, UiDetailTable, UiFilterInput } from '../../ui/index.ts';
import type { SalesMatrixDraft, SalesMatrixDraftRow, V2SalesMatrixSession } from './session.ts';

function playErrorBeep() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 320;
    gain.gain.value = 0.06;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.14);
    osc.onended = () => { void ctx.close().catch(() => {}); };
  } catch { /* audio optional */ }
}

const CLOSE_ICON = (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

const SCAN_PREFIX_ICON = (
  <svg className="td-scan-input-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 7V5a2 2 0 0 1 2-2h2" />
    <path d="M17 3h2a2 2 0 0 1 2 2v2" />
    <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
    <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
    <path d="M7 12h10" />
  </svg>
);

interface FlatScanItem {
  readonly key: string;
  readonly rowId: string;
  readonly sizeId: string;
  readonly code: string;
  readonly name: string;
  readonly color: string;
  readonly fit: string;
  readonly size: string;
  readonly quantity: string;
}

function flattenMatrixRows(rows: readonly SalesMatrixDraftRow[]): FlatScanItem[] {
  const out: FlatScanItem[] = [];
  for (const row of rows) {
    for (const [sizeId, rawQty] of Object.entries(row.sizeQuantities)) {
      const q = rawQty.trim();
      if (!q || q === '0' || q === '-0') continue;
      const sku = row.skus.find(s => s.sizeId === sizeId);
      out.push({
        key: `${row.id}::${sizeId}`,
        rowId: row.id,
        sizeId,
        code: row.product.code,
        name: row.product.name,
        color: row.color?.name ?? '—',
        fit: row.fit?.name ?? '—',
        size: sku?.sizeName ?? sizeId,
        quantity: q,
      });
    }
  }
  return out;
}

export function SalesScanEditablePaneV2(p: {
  controller: DocumentScanController;
  session: V2SalesMatrixSession;
  direction: 'IN' | 'OUT';
  canSwitchDirection?: boolean;
  onSwitchDirection?: (next: 'IN' | 'OUT') => void;
  number?: string;
  busy: boolean;
  onClose: () => void;
  onPendingChange?: (count: number) => void;
}) {
  const state = useSyncExternalStore(p.controller.subscribe, p.controller.getSnapshot, p.controller.getSnapshot);
  const snap = useSyncExternalStore(p.session.subscribe, p.session.getSnapshot, p.session.getSnapshot);
  const isReturn = p.direction === 'IN';

  const [raw, setRaw] = useState('');
  const [feedback, setFeedback] = useState<'idle' | 'success' | 'error'>('idle');
  const [success, setSuccess] = useState<{
    key: string; before: string | null; after: string;
    code: string; name: string; color: string; fit: string; size: string;
  } | null>(null);
  const [failedCode, setFailedCode] = useState('');
  const [failedReason, setFailedReason] = useState('');
  const [pendingCount, setPendingCount] = useState(0);
  const [undoItem, setUndoItem] = useState<{
    rowId: string;
    sizeId: string;
    prevQty: string;
    label: string;
  } | null>(null);

  const paneRef = useRef<HTMLElement>(null);
  const rawRef = useRef('');
  const paused = useRef(false);
  const epoch = useRef(0);
  const pending = useRef(0);
  const attached = useRef(false);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const expectedDraft = useRef<SalesMatrixDraft | null>(null);
  const latest = useRef(p);
  latest.current = p;

  const changeRaw = (value: string) => { rawRef.current = value; setRaw(value); };
  const focusScanInput = (selectAll = false) => {
    requestAnimationFrame(() => {
      const el = paneRef.current?.querySelector<HTMLInputElement>('input[aria-label="扫码条码输入"]');
      if (el) { el.focus({ preventScroll: true }); if (selectAll) el.select(); }
    });
  };
  const pause = (code: string, reason: string) => {
    epoch.current++;
    paused.current = true;
    setFailedCode(code);
    setFailedReason(reason);
    changeRaw('');
    setFeedback('error');
    playErrorBeep();
  };

  useLayoutEffect(() => {
    attached.current = true;
    focusScanInput();
    return () => {
      attached.current = false;
      epoch.current++;
      p.controller.dispose();
      latest.current.onPendingChange?.(0);
    };
  }, [p.controller]);

  useEffect(() => { if (state.phase === 'disposed') p.onClose(); }, [state.phase, p.onClose]);
  useEffect(() => {
    if (feedback !== 'success') return;
    const t = window.setTimeout(() => setFeedback('idle'), 2700);
    return () => window.clearTimeout(t);
  }, [feedback, success]);
  useEffect(() => {
    if (!undoItem) return;
    const t = window.setTimeout(() => setUndoItem(null), 5000);
    return () => window.clearTimeout(t);
  }, [undoItem]);

  const dismiss = () => {
    if (pending.current > 0) return;
    epoch.current++;
    p.controller.dispose();
    p.onClose();
  };

  const resume = (restore: boolean) => {
    epoch.current++;
    paused.current = false;
    expectedDraft.current = p.session.getSnapshot().draft;
    setFeedback('idle');
    changeRaw(restore ? failedCode : '');
    focusScanInput(restore);
  };

  const scan = () => {
    if (p.busy || paused.current || !p.session.canScan) return;
    const submitted = rawRef.current.trim();
    if (!submitted) return;
    const run = epoch.current;
    if (pending.current === 0) expectedDraft.current = p.session.getSnapshot().draft;
    changeRaw('');
    pending.current++;
    latest.current.onPendingChange?.(pending.current);
    setPendingCount(pending.current);
    queue.current = queue.current.catch(() => {}).then(async () => {
      if (!attached.current || run !== epoch.current) return;
      const owner = latest.current;
      const draftBefore = owner.session.getSnapshot().draft;
      if (owner.busy || !owner.session.canScan || draftBefore !== expectedDraft.current) {
        pause(submitted, '当前单据输入或目标已改变，请核对后重新扫描。');
        return;
      }
      const flatBefore = new Map(flattenMatrixRows(draftBefore.rows).map(it => [it.key, it.quantity] as const));
      setFeedback('idle');
      const ok = await owner.controller.scan(submitted);
      if (!attached.current || run !== epoch.current || owner.controller.getSnapshot().phase === 'disposed') return;
      if (ok) {
        const draftAfter = owner.session.getSnapshot().draft;
        expectedDraft.current = draftAfter;
        const flatAfter = flattenMatrixRows(draftAfter.rows);
        const changed = flatAfter.find(it => flatBefore.get(it.key) !== it.quantity);
        if (changed) {
          setSuccess({
            key: changed.key,
            before: flatBefore.get(changed.key) ?? null,
            after: changed.quantity,
            code: changed.code,
            name: changed.name,
            color: changed.color,
            fit: changed.fit,
            size: changed.size,
          });
          setFeedback('success');
        }
        focusScanInput();
      } else {
        pause(submitted, owner.controller.getSnapshot().message);
      }
    }).catch(() => {
      if (attached.current && run === epoch.current) pause(submitted, '本次扫码未完成，未自动重试，请核对后重新扫描。');
    }).finally(() => {
      pending.current = Math.max(0, pending.current - 1);
      if (attached.current) {
        setPendingCount(pending.current);
        latest.current.onPendingChange?.(pending.current);
      }
      if (pending.current === 0) expectedDraft.current = null;
    });
  };

  const failed = feedback === 'error';

  useEffect(() => {
    if (state.phase === 'disposed' || !failed) return;
    requestAnimationFrame(() => {
      paneRef.current?.querySelector<HTMLButtonElement>('[data-scan-retry="true"]')?.focus();
    });
  }, [state.phase, failed]);

  useEffect(() => {
    if (state.phase === 'disposed' || feedback !== 'success' || !success?.key) return;
    requestAnimationFrame(() => {
      paneRef.current?.querySelector<HTMLElement>('.td-scan-prod-cell.is-latest')?.scrollIntoView({ block: 'nearest' });
    });
  }, [state.phase, feedback, success?.key, success?.after]);

  const flatRows = useMemo(() => {
    const items = flattenMatrixRows(snap.draft.rows);
    if (!success?.key) return items;
    // Pin the latest scanned item to row 1
    const idx = items.findIndex(it => it.key === success.key);
    if (idx <= 0) return items;
    return [items[idx]!, ...items.slice(0, idx), ...items.slice(idx + 1)];
  }, [snap.draft.rows, success?.key]);

  if (state.phase === 'disposed') return null;

  let totalQty = 0n;
  for (const it of flatRows) {
    if (/^-?[1-9]\d{0,18}$/.test(it.quantity)) {
      try { totalQty += quantity(it.quantity); } catch { /* ignore */ }
    }
  }
  const totalQtyText = totalQty.toString();

  return (
    <aside
      ref={paneRef}
      className="td-scan-pane is-split"
      aria-label="销货扫码录入"
      onKeyDown={e => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          dismiss();
        }
      }}
    >
      <div className="td-scan-head">
        <div className="td-scan-head-title">
          <strong>{isReturn ? '退入扫码录入' : '扫码录入'}</strong>
          <span className="td-scan-doc">{p.number ?? '新增销货单'}</span>
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          {p.canSwitchDirection && p.onSwitchDirection ? (
            <div className="sales-scan-dir-tabs" role="radiogroup" aria-label="扫码方向">
              <button
                type="button"
                role="radio"
                aria-checked={p.direction === 'OUT'}
                className={`sales-scan-dir-tab${p.direction === 'OUT' ? ' is-active' : ''}`}
                disabled={p.busy || pendingCount > 0}
                onClick={() => { if (p.direction !== 'OUT') p.onSwitchDirection!('OUT'); }}
              >
                出库 +1
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={p.direction === 'IN'}
                className={`sales-scan-dir-tab is-return${p.direction === 'IN' ? ' is-active' : ''}`}
                disabled={p.busy || pendingCount > 0}
                onClick={() => { if (p.direction !== 'IN') p.onSwitchDirection!('IN'); }}
              >
                退入 -1
              </button>
            </div>
          ) : null}
          <UiButton type="text" className="nj-close-btn" disabled={pendingCount > 0} onClick={dismiss} aria-label="关闭扫码录入">
            {CLOSE_ICON}
          </UiButton>
        </div>
      </div>

      <div>
        <div className={`td-scan-card is-${feedback}`} role={failed ? 'alert' : 'status'}>
          <div className="td-scan-card__left">
            {failed ? (
              <>
                <div className="td-scan-card__top">
                  <strong>扫码失败 · 已暂停</strong>
                  <span className="td-scan-card__detail" title={failedCode}>{failedCode}</span>
                </div>
                <p className="td-scan-card__detail">{failedReason}</p>
                <div className="td-scan-card__btns">
                  <UiButton data-scan-retry="true" onClick={() => resume(true)}>重新扫码</UiButton>
                  <UiButton onClick={() => resume(false)}>忽略并继续</UiButton>
                </div>
              </>
            ) : feedback === 'success' && success ? (
              <>
                <div className="td-scan-card__top">
                  <strong>✓ {success.before === null ? (isReturn ? '新增退货' : '新增成功') : (isReturn ? '退货 -1' : '数量 +1')}</strong>
                  <span className="td-scan-card__delta">
                    {success.before === null ? `当前 ${success.after} 件` : `${success.before} → ${success.after}`}
                  </span>
                </div>
                <p className="td-scan-card__prod">{success.code} {success.name}</p>
                <p className="td-scan-card__spec">{success.color} / {success.fit} / {success.size}</p>
              </>
            ) : (
              <>
                <div className="td-scan-card__top">
                  <strong>{state.phase === 'loading' ? '正在核对条码…' : pendingCount > 0 ? '已接收条码，等待核对…' : '待扫码'}</strong>
                </div>
                <p className="td-scan-card__detail">
                  {p.busy
                    ? '正在提交，请稍候'
                    : pendingCount > 1
                      ? `已接收 ${pendingCount} 次扫码，正在按顺序核对`
                      : isReturn
                        ? '扫描条码并回车，按退货（-1）连续录入'
                        : '扫描条码并回车，自动录入并带出客户价'}
                </p>
              </>
            )}
          </div>
          <div className="td-scan-total" aria-label={`当前总数量 ${totalQtyText}`}>
            <strong style={totalQtyText.length >= 8 ? { fontSize: 22 } : totalQtyText.length >= 5 ? { fontSize: 32 } : undefined}>
              {totalQtyText}
            </strong>
          </div>
        </div>

        <div className="td-scan-input-box">
          <span className="td-meta-label">条码</span>
          <UiFilterInput
            value={raw}
            onChange={changeRaw}
            disabled={p.busy || failed || !p.session.canScan}
            prefix={SCAN_PREFIX_ICON}
            placeholder={failed ? '扫码已暂停，请先处理异常' : '扫描条码回车自动录入，清空后可连续扫下一件'}
            onPressEnter={e => { if (!e.nativeEvent.isComposing && e.keyCode !== 229) scan(); }}
            aria-label="扫码条码输入"
          />
        </div>
      </div>

      {undoItem && !p.busy ? (
        <div className="td-scan-undo-wrap">
          <UiAlertBar
            tone="info"
            actions={
              <UiButton
                onClick={() => {
                  p.session.setRowSizeQuantity(undoItem.rowId, undoItem.sizeId, undoItem.prevQty);
                  setUndoItem(null);
                }}
              >
                撤回
              </UiButton>
            }
          >
            已移除「{undoItem.label}」（5 秒内可撤回）
          </UiAlertBar>
        </div>
      ) : null}

      <div className="td-scan-list-wrap">
        <div className="td-scan-list-head">
          <strong>录入明细</strong>
          <span>{flatRows.length} 条明细</span>
        </div>
        {flatRows.length === 0 ? (
          <div className="td-scan-empty">暂无录入明细。扫码后会出现在这里。</div>
        ) : (
          <UiDetailTable
            rowKey={r => r.key}
            data={flatRows}
            scroll={{ y: 420 }}
            columns={[
              {
                title: '款号／商品名称',
                dataIndex: 'code',
                width: 178,
                ellipsis: true,
                render: (_: unknown, it) => {
                  const isLatest = success?.key === it.key;
                  return (
                    <span className={`td-scan-prod-cell ${isLatest ? 'is-latest' : ''}`}>
                      <strong>{it.code}</strong>
                      <span>{it.name}</span>
                    </span>
                  );
                },
              },
              { title: '颜色', dataIndex: 'color', width: 56 },
              { title: '版型', dataIndex: 'fit', width: 54 },
              { title: '尺码', dataIndex: 'size', width: 64 },
              {
                title: '数量',
                dataIndex: 'quantity',
                width: 66,
                render: (_: unknown, it) => (
                  <UiFilterInput
                    value={it.quantity}
                    disabled={p.busy}
                    onChange={val => p.session.setRowSizeQuantity(it.rowId, it.sizeId, val)}
                    onPressEnter={() => focusScanInput()}
                    aria-label={`${it.code} ${it.color} ${it.size} 数量`}
                  />
                ),
              },
              {
                title: '操作',
                dataIndex: 'op',
                width: 48,
                render: (_: unknown, it) => (
                  <UiButton
                    type="text"
                    status="danger"
                    disabled={p.busy}
                    onClick={() => {
                      setUndoItem({
                        rowId: it.rowId,
                        sizeId: it.sizeId,
                        prevQty: it.quantity,
                        label: `${it.code} / ${it.color} / ${it.size}`,
                      });
                      p.session.setRowSizeQuantity(it.rowId, it.sizeId, '');
                    }}
                  >
                    删除
                  </UiButton>
                ),
              },
            ]}
          />
        )}
      </div>
    </aside>
  );
}

export function SalesScanReadOnlyPaneV2(p: {
  detail: SalesDetailDto;
  onClose: () => void;
}) {
  const { header, lines } = p.detail.document;
  const statusMeta = header.status === 'APPROVED'
    ? { tone: 'success' as const, label: '已审核', text: '仅查看扫码录入记录，修改前请先弃审。' }
    : header.status === 'DRAFT'
      ? { tone: 'warning' as const, label: '未审核', text: '当前为只读状态，仅查看录入记录。' }
      : { tone: 'warning' as const, label: '已作废', text: '此单已作废，仅查看扫码录入记录。' };
  return (
    <aside
      className="td-scan-pane is-split"
      aria-label="查看扫码记录"
      onKeyDown={e => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          p.onClose();
        }
      }}
    >
      <div className="td-scan-head">
        <div className="td-scan-head-title">
          <strong>查看扫码记录</strong>
          <span className="td-scan-doc">{header.number}</span>
        </div>
        <UiButton type="text" className="nj-close-btn" onClick={p.onClose} aria-label="关闭扫码记录">
          {CLOSE_ICON}
        </UiButton>
      </div>

      <div className="td-scan-undo-wrap">
        <UiAlertBar tone={statusMeta.tone} label={statusMeta.label}>
          {statusMeta.text}
        </UiAlertBar>
      </div>

      <div className="td-scan-list-wrap">
        <div className="td-scan-list-head">
          <strong>录入明细</strong>
          <span>{lines.length} 条明细</span>
        </div>
        {lines.length === 0 ? (
          <div className="td-scan-empty">暂无录入明细。</div>
        ) : (
          <UiDetailTable
            rowKey={r => r.id}
            data={[...lines]}
            scroll={{ y: 520 }}
            columns={[
              {
                title: '款号／商品名称',
                dataIndex: 'snapshot',
                width: 196,
                ellipsis: true,
                render: (_: unknown, line) => (
                  <span className="td-scan-prod-cell">
                    <strong>{line.snapshot.productCode ?? '—'}</strong>
                    <span>{line.snapshot.productName ?? '—'}</span>
                  </span>
                ),
              },
              { title: '颜色', dataIndex: 'color', width: 64, render: (_: unknown, l) => l.snapshot.colorName ?? '—' },
              { title: '版型', dataIndex: 'fit', width: 58, render: (_: unknown, l) => l.snapshot.fitName ?? '—' },
              { title: '尺码', dataIndex: 'size', width: 72, render: (_: unknown, l) => l.snapshot.sizeName ?? '—' },
              { title: '数量', dataIndex: 'quantity', width: 64, align: 'right' as const },
            ]}
          />
        )}
      </div>
    </aside>
  );
}
