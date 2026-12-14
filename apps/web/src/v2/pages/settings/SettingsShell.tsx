import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Input, Trigger } from '@arco-design/web-react';
import { LatestQuery } from '../../../loading/latest-query.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { auditActionLabels, auditModuleLabels, blankAuditDraft, type SettingsAuditCapability, type SettingsAuditItem, type SettingsAuditModule, type SettingsAuditPage, type SettingsAuditQuery, type SettingsAuditValue } from '../../../settings/audit/contracts.ts';
import { SettingsAuditController } from '../../../settings/audit/controller.ts';
import type { SettingsDirectoryKind, SettingsDirectoryReader, SettingsReference } from '../../../settings/stores/maintenance-contracts.ts';
import { UiAlertBar, UiButton, UiDataTable, UiDatePicker, UiDrawer, UiEmpty, UiFilterInput, UiListPage, UiModal, UiPageHeader, UiPagination, UiSelect, type UiDataColumn } from '../../ui/index.ts';
import { formatAuditTimestamp, inferLocationRegion, readSettingsErrorMessage, SETTINGS_PAGE_SIZES, sortByRegionOrder, toSettingsPageSize } from './settings-shared.ts';
import './settings.css';

export interface SettingsRailItem { readonly key: string; readonly label: string; readonly meta?: ReactNode | undefined; readonly disabled?: boolean | undefined; readonly active: boolean; readonly onSelect: () => void; readonly children?: readonly { readonly key: string; readonly label: string; readonly meta?: ReactNode | undefined; readonly active: boolean; readonly onSelect: () => void }[] | undefined }
export interface SettingsRailSection { readonly key: string; readonly title?: string; readonly items: readonly SettingsRailItem[]; readonly note?: ReactNode }

export function SettingsSplitWorkbench(p: { readonly title: string; readonly headerActions?: ReactNode; readonly railAriaLabel: string; readonly sections: readonly SettingsRailSection[]; readonly toolbar?: ReactNode; readonly banners?: ReactNode; readonly hintStrip?: ReactNode; readonly table: ReactNode; readonly footer: ReactNode }) {
  return (
    <UiListPage className="nj-settings-page">
      <UiPageHeader title={p.title} actions={p.headerActions} />
      <div className="nj-settings-split">
        <aside className="nj-settings-rail" aria-label={p.railAriaLabel}>
          {p.sections.map((sec, idx) => (
            <div key={sec.key} className="nj-settings-rail-section">
              {idx > 0 ? <div className="nj-settings-rail-divider" aria-hidden="true" /> : null}
              {sec.title ? <div className="nj-settings-rail-title">{sec.title}</div> : null}
              {sec.items.map(it => <div key={it.key}>
                <button type="button" className={`nj-settings-rail-item${it.active ? ' is-active' : ''}`} aria-current={it.active ? 'page' : undefined} disabled={it.disabled} onClick={it.onSelect}><span className="nj-settings-rail-item__label" title={it.label}>{it.label}</span>{it.meta != null ? <span className="nj-settings-rail-item__meta">{it.meta}</span> : null}</button>
                {it.children?.length ? <div className="nj-settings-rail-children">{it.children.map(c => <button key={c.key} type="button" className={`nj-settings-rail-item nj-settings-rail-subitem${c.active ? ' is-active' : ''}`} aria-current={c.active ? 'true' : undefined} onClick={c.onSelect}><span className="nj-settings-rail-item__label" title={c.label}>{c.label}</span>{c.meta != null ? <span className="nj-settings-rail-subitem__city">{c.meta}</span> : null}</button>)}</div> : null}
              </div>)}
              {sec.note ? <div className="nj-settings-rail-note">{sec.note}</div> : null}
            </div>
          ))}
        </aside>
        <div className="nj-settings-main">{p.toolbar ? <div className="nj-settings-toolbar">{p.toolbar}</div> : null}{p.banners ? <div className="nj-settings-banners">{p.banners}</div> : null}{p.hintStrip ? <div className="nj-settings-hint-strip">{p.hintStrip}</div> : null}{p.table}{p.footer}</div>
      </div>
    </UiListPage>
  );
}

