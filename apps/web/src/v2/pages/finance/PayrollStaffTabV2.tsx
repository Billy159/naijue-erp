import { useCallback, useEffect, useState } from 'react';
import { Drawer, Input, Message, Select, Switch, Table } from '@arco-design/web-react';
import type { PayrollHttpClient } from '../../../payroll/client.ts';
import { UiButton, UiCellLink } from '../../ui/index.ts';
interface EmployeeRow {
  id?: string; name: string; kind: 'MALL' | 'WAREHOUSE_FULLTIME' | 'WAREHOUSE_HOURLY'; employment_status?: 'ACTIVE' | 'LEFT'; current_store_id?: string | null;
  store_name?: string | null; default_pay_account?: string; overflow_pay_account?: string; bank_account_no?: string; bank_name?: string; id_card?: string; phone?: string;
  is_retired?: boolean; default_comm_minor?: number; default_pension_minor?: number; default_medical_minor?: number; default_unemployment_minor?: number;
  default_extra_social_minor?: number; default_tax_minor?: number; note?: string; has_login_account?: boolean; staff_linked?: boolean;
}
const KINDS = [ { label: '门店营业员', value: 'MALL' }, { label: '仓库正式', value: 'WAREHOUSE_FULLTIME' }, { label: '仓库计时', value: 'WAREHOUSE_HOURLY' }, ];
const PAY_ACCOUNTS = [
  { label: '工行对公 6385', short: '对公6385', value: 'PUBLIC_6385', cls: 'is-pub-nj', pub: true },
  { label: '工行狄兰对公 5733', short: '对公5733', value: 'PUBLIC_5733', cls: 'is-pub-dl', pub: true },
  { label: '工行陈春祥 4203', short: '工行4203', value: 'PRIVATE_4203', cls: 'is-pri-main', pub: false },
  { label: '工行陈春祥 4861', short: '工行4861', value: 'PRIVATE_4861', cls: 'is-pri-main', pub: false },
  { label: '工行陈松桃 8547', short: '工行8547', value: 'PRIVATE_8547', cls: 'is-pri-other', pub: false },
  { label: '农行 6877', short: '农行6877', value: 'PRIVATE_6877', cls: 'is-pri-other', pub: false },
  { label: '其余对私', short: '其余对私', value: 'OTHER_PRIVATE', cls: 'is-pri-other', pub: false },
];
const PRIVATE_ACCOUNTS = PAY_ACCOUNTS.filter(a => !a.pub);
const PUBLIC_ACCOUNTS = PAY_ACCOUNTS.filter(a => a.pub);
const publicAccount = (e: EmployeeRow) => PUBLIC_ACCOUNTS.find(a => a.value === e.default_pay_account);
function privateAccount(e: EmployeeRow) {
  const code = publicAccount(e) ? e.overflow_pay_account : e.default_pay_account || e.overflow_pay_account;
  return PRIVATE_ACCOUNTS.find(a => a.value === code);
}
function accountTag(account?: typeof PAY_ACCOUNTS[number]) { return account ? <span className={`payroll-acc-tag ${account.cls}`}>{account.short}</span> : null; }

