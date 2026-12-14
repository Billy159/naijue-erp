import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { Input, Switch } from '@arco-design/web-react';
import { createPartyHttpClient } from '../../../parties/http-client.ts';
import type { StoreSettingsEntry, StoreSettingsKind } from '../../../settings/stores/contracts.ts';
import { StoreSettingsReadController } from '../../../settings/stores/controller.ts';
import type { SettingsReference } from '../../../settings/stores/maintenance-contracts.ts';
import { createStoreMaintenanceWorkspace, createStoreSettingsViewState, StoreMaintenanceController, storeRejectionMessage } from '../../../settings/stores/maintenance-controller.ts';
import { createOrganizationSettingsDirectory, createOrganizationStoreSettingsReader, createStoreSettingsCommandClient } from '../../../settings/stores/maintenance-http-client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiEmpty, UiFilterInput, UiPagination, UiSelect, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { SettingsAuditDrawerV2, SettingsDetailLoadingDrawer, SettingsEditorDrawer, SettingsField, SettingsKvCard, SettingsObjectAuditCard, SettingsReferenceSelect, SettingsSplitWorkbench, useUncertainAutoRecover, type SettingsRailSection } from './SettingsShell.tsx';
import type { StoresRouteState } from './routes-core.ts';
import { canWriteSettings, createSettingsAuditCapability, inferLocationRegion, isAccessHttpError, makeRequestKey, readSettingsErrorMessage, SETTINGS_PAGE_SIZES, sortByRegionOrder, toSettingsPageSize } from './settings-shared.ts';

const LABELS: Readonly<Record<StoreSettingsKind, string>> = { stores: '营业厅', warehouses: '仓库' };
const STATUS_OPTS = [{ value: 'normal', label: '正常' }, { value: 'disabled', label: '已停用' }, { value: 'all', label: '全部状态' }] as const;

export function StoresPageV2({ session, principal, configuration, initialRoute, registerLeaveGuard, onRouteChange }: V2RegisteredPageProps<StoresRouteState>) {
  const cfg = configuration.routes.storeSettings, allowedTabs = useMemo<readonly StoreSettingsKind[]>(() => (cfg ? cfg.allowedTabs : ['stores', 'warehouses']), [cfg]), allowHalls = cfg ? cfg.allowHallDirectoryRead : true;
  const initTab: StoreSettingsKind = allowedTabs.includes(initialRoute.tab) ? initialRoute.tab : allowedTabs[0] ?? 'stores';
  const [tab, setTab] = useState<StoreSettingsKind>(initTab), scope = useMemo(() => session.reads.createScope(`v2-settings-stores:${principal.accountId}`), [session, principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);
  const onAccessFailure = useCallback((kind: 'unauthenticated' | 'forbidden') => session.onAccessFailure({ kind }), [session]);
  const writesEnabled = useCallback(() => canWriteSettings(principal, configuration, 'stores'), [principal, configuration]);
  const reader = useMemo(() => createOrganizationStoreSettingsReader(session.http), [session.http]);
  const directory = useMemo(() => createOrganizationSettingsDirectory({ scope, http: session.http, customers: createPartyHttpClient(session.http) }), [scope, session.http]);
  const workspace = useMemo(() => createStoreMaintenanceWorkspace({ scope, client: createStoreSettingsCommandClient(session.http), newRequestKey: makeRequestKey, writesEnabled, onAccessFailure }), [scope, session.http, writesEnabled, onAccessFailure]);
  useEffect(() => () => workspace.dispose(), [workspace]);
  const [view] = useState(() => workspace.getViewState(initTab) ?? createStoreSettingsViewState());
  useEffect(() => { if (allowedTabs.includes(initialRoute.tab)) { view.tab = initialRoute.tab; setTab(initialRoute.tab); } }, [initialRoute, allowedTabs, view]);
  const audit = useMemo(() => createSettingsAuditCapability(session, principal, () => workspace.hasUnresolvedWrite()), [session, principal, workspace]);
  useEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard(() => workspace.hasUnresolvedWrite() ? { canLeave: false, blockedTitle: '资料正在同步中', blockedReason: '系统正在确认刚才的保存结果，请稍等几秒再离开。' }
      : !workspace.canLeave() ? { canLeave: false, forceDiscard: () => { const s = workspace.getSnapshot(); s.stores?.discard(); s.warehouses?.discard(); workspace.close('stores'); workspace.close('warehouses'); } } : { canLeave: true });
    return () => registerLeaveGuard(() => ({ canLeave: true }));
  }, [registerLeaveGuard, workspace]);
  const [halls, setHalls] = useState<readonly SettingsReference[]>([]);
  useEffect(() => { if (!allowHalls || !scope.active) return; const ac = new AbortController(); void directory.read('halls', { search: '', page: 1, pageSize: 100, hallId: null }, ac.signal).then(p => { if (!ac.signal.aborted && scope.active) setHalls(sortByRegionOrder(p.items)); }).catch(() => {}); return () => ac.abort(); }, [allowHalls, directory, scope]);
  const onSelectTab = useCallback((next: StoreSettingsKind) => { if (next === tab) return; const active = workspace.getSnapshot()[tab]; if (active && !active.canLeave()) { active.requestClose(); return; } view.tab = next; setTab(next); onRouteChange({ tab: next }); }, [tab, workspace, view, onRouteChange]);
  return <StoresTab key={tab} kind={tab} allowedTabs={allowedTabs} allowHalls={allowHalls} halls={halls} scope={scope} reader={reader} directory={directory} workspace={workspace} view={view} audit={audit} canWrite={writesEnabled()} onSelectTab={onSelectTab} onAccessFailure={onAccessFailure} />;
}

