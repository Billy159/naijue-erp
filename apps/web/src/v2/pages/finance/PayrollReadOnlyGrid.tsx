import { formatCompactHeader, groupAccentClass, gridSpans, timeBand, gridColumns, fmtVal, payrollSnapshot, type CellMatrix } from './payroll-formula.ts';

type MergeRange = { startRow: number; endRow: number; startColumn: number; endColumn: number };
type SheetSnap = { cellData?: CellMatrix; mergeData?: MergeRange[] };
export function PayrollReadOnlyGrid({ workbookJson, roundNet = true, hideEmptyCols = false, wrapRef, onScrollX }: { workbookJson?: unknown; roundNet?: boolean; hideEmptyCols?: boolean; wrapRef?: (el: HTMLDivElement | null) => void; onScrollX?: (left: number) => void }) {
  const firstSheet = ((workbookJson ?? {}) as { sheets?: Record<string, SheetSnap> }).sheets ? Object.values(((workbookJson ?? {}) as { sheets?: Record<string, SheetSnap> }).sheets!)[0] : undefined;
  const rawData = firstSheet?.cellData;
  if (!rawData || Object.keys(rawData).length === 0) return <div className="payroll-ro-empty">该月份暂无历史工资记录</div>;
  const { matrix: cellData, timesheet, fallback } = payrollSnapshot(rawData);
  const rowNums = Object.keys(cellData).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  const { visibleCols, netColIdx } = gridColumns(cellData,rowNums,timesheet,hideEmptyCols,true);
  const merges = firstSheet.mergeData?.length ? firstSheet.mergeData : fallback;
  const { mergeStart,mergeCovered,hasSubHeader } = gridSpans(cellData,visibleCols,merges,timesheet);
  return (
    <div ref={wrapRef} className="payroll-ro-wrap" aria-label="历史工资只读表" onScroll={onScrollX ? e => onScrollX(e.currentTarget.scrollLeft) : undefined}>
      <table className="payroll-ro-table" data-timesheet={timesheet || undefined} data-single={!hasSubHeader || undefined}><tbody>
        {rowNums.filter(r => r !== 1 || hasSubHeader).map(r => {
          const row = cellData[String(r)] ?? {}, isHeader = r <= 1, isTotal = !timesheet && !isHeader && String(row['0']?.v ?? '').trim().startsWith('合计'), cells = [];
          for (const c of visibleCols) {
            const key = `${r}:${c}`;
            if (mergeCovered.has(key)) continue;
            const span = mergeStart.get(key);
            let cell = row[String(c)];
            const grp = isHeader && merges.find(m => m.startRow === 0 && c >= m.startColumn && c <= m.endColumn);
            const top = cellData['0']?.[String(grp ? grp.startColumn : c)];
            if (r === 0 && grp) cell = top ?? cell;
            const bold = cell?.s?.bl === 1 || isTotal, isNet = c === netColIdx;
            const headerFmt = isHeader ? formatCompactHeader(String(cell?.v ?? '')) : null;
            const text = isHeader ? timesheet ? headerFmt!.full : headerFmt!.short : fmtVal(cell?.v, isNet && roundNet);
            const TagName = isHeader ? 'th' : 'td';
            const grpAccent = !timesheet && r === 0 ? groupAccentClass(String(top?.v ?? '').trim() || String(cellData['1']?.[String(c)]?.v ?? '')) : '';
            cells.push(
              <TagName key={c} rowSpan={!hasSubHeader && !r ? 1 : span?.rowSpan} colSpan={span?.colSpan} title={isHeader && headerFmt!.full !== headerFmt!.short ? headerFmt!.full : undefined} className={[c === 0 && !timesheet && !(span?.colSpan && span.colSpan > 1) ? 'is-sticky-col' : '', isNet ? 'is-sticky-right is-net-col' : '', grpAccent, timesheet && text === '0' ? 'time-zero' : '', !isHeader && text !== '' && !Number.isNaN(Number(text)) ? 'is-num' : ''].filter(Boolean).join(' ')} style={bold ? { fontWeight: 600 } : undefined}>{text}</TagName>,
            );
          }
          return <tr key={r} className={`${timesheet ? timeBand(row,r) : ''} ${isHeader ? 'is-header-row' : ''} ${isTotal ? 'is-total-row' : ''}`.trim()}>{cells}</tr>;
        })}
      </tbody></table>
    </div>
  );
}
