import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { CUSTOMER_PRICE_TIER_OPTIONS, customerPriceTierLabel, DEFAULT_CUSTOMER_PRICE_TIER, isCustomerPriceTier } from '../../../../../../packages/application/src/customer-pricing.ts';
import { PartyClientError, partyLabels, type PartyKind, type PartyRecord } from '../../../parties/contracts.ts';
import { createPartyWorkspace, rejectionMessage, type PartyMaintenanceController, type PartyWorkspace } from '../../../parties/controller.ts';
import { createPartyHttpClient } from '../../../parties/http-client.ts';
import { validCreditLimitInput, validName } from '../../../parties/response-validation.ts';
import type { SettingsAuditTarget } from '../../../settings/audit/contracts.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiEmpty, UiFilterInput, UiFilterRegion, UiListPage, UiModal, UiPageHeader, UiPagination, UiSelect, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { SettingsAuditDrawerV2, SettingsBinaryMultiFilter, SettingsEditorDrawer, SettingsField, SettingsInstantFilterBar, SettingsTabs, useDebouncedCallback, useSettingsNotice, useUncertainAutoRecover } from './SettingsShell.tsx';
import type { PartiesRouteState } from './routes-core.ts';
import { canWriteSettings, createSettingsAuditCapability, formatCreditLimit, makeRequestKey, SETTINGS_PAGE_SIZES, shouldIgnoreRowClick, toSettingsPageSize } from './settings-shared.ts';

