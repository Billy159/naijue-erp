import { useEffect, useRef, useState } from 'react';
import { Trigger } from '@arco-design/web-react';
import type { CurrentFormProduct } from '../../../../../../packages/application/src/current-form-ports.ts';
import type { SalesStockCellInfo } from './sales-drawer-helpers.ts';
import { formatSalesTableMoney, parseYuanToMinor, productReferencePrice } from './sales-v2-core.ts';

export function SalesStockTd(p: { cell?: SalesStockCellInfo; title?: string }) {
  const { cell } = p;
  return (
    <td className="is-right nj-tabular sales-sku-grid-cell sales-sku-ref-cell" title={p.title}>
      {!cell ? <span className="nj-muted">—</span>
        : cell.isShortage ? <span className={`sales-sku-pill ${cell.blocking ? 'is-danger' : 'is-warn'}`}>{cell.currentStock}</span>
        : cell.isZeroOrNegative ? <span className="sales-sku-pill is-zero">{cell.currentStock}</span>
        : <span className="sales-mx-stock-val">{cell.currentStock}</span>}
    </td>
  );
}

export function SalesMinPriceTd(p: { isGift: boolean; rawMinPrice?: string | null; isBelowMin: boolean; danger: boolean }) {
  const minMinor = p.rawMinPrice ? parseYuanToMinor(p.rawMinPrice) : null;
  const display = minMinor !== null ? formatSalesTableMoney(minMinor) : (p.rawMinPrice ?? null);
  const title = p.isGift ? '赠品不校验最低售价' : display ? (p.isBelowMin ? `成交价低于最低售价 ¥${display}` : `最低售价 ¥${display}`) : '该商品未设置最低售价';
  return (
    <td className="is-right nj-tabular sales-sku-grid-cell sales-sku-ref-cell" title={title}>
      {p.isGift || !display ? <span className="nj-muted">—</span>
        : p.isBelowMin ? <span className={`sales-sku-pill ${p.danger ? 'is-danger' : 'is-warn'}`}>{display}</span>
        : <span className="sales-mx-min-val">{display}</span>}
    </td>
  );
}

export function SalesPriceInputWithPopover(p: {
  product: CurrentFormProduct;
  value: string;
  placeholder: string;
  ariaLabel: string;
  title?: string;
  dataRowId?: string;
  className: string;
  disabled: boolean;
  canShowMenu: boolean;
  historyLabel?: string | null;
  onChange: (value: string) => void;
  onPickPrice: (price: string) => void;
  onEnter?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null), wrapRef = useRef<HTMLDivElement>(null), panelRef = useRef<HTMLDivElement>(null), interactingPopupRef = useRef(false);
  const refPrice = productReferencePrice(p.product);

  useEffect(() => {
    const clear = () => { if (interactingPopupRef.current) requestAnimationFrame(() => { interactingPopupRef.current = false; }); };
    window.addEventListener('mouseup', clear); window.addEventListener('pointerup', clear);
    return () => { window.removeEventListener('mouseup', clear); window.removeEventListener('pointerup', clear); };
  }, []);

  const openMenu = () => { if (p.canShowMenu && !p.disabled) setOpen(true); };
  const pick = (price: string) => { interactingPopupRef.current = false; p.onPickPrice(price); setOpen(false); };
  const mergedTitle = [p.title, p.historyLabel].filter(Boolean).join(' · ') || undefined;

  const inputEl = (
    <div ref={wrapRef} className={`sales-price-input-wrap${p.canShowMenu ? ' has-menu' : ''}`} onMouseDown={e => { if (e.target !== inputRef.current && !p.disabled) { e.preventDefault(); inputRef.current?.focus(); openMenu(); } }}>
      <input
        ref={inputRef} type="text" inputMode="decimal" {...(p.dataRowId ? { 'data-sales-deal-price': p.dataRowId } : {})}
        className={p.className} aria-label={p.ariaLabel} placeholder={p.placeholder} title={mergedTitle} value={p.value} disabled={p.disabled}
        onFocus={e => { e.currentTarget.select(); openMenu(); }} onClick={openMenu}
        onBlur={e => {
          if (interactingPopupRef.current) return;
          const next = e.relatedTarget;
          if (next instanceof Node && (panelRef.current?.contains(next) || wrapRef.current?.contains(next))) return;
          setOpen(false);
        }}
        onKeyDown={e => {
          if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); }
          else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); setOpen(false); p.onEnter?.(); }
        }}
        onChange={e => p.onChange(e.target.value)}
      />
      {p.canShowMenu ? <svg className={`sales-price-caret nj-original-caret${open ? ' is-open' : ''}`} width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} /></svg> : null}
    </div>
  );

  if (!p.canShowMenu) return inputEl;

  return (
    <Trigger
      trigger="click" clickToClose={false} clickOutsideToClose position="br" popupVisible={open}
      onVisibleChange={next => { if (next) openMenu(); else if (!interactingPopupRef.current) setOpen(false); }}
      unmountOnExit autoFitPosition popupAlign={{ bottom: 4, top: 4 }} getPopupContainer={() => document.body}
      className="nj-popup" classNames="nj-instant" duration={0}
      popup={() => (
        <div ref={panelRef} className="nj-theme nj-select-panel sales-price-panel" role="listbox" aria-label="批发价与历史价快捷选择" onMouseDown={() => { interactingPopupRef.current = true; }} onPointerDown={() => { interactingPopupRef.current = true; }}>
          <div className="nj-select-heading"><span>价格档位{refPrice ? ` · 零售价 ¥${refPrice}` : ''}</span><span>单价</span></div>
          <div className="sales-price-menu">
            {p.product.lastDealPrice != null ? (
              <button type="button" role="option" className="sales-price-option is-history" onMouseDown={e => e.preventDefault()} onClick={() => pick(p.product.lastDealPrice!)}>
                <span>历史成交价{p.product.lastDealDate ? ` (${p.product.lastDealDate})` : ''}</span><strong>¥{p.product.lastDealPrice}</strong>
              </button>
            ) : null}
            {(p.product.wholesalePrices ?? []).map(opt => (
              <button type="button" role="option" key={opt.tier} className="sales-price-option" onMouseDown={e => e.preventDefault()} onClick={() => pick(opt.price)}>
                <span>{opt.label}</span><strong>¥{opt.price}</strong>
              </button>
            ))}
          </div>
          <div className="sales-price-popover-foot">点击选用，也可直接手填</div>
        </div>
      )}
    >
      {inputEl}
    </Trigger>
  );
}
