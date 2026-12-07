import { createPortal } from 'react-dom';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { ReadScope } from '../../../loading/read-scope.ts';
import {
  purchaseBusinessTypeLabels, purchaseStatusLabels,
  type PurchaseDetailDto,
} from '../../../purchases/contracts.ts';
import { entityId, version as domainVersion } from '../../../../../../packages/domain/src/values.ts';
import { compareSizeGroupRank } from '../../../../../../packages/domain/src/size-group-order.ts';
import type { PurchaseHttpClient } from '../../../purchases/http-client.ts';
import { DocumentOutputActions } from '../../../components/document-output.tsx';
import { purchaseDocumentOutput } from '../../../components/document-output-contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { transferCount } from '../../../transfers/format.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import { FullCategoryTags } from './category-tags.tsx';
import { DocumentDetailBack } from './document-detail-back.tsx';
import { DocumentDetailFooter, DocumentDetailSummary } from './document-detail-footer.tsx';
import { DocumentHistoryDialog } from './document-history-dialog.tsx';
import { formatExactMoney } from './document-list-totals.tsx';
import { DocumentLabelHeaderActions, DocumentRowLabelTrigger, type DocumentLabelLineInput } from '../labels/document-label-actions.tsx';

function PurchaseScanReadOnly(p: { detail: PurchaseDetailDto; anchor: HTMLButtonElement; close: () => void }) {
  const closeBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeBtn.current?.focus({ preventScroll: true });
    return () => { if (p.anchor.isConnected) p.anchor.focus({ preventScroll: true }); };
  }, [p.anchor]);
  const { header, lines } = p.detail.document;
  const hint = header.status === 'APPROVED' ? '已审核，仅查看录入记录（如需修改请先弃审）' : '此单已作废，仅查看录入记录';
  return createPortal(
    <aside id="transfer-scan-drawer" data-purchase-scanner="" role="dialog" aria-label="查看扫码记录" data-read-only="" onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); p.close(); } }}>
      <header className="tsd-header"><h2>查看扫码记录</h2><span className="tsd-doc">{header.number}</span><button type="button" className="tsd-close" aria-label="关闭扫码记录" ref={closeBtn} onClick={p.close}>×</button></header>
      <p className="hint" style={{ margin: '0 0 8px' }}>{hint}</p>
      <div className="tsd-list-title"><h3>录入明细</h3><span>{lines.length} 条明细</span></div>
      <div className="tsd-read-table" role="table" aria-label="进货扫码录入明细">
        <div className="tsd-grid-head" role="row">{['款号／商品名称', '颜色', '版型', '尺码', '单价', '数量'].map(l => <span role="columnheader" key={l}>{l}</span>)}</div>
        <div className="tsd-list" role="rowgroup">
          {lines.map(ln => (
            <div className="tsd-row" role="row" key={ln.id} title={[ln.snapshot.productCode ?? '—', ln.snapshot.productName ?? '—', ln.snapshot.colorName ?? '—', ln.snapshot.fitName ?? '—', ln.snapshot.sizeName ?? '—', '单价 ' + formatExactMoney(ln.unitPrice)].join(' / ')}>
              <span className="tsd-product" role="cell"><strong>{ln.snapshot.productCode ?? '—'}</strong><span>{ln.snapshot.productName ?? '—'}</span></span>
              <span role="cell">{ln.snapshot.colorName ?? '—'}</span>
              <span role="cell">{ln.snapshot.fitName ?? '—'}</span>
              <span className="tsd-size" role="cell">{ln.snapshot.sizeName ?? '—'}</span>
              <span className="tsd-price" role="cell">{formatExactMoney(ln.unitPrice)}</span>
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
  viewProduct?: (product: { id: string; label: string }) => void;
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
  const [rowPage, setRowPage] = useState(1);
  const pendingUnapproveRef = useRef<{ readonly requestKey: string; readonly targetKey: string } | null>(null);
  useEffect(() => { setRowPage(1); }, [header.id]);

  const sections = useMemo(() => {
    const skuMap = new Map<string, PurchaseDetailDto['catalog']['skus'][number]>(p.detail.catalog.skus.map(s => [s.skuId, s]));
    const groupMap = new Map<string, PurchaseDetailDto['catalog']['sizeGroups'][number]>(p.detail.catalog.sizeGroups.map(g => [g.sizeGroupId, g]));
    const rowsByGroup = new Map<string, Map<string, { key: string; productId: string | null; code: string; name: string; color: string; fit: string; unitPrice: string; qtyBySize: Map<string, bigint>; labelLines: DocumentLabelLineInput[]; amount: bigint; netQty: bigint }>>();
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
        row = {
          key: rKey,
          productId: cat?.productId ?? null,
          code: ln.snapshot.productCode ?? cat?.productCode ?? '—',
          name: ln.snapshot.productName ?? cat?.productName ?? '—',
          color: ln.snapshot.colorName ?? cat?.colorName ?? '—',
          fit: ln.snapshot.fitName ?? cat?.fitName ?? '—',
          unitPrice: ln.unitPrice,
          qtyBySize: new Map(),
          labelLines: [],
          amount: 0n,
          netQty: 0n,
        };
        gRows.set(rKey, row);
      }
      row.qtyBySize.set(sizeKey, (row.qtyBySize.get(sizeKey) ?? 0n) + q);
      const absQty = Math.abs(Number(ln.quantity)) || 0;
      if (absQty > 0) {
        row.labelLines.push({
          skuId: ln.skuId,
          productCode: row.code,
          productName: row.name,
          colorName: row.color,
          fitName: row.fit,
          sizeName: sizeLabel,
          quantity: absQty,
        });
      }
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
    }).sort((a, b) => compareSizeGroupRank(
      groupMap.get(a.id) ?? (a.id === 'other' ? null : a.name),
      groupMap.get(b.id) ?? (b.id === 'other' ? null : b.name),
    ));
  }, [p.detail]);

  const columns = Math.max(0, ...sections.map(sec => sec.members.length));
  const allRows = useMemo(() => sections.flatMap(sec => sec.rows.map(row => ({ secId: sec.id, row }))), [sections]);
  const visibleRowKeys = useMemo(
    () => new Set(allRows.slice((rowPage - 1) * 60, rowPage * 60).map(item => `${item.secId}:${item.row.key}`)),
    [allRows, rowPage],
  );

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
  const readOnlyField = (label: string, value: string | null) => (
    <div className="tc-gold-field">
      <span>{label}</span>
      <strong className="tc-doc-number-value" title={value ?? ''}>{value ?? '—'}</strong>
    </div>
  );
  const netQtyFormatted = metrics.netQty < 0n
    ? '-' + transferCount((-metrics.netQty).toString())
    : transferCount(metrics.netQty.toString());

  return (
    <section className="tc-workbench tc-editor transfer-editor purchase-editor">
      <div className="tc-head">
        <DocumentDetailBack onBack={p.back} disabled={busy} />
        <h1>查看进货单</h1>
        <span className="tc-status" data-document-status={header.status === 'APPROVED' ? 'effective' : 'void'}>
          {purchaseStatusLabels[header.status]}
        </span>
        {header.status === 'APPROVED' && <span id="tc-save-state">已审核，修改前请先弃审</span>}
        <div className="actions">
          {header.status !== 'VOID' && (
            <DocumentLabelHeaderActions
              mode="BOTH"
              documentNumber={header.number}
              lines={lines.map(ln => ({
                skuId: ln.skuId,
                productCode: ln.snapshot.productCode ?? '',
                productName: ln.snapshot.productName ?? '',
                colorName: ln.snapshot.colorName ?? '',
                fitName: ln.snapshot.fitName ?? '',
                sizeName: ln.snapshot.sizeName ?? '',
                quantity: Math.abs(Number(ln.quantity)) || 0,
              })).filter(x => x.quantity > 0)}
            />
          )}
          {header.status === 'APPROVED' && (
            <button type="button" className="btn" disabled={busy} onClick={() => setConfirmUnapprove(true)}>弃审</button>
          )}
          <DocumentOutputActions sourceKey={`purchase:${header.id}:${header.version}`} getDocument={() => output} />
          <button type="button" className="btn tc-secondary-action" disabled={busy} onClick={() => setHistoryOpen(true)}>操作历史</button>
        </div>
      </div>

      <div className="tc-doc-header">
        <div className="tc-gold-doc-fields">
          {readOnlyField('单据日期', header.businessDate)}
          {readOnlyField('业务类型', purchaseBusinessTypeLabels[header.businessType])}
          {readOnlyField('供应商', p.detail.references.supplierName)}
          {readOnlyField('仓库', p.detail.references.warehouseName)}
          {readOnlyField('单号', header.number)}
          {readOnlyField('负责人', p.detail.references.responsibleName)}
          <div className="tc-gold-entry-actions">
            <button type="button" className="btn primary" aria-haspopup="dialog" aria-expanded={Boolean(scanAnchor)} onClick={e => setScanAnchor(e.currentTarget)}>查看扫码记录</button>
          </div>
        </div>
      </div>

      <div id="tc-error" role="alert">{error}</div>
      {header.status === 'VOID' && <div className="tc-readonly">此单已作废，仅可查看历史。</div>}
      {Boolean(header.note?.trim()) && (
        <label className="tc-note-row">
          <span>备注</span>
          <span className="tc-note-read">{header.note}</span>
        </label>
      )}

      <div className="tc-layout mx-transfer-layout">
        <div className="tc-main">
          <div className="tc-section-head">
            <strong>进货明细</strong>
            <span id="tc-lines-hint" />
          </div>
          <div id="tc-lines" className="mx-results" tabIndex={0} aria-label="进货数量矩阵，可横向与纵向滚动">
            {sections.map(sec => {
              const secRows = sec.rows.filter(row => visibleRowKeys.has(`${sec.id}:${row.key}`));
              if (!secRows.length) return null;
              const members = [...sec.members];
              const noSize = members.length < columns && members.at(-1)?.name === '无尺码' ? members.pop() : undefined;
              const displayMembers = [
                ...members,
                ...Array.from({ length: Math.max(0, columns - sec.members.length) }, () => null),
                ...(noSize ? [noSize] : []),
              ];
              return (
                <section key={sec.id} className="mx-section" style={{ '--mx-table-width': `${674 + columns * 52}px` } as CSSProperties}>
                  <table className="mx-table">
                    <colgroup>
                      <col style={{ width: 240 }} />
                      <col style={{ width: 68 }} />
                      <col style={{ width: 72 }} />
                      {Array.from({ length: columns }, (_, i) => <col key={i} style={{ width: 52 }} />)}
                      <col style={{ width: 52 }} />
                      <col style={{ width: 78 }} />
                      <col style={{ width: 84 }} />
                      <col style={{ width: 80 }} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th className="mx-product">款号／商品名称</th>
                        <th className="tc-color mx-color">颜色</th>
                        <th className="mx-fit-col">版型</th>
                        {displayMembers.map((m, idx) => (
                          m ? <th key={m.sizeId} data-size-id={m.sizeId}>{m.name}</th> : <th key={'gap-' + idx} className="mx-size-gap" aria-hidden />
                        ))}
                        <th className="tc-subtotal">小计</th>
                        <th className="purchase-col-price">单价</th>
                        <th className="purchase-col-amount">金额</th>
                        <th className="ui-action-cell">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {secRows.map(row => (
                        <tr key={row.key} data-mx-row={row.key}>
                          <td className="mx-product">
                            <span className="mx-product-line">
                              <strong title={row.code}>{row.code}</strong>
                              <span title={row.name}>{row.name}</span>
                            </span>
                          </td>
                          <td className="tc-color mx-color" title={row.color}>{row.color}</td>
                          <td className="mx-fit-col" title={row.fit}>{row.fit}</td>
                          {displayMembers.map((m, idx) => {
                            if (!m) return <td key={'gap-' + idx} className="mx-size-gap" aria-hidden />;
                            const q = row.qtyBySize.get(m.sizeId) ?? 0n;
                            return <td key={m.sizeId} className={q < 0n ? 'purchase-neg' : undefined}>{q === 0n ? '' : q.toString()}</td>;
                          })}
                          <td className={'tc-subtotal' + (row.netQty < 0n ? ' purchase-neg' : '')}>{row.netQty.toString()}</td>
                          <td className="purchase-col-price">{formatExactMoney(row.unitPrice)}</td>
                          <td className={'purchase-col-amount' + (row.amount < 0n ? ' purchase-neg' : '')}>{formatExactMoney(row.amount.toString())}</td>
                          <td className="ui-action-cell">
                            <div className="mx-actions">
                              {p.viewProduct && row.productId && (
                                <button
                                  type="button"
                                  className="btn"
                                  data-t="detail"
                                  data-document-product
                                  onClick={() => p.viewProduct?.({ id: row.productId!, label: `${row.code} ${row.name}` })}
                                >
                                  查看
                                </button>
                              )}
                              {header.status !== 'VOID' && row.labelLines.length > 0 && (
                                <DocumentRowLabelTrigger
                                  mode="BOTH"
                                  rowTitle={`${row.code} ${row.color}/${row.fit}`}
                                  lines={row.labelLines}
                                />
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              );
            })}
          </div>
          <DocumentDetailFooter
            id="tc-totals"
            pagination={allRows.length > 60 && (
              <nav aria-label="进货明细分页">
                <button type="button" className="btn" disabled={rowPage <= 1} onClick={() => setRowPage(rowPage - 1)}>上一页</button>
                <span>第 {rowPage} / {Math.ceil(allRows.length / 60)} 页</span>
                <button type="button" className="btn" disabled={rowPage * 60 >= allRows.length} onClick={() => setRowPage(rowPage + 1)}>下一页</button>
              </nav>
            )}
          >
            <DocumentDetailSummary styles={metrics.styles} quantity={netQtyFormatted}>
              {p.detail.categorySummary && p.detail.categorySummary.items.length > 0 && (
                <FullCategoryTags summary={p.detail.categorySummary} />
              )}
              {metrics.retQty > 0n && (
                <span>
                  进货 {transferCount(metrics.inQty.toString())}件 · 退货 <span className="purchase-neg">{transferCount(metrics.retQty.toString())}</span>件
                </span>
              )}
            </DocumentDetailSummary>
            <div className="sale-summary-primary sale-summary-financial">
              <strong className={header.totalAmount.startsWith('-') ? 'purchase-neg' : undefined}>
                应付净额 {formatExactMoney(header.totalAmount)}
              </strong>
            </div>
          </DocumentDetailFooter>
        </div>
      </div>

      {confirmUnapprove && (
        <ConfirmDialog variant="transfer" title="确认弃审这张进货单吗？" confirmLabel="确认弃审" onCancel={() => setConfirmUnapprove(false)} onConfirm={() => void doUnapprove()} confirmDisabled={busy}>
          <p>弃审后将按原明细反向回滚「{p.detail.references.warehouseName}」库存，单据恢复为未审核草稿并可直接修改。</p>
        </ConfirmDialog>
      )}
      {scanAnchor && <PurchaseScanReadOnly detail={p.detail} anchor={scanAnchor} close={() => setScanAnchor(null)} />}
      {historyOpen && (
        <DocumentHistoryDialog
          scope={p.scope} variant="transfer" title="进货单操作历史"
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
