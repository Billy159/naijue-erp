import './settings.css';
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Select, Tabs } from '@arco-design/web-react';
import type { LatestQuery } from '../../../loading/latest-query.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { auditActionLabels, auditModuleLabels, blankAuditDraft, type SettingsAuditCapability, type SettingsAuditItem, type SettingsAuditModule, type SettingsAuditTarget, type SettingsAuditValue } from '../../../settings/audit/contracts.ts';
import { SettingsAuditController } from '../../../settings/audit/controller.ts';
import type { SettingsDirectoryReader, SettingsReference } from '../../../settings/stores/maintenance-contracts.ts';
import { UiAlertBar, UiButton, UiDataTable, UiDateRange, UiDrawer, UiEmpty, UiFilterActions, UiFilterBar, UiFilterField, UiFilterGrid, UiFilterInput, UiFilterRegion, UiFilterSelect, UiModal, UiPagination, UiSelect, type UiDataColumn, type UiFilterBarField, type UiFilterChoice, type UiSelectChoice } from '../../ui/index.ts';
import { formatAuditTimestamp, inferLocationInitials, inferLocationRegion, readSettingsErrorMessage, resolveBinaryMultiFilter, SETTINGS_PAGE_SIZES, sortByRegionOrder, toSettingsPageSize } from './settings-shared.ts';

const POPUP_ALIGN = { bottom: 4, top: 4 } as const;

interface SettingsTabItem {
  readonly key: string;
  readonly label: string;
  readonly active: boolean;
  readonly onSelect: () => void;
}

export function SettingsTabs(p: { readonly items: readonly SettingsTabItem[] }) {
  if (p.items.length <= 1) return null;
  const activeKey = p.items.find(it => it.active)?.key ?? p.items[0]?.key ?? '';
  return (
    <Tabs
      className="nj-theme nj-settings-arco-tabs"
      type="line"
      headerPadding={false}
      activeTab={activeKey}
      onChange={key => { p.items.find(it => it.key === key)?.onSelect(); }}
    >
      {p.items.map(it => <Tabs.TabPane key={it.key} title={it.label} />)}
    </Tabs>
  );
}

export function SettingsBinaryMultiFilter<TOn extends string, TOff extends string, TAll extends string>(p: {
  readonly id?: string;
  readonly label: string;
  readonly value: TOn | TOff | TAll;
  readonly onValue: TOn;
  readonly offValue: TOff;
  readonly allValue: TAll;
  readonly choices: readonly [UiFilterChoice & { readonly value: TOn }, UiFilterChoice & { readonly value: TOff }];
  readonly allLabel: string;
  readonly placeholder: string;
  readonly resetEpoch?: number;
  readonly onChange: (next: TOn | TOff | TAll) => void;
}) {
  const [selectAllMode, setSelectAllMode] = useState(false);
  useEffect(() => {
    if (p.value !== p.allValue) setSelectAllMode(false);
  }, [p.value, p.allValue]);
  useEffect(() => {
    setSelectAllMode(false);
  }, [p.resetEpoch]);
  const selectedValues = p.value === p.allValue
    ? (selectAllMode ? [p.onValue, p.offValue] : [])
    : [p.value];
  return (
    <UiFilterSelect
      {...(p.id ? { id: p.id } : {})}
      label={p.label}
      value={selectedValues}
      choices={p.choices}
      allLabel={p.allLabel}
      placeholder={p.placeholder}
      onChange={vals => {
        const { next, selectAll } = resolveBinaryMultiFilter(vals, p.onValue, p.offValue, p.allValue);
        setSelectAllMode(selectAll);
        p.onChange(next);
      }}
    />
  );
}

export function useSettingsNotice(autoHideMs = 4000) {
  const [notice, setNotice] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearNotice = useCallback(() => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    setNotice(null);
  }, []);
  const showNotice = useCallback((message: string) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setNotice(message);
    timerRef.current = setTimeout(() => { timerRef.current = null; setNotice(null); }, autoHideMs);
  }, [autoHideMs]);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  return { notice, showNotice, clearNotice };
}

