import React, { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button, Calendar, Drawer, Dropdown, Menu, Slider, Trigger } from '@arco-design/web-react';
import dayjs, { type Dayjs } from 'dayjs';
import { UiButton } from './controls.tsx';
import { popupAlign } from './tokens.ts';

export interface UiDrawerProps {
  visible: boolean;
  title?: ReactNode;
  extra?: ReactNode;
  footer?: ReactNode;
  sidePanel?: ReactNode;
  sidePanelWidth?: number | string;
  closeLabel?: string;
  children?: ReactNode;
  width?: string | number;
  placement?: 'right' | 'left';
  maskClosable?: boolean;
  escToExit?: boolean;
  closable?: boolean;
  unmountOnExit?: boolean;
  className?: string;
  bodyClassName?: string;
  zIndex?: number;
  onClose: () => void;
  afterClose?: () => void;
}

export function useDrawerFocusReturn(visible: boolean) {
  const targetRef = useRef<HTMLElement | null>(null);
  const wasVisibleRef = useRef(false);
  const rafRef = useRef(0);
  if (visible && !wasVisibleRef.current && !targetRef.current && typeof document !== 'undefined') {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active !== document.documentElement) targetRef.current = active;
  }
  const scheduleRestore = (clear: boolean) => {
    const target = targetRef.current;
    if (clear) { targetRef.current = null; wasVisibleRef.current = false; }
    if (!target || typeof document === 'undefined' || typeof requestAnimationFrame !== 'function' || !target.isConnected) return;
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      if (!target.isConnected || !document.contains(target) || ('disabled' in target && (target as HTMLButtonElement).disabled)) return;
      try { target.focus({ preventScroll: true }); } catch { /* ignore */ }
    });
  };
  useEffect(() => {
    if (visible) {
      if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = 0; }
      wasVisibleRef.current = true;
    } else if (wasVisibleRef.current) scheduleRestore(true);
  }, [visible]);
  useEffect(() => () => { if (wasVisibleRef.current) scheduleRestore(false); }, []);
}

