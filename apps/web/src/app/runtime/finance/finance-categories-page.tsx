import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FinanceCategoryRecord } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinanceCategoryKind, FinanceStatGroup } from '../../../../../../packages/domain/src/finance.ts';
import { FinanceHttpError, STAT_GROUP_LABELS, STAT_GROUP_OPTIONS, type FinanceHttpClient } from '../../../finance/client.ts';
import { FinanceSearchSelect, type FinanceSelectOption } from './finance-pickers.tsx';

export function FinanceCategoriesSettingsPage(props: {
  readonly client: FinanceHttpClient; readonly newRequestKey: () => string;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void; readonly notify: (message: string) => void;
}) {
  const { client, newRequestKey, onAccessFailure, notify } = props;
  const [tab, setTab] = useState<FinanceCategoryKind>('EXPENSE');
  const [items, setItems] = useState<readonly FinanceCategoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showDisabled, setShowDisabled] = useState(false);
  const [groupFilter, setGroupFilter] = useState('');
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<FinanceCategoryRecord | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [statGroup, setStatGroup] = useState<FinanceStatGroup>('TRAVEL_OFFICE_TAX');
  const [includeInProfit, setIncludeInProfit] = useState(true);
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);

  const handleErr = useCallback((err: unknown) => {
    if (err instanceof FinanceHttpError) {
      if (err.kind === 'aborted') return;
      if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { onAccessFailure(err.kind); return; }
      setError(err.message);
    } else setError('加载收支项目失败');
  }, [onAccessFailure]);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setItems(await client.listCategories({ kind: 'ALL', enabled: 'ALL', search: '' })); }
    catch (err) { handleErr(err); }
    finally { setLoading(false); }
  }, [client, handleErr]);

  useEffect(() => { void load(); }, [load]);

  const expenseEnabled = useMemo(() => items.filter(i => i.kind === 'EXPENSE' && i.enabled), [items]);
  const expenseDisabled = useMemo(() => items.filter(i => i.kind === 'EXPENSE' && !i.enabled), [items]);
  const incomeEnabled = useMemo(() => items.filter(i => i.kind === 'INCOME' && i.enabled), [items]);
  const incomeDisabled = useMemo(() => items.filter(i => i.kind === 'INCOME' && !i.enabled), [items]);
  const groupOptions = useMemo<readonly FinanceSelectOption[]>(() => STAT_GROUP_OPTIONS.map(o => ({ value: o.value, label: o.label })), []);

  const filterList = useCallback((list: readonly FinanceCategoryRecord[]) => {
    const kw = search.trim().toLowerCase();
    return list.filter(i => (!groupFilter || tab !== 'EXPENSE' || i.statGroup === groupFilter) && (!kw || `${i.code} ${i.name} ${i.description ?? ''}`.toLowerCase().includes(kw)));
  }, [tab, groupFilter, search]);

  const activeList = useMemo(() => filterList(tab === 'EXPENSE' ? expenseEnabled : incomeEnabled), [filterList, tab, expenseEnabled, incomeEnabled]);
  const disabledList = useMemo(() => filterList(tab === 'EXPENSE' ? expenseDisabled : incomeDisabled), [filterList, tab, expenseDisabled, incomeDisabled]);
  const totalDisabledForTab = tab === 'EXPENSE' ? expenseDisabled.length : incomeDisabled.length;

  const openCreate = () => { setEditing(null); setCode(''); setName(''); setStatGroup(tab === 'INCOME' ? 'INCOME_OTHER' : 'TRAVEL_OFFICE_TAX'); setIncludeInProfit(true); setDescription(''); setModalOpen(true); };
  const openEdit = (item: FinanceCategoryRecord) => { setEditing(item); setCode(item.code); setName(item.name); setStatGroup(item.statGroup); setIncludeInProfit(item.includeInProfit); setDescription(item.description ?? ''); setModalOpen(true); };

  const saveModal = async () => {
    if (busy) return;
    if (!name.trim()) { setError('请填写项目名称'); return; }
    if (!editing && !code.trim()) { setError('请填写项目编码'); return; }
    setBusy(true); setError(null);
    try {
      if (editing) {
        await client.executeCategoryCommand({ action: 'EDIT', requestKey: newRequestKey(), id: editing.id, expectedVersion: editing.version, name: name.trim(), statGroup: editing.kind === 'INCOME' ? 'INCOME_OTHER' : statGroup, includeInProfit, description: description.trim() || null, enabled: editing.enabled });
        notify('已保存修改');
      } else {
        await client.executeCategoryCommand({ action: 'CREATE', requestKey: newRequestKey(), kind: tab, code: code.trim(), name: name.trim(), parentId: null, statGroup: tab === 'INCOME' ? 'INCOME_OTHER' : statGroup, includeInProfit, description: description.trim() || null, enabled: true });
        notify('已新增项目');
      }
      setModalOpen(false); await load();
    } catch (err) { handleErr(err); }
    finally { setBusy(false); }
  };

  const toggleEnabled = async (item: FinanceCategoryRecord) => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      await client.executeCategoryCommand({ action: item.enabled ? 'DISABLE' : 'RESTORE', requestKey: newRequestKey(), id: item.id, expectedVersion: item.version });
      notify(item.enabled ? `已停用「${item.name}」（保留历史单据）` : `已恢复启用「${item.name}」`);
      await load();
    } catch (err) { handleErr(err); }
    finally { setBusy(false); }
  };

  return (
    <section className="tc-list fin-page">
      <div className="fin-head">
        <h1>费用与收入项目</h1>
        <div className="fin-actions"><button type="button" className="btn primary" onClick={openCreate}>+ 新增{tab === 'EXPENSE' ? '费用' : '收入'}项目</button></div>
      </div>
      <div className="fin-tabs-nav">
        <div className="fin-tabs">
          <button type="button" className={`fin-tab ${tab === 'EXPENSE' ? 'active' : ''}`} onClick={() => { setTab('EXPENSE'); setShowDisabled(false); setGroupFilter(''); }}>
            费用项目 <span className="fin-tab-cnt">{expenseEnabled.length} 启用{expenseDisabled.length > 0 ? ` / ${expenseDisabled.length} 历史停用` : ''}</span>
          </button>
          <button type="button" className={`fin-tab ${tab === 'INCOME' ? 'active' : ''}`} onClick={() => { setTab('INCOME'); setShowDisabled(false); setGroupFilter(''); }}>
            收入项目 <span className="fin-tab-cnt">{incomeEnabled.length}</span>
          </button>
        </div>
      </div>
      <div className="fin-filters">
        {tab === 'EXPENSE' && <FinanceSearchSelect options={groupOptions} value={groupFilter} onChange={setGroupFilter} allLabel="全部利润表大类" searchable={false} width={168} popupMinWidth={200} ariaLabel="利润表大类" />}
        <input className="fin-input fin-search-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="输入项目编码、名称或说明搜索…" aria-label="搜索收支项目" />
        {totalDisabledForTab > 0 && <label className="fin-check-label"><input type="checkbox" checked={showDisabled} onChange={e => setShowDisabled(e.target.checked)} />显示已停用的历史旧项（{totalDisabledForTab}）</label>}
        {(groupFilter || search || showDisabled) && <div className="fin-filter-actions"><button type="button" className="btn" onClick={() => { setGroupFilter(''); setSearch(''); setShowDisabled(false); }}>重置</button></div>}
      </div>
      <div className="fin-query-note"><span>日常记账下拉默认只展示「启用」项目；已停用的历史旧项仅用于保留历史单据展示，确保历史报表不断链。</span></div>
      {error && <div className="fin-impact-bar error">{error}</div>}
      <div className="fin-table-wrap">
        <table className="fin-table">
          <thead><tr><th style={{ width: 110 }}>编码</th><th style={{ width: 220 }}>项目名称</th><th style={{ width: 150 }}>{tab === 'EXPENSE' ? '利润表大类' : '利润表口径'}</th><th style={{ width: 96 }}>状态</th><th>说明</th><th className="fin-center" style={{ width: 110 }}>操作</th></tr></thead>
          <tbody>
            {loading ? <tr><td colSpan={6} className="fin-muted fin-center" style={{ padding: 28 }}>正在加载…</td></tr>
              : activeList.length === 0 && (!showDisabled || disabledList.length === 0) ? <tr><td colSpan={6} className="fin-muted fin-center" style={{ padding: 28 }}>暂无符合条件的项目</td></tr>
              : <>
                {activeList.map(item => (
                  <tr key={item.id}>
                    <td className="fin-muted">{item.code}</td><td><strong>{item.name}</strong></td>
                    <td>{tab === 'EXPENSE' ? <>{STAT_GROUP_LABELS[item.statGroup]}{!item.includeInProfit && <span className="fin-tag sm gray" style={{ marginLeft: 6 }}>不计利润</span>}</> : item.includeInProfit ? <span className="fin-tag green">计入经营利润</span> : <span className="fin-tag gray">不计经营利润</span>}</td>
                    <td><span className="fin-tag green">启用</span></td><td className="fin-muted fin-wrap">{item.description ?? '—'}</td>
                    <td className="fin-center"><button type="button" className="fin-link-btn" onClick={() => openEdit(item)}>编辑</button><button type="button" className="fin-link-btn" disabled={busy} onClick={() => void toggleEnabled(item)}>停用</button></td>
                  </tr>
                ))}
                {showDisabled && disabledList.map(item => (
                  <tr key={item.id}>
                    <td className="fin-muted">{item.code}</td><td className="fin-muted">{item.name}</td><td className="fin-muted">{STAT_GROUP_LABELS[item.statGroup]}</td>
                    <td><span className="fin-tag gray">历史停用</span></td><td className="fin-muted fin-wrap">{item.description ?? '—'}</td>
                    <td className="fin-center"><button type="button" className="fin-link-btn" disabled={busy} onClick={() => void toggleEnabled(item)}>恢复</button></td>
                  </tr>
                ))}
              </>}
          </tbody>
        </table>
      </div>
      <div className="fin-foot"><div className="fin-totals"><span>当前展示 <strong>{activeList.length}</strong> 项启用{tab === 'EXPENSE' ? '费用' : '收入'}项目{totalDisabledForTab > 0 ? `（另保留 ${totalDisabledForTab} 项停用历史旧项）` : ''}</span></div></div>
      {modalOpen && (
        <div className="fin-modal-backdrop" onClick={() => !busy && setModalOpen(false)}>
          <div className="fin-modal" onClick={e => e.stopPropagation()}>
            <div className="fin-modal-head"><h3>{editing ? '编辑项目' : `新增${tab === 'EXPENSE' ? '费用' : '收入'}项目`}</h3><button type="button" className="btn" disabled={busy} onClick={() => setModalOpen(false)}>✕</button></div>
            <div className="fin-modal-body">
              <div className="fin-grid-2">
                <div className="fin-field"><label>项目编码<span className="fin-req">*</span></label><input className="fin-input is-white" value={code} disabled={!!editing} onChange={e => setCode(e.target.value)} placeholder="如 0316" /></div>
                <div className="fin-field"><label>项目名称<span className="fin-req">*</span></label><input className="fin-input is-white" value={name} onChange={e => setName(e.target.value)} placeholder="如 抖音投流推广费" /></div>
              </div>
              {(editing ? editing.kind : tab) === 'EXPENSE' && (
                <div className="fin-field"><label>利润表大类<span className="fin-req">*</span></label><select className="fin-select is-white" value={statGroup} onChange={e => setStatGroup(e.target.value as FinanceStatGroup)}>{STAT_GROUP_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}</select></div>
              )}
              <label className="fin-check-label"><input type="checkbox" checked={includeInProfit} onChange={e => setIncludeInProfit(e.target.checked)} />{(editing ? editing.kind : tab) === 'EXPENSE' ? '计入「经营利润表」门店/经营支出（押金、保证金、还贷本金可取消勾选）' : '计入「经营利润表」其他经营收入（如利息、租金；贷款类请取消勾选）'}</label>
              <div className="fin-field"><label>用途说明（选填）</label><input className="fin-input is-white" value={description} onChange={e => setDescription(e.target.value)} placeholder="帮助财务录单时快速对应" /></div>
            </div>
            <div className="fin-modal-foot"><button type="button" className="btn" disabled={busy} onClick={() => setModalOpen(false)}>取消</button><button type="button" className="btn primary" disabled={busy} onClick={() => void saveModal()}>{busy ? '保存中…' : '保存'}</button></div>
          </div>
        </div>
      )}
    </section>
  );
}
