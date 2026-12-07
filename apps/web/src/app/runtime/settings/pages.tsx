import { Button, Empty, Input, Table, Tag } from '@arco-design/web-react';
import { IconSearch } from '@arco-design/web-react/icon';
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { LatestQuery, type QuerySnapshot } from '../../../loading/index.ts';
import { createPartyHttpClient, createPartyWorkspace, PartyClientError, partyLabels, type PartyKind, type PartyMaintenanceController, type PartyRecord, type PartyWorkspace } from '../../../parties/index.ts';
import { createPaymentSettingsCommandClient, createPaymentSettingsHttpReader, createPaymentSettingsViewState, createPaymentSettingsWorkspace, initialPaymentSettingsQuery, PaymentSettingsController, type PaymentSettingsKind, type PaymentSettingsPage, type PaymentSettingsProps, type PaymentSettingsQuery, type PaymentSettingsRecord } from '../../../payment-settings/index.ts';
import type { SettingsAuditCapability } from '../../../settings/audit/index.ts';
import { createOrganizationSettingsDirectory, createOrganizationStoreSettingsReader, createStoreMaintenanceWorkspace, createStoreSettingsCommandClient, createStoreSettingsViewState, StoreMaintenanceController, StoreSettingsReadController, type StoreMaintenanceWorkspace, type StoreSettingsEntry, type StoreSettingsKind, type StoreSettingsPageProps } from '../../../settings/stores/index.ts';
import { createStaffSettingsCommandClient, createStaffSettingsHttpReader, createStaffSettingsViewState, createStaffSettingsWorkspace, initialStaffSettingsQuery, StaffSettingsController, type StaffEditorIntent, type StaffSettingsPage, type StaffSettingsProps, type StaffSettingsQuery, type StaffSettingsRecord } from '../../../staff-settings/index.ts';
import { HttpQueryError } from '../../../transport/index.ts';
import { SettingsTabPanel, useRuntimeTabs, type RuntimeTabs } from '../common/ui.tsx';
import { AuditDrawerHost, idleQuery, noSubscribe, Pager, readMessage, ReferenceSelect, scopeKey, SettingsDialog, SmallSelect, useAccessFailureGuard, useFocusReturn, usePageClamp, useRedacted } from './shared.tsx';
import { PartyForm, PaymentForm, StaffForm, StoreFormDialog } from './forms.tsx';
import '../../basic-settings-v2.css';
import './settings-runtime.css';

export { createOrganizationSettingsDirectory, createOrganizationStoreSettingsReader, createPartyHttpClient, createPartyWorkspace, createPaymentSettingsCommandClient, createPaymentSettingsHttpReader, createPaymentSettingsWorkspace, createStaffSettingsCommandClient, createStaffSettingsHttpReader, createStaffSettingsWorkspace, createStoreMaintenanceWorkspace, createStoreSettingsCommandClient };
const storeNames = { stores: '营业厅', warehouses: '仓库' } as const, paymentNames = { methods: '收款方式', accounts: '资金账户' } as const;
const emptyStores = Object.freeze({ stores: null, warehouses: null }), emptyPayments = Object.freeze({ methods: null, accounts: null });
const statusTag = (on: boolean, yes = '正常', no = '已停用') => <Tag className={`iw-status ${on ? 'normal' : 'off'}`}>{on ? yes : no}</Tag>;

