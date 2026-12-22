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

export function letterToColIndex(letters: string): number {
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
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
}

export function evaluateFormula(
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
