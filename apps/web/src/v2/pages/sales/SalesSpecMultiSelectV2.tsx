import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, Trigger } from '@arco-design/web-react';
import { UiButton } from '../../ui/index.ts';

export interface SalesSpecOption {
  readonly value: string;
  readonly label: string;
}

/**
 * V2-native inline spec multi-selector for SKU table rows (color / fit / size):
 * - Looks identical to inline UiSelect at rest (36px seamless cell + caret)
 * - Opens a V2 checkbox dropdown supporting multi-select + 全选 + 确定 to split into multiple rows
 * - Double-clicking an item confirms single selection immediately for fast retail entry
 */
export function SalesSpecMultiSelectV2(p: {
  ariaLabel: string;
  title: string;
  placeholder: string;
  value: string;
  displayLabel?: string;
  options: readonly SalesSpecOption[];
  disabled?: boolean;
  onConfirm: (selectedIds: readonly string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draftIds, setDraftIds] = useState<readonly string[]>([]);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (p.disabled && open) setOpen(false);
  }, [p.disabled, open]);

  const handleVisibleChange = (next: boolean) => {
    if (p.disabled && next) return;
    setOpen(next);
    if (next) {
      setDraftIds(p.value && p.options.some(o => o.value === p.value) ? [p.value] : []);
    }
  };

  const toggle = (id: string) => {
    setDraftIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const allSelected = p.options.length > 0 && p.options.every(o => draftIds.includes(o.value));

  const commitIds = (ids: readonly string[]) => {
    const ordered = p.options.map(o => o.value).filter(id => ids.includes(id));
    if (ordered.length === 0) return;
    setOpen(false);
    p.onConfirm(ordered);
  };

  const handlePanelOrTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (!open || e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (draftIds.length > 0) commitIds(draftIds);
    }
  };

  const shownText = p.displayLabel || p.options.find(o => o.value === p.value)?.label || '';

  return (
    <Trigger
      trigger="click"
      position="bl"
      popupVisible={open}
      unmountOnExit
      disabled={Boolean(p.disabled)}
      className="nj-popup"
      classNames="nj-instant"
      duration={0}
      autoFitPosition
      popupAlign={{ bottom: 4, top: 4 }}
      getPopupContainer={() => document.body}
      autoAlignPopupWidth={false}
      autoAlignPopupMinWidth
      onVisibleChange={handleVisibleChange}
      popup={() => (
        <div
          className="nj-theme nj-select-panel sales-spec-multi-panel"
          role="dialog"
          aria-label={`${p.title}（可多选）`}
          onKeyDown={handlePanelOrTriggerKeyDown}
        >
          <div className="nj-select-heading">
            <span>{p.title}（可多选）</span>
            {p.options.length > 1 ? (
              <Button
                type="text"
                size="mini"
                onMouseDown={e => e.preventDefault()}
                onClick={() => setDraftIds(allSelected ? [] : p.options.map(o => o.value))}
              >
                {allSelected ? '取消全选' : '全选'}
              </Button>
            ) : null}
          </div>

          <div className="sales-spec-multi-list" role="listbox" aria-multiselectable="true">
            {p.options.length === 0 ? (
              <div className="sales-spec-multi-empty">暂无可用规格</div>
            ) : (
              p.options.map(opt => {
                const checked = draftIds.includes(opt.value);
                return (
                  <div
                    key={opt.value}
                    role="option"
                    aria-selected={checked}
                    className={`sales-spec-multi-opt${checked ? ' is-selected' : ''}`}
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => toggle(opt.value)}
                    onDoubleClick={e => {
                      e.preventDefault();
                      commitIds([opt.value]);
                    }}
                  >
                    <Checkbox
                      checked={checked}
                      onClick={e => e.stopPropagation()}
                      onChange={() => toggle(opt.value)}
                    />
                    <span className="sales-spec-multi-label" title={opt.label}>{opt.label}</span>
                  </div>
                );
              })
            )}
          </div>

          {p.options.length > 0 ? (
            <div className="sales-spec-multi-foot">
              <span className="sales-spec-multi-count">已选 {draftIds.length} 项</span>
              <UiButton
                type="primary"
                disabled={draftIds.length === 0}
                onMouseDown={e => e.preventDefault()}
                onClick={() => commitIds(draftIds)}
              >
                确定{draftIds.length > 1 ? ` (拆${draftIds.length}行)` : ''}
              </UiButton>
            </div>
          ) : null}
        </div>
      )}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={p.ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={Boolean(p.disabled)}
        className={`sales-spec-trigger${open ? ' is-open' : ''}${shownText ? '' : ' is-placeholder'}`}
        onKeyDown={handlePanelOrTriggerKeyDown}
      >
        <span className="sales-spec-trigger-text" title={shownText || p.placeholder}>
          {shownText || p.placeholder}
        </span>
        <svg
          className={`nj-original-caret${open ? ' is-open' : ''}`}
          width="12"
          height="12"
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
      </button>
    </Trigger>
  );
}