function StoresTab(p: { readonly kind: StoreSettingsKind; readonly allowedTabs: readonly StoreSettingsKind[]; readonly allowHalls: boolean; readonly halls: readonly SettingsReference[]; readonly scope: ReturnType<V2RegisteredPageProps['session']['reads']['createScope']>; readonly reader: ReturnType<typeof createOrganizationStoreSettingsReader>; readonly directory: ReturnType<typeof createOrganizationSettingsDirectory>; readonly workspace: ReturnType<typeof createStoreMaintenanceWorkspace>; readonly view: ReturnType<typeof createStoreSettingsViewState>; readonly audit: ReturnType<typeof createSettingsAuditCapability>; readonly canWrite: boolean; readonly onSelectTab: (t: StoreSettingsKind) => void; readonly onAccessFailure: (k: 'unauthenticated' | 'forbidden') => void }) {
  const { kind, scope, reader, directory, workspace, view, audit, canWrite } = p;
  const controller = useMemo(() => new StoreSettingsReadController({ scope, reader, maintenance: { workspace, directory }, onAccessFailure: p.onAccessFailure }, kind), [scope, reader, workspace, directory, kind, p.onAccessFailure]);
  useEffect(() => () => controller.dispose(), [controller]);
  const state = useSyncExternalStore(controller.list.subscribe, controller.list.getSnapshot, controller.list.getSnapshot), editor = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot, workspace.getSnapshot)[kind];
  const [detail, setDetail] = useState<ReturnType<StoreSettingsReadController['openDetail']> | null>(null), [auditOpen, setAuditOpen] = useState(false), [, redraw] = useReducer(v => v + 1, 0), [redacted, setRedacted] = useState(false);
  const tableRef = useRef<HTMLDivElement>(null), ui = view.tabs[kind];
  const run = useCallback((params = ui.applied) => { ui.applied = { ...params, search: params.search.trim() }; void controller.queryList(ui.applied); redraw(); }, [controller, ui]);
  useEffect(() => { void controller.queryList(ui.applied); }, [controller, ui]);
  const denied = state.phase === 'error' && isAccessHttpError(state.error);
  useEffect(() => { if (denied) setRedacted(true); else if (state.phase === 'success') setRedacted(false); }, [denied, state.phase]);
  useEffect(() => { const s = state.phase === 'success' ? state.success : null; if (s) { const m = Math.max(1, Math.ceil(s.data.total / s.parameters.pageSize)); if (s.parameters.page > m) run({ ...s.parameters, page: m }); } }, [state.phase, state.success, run]);
  const openEditor = useCallback((rec: StoreSettingsEntry | null) => { controller.closeDetail(); setDetail(null); workspace.open(kind, rec); }, [controller, workspace, kind]);
  const closeEditor = useCallback(() => { if (editor && !editor.getSnapshot().disposed && !editor.canLeave()) return; workspace.close(kind); controller.closeDetail(); setDetail(null); }, [editor, workspace, kind, controller]);
  const cur = redacted || denied ? null : state.success, data = cur?.data, applied = cur?.parameters ?? state.request?.parameters ?? ui.applied, loading = state.phase === 'loading', rows = data?.items ?? [];
  const pickHall = (h: SettingsReference | null) => { ui.hallSelection = h ? { id: h.id, name: h.name ?? '名称未提供' } : null; ui.draft = { ...ui.draft, hallId: h?.id ?? null }; run({ ...ui.draft, page: 1, pageSize: applied.pageSize }); };
  const handleQuery = () => { if (tableRef.current) tableRef.current.scrollTop = 0; run({ ...ui.draft, page: 1, pageSize: applied.pageSize }); };
  const handleReset = () => { ui.draft = { search: '', status: 'normal', hallId: null, page: 1, pageSize: applied.pageSize }; ui.hallSelection = null; if (tableRef.current) tableRef.current.scrollTop = 0; run(ui.draft); };
  const sections: readonly SettingsRailSection[] = [{ key: 'org', title: '组织资料', items: p.allowedTabs.map(k => ({ key: k, label: LABELS[k], meta: k === kind && data ? `${data.total}` : undefined, active: k === kind, onSelect: () => p.onSelectTab(k), children: k === 'warehouses' && k === kind && p.allowHalls && p.halls.length ? [{ key: 'all', label: '全部营业厅', active: ui.applied.hallId === null, onSelect: () => pickHall(null) }, ...p.halls.map(h => ({ key: h.id, label: h.name ?? '名称未提供', meta: inferLocationRegion(h.name ?? '').city || undefined, active: ui.applied.hallId === h.id, onSelect: () => pickHall(h) }))] : undefined })), note: kind === 'warehouses' ? '营业厅按浙江 → 杭州 → 多立方总仓口径排序。' : '每个营业厅可绑定默认零售客户与默认出库仓。' }];
  const columns: readonly UiDataColumn<StoreSettingsEntry>[] = kind === 'stores' ? [
    { key: 'name', header: '名称', render: r => { const c = inferLocationRegion(r.name).city; return <span className="nj-settings-strong">{r.name}{c ? <span className="nj-settings-city-chip">{c}</span> : null}</span>; } },
    { key: 'defaultCustomer', header: '默认零售客户', render: r => r.kind === 'stores' ? (r.defaultCustomer?.name ?? (r.defaultCustomer ? '名称未提供' : <span className="nj-settings-muted">—</span>)) : '' },
    { key: 'defaultWarehouse', header: '默认出库仓', render: r => r.kind === 'stores' ? (r.defaultWarehouse?.name ?? (r.defaultWarehouse ? '名称未提供' : <span className="nj-settings-muted">—</span>)) : '' },
    { key: 'status', header: '状态', render: r => <UiStatusTag tone={r.enabled ? 'success' : 'neutral'} label={r.enabled ? '正常' : '已停用'} /> },
    { key: 'actions', header: '操作', render: r => <div className="nj-settings-row-actions"><UiCellLink disabled={loading} onClick={() => setDetail(controller.openDetail(r.id))}>编辑</UiCellLink></div> },
  ] : [
    { key: 'name', header: '仓库名称', render: r => { const c = inferLocationRegion(r.name, r.kind === 'warehouses' ? r.hall.name : null).city; return <span className="nj-settings-strong">{r.name}{c ? <span className="nj-settings-city-chip">{c}</span> : null}</span>; } },
    { key: 'hall', header: '所属营业厅', render: r => r.kind === 'warehouses' ? r.hall.name ?? '名称未提供' : '' },
    { key: 'status', header: '状态', render: r => <UiStatusTag tone={r.enabled ? 'success' : 'neutral'} label={r.enabled ? '正常' : '已停用'} /> },
    { key: 'actions', header: '操作', render: r => <div className="nj-settings-row-actions"><UiCellLink disabled={loading} onClick={() => setDetail(controller.openDetail(r.id))}>编辑</UiCellLink></div> },
  ];
  return (
    <>
      <SettingsSplitWorkbench title="营业厅与仓库" railAriaLabel="营业厅与仓库分组" sections={sections}
        headerActions={<><UiButton disabled={!audit} onClick={() => setAuditOpen(true)}>操作记录</UiButton><UiButton type="primary" disabled={!canWrite} onClick={() => openEditor(null)}>+ 新增{LABELS[kind]}</UiButton></>}
        toolbar={<><div className="nj-settings-toolbar-fields"><div className="nj-settings-search"><UiFilterInput aria-label={`搜索${LABELS[kind]}名称`} placeholder={`搜索${LABELS[kind]}名称`} value={ui.draft.search} onChange={search => { ui.draft = { ...ui.draft, search }; redraw(); }} onPressEnter={handleQuery} /></div>{kind === 'warehouses' ? <div className="nj-settings-select--wide"><SettingsReferenceSelect scope={controller.scope} reader={p.allowHalls ? directory : undefined} kind="halls" label="所属营业厅" placeholder="全部营业厅" includeAll allLabel="全部营业厅" variant="filter" selected={ui.hallSelection} onChange={h => { ui.hallSelection = h ? { id: h.id, name: h.name ?? '名称未提供' } : null; ui.draft = { ...ui.draft, hallId: h?.id ?? null }; redraw(); }} /></div> : null}<div className="nj-settings-select"><UiSelect ariaLabel="状态筛选" value={ui.draft.status} choices={STATUS_OPTS} showSearch={false} onChange={v => { if (v === 'normal' || v === 'disabled' || v === 'all') { ui.draft = { ...ui.draft, status: v }; redraw(); } }} /></div></div><div className="nj-settings-toolbar-actions"><UiButton type="primary" onClick={handleQuery}>查询</UiButton><UiButton onClick={handleReset}>重置</UiButton></div></>}
        banners={<>{!canWrite ? <UiAlertBar tone="info" label="只读状态">当前账号仅可查看资料，保存修改未开放。</UiAlertBar> : null}{state.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => run(applied)}>重试</UiButton>}>{readSettingsErrorMessage(state.error)}{cur ? ' 当前仍显示上一次查询结果。' : ''}</UiAlertBar> : null}</>}
        table={<UiDataTable<StoreSettingsEntry> className="nj-settings-table-surface" scrollRef={tableRef} ariaLabel={`${LABELS[kind]}列表`} rows={rows} columns={columns} rowKey={r => r.id} loading={loading} empty={<UiEmpty message={state.phase === 'error' ? '资料尚未读取' : `暂无符合条件的${LABELS[kind]}`} actions={ui.applied.search || ui.applied.status !== 'normal' || ui.applied.hallId ? <UiButton onClick={handleReset}>重置筛选</UiButton> : undefined} />} />}
        footer={<UiPagination total={data?.total ?? 0} current={applied.page} pageSize={applied.pageSize} pageSizes={SETTINGS_PAGE_SIZES} unit="条" onPageChange={page => { if (!loading) run({ ...applied, page }); }} onPageSizeChange={s => { if (!loading) run({ ...applied, page: 1, pageSize: toSettingsPageSize(s) }); }} />} />
      {editor ? <StoreEditor key={editor.record?.id ?? 'new'} scope={scope} kind={kind} editor={editor} directory={directory} audit={audit} onSaved={() => run()} onOpenAll={() => setAuditOpen(true)} onClose={closeEditor} />
        : detail ? <SettingsDetailLoadingDrawer size="wide" title={`编辑${LABELS[kind]}`} loadingLabel={`正在读取${LABELS[kind]}资料…`} notFoundLabel={`找不到这条${LABELS[kind]}资料。`} detail={detail} extract={d => d.item} onLoaded={openEditor} onClose={closeEditor} /> : null}
      {audit ? <SettingsAuditDrawerV2 visible={auditOpen} scope={scope} capability={audit} onAccessFailure={p.onAccessFailure} onClose={() => setAuditOpen(false)} /> : null}
    </>
  );
}