const STATUS_MULTI_CHOICES = [{ value: 'ENABLED', label: '正常' }, { value: 'DISABLED', label: '已停用' }] as const;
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
  const [auditModal, setAuditModal] = useState<{ open: boolean; target?: SettingsAuditTarget; label?: string }>({ open: false });
  const { notice, showNotice, clearNotice } = useSettingsNotice();
  const [redacted, setRedacted] = useState(false), [resetEpoch, bumpReset] = useReducer(v => v + 1, 0), tableRef = useRef<HTMLDivElement>(null), lastOp = useRef<string | null>(null);
  const denied = query.phase === 'error' && query.error instanceof PartyClientError && (query.error.kind === 'forbidden' || query.error.kind === 'unauthenticated');
  useEffect(() => { if (denied) setRedacted(true); else if (query.phase === 'success') setRedacted(false); }, [denied, query.phase]);
  useEffect(() => {
    let alive = true;
    const committed = controller.getSnapshot().write.phase === 'committed';
    controller.setFilterDraft({ search: controller.executedQuery.search, enabled: controller.executedQuery.enabled });
    queueMicrotask(() => { if (alive && !committed && controller.scope.active) void controller.queryList(controller.executedQuery); });
    return () => { alive = false; controller.suspend(); };
  }, [controller]);
  useEffect(() => {
    const res = state.write.phase === 'committed' ? state.write.result : null;
    if (res && lastOp.current !== res.operationId) {
      lastOp.current = res.operationId;
      const ed = state.editor;
      const name = ed?.draftName.trim() || ed?.record?.name || label;
      const msg = ed?.action === 'DISABLE' ? `已停用${label}「${name}」。`
        : ed?.action === 'RESTORE' ? `已恢复${label}「${name}」。`
        : ed?.action === 'CREATE' ? `已新增${label}「${name}」。` : `已保存${label}「${name}」的修改。`;
      showNotice(msg);
      void controller.queryList(controller.executedQuery);
      if (state.editor) controller.discardEditor();
    }
  }, [state.write, state.editor, controller, label, showNotice]);
  const cur = redacted || denied ? null : query.success, data = cur?.data, applied = query.request?.parameters ?? cur?.parameters ?? controller.executedQuery;
  const loading = query.phase === 'loading', writeBlocked = readOnly || controller.hasUnresolvedWrite, rows = data?.items ?? [];
  const searchDebounce = useDebouncedCallback((nextSearch: string) => {
    if (tableRef.current) tableRef.current.scrollTop = 0;
    void controller.queryList({ ...controller.getSnapshot().filterDraft, search: nextSearch.trim(), page: 1, pageSize: controller.executedQuery.pageSize });
  }, 250);
  const handleReset = () => {
    searchDebounce.cancel();
    controller.setFilterDraft({ search: '', enabled: 'ENABLED' });
    bumpReset();
    if (tableRef.current) tableRef.current.scrollTop = 0;
    void controller.queryList({ search: '', enabled: 'ENABLED', page: 1, pageSize: controller.executedQuery.pageSize });
  };
  const hasActiveFilter = Boolean(state.filterDraft.search.trim() || state.filterDraft.enabled !== 'ENABLED');
  const columns: readonly UiDataColumn<PartyRecord>[] = [
    { key: 'name', header: '名称', render: r => <span className="nj-settings-strong">{r.name}</span> },
    { key: 'code', header: '编码', className: 'nj-tabular nj-muted-cell', render: r => <span className="nj-settings-mono">{r.code}</span> },
    ...(kind === 'CUSTOMER' ? [{ key: 'priceTier', header: '客户价格等级', render: (r: PartyRecord) => customerPriceTierLabel(r.priceTier) }, { key: 'creditLimit', header: '销售信用额度', headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular', render: (r: PartyRecord) => r.creditLimit == null ? <span className="nj-settings-muted">不限</span> : formatCreditLimit(r.creditLimit) }] : []),
    { key: 'status', header: '状态', render: r => <UiStatusTag tone={r.enabled ? 'success' : 'neutral'} label={r.enabled ? '正常' : '已停用'} /> },
    {
      key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th nj-settings-sticky-wide', className: 'nj-sticky-action-td nj-settings-sticky-wide',
      render: r => (
        <div className="nj-settings-row-actions">
          <UiCellLink disabled={controller.hasUnresolvedWrite || loading} onClick={() => void controller.openExisting(r.id, 'EDIT')}>{readOnly ? '查看' : '编辑'}</UiCellLink>
          {!readOnly ? (r.enabled ? <UiButton type="text" status="danger" className="nj-cell-link nj-cell-action" disabled={controller.hasUnresolvedWrite || loading} onClick={() => void controller.openExisting(r.id, 'DISABLE')}>停用</UiButton> : <UiCellLink disabled={controller.hasUnresolvedWrite || loading} onClick={() => void controller.openExisting(r.id, 'RESTORE')}>恢复</UiCellLink>) : null}
        </div>
      ),
    },
  ];
  const errMsg = query.error instanceof PartyClientError && query.error.kind === 'forbidden' ? '无权读取此资料。' : query.error instanceof PartyClientError && query.error.kind === 'unauthenticated' ? '登录已失效。' : '资料读取失败，请重试。';
  return (
    <UiListPage>
      <UiPageHeader
        className="nj-settings-header-tabbed"
        title="往来单位"
        actions={<><UiButton disabled={!audit} onClick={() => setAuditModal({ open: true })}>操作记录</UiButton><UiButton type="primary" disabled={writeBlocked} onClick={() => controller.openCreate()}>+ 新增{label}</UiButton></>}
      />
      <SettingsTabs items={(['CUSTOMER', 'SUPPLIER'] as const).map(k => ({ key: k, label: partyLabels[k], active: k === kind, onSelect: () => p.onSelectKind(k) }))} />
      <UiFilterRegion aria-label={`${label}筛选`}>
        <SettingsInstantFilterBar
          className="nj-settings-filter-compact"
          hasActiveFilter={hasActiveFilter}
          onReset={handleReset}
          fields={[
            {
              key: 'search', label: '名称 / 编码',
              render: id => (
                <UiFilterInput
                  id={id} aria-label="搜索名称或编码" placeholder="搜索名称或编码"
                  value={state.filterDraft.search}
                  onChange={search => {
                    const prevTrim = state.filterDraft.search.trim();
                    controller.setFilterDraft({ ...state.filterDraft, search });
                    if (!search.trim() && prevTrim) searchDebounce.flush('');
                    else if (search.trim() !== prevTrim) searchDebounce.schedule(search);
                  }}
                  onPressEnter={() => searchDebounce.flush(state.filterDraft.search)}
                />
              ),
            },
            {
              key: 'status', label: '状态',
              render: id => (
                <SettingsBinaryMultiFilter
                  id={id} label="状态" value={state.filterDraft.enabled} onValue="ENABLED" offValue="DISABLED" allValue="ALL"
                  choices={STATUS_MULTI_CHOICES} allLabel="全部状态" placeholder="全部状态" resetEpoch={resetEpoch}
                  onChange={enabled => {
                    searchDebounce.cancel();
                    controller.setFilterDraft({ ...state.filterDraft, enabled });
                    if (tableRef.current) tableRef.current.scrollTop = 0;
                    void controller.queryList({ search: state.filterDraft.search.trim(), enabled, page: 1, pageSize: controller.executedQuery.pageSize });
                  }}
                />
              ),
            },
          ]}
        />
        {readOnly || notice || query.phase === 'error' ? (
          <div className="nj-settings-alerts">
            {readOnly ? <UiAlertBar tone="info" label="只读状态">当前为只读权限，维护保存未开放。</UiAlertBar> : null}
            {notice ? <UiAlertBar tone="success" label="操作完成" onClose={clearNotice}>{notice}</UiAlertBar> : null}
            {query.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void controller.queryList(query.request?.parameters ?? controller.executedQuery)}>重试</UiButton>}>{errMsg}{cur ? ' 当前仍显示上一次查询结果。' : ''}</UiAlertBar> : null}
          </div>
        ) : null}
      </UiFilterRegion>
      <UiDataTable<PartyRecord>
        scrollRef={tableRef} ariaLabel={`${label}列表`} rows={rows} columns={columns} rowKey={r => r.id} loading={loading}
        onRowClick={r => { if (!controller.hasUnresolvedWrite && !loading && !shouldIgnoreRowClick()) void controller.openExisting(r.id, 'EDIT'); }}
        empty={<UiEmpty message={query.phase === 'error' ? '资料尚未读取' : `暂无符合条件的${label}`} actions={applied.search || applied.enabled !== 'ENABLED' ? <UiButton onClick={handleReset}>重置筛选</UiButton> : undefined} />}
      />
      <UiPagination total={data?.total ?? 0} current={applied.page} pageSize={applied.pageSize} pageSizes={SETTINGS_PAGE_SIZES} unit="条" onPageChange={page => { if (!loading) void controller.queryList({ ...applied, page }); }} onPageSizeChange={s => { if (!loading) void controller.queryList({ ...applied, page: 1, pageSize: toSettingsPageSize(s) }); }} />
      {state.editor && state.write.phase !== 'committed' ? (
        <PartyEditor
          controller={controller} readOnly={readOnly}
          canViewAudit={Boolean(audit && audit.allowedModules.includes(kind))}
          onOpenRecordAudit={rec => setAuditModal({ open: true, target: { module: kind, objectId: rec.id }, label: rec.name })}
        />
      ) : null}
      {audit ? (
        <SettingsAuditDrawerV2
          visible={auditModal.open} scope={controller.scope} capability={audit} defaultModule={kind}
          target={auditModal.target} targetLabel={auditModal.label}
          onAccessFailure={p.onAccessFailure} onClose={() => setAuditModal({ open: false })}
        />
      ) : null}
    </UiListPage>
  );
}

