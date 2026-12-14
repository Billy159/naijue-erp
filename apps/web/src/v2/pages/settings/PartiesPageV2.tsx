import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Input, Switch } from '@arco-design/web-react';
import { CUSTOMER_PRICE_TIER_OPTIONS, customerPriceTierLabel, DEFAULT_CUSTOMER_PRICE_TIER, isCustomerPriceTier } from '../../../../../../packages/application/src/customer-pricing.ts';
import { PartyClientError, partyLabels, type PartyKind, type PartyRecord } from '../../../parties/contracts.ts';
import { createPartyWorkspace, rejectionMessage, type PartyMaintenanceController, type PartyWorkspace } from '../../../parties/controller.ts';
import { createPartyHttpClient } from '../../../parties/http-client.ts';
import { validCreditLimitInput, validName } from '../../../parties/response-validation.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiEmpty, UiFilterInput, UiPagination, UiSelect, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { SettingsAuditDrawerV2, SettingsEditorDrawer, SettingsField, SettingsKvCard, SettingsObjectAuditCard, SettingsSplitWorkbench, useUncertainAutoRecover, type SettingsRailSection } from './SettingsShell.tsx';
import type { PartiesRouteState } from './routes-core.ts';
import { canWriteSettings, createSettingsAuditCapability, formatCreditLimit, makeRequestKey, SETTINGS_PAGE_SIZES, toSettingsPageSize } from './settings-shared.ts';

