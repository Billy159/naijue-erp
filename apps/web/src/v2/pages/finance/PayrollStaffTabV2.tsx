import { useCallback, useLayoutEffect, useState } from 'react';
import { Drawer, Input, Message } from '@arco-design/web-react';
import type { PayrollHttpClient } from '../../../payroll/client.ts';
import { UiSegmented, UiDataTable, UiFilterInput, UiFilterRegion, UiPagination, UiEmpty, UiButton, UiCellLink, UiSelect, UiSwitch, UiStatusTag } from '../../ui/index.ts';
export interface EmployeeRow { custom_public_cap_minor?: number | null;
  id: string; name: string; kind: 'MALL' | 'WAREHOUSE_FULLTIME' | 'WAREHOUSE_HOURLY'; employment_status?: 'ACTIVE' | 'LEFT'; current_store_id?: string | null;
  store_name?: string | null; default_pay_account?: string; overflow_pay_account?: string; bank_account_no?: string; bank_name?: string; id_card?: string; phone?: string;
  is_retired?: boolean; default_comm_minor?: number; default_pension_minor?: number; default_medical_minor?: number; default_unemployment_minor?: number;
  default_extra_social_minor?: number; default_tax_minor?: number; note?: string; }
const KINDS = [ { label: '门店营业员', value: 'MALL' }, { label: '仓库正式', value: 'WAREHOUSE_FULLTIME' }, { label: '仓库计时', value: 'WAREHOUSE_HOURLY' }, ];
const PAY_ACCOUNTS = [
  { label: '工行奈爵对公 6385', short: '对公6385', value: 'PUBLIC_6385', tone: 'info', pub: true },
  { label: '工行狄兰对公 5733', short: '对公5733', value: 'PUBLIC_5733', tone: 'accent', pub: true },
  { label: '工行陈春祥 4203', short: '工行4203', value: 'PRIVATE_4203', tone: 'warning', pub: false },
  { label: '工行陈春祥 4861', short: '工行4861', value: 'PRIVATE_4861', tone: 'warning', pub: false },
  { label: '工行陈松桃 8547', short: '工行8547', value: 'PRIVATE_8547', tone: 'neutral', pub: false },
  { label: '农行 6877', short: '农行6877', value: 'PRIVATE_6877', tone: 'neutral', pub: false },
  { label: '其余对私', short: '其余对私', value: 'OTHER_PRIVATE', tone: 'neutral', pub: false },
] as const;
const PRIVATE_ACCOUNTS = PAY_ACCOUNTS.filter(a => !a.pub), PUBLIC_ACCOUNTS = PAY_ACCOUNTS.filter(a => a.pub);
const publicAccount = (e: EmployeeRow) => PUBLIC_ACCOUNTS.find(a => a.value === e.default_pay_account);
function privateAccount(e: EmployeeRow) {
  const code = publicAccount(e) ? e.overflow_pay_account : e.default_pay_account || e.overflow_pay_account;
  return PRIVATE_ACCOUNTS.find(a => a.value === code);
}
function accountTag(account?: typeof PAY_ACCOUNTS[number]) { return account ? <span className={`payroll-acc-chip is-${account.tone}`}>{account.short}</span> : null; }
export function copyText(text: string, label = '已复制') {
  const val = text.trim();
  if (!val) { Message.warning('暂无可复制内容'); return; }
  if (navigator.clipboard?.writeText) { void navigator.clipboard.writeText(val).then(() => Message.success(label)).catch(() => fallbackCopy(val, label)); } else { fallbackCopy(val, label); }
}
function fallbackCopy(val: string, label: string) {
  const ta = document.createElement('textarea');
  ta.value = val;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  document.body.removeChild(ta);
  Message.success(label);
}
export function CopyIconBtn({ onClick, title }: { onClick: () => void; title: string }) {
  return (
    <button type="button" className="payroll-copy-btn" title={title} aria-label={title} onClick={onClick}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
        <path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2" />
      </svg>
    </button>
  );
}
export type PayrollStaffStatusFilter = 'ACTIVE' | 'LEFT' | 'ALL';
export interface PayrollStaffFilterState { readonly storeFilter: string; readonly statusFilter: PayrollStaffStatusFilter; readonly keyword: string }
export function PayrollStaffTabV2({ filters, onFiltersChange, client, stores, cache, invalidate, globalCapMinor, onCapSaved }: {
  filters: PayrollStaffFilterState; onFiltersChange: (patch: Partial<PayrollStaffFilterState>) => void;
  globalCapMinor: number | undefined; onCapSaved: (config: { publicCapMinor: number }) => void;
  cache: { staff: Map<string, EmployeeRow[]>; revision: number }; invalidate: () => void; client: PayrollHttpClient; stores: readonly { id: string; name: string }[] }) {
  const [page, setPage] = useState(1), [pageSize, setPageSize] = useState(20), [loading, setLoading] = useState(false); const [rows, setRows] = useState<EmployeeRow[]>([]);
  const { keyword, storeFilter, statusFilter } = filters;
  const [editing, setEditing] = useState<EmployeeRow | null>(null), [refresh, setRefresh] = useState(0);
  const [history, setHistory] = useState<{ entries?: Record<string, unknown>[]; totalNetMinor?: number } | null>(null); const [historyName, setHistoryName] = useState('');
  const load = useCallback(() => client.post<EmployeeRow[]>('employees/query', { keyword, ...(storeFilter ? { storeId: storeFilter } : {}), ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}), }),
    [client, keyword, storeFilter, statusFilter]);
  useLayoutEffect(() => setPage(1), [load]);
  useLayoutEffect(() => {
    const key = JSON.stringify([keyword,storeFilter,statusFilter]), cached = cache.staff.get(key), revision = cache.revision;
    let live = true; setLoading(!cached); setRows(cached ?? []);
    void load().then(x => { if (live && revision === cache.revision && Array.isArray(x)) { if (!keyword) cache.staff.set(key,x); setRows(x); } }).catch(e => { if (live) { setRows([]); Message.error(String(e)); } }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [load, cache, keyword, storeFilter, statusFilter, refresh]);
  const [globalDraft, setGlobalDraft] = useState<string>(), [savingCap, setSavingCap] = useState(false);
  const saveGlobalCap = async () => {
    if (globalDraft === undefined || globalCapMinor === undefined || savingCap) return;
    const publicCapMinor = Number(globalDraft) * 100;
    if (!/^\d+$/.test(globalDraft.trim()) || !Number.isSafeInteger(publicCapMinor)) {
      setGlobalDraft(undefined);
      Message.warning('请输入非负整数元');
      return;
    }
    if (publicCapMinor === globalCapMinor) { setGlobalDraft(undefined); return; }
    setSavingCap(true);
    try {
      const config = await client.post<{ publicCapMinor: number }>('global-config/save', { publicCapMinor });
      onCapSaved(config);
      invalidate();
      setRefresh(n => n + 1);
      Message.success('全局对公实发上限已更新');
    } catch (e) { Message.error(String(e)); }
    finally { setGlobalDraft(undefined); setSavingCap(false); }
  };
  const [capDraft, setCapDraft] = useState('');
  const persist = async (emp: EmployeeRow, closeDrawer = false) => {
    const privateAcc = privateAccount(emp)?.value;
    if (!privateAcc) { Message.warning('请选择对私账户'); return; }
    const cap = capDraft.trim();
    const useDraft = closeDrawer && publicAccount(emp) && cap !== '';
    if (useDraft && (!/^\d+$/.test(cap) || !Number.isSafeInteger(Number(cap) * 100))) {
      Message.warning('个人对公上限请输入非负整数元');
      return;
    }
    const customPublicCapMinor = !publicAccount(emp) ? null : !closeDrawer ? emp.custom_public_cap_minor ?? null
      : cap ? Math.round(Number(cap) * 100) : null;
    try {
      await client.post('employees/save', {
        customPublicCapMinor,
        id: emp.id, name: emp.name, kind: emp.kind, employmentStatus: emp.employment_status ?? 'ACTIVE', currentStoreId: emp.current_store_id ?? null,
        defaultPayAccount: publicAccount(emp)?.value ?? privateAcc, overflowPayAccount: privateAcc, bankAccountNo: emp.bank_account_no ?? '', bankName: emp.bank_name ?? '',
        idCard: emp.id_card ?? '', phone: emp.phone ?? '', isRetired: Boolean(emp.is_retired), defaultCommMinor: Number(emp.default_comm_minor ?? 30000),
        defaultPensionMinor: Number(emp.default_pension_minor ?? 0), defaultMedicalMinor: Number(emp.default_medical_minor ?? 0),
        defaultUnemploymentMinor: Number(emp.default_unemployment_minor ?? 0), defaultExtraSocialMinor: Number(emp.default_extra_social_minor ?? 0),
        defaultTaxMinor: Number(emp.default_tax_minor ?? 0), note: emp.note ?? '',
      });
      invalidate();
      if (closeDrawer) setEditing(null);
      setRefresh(n => n + 1);
      Message.success('已保存');
    } catch (e) { Message.error(String(e)); }
  };
  const patch = <K extends keyof EmployeeRow>(key: K, value: EmployeeRow[K]) => setEditing(x => (x ? { ...x, [key]: value } : x)); const openHistory = async (e: EmployeeRow) => {
    try { setHistoryName(e.name); setHistory(await client.post('employees/history', { employeeId: e.id ?? '' })); } catch (err) { Message.error(String(err)); }
  };
  const publicAcc = editing && publicAccount(editing)?.value; const privateAcc = editing && privateAccount(editing)?.value;
  const setAccounts = (pub: string | null | undefined, personal: string | null | undefined) =>
    setEditing(e => e && { ...e, default_pay_account: pub || personal || '', overflow_pay_account: personal || '' });
  return (
    <section className="nj-theme payroll-staff">
      <UiFilterRegion aria-label="发薪配置筛选">
      <div className="payroll-staff-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <UiSelect popupMatchWidth={false} ariaLabel="按归属筛选" allowClear placeholder="按归属筛选" {...(storeFilter ? { value: storeFilter } : {})}
            onChange={v => onFiltersChange({ storeFilter: v ?? '' })} className="payroll-store-filter"
            choices={[{ label: '仓库', value: '__WAREHOUSE__' }, ...stores.map(s => ({ label: s.name, value: s.id }))]} />
          <UiSelect ariaLabel="在职状态" showSearch={false} value={statusFilter} onChange={v => onFiltersChange({ statusFilter: v as PayrollStaffStatusFilter })} className="payroll-status-filter" choices={[{ label: '在职', value: 'ACTIVE' }, { label: '已离职', value: 'LEFT' }, { label: '全部', value: 'ALL' }]} />
          <UiFilterInput aria-label="搜索姓名、门店或卡号" placeholder="搜索姓名、门店或卡号" value={keyword} onChange={keyword => onFiltersChange({ keyword })} style={{ width: 210 }} />
          <span style={{ fontSize: 12, color: 'var(--nj-color-text-muted)' }}>共 {rows.length} 人</span>
        </div>
        <div className="payroll-staff-actions">
          <label className="payroll-cap">全局对公上限
            <input aria-label="全局对公上限" inputMode="numeric" disabled={globalCapMinor === undefined || savingCap}
              value={globalDraft ?? (globalCapMinor === undefined ? '' : String(globalCapMinor / 100))}
              onChange={e => setGlobalDraft(e.target.value)} onBlur={() => void saveGlobalCap()}
              onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur(); }} />
            元
          </label>
          <UiButton type="secondary" onClick={() => window.open(`${window.location.origin}${window.location.pathname}#settings/staff`, '_blank', 'noopener,noreferrer')}>去员工与账号管理 ↗</UiButton>
        </div>
      </div>
      </UiFilterRegion>
      <UiDataTable<EmployeeRow> key={page} ariaLabel="发薪配置列表" loading={loading} rows={rows.slice((page - 1) * pageSize, page * pageSize)}
        rowKey={e => e.id} empty={<UiEmpty message="暂无符合条件的员工" />} columns={[
          { key: 'name', header: '姓名', render: e => <strong>{e.name}</strong> },
          { key: 'store', header: '当前归属', render: e => e.store_name || (e.kind !== 'MALL' ? '仓库' : '') },
          { key: 'kind', header: '核算方式', render: e => KINDS.find(k => k.value === e.kind)?.label },
          { key: 'public', header: '对公账户', render: e => <>{accountTag(publicAccount(e))}
            {e.custom_public_cap_minor != null && <small className="payroll-personal-cap">上限 ¥{(e.custom_public_cap_minor / 100).toLocaleString('zh-CN')}</small>}</> },
          { key: 'private', header: '对私账户', render: e => accountTag(privateAccount(e)) },
          { key: 'finance', header: '财务表 / 社保', render: e => publicAccount(e) ?
            <UiStatusTag tone={e.is_retired ? 'accent' : 'success'} label={e.is_retired ? '进财务表 · 退休免社保' : '进财务表 · 交社保'} /> : null },
          { key: 'retired', header: '退休', render: e => <UiSwitch size="small" checked={Boolean(e.is_retired)} onChange={v => void persist({ ...e, is_retired: v })} /> },
          { key: 'note', header: '备注', render: ({ note: v }) => <span className="payroll-note" title={v}>{v}</span> },
          { key: 'actions', header: '操作', render: e => <div style={{ display: 'flex', gap: 12 }}>
            <UiCellLink onClick={() => {
              setCapDraft(e.custom_public_cap_minor == null ? '' : String(Math.floor(e.custom_public_cap_minor / 100)));
              setEditing({ ...e });
            }}>银行卡信息</UiCellLink><UiCellLink onClick={() => void openHistory(e)}>历史工资</UiCellLink></div> },
        ]} />
      <UiPagination total={rows.length} current={page} pageSize={pageSize} pageSizes={[20, 50, 100]} unit="人" onPageChange={setPage} onPageSizeChange={n => { setPage(1); setPageSize(n); }} />
      <Drawer
        title={editing ? `银行卡与付款信息 · ${editing.name}` : ''} visible={!!editing}
        onCancel={() => setEditing(null)}
        width={460}
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <UiButton type="default" onClick={() => setEditing(null)}>取消</UiButton>
            <UiButton type="primary" onClick={() => editing && void persist(editing, true)}>保存</UiButton>
          </div>
        }
      >
        {editing && (
          <div>
            <div className="payroll-v2-section">
              <div className="payroll-v2-sec-title">付款账户配置</div>
              {editing.kind !== 'MALL' && (
                <div className="payroll-v2-field">
                  <label className="payroll-v2-label">核算方式</label>
                  <UiSelect popupMatchWidth={false} value={editing.kind} choices={KINDS.filter(k => k.value !== 'MALL')} onChange={v => patch('kind', v as EmployeeRow['kind'])} />
                </div>
              )}
              <div className="payroll-v2-field">
                <label className="payroll-v2-label">对公账户（选填，填后自动进财务表）</label>
                <UiSelect popupMatchWidth={false} allowClear value={publicAcc ?? ''} choices={PUBLIC_ACCOUNTS} onChange={v => setAccounts(v, privateAcc)} />
              </div>
              {publicAcc && <div className="payroll-v2-field">
                <label className="payroll-v2-label" htmlFor="personal-payroll-cap">个人对公上限（元，留空按全局上限）</label>
                <Input id="personal-payroll-cap" inputMode="numeric" value={capDraft} onChange={setCapDraft} placeholder="留空按全局上限" />
              </div>}
              <div className="payroll-v2-field">
                <label className="payroll-v2-label">对私账户（未走对公或超对公上限时使用）</label>
                <UiSelect popupMatchWidth={false} value={privateAcc ?? ''} choices={PRIVATE_ACCOUNTS} onChange={v => setAccounts(publicAcc, v)} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 0' }}>
                <span style={{ fontSize: 12, color: 'var(--nj-color-text-secondary)' }}>退休返聘人员（进财务表但个人社保扣款为 0）</span>
                <UiSwitch size="small" checked={Boolean(editing.is_retired)} onChange={v => patch('is_retired', v)} />
              </div>
            </div>
            <div className="payroll-v2-section">
              <div className="payroll-v2-sec-title">员工收款银行卡与证件</div>
              {([['bank_account_no','收款卡号','输入收款银行卡号'],['bank_name','开户行','如：中国工商银行杭州西湖支行'],
                ['id_card','身份证号（财务工资表用）','18位身份证号'],['phone','手机号','手机号']] as const).map(([key,label,placeholder]) =>
                <div key={key} className="payroll-v2-field"><label className="payroll-v2-label">{label}</label>
                  <div className="payroll-v2-row"><Input value={editing[key] ?? ''} onChange={v => patch(key, v)} placeholder={placeholder} />
                    <CopyIconBtn title={`复制${label}`} onClick={() => copyText(editing[key] ?? '')} /></div></div>)}
              <div className="payroll-v2-field">
                <label className="payroll-v2-label">备注（付给谁 / 特殊打款说明）</label>
                <Input value={editing.note ?? ''} onChange={v => patch('note', v)} placeholder="如：汇6501卡、代付说明等" />
              </div>
            </div>
          </div>
        )}
      </Drawer>
      <Drawer title={`${historyName} · 历史工资`} visible={!!history} onCancel={() => setHistory(null)} footer={null} width="min(720px, 100vw)">
        {history && <SalaryHistory entries={history.entries ?? []} total={history.totalNetMinor} />}
      </Drawer>
    </section>
  );
}