export function StoreSettingsRuntime(props: StoreSettingsPageProps) { return <StoresPage key={scopeKey(props.scope)} {...props}/>; }
function StoresPage(props: StoreSettingsPageProps) {
  const workspace = props.maintenance?.workspace?.matches(props.scope) ? props.maintenance.workspace : undefined;
  const [view] = useState(() => workspace?.getViewState() ?? createStoreSettingsViewState());
  const [tab, setTab] = useState<StoreSettingsKind>(() => view && (!props.allowedTabs || props.allowedTabs.includes(view.tab)) ? view.tab : props.allowedTabs?.[0] ?? 'stores');
  const activeTab = props.allowedTabs && !props.allowedTabs.includes(tab) ? props.allowedTabs[0] ?? tab : tab;
  const tabs = useRuntimeTabs({ label: '营业厅与仓库', items: (['stores', 'warehouses'] as const).filter(k => !props.allowedTabs || props.allowedTabs.includes(k)).map(k => [k, storeNames[k]] as const), selected: activeTab, onSelect: k => { if (!view) return; view.tab = k; setTab(k); props.onTab?.(k); }, className: 'bs-tabs' });
  if (!view || props.allowedTabs?.length === 0) return null;
  return <div id="basic-settings-v2"><StoreTab key={activeTab} {...props} workspace={workspace} view={view} kind={activeTab} tabs={tabs}/></div>;
}
function StoreTab(props: StoreSettingsPageProps & { workspace: StoreMaintenanceWorkspace | undefined; view: ReturnType<typeof createStoreSettingsViewState>; kind: StoreSettingsKind; tabs: RuntimeTabs }) {
  const [binding, setBinding] = useState<{ scope: StoreSettingsPageProps['scope']; reader: StoreSettingsPageProps['reader']; controller: StoreSettingsReadController } | null>(null);
  useEffect(() => { const controller = new StoreSettingsReadController(props, props.kind); setBinding({ scope: props.scope, reader: props.reader, controller }); return () => controller.dispose(); }, [props.scope, props.reader, props.kind, props.workspace, props.allowHallDirectoryRead]);
  return binding?.scope === props.scope && binding.reader === props.reader && binding.controller.scope.active ? <StoreTabBody {...props} controller={binding.controller}/> : <p className="iw-loading" role="status">正在读取基础资料…</p>;
}
function StoreTabBody(props: Parameters<typeof StoreTab>[0] & { controller: StoreSettingsReadController }) {
  const { kind, workspace, controller } = props, ui = props.view.tabs[kind];
  const state = useSyncExternalStore(controller.list.subscribe, controller.list.getSnapshot, controller.list.getSnapshot);
  const editors = useSyncExternalStore(workspace?.subscribe ?? noSubscribe, workspace?.getSnapshot ?? (() => emptyStores), workspace?.getSnapshot ?? (() => emptyStores));
  const [localEditor, setLocalEditor] = useState<StoreMaintenanceController | null>(null), [detail, setDetail] = useState<ReturnType<StoreSettingsReadController['openDetail']> | null>(null), [auditOpen, setAuditOpen] = useState(false), [, refresh] = useReducer(v => v + 1, 0);
  const table = useRef<HTMLDivElement>(null), focus = useFocusReturn(), editor = workspace ? editors[kind] : localEditor;
  useEffect(() => { void controller.queryList(ui.applied); }, [controller]);
  useEffect(() => () => localEditor?.dispose(), [localEditor]);
  useLayoutEffect(() => { if (table.current && state.phase === 'success') { table.current.scrollTop = ui.tableScroll.top; table.current.scrollLeft = ui.tableScroll.left; } }, [state.phase, state.success]);
  const run = (parameters = ui.applied) => { ui.applied = { ...parameters, search: parameters.search.trim() }; void controller.queryList(ui.applied); refresh(); };
  const openEditor = (record: StoreSettingsEntry | null) => { controller.closeDetail(); setDetail(null); if (workspace) workspace.open(kind, record); else setLocalEditor(new StoreMaintenanceController(props.scope, kind, record)); };
  const close = () => { if (editor && !editor.getSnapshot().disposed && !editor.canLeave()) return; if (workspace) workspace.close(kind); else { localEditor?.dispose(); setLocalEditor(null); } controller.closeDetail(); setDetail(null); focus.restore(); };
  const hidden = useRedacted(state.phase === 'error' && state.error instanceof HttpQueryError && (state.error.kind === 'forbidden' || state.error.kind === 'unauthenticated'), state.phase);
  const current = hidden ? null : state.success, data = current?.data, applied = state.request?.parameters ?? ui.applied, busy = state.phase === 'loading';
  usePageClamp(state, run, []);
  const options = useMemo(() => [{ label: '正常', value: 'normal' }, { label: '已停用', value: 'disabled' }, { label: '全部', value: 'all' }], []);
  if (!props.scope.active || state.phase === 'disposed') return null;
  const cols = kind === 'stores'
    ? [{ title: '名称', dataIndex: 'name' }, { title: '默认零售客户', render: (_: unknown, r: StoreSettingsEntry) => r.kind === 'stores' ? r.defaultCustomer?.name ?? (r.defaultCustomer ? '名称未提供' : '') : '' }, { title: '默认出库仓', render: (_: unknown, r: StoreSettingsEntry) => r.kind === 'stores' ? r.defaultWarehouse?.name ?? (r.defaultWarehouse ? '名称未提供' : '') : '' }]
    : [{ title: '仓库名称', dataIndex: 'name' }, { title: '所属营业厅', render: (_: unknown, r: StoreSettingsEntry) => r.kind === 'warehouses' ? r.hall.name ?? '名称未提供' : '' }];
  return <section className="bs-page iw-workbench iw-arco-controls runtime-settings"><header className="bs-head iw-head"><h1>营业厅与仓库</h1><div className="bs-head-actions"><Button type="text" disabled={!props.audit} onClick={() => { focus.capture(); setAuditOpen(true); }}>操作记录</Button><Button type="primary" onClick={() => { focus.capture(); openEditor(null); }}>新增{storeNames[kind]}</Button></div></header>
    {props.tabs.header}<SettingsTabPanel tabs={props.tabs}><div className="bs-toolbar"><div className="bs-filter-fields"><div className="bs-filter search"><Input className="iw-arco-input iw-search-input" size="default" aria-label={`搜索${storeNames[kind]}名称`} placeholder={`搜索${storeNames[kind]}名称`} value={ui.draft.search} onChange={search => { ui.draft = { ...ui.draft, search }; refresh(); }} suffix={<IconSearch/>} allowClear/></div>
      {kind === 'warehouses' && <div className="bs-filter"><ReferenceSelect scope={controller.scope} reader={props.allowHallDirectoryRead ? props.maintenance?.directory : undefined} kind="halls" label="全部营业厅" placeholder="全部营业厅" includeAll allLabel="全部营业厅" selected={ui.hallSelection} onChange={hall => { ui.hallSelection = hall ? { id: hall.id, name: hall.name ?? '名称未提供' } : null; ui.draft = { ...ui.draft, hallId: hall?.id ?? null }; refresh(); }}/></div>}
      <div className="bs-filter"><SmallSelect label="状态" value={ui.draft.status} items={options} onChange={status => { if (status === 'normal' || status === 'disabled' || status === 'all') { ui.draft = { ...ui.draft, status }; refresh(); } }}/></div></div>
      <div className="bs-toolbar-actions iw-query-actions"><Button className="btn primary" type="primary" onClick={() => { ui.tableScroll.top = 0; run({ ...ui.draft, page: 1, pageSize: ui.applied.pageSize }); }}>查询</Button><Button className="btn iw-reset" onClick={() => { ui.draft = { search: '', status: 'normal', hallId: null, page: 1, pageSize: ui.applied.pageSize }; ui.hallSelection = null; ui.tableScroll.top = 0; run(ui.draft); }}>重置</Button></div></div>
    {!workspace && <p className="runtime-settings-note" role="status">维护保存尚未接入，当前可查看和准备资料。</p>}
    {state.phase === 'error' && <div className="runtime-settings-note" role="alert">{readMessage(state.error)}{current && ' 仍显示上一次查询结果。'}<Button type="text" onClick={() => run(applied)}>重试</Button></div>}
    <div ref={table} className="bs-table-wrap iw-arco-table" onScroll={e => { ui.tableScroll.top = e.currentTarget.scrollTop; ui.tableScroll.left = e.currentTarget.scrollLeft; }}><Table<StoreSettingsEntry> size="small" rowKey="id" loading={busy} columns={[...cols, { title: '状态', width: 100, render: (_, r) => statusTag(r.enabled) }, { title: '操作', width: 76, render: (_, r) => <div className="bs-row-actions"><Button type="text" size="small" disabled={busy} onClick={() => { focus.capture(); setDetail(controller.openDetail(r.id)); }}>编辑</Button></div> }]} data={[...(data?.items ?? [])]} pagination={false} noDataElement={<Empty description={state.phase === 'idle' ? '正在准备资料…' : state.phase === 'error' ? '资料尚未读取' : '暂无符合条件的数据'}/>}/></div>
    <Pager total={data?.total ?? 0} page={current?.parameters.page ?? applied.page} size={current?.parameters.pageSize ?? applied.pageSize} disabled={busy} onPage={page => run({ ...(current?.parameters ?? ui.applied), page })} onSize={pageSize => run({ ...(current?.parameters ?? ui.applied), page: 1, pageSize })}/>
    {(editor || detail) && <StoreFormDialog scope={props.scope} kind={kind} editor={editor ?? null} detail={detail} directory={props.maintenance?.directory} onRecord={openEditor} onSaved={() => run()} close={close}/>}
    <AuditDrawerHost open={auditOpen} scope={props.scope} capability={props.audit} onAccessFailure={props.onAccessFailure} close={() => { setAuditOpen(false); focus.restore(); }}/>
  </SettingsTabPanel></section>;
}

