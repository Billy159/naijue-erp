import { useEffect, useRef, useState } from 'react';
import {
  FinanceHttpError,
  STAT_GROUP_LABELS,
  type FinanceHttpClient,
} from '../../../finance/client.ts';
import type { FinanceCategoryRecord } from '../../../../../../packages/application/src/finance-ports.ts';
import {
  FINANCE_STAT_GROUPS,
  type FinanceCategoryKind,
  type FinanceStatGroup,
} from '../../../../../../packages/domain/src/finance.ts';

export interface FinanceCategoriesPageProps {
  readonly client: FinanceHttpClient;
  readonly newRequestKey: () => string;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  readonly notify?: ((message: string) => void) | undefined;
}

export function FinanceCategoriesSettingsPage({ client, newRequestKey, onAccessFailure, notify }: FinanceCategoriesPageProps) {
  const [draft, setDraft] = useState({ kind: 'EXPENSE' as FinanceCategoryKind | 'ALL', statGroup: 'ALL' as FinanceStatGroup | 'ALL', enabled: 'ALL' as 'ALL' | 'ENABLED' | 'DISABLED', search: '' });
  const [rows, setRows] = useState<readonly FinanceCategoryRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ mode: 'CREATE' | 'EDIT'; record: FinanceCategoryRecord | null; kind: FinanceCategoryKind; code: string; name: string; statGroup: FinanceStatGroup; enabled: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);
  const pendingRequestRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const load = async (q: typeof draft) => {
    setLoading(true); setError(null);
    try {
      const list = await client.listCategories({ kind: q.kind, statGroup: q.statGroup, enabled: q.enabled, search: q.search.trim() });
      setRows(list);
    } catch (err) {
      if (err instanceof FinanceHttpError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) onAccessFailure(err.kind);
      setError(err instanceof Error ? err.message : '读取收支项目失败');
    } finally { setLoading(false); }
  };

  useEffect(() => { void load(draft); }, []);

  const submitForm = async () => {
    if (!editing || saving) return;
    if (!editing.name.trim() || (editing.mode === 'CREATE' && !editing.code.trim())) {
      setFormErr('请填写编码与项目名称'); return;
    }
    setSaving(true); setFormErr(null);
    const payload = editing.mode === 'CREATE'
      ? {
          action: 'CREATE' as const,
          kind: editing.kind,
          code: editing.code.trim(),
          name: editing.name.trim(),
          parentId: null,
          statGroup: editing.kind === 'INCOME' ? ('INCOME_OTHER' as const) : editing.statGroup,
          enabled: editing.enabled,
        }
      : {
          action: 'EDIT' as const,
          id: editing.record?.id ?? '',
          expectedVersion: editing.record?.version ?? 0,
          name: editing.name.trim(),
          statGroup: editing.record?.kind === 'INCOME' ? ('INCOME_OTHER' as const) : editing.statGroup,
          enabled: editing.enabled,
        };
    const fingerprint = JSON.stringify(payload);
    const requestKey = pendingRequestRef.current?.fingerprint === fingerprint
      ? pendingRequestRef.current.key
      : newRequestKey();
    pendingRequestRef.current = { fingerprint, key: requestKey };
    try {
      if (payload.action === 'CREATE') {
        await client.executeCategoryCommand({ ...payload, requestKey });
        notify?.('收支项目已新增。');
      } else if (editing.record) {
        await client.executeCategoryCommand({ ...payload, requestKey });
        notify?.('收支项目已更新。');
      }
      pendingRequestRef.current = null;
      setEditing(null);
      await load(draft);
    } catch (err) {
      if (err instanceof FinanceHttpError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) onAccessFailure(err.kind);
      if (err instanceof FinanceHttpError && (err.kind === 'invalid' || err.kind === 'conflict' || err.kind === 'forbidden' || err.kind === 'unauthenticated' || err.kind === 'not-found')) {
        pendingRequestRef.current = null;
      }
      setFormErr(err instanceof Error ? err.message : '保存失败');
    } finally { setSaving(false); }
  };

  return (
    <div className="fin-page" data-finance-view="finance-categories">
      <div className="fin-head">
        <div>
          <h1>费用与收入项目</h1>
          <div className="fin-sub">保留原 T+ 全部 159 个费用项目与收入项目，支持新增、重命名、调整统计归类或停用</div>
        </div>
        <div className="fin-actions">
          <button className="btn primary" type="button" onClick={() => { setFormErr(null); setEditing({ mode: 'CREATE', record: null, kind: 'EXPENSE', code: '', name: '', statGroup: 'TRAVEL_OFFICE_TAX', enabled: true }); }}>+ 新增收支项目</button>
        </div>
      </div>

      <div className="fin-card">
        <div className="fin-tabs">
          {(['EXPENSE', 'INCOME', 'ALL'] as const).map(k => (
            <button key={k} type="button" className={`fin-tab ${draft.kind === k ? 'active' : ''}`} onClick={() => { const next = { ...draft, kind: k }; setDraft(next); void load(next); }}>
              {k === 'EXPENSE' ? '费用项目' : k === 'INCOME' ? '收入项目' : '全部项目'}
            </button>
          ))}
        </div>
        <div className="fin-toolbar">
          <div className="fin-filters">
            <div className="fin-field" style={{ minWidth: 220 }}><label>关键词</label><input className="fin-input" placeholder="按编码或名称搜索…" value={draft.search} onChange={e => setDraft(v => ({ ...v, search: e.target.value }))} /></div>
            <div className="fin-field">
              <label>报表统计归类</label>
              <select className="fin-select" value={draft.statGroup} onChange={e => setDraft(v => ({ ...v, statGroup: e.target.value as FinanceStatGroup | 'ALL' }))}>
                <option value="ALL">全部归类</option>
                {FINANCE_STAT_GROUPS.map(g => <option key={g} value={g}>{STAT_GROUP_LABELS[g]}</option>)}
              </select>
            </div>
            <div className="fin-field">
              <label>状态</label>
              <select className="fin-select" value={draft.enabled} onChange={e => setDraft(v => ({ ...v, enabled: e.target.value as 'ALL' | 'ENABLED' | 'DISABLED' }))}>
                <option value="ALL">全部</option>
                <option value="ENABLED">正常</option>
                <option value="DISABLED">已停用</option>
              </select>
            </div>
          </div>
          <div className="fin-actions">
            <button className="btn primary" type="button" disabled={loading} onClick={() => void load(draft)}>查询</button>
            <button className="btn" type="button" disabled={loading} onClick={() => { const blank = { kind: 'EXPENSE' as const, statGroup: 'ALL' as const, enabled: 'ALL' as const, search: '' }; setDraft(blank); void load(blank); }}>重置</button>
          </div>
        </div>
      </div>

      {error && <div className="fin-banner danger" role="alert">{error}</div>}

      <div className="fin-card">
        <div className="fin-sub" style={{ marginBottom: 8 }}>当前共显示 {rows.length} 个项目</div>
        <div className="fin-table-wrap">
          <table className="fin-table">
            <thead>
              <tr><th>编码</th><th>项目名称</th><th>性质</th><th>统计大类</th><th>上级分类</th><th>状态</th><th>操作</th></tr>
            </thead>
            <tbody>
              {loading && <tr><td colSpan={7}>正在读取收支项目…</td></tr>}
              {!loading && rows.length === 0 && <tr><td colSpan={7}>暂无匹配项目。</td></tr>}
              {!loading && rows.map(row => (
                <tr key={row.id}>
                  <td>{row.code}</td>
                  <td><strong>{row.name}</strong></td>
                  <td>{row.kind === 'EXPENSE' ? '费用支出' : '其他收入'}</td>
                  <td>{STAT_GROUP_LABELS[row.statGroup]}</td>
                  <td>{row.parentName ?? '—'}</td>
                  <td><span className={`fin-badge ${row.enabled ? 'approved' : 'void'}`}>{row.enabled ? '正常' : '已停用'}</span></td>
                  <td><button type="button" className="fin-link-btn" onClick={() => { setFormErr(null); setEditing({ mode: 'EDIT', record: row, kind: row.kind, code: row.code, name: row.name, statGroup: row.statGroup, enabled: row.enabled }); }}>编辑</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {editing && (
        <div className="fin-drawer-backdrop" onClick={() => !saving && setEditing(null)}>
          <div className="fin-drawer" style={{ width: 'min(480px, 95vw)' }} onClick={e => e.stopPropagation()}>
            <div className="fin-drawer-head">
              <strong>{editing.mode === 'CREATE' ? '新增收支项目' : `编辑项目 · ${editing.code}`}</strong>
              <button className="btn" type="button" onClick={() => setEditing(null)} disabled={saving}>取消</button>
            </div>
            <div className="fin-drawer-body">
              {editing.mode === 'CREATE' && (
                <>
                  <div className="fin-field">
                    <label>项目性质 *</label>
                    <select className="fin-select" value={editing.kind} onChange={e => setEditing(v => v ? { ...v, kind: e.target.value as FinanceCategoryKind, statGroup: e.target.value === 'INCOME' ? 'INCOME_OTHER' : 'TRAVEL_OFFICE_TAX' } : null)}>
                      <option value="EXPENSE">费用支出</option>
                      <option value="INCOME">其他收入</option>
                    </select>
                  </div>
                  <div className="fin-field">
                    <label>项目编码 *</label>
                    <input className="fin-input" value={editing.code} placeholder="例如 9901" onChange={e => setEditing(v => v ? { ...v, code: e.target.value } : null)} />
                  </div>
                </>
              )}
              <div className="fin-field">
                <label>项目名称 *</label>
                <input className="fin-input" value={editing.name} placeholder="例如：直播推广费" onChange={e => setEditing(v => v ? { ...v, name: e.target.value } : null)} />
              </div>
              {editing.kind === 'EXPENSE' && (
                <div className="fin-field">
                  <label>费用报表统计大类 *</label>
                  <select className="fin-select" value={editing.statGroup} onChange={e => setEditing(v => v ? { ...v, statGroup: e.target.value as FinanceStatGroup } : null)}>
                    {FINANCE_STAT_GROUPS.filter(g => g !== 'INCOME_OTHER').map(g => <option key={g} value={g}>{STAT_GROUP_LABELS[g]}</option>)}
                  </select>
                </div>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={editing.enabled} onChange={e => setEditing(v => v ? { ...v, enabled: e.target.checked } : null)} />启用该项目
              </label>
              {formErr && <div className="fin-banner danger">{formErr}</div>}
              <div className="fin-actions" style={{ marginTop: 8 }}>
                <button className="btn primary" type="button" disabled={saving} onClick={() => void submitForm()}>保存</button>
                <button className="btn" type="button" disabled={saving} onClick={() => setEditing(null)}>取消</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
