import { createPortal } from 'react-dom';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReadScope } from '../../../loading/read-scope.ts';
import {
  formatPurchaseMoney, purchaseBusinessTypeLabels, purchaseStatusLabels,
  type PurchaseDetailDto,
} from '../../../purchases/contracts.ts';
import { entityId, version as domainVersion } from '../../../../../../packages/domain/src/values.ts';
import type { PurchaseHttpClient } from '../../../purchases/http-client.ts';
import { DocumentOutputActions } from '../../../components/document-output.tsx';
import { purchaseDocumentOutput } from '../../../components/document-output-contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { transferCount } from '../../../transfers/format.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { DocumentDetailFooter } from './document-detail-footer.tsx';
import { DocumentHistoryDialog } from './document-history-dialog.tsx';

function PurchaseScanReadOnly(p: { detail: PurchaseDetailDto; anchor: HTMLButtonElement; close: () => void }) {
  const closeBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeBtn.current?.focus({ preventScroll: true });
    return () => { if (p.anchor.isConnected) p.anchor.focus({ preventScroll: true }); };
  }, [p.anchor]);
  const { header, lines } = p.detail.document;
  const hint = header.status === 'APPROVED' ? '已审核，仅查看录入记录（如需修改请先弃审）' : '此单已作废，仅查看录入记录';
  return createPortal(
    <aside id="transfer-scan-drawer" role="dialog" aria-label="查看扫码记录" data-read-only="" onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); p.close(); } }}>
      <header className="tsd-header"><h2>查看扫码记录</h2><span className="tsd-doc">{header.number}</span><button type="button" className="tsd-close" aria-label="关闭扫码记录" ref={closeBtn} onClick={p.close}>×</button></header>
      <p className="hint" style={{ margin: '0 0 8px' }}>{hint}</p>
      <div className="tsd-list-title"><h3>录入明细</h3><span>{lines.length} 条明细</span></div>
      <div className="tsd-read-table" role="table" aria-label="进货扫码录入明细">
        <div className="tsd-grid-head" role="row">{['款号／商品名称', '颜色', '版型', '尺码', '数量'].map(l => <span role="columnheader" key={l}>{l}</span>)}</div>
        <div className="tsd-list" role="rowgroup">
          {lines.map(ln => (
            <div className="tsd-row" role="row" key={ln.id}>
              <span className="tsd-product" role="cell"><strong>{ln.snapshot.productCode ?? '—'}</strong><span>{ln.snapshot.productName ?? '—'}</span></span>
              <span role="cell">{ln.snapshot.colorName ?? '—'}</span>
              <span role="cell">{ln.snapshot.fitName ?? '—'}</span>
              <span className="tsd-size" role="cell">{ln.snapshot.sizeName ?? '—'}</span>
              <span className={'tsd-read-quantity' + (ln.quantity.startsWith('-') ? ' purchase-neg' : '')} role="cell">{ln.quantity}</span>
            </div>
          ))}
        </div>
      </div>
    </aside>,
    document.body,
  );
}

