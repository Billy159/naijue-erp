import { adjustmentTotal, warehouseHeaderMerges } from '../../../../../../packages/domain/src/warehouse-payroll.ts';
/**
 * Lightweight Excel-compatible formula evaluator for Payroll spreadsheets.
 * Supports: +, -, *, /, unary +/-, parentheses, comparisons (=, <>, <, <=, >, >=),
 * cell references (A1, $A$1, AA12), ranges (C3:E3), and common functions:
 * SUM, ROUND, ROUNDUP, ROUNDDOWN, IF, MAX, MIN, ABS, AVERAGE, INT, COUNT.
 */

export type SheetCell = {
  v?: unknown;
  f?: string;
  s?: {
    bg?: { rgb: string };
    bl?: number;
    cl?: { rgb: string };
    ht?: number;
    vt?: number;
    tb?: number;
  };
};

export type CellMatrix = Record<string, Record<string, SheetCell>>;

export function colIndexToLetter(col: number): string {
  let n = col + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function letterToColIndex(letters: string): number {
  let res = 0;
  const up = letters.toUpperCase();
  for (let i = 0; i < up.length; i++) {
    res = res * 26 + (up.charCodeAt(i) - 64);
  }
  return res - 1;
}

export function toCellRef(row: number, col: number): string {
  return `${colIndexToLetter(col)}${row + 1}`;
}

export function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(ref.trim());
  if (!m) return null;
  const col = letterToColIndex(m[1]!);
  const row = Number(m[2]) - 1;
  if (!Number.isInteger(row) || row < 0 || col < 0) return null;
  return { row, col };
}

type Token =
  | { type: 'num'; value: number }
  | { type: 'str'; value: string }
  | { type: 'id'; value: string }
  | { type: 'op'; value: string }
  | { type: 'punc'; value: string };

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = src.length;
  while (i < len) {
    const ch = src[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '"') {
      let s = '';
      i++;
      while (i < len && src[i] !== '"') {
        s += src[i++];
      }
      if (src[i] === '"') i++;
      tokens.push({ type: 'str', value: s });
      continue;
    }
    if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < len && src[i + 1]! >= '0' && src[i + 1]! <= '9')) {
      let numStr = '';
      while (i < len && ((src[i]! >= '0' && src[i]! <= '9') || src[i] === '.')) {
        numStr += src[i++];
      }
      if (src[i] === '%') {
        i++;
        tokens.push({ type: 'num', value: Number(numStr) / 100 });
      } else {
        tokens.push({ type: 'num', value: Number(numStr) });
      }
      continue;
    }
    if (ch === '$' || (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_') {
      let id = '';
      while (i < len && (src[i] === '$' || /[A-Za-z0-9_.]/.test(src[i]!))) {
        id += src[i++];
      }
      tokens.push({ type: 'id', value: id.toUpperCase() });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '<>') {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }
    if ('+-*/=<>'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if ('(),:'.includes(ch)) {
      tokens.push({ type: 'punc', value: ch });
      i++;
      continue;
    }
    i++;
  }
  return tokens;
}

