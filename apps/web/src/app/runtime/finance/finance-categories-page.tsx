import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FinanceCategoryRecord } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinanceCategoryKind, FinanceStatGroup } from '../../../../../../packages/domain/src/finance.ts';
import {
  FinanceHttpError,
  STAT_GROUP_LABELS,
  STAT_GROUP_OPTIONS,
  type FinanceHttpClient,
} from '../../../finance/client.ts';

export function FinanceCategoriesSettingsPage(props: {
  readonly client: FinanceHttpClient;
  readonly newRequestKey: () => string;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  readonly notify: (message: string) => void;
}) {
  const { client, newRequestKey, onAccessFailure, notify } = props;
  const [tab, setTab] = useState<FinanceCategoryKind>('EXPENSE');
  const [items, setItems] = useState<readonly FinanceCategoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showDisabled, setShowDisabled] = useState(false);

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
      if (err.kind === 'unauthenticated' || err.kind === 'forbidden') {
        onAccessFailure(err.kind);
        return;
      }
      setError(err.message);
    } else {
      setError('加载收支项目失败');
    }
  }, [onAccessFailure]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await client.listCategories({ kind: 'ALL', enabled: 'ALL', search: '' });
      setItems(list);
    } catch (err) {
      handleErr(err);
    } finally {
      setLoading(false);
    }
  }, [client, handleErr]);

  useEffect(() => { void load(); }, [load]);

  const expenseEnabled = useMemo(() => items.filter(i => i.kind === 'EXPENSE' && i.enabled), [items]);
  const expenseDisabled = useMemo(() => items.filter(i => i.kind === 'EXPENSE' && !i.enabled), [items]);
  const incomeEnabled = useMemo(() => items.filter(i => i.kind === 'INCOME' && i.enabled), [items]);
  const incomeDisabled = useMemo(() => items.filter(i => i.kind === 'INCOME' && !i.enabled), [items]);

  const activeList = tab === 'EXPENSE' ? expenseEnabled : incomeEnabled;
  const disabledList = tab === 'EXPENSE' ? expenseDisabled : incomeDisabled;

  const openCreate = () => {
    setEditing(null);
    setCode('');
    setName('');
    setStatGroup(tab === 'INCOME' ? 'INCOME_OTHER' : 'TRAVEL_OFFICE_TAX');
    setIncludeInProfit(true);
    setDescription('');
    setModalOpen(true);
  };

  const openEdit = (item: FinanceCategoryRecord) => {
    setEditing(item);
    setCode(item.code);
    setName(item.name);
    setStatGroup(item.statGroup);
    setIncludeInProfit(item.includeInProfit);
    setDescription(item.description ?? '');
    setModalOpen(true);
  };

  const saveModal = async () => {
    if (busy) return;
    if (!name.trim()) { setError('请填写项目名称'); return; }
    if (!editing && !code.trim()) { setError('请填写项目编码'); return; }
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        await client.executeCategoryCommand({
          action: 'EDIT',
          requestKey: newRequestKey(),
          id: editing.id,
          expectedVersion: editing.version,
          name: name.trim(),
          statGroup: editing.kind === 'INCOME' ? 'INCOME_OTHER' : statGroup,
          includeInProfit,
          description: description.trim() || null,
          enabled: editing.enabled,
        });
        notify('已保存修改');
      } else {
        await client.executeCategoryCommand({
          action: 'CREATE',
          requestKey: newRequestKey(),
          kind: tab,
          code: code.trim(),
          name: name.trim(),
          parentId: null,
          statGroup: tab === 'INCOME' ? 'INCOME_OTHER' : statGroup,
          includeInProfit,
          description: description.trim() || null,
          enabled: true,
        });
        notify('已新增项目');
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const toggleEnabled = async (item: FinanceCategoryRecord) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.executeCategoryCommand({
        action: item.enabled ? 'DISABLE' : 'RESTORE',
        requestKey: newRequestKey(),
        id: item.id,
        expectedVersion: item.version,
      });
      notify(item.enabled ? `已停用「${item.name}」（保留历史单据）` : `已恢复启用「${item.name}」`);
      await load();
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="fin-workbench">
      <div className="fin-tabs-bar">
        <div className="fin-tabs">
          <button type="button" className={`fin-tab ${tab === 'EXPENSE' ? 'active' : ''}`} onClick={() => { setTab('EXPENSE'); setShowDisabled(false); }}>
            费用项目 <span className="fin-tab-cnt">{expenseEnabled.length}</span>
          </button>
          <button type="button" className={`fin-tab ${tab === 'INCOME' ? 'active' : ''}`} onClick={() => { setTab('INCOME'); setShowDisabled(false); }}>
            收入项目 <span className="fin-tab-cnt">{incomeEnabled.length}</span>
          </button>
        </div>
        <div className="fin-actions">
          <button type="button" className="btn primary" onClick={openCreate}>+ 新增{tab === 'EXPENSE' ? '费用' : '收入'}项目</button>
        </div>
      </div>

      {error && <div className="fin-impact-bar error" style={{ margin: '10px 16px 0' }}>{error}</div>}

      <div className="fin-table-wrap">
        <table className="fin-table">
          <thead>
            <tr>
              <th style={{ width: 110 }}>项目编码</th>
              <th style={{ width: 220 }}>项目名称</th>
              <th style={{ width: 140 }}>{tab === 'EXPENSE' ? '利润表大类' : '利润表口径'}</th>
              <th style={{ width: 100 }}>状态</th>
              <th>说明</th>
              <th style={{ width: 110 }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={6} className="fin-muted" style={{ textAlign: 'center', padding: 28 }}>正在加载…</td></tr>
            ) : activeList.length === 0 ? (
              <tr><td colSpan={6} className="fin-muted" style={{ textAlign: 'center', padding: 28 }}>暂无启用项目</td></tr>
            ) : activeList.map(item => (
              <tr key={item.id}>
                <td>{item.code}</td>
                <td><strong>{item.name}</strong></td>
                <td>
                  {tab === 'EXPENSE'
                    ? (
                      <>
                        {STAT_GROUP_LABELS[item.statGroup]}
                        {!item.includeInProfit && <span className="fin-tag gray" style={{ marginLeft: 6 }}>不计利润</span>}
                      </>
                    )
                    : item.includeInProfit
                      ? <span className="fin-tag green">计入经营利润</span>
                      : <span className="fin-tag gray">不计经营利润</span>}
                </td>
                <td><span className="fin-tag green">启用</span></td>
                <td className="fin-muted fin-wrap">{item.description ?? '—'}</td>
                <td>
                  <button type="button" className="fin-link-btn" onClick={() => openEdit(item)}>编辑</button>
                  <button type="button" className="fin-link-btn" disabled={busy} onClick={() => void toggleEnabled(item)}>停用</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {disabledList.length > 0 && (
        <>
          <div className="fin-collapsed-toggle">
            <span>已停用的历史旧项共 <strong>{disabledList.length}</strong> 个（仅用于保留历史单据展示，录单下拉框不出现）</span>
            <button type="button" className="fin-link-btn" onClick={() => setShowDisabled(v => !v)}>
              {showDisabled ? '收起历史旧项' : `查看已停用的 ${disabledList.length} 个历史旧项`}
            </button>
          </div>
          {showDisabled && (
            <div className="fin-table-wrap" style={{ maxHeight: 280, overflowY: 'auto', borderTop: '1px solid var(--ca-line-subtle)' }}>
              <table className="fin-table">
                <tbody>
                  {disabledList.map(item => (
                    <tr key={item.id}>
                      <td style={{ width: 110 }} className="fin-muted">{item.code}</td>
                      <td style={{ width: 220 }} className="fin-muted">{item.name}</td>
                      <td style={{ width: 140 }} className="fin-muted">{STAT_GROUP_LABELS[item.statGroup]}</td>
                      <td style={{ width: 100 }}><span className="fin-tag gray">已停用·留历史</span></td>
                      <td className="fin-muted fin-wrap">{item.description ?? '—'}</td>
                      <td style={{ width: 110 }}>
                        <button type="button" className="fin-link-btn" disabled={busy} onClick={() => void toggleEnabled(item)}>恢复</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {modalOpen && (
        <div className="fin-modal-backdrop" onClick={() => !busy && setModalOpen(false)}>
          <div className="fin-modal" onClick={e => e.stopPropagation()}>
            <div className="fin-modal-head">
              <h3>{editing ? '编辑项目' : `新增${tab === 'EXPENSE' ? '费用' : '收入'}项目`}</h3>
              <button type="button" className="btn" disabled={busy} onClick={() => setModalOpen(false)}>✕</button>
            </div>
            <div className="fin-modal-body">
              <div className="fin-grid-2">
                <div className="fin-field">
                  <label>* 项目编码</label>
                  <input className="fin-input" value={code} disabled={!!editing} onChange={e => setCode(e.target.value)} placeholder="如 0316" />
                </div>
                <div className="fin-field">
                  <label>* 项目名称</label>
                  <input className="fin-input" value={name} onChange={e => setName(e.target.value)} placeholder="如 抖音投流推广费" />
                </div>
              </div>
              {(editing ? editing.kind : tab) === 'EXPENSE' && (
                <div className="fin-field">
                  <label>* 利润表大类</label>
                  <select className="fin-select" value={statGroup} onChange={e => setStatGroup(e.target.value as FinanceStatGroup)}>
                    {STAT_GROUP_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                  </select>
                </div>
              )}
              <label className="fin-check-label">
                <input type="checkbox" checked={includeInProfit} onChange={e => setIncludeInProfit(e.target.checked)} />
                {(editing ? editing.kind : tab) === 'EXPENSE'
                  ? '计入「经营利润表」门店/经营支出（押金、保证金、还贷本金可取消勾选）'
                  : '计入「经营利润表」其他经营收入（如利息、租金；贷款类请取消勾选）'}
              </label>
              <div className="fin-field">
                <label>用途说明（选填）</label>
                <input className="fin-input" value={description} onChange={e => setDescription(e.target.value)} placeholder="帮助财务录单时快速对应" />
              </div>
            </div>
            <div className="fin-modal-foot">
              <button type="button" className="btn" disabled={busy} onClick={() => setModalOpen(false)}>取消</button>
              <button type="button" className="btn primary" disabled={busy} onClick={() => void saveModal()}>{busy ? '保存中…' : '保存'}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
