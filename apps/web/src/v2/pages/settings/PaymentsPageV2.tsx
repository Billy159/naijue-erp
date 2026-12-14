import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { Input, Switch } from '@arco-design/web-react';
import { LatestQuery, type QuerySnapshot } from '../../../loading/latest-query.ts';
import { initialPaymentSettingsQuery, type PaymentSettingsKind, type PaymentSettingsPage, type PaymentSettingsQuery, type PaymentSettingsRecord } from '../../../payment-settings/contracts.ts';
import { createPaymentSettingsViewState, createPaymentSettingsWorkspace, paymentRejectionMessage, PaymentSettingsController, type PaymentSettingsWorkspace } from '../../../payment-settings/controller.ts';
import { createPaymentSettingsCommandClient, createPaymentSettingsHttpReader } from '../../../payment-settings/http-client.ts';
import type { SettingsReference } from '../../../settings/stores/maintenance-contracts.ts';
import { createOrganizationSettingsDirectory } from '../../../settings/stores/maintenance-http-client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiEmpty, UiFilterInput, UiPagination, UiSelect, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { SettingsAuditDrawerV2, SettingsDetailLoadingDrawer, SettingsEditorDrawer, SettingsField, SettingsKvCard, SettingsObjectAuditCard, SettingsReferenceSelect, SettingsSplitWorkbench, useUncertainAutoRecover, type SettingsRailSection } from './SettingsShell.tsx';
import type { PaymentsRouteState } from './routes-core.ts';
import { canWriteSettings, createSettingsAuditCapability, isAccessHttpError, makeRequestKey, readSettingsErrorMessage, SETTINGS_PAGE_SIZES, toSettingsPageSize } from './settings-shared.ts';

const LABELS: Readonly<Record<PaymentSettingsKind, string>> = { methods: '收款方式', accounts: '资金账户' };
const STATUS_OPTS = [{ value: 'normal', label: '正常' }, { value: 'disabled', label: '已停用' }, { value: 'all', label: '全部状态' }] as const;
const IDLE = Object.freeze({ phase: 'idle' as const, request: null, success: null, error: null }), NO_SUB = () => () => {};
type Queries = { list: LatestQuery<PaymentSettingsQuery, PaymentSettingsPage>; detail: LatestQuery<{ id: string }, PaymentSettingsRecord | null> };
const pendingReadback = (ws: PaymentSettingsWorkspace) => Object.values(ws.getSnapshot()).some(e => e?.getSnapshot().write.phase === 'committed');

export function PaymentsPageV2({ session, principal, configuration, initialRoute, registerLeaveGuard, onRouteChange }: V2RegisteredPageProps<PaymentsRouteState>) {
  const [tab, setTab] = useState<PaymentSettingsKind>(initialRoute.tab), scope = useMemo(() => session.reads.createScope(`v2-settings-payments:${principal.accountId}`), [session, principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);
  const onAccessFailure = useCallback((k: 'unauthenticated' | 'forbidden') => session.onAccessFailure({ kind: k }), [session]);
  const writesEnabled = useCallback(() => canWriteSettings(principal, configuration, 'payments'), [principal, configuration]);
  const reader = useMemo(() => createPaymentSettingsHttpReader(session.http), [session.http]);
  const directory = useMemo(() => createOrganizationSettingsDirectory({ scope, http: session.http }), [scope, session.http]);
  const workspace = useMemo(() => createPaymentSettingsWorkspace({ scope, client: createPaymentSettingsCommandClient(session.http), newRequestKey: makeRequestKey, writesEnabled, onAccessFailure }), [scope, session.http, writesEnabled, onAccessFailure]);
  useEffect(() => () => workspace.dispose(), [workspace]);
  const [view] = useState(() => workspace.getViewState(initialRoute.tab) ?? createPaymentSettingsViewState(initialRoute.tab));
  useEffect(() => { view.tab = initialRoute.tab; setTab(initialRoute.tab); }, [initialRoute, view]);
  const audit = useMemo(() => createSettingsAuditCapability(session, principal, () => workspace.hasUnresolvedWrite()), [session, principal, workspace]);
  useEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard(() => workspace.hasUnresolvedWrite() || pendingReadback(workspace) ? { canLeave: false, blockedTitle: '收款配置正在同步中', blockedReason: '系统正在确认刚才的保存结果，请稍等几秒再离开。' }
      : !workspace.canLeave() ? { canLeave: false, forceDiscard: () => { const s = workspace.getSnapshot(); s.methods?.discard(); s.accounts?.discard(); workspace.close('methods'); workspace.close('accounts'); } } : { canLeave: true });
    return () => registerLeaveGuard(() => ({ canLeave: true }));
  }, [registerLeaveGuard, workspace]);
  const [methods, setMethods] = useState<readonly SettingsReference[]>([]);
  useEffect(() => { if (!scope.active) return; const ac = new AbortController(); void directory.read('payment-methods', { search: '', page: 1, pageSize: 100, hallId: null }, ac.signal).then(p => { if (!ac.signal.aborted && scope.active) setMethods(p.items); }).catch(() => {}); return () => ac.abort(); }, [directory, scope]);
  const onSelectTab = useCallback((next: PaymentSettingsKind) => { if (next === tab || pendingReadback(workspace)) return; const active = workspace.getSnapshot()[tab]; if (active && !active.canLeave()) { active.requestClose(); return; } view.tab = next; setTab(next); onRouteChange({ tab: next }); }, [tab, workspace, view, onRouteChange]);
  return <PaymentTab key={tab} kind={tab} scope={scope} reader={reader} directory={directory} workspace={workspace} view={view} methods={methods} audit={audit} canWrite={writesEnabled()} onSelectTab={onSelectTab} onAccessFailure={onAccessFailure} />;
}