function toNumber(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === null || v === undefined || v === '') return 0;
  const s = String(v).replace(/,/g, '').trim();
  const tm = /^(\d{1,2})[:：]([0-5]\d)$/.exec(s);
  if (tm && (+tm[1]! < 24 || (+tm[1]! === 24 && tm[2] === '00'))) return (+tm[1]! * 60 + +tm[2]!) / 1440;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function evaluateFormula(
  formula: string,
  getCellValue: (row: number, col: number) => unknown,
): number | string {
  const trimmed = formula.trim();
  if (!trimmed.startsWith('=')) return trimmed;
  const expr = trimmed.slice(1).trim();
  if (!expr) return '';
  if (expr.includes('#REF!') || expr.includes('#NAME?') || expr.includes('#VALUE!')) {
    return '#REF!';
  }

  const tokens = tokenize(expr);
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const collectRange = (startRef: string, endRef: string): unknown[] => {
    const a = parseCellRef(startRef);
    const b = parseCellRef(endRef);
    if (!a || !b) return [];
    const r0 = Math.min(a.row, b.row);
    const r1 = Math.max(a.row, b.row);
    const c0 = Math.min(a.col, b.col);
    const c1 = Math.max(a.col, b.col);
    const vals: unknown[] = [];
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        vals.push(getCellValue(r, c));
      }
    }
    return vals;
  };

  const parseComparison = (): unknown => {
    let left = parseAddSub();
    while (peek()?.type === 'op' && ['=', '<>', '<', '<=', '>', '>='].includes((peek() as { value: string }).value)) {
      const op = (consume() as { value: string }).value;
      const right = parseAddSub();
      const ln = toNumber(left);
      const rn = toNumber(right);
      if (op === '=') left = typeof left === 'string' && typeof right === 'string' ? left === right : ln === rn;
      else if (op === '<>') left = typeof left === 'string' && typeof right === 'string' ? left !== right : ln !== rn;
      else if (op === '<') left = ln < rn;
      else if (op === '<=') left = ln <= rn;
      else if (op === '>') left = ln > rn;
      else if (op === '>=') left = ln >= rn;
    }
    return left;
  };

  const parseAddSub = (): unknown => {
    let left = parseMulDiv();
    while (peek()?.type === 'op' && ((peek() as { value: string }).value === '+' || (peek() as { value: string }).value === '-')) {
      const op = (consume() as { value: string }).value;
      const right = parseMulDiv();
      left = op === '+' ? toNumber(left) + toNumber(right) : toNumber(left) - toNumber(right);
    }
    return left;
  };

  const parseMulDiv = (): unknown => {
    let left = parseUnary();
    while (peek()?.type === 'op' && ((peek() as { value: string }).value === '*' || (peek() as { value: string }).value === '/')) {
      const op = (consume() as { value: string }).value;
      const right = parseUnary();
      const rn = toNumber(right);
      left = op === '*' ? toNumber(left) * rn : rn === 0 ? 0 : toNumber(left) / rn;
    }
    return left;
  };

  const parseUnary = (): unknown => {
    if (peek()?.type === 'op' && ((peek() as { value: string }).value === '+' || (peek() as { value: string }).value === '-')) {
      const op = (consume() as { value: string }).value;
      const v = toNumber(parseUnary());
      return op === '-' ? -v : v;
    }
    return parsePrimary();
  };

  const parseArgList = (): unknown[][] => {
    const args: unknown[][] = [];
    if (peek()?.type === 'punc' && (peek() as { value: string }).value === ')') {
      consume();
      return args;
    }
    while (pos < tokens.length) {
      // Check for range A1:B5
      if (
        peek()?.type === 'id' &&
        tokens[pos + 1]?.type === 'punc' &&
        (tokens[pos + 1] as { value: string }).value === ':' &&
        tokens[pos + 2]?.type === 'id'
      ) {
        const startId = (consume() as { value: string }).value;
        consume(); // :
        const endId = (consume() as { value: string }).value;
        args.push(collectRange(startId, endId));
      } else {
        args.push([parseComparison()]);
      }
      if (peek()?.type === 'punc' && (peek() as { value: string }).value === ',') {
        consume();
      } else {
        break;
      }
    }
    if (peek()?.type === 'punc' && (peek() as { value: string }).value === ')') consume();
    return args;
  };

  const parsePrimary = (): unknown => {
    const t = peek();
    if (!t) return 0;
    if (t.type === 'num') {
      consume();
      return t.value;
    }
    if (t.type === 'str') {
      consume();
      return t.value;
    }
    if (t.type === 'punc' && t.value === '(') {
      consume();
      const val = parseComparison();
      if (peek()?.type === 'punc' && (peek() as { value: string }).value === ')') consume();
      return val;
    }
    if (t.type === 'id') {
      consume();
      if (peek()?.type === 'punc' && (peek() as { value: string }).value === '(') {
        consume();
        const fn = t.value;
        const argGroups = parseArgList();
        const flatNums = argGroups.flat().filter(v => v !== '' && v !== null && v !== undefined).map(toNumber);
        switch (fn) {
          case 'SUM':
            return flatNums.reduce((a, b) => a + b, 0);
          case 'AVERAGE':
          case 'AVG':
            return flatNums.length > 0 ? flatNums.reduce((a, b) => a + b, 0) / flatNums.length : 0;
          case 'MAX':
            return flatNums.length > 0 ? Math.max(...flatNums) : 0;
          case 'MIN':
            return flatNums.length > 0 ? Math.min(...flatNums) : 0;
          case 'ABS':
            return Math.abs(toNumber(argGroups[0]?.[0]));
          case 'INT':
            return Math.floor(toNumber(argGroups[0]?.[0]));
          case 'COUNT':
            return flatNums.length;
          case 'ROUND': {
            const x = toNumber(argGroups[0]?.[0]);
            const d = Math.trunc(toNumber(argGroups[1]?.[0] ?? 0));
            const factor = 10 ** d;
            return Math.round((x + Number.EPSILON) * factor) / factor;
          }
          case 'ROUNDUP': {
            const x = toNumber(argGroups[0]?.[0]);
            const d = Math.trunc(toNumber(argGroups[1]?.[0] ?? 0));
            const factor = 10 ** d;
            return (x >= 0 ? Math.ceil(x * factor) : Math.floor(x * factor)) / factor;
          }
          case 'ROUNDDOWN': {
            const x = toNumber(argGroups[0]?.[0]);
            const d = Math.trunc(toNumber(argGroups[1]?.[0] ?? 0));
            const factor = 10 ** d;
            return Math.trunc(x * factor) / factor;
          }
          case 'IF': {
            const cond = Boolean(argGroups[0]?.[0]);
            return cond ? (argGroups[1]?.[0] ?? 0) : (argGroups[2]?.[0] ?? 0);
          }
          default:
            return 0;
        }
      }
      if (t.value === 'TRUE') return true;
      if (t.value === 'FALSE') return false;
      const ref = parseCellRef(t.value);
      if (ref) return getCellValue(ref.row, ref.col);
      return 0;
    }
    consume();
    return 0;
  };

  try {
    const raw = parseComparison();
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw)) return 0;
      return Math.round(raw * 1e6) / 1e6;
    }
    if (typeof raw === 'boolean') return raw ? 1 : 0;
    return raw === undefined || raw === null ? '' : String(raw);
  } catch {
    return '#ERR';
  }
}

