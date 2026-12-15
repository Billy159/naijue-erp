import { useRef, useState } from 'react';
import { Popover } from '@arco-design/web-react';
import type { CurrentFormProduct } from '../../../../../../packages/application/src/current-form-ports.ts';
import { productReferencePrice } from './sales-v2-core.ts';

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
  const [flipUp, setFlipUp] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const refPrice = productReferencePrice(p.product);

  const openMenu = () => {
    if (!p.canShowMenu) return;
    const rect = inputRef.current?.getBoundingClientRect();
    if (rect) {
      const below = window.innerHeight - rect.bottom;
      setFlipUp(below < 280 && rect.top > below);
    }
    setOpen(true);
  };

  const inputEl = (
    <div className={`sales-price-input-wrap${p.canShowMenu ? ' has-menu' : ''}${p.historyLabel ? ' has-history' : ''}`}>
      <input
        ref={inputRef}
        type="text"
        inputMode="decimal"
        {...(p.dataRowId ? { 'data-sales-deal-price': p.dataRowId } : {})}
        className={p.className}
        aria-label={p.ariaLabel}
        placeholder={p.placeholder}
        title={p.title}
        value={p.value}
        disabled={p.disabled}
        onFocus={e => {
          e.currentTarget.select();
          openMenu();
        }}
        onClick={() => openMenu()}
        onBlur={() => setOpen(false)}
        onKeyDown={e => {
          if (e.key === 'Escape' && open) {
            e.stopPropagation();
            setOpen(false);
          } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            setOpen(false);
            p.onEnter?.();
          }
        }}
        onChange={e => p.onChange(e.target.value)}
      />
      {p.canShowMenu ? (
        <span className="sales-price-caret" aria-hidden="true">▾</span>
      ) : null}
      {p.historyLabel ? (
        <span className="sales-price-history-tag" title={p.historyLabel}>{p.historyLabel}</span>
      ) : null}
    </div>
  );

  if (!p.canShowMenu) return inputEl;

  return (
    <Popover
      trigger="click"
      position={flipUp ? 'tr' : 'br'}
      popupVisible={open}
      onVisibleChange={setOpen}
      unmountOnExit
      className="nj-theme nj-popup sales-price-arcopop"
      content={
        <div className="nj-select-menu sales-price-menu" role="listbox" aria-label="批发价与历史价快捷选择">
          <div className="sales-price-popover-head">
            <span>价格档位{refPrice ? ` · 零售价 ¥${refPrice}` : ''}</span>
            <span>单价</span>
          </div>
          {p.product.lastDealPrice != null ? (
            <button
              type="button"
              role="option"
              className="arco-select-option sales-price-option is-history"
              onMouseDown={e => {
                e.preventDefault();
                p.onPickPrice(p.product.lastDealPrice!);
                setOpen(false);
              }}
            >
              <span>历史成交价{p.product.lastDealDate ? ` (${p.product.lastDealDate})` : ''}</span>
              <strong>¥{p.product.lastDealPrice}</strong>
            </button>
          ) : null}
          {(p.product.wholesalePrices ?? []).map(opt => (
            <button
              type="button"
              role="option"
              key={opt.tier}
              className="arco-select-option sales-price-option"
              onMouseDown={e => {
                e.preventDefault();
                p.onPickPrice(opt.price);
                setOpen(false);
              }}
            >
              <span>{opt.label}</span>
              <strong>¥{opt.price}</strong>
            </button>
          ))}
          <div className="sales-price-popover-foot">点击选用，也可直接手填</div>
        </div>
      }
    >
      {inputEl}
    </Popover>
  );
}