export interface PartyRuntimeProps { workspace: PartyWorkspace; readOnly?: true; audit?: SettingsAuditCapability & { onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void } }
const hasPendingPartyEditorReadback = (c: PartyMaintenanceController) => { const s = c.getSnapshot(); return !!s.editor && s.write.phase === 'committed'; };
export const hasPendingPartyReadback = (w: PartyWorkspace) => (['CUSTOMER', 'SUPPLIER'] as const).some(k => hasPendingPartyEditorReadback(w.get(k)));
export function PartiesRuntime(props: PartyRuntimeProps & { initialTab?: PartyKind }) {
  const [kind, setKind] = useState<PartyKind>(props.initialTab ?? 'CUSTOMER');
  const tabs = useRuntimeTabs({ label: '往来单位', items: (['CUSTOMER', 'SUPPLIER'] as const).map(k => [k, partyLabels[k]] as const), selected: kind, onSelect: tab => { if (tab === kind || hasPendingPartyReadback(props.workspace)) return; const active = props.workspace.get(kind); if (!active.canLeave()) { active.requestClose(); return; } setKind(tab); }, className: 'bs-tabs' });
  if (!props.workspace.scope.active) return null;
  const controller = props.workspace.get(kind);
  return <PartyPage key={controller.instanceId} {...props} controller={controller} tabs={tabs}/>;
}
function PartyPage(props: PartyRuntimeProps & { controller: PartyMaintenanceController; tabs?: RuntimeTabs }) {
  const { controller } = props, label = partyLabels[controller.kind];
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const query = useSyncExternalStore(controller.list.subscribe, controller.list.getSnapshot, controller.list.getSnapshot);
  const table = useRef<HTMLDivElement>(null), attached = useRef(false), lastCommit = useRef<string | null>(null), wasEditor = useRef(false), focus = useFocusReturn(), [auditOpen, setAuditOpen] = useState(false);
  const committed = state.write.phase === 'committed' ? state.write.result : null;
  const hidden = useRedacted(query.phase === 'error' && query.error instanceof PartyClientError && ['forbidden', 'unauthenticated'].includes(query.error.kind), query.phase);
  useEffect(() => { attached.current = true; let current = true; const cm = controller.getSnapshot().write.phase === 'committed'; queueMicrotask(() => { if (current && !cm && controller.scope.active) void controller.queryList(controller.executedQuery); }); return () => { current = false; attached.current = false; controller.suspend(); queueMicrotask(() => { if (!attached.current && !hasPendingPartyEditorReadback(controller)) controller.leaveRoute(); }); }; }, [controller]);
  useEffect(() => { if (wasEditor.current && !state.editor) focus.restore(); wasEditor.current = !!state.editor; }, [state.editor]);
  useEffect(() => { if (committed && lastCommit.current !== committed.operationId) { lastCommit.current = committed.operationId; void controller.queryList(controller.executedQuery); } }, [committed, controller]);
  useEffect(() => { if (committed && state.editor) controller.discardEditor(); }, [committed, state.editor, controller]);
  useLayoutEffect(() => { if (table.current && query.phase === 'success') { table.current.scrollTop = controller.tableScroll.top; table.current.scrollLeft = controller.tableScroll.left; } }, [query.phase, query.success, controller]);
  if (state.disposed || !controller.scope.active) return null;
  const current = hidden ? null : query.success, data = current?.data, applied = current?.parameters ?? query.request?.parameters ?? controller.executedQuery;
  const busy = query.phase === 'loading', blocked = props.readOnly === true || controller.hasUnresolvedWrite || (!!committed && !!state.editor);
  const activate = (work: () => void) => { if (!blocked) { focus.capture(); work(); } };
  const readError = query.error instanceof PartyClientError ? query.error.kind === 'forbidden' ? '无权读取此资料。' : query.error.kind === 'unauthenticated' ? '登录已失效。' : '资料读取失败，请重试。' : '资料读取失败，请重试。';
  return <div id="basic-settings-v2"><section className="bs-page iw-workbench iw-arco-controls runtime-settings" data-settings-area="parties"><header className="bs-head iw-head"><h1>{props.tabs ? '往来单位' : label}</h1><div className="bs-head-actions"><Button type="text" disabled={!props.audit} onClick={() => { focus.capture(); setAuditOpen(true); }}>操作记录</Button><Button type="primary" disabled={blocked} onClick={() => activate(() => controller.openCreate())}>新增{label}</Button></div></header>
    {props.tabs?.header}<SettingsTabPanel tabs={props.tabs}><div className="bs-toolbar"><div className="bs-filter-fields"><div className="bs-filter search"><Input className="iw-arco-input iw-search-input" size="default" aria-label="搜索名称或编码" placeholder="搜索名称或编码" value={state.filterDraft.search} onChange={search => controller.setFilterDraft({ ...state.filterDraft, search })} suffix={<IconSearch/>} allowClear/></div><div className="bs-filter"><SmallSelect label="状态" value={state.filterDraft.enabled} items={[{ value: 'ENABLED', label: '正常' }, { value: 'DISABLED', label: '已停用' }, { value: 'ALL', label: '全部' }]} onChange={enabled => { if (enabled === 'ALL' || enabled === 'ENABLED' || enabled === 'DISABLED') controller.setFilterDraft({ ...state.filterDraft, enabled }); }}/></div></div>
      <div className="bs-toolbar-actions iw-query-actions"><Button className="btn primary" type="primary" onClick={() => { controller.tableScroll.top = 0; void controller.queryList({ ...state.filterDraft, search: state.filterDraft.search.trim(), page: 1, pageSize: applied.pageSize }); }}>查询</Button><Button className="btn iw-reset" onClick={() => { controller.setFilterDraft({ search: '', enabled: 'ENABLED' }); controller.tableScroll.top = 0; void controller.queryList({ search: '', enabled: 'ENABLED', page: 1, pageSize: applied.pageSize }); }}>重置</Button></div></div>
    {props.readOnly && <p className="runtime-settings-note" role="status">当前为只读权限，维护保存未开放。</p>}
    {query.phase === 'error' && <div className="runtime-settings-note" role="alert">{readError}{current && ' 仍显示上一次查询结果。'}<Button type="text" onClick={() => void controller.queryList(query.request?.parameters ?? controller.executedQuery)}>重试</Button></div>}
    <div ref={table} className="bs-table-wrap iw-arco-table" onScroll={e => { controller.tableScroll.top = e.currentTarget.scrollTop; controller.tableScroll.left = e.currentTarget.scrollLeft; }}><Table<PartyRecord> rowKey="id" size="small" data={[...(data?.items ?? [])]} loading={busy} pagination={false} noDataElement={<Empty description={query.phase === 'error' ? '资料尚未读取' : '暂无符合条件的数据'}/>} columns={[
      { title: '名称', dataIndex: 'name' }, { title: '编码', dataIndex: 'code' }, { title: '状态', width: 100, render: (_, r) => statusTag(r.enabled) }, { title: '操作', width: 76, render: (_, r) => <div className="bs-row-actions"><Button type="text" size="small" disabled={blocked || busy} onClick={() => activate(() => void controller.openExisting(r.id, 'EDIT'))}>编辑</Button></div> },
    ]}/></div>
    <Pager total={data?.total ?? 0} page={applied.page} size={applied.pageSize} disabled={busy} onPage={page => void controller.queryList({ ...applied, page })} onSize={pageSize => void controller.queryList({ ...applied, page: 1, pageSize })}/>
    {state.write.phase !== 'committed' && state.editor && (!props.readOnly || controller.hasUnresolvedWrite) && <PartyForm controller={controller}/>}
    {committed && state.editor && <SettingsDialog visible className="bs-modal iw-arco-modal iw-arco-controls" title="已保存" onCancel={() => controller.discardEditor()} footer={<Button onClick={() => controller.discardEditor()}>关闭</Button>}><p role="status">已保存</p></SettingsDialog>}
    {props.audit && <AuditDrawerHost open={auditOpen} scope={controller.scope} capability={props.audit} onAccessFailure={props.audit.onAccessFailure} close={() => { setAuditOpen(false); focus.restore(); }}/>}
  </SettingsTabPanel></section></div>;
}

