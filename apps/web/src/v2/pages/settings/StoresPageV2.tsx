import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { createPartyHttpClient } from '../../../parties/http-client.ts';
import type { SettingsAuditTarget } from '../../../settings/audit/contracts.ts';
import type { StoreSettingsEntry, StoreSettingsKind } from '../../../settings/stores/contracts.ts';
import { StoreSettingsReadController } from '../../../settings/stores/controller.ts';
import type { SettingsReference } from '../../../settings/stores/maintenance-contracts.ts';
import { createStoreMaintenanceWorkspace, createStoreSettingsViewState, StoreMaintenanceController, storeRejectionMessage } from '../../../settings/stores/maintenance-controller.ts';
import { createOrganizationSettingsDirectory, createOrganizationStoreSettingsReader, createStoreSettingsCommandClient } from '../../../settings/stores/maintenance-http-client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiEmpty, UiFilterInput, UiFilterRegion, UiListPage, UiModal, UiPageHeader, UiPagination, UiSelect, UiStatusTag, UiSwitch, type UiDataColumn } from '../../ui/index.ts';
import { SettingsAuditDrawerV2, SettingsBinaryMultiFilter, SettingsCustomerSelect, SettingsEditorDrawer, SettingsField, SettingsInstantFilterBar, SettingsTabs, toDirectoryChoices, useDebouncedCallback, useDetailLoader, useSettingsDirectory, useSettingsDirectoryState, useSettingsNotice, useUncertainAutoRecover } from './SettingsShell.tsx';
import type { StoresRouteState } from './routes-core.ts';
import { canWriteSettings, createSettingsAuditCapability, isAccessHttpError, makeRequestKey, readSettingsErrorMessage, SETTINGS_PAGE_SIZES, shouldIgnoreRowClick, toSettingsPageSize } from './settings-shared.ts';

type StoreActionIntent = 'edit' | 'disable' | 'restore';
const LABELS: Readonly<Record<StoreSettingsKind, string>> = { stores: '营业厅', warehouses: '仓库' };
const STATUS_MULTI_CHOICES = [{ value: 'normal', label: '正常' }, { value: 'disabled', label: '已停用' }] as const;
const CASHIER_MODE_OPTS = [{ value: 'MALL', label: '商场收银' }, { value: 'SELF', label: '自收银' }] as const;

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
  const halls = useSettingsDirectory(scope, allowHalls ? directory : undefined, 'halls', null, hallEpoch, principal.hallId);
  useEffect(() => { if (tab === 'warehouses') bumpHalls(); }, [tab]);
  useEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard(() => workspace.hasUnresolvedWrite() ? { canLeave: false, blockedTitle: '资料正在同步中', blockedReason: '系统正在确认刚才的保存结果，请稍等几秒再离开。' }
      : !workspace.canLeave() ? { canLeave: false, forceDiscard: () => { const s = workspace.getSnapshot(); s.stores?.discard(); s.warehouses?.discard(); workspace.close('stores'); workspace.close('warehouses'); } } : { canLeave: true });
    return () => registerLeaveGuard(() => ({ canLeave: true }));
  }, [registerLeaveGuard, workspace]);
  const onSelectTab = useCallback((next: StoreSettingsKind) => { if (next === tab) return; const active = workspace.getSnapshot()[tab]; if (active && !active.canLeave()) { active.requestClose(); return; } view.tab = next; setTab(next); onRouteChange({ tab: next }); }, [tab, workspace, view, onRouteChange]);
  return <StoresTab key={tab} kind={tab} allowedTabs={allowedTabs} allowHalls={allowHalls} halls={halls} currentHallId={principal.hallId} onHallsChanged={bumpHalls} scope={scope} reader={reader} directory={directory} workspace={workspace} view={view} audit={audit} canWrite={writesEnabled()} onSelectTab={onSelectTab} onAccessFailure={onAccessFailure} />;
}