export function SettingsField(p: { readonly title: string; readonly required?: boolean; readonly error?: string | undefined; readonly help?: ReactNode; readonly children: ReactNode }) {
  return <div className={`nj-settings-field${p.error ? ' is-invalid' : ''}`} role="group" aria-label={p.title}><span className="nj-settings-field-label">{p.title}{p.required ? <i className="nj-settings-field-req">*</i> : null}</span>{p.children}{p.error ? <small className="nj-settings-field-error" role="alert">{p.error}</small> : p.help ? <small className="nj-settings-field-help">{p.help}</small> : null}</div>;
}
export function SettingsKvCard(p: { readonly title: string; readonly rows: readonly (readonly [string, ReactNode] | null | false | undefined)[]; readonly note?: ReactNode }) {
  return <div className="nj-settings-aside-card"><h3 className="nj-settings-aside-title">{p.title}</h3><div className="nj-settings-kv-list">{p.rows.filter((r): r is readonly [string, ReactNode] => Boolean(r)).map(([k, v]) => <div key={k} className="nj-settings-kv-row"><span>{k}</span><strong>{v}</strong></div>)}</div>{p.note ? <div className="nj-settings-field-help">{p.note}</div> : null}</div>;
}

export function SettingsEditorDrawer(p: { readonly visible: boolean; readonly size: 'wide' | 'compact'; readonly title: ReactNode; readonly subtitle?: ReactNode; readonly dirty?: boolean; readonly loading?: boolean; readonly loadingLabel?: string; readonly formContent: ReactNode; readonly asideContent: ReactNode; readonly alerts?: ReactNode; readonly footerLeft?: ReactNode; readonly cancelLabel?: string; readonly okLabel?: string; readonly okDanger?: boolean; readonly okLoading?: boolean; readonly okDisabled?: boolean; readonly onCancel: () => void; readonly onOk?: () => void; readonly discardPrompt?: { readonly visible: boolean; readonly title?: string; readonly body?: string; readonly onKeepEditing: () => void; readonly onDiscard: () => void } }) {
  return (
    <>
      <UiDrawer visible={p.visible} width={p.size === 'wide' ? 860 : 680} className={p.size === 'wide' ? 'nj-settings-drawer--wide' : 'nj-settings-drawer--compact'} maskClosable={false} onClose={p.onCancel}
        title={<div className="nj-settings-drawer-title"><span>{p.title}</span>{p.subtitle ? <span className="nj-settings-drawer-sub">{p.subtitle}</span> : null}{p.dirty ? <span className="nj-settings-drawer-dirty">· 有未保存修改</span> : null}</div>}
        footer={<div className="nj-settings-drawer-footer"><div className="nj-settings-drawer-footer-left">{p.footerLeft}</div><div className="nj-settings-drawer-footer-right"><UiButton onClick={p.onCancel} disabled={Boolean(p.okLoading)}>{p.cancelLabel ?? '取消'}</UiButton>{p.onOk ? <UiButton type="primary" status={p.okDanger ? 'danger' : 'default'} loading={Boolean(p.okLoading)} disabled={Boolean(p.okDisabled)} onClick={p.onOk}>{p.okLabel ?? '保存'}</UiButton> : null}</div></div>}>
        {p.loading ? <div className="nj-settings-skeleton-stack" aria-busy="true"><div className="nj-settings-field-help">{p.loadingLabel ?? '正在加载资料…'}</div><span className="nj-settings-skeleton-bar" style={{ width: '56%' }} /><span className="nj-settings-skeleton-bar" style={{ width: '80%' }} /><span className="nj-settings-skeleton-bar" style={{ width: '72%' }} /></div>
          : <div className="nj-settings-editor-split"><div className="nj-settings-editor-form-pane">{p.alerts}{p.formContent}</div><aside className="nj-settings-editor-aside" aria-label="关联信息与预览">{p.asideContent}</aside></div>}
      </UiDrawer>
      {p.discardPrompt ? <UiModal visible={p.discardPrompt.visible} title={p.discardPrompt.title ?? '要放弃修改吗？'} width={420} onCancel={p.discardPrompt.onKeepEditing} footer={<><UiButton onClick={p.discardPrompt.onKeepEditing}>继续编辑</UiButton><UiButton type="primary" status="danger" onClick={p.discardPrompt.onDiscard}>放弃修改</UiButton></>}><p style={{ margin: 0 }}>{p.discardPrompt.body ?? '刚才改的内容还没保存，直接关闭会丢失，要放弃修改吗？'}</p></UiModal> : null}
    </>
  );
}

