import type { ComponentType } from 'react';
import type { V2RegisteredPageProps, V2RegisteredRoute } from '../../app/registry.ts';
import { FinanceAccountsPageV2 } from './FinanceAccountsPageV2.tsx';
import { FinanceBookkeepingPageV2 } from './FinanceBookkeepingPageV2.tsx';
import { FinanceProfitPageV2 } from './FinanceProfitPageV2.tsx';
import { FinanceReconciliationPageV2 } from './FinanceReconciliationPageV2.tsx';
import { FINANCE_V2_ROUTE_SPECS, type FinanceRouteKey } from './finance-v2-core.ts';

const COMPONENTS: Readonly<Record<FinanceRouteKey, ComponentType<V2RegisteredPageProps<any>>>> = { 'finance/bookkeeping': FinanceBookkeepingPageV2, 'finance/profit': FinanceProfitPageV2, 'finance/reconciliation': FinanceReconciliationPageV2, 'finance/accounts': FinanceAccountsPageV2 };
export const FINANCE_V2_ROUTES: readonly V2RegisteredRoute[] = FINANCE_V2_ROUTE_SPECS.map(spec => ({ ...spec, component: COMPONENTS[spec.key] }));
export * from './finance-v2-core.ts';
export { FinanceBookkeepingPageV2, FinanceProfitPageV2, FinanceReconciliationPageV2, FinanceAccountsPageV2 };
