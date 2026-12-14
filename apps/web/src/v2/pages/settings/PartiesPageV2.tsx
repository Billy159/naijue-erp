import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { CUSTOMER_PRICE_TIER_OPTIONS, customerPriceTierLabel, DEFAULT_CUSTOMER_PRICE_TIER, isCustomerPriceTier } from '../../../../../../packages/application/src/customer-pricing.ts';
import { PartyClientError, partyLabels, type PartyKind, type PartyRecord } from '../../../parties/contracts.ts';
import { createPartyWorkspace, rejectionMessage, type PartyMaintenanceController, type PartyWorkspace } from '../../../parties/controller.ts';
import { createPartyHttpClient } from '../../../parties/http-client.ts';
import { validCreditLimitInput, validName } from '../../../parties/response-validation.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiEmpty, UiFilterBar, UiFilterInput, UiFilterRegion, UiListPage, UiPageHeader, UiPagination, UiSelect, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { SettingsAuditDrawerV2, SettingsBinaryMultiFilter, SettingsEditorDrawer, SettingsField, SettingsTabs, useUncertainAutoRecover } from './SettingsShell.tsx';
import type { PartiesRouteState } from './routes-core.ts';
import { canWriteSettings, createSettingsAuditCapability, formatCreditLimit, makeRequestKey, SETTINGS_PAGE_SIZES, toSettingsPageSize } from './settings-shared.ts';

const STATUS_MULTI_CHOICES = [{ value: 'ENABLED', label: '正常' }, { value: 'DISABLED', label: '已停用' }] as const;
const ENABLED_OPTS = [{ value: 'true', label: '正常' }, { value: 'false', label: '已停用' }] as const;
const TIER_OPTS = CUSTOMER_PRICE_TIER_OPTIONS.map(o => ({ value: o.value, label: o.label }));
const pendingReadback = (ws: PartyWorkspace) => (['CUSTOMER', 'SUPPLIER'] as const).some(k => { const s = ws.get(k).getSnapshot(); return Boolean(s.editor) && s.write.phase === 'committed'; });

export function PartiesPageV2({ session, principal, configuration, initialRoute, registerLeaveGuard, onRouteChange }: V2RegisteredPageProps<PartiesRouteState>) {
  const [kind, setKind] = useState<PartyKind>(initialRoute.tab), scope = useMemo(() => session.reads.createScope(`v2-settings-parties:${principal.accountId}`), [session, principal.accountId]);
  useEffect(() => { setKind(initialRoute.tab); }, [initialRoute]);
  useEffect(() => () => scope.dispose(), [scope]);
  const onAccessFailure = useCallback((k: 'unauthenticated' | 'forbidden') => session.onAccessFailure({ kind: k }), [session]);
  const readOnly = !canWriteSettings(principal, configuration, 'parties');
  const workspace = useMemo(() => createPartyWorkspace({ scope, client: createPartyHttpClient(session.http), newRequestKey: makeRequestKey, onAccessFailure: e => onAccessFailure(e.kind === 'unauthenticated' ? 'unauthenticated' : 'forbidden') }), [scope, session.http, onAccessFailure]);
  useEffect(() => () => workspace.dispose(), [workspace]);
  const audit = useMemo(() => createSettingsAuditCapability(session, principal, () => workspace.hasUnresolvedWrite()), [session, principal, workspace]);
  useEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard(() => workspace.hasUnresolvedWrite() || pendingReadback(workspace) ? { canLeave: false, blockedTitle: '资料正在同步中', blockedReason: '系统正在确认刚才的保存结果，请稍等几秒再离开。' }
      : !workspace.canLeave() ? { canLeave: false, forceDiscard: () => { workspace.get('CUSTOMER').discardEditor(); workspace.get('SUPPLIER').discardEditor(); } } : { canLeave: true });
    return () => registerLeaveGuard(() => ({ canLeave: true }));
  }, [registerLeaveGuard, workspace]);
  const onSelectKind = useCallback((next: PartyKind) => { if (next === kind || pendingReadback(workspace)) return; const active = workspace.get(kind); if (!active.canLeave()) { active.requestClose(); return; } setKind(next); onRouteChange({ tab: next }); }, [kind, workspace, onRouteChange]);
  if (!scope.active) return null;
  const controller = workspace.get(kind);
  return <PartyTab key={controller.instanceId} controller={controller} kind={kind} readOnly={readOnly} audit={audit} onSelectKind={onSelectKind} onAccessFailure={onAccessFailure} />;
}

