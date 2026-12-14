import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { createPartyHttpClient } from '../../../parties/http-client.ts';
import type { StoreSettingsEntry, StoreSettingsKind } from '../../../settings/stores/contracts.ts';
import { StoreSettingsReadController } from '../../../settings/stores/controller.ts';
import type { SettingsReference } from '../../../settings/stores/maintenance-contracts.ts';
import { createStoreMaintenanceWorkspace, createStoreSettingsViewState, StoreMaintenanceController, storeRejectionMessage } from '../../../settings/stores/maintenance-controller.ts';
import { createOrganizationSettingsDirectory, createOrganizationStoreSettingsReader, createStoreSettingsCommandClient } from '../../../settings/stores/maintenance-http-client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiEmpty, UiFilterBar, UiFilterInput, UiFilterRegion, UiListPage, UiPageHeader, UiPagination, UiSelect, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { SettingsAuditDrawerV2, SettingsBinaryMultiFilter, SettingsCustomerSelect, SettingsEditorDrawer, SettingsField, SettingsTabs, toDirectoryChoices, useDetailLoader, useSettingsDirectory, useUncertainAutoRecover } from './SettingsShell.tsx';
import type { StoresRouteState } from './routes-core.ts';
import { canWriteSettings, createSettingsAuditCapability, isAccessHttpError, makeRequestKey, readSettingsErrorMessage, SETTINGS_PAGE_SIZES, toSettingsPageSize } from './settings-shared.ts';

const LABELS: Readonly<Record<StoreSettingsKind, string>> = { stores: '营业厅', warehouses: '仓库' };
const STATUS_MULTI_CHOICES = [{ value: 'normal', label: '正常' }, { value: 'disabled', label: '已停用' }] as const;
const ENABLED_OPTS = [{ value: 'true', label: '正常' }, { value: 'false', label: '已停用' }] as const;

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
  const [hallEpoch, bumpHalls] = useReducer(v => v + 1, 0);
  const halls = useSettingsDirectory(scope, allowHalls ? directory : undefined, 'halls', null, hallEpoch);
  useEffect(() => { if (tab === 'warehouses') bumpHalls(); }, [tab]);
  useEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard(() => workspace.hasUnresolvedWrite() ? { canLeave: false, blockedTitle: '资料正在同步中', blockedReason: '系统正在确认刚才的保存结果，请稍等几秒再离开。' }
      : !workspace.canLeave() ? { canLeave: false, forceDiscard: () => { const s = workspace.getSnapshot(); s.stores?.discard(); s.warehouses?.discard(); workspace.close('stores'); workspace.close('warehouses'); } } : { canLeave: true });
    return () => registerLeaveGuard(() => ({ canLeave: true }));
  }, [registerLeaveGuard, workspace]);
  const onSelectTab = useCallback((next: StoreSettingsKind) => { if (next === tab) return; const active = workspace.getSnapshot()[tab]; if (active && !active.canLeave()) { active.requestClose(); return; } view.tab = next; setTab(next); onRouteChange({ tab: next }); }, [tab, workspace, view, onRouteChange]);
  return <StoresTab key={tab} kind={tab} allowedTabs={allowedTabs} allowHalls={allowHalls} halls={halls} onHallsChanged={bumpHalls} scope={scope} reader={reader} directory={directory} workspace={workspace} view={view} audit={audit} canWrite={writesEnabled()} onSelectTab={onSelectTab} onAccessFailure={onAccessFailure} />;
}

