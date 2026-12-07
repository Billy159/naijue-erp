import { useEffect, useMemo, useState } from 'react';
import { createLabelApiClient, type LabelKind, type LabelPrintBatchResult } from './api.ts';
import { LabelPrintModal } from './label-print-modal.tsx';
import { ensureLabelPrintingStyles } from './styles.ts';

export interface DocumentLabelLineInput { readonly skuId: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly fitName: string; readonly sizeName: string; readonly quantity: number; }
export interface DocumentLabelHeaderActionsProps { readonly mode: 'PRICE_ONLY' | 'BOTH'; readonly documentNumber: string; readonly lines: readonly DocumentLabelLineInput[]; readonly disabled?: boolean; readonly disabledReason?: string; }
export interface DocumentRowLabelTriggerProps { readonly mode: 'PRICE_ONLY' | 'BOTH'; readonly rowTitle: string; readonly lines: readonly DocumentLabelLineInput[]; readonly disabled?: boolean; readonly disabledReason?: string; }

function mergeDocumentLabelLines(lines: readonly DocumentLabelLineInput[]): readonly DocumentLabelLineInput[] {
  const bySku = new Map<string, DocumentLabelLineInput>();
  for (const ln of lines) {
    if (!Number.isSafeInteger(ln.quantity) || ln.quantity <= 0) continue;
    const prev = bySku.get(ln.skuId);
    if (prev) bySku.set(ln.skuId, { ...prev, quantity: prev.quantity + ln.quantity });
    else bySku.set(ln.skuId, { ...ln, quantity: ln.quantity });
  }
  return [...bySku.values()];
}

export function DocumentLabelHeaderActions(p: DocumentLabelHeaderActionsProps) {
  const api = useMemo(() => createLabelApiClient(), []);
  const [loadingKind, setLoadingKind] = useState<LabelKind | null>(null);
  const [batch, setBatch] = useState<LabelPrintBatchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { ensureLabelPrintingStyles(); }, []);
  const printableLines = useMemo(() => mergeDocumentLabelLines(p.lines), [p.lines]);
  const openWholeDoc = async (kind: LabelKind) => {
    if (printableLines.length === 0) return;
    setLoadingKind(kind); setError(null);
    try { setBatch(await api.resolvePrintBatch({ labelKind: kind, items: printableLines.map(ln => ({ skuId: ln.skuId, quantity: Math.max(1, Math.round(ln.quantity)) })) })); }
    catch (err) { setError(err instanceof Error ? err.message : '加载标签打印数据失败'); }
    finally { setLoadingKind(null); }
  };
  return (
    <span className="lp-doc-actions">
      <button type="button" className="btn" title={p.disabled ? p.disabledReason : undefined} disabled={p.disabled || loadingKind !== null || printableLines.length === 0} onClick={() => void openWholeDoc('PRICE_TAG')}>{loadingKind === 'PRICE_TAG' ? '准备中…' : '整单打印价格牌'}</button>
      {p.mode === 'BOTH' && <button type="button" className="btn" title={p.disabled ? p.disabledReason : undefined} disabled={p.disabled || loadingKind !== null || printableLines.length === 0} onClick={() => void openWholeDoc('CARE_LABEL')}>{loadingKind === 'CARE_LABEL' ? '准备中…' : '整单打印洗水唛'}</button>}
      {error && <span className="lp-badge lp-badge-danger" role="alert">{error}</span>}
      {batch && <LabelPrintModal api={api} batch={batch} title={`${p.documentNumber} · 整单打印${batch.labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}`} onClose={() => setBatch(null)} />}
    </span>
  );
}