function copyText(text: string, label = '已复制') {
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

function CopyIconBtn({ onClick, title }: { onClick: () => void; title: string }) {
  return (
    <button type="button" className="payroll-copy-btn" title={title} aria-label={title} onClick={onClick}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
        <path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2" />
      </svg>
    </button>
  );
}

export function PayrollStaffTabV2({ client, stores }: { client: PayrollHttpClient; stores: readonly { id: string; name: string }[] }) {
  const [rows, setRows] = useState<EmployeeRow[]>([]);
  const [keyword, setKeyword] = useState('');
  const [storeFilter, setStoreFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ACTIVE' | 'LEFT' | 'ALL'>('ACTIVE');
  const [editing, setEditing] = useState<EmployeeRow | null>(null);
  const [history, setHistory] = useState<{ entries?: Record<string, unknown>[]; totalNetMinor?: number } | null>(null);
  const [historyName, setHistoryName] = useState('');
  const load = useCallback(
    () => client.post<EmployeeRow[]>('employees/query', { keyword, ...(storeFilter ? { storeId: storeFilter } : {}), ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}), }),
    [client, keyword, storeFilter, statusFilter],
  );
  useEffect(() => {
    let live = true;
    void load().then(x => { if (live) setRows(Array.isArray(x) ? x : []); }).catch(e => Message.error(String(e)));
    return () => { live = false; };
  }, [load]);
  const persist = async (emp: EmployeeRow, closeDrawer = false) => {
    const privateAcc = privateAccount(emp)?.value;
    if (!privateAcc) { Message.warning('请选择对私账户'); return; }
    try {
      await client.post('employees/save', {
        id: emp.id, name: emp.name, kind: emp.kind, employmentStatus: emp.employment_status ?? 'ACTIVE', currentStoreId: emp.current_store_id ?? null,
        defaultPayAccount: publicAccount(emp)?.value ?? privateAcc, overflowPayAccount: privateAcc, bankAccountNo: emp.bank_account_no ?? '', bankName: emp.bank_name ?? '',
        idCard: emp.id_card ?? '', phone: emp.phone ?? '', isRetired: Boolean(emp.is_retired), defaultCommMinor: Number(emp.default_comm_minor ?? 30000),
        defaultPensionMinor: Number(emp.default_pension_minor ?? 0), defaultMedicalMinor: Number(emp.default_medical_minor ?? 0),
        defaultUnemploymentMinor: Number(emp.default_unemployment_minor ?? 0), defaultExtraSocialMinor: Number(emp.default_extra_social_minor ?? 0),
        defaultTaxMinor: Number(emp.default_tax_minor ?? 0), note: emp.note ?? '',
      });
      if (closeDrawer) setEditing(null);
      setRows(await load());
      Message.success('已保存');
    } catch (e) { Message.error(String(e)); }
  };
  const patch = <K extends keyof EmployeeRow>(key: K, value: EmployeeRow[K]) => setEditing(x => (x ? { ...x, [key]: value } : x));
  const openHistory = async (e: EmployeeRow) => {
    try { setHistoryName(e.name); setHistory(await client.post('employees/history', { employeeId: e.id ?? '' })); } catch (err) { Message.error(String(err)); }
  };
  const publicAcc = editing && publicAccount(editing)?.value;
  const privateAcc = editing && privateAccount(editing)?.value;
  const setAccounts = (pub: string | null | undefined, personal: string | null | undefined) =>
    setEditing(e => e && { ...e, default_pay_account: pub || personal || '', overflow_pay_account: personal || '' });
  return (
    <section className="payroll-staff">
      <div className="payroll-staff-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Select
            allowClear placeholder="按归属筛选" {...(storeFilter ? { value: storeFilter } : {})}
            onChange={v => setStoreFilter(v ?? '')}
            style={{ width: 170 }}
            options={[{ label: '仓库', value: '__WAREHOUSE__' }, ...stores.map(s => ({ label: s.name, value: s.id }))]}
          />
          <Select value={statusFilter} onChange={v => setStatusFilter(v)} style={{ width: 96 }} options={[{ label: '在职', value: 'ACTIVE' }, { label: '已离职', value: 'LEFT' }, { label: '全部', value: 'ALL' }]} />
          <Input.Search placeholder="搜索姓名、门店或卡号" value={keyword} onChange={setKeyword} style={{ width: 210 }} />
          <span style={{ fontSize: 12, color: 'var(--nj-color-text-muted)' }}>共 {rows.length} 人</span>
        </div>
        <UiButton type="secondary" onClick={() => { window.location.hash = '#settings/staff'; }}>去员工与账号管理 ↗</UiButton>
      </div>
      <Table
        size="small" border={{ wrapper: true, cell: true }} pagination={{ pageSize: 30, sizeCanChange: false }} data={rows} rowKey="id"
        columns={[
          {
            title: '姓名', width: 148,
            render: (_, r) => {
              const e = r as EmployeeRow;
              return ( <span><strong>{e.name}</strong><span className="payroll-staff-login">{e.has_login_account ? '已开账号' : '仅档案'}</span></span> );
            },
          },
          { title: '当前归属', width: 146, render: (_, r) => { const e = r as EmployeeRow; return e.store_name || (e.kind !== 'MALL' ? '仓库' : ''); } },
          { title: '核算方式', width: 100, render: (_, r) => KINDS.find(k => k.value === (r as EmployeeRow).kind)?.label ?? '' },
          { title: '对公账户', width: 100, render: (_, r) => accountTag(publicAccount(r as EmployeeRow)) },
          { title: '对私账户', width: 100, render: (_, r) => accountTag(privateAccount(r as EmployeeRow)) },
          {
            title: '财务表 / 社保', width: 170,
            render: (_, r) => {
              const e = r as EmployeeRow;
              const isPub = publicAccount(e);
              if (!isPub) return <span className="payroll-acc-tag is-pri-other">不进财务表</span>;
              return (
                <div className="payroll-acc-tags">
                  <span className={`payroll-acc-tag ${e.is_retired ? 'is-pub-dl' : 'is-pri-main'}`}>{e.is_retired ? '进财务表 · 退休免社保' : '进财务表 · 交社保'}</span>
                </div>
              );
            },
          },
          {
            title: '退休', width: 66, align: 'center' as const,
            render: (_, r) => {
              const e = r as EmployeeRow;
              return <Switch size="small" checked={Boolean(e.is_retired)} onChange={v => void persist({ ...e, is_retired: v }, false)} />;
            },
          },
          { title: '备注', dataIndex: 'note', width: 150, render: v => v ?? '' },
          {
            title: '操作', width: 164,
            render: (_, r) => (
              <div style={{ display: 'flex', gap: 12 }}>
                <UiCellLink onClick={() => setEditing({ ...(r as EmployeeRow) })}>银行卡信息</UiCellLink>
                <UiCellLink onClick={() => void openHistory(r as EmployeeRow)}>历史工资</UiCellLink>
              </div>
            ),
          },
        ]}
      />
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
                  <Select value={editing.kind} options={KINDS.filter(k => k.value !== 'MALL')} onChange={v => patch('kind', v)} />
                </div>
              )}
              <div className="payroll-v2-field">
                <label className="payroll-v2-label">对公账户（选填，填后自动进财务表）</label>
                <Select allowClear value={publicAcc ?? ''} options={PUBLIC_ACCOUNTS} onChange={v => setAccounts(v, privateAcc)} />
              </div>
              <div className="payroll-v2-field">
                <label className="payroll-v2-label">对私账户（未走对公或超对公上限时使用）</label>
                <Select value={privateAcc ?? ''} options={PRIVATE_ACCOUNTS} onChange={v => setAccounts(publicAcc, v)} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 0' }}>
                <span style={{ fontSize: 12, color: 'var(--nj-color-text-secondary)' }}>退休返聘人员（进财务表但个人社保扣款为 0）</span>
                <Switch size="small" checked={Boolean(editing.is_retired)} onChange={v => patch('is_retired', v)} />
              </div>
            </div>
            <div className="payroll-v2-section">
              <div className="payroll-v2-sec-title">员工收款银行卡与证件</div>
              <div className="payroll-v2-field">
                <label className="payroll-v2-label">收款卡号</label>
                <div className="payroll-v2-row">
                  <Input value={editing.bank_account_no ?? ''} onChange={v => patch('bank_account_no', v)} placeholder="输入收款银行卡号" />
                  <CopyIconBtn title="复制收款卡号" onClick={() => copyText(editing.bank_account_no ?? '', '已复制卡号')} />
                </div>
              </div>
              <div className="payroll-v2-field">
                <label className="payroll-v2-label">开户行</label>
                <div className="payroll-v2-row">
                  <Input value={editing.bank_name ?? ''} onChange={v => patch('bank_name', v)} placeholder="如：中国工商银行杭州西湖支行" />
                  <CopyIconBtn title="复制开户行" onClick={() => copyText(editing.bank_name ?? '', '已复制开户行')} />
                </div>
              </div>
              <div className="payroll-v2-field">
                <label className="payroll-v2-label">身份证号（财务工资表用）</label>
                <div className="payroll-v2-row">
                  <Input value={editing.id_card ?? ''} onChange={v => patch('id_card', v)} placeholder="18位身份证号" />
                  <CopyIconBtn title="复制身份证号" onClick={() => copyText(editing.id_card ?? '', '已复制身份证号')} />
                </div>
              </div>
              <div className="payroll-v2-field">
                <label className="payroll-v2-label">手机号</label>
                <div className="payroll-v2-row">
                  <Input value={editing.phone ?? ''} onChange={v => patch('phone', v)} placeholder="手机号" />
                  <CopyIconBtn title="复制手机号" onClick={() => copyText(editing.phone ?? '', '已复制手机号')} />
                </div>
              </div>
              <div className="payroll-v2-field">
                <label className="payroll-v2-label">备注（付给谁 / 特殊打款说明）</label>
                <Input value={editing.note ?? ''} onChange={v => patch('note', v)} placeholder="如：汇6501卡、代付说明等" />
              </div>
            </div>
          </div>
        )}
      </Drawer>
      <Drawer title={`${historyName} · 历史工资`} visible={!!history} onCancel={() => setHistory(null)} footer={null} width={700}>
        <h3 style={{ marginBottom: 12 }}>历史累计实发：¥{((history?.totalNetMinor ?? 0) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2 })}</h3>
        <Table
          size="small" pagination={false} data={history?.entries ?? []} rowKey="id"
          columns={[
            { title: '月份', dataIndex: 'period_month' },
            { title: '门店/部门', dataIndex: 'store_name_snapshot' },
            { title: '出勤', dataIndex: 'work_days' },
            { title: '实际销售', render: (_, r) => `¥${(Number((r as Record<string, unknown>).actual_sales_minor ?? 0) / 100).toFixed(2)}` },
            { title: '实发工资', render: (_, r) => <strong>¥{(Number((r as Record<string, unknown>).net_pay_minor ?? 0) / 100).toFixed(2)}</strong> },
          ]}
        />
      </Drawer>
    </section>
  );
}