const STATUS_OPTS = [{ value: 'ENABLED', label: '正常' }, { value: 'DISABLED', label: '已停用' }, { value: 'ALL', label: '全部状态' }] as const;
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
  const [auditOpen, setAuditOpen] = useState(false), [redacted, setRedacted] = useState(false), tableRef = useRef<HTMLDivElement>(null), lastOp = useRef<string | null>(null);
  const denied = query.phase === 'error' && query.error instanceof PartyClientError && (query.error.kind === 'forbidden' || query.error.kind === 'unauthenticated');
  useEffect(() => { if (denied) setRedacted(true); else if (query.phase === 'success') setRedacted(false); }, [denied, query.phase]);
  useEffect(() => { let alive = true; const committed = controller.getSnapshot().write.phase === 'committed'; queueMicrotask(() => { if (alive && !committed && controller.scope.active) void controller.queryList(controller.executedQuery); }); return () => { alive = false; controller.suspend(); }; }, [controller]);
  useEffect(() => { const res = state.write.phase === 'committed' ? state.write.result : null; if (res && lastOp.current !== res.operationId) { lastOp.current = res.operationId; void controller.queryList(controller.executedQuery); if (state.editor) controller.discardEditor(); } }, [state.write, state.editor, controller]);
  const cur = redacted || denied ? null : query.success, data = cur?.data, applied = cur?.parameters ?? query.request?.parameters ?? controller.executedQuery;
  const loading = query.phase === 'loading', blocked = readOnly || controller.hasUnresolvedWrite, rows = data?.items ?? [];
  const handleQuery = () => { if (tableRef.current) tableRef.current.scrollTop = 0; void controller.queryList({ ...state.filterDraft, search: state.filterDraft.search.trim(), page: 1, pageSize: applied.pageSize }); };
  const handleReset = () => { controller.setFilterDraft({ search: '', enabled: 'ENABLED' }); if (tableRef.current) tableRef.current.scrollTop = 0; void controller.queryList({ search: '', enabled: 'ENABLED', page: 1, pageSize: applied.pageSize }); };
  const sections: readonly SettingsRailSection[] = [{ key: 'party', title: '单位类型', items: (['CUSTOMER', 'SUPPLIER'] as const).map(k => ({ key: k, label: partyLabels[k], meta: k === kind && data ? `${data.total}` : undefined, active: k === kind, onSelect: () => p.onSelectKind(k) })), note: kind === 'CUSTOMER' ? '客户支持 7 档默认价格等级与销售信用额度超额提醒。' : '供应商编码由系统保存后自动生成。' }];
  const columns: readonly UiDataColumn<PartyRecord>[] = [
    { key: 'name', header: '名称', render: r => <span className="nj-settings-strong">{r.name}</span> },
    { key: 'code', header: '编码', className: 'nj-tabular nj-muted-cell', render: r => <span className="nj-settings-mono">{r.code}</span> },
    ...(kind === 'CUSTOMER' ? [{ key: 'priceTier', header: '客户价格等级', render: (r: PartyRecord) => customerPriceTierLabel(r.priceTier) }, { key: 'creditLimit', header: '销售信用额度', headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', render: (r: PartyRecord) => r.creditLimit == null ? <span className="nj-settings-muted">不限</span> : formatCreditLimit(r.creditLimit) }] : []),
    { key: 'status', header: '状态', render: r => <UiStatusTag tone={r.enabled ? 'success' : 'neutral'} label={r.enabled ? '正常' : '已停用'} /> },
    { key: 'actions', header: '操作', render: r => <div className="nj-settings-row-actions"><UiCellLink disabled={blocked || loading} onClick={() => void controller.openExisting(r.id, 'EDIT')}>编辑</UiCellLink></div> },
  ];
  const errMsg = query.error instanceof PartyClientError && query.error.kind === 'forbidden' ? '无权读取此资料。' : query.error instanceof PartyClientError && query.error.kind === 'unauthenticated' ? '登录已失效。' : '资料读取失败，请重试。';
  return (
    <>
      <SettingsSplitWorkbench title="往来单位" railAriaLabel="往来单位类型" sections={sections}
        headerActions={<><UiButton disabled={!audit} onClick={() => setAuditOpen(true)}>操作记录</UiButton><UiButton type="primary" disabled={blocked} onClick={() => controller.openCreate()}>+ 新增{label}</UiButton></>}
        toolbar={<><div className="nj-settings-toolbar-fields"><div className="nj-settings-search"><UiFilterInput aria-label="搜索名称或编码" placeholder="搜索名称或编码" value={state.filterDraft.search} onChange={search => controller.setFilterDraft({ ...state.filterDraft, search })} onPressEnter={handleQuery} /></div><div className="nj-settings-select"><UiSelect ariaLabel="状态筛选" value={state.filterDraft.enabled} choices={STATUS_OPTS} showSearch={false} onChange={e => { if (e === 'ALL' || e === 'ENABLED' || e === 'DISABLED') controller.setFilterDraft({ ...state.filterDraft, enabled: e }); }} /></div></div><div className="nj-settings-toolbar-actions"><UiButton type="primary" onClick={handleQuery}>查询</UiButton><UiButton onClick={handleReset}>重置</UiButton></div></>}
        banners={<>{readOnly ? <UiAlertBar tone="info" label="只读状态">当前为只读权限，维护保存未开放。</UiAlertBar> : null}{query.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void controller.queryList(query.request?.parameters ?? controller.executedQuery)}>重试</UiButton>}>{errMsg}{cur ? ' 当前仍显示上一次查询结果。' : ''}</UiAlertBar> : null}</>}
        table={<UiDataTable<PartyRecord> className="nj-settings-table-surface" scrollRef={tableRef} ariaLabel={`${label}列表`} rows={rows} columns={columns} rowKey={r => r.id} loading={loading} empty={<UiEmpty message={query.phase === 'error' ? '资料尚未读取' : `暂无符合条件的${label}`} actions={applied.search || applied.enabled !== 'ENABLED' ? <UiButton onClick={handleReset}>重置筛选</UiButton> : undefined} />} />}
        footer={<UiPagination total={data?.total ?? 0} current={applied.page} pageSize={applied.pageSize} pageSizes={SETTINGS_PAGE_SIZES} unit="条" onPageChange={page => { if (!loading) void controller.queryList({ ...applied, page }); }} onPageSizeChange={s => { if (!loading) void controller.queryList({ ...applied, page: 1, pageSize: toSettingsPageSize(s) }); }} />} />
      {state.editor && state.write.phase !== 'committed' && (!readOnly || controller.hasUnresolvedWrite) ? <PartyEditor controller={controller} audit={audit} onOpenAll={() => setAuditOpen(true)} /> : null}
      {audit ? <SettingsAuditDrawerV2 visible={auditOpen} scope={controller.scope} capability={audit} onAccessFailure={p.onAccessFailure} onClose={() => setAuditOpen(false)} /> : null}
    </>
  );
}

