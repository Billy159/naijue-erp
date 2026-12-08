import { createRoot, type Root } from 'react-dom/client';
import JSZip from 'jszip';
import { hasAnyStaffRole, hasStaffRole } from '../../../../../../packages/domain/src/roles.ts';
import { beijingTodayIso, type PerformancePeriodMode } from '../../../../../../packages/application/src/sales-performance-ports.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { FeatureRuntime, MountedReplicaPage, Navigate, ReadyPageOptions } from '../common/feature-contracts.ts';
import { createSalesPerformanceHttpClient } from '../../../sales-performance/client.ts';
import type { PerformanceWorkbookCell } from './sales-performance-page.tsx';
import '../finance/finance.css';
import './sales-performance.css';

const XML_RE = /[&<>"'\x00-\x08\x0B\x0C\x0E-\x1F]/;
const NUMERIC_RE = /^-?\d+(?:\.\d+)?$/;
const xmlEsc = (v: string): string => XML_RE.test(v) ? v.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]!)).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '') : v;
const colName = (n: number): string => { let s = ''; for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };

async function createPerformanceWorkbook(rows: readonly (readonly PerformanceWorkbookCell[])[], title: string): Promise<Uint8Array<ArrayBuffer>> {
  const safeTitle = (title.replace(/[\\/:*?\[\]]/g, '_').trim() || '业绩报告').slice(0, 31);
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const rowXmls = rows.map((row, i) => {
    const r = i + 1;
    let cells = '';
    for (let j = 0; j < row.length; j++) {
      const cell = row[j]!, ref = `${colName(j)}${r}`;
      if (typeof cell === 'object' && cell !== null) {
        const trimmed = cell.num.trim(), sigDigits = trimmed.replace(/^-/, '').replace('.', '').replace(/^0+/, '').length;
        if (NUMERIC_RE.test(trimmed) && sigDigits <= 15) cells += `<c r="${ref}" s="${cell.money ? 1 : 0}"><v>${trimmed}</v></c>`;
        else cells += trimmed === '' ? `<c r="${ref}" s="2"/>` : `<c r="${ref}" s="2" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(trimmed)}</t></is></c>`;
      } else {
        cells += cell === '' ? `<c r="${ref}" s="2"/>` : `<c r="${ref}" s="2" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(cell)}</t></is></c>`;
      }
    }
    return `<row r="${r}">${cells}</row>`;
  });
  const zip = new JSZip();
  zip.file('[Content_Types].xml', head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>');
  zip.file('_rels/.rels', head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file('xl/workbook.xml', head + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEsc(safeTitle)}" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  zip.file('xl/styles.xml', head + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="2" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
  zip.file('xl/worksheets/sheet1.xml', head + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="15" width="18" customWidth="1"/></cols><sheetData>' + rowXmls.join('') + '</sheetData></worksheet>');
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}

function parseRouteParams(route: string): { readonly mode: PerformancePeriodMode; readonly date: string } {
  const qIdx = route.indexOf('?');
  if (qIdx === -1) return { mode: 'DAY', date: beijingTodayIso() };
  const params = new URLSearchParams(route.slice(qIdx + 1)), rawMode = (params.get('mode') ?? '').toUpperCase(), rawDate = (params.get('date') ?? '').trim();
  const mode: PerformancePeriodMode = rawMode === 'WEEK' ? 'WEEK' : rawMode === 'MONTH' ? 'MONTH' : 'DAY';
  return { mode, date: /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : /^\d{4}-\d{2}$/.test(rawDate) ? `${rawDate}-01` : beijingTodayIso() };
}
export function createSalesPerformanceFeature(options: ReadyPageOptions, navigate: Navigate): FeatureRuntime {
  const { session } = options, client = createSalesPerformanceHttpClient(session.http), access = (kind: 'unauthenticated' | 'forbidden') => session.onAccessFailure({ kind }), notify = options.notify ?? (() => {});
  async function mount(host: HTMLElement, route: string, scope: ReadScope): Promise<MountedReplicaPage> {
    const principal = session.auth.getSnapshot().principal;
    if (!principal || principal.accountId !== scope.identity.accountId || !scope.active) throw new Error('当前登录身份尚未确认。');
    if (!hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE', 'FINANCE')) throw new Error('当前账号无权查看业绩报告。');
    const mod = await import('./sales-performance-page.tsx');
    if (!scope.active) return { dispose: () => {}, canLeave: () => true };
    const workbook = (rows: readonly (readonly PerformanceWorkbookCell[])[], title: string) => createPerformanceWorkbook(rows, title);
    const { mode, date } = parseRouteParams(route);
    let root: Root | null = createRoot(host);
    root.render(<mod.SalesPerformancePage client={client} isAdmin={hasStaffRole(principal, 'ADMIN')} initialMode={mode} initialDate={date} createWorkbook={workbook} onAccessFailure={kind => { if (scope.active) access(kind); }} onNavigate={next => { if (scope.active) void navigate(next); }} notify={notify} />);
    return { dispose() { root?.unmount(); root = null; }, canLeave: () => true };
  }
  return { prepare: () => import('./sales-performance-page.tsx'), mount, hasUnresolvedWrite: () => false, dispose() {} };
}
