import type { ActorContext } from './ports.ts';

export const storeSettingsPageSizes = [20, 50, 100] as const;
export type StoreSettingsPageSize = typeof storeSettingsPageSizes[number];
export type StoreSettingsKind = 'stores' | 'warehouses';
export type StoreSettingsStatus = 'normal' | 'disabled' | 'all';
export interface StoreSettingsListQuery {
  readonly search: string; readonly status: StoreSettingsStatus; readonly hallId: string | null;
  readonly page: number; readonly pageSize: StoreSettingsPageSize;
}
export interface StoreSettingsDetailQuery { readonly id: string }
export type StoreSettingsReadIntent =
  | { readonly kind: StoreSettingsKind; readonly operation: 'list'; readonly parameters: StoreSettingsListQuery }
  | { readonly kind: StoreSettingsKind; readonly operation: 'detail'; readonly parameters: StoreSettingsDetailQuery };
export type StoreSettingsScope = { readonly kind: 'ALL' } | { readonly kind: 'HALL_IDS'; readonly hallIds: readonly string[] }
  | { readonly kind: 'CORE_MEMBERS'; readonly hallIds: readonly string[]; readonly warehouseIds: readonly string[] };
export interface StoreSettingsReadGrant {
  readonly kind: StoreSettingsKind; readonly operation: 'list' | 'detail';
  readonly scope: StoreSettingsScope; readonly references: 'NONE' | 'REFERENCES';
  readonly targetId: string | null;
}
export interface StoreSettingsReference { readonly id: string; readonly name: string | null }
interface StoreSettingsNativeBase {
  readonly id: string; readonly name: string; readonly enabled: boolean; readonly version: number;
  readonly createdAt: null; readonly updatedAt: null;
}
export type StoreSettingsHallCashierMode = 'MALL' | 'SELF';
export interface StoreSettingsStore extends StoreSettingsNativeBase {
  readonly kind: 'stores'; readonly defaultCustomer: StoreSettingsReference | null; readonly defaultWarehouse: StoreSettingsReference | null;
  readonly cashierMode?: StoreSettingsHallCashierMode; readonly allowNegativeStock?: boolean;
}
export interface StoreSettingsWarehouse extends StoreSettingsNativeBase {
  readonly kind: 'warehouses'; readonly hall: StoreSettingsReference;
  readonly stockFacts: null;
}
export type StoreSettingsEntry = StoreSettingsStore | StoreSettingsWarehouse;
export interface StoreSettingsPage { readonly page: number; readonly pageSize: StoreSettingsPageSize; readonly total: number; readonly items: readonly StoreSettingsEntry[] }
export interface StoreSettingsDetail { readonly item: StoreSettingsEntry | null }
export interface StoreSettingsReadAuthorization {
  authorize(actor: ActorContext, intent: StoreSettingsReadIntent, signal: AbortSignal): Promise<StoreSettingsReadGrant>;
}
export interface StoreSettingsScopedRead { readonly actor: ActorContext; readonly intent: StoreSettingsReadIntent; readonly grant: StoreSettingsReadGrant; readonly signal: AbortSignal }
export interface StoreSettingsCoreReadCapability {
  readonly profile: 'COMMITTED_CORE_SETTINGS_V14';
  readonly assertReady: (client: object, read: StoreSettingsScopedRead) => Promise<void>;
}
export interface StoreSettingsReader {
  readList(read: StoreSettingsScopedRead): Promise<StoreSettingsPage>;
  readDetail(read: StoreSettingsScopedRead): Promise<StoreSettingsDetail>;
}
export interface StoreSettingsReadDependencies { readonly authorization: StoreSettingsReadAuthorization; readonly reader: StoreSettingsReader }
