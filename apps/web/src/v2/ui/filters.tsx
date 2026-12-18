import React, { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Button, Calendar, Input, Select, Trigger } from '@arco-design/web-react';
import dayjs, { type Dayjs } from 'dayjs';
import { popupAlign } from './tokens.ts';

export interface UiFilterChoice { badge?: string; value: string; label: string; display?: string; meta?: string; search?: string; }
export interface UiFilterInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>,
  'onChange' | 'size' | 'value' | 'defaultValue' | 'prefix'> {
  value?: string;
  defaultValue?: string;
  allowClear?: boolean;
  onChange?: (value: string, event: React.ChangeEvent<HTMLInputElement>) => void;
  onPressEnter?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onClear?: () => void;
  prefix?: ReactNode;
  suffix?: ReactNode;
}
export function UiFilterInput(props: UiFilterInputProps) {
  return <div className="nj-theme nj-filter-control"><Input allowClear {...(props as any)} /></div>;
}

export interface UiFilterSelectProps {
  id?: string;
  label: string;
  value: string[];
  onChange: (value: string[]) => void;
  choices: readonly UiFilterChoice[];
  searchPlaceholder?:string;
  quickValues?: readonly string[];
  placeholder?: string;
  metaTone?: "muted" | "warning";
  allLabel?: string;
  onRemoteSearch?: (term: string, signal: AbortSignal) => Promise<readonly string[]>;
  className?: string;
}
export interface UiDateRangeProps {
  id?: string;
  label?: string;
  start: string;
  end: string;
  onChange: (start: string, end: string) => void;
  className?: string;
}
export interface UiFilterDisclosureProps {
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  activeCount?: number;
  controlsId?: string;
  collapsedLabel?: string;
  expandedLabel?: string;
  className?: string;
}
export interface UiFilterFieldProps {
  label: string;
  htmlFor?: string;
  id?: string;
  title?: string;
  className?: string;
  children: ReactNode;
}
export interface UiFilterGridProps {
  children: ReactNode;
  expanded?: boolean;
  className?: string;
  gridClassName?: string;
  columns?: CSSProperties['gridTemplateColumns'];
}
export interface UiFilterActionsProps { children: ReactNode; className?: string; }

const popupProps = { className: 'nj-popup', classNames: 'nj-instant', duration: 0, popupAlign, autoAlignPopupWidth: false, autoAlignPopupMinWidth: false };