export function PurchasesDetail(p: {
  scope: ReadScope;
  client: PurchaseHttpClient;
  detail: PurchaseDetailDto;
  newRequestKey: () => string;
  back: () => void;
  onUnapproved: (id: string) => void;
  notify: (msg: string) => void;
  denied: (error: HttpQueryError) => void;
}) {
  const { header, lines } = p.detail.document;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmUnapprove, setConfirmUnapprove] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [scanAnchor, setScanAnchor] = useState<HTMLButtonElement | null>(null);
  const pendingUnapproveRef = useRef<{ readonly requestKey: string; readonly targetKey: string } | null>(null);

  const sections = useMemo(() => {
    const skuMap = new Map<string, PurchaseDetailDto['catalog']['skus'][number]>(p.detail.catalog.skus.map(s => [s.skuId, s]));
    const groupMap = new Map<string, PurchaseDetailDto['catalog']['sizeGroups'][number]>(p.detail.catalog.sizeGroups.map(g => [g.sizeGroupId, g]));
    const rowsByGroup = new Map<string, Map<string, { key: string; code: string; name: string; color: string; fit: string; unitPrice: string; qtyBySize: Map<string, bigint>; amount: bigint; netQty: bigint }>>();
    const sizeLabelsByGroup = new Map<string, Map<string, string>>();
    for (const ln of lines) {
      const cat = skuMap.get(ln.skuId);
      const gid = cat?.sizeGroupId ?? 'other';
      const sizeKey = cat?.sizeId ?? (ln.snapshot.sizeName ?? '无尺码');
      const sizeLabel = ln.snapshot.sizeName ?? '无尺码';
      let gSizeLabels = sizeLabelsByGroup.get(gid);
      if (!gSizeLabels) { gSizeLabels = new Map(); sizeLabelsByGroup.set(gid, gSizeLabels); }
      if (!gSizeLabels.has(sizeKey)) gSizeLabels.set(sizeKey, sizeLabel);
      let gRows = rowsByGroup.get(gid);
      if (!gRows) { gRows = new Map(); rowsByGroup.set(gid, gRows); }
      const q = BigInt(ln.quantity);
      const sign = q < 0n ? 'OUT' : 'IN';
      const rKey = JSON.stringify([cat?.productId ?? ln.snapshot.productCode, cat?.colorId ?? ln.snapshot.colorName, cat?.fitId ?? ln.snapshot.fitName, ln.unitPrice, sign]);
      let row = gRows.get(rKey);
      if (!row) {
        row = { key: rKey, code: ln.snapshot.productCode ?? cat?.productCode ?? '—', name: ln.snapshot.productName ?? cat?.productName ?? '—', color: ln.snapshot.colorName ?? cat?.colorName ?? '—', fit: ln.snapshot.fitName ?? cat?.fitName ?? '—', unitPrice: ln.unitPrice, qtyBySize: new Map(), amount: 0n, netQty: 0n };
        gRows.set(rKey, row);
      }
      row.qtyBySize.set(sizeKey, (row.qtyBySize.get(sizeKey) ?? 0n) + q);
      row.netQty += q;
      row.amount += BigInt(ln.lineAmount);
    }
    return [...rowsByGroup.entries()].map(([gid, rMap]) => {
      const group = groupMap.get(gid);
      const members: Array<{ readonly sizeId: string; readonly name: string }> = group ? group.members.map(m => ({ sizeId: m.sizeId, name: m.name })) : [];
      const seen = new Set<string>(members.map(m => m.sizeId));
      const extraLabels = sizeLabelsByGroup.get(gid);
      if (extraLabels) {
        for (const [sizeId, name] of extraLabels) {
          if (!seen.has(sizeId)) { seen.add(sizeId); members.push({ sizeId, name }); }
        }
      }
      return { id: gid, name: group?.name ?? '尺码', members, rows: [...rMap.values()] };
    });
  }, [p.detail]);

  const metrics = useMemo(() => {
    let inQty = 0n, retQty = 0n;
    const products = new Set<string>();
    for (const ln of lines) {
      const q = BigInt(ln.quantity);
      if (q > 0n) inQty += q; else retQty -= q;
      products.add(ln.snapshot.productCode ?? ln.skuId);
    }
    return { styles: products.size, inQty, retQty, netQty: inQty - retQty };
  }, [lines]);

  const doUnapprove = async () => {
    setBusy(true); setError('');
    const targetKey = `${header.id}:${header.version}`;
    const unapproveKey = pendingUnapproveRef.current?.targetKey === targetKey ? pendingUnapproveRef.current.requestKey : p.newRequestKey();
    pendingUnapproveRef.current = { requestKey: unapproveKey, targetKey };
    try {
      await p.client.transition('UNAPPROVE', unapproveKey, header.id, header.version, p.scope.signal);
      pendingUnapproveRef.current = null;
      setConfirmUnapprove(false);
      p.notify('进货单已弃审，库存已回滚，现可直接修改。');
      p.onUnapproved(header.id);
    } catch (err) {
      if (err instanceof HttpQueryError && (['invalid-request', 'forbidden', 'unauthenticated', 'not-found', 'conflict', 'too-large'].includes(err.kind) || (err.status !== null && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429))) {
        pendingUnapproveRef.current = null;
      }
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else setError(err instanceof Error ? err.message : '弃审失败，请刷新后重试。');
    } finally { setBusy(false); }
  };

  const output = useMemo(() => purchaseDocumentOutput(p.detail), [p.detail]);

  return (
    <section className="tc-workbench tc-editor transfer-editor purchase-editor is-readonly">
      <div className="tc-head">
        <button type="button" className="btn" onClick={p.back}>返回列表</button>
        <h1>进货单详情</h1>
        <span className="tc-status" data-document-status={header.status === 'APPROVED' ? 'effective' : 'void'}>{purchaseStatusLabels[header.status]}</span>
        <span className={`purchase-type-pill ${header.businessType === 'RETURN' ? 'is-return' : 'is-purchase'}`}>{purchaseBusinessTypeLabels[header.businessType]}</span>
        <div className="actions">
          <button type="button" className="btn" onClick={e => setScanAnchor(e.currentTarget)}>查看扫码记录</button>
          <button type="button" className="btn" onClick={() => setHistoryOpen(true)}>操作记录</button>
          <DocumentOutputActions sourceKey={`purchase:${header.id}:${header.version}`} getDocument={() => output} />
          {header.status === 'APPROVED' && <button type="button" className="btn" disabled={busy} onClick={() => setConfirmUnapprove(true)}>弃审</button>}
        </div>
      </div>
      <div className="purchase-readonly-grid">
        <div><span>单据编号</span><strong>{header.number}</strong></div>
        <div><span>单据日期</span><strong>{header.businessDate}</strong></div>
        <div><span>供应商</span><strong title={p.detail.references.supplierName}>{p.detail.references.supplierName}</strong></div>
        <div><span>仓库</span><strong title={p.detail.references.warehouseName}>{p.detail.references.warehouseName}</strong></div>
        <div><span>负责人</span><strong>{p.detail.references.responsibleName ?? '—'}</strong></div>
        <div><span>制单人</span><strong>{p.detail.references.createdByName ?? '—'}</strong></div>
        {header.status === 'APPROVED' && <div><span>审核人</span><strong>{p.detail.references.approvedByName ?? '—'}</strong></div>}
        {header.note && <div><span>备注</span><strong title={header.note}>{header.note}</strong></div>}
      </div>
      {error && <div id="tc-error" role="alert">{error}</div>}
      <div className="tc-layout mx-transfer-layout">
        <div className="tc-main">
          <div id="tc-lines" className="mx-results" tabIndex={0} aria-label="进货明细矩阵">
            {sections.map(sec => (
              <section key={sec.id} className="mx-section" style={{ '--mx-table-width': `${670 + sec.members.length * 56}px` } as React.CSSProperties}>
                <table className="mx-table">
                  <colgroup>
                    <col style={{ width: 246 }} /><col style={{ width: 68 }} /><col style={{ width: 64 }} />
                    {sec.members.map(m => <col key={m.sizeId} style={{ width: 56 }} />)}
                    <col style={{ width: 54 }} /><col style={{ width: 92 }} /><col style={{ width: 100 }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th className="mx-product">款号／商品名称</th><th className="mx-color">颜色</th><th className="mx-fit-col">版型</th>
                      {sec.members.map(m => <th key={m.sizeId}>{m.name}</th>)}
                      <th className="purchase-col-subtotal">小计</th><th className="purchase-col-price">进货单价</th><th className="purchase-col-amount">金额</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sec.rows.map(row => (
                      <tr key={row.key}>
                        <td className="mx-product"><span className="mx-product-line"><strong>{row.code}</strong><span>{row.name}</span></span></td>
                        <td className="mx-color">{row.color}</td>
                        <td className="mx-fit-col">{row.fit}</td>
                        {sec.members.map(m => {
                          const q = row.qtyBySize.get(m.sizeId) ?? 0n;
                          return <td key={m.sizeId} className={'tc-num' + (q < 0n ? ' purchase-neg' : '')}>{q === 0n ? '' : q.toString()}</td>;
                        })}
                        <td className={'purchase-col-subtotal' + (row.netQty < 0n ? ' purchase-neg' : '')}>{row.netQty.toString()}</td>
                        <td className="purchase-col-price">¥{formatPurchaseMoney(row.unitPrice)}</td>
                        <td className={'purchase-col-amount' + (row.amount < 0n ? ' purchase-neg' : '')}>¥{formatPurchaseMoney(row.amount.toString())}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            ))}
          </div>
          <DocumentDetailFooter id="tc-totals">
            <div className="purchase-footer-summary">
              <div className="purchase-footer-metrics">
                <span>共 <strong>{metrics.styles}</strong> 款</span>
                <span>进货 <strong>{transferCount(metrics.inQty.toString())}</strong> 件</span>
                {metrics.retQty > 0n && <span>退货 <strong className="purchase-neg">{transferCount(metrics.retQty.toString())}</strong> 件</span>}
                <span>净入库 <strong>{metrics.netQty < 0n ? '-' + transferCount((-metrics.netQty).toString()) : transferCount(metrics.netQty.toString())}</strong> 件</span>
              </div>
              <span className={'purchase-footer-net' + (header.totalAmount.startsWith('-') ? ' is-neg' : '')}>应付净额：¥{formatPurchaseMoney(header.totalAmount)}</span>
            </div>
          </DocumentDetailFooter>
        </div>
      </div>
      {confirmUnapprove && (
        <ConfirmDialog variant="transfer" title="确认弃审这张进货单？" onCancel={() => setConfirmUnapprove(false)} onConfirm={() => void doUnapprove()} confirmDisabled={busy}>
          <p>弃审后将按原明细反向回滚「{p.detail.references.warehouseName}」库存，单据恢复为未审核草稿并进入可编辑状态。</p>
        </ConfirmDialog>
      )}
      {scanAnchor && <PurchaseScanReadOnly detail={p.detail} anchor={scanAnchor} close={() => setScanAnchor(null)} />}
      {historyOpen && (
        <DocumentHistoryDialog
          scope={p.scope} variant="transfer" title="进货单操作记录"
          readPage={async read => {
            const page = await p.client.readHistory(header.id, read.parameters, 20, read.signal);
            return {
              page: page.page, exactTotal: page.exactTotal,
              items: page.items.map(it => ({
                id: entityId('audit', it.id), operationId: entityId('operation', it.operationId),
                actorAccountId: entityId('account', it.actorAccountId), action: it.action, occurredAt: it.occurredAt,
                oldVersion: it.oldVersion === null ? null : domainVersion(it.oldVersion), newVersion: domainVersion(it.newVersion),
              })),
            };
          }}
          close={() => setHistoryOpen(false)} denied={p.denied}
        />
      )}
    </section>
  );
}
