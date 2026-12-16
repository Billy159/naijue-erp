import React, { useMemo, useState, type ReactNode } from 'react';
import { Button, Checkbox, Descriptions, Input, Modal, Select, Switch } from '@arco-design/web-react';
import { popupAlign } from './tokens.ts';

// Keep Arco's runtime behavior while exposing the contract supported by these list controls.
export interface UiButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'onClick'> {
  type?: 'primary' | 'secondary' | 'default' | 'text' | 'outline' | 'dashed';
  status?: 'warning' | 'danger' | 'default';
  htmlType?: 'submit' | 'reset' | 'button';
  onClick?: (event: Event) => void;
  icon?: ReactNode;
  loading?: boolean;
  long?: boolean;
  href?: string;
  target?: string;
}

export function UiButton({ className = '', ...props }: UiButtonProps) {
  return <Button {...(props as any)} className={`nj-theme nj-button ${className}`} />;
}

export interface UiCheckboxProps extends Omit<React.LabelHTMLAttributes<HTMLLabelElement>, 'onChange'> {
  checked?: boolean;
  defaultChecked?: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  value?: string | number;
  onChange?: (checked: boolean, event: Event) => void;
}

export function UiCheckbox({ className = '', ...props }: UiCheckboxProps) {
  return <Checkbox {...(props as any)} className={`nj-theme nj-checkbox ${className}`} />;
}

export interface UiSwitchProps {
  checked: boolean;
  disabled?: boolean;
  size?: 'default' | 'small';
  ariaLabel?: string;
  label?: ReactNode;
  checkedText?: ReactNode;
  uncheckedText?: ReactNode;
  className?: string;
  onChange: (checked: boolean) => void;
}

export function UiSwitch({
  checked,
  disabled = false,
  size = 'default',
  ariaLabel,
  label,
  checkedText,
  uncheckedText,
  className = '',
  onChange,
}: UiSwitchProps) {
  const control = (
    <Switch
      checked={checked}
      disabled={disabled}
      size={size}
      {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}
      {...(checkedText !== undefined ? { checkedText } : {})}
      {...(uncheckedText !== undefined ? { uncheckedText } : {})}
      className={`nj-theme nj-switch ${className}`}
      onChange={next => onChange(Boolean(next))}
    />
  );
  if (label === undefined) return control;
  return (
    <span className={`nj-switch-wrap${disabled ? ' is-disabled' : ''}`}>
      {control}
      <span className="nj-switch-label">{label}</span>
    </span>
  );
}

export interface UiModalProps {
  visible: boolean;
  title?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
  wrapClassName?: string;
  width?: number | string;
  style?: React.CSSProperties;
  onCancel?: () => void;
  onOk?: () => void | Promise<void>;
  okText?: ReactNode;
  cancelText?: ReactNode;
  escToExit?: boolean;
  maskClosable?: boolean;
  closable?: boolean;
  confirmLoading?: boolean;
  unmountOnExit?: boolean;
  afterClose?: () => void;
  getPopupContainer?: () => Element;
}

export function UiModal({ className = '', wrapClassName = '', width, style, ...props }: UiModalProps) {
  const mergedStyle = width !== undefined ? { width, ...style } : style;
  return (
    <Modal
      simple={false}
      {...props}
      {...(mergedStyle ? { style: mergedStyle } : {})}
      className={`nj-modal ${className}`}
      wrapClassName={`nj-modal-wrap ${wrapClassName}`}
    />
  );
}

export interface UiDescriptionsProps {
  data: { label: ReactNode; value: ReactNode; span?: number }[];
  column?: number;
  size?: 'small' | 'default' | 'large';
}

export function UiDescriptions({ data, column = 2, size = 'default' }: UiDescriptionsProps) {
  return <Descriptions className="nj-theme nj-descriptions" data={data} column={column} size={size} />;
}

export interface UiSelectChoice {
  value: string;
  label: string;
  meta?: string;
  metaTone?: 'danger' | 'primary' | 'muted';
  badge?: string;
  badgeTone?: 'primary' | 'warning' | 'success' | 'neutral';
  group?: string;
  muted?: boolean;
  search?: string;
  disabled?: boolean;
}

export interface UiSelectProps {
  id?: string;
  value?: string;
  onChange: (value: string) => void;
  choices: readonly UiSelectChoice[];
  placeholder?: string;
  disabled?: boolean;
  allowClear?: boolean;
  showSearch?: boolean;
  variant?: 'default' | 'inline';
  popupMatchWidth?: boolean;
  popupMinWidth?: number;
  showSelectedBadge?: boolean;
  highlightMatch?: boolean;
  ariaLabel?: string;
  className?: string;
}

