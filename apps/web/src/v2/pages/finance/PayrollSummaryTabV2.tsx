import { useCallback, useEffect, useMemo, useState } from 'react';
import { Drawer, Input, Message, Modal, Table, Tabs } from '@arco-design/web-react';
import type { PayrollHttpClient } from '../../../payroll/client.ts';
import { UiButton, UiCellLink } from '../../ui/index.ts';
import { FinanceKpiStrip } from './finance-v2-shared.tsx';
import { orderedWarehouses } from '../../ui/warehouse-order.ts';
import { inferWarehouseCity, inferWarehouseProvince } from '../../ui/warehouse-region.ts';

interface SplitRow {
  employeeId: string;
  employeeName: string;
  storeNamesSummary?: string;
  payableMinor: number;
  public6385Minor: number;
  public5733Minor: number;
  private4203Minor: number;
  private8547Minor?: number;
  private6877Minor?: number;
  otherPrivateMinor: number;
  payAccountLabel?: string;
  bankRemark?: string;
  isManualOverride?: boolean;
}

interface SummaryRes {
  periodMonth: string;
  config?: { publicCapMinor?: number };
  splits: SplitRow[];
  totals: Record<string, number>;
  printRows?: SplitRow[];
  progress?: {
    verifiedMallCount: number;
    totalOpenMallCount: number;
    verifiedWhCount: number;
    totalActiveWhCount: number;
  };
}

