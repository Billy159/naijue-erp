import { createRoot, type Root } from 'react-dom/client';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { FeatureRuntime, MountedReplicaPage, Navigate, ReadyPageOptions } from '../common/feature-contracts.ts';
import { createFinanceHttpClient } from '../../../finance/client.ts';
import type { FinanceDocKind } from '../../../../../../packages/domain/src/finance.ts';
import './finance.css';

const ROUTE_DOC_KINDS: Readonly<Record<string, FinanceDocKind>> = Object.freeze({
  'finance/payments': 'PAYMENT',
  'finance/receipts': 'RECEIPT',
  'finance/adjustments': 'PARTY_ADJUST',
  'finance/expenses': 'EXPENSE',
  'finance/incomes': 'OTHER_INCOME',
  'finance/transfers': 'ACCOUNT_TRANSFER',
});

const DOC_KIND_ROUTES: Readonly<Record<FinanceDocKind, string>> = Object.freeze({
  PAYMENT: 'finance/payments',
  RECEIPT: 'finance/receipts',
  PARTY_ADJUST: 'finance/adjustments',
  EXPENSE: 'finance/expenses',
  OTHER_INCOME: 'finance/incomes',
  ACCOUNT_TRANSFER: 'finance/transfers',
});

function parseDocRoute(route: string): { readonly docKind: FinanceDocKind; readonly id: string | null } | null {
  for (const [prefix, kind] of Object.entries(ROUTE_DOC_KINDS)) {
    if (route === prefix) return { docKind: kind, id: null };
    if (route.startsWith(`${prefix}/`)) return { docKind: kind, id: decodeURIComponent(route.slice(prefix.length + 1)) || null };
  }
  return null;
}

export function createFinanceFeature(options: ReadyPageOptions, navigate: Navigate): FeatureRuntime {
  const { session } = options;
  const client = createFinanceHttpClient(session.http);
  const access = (kind: 'unauthenticated' | 'forbidden') => session.onAccessFailure({ kind });
  const pendingWriteKeys = new Map<string, string>();
  let unresolvedWrite = false;

  const prepare = (route: string): Promise<unknown> => {
    if (route === 'settings/finance-categories') return import('./finance-categories-page.tsx');
    if (route === 'finance/reconciliation' || route === 'finance/accounts' || route === 'finance/expense-stats') {
      return import('./finance-reports-page.tsx');
    }
    return import('./finance-document-page.tsx');
  };

  async function mount(host: HTMLElement, route: string, scope: ReadScope): Promise<MountedReplicaPage> {
    const principal = session.auth.getSnapshot().principal;
    if (!principal || principal.accountId !== scope.identity.accountId || !scope.active) {
      throw new Error('当前登录身份尚未确认。');
    }
    if (principal.role !== 'ADMIN' && principal.role !== 'FINANCE') {
      throw new Error('当前账号无权访问财务功能。');
    }

    let root: Root | null = null;
    const dispose = () => { root?.unmount(); root = null; };
    const docRoute = parseDocRoute(route);

    if (docRoute) {
      const mod = await import('./finance-document-page.tsx');
      if (!scope.active) return { dispose, canLeave: () => true };
      root = createRoot(host);
      root.render(
        <mod.FinanceDocumentPage
          docKind={docRoute.docKind}
          initialDocId={docRoute.id}
          client={client}
          newRequestKey={options.newRequestKey}
          pendingWriteKeys={pendingWriteKeys}
          onUnresolvedWriteChange={busy => { unresolvedWrite = busy; }}
          onAccessFailure={access}
          onOpenDocument={(kind, id) => {
            if (unresolvedWrite) return;
            const base = DOC_KIND_ROUTES[kind];
            void navigate(id ? `${base}/${encodeURIComponent(id)}` : base);
          }}
          notify={options.notify}
        />,
      );
      return { dispose, canLeave: () => !unresolvedWrite };
    }

    if (route === 'finance/reconciliation' || route === 'finance/accounts' || route === 'finance/expense-stats') {
      const mod = await import('./finance-reports-page.tsx');
      if (!scope.active) return { dispose, canLeave: () => true };
      const workbook = (rows: readonly (readonly string[])[], title: string, signal?: AbortSignal) =>
        options.inventory.createWorkbook((async function* () { for (const row of rows) yield row; })(), title, signal ?? new AbortController().signal);
      root = createRoot(host);
      const reportProps = {
        client,
        createWorkbook: workbook,
        onAccessFailure: access,
        onNavigate: (next: string) => void navigate(next),
      };
      if (route === 'finance/reconciliation') root.render(<mod.FinanceReconciliationPage {...reportProps} />);
      else if (route === 'finance/accounts') root.render(<mod.FinanceAccountsPage {...reportProps} />);
      else root.render(<mod.FinanceExpenseStatsPage {...reportProps} />);
      return { dispose, canLeave: () => true };
    }

    if (route === 'settings/finance-categories') {
      const mod = await import('./finance-categories-page.tsx');
      if (!scope.active) return { dispose, canLeave: () => true };
      root = createRoot(host);
      root.render(
        <mod.FinanceCategoriesSettingsPage
          client={client}
          newRequestKey={options.newRequestKey}
          onAccessFailure={access}
          notify={options.notify}
        />,
      );
      return { dispose, canLeave: () => true };
    }

    throw new Error('未找到对应的财务页面。');
  }

  return {
    prepare,
    mount,
    hasUnresolvedWrite: () => unresolvedWrite,
    dispose() {
      unresolvedWrite = false;
      pendingWriteKeys.clear();
    },
  };
}
