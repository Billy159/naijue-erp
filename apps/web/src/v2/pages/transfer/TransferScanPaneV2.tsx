import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { quantity } from '../../../../../../packages/domain/src/values.ts';
import type { DocumentScanController } from '../../../components/document-scan-controller.ts';
import {
  transferProposalLineIdentity,
  type TransferProposal,
  type TransferProposalLine,
  type TransferProposalSession,
  type TransferProposalSnapshot,
} from '../../../current-form/transfer-proposal.ts';
import type { TransferDetailDto } from '../../../transfers/contracts.ts';
import { UiAlertBar, UiButton, UiDetailTable, UiFilterInput } from '../../ui/index.ts';
import { normalizeTransferQuantityInput } from './adapters.ts';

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

export function TransferScanEditablePaneV2(p: {
  controller: DocumentScanController;
  session: TransferProposalSession;
  number?: string;
  busy: boolean;
  onClose: () => void;
  onPendingChange?: (count: number) => void;
}) {
  const state = useSyncExternalStore(p.controller.subscribe, p.controller.getSnapshot, p.controller.getSnapshot);
  const proposal = useSyncExternalStore(p.session.subscribe, p.session.getSnapshot, p.session.getSnapshot);

  const [raw, setRaw] = useState('');
  const [feedback, setFeedback] = useState<'idle' | 'success' | 'error'>('idle');
  const [success, setSuccess] = useState<{
    key: string; before: string | null; after: string;
    code: string; name: string; color: string; fit: string; size: string;
  } | null>(null);
  const [failedCode, setFailedCode] = useState('');
  const [failedReason, setFailedReason] = useState('');
  const [pendingCount, setPendingCount] = useState(0);
  const [undoLine, setUndoLine] = useState<{
    expectedDraft: TransferProposal;
    expectedMatrix: TransferProposalSnapshot['matrixQuantities'];
    previousDraft: TransferProposal;
    previousMatrix: TransferProposalSnapshot['matrixQuantities'];
    label: string;
  } | null>(null);

  const paneRef = useRef<HTMLElement>(null);
  const rawRef = useRef('');
  const paused = useRef(false);
  const epoch = useRef(0);
  const pending = useRef(0);
  const attached = useRef(false);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const expectedDraft = useRef<TransferProposal | null>(null);
  const latest = useRef(p);
  const lastPositiveQty = useRef(new Map<string, string>());
  latest.current = p;

  for (const line of proposal.draft.lines) {
    if (line.sku && /^[1-9]\d{0,18}$/.test(line.quantity)) lastPositiveQty.current.set(line.sku.id, line.quantity);
  }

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
    if (!undoLine) return;
    const t = window.setTimeout(() => setUndoLine(null), 5000);
    return () => window.clearTimeout(t);
  }, [undoLine]);
  useEffect(() => {
    if (!undoLine) return;
    if (p.busy || proposal.replacement || proposal.draft !== undoLine.expectedDraft || proposal.matrixQuantities !== undoLine.expectedMatrix) {
      setUndoLine(null);
    }
  }, [p.busy, proposal.replacement, proposal.draft, proposal.matrixQuantities, undoLine]);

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

  const removeWithUndo = (line: TransferProposalLine, label: string, fromZeroBlur = false) => {
    if (!line.sku) return;
    const before = p.session.getSnapshot();
    const prevPositive = fromZeroBlur ? lastPositiveQty.current.get(line.sku.id) : undefined;
    const previousDraft = prevPositive && line.quantity === '0'
      ? { ...before.draft, lines: before.draft.lines.map(r => (r.sku?.id === line.sku!.id ? { ...r, quantity: prevPositive } : r)) }
      : before.draft;
    if (p.session.removeLine(line.sku.id)) {
      const after = p.session.getSnapshot();
      if (pending.current === 0) expectedDraft.current = after.draft;
      if (!after.replacement) {
        setUndoLine({
          expectedDraft: after.draft,
          expectedMatrix: after.matrixQuantities,
          previousDraft,
          previousMatrix: before.matrixQuantities,
          label,
        });
      }
    }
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
      const draft = owner.session.getSnapshot().draft;
      if (owner.busy || !owner.session.canScan || draft !== expectedDraft.current) {
        pause(submitted, '当前单据输入或目标已改变，请核对后重新扫描。');
        return;
      }
      const before = new Map(draft.lines.map(line => {
        const id = transferProposalLineIdentity(line);
        return [JSON.stringify([id.productId, id.colorId, id.fitId, id.sizeId]), line.quantity] as const;
      }));
      for (const cell of Object.values(owner.session.getSnapshot().matrixQuantities)) {
        const key = JSON.stringify([cell.product.id, cell.colorId, cell.fitId, cell.sizeId]);
        if (!before.has(key) && cell.quantity !== '' && cell.quantity !== '0') before.set(key, cell.quantity);
      }
      for (const prow of owner.session.getSnapshot().pendingRows ?? []) {
        if (prow.color && prow.fit) {
          for (const [sid, val] of Object.entries(prow.sizeQuantities)) {
            const t = val.trim();
            const key = JSON.stringify([prow.product.id, prow.color.id, prow.fit.id, sid]);
            if (t !== '' && t !== '0') {
              try {
                const prev = before.get(key);
                before.set(key, prev ? (quantity(prev) + quantity(t)).toString() : quantity(t).toString());
              } catch { /* ignore */ }
            }
          }
        }
      }
      const previous = (sku: NonNullable<TransferProposalLine['sku']>) =>
        before.get(JSON.stringify([sku.productId, sku.colorId, sku.fitId, sku.sizeId]));
      setFeedback('idle');
      const ok = await owner.controller.scan(submitted);
      if (!attached.current || run !== epoch.current || owner.controller.getSnapshot().phase === 'disposed') return;
      if (ok) {
        const after = owner.session.getSnapshot().draft;
        expectedDraft.current = after;
        const changed = after.lines.find(line => line.sku && previous(line.sku) !== line.quantity);
        if (changed?.sku) {
          const identity = transferProposalLineIdentity(changed);
          const labels = changed.sourceSnapshot;
          setSuccess({
            key: changed.sku.id,
            before: previous(changed.sku) ?? null,
            after: changed.quantity,
            code: labels?.productCode ?? identity.productCode,
            name: labels?.productName ?? identity.productName,
            color: labels?.colorName ?? identity.colorName,
            fit: labels?.fitName ?? identity.fitName,
            size: labels?.sizeName ?? identity.sizeName,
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

  if (state.phase === 'disposed') return null;
  const rows = proposal.draft.lines.filter((l): l is TransferProposalLine & { sku: NonNullable<TransferProposalLine['sku']> } => l.sku !== null);

  const qtyInputs = [
    ...proposal.draft.lines.map(line => line.quantity),
    ...Object.values(proposal.matrixQuantities).map(cell => cell.quantity),
    ...(proposal.pendingRows ?? []).flatMap(row => Object.values(row.sizeQuantities)),
  ];
  let totalQty = 0n;
  for (const rawQty of qtyInputs) {
    if (/^(?:0|[1-9]\d{0,18})$/.test(rawQty)) {
      try { totalQty += quantity(rawQty); } catch { /* ignore */ }
    }
  }
  const totalQtyText = totalQty.toString();

  return (
    <aside
      ref={paneRef}
      className="td-scan-pane is-split"
      aria-label="调拨扫码录入"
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
          <strong>扫码录入</strong>
          <span className="td-scan-doc">{p.number ?? '新增调拨单'}</span>
        </div>
        <UiButton type="text" className="nj-close-btn" disabled={pendingCount > 0} onClick={dismiss} aria-label="关闭扫码录入">
          {CLOSE_ICON}
        </UiButton>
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
                  <strong>✓ {success.before === null ? '新增成功' : '数量 +1'}</strong>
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
                  {p.busy ? '正在提交，请稍候' : pendingCount > 1 ? `已接收 ${pendingCount} 次扫码，正在按顺序核对` : '扫描条码并回车，等待下一件商品'}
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

      {undoLine && !p.busy ? (
        <div className="td-scan-undo-wrap">
          <UiAlertBar
            tone="info"
            actions={
              <UiButton
                onClick={() => {
                  if (p.session.restoreSnapshot(undoLine.expectedDraft, undoLine.expectedMatrix, undoLine.previousDraft, undoLine.previousMatrix)) {
                    if (pending.current === 0) expectedDraft.current = p.session.getSnapshot().draft;
                  }
                  setUndoLine(null);
                }}
              >
                撤回
              </UiButton>
            }
          >
            已删除「{undoLine.label}」（5 秒内可撤回）
          </UiAlertBar>
        </div>
      ) : null}

      <div className="td-scan-list-wrap">
        <div className="td-scan-list-head">
          <strong>录入明细</strong>
          <span>{rows.length} 条明细</span>
        </div>
        {rows.length === 0 ? (
          <div className="td-scan-empty">暂无录入明细。扫码后会出现在这里。</div>
        ) : (
          <UiDetailTable
            rowKey={r => r.sku.id}
            data={rows}
            scroll={{ y: 420 }}
            columns={[
              {
                title: '款号／商品名称',
                dataIndex: 'sku',
                width: 178,
                ellipsis: true,
                render: (_: unknown, line) => {
                  const identity = transferProposalLineIdentity(line);
                  const labels = line.sourceSnapshot;
                  const code = labels?.productCode ?? identity.productCode;
                  const name = labels?.productName ?? identity.productName;
                  const isLatest = success?.key === line.sku.id;
                  return (
                    <span className={`td-scan-prod-cell ${isLatest ? 'is-latest' : ''}`}>
                      <strong>{code}</strong>
                      <span>{name}</span>
                    </span>
                  );
                },
              },
              {
                title: '颜色',
                dataIndex: 'color',
                width: 56,
                render: (_: unknown, line) => line.sourceSnapshot?.colorName ?? transferProposalLineIdentity(line).colorName,
              },
              {
                title: '版型',
                dataIndex: 'fit',
                width: 54,
                render: (_: unknown, line) => line.sourceSnapshot?.fitName ?? transferProposalLineIdentity(line).fitName,
              },
              {
                title: '尺码',
                dataIndex: 'size',
                width: 64,
                render: (_: unknown, line) => line.sourceSnapshot?.sizeName ?? transferProposalLineIdentity(line).sizeName,
              },
              {
                title: '数量',
                dataIndex: 'quantity',
                width: 66,
                render: (_: unknown, line) => {
                  const identity = transferProposalLineIdentity(line);
                  const code = line.sourceSnapshot?.productCode ?? identity.productCode;
                  const color = line.sourceSnapshot?.colorName ?? identity.colorName;
                  const size = line.sourceSnapshot?.sizeName ?? identity.sizeName;
                  const label = [code, color, size].join(' / ');
                  return (
                    <UiFilterInput
                      value={line.quantity}
                      disabled={p.busy}
                      onChange={val => p.session.setQuantity(line.sku.id, normalizeTransferQuantityInput(val))}
                      onBlur={() => { if (line.quantity === '0') removeWithUndo(line, label, true); }}
                      onPressEnter={() => focusScanInput()}
                      aria-label={`${label} 数量`}
                    />
                  );
                },
              },
              {
                title: '操作',
                dataIndex: 'op',
                width: 48,
                render: (_: unknown, line) => {
                  const identity = transferProposalLineIdentity(line);
                  const label = [
                    line.sourceSnapshot?.productCode ?? identity.productCode,
                    line.sourceSnapshot?.colorName ?? identity.colorName,
                    line.sourceSnapshot?.sizeName ?? identity.sizeName,
                  ].join(' / ');
                  return (
                    <UiButton type="text" status="danger" disabled={p.busy} onClick={() => removeWithUndo(line, label, false)}>
                      删除
                    </UiButton>
                  );
                },
              },
            ]}
          />
        )}
      </div>
    </aside>
  );
}

export function TransferScanReadOnlyPaneV2(p: {
  detail: TransferDetailDto;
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