interface FinanceRow {
  employeeId: string;
  employeeName: string;
  baseMinor: number;
  commMinor: number;
  grossMinor: number;
  pensionMinor: number;
  medicalMinor: number;
  unemploymentMinor: number;
  extraSocialMinor: number;
  taxMinor: number;
  deductionMinor: number;
  netMinor: number;
  idCard: string;
  phone: string;
  note: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const money = (v: unknown): string =>
  ((Number(v) || 0) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const moneyBlankZero = (v: unknown): string => {
  const n = Number(v) || 0;
  return n === 0 ? '' : Math.round(n / 100).toLocaleString('zh-CN');
};
const moneyInt = (v: unknown): string => Math.round((Number(v) || 0) / 100).toLocaleString('zh-CN');

export function PayrollSummaryTabV2({ client, month }: { client: PayrollHttpClient; month: string }) {
  const [summary, setSummary] = useState<SummaryRes>({ periodMonth: month, splits: [], totals: {} });
  const [limitYuan, setLimitYuan] = useState('4462');
  const [loadedLimitYuan, setLoadedLimitYuan] = useState('4462');
  const [preview, setPreview] = useState<{ dilan: FinanceRow[]; naijue: FinanceRow[] } | null>(null);
  const [editRow, setEditRow] = useState<SplitRow | null>(null);
  const [pub6385, setPub6385] = useState('');
  const [pub5733, setPub5733] = useState('');
  const [bankRemark, setBankRemark] = useState('');

  const load = useCallback(async () => {
    const v = await client.post<SummaryRes>('monthly-summary/query', { periodMonth: month });
    setSummary(v);
    if (v.config?.publicCapMinor !== undefined) {
      const capStr = String(v.config.publicCapMinor / 100);
      setLimitYuan(capStr);
      setLoadedLimitYuan(capStr);
    }
  }, [client, month]);

  useEffect(() => {
    void load().catch(e => Message.error(String(e)));
  }, [load]);

  const totals = useMemo(() => {
    const t = summary.totals ?? {};
    const otherPrivCombined =
      (Number(t.private8547Minor) || 0) + (Number(t.private6877Minor) || 0) + (Number(t.otherPrivateMinor) || 0);
    return {
      payableMinor: Number(t.payableMinor) || 0,
      public6385Minor: Number(t.public6385Minor) || 0,
      public5733Minor: Number(t.public5733Minor) || 0,
      private4203Minor: Number(t.private4203Minor) || 0,
      otherPrivateCombinedMinor: otherPrivCombined,
    };
  }, [summary]);

  const saveGlobalCap = async () => {
    if (limitYuan === loadedLimitYuan) return;
    try {
      await client.post('global-config/save', { publicCapMinor: Math.round((Number(limitYuan) || 0) * 100) });
      setLoadedLimitYuan(limitYuan);
      await load();
      Message.success('全局对公实发上限已更新');
    } catch (e) {
      Message.error(String(e));
    }
  };

  const saveOverride = async () => {
    if (!editRow) return;
    try {
      await client.post('payment-override/save', {
        periodMonth: month,
        employeeId: editRow.employeeId,
        employeeName: editRow.employeeName,
        public6385Minor: Math.round((Number(pub6385) || 0) * 100),
        public5733Minor: Math.round((Number(pub5733) || 0) * 100),
        bankRemark,
      });
      setEditRow(null);
      await load();
      Message.success('已保存单人对公调整');
    } catch (e) {
      Message.error(String(e));
    }
  };

  const showPreview = async () => {
    try {
      const res = await client.post<{ dilan: FinanceRow[]; naijue: FinanceRow[] }>('finance-export/preview', { periodMonth: month });
      setPreview(res);
    } catch (e) {
      Message.error(String(e));
    }
  };

  const rows = useMemo(() => {
    const raw = summary.printRows ?? summary.splits;
    const storeNames = [...new Set(raw.map(r => (r.storeNamesSummary ?? '').split('/')[0]?.trim() || ''))].filter(Boolean);
    const orderedNames = orderedWarehouses({
      warehouses: storeNames
        .filter(n => !n.includes('仓库') && !n.includes('公司'))
        .map(n => ({ id: n, name: n, province: inferWarehouseProvince(n), city: inferWarehouseCity(n) })),
    }).map(w => w.name);
    const rankMap = new Map<string, number>();
    orderedNames.forEach((n, idx) => rankMap.set(n, idx));
    const getRank = (r: SplitRow) => {
      const primary = (r.storeNamesSummary ?? '').split('/')[0]?.trim() || '';
      if (primary.includes('仓库') || primary.includes('公司')) return 100_000;
      return rankMap.get(primary) ?? 50_000;
    };
    return [...raw].sort((a, b) => getRank(a) - getRank(b));
  }, [summary]);
  const shortYm = month.length === 7 ? `${month.slice(2, 4)}.${month.slice(5, 7)}` : month;
  const financeCols = [
    { title: '姓名', dataIndex: 'employeeName' },
    { title: '基本工资', render: (_: unknown, r: FinanceRow) => `¥${money(r.baseMinor)}` },
    { title: '通讯费', render: (_: unknown, r: FinanceRow) => `¥${money(r.commMinor)}` },
    { title: '应发工资', render: (_: unknown, r: FinanceRow) => `¥${money(r.grossMinor)}` },
    { title: '扣款合计', render: (_: unknown, r: FinanceRow) => `¥${money(r.deductionMinor)}` },
    { title: '实发金额', render: (_: unknown, r: FinanceRow) => <strong>¥{money(r.netMinor)}</strong> },
    { title: '备注', dataIndex: 'note' },
  ];

  return (
    <section className="payroll-summary">
      <FinanceKpiStrip
        columns={5}
        items={[
          { key: 'payable', label: `总应付 (${rows.length}人)`, value: `¥${moneyInt(totals.payableMinor)}` },
          { key: 'pub6385', label: '对公 6385', value: `¥${moneyInt(totals.public6385Minor)}` },
          { key: 'pub5733', label: '对公 5733', value: `¥${moneyInt(totals.public5733Minor)}` },
          { key: 'priv4203', label: '工行 4203', value: `¥${moneyInt(totals.private4203Minor)}` },
          { key: 'otherPriv', label: '其余对私', value: `¥${moneyInt(totals.otherPrivateCombinedMinor)}` },
        ]}
      />
      {summary.progress && (
        <div className="payroll-summary-progress">
          <span>
            本月核对进度：在营门店 <strong>{summary.progress.verifiedMallCount} / {summary.progress.totalOpenMallCount}</strong> 家，
            仓库人员 <strong>{summary.progress.verifiedWhCount} / {summary.progress.totalActiveWhCount}</strong> 人
          </span>
          {summary.progress.verifiedMallCount < summary.progress.totalOpenMallCount ||
          summary.progress.verifiedWhCount < summary.progress.totalActiveWhCount ? (
            <span className="is-pending">
              （还有 {summary.progress.totalOpenMallCount - summary.progress.verifiedMallCount} 家门店、
              {summary.progress.totalActiveWhCount - summary.progress.verifiedWhCount} 位仓库人员未点「核对完成」）
            </span>
          ) : (
            <span className="is-done">✓ 本月全部已核对完成</span>
          )}
        </div>
      )}
      <div className="payroll-summary-bar">
        <div className="payroll-summary-actions">
          <Input
            size="small"
            prefix="对公上限(元)"
            value={limitYuan}
            onChange={setLimitYuan}
            onBlur={() => void saveGlobalCap()}
            style={{ width: 176 }}
          />
          <UiButton type="default" onClick={() => window.print()}>打印工资表</UiButton>
          <UiButton type="default" onClick={() => void showPreview()}>预览财务表</UiButton>
          <UiButton type="primary" onClick={() => void client.download('finance', { periodMonth: month }).catch(e => Message.error(String(e)))}>
            导出财务工资表
          </UiButton>
        </div>
      </div>

      <Table
        className="payroll-summary-table"
        size="small"
        border={{ wrapper: true, cell: true }}
        pagination={false}
        scroll={{ x: 'max-content' }}
        data={rows}
        rowKey="employeeId"
        summary={() => (
          <Table.Summary.Row className="payroll-summary-total-row">
            <Table.Summary.Cell>合计</Table.Summary.Cell>
            <Table.Summary.Cell>{rows.length}人</Table.Summary.Cell>
            <Table.Summary.Cell>{shortYm}</Table.Summary.Cell>
            <Table.Summary.Cell style={{ textAlign: 'right' }}>{moneyInt(totals.payableMinor)}</Table.Summary.Cell>
            <Table.Summary.Cell style={{ textAlign: 'right' }}>{moneyBlankZero(totals.public6385Minor)}</Table.Summary.Cell>
            <Table.Summary.Cell style={{ textAlign: 'right' }}>{moneyBlankZero(totals.public5733Minor)}</Table.Summary.Cell>
            <Table.Summary.Cell style={{ textAlign: 'right' }}>{moneyBlankZero(totals.private4203Minor)}</Table.Summary.Cell>
            <Table.Summary.Cell style={{ textAlign: 'right' }}>{moneyBlankZero(totals.otherPrivateCombinedMinor)}</Table.Summary.Cell>
            <Table.Summary.Cell />
            <Table.Summary.Cell />
            <Table.Summary.Cell />
          </Table.Summary.Row>
        )}
        columns={[
          { title: '门店', dataIndex: 'storeNamesSummary', width: 136 },
          { title: '姓名', dataIndex: 'employeeName', width: 76 },
          { title: '月份', width: 68, align: 'center' as const, render: () => shortYm },
          { title: '应付工资', width: 92, align: 'right' as const, render: (_, r) => <strong>{moneyInt((r as SplitRow).payableMinor)}</strong> },
          { title: '对公6385', width: 90, align: 'right' as const, render: (_, r) => moneyBlankZero((r as SplitRow).public6385Minor) },
          { title: '对公5733', width: 90, align: 'right' as const, render: (_, r) => moneyBlankZero((r as SplitRow).public5733Minor) },
          { title: '工行4203', width: 92, align: 'right' as const, render: (_, r) => moneyBlankZero((r as SplitRow).private4203Minor) },
          {
            title: '其余对私',
            width: 90,
            align: 'right' as const,
            render: (_, r) => {
              const x = r as SplitRow;
              return moneyBlankZero((x.private8547Minor ?? 0) + (x.private6877Minor ?? 0) + x.otherPrivateMinor);
            },
          },
          { title: '付款账户', dataIndex: 'payAccountLabel', width: 112 },
          { title: '备注（收款卡号）', dataIndex: 'bankRemark', width: 190 },
          {
            title: '操作',
            width: 84,
            fixed: 'right' as const,
            render: (_, r) => {
              const x = r as SplitRow;
              return UUID_RE.test(x.employeeId) ? (
                <UiCellLink
                  onClick={() => {
                    setEditRow(x);
                    setPub6385(String(x.public6385Minor / 100));
                    setPub5733(String(x.public5733Minor / 100));
                    setBankRemark(x.bankRemark ?? '');
                  }}
                >
                  调整对公
                </UiCellLink>
              ) : (
                <span style={{ color: 'var(--nj-color-text-muted)' }}>—</span>
              );
            },
          },
        ]}
      />

      <Modal title={`调整当月对公金额 · ${editRow?.employeeName ?? ''}`} visible={!!editRow} onCancel={() => setEditRow(null)} onOk={() => void saveOverride()}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Input prefix="对公 6385 (元)" value={pub6385} onChange={setPub6385} />
          <Input prefix="对公 5733 (元)" value={pub5733} onChange={setPub5733} />
          <Input prefix="银行卡备注" value={bankRemark} onChange={setBankRemark} />
        </div>
      </Modal>

      <Drawer title={`${month} 财务工资表预览`} visible={preview !== null} onCancel={() => setPreview(null)} footer={null} width={820}>
        {preview && (
          <Tabs defaultActiveTab="naijue">
            <Tabs.TabPane key="naijue" title={`对公6385职工工资 (${preview.naijue.length}人)`}>
              <Table size="small" pagination={false} rowKey="employeeId" data={preview.naijue} columns={financeCols} />
            </Tabs.TabPane>
            <Tabs.TabPane key="dilan" title={`对公5733职工工资 (${preview.dilan.length}人)`}>
              <Table size="small" pagination={false} rowKey="employeeId" data={preview.dilan} columns={financeCols} />
            </Tabs.TabPane>
          </Tabs>
        )}
      </Drawer>
    </section>
  );
}
