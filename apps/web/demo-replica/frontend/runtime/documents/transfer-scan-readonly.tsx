import { createPortal } from 'react-dom';
import { useLayoutEffect, useRef } from 'react';
import type { TransferDetailDto } from '../../../../src/transfers/contracts.ts';

/** Saved lines only; this drawer has no scanner controller, drafts, or write handlers. */
export function TransferScanReadOnly({ detail, anchor, close }: {
  detail: TransferDetailDto;
  anchor: HTMLButtonElement;
  close: () => void;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
    return () => { if (anchor.isConnected) anchor.focus({ preventScroll: true }); };
  }, [anchor]);

  const { header, lines } = detail.document;
  const hint = header.status === 'APPROVED' ? '已审核，修改前请先弃审' : '当前单据只读，不能录入或修改数量';
  const columns = ['款号／商品名称', '颜色', '版型', '尺码', '数量'];
  return createPortal(<aside id="transfer-scan-drawer" role="dialog" aria-label="调拨扫码录入" data-read-only=""
    onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } }}>
    <header className="tsd-header"><h2>扫码录入</h2><span className="tsd-doc">{header.number}</span><button type="button" className="tsd-close" aria-label="关闭扫码抽屉" ref={closeButton} onClick={close}>×</button></header>
    <section className="tsd-feedback" data-state="idle"><div className="tsd-feedback-top"><strong>只读</strong></div><p>{hint}</p></section>
    <div className="tsd-scan-control"><label htmlFor="transfer-scan-input">条码</label><input id="transfer-scan-input" type="text" disabled placeholder={hint}/></div>
    <div className="tsd-list-title"><h3>录入明细</h3><span data-transfer-count>{lines.length} 条明细</span></div>
    <div className="tsd-read-table" role="table" aria-label="调拨扫码录入明细（只读）">
      <div className="tsd-grid-head" role="row">{columns.map(label => <span role="columnheader" key={label}>{label}</span>)}</div>
      <div className="tsd-list" role="rowgroup">{lines.map(({ id, snapshot, quantity }) =>
        <div className="tsd-row" role="row" key={id}>
          <span className="tsd-product" role="cell"><strong>{snapshot.productCode ?? '—'}</strong><span>{snapshot.productName ?? '—'}</span></span>
          <span role="cell" title={snapshot.colorName ?? undefined}>{snapshot.colorName ?? '—'}</span>
          <span role="cell" title={snapshot.fitName ?? undefined}>{snapshot.fitName ?? '—'}</span>
          <span className="tsd-size" role="cell" title={snapshot.sizeName ?? undefined}>{snapshot.sizeName ?? '—'}</span>
          <span className="tsd-read-quantity" role="cell" title={quantity}>{quantity}</span>
        </div>)}</div>
    </div>
    {!lines.length && <div className="tsd-empty">暂无录入明细。</div>}
  </aside>, document.body);
}