function SalaryHistory({ entries, total }: { entries: Record<string, unknown>[]; total: number | undefined }) {
  const [year, setYear] = useState(''), [page, setPage] = useState(1), [size, setSize] = useState(12);
  const months = [...new Set(entries.map(e => String(e.period_month ?? '')).filter(Boolean))].sort().reverse();
  const years = ['', ...new Set(months.map(m => m.slice(0, 4)))];
  const rows = entries.filter(e => String(e.period_month ?? '').startsWith(year));
  const latest = entries.filter(e => e.period_month === months[0]);
  const money = (v: unknown) => v == null ? '' : '¥' + (Number(v) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2 });
  const numeric = { className: 'salary-num', headerClassName: 'salary-num' };
  return <div className="salary-history">
    <div className="salary-kpis">
      <div>历史累计实发<strong>{money(total)}</strong></div>
      <div>计薪月数<strong>{months.length} 个月</strong></div>
      <div>最近实发 {months[0]}<strong>{months.length ? money(latest.reduce((n, e) => n + Number(e.net_pay_minor), 0)) : ''}</strong></div>
    </div>
    <UiSegmented ariaLabel="计薪年份" items={years.map(value => ({ value, label: value ? value + '年' : '全部' }))} value={year} onChange={v => { setYear(v); setPage(1); }} />
    <UiDataTable ariaLabel="历史工资" rows={rows.slice((page - 1) * size, page * size)} rowKey={e => String(e.id)} columns={[
      { key: 'month', header: '月份', render: e => String(e.period_month ?? '') },
      { key: 'store', header: '门店/部门', render: e => String(e.store_name_snapshot ?? '') },
      { ...numeric, key: 'days', header: '出勤', render: e => String(e.work_days ?? '') },
      { ...numeric, key: 'sales', header: '实际销售', render: e => Number(e.actual_sales_minor) ? money(e.actual_sales_minor) : '' },
      { ...numeric, key: 'net', header: '实发工资', render: e => <strong>{money(e.net_pay_minor)}</strong> },
    ]} />
    <UiPagination total={rows.length} current={page} pageSize={size} pageSizes={[12, 24, 50]} unit="条" onPageChange={setPage} onPageSizeChange={n => { setPage(1); setSize(n); }} />
  </div>;
}