/** Recalculates all formula cells in a matrix in-place (with cycle guard) and returns a new matrix. */
export function recalculateMatrix(matrix: CellMatrix): CellMatrix {
  const next: CellMatrix = {};
  for (const [rKey, row] of Object.entries(matrix)) {
    next[rKey] = {};
    for (const [cKey, cell] of Object.entries(row)) {
      next[rKey]![cKey] = { ...cell };
    }
  }

  const cache = new Map<string, unknown>();
  const visiting = new Set<string>();

  const resolve = (row: number, col: number): unknown => {
    const key = `${row}:${col}`;
    if (cache.has(key)) return cache.get(key);
    if (visiting.has(key)) return 0;
    const cell = next[String(row)]?.[String(col)];
    if (!cell) {
      cache.set(key, '');
      return '';
    }
    if (cell.f && cell.f.trim().startsWith('=')) {
      visiting.add(key);
      const val = evaluateFormula(cell.f, resolve);
      visiting.delete(key);
      cell.v = val;
      cache.set(key, val);
      return val;
    }
    cache.set(key, cell.v ?? '');
    return cell.v ?? '';
  };

  for (const [rKey, row] of Object.entries(next)) {
    const r = Number(rKey);
    if (!Number.isFinite(r)) continue;
    for (const [cKey, cell] of Object.entries(row)) {
      if (cell?.f && cell.f.trim().startsWith('=')) {
        const c = Number(cKey);
        if (Number.isFinite(c)) resolve(r, c);
      }
    }
  }
  return next;
}

/** Rebase row numbers inside a formula by delta (for row insert/delete/duplicate). */
export function shiftFormulaRow(formula: string, fromRow1Based: number, toRow1Based: number): string {
  return formula.replace(/(?<![A-Za-z0-9_!])(\$?[A-Z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(])/g, (m, colPart, absRow, rowStr) => {
    if (absRow === '$') return m;
    const rn = Number(rowStr);
    if (rn === fromRow1Based) return `${colPart}${toRow1Based}`;
    return m;
  });
}

/** Shift relative cell references in a formula by (dr, dc) rows/cols, preserving $ absolute anchors. */
export function shiftFormulaOffset(formula: string, dr: number, dc: number): string {
  if (dr === 0 && dc === 0) return formula;
  return formula.replace(/(?<![A-Za-z0-9_!])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(])/g, (_m, absC, colL, absR, rowS) => {
    const nextC = absC === '$' ? colL : colIndexToLetter(Math.max(0, letterToColIndex(colL) + dc));
    const nextR = absR === '$' ? rowS : String(Math.max(1, Number(rowS) + dr));
    return `${absC}${nextC}${absR}${nextR}`;
  });
}