export function UiDrawer({
  visible,
  title,
  extra,
  footer = null,
  sidePanel,
  sidePanelWidth,
  closeLabel = '关闭抽屉',
  children,
  width = 'min(calc(100vw - 48px), 1440px)',
  placement = 'right',
  maskClosable = true,
  escToExit = true,
  closable = true,
  unmountOnExit = true,
  className = '',
  bodyClassName = '',
  zIndex,
  onClose,
  afterClose,
}: UiDrawerProps) {
  useDrawerFocusReturn(visible);
  const headerNode = title || extra ? (
    <div className="nj-drawer-head">
      <div className="nj-drawer-title">{title}</div>
      {extra ? <div className="nj-drawer-extra">{extra}</div> : null}
    </div>
  ) : null;

  if (sidePanel) {
    return (
      <Drawer
        visible={visible}
        placement={placement}
        width={width}
        title={null}
        footer={null}
        maskClosable={maskClosable}
        escToExit={escToExit}
        closable={false}
        unmountOnExit={unmountOnExit}
        {...(zIndex !== undefined ? { zIndex } : {})}
        className={`nj-theme nj-drawer nj-drawer--split ${className}`}
        wrapClassName="nj-drawer-wrap"
        onCancel={onClose}
        {...(afterClose ? { afterClose } : {})}
      >
        <div className="nj-drawer-split">
          <div className="nj-drawer-split-main">
            {headerNode ? (
              <div className="nj-drawer-custom-head">
                {headerNode}
                {closable ? (
                  <UiButton type="text" className="nj-close-btn nj-drawer-custom-close" onClick={onClose} aria-label={closeLabel}>
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                      <path d="M4 4l8 8M12 4l-8 8" />
                    </svg>
                  </UiButton>
                ) : null}
              </div>
            ) : null}
            <div className={`nj-drawer-body ${bodyClassName}`}>{children}</div>
            {footer ? <div className="nj-drawer-custom-footer">{footer}</div> : null}
          </div>
          <div
            className="nj-drawer-split-side"
            style={sidePanelWidth ? { flexBasis: typeof sidePanelWidth === 'number' ? `${sidePanelWidth}px` : sidePanelWidth } : undefined}
          >
            {sidePanel}
          </div>
        </div>
      </Drawer>
    );
  }

  return (
    <Drawer
      visible={visible}
      placement={placement}
      width={width}
      title={headerNode}
      footer={footer}
      maskClosable={maskClosable}
      escToExit={escToExit}
      closable={closable}
      closeIcon={
        closable ? (
          <span role="button" aria-label={closeLabel} className="nj-drawer-close-inner">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </span>
        ) : undefined
      }
      unmountOnExit={unmountOnExit}
      {...(zIndex !== undefined ? { zIndex } : {})}
      className={`nj-theme nj-drawer ${className}`}
      wrapClassName="nj-drawer-wrap"
      onCancel={onClose}
      {...(afterClose ? { afterClose } : {})}
    >
      <div className={`nj-drawer-body ${bodyClassName}`}>{children}</div>
    </Drawer>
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

export interface UiActionMenuItem {
  key: string;
  label: ReactNode;
  disabled?: boolean;
  danger?: boolean;
  dividerBefore?: boolean;
  title?: string;
}

export interface UiActionMenuProps {
  label: ReactNode;
  items: readonly UiActionMenuItem[];
  onSelect: (key: string) => void;
  disabled?: boolean;
  buttonType?: 'secondary' | 'text';
  position?: 'bl' | 'br';
  className?: string;
}

export function UiActionMenu({
  label,
  items,
  onSelect,
  disabled = false,
  buttonType = 'secondary',
  position = 'br',
  className = '',
}: UiActionMenuProps) {
  const dropList = (
    <Menu
      className="nj-theme nj-action-menu"
      onClickMenuItem={key => {
        const hit = items.find(i => i.key === key);
        if (hit && !hit.disabled) onSelect(key);
      }}
    >
      {items.map(item => (
        <React.Fragment key={item.key}>
          {item.dividerBefore ? <div className="nj-action-menu__divider" role="separator" /> : null}
          <Menu.Item
            key={item.key}
            {...(item.disabled !== undefined ? { disabled: item.disabled } : {})}
            {...(item.danger ? { className: 'nj-action-menu__danger' } : {})}
          >
            <span title={item.title}>{item.label}</span>
          </Menu.Item>
        </React.Fragment>
      ))}
    </Menu>
  );

  return (
    <Dropdown droplist={dropList} trigger="click" position={position} disabled={disabled}>
      <span style={{ display: 'inline-flex' }}>
        <UiButton type={buttonType} disabled={disabled} className={`nj-action-menu__trigger ${className}`}>
          <span>{label}</span>
          <svg className="nj-action-menu__caret" width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2.5 4.25 6 7.75 9.5 4.25" />
          </svg>
        </UiButton>
      </span>
    </Dropdown>
  );
}

const SCAN_TOGGLE_ICON = (
  <svg className="td-scan-btn-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 7V5a2 2 0 0 1 2-2h2" />
    <path d="M17 3h2a2 2 0 0 1 2 2v2" />
    <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
    <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
    <path d="M7 12h10" />
  </svg>
);

export interface UiScanToggleButtonProps {
  mode: 'edit' | 'readonly';
  open: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
}

export function UiScanToggleButton({
  mode,
  open,
  disabled = false,
  title,
  onClick,
}: UiScanToggleButtonProps) {
  const isEdit = mode === 'edit';
  const label = isEdit ? (open ? '收起扫码' : '扫码录入') : (open ? '收起记录' : '扫码记录');
  const cls = `${isEdit ? 'td-scan-head-btn' : 'td-scan-record-btn'}${open ? ' is-open' : ''}`;
  return (
    <UiButton
      type="secondary"
      className={cls}
      disabled={disabled}
      title={title}
      aria-pressed={open}
      onClick={onClick}
    >
      {SCAN_TOGGLE_ICON}
      <span>{label}</span>
    </UiButton>
  );
}

export interface UiDatePickerProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  allowClear?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function UiDatePicker({
  id: providedId,
  value,
  onChange,
  placeholder = '选择日期',
  disabled = false,
  allowClear = false,
  ariaLabel = '选择日期',
  className = '',
}: UiDatePickerProps) {
  const generatedId = useId();
  const id = providedId || `nj-date-picker-${generatedId}`;
  const panelId = `${id}-panel`;
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [month, setMonth] = useState(() => dayjs(value || undefined));
  const [keyboardDate, setKeyboardDate] = useState(value || dayjs().format('YYYY-MM-DD'));

  const focusDate = (date: string) =>
    requestAnimationFrame(() => panelRef.current?.querySelector<HTMLButtonElement>(`[data-calendar-date="${date}"]`)?.focus());

  const close = () => setVisible(false);
  const openChange = (next: boolean) => {
    if (disabled && next) return;
    setVisible(next);
    if (next) {
      const anchor = value || dayjs().format('YYYY-MM-DD');
      setMonth(dayjs(anchor));
      setKeyboardDate(anchor);
    }
  };
  const commit = (next: string) => {
    onChange(next);
    close();
    triggerRef.current?.focus();
  };
  const shiftMonth = (delta: number) => {
    const next = month.add(delta, 'month');
    setMonth(next);
    setKeyboardDate(next.date(Math.min(dayjs(keyboardDate).date(), next.daysInMonth())).format('YYYY-MM-DD'));
  };

  const today = dayjs();
  const fmt = (date: Dayjs) => date.format('YYYY-MM-DD');
  const shortcuts = ['今天', '昨天', '前天'].map((text, i) => {
    const d = today.subtract(i, 'day');
    return { text, hint: d.format('M/D'), date: fmt(d) };
  });

  return (
    <Trigger
      className="nj-popup"
      classNames="nj-instant"
      duration={0}
      popupAlign={popupAlign}
      autoAlignPopupWidth={false}
      autoAlignPopupMinWidth={false}
      position="bl"
      trigger="click"
      disabled={disabled}
      popupVisible={visible}
      onVisibleChange={openChange}
      popup={() => (
        <div
          ref={panelRef}
          id={panelId}
          className="nj-date-panel nj-date-panel--single"
          role="dialog"
          aria-label={ariaLabel}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              close();
              triggerRef.current?.focus();
            }
          }}
        >
          <div className="nj-date-shortcuts">
            {shortcuts.map(({ text, hint, date }) => (
              <Button
                key={text}
                type="text"
                aria-label={text}
                aria-pressed={value === date}
                title={date}
                className="nj-month-shortcut"
                onClick={() => commit(date)}
              >
                <span>{text}</span>
                <small aria-hidden="true">{hint}</small>
              </Button>
            ))}
          </div>
          <div className="nj-date-main">
            <Calendar
              panel
              panelWidth="100%"
              panelTodayBtn={false}
              mode="month"
              dayStartOfWeek={1}
              {...(value ? { value } : {})}
              pageShowDate={month}
              onPanelChange={setMonth}
              headerRender={() => (
                <div className="nj-calendar-header">
                  <Button type="text" size="mini" aria-label="上个月" onClick={() => shiftMonth(-1)}>‹</Button>
                  <span>{month.format('YYYY 年 M 月')}</span>
                  <Button type="text" size="mini" aria-label="下个月" onClick={() => shiftMonth(1)}>›</Button>
                </div>
              )}
              dateRender={date => {
                const key = date.format('YYYY-MM-DD');
                const muted = !date.isSame(month, 'month');
                const selected = Boolean(value && key === value);
                return (
                  <div className="nj-calendar-cell">
                    <button
                      type="button"
                      data-calendar-date={key}
                      aria-label={key}
                      aria-pressed={selected}
                      tabIndex={!muted && key === keyboardDate ? 0 : -1}
                      disabled={muted}
                      className={`nj-calendar-day ${!muted && selected ? 'is-edge' : ''} ${muted ? 'is-muted' : ''}`}
                      onClick={event => {
                        event.stopPropagation();
                        commit(key);
                      }}
                      onKeyDown={event => {
                        const move = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[event.key];
                        if (move) {
                          event.preventDefault();
                          const next = date.add(move, 'day');
                          const nextKey = next.format('YYYY-MM-DD');
                          setKeyboardDate(nextKey);
                          setMonth(next);
                          focusDate(nextKey);
                        }
                      }}
                    >
                      {date.date()}
                    </button>
                  </div>
                );
              }}
            />
          </div>
        </div>
      )}
    >
      <div
        className={`nj-theme nj-date-control nj-date-picker-host ${visible ? 'is-open' : ''}${className ? ` ${className}` : ''}`}
        onKeyDown={event => {
          if (event.key === 'Escape') close();
        }}
      >
        <Button
          id={id}
          ref={triggerRef}
          disabled={disabled}
          className="nj-date-trigger"
          aria-label={ariaLabel}
          aria-controls={panelId}
          aria-haspopup="dialog"
          aria-expanded={visible}
          title={value || placeholder}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' && !disabled) {
              event.preventDefault();
              openChange(true);
              focusDate(value || dayjs().format('YYYY-MM-DD'));
            }
          }}
        >
          <span className={`nj-date-value${value ? '' : ' is-placeholder'}`}>{value || placeholder}</span>
          <svg
            className={`nj-original-caret${visible ? ' is-open' : ''}`}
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
            <path d={visible ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
          </svg>
        </Button>
        {allowClear && value && !disabled ? (
          <Button
            className="nj-date-clear nj-field-clear"
            type="text"
            size="mini"
            aria-label="清空日期"
            title="清空日期"
            onClick={event => {
              event.stopPropagation();
              commit('');
            }}
          >
            ×
          </Button>
        ) : null}
      </div>
    </Trigger>
  );
}

export interface UiNumberRangeProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  ariaLabel?: string;
  onChange: (value: number) => void;
  className?: string;
}

export function UiNumberRange({
  value,
  min,
  max,
  step = 1,
  disabled = false,
  ariaLabel,
  onChange,
  className = '',
}: UiNumberRangeProps) {
  return (
    <div className={`nj-theme nj-number-range ${className}`} aria-label={ariaLabel}>
      <Slider
        value={value}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={val => onChange(typeof val === 'number' ? val : val[0] ?? min)}
      />
    </div>
  );
}