function PaymentTab(p: { readonly kind: PaymentSettingsKind; readonly scope: ReturnType<V2RegisteredPageProps['session']['reads']['createScope']>; readonly reader: ReturnType<typeof createPaymentSettingsHttpReader>; readonly directory: ReturnType<typeof createOrganizationSettingsDirectory>; readonly workspace: PaymentSettingsWorkspace; readonly view: ReturnType<typeof createPaymentSettingsViewState>; readonly methods: readonly SettingsReference[]; readonly audit: ReturnType<typeof createSettingsAuditCapability>; readonly canWrite: boolean; readonly onSelectTab: (t: PaymentSettingsKind) => void; readonly onAccessFailure: (k: 'unauthenticated' | 'forbidden') => void }) {
  const { kind, scope, reader, directory, workspace, view, audit, canWrite } = p;
  const [binding, setBinding] = useState<{ scope: typeof scope; queries: Queries } | null>(null);
  useEffect(() => { if (!scope.active) return; const queries: Queries = { list: new LatestQuery({ scope, execute: r => reader.readList(kind, r) }), detail: new LatestQuery({ scope, execute: r => reader.readDetail(kind, r) }) }; setBinding({ scope, queries }); void queries.list.run(view.executed[kind]); return () => { queries.list.dispose(); queries.detail.dispose(); }; }, [scope, reader, kind, view]);
  const queries = binding?.scope === scope ? binding.queries : null;
  const list = useSyncExternalStore<QuerySnapshot<PaymentSettingsQuery, PaymentSettingsPage>>(queries?.list.subscribe ?? NO_SUB, queries?.list.getSnapshot ?? (() => IDLE), queries?.list.getSnapshot ?? (() => IDLE));
  const detail = useSyncExternalStore<QuerySnapshot<{ id: string }, PaymentSettingsRecord | null>>(queries?.detail.subscribe ?? NO_SUB, queries?.detail.getSnapshot ?? (() => IDLE), queries?.detail.getSnapshot ?? (() => IDLE));
  const editor = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot, workspace.getSnapshot)[kind], edState = useSyncExternalStore(editor?.subscribe ?? NO_SUB, editor?.getSnapshot ?? (() => null), editor?.getSnapshot ?? (() => null));
  const [selId, setSelId] = useState<string | null>(null), [auditOpen, setAuditOpen] = useState(false), [redacted, setRedacted] = useState(false), [, redraw] = useReducer(v => v + 1, 0), tableRef = useRef<HTMLDivElement>(null), lastOp = useRef<string | null>(null);
  const denied = list.phase === 'error' && isAccessHttpError(list.error);
  useEffect(() => { if (denied) setRedacted(true); else if (list.phase === 'success') setRedacted(false); }, [denied, list.phase]);
  useEffect(() => { const err = list.error ?? detail.error; if (isAccessHttpError(err)) { if (err.kind === 'forbidden' && workspace.hasUnresolvedWrite()) return; if (err.kind === 'unauthenticated') workspace.dispose(); scope.dispose(); p.onAccessFailure(err.kind); } }, [list.error, detail.error, workspace, scope, p.onAccessFailure]);
  const run = useCallback((q: PaymentSettingsQuery) => { view.executed[kind] = { ...q, search: q.search.trim() }; void queries?.list.run(view.executed[kind]); redraw(); }, [view, kind, queries]);
  useEffect(() => { const c = list.phase === 'success' ? list.success : null; if (c) { const m = Math.max(1, Math.ceil(c.data.total / c.parameters.pageSize)); if (c.parameters.page > m) run({ ...c.parameters, page: m }); } }, [list.phase, list.success, run]);
  useEffect(() => { const r = edState?.write.phase === 'committed' ? edState.write.result : null; if (r && lastOp.current !== r.operationId) { lastOp.current = r.operationId; run(view.executed[kind]); } }, [edState?.write, run, view, kind]);
  const closeEditor = useCallback((ok?: true) => { if (editor?.getSnapshot().write.phase === 'committed' && !ok) return; if (!workspace.close(kind)) return; setSelId(null); queries?.detail.cancel(); }, [editor, workspace, kind, queries]);
  const openRecord = useCallback((rec: PaymentSettingsRecord | null) => { if (editor?.getSnapshot().write.phase === 'committed') return; workspace.open(kind, rec); setSelId(null); queries?.detail.cancel(); }, [editor, workspace, kind, queries]);
  const activate = (id: string | null) => { if (!canWrite || editor?.getSnapshot().write.phase === 'committed') return; if (id) { setSelId(id); void queries?.detail.run({ id }); } else openRecord(null); };
  if (!scope.active || list.phase === 'disposed') return null;
  const cur = redacted || denied ? null : list.success, data = cur?.data, applied = cur?.parameters ?? view.executed[kind], draft = view.drafts[kind], loading = list.phase === 'loading', rows = data?.items ?? [];
  const update = (patch: Partial<PaymentSettingsQuery>) => { view.drafts[kind] = { ...view.drafts[kind], ...patch }; redraw(); };
  const pickMethod = (m: SettingsReference | null) => { view.method = m; view.drafts.accounts = { ...view.drafts.accounts, paymentMethodId: m?.id ?? null }; run({ ...view.drafts.accounts, page: 1, pageSize: applied.pageSize }); };
  const handleQuery = () => { if (tableRef.current) tableRef.current.scrollTop = 0; run({ ...draft, page: 1, pageSize: applied.pageSize }); };
  const handleReset = () => { view.drafts[kind] = { ...initialPaymentSettingsQuery, pageSize: applied.pageSize }; if (kind === 'accounts') view.method = null; if (tableRef.current) tableRef.current.scrollTop = 0; run(view.drafts[kind]); };
  const sections: readonly SettingsRailSection[] = [{ key: 'pay', title: '收款配置', items: (['methods', 'accounts'] as const).map(k => ({ key: k, label: LABELS[k], meta: k === kind && data ? `${data.total}` : undefined, active: k === kind, onSelect: () => p.onSelectTab(k), children: k === 'accounts' && k === kind && p.methods.length ? [{ key: 'all', label: '全部收款方式', active: applied.paymentMethodId === null, onSelect: () => pickMethod(null) }, ...p.methods.map(m => ({ key: m.id, label: m.name ?? '名称未提供', active: applied.paymentMethodId === m.id, onSelect: () => pickMethod(m) }))] : undefined })), note: kind === 'accounts' ? '资金账户需归属到某个已启用的收款方式下。' : '停用收款方式不影响历史单据展示。' }];
  const columns: readonly UiDataColumn<PaymentSettingsRecord>[] = [
    { key: 'name', header: kind === 'methods' ? '名称' : '账户名称', render: r => <span className="nj-settings-strong">{r.name}</span> },
    ...(kind === 'accounts' ? [{ key: 'paymentMethod', header: '所属收款方式', render: (r: PaymentSettingsRecord) => r.kind === 'accounts' ? (r.paymentMethod.name ?? '名称未提供') : '' }] : []),
    { key: 'status', header: '状态', render: r => <UiStatusTag tone={r.enabled ? 'success' : 'neutral'} label={r.enabled ? '正常' : '已停用'} /> },
    { key: 'actions', header: '操作', render: r => <div className="nj-settings-row-actions"><UiCellLink disabled={!canWrite || loading || edState?.write.phase === 'committed'} onClick={() => activate(r.id)}>编辑</UiCellLink></div> },
  ];
  return (
    <>
      <SettingsSplitWorkbench title="收款配置" railAriaLabel="收款配置分类" sections={sections}
        headerActions={<><UiButton disabled={!audit} onClick={() => setAuditOpen(true)}>操作记录</UiButton><UiButton type="primary" disabled={!canWrite || edState?.write.phase === 'committed'} onClick={() => activate(null)}>+ 新增{LABELS[kind]}</UiButton></>}
        toolbar={<><div className="nj-settings-toolbar-fields"><div className="nj-settings-search"><UiFilterInput aria-label={kind === 'methods' ? '搜索收款方式' : '搜索账户名称'} placeholder={kind === 'methods' ? '搜索收款方式' : '搜索账户名称'} value={draft.search} onChange={search => update({ search })} onPressEnter={handleQuery} /></div>{kind === 'accounts' ? <div className="nj-settings-select--wide"><SettingsReferenceSelect scope={scope} reader={directory} kind="payment-methods" label="所属收款方式" placeholder="全部收款方式" includeAll allLabel="全部收款方式" variant="filter" selected={view.method} disabled={!reader.supportsPaymentMethodFilter} onChange={m => { view.method = m; update({ paymentMethodId: m?.id ?? null }); }} /></div> : null}<div className="nj-settings-select"><UiSelect ariaLabel="状态筛选" value={draft.status} choices={STATUS_OPTS} showSearch={false} onChange={s => { if (s === 'normal' || s === 'disabled' || s === 'all') update({ status: s }); }} /></div></div><div className="nj-settings-toolbar-actions"><UiButton type="primary" onClick={handleQuery}>查询</UiButton><UiButton onClick={handleReset}>重置</UiButton></div></>}
        banners={<>{!canWrite ? <UiAlertBar tone="info" label="只读状态">当前账号仅可查看收款配置，保存修改未开放。</UiAlertBar> : null}{list.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => run(list.request?.parameters ?? view.executed[kind])}>重试</UiButton>}>{readSettingsErrorMessage(list.error)}</UiAlertBar> : null}</>}
        table={<UiDataTable<PaymentSettingsRecord> className="nj-settings-table-surface" scrollRef={tableRef} ariaLabel={`${LABELS[kind]}列表`} rows={rows} columns={columns} rowKey={r => r.id} loading={loading} empty={<UiEmpty message={list.phase === 'error' ? '资料尚未读取' : `暂无符合条件的${LABELS[kind]}`} actions={applied.search || applied.status !== 'normal' || applied.paymentMethodId ? <UiButton onClick={handleReset}>重置筛选</UiButton> : undefined} />} />}
        footer={<UiPagination total={data?.total ?? 0} current={applied.page} pageSize={applied.pageSize} pageSizes={SETTINGS_PAGE_SIZES} unit="条" onPageChange={page => { if (!loading) run({ ...applied, page }); }} onPageSizeChange={s => { if (!loading) run({ ...applied, page: 1, pageSize: toSettingsPageSize(s) }); }} />} />
      {editor ? <PaymentEditor key={editor.record?.id ?? 'new'} scope={scope} kind={kind} editor={editor} directory={directory} audit={audit} onOpenAll={() => setAuditOpen(true)} onClose={closeEditor} />
        : selId && queries ? <SettingsDetailLoadingDrawer size="compact" title={`编辑${LABELS[kind]}`} loadingLabel={`正在读取${LABELS[kind]}资料…`} notFoundLabel={`找不到这条${LABELS[kind]}资料。`} detail={queries.detail} extract={d => d} onLoaded={openRecord} onClose={() => closeEditor()} /> : null}
      {audit ? <SettingsAuditDrawerV2 visible={auditOpen} scope={scope} capability={audit} onAccessFailure={p.onAccessFailure} onClose={() => setAuditOpen(false)} /> : null}
    </>
  );
}