export function SettingsDetailLoadingDrawer<TParam, TResult, TItem>(p: { readonly size: 'wide' | 'compact'; readonly title: string; readonly loadingLabel: string; readonly notFoundLabel: string; readonly detail: LatestQuery<TParam, TResult>; readonly extract: (d: TResult) => TItem | null | undefined; readonly onLoaded: (i: TItem) => void; readonly onClose: () => void }) {
  const state = useSyncExternalStore(p.detail.subscribe, p.detail.getSnapshot, p.detail.getSnapshot), delivered = useRef(false), item = state.phase === 'success' && state.success ? p.extract(state.success.data) : null;
  useEffect(() => { if (!delivered.current && item) { delivered.current = true; p.onLoaded(item); } }, [item, p.onLoaded]);
  return <SettingsEditorDrawer visible size={p.size} title={p.title} loading={state.phase === 'idle' || state.phase === 'loading' || Boolean(item)} loadingLabel={p.loadingLabel} formContent={state.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={state.request ? <UiButton type="text" onClick={() => void p.detail.run(state.request!.parameters)}>重试</UiButton> : undefined}>{readSettingsErrorMessage(state.error)}</UiAlertBar> : <UiAlertBar tone="warning" label="未找到">{p.notFoundLabel}</UiAlertBar>} asideContent={<div className="nj-settings-field-help">请返回列表刷新后再试。</div>} onCancel={p.onClose} />;
}

export function useUncertainAutoRecover(phase: string, requestKey: string | null | undefined, recover: () => void) {
  const last = useRef<string | null>(null);
  useEffect(() => { if (phase !== 'uncertain' || !requestKey) { if (phase === 'idle' || phase === 'committed') last.current = null; return; } if (last.current !== requestKey) { last.current = requestKey; recover(); } }, [phase, requestKey, recover]);
}

