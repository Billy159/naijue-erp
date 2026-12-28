import { copyStaffText } from './staff-copy.ts';
import { useSettingsList } from '../../app/list-swr.ts';
import { useReactivation } from '../../app/use-reactivation.ts';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { LatestQuery, type QuerySnapshot } from '../../../loading/latest-query.ts';
import { initialPaymentSettingsQuery, isBankDetailPaymentMethod, type PaymentAccountRecord, type PaymentSettingsKind, type PaymentSettingsPage, type PaymentSettingsQuery, type PaymentSettingsRecord } from '../../../payment-settings/contracts.ts';
import { createPaymentSettingsViewState, createPaymentSettingsWorkspace, paymentRejectionMessage, PaymentSettingsController, type PaymentSettingsWorkspace } from '../../../payment-settings/controller.ts';
import { createPaymentSettingsCommandClient, createPaymentSettingsHttpReader } from '../../../payment-settings/http-client.ts';
import type { SettingsAuditTarget } from '../../../settings/audit/contracts.ts';
import type { SettingsReference } from '../../../settings/stores/maintenance-contracts.ts';
import { createOrganizationSettingsDirectory } from '../../../settings/stores/maintenance-http-client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiDescriptions, UiEmpty, UiFilterInput, UiFilterRegion, UiListPage, UiModal, UiPageHeader, UiPagination, UiSelect, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { settingsSearchField, SettingsToggleFooter, SettingsAuditDrawerV2, SettingsBinaryMultiFilter, SettingsEditorDrawer, SettingsField, SettingsInstantFilterBar, SettingsTabs, toDirectoryChoices, useDebouncedCallback, useDetailLoader, useSettingsDirectory, useSettingsNotice, useUncertainAutoRecover } from './SettingsShell.tsx';
import type { PaymentsRouteState } from './routes-core.ts';
import { canWriteSettings, createSettingsAuditCapability, isAccessHttpError, makeRequestKey, readSettingsErrorMessage, SETTINGS_PAGE_SIZES, shouldIgnoreRowClick, toSettingsPageSize } from './settings-shared.ts';

type PaymentActionIntent = 'edit' | 'disable' | 'restore';
const LABELS: Readonly<Record<PaymentSettingsKind, string>> = { methods: '收款方式', accounts: '资金账户' };
const STATUS_MULTI_CHOICES = [{ value: 'normal', label: '正常' }, { value: 'disabled', label: '已停用' }] as const;
const IDLE = Object.freeze({ phase: 'idle' as const, request: null, success: null, error: null }), NO_SUB = () => () => {};
type Queries = { list: LatestQuery<PaymentSettingsQuery, PaymentSettingsPage>; detail: LatestQuery<{ id: string }, PaymentSettingsRecord | null> };
const pendingReadback = (ws: PaymentSettingsWorkspace) => Object.values(ws.getSnapshot()).some(e => e?.getSnapshot().write.phase === 'committed');