export const hasPendingPaymentReadback = (w: NonNullable<PaymentSettingsProps['workspace']>) => Object.values(w.getSnapshot()).some(e => e?.getSnapshot().write.phase === 'committed');
export function PaymentsRuntime(props: PaymentSettingsProps) { return <PaymentPage key={scopeKey(props.scope)} {...props}/>; }
function PaymentPage(props: PaymentSettingsProps) {
  const workspace = props.workspace?.matches(props.scope) ? props.workspace : undefined, [view] = useState(() => workspace?.getViewState(props.initialTab) ?? createPaymentSettingsViewState(props.initialTab)), [tab, setTab] = useState(view.tab);
  const scroll = useRef({ methods: { top: 0, left: 0 }, accounts: { top: 0, left: 0 } }), initialized = useRef(false);
  if (!initialized.current) { scroll.current[view.tab] = { ...view.tableScroll }; initialized.current = true; }
  const tabs = useRuntimeTabs({ label: '收款资料', items: (['methods', 'accounts'] as const).map(k => [k, paymentNames[k]] as const), selected: tab, onSelect: k => { if (k === tab || (workspace && hasPendingPaymentReadback(workspace))) return; const active = workspace?.getSnapshot()[tab]; if (active && !active.canLeave()) { active.requestClose(); return; } view.tab = k; Object.assign(view.tableScroll, scroll.current[k]); setTab(k); }, className: 'bs-tabs' });
  return <div id="basic-settings-v2"><PaymentTab key={tab} {...props} kind={tab} view={view} scroll={scroll.current[tab]} tabs={tabs}/></div>;
}
function PaymentTab(props: PaymentSettingsProps & { kind: PaymentSettingsKind; view: ReturnType<typeof createPaymentSettingsViewState>; scroll: { top: number; left: number }; tabs: RuntimeTabs }) {
  const workspace = props.workspace?.matches(props.scope) ? props.workspace : undefined, { kind, view } = props;
  const [binding, setBinding] = useState<{ scope: PaymentSettingsProps['scope']; reader: PaymentSettingsProps['reader']; queries: { list: LatestQuery<PaymentSettingsQuery, PaymentSettingsPage>; detail: LatestQuery<{ id: string }, PaymentSettingsRecord | null> } } | null>(null);
  useEffect(() => { if (!props.reader || !props.scope.active) { setBinding(null); return; } const reader = props.reader, queries = { list: new LatestQuery<PaymentSettingsQuery, PaymentSettingsPage>({ scope: props.scope, execute: r => reader.readList(kind, r) }), detail: new LatestQuery<{ id: string }, PaymentSettingsRecord | null>({ scope: props.scope, execute: r => reader.readDetail(kind, r) }) }; setBinding({ scope: props.scope, reader, queries }); void queries.list.run(view.executed[kind]); return () => { queries.list.dispose(); queries.detail.dispose(); }; }, [props.scope, props.reader, kind, view]);
  const queries = binding?.scope === props.scope && binding.reader === props.reader ? binding.queries : null;
  const list = useSyncExternalStore<QuerySnapshot<PaymentSettingsQuery, PaymentSettingsPage>>(queries?.list.subscribe ?? noSubscribe, queries?.list.getSnapshot ?? (() => idleQuery), queries?.list.getSnapshot ?? (() => idleQuery));
  const detail = useSyncExternalStore<QuerySnapshot<{ id: string }, PaymentSettingsRecord | null>>(queries?.detail.subscribe ?? noSubscribe, queries?.detail.getSnapshot ?? (() => idleQuery), queries?.detail.getSnapshot ?? (() => idleQuery));
  const snapshot = useSyncExternalStore(workspace?.subscribe ?? noSubscribe, workspace?.getSnapshot ?? (() => emptyPayments), workspace?.getSnapshot ?? (() => emptyPayments));
  const [local, setLocal] = useState<PaymentSettingsController | null>(null), editor = workspace ? snapshot[kind] : local, [selected, setSelected] = useState<string | null>(null), [, redraw] = useReducer(v => v + 1, 0);
  const editorState = useSyncExternalStore(editor?.subscribe ?? noSubscribe, editor?.getSnapshot ?? (() => null), editor?.getSnapshot ?? (() => null));
  const [auditOpen, setAuditOpen] = useState(false), table = useRef<HTMLDivElement>(null), refreshed = useRef<string | null>(null), focus = useFocusReturn();
  const hidden = useRedacted(list.phase === 'error' && list.error instanceof HttpQueryError && ['forbidden', 'unauthenticated'].includes(list.error.kind), list.phase);
  useAccessFailureGuard([list.error, detail.error], workspace, props.scope, props.onAccessFailure);
  useEffect(() => () => local?.dispose(), [local]);
  useLayoutEffect(() => { if (table.current && list.phase === 'success') { table.current.scrollTop = props.scroll.top; table.current.scrollLeft = props.scroll.left; } }, [list.phase, list.success, props.scroll]);
  const run = (q: PaymentSettingsQuery) => { view.executed[kind] = { ...q, search: q.search.trim() }; void queries?.list.run(view.executed[kind]); };
  usePageClamp(list, run, [queries]);
  useEffect(() => { const res = editorState?.write.phase === 'committed' ? editorState.write.result : null; if (res && refreshed.current !== res.operationId) { refreshed.current = res.operationId; run(view.executed[kind]); } }, [editorState?.write, queries]);
  const close = (ok?: true) => { if (editor?.getSnapshot().write.phase === 'committed' && !ok) return; if (workspace && !workspace.close(kind)) return; if (!workspace) { local?.dispose(); setLocal(null); } setSelected(null); queries?.detail.cancel(); focus.restore(); };
  const open = (record: PaymentSettingsRecord | null) => { if (editor?.getSnapshot().write.phase === 'committed') return; if (workspace) workspace.open(kind, record); else setLocal(new PaymentSettingsController(props.scope, kind, record)); setSelected(null); queries?.detail.cancel(); };
  const activate = (id: string | null) => { if (!props.canPrepare || editor?.getSnapshot().write.phase === 'committed') return; focus.capture(); if (id) { setSelected(id); void queries?.detail.run({ id }); } else open(null); };
  if (!props.scope.active || list.phase === 'disposed') return null;
  const current = hidden ? null : list.success, data = current?.data, applied = current?.parameters ?? view.executed[kind], draft = view.drafts[kind], busy = list.phase === 'loading';
  const update = (patch: Partial<PaymentSettingsQuery>) => { view.drafts[kind] = { ...view.drafts[kind], ...patch }; redraw(); };
  return <section className="bs-page iw-workbench iw-arco-controls runtime-settings"><header className="bs-head iw-head"><h1>收款配置</h1><div className="bs-head-actions"><Button type="text" disabled={!props.audit} onClick={() => { focus.capture(); setAuditOpen(true); }}>操作记录</Button><Button type="primary" disabled={!props.canPrepare || editorState?.write.phase === 'committed'} onClick={() => activate(null)}>新增{paymentNames[kind]}</Button></div></header>
    {props.tabs.header}<SettingsTabPanel tabs={props.tabs}><div className="bs-toolbar"><div className="bs-filter-fields"><div className="bs-filter search"><Input className="iw-arco-input iw-search-input" aria-label={kind === 'methods' ? '搜索收款方式' : '搜索账户名称'} placeholder={kind === 'methods' ? '搜索收款方式' : '搜索账户名称'} suffix={<IconSearch/>} value={draft.search} allowClear onChange={search => update({ search })}/></div>
      {kind === 'accounts' && <div className="bs-filter"><ReferenceSelect scope={props.scope} reader={props.directory} kind="payment-methods" label="全部收款方式" placeholder="全部收款方式" includeAll allLabel="全部收款方式" selected={view.method} disabled={!props.reader?.supportsPaymentMethodFilter} onChange={method => { view.method = method; update({ paymentMethodId: method?.id ?? null }); }}/></div>}
      <div className="bs-filter"><SmallSelect label="状态" value={draft.status} items={[{ value: 'normal', label: '正常' }, { value: 'disabled', label: '已停用' }, { value: 'all', label: '全部' }]} onChange={status => { if (status === 'normal' || status === 'disabled' || status === 'all') update({ status }); }}/></div></div><div className="bs-toolbar-actions iw-query-actions"><Button className="btn primary" type="primary" onClick={() => { props.scroll.top = 0; run({ ...draft, page: 1, pageSize: applied.pageSize }); }}>查询</Button><Button className="btn iw-reset" onClick={() => { view.drafts[kind] = { ...initialPaymentSettingsQuery, pageSize: applied.pageSize }; if (kind === 'accounts') view.method = null; props.scroll.top = 0; redraw(); run(view.drafts[kind]); }}>重置</Button></div></div>
    {!props.reader && <p className="runtime-settings-note" role="status">收款配置读取尚未接入。</p>}{!workspace && <p className="runtime-settings-note" role="status">维护保存尚未接入。</p>}{list.phase === 'error' && <div className="bs-error" role="alert">{readMessage(list.error)}<Button onClick={() => run(list.request?.parameters ?? view.executed[kind])}>重试</Button></div>}
    <div ref={table} className="bs-table-wrap iw-arco-table" onScroll={e => { props.scroll.top = e.currentTarget.scrollTop; props.scroll.left = e.currentTarget.scrollLeft; Object.assign(view.tableScroll, props.scroll); }}><Table<PaymentSettingsRecord> size="small" rowKey="id" pagination={false} loading={busy} data={[...(data?.items ?? [])]} noDataElement={<Empty description="暂无符合条件的数据"/>} columns={[
      { title: kind === 'methods' ? '名称' : '账户名称', dataIndex: 'name' }, ...(kind === 'accounts' ? [{ title: '所属收款方式', render: (_: unknown, r: PaymentSettingsRecord) => r.kind === 'accounts' ? r.paymentMethod.name ?? '名称未提供' : '' }] : []), { title: '状态', width: 100, render: (_, r) => statusTag(r.enabled) }, { title: '操作', width: 76, render: (_, r) => <div className="bs-row-actions"><Button type="text" size="small" disabled={!props.canPrepare || busy || editorState?.write.phase === 'committed'} onClick={() => activate(r.id)}>编辑</Button></div> },
    ]}/></div>
    <Pager total={data?.total ?? 0} page={applied.page} size={applied.pageSize} disabled={busy} onPage={page => run({ ...applied, page })} onSize={pageSize => run({ ...applied, page: 1, pageSize })}/>
    {(editor || selected) && <PaymentForm {...props} kind={kind} editor={editor ?? null} detail={queries?.detail ?? null} onRecord={open} close={close}/>}
    <AuditDrawerHost open={auditOpen} scope={props.scope} capability={props.audit} onAccessFailure={props.onAccessFailure} close={() => { setAuditOpen(false); focus.restore(); }}/>
  </SettingsTabPanel></section>;
}