function StoresTab(p: { readonly kind: StoreSettingsKind; readonly allowedTabs: readonly StoreSettingsKind[]; readonly allowHalls: boolean; readonly halls: readonly SettingsReference[]; readonly onHallsChanged: () => void; readonly scope: ReturnType<V2RegisteredPageProps['session']['reads']['createScope']>; readonly reader: ReturnType<typeof createOrganizationStoreSettingsReader>; readonly directory: ReturnType<typeof createOrganizationSettingsDirectory>; readonly workspace: ReturnType<typeof createStoreMaintenanceWorkspace>; readonly view: ReturnType<typeof createStoreSettingsViewState>; readonly audit: ReturnType<typeof createSettingsAuditCapability>; readonly canWrite: boolean; readonly onSelectTab: (t: StoreSettingsKind) => void; readonly onAccessFailure: (k: 'unauthenticated' | 'forbidden') => void }) {
  const { kind, scope, reader, directory, workspace, view, audit, canWrite } = p;
  const controller = useMemo(() => new StoreSettingsReadController({ scope, reader, maintenance: { workspace, directory }, onAccessFailure: p.onAccessFailure }, kind), [scope, reader, workspace, directory, kind, p.onAccessFailure]);
  useEffect(() => () => controller.dispose(), [controller]);
  const state = useSyncExternalStore(controller.list.subscribe, controller.list.getSnapshot, controller.list.getSnapshot), editor = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot, workspace.getSnapshot)[kind];
  const [detail, setDetail] = useState<ReturnType<StoreSettingsReadController['openDetail']> | null>(null), [auditOpen, setAuditOpen] = useState(false), [, redraw] = useReducer(v => v + 1, 0), [resetEpoch, bumpReset] = useReducer(v => v + 1, 0), [redacted, setRedacted] = useState(false);
  const tableRef = useRef<HTMLDivElement>(null), ui = view.tabs[kind];
  const run = useCallback((params = ui.applied) => { ui.applied = { ...params, search: params.search.trim() }; void controller.queryList(ui.applied); redraw(); }, [controller, ui]);
  useEffect(() => { void controller.queryList(ui.applied); }, [controller, ui]);
  const denied = state.phase === 'error' && isAccessHttpError(state.error);
  useEffect(() => { if (denied) setRedacted(true); else if (state.phase === 'success') setRedacted(false); }, [denied, state.phase]);
  useEffect(() => { const s = state.phase === 'success' ? state.success : null; if (s) { const m = Math.max(1, Math.ceil(s.data.total / s.parameters.pageSize)); if (s.parameters.page > m) run({ ...s.parameters, page: m }); } }, [state.phase, state.success, run]);
  const openEditor = useCallback((rec: StoreSettingsEntry | null) => { controller.closeDetail(); setDetail(null); workspace.open(kind, rec); }, [controller, workspace, kind]);
  const closeEditor = useCallback(() => { if (editor && !editor.getSnapshot().disposed && !editor.canLeave()) return; workspace.close(kind); controller.closeDetail(); setDetail(null); }, [editor, workspace, kind, controller]);
  const cur = redacted || denied ? null : state.success, data = cur?.data, applied = cur?.parameters ?? state.request?.parameters ?? ui.applied, activeQuery = state.request?.parameters ?? cur?.parameters ?? ui.applied, loading = state.phase === 'loading', rows = data?.items ?? [];
  const filterChanged = ui.draft.search.trim() !== activeQuery.search.trim() || ui.draft.status !== activeQuery.status || (kind === 'warehouses' && (ui.draft.hallId ?? null) !== (activeQuery.hallId ?? null));
  const hallChoices = useMemo(() => toDirectoryChoices(p.halls, ui.hallSelection, true), [p.halls, ui.hallSelection]);
  const handleQuery = () => { if (tableRef.current) tableRef.current.scrollTop = 0; run({ ...ui.draft, page: 1, pageSize: applied.pageSize }); };
  const handleReset = () => { ui.draft = { search: '', status: 'normal', hallId: null, page: 1, pageSize: applied.pageSize }; ui.hallSelection = null; bumpReset(); if (tableRef.current) tableRef.current.scrollTop = 0; run(ui.draft); };
  const columns: readonly UiDataColumn<StoreSettingsEntry>[] = kind === 'stores' ? [
    { key: 'name', header: '名称', render: r => <UiCellLink variant="number" disabled={loading} onClick={() => setDetail(controller.openDetail(r.id))}>{r.name}</UiCellLink> },
    { key: 'defaultCustomer', header: '默认零售客户', render: r => r.kind === 'stores' ? (r.defaultCustomer?.name ?? (r.defaultCustomer ? '名称未提供' : <span className="nj-settings-muted">—</span>)) : '' },
    { key: 'defaultWarehouse', header: '默认出库仓', render: r => r.kind === 'stores' ? (r.defaultWarehouse?.name ?? (r.defaultWarehouse ? '名称未提供' : <span className="nj-settings-muted">—</span>)) : '' },
    { key: 'status', header: '状态', render: r => <UiStatusTag tone={r.enabled ? 'success' : 'neutral'} label={r.enabled ? '正常' : '已停用'} /> },
    { key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th', className: 'nj-sticky-action-td', render: r => <UiCellLink disabled={loading} onClick={() => setDetail(controller.openDetail(r.id))}>{canWrite ? '编辑' : '查看'}</UiCellLink> },
  ] : [
    { key: 'name', header: '仓库名称', render: r => <UiCellLink variant="number" disabled={loading} onClick={() => setDetail(controller.openDetail(r.id))}>{r.name}</UiCellLink> },
    { key: 'hall', header: '所属营业厅', render: r => r.kind === 'warehouses' ? r.hall.name ?? '名称未提供' : '' },
    { key: 'status', header: '状态', render: r => <UiStatusTag tone={r.enabled ? 'success' : 'neutral'} label={r.enabled ? '正常' : '已停用'} /> },
    { key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th', className: 'nj-sticky-action-td', render: r => <UiCellLink disabled={loading} onClick={() => setDetail(controller.openDetail(r.id))}>{canWrite ? '编辑' : '查看'}</UiCellLink> },
  ];
  return (
    <UiListPage>
      <UiPageHeader
        {...(p.allowedTabs.length > 1 ? { className: 'nj-settings-header-tabbed' } : {})}
        title="营业厅与仓库"
        actions={<><UiButton disabled={!audit} onClick={() => setAuditOpen(true)}>操作记录</UiButton><UiButton type="primary" disabled={!canWrite} onClick={() => openEditor(null)}>+ 新增{LABELS[kind]}</UiButton></>}
      />
      <SettingsTabs items={p.allowedTabs.map(k => ({ key: k, label: LABELS[k], active: k === kind, onSelect: () => p.onSelectTab(k) }))} />
      <UiFilterRegion aria-label={`${LABELS[kind]}筛选`}>
        <UiFilterBar
          className="nj-settings-filter-compact"
          onQuery={handleQuery}
          onReset={handleReset}
          {...(filterChanged ? { actionHint: '筛选条件已修改，点击查询生效' } : {})}
          fields={[
            { key: 'search', label: kind === 'stores' ? '营业厅名称' : '仓库名称', render: id => <UiFilterInput id={id} aria-label={`搜索${LABELS[kind]}名称`} placeholder={`搜索${LABELS[kind]}名称`} value={ui.draft.search} onChange={search => { ui.draft = { ...ui.draft, search }; redraw(); }} onPressEnter={handleQuery} /> },
            ...(kind === 'warehouses' ? [{ key: 'hall', label: '所属营业厅', render: (id: string) => <UiSelect id={id} ariaLabel="所属营业厅" placeholder="全部营业厅" allowClear disabled={!p.allowHalls} value={ui.draft.hallId ?? ''} choices={hallChoices} onChange={v => { const hit = v ? (p.halls.find(h => h.id === v) ?? null) : null; ui.hallSelection = hit ? { id: hit.id, name: hit.name ?? '名称未提供' } : null; ui.draft = { ...ui.draft, hallId: hit?.id ?? null }; redraw(); }} /> }] : []),
            { key: 'status', label: '状态', render: id => <SettingsBinaryMultiFilter id={id} label="状态" value={ui.draft.status} onValue="normal" offValue="disabled" allValue="all" choices={STATUS_MULTI_CHOICES} allLabel="全部状态" placeholder="全部状态" resetEpoch={resetEpoch} onChange={status => { ui.draft = { ...ui.draft, status }; redraw(); }} /> },
          ]}
        />
        {!canWrite || state.phase === 'error' ? (
          <div className="nj-settings-alerts">
            {!canWrite ? <UiAlertBar tone="info" label="只读状态">当前账号仅可查看资料，保存修改未开放。</UiAlertBar> : null}
            {state.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => run(activeQuery)}>重试</UiButton>}>{readSettingsErrorMessage(state.error)}{cur ? ' 当前仍显示上一次查询结果。' : ''}</UiAlertBar> : null}
          </div>
        ) : null}
      </UiFilterRegion>
      <UiDataTable<StoreSettingsEntry> scrollRef={tableRef} ariaLabel={`${LABELS[kind]}列表`} rows={rows} columns={columns} rowKey={r => r.id} loading={loading} empty={<UiEmpty message={state.phase === 'error' ? '资料尚未读取' : `暂无符合条件的${LABELS[kind]}`} actions={ui.applied.search || ui.applied.status !== 'normal' || ui.applied.hallId ? <UiButton onClick={handleReset}>重置筛选</UiButton> : undefined} />} />
      <UiPagination total={data?.total ?? 0} current={applied.page} pageSize={applied.pageSize} pageSizes={SETTINGS_PAGE_SIZES} unit="条" onPageChange={page => { if (!loading) run({ ...applied, page }); }} onPageSizeChange={s => { if (!loading) run({ ...applied, page: 1, pageSize: toSettingsPageSize(s) }); }} />
      {editor || detail ? <StoreDrawerHost scope={scope} kind={kind} editor={editor} detail={detail} halls={p.halls} directory={directory} canWrite={canWrite} onLoaded={openEditor} onSaved={() => { if (kind === 'stores') p.onHallsChanged(); run(); }} onClose={closeEditor} /> : null}
      {audit ? <SettingsAuditDrawerV2 visible={auditOpen} scope={scope} capability={audit} defaultModule={kind === 'stores' ? 'HALL' : 'WAREHOUSE'} onAccessFailure={p.onAccessFailure} onClose={() => setAuditOpen(false)} /> : null}
    </UiListPage>
  );
}

