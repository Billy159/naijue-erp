import { beginListRefresh, useListSeed } from '../../app/list-swr.ts';
import { useReactivation } from '../../app/use-reactivation.ts';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FinanceCategoryRecord } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinanceCategoryKind, FinanceStatGroup } from '../../../../../../packages/domain/src/finance.ts';
import { createFinanceHttpClient, FinanceHttpError, STAT_GROUP_LABELS, STAT_GROUP_OPTIONS } from '../../../finance/client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiCheckbox, UiDataTable, UiEmpty, UiFilterField, UiFilterInput, UiFilterRegion, UiListPage, UiModal, UiPageHeader, UiSelect, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { SettingsEditorDrawer, SettingsField, useSettingsNotice } from './SettingsShell.tsx';
import type { FinanceCategoriesRouteState } from './routes-core.ts';
import { canWriteSettings, makeRequestKey, readSettingsErrorMessage, shouldIgnoreRowClick } from './settings-shared.ts';

interface Draft { readonly code: string; readonly name: string; readonly statGroup: FinanceStatGroup; readonly includeInProfit: boolean; readonly description: string }
const FORM_OPTS = STAT_GROUP_OPTIONS.map(o => ({ value: o.value, label: o.label }));

export function FinanceCategoriesPageV2({ active, session, principal, initialRoute, registerLeaveGuard, onRouteChange }: V2RegisteredPageProps<FinanceCategoriesRouteState>) {
  const client = useMemo(() => createFinanceHttpClient(session.http), [session.http]), canWrite = canWriteSettings(principal, 'finance-categories'), searchId = useId();
  const [tab, setTab] = useState<FinanceCategoryKind>(initialRoute.tab);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  useEffect(() => {
    if (initialRoute.tab !== tabRef.current) {
      pendingRef.current = null;
      setDrawerOpen(false);
      setDiscardOpen(false);
      setGroupFilter('');
      setTab(initialRoute.tab);
    }
  }, [initialRoute]);
  const scope = useMemo(() => session.reads.createScope('v2-finance-categories'), [session]);
  useEffect(() => () => scope.dispose(), [scope]);
  const [liveItems, setItems] = useState<readonly FinanceCategoryRecord[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null);
  const { notice, showNotice, clearNotice } = useSettingsNotice();
  const [showDisabled, setShowDisabled] = useState(false), [groupFilter, setGroupFilter] = useState(''), [search, setSearch] = useState('');
  const signature = JSON.stringify([tab, showDisabled, groupFilter, search]);
  const localFilters = useRef(signature);
  localFilters.current = signature;
  const seed = useListSeed<readonly FinanceCategoryRecord[]>('finance-categories', scope, signature, loading);
  const items = seed ?? liveItems;
  const [drawerOpen, setDrawerOpen] = useState(false), [editing, setEditing] = useState<FinanceCategoryRecord | null>(null), [baseline, setBaseline] = useState<Draft | null>(null);
  const [draft, setDraft] = useState<Draft>({ code: '', name: '', statGroup: 'TRAVEL_OFFICE_TAX', includeInProfit: true, description: '' });
  const [fieldErrs, setFieldErrs] = useState<{ code?: string | undefined; name?: string | undefined }>({}), [formErr, setFormErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false), [pendingToggle, setPendingToggle] = useState<FinanceCategoryRecord | null>(null), pendingRef = useRef<(() => void) | null>(null), abortRef = useRef<AbortController | null>(null), tableRef = useRef<HTMLDivElement>(null);
  const editable = canWrite && (!editing || editing.enabled);
  const dirty = Boolean(editable && drawerOpen && baseline && JSON.stringify(draft) !== JSON.stringify(baseline)), dirtyRef = useRef(false), busyRef = useRef(false);
  dirtyRef.current = dirty; busyRef.current = busy;

  useEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard(() => busyRef.current ? { canLeave: false, blockedTitle: '项目正在保存中', blockedReason: '系统正在提交收支项目修改，请稍等片刻再离开。' }
      : dirtyRef.current ? { canLeave: false, forceDiscard: () => { pendingRef.current = null; setDrawerOpen(false); setDiscardOpen(false); } } : { canLeave: true });
    return () => registerLeaveGuard(() => ({ canLeave: true }));
  }, [registerLeaveGuard]);

  const handleErr = useCallback((err: unknown, target: 'page' | 'form' = 'page') => {
    if (err instanceof FinanceHttpError) {
      if (err.kind === 'aborted') return;
      if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { session.onAccessFailure({ kind: err.kind }); return; }
      (target === 'form' ? setFormErr : setError)(target === 'form' ? err.message : readSettingsErrorMessage(err));
      return;
    }
    (target === 'form' ? setFormErr : setError)(readSettingsErrorMessage(err));
  }, [session]);
  useReactivation(active, () => void load());
  const load = useCallback(async () => {
    abortRef.current?.abort(); const ac = new AbortController(); abortRef.current = ac; setLoading(true); setError(null);
    const save = beginListRefresh('finance-categories', scope, localFilters.current);
    try { const d = await client.listCategories({ kind: 'ALL', enabled: 'ALL', search: '' }, ac.signal); if (!ac.signal.aborted) { save(d); setItems(d); } }
    catch (err) { if (!ac.signal.aborted) handleErr(err, 'page'); } finally { if (!ac.signal.aborted) setLoading(false); }
  }, [client, handleErr, scope, tab]);
  useEffect(() => { void load(); return () => abortRef.current?.abort(); }, [load]);

  const expOn = useMemo(() => items.filter(i => i.kind === 'EXPENSE' && i.enabled), [items]), expOff = useMemo(() => items.filter(i => i.kind === 'EXPENSE' && !i.enabled), [items]);
  const incOn = useMemo(() => items.filter(i => i.kind === 'INCOME' && i.enabled), [items]), incOff = useMemo(() => items.filter(i => i.kind === 'INCOME' && !i.enabled), [items]);
  const groupCnt = useMemo(() => { const m = new Map<FinanceStatGroup, number>(); for (const i of expOn) m.set(i.statGroup, (m.get(i.statGroup) ?? 0) + 1); return m; }, [expOn]);
  const filter = useCallback((ls: readonly FinanceCategoryRecord[]) => { const kw = search.trim().toLowerCase(); return ls.filter(i => (!groupFilter || tab !== 'EXPENSE' || i.statGroup === groupFilter) && (!kw || `${i.code} ${i.name} ${i.description ?? ''}`.toLowerCase().includes(kw))); }, [tab, groupFilter, search]);
  const activeList = useMemo(() => filter(tab === 'EXPENSE' ? expOn : incOn), [filter, tab, expOn, incOn]), disabledList = useMemo(() => filter(tab === 'EXPENSE' ? expOff : incOff), [filter, tab, expOff, incOff]);
  const visibleRows = useMemo(() => (showDisabled ? [...activeList, ...disabledList] : activeList), [showDisabled, activeList, disabledList]), totalOff = tab === 'EXPENSE' ? expOff.length : incOff.length;

  const withDirty = (fn: () => void) => { if (busy) return; if (dirty) { pendingRef.current = fn; setDiscardOpen(true); return; } fn(); };
  const switchView = (next: FinanceCategoryKind, grp = '') => withDirty(() => { setDrawerOpen(false); setTab(next); setGroupFilter(grp); if (tableRef.current) tableRef.current.scrollTop = 0; onRouteChange({ tab: next }); });
  const openEditor = (it: FinanceCategoryRecord | null) => {
    if (!it && !canWrite) return;
    const init: Draft = it ? { code: it.code, name: it.name, statGroup: it.statGroup, includeInProfit: it.includeInProfit, description: it.description ?? '' } : { code: '', name: '', statGroup: tab === 'INCOME' ? 'INCOME_OTHER' : 'TRAVEL_OFFICE_TAX', includeInProfit: true, description: '' };
    setEditing(it); setBaseline(init); setDraft(init); setFieldErrs({}); setFormErr(null); setDrawerOpen(true);
  };
  const save = async () => {
    if (busy || !canWrite) return;
    const errs: { code?: string; name?: string } = {};
    if (!editing && !draft.code.trim()) errs.code = '请填写项目编码。';
    if (!draft.name.trim()) errs.name = '请填写项目名称。';
    if (errs.code || errs.name) { setFieldErrs(errs); return; }
    setFieldErrs({}); setFormErr(null); setBusy(true);
    try {
      if (editing) { await client.executeCategoryCommand({ action: 'EDIT', requestKey: makeRequestKey(), id: editing.id, expectedVersion: editing.version, name: draft.name.trim(), statGroup: editing.kind === 'INCOME' ? 'INCOME_OTHER' : draft.statGroup, includeInProfit: draft.includeInProfit, description: draft.description.trim() || null, enabled: editing.enabled }); showNotice(`已保存「${draft.name.trim()}」的修改。`); }
      else { await client.executeCategoryCommand({ action: 'CREATE', requestKey: makeRequestKey(), kind: tab, code: draft.code.trim(), name: draft.name.trim(), parentId: null, statGroup: tab === 'INCOME' ? 'INCOME_OTHER' : draft.statGroup, includeInProfit: draft.includeInProfit, description: draft.description.trim() || null, enabled: true }); showNotice(`已新增${tab === 'EXPENSE' ? '费用' : '收入'}项目「${draft.name.trim()}」。`); }
      setDrawerOpen(false); await load();
    } catch (err) { handleErr(err, 'form'); } finally { setBusy(false); }
  };
  const confirmToggle = async () => {
    const it = pendingToggle; if (!it || busy || !canWrite) return; setBusy(true); setError(null);
    try { await client.executeCategoryCommand({ action: it.enabled ? 'DISABLE' : 'RESTORE', requestKey: makeRequestKey(), id: it.id, expectedVersion: it.version }); showNotice(it.enabled ? `已停用「${it.name}」（保留历史单据展示）。` : `已恢复启用「${it.name}」。`); setPendingToggle(null); await load(); }
    catch (err) { handleErr(err, 'page'); setPendingToggle(null); } finally { setBusy(false); }
  };

  const columns: readonly UiDataColumn<FinanceCategoryRecord>[] = [
    { key: 'code', header: '编码', className: 'nj-tabular nj-muted-cell', render: r => <span className="nj-settings-mono">{r.code}</span> },
    { key: 'name', header: '项目名称', render: r => <span className={r.enabled ? 'nj-settings-strong' : 'nj-settings-muted'}>{r.name}</span> },
    { key: 'statGroup', header: tab === 'EXPENSE' ? '利润表大类' : '利润表口径', render: r => !r.enabled ? <span className="nj-settings-muted">{STAT_GROUP_LABELS[r.statGroup]}</span> : tab === 'EXPENSE' ? <span className="nj-settings-inline-tags"><span>{STAT_GROUP_LABELS[r.statGroup]}</span>{!r.includeInProfit ? <UiStatusTag tone="neutral" label="不计利润" /> : null}</span> : <UiStatusTag tone={r.includeInProfit ? 'success' : 'neutral'} label={r.includeInProfit ? '计入经营利润' : '不计经营利润'} /> },
    { key: 'status', header: '状态', render: r => <UiStatusTag tone={r.enabled ? 'success' : 'neutral'} label={r.enabled ? '正常' : '历史停用'} /> },
    { key: 'description', header: '说明', className: 'nj-settings-wrap-cell nj-muted-cell', render: r => r.description ?? '—' },
    { key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th nj-settings-sticky-wide', className: 'nj-sticky-action-td nj-settings-sticky-wide', render: r => <div className="nj-settings-row-actions">{r.enabled ? <><UiCellLink disabled={busy || loading} onClick={() => openEditor(r)}>{canWrite ? '编辑' : '查看'}</UiCellLink>{canWrite ? <UiButton type="text" status="danger" className="nj-cell-link nj-cell-action" disabled={busy || loading} onClick={() => setPendingToggle(r)}>停用</UiButton> : null}</> : <><UiCellLink disabled={busy || loading} onClick={() => openEditor(r)}>查看</UiCellLink>{canWrite ? <UiCellLink disabled={busy || loading} onClick={() => setPendingToggle(r)}>恢复</UiCellLink> : null}</>}</div> },
  ];
  const editKind: FinanceCategoryKind = editing ? editing.kind : tab, hasFilter = Boolean(groupFilter || search || showDisabled);
  const handleReset = () => { setGroupFilter(''); setSearch(''); setShowDisabled(false); if (tableRef.current) tableRef.current.scrollTop = 0; };
  return (
    <UiListPage>
      <UiPageHeader title="费用与收入项目" actions={<UiButton type="primary" disabled={!canWrite} onClick={() => openEditor(null)}>+ 新增{tab === 'EXPENSE' ? '费用' : '收入'}项目</UiButton>} />
      <div className="nj-settings-tree-split">
        <aside className="nj-settings-tree" aria-label="收支分类树">
          <div className="nj-settings-tree-body">
            <div className="nj-settings-tree-title">收支分类</div>
            <button type="button" className={`nj-settings-tree-item${tab === 'EXPENSE' && !groupFilter ? ' is-active' : ''}`} aria-current={tab === 'EXPENSE' && !groupFilter ? 'page' : undefined} onClick={() => switchView('EXPENSE', '')}>
              <span className="nj-settings-tree-item__label">费用项目</span>
              <span className="nj-settings-tree-item__count">{expOn.length}</span>
            </button>
            <div className="nj-settings-tree-children">
              {STAT_GROUP_OPTIONS.map(o => (
                <button key={o.value} type="button" className={`nj-settings-tree-item nj-settings-tree-subitem${tab === 'EXPENSE' && groupFilter === o.value ? ' is-active' : ''}`} aria-current={tab === 'EXPENSE' && groupFilter === o.value ? 'true' : undefined} onClick={() => switchView('EXPENSE', o.value)}>
                  <span className="nj-settings-tree-item__label" title={o.label}>{o.label}</span>
                  <span className="nj-settings-tree-item__count">{groupCnt.get(o.value) ?? 0}</span>
                </button>
              ))}
            </div>
            <button type="button" className={`nj-settings-tree-item${tab === 'INCOME' ? ' is-active' : ''}`} aria-current={tab === 'INCOME' ? 'page' : undefined} onClick={() => switchView('INCOME', '')}>
              <span className="nj-settings-tree-item__label">收入项目</span>
              <span className="nj-settings-tree-item__count">{incOn.length}</span>
            </button>
          </div>
          <div className="nj-settings-tree-foot">费用 {expOn.length} · 收入 {incOn.length}</div>
        </aside>
        <div className="nj-settings-tree-main">
          <UiFilterRegion aria-label="收支项目筛选">
            <div className="nj-settings-inline-filter">
              <UiFilterField label="编码 / 名称 / 说明" htmlFor={searchId} className="nj-settings-inline-search">
                <UiFilterInput id={searchId} aria-label="搜索收支项目" placeholder="搜索项目编码、名称或说明" value={search} onChange={setSearch} />
              </UiFilterField>
              {totalOff > 0 ? <div className="nj-settings-check-field"><UiCheckbox checked={showDisabled} onChange={setShowDisabled}>显示已停用（{totalOff}）</UiCheckbox></div> : null}
              {hasFilter ? <UiButton onClick={handleReset}>重置</UiButton> : null}
            </div>
            {!canWrite || notice || error ? (
              <div className="nj-settings-alerts">
                {!canWrite ? <UiAlertBar tone="info" label="只读状态">当前账号仅可查看收支项目，保存修改未开放。</UiAlertBar> : null}
                {notice ? <UiAlertBar tone="success" label="操作完成" onClose={clearNotice}>{notice}</UiAlertBar> : null}
                {error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void load()}>重试</UiButton>}>{error}</UiAlertBar> : null}
              </div>
            ) : null}
          </UiFilterRegion>
          <UiDataTable<FinanceCategoryRecord>
            scrollRef={tableRef} ariaLabel="费用与收入项目列表" rows={visibleRows} columns={columns} rowKey={r => r.id} loading={loading && !seed}
            onRowClick={r => { if (!busy && !loading && !shouldIgnoreRowClick()) openEditor(r); }}
            empty={<UiEmpty message={error ? '收支项目尚未读取' : '暂无符合条件的项目'} actions={hasFilter ? <UiButton onClick={handleReset}>重置筛选</UiButton> : undefined} />}
          />
          <footer className="nj-theme nj-pagination-footer">
            <div className="nj-pagination-left">
              <span>
                共 {activeList.length} 项启用{tab === 'EXPENSE' ? '费用' : '收入'}项目
                {totalOff > 0 ? (showDisabled ? `，当前同时显示 ${disabledList.length} 项历史停用` : `（另有 ${totalOff} 项历史停用）`) : ''}
              </span>
            </div>
          </footer>
        </div>
      </div>
      {drawerOpen ? (
        <SettingsEditorDrawer
          visible
          title={editing ? `${editable ? '编辑' : '查看'}项目` : `新增${tab === 'EXPENSE' ? '费用' : '收入'}项目`}
          code={editing?.code}
          statusTag={editing ? <UiStatusTag tone={editing.enabled ? 'success' : 'neutral'} label={editing.enabled ? '正常' : '历史停用'} /> : undefined}
          dirty={dirty}
          autoFocusFirst={!editing}
          onCancel={() => withDirty(() => setDrawerOpen(false))}
          onOk={editable ? () => void save() : undefined}
          okLabel="保存"
          okLoading={busy}
          okDisabled={!editable || busy || (Boolean(editing) && !dirty)}
          okTitle={Boolean(editing) && !dirty ? '暂无未保存修改' : undefined}
          alerts={<>
            {!canWrite ? <UiAlertBar tone="info" label="只读状态">当前账号仅可查看，保存修改未开放。</UiAlertBar> : null}
            {canWrite && editing && !editing.enabled ? <UiAlertBar tone="info" label="历史停用">已停用项目仅支持查看；如需修改，请先在列表中恢复启用。</UiAlertBar> : null}
            {formErr ? <UiAlertBar tone="danger" label="保存失败">{formErr}</UiAlertBar> : null}
          </>}
          discardPrompt={{ visible: discardOpen, onKeepEditing: () => { setDiscardOpen(false); pendingRef.current = null; }, onDiscard: () => { const fn = pendingRef.current; pendingRef.current = null; setDiscardOpen(false); if (fn) fn(); else setDrawerOpen(false); } }}
        >
          {!editing ? <SettingsField title="项目编码" required error={fieldErrs.code}><UiFilterInput className="nj-settings-mono" aria-label="项目编码" value={draft.code} disabled={!editable || busy} placeholder="如 0316" autoComplete="off" onChange={code => { setDraft(p => ({ ...p, code })); setFieldErrs(p => ({ ...p, code: undefined })); }} /></SettingsField> : null}
          <SettingsField title="项目名称" required error={fieldErrs.name}><UiFilterInput aria-label="项目名称" value={draft.name} disabled={!editable || busy} placeholder="如 抖音投流推广费" autoComplete="off" onChange={name => { setDraft(p => ({ ...p, name })); setFieldErrs(p => ({ ...p, name: undefined })); }} /></SettingsField>
          {editKind === 'EXPENSE' ? <SettingsField title="利润表大类" required><UiSelect ariaLabel="利润表大类" value={draft.statGroup} choices={FORM_OPTS} showSearch={false} disabled={!editable || busy} onChange={v => { if (v) setDraft(p => ({ ...p, statGroup: v as FinanceStatGroup })); }} /></SettingsField> : null}
          <SettingsField title="经营利润表口径"><UiCheckbox checked={draft.includeInProfit} disabled={!editable || busy} onChange={includeInProfit => setDraft(p => ({ ...p, includeInProfit }))}>{editKind === 'EXPENSE' ? '计入「经营利润表」门店/经营支出（押金、保证金、还贷本金可取消勾选）' : '计入「经营利润表」其他经营收入（如利息、租金；贷款类请取消勾选）'}</UiCheckbox></SettingsField>
          <SettingsField title="用途说明（选填）"><UiFilterInput aria-label="用途说明" value={draft.description} disabled={!editable || busy} placeholder="帮助财务录单时快速对应" onChange={description => setDraft(p => ({ ...p, description }))} /></SettingsField>
        </SettingsEditorDrawer>
      ) : null}
      <UiModal visible={pendingToggle !== null} title={pendingToggle?.enabled ? '要停用这个收支项目吗？' : '要恢复启用这个收支项目吗？'} width={420} onCancel={() => { if (!busy) setPendingToggle(null); }}
        footer={<><UiButton disabled={busy} onClick={() => setPendingToggle(null)}>取消</UiButton><UiButton type="primary" status={pendingToggle?.enabled ? 'danger' : 'default'} loading={busy} onClick={() => void confirmToggle()}>{pendingToggle?.enabled ? '确认停用' : '确认恢复'}</UiButton></>}>
        <p className="nj-settings-modal-copy">{pendingToggle?.enabled ? `停用「${pendingToggle.name}」后，日常记账下拉将不再显示它；历史单据和经营利润表记录保持完整不断链。` : `恢复「${pendingToggle?.name ?? ''}」后，日常财务记账下拉将重新显示该项目。`}</p>
      </UiModal>
    </UiListPage>
  );
}
