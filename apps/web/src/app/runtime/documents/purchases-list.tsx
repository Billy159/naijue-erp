import { useEffect, useRef, useState } from 'react';
import type { ReadScope } from '../../../loading/read-scope.ts';
import {
  emptyPurchaseFilter, formatPurchaseMoney, purchaseBusinessTypeLabels, purchaseStatusLabels,
  type PurchaseBusinessType, type PurchaseFilterDraft, type PurchaseListPageDto, type PurchaseStatus,
  type PurchaseSummaryDto, type PurchaseSupplierCandidateDto, type PurchaseTotalsDto,
} from '../../../purchases/contracts.ts';
import type { PurchaseHttpClient } from '../../../purchases/http-client.ts';
import type { TransferWarehouseReference } from '../../../../../../packages/application/src/transfer-query-ports.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { transferCount, transferUpdatedMinute } from '../../../transfers/format.ts';
import { Pagination } from '../common/ui/pagination.tsx';
import { documentDateOrderMessage } from './date-order-message.ts';
import { SourceDate, SourceMulti } from './source-controls.tsx';

export interface PurchaseListViewState {
  draft: PurchaseFilterDraft;
  applied: PurchaseFilterDraft;
  page: number;
  pageSize: 20 | 50 | 100 | 200;
  reload: boolean;
}
export function newPurchaseListViewState(): PurchaseListViewState {
  return { draft: emptyPurchaseFilter(), applied: emptyPurchaseFilter(), page: 1, pageSize: 20, reload: true };
}