function StoreDrawerHost(p: { readonly scope: ReturnType<V2RegisteredPageProps['session']['reads']['createScope']>; readonly kind: StoreSettingsKind; readonly editor: StoreMaintenanceController | null; readonly detail: ReturnType<StoreSettingsReadController['openDetail']> | null; readonly halls: readonly SettingsReference[]; readonly directory: ReturnType<typeof createOrganizationSettingsDirectory>; readonly canWrite: boolean; readonly onLoaded: (rec: StoreSettingsEntry) => void; readonly onSaved: () => void; readonly onClose: () => void }) {
  const { editor, detail, kind } = p;
  const loader = useDetailLoader(detail, !editor && Boolean(detail), d => d.item, p.onLoaded);
  const noSub = useCallback(() => () => {}, []);
  const state = useSyncExternalStore(editor?.subscribe ?? noSub, editor?.getSnapshot ?? (() => null), editor?.getSnapshot ?? (() => null));
  const doneRef = useRef<string | null>(null);
  useEffect(() => {
    const op = state?.write.phase === 'committed' ? state.write.result?.operationId ?? 'ok' : null;
    if (op && doneRef.current !== op) { doneRef.current = op; p.onSaved(); p.onClose(); }
    if (!editor) doneRef.current = null;
  }, [state?.write, editor, p.onSaved, p.onClose]);
  useUncertainAutoRecover(state?.write.phase ?? 'idle', state?.write.command?.requestKey, () => { void editor?.recover(); });
  const hallWarehouses = useSettingsDirectory(p.scope, kind === 'stores' && editor?.record ? p.directory : undefined, 'warehouses', editor?.record?.id ?? null);
  const hallChoices = useMemo(() => toDirectoryChoices(p.halls, state?.draft?.hall ?? null, true), [p.halls, state?.draft?.hall]);
  const warehouseChoices = useMemo(() => toDirectoryChoices(hallWarehouses, state?.draft?.warehouse ?? null, true), [hallWarehouses, state?.draft?.warehouse]);

  if (!editor) {
    return (
      <SettingsEditorDrawer visible title={`${p.canWrite ? '编辑' : '查看'}${LABELS[kind]}`} loading={loader.loading} loadingLabel={`正在读取${LABELS[kind]}资料…`} onCancel={p.onClose}>
        {loader.state.phase === 'error' ? (
          <UiAlertBar tone="danger" label="读取失败" actions={loader.state.request ? <UiButton type="text" onClick={() => void detail?.run(loader.state.request!.parameters)}>重试</UiButton> : undefined}>{readSettingsErrorMessage(loader.state.error)}</UiAlertBar>
        ) : <UiAlertBar tone="warning" label="未找到">{`找不到这条${LABELS[kind]}资料。`}</UiAlertBar>}
      </SettingsEditorDrawer>
    );
  }
  if (!state || state.disposed || !state.draft) return null;
  const d = state.draft, editing = editor.record !== null, canWrite = editor.writesEnabled, locked = editor.locked || !canWrite, submitting = state.write.phase === 'submitting' || state.write.phase === 'recovering';
  return (
    <SettingsEditorDrawer
      visible
      title={`${editing ? (canWrite ? '编辑' : '查看') : '新增'}${LABELS[kind]}`}
      statusTag={editing ? <UiStatusTag tone={d.enabled ? 'success' : 'neutral'} label={d.enabled ? '正常' : '已停用'} /> : undefined}
      dirty={state.dirty}
      onCancel={() => { if (editor.requestClose()) p.onClose(); }}
      onOk={canWrite ? () => void editor.submit() : undefined}
      okLabel="保存"
      okLoading={submitting}
      okDisabled={!canWrite || locked || (editing && !state.dirty)}
      okTitle={editing && !state.dirty ? '暂无未保存修改' : undefined}
      footerLeft={editing ? `版本 v${editor.record?.version ?? 1}` : undefined}
      alerts={<>{!canWrite ? <UiAlertBar tone="info" label="只读状态">当前账号仅可查看，保存修改未开放。</UiAlertBar> : null}{state.write.phase === 'rejected' ? <UiAlertBar tone="danger" label="保存未通过">{storeRejectionMessage(state.write.error?.code ?? '')}</UiAlertBar> : null}{state.write.phase === 'uncertain' || state.write.phase === 'recovering' ? <UiAlertBar tone="warning" label="结果待确认" actions={<UiButton type="text" loading={state.write.phase === 'recovering'} disabled={state.write.phase === 'recovering'} onClick={() => void editor.recover()}>查一下结果</UiButton>}>网络刚才抖了一下，还不确定有没有存上，正在帮你核对回执。</UiAlertBar> : null}</>}
      discardPrompt={{ visible: state.closePrompt, onKeepEditing: () => editor.keepEditing(), onDiscard: () => { if (editor.discard()) p.onClose(); } }}
    >
      <SettingsField title="名称" required error={state.errors.name}><UiFilterInput aria-label="名称" placeholder={`请输入${LABELS[kind]}名称`} value={d.name} allowClear={false} autoComplete="off" disabled={locked} onChange={name => editor.update({ name })} /></SettingsField>
      {kind === 'stores' ? <>
        <SettingsField title="默认零售客户" error={state.errors.customer}><SettingsCustomerSelect scope={p.scope} reader={p.directory} selected={d.customer} disabled={locked} onChange={customer => editor.update({ customer })} /></SettingsField>
        {editing ? <SettingsField title="默认出库仓" error={state.errors.warehouse}><UiSelect ariaLabel="默认出库仓" placeholder="请选择默认出库仓" allowClear value={d.warehouse?.id ?? ''} choices={warehouseChoices} disabled={locked} onChange={v => { const hit = v ? (hallWarehouses.find(w => w.id === v) ?? (d.warehouse?.id === v ? d.warehouse : null)) : null; editor.update({ warehouse: hit }); }} /></SettingsField> : null}
      </> : <SettingsField title="所属营业厅" required error={state.errors.hall}><UiSelect ariaLabel="所属营业厅" placeholder="请选择所属营业厅" value={d.hall?.id ?? ''} choices={hallChoices} disabled={locked} onChange={v => { const hit = v ? (p.halls.find(h => h.id === v) ?? (d.hall?.id === v ? d.hall : null)) : null; editor.update({ hall: hit }); }} /></SettingsField>}
      {editing ? <SettingsField title="使用状态" help={!d.enabled ? `停用后新单据将不能再选择此${LABELS[kind]}，历史单据不受影响。` : undefined}><UiSelect ariaLabel="使用状态" value={d.enabled ? 'true' : 'false'} choices={ENABLED_OPTS} showSearch={false} disabled={locked} onChange={v => editor.update({ enabled: v !== 'false' })} /></SettingsField> : null}
    </SettingsEditorDrawer>
  );
}
