import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import {
  formatExactMoney as formatMoney,
  type PerformancePeriodMode,
  type SalesPerformanceHallDetail,
  type SalesPerformanceReport,
  type WecomPerformanceSettingsView,
} from '../../../../../../packages/application/src/sales-performance-ports.ts';
import { StandardOverlay } from '../../../components/standard-overlay.tsx';
import { SourceMulti } from '../documents/source-controls.tsx';
import { downloadFinanceWorkbook, todayIso } from '../../../finance/client.ts';
import {
  SalesPerformanceHttpError,
  type SalesPerformanceHttpClient,
} from '../../../sales-performance/client.ts';

type CreateWorkbookFn = (
  rows: readonly (readonly string[])[],
  title: string,
  signal?: AbortSignal,
) => Promise<Uint8Array<ArrayBuffer>>;

export interface SalesPerformancePageProps {
  readonly client: SalesPerformanceHttpClient;
  readonly isAdmin: boolean;
  readonly initialMode: PerformancePeriodMode;
  readonly initialDate: string;
  readonly createWorkbook: CreateWorkbookFn;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  readonly onNavigate: (route: string) => void;
  readonly notify: (message: string) => void;
}

const PUSH_TIME_OPTIONS = [
  '18:00', '18:30', '19:00', '19:30', '20:00', '20:30',
  '21:00', '21:30', '22:00', '22:30', '23:00', '23:30',
] as const;

const MODE_LABELS: Readonly<Record<PerformancePeriodMode, string>> = {
  DAY: '每日业绩报告',
  WEEK: '每周业绩报告',
  MONTH: '每月业绩报告',
};

function shiftAnchorDate(mode: PerformancePeriodMode, anchorDate: string, delta: -1 | 1): string {
  const base = dayjs(anchorDate);
  if (!base.isValid()) return todayIso();
  if (mode === 'DAY') return base.add(delta, 'day').format('YYYY-MM-DD');
  if (mode === 'WEEK') return base.add(delta * 7, 'day').format('YYYY-MM-DD');
  return base.add(delta, 'month').startOf('month').format('YYYY-MM-DD');
}

function quickAnchorDate(mode: PerformancePeriodMode, preset: 'CURRENT' | 'PREVIOUS'): string {
  const now = todayIso();
  return preset === 'CURRENT' ? now : shiftAnchorDate(mode, now, -1);
}

function parseMinorCents(value: string): bigint {
  const s = value.trim();
  if (!s) return 0n;
  const neg = s.startsWith('-');
  const abs = neg || s.startsWith('+') ? s.slice(1) : s;
  const [intPart = '0', fracPart = ''] = abs.split('.');
  const frac2 = (fracPart + '00').slice(0, 2);
  const cents = BigInt(intPart || '0') * 100n + BigInt(frac2);
  return neg ? -cents : cents;
}

