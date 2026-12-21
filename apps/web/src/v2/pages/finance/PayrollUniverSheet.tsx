import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { createUniver, LocaleType } from '@univerjs/presets';
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core';
import zhCN from '@univerjs/preset-sheets-core/locales/zh-CN';
import '@univerjs/preset-sheets-core/lib/index.css';

export interface PayrollEntry {
  employeeNameSnapshot: string;
  workDays: number | null;
  actualSalesMinor: number;
  netPayMinor: number;
  [key: string]: unknown;
}

export interface PayrollUniverSheetHandle {
  getSnapshotAndEntries(): { workbook: Record<string, unknown>; entries: PayrollEntry[] };
}

export interface PayrollUniverSheetProps {
  workbookJson?: unknown;
  readOnly?: boolean;
  kind?: 'mall' | 'warehouse';
  onCellSelected?: (cellRef: string) => void;
}

type CellObj = { v?: unknown; f?: string; s?: { bg?: { rgb: string }; bl?: number; cl?: { rgb: string }; ht?: number; vt?: number } };

const MALL_GROUPS: readonly [string, string, readonly string[]][] = [
  ['基本信息', '#F2F3F5', ['姓名', '上班天数']],
  ['基础薪资', '#E8F3FF', ['底薪', '其他薪资']],
  ['社保', '#F5E8FF', ['社保补贴/扣款']],
  ['小计', '#EEF5FF', ['基础+社保']],
  ['销售额', '#E5F7F6', ['销售指标', '实际销售收入']],
  ['考核及提成栏', '#FFF2E0', ['基础提成', '超额提成', '法定假日', '高温补贴', '岗位补贴', '工龄奖']],
  ['加班工资', '#FEFAE0', ['延时加班', '加班按班']],
  ['报销费用', '#EAF4F4', ['运费', '裤脚边', '垫付报销']],
  ['其他费用', '#FFECE8', ['奖励/补扣']],
  ['实发工资', '#DCEBFF', ['实发工资']],
];

const WH_GROUPS: readonly [string, string, readonly string[]][] = [
  ['考勤', '#F2F3F5', ['月份', '出勤天数', '月休']],
  ['薪资及福利', '#E8F3FF', ['基本工资', '无休补贴', '伙食补贴', '话费补贴', '社保补贴', '福利小计']],
  ['加班/计时', '#FFF2E0', ['工时(小时)', '单价', '计时/加班金额']],
  ['应付工资', '#E5F7F6', ['应付工资']],
  ['其他款项', '#FFECE8', ['应扣社保', '应扣/应补']],
  ['实付工资', '#DCEBFF', ['实付工资']],
];

export function makePayrollWorkbook(kind: 'mall' | 'warehouse' = 'mall'): Record<string, unknown> {
  const groups = kind === 'mall' ? MALL_GROUPS : WH_GROUPS;
  const cellData: Record<number, Record<number, CellObj>> = { 0: {}, 1: {} };
  const mergeData: { startRow: number; endRow: number; startColumn: number; endColumn: number }[] = [];
  let col = 0;
  for (const [gName, bg, subs] of groups) {
    const startCol = col;
    for (const sub of subs) {
      cellData[0]![col] = { v: col === startCol ? gName : '', s: { bg: { rgb: bg }, bl: 1, ht: 2, vt: 2 } };
      cellData[1]![col] = { v: sub, s: { bg: { rgb: '#FAFBFD' }, bl: 1, ht: 2, vt: 2 } };
      col++;
    }
    if (subs.length > 1) {
      mergeData.push({ startRow: 0, endRow: 0, startColumn: startCol, endColumn: col - 1 });
    }
  }
  const sheet: Record<string, unknown> = {
    id: 'payroll',
    name: kind === 'mall' ? '门店工资表' : '仓库个人工资表',
    rowCount: 60,
    columnCount: Math.max(col + 2, 16),
    cellData,
    defaultColumnWidth: 88,
    defaultRowHeight: 28,
    freeze: { xSplit: 1, ySplit: 2, startRow: 2, startColumn: 1 },
    mergeData,
  };
  return {
    id: 'payroll-workbook',
    name: '工资表',
    sheetOrder: ['payroll'],
    appVersion: '0.1.0',
    locale: LocaleType.ZH_CN,
    sheets: { payroll: sheet },
  };
}

