import { InventoryOutputBudget } from '../../../inventory/output-budget.ts';
import { buildNativeZip } from '../../../components/native-zip.ts';
import type { SalesPerformanceHallDetail, SalesPerformanceHallRow, SalesPerformanceLineItem, SalesPerformanceReport, SalesPerformanceStyleItem, SalesPerformanceSummary } from '../../../../../../packages/application/src/sales-performance-ports.ts';
import { formatHallLabel, MODE_LABELS } from './core.ts';

export type PerformanceWorkbookCell = string | { readonly num: string; readonly money?: boolean };
const XML_RE = /[&<>"'\x00-\x08\x0B\x0C\x0E-\x1F]/, NUMERIC_RE = /^-?\d+(?:\.\d+)?$/;
const xmlEsc = (v: string): string => XML_RE.test(v) ? v.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]!)).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '') : v;
const colName = (n: number): string => { let s = ''; for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
export const moneyCell = (num: string): PerformanceWorkbookCell => ({ num, money: true }), intCell = (num: string): PerformanceWorkbookCell => ({ num });
export function buildMainReportWorkbookSpec(input: { readonly report: SalesPerformanceReport; readonly exportRows: readonly SalesPerformanceHallRow[]; readonly summary: SalesPerformanceSummary; readonly isHallSubset: boolean }) {
  const title = MODE_LABELS[input.report.period.mode];
  return { title, filename: `${title}_${input.report.period.periodKey}.xlsx`, rows: [['营业厅', '销售额', '件数', '退货件数', '退货金额', '净销售额', '净件数'], ...input.exportRows.map(r => [formatHallLabel(r), moneyCell(r.salesAmount), intCell(String(r.salesQty)), intCell(String(r.returnQty)), moneyCell(r.returnAmount), moneyCell(r.netSalesAmount), intCell(String(r.netQty))]), [input.isHallSubset ? '所选营业厅合计' : '全公司合计', moneyCell(input.summary.salesAmount), intCell(String(input.summary.salesQty)), intCell(String(input.summary.returnQty)), moneyCell(input.summary.returnAmount), moneyCell(input.summary.netSalesAmount), intCell(String(input.summary.netQty))]] as PerformanceWorkbookCell[][] };
}
export function buildHallDetailWorkbookSpec(input: { readonly detail: SalesPerformanceHallDetail; readonly view: 'style' | 'doc'; readonly filteredStyles: readonly SalesPerformanceStyleItem[]; readonly filteredLines: readonly SalesPerformanceLineItem[] }) {
  const safeHall = input.detail.hallName.replace(/[\\/:*?"<>|]/g, '_');
  if (input.view === 'style') return { title: '款式汇总', filename: `${safeHall}_款式汇总_${input.detail.period.periodKey}.xlsx`, rows: [['款号', '品名', '颜色', '尺码', '销件', '退件', '净件数', '净销售额'], ...input.filteredStyles.map(s => [s.productCode, s.productName, s.colorName, s.sizeName, intCell(String(s.salesQty)), intCell(String(s.returnQty)), intCell(String(s.netQty)), moneyCell(s.netAmount)])] as PerformanceWorkbookCell[][] };
  const docRows: PerformanceWorkbookCell[][] = [['日期', '销货单号', '类型', '款号', '品名', '颜色', '尺码', '件数', '单价', '净额'], ...input.filteredLines.map(l => [l.businessDate, l.documentNumber, l.kind === 'RETURN' ? '退货' : '销售', l.productCode, l.productName, l.colorName, l.sizeName, intCell(String(l.quantity)), moneyCell(l.dealPrice), moneyCell(l.netAmount)])];
  if (input.detail.truncated) docRows.push([`注：本期共 ${input.detail.totalLines} 条单据明细，当前导出为最近 1000 条；完整汇总请导出「按款式汇总」`, '', '', '', '', '', '', '', '', '']);
  return { title: '单据明细', filename: `${safeHall}_单据明细_${input.detail.period.periodKey}${input.detail.truncated ? '_前1000条' : ''}.xlsx`, rows: docRows };
}
export async function createPerformanceWorkbook(rows: readonly (readonly PerformanceWorkbookCell[])[], title: string): Promise<Uint8Array<ArrayBuffer>> {
  const safeTitle = (title.replace(/[\\/:*?\[\]]/g, '_').trim() || '业绩报告').slice(0, 31), head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const rowXmls = rows.map((row, i) => {
    const r = i + 1; let cells = '';
    for (let j = 0; j < row.length; j++) { const cell = row[j]!, ref = `${colName(j)}${r}`; if (typeof cell === 'object' && cell !== null) { const t = cell.num.trim(), sig = t.replace(/^-/, '').replace('.', '').replace(/^0+/, '').length; cells += NUMERIC_RE.test(t) && sig <= 15 ? `<c r="${ref}" s="${cell.money ? 1 : 0}"><v>${t}</v></c>` : t === '' ? `<c r="${ref}" s="2"/>` : `<c r="${ref}" s="2" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(t)}</t></is></c>`; } else cells += cell === '' ? `<c r="${ref}" s="2"/>` : `<c r="${ref}" s="2" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(cell)}</t></is></c>`; }
    return `<row r="${r}">${cells}</row>`;
  });
  const budget = new InventoryOutputBudget();
  return buildNativeZip([
    { name: '[Content_Types].xml', data: head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
    { name: '_rels/.rels', data: head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: head + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEsc(safeTitle)}" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
    { name: 'xl/styles.xml', data: head + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="2" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>' },
    { name: 'xl/worksheets/sheet1.xml', data: head + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="15" width="18" customWidth="1"/></cols><sheetData>' + rowXmls.join('') + '</sheetData></worksheet>' },
  ], { reserveBytes: n => budget.reserveZip(n) });
}
export async function downloadPerformanceWorkbook(rows: readonly (readonly PerformanceWorkbookCell[])[], title: string, filename: string): Promise<void> {
  const blob = new Blob([await createPerformanceWorkbook(rows, title)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
