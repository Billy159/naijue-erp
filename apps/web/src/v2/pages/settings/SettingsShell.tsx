import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Select } from '@arco-design/web-react';
import type { LatestQuery } from '../../../loading/latest-query.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { auditActionLabels, auditModuleLabels, type SettingsAuditCapability, type SettingsAuditItem, type SettingsAuditValue } from '../../../settings/audit/contracts.ts';
import { SettingsAuditController } from '../../../settings/audit/controller.ts';
import type { SettingsDirectoryKind, SettingsDirectoryReader, SettingsReference } from '../../../settings/stores/maintenance-contracts.ts';
import { UiAlertBar, UiButton, UiDataTable, UiDateRange, UiDrawer, UiEmpty, UiFilterBar, UiFilterInput, UiFilterRegion, UiModal, UiPagination, UiSelect, type UiDataColumn, type UiSelectChoice } from '../../ui/index.ts';
import { popupAlign } from '../../ui/tokens.ts';
import { formatAuditTimestamp, inferLocationRegion, readSettingsErrorMessage, SETTINGS_PAGE_SIZES, sortByRegionOrder, toSettingsPageSize } from './settings-shared.ts';
import './settings.css';

export interface SettingsTabItem {
  readonly key: string;
  readonly label: string;
  readonly count?: number | undefined;
  readonly active: boolean;
  readonly onSelect: () => void;
}

