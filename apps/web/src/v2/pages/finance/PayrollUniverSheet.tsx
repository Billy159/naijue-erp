import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '@arco-design/web-react';
import {
  colIndexToLetter,
  recalculateMatrix,
  shiftFormulaRow,
  toCellRef,
  type CellMatrix,
  type SheetCell,
} from './payroll-formula.ts';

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
  questions?: Array<{ cell_ref: string; question_note: string; status: 'OPEN' | 'RESOLVED' }> | undefined;
  yoyAnomalies?: Array<{ employeeName: string; percent: number }> | undefined;
  onCellSelected?: ((cellRef: string) => void) | undefined;
}

type MergeRange = { startRow: number; endRow: number; startColumn: number; endColumn: number };
type SheetSnapshot = {
  id?: string;
  name?: string;
  rowCount?: number;
  columnCount?: number;
  cellData?: CellMatrix;
  mergeData?: MergeRange[];
  defaultColumnWidth?: number;
  defaultRowHeight?: number;
  freeze?: Record<string, number>;
  rowData?: Record<string, unknown>;
};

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
  const cellData: CellMatrix = { '0': {}, '1': {} };
  const mergeData: MergeRange[] = [];
  let col = 0;
  for (const [gName, bg, subs] of groups) {
    const startCol = col;
    for (const sub of subs) {
      cellData['0']![String(col)] = { v: col === startCol ? gName : '', s: { bg: { rgb: bg }, bl: 1, ht: 2, vt: 2 } };
      cellData['1']![String(col)] = { v: sub, s: { bg: { rgb: '#FAFBFD' }, bl: 1, ht: 2, vt: 2 } };
      col++;
    }
    if (subs.length > 1) {
      mergeData.push({ startRow: 0, endRow: 0, startColumn: startCol, endColumn: col - 1 });
    }
  }
  const sheet: SheetSnapshot = {
    id: 'payroll',
    name: kind === 'mall' ? '门店工资表' : '仓库个人工资表',
    rowCount: 20,
    columnCount: col,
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
    locale: 'zhCN',
    sheets: { payroll: sheet },
  };
}

export const defaultMallWorkbook = () => makePayrollWorkbook('mall');
export const defaultWarehouseWorkbook = () => makePayrollWorkbook('warehouse');

function extractEntriesFromMatrix(cellData: CellMatrix, kind: 'mall' | 'warehouse'): PayrollEntry[] {
  const headerRow1 = cellData['1'] ?? {};
  const headerRow0 = cellData['0'] ?? {};
  let daysCol = 1;
  let salesCol = -1;
  let netCol = -1;
  const colKeys = new Set([...Object.keys(headerRow0), ...Object.keys(headerRow1)]);
  for (const cKey of colKeys) {
    const label = `${String(headerRow0[cKey]?.v ?? '')} ${String(headerRow1[cKey]?.v ?? '')}`.trim();
    const ci = Number(cKey);
    if (!Number.isFinite(ci)) continue;
    if (label.includes('天数')) daysCol = ci;
    if (label.includes('实际销售')) salesCol = ci;
    if (label.includes('实发') || label.includes('实付')) netCol = ci;
  }

  const JUNK_NAME_RE = /^(底薪|养老社保|社保|销售奖励|福利费|加班工资|其他工资|垫付费用|其他奖励|活动\/裤边|合计|小计|备注|说明|招聘)/;
  const out: PayrollEntry[] = [];
  const rowKeys = Object.keys(cellData).map(Number).filter(r => Number.isFinite(r) && r >= 2).sort((a, b) => a - b);
  for (const r of rowKeys) {
    const row = cellData[String(r)];
    if (!row) continue;
    const name = String(row['0']?.v ?? '').trim();
    if (!name) continue;
    if (name === '合计' || name === '小计' || name.startsWith('合计') || JUNK_NAME_RE.test(name)) break;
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

function cloneMatrix(m: CellMatrix): CellMatrix {
  const out: CellMatrix = {};
  for (const [rk, row] of Object.entries(m)) {
    out[rk] = {};
    for (const [ck, cell] of Object.entries(row)) {
      out[rk]![ck] = { ...cell, ...(cell.s ? { s: { ...cell.s } } : {}) };
    }
  }
  return out;
}

function parseInputCell(raw: string, prevStyle?: SheetCell['s']): SheetCell | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if (trimmed.startsWith('=')) {
    return { f: trimmed, v: '', ...(prevStyle ? { s: prevStyle } : {}) };
  }
  const num = Number(trimmed);
  if (trimmed !== '' && !Number.isNaN(num) && /^-?\d+(\.\d+)?$/.test(trimmed)) {
    return { v: num, ...(prevStyle ? { s: prevStyle } : {}) };
  }
  return { v: raw, ...(prevStyle ? { s: prevStyle } : {}) };
}

function formatDisplayVal(v: unknown, isNetCol: boolean): string {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '';
    if (isNetCol) return String(Math.round(v));
    const rounded = Math.round(v * 100) / 100;
    return Number.isInteger(rounded) ? String(rounded) : String(rounded);
  }
  return String(v);
}