export function SettingsReferenceSelect(p: { readonly scope: ReadScope; readonly reader: SettingsDirectoryReader | undefined; readonly kind: SettingsDirectoryKind; readonly hallId?: string | null; readonly label: string; readonly placeholder?: string; readonly selected: SettingsReference | null; readonly includeAll?: boolean; readonly allLabel?: string; readonly required?: boolean; readonly disabled?: boolean; readonly variant?: 'form' | 'filter'; readonly className?: string; readonly onChange: (v: SettingsReference | null) => void }) {
  const { scope, reader, kind, hallId = null, disabled = false, includeAll = false, allLabel = '全部' } = p;
  const [open, setOpen] = useState(false), [search, setSearch] = useState(''), [items, setItems] = useState<readonly SettingsReference[]>([]), [page, setPage] = useState(1), [total, setTotal] = useState(0), [loading, setLoading] = useState(false), [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null), timerRef = useRef<ReturnType<typeof setTimeout> | null>(null), canRead = Boolean(reader) && !disabled && (kind !== 'warehouses' || Boolean(hallId));
  const fetchPage = useCallback(async (q: string, next: number, append: boolean) => {
    if (!reader || !scope.active) return;
    if (kind === 'warehouses' && !hallId) { setItems([]); setTotal(0); return; }
    abortRef.current?.abort(); const ac = new AbortController(); abortRef.current = ac; setLoading(true); setError(null);
    try { const r = await reader.read(kind, { search: q.trim(), page: next, pageSize: 50, hallId: kind === 'warehouses' ? hallId : null }, ac.signal); if (ac.signal.aborted || !scope.active) return; setPage(r.page); setTotal(r.total); setItems(prev => { if (!append) return r.items; const m = new Map<string, SettingsReference>(); for (const i of [...prev, ...r.items]) m.set(i.id, i); return [...m.values()]; }); }
    catch (e) { if (!ac.signal.aborted && scope.active) setError(readSettingsErrorMessage(e)); } finally { if (!ac.signal.aborted) setLoading(false); }
  }, [reader, scope, kind, hallId]);
  useEffect(() => { if (!open) { abortRef.current?.abort(); if (timerRef.current) clearTimeout(timerRef.current); return; } void fetchPage(search, 1, false); return () => { abortRef.current?.abort(); if (timerRef.current) clearTimeout(timerRef.current); }; }, [open, hallId, kind]);
  const ordered = useMemo(() => { const m = new Map<string, SettingsReference>(); if (p.selected && !search.trim()) m.set(p.selected.id, p.selected); for (const i of items) m.set(i.id, i); const list = [...m.values()]; return kind === 'halls' || kind === 'warehouses' ? sortByRegionOrder(list) : list; }, [items, p.selected, search, kind]);
  const text = p.selected ? (p.selected.name ?? '名称未提供') : includeAll ? allLabel : '', showClear = !disabled && !p.required && p.selected !== null;
  const popup = (
    <div className="nj-theme nj-settings-ref-popup" role="listbox" aria-label={p.label}>
      <div className="nj-settings-ref-search"><Input size="small" allowClear value={search} placeholder={`搜索${p.label}…`} aria-label={`搜索${p.label}`} onChange={v => { setSearch(v); if (timerRef.current) clearTimeout(timerRef.current); timerRef.current = setTimeout(() => void fetchPage(v, 1, false), 180); }} /></div>
      <div className="nj-settings-ref-list">
        {includeAll ? <button type="button" className={`nj-settings-ref-option${p.selected === null ? ' is-selected' : ''}`} onClick={() => { p.onChange(null); setOpen(false); }}><span>{allLabel}</span></button> : null}
        {ordered.map(it => { const city = kind === 'halls' || kind === 'warehouses' ? inferLocationRegion(it.name ?? '').city : ''; return <button key={it.id} type="button" className={`nj-settings-ref-option${p.selected?.id === it.id ? ' is-selected' : ''}`} onClick={() => { p.onChange(it); setOpen(false); }}><span>{it.name ?? '名称未提供'}</span>{city ? <span className="nj-settings-ref-option__meta">{city}</span> : null}</button>; })}
        {!loading && !error && ordered.length === 0 ? <div className="nj-settings-rail-note">暂无可选项</div> : null}{loading ? <div className="nj-settings-rail-note">正在读取…</div> : null}{error ? <div className="nj-settings-rail-note" role="alert">{error} <UiButton type="text" onClick={() => void fetchPage(search, 1, false)}>重试</UiButton></div> : null}
      </div>
      {items.length < total && !loading ? <div className="nj-settings-ref-foot"><span>已显示 {items.length} / {total}</span><UiButton type="text" onClick={() => void fetchPage(search, page + 1, true)}>加载更多</UiButton></div> : null}
    </div>
  );
  return (
    <Trigger trigger="click" position="bl" disabled={!canRead} popupVisible={open} duration={0} autoAlignPopupMinWidth onVisibleChange={n => { if (!canRead) return; setOpen(n); if (!n) setSearch(''); }} popup={() => popup}>
      <div style={{ position: 'relative' }} className={p.className}>
        <button type="button" disabled={!canRead} aria-label={p.label} aria-expanded={open} className={`nj-settings-ref-trigger${p.variant === 'filter' ? ' nj-settings-ref-trigger--filter' : ''}${open ? ' is-open' : ''}`}>
          <span className={`nj-settings-ref-trigger__text${!text ? ' nj-settings-ref-trigger__placeholder' : ''}`}>{text || p.placeholder || `请选择${p.label}`}</span>
          {!showClear ? <span className="nj-settings-ref-trigger__icon" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} /></svg></span> : null}
        </button>
        {showClear ? <button type="button" className="nj-settings-ref-clear" aria-label={`清空${p.label}`} onClick={e => { e.stopPropagation(); p.onChange(null); }}>×</button> : null}
      </div>
    </Trigger>
  );
}

const HIDDEN_AUDIT = new Set(['created_operation_id', 'auth_version', 'created_at', 'updated_at', 'accounts', 'payment_halls']);
const fmtVal = (f: string, v: SettingsAuditValue) => v.state === 'ABSENT' ? '—' : v.state === 'NULL' ? '空' : v.state === 'IDS' ? (v.value.join('、') || '空') : v.state === 'ROW_COUNT' ? `${v.value} 项` : typeof v.value === 'boolean' ? (f === 'enabled' ? (v.value ? '正常' : '已停用') : f === 'login_enabled' ? (v.value ? '已开通' : '已关闭') : (v.value ? '是' : '否')) : String(v.value);
const renderChanges = (row: SettingsAuditItem) => { const vis = row.changes.filter(c => !HIDDEN_AUDIT.has(c.field)); return !vis.length && !row.credentialActions.length ? <span className="nj-settings-muted">—</span> : <div className="nj-settings-audit-changes">{vis.map((c, i) => <div key={`${c.field}:${i}`}>{c.label}：{fmtVal(c.field, c.before)} → {fmtVal(c.field, c.after)}</div>)}{row.credentialActions.map((a, i) => <div key={`c:${i}`}>{a === 'CREATE' ? '设置登录密码' : '重置密码'}</div>)}</div>; };