export function PaymentsPageV2({ active, session, principal, initialRoute, registerLeaveGuard, onRouteChange }: V2RegisteredPageProps<PaymentsRouteState>) {
  const [tab, setTab] = useState<PaymentSettingsKind>(initialRoute.tab), scope = useMemo(() => session.reads.createScope(`v2-settings-payments:${principal.accountId}`), [session, principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);
  const onAccessFailure = useCallback((k: 'unauthenticated' | 'forbidden') => session.onAccessFailure({ kind: k }), [session]);
  const writesEnabled = useCallback(() => canWriteSettings(principal, 'payments'), [principal]);
  const reader = useMemo(() => createPaymentSettingsHttpReader(session.http), [session.http]);
  const directory = useMemo(() => createOrganizationSettingsDirectory({ scope, http: session.http }), [scope, session.http]);
  const workspace = useMemo(() => createPaymentSettingsWorkspace({ scope, client: createPaymentSettingsCommandClient(session.http), newRequestKey: makeRequestKey, writesEnabled, onAccessFailure }), [scope, session.http, writesEnabled, onAccessFailure]);
  useEffect(() => () => workspace.dispose(), [workspace]);
  const [view] = useState(() => workspace.getViewState(initialRoute.tab) ?? createPaymentSettingsViewState(initialRoute.tab));
  useEffect(() => { view.tab = initialRoute.tab; setTab(initialRoute.tab); }, [initialRoute, view]);
  const audit = useMemo(() => createSettingsAuditCapability(session, principal, () => workspace.hasUnresolvedWrite()), [session, principal, workspace]);
  const [methodEpoch, bumpMethods] = useReducer(v => v + 1, 0);
  const methods = useSettingsDirectory(scope, directory, 'payment-methods', null, methodEpoch);
  useEffect(() => { if (tab === 'accounts') bumpMethods(); }, [tab]);
  useEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard(() => workspace.hasUnresolvedWrite() || pendingReadback(workspace) ? { canLeave: false, blockedTitle: '收款配置正在同步中', blockedReason: '系统正在确认刚才的保存结果，请稍等几秒再离开。' }
      : !workspace.canLeave() ? { canLeave: false, forceDiscard: () => { const s = workspace.getSnapshot(); s.methods?.discard(); s.accounts?.discard(); workspace.close('methods'); workspace.close('accounts'); } } : { canLeave: true });
    return () => registerLeaveGuard(() => ({ canLeave: true }));
  }, [registerLeaveGuard, workspace]);
  const onSelectTab = useCallback((next: PaymentSettingsKind) => { if (next === tab || pendingReadback(workspace)) return; const active = workspace.getSnapshot()[tab]; if (active && !active.canLeave()) { active.requestClose(); return; } view.tab = next; setTab(next); onRouteChange({ tab: next }); }, [tab, workspace, view, onRouteChange]);
  return <PaymentTab active={active} key={tab} kind={tab} scope={scope} reader={reader} workspace={workspace} view={view} methods={methods} onMethodsChanged={bumpMethods} audit={audit} canWrite={writesEnabled()} onSelectTab={onSelectTab} onAccessFailure={onAccessFailure} />;
}

const bankFields = [
  { key: 'bankName', label: '开户行', placeholder: '请输入开户行' },
  { key: 'bankAccountName', label: '账户名称', placeholder: '请输入银行户名 / 账户名称' },
  { key: 'bankCardNumber', label: '银行卡号', placeholder: '请输入银行卡号' },
] as const;

function bankCopyText(account: Pick<PaymentAccountRecord, typeof bankFields[number]['key']>) {
  if (!bankFields.some(({ key }) => account[key]?.trim())) return '';
  return bankFields.map(({ key, label }) => label + '：' + (account[key]?.trim() ?? '')).join('\n');
}

function PaymentCopyButton({ text, label, all = false }: { text: string; label: string; all?: boolean }) {
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(''), 1500);
    return () => clearTimeout(timer);
  }, [feedback]);
  return <UiButton htmlType="button" type="text" className="nj-payment-copy" aria-label={label} disabled={!text.trim()}
    onClick={async e => {
      e.stopPropagation();
      try { await copyStaffText(text); setFeedback('已复制'); }
      catch { setFeedback('复制失败'); }
    }}>{feedback || (all ? '复制全部' : '复制')}</UiButton>;
}

function AccountDetailsCell({ record }: { record: PaymentAccountRecord }) {
  const bank = isBankDetailPaymentMethod(record.paymentMethod.name);
  const summary = bank ? bankFields.map(({ key }) => record[key]?.trim()).filter(Boolean).join(' · ') : record.note;
  if (!summary) return <>—</>;
  return <div className="nj-payment-detail-row">
    <span className="nj-payment-summary" title={summary}>{summary}</span>
    {bank ? <PaymentCopyButton text={bankCopyText(record)} label="复制银行账户信息" /> : null}
  </div>;
}

