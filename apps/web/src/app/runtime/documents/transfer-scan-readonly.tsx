import { createPortal } from 'react-dom';
import { useLayoutEffect, useRef } from 'react';
import type { TransferDetailDto } from '../../../transfers/contracts.ts';

export function TransferScanReadOnly({ detail, anchor, close, inline = false }: {
  detail: TransferDetailDto;
  anchor?: HTMLButtonElement | null;
  close: () => void;
  inline?: boolean;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
    return () => { if (anchor?.isConnected) anchor.focus({ preventScroll: true }); };
  }, [anchor]);

  const { header, lines } = detail.document;
  const hint = header.status === 'APPROVED' ? '已审核，仅查看录入记录' : '此单已作废，仅查看录入记录';
  const columns = ['款号／商品名称', '颜色', '版型', '尺码', '数量'];
  const panel = <aside id="transfer-scan-drawer" role="dialog" aria-label="查看扫码记录" data-read-only=""
    onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } }}>
    <header className="tsd-header"><h2>查看扫码记录</h2><span className="tsd-doc">{header.number}</span><button type="button" className="tsd-close" aria-label="关闭扫码记录" ref={closeButton} onClick={close}>×</button></header>
    <p className="hint" style={{ margin: '0 0 8px' }}>{hint}</p>
    <div className="tsd-list-title"><h3>录入明细</h3><span data-transfer-count>{lines.length} 条明细</span></div>
    <div className="tsd-read-table" role="table" aria-label="调拨扫码录入明细">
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
  </aside>;
  return inline ? panel : createPortal(panel, document.body);
}