function formatCompactHeader(raw: string): { short: string; full: string } {
  const full = raw.replace(/\s+/g, ' ').trim();
  if (!full) return { short: '', full: '' };
  let s = full
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\d+(?:\.\d+)?\s*元\s*\/\s*[月天班小时次]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const rewrites: Array<[RegExp, string]> = [
    [/^营业员$/, '姓名'],
    [/^薪资合计$/, '基础+社保'],
    [/^基础薪资及社保合计$/, '基础+社保'],
    [/^垫付费用报销$/, '报销费用'],
    [/^其他款$/, '其他费用'],
    [/^全勤\/无休\/其他补贴$/, '全勤/无休'],
    [/^餐补\/交通\/通讯\/化妆$/, '餐交通讯补'],
    [/^社保补贴\/社保个人部分扣款$/, '社保补/扣'],
    [/^总销售指标$/, '销售指标'],
    [/^实际销售收入$/, '实际销售'],
    [/^基础指标内提成([\d.]+%?)$/, '基础提成$1'],
    [/^超额.*?按([\d.]+%?)提.*$/, '超额$1'],
    [/^\d+[-–~]\d+%部分按([\d.]+%?)提.*$/, '超额$1'],
    [/^\d+%以上按([\d.]+%?)提.*$/, '超额$1'],
    [/^法定节假日上班补贴.*$/, '假日补贴'],
    [/^一年后工龄补贴.*$/, '工龄奖'],
    [/^做账费及其他补贴$/, '做账补贴'],
    [/^活动\/裤边票\/修改$/, '活动/裤边'],
    [/^垫付运费和其他费用报销$/, '垫付报销'],
    [/^违纪罚款\/处罚$/, '违纪扣款'],
    [/^意外险\s*包干报销$/, '意外险'],
  ];
  for (const [re, rep] of rewrites) {
    s = s.replace(re, rep);
  }
  return { short: s || full, full };
}

function parseInitialWorkbook(workbookJson: unknown, kind: 'mall' | 'warehouse') {
  const base =
    workbookJson && typeof workbookJson === 'object' && Object.keys(workbookJson as object).length > 0
      ? (workbookJson as Record<string, unknown>)
      : makePayrollWorkbook(kind);
  const sheets = (base.sheets ?? {}) as Record<string, SheetSnapshot>;
  const sheetKey = Object.keys(sheets)[0] ?? 'payroll';
  const sheet = sheets[sheetKey] ?? (makePayrollWorkbook(kind).sheets as Record<string, SheetSnapshot>).payroll!;
  const rawMatrix = sheet.cellData ? cloneMatrix(sheet.cellData) : {};
  const matrix = recalculateMatrix(rawMatrix);
  const merges = Array.isArray(sheet.mergeData) ? sheet.mergeData : [];
  return { base, sheetKey, sheet, matrix, merges };
}