function PaymentEditor(p: { readonly scope: ReturnType<V2RegisteredPageProps['session']['reads']['createScope']>; readonly kind: PaymentSettingsKind; readonly editor: PaymentSettingsController; readonly directory: ReturnType<typeof createOrganizationSettingsDirectory>; readonly audit: ReturnType<typeof createSettingsAuditCapability>; readonly onOpenAll: () => void; readonly onClose: (ok?: true) => void }) {
  const { editor, kind } = p, state = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot), done = useRef(false), closeRef = useRef(p.onClose); closeRef.current = p.onClose;
  const committed = state.write.phase === 'committed' ? state.write.result : null;
  useEffect(() => { if (committed && !done.current) { done.current = true; closeRef.current(true); } }, [committed]);
  useUncertainAutoRecover(state.write.phase, state.write.command?.requestKey, () => { void editor.recover(); });
  if (state.disposed || !state.draft) return null;
  const d = state.draft, editing = editor.record !== null, locked = editor.locked, submitting = state.write.phase === 'submitting' || state.write.phase === 'recovering';
  const accRec = editor.record?.kind === 'accounts' ? editor.record : null;
  return (
    <SettingsEditorDrawer visible size="compact" title={`${editing ? '编辑' : '新增'}${LABELS[kind]}`} subtitle={editing ? editor.record?.name : undefined} dirty={state.dirty}
      onCancel={() => { if (state.write.phase === 'committed') { p.onClose(true); return; } if (editor.requestClose()) p.onClose(); }} onOk={() => void editor.submit()} okLabel="保存" okLoading={submitting} okDisabled={!editor.writesEnabled || locked || (editing && !state.dirty)} footerLeft={editing ? `版本 v${editor.record?.version ?? 1}` : `新建${LABELS[kind]}`}
      alerts={<>{!editor.writesEnabled ? <UiAlertBar tone="info" label="只读">当前账号暂时不能保存修改。</UiAlertBar> : null}{state.write.phase === 'rejected' ? <UiAlertBar tone="danger" label="保存未通过">{paymentRejectionMessage(state.write.error?.code ?? '')}</UiAlertBar> : null}{state.write.phase === 'uncertain' ? <UiAlertBar tone="warning" label="结果待确认" actions={<UiButton type="text" onClick={() => void editor.recover()}>查一下结果</UiButton>}>网络刚才抖了一下，还不确定有没有存上，正在帮你核对回执。</UiAlertBar> : null}</>}
      formContent={<>
        <SettingsField title={kind === 'accounts' ? '账户名称' : '名称'} required error={state.errors.name}><Input className="nj-settings-field-input" aria-label={kind === 'accounts' ? '账户名称' : '名称'} placeholder={kind === 'accounts' ? '请输入资金账户名称' : '请输入收款方式名称'} value={d.name} disabled={locked} autoComplete="off" onChange={name => editor.update({ name })} /></SettingsField>
        {kind === 'accounts' ? <SettingsField title="所属收款方式" required error={state.errors.method}><SettingsReferenceSelect scope={p.scope} reader={p.directory} kind="payment-methods" label="所属收款方式" placeholder="请选择所属收款方式" selected={d.method} required disabled={locked} onChange={method => editor.update({ method })} /></SettingsField> : null}
        {editing ? <SettingsField title="使用状态" help={!d.enabled ? `停用后新单据不能再选此${LABELS[kind]}，历史记录不变。` : undefined}><div className="nj-settings-switch-row"><Switch aria-label="使用状态" checked={d.enabled} disabled={locked} onChange={enabled => editor.update({ enabled })} /><span>{d.enabled ? '正常' : '已停用'}</span></div></SettingsField> : null}
      </>}
      asideContent={<>
        <SettingsKvCard title="配置关联概览" rows={[['配置类型', LABELS[kind]], kind === 'accounts' && ['所属收款方式', d.method?.name ?? '待选择'], accRec && accRec.halls.length > 0 && ['适用营业厅', accRec.halls.map(h => h.name ?? '未命名').join('、')], ['使用状态', d.enabled ? '正常启用' : '已停用']]} />
        <SettingsObjectAuditCard scope={p.scope} capability={p.audit} module={kind === 'methods' ? 'PAYMENT_METHOD' : 'PAYMENT_ACCOUNT'} objectId={editor.record?.id} onOpenAll={p.onOpenAll} />
      </>}
      discardPrompt={{ visible: state.closePrompt, onKeepEditing: () => editor.keepEditing(), onDiscard: () => { if (editor.discard()) p.onClose(); } }} />
  );
}
