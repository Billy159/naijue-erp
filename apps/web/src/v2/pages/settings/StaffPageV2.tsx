import { useSettingsList } from '../../app/list-swr.ts';
import { useReactivation } from '../../app/use-reactivation.ts';
import { copyStaffText } from './staff-copy.ts';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { LatestQuery, type QuerySnapshot } from '../../../loading/latest-query.ts';
import type { SettingsAuditTarget } from '../../../settings/audit/contracts.ts';
import type { SettingsReference } from '../../../settings/stores/maintenance-contracts.ts';
import { createOrganizationSettingsDirectory } from '../../../settings/stores/maintenance-http-client.ts';
import { initialStaffSettingsQuery, type StaffSettingsPage, type StaffSettingsQuery, type StaffSettingsRecord } from '../../../staff-settings/contracts.ts';
import { createStaffSettingsViewState, createStaffSettingsWorkspace, staffRejectionMessage, StaffSettingsController, type StaffEditorIntent } from '../../../staff-settings/controller.ts';
import { createStaffSettingsCommandClient, createStaffSettingsHttpReader } from '../../../staff-settings/http-client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiCheckbox, UiDataTable, UiDescriptions, UiEmpty, UiFilterInput, UiFilterRegion, UiListPage, UiModal, UiPageHeader, UiPagination, UiSelect, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { SettingsAuditDrawerV2, SettingsBinaryMultiFilter, SettingsEditorDrawer, SettingsField, SettingsInstantFilterBar, toDirectoryChoices, useDebouncedCallback, useDetailLoader, useSettingsDirectory, useSettingsNotice, useUncertainAutoRecover } from './SettingsShell.tsx';
import type { StaffRouteState } from './routes-core.ts';
import { buildRolePermissionPreview, canWriteSettings, createSettingsAuditCapability, isAccessHttpError, makeRequestKey, readSettingsErrorMessage, SETTINGS_PAGE_SIZES, SETTINGS_ROLES, shouldIgnoreRowClick, toSettingsPageSize } from './settings-shared.ts';
const ROLE_FILTER_OPTS = SETTINGS_ROLES.map(r => ({ value: r.value, label: r.label }));
const LOGIN_MULTI_CHOICES = [{ value: 'open', label: '已开通' }, { value: 'closed', label: '已关闭' }] as const;
const LOGIN_ENABLED_OPTS = [{ value: 'true', label: '已开通' }, { value: 'false', label: '已关闭' }] as const;
const EMP_MULTI_CHOICES = [{ value: '在职', label: '在职员工' }, { value: '离职', label: '离职员工' }] as const;
const IDLE = Object.freeze({ phase: 'idle' as const, request: null, success: null, error: null }), NO_SUB = () => () => {};
type Queries = { list: LatestQuery<StaffSettingsQuery, StaffSettingsPage>; detail: LatestQuery<{ id: string }, StaffSettingsRecord | null> };
export function StaffPageV2({ active, session, principal, registerLeaveGuard }: V2RegisteredPageProps<StaffRouteState>) {
  const scope = useMemo(() => session.reads.createScope(`v2-settings-staff:${principal.accountId}`), [session, principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);
  const onAccessFailure = useCallback((k: 'unauthenticated' | 'forbidden') => session.onAccessFailure({ kind: k }), [session]);
  const writesEnabled = useCallback(() => canWriteSettings(principal, 'staff'), [principal]), canWrite = writesEnabled();
  const reader = useMemo(() => createStaffSettingsHttpReader(session.http), [session.http]), directory = useMemo(() => createOrganizationSettingsDirectory({ scope, http: session.http }), [scope, session.http]);
  const workspace = useMemo(() => createStaffSettingsWorkspace({ scope, roles: SETTINGS_ROLES, reader, client: createStaffSettingsCommandClient(session.http), newRequestKey: makeRequestKey, writesEnabled, onAccessFailure }), [scope, reader, session.http, writesEnabled, onAccessFailure]);
  useEffect(() => () => workspace.dispose(), [workspace]);
  const audit = useMemo(() => createSettingsAuditCapability(session, principal, () => workspace.hasUnresolvedWrite()), [session, principal, workspace]);
  const halls = useSettingsDirectory(scope, directory, 'halls', null, 0, principal.hallId);
  useEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard(() => workspace.hasUnresolvedWrite() ? { canLeave: false, blockedTitle: '员工资料正在同步中', blockedReason: '系统正在确认刚才的保存结果，请稍等几秒再离开。' }
      : !workspace.canLeave() ? { canLeave: false, forceDiscard: () => { workspace.getSnapshot()?.discard(); workspace.close(); } } : { canLeave: true });
    return () => registerLeaveGuard(() => ({ canLeave: true }));
  }, [registerLeaveGuard, workspace]);
  const [view] = useState(() => workspace.getViewState() ?? createStaffSettingsViewState()), [binding, setBinding] = useState<{ scope: typeof scope; queries: Queries } | null>(null);
  useEffect(() => { if (!scope.active) return; const queries: Queries = { list: new LatestQuery({ scope, execute: r => reader.readList(r) }), detail: new LatestQuery({ scope, execute: r => reader.readDetail(r) }) }; setBinding({ scope, queries }); void queries.list.run(view.executed); return () => { queries.list.dispose(); queries.detail.dispose(); }; }, [scope, reader, view]);
  const queries = binding?.scope === scope ? binding.queries : null;
  const list = useSyncExternalStore<QuerySnapshot<StaffSettingsQuery, StaffSettingsPage>>(queries?.list.subscribe ?? NO_SUB, queries?.list.getSnapshot ?? (() => IDLE), queries?.list.getSnapshot ?? (() => IDLE));
  const detail = useSyncExternalStore<QuerySnapshot<{ id: string }, StaffSettingsRecord | null>>(queries?.detail.subscribe ?? NO_SUB, queries?.detail.getSnapshot ?? (() => IDLE), queries?.detail.getSnapshot ?? (() => IDLE));
  const editor = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot, workspace.getSnapshot), edState = useSyncExternalStore(editor?.subscribe ?? NO_SUB, editor?.getSnapshot ?? (() => null), editor?.getSnapshot ?? (() => null));
  const [selected, setSelected] = useState<{ id: string; intent: StaffEditorIntent } | null>(null);
  const [auditModal, setAuditModal] = useState<{ open: boolean; target?: SettingsAuditTarget; label?: string }>({ open: false });
  const { notice, showNotice, clearNotice } = useSettingsNotice();
  const [copiedKey, setCopiedKey] = useState<string | null>(null), [redacted, setRedacted] = useState(false), [, redraw] = useReducer(v => v + 1, 0), [resetEpoch, bumpReset] = useReducer(v => v + 1, 0), tableRef = useRef<HTMLDivElement>(null), lastOp = useRef<string | null>(null);
  const denied = list.phase === 'error' && isAccessHttpError(list.error);
  useEffect(() => { if (denied) setRedacted(true); else if (list.phase === 'success') setRedacted(false); }, [denied, list.phase]);
  useEffect(() => { const err = list.error ?? detail.error; if (isAccessHttpError(err)) { if (err.kind === 'forbidden' && workspace.hasUnresolvedWrite()) return; if (err.kind === 'unauthenticated') workspace.dispose(); scope.dispose(); onAccessFailure(err.kind); } }, [list.error, detail.error, workspace, scope, onAccessFailure]);
  useReactivation(active, () => void queries?.list.run(view.executed));
  const run = useCallback((q: StaffSettingsQuery) => { view.executed = { ...q, search: q.search.trim() }; void queries?.list.run(view.executed); redraw(); }, [view, queries]);
  useEffect(() => { const c = list.phase === 'success' ? list.success : null; if (c) { const m = Math.max(1, Math.ceil(c.data.total / c.parameters.pageSize)); if (c.parameters.page > m) run({ ...c.parameters, page: m }); } }, [list.phase, list.success, run]);
  useEffect(() => {
    const r = edState?.write.phase === 'committed' ? edState.write.result : null;
    if (r && lastOp.current !== r.operationId) {
      lastOp.current = r.operationId;
      const name = edState?.draft?.name.trim() || editor?.record?.name || '员工';
      const msg = editor?.intent === 'LEAVE' ? `已为「${name}」办理离职。`
        : editor?.intent === 'REINSTATE' ? `已恢复「${name}」在职。`
        : editor?.record ? `已保存员工「${name}」的修改。` : `已新增员工「${name}」。`;
      showNotice(msg);
      run(view.executed);
    }
  }, [edState?.write, edState?.draft, editor, run, view, showNotice]);
  const closeEditor = useCallback(() => { if (!workspace.close()) return; setSelected(null); queries?.detail.cancel(); }, [workspace, queries]);
  const onLoaded = useCallback((rec: StaffSettingsRecord) => { workspace.open(rec, selected?.intent ?? 'edit'); setSelected(null); queries?.detail.cancel(); }, [selected, workspace, queries]);
  const openTarget = (id: string | null, intent: StaffEditorIntent = 'edit') => { if (!id && !canWrite) return; if (intent !== 'edit' && !canWrite) return; if (id) { setSelected({ id, intent }); void queries?.detail.run({ id }); } else workspace.open(null); };
  const copyCell = (r: StaffSettingsRecord, field: 'name' | 'loginName' | 'loginPassword', text: string, label: string) => {
    const key = `${r.id}:${field}`, copied = copiedKey === key;
    return <span className="nj-settings-copy-cell"><span>{text}</span><button type="button" className={`nj-settings-copy-button${copied ? ' is-copied' : ''}`} title={copied ? '已复制' : label} aria-label={copied ? '已复制' : label}
      onClick={event => { event.stopPropagation(); void copyStaffText(text).then(() => { setCopiedKey(key); setTimeout(() => setCopiedKey(value => value === key ? null : value), 1600); }).catch(() => {}); }}>
      {copied ? <span aria-hidden="true">✓</span> : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></svg>}
    </button></span>;
  };
  const hallChoices = useMemo(() => toDirectoryChoices(halls, view.hall, true, principal.hallId), [halls, view.hall, principal.hallId]);
  const cur = redacted || denied ? null : list.success, applied = list.request?.parameters ?? cur?.parameters ?? view.executed, loading = list.phase === 'loading', draft = view.draft;
  const data = useSettingsList('staff', scope, '', list, applied, redacted || denied), rows = data?.items ?? [];
  const searchDebounce = useDebouncedCallback((nextSearch: string) => {
    if (tableRef.current) tableRef.current.scrollTop = 0;
    run({ ...view.draft, search: nextSearch, page: 1, pageSize: view.executed.pageSize });
  }, 250);
  if (!scope.active || list.phase === 'disposed') return null;
  const applyInstant = (patch: Partial<StaffSettingsQuery>) => {
    searchDebounce.cancel();
    view.draft = { ...view.draft, ...patch };
    if (tableRef.current) tableRef.current.scrollTop = 0;
    run({ ...view.draft, page: 1, pageSize: view.executed.pageSize });
  };
  const handleReset = () => {
    searchDebounce.cancel();
    view.draft = { ...initialStaffSettingsQuery, pageSize: view.executed.pageSize };
    view.hall = null;
    bumpReset();
    if (tableRef.current) tableRef.current.scrollTop = 0;
    run(view.draft);
  };
  const hasActiveFilter = Boolean(draft.search.trim() || draft.role || draft.hallId || draft.employmentStatus !== '在职' || draft.loginStatus);
  const columns: readonly UiDataColumn<StaffSettingsRecord>[] = [
    { key: 'name', header: '姓名', render: r => <span className="nj-settings-strong">{copyCell(r, 'name', r.name, '复制姓名')}</span> },
    { key: 'loginName', header: '登录账号', className: 'nj-tabular', render: r => r.account ? copyCell(r, 'loginName', r.account.loginName, '复制登录账号') : <span className="nj-settings-muted">未开通</span> },
    { key: 'loginPassword', header: '登录密码', render: r => r.account === null ? <span className="nj-settings-muted">—</span> : !r.account.loginPassword ? <span className="nj-settings-muted">未记录</span> : <span className="nj-settings-mono">{copyCell(r, 'loginPassword', r.account.loginPassword, '复制登录密码')}</span> },
    { key: 'roles', header: '角色', render: r => { const ls = r.roles?.length ? r.roles : (r.role ? [r.role] : []); return ls.length ? ls.map(v => SETTINGS_ROLES.find(x => x.value === v)?.label ?? '未配置').join(' / ') : <span className="nj-settings-muted">未配置</span>; } },
    { key: 'hall', header: '所属营业厅', render: r => r.hall ? (r.hall.name ?? '名称未提供') : <span className="nj-settings-muted">—</span> },
    { key: 'employmentStatus', header: '员工状态', render: r => <UiStatusTag tone={r.employmentStatus === '在职' ? 'success' : 'neutral'} label={r.employmentStatus} /> },
    { key: 'loginEnabled', header: '登录权限', render: r => <UiStatusTag tone={r.account?.loginEnabled ? 'success' : 'neutral'} label={r.account === null ? '未开通' : r.account.loginEnabled ? '已开通' : '已关闭'} /> },
    { key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th nj-settings-sticky-staff', className: 'nj-sticky-action-td nj-settings-sticky-staff', render: r => <div className="nj-settings-row-actions"><UiCellLink disabled={loading} onClick={() => openTarget(r.id, 'edit')}>{canWrite ? '编辑' : '查看'}</UiCellLink>{canWrite ? (r.employmentStatus === '离职' ? <UiCellLink disabled={loading} onClick={() => openTarget(r.id, 'REINSTATE')}>恢复在职</UiCellLink> : <UiButton type="text" status="danger" className="nj-cell-link nj-cell-action" disabled={loading} onClick={() => openTarget(r.id, 'LEAVE')}>办理离职</UiButton>) : null}</div> },
  ];
  return (
    <UiListPage>
      <UiPageHeader title="员工与账号" actions={<><UiButton disabled={!audit} onClick={() => setAuditModal({ open: true })}>操作记录</UiButton><UiButton type="primary" disabled={!canWrite} onClick={() => openTarget(null)}>+ 新增员工</UiButton></>} />
      <UiFilterRegion aria-label="员工与账号筛选">
        <SettingsInstantFilterBar
          hasActiveFilter={hasActiveFilter}
          onReset={handleReset}
          fields={[
            {
              key: 'search', label: '姓名 / 账号',
              render: id => (
                <UiFilterInput
                  id={id} aria-label="搜索姓名或登录账号" placeholder="搜索姓名或登录账号"
                  value={draft.search}
                  onChange={search => {
                    const prevTrim = draft.search.trim();
                    view.draft = { ...view.draft, search };
                    redraw();
                    if (!search.trim() && prevTrim) searchDebounce.flush('');
                    else if (search.trim() !== prevTrim) searchDebounce.schedule(search);
                  }}
                  onPressEnter={() => searchDebounce.flush(draft.search)}
                />
              ),
            },
            { key: 'role', label: '角色', render: id => <UiSelect id={id} ariaLabel="角色" placeholder="全部角色" allowClear showSearch={false} value={draft.role} choices={ROLE_FILTER_OPTS} onChange={role => applyInstant({ role })} /> },
            { key: 'hall', label: '所属营业厅', render: id => <UiSelect id={id} ariaLabel="所属营业厅" placeholder="全部营业厅" allowClear value={draft.hallId ?? ''} choices={hallChoices} onChange={v => { const hit = v ? (halls.find(h => h.id === v) ?? null) : null; view.hall = hit; applyInstant({ hallId: hit?.id ?? null }); }} /> },
            { key: 'emp', label: '员工状态', render: id => <SettingsBinaryMultiFilter id={id} label="员工状态" value={draft.employmentStatus} onValue="在职" offValue="离职" allValue="all" choices={EMP_MULTI_CHOICES} allLabel="全部状态" placeholder="全部状态" resetEpoch={resetEpoch} onChange={employmentStatus => applyInstant({ employmentStatus })} /> },
            { key: 'login', label: '登录权限', render: id => <SettingsBinaryMultiFilter id={id} label="登录权限" value={draft.loginStatus} onValue="open" offValue="closed" allValue="" choices={LOGIN_MULTI_CHOICES} allLabel="全部登录权限" placeholder="全部登录权限" resetEpoch={resetEpoch} onChange={loginStatus => applyInstant({ loginStatus })} /> },
          ]}
        />
        {!canWrite || notice || list.phase === 'error' ? (
          <div className="nj-settings-alerts">
            {!canWrite ? <UiAlertBar tone="info" label="只读状态">当前为只读：员工维护未启用或当前账号无维护权限。</UiAlertBar> : null}
            {notice ? <UiAlertBar tone="success" label="操作完成" onClose={clearNotice}>{notice}</UiAlertBar> : null}
            {list.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => run(list.request?.parameters ?? view.executed)}>重试</UiButton>}>{readSettingsErrorMessage(list.error)}</UiAlertBar> : null}
          </div>
        ) : null}
      </UiFilterRegion>
      <UiDataTable<StaffSettingsRecord>
        scrollRef={tableRef} ariaLabel="员工与账号列表" rows={rows} columns={columns} rowKey={r => r.id} loading={loading && !data}
        onRowClick={r => { if (!loading && !shouldIgnoreRowClick()) openTarget(r.id, 'edit'); }}
        empty={<UiEmpty message={list.phase === 'error' ? '资料尚未读取' : '暂无符合条件的员工'} actions={applied.search || applied.role || applied.hallId || applied.employmentStatus !== '在职' || applied.loginStatus ? <UiButton onClick={handleReset}>重置筛选</UiButton> : undefined} />}
      />
      <UiPagination total={data?.total ?? 0} current={applied.page} pageSize={applied.pageSize} pageSizes={SETTINGS_PAGE_SIZES} unit="人" onPageChange={page => { if (!loading) run({ ...applied, page }); }} onPageSizeChange={s => { if (!loading) run({ ...applied, page: 1, pageSize: toSettingsPageSize(s) }); }} />
      {editor || (selected && queries) ? (
        <StaffDrawerHost
          editor={editor} detail={queries?.detail ?? null} selected={selected} halls={halls} currentHallId={principal.hallId} canWrite={canWrite}
          canViewAudit={Boolean(audit && audit.allowedModules.includes('STAFF'))}
          onOpenRecordAudit={rec => setAuditModal({ open: true, target: { module: 'STAFF', objectId: rec.id }, label: rec.name })}
          onLoaded={onLoaded} onClose={closeEditor}
        />
      ) : null}
      {audit ? (
        <SettingsAuditDrawerV2
          visible={auditModal.open} scope={scope} capability={audit} defaultModule="STAFF"
          target={auditModal.target} targetLabel={auditModal.label}
          onAccessFailure={onAccessFailure} onClose={() => setAuditModal({ open: false })}
        />
      ) : null}
    </UiListPage>
  );
}
function StaffDrawerHost(p: { readonly editor: StaffSettingsController | null; readonly detail: LatestQuery<{ id: string }, StaffSettingsRecord | null> | null; readonly selected: { id: string; intent: StaffEditorIntent } | null; readonly halls: readonly SettingsReference[]; readonly currentHallId: string | null; readonly canWrite: boolean; readonly canViewAudit: boolean; readonly onOpenRecordAudit: (rec: StaffSettingsRecord) => void; readonly onLoaded: (rec: StaffSettingsRecord) => void; readonly onClose: () => void }) {
  const { editor, detail, selected, canWrite } = p;
  const loader = useDetailLoader(detail, !editor && Boolean(selected), d => d, p.onLoaded);
  const state = useSyncExternalStore(editor?.subscribe ?? NO_SUB, editor?.getSnapshot ?? (() => null), editor?.getSnapshot ?? (() => null));
  const raw = editor?.record?.account?.loginPassword ?? '', savedPwd = /[\r\n]/.test(raw) ? '' : raw;
  const [pwd, setPwd] = useState(savedPwd), [pwdErr, setPwdErr] = useState<string | undefined>(undefined), [hallErr, setHallErr] = useState<string | undefined>(undefined), [permOpen, setPermOpen] = useState(false), doneRef = useRef<string | null>(null);
  useEffect(() => { setPwd(savedPwd); setPwdErr(undefined); setHallErr(undefined); setPermOpen(false); doneRef.current = null; }, [editor, savedPwd]);
  useEffect(() => () => editor?.passwordInputDetached(), [editor]);
  useEffect(() => {
    if (!editor || !state) return;
    if (state.write.phase === 'committed' && state.readback.phase === 'idle') void editor.readback();
    const op = state.write.phase === 'committed' && state.readback.phase === 'ready' ? (state.write.result?.operationId ?? 'ok') : null;
    if (op && doneRef.current !== op) { doneRef.current = op; p.onClose(); }
  }, [state?.write, state?.readback.phase, editor, p.onClose]);
  useUncertainAutoRecover(state?.write.phase ?? 'idle', state?.write.original?.requestKey, () => { void editor?.recover(); });
  const hallChoices = useMemo(() => toDirectoryChoices(p.halls, state?.draft?.hall ?? null, true, p.currentHallId), [p.halls, state?.draft?.hall, p.currentHallId]);
  if (!editor) {
    if (selected && selected.intent !== 'edit') {
      const leave = selected.intent === 'LEAVE';
      return (
        <UiModal visible title={leave ? '要办理离职吗？' : '要恢复在职吗？'} width={440} onCancel={p.onClose} footer={<UiButton onClick={p.onClose}>关闭</UiButton>}>
          {loader.loading ? <span className="nj-settings-field-help">正在读取员工资料…</span>
            : loader.state.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={loader.state.request ? <UiButton type="text" onClick={() => void detail?.run(loader.state.request!.parameters)}>重试</UiButton> : undefined}>{readSettingsErrorMessage(loader.state.error)}</UiAlertBar>
            : <UiAlertBar tone="warning" label="未找到">找不到这名员工资料。</UiAlertBar>}
        </UiModal>
      );
    }
    return (
      <SettingsEditorDrawer visible variant="staff" title={`${canWrite ? '编辑' : '查看'}员工`} loading={loader.loading} loadingLabel="正在读取员工资料…" onCancel={p.onClose}>
        {loader.state.phase === 'error' ? (
          <UiAlertBar tone="danger" label="读取失败" actions={loader.state.request ? <UiButton type="text" onClick={() => void detail?.run(loader.state.request!.parameters)}>重试</UiButton> : undefined}>{readSettingsErrorMessage(loader.state.error)}</UiAlertBar>
        ) : <UiAlertBar tone="warning" label="未找到">找不到这名员工资料。</UiAlertBar>}
      </SettingsEditorDrawer>
    );
  }
  if (!state || state.disposed || !state.draft) return null;
  const d = state.draft, rec = editor.record, editing = editor.intent === 'edit', hadAcc = Boolean(rec?.account), writable = editor.writesEnabled, locked = editor.locked || !writable, submitting = state.write.phase === 'submitting' || state.write.phase === 'recovering';
  const cancel = () => { if (editor.requestClose()) p.onClose(); };
  if (!editing) {
    const leave = editor.intent === 'LEAVE';
    return (
      <UiModal visible title={leave ? '要办理离职吗？' : '要恢复在职吗？'} width={440} maskClosable={!submitting} onCancel={cancel}
        footer={<><UiButton onClick={cancel} disabled={submitting}>取消</UiButton><UiButton type="primary" status={leave ? 'danger' : 'default'} loading={submitting} disabled={!writable || locked} onClick={() => { if (!Object.keys(editor.validate(false)).length) void editor.submit(''); }}>{leave ? '确认离职' : '确认恢复在职'}</UiButton></>}>
        <div className="td-modal-stack">
          <p className="nj-settings-modal-copy">{leave ? `「${rec?.name ?? ''}」离职后将立即无法登录系统，之前经手的单据记录保留不受影响。` : `「${rec?.name ?? ''}」恢复在职后默认仍不开通登录；如需登录，请到员工资料里重新开通登录权限。`}</p>
          {state.errors.employment ? <UiAlertBar tone="danger" label="状态变化">{state.errors.employment}</UiAlertBar> : null}
          {state.write.phase === 'rejected' ? <UiAlertBar tone="danger" label="操作未通过">{staffRejectionMessage(state.write.error?.code ?? '')}</UiAlertBar> : null}
          {state.write.phase === 'uncertain' ? <UiAlertBar tone="warning" label="结果待确认" actions={<UiButton type="text" onClick={() => void editor.recover()}>查一下结果</UiButton>}>网络响应较慢，暂未确认是否已保存；请点「查一下结果」核实，避免重复提交。</UiAlertBar> : null}
          {state.write.phase === 'committed' && state.readback.phase === 'error' ? <UiAlertBar tone="info" label="已保存" actions={<UiButton type="text" onClick={() => void editor.readback()}>重试刷新</UiButton>}>已保存，暂时未能刷出最新资料。</UiAlertBar> : null}
        </div>
      </UiModal>
    );
  }
  const selRoles = d.roles.length ? d.roles : (d.role ? [d.role] : []), recRoles = rec ? (rec.roles?.length ? rec.roles : (rec.role ? [rec.role] : [])) : [];
  const roleList = SETTINGS_ROLES.map(r => ({ value: r.value, label: r.label }));
  for (const v of selRoles) if (!roleList.some(r => r.value === v)) roleList.unshift({ value: v, label: '原角色未配置' });
  const permRows = buildRolePermissionPreview(selRoles), allowedCount = permRows.filter(it => it.allowed).length;
  const forceRelogin = hadAcc && (JSON.stringify(selRoles) !== JSON.stringify(recRoles) || (d.hall?.id ?? null) !== (rec?.hall?.id ?? null) || state.passwordIntent);
  const submit = () => {
    const active = hadAcc || d.loginEnabled, nextPwd = !active ? '' : (hadAcc && savedPwd && pwd === savedPwd ? '' : pwd);
    const ctrlErrs = editor.validate(nextPwd.length > 0);
    const nextHallErr = !d.hall ? (ctrlErrs.hall ?? '请选择所属营业厅。') : undefined;
    const nextPwdErr = nextPwd.length > 0 && nextPwd.length < 8 ? '密码至少需要 8 位。' : undefined;
    setHallErr(nextHallErr);
    setPwdErr(nextPwdErr);
    if (nextHallErr || nextPwdErr || Object.keys(ctrlErrs).length) return;
    void editor.submit(nextPwd);
  };
  return (
    <SettingsEditorDrawer
      visible
      variant="staff"
      title={rec ? `${writable ? '编辑' : '查看'}员工` : '新增员工'}
      statusTag={rec ? <UiStatusTag tone={rec.employmentStatus === '在职' ? 'success' : 'neutral'} label={rec.employmentStatus} /> : undefined}
      dirty={state.dirty}
      autoFocusFirst={!rec}
      onViewAudit={rec && p.canViewAudit ? () => p.onOpenRecordAudit(rec) : undefined}
      onCancel={cancel}
      onOk={writable ? submit : undefined}
      okLabel="保存"
      okLoading={submitting}
      okDisabled={!writable || locked || (Boolean(rec) && !state.dirty)}
      okTitle={Boolean(rec) && !state.dirty ? '暂无未保存修改' : undefined}
      alerts={<>
        {forceRelogin ? <UiAlertBar tone="warning" label="需重新登录">保存后该员工需重新登录，新权限或新密码才会生效。</UiAlertBar> : null}
        {!writable ? <UiAlertBar tone="info" label="只读状态">当前账号仅可查看，保存修改未开放。</UiAlertBar> : null}
        {state.needsPasswordReentry && !locked ? <UiAlertBar tone="warning" label="核对密码" actions={hadAcc ? <UiButton type="text" onClick={() => { editor.cancelPasswordReset(); setPwd(savedPwd); setPwdErr(undefined); }}>不改密码</UiButton> : undefined}>上次提交未完成，请核对密码后重试。</UiAlertBar> : null}
        {state.write.phase === 'rejected' ? <UiAlertBar tone="danger" label="保存未通过">{staffRejectionMessage(state.write.error?.code ?? '')}</UiAlertBar> : null}
        {state.write.phase === 'uncertain' ? <UiAlertBar tone="warning" label="结果待确认" actions={<UiButton type="text" onClick={() => void editor.recover()}>查一下结果</UiButton>}>网络响应较慢，暂未确认是否已保存；请点「查一下结果」核实，避免重复提交。</UiAlertBar> : null}
        {state.write.phase === 'committed' ? <UiAlertBar tone="success" label="已保存" actions={state.readback.phase === 'error' ? <UiButton type="text" onClick={() => void editor.readback()}>重试</UiButton> : undefined}>{state.readback.phase === 'error' ? '已保存，暂时看不到最新资料。' : '已保存，正在刷新最新资料…'}</UiAlertBar> : null}
      </>}
      discardPrompt={{ visible: state.closePrompt, onKeepEditing: () => editor.keepEditing(), onDiscard: () => { if (editor.discard()) p.onClose(); } }}
    >
      <SettingsField title="姓名" required error={state.errors.name}><UiFilterInput aria-label="姓名" placeholder="请输入员工姓名" value={d.name} disabled={locked} autoComplete="off" onChange={name => editor.update({ name })} /></SettingsField>
      <SettingsField title="角色（可多选）" required error={state.errors.role}><div className="nj-settings-role-row" role="group" aria-label="角色（可多选）">{roleList.map(r => <UiCheckbox key={r.value} checked={selRoles.includes(r.value)} disabled={locked} onChange={c => editor.update({ roles: c ? [...selRoles, r.value] : selRoles.filter(v => v !== r.value) })}>{r.label}</UiCheckbox>)}</div></SettingsField>
      <SettingsField title="所属营业厅" required error={hallErr ?? state.errors.hall}><UiSelect ariaLabel="所属营业厅" placeholder="请选择所属营业厅" value={d.hall?.id ?? ''} choices={hallChoices} disabled={locked} onChange={v => { const hit = v ? (p.halls.find(h => h.id === v) ?? (d.hall?.id === v ? d.hall : null)) : null; setHallErr(undefined); editor.update({ hall: hit }); }} /></SettingsField>
      <SettingsField title="联系方式" error={state.errors.contact}><UiFilterInput aria-label="联系方式" placeholder="选填，手机号或微信号" value={d.contact} disabled={locked} onChange={contact => editor.update({ contact })} /></SettingsField>
      {!hadAcc ? (
        <div className="nj-settings-check-field">
          <UiCheckbox
            checked={d.loginEnabled}
            disabled={locked || Boolean(rec && rec.employmentStatus === '离职')}
            onChange={on => {
              editor.update({ loginEnabled: on, ...(!on ? { loginName: '' } : {}) });
              if (!on) { setPwd(''); setPwdErr(undefined); editor.setPasswordIntent(false); }
            }}
          >
            {rec ? '开通登录账号' : '同步开通登录账号'}
          </UiCheckbox>
          {rec && rec.employmentStatus === '离职' ? <span className="nj-settings-field-help">（离职员工不可开通，请先在列表恢复在职）</span> : null}
        </div>
      ) : null}
      {hadAcc || d.loginEnabled ? <>
        <SettingsField title="登录账号" required error={state.errors.loginName}><UiFilterInput aria-label="登录账号" placeholder="请输入登录账号" value={d.loginName} disabled={locked} autoComplete="off" onChange={loginName => editor.update({ loginName })} /></SettingsField>
        <SettingsField title={hadAcc ? '登录密码' : '初始密码'} required={!hadAcc} error={pwdErr ?? state.errors.password} help={hadAcc ? '可直接查看和修改登录密码（至少 8 位）；不修改则保留原密码。' : '至少 8 位字符。'}><UiFilterInput className="nj-settings-mono nj-settings-noclear" aria-label={hadAcc ? '登录密码' : '初始密码'} value={pwd} autoComplete="off" disabled={locked} placeholder={hadAcc ? '留空保留原密码（至少 8 位）' : '请输入初始密码（至少 8 位）'} onChange={v => { setPwd(v); setPwdErr(undefined); editor.setPasswordIntent(hadAcc ? v.length > 0 && v !== savedPwd : v.length > 0); }} /></SettingsField>
      </> : null}
      {hadAcc ? <SettingsField title="登录权限" error={state.errors.loginEnabled} help={rec?.employmentStatus === '离职' ? '离职员工不可开启登录权限，请先在列表恢复在职。' : undefined}><UiSelect ariaLabel="登录权限" value={d.loginEnabled ? 'true' : 'false'} choices={LOGIN_ENABLED_OPTS} showSearch={false} disabled={locked || rec?.employmentStatus === '离职'} onChange={v => { editor.update({ loginEnabled: v === 'true' }); }} /></SettingsField> : null}
      <div className="nj-settings-perm-box">
        <div className="nj-settings-perm-head">
          <div className="td-section-title">
            <strong>当前角色权限预览</strong>
            <span className="td-section-sub">{selRoles.length ? `可访问 ${allowedCount} / ${permRows.length} 项模块` : '勾选角色后可查看可访问模块'}</span>
          </div>
          {selRoles.length > 0 ? <UiCellLink onClick={() => setPermOpen(v => !v)}>{permOpen ? '收起明细' : '查看明细'}</UiCellLink> : null}
        </div>
        {permOpen && selRoles.length > 0 ? <UiDescriptions column={1} size="small" data={permRows.map(it => ({ label: it.module, value: <UiStatusTag tone={it.allowed ? 'success' : 'neutral'} label={it.note} /> }))} /> : null}
      </div>
    </SettingsEditorDrawer>
  );
}
