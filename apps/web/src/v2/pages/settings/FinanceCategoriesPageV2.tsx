import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Input } from '@arco-design/web-react';
import type { FinanceCategoryRecord } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinanceCategoryKind, FinanceStatGroup } from '../../../../../../packages/domain/src/finance.ts';
import { createFinanceHttpClient, FinanceHttpError, STAT_GROUP_LABELS, STAT_GROUP_OPTIONS } from '../../../finance/client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiCheckbox, UiDataTable, UiEmpty, UiFilterInput, UiModal, UiSelect, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { SettingsEditorDrawer, SettingsField, SettingsKvCard, SettingsSplitWorkbench, type SettingsRailSection } from './SettingsShell.tsx';
import type { FinanceCategoriesRouteState } from './routes-core.ts';
import { canWriteSettings, makeRequestKey } from './settings-shared.ts';

interface Draft { readonly code: string; readonly name: string; readonly statGroup: FinanceStatGroup; readonly includeInProfit: boolean; readonly description: string }
const GROUP_OPTS = [{ value: 'ALL', label: '全部利润表大类' }, ...STAT_GROUP_OPTIONS.map(o => ({ value: o.value, label: o.label }))];
const FORM_OPTS = STAT_GROUP_OPTIONS.map(o => ({ value: o.value, label: o.label }));

