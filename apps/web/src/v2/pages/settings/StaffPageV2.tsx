import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { Input, Switch } from '@arco-design/web-react';
import { LatestQuery, type QuerySnapshot } from '../../../loading/latest-query.ts';
import { createOrganizationSettingsDirectory } from '../../../settings/stores/maintenance-http-client.ts';
import { initialStaffSettingsQuery, type StaffSettingsPage, type StaffSettingsQuery, type StaffSettingsRecord } from '../../../staff-settings/contracts.ts';
import { createStaffSettingsViewState, createStaffSettingsWorkspace, staffRejectionMessage, StaffSettingsController, type StaffEditorIntent } from '../../../staff-settings/controller.ts';
import { createStaffSettingsCommandClient, createStaffSettingsHttpReader } from '../../../staff-settings/http-client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiCheckbox, UiDataTable, UiEmpty, UiFilterInput, UiModal, UiPagination, UiSelect, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { SettingsAuditDrawerV2, SettingsDetailLoadingDrawer, SettingsEditorDrawer, SettingsField, SettingsObjectAuditCard, SettingsReferenceSelect, SettingsSplitWorkbench, useUncertainAutoRecover, type SettingsRailSection } from './SettingsShell.tsx';
import type { StaffRouteState } from './routes-core.ts';
import { buildRolePermissionPreview, canWriteSettings, createSettingsAuditCapability, isAccessHttpError, makeRequestKey, readSettingsErrorMessage, SETTINGS_PAGE_SIZES, SETTINGS_ROLES, toSettingsPageSize } from './settings-shared.ts';

const LOGIN_OPTS = [{ value: 'ALL', label: '全部登录权限' }, { value: 'open', label: '已开通' }, { value: 'closed', label: '已关闭' }] as const;
const EMP_OPTS = [{ value: '在职' as const, label: '在职员工' }, { value: '离职' as const, label: '离职员工' }, { value: 'all' as const, label: '全部状态' }];
const IDLE = Object.freeze({ phase: 'idle' as const, request: null, success: null, error: null }), NO_SUB = () => () => {};
type Queries = { list: LatestQuery<StaffSettingsQuery, StaffSettingsPage>; detail: LatestQuery<{ id: string }, StaffSettingsRecord | null> };

