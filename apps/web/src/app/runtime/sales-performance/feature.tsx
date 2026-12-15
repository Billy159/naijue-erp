import { createRoot, type Root } from 'react-dom/client';
import { hasAnyStaffRole, hasStaffRole } from '../../../../../../packages/domain/src/roles.ts';
import { beijingTodayIso, type PerformancePeriodMode } from '../../../../../../packages/application/src/sales-performance-ports.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { FeatureRuntime, MountedReplicaPage, Navigate, ReadyPageOptions } from '../common/feature-contracts.ts';
import { createSalesPerformanceHttpClient } from '../../../sales-performance/client.ts';
import { createPerformanceWorkbook } from '../../../v2/pages/sales-performance/workbook.ts';
import type { PerformanceWorkbookCell } from './sales-performance-page.tsx';
import '../finance/finance.css';
import './sales-performance.css';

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