function PartyEditor({ controller, readOnly, canViewAudit, onOpenRecordAudit }: { readonly controller: PartyMaintenanceController; readonly readOnly: boolean; readonly canViewAudit: boolean; readonly onOpenRecordAudit: (rec: PartyRecord) => void }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot), ed = state.editor, w = state.write;
  useUncertainAutoRecover(w.phase, w.command?.requestKey, () => { void controller.checkReceipt(); });
  const [submitted, setSubmitted] = useState(false);
  useEffect(() => { setSubmitted(false); }, [ed?.action, ed?.id]);
  if (!ed || state.disposed || !controller.scope.active) return null;
  const label = partyLabels[controller.kind], isCust = controller.kind === 'CUSTOMER', editing = ed.action === 'CREATE' || ed.action === 'EDIT';
  const pending = ['submitting', 'checking', 'replaying'].includes(w.phase), uncertain = w.phase === 'uncertain', locked = readOnly || pending || uncertain || ed.phase !== 'ready';

  if (!editing) {
    const isDisable = ed.action === 'DISABLE';
    const title = isDisable ? `要停用这个${label}吗？` : `要恢复这个${label}吗？`;
    const alreadyTarget = Boolean(ed.phase === 'ready' && ed.record && ed.record.enabled === !isDisable);
    return (
      <UiModal
        visible title={title} width={440} maskClosable={!pending} onCancel={() => controller.requestClose()}
        footer={
          alreadyTarget ? (
            <UiButton type="primary" onClick={() => { void controller.queryList(controller.executedQuery); controller.discardEditor(); }}>刷新列表并关闭</UiButton>
          ) : (
            <>
              <UiButton disabled={pending} onClick={() => controller.requestClose()}>取消</UiButton>
              <UiButton type="primary" status={isDisable ? 'danger' : 'default'} loading={pending} disabled={locked || Boolean(ed.current) || alreadyTarget} onClick={() => void controller.submit()}>
                {isDisable ? '确认停用' : '确认恢复'}
              </UiButton>
            </>
          )
        }
      >
        <div className="td-modal-stack">
          {ed.phase === 'loading' ? <span className="nj-settings-field-help">{`正在读取当前${label}资料…`}</span>
            : ed.phase === 'error' ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void controller.retryDetail()}>重试</UiButton>}>{ed.readError?.kind === 'not-found' ? '找不到这条资料。' : '资料读取失败，请重试。'}</UiAlertBar>
            : alreadyTarget ? <UiAlertBar tone="info" label="状态已更新">{`「${ed.record?.name ?? ''}」当前已经是${isDisable ? '已停用' : '正常'}状态，无需重复操作。`}</UiAlertBar>
            : <p className="nj-settings-modal-copy">{isDisable ? `停用「${ed.record?.name ?? ''}」后，新单据将不能再选择此${label}，历史单据不受影响。` : `恢复「${ed.record?.name ?? ''}」后，新单据可以重新选择此${label}。`}</p>}
          {state.notice ? <UiAlertBar tone="danger" label="提示">{state.notice}</UiAlertBar> : null}
          {w.phase === 'rejected' ? <UiAlertBar tone="danger" label="操作未通过" actions={ed.id ? <UiButton type="text" onClick={() => void controller.readCurrent()}>看最新资料</UiButton> : undefined}>{rejectionMessage(w.error?.code ?? '')}</UiAlertBar> : null}
          {uncertain ? <UiAlertBar tone="warning" label="结果待确认" actions={<><UiButton type="text" onClick={() => void controller.checkReceipt()}>查一下结果</UiButton><UiButton type="text" onClick={() => void controller.replayOriginal()}>再试一次</UiButton></>}>网络刚才抖了一下，还不确定有没有生效，可查回执或重试。</UiAlertBar> : null}
          {ed.current ? <UiAlertBar tone="info" label="资料已更新" actions={<UiButton type="text" onClick={() => controller.prepareCurrentVersion()}>用新资料</UiButton>}>最新记录：{ed.current.name} · {ed.current.enabled ? '正常' : '已停用'}。</UiAlertBar> : null}
        </div>
      </UiModal>
    );
  }

  const recTier = ed.record?.priceTier ?? DEFAULT_CUSTOMER_PRICE_TIER, recCredit = ed.record?.creditLimit ?? '', credit = ed.draftCreditLimit.trim();
  const creditBad = isCust && !validCreditLimitInput(credit), nameBad = (submitted || ed.draftName.length > 0) && !validName(ed.draftName);
  const unchanged = ed.action === 'EDIT' && ed.record?.name === ed.draftName && (!isCust || (ed.draftPriceTier === recTier && credit === recCredit));
  const dirty = !readOnly && (ed.action === 'CREATE' ? Boolean(ed.draftName.trim() || (isCust && (ed.draftPriceTier !== DEFAULT_CUSTOMER_PRICE_TIER || credit !== ''))) : ed.action === 'EDIT' && ed.record !== null && !unchanged);
  const handleOk = () => {
    setSubmitted(true);
    if (!validName(ed.draftName) || creditBad) return;
    void controller.submit();
  };
  return (
    <SettingsEditorDrawer
      visible
      title={ed.action === 'CREATE' ? `新增${label}` : `${readOnly ? '查看' : '编辑'}${label}`}
      code={ed.record?.code}
      statusTag={ed.record ? <UiStatusTag tone={ed.record.enabled ? 'success' : 'neutral'} label={ed.record.enabled ? '正常' : '已停用'} /> : undefined}
      dirty={dirty}
      loading={ed.phase === 'loading'}
      loadingLabel={`正在读取当前${label}资料…`}
      autoFocusFirst={ed.action === 'CREATE'}
      onViewAudit={ed.record && canViewAudit ? () => onOpenRecordAudit(ed.record!) : undefined}
      secondaryAction={ed.action === 'EDIT' && ed.record && !readOnly ? {
        label: ed.record.enabled ? '停用' : '恢复',
        danger: ed.record.enabled,
        disabled: locked || dirty || Boolean(ed.current),
        title: dirty ? `请先保存或放弃当前修改后再${ed.record.enabled ? '停用' : '恢复'}` : undefined,
        onClick: () => void controller.openExisting(ed.record!.id, ed.record!.enabled ? 'DISABLE' : 'RESTORE'),
      } : undefined}
      onCancel={() => controller.requestClose()}
      onOk={readOnly ? undefined : handleOk}
      okLabel="保存"
      okLoading={pending}
      okDisabled={locked || Boolean(ed.current) || (ed.action === 'EDIT' && unchanged)}
      okTitle={ed.action === 'EDIT' && unchanged ? '暂无未保存修改' : undefined}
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
      <SettingsField title="名称" required error={nameBad ? '请填写有效名称。' : undefined}><UiFilterInput aria-label="名称" placeholder={`请输入${label}名称`} value={ed.draftName} autoComplete="off" disabled={locked} onChange={n => controller.editName(n)} /></SettingsField>
      {isCust ? <>
        <SettingsField title="客户价格等级"><UiSelect ariaLabel="客户价格等级" value={ed.draftPriceTier} choices={TIER_OPTS} showSearch={false} disabled={locked} onChange={v => { if (isCustomerPriceTier(v)) controller.editPriceTier(v); }} /></SettingsField>
        <SettingsField title="销售信用额度" error={creditBad ? '请输入大于等于 0 且最多两位小数的金额，或留空表示不限。' : undefined} help="留空表示不限额度，超额时销货开单仅提醒不拦截。"><UiFilterInput aria-label="销售信用额度" placeholder="留空表示不限额度" value={ed.draftCreditLimit} autoComplete="off" disabled={locked} onChange={v => controller.editCreditLimit(v)} /></SettingsField>
      </> : null}
    </SettingsEditorDrawer>
  );
}