function renderHighlighted(text: string, term: string): ReactNode {
  const tokens = term.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return text;
  const lower = text.toLowerCase();
  const marks: Array<[number, number]> = [];
  for (const tk of tokens) {
    let idx = lower.indexOf(tk);
    while (idx !== -1) {
      marks.push([idx, idx + tk.length]);
      idx = lower.indexOf(tk, idx + tk.length);
    }
  }
  if (marks.length === 0) return text;
  marks.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of marks) {
    const prev = merged[merged.length - 1];
    if (prev && s <= prev[1]) prev[1] = Math.max(prev[1], e);
    else merged.push([s, e]);
  }
  const out: ReactNode[] = [];
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) out.push(text.slice(cursor, s));
    out.push(<mark key={s} className="nj-choice-hit">{text.slice(s, e)}</mark>);
    cursor = e;
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
}

export function UiSelect({
  id,
  value,
  onChange,
  choices,
  placeholder = '请选择',
  disabled = false,
  allowClear = false,
  showSearch = true,
  variant = 'default',
  popupMatchWidth,
  popupMinWidth,
  showSelectedBadge = false,
  highlightMatch = false,
  ariaLabel,
  className = '',
}: UiSelectProps) {
  const [open, setOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const choiceMap = useMemo(() => new Map(choices.map(c => [c.value, c])), [choices]);
  const hasGroups = useMemo(() => choices.some(c => Boolean(c.group)), [choices]);
  const renderOption = (c: UiSelectChoice) => (
    <Select.Option key={c.value} value={c.value} {...(c.disabled !== undefined ? { disabled: c.disabled } : {})}>
      <span className="nj-choice">
        <span className={c.muted ? 'nj-choice-muted' : undefined} title={c.label}>
          {highlightMatch && searchTerm.trim() ? renderHighlighted(c.label, searchTerm) : c.label}
        </span>
        {c.badge ? (
          <span className={`nj-choice-badge${c.badgeTone && c.badgeTone !== 'primary' ? ` nj-choice-badge--${c.badgeTone}` : ''}`}>
            {c.badge}
          </span>
        ) : null}
        {c.meta ? (
          <small className={c.metaTone && c.metaTone !== 'muted' ? `nj-choice-meta--${c.metaTone}` : undefined}>
            {c.meta}
          </small>
        ) : null}
      </span>
    </Select.Option>
  );
  const optionNodes = useMemo(() => {
    if (!hasGroups || searchTerm.trim()) return choices.map(renderOption);
    const ungrouped: UiSelectChoice[] = [];
    const grouped = new Map<string, UiSelectChoice[]>();
    for (const c of choices) {
      if (!c.group) ungrouped.push(c);
      else {
        const list = grouped.get(c.group);
        if (list) list.push(c);
        else grouped.set(c.group, [c]);
      }
    }
    return [
      ...ungrouped.map(renderOption),
      ...Array.from(grouped.entries()).map(([grp, list]) => (
        <Select.OptGroup key={`grp:${grp}`} label={grp}>
          {list.map(renderOption)}
        </Select.OptGroup>
      )),
    ];
  }, [choices, hasGroups, searchTerm, highlightMatch]);

  return (
    <Select
      {...(id ? { id } : {})}
      value={(value || undefined) as any}
      placeholder={placeholder}
      disabled={disabled}
      allowClear={allowClear}
      showSearch={showSearch}
      animation={false}
      {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}
      className={`nj-theme nj-select ${variant === 'inline' ? 'nj-select--inline' : ''} ${className}`}
      suffixIcon={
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
      }
      onSearch={next => setSearchTerm(next)}
      onVisibleChange={nextOpen => {
        setOpen(nextOpen);
        if (!nextOpen) setSearchTerm('');
      }}
      triggerProps={{
        className: 'nj-popup',
        classNames: 'nj-instant',
        duration: 0,
        popupAlign,
        position: 'bl',
        autoAlignPopupWidth: popupMatchWidth ?? (variant === 'default'),
        autoAlignPopupMinWidth: true,
      }}
      dropdownMenuClassName="nj-select-menu"
      dropdownMenuStyle={{ maxHeight: 'var(--nj-popup-max-height)' }}
      dropdownRender={menu => (
        <div
          className="nj-select-panel nj-select-panel--single"
          style={popupMinWidth ? { minWidth: popupMinWidth } : undefined}
        >
          {menu}
        </div>
      )}
      renderFormat={(_option, val) => {
        const key = String(val ?? '');
        const hit = choiceMap.get(key);
        if (!hit) return key;
        if (!showSelectedBadge || !hit.badge) return hit.label;
        return (
          <span className="nj-select-val">
            <span className="nj-select-val-text">{hit.label}</span>
            <span className={`nj-choice-badge${hit.badgeTone && hit.badgeTone !== 'primary' ? ` nj-choice-badge--${hit.badgeTone}` : ''}`}>
              {hit.badge}
            </span>
          </span>
        );
      }}
      filterOption={(input, option) => {
        const key = String((option.props as { value?: unknown })?.value ?? '');
        const hit = choiceMap.get(key);
        const hay = `${hit?.label ?? ''} ${hit?.meta ?? ''} ${hit?.badge ?? ''} ${hit?.search ?? ''}`.toLowerCase();
        return input.trim().toLowerCase().split(/\s+/).filter(Boolean).every(term => hay.includes(term));
      }}
      onChange={val => onChange(val ? String(val) : '')}
    >
      {optionNodes}
    </Select>
  );
}

export interface UiSegmentedItem<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly tone?: 'primary' | 'danger';
  readonly disabled?: boolean;
}