export function DocumentRowLabelTrigger(p: DocumentRowLabelTriggerProps) {
  const api = useMemo(() => createLabelApiClient(), []);
  const mergedLines = useMemo(() => mergeDocumentLabelLines(p.lines), [p.lines]);
  const [pickKind, setPickKind] = useState<LabelKind | null>(null);
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [batch, setBatch] = useState<LabelPrintBatchResult | null>(null);
  useEffect(() => { ensureLabelPrintingStyles(); }, []);
  const openPicker = (kind: LabelKind) => {
    const init: Record<string, string> = {};
    for (const ln of mergedLines) init[ln.skuId] = ln.quantity > 0 ? String(Math.round(ln.quantity)) : '';
    setQtys(init); setError(null); setPickKind(kind);
  };
  const resolveItems = async (kind: LabelKind, items: readonly { skuId: string; quantity: number }[]) => {
    if (items.length === 0) { setError('请至少填写一个尺码的打印张数'); return; }
    setResolving(true); setError(null);
    try { const res = await api.resolvePrintBatch({ labelKind: kind, items }); setPickKind(null); setBatch(res); }
    catch (err) { setError(err instanceof Error ? err.message : '加载标签打印数据失败'); }
    finally { setResolving(false); }
  };
  return (
    <>
      <button type="button" className="lp-link-btn" title={p.disabled ? p.disabledReason : undefined} disabled={p.disabled} onClick={() => openPicker('PRICE_TAG')}>打价格牌</button>
      {p.mode === 'BOTH' && <button type="button" className="lp-link-btn" title={p.disabled ? p.disabledReason : undefined} disabled={p.disabled} onClick={() => openPicker('CARE_LABEL')}>打洗水唛</button>}
      {pickKind && (
        <div className="lp-modal-backdrop" role="dialog" aria-modal="true" aria-label="选码打印">
          <div className="lp-modal-card compact">
            <div className="lp-modal-head"><div><h3 className="lp-modal-title">选码打印{pickKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}</h3><div className="lp-modal-sub">{p.rowTitle}</div></div><button type="button" className="btn" onClick={() => setPickKind(null)} disabled={resolving}>关闭</button></div>
            <div style={{ padding: '12px 18px', overflowY: 'auto' }}>
              {error && <div className="lp-alert lp-alert-danger" style={{ marginBottom: 10 }}>{error}</div>}
              <table className="lp-table">
                <thead><tr><th>尺码</th><th>本单数量</th><th>本次打印张数</th><th className="num">快捷操作</th></tr></thead>
                <tbody>{mergedLines.map(ln => (
                  <tr key={ln.skuId}>
                    <td><strong>{ln.sizeName}</strong></td><td>{ln.quantity}</td>
                    <td><input type="text" inputMode="numeric" className="lp-qty-input" value={qtys[ln.skuId] ?? ''} onChange={e => { const v = e.target.value.trim(); if (v === '' || (/^[0-9]+$/.test(v) && Number(v) <= 1_000_000)) setQtys(prev => ({ ...prev, [ln.skuId]: v })); }} /></td>
                    <td className="num"><button type="button" className="lp-link-btn" disabled={resolving} onClick={() => { const raw = (qtys[ln.skuId] ?? '').trim(); if (raw !== '' && Number(raw) <= 0) { setError('请输入大于 0 的打印张数'); return; } void resolveItems(pickKind, [{ skuId: ln.skuId, quantity: raw === '' ? 1 : Number(raw) }]); }}>只打此码</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <div className="lp-modal-foot">
              <button type="button" className="btn" onClick={() => setPickKind(null)} disabled={resolving}>取消</button>
              <button type="button" className="btn primary" disabled={resolving} onClick={() => void resolveItems(pickKind, mergedLines.map(ln => ({ skuId: ln.skuId, quantity: Number(qtys[ln.skuId] ?? 0) })).filter(it => Number.isSafeInteger(it.quantity) && it.quantity > 0))}>{resolving ? '准备中…' : '预览并打印选中尺码'}</button>
            </div>
          </div>
        </div>
      )}
      {batch && <LabelPrintModal api={api} batch={batch} title={`${p.rowTitle} · 打印${batch.labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}`} onClose={() => setBatch(null)} />}
    </>
  );
}
