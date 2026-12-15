import React, { useState, type ReactNode } from 'react';
import { Button, Checkbox, Descriptions, Modal, Select, Switch } from '@arco-design/web-react';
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
  badge?: string;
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
  ariaLabel?: string;
  className?: string;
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
  ariaLabel,
  className = '',
}: UiSelectProps) {
  const [open, setOpen] = useState(false);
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
      onVisibleChange={setOpen}
      triggerProps={{
        className: 'nj-popup',
        classNames: 'nj-instant',
        duration: 0,
        popupAlign,
        position: 'bl',
        autoAlignPopupWidth: variant === 'default',
        autoAlignPopupMinWidth: true,
      }}
      dropdownMenuClassName="nj-select-menu"
      dropdownMenuStyle={{ maxHeight: 'var(--nj-popup-max-height)' }}
      dropdownRender={menu => <div className="nj-select-panel nj-select-panel--single">{menu}</div>}
      renderFormat={(_option, val) => {
        const key = String(val ?? '');
        return choices.find(c => c.value === key)?.label ?? key;
      }}
      filterOption={(input, option) => {
        const key = String((option.props as { value?: unknown })?.value ?? '');
        const hit = choices.find(c => c.value === key);
        const hay = `${hit?.label ?? ''} ${hit?.meta ?? ''} ${hit?.badge ?? ''} ${hit?.search ?? ''}`.toLowerCase();
        return input.trim().toLowerCase().split(/\s+/).filter(Boolean).every(term => hay.includes(term));
      }}
      onChange={val => onChange(val ? String(val) : '')}
    >
      {choices.map(c => (
        <Select.Option key={c.value} value={c.value} {...(c.disabled !== undefined ? { disabled: c.disabled } : {})}>
          <span className="nj-choice">
            <span title={c.label}>{c.label}</span>
            {c.badge ? <span className="nj-choice-badge">{c.badge}</span> : null}
            {c.meta ? <small>{c.meta}</small> : null}
          </span>
        </Select.Option>
      ))}
    </Select>
  );
}
