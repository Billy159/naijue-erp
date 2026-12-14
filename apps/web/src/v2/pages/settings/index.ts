import type { ComponentType } from 'react';
import type { V2RegisteredPageProps, V2RegisteredRoute } from '../../app/registry.ts';
import { FinanceCategoriesPageV2 } from './FinanceCategoriesPageV2.tsx';
import { PartiesPageV2 } from './PartiesPageV2.tsx';
import { PaymentsPageV2 } from './PaymentsPageV2.tsx';
import { StaffPageV2 } from './StaffPageV2.tsx';
import { StoresPageV2 } from './StoresPageV2.tsx';
import { SETTINGS_V2_ROUTE_SPECS, type SettingsRouteKey } from './routes-core.ts';

const COMPONENTS: Readonly<Record<SettingsRouteKey, ComponentType<V2RegisteredPageProps<any>>>> = { 'settings/stores': StoresPageV2, 'settings/parties': PartiesPageV2, 'settings/staff': StaffPageV2, 'settings/payments': PaymentsPageV2, 'settings/finance-categories': FinanceCategoriesPageV2 };
export const SETTINGS_V2_ROUTES: readonly V2RegisteredRoute[] = SETTINGS_V2_ROUTE_SPECS.map(s => ({ ...s, component: COMPONENTS[s.key] }));
export * from './routes-core.ts';
export { StoresPageV2, PartiesPageV2, StaffPageV2, PaymentsPageV2, FinanceCategoriesPageV2 };
