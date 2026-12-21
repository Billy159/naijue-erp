import type { ComponentType } from 'react';
import { createLazyV2Page } from '../../app/lazy-page.tsx';
import type { V2RegisteredPageProps, V2RegisteredRoute } from '../../app/registry.ts';
import { FINANCE_V2_ROUTE_SPECS, type FinanceRouteKey } from '../../app/route-specs.ts';

const FinanceBookkeepingPageV2 = createLazyV2Page(() => import('./FinanceBookkeepingPageV2.tsx').then(m => m.FinanceBookkeepingPageV2));
const FinanceProfitPageV2 = createLazyV2Page(() => import('./FinanceProfitPageV2.tsx').then(m => m.FinanceProfitPageV2));
const FinanceReconciliationPageV2 = createLazyV2Page(() => import('./FinanceReconciliationPageV2.tsx').then(m => m.FinanceReconciliationPageV2));
const FinanceAccountsPageV2 = createLazyV2Page(() => import('./FinanceAccountsPageV2.tsx').then(m => m.FinanceAccountsPageV2));
const FinancePayrollPageV2 = createLazyV2Page(() => import('./FinancePayrollPageV2.tsx').then(m => m.FinancePayrollPageV2));
const COMPONENTS: Readonly<Record<FinanceRouteKey, ComponentType<V2RegisteredPageProps<any>>>> = { 'finance/bookkeeping': FinanceBookkeepingPageV2, 'finance/profit': FinanceProfitPageV2, 'finance/reconciliation': FinanceReconciliationPageV2, 'finance/accounts': FinanceAccountsPageV2, 'finance/payroll': FinancePayrollPageV2 };
export const FINANCE_V2_ROUTES: readonly V2RegisteredRoute[] = FINANCE_V2_ROUTE_SPECS.map(spec => ({ ...spec, component: COMPONENTS[spec.key] }));
export { FinanceBookkeepingPageV2, FinanceProfitPageV2, FinanceReconciliationPageV2, FinanceAccountsPageV2, FinancePayrollPageV2 };