function StoreEditor(p: { readonly scope: ReturnType<V2RegisteredPageProps['session']['reads']['createScope']>; readonly kind: StoreSettingsKind; readonly editor: StoreMaintenanceController; readonly directory: ReturnType<typeof createOrganizationSettingsDirectory>; readonly audit: ReturnType<typeof createSettingsAuditCapability>; readonly onSaved: () => void; readonly onOpenAll: () => void; readonly onClose: () => void }) {
  const { editor, kind } = p, state = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot), done = useRef(false);
  useEffect(() => { if (state.write.phase === 'committed' && !done.current) { done.current = true; p.onSaved(); p.onClose(); } }, [state.write.phase, p.onSaved, p.onClose]);
  useUncertainAutoRecover(state.write.phase, state.write.command?.requestKey, () => { void editor.recover(); });
  if (state.disposed || !state.draft) return null;
  const d = state.draft, editing = editor.record !== null, locked = editor.locked, submitting = state.write.phase === 'submitting' || state.write.phase === 'recovering';
  return (
    <SettingsEditorDrawer visible size="wide" title={`${editing ? '编辑' : '新增'}${LABELS[kind]}`} subtitle={editing ? editor.record?.name : undefined} dirty={state.dirty}
      onCancel={() => { if (editor.requestClose()) p.onClose(); }} onOk={() => void editor.submit()} okLabel="保存" okLoading={submitting} okDisabled={!editor.writesEnabled || locked || (editing && !state.dirty)} footerLeft={editing ? `版本 v${editor.record?.version ?? 1}` : '新建后即可在单据与库存中选择'}
      alerts={<>{!editor.writesEnabled ? <UiAlertBar tone="info" label="只读">当前账号暂时不能保存修改。</UiAlertBar> : null}{state.write.phase === 'rejected' ? <UiAlertBar tone="danger" label="保存未通过">{storeRejectionMessage(state.write.error?.code ?? '')}</UiAlertBar> : null}{state.write.phase === 'uncertain' || state.write.phase === 'recovering' ? <UiAlertBar tone="warning" label="结果待确认" actions={<UiButton type="text" loading={state.write.phase === 'recovering'} disabled={state.write.phase === 'recovering'} onClick={() => void editor.recover()}>查一下结果</UiButton>}>网络刚才抖了一下，还不确定有没有存上，正在帮你核对回执。</UiAlertBar> : null}</>}
      formContent={<>
        <SettingsField title="名称" required error={state.errors.name}><Input className="nj-settings-field-input" aria-label="名称" placeholder={`请输入${LABELS[kind]}名称`} value={d.name} autoComplete="off" disabled={locked} onChange={name => editor.update({ name })} /></SettingsField>
        {kind === 'stores' ? <>
          <SettingsField title="默认零售客户" error={state.errors.customer}><SettingsReferenceSelect scope={p.scope} reader={p.directory} kind="customers" label="默认零售客户" placeholder="请选择默认零售客户" selected={d.customer} disabled={locked} onChange={customer => editor.update({ customer })} /></SettingsField>
          {editing ? <SettingsField title="默认出库仓" error={state.errors.warehouse}><SettingsReferenceSelect scope={p.scope} reader={p.directory} kind="warehouses" label="默认出库仓" placeholder="请选择默认出库仓" selected={d.warehouse} hallId={editor.record?.id ?? null} disabled={locked} onChange={warehouse => editor.update({ warehouse })} /></SettingsField> : null}
        </> : <SettingsField title="所属营业厅" required error={state.errors.hall}><SettingsReferenceSelect scope={p.scope} reader={p.directory} kind="halls" label="所属营业厅" placeholder="请选择所属营业厅" selected={d.hall} required disabled={locked} onChange={hall => editor.update({ hall })} /></SettingsField>}
        {editing ? <SettingsField title="使用状态" help={!d.enabled ? `停用后新单据将不能再选择此${LABELS[kind]}，历史单据不受影响。` : undefined}><div className="nj-settings-switch-row"><Switch aria-label="使用状态" checked={d.enabled} disabled={locked} onChange={enabled => editor.update({ enabled })} /><span>{d.enabled ? '正常' : '已停用'}</span></div></SettingsField> : null}
      </>}
      asideContent={<>
        <SettingsKvCard title="绑定与地区归属预览" rows={[['地区识别', inferLocationRegion(d.name || editor.record?.name || '', d.hall?.name).label], kind === 'stores' && ['默认零售客户', d.customer?.name ?? '未指定'], kind === 'stores' && ['默认出库仓', editing ? (d.warehouse?.name ?? '未指定') : '保存后可在编辑中绑定'], kind === 'warehouses' && ['所属营业厅', d.hall?.name ?? '待选择'], ['当前状态', d.enabled ? '正常启用' : '已停用']]} />
        <SettingsObjectAuditCard scope={p.scope} capability={p.audit} module={kind === 'stores' ? 'HALL' : 'WAREHOUSE'} objectId={editor.record?.id} onOpenAll={p.onOpenAll} />
      </>}
      discardPrompt={{ visible: state.closePrompt, onKeepEditing: () => editor.keepEditing(), onDiscard: () => { if (editor.discard()) p.onClose(); } }} />
  );
}
