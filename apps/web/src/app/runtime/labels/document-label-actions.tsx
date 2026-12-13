import { useEffect, useMemo, useState } from 'react';
import { createLabelApiClient, type LabelKind, type LabelPrintBatchResult } from './api.ts';
import { LabelPrintModal } from './label-print-modal.tsx';
import { ensureLabelPrintingStyles } from './styles.ts';

export interface DocumentLabelLineInput { readonly skuId: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly fitName: string; readonly sizeName: string; readonly quantity: number | string; }
export interface DocumentLabelHeaderActionsProps { readonly mode: 'PRICE_ONLY' | 'BOTH'; readonly documentNumber: string; readonly lines: readonly DocumentLabelLineInput[]; readonly disabled?: boolean; readonly disabledReason?: string; readonly priceTagLabel?: string; readonly hideButtons?: boolean; readonly openPriceTagRef?: { current: (() => void) | null }; }
export interface DocumentRowLabelTriggerProps { readonly mode: 'PRICE_ONLY' | 'BOTH'; readonly rowTitle: string; readonly sessionScope?: string; readonly lines: readonly DocumentLabelLineInput[]; readonly disabled?: boolean; readonly disabledReason?: string; readonly priceTagLabel?: string; }

interface MergedLabelLine { readonly skuId: string; readonly productCode: string; readonly productName: string; readonly colorName: string; readonly fitName: string; readonly sizeName: string; readonly quantity: number; readonly rawQtyText: string; }
function mergeDocumentLabelLines(lines: readonly DocumentLabelLineInput[]): { readonly lines: readonly MergedLabelLine[]; readonly overLimit: boolean } {
  const bySku = new Map<string, Omit<MergedLabelLine, 'quantity' | 'rawQtyText'> & { sum: bigint }>();
  let overLimit = false;
  for (const ln of lines) {
    let q = 0n;
    if (typeof ln.quantity === 'string') {
      const s = ln.quantity.trim().replace(/^-/, '');
      if (!s || s === '0') continue;
      if (!/^[0-9]+$/.test(s)) { overLimit = true; continue; }
      q = BigInt(s);
    } else {
      if (ln.quantity === 0) continue;
      if (!Number.isSafeInteger(ln.quantity) || ln.quantity < 0) { overLimit = true; continue; }
      q = BigInt(ln.quantity);
    }
    const nextSum = (bySku.get(ln.skuId)?.sum ?? 0n) + q;
    if (nextSum > 1_000_000n) overLimit = true;
    bySku.set(ln.skuId, { skuId: ln.skuId, productCode: ln.productCode, productName: ln.productName, colorName: ln.colorName, fitName: ln.fitName, sizeName: ln.sizeName, sum: nextSum });
  }
  return { lines: [...bySku.values()].map(x => ({ skuId: x.skuId, productCode: x.productCode, productName: x.productName, colorName: x.colorName, fitName: x.fitName, sizeName: x.sizeName, quantity: x.sum <= 1_000_000n ? Number(x.sum) : 0, rawQtyText: x.sum.toString() })), overLimit };
}

export function DocumentLabelHeaderActions(p: DocumentLabelHeaderActionsProps) {
  const api = useMemo(() => createLabelApiClient(), []);
  const [loadingKind, setLoadingKind] = useState<LabelKind | null>(null), [batch, setBatch] = useState<{ res: LabelPrintBatchResult; items: readonly { skuId: string; quantity: number }[] } | null>(null), [error, setError] = useState<string | null>(null);
  useEffect(() => { ensureLabelPrintingStyles(); }, []);
  const { lines: printableLines, overLimit } = useMemo(() => mergeDocumentLabelLines(p.lines), [p.lines]);
  const blocked = Boolean(p.disabled || overLimit), blockedReason = p.disabled ? p.disabledReason : overLimit ? '单据存在无效或超过 1,000,000 的明细数量，请拆分或改用单行选码打印' : undefined;
  const openWholeDoc = async (kind: LabelKind) => {
    if (blocked || printableLines.length === 0) return;
    setLoadingKind(kind); setError(null);
    const items = printableLines.map(ln => ({ skuId: ln.skuId, quantity: Math.max(1, Math.round(ln.quantity)) }));
    try { setBatch({ res: await api.resolvePrintBatch({ labelKind: kind, items }), items }); }
    catch (err) { setError(err instanceof Error ? err.message : '加载标签打印数据失败'); }
    finally { setLoadingKind(null); }
  };
  if (p.openPriceTagRef) p.openPriceTagRef.current = (blocked || loadingKind !== null || printableLines.length === 0) ? null : () => { void openWholeDoc('PRICE_TAG'); };
  return (
    <span className="lp-doc-actions">
      {!p.hideButtons && <button type="button" className="btn" title={blockedReason} disabled={blocked || loadingKind !== null || printableLines.length === 0} onClick={() => void openWholeDoc('PRICE_TAG')}>{loadingKind === 'PRICE_TAG' ? '准备中…' : (p.priceTagLabel ?? '整单打印价格牌')}</button>}
      {!p.hideButtons && p.mode === 'BOTH' && <button type="button" className="btn" title={blockedReason} disabled={blocked || loadingKind !== null || printableLines.length === 0} onClick={() => void openWholeDoc('CARE_LABEL')}>{loadingKind === 'CARE_LABEL' ? '准备中…' : '整单打印洗水唛'}</button>}
      {error && <span className="lp-badge lp-badge-danger" role="alert">{error}</span>}
      {batch && <LabelPrintModal api={api} batch={batch.res} requestedItems={batch.items} title={`${p.documentNumber} · 整单打印${batch.res.labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}`} onClose={() => setBatch(null)} />}
    </span>
  );
}