function PaymentTab(p: { readonly active: boolean | undefined; readonly kind: PaymentSettingsKind; readonly scope: ReturnType<V2RegisteredPageProps['session']['reads']['createScope']>; readonly reader: ReturnType<typeof createPaymentSettingsHttpReader>; readonly workspace: PaymentSettingsWorkspace; readonly view: ReturnType<typeof createPaymentSettingsViewState>; readonly methods: readonly SettingsReference[]; readonly onMethodsChanged: () => void; readonly audit: ReturnType<typeof createSettingsAuditCapability>; readonly canWrite: boolean; readonly onSelectTab: (t: PaymentSettingsKind) => void; readonly onAccessFailure: (k: 'unauthenticated' | 'forbidden') => void }) {
  const { kind, scope, reader, workspace, view, audit, canWrite } = p;
  const [binding, setBinding] = useState<{ scope: typeof scope; queries: Queries } | null>(null);
  useEffect(() => {
    if (!scope.active) return;
    view.drafts[kind] = { ...view.executed[kind] };
    const queries: Queries = { list: new LatestQuery({ scope, execute: r => reader.readList(kind, r) }), detail: new LatestQuery({ scope, execute: r => reader.readDetail(kind, r) }) };
    setBinding({ scope, queries });
    void queries.list.run(view.executed[kind]);
    return () => { queries.list.dispose(); queries.detail.dispose(); };
  }, [scope, reader, kind, view]);
  const queries = binding?.scope === scope ? binding.queries : null;
  const list = useSyncExternalStore<QuerySnapshot<PaymentSettingsQuery, PaymentSettingsPage>>(queries?.list.subscribe ?? NO_SUB, queries?.list.getSnapshot ?? (() => IDLE), queries?.list.getSnapshot ?? (() => IDLE));
  const detail = useSyncExternalStore<QuerySnapshot<{ id: string }, PaymentSettingsRecord | null>>(queries?.detail.subscribe ?? NO_SUB, queries?.detail.getSnapshot ?? (() => IDLE), queries?.detail.getSnapshot ?? (() => IDLE));
  const editor = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot, workspace.getSnapshot)[kind], edState = useSyncExternalStore(editor?.subscribe ?? NO_SUB, editor?.getSnapshot ?? (() => null), editor?.getSnapshot ?? (() => null));
  const [selId, setSelId] = useState<string | null>(null), [intent, setIntent] = useState<PaymentActionIntent>('edit');
  const [auditModal, setAuditModal] = useState<{ open: boolean; target?: SettingsAuditTarget; label?: string }>({ open: false });
  const { notice, showNotice, clearNotice } = useSettingsNotice();
  const [redacted, setRedacted] = useState(false), [, redraw] = useReducer(v => v + 1, 0), [resetEpoch, bumpReset] = useReducer(v => v + 1, 0), tableRef = useRef<HTMLDivElement>(null);
  const denied = list.phase === 'error' && isAccessHttpError(list.error);
  useEffect(() => { if (denied) setRedacted(true); else if (list.phase === 'success') setRedacted(false); }, [denied, list.phase]);
  useEffect(() => { const err = list.error ?? detail.error; if (isAccessHttpError(err)) { if (err.kind === 'forbidden' && workspace.hasUnresolvedWrite()) return; if (err.kind === 'unauthenticated') workspace.dispose(); scope.dispose(); p.onAccessFailure(err.kind); } }, [list.error, detail.error, workspace, scope, p.onAccessFailure]);
  useReactivation(p.active, () => void queries?.list.run(view.executed[kind]));
  const run = useCallback((q: PaymentSettingsQuery) => { view.executed[kind] = { ...q, search: q.search.trim() }; void queries?.list.run(view.executed[kind]); redraw(); }, [view, kind, queries]);
  useEffect(() => { const c = list.phase === 'success' ? list.success : null; if (c) { const m = Math.max(1, Math.ceil(c.data.total / c.parameters.pageSize)); if (c.parameters.page > m) run({ ...c.parameters, page: m }); } }, [list.phase, list.success, run]);
  const handleSaved = useCallback((msg: string) => {
    showNotice(msg);
    if (kind === 'methods') p.onMethodsChanged();
    run(view.executed[kind]);
  }, [showNotice, kind, p.onMethodsChanged, run, view]);
  const closeEditor = useCallback((ok?: true) => { if (editor?.getSnapshot().write.phase === 'committed' && !ok) return; if (!workspace.close(kind)) return; setSelId(null); setIntent('edit'); queries?.detail.cancel(); }, [editor, workspace, kind, queries]);
  const openRecord = useCallback((rec: PaymentSettingsRecord | null) => { if (editor?.getSnapshot().write.phase === 'committed') return; workspace.open(kind, rec); setSelId(null); queries?.detail.cancel(); }, [editor, workspace, kind, queries]);
  const activate = (id: string | null, nextIntent: PaymentActionIntent = 'edit') => {
    if ((!id && !canWrite) || (nextIntent !== 'edit' && !canWrite) || editor?.getSnapshot().write.phase === 'committed') return;
    setIntent(nextIntent);
    if (id) { setSelId(id); void queries?.detail.run({ id }); }
    else openRecord(null);
  };
  const methodChoices = useMemo(() => toDirectoryChoices(p.methods, view.method), [p.methods, view.method]);
  const cur = redacted || denied ? null : list.success, applied = list.request?.parameters ?? cur?.parameters ?? view.executed[kind], draft = view.drafts[kind], loading = list.phase === 'loading';
  const data = useSettingsList('payments', scope, kind, list, applied, redacted || denied), rows = data?.items ?? [];
  const searchDebounce = useDebouncedCallback((nextSearch: string) => {
    if (tableRef.current) tableRef.current.scrollTop = 0;
    run({ ...view.drafts[kind], search: nextSearch, page: 1, pageSize: view.executed[kind].pageSize });
  }, 250);
  if (!scope.active || list.phase === 'disposed') return null;
  const applyInstant = (patch: Partial<PaymentSettingsQuery>) => {
    searchDebounce.cancel();
    view.drafts[kind] = { ...view.drafts[kind], ...patch };
    if (tableRef.current) tableRef.current.scrollTop = 0;
    run({ ...view.drafts[kind], page: 1, pageSize: view.executed[kind].pageSize });
  };
  const handleReset = () => {
    searchDebounce.cancel();
    view.drafts[kind] = { ...initialPaymentSettingsQuery, pageSize: view.executed[kind].pageSize };
    if (kind === 'accounts') view.method = null;
    bumpReset();
    if (tableRef.current) tableRef.current.scrollTop = 0;
    run(view.drafts[kind]);
  };
  const hasActiveFilter = Boolean(draft.search.trim() || draft.status !== 'normal' || (kind === 'accounts' && draft.paymentMethodId));
  const auditMod = kind === 'methods' ? 'PAYMENT_METHOD' as const : 'PAYMENT_ACCOUNT' as const;
  const columns: readonly UiDataColumn<PaymentSettingsRecord>[] = [
    { key: 'name', header: kind === 'methods' ? '名称' : '账户名称', render: r => <span className="nj-settings-strong">{r.name}</span> },
    ...(kind === 'accounts' ? [{ key: 'paymentMethod', header: '所属收款方式', render: (r: PaymentSettingsRecord) => r.kind === 'accounts' ? (r.paymentMethod.name ?? '名称未提供') : '' },
      { key: 'details', header: '账户信息 / 备注', render: (r: PaymentSettingsRecord) => r.kind === 'accounts' ? <AccountDetailsCell record={r} /> : null }] : []),
    { key: 'status', header: '状态', render: r => <UiStatusTag tone={r.enabled ? 'success' : 'neutral'} label={r.enabled ? '正常' : '已停用'} /> },
    {
      key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th nj-settings-sticky-wide', className: 'nj-sticky-action-td nj-settings-sticky-wide',
      render: r => (
        <div className="nj-settings-row-actions">
          <UiCellLink disabled={loading || edState?.write.phase === 'committed'} onClick={() => activate(r.id, 'edit')}>{canWrite ? '编辑' : '查看'}</UiCellLink>
          {canWrite ? (r.enabled ? <UiButton type="text" status="danger" className="nj-cell-link nj-cell-action" disabled={loading || edState?.write.phase === 'committed'} onClick={() => activate(r.id, 'disable')}>停用</UiButton> : <UiCellLink disabled={loading || edState?.write.phase === 'committed'} onClick={() => activate(r.id, 'restore')}>恢复</UiCellLink>) : null}
        </div>
      ),
    },
  ];
  return (
    <UiListPage>
      <UiPageHeader className="nj-settings-header-tabbed" title="收款配置"
        actions={<><UiButton disabled={!audit} onClick={() => setAuditModal({ open: true })}>操作记录</UiButton><UiButton type="primary" disabled={!canWrite || edState?.write.phase === 'committed'} onClick={() => activate(null, 'edit')}>+ 新增{LABELS[kind]}</UiButton></>}
      />
      <SettingsTabs items={(['methods', 'accounts'] as const).map(k => ({ key: k, label: LABELS[k], active: k === kind, onSelect: () => p.onSelectTab(k) }))} />
      <UiFilterRegion aria-label={`${LABELS[kind]}筛选`}>
        <SettingsInstantFilterBar compact hasActiveFilter={hasActiveFilter} onReset={handleReset} fields={[
          settingsSearchField(kind === 'methods' ? '收款方式' : '账户名称', kind === 'methods' ? '搜索收款方式' : '搜索账户名称',
            () => draft.search, search => { view.drafts[kind] = { ...view.drafts[kind], search }; redraw(); }, searchDebounce),
          ...(kind === 'accounts' ? [{
            key: 'method', label: '所属收款方式',
            render: (id: string) => (
              <UiSelect id={id} ariaLabel="所属收款方式" placeholder="全部收款方式" allowClear disabled={!reader.supportsPaymentMethodFilter}
                value={draft.paymentMethodId ?? ''} choices={methodChoices}
                onChange={v => {
                  const hit = v ? (p.methods.find(m => m.id === v) ?? null) : null;
                  view.method = hit;
                  applyInstant({ paymentMethodId: hit?.id ?? null });
                }} />
            ),
          }] : []),
          { key: 'status', label: '状态', render: id => (
            <SettingsBinaryMultiFilter id={id} label="状态" value={draft.status} onValue="normal" offValue="disabled" allValue="all"
              choices={STATUS_MULTI_CHOICES} allLabel="全部状态" placeholder="全部状态" resetEpoch={resetEpoch}
              onChange={status => applyInstant({ status })} />
          ) },
        ]} />
        {!canWrite || notice || list.phase === 'error' ? (
          <div className="nj-settings-alerts">
            {!canWrite ? <UiAlertBar tone="info" label="只读状态">当前账号仅可查看收款配置，保存修改未开放。</UiAlertBar> : null}
            {notice ? <UiAlertBar tone="success" label="操作完成" onClose={clearNotice}>{notice}</UiAlertBar> : null}
            {list.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => run(list.request?.parameters ?? view.executed[kind])}>重试</UiButton>}>{readSettingsErrorMessage(list.error)}</UiAlertBar> : null}
          </div>
        ) : null}
      </UiFilterRegion>
      <UiDataTable<PaymentSettingsRecord> scrollRef={tableRef} ariaLabel={`${LABELS[kind]}列表`} rows={rows} columns={columns} rowKey={r => r.id} loading={loading && !data}
        onRowClick={r => { if (!loading && edState?.write.phase !== 'committed' && !shouldIgnoreRowClick()) activate(r.id, 'edit'); }}
        empty={<UiEmpty message={list.phase === 'error' ? '资料尚未读取' : `暂无符合条件的${LABELS[kind]}`} actions={applied.search || applied.status !== 'normal' || applied.paymentMethodId ? <UiButton onClick={handleReset}>重置筛选</UiButton> : undefined} />}
      />
      <UiPagination total={data?.total ?? 0} current={applied.page} pageSize={applied.pageSize} pageSizes={SETTINGS_PAGE_SIZES} unit="条" onPageChange={page => { if (!loading) run({ ...applied, page }); }} onPageSizeChange={s => { if (!loading) run({ ...applied, page: 1, pageSize: toSettingsPageSize(s) }); }} />
      {editor || (selId && queries) ? <PaymentDrawerHost
        kind={kind} intent={intent} editor={editor} detail={queries?.detail ?? null} hasSelection={Boolean(selId)} methods={p.methods} canWrite={canWrite}
        canViewAudit={Boolean(audit && audit.allowedModules.includes(auditMod))}
        onOpenRecordAudit={rec => setAuditModal({ open: true, target: { module: auditMod, objectId: rec.id }, label: rec.name })}
        onRefreshList={() => run(view.executed[kind])} onSaved={handleSaved} onLoaded={openRecord} onClose={closeEditor} /> : null}
      {audit ? <SettingsAuditDrawerV2 visible={auditModal.open} scope={scope} capability={audit} defaultModule={auditMod}
        target={auditModal.target} targetLabel={auditModal.label}
        onAccessFailure={p.onAccessFailure} onClose={() => setAuditModal({ open: false })} /> : null}
    </UiListPage>
  );
}

