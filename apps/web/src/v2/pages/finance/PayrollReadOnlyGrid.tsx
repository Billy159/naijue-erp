import { formatCompactHeader, recalculateMatrix, type CellMatrix } from './payroll-formula.ts';

type MergeRange = { startRow: number; endRow: number; startColumn: number; endColumn: number };
type SheetSnap = { cellData?: CellMatrix; mergeData?: MergeRange[] };

const fmtVal = (v: unknown, isNet: boolean): string =>
  v === undefined || v === null || v === '' ? '' : typeof v === 'number' ? (!Number.isFinite(v) ? '' : String(isNet ? Math.ceil(Math.round(v * 100) / 100) : Math.round(v * 100) / 100)) : String(v);

export function PayrollReadOnlyGrid({ workbookJson }: { workbookJson?: unknown }) {
  const firstSheet = ((workbookJson ?? {}) as { sheets?: Record<string, SheetSnap> }).sheets ? Object.values(((workbookJson ?? {}) as { sheets?: Record<string, SheetSnap> }).sheets!)[0] : undefined;
  const rawData = firstSheet?.cellData;
  if (!rawData || Object.keys(rawData).length === 0) return <div className="payroll-ro-empty">该月份暂无历史工资记录</div>;
  const cellData = recalculateMatrix(rawData);
  const rowNums = Object.keys(cellData).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  let maxCol = 0, netColIdx = -1;
  for (const r of rowNums) {
    const row = cellData[String(r)];
    if (!row) continue;
    for (const cKey of Object.keys(row)) {
      const ci = Number(cKey);
      if (Number.isFinite(ci) && ci > maxCol) maxCol = ci;
      if (r <= 1 && (String(row[cKey]?.v ?? '').includes('实发') || String(row[cKey]?.v ?? '').includes('实付'))) netColIdx = ci;
    }
  }
  const colCount = maxCol + 1;
  const mergeStart = new Map<string, { rowSpan: number; colSpan: number }>();
  const mergeCovered = new Set<string>();
  for (const m of firstSheet.mergeData ?? []) {
    mergeStart.set(`${m.startRow}:${m.startColumn}`, { rowSpan: m.endRow - m.startRow + 1, colSpan: m.endColumn - m.startColumn + 1 });
    for (let r = m.startRow; r <= m.endRow; r++) for (let c = m.startColumn; c <= m.endColumn; c++) if (r !== m.startRow || c !== m.startColumn) mergeCovered.add(`${r}:${c}`);
  }
  const r0 = cellData['0'] ?? {}, r1 = cellData['1'] ?? {};
  for (let c = 0; c < colCount; c++) {
    const k0 = `0:${c}`, k1 = `1:${c}`;
    if (!mergeStart.has(k0) && !mergeCovered.has(k0) && !mergeStart.has(k1) && !mergeCovered.has(k1) && String(r0[String(c)]?.v ?? '').trim() && !String(r1[String(c)]?.v ?? '').trim()) {
      mergeStart.set(k0, { rowSpan: 2, colSpan: 1 }); mergeCovered.add(k1);
    }
  }
  return (
    <div className="payroll-ro-wrap" aria-label="历史工资只读表">
      <table className="payroll-ro-table"><tbody>
        {rowNums.map(r => {
          const row = cellData[String(r)] ?? {}, isHeader = r <= 1, cells = [];
          for (let c = 0; c < colCount; c++) {
            const key = `${r}:${c}`;
            if (mergeCovered.has(key)) continue;
            const span = mergeStart.get(key), cell = row[String(c)], bg = cell?.s?.bg?.rgb, bold = cell?.s?.bl === 1;
            const headerFmt = isHeader ? formatCompactHeader(String(cell?.v ?? '')) : null;
            const text = isHeader ? headerFmt!.short : fmtVal(cell?.v, c === netColIdx);
            const TagName = isHeader ? 'th' : 'td';
            cells.push(
              <TagName key={c} rowSpan={span?.rowSpan} colSpan={span?.colSpan} title={isHeader && headerFmt!.full !== headerFmt!.short ? headerFmt!.full : undefined} className={`${c === 0 ? 'is-sticky-col' : ''} ${!isHeader && text !== '' && !Number.isNaN(Number(text)) ? 'is-num' : ''}`.trim()} style={{ ...(bg ? { backgroundColor: bg } : {}), ...(bold ? { fontWeight: 600 } : {}) }}>{text}</TagName>,
            );
          }
          return <tr key={r} className={isHeader ? 'is-header-row' : ''}>{cells}</tr>;
        })}
      </tbody></table>
    </div>
  );
}