export interface UiSegmentedProps<T extends string> {
  items: readonly UiSegmentedItem<T>[];
  value: T | null;
  onChange: (value: T) => void;
  block?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function UiSegmented<T extends string>({
  items,
  value,
  onChange,
  block = false,
  disabled = false,
  ariaLabel,
  className = '',
}: UiSegmentedProps<T>) {
  return (
    <div
      className={`nj-theme nj-segmented${block ? ' nj-segmented--block' : ''}${className ? ` ${className}` : ''}`}
      role="tablist"
      aria-label={ariaLabel}
    >
      {items.map(item => {
        const active = item.value === value;
        const itemDisabled = disabled || Boolean(item.disabled);
        const cls = [
          'nj-segmented-btn',
          active ? 'is-active' : '',
          active && item.tone === 'danger' ? 'is-danger' : '',
        ].filter(Boolean).join(' ');
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            className={cls}
            disabled={itemDisabled}
            onClick={() => { if (!itemDisabled && item.value !== value) onChange(item.value); }}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

export interface UiMoneyInputProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  compact?: boolean;
  ariaLabel?: string;
  autoFocus?: boolean;
  className?: string;
}

export function UiMoneyInput({
  id,
  value,
  onChange,
  placeholder = '0.00',
  disabled = false,
  compact = false,
  ariaLabel = '金额',
  autoFocus = false,
  className = '',
}: UiMoneyInputProps) {
  const trimmed = value.trim();
  const isNeg = trimmed.startsWith('-') && trimmed !== '-';
  return (
    <div
      className={`nj-theme nj-filter-control nj-money-input${compact ? ' nj-money-input--compact' : ''}${isNeg ? ' is-neg' : ''}${disabled ? ' is-disabled' : ''}${className ? ` ${className}` : ''}`}
    >
      <Input
        {...(id ? { id } : {})}
        prefix={<span className="nj-money-prefix" aria-hidden="true">¥</span>}
        inputMode="decimal"
        allowClear={false}
        value={value}
        disabled={disabled}
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={next => onChange(next)}
      />
    </div>
  );
}

export interface UiAlertBarProps {
  tone?: 'info' | 'warning' | 'danger' | 'success';
  label?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  onClose?: () => void;
  className?: string;
}

export function UiAlertBar({
  tone = 'info',
  label,
  children,
  actions,
  onClose,
  className = '',
}: UiAlertBarProps) {
  return (
    <div
      className={`nj-alert-bar nj-alert-bar--${tone} ${className}`}
      role={tone === 'danger' ? 'alert' : 'status'}
    >
      <div className="nj-alert-bar__main">
        {label ? <span className="nj-alert-bar__label">{label}</span> : null}
        <span className="nj-alert-bar__text">{children}</span>
      </div>
      {actions || onClose ? (
        <div className="nj-alert-bar__actions">
          {actions}
          {onClose ? (
            <UiButton type="text" className="nj-alert-bar__close" onClick={onClose} aria-label="关闭提示">
              ×
            </UiButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