function PartyEditor({ controller, audit, onOpenAll }: { readonly controller: PartyMaintenanceController; readonly audit: ReturnType<typeof createSettingsAuditCapability>; readonly onOpenAll: () => void }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot), ed = state.editor, w = state.write;
  useUncertainAutoRecover(w.phase, w.command?.requestKey, () => { void controller.checkReceipt(); });
  if (!ed || state.disposed || !controller.scope.active) return null;
  const label = partyLabels[controller.kind], isCust = controller.kind === 'CUSTOMER', editing = ed.action === 'CREATE' || ed.action === 'EDIT';
  const pending = ['submitting', 'checking', 'replaying'].includes(w.phase), uncertain = w.phase === 'uncertain', locked = pending || uncertain || ed.phase !== 'ready';
  const recTier = ed.record?.priceTier ?? DEFAULT_CUSTOMER_PRICE_TIER, recCredit = ed.record?.creditLimit ?? '', credit = ed.draftCreditLimit.trim();
  const creditBad = isCust && editing && !validCreditLimitInput(credit), nameBad = editing && ed.draftName.length > 0 && !validName(ed.draftName);
  const unchanged = ed.action === 'EDIT' && ed.record?.name === ed.draftName && ed.record.enabled === ed.draftEnabled && (!isCust || (ed.draftPriceTier === recTier && credit === recCredit));
  const dirty = ed.action === 'CREATE' ? Boolean(ed.draftName.trim() || (isCust && (ed.draftPriceTier !== DEFAULT_CUSTOMER_PRICE_TIER || credit !== ''))) : !unchanged;
  return (
    <SettingsEditorDrawer visible size={isCust ? 'wide' : 'compact'} title={{ CREATE: `新增${label}`, EDIT: `编辑${label}`, DISABLE: `停用${label}`, RESTORE: `恢复${label}` }[ed.action]} subtitle={ed.record?.code} dirty={dirty}
      loading={ed.phase === 'loading'} loadingLabel={`正在读取当前${label}资料…`} onCancel={() => controller.requestClose()} onOk={() => void controller.submit()} okLabel={editing ? '保存' : ed.action === 'DISABLE' ? '确认停用' : '确定'} okDanger={ed.action === 'DISABLE'} okLoading={pending}
      okDisabled={locked || !validName(ed.draftName) || creditBad || Boolean(ed.current) || unchanged} footerLeft={ed.record ? `编码 ${ed.record.code} · 版本 v${ed.record.version}` : '保存后由系统自动生成编码'}
      alerts={<>
        {ed.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void controller.retryDetail()}>重试</UiButton>}>{ed.readError?.kind === 'not-found' ? '找不到这条资料。' : '没打开，填好的内容还在。'}</UiAlertBar> : null}
        {state.notice ? <UiAlertBar tone="danger" label="提示">{state.notice}</UiAlertBar> : null}
        {w.phase === 'rejected' ? <UiAlertBar tone="danger" label="保存未通过" actions={ed.id ? <UiButton type="text" onClick={() => void controller.readCurrent()}>看最新资料</UiButton> : undefined}>{rejectionMessage(w.error?.code ?? '')}</UiAlertBar> : null}
        {uncertain ? <UiAlertBar tone="warning" label="结果待确认" actions={<><UiButton type="text" onClick={() => void controller.checkReceipt()}>查一下结果</UiButton><UiButton type="text" onClick={() => void controller.replayOriginal()}>再试一次</UiButton></>}>网络刚才抖了一下，还不确定有没有存上，可查回执或重试。</UiAlertBar> : null}
        {ed.current ? <UiAlertBar tone="info" label="资料已更新" actions={<UiButton type="text" onClick={() => controller.prepareCurrentVersion()}>用新资料</UiButton>}>最新记录：{ed.current.name} · {ed.current.enabled ? '正常' : '已停用'}，你填的内容还在。</UiAlertBar> : null}
      </>}
      formContent={<>
        <SettingsField title="名称" required error={nameBad ? '请填写有效名称。' : undefined}>{editing ? <Input className="nj-settings-field-input" aria-label="名称" placeholder={`请输入${label}名称`} value={ed.draftName} autoComplete="off" disabled={locked} onChange={n => controller.editName(n)} /> : <div className="nj-settings-readonly">{ed.record?.name ?? '尚未读取'}</div>}</SettingsField>
        <SettingsField title="编码"><div className="nj-settings-readonly nj-settings-mono" role="textbox" aria-label="编码" aria-readonly="true">{ed.record?.code ?? '保存后生成'}</div></SettingsField>
        {isCust ? <>
          <SettingsField title="客户价格等级">{editing ? <UiSelect ariaLabel="客户价格等级" value={ed.draftPriceTier} choices={TIER_OPTS} showSearch={false} disabled={locked} onChange={v => { if (isCustomerPriceTier(v)) controller.editPriceTier(v); }} /> : <div className="nj-settings-readonly">{customerPriceTierLabel(ed.record?.priceTier)}</div>}</SettingsField>
          <SettingsField title="销售信用额度" error={creditBad ? '请输入大于等于 0 且最多两位小数的金额，或留空表示不限。' : undefined} help="留空表示不限额度，超额时销货开单仅提醒不拦截。">{editing ? <Input className="nj-settings-field-input" aria-label="销售信用额度" placeholder="留空表示不限额度，超额时开单仅提醒不拦截" value={ed.draftCreditLimit} autoComplete="off" disabled={locked} onChange={v => controller.editCreditLimit(v)} /> : <div className="nj-settings-readonly">{ed.record?.creditLimit != null ? formatCreditLimit(ed.record.creditLimit) : '不限'}</div>}</SettingsField>
        </> : null}
        {ed.action === 'EDIT' ? <SettingsField title="使用状态" help={!ed.draftEnabled ? `停用后新单据不能再选此${label}，历史单据不受影响。` : undefined}><div className="nj-settings-switch-row"><Switch aria-label="使用状态" checked={ed.draftEnabled} disabled={locked} onChange={e => controller.editEnabled(e)} /><span>{ed.draftEnabled ? '正常' : '已停用'}</span></div></SettingsField> : null}
        {!editing && ed.phase === 'ready' ? <UiAlertBar tone="warning" label="操作说明">{ed.action === 'DISABLE' ? `停用后不能再选这个${label}，以前的单据还在。` : `恢复后，又能选这个${label}。`}</UiAlertBar> : null}
      </>}
      asideContent={<>
        <SettingsKvCard title={isCust ? '报价与信用口径预览' : '单位档案概览'} rows={[['单位类型', label], ['编码', <span className="nj-settings-mono">{ed.record?.code ?? '保存后自动生成'}</span>], isCust && ['默认报价档位', customerPriceTierLabel(ed.draftPriceTier)], isCust && ['信用额度', credit === '' ? '不限' : creditBad ? '格式待修正' : formatCreditLimit(credit)], ['使用状态', ed.draftEnabled ? '正常启用' : '已停用']]} />
        <SettingsObjectAuditCard scope={controller.scope} capability={audit} module={controller.kind} objectId={ed.record?.id} onOpenAll={onOpenAll} />
      </>}
      discardPrompt={{ visible: ed.closePrompt, onKeepEditing: () => controller.keepEditing(), onDiscard: () => controller.discardEditor() }} />
  );
}