export function useDebouncedCallback<T>(fn: (arg: T) => void, delayMs = 250) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = useCallback(() => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
  }, []);
  const schedule = useCallback((arg: T) => {
    cancel();
    timerRef.current = setTimeout(() => { timerRef.current = null; fnRef.current(arg); }, delayMs);
  }, [cancel, delayMs]);
  const flush = useCallback((arg: T) => {
    cancel();
    fnRef.current(arg);
  }, [cancel]);
  useEffect(() => cancel, [cancel]);
  return { schedule, flush, cancel };
}

export function settingsSearchField(label: string, placeholder: string, getValue: () => string,
  update: (search: string) => void, debounce: ReturnType<typeof useDebouncedCallback<string>>): UiFilterBarField {
  function change(search: string) {
    const previous = getValue().trim(), next = search.trim();
    update(search);
    if (!next && previous) debounce.flush('');
    else if (next !== previous) debounce.schedule(search);
  }
  return { key: 'search', label, render: id => (
    <UiFilterInput id={id} aria-label={placeholder} placeholder={placeholder} value={getValue()}
      onChange={change} onPressEnter={() => debounce.flush(getValue())} />
  ) };
}

export function SettingsToggleFooter(p: {
  alreadyTarget: boolean; pending: boolean; locked: boolean; danger: boolean; confirmLabel: string;
  refresh: () => void; cancel: () => void; confirm: () => void;
}) {
  if (p.alreadyTarget) return <UiButton type="primary" onClick={p.refresh}>刷新列表并关闭</UiButton>;
  return <>
    <UiButton disabled={p.pending} onClick={p.cancel}>取消</UiButton>
    <UiButton type="primary" status={p.danger ? 'danger' : 'default'} loading={p.pending} disabled={p.locked} onClick={p.confirm}>{p.confirmLabel}</UiButton>
  </>;
}

export function SettingsInstantFilterBar(p: {
  readonly fields: readonly UiFilterBarField[];
  readonly hasActiveFilter: boolean;
  readonly onReset: () => void;
  readonly compact?: boolean;
  readonly className?: string;
}) {
  const instanceId = useId();
  if (p.compact) {
    return (
      <div className={`nj-settings-inline-filter${p.className ? ` ${p.className}` : ''}`}>
        {p.fields.map(({ key, label, render }) => {
          const id = `${instanceId}-${key}`;
          const cls = key === 'search' ? 'nj-settings-filter-field--wide' : key === 'status' ? 'nj-settings-filter-field--narrow' : 'nj-settings-filter-field';
          return <UiFilterField key={key} label={label} htmlFor={id} className={cls}>{render(id)}</UiFilterField>;
        })}
        {p.hasActiveFilter ? <UiButton onClick={p.onReset}>重置</UiButton> : null}
      </div>
    );
  }
  const cols = Math.min(6, Math.max(1, p.fields.length));
  return (
    <UiFilterGrid {...(p.className ? { className: p.className } : {})} gridClassName={`nj-filter-bar nj-filter-bar--${cols}`}>
      <div className={`nj-filter-line nj-filter-line--${cols}`}>
        {p.fields.map(({ key, label, render }) => {
          const id = `${instanceId}-${key}`;
          return <UiFilterField key={key} label={label} htmlFor={id}>{render(id)}</UiFilterField>;
        })}
      </div>
      <UiFilterActions>
        <UiButton disabled={!p.hasActiveFilter} onClick={p.onReset}>重置</UiButton>
      </UiFilterActions>
    </UiFilterGrid>
  );
}

export function SettingsField(p: { readonly title: string; readonly required?: boolean; readonly error?: string | undefined; readonly help?: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="td-meta-field" role="group" aria-label={p.title}>
      <span className="td-meta-label">{p.title}{p.required ? <i className="td-req"> *</i> : null}</span>
      <div className={`nj-field-err-wrap${p.error ? ' is-field-error' : ''}`}>{p.children}</div>
      {p.error ? <small className="nj-settings-field-error" role="alert">{p.error}</small> : p.help ? <small className="nj-settings-field-help">{p.help}</small> : null}
    </div>
  );
}

