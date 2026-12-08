import { createRoot, type Root } from 'react-dom/client';
import type { PerformancePeriodMode } from '../../../../../../packages/application/src/sales-performance-ports.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { FeatureRuntime, MountedReplicaPage, Navigate, ReadyPageOptions } from '../common/feature-contracts.ts';
import { createSalesPerformanceHttpClient } from '../../../sales-performance/client.ts';
import { todayIso } from '../../../finance/client.ts';
import '../finance/finance.css';
import './sales-performance.css';

function parseRouteParams(route: string): { readonly mode: PerformancePeriodMode; readonly date: string } {
  const qIdx = route.indexOf('?');
  if (qIdx === -1) return { mode: 'DAY', date: todayIso() };
  const params = new URLSearchParams(route.slice(qIdx + 1));
  const rawMode = (params.get('mode') ?? '').toUpperCase();
  const mode: PerformancePeriodMode = rawMode === 'WEEK' ? 'WEEK' : rawMode === 'MONTH' ? 'MONTH' : 'DAY';
  const rawDate = (params.get('date') ?? '').trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
    ? rawDate
    : /^\d{4}-\d{2}$/.test(rawDate) ? `${rawDate}-01` : todayIso();
  return { mode, date };
}

export function createSalesPerformanceFeature(options: ReadyPageOptions, navigate: Navigate): FeatureRuntime {
  const { session } = options;
  const client = createSalesPerformanceHttpClient(session.http);
  const access = (kind: 'unauthenticated' | 'forbidden') => session.onAccessFailure({ kind });
  const notify = options.notify ?? (() => {});

  const prepare = (): Promise<unknown> => import('./sales-performance-page.tsx');

  async function mount(host: HTMLElement, route: string, scope: ReadScope): Promise<MountedReplicaPage> {
    const principal = session.auth.getSnapshot().principal;
    if (!principal || principal.accountId !== scope.identity.accountId || !scope.active) {
      throw new Error('当前登录身份尚未确认。');
    }
    if (principal.role === 'SALESPERSON') {
      throw new Error('当前账号无权查看业绩报告。');
    }

    const mod = await import('./sales-performance-page.tsx');
    if (!scope.active) return { dispose: () => {}, canLeave: () => true };

    const workbook = (rows: readonly (readonly string[])[], title: string, signal?: AbortSignal) =>
      options.inventory.createWorkbook(
        (async function* () { for (const row of rows) yield row; })(),
        title,
        signal ?? new AbortController().signal,
      );

    const { mode, date } = parseRouteParams(route);
    let root: Root | null = createRoot(host);
    root.render(
      <mod.SalesPerformancePage
        client={client}
        isAdmin={principal.role === 'ADMIN'}
        initialMode={mode}
        initialDate={date}
        createWorkbook={workbook}
        onAccessFailure={access}
        onNavigate={next => void navigate(next)}
        notify={notify}
      />,
    );
    return {
      dispose() {
        root?.unmount();
        root = null;
      },
      canLeave: () => true,
    };
  }

  return {
    prepare,
    mount,
    hasUnresolvedWrite: () => false,
    dispose() {},
  };
}