function PaymentDrawerHost(p: { readonly kind: PaymentSettingsKind; readonly intent: PaymentActionIntent; readonly editor: PaymentSettingsController | null; readonly detail: LatestQuery<{ id: string }, PaymentSettingsRecord | null> | null; readonly hasSelection: boolean; readonly methods: readonly SettingsReference[]; readonly canWrite: boolean; readonly canViewAudit: boolean; readonly onOpenRecordAudit: (rec: PaymentSettingsRecord) => void; readonly onRefreshList: () => void; readonly onSaved: (message: string) => void; readonly onLoaded: (rec: PaymentSettingsRecord) => void; readonly onClose: (ok?: true) => void }) {
  const { editor, detail, kind, intent, hasSelection, canWrite } = p;
  const loader = useDetailLoader(detail, !editor && hasSelection, d => d, p.onLoaded);
  const state = useSyncExternalStore(editor?.subscribe ?? NO_SUB, editor?.getSnapshot ?? (() => null), editor?.getSnapshot ?? (() => null));
  const doneRef = useRef<string | null>(null), closeRef = useRef(p.onClose), savedRef = useRef(p.onSaved);
  closeRef.current = p.onClose; savedRef.current = p.onSaved;
  const committed = state?.write.phase === 'committed' ? state.write.result : null;
  useEffect(() => {
    if (committed && doneRef.current !== committed.operationId) {
      doneRef.current = committed.operationId;
      const name = state?.draft?.name.trim() || editor?.record?.name || LABELS[kind];
      const msg = intent === 'disable' ? `已停用${LABELS[kind]}「${name}」。`
        : intent === 'restore' ? `已恢复${LABELS[kind]}「${name}」。`
        : editor?.record ? `已保存${LABELS[kind]}「${name}」的修改。` : `已新增${LABELS[kind]}「${name}」。`;
      savedRef.current(msg);
      closeRef.current(true);
    }
    if (!editor) doneRef.current = null;
  }, [committed, state?.draft, editor, intent, kind]);
  useUncertainAutoRecover(state?.write.phase ?? 'idle', state?.write.command?.requestKey, () => { void editor?.recover(); });
  const methodChoices = useMemo(() => toDirectoryChoices(p.methods, state?.draft?.method ?? null), [p.methods, state?.draft?.method]);

  if (intent !== 'edit') {
    const isDisable = intent === 'disable';
    const title = isDisable ? `要停用这个${LABELS[kind]}吗？` : `要恢复这个${LABELS[kind]}吗？`;
    if (!editor) {
      return (
        <UiModal visible title={title} width={440} onCancel={() => p.onClose()} footer={<UiButton onClick={() => p.onClose()}>关闭</UiButton>}>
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
      <UiModal visible title={title} width={440} maskClosable={!submitting} onCancel={cancelToggle}
        footer={<SettingsToggleFooter alreadyTarget={alreadyTarget} pending={submitting} locked={locked}
          danger={isDisable} confirmLabel={isDisable ? '确认停用' : '确认恢复'} cancel={cancelToggle}
          refresh={() => { p.onRefreshList(); cancelToggle(); }} confirm={() => { editor.update({ enabled: !isDisable }); void editor.submit(); }} />}
      >
        <div className="td-modal-stack">
          {alreadyTarget ? (
            <UiAlertBar tone="info" label="状态已更新">{`「${editor.record.name}」当前已经是${isDisable ? '已停用' : '正常'}状态，无需重复操作。`}</UiAlertBar>
          ) : (
            <p className="nj-settings-modal-copy">{isDisable ? `停用「${editor.record.name}」后，新单据不能再选此${LABELS[kind]}，历史记录保持不变。` : `恢复「${editor.record.name}」后，新单据可以重新选择此${LABELS[kind]}。`}</p>
          )}
          {state.write.phase === 'rejected' ? <UiAlertBar tone="danger" label="操作未通过">{paymentRejectionMessage(state.write.error?.code ?? '')}</UiAlertBar> : null}
          {state.write.phase === 'uncertain' ? <UiAlertBar tone="warning" label="结果待确认" actions={<UiButton type="text" onClick={() => void editor.recover()}>查一下结果</UiButton>}>网络响应较慢，暂未确认是否已保存；请点「查一下结果」核实，避免重复提交。</UiAlertBar> : null}
        </div>
      </UiModal>
    );
  }

  if (!editor) {
    return (
      <SettingsEditorDrawer visible title={`${canWrite ? '编辑' : '查看'}${LABELS[kind]}`} loading={loader.loading} loadingLabel={`正在读取${LABELS[kind]}资料…`} onCancel={() => p.onClose()}>
        {loader.state.phase === 'error' ? (
          <UiAlertBar tone="danger" label="读取失败" actions={loader.state.request ? <UiButton type="text" onClick={() => void detail?.run(loader.state.request!.parameters)}>重试</UiButton> : undefined}>{readSettingsErrorMessage(loader.state.error)}</UiAlertBar>
        ) : <UiAlertBar tone="warning" label="未找到">{`找不到这条${LABELS[kind]}资料。`}</UiAlertBar>}
      </SettingsEditorDrawer>
    );
  }
  if (!state || state.disposed || !state.draft) return null;
  const d = state.draft, rec = editor.record, editing = rec !== null, writable = editor.writesEnabled, locked = editor.locked || !writable, submitting = state.write.phase === 'submitting' || state.write.phase === 'recovering';
  const accRec = rec?.kind === 'accounts' ? rec : null;
  return (
    <SettingsEditorDrawer visible title={`${editing ? (writable ? '编辑' : '查看') : '新增'}${LABELS[kind]}`}
      statusTag={editing ? <UiStatusTag tone={rec.enabled ? 'success' : 'neutral'} label={rec.enabled ? '正常' : '已停用'} /> : undefined}
      dirty={state.dirty} autoFocusFirst={!editing}
      onViewAudit={editing && p.canViewAudit ? () => p.onOpenRecordAudit(rec) : undefined}
      onCancel={() => { if (state.write.phase === 'committed') { p.onClose(true); return; } if (editor.requestClose()) p.onClose(); }}
      onOk={writable ? () => void editor.submit() : undefined}
      okLoading={submitting} okDisabled={!writable || locked || (editing && !state.dirty)}
      okTitle={editing && !state.dirty ? '暂无未保存修改' : undefined}
      alerts={<>{!writable ? <UiAlertBar tone="info" label="只读状态">当前账号仅可查看，保存修改未开放。</UiAlertBar> : null}{state.write.phase === 'rejected' ? <UiAlertBar tone="danger" label="保存未通过">{paymentRejectionMessage(state.write.error?.code ?? '')}</UiAlertBar> : null}{state.write.phase === 'uncertain' ? <UiAlertBar tone="warning" label="结果待确认" actions={<UiButton type="text" onClick={() => void editor.recover()}>查一下结果</UiButton>}>网络响应较慢，暂未确认是否已保存；请点「查一下结果」核实，避免重复提交。</UiAlertBar> : null}</>}
      discardPrompt={{ visible: state.closePrompt, onKeepEditing: () => editor.keepEditing(), onDiscard: () => { if (editor.discard()) p.onClose(); } }}
    >
      <SettingsField title={kind === 'accounts' ? '账户名称' : '名称'} required error={state.errors.name}><UiFilterInput aria-label={kind === 'accounts' ? '账户名称' : '名称'} placeholder={kind === 'accounts' ? '请输入资金账户名称' : '请输入收款方式名称'} value={d.name} disabled={locked} autoComplete="off" onChange={name => editor.update({ name })} /></SettingsField>
      {kind === 'accounts' ? <SettingsField title="所属收款方式" required error={state.errors.method}><UiSelect ariaLabel="所属收款方式" placeholder="请选择所属收款方式" value={d.method?.id ?? ''} choices={methodChoices} disabled={locked} onChange={v => { const hit = v ? (p.methods.find(m => m.id === v) ?? (d.method?.id === v ? d.method : null)) : null; editor.update({ method: hit }); }} /></SettingsField> : null}
      {kind === 'accounts' && d.method ? isBankDetailPaymentMethod(d.method.name) ? (
        <section className="nj-payment-bank" aria-label="银行账户信息">
          <div className="nj-payment-detail-row">
            <strong>银行账户信息</strong>
            <PaymentCopyButton text={bankCopyText(d)} label="复制全部" all />
          </div>
          {bankFields.map(({ key, label, placeholder }) => (
            <SettingsField key={key} title={label} error={state.errors[key]}>
              <div className="nj-payment-detail-row">
                <UiFilterInput aria-label={key === 'bankAccountName' ? '银行账户名称' : label} placeholder={placeholder}
                  className={key === 'bankCardNumber' ? 'nj-payment-card' : ''} maxLength={200} autoComplete="off"
                  value={d[key]} disabled={locked} onChange={value => editor.update({ [key]: value })} />
                <PaymentCopyButton text={d[key].trim()} label={'复制' + label} />
              </div>
            </SettingsField>
          ))}
        </section>
      ) : (
        <SettingsField title="备注" error={state.errors.note}>
          <textarea className="nj-payment-note" aria-label="备注" rows={3} maxLength={500} placeholder="请输入备注"
            value={d.note} disabled={locked} onChange={e => editor.update({ note: e.target.value })} />
        </SettingsField>
      ) : null}
      {accRec && accRec.halls.length > 0 ? <div className="nj-settings-ro-desc"><UiDescriptions column={1} size="small" data={[{ label: '适用营业厅', value: accRec.halls.map(h => h.name ?? '未命名').join('、') }]} /></div> : null}
    </SettingsEditorDrawer>
  );
}