export const FORMULA_FUNCS: readonly { name: string; sig: string; desc: string }[] = [
  { name: 'SUM', sig: 'SUM(数值1, 数值2, ...)', desc: '返回单元格区域中所有数值之和' },
  { name: 'ROUND', sig: 'ROUND(数值, 小数位)', desc: '按指定位数四舍五入（填 0 取整）' },
  { name: 'ROUNDUP', sig: 'ROUNDUP(数值, 小数位)', desc: '向上舍入到指定小数位' },
  { name: 'ROUNDDOWN', sig: 'ROUNDDOWN(数值, 小数位)', desc: '向下舍入到指定小数位' },
  { name: 'AVERAGE', sig: 'AVERAGE(数值1, 数值2, ...)', desc: '返回区域内数值的平均值' },
  { name: 'IF', sig: 'IF(条件, 满足返回值, 否则返回值)', desc: '根据条件判断返回不同结果' },
  { name: 'MAX', sig: 'MAX(数值1, 数值2, ...)', desc: '返回区域中的最大值' },
  { name: 'MIN', sig: 'MIN(数值1, 数值2, ...)', desc: '返回区域中的最小值' },
  { name: 'ABS', sig: 'ABS(数值)', desc: '返回数字的绝对值' },
  { name: 'INT', sig: 'INT(数值)', desc: '向下取整为最接近的整数' },
  { name: 'COUNT', sig: 'COUNT(区域)', desc: '统计包含数字的单元格个数' },
];

type FormulaRefHighlight = { color: number; top: boolean; bottom: boolean; left: boolean; right: boolean };

export function extractFormulaRefColors(formula: string, visibleCols?: readonly number[]): Map<string, FormulaRefHighlight> {
  const map = new Map<string, FormulaRefHighlight>();
  if (!formula.trim().startsWith('=')) return map;
  const re = /(\$?[A-Z]{1,3}\$?\d+)(?::(\$?[A-Z]{1,3}\$?\d+))?/gi;
  let m: RegExpExecArray | null;
  let colorIdx = 0;
  while ((m = re.exec(formula)) !== null) {
    const p1 = parseCellRef(m[1]!);
    if (!p1) continue;
    const p2 = m[2] ? parseCellRef(m[2]) : p1;
    if (!p2) continue;
    const ci = colorIdx++ % 5;
    const r0 = Math.min(p1.row, p2.row);
    const r1 = Math.max(p1.row, p2.row);
    const c0 = Math.min(p1.col, p2.col);
    const c1 = Math.max(p1.col, p2.col);
    const visInRange = visibleCols ? visibleCols.filter(c => c >= c0 && c <= c1) : [];
    const firstC = visInRange.length > 0 ? visInRange[0]! : c0;
    const lastC = visInRange.length > 0 ? visInRange[visInRange.length - 1]! : c1;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        map.set(`${r}:${c}`, { color: ci, top: r === r0, bottom: r === r1, left: c === firstC, right: c === lastC });
      }
    }
  }
  return map;
}

export function formatCompactHeader(raw: string): { short: string; full: string } {
  const full = raw.replace(/\s+/g, ' ').trim();
  if (!full) return { short: '', full: '' };
  let s = full.replace(/[（(][^）)]*[）)]/g, '').replace(/\s+/g, ' ').trim();
  const rewrites: Array<[RegExp, string]> = [
    [/^营业员$/, '姓名'], [/^薪资合计$/, '基础+社保'], [/^基础薪资及社保合计$/, '基础+社保'], [/^垫付费用报销$/, '报销费用'],
    [/^其他款$/, '其他费用'], [/^全勤\/无休\/其他补贴$/, '全勤/无休'], [/^餐补\/交通\/通讯\/化妆$/, '餐交通讯补'], [/^社保补贴\/社保个人部分扣款$/, '社保补/扣'],
    [/^总销售指标$/, '销售指标'], [/^实际销售收入$/, '实际销售'], [/^基础指标内提成([\d.]+%?)$/, '基础提成$1'], [/^超额.*?按([\d.]+%?)提.*$/, '超额$1'],
    [/^\d+[-–~]\d+%部分按([\d.]+%?)提.*$/, '超额$1'], [/^\d+%以上按([\d.]+%?)提.*$/, '超额$1'], [/^法定节假日上班补贴.*$/, '假日补贴'],
    [/^一年后工龄补贴.*$/, '工龄奖'], [/^做账费及其他补贴$/, '做账补贴'], [/^活动\/裤边票\/修改$/, '活动/裤边'], [/^垫付运费和其他费用报销$/, '垫付报销'],
    [/^违纪罚款\/处罚$/, '违纪扣款'], [/^意外险\s*包干报销$/, '意外险'],
  ];
  for (const [re, rep] of rewrites) s = s.replace(re, rep);
  return { short: s || full, full };
}