export function StaffPageV2({ session, principal, configuration, registerLeaveGuard }: V2RegisteredPageProps<StaffRouteState>) {
  const scope = useMemo(() => session.reads.createScope(`v2-settings-staff:${principal.accountId}`), [session, principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);
  const onAccessFailure = useCallback((k: 'unauthenticated' | 'forbidden') => session.onAccessFailure({ kind: k }), [session]);
  const writesEnabled = useCallback(() => canWriteSettings(principal, configuration, 'staff'), [principal, configuration]), canWrite = writesEnabled();
  const reader = useMemo(() => createStaffSettingsHttpReader(session.http), [session.http]), directory = useMemo(() => createOrganizationSettingsDirectory({ scope, http: session.http }), [scope, session.http]);
  const workspace = useMemo(() => createStaffSettingsWorkspace({ scope, roles: SETTINGS_ROLES, reader, client: createStaffSettingsCommandClient(session.http), newRequestKey: makeRequestKey, writesEnabled, onAccessFailure }), [scope, reader, session.http, writesEnabled, onAccessFailure]);
  useEffect(() => () => workspace.dispose(), [workspace]);
  const audit = useMemo(() => createSettingsAuditCapability(session, principal, () => workspace.hasUnresolvedWrite()), [session, principal, workspace]);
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
  const [selected, setSelected] = useState<{ id: string; intent: StaffEditorIntent } | null>(null), [auditOpen, setAuditOpen] = useState(false), [copiedId, setCopiedId] = useState<string | null>(null), [redacted, setRedacted] = useState(false), [, redraw] = useReducer(v => v + 1, 0), tableRef = useRef<HTMLDivElement>(null), lastOp = useRef<string | null>(null);
  const denied = list.phase === 'error' && isAccessHttpError(list.error);
  useEffect(() => { if (denied) setRedacted(true); else if (list.phase === 'success') setRedacted(false); }, [denied, list.phase]);
  useEffect(() => { const err = list.error ?? detail.error; if (isAccessHttpError(err)) { if (err.kind === 'forbidden' && workspace.hasUnresolvedWrite()) return; if (err.kind === 'unauthenticated') workspace.dispose(); scope.dispose(); onAccessFailure(err.kind); } }, [list.error, detail.error, workspace, scope, onAccessFailure]);
  const run = useCallback((q: StaffSettingsQuery) => { view.executed = { ...q, search: q.search.trim() }; void queries?.list.run(view.executed); redraw(); }, [view, queries]);
  useEffect(() => { const c = list.phase === 'success' ? list.success : null; if (c) { const m = Math.max(1, Math.ceil(c.data.total / c.parameters.pageSize)); if (c.parameters.page > m) run({ ...c.parameters, page: m }); } }, [list.phase, list.success, run]);
  useEffect(() => { const r = edState?.write.phase === 'committed' ? edState.write.result : null; if (r && lastOp.current !== r.operationId) { lastOp.current = r.operationId; run(view.executed); } }, [edState?.write, run, view]);
  const closeEditor = useCallback(() => { if (!workspace.close()) return; setSelected(null); queries?.detail.cancel(); }, [workspace, queries]);
  const onLoaded = useCallback((rec: StaffSettingsRecord) => { workspace.open(rec, selected?.intent ?? 'edit'); setSelected(null); queries?.detail.cancel(); }, [selected, workspace, queries]);
  const openTarget = (id: string | null, intent: StaffEditorIntent = 'edit') => { if (!canWrite) return; if (id) { setSelected({ id, intent }); void queries?.detail.run({ id }); } else workspace.open(null); };
  const copyPwd = (r: StaffSettingsRecord) => { const pwd = r.account?.loginPassword; if (pwd && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) void navigator.clipboard.writeText(pwd).then(() => { setCopiedId(r.id); setTimeout(() => setCopiedId(p => (p === r.id ? null : p)), 1600); }).catch(() => {}); };
  if (!scope.active || list.phase === 'disposed') return null;

  const cur = redacted || denied ? null : list.success, data = cur?.data, applied = cur?.parameters ?? view.executed, loading = list.phase === 'loading', draft = view.draft, rows = data?.items ?? [];
  const update = (patch: Partial<StaffSettingsQuery>) => { view.draft = { ...view.draft, ...patch }; redraw(); };
  const quick = (patch: Partial<StaffSettingsQuery>) => { view.draft = { ...view.draft, ...patch, page: 1, pageSize: applied.pageSize }; if (tableRef.current) tableRef.current.scrollTop = 0; run(view.draft); };
  const handleQuery = () => { if (tableRef.current) tableRef.current.scrollTop = 0; run({ ...draft, page: 1, pageSize: applied.pageSize }); };
  const handleReset = () => { view.draft = { ...initialStaffSettingsQuery, pageSize: applied.pageSize }; view.hall = null; if (tableRef.current) tableRef.current.scrollTop = 0; run(view.draft); };
  const sections: readonly SettingsRailSection[] = [
    { key: 'roles', title: '按角色筛选', items: [{ key: 'all', label: '全部角色', meta: applied.role === '' && data ? `${data.total}` : undefined, active: applied.role === '', onSelect: () => quick({ role: '' }) }, ...SETTINGS_ROLES.map(r => ({ key: r.value, label: r.label, meta: applied.role === r.value && data ? `${data.total}` : undefined, active: applied.role === r.value, onSelect: () => quick({ role: r.value }) }))] },
    { key: 'emp', title: '员工状态', items: EMP_OPTS.map(i => ({ key: i.value, label: i.label, active: applied.employmentStatus === i.value, onSelect: () => quick({ employmentStatus: i.value }) })), note: '支持多角色组合分配；编辑抽屉可直接查看与修改员工登录密码。' },
  ];
  const columns: readonly UiDataColumn<StaffSettingsRecord>[] = [
    { key: 'name', header: '姓名', render: r => <span className="nj-settings-strong">{r.name}</span> },
    { key: 'loginName', header: '登录账号', render: r => r.account?.loginName ?? <span className="nj-settings-muted">未开通</span> },
    { key: 'loginPassword', header: '登录密码', render: r => r.account === null ? <span className="nj-settings-muted">—</span> : !r.account.loginPassword ? <span className="nj-settings-muted">未记录</span> : <span className="nj-settings-pwd-cell"><span className="nj-settings-mono">{r.account.loginPassword}</span><button type="button" className={`nj-settings-copy-btn${copiedId === r.id ? ' is-copied' : ''}`} aria-label={`复制${r.name}的登录密码`} onClick={() => copyPwd(r)}>{copiedId === r.id ? '已复制' : '复制'}</button></span> },
    { key: 'roles', header: '角色', render: r => { const ls = r.roles?.length ? r.roles : (r.role ? [r.role] : []); return ls.length ? ls.map(v => SETTINGS_ROLES.find(x => x.value === v)?.label ?? '未配置').join(' / ') : <span className="nj-settings-muted">未配置</span>; } },
    { key: 'hall', header: '所属营业厅', render: r => r.hall ? (r.hall.name ?? '名称未提供') : <span className="nj-settings-muted">—</span> },
    { key: 'employmentStatus', header: '员工状态', render: r => <UiStatusTag tone={r.employmentStatus === '在职' ? 'success' : 'neutral'} label={r.employmentStatus} /> },
    { key: 'loginEnabled', header: '登录权限', render: r => <UiStatusTag tone={r.account?.loginEnabled ? 'success' : 'neutral'} label={r.account === null ? '未开通' : r.account.loginEnabled ? '已开通' : '已关闭'} /> },
    { key: 'actions', header: '操作', render: r => <div className="nj-settings-row-actions"><UiCellLink disabled={!canWrite || loading} onClick={() => openTarget(r.id, 'edit')}>编辑</UiCellLink><UiCellLink className={r.employmentStatus === '离职' ? undefined : 'nj-settings-link-danger'} disabled={!canWrite || loading} onClick={() => openTarget(r.id, r.employmentStatus === '离职' ? 'REINSTATE' : 'LEAVE')}>{r.employmentStatus === '离职' ? '恢复在职' : '办理离职'}</UiCellLink></div> },
  ];
  return (
    <>
      <SettingsSplitWorkbench title="员工与账号" railAriaLabel="员工筛选分组" sections={sections}
        headerActions={<><UiButton disabled={!audit} onClick={() => setAuditOpen(true)}>操作记录</UiButton><UiButton type="primary" disabled={!canWrite} onClick={() => openTarget(null)}>+ 新增员工</UiButton></>}
        toolbar={<><div className="nj-settings-toolbar-fields"><div className="nj-settings-search"><UiFilterInput aria-label="搜索姓名或登录账号" placeholder="搜索姓名或登录账号" value={draft.search} onChange={search => update({ search })} onPressEnter={handleQuery} /></div><div className="nj-settings-select--wide"><SettingsReferenceSelect scope={scope} reader={directory} kind="halls" label="所属营业厅" placeholder="全部营业厅" includeAll allLabel="全部营业厅" variant="filter" selected={view.hall} onChange={h => { view.hall = h; update({ hallId: h?.id ?? null }); }} /></div><div className="nj-settings-select"><UiSelect ariaLabel="登录权限筛选" value={draft.loginStatus || 'ALL'} choices={LOGIN_OPTS} showSearch={false} onChange={v => update({ loginStatus: v === 'open' || v === 'closed' ? v : '' })} /></div></div><div className="nj-settings-toolbar-actions"><UiButton type="primary" onClick={handleQuery}>查询</UiButton><UiButton onClick={handleReset}>重置</UiButton></div></>}
        banners={<>{!canWrite ? <UiAlertBar tone="info" label="只读状态">当前为只读：员工维护未启用或当前账号无维护权限。</UiAlertBar> : null}{list.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => run(list.request?.parameters ?? view.executed)}>重试</UiButton>}>{readSettingsErrorMessage(list.error)}</UiAlertBar> : null}</>}
        table={<UiDataTable<StaffSettingsRecord> className="nj-settings-table-surface" scrollRef={tableRef} ariaLabel="员工与账号列表" rows={rows} columns={columns} rowKey={r => r.id} loading={loading} empty={<UiEmpty message={list.phase === 'error' ? '资料尚未读取' : '暂无符合条件的员工'} actions={applied.search || applied.role || applied.hallId || applied.employmentStatus !== '在职' || applied.loginStatus ? <UiButton onClick={handleReset}>重置筛选</UiButton> : undefined} />} />}
        footer={<UiPagination total={data?.total ?? 0} current={applied.page} pageSize={applied.pageSize} pageSizes={SETTINGS_PAGE_SIZES} unit="人" onPageChange={page => { if (!loading) run({ ...applied, page }); }} onPageSizeChange={s => { if (!loading) run({ ...applied, page: 1, pageSize: toSettingsPageSize(s) }); }} />} />
      {editor ? <StaffEditor key={`${editor.record?.id ?? 'new'}:${editor.intent}`} scope={scope} editor={editor} directory={directory} audit={audit} onOpenAll={() => setAuditOpen(true)} onClose={closeEditor} />
        : selected && queries ? <SettingsDetailLoadingDrawer size="wide" title={selected.intent === 'LEAVE' ? '办理离职' : selected.intent === 'REINSTATE' ? '恢复在职' : '编辑员工'} loadingLabel="正在读取员工资料…" notFoundLabel="找不到这名员工资料。" detail={queries.detail} extract={d => d} onLoaded={onLoaded} onClose={closeEditor} /> : null}
      {audit ? <SettingsAuditDrawerV2 visible={auditOpen} scope={scope} capability={audit} onAccessFailure={onAccessFailure} onClose={() => setAuditOpen(false)} /> : null}
    </>
  );
}