export function PurchasesList(p: {
  scope: ReadScope;
  client: PurchaseHttpClient;
  view: PurchaseListViewState;
  create: () => void;
  open: (row: PurchaseSummaryDto) => void;
  denied: (error: HttpQueryError) => void;
}) {
  const [draft, setDraft] = useState<PurchaseFilterDraft>(() => structuredClone(p.view.draft));
  const [applied, setApplied] = useState<PurchaseFilterDraft>(() => structuredClone(p.view.applied));
  const [resetEpoch, setResetEpoch] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pageData, setPageData] = useState<PurchaseListPageDto | null>(null);
  const [totals, setTotals] = useState<PurchaseTotalsDto | null>(null);
  const [warehouses, setWarehouses] = useState<readonly TransferWarehouseReference[]>([]);
  const [suppliers, setSuppliers] = useState<readonly PurchaseSupplierCandidateDto[]>([]);
  const reqCtrl = useRef<AbortController | null>(null);

  useEffect(() => { p.view.draft = draft; }, [draft, p.view]);

  const loadCandidates = (kind: 'supplier' | 'warehouse', search = '') => {
    const signal = p.scope.signal;
    if (kind === 'warehouse') {
      void p.client.readWarehouses(search, 1, 50, signal).then(res => setWarehouses(res.items), err => {
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      });
    } else {
      void p.client.readSuppliers(search, 1, 50, signal).then(res => setSuppliers(res.items), err => {
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      });
    }
  };

  const execute = (filter: PurchaseFilterDraft, page: number, pageSize: 20 | 50 | 100 | 200) => {
    const dateErr = documentDateOrderMessage(filter.startDate ?? '', filter.endDate ?? '');
    if (dateErr) { setError(dateErr); return; }
    reqCtrl.current?.abort();
    const ctrl = new AbortController();
    reqCtrl.current = ctrl;
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setBusy(true); setError('');
    const snap = structuredClone(filter);
    void Promise.all([p.client.readList(snap, page, pageSize, signal), p.client.readTotals(snap, signal)])
      .then(([listRes, totRes]) => {
        if (signal.aborted) return;
        p.view.applied = snap; p.view.page = page; p.view.pageSize = pageSize; p.view.reload = false;
        setApplied(snap); setPageData(listRes); setTotals(totRes);
      }, err => {
        if (signal.aborted) return;
        if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
        else setError('进货单列表读取失败，请重试。');
      }).finally(() => { if (reqCtrl.current === ctrl) { reqCtrl.current = null; setBusy(false); } });
  };

  useEffect(() => {
    execute(p.view.applied, p.view.page, p.view.pageSize);
    return () => { reqCtrl.current?.abort(); reqCtrl.current = null; };
  }, [p.scope]);

  const set = <K extends keyof PurchaseFilterDraft>(key: K, val: PurchaseFilterDraft[K]) => setDraft(old => ({ ...old, [key]: val }));
  const changed = JSON.stringify(draft) !== JSON.stringify(applied);
  const onReset = () => {
    const empty = emptyPurchaseFilter();
    setDraft(empty); setResetEpoch(v => v + 1);
    execute(empty, 1, p.view.pageSize);
  };
  const renderQtyCell = (row: PurchaseSummaryDto) => {
    const inQ = BigInt(row.incomingQuantity), retQ = BigInt(row.returnQuantity);
    if (inQ > 0n && retQ > 0n) return <><span>进{transferCount(inQ.toString())}</span> · <span className="purchase-neg">退{transferCount(retQ.toString())}</span></>;
    if (retQ > 0n) return <span className="purchase-neg">-{transferCount(retQ.toString())}</span>;
    return transferCount(inQ.toString());
  };

  const totalCount = BigInt(pageData?.exactTotal ?? '0');
  const summaryNode = totals ? (
    <span className="purchase-totals-strip">
      <span>共 <strong>{totals.documentCount}</strong> 张</span>
      <span>进货 <strong>{transferCount(totals.incomingQuantity)}</strong> 件</span>
      <span>退货 <strong className={BigInt(totals.returnQuantity) > 0n ? 'purchase-neg' : undefined}>{transferCount(totals.returnQuantity)}</strong> 件</span>
      <span>净入库 <strong>{totals.netQuantity.startsWith('-') ? '-' + transferCount(totals.netQuantity.slice(1)) : transferCount(totals.netQuantity)}</strong> 件</span>
      <span>应付净额 <strong className={totals.totalAmount.startsWith('-') ? 'purchase-neg' : undefined}>¥{formatPurchaseMoney(totals.totalAmount)}</strong></span>
    </span>
  ) : null;

  return (
    <section className="tc-workbench tc-list">
      <div className="tc-head">
        <h1>进货单</h1>
        <button className="btn primary" type="button" onClick={p.create}>新建进货单</button>
      </div>
      <div id="purchase-list-filter" className="tc-filters purchase-list-filters" onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }}>
        <label className="tc-date-field"><span>开始日期</span><span className="tc-arco-date-host"><SourceDate label="开始日期" value={draft.startDate ?? ''} change={v => set('startDate', v || null)} /></span></label>
        <label className="tc-date-field"><span>结束日期</span><span className="tc-arco-date-host"><SourceDate label="结束日期" value={draft.endDate ?? ''} change={v => set('endDate', v || null)} /></span></label>
        <label><span>业务类型</span><SourceMulti resetKey={resetEpoch} label="业务类型" selected={draft.businessTypes.map(id => ({ id, label: purchaseBusinessTypeLabels[id] }))} items={(['PURCHASE', 'RETURN'] as const).map(id => ({ id, label: purchaseBusinessTypeLabels[id] }))} change={items => set('businessTypes', items.map(i => i.id as PurchaseBusinessType))} /></label>
        <label><span>状态</span><SourceMulti resetKey={resetEpoch} label="状态" selected={draft.statuses.map(id => ({ id, label: purchaseStatusLabels[id] }))} items={(['DRAFT', 'APPROVED', 'VOID'] as const).map(id => ({ id, label: purchaseStatusLabels[id] }))} change={items => set('statuses', items.map(i => i.id as PurchaseStatus))} /></label>
        <label><span>供应商</span><SourceMulti resetKey={resetEpoch} allLabel="全部供应商" label="供应商" selected={draft.suppliers.map(s => ({ id: s.id, label: s.name }))} items={suppliers.map(s => ({ id: s.id, label: s.name }))} open={() => loadCandidates('supplier')} search={q => loadCandidates('supplier', q)} change={items => set('suppliers', items.map(i => ({ id: i.id, name: i.label })))} /></label>
        <label><span>仓库</span><SourceMulti resetKey={resetEpoch} allLabel="全部仓库" label="仓库" selected={draft.warehouses.map(w => ({ id: w.id, label: w.name }))} items={warehouses.map(w => ({ id: w.id, label: w.name }))} open={() => loadCandidates('warehouse')} search={q => loadCandidates('warehouse', q)} change={items => set('warehouses', items.map(i => ({ id: i.id, name: i.label })))} /></label>
        <label className="purchase-kw-field"><span>单号 / 商品 / 备注</span><input aria-label="单号商品或备注" placeholder="输入单号、款号、商品或备注" value={draft.keyword} onChange={e => set('keyword', e.target.value)} /></label>
        <div className="purchase-filter-actions">
          <button type="button" className="btn primary" disabled={busy} onClick={() => execute(draft, 1, p.view.pageSize)}>查询</button>
          <button type="button" className="btn" disabled={busy} onClick={onReset}>重置</button>
        </div>
      </div>
      <p className="ui-query-note" role="status" data-pending={changed}>{busy ? '正在读取进货单…' : changed ? '条件已修改，点击“查询”更新结果。' : '修改条件后点击“查询”；“重置”恢复全部结果。'}</p>
      <div className="tc-list-scroll" aria-busy={busy}>
        {error && <p className="tc-empty" role="alert">{error} <button type="button" className="btn" onClick={() => execute(draft, p.view.page, p.view.pageSize)}>重试</button></p>}
        {pageData ? (
          <>
            <table className="purchase-list-table">
              <colgroup>
                <col style={{ width: 100 }} /><col style={{ width: 162 }} /><col style={{ width: 82 }} /><col style={{ width: 76 }} />
                <col style={{ width: 138 }} /><col style={{ width: 112 }} /><col style={{ width: 180 }} /><col style={{ width: 108 }} />
                <col style={{ width: 108 }} /><col style={{ width: 82 }} /><col style={{ width: 126 }} /><col style={{ width: 64 }} />
              </colgroup>
              <thead>
                <tr>
                  <th>日期</th><th>进货单号</th><th>业务类型</th><th>状态</th><th>供应商</th><th>仓库</th>
                  <th>商品信息</th><th className="tc-num">数量</th><th className="tc-num">应付净额</th><th>负责人</th><th>最后更新</th><th className="ui-action-cell">操作</th>
                </tr>
              </thead>
              <tbody>
                {pageData.items.map(row => (
                  <tr key={row.id}>
                    <td>{row.businessDate}</td>
                    <td><button type="button" className="btn tc-link" onClick={() => p.open(row)}>{row.number}</button></td>
                    <td><span className={`purchase-type-pill ${row.businessType === 'RETURN' ? 'is-return' : 'is-purchase'}`}>{purchaseBusinessTypeLabels[row.businessType]}</span></td>
                    <td><span data-document-status={row.status === 'APPROVED' ? 'effective' : row.status === 'VOID' ? 'void' : 'pending'} className={'tc-state-tag ' + ({ DRAFT: 'tc-state-draft', APPROVED: 'tc-state-audited', VOID: 'tc-state-deleted' }[row.status])}>{purchaseStatusLabels[row.status]}</span></td>
                    <td title={row.supplierName}>{row.supplierName}</td>
                    <td title={row.warehouseName}>{row.warehouseName}</td>
                    <td title={row.productSummary ?? ''}>{row.productSummary ?? '—'}</td>
                    <td className="tc-num">{renderQtyCell(row)}</td>
                    <td className={'tc-num' + (row.totalAmount.startsWith('-') ? ' purchase-neg' : '')}>¥{formatPurchaseMoney(row.totalAmount)}</td>
                    <td title={row.responsibleName ?? ''}>{row.responsibleName ?? '—'}</td>
                    <td>{row.updatedAt ? transferUpdatedMinute(row.updatedAt) : '—'}</td>
                    <td className="ui-action-cell"><button type="button" className="btn tc-link" onClick={() => p.open(row)}>{row.status === 'DRAFT' ? '编辑' : '查看'}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!pageData.items.length && <div className="tc-empty">暂无符合条件的进货单</div>}
          </>
        ) : !busy && !error && <div className="tc-empty">列表资料尚未读取</div>}
      </div>
      <div className="tc-foot tc-list-pagination">
        {pageData ? (
          <Pagination
            documentNavigation documentNavigationLabel="进货单列表分页" unit="张"
            pageSizes={[20, 50, 100, 200]} selectLabel="每页进货单数量" className="tc-document-pagination"
            page={pageData.page} size={pageData.pageSize as 20 | 50 | 100 | 200} total={totalCount}
            busy={busy} summary={summaryNode}
            change={nextPage => execute(applied, nextPage, p.view.pageSize)}
            sizeChange={nextSize => execute(applied, 1, nextSize as 20 | 50 | 100 | 200)}
          />
        ) : <span>分页资料尚未读取</span>}
      </div>
    </section>
  );
}