export function FinanceCategoriesPageV2({ session, principal, configuration, initialRoute, registerLeaveGuard, onRouteChange }: V2RegisteredPageProps<FinanceCategoriesRouteState>) {
  const client = useMemo(() => createFinanceHttpClient(session.http), [session.http]), canWrite = canWriteSettings(principal, configuration, 'finance-categories');
  const [tab, setTab] = useState<FinanceCategoryKind>(initialRoute.tab);
  useEffect(() => { setTab(initialRoute.tab); }, [initialRoute]);
  const [items, setItems] = useState<readonly FinanceCategoryRecord[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
  const [showDisabled, setShowDisabled] = useState(false), [groupFilter, setGroupFilter] = useState(''), [search, setSearch] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false), [editing, setEditing] = useState<FinanceCategoryRecord | null>(null), [baseline, setBaseline] = useState<Draft | null>(null);
  const [draft, setDraft] = useState<Draft>({ code: '', name: '', statGroup: 'TRAVEL_OFFICE_TAX', includeInProfit: true, description: '' });
  const [fieldErrs, setFieldErrs] = useState<{ code?: string | undefined; name?: string | undefined }>({}), [formErr, setFormErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false), [pendingToggle, setPendingToggle] = useState<FinanceCategoryRecord | null>(null), pendingRef = useRef<(() => void) | null>(null), abortRef = useRef<AbortController | null>(null);
  const dirty = Boolean(drawerOpen && baseline && JSON.stringify(draft) !== JSON.stringify(baseline)), dirtyRef = useRef(false), busyRef = useRef(false);
  dirtyRef.current = dirty; busyRef.current = busy;

  useEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard(() => busyRef.current ? { canLeave: false, blockedTitle: '项目正在保存中', blockedReason: '系统正在提交收支项目修改，请稍等片刻再离开。' }
      : dirtyRef.current ? { canLeave: false, forceDiscard: () => { pendingRef.current = null; setDrawerOpen(false); setDiscardOpen(false); } } : { canLeave: true });
    return () => registerLeaveGuard(() => ({ canLeave: true }));
  }, [registerLeaveGuard]);

  const handleErr = useCallback((err: unknown, target: 'page' | 'form' = 'page') => {
    if (err instanceof FinanceHttpError) { if (err.kind === 'aborted') return; if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { session.onAccessFailure({ kind: err.kind }); return; } (target === 'form' ? setFormErr : setError)(err.message); return; }
    (target === 'form' ? setFormErr : setError)('加载收支项目失败，请重试。');
  }, [session]);
  const load = useCallback(async () => {
    abortRef.current?.abort(); const ac = new AbortController(); abortRef.current = ac; setLoading(true); setError(null);
    try { const d = await client.listCategories({ kind: 'ALL', enabled: 'ALL', search: '' }, ac.signal); if (!ac.signal.aborted) setItems(d); }
    catch (err) { if (!ac.signal.aborted) handleErr(err, 'page'); } finally { if (!ac.signal.aborted) setLoading(false); }
  }, [client, handleErr]);
  useEffect(() => { void load(); return () => abortRef.current?.abort(); }, [load]);

  const expOn = useMemo(() => items.filter(i => i.kind === 'EXPENSE' && i.enabled), [items]), expOff = useMemo(() => items.filter(i => i.kind === 'EXPENSE' && !i.enabled), [items]);
  const incOn = useMemo(() => items.filter(i => i.kind === 'INCOME' && i.enabled), [items]), incOff = useMemo(() => items.filter(i => i.kind === 'INCOME' && !i.enabled), [items]);
  const groupCnt = useMemo(() => { const m = new Map<FinanceStatGroup, number>(); for (const i of expOn) m.set(i.statGroup, (m.get(i.statGroup) ?? 0) + 1); return m; }, [expOn]);
  const filter = useCallback((ls: readonly FinanceCategoryRecord[]) => { const kw = search.trim().toLowerCase(); return ls.filter(i => (!groupFilter || tab !== 'EXPENSE' || i.statGroup === groupFilter) && (!kw || `${i.code} ${i.name} ${i.description ?? ''}`.toLowerCase().includes(kw))); }, [tab, groupFilter, search]);
  const activeList = useMemo(() => filter(tab === 'EXPENSE' ? expOn : incOn), [filter, tab, expOn, incOn]), disabledList = useMemo(() => filter(tab === 'EXPENSE' ? expOff : incOff), [filter, tab, expOff, incOff]);
  const visibleRows = useMemo(() => (showDisabled ? [...activeList, ...disabledList] : activeList), [showDisabled, activeList, disabledList]), totalOff = tab === 'EXPENSE' ? expOff.length : incOff.length;

  const withDirty = (fn: () => void) => { if (busy) return; if (dirty) { pendingRef.current = fn; setDiscardOpen(true); return; } fn(); };
  const switchView = (next: FinanceCategoryKind, grp = '') => withDirty(() => { setDrawerOpen(false); setTab(next); setShowDisabled(false); setGroupFilter(grp); onRouteChange({ tab: next }); });
  const openEditor = (it: FinanceCategoryRecord | null) => {
    if (!canWrite) return;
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
      if (editing) { await client.executeCategoryCommand({ action: 'EDIT', requestKey: makeRequestKey(), id: editing.id, expectedVersion: editing.version, name: draft.name.trim(), statGroup: editing.kind === 'INCOME' ? 'INCOME_OTHER' : draft.statGroup, includeInProfit: draft.includeInProfit, description: draft.description.trim() || null, enabled: editing.enabled }); setNotice(`已保存「${draft.name.trim()}」的修改。`); }
      else { await client.executeCategoryCommand({ action: 'CREATE', requestKey: makeRequestKey(), kind: tab, code: draft.code.trim(), name: draft.name.trim(), parentId: null, statGroup: tab === 'INCOME' ? 'INCOME_OTHER' : draft.statGroup, includeInProfit: draft.includeInProfit, description: draft.description.trim() || null, enabled: true }); setNotice(`已新增${tab === 'EXPENSE' ? '费用' : '收入'}项目「${draft.name.trim()}」。`); }
      setDrawerOpen(false); await load();
    } catch (err) { handleErr(err, 'form'); } finally { setBusy(false); }
  };
  const confirmToggle = async () => {
    const it = pendingToggle; if (!it || busy || !canWrite) return; setBusy(true); setError(null);
    try { await client.executeCategoryCommand({ action: it.enabled ? 'DISABLE' : 'RESTORE', requestKey: makeRequestKey(), id: it.id, expectedVersion: it.version }); setNotice(it.enabled ? `已停用「${it.name}」（保留历史单据展示）。` : `已恢复启用「${it.name}」。`); setPendingToggle(null); await load(); }
    catch (err) { handleErr(err, 'page'); setPendingToggle(null); } finally { setBusy(false); }
  };

  const sections: readonly SettingsRailSection[] = [{ key: 'cat', title: '收支分类树', items: [{ key: 'EXPENSE', label: '费用项目', meta: `${expOn.length}`, active: tab === 'EXPENSE' && !groupFilter, onSelect: () => switchView('EXPENSE', ''), children: STAT_GROUP_OPTIONS.map(o => ({ key: o.value, label: o.label, meta: `${groupCnt.get(o.value) ?? 0}`, active: tab === 'EXPENSE' && groupFilter === o.value, onSelect: () => switchView('EXPENSE', o.value) })) }, { key: 'INCOME', label: '收入项目', meta: `${incOn.length}`, active: tab === 'INCOME', onSelect: () => switchView('INCOME', '') }], note: '左侧直接按利润表大类筛选，数字为当前启用项目数。' }];
  const columns: readonly UiDataColumn<FinanceCategoryRecord>[] = [
    { key: 'code', header: '编码', className: 'nj-tabular nj-muted-cell', render: r => <span className="nj-settings-mono">{r.code}</span> },
    { key: 'name', header: '项目名称', render: r => <span className={r.enabled ? 'nj-settings-strong' : 'nj-settings-muted'}>{r.name}</span> },
    { key: 'statGroup', header: tab === 'EXPENSE' ? '利润表大类' : '利润表口径', render: r => !r.enabled ? <span className="nj-settings-muted">{STAT_GROUP_LABELS[r.statGroup]}</span> : tab === 'EXPENSE' ? <span>{STAT_GROUP_LABELS[r.statGroup]}{!r.includeInProfit ? <span className="nj-settings-city-chip">不计利润</span> : null}</span> : <UiStatusTag tone={r.includeInProfit ? 'success' : 'neutral'} label={r.includeInProfit ? '计入经营利润' : '不计经营利润'} /> },
    { key: 'status', header: '状态', render: r => <UiStatusTag tone={r.enabled ? 'success' : 'neutral'} label={r.enabled ? '启用' : '历史停用'} /> },
    { key: 'description', header: '说明', className: 'nj-settings-wrap-cell nj-muted-cell', render: r => r.description ?? '—' },
    { key: 'actions', header: '操作', render: r => <div className="nj-settings-row-actions">{r.enabled ? <><UiCellLink disabled={!canWrite || busy} onClick={() => openEditor(r)}>编辑</UiCellLink><UiCellLink className="nj-settings-link-danger" disabled={!canWrite || busy} onClick={() => setPendingToggle(r)}>停用</UiCellLink></> : <UiCellLink disabled={!canWrite || busy} onClick={() => setPendingToggle(r)}>恢复</UiCellLink>}</div> },
  ];
  const editKind: FinanceCategoryKind = editing ? editing.kind : tab, hasFilter = Boolean(groupFilter || search || showDisabled);
  return (
    <>
      <SettingsSplitWorkbench title="费用与收入项目" railAriaLabel="费用与收入项目分类树" sections={sections}
        headerActions={<UiButton type="primary" disabled={!canWrite} onClick={() => openEditor(null)}>+ 新增{tab === 'EXPENSE' ? '费用' : '收入'}项目</UiButton>}
        toolbar={<><div className="nj-settings-toolbar-fields">{tab === 'EXPENSE' ? <div className="nj-settings-select--wide"><UiSelect ariaLabel="利润表大类" value={groupFilter || 'ALL'} choices={GROUP_OPTS} showSearch={false} onChange={v => setGroupFilter(v === 'ALL' ? '' : v)} /></div> : null}<div className="nj-settings-search" style={{ width: 280 }}><UiFilterInput aria-label="搜索收支项目" placeholder="输入项目编码、名称或说明搜索…" value={search} onChange={setSearch} /></div>{totalOff > 0 ? <UiCheckbox checked={showDisabled} onChange={setShowDisabled}>显示已停用的历史旧项（{totalOff}）</UiCheckbox> : null}</div>{hasFilter ? <div className="nj-settings-toolbar-actions"><UiButton onClick={() => { setGroupFilter(''); setSearch(''); setShowDisabled(false); }}>重置</UiButton></div> : null}</>}
        hintStrip={<span>日常记账下拉默认只展示「启用」项目；已停用的历史旧项仅用于保留历史单据展示，确保历史报表不断链。</span>}
        banners={<>{notice ? <UiAlertBar tone="success" label="操作完成" onClose={() => setNotice(null)}>{notice}</UiAlertBar> : null}{error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void load()}>重试</UiButton>}>{error}</UiAlertBar> : null}</>}
        table={<UiDataTable<FinanceCategoryRecord> className="nj-settings-table-surface" ariaLabel="费用与收入项目列表" rows={visibleRows} columns={columns} rowKey={r => r.id} loading={loading} empty={<UiEmpty message={error ? '收支项目尚未读取' : '暂无符合条件的项目'} actions={hasFilter ? <UiButton onClick={() => { setGroupFilter(''); setSearch(''); setShowDisabled(false); }}>重置筛选</UiButton> : undefined} />} />}
        footer={<footer className="nj-settings-footer"><span>当前展示 <strong>{activeList.length}</strong> 项启用{tab === 'EXPENSE' ? '费用' : '收入'}项目{totalOff > 0 ? `（另保留 ${totalOff} 项停用历史旧项）` : ''}</span>{showDisabled && disabledList.length ? <span className="nj-settings-muted">含 {disabledList.length} 项历史停用记录</span> : null}</footer>} />
      {drawerOpen ? (
        <SettingsEditorDrawer visible size="compact" title={editing ? '编辑项目' : `新增${tab === 'EXPENSE' ? '费用' : '收入'}项目`} subtitle={editing ? editing.code : undefined} dirty={dirty}
          onCancel={() => withDirty(() => setDrawerOpen(false))} onOk={() => void save()} okLabel="保存" okLoading={busy} okDisabled={!canWrite || busy || (Boolean(editing) && !dirty)} footerLeft={editing ? `版本 v${editing.version}` : '保存后立即在财务记账下拉中可选'} alerts={formErr ? <UiAlertBar tone="danger" label="保存失败">{formErr}</UiAlertBar> : null}
          formContent={<>
            <SettingsField title="项目编码" required error={fieldErrs.code}><Input className="nj-settings-field-input nj-settings-mono" aria-label="项目编码" value={draft.code} disabled={Boolean(editing) || busy} placeholder="如 0316" autoComplete="off" onChange={code => { setDraft(p => ({ ...p, code })); setFieldErrs(p => ({ ...p, code: undefined })); }} /></SettingsField>
            <SettingsField title="项目名称" required error={fieldErrs.name}><Input className="nj-settings-field-input" aria-label="项目名称" value={draft.name} disabled={busy} placeholder="如 抖音投流推广费" autoComplete="off" onChange={name => { setDraft(p => ({ ...p, name })); setFieldErrs(p => ({ ...p, name: undefined })); }} /></SettingsField>
            {editKind === 'EXPENSE' ? <SettingsField title="利润表大类" required><UiSelect ariaLabel="利润表大类" value={draft.statGroup} choices={FORM_OPTS} showSearch={false} disabled={busy} onChange={v => { if (v) setDraft(p => ({ ...p, statGroup: v as FinanceStatGroup })); }} /></SettingsField> : null}
            <SettingsField title="经营利润表口径"><UiCheckbox checked={draft.includeInProfit} disabled={busy} onChange={includeInProfit => setDraft(p => ({ ...p, includeInProfit }))}>{editKind === 'EXPENSE' ? '计入「经营利润表」门店/经营支出（押金、保证金、还贷本金可取消勾选）' : '计入「经营利润表」其他经营收入（如利息、租金；贷款类请取消勾选）'}</UiCheckbox></SettingsField>
            <SettingsField title="用途说明（选填）"><Input className="nj-settings-field-input" aria-label="用途说明" value={draft.description} disabled={busy} placeholder="帮助财务录单时快速对应" onChange={description => setDraft(p => ({ ...p, description }))} /></SettingsField>
          </>}
          asideContent={<SettingsKvCard title="利润表与记账效果预览" rows={[['收支性质', editKind === 'EXPENSE' ? '费用支出' : '其他收入'], ['利润表归属', draft.includeInProfit ? (editKind === 'EXPENSE' ? STAT_GROUP_LABELS[draft.statGroup] : '其他经营收入') : '不计入经营利润表'], ['日常记账下拉', editing && !editing.enabled ? '已隐藏（历史停用）' : '立即可选']]} note={draft.includeInProfit ? '记账选择该项目后，金额会自动归入对应经营利润表栏目。' : '仅记录资金流水与账户余额，不会影响当期经营利润测算。'} />}
          discardPrompt={{ visible: discardOpen, onKeepEditing: () => { setDiscardOpen(false); pendingRef.current = null; }, onDiscard: () => { const fn = pendingRef.current; pendingRef.current = null; setDiscardOpen(false); if (fn) fn(); else setDrawerOpen(false); } }} />
      ) : null}
      <UiModal visible={pendingToggle !== null} title={pendingToggle?.enabled ? '要停用这个收支项目吗？' : '要恢复启用这个收支项目吗？'} width={420} onCancel={() => { if (!busy) setPendingToggle(null); }}
        footer={<><UiButton disabled={busy} onClick={() => setPendingToggle(null)}>取消</UiButton><UiButton type="primary" status={pendingToggle?.enabled ? 'danger' : 'default'} loading={busy} onClick={() => void confirmToggle()}>{pendingToggle?.enabled ? '确认停用' : '确认恢复'}</UiButton></>}>
        <p style={{ margin: 0 }}>{pendingToggle?.enabled ? `停用「${pendingToggle.name}」后，日常记账下拉将不再显示它；历史单据和经营利润表记录保持完整不断链。` : `恢复「${pendingToggle?.name ?? ''}」后，日常财务记账下拉将重新显示该项目。`}</p>
      </UiModal>
    </>
  );
}