export function SettingsEditorDrawer(p: {
  readonly visible: boolean;
  readonly variant?: 'default' | 'staff';
  readonly title: ReactNode;
  readonly code?: string | undefined;
  readonly statusTag?: ReactNode;
  readonly dirty?: boolean;
  readonly loading?: boolean;
  readonly loadingLabel?: string;
  readonly autoFocusFirst?: boolean;
  readonly alerts?: ReactNode;
  readonly children: ReactNode;
  readonly cancelLabel?: string;
  readonly okLabel?: string;
  readonly okDanger?: boolean;
  readonly okLoading?: boolean;
  readonly okDisabled?: boolean;
  readonly okTitle?: string | undefined;
  readonly onViewAudit?: (() => void) | undefined;
  readonly onCancel: () => void;
  readonly onOk?: (() => void) | undefined;
  readonly discardPrompt?: { readonly visible: boolean; readonly title?: string; readonly body?: string; readonly onKeepEditing: () => void; readonly onDiscard: () => void };
}) {
  const isStaff = p.variant === 'staff';
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!p.visible || p.loading || !p.autoFocusFirst) return;
    const raf = requestAnimationFrame(() => {
      formRef.current?.querySelector<HTMLInputElement>('input:not([disabled]):not([type="checkbox"])')?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [p.visible, p.loading, p.autoFocusFirst]);
  return (
    <>
      <UiDrawer
        visible={p.visible}
        width={isStaff ? 560 : 520}
        className={isStaff ? 'nj-settings-drawer nj-settings-drawer--staff' : 'nj-settings-drawer'}
        bodyClassName="td-drawer-body"
        closeLabel="返回列表"
        maskClosable={!p.dirty}
        onClose={p.onCancel}
        title={
          <div className="td-head-left">
            <span className="td-doc-no">{p.title}</span>
            {p.code ? <span className="nj-settings-drawer-code" title={p.code}>{p.code}</span> : null}
            {p.statusTag}
          </div>
        }
        extra={
          !p.loading && p.onViewAudit ? (
            <div className="td-head-actions">
              <UiButton type="text" className="td-ghost-btn" onClick={p.onViewAudit}>操作记录</UiButton>
            </div>
          ) : undefined
        }
        footer={
          !p.loading && p.onOk ? (
            <div className="nj-settings-drawer-foot">
              <div className="nj-settings-drawer-foot-left">
                {p.dirty ? <span className="td-save-state is-dirty">有未保存修改</span> : null}
              </div>
              <div className="td-head-actions">
                <UiButton onClick={p.onCancel} disabled={Boolean(p.okLoading)}>{p.cancelLabel ?? '取消'}</UiButton>
                <UiButton type="primary" status={p.okDanger ? 'danger' : 'default'} loading={Boolean(p.okLoading)} disabled={Boolean(p.okDisabled)} {...(p.okTitle ? { title: p.okTitle } : {})} onClick={p.onOk}>{p.okLabel ?? '保存'}</UiButton>
              </div>
            </div>
          ) : null
        }
      >
        {p.loading ? (
          <div className="nj-settings-form" aria-busy="true">
            <span className="nj-settings-field-help">{p.loadingLabel ?? '正在加载资料…'}</span>
            <span className="nj-skeleton nj-settings-skel-line" />
            <span className="nj-skeleton nj-settings-skel-input" />
            <span className="nj-skeleton nj-settings-skel-line" />
            <span className="nj-skeleton nj-settings-skel-input" />
          </div>
        ) : (
          <>
            <div className="td-alerts">{p.alerts}</div>
            <form
              ref={formRef}
              className="nj-settings-form"
              onKeyDown={e => {
                if (e.key === 'Enter' && (e.nativeEvent.isComposing || (e.target as HTMLElement | null)?.closest('.arco-select'))) {
                  e.preventDefault();
                }
              }}
              onSubmit={e => {
                e.preventDefault();
                if (p.onOk && !p.okDisabled && !p.okLoading) p.onOk();
              }}
            >
              {p.children}
              {p.onOk ? <button type="submit" hidden tabIndex={-1} aria-hidden="true" /> : null}
            </form>
          </>
        )}
      </UiDrawer>
      {p.discardPrompt ? (
        <UiModal
          visible={p.discardPrompt.visible}
          title={p.discardPrompt.title ?? '要放弃修改吗？'}
          width={420}
          onCancel={p.discardPrompt.onKeepEditing}
          footer={<><UiButton onClick={p.discardPrompt.onKeepEditing}>继续编辑</UiButton><UiButton type="primary" status="danger" onClick={p.discardPrompt.onDiscard}>放弃修改</UiButton></>}
        >
          <p className="nj-settings-modal-copy">{p.discardPrompt.body ?? '刚才改的内容还没保存，直接关闭会丢失，要放弃修改吗？'}</p>
        </UiModal>
      ) : null}
    </>
  );
}

