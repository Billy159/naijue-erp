import type { SalesPerformanceHallDetail, SalesPerformanceHallRow, SalesPerformanceLineItem, SalesPerformanceReport, SalesPerformanceStyleItem, SalesPerformanceSummary } from '../../../../../../packages/application/src/sales-performance-ports.ts';
import { createTypedWorkbook, type TypedWorkbookCell } from '../../../workbook/xlsx-workbook.ts';
import { formatHallLabel, MODE_LABELS } from './core.ts';

export type PerformanceWorkbookCell = TypedWorkbookCell;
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
export function createPerformanceWorkbook(rows: readonly (readonly PerformanceWorkbookCell[])[], title: string): Promise<Uint8Array<ArrayBuffer>> {
  return createTypedWorkbook(rows, title, '业绩报告');
}
export async function downloadPerformanceWorkbook(rows: readonly (readonly PerformanceWorkbookCell[])[], title: string, filename: string): Promise<void> {
  const blob = new Blob([await createPerformanceWorkbook(rows, title)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
