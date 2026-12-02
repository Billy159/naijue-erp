import type { StoreMaintenancePreparation } from './maintenance-contracts.ts';
import type { QueryRead } from '../../loading/latest-query.ts';
import type { ReadScope } from '../../loading/read-scope.ts';
import type { StoreSettingsDetail, StoreSettingsDetailQuery, StoreSettingsKind, StoreSettingsListQuery, StoreSettingsPage } from '../../../../../packages/application/src/store-settings-read-ports.ts';
export type { StoreSettingsDetail, StoreSettingsDetailQuery, StoreSettingsEntry, StoreSettingsKind, StoreSettingsListQuery, StoreSettingsPage, StoreSettingsReference } from '../../../../../packages/application/src/store-settings-read-ports.ts';
export interface StoreSettingsBrowserReader {
  readList(kind: StoreSettingsKind, read: QueryRead<StoreSettingsListQuery>): Promise<StoreSettingsPage>;
  readDetail(kind: StoreSettingsKind, read: QueryRead<StoreSettingsDetailQuery>): Promise<StoreSettingsDetail>;
}
export interface StoreSettingsPageProps {
  readonly audit?: import('../audit/contracts.ts').SettingsAuditCapability;
  readonly maintenance?: StoreMaintenancePreparation;
  readonly scope: ReadScope; readonly reader: StoreSettingsBrowserReader;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  readonly onTab?: (kind: StoreSettingsKind) => void;
  readonly focusTab?: boolean;
  readonly allowedTabs?: readonly StoreSettingsKind[];
  readonly allowHallDirectoryRead?: boolean;
}
