import type { QueryRead } from '../../loading/latest-query.ts';
import type { ReadScope } from '../../loading/read-scope.ts';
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
export interface CatalogueSettingsPageProps {
  readonly scope: ReadScope;
  readonly reader: CatalogueSettingsBrowserReader;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  readonly maintenance?: CatalogueMaintenanceCapability;
  readonly onCanLeaveChange?: (guard: (() => boolean) | null) => void;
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
export type CatalogueSettingTab = 'colors' | 'groups' | 'fits' | 'seasons';
export interface CatalogueEntryPageProps extends CatalogueSettingsPageProps {
  readonly onSettingTab?: (tab: CatalogueSettingTab) => void;
  readonly focusSettingTab?: boolean;
  readonly allowedSettingTabs?: readonly CatalogueSettingTab[];
}
