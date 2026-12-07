import { Modal, Button, Select, DatePicker, Drawer, Empty, Input, Table } from '@arco-design/web-react';
import { useEffect, useReducer, useRef, useState, useSyncExternalStore, type ComponentProps, type ComponentType, type ReactNode } from 'react';
import { candidateQuery, useCandidateScroll, scrollCandidateEnd, CandidateScrollStatus, Pagination, SourceControl, singleCss, type CandidateScrollParameters } from '../common/ui.tsx';
import { LatestQuery, type QuerySnapshot, type ReadScope } from '../../../loading/index.ts';
import { HttpQueryError } from '../../../transport/index.ts';
import type { SettingsDirectoryKind, SettingsDirectoryPage, SettingsDirectoryReader, SettingsReference } from '../../../settings/stores/index.ts';
import { SettingsAuditController, auditActionLabels, auditModuleLabels, type SettingsAuditCapability, type SettingsAuditItem, type SettingsAuditValue } from '../../../settings/audit/index.ts';
import { ALL_FILTER_VALUE } from '../inventory/views.tsx';

export const SettingsDialog = (props: Omit<ComponentProps<typeof Modal>, 'maskClosable' | 'cancelText'>) => <Modal {...props} maskClosable={false} cancelText="取消" />;
export const settingsSingleCss = singleCss + '\n.runtime-settings-directory{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 4px;font-size:12px}';
export const idleQuery = Object.freeze({ phase: 'idle' as const, request: null, success: null, error: null });
export const noSubscribe = () => () => {};
export const scopeKey = (s: ReadScope) => `${s.routeInstanceId}:${s.identity.accountId}:${s.identity.sessionRevision}:${s.identity.permissionRevision}`;
export function useFocusReturn() { const trigger = useRef<HTMLElement | null>(null); return { capture: () => { trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }, restore: () => queueMicrotask(() => { if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true }); }) }; }
export function useRedacted(denied: boolean, phase: string) { const [redacted, setRedacted] = useState(false); useEffect(() => { if (denied) setRedacted(true); else if (phase === 'success') setRedacted(false); }, [denied, phase]); return redacted || denied; }
export function useAccessFailureGuard(errors: readonly unknown[], workspace: { hasUnresolvedWrite(): boolean; dispose(): void } | undefined, scope: ReadScope, onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void) {
  useEffect(() => { const error = errors.find(Boolean); if (error instanceof HttpQueryError && (error.kind === 'unauthenticated' || error.kind === 'forbidden')) { if (error.kind === 'forbidden' && workspace?.hasUnresolvedWrite()) return; if (error.kind === 'unauthenticated') workspace?.dispose(); scope.dispose(); onAccessFailure(error.kind); } }, [...errors, workspace, scope, onAccessFailure]);
}
export function usePageClamp<P extends { page: number; pageSize: number }, D extends { total: number }>(list: QuerySnapshot<P, D>, run: (p: P) => void, deps: readonly unknown[]) {
  useEffect(() => { const cur = list.phase === 'success' ? list.success : null; if (cur) { const max = Math.max(1, Math.ceil(cur.data.total / cur.parameters.pageSize)); if (cur.parameters.page > max) run({ ...cur.parameters, page: max }); } }, [list.phase, list.success, ...deps]);
}
export const AuditDrawerHost = (props: { open: boolean; scope: ReadScope; capability?: SettingsAuditCapability | undefined; onAccessFailure: (k: 'unauthenticated' | 'forbidden') => void; close: () => void }) => props.open && props.capability ? <AuditDrawer scope={props.scope} capability={props.capability} onAccessFailure={props.onAccessFailure} close={props.close}/> : null;
const ControlledSelect = Select as ComponentType<Omit<ComponentProps<typeof Select>, 'value'> & { value: string | undefined }>;
type SmallSelectProps = { selectedLabel?: string; value: string; items: readonly { value: string; label: string; disabled?: boolean }[]; label: string; placeholder?: string; search?: boolean; clear?: boolean; disabled?: boolean; loading?: boolean; remote?: boolean; onChange: (value: string) => void; onOpen?: () => void; onClose?: () => void; onSearch?: (value: string) => void; footer?: ReactNode; next?: () => void };
export const SmallSelect = (props: SmallSelectProps) => <SourceControl css={settingsSingleCss} attributes={{ className: 'ui-single-host bs-single runtime-settings-select' }}>{(portal, host) => <SmallSelectContent {...props} portal={portal} host={host}/>}</SourceControl>;
function SmallSelectContent(props: SmallSelectProps & { portal: HTMLElement; host: HTMLElement }) {
  const [open, setOpen] = useState(false), [mounted, setMounted] = useState(false), [, refreshPortal] = useReducer(v => v + 1, 0);
  useEffect(() => { setMounted(true); }, []); useEffect(() => { if (props.disabled) setOpen(false); }, [props.disabled]);
  useEffect(() => { if (!mounted || !open || props.disabled) return; let active = true; queueMicrotask(() => { if (active) refreshPortal(); }); return () => { active = false; }; }, [mounted, open, props.disabled]);
  return <ControlledSelect className="ui-flat-select" value={props.value || undefined} options={[...props.items]} aria-label={props.label} placeholder={props.placeholder ?? props.label} showSearch={props.search ?? false} filterOption={!props.remote} allowClear={props.clear ?? false} disabled={props.disabled ?? false} loading={props.loading ?? false} unmountOnExit onFocus={e => { if (props.search && e.target instanceof HTMLInputElement) { const view = e.target.closest('[role="combobox"]'); if (view instanceof HTMLElement) view.tabIndex = -1; } }} getPopupContainer={() => props.portal} triggerProps={{ position: 'bl', autoAlignPopupWidth: false, popupStyle: { width: Math.min(Math.max(props.host.getBoundingClientRect().width ?? 180, 300), Math.max(180, window.innerWidth - (props.host.getBoundingClientRect().left ?? 0) - 12)) } }} renderFormat={() => <span className="ui-single-tag">{props.selectedLabel ?? props.items.find(i => i.value === props.value)?.label ?? ''}</span>} popupVisible={mounted && open && !props.disabled} onPopupScroll={t => { if (props.next) scrollCandidateEnd(t, props.next); }} dropdownRender={menu => <>{menu}{props.footer}</>} onVisibleChange={v => { setOpen(v); if (v) props.onOpen?.(); else props.onClose?.(); }} onSearch={v => props.onSearch?.(v)} onChange={(v: unknown) => { props.onChange(typeof v === 'string' ? v : (props.items.find(i => i.value === '' || i.value === 'all' || i.value === 'ALL')?.value ?? '')); setOpen(false); props.onClose?.(); }}/>;
}
export const readMessage = (e: unknown): string => e instanceof HttpQueryError ? ({ forbidden: '无权读取此资料。', unauthenticated: '登录已失效，请重新登录。', unavailable: '资料尚未准备好，请稍后重试。', 'not-implemented': '此项资料读取尚未接入。' } as Record<string, string>)[e.kind] ?? '资料读取失败，请重试。' : '资料读取失败，请重试。';
export function ReferenceSelect(props: { scope: ReadScope; reader?: SettingsDirectoryReader | undefined; kind: SettingsDirectoryKind; label: string; selected: SettingsReference | null; hallId?: string | null; required?: boolean; includeAll?: boolean; allLabel?: string; disabled?: boolean; placeholder?: string; onChange: (value: SettingsReference | null) => void }) {
  const [binding, setBinding] = useState<{ scope: ReadScope; reader: SettingsDirectoryReader; kind: SettingsDirectoryKind; hallId: string | null; query: LatestQuery<CandidateScrollParameters, SettingsDirectoryPage> } | null>(null);
  useEffect(() => {
    if (!props.reader) { setBinding(null); return; }
    const reader = props.reader, query = candidateQuery(props.scope, read => reader.read(props.kind, { ...read.parameters, pageSize: 20, hallId: props.hallId ?? null }, read.signal));
    setBinding({ scope: props.scope, reader, kind: props.kind, hallId: props.hallId ?? null, query });
    return () => query.dispose();
  }, [props.scope, props.reader, props.kind, props.hallId]);
  const query = binding?.scope === props.scope && binding.reader === props.reader && binding.kind === props.kind && binding.hallId === (props.hallId ?? null) ? binding.query : null;
  const { state, data, run, next, retry } = useCandidateScroll(query), [opened, setOpened] = useState(false);
  const options = new Map<string, SettingsReference>((data?.items ?? []).map(i => [i.id, i]));
  const unavailable = !query || (props.kind === 'warehouses' && !props.hallId), items = [...options.values()].map(i => ({ value: i.id, label: i.name ?? '名称未提供' }));
  if (props.includeAll && !props.required && !(state.request?.parameters.search ?? '').trim()) items.unshift({ value: ALL_FILTER_VALUE, label: props.allLabel ?? props.placeholder ?? props.label });
  return <SmallSelect selectedLabel={props.selected?.name ?? (props.includeAll && !props.required ? props.allLabel ?? props.placeholder ?? props.label : '')} value={props.selected?.id ?? (props.includeAll && !props.required ? ALL_FILTER_VALUE : '')} items={items} label={props.label} placeholder={props.placeholder ?? '请选择'} search clear={!props.required} remote disabled={props.disabled || unavailable} loading={state.phase === 'loading'}
    onOpen={() => { setOpened(true); if (!props.disabled) run(); }} onClose={() => { setOpened(false); query?.cancel(); }} onSearch={s => { if (opened && !props.disabled) run(s); }}
    onChange={id => { if (!id || (id === ALL_FILTER_VALUE && props.includeAll && !props.required)) props.onChange(null); else if (data?.items.some(i => i.id === id)) props.onChange(options.get(id) ?? null); }}
    next={next} footer={<CandidateScrollStatus phase={state.phase} hasRows={!!data?.items.length} message={readMessage(state.error)} retry={retry}/>}/>;
}
export function Pager(props: { total: number; page: number; size: 20 | 50 | 100; disabled?: boolean; onPage: (page: number) => void; onSize: (size: 20 | 50 | 100) => void }) {
  return <div className="bs-pager"><Pagination total={props.total} page={props.page} size={props.size} busy={props.disabled ?? false} unit="条" pageSizes={[20, 50, 100]} selectLabel="每页数量" change={props.onPage} sizeChange={s => { if (s === 20 || s === 50 || s === 100) props.onSize(s); }}/></div>;
}
const hiddenAuditFields = new Set(['created_operation_id', 'auth_version', 'created_at', 'updated_at', 'accounts', 'payment_halls']);
function valueText(field: string, value: SettingsAuditValue): string {
  if (value.state === 'ABSENT') return '—';
  if (value.state === 'NULL') return '空';
  if (value.state === 'IDS') return value.value.join('、') || '空';
  if (value.state === 'ROW_COUNT') return `${value.value} 项`;
  if (typeof value.value === 'boolean') {
    if (field === 'enabled') return value.value ? '正常' : '已停用';
    if (field === 'login_enabled') return value.value ? '已开通' : '已关闭';
    return value.value ? '是' : '否';
  }
  return String(value.value);
}
export default function AuditDrawer(props: { scope: ReadScope; capability: SettingsAuditCapability; onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void; close: () => void }) {
  const [binding, setBinding] = useState<{ scope: ReadScope; capability: SettingsAuditCapability; controller: SettingsAuditController } | null>(null);
  useEffect(() => {
    const controller = new SettingsAuditController({ scope: props.scope, reader: props.capability.reader, allowedModules: props.capability.allowedModules, onAccessFailure: props.onAccessFailure, hasUnresolvedWrite: props.capability.hasUnresolvedWrite });
    setBinding({ scope: props.scope, capability: props.capability, controller });
    return controller.dispose;
  }, [props.scope, props.capability]);
  return binding?.scope === props.scope && binding.capability === props.capability && binding.controller.scope.active ? <AuditBody {...props} controller={binding.controller}/> : <p role="status">正在读取操作记录…</p>;
}
function AuditBody(props: Parameters<typeof AuditDrawer>[0] & { controller: SettingsAuditController }) {
  const { controller } = props;
  const form = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const state = useSyncExternalStore(controller.query.subscribe, controller.query.getSnapshot, controller.query.getSnapshot);
  useEffect(() => { controller.start(); }, [controller]);
  if (form.disposed || !form.draft) return null;
  const draft = form.draft, current = state.success;
  const records = form.readDenied ? [] : current?.data.items ?? [];
  return <Drawer visible width={1040} title="基础设置操作记录" onCancel={props.close} maskClosable={false} className="bs-audit-drawer iw-arco-controls runtime-settings"
    footer={<Pager total={form.readDenied ? 0 : current?.data.total ?? 0} page={current?.parameters.page ?? 1} size={current?.parameters.pageSize ?? 20} disabled={state.phase === 'loading'} onPage={page => controller.page(page)} onSize={size => controller.pageSize(size)}/>}>
    <div className="bs-log-filters"><SmallSelect value={draft.module} label="全部模块" clear items={[{ value: 'ALL', label: '全部模块' }, ...controller.allowedModules.map(value => ({ value, label: auditModuleLabels[value] }))]} onChange={value => controller.update({ module: value && value !== 'ALL' ? value as typeof draft.module : 'ALL' })}/>
      <Input className="iw-arco-input" aria-label="数据对象" placeholder="数据对象" value={draft.objectSearch} allowClear onChange={objectSearch => controller.update({ objectSearch })}/><Input className="iw-arco-input" aria-label="操作人" placeholder="操作人" value={draft.actorSearch} allowClear onChange={actorSearch => controller.update({ actorSearch })}/>
      <SmallSelect value={draft.action} label="全部操作" clear items={[{ value: 'ALL', label: '全部操作' }, ...Object.entries(auditActionLabels).map(([value,label]) => ({ value,label }))]} onChange={value => controller.update({ action: value && value !== 'ALL' ? value as typeof draft.action : 'ALL' })}/>
      <DatePicker aria-label="开始日期" value={draft.dateFrom ?? ''} placeholder="开始日期" onChange={date => controller.update({ dateFrom: date || null })}/><DatePicker aria-label="结束日期" value={draft.dateTo ?? ''} placeholder="结束日期" onChange={date => controller.update({ dateTo: date || null })}/>
      <div className="bs-toolbar-actions bs-log-actions"><Button type="primary" onClick={() => controller.apply()}>查询</Button><Button onClick={() => controller.reset()}>重置</Button></div></div>
    {Object.values(form.errors).map((error,index) => <p className="bs-error" role="alert" key={index}>{error}</p>)}
    {state.phase === 'error' && <div className="bs-error" role="alert">{readMessage(state.error)}{records.length>0&&'下面是上次查询的结果。'}<Button type="text" onClick={() => controller.retry()}>重试</Button></div>}
    <div className="bs-log-results iw-arco-table"><Table<SettingsAuditItem> size="small" rowKey="id" pagination={false} loading={state.phase === 'loading'} data={[...records]} noDataElement={<Empty description="暂无操作记录"/>} columns={[
      { title: '时间', width: 158, render: (_,row) => row.occurredAt ? new Date(row.occurredAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '未知' },
      { title: '操作人', width: 90, render: (_,row) => row.actor.name ?? row.actor.loginName ?? '未知' },
      { title: '模块', width: 92, render: (_,row) => auditModuleLabels[row.module] },
      { title: '对象', width: 145, render: (_,row) => row.object.name ?? row.object.code ?? '名称未提供' },
      { title: '操作', width: 98, render: (_,row) => row.action ? auditActionLabels[row.action] : '未记录' },
      { title: '变化字段', render: (_,row) => <>{row.changes.filter(change => !hiddenAuditFields.has(change.field)).map((change,index) => <div key={index}>{change.label}：{valueText(change.field, change.before)} → {valueText(change.field, change.after)}</div>)}{row.credentialActions.map((action,index) => <div key={`credential:${index}`}>{action === 'CREATE' ? '设置登录密码' : '重置密码'}</div>)}</> },
    ]}/></div>
  </Drawer>;
}