function PartyTab(p: { readonly controller: PartyMaintenanceController; readonly kind: PartyKind; readonly readOnly: boolean; readonly audit: ReturnType<typeof createSettingsAuditCapability>; readonly onSelectKind: (k: PartyKind) => void; readonly onAccessFailure: (k: 'unauthenticated' | 'forbidden') => void }) {
  const { controller, kind, readOnly, audit } = p, label = partyLabels[kind];
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot), query = useSyncExternalStore(controller.list.subscribe, controller.list.getSnapshot, controller.list.getSnapshot);
  const [auditOpen, setAuditOpen] = useState(false), [redacted, setRedacted] = useState(false), [resetEpoch, bumpReset] = useReducer(v => v + 1, 0), tableRef = useRef<HTMLDivElement>(null), lastOp = useRef<string | null>(null);
  const denied = query.phase === 'error' && query.error instanceof PartyClientError && (query.error.kind === 'forbidden' || query.error.kind === 'unauthenticated');
  useEffect(() => { if (denied) setRedacted(true); else if (query.phase === 'success') setRedacted(false); }, [denied, query.phase]);
  useEffect(() => { let alive = true; const committed = controller.getSnapshot().write.phase === 'committed'; queueMicrotask(() => { if (alive && !committed && controller.scope.active) void controller.queryList(controller.executedQuery); }); return () => { alive = false; controller.suspend(); }; }, [controller]);
  useEffect(() => { const res = state.write.phase === 'committed' ? state.write.result : null; if (res && lastOp.current !== res.operationId) { lastOp.current = res.operationId; void controller.queryList(controller.executedQuery); if (state.editor) controller.discardEditor(); } }, [state.write, state.editor, controller]);
  const cur = redacted || denied ? null : query.success, data = cur?.data, applied = cur?.parameters ?? query.request?.parameters ?? controller.executedQuery, activeQuery = query.request?.parameters ?? cur?.parameters ?? controller.executedQuery;
  const filterChanged = state.filterDraft.search.trim() !== activeQuery.search.trim() || state.filterDraft.enabled !== activeQuery.enabled;
  const loading = query.phase === 'loading', writeBlocked = readOnly || controller.hasUnresolvedWrite, rows = data?.items ?? [];
  const handleQuery = () => { if (tableRef.current) tableRef.current.scrollTop = 0; void controller.queryList({ ...state.filterDraft, search: state.filterDraft.search.trim(), page: 1, pageSize: applied.pageSize }); };
  const handleReset = () => { controller.setFilterDraft({ search: '', enabled: 'ENABLED' }); bumpReset(); if (tableRef.current) tableRef.current.scrollTop = 0; void controller.queryList({ search: '', enabled: 'ENABLED', page: 1, pageSize: applied.pageSize }); };
  const columns: readonly UiDataColumn<PartyRecord>[] = [
    { key: 'name', header: '名称', render: r => <UiCellLink variant="number" disabled={controller.hasUnresolvedWrite || loading} onClick={() => void controller.openExisting(r.id, 'EDIT')}>{r.name}</UiCellLink> },
    { key: 'code', header: '编码', className: 'nj-tabular nj-muted-cell', render: r => <span className="nj-settings-mono">{r.code}</span> },
    ...(kind === 'CUSTOMER' ? [{ key: 'priceTier', header: '客户价格等级', render: (r: PartyRecord) => customerPriceTierLabel(r.priceTier) }, { key: 'creditLimit', header: '销售信用额度', headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', render: (r: PartyRecord) => r.creditLimit == null ? <span className="nj-settings-muted">不限</span> : formatCreditLimit(r.creditLimit) }] : []),
    { key: 'status', header: '状态', render: r => <UiStatusTag tone={r.enabled ? 'success' : 'neutral'} label={r.enabled ? '正常' : '已停用'} /> },
    { key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th', className: 'nj-sticky-action-td', render: r => <UiCellLink disabled={controller.hasUnresolvedWrite || loading} onClick={() => void controller.openExisting(r.id, 'EDIT')}>{readOnly ? '查看' : '编辑'}</UiCellLink> },
  ];
  const errMsg = query.error instanceof PartyClientError && query.error.kind === 'forbidden' ? '无权读取此资料。' : query.error instanceof PartyClientError && query.error.kind === 'unauthenticated' ? '登录已失效。' : '资料读取失败，请重试。';
  return (
    <UiListPage>
      <UiPageHeader
        className="nj-settings-header-tabbed"
        title="往来单位"
        actions={<><UiButton disabled={!audit} onClick={() => setAuditOpen(true)}>操作记录</UiButton><UiButton type="primary" disabled={writeBlocked} onClick={() => controller.openCreate()}>+ 新增{label}</UiButton></>}
      />
      <SettingsTabs items={(['CUSTOMER', 'SUPPLIER'] as const).map(k => ({ key: k, label: partyLabels[k], active: k === kind, onSelect: () => p.onSelectKind(k) }))} />
      <UiFilterRegion aria-label={`${label}筛选`}>
        <UiFilterBar
          className="nj-settings-filter-compact"
          onQuery={handleQuery}
          onReset={handleReset}
          {...(filterChanged ? { actionHint: '筛选条件已修改，点击查询生效' } : {})}
          fields={[
            { key: 'search', label: '名称 / 编码', render: id => <UiFilterInput id={id} aria-label="搜索名称或编码" placeholder="搜索名称或编码" value={state.filterDraft.search} onChange={search => controller.setFilterDraft({ ...state.filterDraft, search })} onPressEnter={handleQuery} /> },
            { key: 'status', label: '状态', render: id => <SettingsBinaryMultiFilter id={id} label="状态" value={state.filterDraft.enabled} onValue="ENABLED" offValue="DISABLED" allValue="ALL" choices={STATUS_MULTI_CHOICES} allLabel="全部状态" placeholder="全部状态" resetEpoch={resetEpoch} onChange={enabled => controller.setFilterDraft({ ...state.filterDraft, enabled })} /> },
          ]}
        />
        {readOnly || query.phase === 'error' ? (
          <div className="nj-settings-alerts">
            {readOnly ? <UiAlertBar tone="info" label="只读状态">当前为只读权限，维护保存未开放。</UiAlertBar> : null}
            {query.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void controller.queryList(query.request?.parameters ?? controller.executedQuery)}>重试</UiButton>}>{errMsg}{cur ? ' 当前仍显示上一次查询结果。' : ''}</UiAlertBar> : null}
          </div>
        ) : null}
      </UiFilterRegion>
      <UiDataTable<PartyRecord> scrollRef={tableRef} ariaLabel={`${label}列表`} rows={rows} columns={columns} rowKey={r => r.id} loading={loading} empty={<UiEmpty message={query.phase === 'error' ? '资料尚未读取' : `暂无符合条件的${label}`} actions={applied.search || applied.enabled !== 'ENABLED' ? <UiButton onClick={handleReset}>重置筛选</UiButton> : undefined} />} />
      <UiPagination total={data?.total ?? 0} current={applied.page} pageSize={applied.pageSize} pageSizes={SETTINGS_PAGE_SIZES} unit="条" onPageChange={page => { if (!loading) void controller.queryList({ ...applied, page }); }} onPageSizeChange={s => { if (!loading) void controller.queryList({ ...applied, page: 1, pageSize: toSettingsPageSize(s) }); }} />
      {state.editor && state.write.phase !== 'committed' ? <PartyEditor controller={controller} readOnly={readOnly} /> : null}
      {audit ? <SettingsAuditDrawerV2 visible={auditOpen} scope={controller.scope} capability={audit} defaultModule={kind} onAccessFailure={p.onAccessFailure} onClose={() => setAuditOpen(false)} /> : null}
    </UiListPage>
  );
}

function PartyEditor({ controller, readOnly }: { readonly controller: PartyMaintenanceController; readonly readOnly: boolean }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot), ed = state.editor, w = state.write;
  useUncertainAutoRecover(w.phase, w.command?.requestKey, () => { void controller.checkReceipt(); });
  const [submitted, setSubmitted] = useState(false);
  useEffect(() => { setSubmitted(false); }, [ed?.action, ed?.id]);
  if (!ed || state.disposed || !controller.scope.active) return null;
  const label = partyLabels[controller.kind], isCust = controller.kind === 'CUSTOMER', editing = ed.action === 'CREATE' || ed.action === 'EDIT';
  const pending = ['submitting', 'checking', 'replaying'].includes(w.phase), uncertain = w.phase === 'uncertain', locked = readOnly || pending || uncertain || ed.phase !== 'ready';
  const recTier = ed.record?.priceTier ?? DEFAULT_CUSTOMER_PRICE_TIER, recCredit = ed.record?.creditLimit ?? '', credit = ed.draftCreditLimit.trim();
  const creditBad = isCust && editing && !validCreditLimitInput(credit), nameBad = editing && (submitted || ed.draftName.length > 0) && !validName(ed.draftName);
  const unchanged = ed.action === 'EDIT' && ed.record?.name === ed.draftName && ed.record.enabled === ed.draftEnabled && (!isCust || (ed.draftPriceTier === recTier && credit === recCredit));
  const dirty = !readOnly && (ed.action === 'CREATE' ? Boolean(ed.draftName.trim() || (isCust && (ed.draftPriceTier !== DEFAULT_CUSTOMER_PRICE_TIER || credit !== ''))) : ed.action === 'EDIT' && ed.record !== null && !unchanged);
  const handleOk = () => {
    if (editing) {
      setSubmitted(true);
      if (!validName(ed.draftName) || creditBad) return;
    }
    void controller.submit();
  };
  return (
    <SettingsEditorDrawer
      visible
      title={{ CREATE: `新增${label}`, EDIT: `${readOnly ? '查看' : '编辑'}${label}`, DISABLE: `停用${label}`, RESTORE: `恢复${label}` }[ed.action]}
      statusTag={ed.record ? <UiStatusTag tone={ed.draftEnabled ? 'success' : 'neutral'} label={ed.draftEnabled ? '正常' : '已停用'} /> : undefined}
      dirty={dirty}
      loading={ed.phase === 'loading'}
      loadingLabel={`正在读取当前${label}资料…`}
      onCancel={() => controller.requestClose()}
      onOk={readOnly ? undefined : handleOk}
      okLabel={editing ? '保存' : ed.action === 'DISABLE' ? '确认停用' : '确定'}
      okDanger={ed.action === 'DISABLE'}
      okLoading={pending}
      okDisabled={locked || Boolean(ed.current) || (ed.action === 'EDIT' && unchanged)}
      okTitle={ed.action === 'EDIT' && unchanged ? '暂无未保存修改' : undefined}
      footerLeft={ed.record ? `版本 v${ed.record.version}` : '保存后由系统自动生成编码'}
      alerts={<>
        {readOnly ? <UiAlertBar tone="info" label="只读状态">当前账号仅可查看，保存修改未开放。</UiAlertBar> : null}
        {ed.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void controller.retryDetail()}>重试</UiButton>}>{ed.readError?.kind === 'not-found' ? '找不到这条资料。' : '没打开，填好的内容还在。'}</UiAlertBar> : null}
        {state.notice ? <UiAlertBar tone="danger" label="提示">{state.notice}</UiAlertBar> : null}
        {w.phase === 'rejected' ? <UiAlertBar tone="danger" label="保存未通过" actions={ed.id ? <UiButton type="text" onClick={() => void controller.readCurrent()}>看最新资料</UiButton> : undefined}>{rejectionMessage(w.error?.code ?? '')}</UiAlertBar> : null}
        {uncertain ? <UiAlertBar tone="warning" label="结果待确认" actions={<><UiButton type="text" onClick={() => void controller.checkReceipt()}>查一下结果</UiButton><UiButton type="text" onClick={() => void controller.replayOriginal()}>再试一次</UiButton></>}>网络刚才抖了一下，还不确定有没有存上，可查回执或重试。</UiAlertBar> : null}
        {ed.current ? <UiAlertBar tone="info" label="资料已更新" actions={<UiButton type="text" onClick={() => controller.prepareCurrentVersion()}>用新资料</UiButton>}>最新记录：{ed.current.name} · {ed.current.enabled ? '正常' : '已停用'}，你填的内容还在。</UiAlertBar> : null}
      </>}
      discardPrompt={{ visible: ed.closePrompt, onKeepEditing: () => controller.keepEditing(), onDiscard: () => controller.discardEditor() }}
    >
      <SettingsField title="名称" required error={nameBad ? '请填写有效名称。' : undefined}>{editing ? <UiFilterInput aria-label="名称" placeholder={`请输入${label}名称`} value={ed.draftName} allowClear={false} autoComplete="off" disabled={locked} onChange={n => controller.editName(n)} /> : <div className="td-ro-val">{ed.record?.name ?? '尚未读取'}</div>}</SettingsField>
      <SettingsField title="编码"><div className="td-ro-val nj-settings-mono" role="textbox" aria-label="编码" aria-readonly="true">{ed.record?.code ?? '保存后生成'}</div></SettingsField>
      {isCust ? <>
        <SettingsField title="客户价格等级">{editing ? <UiSelect ariaLabel="客户价格等级" value={ed.draftPriceTier} choices={TIER_OPTS} showSearch={false} disabled={locked} onChange={v => { if (isCustomerPriceTier(v)) controller.editPriceTier(v); }} /> : <div className="td-ro-val">{customerPriceTierLabel(ed.record?.priceTier)}</div>}</SettingsField>
        <SettingsField title="销售信用额度" error={creditBad ? '请输入大于等于 0 且最多两位小数的金额，或留空表示不限。' : undefined} help="留空表示不限额度，超额时销货开单仅提醒不拦截。">{editing ? <UiFilterInput aria-label="销售信用额度" placeholder="留空表示不限额度" value={ed.draftCreditLimit} autoComplete="off" disabled={locked} onChange={v => controller.editCreditLimit(v)} /> : <div className="td-ro-val">{ed.record?.creditLimit != null ? formatCreditLimit(ed.record.creditLimit) : '不限'}</div>}</SettingsField>
      </> : null}
      {ed.action === 'EDIT' ? <SettingsField title="使用状态" help={!ed.draftEnabled ? `停用后新单据不能再选此${label}，历史单据不受影响。` : undefined}><UiSelect ariaLabel="使用状态" value={ed.draftEnabled ? 'true' : 'false'} choices={ENABLED_OPTS} showSearch={false} disabled={locked} onChange={v => controller.editEnabled(v !== 'false')} /></SettingsField> : null}
      {!editing && ed.phase === 'ready' ? <UiAlertBar tone="warning" label="操作说明">{ed.action === 'DISABLE' ? `停用后不能再选这个${label}，以前的单据还在。` : `恢复后，又能选这个${label}。`}</UiAlertBar> : null}
    </SettingsEditorDrawer>
  );
}