export function useDetailLoader<TParam, TResult, TItem>(detail: LatestQuery<TParam, TResult> | null, active: boolean, extract: (d: TResult) => TItem | null | undefined, onLoaded: (i: TItem) => void) {
  const empty = useMemo(() => ({ phase: 'idle' as const, request: null, success: null, error: null }), []);
  const noSub = useCallback(() => () => {}, []);
  const state = useSyncExternalStore(detail?.subscribe ?? noSub, detail?.getSnapshot ?? (() => empty), detail?.getSnapshot ?? (() => empty));
  const lastSeq = useRef<number | null>(null);
  const item = active && state.phase === 'success' && state.success ? extract(state.success.data) : null;
  const seq = active && state.phase === 'success' && state.success ? state.success.sequence : null;
  useEffect(() => {
    if (!active) { lastSeq.current = null; return; }
    if (item && seq !== null && lastSeq.current !== seq) { lastSeq.current = seq; onLoaded(item); }
  }, [active, item, seq, onLoaded]);
  return { state, loading: active && (state.phase === 'idle' || state.phase === 'loading' || Boolean(item)) };
}

export function useUncertainAutoRecover(phase: string, requestKey: string | null | undefined, recover: () => void) {
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (phase !== 'uncertain' || !requestKey) {
      if (phase === 'idle' || phase === 'committed') last.current = null;
      return;
    }
    if (last.current !== requestKey) { last.current = requestKey; recover(); }
  }, [phase, requestKey, recover]);
}

interface SettingsDirectoryState {
  readonly items: readonly SettingsReference[];
  readonly loading: boolean;
  readonly loaded: boolean;
  readonly error: boolean;
}

export function useSettingsDirectoryState(scope: ReadScope, reader: SettingsDirectoryReader | undefined, kind: 'halls' | 'payment-methods' | 'warehouses', hallId: string | null = null, refreshKey = 0, preferredId: string | null = null): SettingsDirectoryState {
  const [state, setState] = useState<SettingsDirectoryState>({ items: [], loading: false, loaded: false, error: false });
  useEffect(() => {
    if (!reader || !scope.active || (kind === 'warehouses' && !hallId)) {
      setState({ items: [], loading: false, loaded: false, error: false });
      return;
    }
    const ac = new AbortController();
    setState({ items: [], loading: true, loaded: false, error: false });
    void (async () => {
      try {
        const all: SettingsReference[] = [];
        let page = 1;
        while (page <= 5) {
          const res = await reader.read(kind, { search: '', page, pageSize: 100, hallId: kind === 'warehouses' ? hallId : null }, ac.signal);
          if (ac.signal.aborted || !scope.active) return;
          all.push(...res.items);
          if (all.length >= res.total || res.items.length === 0) break;
          page += 1;
        }
        setState({ items: kind === 'halls' || kind === 'warehouses' ? sortByRegionOrder(all, { employeeLocationId: preferredId }) : all, loading: false, loaded: true, error: false });
      } catch {
        if (!ac.signal.aborted && scope.active) setState({ items: [], loading: false, loaded: false, error: true });
      }
    })();
    return () => ac.abort();
  }, [scope, reader, kind, hallId, refreshKey, preferredId]);
  return state;
}

export function useSettingsDirectory(scope: ReadScope, reader: SettingsDirectoryReader | undefined, kind: 'halls' | 'payment-methods' | 'warehouses', hallId: string | null = null, refreshKey = 0, preferredId: string | null = null): readonly SettingsReference[] {
  return useSettingsDirectoryState(scope, reader, kind, hallId, refreshKey, preferredId).items;
}