function stripRedundantTimesheetNoteDays(matrix: CellMatrix): CellMatrix {
  let out: CellMatrix | null = null;
  for (const key of Object.keys(matrix)) {
    const r = Number(key);
    if (!Number.isFinite(r) || r <= 0) continue;
    const row = matrix[key], prevRow = matrix[String(r - 1)];
    if (!row || !prevRow) continue;
    if (String(row['0']?.v ?? '').trim() !== '备注') continue;
    if (!/每日合计工时|合计上班时间/.test(String(prevRow['0']?.v ?? '').trim())) continue;
    let nextRow: CellMatrix[string] | null = null;
    for (const [colKey, cell] of Object.entries(row)) {
      if (Number(colKey) < 2 || cell.f || cell.v === undefined || cell.v === null || cell.v === '') continue;
      const isNum = typeof cell.v === 'number' || (typeof cell.v === 'string' && /^-?\d+(?:\.\d+)?$/.test(cell.v.trim()));
      if (!isNum) continue;
      const n = Number(cell.v), prevRaw = prevRow[colKey]?.v;
      if (prevRaw === undefined || prevRaw === null || prevRaw === '' || !Number.isFinite(Number(prevRaw))) continue;
      const prev = Number(prevRaw);
      const isEquivalentDays = (n === 0 && prev === 0) || (n > 0 && prev > 0 && Math.round(n * 2400) / 100 === Math.round(prev * 100) / 100);
      if (!isEquivalentDays) continue;
      nextRow ??= { ...row };
      nextRow[colKey] = { ...cell, v: '' };
    }
    if (nextRow) {
      out ??= { ...matrix };
      out[key] = nextRow;
    }
  }
  return out ?? matrix;
}

// 已保存的旧仓库模板缺少合并信息，只兼容已知表头和原始合计公式。
export function payrollSnapshot(data: CellMatrix) {
  const top = data['0'] ?? {}, title = String(top['0']?.v ?? '');
  const timesheet = /计时出勤|考勤表|时间用十进制小时/.test(title) || Object.values(data).some(row => /上班时间|上午|每日合计工时/.test(String(row[0]?.v ?? '')));
  const header = title === '考勤' && data['1']?.['0']?.v === '月份'
    ? Array.from({ length: Object.keys(top).length }, (_, i) => String(top[i]?.v ?? '')) : [];
  const total = data['10']?.['2'];
  if (title === '人员' && data['1']?.['2']?.v === '补扣' && total?.f === '=SUM(C3:C10)')
    data = { ...data, 10: { ...data['10'], 2: { ...total, f: adjustmentTotal } } };
  const computed = recalculateMatrix(data);
  const matrix = timesheet ? stripRedundantTimesheetNoteDays(computed) : computed;
  return { matrix, timesheet, fallback: warehouseHeaderMerges(header, timesheet && !top['1']?.v) };
}

const CORE_RE = /(姓名|营业员|月份|天数|底薪|其他薪资|岗位津贴|基本工资|社保|基础\+社保|薪资合计|实际销售|基础提成|加班|垫付|运费|活动|裤边|裤脚边|意外|报销|实发|实付|总工时|时薪|计时)/;

export const fmtVal = (v: unknown, isNet: boolean): string =>
  v === undefined || v === null || v === '' ? '' : typeof v === 'number' ? (!Number.isFinite(v) ? '' : String(isNet ? Math.ceil(Math.round(v * 100) / 100) : Math.round(v * 100) / 100)) : String(v);

