import { useCallback, useEffect, useState } from 'react';
import { Button, Drawer, Input, Message, Modal, Select, Switch, Table } from '@arco-design/web-react';
import type { PayrollHttpClient } from '../../../payroll/client.ts';
import { UiButton } from '../../ui/index.ts';

interface EmployeeRow {
  id?: string;
  name: string;
  kind: 'MALL' | 'WAREHOUSE_FULLTIME' | 'WAREHOUSE_HOURLY';
  employment_status?: 'ACTIVE' | 'LEFT';
  current_store_id?: string | null;
  store_name?: string | null;
  default_pay_account?: string;
  bank_account_no?: string;
  bank_name?: string;
  id_card?: string;
  phone?: string;
  is_retired?: boolean;
  default_comm_minor?: number;
  default_pension_minor?: number;
  default_medical_minor?: number;
  default_unemployment_minor?: number;
  default_extra_social_minor?: number;
  default_tax_minor?: number;
  note?: string;
}

const KINDS = [
  { label: '商场营业员', value: 'MALL' },
  { label: '仓库正式', value: 'WAREHOUSE_FULLTIME' },
  { label: '仓库计时', value: 'WAREHOUSE_HOURLY' },
];

const PAY_ACCOUNTS = [
  { label: '对公 6385', value: 'PUBLIC_6385' },
  { label: '对公 5733（狄兰）', value: 'PUBLIC_5733' },
  { label: '工行 4203', value: 'PRIVATE_4203' },
  { label: '工行 8547', value: 'PRIVATE_8547' },
  { label: '农行 6877', value: 'PRIVATE_6877' },
  { label: '其余对私', value: 'OTHER_PRIVATE' },
];

