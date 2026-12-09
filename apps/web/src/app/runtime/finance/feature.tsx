import { createRoot, type Root } from 'react-dom/client';
import { hasAnyStaffRole } from '../../../../../../packages/domain/src/roles.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { FeatureRuntime, MountedReplicaPage, Navigate, ReadyPageOptions } from '../common/feature-contracts.ts';
import { createFinanceHttpClient } from '../../../finance/client.ts';
import './finance.css';

export type BookkeepingTab = 'expenses' | 'receipts' | 'transfers';
export type FinanceWriteState = 'idle' | 'in-flight' | 'uncertain';

function parseBookkeepingRoute(route: string): {
  readonly tab: BookkeepingTab;
  readonly docId: string | null;
  readonly createKind: 'EXPENSE' | 'PAYMENT' | 'RECEIPT' | 'OTHER_INCOME' | null;
} | null {
  if (route === 'finance' || route === 'finance/bookkeeping' || route === 'finance/bookkeeping/expenses') {
    return { tab: 'expenses', docId: null, createKind: null };
  }
  if (route === 'finance/bookkeeping/receipts') {
    return { tab: 'receipts', docId: null, createKind: null };
  }
  if (route === 'finance/bookkeeping/transfers') {
    return { tab: 'transfers', docId: null, createKind: null };
  }
  if (route === 'finance/bookkeeping/new/expense') return { tab: 'expenses', docId: null, createKind: 'EXPENSE' };
  if (route === 'finance/bookkeeping/new/payment') return { tab: 'expenses', docId: null, createKind: 'PAYMENT' };
  if (route === 'finance/bookkeeping/new/receipt') return { tab: 'receipts', docId: null, createKind: 'RECEIPT' };
  if (route === 'finance/bookkeeping/new/income') return { tab: 'receipts', docId: null, createKind: 'OTHER_INCOME' };
  if (route.startsWith('finance/bookkeeping/doc/')) {
    const id = decodeURIComponent(route.slice('finance/bookkeeping/doc/'.length)) || null;
    return { tab: 'expenses', docId: id, createKind: null };
  }
  return null;
}

export function createFinanceFeature(options: ReadyPageOptions, navigate: Navigate): FeatureRuntime {
  const { session } = options;
  const client = createFinanceHttpClient(session.http);
  const access = (kind: 'unauthenticated' | 'forbidden') => session.onAccessFailure({ kind });
  const notify = options.notify ?? (() => {});
  const pendingWriteKeys = new Map<string, string>();
  let writeState: FinanceWriteState = 'idle';
  let discardUncertain: (() => void) | null = null;

  const prepare = (route: string): Promise<unknown> => {
    if (route === 'settings/finance-categories') return import('./finance-categories-page.tsx');
    if (route === 'finance/profit' || route === 'finance/reconciliation' || route === 'finance/accounts') {
      return import('./finance-reports-page.tsx');
    }
    return import('./finance-document-page.tsx');
  };

  async function mount(host: HTMLElement, route: string, scope: ReadScope): Promise<MountedReplicaPage> {
    const principal = session.auth.getSnapshot().principal;
    if (!principal || principal.accountId !== scope.identity.accountId || !scope.active) {
      throw new Error('当前登录身份尚未确认。');
    }
    if (!hasAnyStaffRole(principal, 'ADMIN', 'FINANCE')) {
      throw new Error('当前账号无权访问财务功能。');
    }

    let root: Root | null = null;
    const dispose = () => { writeState = 'idle'; discardUncertain = null; root?.unmount(); root = null; };
    const workbook = (rows: readonly (readonly string[])[], title: string, signal?: AbortSignal) =>
      options.inventory.createWorkbook((async function* () { for (const row of rows) yield row; })(), title, signal ?? new AbortController().signal);

    const bk = parseBookkeepingRoute(route);
    if (bk) {
      const mod = await import('./finance-document-page.tsx');
      if (!scope.active) return { dispose, canLeave: () => true };
      root = createRoot(host);
      root.render(
        <mod.FinanceBookkeepingPage
          initialTab={bk.tab}
          initialDocId={bk.docId}
          initialCreateKind={bk.createKind}
          client={client}
          createWorkbook={workbook}
          newRequestKey={options.newRequestKey}
          pendingWriteKeys={pendingWriteKeys}
          onWriteStateChange={nextState => { writeState = nextState; }}
          onDiscardUncertainChange={handler => { discardUncertain = handler; }}
          onAccessFailure={access}
          onNavigate={next => void navigate(next)}
          notify={notify}
        />,
      );
      return {
        dispose,
        canLeave: () => writeState === 'idle',
        canDiscard: () => writeState === 'uncertain',
        discard: () => {
          if (writeState !== 'uncertain') return false;
          discardUncertain?.();
          writeState = 'idle';
          return true;
        },
      };
    }

    if (route === 'finance/profit' || route === 'finance/reconciliation' || route === 'finance/accounts') {
      const mod = await import('./finance-reports-page.tsx');
      if (!scope.active) return { dispose, canLeave: () => true };
      root = createRoot(host);
      const reportProps = {
        client,
        createWorkbook: workbook,
        newRequestKey: options.newRequestKey,
        canViewPurchase: hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE'),
        onAccessFailure: access,
        onNavigate: (next: string) => void navigate(next),
        notify,
      };
      if (route === 'finance/profit') root.render(<mod.FinanceProfitPage {...reportProps} />);
      else if (route === 'finance/reconciliation') root.render(<mod.FinanceReconciliationPage {...reportProps} />);
      else root.render(<mod.FinanceAccountsPage {...reportProps} />);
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
          notify={notify}
        />,
      );
      return { dispose, canLeave: () => true };
    }

    throw new Error('未找到对应的财务页面。');
  }

  return {
    prepare,
    mount,
    hasUnresolvedWrite: () => writeState === 'in-flight',
    dispose() {
      writeState = 'idle';
      discardUncertain = null;
      pendingWriteKeys.clear();
    },
  };
}