export const defaultMallWorkbook = () => makePayrollWorkbook('mall');
export const defaultWarehouseWorkbook = () => makePayrollWorkbook('warehouse');

function extractEntriesFromSnapshot(snapshot: Record<string, unknown>, kind: 'mall' | 'warehouse'): PayrollEntry[] {
  const sheets = (snapshot.sheets ?? {}) as Record<string, { cellData?: Record<string, Record<string, CellObj>> }>;
  const firstSheet = Object.values(sheets)[0];
  const cellData = firstSheet?.cellData;
  if (!cellData) return [];

  // 定位关键列索引（从第 2 行二级表头识别）
  const headerRow = cellData['1'] ?? cellData['0'] ?? {};
  let daysCol = 1;
  let salesCol = -1;
  let netCol = -1;
  for (const [cKey, cell] of Object.entries(headerRow)) {
    const label = String(cell?.v ?? '').trim();
    const ci = Number(cKey);
    if (label.includes('天数')) daysCol = ci;
    if (label.includes('实际销售')) salesCol = ci;
    if (label.includes('实发') || label.includes('实付')) netCol = ci;
  }

  const out: PayrollEntry[] = [];
  const rowKeys = Object.keys(cellData).map(Number).filter(r => r >= 2).sort((a, b) => a - b);
  for (const r of rowKeys) {
    const row = cellData[String(r)];
    if (!row) continue;
    const name = String(row['0']?.v ?? '').trim();
    if (!name || name === '合计' || name === '小计') continue;
    const daysRaw = row[String(daysCol)]?.v;
    const daysNum = daysRaw !== undefined && daysRaw !== '' && Number.isFinite(Number(daysRaw)) ? Number(daysRaw) : null;
    const salesNum = salesCol >= 0 ? Number(row[String(salesCol)]?.v ?? 0) : 0;
    const netNum = netCol >= 0 ? Number(row[String(netCol)]?.v ?? 0) : 0;
    out.push({
      employeeNameSnapshot: name,
      workDays: daysNum,
      actualSalesMinor: Number.isFinite(salesNum) ? Math.round(salesNum * 100) : 0,
      netPayMinor: Number.isFinite(netNum) ? Math.round(netNum * 100) : 0,
      rowOrder: out.length,
      rowRef: `R${r + 1}`,
      ...(kind === 'warehouse' ? { periodMonth: name } : {}),
    });
  }
  return out;
}

export const PayrollUniverSheet = forwardRef<PayrollUniverSheetHandle, PayrollUniverSheetProps>(
  ({ workbookJson, readOnly = false, kind = 'mall', onCellSelected }, ref) => {
    const selectedRef = useRef(onCellSelected);
    selectedRef.current = onCellSelected;
    const host = useRef<HTMLDivElement>(null);
    const apiRef = useRef<{ getActiveWorkbook?: () => { save?: () => Record<string, unknown> } } | null>(null);

    useImperativeHandle(ref, () => ({
      getSnapshotAndEntries() {
        const snap = apiRef.current?.getActiveWorkbook?.()?.save?.() ?? makePayrollWorkbook(kind);
        return { workbook: snap, entries: extractEntriesFromSnapshot(snap, kind) };
      },
    }), [kind]);

    useEffect(() => {
      if (!host.current) return;
      const instance = createUniver({
        locale: LocaleType.ZH_CN,
        locales: { [LocaleType.ZH_CN]: zhCN },
        presets: [
          UniverSheetsCorePreset({
            container: host.current,
            header: false,
            toolbar: false,
            formulaBar: !readOnly,
            footer: false,
          }),
        ],
      });
      const initialData =
        workbookJson && typeof workbookJson === 'object' && Object.keys(workbookJson as object).length > 0
          ? workbookJson
          : makePayrollWorkbook(kind);
      instance.univerAPI.createWorkbook(initialData as never);
      apiRef.current = instance.univerAPI as never;

      const sub = (instance.univerAPI as any).addEvent?.(
        (instance.univerAPI as any).Event?.SelectionChanged,
        (params: { selections?: Array<{ range?: { startRow?: number; startColumn?: number } }> }) => {
          const range = params?.selections?.[0]?.range;
          if (!range) return;
          const colIdx = range.startColumn ?? 0;
          const rowIdx = range.startRow ?? 0;
          const colLetter = String.fromCharCode(65 + (colIdx % 26));
          selectedRef.current?.(`${colLetter}${rowIdx + 1}`);
        },
      );

      return () => {
        sub?.dispose?.();
        instance.univer.dispose();
        apiRef.current = null;
      };
    }, [workbookJson, kind, readOnly]);

    return <div className={`payroll-univer${readOnly ? ' is-readonly' : ''}`} ref={host} aria-label="工资电子表格" />;
  },
);