export function gridColumns(matrix: CellMatrix, rows: number[], timesheet: boolean, hide: boolean, history: boolean, due = false) {
  const top = matrix[0] ?? {}, sub = matrix[1] ?? {}, all: number[] = [], kept: number[] = [];
  let netColIdx = -1, seniorityColIdx = -1;
  const colCount = timesheet ? timesheetWidth(matrix) : 1 + Math.max(0,...Object.values(matrix).map(row=>Math.max(0,...Object.keys(row).map(Number))));
  const legacyHourly = colCount === 9 && top[7]?.v === '实付工资' && top[8]?.v === '备注' && sub[5]?.v === '计时金额';
  for (let c=0;c<colCount;c++) {
    if (legacyHourly && c===8) continue;
    const label = [top[c]?.v,sub[c]?.v].join(' ').trim();
    if (/实发|实付/.test(label)) netColIdx = c;
    if (label.includes('工龄')) seniorityColIdx = c;
    const data = !timesheet && rows.some(r=>{
      if (r<2 || String(matrix[r]?.[0]?.v ?? '').trim().startsWith('合计')) return false;
      const v = matrix[r]?.[c]?.v;
      return v != null && v !== '' && Number(v)!==0;
    });
    if (timesheet || history || !c || label || data) all.push(c);
    if (!c || data || CORE_RE.test(label) || (due && seniorityColIdx===c)) kept.push(c);
  }
  const visibleCols = !hide || timesheet || (!history && all.length<=10) ? all : kept;
  return {visibleCols, netColIdx, seniorityColIdx, colCount, hiddenColCount:all.length-visibleCols.length};
}
function timesheetWidth(matrix: CellMatrix) {
  let width = 1;
  for (const row of Object.values(matrix)) for (const [c,cell] of Object.entries(row))
    if (cell.f || String(cell.v ?? '').trim()) width = Math.max(width, Number(c)+1);
  return width;
}
export function timeBand(row: CellMatrix[string], r: number) {
  const a = String(row[0]?.v ?? '').trim(), b = String(row[1]?.v ?? '').trim();
  if (a === '上班时间' || a === '日期') return 'time-date';
  if (/每日合计工时|合计上班时间|^合计$|^\d+~\d+日$/.test(a)) return 'time-total';
  if (/^(原图)?备注/.test(a)) return 'time-note';
  if (b === '小计') return 'time-sub';
  if (b === '上班' || b === '下班' || /^\d+日$/.test(a)) return 'time-punch';
  return r === 0 || /计时出勤|考勤表/.test(a) ? 'time-title' : '';
}
export type MergeRange = { startRow: number; endRow: number; startColumn: number; endColumn: number };
export function gridSpans(matrix: CellMatrix, visible: number[], merges: MergeRange[], timesheet: boolean) {
  const hasSubHeader = visible.some(c => String(matrix[1]?.[c]?.v ?? '').trim());
  const mergeStart = new Map<string,{rowSpan:number; colSpan:number}>(), mergeCovered = new Set<string>(), groupStarts = new Set<number>();
  for (const m of merges) {
    const title = timesheet && !m.startRow && !m.endRow && !m.startColumn && !Object.values(matrix[0] ?? {}).slice(1).some(cell=>String(cell.v ?? '').trim());
    const cols = title ? visible : visible.filter(c => c >= m.startColumn && c <= m.endColumn);
    if (!cols.length) continue;
    const first = cols[0]!, key = `${m.startRow}:${first}`;
    if (!m.startRow && !m.endRow) groupStarts.add(first);
    mergeStart.set(key, {rowSpan: !hasSubHeader && !m.startRow ? 1 : m.endRow-m.startRow+1, colSpan: cols.length});
    for (let r=m.startRow; r<=m.endRow; r++) for (const c of cols) if (r!==m.startRow || c!==first) mergeCovered.add(`${r}:${c}`);
  }
  if (timesheet && visible.length > 1) {
    const first = visible[0]!;
    for (const key of Object.keys(matrix)) {
      const r = Number(key);
      if (!Number.isFinite(r) || r <= 0) continue;
      const row = matrix[key];
      if (!row || timeBand(row, r) !== 'time-note') continue;
      const noteText = String(row[first]?.v ?? '').trim();
      if (!noteText || noteText === '备注') continue;
      const startKey = `${r}:${first}`;
      if (mergeStart.has(startKey) || mergeCovered.has(startKey)) continue;
      const hasOtherCell = visible.slice(1).some(c => Boolean(row[c]?.f || String(row[c]?.v ?? '').trim()));
      if (hasOtherCell) continue;
      mergeStart.set(startKey, { rowSpan: 1, colSpan: visible.length });
      for (const c of visible.slice(1)) mergeCovered.add(`${r}:${c}`);
    }
  }
  if (hasSubHeader && !timesheet) for (const c of visible) {
    const top = `0:${c}`, sub = `1:${c}`;
    if ([top,sub].some(k=>mergeStart.has(k)||mergeCovered.has(k))) continue;
    if (String(matrix[0]?.[c]?.v ?? '').trim() && !String(matrix[1]?.[c]?.v ?? '').trim()) {
      mergeStart.set(top,{rowSpan:2,colSpan:1}); mergeCovered.add(sub);
    }
  }
  return {hasSubHeader,mergeStart,mergeCovered,groupStarts};
}
export function groupAccentClass(title: string): string {
  if (/报销|垫付|活动|裤|意外|运费|罚款|违纪|其他款|补扣/.test(title)) return 'grp-other';
  if (/社保|养老|医疗|失业|公积金/.test(title)) return 'grp-social';
  if (/销售|指标/.test(title)) return 'grp-sales';
  if (/考核|提成|加班|计时|工时|时薪|假日|全勤/.test(title)) return 'grp-comm';
  return /实发|实付/.test(title) ? 'grp-net' : 'grp-base';
}

