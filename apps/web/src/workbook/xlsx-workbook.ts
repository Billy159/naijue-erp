import { buildNativeZip as buildZipBytes, type NativeZipEntry, type NativeZipOptions } from '../components/native-zip.ts';
import { InventoryOutputBudget } from '../inventory/output-budget.ts';

const XML_RE = /[&<>"'\x00-\x08\x0B\x0C\x0E-\x1F]/;
const NUMERIC_RE = /^-?\d+(?:\.\d+)?$/;
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const STYLES_XML = XML_HEAD + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="2" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

const xmlEsc = (v: unknown): string => {
  if (v === '' || v == null) return '';
  const s = typeof v === 'string' ? v : String(v);
  return XML_RE.test(s)
    ? s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]!)).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    : s;
};
const colName = (n: number): string => {
  let s = '';
  for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
const COLS: readonly string[] = Array.from({ length: 128 }, (_, i) => colName(i));
const col = (n: number): string => (n < COLS.length ? COLS[n]! : colName(n));

export type WorkbookRows = AsyncIterable<readonly string[]> | readonly (readonly string[])[];
export type TypedWorkbookCell = string | { readonly num: string; readonly money?: boolean };

const checkpoint = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw signal.reason ?? new DOMException('已取消导出。', 'AbortError');
};
const yieldTask = (): Promise<void> => new Promise<void>(resolve => setTimeout(resolve, 0));

export function buildNativeZip(
  entries: readonly NativeZipEntry[],
  signalOrOptions?: AbortSignal | NativeZipOptions,
): Promise<Uint8Array<ArrayBuffer>> {
  if (signalOrOptions && 'aborted' in signalOrOptions) {
    const budget = new InventoryOutputBudget();
    return buildZipBytes(entries, { reserveBytes: n => budget.reserveZip(n), signal: signalOrOptions });
  }
  if (signalOrOptions) {
    return buildZipBytes(entries, signalOrOptions);
  }
  const budget = new InventoryOutputBudget();
  return buildZipBytes(entries, { reserveBytes: n => budget.reserveZip(n) });
}

export function sanitizeWorksheetTitle(raw: string, fallback = 'Sheet1'): string {
  const cleaned = Array.from(String(raw ?? ''))
    .map(ch => (/[:\\/?*[\]\x00-\x1F\x7F]/.test(ch) ? '_' : ch))
    .join('')
    .replace(/^'+|'+$/g, '')
    .trim();
  const sliced = Array.from(cleaned).slice(0, 31).join('').replace(/^'+|'+$/g, '').trim();
  return sliced || fallback;
}

export async function createOriginalWorkbook(rows: WorkbookRows, title: string, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  checkpoint(signal);
  const budget = new InventoryOutputBudget();
  const safeTitle = sanitizeWorksheetTitle(title);
  const staticEntries: NativeZipEntry[] = [
    { name: '[Content_Types].xml', data: XML_HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>' },
    { name: '_rels/.rels', data: XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: XML_HEAD + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEsc(safeTitle)}" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>' },
    { name: 'xl/styles.xml', data: STYLES_XML },
  ];
  const sharedIndex = new Map<string, number>();
  const sharedXml: string[] = [];
  let totalSharedRefs = 0;
  const intern = (value: unknown): number => {
    const key = typeof value === 'string' ? value : String(value ?? '');
    let idx = sharedIndex.get(key);
    if (idx === undefined) {
      idx = sharedXml.length;
      sharedIndex.set(key, idx);
      const item = `<si><t xml:space="preserve">${xmlEsc(key)}</t></si>`;
      budget.reserveXml(item);
      sharedXml.push(item);
    }
    totalSharedRefs++;
    return idx;
  };
  let rowBatch: string[] = [];
  let sheetChunks: string[] = [];
  let index = 0;
  let lastYield = performance.now();
  for await (const row of rows) {
    checkpoint(signal);
    budget.reserveRow(row);
    index++;
    const idx = String(index);
    let rowXml = `<row r="${idx}">`;
    for (let j = 0; j < row.length; j++) {
      const v = row[j];
      rowXml += v === '' ? `<c r="${col(j)}${idx}" s="2"/>` : `<c r="${col(j)}${idx}" s="2" t="s"><v>${intern(v)}</v></c>`;
    }
    rowXml += '</row>';
    budget.reserveXml(rowXml);
    rowBatch.push(rowXml);
    if (rowBatch.length >= 2048) { sheetChunks.push(rowBatch.join('')); rowBatch = []; }
    if ((index & 63) === 0 && performance.now() - lastYield >= 16) { await yieldTask(); checkpoint(signal); lastYield = performance.now(); }
  }
  if (rowBatch.length) { sheetChunks.push(rowBatch.join('')); rowBatch = []; }
  checkpoint(signal);
  const sheetOpen = XML_HEAD + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="15" width="22" customWidth="1"/></cols><sheetData>';
  const sheetClose = '</sheetData></worksheet>';
  const sstOpen = XML_HEAD + `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${totalSharedRefs}" uniqueCount="${sharedXml.length}">`;
  const sstClose = '</sst>';
  budget.reserveXml(sheetOpen + sheetClose + sstOpen + sstClose);
  const sstXml = sstOpen + sharedXml.join('') + sstClose;
  sharedXml.length = 0;
  sharedIndex.clear();
  const sheetXml = sheetOpen + sheetChunks.join('') + sheetClose;
  sheetChunks = [];
  return buildZipBytes(
    [...staticEntries, { name: 'xl/sharedStrings.xml', data: sstXml }, { name: 'xl/worksheets/sheet1.xml', data: sheetXml }],
    { reserveBytes: n => budget.reserveZip(n), ...(signal ? { signal } : {}) },
  );
}

export async function createTypedWorkbook(
  rows: readonly (readonly TypedWorkbookCell[])[],
  title: string,
  fallbackTitle = 'Sheet1',
): Promise<Uint8Array<ArrayBuffer>> {
  const safeTitle = sanitizeWorksheetTitle(title, fallbackTitle);
  const rowXmls = rows.map((row, i) => {
    const r = i + 1;
    let cells = '';
    for (let j = 0; j < row.length; j++) {
      const cell = row[j]!;
      const ref = `${col(j)}${r}`;
      if (typeof cell === 'object' && cell !== null) {
        const t = cell.num.trim();
        const sig = t.replace(/^-/, '').replace('.', '').replace(/^0+/, '').length;
        cells += NUMERIC_RE.test(t) && sig <= 15
          ? `<c r="${ref}" s="${cell.money ? 1 : 0}"><v>${t}</v></c>`
          : t === '' ? `<c r="${ref}" s="2"/>` : `<c r="${ref}" s="2" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(t)}</t></is></c>`;
      } else {
        cells += cell === '' ? `<c r="${ref}" s="2"/>` : `<c r="${ref}" s="2" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(cell)}</t></is></c>`;
      }
    }
    return `<row r="${r}">${cells}</row>`;
  });
  const budget = new InventoryOutputBudget();
  return buildZipBytes([
    { name: '[Content_Types].xml', data: XML_HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
    { name: '_rels/.rels', data: XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: XML_HEAD + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEsc(safeTitle)}" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
    { name: 'xl/styles.xml', data: STYLES_XML },
    { name: 'xl/worksheets/sheet1.xml', data: XML_HEAD + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="15" width="18" customWidth="1"/></cols><sheetData>' + rowXmls.join('') + '</sheetData></worksheet>' },
  ], { reserveBytes: n => budget.reserveZip(n) });
}