export function SettingsAuditDrawerV2(p: { readonly visible: boolean; readonly scope: ReadScope; readonly capability: SettingsAuditCapability; readonly onAccessFailure: (k: 'unauthenticated' | 'forbidden') => void; readonly onClose: () => void }) {
  const accessRef = useRef(p.onAccessFailure); accessRef.current = p.onAccessFailure;
  const [binding, setBinding] = useState<{ scope: ReadScope; capability: SettingsAuditCapability; controller: SettingsAuditController } | null>(null);
  useEffect(() => { if (!p.visible || !p.scope.active) return; const controller = new SettingsAuditController({ scope: p.scope, reader: p.capability.reader, allowedModules: p.capability.allowedModules, onAccessFailure: k => accessRef.current(k), hasUnresolvedWrite: p.capability.hasUnresolvedWrite }); setBinding({ scope: p.scope, capability: p.capability, controller }); return () => controller.dispose(); }, [p.visible, p.scope, p.capability]);
  if (!p.visible) return null;
  if (!binding || binding.scope !== p.scope || binding.capability !== p.capability || !binding.controller.scope.active) return <UiDrawer visible width={1080} className="nj-settings-drawer--audit" title={<span className="nj-settings-drawer-title">基础设置操作记录</span>} maskClosable={false} onClose={p.onClose}><div className="nj-settings-skeleton-stack" aria-busy="true"><span className="nj-settings-skeleton-bar" style={{ width: '65%' }} /><span className="nj-settings-skeleton-bar" style={{ width: '100%', height: 220 }} /></div></UiDrawer>;
  return <AuditBody controller={binding.controller} onClose={p.onClose} />;
}

function AuditBody({ controller, onClose }: { readonly controller: SettingsAuditController; readonly onClose: () => void }) {
  const form = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot), state = useSyncExternalStore(controller.query.subscribe, controller.query.getSnapshot, controller.query.getSnapshot);
  useEffect(() => { controller.start(); }, [controller]);
  const modChoices = useMemo(() => [{ value: 'ALL', label: '全部模块' }, ...controller.allowedModules.map(v => ({ value: v, label: auditModuleLabels[v] }))], [controller.allowedModules]);
  const actChoices = useMemo(() => [{ value: 'ALL', label: '全部操作' }, ...Object.entries(auditActionLabels).map(([value, label]) => ({ value, label }))], []);
  const columns = useMemo<readonly UiDataColumn<SettingsAuditItem>[]>(() => [{ key: 'occurredAt', header: '时间', className: 'nj-tabular nj-muted-cell', render: r => formatAuditTimestamp(r.occurredAt) }, { key: 'actor', header: '操作人', render: r => r.actor.name ?? r.actor.loginName ?? '未知' }, { key: 'module', header: '模块', render: r => auditModuleLabels[r.module] }, { key: 'object', header: '对象', render: r => r.object.name ?? r.object.code ?? '名称未提供' }, { key: 'action', header: '操作', render: r => r.action ? auditActionLabels[r.action] : '未记录' }, { key: 'changes', header: '变化字段', className: 'nj-settings-wrap-cell', render: renderChanges }], []);
  if (form.disposed || !form.draft) return null;
  const d = form.draft, cur = state.success, loading = state.phase === 'loading', rows = form.readDenied ? [] : cur?.data.items ?? [], errs = Object.values(form.errors).filter(Boolean);
  return (
    <UiDrawer visible width={1080} className="nj-settings-drawer--audit" maskClosable={false} onClose={onClose} title={<span className="nj-settings-drawer-title">基础设置操作记录</span>}
      footer={<UiPagination total={form.readDenied ? 0 : cur?.data.total ?? 0} current={cur?.parameters.page ?? 1} pageSize={cur?.parameters.pageSize ?? 20} pageSizes={SETTINGS_PAGE_SIZES} unit="条" onPageChange={p => { if (!loading) controller.page(p); }} onPageSizeChange={s => { if (!loading) controller.pageSize(toSettingsPageSize(s)); }} />}>
      <div className="nj-settings-audit-body">
        <div className="nj-settings-audit-filters">
          <div style={{ width: 132 }}><UiSelect ariaLabel="模块筛选" value={d.module} choices={modChoices} showSearch={false} onChange={v => controller.update({ module: (v || 'ALL') as typeof d.module })} /></div>
          <div style={{ width: 164 }}><UiFilterInput aria-label="数据对象" placeholder="数据对象" value={d.objectSearch} onChange={objectSearch => controller.update({ objectSearch })} /></div>
          <div style={{ width: 140 }}><UiFilterInput aria-label="操作人" placeholder="操作人" value={d.actorSearch} onChange={actorSearch => controller.update({ actorSearch })} /></div>
          <div style={{ width: 124 }}><UiSelect ariaLabel="操作类型" value={d.action} choices={actChoices} showSearch={false} onChange={v => controller.update({ action: (v || 'ALL') as typeof d.action })} /></div>
          <div style={{ width: 140 }}><UiDatePicker ariaLabel="开始日期" placeholder="开始日期" allowClear value={d.dateFrom ?? ''} onChange={date => controller.update({ dateFrom: date || null })} /></div>
          <div style={{ width: 140 }}><UiDatePicker ariaLabel="结束日期" placeholder="结束日期" allowClear value={d.dateTo ?? ''} onChange={date => controller.update({ dateTo: date || null })} /></div>
          <div className="nj-settings-toolbar-actions"><UiButton type="primary" onClick={() => controller.apply()}>查询</UiButton><UiButton onClick={() => controller.reset()}>重置</UiButton></div>
        </div>
        {errs.length > 0 || state.phase === 'error' ? <div className="nj-settings-banners" style={{ paddingTop: 10 }}>{errs.map((m, i) => <UiAlertBar key={i} tone="danger" label="筛选有误">{m}</UiAlertBar>)}{state.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => controller.retry()}>重试</UiButton>}>{readSettingsErrorMessage(state.error)}{rows.length > 0 ? ' 当前仍显示上一次查询结果。' : ''}</UiAlertBar> : null}</div> : null}
        <UiDataTable<SettingsAuditItem> className="nj-settings-audit-table-wrap" ariaLabel="基础设置操作记录表" rows={rows} columns={columns} rowKey={r => r.id} loading={loading} empty={<UiEmpty message="暂无操作记录" />} />
      </div>
    </UiDrawer>
  );
}