const MALL_GROUPS: readonly (readonly [string, string, readonly string[]])[] = [
  ['基本信息', '#F2F3F5', ['姓名', '上班天数']],
  ['基础薪资', '#E8F3FF', ['底薪', '其他薪资']],
  ['社保', '#F5E8FF', ['社保补贴/扣款']],
  ['小计', '#EEF5FF', ['基础+社保']],
  ['销售额', '#E5F7F6', ['销售指标', '实际销售收入']],
  ['考核及提成栏', '#FFF2E0', ['基础提成', '超额提成', '法定假日', '高温补贴', '岗位补贴', '工龄奖']],
  ['加班工资', '#FEFAE0', ['延时加班', '加班按班']],
  ['报销费用', '#EAF4F4', ['垫付报销', '活动/裤脚边', '意外险']],
  ['其他费用', '#FFECE8', ['奖励/补扣']],
  ['实发工资', '#DCEBFF', ['实发工资']],
];

const WH_GROUPS: readonly (readonly [string, string, readonly string[]])[] = [
  ['考勤', '#F2F3F5', ['月份', '出勤天数', '月休']],
  ['薪资及福利', '#E8F3FF', ['基本工资', '无休补贴', '伙食补贴', '话费补贴', '社保补贴', '福利小计']],
  ['加班/计时', '#FFF2E0', ['工时(小时)', '单价', '计时/加班金额']],
  ['应付工资', '#E5F7F6', ['应付工资']],
  ['其他款项', '#FFECE8', ['应扣社保', '应扣/应补']],
  ['实付工资', '#DCEBFF', ['实付工资']],
];

export function makePayrollWorkbook(
  kind: 'mall' | 'warehouse' = 'mall',
  options?: { includePositionAllowance?: boolean },
): Record<string, unknown> {
  const groups =
    kind === 'mall'
      ? (options?.includePositionAllowance
          ? MALL_GROUPS.map(([gName, bg, subs]) =>
              gName === '基础薪资'
                ? ([gName, bg, [...subs, '岗位津贴（店长补贴）']] as const)
                : ([gName, bg, subs] as const),
            )
          : MALL_GROUPS)
      : WH_GROUPS;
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
    if (subs.length > 1) mergeData.push({ startRow: 0, endRow: 0, startColumn: startCol, endColumn: col - 1 });
  }
  const sheet = { id: 'payroll', name: kind === 'mall' ? '门店工资表' : '仓库个人工资表', rowCount: 20, columnCount: col, cellData, defaultColumnWidth: 88, defaultRowHeight: 28, freeze: { xSplit: 1, ySplit: 2, startRow: 2, startColumn: 1 }, mergeData };
  return { id: 'payroll-workbook', name: '工资表', sheetOrder: ['payroll'], appVersion: '0.1.0', locale: 'zhCN', sheets: { payroll: sheet } };
}