export function StaffRuntime(props: StaffSettingsProps & { tabs?: RuntimeTabs }) { return <StaffPage key={scopeKey(props.scope)} {...props}/>; }
function StaffPage(props: StaffSettingsProps & { tabs?: RuntimeTabs }) {
  const workspace = props.workspace?.matches(props.scope) ? props.workspace : undefined, [view] = useState(() => workspace?.getViewState() ?? createStaffSettingsViewState());
  const [binding, setBinding] = useState<{ scope: StaffSettingsProps['scope']; reader: StaffSettingsProps['reader']; queries: { list: LatestQuery<StaffSettingsQuery, StaffSettingsPage>; detail: LatestQuery<{ id: string }, StaffSettingsRecord | null> } } | null>(null);
  useEffect(() => { if (!props.reader || !props.scope.active) { setBinding(null); return; } const reader = props.reader, queries = { list: new LatestQuery<StaffSettingsQuery, StaffSettingsPage>({ scope: props.scope, execute: r => reader.readList(r) }), detail: new LatestQuery<{ id: string }, StaffSettingsRecord | null>({ scope: props.scope, execute: r => reader.readDetail(r) }) }; setBinding({ scope: props.scope, reader, queries }); void queries.list.run(view.executed); return () => { queries.list.dispose(); queries.detail.dispose(); }; }, [props.scope, props.reader, view]);
  const queries = binding?.scope === props.scope && binding.reader === props.reader ? binding.queries : null;
  const list = useSyncExternalStore<QuerySnapshot<StaffSettingsQuery, StaffSettingsPage>>(queries?.list.subscribe ?? noSubscribe, queries?.list.getSnapshot ?? (() => idleQuery), queries?.list.getSnapshot ?? (() => idleQuery));
  const detail = useSyncExternalStore<QuerySnapshot<{ id: string }, StaffSettingsRecord | null>>(queries?.detail.subscribe ?? noSubscribe, queries?.detail.getSnapshot ?? (() => idleQuery), queries?.detail.getSnapshot ?? (() => idleQuery));
  const sessionEditor = useSyncExternalStore(workspace?.subscribe ?? noSubscribe, workspace?.getSnapshot ?? (() => null), workspace?.getSnapshot ?? (() => null));
  const [local, setLocal] = useState<StaffSettingsController | null>(null), editor = workspace ? sessionEditor : local, [selected, setSelected] = useState<{ id: string; intent: StaffEditorIntent } | null>(null), [, redraw] = useReducer(v => v + 1, 0);
  const [auditOpen, setAuditOpen] = useState(false), table = useRef<HTMLDivElement>(null), refreshed = useRef<string | null>(null), focus = useFocusReturn();
  const editorState = useSyncExternalStore(editor?.subscribe ?? noSubscribe, editor?.getSnapshot ?? (() => null), editor?.getSnapshot ?? (() => null));
  const hidden = useRedacted(list.phase === 'error' && list.error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(list.error.kind), list.phase);
  useAccessFailureGuard([list.error, detail.error], workspace, props.scope, props.onAccessFailure);
  useEffect(() => () => local?.dispose(), [local]);
  useLayoutEffect(() => { if (table.current && list.phase === 'success') { table.current.scrollTop = view.tableScroll.top; const h = table.current.querySelector<HTMLElement>('.arco-table-content-inner'); if (h) h.scrollLeft = view.tableScroll.left; } }, [list.phase, list.success, view]);
  const run = (q: StaffSettingsQuery) => { view.executed = { ...q, search: q.search.trim() }; void queries?.list.run(view.executed); };
  usePageClamp(list, run, [queries]);
  useEffect(() => { const res = editorState?.write.phase === 'committed' ? editorState.write.result : null; if (res && refreshed.current !== res.operationId) { refreshed.current = res.operationId; run(view.executed); } }, [editorState?.write, queries]);
  const close = () => { if (workspace && !workspace.close()) return; if (!workspace) { local?.dispose(); setLocal(null); } setSelected(null); queries?.detail.cancel(); focus.restore(); };
  const onRecord = (record: StaffSettingsRecord) => { const intent = selected?.intent ?? 'edit'; if (workspace) workspace.open(record, intent); else setLocal(new StaffSettingsController(props.scope, record, props.roles, undefined, intent)); setSelected(null); queries?.detail.cancel(); };
  const activate = (id: string | null, intent: StaffEditorIntent = 'edit') => { if (!props.canPrepare) return; focus.capture(); if (id) { setSelected({ id, intent }); void queries?.detail.run({ id }); } else if (workspace) workspace.open(null); else setLocal(new StaffSettingsController(props.scope, null, props.roles)); };
  if (!props.scope.active || list.phase === 'disposed') return null;
  const current = hidden ? null : list.success, data = current?.data, applied = current?.parameters ?? view.executed, busy = list.phase === 'loading', draft = view.draft, roles = props.roles.map(r => ({ value: r.value, label: r.label }));
  const update = (patch: Partial<StaffSettingsQuery>) => { view.draft = { ...view.draft, ...patch }; redraw(); };
  return <div id="basic-settings-v2"><section className="bs-page iw-workbench iw-arco-controls runtime-settings" data-settings-area="staff"><header className="bs-head iw-head"><h1>员工与账号</h1><div className="bs-head-actions"><Button type="text" disabled={!props.audit} onClick={() => { focus.capture(); setAuditOpen(true); }}>操作记录</Button><Button type="primary" disabled={!props.canPrepare} onClick={() => activate(null)}>新增员工</Button></div></header>{props.tabs?.header}
    <SettingsTabPanel tabs={props.tabs}><div className="bs-toolbar"><div className="bs-filter-fields"><div className="bs-filter search"><Input className="iw-arco-input iw-search-input" aria-label="搜索姓名或登录账号" placeholder="搜索姓名或登录账号" suffix={<IconSearch/>} value={draft.search} allowClear onChange={search => update({ search })}/></div>
      <div className="bs-filter"><SmallSelect label="全部角色" value={draft.role} items={[{ value: '', label: '全部角色' }, ...roles]} disabled={!props.reader?.capabilities?.roleFilter} onChange={role => update({ role })}/></div>
      <div className="bs-filter"><ReferenceSelect scope={props.scope} reader={props.directory} kind="halls" label="全部营业厅" placeholder="全部营业厅" includeAll allLabel="全部营业厅" selected={view.hall} onChange={hall => { view.hall = hall; update({ hallId: hall?.id ?? null }); }}/></div>
      <div className="bs-filter"><SmallSelect label="员工状态" value={draft.employmentStatus} items={[{ value: '在职', label: '在职' }, { value: '离职', label: '离职' }, { value: 'all', label: '全部' }]} onChange={v => { if (v === '在职' || v === '离职' || v === 'all') update({ employmentStatus: v }); }}/></div>
      <div className="bs-filter"><SmallSelect label="全部登录权限" value={draft.loginStatus} items={[{ value: '', label: '全部' }, { value: 'open', label: '已开通' }, { value: 'closed', label: props.reader?.capabilities?.loginStatusFilter === true ? '已关闭' : '已关闭（暂未就绪）', disabled: props.reader?.capabilities?.loginStatusFilter !== true }]} disabled={!props.reader?.capabilities?.loginStatusFilter} onChange={v => { if (v === '' || v === 'open' || (v === 'closed' && props.reader?.capabilities?.loginStatusFilter === true)) update({ loginStatus: v }); }}/></div></div>
      <div className="bs-toolbar-actions iw-query-actions"><Button className="btn primary" type="primary" onClick={() => { view.tableScroll.top = 0; run({ ...draft, page: 1, pageSize: applied.pageSize }); }}>查询</Button><Button className="btn iw-reset" onClick={() => { view.draft = { ...initialStaffSettingsQuery, pageSize: applied.pageSize }; view.hall = null; view.tableScroll.top = 0; redraw(); run(view.draft); }}>重置</Button></div></div>
    {!props.reader && <p className="runtime-settings-note" role="status">员工读取尚未接入。</p>}{!props.canPrepare ? <p className="runtime-settings-note" role="status">当前为只读：员工维护未启用或当前账号无维护权限。</p> : !workspace && <p className="runtime-settings-note" role="status">维护保存尚未接入。</p>}{list.phase === 'error' && <div className="bs-error" role="alert">{readMessage(list.error)}<Button type="text" onClick={() => run(list.request?.parameters ?? view.executed)}>重试</Button></div>}
    <div ref={table} className="bs-table-wrap iw-arco-table" onScrollCapture={e => { if (e.target === e.currentTarget) view.tableScroll.top = e.currentTarget.scrollTop; else if (e.target instanceof HTMLElement && e.target.classList.contains('arco-table-content-inner')) view.tableScroll.left = e.target.scrollLeft; }}><Table<StaffSettingsRecord> size="small" rowKey="id" scroll={{ x: 'max-content' }} pagination={false} loading={busy} data={[...(data?.items ?? [])]} noDataElement={<Empty description="暂无符合条件的数据"/>} columns={[
      { title: '姓名', dataIndex: 'name' }, { title: '登录账号', render: (_, r) => r.account?.loginName ?? '未开通' }, { title: '角色', render: (_, r) => props.roles.find(x => x.value === r.role)?.label ?? '未配置' }, { title: '所属营业厅', render: (_, r) => r.hall ? r.hall.name ?? '名称未提供' : '' }, { title: '员工状态', width: 95, render: (_, r) => statusTag(r.employmentStatus === '在职', r.employmentStatus, r.employmentStatus) }, { title: '登录权限', width: 95, render: (_, r) => statusTag(!!r.account?.loginEnabled, '已开通', r.account === null ? '未开通' : '已关闭') }, { title: '操作', width: 158, render: (_, r) => <div className="bs-row-actions"><Button type="text" size="small" disabled={!props.canPrepare || busy} onClick={() => activate(r.id)}>编辑</Button><Button type="text" size="small" disabled={!props.canPrepare || busy} onClick={() => activate(r.id, r.employmentStatus === '离职' ? 'REINSTATE' : 'LEAVE')}>{r.employmentStatus === '离职' ? '恢复在职' : '办理离职'}</Button></div> },
    ]}/></div>
    <Pager total={data?.total ?? 0} page={applied.page} size={applied.pageSize} disabled={busy} onPage={page => run({ ...applied, page })} onSize={pageSize => run({ ...applied, page: 1, pageSize })}/>
    {(editor || selected) && <StaffForm {...props} editor={editor ?? null} detail={queries?.detail ?? null} intent={selected?.intent ?? 'edit'} onRecord={onRecord} close={close}/>}
    <AuditDrawerHost open={auditOpen} scope={props.scope} capability={props.audit} onAccessFailure={props.onAccessFailure} close={() => { setAuditOpen(false); focus.restore(); }}/>
  </SettingsTabPanel></section></div>;
}