function StoresTab(p: { readonly kind: StoreSettingsKind; readonly allowedTabs: readonly StoreSettingsKind[]; readonly allowHalls: boolean; readonly halls: readonly SettingsReference[]; readonly currentHallId: string | null; readonly onHallsChanged: () => void; readonly scope: ReturnType<V2RegisteredPageProps['session']['reads']['createScope']>; readonly reader: ReturnType<typeof createOrganizationStoreSettingsReader>; readonly directory: ReturnType<typeof createOrganizationSettingsDirectory>; readonly workspace: ReturnType<typeof createStoreMaintenanceWorkspace>; readonly view: ReturnType<typeof createStoreSettingsViewState>; readonly audit: ReturnType<typeof createSettingsAuditCapability>; readonly canWrite: boolean; readonly onSelectTab: (t: StoreSettingsKind) => void; readonly onAccessFailure: (k: 'unauthenticated' | 'forbidden') => void }) {
  const { kind, scope, reader, directory, workspace, view, audit, canWrite } = p;
  const controller = useMemo(() => new StoreSettingsReadController({ scope, reader, maintenance: { workspace, directory }, onAccessFailure: p.onAccessFailure }, kind), [scope, reader, workspace, directory, kind, p.onAccessFailure]);
  useEffect(() => () => controller.dispose(), [controller]);
  const state = useSyncExternalStore(controller.list.subscribe, controller.list.getSnapshot, controller.list.getSnapshot), editor = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot, workspace.getSnapshot)[kind];
  const [detail, setDetail] = useState<ReturnType<StoreSettingsReadController['openDetail']> | null>(null), [intent, setIntent] = useState<StoreActionIntent>('edit');
  const [auditModal, setAuditModal] = useState<{ open: boolean; target?: SettingsAuditTarget; label?: string }>({ open: false });
  const { notice, showNotice, clearNotice } = useSettingsNotice();
  const [, redraw] = useReducer(v => v + 1, 0), [resetEpoch, bumpReset] = useReducer(v => v + 1, 0), [redacted, setRedacted] = useState(false);
  const tableRef = useRef<HTMLDivElement>(null), ui = view.tabs[kind];
  const run = useCallback((params = ui.applied) => { ui.applied = { ...params, search: params.search.trim() }; void controller.queryList(ui.applied); redraw(); }, [controller, ui]);
  useEffect(() => { ui.draft = { ...ui.applied }; void controller.queryList(ui.applied); redraw(); }, [controller, ui]);
  const denied = state.phase === 'error' && isAccessHttpError(state.error);
  useEffect(() => { if (denied) setRedacted(true); else if (state.phase === 'success') setRedacted(false); }, [denied, state.phase]);
  useEffect(() => { const s = state.phase === 'success' ? state.success : null; if (s) { const m = Math.max(1, Math.ceil(s.data.total / s.parameters.pageSize)); if (s.parameters.page > m) run({ ...s.parameters, page: m }); } }, [state.phase, state.success, run]);
  const openEditor = useCallback((rec: StoreSettingsEntry | null) => { controller.closeDetail(); setDetail(null); workspace.open(kind, rec); }, [controller, workspace, kind]);
  const closeEditor = useCallback(() => { if (editor && !editor.getSnapshot().disposed && !editor.canLeave()) return; workspace.close(kind); controller.closeDetail(); setDetail(null); setIntent('edit'); }, [editor, workspace, kind, controller]);
  const openTarget = useCallback((id: string | null, nextIntent: StoreActionIntent = 'edit') => {
    if (!id && !canWrite) return;
    if (nextIntent !== 'edit' && !canWrite) return;
    setIntent(nextIntent);
    if (id) setDetail(controller.openDetail(id));
    else openEditor(null);
  }, [canWrite, controller, openEditor]);
  const cur = redacted || denied ? null : state.success, data = cur?.data, activeQuery = state.request?.parameters ?? cur?.parameters ?? ui.applied, applied = activeQuery, loading = state.phase === 'loading', rows = data?.items ?? [];
  const searchDebounce = useDebouncedCallback((nextSearch: string) => {
    if (tableRef.current) tableRef.current.scrollTop = 0;
    run({ ...ui.draft, search: nextSearch, page: 1, pageSize: ui.applied.pageSize });
  }, 250);
  const hallChoices = useMemo(() => toDirectoryChoices(p.halls, ui.hallSelection, true, p.currentHallId), [p.halls, ui.hallSelection, p.currentHallId]);
  const applyInstant = (patch: Partial<typeof ui.draft>) => {
    searchDebounce.cancel();
    ui.draft = { ...ui.draft, ...patch };
    if (tableRef.current) tableRef.current.scrollTop = 0;
    run({ ...ui.draft, page: 1, pageSize: ui.applied.pageSize });
  };
  const handleReset = () => {
    searchDebounce.cancel();
    ui.draft = { search: '', status: 'normal', hallId: null, page: 1, pageSize: ui.applied.pageSize };
    ui.hallSelection = null;
    bumpReset();
    if (tableRef.current) tableRef.current.scrollTop = 0;
    run(ui.draft);
  };
  const hasActiveFilter = Boolean(ui.draft.search.trim() || ui.draft.status !== 'normal' || (kind === 'warehouses' && ui.draft.hallId));
  const auditMod = kind === 'stores' ? 'HALL' as const : 'WAREHOUSE' as const;
  const renderActions = (r: StoreSettingsEntry) => (
    <div className="nj-settings-row-actions">
      <UiCellLink disabled={loading} onClick={() => openTarget(r.id, 'edit')}>{canWrite ? '编辑' : '查看'}</UiCellLink>
      {canWrite ? (r.enabled ? <UiButton type="text" status="danger" className="nj-cell-link nj-cell-action" disabled={loading} onClick={() => openTarget(r.id, 'disable')}>停用</UiButton> : <UiCellLink disabled={loading} onClick={() => openTarget(r.id, 'restore')}>恢复</UiCellLink>) : null}
    </div>
  );
  const columns: readonly UiDataColumn<StoreSettingsEntry>[] = kind === 'stores' ? [
    { key: 'name', header: '名称', render: r => <span className="nj-settings-strong">{r.name}</span> },
    { key: 'defaultCustomer', header: '默认零售客户', render: r => r.kind === 'stores' ? (r.defaultCustomer?.name ?? (r.defaultCustomer ? '名称未提供' : <span className="nj-settings-muted">—</span>)) : '' },
    { key: 'defaultWarehouse', header: '默认出库仓', render: r => r.kind === 'stores' ? (r.defaultWarehouse?.name ?? (r.defaultWarehouse ? '名称未提供' : <span className="nj-settings-muted">—</span>)) : '' },
    { key: 'cashierMode', header: '收银模式', render: r => r.kind === 'stores' ? (r.cashierMode === 'SELF' ? '自收银' : '商场收银') : '' },
    { key: 'allowNegativeStock', header: '调拨负库存', render: r => r.kind === 'stores' ? <UiStatusTag tone={r.allowNegativeStock ? 'warning' : 'neutral'} label={r.allowNegativeStock ? '允许' : '不允许'} /> : '' },
    { key: 'status', header: '状态', render: r => <UiStatusTag tone={r.enabled ? 'success' : 'neutral'} label={r.enabled ? '正常' : '已停用'} /> },
    { key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th nj-settings-sticky-wide', className: 'nj-sticky-action-td nj-settings-sticky-wide', render: renderActions },
  ] : [
    { key: 'name', header: '仓库名称', render: r => <span className="nj-settings-strong">{r.name}</span> },
    { key: 'hall', header: '所属营业厅', render: r => r.kind === 'warehouses' ? r.hall.name ?? '名称未提供' : '' },
    { key: 'status', header: '状态', render: r => <UiStatusTag tone={r.enabled ? 'success' : 'neutral'} label={r.enabled ? '正常' : '已停用'} /> },
    { key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th nj-settings-sticky-wide', className: 'nj-sticky-action-td nj-settings-sticky-wide', render: renderActions },
  ];
  return (
    <UiListPage>
      <UiPageHeader
        {...(p.allowedTabs.length > 1 ? { className: 'nj-settings-header-tabbed' } : {})}
        title="营业厅与仓库"
        actions={<><UiButton disabled={!audit} onClick={() => setAuditModal({ open: true })}>操作记录</UiButton><UiButton type="primary" disabled={!canWrite} onClick={() => openTarget(null, 'edit')}>+ 新增{LABELS[kind]}</UiButton></>}
      />
      <SettingsTabs items={p.allowedTabs.map(k => ({ key: k, label: LABELS[k], active: k === kind, onSelect: () => p.onSelectTab(k) }))} />
      <UiFilterRegion aria-label={`${LABELS[kind]}筛选`}>
        <SettingsInstantFilterBar
          compact
          hasActiveFilter={hasActiveFilter}
          onReset={handleReset}
          fields={[
            {
              key: 'search', label: kind === 'stores' ? '营业厅名称' : '仓库名称',
              render: id => (
                <UiFilterInput
                  id={id} aria-label={`搜索${LABELS[kind]}名称`} placeholder={`搜索${LABELS[kind]}名称`}
                  value={ui.draft.search}
                  onChange={search => {
                    const prevTrim = ui.draft.search.trim();
                    ui.draft = { ...ui.draft, search };
                    redraw();
                    if (!search.trim() && prevTrim) searchDebounce.flush('');
                    else if (search.trim() !== prevTrim) searchDebounce.schedule(search);
                  }}
                  onPressEnter={() => searchDebounce.flush(ui.draft.search)}
                />
              ),
            },
            ...(kind === 'warehouses' ? [{
              key: 'hall', label: '所属营业厅',
              render: (id: string) => (
                <UiSelect
                  id={id} ariaLabel="所属营业厅" placeholder="全部营业厅" allowClear disabled={!p.allowHalls}
                  value={ui.draft.hallId ?? ''} choices={hallChoices}
                  onChange={v => {
                    const hit = v ? (p.halls.find(h => h.id === v) ?? null) : null;
                    ui.hallSelection = hit ? { id: hit.id, name: hit.name ?? '名称未提供' } : null;
                    applyInstant({ hallId: hit?.id ?? null });
                  }}
                />
              ),
            }] : []),
            {
              key: 'status', label: '状态',
              render: id => (
                <SettingsBinaryMultiFilter
                  id={id} label="状态" value={ui.draft.status} onValue="normal" offValue="disabled" allValue="all"
                  choices={STATUS_MULTI_CHOICES} allLabel="全部状态" placeholder="全部状态" resetEpoch={resetEpoch}
                  onChange={status => applyInstant({ status })}
                />
              ),
            },
          ]}
        />
        {!canWrite || notice || state.phase === 'error' ? (
          <div className="nj-settings-alerts">
            {!canWrite ? <UiAlertBar tone="info" label="只读状态">当前账号仅可查看资料，保存修改未开放。</UiAlertBar> : null}
            {notice ? <UiAlertBar tone="success" label="操作完成" onClose={clearNotice}>{notice}</UiAlertBar> : null}
            {state.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => run(activeQuery)}>重试</UiButton>}>{readSettingsErrorMessage(state.error)}{cur ? ' 当前仍显示上一次查询结果。' : ''}</UiAlertBar> : null}
          </div>
        ) : null}
      </UiFilterRegion>
      <UiDataTable<StoreSettingsEntry>
        scrollRef={tableRef} ariaLabel={`${LABELS[kind]}列表`} rows={rows} columns={columns} rowKey={r => r.id} loading={loading}
        onRowClick={r => { if (!loading && !shouldIgnoreRowClick()) openTarget(r.id, 'edit'); }}
        empty={<UiEmpty message={state.phase === 'error' ? '资料尚未读取' : `暂无符合条件的${LABELS[kind]}`} actions={ui.applied.search || ui.applied.status !== 'normal' || ui.applied.hallId ? <UiButton onClick={handleReset}>重置筛选</UiButton> : undefined} />}
      />
      <UiPagination total={data?.total ?? 0} current={applied.page} pageSize={applied.pageSize} pageSizes={SETTINGS_PAGE_SIZES} unit="条" onPageChange={page => { if (!loading) run({ ...applied, page }); }} onPageSizeChange={s => { if (!loading) run({ ...applied, page: 1, pageSize: toSettingsPageSize(s) }); }} />
      {editor || detail ? (
        <StoreDrawerHost
          scope={scope} kind={kind} intent={intent} editor={editor} detail={detail} halls={p.halls} currentHallId={p.currentHallId} directory={directory} canWrite={canWrite}
          canViewAudit={Boolean(audit && audit.allowedModules.includes(auditMod))}
          onOpenRecordAudit={rec => setAuditModal({ open: true, target: { module: auditMod, objectId: rec.id }, label: rec.name })}
          onLoaded={openEditor}
          onRefreshList={() => run()}
          onSaved={msg => { if (kind === 'stores') p.onHallsChanged(); showNotice(msg); run(); }}
          onClose={closeEditor}
        />
      ) : null}
      {audit ? (
        <SettingsAuditDrawerV2
          visible={auditModal.open} scope={scope} capability={audit} defaultModule={auditMod}
          target={auditModal.target} targetLabel={auditModal.label}
          onAccessFailure={p.onAccessFailure} onClose={() => setAuditModal({ open: false })}
        />
      ) : null}
    </UiListPage>
  );
}

