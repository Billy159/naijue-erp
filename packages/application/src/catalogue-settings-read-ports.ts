import type { ActorContext } from './ports.ts';

export const catalogueSettingsPageSizes = [20, 50, 100] as const;
export const CATALOGUE_SETTINGS_MAX_CATEGORIES = 5000;
export type CatalogueSettingsPageSize = typeof catalogueSettingsPageSizes[number];
export type CatalogueSettingsKind = 'categories' | 'colors' | 'fits';
export type CatalogueSettingsStatus = 'normal' | 'disabled' | 'all';
export interface CatalogueSettingsListQuery { readonly search: string; readonly page: number; readonly pageSize: CatalogueSettingsPageSize; readonly status?: CatalogueSettingsStatus }
export interface CatalogueSettingsByIdQuery { readonly kind: 'colors' | 'fits'; readonly id: string }
export interface CatalogueSettingsByIdResult { readonly item: CatalogueSettingsEntry | null }
export type CatalogueSettingsTreeQuery = Readonly<Record<string, never>>;
export type CatalogueSettingsReadIntent =
  | { readonly kind: 'categories'; readonly operation: 'tree'; readonly parameters: CatalogueSettingsTreeQuery }
  | { readonly kind: 'colors' | 'fits'; readonly operation: 'list'; readonly parameters: CatalogueSettingsListQuery };
export type CatalogueSettingsReadGrant =
  | { readonly kind: 'categories'; readonly operation: 'tree'; readonly productCounts: 'NONE' | 'ALL' }
  | { readonly kind: 'colors' | 'fits'; readonly operation: 'list' };
export interface CatalogueSettingsReadAuthorization {
  authorize(actor: ActorContext, intent: CatalogueSettingsReadIntent, signal: AbortSignal): Promise<CatalogueSettingsReadGrant>;
}
export interface CatalogueSettingsScopedRead {
  readonly actor: ActorContext; readonly grant: CatalogueSettingsReadGrant;
  readonly intent: CatalogueSettingsReadIntent; readonly signal: AbortSignal;
}
export interface CatalogueSettingsEntry { readonly id: string; readonly code: string; readonly name: string; readonly enabled: boolean; readonly version: number }
export interface CatalogueSettingsCategory {
  readonly id: string; readonly parentId: string | null; readonly name: string; readonly displayOrder: number;
  readonly version: number; readonly code: null; readonly productCount: number | null; readonly childCount: number;
}
export interface CatalogueSettingsPage<T> { readonly page: number; readonly pageSize: CatalogueSettingsPageSize; readonly total: number; readonly items: readonly T[] }
export interface CatalogueSettingsTree { readonly total: number; readonly items: readonly CatalogueSettingsCategory[] }
export interface CatalogueSettingsReader {
  readById?(read: CatalogueSettingsScopedRead, target: CatalogueSettingsByIdQuery): Promise<CatalogueSettingsByIdResult>;
  readCategories(read: CatalogueSettingsScopedRead): Promise<CatalogueSettingsTree>;
  readColors(read: CatalogueSettingsScopedRead): Promise<CatalogueSettingsPage<CatalogueSettingsEntry>>;
  readFits(read: CatalogueSettingsScopedRead): Promise<CatalogueSettingsPage<CatalogueSettingsEntry>>;
}
export interface CatalogueSettingsReadDependencies { readonly authorization: CatalogueSettingsReadAuthorization; readonly reader: CatalogueSettingsReader }