export function SettingsObjectAuditCard(p: { readonly scope: ReadScope; readonly capability: SettingsAuditCapability | undefined; readonly module: SettingsAuditModule; readonly objectId: string | null | undefined; readonly onOpenAll?: () => void }) {
  const canRead = Boolean(p.capability && p.objectId && p.capability.allowedModules.includes(p.module)), [items, setItems] = useState<readonly SettingsAuditItem[]>([]), [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  useEffect(() => {
    if (!canRead || !p.capability || !p.objectId || !p.scope.active) { setItems([]); setStatus('idle'); return; }
    const q = new LatestQuery<SettingsAuditQuery, SettingsAuditPage>({ scope: p.scope, execute: r => p.capability!.reader.readQuery(r) });
    const unsub = q.subscribe(() => { const s = q.getSnapshot(); if (s.phase === 'loading') setStatus('loading'); else if (s.phase === 'success' && s.success) { setItems(s.success.data.items.slice(0, 5)); setStatus('ready'); } else if (s.phase === 'error') setStatus('error'); });
    void q.run({ ...blankAuditDraft, module: p.module, objectId: p.objectId, page: 1, pageSize: 20 });
    return () => { unsub(); q.dispose(); };
  }, [canRead, p.capability, p.module, p.objectId, p.scope]);
  if (!p.objectId) return <div className="nj-settings-aside-card"><h3 className="nj-settings-aside-title">变更记录</h3><div className="nj-settings-field-help">保存新建后，系统会自动记录每一次新增、修改与启停操作。</div></div>;
  if (!canRead) return null;
  return (
    <div className="nj-settings-aside-card">
      <h3 className="nj-settings-aside-title"><span>最近变更记录</span>{p.onOpenAll ? <UiButton type="text" style={{ height: 20, padding: 0, fontSize: 12 }} onClick={p.onOpenAll}>查看全部</UiButton> : null}</h3>
      {status === 'loading' ? <div className="nj-settings-field-help">正在读取最近变更…</div> : status === 'error' ? <div className="nj-settings-field-help">变更记录暂未加载，可在顶部「操作记录」中查看。</div> : items.length === 0 ? <div className="nj-settings-field-help">暂无变更记录。</div>
        : <div className="nj-settings-mini-audit">{items.map(it => <div key={it.id} className="nj-settings-mini-audit-item"><div className="nj-settings-mini-audit-head"><strong>{it.action ? auditActionLabels[it.action] : '更新'} · {it.actor.name ?? it.actor.loginName ?? '系统'}</strong><span>{formatAuditTimestamp(it.occurredAt)}</span></div><div className="nj-settings-mini-audit-changes">{renderChanges(it)}</div></div>)}</div>}
    </div>
  );
}
