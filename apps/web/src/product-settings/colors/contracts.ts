import type { QueryRead } from '../../loading/latest-query.ts';
import type { CatalogueMaintenanceAction, CatalogueMaintenanceClient, CatalogueMaintenanceCommand } from '../catalogue-maintenance-http-client.ts';
import type { CatalogueSettingsByIdQuery, CatalogueSettingsByIdResult, CatalogueSettingsEntry, CatalogueSettingsListQuery, CatalogueSettingsPage, CatalogueSettingsTree, CatalogueSettingsTreeQuery } from '../../../../../packages/application/src/catalogue-settings-read-ports.ts';

export type { CatalogueSettingsCategory, CatalogueSettingsEntry, CatalogueSettingsListQuery, CatalogueSettingsPage, CatalogueSettingsStatus, CatalogueSettingsTree, CatalogueSettingsTreeQuery } from '../../../../../packages/application/src/catalogue-settings-read-ports.ts';
export interface CatalogueSettingsExactReader {
  readById(read: QueryRead<CatalogueSettingsByIdQuery>): Promise<CatalogueSettingsByIdResult>;
}
export interface CatalogueSettingsBrowserReader {
  readCategories(read: QueryRead<CatalogueSettingsTreeQuery>): Promise<CatalogueSettingsTree>;
  readColors(read: QueryRead<CatalogueSettingsListQuery>): Promise<CatalogueSettingsPage<CatalogueSettingsEntry>>;
  readFits(read: QueryRead<CatalogueSettingsListQuery>): Promise<CatalogueSettingsPage<CatalogueSettingsEntry>>;
}
interface CatalogueMaintenanceCapabilityBase {
  readonly client: CatalogueMaintenanceClient;
  readonly allowedActions: readonly CatalogueMaintenanceAction[];
  readonly newRequestKey: () => string;
  readonly onRecoveryRequired: (command: CatalogueMaintenanceCommand) => void;
}
export type CatalogueMaintenanceCapability = CatalogueMaintenanceCapabilityBase & (
  { readonly kind: 'CATEGORY'; readonly categoryOrderReady?: true }
  | { readonly kind: 'COLOR' | 'FIT'; readonly categoryOrderReady?: never }
);
