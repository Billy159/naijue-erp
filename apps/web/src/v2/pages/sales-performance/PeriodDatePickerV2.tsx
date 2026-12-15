import { useId, useMemo, useRef, useState } from 'react';
import { Button, Calendar, Trigger } from '@arco-design/web-react';
import dayjs, { type Dayjs } from 'dayjs';
import type { PerformancePeriodMode } from '../../../../../../packages/application/src/sales-performance-ports.ts';
import { popupAlign } from '../../ui/tokens.ts';
import { formatPeriodTriggerLabel, getQuickPeriodAnchor, isSamePeriod, resolvePeriodBounds, shiftPeriodAnchor } from './core.ts';

export interface PeriodDatePickerV2Props { readonly id?: string; readonly mode: PerformancePeriodMode; readonly value: string; readonly todayKey?: string; readonly onChange: (nextAnchorDate: string) => void; readonly disabled?: boolean; }
const MONTHS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;
const PRESETS = { DAY: [['今天', 'CURRENT'], ['昨天', 'PREVIOUS'], ['前天', 'BEFORE_PREVIOUS']], WEEK: [['本周', 'CURRENT'], ['上周', 'PREVIOUS'], ['上上周', 'BEFORE_PREVIOUS']], MONTH: [['本月', 'CURRENT'], ['上月', 'PREVIOUS'], ['前月', 'BEFORE_PREVIOUS']] } as const;