export const PayrollUniverSheet = forwardRef<PayrollUniverSheetHandle, PayrollUniverSheetProps>(
  ({ workbookJson, readOnly = false, kind = 'mall', questions = [], yoyAnomalies = [], onCellSelected }, ref) => {
    const parsed = useMemo(() => parseInitialWorkbook(workbookJson, kind), [workbookJson, kind]);
    const [matrix, setMatrix] = useState<CellMatrix>(parsed.matrix);
    const [undoStack, setUndoStack] = useState<CellMatrix[]>([]);
    const [redoStack, setRedoStack] = useState<CellMatrix[]>([]);
    const [anchor, setAnchor] = useState<{ r: number; c: number }>({ r: 2, c: 0 });
    const [focus, setFocus] = useState<{ r: number; c: number }>({ r: 2, c: 0 });
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState('');
    const draggingRef = useRef(false);
    const gridWrapRef = useRef<HTMLDivElement>(null);
    const inlineInputRef = useRef<HTMLInputElement>(null);
    const formulaInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
      setMatrix(parsed.matrix);
      setUndoStack([]);
      setRedoStack([]);
      setAnchor({ r: 2, c: 0 });
      setFocus({ r: 2, c: 0 });
      setEditing(false);
      setDraft('');
    }, [parsed]);

    const selectedRefCb = useRef(onCellSelected);
    selectedRefCb.current = onCellSelected;
    useEffect(() => {
      selectedRefCb.current?.(toCellRef(anchor.r, anchor.c));
    }, [anchor]);

    const { bodyRows, totalRowIdx, rowCount, colCount, netColIdx } = useMemo(() => {
      const rNums = Object.keys(matrix).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
      let maxC = 10;
      let netC = -1;
      let foundTotal = -1;
      for (const rk of Object.keys(matrix)) {
        const row = matrix[rk];
        if (!row) continue;
        const rn = Number(rk);
        if (rn >= 2) {
          const name = String(row['0']?.v ?? '').trim();
          if ((name === '合计' || name.startsWith('合计')) && foundTotal < 0) foundTotal = rn;
        }
        for (const ck of Object.keys(row)) {
          const ci = Number(ck);
          if (Number.isFinite(ci) && ci > maxC) maxC = ci;
          if (rk === '0' || rk === '1') {
            const lbl = String(row[ck]?.v ?? '');
            if (lbl.includes('实发') || lbl.includes('实付')) netC = ci;
          }
        }
      }
      // 只展示表头 + 员工行（有合计行时停在合计行前，不再在底部堆砌空行）
      const lastDataR = foundTotal >= 0
        ? foundTotal - 1
        : Math.max(rNums.length > 0 ? Math.max(...rNums) : 2, 4);
      const rowsList: number[] = [];
      for (let r = 0; r <= Math.max(lastDataR, 2); r++) {
        if (r !== foundTotal) rowsList.push(r);
      }
      const totalRows = Math.max(lastDataR + 1, foundTotal + 1, 3);
      return { bodyRows: rowsList, totalRowIdx: foundTotal, rowCount: totalRows, colCount: maxC + 1, netColIdx: netC };
    }, [matrix]);

    const { mergeStart, mergeCovered } = useMemo(() => {
      const start = new Map<string, { rowSpan: number; colSpan: number }>();
      const covered = new Set<string>();
      for (const m of parsed.merges) {
        start.set(`${m.startRow}:${m.startColumn}`, {
          rowSpan: m.endRow - m.startRow + 1,
          colSpan: m.endColumn - m.startColumn + 1,
        });
        for (let r = m.startRow; r <= m.endRow; r++) {
          for (let c = m.startColumn; c <= m.endColumn; c++) {
            if (r !== m.startRow || c !== m.startColumn) covered.add(`${r}:${c}`);
          }
        }
      }
      // 单层列（第 1 行有标题、第 2 行为空且未横向合并）自动上下合并居中，消除空白断层
      const r0 = matrix['0'] ?? {};
      const r1 = matrix['1'] ?? {};
      for (let c = 0; c < colCount; c++) {
        const k0 = `0:${c}`;
        const k1 = `1:${c}`;
        if (start.has(k0) || covered.has(k0) || start.has(k1) || covered.has(k1)) continue;
        const v0 = String(r0[String(c)]?.v ?? '').trim();
        const v1 = String(r1[String(c)]?.v ?? '').trim();
        if (v0 && !v1) {
          start.set(k0, { rowSpan: 2, colSpan: 1 });
          covered.add(k1);
        }
      }
      return { mergeStart: start, mergeCovered: covered };
    }, [parsed.merges, matrix, colCount]);

    const openQuestionMap = useMemo(() => {
      const map = new Map<string, string>();
      for (const q of questions) {
        if (q.status === 'OPEN') map.set(q.cell_ref.toUpperCase(), q.question_note);
      }
      return map;
    }, [questions]);

    const anomalyNames = useMemo(() => new Set(yoyAnomalies.map(a => a.employeeName)), [yoyAnomalies]);

    const pushMatrix = useCallback((nextRaw: CellMatrix) => {
      const next = recalculateMatrix(nextRaw);
      setMatrix(prev => {
        setUndoStack(st => [...st.slice(-49), prev]);
        setRedoStack([]);
        return next;
      });
    }, []);

    const getCellRaw = useCallback((r: number, c: number): string => {
      const cell = matrix[String(r)]?.[String(c)];
      if (!cell) return '';
      if (cell.f) return cell.f;
      return cell.v === undefined || cell.v === null ? '' : String(cell.v);
    }, [matrix]);

    const commitDraft = useCallback((rawText: string, r: number, c: number) => {
      const next = cloneMatrix(matrix);
      const rk = String(r);
      const ck = String(c);
      const prevStyle = next[rk]?.[ck]?.s;
      const parsedCell = parseInputCell(rawText, prevStyle);
      if (!parsedCell) {
        if (next[rk]) delete next[rk]![ck];
      } else {
        if (!next[rk]) next[rk] = {};
        next[rk]![ck] = parsedCell;
      }
      pushMatrix(next);
      setEditing(false);
    }, [matrix, pushMatrix]);

    const startEdit = useCallback((r: number, c: number, seed?: string) => {
      if (readOnly) return;
      setAnchor({ r, c });
      setFocus({ r, c });
      setDraft(seed !== undefined ? seed : getCellRaw(r, c));
      setEditing(true);
      requestAnimationFrame(() => inlineInputRef.current?.focus());
    }, [readOnly, getCellRaw]);

    const selBounds = useMemo(() => ({
      r0: Math.min(anchor.r, focus.r),
      r1: Math.max(anchor.r, focus.r),
      c0: Math.min(anchor.c, focus.c),
      c1: Math.max(anchor.c, focus.c),
    }), [anchor, focus]);

    const isSelected = (r: number, c: number) =>
      r >= selBounds.r0 && r <= selBounds.r1 && c >= selBounds.c0 && c <= selBounds.c1;

    useImperativeHandle(ref, () => ({
      getSnapshotAndEntries() {
        const finalMatrix = recalculateMatrix(matrix);
        const workbook: Record<string, unknown> = {
          ...parsed.base,
          sheets: {
            ...(parsed.base.sheets as Record<string, unknown>),
            [parsed.sheetKey]: {
              ...parsed.sheet,
              rowCount,
              columnCount: colCount,
              cellData: finalMatrix,
              mergeData: parsed.merges,
            },
          },
        };
        return { workbook, entries: extractEntriesFromMatrix(finalMatrix, kind) };
      },
    }), [matrix, parsed, rowCount, colCount, kind]);

    // Row actions: add / delete / move up / move down
    const addEmployeeRow = () => {
      if (readOnly) return;
      // Insert before 合计 row if present, else after last data row
      const rNums = Object.keys(matrix).map(Number).filter(r => r >= 2).sort((a, b) => a - b);
      let insertAt = rNums.length > 0 ? Math.max(...rNums) + 1 : 2;
      for (const r of rNums) {
        const n = String(matrix[String(r)]?.['0']?.v ?? '').trim();
        if (n === '合计' || n.startsWith('合计')) {
          insertAt = r;
          break;
        }
      }
      const next: CellMatrix = {};
      for (const [rk, row] of Object.entries(matrix)) {
        const rn = Number(rk);
        const dest = rn >= insertAt ? rn + 1 : rn;
        next[String(dest)] = {};
        for (const [ck, cell] of Object.entries(row)) {
          const copied = { ...cell, ...(cell.s ? { s: { ...cell.s } } : {}) };
          if (copied.f && rn >= insertAt) {
            copied.f = shiftFormulaRow(copied.f, rn + 1, dest + 1);
          }
          next[String(dest)]![ck] = copied;
        }
      }
      // Copy formulas & styles from previous data row (insertAt - 1) if >= 2
      const tplRowIdx = insertAt - 1 >= 2 ? insertAt - 1 : -1;
      const newRow: Record<string, SheetCell> = {};
      if (tplRowIdx >= 2 && matrix[String(tplRowIdx)]) {
        for (const [ck, cell] of Object.entries(matrix[String(tplRowIdx)]!)) {
          if (cell.f) {
            newRow[ck] = {
              f: shiftFormulaRow(cell.f, tplRowIdx + 1, insertAt + 1),
              v: '',
              ...(cell.s ? { s: { ...cell.s } } : {}),
            };
          } else if (cell.s) {
            newRow[ck] = { v: '', s: { ...cell.s } };
          }
        }
      }
      next[String(insertAt)] = newRow;
      pushMatrix(next);
      setAnchor({ r: insertAt, c: 0 });
      setFocus({ r: insertAt, c: 0 });
    };

    const deleteCurrentRow = () => {
      if (readOnly || anchor.r < 2) return;
      const target = anchor.r;
      const next: CellMatrix = {};
      for (const [rk, row] of Object.entries(matrix)) {
        const rn = Number(rk);
        if (rn === target) continue;
        const dest = rn > target ? rn - 1 : rn;
        next[String(dest)] = {};
        for (const [ck, cell] of Object.entries(row)) {
          const copied = { ...cell, ...(cell.s ? { s: { ...cell.s } } : {}) };
          if (copied.f && rn > target) {
            copied.f = shiftFormulaRow(copied.f, rn + 1, dest + 1);
          }
          next[String(dest)]![ck] = copied;
        }
      }
      pushMatrix(next);
    };

    const moveCurrentRow = (delta: -1 | 1) => {
      if (readOnly || anchor.r < 2) return;
      const fromR = anchor.r;
      const toR = fromR + delta;
      if (toR < 2) return;
      const next = cloneMatrix(matrix);
      const rowA = next[String(fromR)] ?? {};
      const rowB = next[String(toR)] ?? {};
      const rebind = (row: Record<string, SheetCell>, oldR: number, newR: number) => {
        const out: Record<string, SheetCell> = {};
        for (const [ck, cell] of Object.entries(row)) {
          out[ck] = {
            ...cell,
            ...(cell.f ? { f: shiftFormulaRow(cell.f, oldR + 1, newR + 1) } : {}),
          };
        }
        return out;
      };
      next[String(toR)] = rebind(rowA, fromR, toR);
      next[String(fromR)] = rebind(rowB, toR, fromR);
      pushMatrix(next);
      setAnchor({ r: toR, c: anchor.c });
      setFocus({ r: toR, c: anchor.c });
    };

    const undo = useCallback(() => {
      setUndoStack(st => {
        if (st.length === 0) return st;
        const prev = st[st.length - 1]!;
        setMatrix(cur => {
          setRedoStack(rs => [...rs, cur]);
          return prev;
        });
        return st.slice(0, -1);
      });
    }, []);

    const redo = useCallback(() => {
      setRedoStack(st => {
        if (st.length === 0) return st;
        const next = st[st.length - 1]!;
        setMatrix(cur => {
          setUndoStack(us => [...us, cur]);
          return next;
        });
        return st.slice(0, -1);
      });
    }, []);

    // 全局 Ctrl+Z / Cmd+Z 撤销与重做，点击按钮或焦点移出表格后仍可直接撤销
    useEffect(() => {
      if (readOnly) return;
      const onWinKey = (e: KeyboardEvent) => {
        const meta = e.metaKey || e.ctrlKey;
        if (!meta) return;
        const k = e.key.toLowerCase();
        if (k !== 'z' && k !== 'y') return;
        const active = document.activeElement as HTMLElement | null;
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
          return;
        }
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault();
          undo();
        } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
          e.preventDefault();
          redo();
        }
      };
      window.addEventListener('keydown', onWinKey);
      return () => window.removeEventListener('keydown', onWinKey);
    }, [readOnly, undo, redo]);

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (editing) return;
      const meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
        return;
      }
      if (meta && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
        e.preventDefault();
        redo();
        return;
      }
      if (meta && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setAnchor({ r: 2, c: 0 });
        setFocus({ r: Math.max(2, rowCount - 1), c: colCount - 1 });
        return;
      }
      if (meta && (e.key.toLowerCase() === 'c' || e.key.toLowerCase() === 'x')) {
        e.preventDefault();
        const lines: string[] = [];
        for (let r = selBounds.r0; r <= selBounds.r1; r++) {
          const cols: string[] = [];
          for (let c = selBounds.c0; c <= selBounds.c1; c++) {
            const cell = matrix[String(r)]?.[String(c)];
            cols.push(cell?.v === undefined || cell?.v === null ? '' : String(cell.v));
          }
          lines.push(cols.join('\t'));
        }
        void navigator.clipboard?.writeText(lines.join('\n')).catch(() => undefined);
        if (e.key.toLowerCase() === 'x' && !readOnly) {
          const next = cloneMatrix(matrix);
          for (let r = selBounds.r0; r <= selBounds.r1; r++) {
            for (let c = selBounds.c0; c <= selBounds.c1; c++) {
              if (next[String(r)]) delete next[String(r)]![String(c)];
            }
          }
          pushMatrix(next);
        }
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Tab') {
        e.preventDefault();
        const dr = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
        const dc = e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey) ? -1 : e.key === 'ArrowRight' || e.key === 'Tab' ? 1 : 0;
        if (e.shiftKey && e.key !== 'Tab') {
          const nr = Math.max(0, Math.min(rowCount - 1, focus.r + dr));
          const nc = Math.max(0, Math.min(colCount - 1, focus.c + dc));
          setFocus({ r: nr, c: nc });
        } else {
          const nr = Math.max(0, Math.min(rowCount - 1, anchor.r + dr));
          const nc = Math.max(0, Math.min(colCount - 1, anchor.c + dc));
          setAnchor({ r: nr, c: nc });
          setFocus({ r: nr, c: nc });
        }
        return;
      }
      if (e.key === 'Enter' || e.key === 'F2') {
        e.preventDefault();
        startEdit(anchor.r, anchor.c);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && !readOnly) {
        e.preventDefault();
        const next = cloneMatrix(matrix);
        for (let r = selBounds.r0; r <= selBounds.r1; r++) {
          for (let c = selBounds.c0; c <= selBounds.c1; c++) {
            if (next[String(r)]) delete next[String(r)]![String(c)];
          }
        }
        pushMatrix(next);
        return;
      }
      if (!meta && !e.altKey && e.key.length === 1 && !readOnly) {
        e.preventDefault();
        startEdit(anchor.r, anchor.c, e.key);
      }
    };

    const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
      if (readOnly || editing) return;
      const text = e.clipboardData.getData('text/plain');
      if (!text) return;
      e.preventDefault();
      const rows = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
      if (rows.length > 1 && rows[rows.length - 1] === '') rows.pop();
      const next = cloneMatrix(matrix);
      rows.forEach((line, dr) => {
        const cols = line.split('\t');
        cols.forEach((val, dc) => {
          const r = anchor.r + dr;
          const c = anchor.c + dc;
          const rk = String(r);
          const ck = String(c);
          const prevStyle = next[rk]?.[ck]?.s;
          const parsedCell = parseInputCell(val, prevStyle);
          if (!parsedCell) {
            if (next[rk]) delete next[rk]![ck];
          } else {
            if (!next[rk]) next[rk] = {};
            next[rk]![ck] = parsedCell;
          }
        });
      });
      pushMatrix(next);
    };

    const activeRefLabel = toCellRef(anchor.r, anchor.c);
    const activeFormulaVal = editing ? draft : getCellRaw(anchor.r, anchor.c);

    const handleCellMouseDown = (r: number, c: number, e: React.MouseEvent) => {
      // If currently editing a formula (starts with '='), clicking another cell inserts its ref!
      if (editing && draft.trim().startsWith('=') && (r !== anchor.r || c !== anchor.c)) {
        e.preventDefault();
        const inserted = `${draft}${toCellRef(r, c)}`;
        setDraft(inserted);
        requestAnimationFrame(() => inlineInputRef.current?.focus());
        return;
      }
      if (editing) {
        commitDraft(draft, anchor.r, anchor.c);
      }
      if (e.shiftKey) {
        setFocus({ r, c });
      } else {
        setAnchor({ r, c });
        setFocus({ r, c });
        draggingRef.current = true;
      }
      gridWrapRef.current?.focus({ preventScroll: true });
    };

    const handleCellMouseEnter = (r: number, c: number) => {
      if (draggingRef.current) setFocus({ r, c });
    };

    useEffect(() => {
      const up = () => { draggingRef.current = false; };
      window.addEventListener('mouseup', up);
      return () => window.removeEventListener('mouseup', up);
    }, []);

    const renderGridRow = (r: number) => {
      const row = matrix[String(r)] ?? {};
      const isHeader = r <= 1;
      const empName = !isHeader ? String(row['0']?.v ?? '').trim() : '';
      const isTotalRow = r === totalRowIdx || (!isHeader && (empName === '合计' || empName.startsWith('合计')));
      const isAnomalousRow = !isHeader && empName !== '' && anomalyNames.has(empName);
      const cells = [];
      for (let c = 0; c < colCount; c++) {
        const key = `${r}:${c}`;
        if (mergeCovered.has(key)) continue;
        const span = mergeStart.get(key);
        const cell = row[String(c)];
        const bg = cell?.s?.bg?.rgb;
        const bold = cell?.s?.bl === 1 || isTotalRow;
        const isNet = c === netColIdx;
        const isActive = anchor.r === r && anchor.c === c;
        const inSel = isSelected(r, c);
        const isCellEditing = editing && isActive;
        const refStr = toCellRef(r, c);
        const qNote = openQuestionMap.get(refStr);
        const headerFmt = isHeader ? formatCompactHeader(String(cell?.v ?? '')) : null;
        const displayText = isHeader
          ? headerFmt!.short
          : formatDisplayVal(cell?.v, isNet);
        const numVal = typeof cell?.v === 'number' ? cell.v : Number.NaN;
        const isNeg = !isHeader && Number.isFinite(numVal) && numVal < 0;
        const isFormula = !isHeader && Boolean(cell?.f);
        const TagName = isHeader ? 'th' : 'td';
        const cellTitle = isHeader
          ? (headerFmt!.full && headerFmt!.full !== headerFmt!.short ? headerFmt!.full : undefined)
          : (qNote ? `疑问：${qNote}` : cell?.f ? `${displayText}  (${cell.f})` : undefined);

        cells.push(
          <TagName
            key={c}
            rowSpan={span?.rowSpan}
            colSpan={span?.colSpan}
            title={cellTitle}
            onMouseDown={e => handleCellMouseDown(r, c, e)}
            onMouseEnter={() => handleCellMouseEnter(r, c)}
            onDoubleClick={() => startEdit(r, c)}
            className={[
              c === 0 ? 'is-sticky-left' : '',
              isNet ? 'is-sticky-right is-net-col' : '',
              !isHeader && (typeof cell?.v === 'number' || isFormula) ? 'is-num' : '',
              isFormula ? 'is-formula' : '',
              isNeg ? 'is-neg' : '',
              inSel ? 'is-selected' : '',
              isActive ? 'is-active-cell' : '',
              qNote ? 'has-question' : '',
              isNet && isAnomalousRow ? 'is-yoy-anomaly' : '',
            ].filter(Boolean).join(' ')}
            style={{
              ...(bg ? { backgroundColor: bg } : {}),
              ...(bold ? { fontWeight: 600 } : {}),
            }}
          >
            {isCellEditing ? (
              <>
                <span className="payroll-cell-spacer">{displayText || '\u00A0'}</span>
                <input
                  ref={inlineInputRef}
                  className="payroll-cell-editor"
                  style={{ width: `max(100%, ${Math.min(420, Math.max(draft.length * 9 + 24, 96))}px)` }}
                  value={draft}
                  onChange={e => setDraft(e.target.value)}
                  onKeyDown={e => {
                    e.stopPropagation();
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitDraft(draft, r, c);
                      setAnchor({ r: Math.min(rowCount - 1, r + 1), c });
                      setFocus({ r: Math.min(rowCount - 1, r + 1), c });
                      gridWrapRef.current?.focus();
                    } else if (e.key === 'Tab') {
                      e.preventDefault();
                      commitDraft(draft, r, c);
                      const nc = Math.max(0, Math.min(colCount - 1, c + (e.shiftKey ? -1 : 1)));
                      setAnchor({ r, c: nc });
                      setFocus({ r, c: nc });
                      gridWrapRef.current?.focus();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setEditing(false);
                      gridWrapRef.current?.focus();
                    }
                  }}
                  onBlur={() => {
                    if (document.activeElement !== formulaInputRef.current) {
                      commitDraft(draft, r, c);
                    }
                  }}
                />
              </>
            ) : (
              displayText
            )}
          </TagName>,
        );
      }

      const rowSelected = r >= selBounds.r0 && r <= selBounds.r1 && selBounds.c0 === 0 && selBounds.c1 === colCount - 1;
      return (
        <tr
          key={r}
          className={`${isHeader ? `is-header-row is-header-r${r}` : ''} ${isTotalRow ? 'is-total-row' : ''}`.trim()}
        >
          <th
            className={`payroll-row-num ${anchor.r === r || rowSelected ? 'is-row-active' : ''}`}
            title="点击选中整行"
            onMouseDown={e => {
              e.preventDefault();
              if (editing) commitDraft(draft, anchor.r, anchor.c);
              if (e.shiftKey) {
                setFocus({ r, c: colCount - 1 });
              } else {
                setAnchor({ r, c: 0 });
                setFocus({ r, c: colCount - 1 });
              }
              gridWrapRef.current?.focus({ preventScroll: true });
            }}
          >
            {r + 1}
          </th>
          {cells}
        </tr>
      );
    };

    return (
      <div className="payroll-sheet-shell">
        {!readOnly && (
          <div className="payroll-fx-bar">
            <span className="payroll-fx-ref">{activeRefLabel}</span>
            <span className="payroll-fx-icon">fx</span>
            <input
              ref={formulaInputRef}
              className="payroll-fx-input"
              value={activeFormulaVal}
              placeholder="输入数值或公式（如 =SUM(C3:E3)，编辑公式时可直接点选其他单元格）"
              onFocus={() => {
                if (!editing) {
                  setDraft(getCellRaw(anchor.r, anchor.c));
                  setEditing(true);
                }
              }}
              onChange={e => {
                setEditing(true);
                setDraft(e.target.value);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitDraft(draft, anchor.r, anchor.c);
                  gridWrapRef.current?.focus();
                } else if (e.key === 'Escape') {
                  setEditing(false);
                  gridWrapRef.current?.focus();
                }
              }}
              onBlur={() => {
                if (editing && document.activeElement !== inlineInputRef.current) {
                  commitDraft(draft, anchor.r, anchor.c);
                }
              }}
            />
            <div className="payroll-row-ops">
              <Button size="mini" onClick={addEmployeeRow}>+ 加行</Button>
              <Button size="mini" disabled={anchor.r < 2 || anchor.r === totalRowIdx} onClick={() => moveCurrentRow(-1)}>上移</Button>
              <Button size="mini" disabled={anchor.r < 2 || anchor.r === totalRowIdx} onClick={() => moveCurrentRow(1)}>下移</Button>
              <Button size="mini" status="danger" disabled={anchor.r < 2 || anchor.r === totalRowIdx} onClick={deleteCurrentRow}>删行</Button>
            </div>
          </div>
        )}

        <div
          ref={gridWrapRef}
          className="payroll-grid-wrap"
          tabIndex={0}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          aria-label="工资电子表格"
        >
          <table className="payroll-grid-table">
            <thead>
              <tr className="payroll-col-letters">
                <th
                  className="payroll-row-num-hd"
                  title="点击全选数据区"
                  onMouseDown={e => {
                    e.preventDefault();
                    if (editing) commitDraft(draft, anchor.r, anchor.c);
                    setAnchor({ r: 2, c: 0 });
                    setFocus({ r: Math.max(2, rowCount - 1), c: colCount - 1 });
                    gridWrapRef.current?.focus({ preventScroll: true });
                  }}
                />
                {Array.from({ length: colCount }, (_, c) => (
                  <th
                    key={c}
                    title="点击选中整列"
                    onMouseDown={e => {
                      e.preventDefault();
                      if (editing) commitDraft(draft, anchor.r, anchor.c);
                      if (e.shiftKey) {
                        setFocus({ r: Math.max(2, rowCount - 1), c });
                      } else {
                        setAnchor({ r: 2, c });
                        setFocus({ r: Math.max(2, rowCount - 1), c });
                      }
                      gridWrapRef.current?.focus({ preventScroll: true });
                    }}
                    className={`${c === 0 ? 'is-sticky-left' : ''} ${c === netColIdx ? 'is-sticky-right' : ''} ${anchor.c === c ? 'is-col-active' : ''}`.trim()}
                  >
                    {colIndexToLetter(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>{bodyRows.map(r => renderGridRow(r))}</tbody>
            {totalRowIdx >= 0 && (
              <tfoot className="payroll-grid-tfoot">{renderGridRow(totalRowIdx)}</tfoot>
            )}
          </table>
        </div>
      </div>
    );
  },
);

export function PayrollReadOnlyGrid({ workbookJson }: { workbookJson?: unknown }) {
  const wb = (workbookJson ?? {}) as { sheets?: Record<string, SheetSnapshot> };
  const firstSheet = wb.sheets ? Object.values(wb.sheets)[0] : undefined;
  const rawData = firstSheet?.cellData;
  if (!rawData || Object.keys(rawData).length === 0) {
    return <div className="payroll-ro-empty">该月份暂无历史工资记录</div>;
  }
  const cellData = recalculateMatrix(rawData);

  const rowNums = Object.keys(cellData).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  let maxCol = 0;
  let netColIdx = -1;
  for (const r of rowNums) {
    const row = cellData[String(r)];
    if (!row) continue;
    for (const cKey of Object.keys(row)) {
      const ci = Number(cKey);
      if (Number.isFinite(ci) && ci > maxCol) maxCol = ci;
      if (r <= 1) {
        const lbl = String(row[cKey]?.v ?? '');
        if (lbl.includes('实发') || lbl.includes('实付')) netColIdx = ci;
      }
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
  const r0 = cellData['0'] ?? {};
  const r1 = cellData['1'] ?? {};
  for (let c = 0; c < colCount; c++) {
    const k0 = `0:${c}`;
    const k1 = `1:${c}`;
    if (mergeStart.has(k0) || mergeCovered.has(k0) || mergeStart.has(k1) || mergeCovered.has(k1)) continue;
    const v0 = String(r0[String(c)]?.v ?? '').trim();
    const v1 = String(r1[String(c)]?.v ?? '').trim();
    if (v0 && !v1) {
      mergeStart.set(k0, { rowSpan: 2, colSpan: 1 });
      mergeCovered.add(k1);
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
              const isNet = c === netColIdx;
              const headerFmt = isHeader ? formatCompactHeader(String(cell?.v ?? '')) : null;
              const text = isHeader ? headerFmt!.short : formatDisplayVal(cell?.v, isNet);
              const isNum = !isHeader && text !== '' && !Number.isNaN(Number(text));
              const TagName = isHeader ? 'th' : 'td';
              cells.push(
                <TagName
                  key={c}
                  rowSpan={span?.rowSpan}
                  colSpan={span?.colSpan}
                  title={isHeader && headerFmt!.full !== headerFmt!.short ? headerFmt!.full : undefined}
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
