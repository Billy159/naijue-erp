import { formatCompactHeader, groupAccentClass, payrollSnapshot, type CellMatrix } from './payroll-formula.ts';

type MergeRange = { startRow: number; endRow: number; startColumn: number; endColumn: number };
type SheetSnap = { cellData?: CellMatrix; mergeData?: MergeRange[] };
const CORE_RE = /(姓名|营业员|月份|天数|底薪|其他薪资|基本工资|社保|基础\+社保|薪资合计|实际销售|基础提成|加班|垫付|运费|活动|裤边|裤脚边|意外|报销|实发|实付|总工时|时薪|计时)/;

const fmtVal = (v: unknown, isNet: boolean): string =>
  v === undefined || v === null || v === '' ? '' : typeof v === 'number' ? (!Number.isFinite(v) ? '' : String(isNet ? Math.ceil(Math.round(v * 100) / 100) : Math.round(v * 100) / 100)) : String(v);

export function PayrollReadOnlyGrid({ workbookJson, roundNet = true, hideEmptyCols = false, wrapRef, onScrollX }: { workbookJson?: unknown; roundNet?: boolean; hideEmptyCols?: boolean; wrapRef?: (el: HTMLDivElement | null) => void; onScrollX?: (left: number) => void }) {
  const firstSheet = ((workbookJson ?? {}) as { sheets?: Record<string, SheetSnap> }).sheets ? Object.values(((workbookJson ?? {}) as { sheets?: Record<string, SheetSnap> }).sheets!)[0] : undefined;
  const rawData = firstSheet?.cellData;
  if (!rawData || Object.keys(rawData).length === 0) return <div className="payroll-ro-empty">该月份暂无历史工资记录</div>;
  const { matrix: cellData, fallback } = payrollSnapshot(rawData);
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
  const r0 = cellData['0'] ?? {}, r1 = cellData['1'] ?? {};
  const visibleCols: number[] = [];
  for (let c = 0; c < colCount; c++) {
    const label = `${String(r0[String(c)]?.v ?? '')} ${String(r1[String(c)]?.v ?? '')}`.trim();
    let hasData = false;
    for (const r of rowNums) {
      if (r < 2) continue;
      if (String(cellData[String(r)]?.['0']?.v ?? '').trim().startsWith('合计')) continue;
      const v = cellData[String(r)]?.[String(c)]?.v;
      if (v !== undefined && v !== null && v !== '' && Number(v) !== 0) { hasData = true; break; }
    }
    if (!hideEmptyCols || c === 0 || c === netColIdx || hasData || CORE_RE.test(label)) visibleCols.push(c);
  }
  const visSet = new Set(visibleCols);
  const merges = firstSheet.mergeData?.length ? firstSheet.mergeData : fallback;
  const mergeStart = new Map<string, { rowSpan: number; colSpan: number }>();
  const mergeCovered = new Set<string>();
  for (const m of merges) {
    const colsIn = visibleCols.filter(c => c >= m.startColumn && c <= m.endColumn);
    if (colsIn.length === 0) continue;
    const firstC = colsIn[0]!;
    mergeStart.set(`${m.startRow}:${firstC}`, { rowSpan: m.endRow - m.startRow + 1, colSpan: colsIn.length });
    for (let r = m.startRow; r <= m.endRow; r++) for (const c of colsIn) if (r !== m.startRow || c !== firstC) mergeCovered.add(`${r}:${c}`);
  }
  for (const c of visibleCols) {
    const k0 = `0:${c}`, k1 = `1:${c}`;
    if (!mergeStart.has(k0) && !mergeCovered.has(k0) && !mergeStart.has(k1) && !mergeCovered.has(k1) && String(r0[String(c)]?.v ?? '').trim() && !String(r1[String(c)]?.v ?? '').trim()) {
      mergeStart.set(k0, { rowSpan: 2, colSpan: 1 }); mergeCovered.add(k1);
    }
  }
  return (
    <div ref={wrapRef} className="payroll-ro-wrap" aria-label="历史工资只读表" onScroll={onScrollX ? e => onScrollX(e.currentTarget.scrollLeft) : undefined}>
      <table className="payroll-ro-table"><tbody>
        {rowNums.map(r => {
          const row = cellData[String(r)] ?? {}, isHeader = r <= 1, isTotal = !isHeader && String(row['0']?.v ?? '').trim().startsWith('合计'), cells = [];
          for (const c of visibleCols) {
            if (!visSet.has(c)) continue;
            const key = `${r}:${c}`;
            if (mergeCovered.has(key)) continue;
            const span = mergeStart.get(key);
            let cell = row[String(c)];
            const grp = isHeader && merges.find(m => m.startRow === 0 && c >= m.startColumn && c <= m.endColumn);
            const top = cellData['0']?.[String(grp ? grp.startColumn : c)];
            if (r === 0 && grp) cell = top ?? cell;
            const bold = cell?.s?.bl === 1 || isTotal, isNet = c === netColIdx;
            const headerFmt = isHeader ? formatCompactHeader(String(cell?.v ?? '')) : null;
            const text = isHeader ? headerFmt!.short : fmtVal(cell?.v, isNet && roundNet);
            const TagName = isHeader ? 'th' : 'td';
            const grpAccent = r === 0 ? groupAccentClass(String(top?.v ?? '').trim() || String(cellData['1']?.[String(c)]?.v ?? '')) : '';
            cells.push(
              <TagName key={c} rowSpan={span?.rowSpan} colSpan={span?.colSpan} title={isHeader && headerFmt!.full !== headerFmt!.short ? headerFmt!.full : undefined} className={[c === 0 ? 'is-sticky-col' : '', isNet ? 'is-sticky-right is-net-col' : '', grpAccent, !isHeader && text !== '' && !Number.isNaN(Number(text)) ? 'is-num' : ''].filter(Boolean).join(' ')} style={bold ? { fontWeight: 600 } : undefined}>{text}</TagName>,
            );
          }
          return <tr key={r} className={`${isHeader ? 'is-header-row' : ''} ${isTotal ? 'is-total-row' : ''}`.trim()}>{cells}</tr>;
        })}
      </tbody></table>
    </div>
  );
}
