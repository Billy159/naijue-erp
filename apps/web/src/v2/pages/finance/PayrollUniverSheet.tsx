import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button, Input } from '@arco-design/web-react';
import { UiButton } from '../../ui/index.ts';
import {
  colIndexToLetter,
  extractFormulaRefColors,
  formatCompactHeader,
  FORMULA_FUNCS,
  groupAccentClass,
  parseCellRef,
  recalculateMatrix,
  shiftFormulaCol,
  shiftFormulaOffset,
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
  focusCell(cellRef: string): void;
}

export interface SheetQuestionItem {
  id: string;
  cell_ref: string;
  question_note: string;
  status: 'OPEN' | 'RESOLVED';
  resolution_note?: string;
}

export interface PayrollUniverSheetProps {
  workbookJson?: unknown;
  readOnly?: boolean;
  kind?: 'mall' | 'warehouse';
  questions?: SheetQuestionItem[] | undefined;
  yoyAnomalies?: Array<{ employeeName: string; percent: number }> | undefined;
  onCellSelected?: ((cellRef: string) => void) | undefined;
  onSheetChange?: (() => void) | undefined;
  onAddQuestion?: ((input: { cellRef: string; rowLabel: string; colLabel: string; note: string }) => Promise<void>) | undefined;
  onResolveQuestion?: ((questionId: string, resolutionNote: string) => Promise<void>) | undefined;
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
      netPayMinor: Number.isFinite(netNum) ? Math.ceil(Math.round(netNum * 100) / 100) * 100 : 0,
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
    if (isNetCol) return String(Math.ceil(Math.round(v * 100) / 100));
    const rounded = Math.round(v * 100) / 100;
    return Number.isInteger(rounded) ? String(rounded) : String(rounded);
  }
  return String(v);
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
  ({ workbookJson, readOnly = false, kind = 'mall', questions = [], yoyAnomalies = [], onCellSelected, onSheetChange, onAddQuestion, onResolveQuestion }, ref) => {
    const parsed = useMemo(() => parseInitialWorkbook(workbookJson, kind), [workbookJson, kind]);
    const [matrix, setMatrix] = useState<CellMatrix>(parsed.matrix);
    const [merges, setMerges] = useState<MergeRange[]>(parsed.merges);
    const [, setUndoStack] = useState<CellMatrix[]>([]);
    const [, setRedoStack] = useState<CellMatrix[]>([]);
    const [anchor, setAnchor] = useState<{ r: number; c: number }>({ r: 2, c: 0 });
    const [focus, setFocus] = useState<{ r: number; c: number }>({ r: 2, c: 0 });
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState('');
    const [fnIdx, setFnIdx] = useState(0);
    const [fnPos, setFnPos] = useState<{ x: number; y: number } | null>(null);
    const formulaPickRef = useRef<{ prefix: string; suffix: string; startR: number; startC: number } | null>(null);
    const clipRef = useRef<{ r0: number; c0: number; r1: number; c1: number; cells: (SheetCell | null)[][]; plain: string } | null>(null);
    const [copiedBox, setCopiedBox] = useState<{ r0: number; c0: number; r1: number; c1: number } | null>(null);
    const fillDragRef = useRef<{ r0: number; c0: number; r1: number; c1: number } | null>(null);
    const [fillTarget, setFillTarget] = useState<{ r: number; c: number } | null>(null);
    const [hideEmptyCols, setHideEmptyCols] = useState(true);
    const [hoverQ, setHoverQ] = useState<{ q: SheetQuestionItem; rowLabel: string; colLabel: string; x: number; y: number } | null>(null);
    const [qPop, setQPop] = useState<{ r: number; c: number; x: number; y: number } | null>(null);
    const [qDraft, setQDraft] = useState('');
    const [qResDraft, setQResDraft] = useState('');
    const [ctxMenu, setCtxMenu] = useState<
      | { kind: 'row'; r: number; x: number; y: number }
      | { kind: 'col'; c: number; x: number; y: number; renaming?: boolean; nameDraft?: string }
      | null
    >(null);
    const dragRowRef = useRef<number | null>(null);
    const [dragOverRow, setDragOverRow] = useState<number | null>(null);
    const hoverTimerRef = useRef<number | null>(null);
    const draggingRef = useRef(false);
    const gridWrapRef = useRef<HTMLDivElement>(null);
    const inlineInputRef = useRef<HTMLInputElement>(null);
    const formulaInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
      setMatrix(parsed.matrix);
      setMerges(parsed.merges);
      setUndoStack([]);
      setRedoStack([]);
      setAnchor({ r: 2, c: 0 });
      setFocus({ r: 2, c: 0 });
      setEditing(false);
      setDraft('');
      setQPop(null);
      setCtxMenu(null);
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

    // 默认折叠当月全空的可选列，点「展开全列」随时一键展开；底层公式和导出完全保留
    const { visibleCols, hiddenColCount } = useMemo(() => {
      const r0 = matrix['0'] ?? {};
      const r1 = matrix['1'] ?? {};
      const CORE_RE = /(姓名|营业员|月份|天数|底薪|其他薪资|基本工资|社保|基础\+社保|薪资合计|实际销售|基础提成|加班|垫付|运费|活动|裤边|报销|实发|实付|总工时|时薪|计时)/;
      const validCols: number[] = [];
      for (let c = 0; c < colCount; c++) {
        const hasHdr = Boolean(String(r0[String(c)]?.v ?? '').trim() || String(r1[String(c)]?.v ?? '').trim());
        let hasData = false;
        for (const r of bodyRows) {
          if (r < 2) continue;
          const v = matrix[String(r)]?.[String(c)]?.v;
          if (v !== undefined && v !== null && v !== '' && Number(v) !== 0) { hasData = true; break; }
        }
        if (c === 0 || c === netColIdx || hasHdr || hasData) validCols.push(c);
      }
      if (!hideEmptyCols || validCols.length <= 10) {
        return { visibleCols: validCols, hiddenColCount: 0 };
      }
      const kept: number[] = [];
      for (const c of validCols) {
        const label = `${String(r0[String(c)]?.v ?? '')} ${String(r1[String(c)]?.v ?? '')}`.trim();
        let hasData = false;
        for (const r of bodyRows) {
          if (r < 2) continue;
          const v = matrix[String(r)]?.[String(c)]?.v;
          if (v !== undefined && v !== null && v !== '' && Number(v) !== 0) { hasData = true; break; }
        }
        if (c === 0 || c === netColIdx || hasData || CORE_RE.test(label)) kept.push(c);
      }
      return { visibleCols: kept, hiddenColCount: validCols.length - kept.length };
    }, [colCount, hideEmptyCols, matrix, bodyRows, netColIdx]);

    const visibleSet = useMemo(() => new Set(visibleCols), [visibleCols]);

    const { mergeStart, mergeCovered, groupStarts } = useMemo(() => {
      const start = new Map<string, { rowSpan: number; colSpan: number }>();
      const covered = new Set<string>();
      const gStarts = new Set<number>();
      for (const m of merges) {
        if (m.startRow === 0 && m.endRow === 0) {
          const visInGroup = visibleCols.filter(c => c >= m.startColumn && c <= m.endColumn);
          if (visInGroup.length === 0) continue;
          const firstC = visInGroup[0]!;
          gStarts.add(firstC);
          start.set(`0:${firstC}`, { rowSpan: 1, colSpan: visInGroup.length });
          for (let i = 1; i < visInGroup.length; i++) covered.add(`0:${visInGroup[i]!}`);
          continue;
        }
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
      const r0 = matrix['0'] ?? {};
      const r1 = matrix['1'] ?? {};
      for (const c of visibleCols) {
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
      return { mergeStart: start, mergeCovered: covered, groupStarts: gStarts };
    }, [merges, matrix, visibleCols]);

    const openQuestionByRef = useMemo(() => {
      const map = new Map<string, SheetQuestionItem>();
      for (const q of questions) {
        if (q.status === 'OPEN') map.set(q.cell_ref.toUpperCase(), q);
      }
      return map;
    }, [questions]);

    const anomalyNames = useMemo(() => new Set(yoyAnomalies.map(a => a.employeeName)), [yoyAnomalies]);

    const onSheetChangeRef = useRef(onSheetChange);
    onSheetChangeRef.current = onSheetChange;

    const pushMatrix = useCallback((nextRaw: CellMatrix) => {
      const next = recalculateMatrix(nextRaw);
      setMatrix(prev => {
        setUndoStack(st => [...st.slice(-49), prev]);
        setRedoStack([]);
        return next;
      });
      onSheetChangeRef.current?.();
    }, []);

    const getCellRaw = useCallback((r: number, c: number): string => {
      const cell = matrix[String(r)]?.[String(c)];
      if (!cell) return '';
      if (cell.f) return cell.f;
      return cell.v === undefined || cell.v === null ? '' : String(cell.v);
    }, [matrix]);

    const commitDraft = useCallback((rawText: string, r: number, c: number) => {
      let normalized = rawText;
      if (normalized.trim().startsWith('=')) {
        const opens = (normalized.match(/\(/g) ?? []).length;
        const closes = (normalized.match(/\)/g) ?? []).length;
        if (opens > closes) normalized += ')'.repeat(opens - closes);
      }
      const next = cloneMatrix(matrix);
      const rk = String(r);
      const ck = String(c);
      const prevStyle = next[rk]?.[ck]?.s;
      const parsedCell = parseInputCell(normalized, prevStyle);
      if (!parsedCell) {
        if (next[rk]) delete next[rk]![ck];
      } else {
        if (!next[rk]) next[rk] = {};
        next[rk]![ck] = parsedCell;
      }
      pushMatrix(next);
      setEditing(false);
      setFnPos(null);
    }, [matrix, pushMatrix]);

    const getActiveInput = () =>
      document.activeElement === formulaInputRef.current
        ? formulaInputRef.current
        : (inlineInputRef.current ?? formulaInputRef.current);

    const startEdit = useCallback((r: number, c: number, seed?: string) => {
      if (readOnly) return;
      const initialVal = seed !== undefined ? seed : getCellRaw(r, c);
      setAnchor({ r, c });
      setFocus({ r, c });
      setDraft(initialVal);
      setFnIdx(0);
      setEditing(true);
      const useFxBar = c === netColIdx && initialVal.startsWith('=');
      requestAnimationFrame(() => {
        const target = useFxBar ? formulaInputRef.current : inlineInputRef.current;
        target?.focus();
        const anchorEl = useFxBar
          ? formulaInputRef.current
          : (gridWrapRef.current?.querySelector(`[data-cell-ref="${toCellRef(r, c)}"]`) as HTMLElement | null);
        if (anchorEl) {
          const rect = anchorEl.getBoundingClientRect();
          setFnPos({ x: Math.min(Math.max(12, rect.left), window.innerWidth - 280), y: Math.min(rect.bottom + 4, window.innerHeight - 220) });
        }
      });
    }, [readOnly, getCellRaw, netColIdx]);

    const formulaSuggest = useMemo(() => {
      if (!editing || !draft.trim().startsWith('=')) return { list: [] as typeof FORMULA_FUNCS[number][], prefix: '', activeCall: null as typeof FORMULA_FUNCS[number] | null };
      const mPrefix = /(?:^=|[+\-*/,(\s])([A-Za-z]+)$/.exec(draft);
      if (mPrefix) {
        const p = mPrefix[1]!.toUpperCase();
        const list = FORMULA_FUNCS.filter(fn => fn.name.startsWith(p));
        if (list.length > 0) return { list, prefix: mPrefix[1]!, activeCall: null };
      }
      const mCall = /([A-Za-z]+)\([^()]*$/.exec(draft);
      if (mCall) {
        const found = FORMULA_FUNCS.find(fn => fn.name === mCall[1]!.toUpperCase()) ?? null;
        return { list: [], prefix: '', activeCall: found };
      }
      return { list: [], prefix: '', activeCall: null };
    }, [editing, draft]);

    const formulaRefColors = useMemo(
      () => (editing && draft.trim().startsWith('=') ? extractFormulaRefColors(draft, visibleCols) : new Map()),
      [editing, draft, visibleCols],
    );

    const applyFormulaFunc = useCallback((fnName: string) => {
      setDraft(prev => prev.replace(/([A-Za-z]+)$/, `${fnName}(`));
      setFnIdx(0);
      requestAnimationFrame(() => (inlineInputRef.current ?? formulaInputRef.current)?.focus());
    }, []);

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
              mergeData: merges,
            },
          },
        };
        return { workbook, entries: extractEntriesFromMatrix(finalMatrix, kind) };
      },
      focusCell(cellRefStr: string) {
        const pt = parseCellRef(cellRefStr);
        if (!pt) return;
        if (!visibleSet.has(pt.col)) setHideEmptyCols(false);
        setAnchor({ r: pt.row, c: pt.col });
        setFocus({ r: pt.row, c: pt.col });
        requestAnimationFrame(() => {
          const el = gridWrapRef.current?.querySelector(`[data-cell-ref="${toCellRef(pt.row, pt.col)}"]`) as HTMLElement | null;
          el?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
          gridWrapRef.current?.focus({ preventScroll: true });
        });
      },
    }), [matrix, merges, parsed, rowCount, colCount, kind, visibleSet]);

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

    const insertRowAt = (insertAt: number) => {
      if (readOnly || insertAt < 2) return;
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
      const tplRowIdx = insertAt - 1 >= 2 ? insertAt - 1 : 2;
      const newRow: Record<string, SheetCell> = {};
      if (matrix[String(tplRowIdx)]) {
        for (const [ck, cell] of Object.entries(matrix[String(tplRowIdx)]!)) {
          if (cell.f) {
            newRow[ck] = { f: shiftFormulaRow(cell.f, tplRowIdx + 1, insertAt + 1), v: '', ...(cell.s ? { s: { ...cell.s } } : {}) };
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

    const insertColAt = (atCol: number, label = '新增列') => {
      if (readOnly || atCol <= 0) return;
      const next: CellMatrix = {};
      for (const [rk, row] of Object.entries(matrix)) {
        const outRow: Record<string, SheetCell> = {};
        for (const [ck, cell] of Object.entries(row)) {
          const ci = Number(ck);
          const destC = ci >= atCol ? ci + 1 : ci;
          const copied = { ...cell, ...(cell.s ? { s: { ...cell.s } } : {}) };
          if (copied.f) copied.f = shiftFormulaCol(copied.f, atCol, 1);
          outRow[String(destC)] = copied;
        }
        next[rk] = outRow;
      }
      if (!next['0']) next['0'] = {};
      if (!next['1']) next['1'] = {};
      next['0'][String(atCol)] = { v: '其他费用', s: { bl: 1 } };
      next['1'][String(atCol)] = { v: label, s: { bl: 1 } };
      setMerges(prev =>
        prev.map(m => {
          if (m.endColumn < atCol) return m;
          if (m.startColumn >= atCol) return { ...m, startColumn: m.startColumn + 1, endColumn: m.endColumn + 1 };
          return { ...m, endColumn: m.endColumn + 1 };
        }),
      );
      setHideEmptyCols(false);
      pushMatrix(next);
    };

    const deleteColAt = (atCol: number) => {
      if (readOnly || atCol <= 0 || atCol === netColIdx) return;
      const next: CellMatrix = {};
      for (const [rk, row] of Object.entries(matrix)) {
        const outRow: Record<string, SheetCell> = {};
        for (const [ck, cell] of Object.entries(row)) {
          const ci = Number(ck);
          if (ci === atCol) continue;
          const destC = ci > atCol ? ci - 1 : ci;
          const copied = { ...cell, ...(cell.s ? { s: { ...cell.s } } : {}) };
          if (copied.f) copied.f = shiftFormulaCol(copied.f, atCol, -1);
          outRow[String(destC)] = copied;
        }
        next[rk] = outRow;
      }
      setMerges(prev =>
        prev
          .map(m => {
            if (m.endColumn < atCol) return m;
            if (m.startColumn > atCol) return { ...m, startColumn: m.startColumn - 1, endColumn: m.endColumn - 1 };
            return { ...m, endColumn: m.endColumn - 1 };
          })
          .filter(m => m.endColumn >= m.startColumn),
      );
      pushMatrix(next);
    };

    const renameColAt = (atCol: number, newName: string) => {
      const trimmed = newName.trim();
      if (!trimmed) return;
      const next = cloneMatrix(matrix);
      const hasR1 = Boolean(String(next['1']?.[String(atCol)]?.v ?? '').trim());
      const targetRow = hasR1 ? '1' : '0';
      if (!next[targetRow]) next[targetRow] = {};
      next[targetRow]![String(atCol)] = { ...(next[targetRow]![String(atCol)] ?? {}), v: trimmed };
      pushMatrix(next);
    };

    const deleteRowAt = (target: number) => {
      if (readOnly || target < 2 || target === totalRowIdx) return;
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

    const reorderRow = (fromR: number, toR: number) => {
      if (readOnly || fromR < 2 || toR < 2 || fromR === toR || fromR === totalRowIdx || toR === totalRowIdx) return;
      const dataRows = bodyRows.filter(r => r >= 2 && r !== totalRowIdx);
      const fromIdx = dataRows.indexOf(fromR);
      const toIdx = dataRows.indexOf(toR);
      if (fromIdx < 0 || toIdx < 0) return;
      const reordered = [...dataRows];
      const [moved] = reordered.splice(fromIdx, 1);
      reordered.splice(toIdx, 0, moved!);
      const next = cloneMatrix(matrix);
      reordered.forEach((origR, idx) => {
        const destR = idx + 2;
        const origRow = matrix[String(origR)] ?? {};
        const rebuilt: Record<string, SheetCell> = {};
        for (const [ck, cell] of Object.entries(origRow)) {
          rebuilt[ck] = {
            ...cell,
            ...(cell.f ? { f: shiftFormulaRow(cell.f, origR + 1, destR + 1) } : {}),
          };
        }
        next[String(destR)] = rebuilt;
      });
      pushMatrix(next);
      setAnchor({ r: toR, c: 0 });
      setFocus({ r: toR, c: 0 });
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
        const clipCells: (SheetCell | null)[][] = [];
        for (let r = selBounds.r0; r <= selBounds.r1; r++) {
          const cols: string[] = [];
          const rowCells: (SheetCell | null)[] = [];
          for (let c = selBounds.c0; c <= selBounds.c1; c++) {
            const cell = matrix[String(r)]?.[String(c)];
            cols.push(cell?.v === undefined || cell?.v === null ? '' : String(cell.v));
            rowCells.push(cell ? { ...cell, ...(cell.s ? { s: { ...cell.s } } : {}) } : null);
          }
          lines.push(cols.join('\t'));
          clipCells.push(rowCells);
        }
        const plain = lines.join('\n');
        clipRef.current = { ...selBounds, cells: clipCells, plain };
        setCopiedBox({ ...selBounds });
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(plain).catch(() => undefined);
        } else {
          const ta = document.createElement('textarea');
          ta.value = plain;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          try { document.execCommand('copy'); } catch { /* ignore */ }
          document.body.removeChild(ta);
          gridWrapRef.current?.focus({ preventScroll: true });
        }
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
      if (meta && e.key.toLowerCase() === 'v' && !readOnly && clipRef.current) {
        e.preventDefault();
        pasteInternalClip(e.shiftKey);
        return;
      }
      if (meta && (e.key.toLowerCase() === 'd' || e.key.toLowerCase() === 'r') && !readOnly) {
        e.preventDefault();
        const isDown = e.key.toLowerCase() === 'd';
        const next = cloneMatrix(matrix);
        if (isDown) {
          const srcR = selBounds.r0 === selBounds.r1 ? Math.max(2, selBounds.r0 - 1) : selBounds.r0;
          const endR = selBounds.r1;
          for (let r = srcR + 1; r <= endR; r++) {
            if (!next[String(r)]) next[String(r)] = {};
            for (let c = selBounds.c0; c <= selBounds.c1; c++) {
              const src = matrix[String(srcR)]?.[String(c)];
              if (!src) delete next[String(r)]![String(c)];
              else next[String(r)]![String(c)] = src.f ? { f: shiftFormulaOffset(src.f, r - srcR, 0), v: '', ...(src.s ? { s: { ...src.s } } : {}) } : { ...src, ...(src.s ? { s: { ...src.s } } : {}) };
            }
          }
        } else {
          const srcC = selBounds.c0 === selBounds.c1 ? Math.max(1, selBounds.c0 - 1) : selBounds.c0;
          for (let r = selBounds.r0; r <= selBounds.r1; r++) {
            if (!next[String(r)]) next[String(r)] = {};
            for (let c = srcC + 1; c <= selBounds.c1; c++) {
              const src = matrix[String(r)]?.[String(srcC)];
              if (!src) delete next[String(r)]![String(c)];
              else next[String(r)]![String(c)] = src.f ? { f: shiftFormulaOffset(src.f, 0, c - srcC), v: '', ...(src.s ? { s: { ...src.s } } : {}) } : { ...src, ...(src.s ? { s: { ...src.s } } : {}) };
            }
          }
        }
        pushMatrix(next);
        return;
      }
      if (e.altKey && e.key === '=' && !readOnly && anchor.r > 2) {
        e.preventDefault();
        const colL = colIndexToLetter(anchor.c);
        startEdit(anchor.r, anchor.c, `=SUM(${colL}3:${colL}${anchor.r})`);
        return;
      }
      if (e.key === 'Escape' && copiedBox) {
        setCopiedBox(null);
        clipRef.current = null;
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

    const pasteInternalClip = (valuesOnly = false) => {
      const clip = clipRef.current;
      if (!clip || readOnly) return;
      const srcRows = clip.cells.length;
      const srcCols = clip.cells[0]?.length ?? 0;
      if (srcRows === 0 || srcCols === 0) return;
      const tgtRows = Math.max(srcRows, selBounds.r1 - selBounds.r0 + 1);
      const tgtCols = Math.max(srcCols, selBounds.c1 - selBounds.c0 + 1);
      const next = cloneMatrix(matrix);
      for (let dr = 0; dr < tgtRows; dr++) {
        for (let dc = 0; dc < tgtCols; dc++) {
          const r = selBounds.r0 + dr;
          const c = selBounds.c0 + dc;
          const sr = dr % srcRows;
          const sc = dc % srcCols;
          const src = clip.cells[sr]?.[sc] ?? null;
          const rk = String(r);
          const ck = String(c);
          if (!next[rk]) next[rk] = {};
          const prevStyle = next[rk]![ck]?.s;
          if (!src) {
            delete next[rk]![ck];
          } else if (src.f && !valuesOnly) {
            const shiftR = r - (clip.r0 + sr);
            const shiftC = c - (clip.c0 + sc);
            next[rk]![ck] = { f: shiftFormulaOffset(src.f, shiftR, shiftC), v: '', ...(prevStyle ? { s: prevStyle } : {}) };
          } else {
            next[rk]![ck] = { v: src.v ?? '', ...(prevStyle ? { s: prevStyle } : {}) };
          }
        }
      }
      pushMatrix(next);
    };

    const applyFillDrag = (src: { r0: number; c0: number; r1: number; c1: number }, tgt: { r: number; c: number }) => {
      const next = cloneMatrix(matrix);
      const rMin = Math.min(src.r0, tgt.r);
      const rMax = Math.max(src.r1, tgt.r);
      const cMin = Math.min(src.c0, tgt.c);
      const cMax = Math.max(src.c1, tgt.c);
      const srcH = src.r1 - src.r0 + 1;
      const srcW = src.c1 - src.c0 + 1;
      for (let r = rMin; r <= rMax; r++) {
        if (!next[String(r)]) next[String(r)] = {};
        for (let c = cMin; c <= cMax; c++) {
          if (r >= src.r0 && r <= src.r1 && c >= src.c0 && c <= src.c1) continue;
          const sr = src.r0 + (((r - src.r0) % srcH) + srcH) % srcH;
          const sc = src.c0 + (((c - src.c0) % srcW) + srcW) % srcW;
          const cell = matrix[String(sr)]?.[String(sc)];
          const prevStyle = next[String(r)]![String(c)]?.s;
          if (!cell) delete next[String(r)]![String(c)];
          else if (cell.f) next[String(r)]![String(c)] = { f: shiftFormulaOffset(cell.f, r - sr, c - sc), v: '', ...(prevStyle ? { s: prevStyle } : {}) };
          else next[String(r)]![String(c)] = { v: cell.v ?? '', ...(prevStyle ? { s: prevStyle } : {}) };
        }
      }
      pushMatrix(next);
      setAnchor({ r: rMin, c: cMin });
      setFocus({ r: rMax, c: cMax });
    };

    const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
      if (readOnly || editing) return;
      const text = e.clipboardData.getData('text/plain');
      if (clipRef.current && (!text || text === clipRef.current.plain)) {
        e.preventDefault();
        pasteInternalClip(false);
        return;
      }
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

    const getRowColContext = (r: number, c: number) => {
      const rowLabel = String(matrix[String(r)]?.['0']?.v ?? `第${r + 1}行`).trim() || `第${r + 1}行`;
      const rawH1 = String(matrix['1']?.[String(c)]?.v ?? '').trim();
      const rawH0 = String(matrix['0']?.[String(c)]?.v ?? '').trim();
      const colLabel = formatCompactHeader(rawH1 || rawH0).short || colIndexToLetter(c);
      const val = matrix[String(r)]?.[String(c)]?.v;
      return { rowLabel, colLabel, valText: val === undefined || val === null || val === '' ? '空' : String(val) };
    };

    const activeCtx = getRowColContext(anchor.r, anchor.c);
    const activeLabel = anchor.r >= 2 ? `${activeCtx.rowLabel} · ${activeCtx.colLabel}` : activeCtx.colLabel;
    const activeFormulaVal = editing ? draft : getCellRaw(anchor.r, anchor.c);

    const handleCellMouseDown = (r: number, c: number, e: React.MouseEvent) => {
      // 编辑公式时，点选/拖选其他单元格按 Excel 习惯智能插入或替换当前光标前引用（Cmd/Ctrl 多选自动加逗号）
      if (editing && draft.trim().startsWith('=') && (r !== anchor.r || c !== anchor.c)) {
        e.preventDefault();
        const inp = getActiveInput();
        const posStart = inp?.selectionStart ?? draft.length;
        const posEnd = inp?.selectionEnd ?? draft.length;
        let prefix = draft.slice(0, posStart);
        const suffix = draft.slice(posEnd);
        const refStr = toCellRef(r, c);
        const trailingRef = /(\$?[A-Z]{1,3}\$?\d+)(?::\$?[A-Z]{1,3}\$?\d+)?$/.exec(prefix);
        let insertedRef = refStr;
        if (trailingRef) {
          if (e.shiftKey) {
            const startRef = trailingRef[1]!;
            prefix = prefix.slice(0, prefix.length - trailingRef[0].length);
            insertedRef = startRef.toUpperCase() === refStr.toUpperCase() ? startRef : `${startRef}:${refStr}`;
          } else if (e.metaKey || e.ctrlKey) {
            prefix = `${prefix},`;
          } else {
            prefix = prefix.slice(0, prefix.length - trailingRef[0].length);
          }
        }
        formulaPickRef.current = { prefix, suffix, startR: r, startC: c };
        setDraft(`${prefix}${insertedRef}${suffix}`);
        const nextCaret = prefix.length + insertedRef.length;
        requestAnimationFrame(() => {
          const activeInp = getActiveInput();
          activeInp?.focus();
          activeInp?.setSelectionRange(nextCaret, nextCaret);
        });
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
      if (fillDragRef.current) {
        setFillTarget({ r, c });
        return;
      }
      if (formulaPickRef.current) {
        if (r === anchor.r && c === anchor.c) return;
        const { prefix, suffix, startR, startC } = formulaPickRef.current;
        const refPart = r === startR && c === startC ? toCellRef(startR, startC) : `${toCellRef(startR, startC)}:${toCellRef(r, c)}`;
        setDraft(`${prefix}${refPart}${suffix}`);
        const nextCaret = prefix.length + refPart.length;
        requestAnimationFrame(() => {
          getActiveInput()?.setSelectionRange(nextCaret, nextCaret);
        });
        return;
      }
      if (draggingRef.current) setFocus({ r, c });
    };

    const fillTargetRef = useRef(fillTarget);
    fillTargetRef.current = fillTarget;

    useEffect(() => {
      const up = () => {
        draggingRef.current = false;
        if (fillDragRef.current && fillTargetRef.current) {
          applyFillDrag(fillDragRef.current, fillTargetRef.current);
        }
        fillDragRef.current = null;
        setFillTarget(null);
        if (formulaPickRef.current) {
          formulaPickRef.current = null;
          requestAnimationFrame(() => getActiveInput()?.focus());
        }
      };
      window.addEventListener('mouseup', up);
      return () => window.removeEventListener('mouseup', up);
    }, [matrix]);

    const renderGridRow = (r: number) => {
      const row = matrix[String(r)] ?? {};
      const isHeader = r <= 1;
      const empName = !isHeader ? String(row['0']?.v ?? '').trim() : '';
      const isTotalRow = r === totalRowIdx || (!isHeader && (empName === '合计' || empName.startsWith('合计')));
      const isAnomalousRow = !isHeader && empName !== '' && anomalyNames.has(empName);
      const cells = [];
      for (const c of visibleCols) {
        const key = `${r}:${c}`;
        if (mergeCovered.has(key)) continue;
        const span = mergeStart.get(key);
        // 若一级表头被隐藏首列，从该组原始首列读取标题文字
        let cell = row[String(c)];
        if (r === 0 && (!cell || !cell.v)) {
          const grp = merges.find(m => m.startRow === 0 && m.endRow === 0 && c >= m.startColumn && c <= m.endColumn);
          if (grp) cell = row[String(grp.startColumn)] ?? cell;
        }
        const bold = cell?.s?.bl === 1 || isTotalRow;
        const isNet = c === netColIdx;
        const isActive = anchor.r === r && anchor.c === c;
        const inSel = isSelected(r, c);
        const isCellEditing = editing && isActive;
        const refStr = toCellRef(r, c);
        const qItem = openQuestionByRef.get(refStr);
        const headerFmt = isHeader ? formatCompactHeader(String(cell?.v ?? '')) : null;
        const displayText = isHeader
          ? headerFmt!.short
          : formatDisplayVal(cell?.v, isNet);
        const numVal = typeof cell?.v === 'number' ? cell.v : Number.NaN;
        const isNeg = !isHeader && Number.isFinite(numVal) && numVal < 0;
        const isFormula = !isHeader && Boolean(cell?.f);
        const TagName = isHeader ? 'th' : 'td';
        const grpAccent = r === 0 ? groupAccentClass(String(cell?.v ?? '')) : '';
        const isGrpSep = groupStarts.has(c) && c > 0;
        const cellTitle = isHeader
          ? (headerFmt!.full && headerFmt!.full !== headerFmt!.short ? `${headerFmt!.full}（右键可插入/重命名/删除列）` : '右键可插入/重命名/删除列')
          : (cell?.f ? `${displayText}  (${cell.f})` : undefined);
        const needsExpand = draft.startsWith('=') || draft.length > 8;
        const isNearRight = visibleCols.indexOf(c) >= visibleCols.length - 3;

        const fref = !isHeader ? formulaRefColors.get(`${r}:${c}`) : undefined;
        const FREF_COLORS = ['#165dff', '#f53f3f', '#722ed1', '#00b42a', '#ff7d00'];
        const isMultiSel = selBounds.r1 > selBounds.r0 || selBounds.c1 > selBounds.c0;
        const selVisCols = inSel && isMultiSel ? visibleCols.filter(vc => vc >= selBounds.c0 && vc <= selBounds.c1) : [];
        const selFirstC = selVisCols.length > 0 ? selVisCols[0]! : selBounds.c0;
        const selLastC = selVisCols.length > 0 ? selVisCols[selVisCols.length - 1]! : selBounds.c1;
        const boxShadows: string[] = [];
        if (fref) {
          if (fref.top) boxShadows.push(`inset 0 1.5px 0 0 ${FREF_COLORS[fref.color]}`);
          if (fref.bottom) boxShadows.push(`inset 0 -1.5px 0 0 ${FREF_COLORS[fref.color]}`);
          if (fref.left) boxShadows.push(`inset 1.5px 0 0 0 ${FREF_COLORS[fref.color]}`);
          if (fref.right) boxShadows.push(`inset -1.5px 0 0 0 ${FREF_COLORS[fref.color]}`);
        } else if (inSel && isMultiSel && !isHeader) {
          if (r === selBounds.r0) boxShadows.push('inset 0 2px 0 0 #165dff');
          if (r === selBounds.r1) boxShadows.push('inset 0 -2px 0 0 #165dff');
          if (c === selFirstC) boxShadows.push('inset 2px 0 0 0 #165dff');
          if (c === selLastC) boxShadows.push('inset -2px 0 0 0 #165dff');
          if (!isActive) boxShadows.push('inset 0 0 0 100px rgba(22, 93, 255, 0.08)');
        }
        const cellBoxShadow = boxShadows.join(', ');
        const isFillCorner = !readOnly && !isHeader && !editing && r === selBounds.r1 && c === selLastC;
        cells.push(
          <TagName
            key={c}
            data-cell-ref={refStr}
            rowSpan={span?.rowSpan}
            colSpan={span?.colSpan}
            title={isCellEditing ? undefined : cellTitle}
            onMouseDown={e => {
              setCtxMenu(null);
              handleCellMouseDown(r, c, e);
            }}
            onMouseEnter={e => {
              handleCellMouseEnter(r, c);
              if (qItem && !editing) {
                if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const ctx = getRowColContext(r, c);
                const flipUp = rect.bottom + 88 > window.innerHeight;
                setHoverQ({
                  q: qItem,
                  rowLabel: ctx.rowLabel,
                  colLabel: ctx.colLabel,
                  x: Math.min(Math.max(12, rect.left), window.innerWidth - 240),
                  y: flipUp ? Math.max(12, rect.top - 74) : rect.bottom + 6,
                });
              }
            }}
            onMouseLeave={() => {
              if (qItem) {
                hoverTimerRef.current = window.setTimeout(() => setHoverQ(null), 180);
              }
            }}
            onDoubleClick={() => startEdit(r, c)}
            onContextMenu={e => {
              if (readOnly) return;
              e.preventDefault();
              setHoverQ(null);
              if (isHeader) {
                setQPop(null);
                setCtxMenu({ kind: 'col', c, x: Math.min(e.clientX, window.innerWidth - 220), y: Math.min(e.clientY, window.innerHeight - 180) });
                return;
              }
              setCtxMenu(null);
              setAnchor({ r, c });
              setFocus({ r, c });
              setQDraft('');
              setQResDraft('');
              setQPop({ r, c, x: Math.min(e.clientX, window.innerWidth - 320), y: Math.min(e.clientY, window.innerHeight - 220) });
            }}
            className={[
              c === 0 ? 'is-sticky-left' : '',
              isNet ? 'is-sticky-right is-net-col' : '',
              grpAccent,
              isGrpSep ? 'is-grp-sep' : '',
              !isHeader && (typeof cell?.v === 'number' || isFormula) ? 'is-num' : '',
              isFormula ? 'is-formula' : '',
              isNeg ? 'is-neg' : '',
              inSel && !isMultiSel ? 'is-selected' : '',
              isActive && (!isMultiSel || isCellEditing) ? 'is-active-cell' : '',
              copiedBox && r >= copiedBox.r0 && r <= copiedBox.r1 && c >= copiedBox.c0 && c <= copiedBox.c1 ? 'is-copied-cell' : '',
              fillDragRef.current && fillTarget && r >= Math.min(fillDragRef.current.r0, fillTarget.r) && r <= Math.max(fillDragRef.current.r1, fillTarget.r) && c >= Math.min(fillDragRef.current.c0, fillTarget.c) && c <= Math.max(fillDragRef.current.c1, fillTarget.c) ? 'is-fill-preview' : '',
              fref !== undefined ? `is-fref-${fref.color}` : '',
              qItem ? 'has-question' : '',
              isNet && isAnomalousRow ? 'is-yoy-anomaly' : '',
            ].filter(Boolean).join(' ')}
            style={{
              ...(bold ? { fontWeight: 600 } : {}),
              ...(cellBoxShadow ? { boxShadow: cellBoxShadow } : {}),
              ...(isFillCorner ? { overflow: 'visible', zIndex: 4 } : {}),
            }}
          >
            {isCellEditing && !(isNet && draft.startsWith('=')) ? (
              <>
                <span className="payroll-cell-spacer">{displayText || '\u00A0'}</span>
                <input
                  ref={inlineInputRef}
                  className={`payroll-cell-editor${needsExpand ? ' is-expanded' : ''}${needsExpand && isNearRight ? ' is-align-right' : ''}${draft.startsWith('=') ? ' is-formula-edit' : ''}`}
                  style={needsExpand ? { width: `${Math.min(580, Math.max(draft.length * 8.5 + 32, 160))}px` } : undefined}
                  value={draft}
                  onMouseDown={e => e.stopPropagation()}
                  onDoubleClick={e => e.stopPropagation()}
                  onChange={e => { setDraft(e.target.value); setFnIdx(0); }}
                  onKeyDown={e => {
                    e.stopPropagation();
                    if (formulaSuggest.list.length > 0) {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setFnIdx(i => (i + 1) % formulaSuggest.list.length);
                        return;
                      }
                      if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setFnIdx(i => (i - 1 + formulaSuggest.list.length) % formulaSuggest.list.length);
                        return;
                      }
                      if (e.key === 'Tab' || e.key === 'Enter') {
                        e.preventDefault();
                        const pick = formulaSuggest.list[fnIdx % formulaSuggest.list.length];
                        if (pick) applyFormulaFunc(pick.name);
                        return;
                      }
                    }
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
                      setFnPos(null);
                      gridWrapRef.current?.focus();
                    }
                  }}
                  onBlur={() => {
                    if (formulaPickRef.current) return;
                    if (document.activeElement !== formulaInputRef.current) {
                      commitDraft(draft, r, c);
                    }
                  }}
                />
              </>
            ) : (
              displayText
            )}
            {isFillCorner && (
              <span
                className="payroll-fill-handle"
                title="按住拖动可向上/下/左/右自动填充公式或数值"
                onMouseDown={e => {
                  e.stopPropagation();
                  e.preventDefault();
                  fillDragRef.current = { ...selBounds };
                  setFillTarget({ r, c });
                }}
              />
            )}
          </TagName>,
        );
      }

      const rowSelected = r >= selBounds.r0 && r <= selBounds.r1 && selBounds.c0 === 0 && selBounds.c1 === colCount - 1;
      const canDragRow = !readOnly && !isHeader && !isTotalRow;
      return (
        <tr
          key={r}
          onDragOver={e => {
            if (!canDragRow || dragRowRef.current === null) return;
            e.preventDefault();
            if (dragOverRow !== r) setDragOverRow(r);
          }}
          onDrop={e => {
            if (!canDragRow || dragRowRef.current === null) return;
            e.preventDefault();
            reorderRow(dragRowRef.current, r);
            dragRowRef.current = null;
            setDragOverRow(null);
          }}
          onDragEnd={() => {
            dragRowRef.current = null;
            setDragOverRow(null);
          }}
          className={`${isHeader ? `is-header-row is-header-r${r}` : ''} ${isTotalRow ? 'is-total-row' : ''} ${dragOverRow === r ? 'is-drag-over' : ''}`.trim()}
        >
          <th
            draggable={canDragRow}
            onDragStart={e => {
              if (!canDragRow) return;
              dragRowRef.current = r;
              e.dataTransfer.effectAllowed = 'move';
            }}
            className={`payroll-row-num ${anchor.r === r || rowSelected ? 'is-row-active' : ''}`}
            title={canDragRow ? '按住拖动排序 · 点击选整行 · 右键插行/删行' : ''}
            onMouseDown={e => {
              setCtxMenu(null);
              if (editing) commitDraft(draft, anchor.r, anchor.c);
              if (e.shiftKey) {
                setFocus({ r, c: colCount - 1 });
              } else {
                setAnchor({ r, c: 0 });
                setFocus({ r, c: colCount - 1 });
              }
              gridWrapRef.current?.focus({ preventScroll: true });
            }}
            onContextMenu={e => {
              if (!canDragRow) return;
              e.preventDefault();
              setQPop(null);
              setCtxMenu({ kind: 'row', r, x: Math.min(e.clientX, window.innerWidth - 180), y: Math.min(e.clientY, window.innerHeight - 150) });
            }}
          >
            {canDragRow ? (
              <span className="payroll-row-num-inner">
                <span className="payroll-row-idx">{r + 1}</span>
                <span className="payroll-drag-grip" aria-hidden="true">⋮⋮</span>
              </span>
            ) : (
              <span className="payroll-row-idx">{r + 1}</span>
            )}
          </th>
          {cells}
        </tr>
      );
    };

    return (
      <div className="payroll-sheet-shell">
        {!readOnly && (
          <div className="payroll-fx-bar">
            <span className="payroll-fx-ref" title="当前单元格坐标">{toCellRef(anchor.r, anchor.c)}</span>
            <span className="payroll-fx-ctx">{activeLabel}</span>
            <div className={`payroll-fx-input-wrap${editing && anchor.c === netColIdx && draft.startsWith('=') ? ' is-focused' : ''}`}>
              <span className="payroll-fx-icon">fx</span>
              <input
                ref={formulaInputRef}
                className="payroll-fx-native-input"
                value={activeFormulaVal}
                placeholder="输入数值或公式（编辑公式时可直接点选或拖选单元格）"
                onFocus={e => {
                  if (!editing) {
                    setDraft(getCellRaw(anchor.r, anchor.c));
                    setEditing(true);
                  }
                  const rect = e.currentTarget.getBoundingClientRect();
                  setFnPos({ x: Math.min(Math.max(12, rect.left), window.innerWidth - 280), y: Math.min(rect.bottom + 4, window.innerHeight - 220) });
                }}
                onChange={e => {
                  setEditing(true);
                  setDraft(e.target.value);
                  setFnIdx(0);
                }}
                onKeyDown={e => {
                  if (formulaSuggest.list.length > 0) {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setFnIdx(i => (i + 1) % formulaSuggest.list.length);
                      return;
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setFnIdx(i => (i - 1 + formulaSuggest.list.length) % formulaSuggest.list.length);
                      return;
                    }
                    if (e.key === 'Tab' || e.key === 'Enter') {
                      e.preventDefault();
                      const pick = formulaSuggest.list[fnIdx % formulaSuggest.list.length];
                      if (pick) applyFormulaFunc(pick.name);
                      return;
                    }
                  }
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitDraft(draft, anchor.r, anchor.c);
                    gridWrapRef.current?.focus();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setEditing(false);
                    setFnPos(null);
                    gridWrapRef.current?.focus();
                  }
                }}
                onBlur={() => {
                  if (formulaPickRef.current) return;
                  if (editing && document.activeElement !== inlineInputRef.current) {
                    commitDraft(draft, anchor.r, anchor.c);
                  }
                }}
              />
            </div>
            <div className="payroll-row-ops">
              {colCount > 10 && (
                <UiButton type="default" onClick={() => setHideEmptyCols(v => !v)}>
                  {hideEmptyCols ? `展开全列${hiddenColCount > 0 ? ` (+${hiddenColCount})` : ''}` : '收起空列'}
                </UiButton>
              )}
              <UiButton type="default" onClick={addEmployeeRow}>+ 添加员工</UiButton>
            </div>
          </div>
        )}

        <div
          ref={gridWrapRef}
          className="payroll-grid-wrap"
          tabIndex={0}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onClick={() => { if (ctxMenu) setCtxMenu(null); }}
          aria-label="工资电子表格"
        >
          <table className="payroll-grid-table">
            <thead className="payroll-grid-thead">
              <tr className="is-col-letters">
                <th className="payroll-row-num is-corner" />
                {visibleCols.map(c => (
                  <th
                    key={c}
                    className={[
                      'payroll-col-letter',
                      c === 0 ? 'is-sticky-left' : '',
                      c === netColIdx ? 'is-sticky-right' : '',
                      c === anchor.c ? 'is-col-active' : '',
                    ].filter(Boolean).join(' ')}
                    onClick={() => { setAnchor({ r: 2, c }); setFocus({ r: Math.max(2, rowCount - 1), c }); }}
                    onContextMenu={e => {
                      if (readOnly) return;
                      e.preventDefault();
                      setQPop(null);
                      setCtxMenu({ kind: 'col', c, x: Math.min(e.clientX, window.innerWidth - 220), y: Math.min(e.clientY, window.innerHeight - 180) });
                    }}
                  >
                    {colIndexToLetter(c)}
                  </th>
                ))}
              </tr>
              {bodyRows.filter(r => r <= 1).map(r => renderGridRow(r))}
            </thead>
            <tbody>{bodyRows.filter(r => r > 1).map(r => renderGridRow(r))}</tbody>
            {totalRowIdx >= 0 && (
              <tfoot className="payroll-grid-tfoot">{renderGridRow(totalRowIdx)}</tfoot>
            )}
          </table>
        </div>
        {selBounds.r1 - selBounds.r0 + selBounds.c1 - selBounds.c0 > 0 && (() => {
          let cnt = 0;
          let sum = 0;
          for (let r = selBounds.r0; r <= selBounds.r1; r++) {
            for (let c = selBounds.c0; c <= selBounds.c1; c++) {
              const v = matrix[String(r)]?.[String(c)]?.v;
              if (typeof v === 'number' && Number.isFinite(v)) { cnt++; sum += v; }
            }
          }
          if (cnt === 0) return null;
          return (
            <div className="payroll-sel-stats">
              <span>已选数字 {cnt} 格</span>
              <span>求和：<strong>{Math.round(sum * 100) / 100}</strong></span>
              <span>平均：<strong>{Math.round((sum / cnt) * 100) / 100}</strong></span>
            </div>
          );
        })()}

        {editing && fnPos && formulaSuggest.list.length > 0 && (
          <div className="payroll-fn-menu" style={{ left: fnPos.x, top: fnPos.y }}>
            {formulaSuggest.list.map((fn, idx) => (
              <button
                key={fn.name}
                type="button"
                className={idx === fnIdx % formulaSuggest.list.length ? 'is-active' : ''}
                onMouseDown={e => { e.preventDefault(); applyFormulaFunc(fn.name); }}
              >
                <span className="payroll-fn-name"><em>fx</em> {fn.name}</span>
                <span className="payroll-fn-desc">{fn.desc}</span>
              </button>
            ))}
          </div>
        )}

        {editing && fnPos && formulaSuggest.list.length === 0 && formulaSuggest.activeCall && (
          <div className="payroll-fn-tip" style={{ left: fnPos.x, top: fnPos.y }}>
            <strong>{formulaSuggest.activeCall.sig}</strong>
            <span> · 点选或拖选单元格可自动填入</span>
          </div>
        )}

        {ctxMenu && (
          <div className="payroll-ctx-menu" style={{ left: ctxMenu.x, top: ctxMenu.y }} onClick={e => e.stopPropagation()}>
            {ctxMenu.kind === 'row' ? (
              <>
                <button type="button" onClick={() => { insertRowAt(ctxMenu.r); setCtxMenu(null); }}>在上方插入一行</button>
                <button type="button" onClick={() => { insertRowAt(ctxMenu.r + 1); setCtxMenu(null); }}>在下方插入一行</button>
                <div className="payroll-ctx-sep" />
                <button type="button" className="is-danger" onClick={() => { deleteRowAt(ctxMenu.r); setCtxMenu(null); }}>删除该行</button>
              </>
            ) : ctxMenu.renaming ? (
              <div style={{ padding: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <Input
                  size="small"
                  autoFocus
                  value={ctxMenu.nameDraft ?? ''}
                  onChange={v => setCtxMenu(prev => (prev && prev.kind === 'col' ? { ...prev, nameDraft: v } : prev))}
                  onPressEnter={() => {
                    renameColAt(ctxMenu.c, ctxMenu.nameDraft ?? '');
                    setCtxMenu(null);
                  }}
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  <Button size="mini" onClick={() => setCtxMenu(null)}>取消</Button>
                  <Button size="mini" type="primary" onClick={() => { renameColAt(ctxMenu.c, ctxMenu.nameDraft ?? ''); setCtxMenu(null); }}>确定</Button>
                </div>
              </div>
            ) : (
              <>
                {ctxMenu.c > 0 && <button type="button" onClick={() => { insertColAt(ctxMenu.c, '新增项'); setCtxMenu(null); }}>在左侧插入一列</button>}
                <button type="button" onClick={() => { insertColAt(ctxMenu.c + 1, '新增项'); setCtxMenu(null); }}>在右侧插入一列</button>
                <button
                  type="button"
                  onClick={() => {
                    const cur = String(matrix['1']?.[String(ctxMenu.c)]?.v ?? matrix['0']?.[String(ctxMenu.c)]?.v ?? '');
                    setCtxMenu({ ...ctxMenu, renaming: true, nameDraft: cur });
                  }}
                >
                  重命名此列
                </button>
                {ctxMenu.c > 0 && ctxMenu.c !== netColIdx && (
                  <>
                    <div className="payroll-ctx-sep" />
                    <button type="button" className="is-danger" onClick={() => { deleteColAt(ctxMenu.c); setCtxMenu(null); }}>删除此列</button>
                  </>
                )}
              </>
            )}
          </div>
        )}

        {hoverQ && !qPop && (
          <div
            className="payroll-q-bubble"
            style={{ left: hoverQ.x, top: hoverQ.y }}
            onMouseEnter={() => { if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current); }}
            onMouseLeave={() => setHoverQ(null)}
          >
            <div className="payroll-q-bubble-title">
              <span className="payroll-q-badge">有疑问</span>
              <span className="payroll-q-loc">{hoverQ.rowLabel} · {hoverQ.colLabel}</span>
            </div>
            <div className="payroll-q-bubble-note">{hoverQ.q.question_note}</div>
            <div className="payroll-q-bubble-foot">
              <button
                type="button"
                className="payroll-q-resolve-link"
                onClick={() => {
                  const qid = hoverQ.q.id;
                  setHoverQ(null);
                  void onResolveQuestion?.(qid, '');
                }}
              >
                ✓ 标为已解决
              </button>
            </div>
          </div>
        )}

        {qPop && (() => {
          const ctx = getRowColContext(qPop.r, qPop.c);
          const refStr = toCellRef(qPop.r, qPop.c);
          const existingQ = openQuestionByRef.get(refStr);
          return (
            <div className="payroll-q-popover" style={{ left: qPop.x, top: qPop.y }}>
              <div className="payroll-q-pop-head">
                <strong>{ctx.rowLabel} · {ctx.colLabel}</strong>
                <span>({refStr} = {ctx.valText})</span>
                <button type="button" className="payroll-q-pop-close" onClick={() => setQPop(null)}>×</button>
              </div>
              {existingQ ? (
                <div className="payroll-q-pop-body">
                  <div className="payroll-q-pop-existing">当前疑问：{existingQ.question_note}</div>
                  <input
                    className="payroll-fx-input"
                    placeholder="可选：填写解决说明（如已核对排班）"
                    value={qResDraft}
                    onChange={e => setQResDraft(e.target.value)}
                  />
                  <div className="payroll-q-pop-actions">
                    <Button size="mini" onClick={() => setQPop(null)}>关闭</Button>
                    <Button
                      size="mini"
                      type="primary"
                      onClick={() => {
                        void onResolveQuestion?.(existingQ.id, qResDraft).then(() => setQPop(null));
                      }}
                    >
                      标记已解决
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="payroll-q-pop-body">
                  <textarea
                    rows={2}
                    className="payroll-q-pop-textarea"
                    placeholder="写下拿不准的原因或核对备注…"
                    value={qDraft}
                    autoFocus
                    onChange={e => setQDraft(e.target.value)}
                  />
                  <div className="payroll-q-pop-actions">
                    <Button size="mini" onClick={() => setQPop(null)}>取消</Button>
                    <Button
                      size="mini"
                      type="primary"
                      disabled={!qDraft.trim()}
                      onClick={() => {
                        void onAddQuestion?.({ cellRef: refStr, rowLabel: ctx.rowLabel, colLabel: ctx.colLabel, note: qDraft.trim() })
                          .then(() => setQPop(null));
                      }}
                    >
                      标记疑问
                    </Button>
                  </div>
                </div>
              )}
            </div>
          );
        })()}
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
