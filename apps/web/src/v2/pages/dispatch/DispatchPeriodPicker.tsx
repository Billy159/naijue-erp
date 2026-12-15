import { useId, useRef, useState } from 'react';
import { Button, Calendar, Trigger } from '@arco-design/web-react';
import dayjs, { type Dayjs } from 'dayjs';
import type { Period } from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import { PERIOD_PRESETS, resolvePeriodDisplay } from './model.ts';

const POPUP_PROPS = {
  className: 'nj-popup', classNames: 'nj-instant', duration: 0,
  popupAlign: { top: 4, bottom: 4 } as const, autoAlignPopupWidth: false, autoAlignPopupMinWidth: false,
};

export interface DispatchPeriodPickerProps {
  readonly id?: string;
  readonly period: Period;
  readonly startDate: string;
  readonly endDate: string;
  readonly onChange: (next: { period: Period; startDate: string; endDate: string }) => void;
}

export function DispatchPeriodPicker({ id: providedId, period, startDate, endDate, onChange }: DispatchPeriodPickerProps) {
  const generatedId = useId();
  const id = providedId || `dp-period-${generatedId}`;
  const panelId = `${id}-panel`;
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [pendingStart, setPendingStart] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [month, setMonth] = useState(() => dayjs(startDate || undefined));
  const [keyboardDate, setKeyboardDate] = useState(() => startDate || dayjs().format('YYYY-MM-DD'));

  const focusDate = (date: string) =>
    requestAnimationFrame(() => panelRef.current?.querySelector<HTMLButtonElement>(`[data-calendar-date="${date}"]`)?.focus());
  const close = () => { setVisible(false); setPendingStart(null); setHover(null); };
  const openChange = (next: boolean) => {
    setVisible(next); setPendingStart(null); setHover(null);
    if (next) {
      const anchor = startDate || dayjs().format('YYYY-MM-DD');
      setMonth(dayjs(anchor)); setKeyboardDate(anchor);
    }
  };
  const commitPreset = (preset: Exclude<Period, 'custom'>) => {
    onChange({ period: preset, startDate: '', endDate: '' }); close(); triggerRef.current?.focus();
  };
  const pick = (date: Dayjs) => {
    const selected = date.format('YYYY-MM-DD');
    if (pendingStart === null) { setPendingStart(selected); setHover(selected); setKeyboardDate(selected); setMonth(date); return; }
    const [a, b] = pendingStart <= selected ? [pendingStart, selected] : [selected, pendingStart];
    onChange({ period: 'custom', startDate: a!, endDate: b! }); close(); triggerRef.current?.focus();
  };
  const shiftMonth = (delta: number) => {
    const next = month.add(delta, 'month');
    setMonth(next);
    setKeyboardDate(next.date(Math.min(dayjs(keyboardDate).date(), next.daysInMonth())).format('YYYY-MM-DD'));
    setHover(null);
  };

  const activeStart = period === 'custom' ? startDate : '';
  const activeEnd = period === 'custom' ? endDate : '';
  const range = pendingStart ? [pendingStart, hover || pendingStart].sort() : [activeStart, activeEnd];
  const shown = pendingStart ? `${pendingStart} 至 结束日期` : resolvePeriodDisplay(period, startDate, endDate);

  return (
    <Trigger
      {...POPUP_PROPS} position="bl" trigger="click" popupVisible={visible} onVisibleChange={openChange}
      popup={() => (
        <div ref={panelRef} id={panelId} className="nj-date-panel" role="dialog" aria-label="选择统计周期"
          onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); close(); triggerRef.current?.focus(); } }}>
          <div className="nj-date-shortcuts">
            {PERIOD_PRESETS.map(p => (
              <Button key={p.key} type="text" aria-label={p.label} aria-pressed={!pendingStart && period === p.key}
                className="nj-month-shortcut" onClick={() => commitPreset(p.key)}>
                <span>{p.label}</span><small aria-hidden="true">{p.hint}</small>
              </Button>
            ))}
          </div>
          <div className="nj-date-main" onMouseLeave={() => { if (pendingStart) setHover(null); }}>
            <Calendar
              panel panelWidth="100%" panelTodayBtn={false} mode="month" dayStartOfWeek={1}
              {...((pendingStart || activeStart) ? { value: pendingStart || activeStart } : {})}
              pageShowDate={month} onPanelChange={setMonth}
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
                const edge = pendingStart ? key === pendingStart : (range[0] === key || range[1] === key);
                const hoverEnd = Boolean(pendingStart && hover && hover !== pendingStart && key === hover);
                const inRange = Boolean(range[0] && range[1] && key > range[0] && key < range[1]);
                return (
                  <div className="nj-calendar-cell">
                    <button
                      type="button" data-calendar-date={key} aria-label={key} aria-pressed={Boolean(edge || inRange)}
                      tabIndex={!muted && key === keyboardDate ? 0 : -1} disabled={muted}
                      className={`nj-calendar-day ${!muted && edge ? 'is-edge' : ''} ${!muted && hoverEnd ? 'is-hover-end' : ''} ${!muted && inRange ? 'is-range' : ''} ${muted ? 'is-muted' : ''}`}
                      onClick={e => { e.stopPropagation(); pick(date); }}
                      onMouseEnter={() => { if (pendingStart) setHover(key); }}
                      onKeyDown={e => {
                        const move = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[e.key];
                        if (!move) return;
                        e.preventDefault();
                        const next = date.add(move, 'day'), nextKey = next.format('YYYY-MM-DD');
                        setKeyboardDate(nextKey); setMonth(next); if (pendingStart) setHover(nextKey); focusDate(nextKey);
                      }}
                    >{date.date()}</button>
                  </div>
                );
              }}
            />
          </div>
        </div>
      )}
    >
      <div className={`nj-theme nj-date-control ${visible ? 'is-open' : ''}`} onKeyDown={e => { if (e.key === 'Escape') close(); }}>
        <Button id={id} ref={triggerRef} className="nj-date-trigger" aria-label="统计周期" aria-controls={panelId} aria-haspopup="dialog" aria-expanded={visible} title={shown}
          onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); openChange(true); focusDate(activeStart || dayjs().format('YYYY-MM-DD')); } }}>
          <span className="nj-date-value">{shown}</span>
          <svg className={`nj-original-caret${visible ? ' is-open' : ''}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={visible ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
          </svg>
        </Button>
        {period === 'custom' ? (
          <Button className="nj-date-clear nj-field-clear" type="text" size="mini" aria-label="恢复默认周期" title="恢复近 90 天"
            onClick={e => { e.stopPropagation(); commitPreset('90d'); }}>×</Button>
        ) : null}
      </div>
    </Trigger>
  );
}