export function PayrollStaffTabV2({
  client,
  stores,
}: {
  client: PayrollHttpClient;
  stores: readonly { id: string; name: string }[];
}) {
  const [rows, setRows] = useState<EmployeeRow[]>([]);
  const [keyword, setKeyword] = useState('');
  const [storeFilter, setStoreFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ACTIVE' | 'LEFT' | 'ALL'>('ACTIVE');
  const [editing, setEditing] = useState<EmployeeRow | null>(null);
  const [history, setHistory] = useState<{ entries?: Record<string, unknown>[]; totalNetMinor?: number } | null>(null);
  const [historyName, setHistoryName] = useState('');

  const load = useCallback(
    () =>
      client.post<EmployeeRow[]>('employees/query', {
        keyword,
        ...(storeFilter ? { storeId: storeFilter } : {}),
        ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
      }),
    [client, keyword, storeFilter, statusFilter],
  );

  useEffect(() => {
    let live = true;
    void load()
      .then(x => { if (live) setRows(Array.isArray(x) ? x : []); })
      .catch(e => Message.error(String(e)));
    return () => { live = false; };
  }, [load]);

  const patch = <K extends keyof EmployeeRow>(key: K, value: EmployeeRow[K]) =>
    setEditing(x => (x ? { ...x, [key]: value } : x));

  const save = async () => {
    if (!editing || !editing.name.trim()) {
      Message.warning('请填写员工姓名');
      return;
    }
    try {
      await client.post('employees/save', {
        id: editing.id,
        name: editing.name.trim(),
        kind: editing.kind,
        employmentStatus: editing.employment_status ?? 'ACTIVE',
        currentStoreId: editing.current_store_id ?? null,
        defaultPayAccount: editing.default_pay_account ?? 'PRIVATE_4203',
        bankAccountNo: editing.bank_account_no ?? '',
        bankName: editing.bank_name ?? '',
        idCard: editing.id_card ?? '',
        phone: editing.phone ?? '',
        isRetired: Boolean(editing.is_retired),
        defaultCommMinor: Number(editing.default_comm_minor ?? 30000),
        defaultPensionMinor: Number(editing.default_pension_minor ?? 0),
        defaultMedicalMinor: Number(editing.default_medical_minor ?? 0),
        defaultUnemploymentMinor: Number(editing.default_unemployment_minor ?? 0),
        defaultExtraSocialMinor: Number(editing.default_extra_social_minor ?? 0),
        defaultTaxMinor: Number(editing.default_tax_minor ?? 0),
        note: editing.note ?? '',
      });
      setEditing(null);
      setRows(await load());
      Message.success('员工信息已保存');
    } catch (e) {
      Message.error(String(e));
    }
  };

  const openHistory = async (e: EmployeeRow) => {
    try {
      setHistoryName(e.name);
      setHistory(await client.post('employees/history', { employeeId: e.id ?? '' }));
    } catch (err) {
      Message.error(String(err));
    }
  };

  return (
    <section className="payroll-staff">
      <div className="payroll-staff-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Select
            allowClear
            placeholder="按门店筛选"
            {...(storeFilter ? { value: storeFilter } : {})}
            onChange={v => setStoreFilter(v ?? '')}
            style={{ width: 170 }}
            options={[
              { label: '公司 / 仓库', value: '__WAREHOUSE__' },
              ...stores.map(s => ({ label: s.name, value: s.id })),
            ]}
          />
          <Select
            value={statusFilter}
            onChange={v => setStatusFilter(v)}
            style={{ width: 100 }}
            options={[
              { label: '在职', value: 'ACTIVE' },
              { label: '已离职', value: 'LEFT' },
              { label: '全部', value: 'ALL' },
            ]}
          />
          <Input.Search placeholder="搜索姓名或门店" value={keyword} onChange={setKeyword} style={{ width: 200 }} />
          <span style={{ fontSize: 12, color: 'var(--nj-color-text-muted)' }}>共 {rows.length} 人</span>
        </div>
        <UiButton type="primary" onClick={() => setEditing({ name: '', kind: 'MALL', default_pay_account: 'PRIVATE_4203' })}>
          + 新增员工
        </UiButton>
      </div>

      <Table
        size="small"
        border={{ wrapper: true, cell: true }}
        pagination={{ pageSize: 30, sizeCanChange: false }}
        data={rows}
        rowKey="id"
        columns={[
          { title: '姓名', dataIndex: 'name', width: 100 },
          { title: '当前门店', width: 160, render: (_, r) => {
            const e = r as EmployeeRow;
            return e.store_name || (e.kind !== 'MALL' ? '公司仓库' : '—');
          } },
          { title: '付款账户', width: 130, render: (_, r) => PAY_ACCOUNTS.find(a => a.value === (r as EmployeeRow).default_pay_account)?.label ?? (r as EmployeeRow).default_pay_account },
          { title: '收款卡号', dataIndex: 'bank_account_no' },
          {
            title: '操作',
            width: 148,
            render: (_, r) => (
              <div style={{ display: 'flex', gap: 6 }}>
                <Button size="mini" onClick={() => setEditing({ ...(r as EmployeeRow) })}>编辑</Button>
                <Button size="mini" onClick={() => void openHistory(r as EmployeeRow)}>历史工资</Button>
              </div>
            ),
          },
        ]}
      />

      <Modal title={editing?.id ? '编辑员工' : '新增员工'} visible={!!editing} onCancel={() => setEditing(null)} onOk={() => void save()}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Input prefix="姓名" value={editing?.name ?? ''} onChange={v => patch('name', v)} />
          <Select value={editing?.kind ?? 'MALL'} options={KINDS} onChange={v => patch('kind', v)} />
          <Select
            allowClear
            placeholder="当前门店（换店直接改此项）"
            {...(editing?.current_store_id ? { value: editing.current_store_id } : {})}
            onChange={v => patch('current_store_id', v ?? null)}
            options={stores.map(s => ({ label: s.name, value: s.id }))}
          />
          <Select value={editing?.default_pay_account ?? 'PRIVATE_4203'} options={PAY_ACCOUNTS} onChange={v => patch('default_pay_account', v)} />
          <Input prefix="收款卡号" value={editing?.bank_account_no ?? ''} onChange={v => patch('bank_account_no', v)} />
          <Input prefix="开户行" value={editing?.bank_name ?? ''} onChange={v => patch('bank_name', v)} />
          <Input prefix="身份证号" value={editing?.id_card ?? ''} onChange={v => patch('id_card', v)} />
          <Input prefix="手机号" value={editing?.phone ?? ''} onChange={v => patch('phone', v)} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>退休人员（社保扣款为 0）</span>
            <Switch checked={Boolean(editing?.is_retired)} onChange={v => patch('is_retired', v)} />
          </div>
          <Input prefix="备注" value={editing?.note ?? ''} onChange={v => patch('note', v)} />
        </div>
      </Modal>

      <Drawer title={`${historyName} · 历史工资`} visible={!!history} onCancel={() => setHistory(null)} footer={null} width={700}>
        <h3 style={{ marginBottom: 12 }}>
          历史累计实发：¥{((history?.totalNetMinor ?? 0) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2 })}
        </h3>
        <Table
          size="small"
          pagination={false}
          data={history?.entries ?? []}
          rowKey="id"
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