/** Shift column references in a formula when inserting (+1) or deleting (-1) a column at `atColIdx` (0-based). */
export function shiftFormulaCol(formula: string, atColIdx: number, delta: 1 | -1): string {
  return formula.replace(/(?<![A-Za-z0-9_!])(\$?)([A-Z]{1,3})(\$?\d+)(?![A-Za-z0-9_(])/g, (m, absCol, letters, rowPart) => {
    const ci = letterToColIndex(letters);
    if (delta === 1 && ci >= atColIdx) {
      return `${absCol}${colIndexToLetter(ci + 1)}${rowPart}`;
    }
    if (delta === -1 && ci > atColIdx) {
      return `${absCol}${colIndexToLetter(ci - 1)}${rowPart}`;
    }
    return m;
  });
}

export function insertPayrollColumn(
  matrix: CellMatrix,
  merges: readonly MergeRange[],
  atCol: number,
  label = '新增项',
  anchorCol?: number,
): { matrix: CellMatrix; merges: MergeRange[] } {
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

  const refCol = anchorCol ?? Math.max(0, atCol - 1);
  const targetMergeIdx = merges.findIndex(
    m => m.startRow === 0 && m.endRow === 0 && refCol >= m.startColumn && refCol <= m.endColumn,
  );
  const nextMerges: MergeRange[] = merges.map((m, idx) => {
    if (idx === targetMergeIdx) {
      return atCol <= m.startColumn
        ? { ...m, startColumn: atCol, endColumn: m.endColumn + 1 }
        : { ...m, endColumn: m.endColumn + 1 };
    }
    if (m.endColumn < atCol) return { ...m };
    if (m.startColumn >= atCol) return { ...m, startColumn: m.startColumn + 1, endColumn: m.endColumn + 1 };
    return { ...m, endColumn: m.endColumn + 1 };
  });

  if (targetMergeIdx >= 0) {
    const origMerge = merges[targetMergeIdx]!;
    const origHeaderCell = matrix['0']?.[String(origMerge.startColumn)];
    const headerStyle = origHeaderCell?.s ? { ...origHeaderCell.s } : { bl: 1, ht: 2, vt: 2 };
    if (atCol <= origMerge.startColumn) {
      next['0'][String(atCol)] = { v: origHeaderCell?.v ?? '', s: headerStyle };
      const shiftedStart = String(origMerge.startColumn + 1);
      next['0'][shiftedStart] = { ...(next['0'][shiftedStart] ?? {}), v: '', s: headerStyle };
    } else {
      next['0'][String(atCol)] = { v: '', s: headerStyle };
    }
  } else if (refCol >= 0 && matrix['0']?.[String(refCol)]) {
    const origHeaderCell = matrix['0']![String(refCol)]!;
    const headerStyle = origHeaderCell.s ? { ...origHeaderCell.s } : { bl: 1, ht: 2, vt: 2 };
    const shiftedRef = refCol >= atCol ? refCol + 1 : refCol;
    const leftCol = Math.min(atCol, shiftedRef);
    const rightCol = Math.max(atCol, shiftedRef);
    if (atCol < shiftedRef) {
      next['0'][String(atCol)] = { v: origHeaderCell.v ?? '', s: headerStyle };
      next['0'][String(shiftedRef)] = { ...(next['0'][String(shiftedRef)] ?? {}), v: '', s: headerStyle };
    } else {
      next['0'][String(atCol)] = { v: '', s: headerStyle };
    }
    if (rightCol > leftCol) {
      nextMerges.push({ startRow: 0, endRow: 0, startColumn: leftCol, endColumn: rightCol });
      nextMerges.sort((a, b) => a.startRow - b.startRow || a.startColumn - b.startColumn);
    }
  } else {
    next['0'][String(atCol)] = { v: '其他费用', s: { bl: 1, ht: 2, vt: 2 } };
  }

  next['1'][String(atCol)] = { v: label, s: { bg: { rgb: '#FAFBFD' }, bl: 1, ht: 2, vt: 2 } };
  return { matrix: next, merges: nextMerges };
}

export function deletePayrollColumn(
  matrix: CellMatrix,
  merges: readonly MergeRange[],
  atCol: number,
): { matrix: CellMatrix; merges: MergeRange[] } {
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

  // If deleting the leftmost column of a multi-column header group, preserve its title on the next column.
  for (const m of merges) {
    if (m.startRow === 0 && m.endRow === 0 && m.startColumn === atCol && m.endColumn > atCol) {
      const origTitle = matrix['0']?.[String(atCol)];
      if (origTitle && next['0']) {
        next['0'][String(atCol)] = {
          ...(next['0'][String(atCol)] ?? {}),
          v: origTitle.v ?? '',
          ...(origTitle.s ? { s: { ...origTitle.s } } : {}),
        };
      }
    }
  }

  const nextMerges = merges
    .map(m => {
      if (m.endColumn < atCol) return { ...m };
      if (m.startColumn > atCol) return { ...m, startColumn: m.startColumn - 1, endColumn: m.endColumn - 1 };
      return { ...m, endColumn: m.endColumn - 1 };
    })
    .filter(m => m.endColumn > m.startColumn || m.endRow > m.startRow);

  return { matrix: next, merges: nextMerges };
}