export function toDirectoryChoices(items: readonly SettingsReference[], selected: SettingsReference | null, showCity = false, preferredId?: string | null): readonly UiSelectChoice[] {
  const map = new Map<string, SettingsReference>();
  for (const it of items) map.set(it.id, it);
  if (selected) {
    const prev = map.get(selected.id);
    map.set(selected.id, selected.name ? selected : (prev ?? selected));
  }
  const list = showCity ? sortByRegionOrder([...map.values()], { employeeLocationId: preferredId ?? undefined }) : [...map.values()];
  return list.map(it => {
    const name = it.name ?? '名称未提供';
    const info = showCity ? inferLocationRegion(name) : null;
    const initials = showCity ? inferLocationInitials(name) : '';
    const search = showCity ? [name, info?.province ?? '', info?.city ?? '', initials].filter(Boolean).join(' ') : '';
    return { value: it.id, label: name, ...(info?.city ? { meta: info.city } : {}), ...(search ? { search } : {}) };
  });
}

export function SettingsCustomerSelect(p: { readonly id?: string; readonly scope: ReadScope; readonly reader: SettingsDirectoryReader | undefined; readonly selected: SettingsReference | null; readonly disabled?: boolean; readonly placeholder?: string; readonly onChange: (v: SettingsReference | null) => void }) {
  const { scope, reader, selected, disabled = false } = p;
  const [open, setOpen] = useState(false);
  const [listState, setListState] = useState<{ readonly items: readonly SettingsReference[]; readonly total: number; readonly exhausted: boolean }>({ items: [], total: 0, exhausted: false });
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<{ readonly query: string; readonly page: number; readonly append: boolean } | null>(null);
  const openRef = useRef(false);
  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queryRef = useRef('');
  const pageRef = useRef(1);
  const loadingRef = useRef(false);
  const loadingMoreRef = useRef(false);
  openRef.current = open;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const loadPage = useCallback((q: string, nextPage: number, append: boolean) => {
    if (!reader || !scope.active || !mountedRef.current || !openRef.current) return;
    if (append && (loadingRef.current || loadingMoreRef.current)) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const trimmed = q.trim();
    if (!append) {
      loadingRef.current = true;
      loadingMoreRef.current = false;
      setLoading(true);
      setLoadingMore(false);
      setError(null);
    } else {
      loadingMoreRef.current = true;
      setLoadingMore(true);
      setError(null);
    }
    void reader.read('customers', { search: trimmed, page: nextPage, pageSize: 20, hallId: null }, ac.signal)
      .then(res => {
        if (ac.signal.aborted || !mountedRef.current || !scope.active) return;
        queryRef.current = trimmed;
        pageRef.current = nextPage;
        setListState(prev => {
          if (!append) {
            return { items: res.items, total: res.total, exhausted: res.items.length === 0 || res.items.length >= res.total };
          }
          const seen = new Set(prev.items.map(it => it.id));
          const merged = [...prev.items, ...res.items.filter(it => !seen.has(it.id))];
          return { items: merged, total: res.total, exhausted: res.items.length === 0 || merged.length >= res.total };
        });
      })
      .catch(() => {
        if (!ac.signal.aborted && mountedRef.current) setError({ query: trimmed, page: nextPage, append });
      })
      .finally(() => {
        if (mountedRef.current && abortRef.current === ac) {
          loadingRef.current = false;
          loadingMoreRef.current = false;
          setLoading(false);
          setLoadingMore(false);
        }
      });
  }, [reader, scope]);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
      loadingRef.current = false;
      loadingMoreRef.current = false;
      setLoading(false);
      setLoadingMore(false);
      setError(null);
      return;
    }
    loadPage('', 1, false);
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
      loadingRef.current = false;
      loadingMoreRef.current = false;
    };
  }, [open, loadPage]);

  const { items, total, exhausted } = listState;
  const map = useMemo(() => {
    const m = new Map<string, SettingsReference>();
    for (const it of items) m.set(it.id, it);
    if (selected) {
      const prev = m.get(selected.id);
      m.set(selected.id, selected.name ? selected : (prev ?? selected));
    }
    return m;
  }, [items, selected]);

  const hasMore = !exhausted && items.length < total;

  return (
    <Select
      {...(p.id ? { id: p.id } : {})}
      value={(selected?.id || undefined) as any}
      placeholder={p.placeholder ?? '请选择默认零售客户'}
      disabled={disabled || !reader}
      allowClear
      showSearch
      filterOption={false}
      loading={open && loading && items.length === 0}
      animation={false}
      aria-label="默认零售客户"
      className="nj-theme nj-select"
      suffixIcon={
        <svg className={`nj-original-caret${open ? ' is-open' : ''}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
        </svg>
      }
      onVisibleChange={setOpen}
      onPopupScroll={el => {
        if (!el || !hasMore || loadingRef.current || loadingMoreRef.current) return;
        if (el.scrollTop + el.clientHeight >= el.scrollHeight - 36) {
          loadPage(queryRef.current, pageRef.current + 1, true);
        }
      }}
      onSearch={(q, reason) => {
        if (!openRef.current || reason !== 'manual') return;
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => { if (openRef.current && mountedRef.current) loadPage(q, 1, false); }, 160);
      }}
      notFoundContent={loading ? '正在查找客户…' : error ? '读取失败，请重试' : '没有匹配的客户'}
      triggerProps={{ className: 'nj-popup', classNames: 'nj-instant', duration: 0, popupAlign: POPUP_ALIGN, position: 'bl', autoAlignPopupWidth: false, autoAlignPopupMinWidth: true }}
      dropdownMenuClassName="nj-select-menu"
      dropdownMenuStyle={{ maxHeight: 'var(--nj-popup-max-height)', minWidth: 280 }}
      dropdownRender={menu => (
        <div className="nj-select-panel nj-select-panel--single">
          {menu}
          {error ? (
            <div className="nj-settings-select-foot">
              <span className="nj-settings-muted">读取失败</span>
              <UiButton type="text" onMouseDown={e => e.preventDefault()} onClick={() => loadPage(error.query, error.page, error.append)}>重试</UiButton>
            </div>
          ) : loadingMore ? (
            <div className="nj-settings-select-foot"><span className="nj-settings-muted">正在加载更多…</span></div>
          ) : null}
        </div>
      )}
      renderFormat={(_opt, val) => map.get(String(val ?? ''))?.name ?? '名称未提供'}
      onChange={val => p.onChange(val ? (map.get(String(val)) ?? null) : null)}
    >
      {items.map(it => (
        <Select.Option key={it.id} value={it.id}>
          <span className="nj-choice"><span title={it.name ?? '名称未提供'}>{it.name ?? '名称未提供'}</span></span>
        </Select.Option>
      ))}
    </Select>
  );
}

const HIDDEN_AUDIT = new Set(['created_operation_id', 'auth_version', 'created_at', 'updated_at', 'accounts', 'payment_halls']);
const fmtVal = (f: string, v: SettingsAuditValue) => v.state === 'ABSENT' ? '—' : v.state === 'NULL' ? '空' : v.state === 'IDS' ? (v.value.join('、') || '空') : v.state === 'ROW_COUNT' ? `${v.value} 项` : typeof v.value === 'boolean' ? (f === 'enabled' ? (v.value ? '正常' : '已停用') : f === 'login_enabled' ? (v.value ? '已开通' : '已关闭') : (v.value ? '是' : '否')) : String(v.value);
const renderChanges = (row: SettingsAuditItem) => {
  const vis = row.changes.filter(c => !HIDDEN_AUDIT.has(c.field));
  return !vis.length && !row.credentialActions.length ? <span className="nj-settings-muted">—</span> : (
    <div>
      {vis.map((c, i) => <div key={`${c.field}:${i}`}>{c.label}：{fmtVal(c.field, c.before)} → {fmtVal(c.field, c.after)}</div>)}
      {row.credentialActions.map((a, i) => <div key={`c:${i}`}>{a === 'CREATE' ? '设置登录密码' : '重置密码'}</div>)}
    </div>
  );
};

export function SettingsAuditDrawerV2(p: {
  readonly visible: boolean;
  readonly scope: ReadScope;
  readonly capability: SettingsAuditCapability;
  readonly defaultModule?: SettingsAuditModule;
  readonly target?: SettingsAuditTarget | undefined;
  readonly targetLabel?: string | undefined;
  readonly onAccessFailure: (k: 'unauthenticated' | 'forbidden') => void;
  readonly onClose: () => void;
}) {
  const accessRef = useRef(p.onAccessFailure);
  accessRef.current = p.onAccessFailure;
  const targetKey = p.target ? `${p.target.module}:${p.target.objectId}` : '';
  const [binding, setBinding] = useState<{ scope: ReadScope; capability: SettingsAuditCapability; defaultModule: SettingsAuditModule | undefined; targetKey: string; controller: SettingsAuditController } | null>(null);
  useEffect(() => {
    if (!p.visible || !p.scope.active) return;
    const validTarget = p.target && p.capability.allowedModules.includes(p.target.module) ? p.target : undefined;
    const retainedView = !validTarget && p.defaultModule && p.capability.allowedModules.includes(p.defaultModule)
      ? { draft: { ...blankAuditDraft, module: p.defaultModule }, applied: null }
      : undefined;
    const controller = new SettingsAuditController({
      scope: p.scope,
      reader: p.capability.reader,
      allowedModules: p.capability.allowedModules,
      onAccessFailure: k => accessRef.current(k),
      hasUnresolvedWrite: p.capability.hasUnresolvedWrite,
      ...(validTarget ? { target: validTarget } : {}),
      ...(retainedView ? { retainedView } : {}),
    });
    setBinding({ scope: p.scope, capability: p.capability, defaultModule: p.defaultModule, targetKey, controller });
    return () => controller.dispose();
  }, [p.visible, p.scope, p.capability, p.defaultModule, targetKey, p.target]);
  if (!p.visible) return null;
  const zIndex = p.target ? 1010 : undefined;
  const ready = binding && binding.scope === p.scope && binding.capability === p.capability && binding.defaultModule === p.defaultModule && binding.targetKey === targetKey && binding.controller.scope.active;
  return (
    <UiDrawer visible {...(zIndex ? { zIndex } : {})} width="min(calc(100vw - 48px), 1120px)" className="nj-settings-audit-drawer" closeLabel="关闭操作记录" footer={null} maskClosable onClose={p.onClose} title={<div className="td-head-left"><span className="td-doc-no">{p.targetLabel ? `操作记录 · ${p.targetLabel}` : '基础设置操作记录'}</span></div>}>
      {ready ? <AuditBody controller={binding.controller} /> : <div className="td-drawer-body" aria-busy="true"><span className="nj-skeleton nj-settings-skel-line" /><span className="nj-skeleton nj-settings-skel-input" /></div>}
    </UiDrawer>
  );
}

function AuditBody({ controller }: { readonly controller: SettingsAuditController }) {
  const form = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const state = useSyncExternalStore(controller.query.subscribe, controller.query.getSnapshot, controller.query.getSnapshot);
  useEffect(() => { controller.start(); }, [controller]);
  const modChoices = useMemo(() => controller.allowedModules.map(v => ({ value: v, label: auditModuleLabels[v] })), [controller.allowedModules]);
  const actChoices = useMemo(() => Object.entries(auditActionLabels).map(([value, label]) => ({ value, label })), []);
  const columns = useMemo<readonly UiDataColumn<SettingsAuditItem>[]>(() => [
    { key: 'occurredAt', header: '时间', className: 'nj-tabular nj-muted-cell', render: r => formatAuditTimestamp(r.occurredAt) },
    { key: 'actor', header: '操作人', render: r => r.actor.name ?? r.actor.loginName ?? '未知' },
    ...(!controller.targetLocked ? [
      { key: 'module', header: '模块', render: (r: SettingsAuditItem) => auditModuleLabels[r.module] },
      { key: 'object', header: '对象', render: (r: SettingsAuditItem) => r.object.name ?? r.object.code ?? '名称未提供' },
    ] : []),
    { key: 'action', header: '操作', render: r => r.action ? auditActionLabels[r.action] : '未记录' },
    { key: 'changes', header: '变化字段', className: 'nj-settings-wrap-cell', render: renderChanges },
  ], [controller.targetLocked]);
  if (form.disposed || !form.draft) return null;
  const d = form.draft, cur = state.success, activeQuery = state.request?.parameters ?? cur?.parameters ?? null, loading = state.phase === 'loading', rows = form.readDenied ? [] : cur?.data.items ?? [], errs = Object.values(form.errors).filter(Boolean);
  const changed = Boolean(activeQuery && (
    d.module !== activeQuery.module
    || d.objectSearch.trim() !== activeQuery.objectSearch.trim()
    || d.actorSearch.trim() !== activeQuery.actorSearch.trim()
    || d.action !== activeQuery.action
    || (d.dateFrom ?? null) !== (activeQuery.dateFrom ?? null)
    || (d.dateTo ?? null) !== (activeQuery.dateTo ?? null)
  ));
  return (
    <>
      <UiFilterRegion aria-label="操作记录筛选">
        <UiFilterBar
          onQuery={() => controller.apply()}
          onReset={() => controller.reset()}
          {...(changed ? { actionHint: '筛选条件已修改，点击「查询」更新列表' } : {})}
          fields={controller.targetLocked ? [
            { key: 'actor', label: '操作人', render: id => <UiFilterInput id={id} aria-label="操作人" placeholder="搜索操作人" value={d.actorSearch} onChange={actorSearch => controller.update({ actorSearch })} onPressEnter={() => controller.apply()} /> },
            { key: 'action', label: '操作类型', render: id => <UiSelect id={id} ariaLabel="操作类型" placeholder="全部操作" allowClear showSearch={false} value={d.action === 'ALL' ? '' : d.action} choices={actChoices} onChange={v => controller.update({ action: (v || 'ALL') as typeof d.action })} /> },
            { key: 'date', label: '操作日期', render: id => <UiDateRange id={id} label="操作日期" start={d.dateFrom ?? ''} end={d.dateTo ?? ''} onChange={(s, e) => controller.update({ dateFrom: s || null, dateTo: e || null })} /> },
          ] : [
            { key: 'module', label: '模块', render: id => <UiSelect id={id} ariaLabel="模块" placeholder="全部模块" allowClear showSearch={false} value={d.module === 'ALL' ? '' : d.module} choices={modChoices} onChange={v => controller.update({ module: (v || 'ALL') as typeof d.module })} /> },
            { key: 'object', label: '数据对象', render: id => <UiFilterInput id={id} aria-label="数据对象" placeholder="搜索名称或编码" value={d.objectSearch} onChange={objectSearch => controller.update({ objectSearch })} onPressEnter={() => controller.apply()} /> },
            { key: 'actor', label: '操作人', render: id => <UiFilterInput id={id} aria-label="操作人" placeholder="搜索操作人" value={d.actorSearch} onChange={actorSearch => controller.update({ actorSearch })} onPressEnter={() => controller.apply()} /> },
            { key: 'date', label: '操作日期', render: id => <UiDateRange id={id} label="操作日期" start={d.dateFrom ?? ''} end={d.dateTo ?? ''} onChange={(s, e) => controller.update({ dateFrom: s || null, dateTo: e || null })} /> },
          ]}
          {...(!controller.targetLocked ? {
            advancedFields: [
              { key: 'action', label: '操作类型', active: d.action !== 'ALL', render: id => <UiSelect id={id} ariaLabel="操作类型" placeholder="全部操作" allowClear showSearch={false} value={d.action === 'ALL' ? '' : d.action} choices={actChoices} onChange={v => controller.update({ action: (v || 'ALL') as typeof d.action })} /> },
            ],
          } : {})}
        />
        {errs.length > 0 || state.phase === 'error' ? (
          <div className="nj-settings-alerts">
            {errs.map((m, i) => <UiAlertBar key={i} tone="danger" label="筛选有误">{m}</UiAlertBar>)}
            {state.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => controller.retry()}>重试</UiButton>}>{readSettingsErrorMessage(state.error)}{rows.length > 0 ? ' 当前仍显示上一次查询结果。' : ''}</UiAlertBar> : null}
          </div>
        ) : null}
      </UiFilterRegion>
      <UiDataTable<SettingsAuditItem> ariaLabel="基础设置操作记录表" rows={rows} columns={columns} rowKey={r => r.id} loading={loading} empty={<UiEmpty message="暂无操作记录" />} />
      <UiPagination total={form.readDenied ? 0 : cur?.data.total ?? 0} current={cur?.parameters.page ?? 1} pageSize={cur?.parameters.pageSize ?? 20} pageSizes={SETTINGS_PAGE_SIZES} unit="条" onPageChange={p => { if (!loading) controller.page(p); }} onPageSizeChange={s => { if (!loading) controller.pageSize(toSettingsPageSize(s)); }} />
    </>
  );
}
