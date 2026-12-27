import type { ComponentType } from 'react';
import { createLazyV2Page } from '../../app/lazy-page.tsx';
import type { V2RegisteredPageProps, V2RegisteredRoute } from '../../app/registry.ts';
import { SETTINGS_V2_ROUTE_SPECS, type SettingsRouteKey } from './routes-core.ts';

const StoresPageV2 = createLazyV2Page(() => import('../../app/replenish-settings.ts').then(m => m.StoresPageV2));
const PartiesPageV2 = createLazyV2Page(() => import('../../app/replenish-settings.ts').then(m => m.PartiesPageV2));
const StaffPageV2 = createLazyV2Page(() => import('../../app/replenish-settings.ts').then(m => m.StaffPageV2));
const PaymentsPageV2 = createLazyV2Page(() => import('../../app/replenish-settings.ts').then(m => m.PaymentsPageV2));
const FinanceCategoriesPageV2 = createLazyV2Page(() => import('../../app/replenish-settings.ts').then(m => m.FinanceCategoriesPageV2));
const COMPONENTS: Readonly<Record<SettingsRouteKey, ComponentType<V2RegisteredPageProps<any>>>> = { 'settings/stores': StoresPageV2, 'settings/parties': PartiesPageV2, 'settings/staff': StaffPageV2, 'settings/payments': PaymentsPageV2, 'settings/finance-categories': FinanceCategoriesPageV2 };
export const SETTINGS_V2_ROUTES: readonly V2RegisteredRoute[] = SETTINGS_V2_ROUTE_SPECS.map(s => ({ ...s, component: COMPONENTS[s.key] }));
export * from './routes-core.ts';
export { StoresPageV2, PartiesPageV2, StaffPageV2, PaymentsPageV2, FinanceCategoriesPageV2 };