export function SettingsTabs(p: { readonly ariaLabel: string; readonly items: readonly SettingsTabItem[] }) {
  if (p.items.length <= 1) return null;
  return (
    <div className="nj-settings-tabs" role="tablist" aria-label={p.ariaLabel}>
      {p.items.map(it => (
        <button key={it.key} type="button" role="tab" aria-selected={it.active} className={`nj-settings-tab${it.active ? ' is-active' : ''}`} onClick={it.onSelect}>
          <span>{it.label}</span>
          {it.count !== undefined ? <span className="nj-settings-tab__count">{it.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function SettingsField(p: { readonly title: string; readonly required?: boolean; readonly error?: string | undefined; readonly help?: ReactNode; readonly children: ReactNode }) {
  return (
    <div className={`td-meta-field${p.error ? ' is-invalid' : ''}`} role="group" aria-label={p.title}>
      <span className="td-meta-label">{p.title}{p.required ? <i className="td-req"> *</i> : null}</span>
      {p.children}
      {p.error ? <small className="nj-settings-field-error" role="alert">{p.error}</small> : p.help ? <small className="nj-settings-field-help">{p.help}</small> : null}
    </div>
  );
}

export function SettingsEditorDrawer(p: {
  readonly visible: boolean;
  readonly variant?: 'default' | 'staff';
  readonly title: ReactNode;
  readonly statusTag?: ReactNode;
  readonly dirty?: boolean;
  readonly loading?: boolean;
  readonly loadingLabel?: string;
  readonly alerts?: ReactNode;
  readonly children: ReactNode;
  readonly footerLeft?: ReactNode;
  readonly cancelLabel?: string;
  readonly okLabel?: string;
  readonly okDanger?: boolean;
  readonly okLoading?: boolean;
  readonly okDisabled?: boolean;
  readonly onCancel: () => void;
  readonly onOk?: () => void;
  readonly discardPrompt?: { readonly visible: boolean; readonly title?: string; readonly body?: string; readonly onKeepEditing: () => void; readonly onDiscard: () => void };
}) {
  const isStaff = p.variant === 'staff';
  return (
    <>
      <UiDrawer
        visible={p.visible}
        width={isStaff ? 560 : 520}
        className={isStaff ? 'nj-settings-drawer nj-settings-drawer--staff' : 'nj-settings-drawer'}
        bodyClassName="td-drawer-body"
        closeLabel="返回列表"
        maskClosable={false}
        onClose={p.onCancel}
        title={
          <div className="td-head-left">
            <span className="td-doc-no">{p.title}</span>
            {p.statusTag}
            {p.dirty ? <span className="td-save-state is-dirty">· 有未保存修改</span> : null}
          </div>
        }
        footer={
          <div className="td-footer">
            <div className="td-footer-left">{p.footerLeft ? <span className="td-kbd-hint">{p.footerLeft}</span> : null}</div>
            <div className="td-footer-right">
              <UiButton onClick={p.onCancel} disabled={Boolean(p.okLoading)}>{p.cancelLabel ?? '取消'}</UiButton>
              {p.onOk ? <UiButton type="primary" status={p.okDanger ? 'danger' : 'default'} loading={Boolean(p.okLoading)} disabled={Boolean(p.okDisabled)} onClick={p.onOk}>{p.okLabel ?? '保存'}</UiButton> : null}
            </div>
          </div>
        }
      >
        {p.loading ? (
          <div className="nj-settings-form" aria-busy="true">
            <span className="nj-settings-field-help">{p.loadingLabel ?? '正在加载资料…'}</span>
            <span className="nj-skeleton" style={{ width: '48%', height: 14 }} />
            <span className="nj-skeleton" style={{ width: '100%', height: 32 }} />
            <span className="nj-skeleton" style={{ width: '40%', height: 14 }} />
            <span className="nj-skeleton" style={{ width: '100%', height: 32 }} />
          </div>
        ) : (
          <>
            <div className="td-alerts">{p.alerts}</div>
            <div className="nj-settings-form">{p.children}</div>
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
          <p style={{ margin: 0 }}>{p.discardPrompt.body ?? '刚才改的内容还没保存，直接关闭会丢失，要放弃修改吗？'}</p>
        </UiModal>
      ) : null}
    </>
  );
}

export function SettingsDetailLoadingDrawer<TParam, TResult, TItem>(p: {
  readonly variant?: 'default' | 'staff';
  readonly title: string;
  readonly loadingLabel: string;
  readonly notFoundLabel: string;
  readonly detail: LatestQuery<TParam, TResult>;
  readonly extract: (d: TResult) => TItem | null | undefined;
  readonly onLoaded: (i: TItem) => void;
  readonly onClose: () => void;
}) {
  const state = useSyncExternalStore(p.detail.subscribe, p.detail.getSnapshot, p.detail.getSnapshot);
  const delivered = useRef(false);
  const item = state.phase === 'success' && state.success ? p.extract(state.success.data) : null;
  useEffect(() => { if (!delivered.current && item) { delivered.current = true; p.onLoaded(item); } }, [item, p.onLoaded]);
  return (
    <SettingsEditorDrawer
      visible
      {...(p.variant ? { variant: p.variant } : {})}
      title={p.title}
      loading={state.phase === 'idle' || state.phase === 'loading' || Boolean(item)}
      loadingLabel={p.loadingLabel}
      onCancel={p.onClose}
    >
      {state.phase === 'error' ? (
        <UiAlertBar tone="danger" label="读取失败" actions={state.request ? <UiButton type="text" onClick={() => void p.detail.run(state.request!.parameters)}>重试</UiButton> : undefined}>
          {readSettingsErrorMessage(state.error)}
        </UiAlertBar>
      ) : (
        <UiAlertBar tone="warning" label="未找到">{p.notFoundLabel}</UiAlertBar>
      )}
    </SettingsEditorDrawer>
  );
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

export function useSettingsDirectory(scope: ReadScope, reader: SettingsDirectoryReader | undefined, kind: 'halls' | 'payment-methods' | 'warehouses', hallId: string | null = null, refreshKey = 0): readonly SettingsReference[] {
  const [items, setItems] = useState<readonly SettingsReference[]>([]);
  useEffect(() => {
    if (!reader || !scope.active || (kind === 'warehouses' && !hallId)) { setItems([]); return; }
    const ac = new AbortController();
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
        setItems(kind === 'halls' || kind === 'warehouses' ? sortByRegionOrder(all) : all);
      } catch {
        if (!ac.signal.aborted && scope.active) setItems([]);
      }
    })();
    return () => ac.abort();
  }, [scope, reader, kind, hallId, refreshKey]);
  return items;
}

export function toDirectoryChoices(items: readonly SettingsReference[], selected: SettingsReference | null, showCity = false): readonly UiSelectChoice[] {
  const map = new Map<string, SettingsReference>();
  for (const it of items) map.set(it.id, it);
  if (selected) {
    const prev = map.get(selected.id);
    map.set(selected.id, selected.name ? selected : (prev ?? selected));
  }
  const list = showCity ? sortByRegionOrder([...map.values()]) : [...map.values()];
  return list.map(it => {
    const name = it.name ?? '名称未提供';
    const info = showCity ? inferLocationRegion(name) : null;
    return { value: it.id, label: name, ...(info?.city ? { meta: info.city } : {}), ...(info?.province ? { search: `${name} ${info.province} ${info.city}` } : {}) };
  });
}

export function SettingsCustomerSelect(p: { readonly id?: string; readonly scope: ReadScope; readonly reader: SettingsDirectoryReader | undefined; readonly selected: SettingsReference | null; readonly disabled?: boolean; readonly placeholder?: string; readonly onChange: (v: SettingsReference | null) => void }) {
  const { scope, reader, selected, disabled = false } = p;
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<readonly SettingsReference[]>([]);
  const [loading, setLoading] = useState(false);
  const openRef = useRef(false);
  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  openRef.current = open;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const load = useCallback((q: string) => {
    if (!reader || !scope.active || !mountedRef.current || !openRef.current) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setLoading(true);
    void reader.read('customers', { search: q.trim(), page: 1, pageSize: 50, hallId: null }, ac.signal)
      .then(res => { if (!ac.signal.aborted && mountedRef.current && scope.active) setItems(res.items); })
      .catch(() => {})
      .finally(() => { if (mountedRef.current && abortRef.current === ac) setLoading(false); });
  }, [reader, scope]);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
      setLoading(false);
      return;
    }
    load('');
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    };
  }, [open, load]);

  const map = useMemo(() => {
    const m = new Map<string, SettingsReference>();
    for (const it of items) m.set(it.id, it);
    if (selected) {
      const prev = m.get(selected.id);
      m.set(selected.id, selected.name ? selected : (prev ?? selected));
    }
    return m;
  }, [items, selected]);

  return (
    <Select
      {...(p.id ? { id: p.id } : {})}
      value={(selected?.id || undefined) as any}
      placeholder={p.placeholder ?? '请选择默认零售客户'}
      disabled={disabled || !reader}
      allowClear
      showSearch
      filterOption={false}
      loading={loading}
      animation={false}
      aria-label="默认零售客户"
      className="nj-theme nj-select"
      suffixIcon={
        <svg className={`nj-original-caret${open ? ' is-open' : ''}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
        </svg>
      }
      onVisibleChange={setOpen}
      onSearch={(q, reason) => {
        if (!openRef.current || reason !== 'manual') return;
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => { if (openRef.current && mountedRef.current) load(q); }, 180);
      }}
      triggerProps={{ className: 'nj-popup', classNames: 'nj-instant', duration: 0, popupAlign, position: 'bl', autoAlignPopupWidth: true, autoAlignPopupMinWidth: true }}
      dropdownMenuClassName="nj-select-menu"
      dropdownMenuStyle={{ maxHeight: 'var(--nj-popup-max-height)' }}
      dropdownRender={menu => <div className="nj-select-panel nj-select-panel--single">{menu}</div>}
      renderFormat={(_opt, val) => map.get(String(val ?? ''))?.name ?? '名称未提供'}
      onChange={val => p.onChange(val ? (map.get(String(val)) ?? null) : null)}
    >
      {[...map.values()].map(it => (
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

export function SettingsAuditDrawerV2(p: { readonly visible: boolean; readonly scope: ReadScope; readonly capability: SettingsAuditCapability; readonly onAccessFailure: (k: 'unauthenticated' | 'forbidden') => void; readonly onClose: () => void }) {
  const accessRef = useRef(p.onAccessFailure);
  accessRef.current = p.onAccessFailure;
  const [binding, setBinding] = useState<{ scope: ReadScope; capability: SettingsAuditCapability; controller: SettingsAuditController } | null>(null);
  useEffect(() => {
    if (!p.visible || !p.scope.active) return;
    const controller = new SettingsAuditController({ scope: p.scope, reader: p.capability.reader, allowedModules: p.capability.allowedModules, onAccessFailure: k => accessRef.current(k), hasUnresolvedWrite: p.capability.hasUnresolvedWrite });
    setBinding({ scope: p.scope, capability: p.capability, controller });
    return () => controller.dispose();
  }, [p.visible, p.scope, p.capability]);
  if (!p.visible) return null;
  if (!binding || binding.scope !== p.scope || binding.capability !== p.capability || !binding.controller.scope.active) {
    return (
      <UiDrawer visible width="min(calc(100vw - 48px), 1080px)" className="nj-settings-audit-drawer" title={<div className="td-head-left"><span className="td-doc-no">基础设置操作记录</span></div>} maskClosable={false} onClose={p.onClose}>
        <div className="td-drawer-body" aria-busy="true"><span className="nj-skeleton" style={{ width: '55%', height: 24 }} /><span className="nj-skeleton" style={{ width: '100%', height: 220 }} /></div>
      </UiDrawer>
    );
  }
  return <AuditBody controller={binding.controller} onClose={p.onClose} />;
}

function AuditBody({ controller, onClose }: { readonly controller: SettingsAuditController; readonly onClose: () => void }) {
  const form = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const state = useSyncExternalStore(controller.query.subscribe, controller.query.getSnapshot, controller.query.getSnapshot);
  useEffect(() => { controller.start(); }, [controller]);
  const modChoices = useMemo(() => controller.allowedModules.map(v => ({ value: v, label: auditModuleLabels[v] })), [controller.allowedModules]);
  const actChoices = useMemo(() => Object.entries(auditActionLabels).map(([value, label]) => ({ value, label })), []);
  const columns = useMemo<readonly UiDataColumn<SettingsAuditItem>[]>(() => [
    { key: 'occurredAt', header: '时间', className: 'nj-tabular nj-muted-cell', render: r => formatAuditTimestamp(r.occurredAt) },
    { key: 'actor', header: '操作人', render: r => r.actor.name ?? r.actor.loginName ?? '未知' },
    { key: 'module', header: '模块', render: r => auditModuleLabels[r.module] },
    { key: 'object', header: '对象', render: r => r.object.name ?? r.object.code ?? '名称未提供' },
    { key: 'action', header: '操作', render: r => r.action ? auditActionLabels[r.action] : '未记录' },
    { key: 'changes', header: '变化字段', className: 'nj-settings-wrap-cell', render: renderChanges },
  ], []);
  if (form.disposed || !form.draft) return null;
  const d = form.draft, cur = state.success, loading = state.phase === 'loading', rows = form.readDenied ? [] : cur?.data.items ?? [], errs = Object.values(form.errors).filter(Boolean);
  return (
    <UiDrawer
      visible
      width="min(calc(100vw - 48px), 1080px)"
      className="nj-settings-audit-drawer"
      closeLabel="关闭操作记录"
      maskClosable={false}
      onClose={onClose}
      title={<div className="td-head-left"><span className="td-doc-no">基础设置操作记录</span></div>}
      footer={<UiPagination total={form.readDenied ? 0 : cur?.data.total ?? 0} current={cur?.parameters.page ?? 1} pageSize={cur?.parameters.pageSize ?? 20} pageSizes={SETTINGS_PAGE_SIZES} unit="条" onPageChange={p => { if (!loading) controller.page(p); }} onPageSizeChange={s => { if (!loading) controller.pageSize(toSettingsPageSize(s)); }} />}
    >
      <UiFilterRegion aria-label="操作记录筛选">
        <UiFilterBar
          onQuery={() => controller.apply()}
          onReset={() => controller.reset()}
          fields={[
            { key: 'module', label: '模块', render: id => <UiSelect id={id} ariaLabel="模块" placeholder="全部模块" allowClear showSearch={false} value={d.module === 'ALL' ? '' : d.module} choices={modChoices} onChange={v => controller.update({ module: (v || 'ALL') as typeof d.module })} /> },
            { key: 'object', label: '数据对象', render: id => <UiFilterInput id={id} aria-label="数据对象" placeholder="搜索名称或编码" value={d.objectSearch} onChange={objectSearch => controller.update({ objectSearch })} onPressEnter={() => controller.apply()} /> },
            { key: 'actor', label: '操作人', render: id => <UiFilterInput id={id} aria-label="操作人" placeholder="搜索操作人" value={d.actorSearch} onChange={actorSearch => controller.update({ actorSearch })} onPressEnter={() => controller.apply()} /> },
            { key: 'action', label: '操作类型', render: id => <UiSelect id={id} ariaLabel="操作类型" placeholder="全部操作" allowClear showSearch={false} value={d.action === 'ALL' ? '' : d.action} choices={actChoices} onChange={v => controller.update({ action: (v || 'ALL') as typeof d.action })} /> },
            { key: 'date', label: '操作日期', render: id => <UiDateRange id={id} label="操作日期" start={d.dateFrom ?? ''} end={d.dateTo ?? ''} onChange={(s, e) => controller.update({ dateFrom: s || null, dateTo: e || null })} /> },
          ]}
        />
        {errs.length > 0 || state.phase === 'error' ? (
          <div className="nj-settings-alerts">
            {errs.map((m, i) => <UiAlertBar key={i} tone="danger" label="筛选有误">{m}</UiAlertBar>)}
            {state.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => controller.retry()}>重试</UiButton>}>{readSettingsErrorMessage(state.error)}{rows.length > 0 ? ' 当前仍显示上一次查询结果。' : ''}</UiAlertBar> : null}
          </div>
        ) : null}
      </UiFilterRegion>
      <UiDataTable<SettingsAuditItem> ariaLabel="基础设置操作记录表" rows={rows} columns={columns} rowKey={r => r.id} loading={loading} empty={<UiEmpty message="暂无操作记录" />} />
    </UiDrawer>
  );
}