function StoreDrawerHost(p: { readonly scope: ReturnType<V2RegisteredPageProps['session']['reads']['createScope']>; readonly kind: StoreSettingsKind; readonly intent: StoreActionIntent; readonly editor: StoreMaintenanceController | null; readonly detail: ReturnType<StoreSettingsReadController['openDetail']> | null; readonly halls: readonly SettingsReference[]; readonly currentHallId: string | null; readonly directory: ReturnType<typeof createOrganizationSettingsDirectory>; readonly canWrite: boolean; readonly canViewAudit: boolean; readonly onOpenRecordAudit: (rec: StoreSettingsEntry) => void; readonly onLoaded: (rec: StoreSettingsEntry) => void; readonly onRefreshList: () => void; readonly onSaved: (message: string) => void; readonly onClose: () => void }) {
  const { editor, detail, kind, intent } = p;
  const loader = useDetailLoader(detail, !editor && Boolean(detail), d => d.item, p.onLoaded);
  const noSub = useCallback(() => () => {}, []);
  const state = useSyncExternalStore(editor?.subscribe ?? noSub, editor?.getSnapshot ?? (() => null), editor?.getSnapshot ?? (() => null));
  const doneRef = useRef<string | null>(null);
  useEffect(() => {
    const op = state?.write.phase === 'committed' ? state.write.result?.operationId ?? 'ok' : null;
    if (op && doneRef.current !== op) {
      doneRef.current = op;
      const name = state?.draft?.name.trim() || editor?.record?.name || LABELS[kind];
      const msg = intent === 'disable' ? `已停用${LABELS[kind]}「${name}」。`
        : intent === 'restore' ? `已恢复${LABELS[kind]}「${name}」。`
        : editor?.record ? `已保存${LABELS[kind]}「${name}」的修改。` : `已新增${LABELS[kind]}「${name}」。`;
      p.onSaved(msg);
      p.onClose();
    }
    if (!editor) doneRef.current = null;
  }, [state?.write, state?.draft, editor, intent, kind, p.onSaved, p.onClose]);
  useUncertainAutoRecover(state?.write.phase ?? 'idle', state?.write.command?.requestKey, () => { void editor?.recover(); });
  const hallWarehouses = useSettingsDirectoryState(p.scope, kind === 'stores' && editor?.record && intent === 'edit' ? p.directory : undefined, 'warehouses', editor?.record?.id ?? null);
  const hallChoices = useMemo(() => toDirectoryChoices(p.halls, state?.draft?.hall ?? null, true, p.currentHallId), [p.halls, state?.draft?.hall, p.currentHallId]);
  const warehouseChoices = useMemo(() => toDirectoryChoices(hallWarehouses.items, state?.draft?.warehouse ?? null, true, p.currentHallId), [hallWarehouses.items, state?.draft?.warehouse, p.currentHallId]);

  if (intent !== 'edit') {
    const isDisable = intent === 'disable';
    const title = isDisable ? `要停用这个${LABELS[kind]}吗？` : `要恢复这个${LABELS[kind]}吗？`;
    if (!editor) {
      return (
        <UiModal visible title={title} width={440} onCancel={p.onClose} footer={<UiButton onClick={p.onClose}>关闭</UiButton>}>
          {loader.loading ? <span className="nj-settings-field-help">{`正在读取${LABELS[kind]}资料…`}</span>
            : loader.state.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={loader.state.request ? <UiButton type="text" onClick={() => void detail?.run(loader.state.request!.parameters)}>重试</UiButton> : undefined}>{readSettingsErrorMessage(loader.state.error)}</UiAlertBar>
            : <UiAlertBar tone="warning" label="未找到">{`找不到这条${LABELS[kind]}资料。`}</UiAlertBar>}
        </UiModal>
      );
    }
    if (!state || state.disposed || !state.draft || !editor.record) return null;
    const submitting = state.write.phase === 'submitting' || state.write.phase === 'recovering', locked = editor.locked || !editor.writesEnabled, alreadyTarget = editor.record.enabled === !isDisable;
    const cancelToggle = () => { if (!editor.hasUnresolvedWrite) { editor.discard(); p.onClose(); } };
    return (
      <UiModal
        visible title={title} width={440} maskClosable={!submitting} onCancel={cancelToggle}
        footer={
          alreadyTarget ? (
            <UiButton type="primary" onClick={() => { p.onRefreshList(); cancelToggle(); }}>刷新列表并关闭</UiButton>
          ) : (
            <>
              <UiButton disabled={submitting} onClick={cancelToggle}>取消</UiButton>
              <UiButton type="primary" status={isDisable ? 'danger' : 'default'} loading={submitting} disabled={locked} onClick={() => { editor.update({ enabled: !isDisable }); void editor.submit(); }}>
                {isDisable ? '确认停用' : '确认恢复'}
              </UiButton>
            </>
          )
        }
      >
        <div className="td-modal-stack">
          {alreadyTarget ? (
            <UiAlertBar tone="info" label="状态已更新">{`「${editor.record.name}」当前已经是${isDisable ? '已停用' : '正常'}状态，无需重复操作。`}</UiAlertBar>
          ) : (
            <p className="nj-settings-modal-copy">{isDisable ? `停用「${editor.record.name}」后，新单据将不能再选择此${LABELS[kind]}，历史单据不受影响。` : `恢复「${editor.record.name}」后，新单据可以重新选择此${LABELS[kind]}。`}</p>
          )}
          {state.write.phase === 'rejected' ? <UiAlertBar tone="danger" label="操作未通过">{storeRejectionMessage(state.write.error?.code ?? '')}</UiAlertBar> : null}
          {state.write.phase === 'uncertain' || state.write.phase === 'recovering' ? <UiAlertBar tone="warning" label="结果待确认" actions={<UiButton type="text" loading={state.write.phase === 'recovering'} disabled={state.write.phase === 'recovering'} onClick={() => void editor.recover()}>查一下结果</UiButton>}>{state.write.phase === 'recovering' ? '网络响应较慢，正在自动核对是否已保存…' : '网络响应较慢，暂未确认是否已保存；请点「查一下结果」核实，避免重复提交。'}</UiAlertBar> : null}
        </div>
      </UiModal>
    );
  }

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
  const d = state.draft, rec = editor.record, editing = rec !== null, canWrite = editor.writesEnabled, locked = editor.locked || !canWrite, submitting = state.write.phase === 'submitting' || state.write.phase === 'recovering';
  return (
    <SettingsEditorDrawer
      visible
      title={`${editing ? (canWrite ? '编辑' : '查看') : '新增'}${LABELS[kind]}`}
      statusTag={editing ? <UiStatusTag tone={rec.enabled ? 'success' : 'neutral'} label={rec.enabled ? '正常' : '已停用'} /> : undefined}
      dirty={state.dirty}
      autoFocusFirst={!editing}
      onViewAudit={editing && p.canViewAudit ? () => p.onOpenRecordAudit(rec) : undefined}
      onCancel={() => { if (editor.requestClose()) p.onClose(); }}
      onOk={canWrite ? () => void editor.submit() : undefined}
      okLabel="保存"
      okLoading={submitting}
      okDisabled={!canWrite || locked || (editing && !state.dirty)}
      okTitle={editing && !state.dirty ? '暂无未保存修改' : undefined}
      alerts={<>{!canWrite ? <UiAlertBar tone="info" label="只读状态">当前账号仅可查看，保存修改未开放。</UiAlertBar> : null}{state.write.phase === 'rejected' ? <UiAlertBar tone="danger" label="保存未通过">{storeRejectionMessage(state.write.error?.code ?? '')}</UiAlertBar> : null}{state.write.phase === 'uncertain' || state.write.phase === 'recovering' ? <UiAlertBar tone="warning" label="结果待确认" actions={<UiButton type="text" loading={state.write.phase === 'recovering'} disabled={state.write.phase === 'recovering'} onClick={() => void editor.recover()}>查一下结果</UiButton>}>{state.write.phase === 'recovering' ? '网络响应较慢，正在自动核对是否已保存…' : '网络响应较慢，暂未确认是否已保存；请点「查一下结果」核实，避免重复提交。'}</UiAlertBar> : null}</>}
      discardPrompt={{ visible: state.closePrompt, onKeepEditing: () => editor.keepEditing(), onDiscard: () => { if (editor.discard()) p.onClose(); } }}
    >
      <SettingsField title="名称" required error={state.errors.name}><UiFilterInput aria-label="名称" placeholder={`请输入${LABELS[kind]}名称`} value={d.name} autoComplete="off" disabled={locked} onChange={name => editor.update({ name })} /></SettingsField>
      {kind === 'stores' ? <>
        <SettingsField title="默认零售客户" error={state.errors.customer}><SettingsCustomerSelect scope={p.scope} reader={p.directory} selected={d.customer} disabled={locked} onChange={customer => editor.update({ customer })} /></SettingsField>
        {editing ? <SettingsField title="默认出库仓" error={state.errors.warehouse} help={hallWarehouses.loaded && !hallWarehouses.loading && !hallWarehouses.error && hallWarehouses.items.length === 0 && !d.warehouse ? '该营业厅暂未建立仓库，可先到「仓库」标签下新建并归属到此营业厅。' : undefined}><UiSelect ariaLabel="默认出库仓" placeholder={hallWarehouses.loading ? '正在加载本厅仓库…' : '请选择默认出库仓'} allowClear value={d.warehouse?.id ?? ''} choices={warehouseChoices} disabled={locked} onChange={v => { const hit = v ? (hallWarehouses.items.find(w => w.id === v) ?? (d.warehouse?.id === v ? d.warehouse : null)) : null; editor.update({ warehouse: hit }); }} /></SettingsField> : null}
        <SettingsField title="收银模式" help="商场收银厅仅限营业员使用本厅商场收银台；自收银厅开放兴业银行收款码。"><UiSelect ariaLabel="收银模式" value={d.cashierMode} choices={CASHIER_MODE_OPTS} showSearch={false} disabled={locked} onChange={v => editor.update({ cashierMode: v === 'SELF' ? 'SELF' : 'MALL' })} /></SettingsField>
        <SettingsField title="调拨允许负库存" help="控制本厅仓库调拨调出遇到库存不足时是否允许审核（关闭拦截，开启弹二次确认）。销货单负库存由仓库、财务或管理员二次确认放行。">
          <UiSwitch
            ariaLabel="调拨允许负库存"
            checked={d.allowNegativeStock}
            disabled={locked}
            label={d.allowNegativeStock ? '允许调拨负库存审核' : '不允许（默认）'}
            onChange={allowNegativeStock => editor.update({ allowNegativeStock })}
          />
        </SettingsField>
      </> : <SettingsField title="所属营业厅" required error={state.errors.hall}><UiSelect ariaLabel="所属营业厅" placeholder="请选择所属营业厅" value={d.hall?.id ?? ''} choices={hallChoices} disabled={locked} onChange={v => { const hit = v ? (p.halls.find(h => h.id === v) ?? (d.hall?.id === v ? d.hall : null)) : null; editor.update({ hall: hit }); }} /></SettingsField>}
    </SettingsEditorDrawer>
  );
}
