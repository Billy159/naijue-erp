import type { FinanceCategoryKind } from '../../../../../../packages/domain/src/finance.ts';
import type { PartyKind } from '../../../parties/contracts.ts';
import type { PaymentSettingsKind } from '../../../payment-settings/contracts.ts';
import type { StoreSettingsKind } from '../../../settings/stores/contracts.ts';
import { canAccessRoute, type V2RouteDefinition } from '../../app/route-registry-core.ts';
import { createSettingsRoutePrompts } from './settings-shared.ts';

export interface StoresRouteState { readonly tab: StoreSettingsKind }
export interface PartiesRouteState { readonly tab: PartyKind }
export interface StaffRouteState { readonly role?: string }
export interface PaymentsRouteState { readonly tab: PaymentSettingsKind }
export interface FinanceCategoriesRouteState { readonly tab: FinanceCategoryKind }
export type SettingsRouteKey = 'settings/stores' | 'settings/parties' | 'settings/staff' | 'settings/payments' | 'settings/finance-categories';

const readHash = (raw: string) => {
  const c = raw.replace(/^#/, ''), i = c.indexOf('?');
  return { path: (i >= 0 ? c.slice(0, i) : c).replace(/^\/+/, ''), params: new URLSearchParams(i >= 0 ? c.slice(i + 1) : '') };
};
export const parseStoresHash = (h: string): StoresRouteState => { const { path, params } = readHash(h); return { tab: path === 'settings/warehouses' || params.get('tab') === 'warehouses' ? 'warehouses' : 'stores' }; };
export const formatStoresHash = (s: StoresRouteState) => s.tab === 'warehouses' ? '#settings/stores?tab=warehouses' : '#settings/stores';
export const parsePartiesHash = (h: string): PartiesRouteState => { const { path, params } = readHash(h); return { tab: path === 'suppliers' || params.get('tab') === 'SUPPLIER' ? 'SUPPLIER' : 'CUSTOMER' }; };
export const formatPartiesHash = (s: PartiesRouteState) => s.tab === 'SUPPLIER' ? '#settings/parties?tab=SUPPLIER' : '#settings/parties';
export const parseStaffHash = (_h: string): StaffRouteState => ({});
export const formatStaffHash = (_s: StaffRouteState) => '#settings/staff';
export const parsePaymentsHash = (h: string): PaymentsRouteState => { const { path, params } = readHash(h); return { tab: path === 'settings/fundAccounts' || params.get('tab') === 'accounts' ? 'accounts' : 'methods' }; };
export const formatPaymentsHash = (s: PaymentsRouteState) => s.tab === 'accounts' ? '#settings/payments?tab=accounts' : '#settings/payments';
export const parseFinanceCategoriesHash = (h: string): FinanceCategoriesRouteState => ({ tab: readHash(h).params.get('tab') === 'INCOME' ? 'INCOME' : 'EXPENSE' });
export const formatFinanceCategoriesHash = (s: FinanceCategoriesRouteState) => s.tab === 'INCOME' ? '#settings/finance-categories?tab=INCOME' : '#settings/finance-categories';

const makeSpec = <T,>(key: SettingsRouteKey, label: string, matchPath: (p: string) => boolean, parseHash: (h: string) => T, formatHash: (s: T) => string) => ({
  key, label, defaultHash: `#${key}`, matchPath, parseHash, formatHash,
  canAccess: (s: Parameters<typeof canAccessRoute>[1]) => canAccessRoute(key, s),
  prompts: createSettingsRoutePrompts(label), component: null,
});

export const SETTINGS_V2_ROUTE_SPECS: readonly (Omit<V2RouteDefinition<any, null>, 'component'> & { readonly key: SettingsRouteKey; readonly component: null })[] = [
  makeSpec('settings/stores', '营业厅与仓库', p => p === 'settings/stores' || p === 'settings/warehouses', parseStoresHash, formatStoresHash),
  makeSpec('settings/parties', '往来单位', p => p === 'settings/parties' || p === 'customers' || p === 'suppliers', parsePartiesHash, formatPartiesHash),
  makeSpec('settings/staff', '员工与账号', p => p === 'settings/staff' || p === 'settings/accounts', parseStaffHash, formatStaffHash),
  makeSpec('settings/payments', '收款配置', p => p === 'settings/payments' || p === 'settings/fundAccounts', parsePaymentsHash, formatPaymentsHash),
  makeSpec('settings/finance-categories', '费用与收入项目', p => p === 'settings/finance-categories', parseFinanceCategoriesHash, formatFinanceCategoriesHash),
];