export function PeriodDatePickerV2({ id: providedId, mode, value, todayKey, onChange, disabled = false }: PeriodDatePickerV2Props) {
  const id = providedId || `sp-period-picker-${useId()}`, panelId = `${id}-panel`, triggerRef = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false), [openEpoch, setOpenEpoch] = useState(0), [viewMonth, setViewMonth] = useState<Dayjs>(() => dayjs(value || undefined)), [viewYear, setViewYear] = useState<number>(() => dayjs(value || undefined).year()), [hoverWeekKey, setHoverWeekKey] = useState<string | null>(null);
  const currentPeriod = useMemo(() => resolvePeriodBounds(mode, value), [mode, value]), triggerText = useMemo(() => formatPeriodTriggerLabel(mode, value), [mode, value]);
  const openChange = (next: boolean) => { if (disabled && next) return; setVisible(next); setHoverWeekKey(null); if (next) { setOpenEpoch(n => n + 1); const a = dayjs(currentPeriod.dateFrom); setViewMonth(a); setViewYear(a.year()); } };
  const commit = (nextDate: string) => { onChange(nextDate); setVisible(false); setHoverWeekKey(null); triggerRef.current?.focus(); };
  const shortcuts = useMemo(() => { const now = new Date(); return PRESETS[mode].map(([text, preset]) => { const anchor = getQuickPeriodAnchor(mode, preset, now); return { text, preset, hint: mode === 'MONTH' ? dayjs(anchor).format('M月') : dayjs(resolvePeriodBounds(mode, anchor, now).dateFrom).format('M/D'), anchor }; }); }, [mode, todayKey, openEpoch]);
  const prevLabel = mode === 'DAY' ? '前一天' : mode === 'WEEK' ? '上一周' : '上一月', nextLabel = mode === 'DAY' ? '后一天' : mode === 'WEEK' ? '下一周' : '下一月';
  return (
    <div className={`nj-theme sp-period-stepper ${visible ? 'is-open' : ''}`}>
      <button type="button" className="sp-step-btn sp-step-btn--prev" aria-label={prevLabel} title={prevLabel} disabled={disabled} onClick={() => onChange(shiftPeriodAnchor(mode, currentPeriod.anchorDate, -1))}><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg></button>
      <Trigger className="nj-popup" classNames="nj-instant" duration={0} popupAlign={popupAlign} autoAlignPopupWidth={false} autoAlignPopupMinWidth={false} position="bl" trigger="click" disabled={disabled} popupVisible={visible} onVisibleChange={openChange}
        popup={() => (
          <div id={panelId} className={`nj-date-panel nj-date-panel--single ${mode === 'MONTH' ? 'sp-month-panel' : ''}`} role="dialog" aria-label={mode === 'DAY' ? '选择日期' : mode === 'WEEK' ? '选择统计周' : '选择统计月份'} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setVisible(false); triggerRef.current?.focus(); } }}>
            <div className="nj-date-shortcuts">{shortcuts.map(({ text, preset, hint, anchor }) => <Button key={text} type="text" aria-label={text} aria-pressed={isSamePeriod(mode, currentPeriod.anchorDate, anchor)} className="nj-month-shortcut" onClick={() => commit(getQuickPeriodAnchor(mode, preset))}><span>{text}</span><small aria-hidden="true">{hint}</small></Button>)}</div>
            {mode === 'MONTH' ? (
              <div className="nj-date-main sp-month-grid-wrap">
                <div className="nj-calendar-header"><Button type="text" size="mini" aria-label="上一年" onClick={() => setViewYear(y => y - 1)}>‹</Button><span>{viewYear} 年</span><Button type="text" size="mini" aria-label="下一年" onClick={() => setViewYear(y => y + 1)}>›</Button></div>
                <div className="sp-month-grid" role="grid" aria-label={`${viewYear} 年月份列表`}>{MONTHS.map(mIdx => { const mm = String(mIdx + 1).padStart(2, '0'), selected = currentPeriod.periodKey === `${viewYear}-${mm}`; return <button key={mm} type="button" className={`sp-month-cell ${selected ? 'is-selected' : ''}`} aria-pressed={selected} onClick={() => commit(`${viewYear}-${mm}-01`)}>{mIdx + 1}月</button>; })}</div>
              </div>
            ) : (
              <div className="nj-date-main" onMouseLeave={() => setHoverWeekKey(null)}>
                <Calendar panel panelWidth="100%" panelTodayBtn={false} mode="month" dayStartOfWeek={1} value={currentPeriod.dateFrom} pageShowDate={viewMonth} onPanelChange={setViewMonth}
                  headerRender={() => <div className="nj-calendar-header"><Button type="text" size="mini" aria-label="上个月" onClick={() => setViewMonth(m => m.subtract(1, 'month'))}>‹</Button><span>{viewMonth.format('YYYY 年 M 月')}</span><Button type="text" size="mini" aria-label="下个月" onClick={() => setViewMonth(m => m.add(1, 'month'))}>›</Button></div>}
                  dateRender={date => {
                    const key = date.format('YYYY-MM-DD'), muted = !date.isSame(viewMonth, 'month');
                    if (mode === 'WEEK') {
                      const inWeek = key >= currentPeriod.dateFrom && key <= currentPeriod.dateTo, isEdge = key === currentPeriod.dateFrom || key === currentPeriod.dateTo, wb = resolvePeriodBounds('WEEK', key);
                      return <div className="nj-calendar-cell"><button type="button" data-calendar-date={key} aria-label={`${key}（所属周 ${wb.displayLabel}）`} aria-pressed={inWeek} className={`nj-calendar-day ${isEdge ? 'is-edge' : inWeek ? 'is-range' : hoverWeekKey === wb.periodKey ? 'sp-week-hover' : ''} ${muted && !inWeek ? 'is-muted' : ''}`} onMouseEnter={() => setHoverWeekKey(wb.periodKey)} onClick={ev => { ev.stopPropagation(); commit(wb.anchorDate); }}>{date.date()}</button></div>;
                    }
                    const selected = key === currentPeriod.dateFrom;
                    return <div className="nj-calendar-cell"><button type="button" data-calendar-date={key} aria-label={key} aria-pressed={selected} disabled={muted} className={`nj-calendar-day ${!muted && selected ? 'is-edge' : ''} ${muted ? 'is-muted' : ''}`} onClick={ev => { ev.stopPropagation(); commit(key); }}>{date.date()}</button></div>;
                  }} />
              </div>
            )}
          </div>
        )}>
        <button id={id} ref={triggerRef} type="button" disabled={disabled} className="sp-period-trigger" aria-label={mode === 'DAY' ? '业务日期' : mode === 'WEEK' ? '统计周区间' : '统计月份'} aria-controls={panelId} aria-haspopup="dialog" aria-expanded={visible} title={currentPeriod.displayLabel}>
          <span className="sp-period-value">{triggerText}</span><svg className={`nj-original-caret${visible ? ' is-open' : ''}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={visible ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} /></svg>
        </button>
      </Trigger>
      <button type="button" className="sp-step-btn sp-step-btn--next" aria-label={nextLabel} title={nextLabel} disabled={disabled} onClick={() => onChange(shiftPeriodAnchor(mode, currentPeriod.anchorDate, 1))}><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg></button>
    </div>
  );
}