function UiCaret({ open = false }: { open?: boolean }) {
  return <svg className={`nj-original-caret${open ? ' is-open' : ''}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} /></svg>;
}

/** Arco Select owns focus, keyboard selection, native Checkbox rows, and tag removal. */
export function UiFilterSelect({ id: providedId, label, value, onChange, choices, quickValues, searchPlaceholder, placeholder, metaTone, allLabel, onRemoteSearch, className }: UiFilterSelectProps) {
  const generatedId = useId();
  const id = providedId || `nj-filter-select-${generatedId}`;
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const [remoteMatch, setRemoteMatch] = useState<{ term: string; ids: ReadonlySet<string> } | null>(null);
  const onRemoteSearchRef = useRef(onRemoteSearch);
  onRemoteSearchRef.current = onRemoteSearch;

  useEffect(() => {
    const trimmed = search.trim();
    setRemoteMatch(null);
    if (!open || !trimmed || !onRemoteSearchRef.current) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      const fn = onRemoteSearchRef.current;
      if (!fn) return;
      void fn(trimmed, ctrl.signal)
        .then(ids => { if (!ctrl.signal.aborted) setRemoteMatch({ term: trimmed, ids: new Set(ids) }); })
        .catch(() => { if (!ctrl.signal.aborted) setRemoteMatch(null); });
    }, 120);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [open, search, onRemoteSearch]);

  const matches=(text:string,input:string)=>quickValues
    ? input.trim().toLowerCase().split(/\s+/).every(part=>text.toLowerCase().includes(part))
    : text.toLowerCase().includes(input.trim().toLowerCase());
  const matchesOption = (optionValue: string, text: string, input: string) => {
    const trimmed = input.trim();
    return matches(text, input) || (Boolean(trimmed) && remoteMatch?.term === trimmed && remoteMatch.ids.has(optionValue));
  };
  const matching = choices.filter(choice => matchesOption(choice.value, choice.search || choice.label, search));
  const shortcuts=quickValues?.flatMap(key=>choices.filter(c=>c.value===key))??[];
  const displayLabels = new Map(choices.map(choice => [choice.value, choice.display ?? choice.label]));
  const selected = new Set(value);
  const full = choices.length > 0 && choices.every(choice => selected.has(choice.value));
  const allSelected = matching.length > 0 && matching.every(choice => selected.has(choice.value));
  const hasClear = value.length > 0 && !search;
  return <div className={`nj-theme nj-filter-control${search ? " is-typing" : full ? " is-full" : ""}${open ? " is-open" : ""}${hasClear ? " nj-has-clear" : ""}${className ? ` ${className}` : ''}`}
    onKeyDownCapture={e=>{
      if(!quickValues || !open || !search.trim() || matching.length!==1 || e.key!=='Enter' || e.nativeEvent.isComposing)return;
      e.preventDefault();e.stopPropagation();
      const key=matching[0]!.value;
      if(!selected.has(key))onChange([...value,key]);
      if(search)setSearch('');
    }}><Select
    {...(id ? { id } : {})}
    className="nj-multi"
    aria-label={label}
    mode="multiple"
    value={value}
    onChange={next => { onChange(next); if (search) setSearch(''); }}
    showSearch={{ retainInputValueWhileSelect: false }}
    inputValue={search}
    onInputValueChange={next => setSearch(next)}
    defaultActiveFirstOption={!!quickValues && matching.length===1}
    suffixIcon={<UiCaret open={open} />}
    animation={false}
    {...((open && searchPlaceholder ? searchPlaceholder : placeholder) ? { placeholder: open && searchPlaceholder ? searchPlaceholder : placeholder } : {})}
    maxTagCount={{ count: 1, render: n => <span className="nj-select-more">+{n}</span>, showPopover: false }}
    options={choices.map(choice => ({ value: choice.value, label: choice.meta ? <span className="nj-choice"><span title={choice.label}>{choice.label}</span>{choice.badge && <span className="nj-choice-badge">{choice.badge}</span>}<small className={metaTone === "warning" ? "nj-meta-warning" : undefined}>{choice.meta}</small></span> : choice.label, extra: { search: choice.search || choice.label } }))}
    filterOption={(input, option) => matchesOption(String((option.props as { value?: string }).value ?? ''), String((option.props as { extra?: { search?: string } }).extra?.search || ''), input)}
    renderFormat={(_, selectedValue) => displayLabels.get(String(selectedValue)) ?? String(selectedValue)}
    onVisibleChange={visible => { setOpen(visible); if (!visible) setSearch(''); }}
    triggerProps={{ ...popupProps, position: 'bl', autoAlignPopupWidth: true }}
    dropdownMenuClassName="nj-select-menu"
    dropdownMenuStyle={{ maxHeight: 'var(--nj-popup-max-height)' }}
    dropdownRender={menu => <div className="nj-select-panel">
      <div className="nj-select-heading">
        <span>{quickValues && !search && placeholder ? placeholder+' · '+choices.length : '共 '+matching.length+' 项'}</span>
        {matching.length > 0 && <Button type="text" size="mini" onMouseDown={event => event.preventDefault()} onClick={() => {
          const next = new Set(value);
          matching.forEach(choice => allSelected ? next.delete(choice.value) : next.add(choice.value));
          onChange([...next]);
          if (search) setSearch('');
        }}>{allSelected ? '取消全选' : '全选'}</Button>}
      </div>
      {menu}
      {!!shortcuts.length && !search && <div className="nj-quick">
        <div>最近使用</div>
        {shortcuts.map(c=><button key={c.value} type="button" aria-pressed={selected.has(c.value)}
          onMouseDown={e=>e.preventDefault()} onClick={()=>onChange(selected.has(c.value)?value.filter(x=>x!==c.value):[...value,c.value])}>
          <span>{c.label}</span><small>{c.meta}</small>
        </button>)}
      </div>}
    </div>}
  />{hasClear && <button type="button" className="nj-field-clear"
    aria-label={'清空' + label} title={'清空' + label}
    onMouseDown={e => e.preventDefault()}
    onClick={() => onChange([])}>×</button>}
  {full && !search && <span className="nj-all-summary">{allLabel ?? '全部' + label}</span>}</div>;
}

/** Single-month range composition: Arco Trigger + Calendar + Button, with local unfinished range. */
export function UiDateRange({ id: providedId, label = '日期', start, end, onChange, className }: UiDateRangeProps) {
  const generatedId = useId();
  const id = providedId || `nj-date-range-${generatedId}`;
  const panelId = `${id}-panel`;
  const panelRef = useRef<HTMLDivElement>(null);
  const focusDate = (date: string) => requestAnimationFrame(() => panelRef.current?.querySelector<HTMLButtonElement>(`[data-calendar-date="${date}"]`)?.focus());
  const [visible, setVisible] = useState(false);
  const [pendingStart, setPendingStart] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [month, setMonth] = useState(() => dayjs(start || undefined));
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [keyboardDate, setKeyboardDate] = useState(start || dayjs().format('YYYY-MM-DD'));
  const close = () => { setVisible(false); setPendingStart(null); setHover(null); };
  const openChange = (next: boolean) => {
    setVisible(next); setPendingStart(null); setHover(null);
    if (next) { setMonth(dayjs(start || undefined)); setKeyboardDate(start || dayjs().format('YYYY-MM-DD')); }
  };
  const commit = (a: string, b: string) => { onChange(a, b); close(); triggerRef.current?.focus(); };
  const shiftMonth = (delta: number) => {
    const next = month.add(delta, 'month');
    setMonth(next);
    setKeyboardDate(next.date(Math.min(dayjs(keyboardDate).date(), next.daysInMonth())).format('YYYY-MM-DD'));
    setHover(null);
  };
  const pick = (date: Dayjs) => {
    const selected = date.format('YYYY-MM-DD');
    if (pendingStart === null) { setPendingStart(selected); setHover(selected); setKeyboardDate(selected); setMonth(date); }
    else { const ordered = [pendingStart, selected].sort(); commit(ordered[0]!, ordered[1]!); }
  };
  const range = pendingStart ? [pendingStart, hover || pendingStart].sort() : [start, end];
  const shown = pendingStart ? `${pendingStart} 至 结束日期` : (start || end) ? `${start || '不限'} 至 ${end || '不限'}` : '全部日期';
  const today = dayjs();
  const lastMonth = today.subtract(1, 'month');
  const fmt = (date: Dayjs) => date.format('YYYY-MM-DD');
  const monthShortcut = (text: string, month: Dayjs) => ({
    text, hint: month.format('M月'), from: fmt(month.startOf('month')), to: fmt(month.endOf('month')),
  });
  const shortcuts = [
    ...['今天','昨天'].map((text, i) => {
      const date = today.subtract(i, 'day');
      return { text, hint: date.format('M/D'), from: fmt(date), to: fmt(date) };
    }),
    monthShortcut('本月', today),
    monthShortcut('上月', lastMonth),
    ...['今年','去年'].map((text, i) => {
      const year = today.subtract(i, 'year');
      return { text, hint: year.format('YYYY'), from: fmt(year.startOf('year')), to: fmt(year.endOf('year')) };
    }),
  ];
  const hasClear = Boolean(start || end);
  return <Trigger {...popupProps} position="bl" trigger="click" popupVisible={visible} onVisibleChange={openChange}
    popup={() => <div ref={panelRef} id={panelId} className="nj-date-panel" role="dialog" aria-label={`选择${label}范围`} onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); close(); triggerRef.current?.focus(); }
    }}>
      <div className="nj-date-shortcuts">
        {shortcuts.map(({ text, hint, from, to }) => (
          <Button key={text} type="text" aria-label={text}
            aria-pressed={!pendingStart && start === from && end === to}
            title={from ? from + ' 至 ' + to : text}
            className="nj-month-shortcut"
            onClick={() => commit(from, to)}>
            <span>{text}</span>{hint && <small aria-hidden="true">{hint}</small>}
          </Button>
        ))}
      </div>
      <div className="nj-date-main" onMouseLeave={() => { if (pendingStart) setHover(null); }}>
        <Calendar panel panelWidth="100%" panelTodayBtn={false} mode="month" dayStartOfWeek={1}
          {...((pendingStart || start) ? { value: pendingStart || start } : {})}
          pageShowDate={month}
          onPanelChange={setMonth}
          headerRender={() => <div className="nj-calendar-header">
            <Button type="text" size="mini" aria-label="上个月" onClick={() => shiftMonth(-1)}>‹</Button>
            <span>{month.format('YYYY 年 M 月')}</span>
            <Button type="text" size="mini" aria-label="下个月" onClick={() => shiftMonth(1)}>›</Button>
          </div>}
          dateRender={date => {
            const key = date.format('YYYY-MM-DD');
            const muted = !date.isSame(month, 'month');
            const edge = pendingStart ? key === pendingStart : key === range[0] || key === range[1];
            const hoverEnd = Boolean(pendingStart && hover && hover !== pendingStart && key === hover);
            const inRange = range[0] && range[1] && key > range[0] && key < range[1];
            // Calendar adds its own click handler to this outer div. The button owns
            // range selection, so same-day ranges never depend on value-change semantics.
            return <div className="nj-calendar-cell"><button type="button" data-calendar-date={key} aria-label={key}
              aria-pressed={Boolean(edge || inRange)}
              tabIndex={!muted && key === keyboardDate ? 0 : -1}
              disabled={muted}
              className={`nj-calendar-day ${!muted && edge ? 'is-edge' : ''} ${!muted && hoverEnd ? 'is-hover-end' : ''} ${!muted && inRange ? 'is-range' : ''} ${muted ? 'is-muted' : ''}`}
              onClick={event => { event.stopPropagation(); pick(date); }}
              onMouseEnter={() => { if (pendingStart) setHover(key); }}
              onKeyDown={event => {
                const move = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[event.key];
                if (move) {
                  event.preventDefault();
                  const next = date.add(move, 'day');
                  const nextKey = next.format('YYYY-MM-DD');
                  setKeyboardDate(nextKey); setMonth(next); if (pendingStart) setHover(nextKey);
                  focusDate(nextKey);
                }
              }}>{date.date()}</button></div>;
          }}
        />
      </div>
    </div>}>
    <div className={`nj-theme nj-date-control${visible ? ' is-open' : ''}${hasClear ? ' nj-has-clear' : ''}${className ? ` ${className}` : ''}`} onKeyDown={event => {
      if (event.key === 'Escape') { close(); }
    }}>
      <Button id={id} ref={triggerRef} className="nj-date-trigger" aria-label={label} aria-controls={panelId} aria-haspopup="dialog" aria-expanded={visible} title={shown} onKeyDown={event => {
        if (event.key === 'ArrowDown') {
          event.preventDefault(); openChange(true);
          focusDate(start || dayjs().format('YYYY-MM-DD'));
        }
      }}>
        <span className={`nj-date-value${start || end || pendingStart ? '' : ' is-placeholder'}`}>{shown}</span>
        <UiCaret open={visible} />
      </Button>
      {hasClear && <Button className="nj-date-clear nj-field-clear" type="text" size="mini" aria-label="清空日期" title="不限日期" onClick={event => {
        event.stopPropagation(); commit('', '');
      }}>×</Button>}
    </div>
  </Trigger>;
}

/** Disclosure does not own any filter values; the host supplies the number of active categories. */
export function UiFilterDisclosure({ expanded, onExpandedChange, activeCount = 0, controlsId, collapsedLabel = '高级筛选', expandedLabel = '收起筛选', className }: UiFilterDisclosureProps) {
  const count = Number.isFinite(activeCount) ? Math.max(0, Math.floor(activeCount)) : 0;
  return <Button type="text" className={`nj-theme nj-filter-disclosure${!expanded && count ? ' has-values' : ''}${className ? ` ${className}` : ''}`} aria-expanded={expanded} aria-controls={controlsId} aria-label={expanded ? expandedLabel : count ? `${collapsedLabel}，已填写 ${count} 类条件` : collapsedLabel} onClick={() => onExpandedChange(!expanded)}>
    <span className="nj-original-filter-icon" aria-hidden="true">☷</span><span>{expanded ? expandedLabel : collapsedLabel}</span>
    <UiCaret open={expanded} />
  </Button>;
}

export function UiFilterField({ label, htmlFor, id, title, className, children }: UiFilterFieldProps) {
  return <div id={id} className={`nj-theme nj-field${className ? ` ${className}` : ''}`}><label htmlFor={htmlFor} title={title}>{label}</label>{children}</div>;
}

/** The host owns column definitions and field placement; this wrapper only standardizes spacing. */
export function UiFilterGrid({ children, expanded = false, className, gridClassName, columns }: UiFilterGridProps) {
  return <div className={`nj-theme nj-filters${expanded ? ' is-expanded' : ''}${className ? ` ${className}` : ''}`}><div className={`nj-filter-grid${gridClassName ? ` ${gridClassName}` : ''}`} style={columns ? { gridTemplateColumns: columns } : undefined}>{children}</div></div>;
}

export function UiFilterActions({ children, className }: UiFilterActionsProps) {
  return <div className={`nj-theme nj-filter-actions${className ? ` ${className}` : ''}`}>{children}</div>;
}
