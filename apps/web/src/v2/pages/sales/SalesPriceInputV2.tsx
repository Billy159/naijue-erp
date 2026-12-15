import { useRef, useState } from 'react';
import { Trigger } from '@arco-design/web-react';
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
  const inputRef = useRef<HTMLInputElement>(null);
  const refPrice = productReferencePrice(p.product);

  const openMenu = () => {
    if (!p.canShowMenu) return;
    setOpen(true);
  };

  const mergedTitle = [p.title, p.historyLabel].filter(Boolean).join(' · ') || undefined;

  const inputEl = (
    <div className={`sales-price-input-wrap${p.canShowMenu ? ' has-menu' : ''}`}>
      <input
        ref={inputRef}
        type="text"
        inputMode="decimal"
        {...(p.dataRowId ? { 'data-sales-deal-price': p.dataRowId } : {})}
        className={p.className}
        aria-label={p.ariaLabel}
        placeholder={p.placeholder}
        title={mergedTitle}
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
        <svg
          className={`sales-price-caret nj-original-caret${open ? ' is-open' : ''}`}
          width="11"
          height="11"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d={open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
        </svg>
      ) : null}
    </div>
  );

  if (!p.canShowMenu) return inputEl;

  return (
    <Trigger
      trigger="click"
      clickToClose={false}
      position="br"
      popupVisible={open}
      onVisibleChange={setOpen}
      unmountOnExit
      autoFitPosition
      popupAlign={{ bottom: 4, top: 4 }}
      getPopupContainer={() => document.body}
      className="nj-popup"
      classNames="nj-instant"
      duration={0}
      popup={() => (
        <div className="nj-theme nj-select-panel sales-price-panel" role="listbox" aria-label="批发价与历史价快捷选择">
          <div className="nj-select-heading">
            <span>价格档位{refPrice ? ` · 零售价 ¥${refPrice}` : ''}</span>
            <span>单价</span>
          </div>
          <div className="sales-price-menu">
            {p.product.lastDealPrice != null ? (
              <button
                type="button"
                role="option"
                className="sales-price-option is-history"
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
                className="sales-price-option"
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
          </div>
          <div className="sales-price-popover-foot">点击选用，也可直接手填</div>
        </div>
      )}
    >
      {inputEl}
    </Trigger>
  );
}