function StaffEditor(p: { readonly scope: ReturnType<V2RegisteredPageProps['session']['reads']['createScope']>; readonly editor: StaffSettingsController; readonly directory: ReturnType<typeof createOrganizationSettingsDirectory>; readonly audit: ReturnType<typeof createSettingsAuditCapability>; readonly onOpenAll: () => void; readonly onClose: () => void }) {
  const { editor } = p, state = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot), raw = editor.record?.account?.loginPassword ?? '', savedPwd = /[\r\n]/.test(raw) ? '' : raw;
  const [pwd, setPwd] = useState(savedPwd), [pwdErr, setPwdErr] = useState<string | undefined>(undefined), done = useRef(false);
  useEffect(() => { setPwd(savedPwd); setPwdErr(undefined); }, [editor, savedPwd]);
  useEffect(() => () => editor.passwordInputDetached(), [editor]);
  useEffect(() => { if (state.write.phase === 'committed' && state.readback.phase === 'idle') void editor.readback(); if (state.write.phase === 'committed' && state.readback.phase === 'ready' && !done.current) { done.current = true; p.onClose(); } }, [state.write.phase, state.readback.phase, editor, p.onClose]);
  useUncertainAutoRecover(state.write.phase, state.write.original?.requestKey, () => { void editor.recover(); });
  if (state.disposed || !state.draft) return null;

  const d = state.draft, rec = editor.record, editing = editor.intent === 'edit', hadAcc = Boolean(rec?.account), locked = editor.locked, submitting = state.write.phase === 'submitting' || state.write.phase === 'recovering';
  const cancel = () => { if (editor.requestClose()) p.onClose(); };
  if (!editing) {
    const leave = editor.intent === 'LEAVE';
    return (
      <UiModal visible title={leave ? '要办理离职吗？' : '要恢复在职吗？'} width={440} maskClosable={false} onCancel={cancel}
        footer={<><UiButton onClick={cancel} disabled={submitting}>取消</UiButton><UiButton type="primary" status={leave ? 'danger' : 'default'} loading={submitting} disabled={!editor.writesEnabled || locked} onClick={() => { if (!Object.keys(editor.validate(false)).length) void editor.submit(''); }}>{leave ? '确认离职' : '确认恢复在职'}</UiButton></>}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <p style={{ margin: 0 }}>{leave ? `「${rec?.name ?? ''}」离职后将立即无法登录系统，之前经手的单据记录保留不受影响。` : `「${rec?.name ?? ''}」恢复在职后默认仍不开通登录；如需登录，请到员工资料里重新开通登录权限。`}</p>
          {state.errors.employment ? <UiAlertBar tone="danger" label="状态变化">{state.errors.employment}</UiAlertBar> : null}
          {state.write.phase === 'rejected' ? <UiAlertBar tone="danger" label="操作未通过">{staffRejectionMessage(state.write.error?.code ?? '')}</UiAlertBar> : null}
          {state.write.phase === 'uncertain' ? <UiAlertBar tone="warning" label="结果待确认" actions={<UiButton type="text" onClick={() => void editor.recover()}>查一下结果</UiButton>}>网络刚才抖了一下，正在确认是否生效。</UiAlertBar> : null}
          {state.write.phase === 'committed' && state.readback.phase === 'error' ? <UiAlertBar tone="info" label="已保存" actions={<UiButton type="text" onClick={() => void editor.readback()}>重试刷新</UiButton>}>已保存，暂时未能刷出最新资料。</UiAlertBar> : null}
        </div>
      </UiModal>
    );
  }
  const selRoles = d.roles.length ? d.roles : (d.role ? [d.role] : []), recRoles = rec ? (rec.roles?.length ? rec.roles : (rec.role ? [rec.role] : [])) : [];
  const reqHall = selRoles.some(v => SETTINGS_ROLES.find(r => r.value === v)?.requiresHall === true), roleList = SETTINGS_ROLES.map(r => ({ value: r.value, label: r.label }));
  for (const v of selRoles) if (!roleList.some(r => r.value === v)) roleList.unshift({ value: v, label: '原角色未配置' });
  const forceRelogin = hadAcc && (JSON.stringify(selRoles) !== JSON.stringify(recRoles) || (d.hall?.id ?? null) !== (rec?.hall?.id ?? null) || state.passwordIntent);
  const submit = () => {
    const active = hadAcc || d.loginEnabled, nextPwd = !active ? '' : (hadAcc && savedPwd && pwd === savedPwd ? '' : pwd);
    if (nextPwd.length > 0 && nextPwd.length < 8) { setPwdErr('密码至少需要 8 位。'); return; }
    setPwdErr(undefined);
    if (Object.keys(editor.validate(nextPwd.length > 0)).length) return;
    void editor.submit(nextPwd);
  };
  return (
    <SettingsEditorDrawer visible size="wide" title={rec ? '编辑员工' : '新增员工'} subtitle={rec ? `${rec.name}${rec.account ? ` · ${rec.account.loginName}` : ''}` : undefined} dirty={state.dirty}
      onCancel={cancel} onOk={submit} okLabel="保存" okLoading={submitting} okDisabled={!editor.writesEnabled || locked || (Boolean(rec) && !state.dirty)} footerLeft={rec ? `员工状态：${rec.employmentStatus} · 版本 v${rec.version}` : '新建员工可一步同步开通登录账号'}
      alerts={<>
        {forceRelogin ? <UiAlertBar tone="warning" label="需重新登录">保存后该员工需重新登录，新权限或新密码才会生效。</UiAlertBar> : null}
        {!editor.writesEnabled ? <UiAlertBar tone="info" label="只读">当前账号暂时不能保存修改。</UiAlertBar> : null}
        {state.needsPasswordReentry && !locked ? <UiAlertBar tone="warning" label="核对密码" actions={hadAcc ? <UiButton type="text" onClick={() => { editor.cancelPasswordReset(); setPwd(savedPwd); setPwdErr(undefined); }}>不改密码</UiButton> : undefined}>上次提交未完成，请核对密码后重试。</UiAlertBar> : null}
        {state.write.phase === 'rejected' ? <UiAlertBar tone="danger" label="保存未通过">{staffRejectionMessage(state.write.error?.code ?? '')}</UiAlertBar> : null}
        {state.write.phase === 'uncertain' ? <UiAlertBar tone="warning" label="结果待确认" actions={<UiButton type="text" onClick={() => void editor.recover()}>查一下结果</UiButton>}>网络刚才抖了一下，还不确定有没有存上，正在帮你核对回执。</UiAlertBar> : null}
        {state.write.phase === 'committed' ? <UiAlertBar tone="success" label="已保存" actions={state.readback.phase === 'error' ? <UiButton type="text" onClick={() => void editor.readback()}>重试</UiButton> : undefined}>{state.readback.phase === 'error' ? '已保存，暂时看不到最新资料。' : '已保存，正在刷新最新资料…'}</UiAlertBar> : null}
      </>}
      formContent={<>
        <SettingsField title="姓名" required error={state.errors.name}><Input className="nj-settings-field-input" aria-label="姓名" placeholder="请输入员工姓名" value={d.name} disabled={locked} autoComplete="off" onChange={name => editor.update({ name })} /></SettingsField>
        <SettingsField title="角色（可多选）" required error={state.errors.role}><div className="nj-settings-role-grid" role="group" aria-label="角色（可多选）">{roleList.map(r => <UiCheckbox key={r.value} checked={selRoles.includes(r.value)} disabled={locked} onChange={c => editor.update({ roles: c ? [...selRoles, r.value] : selRoles.filter(v => v !== r.value) })}>{r.label}</UiCheckbox>)}</div></SettingsField>
        <SettingsField title="所属营业厅" required={reqHall} error={state.errors.hall} help={reqHall ? '包含「营业员」角色时必须指定所属营业厅。' : undefined}><SettingsReferenceSelect scope={p.scope} reader={p.directory} kind="halls" label="所属营业厅" placeholder="请选择所属营业厅" selected={d.hall} required={reqHall} disabled={locked} onChange={hall => editor.update({ hall })} /></SettingsField>
        <SettingsField title="联系方式" error={state.errors.contact}><Input className="nj-settings-field-input" aria-label="联系方式" placeholder="选填，手机号或微信号" value={d.contact} disabled={locked} onChange={contact => editor.update({ contact })} /></SettingsField>
        {!rec ? <div><UiCheckbox checked={d.loginEnabled} disabled={locked} onChange={on => { editor.update({ loginEnabled: on, ...(!on ? { loginName: '' } : {}) }); if (!on) { setPwd(''); setPwdErr(undefined); editor.setPasswordIntent(false); } }}>同步开通登录账号</UiCheckbox></div> : null}
        {rec && !hadAcc && !d.loginEnabled ? <SettingsField title="登录账号"><div className="nj-settings-readonly">未开通</div></SettingsField> : null}
        {hadAcc || d.loginEnabled ? <>
          <SettingsField title="登录账号" required error={state.errors.loginName}><Input className="nj-settings-field-input" aria-label="登录账号" placeholder="请输入登录账号" value={d.loginName} disabled={locked} autoComplete="off" onChange={loginName => editor.update({ loginName })} /></SettingsField>
          <SettingsField title={hadAcc ? '登录密码' : '初始密码'} required={!hadAcc} error={pwdErr ?? state.errors.password} help={hadAcc ? '可直接查看和修改登录密码（至少 8 位）；不修改则保留原密码。' : '至少 8 位字符。'}><Input className="nj-settings-field-input nj-settings-mono" aria-label={hadAcc ? '登录密码' : '初始密码'} value={pwd} autoComplete="off" disabled={locked} placeholder={hadAcc ? '留空保留原密码（至少 8 位）' : '请输入初始密码（至少 8 位）'} onChange={v => { setPwd(v); setPwdErr(undefined); editor.setPasswordIntent(hadAcc ? v.length > 0 && v !== savedPwd : v.length > 0); }} /></SettingsField>
        </> : null}
        {rec ? <SettingsField title="登录权限" error={state.errors.loginEnabled} help={rec.employmentStatus === '离职' ? '离职员工不可开启登录权限，请先在列表恢复在职。' : undefined}><div className="nj-settings-switch-row"><Switch aria-label="登录权限" checked={d.loginEnabled} disabled={locked || rec.employmentStatus === '离职'} onChange={on => { editor.update({ loginEnabled: on, ...(!hadAcc && !on ? { loginName: '' } : {}) }); if (!hadAcc && !on) { setPwd(''); setPwdErr(undefined); } }} /><span>{d.loginEnabled ? '已开通' : '已关闭'}</span></div></SettingsField> : null}
      </>}
      asideContent={<>
        <div className="nj-settings-aside-card"><h3 className="nj-settings-aside-title"><span>当前角色权限预览</span><span className="nj-settings-muted" style={{ fontWeight: 400 }}>{selRoles.length ? `已选 ${selRoles.length} 项` : '未选角色'}</span></h3><div className="nj-settings-perm-list">{buildRolePermissionPreview(selRoles).map(it => <div key={it.module} className={`nj-settings-perm-item ${it.allowed ? 'is-allowed' : 'is-denied'}`}><span>{it.module}</span><span className="nj-settings-perm-badge">{it.note}</span></div>)}</div></div>
        <SettingsObjectAuditCard scope={p.scope} capability={p.audit} module="STAFF" objectId={rec?.id} onOpenAll={p.onOpenAll} />
      </>}
      discardPrompt={{ visible: state.closePrompt, onKeepEditing: () => editor.keepEditing(), onDiscard: () => { if (editor.discard()) p.onClose(); } }} />
  );
}