type SheetSnapshot = {
  cellData?: Record<string, Record<string, CellObj>>;
  mergeData?: Array<{ startRow: number; endRow: number; startColumn: number; endColumn: number }>;
};

export function PayrollReadOnlyGrid({ workbookJson }: { workbookJson?: unknown }) {
  const wb = (workbookJson ?? {}) as { sheets?: Record<string, SheetSnapshot> };
  const firstSheet = wb.sheets ? Object.values(wb.sheets)[0] : undefined;
  const cellData = firstSheet?.cellData;
  if (!cellData || Object.keys(cellData).length === 0) {
    return <div className="payroll-ro-empty">该月份暂无历史工资记录</div>;
  }

  const rowNums = Object.keys(cellData).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  let maxCol = 0;
  for (const r of rowNums) {
    const row = cellData[String(r)];
    if (!row) continue;
    for (const cKey of Object.keys(row)) {
      const ci = Number(cKey);
      if (Number.isFinite(ci) && ci > maxCol) maxCol = ci;
    }
  }
  const colCount = maxCol + 1;
  const merges = firstSheet.mergeData ?? [];
  const mergeStart = new Map<string, { rowSpan: number; colSpan: number }>();
  const mergeCovered = new Set<string>();
  for (const m of merges) {
    mergeStart.set(`${m.startRow}:${m.startColumn}`, {
      rowSpan: m.endRow - m.startRow + 1,
      colSpan: m.endColumn - m.startColumn + 1,
    });
    for (let r = m.startRow; r <= m.endRow; r++) {
      for (let c = m.startColumn; c <= m.endColumn; c++) {
        if (r !== m.startRow || c !== m.startColumn) mergeCovered.add(`${r}:${c}`);
      }
    }
  }

  return (
    <div className="payroll-ro-wrap" aria-label="历史工资只读表">
      <table className="payroll-ro-table">
        <tbody>
          {rowNums.map(r => {
            const row = cellData[String(r)] ?? {};
            const isHeader = r <= 1;
            const cells = [];
            for (let c = 0; c < colCount; c++) {
              const key = `${r}:${c}`;
              if (mergeCovered.has(key)) continue;
              const span = mergeStart.get(key);
              const cell = row[String(c)];
              const bg = cell?.s?.bg?.rgb;
              const bold = cell?.s?.bl === 1;
              const rawVal = cell?.v;
              const text = rawVal === undefined || rawVal === null ? '' : String(rawVal);
              const isNum = !isHeader && text !== '' && !Number.isNaN(Number(text));
              const TagName = isHeader ? 'th' : 'td';
              cells.push(
                <TagName
                  key={c}
                  rowSpan={span?.rowSpan}
                  colSpan={span?.colSpan}
                  className={`${c === 0 ? 'is-sticky-col' : ''} ${isNum ? 'is-num' : ''}`.trim()}
                  style={{
                    ...(bg ? { backgroundColor: bg } : {}),
                    ...(bold ? { fontWeight: 600 } : {}),
                  }}
                >
                  {text}
                </TagName>,
              );
            }
            return <tr key={r} className={isHeader ? 'is-header-row' : ''}>{cells}</tr>;
          })}
        </tbody>
      </table>
    </div>
  );
}