function formatMinorCents(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const intPart = abs / 100n;
  const fracPart = String(abs % 100n).padStart(2, '0');
  return `${neg ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

function formatLogTime(iso: string): string {
  const d = dayjs(iso);
  return d.isValid() ? d.format('MM-DD HH:mm') : iso.slice(0, 16);
}

export function SalesPerformancePage(props: SalesPerformancePageProps) {
  const { client, isAdmin, initialMode, initialDate, createWorkbook, onAccessFailure, onNavigate, notify } = props;

  const [mode, setMode] = useState<PerformancePeriodMode>(initialMode);
  const [anchorDate, setAnchorDate] = useState<string>(initialDate || todayIso());
  const [selectedHalls, setSelectedHalls] = useState<readonly { readonly id: string; readonly label: string }[]>([]);
  const [hallFilterResetKey, setHallFilterResetKey] = useState(0);

  const [report, setReport] = useState<SalesPerformanceReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reportSeqRef = useRef(0);

  // Drawer state
  const [selectedHallKey, setSelectedHallKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<SalesPerformanceHallDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailView, setDetailView] = useState<'style' | 'doc'>('style');
  const [detailType, setDetailType] = useState<'all' | 'SALE' | 'RETURN'>('all');
  const [detailSearch, setDetailSearch] = useState('');
  const detailSeqRef = useRef(0);

  // WeCom settings state
  const [wecomSettings, setWecomSettings] = useState<WecomPerformanceSettingsView | null>(null);
  const [wecomOpen, setWecomOpen] = useState(false);
  const [draftWebhook, setDraftWebhook] = useState('');
  const [draftClearWebhook, setDraftClearWebhook] = useState(false);
  const [draftDaily, setDraftDaily] = useState(false);
  const [draftWeekly, setDraftWeekly] = useState(false);
  const [draftMonthly, setDraftMonthly] = useState(false);
  const [draftPushTime, setDraftPushTime] = useState('22:00');
  const [wecomSaving, setWecomSaving] = useState(false);
  const [wecomPushing, setWecomPushing] = useState(false);
  const [wecomError, setWecomError] = useState<string | null>(null);

  const loadReport = useCallback(async () => {
    const seq = ++reportSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await client.queryReport({ mode, date: anchorDate });
      if (seq !== reportSeqRef.current) return;
      setReport(res);
    } catch (err) {
      if (seq !== reportSeqRef.current) return;
      if (err instanceof SalesPerformanceHttpError) {
        if (err.kind === 'aborted') return;
        if (err.kind === 'unauthenticated' || err.kind === 'forbidden') {
          onAccessFailure(err.kind);
          return;
        }
        setError(err.message);
      } else {
        setError('加载业绩报告失败，请稍后重试');
      }
    } finally {
      if (seq === reportSeqRef.current) setLoading(false);
    }
  }, [client, mode, anchorDate, onAccessFailure]);

  const loadWecomSettings = useCallback(async () => {
    try {
      const res = await client.getWecomSettings();
      setWecomSettings(res);
    } catch {
      // Non-blocking status readout
    }
  }, [client]);

  useEffect(() => { void loadReport(); }, [loadReport]);
  useEffect(() => { void loadWecomSettings(); }, [loadWecomSettings]);

  const openHallDetail = useCallback(async (hallKey: string) => {
    setSelectedHallKey(hallKey);
    setDetailView('style');
    setDetailType('all');
    setDetailSearch('');
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    const seq = ++detailSeqRef.current;
    try {
      const res = await client.queryHallDetail({ mode, date: anchorDate, hallKey });
      if (seq !== detailSeqRef.current) return;
      setDetail(res);
    } catch (err) {
      if (seq !== detailSeqRef.current) return;
      if (err instanceof SalesPerformanceHttpError) {
        if (err.kind === 'aborted') return;
        if (err.kind === 'unauthenticated' || err.kind === 'forbidden') {
          onAccessFailure(err.kind);
          return;
        }
        setDetailError(err.message);
      } else {
        setDetailError('加载营业厅商品明细失败');
      }
    } finally {
      if (seq === detailSeqRef.current) setDetailLoading(false);
    }
  }, [client, mode, anchorDate, onAccessFailure]);

  const closeDetail = useCallback(() => {
    ++detailSeqRef.current;
    setSelectedHallKey(null);
    setDetail(null);
    setDetailError(null);
  }, []);

  const openWecomModal = () => {
    setWecomError(null);
    setDraftWebhook('');
    setDraftClearWebhook(false);
    setDraftDaily(wecomSettings?.dailyEnabled ?? false);
    setDraftWeekly(wecomSettings?.weeklyEnabled ?? false);
    setDraftMonthly(wecomSettings?.monthlyEnabled ?? false);
    setDraftPushTime(wecomSettings?.pushTime ?? '22:00');
    setWecomOpen(true);
  };

  const handleSaveWecom = async () => {
    setWecomSaving(true);
    setWecomError(null);
    try {
      const updated = await client.saveWecomSettings({
        webhookUrl: draftWebhook.trim() || null,
        clearWebhook: draftClearWebhook,
        dailyEnabled: draftDaily,
        weeklyEnabled: draftWeekly,
        monthlyEnabled: draftMonthly,
        pushTime: draftPushTime,
      });
      setWecomSettings(updated);
      setWecomOpen(false);
      notify('企业微信推送设置已保存');
    } catch (err) {
      if (err instanceof SalesPerformanceHttpError) {
        if (err.kind === 'unauthenticated' || err.kind === 'forbidden') {
          onAccessFailure(err.kind);
          return;
        }
        setWecomError(err.message);
      } else {
        setWecomError('保存设置失败，请稍后重试');
      }
    } finally {
      setWecomSaving(false);
    }
  };

  const handlePushNow = async () => {
    setWecomPushing(true);
    setWecomError(null);
    try {
      const res = await client.pushWecom({
        mode,
        date: anchorDate,
        triggerKind: 'MANUAL',
      });
      await loadWecomSettings();
      if (res.ok) {
        notify(`已推送【${MODE_LABELS[mode]}】到企业微信群`);
      } else {
        setWecomError(res.errorMessage ?? '企业微信推送失败');
      }
    } catch (err) {
      if (err instanceof SalesPerformanceHttpError) {
        if (err.kind === 'unauthenticated' || err.kind === 'forbidden') {
          onAccessFailure(err.kind);
          return;
        }
        setWecomError(err.message);
      } else {
        setWecomError('推送失败，请稍后重试');
      }
    } finally {
      setWecomPushing(false);
    }
  };

  const hallOptions = useMemo(() => {
    if (!report) return [];
    return report.rows.map(r => ({
      id: r.hallKey,
      label: r.hallName + (!r.enabled && r.hallId !== null ? '（已撤柜）' : ''),
    }));
  }, [report]);

  const visibleRows = useMemo(() => {
    if (!report) return [];
    if (selectedHalls.length === 0) return report.rows;
    const selectedSet = new Set(selectedHalls.map(h => h.id));
    return report.rows.filter(r => selectedSet.has(r.hallKey));
  }, [report, selectedHalls]);

  const filteredSummary = useMemo(() => {
    let salesCents = 0n;
    let salesQty = 0;
    let returnQty = 0;
    let returnCents = 0n;
    let netSalesCents = 0n;
    let netQty = 0;
    let zeroHalls = 0;
    for (const r of visibleRows) {
      const s = parseMinorCents(r.salesAmount);
      const ret = parseMinorCents(r.returnAmount);
      const net = parseMinorCents(r.netSalesAmount);
      salesCents += s;
      salesQty += r.salesQty;
      returnQty += r.returnQty;
      returnCents += ret;
      netSalesCents += net;
      netQty += r.netQty;
      if (r.salesQty === 0 && r.returnQty === 0 && s === 0n && ret === 0n) zeroHalls++;
    }
    return {
      salesAmount: formatMinorCents(salesCents),
      salesQty,
      returnQty,
      returnAmount: formatMinorCents(returnCents),
      netSalesAmount: formatMinorCents(netSalesCents),
      netQty,
      hallCount: visibleRows.length,
      zeroHallCount: zeroHalls,
    };
  }, [visibleRows]);

  const filteredStyles = useMemo(() => {
    if (!detail) return [];
    const q = detailSearch.trim().toLowerCase();
    if (!q) return detail.byStyle;
    return detail.byStyle.filter(it =>
      it.productCode.toLowerCase().includes(q)
      || it.productName.toLowerCase().includes(q)
      || it.colorName.toLowerCase().includes(q)
      || it.sizeName.toLowerCase().includes(q),
    );
  }, [detail, detailSearch]);

  const filteredLines = useMemo(() => {
    if (!detail) return [];
    const q = detailSearch.trim().toLowerCase();
    return detail.lines.filter(it => {
      if (detailType !== 'all' && it.kind !== detailType) return false;
      if (!q) return true;
      return it.productCode.toLowerCase().includes(q)
        || it.productName.toLowerCase().includes(q)
        || it.colorName.toLowerCase().includes(q)
        || it.sizeName.toLowerCase().includes(q)
        || it.documentNumber.toLowerCase().includes(q);
    });
  }, [detail, detailType, detailSearch]);

  const exportReport = async () => {
    if (!report || loading) return;
    const reportTitle = MODE_LABELS[report.period.mode];
    const rows: string[][] = [
      ['营业厅', '销售额', '件数', '退货件数', '退货金额', '净销售额', '净件数'],
      ...visibleRows.map(r => [
        r.hallName + (!r.enabled && r.hallId !== null ? '（已撤柜）' : ''),
        r.salesAmount,
        String(r.salesQty),
        String(r.returnQty),
        r.returnAmount,
        r.netSalesAmount,
        String(r.netQty),
      ]),
      [
        '全公司合计',
        filteredSummary.salesAmount,
        String(filteredSummary.salesQty),
        String(filteredSummary.returnQty),
        filteredSummary.returnAmount,
        filteredSummary.netSalesAmount,
        String(filteredSummary.netQty),
      ],
    ];
    await downloadFinanceWorkbook(
      createWorkbook,
      rows,
      reportTitle,
      `${reportTitle}_${report.period.periodKey}.xlsx`,
    );
  };

  const exportDetail = async () => {
    if (!detail) return;
    if (detailView === 'style') {
      const rows: string[][] = [
        ['款号', '品名', '颜色', '尺码', '销件', '退件', '净件数', '净销售额'],
        ...filteredStyles.map(s => [
          s.productCode, s.productName, s.colorName, s.sizeName,
          String(s.salesQty), String(s.returnQty), String(s.netQty), s.netAmount,
        ]),
      ];
      await downloadFinanceWorkbook(createWorkbook, rows, `${detail.hallName}_款式汇总`, `${detail.hallName}_款式汇总_${detail.period.periodKey}.xlsx`);
    } else {
      const rows: string[][] = [
        ['日期', '销货单号', '类型', '款号', '品名', '颜色', '尺码', '件数', '单价', '净额'],
        ...filteredLines.map(l => [
          l.businessDate, l.documentNumber, l.kind === 'RETURN' ? '退货' : '销售',
          l.productCode, l.productName, l.colorName, l.sizeName,
          String(l.quantity), l.dealPrice, l.netAmount,
        ]),
      ];
      await downloadFinanceWorkbook(createWorkbook, rows, `${detail.hallName}_单据明细`, `${detail.hallName}_单据明细_${detail.period.periodKey}.xlsx`);
    }
  };

  const wecomScheduleText = useMemo(() => {
    if (!wecomSettings) return '读取中…';
    const parts: string[] = [];
    if (wecomSettings.dailyEnabled) parts.push('每日');
    if (wecomSettings.weeklyEnabled) parts.push('周日');
    if (wecomSettings.monthlyEnabled) parts.push('月末');
    if (!wecomSettings.webhookConfigured) return '未配置群机器人';
    if (parts.length === 0) return '已配置机器人（定时推送已关闭）';
    return `已启用（${parts.join(' / ')} ${wecomSettings.pushTime}）`;
  }, [wecomSettings]);

  return (
    <section className="fin-workbench sp-workbench">
      {/* 1. 头部 */}
      <div className="fin-head">
        <h1>业绩报告</h1>
        <div className="fin-actions">
          {isAdmin && (
            <button type="button" className="btn" disabled={!wecomSettings} onClick={openWecomModal}>
              企微推送设置
            </button>
          )}
          <button type="button" className="btn" disabled={!report || loading || Boolean(error)} onClick={() => void exportReport()}>
            导出 Excel
          </button>
        </div>
      </div>

      {/* 2. 筛选栏：与经营利润表 100% 同款干净控件（30px 严格等高，无拼装箭头） */}
      <div className="fin-filters">
        <div className="fin-field" style={{ minWidth: 'auto' }}>
          <label>报告周期</label>
          <div className="fin-seg">
            {([['DAY', '日报'], ['WEEK', '周报'], ['MONTH', '月报']] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`fin-seg-btn ${mode === k ? 'active' : ''}`}
                onClick={() => {
                  setMode(k);
                  closeDetail();
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="fin-field" style={{ minWidth: 'auto' }}>
          <label>{mode === 'DAY' ? '业务日期' : mode === 'WEEK' ? '周内任选一天' : '统计月份'}</label>
          {mode === 'MONTH' ? (
            <input
              type="month"
              className="fin-input sp-date-input"
              value={anchorDate.slice(0, 7)}
              onChange={e => { if (e.target.value) { setAnchorDate(`${e.target.value}-01`); closeDetail(); } }}
            />
          ) : (
            <input
              type="date"
              className="fin-input sp-date-input"
              value={anchorDate}
              onChange={e => { if (e.target.value) { setAnchorDate(e.target.value); closeDetail(); } }}
            />
          )}
        </div>

        <div className="fin-field" style={{ minWidth: 'auto' }}>
          <label>快捷切换</label>
          <div className="fin-seg">
            {([
              ['CURRENT', mode === 'DAY' ? '今天' : mode === 'WEEK' ? '本周' : '本月'],
              ['PREVIOUS', mode === 'DAY' ? '昨天' : mode === 'WEEK' ? '上周' : '上月'],
            ] as const).map(([preset, label]) => {
              const targetDate = quickAnchorDate(mode, preset);
              const isActive = mode === 'MONTH'
                ? anchorDate.slice(0, 7) === targetDate.slice(0, 7)
                : mode === 'WEEK'
                  ? report?.period.dateFrom === dayjs(targetDate).subtract((dayjs(targetDate).day() + 6) % 7, 'day').format('YYYY-MM-DD')
                  : anchorDate === targetDate;
              return (
                <button
                  key={preset}
                  type="button"
                  className={`fin-seg-btn ${isActive ? 'active' : ''}`}
                  onClick={() => { setAnchorDate(targetDate); closeDetail(); }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="fin-field sp-hall-filter-field">
          <label>营业厅</label>
          <span className="sp-hall-multi-host">
            <SourceMulti
              resetKey={hallFilterResetKey}
              label="营业厅"
              allLabel="全部营业厅"
              searchPlaceholder="搜索营业厅名称…"
              countUnit="个营业厅"
              summaryUnit="厅"
              selected={selectedHalls}
              items={hallOptions}
              change={next => setSelectedHalls(next)}
            />
          </span>
        </div>

        <div className="fin-filter-actions">
          <button
            type="button"
            className="btn"
            onClick={() => {
              setAnchorDate(todayIso());
              setSelectedHalls([]);
              setHallFilterResetKey(k => k + 1);
              closeDetail();
            }}
          >
            重置
          </button>
        </div>
      </div>

      {/* 3. 单行口径与统计说明 */}
      <div className="fin-query-note">
        <span>
          {report ? <>区间：<strong>{report.period.displayLabel}</strong> · </> : ''}
          仅统计已审核销货单，按折后行净额计算（销售额 - 退货金额 = 净销售额），按净销售额从高到低排列。
        </span>
        <span>
          共 <strong>{filteredSummary.hallCount}</strong> 个营业厅（有业绩 {filteredSummary.hallCount - filteredSummary.zeroHallCount} 个 · 无业绩 {filteredSummary.zeroHallCount} 个）
        </span>
      </div>

      {error && <div className="fin-impact-bar error" style={{ margin: '10px 16px 0' }}>{error}</div>}

      {/* 4. 各营业厅业绩表 */}
      <div className="fin-table-wrap">
        <table className="fin-table">
          <thead>
            <tr>
              <th>营业厅</th>
              <th className="fin-num">销售额</th>
              <th className="fin-num">件数</th>
              <th className="fin-num">退货件数</th>
              <th className="fin-num">退货金额</th>
              <th className="fin-num">净销售额</th>
              <th className="fin-num">净件数</th>
              <th className="fin-num">操作</th>
            </tr>
          </thead>
          <tbody>
            {loading && !report ? (
              <tr><td colSpan={8} className="fin-muted" style={{ textAlign: 'center', padding: 28 }}>正在统计业绩数据…</td></tr>
            ) : visibleRows.length === 0 ? (
              <tr><td colSpan={8} className="fin-muted" style={{ textAlign: 'center', padding: 28 }}>暂无匹配的营业厅</td></tr>
            ) : (
              <>
                <tr className="sp-total-top-row">
                  <td>{selectedHalls.length > 0 ? '所选营业厅合计' : '全公司合计'}</td>
                  <td className="fin-num">¥{formatMoney(filteredSummary.salesAmount)}</td>
                  <td className="fin-num">{filteredSummary.salesQty}</td>
                  <td className={`fin-num ${filteredSummary.returnQty > 0 ? 'fin-neg' : ''}`}>{filteredSummary.returnQty}</td>
                  <td className={`fin-num ${Number(filteredSummary.returnAmount) > 0 ? 'fin-neg' : ''}`}>¥{formatMoney(filteredSummary.returnAmount)}</td>
                  <td className="fin-num">¥{formatMoney(filteredSummary.netSalesAmount)}</td>
                  <td className="fin-num">{filteredSummary.netQty}</td>
                  <td className="fin-num fin-muted" style={{ fontWeight: 400 }}>—</td>
                </tr>
                {visibleRows.map(row => {
                  const isZero = row.salesQty === 0 && row.returnQty === 0 && Number(row.salesAmount) === 0 && Number(row.returnAmount) === 0;
                  const mutedCls = isZero ? 'fin-muted' : '';
                  return (
                    <tr
                      key={row.hallKey}
                      className={`${isZero ? '' : 'sp-clickable-row'} ${selectedHallKey === row.hallKey ? 'fin-selected-row' : ''}`}
                      onClick={() => { if (!isZero) void openHallDetail(row.hallKey); }}
                    >
                      <td>
                        <strong className={mutedCls}>{row.hallName}</strong>
                        {!row.enabled && row.hallId !== null && <span className="fin-tag gray" style={{ marginLeft: 6 }}>已撤柜</span>}
                      </td>
                      <td className={`fin-num ${mutedCls}`}>¥{formatMoney(row.salesAmount)}</td>
                      <td className={`fin-num ${mutedCls}`}>{row.salesQty}</td>
                      <td className={`fin-num ${row.returnQty > 0 ? 'fin-neg' : 'fin-muted'}`}>{row.returnQty}</td>
                      <td className={`fin-num ${Number(row.returnAmount) > 0 ? 'fin-neg' : 'fin-muted'}`}>¥{formatMoney(row.returnAmount)}</td>
                      <td className={`fin-num ${mutedCls}`}><strong>¥{formatMoney(row.netSalesAmount)}</strong></td>
                      <td className={`fin-num ${mutedCls}`}><strong>{row.netQty}</strong></td>
                      <td className="fin-num">
                        {isZero ? (
                          <span className="fin-muted">—</span>
                        ) : (
                          <button
                            type="button"
                            className="fin-link-btn"
                            onClick={e => { e.stopPropagation(); void openHallDetail(row.hallKey); }}
                          >
                            看明细 ›
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </>
            )}
          </tbody>
        </table>
      </div>

      {/* 5. 底栏：全公司汇总 + 企微自动推送状态 */}
      <div className="fin-foot">
        <div className="fin-totals">
          <span>净销售额 <strong className="fin-blue">¥{formatMoney(filteredSummary.netSalesAmount)}</strong>（{filteredSummary.netQty} 件）</span>
          <span>销售额 <strong>¥{formatMoney(filteredSummary.salesAmount)}</strong>（{filteredSummary.salesQty} 件）</span>
          <span>退货 <strong className={Number(filteredSummary.returnAmount) > 0 ? 'fin-neg' : ''}>¥{formatMoney(filteredSummary.returnAmount)}</strong>（{filteredSummary.returnQty} 件）</span>
          <span className="fin-muted">
            企微推送：<strong>{wecomScheduleText}</strong>
            {wecomSettings?.lastLog ? ` · 上次 ${formatLogTime(wecomSettings.lastLog.createdAt)}（${wecomSettings.lastLog.status === 'SENT' ? '成功' : '失败'}）` : ''}
          </span>
        </div>
        {isAdmin && (
          <button type="button" className="fin-link-btn" disabled={!wecomSettings} onClick={openWecomModal}>
            预览群消息 / 手动补发 ›
          </button>
        )}
      </div>

      {/* 6. 右侧商品明细抽屉（系统 StandardOverlay Arco Drawer） */}
      {selectedHallKey && (
        <StandardOverlay
          kind="drawer"
          width={760}
          closePlacement="header"
          closeLabel="关闭商品销售明细"
          close={closeDetail}
          maskClosable
          className="sp-detail-drawer"
          title={(
            <div className="sp-drawer-title">
              <span>{detail?.hallName ?? '营业厅'} · 商品销售明细</span>
              {report && <span className="fin-tag gray">{report.period.displayLabel}</span>}
            </div>
          )}
        >
          <div className="sp-drawer-content">
            {detail && (
              <div className="fin-info-strip">
                <span>销售额 <strong>¥{formatMoney(detail.summary.salesAmount)}</strong>（{detail.summary.salesQty} 件）</span>
                <span>退货 <strong className={Number(detail.summary.returnAmount) > 0 ? 'fin-neg' : ''}>¥{formatMoney(detail.summary.returnAmount)}</strong>（{detail.summary.returnQty} 件）</span>
                <span>净销售额 <strong className="fin-blue">¥{formatMoney(detail.summary.netSalesAmount)}</strong>（{detail.summary.netQty} 件）</span>
                <div style={{ marginLeft: 'auto' }}>
                  <button type="button" className="btn" disabled={detailLoading} onClick={() => void exportDetail()}>导出明细</button>
                </div>
              </div>
            )}

            <div className="sp-drawer-toolbar">
              <div className="sp-drawer-toolbar-left">
                <div className="fin-seg">
                  <button
                    type="button"
                    className={`fin-seg-btn ${detailView === 'style' ? 'active' : ''}`}
                    onClick={() => setDetailView('style')}
                  >
                    按款式汇总
                  </button>
                  <button
                    type="button"
                    className={`fin-seg-btn ${detailView === 'doc' ? 'active' : ''}`}
                    onClick={() => setDetailView('doc')}
                  >
                    按单据明细
                  </button>
                </div>
                {detailView === 'doc' && (
                  <div className="fin-seg">
                    {([['all', '全部'], ['SALE', '仅销售'], ['RETURN', '仅退货']] as const).map(([k, label]) => (
                      <button
                        key={k}
                        type="button"
                        className={`fin-seg-btn ${detailType === k ? 'active' : ''}`}
                        onClick={() => setDetailType(k)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div style={{ width: 196 }}>
                <input
                  className="fin-input"
                  value={detailSearch}
                  placeholder="搜款号 / 品名 / 颜色"
                  onChange={e => setDetailSearch(e.target.value)}
                />
              </div>
            </div>

            {detailError && <div className="fin-impact-bar error">{detailError}</div>}

            {detail?.truncated && detailView === 'doc' && (
              <div className="fin-impact-bar">
                本期单据明细共 {detail.totalLines} 条，当前展示最近 1000 条；建议在「按款式汇总」查看完整统计。
              </div>
            )}

            <div className="fin-table-wrap sp-drawer-table-wrap">
              {detailLoading ? (
                <div className="fin-muted" style={{ textAlign: 'center', padding: 32 }}>正在加载商品明细…</div>
              ) : detailView === 'style' ? (
                <table className="fin-table">
                  <thead>
                    <tr>
                      <th>款号 / 品名</th>
                      <th>颜色 / 尺码</th>
                      <th className="fin-num">销件</th>
                      <th className="fin-num">退件</th>
                      <th className="fin-num">净件数</th>
                      <th className="fin-num">净销售额</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredStyles.length === 0 ? (
                      <tr><td colSpan={6} className="fin-muted" style={{ textAlign: 'center', padding: 28 }}>该时段暂无销售商品</td></tr>
                    ) : filteredStyles.map(s => (
                      <tr key={s.styleKey}>
                        <td>
                          <strong>{s.productCode ? `${s.productCode} ` : ''}{s.productName}</strong>
                        </td>
                        <td className="fin-muted">{[s.colorName, s.sizeName].filter(Boolean).join(' / ') || '—'}</td>
                        <td className="fin-num">{s.salesQty}</td>
                        <td className={`fin-num ${s.returnQty > 0 ? 'fin-neg' : 'fin-muted'}`}>{s.returnQty}</td>
                        <td className="fin-num"><strong>{s.netQty}</strong></td>
                        <td className="fin-num"><strong>¥{formatMoney(s.netAmount)}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table className="fin-table">
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th>销货单号</th>
                      <th>款式 / 规格</th>
                      <th>类型</th>
                      <th className="fin-num">件数</th>
                      <th className="fin-num">单价</th>
                      <th className="fin-num">净额</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLines.length === 0 ? (
                      <tr><td colSpan={7} className="fin-muted" style={{ textAlign: 'center', padding: 28 }}>该时段暂无单据明细</td></tr>
                    ) : filteredLines.map(l => (
                      <tr key={l.lineId}>
                        <td className="fin-muted">{l.businessDate}</td>
                        <td>
                          <button
                            type="button"
                            className="fin-link-btn"
                            onClick={() => { closeDetail(); onNavigate(`sales/view/${encodeURIComponent(l.salesId)}`); }}
                          >
                            {l.documentNumber}
                          </button>
                        </td>
                        <td>
                          <div>{l.productCode ? `${l.productCode} ` : ''}{l.productName}</div>
                          <div className="fin-muted" style={{ fontSize: 11 }}>{[l.colorName, l.sizeName].filter(Boolean).join(' / ')}</div>
                        </td>
                        <td>
                          <span className={`fin-tag ${l.kind === 'RETURN' ? 'red' : 'green'}`}>
                            {l.kind === 'RETURN' ? '退货' : '销售'}
                          </span>
                        </td>
                        <td className={`fin-num ${l.kind === 'RETURN' ? 'fin-neg' : ''}`}>{l.quantity > 0 ? `+${l.quantity}` : l.quantity}</td>
                        <td className="fin-num">¥{formatMoney(l.dealPrice)}</td>
                        <td className={`fin-num ${l.kind === 'RETURN' ? 'fin-neg' : ''}`}>
                          {l.netAmount.startsWith('-') ? `-¥${formatMoney(l.netAmount.slice(1))}` : `¥${formatMoney(l.netAmount)}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </StandardOverlay>
      )}

      {/* 7. 企微推送设置弹窗（系统 StandardOverlay Arco Modal，左右同屏配置 + 实时预览） */}
      {wecomOpen && isAdmin && (
        <StandardOverlay
          kind="modal"
          width={760}
          closePlacement="header"
          closeLabel="关闭企业微信推送设置"
          close={() => setWecomOpen(false)}
          className="sp-wecom-modal"
          title="企业微信群机器人推送设置"
          footer={(
            <div className="sp-modal-footer">
              <button
                type="button"
                className="btn"
                disabled={wecomPushing || wecomSaving || !wecomSettings?.webhookConfigured || draftClearWebhook || Boolean(draftWebhook.trim())}
                title={draftWebhook.trim() ? '请先保存新的群机器人地址后再补发' : undefined}
                onClick={() => void handlePushNow()}
              >
                {wecomPushing ? '发送中…' : draftWebhook.trim() ? '请先保存地址再补发' : `立即补发当前${mode === 'DAY' ? '日报' : mode === 'WEEK' ? '周报' : '月报'}`}
              </button>
              <div className="fin-actions">
                <button type="button" className="btn" disabled={wecomSaving} onClick={() => setWecomOpen(false)}>取消</button>
                <button type="button" className="btn primary" disabled={wecomSaving} onClick={() => void handleSaveWecom()}>
                  {wecomSaving ? '保存中…' : '保存设置'}
                </button>
              </div>
            </div>
          )}
        >
          <div className="sp-wecom-grid">
            <div className="sp-wecom-form">
              {wecomError && <div className="fin-impact-bar error">{wecomError}</div>}

              <div className="fin-field">
                <label>群机器人 Webhook 地址</label>
                <input
                  className="fin-input"
                  value={draftWebhook}
                  disabled={draftClearWebhook}
                  placeholder={wecomSettings?.webhookMasked ? `已配置：${wecomSettings.webhookMasked}（留空保持不变）` : 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...'}
                  onChange={e => setDraftWebhook(e.target.value)}
                />
                {wecomSettings?.webhookConfigured && (
                  <div className="sp-webhook-hint">
                    <span className="fin-muted">在企业微信群右上角「添加群机器人」获取地址；为保护密钥，已保存地址脱敏显示。</span>
                    <button
                      type="button"
                      className="fin-link-btn"
                      onClick={() => setDraftClearWebhook(v => !v)}
                    >
                      {draftClearWebhook ? '撤销清空' : '清空已保存地址'}
                    </button>
                  </div>
                )}
              </div>

              <div className="fin-field">
                <label>自动推送计划（仅正式环境自动发送，重启防漏发防重发）</label>
                <div className="sp-switch-list">
                  <div className="sp-switch-row">
                    <div>
                      <div className="sp-switch-title">每日业绩报告</div>
                      <div className="sp-switch-desc">每天发送当天全公司及各营业厅业绩</div>
                    </div>
                    <label className="sp-switch">
                      <input type="checkbox" checked={draftDaily} onChange={e => setDraftDaily(e.target.checked)} />
                      <span className="sp-switch-track" />
                    </label>
                  </div>
                  <div className="sp-switch-row">
                    <div>
                      <div className="sp-switch-title">每周业绩报告</div>
                      <div className="sp-switch-desc">每周日加发一条（统计周一至周日）</div>
                    </div>
                    <label className="sp-switch">
                      <input type="checkbox" checked={draftWeekly} onChange={e => setDraftWeekly(e.target.checked)} />
                      <span className="sp-switch-track" />
                    </label>
                  </div>
                  <div className="sp-switch-row">
                    <div>
                      <div className="sp-switch-title">每月业绩报告</div>
                      <div className="sp-switch-desc">每月最后一天加发一条（1 号至月末）</div>
                    </div>
                    <label className="sp-switch">
                      <input type="checkbox" checked={draftMonthly} onChange={e => setDraftMonthly(e.target.checked)} />
                      <span className="sp-switch-track" />
                    </label>
                  </div>
                </div>
              </div>

              <div className="sp-switch-row">
                <div>
                  <div className="sp-switch-title">每日推送时间</div>
                  <div className="sp-switch-desc">日 / 周 / 月报统一按此时间发送</div>
                </div>
                <select
                  className="fin-select"
                  value={draftPushTime}
                  style={{ width: 108 }}
                  onChange={e => setDraftPushTime(e.target.value)}
                >
                  {PUSH_TIME_OPTIONS.map(t => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="sp-wecom-preview">
              <div className="sp-preview-head">
                <strong>企微群消息效果预览</strong>
                <span className="fin-muted">每天 {draftPushTime} 自动发送</span>
              </div>
              <div className="sp-preview-bubble">
                <div className="sp-preview-title">
                  【{MODE_LABELS[mode]}】{report?.period.displayLabel ?? anchorDate}
                </div>
                <div className="sp-preview-total">
                  <div>
                    <strong>全公司合计</strong>：净销 <strong className="fin-blue">¥{formatMoney(report?.summary.netSalesAmount ?? '0.00')}</strong>（{report?.summary.netQty ?? 0}件）
                  </div>
                  <div className="fin-muted">
                    销 ¥{formatMoney(report?.summary.salesAmount ?? '0.00')}（{report?.summary.salesQty ?? 0}件）｜退 ¥{formatMoney(report?.summary.returnAmount ?? '0.00')}（{report?.summary.returnQty ?? 0}件）
                  </div>
                </div>
                <div className="sp-preview-halls">
                  {(report?.rows ?? []).slice(0, 5).map(r => {
                    const isZero = r.salesQty === 0 && r.returnQty === 0 && Number(r.salesAmount) === 0;
                    return (
                      <div key={r.hallKey} className={`sp-preview-hall ${isZero ? 'zero' : ''}`}>
                        <div>
                          <strong>{r.hallName}{!r.enabled && r.hallId !== null ? '（已撤柜）' : ''}</strong>：净 <strong>¥{formatMoney(r.netSalesAmount)}</strong>（{r.netQty}件）
                        </div>
                        <div className="fin-muted">
                          销 ¥{formatMoney(r.salesAmount)}（{r.salesQty}件）｜退 ¥{formatMoney(r.returnAmount)}（{r.returnQty}件）
                        </div>
                      </div>
                    );
                  })}
                  {(report?.rows.length ?? 0) > 5 && (
                    <div className="fin-muted">… 其余 {(report?.rows.length ?? 0) - 5} 个营业厅（共 {report?.rows.length} 个）</div>
                  )}
                </div>
                <div className="fin-muted" style={{ fontSize: 11 }}>
                  定时推送 · 截至 {draftPushTime} 已审核数据
                </div>
                <div className="fin-blue" style={{ fontSize: 12 }}>
                  点此打开系统查看各营业厅商品明细 ›
                </div>
              </div>
            </div>
          </div>
        </StandardOverlay>
      )}
    </section>
  );
}