export function DocumentRowLabelTrigger(p: DocumentRowLabelTriggerProps) {
  const api = useMemo(() => createLabelApiClient(), []);
  const { lines: mergedLines } = useMemo(() => mergeDocumentLabelLines(p.lines), [p.lines]);
  const [pickKind, setPickKind] = useState<LabelKind | null>(null), [qtys, setQtys] = useState<Record<string, string>>({}), [resolving, setResolving] = useState(false), [error, setError] = useState<string | null>(null), [batch, setBatch] = useState<{ res: LabelPrintBatchResult; items: readonly { skuId: string; quantity: number }[] } | null>(null);
  useEffect(() => { ensureLabelPrintingStyles(); }, []);
  const openPicker = (kind: LabelKind) => { const init: Record<string, string> = {}; for (const ln of mergedLines) init[ln.skuId] = ln.rawQtyText; setQtys(init); setError(null); setPickKind(kind); };
  const resolveItems = async (kind: LabelKind, items: readonly { skuId: string; quantity: number }[]) => {
    if (items.length === 0) { setError('请至少填写一个尺码的打印张数'); return; }
    setResolving(true); setError(null);
    try { const res = await api.resolvePrintBatch({ labelKind: kind, items }); setPickKind(null); setBatch({ res, items }); }
    catch (err) { setError(err instanceof Error ? err.message : '加载标签打印数据失败'); }
    finally { setResolving(false); }
  };
  const isValidQtyText = (raw: string) => { const t = raw.trim(); return t === '' || (/^[0-9]+$/.test(t) && Number(t) <= 1_000_000); };
  const hasInvalidQty = mergedLines.some(ln => !isValidQtyText(qtys[ln.skuId] ?? ''));
  return (
    <>
      <button type="button" className="lp-link-btn" title={p.disabled ? p.disabledReason : undefined} disabled={p.disabled} onClick={() => openPicker('PRICE_TAG')}>{p.priceTagLabel ?? '打价格牌'}</button>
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
                    <td><strong>{ln.sizeName}</strong></td><td>{ln.rawQtyText}</td>
                    <td><input type="text" inputMode="numeric" className="lp-qty-input" style={!isValidQtyText(qtys[ln.skuId] ?? '') ? { borderColor: '#f53f3f', color: '#cb2634' } : undefined} value={qtys[ln.skuId] ?? ''} onChange={e => { setError(null); setQtys(prev => ({ ...prev, [ln.skuId]: e.target.value })); }} /></td>
                    <td className="num"><button type="button" className="lp-link-btn" disabled={resolving} onClick={() => { const raw = (qtys[ln.skuId] ?? '').trim(); if (!isValidQtyText(raw) || (raw !== '' && Number(raw) <= 0)) { setError('打印张数必须为 1 ~ 1,000,000 之间的正整数'); return; } void resolveItems(pickKind, [{ skuId: ln.skuId, quantity: raw === '' ? 1 : Number(raw) }]); }}>只打此码</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <div className="lp-modal-foot">
              <button type="button" className="btn" onClick={() => setPickKind(null)} disabled={resolving}>取消</button>
              <button type="button" className="btn primary" disabled={resolving} onClick={() => { if (hasInvalidQty) { setError('存在无效或超过 1,000,000 的打印张数，请先修正为整数后再打印'); return; } void resolveItems(pickKind, mergedLines.map(ln => ({ skuId: ln.skuId, quantity: Number((qtys[ln.skuId] ?? '').trim() || 0) })).filter(it => Number.isSafeInteger(it.quantity) && it.quantity > 0)); }}>{resolving ? '准备中…' : '预览并打印选中尺码'}</button>
            </div>
          </div>
        </div>
      )}
      {batch && <LabelPrintModal api={api} batch={batch.res} requestedItems={batch.items} {...(p.sessionScope ? { sessionScope: p.sessionScope } : {})} title={`${p.rowTitle} · 打印${batch.res.labelKind === 'PRICE_TAG' ? '价格牌' : '洗水唛'}`} onClose={() => setBatch(null)} />}
    </>
  );
}
